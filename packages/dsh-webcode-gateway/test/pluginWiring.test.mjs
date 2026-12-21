// 插件接线验证（打桩 Cordis）：apply() 是否把 S4 事件通道真正接起来。
//
// 真实层：真 loopback 桥（真 socket，/v1/events + 令牌）、真 eventStore（真 SQLite，临时目录）。
// 打桩层：ctx（logger/subprocess.spawn/effect/reflect.provide）、网关子进程（假 handle，
//         不拉真 headless；就绪轮询打桩超时后进入 failed，不影响 env 注入断言）。

import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

import { apply, Config } from '../index.js'

const PORT = 34601 // 探针端口：避开 34567–34576 在役区间

/** 用 node:http（每条连接即关）代替 fetch：undici keep-alive 会让 server.close 等不到连接。 */
function postJson(url, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url)
    const payload = JSON.stringify(body)
    const req = http.request({
      hostname: parsed.hostname,
      port: parsed.port,
      path: parsed.pathname,
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload), ...headers },
      timeout: 3000,
    }, (res) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => { text += chunk })
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text === '' ? null : JSON.parse(text) }))
    })
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', reject)
    req.end(payload)
  })
}

function fakeHandle() {
  const calls = { terminate: 0, waitForExit: 0 }
  return {
    calls,
    done: new Promise(() => {}),
    collected: {
      stderr: { readFrom: () => ({ text: '(stub stderr)', nextOffset: 0, lossy: false }) },
      stdout: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) },
    },
    terminate: () => { calls.terminate += 1 },
    waitForExit: async () => { calls.waitForExit += 1; return true },
  }
}

function fakeCtx(spawns, provided) {
  const disposers = []
  const listeners = new Map()
  return {
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    subprocess: { spawn: (spec) => { spawns.push(spec); return fakeHandle() } },
    reflect: { provide: (key, value) => { provided.set(key, value); return () => provided.delete(key) } },
    effect: (body) => { disposers.push(body()) },
    get: () => undefined,
    on: (event, handler) => {
      listeners.set(event, [...(listeners.get(event) ?? []), handler])
      return () => listeners.set(event, (listeners.get(event) ?? []).filter(item => item !== handler))
    },
    emitEvent: (event, payload) => {
      for (const handler of listeners.get(event) ?? []) {handler(payload)}
    },
    dispose: () => {
      for (const dispose of disposers.splice(0).reverse()) {
        try {
          void dispose()
        } catch {
          // 收尾尽力而为：断言失败时也要幂等，避免二次 dispose 抛错掩盖原错误。
        }
      }
    },
  }
}

