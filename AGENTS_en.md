# AGENTS.md — webcode repository rules

Language: English ([中文](AGENTS.md))

## 1. Sources of truth

Primary path: **DSH local gateway plugin + browser extension**. Standalone VS Code host is a compatibility fallback.

| Concern | Single source |
| --- | --- |
| DSH host bridge (preset bridge Agents, tool passthrough, pairing UI, workspace/role options) | `C:/Users/22414/dev/dsh-ext/packages/dsh-local-gateway/webcode/` (subpath export `./webcode`, row id `local-gateway-webcode`) |
| Shared gateway engine, headless entry, approvals/write locks, bridge tool adapters | `gateway-vscode/src/gateway/`, `src/host/`, `src/gateway.ts` (adapters: `bridgeToolLocalTools.ts`, `bridgeToolSessionStore.ts`) |
| VS Code host local tools (**VS Code local mode only**, never executed in DSH bridge mode) | `gateway-vscode/src/tools/index.ts` (`LOCAL_TOOLS`, 15 tools) |
| Browser extension | `bridge-browser/src/` |
| Protocol constants (ports, auth header, BPV, schema) | `shared/src/` |

- This repo root is **no longer an installable DSH bundle**; never recreate `packages/dsh-webcode-gateway` here.
- Deployed extension dir: `%LOCALAPPDATA%/webcode/browser-extensions/bridge`. After updating files, reload the extension in **every** running browser profile (`edge://extensions` / `chrome://extensions`); stale service workers speak the old protocol.

## 2. Protect `out/` and safe commands

The production daemon runs `gateway-vscode/out/headless.js` directly. Unit tests compile to an isolated `out-test/` (moved aside to temp on clean, never touching `out/`). Node 22 + pnpm 10.25.0:

```bash
pnpm install && pnpm --filter @webcode/shared run build
pnpm --filter bridge-browser exec tsc --noEmit
pnpm --filter bridge-browser test
pnpm --filter bridge-browser run build
pnpm --filter gateway-vscode test                 # eslint + tests in out-test/
pnpm --filter gateway-vscode run compile:runtime  # non-destructive refresh of live out/ (incl. out/headless.js)
```

Never delete or wipe `gateway-vscode/out/` manually. Run `npm test` inside `dsh-ext/packages/dsh-local-gateway` for host bridge unit tests plus equivalence/protocol gates after editing contract files.

## 3. Coding invariants

- Named constants for ports/timeouts/limits/markers (module top or `shared`); no magic literals.
- Model-facing strings must never contain the product name or `VS Code` (`modelFacingIdentity.test.ts` and `model_facing_identity.test.ts` enforce this).
- Bridge tool arguments are not rewritten and `isError` is passed through. Bridge timeouts/errors **never fall back** to re-running commands locally.
- Workspace/role dropdowns stay aligned with DSH `workspaceRegistry` and the official preset picker (`remoteExportList` + `ui-agent-preset.chatEnabled`), with no local hardcoded exclusion list.

## 4. Commit messages

Conventional Commit titles. For multi-file changes, add `- ` bullet body lines (≤100 chars per line) describing behavior changes only — no command logs or lint/test output.

## 5. Real-browser and QA guardrails

- Never touch pool collection conversations or trigger login/registration/captcha; always test in a brand-new chat tab. Prefer the pool `/api/dsh-subagent-deepseek-web/open` route for pool profiles (`cdpPort` accounts attach-only), or an isolated `--user-data-dir` with a CDP port.
- Interactive QA (`qa:start`) must run in its own isolated workspace/config, never against this working tree; only run it when the user explicitly asks or agrees.

## 6. Docs

Current docs only: [README](README.md) · [Architecture (zh)](doc/architecture/DSH_FIRST_zh.md) · [Docs index](doc/README.md) · [Open items](doc/TODO.md). Legacy VS Code-host manuals and old plans were moved out of the repository (recoverable via git history).
