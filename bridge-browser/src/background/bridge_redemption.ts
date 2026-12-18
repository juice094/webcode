import { isRecord } from "../types";
import { normalizeWorkspaceIds } from "../session_fields";

export interface RedeemedBridgeSession {
  bridgeProtocolVersion: number;
  /** Absent when an older gateway did not report its instance id. */
  gatewayInstanceId?: string;
  /** Absent or 0 means the browser waits for as long as the request takes. */
  bridgeRequestMs?: number;
  idleTimeoutMs: number;
  siteId: string;
  targetOrigin: string;
  targetUrl: string;
  token: string;
  vscodeExtensionVersion: string;
  workspaceId: string;
  /** Optional workspace mount details reported by P2+ gateways. */
  primaryWorkspaceId?: string;
  allowedWorkspaceIds?: string[];
  workspaceName?: string;
  agentPreset?: string;
}

interface BridgeSessionPayload extends Record<string, unknown> {
  bridgeProtocolVersion: number;
  bridgeRequestMs?: number;
  idleTimeoutMs: number;
  siteId: string;
  success: true;
  targetOrigin: string;
  targetUrl: string;
  token: string;
  vscodeExtensionVersion: string;
  workspaceId: string;
}

const REQUIRED_STRING_FIELDS = [
  "token",
  "siteId",
  "targetOrigin",
  "targetUrl",
  "vscodeExtensionVersion",
  "workspaceId",
] as const;

export function normalizeRedeemedBridgeSession(value: unknown): RedeemedBridgeSession | null {
  if (!isRecord(value) || !isBridgeSessionPayload(value)) {
    return null;
  }

  let parsedTarget: URL;
  try {
    parsedTarget = new URL(value.targetUrl);
  } catch {
    return null;
  }
  if (
    (parsedTarget.protocol !== "https:" && parsedTarget.protocol !== "http:") ||
    parsedTarget.origin !== value.targetOrigin
  ) {
    return null;
  }

  return {
    bridgeProtocolVersion: value.bridgeProtocolVersion,
    gatewayInstanceId: typeof value.gatewayInstanceId === "string" ? value.gatewayInstanceId : undefined,
    bridgeRequestMs: normalizeOptionalTimeout(value.bridgeRequestMs),
    idleTimeoutMs: value.idleTimeoutMs,
    siteId: value.siteId,
    targetOrigin: value.targetOrigin,
    targetUrl: parsedTarget.href,
    token: value.token,
    vscodeExtensionVersion: value.vscodeExtensionVersion,
    workspaceId: value.workspaceId,
    primaryWorkspaceId: typeof value.primaryWorkspaceId === "string" ? value.primaryWorkspaceId : undefined,
    allowedWorkspaceIds: normalizeWorkspaceIds(value.allowedWorkspaceIds),
    workspaceName: typeof value.workspaceName === "string" ? value.workspaceName : undefined,
    agentPreset: typeof value.agentPreset === "string" ? value.agentPreset : undefined,
  };
}

export function getBridgeRedemptionError(value: unknown): string {
  return isRecord(value) && typeof value.error === "string" && value.error.trim()
    ? value.error
    : "Bridge code expired or already used. Launch the site again from the gateway host.";
}

function normalizeOptionalTimeout(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.trunc(value)
    : undefined;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isBridgeSessionPayload(value: Record<string, unknown>): value is BridgeSessionPayload {
  return value.success === true &&
    REQUIRED_STRING_FIELDS.every((field) => isNonEmptyString(value[field])) &&
    typeof value.bridgeProtocolVersion === "number" &&
    Number.isInteger(value.bridgeProtocolVersion) &&
    value.bridgeProtocolVersion > 0 &&
    typeof value.idleTimeoutMs === "number" &&
    Number.isFinite(value.idleTimeoutMs) &&
    value.idleTimeoutMs > 0;
}
