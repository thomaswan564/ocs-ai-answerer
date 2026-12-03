# 聲明 / NOTICE

## 為 OCS 開發

本專案 **ocs-ai-answerer** 是專門為 **OCS 網課助手（OCS Desktop／OCS 用戶腳本）** 開發的第三方 AI 題庫實作。

- 依循 OCS 公開的 AnswererWrapper 題庫設定規格（<https://docs.ocsjs.com/docs/other/api>）；
- 目標平台：OCS Desktop（Electron）及其內建的油猴／腳本貓環境；
- 與 OCS 官方團隊**並無隸屬、授權或贊助關係**，屬社群擴充專案；
- 專案內不含 OCS 任何原始碼，僅透過其公開設定介面進行對接。

## 第三方元件

| 元件 | 用途 | 授權 |
| --- | --- | --- |
| Cloudflare Workers／Workers AI | 服務託管與免費模型 | Cloudflare 服務條款 |
| DeepSeek／OpenAI 等 API | 可選的模型來源 | 各自服務條款 |

本倉庫不含上述服務的密鑰；密鑰須由使用者自行設定（Worker secret／本機 `config.json`）。

## 免責

AI 生成的答案不保證正確。使用者應自行核對，並遵守所屬學校的學術規範及網課平台的服務條款。
