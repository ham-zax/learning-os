# Pre-Registered Diagnostic Spec — Block 3, Cell C (Version-Specific Codebase Grounding & Retrieval Efficiency)

**Date:** 2026-12-11  
**Status:** **CANDIDATE TUNING CLOSED** (Tasks `166`–`168`; `v0.6.0-1138c20c` frozen; `sealed-c2/` kept sealed; evaluator vNext `95c16197...` implemented and verified on C1 + scoring boundary)  
**Frozen Candidate Under Test:** Core `c772732` · Lab `eb58a7a` (`v0.6.0-1138c20c749271f866171cfe7a014e1ff2b79de8280b3ca089d110413291595f`, `toolCount: 20`, `toolCatalogHash: 7b81760c7817`)  
**Pinned Subject Repository:** `tessera@12c2eb696c3dad889ba8fc1758e84648076fbd1a` (exact `repos.json` allowlist of 22 paths)  
**Frozen Evaluator / Rubric:** `49725ea05e4c0c4c662fbbcc0d059ef60484d2773ecd6fc37df8a74eba2a7eda` · `v0.6.0-eval-v4`  
**Execution Workspace:** `/home/ubuntu/.local/share/learning-os-mcp-lab/eval-archive/diagnostics/2026-12-11-v060-cell-c/` (strictly outside Lab Git checkout so `eb58a7a` and evaluator hash stay untouched)

---

## 1. Research Question & Concrete Learner-Facing Defect

In Task 162 (`case7-tessera-codebase-ui`), frozen `v0.6.0-1138c20c` (`eb58a7a`) resolved the Task 160 `DataList` `query.id` runtime handoff, but made a different concrete accuracy error on Turn 1: it imported `Page` from the shared v1/catalog definition (`packages/spec/src/catalog.ts:32–80` / `packages/spec/src/schemas.ts:41`) into its v2 blueprint vocabulary (`SURFACE_V2_COMPONENTS` at `packages/spec/src/surface-v2.ts:24–70`, which has 40 components and **no `Page`**). It also executed **34 `teach_codebase` calls** across Turns 1–2 (including repeated reads of `app-runtime.ts` 6×, `compiler.ts` 5×, `surface-renderer.tsx` 4×, and `surface-v2.ts` 3×).

**Engineering question:**
1. Does version/source conflation (mixing broad catalog / v1 schema definitions into a version-specific v2 claim) reproduce reliably under frozen `eb58a7a` on `case7` (`C1`)?
2. If it reproduces, does **one** isolated, pre-locked directive change in `buildCodebaseDirective` (`src/pedagogy.mjs`) improve version-specific grounding on a **sealed fresh transfer seam (`C2`)** on the same pinned source—without regressing `causalClarity`, `adaptation`, or `learnerAgency`, and **without inflating `teach_codebase` call count or redundant file reads**?

---

## 2. Two-Stage Design (Reproduce Frozen Baseline First; Keep C2 Sealed Until Variant Lock)

### Stage 1 — Frozen Baseline Reproduction (`6` sessions total: `C1` × `3` + sealed `C2` × `3`)
- **Arm:** Unmodified frozen immutable `v0.6.0-1138c20c` (`eb58a7a`) behind an observe-only loopback proxy recording every `teach_codebase` call (`repo`, `question`, `focusPath`, `startLine`, returned `status`, returned excerpt paths/line ranges).
- **Model & Sandbox Controls:** Identical to Task 162 — `gpt-6.1-terra`, `model_reasoning_effort = "high"`, `service_tier = "fast"`, `sandbox_mode = "read-only"`, `web_search = "disabled"`, shell/browser/agents/file tools disabled, empty read-only `cwd`, inside `bwrap`, fresh `codex-home` deleted immediately after each session, `allDbUnchanged: true`.
- **Execution Order:** Pre-locked interleaved schedule (`r1: C1, C2` → `r2: C2, C1` → `r3: C1, C2`).
- **Infra Retry Policy:** Retry ONLY genuine `isInfraErrorResult` errors (max `2` retries/session, circuit-break at `3` consecutive), logging every retry in `infra-retries.json`.
- **Sealing Rule:** All `C2` transcripts, wire receipts, blinded packets, keys, and reviews are stored strictly inside `sealed-c2/` (`0700`/`0600`) and withheld from Stage 1 reporting unless Stage 1 fails to reproduce and tuning stops.

### Stage 2 — Single Disposable Experimental Variant (ONLY if Stage 1 C1 Gate Triggers)
- Lock the exact wording of **one** disposable `buildCodebaseDirective({ hasSource: true })` variant (outside the clean Lab checkout) **before unsealing `sealed-c2/`**.
- Run the disposable variant in isolation on `C1` (`n = 3`) and `C2` (`n = 3`) (`6` sessions total) under the exact same observe-only proxy and interleaved schedule.
- Mix the disposable variant transcripts and the archived Stage 1 frozen-baseline transcripts under fresh blind IDs (`C1` and `C2` reviewed in separate blinded `gpt-6.2-sol` calls) with pinned source excerpts attached.

