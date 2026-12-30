/**
 * dsh-bulletin-board — core.
 *
 * A bulletin board is one plain Markdown file. The plugin keeps only a small
 * state file: which boards exist, each board's title, and which session ids
 * are bound to it (plus whether the one-time notice was delivered). There is
 * deliberately no message store, no watcher and no cursor: sessions read and
 * append to the file through the plugin's two tools (`bulletin_board_read` /
 * `bulletin_board_post`), and the tools take care of the author id and
 * timestamp.
 *
 * This module has no Harness imports so it can be exercised with plain Node.
 *
 * @module dsh-bulletin-board/core
 */

import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** Producer-owned message source kind stamped on every injected notice. */
export const SOURCE_KIND = 'dsh-bulletin-board'

export const STATE_VERSION = 1
export const MAX_TITLE_CHARS = 60
export const MAX_MEMBERS_PER_BOARD = 64
/** Tail size shown by the settings page's content viewer. */
export const MAX_READ_CHARS = 120_000
/** One post's maximum body length. */
export const MAX_MESSAGE_CHARS = 8_000
export const DEFAULT_READ_LINES = 100
export const MAX_READ_LINES = 400
/** Character budget for one `bulletin_board_read` page. */
export const TOOL_READ_MAX_CHARS = 60_000

const BOARD_ID_PATTERN = /^board-[0-9a-f]{8}$/

/** A user-facing failure with a stable machine-readable code. */
export class BoardError extends Error {
  /**
   * @param {string} code - stable error code (mapped to localized copy in the client).
   * @param {string} message - fallback message.
   */
  constructor(code, message) {
    super(message)
    this.name = 'BoardError'
    this.code = code
  }
}

/**
 * Where this deployment keeps its DSH data.
 * @param {NodeJS.ProcessEnv} [env] - environment to read.
 * @returns {string} absolute home directory.
 */
export function resolveDshHome(env = process.env) {
  const fromEnv = typeof env.DSH_HOME === 'string' ? env.DSH_HOME.trim() : ''
  return fromEnv !== '' ? fromEnv : join(homedir(), '.dsh')
}

/** @param {unknown} raw - user input. @returns {string} cleaned title. */
function normalizeTitle(raw) {
  if (typeof raw !== 'string') throw new BoardError('invalid-title', 'title must be a string')
  const title = raw.replace(/\s+/gu, ' ').trim()
  if (title === '') throw new BoardError('invalid-title', 'title must not be empty')
  if (title.length > MAX_TITLE_CHARS) {
    throw new BoardError('title-too-long', `title must be at most ${MAX_TITLE_CHARS} characters`)
  }
  return title
}

/** @param {unknown} value - caller-supplied session ids. @returns {string[]} cleaned unique ids. */
export function normalizeSessionIds(value) {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new BoardError('invalid-session-ids', 'sessionIds must be an array')
  /** @type {string[]} */
  const ids = []
  for (const raw of value) {
    if (typeof raw !== 'string') throw new BoardError('invalid-session-id', 'session id must be a string')
    const id = raw.trim()
    if (id === '' || id.length > 200 || /[\s\u0000-\u001f]/u.test(id)) {
      throw new BoardError('invalid-session-id', `invalid session id: ${JSON.stringify(raw)}`)
    }
    if (!ids.includes(id)) ids.push(id)
  }
  return ids
}

/** @param {unknown} value - session id to validate. @returns {string} cleaned id. */
function requireSessionId(value) {
  if (typeof value !== 'string') throw new BoardError('invalid-session-id', 'session id must be a string')
  const id = value.trim()
  if (id === '' || id.length > 200 || /[\s\u0000-\u001f]/u.test(id)) {
    throw new BoardError('invalid-session-id', `invalid session id: ${JSON.stringify(value)}`)
  }
  return id
}

