import type { WorkspaceSummary } from './pairingWorkspace';

const MAX_WORKSPACE_OPTIONS = 32;
const MAX_PRESET_OPTIONS = 32;
const MAX_NAME_LENGTH = 160;
const MAX_DESCRIPTION_LENGTH = 400;

export interface AgentPresetOption {
    id: string;
    name: string;
    description: string;
    isDefault: boolean;
}

/**
 * DSH 新建会话的两个选择项在 webcode 连接面的等价物：工作区取自
 * workspaceRegistry（不是全部许可根），角色取自 agentPresets（不是自创枚举）。
 */
export interface SessionOptionCatalog {
    workspaces: WorkspaceSummary[];
    agentPresets: AgentPresetOption[];
    defaultAgentPreset?: string;
}

function readString(value: unknown, maxLength: number): string {
    return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

/**
 * 解析 DSH 插件注入的 `WEBCODE_SESSION_OPTIONS`；任何畸形输入都回退到
 * 旧版「许可根即工作区」行为（返回 undefined），不让选项损坏网关启动。
 */
export function parseSessionOptionCatalog(raw: string | undefined | null): SessionOptionCatalog | undefined {
    if (typeof raw !== 'string' || raw.trim() === '') {
        return undefined;
    }
    let value: unknown;
    try {
        value = JSON.parse(raw);
    } catch {
        return undefined;
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return undefined;
    }
    const record = value as Record<string, unknown>;
    const workspaces = parseWorkspaceOptions(record.workspaces);
    const agentPresets = parseAgentPresetOptions(record.agentPresets);
    const defaultAgentPreset = readString(record.defaultAgentPreset, MAX_NAME_LENGTH);
    return {
        workspaces,
        agentPresets,
        ...(defaultAgentPreset ? { defaultAgentPreset } : {})
    };
}

function parseWorkspaceOptions(value: unknown): WorkspaceSummary[] {
    const workspaces: WorkspaceSummary[] = [];
    for (const item of Array.isArray(value) ? value.slice(0, MAX_WORKSPACE_OPTIONS) : []) {
        if (typeof item !== 'object' || item === null) {
            continue;
        }
        const entry = item as Record<string, unknown>;
        const workspaceId = readString(entry.workspaceId, 128);
        const workspaceName = readString(entry.workspaceName, MAX_NAME_LENGTH);
        if (!workspaceId || !workspaceName || workspaces.some(option => option.workspaceId === workspaceId)) {
            continue;
        }
        workspaces.push({ workspaceId, workspaceName });
    }
    return workspaces;
}

function parseAgentPresetOptions(value: unknown): AgentPresetOption[] {
    const agentPresets: AgentPresetOption[] = [];
    for (const item of Array.isArray(value) ? value.slice(0, MAX_PRESET_OPTIONS) : []) {
        if (typeof item !== 'object' || item === null) {
            continue;
        }
        const entry = item as Record<string, unknown>;
        const id = readString(entry.id, MAX_NAME_LENGTH);
        const name = readString(entry.name, MAX_NAME_LENGTH);
        if (!id || !name || agentPresets.some(option => option.id === id)) {
            continue;
        }
        agentPresets.push({
            id,
            name,
            description: readString(entry.description, MAX_DESCRIPTION_LENGTH),
            isDefault: entry.isDefault === true
        });
    }
    return agentPresets;
}

export function findAgentPreset(
    catalog: SessionOptionCatalog | undefined,
    id: string | undefined
): AgentPresetOption | undefined {
    if (!id) {
        return undefined;
    }
    return catalog?.agentPresets.find(preset => preset.id === id);
}

/** Stable identity of the selection-only workspace catalog section. */
export function workspaceCatalogSignature(catalog: SessionOptionCatalog | undefined): string | undefined {
    if (!catalog) {
        return undefined;
    }
    return JSON.stringify(catalog.workspaces.map(workspace => [workspace.workspaceId, workspace.workspaceName]));
}

/** Initial system-prompt section listing DSH workspace picker options (never a permission grant). */
export function formatWorkspaceCatalogMarkdown(catalog: SessionOptionCatalog | undefined): string {
    if (!catalog) {
        return '';
    }
    const lines = [
        '# Host Workspace Options',
        'Workspaces available in the DSH workspace picker for new sessions. These are selection options only; this session can access only its mounted workspace roots.',
        ''
    ];
    if (catalog.workspaces.length === 0) {
        lines.push('(none)');
    } else {
        for (const workspace of catalog.workspaces) {
            lines.push(`- ${workspace.workspaceName}`);
        }
    }
    return lines.join('\n');
}

/**
 * DSH-style incremental admission: unchanged catalog emits nothing; a changed
 * section carries a replacement notice and only the changed section is sent.
 */
export function formatWorkspaceCatalogUpdate(
    previousSignature: string | undefined,
    catalog: SessionOptionCatalog | undefined
): string | undefined {
    const signature = workspaceCatalogSignature(catalog);
    if (signature === undefined || signature === previousSignature) {
        return undefined;
    }
    const text = formatWorkspaceCatalogMarkdown(catalog);
    const notice = previousSignature === undefined
        ? ''
        : 'The earlier instructions from host-workspace-options were replaced.\n\n';
    return `<system-update section="host-workspace-options">\n${notice}${text}\n</system-update>`;
}
