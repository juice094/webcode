/**
 * headless 入口：在纯 Node 下装配并启动 webcode 网关核心，不依赖 VS Code。
 *
 * 这是「dsh 接管 webcode 网关宿主」的承载进程：DSH 侧（插件或 dsh-shell）
 * 以子进程方式拉起本入口，浏览器扩展按既有协议接入 34567–34576。
 * 协议兼容由复用 gateway/ 原码保证，本文件只做装配，不碰协议。
 *
 * 配置全部来自环境变量（前缀 WEBCODE_）：
 *   WEBCODE_PORT                    监听端口，默认 34567（须落 34567–34576）
 *   WEBCODE_WORKSPACE_ROOTS         工作区根目录列表，Windows 用 ';' 分隔，
 *                                   其他平台用 ':'；第一个为主根（决定 workspaceId）
 *   WEBCODE_CONFIG                  JSON 配置文件路径（嵌套对象，键与
 *                                   webcodeGateway 配置节相对键一致，如
 *                                   { "compression": { "toolResult": "smart" },
 *                                     "command": { "requireApproval": true } }）
 *   WEBCODE_SESSION_STORE           会话表 JSON 文件路径，
 *                                   默认 <主根>/.webcode/bridge-sessions.json，
 *                                   无工作区时 ~/.webcode/bridge-sessions.json
 *   WEBCODE_PAIRING                 配对策略：reject（默认）| approve（仅调试）；
 *                                   设置了 WEBCODE_PAIRING_BRIDGE 时本项不生效
 *   WEBCODE_PAIRING_BRIDGE          配对审批桥端点（S3）：dsh 插件的 loopback URL，
 *                                   设置后批准权收归 dsh 侧；桥不可达/超时 = 拒绝
 *   WEBCODE_PAIRING_BRIDGE_TIMEOUT_MS 桥询问等待上限，默认 120000
 *   WEBCODE_IDLE_TIMEOUT_MINUTES    空闲自动停止分钟数，默认 30
 *   WEBCODE_ALLOWED_ORIGINS         额外允许的 Origin，',' 分隔
 *   WEBCODE_COMMAND_SHELL           execute_command 的 POSIX shell 路径
 *                                   （Windows 上应为 Git Bash bash.exe）
 *   WEBCODE_LOG                     日志文件路径；缺省只写 stderr
 *   WEBCODE_EVENT_SINK              （S4）事件流桥端点（dsh 插件的 loopback /v1/events）；
 *                                   缺省只写本地 spool，不投递
 *   WEBCODE_EVENT_SINK_TOKEN        （S4）事件写入令牌，随插件激活生成；只用于请求头
 *   WEBCODE_EVENT_SPOOL_DIR         （S4）事件 spool 目录，缺省 <主根>/.webcode/events
 *
 * 退出行为：空闲超时自动停止后进程以 0 退出（看护方应重启）；
 * SIGINT/SIGTERM 先 markShuttingDown 再 stop，然后退出。
 */
// 首两行 import：装载期垫片必须先于一切 gateway 代码生效（见各文件头注释）。
import './host/vscodeStub';
import './host/markdownLoader';

import { appendFileSync, existsSync, readFileSync } from 'fs';
import { mkdir, writeFile } from 'fs/promises';
import { randomUUID } from 'crypto';
import { homedir } from 'os';
import { dirname, isAbsolute, join } from 'path';
import { BRIDGE_PROTOCOL_VERSION } from '@webcode/shared';

import { GatewayManager } from './gateway';
import { createWorkspaceId } from './gateway/bridgeRoute';
import { resolveHeadlessPreferredPort } from './gateway/portListener';
import { parseSessionOptionCatalog } from './gateway/sessionOptions';
import { resolveGatewayStartConfig } from './gateway/startConfig';
import { createGatewayEventStream } from './gateway/eventStream';
import type { GatewayConfig } from './gateway/types';
import { createDshConfigStore, createDshHostServices, createDshPairingUI, createDshWorkspaceProvider, PAIRING_BRIDGE_DEFAULTS, type LogSink, type PairingBridgeOptions, type PairingPolicy } from './host/dshHost';
import { createWorkspaceSessionStore, type MementoLike } from './extension/sessionToken';
import {
    activatePreparedBrowserExtension,
    BROWSER_EXTENSION_BUILD_FILE,
    prepareBrowserExtensionInstall,
    resolveBrowserExtensionRoot
} from './extension/browserExtensionInstall';

