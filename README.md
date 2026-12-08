# OCS AI 題庫（ocs-ai-answerer）

**繁體中文** | [English](README.en.md)

> **為 [OCS 網課助手](https://ocsjs.com) 開發的第三方 AI 題庫**，依循 OCS 的 `AnswererWrapper` 題庫設定規格。
> 與 OCS 官方並無隸屬關係，僅屬社群擴充。

把「每一題都問 AI」做成一個可自行架設的題庫：支援 Cloudflare Worker（免開機）與本機 Node 兩種部署方式，
內建網頁控制台（選擇模型／修改提示詞／填寫自家 API Key／錯題簿），一行設定即可接入 OCS。

```
OCS 腳本（網課頁面）
   │  POST /api/<token>/search  { title, type, options }
   ▼
┌─────────────────────────────┐
│  Worker／本機 Node 服務      │
│  ├─ 提示詞組裝              │
│  ├─ 模型呼叫（CF／DeepSeek） │
│  ├─ 答案正規化 + 語意快取    │
│  └─ 答題紀錄／錯題簿         │
└─────────────┬───────────────┘
              │ HTTPS
              ▼
   Cloudflare Workers AI / DeepSeek / OpenAI / Ollama ...
              │
              ▼
   {"code":1,"answer":"B"}  →  handler  →  [題目, 答案]
```

## 下載（v1.0.7）

想省點功夫？直接下載壓縮檔，解壓即用：

| 版本 | 適合對象 | 附件 |
| --- | --- | --- |
| **本機版（Windows x64）** | 雙擊 exe 即可使用，瀏覽器控制台，電腦須保持開機 | `ocs-ai-answerer-local-v1.0.7-win-x64.zip` |
| **Worker 版（免開機）** | 在 Cloudflare 網頁貼上一次，24 小時運作 | `ocs-ai-answerer-worker-v1.0.7.zip` |

下載網址：<https://github.com/thomaswan564/ocs-ai-answerer/releases>

- 本機版壓縮檔已內附 `node.exe`，**毋須另行安裝 Node**；雙擊 `OCS-AI-Answerer.exe` 即可。
- Worker 版壓縮檔內含**單一檔案** `ocs-ai-answerer.worker.js` 及圖文步驟，於 Cloudflare Dashboard 貼上 → Deploy → 開啟控制台。

## 特色

- **兩種部署**：Cloudflare Worker（免費額度、免開機）或本機 Node（零依賴，雙擊即跑）。
- **雙模型通道**：預設使用 Cloudflare Workers AI（免費額度，毋須 API Key）；亦可填寫自家的 OpenAI 相容 API（DeepSeek／OpenAI／硅基流動／本機 Ollama）。
- **網頁控制台**：選擇模型、修改提示詞、調整參數、試答、一鍵複製題庫設定、錯題簿統計。
- **圖片題**：OCS 開啟「圖片題優化」後，圖片會交給視覺模型看圖作答（最多 3 張，不寫入快取）。
- **答案格式配合 OCS**：單選回字母、多選自動以 `#` 串接、填空題回文字；亦可切換為「回選項原文」，配合 OCS 以文字精確比對的機制。
- **選項次序調換／措辭微調**：快取按「答案文字」儲存，選項換位、`氧氣` → `氧氣（O2）` 均能正確對應。
- **絕不交白卷**：模型交白卷時強制重問一次，仍然失敗則給予後備答案並加以標註。
- **多模型投票**（可選）：並行呼叫多個模型，以多數決。
- **錯題簿**：自動記錄每題答案，手動標記對錯後按「學科／題型」統計錯誤率，並可產生提示詞改良建議。

## 快速開始

### 方法一：Cloudflare Worker（推薦，免開機）

```bash
cd worker
npm install -g wrangler        # 或直接使用 npx wrangler@4
wrangler login

# 建立 KV，用以儲存設定與錯題簿
wrangler kv namespace create OCS_SETTINGS
# 將輸出的 id 填入 wrangler.toml 的 kv_namespaces.id

# 設定存取密碼（強烈建議）
wrangler secret put ACCESS_TOKEN

wrangler deploy
```

部署後開啟 `https://<你的網域或 workers.dev>/?token=<ACCESS_TOKEN>` 進入控制台，
在「題庫設定」卡片中選擇 **GM_xmlhttpRequest** → 複製 → 貼上至 OCS。詳見 [docs/ocs-integration.md](docs/ocs-integration.md)。

### 方法二：本機 Node（零依賴，Node 18+）

```bash
cd local
cp config.example.json config.json   # 填寫 apiKey（亦可先以 "provider": "mock" 試跑）
node server.mjs
```

將 `local/wrapper.local.json` 內的網址貼進 OCS 題庫設定即可。

## 在 OCS 中設定（關鍵）

OCS 的題庫設定是一個 `AnswererWrapper` 陣列，**建議使用 `type: "GM_xmlhttpRequest"`**（瀏覽器 `fetch` 常被 CORS／CSP／腳本白名單攔截）：

```json
[
  {
    "name": "AI 題庫（自建）",
    "homepage": "https://your-worker.example.com/health",
    "url": "https://your-worker.example.com/api/YOUR_ACCESS_TOKEN/search",
    "method": "post",
    "contentType": "json",
    "type": "GM_xmlhttpRequest",
    "headers": { "Content-Type": "application/json" },
    "data": { "title": "${title}", "type": "${type}", "options": "${options}" },
    "handler": "return (res) => { if (typeof res === 'string') { try { res = JSON.parse(res); } catch (e) { return ['AI題庫回傳非 JSON：' + String(res).slice(0, 80), undefined]; } } if (!res) return undefined; if (res.code === 1 && res.answer) return [res.question || undefined, res.answer]; return [res.msg || 'AI 題庫請求失敗', undefined]; };"
  }
]
```

貼上位置：`用戶腳本 → OCS 腳本 → 設定 → 答題 → 題庫設定`。
首次請求若彈出「是否允許跨域」，請勾選「總是允許」。

完整說明與疑難排解見 [docs/ocs-integration.md](docs/ocs-integration.md) 及 [docs/troubleshooting.md](docs/troubleshooting.md)。

## 目錄結構

```
ocs-ai-answerer/
├── worker/                 # Cloudflare Worker（含網頁控制台）
│   ├── src/index.js        # Worker 入口：/search /health /last /api/*
│   ├── src/admin.src.html  # 控制台頁面原始檔
│   ├── src/admin.page.js   # 由 admin.src.html 產生（已提交，開箱可用）
│   ├── scripts/build-page.mjs
│   ├── test-local.mjs      # 57 項純本機邏輯測試（毋須帳號）
│   └── wrangler.toml
├── local/                  # 本機 Node 版本（零依賴）
│   ├── server.mjs
│   ├── config.example.json
│   ├── start.cmd
│   └── test-handler.mjs
├── examples/               # 可直接貼上的題庫設定樣本
└── docs/                   # 接入與疑難排解文件
```

## 控制台功能

| 區塊 | 功能 |
| --- | --- |
| 模型來源 | Cloudflare 免費模型／自家 OpenAI 相容 API（含 Key 輸入，僅存於伺服器端） |
| 生成參數 | max_tokens、temperature、答案格式（字母／文字）、二次確認、快取開關 |
| 多模型投票 | 並行呼叫多個模型，以多數決；同票取首個 |
| 提示詞 | 視覺化編輯 System Prompt 與 User Template（`{{title}}` `{{optionsBlock}}` `{{typeText}}` `{{type}}`） |
| 試答 | 以現行設定跑一題，即時顯示答案、耗時、所用模型 |
| 題庫設定 | 按目前網域及 token 自動產生可複製的 AnswererWrapper JSON |
| KV 用量 · 清理 | 顯示今日寫入、儲存用量，可一鍵清理並設定自動清理 |
| Workers AI 免費額度 | 顯示今日已用／剩餘 Neurons（須填 Cloudflare 帳號 ID 與 Analytics Token） |
| 答題紀錄／錯題簿 | 自動記錄、手動標 ✓/✗、按學科／題型統計錯誤率、產生提示詞建議 |

## 介面

| 方法 | 路徑 | 說明 |
| --- | --- | --- |
| `POST` | `/api/<token>/search` | 搜題（由 OCS 呼叫）；亦支援 `/search` 加 `x-access-token` 標頭 |
| `GET` | `/health` | 健康檢查 |
| `GET` | `/last` | 最近一次收到的請求（疑難排解用） |
| `GET` | `/api/settings` | 讀取設定（需 token） |
| `POST` | `/api/settings` | 儲存設定（需 token） |
| `POST` | `/api/test` | 試答一題（需 token，不經快取） |
| `GET` | `/api/log` | 答題紀錄與統計（需 token） |
| `POST` | `/api/log/mark` | 標記對錯（需 token） |
| `POST` | `/api/log/delete` | 刪除一筆紀錄（需 token） |
| `POST` | `/api/suggest` | 依錯題產生提示詞建議（需 token） |
| `GET` | `/api/kv/stats` | KV 用量統計（需 token） |
| `POST` | `/api/kv/clear` | 清理 KV 紀錄或快照（需 token） |
| `GET` | `/api/ai/usage` | Workers AI 今日用量與剩餘額度（需 token） |

## 開發與測試

```bash
cd worker
node test-local.mjs           # 57 項測試，全部在本機執行，不連網
node scripts/build-page.mjs   # 修改 admin.src.html 後重新產生 admin.page.js
```

## 聲明

- 本專案是**為 OCS 網課助手開發的第三方題庫實作**，採用 OCS 公開的 `AnswererWrapper` 規格；
  與 OCS 官方（[ocsjs.com](https://ocsjs.com) / [github.com/ocsjs](https://github.com/ocsjs)）並無隸屬或授權關係。
- 題庫內容由你所選的大型語言模型生成，**準確性無法保證**，請自行核對；並請遵守所屬學校的學術規範與平台條款。
- 因使用本工具而產生的一切後果，由使用者自行承擔。

## 授權

[MIT](LICENSE) © 2026 Thomas Wan
