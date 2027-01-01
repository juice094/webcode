import type { GatewayHostServices, Logger } from '../host/types';
import type { SkillManager } from '../skillManager';
import type { TerminalSessionManager } from '../terminalSessionManager';
import type { ToolDefinition, ToolExecutionContext } from '../tools';
import type { BridgeSessionRecord } from './bridgeSession';
import { resolveSessionWorkspaceView } from './toolCallWiring';

export interface ToolExecutionContextDeps {
    host: GatewayHostServices;
    session?: BridgeSessionRecord | null;
    logger: Logger;
    skillManager: SkillManager;
    terminalSessionManager: TerminalSessionManager;
    skillDirectories: string[];
    commandAllowedRoots: string[];
    commandShellPath?: string;
    commandExecutionMs?: number;
    commandExecutionMaxMs?: number;
    commandDenyRules?: string[];
    commandAllowRules?: string[];
    commandRequireApproval?: boolean;
    listTools: () => unknown;
    getToolDefinition: (name: string) => ToolDefinition | null;
    refreshBridgeTools?: () => Promise<void>;
}

export function buildToolExecutionContext(deps: ToolExecutionContextDeps): ToolExecutionContext {
    const { host, session } = deps;
    return {
        ...resolveSessionWorkspaceView(host.workspace, deps.commandAllowedRoots, session),
        ...(session?.agentPreset ? { agentPreset: session.agentPreset } : {}),
        ...(session?.token ? { sessionToken: session.token } : {}),
        sessionOptions: host.sessionOptions,
        logger: deps.logger,
        configStore: host.config,
        editorAppRoot: host.appRoot,
        skillManager: deps.skillManager,
        terminalSessionManager: deps.terminalSessionManager,
        skillDirectories: deps.skillDirectories,
        commandShellPath: deps.commandShellPath,
        commandExecutionMs: deps.commandExecutionMs,
        commandExecutionMaxMs: deps.commandExecutionMaxMs,
        commandDenyRules: deps.commandDenyRules,
        commandAllowRules: deps.commandAllowRules,
        commandRequireApproval: deps.commandRequireApproval,
        terminalAvailable: host.terminal.available,
        listTools: deps.listTools,
        getToolDefinition: deps.getToolDefinition,
        ...(deps.refreshBridgeTools ? { refreshBridgeTools: deps.refreshBridgeTools } : {}),
        capabilities: host.capabilities
    };
}
