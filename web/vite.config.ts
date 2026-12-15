import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      "/api": {
        target: "http://localhost:3000", // 你的后端地址
        changeOrigin: true,
        configure(proxy) {
          // Vite 默认只做 proxyRes.pipe(res)，不监听 res 的 close，
          // 浏览器关页/刷新后上游连接仍在，后端的 res.on("close") 永远不触发，
          // 断线宽限期（60s）也就不会启动。这里把断开传给上游。
          proxy.on("proxyReq", (proxyReq, _req, res) => {
            res.on("close", () => {
              // 正常结束（服务端已 end）时不销毁，避免误杀已完成响应
              if (!res.writableEnded) proxyReq.destroy();
            });
          });
        },
      },
    },
  },
});
