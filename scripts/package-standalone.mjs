#!/usr/bin/env node
/**
 * 把 next build 的 standalone 产物打包成可上传的 Linux 部署包。
 *
 * 使用：
 *   npm run build        # 先在本地构建（next.config 已 output: "standalone"）
 *   npm run package      # 生成本脚本的 release 包
 *
 * 产物：
 *   release/app/                         可直接上传的运行目录
 *   release/ai-vocabulary-<stamp>.tar.gz 上传用压缩包
 *   release/ai-vocabulary-<stamp>.tar.gz.sha256
 *
 * 说明：Next 的 standalone 产物是纯 JS + traced node_modules；
 * 本仓库没有原生运行时依赖，因此 Windows 上构建的产物可在 Linux Node 运行。
 * 上传后在服务器先跑 `npm`（不需要）——直接 `node server.js` 即可。
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const standaloneDir = path.join(root, ".next", "standalone");
const staticDir = path.join(root, ".next", "static");
const publicDir = path.join(root, "public");
const releaseDir = path.join(root, "release");
const appDir = path.join(releaseDir, "app");

function fail(message) {
  console.error(`\n[package] 失败：${message}\n`);
  process.exit(1);
}

function rmrf(target) {
  fs.rmSync(target, { recursive: true, force: true });
}

function copyDir(from, to) {
  if (!fs.existsSync(from)) fail(`缺少目录：${path.relative(root, from)}（先 npm run build）`);
  fs.mkdirSync(to, { recursive: true });
  fs.cpSync(from, to, { recursive: true, force: true });
}

if (!fs.existsSync(standaloneDir)) {
  fail("缺少 .next/standalone（确认 next.config.ts 有 output: \"standalone\"，并先运行 npm run build）");
}
if (!fs.existsSync(staticDir)) fail("缺少 .next/static，先运行 npm run build");

console.log("[package] 1/5 清理 release/");
rmrf(releaseDir);
fs.mkdirSync(appDir, { recursive: true });

console.log("[package] 2/5 复制 standalone");
copyDir(standaloneDir, appDir);

console.log("[package] 3/5 复制 .next/static 与 public");
copyDir(staticDir, path.join(appDir, ".next", "static"));
copyDir(publicDir, path.join(appDir, "public"));

// 防御：产物里不应带本地 env / 构建缓存
for (const candidate of [".env", ".env.local", ".env.production", ".env.development"]) {
  const target = path.join(appDir, candidate);
  if (fs.existsSync(target)) {
    fs.rmSync(target);
    console.log(`[package] 已移除产物中的 ${candidate}`);
  }
}

// Next standalone 会追踪到 sharp 的平台原生包（本项目未用 next/image）。
// Windows 构建产物带着 win32 .node，放到 Linux 上无法加载且会让跨平台校验失败 → 移除。
const imgDir = path.join(appDir, "node_modules", "@img");
if (fs.existsSync(imgDir)) {
  for (const entry of fs.readdirSync(imgDir, { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name.startsWith("sharp-")) {
      fs.rmSync(path.join(imgDir, entry.name), { recursive: true, force: true });
      console.log(`[package] 已移除平台相关原生包 @img/${entry.name}`);
    }
  }
}

// 跨平台：Next standalone 里会嵌入构建机的绝对路径（server.js 的 tracingRoot / required-server-files.json 的 appDir）。
// 部署固定目录 /opt/ai-vocabulary/current；重写后再打包，避免 Linux 上出现 Windows 路径。
const DEPLOY_APP_DIR = "/opt/ai-vocabulary/current";
const escapedBuildRoot = root.replace(/\\/g, "\\\\");
for (const relative of ["server.js", path.join(".next", "required-server-files.json")]) {
  const target = path.join(appDir, relative);
  if (!fs.existsSync(target)) continue;
  const original = fs.readFileSync(target, "utf8");
  const rewritten = original
    .split(escapedBuildRoot)
    .join(DEPLOY_APP_DIR)
    .split(root)
    .join(DEPLOY_APP_DIR);
  if (rewritten !== original) {
    fs.writeFileSync(target, rewritten, "utf8");
    console.log(`[package] 已重写构建机绝对路径：${relative}`);
  }
}

const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const nextPkg = JSON.parse(
  fs.readFileSync(path.join(root, "node_modules", "next", "package.json"), "utf8")
);
const stamp = new Date().toISOString().replace(/[-:TZ]/g, "").slice(0, 14);
const buildInfo = {
  name: "ai-vocabulary-notebook",
  version: pkg.version,
  nextVersion: nextPkg.version,
  builtAt: new Date().toISOString(),
  nodeVersion: process.version,
  platform: process.platform,
  arch: process.arch,
  artifact: `ai-vocabulary-${stamp}.tar.gz`,
};
fs.writeFileSync(
  path.join(appDir, "BUILD_INFO.json"),
  JSON.stringify(buildInfo, null, 2) + "\n",
  "utf8"
);

console.log("[package] 4/5 生成 tar.gz");
const tarball = path.join(releaseDir, buildInfo.artifact);
const tar = spawnSync("tar", ["-czf", tarball, "-C", appDir, "."], { stdio: "inherit" });
if (tar.status !== 0) fail(`tar 打包失败（status=${tar.status}）`);
if (!fs.existsSync(tarball)) fail("tar 未生成产物");

console.log("[package] 5/5 计算 sha256");
const hash = crypto.createHash("sha256").update(fs.readFileSync(tarball)).digest("hex");
fs.writeFileSync(`${tarball}.sha256`, `${hash}  ${buildInfo.artifact}\n`, "utf8");
const sizeMb = (fs.statSync(tarball).size / 1024 / 1024).toFixed(1);

console.log(`
[package] 完成
  目录：${path.relative(root, appDir)}
  制品：${path.relative(root, tarball)}（${sizeMb} MB）
  sha256：${hash}
  构建信息：release/app/BUILD_INFO.json

下一步：
  1) 本地自检：npm run verify:release
  2) 上传：scp release/${buildInfo.artifact} root@<服务器>:/tmp/
`);
