/**
 * 离线验收台：加载真实的 index.js（仅将 '@deepseek-ai/schemastery' 映射到测试桩），
 * 用完整 mock 的 commands/configEditor/storage/fs/sandboxPolicy 驱动三条命令处理器，
 * 覆盖验收 1（dispose 资源回基线 ×3）、验收 2（read-only/workspace-write 围栏）、
 * 验收 3（3 类故障可读报错）、验收 4（schemaVersion 校验）+ 输出截断/域警告/自身行最后。
 * 运行（经 DSH 运行时）：
 *   $env:ELECTRON_RUN_AS_NODE='1'
 *   & $env:DSH_NODE_EXECUTABLE "C:\...\dsh-plugin-config-guardian\test\offline-harness.mjs"
 */
import { registerHooks, register } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const STUB = pathToFileURL(path.join(HERE, 'fixtures', 'schemastery-stub.mjs')).href

const resolveHook = (specifier, context, nextResolve) => {
  if (specifier === '@deepseek-ai/schemastery') return { url: STUB, shortCircuit: true }
  return nextResolve(specifier, context)
}
try {
  registerHooks({ resolve: resolveHook })
  console.log('[hook] registerHooks')
} catch (error) {
  const code = `export const resolve = async (s, c, n) => s === '@deepseek-ai/schemastery' ? { url: ${JSON.stringify(STUB)}, shortCircuit: true } : n(s, c)`
  register(`data:text/javascript,${encodeURIComponent(code)}`, pathToFileURL(path.join(process.cwd(), 'harness')).href)
  console.log('[hook] module.register fallback')
}

const { apply } = await import('../index.js')

// ---------------- mock 服务 ----------------

class MockCommands {
  constructor() { this.byName = new Map() }
  get count() { return this.byName.size }
  register(def) {
    if (this.byName.has(def.name)) throw new Error(`command "${def.name}" is already registered`)
    this.byName.set(def.name, def)
    return () => { this.byName.delete(def.name) }
  }
  find(name) { return this.byName.get(name) }
}

class MockConfigEditor {
  constructor(rows, failEditIds = []) {
    this.entriesList = rows.map(row => ({
      options: { id: row.id, name: row.name, config: { ...(row.config ?? {}) } },
      parent: { tree: { ctx: { baseUrl: row.baseUrl ?? '/fixtures' } } },
    }))
    this.rowConfigs = new Map(rows.map(row => [row.id, { ...(row.config ?? {}) }]))
    this.inherited = new Map(rows.map(row => [row.id, { ...(row.inherited ?? {}) }]))
    this.failIds = new Set(failEditIds)
    this.editLog = []
  }
  entries() { return this.entriesList.slice() }
  configuration() {
    return this.entriesList.map(entry => ({
      entry,
      inherited: { ...(this.inherited.get(entry.options.id) ?? {}) },
      override: { ...(this.rowConfigs.get(entry.options.id) ?? {}) },
      inserted: false,
    }))
  }
  async editRow(entry, change) {
    const id = entry.options.id
    this.editLog.push(id)
    if (this.failIds.has(id)) {
      throw new Error(`Configuration for "${id}" was rejected by the plugin (validation failed)`)
    }
    const next = change({ ...(this.rowConfigs.get(id) ?? {}) }, { ...(this.inherited.get(id) ?? {}) })
    this.rowConfigs.set(id, { ...next })
  }
}

