/** 断线重连的退避序列（毫秒），长度即最大重试次数 */
const RETRY_DELAYS = [500, 1000, 2000];
/** 抖动上限，避免多个客户端同时重连 */
const JITTER_MAX = 200;
/** 连续多久收不到任何字节（含 `: ping` 心跳）就判定为断流；必须大于服务端心跳周期 */
const READ_TIMEOUT_MS = 10_000;
/** 单次探测的自身期限：服务端不响应时不能让 await 无限挂起 */
const PROBE_TIMEOUT_MS = 3_000;
const CHAT_ENDPOINT = "/api/chat";
const PROBE_ENDPOINT = "/api/chat/stream";

/** 同一 streamId 正在进行中的连接，防止重连期间并发开流 */
const activeStreams = new Set<string>();

export interface SSEEvent {
  /** 来自 `id:` 字段的帧序号 */
  id?: string;
  data: string;
}

/**
 * 纯字符串解析：按行处理 SSE 帧，未完成的尾行留在 rest 里等下一次拼接。
 * 注释帧（`: ping`）与非 data/id 字段一律忽略。
 */
export function parseSSE(input: string): { events: SSEEvent[]; rest: string } {
  const lines = input.split("\n");
  let rest = lines.pop() ?? "";
  const events: SSEEvent[] = [];

  let currentId: string | undefined;
  let dataLines: string[] = [];

  const flush = () => {
    if (dataLines.length === 0) return;
    events.push({ id: currentId, data: dataLines.join("\n") });
    currentId = undefined;
    dataLines = [];
  };

  for (const rawLine of lines) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (line === "") {
      flush();
      continue;
    }
    if (line.startsWith(":")) continue;

    const separator = line.indexOf(":");
    const field = separator === -1 ? line : line.slice(0, separator);
    let value = separator === -1 ? "" : line.slice(separator + 1);
    if (value.startsWith(" ")) value = value.slice(1);

    if (field === "data") dataLines.push(value);
    else if (field === "id") currentId = value;
  }

  // 事件还没等到分隔空行：把已解析的行重建回 rest，不能丢状态
  if (dataLines.length > 0 || currentId !== undefined) {
    const pending: string[] = [];
    if (currentId !== undefined) pending.push(`id: ${currentId}`);
    for (const line of dataLines) pending.push(`data: ${line}`);
    rest = `${pending.join("\n")}\n${rest}`;
  }

  return { events, rest };
}

export type StreamChatOutcome = "done" | "aborted" | "error" | "busy" | "offline" | "expired";

/** 服务端对流的事实状态：
 * - running：还在生成，断线是网络问题
 * - finished / aborted：已终态，前端只是没收到终帧
 * - missing：缓冲已回收，续传不可能
 * - unknown：探测本身失败，按原逻辑处理
 */
export type StreamProbeState = "running" | "finished" | "aborted" | "missing" | "unknown";

export interface StreamProbeResult {
  state: StreamProbeState;
  /** 服务端已下发的最大帧序号；missing / unknown 时为 0 */
  lastSeq: number;
  stopReason?: string | null;
}

/**
 * 核对服务端流状态：重试耗尽前用它区分「终帧丢了」与「服务端卡住」。
 * 探测失败一律归为 unknown，由调用方回退到原有错误语义。
 */
