/**
 * Offline checks for the client half (client.js): load it the way the browser
 * module loader does, then exercise the slot registration and the locale dicts
 * with stub React / stub ui-primitives / stub Cordis context.
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'client.js'), 'utf8')

let failures = 0
const check = (name, ok, detail) => {
  if (ok) console.log(`  ✓ ${name}`)
  else {
    failures += 1
    console.log(`  ✗ ${name}${detail === undefined ? '' : ` — ${String(detail)}`}`)
  }
}

/** Minimal React stand-in: createElement plus the hooks the page calls. */
const ReactStub = {
  createElement: (type, props, ...children) => ({ type, props, children }),
  useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
  useEffect: () => {},
  useSyncExternalStore: (subscribe, getSnapshot) => getSnapshot(),
  Fragment: 'Fragment',
}

/** Minimal ui-primitives stand-in: same component names the official package exports. */
const primitivesStub = {
  SettingsForm: 'SettingsForm',
  SettingsValueField: 'SettingsValueField',
  Switch: 'Switch',
  SettingsFormModel: class {
    constructor(scope, specs) {
      this.scope = scope
      this.specs = specs
      this.staged = new Map()
    }
    bind(project) {
      this.project = project
      return { getSnapshot: project, subscribe: () => () => {} }
    }
    field(field) {
      const spec = this.specs.find((item) => item.field === field)
      const section = this.scope.getSnapshot().value ?? {}
      return { text: spec === undefined ? '' : spec.format(section[field]), overridden: false, invalid: false }
    }
    shell() {
      return { available: true, writable: true, dirty: false, invalid: false, saving: false, failed: false }
    }
    actions() {
      return { edit: () => {}, resetField: () => {}, save: () => {}, discard: () => {} }
    }
    dispose() {}
  },
  settingsNumberField: (field) => ({
    field,
    format: (value) => (typeof value === 'number' ? String(value) : ''),
    parse: (text) => (text.trim() === '' ? { kind: 'clear' } : { kind: 'set', value: Number(text) }),
  }),
  settingsTextField: (field) => ({
    field,
    format: (value) => (typeof value === 'string' ? value : ''),
    parse: (text) => (text.trim() === '' ? { kind: 'clear' } : { kind: 'set', value: text.trim() }),
  }),
}

let factory
globalThis.window = {
  __ModuleLoader__: {
    load: (spec) => {
      check('loader id 等于包名', spec.id === 'dsh-qqbot-addons', spec.id)
      factory = spec.factory
    },
  },
}

console.log('\n[1] 模块加载')
new Function(source)()
const module = factory((id) => {
  if (id === 'react') return ReactStub
  if (id === '@deepseek-ai/dsh-client-ui-primitives') return primitivesStub
  throw new Error(`unexpected require(${id})`)
})
check('导出 apply', typeof module.apply === 'function')
check(
  'inject 含 slots / configForms / locale',
  Array.isArray(module.inject) && ['slots', 'configForms', 'locale'].every((dep) => module.inject.includes(dep)),
  JSON.stringify(module.inject),
)

console.log('\n[2] 注册 plugins.row.config')
const effects = []
const registered = []
const localeDicts = []
let served
let whileServedNamespaces
const ctx = {
  effect: (run) => { effects.push(run()); return () => {} },
  locale: {
    register: (ns, dicts) => { localeDicts.push([ns, dicts]); return () => {} },
  },
  configForms: {
    get: (entryId) => {
      check('configForms.get 用 entry id', entryId === 'qqbot-addons', entryId)
      return {
        getSnapshot: () => ({ status: 'ready', value: { maxChars: 900, voice: { enabled: true } }, base: {}, user: {}, writable: true, revision: 1 }),
        subscribe: () => () => {},
        mutate: async () => true,
      }
    },
    whileServed: (namespaces, register) => {
      whileServedNamespaces = namespaces
      served = register(new Set(namespaces))
      return () => { served = undefined }
    },
  },
  slots: {
    inject: (owner, install) => {
      check('inject 绑定 plugins.row.config', owner === 'plugins.row.config', owner)
      install()
      return () => {}
    },
    register: (options, component) => {
      registered.push({ options, component })
      return () => {}
    },
  },
}
module.apply(ctx)

check('只监听 qqbot-addons 命名空间', JSON.stringify(whileServedNamespaces) === '["qqbot-addons"]', JSON.stringify(whileServedNamespaces))
check('注册了一个组件', registered.length === 1, String(registered.length))
const entry = registered[0]
check('key 为 dsh-qqbot-addons#qqbot-addons', entry?.options.key === 'dsh-qqbot-addons#qqbot-addons', entry?.options.key)
check('声明 locale 命名空间', entry?.options.locale === 'qqbotAddonsClient', entry?.options.locale)
check('组件是函数', typeof entry?.component === 'function')
const injected = entry?.options.inject?.()
check('inject 返回 store 与动作', injected !== undefined && typeof injected.store === 'object' && typeof injected.save === 'function')

console.log('\n[3] 语言字典')
const [ns, dicts] = localeDicts[0] ?? []
check('注册了 qqbotAddonsClient', ns === 'qqbotAddonsClient', ns)
check('含 zh 与 en', dicts !== undefined && 'zh' in dicts && 'en' in dicts)
for (const key of ['save', 'saving', 'saveFailed', 'unavailable', 'readOnly', 'cwd.label', 'voice.enabled.label', 'watch.hint']) {
  check(`zh.${key} 存在`, typeof dicts?.zh?.[key] === 'string', dicts?.zh?.[key])
  check(`en.${key} 存在`, typeof dicts?.en?.[key] === 'string', dicts?.en?.[key])
}

console.log('\n[4] 表单渲染')
const t = (key) => dicts.zh[key] ?? key
const tree = entry.component({ t, ...injected })
check('返回 SettingsForm', tree?.type === 'SettingsForm', String(tree?.type))
check('渲染 12 个控件', Array.isArray(tree?.children?.[0]) && tree.children[0].length === 12, String(tree?.children?.[0]?.length))
const switches = tree.children[0].filter((item) => typeof item.type === 'function')
check('两个开关行', switches.length === 2, String(switches.length))
const values = tree.children[0].filter((item) => item.type === 'SettingsValueField')
check('十个值字段', values.length === 10, String(values.length))
check('开关读取 on 文本', tree.children[0].find((item) => item.props?.label === '启用语音')?.props.checked === true)

console.log(failures === 0 ? '\n结果：全部通过' : `\n结果：${String(failures)} 项失败`)
process.exitCode = failures === 0 ? 0 : 1
