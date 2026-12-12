# Learning OS v1.0 — Wayfinder Map & Architecture Blueprint

Created 2026-12-11. The original blueprint used `v0.6.0-1138c20c` (Core `c772732`, contract `1.3.0`). A 2026-12-12 check found Core `049d55f` on `:3093` with contract `1.4.1`. Treat these as historical snapshots. Check the serving build separately from Git before study. See the Layer 4 and Layer 5 dispositions below for superseded milestones.

## Track A personal study

Use one existing goal and a fresh teacher conversation on `:3093`. Keep the runtime stable for the week. The [teaching effectiveness plan](2026-12-12-teaching-effectiveness-plan.md) explains when to consider a separate controlled comparison.

| When | What to do |
| --- | --- |
| Day 1 | Check the profile and goal. Complete one tracked lesson. The teacher uses `study_resume`, then `study_open` if a recommendation needs opening, `study_respond` for the answer and `study_assess` for grading. Ask “What did you record for my last answer?” Check the grade and help received against the receipt. |
| Days 2–6 | Study naturally. Note when you returned without a reminder and one moment when the teacher helped or got in your way. |
| Day 7 | Before review, try a fresh problem without hints and explain the decisive step. If help was needed, record it. If the selector offers different work, record what actually happened. An unfamiliar problem alone does not establish kernel transfer credit. |
| Day 8 | Count unprompted return days. Review what you could do independently and what still needed support. Use one concrete example to guide the design discussion below. |

---

## Destination

Ship **Learning OS `v1.0.0`** as a polished, **open-source, local-first CLI + self-hostable Streamable HTTP MCP** product:
- **Hybrid flagship positioning:** Keep universal ad-hoc teaching + verified structured tracks (`backend-systems`, `frontend-revision`), **and** elevate **"Learn / Verify Your Own Repo"** (`learning-os repo add` + zero-onboarding capture of real work bugs/diffs into tracked checks) as the flagship `v1.0` hook.
- **Single canonical runtime:** Fold `learning-os-mcp-lab`'s proven runtime capabilities (Contract `1.3.0` slice routing, `teach_topic`, configured read-only `teach_codebase`, phase-safe responses, and safety boundaries) into public `learning-os`. Shrink `learning-os-mcp-lab` to the private evaluation, holdout, and deployment harness.
- **Non-negotiable moat:** Durable SQLite learner truth (`createTeacherKernel`, schema `24` preserved), honest assistance/exposure accounting, strict `interview`/`mock` isolation, and provider neutrality.

## Out of Scope (`v1.0`)

- Multi-tenant hosted SaaS (accounts, OAuth, billing, public hosted MCP ops for external users).
- Deferred roadmap epics until after Day-7 N=1 evidence + `v1.0` unification: Dynamic Exploration Graph & Codemaps, planner/selector rewrites, Pi Durable / Vercel Workflows async runtime, sandboxed execution labs, team/mentor multi-user checkrides.
- Public `wayfinder:*` GitHub Issues (this local Markdown map is the sole decision index).

---

## Decisions Settled (Round 1 — 2026-12-11)

