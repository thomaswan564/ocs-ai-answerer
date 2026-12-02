# Worker 版（Cloudflare）

为 **OCS 网课助手** 提供问答服务的 Cloudflare Worker：`/search` 接收 OCS 传来的题目，调用 Workers AI 或你自己的 API，返回 OCS 需要的答案格式。

## 部署

```bash
npm install -g wrangler            # 或 npx wrangler@4
wrangler login

wrangler kv namespace create OCS_SETTINGS   # 记下 id
# 把 id 填进 wrangler.toml
wrangler secret put ACCESS_TOKEN            # 自定义访问密码（强烈建议）
wrangler deploy
```

部署完成后：

- 控制台：`https://<你的域名>/?token=<ACCESS_TOKEN>`
- 健康检查：`https://<你的域名>/health`

## 本地开发

```bash
node test-local.mjs      # 38 项逻辑测试（不联网、不需要 Cloudflare 账号）
wrangler dev             # 本地起一个 Worker（Workers AI 在本地是模拟的）
```

## 修改控制台页面

控制台页面的源文件是 `src/admin.src.html`，Worker 实际引用的是生成的 `src/admin.page.js`：

```bash
node scripts/build-page.mjs
```

## 主要文件

| 文件 | 说明 |
| --- | --- |
| `src/index.js` | Worker 全部逻辑：路由、设置、模型调用、缓存、答题记录 |
| `src/admin.src.html` | 控制台页面（含题库配置生成、错题本、试答） |
| `test-local.mjs` | 纯本机测试，覆盖路由/鉴权/缓存/乱序/投票/错题本/保底答案 |
| `wrangler.toml` | 路由、AI 绑定、KV、默认参数 |

## 环境变量

| 变量 | 说明 |
| --- | --- |
| `ACCESS_TOKEN`（secret） | 访问密码；所有写操作与 `/api/<token>/search` 都需要 |
| `AI_API_KEY`（secret，可选） | 填了就优先走 `AI_BASE_URL` 的外部 API |
| `AI_BASE_URL` / `AI_MODEL` | 外部 OpenAI 兼容接口 |
| `CF_MODEL` / `CF_MODEL_FALLBACK` / `CF_MODEL_2` / `CF_MODEL_3` | Workers AI 模型 |
| `ANSWER_FORMAT` | `letter`（回字母）或 `text`（回选项文字） |
| `MAX_TOKENS` / `CONSENSUS` / `CONSENSUS_THRESHOLD` | 生成参数 |

> 这些值只是默认值；在控制台保存设置后会存进 KV 并优先生效。
