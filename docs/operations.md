# Local operation and recovery

Use the [candidate first-use guide](first-use.md) for installation and client setup. The checkout install and Git checkpoint instructions in `docs/getting-started.md` are historical.

Learning OS is a trusted, single-host, agent-operated SQLite kernel. Anyone who can invoke its CLI, import its modules, or access the repository can read or change learner state. Profile selection is routing, not authentication or an authorization boundary. Keep the checkout private and control OS/repository access. Core supplies stdio and authenticated HTTP MCP through one canonical runtime. Hosted HTTP requires a strong bearer token or secret path and checks Origin. That credential grants access to the trusted operator realm. Profiles are not separate authorization realms.

## Verify and package

From the repository root, run `npm ci`, `npm run typecheck`, `npm run build`, `npm test -- --maxWorkers=2`, and `npm run check:package`. The package privacy gate checks the npm file list and rejects untracked package sources. Keep private curriculum, raw learner documents, and local configuration outside public curriculum directories.

CI checks Node 22 and 24. It validates the actual pack file list and installs the candidate outside the checkout with production dependencies. It checks the CLI, SQLite, packaged teaching resources, and both MCP transports. Publishing requires a separate operator action.

SQLite is pinned to the tested native-addon version. This repository explicitly approves its install script in `package.json`. A separate npm 12 consumer project must also approve `better-sqlite3@12.10.0` in its own `allowScripts` configuration; otherwise native bindings remain unavailable. CI tests the consumer installation with that exact approval.

## Runtime configuration and authoritative learner-store ownership

All runtime entry points (`learning-os` CLI, `kernel-cli`, stdio MCP, Streamable HTTP MCP, and `createTeacherWorkspace()`) resolve learner state through one shared configuration authority (`src/runtime-config.ts`) with deterministic precedence:

1. Explicit flag or programmatic option (`--data-dir <path>` / `{ dataDir }`)
2. Environment variable `LEARNING_OS_DATA_DIR` (and `LEARNING_OS_KNOWLEDGE_ROOT` for curriculum packs)
3. The same external OS user-data directory for every entry point (`$XDG_DATA_HOME/learning-os` or `~/.local/share/learning-os` on Linux)

Explicit relative paths resolve from the caller's working directory. Changing the working directory does not change the default learner store. Blank environment values use the external default. Blank explicit options fail. CLI curriculum reads can use the installed packs if local `./knowledge` is absent. Manual ingestion defaults to a local `./knowledge` output directory.

Keep the authoritative learner store in one directory outside Git. Run `learning-os store info --json` to see the active directory, its resolution source, the registered profiles, and journal state.

Existing stores do not move automatically. Keep `LEARNING_OS_DATA_DIR` explicit until a backed-up migration finishes. Never remove the old store merely because a different default now resolves.

Runtime identity resolves from an explicit runtime option, `LEARNING_OS_CORE_REVISION`, the artifact's `MANIFEST.json`, or a deterministic digest of executable modules and contract identity. Identical installations share a digest. Changed executable content changes it. Package version alone does not identify a runtime. Reconcile pending intents before changing revision or contract.

A malformed live repository configuration returns a structured error. Source access fails closed until the operator repairs the file. The same stdio process can answer subsequent requests and reload the repaired configuration. Telemetry callbacks are best effort. Throws and rejected promises cannot change the operation outcome.

### Two authenticated client routes

For clients using different authentication methods, run a single `learning-os-mcp-http` process. Configure the primary listener with `LEARNING_OS_MCP_PORT` and `LEARNING_OS_MCP_BEARER_TOKEN`. Set both `LEARNING_OS_MCP_SECONDARY_PORT` and `LEARNING_OS_MCP_SECONDARY_PATH_SECRET` to enable a separate secret-path listener on the same host. Leave the primary `LEARNING_OS_MCP_PATH_SECRET` unset. Both listeners share the same runtime, learner directory, repository permissions and exact Origin allowlist.

Keep both ports on loopback behind HTTPS. Route the primary endpoint to the bearer port and the private `/<secret>/mcp` path to the secondary port. The complete private URL is a credential. Redact request paths, authorization headers and referrers from logs. Never place credentials in a checkout or in a client description. Check that unauthenticated requests to the primary endpoint fail and that each listener rejects the other route before connecting clients.

## Confirmed learning targets and task evidence

A repository capture stores a bounded learner problem, immutable source provenance, and its watched-fix condition. It stores no source-file excerpt and creates no assessment evidence. Reconfirming the same target is safe. A different target under the same title conflicts explicitly. Choose a distinct title rather than silently replacing the target. Both proposal and confirmation enforce the configured source byte budget.

Attempts for a captured watched fix record its known solution exposure atomically until an exposed assessment commits, even when the teacher omits `study_assist`. Rejection, abandonment and pending attempts do not consume the condition. Later unaided attempts remain eligible. The automatic event records prior observation. It does not provide coaching in an interview or mock.