/** @param {unknown} raw - parsed state. @returns {{version: number, boards: any[]}} validated state. */
function normalizeState(raw) {
  if (raw === null || typeof raw !== 'object' || !Array.isArray(/** @type {any} */ (raw).boards)) {
    throw new BoardError('state-corrupt', 'state.json is malformed')
  }
  /** @type {any[]} */
  const boards = []
  for (const entry of /** @type {any} */ (raw).boards) {
    if (entry === null || typeof entry !== 'object') continue
    if (typeof entry.id !== 'string' || !BOARD_ID_PATTERN.test(entry.id)) continue
    if (typeof entry.title !== 'string') continue
    /** @type {any[]} */
    const members = []
    if (Array.isArray(entry.members)) {
      for (const member of entry.members) {
        if (member === null || typeof member !== 'object') continue
        if (typeof member.sessionId !== 'string' || member.sessionId === '') continue
        if (members.some(existing => existing.sessionId === member.sessionId)) continue
        members.push({
          sessionId: member.sessionId,
          announced: member.announced === true,
          boundAt: typeof member.boundAt === 'string' ? member.boundAt : '',
          ...(typeof member.announcedAt === 'string' ? { announcedAt: member.announcedAt } : {}),
          ...(Number.isInteger(member.pending) && member.pending > 0
            ? { pending: Math.min(member.pending, 9999) }
            : {}),
        })
      }
    }
    boards.push({
      id: entry.id,
      title: entry.title,
      createdAt: typeof entry.createdAt === 'string' ? entry.createdAt : '',
      members,
    })
  }
  return { version: STATE_VERSION, boards }
}

/**
 * The on-disk store: `$DSH_HOME/bulletin-board/state.json` plus one Markdown
 * file per board under `$DSH_HOME/bulletin-board/boards/`.
 *
 * Every mutation reads, edits and rewrites the tiny state file synchronously,
 * so concurrent RPC handlers in one Host process cannot interleave a
 * read-modify-write. Board files are never read or written here after
 * creation — they belong to the sessions (and the user).
 */
export class BoardStore {
  /** @param {string} homeDir - DSH home directory. */
  constructor(homeDir) {
    this.homeDir = homeDir
    this.rootDir = join(homeDir, 'bulletin-board')
    this.boardsDir = join(this.rootDir, 'boards')
    this.statePath = join(this.rootDir, 'state.json')
  }

  /** Create the state and boards directories. */
  ensureDirs() {
    mkdirSync(this.boardsDir, { recursive: true })
  }

  /** @param {string} id - validated board id. @returns {string} absolute board file path. */
  boardPath(id) {
    return join(this.boardsDir, `${id}.md`)
  }

