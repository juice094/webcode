import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { toPosixPath, type WorkspacePathOptions } from './filesystemUtils';

export type WorkspacePathResolution = {
    absolutePath: string;
    relativePath: string;
};

type WorkspaceRelativePathOptions = WorkspacePathOptions & {
    allowEmptyAsRoot?: boolean;
};

type WorkspaceBoundary = {
    roots: readonly string[];
    allowedDirectories: readonly string[];
};

export const WORKSPACE_FILE_PATH_DESCRIPTION = [
    'Workspace-relative file path using "/" separators, for example "src/index.ts".',
    'In a multi-root workspace, prefix with the folder name to address a sibling folder directly,',
    'for example "micro-server/src/index.ts" (or "../micro-server/src/index.ts").',
    'Absolute paths and ~/ paths inside the mounted roots are also accepted; paths outside them are rejected.'
].join(' ');

export const WORKSPACE_SEARCH_PATH_DESCRIPTION =
    'Optional workspace-relative directory to search, using "/" separators. Defaults to "." (the whole multi-root workspace). Prefix with a sibling folder name (or "../<folder>") to search another mounted root. Absolute paths and ~/ paths inside the mounted roots are accepted.';

export const WORKSPACE_COMMAND_PATH_DESCRIPTION =
    'Optional workspace-relative command directory, interpreted by the gateway before shell selection and using the same format for every terminal profile. Use "/" separators, for example "packages/app". Defaults to ".". In a multi-root workspace a sibling folder can be addressed by prefixing its folder name (or "../<folder>"). Absolute paths and ~/ paths inside the mounted roots are accepted.';

export type WorkspaceRootsInput = string | readonly string[] | null;

const DEFAULT_WRITE_LOCK_PATH = '.';
const TRAILING_PATH_SEPARATORS_PATTERN = /[\\/]+$/;
const MAX_LISTED_WORKSPACE_ROOTS = 8;

/**
 * Basename-only summary of the mounted roots for model-facing errors. Never
 * includes absolute paths so tool failures do not leak host directory layout.
 */
export function formatMountedWorkspaceRoots(roots: readonly string[], primaryRoot?: string | null): string {
    if (roots.length === 0) {
        return '(none)';
    }
    const primaryKey = primaryRoot ? normalizeWorkspaceRootKey(primaryRoot) : normalizeWorkspaceRootKey(roots[0]);
    const labels = roots.map(root => {
        const name = path.basename(root) || root;
        return normalizeWorkspaceRootKey(root) === primaryKey ? `${name} (primary)` : name;
    });
    if (labels.length <= MAX_LISTED_WORKSPACE_ROOTS) {
        return labels.join(', ');
    }
    return `${labels.slice(0, MAX_LISTED_WORKSPACE_ROOTS).join(', ')} (+${labels.length - MAX_LISTED_WORKSPACE_ROOTS} more)`;
}

function mountedRootsHint(roots: readonly string[]): string {
    return `Mounted workspace roots: ${formatMountedWorkspaceRoots(roots)}.`;
}

function outsideWorkspaceError(requestedPath: string | null, roots: readonly string[]): Error {
    const target = requestedPath === null ? 'the requested path' : `"${requestedPath}"`;
    return new Error([
        `path must stay inside the workspace: ${target} is outside every mounted root.`,
        mountedRootsHint(roots),
        'If the target lives in an unmounted repository, ask the user to add it as a workspace root first.'
    ].join(' '));
}

function missingWorkspacePathError(requestedPath: string, roots: readonly string[]): Error {
    return new Error([
        `path must point to an existing workspace path: "${requestedPath}" was not found in the mounted roots.`,
        mountedRootsHint(roots),
        'For a sibling root use "<root-name>/<path>" or "../<root-name>/<path>"; if the directory itself is missing, verify the folder name with search_files.'
    ].join(' '));
}

/** Canonical root key: resolved lexical path, no trailing separator, case-folded on Windows. */
export function normalizeWorkspaceRootKey(root: string): string {
    const resolved = path.resolve(path.normalize(root));
    const filesystemRoot = path.parse(resolved).root;
    const trimmed = resolved === filesystemRoot
        ? resolved
        : resolved.replace(TRAILING_PATH_SEPARATORS_PATTERN, '');
    return process.platform === 'win32' ? trimmed.toLowerCase() : trimmed;
}

