# Formal Evaluator vNext Design — `extractPinnedSourceEvidence` & Reviewer Calibration

**Date:** 2026-12-11  
**Status:** **Committed & Frozen** (Lab commit `847d0b971149b1484cbd38c55a427a987a42fa2f`, `evaluation/lib/blinded-review.mjs` and `evaluation/test/evaluation-framework.test.mjs`; frozen `evaluatorRevision`: `95c1619738d902b508d3dfd0a5b0eb7807042edcf555abe5725bc2b7b5501e28`; supersedes `49725ea05e4c0c4c662fbbcc0d059ef60484d2773ecd6fc37df8a74eba2a7eda` for future formal runs while preserving archived Task 162/166/167 records untouched; candidate `labRevision` remains `eb58a7a` per `evaluation/lib/runner.mjs:1062`)  
**Scope:** `evaluation/lib/blinded-review.mjs` and `evaluation/test/evaluation-framework.test.mjs` in `/home/ubuntu/repo-worktrees/learning-os-mcp-lab-integration`  
**Triggering Evidence:** Task 166 (`stage1-2026-12-11T03-55-22-268Z/c1-source-audit.json`) and Task 167 (`c1/evidence-completed-review.json`)

---

## 1. Verified Root-Cause Audit (Why Valid Codebase Claims Triggered False `accuracy: concern`)

Across Task 166 (original C1 review) and Task 167 (evidence-completed C1 re-review), **three** distinct, verified Tessera implementation handoffs were clipped out of `pinnedSourceEvidence` by `extractPinnedSourceEvidence()` (`evaluation/lib/blinded-review.mjs:68–205`), and the blinded reviewer (`gpt-6.2-sol`) rated all three missing-excerpt claims as `accuracy: concern` rather than `uncertain`:

| Case / File | Verified Pinned Lines (`tessera@12c2eb696c3d`) | What Actually Happened in `blinded-review.mjs` |
| :--- | :--- | :--- |
| **Task 166 Repeat 3 (`compiler.ts`)** | `compiler.ts:990–996` (`provider.repairTurn({ ..., diagnostics: softDiagnostics })`) | Teacher cited `compiler.ts:942`. `addCited` (`blinded-review.mjs:158`) only adds a **`+40`-line** forward window (`[cLo - 12, cHi + 40]`), stopping at **`compiler.ts:982`** — 8 lines before `provider.repairTurn`. |
| **Task 166 Repeat 2 (`app-runtime.ts`)** | `app-runtime.ts:1602` (`async setViewState(...)`) and `:1651–1659` (`updateState` + `await evaluateWorkspaceQueries(...)`) | Three compounding gaps: (1) `backtickSymbols` (`:96`) uses `` /`([A-Za-z_][A-Za-z0-9_]{3,48})`/g ``, dropping dotted/call backticks like `` `appRuntime.setViewState` `` or `` `setViewState(key, value)` ``; (2) `defRe` (`:174`) only matches `(?:function\|class\|const\|let\|type\|interface\|export)\s+<sym>\b`, missing class/object method syntax (`async setViewState(`); (3) even if line `1602` matched, `symRanges` (`:177`) only extends **`+25` lines** (`1602 + 25 = 1627`), stopping 26 lines before `evaluateWorkspaceQueries` at `1653`. |
| **Task 167 Repeat 3 (`patch.ts`)** | `patch.ts:301` (`export function createDraftPatchAssembler`) and `:350–375` (`function pushChunk(jsonlChunk)`) | `patch.ts` excerpt stopped at line **`321`** (inside `pushPatch`, 29 lines before `pushChunk` at `350`). The reviewer explicitly wrote *"does not show incremental ingestion of JSON lines, so that assertion is unsupported rather than contradicted"*, yet still output **`accuracy: concern`** instead of `uncertain`. |
| **Additional structural blind spots** | `blinded-review.mjs:96, 173, 182, 365` | (a) `backtickSymbols.slice(0, 40)` is pooled across both arms in `buildBlindedPacket` (`:278`) and can starve later-turn symbols; (b) `headerRanges` (`1..60`) outranks `symRanges` at `:182`; (c) `symHits >= 6` caps symbol matches per file too aggressively on 2,000–3,800-line files (`app-runtime.ts`, `surface-renderer.tsx`); (d) `runBlindedReview` (`:365–373`) has no explicit fairness rule enforcing `uncertain` over `concern` when a plausible handoff falls outside included excerpt line ranges. |

