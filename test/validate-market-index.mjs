/**
 * 用官方校验器（@deepseek-ai/dsh-plugin-market-index，来自 DSH 安装锚点）校验
 * market/index.json 与 docs/verified-index.example.json 是否为合法的 format-1 索引。
 * 运行（经 DSH 运行时）：
 *   $env:ELECTRON_RUN_AS_NODE='1'
 *   & $env:DSH_NODE_EXECUTABLE "C:\...\dsh-plugin-config-guardian\test\validate-market-index.mjs"
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.join(HERE, '..')
const install = process.env.DSH_INSTALL_DIR
if (typeof install !== 'string' || install.length === 0) {
  console.error('DSH_INSTALL_DIR is not set; run through the DSH runtime')
  process.exit(2)
}
const require = createRequire(path.join(install, 'noop.cjs'))
const { parseMarketIndex, MarketIndexError } = require('@deepseek-ai/dsh-plugin-market-index')

const targets = [
  ['market/index.json', 'https://example.invalid/market/index.json'],
  ['docs/verified-index.example.json', 'https://example.invalid/verified-index.example.json'],
]

let failed = 0
for (const [relative, indexUrl] of targets) {
  const file = path.join(ROOT, relative)
  try {
    const parsed = parseMarketIndex(JSON.parse(fs.readFileSync(file, 'utf8')), indexUrl)
    const plugin = parsed.plugins[0]
    console.log(`OK   ${relative} | plugins=${parsed.plugins.length} | name=${plugin?.name} | versions=${plugin?.versions.map(v => v.version).join(',')} | latest.compatible=${JSON.stringify(plugin?.versions[0]?.engines ?? {})}`)
  } catch (error) {
    failed += 1
    if (error instanceof MarketIndexError) {
      console.log(`FAIL ${relative} | path=${error.path} | reason=${error.reason}`)
    } else {
      console.log(`FAIL ${relative} | ${error.message}`)
    }
  }
}
console.log(`validated=${targets.length} failed=${failed}`)
process.exitCode = failed > 0 ? 1 : 0
