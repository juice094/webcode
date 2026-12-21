// webcode 工具名 → DSH 原生工具的纯函数适配层（零 Cordis 依赖，可单测）。
//
// 模型面契约保持 webcode 原样（read_file / write_file / edit_file / execute_command /
// search_files / search_code，只收工作区相对路径）；进入 ctx.tools.execute 前先在本模块
// 解析为目标挂载根内的绝对路径并做防越界校验，再映射为 DSH 原生参数。

import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { normalizeRoot } from './pool.js'

/** 允许经宿主桥转发到 DSH 原生工具执行的 webcode 工具名。 */
export const BRIDGED_TOOL_NAMES = Object.freeze([
  'read_file',
  'write_file',
  'edit_file',
  'execute_command',
  'search_files',
  'search_code',
])

/** 命令缺省超时（与 webcode DEFAULT_COMMAND_EXECUTION_MS 一致）。 */
export const DEFAULT_COMMAND_TIMEOUT_MS = 60_000
/** 行号前缀（DSH read 输出形如 `12\t内容`）。 */
const LINE_NUMBER_PREFIX_RE = /^\d+\t/gm
/** unified diff hunk 头。 */
const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/
/** 错误提示中最多列出的挂载根数量（与 webcode workspacePath 对齐）。 */
const MAX_LISTED_WORKSPACE_ROOTS = 8

function isWindows() {
  return process.platform === 'win32'
}

function normalizeKey(value) {
  return isWindows() ? value.toLowerCase() : value
}

function isInsideRoot(candidate, root) {
  const rel = path.relative(root, candidate)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
}

function stripTrailingSeparators(value) {
  return value.replace(/[\\/]+$/, '') || value
}

function tryRealpath(target) {
  try {
    return realpathSync(target)
  } catch {
    return null
  }
}

/** 模型面错误只列挂载根目录名，不回显宿主绝对路径。 */
function outsideWorkspaceError(roots) {
  const names = roots.map(root => path.basename(root) || root)
  const listed = names.length <= MAX_LISTED_WORKSPACE_ROOTS
    ? names.join(', ')
    : `${names.slice(0, MAX_LISTED_WORKSPACE_ROOTS).join(', ')} (+${names.length - MAX_LISTED_WORKSPACE_ROOTS} more)`
  return `Security Error: path must stay inside the workspace. Mounted workspace roots: ${listed}. `
    + 'If the target lives in an unmounted repository, ask the user to add it as a workspace root first.'
}

function expandHomePath(value) {
  if (value === '~') {return homedir()}
  if (value.startsWith('~/') || value.startsWith('~\\')) {return path.join(homedir(), value.slice(2))}
  return value
}

/**
 * 防符号链接逃逸：向上回溯时一旦命中许可根即安全（兼容目标/根尚未落盘的场景）；
 * 在命中许可根之前解析出真实路径（如符号链接目录），则该真实路径必须仍在许可根内。
 */
function isRealpathWithinRoots(target, roots) {
  const realRoots = roots.map(root => tryRealpath(root) ?? root)
  let current = target
  for (;;) {
    const real = tryRealpath(current)
    if (real) {return realRoots.some(realRoot => isInsideRoot(real, realRoot))}
    if (roots.some(root => isInsideRoot(current, root))) {return true}
    const parent = path.dirname(current)
    if (parent === current) {return true}
    current = parent
  }
}

/**
 * 把 webcode 工作区相对路径解析为挂载根内的绝对路径。
 * 支持 `<根目录名>/<子路径>`、`../<兄弟根>/<子路径>`，以及落在许可根内的绝对路径 / ~/ 路径；
 * 越界与符号链接逃逸一律拒绝。
 */
