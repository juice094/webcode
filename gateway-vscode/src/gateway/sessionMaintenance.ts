import {
    migrateLegacySessionToken,
    type BridgeSessionPersistence,
    type SecretStorageLike,
    type StoredBridgeSession
} from '../extension/sessionToken';
import { normalizeWorkspaceRootKey } from '../tools/workspacePath';
import type { BridgeSessionManager } from './bridgeSession';
import type { GatewayErrorLogger, GatewayLogger } from './types';
import type { WriteLockManager } from './writeLockManager';

/** How often the per-session idle sweep runs while the gateway is up. */
export const SESSION_SWEEP_INTERVAL_MS = 60 * 1000;

export interface SessionMaintenanceDeps {
    log: GatewayLogger;
    error: GatewayErrorLogger;
    /** Fired after the session table changed outside a redemption. */
    onChanged?: () => void;
    /** S4 event stream: tokens actually revoked, with the sweep/rotation reason. */
    onRevoked?: (tokens: readonly string[], reason: 'idle' | 'disconnect-all' | 'restore-filter' | 'browser-tab-closed') => void;
    /** Currently licensed workspace roots; undefined skips restore-time root filtering. */
    getLicensedRoots?: () => readonly string[];
}

export interface SessionPersistenceState {
    sessionStore?: BridgeSessionPersistence | null;
    legacySecrets?: SecretStorageLike | null;
    workspaceId?: string;
}

/**
 * Session-table persistence, idle sweep, and disconnect-all, kept out of
 * GatewayManager so the manager file stays inside the repository's line
 * budget. The owner (GatewayManager) supplies the session manager, the write
 * lock, and logging; every path that mutates the table funnels through here
 * so lock release and persistence cannot drift apart.
 */
export class SessionMaintenance {
    private persistence: BridgeSessionPersistence | null = null;
    private legacySecrets: SecretStorageLike | null = null;
    private workspaceId: string | null = null;
    private sweepTimer: NodeJS.Timeout | null = null;

    constructor(
        private readonly sessions: BridgeSessionManager,
        private readonly writeLock: WriteLockManager,
        private readonly deps: SessionMaintenanceDeps
    ) { }

    configure(state: SessionPersistenceState): void {
        this.persistence = state.sessionStore ?? null;
        this.legacySecrets = state.legacySecrets ?? null;
        this.workspaceId = state.workspaceId ?? null;
    }

    /** Fired after the session table changed outside a redemption. */
    setOnChanged(handler: (() => void) | null): void {
        this.deps.onChanged = handler ?? undefined;
    }

    /**
     * Restart continuity for the multi-session table: the workspaceState
     * store is the primary source and restores every connected tab at once.
     * When nothing is stored (first start after the upgrade), the legacy
     * SecretStorage single token is imported as one session and its key is
     * deleted so a later cold start cannot resurrect it.
     */
    async restore(): Promise<void> {
        if (this.persistence) {
            try {
                const stored = await this.persistence.load();
                if (stored && stored.length > 0) {
                    const { accepted, revoked } = filterStoredSessionsByLicensedRoots(
                        stored,
                        this.deps.getLicensedRoots?.()
                    );
                    this.sessions.importSessions(accepted);
                    if (revoked.length > 0) {
                        this.sessions.revokeSessions(revoked);
                        this.writeLock.releaseForTokens(revoked);
                        this.persist();
                        this.deps.onRevoked?.(revoked, 'restore-filter');
                        this.deps.onChanged?.();
                        this.deps.log(`🧹 Restore filter revoked ${revoked.length} session(s) ` +
                            'bound to unlicensed or removed roots.');
                    }
                    this.deps.log(`🔐 Restored ${accepted.length} browser session(s) from the persisted session table.`);
                    return;
                }
            } catch (error: unknown) {
                this.deps.error('Failed to load the persisted bridge session table.', error);
            }
        }

        if (this.legacySecrets && this.workspaceId) {
            await migrateLegacySessionToken(this.sessions, {
                secrets: this.legacySecrets,
                workspaceId: this.workspaceId,
                log: message => this.deps.log(message)
            });
        }
    }

