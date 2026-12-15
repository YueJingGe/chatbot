import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { useOnlineStatus } from "./useOnlineStatus";

const originalOnLine = Object.getOwnPropertyDescriptor(window.navigator, "onLine");

/** jsdom 没有真实网络状态，用 getter 覆盖并抛事件模拟浏览器的 online/offline */
function setOnLine(value: boolean) {
  Object.defineProperty(window.navigator, "onLine", {
    configurable: true,
    get: () => value,
  });
  act(() => {
    window.dispatchEvent(new Event(value ? "online" : "offline"));
  });
}

describe("useOnlineStatus", () => {
  afterEach(() => {
    if (originalOnLine) {
      Object.defineProperty(window.navigator, "onLine", originalOnLine);
    }
  });

  it("初始值取自 navigator.onLine", () => {
    setOnLine(false);

    const { result } = renderHook(() => useOnlineStatus());

    expect(result.current).toBe(false);
  });

  it("offline / online 事件切换状态", () => {
    setOnLine(true);
    const { result } = renderHook(() => useOnlineStatus());
    expect(result.current).toBe(true);

    setOnLine(false);
    expect(result.current).toBe(false);

    setOnLine(true);
    expect(result.current).toBe(true);
  });

  it("卸载后移除监听，事件不再影响已渲染值", () => {
    setOnLine(true);
    const { result, unmount } = renderHook(() => useOnlineStatus());

    unmount();
    expect(() => setOnLine(false)).not.toThrow();
    expect(result.current).toBe(true);
  });
});
