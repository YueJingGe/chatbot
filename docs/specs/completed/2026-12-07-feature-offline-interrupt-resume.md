# Spec: 断网提示与点击续传

> L2 完整规格 | 启动 2026-12-07 | 路由依据：影响 8 个文件（types / chatStream / 新增 hook / App / MessageList 组件+样式 / 4 个测试）/ 约 300 行

## 背景

当前断网只有 Console 的 `console.warn` 和气泡里的纯文本「（回复中断：网络中断，回复未完成）」，用户既看不到即时反馈，也没有恢复入口：

- 断网瞬间无任何可见提示，要等读超时（最长 10s）+ 3 次退避重试（约 3.5s）才出现一行灰字。
- 已生成的回答被截断后，用户只能重新输入问题——而服务端 run 往往还在 60s 宽限内继续生成，等于白扔一次已付费的生成。
- `streamId` 每次发送现造且只存在 `streamIdRef`（供停止用），没有保存「这条消息的 streamId + 最后收到的 seq」，因此前端没有能力发起续传请求。

目标：断网有即时提示，恢复后用户能一键从断点续上，不重调模型、不重复计费。

## 设计决策

|决策点|选择|理由|
|-|-|-|
|提示时机|监听 `online`/`offline`：断网即时 `message.warning("网络已断开，请检查网络连接")`；恢复在线且存在可续传消息时 `message.success("网络已恢复，点击回答末尾的提示继续")`|浏览器事件比等读超时（最长 10s）快一个数量级|
|离线重试|`navigator.onLine === false` 时 `streamChat` 跳过退避重试，返回 outcome `offline` 并保留 `lastSeq`|避免 3 次必然失败的请求，气泡立刻进入可点击态。注意 `navigator.onLine` 只反映本机网络，代理/VPN 场景可能误判，故仅用于「跳过重试」，不作为唯一的断线判定|
|离线即时中断|`offline` 事件 → App 记中断来源并 `abort()` 当前读流，不等读超时|离线时 `reader.read()` 可能挂到 TCP 超时（数十秒），不主动 abort 则气泡提示比 toast 慢（最长 10s+）；用来源标记（`user`/`offline`）区分「用户停止」与「离线中断」|
|离线时禁止调 stop|离线中断只 abort 本地读流，**绝不调** `/api/chat/stop`|调 stop 会立即 abort 上游 run，60s 宽限续传就没了；本地 abort 只是断开连接，服务端进宽限继续生成并入缓冲，正是可续传的前提|
|中断态承载|`ConversationMessage.interrupt: { kind, text, resume? }` 独立字段，不再把「（回复中断：…）」拼进 `content`|可点击提示需要独立渲染、独立状态与键盘可达性；`content` 是模型产出，不应混入 UI 控件|
|kind 判定|结束写 interrupt 时：`navigator.onLine === false` → `offline`；outcome 为 `error`（重试耗尽）→ `network`；收到 410 → `expired`；outcome 为 `aborted` 且探测到 `stopReason`（`timeout`/`grace`）→ `aborted`；用户主动停止 → `stopped`|五类中断的可用操作不同，必须由「原因」而非文案字符串决定|
|点击刷新|原 `streamId` + 最后收到的 seq（`Last-Event-ID`）续传；`StreamChatOptions` 新增 `initialSeq`|服务端 attach 到原 run，不重调模型、不重复计费。`chatStream` 内部 `lastSeq` 从 0 起算，不注入会把已收到的帧整段重放，造成内容重复|
|run 已被回收（410）|该条提示切换为「上次回复已过期，点击重新生成」，不弹 toast；点击用新 `streamId` 从头生成并替换该条内容。**提示在点击续传收到 410 时才切换，不按时间自动过期**|410 是服务端防止静默重复生成的契约，前端不得改写成整条重发；断线后服务端 run 约 70~85s 才真正回收，本地计时无法与之严格对齐|
|重新生成的历史|取该 assistant 消息**之前**的所有消息（含它自己的 `quote`）重建请求体|无需存 messages 快照，避免 localStorage 膨胀；续传时服务端只 attach、不读 messages|
|用户主动停止|纯文本「这条消息已停止」，不可点击|停止是用户意图的终态，不应出现刷新入口|
|服务端中止（`timeout`/`grace` 原因帧）|纯文本「（回复中断：生成超时，已中止）」，不可点击|上游已 abort 且 run 已终态，点击只会拿到 410|
|持久化|`sanitizeForStorage` 只保留 `stopped` / `aborted` 两种终态 `interrupt`；`offline` / `network` / `expired` 与 `statusMessage` 一律剔除，`toolCalls` 中 `running` 降级为 `unknown`|刷新后不存在可续传的 run，保留可点击提示只会让用户点到 410；终态说明本身仍有阅读价值|

## 数据与接口形态

```ts
// types/conversation.ts
export type InterruptKind = "offline" | "network" | "expired" | "aborted" | "stopped";

export interface InterruptInfo {
  kind: InterruptKind;
  text: string;
  /** 仅 offline / network 携带：服务端 run 可能仍在，可尝试续传 */
  resume?: { streamId: string; lastSeq: number };
}

export interface ConversationMessage {
  // ...
  interrupt?: InterruptInfo;
}
```

