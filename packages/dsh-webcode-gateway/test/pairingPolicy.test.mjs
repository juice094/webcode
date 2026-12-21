// 每根配对策略解析验证（零依赖，node --test 直接跑）。
//
// 判据：策略表 → 归一键 Map；win32 键空间与池的 normalizeRoot 一致；
// 非法项（空 root / 未知 policy）静默丢弃；未命中 fallback 必须 'ask'（在役行为）。

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { buildPolicyMap, PAIRING_POLICIES, policyForRoot } from '../pairingPolicy.js'

test('值域：三策略齐备，表内无杂值', () => {
  assert.deepEqual(PAIRING_POLICIES, ['reject', 'approve', 'ask'])
})

test('buildPolicyMap：归一键匹配（win32 大小写/分隔符不敏感）', () => {
  const map = buildPolicyMap([
    { root: 'C:/ws/alpha', policy: 'reject' },
    { root: 'c:\\ws\\beta\\', policy: 'approve' },
  ], 'win32')
  assert.equal(policyForRoot(map, 'c:/WS/ALPHA', 'ask', 'win32'), 'reject')
  assert.equal(policyForRoot(map, 'C:\\Ws\\Beta', 'ask', 'win32'), 'approve')
})

test('buildPolicyMap：非法项丢弃；未命中 fallback=ask', () => {
  const map = buildPolicyMap([
    { root: '', policy: 'reject' },
    { root: 'C:/ws/x', policy: 'bogus' },
    { root: 'C:/ws/ok', policy: 'ask' },
  ], 'win32')
  assert.equal(map.size, 1, '只有合法项进表')
  assert.equal(policyForRoot(map, 'C:/ws/none', 'ask'), 'ask')
  assert.equal(policyForRoot(map, 'C:/ws/none'), 'ask', '缺省 fallback 即 ask')
})

test('buildPolicyMap：linux 键空间分隔符不敏感', () => {
  const map = buildPolicyMap([{ root: '/a/b', policy: 'reject' }], 'linux')
  assert.equal(policyForRoot(map, '/a/b', 'ask', 'linux'), 'reject')
})

