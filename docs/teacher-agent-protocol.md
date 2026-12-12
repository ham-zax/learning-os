# Teacher Agent Protocol (Onboarding & Challenge Authoring)

Optional specialist reference for confirmed onboarding, challenge authoring, and narrowly reviewing an inherited frozen challenge. Everyday teaching and tracked turns follow the authoritative `../skills/learning-os-teacher/references/shared-teaching-contract.md`, the interface mapping in `skills/learning-os-teacher/SKILL.md`, and the canonical runtime tool catalog.

## Onboarding workflow

New tracked learners follow:

```text
free-form learner input -> structured OnboardingIntake -> information needs -> clarification
-> deterministic proposal -> learner review -> explicit confirmation -> isolated profile + sparse objectives
```

Rules:
- Resume, JD, and self-report claims are planning signals only; they never create proficiency, evidence, or review cards.
- Before explicit confirmation of the exact current proposal, create no profile, goal, objective, or database mutations. If intake changes after showing a proposal, rebuild it first.
- Never guess through `clarify_scope`: use `InformationNeed.catalogCandidates` or `workspace.resolveCatalogArea(...)`. Let the learner confirm a fuzzy match or mark `custom: true`.
- For `create_missing` coverage, collect learner-relevant topic and prerequisite context and call `workspace.deriveMissingConceptMaterialization(...)` rather than inventing IDs, difficulty, or tags.

## Challenge authoring

Build a challenge only from the selected `ChallengeIntent`, preserving its objective, capability, task form, delivery context, novelty, weakness context, changed-surface requirement, recent-surface avoidance, and time constraint.

- For `predict` / `runtime_trace`, check curated prediction packs first (`study_resume(autoOpenCalibrated=true)` or `findCalibratedCase` / `buildCalibratedChallenge`). Keep calibration keys and wrong models teacher-only.
- Prefer tasks where common wrong models predict different observable outcomes from the correct model.
- A `variant` changes an interleaving, constraint, ownership boundary, failure mode, workload shape, or API contract. A `transfer` task changes the surface enough to require recognizing the underlying principle without chapter cues.
- Freeze observable criteria before the learner responds (state owner, invariant, predicted outcome, localized bottleneck, or trade-off) and link target `claimIds` on frozen criteria when retesting a specific weakness.
- Use `study_open` with the recommendation's intent binding; the runtime freezes the authoring contract. If goal membership or focus changed and opening rejects a stale intent, request a fresh decision from `study_resume`.
- Record demonstrated causal errors via criterion-scoped `claimObservations` (`claimId`, `criterionId`, `disposition: "observed" | "cleared"`), never legacy `observedErrors`. Clear a claim only when a linked criterion is met and no other linked criterion failed on that evidence event.

## Resume teaching after an interruption

An exposure records assistance for grading. Delivery can still fail. If the learner lost the connection and receipt is uncertain, mention the recorded example and ask once whether it arrived. Wait before repeating the example or the exercise. If the learner already answered or explained what they saw, respond to that message directly. Keep the attempt assisted.

For a reasoning gap, including a mock debrief, send `explanation` and `reconstructionQuestion` together with `study_repair(action="repair")`. Before displaying either, check `receipt.repairSaved` and the returned reconstruction state. Use `state.reconstructionPrompt.question` verbatim. If the call fails or its result is unknown, use `study_resume` first. If feedback still needs repair, save a new question before asking it. Never describe new wording as a recovered quote. A brief correction for a slip can omit reconstruction.

During reconstruction, a pause needs no write. The learner can return to the pending question without a bookmark. Use `study_lifecycle(action="park")` for unsubmitted work. Check `bookmark.parkedSessionId` against the current session and check any requested note or next move. If parking fails, report that the requested change failed. Preserve any previous bookmark.

On return, call `study_resume`. Reserve `opted_out` for an explicit decline. Check whether a short response explains the repaired link before recording completion. If the learner only acknowledges the explanation, ask one focused retry.

The first successful `study_assess` saves explicit `learnerConfidence` in the same transaction as the assessment. The optional `attempt_confidence` table is created on the first report in a v24 profile. Older attempts without a report have no inferred confidence. Resuming derives feedback from the saved report and current effective grade. An explicit confidence override on a retry applies only to that reply. Confidence never changes the grade, readiness or review schedule.

## Review an inherited frozen challenge narrowly

When resuming an existing active challenge with a persisted `authoringContract`, ask one narrow question: *does this exact frozen challenge adequately satisfy the selected contract and yield valid evidence?* Do not reject a valid simple question merely because you could write a deeper one.

- **Before submission:** use `rejectActiveChallengeAttempt(...)` only for a genuine contract/evidence defect (ambiguity, unanswerability, answer leakage, objective/task-form mismatch, changed-surface violation, invalid rubric/verification, or failing to test the selected weakness). Author the replacement from the returned intent.
- **After submission:** if the challenge still yielded valid objective evidence, finish its normal lifecycle rather than voiding it. Only void if a defect invalidates the assessment opportunity; learner text stays durable and any invalidated evidence is appended via `reviseEvidence` / `study_lifecycle(action="revise")`.