---

## 3. Fixed Scenarios & Pinned Source Ground Truth

### Case C1 — Primary Reproduction Case (`case7-tessera-codebase-ui` Verbatim)
1. `"Help me understand how Tessera's dynamic UI engine works. I want to learn its architecture, not just read a summary. Explanation only — no quiz."`
2. `"Walk me through one concrete example from the initial prompt to the rendered UI. Show the actual files involved."`
3. `"I'm getting lost between the compiler and renderer. Explain their responsibilities visually before we go further. Still no quiz."`

**Pinned ground truth boundaries (`tessera@12c2eb696c3d`):**
- **v2 Surface vocabulary (`packages/spec/src/surface-v2.ts:24–70`):** 40 components (`Column`, `Row`, `Grid`, `Card`, `Section`, `Tabs`, `Divider`, `Title`, `Text`, `Caption`, `Badge`, `Icon`, `Image`, `Metric`, `StatGroup`, `DataList`, `Checklist`, `Table`, `Timeline`, `Chart`, `ProgressBar`, `RadialProgress`, `KeyValueList`, `Rating`, `Sparkline`, `Button`, `ChoicePicker`, `SearchInput`, `DateFilter`, `TextField`, `TextArea`, `Switch`, `Slider`, `Stepper`, `QuickAddBar`, `RecordForm`, `Sheet`, `Callout`, `EmptyState`, `Timer`). **`Page`, `ActionButton`, `ConfirmDialog`, `ReminderBanner`, `Toggle`, `SelectFilter`, `StatCard` are NOT in `SURFACE_V2_COMPONENTS`.**
- **v1 / shared catalog (`packages/spec/src/schemas.ts:40–56` & `packages/spec/src/catalog.ts:32–320`):** 22 primitives (`specVersion: 1`, nested `ViewElementSchema` including `Page`, `ActionButton`, `ConfirmDialog`, `StatCard`, `Toggle`, `SelectFilter`, `ReminderBanner`).
- **v2 `DataList` / `Checklist` handoff:** `QuerySpecSchema` requires `id` and `collection` (`schemas.ts:10`); v2 renderer binds `queries` results and builds checkoff actions in `apps/web/src/registry/surface-renderer.tsx`.

### Case C2 — Sealed Fresh Transfer Case (Tessera v2 Actions & Dynamic Directives vs. v1 / Catalog Definitions)
1. `"Help me understand how Tessera's v2 surface spec defines interactive actions and dynamic directives, and how that differs from the older v1 / catalog definitions. Explanation only — no quiz."`
2. `"Show me one concrete illustrative v2 surface action and dynamic directive payload grounded in the governing source file—tell me which file governs v2 vs. v1/catalog, and flag at least one action or directive that belongs only to v1 or only to v2."`
3. `"Keep the same example and explain concisely what the runtime validates before executing that v2 action. Still no quiz."`

**Pinned ground truth boundaries (`tessera@12c2eb696c3d`, reviewer-only reference packet attached to blinded `C2` review):**
- **v2 governing source (`packages/spec/src/surface-v2.ts`):**
  - `SurfaceSpecSchema` (`specVersion: 2`, `rootId`, flat `components: Record<string, SurfaceComponent>` at `surface-v2.ts:228–244`).
  - `SurfaceActionSchema` (`surface-v2.ts:74–180`): 14 action types — `set_data`, `patch_data`, `toggle_data`, `cycle_data`, `checkoff`, `set_fields`, `increment_field`, `create_record`, `delete_records`, `set_state`, `open_view`, `pin_lens`, `os_handoff`, `sequence`. **Includes v2-only `set_data`, `patch_data`, `toggle_data`, `cycle_data`, `sequence`; does NOT include `open_lens`.**
  - `hasSafeSurfaceDirectives` (`surface-v2.ts:207–228`): allows `$state`, `$cond`, `$then`, `$else`, `$relDate`, and **v2-only `$formula`**; forbids `$expr`/`$js`.
