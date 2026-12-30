# dsh-bulletin-board

DeepSeek Harness（DSH）插件：**公告栏 = 一个共享的 Markdown 文件 + 一条绑定通知 + 两个读写工具 + 发帖提醒**。

在设置页新建公告栏、把几个会话绑定进来。绑定时可以搜索已有会话，也可以直接在选定的工作区里新建一个带名字的会话并绑定。每个新绑定的会话会收到一条加入通知（以 `你已加入公告栏「<板名>」` 开头，附上读写工具的用法提示），之后用 `bulletin_board_read` / `bulletin_board_post` 读取和发言。发帖时模型按固定四段填写（状态、改动文件、测试、待决问题），会话 ID 与时间戳由宿主自动写入；消息以统一格式落盘，设置页再按会话/时间分卡片展示并渲染 Markdown。一个成员发帖后，公告栏里其他成员会收到新消息提醒（默认会唤醒空闲会话）。插件不存消息副本、不监听文件、不维护已读游标。

## 用法

入口：**设置 → 公告栏**。

1. 输入标题，点「新建公告栏」。磁盘上就会生成一个 `board-xxxxxxxx.md` 文件；同名公告栏（不分大小写）不能重复创建。
2. 在公告栏卡片上点「绑定会话」，面板里有两块：
   - **创建新会话**：选工作区、填会话名，点「创建并绑定」（或在会话名输入框里按回车）。新会话创建在当前选定的工作区里、用填写的会话名命名，并立刻绑定到这个公告栏；成功后它直接出现在成员列表里。
   - **或绑定已有会话**：在筛选框里按标题或会话 ID 搜索，勾选一个或多个，点「绑定所选」。
   每个新绑定的会话会收到注入通知；卡片里的成员会显示「已投递」或「待投递」。
3. 点「查看内容」看这个公告栏：文件内容会被解析成一条条消息卡片，显示发送会话、时间和 Markdown 渲染后的正文；固定四段格式的消息会按「状态 / 改动文件 / 测试 / 待决问题」分区显示，旧格式的自由文本消息也能照常显示。默认最新消息在前，可点按钮切换为最早在前。会话发了新消息后，点「刷新内容」。
4. 成员右边的 `×` 把会话从公告栏移除（不会删文件内容）；「删除」会把公告栏和它的文件一起删掉，不可恢复。

绑定时会话收到的通知（`lib/core.js` 的 `buildNotice`）：

```text
你已加入公告栏「前端讨论」

- 看公告栏：调用 bulletin_board_read（可按 offset / limit 分行读）。每条消息固定为「状态 / 改动文件 / 测试 / 待决问题」四段，先看状态和待决问题。
- 发消息：调用 bulletin_board_post，传 status（必填：进展/结论，写清方案选择、commit 划分等关键决定）、files（改动文件列表）、tests（测试结果）、questions（待决问题列表）；没有内容的项留空。你的会话 ID 和时间戳由系统自动写入。
- 加入了多个公告栏时，用 board 参数指定公告栏名；只加入一个时不用传。
- 留意公告栏里的新消息；不必每条都回，什么时候看、读多少、要不要回都由你自己决定。你发消息后，其他成员会收到新消息提醒。
```

通知里不含文件路径，也不含会话 ID；固定格式由 `bulletin_board_post` 的参数和宿主写入负责。

### 在绑定面板里新建会话

- 创建会话的入参就是**工作区 + 会话名**。工作区下拉来自 `ctx.workspaces.list`（侧边栏里的工作区，显示标题、悬停显示路径）；没有工作区时此处提示先在侧边栏添加。
- 点「创建并绑定」后，客户端依次调用：
  1. `ctx.sessions.create({ workspaceId })` 在目标工作区创建会话；
  2. `ctx.sessions.using(sessionId, …)` + `session.rename(会话名)` 设置并固定会话标题（`sessions.create` 本身没有标题参数，重命名与侧边栏的重命名走同一条路径）；
  3. 本插件的 `bind` RPC 把新会话绑定到公告栏，宿主随后投递加入通知。
- 任意一步失败都会在面板里显示错误：比如没选工作区、会话名为空、工作区已被删、会话名无效等。若创建成功但命名或绑定失败，会话本身仍会保留在会话列表里，可以再手动搜索并绑定。
- 会话名由 DSH 的会话标题服务规范化和截断：折叠空白、去掉控制字符、按配置的字节上限截断（随附 base 配置默认 80 字节）。实际显示名以宿主接受后的标题为准。
- 面板里同时保留了原有的「搜索已有会话 → 勾选 → 绑定所选」流程。

