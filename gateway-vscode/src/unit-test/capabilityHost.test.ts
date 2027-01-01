import * as assert from 'assert';
import http from 'node:http';

import {
    bridgeSessionKey,
    createDshCapabilityHost,
    formatHostProjectRules
} from '../host/capabilityHost';
import { buildBridgeLocalTools } from '../host/bridgeToolLocalTools';
import type { Logger } from '../host/types';
import type { ToolExecutionContext } from '../tools/types';

const silentLogger: Logger = { info: () => undefined, warn: () => undefined, error: () => undefined };

async function withServer(
    handler: (req: http.IncomingMessage, body: string) => unknown,
    run: (baseUrl: string, bodies: string[]) => Promise<void>
): Promise<void> {
    const bodies: string[] = [];
    const server = http.createServer((req, res) => {
        let body = '';
        req.setEncoding('utf8');
        req.on('data', chunk => { body += chunk; });
        req.on('end', () => {
            bodies.push(body);
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify(handler(req, body)));
        });
    });
    const port = await new Promise<number>((resolve) => {
        server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port));
    });
    try {
        await run(`http://127.0.0.1:${port}`, bodies);
    } finally {
        await new Promise<void>(resolve => server.close(() => resolve()));
    }
}

suite('Capability host', () => {
    test('refuses non-loopback bridge URLs and non-bridge modes', () => {
        assert.strictEqual(createDshCapabilityHost({
            url: 'http://192.168.1.10:8080', token: 't', mode: 'bridge', logger: silentLogger
        }), undefined);
        assert.strictEqual(createDshCapabilityHost({
            url: 'http://127.0.0.1:34567', token: 't', mode: 'local', logger: silentLogger
        }), undefined);
    });

    test('fetches context over loopback HTTP with token header and formats DSH rules and skill tool guidance', async () => {
        await withServer(() => ({
            rulesMarkdown: '# Project Rules\nrule-body',
            roleMarkdown: 'Persona section body',
            skills: [{ name: 'demo', description: 'Demo skill' }]
        }), async (baseUrl) => {
            const host = createDshCapabilityHost({
                url: baseUrl, token: 'secret-token', mode: 'bridge', logger: silentLogger
            });
            const payload = await host?.fetchContext?.({ roots: ['/ws/a'], primaryRoot: '/ws/a', sessionToken: 'tok-123' });
            const text = formatHostProjectRules(payload ?? {});
            assert.ok(text.includes('rule-body'));
            assert.ok(text.includes('# Session System Instructions'));
            assert.ok(text.includes('# Available Skills'));
            assert.ok(text.includes('skill` tool') || text.includes('`skill` tool'));
            assert.ok(!text.includes('skillFilePath:'), 'skills without path must not advertise unreadable skillFilePath');

            const legacyText = formatHostProjectRules({
                skills: [{ name: 'local', description: 'local skill', path: '/ws/a/.agents/skills/local/SKILL.md' }]
            });
            assert.ok(legacyText.includes('skillFilePath: /ws/a/.agents/skills/local/SKILL.md'));
        });
    });

    test('fetchTools maps wire parameters to inputSchema and sends hashed sessionKey instead of raw token', async () => {
        await withServer(() => ({
            tools: [{
                name: 'read',
                description: 'Read a file',
                parameters: { type: 'object', properties: { file_path: { type: 'string' } }, required: ['file_path'] },
                annotations: { readOnlyHint: true }
            }]
        }), async (baseUrl, bodies) => {
            const host = createDshCapabilityHost({
                url: baseUrl, token: 'secret-token', mode: 'bridge', logger: silentLogger
            });
            const schemas = await host?.fetchTools?.({
                roots: ['/ws/a'], primaryRoot: '/ws/a', agentPreset: 'standard', sessionToken: 'raw-secret-bearer-token'
            });
            assert.strictEqual(schemas?.length, 1);
            assert.strictEqual(schemas?.[0].name, 'read');
            assert.deepStrictEqual(schemas?.[0].inputSchema, {
                type: 'object', properties: { file_path: { type: 'string' } }, required: ['file_path']
            });
            assert.deepStrictEqual(schemas?.[0].annotations, { readOnlyHint: true });

            const sent = JSON.parse(bodies[0]) as Record<string, unknown>;
            assert.strictEqual(sent.sessionKey, bridgeSessionKey('raw-secret-bearer-token'));
            assert.ok(!JSON.stringify(sent).includes('raw-secret-bearer-token'), 'raw session token must not be sent to execution bridge');
        });
    });

    test('bridge local tool wrappers pass native names/args through, never fall back on null, and assess command/sensitive risk', async () => {
        const executed: Array<{ name: string; args: Record<string, unknown> }> = [];
        const tools = buildBridgeLocalTools([
            { name: 'pwsh', description: 'Run shell', inputSchema: { type: 'object', required: ['command'] } },
            { name: 'read', description: 'Read file', inputSchema: { type: 'object', required: ['file_path'] } }
        ]);
        assert.strictEqual(tools.size, 2);

        const context = {
            workspaceRoot: '/ws/a',
            workspaceRoots: ['/ws/a'],
            capabilities: {
                mode: 'bridge',
                executeTool: (input: { name: string; args: Record<string, unknown> }) => {
                    executed.push({ name: input.name, args: input.args });
                    return Promise.resolve({ content: [{ type: 'text', text: 'native-ok' }], isError: false, success: true });
                }
            }
        } as unknown as ToolExecutionContext;

        const readTool = tools.get('read')!;
        const ok = await readTool.execute({ file_path: 'a.md', offset: 2 }, context);
        assert.strictEqual(ok.success, true);
        assert.deepStrictEqual(executed[0], { name: 'read', args: { file_path: 'a.md', offset: 2 } });

        const nullContext = {
            ...context,
            capabilities: { mode: 'bridge', executeTool: () => Promise.resolve(null) }
        } as unknown as ToolExecutionContext;
        const failed = await readTool.execute({ file_path: 'a.md' }, nullContext);
        assert.strictEqual(failed.isError, true);
        assert.ok(failed.content[0]?.text?.includes('No local fallback'), 'bridge failure must never silently run local fallback');

        const pwsh = tools.get('pwsh')!;
        const risk = await pwsh.assessRisk!({ command: 'echo hi' }, context);
        assert.strictEqual(risk.assessment.level === 'blocked', false);

        const sensitive = await readTool.assessRisk!({ file_path: '.env' }, context);
        assert.strictEqual(sensitive.assessment.level, 'requires_confirmation');
    });
});
