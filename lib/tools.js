/**
 * dsh-bulletin-board — model-facing tools.
 *
 * Two global tools are registered on the DSH tool registry:
 *
 *   - `bulletin_board_read` — read one joined board with line numbers and
 *     `offset` / `limit`, like the built-in `read` tool (but no file path);
 *   - `bulletin_board_post` — append one structured message; the model
 *     supplies `status` (required) plus optional `files` / `tests` /
 *     `questions`, and the Host fills in the calling session id, the
 *     timestamp and the fixed four-section Markdown layout.
 *
 * The definitions are plain objects in the DSH tool-definition shape (the same
 * shape `defineTool()` produces) so this module has no Harness imports and can
 * be tested with plain Node. Membership of the calling session is the
 * authorization boundary: a session can only read and post to boards it is
 * bound to.
 *
 * @module dsh-bulletin-board/tools
 */

import {
  DEFAULT_READ_LINES,
  MAX_MESSAGE_CHARS,
  MAX_READ_LINES,
  TOOL_READ_MAX_CHARS,
  formatPostBody,
} from './core.js'

const BOARD_PARAM = {
  type: 'string',
  description: '公告栏标题（通知里的「…」）或 ID。只加入了一个公告栏时可省略；加入了多个时必须指定。',
}

/** @param {unknown} exec - tool execution context. @returns {string} calling session id. */
function sessionIdOf(exec) {
  const id = /** @type {any} */ (exec)?.agent?.id
  if (typeof id !== 'string' || id === '') throw new Error('无法确定当前会话 ID（缺少执行上下文）。')
  return id
}

/** @param {unknown} value - caller argument. @returns {number | undefined} positive integer or undefined. */
function positiveIntOrUndefined(value) {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) return Number.NaN
  return value
}

/** @param {unknown} value - caller argument. @param {string} name - field name. @returns {string} cleaned required text. */
function requiredText(value, name) {
  if (typeof value !== 'string') throw new Error(`${name} 必须是字符串。`)
  const text = value.replace(/\r\n?/g, '\n').trim()
  if (text === '') throw new Error(`${name} 不能为空。`)
  return text
}

/** @param {unknown} value - caller argument. @param {string} name - field name. @returns {string} cleaned optional text (empty when absent). */
function optionalText(value, name) {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw new Error(`${name} 必须是字符串。`)
  return value.replace(/\r\n?/g, '\n').trim()
}

/** @param {unknown} value - caller argument. @param {string} name - field name. @returns {string[]} cleaned non-empty strings. */
function stringList(value, name) {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw new Error(`${name} 必须是字符串数组。`)
  /** @type {string[]} */
  const items = []
  for (const raw of value) {
    if (typeof raw !== 'string') throw new Error(`${name} 的每一项必须是字符串。`)
    const text = raw.replace(/\r\n?/g, '\n').trim()
    if (text !== '') items.push(text)
  }
  return items
}

/**
 * Resolve which joined board a tool call targets.
 * @param {import('./core.js').BoardStore} store - board store.
 * @param {string} sessionId - calling session id.
 * @param {unknown} boardArg - `board` argument (title or id, optional for single-board sessions).
 * @returns {any} public board view.
 */
export function resolveToolBoard(store, sessionId, boardArg) {
  const joined = store.list().filter(board => board.members.some(member => member.sessionId === sessionId))
  if (joined.length === 0) throw new Error('你还没有加入任何公告栏。')
  if (boardArg !== undefined && boardArg !== null && boardArg !== '') {
    if (typeof boardArg !== 'string') throw new Error('board 必须是公告栏标题或 ID 字符串。')
    const needle = boardArg.trim()
    const byId = joined.find(board => board.id === needle)
    if (byId !== undefined) return byId
    const matches = joined.filter(board => board.title.toLowerCase() === needle.toLowerCase())
    if (matches.length === 1) return matches[0]
    if (matches.length > 1) {
      throw new Error(`你加入了多个同名公告栏，请改用 ID 指定：${matches.map(board => `${board.id}（${board.title}）`).join('、')}。`)
    }
    throw new Error(`你没有加入名为「${needle}」的公告栏。你加入的公告栏：${joined.map(board => `「${board.title}」`).join('、')}。`)
  }
  if (joined.length === 1) return joined[0]
  throw new Error(`你加入了多个公告栏：${joined.map(board => `「${board.title}」`).join('、')}。请用 board 参数指定公告栏标题。`)
}

