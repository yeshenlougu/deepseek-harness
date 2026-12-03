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

[BeeAPI 配置覆盖层](src/examples/beeapi.patch.yml)展示 Loader 可解析此包时，Web profile 如何挂载服务、聊天工具和 Web 路由。通过 Host 凭据服务配置 `BEEAPI_API_KEY`。模型 ID、操作和选项值应以目标账号已验证的配置为准。示例只配置图片操作；启用视频需单独配置模型及操作默认值。

每个连接都显式设置 `version`。替换供应商账号时需要更新版本，包括沿用同一凭据名保存另一个账号密钥的情况。Host 不会用已变更的连接处理原有任务。`downloadOrigins` 列出允许无凭据下载图片的精确 HTTPS 来源。目标渠道确认支持远端取消后，可以启用 `remoteCancellation`。

<a id="recover-tasks"></a>
## 恢复任务

媒体服务在每个配置目录中维护一个私有 SQLite 账本。一个 Host 串行执行生成和恢复，在联系 BeeAPI 前提交任务记录。只有工作区、所有者和固定规格都一致时，才可安全沿用同一操作 ID。提交中断且缺少远端任务 ID 或暂存成品时，状态为结果未知，即使进程可能在发送前停止。启动新生成前请先核对供应商记录。

Host 将成功生成的图片和视频保留为不可变的产物。用任务 ID 查询进度，用结果中的产物 ID 复用图片。刷新聊天卡片只读取已有任务。重试下载沿用原结果引用，不会再次生成。远端取消不代表退款。

<a id="canvas"></a>
## 工作区画布

设置 `enableCanvas: true` 后可以打开画布并运行已保存的类型化节点图。每个工作区保存一份草稿，每次运行保留其来源修订并可恢复已接受的工作。停用画布会暂停节点调度，媒体服务会继续处理已接受的任务。

<a id="model-experience"></a>
## 模型体验

### 媒体生成工具

#### 模型看到的内容

`generate_image` 和 `generate_video` 接收生成请求。`get_media_task` 返回已有任务的状态及已发布的产物 ID。聊天工具要求当前工作区会话包含已认证 Web 所有者输入。工具结果不含供应商密钥或临时地址。

#### Token 影响

可选聊天插件新增三个工具 schema 和简短的 JSON 结果。媒体字节不进入工具结果。

#### KV Cache 影响

挂载插件会改变可用工具 schema 前缀。查询任务状态不会改写会话已有的工具结果。

## 已知限制与待办工作

<a id="known-limitations-and-deferred-work"></a>

- **每个媒体存储一个 Host**：执行器活动期间，第二个 Host 不能从同一目录运行任务。
- **仅限所有者**：访客会话和其他工作区不能访问任务或产物。素材限于媒体服务在该工作区发布的图片。
- **渠道核验**：适配器每个任务仅接收一个产物，支持 PNG、JPEG、WebP 图片和 MP4 视频。图片编辑、数据 URI 视频输入、模型参数和远端取消需要在目标 BeeAPI 渠道核验。
- **Desktop 写入**：Web 写入路由要求同源浏览器请求。Desktop 的 HTTP 转发不会传递这些路由需要的 Origin 请求头。

### 开发备注

无。