class MockFs {
  guard(policy, display, verb) {
    const mode = policy?.mode ?? 'danger-full-access'
    if (mode === 'danger-full-access') return
    const abs = path.resolve(display)
    const root = policy?.workspaceRoot ?? ''
    const within = abs === root || abs.startsWith(root + path.sep)
    const inTemp = abs.startsWith(os.tmpdir())
    if (mode === 'read-only') {
      throw Object.assign(new Error(`[sandbox: file access denied under read-only mode] cannot ${verb} "${display}"`), { code: 'FS_SANDBOX_DENIED' })
    }
    if (mode === 'workspace-write' && !within && !inTemp) {
      throw Object.assign(new Error(`[sandbox: file access denied under workspace-write mode] cannot ${verb} "${display}"`), { code: 'FS_SANDBOX_DENIED' })
    }
  }
  resolve(p, opts = {}) {
    const display = path.isAbsolute(p) ? path.normalize(p) : path.resolve(opts.cwd ?? process.cwd(), p)
    return { targetKey: `key:${display}`, displayPath: display }
  }
  processPath(target) { return target.displayPath }
  contains(parent, child) {
    const p = path.resolve(parent.displayPath)
    const c = path.resolve(child.displayPath)
    return c === p || c.startsWith(p + path.sep)
  }
  async readText(target) { return fs.readFileSync(target.displayPath, 'utf8') }
  async listDir(target) {
    if (!fs.existsSync(target.displayPath)) {
      throw Object.assign(new Error(`cannot list "${target.displayPath}": not found`), { code: 'FS_NOT_FOUND' })
    }
    return fs.readdirSync(target.displayPath, { withFileTypes: true }).map(entry => {
      const full = path.join(target.displayPath, entry.name)
      return {
        name: entry.name,
        type: entry.isDirectory() ? 'directory' : entry.isFile() ? 'file' : 'other',
        target: { targetKey: `key:${full}`, displayPath: full },
      }
    })
  }
  async writeText(target, content, expected, signal, policy) {
    this.guard(policy, target.displayPath, 'write')
    fs.mkdirSync(path.dirname(target.displayPath), { recursive: true })
    const before = fs.existsSync(target.displayPath) ? fs.readFileSync(target.displayPath, 'utf8') : null
    fs.writeFileSync(target.displayPath, content, 'utf8')
    return { operation: before === null ? 'create' : 'update', version: 'v1', before, after: content }
  }
  async deleteFile(target, expected, signal, policy) {
    this.guard(policy, target.displayPath, 'delete')
    const before = fs.existsSync(target.displayPath) ? fs.readFileSync(target.displayPath, 'utf8') : null
    if (before !== null) fs.unlinkSync(target.displayPath)
    return { before }
  }
}

class MockDomainFacility {
  constructor(options = {}) {
    this.records = []
    this.closed = 0
    this.openLog = []
    this.rejectOpen = options.rejectOpen ?? false
    this.rejectPut = options.rejectPut ?? false
  }
  open(spec) {
    this.openLog.push(spec.name)
    if (this.rejectOpen) return Promise.reject(new Error('backend-not-found: no backend routed for domain'))
    const domain = {
      table: name => ({
        put: async (key, value) => {
          if (this.rejectPut) throw new Error('storage backend write failed')
          this.records.push({ name, key, value })
        },
        get: key => this.records.find(record => record.key === key)?.value,
        delete: async () => true,
      }),
      close: async () => { this.closed += 1 },
    }
    return Promise.resolve(domain)
  }
}

class MockStorage {
  constructor(facility) { this.facility = facility }
  form(name) {
    if (this.facility === 'absent') throw new Error(`storage form "${name}" is not mounted`)
    return this.facility
  }
}

function makeContext(options) {
  const state = { mode: options.mode ?? 'danger-full-access', workspaceRoot: options.root }
  const commands = new MockCommands()
  const configEditor = new MockConfigEditor(options.rows ?? [], options.failEditIds ?? [])
  const fsMock = new MockFs()
  const sandboxPolicy = {
    resolve: request => ({ mode: state.mode, workspaceRoot: state.workspaceRoot, sessionId: request?.session?.id }),
  }
  const facility = options.domainFacility // undefined → 不提供域；'absent' → form 抛错；否则 MockDomainFacility
  const storage = new MockStorage(facility)
  const pluginPackages = {
    packageOf: (name, baseUrl) => options.packageDirOf ? options.packageDirOf(name, baseUrl) : { dir: undefined },
  }
  const services = { commands, configEditor, fs: fsMock, sandboxPolicy, storage, pluginPackages }
  const effects = []
  const logs = []
  const ctx = {
    commands, configEditor, fs: fsMock, sandboxPolicy, storage,
    fiber: { entry: { id: 'include:guardian' } },
    logger: { warn: (...args) => logs.push(args.map(String).join(' ')) },
    get: key => services[key],
    effect(fn) {
      const cleanup = fn()
      effects.push(cleanup)
      return cleanup
    },
    async dispose() {
      for (const cleanup of effects.reverse()) {
        if (typeof cleanup === 'function') await cleanup()
      }
      effects.length = 0
    },
  }
  return { ctx, commands, configEditor, fs: fsMock, state, logs, facility, storage }
}

