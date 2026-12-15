// ---------------- 1. 引入必要的库 ----------------
require("dotenv").config();
const express = require("express");
const cors = require("cors");
const OpenAI = require("openai");
const { getWeatherTool } = require("./weather");
const { getDatetimeTool } = require("./datetime");
const { createRunRegistry } = require("./stream-registry");

// ---------------- 2. 创建Express应用 ----------------
const app = express();
const PORT = process.env.PORT || 3000;

// ---------------- 3. 配置中间件 ----------------
app.use(cors()); // 允许前端跨域请求
app.use(express.json()); // 解析JSON格式的请求体
app.use(express.static("public")); // 托管前端页面（public文件夹）

// ---------------- 4. 校验必需的环境变量 ----------------
const requiredEnv = ["DASHSCOPE_API_KEY", "DASHSCOPE_BASE_URL", "MODEL_NAME"];
const missingEnv = requiredEnv.filter((name) => !process.env[name]);
if (missingEnv.length > 0) {
  console.error(`❌ 缺少必需的环境变量: ${missingEnv.join(", ")}`);
  console.error("请复制 .env.example 为 .env 并填写正确的值");
  process.exit(1);
}

// ---------------- 5. 初始化 OpenAI 客户端（单例模式） ----------------
const openai = new OpenAI({
  apiKey: process.env.DASHSCOPE_API_KEY,
  baseURL: process.env.DASHSCOPE_BASE_URL,
  defaultHeaders: {},
});

// ---------------- 5.5 获取实时日期时间（注入 system prompt） ----------------
const WEEKDAYS = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];

function getCurrentDateTime() {
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth() + 1;
  const day = now.getDate();
  const weekday = WEEKDAYS[now.getDay()];
  const hours = String(now.getHours()).padStart(2, "0");
  const minutes = String(now.getMinutes()).padStart(2, "0");
  const seconds = String(now.getSeconds()).padStart(2, "0");
  return `${year}年${month}月${day}日 ${weekday} ${hours}:${minutes}:${seconds}`;
}

