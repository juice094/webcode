# DSH-first 架构说明

> 本文是当前 `webcode` 的架构与使用说明。任务目标已经从「VS Code 扩展 + 独立浏览器 profile」转为「**DSH 本地网关插件 + 浏览器扩展**」；旧 `getting-started/`、`guides/`、`reference/`、`plans/` 下的文档多数记录 VS Code 宿主阶段或上游历史，仅在未被本文/根 README 覆盖时作为追溯资料。

## 1. 组件

```text
浏览器标签 / 独立浏览器进程
  └─ bridge-browser（Edge/Chromium 扩展）
       ├─ action popup：发现网关、工作区/角色选择、连接、连接后设置
       ├─ content：初始化上下文、工具调用解析与结果回填
       └─ background：会话存储、/v1/* 请求、标签生命周期
            │
            ▼ 127.0.0.1:34567–34576（单 daemon 端口）
  gateway-vscode / src/gateway（共享本地 Gateway 引擎）
       ├─ /v1/ping /v1/status /v1/session/request /v1/session/close
       ├─ /v1/tools/*、/v1/host/*（DSH 宿主能力桥）
       └─ 会话表：每个标签独立 token；写锁、审批、工具路由
            │
            ▼
  packages / dsh-webcode-gateway（仓内独立 DSH bundle；亦兼容外部仓 dsh-local-gateway/webcode）
       ├─ 读取 DSH 工作区注册表与 agentPresets 生成连接选项
       ├─ 用 DSH userQuestions 弹配对确认
       └─ 调 DSH 原始工具执行 webcode 工具调用
```

- `bridge-browser/`：浏览器扩展源码与构建产物。
- `gateway-vscode/`：可被 DSH 与 VS Code 宿主共用的 Gateway 引擎、headless 入口及旧 VS Code 适配层。
- `packages/dsh-webcode-gateway/`：可直接通过 DSH「添加插件」粘贴本仓库根地址安装的独立宿主 bundle。
- `shared/`：跨包协议常量（端口范围、认证头、响应类型等）。浏览器扩展部署目录为 `%LOCALAPPDATA%/webcode/browser-extensions/bridge`（macOS/Linux 为对应用户数据目录）。

## 2. 连接流程

1. **启动网关**：DSH 插件在 `dsh web` 启动时拉起本地 Gateway；多个工作区共用一个 daemon 端口（默认从 `34567` 起尝试），`/v1/ping` 报告 `sessionCount`、`workspaces`、`agentPresets`。
2. **选项来源**：工作区列表来自 DSH `workspaceRegistry.list()`，按许可根过滤；角色列表来自 `agentPresets.list()`。`workspaceId` 必须用网关 licensed root 的原字符串计算（同一工作区在 config 与注册表中可能有 `C:/…` / `C:\\…` 拼写差异，不能各算一份 md5，否则 `session/request` 会判 `unknown-workspace`）。
3. **浏览器请求连接**：popup 调 `POST /v1/session/request`，提交 `requestOrigin`、所选 `workspaceId`、`agentPreset`。
4. **DSH 确认**：`askViaDshUi` 向所有 live root agents 并发发 `userQuestions.ask` 配对卡；用户在哪个会话当前可见就在哪里回答，首个答案生效并取消其它会话的同一问题（DSH 的问题卡只显示在激活 Session 的输入区）。
5. **会话绑定**：批准后 extension 以 launch code redeem 得到独立 token，写入当前标签的 `session_<tabId>`；网关会话含 `workspaceId`、`allowedWorkspaceIds`、`agentPreset`。
6. **初始化上下文**：浏览器读取 `/v1/host/context` 和所选工作区规则/技能；上下文包含 `# Session Role` 的角色名称/说明与选中工作区的 `AGENTS.md` 等规则，不包含其它工作区规则。角色是元数据层，当前 webcode 仍运行自己的控制流与工具栈，不装配 DSH preset 的完整人格。
7. **工具调用**：模型以 `{"mcp_action":"call","name":...,"arguments":{...}}` JSON 代码块请求工具；扩展提交 `/v1/tools/call` → Gateway → DSH 宿主桥 → 原生工具 → 结果回填网页模型。`read_file` 等映射到 DSH `read` 等工具时，必须借 live root Agent 的 preset scope（`tools.getAll(agent)` / `tools.execute({...,agent})`）；unscoped `ctx.tools` 根可能只有 PTC 的 `run_code`。

## 3. 多标签与多浏览器并发

