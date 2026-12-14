import { useState, useRef, useEffect, useCallback, KeyboardEvent } from "react";
import { message } from "antd";
import MessageList from "./components/MessageList";
import InputArea from "./components/InputArea";
import ScrollToBottomButton from "./components/ScrollToBottomButton";
import { ConversationSidebar } from "./components/ConversationSidebar";
import { QuestionHistoryPanel } from "./components/QuestionHistoryPanel";
import { PlatformFooter } from "./components/PlatformFooter";
import { SelectionToolbar } from "./components/SelectionToolbar";
import { useConversation } from "./hooks/useConversation";
import { useOnlineStatus } from "./hooks/useOnlineStatus";
import { useTextSelection } from "./hooks/useTextSelection";
import {
  REF_TEXT_MIME_TYPE,
  type ConversationMessage,
  type InterruptInfo,
  type InterruptKind,
  type ToolCallRecord,
} from "./types/conversation";
import { checkIsAtBottom } from "./utils/scroll";
import { streamChat } from "./utils/chatStream";
import {
  isStreamActive,
  nextStreamStatus,
  type StreamAction,
  type StreamStatus,
} from "./utils/streamState";
import { getPlatformInfo } from "./utils/browser";
import { generateUuid } from "./utils/uuid";
import styles from "./App.module.less";

const QUOTE_STORAGE_KEY = "chatbot_quote";

/** 同时生成的会话上限：超出时拒绝新请求，不杀掉用户正在看的回答 */
const MAX_CONCURRENT_STREAMS = 3;
const CONCURRENT_LIMIT_TEXT = "当前已达到最大并发会话，请关闭或等待其他回答完毕后再开启新会话";

type AbortSource = "user" | "offline";

/** 一个会话正在进行的流：按 conversationId 存槽位，会话之间互不覆盖 */
interface StreamSlot {
  messageId: string;
  streamId: string;
  controller: AbortController;
  status: StreamStatus;
}

/** 中断类型 → 气泡末尾固定文案；aborted 的文案由服务端原因拼成 */
const INTERRUPT_TEXTS: Record<Exclude<InterruptKind, "aborted">, string> = {
  offline: "网络已断开，点击刷新继续",
  network: "请求异常，请检查网络连接，点击刷新",
  expired: "上次回复已过期，点击重新生成",
  stopped: "这条消息已停止",
};

/** 服务端自行中止原因 → 兜底文案；正常路径由补读到的服务端错误帧决定 */
const STOP_REASON_TEXTS: Record<string, string> = {
  timeout: "生成超时，已中止",
  grace: "连接断开超时，生成已中止",
};

/** 历史消息 → 请求体：引用按消息自带的 quote 还原为独立项 */
function buildRequestMessages(history: ConversationMessage[]) {
  // 只认待回答问题（历史最后一条）自身的引用；更早轮次的引用与本次提问无关
  const quote = history[history.length - 1]?.quote;
  return [
    ...(quote ? [{ role: "user", content: quote, mimeType: REF_TEXT_MIME_TYPE }] : []),
    ...history.map((item) => ({ role: item.role, content: item.content })),
  ];
}

