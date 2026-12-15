# Spec: 流式生命周期治理（提前退出 / 断开中止 / 宽限续传 / 工具卡片）

> L2 完整规格 | 启动 2026-12-04 | 路由依据：前后端契约 + 3 个新模块，影响 ≈18 文件 / ≈700 行，分三批交付

## 背景

当前 `web/src/App.tsx` 用 `fetch` + `ReadableStream` 手写 SSE 消费，`server/server.js` 用 `for await` 转发上游流。四条能力缺口：

|#|现状问题|后果|
|-|-|-|
|1|`App.tsx` 收到 `[DONE]` / 错误帧只 `break` 内层 `for`，外层 `while` 继续 `reader.read()`|服务端挂住不发 `[DONE]` 时 `isLoading` 永久卡住；连接靠 `res.end()` 自然回收，无主动释放|
|2|`server/server.js` 未监听连接断开，仅靠 60s `REQUEST_TIMEOUT` 兜底|用户关页后仍持续调用模型，白烧 token|
|3|网络闪断后流直接终止，已渲染内容无补全路径|长回答一旦中断只能整条重发，重复计费且内容可能重复|
|4|工具调用只发 `{ status, tool, message }` 文案|用户看不到工具名/入参/出参，观感单薄、不可排障|

设计约束（调研结论）：

- `Chat Completions` 流式协议无 resume 语义（OpenAI 仅 Responses API 的 `background + sequence_number` 支持重连，百炼兼容模式不具备）→ **续传必须由本服务端承担，不能透传上游**。
- 断网 / 关页 / 点停止在传输层不可区分 → 必须显式引入「停止」语义，否则宽限保活会变成白烧 token。
- 真续传的前提是**生成与客户端连接解耦**（Vercel AI SDK resumable-streams / Upstash 一致结论）。

## 设计决策

> 文中的流参数只写常量名；服务端取值见 `.agents/context/backend-context.md` 的「服务端实现取值」，客户端取值（读超时、退避序列、重试次数）见 `.agents/context/frontend-context.md` 的「流式客户端」。

