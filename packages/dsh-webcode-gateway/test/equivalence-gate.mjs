// S4 等价闸（可执行，不是 mocha/node --test 用例）：
//   node test/equivalence-gate.mjs
//
// 判据（docs/S4-EVENT-STORE.md §七）：
//   ① 回放一致：把库 mv 隔离后，从网关侧 spool 逐行重建 → canonical dump 逐字节一致
//   ② 与网关侧记录一致：重建出的信封流 == spool 行（canonical JSON 逐字节）
//   ③ 对账零漂移：库 vs 网关发射器内存快照（每命名空间 lastSeq/eventCount），双实例各自对账
//
// 真实层：真 loopback HTTP（插件桥 /v1/events 真服务）、真 SQLite、真网关发射器
// （webcode 仓编译产物 out/gateway/eventStream.js）。
// 打桩层：浏览器真实流量（不驱动浏览器，用一段覆盖全事件类型的合成会话流）。
//
// 依赖：先编译 webcode gateway（node node_modules/typescript/bin/tsc -p . --outDir out）。
// 可用 DSH_WEBCODE_EMITTER=<路径> 覆盖发射器模块位置。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'

import { createPairingBridge, EVENTS_PATH } from '../pairingBridge.js'
import { openEventStore, listSpoolFiles, replaySpool } from '../eventStore.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_EMITTER = path.resolve(
  HERE, '../../../../gateway-vscode/out/gateway/eventStream.js',
)
const EMITTER_PATH = process.env.DSH_WEBCODE_EMITTER
  ? path.resolve(process.env.DSH_WEBCODE_EMITTER)
  : DEFAULT_EMITTER

const TOKEN = 'equivalence-gate-token'
const WORKSPACE = 'abcdef0123456789'
const SESSION_A = 'browser-session-token-tab-a'
const SESSION_B = 'browser-session-token-tab-b'

