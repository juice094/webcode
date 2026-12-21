// 宿主能力桥与工具适配层验证（零依赖 node --test，HTTP 走真 loopback）。

import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createPairingBridge } from '../pairingBridge.js'
import {
  createHostBridgeHandler,
  HOST_CONTEXT_PATH,
  HOST_EXECUTE_PATH,
  HOST_TOOLS_PATH,
} from '../hostBridge.js'
import { HOST_MAX_BODY_BYTES, HOST_TOKEN_HEADER } from '../protocol.contract.js'
import { planWebcodeToolCall, resolveWorkspaceTarget } from '../hostToolAdapter.js'

const TOKEN = '0123456789abcdef0123456789abcdef'
const PRIMARY = process.platform === 'win32' ? 'C:\\ws\\agent-ops' : '/ws/agent-ops'
const SECONDARY = process.platform === 'win32' ? 'C:\\ws\\subagents' : '/ws/subagents'
const silentLog = () => {}

async function startBridge(overrides = {}) {
  const bridge = createPairingBridge({
    ask: async () => false,
    log: silentLog,
    ...overrides,
  })
  const port = await bridge.listen(0)
  return { base: `http://127.0.0.1:${port}`, close: () => bridge.close() }
}

async function post(base, route, body, token = TOKEN) {
  const response = await fetch(`${base}${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { [HOST_TOKEN_HEADER]: token } : {}) },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
  return { status: response.status, body: await response.json() }
}

test('adapter: resolves default root, secondary root prefix, and rejects escapes/absolute paths', () => {
  const opts = { primaryRoot: PRIMARY, allowedRoots: [PRIMARY, SECONDARY] }
  const first = resolveWorkspaceTarget('scripts/a.py', PRIMARY, opts.allowedRoots)
  assert.equal(first.error, undefined)
  assert.ok(first.absolutePath.endsWith('a.py'))

  const second = resolveWorkspaceTarget('subagents/AGENTS.md', PRIMARY, opts.allowedRoots)
  assert.ok(second.absolutePath.endsWith('AGENTS.md'))

  assert.ok(resolveWorkspaceTarget('../secret.md', PRIMARY, opts.allowedRoots).error)
  assert.ok(resolveWorkspaceTarget('C:/Windows/win.ini', PRIMARY, opts.allowedRoots).error)
})

test('adapter: supports ../ sibling roots, in-root absolute paths, and blocks symlink escapes without leaking host paths', () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'webcode-adapter-'))
  const rootA = path.join(parent, 'agent-ops')
  const rootB = path.join(parent, 'subagents')
  const outside = path.join(parent, 'outside')
  fs.mkdirSync(rootA)
  fs.mkdirSync(rootB)
  fs.mkdirSync(outside)
  fs.writeFileSync(path.join(rootB, 'AGENTS.md'), '# rules\n')
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret\n')
  fs.symlinkSync(outside, path.join(rootA, 'escape-link'), process.platform === 'win32' ? 'junction' : 'dir')
  try {
    const opts = { primaryRoot: rootA, allowedRoots: [rootA, rootB] }

    const sibling = resolveWorkspaceTarget('../subagents/AGENTS.md', rootA, opts.allowedRoots)
    assert.equal(sibling.error, undefined)
    assert.equal(sibling.root, rootB)
    assert.equal(sibling.absolutePath, path.join(rootB, 'AGENTS.md'))

    const absolute = resolveWorkspaceTarget(path.join(rootB, 'AGENTS.md'), rootA, opts.allowedRoots)
    assert.equal(absolute.error, undefined)
    assert.equal(absolute.root, rootB)

    const escaped = resolveWorkspaceTarget('escape-link/secret.txt', rootA, opts.allowedRoots)
    assert.match(escaped.error, /outside every mounted root|inside the workspace/)
    assert.ok(!escaped.error.includes(parent), 'error must not leak host absolute paths')

    const outsideAbsolute = resolveWorkspaceTarget(path.join(outside, 'secret.txt'), rootA, opts.allowedRoots)
    assert.ok(outsideAbsolute.error)
    assert.ok(!outsideAbsolute.error.includes(parent), 'absolute escape must not echo host paths')
  } finally {
    fs.rmSync(parent, { recursive: true, force: true })
  }
})

test('adapter: maps read_file range, substring grep escaping, and edit dryRun', () => {
  const scope = { primaryRoot: PRIMARY, allowedRoots: [PRIMARY] }
  const read = planWebcodeToolCall('read_file', { path: 'a.md', start_line: 10, end_line: 15 }, scope)
  assert.equal(read.calls[0].name, 'read')
  assert.equal(read.calls[0].parameters.offset, 10)
  assert.equal(read.calls[0].parameters.limit, 6)

  const grep = planWebcodeToolCall('search_code', { query: 'foo.bar', match: 'substring' }, scope)
  assert.equal(grep.calls[0].parameters.pattern, 'foo\\.bar')

  const dry = planWebcodeToolCall('edit_file', { path: 'a.md', edits: [{ oldText: 'x', newText: 'y' }], dryRun: true }, scope)
  assert.equal(dry.dryRun, true)
  assert.equal(dry.calls.length, 0)
})

test('adapter: quiet is accepted on write/execute tools without changing the native call plan', () => {
  const scope = { primaryRoot: PRIMARY, allowedRoots: [PRIMARY] }
  const executePlain = planWebcodeToolCall('execute_command', { command: 'echo hi', path: '.' }, scope)
  const executeQuiet = planWebcodeToolCall('execute_command', { command: 'echo hi', path: '.', quiet: true }, scope)
  assert.deepEqual(executeQuiet, executePlain)
  assert.equal('quiet' in executeQuiet.calls[0].parameters, false)

  const writePlain = planWebcodeToolCall('write_file', { path: 'a.md', content: 'x' }, scope)
  const writeQuiet = planWebcodeToolCall('write_file', { path: 'a.md', content: 'x', quiet: true }, scope)
  assert.deepEqual(writeQuiet, writePlain)

  const edits = [{ oldText: 'x', newText: 'y' }]
  const editPlain = planWebcodeToolCall('edit_file', { path: 'a.md', edits }, scope)
  const editQuiet = planWebcodeToolCall('edit_file', { path: 'a.md', edits, quiet: true }, scope)
  assert.deepEqual(editQuiet, editPlain)
})

test('host bridge: rejects missing/wrong token and oversized bodies', async () => {
  const handler = createHostBridgeHandler({ hostToken: TOKEN, log: silentLog })
  const { base, close } = await startBridge({ hostBridgeHandler: handler })
  try {
    assert.equal((await post(base, HOST_CONTEXT_PATH, { roots: [PRIMARY] }, '')).status, 401)
    assert.equal((await post(base, HOST_CONTEXT_PATH, { roots: [PRIMARY] }, 'wrong')).status, 401)
    const huge = 'x'.repeat(HOST_MAX_BODY_BYTES + 1)
    assert.equal((await post(base, HOST_CONTEXT_PATH, huge)).status, 413)
  } finally {
    await close()
  }
})

test('host bridge: serves context and tools from injected providers', async () => {
  const handler = createHostBridgeHandler({
    hostToken: TOKEN,
    log: silentLog,
    contextProvider: async scope => ({
      rulesMarkdown: `roots=${scope.roots.length}`,
      ...(scope.agentPreset ? { roleMarkdown: `role=${scope.agentPreset}` } : {}),
      skills: [{ name: 'demo' }],
    }),
    toolLister: async () => [{ name: 'read', parameters: { type: 'object' } }],
  })
  const { base, close } = await startBridge({ hostBridgeHandler: handler })
  try {
    const ctx = await post(base, HOST_CONTEXT_PATH, { roots: [PRIMARY, SECONDARY], primaryRoot: PRIMARY })
    assert.equal(ctx.status, 200)
    assert.equal(ctx.body.rulesMarkdown, 'roots=2')
    assert.equal(ctx.body.skills[0].name, 'demo')

    const withRole = await post(base, HOST_CONTEXT_PATH, {
      roots: [PRIMARY],
      primaryRoot: PRIMARY,
      agentPreset: 'review',
    })
    assert.equal(withRole.status, 200)
    assert.equal(withRole.body.roleMarkdown, 'role=review')

    const tools = await post(base, HOST_TOOLS_PATH, { roots: [PRIMARY] })
    assert.equal(tools.status, 200)
    assert.equal(tools.body.tools[0].name, 'read')
  } finally {
    await close()
  }
})

test('host bridge: executes adapted read_file, dryRun edit without writing, and blocks path escape', async () => {
  const calls = []
  const handler = createHostBridgeHandler({
    hostToken: TOKEN,
    log: silentLog,
    executeNative: async (name, parameters) => {
      calls.push({ name, parameters })
      if (name === 'read') {return { text: '1\talpha\n2\tbeta\n3\tgamma', isError: false }}
      return { text: 'ok', isError: false }
    },
  })
  const { base, close } = await startBridge({ hostBridgeHandler: handler })
  try {
    const read = await post(base, HOST_EXECUTE_PATH, {
      name: 'read_file',
      arguments: { path: 'a.md', tail: 2 },
      roots: [PRIMARY],
      primaryRoot: PRIMARY,
    })
    assert.equal(read.status, 200)
    assert.equal(read.body.isError, false)
    assert.equal(read.body.content[0].text, 'beta\ngamma')
    assert.equal(calls[0].name, 'read')

    const dry = await post(base, HOST_EXECUTE_PATH, {
      name: 'edit_file',
      arguments: { path: 'a.md', edits: [{ oldText: 'beta', newText: 'BETA' }], dryRun: true },
      roots: [PRIMARY],
      primaryRoot: PRIMARY,
    })
    assert.equal(dry.status, 200)
    assert.equal(dry.body.isError, false)
    assert.match(dry.body.content[0].text, /dryRun: 1 edit\(s\) matched/)
    assert.equal(calls.filter(call => call.name === 'edit').length, 0, 'dryRun must never call edit')

    const escape = await post(base, HOST_EXECUTE_PATH, {
      name: 'write_file',
      arguments: { path: '../outside.txt', content: 'x' },
      roots: [PRIMARY],
      primaryRoot: PRIMARY,
    })
    assert.equal(escape.status, 200)
    assert.equal(escape.body.isError, true)
    assert.match(escape.body.content[0].text, /inside the workspace/)
    assert.equal(calls.filter(call => call.name === 'write').length, 0)
  } finally {
    await close()
  }
})

test('host bridge: quiet arguments pass through to the adapter and failures keep full stderr', async () => {
  const calls = []
  const handler = createHostBridgeHandler({
    hostToken: TOKEN,
    log: silentLog,
    executeNative: async (name, parameters) => {
      calls.push({ name, parameters })
      if (name === 'pwsh' || name === 'bash') {
        return String(parameters.command).includes('fail')
          ? { text: 'exit code 3\nstderr: quiet-failure-detail', isError: true }
          : { text: 'Command completed successfully.', isError: false }
      }
      return { text: 'ok', isError: false }
    },
  })
  const { base, close } = await startBridge({ hostBridgeHandler: handler })
  try {
    const ok = await post(base, HOST_EXECUTE_PATH, {
      name: 'execute_command',
      arguments: { command: 'echo hi', path: '.', quiet: true },
      roots: [PRIMARY],
      primaryRoot: PRIMARY,
    })
    assert.equal(ok.status, 200)
    assert.equal(ok.body.isError, false)
    assert.equal(ok.body.success, true)
    const okCall = calls.at(-1)
    assert.equal(okCall.parameters.command, 'echo hi')
    assert.equal('quiet' in okCall.parameters, false, 'quiet must not leak into the native tool parameters')

    const failed = await post(base, HOST_EXECUTE_PATH, {
      name: 'execute_command',
      arguments: { command: 'fail now', path: '.', quiet: true },
      roots: [PRIMARY],
      primaryRoot: PRIMARY,
    })
    assert.equal(failed.status, 200)
    assert.equal(failed.body.isError, true)
    assert.equal(failed.body.success, false)
    assert.match(failed.body.content[0].text, /quiet-failure-detail/)

    const edit = await post(base, HOST_EXECUTE_PATH, {
      name: 'edit_file',
      arguments: { path: 'a.md', edits: [{ oldText: 'x', newText: 'y' }], quiet: true },
      roots: [PRIMARY],
      primaryRoot: PRIMARY,
    })
    assert.equal(edit.status, 200)
    assert.equal(edit.body.success, true)
    assert.equal(edit.body.isError, false)
    assert.equal(calls.at(-1).name, 'edit')
    assert.equal('quiet' in calls.at(-1).parameters, false)

    const write = await post(base, HOST_EXECUTE_PATH, {
      name: 'write_file',
      arguments: { path: 'a.md', content: 'x', quiet: true },
      roots: [PRIMARY],
      primaryRoot: PRIMARY,
    })
    assert.equal(write.status, 200)
    assert.equal(write.body.success, true)
    assert.equal(write.body.isError, false)
    assert.equal(calls.at(-1).name, 'write')
    assert.equal('quiet' in calls.at(-1).parameters, false)
  } finally {
    await close()
  }
})

