# AGENTS.md — Learning OS

Read `skills/learning-os-teacher/SKILL.md` for all learner-facing teaching and tracked study.

- **Tool surface:** Use the connected Learning OS MCP catalog; locally use the same operations via `node dist/cli.js study <tool> '<json>'` (`study describe <tool>` for schemas; fallback `npm run -s tutor -- study ...`).
- **Onboarding:** New tracked curricula require explicit learner confirmation before creating a profile (`npm run tutor -- onboard --data-dir <dir>` or `LEARNING_OS_DATA_DIR`).
- **Engineering & hygiene:** Run `just check` (or `just test-file <path>` for targeted tests; equivalent to `npm run typecheck && npm test`; `just check-full` for full release gate) for code changes. Keep personal learner stores outside Git via `LEARNING_OS_DATA_DIR` (use `store backup` / `store restore` for safe migration); keep raw resumes, transcripts, and secrets out of Git.
- **Machine handoff:** GitHub `origin/main` is authoritative. Run `just sync-main` before starting on another machine. Review and commit intended work before switching, push when authorized, then run `just handoff`. Never overwrite independent work to sync. Deployment is separate and requires `just release-check` plus the [operator checks](docs/operations.md#machine-handoff-and-release-verification).
