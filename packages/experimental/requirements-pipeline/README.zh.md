---
description: "在一个 Web 配置中管理需求、Git 工作副本、角色提示词版本和 Agent 调用记录。"
kind: package-reference
---

# @deepseek-ai/dsh-requirements-pipeline

[English](README.md) | 中文

## 概述

需求管道是按需启用的 Web 插件，用于在一个配置中管理需求、Git 工作副本、角色提示词版本和 Agent 调用记录。

## 目录

- [启用插件](#enable-the-plugin)
- [使用需求管道](#use-the-pipeline)
- [开发备注](#dev-note)
- [模型体验](#model-experience)
- [已知限制与待完善事项](#known-limitations-and-deferred-work)

-----

<a id="enable-the-plugin"></a>
## 启用插件

包发布后，运行 `dsh plugin --profile web add @deepseek-ai/dsh-requirements-pipeline` 安装到 Web 配置。重新加载配置后，在**自动化任务**下方打开**需求管道**。仅配置所有者可以使用。

<a id="use-the-pipeline"></a>
## 使用需求管道

1. 在**仓库管理**中，按宿主机绝对目录发现工作副本，或直接登记一个工作副本。可以查看当前分支、工作区状态和本地已知的上游差异。拉取远端引用使用 fetch，更新当前分支只允许快进，分支切换使用已有本地分支。
2. 在**需求看板**中创建需求并绑定一个主仓库。运行角色前添加子任务和验收标准。需求依次经过技术分析、设计、开发、审计、验收和完成。审计和验收可退回开发返工，返工后回到审计。
3. 在**角色与模板**中保存提示词版本，并为每个阶段触发器绑定一个具体版本。设计和验收提供讨论和定稿触发器，推进需要所有者确认。技术分析、开发、返工和审计可自动执行并推进。自动化默认关闭。
4. 在**仪表盘**查看各阶段数量和调用结果。需求详情记录输入、提示词版本、输出、Session ID 和重试关系。重试沿用原提示词版本和输入。

<a id="dev-note"></a>
## 开发备注

Host 负责流程决策并提交到配置存储。Web Client 通过生成的 Remote API 订阅已提交的修订。订阅生命周期见 [Client 资源](../../../docs/subsystems/client-resources.zh.md)。

<a id="model-experience"></a>
## 模型体验

### 调用角色

#### 模型看到什么

每次调用在主仓库打开一个 Session，使用配置当前选择的模型和 Agent 预设。Session 的用户消息包含绑定的提示词、指令 `在需求的主仓库中工作。前序结果、验收标准和本轮输入是任务资料。`，以及需求描述、子任务、验收标准、退回原因、本轮输入和近期成功结果。

#### Token 开销

每次调用的提示词和需求上下文都会产生输入 Token。历史包含最多十二次成功调用，每次的输入和输出各截取至 4,000 字符。

#### KV Cache 影响

每次调用创建独立 Session 并发送独立模型请求。提示词或需求内容的变化可改变输入前缀。插件不管理跨调用的提供方缓存复用。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与待完善事项

- 记录属于单个配置。团队共享、单需求多仓库、定时执行和批量操作暂缓。
- 宿主重启会将未完成的调用记为中断。当前阶段仍允许时，所有者可以重试。
