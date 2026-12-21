// 宿主能力桥·插件侧核心（纯 Node，零 Cordis 依赖）。
//
// 与 pairingBridge / eventStore 同一模式：挂载在既有 loopback 服务器上，把
// /v1/host/context、/v1/host/tools、/v1/host/execute 委托给注入的 DSH 能力函数。
//
// 安全语义（硬要求）：
//   - 仅由 pairingBridge 的 127.0.0.1 服务器挂载，不独立开端口；
//   - 每次插件激活生成随机 hostToken，请求头 x-webcode-host-token 必须匹配
//     （timingSafeEqual），否则 401——本机匿名进程/网页绝不能借桥执行工具；
//   - 请求体上限 HOST_MAX_BODY_BYTES，单次调用超时 HOST_TIMEOUT_MS；
//   - 工具路径先经 hostToolAdapter 在会话授权根内解析，拒绝越界后再进 DSH。
//   - 返回的 ToolResult 带统一 success 标志（quiet 的最终格式化仍在 webcode 扩展侧）。

import { timingSafeEqual } from 'node:crypto'
import {
  HOST_CONTEXT_PATH,
  HOST_EXECUTE_PATH,
  HOST_MAX_BODY_BYTES,
  HOST_TIMEOUT_MS,
  HOST_TOKEN_HEADER,
  HOST_TOOLS_PATH,
  MAX_EVENT_TOKEN_LENGTH,
} from './protocol.contract.js'
import { applyReadPostProcess, planWebcodeToolCall } from './hostToolAdapter.js'

/** 宿主能力桥默认参数（值与 protocol.contract.js 对齐）。 */
export const HOST_BRIDGE_DEFAULTS = Object.freeze({
  maxBodyBytes: HOST_MAX_BODY_BYTES,
  timeoutMs: HOST_TIMEOUT_MS,
  maxTokenLength: MAX_EVENT_TOKEN_LENGTH,
})

export { HOST_CONTEXT_PATH, HOST_EXECUTE_PATH, HOST_TOOLS_PATH }

function tokensEqual(provided, expected) {
  if (typeof provided !== 'string' || provided.length === 0 || provided.length > HOST_BRIDGE_DEFAULTS.maxTokenLength) {
    return false
  }
  if (typeof expected !== 'string' || expected.length === 0 || expected.length > HOST_BRIDGE_DEFAULTS.maxTokenLength) {
    return false
  }
  const left = Buffer.from(provided, 'utf8')
  const right = Buffer.from(expected, 'utf8')
  return left.length === right.length && timingSafeEqual(left, right)
}

