const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

// 隔离 SDK、网络监听和环境加载；执行真实路由，不读取本地密钥。
function loadChatHandler(createStream, overrides = {}) {
  let handler;
  let stopHandler;
  let probeHandler;
  const timers = new Map();
  /** 记录每个 setTimeout 的延迟，用于断言超时配置 */
  const delays = [];
  const intervals = new Map();
  const requests = [];
  const app = {
    use() {},
    get(path, callback) {
      if (path === "/api/chat/stream/:streamId") probeHandler = callback;
    },
    post(path, callback) {
      if (path === "/api/chat/stop") stopHandler = callback;
      else handler = callback;
    },
    listen() {},
  };
  const express = () => app;
  express.json = () => () => {};
  express.static = () => () => {};
  class MockOpenAI {
    constructor() {
      this.chat = {
        completions: {
          create: async (body, options) => {
            requests.push({ body, options });
            return createStream(body, options);
          },
        },
      };
    }
  }
  const registryModule = require("./stream-registry");
  const dependencies = {
    dotenv: { config() {} },
    express,
    cors: () => () => {},
    openai: MockOpenAI,
    "./weather": overrides.weather ?? {},
    "./datetime": overrides.datetime ?? {},
    // 默认关掉自动巡检，避免真实定时器拖住测试；maxRuns 可按用例收紧
    "./stream-registry": {
      ...registryModule,
      createRunRegistry: (options = {}) =>
        registryModule.createRunRegistry({
          autoSweep: false,
          maxRuns: overrides.maxRuns ?? registryModule.MAX_RUNS,
          ...options,
        }),
    },
  };
  vm.runInNewContext(readFileSync(path.join(__dirname, "server.js"), "utf8"), {
    require: (name) => {
      // 未登记的模块直接抛错，否则会静默变成 undefined，最终在 VM 深处炸成难定位的 TypeError
      if (!(name in dependencies)) {
        throw new Error(`server.test.js 未映射的模块: ${name}`);
      }
      return dependencies[name];
    },
    process: {
      env: {
        DASHSCOPE_API_KEY: "mock-key",
        DASHSCOPE_BASE_URL: "https://mock.invalid",
        MODEL_NAME: "mock-model",
        ...(overrides.env ?? {}),
      },
    },
    console: { log() {}, error() {} },
    AbortController,
    setTimeout(callback, delay) {
      const timer = {};
      timers.set(timer, callback);
      delays.push({ timer, delay });
      return timer;
    },
    clearTimeout(timer) {
      timers.delete(timer);
    },
    setInterval(callback) {
      const timer = {
        unref() {
          return this;
        },
      };
      intervals.set(timer, callback);
      return timer;
    },
    clearInterval(timer) {
      intervals.delete(timer);
    },
  });

  const primary = makeResponse();

  const run = (messages = [{ role: "user", content: "测试" }], options = {}) =>
    handler(
      { body: { messages, ...(options.body ?? {}) }, headers: options.headers ?? {} },
      options.res ?? primary.res
    );

  const stop = (body, res = primary.res) => stopHandler({ body }, res);

  const probe = (streamId, res = primary.res) => probeHandler({ params: { streamId } }, res);

  return {
    run,
    stop,
    probe,
    createRes: () => makeResponse(),
    timers,
    delays,
    intervals,
    requests,
    res: primary.res,
    frames: primary.frames,
    emitClose: primary.emitClose,
  };
}

/** 每个连接一份 res 桩，支持多连接接管/续传场景 */
function makeResponse() {
  const frames = [];
  const listeners = new Map();
  const res = {
    headersSent: false,
    headersFlushed: false,
    ended: false,
    writableEnded: false,
    setHeader() {},
    flushHeaders() {
      this.headersFlushed = true;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      this.ended = true;
    },
    write(frame) {
      this.headersSent = true;
      frames.push(frame);
    },
    end() {
      this.ended = true;
      this.writableEnded = true;
    },
    on(event, callback) {
      const handlers = listeners.get(event) ?? [];
      handlers.push(callback);
      listeners.set(event, handlers);
    },
    off(event, callback) {
      const handlers = listeners.get(event) ?? [];
      listeners.set(
        event,
        handlers.filter((handler) => handler !== callback)
      );
    },
    emit(event) {
      for (const handler of listeners.get(event) ?? []) handler();
    },
  };

  return { res, frames, emitClose: () => res.emit("close") };
}

