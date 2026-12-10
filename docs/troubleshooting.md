# 疑难排解指南

## 1. `TypeError: Failed to fetch`

**含意**：请求在浏览器层面已经送不出去（并非伺服器端报错）。

请按次序检查：

| 检查 | 处理 |
| --- | --- |
| 题库设定的 `type` 是否为 `fetch` | 改为 `GM_xmlhttpRequest`（见 `examples/wrapper.gm.json`） |
| 首次 GM 请求有否弹出授权 | 弹窗时勾选「总是允许」 |
| 脚本管理器是否限制网域 | 脚本头部加 `// @connect 你的网域`，或改用带 `@connect *` 的通用版脚本 |
| 网域／凭证是否正常 | 以浏览器直接开启 `https://<网域>/health`，能显示 JSON 即属正常 |
| OCS 近期是否更新过脚本 | 更新会重设题库设定，重新贴上一次 |

要判断请求究竟有否到达伺服器：开启 `https://<网域>/last`。

- 有纪录 → 请求已到达，问题在回传内容或 OCS 解析；
- 没有纪录 → 请求被浏览器／脚本拦截于本机。

## 2. 回传 `401 ACCESS_TOKEN 校验失败`

- 设定内的 URL 应为 `.../api/<ACCESS_TOKEN>/search`，token 不可遗漏；
- 或在 `headers` 内加上 `"x-access-token": "<ACCESS_TOKEN>"`。

## 3. 回传 `题目为空：没收到 title 参数`

`data` 内必须使用 OCS 的占位符：

```json
"data": { "title": "${title}", "type": "${type}", "options": "${options}" }
```

## 4. 回传 `AI 题库出错：AI 介面 401 / 402 / 429`

- 401：API Key 错误或已过期 → 于控制台重新填写；
- 402：余额不足 → 充值，或切回 Cloudflare 免费模型；
- 429：限流 → 降低频率，或开启快取。

## 5. 答案经常不对

1. 于控制台「试答」同一题，观察模型给出的 `reason` 是否合理；
2. 改用更强的模型（如 `@cf/qwen/qwen3.8-27b`、`gpt-oss-120b`）；
3. 在 System Prompt 内补充约束（例如「按教材原文表述判断」「多选题必须列出全部正确项」）；
4. 用「错题簿」标出错题 → 点「根据错题产生提示词建议」→ 追加至 System Prompt。

## 6. 某些题完全没有答案

已内建三层后备（强制重问 → 预设选项 → 填空占位），正常情况下不应再出现空答案。
若仍见到空白，请检查 `/last` 与 `/api/log`，确认 `code` 是否为 0（网络／额度问题）。

## 7. 答案仍是旧的／换模型没生效

- 快取键包含「题目 + 题型 + 设定指纹」，改模型或提示词会自动失效；
- 若仍有怀疑，可于控制台在提示词末尾加一个空格再储存（触发指纹变化），或更换 `ANSWER_FORMAT`。

## 8. 想清空统计／纪录

```bash
# Worker 版
wrangler kv key delete log --namespace-id=<你的 KV id> --remote

# 本机版
rm cache.json
```

控制台亦设有「KV 用量 · 清理」，可一键清空答题纪录、`last` 快照或全部资料。

## 9. 本机版被浏览器拦截

页面为 `https`，请求 `http://127.0.0.1` 属于混合内容：

- 使用 `type: "GM_xmlhttpRequest"`；
- 或为本机服务配置内网 https（反向代理）。

## 10. 查看日志

```bash
wrangler tail          # Worker 即时日志
```

本机版可直接查看 `start.cmd` 的那个黑窗，或 `server.mjs` 的输出。
