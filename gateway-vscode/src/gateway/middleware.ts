import cors from 'cors';
import type express from 'express';
import { PROTOCOL } from '@webcode/shared';

import type { BridgeSessionRecord } from './bridgeSession';
import type { GatewayConfig, GatewayLogger } from './types';

/**
 * Request extension set by the auth middleware after a successful session
 * lookup. Downstream routes (the write lock in particular) read the token to
 * attribute mutating tool calls to the browser session that issued them.
 */
export interface BridgeSessionRequest extends express.Request {
    bridgeSession?: BridgeSessionRecord;
}

export function createCorsMiddleware(config: GatewayConfig, log: GatewayLogger): express.RequestHandler {
    return cors({
        origin: (origin, callback) => {
            if (isAllowedCorsOrigin(origin, config.allowedOrigins)) {
                return callback(null, true);
            }
            log(`⛔ Blocked CORS request from: ${origin}`);
            callback(new Error('Not allowed by CORS'));
        }
    });
}

export function isAllowedCorsOrigin(origin: string | undefined, allowedOrigins: readonly string[]): boolean {
    if (!origin) {
        return true;
    }
    if (allowedOrigins.includes(origin)) {
        return true;
    }

    let parsedOrigin: URL;
    try {
        parsedOrigin = new URL(origin);
    } catch {
        return false;
    }

    return isChromeExtensionOrigin(parsedOrigin) || isLoopbackHttpOrigin(parsedOrigin, origin);
}

function isChromeExtensionOrigin(origin: URL): boolean {
    return origin.protocol === 'chrome-extension:' &&
        Boolean(origin.hostname) &&
        !origin.username &&
        !origin.password &&
        !origin.search &&
        !origin.hash &&
        (origin.pathname === '' || origin.pathname === '/');
}

function isLoopbackHttpOrigin(parsedOrigin: URL, rawOrigin: string): boolean {
    return parsedOrigin.protocol === 'http:' &&
        (parsedOrigin.hostname === '127.0.0.1' || parsedOrigin.hostname === 'localhost') &&
        parsedOrigin.origin === rawOrigin;
}

export function createRequestLoggerMiddleware(
    log: GatewayLogger
): express.RequestHandler {
    return (req, res, next) => {
        const start = Date.now();
        if (req.method !== 'OPTIONS') {
            log(`🔔 [${req.method}] ${req.path}`);
        }
        res.on('finish', () => {
            const duration = Date.now() - start;
            if (req.method !== 'OPTIONS') {
                const icon = res.statusCode >= 400 ? '❌' : '   🏁';
                log(`${icon} Status: ${res.statusCode} (${duration}ms)`);
            }
        });
        next();
    };
}

/**
 * Routes that prove the browser bridge is still in use. `/v1/status` is the
 * bridge health probe, so an active connection keeps resetting the idle
 * watchdog instead of letting the gateway shut down under a working tab.
 *
 * This middleware is mounted AFTER `createAuthMiddleware`, so only requests that
 * presented a valid session token reach it. An anonymous `/v1/status` (for
 * example a local process polling the port) is rejected with 403 before the
 * watchdog is touched, which keeps the exemption from becoming a way for any
 * local process to keep the gateway alive.
 */
const GATEWAY_ACTIVITY_ROUTES = new Set([
    'GET /v1/init',
    'GET /v1/status',
    'GET /v1/config',
    'POST /v1/config',
    'POST /v1/tools/preflight',
    'POST /v1/tools/approve',
    'POST /v1/tools/call'
]);

export function isGatewayActivityRequest(method: string, requestPath: string): boolean {
    return GATEWAY_ACTIVITY_ROUTES.has(`${method.toUpperCase()} ${requestPath}`);
}

/**
 * Rejects new work while `deactivate()` is draining. Mounted before every other
 * route so a browser that polls during shutdown gets a clear 503 instead of a
 * reset when the host disappears.
 */
export function createShutdownGuardMiddleware(isShuttingDown: () => boolean): express.RequestHandler {
    return (_req, res, next) => {
        if (!isShuttingDown()) {
            next();
            return;
        }
        res.set('Retry-After', '2');
        res.status(503).json({ error: 'The gateway is shutting down.' });
    };
}

export function createGatewayActivityMiddleware(resetWatchdog: () => void): express.RequestHandler {
    return (req, _res, next) => {
        if (isGatewayActivityRequest(req.method, req.path)) {
            resetWatchdog();
        }
        next();
    };
}

/**
 * Tracks requests currently being processed so the idle watchdog can avoid
 * shutting the gateway down mid-request. `onRequestEnd` fires exactly once
 * per request, on both normal completion ('finish') and aborted connections
 * ('close').
 */
export function createInFlightRequestMiddleware(
    onRequestStart: () => void,
    onRequestEnd: () => void
): express.RequestHandler {
    return (_req, res, next) => {
        onRequestStart();
        let ended = false;
        const end = () => {
            if (ended) {
                return;
            }
            ended = true;
            onRequestEnd();
        };
        res.on('finish', end);
        res.on('close', end);
        next();
    };
}

export interface AuthMiddlewareOptions {
    /**
     * Lazy idle sweep, invoked only when a request arrives with a token that
     * is not in the table: an expired session is evicted on first touch. Must
     * return the tokens it revoked.
     */
    sweepExpired?: () => string[];
    /**
     * Called with the tokens the sweep revoked, so the owner can force-release
     * the write locks those sessions held (their holders will never come back
     * to release them).
     */
    onSessionsRevoked?: (tokens: readonly string[]) => void;
}

/**
 * Authenticates against the session registry instead of a single latched
 * token: any registered session token passes, a hit refreshes `lastSeenAt`
 * (so idle expiry measures gateway silence per session), and the session is
 * attached to the request for downstream attribution.
 */
export function createAuthMiddleware(
    lookupSession: (token: string | undefined) => BridgeSessionRecord | null,
    log: GatewayLogger,
    options: AuthMiddlewareOptions = {}
): express.RequestHandler {
    return (req, res, next) => {
        if (req.method === 'OPTIONS') {
            return next();
        }

        const rawClientToken = req.headers[PROTOCOL.authHeaderLowerName];
        const clientToken = Array.isArray(rawClientToken) ? rawClientToken[0] : rawClientToken;
        let session = lookupSession(clientToken);
        if (!session && options.sweepExpired) {
            const revoked = options.sweepExpired();
            if (revoked.length > 0) {
                options.onSessionsRevoked?.(revoked);
            }
            session = lookupSession(clientToken);
        }
        if (!session) {
            log(`⛔ Unauthorized access attempt (${clientToken ? 'invalid token' : 'missing token'}).`);
            return res.status(403).json({
                isError: true,
                success: false,
                content: [{ type: 'text', text: "⛔ Forbidden: Invalid Security Token. Please launch from VS Code." }]
            });
        }
        (req as BridgeSessionRequest).bridgeSession = session;
        next();
    };
}
