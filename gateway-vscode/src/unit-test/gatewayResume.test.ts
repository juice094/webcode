import './vscodeStub';

import * as assert from 'assert';
import * as os from 'os';
import * as path from 'path';
import { BRIDGE_MIN_EXTENSION_VERSION, BRIDGE_PROTOCOL_VERSION, PROTOCOL } from '@webcode/shared';
import type * as vscode from 'vscode';

import { GatewayManager } from '../gateway';
import { createWorkspaceId } from '../gateway/bridgeRoute';
import type { GatewayConfig } from '../gateway/types';
import { createDshHostServices } from '../host/dshHost';
import type { GatewayHostServices, Logger } from '../host/types';
import {
    sessionTokenKey,
    type BridgeSessionPersistence,
    type SecretStorageLike,
    type StoredBridgeSession
} from '../extension/sessionToken';
import type { ResolvedAiSiteConfig } from '../platforms';

const BRIDGE_EXTENSION_ORIGIN = 'chrome-extension://kghhldphcmpiimophipabdhldfipgiio';
const TEST_EXTENSION_VERSION = requireDeclaredVersion(BRIDGE_MIN_EXTENSION_VERSION);

function requireDeclaredVersion(value: string | undefined): string {
    assert.ok(value, 'bridgeProtocol.json must declare minExtensionVersion');
    return value;
}
const IDLE_TIMEOUT_NEVER_MS = 60 * 60 * 1000;
const LEGACY_TOKEN = 'legacy-persisted-bridge-token-0123456789abcdef';

/**
 * Port 0 lets the OS pick a free port. Hard-coded ports are unreliable on
 * Windows, where Hyper-V/WSL2 reserve dynamic port ranges that netstat does
 * not show but that reject bind() with EADDRINUSE.
 */
const DYNAMIC_PORT = 0;

const TEST_SITE: ResolvedAiSiteConfig = {
    id: 'chatgpt',
    name: 'ChatGPT',
    address: 'https://chatgpt.com/',
    showQuickLaunch: true,
    browser: 'isolated-edge',
    selectors: {
        messageBlocks: '.message',
        codeBlocks: 'pre code',
        inputArea: 'textarea',
        sendButton: 'button.send',
        stopButton: 'button.stop'
    }
};

type MemoryStore = BridgeSessionPersistence & { rows: StoredBridgeSession[] | null };

/** Models workspaceState: the table survives across manager instances. */
function createMemoryStore(): MemoryStore {
    const store: MemoryStore = {
        rows: null,
        load: () => Promise.resolve(store.rows ? store.rows.map(row => ({ ...row })) : null),
        save: sessions => {
            store.rows = sessions.map(row => ({ ...row }));
            return Promise.resolve();
        }
    };
    return store;
}

type FakeSecrets = SecretStorageLike & { values: Map<string, string> };

function createFakeSecrets(initial?: string): FakeSecrets {
    const values = new Map<string, string>();
    if (initial) {
        values.set(sessionTokenKey('ws-a'), initial);
    }
    return {
        values,
        get: key => Promise.resolve(values.get(key)),
        delete: key => {
            values.delete(key);
            return Promise.resolve();
        }
    };
}

function createManager(host?: GatewayHostServices): GatewayManager {
    const context = {
        extension: { packageJSON: { version: TEST_EXTENSION_VERSION } }
    } as unknown as vscode.ExtensionContext;
    const logger: Logger = {
        info: () => undefined,
        warn: () => undefined,
        error: () => undefined
    };
    return new GatewayManager(logger, process.cwd(), context, host ? { host } : {});
}

function createTestConfig(port: number): GatewayConfig {
    return {
        port,
        idleTimeoutMs: IDLE_TIMEOUT_NEVER_MS,
        mcpServers: {},
        allowedOrigins: [],
        aiSites: [TEST_SITE]
    };
}

type StatusResponse = {
    status: number;
    retryAfter: string | null;
    body: Record<string, unknown> | null;
};

async function requestStatus(port: number, token?: string): Promise<StatusResponse> {
    return withConnectionRetry(async () => {
        const response = await fetch(`http://127.0.0.1:${port}/v1/status`, {
            headers: token ? { [PROTOCOL.authHeaderLowerName]: token } : {}
        });
        const body = parseJsonObject(await response.text());
        return { status: response.status, retryAfter: response.headers.get('retry-after'), body };
    });
}

