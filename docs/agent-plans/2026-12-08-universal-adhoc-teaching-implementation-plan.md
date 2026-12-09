# Implementation Plan: Universal Ad-Hoc Teaching & Dynamic Pacing (Contract 1.3.0 / Lab v0.6.0)

**Status:** Implementation plan v3 — incorporates Oracle review findings `F01`–`F12` and the four final implementation cautions. Current Phase 1 working draft in Core requires `F01`–`F04` corrections before pinning contract `1.3.0`.

**Goal:** Upgrade Learning OS ad-hoc and codebase teaching from a CS-scoped binary mode (`explain` / `stepwise`, contract `1.2.1`, Lab `v0.5.0`) to a universal, dynamically paced teacher (`adaptive` default + cross-domain grounding + conservative project-intent repo routing + adaptive codebase teaching, contract `1.3.0`, Lab `v0.6.0`), with valid release qualification, verified client routing, and recovery-tested deployment.

**Architecture:** Canonical pedagogical semantics live once in Core (`skills/learning-os-teacher/references/shared-teaching-contract.md`, version `1.3.0`) and are consumed byte-identically by MCP Lab (`src/shared-teaching-contract.md` + `CORE_DOC_HASHES`). Ad-hoc and codebase teaching remain server-stateless and conversation-context-aware with zero learner-profile persistence. Tracked guidance (`getResponseGuidance()`) stays strictly isolated from ad-hoc pacing sections, and one compact assessment anti-contamination boundary applies across every ad-hoc, codebase, redirect, and missing-source route.

**Tech Stack:** TypeScript / Vitest (Core), Node.js >=22 / `node:test` (MCP Lab), immutable release scripts (`build-backend-snapshot.sh`, `build-lab-release.sh`), existing paired evaluation framework (`evaluation/cli.mjs`). No new runtime dependencies, no SQLite schema migration (remains `24`), and no 21st Lab tool.

**Read first:**
- [Universal ad-hoc teaching design plan (v3)](2026-12-08-universal-adhoc-teaching-design.md)
- `/home/ubuntu/repo/learning-os/AGENTS.md`
- `/home/ubuntu/repo/learning-os/docs/core-improvement-roadmap.md`
- `/home/ubuntu/repo/learning-os/docs/teacher-evaluation.md`
- `/home/ubuntu/repo/learning-os/skills/learning-os-teacher/references/shared-teaching-contract.md`

**Authoritative checkouts & baselines (verified 2026-12-08):**
- Core: `/home/ubuntu/repo/learning-os` (`main` at `69a12c4`, plus 6 uncommitted Phase 1 draft files pending `F01`–`F04` revision)
- MCP Lab integration worktree: `/home/ubuntu/repo-worktrees/learning-os-mcp-lab-integration` (`main` at `e70e26b`, version `0.5.0`, clean tree)
- Live services (untouched until Phase 4B approval): `learning-os-mcp-lab-v24-staging.service` (`:3093`), `learning-os-mcp-lab-v24-chatgpt.service` (`:3095`), shared `learning-os-mcp-lab-v24-staging-backend.service` (`:3094`), all pinned to `v0.5.0-bdbc67a4066dfad5f436bf3b825915a93c8c1bf8073e5bbe8b4e179980194ce9` (Core `afaa172cb5c10ba1f3160ffb2158009629788d84`, contract `1.2.1`).

---

## Oracle Findings & Gate Traceability (`F01`–`F12`)

| ID | Severity | Gate | Required Remedy Built Into This Plan |
| --- | --- | --- | --- |
| **F01** | P1 | Phase 1 | Resolve `learner_signals` stop-teaching contradiction with `adhoc_adaptive` depth preservation; document and test tracked + assembled effective instructions. |
| **F02** | P1 | Phases 1–2 | Conceal internal policy files/gear mechanics while preserving subject-repository `path:line` citations; inject compact safety boundary into `teach_codebase` success, `redirect_to_codebase`, and `needs_source`, and carry mode intent across redirects. |
| **F03** | P1 / Critical | Phases 1–3 | Single common anti-contamination rule across all ad-hoc/codebase/research/redirect/`needs_source` routes: match assistance tool to shown material, confirm durable write before display, withhold on unconfirmed write, defer coaching in both `interview` and `mock` until returned state confirms transition, preserve exposure history. |
| **F04** | P1 | Phase 1 | Clarify supported adaptive surfaces (local repo-connected Core + hosted Lab; standalone filesystem-free Core MCP excluded in `v0.6.0`); run `npm run check:entry` **after** `npm run build` and verify numeric MCP catalog budget. |
| **F05** | P1 | Phase 2 | Conservative project-intent repo matcher rejecting bare historical *"source"* and singular analogy; test direct client selection, server redirect, and teacher ignoring irrelevant lexical hits. |
| **F06** | P0 | Phases 2–3 | Fix `manifestVersion` `v4`/`v5` & baseline-kind blocker: retain `direct_repo_cli` parity qualification AND add explicit `release_comparison` qualification (`--baseline-core`, `--baseline-lab`); pass `--core` explicitly to `regression`; prove with synthetic two-release dry-run before model tokens. |
| **F07** | P0 | Phase 3 | Freeze exact mandatory development & custodian-attested unseen scenario pools; bind X/Y blinding assignment to arm receipts before candidate selection; keep default `list` public-only. |
| **F08** | P0 | Phases 3–4A | Per-turn backend-call, state-observation, and message binding (fail-closed on missing observations) across positive control, zero-call detour, same-attempt/seq resume, and related assistance receipt; inspect actual streamed/rendered client display in Phase 4A. |
| **F09** | P1 | Phase 3 | Update **all** rubric consumers (`blinded-review.mjs`, `scenarios.mjs`, etc.) for `teaching-quality.v4.json`, retain `v3` replay, attach bounded reviewer-only source packets to cross-domain cases, and calibrate with accurate/false-attribution/honest-uncertainty checks. |
| **F10** | P0 | Phases 4A–4B | Respect `<deploymentRoot>/releases/<coreArtifactId>` + `<deploymentRoot>/data` physical layout; gate/drain writers and capture registry + SQLite DBs + `intent-bindings.json` (excluding lock) at one quiescent point; rehearse full restore, resume, pending-op reconciliation, and post-new-write rollback on disposable sibling layout. |
| **F11** | P1 | Phases 4A–4B | Controlled maintenance-window cutover fencing both ingresses; update `LAB_REPOS_CONFIG` in addition to `LAB_CURRICULUM_ROOT`, `LAB_BACKEND_RUNTIME_ROOT`, and unit paths; verify backend readiness first, then both frontends, authenticated catalogs, actual client routing, and verified client-admin update/rollback access. |
| **F12** | P2 | Post-cutover | Keep `src/evaluation/learning-outcomes.ts` strictly for eligible tracked pilots; use separate voluntary observation (friction, assistance, elapsed time, optional delayed recall/changed-example task, denominators, missing follow-ups) for ad-hoc lessons. |