/** True when `candidate` equals or sits beneath one of `roots` (case-aware per platform). */
export function isWorkspacePathInsideRoots(candidate: string, roots: readonly string[]): boolean {
    return roots.some(root => {
        const relative = path.relative(root, candidate);
        return relative === '' || (
            relative !== '..' &&
            !relative.startsWith(`..${path.sep}`) &&
            !path.isAbsolute(relative)
        );
    });
}

/** Workspace folders a tool call may address: every workspace folder of the gateway host. */
export function getContextWorkspaceRoots(context: {
    workspaceRoot: string | null;
    workspaceRoots?: readonly string[];
}): WorkspaceRootsInput {
    return context.workspaceRoots ?? context.workspaceRoot;
}

export function toWorkspaceRootList(workspaceRoots: WorkspaceRootsInput): string[] {
    if (!workspaceRoots) { return []; }
    return typeof workspaceRoots === 'string' ? [workspaceRoots] : [...workspaceRoots];
}

/** True when the caller left path at the default ("." / empty), i.e. wants the whole workspace. */
export function isDefaultSearchPath(requestedPath: unknown): boolean {
    return typeof requestedPath !== 'string' || requestedPath.trim() === '' || requestedPath.trim() === '.';
}

export async function resolveWorkspaceRelativePath(
    workspaceRoots: WorkspaceRootsInput,
    requestedPath: unknown,
    options: WorkspaceRelativePathOptions = {}
): Promise<WorkspacePathResolution> {
    const roots = normalizeWorkspaceRoots(workspaceRoots);
    const allowedDirectories = await getAllowedWorkspaceDirectories(roots);
    const { root: normalizedRoot, relativePath, displayPath } = await resolveBaseTarget(
        roots,
        allowedDirectories,
        requestedPath,
        options
    );
    const absolutePath = path.resolve(normalizedRoot, relativePath);

    if (!isAllowedPath(absolutePath, allowedDirectories)) {
        throw outsideWorkspaceError(displayPath, roots);
    }

    return resolveExistingOrWritablePath(
        absolutePath,
        displayPath,
        normalizedRoot,
        { roots, allowedDirectories },
        options
    );
}

export async function resolveWorkspaceRelativeDirectory(
    workspaceRoots: WorkspaceRootsInput,
    requestedPath: unknown
): Promise<WorkspacePathResolution> {
    const resolved = await resolveWorkspaceRelativePath(workspaceRoots, requestedPath, { allowEmptyAsRoot: true });
    const stats = await fs.stat(resolved.absolutePath).catch(() => null);
    if (!stats) {
        throw new Error('path could not be resolved as a workspace directory.');
    }
    if (!stats.isDirectory()) {
        throw new Error(`path must point to a directory: ${resolved.relativePath}`);
    }
    return resolved;
}

/**
 * Resolves the workspace root that a mutating tool call will actually touch.
 * Existing targets (or their deepest existing ancestor) are resolved through
 * realpath so a symlink into a sibling root takes that root's lock. Invalid or
 * unresolvable input falls back without throwing; the tool reports its own
 * argument error afterwards.
 */
export async function resolveWriteLockRoot(
    workspaceRoots: WorkspaceRootsInput,
    _toolName: string,
    args: Record<string, unknown>,
    fallbackRoot: string | null
): Promise<string | null> {
    try {
        const roots = normalizeWorkspaceRoots(workspaceRoots);
        const allowedDirectories = await getAllowedWorkspaceDirectories(roots);
        const { root: baseRoot, relativePath } = await resolveBaseTarget(
            roots,
            allowedDirectories,
            args.path ?? args.file_path ?? args.workdir ?? DEFAULT_WRITE_LOCK_PATH,
            { allowEmptyAsRoot: true }
        );
        const absolutePath = path.resolve(baseRoot, relativePath);
        if (!isAllowedPath(absolutePath, allowedDirectories)) {
            return fallbackRoot;
        }

        const realTarget = await resolveDeepestExistingRealPath(absolutePath);
        if (!realTarget || !isAllowedPath(realTarget, allowedDirectories)) {
            return fallbackRoot;
        }
        return allowedDirectories.find(directory => isAllowedPath(realTarget, [directory])) ?? fallbackRoot;
    } catch {
        return fallbackRoot;
    }
}

async function resolveDeepestExistingRealPath(targetPath: string): Promise<string | null> {
    let currentPath = targetPath;
    while (true) {
        try {
            return await fs.realpath(currentPath);
        } catch (error: unknown) {
            if (!hasErrorCode(error, 'ENOENT') && !hasErrorCode(error, 'ENOTDIR')) {
                return null;
            }
        }
        const parentPath = path.dirname(currentPath);
        if (parentPath === currentPath) {
            return null;
        }
        currentPath = parentPath;
    }
}

