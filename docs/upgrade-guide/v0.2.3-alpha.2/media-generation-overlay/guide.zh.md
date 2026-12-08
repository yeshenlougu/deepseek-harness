---
kind: upgrade-guide
description: "使用媒体生成覆盖层的 Web 配置需改为覆盖内置媒体条目，并单独启用无限画布。"
---

# 迁移媒体生成覆盖层

[English](guide.md) | 中文

## 变更

Web 自带媒体服务、聊天工具和浏览器路由。无限画布是可选插件，媒体服务已移除 `enableCanvas` 字段。使用自定义媒体覆盖层的配置需要更新覆盖层。

## 迁移

1. 在 profile 补丁或 `--patch` 文件中，将 `media-generation` 的 `insert` 改为顶层的 `- id: media-generation` 覆盖。保留其 `config`，删除 `enableCanvas`。保留现有 `directory` 值以继续使用原有媒体和画布数据。
2. 删除 `media-generation-tools` 和 `media-generation-web` 两个插入条目。覆盖写法见 [BeeAPI 覆盖层](../../../../packages/llm/media-generation/src/examples/beeapi.patch.yml)。
3. 启动 Web，在工作区聊天中确认已配置的模型可用。要通过设置添加模型，请在[提供商的模型列表选择类型](../../../../packages/llm/media-generation/README.zh.md#configure)。要恢复画布访问，在**插件**页点击**实验性插件**旁的**更多**并启用**无限画布**，再从侧栏进入。
4. 如果旧覆盖层修改了 `pollIntervalMs`，要保留原画布查询间隔，还需在 `media-canvas` 条目上设置同一数值。
