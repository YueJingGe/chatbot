# 后端上下文

> 写后端代码时必读。

## SSE 流程

```
POST /api/chat → 设置 SSE 响应头 → OpenAI SDK 流式请求 → 逐 chunk 转发 → [DONE] 结束
```

OpenAI 客户端为模块级单例。

### SSE 事件类型

契约（帧字段、异常出口、变更规则）以 `docs/harness/architecture.md` 的「API / SSE 契约」为准，此处不重复。

## 服务端实现取值

> 跨端契约只引用、不复制这些取值。常量分两处：`server/server.js`（超时、心跳、工具轮次）、`server/stream-registry.js`（注册表）。

|项|当前取值|说明|
|-|-|-|
|心跳周期|`HEARTBEAT_INTERVAL=5000`|注释帧 `: ping`，只写当前连接、不进续传缓冲|
|帧缓冲上限|`MAX_FRAMES=2000`|单 run；溢出时 `firstSeq` 前移并丢弃最旧的帧，续传早于 `firstSeq` 即判 `410`|
|活跃 run 上限|`MAX_RUNS=50`|`create` 满额时先 `evictOne()`（淘汰 `lastActivityAt` 最久且无订阅者的 run）；仍无可淘汰对象则返回 `null` → 请求 `503`|
|宽限期|`GRACE_MS=60_000`|最后一个订阅者离开后仍继续生成并入缓冲；超时由巡检 `stop(run, "grace")` 中止上游|
|保留期|`RETENTION_MS=15_000`|`finish` / `stop` 后缓冲继续可读的时长，期间续传仍能补尾帧|
|巡检间隔|`SWEEP_INTERVAL_MS=10_000`|定时器 `unref()`，不阻止 `node --test` / 脚本退出|
|整轮超时|`TOTAL_TIMEOUT` 默认 `300_000`|先读 `REQUEST_TIMEOUT` 回退；`readTimeoutEnv` 解析非数值时回落默认|
|首包超时|`FIRST_TOKEN_TIMEOUT=45_000`|每轮 `create` 前重置|
|包间超时|`INTER_TOKEN_TIMEOUT=60_000`|每个 chunk 后重置|
|工具轮次上限|`MAX_TOOL_ROUNDS=5`|轮次用完报错收尾|
|强制终止文案|`FORCE_CLOSE_ERROR`「服务端繁忙，流被强制终止」|`dispose` 时仍有订阅者：先写这帧再 `res.end()`，避免句柄泄漏、前端等不到终态|
|中止原因文案|`ABORT_REASON_MESSAGES`|`timeout` →「生成超时，已中止」；`grace` →「连接断开超时，生成已中止」；`user` 不发帧|

- `create` 对同 `streamId` 复用已有 run；`dispose` 是唯一释放出口（`sweep` 与 `evictOne` 都经它）。
- 巡检用两个时间分别判定：`running` 且 `detachedAt` 超宽限 → `stop(run, "grace")`；已结束的 run 需 `lastActivityAt` 超保留期**且**宽限期满才 `dispose`（否则续传拿到 `404`）。

## 环境变量

|变量|用途|
|-|-|
|`DASHSCOPE_API_KEY`|阿里云百炼 API 密钥|
|`DASHSCOPE_BASE_URL`|API 地址|
|`MODEL_NAME`|模型名称（qwen-max）|

## 工具调用（Function Calling）

规则见 `docs/harness/backend-rules.md` 的工具调用章节。
