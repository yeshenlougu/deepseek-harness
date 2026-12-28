---
description: "启用可选的工作区画布，连接提示词、图片和视频，并使用已配置的媒体模型运行。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-media-canvas

[English](README.md) | 中文

## 概述

在工作区的无限画布上连接提示词、图片和视频生成步骤。保存草稿后，可以运行整张图，也可以只运行指定节点及其上游步骤。无限画布按需安装。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

先在 DSH `0.4.0-rc.1` 的 Web profile 中[安装并配置媒体生成插件](../../llm/media-generation/README.zh.md#configure)，再将画布归档安装到同一个 profile。

```sh
dsh plugin --profile web add /absolute/path/to/deepseek-ai-dsh-media-canvas-0.4.0-rc.1.tgz
```

启动或重启 Web。从侧栏打开**无限画布**并选择工作区。卸载画布时，媒体插件可以继续处理已接收的任务。沿用原 Harness 主目录与 profile 可在重装后继续访问画布草稿、运行记录和生成产物。

选择**图片**或**视频**，选择模型和生成方式，再填写提示词。参考图操作使用工作区已发布的图片。表单展示所选模型配置中声明的参数，其余参数采用提供商默认值。生成结果可预览，也可以从当前工作区的近期结果重新打开。

通过**打开流程图**连接节点并保存草稿。每个工作区保留一份草稿，每次运行都保留其使用的完整草稿版本。禁用无限画布会隐藏页面并暂停节点调度。媒体服务已接收的任务会继续运行。重新启用后即可查看已保存的草稿，并继续未完成的运行。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>维护者信息</summary>

[Bundle 补丁](cordis.patch.yml)挂载画布插件，并复用现有媒体执行器和仅限所有者访问的 Web 传输。画布把草稿版本和运行记录保存在媒体存储目录的 `canvas.sqlite` 中。插件配置项 `pollIntervalMs` 控制检查运行进度的间隔，默认为 2,000 毫秒。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

[配置媒体生成并恢复任务](../../llm/media-generation/README.zh.md)。

-----

<a id="model-experience"></a>
## 模型体验

无。画布在智能体请求之外，将用户选择的生成任务交给媒体执行器，不增加智能体的输入 Token。

#### KV 缓存影响

启用画布不会影响智能体的 KV 缓存。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 仅经过身份验证的所有者可访问画布。保存图、启动运行和发送停止请求需要同源 Web 浏览器请求。
- 每张图最多支持 256 个节点和 512 条连接。图片输入只能引用同一工作区中已发布的媒体资源。

-----

<a id="dev-note"></a>
### 开发备注

无。
