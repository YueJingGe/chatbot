const test = require("node:test");
const assert = require("node:assert/strict");

const { createRunRegistry, GRACE_MS, RETENTION_MS, MAX_FRAMES } = require("./stream-registry");

/** 可注入时钟，避免测试真等待 */
function createClock(start = 0) {
  let current = start;
  return {
    now: () => current,
    advance: (ms) => {
      current += ms;
    },
  };
}

/** 只实现注册表需要的 res 子集 */
function createRes() {
  return {
    frames: [],
    ended: false,
    write(frame) {
      this.frames.push(frame);
    },
    end() {
      this.ended = true;
    },
  };
}

function createRun(registry, streamId, controller = new AbortController()) {
  const run = registry.create(streamId, { controller });
  assert.ok(run, `创建 run 失败: ${streamId}`);
  return { run, controller };
}

test("常量符合契约默认值", () => {
  assert.equal(MAX_FRAMES, 2000);
  assert.equal(GRACE_MS, 60_000);
  assert.equal(RETENTION_MS, 15_000);
});

test("push 递增 seq，framesSince 只重放指定序号之后的帧", () => {
  const registry = createRunRegistry({ autoSweep: false });
  const { run } = createRun(registry, "s1");

  assert.equal(registry.push(run, "a"), 1);
  assert.equal(registry.push(run, "b"), 2);

  assert.deepEqual(registry.framesSince(run, 0), {
    frames: ["id: 1\ndata: a\n\n", "id: 2\ndata: b\n\n"],
    complete: true,
  });
  assert.deepEqual(registry.framesSince(run, 1), {
    frames: ["id: 2\ndata: b\n\n"],
    complete: true,
  });
  assert.deepEqual(registry.framesSince(run, 2), { frames: [], complete: true });
});

test("attach 在同一同步块内重放并注册，重放期间的 push 不会丢帧", () => {
  const registry = createRunRegistry({ autoSweep: false });
  const { run } = createRun(registry, "s1");
  registry.push(run, "old");

  const res = createRes();
  const originalWrite = res.write;
  // 探针：重放首帧时触发生成侧 push，模拟 attach 重放中途有新帧到达
  res.write = (frame) => {
    originalWrite.call(res, frame);
    if (frame === "id: 1\ndata: old\n\n") registry.push(run, "during-replay");
  };

  const result = registry.attach(run, res, { lastEventId: 0 });

  assert.deepEqual(result, { replayed: 1, complete: true });
  assert.deepEqual(res.frames, ["id: 1\ndata: old\n\n", "id: 2\ndata: during-replay\n\n"]);
});

test("同 streamId 二次 attach 时旧订阅者被 end 且不再收帧", () => {
  const registry = createRunRegistry({ autoSweep: false });
  const { run } = createRun(registry, "s1");
  const first = createRes();
  const second = createRes();

  registry.attach(run, first);
  registry.attach(run, second);

  assert.equal(first.ended, true);

  registry.push(run, "x");
  assert.deepEqual(first.frames, []);
  assert.deepEqual(second.frames, ["id: 1\ndata: x\n\n"]);
});

test("无订阅者超过宽限期后中止上游，未超时不动", () => {
  const clock = createClock(0);
  const registry = createRunRegistry({ autoSweep: false, now: clock.now });
  const { run, controller } = createRun(registry, "s1");

  clock.advance(GRACE_MS - 1);
  assert.equal(registry.sweep(), 0);
  assert.equal(controller.signal.aborted, false);

  clock.advance(2);
  registry.sweep();
  assert.equal(controller.signal.aborted, true);
  assert.equal(run.status, "aborted");
  // 中止来源决定服务端是否要告知前端原因
  assert.equal(run.stopReason, "grace");
});

test("有订阅者时不因宽限期中止上游", () => {
  const clock = createClock(0);
  const registry = createRunRegistry({ autoSweep: false, now: clock.now });
  const { run, controller } = createRun(registry, "s1");
  registry.attach(run, createRes());

  clock.advance(GRACE_MS * 2);
  registry.sweep();

  assert.equal(controller.signal.aborted, false);
  assert.equal(registry.get("s1"), run);
});

test("finish 后超过保留期由巡检回收", () => {
  const clock = createClock(0);
  const registry = createRunRegistry({ autoSweep: false, now: clock.now });
  const { run } = createRun(registry, "s1");
  // 走真实路径：create 后必定 attach，在线完成时 detachedAt 为 null
  registry.attach(run, createRes());
  registry.finish(run);

  clock.advance(RETENTION_MS - 1);
  assert.equal(registry.sweep(), 0);
  assert.equal(registry.get("s1"), run);

  clock.advance(2);
  assert.equal(registry.sweep(), 1);
  assert.equal(registry.get("s1"), undefined);
});

test("断线后完成的 run 在宽限期内不回收，宽限满后才回收", () => {
  const clock = createClock(0);
  const registry = createRunRegistry({ autoSweep: false, now: clock.now });
  const { run } = createRun(registry, "s1");
  const res = createRes();
  registry.attach(run, res);
  registry.detach(run, res);

  clock.advance(5_000);
  registry.finish(run);

  // 已超保留期，但仍在 60s 宽限内：此时续传仍应能重放完整内容
  clock.advance(RETENTION_MS + 1);
  assert.equal(registry.sweep(), 0, "宽限内回收会让续传拿到 404");
  assert.equal(registry.get("s1"), run);

  clock.advance(GRACE_MS);
  assert.equal(registry.sweep(), 1);
  assert.equal(registry.get("s1"), undefined);
});