|决策点|选择|理由|
|-|-|-|
|断线语义|断线后服务端**继续生成并缓冲**，宽限期（`GRACE_MS`）内重连即续传；超时未回才 abort|用户已确认方案 A；断即停与续传互斥|
|宽限期时长|`GRACE_MS`（从最后一个客户端断开起算，生成侧 `push` 不重置）|足够覆盖一次可恢复的短暂断线，又不至于让已废弃 run 长期占用并发名额|
|停止语义|新增 `POST /api/chat/stop`，请求体 `{ streamId }`，**立即** abort 上游|停止 ≠ 导航；宽限保活只服务传输故障，不服务用户主动放弃|
|续传载体|进程内 `Map`（`server/stream-registry.js`），无 Redis / DB|单进程部署，无需跨实例；缓冲生命周期受 TTL 与条数上限双重约束|
|续传标识|客户端生成 `streamId`（复用 `generateUuid()`）；帧序号走 SSE 原生 `id:` 行，重连带 `Last-Event-ID`|不发明新 header；`id:` 是 SSE 规范字段，代理/浏览器均兼容|
|帧序号起点|每个 run 从 `seq = 1` 递增，`id: <seq>`|`Last-Event-ID` 缺省表示"从 0 重放"，语义自然|
|心跳|按 `HEARTBEAT_INTERVAL` 周期写 `: ping`（无 `id`），仅在 `res` 存活时|心跳周期必须明显小于前端读超时（两侧取值见上述两份 context）：模型思考/工具执行期间没有内容帧，只有心跳能证明连接存活；前端解析器忽略非 `data:` 行|
|工具帧字段|保留 `status: "tool_call"`，新增 `toolCallId` / `args`；新增 `status: "tool_result"` 帧|遵守「改语义必须改名、新增字段必须可选」；`status` 语义未变，无需改名|
|工具入参解析失败|不中断整条流：发 `tool_result(ok:false)` 并把错误文本回填给模型|入参非法只影响本次工具调用；中断整条流会让用户丢失已生成内容，模型也失去自我修正机会|
|停止后是否写收尾帧|不写，直接 abort|前端已在本地 abort，写帧给死 socket 无收益|
|注册表自愈|`MAX_RUNS`（优先淘汰无订阅者的 run，同级按最久未活动）+ 按 `SWEEP_INTERVAL_MS` 巡检 + 单 run `MAX_FRAMES`|`finish` 不是唯一出口（异常、stop、进程内抛出都会绕过），只靠请求路径清理必然泄漏；上限兜住「高并发堆积」|
|淘汰与释放|淘汰优先选无订阅者的 run；`MAX_RUNS` 全在生成时**拒绝新 run**（`503` + JSON），不截断他人回答；`dispose(run, reason)` 是唯一释放出口：仍有订阅者则写 `{ error: "服务端繁忙，流被强制终止" }` + `res.end()`，并解绑 listener、清空引用|只删 `Map` 条目会留下悬挂 `res` 句柄，且前端会一直等；宁可让新请求失败，也不静默截断进行中的回答|
|结束流保留期|`RETENTION_MS`，**不立即清理**|立即清理会让「尾帧（含 `[DONE]`）写进已死 socket」的客户端重连时拿不到补发，等于丢掉回答结尾；前端重试窗口远短于保留期，留足余量|
|同 streamId 并发订阅|**最新连接接管**：`attach` 时若已有订阅者则先 `end()` 旧的再挂新的；全表同时只有 1 个活跃 `res`|避免双重重连把同一批帧写进两条连接（重复渲染/互相覆盖）；`end()` 而非 `destroy()` 让旧连接自然收尾|
|`attach` 原子性|重放缓冲 + 注册订阅者必须在**同一个同步块**内完成，中间禁止 `await`|若中途让出事件循环，`push` 可能插入造成帧丢失或重复；Node 单线程下同步块即可获得原子性|
|工具卡片终态|`ToolCallRecord.status` 增加 `"unknown"`；流结束/重连 410/重试耗尽时把所有仍为 `running` 的卡片置 `unknown`|`tool_result` 帧可能永久丢失（过期或彻底断网），卡片不能永远转圈；终态化放在 `finally`，不依赖帧到达|
|SSE 解析器|严格按行处理；支持 `data:`/`data: `、`id:`/`id: `、忽略 `:` 注释行、剔除行尾 `\r`、缓冲半行；解析失败仅 `console.warn` 不抛出|`[DONE]`/`: ping`/中文多字节都可能被 chunk 切断；正则匹配会把半帧误判，抛出会整条流中断|
|前端代码组织|抽取 `web/src/utils/chatStream.ts`（纯函数 + 可注入依赖），`App.tsx` 只做编排|现有 `App.tsx` 已 335 行且流逻辑嵌在 `useCallback` 内不可测；抽函数才能对重连/退避做单测|
|重试策略|重试次数与退避序列见 `.agents/context/frontend-context.md` 的「流式客户端」；仅对 fetch 抛错 / 读流抛错 / 5xx 重试；耗尽前先 `GET /api/chat/stream/:streamId` 核对终态，有缺口才免退避补读一次|4xx、410 属确定性失败，重试无意义|
|新增依赖|**零**|Node 内置 `AbortController` / SSE / `Map` 足够；前端不引 JSON viewer，自写折叠卡片|
|交付批次|批 1（1+2）→ 批 2（4）→ 批 3（3），一批一提交|用户已确认；批 1 低风险先行，批 3 契约最重单独评审|
|骨架屏 / 打字机|不做|需求中标注为「如果还有精力」；running 态用与 `typing-indicator` 同构的三点动画即可|

## 契约定义

### 请求 `POST /api/chat`

|字段|批 1-2|批 3|约定|
|-|-|-|-|
|`messages`|必填|必填|不变|
|`streamId`|—|可选（string）|客户端每次发送生成的 UUID；缺省 = 不注册、不可续传（兼容旧客户端）|
|`Last-Event-ID`（header）|—|可选（正整数）|存在时按续传处理，从 `seq > N` 重放|

续传判定顺序：

1. 无 `streamId` → 新建 run，不注册（行为同现状）。
2. 有 `streamId`、无 `Last-Event-ID`：该 run 仍存活 → 接管并从 `seq 0` 全量重放（**不重复调模型**）；否则新建 run。
3. 有 `streamId` + `Last-Event-ID: N`：run 存在 → 重放 `seq > N`；run 已不存在或 `N` 早于缓冲起点（`firstSeq - 1`）→ `410` + JSON `{ error: "续传目标已过期，请重新发起对话" }`（此时未设 SSE 头）。

### 响应帧（全部 `data: ` + `\n\n`，不使用 `event:`）

|帧|`id:`|payload|引入批次|
|-|-|-|-|
|文本增量|有|`{ "chunk": string }`|1|
|工具开始|有|`{ "status": "tool_call", "tool": string, "toolCallId": string, "args": object \| null, "message": string }`|2|
|工具结束|有|`{ "status": "tool_result", "tool": string, "toolCallId": string, "ok": true, "result": string, "message"?: string }` 或 `{ ..., "ok": false, "error": string, "message"?: string }`|2|
|错误|有|`{ "error": string }`|1|
|结束|有|`data: [DONE]`|1|
|心跳|无|`: ping`|3|

