/**
 * dsh-webcode-gateway —— 把 webcode headless 网关挂进 dsh 生命周期（Host 半身）。
 *
 * dsh web 启动 → 插件激活 → 为每个工作区根拉起（或采用）34567–34576 上的
 * webcode 网关（多根网关池）；dsh profile 处置 → ctx.subprocess 服务自动终止受管进程。
 * 这就是「dsh 打开即可 webcode bridge」的接线层。
 *
 * 分工：
 *   - pool.js：多根网关池核心（根归一/端口池/sync 调和/映射持久化），纯 Node 可单测
 *   - manager.js：单网关进程管理核心（探测/拉起/就绪/终止/看护），纯 Node 可单测
 *   - pairingBridge.js：S3 配对审批桥核心（loopback 端点/nonce/超时），纯 Node 可单测
 *   - 本文件：只做 Cordis 接线——配置、根集合解析（config ∪ workspaceRegistry）、
 *     spawn 注入、HTTP 实现、effect 清理、状态服务、人机确认 seam
 *     （userQuestions.ask，选型依据见 askViaDshUi 头注）
 *
 * 设计约束：
 *   - 网关崩溃不拖垮 dsh：start 失败只标记 failed 并写日志，不 throw
 *   - 端口上已有健康网关（VS Code 扩展或上次孤儿）→ adopt，不重复拉起也不杀
 *   - 端口被非 webcode 占用 → 顺延下一个空闲口；范围耗尽才报 failed
 *   - 配对桥与 S4 事件库是 loopback 单例，全部网关子进程共享（配对 prompt 带
 *     workspaceName、事件带 workspaceId/gatewayInstanceId，spool 文件名含
 *     instanceId 不互相覆盖——实证见 pool.js 头注）
 */

import http from 'node:http'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import z from '@deepseek-ai/schemastery'
import { computeWorkspaceId, createGatewayPool, normalizeRoot, normalizeRoots, POOL_DEFAULTS } from './pool.js'
import { createWebcodeDaemon, importLegacySessions } from './daemon.js'
import { CONFIRM_PATH, EVENTS_PATH, createEventToken, createPairingBridge } from './pairingBridge.js'
import { buildPolicyMap, policyForRoot, PAIRING_POLICIES } from './pairingPolicy.js'
import { openEventStore } from './eventStore.js'
import { createHostBridgeHandler } from './hostBridge.js'
import { createDshContextProvider, createDshNativeExecutor, createDshToolLister } from './hostCapability.js'
import { resolveSessionOptions, resolveWorkspacePath } from './sessionOptions.js'

export const name = 'dsh-local-gateway/webcode'

/** 仅硬依赖 DSH 核心子进程服务；统一网关 localGateway 与原生守护 gatewayGuard 均为可选增强。 */
export const inject = ['subprocess']
// 生命周期：多个浏览器标签共享同一 daemon 端口、各自持独立 session token；标签关闭只吊销该 token。

/** 配对确认弹窗的动作文案（approval intent 要求 options 与动作标签一一对应）。 */
const PAIRING_APPROVE_LABEL = '允许'
const PAIRING_REJECT_LABEL = '拒绝'

