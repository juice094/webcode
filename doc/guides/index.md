# 使用指南索引

> This index is available in Chinese only.（本索引仅提供中文版本。）

> 当前主路径是 DSH 本地网关 + 浏览器扩展（见 [DSH-first 架构说明](../architecture/DSH_FIRST_zh.md)）。本目录的 MCP / Skills / 站点指南以旧 VS Code 宿主 `webcodeGateway.*` 配置为主，机制参考可用，宿主配置入口请先核对当前插件/网关实现。

本目录收录面向使用者的配置与扩展指南，不涉及内部实现细节。

上级索引 / Parent: [English](../README.md) · [简体中文](../README_zh.md)

## 文档列表

| 文档 | 说明 |
| --- | --- |
| [English](MCP_GUIDE.md) · [中文](MCP_GUIDE_zh.md) | 通过 `webcodeGateway.servers` 配置第三方 MCP server；含 stdio / SSE / HTTP 三种写法与工具名前缀规则。 |
| [English](SKILLS_GUIDE.md) · [中文](SKILLS_GUIDE_zh.md) | 工作区 Skills 的扫描目录、自定义路径与内置 Skill 的只读虚拟路径。 |
| [English](PLATFORM_GUIDE.md) · [中文](PLATFORM_GUIDE_zh.md) | 新增内置 AI 站点或通过 `webcodeGateway.aiSites` 覆盖站点；含 selectors 字段说明与网络响应捕获配置。 |

## 相关文档

- 工具清单与参数语义见[内置工具说明](../reference/BUILTIN_TOOLS_zh.md)。
- 平台提示词的实现细节见[平台提示词指南](../architecture/PLATFORM_PROMPT_GUIDE.md)。
