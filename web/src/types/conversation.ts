/** 引用文本随请求体 messages 独立项发送时携带的 mimeType 标记 */
export const REF_TEXT_MIME_TYPE = "ref_text/plain";

/** 工具调用卡片的运行态：unknown 为流中断等无法确认结果的终态 */
export type ToolCallStatus = "running" | "success" | "error" | "unknown";

/**
 * 回复被中断的原因：决定气泡末尾能否以及如何恢复
 * - offline：本机断网，可续传
 * - network：在线但请求/流失败，可续传
 * - expired：服务端已回收该 run（410），只能重新生成
 * - aborted：服务端主动中止（超时/宽限），不可恢复
 * - stopped：用户主动停止，不可恢复
 */
export type InterruptKind = "offline" | "network" | "expired" | "aborted" | "stopped";

export interface InterruptInfo {
  kind: InterruptKind;
  /** 展示在气泡末尾的说明文案 */
  text: string;
  /** 仅 offline / network 携带：服务端 run 可能仍在，可尝试续传 */
  resume?: { streamId: string; lastSeq: number };
}

export interface ToolCallRecord {
  /** 服务端 toolCallId，用于把 tool_result 归位到对应卡片 */
  id: string;
  tool: string;
  /** 工具入参；服务端解析失败时为 null */
  args: unknown;
  status: ToolCallStatus;
  /** 成功时的结果文本 */
  result?: string;
  /** 失败时的错误文本 */
  error?: string;
  /** 执行前的提示文案 */
  message?: string;
}

export interface ConversationMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  statusMessage?: string;
  /** 本条 assistant 消息产生的工具调用记录，按产生顺序排列 */
  toolCalls?: ToolCallRecord[];
  /** 发送前选中的引用文本；随消息持久化，用于气泡内引用行展示 */
  quote?: string;
  /** 本条回复被中断时的原因与可恢复信息；成功结束时为空 */
  interrupt?: InterruptInfo;
}

export interface Conversation {
  id: string;
  title: string;
  messages: ConversationMessage[];
  createdAt: number;
  updatedAt: number;
}
