<div align="center">
  <img src="doc/assets/webcode-logo-v2.png" width="150" alt="webcode logo" style="border-radius: 20px;">

# webcode

**A DSH-native bridge between web AI and local workspaces.**

The browser extension connects web AI to a local gateway hosted by DeepSeek Harness (DSH), exposing the rules, skills, and tools of the selected workspace and role.

[中文](./README_zh.md) · [Documentation](doc/README.md) · [DSH-first architecture](doc/architecture/DSH_FIRST_zh.md) (Chinese)

<a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-16a34a"></a>
</div>

---

## What webcode is now

This repository is no longer the upstream "VS Code extension + standalone browser profile" setup. The primary path is **the DSH local gateway plugin plus the browser extension**, with the old VS Code host adapter kept as a compatibility layer.

- **Workspaces and roles**: the popup lists DSH workspaces and `agentPresets`. Each browser tab chooses its own workspace and role.
- **One daemon, many sessions**: multiple tabs and separate browser processes can connect to the same local gateway (ports start at 34567). Each tab holds an independent session token.
- **Close to release**: closing a tab calls the authenticated `POST /v1/session/close` endpoint, immediately revoking that tab's token, releasing its write lock, and persisting the session table. The shared port stays available for other tabs and future connections.
- **Rules and tools from DSH**: initialization loads the selected workspace's rules and skills plus role metadata. Read, write, search, terminal, and related tools are bridged into the live agent scope through the DSH host capability bridge.
- **DSH-style popup**: semantic color, radius, and input tokens from DSH; a compact connection form with setup help folded behind a disclosure.

## Quick start (DSH primary path)

1. Enable the webcode component of `dsh-local-gateway` in DSH (source: sibling repository `dsh-ext/packages/dsh-local-gateway`). Starting `dsh web` brings up the local gateway.
2. Open a supported AI site (for example DeepSeek), start a new chat, and click the webcode bridge toolbar icon.
3. In the popup choose a **workspace** and **role**, click **Connect this tab**, then approve the pairing card in DSH.
4. Once connected, the web chat can use the selected local workspace and tools.

> If the browser extension is not loaded yet, follow the DSH plugin setup. After changing extension files, reload the extension in every browser profile that is already running.

## Project layout

- `bridge-browser/`: browser extension — page bridge, tool result delivery, popup, tab sessions.
- `gateway-vscode/`: gateway engine (pairing, session registry, MCP, local tools, host capability adapters) and the legacy VS Code host adapter.
- `shared/`: cross-package protocol constants, types, and shared configuration.
- `evals/`: end-to-end scenarios, agent evaluations, and QA.
- `doc/`: current DSH architecture notes and historical VS Code host documentation.

The DSH host plugin itself lives outside this repository at `C:\Users\22414\dev\dsh-ext\packages\dsh-local-gateway` and is linked locally during integration.

## Development and checks

Requires Node.js 22 and pnpm 10.25.0. Run from the repository root or the relevant package:

```bash
# browser extension
cd bridge-browser
pnpm exec tsc --noEmit
pnpm test
pnpm run build

# gateway + legacy VS Code host
cd ../gateway-vscode
pnpm test

# DSH host plugin (sibling repository)
cd ../../dsh-ext/packages/dsh-local-gateway
npm test
```

The extension build is emitted to `bridge-browser/dist/`. DSH hosts use `%LOCALAPPDATA%/webcode/browser-extensions/bridge`, populated by the install script. Keep the DSH plugin, gateway, and extension in sync; the protocol version is defined in the shared package.

## Documentation

- [DSH-first architecture](doc/architecture/DSH_FIRST_zh.md) (Chinese): current components, connection flow, session lifecycle, host tool bridge, and deployment notes.
- [Documentation index](doc/README.md): separates current DSH docs from historical VS Code-host docs.
- [Browser extension README](bridge-browser/README.md) · [Gateway engine README](gateway-vscode/README.md)

## Provenance

This project is an independent fork of [three-water666/webcode](https://github.com/three-water666/webcode). The original repository was inactive and had functional limitations. This repository has since been substantially reworked around a DSH local gateway; its host integration, interaction model, and delivered content now differ significantly from upstream. There is no affiliation with or endorsement by the original author. We are grateful for the original foundation and strictly follow the original open-source license.

## License

Licensed under the [MIT License](LICENSE). Original copyright belongs to three-water666. Thanks to the [LINUX DO](https://linux.do/) community for technical discussion and open-source sharing.
