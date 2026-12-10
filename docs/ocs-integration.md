# 接入 OCS（AnswererWrapper）

OCS 的题库设定是一个 `AnswererWrapper` 阵列，规格见官方文件：<https://docs.ocsjs.com/docs/other/api> 。

## 贴上位置

`用户脚本 → 选中 OCS 脚本 → 设定 → 答题 → 题库设定`，把整个阵列贴上并储存，然后**重新启动该浏览器**让设定生效。

## 设定样本

见 [`examples/`](../examples)：

| 档案 | 用途 |
| --- | --- |
| `wrapper.gm.json` | 部署于 Worker／自建网域（**建议**） |
| `wrapper.fetch.json` | 同一网址但走浏览器 `fetch`（容易被 CORS／CSP 拦截） |
| `wrapper.local.json` | 本机 Node 版（`http://127.0.0.1:8787`） |

## 栏位说明

| 栏位 | 值 | 说明 |
| --- | --- | --- |
| `url` | `https://<网域>/api/<ACCESS_TOKEN>/search` | token 放在**路径**内，避免部分客户端清掉 query |
| `method` | `post` | 亦支援 `get`（参数放 query） |
| `contentType` | `json` | 只影响 handler 收到的参数类型 |
| `type` | `GM_xmlhttpRequest` | 经脚本管理器的跨域通道，绕开页面 CORS／CSP |
| `headers` | `{"Content-Type":"application/json"}` | 若不使用路径 token，亦可加 `x-access-token` |
| `data` | `title／type／options` = `${title}` `${type}` `${options}` | OCS 官方占位符 |
| `handler` | 回传 `[题目, 答案]` | 失败时回传 `[提示, undefined]`，OCS 会显示该提示 |

## 为何建议使用 GM_xmlhttpRequest

| 方式 | 会发生甚么 |
| --- | --- |
| `fetch` | 受页面 **CORS** 与 **CSP（connect-src）** 限制，失败时报 `TypeError: Failed to fetch`，请求根本送不出去 |
| `GM_xmlhttpRequest` | 由脚本管理器代为发送，不受页面 CSP 限制；跨域网域会弹出一次授权，勾选「总是允许」即可 |

部分脚本管理器（如脚本猫）会检核脚本元资料的 `@connect`。若 GM 亦被拦截，请在脚本头部加上：

```
// @connect your-worker.example.com
```

或改用带 `@connect *` 的「全网域通用版本」脚本。

## 验证是否接通

1. 以浏览器开启 `https://<网域>/health` → 应回传 `{"code":1,"ok":true,...}`；
2. 开启 `https://<网域>/last` → 会显示**最近一次收到的请求**（以快取保存，约一小时）；
3. 在 OCS 内搜一题：
   - `/last` 出现 `POST /api/<token>/search` → 请求已到达，问题在 OCS 端或回答端；
   - `/last` 仍是旧的 → 请求没有送出（跨域／白名单／网络）。

## 答案格式

| 题型 | 回传 |
| --- | --- |
| 单选／判断 | 选项字母，如 `B`（`answerFormat=text` 时回选项文字） |
| 多选 | 以 `#` 串接，如 `A#C`（OCS 要求用特殊符号而非阵列） |
| 填空 | 答案文字 |

> 提醒：OCS 以「文字精确比对」为主，字母只属后备。若发现选项对不上，可于控制台将「答案格式」改为 `text`（回选项原文），命中率最高。

## 关于选项次序调换

OCS 对接的网站常常每次作答都打乱选项。本服务对此已作处理：

- 快取按「答案文字」储存，而非字母；
- 命中后按**当前选项**重新对应字母；
- 选项措辞微调（`氧气` → `氧气（O2）`）采用模糊比对，覆盖率 ≥60% 才重用；
- 若担心 OCS 本身也快取了旧字母，可于控制台把「答案格式」改为 `text`，让脚本按文字比对。

## 图片题（选用）

OCS 5.0 的「图片题优化」会把题目／选项内的图片转成 base64，并透过
`env.images`（base64 阵列）与 `env.suggestion_title`（图片换成 `[图片N]` 的文字）传给题库。

本服务支援直接看图作答，需要在题库配置的 `data` 内加两个「栏位解析器」：

`json
"data": {
  "title": "${title}",
  "type": "${type}",
  "options": "${options}",
  "images": { "handler": "return (env) => env.images" },
  "suggestion_title": { "handler": "return (env) => env.suggestion_title" }
}
`

> `images` 是阵列，不能写成 `"${images}"`（会被转成字串）；必须用 `handler` 直接取阵列。

可直接用范例档：
- `examples/wrapper.gm.images.json`（Worker 版）
- `examples/wrapper.local.images.json`（本机版）

### 行为

| 项目 | 说明 |
| --- | --- |
| 图片数量 | 最多 3 张，每张约 2MB（超过会忽略） |
| Cloudflare 模型 | 自动改用视觉模型 `visionModel`（预设 `@cf/meta/llama-4-scout-17b-16e-instruct`） |
| 外部 API | 可用「外部 API 视觉模型」填写，例如 `gpt-4o-mini`、`glm-4v-plus`；留空则沿用目前模型 |
| 快取 | 图片题**不读也不写快取**（图片内容无法用标题比对） |
| 关闭 | 控制台「图片题」取消勾选后，只按文字作答 |

### 注意

- 必须在 OCS 内开启「图片题优化」，否则 `images` 为空。
- 模型必须支援视觉输入，纯文字模型会回「无法解析模型输出」或忽略图片。
- 图片较多时 token 消耗与延迟都会上升。

### 未开启「图片题优化」时会怎样

若 OCS 没有把图片转成 base64，题目文字里通常只剩图片网址，例如：

```
【Fill in the Blank】 https://p.ananas.chaoxing.com/star3/origin/xxxx.png
```

本服务会尝试由伺服器抓那张图再交给视觉模型，但**部分图床（例如超星）会封锁云端来源**，
抓取失败时只能按文字作答（会回「题目图片无法访问」）。所以：

> **要稳定支援图片题，请在 OCS 开启「图片题优化」**，让浏览器直接把图片转成 base64 传过来。

### 建议设定

1. OCS → 设定 → 答题 → 勾选「图片题优化」
2. 题库配置用 `examples/wrapper.gm.images.json`（或控制台「复制带图片的题库配置」）
3. 控制台「图片题」保持开启

### 实测

| 情境 | 结果 |
| --- | --- |
| 直接传 base64 图片 | ✅ 看图作答（红／绿／紫／橙都答对） |
| 文字只有一般图床网址 | ✅ 伺服器抓图后作答 |
| 文字只有超星网址 | ⚠️ 403，需改用 OCS 图片题优化 |