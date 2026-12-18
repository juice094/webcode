import * as assert from 'assert';
import * as os from 'os';
import * as path from 'path';
import express from 'express';
import type { Server as HttpServer } from 'http';
import type { AddressInfo } from 'net';

import { createWorkspaceId } from '../gateway/bridgeRoute';
import { registerConfigRoutes } from '../gateway/initRoutes';
import { buildSyncedAiSites } from '../gateway/syncedSites';
import type { ResolvedAiSiteConfig } from '../platforms';

suite('gateway init route helpers', () => {
    test('syncs only browser runtime site fields', () => {
        const syncedSites = buildSyncedAiSites([
            {
                id: 'chatgpt',
                name: 'ChatGPT',
                address: 'https://chatgpt.com',
                showQuickLaunch: true,
                browser: 'isolated-edge',
                selectors: {
                    messageBlocks: '.message',
                    codeBlocks: 'pre code',
                    inputArea: 'textarea',
                    sendButton: 'button.send',
                    stopButton: 'button.stop',
                }
            }
        ] satisfies ResolvedAiSiteConfig[]);

        assert.deepStrictEqual(Object.keys(syncedSites[0]).sort(), ['id', 'name', 'selectors']);
        assert.strictEqual(syncedSites[0].id, 'chatgpt');
        assert.strictEqual(syncedSites[0].name, 'ChatGPT');
    });

    test('syncs configured network response capture data', () => {
        const syncedSites = buildSyncedAiSites([{
            id: 'chatgpt',
            name: 'ChatGPT',
            address: 'https://chatgpt.com',
            capture: {
                adapter: 'chatgpt-delta-v1',
                channels: ['commentary'],
                enabled: true,
                method: 'POST',
                strategy: 'network-preferred',
                transport: 'fetch-sse',
                url: 'https://chatgpt.com/backend-api/f/conversation'
            },
            selectors: {
                messageBlocks: '.message',
                codeBlocks: 'pre code',
                inputArea: 'textarea',
                sendButton: 'button.send',
                stopButton: 'button.stop',
            }
        }] satisfies ResolvedAiSiteConfig[]);

        assert.strictEqual(syncedSites[0].capture?.adapter, 'chatgpt-delta-v1');
        assert.deepStrictEqual(syncedSites[0].capture?.channels, ['commentary']);
    });

    test('status reports licensed workspaces as basenames and null mount for unbound sessions', async () => {
        const rootA = path.join(os.tmpdir(), 'status-root-a');
        const rootB = path.join(os.tmpdir(), 'status-root-b');
        const app = express();
        registerConfigRoutes(app, { port: 0, idleTimeoutMs: 60_000, mcpServers: {}, allowedOrigins: [] }, () => undefined, undefined, {
            getWorkspaceRoots: () => [rootA, rootB],
            getPrimaryWorkspaceRoot: () => rootA,
            getSession: () => null
        });
        const server = await new Promise<HttpServer>(resolve => {
            const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
        });
        const port = (server.address() as AddressInfo).port;
        try {
            const response = await fetch(`http://127.0.0.1:${port}/v1/status`);
            const body = await response.json() as Record<string, unknown>;
            assert.strictEqual(body.ok, true);
            assert.deepStrictEqual(body.workspaces, [
                { workspaceId: createWorkspaceId(rootA), workspaceName: path.basename(rootA), isPrimary: true },
                { workspaceId: createWorkspaceId(rootB), workspaceName: path.basename(rootB), isPrimary: false }
            ]);
            assert.strictEqual(body.sessionMount, null);
            assert.ok(!JSON.stringify(body).includes(os.tmpdir()));
        } finally {
            await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
        }
    });

    test('session close revokes only the authenticated tab token', async () => {
        const app = express();
        const closed: string[] = [];
        registerConfigRoutes(app, { port: 0, idleTimeoutMs: 60_000, mcpServers: {}, allowedOrigins: [] }, () => undefined, undefined, {
            getWorkspaceRoots: () => [],
            getPrimaryWorkspaceRoot: () => null,
            getSession: () => ({ token: 'tab-token', siteId: 'deepseek', connectedAt: 1, lastSeenAt: 2 }),
            closeSession: token => {
                closed.push(token);
                return true;
            }
        });
        const server = await new Promise<HttpServer>(resolve => {
            const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
        });
        const port = (server.address() as AddressInfo).port;
        try {
            const response = await fetch(`http://127.0.0.1:${port}/v1/session/close`, { method: 'POST' });
            assert.strictEqual(response.status, 200);
            assert.deepStrictEqual(await response.json(), { success: true });
            assert.deepStrictEqual(closed, ['tab-token']);
        } finally {
            await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
        }
    });
});
