// 进程管理核心验证（零依赖，node --test 直接跑）。
//
// spawn / httpGet / log 全部打桩：不拉真进程、不开真端口，
// 断言的是管理器的决策与生命周期，不是网关本身（那是 S1 冒烟的事）。

import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildChildEnv, buildSpawnSpec, createGatewayManager, DEFAULTS, probeGateway, PORT_STATE,
} from '../manager.js'

const CONFIG = {
  outDir: 'C:/webcode/out',
  port: 34567,
  workspaceRoots: ['C:/ws/main'],
  idleTimeoutMinutes: 30,
  pairingPolicy: 'reject',
  sessionStore: '',
  logFile: '',
  readyTimeoutMs: 2000,
}

const PING = {
  status: 200,
  body: JSON.stringify({
    schema: 1, product: 'webcode', bridgeProtocolVersion: 2,
    workspaceId: 'abc123', workspaceName: 'main', port: 34567,
  }),
}

/** 可编程 httpGet：按队列依次返回，耗尽后返回最后一个。 */
function fakeHttp(responses) {
  const queue = [...responses]
  return async () => {
    const next = queue.length > 1 ? queue.shift() : queue[0]
    if (next instanceof Error) {throw next}
    return next
  }
}

/** 假子进程句柄（SubprocessHandle 同形子集）。crash() 模拟非预期退出（空闲自停/崩溃）。 */
function fakeHandle({ exitBeforeReady = false } = {}) {
  const calls = { terminate: 0, waitForExit: 0 }
  let resolveDone
  const done = new Promise((resolve) => { resolveDone = resolve })
  if (exitBeforeReady) {
    setTimeout(() => resolveDone({ exitCode: 1, signal: null }), 30)
  }
  return {
    calls,
    done,
    collected: {
      stderr: { readFrom: () => ({ text: 'fake stderr tail', nextOffset: 15, lossy: false }) },
      stdout: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) },
    },
    crash: (outcome = { exitCode: 0, signal: null }) => resolveDone(outcome),
    terminate: () => { calls.terminate += 1; resolveDone({ exitCode: null, signal: 'SIGTERM' }) },
    waitForExit: async () => { calls.waitForExit += 1; return true },
  }
}

function fakeSpawn(handle) {
  const calls = []
  return {
    calls,
    spawn: (spec) => { calls.push(spec); return handle },
  }
}

/** 可复位的 spawn 桩：每次 spawn 造一个新句柄（看护重启测试需要多次 spawn）。 */
function fakeSpawner() {
  const calls = []
  const handles = []
  return {
    calls,
    handles,
    spawn: (spec) => {
      calls.push(spec)
      const handle = fakeHandle()
      handles.push(handle)
      return handle
    },
  }
}

