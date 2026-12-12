# Teaching effectiveness pilot runbook (Track B)

Companion to the [teaching effectiveness plan](../agent-plans/2026-12-12-teaching-effectiveness-plan.md). The [learning-outcome reporting spec](../learning-outcome-pilot.md) defines the manifest v1 schema and score meanings. This document owns the **Track B controlled-comparison procedure, Phase 0 rehearsal record, denominator-safe reporting, and optional future cohort rules**.

> **Scope note (Track A vs. Track B):** Personal learning (**Track A**) requires none of the trial protocol below — complete the lightweight 7-day personal study loop directly on live `:3093` per the [v1 wayfinder map](../agent-plans/v1-wayfinder-map.md). Use this runbook only when running a controlled **Track B** comparison. All budgets, windows and progression thresholds below are design choices to freeze before collecting outcomes.

## 1. Freeze a question and a comparison

**Track B feasibility question (N=1).** Can one learner complete two comparable lessons on single-objective pilot goals, return after a week, and solve fresh cases under each policy? Which decisions can they now make without help? This first controlled run measures feasibility and provides two personal case histories; it does not support changing product defaults.

**Optional later comparative question (multi-learner cohort).** Among consenting adults learning unfamiliar programming concepts, does offering curated support increase the probability of demonstrating a correct independent solution with a sound explanation in the Day 7 window, at a comparable study budget?

| Constant | A · `current_teaching` | B · `curated_scaffold` |
| --- | --- | --- |
| Teacher, build, model settings, source snapshot, exercise form, feedback rules, available minutes, assessment policy | Ordinary teaching with the current teacher’s explanations and hints. Withhold the curated pack. Honor direct requests, including examples. | Same ordinary teaching. When the learner asks for help, cannot start or needs the offered instruction, make the matched pack available. Offer a worked example, a completion, or neither according to need. |
| If the learner is already ready | Proceed independently. | Proceed independently. A skipped pack remains in B. |
| If a learner wants to stop | Pause or end as requested and preserve the record. | Same. Declining a pack never loses credit. |

The comparison estimates the value of **offering this package**. An improvised example in A and a declined pack in B are informative. Log both. Comparing people who accepted help with those who declined would mix prior difficulty with the effect of help. If nobody uses the pack, report that the intervention was barely delivered and investigate why.

**Roles.** For a multi-learner cohort, an author freezes cases, an operator delivers the protocol, and a reviewer grades de-identified answers without seeing condition or teaching transcript. One person can run an initial Track B rehearsal or feasibility check. If the author or teacher must also grade, disclose that limitation and obtain independent review before making a comparative claim.

## 2. Prepare and rehearse before inviting a learner

### Write the private case sheet

For each objective prepare a baseline, separate study material and a delayed test. Add a fourth case only if planning a later check. Keep these private outside Git, curriculum discovery, teacher retrieval and the learner’s normal practice pool. The teaching client receives the assessment case and private rubric only when needed. Never provide the future case or solution to the teaching session.

| Field to freeze | Acceptance test |
| --- | --- |
| Objective and prerequisite | One observable decision. No need to learn a second library or unfamiliar syntax to answer one condition. |
| Baseline and follow-up | Same task form, reading burden, number of state changes, scoring opportunities and time budget. Different data, code and decision-bearing context. |
| Genuine change | Name the underlying invariant, a tempting wrong rule and a changed condition where those rules predict different observations. Reject a cosmetic rename or an item solvable by recognizing a title. |
| Independent verification | A second reader solves each prompt without its label or answer key. Run deterministic code, save expected output privately and reconcile alternate valid explanations before use. |
| Identity and provenance | Freeze hashes, family, surface, novelty, reason for any transfer designation, criteria, accepted variants and exclusions. Keep rewordings in the same family. |
| Scoring | Prewrite a fully correct, partially correct, incorrect and ambiguous answer. Include a short valid explanation and a fluent false one. Have two reviewers score the anchors independently. Resolve disagreement before data collection. |

A precise output with a causal contradiction can earn partial credit only if the frozen outcome criterion is independently met. Two required criteria work for a prediction problem. **C1** covers the relevant observable outcomes. **C2** covers the mechanism that distinguishes the correct account from the tempting error. Both earn `correct`, one earns `partially_correct`, neither earns `incorrect`. Reserve `ungradable` for evidence that cannot be judged. Technical synonyms, diagrams and concise answers count when they establish the same criterion.

