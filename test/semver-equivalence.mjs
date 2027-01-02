/**
 * 对照安装内真实 node-semver（7.x）验证 lib/semver-check.js 的等价性。
 * 运行方式（由 DSH 安装的 Electron 提供 Node）：
 *   $env:ELECTRON_RUN_AS_NODE='1'
 *   & $env:DSH_NODE_EXECUTABLE "C:\...\dsh-plugin-config-guardian\test\semver-equivalence.mjs"
 * 全部范围 × 版本组合必须一致，否则以非零码退出。
 */
import { createRequire } from 'node:module'
import path from 'node:path'
import { satisfies as mine } from '../lib/semver-check.js'

const install = process.env.DSH_INSTALL_DIR
if (typeof install !== 'string' || install.length === 0) {
  console.error('DSH_INSTALL_DIR is not set; run through the DSH runtime')
  process.exit(2)
}
const require = createRequire(path.join(install, 'noop.cjs'))
const real = require('semver')

const versions = [
  '0.4.0-rc.1', '0.4.0', '0.4.1', '0.3.9', '0.5.0', '0.5.0-rc.2', '1.0.0', '0.0.1',
  '0.4.0-alpha.3', '0.4.0-rc.0', '0.4.0-rc.2', '2.0.0', '0.4.9', '0.2.2-alpha.2',
  '0.2.2-rc.1', '0.2.9', '0.3.0', '0.4.0-beta.11', '1.2.3', '0.4.10',
]
const ranges = [
  '^0.4.0-rc.1', '^0.4.0', '^0.2.2-alpha.2', '~0.4.0', '~0.4.0-rc.1', '0.4.0-rc.1',
  '0.4.0', '>=0.4.0 <0.5.0', '>=0.4.0-rc.1 <0.5.0', '*', 'x', '1.x', '0.4.x',
  '>=0.4.0', '>0.4.0', '<=0.4.0', '<0.4.0', '>=0.4.0 || <0.2.0', '^0', '^0.0',
  '~1', '~1.2', '=0.4.0-rc.1', '^1.2.3', '>=0.4.0-rc.1', '~0.4', '0.4', '0.4.0-rc',
  '>=1', '<2', '>=0.4.0-rc.1 <=0.4.9', '^0.4.0-rc.1 || ^0.3.0', '0.4.0 - 0.4.9',
  '0.4.0 - 0.5.0', '>=0.4.0-rc.1 <0.5.0-rc.1', '~0.4.0-rc.1', '^0.4.0-rc',
  '>=0.4.0-rc.1 <0.4.9', '^0.4', '~0', '0.x', 'x.x', '>=x', '<=x', '>x', '<x',
  '>=0.4.x', '<0.5.x', '<=0.4.x', '>0.4.x', '~0.4.x', '^0.4.x', '=0.4.x',
  '>0.x', '<0.x', '<=0.x', '>=0.x', '>1.x', '<=1.x', 'x.x.x',
  'workspace:*', 'workspace:^0.4.0', '0.4.0 - 0.4.9-rc.1',
  '>=0.4.0-rc.1 <0.5.0 || ^0.2.0', '^0.4.0-rc.1 || 0.3.5', '>= 0.4.0', 'v0.4.0-rc.1',
  '^0.4.0-rc.1 ', ' ^0.4.0-rc.1', '0.4.0-rc.1+build.7', '^0.4.0-rc.1+build',
]

let checked = 0
let mismatches = 0
let skipped = 0
for (const version of versions) {
  for (const range of ranges) {
    let expected
    try {
      expected = real.satisfies(version, range)
    } catch {
      skipped += 1
      continue
    }
    checked += 1
    const actual = mine(version, range)
    if (expected !== actual) {
      mismatches += 1
      console.log(`MISMATCH ${version} ${JSON.stringify(range)}: real=${expected} mine=${actual}`)
    }
  }
}
console.log(`checked=${checked} skipped(invalid-in-real)=${skipped} mismatches=${mismatches}`)

// 预发布宽松判定（仅供 peer 范围“提示”级判定使用）：忽略预发布准入规则
const lenientCases = [
  ['0.4.0-rc.2', '*', true],
  ['0.4.0-rc.2', '>=0.0.1-rc <2', true],
  ['0.4.0-rc.2', '^0.5.0', false],
  ['0.4.0-rc.2', '^0.4.0-rc.1', true],
]
let lenientChecked = 0
let lenientMismatches = 0
for (const [version, range, expected] of lenientCases) {
  lenientChecked += 1
  const actual = mine(version, range, { ignorePrereleaseGating: true })
  if (actual !== expected) {
    lenientMismatches += 1
    console.log(`LENIENT MISMATCH ${version} ${JSON.stringify(range)}: expected=${expected} mine=${actual}`)
  }
}
console.log(`lenient: checked=${lenientChecked} mismatches=${lenientMismatches}`)
process.exitCode = mismatches > 0 || lenientMismatches > 0 ? 1 : 0
