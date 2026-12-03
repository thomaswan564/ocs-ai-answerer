# 疑難排解指南

## 1. `TypeError: Failed to fetch`

**含意**：請求在瀏覽器層面已經送不出去（並非伺服器端報錯）。

請按次序檢查：

| 檢查 | 處理 |
| --- | --- |
| 題庫設定的 `type` 是否為 `fetch` | 改為 `GM_xmlhttpRequest`（見 `examples/wrapper.gm.json`） |
| 首次 GM 請求有否彈出授權 | 彈窗時勾選「總是允許」 |
| 腳本管理器是否限制網域 | 腳本頭部加 `// @connect 你的網域`，或改用帶 `@connect *` 的通用版腳本 |
| 網域／憑證是否正常 | 以瀏覽器直接開啟 `https://<網域>/health`，能顯示 JSON 即屬正常 |
| OCS 近期是否更新過腳本 | 更新會重設題庫設定，重新貼上一次 |

要判斷請求究竟有否到達伺服器：開啟 `https://<網域>/last`。

- 有紀錄 → 請求已到達，問題在回傳內容或 OCS 解析；
- 沒有紀錄 → 請求被瀏覽器／腳本攔截於本機。

## 2. 回傳 `401 ACCESS_TOKEN 校驗失敗`

- 設定內的 URL 應為 `.../api/<ACCESS_TOKEN>/search`，token 不可遺漏；
- 或在 `headers` 內加上 `"x-access-token": "<ACCESS_TOKEN>"`。

## 3. 回傳 `題目為空：沒收到 title 參數`

`data` 內必須使用 OCS 的佔位符：

```json
"data": { "title": "${title}", "type": "${type}", "options": "${options}" }
```

## 4. 回傳 `AI 題庫出錯：AI 介面 401 / 402 / 429`

- 401：API Key 錯誤或已過期 → 於控制台重新填寫；
- 402：餘額不足 → 充值，或切回 Cloudflare 免費模型；
- 429：限流 → 降低頻率，或開啟快取。

## 5. 答案經常不對

1. 於控制台「試答」同一題，觀察模型給出的 `reason` 是否合理；
2. 改用更強的模型（如 `@cf/qwen/qwen3.8-27b`、`gpt-oss-120b`）；
3. 在 System Prompt 內補充約束（例如「按教材原文表述判斷」「多選題必須列出全部正確項」）；
4. 用「錯題簿」標出錯題 → 點「根據錯題產生提示詞建議」→ 追加至 System Prompt。

## 6. 某些題完全沒有答案

已內建三層後備（強制重問 → 預設選項 → 填空佔位），正常情況下不應再出現空答案。
若仍見到空白，請檢查 `/last` 與 `/api/log`，確認 `code` 是否為 0（網絡／額度問題）。

## 7. 答案仍是舊的／換模型沒生效

- 快取鍵包含「題目 + 題型 + 設定指紋」，改模型或提示詞會自動失效；
- 若仍有懷疑，可於控制台在提示詞末尾加一個空格再儲存（觸發指紋變化），或更換 `ANSWER_FORMAT`。

## 8. 想清空統計／紀錄

```bash
# Worker 版
wrangler kv key delete log --namespace-id=<你的 KV id> --remote

# 本機版
rm cache.json
```

控制台亦設有「KV 用量 · 清理」，可一鍵清空答題紀錄、`last` 快照或全部資料。

## 9. 本機版被瀏覽器攔截

頁面為 `https`，請求 `http://127.0.0.1` 屬於混合內容：

- 使用 `type: "GM_xmlhttpRequest"`；
- 或為本機服務配置內網 https（反向代理）。

## 10. 查看日誌

```bash
wrangler tail          # Worker 即時日誌
```

本機版可直接查看 `start.cmd` 的那個黑窗，或 `server.mjs` 的輸出。