export function resolveWorkspaceTarget(requestedPath, primaryRoot, allowedRoots = []) {
  const roots = [...new Set([primaryRoot, ...allowedRoots].filter(root => typeof root === 'string' && root.trim() !== ''))]
    .map(stripTrailingSeparators)
  const fallback = primaryRoot && roots.some(root => normalizeKey(root) === normalizeKey(stripTrailingSeparators(primaryRoot)))
    ? stripTrailingSeparators(primaryRoot)
    : roots[0]
  if (!fallback) {
    return { error: 'Security Error: A workspace folder is required.' }
  }
  const raw = typeof requestedPath === 'string' ? requestedPath.trim() : ''
  if (raw.includes('\0')) {
    return { error: 'Security Error: path must not contain null bytes.' }
  }
  const expanded = expandHomePath(raw)
  if (/^[A-Za-z]:/.test(expanded) || expanded.startsWith('\\\\') || path.isAbsolute(expanded)) {
    const candidate = path.resolve(expanded)
    const realRoots = roots.map(root => tryRealpath(root) ?? root)
    const owningRoot = roots.find(root => isInsideRoot(candidate, root))
    if (owningRoot) {return { root: owningRoot, absolutePath: candidate }}
    const realCandidate = tryRealpath(candidate)
    const realIndex = realCandidate ? realRoots.findIndex(realRoot => isInsideRoot(realCandidate, realRoot)) : -1
    if (realIndex >= 0) {return { root: roots[realIndex], absolutePath: realCandidate }}
    return { error: outsideWorkspaceError(roots) }
  }
  const segments = raw.split(/[\\/]+/).filter(segment => segment !== '' && segment !== '.')
  let baseRoot = fallback
  if (segments.length > 0) {
    const firstKey = normalizeKey(segments[0])
    const matched = roots.find(root => normalizeKey(path.basename(root)) === firstKey)
    if (matched) {
      baseRoot = matched
      segments.shift()
    }
  }
  const absolutePath = path.resolve(baseRoot, ...segments)
  const owningRoot = roots.find(root => isInsideRoot(absolutePath, root))
  if (!owningRoot) {
    return { error: outsideWorkspaceError(roots) }
  }
  if (!isRealpathWithinRoots(absolutePath, roots)) {
    return { error: outsideWorkspaceError(roots) }
  }
  return { root: owningRoot, absolutePath }
}

function adaptReadFile(args, primaryRoot, allowedRoots) {
  const target = resolveWorkspaceTarget(args.path, primaryRoot, allowedRoots)
  if (target.error) {return { error: target.error }}
  const parameters = { file_path: target.absolutePath }
  if (Number.isInteger(args.start_line) && args.start_line >= 1) {
    parameters.offset = args.start_line
    if (Number.isInteger(args.end_line) && args.end_line >= args.start_line) {
      parameters.limit = args.end_line - args.start_line + 1
    }
  } else if (Number.isInteger(args.head) && args.head >= 1) {
    parameters.limit = args.head
  }
  return {
    calls: [{ name: 'read', parameters }],
    postProcess: {
      tail: Number.isInteger(args.tail) && args.tail >= 1 ? args.tail : null,
      stripLineNumbers: args.show_line_numbers !== true,
    },
  }
}

function adaptWriteFile(args, primaryRoot, allowedRoots) {
  const target = resolveWorkspaceTarget(args.path, primaryRoot, allowedRoots)
  if (target.error) {return { error: target.error }}
  return { calls: [{ name: 'write', parameters: { file_path: target.absolutePath, content: String(args.content ?? '') } }] }
}

function parsePatchEdits(patch) {
  const lines = String(patch).split(/\r?\n/)
  const edits = []
  let current = null
  for (const line of lines) {
    const header = HUNK_HEADER_RE.exec(line)
    if (header) {
      if (current && current.oldLines.length > 0) {edits.push(current)}
      current = { oldLines: [], newLines: [] }
      continue
    }
    if (!current || line.startsWith('\\')) {continue}
    if (line.startsWith('-')) {current.oldLines.push(line.slice(1))}
    else if (line.startsWith('+')) {current.newLines.push(line.slice(1))}
    else if (line.startsWith(' ')) {
      current.oldLines.push(line.slice(1))
      current.newLines.push(line.slice(1))
    }
  }
  if (current && current.oldLines.length > 0) {edits.push(current)}
  return edits.map(edit => ({
    old_string: edit.oldLines.join('\n'),
    new_string: edit.newLines.join('\n'),
    replace_all: false,
  }))
}

