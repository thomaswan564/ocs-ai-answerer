# 声明 / NOTICE

## 为 OCS 开发

本专案 **ocs-ai-answerer** 是专门为 **OCS 网课助手（OCS Desktop／OCS 用户脚本）** 开发的第三方 AI 题库实作。

- 依循 OCS 公开的 AnswererWrapper 题库设定规格（<https://docs.ocsjs.com/docs/other/api>）；
- 目标平台：OCS Desktop（Electron）及其内建的油猴／脚本猫环境；
- 与 OCS 官方团队**并无隶属、授权或赞助关系**，属社群扩充专案；
- 专案内不含 OCS 任何原始码，仅透过其公开设定介面进行对接。

## 第三方元件

| 元件 | 用途 | 授权 |
| --- | --- | --- |
| Cloudflare Workers／Workers AI | 服务托管与免费模型 | Cloudflare 服务条款 |
| DeepSeek／OpenAI 等 API | 可选的模型来源 | 各自服务条款 |

本仓库不含上述服务的密钥；密钥须由使用者自行设定（Worker secret／本机 `config.json`）。

## 免责

AI 生成的答案不保证正确。使用者应自行核对，并遵守所属学校的学术规范及网课平台的服务条款。