async function* successfulStream() {
  yield { choices: [{ delta: { content: "完成" }, finish_reason: "stop" }] };
}

const ABORT_ERROR = Object.assign(new Error("Request was aborted."), {
  name: "APIUserAbortError",
});

/** 先下发一帧内容，然后挂住直到 signal 被 abort */
function oneChunkThenHang(_body, { signal }) {
  return (async function* () {
    yield { choices: [{ delta: { content: "部分" }, finish_reason: null }] };
    await new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(ABORT_ERROR), { once: true });
    });
  })();
}

/** 模拟 DashScope 兼容模式：abort 后流静默结束，既不抛错也没有 finish_reason */
function oneChunkThenSilentEnd(_body, { signal }) {
  return (async function* () {
    yield { choices: [{ delta: { content: "部分" }, finish_reason: null }] };
    await new Promise((resolve) => {
      signal.addEventListener("abort", resolve, { once: true });
    });
  })();
}

/** 没有任何产出就挂住，直到 signal 被 abort（模拟首包迟迟不来） */
function hangBeforeFirstChunk(_body, { signal }) {
  // eslint-disable-next-line require-yield -- 首包超时的场景本来就是一个 chunk 也不产出
  return (async function* () {
    await new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(ABORT_ERROR), { once: true });
    });
  })();
}