function adaptEditFile(args, primaryRoot, allowedRoots) {
  const target = resolveWorkspaceTarget(args.path, primaryRoot, allowedRoots)
  if (target.error) {return { error: target.error }}
  const dryRun = args.dryRun === true
  let edits = []
  if (Array.isArray(args.edits) && args.edits.length > 0) {
    edits = args.edits.map(edit => ({
      old_string: String(edit?.oldText ?? ''),
      new_string: String(edit?.newText ?? ''),
      replace_all: edit?.replaceAll === true,
    }))
  } else if (typeof args.patch === 'string' && args.patch.trim() !== '') {
    edits = parsePatchEdits(args.patch)
  }
  if (edits.length === 0 || edits.some(edit => edit.old_string === '')) {
    return { error: 'edit_file requires non-empty edits or a unified diff patch with @@ hunks.' }
  }
  return {
    edits,
    filePath: target.absolutePath,
    dryRun,
    calls: dryRun ? [] : edits.map(edit => ({ name: 'edit', parameters: { file_path: target.absolutePath, ...edit } })),
  }
}

function adaptExecuteCommand(args, primaryRoot, allowedRoots) {
  const target = resolveWorkspaceTarget(args.path ?? '', primaryRoot, allowedRoots)
  if (target.error) {return { error: target.error }}
  const timeout = Number.isInteger(args.timeout) && args.timeout >= 1000 ? args.timeout : DEFAULT_COMMAND_TIMEOUT_MS
  return {
    calls: [{
      name: isWindows() ? 'pwsh' : 'bash',
      parameters: {
        description: typeof args.description === 'string' && args.description.trim() !== ''
          ? args.description.trim().slice(0, 80)
          : 'Run workspace shell command',
        command: String(args.command ?? ''),
        workdir: target.absolutePath,
        timeoutMs: timeout,
      },
    }],
  }
}

function adaptSearchFiles(args, primaryRoot, allowedRoots) {
  const target = resolveWorkspaceTarget(args.path ?? '', primaryRoot, allowedRoots)
  if (target.error) {return { error: target.error }}
  return { calls: [{ name: 'glob', parameters: { pattern: String(args.query ?? '*'), path: target.absolutePath } }] }
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function adaptSearchCode(args, primaryRoot, allowedRoots) {
  const target = resolveWorkspaceTarget(args.path ?? '', primaryRoot, allowedRoots)
  if (target.error) {return { error: target.error }}
  const rawQuery = String(args.query ?? '')
  const parameters = {
    pattern: args.match === 'regex' ? rawQuery : escapeRegExp(rawQuery),
    path: target.absolutePath,
  }
  if (typeof args.include === 'string' && args.include.trim() !== '') {parameters.include = args.include.trim()}
  return { calls: [{ name: 'grep', parameters }] }
}

/**
 * 将一次 webcode 工具调用映射为 DSH 调用计划。
 * @returns {{ error?: string, calls?: Array<{name: string, parameters: object}>, edits?: object[], filePath?: string, dryRun?: boolean, postProcess?: object }}
 */
export function planWebcodeToolCall(name, args = {}, { primaryRoot = null, allowedRoots = [] } = {}) {
  const roots = Array.isArray(allowedRoots) ? allowedRoots.map(root => normalizeRoot(root)) : []
  switch (name) {
    case 'read_file': return adaptReadFile(args, primaryRoot, roots)
    case 'write_file': return adaptWriteFile(args, primaryRoot, roots)
    case 'edit_file': return adaptEditFile(args, primaryRoot, roots)
    case 'execute_command': return adaptExecuteCommand(args, primaryRoot, roots)
    case 'search_files': return adaptSearchFiles(args, primaryRoot, roots)
    case 'search_code': return adaptSearchCode(args, primaryRoot, roots)
    default: return { error: `Tool '${name}' is not bridged to the host runtime.` }
  }
}

/** 应用 read_file 的后处理（tail 截取与行号剥离）。 */
export function applyReadPostProcess(text, postProcess) {
  if (!postProcess) {return text}
  let out = String(text ?? '')
  if (postProcess.tail) {
    out = out.split('\n').slice(-postProcess.tail).join('\n')
  }
  if (postProcess.stripLineNumbers) {
    out = out.replace(LINE_NUMBER_PREFIX_RE, '')
  }
  return out
}
