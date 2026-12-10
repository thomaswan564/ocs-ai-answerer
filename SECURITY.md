# 安全政策 / Security Policy

## 切勿提交密钥

本仓库**不含任何密钥**：

- `ACCESS_TOKEN`、`AI_API_KEY` 请透过 `wrangler secret put` 设定，或只存放于你自己的电脑（不进入 git）；
- 本机版的 `config.json` 已列入 `.gitignore` 排除；
- 范例设定内的网域、token、KV id 全属占位符（`your-worker.example.com`／`YOUR_ACCESS_TOKEN`／`REPLACE_WITH_YOUR_KV_NAMESPACE_ID`）。

如你在仓库内发现任何真实凭证，请立即：

1. 于所属平台**撤销**该凭证（Cloudflare 上执行 `wrangler secret delete`；DeepSeek 等平台则于后台删除 Key）；
2. 开一个 issue（切勿贴出密钥本身）或私下联络维护者。

## 部署时建议开启的安全措施

| 项目 | 建议 |
| --- | --- |
| `ACCESS_TOKEN` | 必须设定，否则任何人都可动用你的额度 |
| `AI_API_KEY` | 只放 secret，不要写进 `wrangler.toml` |
| 自订网域 | 建议只对外开放 Worker 所需的路径；切勿公开控制台截图中的 token |
| 日志 | `/api/log` 会记录题目文字，请注意私隐 |
| 分享设定 | 把题库设定分享给他人前，请将 `ACCESS_TOKEN` 换成占位符 |