const env = process.env;

function numberFrom(raw: string | undefined, fallback: number): number {
    const value = Number(raw);
    return Number.isFinite(value) && value > 0 ? value : fallback;
}

function listFrom(raw: string | undefined, separator: string): string[] {
    if (!raw) {
        return [];
    }
    return raw.split(separator).map(item => item.trim()).filter(item => item.length > 0);
}

const isWindows = process.platform === 'win32';
const roots = listFrom(env.WEBCODE_WORKSPACE_ROOTS, isWindows ? ';' : ':')
    .map(root => (isAbsolute(root) ? root : join(process.cwd(), root)));
const primaryRoot = roots[0] ?? null;

// ── 日志：stderr 恒开，文件可选。Logger 契约要求原样写行，不加前缀。
const logFile = env.WEBCODE_LOG;
const sink: LogSink = (line) => {
    process.stderr.write(`${line}\n`);
    if (logFile) {
        try {
            appendFileSync(logFile, `${line}\n`, 'utf8');
        } catch {
            // 日志文件写失败不阻断网关；stderr 已有同一行。
        }
    }
};

// ── 配置值：JSON 文件 + 环境变量覆盖个别高频项。
let configValues: Record<string, unknown> = {};
const configPath = env.WEBCODE_CONFIG;
if (configPath && existsSync(configPath)) {
    try {
        configValues = JSON.parse(readFileSync(configPath, 'utf8')) as Record<string, unknown>;
    } catch (error) {
        sink(`⚠️ WEBCODE_CONFIG 解析失败，按空配置继续：${String(error)}`);
    }
}

const pairingPolicy: PairingPolicy = env.WEBCODE_PAIRING === 'approve' ? 'approve' : 'reject';
// S3 审批桥：设置后端点即批准权真源，env 策略不再生效（S3-D1）。
const pairingBridge: PairingBridgeOptions | undefined = env.WEBCODE_PAIRING_BRIDGE
    ? {
        url: env.WEBCODE_PAIRING_BRIDGE,
        timeoutMs: numberFrom(env.WEBCODE_PAIRING_BRIDGE_TIMEOUT_MS, PAIRING_BRIDGE_DEFAULTS.timeoutMs)
    }
    : undefined;
const port = numberFrom(env.WEBCODE_PORT, 34567);
const configStore = createDshConfigStore(configValues);
const sharedConfig = resolveGatewayStartConfig(configStore, {
    workspaceRoot: primaryRoot ?? process.cwd(),
    output: { appendLine: sink }
});
const idleTimeoutMs = env.WEBCODE_IDLE_TIMEOUT_MINUTES
    ? numberFrom(env.WEBCODE_IDLE_TIMEOUT_MINUTES, 30) * 60_000
    : sharedConfig.idleTimeoutMs;
const envShellPath = env.WEBCODE_COMMAND_SHELL?.trim();
const commandShellPath = envShellPath === undefined || envShellPath === ''
    ? sharedConfig.commandShellPath
    : envShellPath;
const sessionOptions = parseSessionOptionCatalog(env.WEBCODE_SESSION_OPTIONS);
const sessionControlToken = env.WEBCODE_SESSION_CONTROL_TOKEN?.trim() ?? '';

// S4 事件流：桥端点/令牌/ spool 目录都由 dsh 插件注入；全空 = 完全静默（可回滚）。
const eventSinkUrl = env.WEBCODE_EVENT_SINK?.trim() ?? '';
const eventSinkToken = env.WEBCODE_EVENT_SINK_TOKEN?.trim() ?? '';
const eventSpoolDir = env.WEBCODE_EVENT_SPOOL_DIR?.trim() ?? '';

