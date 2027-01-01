/**
 * 验收辅助：读取最新的会话日志（~/.dsh/sessions/**.zstd），打印最近的
 * command/run 与 command/done 事件（命令名、结果类型、结果文本）。
 * 用于核对 /guard 三条命令的真实执行结果（会话日志为唯一事实源）。
 */
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import os from 'node:os'

function walk(dir, out = []) {
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (entry.name.endsWith('.zstd')) {
      try {
        out.push({ path: full, mtime: fs.statSync(full).mtimeMs })
      } catch {}
    }
  }
  return out
}

const root = path.join(os.homedir(), '.dsh', 'sessions')
const files = walk(root).sort((a, b) => b.mtime - a.mtime)
if (files.length === 0) {
  console.error('no session logs found under', root)
  process.exit(1)
}
const target = files[0]
let raw
try {
  raw = zlib.zstdDecompressSync(fs.readFileSync(target.path)).toString('utf8')
} catch (error) {
  console.error('decompress failed:', error.message)
  process.exit(1)
}
const events = []
for (const line of raw.split('\n')) {
  if (!line.includes('command/')) continue
  try {
    const j = JSON.parse(line)
    if (j.type === 'command/run' || j.type === 'command/done') events.push(j)
  } catch {}
}
console.log('log:', target.path)
console.log('command events:', events.length)
const tail = Number(process.argv[2] ?? 12)
for (const e of events.slice(-tail)) {
  const d = e.data || {}
  console.log(`${e.type} | ${d.name} | ${d.kind || ''} | ${String(d.text || '').replace(/\s+/g, ' ').slice(0, 320)}`)
}
