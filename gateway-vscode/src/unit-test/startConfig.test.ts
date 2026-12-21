import * as assert from 'assert';
import * as os from 'os';
import * as path from 'path';

import { resolveGatewayStartConfig } from '../gateway/startConfig';
import { createDshConfigStore } from '../host/dshHost';

function resolveFromValues(values: Record<string, unknown>) {
    const warnings: string[] = [];
    const config = resolveGatewayStartConfig(createDshConfigStore(values), {
        workspaceRoot: os.tmpdir(),
        output: { appendLine: line => warnings.push(line) }
    });
    return { config, warnings };
}

suite('Shared gateway start config', () => {
    test('headless config store honors user custom content end to end', () => {
        const { config } = resolveFromValues({
            idleTimeoutMinutes: 45,
            sessionIdleTimeoutMinutes: 15,
            writeLockTimeoutMs: 45000,
            aiSites: [
                { id: 'deepseek', name: 'DeepSeek', address: 'https://chat.deepseek.com/custom' },
                {
                    id: 'custom-ai',
                    name: 'Custom AI',
                    address: 'https://ai.example.com/chat',
                    selectors: {
                        messageBlocks: '.msg',
                        codeBlocks: 'pre',
                        inputArea: '#input',
                        sendButton: '#send',
                        stopButton: '#stop'
                    }
                }
            ],
            servers: {
                docs: { type: 'stdio', command: 'node', args: ['server.js'] },
                filesystem: { type: 'stdio', command: 'legacy' }
            },
            skillDirectories: ['.agents/skills', 42],
            commandShell: { path: 'C:\\tools\\bash.exe' },
            command: {
                requireApproval: false,
                allowedRoots: [os.homedir()],
                denyRules: ['git push --force'],
                allowRules: ['git status']
            },
            timeouts: {
                approvalTtlSeconds: 300,
                bridgeCodeTtlSeconds: 180,
                bridgeRequestMs: 90000,
                browserLaunchWaitMs: 20000,
                commandExecutionMs: 120000,
                commandExecutionMaxMs: 300000,
                toolCallMs: 45000
            }
        });

        assert.strictEqual(config.idleTimeoutMs, 45 * 60_000);
        assert.strictEqual(config.sessionIdleTimeoutMinutes, 15);
        assert.strictEqual(config.writeLockTimeoutMs, 45000);
        assert.ok(config.aiSites?.some(site => site.id === 'custom-ai'));
        assert.strictEqual(
            config.aiSites?.find(site => site.id === 'deepseek')?.address,
            'https://chat.deepseek.com/custom'
        );
        assert.ok(config.allowedOrigins.includes('https://ai.example.com'));
        assert.deepStrictEqual(Object.keys(config.mcpServers), ['docs']);
        assert.deepStrictEqual(config.skillDirectories, ['.agents/skills']);
        assert.strictEqual(config.commandShellPath, path.normalize('C:\\tools\\bash.exe'));
        assert.strictEqual(config.commandRequireApproval, false);
        assert.strictEqual(config.commandAllowedRoots?.length, 1);
        assert.deepStrictEqual(config.commandDenyRules, ['git push --force']);
        assert.deepStrictEqual(config.commandAllowRules, ['git status']);
        assert.strictEqual(config.approvalTtlMs, 300_000);
        assert.strictEqual(config.bridgeCodeTtlMs, 180_000);
        assert.strictEqual(config.bridgeRequestMs, 90000);
        assert.strictEqual(config.browserLaunchWaitMs, 20000);
        assert.strictEqual(config.commandExecutionMs, 120000);
        assert.strictEqual(config.commandExecutionMaxMs, 300000);
        assert.strictEqual(config.toolCallMs, 45000);
    });

    test('malformed WEBCODE_CONFIG sections fall back safely', () => {
        const { config, warnings } = resolveFromValues({
            aiSites: 'not-an-array',
            servers: 'not-an-object',
            skillDirectories: 123,
            command: { allowedRoots: [path.join(os.tmpdir(), 'missing-webcode-root')] }
        });

        assert.ok((config.aiSites?.length ?? 0) > 0);
        assert.deepStrictEqual(config.mcpServers, {});
        assert.deepStrictEqual(config.skillDirectories, []);
        assert.deepStrictEqual(config.commandAllowedRoots, []);
        assert.strictEqual(config.commandRequireApproval, true);
        assert.ok(warnings.length > 0);
    });
});
