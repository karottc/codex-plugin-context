---
name: context-meter
description: 用户明确要求查看本机 Codex 对话上下文占用、Token 用量、缓存命中率、压缩、每轮耗时或打开 Context Meter 时使用。
---

查看当前会话时直接调用本插件的 `show_context_card`，参数为 `{}`，由宿主传入会话 ID。只有用户明确指定其他会话时才传入 `conversationId`，只有用户指定窗口大小时才传 `windowOverride`。如果宿主没有提供会话 ID，可从本地 shell 运行 `printenv CODEX_THREAD_ID` 获取当前 ID 后再调用。不要猜测或选取最近活跃的其他会话。

如果当前会话没有加载工具，可提示用户从会话的应用面板选择 Context Meter。确认桌面端已渲染面板后再说已打开。该插件仅使用内嵌面板，无需启动浏览器或 HTTP 服务。仅需数字时可在本技能所在目录运行 `node ../../analyzer.mjs` 查看汇总，避免向对话返回原始日志和其他会话内容。

用简短中文概括最近一次模型用量和窗口上限。区分累计 Token 和窗口占用，标明分类为估算。没有统计时说明原因，不要将缺失数据当成 0。