  /** @returns {{version: number, boards: any[]}} current state (never shared). */
  readState() {
    if (!existsSync(this.statePath)) return { version: STATE_VERSION, boards: [] }
    const raw = readFileSync(this.statePath, 'utf8')
    if (raw.trim() === '') return { version: STATE_VERSION, boards: [] }
    let parsed
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new BoardError('state-corrupt', `state.json is not valid JSON: ${this.statePath}`)
    }
    return normalizeState(parsed)
  }

  /** @param {{version: number, boards: any[]}} state - state to persist atomically. */
  writeState(state) {
    this.ensureDirs()
    const temp = `${this.statePath}.${process.pid}.${Date.now()}.tmp`
    writeFileSync(temp, `${JSON.stringify({ version: STATE_VERSION, boards: state.boards }, null, 2)}\n`, 'utf8')
    renameSync(temp, this.statePath)
  }

  /** @param {any} board - internal board record. @returns {any} public board view. */
  toPublic(board) {
    return {
      id: board.id,
      title: board.title,
      createdAt: board.createdAt,
      path: this.boardPath(board.id),
      members: board.members.map((/** @type {any} */ member) => ({ ...member })),
    }
  }

  /** @param {string} id - board id. @returns {any} public board. */
  get(id) {
    if (typeof id !== 'string' || !BOARD_ID_PATTERN.test(id)) {
      throw new BoardError('invalid-board-id', 'invalid board id')
    }
    const board = this.readState().boards.find(entry => entry.id === id)
    if (board === undefined) throw new BoardError('board-not-found', `board not found: ${id}`)
    return this.toPublic(board)
  }

  /** @returns {any[]} every board, newest last (creation order). */
  list() {
    return this.readState().boards.map(board => this.toPublic(board))
  }

  /**
   * Create a bulletin board: generate its id, write its file and record it.
   * @param {{title: string, sessionIds?: string[]}} input - board title and optional initial members.
   * @returns {{board: any, added: string[]}} the public board and the newly bound session ids.
   */
  create(input) {
    const title = normalizeTitle(input?.title)
    const sessionIds = normalizeSessionIds(input?.sessionIds)
    if (sessionIds.length > MAX_MEMBERS_PER_BOARD) {
      throw new BoardError('too-many-members', `a board holds at most ${MAX_MEMBERS_PER_BOARD} sessions`)
    }
    const state = this.readState()
    if (state.boards.some(entry => entry.title.toLowerCase() === title.toLowerCase())) {
      throw new BoardError('title-taken', `a board titled "${title}" already exists`)
    }
    let id = ''
    do {
      id = `board-${randomUUID().slice(0, 8)}`
    } while (state.boards.some(entry => entry.id === id))

    const now = new Date().toISOString()
    const board = {
      id,
      title,
      createdAt: now,
      members: sessionIds.map(sessionId => ({ sessionId, announced: false, boundAt: now })),
    }
    const path = this.boardPath(id)
    this.ensureDirs()
    writeFileSync(path, `# ${title}\n`, { encoding: 'utf8', flag: 'wx' })
    state.boards.push(board)
    try {
      this.writeState(state)
    } catch (error) {
      try {
        rmSync(path, { force: true })
      } catch {
        // Best-effort rollback of the just-created file.
      }
      throw error
    }
    return { board: this.toPublic(board), added: sessionIds }
  }

  /**
   * Bind sessions to a board. Already-bound sessions are skipped.
   * @param {string} id - board id.
   * @param {unknown} rawSessionIds - session ids to bind.
   * @returns {{board: any, added: string[]}} the public board and the newly bound session ids.
   */
  bind(id, rawSessionIds) {
    const board = this.get(id)
    const sessionIds = normalizeSessionIds(rawSessionIds)
    const state = this.readState()
    const record = state.boards.find(entry => entry.id === board.id)
    if (record === undefined) throw new BoardError('board-not-found', `board not found: ${id}`)
    const now = new Date().toISOString()
    /** @type {string[]} */
    const added = []
    for (const sessionId of sessionIds) {
      if (record.members.some((/** @type {any} */ member) => member.sessionId === sessionId)) continue
      if (record.members.length >= MAX_MEMBERS_PER_BOARD) {
        throw new BoardError('too-many-members', `a board holds at most ${MAX_MEMBERS_PER_BOARD} sessions`)
      }
      record.members.push({ sessionId, announced: false, boundAt: now })
      added.push(sessionId)
    }
    if (added.length > 0) this.writeState(state)
    return { board: this.toPublic(record), added }
  }

  /**
   * Remove one session from a board. Removing an absent member is a no-op.
   * @param {string} id - board id.
   * @param {unknown} rawSessionId - session id to remove.
   * @returns {any} public board.
   */
  unbind(id, rawSessionId) {
    const sessionId = requireSessionId(rawSessionId)
    const board = this.get(id)
    const state = this.readState()
    const record = state.boards.find(entry => entry.id === board.id)
    if (record === undefined) throw new BoardError('board-not-found', `board not found: ${id}`)
    const before = record.members.length
    record.members = record.members.filter((/** @type {any} */ member) => member.sessionId !== sessionId)
    if (record.members.length !== before) this.writeState(state)
    return this.toPublic(record)
  }

  /**
   * Delete a board: drop its state entry and delete its file.
   * @param {string} id - board id.
   * @returns {any} the removed board's public view.
   */
  remove(id) {
    const board = this.get(id)
    const state = this.readState()
    const index = state.boards.findIndex(entry => entry.id === board.id)
    if (index === -1) throw new BoardError('board-not-found', `board not found: ${id}`)
    state.boards.splice(index, 1)
    this.writeState(state)
    try {
      rmSync(this.boardPath(board.id), { force: true })
    } catch {
      // The state entry is gone; a lingering file is harmless.
    }
    return board
  }

  /**
   * Read a board file for the settings page. Only the tail is returned when
   * the file is larger than `limit` characters.
   * @param {string} id - board id.
   * @param {{limit?: number}} [options] - tail size limit.
   * @returns {any} board view plus { exists, content, size, truncated }.
   */
  read(id, options = {}) {
    const board = this.get(id)
    const limit = Number.isFinite(options.limit) && /** @type {number} */ (options.limit) > 0
      ? Math.min(/** @type {number} */ (options.limit), 1_000_000)
      : MAX_READ_CHARS
    const path = this.boardPath(board.id)
    if (!existsSync(path)) {
      return { ...board, exists: false, content: '', size: 0, truncated: false }
    }
    const size = statSync(path).size
    let content = readFileSync(path, 'utf8')
    const truncated = content.length > limit
    if (truncated) content = content.slice(content.length - limit)
    return { ...board, exists: true, content, size, truncated }
  }

  /**
   * Make sure the board's Markdown file exists; a missing file is recreated
   * with its `# title` header so a hand-deleted file never bricks the tools.
   * @param {string} id - board id.
   * @returns {{board: any, path: string}} board view and absolute file path.
   */
  ensureBoardFile(id) {
    const board = this.get(id)
    const path = this.boardPath(board.id)
    if (!existsSync(path)) {
      this.ensureDirs()
      try {
        writeFileSync(path, `# ${board.title}\n`, { encoding: 'utf8', flag: 'wx' })
      } catch (error) {
        if (/** @type {any} */ (error)?.code !== 'EEXIST') throw error
      }
    }
    return { board, path }
  }

  /**
   * The board file content as lines, without a phantom line after the final
   * newline. A missing file is recreated first (see {@link ensureBoardFile}).
   * @param {string} id - board id.
   * @returns {string[]} lines (an empty board with only its `# title` header is one line).
   */
  boardLines(id) {
    const { path } = this.ensureBoardFile(id)
    const raw = readFileSync(path, 'utf8')
    const withoutFinalNewline = raw.endsWith('\n') ? raw.slice(0, -1) : raw
    if (withoutFinalNewline === '') return []
    return withoutFinalNewline.split('\n')
  }

  /**
   * Append one message to a board's Markdown file:
   *
   * ```
   * ## <sessionId> @ <timestamp>
   * <content>
   * ```
   *
   * The caller (the post tool) supplies the session id, timestamp and a body
   * already formatted by {@link formatPostBody}; the Host derives the identity
   * fields from the calling session and its own clock.
   * @param {string} id - board id.
   * @param {string} sessionId - author session id.
   * @param {string} content - message body.
   * @param {string} [timestamp] - ISO timestamp to write.
   * @returns {{board: any, timestamp: string}} the public board and the timestamp written.
   */
  appendMessage(id, sessionId, content, timestamp = new Date().toISOString()) {
    if (typeof sessionId !== 'string' || sessionId === '') {
      throw new BoardError('invalid-session-id', 'session id is required')
    }
    if (typeof content !== 'string') throw new BoardError('empty-message', 'message content must be a string')
    const text = content.replace(/\r\n?/g, '\n').trim()
    if (text === '') throw new BoardError('empty-message', 'message content must not be empty')
    if (text.length > MAX_MESSAGE_CHARS) {
      throw new BoardError('message-too-long', `message content must be at most ${MAX_MESSAGE_CHARS} characters`)
    }
    const { board, path } = this.ensureBoardFile(id)
    const safeTimestamp = typeof timestamp === 'string' && timestamp !== '' ? timestamp : new Date().toISOString()
    appendFileSync(path, `\n## ${sessionId} @ ${safeTimestamp}\n${text}\n`, 'utf8')
    return { board: this.toPublic(board), timestamp: safeTimestamp }
  }

  /**
   * Bookkeeping for one post's new-message reminders, in a single state write:
   *   - `delivered`: live recipients whose reminder was just handed to their
   *     inbox — clear any stale pending count for them;
   *   - `queued`: offline recipients — bump their pending count (coalesced to
   *     one reminder with a count when they next start).
   * @param {string} id - board id.
   * @param {{delivered?: string[], queued?: string[]}} [input] - recipient session ids.
   * @returns {boolean} whether the state changed.
   */
  notePostDelivery(id, input = {}) {
    const delivered = Array.isArray(input.delivered) ? input.delivered : []
    const queued = Array.isArray(input.queued) ? input.queued : []
    if (delivered.length === 0 && queued.length === 0) return false
    const state = this.readState()
    const board = state.boards.find(entry => entry.id === id)
    if (board === undefined) return false
    let changed = false
    for (const sessionId of delivered) {
      const member = board.members.find((/** @type {any} */ entry) => entry.sessionId === sessionId)
      if (member !== undefined && member.pending !== undefined) {
        delete member.pending
        changed = true
      }
    }
    for (const sessionId of queued) {
      const member = board.members.find((/** @type {any} */ entry) => entry.sessionId === sessionId)
      if (member === undefined) continue
      member.pending = Math.min((member.pending ?? 0) + 1, 9999)
      changed = true
    }
    if (changed) this.writeState(state)
    return changed
  }

  /**
   * Boards with undelivered post reminders for this session.
   * @param {string} sessionId - session id.
   * @returns {Array<{board: any, count: number}>} one entry per board plus its pending count.
   */
  pendingNoticesFor(sessionId) {
    if (typeof sessionId !== 'string' || sessionId === '') return []
    /** @type {Array<{board: any, count: number}>} */
    const pending = []
    for (const board of this.readState().boards) {
      for (const member of board.members) {
        if (member.sessionId === sessionId && (member.pending ?? 0) > 0) {
          pending.push({ board: this.toPublic(board), count: member.pending })
        }
      }
    }
    return pending
  }

  /**
   * Drop a delivered post reminder for one (board, session) pair.
   * @param {string} id - board id.
   * @param {string} sessionId - session id.
   * @returns {boolean} whether a pending count was cleared.
   */
  clearPending(id, sessionId) {
    return this.notePostDelivery(id, { delivered: [sessionId] })
  }

  /**
   * Boards whose notice for this session has not been delivered yet.
   * @param {string} sessionId - session id.
   * @returns {Array<{board: any, member: any}>} pending notices in board order.
   */
  pendingFor(sessionId) {
    if (typeof sessionId !== 'string' || sessionId === '') return []
    /** @type {Array<{board: any, member: any}>} */
    const pending = []
    for (const board of this.readState().boards) {
      for (const member of board.members) {
        if (member.sessionId === sessionId && member.announced !== true) {
          pending.push({ board: this.toPublic(board), member: { ...member } })
        }
      }
    }
    return pending
  }

  /**
   * Mark the one-time notice for (board, session) as delivered.
   * @param {string} id - board id.
   * @param {string} sessionId - session id.
   * @returns {boolean} whether the flag changed.
   */
  markAnnounced(id, sessionId) {
    if (typeof id !== 'string' || !BOARD_ID_PATTERN.test(id)) return false
    if (typeof sessionId !== 'string' || sessionId === '') return false
    const state = this.readState()
    const board = state.boards.find(entry => entry.id === id)
    const member = board?.members.find((/** @type {any} */ entry) => entry.sessionId === sessionId)
    if (board === undefined || member === undefined || member.announced === true) return false
    member.announced = true
    member.announcedAt = new Date().toISOString()
    this.writeState(state)
    return true
  }
}