function parseJsonObject(text: string): Record<string, unknown> | null {
    try {
        const parsed: unknown = text ? JSON.parse(text) : null;
        return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
            ? parsed as Record<string, unknown>
            : null;
    } catch {
        return null;
    }
}

async function redeemBridgeToken(manager: GatewayManager, port: number): Promise<string> {
    const bridgeCode = manager.issueBridgeCode(TEST_SITE.id, TEST_SITE.address);
    const response = await fetch(`http://127.0.0.1:${port}/v1/bridge/redeem`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: BRIDGE_EXTENSION_ORIGIN },
        body: JSON.stringify({
            bridgeCode,
            browserExtensionVersion: TEST_EXTENSION_VERSION,
            bridgeProtocolVersion: BRIDGE_PROTOCOL_VERSION
        })
    });
    const body = await response.json() as { token?: unknown };
    assert.strictEqual(typeof body.token, 'string');
    return body.token as string;
}

function isConnectionReset(error: unknown): boolean {
    // Same undici caveat as gatewayLifecycle.test.ts: a destroyed keep-alive
    // socket surfaces as UND_ERR_SOCKET, not ECONNRESET.
    const cause = (error as { cause?: { code?: unknown; message?: unknown } } | null)?.cause;
    const code = cause?.code;
    return code === 'ECONNRESET'
        || code === 'EPIPE'
        || code === 'UND_ERR_SOCKET'
        || code === 'UND_ERR_CLOSED';
}

async function withConnectionRetry<T>(operation: () => Promise<T>): Promise<T> {
    try {
        return await operation();
    } catch (error: unknown) {
        if (!isConnectionReset(error)) {
            throw error;
        }
        return operation();
    }
}

