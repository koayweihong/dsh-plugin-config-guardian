/**
 * 「插件守护」(plugin guardian) v0.1
 *
 * 三条按需命令，零定时器、零常驻监听、零运行时 token 开销：
 *   /guard snapshot            快照全部插件行与配置 → workspace/.dsh-guardian/snapshots/<时间>.json
 *   /guard check               核对每个插件行的 engines.dsh / @deepseek-ai/dsh* peer 范围对
 *                              当前运行 DSH 版本的兼容性（全程只读）
 *   /guard rollback <快照>     先写"回滚前快照"，再经 configEditor 逐行恢复；失败即停并列出
 *                              已/未恢复清单，绝不清空配置
 *
 * 纪律：name/Config/apply 具名导出，无默认导出；inject 列出全部依赖服务；
 * 一切注册走 ctx.effect 并在 dispose 时清理；无 setInterval、无定时器；
 * 不挂 waterfall 监听、不写 session；自有数据只存快照文件与 storage 'guardian'
 * 域（域内仅存最近一次操作的日志指针，快照文件才是持久事实）。
 *
 * 依赖策略（本地链接包经 profile 拦截层解析）：除 'node:' 内建模块外只 import
 * '@deepseek-ai/schemastery'（在 package.json 声明为 peerDependency，与同 profile 的
 * dsh-pilot 等本机插件同一模式）；semver 判定使用 lib/semver-check.js（零依赖，
 * 经 test/semver-equivalence.mjs 对照真实 semver 验证）；storage 域通过
 * ctx.storage.form('domain') 鸭子类型访问，任何失败只产生可见警告、绝不阻断命令。
 */
import path from 'node:path'
import z from '@deepseek-ai/schemastery'
import { satisfies as semverSatisfies } from './lib/semver-check.js'

export const name = 'plugin-guardian'

/**
 * 全部依赖服务。sandboxPolicy 不在最初草稿清单里，但它是把快照写入按会话
 * 沙箱模式围栏（验收 2：read-only 写失败可见、workspace-write 只写工作区）的
 * 唯一受支持途径，因此如实加入 inject。
 */
export const inject = ['commands', 'configEditor', 'storage', 'fs', 'sandboxPolicy']

/** 本插件判定兼容性的目标 DSH 版本（与 package.json 的 engines.dsh 保持一致；随运行 DSH 版本更新）。 */
const RUNTIME_VERSION = '0.4.0-rc.2'
const GUARDIAN_VERSION = '0.1.0'
/** 自身包名（与 package.json 的 name 保持一致）；旧名仅用于兼容改名前的快照。 */
const SELF_PACKAGE = 'dsh-plugin-config-guardian'
const LEGACY_SELF_PACKAGES = new Set(['@local/dsh-plugin-guardian'])
const SNAPSHOT_SCHEMA_VERSION = 1
const SNAPSHOT_FORMAT = 'dsh-plugin-guardian/snapshot'
const PREROLLBACK_PREFIX = 'pre-rollback-'

export const Config = z.object({
  /** 快照目录：相对路径基于会话工作区根目录；也可使用绝对路径。 */
  snapshotDir: z.string().default('.dsh-guardian/snapshots'),
  /** 保留的快照份数（仅清理普通快照，回滚前快照不参与计数与清理）。 */
  keep: z.number().min(1).max(500).default(20),
  /** 每条命令输出的最大行数，超限截断并提示。 */
  outputLimit: z.number().min(5).max(500).default(50),
})

// ---------------- 公共 util ----------------

const USAGE = [
  '用法：',
  '  /guard snapshot            快照全部插件行与配置（本地配置，勿外传）',
  `  /guard check               检查插件版本声明对 DSH ${RUNTIME_VERSION} 的兼容性（只读）`,
  '  /guard rollback <快照文件>  先写回滚前快照，再经 configEditor 逐行恢复配置',
].join('\n')

/** 提取可读错误文本：message 优先，带 code 时一并给出；永不静默。 */
function errorMessage(error) {
  if (error instanceof Error) {
    const message = typeof error.message === 'string' && error.message.length > 0
      ? error.message
      : error.name
    return typeof error.code === 'string' && error.code.length > 0
      ? `${message}（${error.code}）`
      : message
  }
  try {
    return String(error)
  } catch {
    return '<无法显示的异常>'
  }
}