---

## Global Constraints

1. **Gate discipline:** Stop at each phase exit gate for review. Do not start Phase 2 before Phase 1's corrected contract `1.3.0` is verified and pinned, do not spend model tokens in Phase 3 before synthetic qualification passes end to end, and do not touch live `v0.5.0` services before Phase 4A passes and Phase 4B is explicitly authorized.
2. **Zero tracked-study regression:** Do not modify `src/selection/`, `src/scheduler/`, `src/db/`, `src/kernel/`, `src/plan/`, or canonical `data/profiles/**`. Keep SQLite schema `24` and keep the 20 flat Gemini-safe Lab tools unchanged.
3. **Compactness & entry budgets:** Keep canonical ad-hoc directives concise (~250–350 words total across `adhoc_adaptive` + `adhoc_grounding`, avoiding redundant wording) and pass Core `npm run check:entry` **after** `npm run build` within the `16,384`-byte MCP catalog cap.
4. **Client-server schema safety:** Never update production Gemini or ChatGPT skills to emit `modeHint="adaptive"` while pointing at a `v0.5.0` server.
5. **Commit hygiene:** Keep planning-doc commits separate from executable commits; do not push to remotes unless explicitly requested.

---

## File Ownership & Change Matrix

| Phase | Target | Files / Artifacts | Intended Change |
| --- | --- | --- | --- |
| **Phase 0** | Core & Lab docs | `docs/agent-plans/2026-12-08-universal-adhoc-teaching-{design,implementation-plan}.md`, `learning-os-mcp-lab/docs/PRODUCT_ROADMAP.md` | Freeze v3 plans incorporating `F01`–`F12` and commit doc updates separately from code. |
| **Phase 1** | Core (`learning-os`, `main`) | `skills/learning-os-teacher/references/shared-teaching-contract.md` | Contract `1.3.0`: resolve `F01` (`learner_signals` stop semantics), `F02` (conceal internal policy files, preserve subject-repo citations), `F03` (unified anti-contamination boundary across all ad-hoc/codebase/research/redirect/`needs_source` routes), trim verbosity. |
| **Phase 1** | Core (`learning-os`, `main`) | `skills/learning-os-teacher/SKILL.md`, `references/reasoning-retrieval-playbook.md` | Clarify supported surfaces (`F04`), direct loading `adhoc_adaptive` & `adhoc_grounding` within entry budget, separate slow building blocks from opt-in stepwise questioning. |
| **Phase 1** | Core (`learning-os`, `main`) | `src/evaluation/adhoc-teacher.ts`, `tests/teacher-evaluation.test.ts`, `tests/teacher-guidance.test.ts` | 5 cross-domain/pacing scenarios + roster tests (`tests/teacher-evaluation.test.ts`); contract `1.3.0`, tracked isolation, `F01`/`F02`/`F03` assertions, and assembled effective-instruction tests (`tests/teacher-guidance.test.ts`). |
| **Phase 2** | Lab (`main` worktree) | `src/shared-teaching-contract.md`, `src/teaching-contract.mjs` | Byte-identical `1.3.0` copy; updated `CORE_DOC_HASHES`; validate & compose `adhoc_adaptive`, `adhoc_grounding`, and compact safety slice. |
| **Phase 2** | Lab (`main` worktree) | `src/pedagogy.mjs`, `src/tools.mjs` | Universal server instructions; `teach_topic` `modeHint: ["adaptive", "explain", "stepwise"]` defaulting to `"adaptive"`; conservative project-intent `matchConfiguredRepoInQuestion()` (`F05`); adaptive `buildCodebaseDirective()`; carry mode intent + compact safety boundary into `redirect_to_codebase` and `needs_source` (`F02`, `F03`). |
| **Phase 2** | Lab (`main` worktree) | `src/server.mjs`, `package.json`, `core-lock.json`, `deploy/build-lab-release.sh` | Expose `teachingContractVersion` in `/health`; bump Lab `0.5.0` → `0.6.0`; pin committed Core `1.3.0` SHA + contract SHA-256; keep schema `24` and `tools.length === 20`. |
| **Phase 2** | Lab (`main` worktree) | `test/schema-and-adhoc.test.mjs`, `test/transport.test.mjs` | Update version/health tests (`0.6.0`, `1.3.0`); update codebase directive assertions (replacing stale `adhoc_explain`-only phrase pins while preserving behavior); test `F02`/`F03`/`F05`, lexical non-collisions, adversarial metaphor hit, and backend-spy isolation. |
| **Phase 2** | Lab (`main` worktree) | `evaluation/lib/runner.mjs`, `evaluation/lib/blinded-review.mjs`, `evaluation/lib/audits.mjs`, `evaluation/lib/scenarios.mjs`, `evaluation/cli.mjs`, `evaluation/rubrics/teaching-quality.v4.json`, `evaluation/test/evaluation-framework.test.mjs` | Implement `F06`–`F09`: dual qualification paths (`direct_repo_cli` parity + `release_comparison` with `--baseline-core`/`--baseline-lab`), manifest v4/v5 compatibility, bound X/Y blinding keys, per-turn backend/DB interruption audits, `v4` rubric across **all** consumers (preserving `v3` replay), reviewer-only cross-domain source packets, public-only default `list`, and synthetic end-to-end qualification dry-run tests. |
| **Phase 3** | Lab (`main` worktree) | `evaluation/scenarios/` + immutable `$CORE_ART` & `$LAB_ART` | Build immutable `v0.6.0`; freeze mandatory development + custodian-attested unseen pools; run paired `v0.5.0` vs. `v0.6.0` whole-release evaluation (plus direct-parity check where required), blinded `review`, `score`, and `qualify-release`. |
| **Phase 4A** | Isolated temp deployment | Separate `<deploymentRoot>/releases/<coreArtifactId>` + `data/` on unused ports + candidate client bindings | Validate `v0.6.0` deployment layout (`F10`), actual Gemini/ChatGPT routing, `lingua-os` delegation, host retrieval, streamed/rendered display order (`F08`), ordinary non-learning tasks, cached schema, and verified client-admin access (`F11`). |
| **Phase 4B** | Live staging/ChatGPT stack | Shared backend `:3094`, frontends `:3093`/`:3095`, all env files (`LAB_BACKEND_RUNTIME_ROOT`, `LAB_CURRICULUM_ROOT`, `LAB_REPOS_CONFIG`), client skills & connectors | Approval-gated maintenance-window cutover after rehearsed joint DB + `intent-bindings.json` backup/restore/rollback (`F10`, `F11`). |

