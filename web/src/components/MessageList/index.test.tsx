import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { message } from "antd";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { copyToClipboard } from "../../utils/copy";
import MessageList from "./index";

vi.mock("../../utils/copy", () => ({
  copyToClipboard: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("antd", () => ({
  message: {
    success: vi.fn(),
    error: vi.fn(),
  },
  // Tooltip 仅提供悬停提示，测试里直接透传子节点
  Tooltip: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

const userMessage = {
  id: "msg-1",
  role: "user" as const,
  content: "要 pdf 格式",
};

const assistantMessage = {
  id: "msg-2",
  role: "assistant" as const,
  content: "**好的**，这是代码：\n```js\nconst a = 1;\n```",
};

describe("MessageList markdown rendering", () => {
  it("renders unordered list items from markdown dashes", () => {
    const markdown = "- 第一项\n- 第二项";
    render(<MessageList messages={[{ id: "md-list", role: "assistant", content: markdown }]} />);

    const listItems = screen.getAllByRole("listitem");
    expect(listItems).toHaveLength(2);
    expect(listItems[0]).toHaveTextContent("第一项");
    expect(listItems[1]).toHaveTextContent("第二项");
  });

  it("renders code blocks inside pre and code elements", () => {
    const markdown = "```js\nconst a = 1;\n```";
    render(<MessageList messages={[{ id: "md-code", role: "assistant", content: markdown }]} />);

    const pre = document.querySelector("pre");
    const code = document.querySelector("code");
    expect(pre).toBeInTheDocument();
    expect(code).toBeInTheDocument();
    expect(code).toHaveTextContent("const a = 1;");
  });

  it("renders bold text as strong", () => {
    const markdown = "**bold**";
    render(<MessageList messages={[{ id: "md-bold", role: "assistant", content: markdown }]} />);

    const strong = document.querySelector("strong");
    expect(strong).toBeInTheDocument();
    expect(strong).toHaveTextContent("bold");
  });
});

describe("MessageList copy", () => {
  it("shows copy button on user message hover and copies content on click", async () => {
    const user = userEvent.setup();
    render(<MessageList messages={[userMessage]} />);

    const bubble = screen.getByText("要 pdf 格式");
    await user.hover(bubble);

    const copyButton = screen.getByRole("button", { name: /复制/i });
    await user.click(copyButton);

    expect(copyToClipboard).toHaveBeenCalledWith("要 pdf 格式");
    expect(message.success).toHaveBeenCalledWith("复制成功");
  });

  it("shows dropdown on assistant message hover and copies plain text", async () => {
    const user = userEvent.setup();
    render(<MessageList messages={[assistantMessage]} />);

    const toggleButton = screen.getByRole("button", { name: /复制选项/i });
    await user.hover(toggleButton);

    const plainCopyItem = screen.getByRole("menuitem", { name: "复制" });
    await user.click(plainCopyItem);

    expect(copyToClipboard).toHaveBeenCalledWith("好的，这是代码：\nconst a = 1;");
    expect(message.success).toHaveBeenCalledWith("复制成功");
  });

  it("copies raw markdown when '复制为 Markdown' is selected", async () => {
    const user = userEvent.setup();
    render(<MessageList messages={[assistantMessage]} />);

    const toggleButton = screen.getByRole("button", { name: /复制选项/i });
    await user.hover(toggleButton);

    const markdownItem = screen.getByRole("menuitem", { name: "复制为 Markdown" });
    await user.click(markdownItem);

    expect(copyToClipboard).toHaveBeenCalledWith(assistantMessage.content);
    expect(message.success).toHaveBeenCalledWith("复制成功");
  });

  it("shows error toast when copy fails", async () => {
    const mockedCopy = vi.mocked(copyToClipboard);
    mockedCopy.mockRejectedValueOnce(new Error("fail"));

    const user = userEvent.setup();
    render(<MessageList messages={[userMessage]} />);

    const bubble = screen.getByText("要 pdf 格式");
    await user.hover(bubble);

    const copyButton = screen.getByRole("button", { name: /复制/i });
    await user.click(copyButton);

    await vi.waitFor(() => {
      expect(message.error).toHaveBeenCalledWith("复制失败");
    });
  });
});

describe("MessageList 工具卡片", () => {
  const toolCall = {
    id: "call_0",
    tool: "get_weather",
    args: { location: "杭州" },
    status: "success" as const,
    result: "杭州晴 28℃",
  };

  it("assistant 气泡内渲染工具卡片与正文", () => {
    render(
      <MessageList
        messages={[
          { id: "msg-tool", role: "assistant", content: "杭州今天晴", toolCalls: [toolCall] },
        ]}
      />
    );

    expect(screen.getByText("get_weather")).toBeInTheDocument();
    expect(screen.getByText("杭州今天晴")).toBeInTheDocument();
  });

  it("正文为空但有工具卡片时不显示正在输入动画", () => {
    render(
      <MessageList
        messages={[{ id: "msg-tool-only", role: "assistant", content: "", toolCalls: [toolCall] }]}
      />
    );

    expect(screen.getByText("get_weather")).toBeInTheDocument();
    expect(screen.queryByLabelText("正在输入")).toBeNull();
  });

  it("用户气泡不渲染工具卡片", () => {
    render(
      <MessageList
        messages={[{ id: "msg-user-tool", role: "user", content: "查天气", toolCalls: [toolCall] }]}
      />
    );

    expect(screen.queryByText("get_weather")).toBeNull();
  });
});

describe("MessageList quote and selectable", () => {
  it("renders quote line above user content when message has quote", () => {
    render(
      <MessageList
        messages={[{ id: "q1", role: "user", content: "帮我总结", quote: "这是引用的原文" }]}
      />
    );

    expect(screen.getByText("这是引用的原文")).toBeInTheDocument();
    expect(screen.getByText("帮我总结")).toBeInTheDocument();
  });

  it("marks assistant bubble as selectable container", () => {
    const { container } = render(<MessageList messages={[assistantMessage]} />);

    const selectable = container.querySelector("[data-selectable='assistant']");
    expect(selectable).toBeInTheDocument();
    expect(selectable).toHaveTextContent("好的");
  });

  it("does not mark user bubble as selectable container", () => {
    const { container } = render(<MessageList messages={[userMessage]} />);

    expect(container.querySelector("[data-selectable='assistant']")).not.toBeInTheDocument();
  });
});

describe("MessageList interrupt notice", () => {
  const offlineMessage = {
    id: "it-1",
    role: "assistant" as const,
    content: "已生成的部分内容",
    interrupt: {
      kind: "offline" as const,
      text: "网络已断开，点击刷新继续",
      resume: { streamId: "s1", lastSeq: 4 },
    },
  };

  it("可点击的提醒把消息 id 交给上层", async () => {
    const onInterruptClick = vi.fn();
    render(<MessageList messages={[offlineMessage]} onInterruptClick={onInterruptClick} />);

    await userEvent.click(screen.getByRole("button", { name: /点击刷新继续/ }));

    expect(onInterruptClick).toHaveBeenCalledWith("it-1");
  });

  it("续传进行中禁止重复点击", async () => {
    const onInterruptClick = vi.fn();
    render(
      <MessageList
        messages={[offlineMessage]}
        onInterruptClick={onInterruptClick}
        interruptDisabled
      />
    );

    const button = screen.getByRole("button", { name: /点击刷新继续/ });
    expect(button).toBeDisabled();

    await userEvent.click(button);
    expect(onInterruptClick).not.toHaveBeenCalled();
  });

  it("服务端主动中止只展示文案，不提供可点入口", () => {
    render(
      <MessageList
        messages={[
          {
            id: "it-2",
            role: "assistant",
            content: "内容",
            interrupt: { kind: "aborted", text: "（回复中断：生成超时，已中止）" },
          },
        ]}
      />
    );

    expect(screen.queryByRole("button", { name: /回复中断/ })).not.toBeInTheDocument();
    expect(screen.getByText(/生成超时，已中止/)).toBeInTheDocument();
  });
});

describe("MessageList 停止提示与工具栏", () => {
  it("主动停止后在末尾展示不可点的提示", () => {
    render(
      <MessageList
        messages={[
          {
            id: "stop-1",
            role: "assistant",
            content: "已生成的部分",
            interrupt: { kind: "stopped", text: "这条消息已停止" },
          },
        ]}
      />
    );

    expect(screen.getByText("这条消息已停止")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /这条消息已停止/ })).toBeNull();
  });

  it("重新生成只出现在最后一条 assistant 消息上", async () => {
    const onRegenerate = vi.fn();
    render(
      <MessageList
        messages={[
          { id: "a-1", role: "assistant", content: "第一个回答" },
          { id: "u-1", role: "user", content: "再问一句" },
          { id: "a-2", role: "assistant", content: "第二个回答" },
        ]}
        onRegenerate={onRegenerate}
      />
    );

    const buttons = screen.getAllByRole("button", { name: "重新生成" });
    expect(buttons).toHaveLength(1);

    await userEvent.click(buttons[0]);
    expect(onRegenerate).toHaveBeenCalledWith("a-2");
  });

  it("正在生成的消息不展示工具栏", () => {
    render(<MessageList messages={[assistantMessage]} streamingMessageId="msg-2" />);

    expect(screen.queryByRole("button", { name: "复制选项" })).toBeNull();
    expect(screen.queryByRole("button", { name: "重新生成" })).toBeNull();
  });

  it("已有内容时重连状态行仍然可见", () => {
    render(
      <MessageList
        messages={[
          {
            id: "s-1",
            role: "assistant",
            content: "写到一半",
            statusMessage: "网络不稳定，正在重连（1/3）…",
          },
        ]}
      />
    );

    expect(screen.getByText("写到一半")).toBeInTheDocument();
    expect(screen.getByText("网络不稳定，正在重连（1/3）…")).toBeInTheDocument();
  });
});
