import type { DiscoveredGateway, DiscoverGatewaysResponse, PairingErrorCode, RequestConnectResponse } from '../pairing_protocol';
import type { PopupTranslator } from './i18n';

/**
 * "Discovered workspaces" section of the popup.
 *
 * Self-contained on purpose: it looks its elements up itself and resolves the
 * active tab at click time, so the main popup script only has to show and hide
 * it. Pairing happens in the background; this file renders and sends messages.
 */
export type WorkspaceSection = {
  /** Shows the section and starts a scan. */
  show: () => void;
  hide: () => void;
};

type SectionElements = {
  card: HTMLElement;
  hint: HTMLElement;
  list: HTMLElement;
  rescanButton: HTMLButtonElement;
  status: HTMLElement;
  title: HTMLElement;
};

type SectionContext = {
  elements: SectionElements;
  t: PopupTranslator;
  scanning: boolean;
  connecting: boolean;
};

export function createWorkspaceSection(t: PopupTranslator): WorkspaceSection {
  const context: SectionContext = {
    elements: readElements(),
    t,
    scanning: false,
    connecting: false,
  };
  context.elements.title.textContent = t("discovered_title");
  context.elements.hint.textContent = t("discovered_hint");
  context.elements.rescanButton.textContent = t("discovered_rescan");
  context.elements.rescanButton.addEventListener("click", () => {
    void refreshSection(context);
  });

  return {
    show: () => {
      context.elements.card.classList.remove("hidden");
      void refreshSection(context);
    },
    hide: () => context.elements.card.classList.add("hidden"),
  };
}

async function refreshSection(context: SectionContext): Promise<void> {
  if (context.scanning || context.connecting) {
    return;
  }
  context.scanning = true;
  context.elements.rescanButton.disabled = true;
  setStatus(context, context.t("discovered_scanning"));

  const response = await sendMessage<DiscoverGatewaysResponse>({ type: "DISCOVER_GATEWAYS" });
  context.scanning = false;
  context.elements.rescanButton.disabled = false;

  const gateways = response?.success ? response.gateways ?? [] : [];
  renderGatewayList(context, gateways);
  setStatus(context, gateways.length > 0 ? "" : context.t("discovered_empty"));
}

function renderGatewayList(context: SectionContext, gateways: DiscoveredGateway[]): void {
  context.elements.list.textContent = "";
  for (const gateway of gateways) {
    context.elements.list.appendChild(createGatewayRow(context, gateway));
  }
}

function createGatewayRow(context: SectionContext, gateway: DiscoveredGateway): HTMLElement {
  const row = document.createElement("div");
  row.className = "discovered-item";

  const header = createGatewayHeader(context, gateway);
  const workspace = createWorkspaceField(context.t, gateway.workspaces ?? []);
  const role = createRoleField(context.t, gateway.agentPresets ?? []);
  const options = document.createElement("div");
  options.className = "discovered-options";
  if (workspace || role) {
    const fields = document.createElement("div");
    fields.className = "discovered-fields";
    if (workspace) {fields.appendChild(workspace.field);}
    if (role) {fields.appendChild(role.field);}
    options.appendChild(fields);
  }
  if (role) {options.appendChild(role.description);}
  const button = document.createElement("button");
  button.type = "button";
  button.className = "btn discovered-connect";
  renderGatewayButton(context, gateway, button);

  const buttonClick = () => {
    void connectGateway(context, gateway, button, workspace?.select.value, role?.select.value);
  };
  button.addEventListener("click", buttonClick);
  row.append(header);
  if (options.childElementCount > 0) {
    row.append(options);
  }
  const actions = document.createElement("div");
  actions.className = "discovered-actions";
  actions.append(button);
  row.append(actions);
  return row;
}

