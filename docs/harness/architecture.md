# 架构约束

> 引入新依赖、改 workspace 边界、改前后端通信契约时必读。

## Monorepo 边界

|规则|说明|
|-|-|
|前端禁止引入后端依赖|`web/` 中禁止 `express`/`cors`/`openai`|
|后端禁止引入前端依赖|`server/` 中禁止 `react`/`vite`|
|禁止跨 workspace 直接 import|前后端通过 HTTP API 通信|

## API / SSE 契约

**本节是前后端通信的唯一事实源**：改契约先改本节，再改代码；表中未登记的字段视为不存在。

标注「禁止」「必须」「不得」「一律」的条款是硬约束。本节只登记跨端约定：单端实现取值（帧缓冲上限、宽限与保留期、巡检间隔、三段式超时秒数、心跳与读超时、并发名额、退避序列）不在本节复制，统一见 `.agents/context/backend-context.md` 的「服务端实现取值」与 `.agents/context/frontend-context.md` 的「流式客户端」；调整取值不构成契约变更，但改动落在 `server/` 或 `web/src/` 时仍踩 push-gate 核心路径，必须记 ledger。

当前生产端 `server/server.js`、消费端 `web/src/App.tsx`；拆分文件不构成契约变更，但两端必须同批改。

### 请求：`POST /api/chat`

|项|约定|
|-|-|
|请求体|`{ messages: Array<{ role, content, mimeType? }>, streamId?: string }`|
|`role`|`"user"` \| `"assistant"`|
|`mimeType`|仅引用文本项携带，值为 `REF_TEXT_MIME_TYPE`（`"ref_text/plain"`）， 常量定义在 `web/src/types/conversation.ts`|
|`streamId`|可选。客户端为每条消息生成；携带后才进入可续传模式（缓冲帧、支持接管与 `/api/chat/stop`）|
|`Last-Event-ID` 请求头|可选。**带 `streamId` 时，请求头存在即续传语义**（含 `0`，零帧续传也要带）：服务端只补发该序号之后的帧；带该头但 run 已不存在一律 `410`，不得静默重新生成。不带 `streamId` 时该头不参与判定，按首次生成新建 run|
|参数校验失败|`400` + JSON `{ error: string }`（`messages` 非数组；此时尚未设置 SSE 响应头，Content-Type 为 JSON）|
|请求体非法 JSON|`400` + JSON `{ error: string }`（`express.json()` 解析失败，由统一错误中间件转换）|

### 请求：`POST /api/chat/stop`

|项|约定|
|-|-|
|请求体|`{ streamId: string }`（非空字符串，否则 `400` + JSON）|
|行为|命中 run → `abort()` 中止上游生成；未知/已结束的 `streamId` 幂等|
|响应|`200` + JSON `{ ok: true }`|

### 请求：`GET /api/chat/stream/:streamId`

|项|约定|
|-|-|
|用途|前端在**重试耗尽前**核对服务端事实，区分「终帧丢了」与「服务端仍在生成 / 已回收」|
|命中|`200` + JSON `{ status, lastSeq, stopReason }`；`status` 取 `running` / `finished` / `aborted`，`lastSeq` 为已下发最大帧序号，`stopReason` 取 `user` / `timeout` / `grace` / `null`|
|未命中|`404` + JSON `{ error: string }`（缓冲已回收或进程重启）|
|副作用|无。不注册订阅者、不刷 `lastActivityAt`、不续期宽限|
|禁止|用它轮询进度或替代 SSE 推流；只能用做终局核对|

### 响应：SSE 流

所有帧统一 `data: ` 前缀 + `\n\n` 结尾，不使用 `event:` 字段。

- 带 `streamId` 的流每帧前多一行 `id: <seq>`（SSE 标准字段，供 `Last-Event-ID` 续传）；序号从 1 递增；单 run 帧缓冲上限见 `.agents/context/backend-context.md` 的「服务端实现取值」。
- 心跳为注释帧 `: ping`，只写当前连接、不进续传缓冲。**心跳周期必须明显小于前端读超时**：模型思考/工具执行期间没有内容帧，只能靠心跳证明连接存活；两侧取值分别见 `.agents/context/backend-context.md` 与 `.agents/context/frontend-context.md` 的「服务端实现取值」/「流式客户端」。