/**
 * Render one `bulletin_board_read` result the way the built-in `read` tool
 * renders a file window: numbered lines plus a continuation footer.
 * @param {{board: string, offset: number, lines: Array<{number: number, text: string}>, totalLines: number}} value - validated result.
 * @returns {string} text for the model.
 */
export function formatReadText(value) {
  const end = value.lines.length > 0 ? value.lines[value.lines.length - 1].number : value.offset - 1
  let footer
  if (value.totalLines === 0) footer = '(公告栏还是空的)'
  else if (end < value.totalLines) footer = `(Showing lines ${value.offset}-${end} of ${value.totalLines}. Use offset=${end + 1} to continue.)`
  else footer = `(End of board - total ${value.totalLines} lines)`
  const body = value.lines.map(line => `${line.number}: ${line.text}`).join('\n')
  return `<board>${value.board}</board>\n<content>\n${body === '' ? '' : `${body}\n\n`}${footer}\n</content>`
}

/**
 * Build the two tool definitions bound to one store.
 * @param {import('./core.js').BoardStore} store - board store.
 * @param {{onPost?: (post: {board: any, senderSessionId: string, timestamp: string}) => void}} [options] -
 *   `onPost` runs after a message is appended (the Host uses it to remind the
 *   other members); a failure there must never turn a saved post into a tool error.
 * @returns {any[]} `[bulletin_board_read, bulletin_board_post]`.
 */