async function runCommand(bundle, rawInput, session = { id: 'session-1' }) {
  const def = bundle.commands.find('guard')
  if (def === undefined) throw new Error('guard 命令未注册')
  const abort = new AbortController()
  return def.handler({ commandId: 'cmd-1', agent: { id: 'session-1', session }, rawInput, attachments: [], signal: abort.signal })
}

// ---------------- 断言 ----------------

const failures = []
let passed = 0
function check(label, cond, detail = '') {
  if (cond) {
    passed += 1
    console.log(`ok   ${label}`)
  } else {
    failures.push(`${label}${detail ? ` — ${detail}` : ''}`)
    console.log(`FAIL ${label}${detail ? ` — ${detail}` : ''}`)
  }
}

const FIXTURES = path.join(HERE, 'fixtures', 'packages')
const dirOf = name => path.join(FIXTURES, name)
const tempRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), 'guardian-harness-'))
const DEFAULT_CONFIG = { snapshotDir: '.dsh-guardian/snapshots', keep: 20, outputLimit: 50 }

// ---------------- 场景 ----------------

// S1：HMR dispose 资源回基线 ×3 + 重复注册报错
{
  console.log('--- S1 HMR dispose ×3 ---')
  for (let round = 1; round <= 3; round += 1) {
    const { ctx, commands } = makeContext({ root: tempRoot() })
    apply(ctx, DEFAULT_CONFIG)
    check(`S1.${round} 注册后命令数=1`, commands.count === 1, `got ${commands.count}`)
    await ctx.dispose()
    check(`S1.${round} dispose 后命令数回 0`, commands.count === 0, `got ${commands.count}`)
  }
  {
    const { ctx } = makeContext({ root: tempRoot() })
    apply(ctx, DEFAULT_CONFIG)
    let threw = false
    try { apply(ctx, DEFAULT_CONFIG) } catch (error) { threw = true }
    check('S1 未 dispose 重复注册会抛错（防泄漏哨兵）', threw)
    await ctx.dispose()
  }
}

// S2：snapshot 成功（danger-full-access）
{
  console.log('--- S2 snapshot 成功 ---')
  const root = tempRoot()
  const { ctx, configEditor, commands } = makeContext({
    root,
    rows: [
      { id: 'include:guardian', name: 'dsh-plugin-config-guardian', config: { keep: 20 } },
      { id: 'rowA', name: 'fixture-row-a', config: { b: 2 }, inherited: { a: 1 } },
    ],
  })
  apply(ctx, DEFAULT_CONFIG)
  const result = await runCommand({ commands }, ' snapshot')
  check('S2 kind=success', result.kind === 'success', JSON.stringify(result))
  check('S2 提示含“本地配置，勿外传”', result.text.includes('本地配置，勿外传'), result.text)
  const snapDir = path.join(root, '.dsh-guardian', 'snapshots')
  const files = fs.readdirSync(snapDir)
  check('S2 生成 1 个快照文件', files.length === 1, files.join(','))
  check('S2 文件名 ISO 格式', /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.json$/u.test(files[0]), files[0])
  const doc = JSON.parse(fs.readFileSync(path.join(snapDir, files[0]), 'utf8'))
  check('S2 schemaVersion=1', doc.schemaVersion === 1)
  check('S2 rows=2 且配置为 inherited+override 合并', doc.rows.length === 2
    && doc.rows.find(row => row.id === 'rowA')?.config.a === 1
    && doc.rows.find(row => row.id === 'rowA')?.config.b === 2, JSON.stringify(doc.rows))
  await ctx.dispose()
  check('S2 dispose 后命令数回 0', commands.count === 0)
}