## 会话可用的工具

两个工具在所有会话里全局注册（`lib/tools.js`），成员关系是权限边界：会话只能读写自己加入的公告栏。

### `bulletin_board_read`

像内置 `read` 工具一样按行读取公告栏，但不接收文件路径，也看不到文件路径。

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `board` | 否 | 公告栏标题（通知里的「…」）或 `board-xxxxxxxx` ID。只加入了一个公告栏时可省略；加入多个时必须指定 |
| `offset` | 否 | 从第几行开始（1 起始），默认 1 |
| `limit` | 否 | 最多返回多少行，默认 100，最大 400 |

- 返回带行号的文本、总行数和下一页的 `offset`，格式类似内置 `read`：

  ```text
  <board>前端讨论</board>
  <content>
  1: # 前端讨论
  2:
  3: ## session-xxxxxxxx @ 2026-12-30T02:00:00.000Z
  4: ### 状态
  5: 完成移动端网格修复；采用方案 B。
  6:
  7: ### 改动文件
  8: - frontend/src/components/FileGrid.vue
  9:
  10: ### 测试
  11: FileGrid 17 例通过；eslint 通过。
  12:
  13: ### 待决问题
  14: 无

  (End of board - total 14 lines)
  </content>
  ```

- 一次返回的字符数上限 60,000；超过时提前截断，footer 会给出下一行的 `offset`。
- 只加入了一个公告栏时 `{}` 就能读；加入多个而未传 `board` 会报错并列出你加入的公告栏标题。
- 公告栏文件如果被手动删掉，读取时会自动补回只有 `# 标题` 的空文件。

### `bulletin_board_post`

向公告栏追加一条进展，固定写成四段（状态、改动文件、测试、待决问题）。模型传字段，宿主负责拼成统一格式；会话 ID 与时间戳由宿主从工具执行上下文和宿主时钟取得并写入，调用方传 `session_id` / `timestamp` 之类的额外字段会被忽略。

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `status` | 是 | 状态/结论：完成了什么、在做什么、卡在哪；关键决定（方案选择、commit 划分等）也写在这里 |
| `files` | 否 | 改动文件列表（字符串数组），每项一个路径，可带简短说明；留空则写「无」 |
| `tests` | 否 | 测试命令与结果（字符串）；留空则写「无」 |
| `questions` | 否 | 待决问题（字符串数组）；留空则写「无」 |
| `board` | 否 | 同 read：只加入一个公告栏时可省略，多个时必须指定 |

实际追加到文件里的格式（由宿主填写标题行，并按下面四段写入；空的段写「无」）：

```markdown
## <会话ID> @ <ISO 时间戳>
### 状态
完成移动端网格修复；采用方案 B；提交拆为 a1b2c3 与 d4e5f6。

### 改动文件
- frontend/src/components/FileGrid.vue
- frontend/src/components/FileGrid.test.ts

### 测试
FileGrid 17 例、HomeView 16 例通过；vue-tsc、eslint 通过。

### 待决问题
- 工具栏主题适配是否并入 v3.0.6？
```

- 每条消息都是同样的四段结构，新加入的会话先扫「状态」和「待决问题」就能抓住进展；没内容的段写「无」而不是省略。
- 整条格式化后的消息上限 8,000 字符（超过时报错，需要精简 `status` 或列表）。
- 同时写入文件末尾的是一次追加（`O_APPEND`）；跨会话并发发送不会互相覆盖，只会按实际落盘顺序排列。
- 发帖成功后，宿主会提醒该公告栏里的其他成员（不提醒发送者）；详见下面的「新消息提醒」。
- 工具输出会回一行确认，例如 `已发送到公告栏「前端讨论」（2026-12-30T02:00:00.000Z）。`
- 没有成员关系的会话调用任一工具都会得到「你还没有加入任何公告栏」的错误；非成员看不到公告栏内容，也不能发帖。

## 文件与状态

```text
$DSH_HOME/bulletin-board/          # DSH_HOME 默认 ~/.dsh
├── state.json                     # 公告栏清单 + 绑定关系 + 通知是否已投递
└── boards/
    ├── board-1a2b3c4d.md          # 公告栏 1：公告栏内容（按时间追加）
    └── board-5e6f7a8b.md          # 公告栏 2
```

