# webcode gateway（共享引擎 + 旧 VS Code 宿主适配）

这个目录虽然保留 `gateway-vscode` 名称，但已经是 **DSH 与 VS Code 共用的本地 Gateway 引擎**，不再只是 VS Code Marketplace 的打包占位目录。

当前主路径：

- DSH 的 `dsh-local-gateway` 插件复用这里的 Gateway 引擎（`src/gateway/`、`src/host/`、`src/tools/`、`src/extension/` 等）；
- 浏览器扩展 `bridge-browser` 通过 `/v1/ping`、`/v1/session/request`、`/v1/tools/call`、`/v1/host/*` 等接口与它通信；
- 一个 daemon 端口可承载多个标签页 / 浏览器进程会话，按 token 隔离；
- 旧 VS Code 宿主代码（extension 入口、Marketplace 元数据）继续保留作为兼容层，但不是当前迭代中心。

## 当前引擎要点

- **会话**：`src/gateway/bridgeSession.ts` 持有独立 token 的会话表；`sessionMaintenance.ts` 负责持久化、超时清理、显式 `closeSession(token)`（供 `POST /v1/session/close` 使用）。
- **工作区/角色选项**：`src/gateway/sessionOptions.ts` 与 `src/gateway/initRoutes.ts` 提供 DSH 注册表选项、`/v1/ping` 的 `workspaces` / `agentPresets` 字段。
- **配对**：`pairingRoutes.ts`、`pairingRequest.ts`、`pairingWorkspace.ts` 负责请求校验、宿主确认与角色/工作区绑定。
- **宿主能力桥**：`src/host/capabilityHost.ts`、`src/host/dshHost.ts` 把所选工作区的规则/技能与 DSH 原生工具接给网页会话。
- **DSH 运行时插件**位于相邻仓库 `dsh-ext/packages/dsh-local-gateway`，与这里通过本地 link 联调；两份代码需要同步构建。

## 开发与测试

```bash
# 本目录：Gateway 引擎 + 旧 VS Code 宿主
pnpm test          # compile-tests + eslint + mocha，含 session close / 配对等单测

# 浏览器扩展
cd ../bridge-browser
pnpm exec tsc --noEmit
pnpm test
pnpm run build

# DSH 宿主插件（相邻仓库）
cd ../../dsh-ext/packages/dsh-local-gateway
npm test
```

DSH 路径的当前架构、连接流程、会话生命周期与排障见 [DSH-first 架构说明](../doc/architecture/DSH_FIRST_zh.md)。语法或历史说明请参考 [README 中文](../README_zh.md) / [English](../README.md) 与 [文档索引](../doc/README_zh.md)。
