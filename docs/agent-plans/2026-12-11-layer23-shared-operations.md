# Layers 2–3 — Shared operation ownership, increment 1

Status: isolated development candidate; no live cutover or release qualification. Increment 1 was verified and committed; increment 2 replaces the split tracked-operation executor.

## Baseline and scope

- Core main: Layer 1 acceptance commit e6955cc, schema 24.
- Lab source: integration main 847d0b9, runtime sources identical to the frozen v0.6.0-1138c20c artifact (base eb58a7a). The old aa0d81d checkout is a preservation branch, not the source to upgrade.
- Worktrees: learning-os-layer23-core (feat/layer23-shared-operations) and learning-os-layer23-lab (feat/layer23-core-journal). No changes to either main worktree or existing services.
- The prior seven-day freeze remains a live-runtime guard. This bounded development increment follows the user's subsequent root-to-leaf implementation direction.

## Ownership and invariants

1. Core owns the version-2 journal implementation, structural parser, persisted binding lifecycle, payload hash, and SQLite commit-evidence check. Store backup/restore and runtime startup use the same structural parser. Schema 24 and the journal format version remain unchanged.
2. The Lab candidate imports those operations from its pinned Core runtime; its duplicate intent-store.mjs is removed. Lab still coordinates bound open/reject transactions, phase-safe envelopes, and transport. A later increment must move the operation executor, not create a parallel executor.
3. A revoked token cannot open a challenge; a consumed token can replay only its own retained completed operation. Completing an already-completed rejection does not resurrect its replacement.
4. Existing PID markers remain compatible. The new persistent SQLite guard serializes new-runtime ownership and stale-lock recovery; do not remove a live guard. Ordinary dead-PID recovery is supported, malformed markers fail closed. Old/new writers cannot share one store concurrently. The current code does not claim host power-loss qualification.
5. Parked status is projected by Core from each row's goal bookmark. Existing compact and Lab-compatible catalogs remain unchanged.

## Decision gates not waived

- D1 (updated by the user's explicit direction during increment 2): compatibility is not a design target. Aim for one coherent operation model and one runtime interface. Current catalogs remain only as development and integration test entry points until replacement; neither historical names, counts, nor response shapes are acceptance requirements. Do not build a permanent compatibility preset merely to retain them.
- D2: preserve completed receipts and pending reconciliation format. The existing revision guard rejects bindings issued for another Core revision; the live cutover requires an explicit policy to reconcile/expire or transfer in-flight bindings. A format-compatible file is not proof of cross-revision token replay.
- D3–D7 remain separate product decisions. No migration, repo capture, new onboarding tool, service retirement, or public packaging change here.
- Preserve evidence semantics, FSRS, strict performance modes, pre-submit privacy and existing phase-safe Lab responses. No schema migration.

## Acceptance gates for increment 1

- Core tests and package checks; existing Economics and store-recovery regression.
- Lab full loopback suite with the new Core, including six actual open/reject crash boundaries, stale/replacement handling, and phase-safe responses.
- Verify a frozen version-2 journal can be read by the new owner; distinguish source parity from actual pinned artifact verification.
- Do not merge/deploy if any recovery or safety regression remains.

## Increment 2 — one tracked-operation executor

- Core's `operations/tracked-operations.ts` owns recommendation authorization, binding validation, bound opening, rejection, replacement renewal/cancellation, and journal reconciliation. Its methods accept operation inputs and return domain data, not JSON-RPC messages or tool names. Lab's prior executor and write-transaction wrapper are deleted.
- `operations/episode.ts` is the shared opening primitive for authored and calibrated challenges; both existing entry paths use it. The continuation authority supplies the blocking reason instead of a second continuation selector in Lab.
- Open returns a stable receipt plus freshly derived state and an explicit replay flag. New open journal records contain only stable identity and public prompt, not cached instructional or session projections. A repeated rejection is a historical receipt, not a new replacement authorization. Session policy is read from the live saved session, not a stale opening response.
- New tracked resume withholds rubric criteria before submission, and calibrated-open response excludes the private calibration and entire challenge object. The remaining low-level Core reads and Lab assessment/step adapters are still internal teacher-facing mechanisms; they are not the final phase-safe public interface.
- Recovery guidance uses domain actions, not historical MCP tool names. Existing integration tests are updated for intentional contract changes and retain no-duplicate-write, stale intent, privacy, and recovery assertions.
- User direction: do not introduce legacy aliases or parallel compatibility executors. The next increment should move assessment, answer/step/repair, assistance and feedback projection into the same operation authority, eliminate the transport round trips and the alternate tracked runtime, then choose a single public schema. Assessment retry correctness is still outstanding. Deployment remains a separate decision.
