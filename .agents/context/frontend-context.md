# 前端上下文

> 写前端代码时必读。每次改 `web/src/**` 前先扫一遍。

## 概览

- 技术栈：React 19 + Vite 7 + TypeScript 5.9 + Less
- 状态管理：原生 React Hooks（**无** Redux/Zustand/MobX）
- UI 库：antd（Button / List / Tooltip / Empty / message 等）
- 通信：fetch + ReadableStream 消费 SSE，封装在 `web/src/utils/chatStream.ts`
- 持久化：localStorage（仅前端 store，不走后端）
- 路径别名：暂无，使用相对路径 `../types/xxx`

## 数据流

```text
用户输入 → InputArea → App.sendMessage()
  → 占槽 slots[conversationId] → utils/chatStream.streamChat()
  → POST /api/chat（SSE 流）→ parseSSE 逐帧 → onFrame 回调
  → App 按 conversationId 累积消息并刷新槽位状态
  → MessageList 渲染（流式中的那条不渲染工具栏）

断线 → streamChat 退避续传（带 Last-Event-ID）→ 槽位状态经 utils/streamState 状态机流转

侧边栏点击 → ConversationSidebar → App.handleSelectConversation
  → useConversation.switchConversation
  → 切换 activeId，触发 messages 重渲染
```

## 组件清单

|组件|职责|关键 props / state|备注|
|-|-|-|-|
|[App.tsx](../../web/src/App.tsx)|顶层容器，编排子组件与流式入口（runStream / handleStop / handleRegenerate）|slots / inputText / isAtBottom / quote（isLoading 派生）|SSE 消费已抽到 utils/chatStream.ts|
|[MessageList](../../web/src/components/MessageList/index.tsx)|渲染消息列表|messages|必须 `memo`；每条带 `data-message-id` 用于滚动定位|
|[InputArea](../../web/src/components/InputArea/index.tsx)|输入框 + 发送按钮|inputText / setInputText / isLoading / sendMessage|必须 `memo`|
|[ScrollToBottomButton](../../web/src/components/ScrollToBottomButton/index.tsx)|滚到底部悬浮按钮|visible / onClick|必须 `memo`|
|[ConversationSidebar](../../web/src/components/ConversationSidebar/index.tsx)|左侧历史会话栏|conversations / activeId / onNewConversation / onSelectConversation|必须 `memo`；≤900px 隐藏|
|[QuestionHistoryPanel](../../web/src/components/QuestionHistoryPanel/index.tsx)|右侧当前会话 question 列表|questions / onSelectQuestion|必须 `memo`；hover 展开|
|[useConversation](../../web/src/hooks/useConversation.ts)|会话管理 hook|见返回值|localStorage 持久化 + debounce 300ms|
|[ToolCard](../../web/src/components/ToolCard/index.tsx)|工具调用卡片（可折叠）|call: ToolCallRecord|必须 `memo`；按 toolCallId 归位，ok 决定成功/失败|
|[SelectionToolbar](../../web/src/components/SelectionToolbar/index.tsx)|文本选中引用浮层|text / rect / visible / onQuote|必须 `memo`；按视口坐标定位|
|[PlatformFooter](../../web/src/components/PlatformFooter/index.tsx)|页脚平台信息|platform: PlatformInfo|必须 `memo`|

## 状态归属

|状态|位置|原因|
|-|-|-|
|`messages`|App（通过 `useConversation` 间接管理）|全局唯一，会话切换时整体替换|
|`conversations` / `activeId`|`useConversation`|会话管理逻辑封装在 hook 内|
|`slots`|App|按 `conversationId` 计活跃流，是并发名额与消息写入目标的唯一事实源|
|`inputText` / `isAtBottom` / `quote`|App|输入、滚动与引用状态，跨组件使用|
|`isLoading`|App，由 `activeSlot` 派生|不另存一份，避免与槽位不同步|
|组件内部 UI 状态|各组件|例：`ToolCard` / `QuestionHistoryPanel` 的 `expanded`、选区浮层|

**原则**：会话、消息与流状态集中在 `useConversation` 与 `App`；组件内只允许纯 UI 态。禁止在组件里复制一份消息或流状态——组件卸载会连数据一起丢；也不要为了“就近”把会话级数据下沉到子组件。

## 流式客户端

> 失败语义与服务端产物的对应关系以 `docs/harness/architecture.md`「客户端失败语义（契约）」为准；本节只记客户端自身的实现选型与参数。

