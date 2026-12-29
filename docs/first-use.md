# First use with a Learning OS candidate

## Install the candidate

Use Node.js 22 or 24. Obtain the candidate tarball and its expected checksum from the person who supplied it. Check the checksum before installation. Use an absolute path to the specific `.tgz` file.

These Bash examples use a dedicated npm installation outside Git. Keep this directory at a stable path if a client uses it.

```bash
candidate=/absolute/path/to/learning-os-candidate.tgz
install_dir="$HOME/.local/opt/learning-os"
mkdir -p "$install_dir"
cd "$install_dir" || exit
npm init -y
npm pkg set --json 'allowScripts={"better-sqlite3@12.10.0":true}'
npm install --omit=dev "$candidate"
export PATH="$install_dir/node_modules/.bin:$PATH"
learning-os --help
```

The install-script approval is for the candidate's pinned native SQLite dependency. npm 12 consumers need that approval in the project that installs the tarball.

## Inspect setup and check the installation

Run setup and doctor before you connect a client. On a new installation, doctor can report `not_configured` without creating a learner store. Doctor exits with status 1 for `blocked` or `failed`. Read the individual checks to find the cause.

```bash
learning-os setup
learning-os doctor --json
```

The shell and the client must use the same learner store. On Linux the default is `$XDG_DATA_HOME/learning-os` or `~/.local/share/learning-os`. Set `LEARNING_OS_DATA_DIR` to an absolute path outside Git if you need a different store. Do this before generating the client configuration.

For Claude Desktop, use the actual `claude_desktop_config.json` path. Its parent directory must exist. Inspect the dry run before applying the merge.

```bash
client_config=/absolute/path/to/claude_desktop_config.json
learning-os setup --dry-run --client-config "$client_config"
```

```bash
learning-os setup --confirm --client-config "$client_config"
```

Restart the client and check that it discovers the Learning OS tools. If setup reports a conflicting entry, inspect the existing entry before changing it. For another stdio client, use `learning-os setup` to find the executable, its arguments, and the environment. If the client accepts skills, `--skill-destination` takes the full path to its `learning-os-teacher` directory. Preview the copy with `--dry-run` and apply it with `--confirm`. Use the printed authenticated HTTP example only for a client configured for that transport.

## Ask a question without a profile

Ask the connected teacher to explain a topic. For example, say “Explain price elasticity slowly, with one example and no quiz.” The teacher can call `teach_topic` without creating a profile or recording evidence.

If the topic is already in one of your goals, the reply also names that goal and offers to practise it there. The question itself still earns no credit.

The CLI can show the same tool result as JSON. It returns teaching guidance and any matching authored curriculum excerpt. The agent turns that result into a lesson.

```bash
learning-os study describe teach_topic
learning-os study teach_topic \
  '{"question":"Why does the Moon have phases?","modeHint":"explain","pace":"slow","questioning":"none"}'
```

## Confirm a custom learning goal

Tell the teacher what you want to learn, what success looks like, and how much time you can spend. Ask it to propose a tracked goal. Review the proposed concepts and schedule. Tell it to confirm only when the plan fits. You can start with a topic outside the packaged curricula.

Use the following CLI example to propose an Economics goal. It uses `jq` to carry the current proposal into confirmation.

```bash
onboard='{"action":"propose","topic":"Economics",
  "target":{"mode":"create_profile","displayName":"Economics learner"},
  "intake":{"targetOutcome":"Explain Economics fundamentals","purpose":"long_term_mastery",
    "deadlineAt":null,"availability":{"minutesPerDay":20,"daysPerWeek":3},
    "mustCover":[{"label":"Price elasticity","custom":true}]}}'
proposal=$(learning-os study study_onboard "$onboard")
printf '%s\n' "$proposal" | jq .
```

If the proposal says `collecting`, answer its open questions first. If it says `ready_for_confirmation` and you approve it, run the confirmation in the same shell.

```bash
confirmation=$(printf '%s\n' "$proposal" | jq -ce --argjson request "$onboard" '
  select(.status == "ready_for_confirmation") |
  {action:"confirm", confirmed:true, topic:$request.topic, intake:$request.intake,
   target, planningNow, missingConcepts, confirmationToken}
')
learning-os study study_onboard "$confirmation"
```

## Select a profile and goal

Profile routing uses an explicit profile argument first, then `LEARNING_OS_DEFAULT_PROFILE`, then the active selection. Status, reports, diagnostics and runtime calls use this order. Reads preserve active selection. Set a default in each client's environment when needed.

List profiles and select the profile you want to use. Use the actual profile ID from the output.

```bash
learning-os study study_profile '{"action":"list"}'
learning-os study study_profile '{"action":"select","profile":"economics-learner"}'
learning-os study study_profile '{"action":"goals","profile":"economics-learner"}'
```

Use the returned `goalId` to name the goal when you ask the teacher to resume. When you use the CLI, supply `goalId` in the tool arguments. Replace the sample ID below.

```bash
learning-os study study_resume \
  '{"profile":"economics-learner","goalId":"YOUR_GOAL_ID","oneEpisode":true}'
```