Authored task identity is separate from operation identity. Supply `taskIdentity.familyId` as a stable substantive family. Rewordings and repeated tasks retain their family. Missing identity remains unproven for distinct-task promotion while normal retrieval still updates scheduling. Transfer also requires `taskIdentity.transferBasis`, a teacher judgment about changed conditions. Exact surface reuse cannot qualify as changed-surface evidence. Text comparison does not establish semantic novelty. New independent successes require distinct declared families and distinct surfaces.

Schema 24 remains unchanged. Immutable teaching artifacts retain capture and task metadata. Current projection reads reconstruct older cached projections with the current evidence rules without rewriting historical events. Corrections and invalidations continue through the existing evidence revision operation.

New profile onboarding initializes its complete goal before registry publication. A private `.provisioning.json` marker permits the same confirmed operation to resume its own unpublished directory after interruption. It never authorizes adopting an unrelated profile. Retry the original confirmation to finish provisioning. Whole-store backup refuses an unfinished published initialization. Completed confirmation replay does not repeat profile-selection changes.

## Health, coordinated store backups, and non-destructive migration

Run `learning-os doctor --json` to check the installation and store. Run `learning-os profile doctor [profile-id]` to check a profile's integrity, foreign keys, schema, and runtime. A nonzero exit means the profile needs investigation. Preserve the originals and diagnose a copy if integrity fails.

Create a consistent snapshot, including committed WAL state:

```bash
learning-os profile backup /private/backups/frontend-2026-10-01 frontend
```

The destination must be new. A completed snapshot contains `manifest.json` and `tutor.db`; protect both as learner data. Copy completed snapshots to an access-controlled location outside the working machine. Local backup files have restrictive permissions, but snapshots are not encrypted by Learning OS. Choose backup frequency and retention according to the acceptable amount of lost study work. A checkpoint for Git is not an independent backup.

Restore to a new, unselected profile and inspect it before selecting it:

```bash
learning-os profile restore /private/backups/frontend-2026-10-01 --id frontend-recovered --name "Recovered Frontend"
learning-os profile doctor frontend-recovered
learning-os profile use frontend-recovered
```

Restore rejects checksum, integrity, foreign-key, and current-schema mismatches. It never merges histories or replaces an existing profile. Periodically test restoration of a snapshot on another checkout before relying on it. A crash before registration can leave an unregistered profile directory; preserve it and inspect its database rather than deleting or automatically adopting it.

### Coordinated store snapshots (registry + SQLite + operation journal)