export function createBulletinBoardTools(store, options = {}) {
  const onPost = typeof options.onPost === 'function' ? options.onPost : () => {}
  const readTool = {
    name: 'bulletin_board_read',
    description:
      '读取你已加入的公告栏。收到「你已加入公告栏「…」」这类通知后，可以用它看看公告栏里有什么消息；'
      + '只能读取你自己加入的公告栏。公告栏是一份按时间顺序追加的共享文本，每条消息以一行 '
      + '`## <会话ID> @ <时间戳>` 开头，正文固定为 `### 状态`、`### 改动文件`、`### 测试`、`### 待决问题` 四段'
      + '（没有内容的段写「无」）。读取方式和 read 工具一样按行分页：offset 从 1 开始（默认 1），'
      + `limit 是本次最多返回的行数（默认 ${DEFAULT_READ_LINES}，最大 ${MAX_READ_LINES}）；返回带行号的文本、总行数，`
      + '以及下一页的 offset。',
    parameters: {
      type: 'object',
      properties: {
        board: BOARD_PARAM,
        offset: { type: 'integer', description: '从第几行开始读（1 起始）。默认 1。' },
        limit: { type: 'integer', description: `最多返回多少行。默认 ${DEFAULT_READ_LINES}，最大 ${MAX_READ_LINES}。` },
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          board: { type: 'string' },
          offset: { type: 'integer' },
          lines: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                number: { type: 'integer' },
                text: { type: 'string' },
              },
              required: ['number', 'text'],
              additionalProperties: false,
            },
          },
          totalLines: { type: 'integer' },
        },
        required: ['board', 'offset', 'lines', 'totalLines'],
        additionalProperties: false,
      },
      render: (_args, value) => [{ type: 'text', text: formatReadText(value) }],
    },
    isConcurrencySafe: () => true,
    execute(args, exec) {
      const sessionId = sessionIdOf(exec)
      const input = args !== null && typeof args === 'object' ? args : {}
      const board = resolveToolBoard(store, sessionId, input.board)
      const lines = store.boardLines(board.id)
      const totalLines = lines.length

      const rawOffset = positiveIntOrUndefined(input.offset)
      if (Number.isNaN(rawOffset)) throw new Error('offset 必须是大于等于 1 的整数。')
      const offset = rawOffset === undefined ? 1 : rawOffset
      const rawLimit = positiveIntOrUndefined(input.limit)
      if (Number.isNaN(rawLimit)) throw new Error('limit 必须是大于等于 1 的整数。')
      const limit = rawLimit === undefined ? DEFAULT_READ_LINES : Math.min(rawLimit, MAX_READ_LINES)

      if (offset > totalLines && !(totalLines === 0 && offset === 1)) {
        throw new Error(`offset ${offset} 超出公告栏行数（共 ${totalLines} 行）。`)
      }

      /** @type {Array<{number: number, text: string}>} */
      const page = []
      let used = 0
      for (let index = offset - 1; index < totalLines && page.length < limit; index += 1) {
        const text = lines[index]
        if (page.length > 0 && used + text.length + 1 > TOOL_READ_MAX_CHARS) break
        page.push({ number: index + 1, text })
        used += text.length + 1
      }
      return { board: board.title, offset, lines: page, totalLines }
    },
  }

  const postTool = {
    name: 'bulletin_board_post',
    description:
      '向一个你已加入的公告栏发布一条进展。消息固定按四段写入：状态、改动文件、测试、待决问题。'
      + 'status 必填；files / tests / questions 没有内容时留空即可。status 要说清进展与结论，'
      + '关键决定（如选了哪个方案、commit 如何划分）写在这里。发送者的会话 ID 和发送时间由系统自动写入，'
      + '不需要自己填，也不要自己拼消息头。若你加入了多个公告栏，用 board 指定公告栏标题；只加入一个时可省略。'
      + '消息会追加到公告栏末尾，其他成员会收到新消息提醒，并用 bulletin_board_read 读到。',
    parameters: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          description: `状态/结论（必填）：完成了什么、在做什么、卡在哪，以及关键决定（方案选择、commit 划分等）。整条消息合计最多 ${MAX_MESSAGE_CHARS} 个字符。`,
        },
        files: {
          type: 'array',
          items: { type: 'string' },
          description: '改动文件列表：每项一个路径，可带简短说明，例如 "frontend/src/App.vue（修主题适配）"。没有改动就留空。',
        },
        tests: {
          type: 'string',
          description: '测试命令与结果（通过/失败/未跑）。没有就留空。',
        },
        questions: {
          type: 'array',
          items: { type: 'string' },
          description: '待决问题或需要其他成员确认/接手的事项。没有就留空。',
        },
        board: BOARD_PARAM,
      },
      required: ['status'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          board: { type: 'string' },
          timestamp: { type: 'string' },
        },
        required: ['board', 'timestamp'],
        additionalProperties: false,
      },
      render: (_args, value) => [{ type: 'text', text: `已发送到公告栏「${value.board}」（${value.timestamp}）。` }],
    },
    isConcurrencySafe: () => false,
    execute(args, exec) {
      const sessionId = sessionIdOf(exec)
      const input = args !== null && typeof args === 'object' ? args : {}
      const status = requiredText(input.status, 'status')
      const files = stringList(input.files, 'files')
      const tests = optionalText(input.tests, 'tests')
      const questions = stringList(input.questions, 'questions')
      const content = formatPostBody({ status, files, tests, questions })
      if (content.length > MAX_MESSAGE_CHARS) {
        throw new Error(`消息太长（最多 ${MAX_MESSAGE_CHARS} 个字符），请精简 status 或列表。`)
      }
      const board = resolveToolBoard(store, sessionId, input.board)
      const timestamp = new Date().toISOString()
      store.appendMessage(board.id, sessionId, content, timestamp)
      try {
        onPost({ board, senderSessionId: sessionId, timestamp })
      } catch {
        // The message is already on disk; a reminder failure must not fail the post.
      }
      return { board: board.title, timestamp }
    },
  }

  return [readTool, postTool]
}
