# Worker 版（Cloudflare）

為 **OCS 網課助手** 提供問答服務的 Cloudflare Worker：`/search` 接收 OCS 傳來的題目，呼叫 Workers AI 或你自己的 API，回傳 OCS 所需的答案格式。

## 部署

```bash
npm install -g wrangler            # 或使用 npx wrangler@4
wrangler login

wrangler kv namespace create OCS_SETTINGS   # 記下輸出的 id
# 將 id 填入 wrangler.toml
wrangler secret put ACCESS_TOKEN            # 自訂存取密碼（強烈建議）
wrangler deploy
```

部署完成後：

- 控制台：`https://<你的網域>/?token=<ACCESS_TOKEN>`
- 健康檢查：`https://<你的網域>/health`

## 本機開發

```bash
node test-local.mjs      # 57 項邏輯測試（不連網、毋須 Cloudflare 帳號）
wrangler dev             # 於本機啟動 Worker（Workers AI 在本機為模擬）
```

## 修改控制台頁面

控制台頁面的原始檔為 `src/admin.src.html`，Worker 實際引用的是產生出來的 `src/admin.page.js`：

```bash
node scripts/build-page.mjs
```

## 主要檔案

| 檔案 | 說明 |
| --- | --- |
| `src/index.js` | Worker 全部邏輯：路由、設定、模型呼叫、快取、答題紀錄 |
| `src/admin.src.html` | 控制台頁面（含題庫設定產生、錯題簿、試答、KV 用量） |
| `test-local.mjs` | 純本機測試，涵蓋路由／鑑權／快取／選項亂序／投票／錯題簿／後備答案 |
| `wrangler.toml` | 路由、AI 綁定、KV、預設參數、定時清理 |

## 環境變數

| 變數 | 說明 |
| --- | --- |
| `ACCESS_TOKEN`（secret） | 存取密碼；所有寫入操作及 `/api/<token>/search` 均須帶上 |
| `AI_API_KEY`（secret，可選） | 填寫後優先使用 `AI_BASE_URL` 的外部 API |
| `AI_BASE_URL`／`AI_MODEL` | 外部 OpenAI 相容介面 |
| `CF_MODEL`／`CF_MODEL_FALLBACK`／`CF_MODEL_2`／`CF_MODEL_3` | Workers AI 模型 |
| `ANSWER_FORMAT` | `letter`（回字母）或 `text`（回選項文字） |
| `MAX_TOKENS`／`CONSENSUS`／`CONSENSUS_THRESHOLD` | 生成參數 |
| `CF_ACCOUNT_ID`／`CF_ANALYTICS_TOKEN`（可選） | 用於查詢 Workers AI 當日 Neurons 用量 |

> 以上僅為預設值；於控制台儲存設定後會寫入 KV 並優先生效。
