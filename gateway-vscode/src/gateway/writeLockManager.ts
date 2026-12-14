import { normalizeWorkspaceRootKey } from '../tools/workspacePath';
import type { ApprovalAuditSink } from './approvalAudit';
import { createWorkspaceId } from './bridgeRoute';
import { sessionTokenRef, WriteLock, type WriteLockAcquireResult } from './writeLock';

export interface WriteLockManagerOptions {
    timeoutMs: number;
    now?: () => number;
    audit?: ApprovalAuditSink;
    normalizeRoot?: (root: string) => string;
}

type PendingAcquisition = {
    revoked: boolean;
};

type RootTokenState = {
    /** Granted acquisitions not yet released; the underlying lock drops at zero. */
    held: number;
    /** In-flight acquire calls, kept as identities so revocation cannot race a new acquire. */
    pending: Set<PendingAcquisition>;
};

export type WriteLockRootSnapshot = {
    holderRef: string | null;
    pending: number;
};

/**
 * Per-root write locks. Same-root writers queue FIFO across sessions; different
 * roots never block each other. Re-entrant acquisitions by one token are
 * reference-counted so finishing one call cannot release another in-flight call.
 */
export class WriteLockManager {
    private readonly locks = new Map<string, WriteLock>();
    private readonly states = new Map<string, Map<string, RootTokenState>>();
    private readonly tokenRoots = new Map<string, Set<string>>();

    constructor(private readonly options: WriteLockManagerOptions) { }

    setTimeoutMs(timeoutMs: number): void {
        this.options.timeoutMs = timeoutMs;
        for (const lock of this.locks.values()) {
            lock.setTimeoutMs(timeoutMs);
        }
    }

    async acquire(root: string, token: string, signal?: AbortSignal): Promise<WriteLockAcquireResult> {
        const rootKey = this.normalizeRoot(root);
        const lock = this.getOrCreateLock(rootKey);
        const state = this.getOrCreateState(rootKey, token);
        const pending: PendingAcquisition = { revoked: false };
        state.pending.add(pending);
        this.addTokenRoot(token, rootKey);

        try {
            const result = await lock.acquire(token, signal);
            if (pending.revoked) {
                return { status: 'revoked' };
            }
            if (result.status === 'acquired') {
                state.held += 1;
                this.addTokenRoot(token, rootKey);
            }
            return result;
        } finally {
            state.pending.delete(pending);
            this.cleanupState(rootKey, token, state);
        }
    }

    release(root: string, token: string): void {
        const rootKey = this.normalizeRoot(root);
        const state = this.states.get(rootKey)?.get(token);
        if (!state || state.held === 0) {
            return;
        }
        state.held -= 1;
        if (state.held === 0) {
            this.locks.get(rootKey)?.release(token);
        }
        this.cleanupState(rootKey, token, state);
    }

    releaseForTokens(tokens: readonly string[]): void {
        for (const token of new Set(tokens)) {
            const rootKeys = this.tokenRoots.get(token);
            if (!rootKeys) {
                continue;
            }
            for (const rootKey of [...rootKeys]) {
                const state = this.states.get(rootKey)?.get(token);
                if (state) {
                    state.held = 0;
                    for (const pending of state.pending) {
                        pending.revoked = true;
                    }
                }
                this.locks.get(rootKey)?.releaseForTokens([token]);
                this.cleanupState(rootKey, token, state);
            }
            this.tokenRoots.delete(token);
        }
    }

    snapshot(): ReadonlyMap<string, WriteLockRootSnapshot> {
        const result = new Map<string, WriteLockRootSnapshot>();
        for (const [rootKey, lock] of this.locks) {
            result.set(rootKey, {
                holderRef: lock.holder === null ? null : sessionTokenRef(lock.holder),
                pending: lock.pending
            });
        }
        return result;
    }

    private normalizeRoot(root: string): string {
        return (this.options.normalizeRoot ?? normalizeWorkspaceRootKey)(root);
    }

    private getOrCreateLock(rootKey: string): WriteLock {
        let lock = this.locks.get(rootKey);
        if (!lock) {
            const workspaceId = createWorkspaceId(rootKey);
            lock = new WriteLock({
                timeoutMs: this.options.timeoutMs,
                now: this.options.now,
                audit: event => this.options.audit?.({ ...event, workspaceId })
            });
            this.locks.set(rootKey, lock);
        }
        return lock;
    }

    private getOrCreateState(rootKey: string, token: string): RootTokenState {
        let rootStates = this.states.get(rootKey);
        if (!rootStates) {
            rootStates = new Map();
            this.states.set(rootKey, rootStates);
        }
        let state = rootStates.get(token);
        if (!state) {
            state = { held: 0, pending: new Set() };
            rootStates.set(token, state);
        }
        return state;
    }

    private cleanupState(rootKey: string, token: string, state: RootTokenState | undefined): void {
        if (!state || state.held > 0 || state.pending.size > 0) {
            return;
        }
        this.states.get(rootKey)?.delete(token);
        const rootKeys = this.tokenRoots.get(token);
        rootKeys?.delete(rootKey);
        if (rootKeys?.size === 0) {
            this.tokenRoots.delete(token);
        }
    }

    private addTokenRoot(token: string, rootKey: string): void {
        let rootKeys = this.tokenRoots.get(token);
        if (!rootKeys) {
            rootKeys = new Set();
            this.tokenRoots.set(token, rootKeys);
        }
        rootKeys.add(rootKey);
    }
}
