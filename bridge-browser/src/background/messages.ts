import { BRIDGE_PORT_RANGE_END, BRIDGE_PORT_RANGE_START } from '@webcode/shared';

import {
  type BackgroundActionRuntimeMessageRequest,
  type BackgroundRuntimeMessageRequest,
  type GetStatusMessageRequest,
  type HandshakeMessageRequest,
  isBackgroundRuntimeMessageRequest,
  isMessageRequest,
  isSettingsRuntimeMessageRequest,
  type RequestUserAttentionMessageRequest,
  type SessionDisconnectReason,
  type SetAutoSendMessageRequest,
  type SetLogVisibleMessageRequest,
  type SettingsRuntimeMessageRequest,
} from '../types';
import { DEFAULT_APPROVAL_MODE, normalizeApprovalMode } from '../approval_mode';
import { isPairingMessageRequest, type PairingMessageRequest, type RequestConnectResponse } from '../pairing_protocol';
import { playAttentionSound } from './attention_sound';
import {
  handleSetApprovalMode,
  handleSetAutoApproveTools,
  handleSetDefaultApprovalMode,
  handleSetDefaultAutoApproveTools,
} from './approval_mode_settings';
import { handleHandshake, requestBridgeConnection } from './connection';
import { discoverGateways } from './discovery';
import { getErrorMessage } from './errors';
import { approveTool, executeTool, preflightTool } from './gateway';
import { showNotification, updateWindowAttention } from './notifications';
import { getSessionPresetSettings, type SessionPresetSettings } from './presets';
import { checkGatewayHealth, expireGatewaySession, type GatewayHealthStatus } from './session_health';
import {
  getActiveProtocolSessionResult,
  getSessionDisconnectReason,
  updateSessionAutoSend,
  updateSessionLog,
} from './sessions';

type SendResponse = (response?: unknown) => void;

export function handleRuntimeMessage(
  request: unknown,
  sender: chrome.runtime.MessageSender,
  sendResponse: SendResponse
): boolean {
  // Pairing messages are checked first: they are only legal from extension pages
  // and are not part of the content-script message union.
  if (isPairingMessageRequest(request)) {
    return dispatchPairingMessage(request, sender, sendResponse);
  }

  if (!isMessageRequest(request) || !isBackgroundRuntimeMessageRequest(request)) {
    return false;
  }

  return dispatchRuntimeMessage(request, sender, sendResponse);
}

function dispatchPairingMessage(
  request: PairingMessageRequest,
  sender: chrome.runtime.MessageSender,
  sendResponse: SendResponse
): boolean {
  if (!isExtensionPageSender(sender)) {
    sendResponse({ success: false, error: "Invalid sender", code: "invalid-sender" });
    return true;
  }

  if (request.type === "DISCOVER_GATEWAYS") {
    respondAsync(discoverGateways().then(gateways => ({ success: true, gateways })), sendResponse);
    return true;
  }

  respondAsync(handleRequestConnect(request, sender), sendResponse);
  return true;
}

/**
 * Popup or service worker only: our own extension id and no tab attached. A
 * content script always carries `sender.tab`, so no web page can reach pairing.
 * The /bridge handshake rule above stays untouched and is not relaxed by this.
 */
function isExtensionPageSender(sender: chrome.runtime.MessageSender): boolean {
  return sender.id === chrome.runtime.id && !sender.tab;
}

async function handleRequestConnect(
  request: Extract<PairingMessageRequest, { type: "REQUEST_CONNECT" }>,
  sender: chrome.runtime.MessageSender
): Promise<RequestConnectResponse> {
  const tabId = request.tabId ?? sender.tab?.id;
  if (!tabId) {
    return { success: false, error: "No Tab ID", code: "no-tab" };
  }
  if (request.port < BRIDGE_PORT_RANGE_START || request.port > BRIDGE_PORT_RANGE_END) {
    return { success: false, error: "Unsupported gateway port.", code: "invalid-port" };
  }

  const tab = await chrome.tabs.get(tabId).catch(() => null);
  const requestOrigin = readTabOrigin(tab?.url);
  if (!requestOrigin) {
    return { success: false, error: "The active tab has no usable URL.", code: "invalid-request" };
  }

  const result = await requestBridgeConnection({
    tabId,
    port: request.port,
    requestOrigin,
    siteId: request.siteId,
    workspaceId: request.workspaceId,
    agentPreset: request.agentPreset,
  });
  if (!result.success) {
    return { success: false, error: result.error, code: result.code };
  }

  await chrome.tabs.update(tabId, { url: result.targetUrl });
  return { success: true, targetUrl: result.targetUrl };
}

function readTabOrigin(url: string | undefined): string | null {
  if (!url) {
    return null;
  }
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.origin : null;
  } catch {
    return null;
  }
}

