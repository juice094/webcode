// S4 事件库验证（零依赖，node --test 直接跑）。
//
// 断言的是「插件侧写库语义」：canonical key 幂等、seq 连续/缺口可见、
// 内容寻址+zstd、对账零漂移、删库从 spool 回放逐字节一致。
// 网关侧发射器在 webcode 仓 src/unit-test/eventStream.test.ts 覆盖；
// 端到端等价闸在 test/equivalence-gate.mjs。

import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  InvalidBatchError, MAX_BATCH_EVENTS, openEventStore, replaySpool,
} from '../eventStore.js'

const INSTANCE = '11111111-1111-4111-8111-111111111111'
const INSTANCE_2 = '22222222-2222-4222-8222-222222222222'
const WORKSPACE = 'abcdef0123456789'
const REF_A = 'aaaaaaaaaaaa'
const REF_B = 'bbbbbbbbbbbb'
const GW_SCOPE = '-'

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'webcode-event-store-'))
}

function envelope(seq, type, options = {}) {
  return {
    v: 1,
    gatewayInstanceId: options.instanceId ?? INSTANCE,
    workspaceId: WORKSPACE,
    sessionRef: options.sessionRef ?? REF_A,
    seq,
    type,
    timeMs: 1764300000000 + seq,
    ...(options.data === undefined ? {} : { data: options.data }),
  }
}

function batch(...events) {
  return { v: 1, events }
}