When backing up or migrating an entire deployment store (including Core's `intent-bindings.json` operation journal), use coordinated store snapshots rather than copying individual files:

```bash
learning-os --data-dir /path/to/store store info
learning-os --data-dir /path/to/store store backup /private/backups/store-2026-12-11
learning-os store restore /private/backups/store-2026-12-11 /home/user/.local/share/learning-os
```

**Before a whole-store backup, stop all writers to that store.** Stop its backend and any CLI or other process that can change learner data. The registry lock covers registry changes. SQLite writers and the Core journal have separate coordination. Backup refuses a present journal lock. Resolve stale ownership offline and preserve live locks.

Backup captures `profiles/registry.json`, each registered database through SQLite's backup API, and the optional version 2 Core journal at `intent-bindings.json`. SQLite backup includes committed WAL state. Backup rejects missing databases and unregistered profile directories. It checks the current schema, integrity, foreign keys, and journal references needed for replay. It also checks registry and journal bytes and SQLite data versions for changes during capture. These checks depend on operator-enforced writer quiescence.

Restore checks the manifest, file checksums and managed state before publishing to a fresh or empty target. Keep the target quiescent until restoration completes. The matching pinned Core runtime reconciles pending operations against the restored databases. Check reconciliation before serving clients. Snapshots cover the managed store layout. Preserve any extra files or custom journal paths separately.

For a historical checkout store, obtain owner approval for downtime. Check an external backup and a test restore before any change to Git tracking. Obtain separate approval for untracking. Keep the original store for rollback. Change the deployment's `LEARNING_OS_DATA_DIR` only after the cutover checks pass. The source checkout contains the private-review inventory in `docs/release-cleanup-manifest.md`.

The registry coordination database `registry.json.lock.db` is persistent and ignored by Git. The shared version-2 intent journal uses a separate persistent `intent-bindings.json.guard.db` SQLite ownership lock plus the legacy `intent-bindings.json.lock` marker. Never remove the guard while a process may hold it. A dead PID with a well-formed marker can be recovered automatically; an unreadable marker requires offline operator investigation. Neither coordination database belongs in a snapshot. Old and new backend versions must never write the same store concurrently. Never delete it while any Learning OS process is running: SQLite uses it to serialize writers. A busy error is retryable after the current writer finishes; terminating a crashed/suspended writer releases its operating-system lock. Use one canonical writer and local storage, not independent copies of the same profile on multiple machines or unsupported network filesystems.

The HTTP server acquires tracked-store ownership and reconciles its journal at startup. CLI and stdio sessions defer this work until a tracked call. Explanation tools use the same runtime without acquiring tracked ownership. Once tracked work starts, that session retains ownership until close. Conflicting tracked calls return `INTENT_STORE_LOCKED`, and closed or non-owning runtime handles refuse profile selection through `runtime.profiles`. Direct administrative CLI commands (`profile use`, `profile create`) remain separate operator actions serialized by `registry.json.lock.db`, while multi-profile tracked writes always require an explicit `profile`. Use the connected HTTP server for tracked work while it runs.

Use the following commands from another terminal for operator inspection while the server runs. They preserve learner-store files and active selection. `profile doctor <id>` uses the same safe diagnostic reader. SQLite coordination files belong to runtime ownership, not learner evidence.

```bash
learning-os --data-dir /path/to/store doctor --json
learning-os --data-dir /path/to/store status --json
learning-os --data-dir /path/to/store report --out /private/reports/progress.html
learning-os --data-dir /path/to/store store info --json
```

If the database changes during inspection, retry when writes are idle. These commands do not stop the server or remove its guard.

## Deployment ownership and service retirement criteria

Only one backend writer should own a given personal learner store at a time. Multiple client frontends (for example separate Gemini and ChatGPT authentication ingresses) may share that single backend, while redundant deployments pointing at separate data stores must be retired deliberately rather than stopped blindly.

Before retiring any active service (such as standalone Core MCP or an older Lab instance), verify every gate below under explicit operator authorization:

1. **Consumer inventory:** Identify every reverse-proxy route (e.g. Caddy) and client connector pointing at the retiring endpoint and confirm its replacement route.
2. **State audit:** Inspect the retiring store with `learning-os --data-dir <store> store info --json`. Investigate missing databases, unregistered directories and pending journal operations. Use read-only SQLite checks to account for attempts, evidence events and review cards.
3. **Coordinated backup:** Take and verify a coordinated `store backup` of both the retiring store (if non-empty) and the authoritative store before changing services.
4. **Parity verification:** Confirm intended clients discover the authoritative store, see identical profile/session identities, and preserve recovery guarantees.
5. **Authorized cutover:** Stop/disable the redundant service and remove its proxy route only after steps 1–4 pass; retain the verified backup for rollback rather than deleting historical state immediately.

## Current schema and rollback

Only the current schema is supported. Older databases fail explicitly; there is no historical migration chain. Back up learner state before upgrading. Roll back code together with a compatible snapshot into a new profile or fresh store directory; do not open newer state with older code. Never merge SQLite histories through Git.

## External and AI inputs

URL ingestion permits public HTTP(S) destinations only, pins vetted DNS addresses on each redirect, and enforces a total deadline, response-size cap, and redirect cap. Trusted filesystem roots must remain controlled by the operator; path checks cannot protect against a hostile local process replacing directories between system calls.

No production LLM provider ships with this repository. Enrichment is bounded to 100 concepts per batch, has bounded metadata/output and a 30-second completion deadline, and labels generated/template drafts. Provider implementations must honor `CompletionOptions.signal` to cancel paid work; timing out the caller cannot force a noncompliant provider to stop charging. Configure provider-side quotas before enabling an implementation. Structured prompts and output validation reduce malformed input/output; they do not establish factual correctness or make prompt injection impossible. Review generated material, and retain executable verification requirements for coding assessments.

## Performance limits

Normal chronological FSRS updates apply one event; corrections, stale cards, and out-of-order events replay history. Projection and weakness reconstruction still replay effective evidence linearly per assessment. Revision-note payload selection is bounded, while source highwaters/counts scan relevant metadata inside SQLite. These are local per-profile operations, not demonstrated million-user service guarantees. Benchmark representative profile histories before increasing usage substantially.

## Machine handoff and release verification

Use GitHub `origin/main` as the shared source of truth. Keep the learner store on its designated host.

1. Start on a clean local `main` with `just sync-main`. This fetches and fast-forwards only. If the checkout has local edits or diverges, preserve the work and reconcile it separately.
2. Before switching machines, review `git status`, stage intended paths explicitly and inspect `git diff --cached`. Run the relevant checks, commit and push to GitHub. For branch work, finish the merge before handing off via main.
3. Run `just handoff` on clean main. It fetches and verifies commit equality without publishing anything. On the next machine, repeat step 1 and compare the reported commit.
4. For a runtime release, run `just release-check` on the release host. It checks the published commit before and after the full suite. Record the verified SHA. Documentation and workflow changes alone do not require a service restart.

Deployment is a separate operator action. Pack that verified revision, install into a fresh release directory, and retain the prior package and service configuration. Reconcile pending operations with the old runtime. Stop writers, take a [coordinated backup](#health-coordinated-store-backups-and-non-destructive-migration), restore to a fresh directory, and run doctor on both stores. Set the new release path and core revision together. Restart one writer and check its actual revision, both configured MCP routes, tool schemas and a read-only call. If verification fails, stop the new writer and verify store compatibility before restoring the previous service.
