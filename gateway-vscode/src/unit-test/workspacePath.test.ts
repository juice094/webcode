import * as assert from 'assert';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';

import {
    formatMountedWorkspaceRoots,
    normalizeWorkspaceRootKey,
    resolveWorkspaceRelativeDirectory,
    resolveWorkspaceRelativePath,
    resolveWriteLockRoot
} from '../tools/workspacePath';

type MultiRootLayout = {
    parent: string;
    gatewayRoot: string;
    serverRoot: string;
};

suite('Multi-root workspace path resolution', () => {
    test('routes a sibling-folder prefixed path into that folder', async () => {
        await withMultiRootWorkspace(async ({ gatewayRoot, serverRoot }) => {
            const resolved = await resolveWorkspaceRelativePath(
                [gatewayRoot, serverRoot],
                'micro-server/src/main/java/App.java',
                { forWrite: true, createParentDirectories: true }
            );
            assert.strictEqual(resolved.absolutePath, path.join(serverRoot, 'src', 'main', 'java', 'App.java'));
            assert.strictEqual(resolved.relativePath, 'src/main/java/App.java');
        });
    });

    test('writes into the sibling project instead of a fake subdirectory', async () => {
        await withMultiRootWorkspace(async ({ gatewayRoot, serverRoot }) => {
            const resolved = await resolveWorkspaceRelativePath(
                [gatewayRoot, serverRoot],
                'micro-server/pom.xml',
                { forWrite: true, createParentDirectories: true }
            );
            await fs.writeFile(resolved.absolutePath, '<project/>\n', 'utf8');

            assert.ok(await exists(path.join(serverRoot, 'pom.xml')));
            assert.ok(!(await exists(path.join(gatewayRoot, 'micro-server'))));
        });
    });

    test('allows ../ reaching a sibling workspace folder', async () => {
        await withMultiRootWorkspace(async ({ gatewayRoot, serverRoot }) => {
            await fs.writeFile(path.join(serverRoot, 'pom.xml'), '<project/>\n', 'utf8');

            const resolved = await resolveWorkspaceRelativePath([gatewayRoot, serverRoot], '../micro-server/pom.xml');
            assert.strictEqual(resolved.absolutePath, path.join(serverRoot, 'pom.xml'));
        });
    });

    test('rejects paths outside every workspace folder', async () => {
        await withMultiRootWorkspace(async ({ parent, gatewayRoot, serverRoot }) => {
            await assert.rejects(
                resolveWorkspaceRelativePath([gatewayRoot, serverRoot], '../../outside.txt', { forWrite: true }),
                /path must stay inside the workspace.*Mounted workspace roots: micro-gateway \(primary\), micro-server/
            );
            const outsideAbsolute = path.join(parent, 'outside.txt').replace(/\\/g, '/');
            await assert.rejects(
                resolveWorkspaceRelativePath([gatewayRoot, serverRoot], outsideAbsolute),
                assertOutsideAbsoluteError(parent)
            );
        });
    });

    test('accepts absolute and home-style paths inside mounted roots', async () => {
        await withMultiRootWorkspace(async ({ gatewayRoot, serverRoot }) => {
            await fs.writeFile(path.join(serverRoot, 'pom.xml'), '<project/>\n', 'utf8');
            const absoluteArg = path.join(serverRoot, 'pom.xml').replace(/\\/g, '/');
            const resolved = await resolveWorkspaceRelativePath([gatewayRoot, serverRoot], absoluteArg);
            assert.strictEqual(resolved.absolutePath, path.join(serverRoot, 'pom.xml'));
            assert.strictEqual(resolved.relativePath, 'pom.xml');
        });
    });

    test('explains missing paths with the mounted root summary', async () => {
        await withMultiRootWorkspace(async ({ gatewayRoot, serverRoot }) => {
            await assert.rejects(
                resolveWorkspaceRelativeDirectory([gatewayRoot, serverRoot], 'packages'),
                assertMissingPackagesError(gatewayRoot)
            );
            assert.strictEqual(formatMountedWorkspaceRoots([]), '(none)');
        });
    });

    test('resolves a sibling folder as a search directory', async () => {
        await withMultiRootWorkspace(async ({ gatewayRoot, serverRoot }) => {
            await fs.mkdir(path.join(serverRoot, 'src'), { recursive: true });

            const resolved = await resolveWorkspaceRelativeDirectory([gatewayRoot, serverRoot], 'micro-server/src');
            assert.strictEqual(resolved.absolutePath, path.join(serverRoot, 'src'));
        });
    });

    test('keeps single-root behavior unchanged', async () => {
        await withMultiRootWorkspace(async ({ gatewayRoot }) => {
            await fs.writeFile(path.join(gatewayRoot, 'index.ts'), 'export {};\n', 'utf8');

            const resolved = await resolveWorkspaceRelativePath(gatewayRoot, 'index.ts');
            assert.strictEqual(resolved.absolutePath, path.join(gatewayRoot, 'index.ts'));
        });
    });
});

