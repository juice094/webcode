# 快速上手索引

> This index is available in Chinese only.（本索引仅提供中文版本。）

> 当前主路径是 DSH 本地网关 + 浏览器扩展，请先看 [DSH-first 架构说明](../architecture/DSH_FIRST_zh.md) 与 [根 README](../../README_zh.md)。本目录的浏览器模式/手动桥接/FAQ/构建指南主要记录旧 VS Code 宿主阶段，安装入口以当前根 README 为准。

本目录收录从安装到首次成功对话所需的文档，以及从源码构建的入口。

上级索引 / Parent: [English](../README.md) · [简体中文](../README_zh.md)

## 文档列表

| 文档 | 说明 |
| --- | --- |
| [English](BROWSER_MODE_GUIDE.md) · [中文](BROWSER_MODE_GUIDE_zh.md) | 浏览器选择、保活模式和独立 profile；含七种 `webcodeGateway.browser` 配置值。 |
| [English](MANUAL_BRIDGE_GUIDE.md) · [中文](MANUAL_BRIDGE_GUIDE_zh.md) | 通过 `chrome://extensions` 加载已解压扩展的来源、解压目标与同步约定。 |
| [English](FAQ_GUIDE.md) · [中文](FAQ_GUIDE_zh.md) | 首次启动、触发词、工具结果回填、超时配置与审批记录位置。 |
| [English](BUILD_GUIDE.md) · [中文](BUILD_GUIDE_zh.md) | 环境要求、源码构建、版本号与构建指纹、打包产物说明。 |

## 阅读顺序建议

1. 先按[根目录 README](../../README_zh.md)的快速开始完成安装与首次连接。
2. 连接失败或页面无响应时查[常见问题](FAQ_GUIDE_zh.md)。
3. 需要更换浏览器或调整保活行为时看[浏览器模式指南](BROWSER_MODE_GUIDE_zh.md)。
4. 只在需要自行打包或本地安装时阅读[构建指南](BUILD_GUIDE_zh.md)。
