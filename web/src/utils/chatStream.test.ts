import { describe, expect, it, vi } from "vitest";

import { parseSSE, probeStreamStatus, streamChat } from "./chatStream";

/** 构造一个直接把 chunks 一次性推完的 SSE 响应 */
function sseResponse(chunks: string[], init: { status?: number } = {}) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, { status: init.status ?? 200 });
}

/** 不会自行关闭的流：只有 reader.cancel() 才结束 */
function hangingResponse(chunks: string[]) {
  const encoder = new TextEncoder();
  const cancel = vi.fn();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
    },
    cancel,
  });
  return { response: new Response(stream, { status: 200 }), cancel };
}

/** 按间隔逐块推送的流：验证读超时计时会被到达的数据重置 */
function pacedResponse(chunks: string[], intervalMs: number) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const chunk of chunks) {
        await new Promise((resolve) => setTimeout(resolve, intervalMs));
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, { status: 200 });
}

function createRecorder() {
  const frames: unknown[] = [];
  const statuses: (string | undefined)[] = [];
  return {
    frames,
    statuses,
    onFrame: (frame: unknown) => {
      frames.push(frame);
    },
    onStatus: (text: string | undefined) => statuses.push(text),
  };
}

describe("parseSSE", () => {
  it("解析 id 与 data，空行分隔事件", () => {
    const { events, rest } = parseSSE('id: 7\ndata: {"chunk":"a"}\n\n');

    expect(events).toEqual([{ id: "7", data: '{"chunk":"a"}' }]);
    expect(rest).toBe("");
  });

  it("兼容 data: 无空格与 CRLF", () => {
    const { events } = parseSSE('data:{"chunk":"a"}\r\n\r\n');

    expect(events).toEqual([{ id: undefined, data: '{"chunk":"a"}' }]);
  });

  it("忽略注释心跳帧", () => {
    const { events, rest } = parseSSE(": ping\n\n");

    expect(events).toEqual([]);
    expect(rest).toBe("");
  });

  it("半行留在 rest 中，拼上后续分块后可解析", () => {
    const first = parseSSE('data: {"chunk":"你');
    expect(first.events).toEqual([]);

    const second = parseSSE(`${first.rest}好"}\n\n`);
    expect(second.events).toEqual([{ id: undefined, data: '{"chunk":"你好"}' }]);
  });

  it("注释帧在任意位置被切断也不影响后续数据帧", () => {
    const first = parseSSE(": pi");
    expect(first.events).toEqual([]);

    const second = parseSSE(`${first.rest}ng\n\ndata: {"chunk":"a"}\n\n`);
    expect(second.events).toEqual([{ id: undefined, data: '{"chunk":"a"}' }]);
  });

  it("多行 data 合并为一个事件", () => {
    const { events } = parseSSE("data: a\ndata: b\n\n");

    expect(events).toEqual([{ id: undefined, data: "a\nb" }]);
  });

  it("id 行与 data 行被拆到不同分块时仍保留序号", () => {
    const first = parseSSE("id: 7\n");
    expect(first.events).toEqual([]);

    const second = parseSSE(`${first.rest}data: {"chunk":"a"}\n\n`);
    expect(second.events).toEqual([{ id: "7", data: '{"chunk":"a"}' }]);
  });

  it("data 行完整但事件分隔符未到时，后续分块不丢该事件", () => {
    const first = parseSSE('data: {"chunk":"a"}\n');
    expect(first.events).toEqual([]);

    const second = parseSSE(`${first.rest}\n`);
    expect(second.events).toEqual([{ id: undefined, data: '{"chunk":"a"}' }]);
    expect(second.rest).toBe("");
  });
});

