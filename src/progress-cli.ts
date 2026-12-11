import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  ftruncateSync,
  lstatSync,
  openSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Command } from "commander";
import { collectProgress, type ProgressSnapshot } from "./progress.js";
import { resolveRuntimeDataDir } from "./runtime-config.js";

type GlobalOptions = { dataDir?: string; profile?: string };

function label(value: string): string {
  return value.replaceAll("_", " ");
}

function describeProgress(snapshot: ProgressSnapshot) {
  return {
    overview: [
      `Collected at ${snapshot.asOf}`,
      snapshot.profile ? `Profile: ${snapshot.profile.displayName} (${snapshot.profile.id})` : "No learner profiles.",
      ...(snapshot.profile && snapshot.goals.length === 0 ? ["This profile has no learning goals."] : []),
      ...(snapshot.goals.length > 1 ? ["Showing all goals. Pass --goal <id> to view one goal."] : []),
    ],
    goals: snapshot.goals.map(goal => {
      const commitment = goal.commitment;
      const schedule = [
        commitment.minutesPerDay === null ? null : `${commitment.minutesPerDay} minutes per day`,
        commitment.daysPerWeek === null ? null : `${commitment.daysPerWeek} days per week`,
        commitment.minutesPerWeek === null ? null : `${commitment.minutesPerWeek} minutes per week`,
      ].filter(value => value !== null);
      return {
        heading: `${goal.name} (${goal.id})`,
        sections: [
          {
            heading: "Current commitment",
            lines: [
              `Purpose: ${label(goal.purpose)}`,
              `Confirmed: ${commitment.confirmedAt}`,
              `Schedule: ${schedule.join(", ") || "none set"}`,
              ...(commitment.deadline === null ? [] : [`Deadline: ${commitment.deadline}`]),
              `Objectives in current focus: ${commitment.focusObjectiveCount}`,
              ...(commitment.hasBookmarkNote ? ["A bookmark note is saved."] : []),
              ...(commitment.hasBookmarkedNextMove ? ["A next action is saved in the bookmark."] : []),
              ...(commitment.parkedSessionId === null ? [] : [`Parked session: ${commitment.parkedSessionId}`]),
            ],
          },
          {
            heading: "Parked and pending sessions",
            lines: goal.sessions.map(session =>
              `Session ${session.id} (${label(session.mode)}${session.parked ? ", parked" : ""}): ` +
              `${label(session.phase)}, next action: ${label(session.pendingAction)}` +
              (session.pendingVerificationCount ? `, ${session.pendingVerificationCount} pending verification` : "") +
              (session.pendingAssessmentCount ? `, ${session.pendingAssessmentCount} pending assessment` : "") +
              (session.reconstructionRequired ? ", reconstruction required" : ""),
            ),
          },
          {
            heading: "Concept and capability readiness",
            lines: goal.objectives.map(objective =>
              `${objective.concept} / ${label(objective.capability)}: ${objective.readiness} (target: ${objective.targetReadiness}). ` +
              `Transfer: ${label(objective.transfer)}${objective.requireTransfer ? " (required)" : ""}. ` +
              `Delayed retention: ${label(objective.delayedRetention)}${objective.requireDelayedRetention ? " (required)" : ""}.`,
            ),
          },
          {
            heading: "Upcoming retrieval",
            lines: goal.retrieval.map(item =>
              `${item.concept} / ${label(item.capability)}: ${item.dueAt}${item.due ? " (due)" : ""}`,
            ),
          },
          {
            heading: "Assistance reliance",
            lines: goal.objectives.map(({ concept, capability, assistance }) =>
              `${concept} / ${label(capability)}: ${assistance.assistedOrHinted} assisted or hinted, ` +
              `${assistance.cleanIndependentCorrect} correct unaided, ${assistance.totalGradableEvidence} total gradable.`,
            ),
          },
          {
            heading: "Unresolved misconceptions and gaps",
            lines: goal.objectives.flatMap(objective => {
              const gaps: string[] = [];
              if (objective.unresolvedMisconceptions) {
                gaps.push(`${objective.unresolvedMisconceptions} unresolved misconceptions`);
              }
              if (objective.blockingMisconceptions) gaps.push(`${objective.blockingMisconceptions} blocking claims`);
              if (objective.unresolvedErrors) gaps.push(`${objective.unresolvedErrors} unresolved error claims`);
              if (["unknown", "exposed"].includes(objective.readiness) ||
                  (objective.readiness === "guided" && objective.targetReadiness === "independent")) {
                gaps.push(`readiness target ${objective.targetReadiness} pending`);
              }
              if (objective.requireTransfer && objective.transfer !== "demonstrated") gaps.push("transfer pending");
              if (objective.requireDelayedRetention && objective.delayedRetention !== "demonstrated") {
                gaps.push("delayed retention pending");
              }
              return gaps.length ? [`${objective.concept} / ${label(objective.capability)}: ${gaps.join(", ")}`] : [];
            }),
          },
          {
            heading: "Last five outcomes for current objectives",
            lines: goal.recentOutcomes.map(outcome =>
              `${outcome.performedAt} — ${outcome.concept} / ${label(outcome.capability)}: ` +
              `${label(outcome.result)}, ${label(outcome.novelty)}, hint level ${outcome.hintLevel}, ` +
              `retrieval ${outcome.retrievalValid ? "valid" : "not valid"}.`,
            ),
          },
        ],
      };
    }),
  };
}