/** 输出行数超限时截断并给出可读提示。 */
function truncate(text, limit) {
  const lines = text.split('\n')
  if (lines.length <= limit) return text
  const head = lines.slice(0, limit)
  head.push(`…（共 ${lines.length} 行，超过输出上限 ${limit} 行，已截断）`)
  return head.join('\n')
}

/** Windows 文件名不含冒号，因此 ISO 时间里的 ':' 与 '.' 一律换成 '-'。 */
function isoFilename(date = new Date()) {
  return date.toISOString().replace(/[:.]/gu, '-') + '.json'
}

/** 按调用会话解析沙箱策略；工作区根目录缺失时抛出可读错误。 */
function policyOf(ctx, invocation) {
  const session = invocation.agent?.session
  const policy = ctx.sandboxPolicy.resolve(session === undefined ? {} : { session })
  if (typeof policy.workspaceRoot !== 'string' || policy.workspaceRoot.length === 0) {
    throw new Error('无法确定会话工作区根目录（sandbox policy 未提供 workspaceRoot）')
  }
  return policy
}

/** 解析 /guard 后的子命令；未知或参数错误都给出可读结果。 */
function parseGuardCommand(rawInput) {
  const input = rawInput.trim()
  if (input.length === 0) return { kind: 'usage' }
  const parts = input.split(/\s+/u)
  const sub = parts[0].toLowerCase()
  if (sub === 'snapshot' || sub === 'check') {
    return parts.length === 1
      ? { kind: sub }
      : { kind: 'bad-args', usage: `${sub} 不接受参数` }
  }
  if (sub === 'rollback') {
    return parts.length === 2
      ? { kind: 'rollback', snapshot: parts[1] }
      : { kind: 'bad-args', usage: 'rollback 用法：/guard rollback <快照文件名>' }
  }
  return { kind: 'unknown', sub }
}

/** 快照全部插件行：config 为生效配置（inherited 与 override 合并），恢复时逐行写回。 */
function collectRows(ctx) {
  return ctx.configEditor.configuration().map(({ entry, inherited, override }) => ({
    id: entry.options.id,
    name: entry.options.name,
    config: { ...inherited, ...override },
  }))
}

/** format-1 快照信封：schemaVersion 是读取端强制校验的唯一版本字段。 */
function snapshotDoc(rows, createdAt = new Date().toISOString()) {
  return {
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    format: SNAPSHOT_FORMAT,
    guardianVersion: GUARDIAN_VERSION,
    dshVersion: RUNTIME_VERSION,
    createdAt,
    rows,
  }
}

/** 解析并原子写入一份快照文件（父目录由 fs 后端递归创建）。 */
async function writeSnapshot(ctx, config, invocation, policy, doc, prefix = '') {
  const filename = prefix + isoFilename()
  const target = await ctx.fs.resolve(path.join(config.snapshotDir, filename), {
    cwd: policy.workspaceRoot,
    signal: invocation.signal,
  })
  await ctx.fs.writeText(
    target,
    JSON.stringify(doc, null, 2) + '\n',
    undefined,
    invocation.signal,
    policy,
  )
  return { filename, target }
}

/** 按 keep 清理旧快照；回滚前快照不参与。失败记入 warnings，绝不静默。 */
async function pruneSnapshots(ctx, config, invocation, policy, warnings) {
  const dir = await ctx.fs.resolve(config.snapshotDir, {
    cwd: policy.workspaceRoot,
    signal: invocation.signal,
  })
  let entries
  try {
    entries = await ctx.fs.listDir(dir, invocation.signal)
  } catch (error) {
    warnings.push(`旧快照清理检查失败：${errorMessage(error)}`)
    return 0
  }
  const snapshots = entries
    .filter(entry => entry.type === 'file'
      && entry.name.endsWith('.json')
      && !entry.name.startsWith(PREROLLBACK_PREFIX))
    .sort((a, b) => (a.name < b.name ? 1 : -1))
  const extra = snapshots.length - config.keep
  let pruned = 0
  for (const entry of snapshots.slice(0, extra)) {
    try {
      await ctx.fs.deleteFile(entry.target, undefined, invocation.signal, policy)
      pruned += 1
    } catch (error) {
      warnings.push(`清理旧快照 ${entry.name} 失败：${errorMessage(error)}`)
    }
  }
  return pruned
}

