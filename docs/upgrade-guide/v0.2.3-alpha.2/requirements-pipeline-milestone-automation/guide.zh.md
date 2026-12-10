---
kind: upgrade-guide
description: "需求管道集中管理默认流程和阶段自动执行设置。"
---

# 需求管道流程设置

[English](guide.md) | 中文

## 变更

需求管道 Host 创建需求时统一应用已保存的分析、设计和审计默认设置。已有需求保留创建时记录的流程选项。看板阶段开关控制符合条件的需求自动执行。旧版需求级里程碑开关和角色级 `auto` 设置不再启动自动执行。审计仍由所有者确认推进。

Remote API 使用 `bindRole(stage, trigger, binding)`，`createWithAnalysis` 请求省去 `flow` 字段。`setMilestoneAutomation` 方法已移除。

## 迁移

1. 在**需求管道 → 设置**中保存新建需求使用的流程。启用技术分析后，打开**新建需求**确认表单显示分析工作区。
2. 在**看板**上开启需要自动执行的阶段。可用卡片的排除操作暂停选定需求的自动执行。
3. 将 API 调用更新为使用 `setDefaults` 设置新建需求的默认流程，使用 `setStageAutomatic` 控制看板自动执行。从 `createWithAnalysis` 请求中移除 `flow`，通过 `PipelineState.stageAutomation` 读取阶段开关。
