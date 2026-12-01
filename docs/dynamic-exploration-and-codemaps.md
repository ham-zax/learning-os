# Dynamic Exploration Graph and Just-in-Time Codemaps

**Status:** deferred product design; not implemented by this document.

**Origin:** MCP Lab `docs/MCP_PARITY_PLAN.md`, Phase 4 ("Ad-Hoc Exploration Graph & Just-in-Time Codemaps"). Preserved here so the design is discoverable from Learning OS itself, regardless of which teacher interface is used.

## Product intent

Help a learner explore an unfamiliar topic, codebase, design document or RFC without having to adopt a course or create a tracked session. Start from the actual question, orient briefly, then follow the learner's curiosity and understanding through progressively more concrete explanations. A learner can inspect a relationship, zoom into a function, trace execution, compare alternatives, explain it back, debug a broken example, or stop. Do not turn every exploration into a fixed lesson sequence.

This complements the evidence-driven study kernel rather than replacing it. An exploration is not a tracked attempt. Reading a map, following a trace, self-reporting confidence or answering an informal probe does not establish mastery.

## 1. Dynamic exploration graph ("HATEOAS for Learning")

Carry compact, versioned, stateless `explorationState` across turns. It describes the current exploration, not a new persistent learner model. Combine two graphs:

| Graph | Purpose |
| --- | --- |
| Concept / code node graph | Small set of concepts, symbols, runtime objects or execution steps relevant to the question. Edges express actual relationships: calls, data flow, control flow, prerequisites, ownership or a conceptual relationship. Mark nodes as oriented, traced or probed, not mastered. |
| Pedagogical mode graph | Available next moves depend on the learner's current question, prior explanation and expressed need. No mandatory tour, fixed sequence or forced assessment. |

Preserve the original proposed modes:

| Mode | Learner experience |
| --- | --- |
| `orient_map` | Give a minimal mental map and identify useful entry points. |
| `trace_concrete` | Walk one concrete execution or data-flow example. |
| `protege_flip` | Optional role reversal: the learner explains and the teacher checks understanding. |
| `break_and_debug` | Investigate a failure, test an alternative or reason from a symptom. |
| `stepwise_build` | Build one missing prerequisite or inference at a time. |
| `visual_zoom` | Expand the particular node or relationship causing confusion. |
| `contrast_lens` | Compare alternatives and their mechanisms or trade-offs. |
| `clean_stop` | Stop when the learner has enough, without extra quizzes or automatic adoption. |

A proposed state shape is an implementation sketch, not an accepted wire contract:

```text
explorationState {
  version, subjectRef, sourceRevision?, currentNodeId,
  nodes[{id, label, kind, sourceRefs?, exploredModes}],
  edges[{from, to, relation, sourceRefs?, verification}],
  currentMode, availableMoves[], boundedHistory
}
```

State must be bounded, validated as untrusted client input, and safe to discard and reconstruct. Never put credentials, raw private transcripts, entire repositories, or hidden assessment rubrics in a token. Keep source identity explicit; if code changes, mark old source anchors stale or rebuild the affected neighborhood. Do not trust client claims as evidence of a relationship or learner achievement.

## 2. Just-in-time codemaps

Generate small question-driven maps (normally 5–7 relevant nodes), not a full static architecture diagram of every file. Begin with the learner's actual question, discover relevant symbols or execution paths and retrieve the smallest sufficient source windows. Show the path with source anchors and explain what is passed, read, written, returned or rendered at each step. Mark inferred or runtime-dependent edges explicitly. Expand a selected node only when asked or when necessary to explain the causal mechanism.

Current foundation: MCP Lab `teach_codebase` already supports pinned-source retrieval, bounded multi-window results and `startLine` for focused file reads (Lab commit `dc62ae4`). That is source-access infrastructure, not an implemented dynamic graph. Reuse it or equivalent shared read-only access; do not reintroduce blind keyword loops. Static symbol/call-graph discovery can help when available, but it is not a substitute for verifying actual control/data flow. A grounded claim must reference the correct revision, path and line range; distinguish alternative branches, versions and unresolved dynamic dispatch.

Proposed rendering payload: small structured nodes and typed edges, source anchors, a selected node, a concrete trace, accessible text and available next moves. Render native host visuals where ChatGPT/Gemini support them; provide the same semantic content as Markdown/ASCII for CLI and other clients. Do not start a web server, install packages or build an HTML application to answer an ordinary question. Offer usable text even if hosted visuals or interactive selection are unavailable.

