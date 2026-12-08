# 接入 OCS（AnswererWrapper）

OCS 的題庫設定是一個 `AnswererWrapper` 陣列，規格見官方文件：<https://docs.ocsjs.com/docs/other/api> 。

## 貼上位置

`用戶腳本 → 選中 OCS 腳本 → 設定 → 答題 → 題庫設定`，把整個陣列貼上並儲存，然後**重新啟動該瀏覽器**讓設定生效。

## 設定樣本

見 [`examples/`](../examples)：

| 檔案 | 用途 |
| --- | --- |
| `wrapper.gm.json` | 部署於 Worker／自建網域（**建議**） |
| `wrapper.fetch.json` | 同一網址但走瀏覽器 `fetch`（容易被 CORS／CSP 攔截） |
| `wrapper.local.json` | 本機 Node 版（`http://127.0.0.1:8787`） |

## 欄位說明

| 欄位 | 值 | 說明 |
| --- | --- | --- |
| `url` | `https://<網域>/api/<ACCESS_TOKEN>/search` | token 放在**路徑**內，避免部分客戶端清掉 query |
| `method` | `post` | 亦支援 `get`（參數放 query） |
| `contentType` | `json` | 只影響 handler 收到的參數類型 |
| `type` | `GM_xmlhttpRequest` | 經腳本管理器的跨域通道，繞開頁面 CORS／CSP |
| `headers` | `{"Content-Type":"application/json"}` | 若不使用路徑 token，亦可加 `x-access-token` |
| `data` | `title／type／options` = `${title}` `${type}` `${options}` | OCS 官方佔位符 |
| `handler` | 回傳 `[題目, 答案]` | 失敗時回傳 `[提示, undefined]`，OCS 會顯示該提示 |

## 為何建議使用 GM_xmlhttpRequest

| 方式 | 會發生甚麼 |
| --- | --- |
| `fetch` | 受頁面 **CORS** 與 **CSP（connect-src）** 限制，失敗時報 `TypeError: Failed to fetch`，請求根本送不出去 |
| `GM_xmlhttpRequest` | 由腳本管理器代為發送，不受頁面 CSP 限制；跨域網域會彈出一次授權，勾選「總是允許」即可 |

部分腳本管理器（如腳本貓）會檢核腳本元資料的 `@connect`。若 GM 亦被攔截，請在腳本頭部加上：

```
// @connect your-worker.example.com
```

或改用帶 `@connect *` 的「全網域通用版本」腳本。

## 驗證是否接通

1. 以瀏覽器開啟 `https://<網域>/health` → 應回傳 `{"code":1,"ok":true,...}`；
2. 開啟 `https://<網域>/last` → 會顯示**最近一次收到的請求**（以快取保存，約一小時）；
3. 在 OCS 內搜一題：
   - `/last` 出現 `POST /api/<token>/search` → 請求已到達，問題在 OCS 端或回答端；
   - `/last` 仍是舊的 → 請求沒有送出（跨域／白名單／網絡）。

## 答案格式

| 題型 | 回傳 |
| --- | --- |
| 單選／判斷 | 選項字母，如 `B`（`answerFormat=text` 時回選項文字） |
| 多選 | 以 `#` 串接，如 `A#C`（OCS 要求用特殊符號而非陣列） |
| 填空 | 答案文字 |

> 提醒：OCS 以「文字精確比對」為主，字母只屬後備。若發現選項對不上，可於控制台將「答案格式」改為 `text`（回選項原文），命中率最高。

## 關於選項次序調換

OCS 對接的網站常常每次作答都打亂選項。本服務對此已作處理：

- 快取按「答案文字」儲存，而非字母；
- 命中後按**當前選項**重新對應字母；
- 選項措辭微調（`氧氣` → `氧氣（O2）`）採用模糊比對，覆蓋率 ≥60% 才重用；
- 若擔心 OCS 本身也快取了舊字母，可於控制台把「答案格式」改為 `text`，讓腳本按文字比對。

## 圖片題（選用）

OCS 5.0 的「圖片題優化」會把題目／選項內的圖片轉成 base64，並透過
`env.images`（base64 陣列）與 `env.suggestion_title`（圖片換成 `[圖片N]` 的文字）傳給題庫。

本服務支援直接看圖作答，需要在題庫配置的 `data` 內加兩個「欄位解析器」：

`json
"data": {
  "title": "${title}",
  "type": "${type}",
  "options": "${options}",
  "images": { "handler": "return (env) => env.images" },
  "suggestion_title": { "handler": "return (env) => env.suggestion_title" }
}
`

> `images` 是陣列，不能寫成 `"${images}"`（會被轉成字串）；必須用 `handler` 直接取陣列。

可直接用範例檔：
- `examples/wrapper.gm.images.json`（Worker 版）
- `examples/wrapper.local.images.json`（本機版）

### 行為

| 項目 | 說明 |
| --- | --- |
| 圖片數量 | 最多 3 張，每張約 2MB（超過會忽略） |
| Cloudflare 模型 | 自動改用視覺模型 `visionModel`（預設 `@cf/meta/llama-4-scout-17b-16e-instruct`） |
| 外部 API | 可用「外部 API 視覺模型」填寫，例如 `gpt-4o-mini`、`glm-4v-plus`；留空則沿用目前模型 |
| 快取 | 圖片題**不讀也不寫快取**（圖片內容無法用標題比對） |
| 關閉 | 控制台「圖片題」取消勾選後，只按文字作答 |

### 注意

- 必須在 OCS 內開啟「圖片題優化」，否則 `images` 為空。
- 模型必須支援視覺輸入，純文字模型會回「無法解析模型輸出」或忽略圖片。
- 圖片較多時 token 消耗與延遲都會上升。

### 未開啟「圖片題優化」時會怎樣

若 OCS 沒有把圖片轉成 base64，題目文字裡通常只剩圖片網址，例如：

```
【Fill in the Blank】 https://p.ananas.chaoxing.com/star3/origin/xxxx.png
```

本服務會嘗試由伺服器抓那張圖再交給視覺模型，但**部分圖床（例如超星）會封鎖雲端來源**，
抓取失敗時只能按文字作答（會回「題目圖片無法訪問」）。所以：

> **要穩定支援圖片題，請在 OCS 開啟「圖片題優化」**，讓瀏覽器直接把圖片轉成 base64 傳過來。

### 建議設定

1. OCS → 設定 → 答題 → 勾選「圖片題優化」
2. 題庫配置用 `examples/wrapper.gm.images.json`（或控制台「複製帶圖片的題庫配置」）
3. 控制台「圖片題」保持開啟

### 實測

| 情境 | 結果 |
| --- | --- |
| 直接傳 base64 圖片 | ✅ 看圖作答（紅／綠／紫／橙都答對） |
| 文字只有一般圖床網址 | ✅ 伺服器抓圖後作答 |
| 文字只有超星網址 | ⚠️ 403，需改用 OCS 圖片題優化 |