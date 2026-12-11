# Learning OS

Learning OS is a local learning engine for AI teachers. It stores confirmed goals, attempts, evidence, and review schedules in SQLite. A connected teacher guides the conversation and can resume tracked work across sessions.

- **Ask a question.** Get an explanation about any topic or an approved repository without creating a learner profile.
- **Track a goal.** Confirm a study plan, practice against clear criteria, and see progress based on assessed work.
- **Learn from a project.** Pin approved repository files and capture a problem for later practice.

## First use

Use Node.js 22 or 24 and an explicit candidate tarball. The first-use guide covers installation, client setup, health checks, and your first lesson. [First use](docs/first-use.md)

After installation, run `learning-os --help` for commands and `learning-os study describe` for the shared tool catalog. Connect your teacher through `learning-os-mcp` for stdio or `learning-os-mcp-http` for authenticated HTTP.

## Learner data

Keep profiles, databases, reports, and backups in private directories outside Git. Use `learning-os store info` to find the active store and `learning-os store backup` to take a coordinated snapshot. [Local operation and recovery](docs/operations.md)

## Develop and integrate

- Read the agent instructions and run the checks for your change. [AGENTS.md](AGENTS.md)
- Use the maintained teacher skill when you connect a compatible agent. [Teacher skill](skills/learning-os-teacher/SKILL.md)
- Read the runtime architecture and contracts before changing learner-state behavior. [Architecture](docs/architecture.md) · [Kernel contracts](docs/kernel-contracts.md)

Learning OS evolved from `alienz-dev/generic-tutor` and uses FSRS for review scheduling. [Project sources](docs/research/source-comparison.md) · [MIT License](LICENSE)
