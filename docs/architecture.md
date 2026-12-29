# Architecture

## Goal

Build a learning kernel that can answer three questions reliably:

1. What has the learner actually demonstrated?
2. What should they do next?
3. When should the same objective be retrieved again?

The system must keep those questions separate. Grading, task selection, and spaced scheduling are related but not the same responsibility.

## Evidence Ecology and authority transitions

Learning OS uses **Evidence Ecology** as the governing architecture lens:

> **Flexible exploration. Exact promotion. Inspectable authority.**

Information has different epistemic authority:

```text
observations
(attempts, responses/artifacts, frozen challenges, hints, exposures,
verification, assessment results)
        ↓ strongest durable authority
rebuildable projections
(readiness, transfer, durability, weaknesses, review cards)
        ↓
bounded live-episode coordination
(active attempt/challenge, pending action, reconstruction obligation)
        ↓
teacher interpretation
(causal hypothesis, analogy, explanation strategy, playbook choice)
        ↓ lowest authority / cheapest to revise or discard
```

Persistence does not make an interpretation more true. A stronger claim must be created only through the component that owns that authority transition. The teacher may explore, teach, diagnose, and propose; the kernel owns promotion into frozen assessable work, evidence, derived learner projections, scheduling state, and resumable correctness constraints.

When promotion fails, preserve lower-authority value instead of weakening the boundary. Answer-bearing help can remain useful teaching exposure without becoming clean retrieval; an authentic project task can remain useful work even when its provenance is insufficient for an independent-capability claim.

Evidence is also interpreted against the support semantics prospectively frozen with the challenge. Legitimate professional tools are not automatically equivalent to answer-bearing help. V1 keeps this semantic rather than adding a generic support permission matrix: when allowed tools/references materially change what the attempt proves, state those conditions in the frozen prompt and/or criteria, while teacher-provided answer-bearing assistance continues through the existing hint/exposure lifecycle.

Fresh-teacher portability therefore requires **semantic handoff integrity**, not identical pedagogy. A replacement teacher may choose a different explanation, but `hinted`, `exposed`, `independent`, `unproven`, `due`, and unresolved interaction obligations must retain the same operational meaning.

## System boundary

```text
                Teacher Agent / CLI
                         |
             teach / lab / interview
                         |
                         v
                Session Orchestrator
                         |
          +--------------+--------------+
          |                             |
          v                             v
   Challenge Selector             Assessment
          |                             |
          v                             v
   Problem / Scenario  ------->  Evidence Event
                                        |
                                        v
                              Evidence Projection
                         +--------------+--------------+
                         |                             |
                         v                             v
                 Objective Projection          Weakness Signals
                         |
                         v
                 ReviewRatingMapper
                         |
                         v
                   Review Event
                         |
                         v
                        FSRS
                         |
                         v
                 Next due objective
```

## Learner profile and onboarding boundary

Managed learners use one SQLite database per profile under the external learner store's `profiles/` directory. The store includes its registry and coordination files. Learner state stays outside Git and installed packages. Existing configured stores require an explicit backed-up migration. The repository `knowledge/` tree remains one shared curriculum library. The profile resolver chooses which learner database the kernel receives, so goals, imported concept metadata, objectives, sessions, attempts, evidence, weaknesses, scheduling, and resumable state cannot mix across learners.

Profile routing assumes a trusted local operator; it does not authenticate callers or prevent them from selecting another profile. [Local operation and recovery](operations.md) describes this trust boundary, package privacy checks, backup/restore procedures, and the current-schema policy.

Onboarding begins outside every learner database. Structured intake and the deterministic proposal are draft planning input until the learner explicitly confirms the exact proposal. Confirmed application initializes the profile database and its goal before publishing the profile registry entry. It materializes included metadata and prerequisite closure, activates sparse objectives, and retains planning metadata. Conflicting existing prerequisites fail without changing the prior goal. `extendGoalId` adds topics to a confirmed goal, which keeps its own aim, schedule and existing objectives. A saved custom topic with the same name is reused. An operation-owned marker supports interrupted initialization retry. Selection follows durable application.

