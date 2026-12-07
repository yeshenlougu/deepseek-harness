---
kind: upgrade-guide
description: "Automatic audit in Requirements pipeline requires owner confirmation before moving to acceptance."
---

# Confirm audit results before acceptance

English | [中文](guide.zh.md)

## Change

Requirements pipeline previously moved a requirement from audit to acceptance when an automatic audit completed successfully. Automatic audit still runs the role, but a successful invocation now leaves the requirement in audit. Completing an invocation does not mean its findings support approval.

## Migration

1. In **Requirements pipeline → Requirements milestones**, open the requirement in **Audit** and review the audit result.
2. Select **Confirm and advance** to move an approved requirement to acceptance, or use **Return for rework** with a reason. Verify that the requirement appears in the destination stage. No profile settings or existing records need to change.