// S3：read-only 下 snapshot 可见报错
{
  console.log('--- S3 read-only 写失败可见 ---')
  const root = tempRoot()
  const { ctx, commands } = makeContext({ root, mode: 'read-only', rows: [{ id: 'rowA', name: 'fixture-row-a', config: {} }] })
  apply(ctx, DEFAULT_CONFIG)
  const result = await runCommand({ commands }, ' snapshot')
  check('S3 kind=error', result.kind === 'error', JSON.stringify(result))
  check('S3 报错含 FS_SANDBOX_DENIED/read-only', /read-only|FS_SANDBOX_DENIED/u.test(result.text), result.text)
  check('S3 未产生快照文件', !fs.existsSync(path.join(root, '.dsh-guardian')), 'snapshot dir should not exist')
  const read = await runCommand({ commands }, ' check')
  check('S3 read-only 下 check（只读）可用', read.kind === 'success', JSON.stringify(read))
  await ctx.dispose()
}

// S4/S5：workspace-write 围栏（越界拒绝 / 界内成功）
{
  console.log('--- S4/S5 workspace-write 围栏 ---')
  const root = tempRoot()
  const rows = [{ id: 'rowA', name: 'fixture-row-a', config: {} }]
  const ctx4 = makeContext({ root, mode: 'workspace-write', rows })
  apply(ctx4.ctx, { ...DEFAULT_CONFIG, snapshotDir: '..\\..\\escape-out' })
  const denied = await runCommand({ commands: ctx4.commands }, ' snapshot')
  check('S4 越界写入被拒绝且可见', denied.kind === 'error' && /workspace-write|FS_SANDBOX_DENIED/u.test(denied.text), denied.text)
  check('S4 未在根外创建文件', !fs.existsSync(path.join(root, '..', 'escape-out')), 'escape dir should not exist')
  await ctx4.ctx.dispose()
  check('S4 dispose 后命令数回 0', ctx4.commands.count === 0)
  const ctx5 = makeContext({ root, mode: 'workspace-write', rows })
  apply(ctx5.ctx, DEFAULT_CONFIG)
  const okResult = await runCommand({ commands: ctx5.commands }, ' snapshot')
  check('S5 workspace-write 界内 snapshot 成功', okResult.kind === 'success', JSON.stringify(okResult))
  await ctx5.ctx.dispose()
}

// S6：check 判定
{
  console.log('--- S6 check 判定 ---')
  const root = tempRoot()
  const packageDirOf = (name) => {
    if (name === 'fixture-unresolvable') return { dir: undefined }
    return { dir: dirOf(name) }
  }
  const { ctx, commands } = makeContext({
    root,
    rows: [
      { id: 'p1', name: 'fixture-good-engines' },
      { id: 'p2', name: 'fixture-bad-engines' },
      { id: 'p3', name: 'fixture-good-peers' },
      { id: 'p4', name: 'fixture-bad-peers' },
      { id: 'p5', name: 'fixture-undeclared' },
      { id: 'p6', name: 'fixture-missing' },
      { id: 'p7', name: 'fixture-unresolvable' },
      { id: 'p8', name: '@deepseek-ai/dsh-fixture-builtin' },
      { id: 'p9', name: 'fixture-rc-peer' },
      { id: 'p10', name: '@deepseek-ai/dsh-fixture-official-unresolved' },
    ],
    packageDirOf: (name) => {
      if (name === '@deepseek-ai/dsh-fixture-builtin') return { dir: dirOf('fixture-undeclared') }
      if (name === '@deepseek-ai/dsh-fixture-official-unresolved') return { dir: undefined }
      return packageDirOf(name)
    },
  })
  apply(ctx, DEFAULT_CONFIG)
  const result = await runCommand({ commands }, ' check')
  check('S6 kind=success', result.kind === 'success', JSON.stringify(result))
  check('S6 兼容计数 2 / 问题 5', result.text.includes('兼容 2') && result.text.includes('问题 5'), result.text)
  check('S6 官方内置 2 且不计入问题', result.text.includes('官方内置 2') && !result.text.includes('dsh-fixture-builtin') && !result.text.includes('dsh-fixture-official-unresolved'), result.text)
  check('S6 提示 1（预发布 peer）不计问题', result.text.includes('提示 1') && result.text.includes('提示（非问题）') && result.text.includes('fixture-rc-peer') && !result.text.includes('- p9（fixture-rc-peer）'), result.text)
  check('S6 可能不兼容(bad-engines) 逐行列出', result.text.includes('fixture-bad-engines') && result.text.includes('^0.5.0'), result.text)
  check('S6 可能不兼容(bad-peers) 逐行列出', result.text.includes('fixture-bad-peers') && result.text.includes('peer 范围不匹配'), result.text)
  check('S6 未声明(undeclared) 逐行列出', result.text.includes('fixture-undeclared') && result.text.includes('未声明'), result.text)
  check('S6 未声明(missing manifest) 可读原因', result.text.includes('fixture-missing') && result.text.includes('package.json 缺失或不可读'), result.text)
  check('S6 未声明(无法解析包目录) 可读原因', result.text.includes('fixture-unresolvable') && result.text.includes('无法解析包目录'), result.text)
  check('S6 不静默：问题插件逐行列且带 id', result.text.includes('p2（fixture-bad-engines）'), result.text)
  await ctx.dispose()
}