**Public calibration example only.** Given the two-customer trace in the plan, “both confirmed, zero left, because both used their earlier one” meets both. “Both confirmed and zero left because writes serialized the entire decision” meets C1 only. “Only one confirmed because zero remained” meets neither. If a necessary event was missing from the prompt, flag the item as ambiguous. Never reuse these examples in the pilot.

### Rehearse the delivery path

1. Use isolated synthetic state. Pin the actual client, teacher contract and source version. Run separate sessions for the arms. Verify approved material access, assistance receipts and restart behavior. Avoid any production cutover as part of the experiment.
2. Use **single-objective pilot goals** to control delivery order cleanly. For private authored items, call `study_resume` with `oneEpisode: true` and `autoOpenCalibrated: false`, then use the matching returned `intentBinding` with `study_open`. The selector still owns objective, task form and novelty; turning auto-open off does **not** select an arbitrary objective inside a shared goal. Resume pending work first. If a visit cannot be delivered, record the mismatch and fix the fixture before enrolling anyone. Never override evidence or label a different objective as the intended one.
3. For each rehearsal, keep profile and goal explicit, use the saved question sequence for `study_respond`, commit verbatim and use `study_assess` with the actual met criteria, result and rationale. Keep rubric details private. Check the original grade again after repair and restart.
4. Time study attempts only. Start when the learner begins attending to the task. Include reading, thinking, writing and substantive feedback. Pause for interruptions, queues and tool waits. Use a learner-controlled timer. Record cumulative active seconds once at the valid closing step. Keep unmeasured time unknown.
5. **Active-time recording (`activeTimeSeconds` on `study_assess` — implemented in source).** `study_assess` now accepts optional `activeTimeSeconds` ([catalog.ts](../../src/mcp/catalog.ts), [tracked-operations.ts](../../src/operations/tracked-operations.ts)) so timed study attempts persist cleanly under default auto-close (`closeIfComplete: true`) as well as deferred closure (`closeIfComplete: false`), surviving a disconnect where `study_resume` auto-closes feedback at [tracked-projection.ts](../../src/operations/tracked-projection.ts). Omitting `activeTimeSeconds` leaves `time_spent_seconds` as `NULL`, retries are strictly read-only, and subsequent `study_repair` actions (`repair`, `reconstruct`, `close_feedback`) can overwrite with a cumulative total (or preserve the saved value when omitted). On builds predating this fix (including live `:3093` on `049d55f`), `study_assess` lacked `activeTimeSeconds`, so run timed Track B comparisons only on a build containing the fix.
6. Run a dry report. Resolve every referenced objective, attempt and evidence ID. Check missing time, assisted follow-up, non-return, correction and duplicate submission. Require one evidence record per intended single-objective assessment. Verify no study attempt is omitted or counted twice. The manifest checks cannot detect a study attempt that was silently left out.

#### Observed in Phase 0 synthetic checks (`cf8caa2`)

All checks below ran in isolated synthetic local state with simulated dates and supplied test times. They do not measure a person, seven days of real human learning, or a hosted client.

**1. Selector routing rehearsal (local study CLI, single-objective pilot goals):**

| Visit | Transactions → Retries | Retries → Transactions |
| --- | --- | --- |
| Baseline | ✅ | ✅ |
| Practice | ✅ | ✅ |
| Simulated Day 7 | ✅ | ✅ |
| Correct task form (`predict` / `runtime_trace`) | ✅ | ✅ |
| Automatic transfer designation | ❌ | ❌ |

- A shared multi-objective goal repeatedly selected `database-transactions` first; single-objective pilot goals cleanly controlled `AB` / `BA` order.
- Both simulated Day-7 visits selected `due_retrieval` with `novelty: "same"` rather than `transfer_needed`, because `transfer_needed` outranks `due_retrieval` only when `candidate.transfer === "required"` ([selector.ts](../../src/selection/selector.ts)) — `"eligible"` falls below `isDue`.
- **Outcome-report implication:** `eval:teacher -- outcomes` checks `retrieval_valid === 1 && hint_level === 0 && preResponseExposures === 0` ([learning-outcomes.ts](../../src/evaluation/learning-outcomes.ts)) and does **not** filter on `novelty === "transfer"`. Independently authored unfamiliar Day-7 cases therefore score validly in the outcome report, but the kernel’s `transfer_state` column will not flip to `demonstrated` automatically unless the pilot goal configures required transfer.