async function flushTasks() {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

/** 按轮次依次返回不同的上游流 */
function createFramesSequence(chunksByRound) {
  let round = 0;
  return () => {
    const chunks = chunksByRound[round] ?? [];
    round += 1;
    return (async function* () {
      for (const chunk of chunks) yield chunk;
    })();
  };
}

function toolCallChunk(calls, finishReason = null) {
  return {
    choices: [
      {
        delta: {
          tool_calls: calls.map((call, index) => ({
            index,
            id: call.id,
            function: { name: call.name, arguments: call.arguments },
          })),
        },
        finish_reason: finishReason,
      },
    ],
  };
}

function parseFrame(frame) {
  if (frame === "data: [DONE]\n\n") return null;
  return JSON.parse(frame.replace(/^data: /, "").trim());
}

test("客户端断开后中止上游请求且不再写帧", async () => {
  const chat = loadChatHandler(oneChunkThenHang);
  const running = chat.run();
  await flushTasks();

  assert.deepEqual(chat.frames, ['data: {"chunk":"部分"}\n\n']);

  chat.emitClose();
  await Promise.race([running, flushTasks()]);

  assert.equal(chat.requests[0].options.signal.aborted, true);
  assert.deepEqual(chat.frames, ['data: {"chunk":"部分"}\n\n']);
  assert.equal(chat.res.ended, false);
  assert.equal(chat.timers.size, 0);
});

test("正常结束后关闭连接不中止上游请求", async () => {
  const chat = loadChatHandler(successfulStream);
  await chat.run();

  chat.emitClose();

  assert.equal(chat.requests[0].options.signal.aborted, false);
  assert.equal(chat.frames.at(-1), "data: [DONE]\n\n");
});

test("stop 中止且上游静默结束时，不把截断内容当成正常完成", async () => {
  const chat = loadChatHandler(oneChunkThenSilentEnd);
  const task = chat.run(undefined, { body: { streamId: "s1" } });
  await flushTasks();
  assert.equal(chat.frames.length, 1);
  assert.match(chat.frames[0], /"chunk":"部分"/);

  chat.stop({ streamId: "s1" }, chat.createRes().res);
  await task;

  // abort 不抛错时，若只看 finishReason 就会补发 [DONE] 并标记 finished
  assert.equal(
    chat.frames.some((frame) => frame.includes("[DONE]")),
    false
  );
  assert.equal(chat.res.ended, true);
  assert.equal(chat.timers.size, 0);
});

test("超时中止且上游静默结束时，不补发 [DONE]", async () => {
  const chat = loadChatHandler(oneChunkThenSilentEnd);
  const task = chat.run(undefined, { body: { streamId: "s2" } });
  await flushTasks();

  const onTimeout = [...chat.timers.values()][0];
  onTimeout();
  await task;

  assert.equal(chat.requests[0].options.signal.aborted, true);
  assert.equal(
    chat.frames.some((frame) => frame.includes("[DONE]")),
    false
  );
});

test("超时中止时把原因告知前端，避免前端重试到耗尽", async () => {
  const chat = loadChatHandler(oneChunkThenSilentEnd);
  const task = chat.run(undefined, { body: { streamId: "s3" } });
  await flushTasks();

  const onTimeout = [...chat.timers.values()][0];
  onTimeout();
  await task;

  // 前端只能靠这一帧知道「是服务端超时中止」，否则它会按断流重连到耗尽再报「网络中断」
  const errorFrame = chat.frames.find((frame) => frame.includes('"error"'));
  assert.ok(errorFrame, "中止必须显式告知前端原因");
  assert.match(errorFrame, /生成超时/);
  assert.equal(
    chat.frames.some((frame) => frame.includes("[DONE]")),
    false
  );
  assert.equal(chat.res.ended, true);
});

test("三段式超时：整轮优先取 TOTAL_TIMEOUT，缺省时回退到 REQUEST_TIMEOUT", async () => {
  const chat = loadChatHandler(successfulStream, {
    env: { TOTAL_TIMEOUT: "9000", REQUEST_TIMEOUT: "1111" },
  });
  const task = chat.run();
  assert.equal(chat.delays[0].delay, 9000, "整轮取 TOTAL_TIMEOUT");
  await task;

  const legacy = loadChatHandler(successfulStream, { env: { REQUEST_TIMEOUT: "1111" } });
  const legacyTask = legacy.run();
  assert.equal(legacy.delays[0].delay, 1111, "旧 REQUEST_TIMEOUT 仍作为整轮兼底");
  await legacyTask;
});

test("首包超时：上游迟迟不产出即中止，并按超时原因收尾", async () => {
  const chat = loadChatHandler(hangBeforeFirstChunk, {
    env: { FIRST_TOKEN_TIMEOUT: "700" },
  });
  const task = chat.run(undefined, { body: { streamId: "s-first" } });
  await flushTasks();

  // delays[0] 是整轮，delays[1] 是本轮首包
  assert.equal(chat.delays[1].delay, 700);
  chat.timers.get(chat.delays[1].timer)();
  await task;

  assert.equal(chat.requests[0].options.signal.aborted, true);
  const errorFrame = chat.frames.find((frame) => frame.includes('"error"'));
  assert.ok(errorFrame, "首包超时也要告知前端原因");
  assert.match(errorFrame, /生成超时/);
  assert.equal(
    chat.frames.some((frame) => frame.includes("[DONE]")),
    false,
    "中止不能按正常完成补发 [DONE]"
  );
  assert.equal(chat.timers.size, 0);
});

test("包间超时：已有产出后长时间无新 chunk 即中止", async () => {
  const chat = loadChatHandler(oneChunkThenHang, {
    env: { INTER_TOKEN_TIMEOUT: "800" },
  });
  const task = chat.run(undefined, { body: { streamId: "s-inter" } });
  await flushTasks();

  // 首包计时器已被第一个 chunk 换成包间计时器
  assert.equal(chat.delays.at(-1).delay, 800);
  chat.timers.get(chat.delays.at(-1).timer)();
  await task;

  assert.equal(chat.requests[0].options.signal.aborted, true);
  assert.deepEqual(
    chat.frames.filter((frame) => frame.includes('"chunk"')),
    ['id: 1\ndata: {"chunk":"部分"}\n\n']
  );
  assert.match(
    chat.frames.find((frame) => frame.includes('"error"')),
    /生成超时/
  );
  assert.equal(
    chat.frames.some((frame) => frame.includes("[DONE]")),
    false
  );
});

test("用户主动停止时不补发中止原因帧", async () => {
  const chat = loadChatHandler(oneChunkThenSilentEnd);
  const task = chat.run(undefined, { body: { streamId: "s4" } });
  await flushTasks();

  // 前端点停止时会本地 abort，这一帧没有接收方
  chat.stop({ streamId: "s4" }, chat.createRes().res);
  await task;

  assert.equal(
    chat.frames.some((frame) => frame.includes('"error"')),
    false
  );
});

test("SDK 通过请求选项接收可中断信号", async () => {
  const chat = loadChatHandler(successfulStream);
  await chat.run();

  assert.ok(chat.requests[0].options?.signal instanceof AbortSignal);
  assert.equal(chat.requests[0].body.signal, undefined);
});

test("超时触发后中断 SDK 请求并完成错误响应", async () => {
  const chat = loadChatHandler(
    (_body, { signal }) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error("请求超时")), { once: true });
      })
  );
  const running = chat.run();
  const onTimeout = [...chat.timers.values()][0];
  onTimeout();
  await running;

  assert.equal(chat.requests[0].options.signal.aborted, true);
  assert.equal(chat.res.statusCode, 500);
  assert.equal(chat.res.ended, true);
  assert.equal(chat.timers.size, 0);
});

