/**
 * 宿主能力面接口与 DSH loopback 客户端（方案 A：webcode 作为同后端差异化管线）。
 *
 * 分工：
 * - 提示词契约、配对、根绑定与按根写锁留在 webcode；
 * - 项目规则（全挂载根）、技能目录与业务工具执行经 loopback 桥复用 DSH 运行时；
 * - 桥未配置、超时或返回非 200 时返回 null，由调用方回退本地实现（保底可用）。
 */
import http from 'node:http';

import type { LocalTool, ToolExecutionContext, ToolResult } from '../tools/types';
import type { Logger } from './types';

export const DSH_CAPABILITY_HOST_DEFAULTS = {
    timeoutMs: 30_000,
    maxBodyBytes: 256 * 1024,
    maxResponseBytes: 4 * 1024 * 1024,
} as const;

/** 与 dsh-ext protocol.contract.js 对齐的令牌头与模式值。 */
export const HOST_TOKEN_HEADER = 'x-webcode-host-token';
export const CAPABILITY_BRIDGE_MODE = 'bridge';

const BRIDGED_TOOL_NAMES = new Set([
    'read_file', 'write_file', 'edit_file', 'execute_command', 'search_files', 'search_code'
]);

const WORKSPACE_REQUIRED_TOOL_NAMES = new Set([
    'read_file', 'read_files', 'write_file', 'edit_file', 'execute_command', 'search_files', 'search_code'
]);

const HOST_CONTEXT_ROUTE = '/v1/host/context';
const HOST_EXECUTE_ROUTE = '/v1/host/execute';

export interface HostSkillSummary {
    name: string;
    description: string;
    path?: string;
    source?: string;
}

export interface HostContextPayload {
    rulesMarkdown?: string;
    /** Present when the host offers session roles; describes the selected DSH agent preset. */
    roleMarkdown?: string;
    skills?: HostSkillSummary[];
}

export interface CapabilityHost {
    readonly mode: 'local' | 'bridge';
    fetchContext?(input: {
        roots: readonly string[];
        primaryRoot: string | null;
        agentPreset?: string;
    }): Promise<HostContextPayload | null>;
    executeTool?(input: {
        name: string;
        args: Record<string, unknown>;
        roots: readonly string[];
        primaryRoot: string | null;
        agentPreset?: string;
        signal?: AbortSignal;
    }): Promise<ToolResult | null>;
}

function isLoopbackUrl(value: string): boolean {
    try {
        const parsed = new URL(value);
        return parsed.protocol === 'http:'
            && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]');
    } catch {
        return false;
    }
}

function postJson<T>(url: string, token: string, body: unknown): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const payload = JSON.stringify(body);
        if (Buffer.byteLength(payload, 'utf8') > DSH_CAPABILITY_HOST_DEFAULTS.maxBodyBytes) {
            reject(new Error('host bridge request body too large'));
            return;
        }
        const req = http.request(url, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                'content-length': Buffer.byteLength(payload, 'utf8'),
                [HOST_TOKEN_HEADER]: token,
            },
            timeout: DSH_CAPABILITY_HOST_DEFAULTS.timeoutMs,
        }, (res) => {
            let raw = '';
            res.setEncoding('utf8');
            res.on('data', (chunk: string) => {
                raw += chunk;
                if (Buffer.byteLength(raw, 'utf8') > DSH_CAPABILITY_HOST_DEFAULTS.maxResponseBytes) {
                    req.destroy(new Error('host bridge response too large'));
                }
            });
            res.on('end', () => {
                if (res.statusCode !== 200) {
                    reject(new Error(`host bridge HTTP ${res.statusCode ?? 0}`));
                    return;
                }
                try {
                    resolve(JSON.parse(raw) as T);
                } catch {
                    reject(new Error('host bridge returned invalid JSON'));
                }
            });
        });
        req.on('timeout', () => req.destroy(new Error('host bridge timeout')));
        req.on('error', reject);
        req.end(payload);
    });
}

/**
 * 创建 DSH 能力宿主。仅在 mode=bridge 且地址为 loopback、令牌非空时启用。
 */