async function waitFor(condition, timeoutMs = 2000) {
  const started = Date.now()
  while (!condition()) {
    if (Date.now() - started > timeoutMs) {throw new Error('waitFor 超时')}
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

test('P1 配对闸门：policy=reject 的根的配对请求被直接拒绝（不触碰 UI 路径）', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'webcode-plugin-gate-'))
  const spawns = []
  const provided = new Map()
  const ctx = fakeCtx(spawns, provided)
  const wsRoot = path.join(dataDir, 'ws')
  const config = Config({
    outDir: path.join(dataDir, 'out'),
    port: PORT,
    workspaceRoots: [wsRoot],
    readyTimeoutMs: 80,
    pairingBridgePort: 0,
    eventDataDir: dataDir,
    logFile: '',
    pairingPolicies: [{ root: wsRoot, policy: 'reject' }],
  })

  try {
    apply(ctx, config)
    await waitFor(() => spawns.length > 0)
    const confirmUrl = spawns[0].env.WEBCODE_PAIRING_BRIDGE
    assert.ok(confirmUrl, '应注入配对桥端点')
    const answer = await postJson(confirmUrl, {
      nonce: 'n-1', siteName: 'ChatGPT', requestOrigin: 'https://chatgpt.com', workspaceName: 'ws',
    })
    assert.equal(answer.status, 200)
    assert.equal(answer.body.approved, false, 'reject 策略必须拒绝')
    ctx.dispose()
  } finally {
    ctx.dispose()
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('MCP 解耦：即使 mcp-manager 在场，网关也不拉起本地 MCP runner（已由 dsh-local-mcp-host 接管）', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'webcode-plugin-mcp-'))
  const spawns = []
  const provided = new Map()
  const ctx = fakeCtx(spawns, provided)
  const registered = new Map()
  ctx.get = (key) => key === 'mcpManager'
    ? { register: (name, entry) => { registered.set(name, entry); return () => registered.delete(name) } }
    : undefined
  const config = Config({
    outDir: path.join(dataDir, 'out'),
    port: PORT,
    workspaceRoots: [path.join(dataDir, 'ws')],
    readyTimeoutMs: 80,
    pairingBridge: false,
    eventIngest: false,
    eventDataDir: dataDir,
  })

  try {
    apply(ctx, config)
    await waitFor(() => spawns.length > 0)
    const runnerSpec = spawns.find(spec => String(spec.argv?.[1] ?? '').endsWith('mcp-http-runner.py'))
    assert.equal(runnerSpec, undefined, '网关不应再拉起 mcp-http-runner.py')
    assert.equal(registered.size, 0)
  } finally {
    ctx.dispose()
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('S4 接线：env 注入 + 事件端点可写库 + events() 状态可读 + dispose 收尾', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'webcode-plugin-wiring-'))
  const spawns = []
  const provided = new Map()
  const ctx = fakeCtx(spawns, provided)
  const config = Config({
    outDir: path.join(dataDir, 'out'),
    port: PORT,
    workspaceRoots: [path.join(dataDir, 'ws')],
    readyTimeoutMs: 80,
    pairingBridgePort: 0,
    eventDataDir: dataDir,
    logFile: '',
  })

  try {
    apply(ctx, config)
    await waitFor(() => spawns.length > 0)
    const spec = spawns[0]

    // 事件通道 env：sink 指向桥的 /v1/events，token 随机十六进制，spool 在 dataDir 下
    assert.match(spec.env.WEBCODE_EVENT_SINK, /^http:\/\/127\.0\.0\.1:\d+\/v1\/events$/)
    assert.match(spec.env.WEBCODE_EVENT_SINK_TOKEN, /^[0-9a-f]{32}$/)
    assert.equal(spec.env.WEBCODE_EVENT_SPOOL_DIR, path.join(dataDir, 'spool'))
    // 配对桥 env 仍在（S3 无回归）
    assert.match(spec.env.WEBCODE_PAIRING_BRIDGE, /\/v1\/pairing\/confirm$/)

    const eventUrl = spec.env.WEBCODE_EVENT_SINK
    const token = spec.env.WEBCODE_EVENT_SINK_TOKEN
    const envelope = {
      v: 1,
      gatewayInstanceId: '11111111-1111-4111-8111-111111111111',
      workspaceId: 'abcdef0123456789',
      sessionRef: '-',
      seq: 1,
      type: 'gateway/started',
      timeMs: 1764300000000,
      data: { port: PORT },
    }

    const denied = await postJson(eventUrl, { v: 1, events: [envelope] })
    assert.equal(denied.status, 401, '缺令牌必须被拒')

    const accepted = await postJson(eventUrl, { v: 1, events: [envelope] }, { 'x-webcode-event-token': token })
    assert.equal(accepted.status, 200)
    assert.deepEqual(accepted.body, { accepted: 1 })

    // 状态服务：events() 直接读到刚写入的库；status() 为多根池形态
    const service = provided.get('webcodeGateway')
    assert.ok(service, 'webcodeGateway 服务应已 provide')
    const stats = service.events()
    assert.equal(stats.instances.length, 1)
    assert.equal(stats.streams[0].event_count, 1)
    await waitFor(() => service.status().gateways[0]?.mode === 'failed')
    const gateway = service.status().gateways[0]
    assert.equal(service.status().gateways.length, 1, '单根配置 → 池里恰好一个网关')
    assert.equal(gateway.root, path.join(dataDir, 'ws'))
    assert.equal(gateway.port, PORT)
    assert.equal(gateway.ready, false, '假 handle 就绪超时 → failed（就绪前退出不自动重拉）')
    assert.equal(gateway.watching, true)
    assert.equal(service.status().port, PORT, 'port 兼容字段 = 主根端口')
    assert.equal(typeof service.sync, 'function', '应暴露手动重调和入口')

    // dispose：停子进程 + 关桥 + 关库（不抛错即通过），端口随后不再服务
    ctx.dispose()
    await new Promise(resolve => setTimeout(resolve, 50))
    await assert.rejects(postJson(eventUrl, { v: 1, events: [] }), 'dispose 后事件端点应不再服务')
  } finally {
    // 断言失败时也必须收尾：否则桥/库的句柄会让测试进程挂住。
    ctx.dispose()
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('daemon 接线：mode=daemon 下 2 根仅 spawn 1 次，注入分号双根与独立 daemon-sessions.json', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'webcode-plugin-daemon-'))
  const spawns = []
  const provided = new Map()
  const ctx = fakeCtx(spawns, provided)
  const rootA = path.join(dataDir, 'agent-ops')
  const rootB = path.join(dataDir, 'subagents')
  const config = Config({
    mode: 'daemon',
    outDir: path.join(dataDir, 'out'),
    port: PORT,
    workspaceRoots: [rootA, rootB],
    readyTimeoutMs: 80,
    pairingBridgePort: 0,
    eventDataDir: dataDir,
    logFile: '',
  })

  try {
    apply(ctx, config)
    await waitFor(() => spawns.length > 0)
    assert.equal(spawns.length, 1, 'daemon 模式 2 根只拉起 1 个子进程')
    assert.equal(spawns[0].env.WEBCODE_WORKSPACE_ROOTS, [rootA, rootB].join(path.delimiter))
    assert.equal(spawns[0].env.WEBCODE_SESSION_STORE, path.join(dataDir, 'daemon-sessions.json'))
    assert.equal(spawns[0].env.WEBCODE_MOUNT_DEFAULT, 'primary')
    assert.match(spawns[0].env.WEBCODE_PAIRING_BRIDGE, /\/v1\/pairing\/confirm$/)
    assert.match(spawns[0].env.WEBCODE_EVENT_SINK, /\/v1\/events$/)
    await waitFor(() => provided.get('webcodeGateway').status().gateways[0]?.mode === 'failed')
    assert.equal(provided.get('webcodeGateway').status().gateways.length, 1)
  } finally {
    ctx.dispose()
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('daemon 接线：domain/changed 推送后热更新连接选项且不重启网关', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'webcode-plugin-watch-'))
  const spawns = []
  const provided = new Map()
  const ctx = fakeCtx(spawns, provided)
  const rootA = path.join(dataDir, 'alpha')
  const rootB = path.join(dataDir, 'beta')
  fs.mkdirSync(rootA, { recursive: true })
  fs.mkdirSync(rootB, { recursive: true })
  const workspaces = [{ id: 'a', path: rootA, title: 'alpha' }]
  ctx.get = key => key === 'workspaceRegistry' ? { list: () => workspaces } : undefined
  const config = Config({
    mode: 'daemon',
    outDir: path.join(dataDir, 'out'),
    port: 34602,
    workspaceRoots: [rootA],
    readyTimeoutMs: 80,
    pairingBridgePort: 0,
    eventIngest: false,
    eventDataDir: dataDir,
    logFile: '',
  })

  try {
    apply(ctx, config)
    await waitFor(() => spawns.length > 0)
    assert.match(spawns[0].env.WEBCODE_SESSION_OPTIONS, /"workspaceName":"alpha"/)
    await waitFor(() => provided.get('webcodeGateway').status().gateways[0]?.mode === 'failed')
    workspaces.push({ id: 'b', path: rootB, title: 'beta' })
    ctx.emitEvent('domain/changed', { domain: 'workspace', table: '', operation: 'put' })
    await waitFor(() => /"workspaceName":"beta"/.test(config.extraEnv.WEBCODE_SESSION_OPTIONS ?? ''), 2000)
    assert.match(config.extraEnv.WEBCODE_SESSION_OPTIONS, /"workspaceName":"beta"/)
    assert.equal(spawns.length, 1, '热更新不应重启 daemon')
  } finally {
    ctx.dispose()
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

