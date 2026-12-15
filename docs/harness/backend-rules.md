# 后端编码红线

> 写后端代码时必读。

## SSE 响应

> 帧字段、异常出口、变更规则的权威定义见 `docs/harness/architecture.md` 的「API / SSE 契约」；本节只补实现层红线，与契约冲突时以契约为准。

|规则|说明|
|-|-|
|必须设置三个响应头|`Content-Type`、`Cache-Control`、`Connection`|
|流结束发送 `[DONE]` 后 `res.end()`|顺序不可反|
|所有出口必须 `clearTimeout`|防止内存泄漏|
|错误时检查 `res.headersSent`|已发头 → SSE 格式；未发头 → JSON 格式|
|客户端断开用 `res.on("close")` + `!res.writableEnded` 判定|禁止监听 `req` 的 `close`（body 读完即触发）；断开后的处置按是否带 `streamId` 分支，行为见 `architecture.md`「异常出口」|
|写帧必须走统一出口|有 run 走注册表 `push`（自动加 `id:` 并入缓冲），无 run 才直写 `res`；不要绕过出口直接 `res.write`|
|心跳只用注释帧|`: ping` 直写当前连接，禁止进入续传缓冲（否则前端会把心跳当成事件）|
|流结束后关闭订阅连接|`finish` 必须 `res.end()` 所有订阅者，否则巡检会在保留期后用错误帧误伤已成功的连接|
|中止不能用正常完成收尾|中止后 `res.end()` 但**不得补发 `[DONE]`**，且 run 终态必须是 `aborted`（`settle(run, "aborted")`），不能走 `finish`|
|`for await` 结束后必须检查 `signal.aborted`|DashScope 兼容模式下 abort 会让流**静默结束**：不抛错、`finish_reason` 为空。只看 `finish_reason` 会把截断的回答当成正常完成并补发 `[DONE]`|

## 超时控制

> 参数语义与帧行为见 `docs/harness/architecture.md` 的「API / SSE 契约」，具体秒数见 `.agents/context/backend-context.md` 的「服务端实现取值」；本节只约束实现写法。

|规则|说明|
|-|-|
|三段式超时，禁止单一整轮超时|整轮计时自请求开始只计一次、首包计时每轮 `create` 前重置、包间计时每个 chunk 后重置；禁止单一整轮超时：长回答会被自己砍掉，也无法区分「模型长思考」与「上游卡死」。当前取值见 `.agents/context/backend-context.md` 的「服务端实现取值」|
|计时器只标记来源再 abort|超时回调只做 `run.stopReason="timeout"` + `controller.abort()`，由统一中止收尾补原因帧；不得在计时器里直接 `res.write`|
|每个出口都要清两个计时器|`totalTimeoutId` 与 `phaseTimeoutId` 必须在 `finally` 里 `clearTimeout`，否则长连接的定时器会泄漏|
|一轮上游流结束即停包间计时|`for await` 结束后、执行工具前必须清 `phaseTimeoutId`：此时没有在等包的模型流，留着会在工具执行期间误判「上游卡死」|
|中止判定看 `signal` 而不是 `run.status`|上游 abort 后可能直接抛错，此时 run 仍是 `running`；用 `controller?.signal.aborted` 才不会把中止登记成正常结束|
|探测接口只读|`GET /api/chat/stream/:streamId` 不得注册订阅者、不得改 `lastActivityAt`/`detachedAt`，否则会拖住宽限回收|

## 环境变量

|规则|说明|
|-|-|
|禁止硬编码密钥|一律从 `process.env` 读取|

## 工具调用（Function Calling）

|规则|说明|
|-|-|
|新工具必须加入 `TOOLS` 数组 + `TOOL_HANDLERS` 映射|两处同步|
|必须设置 `MAX_TOOL_ROUNDS` 防止死循环|轮次用完必须报错收尾；无上限时模型会反复调工具并持续消耗 token|
|工具执行前必须先发 `tool_call` 帧|前端据此建立工具卡片；帧字段与 `args` 解析失败时的取值见 `architecture.md` 的「响应：SSE 流」的帧表|
|工具失败必须 `throw`，禁止吞成字符串|工具函数内部兜底返回「查询失败: …」字符串会被 `server.js` 当成 `ok:true`：卡片显示「已完成」而正文是失败说明，模型也拿不到 `ok:false`。错误一律抛给 `failTool()`，由它统一发 `tool_result(ok:false)` 并回填 `role:"tool"`|
