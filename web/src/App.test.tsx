import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { message } from "antd";

import { App } from "./App";
import * as browser from "./utils/browser";
import type { PlatformHostHint } from "./utils/browser";

const originalScrollTo = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollTo");

beforeAll(() => {
  // jsdom 不实现元素滚动，页脚测试不依赖滚动动画。
  Object.defineProperty(HTMLElement.prototype, "scrollTo", {
    configurable: true,
    value: vi.fn(),
  });
});

afterAll(() => {
  if (originalScrollTo) {
    Object.defineProperty(HTMLElement.prototype, "scrollTo", originalScrollTo);
  } else {
    Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
  }
});

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
});

afterEach(() => {
  cleanup();
  // antd 的 message 挂在 body 上，不随 render 容器卸载，主动清掉避免串测试
  document.querySelectorAll(".ant-message").forEach((node) => node.remove());
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const footerCases: { host: PlatformHostHint; expected: string }[] = [
  {
    host: { os: "harmony", pageType: "pc", runtime: "native" },
    expected: "harmony · pc · native · 未知",
  },
  {
    host: { os: "harmony", pageType: "pc", runtime: "web" },
    expected: "harmony · pc · web · 未知",
  },
  {
    host: { os: "harmony", pageType: "h5", runtime: "web" },
    expected: "harmony · h5 · web · 未知",
  },
  {
    host: { os: "harmony", pageType: "h5", runtime: "native" },
    expected: "harmony · h5 · native · 未知",
  },
  { host: { os: "windows", pageType: "pc" }, expected: "windows · pc · 未知 · 未知" },
  { host: { os: "macos", pageType: "pc" }, expected: "macos · pc · 未知 · 未知" },
  { host: { os: "linux", pageType: "pc", runtime: "web" }, expected: "linux · pc · web · 未知" },
  { host: { os: "android", pageType: "h5" }, expected: "android · h5 · 未知 · 未知" },
  {
    host: { os: "android", pageType: "h5", runtime: "native" },
    expected: "android · h5 · native · 未知",
  },
  { host: { os: "ios", pageType: "h5", runtime: "web" }, expected: "ios · h5 · web · 未知" },
  { host: { os: "ios", pageType: "h5", runtime: "native" }, expected: "ios · h5 · native · 未知" },
  { host: { os: "harmony" }, expected: "harmony · 未知 · 未知 · 未知" },
  { host: { os: "android", runtime: "native" }, expected: "android · 未知 · native · 未知" },
  { host: { pageType: "pc", runtime: "native" }, expected: "未知 · pc · native · 未知" },
  { host: { pageType: "pc", runtime: "web" }, expected: "未知 · pc · web · 未知" },
  { host: { pageType: "h5" }, expected: "未知 · h5 · 未知 · 未知" },
  { host: { runtime: "native" }, expected: "未知 · 未知 · native · 未知" },
  { host: { runtime: "web" }, expected: "未知 · 未知 · web · 未知" },
  { host: {}, expected: "未知 · 未知 · 未知 · 未知" },
];

describe("App 平台标题", () => {
  it.each([
    ["PC", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"],
    ["H5", "Mozilla/5.0 (Linux; Android 14) Mobile"],
    ["未知平台", "unrecognized-agent"],
  ])("%s 下标题固定为 ai 对话", (_name, userAgent) => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent);

    render(<App />);

    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading.textContent).toBe("ai 对话");
    expect(heading).toBeVisible();
  });
});

describe("App 在线状态文案", () => {
  it.each([
    ["PC", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", "pc在线"],
    ["H5", "Mozilla/5.0 (Linux; Android 14) Mobile", "mobile在线"],
    ["未知平台", "unrecognized-agent", "在线"],
  ])("%s 显示对应在线文案", (_name, userAgent, expected) => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent);

    const { container } = render(<App />);

    const subtitle = container.querySelector("header p");
    expect(subtitle?.textContent).toBe(expected);
    expect(subtitle).toBeVisible();
  });
});

