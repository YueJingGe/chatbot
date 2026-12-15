import { describe, expect, it } from "vitest";

import { isStreamActive, nextStreamStatus } from "./streamState";

describe("nextStreamStatus", () => {
  it("正常路径：idle → connecting → receiving → done", () => {
    const connecting = nextStreamStatus("idle", "start");
    expect(connecting).toBe("connecting");

    const receiving = nextStreamStatus(connecting!, "firstData");
    expect(receiving).toBe("receiving");

    expect(nextStreamStatus(receiving!, "finish")).toBe("done");
  });

  it("断线重连：receiving → reconnecting → receiving", () => {
    const reconnecting = nextStreamStatus("receiving", "reconnect");
    expect(reconnecting).toBe("reconnecting");
    expect(nextStreamStatus(reconnecting!, "firstData")).toBe("receiving");
  });

  it("首包前断流：connecting → reconnecting", () => {
    expect(nextStreamStatus("connecting", "reconnect")).toBe("reconnecting");
  });

  it("中断可以从任意进行中状态发生", () => {
    expect(nextStreamStatus("connecting", "interrupt")).toBe("interrupted");
    expect(nextStreamStatus("receiving", "interrupt")).toBe("interrupted");
    expect(nextStreamStatus("reconnecting", "interrupt")).toBe("interrupted");
  });

  it("点击续传从 idle 重建槽位并进入 connecting", () => {
    expect(nextStreamStatus("idle", "resume")).toBe("connecting");
  });

  it("非法转换返回 null，而不是悄悄保持原状态", () => {
    expect(nextStreamStatus("idle", "finish")).toBeNull();
    expect(nextStreamStatus("idle", "firstData")).toBeNull();
    expect(nextStreamStatus("done", "start")).toBeNull();
    expect(nextStreamStatus("receiving", "start")).toBeNull();
    expect(nextStreamStatus("interrupted", "firstData")).toBeNull();
  });

  it("终态没有出边：重试或续传都必须重新建槽", () => {
    expect(nextStreamStatus("done", "firstData")).toBeNull();
    expect(nextStreamStatus("done", "reconnect")).toBeNull();
    expect(nextStreamStatus("done", "finish")).toBeNull();
    expect(nextStreamStatus("interrupted", "resume")).toBeNull();
    expect(nextStreamStatus("interrupted", "interrupt")).toBeNull();
  });
});

describe("isStreamActive", () => {
  it("只有进行中的三个状态算活跃", () => {
    expect(isStreamActive("connecting")).toBe(true);
    expect(isStreamActive("receiving")).toBe(true);
    expect(isStreamActive("reconnecting")).toBe(true);
    expect(isStreamActive("idle")).toBe(false);
    expect(isStreamActive("done")).toBe(false);
    expect(isStreamActive("interrupted")).toBe(false);
  });
});