test("finish 结束时关闭订阅连接，结束后不再投递帧", () => {
  const registry = createRunRegistry({ autoSweep: false });
  const { run } = createRun(registry, "s1");
  const res = createRes();
  registry.attach(run, res);

  registry.finish(run);

  assert.equal(res.ended, true, "流结束后连接必须关闭，否则会被巡检补发强制终止错误帧");
  registry.push(run, "late");
  assert.deepEqual(res.frames, []);
});

test("生成侧 push 不会重置断线宽限期", () => {
  const clock = createClock(0);
  const registry = createRunRegistry({ autoSweep: false, now: clock.now });
  const { run, controller } = createRun(registry, "s1");
  const res = createRes();
  registry.attach(run, res);
  registry.detach(run, res);

  clock.advance(GRACE_MS - 1);
  // 断开后上游仍在生成：不能因此把宽限时间往后推
  registry.push(run, "still-generating");
  registry.sweep();
  assert.equal(controller.signal.aborted, false);

  clock.advance(2);
  registry.sweep();
  assert.equal(controller.signal.aborted, true, "宽限应从断开时刻起算，不被 push 推迟");
});

test("结束后的 run 续传只重放帧、不注册订阅者", () => {
  const registry = createRunRegistry({ autoSweep: false });
  const { run } = createRun(registry, "s1");
  registry.push(run, "a");
  registry.finish(run);
  const res = createRes();

  registry.attach(run, res, { lastEventId: 0 });

  assert.deepEqual(res.frames, ["id: 1\ndata: a\n\n"]);
  assert.equal(run.subscribers.size, 0, "已结束的流不能残留订阅者，否则会阻塞淘汰并收到非法写入");
  registry.push(run, "late");
  assert.deepEqual(res.frames, ["id: 1\ndata: a\n\n"]);
});

test("超过 maxRuns 时优先淘汰无订阅者的 run，全满则拒绝新 run", () => {
  const registry = createRunRegistry({ autoSweep: false, maxRuns: 2 });
  const a = createRun(registry, "a");
  const b = createRun(registry, "b");
  registry.attach(b.run, createRes());

  const c = createRun(registry, "c");
  assert.equal(registry.get("a"), undefined);
  assert.equal(a.controller.signal.aborted, true, "被淘汰的无人订阅 run 必须中止上游");
  assert.equal(registry.get("b"), b.run);

  registry.attach(c.run, createRes());
  assert.equal(registry.create("d", { controller: new AbortController() }), null);
});

test("强制回收仍有订阅者的 run 时写错误帧、断开且不再收帧", () => {
  const registry = createRunRegistry({ autoSweep: false });
  const { run } = createRun(registry, "s1");
  const res = createRes();
  registry.attach(run, res);

  registry.dispose(run, "saturated");

  assert.equal(res.ended, true);
  assert.match(res.frames.at(-1), /服务端繁忙，流被强制终止/);
  assert.match(res.frames.at(-1), /^data: /);

  registry.push(run, "after");
  assert.equal(
    res.frames.some((frame) => frame.includes("after")),
    false
  );
});

test("帧缓冲超过 maxFrames 时丢弃最旧帧并标记无法完整重放", () => {
  const registry = createRunRegistry({ autoSweep: false, maxFrames: 3 });
  const { run } = createRun(registry, "s1");
  for (let i = 1; i <= 5; i += 1) registry.push(run, String(i));

  assert.equal(run.firstSeq, 3);
  assert.deepEqual(registry.framesSince(run, 0), {
    frames: ["id: 3\ndata: 3\n\n", "id: 4\ndata: 4\n\n", "id: 5\ndata: 5\n\n"],
    complete: false,
  });
  assert.deepEqual(registry.framesSince(run, 2), {
    frames: ["id: 3\ndata: 3\n\n", "id: 4\ndata: 4\n\n", "id: 5\ndata: 5\n\n"],
    complete: true,
  });
});

test("stop 立即中止上游并保留缓冲供重放", () => {
  const registry = createRunRegistry({ autoSweep: false });
  const { run, controller } = createRun(registry, "s1");
  registry.push(run, "a");

  registry.stop(run);

  assert.equal(controller.signal.aborted, true);
  assert.equal(run.status, "aborted");
  assert.deepEqual(registry.framesSince(run, 0).frames, ["id: 1\ndata: a\n\n"]);
});

test("stop 对已结束的 run 幂等且不重复 abort", () => {
  const registry = createRunRegistry({ autoSweep: false });
  const { run } = createRun(registry, "s1");
  registry.finish(run);

  assert.equal(registry.stop(run), false);
  assert.equal(registry.stop(run), false);
});

test("detach 后最后订阅者离开，宽限期从离开时刻重新计时", () => {
  const clock = createClock(0);
  const registry = createRunRegistry({ autoSweep: false, now: clock.now });
  const { run, controller } = createRun(registry, "s1");
  const res = createRes();
  registry.attach(run, res);

  clock.advance(GRACE_MS * 2);
  registry.detach(run, res);
  registry.sweep();
  assert.equal(controller.signal.aborted, false, "刚 detach 不应立即中止");

  clock.advance(GRACE_MS + 1);
  registry.sweep();
  assert.equal(controller.signal.aborted, true);
});

test("自动巡检定时器调用 unref，close 后停止", () => {
  let captured;
  let cleared;
  const setIntervalFn = (fn, ms) => {
    captured = {
      fn,
      ms,
      unrefCalled: false,
      unref() {
        this.unrefCalled = true;
        return this;
      },
    };
    return captured;
  };
  const clearIntervalFn = (handle) => {
    cleared = handle;
  };

  const registry = createRunRegistry({ setIntervalFn, clearIntervalFn, sweepIntervalMs: 10_000 });
  assert.equal(captured.ms, 10_000);
  assert.equal(captured.unrefCalled, true);

  registry.close();
  assert.equal(cleared, captured);
});
