# Security Policy

## 不要提交密钥

本仓库**不包含任何密钥**：

- `ACCESS_TOKEN`、`AI_API_KEY` 请通过 `wrangler secret put` 设置，或只存在于你本机（不进 git）；
- 本地版的 `config.json` 已在 `.gitignore` 中排除；
- 示例配置里的域名、token、KV id 都是占位符（`your-worker.example.com` / `YOUR_ACCESS_TOKEN` / `REPLACE_WITH_YOUR_KV_NAMESPACE_ID`）。

如果你在仓库里发现任何真实凭据，请立刻：

1. 在对应平台**吊销**该凭据（Cloudflare 上 `wrangler secret delete`，DeepSeek 等平台后台删除 Key）；
2. 开一个 issue（不要贴出密钥本身）或私信维护者。

## 部署时建议开启的安全措施

| 项 | 建议 |
| --- | --- |
| `ACCESS_TOKEN` | 必须设置，否则任何人都能用你的额度 |
| `AI_API_KEY` | 只放 secret，不要写进 `wrangler.toml` |
| 自定义域名 | 建议只暴露 Worker 需要的路径；不要公开控制台截图中的 token |
| 日志 | `/api/log` 会记录题目文本，注意隐私 |
| 分享配置 | 分享题库配置给别人前，把 `ACCESS_TOKEN` 换成占位符 |
