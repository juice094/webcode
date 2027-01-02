# AGENTS.md — webcode 仓工作规则

语言：中文（[English](AGENTS_en.md)）

## 1. 定位与唯一真源（改代码前先认准层）

主路径是 **DSH 本地网关插件 + 浏览器扩展**；VS Code 扩展宿主仅作基础可用性保底。

| 关注点 | 唯一真源位置 |
| --- | --- |
| DSH 宿主桥（桥 Agent 挂载 preset、工具透传、配对卡、工作区/角色选项） | `C:/Users/22414/dev/dsh-ext/packages/dsh-local-gateway/webcode/`（包导出 `./webcode`，行 id `local-gateway-webcode`） |
| 共享 Gateway 引擎、headless 入口、网关审批/写锁/会话表、桥工具适配 | `gateway-vscode/src/gateway/`、`gateway-vscode/src/host/`、`gateway-vscode/src/gateway.ts` |
| DSH 桥工具包装（原生 schema 透传、预检/写锁接入、无本地回退） | `gateway-vscode/src/host/bridgeToolLocalTools.ts` + `bridgeToolSessionStore.ts` |
| VS Code 宿主本地工具（**仅 VS Code 本地模式**，非 DSH 桥执行栈） | `gateway-vscode/src/tools/index.ts`（`LOCAL_TOOLS` 15 个工具） |
| 浏览器扩展（popup、content 捕获/初始化、background 会话与 `/v1/*`） | `bridge-browser/src/` |
| 跨包协议常量（端口、鉴权头、BPV、schema） | `shared/src/`（契约闸见下） |

红线：
- **本仓根目录不再是可安装 DSH bundle**，仓内原 `packages/dsh-webcode-gateway` 已删；禁止在仓内重建宿主桥副本。安装 DSH 侧只走 `dsh-local-gateway` 包。
- 扩展部署目录：`%LOCALAPPDATA%/webcode/browser-extensions/bridge`（macOS/Linux 为对应用户数据目录）。更新部署后每个在用浏览器 profile 都要在 `edge://extensions` / `chrome://extensions` reload 一次扩展，否则旧 service worker 按旧协议运行。

## 2. `out/` 保护与安全命令（重要）

`dsh-local-gateway` 的 `local-gateway-webcode` 配置 `outDir = gateway-vscode/out`，**生产 daemon 直接运行 `out/headless.js`**。单测输出已隔离到 `out-test/`（自动迁移清理，绝不触碰 `out/`）。

需要 Node.js 22 + pnpm 10.25.0，仓库根执行：

```bash
pnpm install
pnpm --filter @webcode/shared run build

# 浏览器扩展
pnpm --filter bridge-browser exec tsc --noEmit
pnpm --filter bridge-browser test
pnpm --filter bridge-browser run build

# Gateway（测试自动含 eslint 并编译到 out-test/，安全）
pnpm --filter gateway-vscode test
# 仅刷新在役 out/（含 out/headless.js，非删除式 tsc 覆盖，不跑单测）：
pnpm --filter gateway-vscode run compile:runtime
# 独立自包含打包路径才需要：
pnpm --filter gateway-vscode run build:headless

# 契约指纹校验（改了 eventStream/eventWiring/pairingRoutes/capabilityHost 等契约文件后必跑）
# 在 dsh-ext 仓 packages/dsh-local-gateway 下：
npm test
```

**严禁**手动删除/清空 `gateway-vscode/out/` 或在脚本里写 `rmSync(out)`；删除一律走回收站或迁移隔离。

## 3. 编码硬规则

- **语义常量**：端口/超时/前缀/路径/上限/标记文案集中为命名常量（模块顶部或 `shared`），裸字面量视为坏味道（CSS 值/测试桩除外）。
- **身份闸**：模型可见字符串（提示词、工具描述、结果文本、回填文案、附件文件名）不得出现 `webcode` 或 `VS Code` 字样；单测 `gateway-vscode/src/unit-test/modelFacingIdentity.test.ts` 与 `bridge-browser/test/model_facing_identity.test.ts` 强制拦截。
- **桥行为**：工具参数不改写，`isError` 原样回填；桥超时/失败返回明确错误，**绝不回退本地重跑命令**（防重复执行）。
- **选项同源**：下拉工作区/角色直接对齐 DSH 注册表与官方 preset 选择器（`remoteExportList` + `chatEnabled`），不在插件里维护手写排除清单。

## 4. 提交信息规范

- Conventional Commit 标题（如 `fix(gateway): keep bridge sessions isolated`）；小改动单行即可。
- 多行为/多文件改动加正文：条目用 `- ` 开头，描述代码/行为变化，每行 ≤100 字符（commitlint 上限）。
- 不写运行命令、lint/测试结果或「我做了什么」式操作日志。

## 5. 真机与交互式 QA 门禁

- **不碰号池采集会话与登录态**：不触发登录/注册/验证码，不把测试消息发到池号已有采集会话；测试用**新聊天窗口**。走隔离池号时优先用号池 `/api/dsh-subagent-deepseek-web/open`（`cdpPort` 非空号只附着不自起），或用独立 `--user-data-dir` + `--remote-debugging-port` 启动测试浏览器。
- `test:e2e:minimal` 只是确定性回归，不能替代真实浏览器验收。
- 交互式 QA（`qa:start` 等）必须在隔离工作区与配置文件中运行，不得指向本仓工作树；未经用户明确同意不主动启动交互式 QA 会话。

## 6. 文档入口（保持少而准）

- 架构、选项同步、生命周期与排障：[doc/architecture/DSH_FIRST_zh.md](doc/architecture/DSH_FIRST_zh.md)
- 文档索引与待拍板项：[doc/README_zh.md](doc/README_zh.md) · [doc/TODO.md](doc/TODO.md)
- 历史 VS Code 宿主手册与旧计划已迁出仓外（git 历史可追溯），不在仓内检索，避免误导桥开发。