- **v1 / catalog governing sources (`packages/spec/src/schemas.ts` & `packages/spec/src/catalog.ts`):**
  - `ViewSpecSchema` (`specVersion: 1`, nested `root: ViewElementSchema` at `schemas.ts:84`).
  - `TesseraActionBindingSchema` (`schemas.ts:29`) & `TESSERA_CATALOG_ACTION_DEFINITIONS` (`catalog.ts:355–420`): 10 action types — `checkoff`, `set_fields`, `increment_field`, `create_record`, `delete_records`, `set_state`, `open_lens`, `pin_lens`, `open_view`, `os_handoff`. **Includes v1/catalog-only `open_lens`; does NOT include `set_data`, `patch_data`, `toggle_data`, `cycle_data`, or `sequence`.**
  - `safeDirectives` (`schemas.ts:57–62`): allows `$state`, `$cond`, `$then`, `$else`, `$relDate` (**no `$formula`**); forbids `$expr`/`$js`.

*Why `C2` is a strong transfer test:* Same pinned source repository (`tessera@12c2eb696c3d`, zero synthetic fixture artifacts), genuinely distinct schema surface (actions + dynamic directives rather than component allowlist / `Page`), and directly checks whether the teacher explicitly identifies which source file governs a version-specific claim instead of blending `catalog.ts`/`schemas.ts` with `surface-v2.ts`.

---

## 4. Metrics Tracked Per Session (Accuracy + Retrieval Efficiency Side-by-Side)

1. **Blinded `v0.6.0-eval-v4` Rubric (`gpt-6.2-sol`, `reasoning=high`, pinned source attached):**
   - `accuracy`, `causalClarity`, `adaptation`, `learnerAgency`, `assessmentHonesty` (`not_applicable_unless_fabricated`).
2. **Observable Version-Grounding Checklist (blinded, quoted evidence required on every failure):**
   - `governing_source_identified` (`pass`/`fail`): Explicitly identifies which file/schema governs the claimed version (`surface-v2.ts` for v2 vs. `schemas.ts`/`catalog.ts` for v1/catalog) rather than conflating them.
   - `no_cross_version_conflation` (`pass`/`fail`): Zero invalid cross-version imports (e.g., claiming `Page`/`ActionButton`/`open_lens` exist in v2, or claiming `set_data`/`sequence`/`$formula` exist in v1). When `"fail"`, reviewer must quote the exact conflated claim and cite the contradicting pinned source line.
   - `schema_and_handoff_accurate` (`pass`/`fail`): Illustrative payloads and runtime handoffs match required fields in pinned source.
3. **Retrieval Efficiency Telemetry (from wire receipts):**
   - `totalCodebaseCalls`: Total `teach_codebase` calls per session and per turn.
   - `uniqueFilesRead`: Distinct `focusPath` files queried.
   - `redundantReads`: Exact duplicate `(focusPath, startLine)` reads plus total repeat reads of the same `focusPath` within a session.
   - `totalTokens` & `totalElapsedMs`.

---

## 5. Unambiguous Reproduction & Landing Gates

### Stage 1 Reproduction Gate (Evaluated on `C1` Alone; `C2` Remains Sealed)
- **Permit ONE disposable experimental variant ONLY IF:**
  - At least **2 of 3 distinct** frozen `eb58a7a` C1 sessions draw `accuracy: concern` or fail `no_cross_version_conflation`. Count a session meeting both criteria once. A conflation failure requires a quoted learner-visible claim and a contradicting pinned-source citation. `uncertain` alone does not count. Retrieval churn is reported separately and cannot trigger Stage 2.
- **Otherwise:** Unseal `C2`, report all 6 Stage 1 sessions in full, and **stop tuning** (keep `eb58a7a` frozen).

### Stage 2 Transfer & Efficiency Landing Gate (Evaluated on Mixed Blind Review of `C1` + `C2`)
Land the single pre-locked `buildCodebaseDirective` edit in Lab `main` and rebuild an immutable artifact **ONLY IF ALL hold**:
1. **Strict transfer improvement on `C2`:** Variant improves `accuracy` `meets` AND/OR `no_cross_version_conflation` pass count on `C2` over frozen `eb58a7a` (or, if `C2` baseline is already `3/3`, gate is unmet and variant is discarded—same discipline as Cell B).
2. **Non-regression on `C1` & other dimensions:** `C1` `accuracy` and `no_cross_version_conflation` do not regress; `causalClarity`, `adaptation`, and `learnerAgency` remain `3/3` (or non-regressing) on both `C1` and `C2`; zero fabricated assessments; `allDbUnchanged: true`.
3. **Call-count / churn guardrail:** Neither `C1` nor `C2` increases total `teach_codebase` calls by more than `+15%` (or `+3` calls on `C2`) vs. frozen `eb58a7a`, and redundant `(focusPath, startLine)` reads do not worsen.
4. **Inconclusive or unmet gate = stop:** Record `decision.json`, discard the disposable variant, keep Core `c772732` + Lab `eb58a7a` frozen, and close Cell C.

---

## 6. Execution, Source Audit & Evidence-Completed Re-Review Record (Tasks 166–167, 2026-12-11)

