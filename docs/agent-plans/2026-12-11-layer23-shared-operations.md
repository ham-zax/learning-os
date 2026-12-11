# Layers 2–3 — Shared operation ownership, increment 1

Status: isolated candidate; no live cutover or release qualification.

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

- D1: no catalog change in this increment; retain 5-tool Core and 20-tool Lab interfaces. The later 7-tool default + opt-in compatibility preset remains a proposal.
- D2: preserve completed receipts and pending reconciliation format. The existing revision guard rejects bindings issued for another Core revision; the live cutover requires an explicit policy to reconcile/expire or transfer in-flight bindings. A format-compatible file is not proof of cross-revision token replay.
- D3–D7 remain separate product decisions. No migration, repo capture, new onboarding tool, service retirement, or public packaging change here.
- Preserve evidence semantics, FSRS, strict performance modes, pre-submit privacy and existing phase-safe Lab responses. No schema migration.

## Acceptance gates for increment 1

- Core tests and package checks; existing Economics and store-recovery regression.
- Lab full loopback suite with the new Core, including six actual open/reject crash boundaries, stale/replacement handling, and phase-safe responses.
- Verify a frozen version-2 journal can be read by the new owner; distinguish source parity from actual pinned artifact verification.
- Do not merge/deploy if any recovery or safety regression remains. Next increment: bound operation executor and recovery receipts, then phase-safe shared projections and transport consolidation. Assessment retry behavior is not closed by this increment.