- **共享端口，独立会话**：单 daemon 端口留给所有标签/浏览器进程；每个标签页独立保存 `session_<tabId>` 与 token。同一工作区/角色允许多会话并存，不把已有会话视为冲突。
- **关闭标签**：扩展 `tabs.onRemoved` 先调用认证接口 `POST /v1/session/close`（只吊销调用方 token、释放写锁、持久化会话表、emit `session/revoked`），再清理本地 storage。关闭一个标签不会影响其它标签；关闭最后一个会话后 `sessionActive=false`、`sessionCount=0`，但 daemon 端口保留供后续复用。本轮没有 per-tab 独立端口设计。
- **独立浏览器进程**：每个浏览器进程有自己的扩展 service worker 与 storage；多个 Edge 进程可以同时连接同一 daemon 端口（已真机验证 **2 个独立 Edge profile** 各一个会话，`/v1/status` 均 200）。
- **更新扩展文件后**：需要在该 profile 的 `edge://extensions` reload 一次扩展；仅 reload 一个 profile 不够。popup 页面可能已是新 bundle，而旧 service worker 仍按旧 `/v1/ping` 形状解析并退化成「agent-ops / 已占用」。旧 bundle 无法支持工作区/角色并发选项。

## 4. Popup UI

- 只读 popup 令牌层 `bridge-browser/src/popup/dsh_popup_tokens.ts` 映射 DSH `--dsw-*` 语义色、圆角与输入控件颜色到 `--wc-*`，支持浅/深色。
- 当前布局（2026-12-18 重构）：顶部紧凑状态（未连接为红点 + 红字，不再用大色块）；「连接到工作区」区一个有边框的网关卡片（标题、端口/工作区数/会话数摘要），工作区与角色为双列并排选择，角色说明最多两行，主按钮全宽「连接当前页面」；「VS Code 连接菜单」为弱化文字链接（旧宿主）；「找不到网关？查看启动方式」为折叠 `<details>`，展开才显示 DSH/旧 VS Code 启动提示。连接后仍保留手动初始化/自动发送/工具授权/悬浮日志/新会话预设/已授权规则。
- i18n 位于 `bridge-browser/src/popup/i18n.ts`；改文案只需更新中英文条目，不把 VS Code 描述当成主路径。

## 5. 开发、构建与验证

```bash
# 在仓库根目录执行
pnpm install
pnpm --filter @webcode/shared run build

# 浏览器扩展
pnpm --filter bridge-browser exec tsc --noEmit
pnpm --filter bridge-browser test
pnpm --filter bridge-browser run build   # dist/，含 popup bundle

# Gateway + 旧 VS Code 宿主
pnpm --filter gateway-vscode test
pnpm --filter gateway-vscode run build:headless   # 生成自包含 dist-headless/headless.js

# 仓内独立 DSH 宿主 bundle
node --test packages/dsh-webcode-gateway/test/*.test.mjs
node packages/dsh-webcode-gateway/test/equivalence-gate.mjs
```

本地真机验证要点：

- 真实 Edge action popup（CDP 在当前 profile 激活 tab 后 `chrome.action.openPopup()`）可以从连接页走完配对确认，不应只测脚本 mock。
- 两个标签同连后 `/v1/ping sessionCount=2`；关闭一个标签后变 1，另一标签 storage 与 status 保留。
- 跨浏览器真机可用 `edge.exe --load-extension=<...>/dist --user-data-dir=<profile> --remote-debugging-port=<port>` 启动独立 profile；每次更新 dist 后需在该 profile 重载扩展。
- 当前已确认边界：只读 `read_file` 真机通过；写工具、终端工具与其它角色的完整真机行为尚未验证。

## 6. 旧文档说明

- `doc/getting-started/`（浏览器模式、手动桥接、FAQ、构建指南）与 `doc/guides/`（MCP、Skills、站点）多数以 VS Code 宿主的 `webcodeGateway.*` 配置/VS Code 扩展市场为前提；其中关于工具权限、初始化、回填和站点机制仍有参考价值，但安装与宿主描述不应当作当前 DSH 主路径的操作指南。
- `doc/plans/` 与 `doc/reference/` 是 fork 前/早期开发阶段的历史计划、审计与参考，记录当时决策；当前事实以根 README、本文和 `.dsh/docs/state.md` 为准。
- 上游 fork 来源与许可证保留在根 README 和 `LICENSE`；与上游相同的 VS Code 扩展市场文案/徽章已从主说明移除。
