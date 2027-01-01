/**
 * 宿主能力面接口与 DSH loopback 客户端（DSH 原生复用路线）。
 *
 * 分工：
 * - 提示词传输契约（JSON 代码块协议）、配对、根绑定、审批预检与按根写锁留在 webcode；
 * - 工具 schema（tools.getAll）、工具执行（tools.execute 于挂载了所选 preset 的桥 Agent）、
 *   预设系统提示段与工作区/用户全局规则全部由宿主 DSH 单一来源提供；
 * - 桥未配置、超时或返回非 200 时返回 null，由调用方给出明确错误（绝不回退本地重跑命令）。
 */
import crypto from 'node:crypto';
import http from 'node:http';

import type { ToolExecutionContext, ToolResult } from '../tools/types';
import type { Logger } from './types';

export const DSH_CAPABILITY_HOST_DEFAULTS = {
    timeoutMs: 150_000,
    maxBodyBytes: 256 * 1024,
    maxResponseBytes: 4 * 1024 * 1024,
} as const;

/** 与 dsh-ext protocol.contract.js 对齐的令牌头与模式值。 */
export const HOST_TOKEN_HEADER = 'x-webcode-host-token';
export const CAPABILITY_BRIDGE_MODE = 'bridge';

const WORKSPACE_REQUIRED_TOOL_NAMES = new Set([
    'read_file', 'read_files', 'write_file', 'edit_file', 'execute_command', 'search_files', 'search_code', 'run_code'
]);

const HOST_CONTEXT_ROUTE = '/v1/host/context';
const HOST_TOOLS_ROUTE = '/v1/host/tools';
const HOST_EXECUTE_ROUTE = '/v1/host/execute';

export interface HostSkillSummary {
    name: string;
    description: string;
    path?: string;
    source?: string;
}

export interface HostContextPayload {
    rulesMarkdown?: string;
    /** Preset system-prompt sections rendered by the host runtime. */
    roleMarkdown?: string;
    skills?: HostSkillSummary[];
}

export interface HostToolSchema {
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
    annotations?: Record<string, unknown>;
}

export interface HostScopeInput {
    roots: readonly string[];
    primaryRoot: string | null;
    agentPreset?: string;
    sessionToken?: string;
}

export interface CapabilityHost {
    readonly mode: 'local' | 'bridge';
    fetchContext?(input: HostScopeInput): Promise<HostContextPayload | null>;
    fetchTools?(input: HostScopeInput): Promise<HostToolSchema[] | null>;
    executeTool?(input: HostScopeInput & {
        name: string;
        args: Record<string, unknown>;
        signal?: AbortSignal;
    }): Promise<ToolResult | null>;
}

/** 会话 token 的单向摘要，作为宿主桥桥 Agent 的缓存键（不把原始 bearer token 发给执行层日志）。 */
export function bridgeSessionKey(sessionToken?: string): string | undefined {
    return typeof sessionToken === 'string' && sessionToken !== ''
        ? crypto.createHash('sha256').update(sessionToken).digest('hex').slice(0, 32)
        : undefined;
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

function postJson<T>(url: string, token: string, body: unknown, timeoutMs = DSH_CAPABILITY_HOST_DEFAULTS.timeoutMs): Promise<T> {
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
            timeout: timeoutMs,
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

function scopeBody(input: HostScopeInput): Record<string, unknown> {
    const sessionKey = bridgeSessionKey(input.sessionToken);
    return {
        roots: [...input.roots],
        primaryRoot: input.primaryRoot,
        ...(input.agentPreset ? { agentPreset: input.agentPreset } : {}),
        ...(sessionKey ? { sessionKey } : {}),
    };
}

function parseHostToolSchema(item: unknown): HostToolSchema | null {
    if (!item || typeof item !== 'object') {return null;}
    const row = item as Record<string, unknown>;
    if (typeof row.name !== 'string' || row.name.trim() === '') {return null;}
    return {
        name: row.name,
        description: typeof row.description === 'string' ? row.description : '',
        inputSchema: (row.parameters && typeof row.parameters === 'object'
            ? row.parameters
            : { type: 'object', properties: {} }) as Record<string, unknown>,
        ...(row.annotations && typeof row.annotations === 'object'
            ? { annotations: row.annotations as Record<string, unknown> }
            : {}),
    };
}

function parseHostToolSchemas(payload: { tools?: unknown } | null | undefined): HostToolSchema[] {
    if (!Array.isArray(payload?.tools)) {return [];}
    const schemas: HostToolSchema[] = [];
    for (const item of payload.tools) {
        const schema = parseHostToolSchema(item);
        if (schema) {schemas.push(schema);}
    }
    return schemas;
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
                return await postJson<HostContextPayload>(`${base}${HOST_CONTEXT_ROUTE}`, token, scopeBody(input));
            } catch (error) {
                options.logger.warn(`Capability context fetch failed: ${String(error)}`);
                return null;
            }
        },
        async fetchTools(input) {
            try {
                const payload = await postJson<{ tools?: unknown }>(`${base}${HOST_TOOLS_ROUTE}`, token, scopeBody(input));
                return parseHostToolSchemas(payload);
            } catch (error) {
                options.logger.warn(`Capability tools fetch failed: ${String(error)}`);
                return null;
            }
        },
        async executeTool(input) {
            try {
                return await postJson<ToolResult>(`${base}${HOST_EXECUTE_ROUTE}`, token, {
                    ...scopeBody(input),
                    name: input.name,
                    arguments: input.args,
                });
            } catch (error) {
                options.logger.warn(`Capability tool bridge failed for ${input.name}: ${String(error)}`);
                return null;
            }
        },
    };
}

/** 拉取宿主上下文（DSH preset 系统提示 + DSH 基线规则 + 技能目录）；未启用或失败返回 null。 */
export async function fetchHostContext(context: ToolExecutionContext): Promise<HostContextPayload | null> {
    if (!context.capabilities?.fetchContext) {
        return null;
    }
    const roots = context.workspaceRoots ?? (context.workspaceRoot ? [context.workspaceRoot] : []);
    return context.capabilities.fetchContext({
        roots,
        primaryRoot: context.workspaceRoot,
        ...(context.agentPreset ? { agentPreset: context.agentPreset } : {}),
        ...(context.sessionToken ? { sessionToken: context.sessionToken } : {}),
    });
}

/** 无工作区根时，从快照中剔除必败的本地工作区工具。 */
export function isWorkspaceRequiredTool(name: string): boolean {
    return WORKSPACE_REQUIRED_TOOL_NAMES.has(name);
}

/** 把宿主返回的预设系统提示、DSH 规则基线与技能目录合并为初始化段落（单一技能清单）。 */
export function formatHostProjectRules(payload: HostContextPayload): string {
    const parts: string[] = [];
    if (typeof payload.roleMarkdown === 'string' && payload.roleMarkdown.trim() !== '') {
        parts.push(`# Session System Instructions\n\n${payload.roleMarkdown.trim()}`);
    }
    if (typeof payload.rulesMarkdown === 'string' && payload.rulesMarkdown.trim() !== '') {
        parts.push(payload.rulesMarkdown.trim());
    }
    if (Array.isArray(payload.skills) && payload.skills.length > 0) {
        const hasPaths = payload.skills.some(skill => typeof skill.path === 'string' && skill.path !== '');
        const lines = [
            '# Available Skills',
            hasPaths
                ? 'Skills registered in the host runtime. Read `skillFilePath` when present; otherwise load with the `skill` tool.'
                : 'Load a skill\'s full instructions on demand with the `skill` tool (pass `{"name": "<skill name>"}`); do not guess skill contents:',
            '',
        ];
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
