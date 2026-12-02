# 接进 OCS（AnswererWrapper）

OCS 的题库配置是一个 `AnswererWrapper` 数组，规范见官方文档：<https://docs.ocsjs.com/docs/other/api> 。

## 粘贴位置

`用户脚本 → 选中 OCS 脚本 → 设置 → 答题 → 题库配置`，把整个数组粘进去保存，然后**重启该浏览器**让配置生效。

## 配置样例

见 [`examples/`](../examples)：

| 文件 | 用途 |
| --- | --- |
| `wrapper.gm.json` | 部署在 Worker / 自建域名（**推荐**） |
| `wrapper.fetch.json` | 同一地址但走浏览器 `fetch`（容易被 CORS/CSP 拦） |
| `wrapper.local.json` | 本地 Node 版（`http://127.0.0.1:8787`） |

## 字段说明

| 字段 | 值 | 说明 |
| --- | --- | --- |
| `url` | `https://<域名>/api/<ACCESS_TOKEN>/search` | token 放在**路径**里，避免有些客户端把 query 清掉 |
| `method` | `post` | 也支持 `get`（参数放 query） |
| `contentType` | `json` | 只影响 handler 收到的参数类型 |
| `type` | `GM_xmlhttpRequest` | 走脚本管理器的跨域通道，绕开页面 CORS/CSP |
| `headers` | `{"Content-Type":"application/json"}` | 若不用路径 token，也可加 `x-access-token` |
| `data` | `title / type / options` = `${title}` `${type}` `${options}` | OCS 官方占位符 |
| `handler` | 返回 `[题目, 答案]` | 失败时返回 `[提示, undefined]`，OCS 会显示提示 |

## 为什么推荐 GM_xmlhttpRequest

| 方式 | 会发生什么 |
| --- | --- |
| `fetch` | 受页面 **CORS** 与 **CSP(connect-src)** 限制，失败时报 `TypeError: Failed to fetch`，且请求根本发不出去 |
| `GM_xmlhttpRequest` | 由脚本管理器代发，不受页面 CSP 限制；跨域域名会弹一次授权，勾「总是允许」即可 |

部分脚本管理器（如脚本猫）会校验脚本元信息的 `@connect`。若 GM 也被拦，请在脚本头部加：

```
// @connect your-worker.example.com
```

或改用带 `@connect *` 的「全域名通用版本」脚本。

## 验证是否接通

1. 浏览器打开 `https://<域名>/health` → 应返回 `{"code":1,"ok":true,...}`；
2. 打开 `https://<域名>/last` → 会显示**最近一次收到的请求**（持久保存，不会过期）；
3. 在 OCS 里搜一题：
   - `/last` 出现 `POST /api/<token>/search` → 请求已到达，问题在 OCS 端或回答端；
   - `/last` 仍是旧的 → 请求没发出去（跨域/白名单/网络）。

## 答案格式

| 题型 | 返回 |
| --- | --- |
| 单选 / 判断 | 选项字母，如 `B`（`ANSWER_FORMAT=text` 时回选项文字） |
| 多选 | 用 `#` 串接，如 `A#C`（OCS 要求用特殊符号而非数组） |
| 填空 | 答案文本 |

## 关于选项乱序

OCS 对接的网站常常每次作答都打乱选项。本服务对此做了处理：

- 缓存按「答案文字」存，而不是字母；
- 命中后按**当前选项**重新映射字母；
- 选项措辞微调（`氧气` → `氧气（O2）`）用模糊匹配，覆盖率 ≥60% 才复用；
- 若担心 OCS 自己也缓存旧字母，可在控制台把「答案格式」改成 `text`，让脚本按文字匹配。
