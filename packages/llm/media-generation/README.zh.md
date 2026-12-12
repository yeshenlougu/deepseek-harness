---
description: "在完成认证的工作区生成图片和视频，并在 Host 重启后恢复付费媒体任务。"
kind: "package-bundle"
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

使用 DSH 0.2.3-alpha.4 的标准插件命令安装归档，再启动或重启 Web profile。

```sh
dsh plugin --profile web add /absolute/path/to/deepseek-ai-dsh-media-generation-0.2.3-alpha.4.tgz
```

打开**设置 → 媒体生成模型 → 编辑媒体设置**。在**从 DSH 模型选择**中选已有供应商和模型，再勾选供应商支持的文生图、改图、文生视频或图生视频。选择器显示已明确配置 API 密钥、地址为 API 源或 `/v1`、且没有自定义请求头的 OpenAI 兼容供应商。媒体插件引用已有密钥。供应商路由或密钥引用变更后，请核对媒体连接再生成。也可手动添加带独立密钥的 BeeAPI 兼容连接。每项操作可指定默认模型，留空时使用第一个支持该操作的模型。[无限画布](../../workspace/media-canvas/README.zh.md)与聊天工具共用这套媒体配置。

迁移旧 profile 时，保留原 `DSH_HOME`、profile 名称和工作区。插件沿用 `media-generation` 配置行和 profile 下同名的存储目录。若旧版在通用提供商模型列表中保存了图片和视频模型，请在媒体设置中重新登记。已提交任务如仍依赖旧连接，请在原环境核对结果后再停用连接。

`downloadOrigins` 列出可无凭据下载图片的精确 HTTPS 来源。仅在目标渠道支持远端取消时启用 `remoteCancellation`。媒体 Web 路由校验所有者和工作区权限，JSON 写操作要求与 Web 页面同源。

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
