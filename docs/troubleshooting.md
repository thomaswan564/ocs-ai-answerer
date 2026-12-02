# 排错指南

## 1. `TypeError: Failed to fetch`

**含义**：浏览器层面请求就没发出去（不是服务端报错）。

按顺序检查：

| 检查 | 处理 |
| --- | --- |
| 题库配置的 `type` 是不是 `fetch` | 改成 `GM_xmlhttpRequest`（见 `examples/wrapper.gm.json`） |
| 首次 GM 请求是否弹过授权 | 弹窗时勾「总是允许」 |
| 脚本管理器是否限制域名 | 脚本头部加 `// @connect 你的域名`，或用带 `@connect *` 的通用版脚本 |
| 域名/证书是否正常 | 浏览器直接打开 `https://<域名>/health`，能出 JSON 就正常 |
| OCS 最近是否更新过脚本 | 更新会重置题库配置，重新粘贴一次 |

判断请求到底有没有到服务器：打开 `https://<域名>/last`。

- 有记录 → 请求到了，问题在返回内容或 OCS 解析；
- 没有记录 → 请求被浏览器/脚本拦在本地。

## 2. 返回 `401 ACCESS_TOKEN 校验失败`

- 配置里的 URL 应该是 `.../api/<ACCESS_TOKEN>/search`，token 不能漏；
- 或者在 `headers` 里加 `"x-access-token": "<ACCESS_TOKEN>"`。

## 3. 返回 `题目为空：没收到 title 参数`

`data` 里必须用 OCS 的占位符：

```json
"data": { "title": "${title}", "type": "${type}", "options": "${options}" }
```

## 4. 返回 `AI 题库出错：AI 接口 401 / 402 / 429`

- 401：API Key 错或过期 → 控制台重新填；
- 402：余额不足 → 充值或切回 Cloudflare 免费模型；
- 429：限流 → 降低频率，或开启缓存。

## 5. 答案经常不对

1. 控制台「试答」同一题，看模型给出的 `reason` 是否合理；
2. 换更强的模型（如 `@cf/qwen/qwen3.8-27b`、`gpt-oss-120b`）；
3. 在 System Prompt 里补充约束（例如「按教材原文表述判断」「多选题必须列出全部正确项」）；
4. 用「错题本」标出错题 → 点「根据错题生成提示词建议」→ 追加到 System Prompt。

## 6. 某些题完全没有答案

已内置三层保底（强制重问 → 默认选项 → 填空占位），正常情况下不会再出现空答案。
若仍看到空，检查 `/last` 与 `/api/log`，确认 `code` 是否为 0（网络/额度问题）。

## 7. 答案是旧的 / 换模型没生效

- 缓存键包含「题目 + 题型 + 设置指纹」，改模型或提示词会自动失效；
- 仍怀疑时，可在控制台把提示词末尾加一个空格再保存（触发指纹变化），或换一个 `ANSWER_FORMAT`。

## 8. 想清空统计 / 记录

```bash
# Worker 版
wrangler kv key delete log --namespace-id=<你的 KV id> --remote

# 本地版
rm cache.json
```

## 9. 本地版被浏览器拦截

页面是 `https`，请求 `http://127.0.0.1` 属于混合内容：

- 用 `type: "GM_xmlhttpRequest"`；
- 或给本地服务配个内网 https（反代）。

## 10. 看日志

```bash
wrangler tail          # Worker 实时日志
```

本地版直接看 `start.cmd` 那个黑窗，或 `server.mjs` 的输出。
