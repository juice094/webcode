// 通用通信协议定义

import brandConfig from './branding.json';
import bridgeProtocolConfig from './bridgeProtocol.json';

export * from './chatgptStream';
export * from './deepseekStream';
export * from './designTokens';
export * from './networkCapture';
export * from './sse';

function toHeaderToken(value: string): string {
  return value
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');
}

export const BRANDING = {
  productName: brandConfig.productName,
  slug: brandConfig.slug,
  gatewayName: `${brandConfig.productName} gateway`,
  bridgeName: `${brandConfig.productName} bridge`,
  settingsName: `${brandConfig.productName} Settings`,
  managerName: `${brandConfig.productName} Manager`,
  serverName: `${brandConfig.productName} Server`,
  notificationName: `${brandConfig.productName} Notification`,
  terminalPrefix: brandConfig.productName,
  // Neutral by design: attachment filenames are visible to the web AI
  // platform, so this prefix must not carry the product name.
  resultFilePrefix: 'result',
  logPrefix: `[${brandConfig.productName}]`,
  slashCommand: `/${brandConfig.slug}`,
  mentionCommand: `@${brandConfig.slug}`,
  repositoryUrl: brandConfig.repositoryUrl,
  vscodeConnectUri: brandConfig.vscodeConnectUri,
} as const;

const headerToken = toHeaderToken(brandConfig.productName);

export const PROTOCOL = {
  // Model-facing bootstrap tool name: deliberately not derived from the brand
  // slug so the injected protocol never names the product.
  initToolName: 'initialize',
  authHeaderName: `X-${headerToken}-Token`,
  authHeaderLowerName: `x-${headerToken.toLowerCase()}-token`,
  observerStartedFlag: `_${brandConfig.slug}_observer_started`,
  networkCaptureConfigMessage: `${brandConfig.slug}:network-capture-config`,
  networkCaptureEventMessage: `${brandConfig.slug}:network-capture-event`,
  networkCaptureReadyMessage: `${brandConfig.slug}:network-capture-ready`,
} as const;

export const BRIDGE_PROTOCOL_VERSION = bridgeProtocolConfig.version;