function createGatewayHeader(context: SectionContext, gateway: DiscoveredGateway): HTMLElement {
  const header = document.createElement("div");
  header.className = "discovered-header";
  const name = document.createElement("div");
  name.className = "discovered-name";
  name.textContent = (gateway.workspaces?.length ?? 0) > 0
    ? context.t("discovered_gateway_title")
    : (gateway.workspaceName ?? context.t("discovered_unknown_workspace"));
  const meta = document.createElement("div");
  meta.className = "discovered-meta";
  meta.textContent = describeGatewayMeta(context.t, gateway);
  name.appendChild(meta);
  header.append(name);
  return header;
}

function createWorkspaceField(
  t: PopupTranslator,
  workspaces: NonNullable<DiscoveredGateway["workspaces"]>
): { field: HTMLLabelElement; select: HTMLSelectElement } | null {
  if (workspaces.length === 0) {return null;}
  const field = document.createElement("label");
  field.className = "discovered-field";
  const label = document.createElement("span");
  label.className = "discovered-field-label";
  label.textContent = t("discovered_workspace_select_label");
  const select = document.createElement("select");
  select.className = "discovered-workspace-select";
  select.setAttribute("aria-label", t("discovered_workspace_select_label"));
  for (const workspace of workspaces) {
    const option = document.createElement("option");
    option.value = workspace.workspaceId;
    option.textContent = workspace.workspaceName;
    select.appendChild(option);
  }
  field.append(label, select);
  return { field, select };
}

function createRoleField(
  t: PopupTranslator,
  presets: NonNullable<DiscoveredGateway["agentPresets"]>
): { field: HTMLLabelElement; select: HTMLSelectElement; description: HTMLParagraphElement } | null {
  if (presets.length === 0) {return null;}
  const field = document.createElement("label");
  field.className = "discovered-field";
  const label = document.createElement("span");
  label.className = "discovered-field-label";
  label.textContent = t("discovered_role_select_label");
  const select = document.createElement("select");
  select.className = "discovered-workspace-select discovered-role-select";
  select.setAttribute("aria-label", t("discovered_role_select_label"));
  const defaultPreset = presets.find(preset => preset.isDefault) ?? presets[0];
  for (const preset of presets) {
    const option = document.createElement("option");
    option.value = preset.id;
    option.textContent = preset.name === preset.id ? (t(`agent_preset_${preset.id}`) || preset.name) : preset.name;
    if (preset.description) {option.title = preset.description;}
    if (preset === defaultPreset) {option.selected = true;}
    select.appendChild(option);
  }
  const description = document.createElement("p");
  description.className = "discovered-role-description";
  const updateDescription = () => {
    const selected = presets.find(preset => preset.id === select.value);
    const text = selected?.description?.trim() ?? "";
    select.title = text;
    description.textContent = text;
    description.title = text;
    description.hidden = text === "";
  };
  select.addEventListener("change", updateDescription);
  description.textContent = defaultPreset?.description?.trim() ?? "";
  description.hidden = description.textContent === "";
  description.title = description.textContent;
  select.title = description.textContent;
  field.append(label, select);
  return { field, select, description };
}

/**
 * Pure view model of one gateway row's connect button, so the multi-session
 * rules stay unit-testable without a DOM:
 *
 * - No active session: plain "Connect", always clickable.
 * - Active session on a 1.6.0+ gateway (sessionCount present): the button
 *   stays clickable — another browser may connect alongside — and names the
 *   live count. Multiple sessions per workspace are a feature, not a conflict.
 * - Active session on an older gateway (no sessionCount): the pre-1.6.0
 *   "Busy" fallback, disabled, because that gateway only accepts one session.
 */
export function describeGatewayConnection(gateway: DiscoveredGateway): {
  disabled: boolean;
  key: string;
  params?: Record<string, number>;
} {
  if (!gateway.sessionActive) {
    return { disabled: false, key: "discovered_connect" };
  }
  if (gateway.sessionCount === undefined) {
    return { disabled: true, key: "discovered_busy" };
  }
  return { disabled: false, key: "discovered_connect_alongside", params: { count: gateway.sessionCount } };
}