test("上游请求失败后清除超时定时器", async () => {
  const chat = loadChatHandler(async () => {
    throw new Error("上游请求失败");
  });
  await chat.run();

  assert.equal(chat.res.statusCode, 500);
  assert.equal(chat.timers.size, 0);
});

test("流读取失败后返回 SSE 错误并清除超时定时器", async () => {
  const chat = loadChatHandler(async function* () {
    yield { choices: [{ delta: { content: "部分回复" } }] };
    throw new Error("流读取失败");
  });
  await chat.run();

  assert.match(chat.frames.at(-1), /处理中断/);
  assert.equal(chat.res.ended, true);
  assert.equal(chat.timers.size, 0);
});

test("正常结束发送 DONE 并清除超时定时器", async () => {
  const chat = loadChatHandler(successfulStream);
  await chat.run();

  assert.equal(chat.frames.at(-1), "data: [DONE]\n\n");
  assert.equal(chat.res.ended, true);
  assert.equal(chat.timers.size, 0);
});

test("工具轮次超限后发送错误与 DONE 并清除定时器", async () => {
  const chat = loadChatHandler(async function* () {
    yield {
      choices: [
        {
          delta: {
            tool_calls: [
              { index: 0, id: "tool-id", function: { name: "unknown_tool", arguments: "{}" } },
            ],
          },
          finish_reason: "tool_calls",
        },
      ],
    };
  });
  await chat.run();

  assert.equal(chat.requests.length, 5);
  assert.match(chat.frames.at(-2), /工具调用次数超限/);
  assert.equal(chat.frames.at(-1), "data: [DONE]\n\n");
  assert.equal(chat.res.ended, true);
  assert.equal(chat.timers.size, 0);
});

test("工具执行前发送结构化 tool_call 帧，执行后发送 tool_result 帧", async () => {
  const chat = loadChatHandler(
    createFramesSequence([
      [
        toolCallChunk(
          [
            {
              id: "call_0",
              name: "get_weather",
              arguments: '{"location":"杭州","forecast_days":2}',
            },
          ],
          "tool_calls"
        ),
      ],
      [{ choices: [{ delta: { content: "杭州晴" }, finish_reason: "stop" }] }],
    ]),
    { weather: { getWeatherTool: async (location, days) => `${location}预报${days}天` } }
  );

  await chat.run();

  const frames = chat.frames.map(parseFrame);
  const toolCall = frames.find((frame) => frame?.status === "tool_call");
  assert.equal(toolCall.tool, "get_weather");
  assert.equal(toolCall.toolCallId, "call_0");
  assert.deepEqual(toolCall.args, { location: "杭州", forecast_days: 2 });
  assert.equal(toolCall.message, "🌤️ 正在查询杭州的天气...");

  const toolResult = frames.find((frame) => frame?.status === "tool_result");
  assert.equal(toolResult.toolCallId, "call_0");
  assert.equal(toolResult.ok, true);
  assert.equal(toolResult.result, "杭州预报2天");
  // 完成态文案必须换成过去式，否则卡片会出现「已完成 + 正在查询」并存
  assert.equal(toolResult.message, "🌤️ 已查询杭州的天气");
  assert.equal(chat.frames.at(-1), "data: [DONE]\n\n");
});

