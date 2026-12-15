import { memo, useCallback, useMemo } from "react";
import { message, Tooltip } from "antd";
import ReactMarkdown from "react-markdown";

import { copyToClipboard } from "../../utils/copy";
import { stripMarkdown } from "../../utils/markdown";
import type { InterruptInfo, ToolCallRecord } from "../../types/conversation";
import ToolCard from "../ToolCard";
import styles from "./index.module.less";

interface Message {
  id: string | number;
  role: string;
  content?: string;
  statusMessage?: string;
  toolCalls?: ToolCallRecord[];
  quote?: string;
  interrupt?: InterruptInfo;
}

interface MessageListProps {
  messages: Message[];
  /** 点了气泡末尾的「刷新 / 重新生成」；参数是消息 id */
  onInterruptClick?: (messageId: string | number) => void;
  /** 续传/重新生成进行中，禁止重复点击 */
  interruptDisabled?: boolean;
  /** 正在流式接收的消息 id：该条不展示工具栏（复制/重新生成） */
  streamingMessageId?: string | number | null;
  /** 工具栏的「重新生成」；仅最后一条 assistant 消息可触发 */
  onRegenerate?: (messageId: string | number) => void;
}

function CopyIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
    </svg>
  );
}

function RefreshIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polyline points="23 4 23 10 17 10"></polyline>
      <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"></path>
    </svg>
  );
}

function ChevronIcon() {
  return (
    <svg
      width="10"
      height="10"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polyline points="6 9 12 15 18 9"></polyline>
    </svg>
  );
}

interface MessageActionsProps {
  content: string;
  role: string;
  messageId: string | number;
  /** 只有最后一条 assistant 消息提供重新生成 */
  canRegenerate: boolean;
  onRegenerate?: (messageId: string | number) => void;
}

const MessageActions = memo(
  ({ content, role, messageId, canRegenerate, onRegenerate }: MessageActionsProps) => {
    const handleCopy = useCallback(async () => {
      try {
        await copyToClipboard(content);
        message.success("复制成功");
      } catch {
        message.error("复制失败");
      }
    }, [content]);

    const handleCopyPlain = useCallback(async () => {
      try {
        await copyToClipboard(stripMarkdown(content));
        message.success("复制成功");
      } catch {
        message.error("复制失败");
      }
    }, [content]);

    const handleCopyMarkdown = useCallback(async () => {
      try {
        await copyToClipboard(content);
        message.success("复制成功");
      } catch {
        message.error("复制失败");
      }
    }, [content]);

    const handleRegenerate = useCallback(() => {
      onRegenerate?.(messageId);
    }, [messageId, onRegenerate]);

    if (role === "user") {
      return (
        <div className={styles["copy-group"]}>
          <button
            type="button"
            className={styles["copy-button"]}
            aria-label="复制"
            onClick={handleCopy}
          >
            <CopyIcon />
          </button>
        </div>
      );
    }

    return (
      <div className={styles["copy-group"]}>
        <button
          type="button"
          className={`${styles["copy-button"]} ${styles["copy-button-dropdown"]}`}
          aria-label="复制选项"
          aria-haspopup="menu"
        >
          <CopyIcon />
          <ChevronIcon />
        </button>
        <div className={styles["copy-menu"]} role="menu">
          <button
            type="button"
            className={styles["copy-menu-item"]}
            role="menuitem"
            onClick={handleCopyPlain}
          >
            复制
          </button>
          <button
            type="button"
            className={styles["copy-menu-item"]}
            role="menuitem"
            onClick={handleCopyMarkdown}
          >
            复制为 Markdown
          </button>
        </div>
        {canRegenerate ? (
          <Tooltip title="重新生成">
            <button
              type="button"
              className={styles["copy-button"]}
              aria-label="重新生成"
              onClick={handleRegenerate}
            >
              <RefreshIcon />
            </button>
          </Tooltip>
        ) : null}
      </div>
    );
  }
);

const MessageList = memo(
  ({
    messages,
    onInterruptClick,
    interruptDisabled,
    streamingMessageId,
    onRegenerate,
  }: MessageListProps) => {
    // 重新生成只服务最后一条 assistant 消息：中间条重跑会让后续对话与上下文脱节
    const lastAssistantId = useMemo(
      () => [...messages].reverse().find((item) => item.role === "assistant")?.id ?? null,
      [messages]
    );

    return (
      <>
        {messages.map((message) => (
          <div
            key={message.id}
            data-message-id={message.id}
            className={`${styles.message} ${message.role === "user" ? styles["user-message"] : styles["bot-message"]}`}
          >
            <div
              className={styles.bubble}
              data-selectable={message.role === "assistant" ? "assistant" : undefined}
            >
              {message.quote ? <div className={styles.quote}>{message.quote}</div> : null}
              {message.role === "assistant" && message.toolCalls?.length ? (
                <div className={styles["tool-calls"]}>
                  {message.toolCalls.map((call) => (
                    <ToolCard key={call.id} call={call} />
                  ))}
                </div>
              ) : null}
              {message.content ? (
                <ReactMarkdown>{message.content}</ReactMarkdown>
              ) : (
                message.role === "assistant" &&
                !message.toolCalls?.length &&
                !message.interrupt &&
                !message.statusMessage && (
                  <span className={styles["typing-indicator"]} aria-label="正在输入">
                    <span className={styles["typing-dot"]}></span>
                    <span className={styles["typing-dot"]}></span>
                    <span className={styles["typing-dot"]}></span>
                  </span>
                )
              )}
              {/* 重连进度不能因已有内容而被吞掉，否则断开期间界面毫无反馈 */}
              {message.statusMessage ? (
                <span className={styles.status}>{message.statusMessage}</span>
              ) : null}
              {message.interrupt ? (
                message.interrupt.kind === "aborted" || message.interrupt.kind === "stopped" ? (
                  // 服务端已中止/用户已停止：没有可续传的 run，末尾只留说明文案
                  <span className={styles["interrupt-static"]}>{message.interrupt.text}</span>
                ) : (
                  <button
                    type="button"
                    className={styles.interrupt}
                    disabled={interruptDisabled}
                    onClick={() => onInterruptClick?.(message.id)}
                  >
                    <RefreshIcon />
                    {message.interrupt.text}
                  </button>
                )
              ) : null}
            </div>
            {message.id === streamingMessageId ? null : (
              <MessageActions
                content={message.content ?? ""}
                role={message.role}
                messageId={message.id}
                canRegenerate={message.id === lastAssistantId}
                onRegenerate={onRegenerate}
              />
            )}
          </div>
        ))}
      </>
    );
  }
);

export default MessageList;
