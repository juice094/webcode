import './vscodeStub';

import * as assert from 'assert';
import * as os from 'os';
import * as path from 'path';
import type express from 'express';

import { formatApprovalAuditEvent, type ApprovalAuditEvent } from '../gateway/approvalAudit';
import { CommandApprovalManager } from '../gateway/commandApproval';
import { createWorkspaceId } from '../gateway/bridgeRoute';
import { sessionTokenRef } from '../gateway/writeLock';
import { WriteLockManager } from '../gateway/writeLockManager';
import { createToolCallHandler, type ToolCallHandlerOptions } from '../gateway/toolCallRoute';
import type { LocalTool, ToolExecutionContext, ToolResult } from '../tools';
import { normalizeWorkspaceRootKey } from '../tools/workspacePath';

const LONG_TIMEOUT_MS = 60_000;
const SHORT_TIMEOUT_MS = 25;

suite('WriteLockManager', () => {
    test('normalizes trailing separators and Windows casing without breaking filesystem roots', () => {
        const root = path.join(os.tmpdir(), 'lock-root');
        assert.strictEqual(
            normalizeWorkspaceRootKey(`${root}${path.sep}`),
            normalizeWorkspaceRootKey(root)
        );
        if (process.platform === 'win32') {
            assert.strictEqual(
                normalizeWorkspaceRootKey(root.toUpperCase()),
                normalizeWorkspaceRootKey(root.toLowerCase())
            );
        }
        const filesystemRoot = path.parse(path.resolve(root)).root;
        const expectedRoot = process.platform === 'win32' ? filesystemRoot.toLowerCase() : filesystemRoot;
        assert.strictEqual(normalizeWorkspaceRootKey(filesystemRoot), expectedRoot);
    });

    test('serializes same-root tokens FIFO and times out a queued writer', async () => {
        let now = 1_000;
        const manager = new WriteLockManager({ timeoutMs: SHORT_TIMEOUT_MS, now: () => now });
        const rootKey = normalizeWorkspaceRootKey('/workspace/a');

        assert.deepStrictEqual(await manager.acquire('/workspace/a/', 'token-a'), { status: 'acquired' });
        const waiting = manager.acquire('/workspace/a', 'token-b');
        now += SHORT_TIMEOUT_MS + 1;

        assert.deepStrictEqual(await waiting, {
            status: 'timeout',
            holderRef: sessionTokenRef('token-a'),
            waitMs: SHORT_TIMEOUT_MS + 1
        });
        assert.deepStrictEqual(manager.snapshot().get(rootKey), {
            holderRef: sessionTokenRef('token-a'),
            pending: 0
        });
        assert.strictEqual(readTokenRoots(manager).has('token-b'), false);

        manager.release('/workspace/a', 'token-a');
        assert.strictEqual(manager.snapshot().get(rootKey)?.holderRef, null);
    });

    test('lets different roots and one token across roots proceed in parallel', async () => {
        const manager = new WriteLockManager({ timeoutMs: LONG_TIMEOUT_MS });
        const keyA = normalizeWorkspaceRootKey('/workspace/a');
        const keyB = normalizeWorkspaceRootKey('/workspace/b');
        const keyC = normalizeWorkspaceRootKey('/workspace/c');

        assert.deepStrictEqual(await manager.acquire('/workspace/a', 'token-a'), { status: 'acquired' });
        assert.deepStrictEqual(await manager.acquire('/workspace/b', 'token-a'), { status: 'acquired' });
        assert.deepStrictEqual(await manager.acquire('/workspace/c', 'token-b'), { status: 'acquired' });

        assert.deepStrictEqual([...(readTokenRoots(manager).get('token-a') ?? [])].sort(), [keyA, keyB].sort());
        assert.deepStrictEqual([...(readTokenRoots(manager).get('token-b') ?? [])], [keyC]);
        manager.release('/workspace/a', 'token-a');
        assert.strictEqual(manager.snapshot().get(keyA)?.holderRef, null);
        assert.strictEqual(manager.snapshot().get(keyB)?.holderRef, sessionTokenRef('token-a'));

        manager.release('/workspace/b', 'token-a');
        manager.release('/workspace/c', 'token-b');
        assert.strictEqual(readTokenRoots(manager).size, 0);
    });

    test('reference-counts same-token re-entry so an external session waits for the final release', async () => {
        const manager = new WriteLockManager({ timeoutMs: LONG_TIMEOUT_MS });
        const rootKey = normalizeWorkspaceRootKey('/workspace/a');

        await manager.acquire('/workspace/a', 'token-a');
        await manager.acquire('/workspace/a', 'token-a');
        let externalSettled = false;
        const external = manager.acquire('/workspace/a', 'token-b').then(result => {
            externalSettled = true;
            return result;
        });

        manager.release('/workspace/a', 'token-a');
        await settle();
        assert.strictEqual(externalSettled, false, 'first release must not drop the second hold');
        assert.deepStrictEqual(manager.snapshot().get(rootKey), {
            holderRef: sessionTokenRef('token-a'),
            pending: 1
        });

        manager.release('/workspace/a', 'token-a');
        assert.deepStrictEqual(await external, { status: 'acquired' });
        manager.release('/workspace/a', 'token-b');
        assert.strictEqual(manager.snapshot().get(rootKey)?.holderRef, null);
    });

    test('releaseForTokens clears held counts and queued waiters across roots', async () => {
        const manager = new WriteLockManager({ timeoutMs: LONG_TIMEOUT_MS });
        const keyA = normalizeWorkspaceRootKey('/workspace/a');
        const keyB = normalizeWorkspaceRootKey('/workspace/b');

        await manager.acquire('/workspace/a', 'token-a');
        await manager.acquire('/workspace/a', 'token-a');
        await manager.acquire('/workspace/b', 'token-a');
        const queuedB = manager.acquire('/workspace/a', 'token-b');
        const queuedCOnB = manager.acquire('/workspace/b', 'token-c');
        const queuedCOnA = manager.acquire('/workspace/a', 'token-c');

        manager.releaseForTokens(['token-a', 'token-b']);

        assert.deepStrictEqual(await queuedB, { status: 'revoked' });
        assert.deepStrictEqual(await queuedCOnA, { status: 'acquired' });
        assert.deepStrictEqual(await queuedCOnB, { status: 'acquired' });
        assert.strictEqual(readTokenRoots(manager).has('token-a'), false);
        assert.strictEqual(readTokenRoots(manager).has('token-b'), false);
        assert.deepStrictEqual([...(readTokenRoots(manager).get('token-c') ?? [])].sort(), [keyA, keyB].sort());

        manager.release('/workspace/a', 'token-c');
        manager.release('/workspace/b', 'token-c');
        assert.strictEqual(readTokenRoots(manager).size, 0);
        assert.strictEqual(manager.snapshot().get(keyA)?.holderRef, null);
        assert.strictEqual(manager.snapshot().get(keyB)?.holderRef, null);
    });

    test('revokes an immediate grant that is force-released before its continuation runs', async () => {
        const manager = new WriteLockManager({ timeoutMs: LONG_TIMEOUT_MS });
        const rootKey = normalizeWorkspaceRootKey('/workspace/a');

        const pending = manager.acquire('/workspace/a', 'token-a');
        manager.releaseForTokens(['token-a']);

        assert.deepStrictEqual(await pending, { status: 'revoked' });
        assert.strictEqual(manager.snapshot().get(rootKey)?.holderRef, null);
        assert.strictEqual(readTokenRoots(manager).size, 0);
    });

    test('cleans the reverse index after abort and timeout on multiple roots', async () => {
        const manager = new WriteLockManager({ timeoutMs: SHORT_TIMEOUT_MS });
        await manager.acquire('/workspace/a', 'holder-a');
        await manager.acquire('/workspace/b', 'holder-b');

        const controller = new AbortController();
        const abortedA = manager.acquire('/workspace/a', 'token-x', controller.signal);
        const timedOutB = manager.acquire('/workspace/b', 'token-x');
        controller.abort();

        assert.deepStrictEqual(await abortedA, { status: 'cancelled' });
        assert.strictEqual(readTokenRoots(manager).get('token-x')?.has(normalizeWorkspaceRootKey('/workspace/b')), true);
        assert.strictEqual((await timedOutB).status, 'timeout');
        assert.strictEqual(readTokenRoots(manager).has('token-x'), false);

        manager.release('/workspace/a', 'holder-a');
        manager.release('/workspace/b', 'holder-b');
    });

    test('audits workspaceId and token digests without leaking raw tokens', async () => {
        const audit: ApprovalAuditEvent[] = [];
        const manager = new WriteLockManager({
            timeoutMs: SHORT_TIMEOUT_MS,
            audit: event => audit.push(event)
        });
        const root = path.join(os.tmpdir(), 'audit-root');
        const expectedWorkspaceId = createWorkspaceId(normalizeWorkspaceRootKey(root));

        await manager.acquire(root, 'raw-secret-token');
        await manager.acquire(root, 'other-secret-token');
        manager.release(root, 'raw-secret-token');

        assert.ok(audit.length >= 4);
        for (const event of audit) {
            assert.strictEqual(event.workspaceId, expectedWorkspaceId);
            const serialized = formatApprovalAuditEvent(event);
            const parsed = JSON.parse(serialized) as Record<string, unknown>;
            assert.strictEqual(parsed.workspaceId, expectedWorkspaceId);
            assert.ok(!serialized.includes('raw-secret-token'));
            assert.ok(!serialized.includes('other-secret-token'));
        }
        assert.strictEqual(audit[0].sessionRef, sessionTokenRef('raw-secret-token'));
    });
});

