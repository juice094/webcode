// resolveWorkspaceRoots 许可根合并验证：主根锚点稳定 + DSH 工作区注册表自动并入。

import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { Config, resolveWorkspaceRoots, workspaceRegistrySignature } from '../index.js'
import { normalizeRoot } from '../pool.js'

function makeCtx(registryPaths) {
  const lines = []
  return {
    lines,
    ctx: {
      get: (key) => key === 'workspaceRegistry'
        ? { list: () => registryPaths.map(p => ({ path: p })) }
        : undefined,
    },
    log: (line) => lines.push(line),
  }
}

test('resolveWorkspaceRoots：保留 workspaceRoots[0] 主根锚点，自动并入注册表其余工作区并去重', () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'webcode-roots-'))
  const anchor = path.join(parent, 'agent-ops')
  const subagents = path.join(parent, 'subagents')
  const docs = path.join(parent, 'docs')
  const missing = path.join(parent, 'missing')
  for (const dir of [anchor, subagents, docs]) {fs.mkdirSync(dir)}
  try {
    const { ctx, lines, log } = makeCtx([subagents, anchor, docs, missing])
    const config = Config({ workspaceRoots: [anchor] })
    const roots = resolveWorkspaceRoots(ctx, config, log)
    assert.deepEqual(roots.map(normalizeRoot), [anchor, subagents, docs].map(normalizeRoot))
    assert.equal(roots[0], anchor, '首根必须保持配置锚点，不随注册表 prepend 漂移')
    assert.ok(lines.some(line => line.includes(missing)), '应记录跳过不存在目录的日志')
  } finally {
    fs.rmSync(parent, { recursive: true, force: true })
  }
})

test('resolveWorkspaceRoots：解析新版 WorkspaceEntity 的 defaultEnvironmentId 并纳入签名', () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'webcode-roots-entity-'))
  const anchor = path.join(parent, 'agent-ops')
  const docs = path.join(parent, 'docs')
  for (const dir of [anchor, docs]) {fs.mkdirSync(dir)}
  let mainDir = docs
  const registry = {
    list: () => [
      { id: 'ws-anchor', defaultEnvironmentId: 'env-anchor', title: 'agent-ops' },
      { id: 'ws-docs', defaultEnvironmentId: 'env-docs', title: 'docs' },
    ],
    environments: {
      mainDirectory: id => (id === 'env-anchor' ? anchor : mainDir),
    },
  }
  const ctx = { get: key => (key === 'workspaceRegistry' ? registry : undefined) }
  try {
    const roots = resolveWorkspaceRoots(ctx, Config({ workspaceRoots: [anchor] }), () => {})
    assert.deepEqual(roots.map(normalizeRoot), [anchor, docs].map(normalizeRoot))
    const before = workspaceRegistrySignature(ctx)
    mainDir = anchor
    assert.notEqual(workspaceRegistrySignature(ctx), before, '主目录变化应改变注册表指纹')
  } finally {
    fs.rmSync(parent, { recursive: true, force: true })
  }
})

test('resolveWorkspaceRoots：includeRegistryRoots=false 保持严格白名单；超上限截断并记日志', () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'webcode-roots-strict-'))
  const a = path.join(parent, 'a')
  const b = path.join(parent, 'b')
  const c = path.join(parent, 'c')
  for (const dir of [a, b, c]) {fs.mkdirSync(dir)}
  try {
    const strict = makeCtx([b])
    const strictRoots = resolveWorkspaceRoots(strict.ctx, Config({
      workspaceRoots: [a],
      includeRegistryRoots: false,
    }), strict.log)
    assert.deepEqual(strictRoots, [a])

    const bounded = makeCtx([b, c])
    const lines = []
    const boundedRoots = resolveWorkspaceRoots(bounded.ctx, Config({
      workspaceRoots: [a],
      maxGateways: 2,
    }), (line) => lines.push(line))
    assert.deepEqual(boundedRoots.map(normalizeRoot), [a, b].map(normalizeRoot))
    assert.ok(lines.some(line => line.includes('超过上限')), '截断必须显式记日志')
  } finally {
    fs.rmSync(parent, { recursive: true, force: true })
  }
})
