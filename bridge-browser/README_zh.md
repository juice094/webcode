# webcode bridge（浏览器扩展）

语言：中文 | [English](README.md)

`webcode` 的网页桥接扩展。当前主路径是连接 **DSH 本地网关**：同一网关端口可承载多个标签页和多个浏览器进程，每个标签页独立选择工作区、角色并持有自己的会话 token。

## 使用方式

1. DSH 侧安装/启用宿主桥 bundle：唯一真源在 `dsh-ext` 仓 `packages/dsh-local-gateway`（子路径 `./webcode`，组件行 `local-gateway-webcode`）。本仓根目录**不是**可安装的 DSH 插件包，勿把 `juice094/webcode` 地址直接当插件装入 DSH。启动 `dsh web` 后插件拉起本地网关并把扩展部署到 `%LOCALAPPDATA%\webcode\browser-extensions\bridge`，在扩展管理页开启「开发人员模式」→「加载解压缩的扩展」选择该目录（详见[根目录 README](../README_zh.md)）。
2. 打开 DeepSeek 等受支持站点，点击工具栏中的 webcode bridge 图标。
3. 在 popup 里选择工作区与角色，点击「连接当前页面」，在 DSH 弹出的配对确认卡中选择「允许」并提交。
4. 网页 AI 可通过本地网关使用所选工作区的规则、Skills 与工具。初始化上下文、工具调用和结果回填都由扩展处理。

如果尚未找到本地网关，展开 popup 底部的「找不到网关？查看启动方式」。VS Code 宿主保底路径通过 Releases 的 `webcode-gateway-vscode-<版本>.vsix` 本地安装，popup 底部走「VS Code 连接菜单」。

## 连接与生命周期

- **发现网关**：探测 `127.0.0.1:34567–34576` 的 `/v1/ping`，读取工作区、角色和在线会话数。
- **独立会话**：每个标签页在 `chrome.storage.local` 保存 `session_<tabId>`；同一端口上的多个标签页 / 浏览器进程可并发连接，互不占用。
- **关闭释放**：关闭标签页时调用认证的 `POST /v1/session/close`，吊销该标签的 token、释放写锁并持久化；daemon 端口保留给其它会话和后续连接复用。
- **页面安全状态**：`active` 可调用工具；`suspended`（当前页面 URL 不在已连接站点）暂停本地工具，回到目标站点自动恢复；`missing` / `invalid` 需要在 popup 重新连接。
- **更新扩展后**：每个正在运行的浏览器 profile（包括独立启动的并发浏览器）都需要在 `edge://extensions` reload 一次扩展，避免 service worker 继续运行旧 bundle。

## 开发

```bash
pnpm exec tsc --noEmit
pnpm test
pnpm run build
```

源码在 `src/`，构建产物在 `dist/`。DSH 宿主的安装目录为 `%LOCALAPPDATA%/webcode/browser-extensions/bridge`，由安装脚本部署；开发者也可以用 `--load-extension=<...>/bridge-browser/dist` 启动测试 profile。

## 相关文档

- [DSH-first 架构说明](../doc/architecture/DSH_FIRST_zh.md)
- [项目说明](../README_zh.md)
- [文档目录](../doc/README_zh.md)

## 许可证

MIT License
