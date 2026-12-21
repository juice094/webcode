// DSH 侧能力提供者：把宿主能力桥的三个回调接到真实 Cordis 服务上。
//
// 与 hostBridge.js 的分工：hostBridge 只管 HTTP/鉴权/协议形状，这里才接触 ctx。
// 所有对 ctx 的访问都做能力探测与异常兜底——DSH 服务缺席时返回空能力而非炸桥。

import { randomUUID } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'

/** 参与注入的工作区规则文件名（按优先级读取，AGENTS.md 存在时不重复读 CLAUDE.md）。 */
const RULE_FILE_CANDIDATES = Object.freeze(['USER_RULES.md', 'AGENTS.md', 'CLAUDE.md'])
/** 单份规则文件读取上限，字节（防超大文件撑爆初始化载荷）。 */
const MAX_RULE_FILE_BYTES = 64 * 1024
/** 允许经宿主桥执行的原生工具名（写锁与路径校验由 webcode + hostToolAdapter 双层把关）。 */
const BRIDGED_NATIVE_TOOLS = Object.freeze(['read', 'write', 'edit', 'glob', 'grep', 'pwsh', 'bash'])

/**
 * Cordis 0.3 起，直接读取未声明的 `ctx.skills` / `ctx.tools` 会抛
 * "cannot get property ... without inject"；能力桥是可选服务消费者，
 * 统一走 ctx.get 绕过注入要求，并兼容只提供属性的测试/旧宿主桩。
 */
function getHostService(ctx, name) {
  if (typeof ctx.get === 'function') {return ctx.get(name)}
  return ctx[name]
}

/** Live non-subagent agents whose selected tool root can supply native tools to the bridge. */
function listRootAgents(ctx) {
  const agents = getHostService(ctx, 'agents')
  if (!agents || typeof agents.list !== 'function') {return []}
  try {
    return (agents.list() ?? []).filter(agent => agent?.session?.header?.origin !== 'subagent')
  } catch {
    return []
  }
}

function agentPresetOf(agent) {
  return agent?.session?.header?.agentPreset ?? agent?.agentPreset
}