function dispatchRuntimeMessage(
  request: BackgroundRuntimeMessageRequest,
  sender: chrome.runtime.MessageSender,
  sendResponse: SendResponse
): boolean {
  const currentTabId = sender.tab ? sender.tab.id : null;

  if (isSettingsRuntimeMessageRequest(request)) {
    return dispatchSettingsRuntimeMessage(request, currentTabId, sendResponse);
  }

  return dispatchActionRuntimeMessage(request, sender, currentTabId, sendResponse);
}

function dispatchActionRuntimeMessage(
  request: BackgroundActionRuntimeMessageRequest,
  sender: chrome.runtime.MessageSender,
  currentTabId: number | null | undefined,
  sendResponse: SendResponse
): boolean {
  switch (request.type) {
    case "HANDSHAKE":
      return handleHandshakeRuntimeMessage(request, sender, currentTabId, sendResponse);
    case "GET_STATUS":
      handleGetStatus(request, sender, sendResponse);
      return true;
    case "REQUEST_USER_ATTENTION":
      respondAsync(requestUserAttention(request, sender), sendResponse);
      return true;
    case "CLEAR_WINDOW_ATTENTION":
      respondAsync(updateWindowAttention(sender, false), sendResponse);
      return true;
    case "EXECUTE_TOOL":
      respondAsync(executeTool(request, currentTabId, sender.url), sendResponse);
      return true;
    case "PREFLIGHT_TOOL":
      respondAsync(preflightTool(request, currentTabId, sender.url), sendResponse);
      return true;
    case "APPROVE_TOOL":
      respondAsync(approveTool(request, currentTabId, sender.url), sendResponse);
      return true;
    case "SHOW_NOTIFICATION":
      respondAsync(showNotification(request, sender), sendResponse);
      return true;
    case "SYNC_CONFIG":
      sendResponse({ success: true });
      return true;
    default:
      return false;
  }
}

function handleHandshakeRuntimeMessage(
  request: HandshakeMessageRequest,
  sender: chrome.runtime.MessageSender,
  currentTabId: number | null | undefined,
  sendResponse: SendResponse
): boolean {
  if (!isValidHandshakeSender(request, sender)) {
    sendResponse({ success: false, error: "Invalid handshake source" });
    return true;
  }

  respondAsync(handleHandshake(request, currentTabId), sendResponse);
  return true;
}

function isValidHandshakeSender(
  request: HandshakeMessageRequest,
  sender: chrome.runtime.MessageSender
): boolean {
  if (sender.id !== chrome.runtime.id || !sender.tab?.id || !sender.url || typeof request.port !== "number") {
    return false;
  }

  try {
    const url = new URL(sender.url);
    return url.protocol === "http:" &&
      (url.hostname === "127.0.0.1" || url.hostname === "localhost") &&
      url.pathname === "/bridge" &&
      Number(url.port) === request.port;
  } catch {
    return false;
  }
}

function dispatchSettingsRuntimeMessage(
  request: SettingsRuntimeMessageRequest,
  currentTabId: number | null | undefined,
  sendResponse: SendResponse
): boolean {
  switch (request.type) {
    case "SET_LOG_VISIBLE":
      handleSetLogVisible(request, currentTabId, sendResponse);
      return true;
    case "SET_AUTO_SEND":
      handleSetAutoSend(request, currentTabId, sendResponse);
      return true;
    case "SET_AUTO_APPROVE_TOOLS":
      handleSetAutoApproveTools(request, currentTabId, sendResponse);
      return true;
    case "SET_APPROVAL_MODE":
      handleSetApprovalMode(request, currentTabId, sendResponse);
      return true;
    case "SET_DEFAULT_AUTO_APPROVE_TOOLS":
      handleSetDefaultAutoApproveTools(request, sendResponse);
      return true;
    case "SET_DEFAULT_APPROVAL_MODE":
      handleSetDefaultApprovalMode(request, sendResponse);
      return true;
    default:
      return false;
  }
}

function handleGetStatus(
  request: GetStatusMessageRequest,
  sender: chrome.runtime.MessageSender,
  sendResponse: SendResponse
): void {
  const targetTabId = request.tabId ?? (sender.tab ? sender.tab.id : null);
  if (!targetTabId) {
    sendResponse({ connected: false, error: "Unknown Tab ID" });
    return;
  }

  respondAsync(getStatusResponse(targetTabId), sendResponse);
}

