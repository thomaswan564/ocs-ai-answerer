# 本機 Node 版（零依賴）

為 **OCS 網課助手** 提供問答服務的本機小服務：OCS 把題目送往本機 127.0.0.1，服務呼叫大型模型後按 OCS 的格式回傳答案。

## 快速開始

```bash
cp config.example.json config.json    # 填寫 apiKey（或先將 provider 設為 mock 試跑）
node server.mjs
```

Windows 亦可直接雙擊 `start.cmd`（首次會自動複製設定並提示你填寫）。

啟動後：

- 控制台：<http://127.0.0.1:8787/>（會自動開啟瀏覽器）
- 健康檢查：<http://127.0.0.1:8787/health>
- 單題測試：

```bash
curl -X POST http://127.0.0.1:8787/search -H "Content-Type: application/json" \
  -d '{"title":"1+1=?","type":"single","options":"A. 1\nB. 2\nC. 3"}'
```

## 接入 OCS

將 `examples/wrapper.local.json` 內的設定貼到 OCS 的題庫設定（用戶腳本 → OCS 腳本 → 設定 → 答題 → 題庫設定）。

> 由於頁面為 https，直接以 `fetch` 請求 `http://127.0.0.1` 可能被混合內容攔截，建議使用 `type: "GM_xmlhttpRequest"`。

## 設定項

| 欄位 | 說明 |
| --- | --- |
| `provider` | `deepseek`／`mock`（離線假資料，用於驗證鏈路） |
| `baseURL`／`model` | OpenAI 相容介面網址與模型 |
| `apiKey` | 你的密鑰（亦可使用環境變數 `AI_API_KEY`） |
| `answerFormat` | `letter`（回字母）或 `text`（回選項文字） |
| `port` | 連接埠，預設 8787 |
| `cache` | 同題快取，避免重複扣費 |

## 檔案

| 檔案 | 說明 |
| --- | --- |
| `server.mjs` | 服務本體（零依賴，Node 18+） |
| `config.example.json` | 設定範本 |
| `test-handler.mjs` | 驗證 OCS 的 handler 能否正確解析回傳 |
