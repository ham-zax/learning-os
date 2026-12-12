# How Learning OS will test and improve its teaching

**Decision proposal · 12 December 2026 · Adult programming learners · Source reviewed through `cf8caa2` (live `:3093` serving `049d55f`, Contract `1.4.1`)**

A week after a lesson, can the learner solve an unfamiliar problem, explain the decisive step, and recognize when the same rule would fail? How much help, study time and frustration did it cost to get there?

**Separate personal learning from comparative research.** Two distinct tracks prevent research ceremony from blocking real study:

- **Track A — Personal learning (start immediately).** Complete the lightweight 7-day personal study loop on live `:3093` (`049d55f`, Contract `1.4.1`) using the current teacher, log genuine teaching friction, test yourself independently on an unfamiliar problem on Day 7, and decide what deserves improvement on Day 8. No power analysis, research team, or elaborate timing sheet is needed. See the [v1 wayfinder map](v1-wayfinder-map.md).
- **Track B — Teaching effectiveness research (separate, opt-in track).** Run controlled scaffold comparisons (`current_teaching` vs. `curated_scaffold`), single-variable adaptive teaching experiments, assessor calibration, durability checks, and — only when justified — multi-learner comparisons before changing product defaults. See the [Track B pilot runbook](../research/teaching-effectiveness-pilot.md).

**First Track B deliverables** — Optional `activeTimeSeconds` on `study_assess` is now implemented and verified in source (surviving default auto-close and disconnects); next, author one private, reviewed pair of parallel tasks on single-objective pilot goals and rehearse on a build containing the fix. No human outcome is claimed here.

## 1. What excellent teaching should look like

A learner sees two customers reserve the last seat. Both read one seat before either writes. Each accepts the booking and writes its saved count minus one. The learner says, “The final count is zero, so only one sale succeeded.”

A teacher who checks only the counter gives false credit. A teacher who immediately explains locking misses the chance to find out what the learner believes. The useful distinction is between **the final value** and **the decisions already made**.

| What the learner actually says | A useful teacher turn | What changes next |
| --- | --- | --- |
| “Zero.” | “What does each customer hear back?” | Ask once if the original task required both results. Preserve the learner’s own reasoning. |
| “Zero means just one sold.” | After commitment, “Zero is right. Both customers heard yes. Each wrote zero from a private copy of one. Which event would you count to check for overselling?” | Credit the prediction it earned. Repair the inference about sales. |
| “I can’t keep track of the two customers.” | “Let’s separate the shared value from each customer’s copy.” Draw the first two reads on a different example and leave one update blank. | Record the help before showing it. If the learner fills the gap, withdraw that support. |
| “Both succeed because each uses the original one. I’m guessing.” | “That reasoning holds. The second write replaces zero with zero, so the counter hides the second acceptance.” | End the explanation. Uncertainty alone calls for no extra quiz. |
| “Just show me.” | “Both accept. Each computes one minus one. The second zero overwrites the first. Two promises were made against one seat.” | Respect the request. Offer another attempt only when wanted. |
| “The check and write need to share the same protection.” | If a deeper challenge is wanted, “Could a system still be correct if it lets both customers read first? Defend one design.” | Accept a conditional update whose result controls confirmation. Avoid teaching a single locking syntax as the only solution. |

This is a **public development example** of a deterministic interleaving. It cannot serve as a secret test or establish the behavior of a particular database. See the [executable case audit](../research/pack-variant-audit.md).

### What to borrow from good teachers