function renderGatewayButton(
  context: SectionContext,
  gateway: DiscoveredGateway,
  button: HTMLButtonElement
): void {
  const view = describeGatewayConnection(gateway);
  button.disabled = view.disabled;
  button.textContent = view.params ? context.t(view.key, view.params) : context.t(view.key);
}

/** Meta line: the port, plus the live session count when the gateway reports it. */
export function describeGatewayMeta(t: PopupTranslator, gateway: DiscoveredGateway): string {
  const port = `${t("port_label")} ${gateway.port}`;
  const parts = [port];
  if ((gateway.workspaces?.length ?? 0) > 1) {
    parts.push(t("discovered_daemon_roots", { count: gateway.workspaces?.length ?? 0 }));
  }
  if (gateway.sessionCount !== undefined && gateway.sessionCount > 0) {
    parts.push(t("discovered_sessions", { count: gateway.sessionCount }));
  }
  return parts.join(" · ");
}

async function connectGateway(
  context: SectionContext,
  gateway: DiscoveredGateway,
  button: HTMLButtonElement,
  workspaceId?: string,
  agentPreset?: string
): Promise<void> {
  if (context.connecting) {
    return;
  }
  context.connecting = true;
  button.disabled = true;
  button.textContent = context.t("discovered_connecting");
  setStatus(context, context.t("discovered_connecting"));

  const response = await requestConnect(gateway.port, workspaceId, agentPreset);
  context.connecting = false;

  if (response?.success) {
    setStatus(context, context.t("discovered_connected"));
    window.setTimeout(() => window.close(), 600);
    return;
  }

  renderGatewayButton(context, gateway, button);
  setStatus(context, describeFailure(context, response?.code) ?? response?.error ?? context.t("discovered_failed"));
}

async function requestConnect(
  port: number,
  workspaceId?: string,
  agentPreset?: string
): Promise<RequestConnectResponse | null> {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tabId = tabs[0]?.id;
  if (!tabId) {
    return null;
  }
  return sendMessage<RequestConnectResponse>({
    type: "REQUEST_CONNECT",
    port,
    tabId,
    ...(workspaceId ? { workspaceId } : {}),
    ...(agentPreset ? { agentPreset } : {}),
  });
}

function describeFailure(context: SectionContext, code: PairingErrorCode | undefined): string | null {
  if (code === "declined") {return context.t("discovered_declined");}
  if (code === "rate-limited") {return context.t("discovered_rate_limited");}
  if (code === "no-workspace") {return context.t("discovered_no_workspace");}
  if (code === "unknown-workspace") {return context.t("discovered_unknown_workspace_error");}
  if (code === "unknown-agent-preset") {return context.t("discovered_unknown_role_error");}
  if (code === "version-mismatch") {return context.t("discovered_version_mismatch");}
  if (code === "forbidden-origin") {return context.t("discovered_forbidden_origin");}
  return null;
}

function setStatus(context: SectionContext, text: string): void {
  context.elements.status.textContent = text;
}

function readElements(): SectionElements {
  return {
    card: document.getElementById("discoveredCard") as HTMLElement,
    hint: document.getElementById("discoveredHint") as HTMLElement,
    list: document.getElementById("discoveredList") as HTMLElement,
    rescanButton: document.getElementById("rescanGatewaysBtn") as HTMLButtonElement,
    status: document.getElementById("discoveredStatus") as HTMLElement,
    title: document.getElementById("discoveredTitle") as HTMLElement,
  };
}

function sendMessage<T>(message: unknown): Promise<T | null> {
  return new Promise(resolve => {
    chrome.runtime.sendMessage(message, (response: unknown) => {
      if (chrome.runtime.lastError) {
        resolve(null);
        return;
      }
      resolve(response as T);
    });
  });
}