describe("streamChat", () => {
  it("正常流：转发帧、记录 seq 并在 [DONE] 后结束", async () => {
    const recorder = createRecorder();
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        sseResponse([
          'id: 1\ndata: {"chunk":"a"}\n\n',
          'id: 2\ndata: {"chunk":"b"}\n\n',
          "data: [DONE]\n\n",
        ])
      );

    const result = await streamChat({
      streamId: "s1",
      messages: [],
      onFrame: recorder.onFrame,
      onStatus: recorder.onStatus,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(result.outcome).toBe("done");
    expect(result.lastSeq).toBe(2);
    expect(recorder.frames).toEqual([{ chunk: "a" }, { chunk: "b" }]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("请求体带 streamId，续传时带 Last-Event-ID", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(sseResponse(['id: 5\ndata: {"chunk":"a"}\n\n']))
      .mockResolvedValueOnce(sseResponse(["data: [DONE]\n\n"]));

    await streamChat({
      streamId: "s1",
      messages: [{ role: "user", content: "hi" }],
      onFrame: () => {},
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleep: async () => {},
      jitter: () => 0,
    });

    const [firstUrl, firstInit] = fetchMock.mock.calls[0];
    expect(firstUrl).toBe("/api/chat");
    expect(JSON.parse(firstInit.body)).toEqual({
      streamId: "s1",
      messages: [{ role: "user", content: "hi" }],
    });
    expect(firstInit.headers["Last-Event-ID"]).toBeUndefined();

    const [, secondInit] = fetchMock.mock.calls[1];
    expect(secondInit.headers["Last-Event-ID"]).toBe("5");
  });

  it("断流后按 500/1000/2000 退避重连，并从断点续上", async () => {
    const recorder = createRecorder();
    const sleeps: number[] = [];
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(sseResponse(['id: 1\ndata: {"chunk":"a"}\n\n']))
      .mockResolvedValueOnce(sseResponse(['id: 2\ndata: {"chunk":"b"}\n\n']))
      .mockResolvedValueOnce(sseResponse(['id: 3\ndata: {"chunk":"c"}\n\n']))
      .mockResolvedValueOnce(sseResponse(["data: [DONE]\n\n"]));

    const result = await streamChat({
      streamId: "s1",
      messages: [],
      onFrame: recorder.onFrame,
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      jitter: () => 0,
    });

    expect(result.outcome).toBe("done");
    expect(sleeps).toEqual([500, 1000, 2000]);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(recorder.frames).toEqual([{ chunk: "a" }, { chunk: "b" }, { chunk: "c" }]);
  });

  it("重连中通过 onStatus 上报进度", async () => {
    const recorder = createRecorder();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(sseResponse(['id: 1\ndata: {"chunk":"a"}\n\n']))
      .mockResolvedValueOnce(sseResponse(["data: [DONE]\n\n"]));

    await streamChat({
      streamId: "s1",
      messages: [],
      onFrame: recorder.onFrame,
      onStatus: recorder.onStatus,
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleep: async () => {},
      jitter: () => 0,
    });

    expect(recorder.statuses).toContain("网络不稳定，正在重连（1/3）…");
  });

  it("超过 3 次重连仍断流时返回 error", async () => {
    const sleeps: number[] = [];
    const fetchMock = vi.fn().mockImplementation(async () => sseResponse([]));

    const result = await streamChat({
      streamId: "s1",
      messages: [],
      onFrame: () => {},
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      jitter: () => 0,
    });

    expect(result.outcome).toBe("error");
    // 4 次断流重试 + 1 次服务端状态核对
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(sleeps).toEqual([500, 1000, 2000]);
  });

  it.each([
    [410, "expired"],
    [400, "error"],
    [404, "error"],
  ] as const)("%i 不重试，直接返回 %s", async (status, outcome) => {
    const sleeps: number[] = [];
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status }));

    const result = await streamChat({
      streamId: "s1",
      messages: [],
      onFrame: () => {},
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });

    expect(result.outcome).toBe(outcome);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sleeps).toEqual([]);
  });

  it("非法 JSON 帧只 warn 不中断", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const recorder = createRecorder();
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        sseResponse(["data: {oops\n\n", 'data: {"chunk":"ok"}\n\n', "data: [DONE]\n\n"])
      );

    const result = await streamChat({
      streamId: "s1",
      messages: [],
      onFrame: recorder.onFrame,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(result.outcome).toBe("done");
    expect(recorder.frames).toEqual([{ chunk: "ok" }]);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("用户中断返回 aborted 且不重试", async () => {
    const controller = new AbortController();
    const fetchMock = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error("aborted"), { name: "AbortError" }));
    const sleeps: number[] = [];

    const result = await streamChat({
      messages: [],
      signal: controller.signal,
      onFrame: () => {},
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });

    expect(result.outcome).toBe("aborted");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sleeps).toEqual([]);
  });

  it("读流中途报错（如断网）时按断流重连", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const encoder = new TextEncoder();
    let pulls = 0;
    const broken = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        if (pulls === 1) {
          controller.enqueue(encoder.encode('id: 1\ndata: {"chunk":"前半"}\n\n'));
          return;
        }
        controller.error(new TypeError("network error"));
      },
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(broken, { status: 200 }))
      .mockResolvedValueOnce(
        sseResponse(['id: 2\ndata: {"chunk":"后半"}\n\n', "data: [DONE]\n\n"])
      );
    const recorder = createRecorder();

    const result = await streamChat({
      streamId: "s1",
      messages: [],
      onFrame: recorder.onFrame,
      onStatus: recorder.onStatus,
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleep: async () => {},
      jitter: () => 0,
    });

    expect(result.outcome).toBe("done");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(recorder.frames).toEqual([{ chunk: "前半" }, { chunk: "后半" }]);
    expect(recorder.statuses).toContain("网络不稳定，正在重连（1/3）…");
    warn.mockRestore();
  });

  it("onFrame 返回 false 时提前结束读取且不重试", async () => {
    const { response, cancel } = hangingResponse([
      'id: 1\ndata: {"error":"模型调用失败"}\n\n',
      'id: 2\ndata: {"chunk":"不该被处理"}\n\n',
    ]);
    const fetchMock = vi.fn().mockResolvedValue(response);
    const seen: unknown[] = [];

    const result = await streamChat({
      streamId: "s1",
      messages: [],
      onFrame: (frame) => {
        seen.push(frame);
        return false;
      },
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleep: async () => {},
    });

    expect(result.outcome).toBe("done");
    expect(seen).toEqual([{ error: "模型调用失败" }]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalled();
  });

  it("signal 中断时立即结束读流，不依赖服务端关闭连接", async () => {
    const { response, cancel } = hangingResponse(['id: 1\ndata: {"chunk":"半截"}\n\n']);
    const fetchMock = vi.fn().mockResolvedValue(response);
    const controller = new AbortController();

    const task = streamChat({
      streamId: "s1",
      messages: [],
      signal: controller.signal,
      onFrame: () => {},
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    // 等待首帧被消费后中断，此时服务端仍持着连接
    await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort();

    const result = await task;
    expect(result.outcome).toBe("aborted");
    expect(cancel).toHaveBeenCalled();
  });

  it("同一 streamId 已有连接时重复调用直接返回 busy，不发起请求", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetchMock = vi.fn().mockImplementation(async () => {
      await gate;
      return sseResponse(["data: [DONE]\n\n"]);
    });

    const first = streamChat({
      streamId: "s1",
      messages: [],
      onFrame: () => {},
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    const second = await streamChat({
      streamId: "s1",
      messages: [],
      onFrame: () => {},
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(second.outcome).toBe("busy");
    release();
    expect((await first).outcome).toBe("done");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("读超时后按断流重连，并从断点续上", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { response, cancel } = hangingResponse(['id: 1\ndata: {"chunk":"前半"}\n\n']);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(response)
      .mockResolvedValueOnce(
        sseResponse(['id: 2\ndata: {"chunk":"后半"}\n\n', "data: [DONE]\n\n"])
      );
    const recorder = createRecorder();

    const result = await streamChat({
      streamId: "timeout-1",
      messages: [],
      onFrame: recorder.onFrame,
      onStatus: recorder.onStatus,
      fetchImpl: fetchMock as unknown as typeof fetch,
      readTimeoutMs: 30,
      sleep: async () => {},
      jitter: () => 0,
    });

    expect(result.outcome).toBe("done");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [, secondInit] = fetchMock.mock.calls[1];
    expect(secondInit.headers["Last-Event-ID"]).toBe("1");
    expect(recorder.frames).toEqual([{ chunk: "前半" }, { chunk: "后半" }]);
    expect(recorder.statuses).toContain("网络不稳定，正在重连（1/3）…");
    expect(cancel).toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("持续收到数据帧时不触发读超时重连", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        pacedResponse(
          ['id: 1\ndata: {"chunk":"a"}\n\n', 'id: 2\ndata: {"chunk":"b"}\n\n', "data: [DONE]\n\n"],
          15
        )
      );
    const recorder = createRecorder();

    const result = await streamChat({
      streamId: "timeout-2",
      messages: [],
      onFrame: recorder.onFrame,
      fetchImpl: fetchMock as unknown as typeof fetch,
      readTimeoutMs: 40,
      sleep: async () => {},
    });

    expect(result.outcome).toBe("done");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(recorder.frames).toEqual([{ chunk: "a" }, { chunk: "b" }]);
  });

  it("`: ping` 心跳能重置读超时", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        pacedResponse([": ping\n\n", ": ping\n\n", ": ping\n\n", "data: [DONE]\n\n"], 15)
      );

    const result = await streamChat({
      streamId: "timeout-3",
      messages: [],
      onFrame: () => {},
      fetchImpl: fetchMock as unknown as typeof fetch,
      readTimeoutMs: 40,
      sleep: async () => {},
    });

    expect(result.outcome).toBe("done");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("signal 中断时不会因读超时被重连", async () => {
    const { response } = hangingResponse([]);
    const fetchMock = vi.fn().mockResolvedValue(response);
    const controller = new AbortController();

    const task = streamChat({
      streamId: "timeout-4",
      messages: [],
      signal: controller.signal,
      onFrame: () => {},
      fetchImpl: fetchMock as unknown as typeof fetch,
      readTimeoutMs: 50,
      sleep: async () => {},
    });

    // 在没有数据的情况下中断，必须优先走 aborted 而不是等超时
    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort();

    const result = await task;
    expect(result.outcome).toBe("aborted");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("streamChat 离线与续传入口", () => {
  it("离线时不再重试，直接返回 offline 并保留 lastSeq", async () => {
    const { response, cancel } = hangingResponse(['id: 3\ndata: {"chunk":"已生成"}\n\n']);
    const fetchMock = vi.fn().mockResolvedValue(response);

    const result = await streamChat({
      streamId: "offline-1",
      messages: [],
      onFrame: () => {},
      fetchImpl: fetchMock as unknown as typeof fetch,
      readTimeoutMs: 30,
      isOnline: () => false,
      sleep: async () => {},
      jitter: () => 0,
    });

    // 离线时宁可直接交还控制权给「点击刷新」，也不要发 3 次注定失败的请求
    expect(result.outcome).toBe("offline");
    expect(result.lastSeq).toBe(3);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalled();
  });

  it("initialSeq 作为首个请求的 Last-Event-ID 续传", async () => {
    const fetchMock = vi.fn().mockResolvedValue(sseResponse(["data: [DONE]\n\n"]));

    const result = await streamChat({
      streamId: "resume-1",
      messages: [],
      onFrame: () => {},
      fetchImpl: fetchMock as unknown as typeof fetch,
      initialSeq: 7,
    });

    expect(result.outcome).toBe("done");
    const [, init] = fetchMock.mock.calls[0];
    expect(init.headers["Last-Event-ID"]).toBe("7");
  });

  it("initialSeq 为 0 时首个请求也带 Last-Event-ID：零帧续传不能被当成首次生成", async () => {
    const fetchMock = vi.fn().mockResolvedValue(sseResponse(["data: [DONE]\n\n"]));

    const result = await streamChat({
      streamId: "resume-0",
      messages: [],
      onFrame: () => {},
      fetchImpl: fetchMock as unknown as typeof fetch,
      initialSeq: 0,
    });

    expect(result.outcome).toBe("done");
    const [, init] = fetchMock.mock.calls[0];
    expect(init.headers["Last-Event-ID"]).toBe("0");
  });

  it("首次生成且首请求失败时重试不带 Last-Event-ID，避免被服务端判过期", async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValue(sseResponse(["data: [DONE]\n\n"]));

    const result = await streamChat({
      streamId: "fresh-1",
      messages: [],
      onFrame: () => {},
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleep: async () => {},
    });

    expect(result.outcome).toBe("done");
    const [, retryInit] = fetchMock.mock.calls[1];
    expect(retryInit.headers["Last-Event-ID"]).toBeUndefined();
  });

  it("退避等待期间用户停止，立即返回 aborted 而不是等满退避", async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    let sleepCalled = false;

    const pending = streamChat({
      streamId: "abort-backoff",
      messages: [],
      onFrame: () => {},
      fetchImpl: fetchMock as unknown as typeof fetch,
      signal: controller.signal,
      sleep: () => {
        sleepCalled = true;
        // 真实退避会挂满 500ms+；中止后必须立刻返回，不能让会话槽位空等到闹钟
        return new Promise<void>((resolve) => setTimeout(resolve, 60_000));
      },
    });

    await vi.waitFor(() => expect(sleepCalled).toBe(true));
    controller.abort();

    const result = await pending;
    expect(result.outcome).toBe("aborted");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("续传目标已过期时返回 expired，而不是通用错误", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 410 }));

    const result = await streamChat({
      streamId: "expired-1",
      messages: [],
      onFrame: () => {},
      fetchImpl: fetchMock as unknown as typeof fetch,
      initialSeq: 5,
      sleep: async () => {},
    });

    expect(result.outcome).toBe("expired");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("探测到服务端已中止且缓冲还有未读帧时，补读一次拿到服务端原因", async () => {
    const frames: string[] = [];
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      // 真实中止收尾：只写一帧原因后关连接，不发 [DONE]
      .mockResolvedValue(sseResponse(['id: 2\ndata: {"error":"生成超时，已中止"}\n\n']));

    const result = await streamChat({
      streamId: "abort-1",
      messages: [],
      onFrame: (frame) => {
        const data = frame as { error?: string };
        if (!data.error) return;
        frames.push(data.error);
        // 与 App 一致：服务端错误帧即终态，停止读取
        return false;
      },
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleep: async () => {},
      probeImpl: async () => ({ state: "aborted", lastSeq: 2, stopReason: "timeout" }),
    });

    // 中止帧已写进缓冲：补读一次让服务端文案真正到达气泡，而不是前端硬编码
    expect(result.outcome).toBe("done");
    expect(frames).toEqual(["生成超时，已中止"]);
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it("补读后仍有缺失帧时按失败收尾，不能把截断回答当成完成", async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockRejectedValue(new TypeError("Failed to fetch"));

    const result = await streamChat({
      streamId: "gap-1",
      messages: [],
      onFrame: () => {},
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleep: async () => {},
      probeImpl: async () => ({ state: "finished", lastSeq: 5 }),
    });

    // 缺口仍在却返回 done，会让调用方把截断内容当成功并清空引用
    expect(result.outcome).toBe("error");
    expect(result.lastSeq).toBe(0);
  });

  it("零帧补读请求同样带 Last-Event-ID: 0，目标被回收时报过期而不是重调模型", async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValue(
        sseResponse(['id: 1\ndata: {"chunk":"补齐"}\n\n', "id: 2\ndata: [DONE]\n\n"])
      );

    const result = await streamChat({
      streamId: "rescued-0",
      messages: [],
      onFrame: () => {},
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleep: async () => {},
      probeImpl: async () => ({ state: "finished", lastSeq: 2 }),
    });

    expect(result.outcome).toBe("done");
    const [, rescueInit] = fetchMock.mock.calls[4];
    expect(rescueInit.headers["Last-Event-ID"]).toBe("0");
  });

  it("探测到服务端已中止且无未读帧时，直接归因为 aborted 并带回 stopReason", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));

    const result = await streamChat({
      streamId: "abort-2",
      messages: [],
      onFrame: () => {},
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleep: async () => {},
      probeImpl: async () => ({ state: "aborted", lastSeq: 0, stopReason: "timeout" }),
    });

    expect(result.outcome).toBe("aborted");
    expect(result.stopReason).toBe("timeout");
  });
});

describe("probeStreamStatus", () => {
  it("404 说明服务端已回收该流", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 404 }));

    const result = await probeStreamStatus("s1", {
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(result).toEqual({ state: "missing", lastSeq: 0 });
    expect(fetchMock.mock.calls[0][0]).toBe("/api/chat/stream/s1");
  });

  it("读取 status / lastSeq / stopReason", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ status: "finished", lastSeq: 9, stopReason: null }), {
        status: 200,
      })
    );

    const result = await probeStreamStatus("s1", {
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(result).toEqual({ state: "finished", lastSeq: 9, stopReason: null });
  });

  it("响应体不符合契约或请求失败时归为 unknown，不抛错", async () => {
    const badBody = vi.fn().mockResolvedValue(new Response("not-json", { status: 200 }));
    const serverError = vi.fn().mockResolvedValue(new Response("{}", { status: 500 }));
    const networkError = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));

    await expect(
      probeStreamStatus("s1", { fetchImpl: badBody as unknown as typeof fetch })
    ).resolves.toEqual({ state: "unknown", lastSeq: 0 });
    await expect(
      probeStreamStatus("s1", { fetchImpl: serverError as unknown as typeof fetch })
    ).resolves.toEqual({ state: "unknown", lastSeq: 0 });
    await expect(
      probeStreamStatus("s1", { fetchImpl: networkError as unknown as typeof fetch })
    ).resolves.toEqual({ state: "unknown", lastSeq: 0 });
  });

  it("探测自身超时时归为 unknown，不会把会话永久卡住", async () => {
    // 永不 settle 的请求：只有内部超时能结束它
    const fetchMock = vi.fn(() => new Promise<Response>(() => {}));

    const result = await probeStreamStatus("s1", {
      fetchImpl: fetchMock as unknown as typeof fetch,
      timeoutMs: 10,
    });

    expect(result).toEqual({ state: "unknown", lastSeq: 0 });
  });
});

