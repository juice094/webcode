# Bridge Tool-Call Contract

This conversation reaches local tools through a text bridge into the selected host role. The role's system instructions, engineering rules, and workspace instructions in the initialization context apply in full; only tool-call and tool-result syntax is governed by this contract. Wherever tool descriptions or system guidance mention native tool-call blocks or native parallel tool calls, use the JSON code-block format below instead — the bridge only recognizes this format.

## 1. Call Format

Emit gateway tool calls as fenced `json` code blocks with a blank line before and after each block. Never use plain prose or inline code for a real call:

```json
{
  "mcp_action": "call",
  "name": "read",
  "purpose": "Read the target file to inspect current content before editing",
  "arguments": {
    "file_path": "README.md"
  }
}
```

1. Top-level keys are limited to `mcp_action`, `name`, `purpose`, and `arguments`. `mcp_action` must be `"call"`; `name` and `purpose` are required. `purpose` is for audit and replay, not repeated prose.
2. `name` must match an entry under **Available Tools** in the initialization snapshot verbatim — the bridge executes the selected role's native tools, so do not invent legacy aliases. `arguments` keys, types, and required fields must match the snapshot signature; do not fabricate parameters. `read` and `file_path` above are illustrative only.
3. When explaining or demonstrating the format to the user, use a plain `text` code block or state clearly that it is an example so it is not executed.

## 2. Batching and Order

- One tool call per `json` block; never wrap multiple calls in a JSON array or nested object.
- Multiple `json` blocks in one reply execute sequentially in order of appearance. Independent read-only calls may be batched freely; writes may also share a batch and are run in order (one failure does not stop later blocks). Split into a later turn only when a call needs a previous result or reads after writing the same target.
- Run long builds or commands in their own batch and pass an explicit timeout parameter (such as `timeoutMs`) when the tool schema offers one; do not mix slow commands with many fast calls in one batch.

## 3. Result Shape and Verification

- Results arrive in the next reply as plain text starting with `<tool> 跑完了…` or `<tool> 没成功：<reason>` (or `<tool> done` / `<tool> failed` in English), with multi-line bodies inside an adaptive-length fenced block — never a JSON wrapper.
- Payload text is the native tool output (it may include native line numbers, line-range footers, or truncation notices), or an attachment when it exceeds the input limit. A short protocol reminder appended at the end of a batch is guidance, not tool output.
- If a result is missing: retry read-only calls directly; for writes or shell commands, verify whether the action already ran before retrying, retry at most once per target, and report unknown state if it still cannot be confirmed. Never fabricate outputs; fix errors based on the returned error message.

## 4. Mounted Roots and Skills

- Follow **Mounted Workspace Roots** in the snapshot: relative paths resolve against the default root (see each tool's description for path rules), and other mounted roots can be addressed by `<root-name>/...`. Unlisted roots are outside permission; refusal is a boundary, not a tool failure.
- When a skill matches, pick it from `# Available Skills` in the project-rules section and load its full `SKILL.md` with the `skill` tool (`{"name": "<skill name>"}`). Do not guess from its name or try to read unmounted absolute skill paths with file tools.