test("工具执行抛错时发送 tool_result(ok:false) 且流继续", async () => {
  const chat = loadChatHandler(
    createFramesSequence([
      [
        toolCallChunk(
          [{ id: "call_1", name: "get_weather", arguments: '{"location":"杭州"}' }],
          "tool_calls"
        ),
      ],
      [{ choices: [{ delta: { content: "天气服务不可用" }, finish_reason: "stop" }] }],
    ]),
    {
      weather: {
        getWeatherTool: async () => {
          throw new Error("天气接口 500");
        },
      },
    }
  );

  await chat.run();

  const frames = chat.frames.map(parseFrame);
  const toolResult = frames.find((frame) => frame?.status === "tool_result");
  assert.equal(toolResult.toolCallId, "call_1");
  assert.equal(toolResult.ok, false);
  assert.match(toolResult.error, /天气接口 500/);
  assert.match(toolResult.message, /查询杭州的天气失败/);
  assert.equal(chat.requests.length, 2);
  assert.equal(chat.frames.at(-1), "data: [DONE]\n\n");
});

test("工具入参不是合法 JSON 时不中断整条流", async () => {
  const chat = loadChatHandler(
    createFramesSequence([
      [
        toolCallChunk(
          [{ id: "call_2", name: "get_weather", arguments: '{"location":' }],
          "tool_calls"
        ),
      ],
      [{ choices: [{ delta: { content: "参数有问题" }, finish_reason: "stop" }] }],
    ]),
    { weather: { getWeatherTool: async () => "不该被调用" } }
  );

  await chat.run();

  const frames = chat.frames.map(parseFrame);
  assert.equal(frames.find((frame) => frame?.status === "tool_call").args, null);
  const toolResult = frames.find((frame) => frame?.status === "tool_result");
  assert.equal(toolResult.ok, false);
  assert.match(toolResult.error, /入参/);
  assert.equal(chat.requests.length, 2);
  assert.equal(chat.frames.at(-1), "data: [DONE]\n\n");

  const toolMessage = chat.requests[1].body.messages.at(-1);
  assert.equal(toolMessage.role, "tool");
  assert.match(toolMessage.content, /入参/);
});

test("参数校验失败不创建超时定时器或调用模型", async () => {
  const chat = loadChatHandler(successfulStream);
  await chat.run(null);

  assert.equal(chat.res.statusCode, 400);
  assert.equal(chat.requests.length, 0);
  assert.equal(chat.timers.size, 0);
});

test("工具执行期间不保留上一轮的包间计时器", async () => {
  let releaseTool;
  const toolGate = new Promise((resolve) => {
    releaseTool = resolve;
  });
  const chat = loadChatHandler(
    createFramesSequence([
      [
        toolCallChunk(
          [{ id: "call_0", name: "get_weather", arguments: '{"location":"杭州"}' }],
          "tool_calls"
        ),
      ],
      [{ choices: [{ delta: { content: "完成" }, finish_reason: "stop" }] }],
    ]),
    {
      weather: {
        getWeatherTool: async () => {
          await toolGate;
          return "杭州晴";
        },
      },
      env: { INTER_TOKEN_TIMEOUT: "800", TOTAL_TIMEOUT: "9000" },
    }
  );

  const task = chat.run();
  await flushTasks();

  // 此时本轮上游流已结束、工具还没返回：不应再有包间计时器，只保留整轮预算
  assert.equal(chat.timers.size, 1);

  releaseTool();
  await task;
  assert.equal(chat.frames.at(-1), "data: [DONE]\n\n");
});

