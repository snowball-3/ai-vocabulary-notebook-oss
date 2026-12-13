# AI Vocabulary Notebook · AI 英语生词本

[![CI](https://github.com/snowball-3/ai-vocabulary-notebook-oss/actions/workflows/ci.yml/badge.svg)](https://github.com/snowball-3/ai-vocabulary-notebook-oss/actions/workflows/ci.yml) · [MIT](LICENSE) · [Contributing / 参与贡献](CONTRIBUTING.md)

Read an English article, look up a word in context and review it later with FSRS. This self-hosted, single-user PWA has a Chinese interface, a 20,499-entry offline dictionary, optional AI explanations and exports for Anki, Markdown and CSV.

粘贴一篇英文文章，点词查释义，把原句和单词一起保存。复习时可以遮住目标词，先从语境回忆，再看释义。浏览器通过 IndexedDB 保存词库，同一实例的多台设备共享一份服务器副本。

![Local lookup in the reader · 阅读器点词查义](preview.png)

## Quick start · 本地体验

Use Node.js 22.18+ and run these commands from the repository root.

~~~sh
npm ci
npm run dev
~~~

Open [127.0.0.1:3000](http://127.0.0.1:3000), choose **文章阅读**, paste “I keep a notebook by the window.” and click **开始阅读**. Select **window** to see the definition and save it with **加入生词本**. No API key is needed for local lookup or manual review.

开发模式默认只监听本机，未设置密码时不要求登录。离线使用前，请先联网打开页面并加载所需资源。导出备份后再清理浏览器数据。

## Self-host · 单人部署

Copy [.env.example](.env.example) to `.env`. Set a strong `VOCAB_PASSWORD` and an independent random `VOCAB_SESSION_SECRET`. Leave the AI key empty to keep AI features off.

~~~sh
docker compose up --build -d
~~~

The app binds to localhost on port 3000. The `library` volume stores the synced copy. Back it up separately. Use HTTPS for remote access. Each instance has **one shared library**. Do not give unrelated users the same instance.

同步数据在服务器上可读。AI 补全与每周故事会将相关单词、语境等提交给配置的模型服务。只在信任服务商时填写 `DEEPSEEK_API_KEY`。兼容的服务可通过 `DEEPSEEK_BASE_URL` 和 `DEEPSEEK_MODEL` 配置，需支持本项目使用的对话与 JSON 格式。

## Checks and dictionary data

~~~sh
npm run lint
npm run typecheck
npm run build
node scripts/test-sync-api.mjs .next/standalone
~~~

The [CI workflow](.github/workflows/ci.yml) also covers merge conflicts, parsing, enrichment, exports and review hints. The API test starts a temporary server with an isolated library.

The application code is MIT licensed. The bundled dictionary has [separate attribution](public/dict/NOTICE.txt) and [upstream licenses](public/dict/licenses/). It uses [ECDICT](https://github.com/skywind3000/ECDICT) via dsh-hover-dict and [CMUdict](https://github.com/cmusphinx/cmudict) via cmu-pronouncing-dictionary. No Tatoeba examples are bundled.

Optional rebuild from the repository root with npm and tar, using empty input folders. The generated JSON under `public/dict` will be replaced.

~~~sh
mkdir -p .tmp-ecdict/hover .tmp-ecdict/cmu
npm pack dsh-hover-dict@1.2.0 --ignore-scripts --pack-destination .tmp-ecdict
npm pack cmu-pronouncing-dictionary@3.0.0 --ignore-scripts --pack-destination .tmp-ecdict
tar -xf .tmp-ecdict/dsh-hover-dict-1.2.0.tgz -C .tmp-ecdict/hover
tar -xf .tmp-ecdict/cmu-pronouncing-dictionary-3.0.0.tgz -C .tmp-ecdict/cmu
npm run build:dict
~~~
