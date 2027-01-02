# DSH-first 架构说明

> 当前 `webcode` 唯一权威架构说明。主路径 = **DSH 本地网关插件（宿主桥在 `dsh-ext`）+ 浏览器扩展**；VS Code 宿主仅作基础可用性保底。仓内文档只描述当前实现（历史手册已迁出仓外）。

## 1. 组件与源码地图

```text
浏览器标签（一个或多个 Edge/Chrome 进程）
  └─ bridge-browser 扩展
       ├─ popup：发现网关、选工作区/角色、连接、连接后设置（授权模式/手动初始化）
       ├─ content（ISOLATED + MAIN world）：初始化附件生成、JSON/代码块解析、审批弹窗、结果回填
       └─ background：chrome.storage.local 会话表、/v1/* 请求、tabs.onRemoved 释放
            │  127.0.0.1:34567–34576（单共享 daemon 端口，按标签独立 token）
            ▼
  gateway-vscode/src/gateway（共享 Gateway 引擎）
       ├─ 路由：/v1/ping /v1/status /v1/session/request /v1/session/close /v1/tools/* /v1/internal/session-state
       └─ 桥工具适配：src/host/bridgeToolLocalTools.ts + bridgeToolSessionStore.ts（按会话缓存原生 schema 包装）
            │  loopback 控制面（挂统一 8097 或独立回环口，随机 token 鉴权）
            ▼
  dsh-ext 仓 packages/dsh-local-gateway/webcode（DSH 宿主桥唯一真源，导出 ./webcode）
       ├─ bridgeRuntime.js：按 sessionKey 建/复用桥 Agent 并挂载 DSH preset，原生透传 tools.execute
       ├─ sessionOptions.js：工作区/角色选项生成（对齐 DSH 官方选择器）
       └─ index.js / pairingBridge.js：拉起/收养 34567 daemon、userQuestions 配对卡、事件入库
```

- 本仓 `gateway-vscode/out/headless.js` 是 DSH `local-gateway-webcode` 直接运行的网关入口（`outDir` 指向 `gateway-vscode/out`）。
- **仓内没有也不允许重建 `packages/dsh-webcode-gateway`**；仓根 `package.json` 也不再声明 DSH bundle。

## 2. 选项、连接与初始化流程

1. **启动网关**：DSH `local-gateway-webcode`（`autoStart: true`, `mode: daemon`）拉起或收养 34567 daemon，注入 `WEBCODE_SESSION_OPTIONS` 与控制 token。`/v1/ping` 含 `bridgeProtocolVersion`、`sessionCount`、`workspaces`、`agentPresets`。
2. **选项来源（2027-01-02 与 DSH 官方选择器对齐）**：
   - 工作区下拉 = `workspaceRegistry.list()` 中落在许可根内的条目（标题/顺序同注册表）。`workspaceId` 用网关许可根**原字符串**算 md5（禁混用 `C:/…` 与 `C:\…` 拼写，否则 `session/request` 报 `unknown-workspace`）。config `workspaceRoots` 仅作许可边界和 `mountDefault: primary` 主根锚点，config-only 根不进下拉。
   - 角色下拉 = `agentPresets.remoteExportList()`（`offered()`/`legacyEnabled` 过滤）+ 官方 `visibleModes` 规则（内置 `chat` 非默认且 `settings.describe()` 中 `ui-agent-preset.chatEnabled !== true` 时隐藏）。不写死排除任何 preset id。
   - 热更新：`domain/changed`（域 `workspace`）和 `settings/document-updated` 触发重算并经认证 `POST /v1/internal/session-state` 推送（不重启 daemon）；另有 30s `unref` 轻量 preset 指纹兜底覆盖动态装卸。已建会话的挂载根不变，新会话用新选项。
3. **配对绑定**：popup `POST /v1/session/request`（带 `workspaceId`、`agentPreset`）→ 网关调 DSH 侧 `/v1/pairing/confirm` → `askViaDshUi` 向所有 live root agent 并发发 `userQuestions.ask`（卡片只渲染在当前激活 Session 输入区；首个回答生效，其余取消；超时 120s 拒绝）→ 批准后用 launch code 换 token，存 `chrome.storage.local` 的 `session_<tabId>`。`workspaceId` 校验失败返回 409 `unknown-workspace` / `unknown-agent-preset`。
4. **初始化上下文（3 个只读请求并发拉取，输出 section 顺序固定）**：`init_context.ts` 生成单个 Markdown（超长则作为 `init-context-*.md` 附件发送，正文附固定引导文案）：
   - `control-flow-contract`：JSON 代码块调用契约（覆盖模型原生 tool-call 语法表述）+ 平台提示词；
   - `capability-snapshot`（`get_capability_snapshot`）：挂载根 + 紧凑原生工具签名快照 + 工作区目录；
   - `project-rules`（`get_project_rules` → 宿主 `/v1/host/context`）：DSH preset `systemPrompt.assemble` 段落（`roleMarkdown`）+ `loadBaselineInstructions` AGENTS 基线链（`rulesMarkdown`，两者不重复）；
   - `project-context`（`get_project_context`）：工作区目录骨架与 git 摘要。
   - 技能经原生 `skill` 工具按名加载（上下文只给技能目录，不暴露绝对技能路径）。

## 3. 工具调用与并发/生命周期