suite('WriteLockManager in the tool call route', () => {
    test('two concurrent same-token writes keep an external session waiting until both finish', async () => {
        const root = path.join(os.tmpdir(), 'route-lock-root');
        const started: string[] = [];
        const releases = new Map<string, () => void>();
        let notifyBothStarted: (() => void) | undefined;
        let notifyExternalStarted: (() => void) | undefined;
        let notifyExternalQueued: (() => void) | undefined;
        const bothStarted = new Promise<void>(resolve => { notifyBothStarted = resolve; });
        const externalStarted = new Promise<void>(resolve => { notifyExternalStarted = resolve; });
        const externalQueued = new Promise<void>(resolve => { notifyExternalQueued = resolve; });
        const manager = new WriteLockManager({
            timeoutMs: LONG_TIMEOUT_MS,
            audit: event => {
                if (event.event === 'write_lock_queued') {
                    notifyExternalQueued?.();
                }
            }
        });
        const tool: LocalTool = {
            definition: {
                name: 'write_file',
                description: 'test write tool',
                inputSchema: { type: 'object', properties: {}, additionalProperties: true }
            },
            execute: args => {
                started.push(String(args.tag));
                if (started.length === 2) {
                    notifyBothStarted?.();
                } else if (started.length === 3) {
                    notifyExternalStarted?.();
                }
                return new Promise<ToolResult>(resolve => {
                    releases.set(String(args.tag), () => resolve({ content: [] }));
                });
            }
        };
        const options: ToolCallHandlerOptions = {
            commandApprovalManager: new CommandApprovalManager(),
            createToolExecutionContext: () => (
                { workspaceRoot: root, workspaceRoots: [root] } as unknown as ToolExecutionContext
            ),
            error: () => undefined,
            getToolDefinition: () => tool.definition,
            getWorkspaceRoot: () => root,
            localTools: new Map([[tool.definition.name, tool]]),
            log: () => undefined,
            toolRouter: new Map(),
            writeLock: manager
        };
        const handler = createToolCallHandler(options);

        const first = invokeWrite(handler, 'first', 'token-a');
        const second = invokeWrite(handler, 'second', 'token-a');
        await bothStarted;
        const external = invokeWrite(handler, 'external', 'token-b');
        await externalQueued;
        assert.deepStrictEqual([...started].sort(), ['first', 'second']);

        releases.get('first')?.();
        await first;
        await settle();
        assert.deepStrictEqual([...started].sort(), ['first', 'second'], 'external write must wait for the second same-token call');
        assert.strictEqual(
            manager.snapshot().get(normalizeWorkspaceRootKey(root))?.holderRef,
            sessionTokenRef('token-a')
        );

        releases.get('second')?.();
        await second;
        await externalStarted;
        assert.strictEqual(started[2], 'external');
        assert.deepStrictEqual([...started].sort(), ['external', 'first', 'second']);

        releases.get('external')?.();
        await external;
        assert.strictEqual(manager.snapshot().get(normalizeWorkspaceRootKey(root))?.holderRef, null);
    });
});

function readTokenRoots(manager: WriteLockManager): Map<string, Set<string>> {
    return (manager as unknown as { tokenRoots: Map<string, Set<string>> }).tokenRoots;
}

async function invokeWrite(
    handler: express.RequestHandler,
    tag: string,
    sessionToken: string
): Promise<void> {
    const response = {
        status: () => response,
        json: () => response
    };
    await Promise.resolve(handler(
        {
            body: { name: 'write_file', arguments: { path: `${tag}.txt`, tag } },
            bridgeSession: { token: sessionToken, siteId: 'chatgpt', connectedAt: 0, lastSeenAt: 0 }
        } as unknown as express.Request,
        response as unknown as express.Response,
        () => undefined
    ));
}

function settle(): Promise<void> {
    return new Promise(resolve => setImmediate(resolve));
}
