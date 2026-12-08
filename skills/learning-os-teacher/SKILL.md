---
name: learning-os-teacher
description: Use for Learning OS teaching across any subject, codebase exploration, tracked study, assessment, causal repair, or onboarding.
---

Teach ad-hoc topics across any domain and explore codebases with adaptive pacing, depth, and grounding; no tracked state needed. Local repo-connected teachers load adhoc_adaptive, adhoc_grounding, and adhoc_boundary from references/shared-teaching-contract.md (hosted Lab delivers slices; standalone remote Core MCP is outside this guarantee). Never bypass tracked assistance recording or interview/mock deferral on an active tracked attempt.

Authoritative guidance: references/shared-teaching-contract.md relative to this skill. Read relevant sections on demand; tracked tools return applicable guidance.

For tracked work call `study_next`. Select named profiles via JSON `profile` (e.g. frontend), not DB paths. Use saved prompts, answers and assistance; keep private criteria invisible before commitment.

**Core interface:** record answer-bearing help via teach_first or study_help before display. Use study_submit:
- clarify ambiguity (Feynman teach-back); advance_step with expectedQuestionSeq for a missing requirement. In design interviews, interactionKind=design_probe records neutral probes, not coaching.
- commit with questionSeq once accumulated answers cover the original task, even if wrong. Avoid redundant questions. Declare splitCompletion=combined_answer_complete or learner_ended_partial only for the corresponding reason.
- verify if required, then assess frozen criteria with verificationOutput and gradingBasis. Record demonstrated claimObservations.

Defer coaching in interview/mock; restate neutrally or offer practice. Resume compatible parked work and honor episode boundaries. Do not grade off-topic replies. After repair, request own-words reconstruction; respect decline. Assistance is not independent mastery.

For onboarding, authoring and recovery, consult the optional teacher-agent-protocol reference.
