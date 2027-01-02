# webcode bridge (Browser Extension)

Language: English | [中文](README_zh.md)

The web bridge extension for `webcode`. Its primary path is the **DSH local gateway**: one gateway port can serve multiple tabs and multiple browser processes. Every tab chooses its own workspace and role and holds its own session token.

## Usage

1. Install or enable the DSH host bridge bundle from its single source: the `dsh-local-gateway` package (`./webcode` subpath, row id `local-gateway-webcode`) in the `dsh-ext` repository. This repo root is **not** an installable DSH plugin — do not add `juice094/webcode` as a DSH plugin. Starting `dsh web` brings up the local gateway and stages the extension at `%LOCALAPPDATA%\webcode\browser-extensions\bridge`; load that folder via **Developer mode → Load unpacked** (see the [root README](../README.md)).
2. Open a supported site such as DeepSeek, then click the webcode bridge icon in the browser toolbar.
3. In the popup choose a workspace and role, click **Connect this tab**, and approve the pairing card in DSH.
4. The web AI can then use the selected workspace's rules, Skills, and tools through the local gateway. The extension handles initialization context, tool calls, and result delivery.

If no local gateway is found, expand **Can't find a gateway?** at the bottom of the popup. For the VS Code fallback host, install the `.vsix` from GitHub Releases and use the **VS Code connection menu** link in the popup.

## Connection and lifecycle

- **Discovery**: probes `/v1/ping` on `127.0.0.1:34567–34576` for workspaces, roles, and the live session count.
- **Independent sessions**: each tab stores `session_<tabId>` in `chrome.storage.local`. Multiple tabs and browser processes can connect concurrently to the same port.
- **Release on close**: closing a tab calls the authenticated `POST /v1/session/close` endpoint, revoking that tab's token, releasing its write lock, and persisting the session table. The daemon port stays available for other sessions and later connections.
- **Page safety**: `active` allows tool calls; `suspended` (the current URL is not the connected site) pauses local tools and resumes when returning; `missing` / `invalid` require reconnecting from the popup.
- **After updating the extension**: reload it from `edge://extensions` in every running browser profile (including separately launched concurrent browsers), otherwise a service worker may continue running the old bundle.

## Development

```bash
pnpm exec tsc --noEmit
pnpm test
pnpm run build
```

Source lives in `src/`; build output goes to `dist/`. DSH installs it under `%LOCALAPPDATA%/webcode/browser-extensions/bridge` via the install script. Developers can also start a test profile with `--load-extension=<...>/bridge-browser/dist`.

## Related documentation

- [DSH-first architecture](../doc/architecture/DSH_FIRST_zh.md) (Chinese)
- [Project README](../README.md)
- [Documentation index](../doc/README.md)

## License

MIT License
