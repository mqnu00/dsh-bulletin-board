import test from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  BoardError,
  BoardStore,
  buildNotice,
  buildNoticeMessage,
  normalizeSessionIds,
  resolveDshHome,
} from '../lib/core.js'
import { apply } from '../index.js'

/** Fresh temp DSH home + store, cleaned up after the test. */
function tempStore(t) {
  const home = mkdtempSync(join(tmpdir(), 'dsh-bulletin-board-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  return { home, store: new BoardStore(home) }
}

function expectCode(code) {
  return (error) => {
    assert.ok(error instanceof BoardError, `expected BoardError, got ${error}`)
    assert.equal(error.code, code)
    return true
  }
}

// ── BoardStore ───────────────────────────────────────────────────────────────

test('create writes one Markdown file per board and records it in state', (t) => {
  const { store } = tempStore(t)
  const { board, added } = store.create({ title: '  前端   讨论  ', sessionIds: ['session-a'] })

  assert.match(board.id, /^board-[0-9a-f]{8}$/)
  assert.equal(board.title, '前端 讨论')
  assert.equal(board.path, join(store.boardsDir, `${board.id}.md`))
  assert.ok(existsSync(board.path))
  assert.equal(readFileSync(board.path, 'utf8'), '# 前端 讨论\n')
  assert.deepEqual(added, ['session-a'])
  assert.equal(board.members.length, 1)
  assert.equal(board.members[0].sessionId, 'session-a')
  assert.equal(board.members[0].announced, false)

  const listed = store.list()
  assert.equal(listed.length, 1)
  assert.deepEqual(listed[0], board)

  const read = store.read(board.id)
  assert.equal(read.exists, true)
  assert.equal(read.content, '# 前端 讨论\n')
  assert.equal(read.path, board.path)
})

test('bind adds only new members, pendingFor only reports undelivered notices', (t) => {
  const { store } = tempStore(t)
  const { board } = store.create({ title: '讨论板' })
  assert.deepEqual(board.members, [])

  let result = store.bind(board.id, ['session-a', 'session-b', 'session-a'])
  assert.deepEqual(result.added, ['session-a', 'session-b'])
  assert.equal(result.board.members.length, 2)

  result = store.bind(board.id, ['session-b', 'session-c'])
  assert.deepEqual(result.added, ['session-c'])

  assert.equal(store.pendingFor('session-a').length, 1)
  assert.equal(store.pendingFor('session-a')[0].board.id, board.id)
  assert.equal(store.pendingFor('session-c').length, 1)
  assert.equal(store.pendingFor('session-unknown').length, 0)

  assert.equal(store.markAnnounced(board.id, 'session-a'), true)
  assert.equal(store.markAnnounced(board.id, 'session-a'), false)
  assert.equal(store.pendingFor('session-a').length, 0)
  assert.equal(store.pendingFor('session-b').length, 1)

  const after = store.unbind(board.id, 'session-b')
  assert.deepEqual(after.members.map(member => member.sessionId), ['session-a', 'session-c'])
  assert.equal(store.pendingFor('session-b').length, 0)
})

test('unbind of an absent member is a no-op; re-binding sends a fresh notice', (t) => {
  const { store } = tempStore(t)
  const { board } = store.create({ title: '板', sessionIds: ['session-a'] })
  assert.equal(store.markAnnounced(board.id, 'session-a'), true)

  const after = store.unbind(board.id, 'session-not-member')
  assert.deepEqual(after.members.map(member => member.sessionId), ['session-a'])

  const rebound = store.bind(board.id, ['session-a'])
  assert.deepEqual(rebound.added, [])
  assert.equal(store.pendingFor('session-a').length, 0)

  store.unbind(board.id, 'session-a')
  const fresh = store.bind(board.id, ['session-a'])
  assert.deepEqual(fresh.added, ['session-a'])
  assert.equal(store.pendingFor('session-a').length, 1)
})

test('remove drops the state entry and the board file', (t) => {
  const { store } = tempStore(t)
  const { board } = store.create({ title: '要删的' })
  assert.ok(existsSync(board.path))

  const removed = store.remove(board.id)
  assert.equal(removed.id, board.id)
  assert.equal(existsSync(board.path), false)
  assert.equal(store.list().length, 0)
  assert.throws(() => store.get(board.id), expectCode('board-not-found'))
})

test('read reports a missing file and truncates large files to the tail', (t) => {
  const { store } = tempStore(t)
  const { board } = store.create({ title: 'x' })

  unlinkSync(board.path)
  const missing = store.read(board.id)
  assert.equal(missing.exists, false)
  assert.equal(missing.content, '')

  writeFileSync(board.path, `# x\n${'abcdefghij'.repeat(5)}`, 'utf8')
  appendFileSync(board.path, 'TAIL', 'utf8')
  const read = store.read(board.id, { limit: 10 })
  assert.equal(read.exists, true)
  assert.equal(read.truncated, true)
  assert.equal(read.content, 'efghijTAIL')
  assert.equal(read.size, Buffer.byteLength(readFileSync(board.path)))
})

test('state survives a new store instance and corrupt state fails loudly', (t) => {
  const { home, store } = tempStore(t)
  const { board } = store.create({ title: '持久化', sessionIds: ['session-a'] })

  const again = new BoardStore(home)
  assert.equal(again.list()[0].id, board.id)
  assert.equal(again.list()[0].title, '持久化')
  assert.deepEqual(again.pendingFor('session-a').map(entry => entry.board.id), [board.id])

  writeFileSync(join(home, 'bulletin-board', 'state.json'), '{not json', 'utf8')
  assert.throws(() => again.list(), expectCode('state-corrupt'))
})

test('invalid input is rejected with stable codes', (t) => {
  const { store } = tempStore(t)
  assert.throws(() => store.create({ title: '   ' }), expectCode('invalid-title'))
  assert.throws(() => store.create({ title: 42 }), expectCode('invalid-title'))
  assert.throws(() => store.create({ title: 'x'.repeat(61) }), expectCode('title-too-long'))
  assert.throws(() => store.bind('board-00000000', ['session-a']), expectCode('board-not-found'))
  assert.throws(() => store.bind('nope', []), expectCode('invalid-board-id'))
  assert.throws(() => normalizeSessionIds('not-an-array'), expectCode('invalid-session-ids'))
  assert.throws(() => normalizeSessionIds(['has space']), expectCode('invalid-session-id'))
  assert.throws(() => normalizeSessionIds(['']), expectCode('invalid-session-id'))

  const { board } = store.create({ title: 'ok' })
  assert.throws(() => store.unbind(board.id, ''), expectCode('invalid-session-id'))
  assert.throws(() => store.read('board-00000000'), expectCode('board-not-found'))
})

test('resolveDshHome honours DSH_HOME and otherwise falls back to ~/.dsh', () => {
  assert.equal(resolveDshHome({ DSH_HOME: ' /tmp/dsh-home ' }), '/tmp/dsh-home')
  assert.ok(resolveDshHome({}).endsWith('/.dsh'))
})

// ── notice / message ─────────────────────────────────────────────────────────

test('the notice carries the file path, identity hint, format and rules', (t) => {
  const { store } = tempStore(t)
  const { board } = store.create({ title: '前端讨论', sessionIds: ['session-a'] })
  const notice = buildNotice(board)

  assert.ok(notice.includes('前端讨论'))
  assert.ok(notice.includes(board.path))
  assert.ok(notice.includes('echo $DSH_SESSION_ID'))
  assert.ok(notice.includes('## <你的会话ID> @ <ISO 时间戳>'))
  assert.ok(notice.includes('你自己决定'))
  assert.ok(notice.includes('只追加'))
  assert.ok(notice.includes('不要修改或删除已有内容'))
  assert.ok(notice.includes('其他成员会话也收到了这份通知'))
})

test('the injected message is a user message stamped with this plugin source', (t) => {
  const { store } = tempStore(t)
  const { board } = store.create({ title: '前端讨论' })
  const message = buildNoticeMessage(board)

  assert.equal(message.role, 'user')
  assert.match(message.id, /^[0-9a-f-]{36}$/)
  assert.equal(message.content.length, 1)
  assert.equal(message.content[0].type, 'text')
  assert.equal(message.content[0].text, buildNotice(board))
  assert.equal(message.source.kind, 'dsh-bulletin-board')
  assert.equal(message.source.form, 'notice')
  assert.ok(message.source.summary.length <= 120)
  assert.ok(message.source.summary.includes('前端讨论'))
})

// ── Host integration with a fake context ─────────────────────────────────────

function makeAgent(id) {
  return {
    id,
    injected: [],
    inject(message) {
      this.injected.push(message)
    },
  }
}

/** Mount index.js against a minimal fake ctx and return its live registrations. */
function setupHost(t) {
  const home = mkdtempSync(join(tmpdir(), 'dsh-bulletin-board-host-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const agents = new Map()
  const listeners = new Map()
  const routes = new Map()
  const warnings = []
  const logger = { warn: (message) => { warnings.push(String(message)) } }
  const connection = {
    fetch: {
      register(spec) {
        routes.set(spec.path, spec)
        return () => { routes.delete(spec.path) }
      },
    },
  }
  const ctx = {
    logger: () => logger,
    agents: {
      get: id => agents.get(id),
      list: () => [...agents.values()],
    },
    on(event, listener) {
      listeners.set(event, listener)
      return () => { listeners.delete(event) }
    },
    inject(_deps, callback) {
      callback(ctx)
      return () => {}
    },
    get(service) {
      return service === 'connection' ? connection : undefined
    },
    connection,
  }
  apply(ctx, { homeDir: home })
  return { home, agents, listeners, routes, warnings }
}

async function callRpc(routes, endpoint, payload) {
  const spec = routes.get(`/api/dsh-bulletin-board/${endpoint}`)
  assert.ok(spec, `route ${endpoint} should be registered`)
  assert.deepEqual(spec.methods, ['POST'])
  const request = new Request(`http://localhost${spec.path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      type: 'client-request',
      rpcId: 'rpc-test',
      method: `dsh-bulletin-board/${endpoint}`,
      payload,
    }),
  })
  const response = await spec.fetch(request)
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.type, 'server-response')
  assert.equal(body.rpcId, 'rpc-test')
  return body.result
}

test('host RPC: create, bind a live session, list, read, unbind, remove', async (t) => {
  const host = setupHost(t)
  const agent = makeAgent('session-a')
  host.agents.set('session-a', agent)

  const created = await callRpc(host.routes, 'create', { title: '团队公告' })
  assert.equal(created.ok, true)
  const board = created.value.board
  assert.equal(board.title, '团队公告')

  const listed = await callRpc(host.routes, 'list', {})
  assert.equal(listed.ok, true)
  assert.deepEqual(listed.value.boards.map(entry => entry.id), [board.id])

  const bound = await callRpc(host.routes, 'bind', { boardId: board.id, sessionIds: ['session-a'] })
  assert.equal(bound.ok, true)
  assert.equal(bound.value.board.members[0].announced, true)
  assert.equal(agent.injected.length, 1)
  assert.ok(agent.injected[0].content[0].text.includes(board.path))
  assert.ok(agent.injected[0].source.summary.includes('团队公告'))

  // Binding the same session again must not inject a second notice.
  const rebound = await callRpc(host.routes, 'bind', { boardId: board.id, sessionIds: ['session-a'] })
  assert.equal(rebound.ok, true)
  assert.equal(agent.injected.length, 1)

  const read = await callRpc(host.routes, 'read', { boardId: board.id })
  assert.equal(read.ok, true)
  assert.equal(read.value.exists, true)
  assert.match(read.value.content, /# 团队公告/)

  const unbound = await callRpc(host.routes, 'unbind', { boardId: board.id, sessionId: 'session-a' })
  assert.equal(unbound.ok, true)
  assert.deepEqual(unbound.value.board.members, [])

  const removed = await callRpc(host.routes, 'remove', { boardId: board.id })
  assert.equal(removed.ok, true)
  assert.equal(existsSync(board.path), false)
  const empty = await callRpc(host.routes, 'list', {})
  assert.deepEqual(empty.value.boards, [])
})

test('offline bind delivers exactly once when the session next starts', async (t) => {
  const host = setupHost(t)
  const created = await callRpc(host.routes, 'create', { title: '离线板', sessionIds: ['session-b'] })
  assert.equal(created.ok, true)
  const board = created.value.board
  assert.equal(board.members[0].announced, false)

  const listener = host.listeners.get('agent/created')
  assert.equal(typeof listener, 'function')

  const agent = makeAgent('session-b')
  host.agents.set('session-b', agent)
  assert.equal(listener({ agent, source: 'fresh' }), undefined)
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(agent.injected.length, 1)
  assert.ok(agent.injected[0].content[0].text.includes(board.path))

  const listed = await callRpc(host.routes, 'list', {})
  assert.equal(listed.value.boards[0].members[0].announced, true)

  // A later resume must not repeat the notice.
  listener({ agent, source: 'resume' })
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(agent.injected.length, 1)
})

test('a session bound to two boards receives both notices on activation', async (t) => {
  const host = setupHost(t)
  const first = await callRpc(host.routes, 'create', { title: '板一', sessionIds: ['session-c'] })
  const second = await callRpc(host.routes, 'create', { title: '板二', sessionIds: ['session-c'] })
  assert.equal(first.ok && second.ok, true)

  const agent = makeAgent('session-c')
  host.agents.set('session-c', agent)
  host.listeners.get('agent/created')({ agent, source: 'fresh' })
  await new Promise(resolve => setTimeout(resolve, 0))

  assert.equal(agent.injected.length, 2)
  assert.ok(agent.injected.some(message => message.content[0].text.includes('板一')))
  assert.ok(agent.injected.some(message => message.content[0].text.includes('板二')))
})

test('host RPC reports business errors in the result envelope', async (t) => {
  const host = setupHost(t)
  const board = (await callRpc(host.routes, 'create', { title: '错误板' })).value.board

  const blank = await callRpc(host.routes, 'create', { title: '   ' })
  assert.equal(blank.ok, false)
  assert.equal(blank.error.code, 'invalid-title')

  const missing = await callRpc(host.routes, 'read', { boardId: 'board-00000000' })
  assert.equal(missing.ok, false)
  assert.equal(missing.error.code, 'board-not-found')

  const badId = await callRpc(host.routes, 'bind', { boardId: 'bad', sessionIds: ['session-a'] })
  assert.equal(badId.ok, false)
  assert.equal(badId.error.code, 'invalid-board-id')

  const badSession = await callRpc(host.routes, 'bind', { boardId: board.id, sessionIds: ['has space'] })
  assert.equal(badSession.ok, false)
  assert.equal(badSession.error.code, 'invalid-session-id')

  const spec = host.routes.get('/api/dsh-bulletin-board/list')
  const wrongMethod = await spec.fetch(new Request('http://localhost/api', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', rpcId: 'rpc-2', method: 'dsh-bulletin-board/nope', payload: {} }),
  }))
  const wrongBody = await wrongMethod.json()
  assert.equal(wrongBody.result.ok, false)
  assert.equal(wrongBody.result.error.code, 'gateway/bad-request')

  const wrongType = await spec.fetch(new Request('http://localhost/api', {
    method: 'POST',
    headers: { 'content-type': 'text/plain' },
    body: 'hello',
  }))
  assert.equal(wrongType.status, 415)
})

test('a notice failure does not prevent the bind from being saved', async (t) => {
  const host = setupHost(t)
  const broken = {
    id: 'session-broken',
    inject() {
      throw new Error('inbox unavailable')
    },
  }
  host.agents.set('session-broken', broken)
  const created = await callRpc(host.routes, 'create', { title: '容错板', sessionIds: ['session-broken'] })
  assert.equal(created.ok, true)
  assert.equal(created.value.board.members[0].announced, false)
  assert.ok(host.warnings.some(line => line.includes('failed to deliver notice')))
})
