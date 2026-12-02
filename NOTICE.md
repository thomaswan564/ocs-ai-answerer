# 声明 / NOTICE

## 为 OCS 开发

本项目 **ocs-ai-answerer** 是专门为 **OCS 网课助手（OCS Desktop / OCS 用户脚本）** 开发的第三方 AI 题库实现。

- 遵循 OCS 公开的 AnswererWrapper 题库配置规范（https://docs.ocsjs.com/docs/other/api ）；
- 目标平台：OCS Desktop（Electron）及其内置的油猴 / 脚本猫环境；
- 与 OCS 官方团队**无隶属、无授权、无赞助**关系，属社区扩展项目；
- 项目中不包含 OCS 的任何源代码，仅通过其公开配置接口进行对接。

## 第三方组件

| 组件 | 用途 | 许可 |
| --- | --- | --- |
| Cloudflare Workers / Workers AI | 服务托管与免费模型 | Cloudflare 服务条款 |
| DeepSeek / OpenAI 等 API | 可选的模型来源 | 各自服务条款 |

本仓库不包含上述服务的密钥；密钥需由使用者自行配置（Worker secret / 本地 config.json）。

## 免责

AI 生成的答案不保证正确。使用者应自行核对，并遵守所在学校的学术规范与网课平台的服务条款。