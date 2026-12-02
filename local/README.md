# 本地 Node 版（零依赖）

为 **OCS 网课助手** 提供问答服务的本地小服务：OCS 把题目发到本机 127.0.0.1，服务调用大模型后按 OCS 的格式返回答案。

## 快速开始

`ash
cp config.example.json config.json    # 填 apiKey（或先设 provider 为 mock 试跑）
node server.mjs
`

Windows 也可直接双击 start.cmd（首次会自动复制配置并提示你填写）。

启动后：

- 健康检查：http://127.0.0.1:8787/health
- 单题测试：

`ash
curl -X POST http://127.0.0.1:8787/search -H "Content-Type: application/json" \
  -d "{\"title\":\"1+1=?\",\"type\":\"single\",\"options\":\"A. 1\nB. 2\nC. 3\"}"
`

## 接进 OCS

把 examples/wrapper.local.json 里的配置粘到 OCS 的题库配置（用户脚本 → OCS 脚本 → 设置 → 答题 → 题库配置）。

> 因为页面是 https，直接 etch 到 http://127.0.0.1 可能被混合内容拦截，建议用 	ype: "GM_xmlhttpRequest"。

## 配置项

| 字段 | 说明 |
| --- | --- |
| provider | deepseek / mock（离线假数据，用于验证链路） |
| aseURL / model | OpenAI 兼容接口地址与模型 |
| piKey | 你的密钥（也可用环境变量 AI_API_KEY） |
| nswerFormat | letter（回字母）或 	ext（回选项文字） |
| port | 端口，默认 8787 |
| cache | 同题缓存，避免重复扣费 |

## 文件

| 文件 | 说明 |
| --- | --- |
| server.mjs | 服务本体（零依赖，Node 18+） |
| config.example.json | 配置模板 |
| 	est-handler.mjs | 验证 OCS 的 handler 能否正确解析返回 |