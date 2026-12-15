import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { message } from "antd";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { copyToClipboard } from "../../utils/copy";
import type { ToolCallRecord } from "../../types/conversation";
import ToolCard from "./index";

vi.mock("../../utils/copy", () => ({
  copyToClipboard: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("antd", () => ({
  message: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

const baseCall: ToolCallRecord = {
  id: "call_0",
  tool: "get_weather",
  args: { location: "杭州", forecast_days: 2 },
  status: "running",
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("ToolCard", () => {
  it("默认收起：只展示工具名与执行中摘要", () => {
    render(<ToolCard call={{ ...baseCall, message: "🌤️ 正在查询杭州的天气..." }} />);

    expect(screen.getByText("get_weather")).toBeInTheDocument();
    expect(screen.getByText("执行中")).toBeInTheDocument();
    expect(screen.getByText("🌤️ 正在查询杭州的天气...")).toBeInTheDocument();

    const toggle = screen.getByRole("button", { name: /get_weather/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText(/forecast_days/)).toBeNull();
  });

  it("点击展开后可见入参与结果，再次点击收起", async () => {
    const user = userEvent.setup();
    render(<ToolCard call={{ ...baseCall, status: "success", result: "杭州晴 28℃" }} />);

    await user.click(screen.getByRole("button", { name: /get_weather/ }));

    expect(screen.getByRole("button", { name: /get_weather/ })).toHaveAttribute(
      "aria-expanded",
      "true"
    );
    expect(screen.getByText(/forecast_days/)).toBeInTheDocument();
    expect(screen.getByText("杭州晴 28℃")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /get_weather/ }));
    expect(screen.queryByText(/forecast_days/)).toBeNull();
  });

  it("失败态展示错误文本", async () => {
    const user = userEvent.setup();
    render(
      <ToolCard call={{ ...baseCall, status: "error", error: "工具执行失败: 天气接口 500" }} />
    );

    expect(screen.getByText("失败")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /get_weather/ }));
    expect(screen.getByText("工具执行失败: 天气接口 500")).toBeInTheDocument();
  });

  it("入参解析失败（args 为 null）时展开提示无法解析", async () => {
    const user = userEvent.setup();
    render(
      <ToolCard call={{ ...baseCall, args: null, status: "error", error: "入参不是合法 JSON" }} />
    );

    await user.click(screen.getByRole("button", { name: /get_weather/ }));
    expect(screen.getByText("入参无法解析")).toBeInTheDocument();
  });

  it("unknown 态不展示执行中，展示调用结果未知", () => {
    render(<ToolCard call={{ ...baseCall, status: "unknown" }} />);

    expect(screen.getByText("调用结果未知")).toBeInTheDocument();
    expect(screen.queryByText("执行中")).toBeNull();
  });
});

describe("ToolCard 复制按钮", () => {
  const fullCall: ToolCallRecord = {
    id: "call_copy",
    tool: "get_weather",
    args: { location: "杭州", forecast_days: 2 },
    status: "error",
    result: "杭州晴 28℃",
    error: "工具执行失败: 天气接口 500",
  };

  async function renderExpanded(call: ToolCallRecord = fullCall) {
    const user = userEvent.setup();
    render(<ToolCard call={call} />);
    await user.click(screen.getByRole("button", { name: /get_weather/ }));
    return user;
  }

  it("展开后复制入参为格式化 JSON", async () => {
    const user = await renderExpanded();

    await user.click(screen.getByRole("button", { name: "复制入参" }));

    expect(copyToClipboard).toHaveBeenCalledWith(JSON.stringify(fullCall.args, null, 2));
    expect(message.success).toHaveBeenCalledWith("复制成功");
  });

  it("复制结果与错误为原文", async () => {
    const user = await renderExpanded();

    await user.click(screen.getByRole("button", { name: "复制结果" }));
    expect(copyToClipboard).toHaveBeenCalledWith("杭州晴 28℃");

    await user.click(screen.getByRole("button", { name: "复制错误" }));
    expect(copyToClipboard).toHaveBeenCalledWith("工具执行失败: 天气接口 500");
  });

  it("复制失败提示复制失败", async () => {
    vi.mocked(copyToClipboard).mockRejectedValueOnce(new Error("fail"));
    const user = await renderExpanded();

    await user.click(screen.getByRole("button", { name: "复制结果" }));

    await vi.waitFor(() => {
      expect(message.error).toHaveBeenCalledWith("复制失败");
    });
  });

  it("args 为 null 时不显示入参复制按钮", async () => {
    await renderExpanded({ ...fullCall, args: null });

    expect(screen.queryByRole("button", { name: "复制入参" })).toBeNull();
    expect(screen.getByRole("button", { name: "复制结果" })).toBeInTheDocument();
  });
});
