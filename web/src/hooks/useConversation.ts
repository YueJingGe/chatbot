import { useState, useCallback, useRef, useEffect } from "react";
import { message } from "antd";
import type { Conversation, ConversationMessage } from "../types/conversation";
import { generateUuid } from "../utils/uuid";

const STORAGE_KEY_CONVERSATIONS = "chatbot_conversations";
const STORAGE_KEY_ACTIVE_ID = "chatbot_active_id";

function createDefaultConversation(): Conversation {
  const now = Date.now();
  return {
    id: generateUuid(),
    title: "新对话",
    messages: [
      {
        id: generateUuid(),
        role: "assistant",
        content: "你好！我是你的AI助手。",
      },
    ],
    createdAt: now,
    updatedAt: now,
  };
}

function loadConversations(): Conversation[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_CONVERSATIONS);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (
        Array.isArray(parsed) &&
        parsed.every(
          (c) =>
            c &&
            typeof c.id === "string" &&
            typeof c.title === "string" &&
            Array.isArray(c.messages) &&
            c.messages.every(
              (m: unknown) =>
                m &&
                typeof m === "object" &&
                typeof (m as Record<string, unknown>).id === "string" &&
                ((m as Record<string, unknown>).role === "user" ||
                  (m as Record<string, unknown>).role === "assistant") &&
                typeof (m as Record<string, unknown>).content === "string"
            ) &&
            typeof c.createdAt === "number" &&
            typeof c.updatedAt === "number"
        )
      ) {
        return sanitizeForStorage(parsed);
      }
    }
  } catch {
    /* 解析失败，使用默认值 */
  }
  return [];
}

/**
 * 流状态只对当前页面有效：落盘/加载边界统一降级，
 * 避免刷新后出现指向已消失 run 的续传入口
 */
function sanitizeForStorage(conversations: Conversation[]): Conversation[] {
  return conversations.map((conversation) => ({
    ...conversation,
    messages: conversation.messages.map((item): ConversationMessage => {
      // 只有终态说明值得保留；offline / network / expired 依赖仍然活着的服务端 run
      const keptInterrupt =
        item.interrupt && (item.interrupt.kind === "stopped" || item.interrupt.kind === "aborted")
          ? { kind: item.interrupt.kind, text: item.interrupt.text }
          : undefined;
      // 跨页后不可能再收到 tool_result，执行中一律按未知结果收尾
      const settledToolCalls = item.toolCalls?.map((call) =>
        call.status === "running" ? { ...call, status: "unknown" as const } : call
      );
      return {
        id: item.id,
        role: item.role,
        content: item.content,
        ...(item.quote ? { quote: item.quote } : {}),
        ...(keptInterrupt ? { interrupt: keptInterrupt } : {}),
        ...(settledToolCalls && settledToolCalls.length > 0 ? { toolCalls: settledToolCalls } : {}),
      };
    }),
  }));
}

function loadActiveId(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY_ACTIVE_ID);
  } catch {
    return null;
  }
}

function saveConversations(conversations: Conversation[]) {
  try {
    localStorage.setItem(
      STORAGE_KEY_CONVERSATIONS,
      JSON.stringify(sanitizeForStorage(conversations))
    );
  } catch {
    /* 存储满或禁止访问，保留内存状态 */
  }
}

function saveActiveId(id: string) {
  try {
    localStorage.setItem(STORAGE_KEY_ACTIVE_ID, id);
  } catch {
    /* 存储满或禁止访问，保留内存状态 */
  }
}

function getConversationTitle(messages: ConversationMessage[]): string {
  const firstUserMsg = messages.find((m) => m.role === "user");
  if (firstUserMsg) {
    return firstUserMsg.content.slice(0, 20) + (firstUserMsg.content.length > 20 ? "..." : "");
  }
  return "新对话";
}

export function useConversation() {
  const [conversations, setConversations] = useState<Conversation[]>(() => {
    const stored = loadConversations();
    if (stored.length > 0) return stored;
    const initial = [createDefaultConversation()];
    saveConversations(initial);
    return initial;
  });

  const [activeId, setActiveId] = useState<string>(() => {
    const storedId = loadActiveId();
    if (storedId && conversations.some((c) => c.id === storedId)) return storedId;
    const firstId = conversations[0]?.id;
    if (firstId) saveActiveId(firstId);
    return firstId ?? "";
  });

  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingSaveRef = useRef<Conversation[] | null>(null);

  const activeConversation = conversations.find((c) => c.id === activeId) ?? null;
  const messages = activeConversation?.messages ?? [];

  // 防抖保存
  const persistConversations = useCallback((next: Conversation[]) => {
    pendingSaveRef.current = next;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      saveConversations(next);
      pendingSaveRef.current = null;
    }, 300);
  }, []);

  // 组件卸载 / 页面关闭时：清除定时器，若有待写入数据则同步落盘
  useEffect(() => {
    const flushPendingSave = () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      if (pendingSaveRef.current) {
        saveConversations(pendingSaveRef.current);
        pendingSaveRef.current = null;
      }
    };

    window.addEventListener("pagehide", flushPendingSave);

    return () => {
      window.removeEventListener("pagehide", flushPendingSave);
      flushPendingSave();
    };
  }, []);

  // 写入必须显式指定会话：后台会话的流在 activeId 已切走时也要能写回自己
  const updateMessages = useCallback(
    (conversationId: string, newMessages: ConversationMessage[]) => {
      setConversations((prev) => {
        const next = prev.map((c) => {
          if (c.id !== conversationId) return c;
          const title = c.messages.some((m) => m.role === "user")
            ? c.title
            : getConversationTitle(newMessages);
          return { ...c, messages: newMessages, title, updatedAt: Date.now() };
        });
        persistConversations(next);
        return next;
      });
    },
    [persistConversations]
  );

  // 基于 state 最新值，局部更新 assistant 消息（避免闭包快照覆盖）
  const updateAssistantMessage = useCallback(
    (conversationId: string, assistantId: string, patch: Partial<ConversationMessage>) => {
      setConversations((prev) => {
        const next = prev.map((c) => {
          if (c.id !== conversationId) return c;
          const msgs = c.messages.map((m) => (m.id === assistantId ? { ...m, ...patch } : m));
          return { ...c, messages: msgs, updatedAt: Date.now() };
        });
        persistConversations(next);
        return next;
      });
    },
    [persistConversations]
  );

  const createConversation = useCallback((): boolean => {
    const current = conversations.find((c) => c.id === activeId);
    const hasUserMessages = current?.messages.some((m) => m.role === "user");

    if (!hasUserMessages) {
      message.info("当前已是新对话");
      return false;
    }

    const newConv = createDefaultConversation();
    setConversations((prev) => {
      const next = [newConv, ...prev];
      persistConversations(next);
      return next;
    });
    setActiveId(newConv.id);
    saveActiveId(newConv.id);
    return true;
  }, [conversations, activeId, persistConversations]);

  const switchConversation = useCallback(
    (id: string) => {
      if (id === activeId) return;
      setActiveId(id);
      saveActiveId(id);
    },
    [activeId]
  );

  return {
    conversations,
    activeConversation,
    messages,
    activeId,
    createConversation,
    switchConversation,
    updateMessages,
    updateAssistantMessage,
  };
}