// CORS 白名单：站点来源与 extension/serviceController 同一套装配结果，叠加 env 额外项。
const allowedOrigins = [...sharedConfig.allowedOrigins, ...listFrom(env.WEBCODE_ALLOWED_ORIGINS, ',')];

// ── 会话持久化：JSON 文件版 MementoLike + 官方 createWorkspaceSessionStore。
// key 形状 webcode.bridgeSessions.<workspaceId> / mcp.lastPort 与 VS Code 版一致。
const storePath = env.WEBCODE_SESSION_STORE
    ?? (primaryRoot
        ? join(primaryRoot, '.webcode', 'bridge-sessions.json')
        : join(homedir(), '.webcode', 'bridge-sessions.json'));

function createJsonFileMemento(filePath: string): MementoLike {
    let data: Record<string, unknown> = {};
    try {
        data = JSON.parse(readFileSync(filePath, 'utf8')) as Record<string, unknown>;
    } catch {
        // 文件不存在或损坏：从空表起步（与 Memento 空态一致），不阻断启动。
    }
    let writing: Promise<void> = Promise.resolve();
    const flush = (): Promise<void> => {
        const run = writing.then(async () => {
            await mkdir(dirname(filePath), { recursive: true });
            await writeFile(filePath, JSON.stringify(data, null, 2), 'utf8');
        });
        // 链保持不断；本次错误传给调用方（sessionMaintenance 会记录）。
        writing = run.catch(() => undefined);
        return run;
    };
    return {
        get: (key: string) => data[key],
        update: (key: string, value: unknown) => {
            if (value === undefined) {
                delete data[key];
            } else {
                data[key] = value;
            }
            return flush();
        }
    };
}

async function main(): Promise<void> {
    // 编译产物在 out/，包根是其上一级；先尽力部署内置浏览器扩展，不阻断网关启动。
    const extensionPath = join(__dirname, '..');
    await installBundledBrowserExtension(extensionPath, sink);

    const memento = createJsonFileMemento(storePath);
    const workspaceId = createWorkspaceId(primaryRoot);
    const sessionStore = createWorkspaceSessionStore({ memento, workspaceId });
    const lastPort = memento.get('mcp.lastPort');

    // S4：事件流与网关同实例 id；spool 是回放真源，桥端点投递失败不影响网关功能。
    const gatewayInstanceId = randomUUID();
    const spoolDir = eventSpoolDir
        || (primaryRoot ? join(primaryRoot, '.webcode', 'events') : join(homedir(), '.webcode', 'events'));
    const eventStream = createGatewayEventStream({
        gatewayInstanceId,
        workspaceId,
        spoolDir,
        sinkUrl: eventSinkUrl,
        sinkToken: eventSinkToken,
        log: sink
    });
    sink(`📝 S4 事件流：instance=${gatewayInstanceId} spool=${spoolDir}`
        + ` 投递=${eventSinkUrl || '(关，只落 spool)'}`);

    const host = createDshHostServices({
        workspaceRoots: roots,
        configValues,
        pairingPolicy,
        pairingBridge,
        capabilityBridge: {
            url: env.WEBCODE_HOST_BRIDGE_URL,
            token: env.WEBCODE_HOST_BRIDGE_TOKEN,
            mode: env.WEBCODE_CAPABILITY_MODE
        },
        sessionOptions,
        sink
    });
    const pairing = createDshPairingUI(pairingPolicy, sink, pairingBridge);
    const logger = { info: sink, warn: sink, error: sink };

    const packageJson = JSON.parse(
        readFileSync(join(extensionPath, 'package.json'), 'utf8')
    ) as { version?: string };
    const versionSource = { extension: { packageJSON: packageJson } };

    const manager = new GatewayManager(logger, extensionPath, versionSource, {
        host,
        sessionControlToken,
        applySessionState: state => {
            host.workspace = createDshWorkspaceProvider(state.roots);
            host.sessionOptions = state.sessionOptions;
        },
        gatewayInstanceId,
        eventStream,
        onAutoStop: (idleTimeoutMs) => {
            sink(`🛑 空闲 ${Math.round(idleTimeoutMs / 60000)} 分钟，网关自动停止；进程退出，由看护方决定重启。`);
            // 先排空事件流再退出（spool 已同步落盘；这里只等已入队批次投递）。
            void eventStream.dispose().finally(() => process.exit(0));
        }
    });
    manager.setSessionRequestConfirmationHandler(prompt => pairing.confirmSessionRequest(prompt));
    manager.setResumeState({ sessionStore, lastInterrupted: null });

    const config: GatewayConfig = {
        port,
        ...sharedConfig,
        idleTimeoutMs,
        preferredPort: resolveHeadlessPreferredPort(
            env.WEBCODE_PORT,
            typeof lastPort === 'number' ? lastPort : undefined
        ),
        allowedOrigins,
        commandShellPath,
        mountDefault: env.WEBCODE_MOUNT_DEFAULT === 'all' ? 'all' : 'primary'
    };

    const started = await manager.start(config);
    sink(`🌐 webcode 网关（headless/DSH 宿主）已启动：http://127.0.0.1:${started.port}`
        + ` workspace=${primaryRoot ?? '(无)'} workspaceId=${workspaceId}`
        + ` 配对=${pairingBridge ? `桥→${pairingBridge.url}` : pairingPolicy} 会话表=${storePath}`);
    await memento.update('mcp.lastPort', started.port);

    let closing = false;
    const shutdown = (signal: string): void => {
        if (closing) {
            return;
        }
        closing = true;
        sink(`🛑 收到 ${signal}，正在停止网关…`);
        manager.markShuttingDown();
        void manager.stop({ reason: 'signal' })
            .finally(() => eventStream.dispose())
            .finally(() => process.exit(0));
    };
    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
}

