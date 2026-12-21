// 配对审批桥·插件侧核心（S3）：loopback HTTP 端点 + 一次性 nonce + 超时兜底拒绝。
// S4 起同一 loopback 服务器再承载事件入库端点（/v1/events）：网关进程 POST 事件批，
// 插件是库的唯一写者（库见 eventStore.js）。
//
// 纯 Node 可单测：人机确认（ask）与日志注入，本文件不碰 Cordis。
// 与 manager.js 同一模式：易错逻辑（并发、重放、超时竞态、载荷上限）不碰运行时。
//
// 安全语义（T15 的对策，全部硬要求）：
//   - 仅绑 127.0.0.1；端点不鉴权，但批准权在 ask（dsh UI 人工确认），
//     本端点只负责「问一次、答一次」，攻击者直接 POST 也只会触发一次人工弹窗
//   - nonce 一次性消费：pending 或 consumed 中出现的 nonce 直接 403 replay，
//     批准仅当次有效（对齐 bridge code 单次消费语义）
//   - 默认拒绝：ask 抛错（NO_PROVIDER/无活会话）、超时、关闭中 = approved:false
//   - 并发询问按 nonce 隔离，互不串扰；各自独立超时
//   - 事件端点要求每次激活随机生成的写入令牌（防本机其它进程伪造入库），
//     请求体有硬上限（批量事件不应是 streaming 场景）

import http from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'

import {
  CONFIRM_PATH,
  EVENTS_PATH,
  EVENT_SCHEMA_VERSION,
  EVENT_TOKEN_HEADER,
  MAX_BATCH_EVENTS,
  MAX_EVENT_TOKEN_LENGTH,
  MAX_EVENTS_BODY_BYTES,
  PAIRING_BRIDGE_TIMEOUT_MS,
} from './protocol.contract.js'

// 跨仓对齐值（超时/上限/端点/令牌头/schema 版本）真源在 protocol.contract.js；
// 本模块只保留 dsh 侧私有参数（询问体/nonce 窗口等），test/protocol-gate.mjs 守卫一致。

/** 桥默认参数。 */
export const BRIDGE_DEFAULTS = {
  /** 人机确认等待上限；与网关侧 WEBCODE_PAIRING_BRIDGE_TIMEOUT_MS 默认一致，两侧取小生效。 */
  timeoutMs: PAIRING_BRIDGE_TIMEOUT_MS,
  /** 询问体上限：只有四个短字段，超过即畸形。 */
  maxBodyBytes: 16 * 1024,
  /** 已消费 nonce 的保留上限（FIFO 淘汰）；防内存无界，窗口远大于重放尝试频率。 */
  consumedCap: 1024,
  /** nonce 长度上限（UUID 36 字符，留余量）。 */
  maxNonceLength: 128,
  /** 事件批请求体上限（与网关侧 SINK_MAX_BODY_BYTES 一致）。 */
  maxEventsBodyBytes: MAX_EVENTS_BODY_BYTES,
  /** 事件批内事件数上限（与网关侧 SINK_MAX_BATCH_EVENTS 一致）。 */
  maxBatchEvents: MAX_BATCH_EVENTS,
  /** 写入令牌长度上限。 */
  maxEventTokenLength: MAX_EVENT_TOKEN_LENGTH,
}

export { CONFIRM_PATH, EVENTS_PATH }

/** 每次插件激活生成的事件写入令牌（16 字节随机 hex）。 */
export function createEventToken() {
  return randomBytes(16).toString('hex')
}

function tokensEqual(provided, expected) {
  if (typeof provided !== 'string' || provided.length === 0 || provided.length > BRIDGE_DEFAULTS.maxEventTokenLength) {
    return false
  }
  const left = Buffer.from(provided, 'utf8')
  const right = Buffer.from(expected, 'utf8')
  return left.length === right.length && timingSafeEqual(left, right)
}

/** 读请求体；超过上限时排空但不再累积，等请求结束回 413（不回 reset，调用方可读错误码）。 */
function readBody(req, maxBytes) {
  return new Promise((resolve) => {
    let body = ''
    let size = 0
    let tooLarge = false
    req.setEncoding('utf8')
    req.on('data', (chunk) => {
      if (tooLarge) {
        return
      }
      size += Buffer.byteLength(chunk, 'utf8')
      if (size > maxBytes) {
        tooLarge = true
        body = ''
        return
      }
      body += chunk
    })
    req.on('end', () => resolve(tooLarge ? null : body))
    req.on('error', () => resolve(null))
  })
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  res.end(body)
}

function isNonEmptyString(value, maxLength) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLength
}

