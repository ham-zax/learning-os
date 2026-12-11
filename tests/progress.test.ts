import {
  chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Command, CommanderError } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createGoal, createSession, setGoalBookmark, setGoalObjective } from "../src/db/database.js";
import { createClaim, deriveObjectiveProjection, recordAssessment, reviseEvidence } from "../src/kernel/evidence.js";
import { getChallenge, openAttempt, recordHintUse, registerChallenge, submitAttempt } from "../src/kernel/foundation.js";
import { createProfile, getActiveProfile, selectProfile } from "../src/profile/index.js";
import { collectProgress } from "../src/progress.js";
import { registerProgressCommands } from "../src/progress-cli.js";
import { CONCEPT_ID, createKernelFixture, GOAL_ID, OBJECTIVE_ID } from "./helpers/kernel-fixture.js";

describe("learner progress commands", () => {
  let root: string;
  let dataDir: string;
  let dbPath: string;
  let registryPath: string;
  const learner = "learner";

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "los-progress-"));
    dataDir = join(root, "store");
    dbPath = join(dataDir, "profiles", learner, "tutor.db");
    registryPath = join(dataDir, "profiles", "registry.json");
  });

  afterEach(() => {
    vi.useRealTimers();
    rmSync(root, { force: true, recursive: true });
  });

  function invoke(...args: string[]) {
    const previousExit = process.exitCode;
    const stdout = vi.spyOn(console, "log").mockImplementation(() => {});
    const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
    process.exitCode = 0;
    try {
      const program = new Command().name("learning-os").exitOverride()
        .configureOutput({ writeErr: message => console.error(message) })
        .option("--data-dir <path>").option("--profile <id>");
      registerProgressCommands(program);
      try {
        program.parse(["--data-dir", dataDir, ...args], { from: "user" });
      } catch (error) {
        if (!(error instanceof CommanderError)) throw error;
        process.exitCode = error.exitCode;
      }
      return {
        code: process.exitCode,
        out: stdout.mock.calls.flat().join("\n"),
        error: stderr.mock.calls.flat().join("\n"),
      };
    } finally {
      stdout.mockRestore();
      stderr.mockRestore();
      process.exitCode = previousExit;
    }
  }

  function seed(displayName = "Learner") {
    createProfile({ id: learner, displayName, description: "PRIVATE_PROFILE_DESCRIPTION" }, { dataDir });
    selectProfile(learner, { dataDir });
    return createKernelFixture(dbPath);
  }

  it("reports an absent store and creates only an explicitly requested output file", () => {
    const status = invoke("status", "--json");
    expect(status.code).toBe(0);
    expect(JSON.parse(status.out)).toMatchObject({ profile: null, goals: [] });
    expect(readdirSync(root)).toEqual([]);
    expect(invoke("report").error).toMatch(/required option.*--out/);
    expect(readdirSync(root)).toEqual([]);
    expect(invoke("report", "--out", join(root, "progress.html")).code).toBe(0);
    expect(readdirSync(root)).toEqual(["progress.html"]);
  });

  it("reads an empty profile without changing selections, bytes, or SQLite sidecars", () => {
    createProfile({ id: learner, displayName: "Learner" }, { dataDir });
    createProfile({ id: "active", displayName: "Active" }, { dataDir });
    selectProfile("active", { dataDir });
    const registry = readFileSync(registryPath);
    const database = readFileSync(dbPath);
    const files = readdirSync(dirname(dbPath));
    const status = invoke("status", "--profile", learner, "--json");
    expect(status.code).toBe(0);
    expect(JSON.parse(status.out)).toMatchObject({ profile: { id: learner }, goals: [] });
    expect(invoke("status", "--profile", learner).out).toContain("no learning goals");
    expect(getActiveProfile({ dataDir })?.id).toBe("active");
    expect(readFileSync(registryPath)).toEqual(registry);
    expect(readFileSync(dbPath)).toEqual(database);
    expect(readdirSync(dirname(dbPath))).toEqual(files);
  });

  it("shows multiple goals without selecting one and supports an explicit filter", () => {
    const { db } = seed();
    try {
      createGoal(db, { id: "other", name: "Other", minutesPerWeek: 90 });
    } finally {
      db.close();
    }
    const multiple = invoke("status", "--json");
    expect(JSON.parse(multiple.out).goals).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: GOAL_ID }), expect.objectContaining({ id: "other" }),
    ]));
    const picked = invoke("status", "--goal", "other", "--json");
    expect(JSON.parse(picked.out).goals).toEqual([expect.objectContaining({
      id: "other", commitment: expect.objectContaining({ minutesPerWeek: 90 }),
    })]);
    expect(invoke("status", "--goal", "missing")).toMatchObject({
      code: 1, error: expect.stringMatching(/Run learning-os status.*to list goal IDs/),
    });
  });

  it("reports demonstrated transfer and retention and only the five latest outcomes", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { db } = seed();
    try {
      const template = getChallenge(db, "challenge", 1)!;
      const surfaces = ["a network error", "a replaced resource", "a duplicate message", "a partial result",
        "an expired timer", "a concurrent update"];
      for (const [index, surface] of surfaces.entries()) {
        vi.setSystemTime(new Date(Date.UTC(2026, 8, 1 + index * 8)));
        const id = `task-${index}`;
        registerChallenge(db, {
          ...template, id, publicPrompt: `Explain how to handle ${surface}.`,
          taskIdentity: { familyId: id, ...(index === 1 ? { transferBasis: "The resource changes during the work." } : {}) },
          targets: [{ ...template.targets[0]!, novelty: index === 1 ? "transfer" : "same" }],
        });
        const session = createSession(db, { goalId: GOAL_ID, mode: "practice" });
        const { attempt } = openAttempt(db, id, 1, session.id);
        submitAttempt(db, attempt.id, { responseText: "PRIVATE_RESPONSE" });
        recordAssessment(db, attempt.id, {
          evaluatorType: "agent", assessmentBasis: "frozen_rubric",
          objectiveResults: [{ objectiveId: OBJECTIVE_ID, result: "correct",
            criteriaMet: ["mechanism"], criteriaUnmet: [], rationale: "PRIVATE_RATIONALE" }],
        });
      }
    } finally {
      db.close();
    }
    const goal = collectProgress({ dataDir }).goals[0]!;
    expect(goal.objectives[0]).toMatchObject({
      readiness: "independent", transfer: "demonstrated", delayedRetention: "demonstrated",
    });
    expect(goal.recentOutcomes.map(event => event.seq)).toEqual([6, 5, 4, 3, 2]);
  });

  it("uses effective evidence and ignores a stale readiness cache without refreshing it", () => {
    const fixture = seed();
    const { db } = fixture;
    const cache = () => db.prepare("SELECT * FROM objective_projections WHERE objective_id = ?").get(OBJECTIVE_ID);
    const snapshot = () => collectProgress({ dataDir }).goals[0]!;
    try {
      setGoalObjective(db, {
        goalId: GOAL_ID, objectiveId: OBJECTIVE_ID, targetReadiness: "independent",
        requireTransfer: true, requireDurability: true,
      });
      const { attemptId } = fixture.openPracticeAttempt();
      recordHintUse(db, attemptId, { level: 2, scope: { objectiveId: OBJECTIVE_ID } });
      submitAttempt(db, attemptId, { responseText: "PRIVATE_RESPONSE" });
      const result = recordAssessment(db, attemptId, {
        evaluatorType: "agent", assessmentBasis: "frozen_rubric",
        objectiveResults: [{ objectiveId: OBJECTIVE_ID, result: "correct",
          criteriaMet: ["mechanism"], criteriaUnmet: [], rationale: "PRIVATE_RATIONALE" }],
      });
      db.prepare("UPDATE objective_projections SET readiness = 'independent', projector_version = 'stale'").run();
      const stale = cache();
      const filesBefore = readdirSync(dirname(dbPath));
      const walBefore = readFileSync(`${dbPath}-wal`);
      const shmBefore = readFileSync(`${dbPath}-shm`);
      expect(deriveObjectiveProjection(db, OBJECTIVE_ID).readiness).toBe("guided");
      expect(snapshot().objectives[0]).toMatchObject({
        readiness: "guided", targetReadiness: "independent", transfer: "untested", delayedRetention: "untested",
        assistance: { totalGradableEvidence: 1, assistedOrHinted: 1, cleanIndependentCorrect: 0 },
      });
      expect(snapshot().recentOutcomes).toEqual([expect.objectContaining({ result: "correct", hintLevel: 2 })]);
      expect(cache()).toEqual(stale);
      expect(readdirSync(dirname(dbPath))).toEqual(filesBefore);
      expect(readFileSync(`${dbPath}-wal`)).toEqual(walBefore);
      expect(readFileSync(`${dbPath}-shm`)).toEqual(shmBefore);

      reviseEvidence(db, result.evidenceEvents[0]!.id, { action: "invalidate", reason: "PRIVATE_REVISION" });
      expect(snapshot().objectives[0]).toMatchObject({
        readiness: "unknown", assistance: { totalGradableEvidence: 0, assistedOrHinted: 0 },
      });
      expect(snapshot().recentOutcomes).toEqual([]);
      expect(snapshot().retrieval).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("shows pending and parked work, escapes labels, and omits private content", () => {
    const hostile = "<script>alert(\"goal & label\")</script>";
    const fixture = seed(hostile);
    const { db } = fixture;
    const out = join(root, "progress.html");
    let parked: number;
    let pending: number;
    try {
      db.prepare("UPDATE goals SET name = ? WHERE id = ?").run(hostile, GOAL_ID);
      db.prepare("UPDATE concepts SET title = ? WHERE id = ?").run(hostile, CONCEPT_ID);
      const observed = fixture.openPracticeAttempt();
      submitAttempt(db, observed.attemptId, { responseText: "PRIVATE_RESPONSE" });
      createClaim(db, {
        id: "PRIVATE_CLAIM_ID", conceptId: CONCEPT_ID, kind: "misconception", isBlocking: true,
        description: "PRIVATE_CLAIM_DESCRIPTION",
      });
      recordAssessment(db, observed.attemptId, {
        evaluatorType: "agent", assessmentBasis: "frozen_rubric",
        objectiveResults: [{ objectiveId: OBJECTIVE_ID, result: "incorrect",
          criteriaMet: [], criteriaUnmet: ["mechanism"], rationale: "PRIVATE_RATIONALE",
          claimObservations: [{ claimId: "PRIVATE_CLAIM_ID", criterionId: "mechanism", disposition: "observed" }] }],
      });
      parked = fixture.openPracticeAttempt().sessionId;
      setGoalBookmark(db, GOAL_ID, {
        parkedSessionId: parked, note: "PRIVATE_BOOKMARK", nextMove: "PRIVATE_NEXT_MOVE",
      });
      const next = fixture.openPracticeAttempt();
      pending = next.sessionId;
      submitAttempt(db, next.attemptId, { responseText: "PRIVATE_PENDING_RESPONSE" });
    } finally {
      db.close();
    }
    const json = invoke("status", "--json");
    const goal = JSON.parse(json.out).goals[0];
    expect(goal.sessions).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: parked, parked: true, pendingAction: "collect_response" }),
      expect.objectContaining({ id: pending, pendingAction: "assess_response", pendingAssessmentCount: 1 }),
    ]));
    expect(goal.objectives[0]).toMatchObject({ unresolvedMisconceptions: 1, readiness: "exposed" });
    expect(goal.retrieval).toEqual([expect.objectContaining({ objectiveId: OBJECTIVE_ID, dueAt: expect.any(String) })]);
    expect(json.out).not.toContain("PRIVATE_");
    expect(invoke("report", "--out", out).code).toBe(0);
    const html = readFileSync(out, "utf8");
    expect(html).toContain("&lt;script&gt;alert(&quot;goal &amp; label&quot;)&lt;/script&gt;");
    expect(html).toContain("default-src 'none'");
    expect(html).toContain("base-uri 'none'");
    expect(html).toContain("form-action 'none'");
    expect(html).toContain("1 unresolved misconceptions");
    expect(html).not.toMatch(/<script|PRIVATE_|Explains the mechanism|Explain the mechanism/);
    expect(statSync(out).mode & 0o777).toBe(0o600);
  });

  it("requires force to overwrite a regular report and refuses symlinks or managed files", () => {
    const out = join(root, "progress.html");
    writeFileSync(out, "existing");
    expect(invoke("report", "--out", out)).toMatchObject({
      code: 1, error: expect.stringMatching(/already exists.*--force/),
    });
    expect(readFileSync(out, "utf8")).toBe("existing");
    chmodSync(out, 0o644);
    expect(invoke("report", "--out", out, "--force").code).toBe(0);
    expect(statSync(out).mode & 0o777).toBe(0o600);
    const link = join(root, "link.html");
    const target = join(root, "target.html");
    symlinkSync(target, link);
    expect(invoke("report", "--out", link, "--force")).toMatchObject({
      code: 1, error: expect.stringMatching(/symbolic link/),
    });
    expect(readdirSync(root)).not.toContain("target.html");
    writeFileSync(target, "linked");
    expect(invoke("report", "--out", link, "--force").code).toBe(1);
    expect(readFileSync(target, "utf8")).toBe("linked");
    seed().db.close();
    const original = readFileSync(dbPath);
    expect(invoke("report", "--out", dbPath, "--force")).toMatchObject({
      code: 1, error: expect.stringMatching(/outside learner store files/),
    });
    expect(readFileSync(dbPath)).toEqual(original);
  });
});
