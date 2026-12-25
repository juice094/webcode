// 单常驻 daemon 核心（mode: 'daemon'，纯 Node 零 dsh 依赖，全部外部效果注入）。
//
// 职责：全部许可根共享一个 headless.js 进程——
//   根集合归一与同名 basename 拒绝 → 根覆盖 adopt 裁决（VS Code 单根占口时顺延）
//   → 根指纹变化时串行 stop → start（D1 优雅重启，会话凭持久化 token 续接）
//   → 首次切换时只读导入各根旧 .webcode/bridge-sessions.json（原文件保留作回滚快照）。
//
// 与 pool.js 的边界：pool 每根一进程；daemon 单进程多根，会话级根绑定由
// webcode 网关侧（token → allowedRoots/primaryRoot）与按根分锁保证。

import fs from 'node:fs'
import path from 'node:path'
import { DEFAULTS, createGatewayManager, probeGateway, PORT_STATE } from './manager.js'
import {
  POOL_DEFAULTS, candidatePorts, computeWorkspaceId, normalizeRoot, normalizeRoots, workspaceIdVariants,
} from './pool.js'

/**
 * 端口上健康 webcode 是否可被本 daemon adopt：
 * - 带 workspaces 摘要（P2+ 网关）：其 workspaceId 集合须覆盖全部许可根；
 * - 无 workspaces（旧版/VS Code 单根）：仅当许可根恰为 1 根且 workspaceId 匹配。
 */
export function shouldAdoptDaemon(payload, roots) {
  if (!Array.isArray(roots) || roots.length === 0) {return false}
  if (Array.isArray(payload?.workspaces) && payload.workspaces.length > 0) {
    const covered = new Set(payload.workspaces.map(item => item?.workspaceId).filter(Boolean))
    return roots.every(root => [...workspaceIdVariants(root)].some(id => covered.has(id)))
  }
  return roots.length === 1 && workspaceIdVariants(roots[0]).has(payload?.workspaceId)
}

/** 同名 basename（win32 不区分大小写）会产生路径前缀路由歧义：拒绝后出现的同名根。 */
export function dedupeBasenameRoots(roots, log = () => {}, platform = process.platform) {
  const seenNames = new Map()
  const result = []
  for (const root of roots) {
    const base = path.basename(root)
    const nameKey = platform === 'win32' ? base.toLowerCase() : base
    if (seenNames.has(nameKey)) {
      log(`⚠️ 工作区目录名冲突（${base}）：已挂载 ${seenNames.get(nameKey)}，拒绝同名根 ${root}。`)
      continue
    }
    seenNames.set(nameKey, root)
    result.push(root)
  }
  return result
}

function readJsonFile(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'))
  } catch {
    return null
  }
}

