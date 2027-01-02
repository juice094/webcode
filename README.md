<div align="center">
  <img src="doc/assets/webcode-logo-v2.png" width="150" alt="webcode logo">

# webcode

**Connect web AI to local workspaces — through DeepSeek Harness (DSH) or VS Code.**

The browser extension links supported web AI chats to a local gateway, bringing your workspace rules, skills, and local tools into the conversation under explicit workspace and command approval controls.

[中文](./README_zh.md) · [Documentation](doc/README.md) · [Releases](https://github.com/juice094/webcode/releases) · [Security](SECURITY.md)

[![Test](https://github.com/juice094/webcode/actions/workflows/test.yml/badge.svg)](https://github.com/juice094/webcode/actions/workflows/test.yml)
[![Release](https://img.shields.io/github/v/release/juice094/webcode)](https://github.com/juice094/webcode/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-16a34a)](LICENSE)
</div>

---

## What webcode does

- **Workspace and role sessions**: choose a local workspace and an agent preset per browser tab; in DSH bridge mode the host bridge mounts the selected DSH preset for real, reusing its native tools, rules, and skills while keeping only the JSON-block transport contract and gateway approvals/write locks.
- **One local daemon, many sessions**: multiple tabs and separate Chromium/Edge profiles share one local gateway (`127.0.0.1:34567+`) with isolated session tokens.
- **Close to release**: closing a tab revokes its token, releases its write lock, and leaves the shared gateway available for other tabs.
- **Native tool passthrough with guardrails**: in DSH bridge mode tools run as the selected preset's native DSH tools (no local fallback), behind gateway command approval, sensitive-file protection, and per-root write locks; standalone VS Code mode uses the gateway's local tools.

## Download and quick start

Download the latest `webcode-bridge-browser-<version>.zip` and `webcode-gateway-vscode-<version>.vsix` from [GitHub Releases](https://github.com/juice094/webcode/releases).

### Option A: DeepSeek Harness (primary path)

1. Install the DSH host bridge bundle from its single source of truth: the `dsh-local-gateway` package (`./webcode` subpath) in the `dsh-ext` repository, with `capabilityBridge` enabled on `local-gateway-webcode`. This repository no longer ships a duplicate standalone DSH bundle at its root. Starting `dsh web` brings up the local gateway (running `gateway-vscode/out/headless.js`) and stages the browser extension at `%LOCALAPPDATA%\webcode\browser-extensions\bridge`.
2. Open `edge://extensions` (or `chrome://extensions`), enable **Developer mode**, click **Load unpacked**, and select the staged `bridge` directory.
3. Open a supported AI site (for example DeepSeek), refresh the page, and click the **webcode** toolbar icon.
4. Pick a **workspace** and **role**, click **Connect this tab**, and approve the pairing prompt in DSH.

> After a plugin update replaces the extension files, click **Reload** on the extension card in `edge://extensions` / `chrome://extensions`.

### Option B: Standalone VS Code host

1. Install `webcode-gateway-vscode-<version>.vsix` in VS Code (`Extensions: Install from VSIX...`).
2. Load the browser extension as above, open the webcode popup, and expand **VS Code connection** to pair with the local gateway.

## Project layout

| Path | Responsibility |
| --- | --- |
| `bridge-browser/` | Chromium/Edge extension: popup, page bridge, tool result delivery, tab sessions. |
| `gateway-vscode/` | Shared local gateway engine (pairing, sessions, approvals/write locks, bridge tool adapters, VS Code local tools), `out/headless.js`, and VS Code host adapter. |
| DSH host bridge (not duplicated here) | Single source lives in `dsh-local-gateway` (`./webcode`) in the `dsh-ext` repository; this repo only hosts the shared gateway engine and browser extension. |
| `shared/` | Cross-package protocol constants, types, and configuration. |
| `evals/` | Unit tests, end-to-end scenarios, agent evaluations, and interactive QA harness. |
| `doc/` | Current architecture notes, open items, and site-integration references (legacy docs moved outside the repo; git history retains them). |
| `changelogs/` | Bilingual release notes (`en/` and `zh/`). |

## Development and checks

Requires Node.js 22 and pnpm 10.25.0.

```bash
pnpm install
pnpm --filter @webcode/shared run build

pnpm lint                      # ESLint across the monorepo
pnpm test                      # unit tests (gateway-vscode tests use isolated out-test/, never touch live out/)
pnpm --filter gateway-vscode run compile:runtime   # refresh live gateway-vscode/out/ (incl. out/headless.js)
pnpm audit:shipped:strict      # verify no vulnerable module is inlined in the shipped bundle
pnpm --filter gateway-vscode run build   # produce .vsix and browser .zip
```

See [Contributing](CONTRIBUTING.md) for the full workflow.

## Documentation

- [DSH-first architecture](doc/architecture/DSH_FIRST_zh.md) (Chinese): components, pairing flow, session lifecycle, and host tool bridge.
- [Documentation index](doc/README.md) · [Agent rules](AGENTS_en.md) · [Open items](doc/TODO.md).
- [Browser extension README](bridge-browser/README.md) · [Gateway engine README](gateway-vscode/README.md)

## Community and security

- [Contributing guide](CONTRIBUTING.md) · [Code of Conduct](CODE_OF_CONDUCT.md)
- Report vulnerabilities privately via [Security Advisories](https://github.com/juice094/webcode/security/advisories/new) — see [Security Policy](SECURITY.md).

## Provenance and license

This project is an independent fork of [three-water666/webcode](https://github.com/three-water666/webcode). Upstream was inactive; this repository has since been substantially reworked around a local multi-session gateway. There is no affiliation with or endorsement by the original author.

Licensed under the [MIT License](LICENSE). Original copyright belongs to three-water666. Thanks to the [LINUX DO](https://linux.do/) community for technical discussion and open-source sharing.
