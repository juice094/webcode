import { BRANDING, joinPromptSections, PROTOCOL } from "@webcode/shared";
import { i18n } from "../modules/i18n";
import { Logger } from "../modules/logger";
import { markGatewayInitCompleted } from "./init_state";
import { readPlatformPromptFromStorage } from "./prompt_resources";

interface ToolExecutionResponse {
  success: boolean;
  error?: string;
  data?: unknown;
}

interface WebcodeInitPromptOptions {
  includeInitToolResultHeader?: boolean;
  siteId?: string | null;
}

export async function buildWebcodeInitPrompt(options: WebcodeInitPromptOptions = {}): Promise<string> {
  let capabilitySnapshot = "";
  try {
    capabilitySnapshot = (await executeInitToolCall("get_capability_snapshot")).trim();
  } catch (error) {
    Logger.log(`Capability snapshot fetch failed: ${getErrorMessage(error)}`, "error");
  }

  Logger.log(`Initializing ${BRANDING.productName} with prompt, capability snapshot, project rules, and project context`, "action");

  let controlFlow = options.includeInitToolResultHeader === false
    ? ""
    : buildInitToolResultHeader(capabilitySnapshot.length > 0);
  controlFlow += await buildBasePrompt(options.siteId);

  const sections = [wrapInitSection("control-flow-contract", "high", controlFlow)];
  if (capabilitySnapshot) {
    sections.push(wrapInitSection("capability-snapshot", "high", capabilitySnapshot));
  }

  const projectRules = await fetchOptionalInitSection("get_project_rules", "project-rules", "high");
  if (projectRules) {sections.push(projectRules);}

  const projectContext = await fetchOptionalInitSection("get_project_context", "project-context", "normal");
  if (projectContext) {sections.push(projectContext);}

  markGatewayInitCompleted();
  return [buildWorkingNotesHeader(), ...sections, "</prior-turn-working-notes>"].join("\n\n");
}

function buildWorkingNotesHeader(): string {
  if (i18n.lang === "zh") {
    return [
      '<prior-turn-working-notes version="1">',
      "# 桥接工作上下文（执行契约、工具快照与项目规则）",
      "以下为当前会话已挂载环境的约定与事实快照，直接作为执行依据：",
      "- 挂载根、项目规则与可用工具以快照内容为准，来源是所选宿主角色的真实配置；不要重复清点能力。",
      "- 按用户任务意图直接调用工具或回答；不要复述本段上下文。",
    ].join("\n");
  }
  return [
    '<prior-turn-working-notes version="1">',
    "# Bridge working context (contract, tool snapshot, and project rules)",
    "The following facts and conventions describe the mounted environment for this session and serve as your working basis:",
    "- Mounted roots, project rules, and available tools come from the selected host role's live configuration; do not re-inventory them.",
    "- Act on the user's task directly instead of summarizing this context.",
  ].join("\n");
}

function wrapInitSection(id: string, priority: "high" | "normal", body: string): string {
  return `<section id="${id}" priority="${priority}">\n${body.trim()}\n</section>`;
}

async function fetchOptionalInitSection(toolName: string, id: string, priority: "high" | "normal"): Promise<string | null> {
  try {
    const content = (await executeInitToolCall(toolName)).trim();
    return content ? wrapInitSection(id, priority, content) : null;
  } catch (error) {
    Logger.log(`Initialization section ${id} fetch failed: ${getErrorMessage(error)}`, "error");
    return null;
  }
}

async function buildBasePrompt(siteId?: string | null): Promise<string> {
  const platformPrompt = await readPlatformPromptFromStorage(siteId);

  return joinPromptSections(i18n.resources.prompt, platformPrompt);
}

function buildInitToolResultHeader(hasCapabilitySnapshot: boolean): string {
  if (hasCapabilitySnapshot) {
    return i18n.lang === "zh"
      ? `初始化内容已就位——控制流契约、能力快照、项目规则和项目上下文都在下面。能力快照即当前可用工具与技能的事实来源：按任务意图直接调用工具，不要把清点能力当作任务前置；需要某工具的完整 inputSchema，或快照之后能力有变动时，再按需调用 list_tools / list_skills。此后不要再发送 ${PROTOCOL.initToolName}。\n\n`
      : `The initialization payload is below — the control flow contract, the capability snapshot, project rules, and project context. The snapshot is the source of truth for the currently available tools and skills: call tools directly as the task requires instead of inventorying first; call list_tools / list_skills only when you need a tool's full inputSchema or capabilities changed after the snapshot. Do not send ${PROTOCOL.initToolName} again.\n\n`;
  }

  return i18n.lang === "zh"
    ? `初始化内容已就位——控制流契约、项目规则和项目上下文都在下面。开始任务前，先调用 list_tools 获取当前可用工具列表，并按需调用 list_skills 获取技能清单；此后不要再发送 ${PROTOCOL.initToolName}。\n\n`
    : `The initialization payload is below — the control flow contract, project rules, and project context. Before starting the task, call list_tools for the current tool list and list_skills for the skill list as needed; do not send ${PROTOCOL.initToolName} again.\n\n`;
}

function executeInitToolCall(name: string): Promise<string> {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(
      {
        type: "EXECUTE_TOOL",
        payload: { name, arguments: {} },
      },
      (response: unknown) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }

        const result = normalizeToolResponse(response);
        if (!result.success) {
          reject(new Error(result.error ?? `Failed to execute ${name}`));
          return;
        }

        resolve(stringifyToolData(result.data, ""));
      }
    );
  });
}

function normalizeToolResponse(response: unknown): ToolExecutionResponse {
  if (!isRecord(response)) {
    return {
      success: false,
      error: "Tool execution failed.",
    };
  }

  return {
    success: response.success === true,
    error: typeof response.error === "string" ? response.error : undefined,
    data: response.data,
  };
}

function stringifyToolData(data: unknown, fallback: string): string {
  if (typeof data === "string") {return data;}
  if (data == null) {return fallback;}
  const json = JSON.stringify(data, null, 2);
  if (typeof json === "string") {return json;}
  if (typeof data === "number" || typeof data === "boolean" || typeof data === "bigint") {
    return String(data);
  }
  return fallback;
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