function readOptionalVersion(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

/**
 * Minimum browser extension version the gateway accepts during bridge redemption.
 * When absent, the gateway falls back to requiring an exact version match.
 */
export const BRIDGE_MIN_EXTENSION_VERSION = readOptionalVersion(
  (bridgeProtocolConfig as Record<string, unknown>).minExtensionVersion
);

/**
 * Minimum gateway (VS Code extension) version the browser bridge accepts.
 * When absent, the browser bridge falls back to requiring an exact version match.
 */
export const BRIDGE_MIN_GATEWAY_VERSION = readOptionalVersion(
  (bridgeProtocolConfig as Record<string, unknown>).minGatewayVersion
);

/**
 * Compares two dotted numeric versions (for example "1.2.1").
 * Returns a negative number when left < right, 0 when equal or when either
 * side is not a numeric version, and a positive number when left > right.
 */
export function compareExtensionVersions(left: string, right: string): number {
  const leftParts = parseNumericVersion(left);
  const rightParts = parseNumericVersion(right);
  if (!leftParts || !rightParts) {
    return 0;
  }
  for (let index = 0; index < Math.max(leftParts.length, rightParts.length); index += 1) {
    const difference = (leftParts[index] ?? 0) - (rightParts[index] ?? 0);
    if (difference !== 0) {
      return difference;
    }
  }
  return 0;
}

function parseNumericVersion(version: string): number[] | null {
  return /^\d+(?:\.\d+){1,3}$/.test(version) ? version.split('.').map(Number) : null;
}

/**
 * Loopback port window the browser bridge content scripts match against.
 * The gateway must stay inside this range or the bridge never injects.
 */
export const BRIDGE_PORT_RANGE_START = 34567;
export const BRIDGE_PORT_RANGE_END = 34576;

export const PLATFORM_PROMPT_KEY_PREFIX = 'platform_prompt_';

export type PromptLanguage = 'zh' | 'en';

export function getPlatformPromptStorageKey(
  siteId: string | null | undefined,
  lang: PromptLanguage
): string | null {
  const normalizedSiteId = normalizePromptSiteId(siteId);
  return normalizedSiteId ? `${PLATFORM_PROMPT_KEY_PREFIX}${normalizedSiteId}_${lang}` : null;
}

export function joinPromptSections(...sections: Array<string | null | undefined>): string {
  return sections
    .filter((section): section is string => Boolean(section))
    .map(section => section.trim())
    .join('\n\n');
}

export const BOOTSTRAP_ONLY_TOOL_NAMES = [
  'get_project_rules',
  'get_project_context',
  'get_capability_snapshot',
  'list_tools',
  'list_skills',
] as const;

export type BootstrapOnlyToolName = typeof BOOTSTRAP_ONLY_TOOL_NAMES[number];

export function isBootstrapOnlyToolName(name: string): name is BootstrapOnlyToolName {
  return (BOOTSTRAP_ONLY_TOOL_NAMES as readonly string[]).includes(name);
}

/**
 * Bootstrap tools whose results are assembled into the initialization payload
 * itself. The bridge rejects direct model calls for them because the payload
 * already carries their content; the remaining bootstrap tools (list_tools,
 * list_skills) stay model-callable so the model fetches those lists lazily.
 */
export const INIT_ASSEMBLY_TOOL_NAMES = [
  'get_project_rules',
  'get_project_context',
  'get_capability_snapshot',
] as const;

export type InitAssemblyToolName = typeof INIT_ASSEMBLY_TOOL_NAMES[number];

export function isInitAssemblyToolName(name: string): name is InitAssemblyToolName {
  return (INIT_ASSEMBLY_TOOL_NAMES as readonly string[]).includes(name);
}

function normalizePromptSiteId(siteId: string | null | undefined): string {
  return String(siteId ?? '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
}

/**
 * 工具执行请求载荷
 * 用于 Browser -> Extension -> Gateway 的链路
 */
export interface ToolExecutionPayload {
  name: string;
  arguments?: Record<string, unknown>;
  purpose?: string;
}

/**
 * Bridge -> Extension -> Gateway 的内部工具执行载荷。
 * internal_call_id 由 bridge 生成，只用于跨层 trace，不属于模型可见协议。
 */
export interface ToolExecutionTransportPayload extends ToolExecutionPayload {
  internal_call_id?: string;
}

/**
 * MCP 响应标准格式
 */
export interface McpResponse {
  mcp_action: 'result';
  name: string;
  status: 'success' | 'error';
  output?: string;
  error?: string;
  system_note?: string;
}

/**
 * 会话连接信息
 */
export interface Session {
  port: number;
  token: string;
  showLog: boolean;
  autoSend: boolean;
  autoApproveTools: boolean;
  approvalMode?: string;
  workspaceId: string;
  lastGatewayActivityAt?: number;
  gatewayIdleTimeoutMs?: number;
  /**
   * Deadline in milliseconds for browser-to-gateway requests, pushed by the
   * gateway during bridge redemption. Absent or 0 means the browser waits for
   * as long as the request takes.
   */
  bridgeRequestMs?: number;
  siteId?: string;
  targetOrigin?: string;
  targetUrl?: string;
  allowedOrigins?: string[];
  /**
   * Identity of the gateway start this tab paired with. The gateway returns a
   * new id on every start, so a change means "the host restarted but the token
   * still works" — the tab recovered without re-pairing.
   */
  gatewayInstanceId?: string;
  /** Last time this tab re-attached to a restarted gateway. */
  lastRecoveredAt?: number;
  /** Root ids mounted to this browser session (P2+ gateways). */
  allowedWorkspaceIds?: string[];
  /** Display name of the session's primary workspace root. */
  workspaceName?: string;
  /** DSH agent preset selected as the session role. */
  agentPreset?: string;
}