**2. Active-time persistence checks (baseline `cf8caa2` reproduction + post-fix Vitest verification):**

| Synthetic path (baseline `cf8caa2` before `study_assess.activeTimeSeconds`) | Saved active seconds | Preserved assessment |
| --- | --- | --- |
| Correct, automatic closure (`closeIfComplete: true`) | `NULL` (unknown) | Correct |
| Same answer, deferred closure then `close_feedback` | 73 | Correct |
| **Deferred closure → simulated interruption → fresh `study_resume`** | **`NULL` (lost on auto-close at `tracked-projection.ts:635`)** | **Correct** |
| Short correction with no reconstruction | 83 | Incorrect |
| Repair followed by successful reconstruction | 87 | Incorrect |
| Repair followed by an explicit opt-out | 87 | Incorrect |
| Worked example, then correct answer and deferred closure | 91 | Correct with retrieval invalid for independent credit |

Both clean assessment responses projected `completion`, so callers inspecting deferred closure must check `receipt.feedbackClosed` rather than `state.phase`. **Post-fix status:** Optional `activeTimeSeconds` on `study_assess` is now implemented and verified in [tracked-operations.test.ts](../../tests/tracked-operations.test.ts) and [layer5-product-journeys.test.ts](../../tests/layer5-product-journeys.test.ts) across omitted time (`NULL`), `0` and positive integers under default auto-close, `closeIfComplete: false` surviving disconnect + `study_resume` auto-close, `repair`/`reconstruct`/`close_feedback` overwrite, invalid-value rejection, and read-only replay.

**Gate to start Track B** — Optional `activeTimeSeconds` on `study_assess` is verified in source (run timed comparisons on a build containing it). Remaining gates: author and second-reader-verify private matched cases, confirm all chosen visits on single-objective pilot goals are reachable in rehearsal through the actual teaching client with no leaked answers, duplicate credit, unresolved scoring ambiguity or failed assistance records. Never insert time estimates into the database or claim the existing report has them.

## 3. Run a bounded Track B feasibility pilot

Obtain explicit opt-in covering the learning goal, optional data collection, review access, withdrawal and deletion arrangements. New tracked curricula still require learner confirmation before profile creation. Keep personal stores outside Git via `LEARNING_OS_DATA_DIR`. Use pseudonymous IDs and store the identity key separately. Prefer criterion-level notes to transcripts. Agree a deletion date for study copies before collecting them. Leave ordinary learner history under the learner’s control.

| When | Action | Record |
| --- | --- | --- |
| Before allocation | Screen for prior exposure and accessibility needs. Give both independent baselines before the first study block. Keep initial feedback comparable. If either is already fully mastered, record the ceiling and use a predesignated replacement pair or stop. | Familiarity, supports, task IDs, first answers and baseline results. Include any required baseline repair as prior contact. |
| After eligibility | Flip one coin for which objective receives B and another for which is studied first. Write down the assignment before teaching. Use separate teacher contexts and single-objective pilot goals. | Objective, arm, order and any cross-topic overlap. Never switch arms after seeing performance. |
| Day 0 | Offer up to 15 active minutes per objective with a break between. Use the same time limit, feedback policy and support trigger in both. Let the learner finish earlier. | Every study attempt, actual minutes, most intensive help, whether the pack was offered, accepted, completed or declined, and any technical failure. |
| Days 1–6 | Keep regular reviews available. Avoid revealing the held-out tasks. Ask about outside practice without policing it. | Intervening attempts, exposures, self-reported practice and time. Keep unknowns visible. |
| Day 7, allowed 6–8 days after the end of each study block | Give the fresh, unlabelled case first, before review on that visit. Allow up to 8 minutes each, under identical resource rules. Capture the first committed answer before feedback. | Timing, first grade, C1 and C2, hint/exposure status, deviations and voluntary confidence before feedback if provided. |
| After measurement | Provide correction or assistance as wanted. Ask “Where did the help make you more capable?” and “Where did it get in your way?” | One concrete example, optional effort rating on a fixed 1–5 scale, whether they want another session and whether they actually return. |
| Optional Day 28, allowed 25–31 days | Use a third unseen assessment form. Keep this analysis separate and log all intervening practice. | Same fields, including actual gap since last contact. Report selective return. |

