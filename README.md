# OCS AI 题库（ocs-ai-answerer）

**繁体中文** | [English](README.en.md)

> **为 [OCS 网课助手](https://ocsjs.com) 开发的第三方 AI 题库**，依循 OCS 的 `AnswererWrapper` 题库设定规格。
> 与 OCS 官方并无隶属关系，仅属社群扩充。

把「每一题都问 AI」做成一个可自行架设的题库：支援 Cloudflare Worker（免开机）与本机 Node 两种部署方式，
内建网页控制台（选择模型／修改提示词／填写自家 API Key／错题簿），一行设定即可接入 OCS。

```
OCS 脚本（网课页面）
   │  POST /api/<token>/search  { title, type, options }
   ▼
┌─────────────────────────────┐
│  Worker／本机 Node 服务      │
│  ├─ 提示词组装              │
│  ├─ 模型呼叫（CF／DeepSeek） │
│  ├─ 答案正规化 + 语意快取    │
│  └─ 答题纪录／错题簿         │
└─────────────┬───────────────┘
              │ HTTPS
              ▼
   Cloudflare Workers AI / DeepSeek / OpenAI / Ollama ...
              │
              ▼
   {"code":1,"answer":"B"}  →  handler  →  [题目, 答案]
```

## 下载（v1.0.7）

想省点功夫？直接下载压缩档，解压即用：

| 版本 | 适合对象 | 附件 |
| --- | --- | --- |
| **本机版（Windows x64）** | 双击 exe 即可使用，浏览器控制台，电脑须保持开机 | `ocs-ai-answerer-local-v1.0.7-win-x64.zip` |
| **Worker 版（免开机）** | 在 Cloudflare 网页贴上一次，24 小时运作 | `ocs-ai-answerer-worker-v1.0.7.zip` |

下载网址：<https://github.com/thomaswan564/ocs-ai-answerer/releases>

- 本机版压缩档已内附 `node.exe`，**毋须另行安装 Node**；双击 `OCS-AI-Answerer.exe` 即可。
- Worker 版压缩档内含**单一档案** `ocs-ai-answerer.worker.js` 及图文步骤，于 Cloudflare Dashboard 贴上 → Deploy → 开启控制台。

## 特色

- **两种部署**：Cloudflare Worker（免费额度、免开机）或本机 Node（零依赖，双击即跑）。
- **双模型通道**：预设使用 Cloudflare Workers AI（免费额度，毋须 API Key）；亦可填写自家的 OpenAI 相容 API（DeepSeek／OpenAI／硅基流动／本机 Ollama）。
- **网页控制台**：选择模型、修改提示词、调整参数、试答、一键复制题库设定、错题簿统计。
- **图片题**：OCS 开启「图片题优化」后，图片会交给视觉模型看图作答（最多 3 张，不写入快取）。
- **答案格式配合 OCS**：单选回字母、多选自动以 `#` 串接、填空题回文字；亦可切换为「回选项原文」，配合 OCS 以文字精确比对的机制。
- **选项次序调换／措辞微调**：快取按「答案文字」储存，选项换位、`氧气` → `氧气（O2）` 均能正确对应。
- **绝不交白卷**：模型交白卷时强制重问一次，仍然失败则给予后备答案并加以标注。
- **多模型投票**（可选）：并行呼叫多个模型，以多数决。
- **错题簿**：自动记录每题答案，手动标记对错后按「学科／题型」统计错误率，并可产生提示词改良建议。

## 快速开始

### 方法一：Cloudflare Worker（推荐，免开机）

```bash
cd worker
npm install -g wrangler        # 或直接使用 npx wrangler@4
wrangler login

# 建立 KV，用以储存设定与错题簿
wrangler kv namespace create OCS_SETTINGS
# 将输出的 id 填入 wrangler.toml 的 kv_namespaces.id

# 设定存取密码（强烈建议）
wrangler secret put ACCESS_TOKEN

wrangler deploy
```

部署后开启 `https://<你的网域或 workers.dev>/?token=<ACCESS_TOKEN>` 进入控制台，
在「题库设定」卡片中选择 **GM_xmlhttpRequest** → 复制 → 贴上至 OCS。详见 [docs/ocs-integration.md](docs/ocs-integration.md)。

### 方法二：本机 Node（零依赖，Node 18+）

```bash
cd local
cp config.example.json config.json   # 填写 apiKey（亦可先以 "provider": "mock" 试跑）
node server.mjs
```

将 `local/wrapper.local.json` 内的网址贴进 OCS 题库设定即可。

## 在 OCS 中设定（关键）

OCS 的题库设定是一个 `AnswererWrapper` 阵列，**建议使用 `type: "GM_xmlhttpRequest"`**（浏览器 `fetch` 常被 CORS／CSP／脚本白名单拦截）：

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
    "handler": "return (res) => { if (typeof res === 'string') { try { res = JSON.parse(res); } catch (e) { return ['AI题库回传非 JSON：' + String(res).slice(0, 80), undefined]; } } if (!res) return undefined; if (res.code === 1 && res.answer) return [res.question || undefined, res.answer]; return [res.msg || 'AI 题库请求失败', undefined]; };"
  }
]
```

贴上位置：`用户脚本 → OCS 脚本 → 设定 → 答题 → 题库设定`。
首次请求若弹出「是否允许跨域」，请勾选「总是允许」。

完整说明与疑难排解见 [docs/ocs-integration.md](docs/ocs-integration.md) 及 [docs/troubleshooting.md](docs/troubleshooting.md)。

## 目录结构

```
ocs-ai-answerer/
├── worker/                 # Cloudflare Worker（含网页控制台）
│   ├── src/index.js        # Worker 入口：/search /health /last /api/*
│   ├── src/admin.src.html  # 控制台页面原始档
│   ├── src/admin.page.js   # 由 admin.src.html 产生（已提交，开箱可用）
│   ├── scripts/build-page.mjs
│   ├── test-local.mjs      # 57 项纯本机逻辑测试（毋须帐号）
│   └── wrangler.toml
├── local/                  # 本机 Node 版本（零依赖）
│   ├── server.mjs
│   ├── config.example.json
│   ├── start.cmd
│   └── test-handler.mjs
├── examples/               # 可直接贴上的题库设定样本
└── docs/                   # 接入与疑难排解文件
```

## 控制台功能

| 区块 | 功能 |
| --- | --- |
| 模型来源 | Cloudflare 免费模型／自家 OpenAI 相容 API（含 Key 输入，仅存于伺服器端） |
| 生成参数 | max_tokens、temperature、答案格式（字母／文字）、二次确认、快取开关 |
| 多模型投票 | 并行呼叫多个模型，以多数决；同票取首个 |
| 提示词 | 视觉化编辑 System Prompt 与 User Template（`{{title}}` `{{optionsBlock}}` `{{typeText}}` `{{type}}`） |
| 试答 | 以现行设定跑一题，即时显示答案、耗时、所用模型 |
| 题库设定 | 按目前网域及 token 自动产生可复制的 AnswererWrapper JSON |
| KV 用量 · 清理 | 显示今日写入、储存用量，可一键清理并设定自动清理 |
| Workers AI 免费额度 | 显示今日已用／剩余 Neurons（须填 Cloudflare 帐号 ID 与 Analytics Token） |
| 答题纪录／错题簿 | 自动记录、手动标 ✓/✗、按学科／题型统计错误率、产生提示词建议 |

## 介面

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `POST` | `/api/<token>/search` | 搜题（由 OCS 呼叫）；亦支援 `/search` 加 `x-access-token` 标头 |
| `GET` | `/health` | 健康检查 |
| `GET` | `/last` | 最近一次收到的请求（疑难排解用） |
| `GET` | `/api/settings` | 读取设定（需 token） |
| `POST` | `/api/settings` | 储存设定（需 token） |
| `POST` | `/api/test` | 试答一题（需 token，不经快取） |
| `GET` | `/api/log` | 答题纪录与统计（需 token） |
| `POST` | `/api/log/mark` | 标记对错（需 token） |
| `POST` | `/api/log/delete` | 删除一笔纪录（需 token） |
| `POST` | `/api/suggest` | 依错题产生提示词建议（需 token） |
| `GET` | `/api/kv/stats` | KV 用量统计（需 token） |
| `POST` | `/api/kv/clear` | 清理 KV 纪录或快照（需 token） |
| `GET` | `/api/ai/usage` | Workers AI 今日用量与剩余额度（需 token） |

## 开发与测试

```bash
cd worker
node test-local.mjs           # 57 项测试，全部在本机执行，不连网
node scripts/build-page.mjs   # 修改 admin.src.html 后重新产生 admin.page.js
```

## 声明

- 本专案是**为 OCS 网课助手开发的第三方题库实作**，采用 OCS 公开的 `AnswererWrapper` 规格；
  与 OCS 官方（[ocsjs.com](https://ocsjs.com) / [github.com/ocsjs](https://github.com/ocsjs)）并无隶属或授权关系。
- 题库内容由你所选的大型语言模型生成，**准确性无法保证**，请自行核对；并请遵守所属学校的学术规范与平台条款。
- 因使用本工具而产生的一切后果，由使用者自行承担。

## 授权

[MIT](LICENSE) © 2026 Thomas Wan
