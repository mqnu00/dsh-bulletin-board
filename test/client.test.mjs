import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

/** Minimal React stand-in: enough to run one render of the settings section. */
function fakeReact() {
  let cursor = 0
  const states = []
  return {
    reset() {
      cursor = 0
    },
    createElement(type, props, ...children) {
      return { type, props: props || {}, children }
    },
    useState(initial) {
      const index = cursor++
      if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial
      return [states[index], () => {}]
    },
    useCallback(fn) {
      cursor++
      return fn
    },
    useEffect() {
      cursor++
    },
    useMemo(fn) {
      cursor++
      return fn()
    },
  }
}

/** Load the client module with a fake `window.__ModuleLoader__` and `document`. */
function loadClient() {
  const react = fakeReact()
  let loaded
  const windowObject = {
    __ModuleLoader__: {
      load(definition) {
        loaded = definition
      },
    },
  }
  const styles = []
  const document = {
    createElement(tag) {
      const element = {
        tag,
        attrs: {},
        textContent: '',
        setAttribute(name, value) {
          element.attrs[name] = value
        },
        remove() {
          element.removed = true
        },
      }
      return element
    },
    head: {
      appendChild(element) {
        styles.push(element)
      },
    },
  }
  vm.runInNewContext(source, { window: windowObject, document, console }, { filename: 'client.js' })
  assert.ok(loaded, 'client module should register itself')
  const api = loaded.factory((name) => {
    if (name === 'react') return react
    throw new Error(`unexpected require: ${name}`)
  })
  return { api, react, styles }
}

test('client registers the bulletin-board settings section and its locales', () => {
  const { api, react, styles } = loadClient()
  assert.deepEqual([...api.inject], ['slots', 'locale', 'connection', 'sessions'])

  let registeredLocale = null
  const slotRegistrations = []
  const effects = []
  const connection = { rpc: { call: async () => ({ ok: true, value: { boards: [] } }) } }
  const sessions = {
    list: {
      getSnapshot: () => ({ ids: [], byId: {} }),
      subscribe: () => () => {},
    },
  }
  const ctx = {
    locale: {
      register(ns, dicts) {
        registeredLocale = { ns, dicts }
        return () => {}
      },
      bind() {
        return (key, params) => {
          let text = registeredLocale?.dicts.zh?.[key] ?? key
          if (params) {
            for (const name of Object.keys(params)) text = text.replaceAll(`{${name}}`, String(params[name]))
          }
          return text
        }
      },
    },
    connection,
    sessions,
    slots: {
      inject(name, callback) {
        assert.equal(name, 'settings.section')
        callback()
      },
      register(options, component) {
        slotRegistrations.push({ options, component })
        return () => {}
      },
    },
    effect(fn, label) {
      const dispose = fn()
      effects.push({ label, dispose })
    },
  }

  api.apply(ctx)

  assert.ok(registeredLocale)
  assert.equal(registeredLocale.ns, 'dsh-bulletin-board')
  assert.ok(registeredLocale.dicts.zh)
  assert.ok(registeredLocale.dicts.en)

  assert.equal(slotRegistrations.length, 1)
  const { options, component } = slotRegistrations[0]
  assert.equal(options.name, 'settings.section')
  assert.equal(options.id, 'bulletin-board')
  assert.equal(typeof options.order, 'number')
  assert.equal(typeof component, 'function')
  assert.equal(options.label(), '公告栏')

  assert.equal(styles.length, 1)
  assert.equal(styles[0].attrs['data-dsh-plugin'], 'dsh-bulletin-board')

  // Every literal translation key is present in both dictionaries.
  const usedKeys = new Set()
  for (const match of source.matchAll(/\bt\('([^']+)'/g)) usedKeys.add(match[1])
  const errorKeys = [
    'titleRequired', 'titleTooLong', 'errSessionIds', 'errSessionId', 'errBoardId',
    'errBoardNotFound', 'errTooManyMembers', 'errStateCorrupt', 'errTitleTaken', 'errRpcUnavailable',
  ]
  for (const key of [...usedKeys, ...errorKeys]) {
    assert.ok(key in registeredLocale.dicts.zh, `zh dictionary is missing ${key}`)
    assert.ok(key in registeredLocale.dicts.en, `en dictionary is missing ${key}`)
  }
  const zhKeys = Object.keys(registeredLocale.dicts.zh).sort()
  const enKeys = Object.keys(registeredLocale.dicts.en).sort()
  assert.deepEqual(zhKeys, enKeys, 'zh and en dictionaries should have the same keys')

  // One render of the initial state should not throw.
  react.reset()
  const tree = component({})
  assert.ok(tree, 'component should render an element')
  assert.equal(tree.props.className, 'dshbb-section')

  // Cleanup removes the injected style.
  for (const effect of effects) {
    if (typeof effect.dispose === 'function') effect.dispose()
  }
  assert.equal(styles[0].removed, true)
})