function definitionsForAgent(tools, agent) {
  try {
    const list = tools.getAll(agent)
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}

/**
 * Cordis 的工具注册表按作用域选择根：部署默认根（unscoped）可能是 PTC，
 * 只有 run_code；原生 read/write/edit 等由具体 Agent 的 preset 作用域提供。
 * 因此宿主桥必须借一个 live root Agent 的 scope 查询与执行，不能直接调用
 * 无 agent 的 ctx.tools.execute（那会报 unknown tool "read"）。
 */
function pickAgentForTools(ctx, tools, requiredNames, requestedPreset) {
  const candidates = listRootAgents(ctx).map(agent => ({
    agent,
    preset: agentPresetOf(agent),
    definitions: definitionsForAgent(tools, agent),
  })).filter(candidate => requiredNames.length > 0
    ? requiredNames.every(name => candidate.definitions.some(definition => definition?.name === name))
    : candidate.definitions.some(definition => BRIDGED_NATIVE_TOOLS.includes(definition?.name)))
  if (candidates.length === 0) {return undefined}
  return candidates.find(candidate => requestedPreset && candidate.preset === requestedPreset)
    ?? candidates[0]
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function readRuleFile(root, fileName) {
  const filePath = path.join(root, fileName)
  try {
    const info = await stat(filePath)
    if (!info.isFile()) {return null}
    const text = await readFile(filePath, 'utf8')
    return text.slice(0, MAX_RULE_FILE_BYTES).trimEnd()
  } catch {
    return null
  }
}

async function readRulesForRoot(root) {
  const sections = []
  for (const fileName of RULE_FILE_CANDIDATES) {
    const content = await readRuleFile(root, fileName)
    if (content !== null) {
      sections.push(`## ${path.basename(root)}/${fileName}\n${content || '(empty)'}`)
      if (fileName === 'AGENTS.md') {break}
    }
  }
  return sections
}

/**
 * 汇总全部已挂载根的规则，并附 DSH 统一技能目录。
 * 模型面不泄露宿主产品名（身份闸约束），只写中性标题。
 */
export function createDshContextProvider(ctx, options = {}) {
  const readRules = options.readRules ?? (async roots => {
    const groups = await Promise.all(roots.map(readRulesForRoot))
    return groups.flat()
  })
  const readRole = options.readRole ?? (async agentPreset => readRoleMarkdown(ctx, agentPreset))
  return async ({ roots = [], primaryRoot = null, agentPreset } = {}) => {
    // 等效于 DSH 新建会话：初始化上下文只取所选会话工作区的规则，不再把全部
    // 许可根（或网关主根锚点）的规则一起拼接注入。
    const selectedRoot = typeof primaryRoot === 'string' && primaryRoot.trim() !== ''
      ? primaryRoot
      : (roots[0] ?? null)
    const selectedRoots = selectedRoot ? [selectedRoot] : []
    const sections = selectedRoots.length > 0 ? await readRules(selectedRoots) : []
    const rulesMarkdown = sections.length > 0
      ? ['# Project Rules', 'The following project instructions were loaded from the selected workspace. Follow them for this session.', '', sections.join('\n\n')].join('\n')
      : ''
    const roleMarkdown = await readRole(agentPreset)
    const skillService = getHostService(ctx, 'skills')
    let skills = []
    if (typeof skillService?.list === 'function') {
      try {
        const list = await skillService.list({ cwd: selectedRoot ?? undefined })
        skills = (Array.isArray(list) ? list : []).map(skill => ({
          name: skill.name,
          description: skill.description ?? '',
          path: typeof skill.path === 'string' ? skill.path : undefined,
          source: String(skill.source ?? 'host'),
        }))
      } catch {
        skills = []
      }
    }
    return { rulesMarkdown, ...(roleMarkdown ? { roleMarkdown } : {}), skills }
  }
}

/** 把所选角色（agentPreset）的展示信息渲染为初始化上下文中的角色段。 */
async function readRoleMarkdown(ctx, requestedPreset) {
  const presets = getHostService(ctx, 'agentPresets')
  if (!presets || typeof presets.list !== 'function') {return ''}
  const requested = typeof requestedPreset === 'string' && requestedPreset.trim() !== ''
    ? requestedPreset.trim()
    : undefined
  const id = requested ?? (typeof presets.defaultId === 'string' ? presets.defaultId : undefined)
  if (!id) {return ''}
  let rows
  try {
    rows = await presets.list()
  } catch {
    return ''
  }
  const row = (Array.isArray(rows) ? rows : []).find(item => item?.id === id && item.broken === undefined)
  if (!row) {return ''}
  const name = typeof row.name === 'string' && row.name.trim() !== '' ? row.name.trim() : id
  const lines = ['# Session Role', `- Preset: ${name} (${id})`]
  if (typeof row.description === 'string' && row.description.trim() !== '') {
    lines.push(`- Focus: ${row.description.trim()}`)
  }
  lines.push('The user selected this role for this workspace session. Apply its stated focus while following the current task and the workspace instructions.')
  return lines.join('\n')
}

/** 列出宿主桥可补充给快照的原生工具 schema。 */
export function createDshToolLister(ctx) {
  return async (scope = {}) => {
    const tools = getHostService(ctx, 'tools')
    if (typeof tools?.getAll !== 'function') {return []}
    const picked = pickAgentForTools(ctx, tools, [], scope?.agentPreset)
    const definitions = picked?.definitions ?? tools.getAll()
    return (Array.isArray(definitions) ? definitions : [])
      .filter(definition => BRIDGED_NATIVE_TOOLS.includes(definition?.name))
      .map(definition => ({
        name: definition.name,
        description: definition.description ?? '',
        parameters: definition.parameters ?? { type: 'object', properties: {} },
      }))
  }
}

/** 经 ctx.tools.execute 独立执行单个原生工具（不绑定 DSH 会话日志）。 */
export function createDshNativeExecutor(ctx) {
  return async (name, parameters, { signal, agentPreset } = {}) => {
    const tools = getHostService(ctx, 'tools')
    if (typeof tools?.execute !== 'function') {
      return { text: 'Host tool execution service is unavailable.', isError: true }
    }
    let picked = pickAgentForTools(ctx, tools, [name], agentPreset)
    if (!picked) {
      let unscoped = []
      try {
        const list = tools.getAll()
        unscoped = Array.isArray(list) ? list : []
      } catch {
        unscoped = []
      }
      if (!unscoped.some(definition => definition?.name === name)) {
        return { text: `Host tool '${name}' is unavailable in the current agent scope.`, isError: true }
      }
      picked = undefined
    }
    const batch = await tools.execute({
      calls: [{ id: randomUUID(), type: 'tool-call', name, arguments: JSON.stringify(parameters ?? {}) }],
      signal,
      ...(picked ? { agent: picked.agent } : {}),
    })
    const result = Array.isArray(batch?.results) ? batch.results[0]?.result : undefined
    if (!isRecord(result)) {
      return { text: `Tool '${name}' returned no result.`, isError: true }
    }
    const text = (Array.isArray(result.content) ? result.content : [])
      .filter(block => block?.type === 'text' && typeof block.text === 'string')
      .map(block => block.text)
      .join('\n')
    return { text, isError: result.isError === true }
  }
}
