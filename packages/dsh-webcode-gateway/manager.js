// webcode 网关子进程管理核心（纯 Node，零 dsh 依赖）。
//
// 职责：探测端口 → 决定 adopt/spawn → 拉起 headless → 就绪轮询 → 优雅终止。
// 所有外部效果（spawn、HTTP、计时、日志）经参数注入，因此可纯 Node 单测——
// 与 dsh-session-insight 的 projector.js 同一模式：易错逻辑不碰运行时。
//
// 生命周期语义（与 ctx.subprocess 对齐）：
//   - spawn 的 handle 由调用方（Cordis 插件）持有，dispose 时 terminate + waitForExit
//   - adopt 模式（端口上已有健康 webcode 网关）不 spawn、不 terminate——
//     那是别人的进程（VS Code 扩展或上一次孤儿），无权杀

import { BRIDGE_PROTOCOL_VERSION, PING_PRODUCT_NAME } from './protocol.contract.js'

// 探测守卫（产品名/协议版本）真源在 protocol.contract.js，与 webcode 侧
// shared/branding.json + bridgeProtocol.json 跨仓对齐，test/protocol-gate.mjs 守卫一致。

/** 默认参数。 */
export const DEFAULTS = {
  port: 34567,
  readyTimeoutMs: 15000,
  pollIntervalMs: 250,
  graceMs: 5000,
  stdoutMaxBytes: 65536,
  stderrMaxBytes: 262144,
  stderrSpillBytes: 4194304,
  /**
   * 看护重启退避序列（毫秒）。数组长度即重拉次数上限，天然有界：
   * 网关空闲自停/崩溃 → 1s 后重拉 → 仍挂 → 2s → 仍挂 → 4s → 放弃（mode=failed）。
   */
  restartBackoffMs: [1000, 2000, 4000],
  /**
   * 稳定运行阈值：网关就绪后连续跑过这个时长，说明上一次重启是有效的，
   * 重启预算清零（否则一个长期运行、偶尔空闲自停的网关在三次自停后失去看护）。
   */
  restartStableMs: 60_000,
  /**
   * adopted（采用外部已有网关）时的健康复查间隔。HMR 重载期间新实例可能
   * 短暂采到即将被旧实例回收的网关；若该网关随后消失，需能重新拉起且不被
   * 误当成「已就绪」永久留在 adopted。
   */
  adoptHealthCheckMs: 2000,
}

/** 端口探测结果。 */
export const PORT_STATE = {
  /** 已有健康 webcode 网关在听：采用，不 spawn。 */
  WEBCODE: 'webcode',
  /** 无人监听：可以 spawn。 */
  FREE: 'free',
  /** 有进程监听但不是 webcode（或应答畸形）：不 spawn（必败），报错。 */
  FOREIGN: 'foreign',
}

/**
 * 子进程环境黑名单：这些变量是本机 Claude Code 工具链的（见 ~/.dsh/AGENTS.md），
 * 会毒化 dsh 的 DeepSeek adapter；网关虽不用 LLM，但规则是「spawn node 子进程一律剔除」，
 * 防未来网关内嵌任何读这些变量的组件。
 */
export const CHILD_ENV_BLACKLIST = ['DEEPSEEK_BASE_URL', 'DEEPSEEK_API_KEY']

/**
 * 构造子进程环境：基础环境 + WEBCODE_* 覆盖 + config.extraEnv（桥端点等运行时注入）。
 * 空字符串值跳过（对应 headless 的「未设置」语义）。
 */
export function buildChildEnv(config, baseEnv = process.env) {
  const env = { ...baseEnv }
  for (const key of CHILD_ENV_BLACKLIST) {delete env[key]}
  const set = (key, value) => {
    if (value !== undefined && value !== null && value !== '') {env[key] = String(value)}
  }
  set('WEBCODE_PORT', config.port)
  set('WEBCODE_WORKSPACE_ROOTS', (config.workspaceRoots ?? []).join(process.platform === 'win32' ? ';' : ':'))
  set('WEBCODE_IDLE_TIMEOUT_MINUTES', config.idleTimeoutMinutes)
  set('WEBCODE_PAIRING', config.pairingPolicy)
  set('WEBCODE_SESSION_STORE', config.sessionStore)
  set('WEBCODE_LOG', config.logFile)
  set('WEBCODE_CONFIG', config.configPath)
  for (const [key, value] of Object.entries(config.extraEnv ?? {})) {set(key, value)}
  return env
}

/**
 * 构造 spawn spec（ctx.subprocess 的 SubprocessSpawnSpec 形状）。
 * stdout/stderr 用 collect 模式：日志可被状态面读取，超量落 spill 文件。
 */
export function buildSpawnSpec(config, baseEnv = process.env) {
  const roots = config.workspaceRoots ?? []
  return {
    argv: [process.execPath, joinPath(config.outDir, 'headless.js')],
    cwd: roots[0] ?? config.outDir,
    stdio: {
      stdin: 'ignore',
      stdout: { maxBytes: DEFAULTS.stdoutMaxBytes },
      stderr: { maxBytes: DEFAULTS.stderrMaxBytes, spill: { maxBytes: DEFAULTS.stderrSpillBytes } },
    },
    graceMs: DEFAULTS.graceMs,
    env: buildChildEnv(config, baseEnv),
  }
}