```ts
// utils/chatStream.ts
export type StreamChatOutcome = "done" | "aborted" | "error" | "busy" | "offline" | "expired";

interface StreamChatOptions {
  // ...
  /** 续传起点：上次已收到的最大 seq，作为首个请求的 Last-Event-ID */
  initialSeq?: number;
  /** 重试前询问是否仍在线；返回 false 时不再退避，直接返回 offline */
  isOnline?: () => boolean;
}
```

`message` 提示文案（antd message，禁止用 alert/console 替代）：

- 断网：`网络已断开，请检查网络连接`（warning）
- 恢复：`网络已恢复，点击回答末尾的提示继续`（success）
- 离线时点击可续传提示：`仍处于离线状态，请检查网络连接`（warning）
- 过期：不弹 toast，只把该条提示换成「上次回复已过期，点击重新生成」

末尾提示块（原生 `<button>`，键盘可达）按 `kind` 渲染：

|kind|文案|可点击|点击行为|
|-|-|-|-|
|`offline`|网络已断开，点击刷新继续|是|`resume`（原 streamId + seq）|
|`network`|请求异常，请检查网络连接，点击刷新|是|`resume`|
|`expired`|上次回复已过期，点击重新生成|是|`regenerate`（新 streamId）|
|`aborted`|（回复中断：生成超时，已中止）|否|—|
|`stopped`|这条消息已停止|否|—|

## 验收标准

- [x] 触发 `offline` 事件立即出现「网络已断开，请检查网络连接」；恢复 `online` 且存在可续传消息时出现「网络已恢复，点击回答末尾的提示继续」
- [x] 离线中断不调用 `/api/chat/stop`（Network 面板只有首次 `/api/chat`，无 stop 请求）；服务端日志在宽限期后不被 stop 路径中止
- [x] 断网 60s 内恢复后点击提示：请求带原 `streamId` + `Last-Event-ID`（等于上次最大 seq），内容无重复、不重新调用模型，续到 `[DONE]` 后提示消失
- [x] 服务端返回 410 时：该条提示切换为「上次回复已过期，点击重新生成」，不弹额外 toast
- [x] 点击「重新生成」：用新 `streamId` 生成，旧内容被替换，成功后提示消失
- [x] 续传/重新生成进行中，该提示进入禁用态（不可重复点击），输入区与停止按钮按既有加载态行为
- [x] 服务端中止原因帧（`生成超时，已中止` / `连接断开超时，生成已中止`）仍为纯文本，不可点击
- [x] 用户主动「停止生成」后只留「这条消息已停止」静态文案，不出现刷新入口
- [x] 末尾提示块为原生 `<button>`，`aria-label` 可读，可 Tab 聚焦并回车触发
- [x] TDD：若新增/修改/修复前端组件、hook、工具函数、状态或交互行为，已按 `.agents/skills/test-driven-development/SKILL.md` 执行 Red-Green-Refactor，并保留同目录 `*.test.ts(x)`；修 bug 时保留失败测试输出作为 Red 证据。

## 涉及模块

- 前端类型：`web/src/types/conversation.ts`（`InterruptKind` / `InterruptInfo` / `ConversationMessage.interrupt`）
- 前端工具：`web/src/utils/chatStream.ts`（`StreamChatOutcome` 含 `offline` / `expired`、`initialSeq` 注入、`isOnline` 跳过重试）
- 前端 hook：`web/src/hooks/useOnlineStatus.ts`（新增，监听 `online`/`offline`）+ 同目录测试
- 前端状态与流程：`web/src/App.tsx`（断网 toast、离线中断标记、`handleInterruptClick` 单入口分发续传 / 重新生成、中断态写入）
- 前端组件：`web/src/components/MessageList/index.tsx` + `index.module.less`（可点击提示块，替代纯文本中断行）+ 同目录测试
- 测试：`web/src/utils/chatStream.test.ts`、`web/src/App.test.tsx` 必改；`web/src/components/MessageList/index.test.tsx` 新增提示块用例
- 文档：`docs/harness/architecture.md`（重连策略补「离线跳过重试 + 手动续传入口」一行）、`docs/ledger/CORE-LEDGER.md`（条目）

## 范围外

- 不改服务端：`410` 语义、`GRACE_MS=60s`、`RETENTION_MS=15s`、SSE 帧格式与 `/api/chat` 契约全部不动
- 不做自动续传：恢复在线后必须由用户点击，避免在用户不知情时消耗生成
- 不保证刷新页面/重开标签后的续传：run 在进程内，且 `sanitizeForStorage` 会剔除可续传的 `interrupt`，刷新后只能重新生成
- 不改退避序列、重试次数、读超时阈值与 `: ping` 心跳周期
- 不做请求级离线队列：离线时点发送仍走既有失败路径（请求失败 → 写入 `offline` 中断提示），不排队重放、不自动续传