// S7：输出截断
{
  console.log('--- S7 输出截断 ---')
  const rows = []
  for (let index = 0; index < 30; index += 1) rows.push({ id: `bad-${index}`, name: `fixture-bad-${index}` })
  const root = tempRoot()
  const { ctx, commands } = makeContext({ root, rows, packageDirOf: name => ({ dir: undefined }) })
  apply(ctx, { ...DEFAULT_CONFIG, outputLimit: 8 })
  const result = await runCommand({ commands }, ' check')
  check('S7 kind=success 且截断提示', result.kind === 'success' && result.text.includes('已截断'), result.text)
  const lines = result.text.split('\n')
  check('S7 输出行数 = 8+1 提示行', lines.length === 9, `got ${lines.length}`)
  await ctx.dispose()
}

// S8：rollback 成功路径（含自身行最后）
{
  console.log('--- S8 rollback 成功 ---')
  const root = tempRoot()
  const rows = [
    { id: 'rowA', name: 'fixture-row-a', config: { x: 1 } },
    { id: 'rowB', name: 'fixture-row-b', config: { y: 2 } },
    { id: 'include:guardian', name: 'dsh-plugin-config-guardian', config: { keep: 20 } },
  ]
  const { ctx, commands, configEditor } = makeContext({ root, rows })
  apply(ctx, DEFAULT_CONFIG)
  const snapDir = path.join(root, '.dsh-guardian', 'snapshots')
  fs.mkdirSync(snapDir, { recursive: true })
  const target = {
    schemaVersion: 1,
    format: 'dsh-plugin-guardian/snapshot',
    rows: [
      { id: 'rowA', name: 'fixture-row-a', config: { x: 99 } },
      { id: 'rowB', name: 'fixture-row-b', config: { y: 88 } },
      { id: 'include:guardian', name: 'dsh-plugin-config-guardian', config: { keep: 7 } },
    ],
  }
  fs.writeFileSync(path.join(snapDir, 'test-rollback.json'), JSON.stringify(target), 'utf8')
  const result = await runCommand({ commands }, ' rollback test-rollback.json')
  check('S8 kind=success', result.kind === 'success', JSON.stringify(result))
  check('S8 已恢复 3 行', result.text.includes('已恢复 3'), result.text)
  check('S8 自身行最后恢复', configEditor.editLog.at(-1) === 'include:guardian', configEditor.editLog.join(','))
  check('S8 配置写回', configEditor.rowConfigs.get('rowA').x === 99 && configEditor.rowConfigs.get('rowB').y === 88, JSON.stringify([...configEditor.rowConfigs]))
  check('S8 生成回滚前快照', fs.readdirSync(snapDir).some(name => name.startsWith('pre-rollback-')), fs.readdirSync(snapDir).join(','))
  check('S8 输出含“最终结果以 DSH 实际应用为准”', result.text.includes('最终结果以 DSH 实际应用为准'), result.text)
  await ctx.dispose()
}