/**
 * @typedef {object} Config
 * @property {'pool'|'daemon'} mode 运行形态：pool=每根一进程（默认，现状）；daemon=全部许可根共享单常驻进程
 * @property {'primary'|'all'} mountDefault 配对未显式指定根时的默认挂载档：primary=仅主根最小权限（默认）；all=全挂载兼容档
 * @property {string} outDir webcode gateway-vscode 的编译产物目录（含 headless.js）
 * @property {number} port 基口（主根优先落此口），须落 34567–34576（浏览器扩展只扫这段）
 * @property {string[]} workspaceRoots 显式钉的工作区根；第一个为主根锚点（决定 workspaceId、
 *   工具默认 cwd 与状态面 port 字段），避免注册表新增工作区导致主根漂移
 * @property {boolean} includeRegistryRoots 是否把 DSH workspaceRegistry 中其余已注册工作区
 *   并入许可范围（默认 true；false 时退回严格白名单，仅 workspaceRoots 非空时生效）
 * @property {number} maxGateways 网关数上限（默认 10，与端口数一致；超出有界丢弃）
 * @property {string} configPath 可选 webcode JSON 配置文件路径（透传 WEBCODE_CONFIG，
 *   如 { "command": { "requireApproval": false } }）
 * @property {number} idleTimeoutMinutes 空闲自动停止分钟数
 * @property {'reject'|'approve'} pairingPolicy 配对策略；仅在 pairingBridge 关闭时生效（调试）
 * @property {Array<{root: string, policy: 'reject'|'approve'|'ask'}>} pairingPolicies
 *   每根配对闸门（P1）：reject=该工作区永不对浏览器配对（不弹窗直接拒）；
 *   approve=自动批准；ask=走 dsh UI（缺省）。workspaceRoots 非空时按根精确匹配。
 * @property {boolean} pairingBridge S3 审批桥：开 loopback 端点并把批准权收归 dsh UI
 * @property {number} pairingBridgePort 桥端点端口；0 = 系统分配（推荐，免端口冲突）
 * @property {number} pairingTimeoutMs 人机确认等待上限；超时按拒绝
 * @property {string} sessionStore 会话表 JSON 路径；空 = headless 默认（主根/.webcode/）。
 *   仅单根生效：多根时显式值被忽略并告警（各网关用各根默认）
 * @property {string} logFile 网关日志文件；空 = 仅 collect 采集
 * @property {boolean} autoStart 激活时自动拉起
 * @property {number} readyTimeoutMs 就绪等待上限
 * @property {boolean} restartOnExit 看护重启：就绪后非预期退出（崩溃/空闲自停）时带退避重拉
 * @property {number[]} restartBackoffMs 重启退避序列；数组长度=重拉次数上限（有界）
 * @property {number} restartStableMs 稳定运行阈值：跑过此值再挂则重启预算清零
 * @property {boolean} eventIngest S4：接收网关事件流并写独立 SQLite（库唯一写者是本插件）
 * @property {string} eventDataDir 事件库/spool 目录；空 = $DSH_HOME/storages/webcode-gateway
 * @property {boolean} capabilityBridge 灰度开关：开宿主能力桥（上下文/规则/技能同源 + 原生工具转发），默认 false
 */

export const Config = z.object({
  mode: z.union([z.const('pool'), z.const('daemon')]).default('pool'),
  mountDefault: z.union([z.const('primary'), z.const('all')]).default('primary'),
  outDir: z.string().default(''),
  port: z.number().default(34567),
  workspaceRoots: z.array(z.string()).default([]),
  includeRegistryRoots: z.boolean().default(true),
  maxGateways: z.number().default(POOL_DEFAULTS.maxGateways),
  configPath: z.string().default(''),
  idleTimeoutMinutes: z.number().default(30),
  pairingPolicy: z.union([z.const('reject'), z.const('approve')]).default('reject'),
  pairingPolicies: z.array(z.object({
    root: z.string().default(''),
    policy: z.union([z.const('reject'), z.const('approve'), z.const('ask')]).default('ask'),
  })).default([]),
  pairingBridge: z.boolean().default(true),
  pairingBridgePort: z.number().default(0),
  pairingTimeoutMs: z.number().default(120000),
  sessionStore: z.string().default(''),
  logFile: z.string().default(''),
  autoStart: z.boolean().default(true),
  readyTimeoutMs: z.number().default(15000),
  restartOnExit: z.boolean().default(true),
  restartBackoffMs: z.array(z.number()).default([1000, 2000, 4000]),
  restartStableMs: z.number().default(60000),
  eventIngest: z.boolean().default(true),
  eventDataDir: z.string().default(''),
  capabilityBridge: z.boolean().default(false),
})

/** 事件库/spool/端口映射默认目录：$DSH_HOME/storages/webcode-gateway（DSH_HOME 缺省 ~/.dsh）。 */
function resolveEventDataDir(config) {
  const configured = config.eventDataDir?.trim()
  if (configured) {return configured}
  const dshHome = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  return join(dshHome, 'storages', 'webcode-gateway')
}

/** daemon 模式独立会话文件：默认 <eventDataDir>/daemon-sessions.json，避免回滚 pool 时跨根误收旧 token。 */
function resolveDaemonSessionStore(config, eventDataDir) {
  const configured = config.sessionStore?.trim()
  return configured || join(eventDataDir, 'daemon-sessions.json')
}

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * 解析 webcode headless 网关产物目录（含 headless.js），按优先级：
 *   1. config.outDir（显式配置）
 *   2. WEBCODE_GATEWAY_DIR 环境变量
 *   3. npm 依赖 gateway-vscode（若作为包安装）
 *   4. 相邻仓库 <dev>/webcode/gateway-vscode/out（本地 monorepo 联调）
 * 找不到时返回 null，由调用方给出可操作的配置提示，绝不回退到个人机器硬编码路径。
 */
