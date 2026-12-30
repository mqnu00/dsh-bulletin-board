/**
 * dsh-bulletin-board — Host half.
 *
 * A bulletin board is one Markdown file under `$DSH_HOME/bulletin-board/boards/`.
 * This plugin owns only:
 *   - a tiny state file (`state.json`): board ids/titles and the bound session
 *     ids (+ whether the one-time notice was delivered);
 *   - the join notice injected into each bound session at bind time (or at the
 *     session's next activation when it was not live): the join line plus the
 *     read/post tool hints;
 *   - two model-facing tools, `bulletin_board_read` and `bulletin_board_post`,
 *     which are the only way sessions need to read/append the board (the post
 *     tool fills the author session id and the timestamp itself, and writes
 *     each message in the fixed four-section layout);
 *   - new-session start: the bind RPC accepts `wakeNotices: true` (used for
 *     sessions created from the bind picker) so the join notice is delivered
 *     with `followup` and starts the first turn; DSH only lists non-blank
 *     sessions in the sidebar, and starting that turn is what makes the new
 *     session visible;
 *   - new-message reminders: after a post, every other announced member is
 *     notified (a live session is woken with `agent.followup`, or injected
 *     with `wakeOnPost: false`; an offline member gets a pending count that is
 *     delivered when it next starts). The sender never gets its own reminder;
 *   - Connection RPC endpoints used by the browser settings page:
 *       POST /api/dsh-bulletin-board/{list,create,read,bind,unbind,remove}
 *
 * There is no message store, no file watcher and no read cursor.
 *
 * @module dsh-bulletin-board
 */

import { BoardError, BoardStore, buildNoticeMessage, buildReminderMessage, resolveDshHome } from './lib/core.js'
import { createBulletinBoardTools } from './lib/tools.js'

export const name = 'dsh-bulletin-board'

/** Live agents for notice delivery; tools for the read/post board tools. */
export const inject = ['agents', 'tools']

const NS = 'dsh-bulletin-board'

/** @param {unknown} value - result payload. @returns {{ok: true, value: unknown}} RPC success envelope. */
function ok(value) {
  return { ok: true, value }
}

/** @param {string} code - stable code. @param {string} message - human message. @returns {{ok: false, error: {code: string, message: string, details: object}}} RPC failure envelope. */
function fail(code, message) {
  return { ok: false, error: { code, message, details: {} } }
}

/**
 * One buffered Fetch handler speaking the Connection RPC JSON envelope
 * (the same shape the official client `connection.rpc.call` sends).
 * @param {string} expectedMethod - exact `method` the client must send.
 * @param {(payload: any) => any} handle - business handler returning `{ok,...}`.
 * @returns {(request: Request) => Promise<Response>} Fetch handler.
 */
function createRpcFetchHandler(expectedMethod, handle) {
  return async (request) => {
    const mediaType = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
    if (mediaType !== 'application/json') {
      return new Response('content type must be application/json', { status: 415 })
    }
    let body
    try {
      body = await request.json()
    } catch {
      return new Response('body is not JSON', { status: 400 })
    }
    const rpcId = typeof body?.rpcId === 'string' ? body.rpcId : 'invalid-request'
    if (body?.type !== 'client-request' || typeof body?.rpcId !== 'string' || body.method !== expectedMethod) {
      return Response.json({
        type: 'server-response',
        rpcId,
        result: {
          ok: false,
          error: {
            code: 'gateway/bad-request',
            message: `invalid client-request for ${JSON.stringify(expectedMethod)}`,
            details: {},
          },
        },
      })
    }
    try {
      const result = await handle(body.payload)
      return Response.json({ type: 'server-response', rpcId, result })
    } catch (error) {
      return new Response(`handler failure: ${error instanceof Error ? error.message : String(error)}`, { status: 500 })
    }
  }
}

/**
 * Mount the bulletin-board Host plugin.
 * @param {any} ctx - plugin context.
 * @param {{homeDir?: string, wakeOnPost?: boolean}} [config] - row config; `homeDir` defaults
 *   to $DSH_HOME / ~/.dsh, `wakeOnPost` defaults to true (idle live members are woken with
 *   `followup`; set false to only inject the reminder as inbox context).
 */