function joinPath(dir, file) {
  return `${dir.replace(/[\\/]+$/, '')}/${file}`
}

/**
 * 探测端口状态。
 * @param {(path: string, port: number) => Promise<{status: number, body: string}>} httpGet
 */
export async function probeGateway(httpGet, port) {
  let response
  try {
    response = await httpGet('/v1/ping', port)
  } catch {
    return { state: PORT_STATE.FREE }
  }
  if (response.status !== 200) {return { state: PORT_STATE.FOREIGN, detail: `status=${response.status}` }}
  try {
    const payload = JSON.parse(response.body)
    if (payload.product === PING_PRODUCT_NAME && payload.bridgeProtocolVersion === BRIDGE_PROTOCOL_VERSION) {
      return { state: PORT_STATE.WEBCODE, payload }
    }
    return { state: PORT_STATE.FOREIGN, detail: `product=${payload.product}` }
  } catch {
    return { state: PORT_STATE.FOREIGN, detail: 'non-JSON 200' }
  }
}

/**
 * 就绪轮询：直到 ping 通、子进程先退、或超时。
 * @param {object} options
 * @param {() => boolean} options.isExited 子进程是否已退出
 * @param {() => string} options.stderrTail 失败时附带的 stderr 尾部
 */
export async function waitReady(httpGet, port, options) {
  const { timeoutMs, intervalMs, isExited, stderrTail } = options
  const started = Date.now()
  for (;;) {
    const probe = await probeGateway(httpGet, port)
    if (probe.state === PORT_STATE.WEBCODE) {return probe.payload}
    if (isExited()) {
      throw new Error(`网关进程在就绪前退出。stderr 尾部：\n${stderrTail()}`)
    }
    if (Date.now() - started > timeoutMs) {
      throw new Error(`网关就绪超时（${timeoutMs}ms）。stderr 尾部：\n${stderrTail()}`)
    }
    await new Promise(resolve => setTimeout(resolve, intervalMs))
  }
}

/**
 * 创建网关管理器。
 *
 * @param {object} deps
 * @param {object} deps.config 插件配置（outDir/port/workspaceRoots/...）
 * @param {(spec: object) => object} deps.spawn ctx.subprocess.spawn 同形
 * @param {(path: string, port: number) => Promise<{status:number, body:string}>} deps.httpGet
 * @param {(line: string) => void} deps.log
 * @param {(payload: object) => boolean} [deps.shouldAdopt] 端口上已有健康 webcode 时的 adopt 守卫；
 *   缺省保持原行为（健康即 adopt）；daemon 模式用于拒绝未覆盖全部许可根的单根网关。
 */
