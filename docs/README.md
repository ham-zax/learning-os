# Learning OS documentation

Start with [First use](first-use.md) for the installed candidate. Older checkout guides below are historical references.

Learning OS is easiest to use through an AI agent that can access the repository/folder. Start with the learner-facing guides; architecture and ADRs are for people extending the kernel or integrating another teacher client.

## Start learning

- [Getting started](getting-started.md) — clone Learning OS, connect a filesystem-capable AI agent, onboard or resume a learner, and understand the CLI fallback.
- [Coding revision courses](coding-courses.md) — source-linked frontend/backend routes, selective practical work, one-episode continuation, and existing-profile integration.
- [Technical revision teaching](technical-revision-teacher.md) — small bidirectional engineering cases, focused repair, and compact personal notes.
- [Customizing Learning OS](customization.md) — bring your own curriculum, local defaults, profiles, and agent integration.
- [Backend Systems personalized lesson example](examples/backend-systems-personalized-lesson.md) — an example of source-controlled learning plans coexisting with live evidence-driven learner state.

## Integrate an AI teacher

- [Teacher-agent protocol](teacher-agent-protocol.md) — normative conversational behavior and learner-state boundaries.
- [`learning-os-teacher` Skill](../skills/learning-os-teacher/SKILL.md) — portable agent instructions and progressively loaded pedagogy playbooks.
- [Durable question presentation](question-presentation-design.md) — persisted task context/question delivery across response collection, reconstruction, and fresh-session handoff.
- [Retrieval-first study design](retrieval-first-study-design.md) — formalizes generate-before-instruction, gap-focused repair, orientation/exposure boundaries, and the decision to reuse existing kernel state before adding new runtime machinery.
- [Archived design docs](archive/) — rationale for implemented waves; history, not current instructions.
- [Future architectural plans](future-architectural-plans.md) — deferred system-level bets, simplification triggers, and gating conditions.

## Product and engineering roadmap

- [Learning OS v1.0 wayfinder map & architecture blueprint](agent-plans/v1-wayfinder-map.md) — active productization plan, Track A 7-day personal study loop (live `:3093` on `049d55f` / Contract `1.4.1`), Layer 4–5 dispositions, and `v1.0` packaging.
- [Teaching effectiveness plan](agent-plans/2026-12-12-teaching-effectiveness-plan.md) — research synthesis, concrete teacher craft, Track A vs. Track B roadmap, experiment queue, and deferred pedagogy/telemetry backlog.
- [Teaching effectiveness pilot runbook](research/teaching-effectiveness-pilot.md) — Track B controlled-comparison procedure, Phase 0 rehearsal record, denominator-safe reporting, and optional cohort criteria.
- [Learning-outcome reporting spec](learning-outcome-pilot.md) — read-only `eval:teacher -- outcomes` manifest schema and metric definitions (see also [scaffold-fading-pilot.md](scaffold-fading-pilot.md) for the implemented scaffold runtime contract and [pedagogy-priorities.md](research/pedagogy-priorities.md) for the initial research note).
- [Core improvement roadmap](core-improvement-roadmap.md) — current integration status, prioritized shared-kernel improvements, teaching/evaluation follow-ups, and release boundaries.
- [Dynamic exploration graph and just-in-time codemaps](dynamic-exploration-and-codemaps.md) — deferred adaptive, DB-free exploration, source-anchored code maps, and explicit capture into tracked learning.
- [Future improvements](future-improvements.md) — historical teaching and evaluation proposals.

## Understand the learning model

- [Architecture](architecture.md) — product boundaries and runtime flow.
- [Evidence model](evidence-model.md) — objectives, evidence, readiness, transfer, durability, misconceptions, weaknesses, and scheduling semantics.
- [Kernel contracts](kernel-contracts.md) — authoritative schema and operation contracts.
- [Source comparison](research/source-comparison.md) — external ideas evaluated for the product.
- [Design decisions](decisions/) — accepted architectural decisions and provenance.

## Document authority

If implementation-facing documents disagree, use this order:

```text
accepted ADRs
  ↓
docs/kernel-contracts.md
  ↓
docs/architecture.md + docs/evidence-model.md
  ↓
approved focused design docs
  ↓
docs/research/*
```

User-facing guides describe the current product. They should change with current behavior but do not override kernel contracts.