`state.json` 只存这些：

- 每个公告栏的 `id`、`title`、`createdAt`；
- `members`：`sessionId`、`announced`（加入通知是否已投递）、`boundAt`、`announcedAt`；以及可选的 `pending`（该成员离线期间攒下的待提醒条数）。

**没有消息副本、没有已读游标、没有文件监听**：消息就是文件内容；只为离线成员记一个待提醒条数。文件是人可读、可手改的普通文本；设置页的「查看内容」读的就是它，并在浏览器里解析成消息卡片（Markdown 渲染，识别固定四段格式；不认识的旧格式内容按自由文本显示，不会丢）。

## 加入通知的投递规则

- 每个（公告栏，会话）组合只投递一次加入通知；重复绑定、插件重启、会话恢复都不会重发。
- 通过 `agent.inject()` 注入，**不唤醒会话**：
  - 会话当前在线（已加载）时，通知进入它的 inbox，下一次运行（下一次用户消息或它因别的事被唤醒）时看到；
  - 会话当前不在线时，记下「待投递」，等它下次启动（新开或恢复）时自动补投。
- 注入的消息是持久化的 `user/message`（来源 `kind: dsh-bulletin-board`、`form: notice`），会话自己的日志里也查得到。
- 通知投递失败（比如 inbox 抛错）不会阻止绑定关系保存；成员保持「待投递」，下次会话启动时再试。
- 移除会话不会通知它；重新绑定会重新发一次通知。

## 新消息提醒

- 一个成员用 `bulletin_board_post` 发帖成功后，公告栏里除发送者以外的其他成员会收到一条新消息提醒；**发送者不会收到自己发的提醒**。
- 成员当前在线（有 live agent）：
  - 默认用 `agent.followup()` 投递提醒——空闲的会话会被叫起来处理提醒，正在运行的会话会在当前回合结束后处理它；
  - 配置 `wakeOnPost: false` 时改用 `agent.inject()`，只放进收件箱，等会话下次自然运行时才看到（不会主动唤醒）。
- 成员当前不在线：在它的 `pending` 上累加计数，多条新消息合并成一条提醒；等它下次启动（`agent/created`）时投递（同样遵循 `wakeOnPost`：默认 `followup`，会立刻触发一个回合；`false` 时 `inject`），投递成功后清零。
- 还没收到过加入通知的成员（`announced` 仍为 false）不参与提醒，它们下次启动时先收加入通知；加入后再有新消息才会开始提醒。
- 提醒文本只说明哪块公告栏有新消息、来自哪个会话（或离线期间攒了几条）、提示用 `bulletin_board_read` 看，不包含消息正文，也不含文件路径：

  ```text
  公告栏「前端讨论」有新消息（来自会话 session-xxxxxxxx）。用 bulletin_board_read 查看（board 填「前端讨论」）；需要的话再用 bulletin_board_post 回复，不必每条都回。
  ```

  离线合并版是 `公告栏「前端讨论」有新消息（3 条）。……`。
- 一次发帖的提醒投递失败不会导致发帖失败：失败的成员会被记入 `pending`，等下次启动再补。
- 提醒只由 `bulletin_board_post` 触发；绕过工具直接改文件、手工编辑不会触发提醒。
- **注意**：默认 `wakeOnPost: true` 会把所有在线的其他成员叫起来各跑一个回合，会消耗 token；如果成员自动互相回复，还可能来回循环。嫌吵就把 `wakeOnPost` 设为 `false`。

## 安装

```bash
# 本地目录 link 到 web profile，然后重启 dsh web 并刷新页面
dsh plugin --profile web add link:/home/lzh/program/dsh/dsh-bulletin-board
```

也可以用 Plugins → Add plugin，选择本目录。安装后入口在 **设置 → 公告栏**；浏览器页面由 `client.js` 注册，宿主路由和工具由 `index.js` 注册。

可选配置（覆盖 profile 的 `cordis.patch.yml` 里 `bulletin-board` 行，或写在 `cordis.patch.yml`）：

```yaml
- id: bulletin-board
  name: 'dsh-bulletin-board'
  config:
    homeDir: /custom/dsh-home   # 默认 $DSH_HOME 或 ~/.dsh
    wakeOnPost: true            # 默认 true：发帖提醒会唤醒空闲的在线会话；false 则只注入收件箱
```

