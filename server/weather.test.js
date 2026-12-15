/**
 * weather.js 失败语义测试
 * 工具失败必须抛错，让 server.js 的 failTool 发出 ok:false；
 * 若在这里把错误吞成字符串，卡片会显示「已完成」而正文是失败说明。
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const { getWeatherTool } = require("./weather");

/** 按顺序返回预设响应，用完即止 */
function stubFetch(responses) {
  const originalFetch = global.fetch;
  const queue = [...responses];
  global.fetch = async () => {
    const next = queue.shift();
    if (!next) throw new Error("fetch 调用次数超出预期");
    return next;
  };
  return () => {
    global.fetch = originalFetch;
  };
}

test("地理编码接口失败时抛错，不能把失败当成功结果返回", async (t) => {
  const restore = stubFetch([{ ok: false, status: 500 }]);
  t.after(restore);

  await assert.rejects(() => getWeatherTool("杭州"), /地理编码 API 请求失败: 500/);
});

test("找不到城市时抛错", async (t) => {
  const restore = stubFetch([{ ok: true, status: 200, json: async () => ({ results: [] }) }]);
  t.after(restore);

  await assert.rejects(() => getWeatherTool("不存在的城市"), /找不到城市/);
});

test("天气接口失败时抛错", async (t) => {
  const restore = stubFetch([
    {
      ok: true,
      status: 200,
      json: async () => ({ results: [{ latitude: 30, longitude: 120, name: "杭州" }] }),
    },
    { ok: false, status: 502 },
  ]);
  t.after(restore);

  await assert.rejects(() => getWeatherTool("杭州"), /天气 API 请求失败: 502/);
});
