// 配对审批桥核心验证（零依赖，node --test 直接跑）。
//
// ask 全部打桩：不碰 Cordis、不弹真 UI；HTTP 层用真 loopback 服务器
// （127.0.0.1 随机端口）——端点语义（nonce/超时/并发/重放）就是要过真 socket 才算数。

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPairingBridge, CONFIRM_PATH } from '../pairingBridge.js'

const PROMPT = {
  nonce: 'nonce-1',
  siteName: 'ChatGPT',
  requestOrigin: 'https://chatgpt.com',
  workspaceName: 'main',
}

const silentLog = () => {}

async function startBridge(ask, options = {}) {
  const bridge = createPairingBridge({ ask, log: silentLog, ...options })
  const port = await bridge.listen(0)
  return {
    bridge,
    port,
    url: `http://127.0.0.1:${port}${CONFIRM_PATH}`,
    close: () => bridge.close(),
  }
}

async function postConfirm(url, body) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: response.status, body: await response.json() }
}

test('批准：ask=true → 200 {approved:true}，询问体原样传给 ask', async () => {
  const seen = []
  const { url, close } = await startBridge(async (prompt, signal) => {
    seen.push({ prompt, aborted: signal.aborted })
    return true
  })
  try {
    const res = await postConfirm(url, PROMPT)
    assert.equal(res.status, 200)
    assert.deepEqual(res.body, { approved: true })
    assert.equal(seen.length, 1)
    assert.deepEqual(seen[0].prompt, PROMPT)
    assert.equal(seen[0].aborted, false, '正常应答不应 abort')
  } finally {
    await close()
  }
})

test('可选工作区字段：workspaceRoot/allowedRoots 透传给 ask；非法 allowedRoots 400', async () => {
  const seen = []
  const { url, close } = await startBridge(async (prompt) => {
    seen.push(prompt)
    return true
  })
  try {
    const withRoot = {
      ...PROMPT,
      workspaceRoot: 'C:\\ws\\agent-ops',
      allowedRoots: ['C:\\ws\\agent-ops', 'C:\\ws\\subagents'],
    }
    const res = await postConfirm(url, withRoot)
    assert.equal(res.status, 200)
    assert.deepEqual(seen[0].workspaceRoot, withRoot.workspaceRoot)
    assert.deepEqual(seen[0].allowedRoots, withRoot.allowedRoots)

    const bad = await postConfirm(url, { ...PROMPT, nonce: 'nonce-2', allowedRoots: 'not-an-array' })
    assert.equal(bad.status, 400)
    assert.equal(seen.length, 1, 'invalid allowedRoots must not reach ask')
  } finally {
    await close()
  }
})

test('拒绝：ask=false → 200 {approved:false}', async () => {
  const { url, close } = await startBridge(async () => false)
  try {
    const res = await postConfirm(url, PROMPT)
    assert.equal(res.status, 200)
    assert.equal(res.body.approved, false)
  } finally {
    await close()
  }
})

test('默认拒绝：ask 抛错（NO_PROVIDER 等）→ approved:false 带 reason', async () => {
  const { url, close } = await startBridge(async () => {
    throw new Error('no user-questions answerer accepted the request')
  })
  try {
    const res = await postConfirm(url, PROMPT)
    assert.equal(res.status, 200)
    assert.equal(res.body.approved, false)
    assert.match(res.body.reason, /no user-questions answerer/)
  } finally {
    await close()
  }
})

test('超时兜底：ask 永不 settle → timeoutMs 后拒绝且 abort 信号发出', async () => {
  let aborted = false
  const { url, close } = await startBridge(
    (_prompt, signal) => new Promise(() => {
      signal.addEventListener('abort', () => { aborted = true })
    }),
    { timeoutMs: 100 },
  )
  try {
    const started = Date.now()
    const res = await postConfirm(url, PROMPT)
    assert.equal(res.body.approved, false)
    assert.ok(Date.now() - started < 3000, '超时拒绝应有界')
    assert.equal(aborted, true, '超时必须 abort ask 的 signal（弹窗侧可收尾）')
  } finally {
    await close()
  }
})

