import { PROTOCOL } from "@webcode/shared";
import type { SiteSelectors } from "../modules/config";
import { i18n } from "../modules/i18n";

interface AutoInitTrigger {
  replacementStart: number;
  end: number;
}

export type AutoInitPromptMode = "replace-trigger" | "append-forgotten" | "append-manual";

const AUTO_INIT_TRIGGER_TOKEN_RE = /(?:\/webcode|@webcode)(?=$|[\s\n.,，。!?！？:：;；])/gi;
const AUTO_INIT_INVALID_PREFIX_RE = /[A-Za-z0-9_/@.]/;
const AUTO_INIT_IGNORABLE_PREFIX_RE = /[\s\u00a0\uFEFF\u200B]/;

export function findAutoInitTrigger(text: string): AutoInitTrigger | null {
  AUTO_INIT_TRIGGER_TOKEN_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = AUTO_INIT_TRIGGER_TOKEN_RE.exec(text)) !== null) {
    const tokenStart = match.index;
    const previousChar = tokenStart > 0 ? text[tokenStart - 1] : "";

    if (AUTO_INIT_INVALID_PREFIX_RE.test(previousChar)) {
      continue;
    }

    let replacementStart = tokenStart;
    while (replacementStart > 0 && AUTO_INIT_IGNORABLE_PREFIX_RE.test(text[replacementStart - 1])) {
      replacementStart--;
    }

    return {
      replacementStart,
      end: tokenStart + match[0].length,
    };
  }

  return null;
}

export function buildReplacementForContext(
  mode: AutoInitPromptMode,
  latestText: string,
  initPrompt: string
): string | null {
  if (mode === "replace-trigger") {
    const latestTrigger = findAutoInitTrigger(latestText);
    if (!latestTrigger) {return null;}
    return buildInitReplacement(latestText, latestTrigger, initPrompt);
  }

  if (mode === "append-forgotten" && !latestText.trim()) {return null;}
  return buildAppendInitReplacement(latestText, initPrompt);
}

export function buildAttachedInitPromptNotice(): string {
  if (i18n.lang === "zh") {
    return [
      "当前工作区的桥接约定、可用工具快照与项目规则已整理在随附的 Markdown 文件中，作为本轮上下文依据。",
      "请直接读取并遵循其中的挂载范围与工具约定执行任务，不要重复清点能力。",
    ].join("\n");
  }

  return [
    "The bridge contract, available tool snapshot, and project rules for the mounted workspace are provided in the attached Markdown file as context for this session.",
    "Read and follow the mounted roots and tool conventions in that file directly; do not re-inventory capabilities.",
  ].join("\n");
}

export function getMaxInlineChars(selectors: SiteSelectors): number {
  return typeof selectors.maxInlineChars === "number" && selectors.maxInlineChars > 0
    ? selectors.maxInlineChars
    : 0;
}

export function hasInitializationContextMarker(text: string): boolean {
  const normalizedText = normalizePromptMarkerText(text);
  if (!normalizedText) {return false;}

  if (normalizedText.includes(PROTOCOL.initToolName.toLowerCase())) {
    return true;
  }

  if (
    hasResourcePromptMarker(normalizedText, i18n.resources.prompt) ||
    hasResourcePromptMarker(normalizedText, i18n.resources.init)
  ) {
    return true;
  }

  return hasOversizedInitPromptNoticeMarker(normalizedText) ||
    hasProtocolPromptScaffoldMarker(normalizedText);
}

function buildInitReplacement(text: string, trigger: AutoInitTrigger, initPrompt: string): string {
  const beforeTrigger = text.slice(0, trigger.replacementStart);
  const afterTrigger = text.slice(trigger.end);
  const prefix = beforeTrigger.trim() ? "\n\n" : "";
  return `${beforeTrigger}${prefix}${initPrompt.trim()}\n\n${afterTrigger}`;
}

function buildAppendInitReplacement(text: string, initPrompt: string): string {
  const beforeInitPrompt = text.trimEnd();
  const prefix = beforeInitPrompt.trim() ? "\n\n" : "";
  return `${beforeInitPrompt}${prefix}${initPrompt.trim()}`;
}

function hasResourcePromptMarker(normalizedText: string, resource: string | null): boolean {
  const marker = getResourcePromptMarker(resource);
  return Boolean(marker && normalizedText.includes(marker));
}

function getResourcePromptMarker(resource: string | null): string | null {
  if (!resource) {return null;}

  const normalizedResource = normalizePromptMarkerText(resource);
  if (!normalizedResource) {return null;}

  return normalizedResource.slice(0, Math.min(400, normalizedResource.length));
}

function hasOversizedInitPromptNoticeMarker(normalizedText: string): boolean {
  return normalizedText.includes("完整初始化上下文超过当前输入框字符限制") ||
    normalizedText.includes("full initialization context exceeds this input box character limit") ||
    normalizedText.includes("上一轮我已完成当前工作区挂载范围") ||
    normalizedText.includes("i already reviewed the mounted workspace roots") ||
    normalizedText.includes("当前工作区的桥接约定、可用工具快照与项目规则") ||
    normalizedText.includes("the bridge contract, available tool snapshot, and project rules");
}

function hasProtocolPromptScaffoldMarker(normalizedText: string): boolean {
  return normalizedText.includes("mcp_action") &&
    normalizedText.includes("purpose") &&
    normalizedText.includes("available tools");
}

function normalizePromptMarkerText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/\u00a0/g, " ")
    .replace(/[\u200B-\u200D\u2060\uFEFF]/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .toLowerCase();
}
