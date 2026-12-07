---
kind: upgrade-guide
description: "需求管道的自动执行设置从角色绑定移到单条需求的里程碑。"
---

# 需求管道里程碑自动化

[English](guide.md) | 中文

## 变更

需求管道 Web 插件按看板阶段和单条需求里程碑保存自动执行设置。技术分析、开发、审计和返工支持自动执行。首次加载已有需求时沿用适用的角色设置。看板开关默认关闭。卡片排除覆盖两种自动设置。审计须由所有者确认才能推进。

生成的 `requirementsPipeline.bindRole(stage, trigger, binding)` 方法接受三个参数。快照的自动化设置位于 `Requirement.automaticMilestones`。

## 迁移

1. 使用更新后的插件重新加载 Web 配置。在**需求里程碑**中打开一条已有需求，检查各里程碑开关。
2. 更新 Remote API 调用，将 `bindRole` 改为三个参数。使用 `setMilestoneAutomation(id, stage, enabled)` 设置自动化，从 `Requirement.automaticMilestones` 读取设置。通过 `setStageAutomatic(stage, enabled)` 设置看板开关，从 `PipelineState.stageAutomation` 读取状态。
3. 如需回滚，请在升级前备份插件的配置存储。升级后的插件在下次写入时保存里程碑设置。旧版插件无法从这份数据恢复此前的角色开关。