    /** Fire-and-forget: losing a session-table save must never break a request. */
    persist(): void {
        if (!this.persistence) {
            return;
        }
        this.persistence.save(this.sessions.listSessions()).catch(error => {
            this.deps.error('Failed to persist the bridge session table.', error);
        });
    }

    /**
     * Runs the per-session idle sweep while the gateway is up, so expired
     * sessions release their write locks and disappear from the ping count
     * even when no request happens to arrive for them.
     */
    startSweep(): void {
        this.stopSweep();
        this.sweepTimer = setInterval(() => this.sweepExpired(), SESSION_SWEEP_INTERVAL_MS);
        this.sweepTimer.unref?.();
    }

    stopSweep(): void {
        if (this.sweepTimer) {
            clearInterval(this.sweepTimer);
            this.sweepTimer = null;
        }
    }

    /** Lazy sweep used by the auth middleware; returns the revoked tokens. */
    sweepExpired(): string[] {
        return this.handleExpired(this.sessions.sweepExpiredSessions());
    }

    /**
     * Rotates the whole session table (the disconnect-browsers command): all
     * connected tabs must re-pair. Returns how many sessions were revoked.
     */
    disconnectAll(): number {
        const revoked = this.sessions.rotateAllSessions();
        this.writeLock.releaseForTokens(revoked);
        this.persist();
        this.deps.onRevoked?.(revoked, 'disconnect-all');
        this.deps.log(`🔌 Disconnected ${revoked.length} browser session(s); every tab must re-pair.`);
        this.deps.onChanged?.();
        return revoked.length;
    }

    /** Explicit per-tab logout when the browser closes its tab. */
    closeSession(token: string): boolean {
        const revoked = this.sessions.revokeSessions([token]);
        if (revoked.length === 0) {
            return false;
        }
        this.writeLock.releaseForTokens(revoked);
        this.persist();
        this.deps.onRevoked?.(revoked, 'browser-tab-closed');
        return true;
    }

    /** Shared tail of every sweep: release locks, persist, log, refresh UI. */
    private handleExpired(revoked: string[]): string[] {
        if (revoked.length === 0) {
            return revoked;
        }
        this.writeLock.releaseForTokens(revoked);
        this.persist();
        this.deps.onRevoked?.(revoked, 'idle');
        this.deps.log(`🧹 Swept ${revoked.length} idle browser session(s).`);
        this.deps.onChanged?.();
        return revoked;
    }
}

/**
 * Converges restored bindings onto the currently licensed roots: unbound
 * legacy rows keep following the host primary root; rows whose primary root
 * is no longer licensed (or whose mount intersects to empty) are revoked.
 */
export function filterStoredSessionsByLicensedRoots(
    records: readonly StoredBridgeSession[],
    licensedRoots: readonly string[] | undefined
): { accepted: StoredBridgeSession[]; revoked: string[] } {
    if (!licensedRoots) {
        return { accepted: records.map(record => ({ ...record })), revoked: [] };
    }
    const licensedByKey = new Map(licensedRoots.map(root => [normalizeWorkspaceRootKey(root), root]));
    const accepted: StoredBridgeSession[] = [];
    const revoked: string[] = [];
    for (const record of records) {
        const requestedRoots = record.allowedRoots ?? (record.primaryRoot ? [record.primaryRoot] : []);
        if (requestedRoots.length === 0) {
            accepted.push({ ...record });
            continue;
        }
        const requestedPrimary = record.primaryRoot ?? requestedRoots[0];
        const primaryRoot = licensedByKey.get(normalizeWorkspaceRootKey(requestedPrimary));
        const allowedRoots = intersectLicensedRoots(requestedRoots, licensedByKey);
        if (!primaryRoot || !allowedRoots.includes(primaryRoot)) {
            revoked.push(record.token);
            continue;
        }
        accepted.push({ ...record, primaryRoot, allowedRoots });
    }
    return { accepted, revoked };
}

function intersectLicensedRoots(
    roots: readonly string[],
    licensedByKey: ReadonlyMap<string, string>
): string[] {
    const seen = new Set<string>();
    const result: string[] = [];
    for (const root of roots) {
        const key = normalizeWorkspaceRootKey(root);
        const licensed = licensedByKey.get(key);
        if (licensed !== undefined && !seen.has(key)) {
            seen.add(key);
            result.push(licensed);
        }
    }
    return result;
}
