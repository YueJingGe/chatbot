import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useConversation } from "./useConversation";

const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("useConversation", () => {
  afterEach(() => {
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  it("非安全上下文初始化默认会话不崩溃，id 使用降级 UUID", () => {
    localStorage.clear();
    // 复现真机场景：http + 局域网 IP 下 crypto.randomUUID 不存在。
    const realGetRandomValues = globalThis.crypto.getRandomValues.bind(globalThis.crypto);
    vi.stubGlobal("crypto", { getRandomValues: realGetRandomValues });

    const { result } = renderHook(() => useConversation());

    expect(result.current.conversations).toHaveLength(1);
    expect(result.current.conversations[0]?.id).toMatch(UUID_V4_REGEX);
  });

  it("按传入的 conversationId 写入，切走会话后后台流仍写回原会话", () => {
    const { result } = renderHook(() => useConversation());
    const conversationA = result.current.activeId;

    act(() => {
      result.current.updateMessages(conversationA, [
        { id: "user-a", role: "user", content: "第一问" },
        { id: "assistant-a", role: "assistant", content: "" },
      ]);
    });

    act(() => {
      result.current.createConversation();
    });
    const conversationB = result.current.activeId;
    expect(conversationB).not.toBe(conversationA);

    // 模拟会话 A 的流在后台继续产出：此时 activeId 已是 B
    act(() => {
      result.current.updateAssistantMessage(conversationA, "assistant-a", { content: "后台写入" });
    });

    const messagesA = result.current.conversations.find((c) => c.id === conversationA)?.messages;
    const messagesB = result.current.conversations.find((c) => c.id === conversationB)?.messages;
    expect(messagesA?.find((m) => m.id === "assistant-a")?.content).toBe("后台写入");
    expect(messagesB?.some((m) => m.content === "后台写入")).toBe(false);
  });

  it("刷新后不恢复流状态：可恢复提示与 running 工具调用一律降级", () => {
    localStorage.setItem(
      "chatbot_conversations",
      JSON.stringify([
        {
          id: "c1",
          title: "旧会话",
          createdAt: 1,
          updatedAt: 2,
          messages: [
            { id: "u1", role: "user", content: "问题" },
            {
              id: "a1",
              role: "assistant",
              content: "答了一半",
              statusMessage: "网络不稳定，正在重连（2/3）…",
              interrupt: {
                kind: "offline",
                text: "网络已断开，点击刷新继续",
                resume: { streamId: "s1", lastSeq: 3 },
              },
              toolCalls: [{ id: "t1", tool: "getWeather", args: null, status: "running" }],
            },
            {
              id: "a2",
              role: "assistant",
              content: "已停止",
              interrupt: { kind: "stopped", text: "这条消息已停止" },
            },
          ],
        },
      ])
    );
    localStorage.setItem("chatbot_active_id", "c1");

    const { result } = renderHook(() => useConversation());
    const interrupted = result.current.messages.find((m) => m.id === "a1");
    const stopped = result.current.messages.find((m) => m.id === "a2");

    // 流身份跨页已失效：不能留下可点的「点击刷新继续」
    expect(interrupted?.interrupt).toBeUndefined();
    expect(interrupted?.statusMessage).toBeUndefined();
    expect(interrupted?.toolCalls?.[0]?.status).toBe("unknown");
    // 终态说明仍成立，保留
    expect(stopped?.interrupt?.kind).toBe("stopped");
  });

  it("写入持久化时剔除 resume，不把流身份落盘", () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useConversation());
      const conversationId = result.current.activeId;
      const assistantId = result.current.messages[0].id;

      act(() => {
        result.current.updateAssistantMessage(conversationId, assistantId, {
          interrupt: {
            kind: "network",
            text: "请求异常，请检查网络连接，点击刷新",
            resume: { streamId: "s1", lastSeq: 9 },
          },
        });
      });
      act(() => {
        vi.advanceTimersByTime(400);
      });

      const stored = JSON.parse(localStorage.getItem("chatbot_conversations") ?? "[]");
      const storedMessage = stored[0].messages.find((m: { id: string }) => m.id === assistantId);
      expect(storedMessage.interrupt).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});
