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
  assert.deepEqual([...api.inject], ['slots', 'locale', 'connection', 'sessions', 'workspaces'])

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
    'createWorkspaceRequired', 'createNameRequired', 'errSessionsUnavailable', 'errSessionCreate',
    'errSessionTitleInvalid', 'errWorkspaceNotFound', 'errSessionAttach',
  ]
  // Section labels are looked up dynamically from parseMessageSections().
  const sectionKeys = ['secStatus', 'secFiles', 'secTests', 'secQuestions']
  for (const key of [...usedKeys, ...errorKeys, ...sectionKeys]) {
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

test('client parses board files into messages and recognizes the fixed four sections', () => {
  const { api } = loadClient()
  assert.ok(api.__test, 'client should expose its pure parsers for tests')
  const { parseBoardContent, parseMessageSections } = api.__test

  const legacy = parseBoardContent(
    '# 板\n\n## session-a @ 2026-12-30T02:00:00.000Z\n第一行\n第二行\n\n'
    + '## session-b @ 2026-12-30T03:00:00.000Z\n旧格式消息\n',
  )
  // Objects created inside the vm context carry that realm's prototypes.
  const plain = value => JSON.parse(JSON.stringify(value))
  assert.equal(legacy.preamble, '')
  assert.deepEqual(plain(legacy.messages), [
    { sessionId: 'session-a', timestamp: '2026-12-30T02:00:00.000Z', body: '第一行\n第二行' },
    { sessionId: 'session-b', timestamp: '2026-12-30T03:00:00.000Z', body: '旧格式消息' },
  ])

  const withPreamble = parseBoardContent('# 板\n\n手写说明\n\n## session-a @ 2026-12-30T02:00:00.000Z\n正文\n')
  assert.equal(withPreamble.preamble, '手写说明')
  assert.equal(withPreamble.messages.length, 1)

  const truncated = parseBoardContent('…被截断的前半段\n\n## session-a @ 2026-12-30T02:00:00.000Z\n正文\n')
  assert.equal(truncated.preamble, '…被截断的前半段')

  assert.deepEqual(plain(parseBoardContent('# 板\n')), { preamble: '', messages: [] })
  assert.deepEqual(plain(parseBoardContent('')), { preamble: '', messages: [] })

  const structured = '### 状态\n完成\n\n### 改动文件\n- a.ts\n\n### 测试\n无\n\n### 待决问题\n- 发版？'
  assert.deepEqual(plain(parseMessageSections(structured)), [
    { key: 'status', title: '状态', labelKey: 'secStatus', body: '完成' },
    { key: 'files', title: '改动文件', labelKey: 'secFiles', body: '- a.ts' },
    { key: 'tests', title: '测试', labelKey: 'secTests', body: '无' },
    { key: 'questions', title: '待决问题', labelKey: 'secQuestions', body: '- 发版？' },
  ])

  // Legacy posts, partial structures and content before the first heading
  // stay free-form so nothing is hidden by a partial parse.
  assert.equal(parseMessageSections('旧格式正文'), null)
  assert.equal(parseMessageSections('### 状态\n完成'), null)
  assert.equal(parseMessageSections('前缀\n\n### 状态\n完成\n\n### 改动文件\n无\n\n### 测试\n无\n\n### 待决问题\n无'), null)

  // Reordered sections are returned in the canonical order.
  const reordered = '### 测试\n通过\n\n### 状态\n完成\n\n### 改动文件\n无\n\n### 待决问题\n无'
  assert.deepEqual(plain(parseMessageSections(reordered).map(section => [section.key, section.body])), [
    ['status', '完成'],
    ['files', '无'],
    ['tests', '通过'],
    ['questions', '无'],
  ])
})

test('client creates a session in the chosen workspace and renames it before binding', async () => {
  const { api } = loadClient()
  const { createNamedSession } = api.__test
  assert.equal(typeof createNamedSession, 'function')

  const calls = []
  const sessions = {
    async create(options) {
      calls.push(['create', options])
      return 'session-new'
    },
    async using(id, options, operation) {
      calls.push(['using', id, options.source])
      const result = await operation({
        binding: {
          session: {
            async rename(title) {
              calls.push(['rename', title])
              return { ok: true, value: { title, seq: 1 } }
            },
          },
        },
      })
      calls.push(['released'])
      return result
    },
  }

  assert.equal(await createNamedSession(sessions, 'ws-1', '  新会话  '), 'session-new')
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    ['create', { workspaceId: 'ws-1' }],
    ['using', 'session-new', 'bulletinBoard'],
    ['rename', '新会话'],
    ['released'],
  ])

  await assert.rejects(
    () => createNamedSession(sessions, '', '名字'),
    error => error.code === 'workspace-required',
  )
  await assert.rejects(
    () => createNamedSession(sessions, 'ws-1', '   '),
    error => error.code === 'session-name-required',
  )
  await assert.rejects(
    () => createNamedSession(null, 'ws-1', '名字'),
    error => error.code === 'sessions-unavailable',
  )

  const renameFails = {
    async create() { return 'session-bad' },
    async using(_id, _options, operation) {
      return operation({
        binding: {
          session: {
            async rename() {
              return { ok: false, error: { code: 'session/title-invalid', message: 'bad title' } }
            },
          },
        },
      })
    },
  }
  await assert.rejects(
    () => createNamedSession(renameFails, 'ws-1', 'x'),
    error => error.code === 'session/title-invalid' && /bad title/.test(error.message),
  )
})