describe("App 平台页脚", () => {
  it.each(footerCases)("消费公共结果并显示 $expected", ({ host, expected }) => {
    const getPlatformInfo = vi
      .spyOn(browser, "getPlatformInfo")
      .mockReturnValue(browser.detectPlatform({ userAgent: "", host }));

    const { container } = render(<App />);
    const footers = container.querySelectorAll("footer");

    expect(footers).toHaveLength(2);
    // 外层 footer 是 App 的 Powered by 标语，内层是 PlatformFooter 自身的 footer。
    expect(footers[0]).toHaveTextContent("Powered by 阿里云百炼");
    expect(footers[1]?.textContent).toBe(expected);
    expect(footers[1]).toBeVisible();
    expect(getPlatformInfo).toHaveBeenCalledWith();
  });

  it("真实入口读取当前 UA，重新渲染后更新展示", () => {
    const userAgent = vi
      .spyOn(navigator, "userAgent", "get")
      .mockReturnValue("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/132.0.0.0");
    const { rerender } = render(<App />);
    expect(screen.getByText("windows · pc · 未知 · 未知")).toBeVisible();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("ai 对话");

    userAgent.mockReturnValue("Mozilla/5.0 (Linux; Android 14) Mobile");
    rerender(<App />);
    expect(screen.getByText("android · h5 · 未知 · 未知")).toBeVisible();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("ai 对话");
    expect(screen.queryByText("windows · pc · 未知 · 未知")).not.toBeInTheDocument();
  });
});

/** 在 body 上挂载一个可选区容器，模拟 AI 回答气泡区域 */
function mountSelectableHost(text: string): Node {
  const host = document.createElement("div");
  host.setAttribute("data-selectable", "assistant");
  const span = document.createElement("span");
  span.appendChild(document.createTextNode(text));
  host.appendChild(span);
  document.body.appendChild(host);
  return span.firstChild as Node;
}

function mockSelection(text: string, anchorNode: Node | null) {
  vi.spyOn(window, "getSelection").mockReturnValue({
    isCollapsed: false,
    rangeCount: 1,
    anchorNode,
    toString: () => text,
    getRangeAt: () => ({
      getBoundingClientRect: () => ({
        x: 10,
        y: 20,
        width: 100,
        height: 20,
        top: 20,
        right: 110,
        bottom: 40,
        left: 10,
      }),
    }),
  } as unknown as Selection);
}