### 订阅与接管（批 3）

- 同一 `streamId` 同时只允许 1 个活跃订阅者；新连接 `attach` 时旧 `res` 立即 `end()` 并解绑。
- 生成循环只向 session `push`，不直接持有 `res`；`attach` 在同一同步块内先注册订阅者、再重放 `seq > Last-Event-ID` 的帧，全程无 `await`：重放期间生成侧 push 的新帧能广播出去，不会丢。
- 注册表维护 `lastActivityAt` 与 `detachedAt`；巡检（按 `SWEEP_INTERVAL_MS`，`unref`）对「`running` 但无订阅者超过 `GRACE_MS`」的 run 执行 `stop("grace")`，终态 run 在同时满足 `RETENTION_MS` 与 `GRACE_MS` 后才 `dispose`；`MAX_RUNS` 超限时淘汰最久未活动的无订阅者 run。

### 新增端点 `POST /api/chat/stop`

- 请求体 `{ streamId: string }`；`streamId` 未知或已结束 → 仍返回 `200 { ok: true }`（幂等）。
- 命中存活 run → `controller.abort()`，run 标记 `aborted`，缓冲保留 `RETENTION_MS` 供重放后清理。

### 异常出口

|场景|响应形态|
|-|-|
|参数校验失败（未设 SSE 头）|`400` + JSON `{ error }`（不变）|
|续传目标不存在/已过期（未设 SSE 头）|`410` + JSON `{ error }`|
|客户端断开（`res` close 且 `!writableEnded`）|不写任何帧；进入宽限期，超时后 abort 上游|
|用户 stop|不写任何帧；立即 abort 上游|
|上游超时（整轮 / 首包 / 包间）|标记 `run.stopReason="timeout"` 后中止上游：已发头 → 先补发 `{ error: "生成超时，已中止" }` 再 `res.end()`（不发 `[DONE]`），前端按 `aborted` 终态展示原因，不重连|
|上游处理异常|未发头 → `500` + JSON `{ error }`；已发头 → SSE `{ error: "处理中断" }` 后 `res.end()`，不发 `[DONE]`|
|注册表饱和（未设 SSE 头）|`503` + JSON `{ error: "服务端繁忙，请稍后重试" }`|
|run 被强制回收（已发头）|先写 SSE `{ error: "服务端繁忙，流被强制终止" }` 再 `res.end()`，**不发** `[DONE]`；前端按错误终态处理，不重试|

## 分三批交付

### 批 1：提前退出 + 断开中止

- 前端：读循环改带标签的 `break`（`[DONE]` / 错误帧 / 服务端错误统一出口），`finally` 里 `await reader.cancel()`；新增 `receivedDone` 标记，引用仅在 `receivedDone && !hasServerError` 时清空（此前网络中断也会误清引用）。
- 后端：`res.on("close", ...)` + `!res.writableEnded` 守卫触发 `controller.abort()`；`clientGone` 标记抑制断开后的所有 `res.write`；`finally` 解绑监听。**不使用 `req.on("close")`**——`express.json()` 读完 body 即触发，会 abort 每个请求。
- 文件：`web/src/App.tsx`(+test)、`server/server.js`(+test)。

### 批 2：结构化工具调用卡片

- 后端：`toolCallId` / `args` 注入 `tool_call` 帧；工具执行后发 `tool_result`（`ok`/`result`/`error`/`message`）；`JSON.parse(args)` 失败时回填错误并继续循环。
- 前端：`ConversationMessage` 增 `toolCalls?: ToolCallRecord[]`；`App.tsx` 按 `status` 累加到对应 `toolCallId` 记录，并在流终止（`finally`）时把残留 `running` 置 `unknown`；新增 `components/ToolCard/`（原生 `<button aria-expanded>` + 折叠面板，四态 running/success/error/unknown，展开显示入参/出参 JSON）；`MessageList` 在气泡内容上方渲染卡片列表。
- 文件：`server/server.js`(+test)、`web/src/types/conversation.ts`(+test)、`web/src/components/ToolCard/*`(新增)、`web/src/components/MessageList/*`、`web/src/App.tsx`(+test)。

### 批 3：宽限续传 + 停止生成

