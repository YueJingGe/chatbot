# Plan: 流式生命周期治理（提前退出 / 断开中止 / 宽限续传 / 工具卡片）

> 对应 spec：`docs/specs/completed/2026-12-04-feature-stream-lifecycle-and-tool-card.md` | 启动 2026-12-04

## 前置

- 分支：`feature/optimize-project`（非 main / release / develop，可直接开发）
- 每批独立提交；commit 前按 `git-commit` skill 用 `AskUserQuestion` 确认 message 与文件清单
- 回归全程**不触发真实模型调用**：后端用 mock 流，前端用 `createSSEResponse` 桩；真实效果由用户自测
- 每批必须先拿到 Red 输出再写实现，Red/Green 终端输出保留在交付说明里

## 任务分解

### 批 1：提前退出 + 断开中止（低风险先行）

- [x] 1.1 **Red（前端）** `web/src/App.test.tsx` 新增 3 例：① `[DONE]` 后 `reader.cancel()` 被调用且不再 `read()`；② 错误帧后不再 `read()`；③ 未收 `[DONE]` 就断流时引用**不**被清空。用自定义 `ReadableStream` 的 `cancel`/`pull` 计数断言
- [x] 1.2 **Green（前端）** `web/src/App.tsx`：读循环改标签 `break readLoop`（`[DONE]` / 错误帧统一出口），`finally` 内 `await reader.cancel().catch(() => {})`，新增 `receivedDone` 并在引用消费条件中加入
- [x] 1.3 **Red（后端）** `server/server.test.js` 新增 3 例：① `res` 触发 `close` 且 `writableEnded === false` → 上游 `signal.aborted === true` 且此后无 `res.write`；② 正常 `[DONE]` + `res.end()` 后再触发 `close` **不** abort；③ 超时 abort 仍返回 500 JSON（回归保护）。VM 桩补 `res.on/off/emit` 与 `writableEnded`
- [x] 1.4 **Green（后端）** `server/server.js`：`res.on("close", ...)` + `!res.writableEnded` 守卫、`clientGone` 标记抑制写帧、`finally` 解绑；**不引入** `req.on("close")`
- [x] 1.5 `node --test server/*.test.js` + `cd web && npm run test -- src/App.test.tsx` + `npm run check:all`

### 批 2：结构化工具调用卡片

- [x] 2.1 **Red（后端）** `server.test.js`：`tool_call` 帧含 `toolCallId`/`args`；工具执行后发 `tool_result(ok:true, result)`；工具抛错发 `tool_result(ok:false, error)`；`arguments` 非法 JSON 时发 `ok:false` 且**继续**循环不中断流
- [x] 2.2 **Green（后端）** `server/server.js`：用 `try/catch` 解析 `args`（失败回填 `args: null` + `tool_result(ok:false)` + 向模型回 tool 错误内容）
- [x] 2.3 **Red → Green（类型）** `web/src/types/conversation.ts` 增 `ToolCallRecord { id, tool, args, status: "running" | "success" | "error" | "unknown", result?, error?, message? }` 与 `ConversationMessage.toolCalls?`；纯类型变更由 `tsc -b` 覆盖，未新增运行时断言（无归一化函数可断言）
- [x] 2.4 **Red → Green（组件）** 新增 `components/ToolCard/index.tsx` + `index.module.less` + `index.test.tsx`（5 例）：原生 `<button aria-expanded aria-controls>` 折叠、四态文案、展开显示入参/结果/错误、`args: null` 降级、默认折叠
- [x] 2.5 **Red → Green（列表）** `MessageList` 在气泡内容上方渲染 `toolCalls`；测试覆盖“卡片 + 正文”、“仅卡片（无打字动画）”、“用户气泡不渲染”
- [x] 2.6 **Red → Green（数据流）** `App.tsx` 按 `toolCallId` 累加卡片；`finally` 内把残留 `running` 置 `unknown`（与断流/错误路径共用）；测试覆盖“聚合为已完成”与“断流后调用结果未知”
- [x] 2.7 `npm run check:all` 全绿（215 passed | 1 todo，build 成功）；契约与台账同批更新（`architecture.md` 帧表 + `CORE-LEDGER.md`）

### 批 3：宽限续传 + 停止生成（契约最重，单独评审）

