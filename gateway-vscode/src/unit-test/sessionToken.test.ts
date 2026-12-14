import * as assert from 'assert';

import {
    createWorkspaceSessionStore,
    migrateLegacySessionToken,
    sessionStateKey,
    sessionTokenKey,
    type MementoLike,
    type SecretStorageLike,
    type StoredBridgeSession
} from '../extension/sessionToken';

type FakeMemento = MementoLike & { values: Map<string, unknown> };

function createFakeMemento(): FakeMemento {
    const values = new Map<string, unknown>();
    return {
        values,
        get: key => values.get(key),
        update: (key, value) => {
            values.set(key, value);
            return Promise.resolve();
        }
    };
}

type FakeSecrets = SecretStorageLike & { values: Map<string, string> };

function createFakeSecrets(): FakeSecrets {
    const values = new Map<string, string>();
    return {
        values,
        get: key => Promise.resolve(values.get(key)),
        delete: key => {
            values.delete(key);
            return Promise.resolve();
        }
    };
}

function createTarget(): { setSessionToken: (token: string) => void; tokens: string[] } {
    const tokens: string[] = [];
    return {
        tokens,
        setSessionToken: token => {
            tokens.push(token);
        }
    };
}

const SESSION_ROW: StoredBridgeSession = {
    token: 'token-one',
    siteId: 'chatgpt',
    connectedAt: 1000,
    lastSeenAt: 2000
};

suite('Bridge session store', () => {
    test('returns null when nothing is stored', async () => {
        const store = createWorkspaceSessionStore({ memento: createFakeMemento(), workspaceId: 'ws-a' });
        assert.strictEqual(await store.load(), null);
    });

    test('round-trips the session table under the workspace key', async () => {
        const memento = createFakeMemento();
        const store = createWorkspaceSessionStore({ memento, workspaceId: 'ws-a' });

        await store.save([SESSION_ROW]);
        assert.deepStrictEqual(await store.load(), [SESSION_ROW]);
        assert.ok(memento.values.has(sessionStateKey('ws-a')), 'the table must be stored per workspace');

        // A second store instance models the next extension host.
        const nextHost = createWorkspaceSessionStore({ memento, workspaceId: 'ws-a' });
        assert.deepStrictEqual(await nextHost.load(), [SESSION_ROW], 'the table must survive a restart');
    });

    test('isolates session tables per workspace', async () => {
        const memento = createFakeMemento();
        await createWorkspaceSessionStore({ memento, workspaceId: 'ws-a' }).save([SESSION_ROW]);

        const other = createWorkspaceSessionStore({ memento, workspaceId: 'ws-b' });
        assert.strictEqual(await other.load(), null);
    });

    test('treats a malformed stored table as absent instead of crashing', async () => {
        const memento = createFakeMemento();
        memento.values.set(sessionStateKey('ws-a'), [{ token: 42 }]);
        const store = createWorkspaceSessionStore({ memento, workspaceId: 'ws-a' });
        assert.strictEqual(await store.load(), null);
    });

    test('round-trips optional root bindings and isolates stored arrays from caller mutation', async () => {
        const memento = createFakeMemento();
        const store = createWorkspaceSessionStore({ memento, workspaceId: 'ws-a' });
        const allowedRoots = ['/ws/alpha', '/ws/beta'];
        const bound: StoredBridgeSession = {
            ...SESSION_ROW,
            allowedRoots,
            primaryRoot: '/ws/beta'
        };
        const primaryOnly: StoredBridgeSession = {
            ...SESSION_ROW,
            token: 'token-two',
            allowedRoots: ['/ws/gamma']
        };

        await store.save([bound, primaryOnly]);
        allowedRoots.push('/ws/mutated');
        const loaded = await store.load();
        assert.deepStrictEqual(loaded, [
            { ...bound, allowedRoots: ['/ws/alpha', '/ws/beta'] },
            primaryOnly
        ]);

        const firstLoaded = loaded?.[0];
        assert.ok(firstLoaded?.allowedRoots);
        (firstLoaded.allowedRoots as string[]).push('/ws/also-mutated');
        assert.deepStrictEqual((await store.load())?.[0].allowedRoots, ['/ws/alpha', '/ws/beta']);
    });

    test('rejects corrupt root bindings while keeping legacy 4-field rows valid', async () => {
        const validLegacy = createWorkspaceSessionStore({ memento: createFakeMemento(), workspaceId: 'ws-a' });
        await validLegacy.save([SESSION_ROW]);
        assert.deepStrictEqual(await validLegacy.load(), [SESSION_ROW]);

        const corruptBindings: Array<Record<string, unknown>> = [
            { allowedRoots: [] },
            { allowedRoots: [''] },
            { allowedRoots: ['   '] },
            { allowedRoots: ['/ws/alpha', 42] },
            { allowedRoots: '/ws/alpha' },
            { allowedRoots: ['/ws/alpha'], primaryRoot: '/ws/other' },
            { allowedRoots: ['/ws/alpha'], primaryRoot: '' },
            { allowedRoots: ['/ws/alpha'], primaryRoot: 42 },
            { primaryRoot: '/ws/alpha' }
        ];
        for (const binding of corruptBindings) {
            const memento = createFakeMemento();
            memento.values.set(sessionStateKey('ws-a'), [{ ...SESSION_ROW, ...binding }]);
            const store = createWorkspaceSessionStore({ memento, workspaceId: 'ws-a' });
            assert.strictEqual(await store.load(), null, `corrupt binding must be rejected: ${JSON.stringify(binding)}`);
        }
    });
});

suite('Legacy single-token migration', () => {
    test('imports the legacy SecretStorage token as a session and deletes the old key', async () => {
        const secrets = createFakeSecrets();
        secrets.values.set(sessionTokenKey('ws-a'), 'legacy-token');
        const target = createTarget();

        const migrated = await migrateLegacySessionToken(target, { secrets, workspaceId: 'ws-a' });

        assert.strictEqual(migrated, true);
        assert.deepStrictEqual(target.tokens, ['legacy-token']);
        assert.ok(!secrets.values.has(sessionTokenKey('ws-a')), 'the legacy key must be retired after the import');
    });

    test('does nothing when no legacy token exists', async () => {
        const secrets = createFakeSecrets();
        const target = createTarget();

        const migrated = await migrateLegacySessionToken(target, { secrets, workspaceId: 'ws-a' });

        assert.strictEqual(migrated, false);
        assert.deepStrictEqual(target.tokens, []);
    });
});