test("续传同一 streamId 时重放缓冲且不重新调用模型", async () => {
  const chat = loadChatHandler(successfulStream);

  await chat.run(undefined, { body: { streamId: "s1" } });
  assert.equal(chat.requests.length, 1);
  assert.match(chat.frames[0], /^id: 1\ndata: /);

  const resumed = chat.createRes();
  await chat.run(undefined, {
    body: { streamId: "s1" },
    headers: { "last-event-id": "1" },
    res: resumed.res,
  });

  assert.equal(chat.requests.length, 1, "续传不得重新调用模型");
  assert.deepEqual(resumed.frames, ["id: 2\ndata: [DONE]\n\n"]);
  assert.equal(resumed.res.ended, true);
});

test("续传已不存在的 streamId 返回 410 且不重新调用模型", async () => {
  const chat = loadChatHandler(successfulStream);
  const res = chat.createRes();

  await chat.run(undefined, {
    body: { streamId: "gone" },
    headers: { "last-event-id": "5" },
    res: res.res,
  });

  assert.equal(res.res.statusCode, 410);
  assert.equal(res.res.body.error, "续传目标已过期，请重新发起对话");
  assert.equal(chat.requests.length, 0, "续传落空必须报错，不能重新生成");
});

test("Last-Event-ID 为 0 的不存在流同样判定为过期，不静默重新生成", async () => {
  const chat = loadChatHandler(successfulStream);
  const res = chat.createRes();

  await chat.run(undefined, {
    body: { streamId: "gone" },
    headers: { "last-event-id": "0" },
    res: res.res,
  });

  assert.equal(res.res.statusCode, 410);
  assert.equal(chat.requests.length, 0, "零帧续传落空也不能新建 run");
});

test("同一 streamId 新连接接管旧连接并继续收到新帧", async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const chat = loadChatHandler(async function* () {
    yield { choices: [{ delta: { content: "一" }, finish_reason: null }] };
    await gate;
    yield { choices: [{ delta: { content: "二" }, finish_reason: "stop" }] };
  });

  const first = chat.createRes();
  const task = chat.run(undefined, { body: { streamId: "s1" }, res: first.res });
  await flushTasks();
  assert.equal(first.frames.length, 1);

  const second = chat.createRes();
  await chat.run(undefined, {
    body: { streamId: "s1" },
    headers: { "last-event-id": "1" },
    res: second.res,
  });
  assert.equal(first.res.ended, true, "旧连接必须被结束");
  assert.deepEqual(second.frames, []);

  release();
  await task;

  assert.deepEqual(second.frames, ['id: 2\ndata: {"chunk":"二"}\n\n', "id: 3\ndata: [DONE]\n\n"]);
  assert.deepEqual(first.frames, ['id: 1\ndata: {"chunk":"一"}\n\n']);
});

test("注册表饱和时新 streamId 返回 503", async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const chat = loadChatHandler(
    async function* () {
      yield { choices: [{ delta: { content: "占位" }, finish_reason: null }] };
      await gate;
    },
    { maxRuns: 1 }
  );

  const first = chat.createRes();
  const task = chat.run(undefined, { body: { streamId: "s1" }, res: first.res });
  await flushTasks();

  const second = chat.createRes();
  await chat.run(undefined, { body: { streamId: "s2" }, res: second.res });

  assert.equal(second.res.statusCode, 503);
  // body 出自 VM 上下文，跨域原型不同，因此按字段断言
  assert.equal(second.res.body.error, "服务端繁忙，请稍后重试");

  release();
  await task;
});

test("有 streamId 时连接断开不立即中止上游，交给宽限期", async () => {
  const chat = loadChatHandler(oneChunkThenHang);
  const conn = chat.createRes();
  const task = chat.run(undefined, { body: { streamId: "s1" }, res: conn.res });
  await flushTasks();

  conn.emitClose();
  await flushTasks();

  const { signal } = chat.requests[0].options;
  assert.equal(signal.aborted, false, "断开后应进入宽限，而不是立刻中止");
  assert.equal(conn.res.ended, false);

  const stopRes = chat.createRes();
  chat.stop({ streamId: "s1" }, stopRes.res);
  assert.equal(stopRes.res.body.ok, true);
  await task;
  assert.equal(signal.aborted, true);
});