// ---------------- storage 'guardian' 域（鸭子类型，无 import） ----------------

/** 手写记录校验器：等价于 zod 校验 + storage-domain 的 parse 边界。 */
function parseMetaRecord(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('guardian 元记录必须是对象')
  }
  if (value.kind !== 'snapshot' && value.kind !== 'rollback') {
    throw new Error('guardian 元记录 kind 必须是 snapshot 或 rollback')
  }
  if (typeof value.at !== 'string' || typeof value.file !== 'string') {
    throw new Error('guardian 元记录 at/file 必须是字符串')
  }
  if (!Number.isInteger(value.rows) || value.rows < 0) {
    throw new Error('guardian 元记录 rows 必须是非负整数')
  }
  return value
}

/**
 * 'guardian' 域声明：与 @deepseek-ai/dsh-storage-domain 的 defineDomain 产物
 * 形状一致（open 时只读取 name/version/tables 与 valueSchema.parse）。
 */
const guardianDomainSpec = {
  name: 'guardian',
  version: 1,
  tables: {
    meta: { valueSchema: { parse: parseMetaRecord } },
  },
}

/**
 * 域句柄的惰性打开与 dispose 清理（全部走 ctx.effect）。
 * 域不可用时只返回可见警告，绝不阻断命令；快照文件始终是持久事实。
 */
function createJournal(ctx) {
  const state = { open: undefined, failure: undefined, disposed: false }
  let facility
  try {
    facility = ctx.storage.form('domain')
  } catch {
    facility = undefined
  }
  if (facility === undefined || typeof facility.open !== 'function') {
    return { record: async () => 'guardian 存储域未挂载，跳过记录' }
  }
  ctx.effect(() => {
    let closed = false
    const promise = facility.open(guardianDomainSpec)
    promise.then((domain) => {
      if (closed) {
        void domain.close()
        return
      }
      state.open = domain
    }, (error) => {
      if (closed) return
      state.failure = error
      ctx.logger.warn('plugin-guardian: guardian 存储域打开失败', error)
    })
    return async () => {
      closed = true
      // 标记已 dispose：回滚恢复 guardian 自身行会触发热重载并关闭本域，
      // 此后日志指针静默跳过（快照文件才是持久事实），不再产生告警。
      state.disposed = true
      const open = state.open
      state.open = undefined
      await open?.close()
    }
  })
  return {
    async record(value) {
      if (state.disposed) return undefined
      if (state.failure !== undefined) return `guardian 存储域不可用：${errorMessage(state.failure)}`
      if (state.open === undefined) return 'guardian 存储域尚未就绪，跳过记录'
      try {
        await state.open.table('meta').put('last', value)
        return undefined
      } catch (error) {
        return `guardian 存储域写入失败：${errorMessage(error)}`
      }
    },
  }
}

// ---------------- /guard snapshot ----------------

async function cmdSnapshot(ctx, config, journal, invocation) {
  try {
    const policy = policyOf(ctx, invocation)
    const rows = collectRows(ctx)
    if (rows.length === 0) {
      return { kind: 'error', text: 'snapshot 失败：configEditor 未返回任何插件行' }
    }
    const doc = snapshotDoc(rows)
    const warnings = []
    const { filename, target } = await writeSnapshot(ctx, config, invocation, policy, doc)
    const pruned = await pruneSnapshots(ctx, config, invocation, policy, warnings)
    const journalWarning = await journal.record({
      kind: 'snapshot', at: doc.createdAt, file: filename, rows: rows.length,
    })
    const lines = [
      `快照已保存：${ctx.fs.processPath(target)}`,
      `schemaVersion: ${doc.schemaVersion}，插件行 ${rows.length} 条，创建时间 ${doc.createdAt}`,
    ]
    if (pruned > 0) lines.push(`已按保留份数清理 ${pruned} 份旧快照（保留 ${config.keep} 份）`)
    for (const warning of warnings) lines.push(`警告：${warning}`)
    if (journalWarning !== undefined) lines.push(`警告：${journalWarning}`)
    lines.push('本地配置，勿外传。')
    return { kind: 'success', text: truncate(lines.join('\n'), config.outputLimit) }
  } catch (error) {
    return { kind: 'error', text: `snapshot 失败：${errorMessage(error)}` }
  }
}

// ---------------- /guard check ----------------