- [x] 3.1 **Red** 新增 `server/stream-registry.test.js`：`push` 递增 `seq` 且可 `framesSince(n)`；`attach` 注册 + 重放在同步块内（注入探针断言无 `await` 插入导致丢帧）；同 `streamId` 二次 `attach` → 旧 `res.end()` 且旧订阅者不再收到帧；无订阅者超 `GRACE_MS` → `abort` 被调用；`finish` 后同时满足 `RETENTION_MS` 与 `GRACE_MS` 才被巡检回收；`MAX_RUNS` 超限优先淘汰无订阅者、全满时新 run 返回 `null`（上层 503）；`dispose` 命中仍有订阅者的 run → 写错误帧 + `res.end()` + 解绑且不再收帧；溢出记 `firstSeq`。用 `unref` 假定时器或可注入的 `now/调度器` 避免真等待
- [x] 3.2 **Green** `server/stream-registry.js`（`create`/`push`/`attach`/`detach`/`finish`/`stop`/`framesSince`/`sweep`/`dispose`；常量 `MAX_FRAMES/MAX_RUNS/GRACE_MS/RETENTION_MS`；`setInterval(...).unref?.()`）。覆盖「`finish` 必须关闭订阅连接」「`push` 不重置宽限期」「结束后续传不注册订阅者」三例
- [x] 3.3 **Red（解析器）** `web/src/utils/chatStream.test.ts`：`data:`/`data: `、`id:`/`id: `、`\r\n`、`: ping` 被任意位置切断、半行、非法 JSON（仅 warn 不 throw）、`[DONE]` 终止；注入 `fetchImpl`/`sleep` 断言退避序列与重试次数上限（取值见 `.agents/context/frontend-context.md` 的「流式客户端」）；410 与 4xx 不重试；同一 `streamId` 重复调用返回 `busy` 不并发
- [x] 3.4 **Green** `web/src/utils/chatStream.ts`（`streamChat({ streamId, messages, signal, onFrame, onStatus, fetchImpl, sleep, readTimeoutMs, initialSeq, isOnline, probeImpl })`，`lastSeq` 跟踪 + 重连带 `Last-Event-ID` + `activeStreams` 锁防并发 + 读超时 + 耗尽前探测）。覆盖 22 例（`onFrame` 返回 `false` 提前结束、`signal` 中断立即取消读流、`reader.read()` reject 按断流重连、`id:`/`data:` 跨分块保留序号、`data:` 后分隔符未到不丢帧）
- [x] 3.5 **Red → Green（服务端接入）** `server.js`：`res.flushHeaders()`、新建 run 走注册表（`streamId` 缺省时退化为直接写 `res`；注册表返回 `null` 时 `503`）、续传 410 出口（未设 SSE 头）、按 `HEARTBEAT_INTERVAL` 写心跳 `: ping`（续传连接自带心跳）、三段式超时与中止原因帧、`POST /api/chat/stop` 幂等；`server.test.js` 覆盖「续传不重复调模型」「饱和 503」「续传连接心跳与断开清理」「续传承载落空 410」「stop / 超时静默结束不发 `[DONE]`」
- [x] 3.6 **Red → Green（前端接入）** `App.tsx` 改用 `streamChat`，重连中 `statusMessage = "网络不稳定，正在重连（n/3）…"`；`InputArea` loading 态渲染「停止生成」（`aria-label="停止生成"`，原生 button），`App` 先 `POST /api/chat/stop`（`keepalive: true`）再本地 abort
- [x] 3.7 文档：`docs/harness/architecture.md` 契约节（`streamId`/`id:`/`Last-Event-ID`/工具帧/`/api/chat/stop`/410/503/订阅接管/宽限与保留/心跳/重连退避）、`docs/harness/backend-rules.md` 补 SSE 实现层红线（`res` close、写帧出口、心跳、订阅关闭、中止收尾）与三段式超时约束、`docs/ledger/CORE-LEDGER.md` 追加条目
- [x] 3.8 `npm run check:all` + 端到端验证：正常结束（单请求 200、无污染气泡）、点停止（内容冻结、`/api/chat/stop` 200、日志「流已被中止」）、断线重连（带 `Last-Event-ID` 续传同一 `streamId`，内容零重复；首帧前断流从 0 重放）、关页宽限（离开页面经过 `GRACE_MS` 后中止上游）均通过；中止路径按 `stopReason` 区分用户停止 / 超时 / 宽限回收

## 依赖关系

- 批 1 独立，可先合入
- 批 2 依赖批 1 的 `finally` 终态化位置（同一处代码继续扩展）
- 批 3 依赖批 1 的读循环结构与批 2 的 `ToolCallRecord.unknown`（续传失败要落到终态）
- 3.1/3.2 与 3.3/3.4 可并行（后端注册表 / 前端解析器互不依赖）
- 3.5 依赖 3.2；3.6 依赖 3.4 与 3.5

## 验证方式

- [x] 单批：`node --test server/*.test.js`、`cd web && npm run test -- <目标文件>`
- [x] 全量：`npm run check:all`（含 `check:harness`、`check:frontend-tdd`、两端测试与构建）
- [x] TDD：按 `.agents/skills/test-driven-development/SKILL.md` 执行，Red/Green 输出随批交付；门禁只做机器兜底
- [x] 手动 smoke（由用户执行，不消耗真实额度项除外）：
  - DevTools Network 置 offline 3s → 恢复，观察"正在重连"与内容续接、无重复段落
  - 关闭标签页 → 服务端经过宽限期（`GRACE_MS`）后不再有上游请求（看日志）；点「停止生成」→ 立即停止
  - 触发天气/日期工具 → 卡片默认折叠、展开可见入参/出参、完成后变 `success`

## 风险与回滚

- `server.test.js` 的 VM 桩需新增 `./stream-registry` 真实 require 映射与 `res.on/off/emit`；桩不全会静默变成 `undefined`（已有"未映射模块直接抛错"护栏）
- 注册表定时器必须 `unref`，否则 `node --test` 挂住不退出
- 批 3 契约改动面最大：若评审未过，批 1/2 可独立保留，批 3 回滚只涉及 `stream-registry.js` / `chatStream.ts` / 契约文档三段