Example (conceptual illustration, not a Tessera source claim):

```text
User question -> request handler -> compiler
                                    |
                                    v
                          validated description
                                    |
                                    v
                           renderer -> visible UI
```

Zooming into "compiler" should retrieve the relevant implementation and produce a deeper local map, not redraw the entire system. Source line references must come from the actual approved source at the selected revision.

## 3. Clean one-way capture bridge

Preserve the proposed explicit `promote_to_tracked` action as a product concept, not a promise of a new MCP tool. The learner can ask to save an explored idea or scenario for later practice. Preview the proposed existing/new concept, objective or question-bank item and its source provenance; confirm target profile/goal and the exact change. Reuse Core's existing onboarding, question-bank and authoring operations where suitable. No silent course adoption, profile creation, tracked attempt or retrospective evidence. The first tracked assessment is a fresh, appropriately scoped task; exploration exposure must not be misrepresented as independent retrieval.

## 4. Implementation plan and ownership

| Increment | Work and exit condition |
| --- | --- |
| E0: Real-use discovery | Complete the hosted pilot and observe actual codebase/topic questions. Collect redacted examples of where orientation, zoom, trace or context continuity fails; decide whether the feature is useful enough to implement. |
| E1: Read-only map prototype | Define source-ref/node/edge/next-move schemas and test bounded state and source freshness. Use existing focused retrieval plus verified symbol discovery; work on public or explicitly approved source fixtures. Prove a small map is more helpful than a flat excerpt list without requiring more tool calls by design. |
| E2: Adaptive exploration | Implement the two-graph state and mode transitions as shared, interface-neutral logic. Respect explanation-only and stop requests, support branches/zoom/backtracking, and preserve source identity across fresh chat handoff when state is supplied. CLI text fallback and hosted client rendering are separate adapters. |
| E3: Explicit capture | Only after read-only usefulness is established, design the confirmed capture bridge into the existing Core authority boundary. Test no writes on preview/cancel/invalid target, duplicate handling, and no fabricated mastery. |
| E4: Validate and release | Run deterministic fixture tests, public multi-turn probes, hostile/stale token and allowlist checks, and actual hosted visual/text parity. Measure useful task completion, source correctness and interaction friction; assess learner retention separately using the existing learning-outcome plan. |

Core should own reusable exploration semantics if shared by both interfaces; Lab should own its transport, approved-source access, client schema and rendering adapter. Keep the tracked kernel as sole authority for durable learning evidence. Start with no database migration and the existing 20-tool Lab catalog; change either only with a justified design and explicit approval. Do not introduce a second selector or scheduler for exploration. Optional workflow additions (question-bank browsing/activation and confirmed onboarding) remain demand-driven.

## 5. Acceptance and safety boundaries

- Exploration alone performs zero learner SQLite writes, including during zoom, informal probes, reconnect and stopping. Test DB-free paths on isolated fixtures; do not use canonical learner data in development.
- Verify citations against the approved source revision, exercise stale/ambiguous/out-of-scope references, and distinguish verified facts from inferred edges. No arbitrary filesystem access or learner-provided path trust.
- Keep any assessment or answer-bearing assistance inside the existing tracked-state contract once the learner adopts tracked work. Do not credit an assisted explanation as independent mastery.
- Tests must cover an unfamiliar topic, a code path with branching, an explanation-only request, role reversal declined, clean stop, source change, a fresh-thread continuation and explicit capture/cancel. Hosted rendering is verified in the actual clients; CLI event order alone does not establish display behavior.
- Evaluate only new development fixtures and independently controlled holdouts; preserve existing qualification history. Do not alter the frozen v24 release or widen Phase 2A/2B scope to implement these features.

**Unlock condition:** after the hosted-use/controlled pilot establishes real learner needs and a separate product-design decision authorizes this work. The original Lab plan placed Phase 4 after approved cutover. A separately authorized disposable prototype may be considered earlier, but this document does not change the release gate or authorize implementation, deployment or canonical-profile access.

Related: [Core improvement roadmap](core-improvement-roadmap.md), [future architectural plans](future-architectural-plans.md), [evidence model](evidence-model.md).