const DSH_PEER = /^@deepseek-ai\/dsh(?:$|-)/u
/** 官方包前缀：未声明版本范围时归为“官方内置”，随应用版本，不作为问题行。 */
const OFFICIAL_PACKAGE = /^@deepseek-ai\//u

/** 与运行时 Config 检查器相同的包目录解析：pluginPackages 按 Loader 树 baseUrl 解析。 */
function packageDirOf(ctx, entry) {
  const baseUrl = entry?.parent?.tree?.ctx?.baseUrl
  if (baseUrl === undefined) return undefined
  return ctx.get('pluginPackages')?.packageOf(entry.options.name, baseUrl)?.dir
}

function satisfiesRuntime(range) {
  try {
    return semverSatisfies(RUNTIME_VERSION, range)
  } catch {
    return false
  }
}

/** 预发布宽松判定：忽略“预发布版本需同元组预发布比较器”的准入规则，仅供 peer 范围“提示”级判定。 */
function satisfiesRuntimeLenient(range) {
  try {
    return semverSatisfies(RUNTIME_VERSION, range, { ignorePrereleaseGating: true })
  } catch {
    return false
  }
}

/** 判定一个插件行：兼容 / 可能不兼容 / 未声明。读取失败一律作为可见的问题行，不静默跳过。 */
async function judgeEntry(ctx, invocation, entry) {
  const dir = packageDirOf(ctx, entry)
  if (dir === undefined) {
    return OFFICIAL_PACKAGE.test(entry.options.name)
      ? { verdict: '内置', detail: '官方包未解析到包目录（未启用或随应用内置）' }
      : { verdict: '未声明', detail: '无法解析包目录（未读取版本声明）' }
  }
  let manifest
  try {
    const target = await ctx.fs.resolve(path.join(dir, 'package.json'), { signal: invocation.signal })
    manifest = JSON.parse(await ctx.fs.readText(target, invocation.signal))
  } catch (error) {
    return { verdict: '未声明', detail: `package.json 缺失或不可读：${errorMessage(error)}` }
  }
  const enginesDsh = manifest?.engines?.dsh
  if (typeof enginesDsh === 'string') {
    if (enginesDsh.trim().length === 0) {
      return { verdict: '可能不兼容', detail: 'engines.dsh 为空（无效声明，任何版本都会被拒绝）' }
    }
    return satisfiesRuntime(enginesDsh)
      ? { verdict: '兼容' }
      : { verdict: '可能不兼容', detail: `engines.dsh ${JSON.stringify(enginesDsh)} 不接受 ${RUNTIME_VERSION}` }
  }
  const peers = manifest?.peerDependencies
  const undeclared = detail => (OFFICIAL_PACKAGE.test(entry.options.name)
    ? { verdict: '内置', detail: `官方包未声明 engines.dsh/peer（随应用版本）：${detail}` }
    : { verdict: '未声明', detail })
  if (peers !== null && typeof peers === 'object') {
    const dshPeers = Object.entries(peers)
      .filter(([key, range]) => typeof range === 'string' && range.length > 0 && DSH_PEER.test(key))
    if (dshPeers.length === 0) {
      return undeclared('无 engines.dsh，也无 @deepseek-ai/dsh* peer 范围')
    }
    const failing = dshPeers.filter(([, range]) => !satisfiesRuntime(range))
    if (failing.length === 0) return { verdict: '兼容' }
    const hardFailing = failing.filter(([, range]) => !satisfiesRuntimeLenient(range))
    if (hardFailing.length === 0) {
      return {
        verdict: '提示',
        detail: `peer 范围仅因预发布语义不严格匹配 ${RUNTIME_VERSION}（${failing.map(([key, range]) => `${key} ${JSON.stringify(range)}`).join('；')}），运行时可能仍加载`,
      }
    }
    return {
      verdict: '可能不兼容',
      detail: `peer 范围不匹配：${hardFailing.map(([key, range]) => `${key} ${JSON.stringify(range)}`).join('；')}`,
    }
  }
  return undeclared('无 engines.dsh，也无 peerDependencies')
}

