# Layer 6 productization and operational qualification

Starting Core: c4b98a7d2d939861e81c1ddf417c98040c514bc3, main, clean.
Starting Lab: 06f4fb832962e24e729c230663b3e9b0998d31e7, main, clean.

The implementation keeps Schema 24, Teaching Contract 1.4.1, fifteen public
tools and one Core runtime. The Oracle report and remediation report supply
the acceptance baseline. Current source supersedes historical plans.

## Ownership and interfaces

- A owns the canonical CLI metadata, setup and operator doctor. Setup defaults
  to inspection. Client and skill writes need explicit destinations and
  confirmation. Doctor uses read-only store inspection and isolated protocol
  probes. Neither command creates a learner profile.
- B owns progress collection, terminal rendering and an optional static report.
  The collector opens existing databases read-only and uses kernel projections.
  It exposes no raw answers or repository excerpts. A registration function
  accepts the existing CLI's resolved data directory and profile selection.
  The lead adds the import and registration to the sole CLI implementation.
- C owns packaging checks, CI, first-use documentation and the cleanup
  inventory. A owns package metadata while C proposes the build-before-test
  script change for the lead to integrate. Personal data stays tracked until
  a verified external backup and explicit operator approval permit removal.
- D owns private operational inventory, disposable migration and rollback
  rehearsal, and the cutover manifest. Existing stores and services remain
  unchanged. Distinct histories stay separate. A running ownership guard is
  never removed. Live service changes require final manifest approval.
- E independently tests the integrated npm artifact after implementation.
  Hosted-client execution remains separate from protocol correctness. Model
  evaluation needs separate authorization. The behavioral diagnostic remains
  a frozen proposal until that authorization exists.

The lead reviews interfaces and diffs, integrates the slices, runs the full
acceptance sequence, commits locally, updates Lab's exact Core pin, builds its
evaluation bundle and writes separate engineering and operational verdicts.
Workers use prepared isolated worktrees. No worker creates another worktree,
starts subagents, pushes, publishes or deploys.

## Acceptance evidence

Record individual exits for typecheck, build, the Core suite with two workers,
package-artifact tests, course verification, entry budget and package privacy.
Preserve all twelve direct/restored crash cases and Oracle regressions. Add
setup, doctor and progress rejection cases, including empty stores, existing
client settings, escaped report content and stale projection caches.

Install the real tarball without development dependencies in unrelated
temporary projects. Check CLI discovery, stdio and authenticated HTTP, tool
schemas, onboarding, capture, assessment replay, progress and recovery.
Exercise Node 22 and 24 where execution is possible. CI declarations alone
do not establish qualification. Run Lab's deterministic evaluator against a
fresh artifact of the final committed Core revision.

For operations, inspect current units, proxy consumers and all stores without
printing secrets or learner responses. Inventory unique durable state before
recommending a destination. Rehearse coordinated snapshots, restore,
reconciliation and rollback only on disposable state. Record any live-store
backup that cannot run safely until writer quiescence. Prepare exact gated
commands rather than silently treating that limitation as a successful backup.

## Execution checkpoint

The owner requests a retry after the interrupted provider run. Core and Lab
still match the baseline commits. The only pre-existing Core change is this
untracked plan. No merge, rebase or cherry-pick is active. The main branch has
no configured upstream. Existing unrelated worktrees remain untouched.

A, B, C and D use isolated Codex 6.2 Sol delegates at medium effort. The T3
delegate service owns checkout preparation. B's three new files pass review
and seven integrated targeted tests. Root CLI wiring waits for A's changes.
E receives the integrated installed artifact for independent qualification.

The owner adds AGENTS.md and justfile edits during execution. Preserve those
edits outside the task commit. Use the supplied just recipes for local checks.
Node 22.24.0 is downloaded into disposable state and passes its published
SHA-256 checksum. Node 24.19.0 remains the host runtime. Model diagnostics
remain frozen and unexecuted pending separate authorization.

