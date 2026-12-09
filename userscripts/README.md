# OCS 音頻橋接（userscript）

## 為甚麼需要它

OCS 的題庫接口（`AnswererWrapper`）只會傳：

```
title / options / type / images / suggestion_title / suggestion_options
```

**沒有 audio**。所以頁面上 `<audio>` 裡的聽力音頻，題庫永遠拿不到。

這支腳本負責「補一刀」：把音頻網址以文字形式塞進題目，OCS 抓題目時就會一起送出，
題庫收到 `音頻 https://...mp3` 就會自動抓取、用 Whisper（或你的 OpenAI）轉錄再作答。

## 安裝

### 方法 A：Tampermonkey／腳本貓（推薦）

1. 在 OCS 使用的瀏覽器安裝 Tampermonkey（或腳本貓）
2. 新增腳本 → 貼上 `ocs-audio-bridge.user.js` 全文 → 儲存
3. 重新整理網課頁面

### 方法 B：OCS 自訂腳本

OCS 支援貼上自訂腳本時，把上面檔案的**程式碼部分**（`// ==UserScript==` 區塊可保留）貼進去即可。

## 用法

- 進入聽力題頁面 → **先按一下播放**（讓 `<audio>` 有 src）
- 腳本會自動把 `音頻 https://...` 補進題目（隱形，不影響閱讀）
- 若沒生效：把滑鼠移到題目上，按 **Alt + A** 手動注入
- 再讓 OCS 開始答題

## 驗證

1. 答題後打開 `https://你的題庫網域/last`
2. 看 `title` 有沒有出現 `音頻 https://....mp3`
   - 有 → 題庫會自動轉錄
   - 沒有 → 腳本沒注入成功（換選擇器或按 Alt+A）

## 限制

| 情況 | 結果 |
| --- | --- |
| 音頻在 `<audio src>` / `<source src>` | ✅ 可抓 |
| 音頻在跨域 iframe 裡 | ❌ 讀不到（瀏覽器同源限制） |
| 音頻要登入／防盜鏈 | ⚠️ 網址抓得到，但題庫（Cloudflare）可能 403 |
| 音頻由 JS 動態設定 | ✅ 腳本有攔 `Audio` 與 `play()` |
| 頁面切題（SPA） | ✅ 每 4 秒重試 |

## 自訂

腳本頂部 `CONFIG`：

- `titleSelectors`：題目容器選擇器（不同平台可自行加）
- `hidden`：是否隱形注入
- `debug`：Console 會印出注入過程

## 只有圖片的題目

OCS 在題目文字為空時會直接報 題目為空，請查看題目是否為空，或者忽略此題，此時答題流程根本不會開始。
腳本偵測到「題目容器沒有文字、但有圖片」時，會補上隱形佔位文字 【圖片題】請看圖作答，讓 OCS 繼續送出題目（圖片本身仍由 OCS 的圖片題優化轉成 base64）。
