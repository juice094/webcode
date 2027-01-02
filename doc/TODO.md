# 待办与验证边界（2027-01-02 收敛）

> 旧 `doc/plans/FOLLOW_UP_TODO.md` 已随历史文档迁出仓外。已完成项不再常驻清单；下面只保留仍需动作的事项。

## 1. 待宿主拍板：旧本地工具栈遗留项（前提已被原生 preset 桥改变）

2027-01-01 起 DSH 桥模式透传 preset 原生工具（`read`/`write`/`run_code` 等），不再暴露本地 `read_file`/`execute_command` 平行栈。以下 3 项源自旧工具栈，**不要按原描述直接施工**，请拍板「关闭」或「按原生工具改向」：

- **`read_file` 附件路由观察**：仅属本地 `read_file`/`attach_file` 路径（桥模式图片/文件由原生工具自身语义处理）。注：VS Code 本地栈已另有批量 `read_files` 工具（`tools/readFilesTool.ts`）。
- **`capabilities_revision` 事件驱动刷新**：原设计针对本地能力快照；桥模式工作区选项变更已支持 `systemUpdate` 热推送，MCP/技能中途变化是否还需 revision 提示待定。
- **`slow: true` 慢命令标注**：原针对本地 `execute_command` 批次；桥模式透传原生 `pwsh`/`run_code`，是否重述为原生命令标注待定。
- `decisions/` 中三条旧工具栈笔记（`D-20261102-41` / `-42` / `-43`）已于 2027-01-02 经宿主许可废止清理，改为 `status: closed` 留档。上文 #3/#6/#7 三项文档待办若要一并关闭或改向，同样需要宿主一句话确认。

## 2. 真机验证未覆盖项（2027-01-02 生产 E2E 之后）

已验证范围见 [DSH_FIRST_zh.md](architecture/DSH_FIRST_zh.md) §5。尚未覆盖：
- 人工审批弹窗路径：上次验证在 `approvalMode = ask-when-needed` 下执行常规 `read`/`write`/`run_code` 全部自动放行，未触发 `<dialog>` 审批卡点击（下次可调高风险命令如 shell 删除/敏感路径触发验证）。
- 模型自发 DSML/antml 输出：协议漂移 UI 通知已用页面 DOM 注入验收通过，未强造模型自发乱码（概率性，不值得强造）。
- 多环境/远端工作区与 `maxGateways=10` 截断边界：当前默认 10 对应端口窗 34567–34576，工作区超过 10 个时的提示策略待评估。