export function createGatewayManager(deps) {
  const { config, spawn, httpGet, log } = deps
  const port = config.port ?? DEFAULTS.port
  const restartBackoffMs = config.restartBackoffMs ?? DEFAULTS.restartBackoffMs
  const restartStableMs = config.restartStableMs ?? DEFAULTS.restartStableMs
  const restartEnabled = config.restartOnExit !== false
  let handle = null
  let mode = 'idle' // idle | adopted | spawned | failed
  let lastError = null
  let readyPayload = null
  let stopping = false
  let exited = false
  let disposed = false
  let restartTimer = null
  let adoptTimer = null
  let restartCount = 0
  let readySince = 0

  const stderrTail = () => {
    if (!handle?.collected?.stderr) {return '(无 stderr 采集)'}
    const read = handle.collected.stderr.readFrom(0)
    return read.text.slice(-2000) || '(stderr 为空)'
  }

  /**
   * 看护重启：仅在「就绪后非预期退出」时触发（退避序列长度即次数上限）。
   * 就绪前退出由 start() 的 waitReady 报失败，不在此重拉——那说明配置/端口有问题，
   * 盲目重拉只会把同一错误重复三遍。
   */
  function scheduleRestart() {
    if (!restartEnabled || disposed) {return}
    if (restartCount >= restartBackoffMs.length) {
      log(`⚠️ 网关已连续意外退出 ${restartBackoffMs.length} 次，停止看护（需人工介入：检查端口/配置）。`)
      return
    }
    const delay = restartBackoffMs[restartCount]
    restartCount += 1
    log(`↻ 网关非预期退出，${delay}ms 后第 ${restartCount}/${restartBackoffMs.length} 次重拉。`)
    restartTimer = setTimeout(() => {
      restartTimer = null
      if (disposed) {return}
      void start().catch((error) => {
        log(`❌ 看护重启异常：${error instanceof Error ? error.message : String(error)}`)
      })
    }, delay)
  }

  async function start() {
    if (mode === 'adopted' || mode === 'spawned') {return status()}
    const probe = await probeGateway(httpGet, port)
    if (probe.state === PORT_STATE.WEBCODE) {
      if (deps.shouldAdopt && !deps.shouldAdopt(probe.payload)) {
        mode = 'failed'
        lastError = `端口 ${port} 上的 webcode 网关不满足 adopt 条件（许可根覆盖不符），不重复拉起也不接管。`
        log(`⏭ ${lastError}`)
        return status()
      }
      mode = 'adopted'
      readyPayload = probe.payload
      log(`端口 ${port} 已有健康 webcode 网关（instanceId=${probe.payload.gatewayInstanceId ?? '未知'}），采用而不重复拉起。`)
      scheduleAdoptHealthCheck()
      return status()
    }
    if (probe.state === PORT_STATE.FOREIGN) {
      mode = 'failed'
      lastError = `端口 ${port} 被非 webcode 进程占用（${probe.detail}），不拉起。`
      log(`❌ ${lastError}`)
      return status()
    }

    const spec = buildSpawnSpec(config)
    log(`拉起 headless 网关：${spec.argv.join(' ')}（cwd=${spec.cwd}）`)
    handle = spawn(spec)
    exited = false
    readySince = 0
    handle.done.then((outcome) => {
      exited = true
      // 正常停止（dispose/主动 stop）、adopt 模式、以及看护已放弃后的迟到退出都不能触发重拉。
      if (stopping || disposed || mode === 'adopted') {return}
      const wasReady = mode === 'spawned'
      const uptime = readySince > 0 ? Date.now() - readySince : 0
      // 跑够稳定时长再挂 = 新一轮故障，重置预算；否则算同一轮连续失败。
      if (wasReady && uptime >= restartStableMs) {restartCount = 0}
      mode = 'failed'
      lastError = `网关进程退出：exitCode=${outcome.exitCode} signal=${outcome.signal}`
      log(`⚠️ ${lastError}`)
      // 就绪前退出交给 start() 的 waitReady 报错；这里只对「跑起来又挂/空闲自停」重拉。
      if (wasReady) {scheduleRestart()}
    }).catch(() => {})

    try {
      readyPayload = await waitReady(httpGet, port, {
        timeoutMs: config.readyTimeoutMs ?? DEFAULTS.readyTimeoutMs,
        intervalMs: DEFAULTS.pollIntervalMs,
        isExited: () => exited,
        stderrTail,
      })
      mode = 'spawned'
      readySince = Date.now()
      log(`✅ 网关就绪：http://127.0.0.1:${port} workspaceId=${readyPayload.workspaceId}`)
    } catch (error) {
      mode = 'failed'
      lastError = error instanceof Error ? error.message : String(error)
      log(`❌ ${lastError}`)
      await terminateChild()
    }
    return status()
  }

  /**
   * 终止当前受管子进程（不改变看护开关）。
   * 与公开 stop() 分开：启动失败路径只收当前子进程，不能顺手关掉看护。
   */
  async function terminateChild() {
    if (!handle) {return}
    const current = handle
    handle = null
    stopping = true
    try {
      current.terminate()
      await current.waitForExit()
    } catch (error) {
      log(`终止网关进程时出错：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      stopping = false
    }
    // failed 保留：状态面要能看到错误原因；start 允许从 failed 重试。
    if (mode === 'spawned') {mode = 'idle'}
  }

  async function stop() {
    disposed = true
    if (adoptTimer !== null) {
      clearInterval(adoptTimer)
      adoptTimer = null
    }
    if (restartTimer !== null) {
      clearTimeout(restartTimer)
      restartTimer = null
    }
    await terminateChild()
  }

  function scheduleAdoptHealthCheck() {
    if (adoptTimer !== null || disposed || mode !== 'adopted') {return}
    const interval = config.adoptHealthCheckMs ?? DEFAULTS.adoptHealthCheckMs
    adoptTimer = setInterval(() => { void checkAdoptedGateway() }, interval)
    adoptTimer.unref?.()
  }

  async function checkAdoptedGateway() {
    if (disposed || mode !== 'adopted') {return}
    const probe = await probeGateway(httpGet, port)
    if (disposed || mode !== 'adopted') {return}
    if (probe.state === PORT_STATE.WEBCODE) {return}
    if (adoptTimer !== null) {
      clearInterval(adoptTimer)
      adoptTimer = null
    }
    log(`↻ 采用的网关已不可用（${probe.state}），重新探测并尝试拉起。`)
    mode = 'idle'
    readyPayload = null
    try {
      await start()
    } catch (error) {
      log(`❌ 采用的网关失联后重启异常：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  function status() {
    return {
      mode,
      port,
      ready: mode === 'adopted' || mode === 'spawned',
      workspaceId: readyPayload?.workspaceId ?? null,
      error: lastError,
      /** 看护重启次数（本轮连续失败计数，稳定运行后清零）。 */
      restarts: restartCount,
      /** 看护是否还生效（dispose 后为 false）。 */
      watching: restartEnabled && !disposed,
    }
  }

  return { start, stop, status }
}
