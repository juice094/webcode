// 多根网关池验证（零依赖，node --test 直接跑）。
//
// spawn / httpGet / log 全部打桩（假端口世界），持久化用真实临时目录：
// 断言的是池的决策（端口分配/顺延/持久化/sync 调和/有界丢弃），
// 单网关生命周期语义由 manager.test.mjs 覆盖，这里只验证复用不重复断言。

import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  computeWorkspaceId, createGatewayPool, normalizeRoot, normalizeRoots, POOL_DEFAULTS,
} from '../pool.js'

const silentLog = () => {}

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'webcode-pool-'))
}

function poolConfig(overrides = {}) {
  return {
    outDir: 'C:/webcode/out',
    port: 34567,
    workspaceRoots: [],
    idleTimeoutMinutes: 30,
    pairingPolicy: 'reject',
    sessionStore: '',
    logFile: '',
    readyTimeoutMs: 500,
    ...overrides,
  }
}

/**
 * 假端口世界：port → 'free'（连接拒绝）| 'foreign'（非 webcode 占用）| 'webcode'（健康网关）。
 * spawn 成功把对应口翻成 webcode（模拟 headless 就绪）；句柄记录 terminate/waitForExit。
 */
function fakeWorld(initial = {}) {
  const ports = new Map(Object.entries(initial).map(([port, state]) => [Number(port), state]))
  const spawns = []
  const handles = []
  const httpGet = async (_path, port) => {
    const state = ports.get(port) ?? 'free'
    if (state === 'free') {throw new Error('ECONNREFUSED')}
    if (state === 'foreign') {return { status: 200, body: '<html>ok</html>' }}
    return {
      status: 200,
      body: JSON.stringify({
        product: 'webcode', bridgeProtocolVersion: 2,
        workspaceId: `ws-${port}`, gatewayInstanceId: `inst-${port}`,
      }),
    }
  }
  const spawn = (spec) => {
    spawns.push(spec)
    ports.set(Number(spec.env.WEBCODE_PORT), 'webcode')
    const calls = { terminate: 0, waitForExit: 0 }
    let resolveDone
    const done = new Promise((resolve) => { resolveDone = resolve })
    const handle = {
      calls,
      done,
      collected: {
        stderr: { readFrom: () => ({ text: '(stub stderr)', nextOffset: 0, lossy: false }) },
        stdout: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) },
      },
      terminate: () => { calls.terminate += 1; resolveDone({ exitCode: null, signal: 'SIGTERM' }) },
      waitForExit: async () => { calls.waitForExit += 1; return true },
    }
    handles.push(handle)
    return handle
  }
  return { httpGet, spawn, spawns, handles, ports }
}

function makePool(dir, world, { config = {}, log = silentLog } = {}) {
  const portsFile = path.join(dir, POOL_DEFAULTS.portsFileName)
  const pool = createGatewayPool({
    config: poolConfig(config),
    spawn: world.spawn,
    httpGet: world.httpGet,
    log,
    portsFile,
  })
  return { pool, portsFile }
}

function readPortsFile(portsFile) {
  return JSON.parse(fs.readFileSync(portsFile, 'utf8'))
}

