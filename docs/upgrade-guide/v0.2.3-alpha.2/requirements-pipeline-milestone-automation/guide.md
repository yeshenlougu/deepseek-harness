---
kind: upgrade-guide
description: "Requirements pipeline moves automatic execution from role bindings to individual requirement milestones."
---

# Requirements pipeline milestone automation

English | [中文](guide.zh.md)

## Change

The Requirements pipeline Web plugin stores automatic execution and advancement per requirement and milestone. Technical analysis, development, audit, and rework can run automatically. Existing requirements inherit their eligible role settings when first loaded. New requirements start in manual mode.

The generated `requirementsPipeline.bindRole(stage, trigger, binding)` method accepts three arguments. Snapshots report automation in `Requirement.automaticMilestones`.

## Migration

1. Reload the Web profile with the updated plugin. In **Requirements board**, open an existing requirement and check its milestone switches.
2. Update Remote API callers to pass three arguments to `bindRole`. Set automation with `setMilestoneAutomation(id, stage, enabled)` and read it from `Requirement.automaticMilestones`.
3. Keep a backup of the plugin’s profile storage before upgrading if you need to roll back. The upgraded plugin saves milestone settings on the next write. An older plugin cannot recover the previous role switches from that data.
