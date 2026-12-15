/**
 * 流式回复的显式状态机。
 *
 * 前端原先用 isLoading / streamingId / interrupt / abortSource 四个变量描述
 * 「这条回复处于什么阶段」，组合出的中间态无法穷举、也无法拒绝非法转换。
 * 这里把阶段收成一张表：非法转换返回 null，调用方据此拒绝（而不是静默改状态）。
 */

export type StreamStatus =
  "idle" | "connecting" | "receiving" | "reconnecting" | "done" | "interrupted";

export type StreamAction =
  | "start"
  | "firstData"
  | "reconnect"
  | "finish"
  | "interrupt"
  /** 点击中断提示继续读取（复用原 streamId + Last-Event-ID，槽位按 idle:resume 重建） */
  | "resume";

/** `${当前状态}:${动作}` → 下一状态；表里没有的组合一律非法 */
const TRANSITIONS: Record<string, StreamStatus> = {
  // 新建槽位：首轮生成走 start，续传走 resume
  "idle:start": "connecting",
  "idle:resume": "connecting",
  "connecting:firstData": "receiving",
  "connecting:reconnect": "reconnecting",
  "connecting:finish": "done",
  "connecting:interrupt": "interrupted",
  "receiving:reconnect": "reconnecting",
  "receiving:finish": "done",
  "receiving:interrupt": "interrupted",
  "reconnecting:firstData": "receiving",
  "reconnecting:finish": "done",
  "reconnecting:interrupt": "interrupted",
  // 终态没有出边：槽位随流释放，下一次生成重新从 idle 建槽
};

/** 推进状态；非法转换返回 null，调用方不得当作「状态不变」 */
export function nextStreamStatus(current: StreamStatus, action: StreamAction): StreamStatus | null {
  return TRANSITIONS[`${current}:${action}`] ?? null;
}

/** 是否处于「正在生成」（决定停止按钮、工具栏隐藏、同会话并发锁） */
export function isStreamActive(status: StreamStatus): boolean {
  return status === "connecting" || status === "receiving" || status === "reconnecting";
}
