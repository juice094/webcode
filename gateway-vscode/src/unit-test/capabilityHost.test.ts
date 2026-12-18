import * as assert from 'assert';
import http from 'node:http';

import {
    createDshCapabilityHost,
    formatHostProjectRules,
    wrapToolsWithCapabilityHost
} from '../host/capabilityHost';
import type { Logger } from '../host/types';
import type { LocalTool, ToolExecutionContext } from '../tools/types';

const silentLogger: Logger = { info: () => undefined, warn: () => undefined, error: () => undefined };

suite('Capability host', () => {
    test('refuses non-loopback bridge URLs and non-bridge modes', () => {
        assert.strictEqual(createDshCapabilityHost({
            url: 'http://192.168.1.10:8080', token: 't', mode: 'bridge', logger: silentLogger
        }), undefined);
        assert.strictEqual(createDshCapabilityHost({
            url: 'http://127.0.0.1:34567', token: 't', mode: 'local', logger: silentLogger
        }), undefined);
    });

    test('wraps bridged tools, falls back to local execute when host returns null, and keeps other tools untouched', async () => {
        const calls: string[] = [];
        const localTool: LocalTool = {
            definition: { name: 'read_file', description: 'read', inputSchema: { type: 'object' } },
            execute: () => {
                calls.push('local');
                return Promise.resolve({ content: [{ type: 'text', text: 'local-result' }] });
            }
        };
        const otherTool: LocalTool = {
            definition: { name: 'attach_file', description: 'attach', inputSchema: { type: 'object' } },
            execute: () => Promise.resolve({ content: [{ type: 'text', text: 'attached' }] })
        };
        const tools = wrapToolsWithCapabilityHost(
            new Map([['read_file', localTool], ['attach_file', otherTool]]),
            {
                mode: 'bridge',
                executeTool: ({ name }) => {
                    calls.push(`remote:${name}`);
                    return Promise.resolve(null);
                }
            }
        );
        assert.strictEqual(tools.get('attach_file'), otherTool);

        const context = { workspaceRoot: '/ws/a', workspaceRoots: ['/ws/a'] } as unknown as ToolExecutionContext;
        const result = await tools.get('read_file')!.execute({ path: 'a.md' }, context);
        assert.deepStrictEqual(calls, ['remote:read_file', 'local']);
        assert.strictEqual(result.content[0]?.text, 'local-result');
    });

    test('fetches context over loopback HTTP with token header and formats rules plus skills', async () => {
        const seenTokens: Array<string | string[] | undefined> = [];
        const server = http.createServer((req, res) => {
            seenTokens.push(req.headers['x-webcode-host-token']);
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({
                rulesMarkdown: '# Project Rules\nrule-body',
                skills: [{ name: 'demo', description: 'Demo skill', path: '/ws/a/.agents/skills/demo/SKILL.md' }]
            }));
        });
        const port = await new Promise<number>((resolve) => {
            server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port));
        });
        try {
            const host = createDshCapabilityHost({
                url: `http://127.0.0.1:${port}`,
                token: 'secret-token',
                mode: 'bridge',
                logger: silentLogger
            });
            const payload = await host?.fetchContext?.({ roots: ['/ws/a'], primaryRoot: '/ws/a' });
            assert.deepStrictEqual(seenTokens, ['secret-token']);
            const text = formatHostProjectRules(payload ?? {});
            assert.ok(text.includes('rule-body'));
            assert.ok(text.includes('# Host Skills'));
            assert.ok(text.includes('skillFilePath: /ws/a/.agents/skills/demo/SKILL.md'));
        } finally {
            await new Promise<void>(resolve => server.close(() => resolve()));
        }
    });

    test('forwards quiet unchanged on the host bridge execution request', async () => {
        let seenArgs: Record<string, unknown> | undefined;
        let seenAgentPreset: string | undefined;
        const executeCommandLike: LocalTool = {
            definition: { name: 'execute_command', description: 'cmd', inputSchema: { type: 'object' } },
            execute: () => Promise.resolve({ content: [{ type: 'text', text: 'local' }] })
        };
        const tools = wrapToolsWithCapabilityHost(
            new Map([['execute_command', executeCommandLike]]),
            {
                mode: 'bridge',
                executeTool: (input) => {
                    seenArgs = input.args;
                    seenAgentPreset = input.agentPreset;
                    return Promise.resolve({
                        content: [{ type: 'text', text: 'Command completed successfully.' }],
                        isError: false,
                        success: true
                    });
                }
            }
        );
        const context = {
            workspaceRoot: '/ws/a',
            workspaceRoots: ['/ws/a'],
            agentPreset: 'review'
        } as unknown as ToolExecutionContext;
        const result = await tools.get('execute_command')!.execute(
            { command: 'echo hi', quiet: true },
            context
        );
        assert.deepStrictEqual(seenArgs, { command: 'echo hi', quiet: true });
        assert.strictEqual(seenAgentPreset, 'review');
        assert.strictEqual(result.success, true);
    });
});
