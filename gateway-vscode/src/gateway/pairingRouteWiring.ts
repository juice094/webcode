import type express from 'express';

import type { SessionRootBinding } from '../extension/sessionToken';
import type { GatewayHostServices } from '../host/types';
import type { ResolvedAiSiteConfig } from '../platforms';
import { registerBridgeRoute } from './bridgeRoute';
import type { BridgeSessionManager } from './bridgeSession';
import type { GatewayEventWiring } from './eventWiring';
import { registerConfigRoutes, type GatewayStatusDetails } from './initRoutes';
import type { BridgeSessionRequest } from './middleware';
import { registerPairingRoutes, type SessionRequestPrompt } from './pairingRoutes';
import type { GatewayConfig, GatewayLogger } from './types';

/**
 * Wiring for the bridge redemption, pairing discovery/approval, and status
 * routes. Kept out of GatewayManager so the manager stays inside the
 * repository's 400-code-line budget (same split as toolCallWiring.ts).
 */
export type PairingSurfaceDeps = {
    app: express.Express;
    host: GatewayHostServices;
    sessions: BridgeSessionManager;
    config: GatewayConfig;
    status: GatewayStatusDetails;
    getSites: () => readonly ResolvedAiSiteConfig[];
    getPort: () => number | null;
    getGatewayInstanceId: () => string;
    getIdleTimeoutMs: () => number;
    getBridgeRequestMs: () => number;
    getExtensionVersion: () => string;
    issueBridgeCode: (siteId: string, targetUrl: string, binding?: SessionRootBinding) => string;
    confirmSessionRequest: ((prompt: SessionRequestPrompt) => Promise<boolean>) | null;
    /** Explicit per-tab logout; releases token, write locks and persisted table entry. */
    closeSession?: (token: string) => boolean;
    onSessionActivated: (session: { token: string; siteId: string }) => void;
    recordActivity: () => void;
    events: GatewayEventWiring;
    log: GatewayLogger;
};

/** Pre-auth surface: `/bridge`, `/v1/bridge/redeem`, `/v1/ping`, `/v1/session/request`. */
export function registerPairingSurface(deps: PairingSurfaceDeps): void {
    const { app, host, sessions, events, log } = deps;
    const getWorkspaceRoot = (): string | null => host.workspace.getPrimaryWorkspaceRoot();

    registerBridgeRoute(app, {
        activateSession: identity => sessions.activateSession(identity),
        consumeBridgeCode: code => sessions.consumeBridgeCode(code),
        getBridgeLaunch: code => sessions.getBridgeLaunch(code),
        getAiSites: deps.getSites,
        getExtensionVersion: deps.getExtensionVersion,
        getGatewayInstanceId: deps.getGatewayInstanceId,
        getIdleTimeoutMs: deps.getIdleTimeoutMs,
        getBridgeRequestMs: deps.getBridgeRequestMs,
        getWorkspaceRoot,
        log,
        recordActivity: deps.recordActivity,
        onSessionActivated: deps.onSessionActivated
    });

    registerPairingRoutes(app, {
        getAiSites: deps.getSites,
        getBridgeCodeTtlMs: () => sessions.getBridgeCodeTtlMs(),
        getPort: deps.getPort,
        getWorkspaceRoot,
        getWorkspaceRoots: () => host.workspace.getWorkspaceRoots(),
        getSessionWorkspaces: () => host.sessionOptions?.workspaces,
        getAgentPresets: () => host.sessionOptions?.agentPresets ?? [],
        mountDefault: deps.config.mountDefault,
        hasActiveSession: () => sessions.hasActiveSession(),
        getSessionCount: () => sessions.getSessionCount(),
        issueBridgeCode: deps.issueBridgeCode,
        requestUserConfirmation: prompt => deps.confirmSessionRequest
            ? deps.confirmSessionRequest(prompt)
            : Promise.resolve(false),
        onPairingRequest: event => events.pairingRequested(event),
        onPairingResolved: event => events.pairingResolved(event),
        log
    });
}

/** Authenticated surface: `/v1/status` (with root catalog + session mount), `/v1/init`, `/v1/config`. */
export function registerStatusSurface(deps: PairingSurfaceDeps): void {
    const { app, host, config, log, status } = deps;
    registerConfigRoutes(app, config, log, status, {
        getWorkspaceRoots: () => host.workspace.getWorkspaceRoots(),
        getPrimaryWorkspaceRoot: () => host.workspace.getPrimaryWorkspaceRoot(),
        getSessionOptions: () => host.sessionOptions,
        closeSession: token => deps.closeSession?.(token) ?? false,
        getSession: req => (req as BridgeSessionRequest).bridgeSession ?? null
    });
}
