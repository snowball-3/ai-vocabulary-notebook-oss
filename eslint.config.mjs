import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // 第三方参考仓库只读副本（不属于本项目源码）
    "external/**",
    // 词典构建输入（npm 包解包，含大量第三方 JS，不参与 lint）
    ".tmp-ecdict/**",
    // 本地部署产物（standalone、tar 包、验证日志；服务器/CI 均从制品运行，不参与 lint）
    "release/**",
    // 本地 npm 缓存
    ".npm-cache/**",
  ]),
]);

export default eslintConfig;
