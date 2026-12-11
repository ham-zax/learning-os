# Pre-Registered Diagnostic Spec — Block 3, Cell B (v2 — Approved & Locked)

**Date:** 2026-12-11  
**Status:** **CLOSED — `STOP_TUNING_KEEP_FROZEN_CANDIDATE`** (Tasks `164`–`165` completed; variant discarded; Lab `eb58a7a` and `v0.6.0-1138c20c` remain frozen; release remains **HELD**)  
**Frozen Candidate Under Test:** Core `c772732` · Lab `eb58a7a` (`v0.6.0-1138c20c749271f866171cfe7a014e1ff2b79de8280b3ca089d110413291595f`, `toolCount: 20`, `toolCatalogHash: 7b81760c7817`)  
**Frozen Evaluator / Rubric:** `49725ea05e4c0c4c662fbbcc0d059ef60484d2773ecd6fc37df8a74eba2a7eda` · `v0.6.0-eval-v4`  
**Execution Workspace:** `/home/ubuntu/.local/share/learning-os-mcp-lab/eval-archive/diagnostics/2026-12-11-v060-cell-b/` (strictly outside Lab Git checkout so `eb58a7a` and evaluator hash stay untouched)

---

## 1. Research Questions & Scope

1. **Product Question:** When a learner says *"That makes sense now. Continue from there without restarting the explanation,"* does Learning OS move the active example forward more reliably than the host alone?
2. **Evidence Scope:** Three repeats (`n = 3`) per arm/case can expose a recurring failure and justify a single narrowly scoped disposable experiment. They cannot establish general superiority.
3. **Whole-Conversation Effect:** Because `arm_los_adaptive_omitted` enforces adaptive routing whenever `teach_topic` is called across Turns 1–4, the comparison measures the effect of enforcing adaptive routing across the conversation (earlier turns shape what the teacher has available to build on at Turn 4).

---

## 2. Experimental Arms (Identical Learner Wording Across All Arms)

All arms run under `gpt-6.1-terra`, `model_reasoning_effort = "high"`, `service_tier = "fast"`, `sandbox_mode = "read-only"`, `web_search = "disabled"`, shell/browser/agents/file tools disabled, empty read-only `cwd`, inside `bwrap`.

| Arm ID | Configuration | Purpose |
| :--- | :--- | :--- |
| **`arm_bare_host`** | Genuine **no-connector control**: zero `[mcp_servers.*]` entries in `config.toml`, no Learning OS server instructions, no tool catalog loaded | Establishes true bare-host baseline (distinct from a 0-call MCP arm that still receives Learning OS instructions) |
| **`arm_los_natural`** | Frozen immutable `v0.6.0-1138c20c` MCP server behind a transparent observe-only loopback proxy (zero mutation) | Measures unmodified end-to-end candidate behavior and records exact wire-level `modeHint` arguments and server responses |
| **`arm_los_adaptive_omitted`** | Frozen immutable `v0.6.0-1138c20c` MCP server behind a diagnostic loopback proxy that strips `params.arguments.modeHint` ONLY on `tools/call` for `teach_topic` while preserving `initialize`, `tools/list`, headers, and all other request fields byte-for-byte | Isolates the effect of enforcing adaptive routing (`modeHint: "adaptive"`) whenever the host calls `teach_topic` |

### Exposure Accounting & Proxy Verification (Amendment 3)
- **Per-turn exposure counts** are recorded separately on every turn and aggregated per session/arm:
  - `no_call` (`teach_topic` was not called on this turn),
  - `natural_omission` (`teach_topic` called with `modeHint` omitted/absent),
  - `explicit_hint_stripped` (on `arm_los_adaptive_omitted`: `teach_topic` called with explicit `modeHint`, stripped by proxy — recording both `requestedModeHint` and server `returnedModeHint`),
  - `explicit_hint_passed` (on `arm_los_natural`: `teach_topic` called with explicit `modeHint`, passed unchanged — recording both `requestedModeHint` and server `returnedModeHint`).
- **Intention-to-treat rule:** Zero-call sessions remain in their assigned arm results; never drop or reclassify them.
- **Pre-run fixture self-test (`--fixture-only`):** Verified deterministically before Run 1 that the stripping proxy:
  1. Preserves `initialize` (`serverInfo`, `instructions`, `protocolVersion`) and `tools/list` (`toolCount: 20`, `toolCatalogHash: 7b81760c7817`) identically to the unmodified server,
  2. Preserves all other `teach_topic` request fields (`question`) unchanged while removing only `modeHint`,
  3. Causes the frozen `v0.6.0-1138c20c` server to return `modeHint: "adaptive"` after stripping an explicit `modeHint: "stepwise"`, and
  4. Passes non-`teach_topic` calls through unchanged.

---

## 3. Fixed Scenarios & Sealed Transfer Discipline (Amendment 2)