/**
 * Headless hosts have no VS Code activation hook to stage the bundled browser
 * extension. Activate it into the shared per-user directory at startup so a
 * clean DSH install has a valid unpacked extension path out of the box.
 */
async function installBundledBrowserExtension(extensionPath: string, log: LogSink): Promise<void> {
    const candidates = [
        join(extensionPath, 'browser-extension'),
        join(extensionPath, '..', 'bridge-browser', 'dist'),
        join(extensionPath, '..', '..', 'bridge-browser', 'dist')
    ];
    const sourceDir = candidates.find(candidate =>
        existsSync(join(candidate, 'manifest.json')) &&
        existsSync(join(candidate, BROWSER_EXTENSION_BUILD_FILE))
    );
    if (!sourceDir) {
        log('ℹ️ 未找到已构建的浏览器扩展产物（含 bridge-build.json），跳过本地扩展部署。');
        return;
    }
    try {
        const rootDir = resolveBrowserExtensionRoot();
        const prepared = await prepareBrowserExtensionInstall({ sourceDir, rootDir });
        if (prepared.status === 'newer-installed') {
            log(`🧩 浏览器扩展 ${prepared.installedBuild.extensionVersion} 已在 ${rootDir} 就绪（保留较新版本）。`);
            return;
        }
        if (prepared.build.bridgeProtocolVersion !== BRIDGE_PROTOCOL_VERSION) {
            log(`⚠️ 浏览器扩展协议版本 ${prepared.build.bridgeProtocolVersion} 与网关 ${BRIDGE_PROTOCOL_VERSION} 不一致，跳过激活。`);
            return;
        }
        const activated = prepared.status === 'staged'
            ? await activatePreparedBrowserExtension({ rootDir }, prepared.build)
            : prepared;
        if (activated.status === 'ready') {
            log(`🧩 浏览器扩展已就绪：${activated.extensionPath}`);
        }
    } catch (error: unknown) {
        log(`⚠️ 浏览器扩展本地部署失败（不影响网关运行）：${error instanceof Error ? error.message : String(error)}`);
    }
}

main().catch((error: unknown) => {
    sink(`❌ 网关启动失败：${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
});
