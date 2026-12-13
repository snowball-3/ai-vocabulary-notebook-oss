#!/usr/bin/env node
/**
 * 清掉 Next.js 的 .next 目录（构建产物 + dev/Turbopack 缓存）。
 * 用途：dev server 缓存了旧的编译错误/样式时，`npm run clean` 后重启 `npm run dev`。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const nextDir = path.join(root, ".next");

try {
  fs.rmSync(nextDir, { recursive: true, force: true });
  console.log("已清理 .next（重启 npm run dev 后会重新生成）");
} catch (error) {
  console.error("清理 .next 失败：", error instanceof Error ? error.message : error);
  process.exit(1);
}
