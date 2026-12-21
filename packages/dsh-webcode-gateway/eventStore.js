// S4 网关事件库：独立 SQLite（派生投影，删库可从 spool 逐行重建）。
//
// 设计（docs/S4-EVENT-STORE.md）：
//   - canonical key = (gatewayInstanceId, workspaceId, sessionRef, seq)；seq 由网关
//     发射器单点分配，本库只做幂等写入，不重新编号。
//   - 事件流不是请求日志文本：tool/call+result、pairing、session/gateway 生命周期。
//   - 大载荷内容寻址 + zstd：相同 payload 只存一份；events 行只留 sha/preview。
//   - 与 session_projcache 物理隔离：本库派生自网关事件流，不混 dsh 会话投影。
//   - 跨账号隔离（S4-D3）：v1 事件流不含账号维度，查询/对账接口不提供跨
//     workspace/session 的 join 面；将来若引入账号属性，按账号独立查询，不做跨账号 join。
//
// 纯 Node（node:sqlite + node:zlib），可单测：不依赖 dsh 运行时。

import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import zlib from 'node:zlib'

import { GATEWAY_EVENT_SCOPE, MAX_BATCH_EVENTS } from './protocol.contract.js'

/** 库格式版本：schema 或 canonical dump 语义变化时 +1。 */
export const EVENT_STORE_FORMAT_VERSION = 1
/** preview 最大字符数：给人眼/检索用，不用它反推内容。 */
export const PREVIEW_MAX_CHARS = 512
// GATEWAY_EVENT_SCOPE / MAX_BATCH_EVENTS 真源在 protocol.contract.js（跨仓契约镜像），
// 这里原样 re-export 保持本模块的导入面不变；test/protocol-gate.mjs 守卫两侧一致。
export { GATEWAY_EVENT_SCOPE, MAX_BATCH_EVENTS }

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;

CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS gateway_instances (
  gateway_instance_id TEXT PRIMARY KEY,
  workspace_id        TEXT NOT NULL,
  first_seen_ms       INTEGER NOT NULL,
  last_seen_ms        INTEGER NOT NULL,
  event_count         INTEGER NOT NULL DEFAULT 0
);

-- 每个命名空间的进水位：对账的权威一侧在网关内存，这里只记录已入库。
CREATE TABLE IF NOT EXISTS streams (
  gateway_instance_id TEXT NOT NULL,
  workspace_id        TEXT NOT NULL,
  session_ref         TEXT NOT NULL,
  last_seq            INTEGER NOT NULL,
  event_count         INTEGER NOT NULL,
  PRIMARY KEY (gateway_instance_id, workspace_id, session_ref)
);

CREATE TABLE IF NOT EXISTS events (
  gateway_instance_id TEXT NOT NULL,
  workspace_id        TEXT NOT NULL,
  session_ref         TEXT NOT NULL,
  seq                 INTEGER NOT NULL,
  type                TEXT NOT NULL,
  time_ms             INTEGER NOT NULL,
  payload_sha         TEXT,
  payload_bytes       INTEGER NOT NULL DEFAULT 0,
  preview             TEXT,
  received_at_ms      INTEGER NOT NULL,
  PRIMARY KEY (gateway_instance_id, workspace_id, session_ref, seq)
);

CREATE INDEX IF NOT EXISTS idx_events_type ON events (type, time_ms);
CREATE INDEX IF NOT EXISTS idx_events_session ON events (workspace_id, session_ref, seq);

-- 内容寻址载荷：同一段 JSON 只存一份，zstd 落 BLOB。
CREATE TABLE IF NOT EXISTS blobs (
  sha       TEXT PRIMARY KEY,
  codec     TEXT NOT NULL,
  raw_bytes INTEGER NOT NULL,
  packed    BLOB NOT NULL
);