A and B now pass 22 integrated targeted tests on Node 24. Node 22 passes the
same 22 tests with one worker. Its two-worker diagnostic hits a five-second
fixture timeout in one progress test, without a failed state assertion.
Keep the timeout unchanged. The final Node 24 release gate keeps two workers.
Setup also reports installed package paths and the external repository config.
Review C's documentation against those final commands before packaging.

C's package and CI changes are integrated. Current guides supersede four
explicitly labelled historical guides. First-use and recovery guides ship in
the tarball. The actual artifact passes privacy inspection over 736 files.
The first tarball SHA-256 is ab7a69cfad38952abc1853398a0d65c62cb0f5030259a9a097fd6917d2549358.
Production-only Node 24 installation, CLI, SQLite, stdio and authenticated HTTP
discovery pass. E independently tests complete journeys from the same tarball.

The first full run passes 762 Core tests across 59 files, including all twelve
crash cases. A package-test input still treats the newly public recovery guide
as private. The corrected input names an internal document and preserves all
privacy assertions. All nine package tests pass. The final seven-command run
records individual exits in the private evidence ledger.

D inventories six listeners and three stores. Its ten synthetic recovery and
rollback checks pass. The staging store contains unique pending work and a
saved answer. The owner must designate its history before cutover. Private
inventory, the executable rehearsal, and the cutover manifest remain outside
Git. Repeat the rehearsal with the final candidate and compatible baseline.

All seven final commands return exit 0. Core passes 762 tests in 59 files.
The owner's AGENTS.md update raises the mandatory entry graph above its limit.
Shortening only the skill's YAML description restores the unchanged 400-word
limit. The MCP instruction body, contract and tool catalog remain unchanged.
The final tarball SHA-256 is 6c150f014be624b4348e0c037c5c817abc075b0e0b9befb1bade12dce00a78f5.
Private logs retain the failed entry check and both package identities.

## Final targeted closure

The owner accepts the Layer 6 architecture and adds bounded qualification
corrections. The independent installed review finds legacy profile-doctor
sidecars and five broken package links. Profile health now owns the safe
private-copy inspection path for both diagnostic interfaces. Internal guides
remain outside the package. Packaged links identify source-only material.

A synthetic probe reproduces active-versus-configured profile disagreement.
Runtime status selects the configured profile while status and diagnostics
select the active profile. A shared routing helper now applies explicit input,
configured default, then active selection. Reads preserve registry selection.

HTTP startup keeps exclusive ownership and recovery. CLI and stdio sessions
defer tracked startup and recover under the same exclusive guard on their
first tracked call. Explanation-only teaching can run while HTTP owns the
store. Read-only operator commands preserve store files while an owner runs.
The runtime remains the sole production dispatcher.

Nineteen targeted checks pass serially without changing timeout limits.
The final full gates and independent two-Node qualification must run against
the new artifact. The original strict filesystem failure remains in private
evidence. Distinguish coordination files from persistent learner-state changes.

The owner separately commits AGENTS.md and justfile as 583de6592051a48cd4508fd8b5c234176e80a9cc.
Preserve that commit. Do not mix its files into the closure commit.

Change necessity: setup, aggregate diagnostics and safe progress presentation
are missing product surfaces. Documentation alone cannot supply their checks.
New operator and progress modules own these surfaces. The existing CLI receives
wiring only. Existing runtime, kernel and snapshot owners remain authoritative.
Architecture review is unnecessary while Schema 24, the contract, fifteen
tools and learning semantics remain unchanged.

Verification posture: targeted regression tests cover data and configuration
safety. The integrated acceptance commands and installed processes establish
release evidence. No strict test-first workflow is claimed.

Next: review worker diffs, integrate the modules, run packaging and installed
checks, commit Core, update Lab's exact pin and qualify the fresh Lab bundle.
Live migration, service retirement and personal-data removal remain gated.
