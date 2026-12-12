# Learning-outcome reporting reference

The read-only `eval:teacher -- outcomes` command summarizes tracked evidence. This document defines the version 1 manifest and metrics. The [Track B runbook](research/teaching-effectiveness-pilot.md) owns assignment, delivery, timing and interpretation. For ordinary personal study, follow [Track A](agent-plans/v1-wayfinder-map.md#track-a-personal-study).

Use `current_teaching` for ordinary teaching without the curated pack and `curated_scaffold` when the pack is offered as needed. Keep the assigned condition if the learner declines help. Record actual study order in `taskDesign.order`. The report treats order, form and difficulty as descriptive labels.

## Held-out materials

Store baseline and delayed task text, rubrics and answer keys in a directory outside the repository's `knowledge/` tree. A manifest may name it in `heldOutMaterialsDirectory`; the loader rejects a path inside the curriculum. The reporting tool never reads that directory.

## Reporting tool

```bash
npm run eval:teacher -- outcomes MANIFEST.json [AS_OF_ISO]
```

The command opens each database read-only and prints JSON. It writes no evidence, review cards, schedules or mastery state. Keep manifests and databases outside Git; manifests use anonymized identifiers only.

### Manifest

```json
{
  "version": 1,
  "pilotId": "pilot-1",
  "databases": { "learner-01": "../private/learner-01/tutor.db" },
  "heldOutMaterialsDirectory": "../private/held-out",
  "entries": [{
    "entryId": "L01-promises",
    "learnerRef": "L01",
    "objectiveRef": "OBJ-A",
    "condition": "curated_scaffold",
    "database": "learner-01",
    "taskDesign": { "form": "runtime_trace", "difficulty": "medium", "order": "AB" },
    "baseline": { "evidenceId": "<evidence event id>" },
    "followUp": { "evidenceId": "<evidence event id>" },
    "intendedFollowUpDate": "2026-10-09",
    "studyTime": { "attemptIds": [12, 13, 14], "minimumCoverage": 1 }
  }]
}
```

Use `"followUp": null` until the learner returns. Relative database paths resolve against the manifest's directory. `studyTime.attemptIds` are the study-period attempts in the same database; `minimumCoverage` is the fraction of them that must carry recorded time before the total is used.

### What it reports

Each entry shows the baseline and follow-up results, scores, independence, hints, pre-response exposures, lateness, recorded active time and notes. Each condition shows counts by follow-up status and descriptive means with their sample sizes.

- **Timing.** `elapsedDays` measures the time between the baseline and follow-up assessments. Each event's `delaySeconds` measures the gap since the last other attempt or exposure on that objective. It is `null` if there was no prior contact. Practice on day 6 can leave a one-day gap at the day-7 follow-up.
- **Corrections.** An invalidated evidence reference is followed to its corrected replacement; an invalidated reference with no replacement is reported as `invalidated` and excluded.
- **Assistance.** A follow-up counts as independent only when the kernel recorded valid retrieval with no hint and no pre-response exposure. An assisted follow-up is listed as `assisted`, not as independent success, and is excluded from the delayed-score mean and from change. An assisted baseline is likewise excluded from change.
- **Missing follow-ups.** `not_returned` (due, no evidence) and `pending` (not yet due) are counted, never scored as success or zero.
- **Time.** Taken only from `attempts.time_spent_seconds`. Unknown (null or missing attempts) is never counted as zero and never replaced by wall-clock duration. If coverage of the declared attempts falls below `minimumCoverage`, usable time is reported as unknown. A recorded zero is a value but gives no per-minute rate.
- **Scores.** `correct` 1, `partially_correct` 0.5, `incorrect` 0, `ungradable` unscored. This is a coarse convention; report raw results alongside any score.

### What it does not do

`simpleChange` is later minus earlier score, with gain per recorded study minute where time is usable. It is **not** baseline-adjusted, and the report states `baselineAdjustment: "not_performed"` and `causalClaim: "none"`. A genuine adjustment (for example modelling the delayed score on the baseline, condition, order and difficulty) needs a separate model specified before looking at outcomes. Do not read raw gain per minute alone: it can reward learners who already knew the material and hide weak absolute scores, so report it next to raw baseline and delayed scores.

### Checks outside the report

- Follow the [timing procedure](research/teaching-effectiveness-pilot.md#rehearse-the-delivery-path). Full coverage cannot detect omitted attempt IDs or time spent after the last saved value.
- Check the actual follow-up window and item unfamiliarity separately. The independent-score mean excludes assisted and missing follow-ups and can include late answers.
- Report [demonstrated independent success](research/teaching-effectiveness-pilot.md#read-three-numbers-together) alongside that mean. Divide first, in-window, independently correct answers by **all assigned objectives whose window has closed**. A missing demonstration stays in the denominator without receiving a numerical grade.

## Limitations

A single learner can show feasibility and personal usefulness, not a population effect. Small samples, imperfect matching, order and family effects, grader error and unrecorded study time can each outweigh a real difference. Treat results as direction-finding.
