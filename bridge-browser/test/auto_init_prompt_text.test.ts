export {};

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {throw new Error(message);}
}

async function main(): Promise<void> {
  const {
    buildAttachedInitPromptNotice,
    buildReplacementForContext,
    hasInitializationContextMarker,
  } = await import("../src/content/auto_init_prompt_text");

  const notice = buildAttachedInitPromptNotice();
  assert(hasInitializationContextMarker(notice), "attached init notice must be recognized as an initialization marker");

  const replacement = buildReplacementForContext("replace-trigger", "帮我看下状态 /webcode", notice);
  assert(replacement !== null && !replacement.includes("/webcode"), "trigger token must be replaced by the notice");
  assert(replacement.startsWith("帮我看下状态"), "user task prefix must stay ahead of the continuity notice");

  process.stdout.write("OK attached init notice framing, marker dedup, and trigger replacement.\n");
}

void main();