const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok })
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`)
}

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function sortEnvelopes(events) {
  return [...events].sort((left, right) => (
    left.gatewayInstanceId.localeCompare(right.gatewayInstanceId)
    || left.workspaceId.localeCompare(right.workspaceId)
    || left.sessionRef.localeCompare(right.sessionRef)
    || left.seq - right.seq
  ))
}

function readSpoolLines(spoolDir) {
  const lines = []
  for (const file of listSpoolFiles(spoolDir)) {
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (line.trim() !== '') {
        lines.push(line)
      }
    }
  }
  return lines
}

async function main() {
  if (!fs.existsSync(EMITTER_PATH)) {
    console.error(`❌ 找不到网关事件发射器：${EMITTER_PATH}\n`
      + '   先编译：cd C:/Users/22414/dev/webcode/gateway-vscode && node node_modules/typescript/bin/tsc -p . --outDir out\n'
      + '   或用 DSH_WEBCODE_EMITTER=<path> 指定。')
    process.exit(2)
  }
  const { createGatewayEventStream } = await import(`file:///${EMITTER_PATH.replace(/\\/g, '/')}`)

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'webcode-s4-gate-'))
  const spoolDir = path.join(root, 'spool')
  const dbPath = path.join(root, 'events.sqlite')
  const asidePath = `${dbPath}.mv-aside`
  const store = openEventStore(dbPath)
  const bridge = createPairingBridge({
    ask: async () => true,
    log: () => undefined,
    eventToken: TOKEN,
    onEvents: batch => store.ingestBatch(batch),
  })
  const port = await bridge.listen(0)
  const sinkUrl = `http://127.0.0.1:${port}${EVENTS_PATH}`

  const makeStream = instanceId => createGatewayEventStream({
    gatewayInstanceId: instanceId,
    workspaceId: WORKSPACE,
    spoolDir,
    sinkUrl,
    sinkToken: TOKEN,
    batchSize: 4,
    flushIntervalMs: 30,
    log: line => console.log(`   [gateway] ${line}`),
  })

  // ── 一段覆盖全事件类型的会话流（真实浏览器流量的结构性替身） ──
  const instanceA = '11111111-1111-4111-8111-111111111111'
  const instanceB = '22222222-2222-4222-8222-222222222222'
  const bigResult = { content: [{ type: 'text', text: 'line\n'.repeat(8_000) }] }
  const bigArgs = { path: 'src/gateway.ts', content: '// generated\n'.repeat(4_000) }

  const streamA = makeStream(instanceA)
  streamA.emit('gateway/started', { data: { port: 34567, pid: process.pid, startedAt: '2026-11-27T12:00:00.000Z', version: '1.9.1' } })
  streamA.emit('pairing/requested', {
    data: { requestId: 'req-1', siteId: 'chatgpt', siteName: 'ChatGPT', requestOrigin: 'https://chatgpt.com', workspaceName: 'webcode' }
  })
  streamA.emit('pairing/resolved', { data: { requestId: 'req-1', siteId: 'chatgpt', siteName: 'ChatGPT', approved: true } })
  streamA.emit('session/activated', { sessionToken: SESSION_A, data: { siteId: 'chatgpt' } })
  streamA.emit('tool/call', { sessionToken: SESSION_A, data: { callId: 'call-1', toolName: 'read_file', arguments: { path: 'src/gateway.ts' } } })
  streamA.emit('tool/result', { sessionToken: SESSION_A, data: { callId: 'call-1', toolName: 'read_file', status: 'success', durationMs: 12, result: bigResult } })
  streamA.emit('tool/call', { sessionToken: SESSION_A, data: { callId: 'call-2', toolName: 'write_file', arguments: bigArgs } })
  streamA.emit('tool/result', { sessionToken: SESSION_A, data: { callId: 'call-2', toolName: 'write_file', status: 'error', durationMs: 7, error: 'EACCES' } })
  streamA.emit('session/activated', { sessionToken: SESSION_B, data: { siteId: 'chatgpt' } })
  streamA.emit('tool/call', { sessionToken: SESSION_B, data: { callId: 'call-3', toolName: 'search_code', arguments: { query: 'createGatewayEventStream' } } })
  streamA.emit('tool/result', { sessionToken: SESSION_B, data: { callId: 'call-3', toolName: 'search_code', status: 'rejected', durationMs: 1, error: 'approval-required' } })
  streamA.emit('session/revoked', { sessionToken: SESSION_B, data: { reason: 'idle' } })
  await streamA.dispose()
  const snapshotA = streamA.snapshot()

  // 第二次网关启动：新 instanceId，同 token（双源键不冲突判据）
  const streamB = makeStream(instanceB)
  streamB.emit('gateway/started', { data: { port: 34567, pid: process.pid, startedAt: '2026-11-27T13:00:00.000Z', version: '1.9.1' } })
  streamB.emit('session/activated', { sessionToken: SESSION_A, data: { siteId: 'chatgpt' } })
  streamB.emit('tool/call', { sessionToken: SESSION_A, data: { callId: 'call-4', toolName: 'glob_files', arguments: { pattern: '**/*.ts' } } })
  streamB.emit('tool/result', { sessionToken: SESSION_A, data: { callId: 'call-4', toolName: 'glob_files', status: 'success', durationMs: 3, result: { count: 2 } } })
  streamB.emit('gateway/stopped', { data: { reason: 'idle', uptimeMs: 1800000 } })
  await streamB.dispose()
  const snapshotB = streamB.snapshot()

  // 判据③：对账零漂移（每实例独立对账，不跨实例求和）
  for (const snapshot of [snapshotA, snapshotB]) {
    const reconciled = store.reconcile(snapshot)
    check(
      `对账零漂移（instance=${snapshot.gatewayInstanceId.slice(0, 8)}…）`,
      reconciled.ok,
      `drift=${reconciled.drift.length} gaps=${reconciled.gaps.length} streams=${snapshot.streams.length}`,
    )
  }
  const stats = store.stats()
  console.log(`   入库统计：instances=${stats.instances.length} streams=${stats.streams.length} `
    + `blobs=${stats.blobs.count} rawBytes=${stats.blobs.rawBytes} gaps=${stats.gapCount}`)

  // ── 判据①②：删库（mv 隔离）→ spool 回放重建 → 逐字节比对 ──
  const dumpBefore = store.canonicalDump()
  const dumpShaBefore = sha256(dumpBefore)
  store.close()
  fs.renameSync(dbPath, asidePath) // 删除用 mv 隔离，不 rm
  for (const suffix of ['-wal', '-shm']) {
    if (fs.existsSync(`${dbPath}${suffix}`)) {
      fs.renameSync(`${dbPath}${suffix}`, `${asidePath}${suffix}`)
    }
  }
  check('删库：原库已 mv 到隔离位', fs.existsSync(asidePath) && !fs.existsSync(dbPath))

  const rebuilt = openEventStore(dbPath)
  const spoolFiles = listSpoolFiles(spoolDir)
  const replayed = replaySpool(rebuilt, spoolFiles)
  const dumpAfter = rebuilt.canonicalDump()
  check(
    '回放：spool 重建的 canonical dump 与原库逐字节一致',
    dumpAfter === dumpBefore,
    `events=${replayed.accepted} dumpSha=${sha256(dumpAfter).slice(0, 16)}…（原 ${dumpShaBefore.slice(0, 16)}…）`,
  )

  const spoolLines = sortEnvelopes(readSpoolLines(spoolDir).map(line => JSON.parse(line)))
    .map(event => JSON.stringify(event))
  const rebuiltLines = sortEnvelopes(rebuilt.listEnvelopes()).map(event => JSON.stringify(event))
  check(
    '记录一致：重建信封流 == 网关侧 spool 行',
    rebuiltLines.length === spoolLines.length && rebuiltLines.every((line, index) => line === spoolLines[index]),
    `lines=${rebuiltLines.length}`,
  )

  const rebuiltStats = rebuilt.stats()
  check(
    '重建库可对账：两实例命名空间齐全',
    rebuiltStats.gapCount === 0 && rebuiltStats.instances.length === 2 && rebuiltStats.streams.length === stats.streams.length,
    `streams=${rebuiltStats.streams.length}`,
  )

  rebuilt.close()
  await bridge.close()
  fs.rmSync(root, { recursive: true, force: true })

  const failed = results.filter(item => !item.ok)
  console.log(`\n${failed.length === 0 ? '✅ 等价闸 PASS' : '❌ 等价闸 FAIL'}（${results.length - failed.length}/${results.length}）`)
  process.exit(failed.length === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error('❌ 等价闸异常：', error)
  process.exit(1)
})

