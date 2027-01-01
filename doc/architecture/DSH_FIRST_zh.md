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
  dsh-ext 仓 packages/dsh-local-gateway/webcode（DSH 宿主桥唯一真源，子路径 ./webcode）
       ├─ 读取 DSH 工作区注册表与 agentPresets 生成连接选项
       ├─ 用 DSH userQuestions 弹配对确认
       └─ 调 DSH 原始工具执行 webcode 工具调用
```

- `bridge-browser/`：浏览器扩展源码与构建产物。
- `gateway-vscode/`：可被 DSH 与 VS Code 宿主共用的 Gateway 引擎、headless 入口及旧 VS Code 适配层。
- DSH 宿主桥 bundle（不在本仓重复存放）：唯一真源为 `dsh-ext` 仓 `packages/dsh-local-gateway`（子路径 `./webcode`），本仓只提供共享网关引擎、headless 入口与浏览器扩展。
- `shared/`：跨包协议常量（端口范围、认证头、响应类型等）。浏览器扩展部署目录为 `%LOCALAPPDATA%/webcode/browser-extensions/bridge`（macOS/Linux 为对应用户数据目录）。

## 2. 连接流程

1. **启动网关**：DSH 插件在 `dsh web` 启动时拉起本地 Gateway；多个工作区共用一个 daemon 端口（默认从 `34567` 起尝试），`/v1/ping` 报告 `sessionCount`、`workspaces`、`agentPresets`。
2. **选项来源**：工作区列表来自 DSH `workspaceRegistry.list()`，按许可根过滤；角色列表来自 `agentPresets.list()`。`workspaceId` 必须用网关 licensed root 的原字符串计算（同一工作区在 config 与注册表中可能有 `C:/…` / `C:\\…` 拼写差异，不能各算一份 md5，否则 `session/request` 会判 `unknown-workspace`）。
3. **浏览器请求连接**：popup 调 `POST /v1/session/request`，提交 `requestOrigin`、所选 `workspaceId`、`agentPreset`。
4. **DSH 确认**：`askViaDshUi` 向所有 live root agents 并发发 `userQuestions.ask` 配对卡；用户在哪个会话当前可见就在哪里回答，首个答案生效并取消其它会话的同一问题（DSH 的问题卡只显示在激活 Session 的输入区）。
5. **会话绑定**：批准后 extension 以 launch code redeem 得到独立 token，写入当前标签的 `session_<tabId>`；网关会话含 `workspaceId`、`allowedWorkspaceIds`、`agentPreset`。
6. **初始化上下文（复用 DSH 单一来源）**：浏览器通过 bootstrap 工具拉取宿主桥 `/v1/host/context` 与 `/v1/host/tools`。宿主桥按 `sessionKey` 创建并复用专属桥 Agent（`agents.create` + `agentPresets.mount(agentCtx, presetId)`，`meta.origin: 'subagent'`，沙箱基线 `workspace-write` 并为多挂载根登记 `registerWritableRoot`）。初始化上下文 = DSH preset 的 `systemPrompt.assemble` 段落 + 官方 `dsh-agent-instructions` 的 `loadBaselineInstructions`（含用户全局与父级 AGENTS 链）+ 同一份 DSH 技能目录（按 `skill` 工具名加载，不暴露绝对技能路径）。角色不再只是文案标签，而是真实挂载 DSH preset。
7. **工具调用（原生透传、无本地回退双栈）**：快照的 Available Tools 即该 preset 桥 Agent 的 `tools.getAll(agent)`（含原生 `run_code`、`skill` 等；桥模式下不再并列暴露本地 `read_file`/`execute_command` 等平行工具）。模型以 `{"mcp_action":"call","name":...,"arguments":{...}}` JSON 代码块调用；扩展提交 `/v1/tools/call` → Gateway 按会话查宿主工具包装器 → 网关原有审批预检/写锁 → `/v1/host/execute` → `tools.execute({ calls, agent: bridgeAgent })`（参数不改写，结果 `isError` 原样回填）。桥 HTTP 超时/失败返回明确错误，**绝不回退本地重跑命令**；宿主桥单次超时 150s（覆盖原生 `run_code` 默认 120s），桥模式关闭二次 `smart` 结果截断（由 DSH 原生工具自身的输出上限与 footer 负责）。宿主插件源码唯一真源在 `dsh-ext` 仓 `packages/dsh-local-gateway/webcode/`（仓内原 `packages/dsh-webcode-gateway` 副本已清除）。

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

# Gateway + 旧 VS Code 宿主（compile-tests / test 会把 src 编译到 out/，含 dsh-local-gateway 在役 outDir 使用的 out/headless.js）
pnpm --filter gateway-vscode test
pnpm --filter gateway-vscode exec tsc -p . --outDir out   # 仅刷新 out/（含 out/headless.js），不跑单测
pnpm --filter gateway-vscode run build:headless           # 仅独立打包路径需要：生成自包含 dist-headless/headless.js

# DSH 宿主桥 bundle 单测（在 dsh-ext 仓 packages/dsh-local-gateway 下运行）
node --test test/*.test.mjs && node test/equivalence-gate.mjs && node test/protocol-gate.mjs
```

本地真机验证要点：

- 真实 Edge action popup（CDP 在当前 profile 激活 tab 后 `chrome.action.openPopup()`）可以从连接页走完配对确认，不应只测脚本 mock。
- 两个标签同连后 `/v1/ping sessionCount=2`；关闭一个标签后变 1，另一标签 storage 与 status 保留。
- 跨浏览器真机可用 `edge.exe --load-extension=<...>/dist --user-data-dir=<profile> --remote-debugging-port=<port>` 启动独立 profile；每次更新 dist 后需在该 profile 重载扩展。
- 已验证边界（2027-01-01 DSH 原生复用改造）：单测与契约/等价闸全过；真实 DSH 隔离实例烟测已跑通 preset 挂载、原生 `read`（相对路径）、`skill` 按名加载、原生 `run_code` 与挂载根越界拒绝。**尚未验证**：重启生产 `dsh web` 后的真实浏览器 popup 配对、写工具与多标签并发回填——须在重启窗口按上述要点做端到端确认（未重启前新网关与内存中旧宿主桥协议不兼容，勿配对）。

## 6. 旧文档说明

- `doc/getting-started/`（浏览器模式、手动桥接、FAQ、构建指南）与 `doc/guides/`（MCP、Skills、站点）多数以 VS Code 宿主的 `webcodeGateway.*` 配置/VS Code 扩展市场为前提；其中关于工具权限、初始化、回填和站点机制仍有参考价值，但安装与宿主描述不应当作当前 DSH 主路径的操作指南。
- `doc/plans/` 与 `doc/reference/` 是 fork 前/早期开发阶段的历史计划、审计与参考，记录当时决策；当前事实以根 README、本文和 `.dsh/docs/state.md` 为准。
- 上游 fork 来源与许可证保留在根 README 和 `LICENSE`；与上游相同的 VS Code 扩展市场文案/徽章已从主说明移除。
