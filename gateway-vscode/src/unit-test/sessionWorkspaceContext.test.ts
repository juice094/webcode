import './vscodeStub';

import * as assert from 'assert';
import * as path from 'path';
import type express from 'express';

import { GatewayManager } from '../gateway';
import type { BridgeSessionRecord } from '../gateway/bridgeSession';
import { CommandApprovalManager } from '../gateway/commandApproval';
import {
    createToolCallHandler,
    createToolPreflightHandler,
    type ToolCallHandlerOptions
} from '../gateway/toolCallRoute';
import { resolveSessionWorkspaceView } from '../gateway/toolCallWiring';
import { createDefaultGatewayHostServices, type Logger } from '../host/types';
import type { LocalTool, ToolExecutionContext } from '../tools';
import type { ToolRiskPreflight } from '../tools/types';

type BoundSession = BridgeSessionRecord & {
    allowedRoots?: readonly string[];
    primaryRoot?: string;
};

const TEST_LOGGER: Logger = {
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined
};

suite('Session-scoped tool execution context', () => {
    test('keeps unbound sessions on the full licensed roots and primary root', () => {
        const rootA = path.join(process.cwd(), 'root-a');
        const rootB = path.join(process.cwd(), 'root-b');
        const commandRoots = [path.join(rootB, 'scripts')];
        const workspace = {
            getWorkspaceRoots: () => [rootA, rootB],
            getPrimaryWorkspaceRoot: () => rootA
        };
        const manager = createManager([rootA, rootB], rootA, commandRoots);
        const createContext = readContextFactory(manager);
        const unboundSession = createSession('token-unbound');

        for (const session of [undefined, null, unboundSession]) {
            const view = resolveSessionWorkspaceView(workspace, commandRoots, session);
            assert.deepStrictEqual(view.workspaceRoots, [rootA, rootB]);
            assert.strictEqual(view.workspaceRoot, rootA);
            assert.strictEqual(view.commandAllowedRoots, commandRoots);

            const context = createContext(session);
            assert.deepStrictEqual(context.workspaceRoots, [rootA, rootB]);
            assert.strictEqual(context.workspaceRoot, rootA);
            assert.strictEqual(context.commandAllowedRoots, commandRoots);
        }
    });

    test('intersects bound roots with licensed roots and narrows command roots', () => {
        const rootA = path.join(process.cwd(), 'root-a');
        const rootB = path.join(process.cwd(), 'root-b');
        const rootC = path.join(process.cwd(), 'root-c');
        const rootBScript = path.join(rootB, 'scripts');
        const rootCScript = path.join(rootC, 'scripts');
        const manager = createManager([rootA, rootB], rootA, [rootBScript, rootCScript, rootA]);
        const createContext = readContextFactory(manager);

        const bound = createBoundSession('token-bound', {
            allowedRoots: [`${rootB}${path.sep}`],
            primaryRoot: rootB
        });
        const context = createContext(bound);
        assert.deepStrictEqual(context.workspaceRoots, [rootB]);
        assert.strictEqual(context.workspaceRoot, rootB);
        assert.deepStrictEqual(context.commandAllowedRoots, [rootBScript]);

        const multi = createContext(createBoundSession('token-multi', {
            allowedRoots: [rootA, rootB],
            primaryRoot: rootA
        }));
        assert.deepStrictEqual(multi.commandAllowedRoots, [rootBScript, rootA, rootB]);

        const empty = createContext(createBoundSession('token-empty', { allowedRoots: [] }));
        assert.deepStrictEqual(empty.workspaceRoots, []);
        assert.strictEqual(empty.workspaceRoot, null);
        assert.deepStrictEqual(empty.commandAllowedRoots, []);

        const unlicensed = createContext(createBoundSession('token-other', { allowedRoots: [rootC] }));
        assert.deepStrictEqual(unlicensed.workspaceRoots, []);
        assert.strictEqual(unlicensed.workspaceRoot, null);
    });

    test('passes the request bridgeSession to both preflight and execution contexts', async () => {
        const rootA = path.join(process.cwd(), 'root-a');
        const rootB = path.join(process.cwd(), 'root-b');
        const session = createSession('token-request');
        const seenSessions: Array<BridgeSessionRecord | null | undefined> = [];
        const seenRoots: Array<string | null> = [];
        const assessment: ToolRiskPreflight = {
            assessment: { level: 'allowed', reasons: [] },
            fingerprint: 'fingerprint'
        };
        const tool: LocalTool = {
            definition: {
                name: 'execute_command',
                description: 'test command tool',
                inputSchema: { type: 'object', properties: {}, additionalProperties: true }
            },
            assessRisk: (_args, context) => {
                seenRoots.push(context.workspaceRoot);
                return Promise.resolve(assessment);
            },
            execute: (_args, context) => {
                seenRoots.push(context.workspaceRoot);
                return Promise.resolve({ content: [] });
            }
        };
        const options: ToolCallHandlerOptions = {
            commandApprovalManager: new CommandApprovalManager(),
            createToolExecutionContext: current => {
                seenSessions.push(current);
                return { workspaceRoot: rootB, workspaceRoots: [rootB] } as unknown as ToolExecutionContext;
            },
            error: () => undefined,
            getToolDefinition: () => tool.definition,
            getWorkspaceRoot: () => rootA,
            localTools: new Map([[tool.definition.name, tool]]),
            log: () => undefined,
            toolRouter: new Map()
        };
        const request = {
            body: { name: 'execute_command', arguments: { command: 'git status' } },
            bridgeSession: session
        } as unknown as express.Request;
        const response = {
            status: () => response,
            json: () => response
        } as unknown as express.Response;

        await Promise.resolve(createToolPreflightHandler(options)(request, response, () => undefined));
        await Promise.resolve(createToolCallHandler(options)(request, response, () => undefined));

        assert.deepStrictEqual(seenSessions, [session, session]);
        assert.deepStrictEqual(seenRoots, [rootB, rootB, rootB]);
    });
});

function createManager(
    roots: string[],
    primaryRoot: string,
    commandAllowedRoots: string[]
): GatewayManager {
    const host = {
        ...createDefaultGatewayHostServices(),
        workspace: {
            getWorkspaceRoots: () => roots,
            getPrimaryWorkspaceRoot: () => primaryRoot,
            getWorkspaceFolders: () => []
        }
    };
    const manager = new GatewayManager(TEST_LOGGER, process.cwd(), {}, { host });
    (manager as unknown as { commandAllowedRoots: string[] }).commandAllowedRoots = commandAllowedRoots;
    return manager;
}

function readContextFactory(
    manager: GatewayManager
): (session?: BridgeSessionRecord | null) => ToolExecutionContext {
    return (manager as unknown as {
        createToolExecutionContext: (session?: BridgeSessionRecord | null) => ToolExecutionContext;
    }).createToolExecutionContext.bind(manager);
}

function createSession(token: string): BridgeSessionRecord {
    return { token, siteId: 'chatgpt', connectedAt: 0, lastSeenAt: 0 };
}

function createBoundSession(
    token: string,
    binding: { allowedRoots?: readonly string[]; primaryRoot?: string }
): BoundSession {
    return { ...createSession(token), ...binding };
}