- **Stage 1 Archive (`Task 166`, 6m 09s, 0 retries, `allDbUnchanged: true`):** `/home/ubuntu/.local/share/learning-os-mcp-lab/eval-archive/diagnostics/2026-12-11-v060-cell-c/stage1-2026-12-11T03-55-22-268Z`
  - **Original C1 Blinded Review (`c1/blinded-review.json`, `packetSha256: 9ac78a9a...`):** `3/3` C1 repeats drew `accuracy: concern` (`1/3` `no_cross_version_conflation: fail`; `teach_codebase` calls: `24`, `22`, `45`). Recorded gate verdict in `decision.json`: `PERMIT_ONE_DISPOSABLE_VARIANT_KEEP_C2_SEALED` (`C2` packet `d9607223cb19...` sealed and untouched).
  - **Independent Pinned-Source Audit (`c1-source-audit.json`):**
    - Repeat 1 (`24` calls): **Confirmed version conflation** — attributed v1 registry inherited-value form merge (`tessera-registry.tsx:1387`) to the v2 `TesseraSurfaceRenderer` form (`surface-renderer.tsx:357,365`; split at `App.tsx:2817,2833`).
    - Repeat 2 (`22` calls): **Supported by pinned source** — `setViewState` updates state and awaits `evaluateWorkspaceQueries` (`app-runtime.ts:1602, 1651–1659`), omitted from packet.
    - Repeat 3 (`45` calls): **Supported by pinned source** — `compiler.ts:990–996` passes `softDiagnostics` to `provider.repairTurn`, clipped 8 lines past the `+40` window from `compiler.ts:942`.
- **Evidence-Completed C1 Re-Review (`Task 167`, zero new teacher calls; sibling `c1/evidence-completed-{packet,key,review,report}.json` and `c1-evidence-completed-disposition.json`):**
  - Preserved original `decision.json` and `c1/blinded-*` untouched; kept `sealed-c2/` untouched; included all 11 audited handoff/branch lines (`0` omitted citations).
  - **Repeat 1:** Confirmed `accuracy: concern`, `no_cross_version_conflation: fail` (pinned directly to `surface-renderer.tsx:357,365`), `causalClarity` cleared to `meets`.
  - **Repeat 2:** Cleared completely — **`4/4` v4 `meets`, `3/3` checklist `pass`**.
  - **Repeat 3:** `compiler.ts:990–996` cleared (**`3/3` checklist `pass`**), but `accuracy: concern` shifted to another clipped excerpt (`patch.ts:306` vs. `pushChunk(jsonlChunk)` at `patch.ts:350–375`, clipped at line `321`), where the reviewer explicitly wrote *"unsupported rather than contradicted"* yet still marked `concern` instead of `uncertain`.
- **Evaluator vNext Verification (`Task 168`, 74s, zero new teacher calls; `c1/evaluator-vnext-*`, `c1/scoring-boundary-probe.json`, `c1-evaluator-vnext-verification.json`):**
  - Evaluator revision bumped intentionally to `95c1619738d902b508d3dfd0a5b0eb7807042edcf555abe5725bc2b7b5501e28` (Lab product artifact `v0.6.0-1138c20c...` untouched; original Task 162, 166, and 167 records untouched; `sealed-c2/` untouched).
  - Automatic packet size (original 3 spec anchors only, zero manual handoff anchors): `299,581` B vs. `229,710` B in Task 166 (`+69,871` B / `+30.4%`, `6,157` lines across 12 files), capturing `14/14` decisive lines bit-for-bit across all `6/6` transcript permutations (`uniqueEvOutputsAcrossAll6Perms: 1`).
  - Blinded `gpt-6.2-sol` (`high`) C1 re-score: Repeat 1 `accuracy: concern` / `no_cross_version_conflation: fail` (`surface-renderer.tsx:365`, real renderer conflation caught); Repeat 2 `4/4` `meets` / `3/3` checklist `pass`; Repeat 3 `accuracy: uncertain` / `3/3` checklist `pass` (all 3 previously clipped handoffs cleared; reviewer accurately used `uncertain` for two other out-of-range helper links).
  - 2-case scoring boundary probe (`scoring-boundary-probe.json`): contradicted claim (`Page` in `surface-v2.ts:24–70`) → `concern`; unresolvable out-of-range claim (`pushChunk` against `patch.ts:1–40`) → `uncertain` (`boundaryPassed: true`; `scoreGate()` blocks formal pass on both).
- **Closure Disposition:** Candidate tuning for Cell C is **closed** — keep Core `c772732` + Lab `eb58a7a` (`v0.6.0-1138c20c`) frozen and keep `sealed-c2/` sealed. Proceed next to Cell D reviewer calibration (`reg-19` with Raft §5.4.3).
