// DSH 新建会话选项到 webcode 连接选项的适配层（纯函数，可单测）。
//
// 工作区优先取 DSH workspaceRegistry 标题，并追加尚未收录的许可根（如 config-only 根）；
// 角色来自 agentPresets。两者都只输出展示所需的最小字段，不含宿主绝对路径。

import path from 'node:path'
import { computeWorkspaceId, normalizeRoot } from './pool.js'

const MAX_WORKSPACES = 32
const MAX_PRESETS = 32
const MAX_NAME_LENGTH = 120
const MAX_DESCRIPTION_LENGTH = 400

function trimText(value, maxLength) {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : ''
}

/**
 * 解析 workspaceRegistry 条目的主目录。
 * DSH 0.3 的 WorkspaceEntity 只有 defaultEnvironmentId（路径由 environments.mainDirectory 解析），
 * `.path` 只是 api-workspace-controller 投影出的 WorkspaceView DTO 字段；保留 `.path` 兼容旧版与测试桩。
 */
export function resolveWorkspacePath(registry, workspace) {
  const directPath = typeof workspace?.path === 'string' ? workspace.path.trim() : ''
  if (directPath) {return directPath}
  const environmentId = workspace?.defaultEnvironmentId
  const environments = registry?.environments
  if (!environmentId || typeof environments?.mainDirectory !== 'function') {return ''}
  try {
    const resolved = environments.mainDirectory(environmentId)
    return typeof resolved === 'string' ? resolved.trim() : ''
  } catch {
    return ''
  }
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {readonly string[]} roots 已许可根集合
 */
export async function resolveSessionOptions(ctx, roots, log = () => {}) {
  // 同一工作区可能以不同分隔符/大小写出现在 config 与 workspaceRegistry（例如
  // config 的 C:/… 与注册表的 C:\…）。连接选项的 workspaceId 必须用网关许可根
  // 的原字符串计算，否则 /v1/session/request 会用另一个 md5 判成 unknown-workspace。
  const licensedRootByKey = new Map(roots.map(root => [normalizeRoot(root), root]))
  const workspaces = []
  const seenPaths = new Set()
  const registry = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : undefined
  if (registry && typeof registry.list === 'function') {
    try {
      for (const workspace of registry.list()) {
        const root = resolveWorkspacePath(registry, workspace)
        if (!root) {continue}
        const key = normalizeRoot(root)
        const licensedRoot = licensedRootByKey.get(key)
        if (seenPaths.has(key) || !licensedRoot) {continue}
        const title = trimText(workspace.title ?? workspace.name, MAX_NAME_LENGTH) || path.basename(root)
        seenPaths.add(key)
        workspaces.push({ workspaceId: computeWorkspaceId(licensedRoot), workspaceName: title })
      }
    } catch (error) {
      log(`⚠️ workspaceRegistry 读取失败，连接选项回退到许可根：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  for (const root of roots) {
    const key = normalizeRoot(root)
    if (seenPaths.has(key)) {continue}
    seenPaths.add(key)
    workspaces.push({ workspaceId: computeWorkspaceId(root), workspaceName: path.basename(root) || root })
  }

  const agentPresets = []
  let defaultAgentPreset
  const presets = typeof ctx.get === 'function' ? ctx.get('agentPresets') : undefined
  if (presets && typeof presets.list === 'function') {
    try {
      const defaultId = typeof presets.defaultId === 'string' ? presets.defaultId : undefined
      if (defaultId) {defaultAgentPreset = defaultId.slice(0, MAX_NAME_LENGTH)}
      for (const row of await presets.list()) {
        if (!row || typeof row.id !== 'string' || row.id.trim() === '' || row.broken !== undefined) {continue}
        if (agentPresets.some(item => item.id === row.id)) {continue}
        const id = row.id.trim().slice(0, MAX_NAME_LENGTH)
        agentPresets.push({
          id,
          name: trimText(row.name, MAX_NAME_LENGTH) || id,
          description: trimText(row.description, MAX_DESCRIPTION_LENGTH),
          isDefault: id === defaultId,
        })
      }
    } catch (error) {
      log(`⚠️ agentPresets 读取失败，连接选项不含角色：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  return {
    workspaces: workspaces.slice(0, MAX_WORKSPACES),
    agentPresets: agentPresets.slice(0, MAX_PRESETS),
    ...(defaultAgentPreset ? { defaultAgentPreset } : {}),
  }
}
