import * as path from 'path';

import type { SessionRootBinding } from '../extension/sessionToken';
import { normalizeWorkspaceRootKey } from '../tools/workspacePath';
import { createWorkspaceId } from './bridgeRoute';

export const UNKNOWN_WORKSPACE_ERROR = 'unknown-workspace';
export const NO_WORKSPACE_ERROR = 'no-workspace';

export type WorkspaceSummary = {
    workspaceId: string;
    workspaceName: string;
};

export type ResolvedPairingWorkspace = {
    primaryRoot: string;
    allowedRoots: readonly string[];
    /** DSH agent preset chosen as this session's role, when the host offers roles. */
    agentPreset?: string;
};

export type PairingWorkspaceResolution =
    | { ok: true; binding: ResolvedPairingWorkspace }
    | { ok: false; error: typeof UNKNOWN_WORKSPACE_ERROR | typeof NO_WORKSPACE_ERROR };

/** Basename-only discovery summaries: absolute paths never cross `/v1/ping`. */
export function listWorkspaceSummaries(roots: readonly string[]): WorkspaceSummary[] {
    return roots.map(root => ({
        workspaceId: createWorkspaceId(root),
        workspaceName: path.basename(root)
    }));
}

/**
 * Resolves the workspace mount requested by a pairing caller. Omitted ids keep
 * the legacy single-primary-root behavior; explicit ids must all belong to the
 * licensed root set, otherwise the request is refused without issuing a code.
 */
export function resolvePairingWorkspace(
    requestedIds: readonly string[],
    licensedRoots: readonly string[],
    fallbackPrimaryRoot: string | null
): PairingWorkspaceResolution {
    if (requestedIds.length === 0) {
        const primaryRoot = fallbackPrimaryRoot ?? licensedRoots[0] ?? null;
        return primaryRoot
            ? { ok: true, binding: { primaryRoot, allowedRoots: [primaryRoot] } }
            : { ok: false, error: NO_WORKSPACE_ERROR };
    }

    const rootsById = new Map(licensedRoots.map(root => [createWorkspaceId(root), root]));
    const resolved: string[] = [];
    for (const id of requestedIds) {
        const root = rootsById.get(id);
        if (!root) {
            return { ok: false, error: UNKNOWN_WORKSPACE_ERROR };
        }
        if (!resolved.some(item => normalizeWorkspaceRootKey(item) === normalizeWorkspaceRootKey(root))) {
            resolved.push(root);
        }
    }
    return { ok: true, binding: { primaryRoot: resolved[0], allowedRoots: resolved } };
}

/** Converts a resolved pairing mount into the optional session binding shape. */
export function toSessionRootBinding(binding: ResolvedPairingWorkspace): SessionRootBinding {
    return {
        primaryRoot: binding.primaryRoot,
        allowedRoots: [...binding.allowedRoots],
        ...(binding.agentPreset ? { agentPreset: binding.agentPreset } : {})
    };
}