A new topic starts with teaching if it is new or rusty, or goes straight to the question if you know it. Each lesson ends with what comes next and when the topic returns. Topics practised with help come back on a later day for a short check without help. Ask “where am I?” at any time for a plain summary.

## Register a repository and capture a learning target

Approve specific files from a local Git repository. The CLI reads a pinned commit. A later change in the working tree is outside that pin. Keep the repository registry and approved source outside the learner store.

```bash
repo=/absolute/path/to/example-project
repos_config="$HOME/.config/learning-os/repos.json"
mkdir -p "$(dirname "$repos_config")"
pin=$(git -C "$repo" rev-parse HEAD)
learning-os repo add example --path "$repo" --commit "$pin" \
  --allow src/ledger.ts --entry src/ledger.ts --repos-config "$repos_config"
export LEARNING_OS_REPOS_CONFIG="$repos_config"
learning-os repo list
learning-os study study_capture '{"action":"list_repos"}'
```

For an existing MCP client, add the same `LEARNING_OS_REPOS_CONFIG` value to the Learning OS server environment and restart the client. Run `learning-os setup` to inspect its configuration values.

Ask the teacher to explain the approved file. Then ask it to propose a learning target that captures a problem you want to solve. For example, use the following proposal after replacing the goal ID, file, and problem with your own.

```bash
capture='{"action":"propose","profile":"economics-learner","goalId":"YOUR_GOAL_ID",
  "repo":"example","path":"src/ledger.ts","title":"Ledger starting balance",
  "problem":"Identify which statement determines the starting balance.","capability":"explain"}'
capture_proposal=$(learning-os study study_capture "$capture")
printf '%s\n' "$capture_proposal" | jq .
```

After you approve the problem and its pinned source, confirm the same proposal.

```bash
capture_confirmation=$(printf '%s\n' "$capture_proposal" | jq -ce --argjson request "$capture" '
  select(.status == "ready_for_confirmation") |
  .confirmationToken as $token |
  $request + {action:"confirm",confirmed:true,confirmationToken:$token}
')
learning-os study study_capture "$capture_confirmation"
```

Set `watchedFix: true` in the proposal if you already saw the fix. Learning OS records that exposure when you attempt the target. Capture records source provenance and creates a learning target. Assessment comes later.

## Read progress and write a report

Ask “What can I do independently, where have I needed help, and what should I review next?” The teacher can call `study_status` through MCP with the following arguments, replacing the example profile and goal.

```json
{ "view": "progress", "profile": "economics-learner", "goalId": "YOUR_GOAL_ID" }
```

The report covers one goal. It includes readiness, counts of assisted and independently correct work, transfer, delayed retention, unresolved issues, due reviews and the five most recent outcomes. A due date is a reminder. It does not establish that you forgot something. Untested retention remains unknown. Omit `view` for the usual status summary. Private pilot manifests stay outside MCP.

For the CLI, use these commands. Replace the sample goal ID. Put the HTML report in an existing private directory. Use `--force` only when you want to replace an existing report.

```bash
learning-os --profile economics-learner status --goal YOUR_GOAL_ID --json
learning-os --profile economics-learner report --goal YOUR_GOAL_ID \
  --out /absolute/private/path/progress.html
```

## Back up and recover

Keep the learner store outside Git. Inspect the path before backing it up. Stop all processes that can write to the store before you take a whole-store snapshot. Choose a new backup directory.

```bash
learning-os store info --json
learning-os store backup /absolute/private/backups/before-update
```

Protect and copy the snapshot to an independent location. Test restoration into a new directory. Check it before you point any client at it.

```bash
restore_dir=/absolute/private/path/learning-os-restored
learning-os store restore /absolute/private/backups/before-update "$restore_dir"
learning-os --data-dir "$restore_dir" doctor --json
learning-os --data-dir "$restore_dir" store info --json
```

## Update or roll back

Keep the previous tarball and its compatible snapshot. With writers stopped, take and check a new snapshot. Install the next explicit tarball in the same dedicated npm directory. If its SQLite pin changes, check and update your npm install-script approval. Run doctor before you restart the client.

```bash
cd "$install_dir" || exit
npm install --omit=dev /absolute/path/to/next-learning-os-candidate.tgz
learning-os doctor --json
```

For rollback, stop the writers and reinstall the previous tarball. Restore its compatible snapshot into a fresh directory.

```bash
cd "$install_dir" || exit
npm install --omit=dev /absolute/path/to/previous-learning-os-candidate.tgz
rollback_dir=/absolute/private/path/learning-os-rollback
learning-os store restore /absolute/private/backups/before-update "$rollback_dir"
learning-os --data-dir "$rollback_dir" doctor --json
```

Set `LEARNING_OS_DATA_DIR` to that restored directory in your shell and in the client. Restart the client only after the checks pass. Keep the newer store for recovery.

See [Local operation and recovery](operations.md) for downtime, journal, and deployment details. This guide supersedes the older checkout instructions in `docs/getting-started.md`.
