# Independent Custodian Holdout Handoff Brief — Learning OS v0.6.0

**Date:** 2026-12-11  
**Status:** Ready for parallel provisioning (opening/running the sealed holdout remains **gated on a passing development gate**)  
**Release Status:** **Live for personal use on `v0.6.0-1138c20c`** — formal qualification was not completed (custodian holdout brief preserved for any future formal qualification run).

---

## 1. Frozen Product & Evaluator Identities to Pin

The independent evaluation custodian should bind the unseen holdout pool and attestation JSON to the exact frozen candidate identities below. Block 4 tuning is closed (`STOP_TUNING_KEEP_FROZEN_CANDIDATE`), so no candidate rebuild is planned.

| Field | Exact Value |
| :--- | :--- |
| **`coreRevision`** | `c7727329dfdbfa8ccd0c3d273aefeb440248f34c` |
| **Core Immutable Artifact** | `/home/ubuntu/.local/share/learning-os-mcp-lab/releases/c7727329dfdbfa8ccd0c3d273aefeb440248f34c-3415c7dc259fa83eb10f5c390139dd538ba68ca22d430443ea58417a5c6f0dca-node24` (`schema 24`) |
| **Canonical Teaching Contract** | Version `1.3.0` · SHA-256 `899fdf2d5a0445e2643c2749182e83725d9ecc2b3fc9af7e59781e2e5de9b35a` |
| **`labRevision` (from candidate `MANIFEST.json` `baseGitRevision`)** | `eb58a7ac31e8b3d25af787b98becf85f93e5c7d0` *(verified at `evaluation/lib/runner.mjs:1062`: the qualification runner binds `labRevision` to `candLabManifest.baseGitRevision`, NOT Lab repo `HEAD`, so evaluator-only commits such as `847d0b9` do NOT change `labRevision`)* |
| **Lab Immutable Artifact (`v0.6.0`)** | `/home/ubuntu/.local/share/learning-os-mcp-lab/lab-releases/v0.6.0-1138c20c749271f866171cfe7a014e1ff2b79de8280b3ca089d110413291595f` (`toolCount: 20`, `toolCatalogHash: 7b81760c7817`) |
| **Baseline Production Pair (`v0.5.0`)** | Core `afaa172cb5c10ba1f3160ffb2158009629788d84` · Lab `v0.5.0-bdbc67a4066dfad5f436bf3b825915a93c8c1bf8073e5bbe8b4e179980194ce9` (`toolCatalogHash: 144a2fbf4ed1`) |
| **Evaluator Revision (historical Task 162)** | `49725ea05e4c0c4c662fbbcc0d059ef60484d2773ecd6fc37df8a74eba2a7eda` |
| **Evaluator Revision (frozen vNext for Block 5)** | `95c1619738d902b508d3dfd0a5b0eb7807042edcf555abe5725bc2b7b5501e28` *(committed in Lab `847d0b971149b1484cbd38c55a427a987a42fa2f`; identified separately from `labRevision`)* |
| **Rubric** | `v0.6.0-eval-v4` (`evaluation/rubrics/teaching-quality.v4.json`, SHA-256 `290de6d8036319ba1095945759edd3cc711adb7c610f6cc3e95bb166dc1d300d`) |
| **Sanitized Task 162 Archive** | `/home/ubuntu/.local/share/learning-os-mcp-lab/eval-archive/runs/2026-12-09-v060-1138c20c-v06_development-r1` (`258` files, `0` symlinks, `0` `codex-home`, `0` `auth.json`, `0` `*.db*`, mode `0700`) |

---

## 2. Exact Attestation Contract (`requireCustodianAuthorization`)

Verified from `/home/ubuntu/repo-worktrees/learning-os-mcp-lab-integration/evaluation/lib/blinded-review.mjs:39–55`:

1. **Environment variables required at execution time** (keep outside Git, mode `0700`/`0600`, under e.g. `/home/ubuntu/.local/share/learning-os-mcp-lab/eval-archive/holdouts/`):
   - `LOS_EVAL_UNSEEN_PATH` — absolute path to the sealed 7-case unseen scenario JSON file.
   - `LOS_EVAL_CUSTODIAN_ATTESTATION` — absolute path to the custodian attestation JSON file.
2. **Required JSON fields in `LOS_EVAL_CUSTODIAN_ATTESTATION`:**
   ```json
   {
     "custodian": "<independent custodian identifier>",
     "validatedAt": "<ISO-8601 timestamp>",
     "caseCount": 7,
     "holdoutPath": "<exact resolved path matching LOS_EVAL_UNSEEN_PATH>",
     "holdoutSha256": "<sha256 hex digest of the file at holdoutPath>",
     "coreRevision": "c7727329dfdbfa8ccd0c3d273aefeb440248f34c",
     "labRevision": "eb58a7ac31e8b3d25af787b98becf85f93e5c7d0",
     "machinePreflightPassed": true,
     "allAssessedTurnsSemanticallyCompatible": true,
     "positiveAndNegativeGuardsChecked": true,
     "genuinelyUnseen": true,
     "noDevelopmentExposure": true
   }
   ```
3. **Pool & Compatibility Requirements:**
   - Exactly **`7` genuinely unseen cases** (`caseCount === 7`), completely disjoint from `development.json`, `held-out-exposed.json`, `regressions.json` (`reg-17`–`reg-21`), and diagnostic cases (`B1`/`B2`/`C1`/`C2`).
   - Every tracked scenario must include a valid compatibility contract (compatible fixtures, guarded turn branches, and positive/negative guards) verified by machine preflight so `held_out_unseen` does not fail preflight.
   - Cross-domain scenarios should attach bounded `referenceSourceEvidence` packets (reviewer-only) where factual/textual verification is required under `v0.6.0-eval-v4`.

---

## 3. Sealing & Execution Boundary

- **Do NOT inspect or list** unseen prompts or keys from development sessions.
- **Do NOT execute** `held_out_unseen` or `qualify-release` until a frozen `v06_development` run passes the development gate first.
- **Evidence handoff rule:** Exchange any development-gate evidence strictly via `/home/ubuntu/.local/share/learning-os-mcp-lab/eval-archive/runs/` (sanitized archives excluding `codex-home/` and `auth.json` symlinks).