// ---------------- 5.6 Function Calling 工具定义 ----------------
const TOOLS = [
  {
    type: "function",
    function: {
      name: "get_weather",
      description: "获取指定城市的实时天气和未来天气预报",
      parameters: {
        type: "object",
        properties: {
          location: {
            type: "string",
            description: "城市名称，如：北京、上海、杭州",
          },
          forecast_days: {
            type: "integer",
            description: "预报天数，0 表示仅实时天气，最大 7 天",
            default: 0,
          },
        },
        required: ["location"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_datetime",
      description:
        "获取当前日期时间（公历+农历+干支+生肖+节气），或将指定日期在公历/农历之间换算。凡涉及农历、干支、生肖、节气、星期或任意日期换算的问题，必须调用本工具获取准确信息，禁止凭记忆推算。",
      parameters: {
        type: "object",
        properties: {
          year: {
            type: "integer",
            description: "年；lunar 为 true 时表示农历年",
          },
          month: {
            type: "integer",
            description: "月；lunar 为 true 时表示农历月",
          },
          day: {
            type: "integer",
            description: "日；lunar 为 true 时表示农历日",
          },
          lunar: {
            type: "boolean",
            description: "输入日期是否为农历，默认 false；省略 year/month/day 时忽略本参数",
            default: false,
          },
        },
        required: [],
      },
    },
  },
];

// 工具名称 → 执行函数的映射
const TOOL_HANDLERS = {
  get_weather: async (args) => {
    const { location, forecast_days } = JSON.parse(args);
    return getWeatherTool(location, forecast_days || 0);
  },
  get_datetime: async (rawArgs) => {
    return getDatetimeTool(JSON.parse(rawArgs));
  },
};

// 工具执行前的提示文案（args 解析失败时为 null，退回通用文案）
function buildToolStatusMessage(toolName, args) {
  if (toolName === "get_weather") return `🌤️ 正在查询${args?.location || ""}的天气...`;
  if (toolName === "get_datetime") return "📅 正在查询日期信息...";
  return `正在调用 ${toolName}...`;
}

/** 完成态摘要：必须用过去式，否则卡片会出现「已完成 + 正在查询」并存 */
function buildToolDoneMessage(toolName, args, ok) {
  if (toolName === "get_weather") {
    const target = args?.location ? `${args.location}的天气` : "天气";
    return ok ? `🌤️ 已查询${target}` : `🌤️ 查询${target}失败`;
  }
  if (toolName === "get_datetime") return ok ? "📅 已查询日期信息" : "📅 查询日期信息失败";
  return ok ? `已完成 ${toolName}` : `${toolName} 执行失败`;
}

// ---------------- 5.7 引用文本拼接 ----------------
const REF_TEXT_MIME_TYPE = "ref_text/plain";

/**
 * 处理带引用的消息列表后发给模型：
 * 1. 剔除所有引用项（历史中的引用项不重复拼接），并剥离 mimeType 字段不透传
 * 2. 仅消费最后一个引用项，拼进末尾的问题项（[引用材料] + [问题]）
 */
function mergeRefTextMessages(userMessages) {
  const refContents = userMessages
    .filter((msg) => msg.mimeType === REF_TEXT_MIME_TYPE)
    .map((msg) => (typeof msg.content === "string" ? msg.content : ""));
  const lastRefContent = refContents.length > 0 ? refContents[refContents.length - 1] : null;

  const plainMessages = userMessages
    .filter((msg) => msg.mimeType !== REF_TEXT_MIME_TYPE)
    .map((msg) => {
      if (msg.mimeType === undefined) return msg;
      const clean = Object.assign({}, msg);
      delete clean.mimeType;
      return clean;
    });

  const lastMessage = plainMessages[plainMessages.length - 1];
  if (lastRefContent !== null && lastMessage && lastMessage.role === "user") {
    lastMessage.content = `[引用材料]\n${lastRefContent}\n\n[问题]\n${lastMessage.content}`;
  }
  return plainMessages;
}

// ---------------- 6. 核心：处理聊天请求的API接口 ----------------
function readTimeoutEnv(name, fallback) {
  const value = parseInt(process.env[name], 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

// 三段式超时：整轮覆盖全部工具轮次；首包与包间按轮次重置。
// 单一 60s 整轮超时会把长回答自己砍掉，也无法区分「模型在长思考」与「上游卡死」。
const TOTAL_TIMEOUT = readTimeoutEnv("TOTAL_TIMEOUT", readTimeoutEnv("REQUEST_TIMEOUT", 300_000));
const FIRST_TOKEN_TIMEOUT = readTimeoutEnv("FIRST_TOKEN_TIMEOUT", 45_000);
const INTER_TOKEN_TIMEOUT = readTimeoutEnv("INTER_TOKEN_TIMEOUT", 60_000);

const MAX_TOOL_ROUNDS = 5;
// 心跳周期：必须明显小于前端读超时（10s），否则模型思考/工具执行期间会被误判为断流
const HEARTBEAT_INTERVAL = 5000;
// 中止原因 → 告知前端的文案。用户主动停止时前端已本地 abort，这一帧没有接收方，故不列
const ABORT_REASON_MESSAGES = {
  timeout: "生成超时，已中止",
  grace: "连接断开超时，生成已中止",
};

// 可续传流的进程内注册表（生成与连接解耦）
const streamRegistry = createRunRegistry();

function writeSSEHeaders(res) {
  res.setHeader("Content-Type", "text/event-stream;charset=utf-8");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
}

app.post("/api/chat", async (req, res) => {
  const userMessages = req.body?.messages; // 完整历史
  const streamId = typeof req.body?.streamId === "string" ? req.body.streamId : "";
  // 请求头存在即续传语义（含 0）：目标不存在时必须 410，
  // 否则零帧续传会被当成首次生成而静默重调模型
  const isResume = req.headers?.["last-event-id"] !== undefined;
  const lastEventId = isResume ? Math.max(0, Number(req.headers["last-event-id"]) || 0) : 0;

  // 1. 校验请求体：该分支必须返回 JSON，因此不能提前设置 SSE 响应头
  if (!Array.isArray(userMessages)) {
    return res.status(400).json({ error: "请求格式错误：messages 必须为数组" });
  }

  // 2. 续传：run 还活着就重放缓冲并接管连接，绝不重新调用模型
  if (streamId) {
    const existing = streamRegistry.get(streamId);
    if (!existing && isResume) {
      // 缓冲已被淘汰或进程重启：不能静默重新生成，否则前端会重复追加回答
      return res.status(410).json({ error: "续传目标已过期，请重新发起对话" });
    }
    if (existing) {
      const { complete } = streamRegistry.framesSince(existing, lastEventId);
      if (!complete) {
        return res.status(410).json({ error: "续传目标已过期，请重新发起对话" });
      }
      writeSSEHeaders(res);
      res.flushHeaders?.();
      streamRegistry.attach(existing, res, { lastEventId });

      // 生成侧的心跳只写原连接，续传连接得自己保活
      const resumeHeartbeat = setInterval(() => {
        if (!res.writableEnded) res.write(": ping\n\n");
      }, HEARTBEAT_INTERVAL);
      resumeHeartbeat.unref?.();

      const onClose = () => {
        clearInterval(resumeHeartbeat);
        if (!res.writableEnded) streamRegistry.detach(existing, res);
      };
      res.on("close", onClose);

      // 已结束的 run：补发完尾帧就收尾
      if (existing.status !== "running") {
        res.end();
        clearInterval(resumeHeartbeat);
        res.off("close", onClose);
      }
      return;
    }
  }

  let totalTimeoutId;
  let phaseTimeoutId;
  let heartbeatId;
  let clientGone = false;
  let onClientClose;
  let run = null;
  // catch 里也要判中止来源，因此提前声明（无 streamId 时没有 run 可查）
  let controller = null;
  // 写帧/结束出口在 try 内定义、catch/finally 也要用，因此提前声明
  let send;
  let endStream;
  let endAborted;
  try {
    // 3. 新建 run（无 streamId 时退化为直接写 res）
    controller = new AbortController();
    run = streamId ? streamRegistry.create(streamId, { controller }) : null;
    if (streamId && !run) {
      return res.status(503).json({ error: "服务端繁忙，请稍后重试" });
    }

    writeSSEHeaders(res);
    res.flushHeaders?.();
    if (run) streamRegistry.attach(run, res, { lastEventId: 0 });

    // 写帧统一出口：有 run → 进缓冲并广播给订阅者；无 run → 直写当前连接
    send = (payload) => {
      if (run) {
        streamRegistry.push(run, payload);
        return;
      }
      if (clientGone || res.writableEnded) return;
      res.write(`data: ${payload}\n\n`);
    };

    endStream = () => {
      if (run) streamRegistry.finish(run);
      if (!res.writableEnded) res.end();
    };

    // 中止收尾：保留 aborted 语义，不能走 finish（否则状态被覆盖成正常完成）
    endAborted = () => {
      if (run) {
        // 超时/宽限回收时前端还在等：不告知原因，它只能按断流重连到耗尽再报「网络中断」
        const message = ABORT_REASON_MESSAGES[run.stopReason];
        if (message) send(JSON.stringify({ error: message }));
        streamRegistry.settle(run, "aborted");
      }
      if (!res.writableEnded) res.end();
    };

    // 心跳只服务当前连接，不进续传缓冲
    heartbeatId = setInterval(() => {
      if (!clientGone && !res.writableEnded) res.write(": ping\n\n");
    }, HEARTBEAT_INTERVAL);
    heartbeatId.unref?.();

    // 4. 构建 system prompt 和消息列表
    const systemMessage = {
      role: "system",
      content: `你是一个专业的客服助手。请遵循以下规则：
        1. 仔细分析用户的完整对话历史，理解当前问题的上下文。
        2. 当用户使用代词（如"它"、"这个"、"那里"）或简略表达时，结合历史明确指代对象。
        3. 如果用户的问题与历史相关，请自然衔接，不要重复已提供的信息。
        4. 回答应简洁、准确、有帮助。
        5. 当前服务器实时时间为：${getCurrentDateTime()}。当用户询问日期、时间、星期几等问题时，请以此时间为准进行回答。
        6. 涉及农历、干支、生肖、节气或任意日期换算的问题，必须调用 get_datetime 工具获取准确信息后回答，禁止凭记忆推算。`,
    };
    const messages = [systemMessage, ...mergeRefTextMessages(userMessages)];

    // 5. 超时控制（run 存在时也由上游 abort 驱动状态收尾）
    const abortForTimeout = (phase) => {
      // 标记来源：中止收尾要据此决定是否告知前端
      if (run && run.status === "running") run.stopReason = "timeout";
      console.error(`请求超时（${phase}），已中止上游生成`);
      controller.abort();
    };
    // 首包：本轮还没有任何 chunk（模型思考 / 工具执行后重新开口）
    const armFirstToken = () => {
      if (phaseTimeoutId) clearTimeout(phaseTimeoutId);
      phaseTimeoutId = setTimeout(() => abortForTimeout("首包"), FIRST_TOKEN_TIMEOUT);
      phaseTimeoutId.unref?.();
    };
    // 包间：已有产出但后续长时间没有新 chunk
    const armInterToken = () => {
      if (phaseTimeoutId) clearTimeout(phaseTimeoutId);
      phaseTimeoutId = setTimeout(() => abortForTimeout("包间"), INTER_TOKEN_TIMEOUT);
      phaseTimeoutId.unref?.();
    };
    // 整轮只启动一次：防止「每轮都不超时但整体无限拖」
    totalTimeoutId = setTimeout(() => abortForTimeout("整轮"), TOTAL_TIMEOUT);
    totalTimeoutId.unref?.();

    // 5.1 客户端断开：只有 res 未正常结束才算断开
    // （express.json 读完 body 后 req 就会触发 close，监听 req 会导致每个请求刚进来就被 abort）
    onClientClose = () => {
      if (res.writableEnded) return;
      clientGone = true;
      if (run) {
        // 有 streamId：进入宽限期继续生成，供重连续传；超时才 abort 上游
        streamRegistry.detach(run, res);
        return;
      }
      controller.abort();
    };
    res.on("close", onClientClose);

    // 6. Tool calling 循环（全程流式）
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      // 每轮重新起首包计时：上一轮可能是工具调用，模型需要再次开口
      armFirstToken();
      const stream = await openai.chat.completions.create(
        {
          model: process.env.MODEL_NAME,
          messages,
          tools: TOOLS,
          stream: true,
        },
        { signal: controller.signal }
      );

      // 累积当前轮次的 tool_call 参数
      const currentToolCalls = {};
      let finishReason = "";

      for await (const chunk of stream) {
        // 任何 chunk（含 tool_call 增量）都算本轮已有产出 → 切换为包间计时
        armInterToken();
        const delta = chunk.choices?.[0]?.delta;
        const reason = chunk.choices?.[0]?.finish_reason;

        // 转发文本内容给前端
        if (delta?.content) {
          send(JSON.stringify({ chunk: delta.content }));
        }

        // 累积 tool_calls 参数
        if (delta?.tool_calls) {
          for (const tc of delta.tool_calls) {
            const idx = tc.index;
            if (!currentToolCalls[idx]) {
              currentToolCalls[idx] = { id: "", function: { name: "", arguments: "" } };
            }
            if (tc.id) currentToolCalls[idx].id = tc.id;
            if (tc.function?.name) currentToolCalls[idx].function.name += tc.function.name;
            if (tc.function?.arguments)
              currentToolCalls[idx].function.arguments += tc.function.arguments;
          }
        }

        if (reason) finishReason = reason;
      }

      // 本轮上游流已结束：停掉包间计时，否则工具执行期间可能被误判为「上游卡住」
      if (phaseTimeoutId) clearTimeout(phaseTimeoutId);
      phaseTimeoutId = undefined;

      // DashScope 兼容模式下 abort 会让流静默结束：不抛错、finish_reason 为空。
      // 必须显式识别，否则被截断的回答会被当成正常完成补发 [DONE]
      if (controller.signal.aborted) {
        console.error("流已被中止: 上游流在完成前结束");
        endAborted();
        return;
      }

      // 没有工具调用 → 内容已在流中转发，结束
      if (finishReason !== "tool_calls") {
        send("[DONE]");
        endStream();
        return;
      }

      // 有工具调用 → 构建 assistant message 并执行工具
      const toolCallsArray = Object.values(currentToolCalls);
      messages.push({ role: "assistant", content: null, tool_calls: toolCallsArray });

      for (const toolCall of toolCallsArray) {
        const toolCallId = toolCall.id;
        const toolName = toolCall.function?.name;

        // 入参可能不是合法 JSON：只影响本次工具调用，不中断整条流
        let args = null;
        let argsError = null;
        try {
          args = JSON.parse(toolCall.function?.arguments || "");
        } catch (error) {
          argsError = `工具入参不是合法 JSON: ${error?.message ?? error}`;
        }

        // 发送结构化 tool_call 帧（入参解析失败时为 null，前端仍能展示卡片）
        send(
          JSON.stringify({
            status: "tool_call",
            tool: toolName,
            toolCallId,
            args,
            message: buildToolStatusMessage(toolName, args),
          })
        );

        // 失败路径：同样给模型回填 tool 消息，让它有机会自我修正
        const failTool = (errorText) => {
          messages.push({ role: "tool", tool_call_id: toolCallId, content: errorText });
          send(
            JSON.stringify({
              status: "tool_result",
              tool: toolName,
              toolCallId,
              ok: false,
              error: errorText,
              message: buildToolDoneMessage(toolName, args, false),
            })
          );
        };

        if (argsError) {
          failTool(argsError);
          continue;
        }

        const handler = TOOL_HANDLERS[toolName];
        if (!handler) {
          failTool(`不支持的工具: ${toolName}`);
          continue;
        }

        try {
          const result = await handler(toolCall.function.arguments);
          messages.push({ role: "tool", tool_call_id: toolCallId, content: result });
          send(
            JSON.stringify({
              status: "tool_result",
              tool: toolName,
              toolCallId,
              ok: true,
              result,
              message: buildToolDoneMessage(toolName, args, true),
            })
          );
        } catch (error) {
          failTool(`工具执行失败: ${error?.message ?? error}`);
        }
      }
    }

    // 超过最大轮次
    send(JSON.stringify({ error: "工具调用次数超限" }));
    send("[DONE]");
    endStream();
  } catch (error) {
    if (clientGone && !run) {
      // 客户端已断开：socket 不可写，不再补发任何帧
      console.error("客户端已断开，已中止上游生成:", error?.message ?? error);
    } else if (run && controller?.signal.aborted) {
      // stop / 超时 / 注册表回收触发的中止：不补发错误帧，只关闭流
      // 判 signal 而不是 run.status：上游 abort 后直接抛错时 run 仍是 running，
      // 走通用错误分支会把中止登记成正常结束（run 终态变 finished）
      // 中止来源必须打出来：否则日志里只剩这句，分不清是超时、用户停止还是宽限回收
      console.error(`流已被中止（来源：${run.stopReason ?? "unknown"}）:`, error?.message ?? error);
      endAborted();
    } else {
      console.error("流式处理出错:", error);
      if (!res.headersSent) {
        res.status(500).json({ error: error.message });
      } else {
        send(JSON.stringify({ error: "处理中断" }));
        endStream();
      }
    }
  } finally {
    clearTimeout(totalTimeoutId);
    if (phaseTimeoutId) clearTimeout(phaseTimeoutId);
    if (heartbeatId) clearInterval(heartbeatId);
    if (onClientClose) res.off("close", onClientClose);
  }
});

// 主动停止：前端点「停止」时调用。未知/已结束的 streamId 也返回 ok，便于前端重试
app.post("/api/chat/stop", (req, res) => {
  const streamId = typeof req.body?.streamId === "string" ? req.body.streamId : "";
  if (!streamId) {
    return res.status(400).json({ error: "请求格式错误：streamId 必须为非空字符串" });
  }
  const run = streamRegistry.get(streamId);
  if (run) {
    console.error(`用户主动停止生成（${streamId}）`);
    streamRegistry.stop(run);
  }
  return res.status(200).json({ ok: true });
});

// 状态探测：前端在重试耗尽前先核对服务端事实，避免把「已生成完」或「已中止」误判为网络中断
app.get("/api/chat/stream/:streamId", (req, res) => {
  const streamId = typeof req.params?.streamId === "string" ? req.params.streamId : "";
  const run = streamId ? streamRegistry.get(streamId) : null;
  if (!run) {
    return res.status(404).json({ error: "流不存在或已过期" });
  }
  // status: running | finished | aborted；lastSeq 是已下发帧序号，前端据此判断还缺不缺尾帧
  return res.status(200).json({
    status: run.status,
    lastSeq: run.seq,
    stopReason: run.stopReason,
  });
});

// 请求体不是合法 JSON：express.json() 默认返回 HTML 错误页，这里统一为契约里的 JSON 错误结构
app.use((err, _req, res, next) => {
  if (err?.type === "entity.parse.failed") {
    return res.status(400).json({ error: "请求体不是合法 JSON" });
  }
  return next(err);
});

// ---------------- 7. 启动服务器 ----------------
app.listen(PORT, () => {
  console.log(`✅ 服务器启动成功！`);
  console.log(`📍 请打开浏览器访问：http://localhost:${PORT}`);
  console.log(`⚠️  注意：请确保已在 .env 文件中配置了正确的阿里云密钥！`);
});
