# Teaching effectiveness pilot runbook (Track B)

Companion to the [teaching effectiveness plan](../agent-plans/2026-12-12-teaching-effectiveness-plan.md). The [learning-outcome reporting spec](../learning-outcome-pilot.md) defines the manifest v1 schema and score meanings. This document owns the **Track B controlled-comparison procedure, Phase 0 rehearsal record, denominator-safe reporting, and optional future cohort rules**.

> For personal learning, go straight to [Track A](../agent-plans/v1-wayfinder-map.md#track-a-personal-study). This procedure applies only to controlled comparisons. Freeze budgets, windows and progression thresholds before collecting outcomes.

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

### Selector rehearsal

**Check routing before writing private cases.** Use disposable profiles outside Git and public throwaway prompts. Record the client, serving build, teacher contract and curriculum version. Repeat on the intended client whenever the goals, settings or build change.

1. Choose two candidate objectives with matching scaffold packs. Use one single-objective goal per topic. Use separate clean runs for the two topic orders. Keep the teaching policy assignment separate from topic order.
2. At baseline, practice and simulated Day 7, call `study_resume` with the explicit `profile`, `goalId`, `oneEpisode: true` and `autoOpenCalibrated: false`. Finish pending work first. Disabling automatic opening leaves selection with the runtime.
3. At each new recommendation, check `state.intent` for the expected objective, capability and task form. Record `reasonKind` and `novelty` separately. Use the returned `intentBinding` with `study_open` and complete the throwaway attempt before advancing. Check the matching pack is available for practice.
4. Stop the rehearsal if any visit is unreachable, the form changes unexpectedly or another objective is selected. Revise the fixture or pairing and repeat both orders. Never relabel a visit, alter a due date or force a transfer designation.

**Historical result at `cf8caa2`.** The local study CLI repeatedly picked transactions first in a shared goal. With separate single-objective goals, both orders reached the following visits. Dates were simulated.

| Visit | Transactions then retries | Retries then transactions |
| --- | --- | --- |
| Baseline | `predict` / `runtime_trace` | `predict` / `runtime_trace` |
| Practice | Same capability and form | Same capability and form |
| Simulated Day 7 | Same form, `due_retrieval`, novelty `same` | Same form, `due_retrieval`, novelty `same` |

**Pair selection.** Use [transactions](../../knowledge/backend-systems/challenges/database-transactions-predict/scaffold/scaffold.json) and [retries](../../knowledge/backend-systems/challenges/retries-idempotency-predict/scaffold/scaffold.json) as routing examples. The [backend curriculum](../../knowledge/backend-systems/manifest.json) rates transactions at difficulty 3 and retries at 4, and lists transactions as a prerequisite for retries. Teaching one can therefore help on the other. Before using a pair for comparison, check both orders for shared solution steps and confirm the learner already has the prerequisites. Choose another pair if one lesson supplies the other’s answer. Shared task form alone cannot establish equal difficulty.

**How to interpret Day 7**

- The [planner](../../src/plan/today.ts) checks the goal’s transfer requirement, readiness, recent failures, weaknesses and diagnostics. The [selector](../../src/selection/selector.ts) computes the selection reason and novelty separately. Read both fields on each visit.
- The [outcomes report](../../src/evaluation/learning-outcomes.ts) can classify a gradable response as independent with valid retrieval, zero hints and no pre-response exposure even when novelty is `same`. The reviewer must check unfamiliarity separately.
- The [kernel](../../src/kernel/evidence.ts) considers only qualifying `transfer` events with valid unaided retrieval, a declared transfer basis and a previously unseen prompt surface and family. The latest qualifying result must be correct for `demonstrated`. Neither a goal setting nor a fresh-looking prompt grants credit. If kernel transfer is the intended endpoint, rehearse that path separately before enrollment.

### Write the private case sheet

For each objective prepare a baseline, separate study material and a delayed test. Add a fourth case only if planning a later check. Keep these private outside Git, curriculum discovery, teacher retrieval and the learner’s normal practice pool. The teaching client receives the assessment case and private rubric only when needed. Never provide the future case or solution to the teaching session.

| Field to freeze | Acceptance test |
| --- | --- |
| Objective and prerequisite | One observable decision. No need to learn a second library or unfamiliar syntax to answer one condition. |
| Baseline and follow-up | Same task form, reading burden, number of state changes, scoring opportunities and time budget. Different data, code and decision-bearing context. |
| Genuine change | Name the underlying invariant, a tempting wrong rule and a changed condition where those rules predict different observations. Reject a cosmetic rename or an item solvable by recognizing a title. |
| Independent verification | A second reader solves each prompt without its label or answer key. Run deterministic code, save expected output privately and reconcile alternate valid explanations before use. |
| Identity and provenance | Freeze hashes, family, surface, intended novelty, transfer rationale where applicable, criteria, accepted variants and exclusions. Check against the returned intent before opening. Keep rewordings in the same family. |
| Scoring | Prewrite a fully correct, partially correct, incorrect and ambiguous answer. Include a short valid explanation and a fluent false one. Have two reviewers score the anchors independently. Resolve disagreement before data collection. |

A precise output with a causal contradiction can earn partial credit only if the frozen outcome criterion is independently met. Two required criteria work for a prediction problem. **C1** covers the relevant observable outcomes. **C2** covers the mechanism that distinguishes the correct account from the tempting error. Both earn `correct`, one earns `partially_correct`, neither earns `incorrect`. Reserve `ungradable` for evidence that cannot be judged. Technical synonyms, diagrams and concise answers count when they establish the same criterion.

**Public calibration example only.** Given the two-customer trace in the plan, “both confirmed, zero left, because both used their earlier one” meets both. “Both confirmed and zero left because writes serialized the entire decision” meets C1 only. “Only one confirmed because zero remained” meets neither. If a necessary event was missing from the prompt, flag the item as ambiguous. Never reuse these examples in the pilot.

### Rehearse the delivery path

Run the approved cases in disposable state through the actual teaching client. Isolate the two teacher histories and keep the learner’s future tests out of practice. Use the same routing checks as above.

1. Verify the client’s `study_assess` schema includes `activeTimeSeconds` (added in `aaa20dd`). The [ordinary teacher instructions](../../skills/learning-os-teacher/SKILL.md) do not request timing. Give the operator the steps below and verify a saved value before relying on live chat.
2. Record help with `study_assist` before display. Pass `state.currentQuestionSeq` as `expectedQuestionSeq` to `study_respond` when committing the verbatim answer. Assess against the frozen criteria. Keep the rubric private and check the grade after repair and restart.
3. Time study attempts only. Use a learner-controlled timer for reading, thinking, writing and substantive feedback. Pause for interruptions, queues and tool waits. On the **first** `study_assess`, send the measured cumulative whole seconds so far as `activeTimeSeconds`. Omit unknown time. A retry cannot fill a missing value. If feedback time will be added after a correct answer, also send `closeIfComplete: false` on that first assessment.
4. Check `receipt.feedbackClosed`. Both open and closed feedback can project `state.phase: "completion"`. When feedback is still open, send the new cumulative total on the applicable `study_repair` action (`repair`, `reconstruct` or `close_feedback`). For example, 60 seconds followed by 45 seconds of repair means sending 105. Omitting time keeps the prior value. A fresh `study_resume` can close completed feedback.
5. Compare the learner’s timer with the saved total. If substantive feedback continued after closure or an interruption left only a partial total, flag the gap in the private sheet and withhold efficiency comparisons. Even `minimumCoverage: 1` checks only for recorded values on declared attempts. Never backfill estimates or count missing time as zero.
6. Run a dry report. Resolve every objective, attempt and evidence ID. Check missing time, assisted follow-up, non-return, correction and duplicate submission. Require one evidence record per intended single-objective assessment. Reconcile all study attempts against the session log.

#### Timing regression record

These historical checks used supplied seconds in isolated local state. They illustrate why recording time only at feedback closure failed.

| Synthetic path (baseline `cf8caa2` before `study_assess.activeTimeSeconds`) | Saved active seconds | Preserved assessment |
| --- | --- | --- |
| Correct, automatic closure (`closeIfComplete: true`) | `NULL` (unknown) | Correct |
| Same answer, deferred closure then `close_feedback` | 73 | Correct |
| **Deferred closure → simulated interruption → fresh `study_resume`** | **`NULL` (lost on auto-close at `tracked-projection.ts:635`)** | **Correct** |
| Short correction with no reconstruction | 83 | Incorrect |
| Repair followed by successful reconstruction | 87 | Incorrect |
| Repair followed by an explicit opt-out | 87 | Incorrect |
| Worked example, then correct answer and deferred closure | 91 | Correct with retrieval invalid for independent credit |

[Tracked operation tests](../../tests/tracked-operations.test.ts) and [client journey tests](../../tests/layer5-product-journeys.test.ts) cover the updated path, including default closure, disconnect and resume, cumulative updates, invalid values and read-only replays. They cannot establish that a teacher will supply the timer reading.

**Proceed to feasibility** once both orders work on the intended client, a second reader verifies the private cases, the dry report reconciles and no answer leaks, duplicate credit, unresolved scoring ambiguity or missed assistance records remain. Otherwise fix the affected step and repeat it in disposable state.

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

Copy the [version 1 manifest example](../learning-outcome-pilot.md#manifest) into private storage. Use one entry per learner and objective for the primary window with `studyTime.minimumCoverage` set to 1. Record a null follow-up until it exists. Set the intended timestamp exactly seven days after the relevant study block ends. The default window then covers Days 6–8. For Day 28 use a separate manifest with explicit `followUpWindow` bounds for Days 25–31. Keep richer details in a separate private sheet, since the schema rejects extra fields.

```bash
npm run -s eval:teacher -- list
npm run -s eval:teacher -- assessor-cases
npm run -s eval:teacher -- outcomes /absolute/private/path/manifest.json
```

The first two commands list development material. The third reads existing records. It checks the supplied follow-up against the declared window. The operator still verifies assignment, first-attempt selection, study-end timestamps and novelty. It makes no causal adjustment.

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
2. **Performance when independently assessed** — Report counts by grade and the mean among independent, gradable, in-window first attempts. Use the report’s 1, 0.5 and 0 convention. Show raw baseline, follow-up, exact criterion breakdown and paired changes. Use `meanInWindowIndependentScore` alongside `demonstratedIndependentSuccess`. Reconcile both with the private sheet.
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
