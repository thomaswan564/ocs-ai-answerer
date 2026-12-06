# 安全政策 / Security Policy

## 切勿提交密鑰

本倉庫**不含任何密鑰**：

- `ACCESS_TOKEN`、`AI_API_KEY` 請透過 `wrangler secret put` 設定，或只存放於你自己的電腦（不進入 git）；
- 本機版的 `config.json` 已列入 `.gitignore` 排除；
- 範例設定內的網域、token、KV id 全屬佔位符（`your-worker.example.com`／`YOUR_ACCESS_TOKEN`／`REPLACE_WITH_YOUR_KV_NAMESPACE_ID`）。

如你在倉庫內發現任何真實憑證，請立即：

1. 於所屬平台**撤銷**該憑證（Cloudflare 上執行 `wrangler secret delete`；DeepSeek 等平台則於後台刪除 Key）；
2. 開一個 issue（切勿貼出密鑰本身）或私下聯絡維護者。

## 部署時建議開啟的安全措施

| 項目 | 建議 |
| --- | --- |
| `ACCESS_TOKEN` | 必須設定，否則任何人都可動用你的額度 |
| `AI_API_KEY` | 只放 secret，不要寫進 `wrangler.toml` |
| 自訂網域 | 建議只對外開放 Worker 所需的路径；切勿公開控制台截圖中的 token |
| 日誌 | `/api/log` 會記錄題目文字，請注意私隱 |
| 分享設定 | 把題庫設定分享給他人前，請將 `ACCESS_TOKEN` 換成佔位符 |
