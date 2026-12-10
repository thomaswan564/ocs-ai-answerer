# OCS 音频桥接（userscript）

## 为甚么需要它

OCS 的题库接口（`AnswererWrapper`）只会传：

```
title / options / type / images / suggestion_title / suggestion_options
```

**没有 audio**。所以页面上 `<audio>` 里的听力音频，题库永远拿不到。

这支脚本负责「补一刀」：把音频网址以文字形式塞进题目，OCS 抓题目时就会一起送出，
题库收到 `音频 https://...mp3` 就会自动抓取、用 Whisper（或你的 OpenAI）转录再作答。

## 安装

### 方法 A：Tampermonkey／脚本猫（推荐）

1. 在 OCS 使用的浏览器安装 Tampermonkey（或脚本猫）
2. 新增脚本 → 贴上 `ocs-audio-bridge.user.js` 全文 → 储存
3. 重新整理网课页面

### 方法 B：OCS 自订脚本

OCS 支援贴上自订脚本时，把上面档案的**程式码部分**（`// ==UserScript==` 区块可保留）贴进去即可。

## 用法

- 进入听力题页面 → **先按一下播放**（让 `<audio>` 有 src）
- 脚本会自动把 `音频 https://...` 补进题目（隐形，不影响阅读）
- 若没生效：把滑鼠移到题目上，按 **Alt + A** 手动注入
- 再让 OCS 开始答题

## 验证

1. 答题后打开 `https://你的题库网域/last`
2. 看 `title` 有没有出现 `音频 https://....mp3`
   - 有 → 题库会自动转录
   - 没有 → 脚本没注入成功（换选择器或按 Alt+A）

## 限制

| 情况 | 结果 |
| --- | --- |
| 音频在 `<audio src>` / `<source src>` | ✅ 可抓 |
| 音频在跨域 iframe 里 | ❌ 读不到（浏览器同源限制） |
| 音频要登入／防盗链 | ⚠️ 网址抓得到，但题库（Cloudflare）可能 403 |
| 音频由 JS 动态设定 | ✅ 脚本有拦 `Audio` 与 `play()` |
| 页面切题（SPA） | ✅ 每 4 秒重试 |

## 自订

脚本顶部 `CONFIG`：

- `titleSelectors`：题目容器选择器（不同平台可自行加）
- `hidden`：是否隐形注入
- `debug`：Console 会印出注入过程

## 只有图片的题目

OCS 在题目文字为空时会直接报 题目为空，请查看题目是否为空，或者忽略此题，此时答题流程根本不会开始。
脚本侦测到「题目容器没有文字、但有图片」时，会补上隐形占位文字 【图片题】请看图作答，让 OCS 继续送出题目（图片本身仍由 OCS 的图片题优化转成 base64）。