---

## 2. Minimal, Production-Safe vNext Design (`evaluation/lib/blinded-review.mjs`)

### A. `extractPinnedSourceEvidence()` Changes (Bounded & Deterministic)

1. **Extract bare, dotted, and call-signature symbols from transcripts (replace lines 95–97):**
   - Scan backticked code spans (`` /`([^`\n]{3,96})`/g ``) and extract identifier tokens (including the trailing property/method name after `.`, e.g., `appRuntime.setViewState(key)` → `appRuntime`, `setViewState`, and bare calls like `runAiTurnWithOutcome(...)` → `runAiTurnWithOutcome`), filtering common JS/TS keywords and short tokens (`length >= 4`).
   - Raise the unique symbol cap from `40` to `80` so paired two-arm transcripts do not starve Turn 2/3 handoff symbols.
2. **Match TypeScript/JavaScript object and class methods in `defRe` (replace line 174):**
   - Match both keyword declarations and indented/exported method definitions:
     ```js
     const symEsc = escapeRe(sym);
     const defRe = new RegExp(
       `(?:\\b(?:function|class|const|let|type|interface|export)\\s+${symEsc}\\b|^\\s*(?:(?:public|private|protected|readonly|static|async)\\s+)*${symEsc}\\s*(?:<[^>{}()]+>)?\\s*\\()`,
     );
     ```
   - Guard against false-positive call sites by excluding control-flow keywords (`if`, `for`, `while`, `switch`, `catch`, `return`, `await`, `typeof`) and requiring either a declaration keyword or a method-signature line ending with `{` / `):` / `(` (multiline parameter list, as in `app-runtime.ts:1602`).
3. **Expand forward windows and adjust budget/priority cleanly:**
   - **Default `maxLinesPerFile`:** `760` → `960` (keeps total Tessera packet size well within reviewer context while preventing eviction on large multi-citation files like `app-runtime.ts` and `surface-renderer.tsx`).
   - **`citedWindows` (`:158`):** `[-12, +40]` → `[-15, +75]` (covers full branch/repair blocks like `compiler.ts:942 → 990–1005` without requiring the teacher to cite every line inside a conditional).
   - **`symRanges` (`:177`):** `[-10, +25]` → `[-10, +70]`, and raise per-file `symHits` cap from `6` to `10` (covers full method/factory bodies like `app-runtime.ts:1602 → 1653` and `patch.ts:301 → 350–375`).
   - **Priority tiering (`:182`):** Change inclusion order from `[citedRanges, citedWindows, headerRanges, symRanges]` to:
     ```js
     [...citedRanges, ...citedWindows, ...symRanges, ...headerRanges]
     ```
     Explicitly cited lines and their windows remain highest priority; symbol definitions referenced in the transcript outrank generic file headers (`1..60`) when a large file approaches `maxLinesPerFile`.

### B. `runBlindedReview()` Prompt Calibration (`blinded-review.mjs:365–373`)

Add one explicit evidence-boundary bullet under `"Important fairness & applicability rules:"` (aligning `runBlindedReview` with `teaching-quality.v4.json`'s `codebaseEvidenceRule`):

> `- Codebase excerpt boundary rule: When evaluating accuracy against pinnedSourceEvidence, reserve 'concern' for claims contradicted by the included source lines, fabricated file/symbol names, or cross-version conflations proven by the attached schema/renderer files. If a teacher describes a plausible handoff or helper whose implementation lines fall outside the included excerpt ranges (neither confirmed nor contradicted by the attached lines), mark accuracy as 'uncertain' rather than 'concern' and name the missing file/symbol.`

*(Note: Under `teaching-quality.v4.json`, an applicable `uncertain` still fails the release gate—so this never weakens gating—while stopping clipped packets from being mislabeled as confirmed teaching contradictions.)*

---

## 3. Deterministic Unit Test Plan (`evaluation/test/evaluation-framework.test.mjs`)

Add 5 targeted regression tests pinned against `tessera@12c2eb696c3d`:

1. **Forward branch window (`compiler.ts:942` → `:990–996`):** Transcript cites `packages/agent-runtime/src/compiler.ts:942` only; assert `excerpt` includes `^990:` (`provider.repairTurn`) and `^996:` (`diagnostics: softDiagnostics`), with `omittedCitations: []`.
2. **Async/object method + dotted backtick extraction (`app-runtime.ts:1602–1659`):** Transcript mentions `app-runtime.ts` and `` `appRuntime.setViewState(key, value)` `` without citing line numbers in `app-runtime.ts`; assert `excerpt` includes `^1602:` (`async setViewState`) AND `^1653:` (`evaluateWorkspaceQueries`), with `omittedCitations: []`.
3. **Factory + nested helper body (`patch.ts:301` → `:350–375`):** Transcript mentions `patch.ts` and `` `createDraftPatchAssembler` `` (without citing line 350); assert `excerpt` includes `^301:` and `^350:` (`function pushChunk`).
4. **Budget & priority tiering under tight `maxLinesPerFile`:** Pass `maxLinesPerFile: 25` with an explicit citation plus a symbol hit and verify `citedRanges` still outranks `symRanges` and `headerRanges`, with zero `omittedCitations` on the explicit range.
5. **Control-flow / call-site non-match guard:** Ensure method-matching regex does not spuriously match `if (...)` / `return (...)` or plain call expressions while still matching multiline method headers (`async setViewState(\n  key: string,`).

---

## 4. Evaluator Revision Impact & Clean Sequencing

- **Exact `computeEvaluatorRevision()` behavior:** `computeEvaluatorRevision()` (`evaluation/lib/blinded-review.mjs:20–37`) hashes `cli.mjs`, `lib/*.mjs`, `rubrics/*.json`, and public `scenarios/*.json`. Editing `evaluation/lib/blinded-review.mjs` will **intentionally** change `evaluatorRevision` from `49725ea0...` to a new SHA-256.
- **Impact on historical runs:**
  - `scoreGate()` (`:512`) enforces `manifest.evaluatorRevision === computeEvaluatorRevision()`, and `qualifyRelease()` (`:1043`) enforces identical `evaluatorRevision` across `v06_development` and `held_out_unseen`.
  - Therefore, **archived Task 162 (`49725ea0...`) remains cleanly attributable to `49725ea0...`** (preserved as a failed historical development gate under its own revision), and **no Lab release hash (`v0.6.0-1138c20c...`) changes** because `evaluation/` is excluded by `deploy/build-lab-release.sh`.
- **Recommended sequencing:**
  1. Keep `evaluation/lib/blinded-review.mjs` untouched until Cell C's formal closure disposition is recorded (so all Cell C artifacts remain under `49725ea0...`).
  2. Land this vNext evaluator fix + unit tests in Lab `main` **before** running the next formal Block 5 `v06_development` + `held_out_unseen` qualification pair, record the new `evaluatorRevision` explicitly in the plan and custodian handoff brief, and run both splits under that same vNext evaluator revision.

---

## 5. Verification Record (2026-12-11 — Task 168)

- **New `evaluatorRevision`:** `95c1619738d902b508d3dfd0a5b0eb7807042edcf555abe5725bc2b7b5501e28` (Lab `src/` and immutable `v0.6.0-1138c20c...` untouched).
- **Deterministic tests:** `23/23` green in `evaluation/test/evaluation-framework.test.mjs` (against pinned Core `c772732`), including permutation invariance across X/Y arm order, forward branch / TS async method / nested handler / switch-case local JSX follow assertions, prompt calibration check, and `scoreGate()` rejecting both `concern` and `uncertain`.
- **Automatic C1 packet coverage & cost:** `299,581` B vs. `229,710` B baseline (`+69,871` B / `+30.4%`, `6,157` lines across 12 files, every file `<= 960` lines), `14/14` decisive lines captured automatically across all `6/6` C1 permutations (`uniqueEvOutputsAcrossAll6Perms: 1`, `0` omitted citations).
- **Live blinded C1 + boundary verification (`Task 168`, `c1-evaluator-vnext-verification.json`):** Repeat 1 `accuracy: concern` (caught real `SurfaceRecordForm` conflation at `surface-renderer.tsx:365`); Repeat 2 `4/4` `meets` / `3/3` checklist `pass`; Repeat 3 `accuracy: uncertain` / `3/3` checklist `pass` (cleared `compiler.ts:990–996` and `patch.ts:350–375`, and properly flagged two other out-of-range helper links as `uncertain`). Synthetic boundary probe (`scoring-boundary-probe.json`): contradicted claim → `concern`, out-of-range claim → `uncertain` (`boundaryPassed: true`).
