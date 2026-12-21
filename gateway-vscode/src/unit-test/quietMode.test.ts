import './vscodeStub';

import * as assert from 'assert';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';

import { editFileTool } from '../tools/editFileTool';
import { executeCommandTool } from '../tools/executeCommandTool';
import { readFileTool } from '../tools/readFileTool';
import { writeFileTool } from '../tools/writeFileTool';
import type { ToolExecutionContext, ToolResult } from '../tools';
import { validateToolArguments } from '../schemaValidation';

function readToolText(result: ToolResult): string {
    return result.content
        .map(entry => entry.text)
        .filter((text): text is string => typeof text === 'string')
        .join('\n');
}

function createCommandContext(): ToolExecutionContext {
    return {
        workspaceRoot: process.cwd(),
        commandAllowedRoots: [],
        commandExecutionMs: 60_000
    } as unknown as ToolExecutionContext;
}

async function withTempWorkspace(run: (workspaceRoot: string) => Promise<void>): Promise<void> {
    const workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'webcode-quiet-'));
    try {
        await run(workspaceRoot);
    } finally {
        await fs.rm(workspaceRoot, { recursive: true, force: true });
    }
}

suite('quiet mode: tool schema and success contract', function () {
    this.timeout(20_000);

    test('exposes quiet on write/execute tools and keeps it off read tools', () => {
        type ObjectSchema = { properties: Record<string, Record<string, unknown>> };
        const executeProperties = (executeCommandTool.definition.inputSchema as ObjectSchema).properties;
        const writeProperties = (writeFileTool.definition.inputSchema as ObjectSchema).properties;
        const readProperties = (readFileTool.definition.inputSchema as ObjectSchema).properties;
        assert.strictEqual(executeProperties.quiet?.type, 'boolean');
        assert.strictEqual(executeProperties.quiet?.default, false);
        assert.match(String(executeProperties.quiet?.description), /one-line OK/);
        assert.strictEqual(writeProperties.quiet?.type, 'boolean');
        assert.strictEqual(readProperties.quiet, undefined);
        assert.ok(!JSON.stringify(readFileTool.definition.inputSchema).includes('"quiet"'));

        const editVariants = (editFileTool.definition.inputSchema as { oneOf: Array<Record<string, unknown>> }).oneOf;
        for (const variant of editVariants) {
            const quiet = (variant.properties as Record<string, Record<string, unknown>>).quiet;
            assert.strictEqual(quiet?.type, 'boolean');
        }
    });

    test('validates quiet on edit_file and rejects it on read_file without executing', () => {
        assert.deepStrictEqual(
            validateToolArguments(
                { path: 'a.txt', edits: [{ oldText: 'a', newText: 'b' }], quiet: true },
                editFileTool.definition.inputSchema
            ),
            []
        );
        assert.deepStrictEqual(
            validateToolArguments(
                { path: 'a.txt', patch: '@@ -1,1 +1,1 @@\n-a\n+b\n', quiet: true },
                editFileTool.definition.inputSchema
            ),
            []
        );
        const errors = validateToolArguments({ path: 'a.txt', quiet: true }, readFileTool.definition.inputSchema);
        assert.strictEqual(errors.length, 1);
        assert.match(errors[0] ?? '', /arguments\.quiet is not allowed/);
    });

    test('execute_command quiet success still declares success and execution result unchanged', async () => {
        const context = createCommandContext();
        const plain = await executeCommandTool.execute({ command: 'echo quiet-ok' }, context);
        const quiet = await executeCommandTool.execute({ command: 'echo quiet-ok', quiet: true }, context);
        const explicitOff = await executeCommandTool.execute({ command: 'echo quiet-ok', quiet: false }, context);

        assert.strictEqual(quiet.success, true);
        assert.strictEqual(quiet.isError, false);
        assert.strictEqual(quiet.structuredContent !== undefined, true);
        assert.strictEqual(readToolText(quiet), readToolText(plain));
        assert.strictEqual(readToolText(explicitOff), readToolText(plain));
        const payload = JSON.parse(readToolText(quiet)) as { success?: boolean; exitCode?: number; stdout?: string };
        assert.strictEqual(payload.success, true);
        assert.strictEqual(payload.exitCode, 0);
        assert.strictEqual(payload.stdout, 'quiet-ok');
    });

    test('execute_command quiet failure declares failure and keeps the full stderr payload', async () => {
        const context = createCommandContext();
        const command = 'echo quiet-failure-detail >&2; exit 3';
        const plain = await executeCommandTool.execute({ command }, context);
        const quiet = await executeCommandTool.execute({ command, quiet: true }, context);

        assert.strictEqual(quiet.success, false);
        assert.strictEqual(quiet.isError, true);
        assert.strictEqual(readToolText(quiet), readToolText(plain));
        const payload = JSON.parse(readToolText(quiet)) as { success?: boolean; exitCode?: number; stderr?: string };
        assert.strictEqual(payload.success, false);
        assert.strictEqual(payload.exitCode, 3);
        assert.match(payload.stderr ?? '', /quiet-failure-detail/);
    });

    test('write_file and edit_file declare success with quiet and write the same content', async () => {
        await withTempWorkspace(async workspaceRoot => {
            const context = { workspaceRoot } as unknown as ToolExecutionContext;
            const target = path.join(workspaceRoot, 'quiet.txt');

            const written = await writeFileTool.execute(
                { path: 'quiet.txt', content: 'alpha\nbeta\n', quiet: true },
                context
            );
            assert.strictEqual(written.success, true);
            assert.strictEqual(written.isError, false);
            assert.strictEqual(await fs.readFile(target, 'utf8'), 'alpha\nbeta\n');

            const edited = await editFileTool.execute(
                {
                    path: 'quiet.txt',
                    quiet: true,
                    edits: [
                        { oldText: 'alpha', newText: 'ALPHA' },
                        { oldText: 'beta', newText: 'BETA' }
                    ]
                },
                context
            );
            assert.strictEqual(edited.success, true);
            assert.strictEqual(edited.isError, false);
            assert.strictEqual(await fs.readFile(target, 'utf8'), 'ALPHA\nBETA\n');

            const dryRun = await editFileTool.execute(
                {
                    path: 'quiet.txt',
                    quiet: true,
                    dryRun: true,
                    edits: [{ oldText: 'ALPHA', newText: 'GAMMA' }]
                },
                context
            );
            assert.strictEqual(dryRun.success, true);
            assert.match(readToolText(dryRun), /GAMMA/);
            assert.strictEqual(await fs.readFile(target, 'utf8'), 'ALPHA\nBETA\n');
        });
    });
});
