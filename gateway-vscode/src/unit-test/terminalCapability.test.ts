import './vscodeStub';

import * as assert from 'assert';

import { createDshTerminalHost } from '../host/dshHost';
import { createUnavailableTerminalHost } from '../host/types';
import { listToolDefinitions } from '../gateway/toolDefinitions';
import { createLocalToolMap, type ToolExecutionContext } from '../tools';
import { runInTerminalTool } from '../tools/runInTerminalTool';
import { terminalSessionTool } from '../tools/terminalSessionTool';
import { TERMINAL_CAPABILITY_UNAVAILABLE_MESSAGE } from '../tools/terminalCapability';

const TERMINAL_TOOL_NAMES = ['run_in_terminal', 'terminal_session'];

function listAdvertisedToolNames(terminalAvailable?: boolean): string[] {
    const groups = listToolDefinitions({
        localTools: createLocalToolMap(),
        toolRouter: new Map(),
        context: {},
        terminalAvailable
    });
    return groups.flatMap(group => group.tools.map(tool => tool.name));
}

function createContext(terminalAvailable?: boolean): ToolExecutionContext {
    return {
        workspaceRoot: null,
        logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
        skillManager: {} as ToolExecutionContext['skillManager'],
        terminalSessionManager: {} as ToolExecutionContext['terminalSessionManager'],
        skillDirectories: [],
        terminalAvailable,
        listTools: () => [],
        getToolDefinition: () => null
    };
}

suite('Terminal capability filtering', () => {
    test('terminal-less host (dsh headless) does not advertise terminal tools', () => {
        const names = listAdvertisedToolNames(false);
        for (const name of TERMINAL_TOOL_NAMES) {
            assert.ok(!names.includes(name), `${name} must not be advertised without terminal capability`);
        }
        assert.ok(names.includes('execute_command'), 'non-terminal tools must stay advertised');
        assert.ok(names.includes('read_file'), 'non-terminal tools must stay advertised');
    });

    test('terminal-capable host advertises terminal tools (VS Code behavior unchanged)', () => {
        for (const terminalAvailable of [true, undefined]) {
            const names = listAdvertisedToolNames(terminalAvailable);
            for (const name of TERMINAL_TOOL_NAMES) {
                assert.ok(names.includes(name), `${name} must stay advertised (terminalAvailable=${String(terminalAvailable)})`);
            }
        }
    });

    test('direct calls on a terminal-less host fail with an honest error', async () => {
        const runResult = await runInTerminalTool.execute({ command: 'echo hi' }, createContext(false));
        assert.strictEqual(runResult.isError, true);
        assert.strictEqual(runResult.content[0]?.text, TERMINAL_CAPABILITY_UNAVAILABLE_MESSAGE);

        const sessionResult = await terminalSessionTool.execute({ action: 'list' }, createContext(false));
        assert.strictEqual(sessionResult.isError, true);
        assert.strictEqual(sessionResult.content[0]?.text, TERMINAL_CAPABILITY_UNAVAILABLE_MESSAGE);
    });

    test('the guard stays out of the way when capability is present or unknown', async () => {
        for (const terminalAvailable of [true, undefined]) {
            const result = await runInTerminalTool.execute({ command: 'echo hi' }, createContext(terminalAvailable));
            assert.notStrictEqual(
                result.content[0]?.text,
                TERMINAL_CAPABILITY_UNAVAILABLE_MESSAGE,
                `guard must not fire (terminalAvailable=${String(terminalAvailable)})`
            );
        }
    });

    test('host implementations report their terminal capability', () => {
        assert.strictEqual(createDshTerminalHost().available, false);
        assert.strictEqual(createUnavailableTerminalHost().available, false);
        assert.strictEqual(runInTerminalTool.requiresTerminal, true);
        assert.strictEqual(terminalSessionTool.requiresTerminal, true);
    });
});
