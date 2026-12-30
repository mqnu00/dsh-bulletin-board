/**
 * dsh-bulletin-board — browser half.
 *
 * Registers one `settings.section` page ("公告栏" / "Bulletin boards"):
 * create a board (one Markdown file), bind/unbind sessions (each newly bound
 * session gets one injected notice), view the board as per-session Markdown
 * message cards, delete a board. All state lives on the Host; this module
 * talks to it through the Connection RPC endpoints registered by `index.js`.
 *
 * Plain `window.__ModuleLoader__.load` module (no build step), React and the
 * shell's MarkdownText primitive from the browser module table, styles
 * injected as one scoped <style> element.
 */
window.__ModuleLoader__.load({
  id: 'dsh-bulletin-board',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useState } = React
    const NS = 'dsh-bulletin-board'

    // The shell seeds its markdown renderer as a platform module. Keep the
    // page usable (plain-text fallback) when it is unavailable, e.g. in tests.
    let MarkdownText = null
    try {
      const primitives = require('@deepseek-ai/dsh-client-ui-primitives')
      if (primitives && primitives.MarkdownText) MarkdownText = primitives.MarkdownText
    } catch {
      MarkdownText = null
    }

    const zh = {
      nav: '公告栏',
      title: '公告栏',
      intro: '每个公告栏是一份共享文本。把会话绑定进来，它们会各收到一条加入通知（「你已加入公告栏「…」」+ 工具用法提示），之后用 bulletin_board_read / bulletin_board_post 工具读写公告栏；发帖按「状态 / 改动文件 / 测试 / 待决问题」四段记录，这里按会话和时间分卡片展示，正文按 Markdown 渲染。绑定面板除了搜索已有会话，还能选择工作区并填写会话名，新建并绑定会话。有人发帖时，其他成员会收到新消息提醒。',
      refreshList: '刷新列表',
      newLabel: '公告栏标题',
      newPlaceholder: '新公告栏标题，比如：前端讨论',
      create: '新建公告栏',
      creating: '正在新建…',
      loading: '正在加载…',
      empty: '还没有公告栏。新建一个，它会成为一个 Markdown 文件。',
      titleRequired: '先给公告栏起个标题。',
      titleTooLong: '标题最多 60 个字。',
      path: '文件',
      members: '成员',
      noMembers: '还没有绑定任何会话。',
      notified: '通知已投递到会话，等它下次运行时就能看到。',
      pending: '通知还没投递：等这个会话下次启动时会自动补上。',
      notifiedShort: '已投递',
      pendingShort: '待投递',
      pendingReminders: '{count} 条待提醒',
      pendingRemindersTitle: '有 {count} 条新消息提醒，等它下次启动时投递。',
      messagesCount: '{count} 条消息',
      orderNewest: '最新在前',
      orderOldest: '最早在前',
      orderToggle: '点击切换消息顺序',
      msgPreamble: '文件开头',
      none: '无',
      secStatus: '状态',
      secFiles: '改动文件',
      secTests: '测试',
      secQuestions: '待决问题',
      mdCopy: '复制',
      mdCopied: '已复制',
      mdCode: '代码块',
      mdWrap: '自动换行',
      mdUnwrap: '取消自动换行',
      mdFootnotes: '脚注',
      unbindNamed: '把 {name} 从公告栏移除',
      bind: '绑定会话',
      bindClose: '收起',
      bindTitle: '选择要绑定的会话',
      createSessionTitle: '创建新会话',
      createWorkspaceLabel: '工作区',
      createWorkspacePlaceholder: '选择工作区…',
      createNameLabel: '会话名',
      createNamePlaceholder: '新会话名',
      createAndBind: '创建并绑定',
      creatingSession: '正在创建…',
      createSessionHint: '创建后会立即向新会话投递加入通知并启动它（会调用一次模型），这样它才会显示在侧边栏。',
      noWorkspaces: '还没有工作区，先在侧边栏添加工作区。',
      bindExisting: '或绑定已有会话',
      bindFilter: '按标题或会话 ID 筛选…',
      noSessions: '没有可选的会话。',
      loadingSessions: '正在加载会话…',
      loadingWorkspaces: '正在加载工作区…',
      noBindable: '没有可绑定的会话（都绑过了，或筛选没匹配到）。',
      running: '运行中',
      binding: '正在绑定…',
      bindSelected: '绑定所选（{count}）',
      viewContent: '查看内容',
      hideContent: '收起内容',
      refreshContent: '刷新内容',
      loadingContent: '正在读取…',
      contentMissingNamed: '文件不见了：{path}',
      contentEmpty: '公告栏还是空的。',
      truncated: '文件较大，只显示最后 {chars} 个字符。',
      delete: '删除',
      deleteConfirm: '删除这个公告栏？它的文件也会一起删掉，无法恢复。',
      confirmDelete: '确认删除',
      deleting: '正在删除…',
      cancel: '取消',
      errorGeneric: '操作失败。',
      errTitleTooLong: '标题最多 60 个字。',
      errSessionIds: '会话列表格式不对。',
      errSessionId: '会话 ID 不合法。',
      errBoardId: '公告栏 ID 不合法。',
      errBoardNotFound: '找不到这个公告栏，可能已被删除。',
      errTooManyMembers: '一个公告栏最多绑定 64 个会话。',
      errStateCorrupt: '公告栏状态文件损坏了（state.json）。',
      errTitleTaken: '已经有同名公告栏了，换个标题。',
      errRpcUnavailable: '连不上宿主，请确认 DSH 正常运行。',
      createWorkspaceRequired: '先选择一个工作区。',
      createNameRequired: '先填会话名。',
      errSessionsUnavailable: '当前环境不支持创建会话。',
      errSessionCreate: '创建会话失败，请重试。',
      errSessionTitleInvalid: '会话名不能为空，也不能只有不可见字符。',
      errWorkspaceNotFound: '找不到这个工作区，可能已被删掉；刷新后再试。',
      errSessionAttach: '会话已创建，但没能加入这个工作区。',
    }

    const en = {
      nav: 'Bulletin boards',
      title: 'Bulletin boards',
      intro: 'Each board is shared text. Bind sessions to it: each one receives a join notice (“你已加入公告栏「…」” plus tool hints) and then reads and posts through the bulletin_board_read / bulletin_board_post tools. Posts follow four fixed sections (status / files changed / tests / open questions); this page shows them as cards per session and time, with Markdown-rendered bodies. Besides searching existing sessions, the bind picker can create a new named session in a chosen workspace and bind it. A post reminds the other members.',
      refreshList: 'Refresh list',
      newLabel: 'Board title',
      newPlaceholder: 'New board title, e.g. Frontend discussion',
      create: 'Create board',
      creating: 'Creating…',
      loading: 'Loading…',
      empty: 'No boards yet. Create one and it becomes a Markdown file.',
      titleRequired: 'Give the board a title first.',
      titleTooLong: 'Titles are limited to 60 characters.',
      path: 'File',
      members: 'Members',
      noMembers: 'No sessions bound yet.',
      notified: 'The notice has been delivered; the session sees it on its next turn.',
      pending: 'Not delivered yet: the notice is injected when this session next starts.',
      notifiedShort: 'delivered',
      pendingShort: 'pending',
      pendingReminders: '{count} pending',
      pendingRemindersTitle: '{count} new-message reminder(s) will be delivered when this session next starts.',
      messagesCount: '{count} message(s)',
      orderNewest: 'Newest first',
      orderOldest: 'Oldest first',
      orderToggle: 'Toggle message order',
      msgPreamble: 'Top of file',
      none: 'None',
      secStatus: 'Status',
      secFiles: 'Files changed',
      secTests: 'Tests',
      secQuestions: 'Open questions',
      mdCopy: 'Copy',
      mdCopied: 'Copied',
      mdCode: 'Code block',
      mdWrap: 'Wrap lines',
      mdUnwrap: 'Unwrap lines',
      mdFootnotes: 'Footnotes',
      unbindNamed: 'Remove {name} from the board',
      bind: 'Bind sessions',
      bindClose: 'Close',
      bindTitle: 'Choose sessions to bind',
      createSessionTitle: 'Create a new session',
      createWorkspaceLabel: 'Workspace',
      createWorkspacePlaceholder: 'Choose a workspace…',
      createNameLabel: 'Session name',
      createNamePlaceholder: 'New session name',
      createAndBind: 'Create & bind',
      creatingSession: 'Creating…',
      createSessionHint: 'The new session starts with the join notice (one model turn), which is what makes it appear in the sidebar.',
      noWorkspaces: 'No workspaces yet; add one from the sidebar first.',
      bindExisting: 'Or bind existing sessions',
      bindFilter: 'Filter by title or session ID…',
      noSessions: 'No sessions available.',
      loadingSessions: 'Loading sessions…',
      loadingWorkspaces: 'Loading workspaces…',
      noBindable: 'No bindable sessions (all bound, or none match the filter).',
      running: 'running',
      binding: 'Binding…',
      bindSelected: 'Bind selected ({count})',
      viewContent: 'View content',
      hideContent: 'Hide content',
      refreshContent: 'Refresh content',
      loadingContent: 'Reading…',
      contentMissingNamed: 'File is missing: {path}',
      contentEmpty: 'The board is empty.',
      truncated: 'File is large; showing only the last {chars} characters.',
      delete: 'Delete',
      deleteConfirm: 'Delete this board? Its file is deleted too and cannot be recovered.',
      confirmDelete: 'Delete it',
      deleting: 'Deleting…',
      cancel: 'Cancel',
      errorGeneric: 'Something went wrong.',
      errTitleTooLong: 'Titles are limited to 60 characters.',
      errSessionIds: 'The session list is malformed.',
      errSessionId: 'Invalid session ID.',
      errBoardId: 'Invalid board ID.',
      errBoardNotFound: 'Board not found; it may have been deleted.',
      errTooManyMembers: 'A board holds at most 64 sessions.',
      errStateCorrupt: 'The board state file (state.json) is corrupt.',
      errTitleTaken: 'A board with that title already exists. Choose another title.',
      errRpcUnavailable: 'Cannot reach the host. Check that DSH is running.',
      createWorkspaceRequired: 'Choose a workspace first.',
      createNameRequired: 'Enter a session name first.',
      errSessionsUnavailable: 'Session creation is unavailable in this environment.',
      errSessionCreate: 'Could not create the session. Try again.',
      errSessionTitleInvalid: 'The session name must contain visible characters.',
      errWorkspaceNotFound: 'Workspace not found; it may have been removed. Refresh and try again.',
      errSessionAttach: 'The session was created but could not be attached to the workspace.',
    }

    const ERROR_KEYS = {
      'invalid-title': 'titleRequired',
      'title-too-long': 'titleTooLong',
      'invalid-session-ids': 'errSessionIds',
      'invalid-session-id': 'errSessionId',
      'invalid-board-id': 'errBoardId',
      'board-not-found': 'errBoardNotFound',
      'too-many-members': 'errTooManyMembers',
      'state-corrupt': 'errStateCorrupt',
      'title-taken': 'errTitleTaken',
      'rpc-unavailable': 'errRpcUnavailable',
      'workspace-required': 'createWorkspaceRequired',
      'session-name-required': 'createNameRequired',
      'sessions-unavailable': 'errSessionsUnavailable',
      'session-create-failed': 'errSessionCreate',
      'session/title-invalid': 'errSessionTitleInvalid',
      'workspace/not-found': 'errWorkspaceNotFound',
      'session/workspace-attach-failed': 'errSessionAttach',
    }

    const CSS_TEXT = [
      '.dshbb-section { display: flex; flex-direction: column; gap: 14px; width: 100%; font-size: 13px; line-height: 1.55; color: var(--dsw-alias-label-primary, inherit); }',
      '.dshbb-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }',
      '.dshbb-h { margin: 0; font-size: 17px; font-weight: 650; }',
      '.dshbb-intro { margin: 4px 0 0; font-size: 12.5px; line-height: 1.55; color: var(--dsw-alias-label-secondary, color-mix(in srgb, currentColor 68%, transparent)); }',
      '.dshbb-create { display: flex; gap: 8px; }',
      '.dshbb-input { flex: 1; min-width: 0; padding: 7px 10px; font: inherit; font-size: 12.5px; color: inherit; background: var(--dsw-alias-bg-base, transparent); border: 1px solid var(--dsw-alias-border-l2, color-mix(in srgb, currentColor 24%, transparent)); border-radius: 8px; outline: none; }',
      '.dshbb-input:focus { border-color: var(--dsw-alias-brand-primary, #4d6bfe); box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-brand-primary, #4d6bfe) 22%, transparent); }',
      '.dshbb-btn { padding: 7px 12px; font: inherit; font-size: 12.5px; line-height: 1.2; color: inherit; background: transparent; border: 1px solid var(--dsw-alias-border-l2, color-mix(in srgb, currentColor 24%, transparent)); border-radius: 8px; cursor: pointer; white-space: nowrap; }',
      '.dshbb-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, currentColor 8%, transparent)); }',
      '.dshbb-btn:disabled { opacity: .5; cursor: default; }',
      '.dshbb-btn:focus-visible, .dshbb-input:focus-visible, .dshbb-chip-x:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, #4d6bfe); outline-offset: 1px; }',
      '.dshbb-small { padding: 4px 9px; font-size: 12px; }',
      '.dshbb-primary { color: #fff; background: var(--dsw-alias-brand-primary, #4d6bfe); border-color: transparent; }',
      '.dshbb-primary:hover:not(:disabled) { background: var(--dsw-alias-brand-primary, #4d6bfe); filter: brightness(1.07); }',
      '.dshbb-danger { color: var(--dsw-alias-state-error-primary, #d92d20); border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, #d92d20) 38%, transparent); }',
      '.dshbb-danger-solid { color: #fff; background: var(--dsw-alias-state-error-primary, #d92d20); border-color: transparent; }',
      '.dshbb-muted { font-size: 12px; color: var(--dsw-alias-label-secondary, color-mix(in srgb, currentColor 65%, transparent)); }',
      '.dshbb-error { padding: 8px 10px; border-radius: 8px; font-size: 12.5px; overflow-wrap: anywhere; color: var(--dsw-alias-state-error-primary, #d92d20); border: 1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary, #d92d20) 35%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #d92d20) 8%, transparent); }',
      '.dshbb-empty { padding: 18px; border: 1px dashed var(--dsw-alias-border-l2, color-mix(in srgb, currentColor 24%, transparent)); border-radius: 10px; font-size: 12.5px; text-align: center; color: var(--dsw-alias-label-secondary, color-mix(in srgb, currentColor 70%, transparent)); }',
      '.dshbb-list { display: flex; flex-direction: column; gap: 10px; }',
      '.dshbb-card { display: flex; flex-direction: column; gap: 9px; padding: 12px 14px; border: 1px solid var(--dsw-alias-border-l1, color-mix(in srgb, currentColor 14%, transparent)); border-radius: 12px; background: var(--dsw-alias-bg-layer-1, transparent); }',
      '.dshbb-card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; flex-wrap: wrap; }',
      '.dshbb-card-title { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; min-width: 0; }',
      '.dshbb-title { font-size: 14px; font-weight: 650; overflow-wrap: anywhere; }',
      '.dshbb-created { font-size: 11.5px; color: var(--dsw-alias-label-secondary, color-mix(in srgb, currentColor 65%, transparent)); }',
      '.dshbb-actions { display: flex; gap: 6px; flex-wrap: wrap; }',
      '.dshbb-path { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 12px; color: var(--dsw-alias-label-secondary, color-mix(in srgb, currentColor 65%, transparent)); }',
      '.dshbb-code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11.5px; padding: 2px 6px; border-radius: 6px; background: color-mix(in srgb, currentColor 7%, transparent); color: var(--dsw-alias-label-primary, inherit); overflow-wrap: anywhere; }',
      '.dshbb-members { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 12px; }',
      '.dshbb-members-label { font-size: 12px; color: var(--dsw-alias-label-secondary, color-mix(in srgb, currentColor 65%, transparent)); }',
      '.dshbb-chip { display: inline-flex; align-items: center; gap: 5px; max-width: 100%; padding: 2px 4px 2px 8px; border: 1px solid var(--dsw-alias-border-l2, color-mix(in srgb, currentColor 20%, transparent)); border-radius: 999px; background: color-mix(in srgb, currentColor 4%, transparent); }',
      '.dshbb-dot { width: 6px; height: 6px; flex: none; border-radius: 50%; background: var(--dsw-alias-state-warning-primary, #d99a2b); }',
      '.dshbb-dot-ok { background: var(--dsw-alias-state-success-primary, #1f9d55); }',
      '.dshbb-chip-label { max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; }',
      '.dshbb-chip-state { font-size: 10.5px; white-space: nowrap; color: var(--dsw-alias-label-secondary, color-mix(in srgb, currentColor 65%, transparent)); }',
      '.dshbb-chip-x { padding: 2px 5px; font-size: 14px; line-height: 1; color: inherit; opacity: .65; background: transparent; border: 0; border-radius: 50%; cursor: pointer; }',
      '.dshbb-chip-x:hover:not(:disabled) { opacity: 1; background: color-mix(in srgb, currentColor 10%, transparent); }',
      '.dshbb-chip-x:disabled { opacity: .35; cursor: default; }',
      '.dshbb-picker { display: flex; flex-direction: column; gap: 8px; padding: 10px; border: 1px solid var(--dsw-alias-border-l1, color-mix(in srgb, currentColor 14%, transparent)); border-radius: 10px; background: var(--dsw-alias-bg-layer-2, color-mix(in srgb, currentColor 3%, transparent)); }',
      '.dshbb-picker-head { font-size: 12.5px; font-weight: 600; }',
      '.dshbb-create-session { display: flex; flex-direction: column; gap: 6px; padding: 8px 10px; border: 1px dashed var(--dsw-alias-border-l2, color-mix(in srgb, currentColor 20%, transparent)); border-radius: 8px; background: color-mix(in srgb, currentColor 3%, transparent); }',
      '.dshbb-subhead { font-size: 12px; font-weight: 600; }',
      '.dshbb-new-session { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.3fr) auto; gap: 8px; align-items: center; }',
      '.dshbb-select { flex: none; width: 100%; cursor: pointer; }',
      '.dshbb-picker-divider { display: flex; align-items: center; gap: 8px; font-size: 11.5px; color: var(--dsw-alias-label-secondary, color-mix(in srgb, currentColor 65%, transparent)); }',
      '.dshbb-picker-divider::before, .dshbb-picker-divider::after { content: ""; flex: 1; height: 1px; background: color-mix(in srgb, currentColor 12%, transparent); }',
      '.dshbb-session-list { display: flex; flex-direction: column; gap: 2px; max-height: 190px; overflow-y: auto; }',
      '.dshbb-session { display: flex; align-items: center; gap: 8px; padding: 4px 6px; border-radius: 6px; font-size: 12.5px; cursor: pointer; }',
      '.dshbb-session:hover { background: color-mix(in srgb, currentColor 6%, transparent); }',
      '.dshbb-session-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.dshbb-session-id { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 10.5px; white-space: nowrap; color: var(--dsw-alias-label-secondary, color-mix(in srgb, currentColor 65%, transparent)); }',
      '.dshbb-tag { flex: none; padding: 1px 6px; border-radius: 999px; font-size: 10.5px; background: color-mix(in srgb, currentColor 10%, transparent); }',
      '.dshbb-picker-foot { display: flex; justify-content: flex-end; gap: 8px; }',
      '.dshbb-content { display: flex; flex-direction: column; gap: 6px; }',
      '.dshbb-content-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }',
      '.dshbb-messages { display: flex; flex-direction: column; gap: 8px; max-height: 460px; overflow-y: auto; padding-right: 2px; }',
      '.dshbb-msg { flex: none; padding: 10px 12px; border: 1px solid var(--dsw-alias-border-l1, color-mix(in srgb, currentColor 12%, transparent)); border-radius: 10px; background: var(--dsw-alias-bg-layer-2, color-mix(in srgb, currentColor 2.5%, transparent)); }',
      '.dshbb-msg-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }',
      '.dshbb-msg-sender { min-width: 0; font-size: 12.5px; font-weight: 650; overflow-wrap: anywhere; }',
      '.dshbb-msg-time { flex: none; font-size: 11px; white-space: nowrap; color: var(--dsw-alias-label-secondary, color-mix(in srgb, currentColor 65%, transparent)); }',
      '.dshbb-msg-body { min-width: 0; padding-top: 6px; }',
      '.dshbb-msg-section { display: grid; grid-template-columns: 64px minmax(0, 1fr); gap: 10px; align-items: start; margin-top: 7px; padding-top: 7px; border-top: 1px dashed color-mix(in srgb, currentColor 12%, transparent); }',
      '.dshbb-msg-label { padding-top: 2px; font-size: 11px; font-weight: 650; line-height: 1.4; white-space: nowrap; color: var(--dsw-alias-label-secondary, color-mix(in srgb, currentColor 65%, transparent)); }',
      '.dshbb-md { min-width: 0; font-size: 12.5px; line-height: 1.55; overflow-wrap: anywhere; }',
      '.dshbb-md-fallback { margin: 0; white-space: pre-wrap; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; line-height: 1.5; }',
      '.dshbb-none { font-size: 12px; color: var(--dsw-alias-label-secondary, color-mix(in srgb, currentColor 60%, transparent)); }',
      '.dshbb-confirm { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; padding: 8px 10px; border-radius: 8px; font-size: 12.5px; border: 1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary, #d92d20) 30%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #d92d20) 7%, transparent); }',
    ].join('\n')

    function shortId(id) {
      const text = String(id)
      if (text.length <= 26) return text
      return `${text.slice(0, 16)}…${text.slice(-6)}`
    }

    function formatTime(value) {
      if (typeof value !== 'string' || value === '') return ''
      const date = new Date(value)
      if (Number.isNaN(date.getTime())) return ''
      try {
        return date.toLocaleString()
      } catch {
        return value
      }
    }

    function formatBytes(size) {
      const value = Number(size)
      if (!Number.isFinite(value) || value < 0) return ''
      if (value < 1024) return `${value} B`
      if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
      return `${(value / 1024 / 1024).toFixed(1)} MB`
    }

    // The fixed four sections written by `bulletin_board_post` (see
    // lib/core.js formatPostBody). Legacy free-form messages still render as
    // one Markdown body.
    const SECTION_DEFS = [
      { title: '状态', key: 'status', labelKey: 'secStatus' },
      { title: '改动文件', key: 'files', labelKey: 'secFiles' },
      { title: '测试', key: 'tests', labelKey: 'secTests' },
      { title: '待决问题', key: 'questions', labelKey: 'secQuestions' },
    ]

    // `## <session id> @ <timestamp>` is the header written by appendMessage.
    const MESSAGE_HEADER_RE = /^##\s+(\S+)\s+@\s+(\S+)\s*$/

    /**
     * Split one board file into its optional unlabelled preamble and the
     * messages written by appendMessage. Never throws on hand-edited content.
     */
    function parseBoardContent(content) {
      const text = typeof content === 'string' ? content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n') : ''
      const preambleLines = []
      const messages = []
      let current = null
      for (const line of text.split('\n')) {
        const match = MESSAGE_HEADER_RE.exec(line)
        if (match) {
          current = { sessionId: match[1], timestamp: match[2], bodyLines: [] }
          messages.push(current)
        } else if (current) {
          current.bodyLines.push(line)
        } else {
          preambleLines.push(line)
        }
      }
      const preamble = preambleLines
        .join('\n')
        .replace(/^\s*#\s+[^\n]*\n?/, '')
        .trim()
      return {
        preamble,
        messages: messages.map(message => ({
          sessionId: message.sessionId,
          timestamp: message.timestamp,
          body: message.bodyLines.join('\n').trim(),
        })),
      }
    }

    /**
     * Recognize the fixed four-section body. Returns sections in canonical
     * order when all four headings are present with no leading content;
     * anything else is treated as a legacy free-form message (null).
     */
    function parseMessageSections(body) {
      if (typeof body !== 'string' || body.trim() === '') return null
      const lines = body.replace(/\r\n?/g, '\n').split('\n')
      const found = new Map()
      let currentKey = null
      let currentLines = null
      for (const line of lines) {
        const heading = /^###\s+(.+?)\s*$/.exec(line)
        const def = heading ? SECTION_DEFS.find(item => item.title === heading[1]) : undefined
        if (def) {
          currentKey = def.key
          currentLines = []
          found.set(currentKey, currentLines)
          continue
        }
        if (currentKey === null) {
          if (line.trim() !== '') return null
          continue
        }
        currentLines.push(line)
      }
      if (found.size !== SECTION_DEFS.length) return null
      return SECTION_DEFS.map(def => ({
        key: def.key,
        title: def.title,
        labelKey: def.labelKey,
        body: (found.get(def.key) || []).join('\n').trim(),
      }))
    }

    /**
     * Create one session in a workspace and pin the requested title. This is
     * the same two-step path the workspace UI uses: `sessions.create()` has no
     * title parameter, while `session.rename()` sets the durable user title.
     * @param {any} sessions - Client sessions service.
     * @param {unknown} workspaceId - target workspace id.
     * @param {unknown} rawName - requested session name.
     * @returns {Promise<string>} the new session id.
     */
    async function createNamedSession(sessions, workspaceId, rawName) {
      const name = typeof rawName === 'string' ? rawName.trim() : ''
      if (typeof workspaceId !== 'string' || workspaceId === '') {
        const error = new Error('workspace is required')
        error.code = 'workspace-required'
        throw error
      }
      if (name === '') {
        const error = new Error('session name is required')
        error.code = 'session-name-required'
        throw error
      }
      if (!sessions || typeof sessions.create !== 'function' || typeof sessions.using !== 'function') {
        const error = new Error('session creation is unavailable')
        error.code = 'sessions-unavailable'
        throw error
      }
      const sessionId = await sessions.create({ workspaceId })
      if (typeof sessionId !== 'string' || sessionId === '') {
        const error = new Error('session creation returned no session id')
        error.code = 'session-create-failed'
        throw error
      }
      const renamed = await sessions.using(
        sessionId,
        { source: 'bulletinBoard' },
        reference => reference.binding.session.rename(name),
      )
      if (!renamed || renamed.ok !== true) {
        const failure = renamed && renamed.error && typeof renamed.error === 'object' ? renamed.error : {}
        const error = new Error(
          typeof failure.message === 'string' && failure.message !== '' ? failure.message : 'session rename failed',
        )
        if (typeof failure.code === 'string' && failure.code !== '') error.code = failure.code
        throw error
      }
      return sessionId
    }

    // Service dependencies: slots + locale + connection (RPC) + sessions
    // (session list/creation) + workspaces (target of a new session).
    const inject = ['slots', 'locale', 'connection', 'sessions', 'workspaces']

    function apply(ctx) {
      const locale = ctx.locale ?? (typeof ctx.get === 'function' ? ctx.get('locale') : undefined)
      const connection = ctx.connection ?? (typeof ctx.get === 'function' ? ctx.get('connection') : undefined)
      const sessions = ctx.sessions ?? (typeof ctx.get === 'function' ? ctx.get('sessions') : undefined)
      const workspaces = ctx.workspaces ?? (typeof ctx.get === 'function' ? ctx.get('workspaces') : undefined)

      const fallback = (key, vars) => {
        let text = zh[key] ?? key
        if (vars && typeof text === 'string') {
          for (const name of Object.keys(vars)) text = text.replaceAll(`{${name}}`, String(vars[name]))
        }
        return text
      }
      let translate = null
      try {
        if (locale && typeof locale.bind === 'function') translate = locale.bind(NS)
      } catch {
        translate = null
      }
      const t = (key, vars) => {
        try {
          if (translate) {
            const value = vars === undefined ? translate(key) : translate(key, vars)
            if (typeof value === 'string' && value !== '') return value
          }
        } catch {
          // Fall back to the bundled Chinese dictionary.
        }
        return fallback(key, vars)
      }
      const describeError = (err) => {
        const failure = err && err.rpcError && typeof err.rpcError === 'object' ? err.rpcError : err
        const code = failure && typeof failure.code === 'string' ? failure.code : undefined
        if (code !== undefined && ERROR_KEYS[code]) return t(ERROR_KEYS[code])
        const message = err && err.message ? String(err.message) : ''
        return message !== '' ? message : t('errorGeneric')
      }

      function readSessionList() {
        try {
          const snap = sessions && sessions.list && typeof sessions.list.getSnapshot === 'function'
            ? sessions.list.getSnapshot()
            : undefined
          if (snap && typeof snap === 'object') return snap
        } catch {
          // A missing session list only limits the picker; boards still work.
        }
        return { ids: [], byId: {} }
      }

      function readWorkspaceList() {
        try {
          const snap = workspaces && workspaces.list && typeof workspaces.list.getSnapshot === 'function'
            ? workspaces.list.getSnapshot()
            : undefined
          if (snap && Array.isArray(snap.items)) return snap
        } catch {
          // A missing workspace list only disables creating sessions; boards still work.
        }
        return { items: [] }
      }

      function rpc(method, payload) {
        if (!connection || !connection.rpc || typeof connection.rpc.call !== 'function') {
          const error = new Error('connection service unavailable')
          error.code = 'rpc-unavailable'
          return Promise.reject(error)
        }
        return Promise.resolve(connection.rpc.call('/api', `${NS}/${method}`, payload || {})).then((result) => {
          if (!result || result.ok !== true) {
            const message = result && result.error && result.error.message ? result.error.message : 'request failed'
            const error = new Error(message)
            if (result && result.error && typeof result.error.code === 'string') error.code = result.error.code
            throw error
          }
          return result.value
        })
      }

      function BulletinBoardSection() {
        const [boards, setBoards] = useState([])
        const [loaded, setLoaded] = useState(false)
        const [refreshing, setRefreshing] = useState(false)
        const [error, setError] = useState('')
        const [title, setTitle] = useState('')
        const [titleError, setTitleError] = useState('')
        const [busy, setBusy] = useState('')
        const [sessionsSnap, setSessionsSnap] = useState(() => readSessionList())
        const [openContent, setOpenContent] = useState([])
        const [contents, setContents] = useState({})
        const [oldestFirst, setOldestFirst] = useState(false)
        const [picker, setPicker] = useState('')
        const [filter, setFilter] = useState('')
        const [picks, setPicks] = useState([])
        const [confirmDelete, setConfirmDelete] = useState('')
        const [workspacesSnap, setWorkspacesSnap] = useState(() => readWorkspaceList())
        const [newWorkspaceId, setNewWorkspaceId] = useState('')
        const [newSessionName, setNewSessionName] = useState('')
        const [pickerError, setPickerError] = useState('')

        const reload = useCallback(async () => {
          setRefreshing(true)
          try {
            const res = await rpc('list')
            setBoards(res && Array.isArray(res.boards) ? res.boards : [])
            setError('')
          } catch (err) {
            setError(describeError(err))
          } finally {
            setRefreshing(false)
            setLoaded(true)
          }
        }, [])

        useEffect(() => {
          void reload()
        }, [reload])

        useEffect(() => {
          const list = sessions && sessions.list
          if (!list || typeof list.subscribe !== 'function') return undefined
          const onChange = () => setSessionsSnap(readSessionList())
          onChange()
          return list.subscribe(onChange)
        }, [])

        useEffect(() => {
          const list = workspaces && workspaces.list
          if (!list || typeof list.subscribe !== 'function') return undefined
          const onChange = () => setWorkspacesSnap(readWorkspaceList())
          onChange()
          return list.subscribe(onChange)
        }, [])

        const allSessions = useMemo(() => {
          const byId = sessionsSnap && sessionsSnap.byId && typeof sessionsSnap.byId === 'object' ? sessionsSnap.byId : {}
          const ids = Array.isArray(sessionsSnap && sessionsSnap.ids) ? sessionsSnap.ids : Object.keys(byId)
          const rows = []
          const seen = new Set()
          for (const id of ids.concat(Object.keys(byId))) {
            if (typeof id !== 'string' || seen.has(id)) continue
            seen.add(id)
            const row = byId[id]
            if (!row) continue
            rows.push({
              id,
              title: typeof row.displayTitle === 'string' && row.displayTitle !== ''
                ? row.displayTitle
                : (typeof row.title === 'string' && row.title !== '' ? row.title : id),
              running: Boolean(row.running),
            })
          }
          return rows
        }, [sessionsSnap])

        const workspaceItems = useMemo(() => {
          const items = Array.isArray(workspacesSnap && workspacesSnap.items) ? workspacesSnap.items : []
          return items
            .filter(item => item && typeof item.workspaceId === 'string' && typeof item.path === 'string')
            .map(item => ({
              id: item.workspaceId,
              title: typeof item.title === 'string' && item.title !== '' ? item.title : item.path,
              path: item.path,
            }))
        }, [workspacesSnap])

        function labelOf(sessionId) {
          const byId = sessionsSnap && sessionsSnap.byId && typeof sessionsSnap.byId === 'object' ? sessionsSnap.byId : {}
          const row = byId[sessionId]
          if (row && typeof row.displayTitle === 'string' && row.displayTitle !== '') return row.displayTitle
          return shortId(sessionId)
        }

        async function onCreate(event) {
          if (event && typeof event.preventDefault === 'function') event.preventDefault()
          const value = title.trim()
          if (value === '') {
            setTitleError(t('titleRequired'))
            return
          }
          setTitleError('')
          setBusy('create')
          try {
            await rpc('create', { title: value })
            setTitle('')
            await reload()
          } catch (err) {
            setError(describeError(err))
          } finally {
            setBusy('')
          }
        }

        async function loadContent(board) {
          setBusy(`content:${board.id}`)
          try {
            const res = await rpc('read', { boardId: board.id })
            setContents(prev => ({ ...prev, [board.id]: res }))
            setError('')
          } catch (err) {
            setError(describeError(err))
          } finally {
            setBusy('')
          }
        }

        function toggleContent(board) {
          if (openContent.includes(board.id)) {
            setOpenContent(prev => prev.filter(id => id !== board.id))
            return
          }
          setOpenContent(prev => [...prev, board.id])
          void loadContent(board)
        }

        function togglePicker(board) {
          setPickerError('')
          setNewSessionName('')
          if (picker === board.id) {
            setPicker('')
            setFilter('')
            setPicks([])
            return
          }
          setPicker(board.id)
          setFilter('')
          setPicks([])
        }

        function togglePick(sessionId) {
          setPicks(prev => (prev.includes(sessionId) ? prev.filter(id => id !== sessionId) : [...prev, sessionId]))
        }

        async function bindSelected(board) {
          if (picks.length === 0) return
          setBusy(`bind:${board.id}`)
          setPickerError('')
          try {
            await rpc('bind', { boardId: board.id, sessionIds: picks })
            setPicks([])
            setFilter('')
            setPicker('')
            setError('')
            await reload()
          } catch (err) {
            setPickerError(describeError(err))
          } finally {
            setBusy('')
          }
        }

        async function createAndBindSession(board) {
          const chosen = workspaceItems.find(item => item.id === newWorkspaceId)
            || (workspaceItems.length === 1 ? workspaceItems[0] : undefined)
          setBusy(`create:${board.id}`)
          setPickerError('')
          try {
            const sessionId = await createNamedSession(sessions, chosen ? chosen.id : '', newSessionName)
            // DSH hides blank sessions in the sidebar, so wake the new
            // session with its join notice: the first turn makes it visible.
            await rpc('bind', { boardId: board.id, sessionIds: [sessionId], wakeNotices: true })
            setNewSessionName('')
            setPicks([])
            setFilter('')
            setPicker('')
            setError('')
            await reload()
          } catch (err) {
            setPickerError(describeError(err))
          } finally {
            setBusy('')
          }
        }

        async function unbindMember(board, sessionId) {
          setBusy(`unbind:${board.id}:${sessionId}`)
          try {
            await rpc('unbind', { boardId: board.id, sessionId })
            setError('')
            await reload()
          } catch (err) {
            setError(describeError(err))
          } finally {
            setBusy('')
          }
        }

        async function removeBoard(board) {
          setBusy(`delete:${board.id}`)
          try {
            await rpc('remove', { boardId: board.id })
            setConfirmDelete('')
            setOpenContent(prev => prev.filter(id => id !== board.id))
            setContents(prev => {
              const next = { ...prev }
              delete next[board.id]
              return next
            })
            if (picker === board.id) {
              setPicker('')
              setPicks([])
              setFilter('')
              setPickerError('')
              setNewSessionName('')
            }
            setError('')
            await reload()
          } catch (err) {
            setError(describeError(err))
          } finally {
            setBusy('')
          }
        }

        function memberChip(board, member) {
          const name = labelOf(member.sessionId)
          const pendingCount = Number.isInteger(member.pending) && member.pending > 0 ? member.pending : 0
          const joined = member.announced === true
          const chipTitle = !joined
            ? t('pending')
            : pendingCount > 0
              ? t('pendingRemindersTitle', { count: pendingCount })
              : t('notified')
          const stateLabel = !joined
            ? t('pendingShort')
            : pendingCount > 0
              ? t('pendingReminders', { count: pendingCount })
              : t('notifiedShort')
          return h('span', {
            key: member.sessionId,
            className: 'dshbb-chip',
            title: chipTitle,
          },
            h('span', { className: joined && pendingCount === 0 ? 'dshbb-dot dshbb-dot-ok' : 'dshbb-dot' }),
            h('span', { className: 'dshbb-chip-label' }, name),
            h('span', { className: 'dshbb-chip-state' }, stateLabel),
            h('button', {
              type: 'button',
              className: 'dshbb-chip-x',
              title: t('unbindNamed', { name }),
              'aria-label': t('unbindNamed', { name }),
              disabled: Boolean(busy),
              onClick: () => unbindMember(board, member.sessionId),
            }, '×'),
          )
        }

        function renderPicker(board) {
          const bound = new Set(board.members.map(member => member.sessionId))
          const needle = filter.trim().toLowerCase()
          const candidates = allSessions.filter((s) => {
            if (bound.has(s.id)) return false
            if (needle === '') return true
            return s.title.toLowerCase().includes(needle) || s.id.toLowerCase().includes(needle)
          })
          const binding = busy === `bind:${board.id}`
          const creating = busy === `create:${board.id}`
          const chosen = workspaceItems.find(item => item.id === newWorkspaceId)
            || (workspaceItems.length === 1 ? workspaceItems[0] : undefined)
          const canCreate = sessions && typeof sessions.create === 'function' && typeof sessions.using === 'function'
          return h('div', { className: 'dshbb-picker' },
            h('div', { className: 'dshbb-picker-head' }, t('bindTitle')),
            h('div', { className: 'dshbb-create-session' },
              h('div', { className: 'dshbb-subhead' }, t('createSessionTitle')),
              workspaceItems.length === 0
                ? h('div', { className: 'dshbb-muted' },
                    workspacesSnap && workspacesSnap.phase === 'pending' ? t('loadingWorkspaces') : t('noWorkspaces'))
                : h('div', { className: 'dshbb-new-session' },
                    h('select', {
                      className: 'dshbb-input dshbb-select',
                      value: chosen ? chosen.id : '',
                      'aria-label': t('createWorkspaceLabel'),
                      title: chosen ? chosen.path : t('createWorkspacePlaceholder'),
                      disabled: creating,
                      onChange: (event) => {
                        setNewWorkspaceId(event.target.value)
                        if (pickerError !== '') setPickerError('')
                      },
                    },
                      h('option', { value: '' }, t('createWorkspacePlaceholder')),
                      workspaceItems.map(item => h('option', {
                        key: item.id,
                        value: item.id,
                        title: item.path,
                      }, item.title)),
                    ),
                    h('input', {
                      className: 'dshbb-input',
                      type: 'text',
                      value: newSessionName,
                      placeholder: t('createNamePlaceholder'),
                      'aria-label': t('createNameLabel'),
                      disabled: creating,
                      onChange: (event) => {
                        setNewSessionName(event.target.value)
                        if (pickerError !== '') setPickerError('')
                      },
                      onKeyDown: (event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault()
                          void createAndBindSession(board)
                        }
                      },
                    }),
                    h('button', {
                      type: 'button',
                      className: 'dshbb-btn dshbb-primary',
                      disabled: creating || !canCreate || workspaceItems.length === 0,
                      onClick: () => { void createAndBindSession(board) },
                    }, creating ? t('creatingSession') : t('createAndBind')),
                  ),
              workspaceItems.length > 0
                ? h('div', { className: 'dshbb-muted' }, t('createSessionHint'))
                : null,
            ),
            pickerError === '' ? null : h('div', { className: 'dshbb-error' }, pickerError),
            h('div', { className: 'dshbb-picker-divider' }, h('span', null, t('bindExisting'))),
            h('input', {
              className: 'dshbb-input',
              type: 'search',
              value: filter,
              placeholder: t('bindFilter'),
              'aria-label': t('bindFilter'),
              onChange: event => setFilter(event.target.value),
            }),
            h('div', { className: 'dshbb-session-list' },
              candidates.length === 0
                ? h('div', { className: 'dshbb-muted' },
                    allSessions.length > 0
                      ? t('noBindable')
                      : (sessionsSnap && sessionsSnap.phase === 'pending' ? t('loadingSessions') : t('noSessions')))
                : candidates.map(session => h('label', { key: session.id, className: 'dshbb-session' },
                  h('input', {
                    type: 'checkbox',
                    checked: picks.includes(session.id),
                    onChange: () => togglePick(session.id),
                  }),
                  h('span', { className: 'dshbb-session-title' }, session.title),
                  session.running ? h('span', { className: 'dshbb-tag' }, t('running')) : null,
                  h('span', { className: 'dshbb-session-id', title: session.id }, shortId(session.id)),
                )),
            ),
            h('div', { className: 'dshbb-picker-foot' },
              h('button', { type: 'button', className: 'dshbb-btn', onClick: () => togglePicker(board) }, t('cancel')),
              h('button', {
                type: 'button',
                className: 'dshbb-btn dshbb-primary',
                disabled: picks.length === 0 || binding,
                onClick: () => bindSelected(board),
              }, binding ? t('binding') : t('bindSelected', { count: picks.length })),
            ),
          )
        }

        const markdownLabels = {
          code: {
            copyLabel: t('mdCopy'),
            copiedLabel: t('mdCopied'),
            toolbarLabels: {
              codeLabel: t('mdCode'),
              wrapLabel: t('mdWrap'),
              unwrapLabel: t('mdUnwrap'),
            },
          },
          footnotes: t('mdFootnotes'),
        }

        function renderMarkdown(text, key) {
          if (MarkdownText) {
            return h('div', { key, className: 'dshbb-md' },
              h(MarkdownText, { text, labels: markdownLabels, variant: 'compact' }))
          }
          return h('pre', { key, className: 'dshbb-md dshbb-md-fallback' }, text)
        }

        function renderMessageBody(body) {
          const sections = parseMessageSections(body)
          if (sections === null) {
            return h('div', { className: 'dshbb-msg-body' }, renderMarkdown(body === '' ? t('none') : body))
          }
          return h('div', { className: 'dshbb-msg-body' }, sections.map(section => {
            const empty = section.body === '' || section.body === '无' || section.body === 'None'
            return h('div', { key: section.key, className: 'dshbb-msg-section' },
              h('div', { className: 'dshbb-msg-label' }, t(section.labelKey)),
              empty ? h('span', { className: 'dshbb-none' }, t('none')) : renderMarkdown(section.body, section.key),
            )
          }))
        }

        function renderMessage(message, index) {
          return h('article', {
            key: `${message.timestamp}-${index}`,
            className: 'dshbb-msg',
          },
            h('div', { className: 'dshbb-msg-head' },
              h('span', { className: 'dshbb-msg-sender', title: message.sessionId }, labelOf(message.sessionId)),
              message.timestamp === '' ? null : h('span', { className: 'dshbb-msg-time' }, formatTime(message.timestamp)),
            ),
            renderMessageBody(message.body),
          )
        }

        function renderPreamble(text) {
          return h('article', { key: 'preamble', className: 'dshbb-msg' },
            h('div', { className: 'dshbb-msg-head' },
              h('span', { className: 'dshbb-msg-sender' }, t('msgPreamble')),
            ),
            renderMessageBody(text),
          )
        }

        function renderContent(board) {
          const data = contents[board.id]
          const loading = busy === `content:${board.id}`
          const parsed = data !== undefined && data.exists !== false ? parseBoardContent(data.content) : null
          const entries = []
          if (parsed !== null) {
            if (parsed.preamble !== '') entries.push(renderPreamble(parsed.preamble))
            parsed.messages.forEach((message, index) => entries.push(renderMessage(message, index)))
          }
          const ordered = oldestFirst ? entries : entries.slice().reverse()
          const meta = []
          if (data && typeof data.size === 'number') meta.push(formatBytes(data.size))
          if (entries.length > 0) meta.push(t('messagesCount', { count: entries.length }))
          const hasContent = data !== undefined && data.exists !== false && entries.length > 0
          return h('div', { className: 'dshbb-content' },
            h('div', { className: 'dshbb-content-head' },
              h('span', { className: 'dshbb-muted' }, meta.join(' · ')),
              h('div', { className: 'dshbb-actions' },
                hasContent && entries.length > 1
                  ? h('button', {
                      type: 'button',
                      className: 'dshbb-btn dshbb-small',
                      title: t('orderToggle'),
                      onClick: () => setOldestFirst(value => !value),
                    }, oldestFirst ? t('orderOldest') : t('orderNewest'))
                  : null,
                h('button', {
                  type: 'button',
                  className: 'dshbb-btn dshbb-small',
                  disabled: loading,
                  onClick: () => loadContent(board),
                }, loading ? t('loadingContent') : t('refreshContent')),
              ),
            ),
            data === undefined
              ? h('div', { className: 'dshbb-muted' }, t('loadingContent'))
              : data.exists === false
                ? h('div', { className: 'dshbb-error' }, t('contentMissingNamed', { path: data.path }))
                : entries.length === 0
                  ? h('div', { className: 'dshbb-muted' }, t('contentEmpty'))
                  : h('div', { className: 'dshbb-messages' }, ordered),
            data && data.truncated
              ? h('div', { className: 'dshbb-muted' }, t('truncated', { chars: data.content.length }))
              : null,
          )
        }

        function renderBoard(board) {
          const open = openContent.includes(board.id)
          const pickerOpen = picker === board.id
          const confirming = confirmDelete === board.id
          const deleting = busy === `delete:${board.id}`
          return h('div', { key: board.id, className: 'dshbb-card' },
            h('div', { className: 'dshbb-card-head' },
              h('div', { className: 'dshbb-card-title' },
                h('span', { className: 'dshbb-title' }, board.title),
                h('span', { className: 'dshbb-created' }, formatTime(board.createdAt)),
              ),
              h('div', { className: 'dshbb-actions' },
                h('button', {
                  type: 'button',
                  className: 'dshbb-btn dshbb-small',
                  'aria-expanded': open ? 'true' : 'false',
                  onClick: () => toggleContent(board),
                }, open ? t('hideContent') : t('viewContent')),
                h('button', {
                  type: 'button',
                  className: 'dshbb-btn dshbb-small',
                  'aria-expanded': pickerOpen ? 'true' : 'false',
                  onClick: () => togglePicker(board),
                }, pickerOpen ? t('bindClose') : t('bind')),
                h('button', {
                  type: 'button',
                  className: 'dshbb-btn dshbb-small dshbb-danger',
                  disabled: deleting,
                  onClick: () => setConfirmDelete(confirming ? '' : board.id),
                }, t('delete')),
              ),
            ),
            h('div', { className: 'dshbb-path' },
              h('span', { className: 'dshbb-members-label' }, t('path')),
              h('code', { className: 'dshbb-code' }, board.path),
            ),
            h('div', { className: 'dshbb-members' },
              h('span', { className: 'dshbb-members-label' }, t('members')),
              board.members.length === 0
                ? h('span', { className: 'dshbb-muted' }, t('noMembers'))
                : board.members.map(member => memberChip(board, member)),
            ),
            pickerOpen ? renderPicker(board) : null,
            open ? renderContent(board) : null,
            confirming
              ? h('div', { className: 'dshbb-confirm' },
                  h('span', null, t('deleteConfirm')),
                  h('div', { className: 'dshbb-actions' },
                    h('button', {
                      type: 'button',
                      className: 'dshbb-btn dshbb-small',
                      onClick: () => setConfirmDelete(''),
                    }, t('cancel')),
                    h('button', {
                      type: 'button',
                      className: 'dshbb-btn dshbb-small dshbb-danger-solid',
                      disabled: deleting,
                      onClick: () => removeBoard(board),
                    }, deleting ? t('deleting') : t('confirmDelete')),
                  ),
                )
              : null,
          )
        }

        return h('div', { className: 'dshbb-section' },
          h('div', { className: 'dshbb-head' },
            h('div', null,
              h('h2', { className: 'dshbb-h' }, t('title')),
              h('p', { className: 'dshbb-intro' }, t('intro')),
            ),
            h('button', {
              type: 'button',
              className: 'dshbb-btn',
              disabled: refreshing,
              onClick: () => { void reload() },
            }, t('refreshList')),
          ),
          h('form', { className: 'dshbb-create', onSubmit: onCreate },
            h('input', {
              className: 'dshbb-input',
              type: 'text',
              value: title,
              maxLength: 60,
              placeholder: t('newPlaceholder'),
              'aria-label': t('newLabel'),
              onChange: (event) => {
                setTitle(event.target.value)
                if (titleError !== '') setTitleError('')
              },
            }),
            h('button', {
              type: 'submit',
              className: 'dshbb-btn dshbb-primary',
              disabled: busy === 'create',
            }, busy === 'create' ? t('creating') : t('create')),
          ),
          titleError ? h('div', { className: 'dshbb-error' }, titleError) : null,
          error ? h('div', { className: 'dshbb-error', role: 'alert' }, error) : null,
          !loaded
            ? h('div', { className: 'dshbb-muted' }, t('loading'))
            : boards.length === 0
              ? h('div', { className: 'dshbb-empty' }, t('empty'))
              : h('div', { className: 'dshbb-list' }, boards.map(board => renderBoard(board))),
        )
      }

      if (locale && typeof locale.register === 'function') {
        ctx.effect(() => locale.register(NS, { zh, en }), `${NS}: locale`)
      }
      ctx.effect(() => {
        const style = document.createElement('style')
        style.setAttribute('data-dsh-plugin', NS)
        style.textContent = CSS_TEXT
        document.head.appendChild(style)
        return () => { style.remove() }
      }, `${NS}: styles`)

      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: 'bulletin-board',
        order: 31,
        label: () => t('nav'),
        locale: NS,
      }, BulletinBoardSection))
    }

    return { inject, apply, __test: { parseBoardContent, parseMessageSections, createNamedSession } }
  },
})
