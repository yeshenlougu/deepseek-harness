---
kind: upgrade-guide
description: "Pipeline approvals refer to a specific result and document revision."
---

# Review pipeline results before advancing

English | [中文](guide.zh.md)

## Change

Completing an Agent turn and saving Markdown used to advance most requirements. The pipeline now checks a structured verdict and each acceptance criterion. Design, audit and acceptance wait for owner review by default. Old results without a verdict stay unverified. Editing a document creates a revision and invalidates the earlier decision.

Initial analysis now respects the board switch and global pause. Importing titles registers them without automatically running Agents.

Profile storage version 2 pins published workflows. The Host saves the original JSON value in `requirements_pipeline_v1_backup` before replacing the original unit. Older plugins cannot open the upgraded unit. Existing items wait for manual resumption.

## Migration

1. Stop all older Hosts using this profile. After starting the new plugin, verify the backup and check the workflow version on an existing requirement. Resume each item explicitly.
2. Enable technical analysis on the board or invoke the node manually. Select queueing during import only when you intend to start work.
3. Update role prompts to save the required documents and call `submit_pipeline_result` with a verdict and evidence for each criterion. Rerun outstanding stages that lack a verdict.
4. Replace calls to `confirm` and `sendBack` with `review`. Submit the current visit, run ID and review ID from the board. Refresh the review if a document or criterion changes. Pass the displayed criteria to `finalizeDiscussion`. Reopen legacy discussions that lack a recorded branch before sending another reply.
5. Open the report and check the criterion results. Verify a failed result stays in review until returned for changes or explicitly waived with a reason.
