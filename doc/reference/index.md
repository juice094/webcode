# 参考索引

> This index is available in Chinese only.（本索引仅提供中文版本。）

> 当前主路径是 DSH 本地网关 + 浏览器扩展，架构与连接流程见 [DSH-first 架构说明](../architecture/DSH_FIRST_zh.md)。本目录工具/设计说明多数来自共享网关或旧 VS Code 宿主阶段，作为机制参考保留。

本目录收录工具清单、工具设计说明与长期有效的判定清单，供查阅而非顺序阅读。

上级索引 / Parent: [English](../README.md) · [简体中文](../README_zh.md)

## 文档列表

| 文档 | 说明 |
| --- | --- |
| [English](BUILTIN_TOOLS.md) · [中文](BUILTIN_TOOLS_zh.md) | Gateway 本地工具、bootstrap-only 工具与浏览器侧虚拟工具的完整清单。 |
| [read_file 设计说明](READ_FILE_GUIDE.md) | 读取模型、参数语义、输出保护与 metadata 行为（仅中文）。 |
| [搜索工具设计说明](SEARCH_TOOLS_GUIDE.md) | `search_files` 与 `search_code` 的 query、match、大小写、排除规则与 ripgrep / fallback 行为（仅中文）。 |
| [终端工具设计说明](RUN_IN_TERMINAL_GUIDE.md) | profile 发现、shell integration 输出采集、`stop` / `close` 语义与安全策略（仅中文）。 |
| [依赖审计豁免清单](DEPENDENCY_AUDIT_EXEMPTIONS.md) | 已知不修复的依赖漏洞、判定口径、理由与复查日期（仅中文）。 |
| [术语表](terminology.md) | 易混术语的标准写法、语域分工、改与不改边界与已裁决记录（仅中文）。 |

## 相关文档

- 依赖治理的分阶段计划与报告见[依赖治理链](../plans/dependency/index.md)。