test('nonce 一次性：消费后同 nonce 再来 → 403 replay，不再触发 ask', async () => {
  let asks = 0
  const { url, close } = await startBridge(async () => { asks += 1; return true })
  try {
    const first = await postConfirm(url, PROMPT)
    assert.equal(first.body.approved, true)
    const replay = await postConfirm(url, PROMPT)
    assert.equal(replay.status, 403)
    assert.equal(replay.body.error, 'replay')
    assert.equal(asks, 1, '重放不得再触发人工弹窗')
  } finally {
    await close()
  }
})

test('并发不串：两个 nonce 同时在问，逆序应答各归各', async () => {
  const resolvers = new Map()
  const { url, close } = await startBridge((prompt) => new Promise((resolve) => {
    resolvers.set(prompt.nonce, resolve)
  }))
  try {
    const firstPromise = postConfirm(url, { ...PROMPT, nonce: 'nonce-a' })
    const secondPromise = postConfirm(url, { ...PROMPT, nonce: 'nonce-b' })
    // 等两个询问都进入 pending
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(resolvers.size, 2)
    resolvers.get('nonce-b')(true)
    resolvers.get('nonce-a')(false)
    const [first, second] = await Promise.all([firstPromise, secondPromise])
    assert.equal(first.body.approved, false, 'nonce-a 应得 false')
    assert.equal(second.body.approved, true, 'nonce-b 应得 true')
  } finally {
    await close()
  }
})

test('进行中重放：同 nonce 在 pending 期间再来 → 403 replay', async () => {
  let resolveAsk
  const { url, close } = await startBridge(() => new Promise((resolve) => { resolveAsk = resolve }))
  try {
    const firstPromise = postConfirm(url, PROMPT)
    await new Promise((resolve) => setTimeout(resolve, 50))
    const replay = await postConfirm(url, PROMPT)
    assert.equal(replay.status, 403)
    resolveAsk(true)
    const first = await firstPromise
    assert.equal(first.body.approved, true)
  } finally {
    await close()
  }
})

test('畸形请求：缺 nonce / 非 JSON / GET → 拒绝且不进 ask', async () => {
  let asks = 0
  const { url, port, close } = await startBridge(async () => { asks += 1; return true })
  try {
    const noNonce = await postConfirm(url, { siteName: 'x' })
    assert.equal(noNonce.status, 400)

    const badJson = await fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: 'not-json',
    })
    assert.equal(badJson.status, 400)

    const get = await fetch(`http://127.0.0.1:${port}${CONFIRM_PATH}`)
    assert.equal(get.status, 404)

    const wrongPath = await postConfirm(`http://127.0.0.1:${port}/other`, PROMPT)
    assert.equal(wrongPath.status, 404)

    assert.equal(asks, 0)
  } finally {
    await close()
  }
})

test('关桥：进行中询问被 abort 并按拒绝收尾，端口释放', async () => {
  const bridge = createPairingBridge({
    ask: (_prompt, signal) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason))
    }),
    log: silentLog,
    timeoutMs: 60000,
  })
  const port = await bridge.listen(0)
  const url = `http://127.0.0.1:${port}${CONFIRM_PATH}`
  const pendingPromise = postConfirm(url, PROMPT).catch(() => null)
  await new Promise((resolve) => setTimeout(resolve, 50))
  await bridge.close()
  const res = await pendingPromise
  // 应答要么以 approved:false 收尾，要么连接随关桥断开——两者都是「不批准」。
  if (res !== null) {
    assert.equal(res.body.approved, false)
  }
  await assert.rejects(fetch(url, { method: 'POST' }), '关桥后端口应不再服务')
})