suite('Write lock root resolution', () => {
    test('routes prefixed paths, dot defaults, and ../ traversal to the target root', async () => {
        await withMultiRootWorkspace(async ({ gatewayRoot, serverRoot }) => {
            const roots = [gatewayRoot, serverRoot];
            await fs.writeFile(path.join(serverRoot, 'pom.xml'), '<project/>\n', 'utf8');

            assertLockRoot(
                await resolveWriteLockRoot(roots, 'write_file', { path: 'micro-server/src/new.ts' }, gatewayRoot),
                serverRoot
            );
            assertLockRoot(
                await resolveWriteLockRoot(roots, 'execute_command', {}, gatewayRoot),
                gatewayRoot
            );
            assertLockRoot(
                await resolveWriteLockRoot(roots, 'run_in_terminal', { path: '.' }, gatewayRoot),
                gatewayRoot
            );
            assertLockRoot(
                await resolveWriteLockRoot(roots, 'terminal_session', { action: 'list' }, gatewayRoot),
                gatewayRoot
            );
            assertLockRoot(
                await resolveWriteLockRoot(roots, 'edit_file', { path: '../micro-server/pom.xml' }, gatewayRoot),
                serverRoot
            );
            assertLockRoot(
                await resolveWriteLockRoot(roots, 'write_file', { path: '../micro-server/new/child.txt' }, gatewayRoot),
                serverRoot
            );
        });
    });

    test('falls back without throwing on invalid or out-of-workspace paths', async () => {
        await withMultiRootWorkspace(async ({ gatewayRoot, serverRoot }) => {
            const roots = [gatewayRoot, serverRoot];
            assertLockRoot(
                await resolveWriteLockRoot(roots, 'write_file', { path: '../../outside.txt' }, gatewayRoot),
                gatewayRoot
            );
            assertLockRoot(
                await resolveWriteLockRoot(roots, 'write_file', { path: 'bad\\path.txt' }, gatewayRoot),
                gatewayRoot
            );
            assertLockRoot(
                await resolveWriteLockRoot(roots, 'write_file', { path: 42 }, gatewayRoot),
                gatewayRoot
            );
            assertLockRoot(await resolveWriteLockRoot([], 'write_file', { path: '.' }, gatewayRoot), gatewayRoot);
        });
    });

    test('attributes symlinks and missing children under symlinks to the real target root', async () => {
        await withMultiRootWorkspace(async ({ parent, gatewayRoot, serverRoot }) => {
            const roots = [gatewayRoot, serverRoot];
            const linkPath = path.join(gatewayRoot, 'linked-server');
            if (!await tryCreateDirectoryLink(serverRoot, linkPath)) {
                return;
            }

            assertLockRoot(
                await resolveWriteLockRoot(roots, 'write_file', { path: 'linked-server/new/child.txt' }, gatewayRoot),
                serverRoot
            );
            await fs.writeFile(path.join(serverRoot, 'existing.txt'), 'ok\n', 'utf8');
            assertLockRoot(
                await resolveWriteLockRoot(roots, 'edit_file', { path: 'linked-server/existing.txt' }, gatewayRoot),
                serverRoot
            );

            const outsideDir = path.join(parent, 'outside-root');
            await fs.mkdir(outsideDir);
            const outsideLink = path.join(gatewayRoot, 'outside-link');
            if (await tryCreateDirectoryLink(outsideDir, outsideLink)) {
                assertLockRoot(
                    await resolveWriteLockRoot(roots, 'write_file', { path: 'outside-link/child.txt' }, gatewayRoot),
                    gatewayRoot
                );
            }
        });
    });
});

function assertOutsideAbsoluteError(hostParent: string): (error: unknown) => boolean {
    return (error: unknown) => {
        assert.match((error as Error).message, /outside every mounted root/);
        assert.ok(!(error as Error).message.includes(hostParent), 'must not leak host paths');
        return true;
    };
}

function assertMissingPackagesError(hostRoot: string): (error: unknown) => boolean {
    return (error: unknown) => {
        const message = (error as Error).message;
        assert.match(message, /existing workspace path/);
        assert.match(message, /micro-gateway \(primary\), micro-server/);
        assert.ok(!message.includes(hostRoot), 'must not leak host paths');
        return true;
    };
}

async function withMultiRootWorkspace(callback: (layout: MultiRootLayout) => Promise<void>): Promise<void> {
    const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'multi-root-'));
    const gatewayRoot = path.join(parent, 'micro-gateway');
    const serverRoot = path.join(parent, 'micro-server');
    await fs.mkdir(gatewayRoot, { recursive: true });
    await fs.mkdir(serverRoot, { recursive: true });
    try {
        await callback({ parent, gatewayRoot, serverRoot });
    } finally {
        await fs.rm(parent, { recursive: true, force: true });
    }
}

async function exists(targetPath: string): Promise<boolean> {
    return fs.access(targetPath).then(() => true, () => false);
}

function assertLockRoot(actual: string | null, expected: string): void {
    assert.ok(actual !== null, 'expected a lock root');
    assert.strictEqual(normalizeWorkspaceRootKey(actual), normalizeWorkspaceRootKey(expected));
}

async function tryCreateDirectoryLink(targetPath: string, linkPath: string): Promise<boolean> {
    try {
        await fs.symlink(targetPath, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
        return true;
    } catch (error: unknown) {
        if (hasErrorCode(error, 'EACCES') || hasErrorCode(error, 'EPERM')) {
            return false;
        }
        throw error;
    }
}

function hasErrorCode(error: unknown, code: string): boolean {
    return typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === code;
}
