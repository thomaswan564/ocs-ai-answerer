# OCS AI Answerer

**English** | [中文](README.md)

> **An AI-powered question bank built for [OCS](https://ocsjs.com) (OCS 网课助手 / "online course helper")**,
> following the official `AnswererWrapper` configuration format.
> This is a community extension — it is not affiliated with, endorsed by, or maintained by the OCS team.

Turns "ask an LLM for every question" into a self-hostable answer service. Two deployment options
(Cloudflare Worker or local Node), a web console (model / prompt / API key / review book), and a
single config block to plug into OCS.

```
OCS userscript (course page)
   │  POST /api/<token>/search  { title, type, options }
   ▼
┌─────────────────────────────┐
│  Worker / local Node server │
│  ├─ prompt assembly         │
│  ├─ model call (CF / DS)    │
│  ├─ answer normalization    │
│  └─ semantic cache + log    │
└─────────────┬───────────────┘
              │ HTTPS
              ▼
   Cloudflare Workers AI / DeepSeek / OpenAI / Ollama ...
              │
              ▼
   {"code":1,"answer":"B"}  →  handler  →  [question, answer]
```

## Download (v1.0.4)

Just want it working? Grab a release archive:

| Build | Best for | Asset |
| --- | --- | --- |
| **Local (Windows x64)** | Double-click an exe, browser console, PC must stay on | `ocs-ai-answerer-local-v1.0.4-win-x64.zip` |
| **Worker (always online)** | Paste once in the Cloudflare dashboard, runs 24/7 | `ocs-ai-answerer-worker-v1.0.4.zip` |

Releases: <https://github.com/thomaswan564/ocs-ai-answerer/releases>

- The local archive bundles `node.exe`, so **no Node.js installation is needed** — just run `OCS-AI-Answerer.exe`.
- The Worker archive contains a **single-file** `ocs-ai-answerer.worker.js` plus step-by-step notes.

## Features

- **Two deployments** — Cloudflare Worker (free tier, no PC required) or local Node (zero dependencies, double-click to run).
- **Two model channels** — Cloudflare Workers AI by default (free tier, no API key); or bring your own OpenAI-compatible API (DeepSeek / OpenAI / SiliconFlow / local Ollama).
- **Web console** — pick models, edit prompts, tune parameters, dry-run a question, copy the ready-to-paste OCS config, review book with stats.
- **OCS-shaped answers** — single choice returns a letter, multiple choice joins with `#`, completion returns text.
- **Shuffled / reworded options** — the cache stores the *answer text*, then re-maps it to the current option letters. Handles `氧气` → `氧气（O2）` too.
- **Never empty** — if the model abstains, it is asked again with a "must answer" instruction; if it still fails, a fallback answer is returned and labelled.
- **Multi-model voting** (optional) — query several models in parallel and take the majority.
- **Review book** — every answer is logged; mark ✓/✗ and get per-subject / per-type error rates, plus generated prompt suggestions.

## Quick start

### A. Cloudflare Worker (recommended, always online)

```bash
cd worker
npm install -g wrangler          # or use: npx wrangler@4
wrangler login

# KV storage for settings + review book
wrangler kv namespace create OCS_SETTINGS
# paste the returned id into wrangler.toml

# access password (strongly recommended)
wrangler secret put ACCESS_TOKEN

wrangler deploy
```

Then open `https://<your-domain>/?token=<ACCESS_TOKEN>`, use the **Install config / 题库配置** card,
choose `GM_xmlhttpRequest`, copy and paste it into OCS. Details: [docs/ocs-integration.md](docs/ocs-integration.md).

### B. Local Node (zero dependencies, Node 18+)

```bash
cd local
cp config.example.json config.json   # fill in apiKey (or set "provider": "mock" first)
node server.mjs
```

Paste the config from `local/wrapper.local.json` into OCS.

## Wiring it into OCS (the important part)

OCS's question-bank setting is an array of `AnswererWrapper` objects
(see the [official docs](https://docs.ocsjs.com/docs/other/api)).
**Use `type: "GM_xmlhttpRequest"`** — a plain browser `fetch` is frequently blocked by CORS / CSP / script-manager allow-lists:

```json
[
  {
    "name": "AI 题库（self-hosted）",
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

Where to paste: `用户脚本 (userscripts) → OCS script → Settings → Answering → Question bank config (题库配置)`.
If a cross-origin permission dialog appears on the first request, choose "always allow".

More: [docs/ocs-integration.md](docs/ocs-integration.md) · [docs/troubleshooting.md](docs/troubleshooting.md).

## Repository layout

```
ocs-ai-answerer/
├── worker/                 # Cloudflare Worker + web console
│   ├── src/index.js        # routes: /search /health /last /api/*
│   ├── src/admin.src.html  # console source
│   ├── src/admin.page.js   # generated, committed (works out of the box)
│   ├── scripts/build-page.mjs
│   ├── test-local.mjs      # 38 offline tests, no Cloudflare account needed
│   └── wrangler.toml
├── local/                  # local Node version (zero deps)
│   ├── server.mjs  config.example.json  start.cmd  test-handler.mjs
├── examples/               # copy-paste OCS configs
└── docs/                   # integration and troubleshooting
```

## Web console

| Section | What it does |
| --- | --- |
| Model source | Cloudflare free models or your own OpenAI-compatible API (key stored server-side only) |
| Generation | max_tokens, temperature, answer format (letter / text), second opinion, cache |
| Voting | call several models in parallel, majority wins, ties go to the first entry |
| Prompts | visual editor for System Prompt and User Template (`{{title}}` `{{optionsBlock}}` `{{typeText}}` `{{type}}`) |
| Dry run | run one question with the current settings, see answer / latency / model |
| Install config | generates the AnswererWrapper JSON for the current domain + token |
| Review book | auto-logged answers, ✓/✗ marking, per-subject & per-type error rates, prompt suggestions |

## HTTP API

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/api/<token>/search` | answer a question (used by OCS); also `/search` + `x-access-token` header |
| `GET` | `/health` | health check |
| `GET` | `/last` | last received request (debugging) |
| `GET`/`POST` | `/api/settings` | read / write settings (token required) |
| `POST` | `/api/test` | dry-run one question (token required, bypasses cache) |
| `GET` | `/api/log` | review book entries and stats (token required) |
| `POST` | `/api/log/mark` | mark an entry right/wrong (token required) |
| `POST` | `/api/log/delete` | delete an entry (token required) |
| `POST` | `/api/suggest` | generate prompt suggestions from wrong answers (token required) |

## Development

```bash
cd worker
node test-local.mjs           # 38 tests, fully offline
node scripts/build-page.mjs   # regenerate admin.page.js after editing admin.src.html
```

## Statement

- Built **for the OCS project** (OCS Desktop / OCS userscript), using its public `AnswererWrapper`
  specification. No OCS source code is included. Not affiliated with the OCS team.
- Answers are generated by LLMs and **may be wrong**. Verify them yourself, and follow your school's
  academic-integrity rules and the platform's terms of service.
- Use at your own risk; the authors take no responsibility for consequences of use.

## License

[MIT](LICENSE) © 2026 Thomas Wan