Resume/JD/self-report claims never initialize proficiency. Newly activated objectives retain ordinary `unknown` readiness with untested transfer/durability and no review card until learner attempts and assessments produce evidence. A replacement teacher reconstructs the confirmed preparation purpose, time defaults, initial strategies, pending diagnostic intent, and actual current evidence state from the profile database; raw documents or prior chat history are not required.

## Durable entities

### Topic

A learning domain or goal container, for example `backend-interview` or `javascript-runtime`.

### Concept

A subject-matter node such as transactions, authorization, event loop, connection pools, or idempotency. Concepts may have prerequisite relationships.

### Learning objective

The sparse `concept × capability` unit for which evidence, projections, and scheduling are tracked.

```text
learning objective = concept × capability
```

Initial capability vocabulary:

- `explain`
- `predict`
- `implement`
- `debug`
- `design`

This list should remain small. Use a small extensible registry, and instantiate only the capabilities that apply to a concept and learner goal. Do not create the full Cartesian product automatically. Add a capability only when it changes challenge selection or evidence interpretation.

### Problem / challenge

A task presented to the learner. A problem may target one or several objectives and may be delivered as practice, review, interview, or mock.

Delivery context is not a capability or proficiency claim.

### Evidence event

An append-only objective-specific assessment record. It records the frozen task/rubric identity, learner response or artifact reference, assessment basis, derived objective-specific hint level, novelty, kernel-computed delay, evaluator, result, and rationale needed to audit later conclusions.

Evidence validity is authoritative for every derived consequence. Invalidating or restoring evidence must deterministically change proficiency, misconception/weakness state, and scheduler replay without rewriting the original event.

### Hint observation

Append-only record of decisive help scoped to one objective, frozen criterion IDs, or all targets of an attempt. The final evidence event for each objective derives its own highest relevant hint level.

### Exposure event

Append-only record that the learner was materially re-exposed to an objective through an explanation, answer reveal, worked example, corrective feedback, or solution walkthrough. Together with prior targeted attempts, this is the durable owner of delayed-retrieval timing.

### Objective proficiency projection

A rebuildable materialized view derived from evidence. V1 stores three orthogonal dimensions:

```text
readiness:   unknown | exposed | guided | independent
transfer:    untested | not_demonstrated | demonstrated | contradicted
durability:  untested | not_demonstrated | demonstrated | contradicted
```

`transfer` and `durability` are not later rungs in the readiness ladder. A convenience UI may display `transferable` or `durable`, but the durable projection keeps these dimensions separate. Later contradictory evidence can lower current readiness or contradict transfer/durability while historical evidence remains intact.

Persist the current projection for efficient reads, but treat evidence as the source of truth.

### Misconception

An explicit durable semantic error worth retesting, such as confusing transaction atomicity with serialization. Observed/cleared history is append-only and inherits validity from its source evidence, so invalidating evidence also removes the corresponding misconception observation from effective replay.

### Weakness projection

A rebuildable summary of repeated failure patterns used for challenge selection. A lifecycle such as `new → recurring → improving → resolved → retest` may be materialized for efficient selection, but it must be explainable from evidence and misconception history rather than becoming an independent truth source.

### Review card

FSRS memory state associated with a learning objective. The card is a rebuildable cache over effective `review_events`; a review event is effective only while its source evidence remains valid.

## Responsibility boundaries

### Assessment owns correctness

Assessment evaluates a learner response against a frozen answer key, executable check, or rubric. Self-confidence may be recorded but never determines correctness.

### Evidence projection owns proficiency interpretation

It interprets the assessment result together with hint level, novelty, delay, and active misconceptions. It never overwrites evidence.

Examples:

- correct after decisive hints: contributes guided evidence, not independent evidence;
- correct on a materially changed surface: contributes transfer evidence;
- correct after a real delay without seeing the answer first: contributes durable-retrieval evidence;
- correct result with a decisive causal misconception: does not justify a strong proficiency projection.

### ReviewRatingMapper owns evidence-to-scheduler translation

The mapper receives already-assessed evidence and translates only qualifying retrieval into scheduler ratings. V1 accepts answer-hidden, gradable, objective-specific L0 retrieval/application evidence (with deterministic verification when the frozen task requires execution) and maps `incorrect → Again`, `partially_correct → Hard`, and `correct → Good`. V1 does not emit `Easy`. FSRS must not interpret pedagogical concepts such as interview mode, transfer distance, hint provenance, or misconception semantics.

