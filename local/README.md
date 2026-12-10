# 本机 Node 版（零依赖）

为 **OCS 网课助手** 提供问答服务的本机小服务：OCS 把题目送往本机 127.0.0.1，服务呼叫大型模型后按 OCS 的格式回传答案。

## 快速开始

```bash
cp config.example.json config.json    # 填写 apiKey（或先将 provider 设为 mock 试跑）
node server.mjs
```

Windows 亦可直接双击 `start.cmd`（首次会自动复制设定并提示你填写）。

启动后：

- 控制台：<http://127.0.0.1:8787/>（会自动开启浏览器）
- 健康检查：<http://127.0.0.1:8787/health>
- 单题测试：

```bash
curl -X POST http://127.0.0.1:8787/search -H "Content-Type: application/json" \
  -d '{"title":"1+1=?","type":"single","options":"A. 1\nB. 2\nC. 3"}'
```

## 接入 OCS

将 `examples/wrapper.local.json` 内的设定贴到 OCS 的题库设定（用户脚本 → OCS 脚本 → 设定 → 答题 → 题库设定）。

> 由于页面为 https，直接以 `fetch` 请求 `http://127.0.0.1` 可能被混合内容拦截，建议使用 `type: "GM_xmlhttpRequest"`。

## 设定项

| 栏位 | 说明 |
| --- | --- |
| `provider` | `deepseek`／`mock`（离线假资料，用于验证链路） |
| `baseURL`／`model` | OpenAI 相容介面网址与模型 |
| `apiKey` | 你的密钥（亦可使用环境变数 `AI_API_KEY`） |
| `answerFormat` | `letter`（回字母）或 `text`（回选项文字） |
| `port` | 连接埠，预设 8787 |
| `cache` | 同题快取，避免重复扣费 |

## 档案

| 档案 | 说明 |
| --- | --- |
| `server.mjs` | 服务本体（零依赖，Node 18+） |
| `config.example.json` | 设定范本 |
| `test-handler.mjs` | 验证 OCS 的 handler 能否正确解析回传 |