function createSSEResponse(chunks: string[]) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ chunk })}\n\n`));
      }
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
  return new Response(stream, { status: 200 });
}

function createSplitSSEResponse(payload: string, splitAt: number) {
  const bytes = new TextEncoder().encode(payload);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes.slice(0, splitAt));
      controller.enqueue(bytes.slice(splitAt));
      controller.close();
    },
  });
  return new Response(stream, { status: 200 });
}

/** 按 pull 逐帧下发的流：可观测 cancel 是否被调用，并用尾部注释帧模拟服务端未关闭 */
function createTrackedSSEResponse(chunks: string[], tailPings = 0) {
  const encoder = new TextEncoder();
  const cancel = vi.fn();
  let pulls = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (pulls < chunks.length) {
        controller.enqueue(encoder.encode(chunks[pulls]));
      } else if (pulls < chunks.length + tailPings) {
        controller.enqueue(encoder.encode(": ping\n\n"));
      } else {
        controller.close();
      }
      pulls += 1;
    },
    cancel,
  });
  return { response: new Response(stream, { status: 200 }), cancel };
}

function sendQuestion(text = "帮我解释") {
  fireEvent.change(screen.getByRole("textbox", { name: "聊天输入框" }), {
    target: { value: text },
  });
  fireEvent.click(screen.getByRole("button", { name: "发送消息" }));
}

describe("App SSE 分块", () => {
  it.each([5, 16, 17, 18, 22])("在第 %i 字节拆帧后仍完整显示中文回复", async (splitAt) => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          createSplitSSEResponse('data: {"chunk":"你好"}\n\ndata: [DONE]\n\n', splitAt)
        )
    );
    render(<App />);
    sendQuestion();

    await waitFor(() => expect(screen.getByText("你好")).toBeInTheDocument());
  });

  it("错误帧跨块时显示服务端错误并保留引用", async () => {
    localStorage.setItem("chatbot_quote", "待重试的引用");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(createSplitSSEResponse('data: {"error":"模型调用失败"}\n\n', 14))
    );
    render(<App />);
    sendQuestion();

    await waitFor(() => expect(screen.getByText(/服务端出错/)).toBeInTheDocument());
    expect(localStorage.getItem("chatbot_quote")).toBe("待重试的引用");
  });
});

describe("App 流提前退出", () => {
  it("收到 [DONE] 后不再处理同一流中的后续帧", async () => {
    const { response } = createTrackedSSEResponse([
      'data: {"chunk":"前半"}\n\n',
      "data: [DONE]\n\n",
      'data: {"chunk":"后续帧"}\n\n',
    ]);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
    render(<App />);
    sendQuestion();

    await waitFor(() => expect(screen.getByText("前半")).toBeInTheDocument());
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(screen.queryByText(/后续帧/)).not.toBeInTheDocument();
  });

  it("收到 [DONE] 后主动取消 reader 释放连接", async () => {
    const { response, cancel } = createTrackedSSEResponse(["data: [DONE]\n\n"], 2);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
    render(<App />);
    sendQuestion();

    await waitFor(() => expect(cancel).toHaveBeenCalled());
  });

  it("重连被 410 拒绝时保留引用并提示已过期", async () => {
    localStorage.setItem("chatbot_quote", "待重试的引用");
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(createTrackedSSEResponse(['data: {"chunk":"半截"}\n\n']).response)
      .mockResolvedValueOnce(new Response("{}", { status: 410 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);
    sendQuestion();

    await waitFor(() => expect(screen.getByText(/已过期/)).toBeInTheDocument(), {
      timeout: 3000,
    });
    expect(screen.getByText(/半截/)).toBeInTheDocument();
    expect(localStorage.getItem("chatbot_quote")).toBe("待重试的引用");
  });
});

describe("App 断线续传与停止生成", () => {
  it("断流后带 Last-Event-ID 自动续传并补全内容", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        createTrackedSSEResponse(['id: 1\ndata: {"chunk":"前半"}\n\n']).response
      )
      .mockResolvedValueOnce(
        createTrackedSSEResponse(['id: 2\ndata: {"chunk":"后半"}\n\n', "id: 3\ndata: [DONE]\n\n"])
          .response
      );
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);
    sendQuestion();

    await waitFor(() => expect(screen.getByText("前半后半")).toBeInTheDocument(), {
      timeout: 3000,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [firstUrl, firstInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    const [, secondInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(firstUrl).toBe("/api/chat");
    expect(JSON.parse(String(firstInit.body)).streamId).toBeTruthy();
    expect(new Headers(secondInit.headers).get("Last-Event-ID")).toBe("1");
  });

  it("点停止后中断流、通知服务端并回到可发送状态", async () => {
    const encoder = new TextEncoder();
    const pending = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('id: 1\ndata: {"chunk":"半截"}\n\n'));
      },
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(pending, { status: 200 }))
      .mockResolvedValueOnce(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);
    sendQuestion();

    await waitFor(() => expect(screen.getByText("半截")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "停止生成" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const [stopUrl, stopInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(stopUrl).toBe("/api/chat/stop");
    expect(JSON.parse(String(stopInit.body)).streamId).toBeTruthy();

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "发送消息" })).toBeInTheDocument()
    );
    // 已生成的内容保留，不弹全局错误
    expect(screen.getByText("半截")).toBeInTheDocument();
    expect(screen.queryByText(/抱歉，出错了/)).toBeNull();
    // 停止属于终态：末尾给出固定说明，不再拼进正文
    expect(screen.getByText("这条消息已停止")).toBeInTheDocument();
    expect(screen.queryByText("已停止生成")).toBeNull();
  });
});

describe("App 重新生成", () => {
  it("工具栏重新生成会用新 streamId 重跑最后一条回答", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        createTrackedSSEResponse(['id: 1\ndata: {"chunk":"第一版"}\n\n', "id: 2\ndata: [DONE]\n\n"])
          .response
      )
      .mockResolvedValueOnce(
        createTrackedSSEResponse(['id: 1\ndata: {"chunk":"第二版"}\n\n', "id: 2\ndata: [DONE]\n\n"])
          .response
      );
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);
    sendQuestion();

    await waitFor(() => expect(screen.getByText("第一版")).toBeInTheDocument());

    await fireEvent.click(screen.getByRole("button", { name: "重新生成" }));

    await waitFor(() => expect(screen.getByText("第二版")).toBeInTheDocument());
    expect(screen.queryByText("第一版")).toBeNull();

    const [firstUrl, firstInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    const [secondUrl, secondInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(firstUrl).toBe("/api/chat");
    expect(secondUrl).toBe("/api/chat");
    const firstBody = JSON.parse(String(firstInit.body));
    const secondBody = JSON.parse(String(secondInit.body));
    // 重新生成必须换 streamId，否则服务端会以为是续传
    expect(secondBody.streamId).not.toBe(firstBody.streamId);
    // 上下文仍是原问题，且不包含被替换掉的旧回答
    expect(secondBody.messages.map((item: { content: string }) => item.content)).toContain(
      "帮我解释"
    );
    expect(secondBody.messages.map((item: { content: string }) => item.content)).not.toContain(
      "第一版"
    );
  });
  it("重新生成只带待回答问题自身的引用，不继承更早轮次的引用", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(createSSEResponse(["第一答"]))
      .mockResolvedValueOnce(createSSEResponse(["第二答"]))
      .mockResolvedValueOnce(createSSEResponse(["第二答重生成"]));
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);

    // 第一轮：带引用提问
    const anchor = mountSelectableHost("被引用的原文");
    mockSelection("被引用的原文", anchor);
    fireEvent.mouseUp(document);
    fireEvent.click(screen.getByRole("button", { name: "引用" }));
    sendQuestion("第一问");
    await waitFor(() => expect(screen.getByText("第一答")).toBeInTheDocument());

    // 第二轮：不带引用
    sendQuestion("第二问");
    await waitFor(() => expect(screen.getByText("第二答")).toBeInTheDocument());

    await fireEvent.click(screen.getByRole("button", { name: "重新生成" }));
    await waitFor(() => expect(screen.getByText("第二答重生成")).toBeInTheDocument());

    const [, init] = fetchMock.mock.calls[2] as [string, RequestInit];
    const messages = JSON.parse(String(init.body)).messages as { mimeType?: string }[];
    // 第二问本身没有引用，就不能把第一轮的旧引用带进请求体
    expect(messages.filter((msg) => msg.mimeType === "ref_text/plain")).toEqual([]);
  });
});

describe("App 断网提示与点击续传", () => {
  const originalOnLine = Object.getOwnPropertyDescriptor(window.navigator, "onLine");

  function setNetworkOnline(value: boolean) {
    Object.defineProperty(window.navigator, "onLine", {
      configurable: true,
      get: () => value,
    });
    act(() => {
      window.dispatchEvent(new Event(value ? "online" : "offline"));
    });
  }

  afterEach(() => {
    if (originalOnLine) {
      Object.defineProperty(window.navigator, "onLine", originalOnLine);
    }
  });

  it("断网后立刻中断本轮并给出可刷新提示，不调用停止接口", async () => {
    const { response } = createTrackedSSEResponse(['id: 1\ndata: {"chunk":"半截"}\n\n'], 30);
    const fetchMock = vi.fn().mockResolvedValue(response);
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);
    sendQuestion();

    await waitFor(() => expect(screen.getByText("半截")).toBeInTheDocument());

    setNetworkOnline(false);

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /网络已断开/ })).toBeInTheDocument()
    );
    // 离线只中断本地读流；调 stop 会立刻拆掉服务端的 60s 宽限期，续传就没了
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("恢复网络后点击提示，用原 streamId 与 Last-Event-ID 继续", async () => {
    const first = createTrackedSSEResponse(['id: 1\ndata: {"chunk":"半截"}\n\n'], 30);
    const second = createTrackedSSEResponse([
      'id: 2\ndata: {"chunk":"补全"}\n\n',
      "id: 3\ndata: [DONE]\n\n",
    ]);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(first.response)
      .mockResolvedValueOnce(second.response);
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);
    sendQuestion();

    await waitFor(() => expect(screen.getByText("半截")).toBeInTheDocument());
    setNetworkOnline(false);
    const notice = await screen.findByRole("button", { name: /网络已断开/ });

    setNetworkOnline(true);
    fireEvent.click(notice);

    await waitFor(() => expect(screen.getByText("半截补全")).toBeInTheDocument());

    const [, firstInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    const [secondUrl, secondInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(secondUrl).toBe("/api/chat");
    expect(JSON.parse(String(secondInit.body)).streamId).toBe(
      JSON.parse(String(firstInit.body)).streamId
    );
    expect(new Headers(secondInit.headers).get("Last-Event-ID")).toBe("1");
  });

  it("续传过期后改为重新生成：新 streamId 且替换旧内容", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(createTrackedSSEResponse(['data: {"chunk":"半截"}\n\n']).response)
      .mockResolvedValueOnce(new Response("{}", { status: 410 }))
      .mockResolvedValueOnce(
        createTrackedSSEResponse(['data: {"chunk":"重新生成的内容"}\n\n', "data: [DONE]\n\n"])
          .response
      );
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);
    sendQuestion();

    const regenerate = await screen.findByRole("button", { name: /已过期/ }, { timeout: 3000 });
    fireEvent.click(regenerate);

    await waitFor(() => expect(screen.getByText("重新生成的内容")).toBeInTheDocument());
    expect(screen.queryByText("半截")).toBeNull();

    const [, firstInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    const [, regenerateInit] = fetchMock.mock.calls[2] as [string, RequestInit];
    expect(JSON.parse(String(regenerateInit.body)).streamId).not.toBe(
      JSON.parse(String(firstInit.body)).streamId
    );
  });

  it("探测确认服务端超时中止时，显示生成超时文案而不是网络异常", async () => {
    // 探测接口返回已中止：重试耗尽后不能还让用户反复「点刷新」
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      if (String(input).startsWith("/api/chat/stream/")) {
        return Promise.resolve(
          new Response(JSON.stringify({ status: "aborted", lastSeq: 1, stopReason: "timeout" }), {
            status: 200,
          })
        );
      }
      return Promise.resolve(
        createTrackedSSEResponse(['id: 1\ndata: {"chunk":"半截"}\n\n']).response
      );
    });
    vi.stubGlobal("fetch", fetchMock as unknown as typeof fetch);
    render(<App />);
    sendQuestion();

    await waitFor(() => expect(screen.getByText("半截")).toBeInTheDocument());
    // 重试退避总时长约 3.5s，给足探测与渲染时间
    await screen.findByText(/生成超时，已中止/, {}, { timeout: 8000 });
    expect(screen.queryByRole("button", { name: /请求异常/ })).toBeNull();
  }, 12000);
});

/** 手动下发帧的流：不关闭，用于模拟「该会话还在生成中」 */
function createManualSSEResponse() {
  const encoder = new TextEncoder();
  let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controllerRef = controller;
    },
  });
  return {
    response: new Response(stream, { status: 200 }),
    push: (chunk: string) => controllerRef?.enqueue(encoder.encode(chunk)),
  };
}

/** 侧栏新建按钮带图标，accessible name 含图标标签，用文本定位更稳 */
function newConversation() {
  fireEvent.click(screen.getByText("新建对话").closest("button") as HTMLElement);
}

describe("App 多会话并发", () => {
  it("允许 3 个会话同时生成，第 4 个被拒绝并保留输入", async () => {
    // antd message 异步渲染到 body，直接用 spy 断言调用，避免等动画
    const warningSpy = vi.spyOn(message, "warning").mockImplementation((() => undefined) as never);
    const fetchMock = vi
      .fn()
      .mockImplementation(() => Promise.resolve(createManualSSEResponse().response));
    vi.stubGlobal("fetch", fetchMock);
    const { container } = render(<App />);

    sendQuestion("问题一");
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    for (const text of ["问题二", "问题三"]) {
      newConversation();
      sendQuestion(text);
      await waitFor(() =>
        expect(fetchMock).toHaveBeenCalledTimes(["问题二"].includes(text) ? 2 : 3)
      );
    }

    // 第 4 个会话：新建成功，但发送被并发上限拒绝
    newConversation();
    sendQuestion("问题四");

    await waitFor(() =>
      expect(warningSpy).toHaveBeenCalledWith(
        "当前已达到最大并发会话，请关闭或等待其他回答完毕后再开启新会话"
      )
    );
    expect(fetchMock).toHaveBeenCalledTimes(3);
    // 拒绝时不吞输入，用户关掉某个会话后可直接重发
    expect(screen.getByRole("textbox", { name: "聊天输入框" })).toHaveValue("问题四");
    // 也没有凭空插入新的问答消息
    expect(container.querySelectorAll("[data-message-id]").length).toBe(1);
  });

  it("切换会话后后台流只写回自己的会话，不串写当前会话", async () => {
    const first = createManualSSEResponse();
    const second = createManualSSEResponse();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(first.response)
      .mockResolvedValueOnce(second.response);
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);

    sendQuestion("问题甲");
    first.push('data: {"chunk":"甲一"}\n\n');
    await waitFor(() => expect(screen.getByText("甲一")).toBeInTheDocument());

    // 甲仍在生成时就切到新会话并提问
    newConversation();
    sendQuestion("问题乙");
    second.push('data: {"chunk":"乙一"}\n\n');
    await waitFor(() => expect(screen.getByText("乙一")).toBeInTheDocument());
    expect(screen.queryByText("甲一")).toBeNull();

    // 甲的流继续产出：不能出现在乙的会话里
    first.push('data: {"chunk":"甲二"}\n\n');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByText(/甲二/)).toBeNull();
    expect(screen.getByText("乙一")).toBeInTheDocument();

    // 切回甲：内容完整落在甲自己身上
    fireEvent.click(screen.getByRole("button", { name: "问题甲" }));
    await waitFor(() => expect(screen.getByText("甲一甲二")).toBeInTheDocument());
    expect(screen.queryByText("乙一")).toBeNull();
  });
});

describe("App 工具调用卡片", () => {
  const originalOnLine = Object.getOwnPropertyDescriptor(window.navigator, "onLine");

  function setNetworkOnline(value: boolean) {
    Object.defineProperty(window.navigator, "onLine", {
      configurable: true,
      get: () => value,
    });
    act(() => {
      window.dispatchEvent(new Event(value ? "online" : "offline"));
    });
  }

  afterEach(() => {
    if (originalOnLine) {
      Object.defineProperty(window.navigator, "onLine", originalOnLine);
    }
  });

  it("tool_call 与 tool_result 帧聚合为一张已完成的卡片", async () => {
    const { response } = createTrackedSSEResponse([
      'data: {"status":"tool_call","tool":"get_weather","toolCallId":"call_0","args":{"location":"杭州"},"message":"🌤️ 正在查询杭州的天气..."}\n\n',
      'data: {"status":"tool_result","tool":"get_weather","toolCallId":"call_0","ok":true,"result":"杭州晴 28℃"}\n\n',
      'data: {"chunk":"杭州今天晴"}\n\n',
      "data: [DONE]\n\n",
    ]);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
    render(<App />);
    sendQuestion();

    await waitFor(() => expect(screen.getByText("杭州今天晴")).toBeInTheDocument());
    expect(screen.getByText("get_weather")).toBeInTheDocument();
    expect(screen.getByText("已完成")).toBeInTheDocument();
  });

  it("tool_result 帧的 message 覆盖卡片摘要为完成态文案", async () => {
    const { response } = createTrackedSSEResponse([
      'data: {"status":"tool_call","tool":"get_weather","toolCallId":"call_0","args":{"location":"杭州"},"message":"🌤️ 正在查询杭州的天气..."}\n\n',
      'data: {"status":"tool_result","tool":"get_weather","toolCallId":"call_0","ok":true,"result":"杭州晴 28℃","message":"🌤️ 已查询杭州的天气"}\n\n',
      'data: {"chunk":"杭州今天晴"}\n\n',
      "data: [DONE]\n\n",
    ]);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
    render(<App />);
    sendQuestion();

    await waitFor(() => expect(screen.getByText("杭州今天晴")).toBeInTheDocument());
    expect(screen.getByText("🌤️ 已查询杭州的天气")).toBeInTheDocument();
    // 进行时文案必须被替换，不能与「已完成」徽标并列
    expect(screen.queryByText("🌤️ 正在查询杭州的天气...")).toBeNull();
  });

  it("tool_result 失败帧只落到卡片，不中断流、不弹全局错误", async () => {
    const { response } = createTrackedSSEResponse([
      'data: {"status":"tool_call","tool":"get_weather","toolCallId":"call_0","args":{"location":"杭州"},"message":"🌤️ 正在查询杭州的天气..."}\n\n',
      'data: {"status":"tool_result","tool":"get_weather","toolCallId":"call_0","ok":false,"error":"工具执行失败: 天气接口 500"}\n\n',
      'data: {"chunk":"天气服务暂时不可用"}\n\n',
      "data: [DONE]\n\n",
    ]);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
    render(<App />);
    sendQuestion();

    await waitFor(() => expect(screen.getByText("天气服务暂时不可用")).toBeInTheDocument());
    expect(screen.queryByText(/抱歉，服务端出错/)).toBeNull();
    expect(screen.getByText("失败")).toBeInTheDocument();

    const cardButton = screen.getByText("get_weather").closest("button");
    expect(cardButton).not.toBeNull();
    fireEvent.click(cardButton as HTMLButtonElement);
    expect(screen.getByText("工具执行失败: 天气接口 500")).toBeInTheDocument();
  });

  it("只有 tool_call 就断流时卡片落到调用结果未知，不卡在执行中", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        createTrackedSSEResponse([
          'data: {"status":"tool_call","tool":"get_weather","toolCallId":"call_0","args":{"location":"杭州"}}\n\n',
        ]).response
      )
      // 断流后重连发现续传目标已过期，不再重试
      .mockResolvedValueOnce(new Response("{}", { status: 410 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);
    sendQuestion();

    await waitFor(() => expect(screen.getByText("调用结果未知")).toBeInTheDocument());
    expect(screen.queryByText("执行中")).toBeNull();
  });

  it("续传时继承已有工具卡片，结果帧能归位到原卡片", async () => {
    const first = createTrackedSSEResponse(
      [
        'data: {"status":"tool_call","tool":"get_weather","toolCallId":"call_0","args":{"location":"杭州"}}\n\n',
      ],
      30
    );
    const second = createTrackedSSEResponse([
      'data: {"status":"tool_result","tool":"get_weather","toolCallId":"call_0","ok":true,"result":"杭州晴 28℃"}\n\n',
      'data: {"chunk":"杭州今天晴"}\n\n',
      "data: [DONE]\n\n",
    ]);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(first.response)
      .mockResolvedValueOnce(second.response);
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);
    sendQuestion();

    // 工具调用进行中时断网，卡片保留在气泡里
    await waitFor(() => expect(screen.getByText("执行中")).toBeInTheDocument());
    setNetworkOnline(false);
    const notice = await screen.findByRole("button", { name: /网络已断开/ });

    setNetworkOnline(true);
    fireEvent.click(notice);

    await waitFor(() => expect(screen.getByText("杭州今天晴")).toBeInTheDocument());
    expect(screen.getByText("已完成")).toBeInTheDocument();
    // 续传后结果帧必须归位到断线前的那张卡片，入参不能丢
    const cardButton = screen.getByText("get_weather").closest("button");
    fireEvent.click(cardButton as HTMLButtonElement);
    expect(screen.queryByText("入参无法解析")).toBeNull();
    expect(screen.getByText(/"location": "杭州"/)).toBeInTheDocument();
  });

  it("重新生成会清空上一轮的工具卡片", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        createTrackedSSEResponse([
          'data: {"status":"tool_call","tool":"get_weather","toolCallId":"call_0","args":{"location":"杭州"}}\n\n',
          'data: {"status":"tool_result","tool":"get_weather","toolCallId":"call_0","ok":true,"result":"杭州晴 28℃"}\n\n',
          'data: {"chunk":"杭州今天晴"}\n\n',
          "data: [DONE]\n\n",
        ]).response
      )
      .mockResolvedValueOnce(
        createTrackedSSEResponse(['data: {"chunk":"重跑的回答"}\n\n', "data: [DONE]\n\n"]).response
      );
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);
    sendQuestion();

    await waitFor(() => expect(screen.getByText("已完成")).toBeInTheDocument());

    await fireEvent.click(screen.getByRole("button", { name: "重新生成" }));
    await waitFor(() => expect(screen.getByText("重跑的回答")).toBeInTheDocument());
    // 上一轮的工具调用属于旧回答，不能残留到新回答上
    expect(screen.queryByText("get_weather")).toBeNull();
  });
});

describe("App 请求期间更新引用", () => {
  it.each(["新的引用", "旧的引用"])("成功返回后保留后来选择的 %s", async (newQuote) => {
    localStorage.setItem("chatbot_quote", "旧的引用");
    let resolveResponse: (response: Response) => void = () => {};
    const pendingResponse = new Promise<Response>((resolve) => {
      resolveResponse = resolve;
    });
    const fetchMock = vi.fn().mockReturnValue(pendingResponse);
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);
    sendQuestion();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    const anchor = mountSelectableHost(newQuote);
    mockSelection(newQuote, anchor);
    fireEvent.mouseUp(document);
    fireEvent.click(screen.getByRole("button", { name: "引用" }));
    resolveResponse(createSSEResponse(["完成"]));

    await waitFor(() => expect(screen.getByText("完成")).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "关闭引用" }).parentElement).toHaveTextContent(
      newQuote
    );
    expect(localStorage.getItem("chatbot_quote")).toBe(newQuote);
  });
});

describe("App 选区引用与复制", () => {
  it("选中回答文本后点击引用，输入框上方显示引用条", () => {
    render(<App />);
    const anchor = mountSelectableHost("第一段回答");
    mockSelection("第一段回答", anchor);

    fireEvent.mouseUp(document);
    fireEvent.click(screen.getByRole("button", { name: "引用" }));

    // 通过关闭按钮定位引用条，避免与选区模拟容器同文本冲突
    const quoteBar = screen.getByRole("button", { name: "关闭引用" }).parentElement;
    expect(quoteBar).toHaveTextContent("第一段回答");
  });

  it("多次引用时以最后一次为准", () => {
    render(<App />);

    const anchor1 = mountSelectableHost("第一段回答");
    mockSelection("第一段回答", anchor1);
    fireEvent.mouseUp(document);
    fireEvent.click(screen.getByRole("button", { name: "引用" }));

    const anchor2 = mountSelectableHost("第二段回答");
    mockSelection("第二段回答", anchor2);
    fireEvent.mouseUp(document);
    fireEvent.click(screen.getByRole("button", { name: "引用" }));

    const quoteBar = screen.getByRole("button", { name: "关闭引用" }).parentElement;
    expect(quoteBar).toHaveTextContent("第二段回答");
    expect(quoteBar).not.toHaveTextContent("第一段回答");
  });

  it("发送时引用作为独立消息项随请求发送并在发送后清空", async () => {
    const fetchMock = vi.fn().mockResolvedValue(createSSEResponse(["好的"]));
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);

    const anchor = mountSelectableHost("被引用的原文");
    mockSelection("被引用的原文", anchor);
    fireEvent.mouseUp(document);
    fireEvent.click(screen.getByRole("button", { name: "引用" }));

    fireEvent.change(screen.getByRole("textbox", { name: "聊天输入框" }), {
      target: { value: "帮我解释" },
    });
    fireEvent.click(screen.getByRole("button", { name: "发送消息" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const requestBody = JSON.parse(String(init.body));
    // 引用以独立项随请求发送（初始会话的欢迎消息会作为历史透传，此处只断言引用项与问题项）
    const messages = requestBody.messages as {
      role: string;
      content: string;
      mimeType?: string;
    }[];
    const refItems = messages.filter((msg) => msg.mimeType === "ref_text/plain");
    expect(refItems).toEqual([
      { role: "user", content: "被引用的原文", mimeType: "ref_text/plain" },
    ]);
    expect(messages[messages.length - 1]).toEqual({ role: "user", content: "帮我解释" });

    // 发送后引用条消失（气泡内引用行仍展示同文本，用关闭按钮区分）
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "关闭引用" })).not.toBeInTheDocument()
    );
  });

  it("请求被拒绝时保留引用便于重试", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 400 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);

    const anchor = mountSelectableHost("被引用的原文");
    mockSelection("被引用的原文", anchor);
    fireEvent.mouseUp(document);
    fireEvent.click(screen.getByRole("button", { name: "引用" }));

    fireEvent.change(screen.getByRole("textbox", { name: "聊天输入框" }), {
      target: { value: "帮我解释" },
    });
    fireEvent.click(screen.getByRole("button", { name: "发送消息" }));

    await waitFor(() => expect(screen.getByText(/请求异常/)).toBeInTheDocument());
    // 发送失败引用条保留（气泡提示与选区容器均含同文本，用关闭按钮区分）
    const quoteBar = screen.getByRole("button", { name: "关闭引用" }).parentElement;
    expect(quoteBar).toHaveTextContent("被引用的原文");
  });

  it("服务端返回错误事件时保留引用", async () => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify({ error: "模型调用失败" })}\n\n`)
        );
        controller.close();
      },
    });
    const fetchMock = vi.fn().mockResolvedValue(new Response(stream, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);

    const anchor = mountSelectableHost("被引用的原文");
    mockSelection("被引用的原文", anchor);
    fireEvent.mouseUp(document);
    fireEvent.click(screen.getByRole("button", { name: "引用" }));

    fireEvent.change(screen.getByRole("textbox", { name: "聊天输入框" }), {
      target: { value: "帮我解释" },
    });
    fireEvent.click(screen.getByRole("button", { name: "发送消息" }));

    await waitFor(() => expect(screen.getByText(/服务端出错/)).toBeInTheDocument());
    const quoteBar = screen.getByRole("button", { name: "关闭引用" }).parentElement;
    expect(quoteBar).toHaveTextContent("被引用的原文");
  });

  it("服务端中止帧到来时保留已生成内容", async () => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({ chunk: "已经生成的内容" })}\n\n` +
              `data: ${JSON.stringify({ error: "生成超时，已中止" })}\n\n`
          )
        );
        controller.close();
      },
    });
    const fetchMock = vi.fn().mockResolvedValue(new Response(stream, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);

    fireEvent.change(screen.getByRole("textbox", { name: "聊天输入框" }), {
      target: { value: "写两千字" },
    });
    fireEvent.click(screen.getByRole("button", { name: "发送消息" }));

    // 中止帧是终态：立即收尾，不再重连
    await waitFor(() => expect(screen.getByText(/生成超时，已中止/)).toBeInTheDocument());
    expect(screen.getByText(/已经生成的内容/)).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