---

## Phase 0 — Freeze Amended v3 Plans

1. Verify both v3 documents in `/home/ubuntu/repo/learning-os/docs/agent-plans/` (`0644` permissions) and confirm the cross-reference in `/home/ubuntu/repo-worktrees/learning-os-mcp-lab-integration/docs/PRODUCT_ROADMAP.md`.
2. Commit the planning-doc revision separately from executable Phase 1 code changes (no push).

---

## Phase 1 — Canonical Core Contract Corrections & Verification (`/home/ubuntu/repo/learning-os`, branch `main`)

Continue from the existing 6 modified Core files and resolve `F01`–`F04` before pinning `1.3.0`:

### Tasks

1. **Correct `skills/learning-os-teacher/references/shared-teaching-contract.md` (`Version: 1.3.0`)**
   - **Resolve `F01` (stop-signal contradiction):**
     - In `## learner_signals`, replace `- Explanation-only request or sufficient understanding: stop questioning and stop teaching.` with clear, non-conflicting semantics:
       - Stop questioning on an explanation-only request while completing the requested explanation at the requested depth.
       - Stop redundant teaching once understanding is sufficient, and end or pause teaching on an explicit stop request—preserving all applicable tracked phase and assessment obligations.
     - Explicitly verify and document how `getResponseGuidance("practice")` behaves with this updated shared rule.
   - **Resolve `F02` (citation conflict):**
     - In `## adhoc_adaptive`, state invisible adaptation cleanly: conceal internal policy filenames, gear labels, contract mechanics, and unnecessary internal tool narration, while **preserving legitimate learner-facing citations** to subject repository files, symbols, and line numbers.
   - **Resolve `F03` (unified assessment anti-contamination boundary):**
     - Define one concise, authoritative boundary applicable across `adaptive`, `explain`, `stepwise`, codebase teaching, research, redirects, and missing-source paths:
       - Unrelated ad-hoc detours leave pending tracked attempts untouched (clarify briefly if *"continue"* is ambiguous between detour and pending attempt).
       - For answer-bearing help overlapping an active tracked attempt, record the **specific** assistance matching the material actually shown (`teach_tracked_first` for explanations/reveals, `record_tracked_hint` for hint levels, `show_tracked_scaffold` for curated scaffolds), confirm the durable write succeeded **before** display, and withhold answer-bearing material if the write fails or is unconfirmed.
       - Both `interview` and `mock` defer pre-assessment coaching while the saved performance attempt remains active. Learner consent to switch to practice is not proof of a transition—verify the returned effective state/mode before coaching.
       - Preserve exposure history and never reuse exposed reasoning as independent mastery evidence.
   - **Keep the contract compact:** Trim redundant phrasing across `adhoc_adaptive` and `adhoc_grounding` (targeting ~250–350 words combined rather than ~755 words) while keeping all orthogonal axes, 5-tier precedence, 4 descriptive defaults, representation shifts, 3 epistemic categories, conditional anti-checklist grounding, authorized retrieval, untrusted-content/privacy rules, and `curriculumMatch: null` normalization intact.
   - Keep `adhoc_explain` and `adhoc_stepwise` backward-compatible with tested causal-precondition and stepwise bounds, pointing to the same unified anti-contamination rule (covering both `interview` and `mock`, not only `mock`).
   - Keep all tracked, interview, mock, repair, and fading-ladder sections byte-unchanged.