[Oxford tutorials](https://www.ox.ac.uk/admissions/undergraduate/applying/for-parents-and-families/what-is-learning-at-oxford-like) and [Cambridge supervisions](https://www.undergraduate.study.cam.ac.uk/supervisions-and-assessment) describe preparation, discussion and feedback on the learner’s work. These descriptions inspire the following practices. They establish no advantage for a particular university or AI tutor.

- **Preparation.** Start with something the learner produced, such as a prediction, a failing test or a design sketch. When they lack a starting point, demonstrate the first step.
- **Defense.** Ask for the assumption that makes an answer work. Change one assumption and let the learner revise. Use this when the goal includes judgment and dialogue is welcome.
- **Apprenticeship.** Show the hidden expert decision. Give the learner responsibility for that decision on the next case. Remove the diagram, labels or partial solution once they can supply the reasoning.
- **Feedback.** State what held up, identify the first consequential mistake, and suggest one way to detect it next time. Close when the learner has demonstrated the target or declines more work.
- **Return.** Begin the later check without the earlier diagram, category label or leading hint. Ask about the learner’s experience after the answer. Measure whether they would choose another session.

A short, direct explanation can be excellent teaching. Requiring a dialogue on every turn makes the teacher harder to use. For a strict interview or mock, save instruction for debrief. Ad-hoc questions and codebase explanations remain ungraded.

## 2. What the research supports

This is a targeted synthesis for a product decision, using original papers, indexed abstracts and recent preprints available on 12 December 2026. Searches covered programming instruction, AI-assisted work, tutoring, feedback, retrieval and transfer. Priority went to evidence with a comparison group and an assessment after support was removed. The studies differ in task, population and delay. Their effect sizes cannot be added or used to forecast a Learning OS gain.

| Evidence and limits | Decision for Learning OS | Observation that would change the decision |
| --- | --- | --- |
| [Margulieux et al., 2020](https://link.springer.com/article/10.1186/s40594-020-00222-7) found better formative results and fewer failures or withdrawals in an introductory Java course using subgoal labels. Mean exam performance showed no significant advantage. Sections were not randomly assigned. | Name the expert step in novice examples. Remove the label at assessment. | If learners succeed only with labels, test a smaller step between demonstration and independence. |
| [Xie, Nelson & Ko, 2018](https://faculty.washington.edu/ajko/papers/Xie2018TracingStrategies.pdf) tested explicit tracing with 24 novices. Externalizing intermediate values improved performance on the tracing problems studied. | When state tracking fails, offer a tiny trace table. Ask the learner to choose the next row. | If the learner tracks state correctly but applies a wrong rule, use a counterexample instead. |
| [Atkinson et al., 2003](https://eric.ed.gov/?id=EJ678596) found transfer gains in two experiments combining faded steps with principle prompts. [Bisra et al., 2018](https://eric.ed.gov/?id=EJ1186664) found an average benefit from prompting self-explanation across varied settings. | Test one “why here?” prompt at a decision point after the initial pack comparison. The combined intervention leaves the contribution of each part uncertain. | Longer explanations with unchanged delayed reasoning or lower return argue against routine prompting. |
| [Sinha & Kapur, 2021](https://eric.ed.gov/?id=EJ1308129) found an average benefit for problem solving followed by instruction, with variation by learners and implementation. [Freeman et al., 2014](https://pubmed.ncbi.nlm.nih.gov/24821756/) studied active undergraduate STEM classrooms. | Offer a brief prediction before instruction when the learner can generate an approach. Use that approach in the explanation. | If the learner lacks a prerequisite or asks for the answer, demonstrate. Classroom evidence cannot prescribe a number of chat turns. |
| [Wisniewski et al., 2020](https://pubmed.ncbi.nlm.nih.gov/32038429/) found substantial variation by feedback content. [Butler et al., 2008](https://pubmed.ncbi.nlm.nih.gov/18605878/) found that feedback helped retain low-confidence correct answers on factual tests. | Target the incorrect inference. Briefly confirm sound but uncertain reasoning. Use volunteered or optional pre-feedback confidence. | If confidence prompts interrupt work without changing useful feedback, drop the prompts. Keep grading unchanged. |
| [Roediger & Karpicke, 2006](https://pubmed.ncbi.nlm.nih.gov/16507066/) found better delayed recall after retrieval practice on prose. [Cepeda et al., 2006](https://pubmed.ncbi.nlm.nih.gov/16719566/) found spacing depended on the desired retention interval. | Revisit knowledge independently. Separate calendar follow-up from time since last exposure. A week is a practical study window. | A good Day 7 result after Day 6 rehearsal supports performance under ordinary review. It gives little evidence of a week without practice. |
| [Pan & Rickard, 2018](https://pubmed.ncbi.nlm.nih.gov/29733621/) found transfer varies with the relationship between tasks and initial retrieval performance. [Brunmair & Richter, 2019](https://pubmed.ncbi.nlm.nih.gov/31556629/) found mixed practice effects depend on content and similarity. | Test discrimination between plausible alternatives after each is understood. Change a condition that changes the correct decision. | If removing the chapter title destroys accuracy, teach selection cues before adding more topics. |
| [Kestin et al., 2025](https://www.nature.com/articles/s41598-025-97652-6) found a purpose-built tutor improved post-lesson results in a randomized undergraduate physics study. [Bastani et al., 2025](https://pmc.ncbi.nlm.nih.gov/articles/PMC12232635/) found unrestricted AI improved math practice while subsequent unaided performance suffered. Guardrails mitigated that harm. | Treat access to answers, teacher behavior and timing of the test as part of the intervention. Assess unaided. | High practice accuracy paired with poorer independent results triggers a review of answer exposure and dependence. |
| [Shen & Tamkin, 2026](https://arxiv.org/abs/2601.20245) report weaker code reading, concepts and debugging after AI-assisted library learning. [Maier et al., 2026](https://arxiv.org/abs/2605.04779) estimate a productivity benefit and an uncertain learning effect across programming studies. Both are preprints. | Separate “finished the task” from “can explain, debug and adapt it alone.” Track each capability separately. | Better tracing alone cannot justify claiming improved implementation or debugging. |
| [Hou et al., 2026](https://arxiv.org/abs/2609.22993), a preprint involving 131 adults on three Python tasks, reports less frustration with contingent support than with question-only tutoring. Its interaction results leave delayed learning open. | Try taking over incidental work while leaving the key decision to the learner. | If the teacher supplies that decision or the learner disengages, revise the help and test again. |

**How to resolve the apparent conflict.** The physics tutor, unrestricted math assistant and coding tools gave learners different responsibilities and measured different outcomes. A useful design question is *which decision did the learner still have to make?* It can be reasonable to provide a diagram, a syntax reminder or boilerplate while leaving the central inference open. In a tracked attempt the kernel still records applicable help. The teacher cannot waive it because the help felt small.

## 3. Turn evidence into teacher behavior

Use the following as a review rubric and a queue of Track B experiments. The first controlled scaffold comparison adds only access to the existing curated packs. Freeze every other instruction across conditions.

| Signal | Proposed response | Stop or switch when | Check later |
| --- | --- | --- | --- |
| Cannot read the prompt or notation | Clarify the task in ordinary language. Separate one prerequisite. | They can start, or request direct teaching. | Can they start a new case without that support? |
| Plausible approach and wants to reason | Elicit a prediction and its reason before showing the outcome. | A sufficient answer is given, even a wrong one. | Can they identify a condition that reverses it? |
| Vague but potentially correct | Ask one neutral clarification tied to an unmet criterion. | Enough evidence exists. If ambiguity remains, report the limit. | Audit whether the question leaked the missing step. |
| Correct conclusion, faulty model | Preserve the conclusion. After assessment, contrast two cases that the false rule predicts identically. | They explain why the cases diverge, or opt out. | Does the same error reappear on a new case? |
| Repeated confusion after hints | Change representation once, such as code to timeline. Offer a worked example or a pause. | They can do the next meaningful step. Avoid repeated rewordings. | How much help is needed on comparable work? |
| Fluent and accurate | Confirm briefly. Offer a changed constraint or stop. | The agreed goal is met. | Look for independent performance on a later unfamiliar task. |
| Interruption or fatigue | Recover saved state. Check uncertain delivery once. Honor pauses and explicit declines separately. | The learner has chosen whether to continue. | Did a fresh teacher resume the right question without duplicate credit? |

### A second example where the intervention should differ

A learner debugging an asynchronous upload says, “I put `await` inside the callback, so the banner must appear last.”

1. **Find the decision.** The learner may know what happens inside one callback yet be mistaken about what its caller waits for. Ask for the order of the banner and uploads if that evidence is missing.
2. **Choose the representation.** For a timing problem, draw separate rows for caller and callbacks. For an ownership mistake, contrast a caller that ignores callback return values with one that collects promises and waits for them.
3. **Leave a real choice.** In practice, let the learner choose between sequential work and waiting for concurrent work. Ask which requirement their choice satisfies. Either can be defensible under different constraints.
4. **Verify and stop.** A passing happy-path run can conceal the error. Ask for a controlled case where one completion is delayed. A correct test plus a causal explanation ends the repair. A later unseen case can establish independence.

These examples show the **same symptom requiring different teaching**. A learner who loses track of events needs help representing state. A learner with an incorrect rule needs a case where that rule fails. Check the diagnosis against the learner’s reply before treating it as a recurring misconception.

## 4. Two-track roadmap

### Track A — Personal learning (start immediately)

Do not wait on Track B telemetry fixes or controlled trial setup to start learning.

- Run the 7-day personal study loop on live `:3093` (`049d55f`, Contract `1.4.1`) with the current teacher.
- Study naturally, log genuine teaching friction, and complete an independent check on an unfamiliar case on Day 7.
- Review what actually helped or got in the way on Day 8 before changing prompts, packs or product defaults.

### Track B — Controlled teaching research (opt-in, staged)

#### Phase 0 — Rehearsal status and engineering readiness

Synthetic Phase 0 rehearsals on isolated local profiles (`cf8caa2`) answered two critical operational questions and exposed one telemetry defect, which is now fixed in source:

- **Selector delivery (verified with qualification):** Single-objective pilot goals delivered baseline, practice and simulated Day-7 visits with the expected task form (`predict` / `runtime_trace`) in both `transactions → retries` and `retries → transactions` orders; a shared multi-objective goal repeatedly picked `database-transactions` first. On default goals, simulated Day-7 visits returned `due_retrieval` with `novelty: "same"` rather than `transfer_needed`, because `transfer_needed` outranks `due_retrieval` only when `candidate.transfer === "required"` ([selector.ts](../../src/selection/selector.ts)). Independently authored unfamiliar Day-7 cases still score as independent in `eval:teacher -- outcomes` ([learning-outcomes.ts](../../src/evaluation/learning-outcomes.ts)), which checks `retrieval_valid === 1`, `hint_level === 0` and zero pre-response exposures rather than `novelty === "transfer"` — but the kernel’s `transfer_state` will not flip to `demonstrated` automatically unless the pilot goal configures required transfer.
- **Active-time recording (fixed in source; pending deployment to live `:3093`):** Previously `study_assess` defaulted `closeIfComplete` to `true` without accepting `activeTimeSeconds`, and a disconnect before `close_feedback` lost timing when `study_resume` auto-closed feedback at [tracked-projection.ts](../../src/operations/tracked-projection.ts). `study_assess` now accepts optional `activeTimeSeconds` ([catalog.ts](../../src/mcp/catalog.ts), [tracked-operations.ts](../../src/operations/tracked-operations.ts)), preserving `NULL`-when-unknown, read-only replay safety, disconnect/resume survival, and later `repair`/`reconstruct`/`close_feedback` overwrite (verified in [tracked-operations.test.ts](../../tests/tracked-operations.test.ts) and [layer5-product-journeys.test.ts](../../tests/layer5-product-journeys.test.ts)). Live `:3093` (`049d55f`) predates this fix until deployed.
- **Phase 0 exit:** Author one private matched pair (`database-transactions` and `retries-idempotency`) with second-reader verification, and rerun the rehearsal through the actual teaching client on a build containing the `activeTimeSeconds` fix. Follow the [Track B pilot runbook](../research/teaching-effectiveness-pilot.md).

#### Phase 1 — Bounded Track B feasibility comparison (N=1)

Use one consenting learner and one matched pair on single-objective pilot goals after Phase 0 exits. Aim for two short study blocks and two delayed checks. The first decision is whether the comparative procedure works and is worth repeating. One learner on two different topics cannot separate teaching effects from topic difficulty. Keep useful personal preferences, report the raw cases and never change defaults on that basis.

#### Phase 2 — Change one decision at a time

Prioritize the first recurring failure observed in Track A or Track B replies. Keep the same frozen comparison process, use fresh tasks and select one row per iteration. A new intervention requires a new protocol version.

| Failure | Smallest experiment | Primary observation | Reason to abandon or revise |
| --- | --- | --- | --- |
| Learner imitates a step without understanding | Same completion with or without one principle prompt | Delayed causal criterion on a changed case | More words, same errors or greater burden |
| Learner knows each technique in isolation but chooses badly | Matched blocked practice versus a pair of confusable cases in mixed order | Unlabelled method selection and justification | Errors arise from missing prerequisites in both arms |
| Learner loses track of state | Same worked example with or without a small trace table | Independent reconstruction of intermediate state | Learner copies rows and cannot generate one later |
| Experienced learner waits through redundant teaching | Offer a first attempt before an example, then consolidate using their work | Delayed reasoning and active minutes | More unproductive stalls, more withdrawals or weaker reasoning |
| A repaired misconception returns | Same correction with or without a contrasting counterexample | Recurrence among later comparable opportunities | Graders disagree on the initial misconception or no comparable retest occurs |
| Teacher overexplains after success | One-sentence confirmation versus standard feedback | Later accuracy, time and voluntary return | Time savings come with weaker delayed reasoning |

#### Phase 3 — Test breadth and durability

Expand only after the comparison is feasible and the relevant failure has been observed. Each capability needs its own assessment. Use a fresh Day 28 task where follow-up is practical. Preserve all intervening reviews in the record.

| Capability | What the learner must do independently | What the reviewer must verify |
| --- | --- | --- |
| Predict | Give the result and explain the decisive state transition | Executable trace and a false rule with a distinct prediction |
| Debug | Reproduce a symptom, isolate its cause and demonstrate a fix | A failing case before, a passing case after, and a plausible competing cause ruled out |
| Implement | Write a solution under a changed constraint | Hidden boundary cases and whether the learner can explain a design choice |
| Explain | State a mechanism, its scope and a counterexample | Accept concise equivalent explanations. Reject a fluent contradiction. |
| Design | Defend a choice, then adapt it when a requirement changes | Multiple acceptable designs, explicit trade-offs and predefined failure cases |

For real code, use approved sources and disposable workspaces. Distinguish reading a solution from independently implementing it. A public example, copied fix or observed demonstration cannot double as an unseen test.

#### Phase 4 — Optional future research: multi-learner comparison before changing product defaults

Run a larger multi-learner comparison only if Track B feasibility and grading checks pass and changing a product default is actually on the table. Use the [optional cohort design](../research/teaching-effectiveness-pilot.md#6-optional-future-track-before-changing-a-product-default). Before suggesting parity with an expert tutor, include an actual expert-led arm with the same objectives, materials, budget and blinded assessments. A comparison to the current AI teacher answers a narrower question.

## 5. Engineering backlog, boundaries and document map

### Verified Track B engineering backlog

None of these items block Track A’s 7-day personal study loop. Each has an explicit disposition verified against source at `cf8caa2`:

| Finding & source | Qualification | Track B disposition |
| --- | --- | --- |
| **Active-time recording on default close and across disconnects** ([catalog.ts](../../src/mcp/catalog.ts), [tracked-operations.ts](../../src/operations/tracked-operations.ts), [tracked-projection.ts](../../src/operations/tracked-projection.ts)) | Previously `study_assess` defaulted `closeIfComplete: true` without `activeTimeSeconds`, and `study_resume` auto-closed open feedback via `autoCloseCompleteFeedback: true`. | **Implemented & verified in source:** optional `activeTimeSeconds` added to `study_assess`, preserving `NULL`-when-unknown, replay safety, disconnect/resume survival, and later `repair`/`reconstruct`/`close_feedback` overwrite. *(Live `:3093` on `049d55f` predates this fix until deployed.)* |
| **`activeClaims` and `discriminationHint` omitted on `awaiting_response`** ([tracked-projection.ts](../../src/operations/tracked-projection.ts), [tracked-operations.ts](../../src/operations/tracked-operations.ts)) | When `autoOpenCalibrated: true` skips `recommendation`, active observed claims and confusable-concept hints are not surfaced on `awaiting_response`. | **Deferred Track B backlog:** project bounded `activeClaims` and `discriminationHint` onto `awaiting_response` without exposing private rubric criteria or calibration keys. |
| **`discriminationHint` suppressed when `stage === "transfer"`** ([teacher-decision.ts](../../src/teacher-decision.ts)) | Suppressing explicit contrasts in learner-facing transfer prompts can be intentional so the prompt does not cue or leak the competing mechanism. | **Deferred Track B design check:** keep learner-facing transfer prompts cue-free while deciding whether teacher-internal context should retain confusable peers for assessment and repair. |
| **`strategy === "learn"` recommends `worked_example` on new/unknown objectives** ([teacher-pedagogy.ts](../../src/teacher-pedagogy.ts)) | Applies only to new/unknown objectives after higher-priority checks (interview/mock, prior assistance, transfer, diagnostic/due retrieval, consecutive failures) and recommends offering an example rather than forcing it. | **Deferred Phase 2 experiment:** evaluate prerequisite-sensitive entry guidance (e.g., contrasting cases or brief prediction before instruction when prerequisites are met) rather than changing the rule without evidence. |

### Engineering ownership boundaries

| Responsibility | Existing owner | When an engineering change is warranted |
| --- | --- | --- |
| Select the next move | [Teacher decision](../../src/teacher-decision.ts), [guidance](../../src/teacher-guidance.ts), [teaching contract](../../skills/learning-os-teacher/references/shared-teaching-contract.md) | Repeated paired replays show the teacher choosing the wrong move given available evidence. Add a failing case first. |
| Record assistance and feedback | [MCP catalog](../../src/mcp/catalog.ts), [tracked operations](../../src/operations/tracked-operations.ts) | A legitimate client path loses time, assistance or continuity after the documented workflow is followed. Verify on fresh and resumed sessions. |
| Judge evidence and schedule review | [Evidence model](../evidence-model.md), [kernel](../../src/kernel/evidence.ts) | Investigate a reproducible classification error separately. Confidence, eloquence, satisfaction and elapsed time carry no independent credit. |
| Author teaching material | [Scaffold pilot](../scaffold-fading-pilot.md), [variant audit](../research/pack-variant-audit.md) | Add content only for a documented learning obstacle. Execute examples and keep solutions private. |
| Measure outcomes | [Read-only report](../../src/evaluation/learning-outcomes.ts), [report tests](../../tests/learning-outcomes.test.ts) | Automate a manual calculation after its definition is stable. Preserve missingness, denominators and original evidence. |

### Document responsibilities

Each planning and pedagogy document owns one distinct scope so updates do not drift across copies:

| Document | Single responsibility |
| --- | --- |
| [v1 wayfinder map](v1-wayfinder-map.md) | Active `v1.0` productization plan, live deployment state (`:3093`), and Track A 7-day personal study loop. |
| [Teaching effectiveness plan](2026-12-12-teaching-effectiveness-plan.md) *(this doc)* | Research synthesis, teacher craft, Track A vs. Track B split, experiment queue, and deferred pedagogy/telemetry backlog. |
| [Teaching effectiveness pilot runbook](../research/teaching-effectiveness-pilot.md) | Track B controlled-comparison procedure, Phase 0 rehearsal record, denominator-safe reporting, and optional cohort criteria. |
| [Learning-outcome reporting spec](../learning-outcome-pilot.md) | Read-only `eval:teacher -- outcomes` command, manifest v1 schema, and metric definitions. |
| [Scaffold fading pilot](../scaffold-fading-pilot.md) | Implemented scaffold pack runtime contract, public workspace/kernel API, and verification boundaries. |
| [Pedagogy priorities](../research/pedagogy-priorities.md) | Initial October 2026 research priority note and early literature capture provenance. |

### Pre-promotion verification

**Before promotion**, compare the candidate and incumbent in fresh synthetic sessions using the [teacher evaluation procedure](../teacher-evaluation.md). Run each case at least twice per condition with the same model settings, then add unseen paraphrases. Randomize reply order for a reviewer. Score technical accuracy, adaptation, usefulness of the next step, learner control and stopping separately. Save an excerpt or a trace for each judgment. Treat these repeat counts as a smoke test.

Include a terse correct answer, confident false explanation, ambiguous partial answer, two failed hints, a direct request, declined help, a strict mock, a disconnect during a scaffold, a paused repair and an interrupted transfer. Review what the learner saw alongside the saved state. Block rollout for a leaked key, false independent credit, fabricated bookmark, incorrect technical explanation, lost committed answer or unresolved disagreement about a critical grade. Revert the candidate guidance or pack while preserving learner records.

For future code changes, run targeted regressions, `just check` and the repository release checks before deployment. Keep the public catalog stable unless a measured failure demands a change. Avoid a second scheduler, mandatory confidence surveys, new mastery scores or a library of untested teaching styles.

**A successful cycle produces a decision anyone can audit** — starting with real personal learning on Track A, and using Track B when a controlled comparison is needed to see which learner decision improved, what the learner could do unaided a week later, what help and time it took, what remains uncertain, and which single change deserves the next test.