/**
 * 创建审批/事件桥服务器。
 *
 * @param {object} deps
 * @param {(prompt: {nonce: string, siteName: string, requestOrigin: string, workspaceName: string, workspaceRoot?: string, allowedRoots?: string[], agentPreset?: string, agentPresetName?: string}, signal: AbortSignal) => Promise<boolean>} deps.ask
 *   人机确认：resolve true=批准；false 或抛错=拒绝。signal 在超时/关桥时 abort。
 * @param {(line: string) => void} deps.log
 * @param {number} [deps.timeoutMs]
 * @param {string} [deps.eventToken] 事件端点写入令牌；缺省时事件端点回 503（S4 未接线）
 * @param {(batch: object) => Promise<{accepted?: number}>} [deps.onEvents]
 *   事件批写入器（eventStore.ingestBatch）；抛 invalid-batch = 400，其它 = 503。
 */
export function createPairingBridge(deps) {
  const { ask, log, onEvents, eventToken, hostBridgeHandler } = deps
  const timeoutMs = deps.timeoutMs ?? BRIDGE_DEFAULTS.timeoutMs
  /** @type {Map<string, AbortController>} nonce → 进行中询问 */
  const pending = new Map()
  /** @type {Set<string>} 已消费的 nonce（含已批准/已拒绝/已超时），FIFO 淘汰 */
  const consumed = new Set()
  let closing = false

  function rememberConsumed(nonce) {
    consumed.add(nonce)
    if (consumed.size > BRIDGE_DEFAULTS.consumedCap) {
      const oldest = consumed.values().next().value
      consumed.delete(oldest)
    }
  }

  async function handleConfirm(req, res) {
    let body = ''
    let tooLarge = false
    req.setEncoding('utf8')
    req.on('data', (chunk) => {
      body += chunk
      if (body.length > BRIDGE_DEFAULTS.maxBodyBytes) {
        tooLarge = true
        req.destroy()
      }
    })
    req.on('end', () => {
      void (async () => {
        if (tooLarge) {return sendJson(res, 400, { approved: false, error: 'invalid-request' })}
        let parsed
        try {
          parsed = JSON.parse(body)
        } catch {
          return sendJson(res, 400, { approved: false, error: 'invalid-request' })
        }
        const { nonce, siteName, requestOrigin, workspaceName, workspaceRoot, allowedRoots, agentPreset, agentPresetName } = parsed ?? {}
        if (!isNonEmptyString(nonce, BRIDGE_DEFAULTS.maxNonceLength)
          || !isNonEmptyString(siteName, 256)
          || !isNonEmptyString(requestOrigin, 512)
          || !isNonEmptyString(workspaceName, 256)) {
          return sendJson(res, 400, { approved: false, error: 'invalid-request' })
        }
        if (workspaceRoot !== undefined && !isNonEmptyString(workspaceRoot, 1024)) {
          return sendJson(res, 400, { approved: false, error: 'invalid-request' })
        }
        if (allowedRoots !== undefined
          && (!Array.isArray(allowedRoots)
            || allowedRoots.length > 32
            || !allowedRoots.every(root => isNonEmptyString(root, 1024)))) {
          return sendJson(res, 400, { approved: false, error: 'invalid-request' })
        }
        if (agentPreset !== undefined && !isNonEmptyString(agentPreset, 120)) {
          return sendJson(res, 400, { approved: false, error: 'invalid-request' })
        }
        if (agentPresetName !== undefined && !isNonEmptyString(agentPresetName, 160)) {
          return sendJson(res, 400, { approved: false, error: 'invalid-request' })
        }
        if (closing) {
          return sendJson(res, 200, { approved: false, reason: '桥正在关闭' })
        }
        if (pending.has(nonce) || consumed.has(nonce)) {
          log(`⛔ 配对询问重放被拒绝：nonce=${nonce}`)
          return sendJson(res, 403, { approved: false, error: 'replay' })
        }

        const controller = new AbortController()
        pending.set(nonce, controller)
        let timer
        try {
          log(`🤝 配对询问：site=${siteName} origin=${requestOrigin} workspace=${workspaceName}，等待 dsh 侧确认…`)
          const prompt = {
            nonce,
            siteName,
            requestOrigin,
            workspaceName,
            ...(workspaceRoot !== undefined ? { workspaceRoot } : {}),
            ...(allowedRoots !== undefined ? { allowedRoots: [...allowedRoots] } : {}),
            ...(agentPreset !== undefined ? { agentPreset } : {}),
            ...(agentPresetName !== undefined ? { agentPresetName } : {}),
          }
          const approved = await Promise.race([
            ask(prompt, controller.signal),
            new Promise((resolve) => {
              timer = setTimeout(() => {
                controller.abort(new Error('pairing bridge timeout'))
                resolve(false)
              }, timeoutMs)
            }),
          ])
          rememberConsumed(nonce)
          log(`🤝 配对询问结果：site=${siteName} → ${approved === true ? '批准' : '拒绝'}`)
          return sendJson(res, 200, { approved: approved === true })
        } catch (error) {
          // ask 抛错（NO_PROVIDER、无活会话、aborted 等）：默认拒绝。
          rememberConsumed(nonce)
          const reason = error instanceof Error ? error.message : String(error)
          log(`🤝 配对询问失败（按拒绝处理）：site=${siteName} → ${reason}`)
          return sendJson(res, 200, { approved: false, reason })
        } finally {
          clearTimeout(timer)
          pending.delete(nonce)
        }
      })()
    })
  }

  /**
   * S4 事件批端点：令牌 → 体上限 → JSON → 形状 → 交给 onEvents 写库。
   * 所有失败都显式回码，网关侧据此重试/降级；已消费的事件批重投是幂等的
   * （eventStore 用主键去重），所以网络层不额外做幂等缓存。
   */
  async function handleEvents(req, res) {
    if (!onEvents || !eventToken) {
      return sendJson(res, 503, { error: 'events-disabled' })
    }
    if (closing) {
      return sendJson(res, 503, { error: 'bridge-closing' })
    }
    if (!tokensEqual(req.headers[EVENT_TOKEN_HEADER], eventToken)) {
      log('⛔ 事件入库被拒绝：写入令牌不匹配')
      return sendJson(res, 401, { error: 'invalid-token' })
    }
    const body = await readBody(req, BRIDGE_DEFAULTS.maxEventsBodyBytes)
    if (body === null) {
      return sendJson(res, 413, { error: 'body-too-large' })
    }
    let batch
    try {
      batch = JSON.parse(body)
    } catch {
      return sendJson(res, 400, { error: 'invalid-json' })
    }
    if (typeof batch !== 'object' || batch === null || batch.v !== EVENT_SCHEMA_VERSION
      || !Array.isArray(batch.events) || batch.events.length > BRIDGE_DEFAULTS.maxBatchEvents) {
      return sendJson(res, 400, { error: 'invalid-batch' })
    }
    try {
      const result = await onEvents(batch)
      if (typeof result?.accepted !== 'number') {
        log('⚠️ 事件写入器未返回 accepted 计数，按整批已接收处理')
      }
      return sendJson(res, 200, { accepted: result?.accepted ?? batch.events.length })
    } catch (error) {
      if (error?.code === 'invalid-batch') {
        return sendJson(res, 400, { error: 'invalid-batch', reason: error.message })
      }
      log(`❌ 事件写入失败（批次 ${batch.events.length} 条）：${error instanceof Error ? error.message : String(error)}`)
      return sendJson(res, 503, { error: 'store-unavailable' })
    }
  }

  function handleRequest(req, res) {
    if (typeof hostBridgeHandler === 'function' && req.url?.startsWith('/v1/host/')) {
      return Promise.resolve(hostBridgeHandler(req, res)).catch((error) => {
        log(`❌ 宿主能力桥异常：${error instanceof Error ? error.message : String(error)}`)
        if (!res.writableEnded) {sendJson(res, 500, { error: 'host-bridge-error' })}
      })
    }
    if (req.method !== 'POST') {
      return sendJson(res, 404, { error: 'not-found' })
    }
    if (req.url === CONFIRM_PATH) {
      return handleConfirm(req, res)
    }
    if (req.url === EVENTS_PATH) {
      return handleEvents(req, res)
    }
    return sendJson(res, 404, { error: 'not-found' })
  }

  const server = http.createServer((req, res) => { void handleRequest(req, res) })

  /** 监听并返回实际端口（port=0 时取系统分配）。仅绑 loopback。 */
  function listen(port = 0) {
    return new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, '127.0.0.1', () => resolve(server.address().port))
    })
  }

  /** 关桥：中止全部进行中询问（它们的应答路径会以拒绝收尾），再关监听。 */
  async function close() {
    closing = true
    for (const controller of pending.values()) {
      controller.abort(new Error('pairing bridge closing'))
    }
    if (!server.listening) {return}
    await new Promise((resolve) => server.close(() => resolve()))
  }

  return {
    listen,
    close,
    handleRequest,
    /** 测试/状态面用：进行中与已消费计数。 */
    stats: () => ({ pending: pending.size, consumed: consumed.size }),
  }
}