export function App() {
  const platform = getPlatformInfo();
  const title = "ai 对话";
  // 页面分流只消费 pageType；未知保留原有「在线」回退。
  const onlineText =
    platform.pageType === "pc" ? "pc在线" : platform.pageType === "h5" ? "mobile在线" : "在线";
  const {
    conversations,
    messages,
    activeId,
    createConversation,
    switchConversation,
    updateMessages,
    updateAssistantMessage,
  } = useConversation();

  const [inputText, setInputText] = useState("");
  /** conversationId → 正在进行的流；决定按钮态、工具栏隐藏与并发上限 */
  const [slots, setSlots] = useState<Record<string, StreamSlot>>({});
  const slotsRef = useRef<Record<string, StreamSlot>>({});
  /** 本轮中断来源：决定收尾时写哪种中断态 */
  const abortSourcesRef = useRef<Record<string, AbortSource>>({});
  const [isAtBottom, setIsAtBottom] = useState(true);
  // 引用为单值状态：多次引用以最后一次为准；持久化到 localStorage 跨刷新保留
  const [quote, setQuote] = useState(() => localStorage.getItem(QUOTE_STORAGE_KEY) ?? "");
  const chatHistoryRef = useRef<HTMLDivElement>(null);
  const messagesRef = useRef(messages);
  const conversationsRef = useRef(conversations);
  const activeIdRef = useRef(activeId);
  const inputTextRef = useRef(inputText);
  const quoteRef = useRef(quote);
  const quoteRevisionRef = useRef(0);
  const isOnline = useOnlineStatus();
  const isOnlineRef = useRef(isOnline);

  /** 槽位是「可同步读取」的事实源：事件处理器里要立刻判断某会话是否在生成 */
  const commitSlots = useCallback((next: Record<string, StreamSlot>) => {
    slotsRef.current = next;
    setSlots(next);
  }, []);

  /** 并发名额只算真正在跑的流；终态槽位不应占名额 */
  const countActiveSlots = useCallback(
    () => Object.values(slotsRef.current).filter((item) => isStreamActive(item.status)).length,
    []
  );

  const activeSlot = slots[activeId];
  const isLoading = Boolean(activeSlot);
  /** 正在流式接收的 assistant 消息 id：该条不展示复制/重新生成工具栏 */
  const streamingId = activeSlot?.messageId ?? null;

  const {
    text: selectedText,
    rect: selectionRect,
    visible: selectionVisible,
    hide: hideSelection,
  } = useTextSelection({ allowedSelector: "[data-selectable='assistant']" });

  useEffect(() => {
    messagesRef.current = messages;
    conversationsRef.current = conversations;
    activeIdRef.current = activeId;
    inputTextRef.current = inputText;
  }, [messages, conversations, activeId, inputText]);

  // 断网/恢复：浏览器事件比读超时（最长 10s）快一个数量级，先中断并提示
  const wasOnlineRef = useRef(isOnline);
  useEffect(() => {
    isOnlineRef.current = isOnline;
    if (wasOnlineRef.current === isOnline) return;
    wasOnlineRef.current = isOnline;

    if (!isOnline) {
      message.warning("网络已断开，请检查网络连接");
      // 只中断本地读流；调 /api/chat/stop 会立即拆掉服务端宽限期，续传就没了
      for (const [conversationId, streamSlot] of Object.entries(slotsRef.current)) {
        abortSourcesRef.current[conversationId] = "offline";
        streamSlot.controller.abort();
      }
      return;
    }

    if (
      conversationsRef.current.some((conversation) =>
        conversation.messages.some(
          (item) => item.interrupt?.kind === "offline" || item.interrupt?.kind === "network"
        )
      )
    ) {
      message.success("网络已恢复，点击回答末尾的提示继续");
    }
  }, [isOnline]);

  const handleScroll = useCallback(() => {
    if (chatHistoryRef.current) {
      setIsAtBottom(checkIsAtBottom(chatHistoryRef.current));
    }
  }, []);

  const scrollToBottom = useCallback(() => {
    if (chatHistoryRef.current) {
      chatHistoryRef.current.scrollTo({
        top: chatHistoryRef.current.scrollHeight,
        behavior: "smooth",
      });
    }
  }, []);

  const handleScrollToBottomClick = useCallback(() => {
    setIsAtBottom(true);
    scrollToBottom();
  }, [scrollToBottom]);

  useEffect(() => {
    if (isAtBottom) {
      scrollToBottom();
    }
  }, [messages, isAtBottom, scrollToBottom]);

  // 滚动到指定消息
  const scrollToMessage = useCallback((messageId: string) => {
    if (!chatHistoryRef.current) return;
    const element = chatHistoryRef.current.querySelector(`[data-message-id="${messageId}"]`);
    if (element) {
      element.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, []);

  // 引用唯一修改入口：同步 ref 供 sendMessage 读取最新值，并持久化到 localStorage
  const updateQuote = useCallback((value: string) => {
    quoteRef.current = value;
    quoteRevisionRef.current += 1;
    setQuote(value);
    if (value) {
      localStorage.setItem(QUOTE_STORAGE_KEY, value);
    } else {
      localStorage.removeItem(QUOTE_STORAGE_KEY);
    }
  }, []);

  const handleQuote = useCallback(
    (text: string) => {
      updateQuote(text);
      hideSelection();
    },
    [updateQuote, hideSelection]
  );

  const handleClearQuote = useCallback(() => {
    updateQuote("");
  }, [updateQuote]);

  // 流执行统一入口：发送消息、点击续传、重新生成都走这里
  const runStream = useCallback(
    async ({
      conversationId,
      assistantMessageId,
      streamId,
      requestMessages,
      initialSeq,
      initialContent = "",
      initialToolCalls,
    }: {
      conversationId: string;
      assistantMessageId: string;
      streamId: string;
      requestMessages: unknown[];
      /** 续传起点：已收到的最大帧序号，作为首个请求的 Last-Event-ID */
      initialSeq?: number;
      /** 续传时已生成的正文，作为继续拼接的前缀 */
      initialContent?: string;
      /** 续传时已有的工具记录：结果帧要能归位到断线前的那张卡片 */
      initialToolCalls?: ToolCallRecord[];
    }) => {
      const controller = new AbortController();
      commitSlots({
        ...slotsRef.current,
        [conversationId]: {
          messageId: assistantMessageId,
          streamId,
          controller,
          // 续传会带上已消费的序号（含 0），走 idle:resume；首轮生成走 idle:start
          status:
            nextStreamStatus("idle", initialSeq !== undefined ? "resume" : "start") ?? "connecting",
        },
      });
      delete abortSourcesRef.current[conversationId];
      setIsAtBottom(true);
      // 旧的中断提示要么已被点击消费，要么即将被新的终态覆盖
      updateAssistantMessage(conversationId, assistantMessageId, { interrupt: undefined });

      // 每个 chunk 都会跑一次状态机；非法转换或原地转换直接跳过，不触发渲染
      const markStatus = (action: StreamAction) => {
        const current = slotsRef.current[conversationId];
        if (!current) return;
        const next = nextStreamStatus(current.status, action);
        if (!next || next === current.status) return;
        commitSlots({
          ...slotsRef.current,
          [conversationId]: { ...current, status: next },
        });
      };

      let fullReply = initialContent;
      let hasServerError = false;
      let toolCalls: ToolCallRecord[] = initialToolCalls ? [...initialToolCalls] : [];
      const upsertToolCall = (next: ToolCallRecord) => {
        const exists = toolCalls.some((call) => call.id === next.id);
        toolCalls = exists
          ? toolCalls.map((call) => (call.id === next.id ? { ...call, ...next } : call))
          : [...toolCalls, next];
        updateAssistantMessage(conversationId, assistantMessageId, { toolCalls });
      };

      try {
        const result = await streamChat({
          streamId,
          messages: requestMessages,
          initialSeq,
          isOnline: () => isOnlineRef.current,
          signal: controller.signal,
          onFrame: (frame) => {
            const data = frame as {
              chunk?: string;
              error?: string;
              status?: string;
              tool?: string;
              toolCallId?: string;
              args?: unknown;
              message?: string;
              ok?: boolean;
              result?: string;
            };
            // 任何帧（含工具帧与错误帧）都说明连接有产出：结束首包阶段
            markStatus("firstData");
            // 工具失败帧也带 error，但它属于卡片状态，不能当作整条流失败
            if (data.error && data.status !== "tool_result") {
              hasServerError = true;
              // 中止原因属于 UI 提示，不混入模型产出；已生成的部分原样保留
              updateAssistantMessage(conversationId, assistantMessageId, {
                content: fullReply,
                interrupt: {
                  kind: "aborted",
                  text: fullReply
                    ? `（回复中断：${data.error}）`
                    : `抱歉，服务端出错：${data.error}`,
                },
                statusMessage: undefined,
              });
              // 服务端已给出终态：停止读取，不再重连
              return false;
            }
            if (data.status === "tool_call" && data.toolCallId) {
              upsertToolCall({
                id: data.toolCallId,
                tool: data.tool ?? "",
                args: data.args ?? null,
                status: "running",
                message: data.message,
              });
            }
            if (data.status === "tool_result" && data.toolCallId) {
              const previous = toolCalls.find((call) => call.id === data.toolCallId);
              upsertToolCall({
                id: data.toolCallId,
                tool: data.tool ?? previous?.tool ?? "",
                args: previous?.args ?? null,
                // 服务端完成态文案（过去式）优先，避免卡片出现「已完成 + 正在查询」
                message: data.message ?? previous?.message,
                status: data.ok ? "success" : "error",
                ...(data.ok ? { result: data.result } : { error: data.error }),
              });
            }
            if (data.chunk) {
              fullReply += data.chunk;
              updateAssistantMessage(conversationId, assistantMessageId, {
                content: fullReply,
                statusMessage: undefined,
              });
            }
          },
          onStatus: (text) => {
            if (text) markStatus("reconnect");
            updateAssistantMessage(conversationId, assistantMessageId, { statusMessage: text });
          },
        });

        // 收尾：已生成内容一律保留，只把中断原因写进 interrupt
        const interrupted = (interrupt: InterruptInfo) =>
          updateAssistantMessage(conversationId, assistantMessageId, {
            content: fullReply,
            statusMessage: undefined,
            interrupt,
          });

        if (result.outcome === "offline" || result.outcome === "error") {
          const kind: InterruptKind =
            result.outcome === "offline" || !isOnlineRef.current ? "offline" : "network";
          interrupted({
            kind,
            text: INTERRUPT_TEXTS[kind],
            resume: { streamId, lastSeq: result.lastSeq },
          });
        } else if (result.outcome === "expired") {
          interrupted({ kind: "expired", text: INTERRUPT_TEXTS.expired });
        } else if (result.outcome === "aborted") {
          const stopText = result.stopReason ? STOP_REASON_TEXTS[result.stopReason] : undefined;
          if (stopText) {
            // 探测确认服务端已自行中止：重试与续传都无意义，只留终态说明
            interrupted({ kind: "aborted", text: `（回复中断：${stopText}）` });
          } else if (abortSourcesRef.current[conversationId] === "offline") {
            // 断网导致的中断：服务端 run 还在宽限期内，可以续传
            interrupted({
              kind: "offline",
              text: INTERRUPT_TEXTS.offline,
              resume: { streamId, lastSeq: result.lastSeq },
            });
          } else if (abortSourcesRef.current[conversationId] === "user") {
            // 用户主动停止：已生成内容保留，末尾只留终态说明
            interrupted({ kind: "stopped", text: INTERRUPT_TEXTS.stopped });
          } else {
            // 未知来源的中断（兼容旧调用方）：不补提示，只保留已生成内容
            updateAssistantMessage(conversationId, assistantMessageId, {
              content: fullReply,
              statusMessage: undefined,
              interrupt: undefined,
            });
          }
        } else if (result.outcome === "busy") {
          updateAssistantMessage(conversationId, assistantMessageId, {
            content: "上一条回复仍在生成中，请稍后再试",
            statusMessage: undefined,
          });
        }

        // 收尾标记：只有正常完成能走 finish，其余出口（离线/中断/过期/服务端错误）都是 interrupt
        markStatus(result.outcome === "done" ? "finish" : "interrupt");
        return { result, hasServerError };
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") {
          markStatus("interrupt");
          return { result: null, hasServerError };
        }
        const errorMessage = error instanceof Error ? error.message : String(error);
        console.error("发送失败:", error);
        markStatus("interrupt");
        updateAssistantMessage(conversationId, assistantMessageId, {
          content: `抱歉，出错了: ${errorMessage}`,
        });
        return { result: null, hasServerError };
      } finally {
        // 连接已结束，重连提示不能留在气泡上
        updateAssistantMessage(conversationId, assistantMessageId, { statusMessage: undefined });
        // 流已结束仍停在 running 的工具调用无法再等到结果，统一落到 unknown
        if (toolCalls.some((call) => call.status === "running")) {
          toolCalls = toolCalls.map((call) =>
            call.status === "running" ? { ...call, status: "unknown" } : call
          );
          updateAssistantMessage(conversationId, assistantMessageId, { toolCalls });
        }
        // 释放槽位：该会话回到可发送状态，并让出并发名额
        delete abortSourcesRef.current[conversationId];
        const nextSlots = { ...slotsRef.current };
        delete nextSlots[conversationId];
        commitSlots(nextSlots);
      }
    },
    [commitSlots, updateAssistantMessage]
  );

  const sendMessage = useCallback(async () => {
    const textToSend = inputTextRef.current.trim();
    if (!textToSend) return;

    const conversationId = activeIdRef.current;
    if (!conversationId) return;
    // 同一会话已有流：按钮此时是停止态，这里兜住竞态
    if (slotsRef.current[conversationId]) return;
    // 并发上限：拒绝新请求，不杀掉其他会话正在生成的回答
    if (countActiveSlots() >= MAX_CONCURRENT_STREAMS) {
      message.warning(CONCURRENT_LIMIT_TEXT);
      return;
    }

    const quoteToSend = quoteRef.current;
    const quoteRevisionToSend = quoteRevisionRef.current;
    const newUserMessage = {
      id: generateUuid(),
      role: "user" as const,
      content: textToSend,
      ...(quoteToSend ? { quote: quoteToSend } : {}),
    };
    const updatedMessages = [...messagesRef.current, newUserMessage];
    updateMessages(conversationId, updatedMessages);
    setInputText("");

    const assistantMessageId = generateUuid();
    updateMessages(conversationId, [
      ...updatedMessages,
      { id: assistantMessageId, role: "assistant" as const, content: "" },
    ]);

    // 引用作为 messages 独立项发送，带 mimeType 标记供服务端识别
    const requestMessages = [
      ...(quoteToSend
        ? [{ role: "user" as const, content: quoteToSend, mimeType: REF_TEXT_MIME_TYPE }]
        : []),
      ...updatedMessages.map((msg) => ({
        role: msg.role,
        content: msg.content,
      })),
    ];

    // 每条消息一个 streamId：断线续传与主动停止都靠它定位服务端 run
    const streamId = generateUuid();

    const { result, hasServerError } = await runStream({
      conversationId,
      assistantMessageId,
      streamId,
      requestMessages,
    });

    // 仅完整收到 [DONE] 才消费引用；网络中断、请求中断、服务端错误均保留引用便于重试
    if (
      quoteToSend &&
      result?.outcome === "done" &&
      !hasServerError &&
      quoteRevisionRef.current === quoteRevisionToSend
    ) {
      updateQuote("");
    }
  }, [updateMessages, updateQuote, runStream, countActiveSlots]);

  // 工具栏「重新生成」：用该条之前的历史重跑，服务端视为新对话（新 streamId）
  // 只允许最后一条 assistant 触发（MessageList 控制），中间条重跑会让后续对话与上下文脱节
  const handleRegenerate = useCallback(
    async (messageId: string | number) => {
      const conversationId = activeIdRef.current;
      if (!conversationId) return;
      if (slotsRef.current[conversationId]) return;
      if (countActiveSlots() >= MAX_CONCURRENT_STREAMS) {
        message.warning(CONCURRENT_LIMIT_TEXT);
        return;
      }
      const snapshot = messagesRef.current;
      const index = snapshot.findIndex((item) => item.id === messageId);
      if (index === -1) return;

      updateAssistantMessage(conversationId, snapshot[index].id, {
        content: "",
        interrupt: undefined,
        // 上一轮的工具卡片属于被替换的旧回答，必须一并清掉
        toolCalls: undefined,
      });
      await runStream({
        conversationId,
        assistantMessageId: snapshot[index].id,
        streamId: generateUuid(),
        requestMessages: buildRequestMessages(snapshot.slice(0, index)),
      });
    },
    [runStream, updateAssistantMessage, countActiveSlots]
  );

  // 点击气泡末尾提示：能续传就接着读，已过期就重新生成
  const handleInterruptClick = useCallback(
    async (messageId: string | number) => {
      const conversationId = activeIdRef.current;
      if (!conversationId) return;
      if (slotsRef.current[conversationId]) return;
      if (countActiveSlots() >= MAX_CONCURRENT_STREAMS) {
        message.warning(CONCURRENT_LIMIT_TEXT);
        return;
      }
      const snapshot = messagesRef.current;
      const index = snapshot.findIndex((item) => item.id === messageId);
      if (index === -1) return;

      const target = snapshot[index];
      const interrupt = target.interrupt;
      if (!interrupt) return;

      if (!isOnlineRef.current) {
        message.warning("仍处于离线状态，请检查网络连接");
        return;
      }

      // 上下文只取该条之前的消息；续传时服务端只补发缺口，不重新读 messages
      const history = snapshot.slice(0, index);

      if (interrupt.kind === "expired" || !interrupt.resume) {
        await handleRegenerate(target.id);
        return;
      }

      await runStream({
        conversationId,
        assistantMessageId: target.id,
        streamId: interrupt.resume.streamId,
        initialSeq: interrupt.resume.lastSeq,
        initialContent: target.content,
        initialToolCalls: target.toolCalls,
        requestMessages: buildRequestMessages(history),
      });
    },
    [handleRegenerate, runStream, countActiveSlots]
  );

  // 主动停止：先通知服务端中止上游生成（避免继续烧 token），再中断本地读流
  const handleStop = useCallback(() => {
    const conversationId = activeIdRef.current;
    const streamSlot = slotsRef.current[conversationId];
    if (!streamSlot) return;
    abortSourcesRef.current[conversationId] = "user";
    void fetch("/api/chat/stop", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ streamId: streamSlot.streamId }),
      keepalive: true,
    }).catch(() => {});
    streamSlot.controller.abort();
  }, []);

  const handleKeyPress = useCallback(
    (e: KeyboardEvent<HTMLInputElement>) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        sendMessage();
      }
    },
    [sendMessage]
  );

  const handleNewConversation = useCallback(() => {
    createConversation();
  }, [createConversation]);

  const handleSelectConversation = useCallback(
    (id: string) => {
      switchConversation(id);
    },
    [switchConversation]
  );

  // 提取当前会话的 user questions
  const questions = messages
    .filter((m) => m.role === "user")
    .map((m) => ({ id: m.id, content: m.content }));

  const handleSelectQuestion = useCallback(
    (messageId: string) => {
      scrollToMessage(messageId);
    },
    [scrollToMessage]
  );

  return (
    <div className={styles["app-layout"]}>
      <ConversationSidebar
        conversations={conversations}
        activeId={activeId}
        onNewConversation={handleNewConversation}
        onSelectConversation={handleSelectConversation}
      />

      <div className={styles.container}>
        <header className={styles.header}>
          <h1>{title}</h1>
          <p className={styles.subtitle}>
            <span className={styles["status-dot"]}></span>
            {onlineText}
          </p>
        </header>

        <main className={styles.main}>
          <div className={styles["chat-history-wrapper"]}>
            <div
              ref={chatHistoryRef}
              className={styles["chat-history"]}
              role="log"
              aria-label="聊天记录"
              aria-live="polite"
              onScroll={handleScroll}
            >
              <MessageList
                messages={messages}
                onInterruptClick={handleInterruptClick}
                interruptDisabled={isLoading}
                streamingMessageId={streamingId}
                onRegenerate={handleRegenerate}
              />
            </div>
            <ScrollToBottomButton visible={!isAtBottom} onClick={handleScrollToBottomClick} />
            <SelectionToolbar
              text={selectedText}
              rect={selectionRect}
              visible={selectionVisible}
              onQuote={handleQuote}
              onHide={hideSelection}
            />
            <QuestionHistoryPanel questions={questions} onSelectQuestion={handleSelectQuestion} />
          </div>

          <InputArea
            inputText={inputText}
            setInputText={setInputText}
            isLoading={isLoading}
            sendMessage={sendMessage}
            onStop={handleStop}
            handleKeyPress={handleKeyPress}
            quote={quote}
            onClearQuote={handleClearQuote}
          />
        </main>

        <footer className={styles.footer}>
          Powered by 阿里云百炼 <PlatformFooter platform={platform} />
        </footer>
      </div>
    </div>
  );
}

export default App;
