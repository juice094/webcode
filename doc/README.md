# Documentation Index

Language: English | [中文](README_zh.md)

> The primary path is now **DSH local gateway + browser extension**. Start with the [DSH-first architecture](architecture/DSH_FIRST_zh.md) (Chinese). The documents marked "legacy VS Code host" below are kept for history and compatibility reference; some installation/configuration details no longer describe the DSH primary path.

## Current DSH primary path

- [DSH-first architecture](architecture/DSH_FIRST_zh.md) (Chinese): components, connection flow, workspaces/roles, multi-tab and multi-browser sessions, close-on-tab-close, host capability bridge, popup UI, build/check commands.
- [Project README](../README.md): quick start, layout, development commands.
- [Browser extension README](../bridge-browser/README.md): popup, session lifecycle, updates, troubleshooting.
- [Gateway engine README](../gateway-vscode/README.md) (Chinese): shared gateway engine and legacy VS Code adapter.

## Legacy VS Code host material (history / compatibility reference)

These documents come from before the fork or from the VS Code host era. Tool approval, initialization, result delivery, and site-extension mechanics are still useful references; for installation steps involving the VS Code Marketplace, `webcodeGateway.*` settings, or standalone browser keepalive, use the root README and DSH-first architecture instead.

- [Getting started index](getting-started/index.md): browser modes, manual bridge installation, FAQ, build guide.
- [Guides index](guides/index.md): MCP, Skills, site support.
- [Reference index](reference/index.md): built-in tools, `read_file` / search / terminal design notes, dependency audit exemptions, terminology.
- [Architecture index](architecture/index.md): platform prompt guide and current DSH architecture notes.
- [Plans and reports index](plans/index.md): development plans, dependency governance, and phase reports (historical; conclusions are not current acceptance criteria).

## Archive and workflow

- [Archived documents](_archive/README.md): superseded material with context and replacements (Chinese).
- [UI/UX development Agent Skill](../.codex/skills/ui-ux-development/SKILL.md): workflow for future UI changes (Chinese).

## Related entries

- [Evals README](../evals/README.md): evaluations and interactive QA.
- [Chinese docs index](README_zh.md).