function normalizeWorkspaceRoots(workspaceRoots: WorkspaceRootsInput): string[] {
    if (!workspaceRoots) {
        throw new Error('A workspace folder is required for file operations.');
    }
    const roots = (typeof workspaceRoots === 'string' ? [workspaceRoots] : [...workspaceRoots])
        .map(item => path.resolve(path.normalize(item)));
    if (roots.length === 0) {
        throw new Error('A workspace folder is required for file operations.');
    }
    return roots;
}

/**
 * Multi-root addressing: when the first path segment names another workspace
 * folder ("micro-server/src/..."), resolve inside that folder instead of the
 * primary one, so writes never create a same-named fake subdirectory and
 * reads reach the sibling project. ".." paths naturally resolve against the
 * primary folder and stay allowed as long as they land in any workspace
 * folder. When several folders share a basename the earliest wins.
 */
function pickBaseRoot(roots: string[], relativeInput: string): { root: string; relativePath: string } {
    const firstSegment = relativeInput.split('/')[0];
    if (firstSegment && firstSegment !== '.' && firstSegment !== '..') {
        const match = roots.find(root => basenameEquals(root, firstSegment));
        if (match) {
            const remainder = relativeInput.slice(firstSegment.length).replace(/^\//, '');
            return { root: match, relativePath: remainder || '.' };
        }
    }
    return { root: roots[0], relativePath: relativeInput };
}

function basenameEquals(root: string, segment: string): boolean {
    const basename = path.basename(root);
    return process.platform === 'win32'
        ? basename.toLowerCase() === segment.toLowerCase()
        : basename === segment;
}

async function resolveExistingOrWritablePath(
    absolutePath: string,
    displayPath: string,
    normalizedRoot: string,
    boundary: WorkspaceBoundary,
    options: WorkspaceRelativePathOptions
): Promise<WorkspacePathResolution> {
    const { roots } = boundary;
    try {
        const realPath = await fs.realpath(absolutePath);
        return resolveRealWorkspacePath(realPath, normalizedRoot, boundary, displayPath);
    } catch (error: unknown) {
        if (!hasErrorCode(error, 'ENOENT')) {
            throw new Error('path could not be resolved inside the workspace.');
        }
        if (!options.forWrite) {
            throw missingWorkspacePathError(displayPath, roots);
        }
    }

    await assertWritableParentAllowed(absolutePath, displayPath, boundary, options);
    return {
        absolutePath,
        relativePath: toPosixPath(path.relative(normalizedRoot, absolutePath)) || displayPath
    };
}

function resolveRealWorkspacePath(
    realPath: string,
    normalizedRoot: string,
    boundary: WorkspaceBoundary,
    displayPath: string
): WorkspacePathResolution {
    if (!isAllowedPath(realPath, boundary.allowedDirectories)) {
        throw outsideWorkspaceError(displayPath, boundary.roots);
    }

    const { allowedDirectories } = boundary;

    const relativeBase = allowedDirectories.find(directory => isAllowedPath(realPath, [directory])) ?? normalizedRoot;
    return {
        absolutePath: realPath,
        relativePath: toPosixPath(path.relative(relativeBase, realPath)) || '.'
    };
}

async function assertWritableParentAllowed(
    absolutePath: string,
    displayPath: string,
    boundary: WorkspaceBoundary,
    options: WorkspaceRelativePathOptions
): Promise<void> {
    const parentDirectory = path.dirname(absolutePath);
    if (options.createParentDirectories) {
        await assertExistingAncestorAllowed(parentDirectory, displayPath, boundary);
        await fs.mkdir(parentDirectory, { recursive: true });
    }

    const realParent = await fs.realpath(parentDirectory).catch(() => null);
    if (!realParent) {
        throw new Error('parent directory must exist inside the workspace.');
    }
    if (!isAllowedPath(realParent, boundary.allowedDirectories)) {
        throw outsideWorkspaceError(displayPath, boundary.roots);
    }
}

async function assertExistingAncestorAllowed(
    directoryPath: string,
    displayPath: string,
    boundary: WorkspaceBoundary
): Promise<void> {
    const { roots, allowedDirectories } = boundary;
    let currentPath = path.resolve(path.normalize(directoryPath));

    while (true) {
        const realPath = await fs.realpath(currentPath).catch((error: unknown) => {
            if (hasErrorCode(error, 'ENOENT')) {
                return null;
            }
            throw new Error('path could not be resolved inside the workspace.');
        });
        if (realPath) {
            if (!isAllowedPath(realPath, allowedDirectories)) {
                throw outsideWorkspaceError(displayPath, roots);
            }
            return;
        }

        const parentPath = path.dirname(currentPath);
        if (parentPath === currentPath) {
            throw new Error('Cannot create parent directories: no existing workspace ancestor found.');
        }
        currentPath = parentPath;
    }
}

async function resolveBaseTarget(
    roots: readonly string[],
    allowedDirectories: readonly string[],
    requestedPath: unknown,
    options: WorkspaceRelativePathOptions
): Promise<{ root: string; relativePath: string; displayPath: string }> {
    const raw = normalizeWorkspacePathInput(requestedPath, options);
    const expanded = expandHomePath(raw);
    if (isAbsoluteOrHomePath(expanded)) {
        const candidate = path.resolve(expanded.replace(/\\/g, '/'));
        if (isAllowedPath(candidate, allowedDirectories)) {
            const baseRoot = findOwningRoot(candidate, roots) ?? roots[0];
            return {
                root: baseRoot,
                relativePath: path.relative(baseRoot, candidate) || '.',
                displayPath: toPosixPath(path.relative(baseRoot, candidate)) || '.'
            };
        }
        // A symlink inside a mounted root may point at another mounted root;
        // let realpath decide before rejecting an outside absolute path.
        const realCandidate = await fs.realpath(candidate).catch(() => null);
        if (realCandidate && isAllowedPath(realCandidate, allowedDirectories)) {
            const baseRoot = findOwningRoot(realCandidate, roots) ?? roots[0];
            return {
                root: baseRoot,
                relativePath: path.relative(baseRoot, realCandidate) || '.',
                displayPath: toPosixPath(path.relative(baseRoot, realCandidate)) || '.'
            };
        }
        throw outsideWorkspaceError(null, roots);
    }
    if (raw.includes('\\')) {
        throw new Error('path must use "/" separators; backslashes are not allowed.');
    }
    const { root, relativePath } = pickBaseRoot([...roots], raw);
    return { root, relativePath, displayPath: raw };
}

function findOwningRoot(candidate: string, roots: readonly string[]): string | undefined {
    return roots.find(root => isAllowedPath(candidate, [root]));
}

function expandHomePath(value: string): string {
    if (value === '~') {
        return os.homedir();
    }
    if (value.startsWith('~/') || value.startsWith('~\\')) {
        return path.join(os.homedir(), value.slice(2));
    }
    return value;
}

function normalizeWorkspacePathInput(
    requestedPath: unknown,
    options: WorkspaceRelativePathOptions
): string {
    if (typeof requestedPath !== 'string') {
        throw new Error('path must be a workspace path string.');
    }

    const trimmed = requestedPath.trim();
    const value = trimmed === '' && options.allowEmptyAsRoot ? '.' : trimmed;
    if (value === '') {
        throw new Error('path must be a non-empty workspace path string.');
    }
    if (value.includes('\0')) {
        throw new Error('path must not contain null bytes.');
    }

    return value;
}

function isAbsoluteOrHomePath(value: string): boolean {
    return value.startsWith('~') ||
        /^[A-Za-z]:/.test(value) ||
        path.win32.isAbsolute(value) ||
        path.posix.isAbsolute(value);
}

async function getAllowedWorkspaceDirectories(roots: readonly string[]): Promise<string[]> {
    const directories = await Promise.all(roots.map(async root => {
        const realRoot = await fs.realpath(root).catch(() => root);
        return [root, realRoot];
    }));
    return Array.from(new Set(directories.flat().map(item => path.resolve(path.normalize(item)))));
}

function isAllowedPath(absolutePath: string, allowedDirectories: readonly string[]): boolean {
    const normalizedPath = path.resolve(path.normalize(absolutePath));
    const candidateKey = normalizeWorkspaceRootKey(normalizedPath);
    return allowedDirectories.some(directory => {
        const rootKey = normalizeWorkspaceRootKey(directory);
        const prefix = rootKey.endsWith(path.sep) ? rootKey : `${rootKey}${path.sep}`;
        return candidateKey === rootKey || candidateKey.startsWith(prefix);
    });
}

function hasErrorCode(error: unknown, code: string): boolean {
    return typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === code;
}
