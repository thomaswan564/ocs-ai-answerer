# Worker 版（Cloudflare）

为 **OCS 网课助手** 提供问答服务的 Cloudflare Worker：`/search` 接收 OCS 传来的题目，呼叫 Workers AI 或你自己的 API，回传 OCS 所需的答案格式。

## 部署

```bash
npm install -g wrangler            # 或使用 npx wrangler@4
wrangler login

wrangler kv namespace create OCS_SETTINGS   # 记下输出的 id
# 将 id 填入 wrangler.toml
wrangler secret put ACCESS_TOKEN            # 自订存取密码（强烈建议）
wrangler deploy
```

部署完成后：

- 控制台：`https://<你的网域>/?token=<ACCESS_TOKEN>`
- 健康检查：`https://<你的网域>/health`

## 本机开发

```bash
node test-local.mjs      # 57 项逻辑测试（不连网、毋须 Cloudflare 帐号）
wrangler dev             # 于本机启动 Worker（Workers AI 在本机为模拟）
```

## 修改控制台页面

控制台页面的原始档为 `src/admin.src.html`，Worker 实际引用的是产生出来的 `src/admin.page.js`：

```bash
node scripts/build-page.mjs
```

## 主要档案

| 档案 | 说明 |
| --- | --- |
| `src/index.js` | Worker 全部逻辑：路由、设定、模型呼叫、快取、答题纪录 |
| `src/admin.src.html` | 控制台页面（含题库设定产生、错题簿、试答、KV 用量） |
| `test-local.mjs` | 纯本机测试，涵盖路由／鉴权／快取／选项乱序／投票／错题簿／后备答案 |
| `wrangler.toml` | 路由、AI 绑定、KV、预设参数、定时清理 |

## 环境变数

| 变数 | 说明 |
| --- | --- |
| `ACCESS_TOKEN`（secret） | 存取密码；所有写入操作及 `/api/<token>/search` 均须带上 |
| `AI_API_KEY`（secret，可选） | 填写后优先使用 `AI_BASE_URL` 的外部 API |
| `AI_BASE_URL`／`AI_MODEL` | 外部 OpenAI 相容介面 |
| `CF_MODEL`／`CF_MODEL_FALLBACK`／`CF_MODEL_2`／`CF_MODEL_3` | Workers AI 模型 |
| `ANSWER_FORMAT` | `letter`（回字母）或 `text`（回选项文字） |
| `MAX_TOKENS`／`CONSENSUS`／`CONSENSUS_THRESHOLD` | 生成参数 |
| `CF_ACCOUNT_ID`／`CF_ANALYTICS_TOKEN`（可选） | 用于查询 Workers AI 当日 Neurons 用量 |

> 以上仅为预设值；于控制台储存设定后会写入 KV 并优先生效。
