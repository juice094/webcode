// 每工作区根配对策略（纯函数，可单测）：plans/webcode-dsh-first-class-2026-12-09.md P1。
//
// 背景：浏览器扩展按端口段扫描发现网关，「哪些工作区可见」堵不住；治理只能收在
// 配对闸门上。本模块把策略表（config.pairingPolicies）解析成 归一键→策略 的 Map，
// 配对桥 ask 前查表：reject=不弹窗直接拒；approve=不弹窗直接批；ask=现状走 dsh UI。
// 缺省/未知一律 ask（在役行为零变化）。

import { normalizeRoot } from './pool.js'

/** 策略值域（契约常量：配对桥 ask 路径与 Config schema 共用）。 */
export const PAIRING_POLICIES = Object.freeze(['reject', 'approve', 'ask'])

/** 归一键 → 策略 的映射（normalizeRoot 键空间与池一致）。 */
export function buildPolicyMap(entries, platform = process.platform) {
  const map = new Map()
  for (const entry of entries ?? []) {
    const root = typeof entry?.root === 'string' ? entry.root.trim() : ''
    const policy = entry?.policy
    if (root === '' || !PAIRING_POLICIES.includes(policy)) {continue}
    map.set(normalizeRoot(root, platform), policy)
  }
  return map
}

/** 按根查策略；表里没有 → fallback（调用方传 'ask' 保现状）。platform 须与建表时一致。 */
export function policyForRoot(policyMap, root, fallback = 'ask', platform = process.platform) {
  return policyMap.get(normalizeRoot(root, platform)) ?? fallback
}