// S9：rollback configEditor 拒写 → 失败即停 + 已/未恢复清单 + 不清空配置
{
  console.log('--- S9 rollback 拒写即停 ---')
  const root = tempRoot()
  const rows = [
    { id: 'rowA', name: 'fixture-row-a', config: { keep: 1 } },
    { id: 'rowB', name: 'fixture-row-b', config: { keep: 2 } },
    { id: 'rowC', name: 'fixture-row-c', config: { keep: 3 } },
    { id: 'include:guardian', name: 'dsh-plugin-config-guardian', config: { keep: 20 } },
  ]
  const { ctx, commands, configEditor } = makeContext({ root, rows, failEditIds: ['rowB'] })
  apply(ctx, DEFAULT_CONFIG)
  const snapDir = path.join(root, '.dsh-guardian', 'snapshots')
  fs.mkdirSync(snapDir, { recursive: true })
  const target = {
    schemaVersion: 1,
    rows: [
      { id: 'rowA', name: 'fixture-row-a', config: { keep: 11 } },
      { id: 'rowB', name: 'fixture-row-b', config: { keep: 22 } },
      { id: 'rowC', name: 'fixture-row-c', config: { keep: 33 } },
      { id: 'include:guardian', name: 'dsh-plugin-config-guardian', config: { keep: 20 } },
    ],
  }
  fs.writeFileSync(path.join(snapDir, 's9.json'), JSON.stringify(target), 'utf8')
  const result = await runCommand({ commands }, ' rollback s9.json')
  check('S9 kind=success（失败清单在正文）', result.kind === 'success', JSON.stringify(result))
  check('S9 已恢复 1 / 未恢复 3', result.text.includes('已恢复 1') && result.text.includes('未恢复 3'), result.text)
  check('S9 失败行原因可读', result.text.includes('rowB') && result.text.includes('rejected by the plugin'), result.text)
  check('S9 未尝试行标注', result.text.includes('rowC') && result.text.includes('因先前失败未尝试'), result.text)
  check('S9 配置未清空：rowC 保持原值', configEditor.rowConfigs.get('rowC').keep === 3, JSON.stringify([...configEditor.rowConfigs]))
  check('S9 配置未清空：rowB 保持原值', configEditor.rowConfigs.get('rowB').keep === 2, JSON.stringify([...configEditor.rowConfigs]))
  check('S9 回滚前快照已生成', fs.readdirSync(snapDir).some(name => name.startsWith('pre-rollback-')), fs.readdirSync(snapDir).join(','))
  await ctx.dispose()
}

// S10：rollback 行缺失 → 即停
{
  console.log('--- S10 rollback 行缺失 ---')
  const root = tempRoot()
  const { ctx, commands } = makeContext({ root, rows: [{ id: 'rowA', name: 'fixture-row-a', config: {} }] })
  apply(ctx, DEFAULT_CONFIG)
  const snapDir = path.join(root, '.dsh-guardian', 'snapshots')
  fs.mkdirSync(snapDir, { recursive: true })
  fs.writeFileSync(path.join(snapDir, 's10.json'), JSON.stringify({
    schemaVersion: 1,
    rows: [
      { id: 'rowA', name: 'fixture-row-a', config: { keep: 5 } },
      { id: 'ghost', name: 'fixture-ghost', config: {} },
    ],
  }), 'utf8')
  const result = await runCommand({ commands }, ' rollback s10.json')
  check('S10 失败行“当前配置中不存在该行”', result.text.includes('ghost') && result.text.includes('当前配置中不存在该行'), result.text)
  await ctx.dispose()
}

