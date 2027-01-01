/**
 * 最小 schemastery 桩：离线验收台加载真实 index.js 时替代 '@deepseek-ai/schemastery'，
 * 只需让 Config 的链式声明（default/min/max/description…）可执行且不抛错。
 */
const chainable = () => {
  const node = {
    default: () => node,
    min: () => node,
    max: () => node,
    description: () => node,
    required: () => node,
    role: () => node,
  }
  return node
}

const z = {
  string: chainable,
  number: chainable,
  boolean: chainable,
  object: shape => ({ type: 'object', shape }),
}

export default z
export const string = z.string
export const number = z.number
export const boolean = z.boolean
export const object = z.object
