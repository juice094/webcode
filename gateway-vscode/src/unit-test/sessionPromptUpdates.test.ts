import './vscodeStub';

import * as assert from 'assert';
import type express from 'express';

import { CommandApprovalManager } from '../gateway/commandApproval';
import { createToolCallHandler, type ToolCallHandlerOptions } from '../gateway/toolCallRoute';
import {
    formatWorkspaceCatalogUpdate,
    parseSessionOptionCatalog,
    workspaceCatalogSignature,
    type SessionOptionCatalog
} from '../gateway/sessionOptions';
import { SessionPromptUpdates } from '../gateway/sessionStateControl';
import type { LocalTool, ToolExecutionContext } from '../tools';

function catalog(...names: string[]): SessionOptionCatalog {
    return {
        workspaces: names.map((name, index) => ({ workspaceId: `id-${index}`, workspaceName: name })),
        agentPresets: []
    };
}

suite('Incremental workspace system-prompt section', () => {
    test('emits an initial section and only a replacement section when the catalog changes', () => {
        const initial = formatWorkspaceCatalogUpdate(undefined, catalog('alpha', 'beta'));
        assert.ok(initial?.includes('host-workspace-options'));
        assert.ok(initial?.includes('- alpha'));
        assert.ok(!initial?.includes('were replaced'));
        assert.strictEqual(formatWorkspaceCatalogUpdate('unchanged', undefined), undefined);

        const changed = formatWorkspaceCatalogUpdate(
            JSON.stringify([['id-0', 'alpha'], ['id-1', 'beta']]),
            catalog('alpha', 'gamma')
        );
        assert.ok(changed?.includes('The earlier instructions from host-workspace-options were replaced.'));
        assert.ok(changed?.includes('- gamma'));
        assert.ok(!changed?.includes('- beta'));
        const stable = catalog('stable');
        assert.strictEqual(formatWorkspaceCatalogUpdate(workspaceCatalogSignature(stable), stable), undefined);
    });

    test('tracks committed section versions per browser session and marks capability snapshot admission', () => {
        const updates = new SessionPromptUpdates();
        const first = catalog('alpha');
        const second = catalog('alpha', 'beta');
        assert.strictEqual(updates.consume('token-a', 'get_capability_snapshot', first), undefined);
        assert.strictEqual(updates.consume('token-a', 'read_file', first), undefined);
        const delta = updates.consume('token-a', 'read_file', second);
        assert.ok(delta?.includes('were replaced'));
        assert.ok(delta?.includes('- beta'));
        assert.strictEqual(updates.consume('token-a', 'read_file', second), undefined);
        const firstTool = updates.consume('token-b', 'read_file', second);
        assert.ok(firstTool?.includes('- beta'));
        assert.ok(!firstTool?.includes('were replaced'));
        assert.strictEqual(updates.consume(undefined, 'read_file', second), undefined);
        assert.ok(parseSessionOptionCatalog(JSON.stringify(second))?.workspaces.length === 2);
    });

    test('successful tool result carries systemUpdate only when the section changes', async () => {
        let current = catalog('alpha');
        const updates = new SessionPromptUpdates();
        const tool: LocalTool = {
            definition: { name: 'echo_tool', description: 'test', inputSchema: { type: 'object', properties: {} } },
            execute: () => Promise.resolve({ content: [{ type: 'text', text: 'ok' }] })
        };
        const localTools = new Map<string, LocalTool>([['echo_tool', tool]]);
        const options: ToolCallHandlerOptions = {
            commandApprovalManager: new CommandApprovalManager(),
            createToolExecutionContext: () => ({}) as ToolExecutionContext,
            error: () => undefined,
            getSystemUpdate: (token, name) => updates.consume(token, name, current),
            getToolCallTimeoutMs: () => 0,
            getToolDefinition: name => name === 'echo_tool' ? tool.definition : null,
            getWorkspaceRoot: () => process.cwd(),
            localTools,
            log: () => undefined,
            toolRouter: new Map()
        };
        const handler = createToolCallHandler(options);
        const invoke = async (): Promise<Record<string, unknown>> => {
            let responseBody: Record<string, unknown> = {};
            const response = {
                status() { return response; },
                json(value: Record<string, unknown>) { responseBody = value; return response; }
            };
            await Promise.resolve(handler(
                { body: { name: 'echo_tool', arguments: {} }, bridgeSession: { token: 'token-a' } } as unknown as express.Request,
                response as unknown as express.Response,
                () => undefined
            ));
            return responseBody;
        };
        const first = await invoke();
        assert.ok(String(first.systemUpdate).includes('host-workspace-options'));
        assert.ok(!String(first.systemUpdate).includes('were replaced'));
        const unchanged = await invoke();
        assert.strictEqual(unchanged.systemUpdate, undefined);
        current = catalog('alpha', 'beta');
        const changed = await invoke();
        assert.ok(String(changed.systemUpdate).includes('were replaced'));
        assert.ok(String(changed.systemUpdate).includes('- beta'));
    });
});