async function cmdCheck(ctx, config, invocation) {
  try {
    const entries = ctx.configEditor.entries()
    let compatible = 0
    let builtin = 0
    let hints = 0
    const hintRows = []
    const problems = []
    let incompatible = 0
    for (const entry of entries) {
      const judged = await judgeEntry(ctx, invocation, entry)
      if (judged.verdict === '兼容') {
        compatible += 1
        continue
      }
      if (judged.verdict === '内置') {
        builtin += 1
        continue
      }
      if (judged.verdict === '提示') {
        hints += 1
        hintRows.push(`${entry.options.id}（${entry.options.name}）`)
        continue
      }
      if (judged.verdict === '可能不兼容') incompatible += 1
      problems.push({ id: entry.options.id, name: entry.options.name, ...judged })
    }
    const lines = [
      `已检查 ${entries.length} 个插件行：兼容 ${compatible} 个，官方内置 ${builtin} 个，提示 ${hints} 个，问题 ${problems.length} 个（可能不兼容 ${incompatible}、未声明 ${problems.length - incompatible}）。`,
      `目标版本：DSH ${RUNTIME_VERSION}。依据：engines.dsh，其次 @deepseek-ai/dsh* peerDependencies 范围（全程只读）。`,
    ]
    for (const problem of problems) {
      lines.push(`- ${problem.id}（${problem.name}）：${problem.verdict}${problem.detail === undefined ? '' : ` —— ${problem.detail}`}`)
    }
    if (hints > 0) lines.push(`提示（非问题）：${hintRows.join('、')} —— @deepseek-ai/dsh* peer 范围仅因预发布语义不严格匹配 ${RUNTIME_VERSION}，运行时可能仍加载。`)
    if (problems.length === 0) lines.push('未发现问题插件。')
    if (builtin > 0) lines.push(`官方内置 ${builtin} 个：@deepseek-ai/* 包未声明版本范围的随应用版本，未列入问题。`)
    return { kind: 'success', text: truncate(lines.join('\n'), config.outputLimit) }
  } catch (error) {
    return { kind: 'error', text: `check 失败：${errorMessage(error)}` }
  }
}

// ---------------- /guard rollback ----------------

/** 校验快照名并读取 + 解析快照文件；任何异常都是可读错误。 */
async function readSnapshotDoc(ctx, config, invocation, policy, name) {
  const filename = name.endsWith('.json') ? name : name + '.json'
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\.json$/u.test(filename)) {
    throw new Error(`快照名 ${JSON.stringify(name)} 不合法：仅接受快照目录内的纯文件名（例如 ${isoFilename(new Date(0))} 的形式）`)
  }
  const dirTarget = await ctx.fs.resolve(config.snapshotDir, {
    cwd: policy.workspaceRoot,
    signal: invocation.signal,
  })
  const fileTarget = await ctx.fs.resolve(path.join(config.snapshotDir, filename), {
    cwd: policy.workspaceRoot,
    signal: invocation.signal,
  })
  if (!ctx.fs.contains(dirTarget, fileTarget)) {
    throw new Error(`快照 ${filename} 不在快照目录内，已拒绝`)
  }
  const text = await ctx.fs.readText(fileTarget, invocation.signal)
  return { filename, doc: JSON.parse(text) }
}