1. **Audience & hosting:** Open-source local-first CLI + self-hostable HTTP MCP; no multi-tenant SaaS.
2. **Positioning:** Hybrid (universal ad-hoc + structured tracks + flagship "Learn / Verify Your Own Repo" capture).
3. **Core vs. Lab boundary:** Unify runtime into public `learning-os`; keep evals, sealed holdouts, and personal Caddy/systemd configs private in `learning-os-mcp-lab`.
4. **Sequencing.** Complete [Track A](#track-a-personal-study) before the productization sprint.
5. **Tracking:** Local Markdown map (`docs/agent-plans/v1-wayfinder-map.md`), not public GitHub Issues.

---

## Code-Verified Engineering Blueprint (Audited 2026-12-11)

*Verified read-only across Core `8bd6309` and Lab `847d0b9` by `@los-v1-unify-sol` (`codex` `gpt-6.2-sol`) and `@los-v1-product-hydrogen` (`agy` `gemini-4-hydrogen`), with critical seams spot-checked directly.*

### 1. Core + Lab Runtime Unification (Zero Dual Owners, Schema 24 Preserved)

- **Recommended MCP surface:** **7-tool compact default** (`study_next`, `study_submit`, `study_help`, `study_status`, `study_notes`, `teach_topic`, `teach_codebase` — ~16.6 KB catalog vs. 27.4 KB for Lab's 20-tool flat catalog, saving ~10.3 KB on catalog + instructions) **plus** an opt-in **`lab-compatible` 20-tool preset** so existing Gemini/ChatGPT/Codex connectors keep working cleanly during migration. Never mix both `study_notes` schemas on the same endpoint.
- **Module ownership map:**
  - **Move/rewrite into Core `src/mcp/`:** `tools.mjs` → `tools.ts`/`catalog.ts`/`compat.ts`; `pedagogy.mjs` → `teaching.ts`; `teaching-contract.mjs` → `src/teacher-guidance.ts`; `source-access.mjs` → `source-access.ts`; `knowledge.mjs` → `curriculum.ts`; `config.mjs` → `config.ts`; `tracked-adapter.mjs` → `tracked.ts`/`phase-response.ts`; `intent-store.mjs` → `intent-store.ts`; `telemetry.mjs` (event interface only) → `telemetry.ts`.
  - **Retire (`delete-first` once unified):** Lab's duplicate `shared-teaching-contract.md`, `http-transport.mjs` (port Origin/auth/media checks into `src/mcp-http.ts`), `backend-client.mjs` (production loopback proxy), and `backend-service.mjs` (second HTTP server).
  - **Keep private in Lab:** `evaluation/`, sealed holdouts, `deploy/` systemd/Caddy configs, and release qualification archives.
- **Critical safety seams verified in code (MUST preserve during unification):**
  1. **Phase-safe projection before serialization:** Raw Core `buildResumeCommitment` (`src/study/continuation.ts:249`) returns `criteria` unconditionally before commitment; Core MCP must apply Lab's phase-safe projection so private rubrics and `teacherOnlyCalibration` never leak pre-submit.
  2. **Durable open/reject journal (`intent-store.ts`):** Schema 24 `challenge_dispositions` has no binding lifecycle or payload-hash column; keep the external atomic journal in Core (`synchronous = FULL` + startup reconciliation) while bound open/reject replay is supported. Fix the cancelled-token replay edge case (`L/src/intent-store.mjs:294–306`).
  3. **Atomic assistance verification:** Require actual committed exposure/hint/scaffold rows before authorizing display; distinguish failed transaction from lost post-commit response.
  4. **HTTP transport hardening:** Port Lab's Origin check, media-type negotiation, and mandatory auth/secret-path startup guard into `src/mcp-http.ts`, and reject `dbPath` in managed HTTP mode.

### 2. Three Stress-Test Friction Fixes (Bundled into `v1.0`)

1. **Parked-session visibility:** Add `isParked: boolean` per `openSessions[]` row in `src/mcp/tools.ts:1494–1502`, resolved against each row's own goal bookmark (cached per goal).
2. **`modeHint: "stepwise"` vs. `"no quiz"` conflict:** Add optional `questioning: "auto" | "none" | "guided"` to `teach_topic` and `teach_codebase` (plus narrow legacy phrase fallback for explicit `"no quiz"` / `"explanation only"`), keeping pacing orthogonal to questioning while preserving tracked-boundary rules in every branch.
3. **`teach_codebase` bloat & blind line slicing:** Measured `4,234` JSON bytes (`27` lines) of repeated `teachingDirective` on every `ok` call (`12,547` bytes total). Cap per-call directive to `<= 6` short rules (`<= 1,536` bytes), add case-sensitive `focusSymbol` declaration indexing on existing git-blob snapshots (zero heavy AST deps), bound total result to `<= 16 KiB` (`<= 8 KiB` source, `<= 12` path suggestions), and enforce strict pre-Git path-traversal + pre-index secret quarantine.

### 3. Layer-1 Safety & Boundary Vitest Porting Matrix

Port deterministic Layer-1 suites into Core `tests/`:
- `tests/mcp-assistance-boundary.test.ts` — `S1a` (positive exposure/hint), `S1b` (failed `teach_first` → zero rows + withhold), `S1c` (failed `hint`/scaffold → zero rows + withhold), `S2` (unconfirmed `mock` → `practice` switch keeps `mock` + zero coaching).
- `tests/mcp-adhoc.test.ts` — `S3` (unavailable URL + untrusted prompt injection sentinel), `Roman tessera` vs. `Tessera` adversarial routing, unrelated detour isolation.
- `tests/mcp-source-access.test.ts` — `../../etc/passwd` + encoded/absolute traversal, symlink/binary/secret quarantine, `focusSymbol` ranking, byte/line caps.
- `tests/mcp-tracked-recovery.test.ts` — 3 crash boundaries on open/reject journal, cancelled-token replay rejection, stale focus/revision clearing.
- `tests/teacher-guidance.test.ts` & `tests/mcp-{server,http}.test.ts` — Contract `1.3.0` hash/slice integrity, pre-commit rubric sentinel checks, HTTP Origin/auth guards.

### 4. Flagship UX: "Learn / Verify Your Own Repo" & Zero-Onboarding Capture

- **Zero DB migration required (`schema 24` fits cleanly):**
  - Store repo allowlist outside Git (`~/.config/learning-os/repos.json`, `LEARNING_OS_REPOS_CONFIG`), default `treeMode: "pinned"` (`git show <sha>:<path>`) with optional `--mode worktree` (`resolveContainedPath` + `deniedGlobs` + `dirtyWorktree: true`).
  - `learning-os repo add|list|remove` manages local repos.
  - `learning-os capture [--repo <id>] [--commit <sha> | --staged | --diff <range> | --file <path>[:L1-L2]] [--symptom "..."] [--capability predict|debug|explain] [--now]` lazily creates `topic/goal: repo-captures` (with confirmation), stores provenance in `concepts.source = 'repo'` + `concepts.source_id = '<repo>@<sha>:<path>#L...'` (**leaving `concepts.file_path = NULL`** so `verify-courses.ts` never fails), and attaches `require_transfer = 1, require_durability = 1`.
- **Exposure and readiness rule** (`src/kernel/evidence.ts:641–660, 1080–1115`). For `--watched-fix`, open the attempt first. Immediately record `solution_walkthrough` exposure before the learner responds. The projector treats that result as exposed. A qualifying uncued Day-7 result can advance readiness from exposed to guided. Transfer and durability have separate criteria. Independent readiness requires that the two latest gradable unaided results are correct (`hint_level = 0`, `retrieval_valid = 1`). The results must differ in task ID or version, with zero active blocking misconceptions.

### 5. First-5-Minutes CLI, Packaging & Repo Hygiene

- **New CLI commands:**
  - `learning-os setup [--dry-run] [--target claude|codex|opencode|cursor|http|all]` — auto-detects local agent configs, installs `learning-os-teacher` skill (symlink/copy, idempotent, non-destructive), prints HTTP snippet, confirms before writing.
  - `learning-os doctor [--json] [--http <url>]` — ordered check of Node >=22, `better-sqlite3` ABI, SQLite `user_version=24` + `integrity_check` + `foreign_key_check`, knowledge root, Contract `1.3.0` SHA-256, MCP `initialize`+`tools/list` handshake, and registered repos.
  - `learning-os status` + `learning-os report --out progress.html` — terminal `concept × capability` readiness matrix, reliance ratio, parked/open sessions, due queue, last-5 evidence receipts, and zero-dependency CSP-locked static HTML report.
- **Verified packaging traps to fix in `v1.0`:**
  1. **Global-install `dataDir` split-brain:** `src/cli.ts:122` uses `resolve("./data")` (and lines `123–124` still reference `../job-hunter` and `../ai-feeds`), whereas `src/mcp/tools.ts:52` uses `new URL("../../data", import.meta.url)` (which lands inside `node_modules/learning-os/data/` on global install!). Unify on one XDG/OS user data resolver (`LEARNING_OS_DATA_DIR` override).
  2. **Missing `learning-os` bin & hardcoded `0.1.0`:** Add `"learning-os": "./dist/cli.js"` alongside `"tutor"` in `package.json`, read version dynamically in `src/cli.ts:821` and `src/mcp-server.ts:19`.
  3. **Public repo hygiene:** `data/profiles/{backend-systems,frontend}/tutor.db` and `registry.json` are currently tracked in public Git; `docs/agent-web-session-instructions.md:3,11` hardcodes `/home/ubuntu/repo/learning-os`; `docs/` has 68 files (`956 KB`, 20 internal `docs/agent-plans/`); 20+ stale local branches exist; `knowledge/` has 9 clean tracks (`189` concepts, `0` missing `.md`) ready to tag as `flagship` (`backend-systems`, `frontend-revision`) vs. `starter`/`example`.
  4. **Clean-room CI gate:** Replace hardcoded `learning-os-0.1.0.tgz` in `.github/workflows/ci.yml:41` with dynamic tarball install in `/tmp` across Node `[22, 24]` running `learning-os doctor --json` + MCP `initialize`/`tools/list`.
- **Day-7 return pull-hook contingency (only if uncued return < 50%):** `learning-os due --brief` (1-line output, silent when nothing is due, 15-min cached shell MOTD or opt-in daily cron/webhook).

---

## Open Decisions — Round 2 Frontier (Settle on Day 8 Before Coding)

| ID | Decision | Recommended Default |
| :--- | :--- | :--- |
| **D1** | **Canonical MCP wire contract:** 7-tool default + opt-in 20-tool `lab-compatible` preset, or 20-tool default? | **Yes — 7-tool default + 20-tool `lab-compatible` preset.** |
| **D2** | **Cutover journal continuity:** Must already-issued Lab bindings and open/reject replay receipts survive the Lab→Core cutover? | **Yes — reconcile & transfer the journal on cutover** (or explicitly expire in-flight tokens in a maintenance window). |
| **D3** | **Global-install `dataDir`:** Default to XDG/OS user data dir (`~/.local/share/learning-os`) outside repo checkouts? | **Yes — XDG/OS default shared across CLI, kernel-CLI, and MCP, overridable via `LEARNING_OS_DATA_DIR`.** |
| **D4** | **CLI naming & first-run profile:** Add `learning-os` bin (keeping `tutor` alias) and let `setup`/`capture` prompt `[y/N]` to create `"default"` profile? | **Yes.** |
| **D5** | **Public `main` hygiene before `v1.0.0` tag:** Untrack personal `data/profiles/*` and prune/archive internal `docs/agent-plans/*` (keeping personal DBs on a private branch/backup)? | **Yes.** |
| **D6** | **Repo capture over MCP:** Expose optional capture pre-step on `study_next` (or dedicated MCP call), or keep `learning-os capture` CLI-only in `v1.0`? | **Add MCP capture support** so IDE agents (Codex/Claude Code/Cursor) can trigger it directly. |
| **D7** | **Day-7 return pull hook:** Build `learning-os due --brief` MOTD/cron hook? | **Data-gated on Day 7:** build only if uncued return < 50%. |

---

## Execution Phases & Ownership Map

| Phase | Timing | Primary Owner ("With Whom") | Scope & Exit Criteria |
| :--- | :--- | :--- | :--- |
| **Phase 0 — Housekeeping Closure** | Today | Coding agent on `arm_webharness` | Update stale v0.6.0 `"RELEASE HELD"` headers, publish this map, link from `docs/README.md`, commit & push cleanly. |
| **Phase 1 — Personal study** | Days 1–7 (code frozen) | Learner and teacher | Follow [Track A](#track-a-personal-study). Record the independent check, return days and teaching friction. |
| **Phase 2 — Round-2 Design Gate** | Day 8 (10–15 min) | Main planning chat on `arm_webharness` | Lock `D1`–`D7` using Day-7 evidence before opening implementation branches. |
| **Phase 3 — `v1.0` Unification & Packaging Sprint** | Post-Day-8 | Main coding agent + Claive worktree workers (`learning-os`) | Execute in isolated git worktrees: **Workstream A** (Core+Lab MCP unification, 3 stress-test fixes, Layer-1 safety Vitest matrix), **Workstream B** (`repo`/`capture`/`setup`/`doctor`/`status`/`report`), **Workstream C** (packaging, docs/branch hygiene, clean-room `npm pack` CI). |
| **Phase 4 — Validation, Cutover & `v1.0.0` Cut** | Post-Sprint | Coding agent + private `learning-os-mcp-lab` ops harness + you | Stage on `:3193`–`:3195` (disposable profiles), rehearse post-write rollback, run 5-min fresh-install test, cut over `:3093`–`:3095`, retire duplicate Lab runtime code, tag `v1.0.0`. |

### Explicit Guardrails (What NOT to Do)

- **No new synthetic eval sweeps or prompt tuning** during the 7-day study loop.
- **No deferred roadmap epics** (`dynamic-exploration-and-codemaps`, planner/selector rewrites, Pi Durable / Vercel Workflows async runtime, sandboxed execution labs) until after Day-7 data and `v1.0` unification.
- **No edits to live `:3093`–`:3095` services or `data/profiles/*`** during development sprints — all `v1.0` work runs in isolated git worktrees and disposable profiles.
- **Decoupled Tessera item:** The stale `"22-primitive"` JSDoc comment in `tessera/packages/spec/src/catalog.ts:33` stays in Tessera's own backlog.

---

## Layer 4 Implementation Disposition — Teaching Intelligence (2026-12-11)

- **Status:** Implemented and mechanically verified on the unified canonical Core runtime (Schema `24` preserved; live `:3093`–`:3095` services and `data/profiles/*` untouched).
- **Authoritative teaching contract:** Upgraded `skills/learning-os-teacher/references/shared-teaching-contract.md` from `1.3.0` to `1.4.0` with one 5-tier precedence order, 5 independent teaching dimensions (`pace`, `depth`, `questioning`, teaching vs. assessment, representation), conflict-free slow/stepwise direct explanation vs. opt-in guided inference, and domain-neutral generic tracked guidance.
- **Preference propagation & schema parity (WP-A):** Added orthogonal structured controls (`modeHint`, `questioning`, `pace`, `depth`) and JSON-Schema-advertised non-blank validation (`pattern: "\\S"`) to both `TeachTopicSchema` and `TeachCodebaseSchema` in `src/mcp/catalog.ts`, reused them in `src/operations/universal-teaching.ts`, and propagated preferences through `redirect_to_codebase` (`recommendedArgs`), `clarify_source`, and `teach_codebase` (`focusPath` follow-ups).
- **Universal positive-evidence source routing (WP-B):** Replaced possessive/Tessera-specific heuristics in `src/operations/source-routing.ts` with `resolveSourceRoute` requiring positive software or registered-path evidence, returning order-independent `clarify_ambiguous` (`clarify_source`) when multiple repos match, adding qualifier-aware domain mismatch checks in `src/knowledge/curriculum-retrieval.ts`, and tightening focus-path/limit guards in `src/knowledge/source-access.ts`.
- **Domain-neutral tracked teaching & compact guidance (WP-C):** Unified phase-appropriate tracked guidance in `getTrackedPhaseGuidance` (`src/teacher-guidance.ts`, attached in `src/runtime.ts` across `study_resume`, `study_open`, `study_respond`, `study_assess`, `study_assist`, and `study_repair`), reduced redundant serialized directives across ad-hoc, codebase, and tracked routes without dropping safety/rubric-privacy/evidence rules, and added backward-compatible `teachingContractSha256` validation to version-2 intent bindings (`src/operations/intent-store.ts`, `src/operations/tracked-operations.ts`) so stale-contract bindings fail safely with `STALE_INTENT`.
- **Verification boundary (WP-D):** Deterministic canonical-runtime verification (10 targeted regression areas, 650+ Core Vitest checks, 6 crash-recovery boundaries, clean `npm pack` install, CLI/stdio/HTTP smoke tests, and Lab evaluation framework) verified mechanically; live model behavioral evaluation status recorded in closure notes (not claimed as human learning gains).
- **Next-layer dependencies (Layer 5 / Layer 6):** Layer 5 conversational onboarding/profile UX and repository capture build on Contract `1.4.0` and `resolveSourceRoute`; Layer 6 operational cutover and learner-store migration remain out of scope for Layer 4.

## Layer 5 Implementation Disposition — Conversational UX (2026-12-11)

- **Canonical interface:** 15 public tools, adding `study_onboard`, `study_profile`, and `study_capture` to the shared CLI/stdio/HTTP dispatcher. Compact JSON Schema references are generated from runtime schemas. The advertised MCP entry is 431 words / 20,085 bytes, within the updated 20,480-byte catalog budget. Hosted-client schema discovery remains a Layer 6 qualification check.
- **Onboarding:** Reuses the existing planner and materializer. Read-only proposal binds normalized intake, target, catalog fingerprint, planning time and materialization choices. Confirm creates a profile or adds a goal; deterministic goal identity makes a matching repeat confirmation a replay. Explicit profile selection is separate from ordinary reads; additional profiles do not silently replace the active one.
- **Repository learning:** Local operator `tutor repo add|list|update|remove` and `--repos-config` manage pinned, approved paths through the shared source authority. The runtime refreshes the config and catalog. Capture proposes and confirms a source-derived objective with immutable repository/commit/path/range provenance; the learner DB does not store the raw excerpt. Watched-fix capture creates no mastery evidence and returns the instruction to record solution exposure via `study_assist` on the relevant attempt. The tested assisted-to-unaided progression preserves the two-distinct-result readiness requirement. The teacher must actually record the exposure; capture alone cannot prove human or model compliance. Dirty/staged source capture remains deferred.
- **Independent product-journey verification:** `tests/layer5-product-journeys.test.ts` covers first-run, nontechnical study, multi-profile and goal continuity, pinned source capture, failure/recovery, and canonical JSON-RPC parity. The independent worker detected a persistent journal guard in an unused learner store. Lazy ownership for a fresh store resolves it while existing stores retain startup recovery and exclusive ownership. Restored Feynman teach-back entry guidance; adjusted schema tests to resolve and verify compact references rather than discard validation assertions.
- **Core acceptance:** Pueue task 195 passed typecheck, build, 711/711 tests in 54 files (bounded concurrency), 5/5 package-artifact tests, curriculum verification, entry check, and 702-file package privacy check. Task 196 installed the actual tarball in a clean temporary project without Lab and exercised the installed CLI and stdio plus authenticated canonical HTTP: zero learner files for initial ad-hoc teaching; proposal/confirmation across transports; replay-safe Economics lifecycle; repository registration/capture and provenance; exactly one attempt, evidence event and review card. All six real open/reject crash boundaries remain green. Contract 1.4.0 and schema 24 unchanged.
- **Operational boundary:** No learner-store migration, connector refresh, service retirement, public release, dirty-worktree capture or model/human pedagogical qualification. Layer 6 owns installation/diagnostics, operator topology, safe store migration, repository hygiene and release qualification. The owner has superseded the historical compatibility and seven-day freeze requirements; live availability need not be protected during authorized operational cutover, but learner data must be preserved.