|帧|payload|产生时机|前端处理|
|-|-|-|-|
|文本增量|`{ "chunk": string }`|转发 LLM 的 `delta.content`|累加进消息 `content`，同时清空 `statusMessage`|
|工具调用|`{ "status": "tool_call", "tool": string, "toolCallId": string, "args": object \| null, "message": string }`|每次工具执行前（`arguments` 解析失败时 `args` 为 `null`）|按 `toolCallId` 新建/更新工具卡片为执行中；`message` 作为卡片摘要，不再写入 `statusMessage`|
|工具结果|`{ "status": "tool_result", "tool": string, "toolCallId": string, "ok": boolean, "result"?: string, "error"?: string, "message"?: string }`|工具执行结束（成功 / 抛错 / 入参非法 / 工具不支持）|按 `toolCallId` 定位卡片：`ok` 为真→已完成并展示 `result`，否则失败并展示 `error`；`message` 为完成态摘要（过去式，如「已查询杭州的天气」），前端用它覆盖 `tool_call` 的进行时文案，避免卡片出现「已完成 + 正在查询」并存；流结束时仍停在执行中的卡片统一落为「调用结果未知」；续传时前端继承已记录的卡片，`tool_result` 仍按 `toolCallId` 归位|
|错误|`{ "error": string }`|工具轮次超限；已发响应头后的异常；**服务端超时/宽限回收中止（携带原因）**|写入消息 `interrupt`（`kind="aborted"`，静态不可点）：有内容时文案「（回复中断：\<error>）」、无内容时「抱歉，服务端出错：\<error>」，`content` 原样保留；两种情况都立即停止本轮读取（不重连、不再等待服务端关闭）|
|结束|`data: [DONE]`|正常结束、超限错误之后|退出读取循环并调用 `reader.cancel()` 主动释放连接；服务端 `finish` 并关闭订阅连接|

### 异常出口

|异常出口|响应形态|
|-|-|
|未发送响应头的异常|`500` + JSON `{ error: string }`|
|已发送响应头的异常|SSE `{ "error": "处理中断" }` 后直接 `res.end()`，不再发 `[DONE]`|
|上游被中止（stop / 超时 / 宽限回收）|DashScope 兼容模式下 abort 后流**静默结束**（不抛错、`finish_reason` 为空），因此 `for await` 结束后必须检查 `controller.signal.aborted`；命中则 `res.end()` 但**不补发 `[DONE]`**，run 终态置 `aborted`（不得走 `finish`）。来源区分（`run.stopReason`）：`timeout`/`grace` 属服务端主动中止且前端仍在等，必须先补发一帧中止原因 `{ "error": "生成超时，已中止" \| "连接断开超时，生成已中止" }` 再 `res.end()`，否则前端只能按断流重连到耗尽并误报「网络中断」；`user`（用户 stop）不发帧——前端已本地 abort|
|客户端主动中断|前端 `POST /api/chat/stop` 后 `AbortController.abort()`，`AbortError` 静默返回，不渲染错误气泡|
|客户端连接断开（无 `streamId`）|`res` 触发 `close` 且 `res.writableEnded` 为假 → `controller.abort()` 中止上游生成（不得监听 `req` 的 `close`：`express.json()` 读完 body 即触发）|
|客户端连接断开（有 `streamId`）|只解绑该连接并进入宽限期：上游继续生成并入缓冲，前端重连可续传；宽限**从最后一个订阅者离开时起算**（生成侧的 push 不重置计时），超时 `abort()`。时长见 `.agents/context/backend-context.md` 的「服务端实现取值」|
|服务端超时（三段式）|整轮计时自请求开始只计一次、首包计时每轮 `create` 前重置、包间计时每收到一个 chunk 重置；任一触发即 `run.stopReason="timeout"` + `abort()`，走中止收尾（补原因帧、不发 `[DONE]`）。禁止用单一整轮超时：长回答会被自己砍掉，也无法区分「模型长思考」与「上游卡死」。三个秒数与 `REQUEST_TIMEOUT` 回退见 `.agents/context/backend-context.md` 的「服务端实现取值」|
|续传目标已过期|带 `streamId` 的请求有两种情形返回 `410` + JSON（均早于 SSE 头）：① 已收序号早于缓冲起点（`firstSeq`）；② 请求带 `Last-Event-ID`（含 `0`）但 run 已不存在（淘汰/进程重启，不得静默重新生成）；前端不重试|
|注册表饱和|活跃 run 达注册表上限且无可淘汰对象 → `503` + JSON（上限与淘汰顺序见 `.agents/context/backend-context.md` 的「服务端实现取值」）|
|同 `streamId` 新连接|接管：旧连接 `res.end()`；新连接在同一同步块内先注册订阅者再重放缓冲，重放期间生成侧 push 的新帧不丢；run 已结束时只重放不注册|
|流已结束后的重连|只重放剩余帧（含 `[DONE]`）后 `res.end()`，不再注册订阅者（避免已关闭的 `res` 残留）|
|流缓冲清理|`finish`/`stop` 后由巡检在保留期后回收；`finish` 同时关闭全部订阅连接。**断线过且已结束的 run**（`detachedAt` 非空）必须同时满足保留期与宽限期才回收——宽限内缓冲仍可续传，提前回收会让续传拿到 404。保留期、宽限期与巡检间隔见 `.agents/context/backend-context.md` 的「服务端实现取值」|

