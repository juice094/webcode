import type { LocalTool, ToolDefinition, ToolExecutionContext } from '../tools';
import type { CompressionPolicy } from '../tools/resultCompression';
import { isWorkspacePathInsideRoots, normalizeWorkspaceRootKey } from '../tools/workspacePath';
import type { ApprovalAuditSink } from './approvalAudit';
import type { BridgeSessionRecord } from './bridgeSession';
import type { CommandApprovalManager } from './commandApproval';
import type { ToolCallHandlerOptions } from './toolCallRoute';
import type { ToolCallResultInfo } from './toolCallExecution';
import type { ToolConcurrencyGate } from './toolConcurrency';
import type { GatewayErrorLogger, GatewayLogger, RemoteToolRoute } from './types';
import type { GatewayRuntimeTraceSink } from './runtimeTrace';
import type { WriteLockManager } from './writeLockManager';

/**
 * 工具路由的事件接线参数。
 *
 * 拆出来只为让 GatewayManager 守住仓库行数预算（每文件 400 行、每函数 90 行）；
 * 契约仍是 `ToolCallHandlerOptions`，这里不新增行为。
 */
export type ToolCallWiringDeps = {
    audit?: ApprovalAuditSink;
    commandApprovalManager: CommandApprovalManager;
    concurrencyGate?: ToolConcurrencyGate;
    createToolExecutionContext: (session?: BridgeSessionRecord | null) => ToolExecutionContext;
    error: GatewayErrorLogger;
    getCompressionPolicy?: () => CompressionPolicy;
    getToolCallTimeoutMs?: () => number;
    getToolDefinition: (name: string, session?: BridgeSessionRecord | null) => ToolDefinition | null;
    getSessionLocalTools?: (session?: BridgeSessionRecord | null) => Map<string, LocalTool> | undefined;
    ensureSessionTools?: (session?: BridgeSessionRecord | null) => Promise<void>;
    getWorkspaceRoot: () => string | null;
    getSystemUpdate?: (sessionToken: string | undefined, toolName: string) => string | undefined;
    localTools: Map<string, LocalTool>;
    log: GatewayLogger;
    onToolCallEnd?: (callId: string) => void;
    onToolCallResult?: (info: ToolCallResultInfo) => void;
    onToolCallStart?: ToolCallHandlerOptions['onToolCallStart'];
    toolRouter: Map<string, RemoteToolRoute>;
    trace?: GatewayRuntimeTraceSink;
    writeLock?: WriteLockManager;
};

export function createToolCallOptions(deps: ToolCallWiringDeps): ToolCallHandlerOptions {
    return {
        audit: deps.audit,
        concurrencyGate: deps.concurrencyGate,
        commandApprovalManager: deps.commandApprovalManager,
        createToolExecutionContext: deps.createToolExecutionContext,
        error: deps.error,
        getToolCallTimeoutMs: deps.getToolCallTimeoutMs,
        getCompressionPolicy: deps.getCompressionPolicy,
        getToolDefinition: deps.getToolDefinition,
        ...(deps.getSessionLocalTools ? { getSessionLocalTools: deps.getSessionLocalTools } : {}),
        ...(deps.ensureSessionTools ? { ensureSessionTools: deps.ensureSessionTools } : {}),
        getWorkspaceRoot: deps.getWorkspaceRoot,
        getSystemUpdate: deps.getSystemUpdate,
        localTools: deps.localTools,
        log: deps.log,
        onToolCallEnd: deps.onToolCallEnd,
        onToolCallResult: deps.onToolCallResult,
        onToolCallStart: deps.onToolCallStart,
        trace: deps.trace,
        toolRouter: deps.toolRouter,
        writeLock: deps.writeLock
    };
}

type SessionRootBinding = {
    allowedRoots?: readonly string[];
    primaryRoot?: string;
};

/**
 * Resolves the workspace view for one browser session. Unbound sessions keep
 * the gateway-wide root list and primary root; bound sessions intersect their
 * allowed roots with the currently licensed roots (P2 fills the binding).
 */
export function resolveSessionWorkspaceView(
    workspace: {
        getWorkspaceRoots: () => string[];
        getPrimaryWorkspaceRoot: () => string | null;
    },
    configuredCommandRoots: string[],
    session?: BridgeSessionRecord | null
): {
    workspaceRoot: string | null;
    workspaceRoots: readonly string[];
    commandAllowedRoots: string[];
} {
    const binding = session as unknown as SessionRootBinding | null | undefined;
    const licensedRoots = workspace.getWorkspaceRoots();
    if (!binding?.allowedRoots) {
        return {
            workspaceRoot: workspace.getPrimaryWorkspaceRoot(),
            workspaceRoots: licensedRoots,
            commandAllowedRoots: configuredCommandRoots
        };
    }

    const allowedRoots = licensedRoots.filter(root => binding.allowedRoots?.some(allowed => (
        normalizeWorkspaceRootKey(allowed) === normalizeWorkspaceRootKey(root)
    )));
    const primaryRoot = binding.primaryRoot && allowedRoots.includes(binding.primaryRoot)
        ? binding.primaryRoot
        : (allowedRoots[0] ?? null);
    return {
        workspaceRoot: primaryRoot,
        workspaceRoots: allowedRoots,
        commandAllowedRoots: [
            ...configuredCommandRoots.filter(root => isWorkspacePathInsideRoots(root, allowedRoots)),
            ...allowedRoots.filter(root => root !== primaryRoot)
        ]
    };
}
