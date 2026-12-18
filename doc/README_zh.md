# 文档目录

语言：中文 | [English](README.md)

> 当前主路径是 **DSH 本地网关 + 浏览器扩展**。先读 [DSH-first 架构说明](architecture/DSH_FIRST_zh.md)；下方标为「旧 VS Code 宿主阶段」的文档保留用于追溯/兼容参考，部分安装与配置描述已经不适用于 DSH 主路径。

## 当前 DSH 主路径

- [DSH-first 架构说明](architecture/DSH_FIRST_zh.md)：组件、连接流程、工作区/角色、多标签与多浏览器会话、关闭吊销、宿主能力桥、popup UI、构建验证。
- [根目录项目说明](../README_zh.md)：快速开始、项目结构、开发命令。
- [浏览器扩展说明](../bridge-browser/README_zh.md)：popup、会话生命周期、更新与排查。
- [Gateway 引擎说明](../gateway-vscode/README.md)：共享 Gateway 引擎与旧 VS Code 适配。

## 旧 VS Code 宿主阶段资料（历史 / 兼容参考）

以下文档来自 fork 前或 VS Code 宿主阶段。工具审批、初始化、结果回填、站点扩展等机制仍有参考价值；涉及 VS Code Marketplace、`webcodeGateway.*` 设置、独立浏览器保活的安装步骤请以根 README / DSH-first 架构说明为准。

- [快速上手索引](getting-started/index.md)：浏览器模式、手动桥接、FAQ、构建指南。
- [使用指南索引](guides/index.md)：MCP、Skills、站点支持。
- [参考索引](reference/index.md)：内置工具清单、`read_file` / 搜索 / 终端设计、依赖审计、术语。
- [架构索引](architecture/index.md)：平台提示词指南与当前架构说明。
- [计划与报告索引](plans/index.md)：开发计划、依赖治理与阶段性报告（历史记录，结论不作为当前验收依据）。

## 归档与工作流

- [归档文档](_archive/README.md)：已作废但保留背景价值的资料与替代关系。
- [UI/UX 开发 Agent Skill](../.codex/skills/ui-ux-development/SKILL.md)：后续 UI 改动的工作流。

## 相关入口

- [Evals README](../evals/README_zh.md)：评测与交互式 QA。
- [English docs index](README.md)。