/** The four fixed section headings of a structured post, in file order. */
export const POST_SECTION_TITLES = Object.freeze(['状态', '改动文件', '测试', '待决问题'])

/** @param {unknown} value - user input. @returns {string} cleaned single text value. */
function cleanFieldText(value) {
  return typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : ''
}

/** @param {unknown} value - user input. @returns {string[]} cleaned non-empty items. */
function cleanFieldList(value) {
  if (!Array.isArray(value)) return []
  return value.map(cleanFieldText).filter(Boolean)
}

/** @param {string[]} items - list items. @returns {string} Markdown bullet list. */
function bulletList(items) {
  return items.map((item) => {
    const lines = item.split('\n')
    return lines.map((line, index) => (index === 0 ? `- ${line}` : `  ${line}`)).join('\n')
  }).join('\n')
}

/**
 * Render one post as the fixed four-section Markdown body appended to a board:
 *
 * ```
 * ### 状态
 * <progress / conclusions / key decisions>
 *
 * ### 改动文件
 * - <path>
 *
 * ### 测试
 * <test commands and results>
 *
 * ### 待决问题
 * - <open question>
 * ```
 *
 * Empty optional sections (and an empty status, defensively) become `无`, so
 * every message has the same shape and a reader can skim the headings.
 * @param {{status?: string, files?: string[], tests?: string, questions?: string[]}} [input] - post fields.
 * @returns {string} fixed-format Markdown body.
 */
