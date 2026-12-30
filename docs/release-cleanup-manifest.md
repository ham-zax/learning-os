# Release cleanup manifest

This inventory records tracked paths at Core revision `c4b98a7d2d939861e81c1ddf417c98040c514bc3`. It records file names and counts only. The cleanup decisions below require owner approval.

## Private learner store

Done on 2026-12-30 with owner approval: the three paths below are untracked and `/data/` is ignored. The files stay on disk, and earlier copies stay in Git history.

| Tracked path | Planned action after an approved and checked backup |
| --- | --- |
| `data/profiles/backend-systems/tutor.db` | Preserve the original and the verified external snapshot. Remove the path from Git tracking in a separate approved change. |
| `data/profiles/frontend/tutor.db` | Preserve the original and the verified external snapshot. Remove the path from Git tracking in a separate approved change. |
| `data/profiles/registry.json` | Preserve it with both databases. Remove the path from Git tracking in the same separately approved change. |

These are the three tracked paths under `data/`. Count tracked paths with `git ls-files -- data`. A path count says nothing about untracked stores, outstanding operations, or a live deployment.

## Documentation and historical evidence

| Tracked paths at the baseline | Decision |
| --- | --- |
| `README.md`, `docs/operations.md` (2) | Update the current instructions to use the installed candidate and an external learner store. Keep the documents tracked. |
| `docs/getting-started.md`, `docs/customization.md`, `docs/agent-web-session-instructions.md`, `docs/README.md` (4) | Preserve the historical checkout and agent instructions. Use `docs/first-use.md` for current candidate instructions. Keep these paths outside the package. |
| `docs/examples/backend-systems-personalized-lesson.md` (1) | Preserve as an internal personalized example. Keep it outside the package. Review it with the owner before any change to repository visibility. |
| `docs/agent-plans/` (23), including `docs/agent-plans/v1-wayfinder-map.md` | Preserve every tracked plan and historical qualification record. The wayfinder is superseded for candidate setup. Keep the directory outside the package. |
| `docs/archive/` (3), `docs/research/` (12) | Preserve the archive and research records. Keep both directories outside the package. |
| `docs/teacher-evaluation.md`, `docs/learning-outcome-pilot.md`, `docs/scaffold-fading-pilot.md`, `docs/revision-friction-checklist.md` (4) | Preserve the evaluation and pilot documentation. Keep these paths outside the package. |

Use `git ls-files -- docs/agent-plans docs/archive docs/research` for the exact paths in those groups. Keep private historical qualification evidence in its current access-controlled locations. The document inventory does not include or attest to sealed evidence.

## Prerequisites for removing learner files from Git tracking

1. Obtain owner approval for downtime. Identify the authoritative external store and stop all writers to the checkout store.
2. Take a coordinated `learning-os --data-dir <checkout-data-dir> store backup <new-private-snapshot>`. Preserve any custom journal or extra files separately.
3. Keep a copy of the snapshot in an independent, access-controlled location outside all Git checkouts.
4. Restore the snapshot into a new external directory. Check it with `store info --json`, `doctor --json`, and `profile doctor` for each restored profile. Account for the registry, both databases, and any pending journal operations before cutover.
5. Obtain explicit owner approval for the exact three paths before removing them from Git tracking. Keep the original files and the verified snapshot for recovery. [Local operation and recovery](operations.md)

Removing paths from current tracking leaves earlier copies in Git history. Decisions about prior exposure, history rewriting, and repository visibility require separate owner approval. Preserve branches and worktrees. Keep personal files, reports, and qualification evidence private.