function renderStatus(snapshot: ProgressSnapshot): string {
  const { overview, goals } = describeProgress(snapshot);
  const lines = ["Learning progress", ...overview];
  for (const goal of goals) {
    lines.push("", goal.heading);
    for (const section of goal.sections) {
      lines.push(`  ${section.heading}`, ...section.lines.map(line => `    ${line}`));
      if (!section.lines.length) lines.push("    None");
    }
  }
  return lines.map(line => line.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")).join("\n");
}

function escapeHtml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

export function renderProgressReport(snapshot: ProgressSnapshot): string {
  const { overview, goals } = describeProgress(snapshot);
  const body = [
    ...overview.map(line => `<p>${escapeHtml(line)}</p>`),
    ...goals.map(goal => `<section><h2>${escapeHtml(goal.heading)}</h2>\n${goal.sections.map(section =>
      `<h3>${escapeHtml(section.heading)}</h3>\n${section.lines.length
        ? `<ul>\n${section.lines.map(line => `<li>${escapeHtml(line)}</li>`).join("\n")}\n</ul>`
        : "<p>None</p>"}`,
    ).join("\n")}\n</section>`),
  ].join("\n");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Learning progress</title>
<style>
body { max-width: 65ch; margin: 2rem auto; padding: 0 1rem; font: 1rem/1.6 system-ui, sans-serif; overflow-wrap: anywhere; }
section { border-top: 1px solid; margin-top: 2rem; }
</style>
</head>
<body>
<main>
<h1>Learning progress</h1>
${body}
</main>
</body>
</html>
`;
}

function within(parent: string, path: string): boolean {
  const subpath = relative(parent, path);
  return subpath === "" || (!isAbsolute(subpath) && subpath !== ".." && !subpath.startsWith(`..${sep}`));
}

function writeReport(out: string, html: string, force: boolean, dataDir: string): void {
  if (!out.trim()) throw new Error("Provide a report path with --out <path>.");
  const absolute = resolve(out);
  const destination = join(realpathSync(dirname(absolute)), basename(absolute));
  if (lstatSync(destination, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error("Report destination must not be a symbolic link.");
  }
  const realDataDir = lstatSync(dataDir, { throwIfNoEntry: false }) ? realpathSync(dataDir) : dataDir;
  const profilesDir = join(realDataDir, "profiles");
  const realProfilesDir = lstatSync(profilesDir, { throwIfNoEntry: false }) ? realpathSync(profilesDir) : profilesDir;
  if (within(join(dataDir, "profiles"), absolute) || within(realProfilesDir, destination) ||
      (dirname(destination) === realDataDir && /^(?:intent-bindings\.json(?:\..*)?|tutor\.db(?:-.*)?)$/.test(basename(destination)))) {
    throw new Error("Choose a report destination outside learner store files.");
  }
  let fd;
  try {
    fd = openSync(destination,
      constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK |
      (force ? 0 : constants.O_EXCL), 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Error("Report destination already exists. Pass --force to replace it.");
    }
    if ((error as NodeJS.ErrnoException).code === "ELOOP") {
      throw new Error("Report destination must not be a symbolic link.");
    }
    throw error;
  }
  try {
    const file = fstatSync(fd);
    if (!file.isFile() || file.nlink !== 1) {
      throw new Error("Report destination must be a regular file with one link.");
    }
    fchmodSync(fd, 0o600);
    writeFileSync(fd, html);
    ftruncateSync(fd, Buffer.byteLength(html));
  } finally {
    closeSync(fd);
  }
}

export function registerProgressCommands(program: Command): void {
  function run(action: () => void): void {
    try {
      action();
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    }
  }

  program.command("status")
    .description("Show evidence and pending work for a learner profile")
    .option("--goal <id>", "Show one goal")
    .option("--json", "Write JSON")
    .action((options: { goal?: string; json?: boolean }) => run(() => {
      const snapshot = collectProgress({ ...program.opts<GlobalOptions>(), goal: options.goal });
      console.log(options.json ? JSON.stringify(snapshot, null, 2) : renderStatus(snapshot));
    }));

  program.command("report")
    .description("Write a standalone HTML report of learner progress")
    .requiredOption("--out <path>", "Destination for the HTML report")
    .option("--goal <id>", "Show one goal")
    .option("--force", "Replace an existing report file")
    .action((options: { goal?: string; out: string; force?: boolean }) => run(() => {
      const global = program.opts<GlobalOptions>();
      const dataDir = resolveRuntimeDataDir({ dataDir: global.dataDir });
      const snapshot = collectProgress({ dataDir, profile: global.profile, goal: options.goal });
      writeReport(options.out, renderProgressReport(snapshot), options.force ?? false, dataDir);
      console.log("Progress report written.");
    }));
}