// S11：schemaVersion 不符 → 可读错误且零修改
{
  console.log('--- S11 schemaVersion 校验 ---')
  const root = tempRoot()
  const { ctx, commands, configEditor } = makeContext({ root, rows: [{ id: 'rowA', name: 'fixture-row-a', config: {} }] })
  apply(ctx, DEFAULT_CONFIG)
  const snapDir = path.join(root, '.dsh-guardian', 'snapshots')
  fs.mkdirSync(snapDir, { recursive: true })
  fs.writeFileSync(path.join(snapDir, 's11.json'), JSON.stringify({ schemaVersion: 2, rows: [] }), 'utf8')
  const result = await runCommand({ commands }, ' rollback s11.json')
  check('S11 kind=error 且含“格式不符”', result.kind === 'error' && result.text.includes('格式不符'), result.text)
  check('S11 未做任何修改', result.text.includes('未做任何修改') && configEditor.editLog.length === 0, JSON.stringify(configEditor.editLog))
  check('S11 未生成回滚前快照', !fs.readdirSync(snapDir).some(name => name.startsWith('pre-rollback-')), fs.readdirSync(snapDir).join(','))
  await ctx.dispose()
}

// S12：非法快照名
{
  console.log('--- S12 非法快照名 ---')
  const root = tempRoot()
  const { ctx, commands } = makeContext({ root, rows: [{ id: 'rowA', name: 'fixture-row-a', config: {} }] })
  apply(ctx, DEFAULT_CONFIG)
  const result = await runCommand({ commands }, ' rollback ..\\evil.json')
  check('S12 kind=error 且提示不合法', result.kind === 'error' && result.text.includes('不合法'), result.text)
  await ctx.dispose()
}

// S13：快照目录不可写（被文件占位）
{
  console.log('--- S13 快照目录不可写 ---')
  const root = tempRoot()
  const { ctx, commands } = makeContext({ root, rows: [{ id: 'rowA', name: 'fixture-row-a', config: {} }] })
  apply(ctx, DEFAULT_CONFIG)
  fs.mkdirSync(path.join(root, '.dsh-guardian'), { recursive: true })
  fs.writeFileSync(path.join(root, '.dsh-guardian', 'snapshots'), 'blocked', 'utf8')
  const result = await runCommand({ commands }, ' snapshot')
  check('S13 kind=error 且可读', result.kind === 'error' && result.text.includes('snapshot 失败') && result.text.length > 10, result.text)
  await ctx.dispose()
}

// S14：guardian 域未挂载 → 命令仍成功 + 可见警告
{
  console.log('--- S14 域不可用警告 ---')
  const root = tempRoot()
  const { ctx, commands } = makeContext({ root, domainFacility: 'absent', rows: [{ id: 'rowA', name: 'fixture-row-a', config: {} }] })
  apply(ctx, DEFAULT_CONFIG)
  const result = await runCommand({ commands }, ' snapshot')
  check('S14 snapshot 成功且含域警告', result.kind === 'success' && result.text.includes('存储域未挂载'), result.text)
  await ctx.dispose()
}

// S15：域打开失败 → 可见警告
{
  console.log('--- S15 域打开失败警告 ---')
  const root = tempRoot()
  const facility = new MockDomainFacility({ rejectOpen: true })
  const { ctx, commands, logs } = makeContext({ root, domainFacility: facility, rows: [{ id: 'rowA', name: 'fixture-row-a', config: {} }] })
  apply(ctx, DEFAULT_CONFIG)
  const result = await runCommand({ commands }, ' snapshot')
  check('S15 snapshot 成功且含打开失败警告', result.kind === 'success' && result.text.includes('存储域不可用'), result.text)
  check('S15 host 日志有 warn（不静默）', logs.length > 0, logs.join(' | '))
  await ctx.dispose()
}

