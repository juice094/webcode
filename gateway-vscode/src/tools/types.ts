import type { SkillManager } from '../skillManager';
import type { TerminalSessionManager } from '../terminalSessionManager';
import type { CommandRiskAssessment } from '../servers/commandRisk';
import type { ConfigStore, Logger } from '../host/types';
import type { CapabilityHost } from '../host/capabilityHost';
import type { SessionOptionCatalog } from '../gateway/sessionOptions';

export type ToolContent = {
    type: string;
    text?: string;
    [key: string]: unknown;
};

export type ToolResult = {
    content: ToolContent[];
    isError?: boolean;
    /**
     * Unified success flag declared by the tool itself. `textResult`/`jsonResult`
     * derive it from `isError`, while tools with richer outcome rules (for
     * example a command interrupted by a signal) override it explicitly.
     */
    success?: boolean;
    structuredContent?: unknown;
};

export type ToolDefinition = Record<string, unknown> & {
    name: string;
    description: string;
    inputSchema?: unknown;
};

export type ToolExecutionContext = {
    workspaceRoot: string | null;
    /** All workspace folders of the gateway host; path resolution accepts any of them. */
    workspaceRoots?: readonly string[];
    /** DSH agent preset selected as this session's role (new-session equivalent option). */
    agentPreset?: string;
    /** Line-oriented log sink (host Logger); messages arrive fully formatted. */
    logger: Logger;
    /** webcodeGateway-section configuration, injected by the gateway host. */
    configStore?: ConfigStore;
    /** Host application root used to locate the host-bundled ripgrep. */
    editorAppRoot?: string;
    skillManager: SkillManager;
    terminalSessionManager: TerminalSessionManager;
    skillDirectories: string[];
    commandShellPath?: string;
    commandAllowedRoots?: string[];
    commandExecutionMs?: number;
    commandExecutionMaxMs?: number;
    commandDenyRules?: string[];
    /** When false, commands that would require confirmation run without approval. */
    commandRequireApproval?: boolean;
    /** Rules that exempt matching commands from the approval prompt. */
    commandAllowRules?: string[];
    approvedCommandFingerprint?: string;
    /**
     * Whether the gateway host has terminal capability (host TerminalHost.available).
     * false ⇒ terminal tools refuse with an honest error. Undefined keeps the
     * legacy behavior (capability assumed) so existing callers/tests are unchanged.
     */
    terminalAvailable?: boolean;
    listTools: () => unknown;
    getToolDefinition: (name: string) => ToolDefinition | null;
    /** 宿主能力面（全挂载根规则/技能）；缺省走本地实现。 */
    capabilities?: CapabilityHost;
    /** DSH 会话选项目录；仅用于初始化系统提示的展示章节，不改变本会话的挂载权限。 */
    sessionOptions?: SessionOptionCatalog;
    /** 当前浏览器会话 token（用于按会话记录已注入的系统提示 section 版本）。 */
    sessionToken?: string;
    /** 桥接模式下从宿主拉取并缓存本会话的 DSH 原生工具 schema。 */
    refreshBridgeTools?: () => Promise<void>;
};

export type ToolDefinitionContext = {
    commandShellPath?: string;
    commandExecutionMs?: number;
    commandExecutionMaxMs?: number;
};

export type LocalTool = {
    definition: ToolDefinition;
    getDefinition?: (context: ToolDefinitionContext) => ToolDefinition;
    serverId?: string;
    /**
     * True for tools that only work when the gateway host has terminal
     * capability (run_in_terminal, terminal_session). The gateway filters
     * them out of tool snapshots when the host reports no terminals, and the
     * tools' own execute guards refuse direct calls in that case.
     */
    requiresTerminal?: boolean;
    assessRisk?: (
        args: Record<string, unknown>,
        context: ToolExecutionContext
    ) => Promise<ToolRiskPreflight>;
    /**
     * `signal` MUST be honoured once the gateway wires real cancellation:
     * abort ⇒ stop spawning processes, close file handles, and reject with the
     * abort reason. It is optional today so existing tool implementations keep
     * compiling while the gateway still passes a never-aborting signal.
     */
    execute: (
        args: Record<string, unknown>,
        context: ToolExecutionContext,
        signal?: AbortSignal
    ) => Promise<ToolResult>;
};

export type ToolRiskPreflight = {
    assessment: CommandRiskAssessment;
    fingerprint: string;
};
