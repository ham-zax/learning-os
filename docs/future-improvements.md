# Future improvements

Proposals only. These items do not authorize implementation.

## Choose hands-on exercises using the tools available in each session

Extend the [presentation helper](../src/teacher-presentation.ts) so the teacher
can choose an exercise based on the learning goal, the learner's preferences
and the tools the current agent can actually use. Check access again when the
learner switches agents.

For example, ask the learner to keep a shopping cart badge in sync with an
Add button. A desktop agent could prepare a small React or Angular example in
an approved workspace, leave the state update to the learner, then run tests
and inspect the result in a browser. A whiteboard agent could ask the learner
to draw who owns the count and how a click reaches the badge. In chat, ask
them to trace the same click in a short code sample.

Verify that a learner can start on the desktop and resume in chat without
access to the project or board. Carry forward the task, the learner's attempt,
observed results and help given. Keep private files and board contents local
unless sharing is approved. Check independent understanding separately from
passing tests or seeing a worked example.

## Check required package resources against the privacy policy

The Layer 6 integration includes the first-use and recovery guides in the
candidate. A privacy-test input still classifies the recovery guide as private.
The package test catches the stale input after the full Core suite runs.
Propose one cross-contract check that accepts every required public resource
and rejects representative internal files. Preserve source-tracking checks.

## Reduce profile-fixture cost if Node 22 contention recurs

One two-worker Node 22 run exceeds the unchanged five-second limit while
creating two empty profiles. All 22 operator tests pass with one worker.
Propose measuring profile initialization within test fixtures if CI repeats
the failure. Reduce fixture cost at its owner. Keep state assertions and
timeouts unchanged.

## Generate current evaluation coverage from the scenario registry

The teaching-quality audit found current documentation describing sixteen tracked
cases while the executable registry and tests contain twenty-eight. This audit
corrects that prose. A future documentation check could derive current coverage
from the registry while preserving dated historical pilot counts. Add such a
check if coverage prose drifts again. Do not turn historical results into claims
about the current suite.

## Record instruction access in harness experiments

One DeepSeek trial did not read the edited reference. A reply comparison alone
could not distinguish a missed instruction route from ineffective wording.
Propose an evaluation receipt field for observed instruction access, with trace
references and an explicit unknown state. A harness hash must not count as proof
that a teacher read the file. Keep this separate from reply-quality judgments.

## Check supporting explanations, not only the main trace

The DeepSeek trials often produced correct return values while adding a false
analogy, statement count, or stack-trace claim. Propose development probes that
check those supporting claims against small executable counterexamples. Keep
model-generated prose review evidence-based. Passing a code example must not
automatically certify the surrounding explanation or establish learner retention.

## Include adopted teaching modes and preference changes in evaluation

The historical audit recovers a stepwise method that standalone explanation probes
did not exercise. Propose synthetic multi-turn cases for adopted guided construction,
wrong reasons, invented learner knowledge, and a later switch to explanation-only.
Use actual prior teacher replies in resumed context. Keep matched initial prompts
separate from adaptive follow-ups, whose learner answers can legitimately differ.
Such tests check interaction behavior, not real learner understanding or retention.

## Build review inputs from actual applicable instruction excerpts

The Jev pilot's instruction summaries falsely flagged a correct tracked completion.
Repeating the same cases with actual source excerpts removed that false alarm.
Propose a small optional input builder that attaches selected current instruction
excerpts, source hashes, public state, and ordered action evidence. Preserve scope,
privacy, and missing-evidence disclosure. Do not infer that hashes prove execution,
or make Jev a delivery gate. The observed result covers a small development set.

## Reuse the frozen Lab crash tests for store recovery

The Oracle remediation adds twelve direct and restored crash cases to Core.
Passing a separate pinned artifact into that check remains a proposal.

The store tests checked journal bytes. The Layer 1 review had to adapt the frozen
Lab crash tests to check replay after restore. Propose a disposable recovery
check that reuses those tests with a supplied pinned Core artifact. Use the same
package fixture for CLI checks so required teaching resources come from the
package manifest.

## Make compiled-runtime test prerequisites explicit

The Oracle remediation run found that some recovery tests import `dist` while
other tests import source. A test-only run can therefore check stale compiled
code. Propose a test prerequisite that checks build freshness before tests that
spawn the compiled runtime. Preserve the existing package and CI checks.

The same run found test assertions that treated every teaching artifact as an
exposure artifact. Tests now compare failure-state snapshots or follow exposure
foreign keys. Future artifact tests must name the relationship they check.

## Clarify which fields apply to each lifecycle action

The [continuity replay](agent-plans/2026-12-12-teaching-continuity.md) exposed
an extra retry. A teacher sent `expectedQuestionSeq` with `park`. The public
schema lists the field, but the operation rejected that combination with
`INVALID_ARGUMENT`. The next call reached the pending reconstruction guard.
Propose identifying unsupported fields in the error and listing the fields
for each action in the tool description. Keep the existing refusal and test
that neither failed call changes the bookmark or the pending question.
