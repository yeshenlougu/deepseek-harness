---
kind: upgrade-guide
description: "Requirements pipeline centralizes workflow defaults and automatic stage settings."
---

# Requirements pipeline workflow settings

English | [中文](guide.zh.md)

## Change

The pipeline Host applies the saved analysis, design, and audit defaults when creating a requirement. Existing requirements keep the workflow choices recorded when they were created. Board stage switches control automatic execution for eligible requirements. Older per-requirement milestone switches and role-level `auto` settings no longer enable automatic execution. The owner still confirms audit advancement.

The Remote API accepts `bindRole(stage, trigger, binding)` and a `createWithAnalysis` request without `flow`. The `setMilestoneAutomation` method has been removed.

## Migration

1. In **Requirements pipeline → Settings**, save the workflow defaults to use for new requirements. Open **New requirement** and confirm the analysis workspace appears when technical analysis is enabled.
2. In **Board**, enable the stages that should run automatically. Use card exclusions to pause automatic runs for selected requirements.
3. Update API callers to use `setDefaults` for new requirement defaults and `setStageAutomatic` for board-wide automatic runs. Remove `flow` from `createWithAnalysis` requests and use `PipelineState.stageAutomation` to read the active stage switches.
