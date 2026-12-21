// S4 事件端点验证（真 loopback socket + 真 SQLite，不投递真实网关）。
//
// 覆盖：令牌鉴权、批次形状、写库成功、畸形/超限/未接线回码，
// 以及「同一 loopback 服务器同时承载配对与事件两个路由」不互相污染。

import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createPairingBridge, CONFIRM_PATH, EVENTS_PATH } from '../pairingBridge.js'
import { openEventStore } from '../eventStore.js'

const TOKEN = 'event-token-for-test'
const INSTANCE = '11111111-1111-4111-8111-111111111111'
const WORKSPACE = 'abcdef0123456789'
const SILENT = () => {}

async function startBridge(deps = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'webcode-event-bridge-'))
  const store = openEventStore(path.join(root, 'events.sqlite'))
  const bridge = createPairingBridge({
    ask: async () => true,
    log: SILENT,
    timeoutMs: 500,
    ...(deps.withEvents === false
      ? {}
      : { eventToken: TOKEN, onEvents: batch => store.ingestBatch(batch) }),
    ...deps,
  })
  const port = await bridge.listen(0)
  return {
    root,
    store,
    bridge,
    port,
    eventsUrl: `http://127.0.0.1:${port}${EVENTS_PATH}`,
    close: async () => {
      await bridge.close()
      store.close()
      fs.rmSync(root, { recursive: true, force: true })
    },
  }
}

function envelope(seq, type) {
  return {
    v: 1,
    gatewayInstanceId: INSTANCE,
    workspaceId: WORKSPACE,
    sessionRef: '-',
    seq,
    type,
    timeMs: 1764300000000 + seq,
    data: { note: type },
  }
}

function postEvents(url, body, headers = {}) {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-webcode-event-token': TOKEN, ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  }).then(async response => ({ status: response.status, body: await response.json() }))
}

test('批准入库：合法批次 → 200 {accepted:n}，库里可查', async () => {
  const ctx = await startBridge()
  try {
    const events = [envelope(1, 'gateway/started'), envelope(2, 'tool/call')]
    const res = await postEvents(ctx.eventsUrl, { v: 1, events })
    assert.equal(res.status, 200)
    assert.deepEqual(res.body, { accepted: 2 })
    assert.equal(ctx.store.stats().streams[0].event_count, 2)
  } finally {
    await ctx.close()
  }
})

test('鉴权：缺令牌 / 错令牌 → 401，且不写库', async () => {
  const ctx = await startBridge()
  try {
    const body = { v: 1, events: [envelope(1, 'gateway/started')] }
    const missing = await fetch(ctx.eventsUrl, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    })
    assert.equal(missing.status, 401)
    const wrong = await postEvents(ctx.eventsUrl, body, { 'x-webcode-event-token': 'deadbeef' })
    assert.equal(wrong.status, 401)
    assert.equal(ctx.store.stats().streams.length, 0)
  } finally {
    await ctx.close()
  }
})

test('形状：非 JSON / 错版本 / 超批量 → 400；超大体积 → 413', async () => {
  const ctx = await startBridge()
  try {
    const badJson = await postEvents(ctx.eventsUrl, 'not-json')
    assert.equal(badJson.status, 400)

    const badVersion = await postEvents(ctx.eventsUrl, { v: 2, events: [] })
    assert.equal(badVersion.status, 400)

    const noEvents = await postEvents(ctx.eventsUrl, { v: 1 })
    assert.equal(noEvents.status, 400)

    const tooMany = await postEvents(ctx.eventsUrl, {
      v: 1, events: Array.from({ length: 513 }, (_, index) => envelope(index + 1, 'tool/call')),
    })
    assert.equal(tooMany.status, 400)

    const huge = await postEvents(ctx.eventsUrl, { v: 1, events: [], padding: 'x'.repeat(5 * 1024 * 1024) })
    assert.equal(huge.status, 413)
  } finally {
    await ctx.close()
  }
})

test('未接线：没有 onEvents 时事件端点回 503，配对端点不受影响', async () => {
  const ctx = await startBridge({ withEvents: false })
  try {
    const res = await postEvents(ctx.eventsUrl, { v: 1, events: [] })
    assert.equal(res.status, 503)
    assert.deepEqual(res.body, { error: 'events-disabled' })

    const pairing = await fetch(`http://127.0.0.1:${ctx.port}${CONFIRM_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ nonce: 'n1', siteName: 'ChatGPT', requestOrigin: 'https://chatgpt.com', workspaceName: 'main' }),
    })
    assert.equal(pairing.status, 200)
    assert.deepEqual(await pairing.json(), { approved: true })
  } finally {
    await ctx.close()
  }
})

test('双路由共存：配对/事件各自 404 不串，事件 GET 不写库', async () => {
  const ctx = await startBridge()
  try {
    const badPairingJson = await postEvents(`http://127.0.0.1:${ctx.port}${CONFIRM_PATH}`, { v: 1, events: [] })
    assert.equal(badPairingJson.status, 400, '配对端点不接受事件批次形状')

    const getEvents = await fetch(ctx.eventsUrl)
    assert.equal(getEvents.status, 404)

    const wrongPath = await postEvents(`http://127.0.0.1:${ctx.port}/other`, { v: 1, events: [] })
    assert.equal(wrongPath.status, 404)
    assert.equal(ctx.store.stats().streams.length, 0)
  } finally {
    await ctx.close()
  }
})

