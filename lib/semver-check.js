/**
 * 零依赖的 semver 范围判定，仅覆盖 DSH 插件 `engines.dsh` 与
 * `@deepseek-ai/dsh*` peerDependencies 中实际出现的写法。
 * 语义对齐 node-semver（includePrerelease 默认关闭，即 prerelease 版本
 * 只被"同 [major,minor,patch] 元组且带 prerelease"的比较器接受）。
 * 正确性由 test/semver-equivalence.mjs 对照真实 semver 验证。
 */

/** 解析 'x.y.z-pre+build' 形式的版本；不合法返回 undefined。 */
export function parseVersion(input) {
  if (typeof input !== 'string') return undefined
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/u.exec(input.trim())
  if (match === null) return undefined
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    pre: match[4] === undefined ? [] : match[4].split('.').map(id => (/^\d+$/u.test(id) ? Number(id) : id)),
  }
}

function comparePre(a, b) {
  if (a.length === 0 && b.length === 0) return 0
  if (a.length === 0) return 1 // release > prerelease
  if (b.length === 0) return -1
  const length = Math.max(a.length, b.length)
  for (let index = 0; index < length; index += 1) {
    const left = a[index]
    const right = b[index]
    if (left === undefined) return -1
    if (right === undefined) return 1
    const leftNumber = typeof left === 'number'
    const rightNumber = typeof right === 'number'
    if (leftNumber && !rightNumber) return -1 // numeric < alphanumeric
    if (!leftNumber && rightNumber) return 1
    if (left < right) return -1
    if (left > right) return 1
  }
  return 0
}

/** 标准 semver 优先级比较：-1 / 0 / 1。 */
export function compare(a, b) {
  if (a.major !== b.major) return a.major < b.major ? -1 : 1
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1
  return comparePre(a.pre, b.pre)
}

const isPre = version => version.pre.length > 0

/** 无通配的版本元组（用于上限计算与 prerelease 同元组判定）。 */
function tuple(version) {
  return { major: version.major, minor: version.minor, patch: version.patch }
}

function sameTuple(left, right) {
  return left.major === right.major && left.minor === right.minor && left.patch === right.patch
}

/**
 * 解析一个比较器 token，形如 [op]version，version 可含 x 通配与 prerelease。
 * 通配语义对齐 node-semver 的 replaceXRange。
 * 返回 { any, never, op, low, high, pre }；high 为排他上限元组（undefined 表示无上限）。
 */
function parseComparator(token) {
  const match = /^(>=|<=|>|<|=|~|\^)?\s*v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/u.exec(token)
  if (match === null) return undefined
  const op = match[1] ?? ''
  const part = (raw) => {
    if (raw === undefined) return undefined
    if (raw === '*' || raw.toLowerCase() === 'x') return 'x'
    return Number(raw)
  }
  const major = part(match[2])
  const minor = part(match[3])
  const patch = part(match[4])
  const pre = match[5] === undefined ? [] : match[5].split('.').map(id => (/^\d+$/u.test(id) ? Number(id) : id))

  const never = { any: false, never: true, op, low: undefined, high: undefined, pre }
  const any = { any: true, op, low: undefined, high: undefined, pre }
  const exact = low => ({ any: false, op: '=', low, high: undefined, pre })
  const range = (low, high) => ({ any: false, op: '>=', low, high, pre })
  const bound = (boundOp, low) => ({ any: false, op: boundOp, low, high: undefined, pre })

  if (major === 'x' || major === undefined) {
    // '*'、'x'：'>'/'<' 永不满足（对齐 node-semver 的 <0.0.0-0）；其余无约束。
    return op === '>' || op === '<' ? never : any
  }
  const m = minor === undefined || minor === 'x' ? 0 : minor
  const p = patch === undefined || patch === 'x' ? 0 : patch
  const base = { major, minor: m, patch: p, pre }

  if (minor === 'x') {
    const upper = { major: major + 1, minor: 0, patch: 0, pre: [] }
    switch (op) {
      case '': case '=': return range(base, upper)
      case '>': return bound('>=', upper)
      case '<=': return bound('<', upper)
      case '<': return bound('<', base)
      case '>=': return bound('>=', base)
      case '^': case '~': return range(base, upper)
      default: return undefined
    }
  }
  if (patch === 'x') {
    const upper = { major, minor: m + 1, patch: 0, pre: [] }
    switch (op) {
      case '': case '=': return range(base, upper)
      case '>': return bound('>=', upper)
      case '<=': return bound('<', upper)
      case '<': return bound('<', base)
      case '>=': return bound('>=', base)
      case '^': return range(base, major === 0 ? upper : { major: major + 1, minor: 0, patch: 0, pre: [] })
      case '~': return range(base, upper)
      default: return undefined
    }
  }
  switch (op) {
    case '': {
      // 无操作符的部分版本是 x 范围（对齐 node-semver）：'1' ≡ '1.x'，'1.2' ≡ '1.2.x'。
      if (minor === undefined) return range(base, { major: major + 1, minor: 0, patch: 0, pre: [] })
      if (patch === undefined) return range(base, { major, minor: m + 1, patch: 0, pre: [] })
      return exact(base)
    }
    case '=':
      return exact(base)
    case '^': {
      const high = (major > 0 || minor === undefined)
        ? { major: major + 1, minor: 0, patch: 0, pre: [] }
        : m > 0
          ? { major: 0, minor: m + 1, patch: 0, pre: [] }
          : patch === undefined
            ? { major: 0, minor: 1, patch: 0, pre: [] }
            : { major: 0, minor: 0, patch: p + 1, pre: [] }
      return range(base, high)
    }
    case '~': {
      const high = minor === undefined
        ? { major: major + 1, minor: 0, patch: 0, pre: [] }
        : { major, minor: m + 1, patch: 0, pre: [] }
      return range(base, high)
    }
    case '>=': case '>': case '<': case '<=':
      return bound(op, base)
    default:
      return undefined
  }
}