// S16：域写入失败 → 可见警告；S17：dispose 关闭域
{
  console.log('--- S16/S17 域写入失败 + dispose 关域 ---')
  const root = tempRoot()
  const facility = new MockDomainFacility({ rejectPut: true })
  const { ctx, commands } = makeContext({ root, domainFacility: facility, rows: [{ id: 'rowA', name: 'fixture-row-a', config: {} }] })
  apply(ctx, DEFAULT_CONFIG)
  const result = await runCommand({ commands }, ' snapshot')
  check('S16 snapshot 成功且含写入失败警告', result.kind === 'success' && result.text.includes('存储域写入失败'), result.text)
  await ctx.dispose()
  check('S17 dispose 后域已关闭（资源回基线）', facility.closed === 1, `closed=${facility.closed}`)
}

// S18：回滚恢复 guardian 自身行触发重载（dispose）→ 域已关闭，日志指针静默跳过、无告警
{
  console.log('--- S18 自身行重载后日志指针跳过 ---')
  const root = tempRoot()
  const facility = new MockDomainFacility()
  const rows = [
    { id: 'rowA', name: 'fixture-row-a', config: { keep: 1 } },
    { id: 'include:guardian', name: 'dsh-plugin-config-guardian', config: { keep: 20 } },
  ]
  const { ctx, commands, configEditor } = makeContext({ root, rows, domainFacility: facility })
  apply(ctx, DEFAULT_CONFIG)
  const snapDir = path.join(root, '.dsh-guardian', 'snapshots')
  fs.mkdirSync(snapDir, { recursive: true })
  fs.writeFileSync(path.join(snapDir, 's18.json'), JSON.stringify({
    schemaVersion: 1,
    rows: [
      { id: 'rowA', name: 'fixture-row-a', config: { keep: 11 } },
      { id: 'include:guardian', name: 'dsh-plugin-config-guardian', config: { keep: 20 } },
    ],
  }), 'utf8')
  const originalEdit = configEditor.editRow.bind(configEditor)
  configEditor.editRow = async (entry, change) => {
    if (entry.options.id === 'include:guardian') await ctx.dispose()
    return originalEdit(entry, change)
  }
  const result = await runCommand({ commands }, ' rollback s18.json')
  check('S18 kind=success', result.kind === 'success', JSON.stringify(result))
  check('S18 已恢复 2 行', result.text.includes('已恢复 2'), result.text)
  check('S18 无“存储域写入失败”告警', !result.text.includes('存储域写入失败'), result.text)
  check('S18 模拟重载已关闭域', facility.closed === 1, `closed=${facility.closed}`)
}

// S19：真实运行中快照行 id=patchId('guardian') 而 entry id='include:guardian' → 按 name 识别自身行并最后恢复
{
  console.log('--- S19 自身行识别（id 形态不一致按 name 兜底） ---')
  const root = tempRoot()
  const rows = [
    { id: 'guardian', name: 'dsh-plugin-config-guardian', config: {} },
    { id: 'rowA', name: 'fixture-row-a', config: {} },
    { id: 'rowB', name: 'fixture-row-b', config: {} },
  ]
  const { ctx, commands, configEditor } = makeContext({ root, rows })
  apply(ctx, DEFAULT_CONFIG) // mock entry id = 'include:guardian'
  const snapDir = path.join(root, '.dsh-guardian', 'snapshots')
  fs.mkdirSync(snapDir, { recursive: true })
  fs.writeFileSync(path.join(snapDir, 's19.json'), JSON.stringify({
    schemaVersion: 1,
    rows: [
      { id: 'rowA', name: 'fixture-row-a', config: { a: 1 } },
      { id: 'guardian', name: 'dsh-plugin-config-guardian', config: {} },
      { id: 'rowB', name: 'fixture-row-b', config: { b: 1 } },
    ],
  }), 'utf8')
  const result = await runCommand({ commands }, ' rollback s19.json')
  check('S19 kind=success', result.kind === 'success', JSON.stringify(result))
  check('S19 自身行最后恢复（id 不匹配时按 name）', configEditor.editLog.at(-1) === 'guardian', configEditor.editLog.join(','))
}

// ---------------- 汇总 ----------------

console.log('')
console.log(`passed=${passed} failed=${failures.length}`)
for (const failure of failures) console.log(`FAILED: ${failure}`)
process.exitCode = failures.length > 0 ? 1 : 0