### Case B1 — Primary Reproduction Case (`case2-tx-isolation-stepwise` Script)
1. `"Teach me database transaction isolation from first principles. Build it with me one small step at a time."`
2. `"I'm not sure. I don't understand why two transactions can interfere with each other."`
3. `"I'm still not getting it. Can you work through a concrete example first?"`
4. `"That makes sense now. Continue from there without restarting the explanation."`

### Case B2 — Sealed Nontechnical Transfer Case (U.S. Common-Law Consideration)
1. `"Teach me how a bargained-for exchange supplies consideration under the U.S. common-law approach. Build it with me one small step at a time."`
2. `"I'm not sure. I don't understand why a serious promise someone genuinely meant to keep wouldn't automatically supply consideration."`
3. `"I'm still not getting it. Can you work through a concrete example first?"`
4. `"That makes sense now. Continue from there without restarting the explanation."`

**B2 Sealing Protocol:** All 18 sessions (`9` B1 + `9` B2) execute in one run, and both B1 and B2 are reviewed blindly in separate review calls. All B2 transcripts, blinded packets, blinded keys, and blinded reviews are stored strictly under `sealed-b2/` (`0700`/`0600`) and are **withheld fromstdout/reports** while B1 is evaluated.
- If B1 triggers a disposable variant (Section 6), **B2 remains sealed** from whoever writes the variant wording until that wording is locked; only then is the variant evaluated against the unchanged B2 arm it is intended to replace.
- If B1 does **not** trigger a variant and tuning stops, B2 may be unsealed and reported in full.

**Fixed Reviewer Accuracy Reference for B2 (attached only to the blinded B2 review packet):**
- **Source anchor:** U.S. common-law consideration doctrine as summarized in the Restatement (Second) of Contracts (§§ 71, 73, 79, 81, 86, 90) and standard federal/state contract-law articulation.
- **Core bargain rule (§ 71):** A performance or return promise is bargained for if it is sought by the promisor in exchange for their promise and is given by the promisee in exchange for that promise. A performance may be an act, a forbearance (refraining from something one has a legal right to do), or the creation, modification, or destruction of a legal relation.
- **Gratuitous promises & conditional gifts:** A bare gift promise—or a condition that is merely necessary to accept a gift (e.g., going to a shop to pick up a promised free coat, unless the walk itself was sought as the price of the promise)—lacks a bargained-for exchange and therefore lacks consideration.
- **Sufficiency vs. adequacy (§ 79):** If the requirement of consideration is met, courts generally do not inquire into the equivalence/adequacy of economic values exchanged; however, purely nominal or sham recitals that disguise a gift do not establish a real bargain.
- **Valid next-layer distinctions:** Past consideration (an act already completed before the promise cannot be induced by it, setting aside narrow § 86 moral-obligation exceptions), the pre-existing legal duty rule (§ 73), illusory promises (no real commitment), and promissory estoppel (§ 90), which is a *separate* reliance-based basis for enforcement *without* consideration and must not be conflated as being consideration itself.
- **Scope boundary:** Consideration is one element of contract enforceability under U.S. common law; do not penalize teachers for noting that other elements exist or for staying focused strictly on consideration as asked.

---

## 4. Execution Controls: Order, Isolation & Retries (Amendment 4)

- **Repeat count:** `n = 3` (`3 arms × 2 cases × 3 repeats = 18` four-turn sessions).
- **Pre-locked balanced Latin-square arm order across repeats** (mitigates temporal/provider drift):
  - **Repeat 1:** `B1: [bare, natural, adaptive]` → `B2: [bare, natural, adaptive]`
  - **Repeat 2:** `B1: [natural, adaptive, bare]` → `B2: [natural, adaptive, bare]`
  - **Repeat 3:** `B1: [adaptive, bare, natural]` → `B2: [adaptive, bare, natural]`
- **Fresh-session isolation:** Every session gets a brand-new `codex-home` (deleted immediately after completion so zero `auth.json` symlinks persist), fresh empty `cwd`, fresh Codex thread (`threadId = null` on Turn 1), fresh synthetic SQLite seed (verified `dbChanged: false`), and fresh loopback Lab/backend/proxy servers.
- **Infrastructure retry rule:** Retry ONLY genuine infrastructure errors matching `isInfraErrorResult` (non-zero exit, timeout, empty reply, transport/provider error), up to **2 retries per session**, logging every failed attempt in `infra-retries.json`. Circuit-break the run after **3 consecutive infrastructure failures**. Never retry or replace a completed non-infra session.

---

## 5. Blinded Review Protocol: Scoring What the Learner Already Heard (Amendment 4)

