import * as assert from 'assert';
import * as os from 'os';
import * as path from 'path';
import express from 'express';
import type { Server as HttpServer } from 'http';
import type { AddressInfo } from 'net';

import { BRIDGE_EXTENSION_ORIGIN, createWorkspaceId } from '../gateway/bridgeRoute';
import {
    registerPairingRoutes,
    type PairingRoutesOptions,
    type SessionRequestPrompt
} from '../gateway/pairingRoutes';
import {
    parseSessionOptionCatalog,
    type AgentPresetOption
} from '../gateway/sessionOptions';
import type { ResolvedAiSiteConfig } from '../platforms';

const SITE = {
    id: 'chatgpt',
    name: 'ChatGPT',
    address: 'https://chatgpt.com/'
} as unknown as ResolvedAiSiteConfig;
const ROOT_A = path.join(os.tmpdir(), 'webcode-options-a');
const ROOT_B = path.join(os.tmpdir(), 'webcode-options-b');
const WORKSPACES = [
    { workspaceId: createWorkspaceId(ROOT_A), workspaceName: 'Alpha' },
    { workspaceId: createWorkspaceId(ROOT_B), workspaceName: 'Beta' }
];
const PRESETS: AgentPresetOption[] = [
    { id: 'standard', name: '标准模式', description: '通用编码 agent', isDefault: true },
    { id: 'review', name: '笔记模式', description: '检索笔记并回答', isDefault: false }
];

suite('DSH new-session equivalent options', () => {
    test('parses a DSH option catalog and ignores malformed entries', () => {
        const parsed = parseSessionOptionCatalog(JSON.stringify({
            workspaces: [
                WORKSPACES[0],
                { workspaceId: '', workspaceName: 'broken' },
                WORKSPACES[0],
                { workspaceId: 'ws-b', workspaceName: 'Beta' }
            ],
            agentPresets: [
                PRESETS[0],
                { id: 'bad' },
                { id: 'review', name: '笔记模式', description: '检索笔记', isDefault: false },
                PRESETS[0]
            ],
            defaultAgentPreset: 'standard'
        }));
        assert.deepStrictEqual(parsed?.workspaces, [WORKSPACES[0], { workspaceId: 'ws-b', workspaceName: 'Beta' }]);
        assert.deepStrictEqual(parsed?.agentPresets.map(preset => preset.id), ['standard', 'review']);
        assert.strictEqual(parsed?.defaultAgentPreset, 'standard');
        assert.strictEqual(parseSessionOptionCatalog(undefined), undefined);
        assert.strictEqual(parseSessionOptionCatalog('not json'), undefined);
        assert.strictEqual(parseSessionOptionCatalog('[]'), undefined);
    });

    test('ping lists DSH workspace options and role presets instead of every licensed root', async () => {
        const harness = await startPairingServer({
            getWorkspaceRoots: () => [ROOT_A, ROOT_B],
            getSessionWorkspaces: () => WORKSPACES,
            getAgentPresets: () => PRESETS
        });
        try {
            const body = await (await fetch(`${harness.baseUrl}/v1/ping`)).json() as Record<string, unknown>;
            assert.deepStrictEqual(body.workspaces, WORKSPACES);
            assert.deepStrictEqual(body.agentPresets, PRESETS);
            assert.ok(!JSON.stringify(body).includes(os.tmpdir()), 'options must never leak absolute paths');
        } finally {
            await closeServer(harness.server);
        }
    });

    test('pairing binds the chosen workspace and role into the launch and the prompt', async () => {
        const harness = await startPairingServer({
            getWorkspaceRoots: () => [ROOT_A, ROOT_B],
            getSessionWorkspaces: () => WORKSPACES,
            getAgentPresets: () => PRESETS
        });
        try {
            const response = await postSessionRequest(harness.baseUrl, {
                requestOrigin: SITE.address,
                workspaceId: createWorkspaceId(ROOT_B),
                agentPreset: 'review'
            });
            assert.strictEqual(response.status, 200);
            assert.strictEqual(harness.prompts.length, 1);
            assert.strictEqual(harness.prompts[0]?.agentPreset, 'review');
            assert.strictEqual(harness.prompts[0]?.agentPresetName, '笔记模式');
            assert.deepStrictEqual(harness.issued[0]?.binding, {
                primaryRoot: ROOT_B,
                allowedRoots: [ROOT_B],
                agentPreset: 'review'
            });
        } finally {
            await closeServer(harness.server);
        }
    });

    test('unknown roles are rejected before approval and never issue a launch code', async () => {
        const harness = await startPairingServer({ getAgentPresets: () => PRESETS });
        try {
            const response = await postSessionRequest(harness.baseUrl, {
                requestOrigin: SITE.address,
                workspaceId: createWorkspaceId(ROOT_A),
                agentPreset: 'does-not-exist'
            });
            assert.strictEqual(response.status, 409);
            assert.deepStrictEqual(await response.json(), { error: 'unknown-agent-preset' });
            assert.strictEqual(harness.prompts.length, 0);
            assert.strictEqual(harness.issued.length, 0);
        } finally {
            await closeServer(harness.server);
        }
    });
});

type HarnessOverrides = Partial<PairingRoutesOptions>;

async function startPairingServer(overrides: HarnessOverrides) {
    const prompts: SessionRequestPrompt[] = [];
    const issued: Array<{ binding?: unknown }> = [];
    const app = express();
    app.use(express.json());
    let port = 0;
    const options: PairingRoutesOptions = {
        getAiSites: () => [SITE],
        getBridgeCodeTtlMs: () => 120_000,
        getPort: () => port,
        getWorkspaceRoot: () => ROOT_A,
        getWorkspaceRoots: () => [ROOT_A],
        hasActiveSession: () => false,
        getSessionCount: () => 0,
        issueBridgeCode: (_siteId, _targetUrl, binding) => {
            issued.push({ binding });
            return 'stub-bridge-code';
        },
        requestUserConfirmation: prompt => {
            prompts.push(prompt);
            return Promise.resolve(true);
        },
        log: () => undefined,
        ...overrides
    };
    registerPairingRoutes(app, options);
    const server = await new Promise<HttpServer>(resolve => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    port = (server.address() as AddressInfo).port;
    return { server, baseUrl: `http://127.0.0.1:${port}`, prompts, issued };
}

function postSessionRequest(baseUrl: string, body: Record<string, unknown>): Promise<Response> {
    return fetch(`${baseUrl}/v1/session/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: BRIDGE_EXTENSION_ORIGIN },
        body: JSON.stringify(body)
    });
}

function closeServer(server: HttpServer): Promise<void> {
    return new Promise((resolve, reject) => {
        server.close(error => (error ? reject(error) : resolve()));
    });
}