async function cmdRollback(ctx, config, journal, ownId, invocation, name) {
  try {
    const policy = policyOf(ctx, invocation)
    let loaded
    try {
      loaded = await readSnapshotDoc(ctx, config, invocation, policy, name)
    } catch (error) {
      return { kind: 'error', text: `rollback 失败：无法读取快照：${errorMessage(error)}。未做任何修改。` }
    }
    const { filename, doc } = loaded
    if (doc?.schemaVersion !== SNAPSHOT_SCHEMA_VERSION) {
      return {
        kind: 'error',
        text: `rollback 失败：快照 ${filename} 格式不符（schemaVersion ${JSON.stringify(doc?.schemaVersion)}，当前支持 ${SNAPSHOT_SCHEMA_VERSION}）。未做任何修改。`,
      }
    }
    if (!Array.isArray(doc.rows)) {
      return { kind: 'error', text: `rollback 失败：快照 ${filename} 缺少 rows 数组。未做任何修改。` }
    }
    // 1) 先写"回滚前快照"；失败即中止，绝不改动任何配置。
    let pre
    try {
      pre = await writeSnapshot(ctx, config, invocation, policy, snapshotDoc(collectRows(ctx)), PREROLLBACK_PREFIX)
    } catch (error) {
      return {
        kind: 'error',
        text: `rollback 中止：回滚前快照写入失败（未修改任何配置）：${errorMessage(error)}`,
      }
    }
    // 2) 逐行恢复；自身行放最后，避免中途热重载卸载本命令。
    // 真实运行中快照行 id 是 patch 行 id（如 'guardian'），而 loader 条目 id 可能是
    // 'include:guardian'，因此按「行 id 命中 entry id」或「包名命中自身包」双重判定。
    const isSelfRow = row => row?.id === ownId || row?.name === SELF_PACKAGE || LEGACY_SELF_PACKAGES.has(row?.name)
    const ordered = [...doc.rows].sort((a, b) => (isSelfRow(a) ? 1 : 0) - (isSelfRow(b) ? 1 : 0))
    const current = new Map(ctx.configEditor.entries().map(entry => [entry.options.id, entry]))
    const restored = []
    const failed = []
    for (const row of ordered) {
      const id = typeof row?.id === 'string' ? row.id : undefined
      if (id === undefined || typeof row.config !== 'object' || row.config === null) {
        failed.push({ id: id ?? '<未知>', reason: '快照行缺少 id 或 config 对象' })
        break
      }
      const entry = current.get(id)
      if (entry === undefined) {
        failed.push({ id, reason: '当前配置中不存在该行' })
        break
      }
      try {
        await ctx.configEditor.editRow(entry, () => structuredClone(row.config))
        restored.push(id)
      } catch (error) {
        failed.push({ id, reason: errorMessage(error) })
        break
      }
    }
    const untouched = ordered.slice(restored.length + failed.length).map(row => ({
      id: typeof row?.id === 'string' ? row.id : '<未知>',
      reason: '因先前失败未尝试',
    }))
    const notRestored = [...failed, ...untouched]
    const journalWarning = await journal.record({
      kind: 'rollback', at: new Date().toISOString(), file: filename, rows: restored.length,
    })
    const lines = [
      `回滚完成：已恢复 ${restored.length} 行，未恢复 ${notRestored.length} 行。`,
      `回滚前快照：${ctx.fs.processPath(pre.target)}`,
    ]
    lines.push(restored.length > 0 ? `已恢复：${restored.join('、')}` : '已恢复：（无）')
    if (notRestored.length > 0) {
      lines.push('未恢复：')
      for (const item of notRestored) lines.push(`  - ${item.id}：${item.reason}`)
    }
    lines.push('最终结果以 DSH 实际应用为准：每行写回均经 configEditor 校验并触发 Loader 重载，失败即停，配置未清空。')
    if (journalWarning !== undefined) lines.push(`警告：${journalWarning}`)
    return { kind: 'success', text: truncate(lines.join('\n'), config.outputLimit) }
  } catch (error) {
    return { kind: 'error', text: `rollback 失败：${errorMessage(error)}` }
  }
}

// ---------------- 注册与分发 ----------------

/**
 * 子命令表。新增子命令 = 在此加一行 + 新增一个实现函数，不改分发逻辑、
 * 不重构既有命令（维护约定）。
 */
const SUBCOMMANDS = Object.freeze({
  snapshot: cmdSnapshot,
  check: cmdCheck,
  rollback: cmdRollback,
})

function dispatch(ctx, config, journal, ownId, invocation) {
  const parsed = parseGuardCommand(invocation.rawInput)
  if (parsed.kind === 'usage') return { kind: 'success', text: USAGE }
  if (parsed.kind === 'unknown') return { kind: 'error', text: `未知子命令 ${JSON.stringify(parsed.sub)}。\n${USAGE}` }
  if (parsed.kind === 'bad-args') return { kind: 'error', text: `${parsed.usage}\n${USAGE}` }
  const command = SUBCOMMANDS[parsed.kind]
  return parsed.kind === 'rollback'
    ? command(ctx, config, journal, ownId, invocation, parsed.snapshot)
    : command(ctx, config, journal, invocation)
}

export function apply(ctx, config) {
  const journal = createJournal(ctx)
  const ownId = ctx.fiber?.entry?.id
  // 注册走 ctx.effect：返回的 disposer 即命令的反注册，dispose 时资源归零。
  ctx.effect(() => ctx.commands.register({
    name: 'guard',
    description: '快照、检查、回滚本机插件配置（本地文件，勿外传）',
    input: { hint: 'snapshot | check | rollback <快照文件>' },
    handler: invocation => dispatch(ctx, config, journal, ownId, invocation),
  }))
}
