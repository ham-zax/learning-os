# Local operation and recovery

Learning OS is a trusted, single-host, agent-operated SQLite kernel. Anyone who can invoke its CLI, import its modules, or access the repository can read or change learner state. Profile selection is routing, not authentication or an authorization boundary. Keep the checkout private and control OS/repository access. Deploying these commands behind an untrusted network API requires a separate authenticated, authorized service boundary; this repository does not supply one.

## Verify and package

Run `npm ci`, `npm run typecheck`, `npm test`, `npm run build`, and `npm run check:package` from the repository root. The package allowlist excludes managed learner state. The privacy gate also rejects untracked package sources, including newly generated personal curriculum, until they are reviewed and intentionally tracked. Keep raw learner documents and configuration outside public curriculum directories.

The CI workflow checks Node 22 and 24, installs the resulting package without development dependencies, and smoke-tests its compiled CLI and kernel. A failed verification blocks readiness; publishing remains an explicit operator action. The workflow has no publishing credentials.

SQLite is pinned to the tested native-addon version. This repository explicitly approves its install script in `package.json`. A separate npm 12 consumer project must also approve `better-sqlite3@12.10.0` in its own `allowScripts` configuration; otherwise native bindings remain unavailable. CI tests the consumer installation with that exact approval.

## Runtime configuration and authoritative learner-store ownership

All runtime entry points (`tutor` CLI, `kernel-cli`, stdio MCP, Streamable HTTP MCP, and `createTeacherWorkspace()`) resolve learner state through one shared configuration authority (`src/runtime-config.ts`) with deterministic precedence:

1. Explicit flag or programmatic option (`--data-dir <path>` / `{ dataDir }`)
2. Environment variable `LEARNING_OS_DATA_DIR` (and `LEARNING_OS_KNOWLEDGE_ROOT` for curriculum packs)
3. Local fallback (`./data` for CLI/workspace; package-relative `data/` for `kernel-cli` and MCP tools)

Relative paths resolve from the caller's working directory. Blank environment values use the fallback. Blank explicit options fail. CLI curriculum reads can use the installed packs if local `./knowledge` is absent. Manual ingestion defaults to a local `./knowledge` output directory.

**Authoritative personal store policy:** Personal learner state belongs in **one** designated external directory outside any Git checkout (for example the XDG default `~/.local/share/learning-os` or an explicit deployment store configured via `LEARNING_OS_DATA_DIR`), never split across a repository checkout and multiple independent deployment stores. Run `tutor store info [--json]` to inspect the active data directory, its resolution source (`explicit | env | fallback`), whether it sits inside a Git checkout, registered profiles, and any operation journal state.

## Health, coordinated store backups, and non-destructive migration

Use `npm run tutor -- profile doctor [profile-id]` for read-only integrity, foreign-key, schema, and runtime diagnostics. It emits counts and status, not learner responses. A nonzero exit means the profile needs investigation. Diagnose against a copy if integrity fails; preserve the original files for recovery.

Create a consistent snapshot, including committed WAL state:

```bash
npm run tutor -- profile backup /private/backups/frontend-2026-10-01 frontend
```

The destination must be new. A completed snapshot contains `manifest.json` and `tutor.db`; protect both as learner data. Copy completed snapshots to an access-controlled location outside the working machine. Local backup files have restrictive permissions, but snapshots are not encrypted by Learning OS. Choose backup frequency and retention according to the acceptable amount of lost study work. A checkpoint for Git is not an independent backup.

Restore to a new, unselected profile and inspect it before selecting it:

```bash
npm run tutor -- profile restore /private/backups/frontend-2026-10-01 --id frontend-recovered --name "Recovered Frontend"
npm run tutor -- profile doctor frontend-recovered
npm run tutor -- profile use frontend-recovered
```

Restore rejects checksum, integrity, foreign-key, and current-schema mismatches. It never merges histories or replaces an existing profile. Periodically test restoration of a snapshot on another checkout before relying on it. A crash before registration can leave an unregistered profile directory; preserve it and inspect its database rather than deleting or automatically adopting it.

### Coordinated store snapshots (registry + SQLite + operation journal)

When backing up or migrating an entire deployment store (including Lab's `intent-bindings.json` operation journal), use coordinated store snapshots rather than copying individual files:

```bash
npm run tutor -- --data-dir /path/to/store store info
npm run tutor -- --data-dir /path/to/store store backup /private/backups/store-2026-12-11
npm run tutor -- store restore /private/backups/store-2026-12-11 /home/user/.local/share/learning-os
```

**Before a whole-store backup, stop all writers to that store.** Stop its backend and any CLI or other process that can change learner data. The registry lock covers registry changes. SQLite writers and the Lab journal have separate coordination. Backup refuses a present journal lock. Resolve stale ownership offline and preserve live locks.

Backup captures `profiles/registry.json`, each registered database through SQLite's backup API, and the optional version 2 Lab journal at `intent-bindings.json`. SQLite backup includes committed WAL state. Backup rejects missing databases and unregistered profile directories. It checks the current schema, integrity, foreign keys, and journal references needed for replay. It also checks registry and journal bytes and SQLite data versions for changes during capture. These checks depend on operator-enforced writer quiescence.

Restore checks the manifest, file checksums and managed state before publishing to a fresh or empty target. Keep the target quiescent until restoration completes. The matching Lab backend and pinned Core reconcile pending operations against the restored databases. Check reconciliation before serving clients. Snapshots cover the managed store layout. Preserve any extra files or custom journal paths separately.

Migration remains operator-gated. Snapshot the checkout `./data` store after the operator authorizes downtime. Restore it to a new external directory. Check each profile with `profile doctor` and keep the original store for rollback. Change the deployment's `LEARNING_OS_DATA_DIR` only after the cutover gates pass. Untracking `data/profiles/*` requires a separate authorized change.

The registry coordination database `registry.json.lock.db` is persistent and ignored by Git. The shared version-2 intent journal uses a separate persistent `intent-bindings.json.guard.db` SQLite ownership lock plus the legacy `intent-bindings.json.lock` marker. Never remove the guard while a process may hold it. A dead PID with a well-formed marker can be recovered automatically; an unreadable marker requires offline operator investigation. Neither coordination database belongs in a snapshot. Old and new backend versions must never write the same store concurrently. Never delete it while any Learning OS process is running: SQLite uses it to serialize writers. A busy error is retryable after the current writer finishes; terminating a crashed/suspended writer releases its operating-system lock. Use one canonical writer and local storage, not independent copies of the same profile on multiple machines or unsupported network filesystems.

## Deployment ownership and service retirement criteria

Only one backend writer should own a given personal learner store at a time. Multiple client frontends (for example separate Gemini and ChatGPT authentication ingresses) may share that single backend, while redundant deployments pointing at separate data stores must be retired deliberately rather than stopped blindly.

Before retiring any active service (such as standalone Core MCP or an older Lab instance), verify every gate below under explicit operator authorization:

1. **Consumer inventory:** Identify every reverse-proxy route (e.g. Caddy) and client connector pointing at the retiring endpoint and confirm its replacement route.
2. **State audit:** Inspect the retiring store with `tutor --data-dir <store> store info --json`. Investigate missing databases, unregistered directories and pending journal operations. Use read-only SQLite checks to account for attempts, evidence events and review cards.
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
