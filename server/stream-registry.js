/**
 * 进程内可续传流注册表。
 *
 * 生成侧只 push 帧、不认识 res；订阅侧 attach 时先同步重放再同步注册，
 * 保证「重放 + 注册」之间没有 await 插入导致丢帧。
 */

const MAX_FRAMES = 2000;
const MAX_RUNS = 50;
const GRACE_MS = 60_000;
const RETENTION_MS = 15_000;
const SWEEP_INTERVAL_MS = 10_000;
const FORCE_CLOSE_ERROR = "服务端繁忙，流被强制终止";

function createRunRegistry(options = {}) {
  const {
    now = Date.now,
    maxFrames = MAX_FRAMES,
    maxRuns = MAX_RUNS,
    graceMs = GRACE_MS,
    retentionMs = RETENTION_MS,
    sweepIntervalMs = SWEEP_INTERVAL_MS,
    autoSweep = true,
    setIntervalFn = setInterval,
    clearIntervalFn = clearInterval,
  } = options;

  /** streamId -> run */
  const runs = new Map();
  let sweepTimer = null;

  function dispose(run, reason) {
    const subscribers = Array.from(run.subscribers);
    run.subscribers.clear();

    // 被强制回收时仍有订阅者：必须显式告知并断开，否则句柄泄漏且前端永远等不到终态
    if (subscribers.length > 0) {
      const frame = `data: ${JSON.stringify({ error: FORCE_CLOSE_ERROR })}\n\n`;
      for (const subscriber of subscribers) {
        subscriber.res.write(frame);
        subscriber.res.end();
      }
    }

    if (runs.get(run.streamId) === run) runs.delete(run.streamId);

    if (run.status === "running") {
      run.status = "aborted";
      run.controller.abort();
    }

    return reason;
  }

  const registry = {
    create(streamId, { controller = new AbortController() } = {}) {
      const existing = runs.get(streamId);
      if (existing) return existing;

      if (runs.size >= maxRuns && !registry.evictOne()) return null;

      const run = {
        streamId,
        controller,
        seq: 0,
        firstSeq: 1,
        frames: [],
        subscribers: new Set(),
        status: "running",
        // 中止来源：user（主动停止）/ timeout（请求超时）/ grace（宽限回收）
        stopReason: null,
        lastActivityAt: now(),
        // 宽限从「最后一个订阅者离开」起算；push 不得改动它
        detachedAt: now(),
      };
      runs.set(streamId, run);
      return run;
    },

    get(streamId) {
      return runs.get(streamId);
    },

    size() {
      return runs.size;
    },

    /** 淘汰最久未活动的无订阅者 run；没有可淘汰对象返回 false */
    evictOne() {
      let victim = null;
      for (const run of runs.values()) {
        if (run.subscribers.size > 0) continue;
        if (!victim || run.lastActivityAt < victim.lastActivityAt) victim = run;
      }
      if (!victim) return false;
      dispose(victim, "evicted");
      return true;
    },

    /** 追加一帧事件 payload（自动加 SSE `id:` 前缀），返回该帧 seq */
    push(run, payload) {
      run.seq += 1;
      const frame = `id: ${run.seq}\ndata: ${payload}\n\n`;
      run.frames.push(frame);
      run.lastActivityAt = now();

      if (run.frames.length > maxFrames) {
        const overflow = run.frames.length - maxFrames;
        run.frames.splice(0, overflow);
        run.firstSeq += overflow;
      }

      for (const subscriber of run.subscribers) {
        subscriber.res.write(frame);
      }
      return run.seq;
    },

    framesSince(run, lastEventId = 0) {
      const startIndex = Math.max(0, lastEventId - (run.firstSeq - 1));
      return {
        frames: run.frames.slice(startIndex),
        // lastEventId 早于缓冲起点时说明中间帧已被丢弃，无法无损续传
        complete: lastEventId >= run.firstSeq - 1,
      };
    },

    attach(run, res, { lastEventId = 0 } = {}) {
      // 同一 streamId 只允许 1 个活跃订阅者：旧连接立即结束并解绑
      for (const subscriber of Array.from(run.subscribers)) {
        run.subscribers.delete(subscriber);
        subscriber.res.end();
      }

      // 先注册再重放：重放期间生成侧 push 的新帧能被广播出去，不会丢
      // 已结束的 run 只重放：注册后会残留已关闭的 res，阻塞淘汰并收到非法写入
      if (run.status === "running") {
        run.subscribers.add({ res });
        run.detachedAt = null;
      }

      const { frames, complete } = registry.framesSince(run, lastEventId);
      for (const frame of frames) res.write(frame);

      run.lastActivityAt = now();
      return { replayed: frames.length, complete };
    },

    detach(run, res) {
      for (const subscriber of Array.from(run.subscribers)) {
        if (subscriber.res !== res) continue;
        run.subscribers.delete(subscriber);
        run.lastActivityAt = now();
        // 最后一个订阅者离开 → 宽限重新计时
        if (run.subscribers.size === 0) run.detachedAt = now();
      }
    },

    /** 收尾：标记终态并关闭所有订阅连接；中止与正常完成共用同一套关闭动作 */
    settle(run, status) {
      run.status = status;
      run.lastActivityAt = now();
      for (const subscriber of Array.from(run.subscribers)) {
        subscriber.res.end();
      }
      run.subscribers.clear();
    },

    finish(run) {
      // 正常结束也必须关闭订阅连接：否则它会一直挂着，直到巡检用错误帧强制回收
      registry.settle(run, "finished");
    },

    /** 返回是否真的中止了上游；已结束的 run 幂等返回 false */
    stop(run, reason = "user") {
      if (run.status !== "running") return false;
      run.status = "aborted";
      run.stopReason = reason;
      run.controller.abort();
      run.lastActivityAt = now();
      return true;
    },

    dispose,

    sweep() {
      const time = now();
      let removed = 0;

      for (const run of Array.from(runs.values())) {
        const idle = time - run.lastActivityAt;
        if (run.status === "running") {
          // 无人订阅超过宽限期：中止上游省 token，缓冲留到保留期结束
          // 以 detachedAt 计时，避免生成中的 push 不断把宽限往后推
          if (run.detachedAt !== null && time - run.detachedAt >= graceMs)
            registry.stop(run, "grace");
          continue;
        }
        // 断线过（detachedAt 非 null）的 run 必须等宽限期满才回收：
        // 宽限内服务端仍保留完整内容，提前回收会让续传请求拿到 404
        const graceOver = run.detachedAt === null || time - run.detachedAt >= graceMs;
        if (idle >= retentionMs && graceOver) {
          dispose(run, "swept");
          removed += 1;
        }
      }

      return removed;
    },

    close() {
      if (sweepTimer && clearIntervalFn) clearIntervalFn(sweepTimer);
      sweepTimer = null;
    },
  };

  if (autoSweep) {
    sweepTimer = setIntervalFn(() => registry.sweep(), sweepIntervalMs);
    // 不 unref 会让 node --test / 脚本退出被挂住
    sweepTimer.unref?.();
  }

  return registry;
}

module.exports = {
  createRunRegistry,
  MAX_FRAMES,
  MAX_RUNS,
  GRACE_MS,
  RETENTION_MS,
  SWEEP_INTERVAL_MS,
  FORCE_CLOSE_ERROR,
};
