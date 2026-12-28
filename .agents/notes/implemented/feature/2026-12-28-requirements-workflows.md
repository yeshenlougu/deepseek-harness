# Agent Note: Requirements workflow approval and recovery

Status: implemented

English | [中文](2026-12-28-requirements-workflows.zh.md)

## Problem

An Agent can complete a turn that reports a failing check. The owner needs to review the same evidence the Host uses, even after a retry, a draft edit or a profile restart. Two Sessions can also address one checkout through different recorded paths.

## Decision

The [requirements pipeline](../../../../packages/workflow/requirements-pipeline/README.md) pins a published graph on creation. Each activation owns a visit. Review tokens bind decisions to the current run and archived revisions. The Host checks each criterion and retains negative results separately from execution status. A discussion owns its canonical checkouts during each turn and child work. The next turn rechecks the branch and commit. The Host backs up each older profile before upgrading it. Version 1 requirements wait for manual resumption. Version 2 requirements retain their pinned visits and queue controls. Standard delivery v1 incorporates the effective automatic start, approval, output and completion settings. Its published routes still govern existing visits.

## Alternatives considered

Advancing on a completed turn admits failed checks. Reinterpreting existing items with the latest draft changes pending reviews. Promoting simulation-only connections could skip steps the owner never approved for execution. Holding every repository across the entire discussion would prevent other requirements from using an idle checkout. Creating extra working trees would change the owner's selected workspace.

## Consequences

Editing a report invalidates the previous decision. New replies can be refused after a branch change. An old result without structured evidence needs explicit review. The owner must retain the backup separately from the upgraded unit. Recovery tests compare simulation with published pass and return routes and cover failed backup writes, stale review attempts, interrupted runs and repeated join arrivals.