test("stop 对未知 streamId 幂等返回 ok", () => {
  const chat = loadChatHandler(successfulStream);
  const res = chat.createRes();

  chat.stop({ streamId: "not-exist" }, res.res);

  assert.equal(res.res.statusCode, 200);
  assert.equal(res.res.body.ok, true);
});

test("有 streamId 时按心跳保活且心跳不进入续传缓冲", async () => {
  const chat = loadChatHandler(oneChunkThenHang);
  const conn = chat.createRes();
  const task = chat.run(undefined, { body: { streamId: "s1" }, res: conn.res });
  await flushTasks();

  assert.equal(chat.intervals.size, 1);
  const [timer, beat] = [...chat.intervals.entries()][0];
  beat();

  const beatFrame = conn.frames.at(-1);
  assert.match(beatFrame, /^: ping/);

  const resumed = chat.createRes();
  await chat.run(undefined, {
    body: { streamId: "s1" },
    headers: { "last-event-id": "1" },
    res: resumed.res,
  });
  assert.equal(
    resumed.frames.some((frame) => frame.includes(": ping")),
    false,
    "心跳不应写入续传缓冲"
  );

  const stopRes = chat.createRes();
  chat.stop({ streamId: "s1" }, stopRes.res);
  await task;
  assert.equal(chat.intervals.has(timer), false, "结束时必须清理心跳定时器");
});

test("续传连接也保持心跳，断开后清理自己的定时器", async () => {
  const chat = loadChatHandler(oneChunkThenHang);
  const first = chat.createRes();
  const task = chat.run(undefined, { body: { streamId: "s1" }, res: first.res });
  await flushTasks();

  const resumed = chat.createRes();
  await chat.run(undefined, {
    body: { streamId: "s1" },
    headers: { "last-event-id": "1" },
    res: resumed.res,
  });

  // 原连接与被接管的新连接各一个心跳，长思考时两边都不会被空闲回收
  assert.equal(chat.intervals.size, 2);

  resumed.emitClose();
  assert.equal(chat.intervals.size, 1, "续传连接断开后必须清理自己的心跳");

  chat.stop({ streamId: "s1" }, chat.createRes().res);
  await task;
  assert.equal(chat.intervals.size, 0);
});

test("探测接口：未知 streamId 返回 404，供前端判定已过期", () => {
  const chat = loadChatHandler(successfulStream);
  const res = chat.createRes();

  chat.probe("not-exist", res.res);

  assert.equal(res.res.statusCode, 404);
  assert.equal(typeof res.res.body.error, "string");
});

test("探测接口：生成中的流返回 running 与已下发帧序号", async () => {
  const chat = loadChatHandler(oneChunkThenHang);
  const task = chat.run(undefined, { body: { streamId: "s1" } });
  await flushTasks();

  const res = chat.createRes();
  chat.probe("s1", res.res);
  assert.equal(res.res.statusCode, 200);
  // VM 里创建的对象原型不同，逐字段断言而非 deepEqual
  assert.equal(res.res.body.status, "running");
  assert.equal(res.res.body.lastSeq, 1);
  assert.equal(res.res.body.stopReason, null);

  // 收尾：让挂起的流退出，避免测试进程被吊住
  chat.stop({ streamId: "s1" }, chat.createRes().res);
  await task;
});

test("探测接口：已正常结束的流返回 finished，前端据此补读尾帧而不是判死", async () => {
  const chat = loadChatHandler(successfulStream);
  await chat.run(undefined, { body: { streamId: "s1" } });

  const res = chat.createRes();
  chat.probe("s1", res.res);

  assert.equal(res.res.statusCode, 200);
  // 两帧：正文 + [DONE]
  assert.equal(res.res.body.status, "finished");
  assert.equal(res.res.body.lastSeq, 2);
});

test("探测接口：被停止的流返回 aborted 与停止原因", async () => {
  const chat = loadChatHandler(oneChunkThenHang);
  const task = chat.run(undefined, { body: { streamId: "s1" } });
  await flushTasks();
  chat.stop({ streamId: "s1" }, chat.createRes().res);
  await task;

  const res = chat.createRes();
  chat.probe("s1", res.res);
  assert.equal(res.res.body.status, "aborted");
  assert.equal(res.res.body.stopReason, "user");
});
