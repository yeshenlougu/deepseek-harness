---
kind: upgrade-guide
description: "Pipeline approvals refer to a specific result and document revision."
---

# Review pipeline results before advancing

English | [中文](guide.zh.md)

## Change

Completing an Agent turn and saving Markdown used to advance most requirements. The pipeline now checks a structured verdict and each acceptance criterion. Design, audit and acceptance wait for owner review by default. Old results without a verdict stay unverified. Editing a document creates a revision and invalidates the earlier decision.

Initial analysis now respects the board switch and global pause. Importing titles registers them without automatically running Agents. Design mode moves from profile defaults to requirement creation. Existing visits keep their published start policy. New role bindings accept only the latest prompt version. Existing nodes follow their role defaults unless a workflow version selects a specific prompt.

Profile storage version 3 records the effective milestone settings in Standard delivery v1. The Workflows canvas replaces the Settings diagram and its `setWorkflowDiagram` method. Connections drawn only for simulation stay in the backup. Existing workflow versions, active visits and archived files retain their identities. Older plugins cannot open the upgraded unit.

## Migration

1. Stop all older Hosts using this profile. Start the new plugin and check the original JSON in `requirements_pipeline_v1_backup` or `requirements_pipeline_v2_backup`, according to the previous storage version. Resume version 1 items explicitly. Version 2 items retain their queue status.
2. Open **Workflows** and check the start and approval settings, completion role and document names in **Standard delivery** v1. Use `saveWorkflow` to save a draft or publish a version. If you need a route from the old simulation, reconnect it on the canvas and simulate it before publishing. Set the new version as the default for future requirements.
3. Enable technical analysis on the board or invoke the node manually. Select queueing during import only when you intend to start work. Remove `design` from `setDefaults`. For workflows with a Design discussion, set `designMode` to `interactive` (default) or `automatic` in `createWithAnalysis` and import rows. Enable Design on the board to start queued AI designs. Verify the mode on the Design card.
4. Pass the latest prompt version to `bindRole` and any new bindings in `saveRole`. Preserve `alternatives` when updating a role. To pin a prompt, select a binding under **Workflows** and publish the version. Check the prompt version in the run history. Update role prompts to save the required documents and call `submit_pipeline_result` with a verdict and evidence for each criterion. Rerun outstanding stages that lack a verdict.
5. Replace calls to `confirm` and `sendBack` with `review`. Submit the current visit, run ID and review ID from the board. Refresh the review if a document or criterion changes. Pass the displayed criteria to `finalizeDiscussion`. Reopen legacy discussions that lack a recorded branch before sending another reply.
6. Open the report and check the criterion results. Verify a failed result stays in review until returned for changes or explicitly waived with a reason.