function readBody(req, maxBytes) {
  return new Promise((resolve) => {
    let body = ''
    let size = 0
    let tooLarge = false
    req.setEncoding('utf8')
    req.on('data', (chunk) => {
      if (tooLarge) {return}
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

function parseScope(body) {
  const roots = Array.isArray(body?.roots)
    ? body.roots.filter(root => typeof root === 'string' && root.trim() !== '').slice(0, 32)
    : []
  const primaryRoot = typeof body?.primaryRoot === 'string' && body.primaryRoot.trim() !== ''
    ? body.primaryRoot
    : roots[0] ?? null
  const agentPreset = typeof body?.agentPreset === 'string' && body.agentPreset.trim() !== ''
    ? body.agentPreset.trim().slice(0, 120)
    : undefined
  return { roots, primaryRoot, ...(agentPreset ? { agentPreset } : {}) }
}

function toolTextResult(text, isError = false) {
  return { content: [{ type: 'text', text: String(text ?? '') }], isError, success: !isError }
}

function collectText(blocks) {
  if (!Array.isArray(blocks)) {return ''}
  return blocks.filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n')
}

function buildUnifiedPreview(filePath, edits) {
  return edits.map(edit => [
    `--- a/${filePath}`,
    `+++ b/${filePath}`,
    `-${edit.old_string}`,
    `+${edit.new_string}`,
  ].join('\n')).join('\n')
}

/**
 * 创建宿主能力桥处理器。
 * @param {object} deps
 * @param {string} deps.hostToken 每次激活随机生成的令牌
 * @param {(scope: object) => Promise<object>} deps.contextProvider 返回 { rulesMarkdown, skillsSection, sections }
 * @param {(scope: object) => Promise<object[]>} deps.toolLister 返回 DSH 可用工具 schema 摘要
 * @param {(name: string, parameters: object, options: { signal: AbortSignal, agentPreset?: string }) => Promise<{text: string, isError?: boolean}>} deps.executeNative 执行单个 DSH 原生工具
 * @param {(line: string) => void} deps.log
 */
export function createHostBridgeHandler(deps) {
  const { hostToken, contextProvider, toolLister, executeNative, log } = deps

  async function handleContext(req, res) {
    const body = await readBody(req, HOST_BRIDGE_DEFAULTS.maxBodyBytes)
    if (body === null) {return sendJson(res, 413, { error: 'body-too-large' })}
    if (!contextProvider) {return sendJson(res, 503, { error: 'context-unavailable' })}
    const scope = parseScope(JSON.parse(body))
    try {
      const result = await contextProvider(scope)
      return sendJson(res, 200, result ?? {})
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      log(`⚠️ 宿主上下文拉取失败：${reason}`)
      return sendJson(res, 503, { error: 'context-unavailable', reason })
    }
  }

  async function handleTools(req, res) {
    const body = await readBody(req, HOST_BRIDGE_DEFAULTS.maxBodyBytes)
    if (body === null) {return sendJson(res, 413, { error: 'body-too-large' })}
    const scope = parseScope(JSON.parse(body))
    try {
      const tools = toolLister ? await toolLister(scope) : []
      return sendJson(res, 200, { tools: Array.isArray(tools) ? tools : [] })
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      log(`⚠️ 宿主工具清单拉取失败：${reason}`)
      return sendJson(res, 503, { error: 'tools-unavailable', reason })
    }
  }

  async function runDryRunEdit(plan, execOptions) {
    const readResult = await executeNative('read', { file_path: plan.filePath }, execOptions)
    if (readResult.isError) {return readResult}
    const original = readResult.text
    const missing = plan.edits.filter(edit => !original.includes(edit.old_string))
    if (missing.length > 0) {
      return toolTextResult(`dryRun: ${missing.length} edit(s) could not find exact old_string in ${plan.filePath}.`, true)
    }
    return toolTextResult(`dryRun: ${plan.edits.length} edit(s) matched. Preview:\n${buildUnifiedPreview(plan.filePath, plan.edits)}`)
  }

  async function runEditSequence(plan, execOptions) {
    const outputs = []
    for (let index = 0; index < plan.calls.length; index += 1) {
      const call = plan.calls[index]
      const outcome = await executeNative(call.name, call.parameters, execOptions)
      if (outcome.isError) {
        outputs.push(`edit_file edit #${index + 1} failed: ${outcome.text}`)
        return toolTextResult(outputs.join('\n'), true)
      }
      outputs.push(`edit_file edit #${index + 1} applied.`)
    }
    return toolTextResult(outputs.join('\n'))
  }

  async function executeBridgedTool(payload, signal) {
    const plan = planWebcodeToolCall(payload.name, payload.arguments ?? {}, {
      primaryRoot: payload.primaryRoot ?? payload.roots?.[0] ?? null,
      allowedRoots: Array.isArray(payload.roots) ? payload.roots : [],
    })
    if (plan.error) {return toolTextResult(plan.error, true)}
    const agentPreset = typeof payload.agentPreset === 'string' && payload.agentPreset.trim() !== ''
      ? payload.agentPreset.trim()
      : undefined
    const execOptions = { signal, ...(agentPreset ? { agentPreset } : {}) }
    if (plan.dryRun) {return runDryRunEdit(plan, execOptions)}
    if (plan.edits) {return runEditSequence(plan, execOptions)}

    const texts = []
    let failed = false
    for (const call of plan.calls ?? []) {
      const outcome = await executeNative(call.name, call.parameters, execOptions)
      if (outcome.isError) {failed = true}
      const text = call.name === 'read' ? applyReadPostProcess(outcome.text, plan.postProcess) : outcome.text
      texts.push(text)
      if (failed) {break}
    }
    return toolTextResult(texts.join('\n'), failed)
  }

  async function handleExecute(req, res) {
    const body = await readBody(req, HOST_BRIDGE_DEFAULTS.maxBodyBytes)
    if (body === null) {return sendJson(res, 413, { error: 'body-too-large' })}
    let payload
    try {
      payload = JSON.parse(body)
    } catch {
      return sendJson(res, 400, { error: 'invalid-json' })
    }
    if (typeof payload?.name !== 'string' || payload.name.trim() === '') {
      return sendJson(res, 400, { error: 'invalid-tool-name' })
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new Error('host bridge timeout')), HOST_BRIDGE_DEFAULTS.timeoutMs)
    try {
      const result = await executeBridgedTool(payload, controller.signal)
      return sendJson(res, 200, result)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      log(`⚠️ 宿主工具桥执行失败（${payload.name}）：${message}`)
      return sendJson(res, 504, { error: 'host-execution-failed', reason: message })
    } finally {
      clearTimeout(timer)
    }
  }

  /** 匹配 /v1/host/* 则处理并返回 true，否则返回 false 交给下一层路由。 */
  return async function handleHostBridge(req, res) {
    if (req.method !== 'POST' || !req.url?.startsWith('/v1/host/')) {return false}
    if (!tokensEqual(req.headers[HOST_TOKEN_HEADER], hostToken)) {
      log('⛔ 宿主能力桥请求被拒绝：令牌不匹配')
      sendJson(res, 401, { error: 'invalid-token' })
      return true
    }
    try {
      if (req.url === HOST_CONTEXT_PATH) {await handleContext(req, res)}
      else if (req.url === HOST_TOOLS_PATH) {await handleTools(req, res)}
      else if (req.url === HOST_EXECUTE_PATH) {await handleExecute(req, res)}
      else {sendJson(res, 404, { error: 'not-found' })}
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (!res.writableEnded) {sendJson(res, 400, { error: 'invalid-request', reason: message })}
    }
    return true
  }
}