/** 轮询等待条件成立（避免用固定 sleep 猜时序）。 */
async function waitFor(cond, timeoutMs = 1000) {
  const started = Date.now()
  while (!cond()) {
    if (Date.now() - started > timeoutMs) {throw new Error('waitFor 超时')}
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

const silentLog = () => {}

test('probe：连接拒绝 = free', async () => {
  const probe = await probeGateway(fakeHttp([new Error('ECONNREFUSED')]), 34567)
  assert.equal(probe.state, PORT_STATE.FREE)
})

test('probe：webcode ping = webcode，且校验 bpv', async () => {
  const ok = await probeGateway(fakeHttp([PING]), 34567)
  assert.equal(ok.state, PORT_STATE.WEBCODE)
  assert.equal(ok.payload.workspaceId, 'abc123')

  const wrongBpv = await probeGateway(fakeHttp([{
    status: 200, body: JSON.stringify({ product: 'webcode', bridgeProtocolVersion: 3 }),
  }]), 34567)
  assert.equal(wrongBpv.state, PORT_STATE.FOREIGN)
})

test('probe：非 webcode 的 200 = foreign', async () => {
  const probe = await probeGateway(fakeHttp([{ status: 200, body: '<html>ok</html>' }]), 34567)
  assert.equal(probe.state, PORT_STATE.FOREIGN)
})

test('adopt：已有健康网关时不 spawn、不 terminate', async () => {
  const handle = fakeHandle()
  const spawner = fakeSpawn(handle)
  const manager = createGatewayManager({
    config: CONFIG, spawn: spawner.spawn, httpGet: fakeHttp([PING]), log: silentLog,
  })
  const status = await manager.start()
  assert.equal(status.mode, 'adopted')
  assert.equal(status.ready, true)
  assert.equal(status.workspaceId, 'abc123')
  assert.equal(spawner.calls.length, 0, 'adopt 不得 spawn')
  await manager.stop()
  assert.equal(handle.calls.terminate, 0, 'adopt 的进程无权终止')
})

test('adopt：采用的网关失联后由健康复查重新拉起', async () => {
  const spawner = fakeSpawner()
  const manager = createGatewayManager({
    config: { ...CONFIG, adoptHealthCheckMs: 10 },
    spawn: spawner.spawn,
    // 首次 start 采到健康网关；随后健康复查发现失联，重新探测两次都 free 后拉起并 ping 通。
    httpGet: fakeHttp([PING, new Error('ECONNREFUSED'), new Error('ECONNREFUSED'), PING]),
    log: silentLog,
  })
  const adopted = await manager.start()
  assert.equal(adopted.mode, 'adopted')
  assert.equal(spawner.calls.length, 0)

  await waitFor(() => spawner.calls.length === 1)
  await waitFor(() => manager.status().mode === 'spawned')
  assert.equal(manager.status().ready, true)
  assert.equal(manager.status().error, null)
  await manager.stop()
  assert.equal(spawner.handles[0].calls.terminate, 1)
})

test('spawn：free 端口拉起并就绪，spec 形状正确', async () => {
  const handle = fakeHandle()
  const spawner = fakeSpawn(handle)
  // 第一次探测 free，之后 ping 通
  const manager = createGatewayManager({
    config: CONFIG,
    spawn: spawner.spawn,
    httpGet: fakeHttp([new Error('ECONNREFUSED'), PING]),
    log: silentLog,
  })
  const status = await manager.start()
  assert.equal(status.mode, 'spawned')
  assert.equal(status.ready, true)
  assert.equal(spawner.calls.length, 1)
  const spec = spawner.calls[0]
  assert.ok(spec.argv[1].endsWith('headless.js'), `argv 应指向 headless.js：${spec.argv[1]}`)
  assert.equal(spec.cwd, 'C:/ws/main')
  assert.equal(spec.env.WEBCODE_PORT, '34567')
  assert.equal(spec.env.WEBCODE_PAIRING, 'reject')
  assert.ok(spec.env.PATH ?? spec.env.Path, '基础环境应透传')
  assert.equal(spec.stdio.stdin, 'ignore')
  assert.ok(spec.stdio.stderr.maxBytes > 0, 'stderr 应 collect')

  await manager.stop()
  assert.equal(handle.calls.terminate, 1, 'stop 应终止子进程')
  assert.equal(handle.calls.waitForExit, 1, 'stop 应等待退出')
  assert.equal(manager.status().mode, 'idle')
})

test('foreign：端口被占且不 spawn', async () => {
  const spawner = fakeSpawn(fakeHandle())
  const manager = createGatewayManager({
    config: CONFIG,
    spawn: spawner.spawn,
    httpGet: fakeHttp([{ status: 200, body: 'not webcode' }]),
    log: silentLog,
  })
  const status = await manager.start()
  assert.equal(status.mode, 'failed')
  assert.equal(status.ready, false)
  assert.ok(status.error.includes('非 webcode'), status.error)
  assert.equal(spawner.calls.length, 0)
})

test('子进程就绪前退出：报错并带 stderr 尾部', async () => {
  const handle = fakeHandle({ exitBeforeReady: true })
  const manager = createGatewayManager({
    config: { ...CONFIG, readyTimeoutMs: 500 },
    spawn: fakeSpawn(handle).spawn,
    httpGet: fakeHttp([new Error('ECONNREFUSED')]),
    log: silentLog,
  })
  const status = await manager.start()
  assert.equal(status.mode, 'failed')
  assert.ok(status.error.includes('就绪前退出'), status.error)
  assert.ok(status.error.includes('fake stderr tail'), '应附 stderr 尾部')
})

test('buildChildEnv：空值跳过、数组按平台分隔', () => {
  const env = buildChildEnv({
    port: 34570,
    workspaceRoots: ['C:/a', 'C:/b'],
    idleTimeoutMinutes: 15,
    pairingPolicy: 'approve',
    sessionStore: '',
    logFile: 'C:/logs/gw.log',
  }, { BASE: '1' })
  assert.equal(env.BASE, '1')
  assert.equal(env.WEBCODE_PORT, '34570')
  assert.equal(env.WEBCODE_IDLE_TIMEOUT_MINUTES, '15')
  assert.equal(env.WEBCODE_PAIRING, 'approve')
  assert.equal(env.WEBCODE_LOG, 'C:/logs/gw.log')
  assert.equal(env.WEBCODE_SESSION_STORE, undefined, '空字符串应跳过')
  assert.equal(env.WEBCODE_CONFIG, undefined, '未配置 configPath 时不注入 WEBCODE_CONFIG')
  const sep = process.platform === 'win32' ? ';' : ':'
  assert.equal(env.WEBCODE_WORKSPACE_ROOTS, ['C:/a', 'C:/b'].join(sep))
})

test('buildChildEnv：configPath 透传 WEBCODE_CONFIG', () => {
  const env = buildChildEnv({ workspaceRoots: ['C:/a'], configPath: 'C:/cfg/webcode.json' }, {})
  assert.equal(env.WEBCODE_CONFIG, 'C:/cfg/webcode.json')
})

test('buildChildEnv：extraEnv 注入桥端点，黑名单剔除 Claude Code 工具链变量', () => {
  const env = buildChildEnv({
    port: 34567,
    workspaceRoots: [],
    idleTimeoutMinutes: 30,
    pairingPolicy: 'reject',
    sessionStore: '',
    logFile: '',
    extraEnv: {
      WEBCODE_PAIRING_BRIDGE: 'http://127.0.0.1:41234/v1/pairing/confirm',
      WEBCODE_PAIRING_BRIDGE_TIMEOUT_MS: '120000',
    },
  }, {
    BASE: '1',
    DEEPSEEK_BASE_URL: 'https://api.deepseek.com/v1',
    DEEPSEEK_API_KEY: 'sk-test-poison',
  })
  assert.equal(env.WEBCODE_PAIRING_BRIDGE, 'http://127.0.0.1:41234/v1/pairing/confirm')
  assert.equal(env.WEBCODE_PAIRING_BRIDGE_TIMEOUT_MS, '120000')
  assert.equal(env.BASE, '1', '其余基础环境应透传')
  assert.equal(env.DEEPSEEK_BASE_URL, undefined, '黑名单变量必须剔除')
  assert.equal(env.DEEPSEEK_API_KEY, undefined, '黑名单变量必须剔除')
})

test('buildSpawnSpec：无工作区时 cwd 回退 outDir', () => {
  const spec = buildSpawnSpec({ ...CONFIG, workspaceRoots: [] }, {})
  assert.equal(spec.cwd, CONFIG.outDir)
})

// ── 看护重启三态（task-8）──────────────────────────────────────────────

test('看护①：dispose 时正常退出不重拉', async () => {
  const spawner = fakeSpawner()
  const manager = createGatewayManager({
    config: { ...CONFIG, restartBackoffMs: [10, 10, 10] },
    spawn: spawner.spawn,
    httpGet: fakeHttp([new Error('ECONNREFUSED'), PING]),
    log: silentLog,
  })
  await manager.start()
  assert.equal(spawner.calls.length, 1)
  await manager.stop()
  // 终止会 resolve done；等待超过退避窗口确认没有看护重拉。
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.equal(spawner.calls.length, 1, 'dispose 后不得重拉')
  assert.equal(manager.status().watching, false, 'dispose 后看护应关闭')
})

test('看护②：就绪后非预期退出带退避重拉', async () => {
  const spawner = fakeSpawner()
  const manager = createGatewayManager({
    config: { ...CONFIG, restartBackoffMs: [10, 20, 40] },
    spawn: spawner.spawn,
    // start: free→ping；重启: free→ping
    httpGet: fakeHttp([
      new Error('ECONNREFUSED'), PING,
      new Error('ECONNREFUSED'), PING,
    ]),
    log: silentLog,
  })
  await manager.start()
  assert.equal(spawner.calls.length, 1)
  assert.equal(manager.status().mode, 'spawned')

  spawner.handles[0].crash({ exitCode: 0, signal: null }) // 空闲自停形态
  await waitFor(() => spawner.calls.length === 2)
  await waitFor(() => manager.status().mode === 'spawned')
  assert.equal(manager.status().restarts, 1, '重启计数应累加')
  assert.equal(manager.status().ready, true)
  await manager.stop()
})

test('看护③：退避有界（达到上限即放弃）+ 退避序列有界递增', async () => {
  const spawner = fakeSpawner()
  const logLines = []
  const manager = createGatewayManager({
    config: { ...CONFIG, restartBackoffMs: [10, 10, 10] },
    spawn: spawner.spawn,
    // 首拉 + 3 次重拉，每次都是 free→ping
    httpGet: fakeHttp([
      new Error('ECONNREFUSED'), PING,
      new Error('ECONNREFUSED'), PING,
      new Error('ECONNREFUSED'), PING,
      new Error('ECONNREFUSED'), PING,
    ]),
    log: (line) => logLines.push(line),
  })
  await manager.start()

  // 连续 4 次「就绪后挂掉」：预算 3 次，第 4 次不再重拉。
  for (let round = 1; round <= 4; round += 1) {
    await waitFor(() => manager.status().mode === 'spawned')
    spawner.handles[round - 1].crash({ exitCode: 1, signal: null })
    await waitFor(() => manager.status().mode === 'failed')
    if (round < 4) {await waitFor(() => spawner.calls.length === round + 1)}
  }
  await new Promise((resolve) => setTimeout(resolve, 80))
  assert.equal(spawner.calls.length, 4, '1 次首拉 + 3 次重拉后不得再拉')
  assert.equal(manager.status().mode, 'failed')
  assert.equal(manager.status().restarts, 3)
  assert.deepEqual(DEFAULTS.restartBackoffMs, [1000, 2000, 4000], '默认退避序列应有界递增')
  assert.ok(
    logLines.some((line) => line.includes('后第 1/3 次重拉')),
    `缺退避日志：${logLines.join(' | ')}`,
  )
  assert.ok(logLines.some((line) => line.includes('停止看护')), '达上限应停止看护')
  await manager.stop()
})