-- 缺口不静默：seq 不连续时记一行，对账闸据此判 FAIL。
CREATE TABLE IF NOT EXISTS stream_gaps (
  gateway_instance_id TEXT NOT NULL,
  workspace_id        TEXT NOT NULL,
  session_ref         TEXT NOT NULL,
  from_seq            INTEGER NOT NULL,
  to_seq              INTEGER NOT NULL,
  detected_at_ms      INTEGER NOT NULL
);
`

function nowMs() {
  return Date.now()
}

function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** 参数错误与存储错误分开：桥端点按 invalid-batch 回 400，其余回 503。 */
export class InvalidBatchError extends Error {
  constructor(message) {
    super(message)
    this.name = 'InvalidBatchError'
    this.code = 'invalid-batch'
  }
}

function requireString(value, field) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new InvalidBatchError(`${field} 必须是非空字符串`)
  }
  return value
}

function requireInteger(value, field) {
  if (!Number.isInteger(value) || value <= 0) {
    throw new InvalidBatchError(`${field} 必须是正整数`)
  }
  return value
}

/**
 * 校验并规范化一个事件信封。
 * 规范化 = 固定键序重建对象：canonical dump / 回放逐字节比较依赖这一点。
 */
export function normalizeEnvelope(raw) {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new InvalidBatchError('事件必须是对象')
  }
  if (raw.v !== 1) {
    throw new InvalidBatchError(`不支持的事件版本 v=${String(raw.v)}`)
  }
  const data = raw.data === undefined ? undefined : raw.data
  if (data !== undefined) {
    try {
      JSON.stringify(data)
    } catch {
      throw new InvalidBatchError('data 必须是可 JSON 序列化的值')
    }
  }
  return {
    v: 1,
    gatewayInstanceId: requireString(raw.gatewayInstanceId, 'gatewayInstanceId'),
    workspaceId: requireString(raw.workspaceId, 'workspaceId'),
    sessionRef: requireString(raw.sessionRef, 'sessionRef'),
    seq: requireInteger(raw.seq, 'seq'),
    type: requireString(raw.type, 'type'),
    timeMs: requireInteger(raw.timeMs, 'timeMs'),
    ...(data === undefined ? {} : { data }),
  }
}

/**
 * 打开事件库。dbPath 的父目录不存在时自动建；已存在则复用（幂等）。
 * 调用方负责 close()。
 */
export function openEventStore(dbPath) {
  const dir = path.dirname(dbPath)
  fs.mkdirSync(dir, { recursive: true })
  const db = new DatabaseSync(dbPath)
  db.exec(SCHEMA)
  db.prepare('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)')
    .run('format_version', String(EVENT_STORE_FORMAT_VERSION))

  const selectBlob = db.prepare('SELECT 1 AS hit FROM blobs WHERE sha = ?')
  const insertBlob = db.prepare('INSERT OR IGNORE INTO blobs (sha, codec, raw_bytes, packed) VALUES (?, ?, ?, ?)')
  const selectEvent = db.prepare(
    'SELECT 1 AS hit FROM events WHERE gateway_instance_id = ? AND workspace_id = ? AND session_ref = ? AND seq = ?',
  )
  const insertEvent = db.prepare(`
    INSERT OR IGNORE INTO events
      (gateway_instance_id, workspace_id, session_ref, seq, type, time_ms, payload_sha, payload_bytes, preview, received_at_ms)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  const selectStream = db.prepare(
    'SELECT last_seq, event_count FROM streams WHERE gateway_instance_id = ? AND workspace_id = ? AND session_ref = ?',
  )
  const listAllStreams = db.prepare(
    'SELECT gateway_instance_id, workspace_id, session_ref, last_seq FROM streams',
  )
  const upsertStream = db.prepare(`
    INSERT INTO streams (gateway_instance_id, workspace_id, session_ref, last_seq, event_count)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(gateway_instance_id, workspace_id, session_ref) DO UPDATE SET
      last_seq = excluded.last_seq,
      event_count = excluded.event_count
  `)
  const insertGap = db.prepare(`
    INSERT INTO stream_gaps (gateway_instance_id, workspace_id, session_ref, from_seq, to_seq, detected_at_ms)
    VALUES (?, ?, ?, ?, ?, ?)
  `)
  const touchInstance = db.prepare(`
    INSERT INTO gateway_instances (gateway_instance_id, workspace_id, first_seen_ms, last_seen_ms, event_count)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(gateway_instance_id) DO UPDATE SET
      last_seen_ms = excluded.last_seen_ms,
      event_count = gateway_instances.event_count + excluded.event_count
  `)

  function putBlob(text) {
    const sha = sha256Hex(text)
    if (selectBlob.get(sha)) {
      return sha
    }
    insertBlob.run(sha, 'zstd', Buffer.byteLength(text, 'utf8'), zlib.zstdCompressSync(Buffer.from(text, 'utf8')))
    return sha
  }

  function getBlob(sha) {
    const row = db.prepare('SELECT packed FROM blobs WHERE sha = ?').get(sha)
    if (!row) {
      throw new Error(`missing blob ${sha}`)
    }
    return zlib.zstdDecompressSync(row.packed).toString('utf8')
  }

  /**
   * 写入一批事件。整批一个事务；重复事件幂等（不计入 accepted/streams）；
   * seq 跳号记 stream_gaps。返回本批统计，供桥端点与等价闸读取。
   */
  function ingestBatch(batch) {
    if (typeof batch !== 'object' || batch === null || batch.v !== 1 || !Array.isArray(batch.events)) {
      throw new InvalidBatchError('批次形状应为 { v: 1, events: [] }')
    }
    if (batch.events.length > MAX_BATCH_EVENTS) {
      throw new InvalidBatchError(`单批事件数超过上限 ${MAX_BATCH_EVENTS}`)
    }
    const envelopes = batch.events.map(normalizeEnvelope)
    const stamps = new Map()
    const result = { accepted: 0, duplicates: 0, gaps: 0, instances: new Map() }

    db.exec('BEGIN')
    try {
      for (const envelope of envelopes) {
        const key = `${envelope.gatewayInstanceId}|${envelope.workspaceId}|${envelope.sessionRef}`
        let stamp = stamps.get(key)
        if (!stamp) {
          const row = selectStream.get(envelope.gatewayInstanceId, envelope.workspaceId, envelope.sessionRef)
          stamp = { lastSeq: row ? row.last_seq : 0, count: row ? row.event_count : 0 }
          stamps.set(key, stamp)
        }
        if (selectEvent.get(envelope.gatewayInstanceId, envelope.workspaceId, envelope.sessionRef, envelope.seq)) {
          result.duplicates += 1
          continue
        }
        if (envelope.seq > stamp.lastSeq + 1) {
          insertGap.run(
            envelope.gatewayInstanceId, envelope.workspaceId, envelope.sessionRef,
            stamp.lastSeq + 1, envelope.seq - 1, nowMs(),
          )
          result.gaps += 1
        }
        const payloadText = envelope.data === undefined ? null : JSON.stringify(envelope.data)
        insertEvent.run(
          envelope.gatewayInstanceId, envelope.workspaceId, envelope.sessionRef, envelope.seq,
          envelope.type, envelope.timeMs,
          payloadText === null ? null : putBlob(payloadText),
          payloadText === null ? 0 : Buffer.byteLength(payloadText, 'utf8'),
          payloadText === null ? null : payloadText.slice(0, PREVIEW_MAX_CHARS),
          nowMs(),
        )
        stamp.lastSeq = Math.max(stamp.lastSeq, envelope.seq)
        stamp.count += 1
        upsertStream.run(
          envelope.gatewayInstanceId, envelope.workspaceId, envelope.sessionRef,
          stamp.lastSeq, stamp.count,
        )
        result.accepted += 1
        result.instances.set(envelope.gatewayInstanceId, envelope.workspaceId)
      }
      const receivedAt = nowMs()
      for (const [instanceId, workspaceId] of result.instances) {
        touchInstance.run(instanceId, workspaceId, receivedAt, receivedAt, result.accepted)
      }
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
    return result
  }

  /** 每个已入库命名空间的统计（按实例分组，不跨实例求和）。 */
  function stats() {
    const streams = db.prepare(`
      SELECT gateway_instance_id, workspace_id, session_ref, last_seq, event_count
      FROM streams ORDER BY gateway_instance_id, session_ref
    `).all()
    const instances = db.prepare(`
      SELECT gateway_instance_id, workspace_id, first_seen_ms, last_seen_ms, event_count
      FROM gateway_instances ORDER BY first_seen_ms
    `).all()
    const blobs = db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(raw_bytes), 0) AS rawBytes FROM blobs').get()
    const gaps = db.prepare('SELECT COUNT(*) AS n FROM stream_gaps').get()
    return {
      formatVersion: EVENT_STORE_FORMAT_VERSION,
      instances,
      streams,
      blobs: { count: blobs.n, rawBytes: blobs.rawBytes },
      gapCount: gaps.n,
    }
  }

  /**
   * 与网关内存快照对账（零漂移判据：drift 空且 gaps 空）。
   * 只对快照里的实例做对账；不跨实例求和（两次网关启动是两个流）。
   */
  function reconcile(snapshot) {
    const drift = []
    const instanceId = snapshot.gatewayInstanceId
    const workspaceId = snapshot.workspaceId
    const seen = new Set()
    for (const stream of snapshot.streams ?? []) {
      const key = `${workspaceId}|${stream.sessionRef}`
      seen.add(key)
      const row = selectStream.get(instanceId, workspaceId, stream.sessionRef)
      if (!row) {
        drift.push({ kind: 'missing-stream', sessionRef: stream.sessionRef, lastSeq: stream.lastSeq })
        continue
      }
      if (row.last_seq !== stream.lastSeq) {
        drift.push({ kind: 'seq-mismatch', sessionRef: stream.sessionRef, db: row.last_seq, gateway: stream.lastSeq })
      }
      if (row.event_count !== stream.eventCount) {
        drift.push({
          kind: 'count-mismatch', sessionRef: stream.sessionRef, db: row.event_count, gateway: stream.eventCount,
        })
      }
    }
    for (const row of listAllStreams.all()) {
      if (row.gateway_instance_id !== instanceId) {
        continue
      }
      if (!seen.has(`${row.workspace_id}|${row.session_ref}`)) {
        drift.push({ kind: 'extra-stream', sessionRef: row.session_ref, db: row.last_seq })
      }
    }
    const gaps = db.prepare(`
      SELECT gateway_instance_id, workspace_id, session_ref, from_seq, to_seq
      FROM stream_gaps WHERE gateway_instance_id = ? ORDER BY session_ref, from_seq
    `).all(instanceId)
    return { ok: drift.length === 0 && gaps.length === 0, drift, gaps }
  }

  /** canonical dump：按主键排序的事件行 + 按 sha 排序的 blob 摘要（不含 received_at）。 */
  function canonicalDump() {
    const eventRows = db.prepare(`
      SELECT gateway_instance_id, workspace_id, session_ref, seq, type, time_ms, payload_sha, payload_bytes, preview
      FROM events ORDER BY gateway_instance_id, workspace_id, session_ref, seq
    `).all()
    const blobRows = db.prepare('SELECT sha, codec, raw_bytes, packed FROM blobs ORDER BY sha').all()
    const lines = eventRows.map(row => JSON.stringify({
      gatewayInstanceId: row.gateway_instance_id,
      workspaceId: row.workspace_id,
      sessionRef: row.session_ref,
      seq: row.seq,
      type: row.type,
      timeMs: row.time_ms,
      payloadSha: row.payload_sha,
      payloadBytes: row.payload_bytes,
      preview: row.preview,
    }))
    for (const row of blobRows) {
      lines.push(JSON.stringify({
        sha: row.sha,
        codec: row.codec,
        rawBytes: row.raw_bytes,
        contentSha: sha256Hex(zlib.zstdDecompressSync(row.packed).toString('utf8')),
      }))
    }
    return lines.join('\n')
  }

  /** 从库重建信封流（canonical 键序，data 解开），供回放一致性比较。 */
  function listEnvelopes(instanceId) {
    const rows = instanceId
      ? db.prepare(`
        SELECT * FROM events WHERE gateway_instance_id = ?
        ORDER BY gateway_instance_id, workspace_id, session_ref, seq
      `).all(instanceId)
      : db.prepare(`
        SELECT * FROM events ORDER BY gateway_instance_id, workspace_id, session_ref, seq
      `).all()
    return rows.map(row => ({
      v: 1,
      gatewayInstanceId: row.gateway_instance_id,
      workspaceId: row.workspace_id,
      sessionRef: row.session_ref,
      seq: row.seq,
      type: row.type,
      timeMs: row.time_ms,
      ...(row.payload_sha === null ? {} : { data: JSON.parse(getBlob(row.payload_sha)) }),
    }))
  }

  function close() {
    db.close()
  }

  return { db, ingestBatch, stats, reconcile, canonicalDump, listEnvelopes, close }
}

/**
 * 回放 spool 文件到库：spool 是网关侧 append-only 事件流（一行一个信封）。
 * 每 128 行一批走同一 ingestBatch 路径，保证"回放"与"实时投递"写库语义完全一致。
 */
export function replaySpool(store, spoolFiles, { batchSize = 128 } = {}) {
  let accepted = 0
  let duplicates = 0
  for (const file of spoolFiles) {
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(line => line.trim() !== '')
    for (let offset = 0; offset < lines.length; offset += batchSize) {
      const chunk = lines.slice(offset, offset + batchSize).map(line => JSON.parse(line))
      const result = store.ingestBatch({ v: 1, events: chunk })
      accepted += result.accepted
      duplicates += result.duplicates
    }
  }
  return { accepted, duplicates }
}

/** 列出 spool 目录下的事件流文件（按文件名排序，保证回放顺序确定）。 */
export function listSpoolFiles(spoolDir) {
  if (!fs.existsSync(spoolDir)) {
    return []
  }
  return fs.readdirSync(spoolDir)
    .filter(name => name.endsWith('.jsonl'))
    .sort()
    .map(name => path.join(spoolDir, name))
}
