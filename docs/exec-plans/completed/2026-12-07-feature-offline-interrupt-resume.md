# Plan: 断网提示与点击续传

> 对应 spec：`docs/specs/completed/2026-12-07-feature-offline-interrupt-resume.md` | 启动 2026-12-07

## 任务分解

- [x] 1. 类型与在线状态：`web/src/types/conversation.ts` 新增 `InterruptKind` / `InterruptInfo` / `ConversationMessage.interrupt`；新增 `web/src/hooks/useOnlineStatus.ts`（`online`/`offline` 事件 + `navigator.onLine` 初值，走 `useSyncExternalStore`）与同目录测试（初始值 / 事件切换 / 卸载清理）
- [x] 2. `web/src/utils/chatStream.ts`：`StreamChatOutcome` 新增 `offline` / `expired`；`StreamChatOptions` 新增 `initialSeq`（首个请求的 `Last-Event-ID`）与 `isOnline`（返回 false 时不再退避，直接返回 `offline`）；410 返回 `expired`；测试 3 例（离线不发重试请求 / `initialSeq` 落在首个请求头 / 410 → expired）
- [x] 3. `web/src/components/MessageList`：新增可点击提示块——`offline`/`network`/`expired` 渲染原生 `<button>`（`disabled` 由 `interruptDisabled` 控制、`aria-label` 可读），`aborted`/`stopped` 渲染纯文本；`index.tsx` 增加 `onInterruptClick` / `interruptDisabled` props，`index.module.less` 补样式；测试 3 例（可点击触发回调 / 取消时不可点 / 终态无按钮）
- [x] 4. `web/src/App.tsx`：`useOnlineStatus` → `offline` 时 `message.warning("网络已断开，请检查网络连接")` + 记 `abortSource="offline"` + `abort()` 当前流（**不调** `/api/chat/stop`）；恢复 `online` 且存在可续传消息时 `message.success("网络已恢复，点击回答末尾的提示继续")`；结束分支按「来源 + outcome」写 `interrupt` 五态（`offline` / `network` / `expired` / `aborted` / `stopped`）；新增 `handleInterruptClick`（`offline`/`network` 用原 streamId + `initialSeq` 续传，`expired` 转 `handleRegenerate` 用新 streamId）与 `handleRegenerate`（取该条之前的历史 + quote）；离线时点击提示只报 `仍处于离线状态，请检查网络连接`；`interruptDisabled` 复用 loading；落盘/加载经 `sanitizeForStorage` 剔除可续传态；测试 4 例（离线 toast 且无 stop 请求 / 点击刷新带原 streamId 与 Last-Event-ID / 410 变「重新生成」/ 重新生成用新 streamId）
- [x] 5. 文档与门禁：`docs/harness/architecture.md` 重连策略补「离线跳过重试 + 手动续传入口」；`docs/ledger/CORE-LEDGER.md` 记条目；`npm run check:all`；浏览器端到端（模拟 offline → toast + 可点击提示 → `online` 后点击 → Network 校验同 streamId 与 `Last-Event-ID`）

## 依赖关系

- 任务 2 / 3 依赖任务 1（类型与 hook）
- 任务 4 依赖任务 1、2、3
- 任务 5 依赖任务 2、3、4

## 验证方式

- [x] `npm run check:all` 通过（含 `check:harness`、`check:frontend-tdd`）
- [x] 每个任务的 TDD 均保留 Red（失败输出）→ Green（通过输出）证据；对应 spec 验收标准逐条核对
- [x] 浏览器手动验证：`offline` 事件后 Network 只有 1 个 `/api/chat`、无 `/api/chat/stop`；恢复后点击提示，请求头带原 `streamId` 与 `Last-Event-ID`；410 场景提示变「重新生成」
- [x] 回归：用户点「停止生成」仍为静态文案「这条消息已停止」且无刷新入口；服务端中止原因帧仍为纯文本
