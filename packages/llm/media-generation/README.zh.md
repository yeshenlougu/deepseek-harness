---
description: "在完成认证的工作区生成图片和视频，并在 Host 重启后恢复付费媒体任务。"
kind: "package-reference"
---

# @deepseek-ai/dsh-media-generation

[English](README.md) | 中文

## 概述

在工作区生成图片或视频，再把已发布的图片作为编辑或生视频的素材。任务在 Host 重启后仍可查询。供应商可能已接收请求但结果无法恢复时，任务保持可见，Host 不会再次提交。

## 目录

- [配置](#configure)
- [恢复任务](#recover-tasks)
- [模型体验](#model-experience)
- [已知限制与待办工作](#known-limitations-and-deferred-work)

<a id="configure"></a>
## 配置

在**设置 → 模型**中编辑兼容 BeeAPI 的提供商。将模型列表中相应的模型类型设为**生图模型**或**视频模型**，再保存提供商。模型复用该提供商的 API 地址和已配置的密钥引用。使用 HTTPS 源地址或其 `/v1` 地址，例如 `https://beeapi.dev/v1`。

各媒体操作默认使用按提供商及模型顺序排列的首个可用模型。要指定其他模型，请使用 `pi-ai:<提供商>/<模型>` 配置 ID。[BeeAPI 覆盖层](src/examples/beeapi.patch.yml)展示了如何直接配置默认模型、模型参数范围和额外下载源。显式默认值优先。[无限画布](../../experimental/media-canvas/README.zh.md)使用同一套模型。

通过提供商列表配置的模型仍有待处理任务时，请保持密钥引用对应同一账号。使用直接配置时，替换账号需更新连接的 `version`。Host 不会用已变更的连接处理原有任务。`downloadOrigins` 列出允许无凭据下载图片的精确 HTTPS 来源。目标渠道确认支持远端取消后，可以启用 `remoteCancellation`。

媒体 Web 插件管理需认证的 `media.*` 路由。画布通过 `ctx.mediaWeb` 注册路由，复用媒体路由的所有者检查、JSON 正文大小限制和写请求同源检查。

<a id="recover-tasks"></a>
## 恢复任务

媒体服务在每个配置目录中维护一个私有 SQLite 账本。一个 Host 串行执行生成和恢复，在联系 BeeAPI 前提交任务记录。只有工作区、所有者和固定规格都一致时，才可安全沿用同一操作 ID。提交中断且缺少远端任务 ID 或暂存成品时，状态为结果未知，即使进程可能在发送前停止。启动新生成前请先核对供应商记录。

Host 将成功生成的图片和视频保留为不可变的产物。用任务 ID 查询进度，用结果中的产物 ID 复用图片。刷新聊天卡片只读取已有任务。重试下载沿用原结果引用，不会再次生成。远端取消不代表退款。

<a id="model-experience"></a>
## 模型体验

### 媒体生成工具

#### 模型看到的内容

`generate_image` 和 `generate_video` 接收生成请求。`get_media_task` 返回已有任务的状态及已发布的产物 ID。聊天工具要求当前工作区会话包含已认证 Web 所有者输入。工具结果不含供应商密钥或临时地址。

#### Token 影响

每种生成工具只在配置了相应操作时可用。工作区有已保存的任务时仍可查询。工具返回简短的 JSON，其中不含媒体字节。

#### KV Cache 影响

挂载插件会改变可用工具 schema 前缀。查询任务状态不会改写会话已有的工具结果。

## 已知限制与待办工作

<a id="known-limitations-and-deferred-work"></a>

- **每个媒体存储一个 Host**：执行器活动期间，第二个 Host 不能从同一目录运行任务。
- **仅限所有者**：访客会话和其他工作区不能访问任务或产物。素材限于媒体服务在该工作区发布的图片。
- **渠道核验**：适配器每个任务仅接收一个产物，支持 PNG、JPEG、WebP 图片和 MP4 视频。图片编辑、数据 URI 视频输入、模型参数和远端取消需要在目标 BeeAPI 渠道核验。
- **供应商 API**：连接使用 BeeAPI 协议。提交任务需要供应商密钥和模型 ID。

### 开发备注

无。
