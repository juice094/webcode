import type express from 'express';

import {
    formatWorkspaceCatalogUpdate,
    parseSessionOptionCatalog,
    workspaceCatalogSignature,
    type SessionOptionCatalog
} from './sessionOptions';

export interface SessionStateControlOptions {
    token: string;
    apply: (state: { roots: string[]; sessionOptions: SessionOptionCatalog | undefined }) => void;
    error: (message: string, error: Error) => void;
}

/** Loopback-only DSH plugin control surface; separate from browser session tokens. */
export function registerSessionStateControlRoute(app: express.Express, options: SessionStateControlOptions): void {
    app.post('/v1/internal/session-state', (req, res) => {
        if (req.headers.authorization !== `Bearer ${options.token}`) {
            res.status(401).json({ success: false, error: 'unauthorized' });
            return;
        }
        const body = (req.body ?? {}) as { roots?: unknown; sessionOptions?: unknown };
        const roots = Array.isArray(body.roots)
            ? body.roots.filter((root): root is string => typeof root === 'string' && root.trim() !== '').map(root => root.trim())
            : [];
        if (roots.length === 0) {
            res.status(400).json({ success: false, error: 'roots-required' });
            return;
        }
        const rawOptions = typeof body.sessionOptions === 'string'
            ? body.sessionOptions
            : JSON.stringify(body.sessionOptions);
        const sessionOptions = parseSessionOptionCatalog(rawOptions);
        try {
            options.apply({ roots, sessionOptions });
            res.json({ success: true, roots: roots.length, workspaces: sessionOptions?.workspaces.length ?? 0 });
        } catch (error) {
            options.error('Session state hot update failed', error instanceof Error ? error : new Error(String(error)));
            res.status(500).json({ success: false, error: 'apply-failed' });
        }
    });
}

/** Per-browser-session committed versions of the incremental DSH workspace section. */
export class SessionPromptUpdates {
    private readonly seen = new Map<string, string>();

    consume(sessionToken: string | undefined, toolName: string, sessionOptions: SessionOptionCatalog | undefined): string | undefined {
        if (!sessionToken) {
            return undefined;
        }
        const signature = workspaceCatalogSignature(sessionOptions);
        if (signature === undefined) {
            return undefined;
        }
        if (toolName === 'get_capability_snapshot') {
            this.seen.set(sessionToken, signature);
            return undefined;
        }
        const previous = this.seen.get(sessionToken);
        const update = formatWorkspaceCatalogUpdate(previous, sessionOptions);
        if (update) {
            this.seen.set(sessionToken, signature);
        }
        return update;
    }
}
