import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { createLocalToolMap } from '../tools';

// Model-facing surfaces must stay identity-free: injected prompts, tool
// descriptions, and tool-result text all reach the web AI platform's server,
// and naming the product or a specific host there is a free automation signal
// for risk control. The gateway runs in more than one host (VS Code extension,
// headless daemon), so host names are as much a leak as the product name.

const IDENTITY_PATTERN = /webcode|\bvs[\s-]?code\b/i;

// Result strings are composed inline in these modules; scan them textually.
// Stripped before scanning, because they are code, not model-facing text:
// - import statements (module paths such as @webcode/shared or 'vscode');
// - code identifiers that merely contain a host/product token.
const RESULT_TEXT_SOURCES = [
    'terminalSessionManager.ts',
    'schemaValidation.ts',
    'tools/listToolsTool.ts',
    'tools/listSkillsTool.ts',
    'tools/ripgrep.ts',
    'tools/runInTerminalTool.ts',
    'tools/terminalSessionTool.ts',
    'tools/executeCommandTool.ts',
];

const CODE_TOKEN_PATTERN = /@webcode\/shared|WebcodeTerminalProfile|\bvscode\./g;
const IMPORT_STATEMENT_PATTERN = /^import[\s\S]*?['"][^'"\n]*['"];\r?\n/gm;

suite('Model-facing identity hygiene', () => {
    test('injected prompt templates never name the product or a specific host', () => {
        const promptsDir = path.resolve(__dirname, '../../prompts');
        const entries = fs.readdirSync(promptsDir, { recursive: true }) as string[];
        const mdFiles = entries.filter((entry) => entry.endsWith('.md'));
        assert.ok(mdFiles.length > 0, 'expected prompt templates under prompts/');
        for (const entry of mdFiles) {
            const content = fs.readFileSync(path.join(promptsDir, entry), 'utf8');
            assert.ok(
                !IDENTITY_PATTERN.test(content),
                `prompt template ${entry} names the product or a specific host; keep model-facing text identity-free`,
            );
        }
    });

    test('local tool descriptions never name the product or a specific host', () => {
        for (const [name, tool] of createLocalToolMap()) {
            assert.ok(
                !IDENTITY_PATTERN.test(tool.definition.description),
                `tool ${name} description names the product or a specific host; keep model-facing text identity-free`,
            );
        }
    });

    test('tool-result text sources never name the product or a specific host', () => {
        for (const rel of RESULT_TEXT_SOURCES) {
            const content = fs
                .readFileSync(path.resolve(__dirname, '../../src', rel), 'utf8')
                .replace(IMPORT_STATEMENT_PATTERN, '')
                .replace(CODE_TOKEN_PATTERN, '');
            assert.ok(
                !IDENTITY_PATTERN.test(content),
                `${rel} names the product or a specific host in model-facing text; keep tool results identity-free`,
            );
        }
    });
});