export function formatPostBody(input = {}) {
  const status = cleanFieldText(input?.status) || '无'
  const files = cleanFieldList(input?.files)
  const tests = cleanFieldText(input?.tests) || '无'
  const questions = cleanFieldList(input?.questions)
  const bodies = [
    status,
    files.length > 0 ? bulletList(files) : '无',
    tests,
    questions.length > 0 ? bulletList(questions) : '无',
  ]
  return POST_SECTION_TITLES.map((title, index) => `### ${title}\n${bodies[index]}`).join('\n\n')
}

/**
 * The notice a bound session receives once: the join line, then the few hints
 * the model needs to use the board without being told again. Deliberately no
 * file path and no session-id dance — the two tools
 * (`bulletin_board_read` / `bulletin_board_post`) own those, the post tool
 * fills the author id and timestamp itself, and it writes every message in the
 * same four-section format.
 * @param {{title: string}} board - public board view.
 * @returns {string} notice text.
 */
export function buildNotice(board) {
  return [
    `你已加入公告栏「${board.title}」`,
    '',
    '- 看公告栏：调用 bulletin_board_read（可按 offset / limit 分行读）。每条消息固定为「状态 / 改动文件 / 测试 / 待决问题」四段，先看状态和待决问题。',
    '- 发消息：调用 bulletin_board_post，传 status（必填：进展/结论，写清方案选择、commit 划分等关键决定）、files（改动文件列表）、tests（测试结果）、questions（待决问题列表）；没有内容的项留空。你的会话 ID 和时间戳由系统自动写入。',
    '- 这条加入通知本身不用回复，也不用立刻读公告栏；等用户给你任务时再按需使用。',
    '- 加入了多个公告栏时，用 board 参数指定公告栏名；只加入一个时不用传。',
    '- 留意公告栏里的新消息；不必每条都回，什么时候看、读多少、要不要回都由你自己决定。你发消息后，其他成员会收到新消息提醒。',
  ].join('\n')
}

