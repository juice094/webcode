# 计划与报告索引

> 本索引仅提供中文版本。

> 以下计划/报告为历史开发记录（含 fork 前/VS Code 宿主阶段），不是当前 DSH 主路径的使用指南或验收依据。当前架构见 [DSH-first 架构说明](../architecture/DSH_FIRST_zh.md)。

本目录收录仍在推进或需要长期查阅的开发计划与阶段性报告。计划文档中的“已完成”条目属于历史记录，不作为验收依据。

上级索引：[文档目录](../README_zh.md) · [English](../README.md)

## 文档列表

| 文档 | 说明 |
| --- | --- |
| [UI 美观与交互体验优化开发计划](UI_UX_DEVELOPMENT_PLAN.md) | UI 范围、实施阶段、基线与度量、回滚条件；与 UI 现代化计划冲突时以本文为准（仅中文）。 |
| [UI 现代化改造计划](UI_MODERNIZATION_PLAN.md) | Chrome 111 基线下的令牌层、原语层、性能预算与分面推广；含 R1–R13 完成记录与 Surface 接入矩阵（仅中文）。 |
| [工程审查整改计划](ENGINEERING_REVIEW_REMEDIATION_PLAN.md) | 工具调用超时中止、并发背压、搜索与读取热路径优化的分批落地计划与依赖矩阵（仅中文）。 |
| [read_file 附件路由设计](READ_FILE_ATTACHMENT_ROUTING_PLAN.md) | 让 `read_file` 按扩展名把 PDF/图片路由为附件投递，模型无感；含改动清单、单测与回滚点（仅中文，待审）。 |

## 子目录

- [依赖治理链](dependency/index.md)：依赖漏洞治理与加固计划、修复计划与阶段性报告三篇。
