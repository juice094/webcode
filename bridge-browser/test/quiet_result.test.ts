export {};

async function main(): Promise<void> {
  installNavigator("zh-CN");
  const {
    buildQuietSuccessSummary,
    formatToolResultOutcome,
  } = await import("../src/modules/result_format");
  const { i18n } = await import("../src/modules/i18n");
  const { ToolRequestRegistry } = await import("../src/content/tool_request_registry");

  await runTest("quiet execute_command success is exactly one OK line", () => {
    const original = '{\n  "success": true,\n  "stdout": "hi",\n  "exitCode": 0\n}';
    const summary = buildQuietSuccessSummary("execute_command", { command: "echo hi", quiet: true });
    assertEqual(summary, "OK (exit 0)", "execute_command quiet summary");
    assertEqual(
      formatToolResultOutcome("execute_command", original, false, summary),
      "execute_command 跑完了，OK (exit 0)",
      "quiet success line"
    );
  });

  await runTest("quiet execute_command failure keeps the full error and never says OK", () => {
    const failure = "Command failed with exit code 3.\nstderr:\nquiet-failure-detail\nsecond line";
    const summary = buildQuietSuccessSummary("execute_command", { command: "exit 3", quiet: true });
    const formatted = formatToolResultOutcome("execute_command", failure, true, summary);
    assertEqual(formatted, `execute_command 没成功：${failure}`, "quiet failure text changed");
    assert(formatted.includes("quiet-failure-detail\nsecond line"), "full stderr was not preserved");
    assert(!formatted.includes("OK (exit 0)"), "failure path must not emit a success signal");
  });

  await runTest("quiet absent/false keeps the default byte-for-byte snapshot", () => {
    const original = '{\n  "success": true,\n  "stdout": "hi"\n}';
    const snapshot = "execute_command 跑完了，结果如下：\n```text\n" + original + "\n```";
    assertEqual(buildQuietSuccessSummary("execute_command", { command: "echo hi" }), undefined, "absent quiet");
    assertEqual(
      buildQuietSuccessSummary("execute_command", { command: "echo hi", quiet: false }),
      undefined,
      "explicit false quiet"
    );
    assertEqual(
      formatToolResultOutcome("execute_command", original, false, undefined),
      snapshot,
      "default output snapshot"
    );
    assertEqual(
      formatToolResultOutcome("execute_command", "ok", false, undefined),
      "execute_command 跑完了，结果是：ok",
      "default inline snapshot"
    );
  });

  await runTest("quiet edit_file reports the applied edit count", () => {
    const twoEdits = {
      path: "a.txt",
      quiet: true,
      edits: [{ oldText: "a", newText: "b" }, { oldText: "c", newText: "d" }],
    };
    assertEqual(buildQuietSuccessSummary("edit_file", twoEdits), "OK (2 edits applied)", "edit count");
    assertEqual(
      formatToolResultOutcome("edit_file", "full diff", false, buildQuietSuccessSummary("edit_file", twoEdits)),
      "edit_file 跑完了，OK (2 edits applied)",
      "quiet edit line"
    );
    assertEqual(
      buildQuietSuccessSummary("edit_file", { path: "a.txt", quiet: true, edits: [{ oldText: "a", newText: "b" }] }),
      "OK (1 edit applied)",
      "singular edit count"
    );
    assertEqual(
      buildQuietSuccessSummary("edit_file", {
        path: "a.txt",
        quiet: true,
        patch: "@@ -1,1 +1,1 @@\n-a\n+b\n@@ -5,1 +5,1 @@\n-c\n+d\n",
      }),
      "OK (2 edits applied)",
      "patch hunk count"
    );
  });

  await runTest("quiet edit_file dryRun still returns the full diff", () => {
    const args = { path: "a.txt", quiet: true, dryRun: true, edits: [{ oldText: "a", newText: "b" }] };
    assertEqual(buildQuietSuccessSummary("edit_file", args), undefined, "dryRun must not collapse");
    assertEqual(
      formatToolResultOutcome("edit_file", "full dry-run diff", false, undefined),
      "edit_file 跑完了，结果是：full dry-run diff",
      "dryRun output snapshot"
    );
  });

  await runTest("quiet write_file reports one written file; read_file ignores quiet", () => {
    assertEqual(buildQuietSuccessSummary("write_file", { path: "a.txt", content: "x", quiet: true }), "OK (1 file written)", "write summary");
    assertEqual(
      formatToolResultOutcome("write_file", "Successfully wrote a.txt", false, "OK (1 file written)"),
      "write_file 跑完了，OK (1 file written)",
      "quiet write line"
    );
    const readSummary = buildQuietSuccessSummary("read_file", { path: "a.txt", quiet: true });
    assertEqual(readSummary, undefined, "read_file must not collapse");
    assertEqual(
      formatToolResultOutcome("read_file", "alpha\nbeta", false, readSummary),
      "read_file 跑完了，结果如下：\n```text\nalpha\nbeta\n```",
      "read_file output changed"
    );
  });

  await runTest("buffered quiet result flows through the registry as one line", () => {
    const registry = new ToolRequestRegistry();
    registry.markRunning("quiet-key");
    registry.markSettled("quiet-key");
    const quietSummary = buildQuietSuccessSummary("execute_command", { command: "echo hi", quiet: true });
    registry.saveToolResult("quiet-key", '{\n  "stdout": "hi",\n  "exitCode": 0\n}', {
      toolName: "execute_command",
      quietSummary,
    });
    const batch = registry.buildBufferedResultBatch(["quiet-key"]);
    assertEqual(batch.output, "execute_command 跑完了，OK (exit 0)", "registry quiet output");
    assert(!batch.output.includes("stdout"), "quiet result leaked the full payload");
  });

  await runTest("English quiet prefix follows the existing localized prefix", () => {
    i18n.lang = "en";
    try {
      assertEqual(
        formatToolResultOutcome("execute_command", "ignored", false, "OK (exit 0)"),
        "execute_command done — OK (exit 0)",
        "English quiet line"
      );
      assertEqual(
        formatToolResultOutcome("execute_command", "ok", false, undefined),
        "execute_command done — result: ok",
        "English default line"
      );
    } finally {
      i18n.lang = "zh";
    }
  });

}

function installNavigator(language: string): void {
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { language },
  });
}

async function runTest(name: string, test: () => void | Promise<void>): Promise<void> {
  try {
    await test();
    console.log(`PASS ${name}`);
  } catch (error) {
    console.error(`FAIL ${name}`);
    throw error;
  }
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {throw new Error(message);}
}

function assertEqual(actual: unknown, expected: unknown, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${JSON.stringify(expected)}, received ${JSON.stringify(actual)}`);
  }
}

void main();
