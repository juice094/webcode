// DSH 新建会话选项（工作区 + agent preset 角色）到 webcode 连接上下文的适配验证。

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolveSessionOptions } from '../sessionOptions.js'
import { createDshContextProvider, createDshNativeExecutor, createDshToolLister } from '../hostCapability.js'
import { computeWorkspaceId } from '../pool.js'
import { waitForWorkspaceRegistry } from '../index.js'

const IS_WIN = process.platform === 'win32'
const ROOT_A = IS_WIN ? 'C:/ws/alpha' : '/ws/alpha'
const ROOT_B = IS_WIN ? 'C:/ws/beta' : '/ws/beta'
const PRESETS = [
  { id: 'standard', name: '标准模式', description: '通用编码 agent', order: 1 },
  { id: 'broken', name: '坏预设', broken: 'missing service' },
  { id: 'review', name: '笔记模式', description: '检索笔记并回答', order: 7 },
]

function fakeCtx({ registry, presets, skills } = {}) {
  const services = new Map()
  if (registry) {services.set('workspaceRegistry', registry)}
  if (presets) {services.set('agentPresets', presets)}
  if (skills) {services.set('skills', skills)}
  return {
    get: name => services.get(name),
  }
}

test('session options: workspaces come from workspaceRegistry, roles from agentPresets', async () => {
  const ctx = fakeCtx({
    registry: {
      list: () => [
        { id: 'dsh-a', path: IS_WIN ? 'C:\\ws\\alpha' : '/ws/alpha/', title: 'Alpha Workspace' },
        { id: 'dsh-b', path: IS_WIN ? 'c:/ws/beta' : '/ws/beta', title: 'Beta' },
        { id: 'dsh-c', path: IS_WIN ? 'C:/ws/unlicensed' : '/ws/unlicensed', title: 'Unlicensed' },
      ],
    },
    presets: {
      defaultId: 'standard',
      list: async () => PRESETS,
    },
  })
  const options = await resolveSessionOptions(ctx, [ROOT_A, ROOT_B])
  assert.deepEqual(options.workspaces, [
    { workspaceId: computeWorkspaceId(ROOT_A), workspaceName: 'Alpha Workspace' },
    { workspaceId: computeWorkspaceId(ROOT_B), workspaceName: 'Beta' },
  ])
  assert.notEqual(computeWorkspaceId(IS_WIN ? 'C:\\ws\\alpha' : '/ws/other'), computeWorkspaceId(ROOT_A))
  assert.deepEqual(options.agentPresets.map(item => item.id), ['standard', 'review'])
  assert.deepEqual(options.agentPresets.map(item => item.isDefault), [true, false])
  assert.equal(options.defaultAgentPreset, 'standard')
  assert.ok(!JSON.stringify(options).includes('/ws/'), 'options must not expose absolute host paths')
})

test('session options: without a registry the licensed roots are the backwards-compatible fallback', async () => {
  const options = await resolveSessionOptions(fakeCtx({}), [ROOT_A, ROOT_B])
  assert.deepEqual(options.workspaces.map(item => item.workspaceName), ['alpha', 'beta'])
  assert.deepEqual(options.agentPresets, [])
})

test('session options: appends unregistered licensed roots when registry is non-empty', async () => {
  const rootWeaver = IS_WIN ? 'C:/ws/react-weaver' : '/ws/react-weaver'
  const ctx = fakeCtx({
    registry: {
      list: () => [{ id: 'dsh-a', path: IS_WIN ? 'C:\\ws\\alpha' : '/ws/alpha/', title: 'Alpha Workspace' }],
    },
  })
  const options = await resolveSessionOptions(ctx, [ROOT_A, rootWeaver])
  assert.deepEqual(options.workspaces, [
    { workspaceId: computeWorkspaceId(ROOT_A), workspaceName: 'Alpha Workspace' },
    { workspaceId: computeWorkspaceId(rootWeaver), workspaceName: 'react-weaver' },
  ])
})

test('session options: resolves WorkspaceEntity defaultEnvironmentId via environments.mainDirectory', async () => {
  const directories = new Map([
    ['env-a', ROOT_A],
    ['env-b', ROOT_B],
  ])
  const ctx = fakeCtx({
    registry: {
      list: () => [
        { id: 'ws-a', defaultEnvironmentId: 'env-a', title: 'Alpha Entity' },
        { id: 'ws-b', defaultEnvironmentId: 'env-b', title: 'Beta Entity' },
        { id: 'ws-missing', defaultEnvironmentId: 'env-missing', title: 'Missing Env' },
      ],
      environments: {
        mainDirectory: id => {
          if (!directories.has(id)) {throw new Error(`unknown environment ${id}`)}
          return directories.get(id)
        },
      },
    },
  })
  const options = await resolveSessionOptions(ctx, [ROOT_B, ROOT_A])
  assert.deepEqual(options.workspaces, [
    { workspaceId: computeWorkspaceId(ROOT_A), workspaceName: 'Alpha Entity' },
    { workspaceId: computeWorkspaceId(ROOT_B), workspaceName: 'Beta Entity' },
  ])
})

