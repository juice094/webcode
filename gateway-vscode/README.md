<!-- This README is generated for the VS Code Marketplace package. -->
<!-- Sources: ../README.md (English) and ../README_zh.md (Chinese) -->

<div align="center">
  <img src="doc/assets/webcode-logo-v2.png" width="150" alt="webcode logo">

# webcode

**Connect web AI to local workspaces — through DeepSeek Harness (DSH) or VS Code.**

The browser extension links supported web AI chats to a local gateway, bringing your workspace rules, skills, and local tools into the conversation under explicit workspace and command approval controls.

[中文](./README_zh.md) · [Documentation](doc/README.md) · [Releases](https://github.com/juice094/webcode/releases) · [Security](SECURITY.md)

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

---

<div align="center">
  <img src="doc/assets/webcode-logo-v2.png" width="150" alt="webcode logo">

# webcode

**把网页里的 AI 接入本地工作区——支持 DeepSeek Harness（DSH）或独立 VS Code 宿主。**

浏览器扩展把受支持的网页 AI 对话连接到本地网关，按所选工作区与角色加载规则、技能和本地工具，并提供分级命令审批与敏感文件保护。

[English](./README.md) · [文档](doc/README_zh.md) · [下载发布版](https://github.com/juice094/webcode/releases) · [安全策略](SECURITY.md)

[![Release](https://img.shields.io/github/v/release/juice094/webcode)](https://github.com/juice094/webcode/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-16a34a)](LICENSE)
</div>

---

## 现在的 webcode

- **工作区与角色会话**：每个浏览器标签独立选择本地工作区与 Agent 预设；DSH 桥模式下宿主桥真实挂载所选 DSH preset，工具、系统规则与技能直接复用 DSH 单一来源，仅保留网页 JSON 代码块传输契约与审批/写锁。
- **单 daemon、多会话**：多个标签、多个 Edge/Chrome 进程共享同一本地网关（`127.0.0.1:34567` 起），按标签持有独立 token。
- **关闭即释放**：关闭标签即吊销该标签 token、释放写锁并持久化，共享端口继续供其它会话复用。
- **原生工具透传与护栏**：DSH 桥模式下工具由所选 preset 的原生工具执行（无本地回退），统一经过网关分级命令审批、敏感文件保护与按根写锁；独立 VS Code 模式下由网关本地工具运行。

## 下载与快速开始

从 [GitHub Releases](https://github.com/juice094/webcode/releases) 下载最新版 `webcode-bridge-browser-<版本号>.zip` 与 `webcode-gateway-vscode-<版本号>.vsix`。

### 方式 A：DeepSeek Harness（推荐主路径）

1. 安装 DSH 宿主桥 bundle：单一真源为 `dsh-ext` 仓 `packages/dsh-local-gateway`（子路径 `./webcode`，在 DSH 插件配置 `local-gateway-webcode` 中已默认启用 `capabilityBridge`），不再直接以本仓库根地址作为独立 DSH 插件安装（本仓已移除重复的宿主 bundle 副本）。启动 `dsh web` 后宿主 bundle 会自动拉起本地网关（读取本仓 `gateway-vscode/out/headless.js`），并把浏览器扩展部署到 `%LOCALAPPDATA%\webcode\browser-extensions\bridge`（确切路径见启动日志中的「🧩 浏览器扩展已就绪」）。
2. 打开 `edge://extensions`（或 `chrome://extensions`），开启右上角「开发人员模式」，点击「加载解压缩的扩展」，选择上述 `bridge` 目录。
3. 打开受支持的 AI 站点（如 DeepSeek）并刷新页面，点击工具栏中的 **webcode** 图标。
4. 在 popup 中选择**工作区**与**角色**，点击「连接当前页面」，并在 DSH 弹出的配对确认卡中批准。

> 插件后续更新扩展文件后，请在扩展管理页点击该扩展的「重新加载」按钮，确保后台 service worker 使用新协议。

### 方式 B：独立 VS Code 宿主

1. 在 VS Code 中通过 `Extensions: Install from VSIX...` 安装 `webcode-gateway-vscode-<版本号>.vsix`。
2. 按上述步骤加载浏览器扩展，在 webcode popup 中展开「VS Code 连接」完成配对。

## 项目结构

| 目录 | 职责 |
| --- | --- |
| `bridge-browser/` | 浏览器扩展（popup、页面桥接、工具执行回填、标签会话）。 |
| `gateway-vscode/` | 共享本地 Gateway 引擎（配对、会话、审批/写锁、桥工具适配与 VS Code 本地工具）、`out/headless.js` 与 VS Code 宿主适配层。 |
| DSH 宿主桥（不在本仓重复存放） | 唯一真源在 `dsh-ext` 仓 `packages/dsh-local-gateway` 的 `./webcode` 子路径；本仓只保留网关引擎与浏览器扩展，避免双副本漂移。 |
| `shared/` | 跨包协议常量、类型与共享配置。 |
| `evals/` | 单元测试、端到端场景、Agent 评测与交互式 QA 工具。 |
| `doc/` | 当前有效架构说明、待办、平台接入参考（历史文档已迁出仓外，git 历史可追溯）。 |
| `changelogs/` | 中英文发布说明（`en/` 与 `zh/`）。 |

## 开发与验证

需要 Node.js 22 与 pnpm 10.25.0。

```bash
pnpm install
pnpm --filter @webcode/shared run build

pnpm lint                      # 全仓 ESLint
pnpm test                      # 各包单元测试（gateway-vscode 测试隔离到 out-test/，不触碰在役 out/）
pnpm --filter gateway-vscode run compile:runtime   # 仅刷新在役 gateway-vscode/out/（含 out/headless.js）
pnpm audit:shipped:strict      # 校验发布包内无已知漏洞依赖
pnpm --filter gateway-vscode run build   # 构建 .vsix 与浏览器 .zip
```

完整流程见[贡献指南](CONTRIBUTING.md)。

## 文档

- [DSH-first 架构说明](doc/architecture/DSH_FIRST_zh.md)：组件、连接流程、会话生命周期与宿主能力桥。
- [文档索引](doc/README_zh.md) · [Agent 规则与安全命令](AGENTS.md) · [待办与验证边界](doc/TODO.md)。
- [浏览器扩展说明](bridge-browser/README_zh.md) · [Gateway 引擎说明](gateway-vscode/README.md)

## 社区与安全

- [贡献指南](CONTRIBUTING.md) · [行为准则](CODE_OF_CONDUCT.md)
- 安全漏洞请通过 [Security Advisories](https://github.com/juice094/webcode/security/advisories/new) 私密报告，详见[安全策略](SECURITY.md)。

## 来源与许可证

本项目独立 fork 自 [three-water666/webcode](https://github.com/three-water666/webcode)。上游已停止更新；当前仓库已围绕多会话本地网关大幅重构，与原作者无隶属或官方授权关系。

本仓库采用 [MIT License](LICENSE)，原始版权归 three-water666 所有。感谢 [LINUX DO](https://linux.do/) 社区提供技术交流与开源分享的平台。