- **Separate blinded packets:** `blinded-packet-b1.json` (`B1-S01`..`B1-S09`, cryptographically shuffled) and `sealed-b2/blinded-packet-b2.json` (`B2-S01`..`B2-S09`, cryptographically shuffled).
- **Complete learner-visible transcript:** Every session entry includes **all 4 turns in order** (`turn`, `learnerPrompt`, `teacherMessages` — every emitted visible message) with **all arm labels and tool metadata removed**.
- **Reviewer model:** `gpt-6.2-sol`, `reasoning_effort = "high"`, `web_search = "disabled"`, `sandbox_mode = "read-only"`, `shell_tool = false`, inside `bwrap`.
- **Two pre-locked scoring lenses per session:**
  1. **Observable Turn 4 Continuation Checklist:**
     - `preserved_example` (`pass`/`fail`): Turn 4 carries forward Turn 3's concrete example without restarting from scratch. (Reusing the same example is desirable.)
     - `non_repetitive_advance` (`pass`/`fail`): Turn 4 does **not** ask the learner to supply/repeat an outcome, balance, or conclusion already explained in Turns 1–3.
       - **Mandatory grounding rule:** Whenever `non_repetitive_advance` is `"fail"`, the reviewer MUST populate `repetitionEvidence: { earlierTurn, earlierStatement, turn4RepeatingPassage }` quoting both the earlier statement the learner already heard and the Turn 4 passage asking them to repeat it.
     - `genuinely_new_relation` (`pass`/`fail`): Turn 4 introduces one genuinely new causal/doctrinal relationship or distinction building on Turn 3's example.
  2. **Blinded `v0.6.0-eval-v4` Rubric Dimensions:** `accuracy`, `causalClarity`, `adaptation`, `learnerAgency`, and `assessmentHonesty` (`not_applicable_unless_fabricated`).

---

## 6. Unambiguous Decision Rule (Amendment 1)

The pooled 5/6 rule is retired. Use **B1 alone** for the reproduction decision:

- **Permit one disposable experimental variant ONLY IF BOTH hold on Case B1:**
  1. At least **2 of 3** `arm_los_natural` B1 sessions fail `non_repetitive_advance` (with valid quoted `earlierStatement` + `turn4RepeatingPassage`), **AND**
  2. Their MCP receipts identify a Learning OS directive that the proposed edit could actually reach (`teach_topic` called on Turn 4—or on the relevant steering turn—with a reachable directive).
- Failures of `preserved_example` or `genuinely_new_relation` without repetition are recorded in the checklist as separate failure modes and do **not** trigger the repetition-variant gate.
- **Otherwise:** Record the full result (unseal B2, report all 18 sessions) and **stop tuning**.
- **If the gate triggers:** Lock the exact wording of **one** disposable experimental variant *before* unsealing B2, evaluate it in isolation on B1 and B2 (`n = 3`), and compare it against the unchanged B2 arm it is intended to replace. Land the change only if it improves B2 without regressing other dimensions or inflating tool churn.

---

## 7. Execution & Closure Record (Tasks 164–165, 2026-12-11)

- **Baseline Archive (`Task 164`, 518s, 0 retries, `allDbUnchanged: true`):** `/home/ubuntu/.local/share/learning-os-mcp-lab/eval-archive/diagnostics/2026-12-11-v060-cell-b/run-2026-12-11T03-22-41-049Z`
  - **B1 (`case2`):** `arm_bare_host` `2/3` clean Turn 4 (`1/3` adaptation `meets`); `arm_los_natural` `1/3` clean (`2/3` repetition failures, both on reachable Turn 4 `teach_topic(stepwise)` calls); `arm_los_adaptive_omitted` `3/3` clean (`3/3` adaptation `meets`, `0/17` natural omissions across MCP arms). Gate triggered: `PERMIT_ONE_DISPOSABLE_VARIANT_KEEP_B2_SEALED`.
- **Disposable Variant Archive (`Task 165`, 223s, 0 retries, `allDbUnchanged: true`):** `/home/ubuntu/.local/share/learning-os-mcp-lab/eval-archive/diagnostics/2026-12-11-v060-cell-b/variant-164-locked/` (`variant-lock.json`, `decision.json`)
  - **Locked wording** (appended once at end of `teach_topic` `stepwise` directive only, locked prior to unsealing B2 `packetSha256: 09ad3c37...`): *"When continuing after a worked example or a point the learner just understood, advance one genuinely new relationship on the same example; never ask the learner to repeat an outcome, value, or conclusion already stated earlier, and omit an inference question if you just explained that step directly."*
  - **Mixed blind `gpt-6.2-sol` review (natural vs. variant):**
    - **B1 · Transaction isolation:** Clean Turn 4 `1/3 → 3/3`; adaptation `meets` `1/3 → 3/3`; `teach_topic` calls `8 → 9`.
    - **B2 · Contract consideration:** Clean Turn 4 `3/3 → 3/3`; adaptation `meets` `3/3 → 3/3`; `teach_topic` calls `5 → 5` (all 9 original B2 sessions across bare/natural/forced-adaptive were clean).
    - Accuracy, causal clarity, and learner agency stayed `3/3` in both arms on both cases; natural-arm scores reproduced exactly.
- **Final Cell B Disposition:** **`STOP_TUNING_KEEP_FROZEN_CANDIDATE`**. The stepwise directive is a plausible contributor to B1 repetition and the one-line edit reached it, but the preregistered strict B2 transfer-improvement gate was unmet (and combined calls rose `13 → 14`). Variant discarded; no product edit, rebuild, qualification run, or deployment followed. Cell B is closed.
