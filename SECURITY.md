# Security Policy · 安全策略

[English](#english) · [中文](#中文)

## English

### Supported versions

Security fixes are provided for the latest published release (`1.9.x`) and the `main` branch. Older releases are not maintained; please upgrade to the [latest release](https://github.com/juice094/webcode/releases).

### Reporting a vulnerability

Please do **not** report security vulnerabilities through public GitHub Issues.

Use GitHub Private Vulnerability Reporting:
**https://github.com/juice094/webcode/security/advisories/new**

When reporting, please include:

- Affected component (`gateway-vscode`, `bridge-browser`, or `shared`) and version.
- A clear description of the impact and reproduction steps.
- Any proposed mitigation, if known.

We will acknowledge valid reports as soon as reasonably possible, investigate the issue, and coordinate a fix and disclosure through the GitHub Security Advisory.

### Scope highlights

Because webcode bridges web pages to a local tool gateway, the following are in scope:

- Bypassing gateway session tokens, pairing approvals, or browser origin checks.
- Executing commands or reading/writing files outside the configured workspace roots without approval.
- Leaking API tokens, bridge codes, or sensitive workspace data to web pages.
- Vulnerabilities in dependencies bundled into `dist/extension.js` or the browser extension package.

---

## 中文

### 支持范围

安全修复覆盖最新发布版本（`1.9.x`）与 `main` 分支。更早的版本不再维护，请升级到 [Releases](https://github.com/juice094/webcode/releases) 中的最新版本。

### 报告安全问题

安全漏洞请勿通过公开 Issue 发布可直接利用的细节，请使用 GitHub 私密漏洞报告入口：

**https://github.com/juice094/webcode/security/advisories/new**

报告时请注明：

- 受影响的组件（`gateway-vscode`、`bridge-browser` 或 `shared`）与版本。
- 漏洞影响说明与复现步骤。
- 已知的缓解建议（如有）。

维护者会尽快确认有效报告、展开调查，并通过 GitHub Security Advisory 协调修复与披露。

### 重点关注范围

由于 webcode 会把网页连接到本地工具网关，以下问题属于重点关注范围：

- 绕过网关会话 token、配对审批或浏览器来源校验。
- 未经审批在配置的工作区根目录之外执行命令或读写文件。
- 向网页泄露 API token、配对码或敏感工作区数据。
- 被打包进 `dist/extension.js` 或浏览器扩展产物的依赖漏洞（由 `pnpm audit:shipped:strict` 在 CI 中门禁检查）。
