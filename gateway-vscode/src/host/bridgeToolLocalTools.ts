import * as crypto from 'crypto';

import type { CommandRiskAssessment } from '../servers/commandRisk';
import { assessTerminalCommandRisk } from '../servers/terminalCommandRisk';
import { isSensitiveFilePath } from '../servers/sensitivePathPolicy';
import { errorResult } from '../tools/result';
import type { LocalTool, ToolExecutionContext, ToolResult, ToolRiskPreflight } from '../tools/types';
import type { HostToolSchema } from './capabilityHost';

/**
 * Per-session bridge adapters: expose DSH native tool schemas and execution to
 * the existing gateway pipeline (preflight approval, write lock, concurrency
 * gate, telemetry) without rewriting tool names or argument schemas.
 *
 * Unlike the legacy local-tool wrapper, bridge failures NEVER fall back to local
 * filesystem/shell implementations, so a timeout cannot re-run a command twice.
 */

export const BRIDGE_TOOL_SERVER_ID = 'runtime';
const SHELL_TOOL_NAMES: ReadonlySet<string> = new Set(['pwsh', 'bash']);
const PATH_PARAM_KEYS = ['file_path', 'path', 'workdir'] as const;
const IDENTITY_PATTERN = /webcode|\bvs[\s-]?code\b/i;
const BRIDGE_UNAVAILABLE_MESSAGE =
    'Host tool bridge is unreachable or timed out. No local fallback was executed. '
    + 'For write or shell calls, verify whether the operation already took effect before retrying.';

function toolFingerprint(toolName: string, args: Record<string, unknown>): string {
    return crypto.createHash('sha256').update(JSON.stringify(['bridge-native', toolName, args])).digest('hex');
}

function hasSensitivePathArg(args: Record<string, unknown>): boolean {
    for (const key of PATH_PARAM_KEYS) {
        const value = args[key];
        if (typeof value === 'string' && value.trim() !== '' && isSensitiveFilePath(value.trim())) {
            return true;
        }
    }
    return false;
}

function assessBridgeRisk(
    toolName: string,
    args: Record<string, unknown>,
    context: ToolExecutionContext
): ToolRiskPreflight {
    const fingerprint = toolFingerprint(toolName, args);
    const roots = context.commandAllowedRoots ?? [...(context.workspaceRoots ?? [])];
    const autoApprove = context.commandRequireApproval === false;

    let assessment: CommandRiskAssessment = { level: 'allowed', reasons: [] };
    if (SHELL_TOOL_NAMES.has(toolName) && typeof args.command === 'string' && args.command.trim() !== '') {
        assessment = assessTerminalCommandRisk(
            args.command,
            toolName === 'pwsh' ? 'powershell' : 'posix',
            {
                workspaceRoot: context.workspaceRoot ?? undefined,
                cwd: context.workspaceRoot ?? undefined,
                allowedRoots: roots,
                denyRules: context.commandDenyRules,
                allowRules: context.commandAllowRules,
                autoApproveConfirmation: autoApprove
            }
        );
    }

    if (assessment.level !== 'blocked' && !autoApprove && hasSensitivePathArg(args)) {
        const reasons = [...assessment.reasons, 'Access to a sensitive credential/key file requires confirmation.'];
        return { assessment: { level: 'requires_confirmation', reasons }, fingerprint };
    }
    return { assessment, fingerprint };
}

async function executeBridgeNativeTool(
    toolName: string,
    args: Record<string, unknown>,
    context: ToolExecutionContext
): Promise<ToolResult> {
    const capabilities = context.capabilities;
    if (!capabilities || typeof capabilities.executeTool !== 'function') {
        return errorResult('Host tool bridge is not configured.');
    }
    const roots = context.workspaceRoots ?? (context.workspaceRoot ? [context.workspaceRoot] : []);
    const remote = await capabilities.executeTool({
        name: toolName,
        args,
        roots,
        primaryRoot: context.workspaceRoot,
        ...(context.agentPreset ? { agentPreset: context.agentPreset } : {}),
        ...(context.sessionToken ? { sessionToken: context.sessionToken } : {}),
    });
    if (!remote || !Array.isArray(remote.content)) {
        return errorResult(BRIDGE_UNAVAILABLE_MESSAGE);
    }
    const isError = remote.isError === true || remote.success === false;
    return {
        ...remote,
        isError,
        success: !isError
    };
}

export function buildBridgeLocalTools(schemas: readonly HostToolSchema[]): Map<string, LocalTool> {
    const map = new Map<string, LocalTool>();
    for (const schema of schemas) {
        const name = schema.name;
        if (!name || IDENTITY_PATTERN.test(name) || IDENTITY_PATTERN.test(schema.description)) {
            continue;
        }
        const definition = {
            name,
            description: schema.description,
            inputSchema: schema.inputSchema,
            ...(schema.annotations ? { annotations: schema.annotations } : {})
        };
        map.set(name, {
            serverId: BRIDGE_TOOL_SERVER_ID,
            definition,
            assessRisk: (args, context) => Promise.resolve(assessBridgeRisk(name, args, context)),
            execute: (args, context) => executeBridgeNativeTool(name, args, context)
        });
    }
    return map;
}