suite('Gateway resume across restarts', () => {
    test('keeps redeemed sessions valid after a stop and a fresh start', async function () {
        this.timeout(20000);
        const store = createMemoryStore();
        const first = createManager();
        first.setResumeState({ sessionStore: store, lastInterrupted: null });
        let port: number;
        let token: string;

        try {
            const started = await first.start(createTestConfig(DYNAMIC_PORT));
            port = started.port;
            token = await redeemBridgeToken(first, port);
            assert.strictEqual((await requestStatus(port, token)).status, 200);
        } finally {
            await first.stop();
        }

        // A brand-new manager models the next extension host: same persisted
        // table, no in-memory state.
        const second = createManager();
        second.setResumeState({ sessionStore: store, lastInterrupted: null });
        try {
            const restarted = await second.start(createTestConfig(port));
            assert.strictEqual(
                (await requestStatus(restarted.port, token)).status,
                200,
                'the redeemed session must still be accepted after a restart'
            );
        } finally {
            await second.stop();
        }
    });

    test('imports the legacy SecretStorage token as a session on first start', async function () {
        this.timeout(20000);
        const store = createMemoryStore();
        const secrets = createFakeSecrets(LEGACY_TOKEN);
        const manager = createManager();
        manager.setResumeState({
            sessionStore: store,
            legacySecrets: secrets,
            workspaceId: 'ws-a',
            lastInterrupted: null
        });

        try {
            const started = await manager.start(createTestConfig(DYNAMIC_PORT));

            assert.strictEqual(
                (await requestStatus(started.port, LEGACY_TOKEN)).status,
                200,
                'a tab holding the pre-upgrade token must stay connected'
            );
            assert.ok(!secrets.values.has(sessionTokenKey('ws-a')), 'the legacy key must be retired after the import');

            const freshToken = await redeemBridgeToken(manager, started.port);
            assert.notStrictEqual(freshToken, LEGACY_TOKEN, 'redemption must mint a new token, not reuse the legacy one');
            assert.strictEqual((await requestStatus(started.port, freshToken)).status, 200);
        } finally {
            await manager.stop();
        }
    });

    test('still revokes sessions on restart when no persisted source is configured', async function () {
        this.timeout(20000);
        const first = createManager();
        let port: number;
        let token: string;

        try {
            const started = await first.start(createTestConfig(DYNAMIC_PORT));
            port = started.port;
            token = await redeemBridgeToken(first, port);
        } finally {
            await first.stop();
        }

        const second = createManager();
        try {
            const restarted = await second.start(createTestConfig(port));
            assert.strictEqual(
                (await requestStatus(restarted.port, token)).status,
                403,
                'without a persisted source the old behavior stays: cold start revokes'
            );
        } finally {
            await second.stop();
        }
    });

    test('rejects new work with 503 while shutting down', async function () {
        this.timeout(20000);
        const manager = createManager();
        manager.setResumeState({ sessionStore: createMemoryStore(), lastInterrupted: null });

        try {
            const started = await manager.start(createTestConfig(DYNAMIC_PORT));
            const token = await redeemBridgeToken(manager, started.port);
            manager.markShuttingDown();

            const response = await requestStatus(started.port, token);
            assert.strictEqual(response.status, 503);
            assert.strictEqual(response.retryAfter, '2');
        } finally {
            await manager.stop();
        }
    });

    test('reports a new instance id on every start and the interrupted call count', async function () {
        this.timeout(20000);
        const manager = createManager();
        const lastInterrupted = { count: 2, savedAt: '2026-10-22T02:10:00.000Z' };
        manager.setResumeState({ sessionStore: createMemoryStore(), lastInterrupted });

        try {
            const started = await manager.start(createTestConfig(DYNAMIC_PORT));
            assert.strictEqual(typeof started.instanceId, 'string');
            const token = await redeemBridgeToken(manager, started.port);
            const body = (await requestStatus(started.port, token)).body ?? {};
            const firstInstanceId = typeof body.gatewayInstanceId === 'string' ? body.gatewayInstanceId : null;
            assert.ok(firstInstanceId, 'status must expose the gateway instance id');
            assert.deepStrictEqual(body.lastInterrupted, lastInterrupted);

            const restarted = await manager.start(createTestConfig(started.port), { preserveBridgeSession: true });
            const after = (await requestStatus(restarted.port, token)).body ?? {};
            assert.notStrictEqual(after.gatewayInstanceId, firstInstanceId, 'a restart must change the instance id');
        } finally {
            await manager.stop();
        }
    });

    test('restore converges bound sessions onto licensed roots and revokes removed primary roots', async function () {
        this.timeout(20000);
        const rootA = path.join(os.tmpdir(), 'resume-root-a');
        const rootB = path.join(os.tmpdir(), 'resume-root-b');
        const rootGone = path.join(os.tmpdir(), 'resume-root-gone');
        const now = Date.now();
        const store = createMemoryStore();
        store.rows = [
            { token: 'legacy-unbound', siteId: 'chatgpt', connectedAt: 1, lastSeenAt: now },
            { token: 'bound-a', siteId: 'chatgpt', connectedAt: 2, lastSeenAt: now, primaryRoot: rootA, allowedRoots: [rootA, rootGone] },
            { token: 'bound-b', siteId: 'chatgpt', connectedAt: 3, lastSeenAt: now, primaryRoot: rootB, allowedRoots: [rootB] },
            { token: 'bound-gone', siteId: 'chatgpt', connectedAt: 4, lastSeenAt: now, primaryRoot: rootGone, allowedRoots: [rootGone] }
        ];
        const host = createDshHostServices({ workspaceRoots: [rootA, rootB], sink: () => undefined });
        const manager = createManager(host);
        manager.setResumeState({ sessionStore: store, lastInterrupted: null });

        try {
            const started = await manager.start(createTestConfig(DYNAMIC_PORT));
            const port = started.port;

            assert.strictEqual((await requestStatus(port, 'legacy-unbound')).status, 200);
            assert.strictEqual((await requestStatus(port, 'bound-a')).status, 200);
            assert.strictEqual((await requestStatus(port, 'bound-b')).status, 200);
            assert.strictEqual((await requestStatus(port, 'bound-gone')).status, 403);

            const statusA = (await requestStatus(port, 'bound-a')).body ?? {};
            assert.deepStrictEqual(statusA.sessionMount, {
                primaryWorkspaceId: createWorkspaceId(rootA),
                allowedWorkspaceIds: [createWorkspaceId(rootA)]
            });
            assert.deepStrictEqual(statusA.workspaces, [
                { workspaceId: createWorkspaceId(rootA), workspaceName: path.basename(rootA), isPrimary: true },
                { workspaceId: createWorkspaceId(rootB), workspaceName: path.basename(rootB), isPrimary: false }
            ]);
            assert.ok(!JSON.stringify(statusA).includes(os.tmpdir()), 'status must not leak absolute paths');

            const statusB = (await requestStatus(port, 'bound-b')).body ?? {};
            assert.deepStrictEqual(statusB.sessionMount, {
                primaryWorkspaceId: createWorkspaceId(rootB),
                allowedWorkspaceIds: [createWorkspaceId(rootB)]
            });
            const legacy = (await requestStatus(port, 'legacy-unbound')).body ?? {};
            assert.strictEqual(legacy.sessionMount, null);

            const persisted = store.rows ?? [];
            assert.deepStrictEqual(persisted.map(row => row.token), ['legacy-unbound', 'bound-a', 'bound-b']);
            assert.deepStrictEqual(persisted.find(row => row.token === 'bound-a')?.allowedRoots, [rootA]);
        } finally {
            await manager.stop();
        }
    });

    test('pairs a secondary root, exposes its mount in /v1/status, and persists updateSessionMount', async function () {
        this.timeout(20000);
        const rootA = path.join(os.tmpdir(), 'mount-root-a');
        const rootB = path.join(os.tmpdir(), 'mount-root-b');
        const store = createMemoryStore();
        const host = createDshHostServices({ workspaceRoots: [rootA, rootB], sink: () => undefined });
        const manager = createManager(host);
        manager.setResumeState({ sessionStore: store, lastInterrupted: null });
        const prompts: string[] = [];
        manager.setSessionRequestConfirmationHandler(prompt => {
            prompts.push(prompt.workspaceRoot ?? '');
            return Promise.resolve(true);
        });

        try {
            const started = await manager.start(createTestConfig(DYNAMIC_PORT));
            const pairResponse = await fetch(`http://127.0.0.1:${started.port}/v1/session/request`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: BRIDGE_EXTENSION_ORIGIN },
                body: JSON.stringify({ requestOrigin: TEST_SITE.address, workspaceId: createWorkspaceId(rootB) })
            });
            const pairBody = await pairResponse.json() as { bridgeCode: string };
            assert.strictEqual(pairResponse.status, 200);
            assert.deepStrictEqual(prompts, [rootB]);

            const redeemResponse = await fetch(`http://127.0.0.1:${started.port}/v1/bridge/redeem`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: BRIDGE_EXTENSION_ORIGIN },
                body: JSON.stringify({
                    bridgeCode: pairBody.bridgeCode,
                    browserExtensionVersion: TEST_EXTENSION_VERSION,
                    bridgeProtocolVersion: BRIDGE_PROTOCOL_VERSION
                })
            });
            const redeemed = await redeemResponse.json() as { token: string; workspaceId: string };
            assert.strictEqual(redeemed.workspaceId, createWorkspaceId(rootB));

            const before = (await requestStatus(started.port, redeemed.token)).body ?? {};
            assert.deepStrictEqual(before.sessionMount, {
                primaryWorkspaceId: createWorkspaceId(rootB),
                allowedWorkspaceIds: [createWorkspaceId(rootB)]
            });

            manager.updateSessionMount(redeemed.token, { primaryRoot: rootA, allowedRoots: [rootA, rootB] });
            await new Promise(resolve => setImmediate(resolve));
            const after = (await requestStatus(started.port, redeemed.token)).body ?? {};
            assert.deepStrictEqual(after.sessionMount, {
                primaryWorkspaceId: createWorkspaceId(rootA),
                allowedWorkspaceIds: [createWorkspaceId(rootA), createWorkspaceId(rootB)]
            });
            assert.deepStrictEqual(store.rows?.[0].allowedRoots, [rootA, rootB]);
            assert.strictEqual(store.rows?.[0].primaryRoot, rootA);
        } finally {
            await manager.stop();
        }
    });
});