test('context provider: only the selected workspace rules and the selected role are injected', async () => {
  const seenCwds = []
  const ctx = fakeCtx({
    presets: { defaultId: 'standard', list: async () => PRESETS },
    skills: { list: async input => { seenCwds.push(input.cwd); return [] } },
  })
  const provider = createDshContextProvider(ctx, {
    readRules: async roots => roots.map(root => `## ${root}\nrules`),
  })
  const result = await provider({ roots: [ROOT_A, ROOT_B], primaryRoot: ROOT_B, agentPreset: 'review' })
  assert.ok(result.rulesMarkdown.includes(ROOT_B), 'selected workspace rules must be injected')
  assert.ok(!result.rulesMarkdown.includes(ROOT_A), 'unselected workspace rules must not be injected')
  assert.match(result.rulesMarkdown, /selected workspace/)
  assert.match(result.roleMarkdown, /笔记模式/)
  assert.match(result.roleMarkdown, /\(review\)/)
  assert.match(result.roleMarkdown, /检索笔记并回答/)
  assert.deepEqual(seenCwds, [ROOT_B])
})

test('context provider: omitted role falls back to the DSH default preset', async () => {
  const ctx = fakeCtx({ presets: { defaultId: 'standard', list: async () => PRESETS } })
  const provider = createDshContextProvider(ctx, { readRules: async () => [] })
  const result = await provider({ roots: [ROOT_A], primaryRoot: ROOT_A })
  assert.match(result.roleMarkdown, /标准模式/)
  assert.match(result.roleMarkdown, /\(standard\)/)
})

test('startup waits for the asynchronously initialized workspaceRegistry before enumerating options', async () => {
  const registry = { list: () => [] }
  const ctx = {
    get: () => undefined,
    registry: {},
    inject: (names, callback) => {
      assert.deepEqual(names, ['workspaceRegistry'])
      setTimeout(() => callback({ get: name => (name === 'workspaceRegistry' ? registry : undefined) }), 80)
    },
  }
  const first = Date.now()
  const resolved = await waitForWorkspaceRegistry(ctx, 1000)
  assert.equal(resolved, registry)
  assert.ok(Date.now() - first >= 70)
  assert.ok(Date.now() - first < 1000)
})

test('host capability resolves optional Cordis services through ctx.get (no inject access)', async () => {
  const services = new Map([
    ['skills', { list: async () => [{ name: 'demo-skill', description: 'demo' }] }],
    ['tools', { getAll: () => [{ name: 'read', description: 'read a file', parameters: { type: 'object' } }] }],
    ['agentPresets', { defaultId: 'standard', list: async () => [{ id: 'standard', name: '标准模式' }] }],
  ])
  const ctx = {
    get: name => services.get(name),
    get skills() { throw new Error('cannot get property "skills" without inject') },
    get tools() { throw new Error('cannot get property "tools" without inject') },
  }
  const provider = createDshContextProvider(ctx, { readRules: async () => [] })
  const context = await provider({ roots: [ROOT_A], primaryRoot: ROOT_A, agentPreset: 'standard' })
  assert.equal(context.skills.length, 1)
  assert.equal(context.skills[0].name, 'demo-skill')
  assert.match(context.roleMarkdown, /标准模式/)
  const definitions = await createDshToolLister(ctx)()
  assert.deepEqual(definitions.map(item => item.name), ['read'])
})

test('native executor borrows a live root agent scope for preset-provided tools', async () => {
  const calls = []
  const agent = { session: { header: { origin: 'main', agentPreset: 'standard' } } }
  const tools = {
    getAll(scope) {
      return scope ? [{ name: 'read' }, { name: 'write' }] : [{ name: 'run_code' }]
    },
    async execute(input) {
      calls.push({ agent: input.agent, name: input.calls[0].name })
      return { results: [{ result: { content: [{ type: 'text', text: 'read-ok' }] } }] }
    },
  }
  const ctx = {
    get(name) {
      if (name === 'tools') {return tools}
      if (name === 'agents') {return { list: () => [agent] }}
      return undefined
    },
  }
  const result = await createDshNativeExecutor(ctx)('read', { file_path: '/ws/a.txt' }, { agentPreset: 'standard' })
  assert.deepEqual(result, { text: 'read-ok', isError: false })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].agent, agent)
  assert.equal(calls[0].name, 'read')
})