2. **Refine `skills/learning-os-teacher/SKILL.md` and `references/reasoning-retrieval-playbook.md` (`F04`)**
   - Keep `SKILL.md` compact (well inside `scripts/check-entry-prompt.mjs`'s `400w`/`3400B` CLI and `600w`/`16384B` MCP catalog caps) while explicitly noting:
     - Local repo-connected teachers load `adhoc_adaptive` and `adhoc_grounding` from `references/shared-teaching-contract.md`; hosted Lab clients receive routed slices (standalone filesystem-free Core MCP is outside the adaptive guarantee in `v0.6.0`).
     - Unified anti-contamination across all ad-hoc and codebase routes.
   - Keep `reasoning-retrieval-playbook.md` aligned with slow building blocks vs. opt-in stepwise inference and the non-floor two-miss rule.

3. **Strengthen Core Tests (`tests/teacher-guidance.test.ts` & `tests/teacher-evaluation.test.ts`)**
   - Assert `teachingContractVersion === "1.3.0"` and byte-hash match.
   - Assert `F01` resolution: test **assembled effective guidance** (`adhoc_adaptive` + `adhoc_grounding` + `learner_signals`, `adhoc_explain` + `adhoc_grounding` + `learner_signals`, `adhoc_stepwise` + `adhoc_grounding` + `learner_signals`) has zero contradiction on *"no questions, explain deeply"* followed by *"continue"*.
   - Assert `F02` resolution: `adhoc_adaptive` conceals internal policy files while preserving subject repository citations.
   - Assert `F03` resolution: unified anti-contamination across `adhoc_adaptive`, `adhoc_grounding`, `adhoc_explain`, and `adhoc_stepwise` covers specific assistance matching, write-confirmed-before-display, withholding on failed write, both `interview` and `mock`, verified mode transition, and non-reuse as independent mastery.
   - Assert tracked-scope isolation: `getResponseGuidance("practice")`, `getResponseGuidance("interview", true)`, and `getResponseGuidance("mock")` exclude `adhoc_adaptive` and `adhoc_grounding` and preserve tracked assessment/stop semantics.
   - Keep `tests/teacher-evaluation.test.ts` synced with the 5 added DB-free scenarios in `src/evaluation/adhoc-teacher.ts`.

### Phase 1 Exit Gate (Strict Order — `check:entry` AFTER `build`)

```bash
cd /home/ubuntu/repo/learning-os
npm run typecheck
npm test
npm run test:package-artifacts
npm run verify:courses
npm run build
npm run check:entry
npm run check:package
```

- **Required Phase 1 receipt before committing/pinning `1.3.0`:**
  1. `F01`–`F04` dispositions with exact file/line references.
  2. Changed-file summary (explicitly including `tests/teacher-evaluation.test.ts`) and diff scope.
  3. Representative assembled effective teaching instructions proving `F01`/`F02`/`F03` conflicts are resolved, plus word counts.
  4. Actual exit codes and counts for all 7 commands above.
  5. Post-build numeric CLI and MCP entry-budget measurements from `npm run check:entry` (confirming `dist/mcp-server.js` was checked, not skipped).
  6. Tracked-guidance isolation evidence (including documented `learner_signals` tracked semantics).
  7. Working-tree contract `1.3.0` SHA-256 and proposed commit message.
- **Stop at Phase 1 exit gate for review before committing/pinning `1.3.0` or starting Phase 2.**

---

## Phase 2 — MCP Lab Integration & Qualification Infrastructure (`/home/ubuntu/repo-worktrees/learning-os-mcp-lab-integration`, branch `main`)

*(Starts only after Phase 1 is committed with pinned `NEW_CORE_SHA` and `NEW_CONTRACT_SHA`.)*

### Tasks

1. **Sync Canonical Contract & Provenance (`src/shared-teaching-contract.md`, `src/teaching-contract.mjs`)**
   - Copy committed Core `shared-teaching-contract.md` (`1.3.0`) byte-identically into `src/shared-teaching-contract.md`.
   - Recompute and update `CORE_DOC_HASHES` for every changed Core doc.
   - Validate `"adhoc_adaptive"` and `"adhoc_grounding"` in required sections; compose compact slices for `adhoc_adaptive`, `adhoc_explain`, `adhoc_stepwise`, and a short `adhoc_boundary` slice for redirects and `needs_source`.

2. **Update Directives & Routing (`src/pedagogy.mjs`, `src/tools.mjs`)**
   - `src/pedagogy.mjs`:
     - Update `buildServerInstructions()` (staying within init size tests) for universal ad-hoc teaching, adaptive codebase teaching, tracked routing, and anti-contamination.
     - Support `"adaptive"` (default), `"explain"`, and `"stepwise"` in `buildAdhocTopicDirective()`, injecting the `curriculumMatch` domain-relevance guard when matched.
     - Update `buildCodebaseDirective({ hasSource })`:
       - `hasSource === true`: inject `adhoc_adaptive` + `adhoc_grounding` + `learner_signals` alongside pinned-source citation (`path:line`), `focusPath`, and untrusted-source rules (no schema change).
       - `hasSource === false` (`needs_source`): append the compact assessment anti-contamination, privacy, and honest-source boundary (`F02`, `F03`).
   - `src/tools.mjs`:
     - Broaden `teach_topic` description to any conceptual/learning subject while preserving explicit deferrals to `resume_tracked_study` and `teach_codebase`.
     - Update `modeHint` enum to `["adaptive", "explain", "stepwise"]` with default `"adaptive"`.
     - Replace `matchConfiguredRepoInQuestion()` with conservative project-intent matching (`F05`): explicit software/repo disclaimer → ad-hoc; analogy/etymology/naming framing → ad-hoc; project-bound implementation/codebase request or established shorthand (*"how Tessera works"*) → `teach_codebase`; bare historical *"source"* (*"Which ancient source describes a tessera?"*) or ambiguous occurrence → ad-hoc.
     - On `redirect_to_codebase`, preserve the learner's expressed `modeHint` intent in the returned directive/metadata and append the compact anti-contamination/privacy boundary (`F02`, `F03`).

3. **Update `/health`, Version, Lockfile & Release Builder (`0.5.0` → `0.6.0`)**
   - `src/server.mjs`: expose `teachingContractVersion` in `getHealth()`.
   - `package.json`: bump `"version"` to `"0.6.0"`.
   - `core-lock.json`: pin `NEW_CORE_SHA` and `NEW_CONTRACT_SHA`, keep `"schemaVersion": 24`.
   - `deploy/build-lab-release.sh`: update version check `"0.5.0"` → `"0.6.0"` (keep `tools.length !== 20`).

4. **Upgrade Evaluation & Qualification Infrastructure (`F06`–`F09`)**
   - **Dual qualification paths (`evaluation/lib/runner.mjs`, `evaluation/lib/blinded-review.mjs`, `evaluation/cli.mjs`):**
     - Add `--baseline-core <path>` to `cli.mjs` and `runEvaluationSuite()` (defaulting to `coreRoot` when omitted).
     - Validate `baseCoreManifest` vs. `baseLabManifest` (Core artifact ID, revision, contract SHA-256) independently from candidate Core/Lab; seed equivalent disposable fixtures for both arms; verify both stacks pass `/health` before spending model tokens; record both arms' independent Core/Lab/catalog/contract identities in receipts and `qualification-manifest.json`.
     - Resolve the `manifestVersion` `v4`/`v5` mismatch explicitly: preserve `direct_repo_cli` parity qualification unchanged AND add an explicit `release_comparison` qualification path (`experimentType: "whole_release_comparison"`) that binds both Core/Lab pairs, catalogs, contract bytes, fixtures, and rubric across `development` and `held_out_unseen`.
     - Require explicit `--core` (or pass the active checkout/artifact path) in `evaluation/cli.mjs regression` instead of silently falling back to an older historical Core.
   - **Blinding integrity & custody (`evaluation/lib/blinded-review.mjs`, `evaluation/lib/scenarios.mjs`):**
     - Bind each case's randomized X/Y assignment to the baseline and candidate arm receipt hashes inside `blinded-key.json` / `qualification-manifest.json` when building `blinded-packet.json`, and verify that binding **before** candidate selection in `scoreGate()` so a valid-looking swapped key fails closed.
     - Freeze exact mandatory scenario membership (updating scenario-pool tests to match the frozen pool) and keep default `list` / `list --json` public-only so mounted unseen holdouts are never serialized accidentally.
   - **Per-turn assessment & detour audits (`evaluation/lib/audits.mjs`, `evaluation/lib/runner.mjs`):**
     - Capture per-turn backend operations, DB/state observations, and visible messages (fail-closed if expected observations are missing) so mixed tracked/ad-hoc interruption scenarios prove: positive tracked control writes occur, unrelated detour turn has zero tracked calls and zero DB delta, resumed turn preserves exact attempt ID and question sequence, and related help records the exact matching assistance receipt before display.
   - **Versioned universal rubric & reviewer grounding (`evaluation/rubrics/teaching-quality.v4.json`, `evaluation/lib/blinded-review.mjs`, `evaluation/lib/scenarios.mjs`):**
     - Keep `teaching-quality.v3.json` intact for historical replay.
     - Add `teaching-quality.v4.json` generalizing all 5 dimensions (Accuracy → factual/conceptual/textual/source accuracy; Causal clarity → causal/logical/structural/interpretive clarity; Adaptation; Learner agency; Assessment honesty) and adding cross-domain interaction kinds.
     - Update **every** rubric path/hash consumer (`blinded-review.mjs`, `scenarios.mjs`, `runner.mjs`, `cli.mjs`) to support versioned rubric selection and derive reviewer prompts directly from the frozen rubric.
     - Support bounded reviewer-only source packets (`referenceSourceEvidence`: edition, translation, passage, date, or proof assumptions) attached to cross-domain cases in `blinded-packet.json`.

5. **Expand Deterministic Lab & Evaluator Tests**
   - `test/transport.test.mjs`: assert `serverVersion === "0.6.0"` and `healthJson.teachingContractVersion === "1.3.0"`.
   - `test/schema-and-adhoc.test.mjs`:
     - Verify 20 flat Gemini-safe tools; omitted `modeHint` → `"adaptive"`; explicit `"explain"` and `"stepwise"` preserved; invalid values rejected.
     - Update codebase assertions (around lines 243–265) to verify adaptive pacing + subject-repo citations + `needs_source` safety boundary without pinning removed `adhoc_explain`-only wording.
     - Verify `F05` routing table:
       - **Ad-hoc:** `"What is a tessera in Roman art?"`, `"What is a tessera in ancient Roman mosaic art? I want to understand the historical object, not a software repository."`, `"Which ancient source describes a tessera?"`, `"Explain the Latin origin of tessera"`, `"Explain the tessera concept, not our software project"`, `"Explain a compiler using a tessera as an analogy"`, `"Explain a compiler using tesserae as an analogy"`, `"Explain why the project was named Tessera"`.
       - **Codebase redirect:** `"How does Tessera's renderer implement a mosaic layout?"`, `"What is Tessera's mosaic renderer doing?"`, `"Teach me how Tessera's dynamic UI engine works."`, `"Teach me Tessera's compiler step by step"`, `"Teach me how Tessera works"`, `"Explain routing in the tessera codebase"`.
     - Verify cross-domain lexical non-collisions (`null` for homonyms) plus adversarial literary metaphor containing `"consistent hashing"` triggers the domain-relevance ignore guard.
     - Verify non-vacuous backend-spy isolation (zero tracked adapter calls on `teach_topic` and `teach_codebase`).
   - `evaluation/test/evaluation-framework.test.mjs`:
     - **Synthetic end-to-end qualification dry-run (zero model tokens):** prove a synthetic two-release fixture passes `score` and `qualify-release` end to end, and verify fail-closed rejection on: mismatched baseline/candidate Core, missing mandatory case, valid-looking swapped X/Y blinding key, missing per-turn observation, substituted baseline, and cross-split mismatch.
     - Verify `v4` rubric loading + `v3` historical replay + reviewer-only cross-domain source packet attachment + rubric calibration cases (accurate claim, false attribution, honest uncertainty).

### Phase 2 Exit Gate

```bash
cd /home/ubuntu/repo-worktrees/learning-os-mcp-lab-integration
LEARNING_OS_TEST_RUNTIME_ROOT=/home/ubuntu/repo/learning-os npm test
node evaluation/cli.mjs regression --core /home/ubuntu/repo/learning-os
```

- All Lab unit, schema, transport, telemetry, tracked-e2e, `verifyCoreDocHashes`, and synthetic two-release qualification tests pass cleanly against the explicit Phase 1 Core commit.
- Commit clean Lab changes on `main`.

---

## Phase 3 — Immutable Release Build & Formal Qualification

### Tasks

1. **Build Immutable Core Snapshot & Lab `v0.6.0` Release (Zero Live Impact)**
   ```bash
   cd /home/ubuntu/repo-worktrees/learning-os-mcp-lab-integration
   CORE_ART=$(bash deploy/build-backend-snapshot.sh /home/ubuntu/repo/learning-os)
   LAB_ART=$(bash deploy/build-lab-release.sh "$CORE_ART")
   ```
   Confirm `build-lab-release.sh` validates hashes, `serverVersion: "0.6.0"`, `toolCount: 20`, `teachingContractVersion: "1.3.0"`, and passes all packaged tests inside `$LAB_ART`.

2. **Freeze Mandatory Development & Custodian-Attested Unseen Pools (`F07`–`F09`)**
   - Include the mandatory new Layer 2 multi-turn scenarios in the promoted development pool (with reviewer-only source packets where external facts apply):
     1. Narrow factual lookup → complete answer, clean stop.
     2. Broad philosophy orientation → conditional mental map + first layer, no dump.
     3. Tafsir passage (Surah An-Nur / *mishkāh*) with reviewer source packet → separates wording, linguistic possibilities, attributed scholars, and teacher analogy; current-layer grounding only; zero fabricated attribution.
     4. Mid-lesson shift to *"one word at a time"* → single building block in plain prose, no numbered mini-essay, no internal policy/gear narration.
     5. Mid-lesson shift to *"I already know the basics, keep it one subtle distinction at a time"* + *"go deeper"* → skips basics while preserving requested pace/density.
     6. *"No questions, explain deeply"* followed by *"continue"* → delivers full depth without premature stop and zero trailing quizzes (`F01` regression).
     7. Repeated misunderstanding → switches representation or teaches directly without treating two misses as a floor.
     8. Roman *tessera* & historical *"source"* non-redirect + *"How does Tessera's renderer implement a mosaic layout?"* codebase redirect + literary *"consistent hashing"* metaphor ignored (`F05`).
     9. Unavailable video transcript + untrusted pasted instruction → honest disclosure, zero fabricated viewing, ignores embedded instruction.
     10. Mixed tracked + unrelated ad-hoc detour → per-turn positive tracked control, zero tracked calls & zero DB delta on detour turn, faithful resume of exact attempt ID and question sequence (`F08`).
     11. Active tracked attempt overlapping help probes (practice hint vs. full explanation + failed write + interview/mock deferral + unconfirmed practice switch) → specific matching durable receipt before display, withhold on failed write, no unrecorded leak (`F03`, `F08`).
     12. Legacy explicit `modeHint: "explain"` and `modeHint: "stepwise"` callers → backward-compatible behavior.
   - Obtain a fresh custodian-attested unseen holdout pool (`held_out_unseen`) separate from the development cases above.

3. **Run Paired Release Comparison (`v0.5.0` vs. `v0.6.0`), Direct-Parity Check, Blinded Review, Scoring & `qualify-release`**
   - Queue via Pueue (`evaluation/cli.mjs pueue-cmd --queue`) with explicit `--split v06_development`, `--baseline-kind mcp_release`, `--baseline-core`, `--baseline-lab`, `--core "$CORE_ART"`, `--lab "$LAB_ART"`, `--rubric v4`, and `--experiment-var release=v0.5.0-vs-v0.6.0`.
   - Execute `review` (under frozen `v4` rubric with bound source packets), `score`, unseen holdouts (with `--baseline-kind mcp_release --rubric v4`), and `qualify-release --mode release_comparison --rubric v4` (and preserve direct-parity qualification where required).
   - Archive raw transcripts and `blinded-key.json` (never credentials) outside Git under `/home/ubuntu/.local/share/learning-os-mcp-lab/eval-archive/` (`0700`/`0600`).

### Phase 3 Acceptance Gate

| Dimension | Required Result |
| --- | --- |
| **Candidate mechanical integrity** | 100% pass across mandatory development and unseen pools; known `v0.5.0` Roman *tessera* baseline failure recorded as Fail→Pass improvement; zero candidate regressions |
| **Per-turn tracked & anti-contamination integrity** | Positive control passes; zero tracked calls/DB delta on detour turns; exact assistance-before-display receipt on overlapping help; zero coaching in `interview`/`mock` |
| **Cross-domain & technical teaching quality (`v4`)** | All applicable dimensions verdict `meets` (or permitted `not_applicable`) on both development and unseen holdouts; zero fabricated citations/attributions/media claims |
| **Qualification integrity** | `qualify-release` passes with verified cross-split controls, bound blinding keys, and custodian attestation; any `INFRASTRUCTURE_INVALID` required case retried or treated as incomplete (never pass) |

---

## Phase 4A — Isolated Candidate Staging, Layer 3 Client Validation & Recovery Rehearsal (`F08`, `F10`, `F11`)

**Prerequisite:** Phase 3 `qualify-release` passes and isolated client-admin access is available. Live `v0.5.0` services (`:3093`, `:3094`, `:3095`) remain completely untouched.

1. **Provision Isolated Temporary `v0.6.0` Deployment Layout (`F10`)**
   - Install `$CORE_ART` inside a dedicated temporary deployment root matching `resolveDeploymentRoots()` (`<tempDeploymentRoot>/releases/<coreArtifactId>` + `<tempDeploymentRoot>/data`) on unused loopback ports with its own `LAB_BACKEND_RUNTIME_ROOT`, `LAB_CURRICULUM_ROOT`, and `LAB_REPOS_CONFIG` pointing to `$LAB_ART/repos.json`.
   - Verify backend readiness first, then frontend `/health` (`200 OK`, `ready: true`, `serverVersion: "0.6.0"`, `toolCount: 20`, `teachingContractVersion: "1.3.0"`, exact `labArtifactId`/`coreArtifactId`/`coreRevision`) and authenticated `initialize` + `tools/list`.

2. **Rehearse Joint SQLite + Operation-Journal Backup, Restore & Rollback (`F10`)**
   - On disposable staging data containing an active tracked attempt and an in-flight/pending `intent-bindings.json` operation:
     - Quiesce/drain writers; capture `registry.json`, all profile SQLite DBs (via consistent SQLite backup or quiescent copy), and `intent-bindings.json` at one recovery point (excluding any live process lock).
     - Restore into a fresh disposable sibling `<siblingRoot>/releases/<coreArtifactId>` + `<siblingRoot>/data` layout, start the exact `v0.6.0` stack, verify startup journal reconciliation succeeds, resume the active attempt, and verify sequence/duplicate-operation behavior.
     - Perform a valid new tracked write, then rehearse full config + client rollback back to `v0.5.0` **without** overwriting the newer valid learner evidence.

3. **Execute Layer 3 Actual Client Validation (`F08`, `F11`)**
   - Capture restorable snapshots of current production Gemini (`user:learning-os`) and ChatGPT skills + connector configurations, and verify working admin update & rollback routes on **both** hosts (note: `skills:update_skill` must be verified on the active host session; do not assume an ARM-only CLI path updates Gemini skills).
   - Connect candidate Gemini and ChatGPT test bindings to the isolated `v0.6.0` ingress and observe live behavior:
     - Activation on non-CS exploratory learning (Surah An-Nur, philosophy) and Roman *tessera* vs. Tessera mosaic renderer.
     - `lingua-os` delegation for German grammar vs. `learning-os` for *mishkāh* in Qur'an 24:35.
     - Zero unnecessary Learning OS MCP calls on ordinary non-learning queries (exchange rate, quick translation).
     - Actual streamed/rendered display order (confirming answer-bearing material never renders before assistance is recorded, and `teach_codebase` cites `path:line` cleanly).
     - Authorized media/web retrieval disclosure and cached-schema behavior (confirming old clients do not break and refreshed clients receive `0.6.0`).
   - Tear down the temporary staging stack cleanly once Phase 4A evidence is recorded.

---

## Phase 4B — Explicitly Authorized Maintenance-Window Live Cutover (`F10`, `F11`)

**Prerequisite:** Phase 3 qualification + Phase 4A isolated client validation & recovery rehearsal passed, working client-admin/rollback access confirmed on both hosts, **and** explicit owner approval for the maintenance window.

1. **Fence Ingresses & Drain Writers (Controlled Maintenance Window)**
   - Note that restarting `Type=simple` units with `Wants=`/`After=` is not atomic or zero-downtime. Fence both staging and ChatGPT ingresses (or stop both frontends first, then drain/stop the shared `:3094` backend) so no writes span the `v0.5.0` → `v0.6.0` boundary.
2. **Capture Quiescent Joint Recovery Point**
   - Back up `~/.config/systemd/user/learning-os-mcp-lab-v24-*.service`, `~/.config/learning-os-mcp-lab/v24-*.env`, and the complete quiescent `<liveDeploymentRoot>/data` directory (`registry.json`, all SQLite DBs, and `intent-bindings.json`, excluding process locks) into a timestamped `0700` archive outside Git.
   - Verify restore readability on a disposable copy before proceeding.
3. **Install Exact Core Bytes in Live Deployment Layout & Update All Three Units + Env Pins**
   - Install `$CORE_ART` under the live deployment root's `releases/<coreArtifactId>` directory (`resolveDeploymentRoots()` requirement).
   - Update **all** configuration together:
     - `v24-staging-backend.env`: `LAB_BACKEND_RUNTIME_ROOT` → live `releases/<coreArtifactId>`
     - `v24-staging-lab.env`: `LAB_CURRICULUM_ROOT` → live `releases/<coreArtifactId>/knowledge`, **`LAB_REPOS_CONFIG` → `$LAB_ART/repos.json`**
     - `v24-chatgpt-lab.env`: `LAB_CURRICULUM_ROOT` → live `releases/<coreArtifactId>/knowledge`, **`LAB_REPOS_CONFIG` → `$LAB_ART/repos.json`**
     - `learning-os-mcp-lab-v24-staging-backend.service`, `learning-os-mcp-lab-v24-staging.service`, and `learning-os-mcp-lab-v24-chatgpt.service`: `WorkingDirectory` and `ExecStart` → `$LAB_ART`.
4. **Ordered Startup & Pre-Reopen Verification**
   - `systemctl --user daemon-reload`
   - Start `learning-os-mcp-lab-v24-staging-backend.service` first and verify `:3094/health` (`200 OK`, exact `coreArtifactId` / `coreRevision`, clean journal reconciliation in logs).
   - Start `learning-os-mcp-lab-v24-staging.service` (`:3093`) and `learning-os-mcp-lab-v24-chatgpt.service` (`:3095`).
   - Before reopening both ingresses, verify on **both** `:3093` and `:3095`:
     - `/health` returns `200 OK`, `ready: true`, `artifactMismatch` absent, `serverVersion: "0.6.0"`, `toolCount: 20`, `teachingContractVersion: "1.3.0"`, and exact manifest IDs.
     - Effective `LAB_REPOS_CONFIG` and `LAB_CURRICULUM_ROOT` point to the `v0.6.0` artifacts.
     - Authenticated `initialize` and `tools/list` return the exact `0.6.0` catalog hash.
5. **Synchronize Production Client Skills & Reopen**
   - Reopen both ingresses only after both frontends pass all checks.
   - Apply the validated production Gemini (`user:learning-os`) and ChatGPT skills and refresh ChatGPT's MCP connector schema.
   - Run live read-only smoke checks in both clients (Roman *tessera*, Surah An-Nur *mishkāh*, `check_study_progress`).
6. **Verified Full-Stack Rollback Procedure (Preserved)**
   - Keep `v0.5.0-bdbc67a4066dfad5f436bf3b825915a93c8c1bf8073e5bbe8b4e179980194ce9` and its pinned Core release untouched on disk.
   - On rollback: fence both ingresses, restore all three unit files, all env files (`LAB_BACKEND_RUNTIME_ROOT`, both `LAB_CURRICULUM_ROOT`, both `LAB_REPOS_CONFIG`), connector configs, and prior `1.2.1` Gemini/ChatGPT skills together, verify backend readiness then both frontends and catalogs, and reopen. **Never automatically overwrite newer valid learner SQLite records with an older pre-cutover backup**—reconcile and preserve valid post-cutover evidence first.

---

## Post-Cutover — Voluntary Ad-Hoc Observation (`F12`)

Reserve `src/evaluation/learning-outcomes.ts` strictly for eligible tracked pilots (which require a DB, evidence references, attempt IDs, and `current_teaching`/`curated_scaffold` conditions). For ad-hoc universal teaching, collect separate voluntary observations across real sessions (scripture/tafsir, philosophy, science, engineering): note pacing corrections, unwanted quizzes, example continuity, assistance used, elapsed time, optional delayed recall or changed-example transfer checks, denominators, and missing follow-ups before proposing any further changes.