function withStore(run) {
  const root = tempRoot()
  const store = openEventStore(path.join(root, 'events.sqlite'))
  try {
    return run(store, root)
  } finally {
    store.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
}

test('入库：canonical key 写入 streams/events，seq 从 1 连续', () => withStore((store) => {
  const result = store.ingestBatch(batch(
    envelope(1, 'gateway/started', { sessionRef: GW_SCOPE, data: { port: 34567 } }),
    envelope(1, 'session/activated', { data: { siteId: 'chatgpt' } }),
    envelope(2, 'tool/call', { data: { callId: 'c1', toolName: 'read_file' } }),
    envelope(3, 'tool/result', { data: { callId: 'c1', status: 'success' } }),
    envelope(1, 'tool/call', { sessionRef: REF_B, data: { callId: 'c2' } }),
  ))
  assert.equal(result.accepted, 5)
  assert.equal(result.duplicates, 0)
  assert.equal(result.gaps, 0)

  const stats = store.stats()
  assert.equal(stats.instances.length, 1)
  assert.deepEqual(
    stats.streams.map(row => [row.session_ref, row.last_seq, row.event_count]),
    [[GW_SCOPE, 1, 1], [REF_A, 3, 3], [REF_B, 1, 1]],
  )
}))

test('幂等：重投同一批 → duplicates 计数、库不重复', () => withStore((store) => {
  const events = batch(envelope(1, 'tool/call'), envelope(2, 'tool/result'))
  store.ingestBatch(events)
  const again = store.ingestBatch(events)
  assert.equal(again.accepted, 0)
  assert.equal(again.duplicates, 2)
  assert.equal(store.stats().streams[0].event_count, 2)
}))

test('缺口不静默：seq 跳号记 stream_gaps，且对账判 FAIL', () => withStore((store) => {
  store.ingestBatch(batch(envelope(1, 'tool/call')))
  const result = store.ingestBatch(batch(envelope(4, 'tool/result')))
  assert.equal(result.gaps, 1)
  const stats = store.stats()
  assert.equal(stats.gapCount, 1)
  const snapshot = {
    gatewayInstanceId: INSTANCE,
    workspaceId: WORKSPACE,
    streams: [{ sessionRef: REF_A, lastSeq: 4, eventCount: 2 }],
  }
  const reconciled = store.reconcile(snapshot)
  assert.equal(reconciled.ok, false)
  assert.deepEqual(reconciled.gaps.map(gap => [gap.from_seq, gap.to_seq]), [[2, 3]])
}))

test('内容寻址：相同载荷只存一份 blob，preview 截断、zstd 可解', () => withStore((store) => {
  const bigText = 'x'.repeat(20_000)
  const payload = { status: 'success', result: { content: [{ type: 'text', text: bigText }] } }
  store.ingestBatch(batch(envelope(1, 'tool/result', { data: payload })))
  store.ingestBatch(batch(envelope(2, 'tool/result', { data: payload })))

  const stats = store.stats()
  assert.equal(stats.blobs.count, 1, '重复载荷只存一份')
  assert.ok(stats.blobs.rawBytes > 20_000, `raw 字节应含完整载荷：${stats.blobs.rawBytes}`)
  const [restored] = store.listEnvelopes(INSTANCE)
  assert.deepEqual(restored.data, payload, 'zstd 解压后载荷无损')
  const preview = store.db.prepare('SELECT preview FROM events WHERE seq = 1').get().preview
  assert.ok(preview.length <= 512, preview.length)
}))

test('对账零漂移：与网关内存快照逐命名空间比对', () => withStore((store) => {
  store.ingestBatch(batch(
    envelope(1, 'tool/call', { data: { callId: 'c1' } }),
    envelope(2, 'tool/result', { data: { callId: 'c1' } }),
    envelope(1, 'session/activated', { sessionRef: REF_B }),
  ))
  const snapshot = {
    gatewayInstanceId: INSTANCE,
    workspaceId: WORKSPACE,
    streams: [
      { sessionRef: REF_A, lastSeq: 2, eventCount: 2 },
      { sessionRef: REF_B, lastSeq: 1, eventCount: 1 },
    ].sort((left, right) => left.sessionRef.localeCompare(right.sessionRef)),
  }
  const reconciled = store.reconcile(snapshot)
  assert.equal(reconciled.ok, true, JSON.stringify(reconciled.drift))
  assert.deepEqual(reconciled.drift, [])
  assert.deepEqual(reconciled.gaps, [])
}))

test('对账能抓到 drift：缺失命名空间 / seq 不齐 / 多余命名空间', () => withStore((store) => {
  store.ingestBatch(batch(
    envelope(1, 'tool/call', { data: { callId: 'c1' } }),
    envelope(1, 'tool/call', { sessionRef: REF_B, data: { callId: 'c2' } }),
  ))
  const snapshot = {
    gatewayInstanceId: INSTANCE,
    workspaceId: WORKSPACE,
    streams: [
      { sessionRef: REF_A, lastSeq: 2, eventCount: 2 },
      { sessionRef: 'cccccccccccc', lastSeq: 1, eventCount: 1 },
    ].sort((left, right) => left.sessionRef.localeCompare(right.sessionRef)),
  }
  const reconciled = store.reconcile(snapshot)
  assert.equal(reconciled.ok, false)
  const kinds = reconciled.drift.map(item => item.kind).sort()
  assert.deepEqual(kinds, ['count-mismatch', 'extra-stream', 'missing-stream', 'seq-mismatch'])
}))

test('双源：两次网关启动（不同 instanceId）键不冲突，各自对账', () => withStore((store) => {
  store.ingestBatch(batch(
    envelope(1, 'gateway/started', { sessionRef: GW_SCOPE }),
    envelope(1, 'tool/call', { sessionRef: REF_A }),
  ))
  store.ingestBatch(batch(
    envelope(1, 'gateway/started', { sessionRef: GW_SCOPE, instanceId: INSTANCE_2 }),
    envelope(1, 'tool/call', { sessionRef: REF_A, instanceId: INSTANCE_2 }),
  ))
  for (const instanceId of [INSTANCE, INSTANCE_2]) {
    const snapshot = {
      gatewayInstanceId: instanceId,
      workspaceId: WORKSPACE,
      streams: [
        { sessionRef: GW_SCOPE, lastSeq: 1, eventCount: 1 },
        { sessionRef: REF_A, lastSeq: 1, eventCount: 1 },
      ].sort((left, right) => left.sessionRef.localeCompare(right.sessionRef)),
    }
    assert.equal(store.reconcile(snapshot).ok, true, `实例 ${instanceId} 应零漂移`)
  }
  assert.equal(store.stats().instances.length, 2)
}))

test('删库重建：spool 回放后的 canonical dump 与原库逐字节一致', () => withStore((store, root) => {
  const spoolDir = path.join(root, 'spool')
  fs.mkdirSync(spoolDir, { recursive: true })
  const events = [
    envelope(1, 'gateway/started', { sessionRef: GW_SCOPE, data: { port: 34567 } }),
    envelope(1, 'session/activated', { data: { siteId: 'chatgpt' } }),
    envelope(2, 'tool/call', { data: { callId: 'c1', toolName: 'read_files' } }),
    envelope(3, 'tool/result', { data: { callId: 'c1', status: 'success', result: { text: 'y'.repeat(5_000) } } }),
    envelope(1, 'tool/call', { sessionRef: REF_B, data: { callId: 'c2' } }),
  ]
  const spoolFile = path.join(spoolDir, `${INSTANCE}.jsonl`)
  fs.writeFileSync(spoolFile, `${events.map(event => JSON.stringify(event)).join('\n')}\n`, 'utf8')
  store.ingestBatch(batch(...events))
  const before = store.canonicalDump()

  // 「删库」用 mv 隔离，不 rm；新库从 spool 逐行回放。
  const rebuiltPath = path.join(root, 'rebuilt.sqlite')
  const rebuilt = openEventStore(rebuiltPath)
  try {
    const replayed = replaySpool(rebuilt, [spoolFile])
    assert.equal(replayed.accepted, events.length)
    assert.equal(rebuilt.canonicalDump(), before, '删库重建应与原库 canonical dump 逐字节一致')
    // 重建出的信封流 == 网关侧 spool 行（逐字节）。
    const rebuiltLines = rebuilt.listEnvelopes(INSTANCE).map(item => JSON.stringify(item))
    const spoolLines = fs.readFileSync(spoolFile, 'utf8').trim().split('\n')
    assert.deepEqual(rebuiltLines, spoolLines)
  } finally {
    rebuilt.close()
  }
}))

test('校验：畸形批次是 InvalidBatchError（桥端点据此回 400）', () => {
  for (const bad of [
    null,
    { v: 1 },
    { v: 1, events: 'nope' },
    { v: 1, events: Array.from({ length: MAX_BATCH_EVENTS + 1 }, () => ({})) },
    batch({ v: 2, gatewayInstanceId: INSTANCE, workspaceId: WORKSPACE, sessionRef: REF_A, seq: 1, type: 'x', timeMs: 1 }),
    batch({ v: 1, gatewayInstanceId: '', workspaceId: WORKSPACE, sessionRef: REF_A, seq: 1, type: 'x', timeMs: 1 }),
    batch({ v: 1, gatewayInstanceId: INSTANCE, workspaceId: WORKSPACE, sessionRef: REF_A, seq: 0, type: 'x', timeMs: 1 }),
  ]) {
    withStore((store) => {
      assert.throws(() => store.ingestBatch(bad), InvalidBatchError)
    })
  }
})

