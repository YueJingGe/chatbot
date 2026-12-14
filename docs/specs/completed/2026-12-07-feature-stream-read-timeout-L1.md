# 流式读取超时检测（L1 简化）

> 启动 2026-12-07 | 路由依据：影响 3 个代码文件 / 约 45 行（另有 1 处文档同步）

## 背景

真实断网（关 Wi-Fi、切飞行模式）时浏览器不会立即让已建立的 SSE 连接报错：`reader.read()` 会挂起到 TCP 层超时（数十秒到数分钟），期间既不报错也不重连，用户看到的是「回答卡住不动」。

DevTools 的 Offline 开关只拦截新请求，碰不到已建立的流，因此无法用它验证重连：offline 期间回答会继续增长并完整写完，全程只有 1 个请求。

## 设计

|决策点|选择|依据|
|-|-|-|
|超时阈值|默认值见 `.agents/context/frontend-context.md` 的「流式客户端」（可通过 `readTimeoutMs` 注入）|用户指定；误判成本低——续传命中 run 不重新调模型，只多一次廉价请求|
|心跳配套|服务端 `HEARTBEAT_INTERVAL`（取值见 `.agents/context/backend-context.md` 的「服务端实现取值」；约束为明显小于读超时）|模型思考/工具执行期间没有内容帧，只有心跳能证明连接存活；心跳周期必须明显小于读超时并留余量，否则空闲时会反复误判为断流|
|计时重置点|每次 `reader.read()` 返回任意数据（含 `: ping` 注释帧、半帧）即重置|心跳能证明连接存活，不应被误判|
|超时行为|抛内部 `ReadTimeoutError`，由既有 catch 分支当作断流：`console.warn` → 退避重连（带 `Last-Event-ID`）|复用现有重连链路，不新增出口|
|与 abort 的关系|`signal.aborted` 后不再计时；abort 时清定时器|主动停止不应被误报成超时|
|提示文案|沿用「网络不稳定，正在重连（n/3）…」|用户视角同属网络问题，不新增文案|

## 服务端中止的告知方式

dev 拓扑下浏览器→Vite→后端全走 loopback，关 Wi-Fi 不会断开这条链路（前端仍收到心跳帧），真正会断的是后端→上游的外网，由服务端超时中止处理。因此中止路径必须自己告知前端：

- `endAborted()` 只 `res.end()` 不发帧时，前端读到「流结束但没有 `[DONE]`」，会按断流重试并 attach 到已 `aborted` 的 run（只重放、永无 `[DONE]`），耗尽后误报「网络中断，回复未完成」。
- 实现：`run.stopReason` 记录中止来源（`user` / `timeout` / `grace`）；`endAborted()` 对服务端主动中止（`timeout` / `grace`）先补发一帧 `{ "error": "生成超时，已中止" | "连接断开超时，生成已中止" }` 再 `res.end()`，用户主动 stop 不发（前端已本地 abort，无接收方）。前端错误帧处理保留已生成内容并追加「（回复中断：\<error>）」。`architecture.md` 契约同步、`CORE-LEDGER.md` 记条目。

## 验收

- [x] 连续收不到任何字节（含心跳）达到读超时阈值（默认值见 `.agents/context/frontend-context.md` 的「流式客户端」）时，按断流走既有退避重连，并带 `Last-Event-ID` 续传
- [x] 数据帧或 `: ping` 心跳持续到达时不触发超时重连
- [x] 调用方 `signal.abort()` 后不触发超时重连，返回 `aborted`
- [x] 超时重连后内容不重复、不丢帧（复用既有续传语义）
- [x] 服务端超时/宽限回收中止时，前端收到原因帧后立即收尾：只发 1 次请求、展示「（回复中断：生成超时，已中止）」并保留已生成内容
- [x] 用户主动「停止生成」时不额外补发中止原因帧
- [x] TDD：若新增/修改/修复前端组件、hook、工具函数、状态或交互行为，已按 `.agents/skills/test-driven-development/SKILL.md` 执行 Red-Green-Refactor，并保留同目录 `*.test.ts(x)`；修 bug 时保留失败测试输出作为 Red 证据。

## 涉及

- `web/src/utils/chatStream.ts`：`readStream` 为每次 `read()` 加超时计时；`StreamChatOptions` 新增可选 `readTimeoutMs`；新增内部错误类型用于区分超时与真实读错误
- `web/src/utils/chatStream.test.ts`：新增 4 例（超时后重连带 `Last-Event-ID` / 持续数据帧不误判 / `: ping` 心跳重置计时 / `abort` 不误判超时）
- `server/server.js`：`HEARTBEAT_INTERVAL`（取值见 `.agents/context/backend-context.md` 的「服务端实现取值」）；`ABORT_REASON_MESSAGES`、超时分支标记 `run.stopReason="timeout"`、`endAborted()` 按来源补发原因帧
- `server/stream-registry.js`：`create` 初始化 `stopReason`、`stop(run, reason="user")`、宽限回收传 `grace`
- `server/server.test.js`：新增 2 例（超时中止发原因帧 / 用户 stop 不发）
- `server/stream-registry.test.js`：宽限回收断言 `stopReason="grace"`
- `web/src/App.tsx` + `web/src/App.test.tsx`：错误帧保留已生成内容（新增 1 例）
- `docs/harness/architecture.md`：心跳周期约束（具体取值见 context）；重连策略含「读超时」；错误帧与中止出口含原因帧语义
- `docs/ledger/CORE-LEDGER.md`：记条目（含中止原因帧的契约变更理由）

## 不做

- 不做服务端读超时：服务端有心跳与三段式超时（整轮 / 首包 / 包间），无需第二套
- 不改退避序列、重试次数与提示文案
- 不改 `/api/chat` 请求体；SSE 仅在服务端主动中止时新增一类带原因的 `error` 帧（前端已有 error 帧终态处理，未新增帧类型）
