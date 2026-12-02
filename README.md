# OCS AI 题库（ocs-ai-answerer）

**中文** | [English](README.en.md)

> **为 [OCS 网课助手](https://ocsjs.com) 开发的第三方 AI 题库**，遵循 OCS 的 `AnswererWrapper` 题库配置规范。
> 与 OCS 官方无隶属关系，仅作为社区扩展使用。

把「每道题都问 AI」做成一个可自托管的题库：支持 Cloudflare Worker（免开机）和本地 Node 两种部署方式，
带网页控制台（选模型 / 改提示词 / 填自己的 API Key / 错题本），一行配置接进 OCS。

```
OCS 脚本（网课页面）
   │  POST /api/<token>/search  { title, type, options }
   ▼
┌─────────────────────────────┐
│  Worker / 本地 Node 服务     │
│  ├─ 提示词组装              │
│  ├─ 模型调用（CF / DeepSeek）│
│  ├─ 答案归一化 + 语义缓存    │
│  └─ 答题记录 / 错题本        │
└─────────────┬───────────────┘
              │ HTTPS
              ▼
   Cloudflare Workers AI / DeepSeek / OpenAI / Ollama ...
              │
              ▼
   {"code":1,"answer":"B"}  →  handler  →  [题目, 答案]
```

## 下载（v1.0.1）

不想折腾？直接下压缩包，解压即用：

| 版本 | 适合谁 | 资产 |
| --- | --- | --- |
| **本地版（Windows x64）** | 双击 exe 就能用，浏览器控制台，电脑要开着 | `ocs-ai-answerer-local-v1.0.1-win-x64.zip` |
| **Worker 版（免开机）** | 在 Cloudflare 网页里粘贴一次，24 小时在线 | `ocs-ai-answerer-worker-v1.0.1.zip` |

下载地址：<https://github.com/thomaswan564/ocs-ai-answerer/releases>

- 本地版压缩包内含 `node.exe`，**不需要另外安装 Node**；双击 `OCS-AI-Answerer.exe` 即可。
- Worker 版压缩包内含**单文件** `ocs-ai-answerer.worker.js` 与图文步骤，Cloudflare Dashboard 里粘贴 → Deploy → 打开控制台。

## 特性

- **两种部署**：Cloudflare Worker（免费额度、无需开机）或本地 Node（零依赖，双击即跑）。
- **双模型通道**：默认用 Cloudflare Workers AI（免费额度，不需要 API Key）；也可填自己的 OpenAI 兼容 API（DeepSeek / OpenAI / 硅基流动 / 本地 Ollama）。
- **网页控制台**：选模型、改提示词、调参数、试答、一键复制题库配置、错题本统计。
- **答案格式适配 OCS**：单选回字母、多选自动用 `#` 串接、填空题回文本。
- **选项乱序 / 措辞微调**：缓存按「答案文字」存，选型换位、`氧气` → `氧气（O2）` 都能正确映射。
- **绝不空手**：模型交白卷时强制重问一次，仍失败则给保底答案并标注。
- **多模型投票**（可选）：并行调用多个模型，多数决。
- **错题本**：自动记录每题答案，手动标记对错后按「学科 / 题型」统计错误率，并能生成提示词改进建议。

## 快速开始

### 方式一：Cloudflare Worker（推荐，免开机）

```bash
cd worker
npm install -g wrangler        # 或直接用 npx wrangler@4
wrangler login

# 建一个 KV 用来存设置与错题本
wrangler kv namespace create OCS_SETTINGS
# 把输出的 id 填进 wrangler.toml 的 kv_namespaces.id

# 设访问密码（强烈建议）
wrangler secret put ACCESS_TOKEN

wrangler deploy
```

部署后打开 `https://<你的域名或 workers.dev>/?token=<ACCESS_TOKEN>` 进入控制台，
在「题库配置」卡片里选择 **GM_xmlhttpRequest** → 复制 → 粘贴到 OCS。详见 [docs/ocs-integration.md](docs/ocs-integration.md)。

### 方式二：本地 Node（零依赖，Node 18+）

```bash
cd local
cp config.example.json config.json   # 填 apiKey（也可以先用 "provider": "mock" 试跑）
node server.mjs
```

把 `local/wrapper.local.json` 里的地址贴进 OCS 题库配置即可。

## 在 OCS 中配置（关键）

OCS 的题库配置是一个 `AnswererWrapper` 数组，**推荐 `type: "GM_xmlhttpRequest"`**（浏览器 `fetch` 常被 CORS / CSP / 脚本白名单拦截）：

```json
[
  {
    "name": "AI 题库（自建）",
    "homepage": "https://your-worker.example.com/health",
    "url": "https://your-worker.example.com/api/YOUR_ACCESS_TOKEN/search",
    "method": "post",
    "contentType": "json",
    "type": "GM_xmlhttpRequest",
    "headers": { "Content-Type": "application/json" },
    "data": { "title": "${title}", "type": "${type}", "options": "${options}" },
    "handler": "return (res) => { if (typeof res === 'string') { try { res = JSON.parse(res); } catch (e) { return ['AI题库返回非JSON：' + String(res).slice(0, 80), undefined]; } } if (!res) return undefined; if (res.code === 1 && res.answer) return [res.question || undefined, res.answer]; return [res.msg || 'AI题库请求失败', undefined]; };"
  }
]
```

粘贴位置：`用户脚本 → OCS 脚本 → 设置 → 答题 → 题库配置`。
首次请求若弹出「是否允许跨域」，请勾选「总是允许」。

完整说明与排错见 [docs/ocs-integration.md](docs/ocs-integration.md) 和 [docs/troubleshooting.md](docs/troubleshooting.md)。

## 目录结构

```
ocs-ai-answerer/
├── worker/                 # Cloudflare Worker（含网页控制台）
│   ├── src/index.js        # Worker 入口：/search /health /last /api/*
│   ├── src/admin.src.html  # 控制台页面源文件
│   ├── src/admin.page.js   # 由 admin.src.html 生成（已提交，开箱可用）
│   ├── scripts/build-page.mjs
│   ├── test-local.mjs      # 38 项纯本机逻辑测试（无需账号）
│   └── wrangler.toml
├── local/                  # 本地 Node 版本（零依赖）
│   ├── server.mjs
│   ├── config.example.json
│   ├── start.cmd
│   └── test-handler.mjs
├── examples/               # 可直接粘贴的题库配置样例
└── docs/                   # 接入与排错文档
```

## 控制台能做什么

| 区块 | 功能 |
| --- | --- |
| 模型来源 | Cloudflare 免费模型 / 自己的 OpenAI 兼容 API（含 Key 输入，只存服务端） |
| 生成参数 | max_tokens、temperature、答案格式（字母 / 文字）、二次确认、缓存开关 |
| 多模型投票 | 并行调用多个模型，多数决，平票取首个 |
| 提示词 | 可视化编辑 System Prompt 与 User Template（`{{title}}` `{{optionsBlock}}` `{{typeText}}` `{{type}}`） |
| 试答 | 用当前设置跑一题，立刻看到答案、耗时、模型 |
| 题库配置 | 按当前域名 + token 自动生成可复制的 AnswererWrapper JSON |
| 答题记录 / 错题本 | 自动记录、手动标 ✓/✗、按学科/题型统计错误率、生成提示词建议 |

## 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `POST` | `/api/<token>/search` | 搜题（OCS 调用）；也支持 `/search` + `x-access-token` 头 |
| `GET` | `/health` | 健康检查 |
| `GET` | `/last` | 最近一次收到的请求（排查用） |
| `GET` | `/api/settings` | 读取设置（需 token） |
| `POST` | `/api/settings` | 保存设置（需 token） |
| `POST` | `/api/test` | 试答一题（需 token，不走缓存） |
| `GET` | `/api/log` | 答题记录与统计（需 token） |
| `POST` | `/api/log/mark` | 标记对错（需 token） |
| `POST` | `/api/log/delete` | 删除一条记录（需 token） |
| `POST` | `/api/suggest` | 根据错题生成提示词建议（需 token） |

## 开发与测试

```bash
cd worker
node test-local.mjs          # 38 项测试，全部在本地跑，不联网
node scripts/build-page.mjs   # 改了 admin.src.html 后重新生成 admin.page.js
```

## 声明

- 本项目是**为 OCS 网课助手开发的第三方题库实现**，使用 OCS 公开的 `AnswererWrapper` 规范；
  与 OCS 官方（[ocsjs.com](https://ocsjs.com) / [github.com/ocsjs](https://github.com/ocsjs)）无隶属或授权关系。
- 题库内容由你选择的大模型生成，**准确性无法保证**，请自行核对；请遵守所在学校的学术规范与平台条款。
- 因使用本工具产生的任何后果由使用者自行承担。

## 许可

[MIT](LICENSE) © 2026 Thomas Wan
