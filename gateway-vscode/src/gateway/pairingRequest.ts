export type SessionRequestBody = {
    siteId?: string;
    requestOrigin: string;
    workspaceIds: string[];
    agentPreset?: string;
};

const MAX_AGENT_PRESET_ID_LENGTH = 120;

/** Validates the unauthenticated pairing request body, including role and workspace choices. */
export function readSessionRequest(body: unknown): SessionRequestBody | null {
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
        return null;
    }
    const record = body as Record<string, unknown>;
    const requestOrigin = readText(record.requestOrigin);
    if (!requestOrigin || !isOptionalNonEmptyString(record.siteId)) {
        return null;
    }
    const workspaceIds = readRequestedWorkspaceIds(record);
    if (!workspaceIds) {
        return null;
    }
    const agentPreset = readAgentPreset(record);
    if (agentPreset === null) {
        return null;
    }
    const siteId = readText(record.siteId);
    return {
        requestOrigin,
        workspaceIds,
        ...(siteId ? { siteId } : {}),
        ...(agentPreset ? { agentPreset } : {})
    };
}

function readText(value: unknown): string {
    return typeof value === 'string' ? value.trim() : '';
}

/** Returns undefined when omitted, null when invalid, or the trimmed preset id. */
function readAgentPreset(record: Record<string, unknown>): string | null | undefined {
    if (record.agentPreset === undefined) {
        return undefined;
    }
    if (typeof record.agentPreset !== 'string') {
        return null;
    }
    const agentPreset = record.agentPreset.trim();
    if (agentPreset === '' || agentPreset.length > MAX_AGENT_PRESET_ID_LENGTH) {
        return null;
    }
    return agentPreset;
}

function isOptionalNonEmptyString(value: unknown): boolean {
    return value === undefined || (typeof value === 'string' && value.trim().length > 0);
}

function readRequestedWorkspaceIds(record: Record<string, unknown>): string[] | null {
    if (!isOptionalNonEmptyString(record.workspaceId)) {
        return null;
    }
    if (record.workspaceIds === undefined) {
        return typeof record.workspaceId === 'string' ? [record.workspaceId.trim()] : [];
    }
    if (!Array.isArray(record.workspaceIds) || record.workspaceIds.length === 0
        || !record.workspaceIds.every(id => typeof id === 'string' && id.trim().length > 0)) {
        return null;
    }
    const ids = record.workspaceIds.map(id => (id as string).trim());
    if (typeof record.workspaceId === 'string' && !ids.includes(record.workspaceId.trim())) {
        ids.unshift(record.workspaceId.trim());
    }
    return ids;
}