export function apply(ctx, config) {
  const homeDir = typeof config?.homeDir === 'string' && config.homeDir.trim() !== ''
    ? config.homeDir
    : resolveDshHome(process.env)
  const store = new BoardStore(homeDir)
  const wakeOnPost = config?.wakeOnPost !== false
  const log = typeof ctx.logger === 'function' ? ctx.logger('bulletin-board') : console
  const warn = (message) => {
    try {
      if (typeof log?.warn === 'function') log.warn(message)
    } catch {
      // A logger failure must never break delivery.
    }
  }

  /** @param {string} sessionId - session id. @returns {any | undefined} the live agent. */
  function liveAgent(sessionId) {
    try {
      return typeof ctx.agents?.get === 'function' ? ctx.agents.get(sessionId) : undefined
    } catch {
      return undefined
    }
  }

  /**
   * Hand one reminder to a live session. With the default `wakeOnPost: true`
   * this is `agent.followup`: an idle session starts a turn for the reminder
   * (injecting context alone would wait for the user to wake it). With
   * `wakeOnPost: false` the reminder is only injected into the inbox.
   * @param {any} agent - live agent.
   * @param {any} message - reminder user message.
   */
  function sendReminder(agent, message) {
    if (wakeOnPost && typeof agent.followup === 'function') agent.followup(message)
    else agent.inject(message)
  }

  /**
   * Deliver everything pending for one session that just became live: join
   * notices go into the inbox (as before), while post reminders wake the
   * session with `followup` so an idle-but-now-open session acts on them.
   * `wakeNotices` is used right after creating a session: DSH's sidebar hides
   * blank sessions (those whose first turn has not started), so the join notice
   * is delivered with `followup` to start that first turn and make the new
   * session visible.
   * @param {string} sessionId - bound session id.
   * @param {{wakeNotices?: boolean}} [options] - wake join notices instead of only injecting them.
   * @returns {number} number of messages handed to the agent now.
   */
  function deliverPending(sessionId, options = {}) {
    const wakeNotices = options?.wakeNotices === true
    const agent = liveAgent(sessionId)
    if (agent === undefined || agent === null) return 0
    let delivered = 0

    let pending
    try {
      pending = store.pendingFor(sessionId)
    } catch (error) {
      warn(`[bulletin-board] cannot read state while delivering to ${sessionId}: ${error instanceof Error ? error.message : String(error)}`)
      return 0
    }
    for (const { board } of pending) {
      try {
        const notice = buildNoticeMessage(board)
        if (wakeNotices && typeof agent.followup === 'function') agent.followup(notice)
        else agent.inject(notice)
        store.markAnnounced(board.id, sessionId)
        delivered += 1
      } catch (error) {
        warn(`[bulletin-board] failed to deliver notice "${board.title}" to ${sessionId}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }

    let reminders
    try {
      reminders = store.pendingNoticesFor(sessionId)
    } catch (error) {
      warn(`[bulletin-board] cannot read pending reminders for ${sessionId}: ${error instanceof Error ? error.message : String(error)}`)
      return delivered
    }
    for (const { board, count } of reminders) {
      try {
        sendReminder(agent, buildReminderMessage(board, { count }))
        store.clearPending(board.id, sessionId)
        delivered += 1
      } catch (error) {
        warn(`[bulletin-board] failed to deliver ${count} pending reminder(s) for "${board.title}" to ${sessionId}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    return delivered
  }

  /**
   * Remind every other announced member after a post. The sender never gets a
   * reminder for its own message. Live members get one now (woken by default);
   * offline members get a pending count delivered when they next start.
   * A reminder failure must never fail the post itself.
   * @param {string} boardId - board that gained the message.
   * @param {string} senderSessionId - author session id.
   */
  function notifyPost(boardId, senderSessionId) {
    let board
    try {
      board = store.get(boardId)
    } catch (error) {
      warn(`[bulletin-board] cannot load board ${boardId} for reminders: ${error instanceof Error ? error.message : String(error)}`)
      return
    }
    /** @type {string[]} */
    const delivered = []
    /** @type {string[]} */
    const queued = []
    for (const member of board.members) {
      if (member.sessionId === senderSessionId) continue
      // Members that never received their join notice have not really joined
      // yet; the join notice will bring them up to speed when they next start.
      if (member.announced !== true) continue
      const agent = liveAgent(member.sessionId)
      if (agent === undefined || agent === null) {
        queued.push(member.sessionId)
        continue
      }
      try {
        sendReminder(agent, buildReminderMessage(board, { senderSessionId }))
        delivered.push(member.sessionId)
      } catch (error) {
        warn(`[bulletin-board] failed to remind ${member.sessionId} about "${board.title}": ${error instanceof Error ? error.message : String(error)}`)
        queued.push(member.sessionId)
      }
    }
    if (delivered.length === 0 && queued.length === 0) return
    try {
      store.notePostDelivery(board.id, { delivered, queued })
    } catch (error) {
      warn(`[bulletin-board] cannot record reminder state for "${board.title}": ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  // A session that was offline when bound gets its pending notice when it next
  // starts (fresh or resumed). Same discipline as other Host inbox writers:
  // decide synchronously, do the work in a microtask, never break agent creation.
  ctx.on('agent/created', (payload) => {
    try {
      const id = payload?.agent?.id
      if (typeof id !== 'string' || id === '') return undefined
      const signal = payload.signal
      queueMicrotask(() => {
        if (signal?.aborted === true) return
        try {
          deliverPending(id)
        } catch (error) {
          warn(`[bulletin-board] catch-up delivery failed for ${id}: ${error instanceof Error ? error.message : String(error)}`)
        }
      })
    } catch (error) {
      warn(`[bulletin-board] agent/created listener failed: ${error instanceof Error ? error.message : String(error)}`)
    }
    return undefined
  })

  // Plugin reload (HMR) with sessions already live: deliver anything pending.
  queueMicrotask(() => {
    try {
      const live = typeof ctx.agents?.list === 'function' ? ctx.agents.list() : []
      for (const agent of live) {
        if (typeof agent?.id === 'string') deliverPending(agent.id)
      }
    } catch (error) {
      warn(`[bulletin-board] live-session catch-up failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  })

  /** @param {any} payload - RPC payload. @returns {string} cleaned board id or throws. */
  function requireBoardId(payload) {
    const boardId = payload?.boardId
    if (typeof boardId !== 'string' || boardId === '') throw new BoardError('invalid-board-id', 'boardId is required')
    return boardId
  }

  const service = {
    /** @returns {{boards: any[]}} all boards. */
    list() {
      return { boards: store.list() }
    },

    /**
     * @param {any} payload - { title, sessionIds? }.
     * @returns {{board: any}} the created board.
     */
    create(payload) {
      const { board, added } = store.create({ title: payload?.title, sessionIds: payload?.sessionIds })
      for (const sessionId of added) deliverPending(sessionId)
      return { board: store.get(board.id) }
    },

    /**
     * @param {any} payload - { boardId }.
     * @returns {any} board view plus file content.
     */
    read(payload) {
      return store.read(requireBoardId(payload))
    },

    /**
     * @param {any} payload - { boardId, sessionIds }.
     * @returns {{board: any}} the updated board.
     */
    bind(payload) {
      const { board, added } = store.bind(requireBoardId(payload), payload?.sessionIds)
      const wakeNotices = payload?.wakeNotices === true
      for (const sessionId of added) deliverPending(sessionId, { wakeNotices })
      return { board: store.get(board.id) }
    },

    /**
     * @param {any} payload - { boardId, sessionId }.
     * @returns {{board: any}} the updated board.
     */
    unbind(payload) {
      return { board: store.unbind(requireBoardId(payload), payload?.sessionId) }
    },

    /**
     * @param {any} payload - { boardId }.
     * @returns {{board: any}} the removed board.
     */
    remove(payload) {
      return { board: store.remove(requireBoardId(payload)) }
    },
  }

  /** @param {string} endpoint - RPC endpoint. @param {any} payload - RPC payload. @returns {{ok: true, value: any} | {ok: false, error: any}} wrapped result. */
  function runHandler(endpoint, payload) {
    try {
      return ok(service[endpoint](payload))
    } catch (error) {
      if (error instanceof BoardError) return fail(error.code, error.message)
      return fail('internal-error', error instanceof Error ? error.message : String(error))
    }
  }

  // Model-facing board tools. `ctx.tools.register` attaches each disposer to
  // this plugin's context, so unloading the plugin removes them again.
  for (const tool of createBulletinBoardTools(store, {
    onPost: ({ board, senderSessionId }) => notifyPost(board.id, senderSessionId),
  })) ctx.tools.register(tool)

  ctx.inject(['connection'], (subCtx) => {
    const connection = subCtx.connection ?? subCtx.get?.('connection')
    if (typeof connection?.fetch?.register !== 'function') {
      warn('[bulletin-board] connection.fetch.register is unavailable; the settings page cannot reach the host')
      return undefined
    }
    const endpoints = ['list', 'create', 'read', 'bind', 'unbind', 'remove']
    const disposers = endpoints.map((endpoint) => connection.fetch.register({
      path: `/api/${NS}/${endpoint}`,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: createRpcFetchHandler(`${NS}/${endpoint}`, (payload) => runHandler(endpoint, payload)),
    }))
    return () => {
      for (const dispose of disposers) {
        try {
          const result = dispose?.()
          if (result && typeof result.then === 'function') result.catch(() => {})
        } catch {
          // Route teardown is best-effort while the host is shutting down.
        }
      }
    }
  })
}