test('端口分配：按序落口并持久化；重启后同根同端口；原子写无临时文件残留', async () => {
  const dir = tmpDir()
  try {
    const world = fakeWorld()
    const { pool, portsFile } = makePool(dir, world)
    const status = await pool.sync(['C:/ws/alpha', 'C:/ws/beta'])
    assert.deepEqual(status.gateways.map(g => g.port), [34567, 34568])
    assert.equal(status.port, 34567, 'port 兼容字段 = 主根端口')

    const saved = readPortsFile(portsFile)
    assert.equal(saved.version, 1)
    assert.deepEqual(Object.values(saved.ports).sort(), [34567, 34568])
    assert.deepEqual(
      fs.readdirSync(dir).filter(name => name.includes('.tmp-')),
      [],
      '原子写后不得残留临时文件',
    )
    await pool.stop()

    // 模拟重启：端口世界归零（孤儿不在），映射文件还在 → 同根同端口。
    const world2 = fakeWorld()
    const { pool: pool2 } = makePool(dir, world2)
    const status2 = await pool2.sync(['C:/ws/beta', 'C:/ws/alpha'])
    const byPort = Object.fromEntries(status2.gateways.map(g => [g.root, g.port]))
    assert.equal(byPort['C:/ws/alpha'], 34567, '重启后 alpha 仍落原口')
    assert.equal(byPort['C:/ws/beta'], 34568, '重启后 beta 仍落原口')
    assert.equal(status2.port, 34568, '主根变成 beta（首根语义随 sync 入参）')
    await pool2.stop()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('FOREIGN 顺延：占用口跳过；在池口跳过；非本根映射的健康网关不 adopt', async () => {
  const dir = tmpDir()
  try {
    const logLines = []
    const world = fakeWorld({ 34567: 'foreign', 34569: 'webcode' })
    const { pool } = makePool(dir, world, { log: (line) => logLines.push(line) })
    const status = await pool.sync(['C:/ws/a', 'C:/ws/b'])
    const [a, b] = status.gateways
    assert.equal(a.port, 34568, '34567 被非 webcode 占用 → 顺延')
    assert.equal(b.port, 34570, '34568 在池占用、34569 是他人的健康网关 → 再顺延')
    assert.equal(a.mode, 'spawned')
    assert.equal(b.mode, 'spawned')
    assert.equal(world.spawns.length, 2, '他人的 webcode 网关不得被 adopt/复用')
    assert.ok(
      logLines.some(line => line.includes('不 adopt')),
      `缺顺延日志：${logLines.join(' | ')}`,
    )
    await pool.stop()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('持久化口变 FOREIGN：顺延并更新映射', async () => {
  const dir = tmpDir()
  try {
    const key = normalizeRoot('C:/ws/a')
    fs.writeFileSync(
      path.join(dir, POOL_DEFAULTS.portsFileName),
      JSON.stringify({ version: 1, ports: { [key]: 34567 } }),
    )
    const world = fakeWorld({ 34567: 'foreign' })
    const { pool, portsFile } = makePool(dir, world)
    const status = await pool.sync(['C:/ws/a'])
    assert.equal(status.gateways[0].port, 34568)
    assert.equal(readPortsFile(portsFile).ports[key], 34568, '映射应更新到新口')
    await pool.stop()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('持久化口上的健康网关 = 上次孤儿：同 workspaceId adopt 不 spawn、stop 不杀', async () => {
  const dir = tmpDir()
  try {
    const key = normalizeRoot('C:/ws/a')
    fs.writeFileSync(
      path.join(dir, POOL_DEFAULTS.portsFileName),
      JSON.stringify({ version: 1, ports: { [key]: 34567 } }),
    )
    const world = fakeWorld()
    const aId = computeWorkspaceId('C:/ws/a')
    world.httpGet = async (_path, port) => {
      if (port === 34567) {
        return {
          status: 200,
          body: JSON.stringify({
            product: 'webcode', bridgeProtocolVersion: 2,
            workspaceId: aId, gatewayInstanceId: 'orphan-1',
          }),
        }
      }
      throw new Error('ECONNREFUSED')
    }
    const { pool } = makePool(dir, world)
    const status = await pool.sync(['C:/ws/a'])
    assert.equal(status.gateways[0].mode, 'adopted')
    assert.equal(world.spawns.length, 0, 'adopt 不得 spawn')
    await pool.stop()
    assert.equal(world.handles.length, 0, 'adopt 的进程无权终止')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('持久化口被异 workspaceId 占用（陈旧映射指向别人网关）：不 adopt，顺延并更新映射', async () => {
  const dir = tmpDir()
  try {
    const key = normalizeRoot('C:/ws/a')
    fs.writeFileSync(
      path.join(dir, POOL_DEFAULTS.portsFileName),
      JSON.stringify({ version: 1, ports: { [key]: 34567 } }),
    )
    const world = fakeWorld({ 34567: 'webcode' }) // ws-34567 ≠ a 的 workspaceId
    const { pool, portsFile } = makePool(dir, world)
    const status = await pool.sync(['C:/ws/a'])
    assert.equal(status.gateways[0].mode, 'spawned')
    assert.equal(status.gateways[0].port, 34568, '陈旧映射不得盲 adopt')
    assert.equal(world.spawns.length, 1)
    assert.equal(readPortsFile(portsFile).ports[key], 34568, '映射应更新到顺延口')
    await pool.stop()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('根归一：win32 大小写/分隔符/尾斜杠不敏感，去重保序', () => {
  assert.equal(normalizeRoot('C:/Ws/Main/', 'win32'), normalizeRoot('c:\\ws\\main', 'win32'))
  assert.equal(normalizeRoot('C:\\', 'win32'), 'c:\\', '盘符根去尾斜杠后须补回')
  assert.equal(normalizeRoot('/a//b/', 'linux'), '/a/b')
  assert.deepEqual(normalizeRoots(['C:/a', 'c:\\A\\', 'C:/b'], 'win32'), ['C:/a', 'C:/b'])
  assert.deepEqual(normalizeRoots(['/a/', '/a', ''], 'linux'), ['/a/'], '空串与重复均被剔除，保留首见写法')
})

test('sync 去重：同根不同写法只起一个网关', async () => {
  const dir = tmpDir()
  try {
    const world = fakeWorld()
    const { pool } = makePool(dir, world)
    const variants = process.platform === 'win32'
      ? ['C:/ws/a', 'C:/ws/a/', 'c:/WS/A']
      : ['/ws/a', '/ws/a/']
    const status = await pool.sync(variants)
    assert.equal(status.gateways.length, 1)
    assert.equal(world.spawns.length, 1)
    await pool.stop()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('sync 调和：新根 spawn、消失根 stop、保留根不动且端口稳定', async () => {
  const dir = tmpDir()
  try {
    const world = fakeWorld()
    const { pool } = makePool(dir, world)
    await pool.sync(['C:/ws/a', 'C:/ws/b'])
    assert.equal(world.spawns.length, 2)
    const handleA = world.handles[0]
    const specB = world.spawns[1]

    const status = await pool.sync(['C:/ws/b', 'C:/ws/c'])
    assert.equal(handleA.calls.terminate, 1, '消失根 a 的网关应被终止')
    assert.equal(handleA.calls.waitForExit, 1)
    assert.equal(world.spawns.length, 3, '只有新根 c 触发 spawn')
    assert.equal(world.spawns[1], specB, '保留根 b 不得重拉')
    assert.deepEqual(status.gateways.map(g => g.root), ['C:/ws/b', 'C:/ws/c'])
    assert.deepEqual(status.gateways.map(g => g.port), [34568, 34569], 'b 端口稳定、c 顺延')

    await pool.sync(['C:/ws/c'])
    assert.equal(world.handles[1].calls.terminate, 1, 'b 移除后应终止')
    assert.equal(world.handles[2].calls.terminate, 0, 'c 仍在池不受影响')
    await pool.stop()
    assert.equal(world.handles[2].calls.terminate, 1, 'stop 收编全部')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('有界：超过 10 根丢弃并日志明示', async () => {
  const dir = tmpDir()
  try {
    const logLines = []
    const world = fakeWorld()
    const { pool } = makePool(dir, world, { log: (line) => logLines.push(line) })
    const roots = Array.from({ length: 12 }, (_, i) => `C:/ws/r${i}`)
    const status = await pool.sync(roots)
    assert.equal(status.gateways.length, POOL_DEFAULTS.maxGateways)
    assert.equal(world.spawns.length, POOL_DEFAULTS.maxGateways)
    assert.deepEqual(
      status.gateways.map(g => g.port),
      [34567, 34568, 34569, 34570, 34571, 34572, 34573, 34574, 34575, 34576],
      '10 个口全部分完',
    )
    assert.ok(
      logLines.some(line => line.includes('超过上限') && line.includes('r10')),
      `缺有界丢弃日志：${logLines.join(' | ')}`,
    )
    await pool.stop()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('端口耗尽：全部 FOREIGN 时根落 failed 条目不 throw', async () => {
  const dir = tmpDir()
  try {
    const initial = {}
    for (let port = POOL_DEFAULTS.portMin; port <= POOL_DEFAULTS.portMax; port += 1) {
      initial[port] = 'foreign'
    }
    const world = fakeWorld(initial)
    const { pool } = makePool(dir, world)
    const status = await pool.sync(['C:/ws/a'])
    const [entry] = status.gateways
    assert.equal(entry.mode, 'failed')
    assert.equal(entry.ready, false)
    assert.equal(entry.port, null)
    assert.ok(entry.error.includes('无可用口'), entry.error)
    assert.equal(world.spawns.length, 0)
    await pool.stop()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('单根退化等价现状：基口、env、cwd、sessionStore 透传', async () => {
  const dir = tmpDir()
  try {
    const world = fakeWorld()
    const { pool } = makePool(dir, world, { config: { sessionStore: 'C:/x/sessions.json' } })
    const status = await pool.sync(['C:/ws/main'])
    assert.equal(status.port, 34567)
    const [gateway] = status.gateways
    assert.equal(gateway.mode, 'spawned')
    assert.equal(gateway.ready, true)
    assert.equal(gateway.port, 34567)
    assert.equal(world.spawns.length, 1)
    const spec = world.spawns[0]
    assert.ok(spec.argv[1].endsWith('headless.js'))
    assert.equal(spec.cwd, 'C:/ws/main')
    assert.equal(spec.env.WEBCODE_PORT, '34567')
    assert.equal(spec.env.WEBCODE_WORKSPACE_ROOTS, 'C:/ws/main')
    assert.equal(spec.env.WEBCODE_SESSION_STORE, 'C:/x/sessions.json', '单根 sessionStore 透传')
    await pool.stop()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('P0 workspaceId 去重：VS Code 已拉起的同工作区网关 → adopt 不重复 spawn', async () => {
  const dir = tmpDir()
  try {
    const logLines = []
    const world = fakeWorld()
    // 模拟 VS Code 已把 alpha 的网关拉在 34567（fakeWorld 的 workspaceId 是 ws-<port>，
    // 这里直接注入与 dsh 复算一致的 workspaceId）。
    const alphaId = computeWorkspaceId('C:/ws/alpha')
    world.httpGet = async (_path, port) => {
      if (port === 34567) {
        return {
          status: 200,
          body: JSON.stringify({
            product: 'webcode', bridgeProtocolVersion: 2,
            workspaceId: alphaId, gatewayInstanceId: 'vscode-1',
          }),
        }
      }
      throw new Error('ECONNREFUSED')
    }
    const { pool, portsFile } = makePool(dir, world, { log: (line) => logLines.push(line) })
    const status = await pool.sync(['C:/ws/alpha'])
    assert.equal(status.gateways[0].mode, 'adopted', '同 workspaceId 必须 adopt')
    assert.equal(world.spawns.length, 0, '不得重复 spawn')
    assert.equal(status.gateways[0].port, 34567)
    assert.ok(
      logLines.some(line => line.includes('adopt 不重复拉起')),
      `缺 adopt 日志：${logLines.join(' | ')}`,
    )
    // adopt 后映射也应持久化（同根同端口语义对 adopt 同样成立）
    assert.equal(readPortsFile(portsFile).ports[normalizeRoot('C:/ws/alpha')], 34567)
    await pool.stop()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('P0 workspaceId 去重：异 workspaceId 的健康网关不 adopt（沿用顺延）', async () => {
  const dir = tmpDir()
  try {
    const world = fakeWorld({ 34567: 'webcode' }) // ws-34567 ≠ alpha 的 workspaceId
    const { pool } = makePool(dir, world)
    const status = await pool.sync(['C:/ws/alpha'])
    assert.equal(status.gateways[0].mode, 'spawned')
    assert.equal(status.gateways[0].port, 34568, '他人的工作区 → 顺延')
    assert.equal(world.spawns.length, 1)
    await pool.stop()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('sessionStore：多根忽略并告警一次；各子进程不带 WEBCODE_SESSION_STORE', async () => {
  const dir = tmpDir()
  try {
    const logLines = []
    const world = fakeWorld()
    const { pool } = makePool(dir, world, {
      config: { sessionStore: 'C:/x/sessions.json' },
      log: (line) => logLines.push(line),
    })
    await pool.sync(['C:/ws/a', 'C:/ws/b'])
    for (const spec of world.spawns) {
      assert.equal(spec.env.WEBCODE_SESSION_STORE, undefined, '多根必须忽略 sessionStore')
    }
    assert.equal(
      logLines.filter(line => line.includes('忽略 config.sessionStore')).length,
      1,
      '告警只发一次',
    )
    await pool.sync(['C:/ws/a', 'C:/ws/b', 'C:/ws/c'])
    assert.equal(
      logLines.filter(line => line.includes('忽略 config.sessionStore')).length,
      1,
      '再次 sync 不重复告警',
    )
    await pool.stop()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