function writeJsonAtomic(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.tmp-${process.pid}`
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  fs.renameSync(tmp, filePath)
}

/**
 * 一次性只读导入各根旧会话表到 daemon 独立会话文件：
 * - daemonSessionStore 已存在则跳过（幂等，不覆盖运行期新会话）；
 * - 每条旧记录打上所属根 { primaryRoot, allowedRoots: [root] }，防回滚 pool 时跨根误收；
 * - 各根旧文件原样保留，绝不删改。
 */
export function importLegacySessions({ roots, daemonSessionStore, log = () => {} }) {
  if (!daemonSessionStore || roots.length === 0) {return false}
  if (fs.existsSync(daemonSessionStore)) {return false}

  const storeKey = `webcode.bridgeSessions.${computeWorkspaceId(roots[0])}`
  const merged = []
  const seenTokens = new Set()
  for (const root of roots) {
    const legacyPath = path.join(root, '.webcode', 'bridge-sessions.json')
    const parsed = readJsonFile(legacyPath)
    const list = parsed?.[`webcode.bridgeSessions.${computeWorkspaceId(root)}`]
    if (!Array.isArray(list)) {continue}
    for (const record of list) {
      if (typeof record?.token !== 'string' || seenTokens.has(record.token)) {continue}
      seenTokens.add(record.token)
      merged.push(record.allowedRoots || record.primaryRoot
        ? { ...record }
        : { ...record, primaryRoot: root, allowedRoots: [root] })
    }
  }
  if (merged.length === 0) {return false}
  writeJsonAtomic(daemonSessionStore, { [storeKey]: merged })
  log(`📥 已从 ${roots.length} 个根的旧会话表只读导入 ${merged.length} 条会话 → ${daemonSessionStore}（原文件保留）。`)
  return true
}

/**
 * 创建单 daemon 控制器（与 createGatewayPool 同形：{ sync, status, stop }）。
 *
 * @param {object} deps
 * @param {object} deps.config 插件配置（含 mountDefault）
 * @param {(spec: object) => object} deps.spawn ctx.subprocess.spawn 同形
 * @param {(path: string, port: number) => Promise<{status:number, body:string}>} deps.httpGet
 * @param {(line: string) => void} deps.log
 * @param {string} deps.sessionStorePath daemon 独立会话文件路径
 */
export function createWebcodeDaemon(deps) {
  const { config, spawn, httpGet, log, sessionStorePath } = deps
  const base = config.port ?? DEFAULTS.port
  const maxGateways = config.maxGateways ?? POOL_DEFAULTS.maxGateways
  let manager = null
  let activeRoots = []
  let activeFingerprint = ''
  let syncChain = Promise.resolve()
  let stopped = false
  let stopPromise = null

  async function allocatePort(roots) {
    for (const port of candidatePorts(base)) {
      const probe = await probeGateway(httpGet, port)
      if (probe.state === PORT_STATE.FOREIGN) {continue}
      if (probe.state === PORT_STATE.WEBCODE && !shouldAdoptDaemon(probe.payload, roots)) {
        log(`⏭ 端口 ${port} 已有 webcode 网关但未覆盖全部许可根，不 adopt，顺延。`)
        continue
      }
      return port
    }
    return null
  }

  async function syncInternal(roots) {
    if (stopped) {return status()}
    const bounded = normalizeRoots(roots).slice(0, maxGateways)
    const wanted = dedupeBasenameRoots(bounded, log)
    const fingerprint = wanted.map(root => normalizeRoot(root)).join('\n')
    if (manager && fingerprint === activeFingerprint) {return status()}

    if (manager) {
      await manager.stop()
      manager = null
    }
    activeRoots = wanted
    activeFingerprint = fingerprint
    if (wanted.length === 0) {return status()}

    const port = await allocatePort(wanted)
    if (stopped) {return status()}
    if (port === null) {
      log(`❌ 端口 ${POOL_DEFAULTS.portMin}–${POOL_DEFAULTS.portMax} 无可用口，单 daemon 未拉起。`)
      return status()
    }
    const daemonConfig = {
      ...config,
      port,
      workspaceRoots: wanted,
      sessionStore: sessionStorePath,
      extraEnv: {
        ...config.extraEnv,
        WEBCODE_MOUNT_DEFAULT: config.mountDefault ?? 'primary',
      },
    }
    manager = createGatewayManager({
      config: daemonConfig,
      spawn,
      httpGet,
      log,
      shouldAdopt: payload => shouldAdoptDaemon(payload, wanted),
    })
    log(`▶ 单 daemon 模式：${wanted.length} 根 → 端口 ${port}，拉起/采用网关…`)
    const current = manager
    await current.start()
    if (stopped) {await current.stop()}
    return status()
  }

  function sync(roots) {
    const run = syncChain.then(() => syncInternal(roots))
    syncChain = run.catch(() => {})
    return run
  }

  function status() {
    const port = manager?.status().port ?? base
    return {
      gateways: manager
        ? [{ root: activeRoots[0] ?? null, roots: [...activeRoots], ...manager.status() }]
        : [],
      port,
    }
  }

  function stop() {
    if (stopPromise) {return stopPromise}
    // 先同步置 stopped 阻断 allocatePort / start 空窗后的续体再拉起，避免 HMR 卸载后产生无主 daemon。
    stopped = true
    const inflightStop = manager?.stop() ?? Promise.resolve()
    stopPromise = Promise.all([inflightStop, syncChain.catch(() => {})]).then(async () => {
      const current = manager
      manager = null
      await current?.stop()
    })
    return stopPromise
  }

  return { sync, status, stop }
}