export function resolveGatewayOutDir(config, env = process.env) {
  const explicit = config.outDir?.trim() || env.WEBCODE_GATEWAY_DIR?.trim()
  if (explicit) {return { outDir: explicit, source: 'config-or-env' }}
  try {
    const pkgPath = createRequire(import.meta.url).resolve('gateway-vscode/package.json')
    const pkgDir = dirname(pkgPath)
    const standalone = join(pkgDir, 'dist-headless')
    return existsSync(join(standalone, 'headless.js'))
      ? { outDir: standalone, source: 'npm-standalone' }
      : { outDir: join(pkgDir, 'out'), source: 'npm' }
  } catch {
    // gateway-vscode 未作为 npm 依赖安装时继续探测相邻仓库。
  }
  const candidates = [
    [join(PACKAGE_ROOT, '..', '..', 'gateway-vscode'), 'monorepo'],
    [join(PACKAGE_ROOT, '..', '..', '..', 'webcode', 'gateway-vscode'), 'sibling-repo'],
  ]
  for (const [pkgDir, source] of candidates) {
    for (const [dirName, suffix] of [['dist-headless', 'standalone'], ['out', 'tsc']]) {
      const candidate = join(pkgDir, dirName)
      if (existsSync(join(candidate, 'headless.js'))) {
        return { outDir: candidate, source: `${source}-${suffix}` }
      }
    }
  }
  return null
}

/**
 * 解析目标根集合：
 *   - includeRegistryRoots=true（默认）：config.workspaceRoots 作为有序锚点（首根固定为
 *     主根，防注册表 prepend 新工作区导致 workspaceId 漂移），registry 中其余已注册且
 *     目录存在的工作区按持久顺序去重并入许可范围；maxGateways 截断时显式记日志。
 *   - includeRegistryRoots=false：退回严格白名单——workspaceRoots 非空时只拉这些根，
 *     registry 仅作发现提示；workspaceRoots 为空时兼容旧行为拉取 registry 全部。
 * registry 实体的主目录经 `environments.mainDirectory(defaultEnvironmentId)` 解析
 * （`workspace.path` 只属于 controller 的 workspaceView DTO，不在 WorkspaceEntity 上）。
 * 服务缺席/读取异常时容忍，只用 config 根。
 */