export async function probeStreamStatus(
  streamId: string,
  options: { fetchImpl?: typeof fetch; signal?: AbortSignal; timeoutMs?: number } = {}
): Promise<StreamProbeResult> {
  const { fetchImpl = fetch, signal, timeoutMs = PROBE_TIMEOUT_MS } = options;
  if (!streamId) return { state: "unknown", lastSeq: 0 };

  // 探测必须自带期限：调用方（会话槽位）在它返回前无法收尾，无限挂起会一直占着并发名额
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error("探测超时"));
    }, timeoutMs);
  });
  const onOuterAbort = () => controller.abort();
  signal?.addEventListener("abort", onOuterAbort, { once: true });

  try {
    const response = await Promise.race([
      fetchImpl(`${PROBE_ENDPOINT}/${encodeURIComponent(streamId)}`, {
        method: "GET",
        signal: controller.signal,
      }),
      timeout,
    ]);
    if (response.status === 404) return { state: "missing", lastSeq: 0 };
    if (!response.ok) return { state: "unknown", lastSeq: 0 };

    const body = (await response.json()) as {
      status?: string;
      lastSeq?: number;
      stopReason?: string | null;
    };
    const lastSeq = Number(body?.lastSeq);
    if (!Number.isFinite(lastSeq) || lastSeq < 0) return { state: "unknown", lastSeq: 0 };

    const stopReason = body?.stopReason ?? null;
    if (body?.status === "running") return { state: "running", lastSeq, stopReason };
    if (body?.status === "finished") return { state: "finished", lastSeq, stopReason };
    if (body?.status === "aborted") return { state: "aborted", lastSeq, stopReason };
    return { state: "unknown", lastSeq: 0 };
  } catch {
    return { state: "unknown", lastSeq: 0 };
  } finally {
    if (timer) clearTimeout(timer);
    signal?.removeEventListener("abort", onOuterAbort);
  }
}

export interface StreamChatResult {
  outcome: StreamChatOutcome;
  /** 已消费到的最大帧序号，用于下一次续传 */
  lastSeq: number;
  error?: string;
  /** 服务端已自行中止时的原因（timeout / grace），供调用方写兜底文案 */
  stopReason?: string | null;
}

export interface StreamChatOptions {
  messages: unknown[];
  streamId?: string;
  signal?: AbortSignal;
  onFrame: (frame: unknown) => boolean | void;
  onStatus?: (text: string | undefined) => void;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  jitter?: () => number;
  /** 连续多久收不到任何字节就按断流处理（默认 10s，须大于服务端心跳周期） */
  readTimeoutMs?: number;
  /** 续传起点：上次已收到的最大 seq，作为首个请求的 Last-Event-ID */
  initialSeq?: number;
  /** 重试前询问是否仍在线；返回 false 时不再退避，直接返回 offline */
  isOnline?: () => boolean;
  /** 重试耗尽前的服务端核对，默认走 probeStreamStatus；测试可注入 */
  probeImpl?: (streamId: string) => Promise<StreamProbeResult>;
}

function defaultSleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

function isAbortError(error: unknown) {
  return error instanceof Error && error.name === "AbortError";
}

function toErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

/** 连接没报错但也没有任何数据：既不是 abort，也不代表彻底失败，按断流处理即可 */
class ReadTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`SSE 读取超时：${timeoutMs}ms 内没有收到任何数据`);
    this.name = "ReadTimeoutError";
  }
}

