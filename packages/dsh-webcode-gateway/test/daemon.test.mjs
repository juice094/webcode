// 单 daemon 模式验证（零依赖，node --test 直接跑）。
// 覆盖：根覆盖 adopt 裁决、VS Code 单根占口顺延、指纹不变不重启/变更串行重启、
// 同名 basename 拒绝、旧两根会话表只读导入与幂等、manager shouldAdopt 守卫。

import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createWebcodeDaemon, dedupeBasenameRoots, importLegacySessions, shouldAdoptDaemon } from '../daemon.js'
import { createGatewayManager } from '../manager.js'
import { computeWorkspaceId } from '../pool.js'

const silentLog = () => {}

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'webcode-daemon-'))
}

function daemonConfig(overrides = {}) {
  return {
    outDir: 'C:/webcode/out',
    port: 34567,
    workspaceRoots: [],
    idleTimeoutMinutes: 30,
    pairingPolicy: 'reject',
    sessionStore: '',
    logFile: '',
    readyTimeoutMs: 500,
    mountDefault: 'primary',
    ...overrides,
  }
}

/** 假端口世界：value 可为 'free' | 'foreign' | { workspaceId, workspaces? }。 */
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
        gatewayInstanceId: `inst-${port}`, ...state,
      }),
    }
  }
  const spawn = (spec) => {
    spawns.push(spec)
    const port = Number(spec.env.WEBCODE_PORT)
    const roots = String(spec.env.WEBCODE_WORKSPACE_ROOTS).split(path.delimiter)
    ports.set(port, {
      workspaceId: computeWorkspaceId(roots[0]),
      workspaces: roots.map(root => ({ workspaceId: computeWorkspaceId(root), workspaceName: path.basename(root) })),
    })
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
      terminate: () => {
        calls.terminate += 1
        ports.set(port, 'free')
        resolveDone({ exitCode: null, signal: 'SIGTERM' })
      },
      waitForExit: async () => { calls.waitForExit += 1; return true },
    }
    handles.push(handle)
    return handle
  }
  return { httpGet, spawn, spawns, handles, ports }
}

test('shouldAdoptDaemon：多根 daemon 覆盖则 adopt；单根许可 adopt；多根许可遇单根 VS Code 拒绝', () => {
  const a = 'C:/ws/agent-ops'
  const b = 'C:/ws/subagents'
  const idA = computeWorkspaceId(a)
  const idB = computeWorkspaceId(b)

  assert.equal(shouldAdoptDaemon({ workspaces: [{ workspaceId: idA }, { workspaceId: idB }] }, [a, b]), true)
  assert.equal(shouldAdoptDaemon({ workspaces: [{ workspaceId: idA }] }, [a]), true)
  assert.equal(shouldAdoptDaemon({ workspaceId: idA }, [a]), true, '旧版/VS Code 单根在单根许可下 adopt')
  assert.equal(shouldAdoptDaemon({ workspaceId: idA }, [a, b]), false, 'VS Code 单根不可覆盖多根许可')
  assert.equal(shouldAdoptDaemon({ workspaces: [{ workspaceId: idA }] }, [a, b]), false, 'workspaces 缺一根则不覆盖')
  assert.equal(shouldAdoptDaemon({ workspaceId: idA }, []), false)
})

test('dedupeBasenameRoots：win32 同名目录（忽略大小写）拒绝后出现的根', () => {
  const logs = []
  const result = dedupeBasenameRoots(['C:/a/proj', 'D:/b/PROJ', 'D:/b/other'], line => logs.push(line), 'win32')
  assert.deepEqual(result, ['C:/a/proj', 'D:/b/other'])
  assert.equal(logs.length, 1)
})

test('daemon 生命周期：2 根仅 spawn 1 次；指纹不变不重启；根变更串行 stop→start', async () => {
  const a = 'C:/ws/agent-ops'
  const b = 'C:/ws/subagents'
  const world = fakeWorld()
  const sessionStorePath = 'C:/data/daemon-sessions.json'
  const daemon = createWebcodeDaemon({
    config: daemonConfig(), spawn: world.spawn, httpGet: world.httpGet, log: silentLog, sessionStorePath,
  })

  await daemon.sync([a, b])
  assert.equal(world.spawns.length, 1, '2 根仅拉起 1 个 headless')
  assert.equal(world.spawns[0].env.WEBCODE_WORKSPACE_ROOTS, [a, b].join(path.delimiter))
  assert.equal(world.spawns[0].env.WEBCODE_SESSION_STORE, sessionStorePath)
  assert.equal(world.spawns[0].env.WEBCODE_MOUNT_DEFAULT, 'primary')
  assert.equal(world.spawns[0].cwd, a, 'cwd 取首根')
  assert.equal(daemon.status().port, 34567)
  assert.equal(daemon.status().gateways.length, 1)

  await daemon.sync([b, a].reverse())
  assert.equal(world.spawns.length, 1, '根指纹未变不重启')
  assert.equal(world.handles[0].calls.terminate, 0)

  await daemon.sync([a])
  assert.equal(world.handles[0].calls.terminate, 1, '根指纹变化先停旧进程')
  assert.equal(world.spawns.length, 2, '再拉起新进程')
  assert.equal(world.spawns[1].env.WEBCODE_WORKSPACE_ROOTS, a)

  await daemon.stop()
  assert.equal(world.handles[1].calls.terminate, 1)
})