export function resolveWorkspaceRoots(ctx, config, log) {
  const licensed = [...(config.workspaceRoots ?? [])]
  if (config.includeRegistryRoots === false && licensed.length > 0) {
    const registry = ctx.get('workspaceRegistry')
    if (registry) {
      try {
        const licensedKeys = new Set(licensed.map(root => normalizeRoot(root)))
        for (const workspace of registry.list()) {
          const path = resolveWorkspacePath(registry, workspace)
          if (path !== '' && !licensedKeys.has(normalizeRoot(path))) {
            log(`ℹ️ registry 工作区未在许可清单（config.workspaceRoots），不自动拉起：${path}`)
          }
        }
      } catch (error) {
        log(`⚠️ workspaceRegistry 读取失败（许可清单模式，不影响拉起）：`
          + `${error instanceof Error ? error.message : String(error)}`)
      }
    }
    return licensed
  }
  const registryRoots = []
  const registry = ctx.get('workspaceRegistry')
  if (registry) {
    try {
      for (const workspace of registry.list()) {
        const candidate = resolveWorkspacePath(registry, workspace)
        if (candidate === '') {continue}
        if (!existsSync(candidate) || !statSync(candidate).isDirectory()) {
          log(`⚠️ 跳过不存在或非目录的注册工作区：${candidate}`)
          continue
        }
        registryRoots.push(candidate)
      }
    } catch (error) {
      log(`⚠️ workspaceRegistry 读取失败，本次只用 config 根：`
        + `${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const merged = normalizeRoots([...licensed, ...registryRoots])
  const limit = config.maxGateways ?? POOL_DEFAULTS.maxGateways
  if (merged.length > limit) {
    log(`⚠️ 许可工作区 ${merged.length} 个超过上限 ${limit}，超出部分暂不挂载：`
      + merged.slice(limit).join(', '))
  }
  return merged.slice(0, limit)
}

/**
 * webcode 插件可能早于 workspaceRegistry 的异步 Service.init 启动：此时
 * ctx.get('workspaceRegistry') 还拿不到已加载的持久化工作区。首次解析根集合与
 * 连接选项前短暂等待该可选服务就绪，避免新启动的 DSH 丢失侧边栏工作区。
 */
export async function waitForWorkspaceRegistry(ctx, timeoutMs = 3000) {
  const usable = registry => {
    if (!registry || typeof registry.list !== 'function') {return false}
    try {
      registry.list()
      return true
    } catch {
      return false
    }
  }
  const available = ctx.get('workspaceRegistry')
  if (usable(available)) {return available}
  // 非真实 Cordis（打桩 ctx）没有 registry/inject：保持旧行为，不等待。
  if (typeof ctx.inject !== 'function' || !ctx.registry) {return available}
  return await new Promise(resolve => {
    let settled = false
    const finish = registry => {
      if (settled) {return}
      settled = true
      clearTimeout(timer)
      resolve(registry)
    }
    const timer = setTimeout(() => finish(ctx.get('workspaceRegistry')), timeoutMs)
    try {
      ctx.inject(['workspaceRegistry'], innerCtx => {
        finish(innerCtx.get('workspaceRegistry') ?? innerCtx.workspaceRegistry)
      })
    } catch {
      finish(ctx.get('workspaceRegistry'))
    }
  })
}

/** 工作区注册表的轻量指纹：用于发现侧边栏新增/改名/删除工作区，触发连接选项刷新。 */
export function workspaceRegistrySignature(ctx) {
  const registry = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : undefined
  if (!registry || typeof registry.list !== 'function') {return ''}
  try {
    return registry.list()
      .map(workspace => `${resolveWorkspacePath(registry, workspace)}\0${String(workspace?.title ?? workspace?.name ?? '')}`)
      .join('\n')
  } catch {
    return ''
  }
}

/** 最小 HTTP GET（无依赖），供端口探测与就绪轮询。 */
function httpGet(path, port) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path, timeout: 3000 }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => { body += chunk })
      res.on('end', () => resolve({ status: res.statusCode, body }))
    })
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', reject)
  })
}

/**
 * 人机确认 seam 选型（S3 施工实证，dsh 0.2.2-rc.5）：
 *   - ctx.approval.request 要求「活 agent + 打开中的 turn」（approval/asked+decided
 *     审计对必须 turn 内），插件在 turn 外调用直接抛错——不可用。
 *   - ctx.userQuestions.ask 的 waterfall（user-questions/request）只在 **agent 作用域**
 *     才被 dsh-api-remotes 转发到 Web UI（无 agent 的全局 waterfall 走 next() →
 *     NO_PROVIDER）；dsh-cua 的鼠标控制审批即此形态。
 *   结论（最弱足够机制）：userQuestions.ask + 借一个活根 agent 承载弹窗。
 *   无活会话时抛错 → 桥默认拒绝，与「关弹窗=拒绝」同语义。
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {{nonce: string, siteName: string, requestOrigin: string, workspaceName: string, workspaceRoot?: string, allowedRoots?: string[], agentPreset?: string, agentPresetName?: string}} prompt
 * @param {AbortSignal} signal
 * @returns {Promise<boolean>}
 */
export async function askViaDshUi(ctx, prompt, signal) {
  const userQuestions = ctx.get('userQuestions')
  const agents = ctx.get('agents')
  if (!userQuestions || !agents) {
    throw new Error('userQuestions/agents 服务不可用，无法弹配对确认')
  }
  const rootAgents = agents.list().filter(agent => agent.session.header.origin !== 'subagent')
  if (rootAgents.length === 0) {
    throw new Error('没有活跃的 dsh 会话可承载配对确认弹窗')
  }
  const questionId = `webcode-pairing-${prompt.nonce}`
  const roots = Array.isArray(prompt.allowedRoots) && prompt.allowedRoots.length > 0
    ? prompt.allowedRoots
    : [prompt.workspaceRoot ?? prompt.workspaceName]
  const workspaceLabel = prompt.workspaceRoot ?? prompt.workspaceName
  const mountScope = roots.length > 1
    ? `\n挂载范围（${roots.length} 个根）：\n${roots.map(root => `- ${root}`).join('\n')}`
    : '\n挂载范围：仅上述工作区'
  const roleLine = prompt.agentPreset
    ? `\n角色：${prompt.agentPresetName ?? prompt.agentPreset}（${prompt.agentPreset}）`
    : ''
  const questions = [{
    id: questionId,
    header: 'webcode 配对请求',
    question: `浏览器扩展请求配对：${prompt.siteName}（${prompt.requestOrigin}）`,
    detail: `工作区：${workspaceLabel}${mountScope}${roleLine}\n站点：${prompt.siteName}\n来源 Origin：${prompt.requestOrigin}\n\n`
      + '批准后，该浏览器扩展即可通过本网关驱动此工作区的工具（读写文件、执行命令等）。'
      + '不认识这个来源就拒绝。',
    options: [{ label: PAIRING_APPROVE_LABEL }, { label: PAIRING_REJECT_LABEL }],
    intent: { kind: 'approval', approve: PAIRING_APPROVE_LABEL, reject: PAIRING_REJECT_LABEL },
  }]
  if (signal?.aborted) {return false}
  // dsh 的问题卡只出现在“当前激活 Session”的输入区（不会进侧栏收件箱），而且
  // 过去按 cwd 取第一个 root agent 可能落在一个不可见的旧会话里，用户看到的是
  // 点击无效。并发向全部 root agents 发问：用户在哪个标签会话里，哪里的卡就能
  // 回答；首个答案生效，其余用 per-request signal 取消。
  const controllers = rootAgents.map(() => new AbortController())
  const abortControllers = () => {
    for (const controller of controllers) {
      if (!controller.signal.aborted) {controller.abort(new Error('pairing request finished'))}
    }
  }
  const onParentAbort = () => abortControllers()
  signal?.addEventListener('abort', onParentAbort, { once: true })
  let firstError
  const pending = new Map(rootAgents.map((agent, index) => [index,
    Promise.resolve()
      .then(() => userQuestions.ask({ agent, signal: controllers[index].signal, questions }))
      .then(result => ({ index, result }))
      .catch(error => ({ index, error })),
  ]))
  try {
    while (pending.size > 0) {
      const outcome = await Promise.race(pending.values())
      pending.delete(outcome.index)
      if ('error' in outcome) {
        firstError ??= outcome.error
        if (signal?.aborted) {return false}
        continue
      }
      for (const [index, controller] of controllers.entries()) {
        if (index !== outcome.index && !controller.signal.aborted) {controller.abort(new Error('pairing answered elsewhere'))}
      }
      // 与 dsh-cua approve() 同一判定：恰好一项、无自由文本、单选且选中「允许」。
      const [answer] = outcome.result.answers
      return outcome.result.answers.length === 1
        && answer?.id === questionId
        && !answer.custom?.trim()
        && answer.selected.length === 1
        && answer.selected[0] === PAIRING_APPROVE_LABEL
    }
    if (firstError) {throw firstError}
    return false
  } finally {
    signal?.removeEventListener('abort', onParentAbort)
    abortControllers()
  }
}

/** Summarizes persisted daemon sessions without ever returning a raw token. */
function readDaemonSessions(storePath) {
  if (!storePath) {return []}
  let data
  try {
    data = JSON.parse(readFileSync(storePath, 'utf8'))
  } catch {
    return []
  }
  const sessions = []
  for (const value of Object.values(data ?? {})) {
    if (!Array.isArray(value)) {continue}
    for (const row of value) {
      if (typeof row?.token !== 'string') {continue}
      sessions.push({
        sessionRef: createHash('sha256').update(row.token).digest('hex').slice(0, 12),
        siteId: typeof row.siteId === 'string' ? row.siteId : null,
        primaryWorkspaceId: typeof row.primaryRoot === 'string'
          ? computeWorkspaceId(row.primaryRoot)
          : null,
        allowedWorkspaceIds: Array.isArray(row.allowedRoots)
          ? row.allowedRoots.map(root => computeWorkspaceId(root))
          : [],
        lastSeenAt: typeof row.lastSeenAt === 'number' ? row.lastSeenAt : null,
      })
    }
  }
  return sessions
}

/** Read-only mount view for the status surface: roots plus sanitized session bindings. */
function describeMounts(status, config, sessionStorePath) {
  const gateways = Array.isArray(status?.gateways) ? status.gateways : []
  const roots = []
  for (const gateway of gateways) {
    const list = Array.isArray(gateway?.roots) ? gateway.roots : (gateway?.root ? [gateway.root] : [])
    for (const root of list) {
      if (typeof root === 'string' && root !== '' && !roots.includes(root)) {roots.push(root)}
    }
  }
  return {
    mode: config.mode ?? 'pool',
    port: status?.port ?? config.port,
    roots: roots.map(root => ({
      root,
      workspaceId: computeWorkspaceId(root),
      workspaceName: basename(root),
    })),
    sessions: config.mode === 'daemon' ? readDaemonSessions(sessionStorePath) : [],
  }
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {Config} config
 */
export function apply(ctx, config) {
  const log = (line) => ctx.logger.info(`[webcode-gateway] ${line}`)
  const resolvedOutDir = resolveGatewayOutDir(config)
  if (resolvedOutDir) {
    config.outDir = resolvedOutDir.outDir
    log(`网关产物目录：${config.outDir}（来源：${resolvedOutDir.source}）`)
  } else {
    config.outDir = ''
    log('❌ 未找到 webcode headless 网关产物（headless.js）。请在插件配置中设置 outDir 指向 gateway-vscode/out，或安装 gateway-vscode 包。')
  }

  // 事件数据目录无条件解析：S4 事件库/spool 与池的端口映射（gateway-ports.json）都落这里。
  const eventDataDir = resolveEventDataDir(config)

  // S4 事件库：库的唯一写者。打开失败只关掉入库，不影响网关/配对（可回滚）。
  let eventStore = null
  let eventToken = null
  if (config.eventIngest) {
    try {
      eventStore = openEventStore(join(eventDataDir, 'events.sqlite'))
      eventToken = createEventToken()
      log(`S4 事件库已打开：${join(eventDataDir, 'events.sqlite')}（spool=${join(eventDataDir, 'spool')}）`)
    } catch (error) {
      log(`⚠️ 事件库打开失败，S4 入库关闭（网关与配对不受影响）：`
        + `${error instanceof Error ? error.message : String(error)}`)
      eventStore = null
      eventToken = null
    }
  }

  // S3 审批桥：先于网关拉起监听，把端点经 extraEnv 注入子进程。
  // 桥起不来（端口被占等）只落日志并退回 pairingPolicy——默认 reject 仍是拒绝。
  // S4 事件端点复用同一 loopback 服务器：一个通道，两个 POST 路由。
  // P1 配对闸门：ask 前先查每根策略（reject 不弹窗直接拒 / approve 自动批 / ask 走 UI）。
  // 宿主能力桥（灰度）：复用同一 loopback 服务器挂 /v1/host/*，独立随机令牌鉴权。
  const hostToken = config.capabilityBridge ? createEventToken() : null
  const sessionControlToken = createEventToken()
  const hostBridgeHandler = hostToken
    ? createHostBridgeHandler({
      hostToken,
      contextProvider: createDshContextProvider(ctx),
      toolLister: createDshToolLister(ctx),
      executeNative: createDshNativeExecutor(ctx),
      log,
    })
    : null
  let bridge = null
  let refreshPairingPolicies = () => {}
  if (config.pairingBridge) {
    const policyMap = buildPolicyMap(config.pairingPolicies)
    const policyByWorkspaceName = new Map()
    refreshPairingPolicies = (roots) => {
      policyByWorkspaceName.clear()
      for (const root of roots) {
        const name = root.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? ''
        if (name === '') {continue}
        if (policyByWorkspaceName.has(name) && policyByWorkspaceName.get(name) !== policyForRoot(policyMap, root)) {
          log(`⚠️ 配对策略按 workspaceName 匹配出现同名歧义（${name}），该名一律按 ask 处理：${root}`)
          policyByWorkspaceName.set(name, 'ask')
        } else {
          policyByWorkspaceName.set(name, policyForRoot(policyMap, root))
        }
      }
    }
    bridge = createPairingBridge({
      log,
      timeoutMs: config.pairingTimeoutMs,
      ask: (prompt, signal) => {
        const policy = policyByWorkspaceName.get(prompt.workspaceName) ?? 'ask'
        if (policy === 'reject') {
          log(`⛔ 配对被策略拒绝（policy=reject）：site=${prompt.siteName} workspace=${prompt.workspaceName}`)
          return Promise.resolve(false)
        }
        if (policy === 'approve') {
          log(`✅ 配对被策略自动批准（policy=approve）：site=${prompt.siteName} workspace=${prompt.workspaceName}`)
          return Promise.resolve(true)
        }
        return askViaDshUi(ctx, prompt, signal)
      },
      eventToken: eventToken ?? undefined,
      onEvents: eventStore ? batch => eventStore.ingestBatch(batch) : undefined,
      hostBridgeHandler,
    })
  }

  // 运行形态二选一（默认 pool 保现状）：pool 每根一 manager；daemon 全部许可根共享单进程，
  // 使用独立 daemon-sessions.json 并注入同一配对桥/事件库 extraEnv。
  const daemonSessionStore = resolveDaemonSessionStore(config, eventDataDir)
  // 有 Rust 守护时经其 spawnProcess 拉起（挂起绑定 Job Object + 整树回收，maxRestarts=0）；
  // HTTP 就绪探活与「稳定运行重置预算」的看护状态机仍由 manager.js 负责，避免双重看门狗。
  const gatewayGuard = ctx.get('gatewayGuard')
  // guard 内部为每次 spawn 派生唯一任务 id；这里的 'webcode-headless' 只是标签，
  // HMR 重载后新旧任务的事件不会串线。
  const spawnHeadless = typeof gatewayGuard?.spawnProcess === 'function'
    ? (spec) => gatewayGuard.spawnProcess({ ...spec, id: 'webcode-headless', killTreeOnStop: true, maxRestarts: 0 })
    : (spec) => ctx.subprocess.spawn(spec)
  const pool = config.mode === 'daemon'
    ? createWebcodeDaemon({
      config,
      log,
      httpGet,
      spawn: spawnHeadless,
      sessionStorePath: daemonSessionStore,
    })
    : createGatewayPool({
      config,
      log,
      httpGet,
      spawn: spawnHeadless,
      portsFile: join(eventDataDir, POOL_DEFAULTS.portsFileName),
    })

  let liveReady = false
  let liveRefreshRunning = false
  let liveRefreshQueued = false
  let lastWorkspaceSignature = ''

  async function postLiveSessionState(port, state) {
    const response = await fetch(`http://127.0.0.1:${port}/v1/internal/session-state`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${sessionControlToken}`,
      },
      body: JSON.stringify(state),
      signal: AbortSignal.timeout(5000),
    })
    if (!response.ok) {throw new Error(`HTTP ${response.status}`)}
  }

  async function resolveLiveSessionState() {
    const observedSignature = workspaceRegistrySignature(ctx)
    const roots = resolveWorkspaceRoots(ctx, config, log)
    refreshPairingPolicies(roots)
    const sessionOptions = await resolveSessionOptions(ctx, roots, log)
    config.extraEnv = {
      ...(config.extraEnv ?? {}),
      WEBCODE_SESSION_OPTIONS: JSON.stringify(sessionOptions),
      WEBCODE_SESSION_CONTROL_TOKEN: sessionControlToken,
    }
    return { observedSignature, roots, sessionOptions }
  }

  async function pushLiveSessionState(roots, sessionOptions) {
    const gateways = pool.status().gateways.filter(gateway => typeof gateway?.port === 'number' && gateway.mode !== 'failed')
    for (const gateway of gateways) {
      const gatewayRoots = config.mode === 'daemon' ? roots : (typeof gateway.root === 'string' ? [gateway.root] : roots)
      const gatewayOptions = config.mode === 'daemon'
        ? sessionOptions
        : await resolveSessionOptions(ctx, gatewayRoots, log)
      await postLiveSessionState(gateway.port, { roots: gatewayRoots, sessionOptions: gatewayOptions })
    }
  }

  /**
   * 注册表变化由 domain/changed 推送触发：只热推送 roots/选项到在役网关进程。
   * daemon 不重启、不重放子进程；pool 仅调和新增/移除根的进程集合。
   */
  async function refreshLiveGateway() {
    if (liveRefreshRunning) { liveRefreshQueued = true; return }
    liveRefreshRunning = true
    try {
      do {
        liveRefreshQueued = false
        const state = await resolveLiveSessionState()
        log(`会话选项热更新：工作区 ${state.sessionOptions.workspaces.length} 个，角色 ${state.sessionOptions.agentPresets.length} 个`)
        if (config.mode !== 'daemon') {await pool.sync(state.roots)}
        try {
          await pushLiveSessionState(state.roots, state.sessionOptions)
          lastWorkspaceSignature = state.observedSignature
        } catch (error) {
          log(`⚠️ 会话状态热推送失败：${error instanceof Error ? error.message : String(error)}`)
        }
      } while (liveRefreshQueued)
    } finally {
      liveRefreshRunning = false
    }
  }

  // 状态服务：供后续 UI 卡片/其他插件读取（与 gray-assistant 的 provide 同形）。
  // status() 为多根形态 { gateways: [...], port }，port = 主根端口（兼容旧读取方）；
  // sync() 手动重调和根集合；工作区注册表还会由下面的 watcher 轮询刷新。
  // S4：events() 暴露已入库统计（实例/命名空间/blob/缺口），供宿主验收入口使用。
  ctx.effect(() => {
    const disposeProvide = ctx.reflect.provide('webcodeGateway', {
      status: () => pool.status(),
      port: config.port,
      sync: async () => {
        await refreshLiveGateway()
        return pool.status()
      },
      events: () => eventStore?.stats() ?? null,
      mounts: () => describeMounts(pool.status(), config, daemonSessionStore),
    })
    return () => disposeProvide()
  }, 'dsh-webcode-gateway: status service')

  const localGateway = ctx.get('localGateway')
  let unregisterBridgeRoute = null
  if (bridge) {
    ctx.effect(() => () => {
      unregisterBridgeRoute?.()
      return bridge.close()
    }, 'dsh-webcode-gateway: pairing bridge')
  }

  if (eventStore) {
    ctx.effect(() => () => {
      eventStore.close()
    }, 'dsh-webcode-gateway: S4 event store')
  }

  let startupDisposed = false
  if (config.autoStart) {
    // 激活不等待就绪：start 失败只落 failed 状态，不影响 profile 启动。
    void (async () => {
      let bridgePort = 0
      if (bridge && localGateway) {
        // 统一网关模式：控制面（配对/事件/能力桥）作为路由挂到 127.0.0.1:8097，不再开随机端口。
        unregisterBridgeRoute = localGateway.registerRoute({
          id: 'webcode-control-plane',
          match: (pathname) => pathname === CONFIRM_PATH || pathname === EVENTS_PATH || pathname.startsWith('/v1/host/'),
          methods: ['POST'],
          auth: 'none', // 各端点自带鉴权：配对靠 dsh UI 人工确认；事件/能力桥各自校验随机 token
          handler: (req, res) => bridge.handleRequest(req, res),
        })
        bridgePort = typeof localGateway.ready?.then === 'function' ? await localGateway.ready : localGateway.port
        log(`控制面已挂载到本地统一网关：http://127.0.0.1:${bridgePort}${CONFIRM_PATH}`)
      } else if (bridge) {
        try {
          bridgePort = await bridge.listen(config.pairingBridgePort)
          log(`配对审批桥已监听：http://127.0.0.1:${bridgePort}${CONFIRM_PATH}（独立回退模式）`)
        } catch (error) {
          log(`⚠️ 配对审批桥监听失败，配对将按 pairingPolicy=${config.pairingPolicy} 处理：`
            + `${error instanceof Error ? error.message : String(error)}`)
        }
      }
      if (startupDisposed) {return}
      // 桥通道端点与写入令牌经 env 注入网关子进程；桥没起来时只投 spool（可回放）。
      if (eventStore) {
        config.extraEnv = {
          ...config.extraEnv,
          ...(bridgePort > 0
            ? {
              WEBCODE_EVENT_SINK: `http://127.0.0.1:${bridgePort}${EVENTS_PATH}`,
              WEBCODE_EVENT_SINK_TOKEN: eventToken,
            }
            : {}),
          WEBCODE_EVENT_SPOOL_DIR: join(eventDataDir, 'spool'),
        }
      }
      if (bridgePort > 0) {
        config.extraEnv = {
          ...config.extraEnv,
          WEBCODE_PAIRING_BRIDGE: `http://127.0.0.1:${bridgePort}${CONFIRM_PATH}`,
          WEBCODE_PAIRING_BRIDGE_TIMEOUT_MS: String(config.pairingTimeoutMs),
          ...(hostToken
            ? {
              WEBCODE_HOST_BRIDGE_URL: `http://127.0.0.1:${bridgePort}`,
              WEBCODE_HOST_BRIDGE_TOKEN: hostToken,
              WEBCODE_CAPABILITY_MODE: 'bridge',
            }
            : {}),
        }
      }
      if (config.includeRegistryRoots !== false) {
        await waitForWorkspaceRegistry(ctx)
      }
      if (startupDisposed) {return}
      const state = await resolveLiveSessionState()
      log(`会话选项：工作区 ${state.sessionOptions.workspaces.length} 个，角色 ${state.sessionOptions.agentPresets.length} 个`)
      if (config.mode === 'daemon') {
        importLegacySessions({ roots: state.roots, daemonSessionStore, log })
      }
      await pool.sync(state.roots)
      lastWorkspaceSignature = state.observedSignature
      liveReady = true
    })().catch((error) => {
      log(`❌ 启动异常：${error instanceof Error ? error.message : String(error)}`)
    })

    if (config.includeRegistryRoots !== false && typeof ctx.on === 'function') {
      ctx.on('domain/changed', change => {
        if (!liveReady || change?.domain !== 'workspace') {return}
        if (workspaceRegistrySignature(ctx) === lastWorkspaceSignature) {return}
        void refreshLiveGateway()
      })
    }
  }

  ctx.effect(() => async () => {
    startupDisposed = true
    await pool.stop()
  }, 'dsh-webcode-gateway: child processes')
}