/** 给单次 read 加超时；超时只 reject，由调用方按断流处理 */
function readChunk(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  timeoutMs: number
): Promise<ReadableStreamReadResult<Uint8Array>> {
  if (timeoutMs <= 0) return reader.read();

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ReadTimeoutError(timeoutMs)), timeoutMs);
  });

  // 任何数据（含心跳注释帧）到达都会让 read 先 settle，同时清掉定时器
  return Promise.race([reader.read(), timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/** 读一轮响应：正常结束（收到 [DONE]）、调用方要求停止，或中途断流 */
async function readStream(
  body: ReadableStream<Uint8Array>,
  handlers: {
    onFrame: (frame: unknown) => boolean | void;
    onSeq: (seq: number) => void;
  },
  signal?: AbortSignal,
  readTimeoutMs = READ_TIMEOUT_MS
): Promise<{ done: boolean; stopped: boolean }> {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let done = false;
  let stopped = false;

  // fetch 的 abort 不保证能唤醒挂起的 read，主动 cancel 让本轮立即结束
  const onAbort = () => {
    reader.cancel().catch(() => {});
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  try {
    readLoop: while (true) {
      const { done: finished, value } = await readChunk(reader, readTimeoutMs);
      if (finished) break;

      // 网络分块不等于 SSE 帧：保留未完成行，同时缓存跨块 UTF-8 字节
      buffer += decoder.decode(value, { stream: true });
      const parsed = parseSSE(buffer);
      buffer = parsed.rest;

      for (const event of parsed.events) {
        if (event.id) {
          const seq = Number(event.id);
          if (Number.isFinite(seq)) handlers.onSeq(seq);
        }
        if (event.data.trim() === "[DONE]") {
          done = true;
          break readLoop;
        }
        try {
          if (handlers.onFrame(JSON.parse(event.data)) === false) {
            stopped = true;
            break readLoop;
          }
        } catch (error) {
          // 单帧坏掉不应炸掉整条流
          console.warn("SSE 帧解析失败，已忽略:", error, event.data);
        }
      }
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    // 提前退出时主动释放连接，不等服务端关闭
    await reader.cancel().catch(() => {});
  }

  return { done, stopped };
}

/**
 * 建立（或续传）一条聊天流。
 *
 * - 未收到 `[DONE]` 就断流 → 指数退避重连，带 `Last-Event-ID` 从断点续传
 * - 4xx（含 410 过期）不重试，5xx 与网络错误可重试
 * - 同一 streamId 已有连接时立即返回 `busy`，避免并发开流
 */
export async function streamChat(options: StreamChatOptions): Promise<StreamChatResult> {
  const {
    messages,
    streamId,
    signal,
    onFrame,
    onStatus,
    fetchImpl = fetch,
    sleep = defaultSleep,
    jitter = () => Math.floor(Math.random() * JITTER_MAX),
    readTimeoutMs = READ_TIMEOUT_MS,
    initialSeq,
    isOnline,
    probeImpl,
  } = options;

  const lockKey = streamId ?? "";
  if (lockKey) {
    if (activeStreams.has(lockKey)) return { outcome: "busy", lastSeq: 0 };
    activeStreams.add(lockKey);
  }

  // 续传语义由「调用方是否提供 initialSeq」决定，而不是序号大小：
  // 零帧续传（initialSeq === 0）同样必须带 Last-Event-ID，否则服务端会当成首次生成
  const explicitResume = initialSeq !== undefined;
  let lastSeq = initialSeq ?? 0;
  let attempt = 0;
  /** 探测确认服务端已完成、只是尾帧缺失时，允许一次不计入重试的补读 */
  let rescued = false;
  const canRetry = () => attempt < RETRY_DELAYS.length;
  const probe = probeImpl ?? ((id: string) => probeStreamStatus(id, { fetchImpl, signal }));
  /** 离线时不自救：重试必然失败，把控制权交回给「点击刷新」 */
  const offlineNow = () => isOnline !== undefined && !isOnline();

  /**
   * 退避等待必须能被中止打断：用户点停止/关页后，不能还占着会话槽位空等满退避
   */
  let onAbort: (() => void) | undefined;
  const abortPromise = new Promise<void>((resolve) => {
    if (!signal) return;
    if (signal.aborted) return resolve();
    onAbort = () => resolve();
    signal.addEventListener("abort", onAbort, { once: true });
  });

  const backoff = async () => {
    const delay = RETRY_DELAYS[attempt] + jitter();
    attempt += 1;
    onStatus?.(`网络不稳定，正在重连（${attempt}/${RETRY_DELAYS.length}）…`);
    await Promise.race([sleep(delay), abortPromise]);
  };

  /**
   * 失败收尾前统一核对服务端：重试耗尽不等于失败。
   * 返回 `{ resume: true }` 表示服务端还有未读尾帧，应免退避补读一次。
   */
  const settleAfterFailure = async (
    fallbackError: string
  ): Promise<{ resume: true } | { resume: false; result: StreamChatResult }> => {
    const probed = lockKey ? await probe(lockKey) : { state: "unknown" as const, lastSeq: 0 };
    if (signal?.aborted) return { resume: false, result: { outcome: "aborted", lastSeq } };
    if (probed.state === "missing") {
      return { resume: false, result: { outcome: "expired", lastSeq } };
    }
    if (probed.state === "finished" || probed.state === "aborted") {
      // 终帧/中止帧可能已写进缓冲：补读一次比猜状态更准确
      if (probed.lastSeq > lastSeq && !rescued) {
        rescued = true;
        return { resume: true };
      }
      if (probed.state === "finished") {
        // 补读过仍有缺口：内容确实丢了，不能把截断回答当完成（否则调用方会清空引用）
        if (probed.lastSeq > lastSeq) {
          return { resume: false, result: { outcome: "error", lastSeq, error: fallbackError } };
        }
        return { resume: false, result: { outcome: "done", lastSeq } };
      }
      // 服务端已自行中止：重试与续传都无意义，把原因交回给调用方
      return {
        resume: false,
        result: { outcome: "aborted", lastSeq, stopReason: probed.stopReason ?? null },
      };
    }
    return { resume: false, result: { outcome: "error", lastSeq, error: fallbackError } };
  };

  try {
    while (true) {
      if (signal?.aborted) return { outcome: "aborted", lastSeq };

      let response: Response;
      try {
        response = await fetchImpl(CHAT_ENDPOINT, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            // 显式续传 / 补读 / 已收到过帧时必须带；普通重试的零帧首请求不带，
            // 避免服务端从未接到首请求就被误判为过期
            ...(explicitResume || rescued || lastSeq > 0
              ? { "Last-Event-ID": String(lastSeq) }
              : {}),
          },
          body: JSON.stringify({ ...(streamId ? { streamId } : {}), messages }),
          signal,
        });
      } catch (error) {
        if (isAbortError(error)) return { outcome: "aborted", lastSeq };
        if (offlineNow()) return { outcome: "offline", lastSeq };
        if (!canRetry()) {
          const verdict = await settleAfterFailure(toErrorMessage(error));
          if (verdict.resume) continue;
          return verdict.result;
        }
        await backoff();
        continue;
      }

      if (!response.ok) {
        // 410：续传目标已被回收，只能重新生成；其余 4xx 是请求本身有问题，重试无意义
        if (response.status === 410) return { outcome: "expired", lastSeq };
        if (response.status >= 500) {
          if (canRetry()) {
            await backoff();
            continue;
          }
          const verdict = await settleAfterFailure(`请求失败: ${response.status}`);
          if (verdict.resume) continue;
          return verdict.result;
        }
        return { outcome: "error", lastSeq, error: `请求失败: ${response.status}` };
      }

      if (!response.body) return { outcome: "error", lastSeq, error: "响应缺少流式正文" };

      try {
        const { done, stopped } = await readStream(
          response.body,
          {
            onFrame,
            onSeq: (seq) => {
              lastSeq = seq;
            },
          },
          signal,
          readTimeoutMs
        );

        // stopped 是调用方（如收到服务端错误帧）主动要求结束，不应重试
        if (done || stopped) return { outcome: "done", lastSeq };
      } catch (error) {
        // 断网时 reader.read() 会 reject：这属于断流，走重连而不是直接报错
        if (isAbortError(error)) return { outcome: "aborted", lastSeq };
        console.warn("流读取中断，尝试重连:", toErrorMessage(error));
      }
      if (signal?.aborted) return { outcome: "aborted", lastSeq };
      if (offlineNow()) return { outcome: "offline", lastSeq };

      if (!canRetry()) {
        const verdict = await settleAfterFailure("网络中断，回复未完成");
        if (verdict.resume) continue;
        return verdict.result;
      }

      await backoff();
    }
  } finally {
    if (onAbort) signal?.removeEventListener("abort", onAbort);
    if (lockKey) activeStreams.delete(lockKey);
  }
}
