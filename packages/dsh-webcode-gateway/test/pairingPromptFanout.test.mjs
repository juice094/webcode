import test from 'node:test'
import assert from 'node:assert/strict'

import { askViaDshUi } from '../index.js'

test('pairing prompt fans out to every live root agent and accepts the first answer', async () => {
  const asks = []
  const agents = [
    { session: { header: { origin: 'main' } } },
    { session: { header: { origin: 'main' } } },
    { session: { header: { origin: 'subagent' } } },
  ]
  const userQuestions = {
    ask(request) {
      asks.push(request)
      if (asks.length === 1) {
        return new Promise((_, reject) => {
          request.signal.addEventListener('abort', () => reject(request.signal.reason), { once: true })
        })
      }
      return Promise.resolve({
        answers: [{ id: 'webcode-pairing-n1', selected: ['允许'] }],
      })
    },
  }
  const ctx = {
    get(name) {
      if (name === 'userQuestions') {return userQuestions}
      if (name === 'agents') {return { list: () => agents }}
      return undefined
    },
  }
  const approved = await askViaDshUi(ctx, {
    nonce: 'n1', siteName: 'DeepSeek', requestOrigin: 'https://chat.deepseek.com',
    workspaceName: 'react-weaver', workspaceRoot: 'C:/Users/22414/dev/react-weaver',
    agentPreset: 'standard', agentPresetName: '标准模式',
  }, new AbortController().signal)
  assert.equal(approved, true)
  assert.equal(asks.length, 2)
  assert.deepEqual(asks.map(request => request.agent), agents.slice(0, 2))
  assert.ok(asks.every(request => request.signal.aborted))
})