|项|当前实现|
|-|-|
|文件落点|`utils/chatStream.ts`（`parseSSE` / `streamChat` / `probeStreamStatus`）、`utils/streamState.ts`（六态状态机）、`App.tsx`（`runStream` / `handleStop` / `handleRegenerate` / `handleInterruptClick`）|
|重试|断流后 500/1000/2000ms 退避（叠加 0~200ms 抖动），最多 3 次；4xx 不重试；`abort` 立即打断退避，不占槽位空等|
|读超时|连续 10s 收不到任何字节（含 `: ping` 心跳）判定断流；`signal.abort()` 时优先返回 aborted|
|耗尽前核对|用完重试后先 `GET /api/chat/stream/:streamId`（自带 3s 超时，超时按 `unknown`）：`finished` / `aborted` 且服务端有更多帧 → 免退避补读一次（只补一次）；`finished` 无缺口 → `done`；补读后仍有缺口 → `error`（不得把截断回答当完成）；`aborted` 无缺口 → `aborted`；`missing` → `expired`；`running` / 探测失败 → `error`|
|并发|当前 `MAX_CONCURRENT_STREAMS=3`；名额按 `Record<conversationId, StreamSlot>` 计活跃流，续传与重新生成占用同一池；同一会话任一时刻至多一条流；服务端按 `streamId` 建 run、不按会话限流，全局仅受 `backend-context.md` 的 `MAX_RUNS` 兜底|
|状态机|`idle` / `connecting` / `receiving` / `reconnecting` / `done` / `interrupted` 六态；非法转换返回 `null` 必须忽略；原地转换不触发渲染|
|中断五态|`offline` / `network` 带 `resume{streamId,lastSeq}` 可点；`expired` 点击用新 `streamId` 重新生成；`aborted` / `stopped` 静态不可点。文案：offline「网络已断开，点击刷新继续」、network「请求异常，请检查网络连接，点击刷新」、expired「上次回复已过期，点击重新生成」、stopped「这条消息已停止」|
|持久化清洗|`useConversation.ts` 的 `sanitizeForStorage`：`interrupt` 仅留 `stopped` / `aborted`，剔除 `offline` / `network` / `expired` 与 `statusMessage`；`toolCalls` 中 `running` 降级为 `unknown`|
|消息工具栏|复制与重新生成同栏；流式接收中的消息不渲染工具栏；「重新生成」只给最后一条 assistant，用新 `streamId` 重跑并先清空该条旧工具卡片|
|引用|仅当收到 `[DONE]`、无服务端错误且引用未被用户改动时清空；网络中断 / 主动中断 / 服务端错误均保留|

状态转移（`${当前状态}:${动作}` → 下一状态，表外组合一律非法、调用方必须忽略）：

|当前状态|`start`|`resume`|`firstData`|`reconnect`|`finish`|`interrupt`|
|-|-|-|-|-|-|-|
|`idle`|`connecting`|`connecting`|—|—|—|—|
|`connecting`|—|—|`receiving`|`reconnecting`|`done`|`interrupted`|
|`receiving`|—|—|—|`reconnecting`|`done`|`interrupted`|
|`reconnecting`|—|—|`receiving`|—|`done`|`interrupted`|
|`done` / `interrupted`|—|—|—|—|—|—|

终态没有出边：槽位随流释放，下一次生成重新从 `idle` 建槽；`isStreamActive`（`connecting` / `receiving` / `reconnecting`）决定停止按钮、工具栏隐藏与同会话并发锁。

## localStorage keys

|key|类型|用途|
|-|-|-|
|`chatbot_conversations`|`Conversation[]`|所有历史会话|
|`chatbot_active_id`|`string`|当前激活会话 ID|
|`chatbot_quote`|`string`|输入框引用文本|

修改持久化结构时必须考虑向后兼容（`loadConversations` 已 try-catch 兜底）。

## 关键约束

组件 / 状态 / CSS / 列表渲染红线见 `docs/harness/frontend-rules.md`。本文件补充项目特有约定：

- **消息 ID 一律 `crypto.randomUUID()`**：与后端 / 滚动定位 / localStorage 一致
- **响应式断点**：≤900px 隐藏 sidebar；≤480px 全宽 + 紧凑样式
- **BEM element 禁连字符**：详见 [docs/reference/naming.md](../../docs/reference/naming.md)
- **复制统一走 `utils/copy.ts` 的 `copyToClipboard`**：Clipboard API 不可用或抛错时降级 `document.execCommand("copy")`；新增复制入口（消息、工具卡片、菜单）禁止另写一套

## 测试

- 工具链：Vitest + Testing Library + jsdom；初始化文件为 `web/src/test-utils/vitest.setup.ts`。
- 测试文件与被测源码同目录，命名为 `*.test.ts(x)`；由 `web/vitest.config.ts` 发现。
- 测试规范见 [docs/harness/frontend-testing.md](../../docs/harness/frontend-testing.md)；执行命令为 `npm run test --workspace=web`。

## 已知技术债

- `web/tsconfig.tsbuildinfo` 被提交了，应在 `.gitignore` 排除（运行 `tsc -b` 自动生成）
- 暂无错误边界（Error Boundary），单条消息渲染失败会拖垮整个列表
- `useConversation` 的 `getConversationTitle` 在每次 `updateMessages` 调用时执行，频繁输入场景有微小性能损耗
- antd 全量引入，bundle size 较大（742 kB / gzip 240 kB），后续可按需引入

## 调试技巧

- 浏览器 DevTools → Application → Local Storage 看 `chatbot_*` key
- 流式响应调试：Network → chat 请求 → EventStream tab
- 滚动定位：选中元素加 `data-message-id` 属性后用 `scrollIntoView({block: 'center'})`
- antd 样式覆盖：CSS Module 类名优先，antd 自带类用 `:global` 包裹
