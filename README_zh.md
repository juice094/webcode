<div align="center">
  <img src="doc/assets/webcode-logo-v2.png" width="150" alt="webcode logo" style="border-radius: 20px;">

# webcode

**DSH 原生的网页 AI 本地工作区桥。**

浏览器扩展把网页里的 AI 接到运行在 DSH 宿主上的本地网关，直接使用所选工作区与角色的规则、技能与工具。

[English](./README.md) · [文档](doc/README_zh.md) · [DSH-first 架构说明](doc/architecture/DSH_FIRST_zh.md)

<a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-16a34a"></a>
</div>

---

## 现在的 webcode

`webcode` 已经不是上游的「VS Code 扩展 + 独立浏览器 profile」形态。当前主路径是 **DSH（DeepSeek Harness）本地网关插件 + 浏览器扩展**，并保留旧 VS Code 宿主适配作为兼容层。

- **工作区与角色**：连接时直接列出 DSH 的工作区注册表与 `agentPresets`，每个浏览器标签独立选择工作区、角色并建立会话。
- **单 daemon、多会话**：多个标签、多个浏览器进程可同时连接同一本地网关（端口 34567 起，按可用端口递进），按标签持有独立 token，不互斥。
- **关闭即释放**：关闭标签会调用认证的 `POST /v1/session/close`，立即吊销该标签的 token、释放写锁并持久化；共享端口保留供其它会话和后续连接复用。
- **规则与工具同源**：初始化上下文按所选工作区读取规则/技能并附带角色说明；只读/写/搜索/终端等工具经 DSH 宿主能力桥转到当前 Agent 作用域的原生工具。
- **DSH 风格 popup**：复用 DSH 语义色、圆角与输入控件令牌；连接区紧凑呈现，安装/启动帮助折叠收纳。

## 快速开始（DSH 主路径）

1. 在 DSH 宿主启用 `dsh-local-gateway` 的 webcode 组件（源码位于相邻仓库 `dsh-ext/packages/dsh-local-gateway`）。启动 `dsh web` 时由插件自动拉起本地网关。
2. 打开受支持的 AI 站点（如 DeepSeek）并打开新对话，点击工具栏中的 webcode bridge 扩展图标。
3. 在 popup 中选择**工作区**与**角色**，点击「连接当前页面」；在 DSH 弹出的配对确认卡中批准。
4. 确认连接成功后即可在网页对话里使用本地工作区和工具。

> 首次使用或扩展尚未安装时，按 DSH 插件安装流程加载浏览器扩展。更新扩展文件后，正在运行的每个浏览器 profile 都需要 reload 扩展。

## 项目结构

- `bridge-browser/`：浏览器扩展（页面桥接、工具执行回填、popup、会话管理）。
- `gateway-vscode/`：Gateway 引擎（配对、会话注册、MCP、本地工具、宿主能力适配）与旧 VS Code 宿主适配层。
- `shared/`：跨包协议常量、类型与共享配置。
- `evals/`：端到端场景、Agent 评测和 QA。
- `doc/`：当前 DSH 架构说明与历史 VS Code 宿主文档。

DSH 宿主插件本体不在本仓库，位于 `C:\Users\22414\dev\dsh-ext\packages\dsh-local-gateway`（与本仓库通过本地 link 联调）。

## 开发与验证

需要 Node.js 22 与 pnpm 10.25.0。在仓库根目录按需运行，或进入对应包：

```bash
# 浏览器扩展
cd bridge-browser
pnpm exec tsc --noEmit
pnpm test
pnpm run build

# Gateway + 旧 VS Code 宿主
cd ../gateway-vscode
pnpm test

# DSH 宿主插件（相邻仓库）
cd ../../dsh-ext/packages/dsh-local-gateway
npm test
```

扩展构建产物在 `bridge-browser/dist/`；DSH 宿主使用 `%LOCALAPPDATA%/webcode/browser-extensions/bridge`（由安装脚本部署）。DSH 插件、后端与扩展需要同步更新，协议版本由共享包常量约束。

## 文档

- [DSH-first 架构说明](doc/architecture/DSH_FIRST_zh.md)：当前组件、连接流程、会话生命周期、工具桥与部署/排障要点。
- [文档目录](doc/README_zh.md)：当前文档与历史 VS Code 宿主文档分开索引。
- [浏览器扩展说明](bridge-browser/README_zh.md) · [Gateway 引擎说明](gateway-vscode/README.md)

## 来源与说明

本项目独立 fork 自 [three-water666/webcode](https://github.com/three-water666/webcode)。上游已停止更新，且存在功能缺陷；当前仓库已围绕 DSH 本地网关进行了大幅扩展与重构，与上游提供的内容、宿主形态和交互方式已有明显差异。本项目与原作者无直接联系或官方授权，感谢原作者的开源基础，并严格遵循原开源协议。

## 许可证

本仓库采用 [MIT License](LICENSE)，原始版权归 three-water666 所有。感谢 [LINUX DO](https://linux.do/) 社区提供技术交流与开源分享的平台。
