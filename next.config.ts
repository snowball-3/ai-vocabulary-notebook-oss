import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  outputFileTracingRoot: process.cwd(),
  turbopack: { root: process.cwd() },
  devIndicators: false,
  // 部署：产出 .next/standalone（含 traced node_modules + server.js），
  // 配合 .next/static 与 public 一起打包上服务器，服务器无需 npm install。
  output: "standalone",
  poweredByHeader: false,
  experimental: {
    // 用 worker_threads 代替 fork 出来的子进程来做构建 worker：
    // 1) 在受限环境（Windows 沙箱 / 低权限容器）里 fork 可能直接 EPERM；
    // 2) 线程模式没有子进程管道开销，2C2G 机器上构建更稳。
    workerThreads: true,
  },
};

export default nextConfig;
