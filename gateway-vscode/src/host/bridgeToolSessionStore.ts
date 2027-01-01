import { isBootstrapOnlyToolName } from '@webcode/shared';

import type { BridgeSessionRecord } from '../gateway/bridgeSession';
import { resolveSessionWorkspaceView } from '../gateway/toolCallWiring';
import type { LocalTool } from '../tools';
import type { GatewayHostServices } from './types';
import { buildBridgeLocalTools } from './bridgeToolLocalTools';
import type { HostScopeInput } from './capabilityHost';

function buildScopeInput(
    view: { workspaceRoot: string | null; workspaceRoots: readonly string[] },
    session?: BridgeSessionRecord | null
): HostScopeInput {
    const input: HostScopeInput = { roots: view.workspaceRoots, primaryRoot: view.workspaceRoot };
    if (session?.agentPreset) {input.agentPreset = session.agentPreset;}
    if (session?.token) {input.sessionToken = session.token;}
    return input;
}

/**
 * Per-session store of native host (DSH preset) tool adapters.
 *
 * Bridge mode advertises only the host role's native tools plus the bootstrap
 * init tools; non-bridge hosts always keep the gateway's local tool map.
 */
export class BridgeToolSessionStore {
    private readonly bySession = new Map<string, Map<string, LocalTool>>();
    private readonly loaded = new Set<string>();

    constructor(
        private readonly host: GatewayHostServices,
        private readonly commandAllowedRoots: () => string[]
    ) {}

    enabled(): boolean {
        return this.host.capabilities?.mode === 'bridge';
    }

    localToolsForSession(baseTools: Map<string, LocalTool>, session?: BridgeSessionRecord | null): Map<string, LocalTool> {
        if (!this.enabled()) {return baseTools;}
        const merged = new Map<string, LocalTool>();
        for (const [name, tool] of baseTools) {
            if (isBootstrapOnlyToolName(name)) {merged.set(name, tool);}
        }
        const cached = this.bySession.get(session?.token ?? '');
        if (cached) {
            for (const [name, tool] of cached) {merged.set(name, tool);}
        }
        return merged;
    }

    async ensure(session?: BridgeSessionRecord | null): Promise<void> {
        if (!this.enabled() || this.loaded.has(session?.token ?? '')) {return;}
        await this.refresh(session);
    }

    async refresh(session?: BridgeSessionRecord | null): Promise<void> {
        const capabilities = this.host.capabilities;
        if (capabilities?.mode !== 'bridge' || !capabilities.fetchTools) {return;}
        const view = resolveSessionWorkspaceView(this.host.workspace, this.commandAllowedRoots(), session);
        const schemas = await capabilities.fetchTools(buildScopeInput(view, session));
        if (schemas) {
            this.bySession.set(session?.token ?? '', buildBridgeLocalTools(schemas));
            this.loaded.add(session?.token ?? '');
        }
    }

    forget(token: string): void {
        this.bySession.delete(token);
        this.loaded.delete(token);
    }
}
