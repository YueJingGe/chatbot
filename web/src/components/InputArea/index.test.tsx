import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import InputArea from "./index";

const defaultProps = {
  inputText: "",
  setInputText: vi.fn(),
  isLoading: false,
  sendMessage: vi.fn(),
  handleKeyPress: vi.fn(),
};

describe("InputArea", () => {
  test("发送按钮在输入为空字符串时被禁用", () => {
    render(<InputArea {...defaultProps} inputText="" />);
    expect(screen.getByRole("button", { name: "发送消息" })).toBeDisabled();
  });

  test("发送按钮在输入仅包含空白字符时被禁用", () => {
    render(<InputArea {...defaultProps} inputText="   " />);
    expect(screen.getByRole("button", { name: "发送消息" })).toBeDisabled();
  });

  test("发送按钮在输入非空时可用", () => {
    render(<InputArea {...defaultProps} inputText="hello" />);
    expect(screen.getByRole("button", { name: "发送消息" })).toBeEnabled();
  });

  test("加载中时发送按钮被替换为停止按钮", () => {
    render(<InputArea {...defaultProps} inputText="hello" isLoading />);
    expect(screen.queryByRole("button", { name: "发送消息" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "停止生成" })).toBeEnabled();
  });

  test("点击停止按钮时调用 onStop", () => {
    const onStop = vi.fn();
    render(<InputArea {...defaultProps} inputText="hello" isLoading onStop={onStop} />);
    fireEvent.click(screen.getByRole("button", { name: "停止生成" }));
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  test("未加载时不显示停止按钮", () => {
    render(<InputArea {...defaultProps} inputText="hello" onStop={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "停止生成" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "发送消息" })).toBeInTheDocument();
  });

  test("传入引用时显示引用条内容", () => {
    render(<InputArea {...defaultProps} quote="选中的引用文本" />);
    expect(screen.getByText("选中的引用文本")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "关闭引用" })).toBeInTheDocument();
  });

  test("点击关闭引用按钮时调用 onClearQuote", () => {
    const onClearQuote = vi.fn();
    render(<InputArea {...defaultProps} quote="选中的引用文本" onClearQuote={onClearQuote} />);
    fireEvent.click(screen.getByRole("button", { name: "关闭引用" }));
    expect(onClearQuote).toHaveBeenCalledTimes(1);
  });

  test("未传引用时不显示引用条", () => {
    render(<InputArea {...defaultProps} />);
    expect(screen.queryByRole("button", { name: "关闭引用" })).not.toBeInTheDocument();
  });
});