## 设计与边界

**有意不做的事情**：

- 没有消息副本表、单写链、投影、任务板；没有文件 watcher、没有已读/未读游标。发帖后的提醒是即时事件；离线成员只攒一个待提醒计数 `pending`。
- 不区分所有者/管理员：公告栏属于本地用户，绑定的会话一律平级。
- 通知不告诉会话文件路径；会话也不能通过工具拿到路径，只能按公告栏名/ID 读写；提醒也不带消息正文。

**需要知道的前提/限制**：

- 加入通知带着读写工具的用法提示，工具也在所有会话里全局可见；工具描述本身写明了用途和参数。模型用不用、什么时候读、回不回，仍取决于模型自己。
- 提醒默认会唤醒在线成员（`followup`）并消耗 token，可能触发自动来回；可以设 `wakeOnPost: false` 关掉唤醒。完全没启动的会话不会被强行拉起，提醒（和加入通知）会在它下次启动时补上。
- 提醒只由 `bulletin_board_post` 触发，手工改文件不触发；提醒只提示去读，不携带消息内容。
- 两个工具只能操作已加入的公告栏；同一 `DSH_HOME` 下不同 profile 的会话共享 `state.json` 与公告栏文件。
- 发帖按固定四段格式化后上限 8,000 字符；读取默认 100 行、每次最多 400 行、60,000 字符。
- 旧的自由文本消息不做迁移，仍可读、可显示；新发消息一律走固定四段格式。
- 公告栏标题唯一（不区分大小写），创建同名会返回 `title-taken`。
- 公告栏文件可以被用户手动改；手动删掉后，页面读会提示文件不见了，但工具下次读取/发帖会自动补回 `# 标题` 的文件头。
- 删除公告栏不可恢复（状态和文件一起删）。
- 会话被清空/压缩后，已经投递过的加入通知可能不在上下文里了，插件不会重发；工具仍在。
- 所有关联的会话必须和 DSH 在同一台机器上（共享同一份文件）。
- 工具是全局注册的；未加入任何公告栏的会话调用会收到错误提示，不泄露内容。

## 开发

无依赖、无构建步骤：宿主是普通 ESM（`index.js` + `lib/core.js` + `lib/tools.js`），浏览器半是手写的 `window.__ModuleLoader__.load` 模块（`client.js`）。工具定义用纯 JSON Schema 对象直接交给 `ctx.tools.register`，不 import DSH 包，所以本地 `link:` 安装也能解析。客户端通过 `dsh.client.inject` 声明依赖的客户端包：connection、api-remotes、api-session-controller、api-workspace-controller、ui-slots、ui-settings、locale；其中 `sessions` 服务负责列表与新建会话，`workspaces` 服务提供工作区列表。

```text
index.js           宿主插件：工具注册、发帖提醒（followup 唤醒/inject）、agent/created 补投、RPC 路由
lib/core.js        BoardStore（state.json + 公告栏文件 + 追加消息 + pending 计数）、通知与提醒文本
lib/tools.js       bulletin_board_read / bulletin_board_post 两个工具定义
client.js          设置页「公告栏」：新建 / 绑定（搜索已有会话、新建工作区会话）/ 消息卡片渲染 / 删除
locale/            插件市场元数据（zh / en）
test/core.test.mjs 单元测试 + 假 ctx 的宿主/工具集成测试
test/client.test.mjs 客户端模块加载、slot 注册、字典键、公告栏解析与新建会话调用顺序检查
cordis.patch.yml   挂载宿主行
```

```bash
npm test        # node --test，32 个测试
npm run check   # node --check 四个 JS 文件
```

RPC（POST，JSON，`connection.rpc.call('/api', 'dsh-bulletin-board/<endpoint>', payload)`）：

| endpoint | payload | 返回 |
| --- | --- | --- |
| `list` | `{}` | `{ boards }` |
| `create` | `{ title, sessionIds? }` | `{ board }`；同名报 `title-taken` |
| `read` | `{ boardId }` | 公告栏 + `{ exists, content, size, truncated }` |
| `bind` | `{ boardId, sessionIds }` | `{ board }` |
| `unbind` | `{ boardId, sessionId }` | `{ board }` |
| `remove` | `{ boardId }` | `{ board }` |

## License

MIT
