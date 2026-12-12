# Teaching continuity after interruptions

## Goal and starting point

Keep the teacher's reply consistent with the learner's saved work across a disconnect, a pause and a fresh chat.
Start from main at `bfee3c8` plus the 24 staged pilot files. Preserve the existing unstaged proposals.
The pilot covered 38 simulated turns. It exposed three failures that a database check alone can miss.

The baseline review covered `runtime.ts`, `teacher-guidance.ts`, `teacher-decision.ts`, tracked operations and projection,
the shared teaching contract, the teacher skill, the evaluation cases and the corresponding tests.
The runtime sees tool calls and recorded help. Only the teacher sees the learner's message and controls the displayed text.
Use the existing records. No schema migration, new tool, grading change or scheduling change is necessary.

Automatic test-first mode is off. Use the pilot reproductions and add regression tests at the public runtime boundary.
Keep all learner stores synthetic and outside Git.

## Parallel implementation

1. **Recover a missed example.** Two teachers repeated the task after a disconnect.
   In `src/runtime.ts` and `src/teacher-guidance.ts`, route a focused shared rule on
   `study_resume` when the current decision is `fade_worked_example`. Reuse the decision's existing checks
   for timing, newer hints, learner progress and performance mode. Keep the existing assisted guidance.
   If delivery is uncertain after an interruption, disclose recorded assistance and ask once whether the example arrived.
   Wait before repeating material. If the learner already answered or described what arrived, follow that message.
   Preserve the assistance record in either case. Cover routing and exclusions in `tests/teacher-guidance.test.ts`.
2. **Report bookmark status accurately.** Two replies claimed a bookmark after parking failed.
   In `src/operations/tracked-projection.ts`, return the existing goal bookmark during reconstruction.
   Only a matching parked session and matching saved fields substantiate the requested bookmark.
   In `tracked-operations.ts`, keep the existing `INVALID_PHASE` refusal and state clearly that no bookmark changed.
   Leave the pending question intact. Test failed parking with a label, restart, and successful parking of
   unsubmitted work in `tests/mcp-server.test.ts`.
3. **Save the exact debrief question.** A teacher displayed an unsaved question and a later teacher replaced it.
   In `src/teacher-decision.ts` and the public catalog, make the next step explicit for a reasoning gap.
   Call `study_repair` with `action="repair"`, `explanation` and `reconstructionQuestion` before display.
   Require a successful receipt and present the returned `reconstructionPrompt.question` verbatim.
   On failure, withhold the unsaved question and recover the actual state. Never invent prior wording.
   Keep the slip path, explicit decline and mock score intact. Test the public mock journey and restart in
   `tests/teacher-decision.test.ts`.

## Integration and acceptance

The parent aligns the teacher skill, shared repair and pause instructions, and teacher protocol.
Use disjoint file ownership in the shared pilot checkout. Review each diff against the staged baseline.
Run focused tests serially, then `just check-full` once for the combined code, tests and package.
Check the public tool count stays at 15. Check the original index and both whitespace diffs.

Replay the three failure prompts with fresh teachers on isolated stores. Compare replies with ordered calls,
the actual bookmark, exposure counts, exact question wording and original evidence IDs.
Include a learner who already saw the example and one who pauses without declining.
Report any mismatch separately from automated test results. A teacher can still ignore the protocol.
Do not infer human retention from a simulated conversation.