### Correction/replay owns causal consistency

Evidence correction is not local to proficiency. Invalidating or restoring evidence atomically rebuilds every affected projection and the FSRS card. Scheduler replay uses only review events whose source evidence is currently effective; misconception observations follow the same source-validity rule.

### FSRS owns timing

FSRS answers when another retrieval attempt is useful. It does not decide:

- what capability is weak;
- whether an answer was valid evidence;
- which task form or delivery context should be used;
- whether interview urgency should override ordinary review ordering.

Reviews land at least a day apart. FSRS minute-long learning steps are off because each review is a whole exercise.

FSRS starts only after an unaided answer. A lesson that teaches first ends with an assisted answer, so `src/scheduler/first-check.ts` derives one unaided check about a day later. The planner offers it before new topics, with a changed task and no teaching first. The check writes no review event and gives no credit. A prerequisite taught and answered correctly opens the next topic in the meantime. A failed check closes it again until it is repaired. Due topics return oldest first, up to three in one sitting before new material. A prerequisite blocks a topic only when the plan can offer that prerequisite. For topics outside the library, the proposal records their order through `buildsOn`. An interview or mock draws on studied topics and offers a new one only when nothing has been studied.

### Learner view owns the plain-language answer

`src/learner-view.ts` turns the same planner decision into sentences for the learner: why this task now, what comes next, when a topic returns, and which topics are done with or without help. `study_resume`, `study_assess`, `study_repair`, `study_status` and `teach_topic` all use it, so every entry point gives the same answer.

### Challenge selector owns task form

Given due objectives, derived weakness signals, goal urgency, prerequisites, and recent task history, the selector chooses the next challenge.

A due `transactions:debug` objective should not repeatedly receive a definition question. It may receive a race-condition scenario, a broken code path, or an interview transfer problem.

## Session shape

A default programming-learning session should be able to contain:

```text
short due retrieval
        +
new learning or targeted reinforcement
        +
executable application
        +
transfer/interview pressure when useful
```

Reviews should normally be embedded into useful sessions rather than isolated into a large flashcard block.

## `today` selection

The first scheduler-facing user experience should answer: **What should I do today?**

Use priority tiers before designing a complicated weighted formula:

1. overdue core objective;
2. recurring or retest weakness;
3. due core objective;
4. deadline-critical prerequisite;
5. new high-value objective;
6. supporting objective.

Within a tier, rank using retrievability, prerequisite blocking, job/interview relevance, recent evidence, and task diversity. Bound review debt so overdue retrieval cannot consume the entire learning budget; preserve meaningful capacity for forward progress and application.

## Teacher / agent boundary

The interactive teacher is a replaceable client over durable Learning OS state, not the source of truth.

ChatGPT is the preferred V1 teacher because it can conduct the learning dialogue while working against the learner's real WSL environment. That preference must not appear in persistent learning semantics or require ChatGPT-specific state.

A fresh compatible agent should be able to resume by reading persisted topic, objective, frozen challenge version, attempt, hint/exposure history, evidence, misconception, derived weakness/proficiency projections, scheduling, and pending-session state. Critical continuity must not depend on ChatGPT history, another provider's private memory, or provider-specific tool transcripts.

Use one active teacher/orchestrator at a time in V1. Codex, OpenCode, AGY, or another agent may later replace ChatGPT by using the same kernel protocol. They may also act as bounded execution workers without becoming additional sources of learner truth. Do not build a generic plugin or multi-agent framework merely to achieve portability.

## First-version runtime target

The smallest useful runtime should support:

```text
concepts
+ learning objectives
+ append-only evidence + evidence revisions
+ objective-scoped hint and exposure history
+ rebuildable proficiency projection
+ misconceptions + derived weakness projection
+ effective review-event replay through ReviewRatingMapper
+ FSRS cards
+ challenge selection
+ today command
+ one workflow that can explain, trace, implement, debug, and interview
```

Everything else is secondary until this loop proves useful in repeated sessions.
