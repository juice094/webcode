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
import type { ResolvedAiSiteConfig } from '../platforms';

const SITE = {
    id: 'chatgpt',
    name: 'ChatGPT',
    address: 'https://chatgpt.com/'
} as unknown as ResolvedAiSiteConfig;
const ROOT_A = path.join(os.tmpdir(), 'webcode-mount-default-a');
const ROOT_B = path.join(os.tmpdir(), 'webcode-mount-default-b');

suite('Gateway pairing mountDefault', () => {
    test('all expands omitted workspace requests and explicit workspaceId still wins', async () => {
        const issued: Array<{ binding?: unknown }> = [];
        const prompts: SessionRequestPrompt[] = [];
        let port = 0;
        const app = express();
        app.use(express.json());
        const options: PairingRoutesOptions = {
            getAiSites: () => [SITE],
            getBridgeCodeTtlMs: () => 120000,
            getPort: () => port,
            getWorkspaceRoot: () => ROOT_A,
            getWorkspaceRoots: () => [ROOT_A, ROOT_B],
            mountDefault: 'all',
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
            log: () => undefined
        };
        registerPairingRoutes(app, options);

        const server = await new Promise<HttpServer>(resolve => {
            const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
        });
        port = (server.address() as AddressInfo).port;
        const baseUrl = `http://127.0.0.1:${port}`;
        const post = (body: Record<string, unknown>) => fetch(`${baseUrl}/v1/session/request`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Origin: BRIDGE_EXTENSION_ORIGIN },
            body: JSON.stringify(body)
        });

        try {
            const response = await post({ requestOrigin: SITE.address });
            assert.strictEqual(response.status, 200);
            assert.deepStrictEqual(issued[0].binding, {
                primaryRoot: ROOT_A,
                allowedRoots: [ROOT_A, ROOT_B]
            });
            assert.deepStrictEqual(prompts[0].allowedRoots, [ROOT_A, ROOT_B]);

            const explicit = await post({
                requestOrigin: SITE.address,
                workspaceId: createWorkspaceId(ROOT_B)
            });
            assert.strictEqual(explicit.status, 200);
            assert.deepStrictEqual(issued[1].binding, {
                primaryRoot: ROOT_B,
                allowedRoots: [ROOT_B]
            });
        } finally {
            await new Promise<void>((resolve, reject) => {
                server.close(error => (error ? reject(error) : resolve()));
            });
        }
    });
});
