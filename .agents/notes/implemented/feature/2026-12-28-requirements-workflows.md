# Agent Note: Requirements workflow approval and recovery

Status: implemented

English | [中文](2026-12-28-requirements-workflows.zh.md)

## Problem

An Agent can complete a turn that reports a failing check. The owner needs to review the same evidence the Host uses, even after a retry, a draft edit or a profile restart. Two Sessions can also address one checkout through different recorded paths.

## Decision

The [requirements pipeline](../../../../packages/workflow/requirements-pipeline/README.md) pins a published graph on creation. Each activation owns a visit. Review tokens bind decisions to the current run and archived revisions. The Host checks each criterion and retains negative results separately from execution status. A discussion owns its canonical checkouts during each turn and child work. The next turn rechecks the branch and commit. Upgrading a profile preserves the old JSON in a separate unit and pauses migrated work.

## Alternatives considered

Advancing on a completed turn admits failed checks. Reinterpreting existing items with the latest draft changes pending reviews. Holding every repository across the entire discussion would prevent other requirements from using an idle checkout. Creating extra working trees would change the owner's selected workspace.

## Consequences

Editing a report invalidates the previous decision. New replies can be refused after a branch change. An old result without structured evidence needs explicit review. The owner must retain the backup separately from the upgraded unit. Recovery tests cover failed backup writes, stale review attempts, interrupted runs and repeated join arrivals.
