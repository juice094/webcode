import * as path from 'path';
import type express from 'express';

import { PROMPTS } from '../defaults';
import type { BridgeSessionRecord } from './bridgeSession';
import { createWorkspaceId } from './bridgeRoute';
import type { GatewayConfig, GatewayLogger } from './types';
import { buildSyncedAiSites } from './syncedSites';
import { resolveSessionWorkspaceView } from './toolCallWiring';
import type { SessionOptionCatalog } from './sessionOptions';

/**
 * Build identity reported by `/v1/status`. Additive on purpose: the browser
 * bridge only checks `response.ok`, so extra fields cannot break older tabs,
 * while a human (or a smoke test) can answer "which build is running?" with one
 * authenticated request instead of reading the log.
 */
export type GatewayStatusDetails = {
    extensionVersion: string;
    buildHash: string | null;
    bridgeProtocolVersion: number;
    startedAt: string | null;
    /** Changes on every gateway start; the bridge uses it to spot a restart. */
    gatewayInstanceId: string | null;
    /** Calls that were still running when the previous host went away. */
    lastInterrupted: { count: number; savedAt: string } | null;
};

/** Licensed-root catalog and per-request session lookup for `/v1/status`. */
export type StatusWorkspaceView = {
    getWorkspaceRoots: () => readonly string[];
    getPrimaryWorkspaceRoot: () => string | null;
    getSessionOptions?: () => SessionOptionCatalog | undefined;
    /** Revokes the authenticated tab's token (explicit browser tab close). */
    closeSession?: (token: string) => boolean;
    getSession: (req: express.Request) => BridgeSessionRecord | null;
};

function buildIdentityFields(status?: GatewayStatusDetails) {
    return {
        version: status?.extensionVersion ?? null,
        buildHash: status?.buildHash ?? null,
        bridgeProtocolVersion: status?.bridgeProtocolVersion ?? null,
        startedAt: status?.startedAt ?? null
    };
}

function buildResumeFields(status?: GatewayStatusDetails) {
    return {
        gatewayInstanceId: status?.gatewayInstanceId ?? null,
        lastInterrupted: status?.lastInterrupted ?? null
    };
}

/**
 * Build identity and resume hints for `/v1/status`. Extracted from the route so
 * the handler stays a one-liner; every field is optional for old callers.
 */
export function buildStatusPayload(config: GatewayConfig, status?: GatewayStatusDetails) {
    return {
        ok: true,
        idleTimeoutMs: config.idleTimeoutMs,
        ...buildIdentityFields(status),
        ...buildResumeFields(status)
    };
}

/** Basename-only root catalog plus the authenticated token's effective mount. */
function buildWorkspaceFields(view?: StatusWorkspaceView, req?: express.Request) {
    if (!view) {
        return {};
    }
    const roots = view.getWorkspaceRoots();
    const primaryRoot = view.getPrimaryWorkspaceRoot();
    const session = req ? view.getSession(req) : null;
    const sessionOptions = view.getSessionOptions?.();
    return {
        ...buildStatusWorkspaceCatalog(roots, primaryRoot, sessionOptions),
        ...buildAgentPresetStatus(session, sessionOptions),
        sessionMount: buildSessionMount(session, roots, primaryRoot)
    };
}

function buildStatusWorkspaceCatalog(
    roots: readonly string[],
    primaryRoot: string | null,
    sessionOptions: SessionOptionCatalog | undefined
) {
    const workspaceOptions = sessionOptions?.workspaces.length
        ? sessionOptions.workspaces
        : roots.map(root => ({
            workspaceId: createWorkspaceId(root),
            workspaceName: path.basename(root)
        }));
    const primaryWorkspaceId = createWorkspaceId(primaryRoot);
    return {
        workspaces: workspaceOptions.map(option => ({
            workspaceId: option.workspaceId,
            workspaceName: option.workspaceName,
            isPrimary: option.workspaceId === primaryWorkspaceId
        }))
    };
}

function buildAgentPresetStatus(
    session: BridgeSessionRecord | null,
    sessionOptions: SessionOptionCatalog | undefined
) {
    const agentPreset = session?.agentPreset ?? null;
    if (!agentPreset) {
        return { agentPreset: null, agentPresetName: null };
    }
    const agentPresetName = sessionOptions?.agentPresets.find(preset => preset.id === agentPreset)?.name
        ?? agentPreset;
    return { agentPreset, agentPresetName };
}

function buildSessionMount(
    session: BridgeSessionRecord | null,
    roots: readonly string[],
    primaryRoot: string | null
) {
    if (!session?.allowedRoots) {
        return null;
    }
    const mount = resolveSessionWorkspaceView(
        { getWorkspaceRoots: () => [...roots], getPrimaryWorkspaceRoot: () => primaryRoot },
        [],
        session
    );
    return {
        primaryWorkspaceId: createWorkspaceId(mount.workspaceRoot),
        allowedWorkspaceIds: mount.workspaceRoots.map(root => createWorkspaceId(root))
    };
}

export function registerConfigRoutes(
    app: express.Express,
    config: GatewayConfig,
    log: GatewayLogger,
    status?: GatewayStatusDetails,
    workspaceView?: StatusWorkspaceView
): void {
    app.get('/v1/status', (req, res) => {
        res.json({
            ...buildStatusPayload(config, status),
            ...buildWorkspaceFields(workspaceView, req)
        });
    });

    app.get('/v1/init', (req, res) => {
        log('📥 Init Sync: Browser requested default rules and prompts');

        res.json({
            syncedAiSites: buildSyncedAiSites(config.aiSites ?? []),
            prompts: PROMPTS
        });
    });

    app.get('/v1/config', (req, res) => {
        res.json({ config: null });
    });

    app.post('/v1/config', (req, res) => {
        res.json({ success: true });
    });

    app.post('/v1/session/close', (req, res) => {
        const token = workspaceView?.getSession(req)?.token;
        if (!token || !workspaceView?.closeSession) {
            res.status(404).json({ success: false, error: 'session-not-found' });
            return;
        }
        const closed = workspaceView.closeSession(token);
        res.json({ success: closed });
    });
}