test('端口裁决：VS Code 单根先占 34567 时顺延 34568；已有覆盖全根的 daemon 则 adopt 不 spawn', async () => {
  const a = 'C:/ws/agent-ops'
  const b = 'C:/ws/subagents'
  const vscodeWorld = fakeWorld({ 34567: { workspaceId: computeWorkspaceId(a) } })
  const daemon = createWebcodeDaemon({
    config: daemonConfig(), spawn: vscodeWorld.spawn, httpGet: vscodeWorld.httpGet, log: silentLog, sessionStorePath: 'C:/data/s.json',
  })
  await daemon.sync([a, b])
  assert.equal(daemon.status().port, 34568)
  assert.equal(vscodeWorld.spawns.length, 1)
  assert.equal(vscodeWorld.spawns[0].env.WEBCODE_PORT, '34568')

  const orphanWorld = fakeWorld({
    34567: {
      workspaceId: computeWorkspaceId(a),
      workspaces: [{ workspaceId: computeWorkspaceId(a) }, { workspaceId: computeWorkspaceId(b) }],
    },
  })
  const adoptDaemon = createWebcodeDaemon({
    config: daemonConfig(), spawn: orphanWorld.spawn, httpGet: orphanWorld.httpGet, log: silentLog, sessionStorePath: 'C:/data/s.json',
  })
  await adoptDaemon.sync([a, b])
  assert.equal(adoptDaemon.status().gateways[0].mode, 'adopted')
  assert.equal(orphanWorld.spawns.length, 0, '覆盖全根的孤儿 daemon 直接 adopt')
  await adoptDaemon.stop()
})

test('importLegacySessions：只读导入两根旧会话并打各自 primaryRoot 标记，原文件不变且幂等', () => {
  const dir = tmpDir()
  try {
    const a = path.join(dir, 'agent-ops')
    const b = path.join(dir, 'subagents')
    const storePath = path.join(dir, 'daemon-sessions.json')
    const legacyA = { [`webcode.bridgeSessions.${computeWorkspaceId(a)}`]: [{ token: 'tok-a', siteId: 's', createdAt: 1, lastSeenAt: 2 }] }
    const legacyB = { [`webcode.bridgeSessions.${computeWorkspaceId(b)}`]: [{ token: 'tok-b', siteId: 's', createdAt: 3, lastSeenAt: 4 }] }
    for (const [root, data] of [[a, legacyA], [b, legacyB]]) {
      fs.mkdirSync(path.join(root, '.webcode'), { recursive: true })
      fs.writeFileSync(path.join(root, '.webcode', 'bridge-sessions.json'), JSON.stringify(data), 'utf8')
    }
    const beforeA = fs.readFileSync(path.join(a, '.webcode', 'bridge-sessions.json'), 'utf8')
    const beforeB = fs.readFileSync(path.join(b, '.webcode', 'bridge-sessions.json'), 'utf8')

    assert.equal(importLegacySessions({ roots: [a, b], daemonSessionStore: storePath, log: silentLog }), true)
    const imported = JSON.parse(fs.readFileSync(storePath, 'utf8'))[`webcode.bridgeSessions.${computeWorkspaceId(a)}`]
    assert.equal(imported.length, 2)
    assert.deepEqual(imported.find(r => r.token === 'tok-a').allowedRoots, [a])
    assert.equal(imported.find(r => r.token === 'tok-b').primaryRoot, b)
    assert.equal(fs.readFileSync(path.join(a, '.webcode', 'bridge-sessions.json'), 'utf8'), beforeA)
    assert.equal(fs.readFileSync(path.join(b, '.webcode', 'bridge-sessions.json'), 'utf8'), beforeB)

    assert.equal(importLegacySessions({ roots: [a, b], daemonSessionStore: storePath, log: silentLog }), false, '已存在 daemon 会话文件时幂等跳过')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('manager shouldAdopt 守卫：端口健康但不满足条件时拒绝 adopt，不 spawn 不杀', async () => {
  const world = fakeWorld({ 34567: { workspaceId: 'ws-other' } })
  const manager = createGatewayManager({
    config: daemonConfig(), spawn: world.spawn, httpGet: world.httpGet, log: silentLog, shouldAdopt: () => false,
  })
  const status = await manager.start()
  assert.equal(status.mode, 'failed')
  assert.match(status.error, /不满足 adopt 条件/)
  assert.equal(world.spawns.length, 0)
})

test('daemon：sync 尚在 allocatePort 空窗时收到 stop，不得在卸载后继续拉起子进程', async () => {
  const world = fakeWorld()
  const realHttpGet = world.httpGet
  let releaseProbe
  const probeGate = new Promise(resolve => { releaseProbe = resolve })
  let firstProbeStarted = false
  const httpGet = async (pathname, port) => {
    if (!firstProbeStarted && port === 34567) {
      firstProbeStarted = true
      await probeGate
    }
    return realHttpGet(pathname, port)
  }
  const daemon = createWebcodeDaemon({
    config: daemonConfig(), spawn: world.spawn, httpGet, log: silentLog, sessionStorePath: 'C:/data/s.json',
  })
  const syncPromise = daemon.sync(['C:/ws/agent-ops', 'C:/ws/react-weaver'])
  while (!firstProbeStarted) {await new Promise(resolve => setTimeout(resolve, 5))}
  const stopPromise = daemon.stop()
  releaseProbe()
  await Promise.all([syncPromise, stopPromise])
  await daemon.sync(['C:/ws/other'])
  assert.equal(world.spawns.length, 0, 'stop 后旧 sync 续体与后续 sync 均不得再 spawn')
})