### dev 代理（联调）

|项|当前约定|
|-|-|
|dev 代理传播断开|`web/vite.config.ts` 的 `proxy.configure` 必须在 `res` close 且 `!res.writableEnded` 时 `proxyReq.destroy()`。Vite 默认只做 `proxyRes.pipe(res)`、不传播断开，漏掉它会让「关页 → 宽限回收」在开发环境永不启动（生产同源/nginx 默认传播）|

### 客户端失败语义（契约）

> 服务端产出与客户端解释之间的对应关系归本节；客户端内部实现（重试退避、读超时、探测、并发名额、状态机、持久化清洗、工具栏与引用）见 `.agents/context/frontend-context.md` 的「流式客户端」。

|项|约定|
|-|-|
|续传落空|`410` → `interrupt.kind="expired"`，点击用新 `streamId` 重新生成；不得静默整条重发（会重复计费且内容重复）|
|中止归因|服务端原因帧 → `aborted` 并按其文案渲染；帧丢失时用探测返回的 `stopReason` 取同一文案兜底（文案取值见 `.agents/context/backend-context.md` 的「服务端实现取值」），不得显示成网络类提示|
|`Last-Event-ID` 发送条件|调用方显式传 `initialSeq`（含 `0`）、已进入补读（`rescued`）或已收到过帧（`lastSeq > 0`）时必带；普通重试的零帧首请求不带（避免服务端从未接到首请求却误判过期）|
|断网处理|只 abort 本地读流并保留 `lastSeq`，**不得调** `/api/chat/stop`（会吃掉服务端宽限期与续传）；恢复在线后由用户点击续传|
|过期提示|`expired` 仅在收到 `410` 时写入，不按时间自行判定（服务端要经过宽限期、巡检与保留期才真正回收，明显晚于前端可感知的时限）|
|持久化边界|刷新后不得出现指向已消失 run 的续传入口；清洗字段清单见 `.agents/context/frontend-context.md` 的「流式客户端」|

### 契约变更规则

|规则|说明|
|-|-|
|先改表再改代码|代码与本节不一致时，以本节为准并立即修正代码|
|前后端同批提交|`server/` 与 `web/src/`（`App.tsx` 解析逻辑 + `types/conversation.ts`）必须在同一个 commit 内改完|
|新增字段必须可选|旧前端遇到新帧不得崩溃，新前端遇到缺字段不得崩溃|
|改语义必须改名|字段含义变化时换新字段名，禁止原地改语义|
|必须记 ledger|在 `docs/ledger/CORE-LEDGER.md` 追加条目（`server/`、`web/src/types/` 命中 push-gate 核心路径）|

## 新增依赖门禁

|规则|说明|
|-|-|
|安装前先问用户|说明用途，以及为什么现有依赖或 Node 内置模块做不到|
|先查已有替代|`server/` 与 `web/` 分别见各自的 `package.json`（`server/` 当前已用 `express`/`cors`/`dotenv`/`openai`/`solarlunar`）|
|明确安装位置|root / `web` / `server` 三选一，禁止跨 workspace 混装（见 Monorepo 边界）|
|`web` 依赖须说明体积影响|前端依赖直接进 bundle，影响首屏加载|
|不手改 lock|`package-lock.json` 由 `npm install` 生成|
