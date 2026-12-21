// 多根网关池核心（纯 Node，零 dsh 依赖，全部外部效果注入）。
//
// 职责：把「单网关单工作区」扩展为「每工作区根一个网关进程」——
// 根归一去重 → 端口分配（持久化，重启后同根同端口）→ 每根一个 manager
// （复用 manager.js 全部语义：adopt 不杀别人进程、看护重启、失败不 throw）
// → sync() 调和目标根集合（新根 spawn/adopt，消失根 stop）。
//
// 端口池事实（浏览器扩展只扫 34567–34576，共 10 个口）：
//   - config.port 为基口（主根优先落基口，兼容单根现状）
//   - 映射持久化到 <eventDataDir>/gateway-ports.json（原子写：临时文件 + rename）
//   - 候选口被 FOREIGN 占用 → 顺延下一个；被其它根（含已停用根）的持久化映射
//     保留 → 跳过（保「同根同端口」强语义）
//   - 探到健康 webcode 时按 workspaceId 裁决（P0 去重，dsh 侧复算 md5 与
//     webcode createWorkspaceId 同算法）：同 workspaceId → adopt 该口（VS Code
//     已拉起的同工作区网关不重复 spawn）；异 workspaceId → 跳过不 adopt，不把
//     别人的网关当自己的
//   - 超过 maxGateways（默认 10）有界丢弃并日志明示
//
// spool 共享安全性（施工前实证）：webcode 侧 eventStream.ts 的 spool 文件名为
// `${gatewayInstanceId}.jsonl`，instanceId 每进程 randomUUID——多网关共用一个
// spool 目录不会互相覆盖，故本池不按根隔离 spool（注入同一 WEBCODE_EVENT_SPOOL_DIR）。

import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createGatewayManager, DEFAULTS, probeGateway, PORT_STATE } from './manager.js'
import { WORKSPACE_ID_HASH, WORKSPACE_ID_HEX_CHARS, WORKSPACE_ID_EMPTY } from './protocol.contract.js'

/** 池默认参数。端口范围是浏览器扩展的硬约束（只扫 34567–34576）。 */
export const POOL_DEFAULTS = {
  portMin: 34567,
  portMax: 34576,
  /** 网关数上限（与端口数一致）；config.maxGateways 可覆盖，但端口耗尽仍是硬顶。 */
  maxGateways: 10,
  /** 端口映射文件名（落 <eventDataDir>/ 下）。 */
  portsFileName: 'gateway-ports.json',
}

/**
 * 根归一化（仅作去重键，不改写传给子进程的原始路径）：
 * win32 大小写不敏感、统一分隔符为 \、折叠重复分隔符、去尾斜杠（盘符根保留）；
 * posix 折叠重复 /、去尾斜杠（根 / 保留）。
 */
export function normalizeRoot(root, platform = process.platform) {
  const raw = String(root ?? '').trim()
  if (raw === '') {return ''}
  if (platform === 'win32') {
    let p = raw.replace(/\//g, '\\')
    // UNC 前缀（\\server\share）折叠重复分隔符时保留，否则语义改变。
    const unc = p.startsWith('\\\\') ? '\\\\' : ''
    p = unc + p.slice(unc.length).replace(/\\{2,}/g, '\\')
    p = p.replace(/\\+$/, '')
    if (/^[A-Za-z]:$/.test(p)) {p += '\\'}
    return p.toLowerCase()
  }
  const p = raw.replace(/\/{2,}/g, '/').replace(/\/+$/, '')
  return p === '' ? '/' : p
}

/**
 * 归一去重：保持首次出现顺序（首根=主根语义），返回去重后的原始路径（trim 后）。
 */
export function normalizeRoots(roots, platform = process.platform) {
  const seen = new Set()
  const result = []
  for (const root of roots ?? []) {
    const key = normalizeRoot(root, platform)
    if (key === '' || seen.has(key)) {continue}
    seen.add(key)
    result.push(String(root).trim())
  }
  return result
}

/**
 * 工作区 ID（跨仓契约：与 webcode bridgeRoute.ts createWorkspaceId 同算法）。
 * dsh 侧复算它，才能在拉起前发现「同工作区已有健康网关」（如 VS Code 已拉起），
 * 进而 adopt 而非重复 spawn（plans/webcode-dsh-first-class-2026-12-09.md P0）。
 */
export function computeWorkspaceId(root) {
  const normalized = String(root ?? '').trim()
  if (normalized === '') {return WORKSPACE_ID_EMPTY}
  return createHash(WORKSPACE_ID_HASH).update(normalized).digest('hex').substring(0, WORKSPACE_ID_HEX_CHARS)
}

/**
 * 目标 workspaceId 匹配集：原样 + win32 小写变体（VS Code 侧 workspaceId 来自
 * vscode.workspaceFolders 原始大小写，dsh 配置路径大小写可能不同；md5 无法事后
 * 折大小写，故两变体都接受）。最坏情况只是回退为「跳过不 adopt」= 改造前行为。
 */
export function workspaceIdVariants(root) {
  const ids = new Set([computeWorkspaceId(root)])
  if (process.platform === 'win32') {ids.add(computeWorkspaceId(String(root).trim().toLowerCase()))}
  return ids
}

/** 候选端口序列：从基口升到顶，再绕回下界补到基口之前；基口在扫描段外时基口优先、扫描段顺延。 */
export function candidatePorts(base) {
  if (base >= POOL_DEFAULTS.portMin && base <= POOL_DEFAULTS.portMax) {
    const ports = []
    for (let port = base; port <= POOL_DEFAULTS.portMax; port += 1) {ports.push(port)}
    for (let port = POOL_DEFAULTS.portMin; port < base; port += 1) {ports.push(port)}
    return ports
  }
  // 扫描段外的基口（调试/打桩形态，等价单网关时代的 config.port 原样语义）。
  const ports = [base]
  for (let port = POOL_DEFAULTS.portMin; port <= POOL_DEFAULTS.portMax; port += 1) {ports.push(port)}
  return ports
}

/** 读端口映射；文件缺席/损坏按空映射重建（不阻断激活）。 */
function loadPortsMap(portsFile, log) {
  if (!portsFile) {return new Map()}
  let parsed
  try {
    parsed = JSON.parse(fs.readFileSync(portsFile, 'utf8'))
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      log(`⚠️ 端口映射文件不可读，按空映射重建：${error instanceof Error ? error.message : String(error)}`)
    }
    return new Map()
  }
  const map = new Map()
  for (const [key, port] of Object.entries(parsed?.ports ?? {})) {
    if (typeof key === 'string' && Number.isInteger(port)
      && port >= POOL_DEFAULTS.portMin && port <= POOL_DEFAULTS.portMax) {
      map.set(key, port)
    }
  }
  return map
}