describe("streamChat 重试耗尽前的服务端核对", () => {
  it("服务端已完成且没有缺失帧时按 done 收尾，不报网络中断", async () => {
    const recorder = createRecorder();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(sseResponse(['id: 1\ndata: {"chunk":"a"}\n\n']))
      .mockResolvedValueOnce(sseResponse([]))
      .mockResolvedValueOnce(sseResponse([]))
      .mockResolvedValueOnce(sseResponse([]))
      // 探测：服务端已 finished，且最后一帧就是本地已读到的 1
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: "finished", lastSeq: 1, stopReason: null }), {
          status: 200,
        })
      );

    const result = await streamChat({
      streamId: "s1",
      messages: [],
      onFrame: recorder.onFrame,
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleep: async () => {},
      jitter: () => 0,
    });

    expect(result.outcome).toBe("done");
    expect(result.lastSeq).toBe(1);
    expect(recorder.frames).toEqual([{ chunk: "a" }]);
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it("服务端还有尾帧时补读一次，把 [DONE] 之前的内容补齐", async () => {
    const recorder = createRecorder();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(sseResponse([]))
      .mockResolvedValueOnce(sseResponse([]))
      .mockResolvedValueOnce(sseResponse([]))
      .mockResolvedValueOnce(sseResponse([]))
      // 第 5 次是探测
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: "finished", lastSeq: 2, stopReason: null }), {
          status: 200,
        })
      )
      // 第 6 次是补读：服务端重放 2 帧后收尾
      .mockResolvedValueOnce(
        sseResponse(['id: 2\ndata: {"chunk":"补齐"}\n\n', "id: 3\ndata: [DONE]\n\n"])
      );

    const result = await streamChat({
      streamId: "s1",
      messages: [],
      onFrame: recorder.onFrame,
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleep: async () => {},
      jitter: () => 0,
    });

    expect(result.outcome).toBe("done");
    expect(recorder.frames).toEqual([{ chunk: "补齐" }]);
    const [resumeUrl] = fetchMock.mock.calls[5];
    expect(resumeUrl).toBe("/api/chat");
  });

  it("探测到流已被回收时返回 expired，交给前端重新生成", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(sseResponse([]))
      .mockResolvedValueOnce(sseResponse([]))
      .mockResolvedValueOnce(sseResponse([]))
      .mockResolvedValueOnce(sseResponse([]))
      .mockResolvedValueOnce(new Response("{}", { status: 404 }));

    const result = await streamChat({
      streamId: "s1",
      messages: [],
      onFrame: () => {},
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleep: async () => {},
      jitter: () => 0,
    });

    expect(result.outcome).toBe("expired");
  });

  it("探测服务端仍在生成时保持原来的 error 语义", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(sseResponse([]))
      .mockResolvedValueOnce(sseResponse([]))
      .mockResolvedValueOnce(sseResponse([]))
      .mockResolvedValueOnce(sseResponse([]))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: "running", lastSeq: 4, stopReason: null }), {
          status: 200,
        })
      );

    const result = await streamChat({
      streamId: "s1",
      messages: [],
      onFrame: () => {},
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleep: async () => {},
      jitter: () => 0,
    });

    expect(result.outcome).toBe("error");
  });

  it("最后一次请求直接报错时同样先核对服务端，避免把已完成误报成失败", async () => {
    const recorder = createRecorder();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(sseResponse(['id: 1\ndata: {"chunk":"a"}\n\n']))
      .mockResolvedValueOnce(sseResponse([]))
      .mockResolvedValueOnce(sseResponse([]))
      // 第 4 次请求连不上：旧实现到此直接 error
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      // 第 5 次是探测：服务端其实已经正常结束
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: "finished", lastSeq: 1, stopReason: null }), {
          status: 200,
        })
      );

    const result = await streamChat({
      streamId: "s1",
      messages: [],
      onFrame: recorder.onFrame,
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleep: async () => {},
      jitter: () => 0,
    });

    expect(result.outcome).toBe("done");
    expect(recorder.frames).toEqual([{ chunk: "a" }]);
  });

  it("5xx 重试耗尽后探测到流已被回收时返回 expired", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("{}", { status: 500 }))
      .mockResolvedValueOnce(new Response("{}", { status: 500 }))
      .mockResolvedValueOnce(new Response("{}", { status: 500 }))
      .mockResolvedValueOnce(new Response("{}", { status: 500 }))
      .mockResolvedValueOnce(new Response("{}", { status: 404 }));

    const result = await streamChat({
      streamId: "s1",
      messages: [],
      onFrame: () => {},
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleep: async () => {},
      jitter: () => 0,
    });

    expect(result.outcome).toBe("expired");
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });
});
