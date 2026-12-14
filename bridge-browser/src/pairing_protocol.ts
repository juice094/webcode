/**
 * Messages used by the popup to discover local gateways and request a pairing.
 *
 * Kept apart from the content-script message union on purpose: these messages
 * are only legitimate from the extension's own pages (popup / service worker),
 * never from a web page, so the background router checks them before the general
 * content-script gate. See background/messages.ts for the sender rule.
 */

export interface DiscoverGatewaysMessageRequest {
  type: "DISCOVER_GATEWAYS";
}

export interface RequestConnectMessageRequest {
  type: "REQUEST_CONNECT";
  /** Port of the workspace the user picked from the discovery list. */
  port: number;
  /** Page whose origin is asking for the pairing; defaults to the active tab. */
  tabId?: number;
  /** Known site id, when the caller already has one. The gateway can infer it. */
  siteId?: string;
  /** Target workspace root id on a multi-root daemon; omitted means the gateway primary root. */
  workspaceId?: string;
}

export type PairingMessageRequest = DiscoverGatewaysMessageRequest | RequestConnectMessageRequest;

export interface DiscoveredGateway {
  port: number;
  workspaceName: string | null;
  sessionActive: boolean;
  /**
   * Live browser session count reported by the gateway ping. Absent on
   * gateways older than 1.6.0: the popup then falls back to the legacy
   * "busy" behavior instead of offering a side-by-side connect.
   */
  sessionCount?: number;
  /** Licensed roots reported by a multi-root daemon. Absent on older gateways. */
  workspaces?: Array<{ workspaceId: string; workspaceName: string }>;
}

export type PairingErrorCode =
  | "declined"
  | "rate-limited"
  | "no-workspace"
  | "unknown-workspace"
  | "unknown-site"
  | "forbidden-origin"
  | "unsupported-media-type"
  | "invalid-request"
  | "unreachable"
  | "version-mismatch"
  | "invalid-response"
  | "invalid-sender"
  | "no-tab"
  | "invalid-port"
  | "unavailable";

export interface DiscoverGatewaysResponse {
  success: boolean;
  gateways?: DiscoveredGateway[];
  error?: string;
}

export interface RequestConnectResponse {
  success: boolean;
  targetUrl?: string;
  error?: string;
  code?: PairingErrorCode;
}

export function isPairingMessageRequest(value: unknown): value is PairingMessageRequest {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const record = value as Record<string, unknown>;
  if (record.type === "DISCOVER_GATEWAYS") {
    return true;
  }
  if (record.type !== "REQUEST_CONNECT") {
    return false;
  }

  return typeof record.port === "number" &&
    Number.isInteger(record.port) &&
    isOptionalInteger(record.tabId) &&
    isOptionalString(record.siteId) &&
    isOptionalString(record.workspaceId);
}

function isOptionalInteger(value: unknown): boolean {
  return value === undefined || (typeof value === "number" && Number.isInteger(value));
}

function isOptionalString(value: unknown): boolean {
  return value === undefined || typeof value === "string";
}