- 后端：新增 `server/stream-registry.js`（`createRun` / `push` / `attach` / `detach` / `finish` / `stop` / `framesSince` / `sweep`；常量 `MAX_FRAMES`、`MAX_RUNS`、`GRACE_MS`、`RETENTION_MS`（取值见 `.agents/context/backend-context.md` 的「服务端实现取值」）、溢出记 `firstSeq`），响应头后 `res.flushHeaders()` 立即建连；生成循环只写 session；`attach` 实现「注册 + 重放」同步块与旧订阅者接管；`/api/chat/stop` 接入。
- 前端：新增 `web/src/utils/chatStream.ts`（`streamChat({ streamId, messages, signal, onFrame, onStatus, fetchImpl, sleep, readTimeoutMs, initialSeq, isOnline, probeImpl })`：按行解析 `id:`/`data:`、累计 `lastSeq`、以 `streamId` 为锁的 `activeStreams` 防并发、按 `.agents/context/frontend-context.md`「流式客户端」的退避序列与次数上限重试、耗尽前用 `probeStreamStatus` 核对服务端终态、`reader.cancel()` 释放连接），`App.tsx` 改用该函数；输入区 loading 时显示「停止生成」按钮（`aria-label="停止生成"`），点击先 `POST /api/chat/stop`（`keepalive: true`）再本地 abort。
- 文件：`server/stream-registry.js`(+test)、`server/server.js`(+test)、`web/src/utils/chatStream.ts`(+test)、`web/src/App.tsx`(+test)、`web/src/components/InputArea/*`。
- 非目标：刷新页面/跨设备续传（`streamId` 仅存内存 ref）。

## 验收标准

- [x] 收到 `[DONE]` 后 `reader.cancel()` 被调用，且不再发起新的 `read()`（单测断言）
- [x] 未收到 `[DONE]` 的网络中断不再清空引用，且 `isLoading` 复位
- [x] 客户端断开（`res` close 且未 `writableEnded`）→ 上游 signal `aborted === true`，断开后无 `res.write`
- [x] 正常 `[DONE]` + `res.end()` 后**不**触发 abort
- [x] `GRACE_MS` 宽限期内带 `Last-Event-ID` 重连：重放缺失帧、内容无重复，且模型 `create` 调用次数不增加
- [x] 超过宽限期无重连 → abort；`/api/chat/stop` → 立即 abort 且幂等
- [x] 工具帧含 `toolCallId` / `args`，`ToolCard` 四态可折叠、键盘可操作
- [x] 丢失 `tool_result`（流结束 / 410 / 重试耗尽）后卡片落入 `unknown`，不永久停留在 running
- [x] 重试次数耗尽且探测确认服务端无尾帧 → 保留已渲染内容与引用，写入 `network` 中断提示「请求异常，请检查网络连接，点击刷新」
- [x] 同一 `streamId` 并发 `attach` 时旧连接被 `end()`，帧不重复不丢失（单测断言）
- [x] `running` 的 run 在无订阅者超过 `GRACE_MS` 后被巡检 `stop("grace")`；终态 run 同时满足 `RETENTION_MS` 与 `GRACE_MS` 后回收；`MAX_RUNS` 超限优先淘汰无订阅者，全满时新请求 `503`（单测断言，假定时器）
- [x] `dispose` 命中仍有订阅者的 run：写「服务端繁忙，流被强制终止」+ `res.end()` + 解绑 listener，旧 `res` 不再收到帧（单测断言）
- [x] 解析器对 `: ping`、`\r\n`、`data:`/`data: `、半行、非法 JSON 均不抛出且不丢帧（单测覆盖 split 位置）
- [x] `docs/harness/architecture.md` 契约节与 `docs/ledger/CORE-LEDGER.md` 已同步
- [x] `npm run check:all` 通过；每批均保留 TDD 的 Red → Green 输出证据
- [x] TDD：按 `.agents/skills/test-driven-development/SKILL.md` 执行 Red-Green-Refactor，前端补/改同目录 `*.test.ts(x)`，后端补 `server/*.test.js`

## 涉及模块

- 前端：`web/src/App.tsx`、`web/src/utils/chatStream.ts`(新)、`web/src/components/ToolCard/*`(新)、`web/src/components/MessageList/*`、`web/src/components/InputArea/*`、`web/src/types/conversation.ts`
- 后端：`server/server.js`、`server/stream-registry.js`(新)
- 契约与文档：`docs/harness/architecture.md`、`docs/harness/backend-rules.md`（补「必须监听 `res` close」一行）、`docs/ledger/CORE-LEDGER.md`

## 范围外

- 刷新页面 / 跨设备续传（需持久化 `streamId` 与未完成消息）
- 多实例部署（Redis / DB 缓冲）
- 停止后的「软收尾」（让模型自行收束而非硬 abort）
- 工具卡片骨架屏、打字机效果
- 逐 chunk 持久化性能优化（当前每个 chunk 都会触发 300ms 防抖全量 `localStorage` 序列化）
- 不改 `server/.env`、不新增任何 npm 依赖