async function getStatusResponse(targetTabId: number) {
  const [sessionResult, presetSettings] = await Promise.all([
    getActiveProtocolSessionResult(targetTabId),
    getSessionPresetSettings(),
  ]);
  if (sessionResult.status === "missing") {
    const disconnectReason = await getSessionDisconnectReason(targetTabId);
    return createDisconnectedStatusResponse(presetSettings, disconnectReason);
  }

  if (sessionResult.status === "invalid") {
    return createDisconnectedStatusResponse(
      presetSettings,
      "invalid_session",
      "Session data is incomplete. Reconnect from the gateway host to continue."
    );
  }

  const session = sessionResult.session;
  const healthStatus = await checkGatewayHealth(session);
  if (healthStatus !== "online") {
    const disconnectReason = getDisconnectReasonForHealthStatus(healthStatus);
    await expireGatewaySession(targetTabId, disconnectReason);
    return createDisconnectedStatusResponse(presetSettings, disconnectReason);
  }

  const isActive = sessionResult.status === "active";
  return {
    connected: isActive,
    suspended: !isActive,
    port: isActive ? session.port : undefined,
    showLog: session.showLog ?? false,
    autoSend: session.autoSend ?? true,
    autoApproveTools: session.autoApproveTools ?? false,
    approvalMode: normalizeApprovalMode(session.approvalMode) ?? DEFAULT_APPROVAL_MODE,
    defaultAutoApproveTools: presetSettings.defaultAutoApproveTools,
    defaultApprovalMode: normalizeApprovalMode(presetSettings.defaultApprovalMode) ?? DEFAULT_APPROVAL_MODE,
    workspaceId: session.workspaceId ?? 'global',
    workspaceName: session.workspaceName,
    agentPreset: session.agentPreset,
    siteId: session.siteId,
  };
}

function createDisconnectedStatusResponse(
  presetSettings: SessionPresetSettings,
  disconnectReason?: SessionDisconnectReason,
  error?: string
) {
  return {
    connected: false,
    suspended: false,
    disconnectReason,
    showLog: false,
    autoSend: true,
    autoApproveTools: false,
    approvalMode: normalizeApprovalMode(presetSettings.defaultApprovalMode) ?? DEFAULT_APPROVAL_MODE,
    defaultAutoApproveTools: presetSettings.defaultAutoApproveTools,
    defaultApprovalMode: normalizeApprovalMode(presetSettings.defaultApprovalMode) ?? DEFAULT_APPROVAL_MODE,
    workspaceId: 'global',
    error,
  };
}

function getDisconnectReasonForHealthStatus(status: GatewayHealthStatus): SessionDisconnectReason {
  return status === "unauthorized" ? "invalid_token" : "gateway_unavailable";
}

function handleSetLogVisible(
  request: SetLogVisibleMessageRequest,
  currentTabId: number | null | undefined,
  sendResponse: SendResponse
): void {
  const targetTabId = request.tabId ?? currentTabId;
  const show = request.show ?? false;
  if (!targetTabId) {
    sendResponse({ success: false, error: "Missing Tab ID" });
    return;
  }

  respondAsync(
    updateSessionLog(targetTabId, show).then(() => {
      void chrome.tabs.sendMessage(targetTabId, { type: "TOGGLE_LOG", show }).catch(ignoreRuntimeError);
      chrome.runtime.sendMessage({ type: "LOG_VISIBLE_CHANGED", tabId: targetTabId, show }, () => {
        void chrome.runtime.lastError;
      });
      return { success: true };
    }),
    sendResponse
  );
}

function handleSetAutoSend(
  request: SetAutoSendMessageRequest,
  currentTabId: number | null | undefined,
  sendResponse: SendResponse
): void {
  const targetTabId = request.tabId ?? currentTabId;
  if (!targetTabId) {
    sendResponse({ success: false, error: "Missing Tab ID" });
    return;
  }

  if (typeof request.autoSend !== "boolean") {
    sendResponse({ success: false, error: "Missing auto-send value" });
    return;
  }

  const autoSend = request.autoSend;
  respondAsync(
    updateSessionAutoSend(targetTabId, autoSend).then(() => {
      void chrome.tabs.sendMessage(targetTabId, { type: "SET_AUTO_SEND", autoSend }).catch(ignoreRuntimeError);
      chrome.runtime.sendMessage({ type: "AUTO_SEND_CHANGED", tabId: targetTabId, autoSend }, () => {
        void chrome.runtime.lastError;
      });
      return { success: true };
    }),
    sendResponse
  );
}

async function requestUserAttention(
  request: RequestUserAttentionMessageRequest,
  sender: chrome.runtime.MessageSender
): Promise<{ success: boolean; error?: string; skipped?: boolean; sound?: "played" | "failed"; soundError?: string }> {
  const attentionResult = await updateWindowAttention(sender, true);

  if (!request.playSound) {
    return attentionResult;
  }

  const soundResult = await playAttentionSound();
  if (!soundResult.success) {
    return {
      ...attentionResult,
      sound: "failed",
      soundError: soundResult.error,
    };
  }

  return {
    ...attentionResult,
    sound: "played",
  };
}

function respondAsync<T>(promise: Promise<T>, sendResponse: SendResponse): void {
  void promise.catch((error: unknown) => ({
    success: false,
    error: getErrorMessage(error),
  })).then(sendResponse);
}

function ignoreRuntimeError(_error: unknown): void {
  void chrome.runtime.lastError;
}
