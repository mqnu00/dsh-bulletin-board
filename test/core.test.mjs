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
  buildReminder,
  buildReminderMessage,
  MAX_MESSAGE_CHARS,
  formatPostBody,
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

test('duplicate board titles are rejected case-insensitively; removing frees the title', (t) => {
  const { store } = tempStore(t)
  const first = store.create({ title: 'Frontend' }).board
  assert.throws(() => store.create({ title: ' frontend ' }), expectCode('title-taken'))
  store.remove(first.id)
  const second = store.create({ title: 'Frontend' }).board
  assert.equal(second.title, 'Frontend')
})

test('appendMessage writes the host-supplied author, timestamp and body', (t) => {
  const { store } = tempStore(t)
  const { board } = store.create({ title: '板' })
  const result = store.appendMessage(board.id, 'session-a', '第一行\n第二行', '2026-12-30T02:00:00.000Z')
  assert.equal(result.timestamp, '2026-12-30T02:00:00.000Z')
  assert.equal(
    readFileSync(board.path, 'utf8'),
    '# 板\n\n## session-a @ 2026-12-30T02:00:00.000Z\n第一行\n第二行\n',
  )

  store.appendMessage(board.id, 'session-b', '  reply  ')
  const content = readFileSync(board.path, 'utf8')
  assert.match(content, /\n\n## session-b @ \d{4}-\d{2}-\d{2}T[^ ]+Z\nreply\n$/)
  assert.deepEqual(store.boardLines(board.id).slice(0, 5), [
    '# 板', '', '## session-a @ 2026-12-30T02:00:00.000Z', '第一行', '第二行',
  ])

  assert.throws(() => store.appendMessage(board.id, 'session-a', '   '), expectCode('empty-message'))
  assert.throws(() => store.appendMessage(board.id, 'session-a', 'x'.repeat(MAX_MESSAGE_CHARS + 1)), expectCode('message-too-long'))
  assert.throws(() => store.appendMessage(board.id, '', 'hi'), expectCode('invalid-session-id'))
})

test('boardLines recreates a missing board file with its title header', (t) => {
  const { store } = tempStore(t)
  const { board } = store.create({ title: '自愈' })
  unlinkSync(board.path)
  assert.deepEqual(store.boardLines(board.id), ['# 自愈'])
  assert.equal(existsSync(board.path), true)
})

test('post reminder bookkeeping coalesces per member, persists and clears on delivery', (t) => {
  const { home, store } = tempStore(t)
  const { board } = store.create({ title: '提醒板', sessionIds: ['session-a', 'session-b'] })

  assert.equal(store.notePostDelivery(board.id, { queued: ['session-b'] }), true)
  store.notePostDelivery(board.id, { queued: ['session-b'] })
  store.notePostDelivery(board.id, { queued: ['session-b'] })
  assert.deepEqual(store.pendingNoticesFor('session-a'), [])
  assert.deepEqual(store.pendingNoticesFor('session-b').map(entry => entry.count), [3])
  assert.equal(store.pendingNoticesFor('session-b')[0].board.id, board.id)
  assert.equal(new BoardStore(home).pendingNoticesFor('session-b')[0].count, 3)

  assert.equal(store.clearPending(board.id, 'session-b'), true)
  assert.equal(store.clearPending(board.id, 'session-b'), false)
  assert.deepEqual(store.pendingNoticesFor('session-b'), [])

  store.notePostDelivery(board.id, { queued: ['session-b'] })
  assert.equal(store.notePostDelivery(board.id, { delivered: ['session-b', 'session-unknown'] }), true)
  assert.deepEqual(store.pendingNoticesFor('session-b'), [])
  assert.equal(store.notePostDelivery(board.id, { delivered: ['session-unknown'] }), false)
  assert.equal(store.notePostDelivery('board-00000000', { queued: ['session-b'] }), false)
})

test('resolveDshHome honours DSH_HOME and otherwise falls back to ~/.dsh', () => {
  assert.equal(resolveDshHome({ DSH_HOME: ' /tmp/dsh-home ' }), '/tmp/dsh-home')
  assert.ok(resolveDshHome({}).endsWith('/.dsh'))
})

// ── notice / message ─────────────────────────────────────────────────────────

test('the join notice opens with the board name and carries the tool hints, without the file path', (t) => {
  const { store } = tempStore(t)
  const { board } = store.create({ title: '前端讨论', sessionIds: ['session-a'] })
  const notice = buildNotice(board)

  assert.ok(notice.startsWith('你已加入公告栏「前端讨论」\n'))
  assert.ok(notice.includes('bulletin_board_read'))
  assert.ok(notice.includes('bulletin_board_post'))
  assert.ok(notice.includes('status'))
  assert.ok(notice.includes('files'))
  assert.ok(notice.includes('tests'))
  assert.ok(notice.includes('questions'))
  assert.ok(notice.includes('状态 / 改动文件 / 测试 / 待决问题'))
  assert.ok(notice.includes('会话 ID 和时间戳由系统自动写入'))
  assert.ok(notice.includes('不用回复'))
  assert.ok(notice.includes('不用立刻读公告栏'))
  assert.ok(notice.includes('board 参数'))
  assert.ok(notice.includes('不必每条都回'))
  assert.ok(notice.includes('其他成员会收到新消息提醒'))
  assert.ok(!notice.includes(board.path))
  assert.ok(!notice.includes('$DSH_SESSION_ID'))
  assert.ok(!notice.includes('## '))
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
  assert.ok(message.content[0].text.startsWith('你已加入公告栏「前端讨论」\n'))
  assert.equal(message.source.kind, 'dsh-bulletin-board')
  assert.equal(message.source.form, 'notice')
  assert.ok(message.source.summary.length <= 120)
  assert.equal(message.source.summary, '你已加入公告栏「前端讨论」')
})

test('the reminder names the board and the sender (or pending count), and asks for a read', (t) => {
  const { store } = tempStore(t)
  const { board } = store.create({ title: '前端讨论' })

  const live = buildReminder(board, { senderSessionId: 'session-a' })
  assert.ok(live.includes('公告栏「前端讨论」有新消息'))
  assert.ok(live.includes('来自会话 session-a'))
  assert.ok(live.includes('bulletin_board_read'))
  assert.ok(live.includes('board 填「前端讨论」'))
  assert.ok(live.includes('不必每条都回'))
  assert.ok(!live.includes(board.path))

  const queued = buildReminder(board, { count: 3 })
  assert.ok(queued.includes('公告栏「前端讨论」有新消息（3 条）'))

  const message = buildReminderMessage(board, { senderSessionId: 'session-a' })
  assert.equal(message.role, 'user')
  assert.equal(message.content[0].text, live)
  assert.equal(message.source.kind, 'dsh-bulletin-board')
  assert.equal(message.source.form, 'notice')
  assert.equal(message.source.summary, '公告栏「前端讨论」有新消息')
})

// ── Host integration with a fake context ─────────────────────────────────────

function makeAgent(id, status = 'idle') {
  return {
    id,
    status,
    injected: [],
    followedUp: [],
    inject(message) {
      this.injected.push(message)
    },
    followup(message) {
      this.followedUp.push(message)
    },
  }
}

/** Mount index.js against a minimal fake ctx and return its live registrations. */
function setupHost(t, config = {}) {
  const home = mkdtempSync(join(tmpdir(), 'dsh-bulletin-board-host-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const agents = new Map()
  const listeners = new Map()
  const routes = new Map()
  const tools = new Map()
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
    tools: {
      register(definition) {
        tools.set(definition.name, definition)
        return () => { tools.delete(definition.name) }
      },
    },
    get(service) {
      return service === 'connection' ? connection : undefined
    },
    connection,
  }
  apply(ctx, { homeDir: home, ...config })
  return { home, agents, listeners, routes, tools, warnings }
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
  assert.ok(agent.injected[0].content[0].text.startsWith('你已加入公告栏「团队公告」\n'))
  assert.ok(agent.injected[0].content[0].text.includes('bulletin_board_read'))
  assert.ok(!agent.injected[0].content[0].text.includes(board.path))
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

test('bind with wakeNotices starts a new session with the join notice via followup', async (t) => {
  const host = setupHost(t)
  const agent = makeAgent('session-new')
  host.agents.set('session-new', agent)
  const created = await callRpc(host.routes, 'create', { title: '启动板' })
  assert.equal(created.ok, true)
  const board = created.value.board

  const bound = await callRpc(host.routes, 'bind', {
    boardId: board.id,
    sessionIds: ['session-new'],
    wakeNotices: true,
  })
  assert.equal(bound.ok, true)
  assert.equal(bound.value.board.members[0].announced, true)
  assert.equal(agent.injected.length, 0)
  assert.equal(agent.followedUp.length, 1)
  const notice = agent.followedUp[0]
  assert.equal(notice.role, 'user')
  assert.equal(notice.source.kind, 'dsh-bulletin-board')
  assert.ok(notice.content[0].text.startsWith('你已加入公告栏「启动板」\n'))
  assert.ok(notice.content[0].text.includes('不用回复'))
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
  assert.ok(agent.injected[0].content[0].text.startsWith('你已加入公告栏「离线板」\n'))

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

// ── model-facing tools ───────────────────────────────────────────────────────

function toolOf(host, name) {
  const definition = host.tools.get(name)
  assert.ok(definition, `${name} should be registered`)
  return definition
}

test('host registers the read and post tools with the expected schemas', (t) => {
  const host = setupHost(t)
  assert.deepEqual([...host.tools.keys()].sort(), ['bulletin_board_post', 'bulletin_board_read'])

  const read = toolOf(host, 'bulletin_board_read')
  assert.equal(read.parameters.type, 'object')
  assert.deepEqual(Object.keys(read.parameters.properties).sort(), ['board', 'limit', 'offset'])
  assert.equal(read.parameters.additionalProperties, false)
  assert.deepEqual(read.output.schema.required, ['board', 'offset', 'lines', 'totalLines'])
  assert.equal(typeof read.output.render, 'function')

  const post = toolOf(host, 'bulletin_board_post')
  assert.deepEqual(post.parameters.required, ['status'])
  assert.deepEqual(Object.keys(post.parameters.properties).sort(), ['board', 'files', 'questions', 'status', 'tests'])
  assert.equal(post.parameters.additionalProperties, false)
  assert.equal(post.parameters.properties.status.type, 'string')
  assert.equal(post.parameters.properties.tests.type, 'string')
  assert.deepEqual(post.parameters.properties.files, {
    type: 'array',
    items: { type: 'string' },
    description: post.parameters.properties.files.description,
  })
  assert.deepEqual(post.parameters.properties.questions.items, { type: 'string' })
  assert.deepEqual(post.output.schema.required, ['board', 'timestamp'])
})

test('formatPostBody always writes the four sections, using 无 for empty ones', () => {
  assert.equal(
    formatPostBody({
      status: '完成移动端网格修复；采用方案 B；提交拆为 a1b2c3 与 d4e5f6。',
      files: ['frontend/src/FileGrid.vue', 'frontend/src/FileGrid.test.ts'],
      tests: 'FileGrid 17 例通过；eslint 通过',
      questions: ['工具栏主题适配是否并入 v3.0.6？'],
    }),
    [
      '### 状态',
      '完成移动端网格修复；采用方案 B；提交拆为 a1b2c3 与 d4e5f6。',
      '',
      '### 改动文件',
      '- frontend/src/FileGrid.vue',
      '- frontend/src/FileGrid.test.ts',
      '',
      '### 测试',
      'FileGrid 17 例通过；eslint 通过',
      '',
      '### 待决问题',
      '- 工具栏主题适配是否并入 v3.0.6？',
    ].join('\n'),
  )

  assert.equal(
    formatPostBody({ status: '仅状态' }),
    '### 状态\n仅状态\n\n### 改动文件\n无\n\n### 测试\n无\n\n### 待决问题\n无',
  )

  const withMultiline = formatPostBody({ status: 'x', files: ['a.ts\n补充说明'] })
  assert.ok(withMultiline.includes('- a.ts\n  补充说明'))
  const cleaned = formatPostBody({ status: '  状态  ', files: ['', '  a.ts  '], tests: '  ', questions: ['', '问？'] })
  assert.ok(cleaned.startsWith('### 状态\n状态\n'))
  assert.ok(cleaned.includes('### 改动文件\n- a.ts\n'))
  assert.ok(cleaned.includes('### 测试\n无\n'))
  assert.ok(cleaned.includes('### 待决问题\n- 问？'))
})

test('bulletin_board_post fills session id and timestamp; read paginates with line numbers', async (t) => {
  const host = setupHost(t)
  const agent = makeAgent('session-a')
  host.agents.set('session-a', agent)
  const board = (await callRpc(host.routes, 'create', { title: '前端讨论' })).value.board
  await callRpc(host.routes, 'bind', { boardId: board.id, sessionIds: ['session-a'] })

  const post = toolOf(host, 'bulletin_board_post')
  const read = toolOf(host, 'bulletin_board_read')

  const sent = post.execute({ status: '大家好，第一条消息' }, { agent })
  assert.equal(sent.board, '前端讨论')
  assert.match(sent.timestamp, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  assert.equal(
    post.output.render({ status: '大家好，第一条消息' }, sent)[0].text,
    `已发送到公告栏「前端讨论」（${sent.timestamp}）。`,
  )
  assert.ok(readFileSync(board.path, 'utf8').includes([
    '',
    `## session-a @ ${sent.timestamp}`,
    '### 状态',
    '大家好，第一条消息',
    '',
    '### 改动文件',
    '无',
    '',
    '### 测试',
    '无',
    '',
    '### 待决问题',
    '无',
  ].join('\n') + '\n'))

  // Extra author/time fields from the caller are ignored: the host supplies both.
  const second = post.execute(
    {
      status: '第二条',
      files: ['a.ts'],
      tests: 'npm test 通过',
      questions: ['要不要发版？'],
      session_id: 'session-evil',
      timestamp: '1999-01-01T00:00:00.000Z',
    },
    { agent },
  )
  assert.match(second.timestamp, /^20\d\d-/)
  const raw = readFileSync(board.path, 'utf8')
  assert.ok(raw.includes('### 改动文件\n- a.ts\n'))
  assert.ok(raw.includes('### 测试\nnpm test 通过\n'))
  assert.ok(raw.includes('### 待决问题\n- 要不要发版？\n'))
  assert.ok(!raw.includes('session-evil'))
  assert.ok(!raw.includes('1999-01-01'))

  const all = read.execute({}, { agent })
  assert.equal(all.board, '前端讨论')
  assert.equal(all.offset, 1)
  assert.equal(all.totalLines, 27)
  assert.deepEqual(all.lines.slice(0, 3).map(line => line.number), [1, 2, 3])
  assert.deepEqual(all.lines.slice(0, 3).map(line => line.text), [
    '# 前端讨论', '', `## session-a @ ${sent.timestamp}`,
  ])
  const text = read.output.render({}, all)[0].text
  assert.ok(text.includes('<board>前端讨论</board>'))
  assert.ok(text.includes('1: # 前端讨论'))
  assert.ok(text.includes(`3: ## session-a @ ${sent.timestamp}`))
  assert.ok(text.includes('4: ### 状态'))
  assert.ok(text.includes('End of board - total 27 lines'))

  const page = read.execute({ offset: 2, limit: 2 }, { agent })
  assert.deepEqual(page.lines.map(line => line.number), [2, 3])
  const footer = read.output.render({ offset: 2, limit: 2 }, page)[0].text
  assert.ok(footer.includes('Showing lines 2-3 of 27'))
  assert.ok(footer.includes('offset=4'))

  const tail = read.execute({ offset: 26 }, { agent })
  assert.deepEqual(tail.lines.map(line => line.number), [26, 27])
  assert.deepEqual(tail.lines.map(line => line.text), ['### 待决问题', '- 要不要发版？'])
  assert.ok(read.output.render({}, tail)[0].text.includes('End of board - total 27 lines'))

  assert.throws(() => read.execute({ offset: 28 }, { agent }), /超出公告栏行数/)
  assert.throws(() => read.execute({ offset: 0 }, { agent }), /offset/)
  assert.throws(() => read.execute({ limit: 1.5 }, { agent }), /limit/)
  assert.throws(() => post.execute({}, { agent }), /status 必须是字符串/)
  assert.throws(() => post.execute({ status: '   ' }, { agent }), /status 不能为空/)
  assert.throws(() => post.execute({ status: 'x', files: 'a.ts' }, { agent }), /files 必须是字符串数组/)
  assert.throws(() => post.execute({ status: 'x', files: ['a.ts', 2] }, { agent }), /files 的每一项必须是字符串/)
  assert.throws(() => post.execute({ status: 'x', tests: 2 }, { agent }), /tests 必须是字符串/)
  assert.throws(() => post.execute({ status: 'x', questions: 'q' }, { agent }), /questions 必须是字符串数组/)
  assert.throws(() => post.execute({ status: 'x'.repeat(MAX_MESSAGE_CHARS) }, { agent }), /太长/)
})

test('tools require board when a session joined several and reject non-members', async (t) => {
  const host = setupHost(t)
  const agent = makeAgent('session-multi')
  host.agents.set('session-multi', agent)
  const boardA = (await callRpc(host.routes, 'create', { title: '甲板', sessionIds: ['session-multi'] })).value.board
  const boardB = (await callRpc(host.routes, 'create', { title: '乙板', sessionIds: ['session-multi'] })).value.board

  const post = toolOf(host, 'bulletin_board_post')
  const read = toolOf(host, 'bulletin_board_read')

  assert.throws(() => post.execute({ status: 'hi' }, { agent }), /请用 board 参数指定/)
  assert.throws(() => read.execute({}, { agent }), /你加入了多个公告栏/)
  assert.throws(() => read.execute({ board: '不存在' }, { agent }), /没有加入名为/)

  const sent = post.execute({ board: '乙板', status: 'hello 乙' }, { agent })
  assert.equal(sent.board, '乙板')
  assert.match(readFileSync(boardB.path, 'utf8'), /## session-multi @ [^\n]+\n### 状态\nhello 乙\n/)
  assert.ok(!readFileSync(boardA.path, 'utf8').includes('hello 乙'))
  assert.equal(read.execute({ board: '甲板' }, { agent }).board, '甲板')
  assert.equal(read.execute({ board: boardA.id }, { agent }).board, '甲板')

  const outsider = { id: 'session-outsider' }
  assert.throws(() => read.execute({}, { agent: outsider }), /还没有加入任何公告栏/)
  assert.throws(() => post.execute({ status: 'hi' }, { agent: outsider }), /还没有加入任何公告栏/)
  assert.throws(() => post.execute({ status: 'hi' }, {}), /无法确定当前会话 ID/)
})

test('host RPC rejects a duplicate board title', async (t) => {
  const host = setupHost(t)
  assert.equal((await callRpc(host.routes, 'create', { title: '同名板' })).ok, true)
  const duplicate = await callRpc(host.routes, 'create', { title: ' 同名板 ' })
  assert.equal(duplicate.ok, false)
  assert.equal(duplicate.error.code, 'title-taken')
})

// ── new-message reminders ────────────────────────────────────────────────────

test('posting wakes other live members with a reminder (followup) and never the sender', async (t) => {
  const host = setupHost(t)
  const a = makeAgent('session-a')
  const b = makeAgent('session-b')
  const c = makeAgent('session-c')
  host.agents.set('session-a', a)
  host.agents.set('session-b', b)
  host.agents.set('session-c', c)

  const created = await callRpc(host.routes, 'create', { title: '提醒测试', sessionIds: ['session-a', 'session-b', 'session-c'] })
  assert.equal(created.ok, true)
  // Join notices went through inject at bind time.
  assert.equal(a.injected.length, 1)
  assert.equal(b.injected.length, 1)
  assert.equal(c.injected.length, 1)

  const post = toolOf(host, 'bulletin_board_post')
  const sent = post.execute({ status: '大家好' }, { agent: a })

  assert.equal(a.injected.length, 1)
  assert.equal(a.followedUp.length, 0)
  assert.equal(b.injected.length, 1)
  assert.equal(b.followedUp.length, 1)
  assert.equal(c.injected.length, 1)
  assert.equal(c.followedUp.length, 1)

  const reminder = b.followedUp[0]
  assert.equal(reminder.role, 'user')
  assert.equal(reminder.source.kind, 'dsh-bulletin-board')
  assert.equal(reminder.source.form, 'notice')
  assert.ok(reminder.content[0].text.includes('公告栏「提醒测试」有新消息'))
  assert.ok(reminder.content[0].text.includes('来自会话 session-a'))
  assert.ok(reminder.content[0].text.includes('bulletin_board_read'))

  const read = toolOf(host, 'bulletin_board_read')
  const got = read.execute({}, { agent: b })
  assert.ok(got.lines.some(line => line.text === `## session-a @ ${sent.timestamp}`))
})

test('offline members get one coalesced reminder (wake) when they next start', async (t) => {
  const host = setupHost(t)
  const a = makeAgent('session-a')
  host.agents.set('session-a', a)
  await callRpc(host.routes, 'create', { title: '离线提醒', sessionIds: ['session-a', 'session-b'] })

  // First activation delivers the join notice; then the session goes offline again.
  const b1 = makeAgent('session-b')
  host.agents.set('session-b', b1)
  host.listeners.get('agent/created')({ agent: b1, source: 'fresh' })
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(b1.injected.length, 1)
  assert.ok(b1.injected[0].content[0].text.startsWith('你已加入公告栏「离线提醒」'))
  assert.equal(b1.followedUp.length, 0)
  host.agents.delete('session-b')

  const post = toolOf(host, 'bulletin_board_post')
  post.execute({ status: '第一条' }, { agent: a })
  post.execute({ status: '第二条' }, { agent: a })
  assert.equal(a.followedUp.length, 0)

  const listed = await callRpc(host.routes, 'list', {})
  const member = listed.value.boards[0].members.find(entry => entry.sessionId === 'session-b')
  assert.equal(member.pending, 2)

  const b2 = makeAgent('session-b')
  host.agents.set('session-b', b2)
  host.listeners.get('agent/created')({ agent: b2, source: 'resume' })
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(b2.injected.length, 0)
  assert.equal(b2.followedUp.length, 1)
  assert.ok(b2.followedUp[0].content[0].text.includes('公告栏「离线提醒」有新消息（2 条）'))
  const cleared = await callRpc(host.routes, 'list', {})
  const after = cleared.value.boards[0].members.find(entry => entry.sessionId === 'session-b')
  assert.equal(after.pending, undefined)

  // A later resume does not repeat the reminder.
  host.listeners.get('agent/created')({ agent: b2, source: 'resume' })
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(b2.followedUp.length, 1)
})

test('wakeOnPost: false only injects reminders into live inboxes', async (t) => {
  const host = setupHost(t, { wakeOnPost: false })
  const a = makeAgent('session-a')
  const b = makeAgent('session-b')
  host.agents.set('session-a', a)
  host.agents.set('session-b', b)
  await callRpc(host.routes, 'create', { title: '静默提醒', sessionIds: ['session-a', 'session-b'] })

  const post = toolOf(host, 'bulletin_board_post')
  post.execute({ status: 'hello' }, { agent: a })

  assert.equal(a.followedUp.length, 0)
  assert.equal(b.followedUp.length, 0)
  assert.equal(b.injected.length, 2)
  assert.ok(b.injected[1].content[0].text.includes('公告栏「静默提醒」有新消息'))
})

test('members that have not received their join notice are not queued for post reminders', async (t) => {
  const host = setupHost(t)
  const a = makeAgent('session-a')
  host.agents.set('session-a', a)
  await callRpc(host.routes, 'create', { title: '未加入', sessionIds: ['session-a', 'session-fresh'] })

  const post = toolOf(host, 'bulletin_board_post')
  post.execute({ status: 'hi' }, { agent: a })

  const listed = await callRpc(host.routes, 'list', {})
  const fresh = listed.value.boards[0].members.find(entry => entry.sessionId === 'session-fresh')
  assert.equal(fresh.announced, false)
  assert.equal(fresh.pending, undefined)

  const freshAgent = makeAgent('session-fresh')
  host.agents.set('session-fresh', freshAgent)
  host.listeners.get('agent/created')({ agent: freshAgent, source: 'fresh' })
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(freshAgent.injected.length, 1)
  assert.ok(freshAgent.injected[0].content[0].text.startsWith('你已加入公告栏「未加入」'))
  assert.equal(freshAgent.followedUp.length, 0)
})