/**
 * The model-visible user message for one board's notice. Matches the shape
 * `agent.inject()` expects; the source kind is this plugin's own. The
 * one-line summary stays the short join line even though the content carries
 * the usage hints.
 * @param {{title: string}} board - public board view.
 * @returns {{id: string, role: 'user', content: Array<{type: 'text', text: string}>, source: {kind: string, form: 'notice', summary: string}}} message.
 */
export function buildNoticeMessage(board) {
  const rawSummary = `你已加入公告栏「${board.title}」`
  const summary = rawSummary.length > 120 ? `${rawSummary.slice(0, 119)}…` : rawSummary
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: buildNotice(board) }],
    source: { kind: SOURCE_KIND, form: 'notice', summary },
  }
}

/**
 * The reminder one member gets when another member posts to a board it has
 * joined. It is a nudge to read the board, not a copy of the message.
 * @param {{title: string}} board - public board view.
 * @param {{senderSessionId?: string, count?: number}} [notice] - live post sender, or offline count.
 * @returns {string} reminder text.
 */
export function buildReminder(board, notice = {}) {
  const hint = `用 bulletin_board_read 查看（board 填「${board.title}」）；需要的话再用 bulletin_board_post 回复，不必每条都回。`
  if (Number.isInteger(notice.count) && /** @type {number} */ (notice.count) > 0) {
    return `公告栏「${board.title}」有新消息（${notice.count} 条）。${hint}`
  }
  const sender = typeof notice.senderSessionId === 'string' && notice.senderSessionId !== ''
    ? notice.senderSessionId
    : '其他成员'
  return `公告栏「${board.title}」有新消息（来自会话 ${sender}）。${hint}`
}

/**
 * The model-visible user message for a new-message reminder.
 * @param {{title: string}} board - public board view.
 * @param {{senderSessionId?: string, count?: number}} [notice] - live post sender, or offline count.
 * @returns {{id: string, role: 'user', content: Array<{type: 'text', text: string}>, source: {kind: string, form: 'notice', summary: string}}} message.
 */
export function buildReminderMessage(board, notice = {}) {
  const rawSummary = `公告栏「${board.title}」有新消息`
  const summary = rawSummary.length > 120 ? `${rawSummary.slice(0, 119)}…` : rawSummary
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: buildReminder(board, notice) }],
    source: { kind: SOURCE_KIND, form: 'notice', summary },
  }
}