- **原生透传、无本地回退**：模型输出 `{"mcp_action":"call","name":...,"arguments":{...}}` 的 `json` 代码块（或支持的代码块捕获）→ 扩展 `tool_executor` 预检/审批 → `background/gateway.ts` 带 `X-Webcode-Token` 头调 `/v1/tools/call` → 网关审批预检、按根 FIFO 写锁与并发闸 → 按会话查 `bridgeToolLocalTools` 包装器 → `/v1/host/execute` → `tools.execute({ agent: bridgeAgent })`。
- 桥 Agent 由 `agents.create` + `agentPresets.mount(agentCtx, presetId)` 创建（`meta.origin: 'subagent'`），沙箱基线 `workspace-write` 并为多挂载根 `registerWritableRoot`。参数不改写，`isError` 原样回填；桥超时/失败返回错误，**绝不本地重跑**。宿主桥单次超时 150s（覆盖 `run_code` 120s），桥模式关闭二次 `smart` 截断。
- **边界与错误记录**：宿主桥 `bridgeRuntime` 校验路径参数必须落在挂载根内（越界返回 `Security Error: path must stay inside the mounted workspace roots`）；事件库 `tool/result` 用 `status: "success" | "error"` 记录结果状态。
- **并发与释放**：所有标签/浏览器共享同一 daemon 端口，各自独立 token 与 cwd/挂载根。关闭标签先调认证 `POST /v1/session/close`（只吊销本标签 token、释放写锁、持久化、发 `session/revoked`）再清本地 storage；最后一个会话关闭后 `sessionCount=0`，端口保留复用。页面刷新（tabId 不变）会话自动续接。
- **协议漂移保护（P0-1）**：当轮生成结束且无有效 JSON 工具调用时，若消息文本含 DSML（`<｜｜DSML｜｜>`）或 `antml:` 标记，`native_syntax_notice.ts` 发一次 `webcode-tab-*` 系统通知提示改用 JSON 代码块（同一消息元素同一标记用 WeakMap 去重，不刷屏）。

## 4. 开发与验证命令

需要 Node 22 + pnpm 10.25.0，仓库根执行。**测试输出隔离在 `out-test/`，绝不删在役 `out/`**：

```bash
pnpm install && pnpm --filter @webcode/shared run build

# 浏览器扩展（产物在 bridge-browser/dist/）
pnpm --filter bridge-browser exec tsc --noEmit
pnpm --filter bridge-browser test
pnpm --filter bridge-browser run build

# Gateway（test = eslint + mocha 跑 out-test/）
pnpm --filter gateway-vscode test
pnpm --filter gateway-vscode run compile:runtime  # 只刷新在役 out/（含 out/headless.js），不删除旧目录
pnpm --filter gateway-vscode run build:headless   # 仅独立打包 dist-headless/headless.js 时需要

# DSH 宿主桥单测与契约/等价闸（在 dsh-ext/packages/dsh-local-gateway 下，改了契约 sha 文件后必跑）
npm test
```

- 扩展构建后部署到 `%LOCALAPPDATA%/webcode/browser-extensions/bridge`（由 DSH 宿主桥部署/同步；手动开发可 `--load-extension=<...>/bridge-browser/dist` 启动独立测试 profile）。**改扩展后每个 profile 都必须在 `edge://extensions` reload**。
- 市场版 `gateway-vscode/README.md` 由 `node gateway-vscode/scripts/generate-marketplace-readme.mjs` 从根双 README 生成，勿手改生成物。

## 5. 已验证边界（2027-01-02）与排障速查

生产 `dsh web`（DSH `0.4.1-alpha.2`）+ 隔离池号浏览器（`acc-mvvvj9fo-24n8` 经 `/open` 拉起，新聊天窗口）+ 部署扩展 `buildHash 9ffb35f3…` 已真机验证：

- 真实 action popup 选工作区/角色连接并批准配对（`pairing/requested` → `approved:true` → `session/activated`）；手动初始化附件送达模型生效；原生 `read`/`write`/`run_code` 自动执行并回填、模型给出正确结果；越界读返回 `Security Error` 且事件记 `status:"error"`。
- 双标签跨工作区/跨 preset 并发 `sessionCount=2` 且相对路径各命中各自挂载根；关标签 2→1（旧 token 403 吊销、另一标签不受影响）→ 0；页面刷新会话保持；DSML 页面注入触发系统通知。选项对齐修复后 `/v1/ping` 工作区=注册表 6 项、角色=`ptc, gray`。
- 未覆盖边界与待拍板旧项统一见 [../TODO.md](../TODO.md)。

**常见排障**：
- **popup 显示「已占用 / 工作区不对」或缺下拉**：该 profile 的 service worker 还在跑旧 bundle——到 `edge://extensions` 对此 profile 点 reload（只刷新 popup 页面不够）。
- **模型只回一段 `<｜｜DSML｜｜>` 或 `antml:invoke` 文本**：模型输出了平台原生语法而非 JSON 代码块，webcode 不执行（会有系统通知提示）；让它改用 JSON 代码块重发，避免用「强制指定某工具」反复诱发漂移。
- **没弹配对卡 / 配对超时**：确认 DSH 当前至少有一个活跃 root agent 会话、且你查看的是激活 Session 输入区（配对卡在输入区而非侧栏收件箱）；120s 未答自动拒绝。