The proposed burden is at most 62 active minutes for two 8-minute baselines, two 15-minute study blocks and two 8-minute follow-ups, plus setup, breaks, required repairs and any regular reviews. End sooner on request. Record interruptions and overruns. Keep accommodations constant. For prediction checks allow scratch notes created during the check and no solution lookup, code execution or assistant hints before commitment. A later debugging study should explicitly permit the tools necessary for debugging.

If help is requested on a check, provide it and record it before display. Preserve the assisted status. If the learner pauses, keep the question pending. If a prompt is flawed, withhold judgment and investigate. Never replace a failed measurement with the best of multiple tries.

## 4. Report exactly what happened

Copy the [version 1 manifest example](../learning-outcome-pilot.md#manifest) into private storage. Use one entry per learner and objective for the primary window with `studyTime.minimumCoverage` set to 1. Record a null follow-up until it exists. Set the intended date from the end of the relevant study block. Use a separate manifest for a later window. Keep richer details in a separate private sheet, since the schema rejects extra fields.

```bash
npm run -s eval:teacher -- list
npm run -s eval:teacher -- assessor-cases
npm run -s eval:teacher -- outcomes /absolute/private/path/manifest.json
```

The first two commands list development material. The third reads existing records. It performs no assignment, novelty audit, causal adjustment or seven-day eligibility filter. The operator must validate these separately.

**Private sheet, one row per assigned objective (for Track B comparisons)**

```text
entryId | pair | arm | order | build and model | item hashes | eligibility
baseline time and grade | study end UTC | study IDs and seconds | help offered and used
review contacts | outside practice | actual follow-up UTC | last-contact gap
C1 | C2 | original grade | independent | in window | blinded grade | disagreement
returned | effort | interruption or deviation | next decision
```

Retain attempted assignments with no usable baseline in a screening log. The manifest requires an existing baseline reference. Check objective and time consistency in each entry, including corrected references. The report’s `elapsedDays` starts at baseline. Its `delaySeconds` starts at the last recorded contact. Neither replaces calculating the study-end window. A Day 7 check after a Day 6 review is still a valid ordinary-use check. Flag gaps of at least seven full days separately. Never set kernel durability or transfer from this sheet.

### Read three numbers together

1. **Demonstrated independent success** — Count assigned objectives with a first, in-window, independently correct response meeting both criteria. Divide by all assigned objectives whose window has closed. Keep assignment fixed. This is a joint measure of returning and demonstrating the skill. Absence provides no demonstrated success and receives no numerical learning grade.
2. **Performance when independently assessed** — Report counts by grade and the mean among independent, gradable, in-window first attempts. Use the report’s 1, 0.5 and 0 convention. Show raw baseline, follow-up, exact criterion breakdown and paired changes. The built-in mean may include out-of-window entries. Filter by the private sheet for the planned analysis.
3. **Opportunity and cost** — Show assigned, due, returned, on-time, assisted, independent, ungradable, invalidated, missing and late counts with denominators. Show actual study and review minutes, timing coverage, help and effort alongside results. Report independent-eligible counts separately from the overlapping timing categories. Suppress efficiency comparisons when study time is incomplete or zero.

**Illustration with invented counts.** Five objectives per arm are due. A has three independent correct answers and two independent misses. B has two independent correct answers, two assisted answers and one non-return. The observed independent mean is 0.60 for A and 1.00 for B. Yet A has three demonstrated successes out of five and B has two. B’s unaided performance on the other three is unknown. Its possible success count ranges from two to five if those three could have been measured independently. The data do not establish which policy teaches better.

## 5. Decide the next action before seeing results

| Finding | Action |
| --- | --- |
| Exposure unrecorded, answer leaked, wrong profile, fabricated state, or an answer marked correct despite a blocking contradiction | Stop the affected path. Preserve the audit trail, review the error and rerun a fresh synthetic case before proceeding. |
| Unmatched tasks, prior mastery, out-of-window check, missing timing, absent return or no meaningful contrast between arms | Report exactly what is still interpretable. Repair feasibility or recruitment before attempting a policy comparison. |
| Better assisted work with a repeated error later | Review which decision the teacher supplied. Test one smaller intervention on a fresh pair. |
| Strong later reasoning in both conditions | Check ceiling and burden. Keep the simpler approach unless the learner prefers otherwise. |
| Weaker delayed reasoning or unacceptable frustration after the candidate | Return to the usual approach for this learner. Examine prior knowledge, case difficulty and actual help before attributing harm. |
| Both paths feasible and the learner wants to continue | Repeat on a fresh matched pair or proceed to optional cohort planning. One favorable pair never promotes a default. |

**Closeout form** — “We observed ___ independent successes among ___ due opportunities under A and ___ among ___ under B. The learner could now ___. The remaining error was ___. Study time and return differed by ___. Missing evidence could change the interpretation because ___. Our next decision is ___ and the observation that would reverse it is ___.”

## 6. Optional future track: before changing a product default

**Optional multi-learner research stage.** None of the requirements below apply to Track A personal study or a single-learner Track B feasibility check. Adopt this prospectively specified comparison only if feasibility and grading checks pass and changing a product default for broader learners is actually proposed. The [CONSORT extension for feasibility trials](https://www.bmj.com/content/355/bmj.i5239.full) motivates explicit progression criteria. [Baseline analysis guidance](https://pubmed.ncbi.nlm.nih.gov/30635021/) motivates retaining pre-instruction performance. Neither source prescribes these product thresholds.

1. **Define the population and unit.** Enroll consenting adults with the relevant prerequisites and unfamiliar target skills. Randomize **learners** to A or B within baseline and topic strata after eligibility. Give both arms the same set of matched topics and counterbalance form order. This avoids assigning a whole topic to one arm and limits carryover. Keep grading blind to assignment.
2. **Freeze the trade-off.** Example for discussion before enrollment — a worthwhile improvement is at least 10 percentage points in demonstrated independent success, with at most two additional active study minutes per objective and at most a five-point drop in on-time return. Confirm these values with learners and maintainers. They express a proposed cost preference, with no claim of empirical optimality.
3. **Size the study.** Use feasibility data to estimate follow-up rates, baseline success, variability across people and within-person correlation. Simulate the planned allocation and analysis for plausible effects and attrition. Target at least 80% power at a two-sided 5% level for the agreed minimum effect against zero. Separately assess the precision needed for burden and return limits. Freeze sample size and analysis date before enrollment. An underpowered run remains exploratory.
4. **Prespecify analysis.** Give each learner equal weight. For each, compute the fraction of assigned objectives demonstrating independent success by window close. Estimate the adjusted difference between arms with baseline score and randomization strata as prespecified covariates, using a learner-level regression and robust 95% confidence interval. Show unadjusted counts and differences too. Report independent-only results and best/worst bounds for unknown unaided performance. Recall that selective return can bias the independent-only comparison.
5. **Audit grading.** Double-score all feasibility cases and a blinded random sample per arm in the larger study. Also examine every suspected false correct separately. Report agreement by criterion, grade confusion counts and adjudications. Preserve original grades and use the supported correction process for confirmed errors. If plausible alternative grades reverse the decision, hold the rollout.
6. **Apply the rule.** Expand gradually only if the adjusted estimate reaches the agreed minimum, its interval excludes zero in the favorable direction, cost and return intervals remain within the agreed limits, and independent-only reasoning and integrity checks raise no material concern. If the upper bound falls below the worthwhile benefit, retire or narrow the candidate. Otherwise hold the current default if any expansion condition remains unmet. Keep later checks and subgroup analyses exploratory unless independently powered.
7. **Monitor after rollout.** Repeat the blinded audit after a teacher-model, contract, pack or grading change. Revert to the pinned prior policy if exposure integrity fails or a prespecified harm limit is crossed. Keep original learner data intact. Report the population, capability, resources, actual delay and comparator with every outcome claim.