/** 原子写端口映射：临时文件 + rename（防半写状态被下次启动读到）。 */
function savePortsMap(portsFile, map, log) {
  if (!portsFile) {return}
  try {
    fs.mkdirSync(path.dirname(portsFile), { recursive: true })
    const tmp = `${portsFile}.tmp-${process.pid}`
    fs.writeFileSync(tmp, `${JSON.stringify({ version: 1, ports: Object.fromEntries(map) }, null, 2)}\n`, 'utf8')
    fs.renameSync(tmp, portsFile)
  } catch (error) {
    log(`⚠️ 端口映射写入失败（不影响本次运行）：${error instanceof Error ? error.message : String(error)}`)
  }
}

/**
 * 创建网关池。
 *
 * @param {object} deps
 * @param {object} deps.config 插件配置（port/workspaceRoots/sessionStore/extraEnv/...）
 * @param {(spec: object) => object} deps.spawn ctx.subprocess.spawn 同形
 * @param {(path: string, port: number) => Promise<{status:number, body:string}>} deps.httpGet
 * @param {(line: string) => void} deps.log
 * @param {string} [deps.portsFile] 端口映射持久化路径；空 = 仅内存（不持久化）
 */
export function createGatewayPool(deps) {
  const { config, spawn, httpGet, log, portsFile = '' } = deps
  const maxGateways = config.maxGateways ?? POOL_DEFAULTS.maxGateways
  const base = config.port ?? DEFAULTS.port
  /** @type {Map<string, {root: string, port: number|null, manager: object|null, error: string|null}>} 归一键 → 网关条目 */
  const entries = new Map()
  const portsMap = loadPortsMap(portsFile, log)
  /** 主根归一键（最近一次 sync 的首根）；status().port 兼容字段取它的端口。 */
  let primaryKey = null
  let sessionStoreWarned = false
  // sync 串行化：激活自动 sync 与手动 sync() 并发时，端口探测/分配不允许交错。
  let syncChain = Promise.resolve()

  /** 记录映射并落盘；容量满时淘汰最老的非活跃条目（映射体积有界）。 */
  function rememberPort(key, port) {
    if (portsMap.get(key) === port) {return}
    if (!portsMap.has(key) && portsMap.size >= maxGateways) {
      for (const staleKey of portsMap.keys()) {
        if (!entries.has(staleKey)) {
          portsMap.delete(staleKey)
          break
        }
      }
    }
    portsMap.set(key, port)
    savePortsMap(portsFile, portsMap, log)
  }

  /**
   * 为根分配端口：持久化映射优先；FOREIGN 顺延；在池占用与其它根的保留口跳过；
   * 非本根持久化口上的健康 webcode 不 adopt（无法核实 workspaceId，见文件头）。
   * 返回 null = 范围内无可用口。
   */
  async function allocatePort(key, targetIds) {
    const inUse = new Set()
    for (const entry of entries.values()) {
      if (entry.port !== null) {inUse.add(entry.port)}
    }
    const reservedByOthers = new Set()
    for (const [otherKey, port] of portsMap) {
      if (otherKey !== key) {reservedByOthers.add(port)}
    }
    const persisted = portsMap.get(key)
    const candidates = candidatePorts(base)
    if (persisted !== undefined && candidates.includes(persisted)) {
      candidates.splice(candidates.indexOf(persisted), 1)
      candidates.unshift(persisted)
    }
    for (const port of candidates) {
      if (inUse.has(port) || reservedByOthers.has(port)) {continue}
      const probe = await probeGateway(httpGet, port)
      if (probe.state === PORT_STATE.FOREIGN) {continue}
      if (probe.state === PORT_STATE.WEBCODE) {
        // workspaceId 去重（P0）：同工作区已有健康网关（VS Code 拉起的也算）→ adopt
        // 该口，不重复 spawn。不同 workspaceId 一律不 adopt（他根/别人进程）。
        if (targetIds.has(probe.payload?.workspaceId)) {
          log(`♻ 端口 ${port} 已有同 workspaceId 的健康网关（${port === persisted ? '本根映射口' : '非映射口'}），adopt 不重复拉起。`)
          return port
        }
        if (port !== persisted) {
          log(`⏭ 端口 ${port} 已有健康 webcode 网关但 workspaceId 不符（别人的工作区），不 adopt，顺延。`)
        }
        continue
      }
      return port
    }
    return null
  }

  async function syncInternal(roots) {
    const wanted = normalizeRoots(roots)
    if (wanted.length > maxGateways) {
      log(`⚠️ 工作区根 ${wanted.length} 个超过上限 ${maxGateways}，超出部分丢弃：`
        + wanted.slice(maxGateways).join(', '))
      wanted.length = maxGateways
    }
    primaryKey = wanted.length > 0 ? normalizeRoot(wanted[0]) : primaryKey

    // 多根下 sessionStore 显式值被忽略：单文件无法服务多工作区，
    // 各网关用各根默认 .webcode/bridge-sessions.json（告警只发一次）。
    const multi = wanted.length > 1
    const configuredStore = typeof config.sessionStore === 'string' ? config.sessionStore.trim() : ''
    if (multi && configuredStore !== '' && !sessionStoreWarned) {
      sessionStoreWarned = true
      log(`⚠️ 多根模式（${wanted.length} 根）下忽略 config.sessionStore：各网关使用各根默认 .webcode/bridge-sessions.json。`)
    }

    // 消失根：停止并移出池（adopt 的进程 manager.stop 本就不杀，语义复用）。
    const wantedKeys = new Set(wanted.map(root => normalizeRoot(root)))
    for (const [key, entry] of [...entries]) {
      if (wantedKeys.has(key)) {continue}
      entries.delete(key)
      if (entry.manager) {await entry.manager.stop()}
      log(`⏹ 根已移除，网关收编：${entry.root}（端口 ${entry.port ?? '未分配'}）`)
    }

    // 新根：分配端口 → 建 manager → start（失败不 throw，落 failed 状态）。
    for (const root of wanted) {
      const key = normalizeRoot(root)
      if (entries.has(key)) {continue}
      const port = await allocatePort(key, workspaceIdVariants(root))
      if (port === null) {
        const error = `端口 ${POOL_DEFAULTS.portMin}–${POOL_DEFAULTS.portMax} 无可用口`
          + '（被非 webcode 进程占用或被他根保留），本根未拉起'
        log(`❌ ${error}：${root}`)
        entries.set(key, { root, port: null, manager: null, error })
        continue
      }
      rememberPort(key, port)
      const perRootConfig = {
        ...config,
        port,
        workspaceRoots: [root],
        sessionStore: multi ? '' : config.sessionStore,
      }
      const manager = createGatewayManager({ config: perRootConfig, spawn, httpGet, log })
      entries.set(key, { root, port, manager, error: null })
      log(`▶ 根 ${root} → 端口 ${port}，拉起/采用网关…`)
      await manager.start()
    }
    return status()
  }

  /**
   * 调和目标根集合：新根 spawn/adopt，消失根 stop，已在池的根不动。
   * 串行执行（并发调用排队），返回调和后的状态快照。
   */
  function sync(roots) {
    const run = syncChain.then(() => syncInternal(roots))
    syncChain = run.catch(() => {})
    return run
  }

  /** 池状态：每根一条；port 字段 = 主根端口（兼容单网关时代的读取方）。 */
  function status() {
    const gateways = [...entries.values()].map(entry => (entry.manager
      ? { root: entry.root, ...entry.manager.status() }
      : {
        root: entry.root, port: entry.port, mode: 'failed', ready: false,
        workspaceId: null, error: entry.error, restarts: 0, watching: false,
      }))
    const primary = primaryKey !== null ? entries.get(primaryKey) : undefined
    return {
      gateways,
      port: primary?.port ?? base,
    }
  }

  /** 停全部受管网关（adopt 的不杀，由 manager 语义保证）。 */
  async function stop() {
    for (const entry of entries.values()) {
      if (entry.manager) {await entry.manager.stop()}
    }
    entries.clear()
  }

  return { sync, status, stop }
}