function testComparator(version, comparator) {
  if (comparator.any) return true
  if (comparator.never) return false
  const low = comparator.low
  if (low !== undefined) {
    const lowComparison = compare(version, low)
    switch (comparator.op) {
      case '=':
        if (lowComparison !== 0) return false
        break
      case '>':
        if (lowComparison <= 0) return false
        break
      case '>=':
        if (lowComparison < 0) return false
        break
      case '<':
        if (lowComparison >= 0) return false
        break
      case '<=':
        if (lowComparison > 0) return false
        break
      default:
        return false
    }
  }
  const high = comparator.high
  if (high !== undefined && compare(version, high) >= 0) return false
  return true
}

function satisfiesSet(version, setText, options = {}) {
  const comparators = []
  // 归一化：'>= 0.4.0' 这类操作符与版本之间的空白（对齐 node-semver 的解析）。
  const normalized = setText.replace(/(>=|<=|>|<|=|~|\^)\s+(?=[vxX*]|\d)/gu, '$1')
  const hyphen = normalized.split(/\s+-\s+/u)
  if (hyphen.length === 2) {
    for (const [operator, side] of [['>=', hyphen[0].trim()], ['<=', hyphen[1].trim()]]) {
      const comparator = parseComparator(`${operator}${side}`)
      if (comparator === undefined) return false
      comparators.push(comparator)
    }
  } else {
    for (const token of normalized.split(/\s+/u)) {
      if (token.length === 0) continue
      const comparator = parseComparator(token)
      if (comparator === undefined) return false
      comparators.push(comparator)
    }
  }
  if (comparators.length === 0) return false
  // prerelease 语义（对齐 node-semver includePrerelease=false）：
  // prerelease 版本只被"同 [major,minor,patch] 且自身带 prerelease"的比较器接受；'*' 与 x 范围也不例外。
  // options.ignorePrereleaseGating=true 时跳过该准入规则（仅供 peer 范围“提示”级判定使用）。
  if (isPre(version) && options.ignorePrereleaseGating !== true) {
    const admitted = comparators.some(comparator => comparator.pre.length > 0
      && comparator.low !== undefined && sameTuple(comparator.low, version))
    if (!admitted) return false
  }
  return comparators.every(comparator => testComparator(version, comparator))
}

/**
 * 版本是否满足范围；空/非字符串范围一律 false（对齐 DSH：空 engines.dsh 拒绝一切版本）。
 * options.ignorePrereleaseGating：忽略“预发布版本需同元组预发布比较器”的准入规则（提示级判定）。
 */
export function satisfies(versionInput, rangeInput, options = {}) {
  const version = parseVersion(versionInput)
  if (version === undefined) return false
  if (typeof rangeInput !== 'string') return false
  const text = rangeInput.trim()
  if (text.length === 0) return false
  for (const orSet of text.split('||')) {
    if (satisfiesSet(version, orSet.trim(), options)) return true
  }
  return false
}