export function createDshCapabilityHost(options: {
    url?: string;
    token?: string;
    mode?: string;
    logger: Logger;
}): CapabilityHost | undefined {
    const url = options.url?.trim() ?? '';
    const token = options.token?.trim() ?? '';
    if (options.mode !== CAPABILITY_BRIDGE_MODE || !url || !token) {
        return undefined;
    }
    if (!isLoopbackUrl(url)) {
        options.logger.warn('Capability bridge refused: URL must be loopback HTTP.');
        return undefined;
    }
    const base = url.replace(/\/+$/, '');
    return {
        mode: CAPABILITY_BRIDGE_MODE,
        async fetchContext(input) {
            try {
                return await postJson<HostContextPayload>(`${base}${HOST_CONTEXT_ROUTE}`, token, input);
            } catch (error) {
                options.logger.warn(`Capability context fetch failed, falling back to local rules: ${String(error)}`);
                return null;
            }
        },
        async executeTool(input) {
            try {
                return await postJson<ToolResult>(`${base}${HOST_EXECUTE_ROUTE}`, token, {
                    name: input.name,
                    arguments: input.args,
                    roots: input.roots,
                    primaryRoot: input.primaryRoot,
                    ...(input.agentPreset ? { agentPreset: input.agentPreset } : {}),
                });
            } catch (error) {
                options.logger.warn(`Capability tool bridge failed for ${input.name}, falling back to local tool: ${String(error)}`);
                return null;
            }
        },
    };
}

/**
 * 包装业务工具：桥可用时转发到 DSH 原生工具，桥失败回退原本地实现。
 * definition 与 assessRisk 原样保留，配对根绑定、命令审批预检与按根写锁不变。
 */
export function wrapToolsWithCapabilityHost(
    tools: Map<string, LocalTool>,
    capabilities?: CapabilityHost
): Map<string, LocalTool> {
    if (capabilities?.mode !== CAPABILITY_BRIDGE_MODE || capabilities.executeTool === undefined) {
        return tools;
    }
    const hostCapabilities = capabilities;
    const wrapped = new Map(tools);
    for (const [name, tool] of tools) {
        if (!BRIDGED_TOOL_NAMES.has(name)) {
            continue;
        }
        wrapped.set(name, {
            ...tool,
            execute: async (args, context, signal) => {
                const remote = await hostCapabilities.executeTool?.({
                    name,
                    args,
                    roots: context.workspaceRoots ?? (context.workspaceRoot ? [context.workspaceRoot] : []),
                    primaryRoot: context.workspaceRoot,
                    ...(context.agentPreset ? { agentPreset: context.agentPreset } : {}),
                    signal,
                });
                return remote ?? tool.execute(args, context, signal);
            },
        });
    }
    return wrapped;
}

/** 拉取宿主上下文（全挂载根规则 + 统一技能目录）；未启用或失败返回 null。 */
export async function fetchHostContext(context: ToolExecutionContext): Promise<HostContextPayload | null> {
    if (!context.capabilities?.fetchContext) {
        return null;
    }
    const roots = context.workspaceRoots ?? (context.workspaceRoot ? [context.workspaceRoot] : []);
    return context.capabilities.fetchContext({
        roots,
        primaryRoot: context.workspaceRoot,
        ...(context.agentPreset ? { agentPreset: context.agentPreset } : {})
    });
}

/** 无工作区根时，从快照中剔除必败的本地工作区工具。 */
export function isWorkspaceRequiredTool(name: string): boolean {
    return WORKSPACE_REQUIRED_TOOL_NAMES.has(name);
}

/** 把宿主返回的项目规则与技能目录合并为初始化段落。 */
export function formatHostProjectRules(payload: HostContextPayload): string {
    const parts: string[] = [];
    if (typeof payload.roleMarkdown === 'string' && payload.roleMarkdown.trim() !== '') {
        parts.push(payload.roleMarkdown.trim());
    }
    if (typeof payload.rulesMarkdown === 'string' && payload.rulesMarkdown.trim() !== '') {
        parts.push(payload.rulesMarkdown.trim());
    }
    if (Array.isArray(payload.skills) && payload.skills.length > 0) {
        const lines = ['# Host Skills', 'Additional skills registered in the host runtime:', ''];
        for (const skill of payload.skills) {
            lines.push(`- ${skill.name} — ${skill.description}`);
            if (skill.path) {
                lines.push(`  skillFilePath: ${skill.path}`);
            }
        }
        parts.push(lines.join('\n'));
    }
    return parts.join('\n\n');
}
