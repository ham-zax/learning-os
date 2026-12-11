import { mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createGoal, createSession, setGoalBookmark, setGoalObjective } from "../src/db/database.js";
import { OperationError } from "../src/errors.js";
import { openAttempt } from "../src/kernel/foundation.js";
import { openAttemptSubquestion } from "../src/kernel/questions.js";
import { createProfileOperations, StudyProfileSchema } from "../src/operations/profile-operations.js";
import { createTrackedOperations } from "../src/operations/tracked-operations.js";
import { createProfile, getActiveProfile, openProfileDatabase } from "../src/profile/index.js";
import { CHALLENGE_ID, createKernelFixture, GOAL_ID, OBJECTIVE_ID } from "./helpers/kernel-fixture.js";

const knowledgeRoot = fileURLToPath(new URL("../knowledge", import.meta.url));
const confirmedAt = "2026-09-01T00:00:00.000Z";
const dueAt = "2026-10-01T00:00:00.000Z";

describe("profile selection and learning continuity", () => {
  let root: string;
  let dataDir: string;
  let profiles: ReturnType<typeof createProfileOperations>;
  let tracked: ReturnType<typeof createTrackedOperations> | undefined;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "los-profile-ops-"));
    dataDir = join(root, "store");
    profiles = createProfileOperations({ dataDir, knowledgeRoot });
  });

  afterEach(() => {
    tracked?.close();
    tracked = undefined;
    rmSync(root, { force: true, recursive: true });
  });

  function registry() {
    return readFileSync(join(dataDir, "profiles", "registry.json"));
  }

  function databasePath(profile: string) {
    return join(dataDir, "profiles", profile, "tutor.db");
  }

  function withDatabase<T>(profile: string, action: (db: Database.Database) => T): T {
    const db = openProfileDatabase(profile, { dataDir });
    try { return action(db); }
    finally { db.close(); }
  }

  function seedPracticeProfile(profile: string) {
    createProfile({ id: profile, displayName: profile }, { dataDir });
    createKernelFixture(databasePath(profile)).db.close();
  }

  function startTracked() {
    tracked = createTrackedOperations({
      dataDir, knowledgeRoot, coreRevision: "test", bindingStorePath: join(dataDir, "intent-bindings.json"),
    });
    return tracked;
  }

  function startAttempt(profile: string, goalId = GOAL_ID) {
    return withDatabase(profile, db => {
      const session = createSession(db, { goalId, mode: "practice" });
      const { attempt } = openAttempt(db, CHALLENGE_ID, 1, session.id);
      openAttemptSubquestion(db, attempt.id, {
        promptText: "Explain the mechanism.", questionChunking: "default",
      });
      return { sessionId: session.id, attemptId: attempt.id };
    });
  }

  it("offers tracked or ad-hoc learning for an empty store without creating files", () => {
    const recovery = {
      code: "NO_PROFILES",
      message: "No tracked learning profile exists yet.",
      suggestedActions: [{ tool: "study_onboard" }, { tool: "teach_topic" }],
    };
    expect(profiles.list()).toEqual({ status: "empty", activeProfileId: null, profiles: [], recovery });
    expect(profiles.current()).toEqual({
      status: "no_profiles", activeProfile: null, availableProfiles: [], goals: [],
      recommendedGoalId: null, needsGoalChoice: false, recovery,
    });
    expect(() => profiles.goals()).toThrowError(expect.objectContaining({
      code: "NO_PROFILES", retryable: false,
      details: { availableProfiles: [], recovery: expect.stringMatching(/teach_topic.*study_onboard/) },
    }));
    expect(readdirSync(root)).toEqual([]);
    expect(() => startTracked().resume()).toThrowError(expect.objectContaining({ code: "NO_PROFILES" }));
  });

  it("offers profile selection without implicitly selecting the only registered profile", () => {
    const profile = createProfile({ id: "databases", displayName: "Databases" }, { dataDir });
    const availableProfiles = [{ id: profile.id, displayName: profile.displayName }];
    const before = registry();
    const recovery = {
      code: "PROFILE_SELECTION_REQUIRED", availableProfiles,
      suggestedActions: [{ tool: "study_profile", args: { action: "select" } }],
    };
    expect(profiles.list()).toMatchObject({
      status: "selection_required", activeProfileId: null, profiles: [{ id: profile.id, isActive: false }], recovery,
    });
    expect(profiles.current()).toMatchObject({
      status: "no_active_profile", activeProfile: null, availableProfiles, goals: [],
      recommendedGoalId: null, needsGoalChoice: false, recovery,
    });
    for (const read of [() => profiles.goals(), () => startTracked().resume()]) {
      expect(read).toThrowError(expect.objectContaining({
        code: "PROFILE_SELECTION_REQUIRED",
        details: { availableProfiles, recovery: expect.stringContaining("study_profile") },
      }));
    }
    expect(registry()).toEqual(before);
  });

  it("summarizes the active profile and its single goal without changing the registry or database", () => {
    const profile = createProfile({ id: "databases", displayName: "Databases", description: "SQL study" }, { dataDir });
    withDatabase(profile.id, db => createGoal(db, {
      id: "sql", name: "SQL", purpose: "interview", target: "Query design",
      deadline: "2027-01-01", minutesPerDay: 20, minutesPerWeek: 100, confirmedAt,
    }));
    expect(profiles.select({ profile: profile.id })).toMatchObject({
      status: "selected", selectedProfile: profile, previousActiveProfileId: null,
    });
    const before = registry();
    const databaseBefore = readFileSync(databasePath(profile.id));
    const compactGoal = { goalId: "sql", name: "SQL", purpose: "interview", target: "Query design" };
    const recommendation = { recommendedGoalId: "sql", needsGoalChoice: false, resumeReason: "single_goal" };
    expect(profiles.list()).toEqual({
      status: "active", activeProfileId: profile.id,
      profiles: [{ ...profile, isActive: true, goalCount: 1, goals: [compactGoal], openSessionCount: 0, parkedSessionCount: 0 }],
    });
    expect(profiles.current()).toMatchObject({
      status: "ok", activeProfile: profile, availableProfiles: [{ id: profile.id, displayName: profile.displayName }],
      ...recommendation,
    });
    expect(profiles.goals()).toEqual({
      profile: profile.id, ...recommendation,
      goals: [{
        ...compactGoal, deadline: "2027-01-01", minutesPerDay: 20, minutesPerWeek: 100, confirmedAt,
        activeObjectiveCount: 0, dueCount: 0, bookmark: null, openSessions: [],
      }],
    });
    expect(registry()).toEqual(before);
    expect(readFileSync(databasePath(profile.id)).equals(databaseBefore)).toBe(true);
  });

  it("selects different subjects, scopes goal reads explicitly, and persists the selection across instances", () => {
    createProfile({ id: "backend", displayName: "Backend" }, { dataDir });
    createProfile({ id: "frontend", displayName: "Frontend" }, { dataDir });
    withDatabase("backend", db => createGoal(db, { id: "sql", name: "SQL" }));
    withDatabase("frontend", db => createGoal(db, { id: "css", name: "CSS" }));
    profiles.select({ profile: "backend" });
    expect(profiles.select({ profile: "frontend" })).toMatchObject({
      status: "selected", selectedProfile: { id: "frontend" }, previousActiveProfileId: "backend",
      recommendedGoalId: "css",
    });
    const before = registry();
    expect(profiles.goals({ profile: "backend" })).toMatchObject({ profile: "backend", recommendedGoalId: "sql" });
    expect(registry()).toEqual(before);
    profiles = createProfileOperations({ dataDir, knowledgeRoot });
    expect(profiles.current()).toMatchObject({ activeProfile: { id: "frontend" }, recommendedGoalId: "css" });
    expect(profiles.list().profiles.map(({ id, isActive }) => ({ id, isActive }))).toEqual([
      { id: "backend", isActive: false }, { id: "frontend", isActive: true },
    ]);
  });

  it("preserves active, submitted, and parked sessions when switching between profiles", () => {
    seedPracticeProfile("learner-a");
    seedPracticeProfile("learner-b");
    profiles.select({ profile: "learner-a" });
    const active = startAttempt("learner-a");
    const parked = startAttempt("learner-b");
    const study = startTracked();
    const answer = { attemptId: active.attemptId, responseText: "A changes B.", expectedQuestionSeq: 1 };
    expect(() => study.commitAnswer(answer)).toThrowError(expect.objectContaining({ code: "PROFILE_SELECTION_REQUIRED" }));
    study.commitAnswer({ profile: "learner-a", ...answer });
    study.park({ profile: "learner-b", sessionId: parked.sessionId, note: "Pause", nextMove: "Finish the answer" });

    expect(profiles.select({ profile: "learner-b" })).toMatchObject({
      previousActiveProfileId: "learner-a", resumeReason: "single_goal",
      goals: [{
        bookmark: { note: "Pause", nextMove: "Finish the answer", parkedSessionId: parked.sessionId },
        openSessions: [{
          sessionId: parked.sessionId, mode: "practice", phase: "awaiting_response", pendingAction: "collect_response",
          activeAttemptId: parked.attemptId, isParked: true, hasSubmittedWork: false, reconstructionRequired: false,
        }],
      }],
    });
    expect(study.resume({ resumeParked: true })).toMatchObject({
      profile: "learner-b", state: { sessionId: parked.sessionId, attemptId: parked.attemptId },
    });
    expect(profiles.select({ profile: "learner-a" })).toMatchObject({
      previousActiveProfileId: "learner-b", resumeReason: "active_session",
      goals: [{ openSessions: [{
        sessionId: active.sessionId, phase: "awaiting_assessment", pendingAction: "assess_response",
        activeAttemptId: active.attemptId, isParked: false, hasSubmittedWork: true,
      }] }],
    });
    expect(study.resume()).toMatchObject({
      profile: "learner-a", state: { sessionId: active.sessionId, attemptId: active.attemptId },
    });
    expect(profiles.list().profiles).toMatchObject([
      { id: "learner-a", openSessionCount: 1, parkedSessionCount: 0 },
      { id: "learner-b", openSessionCount: 1, parkedSessionCount: 1 },
    ]);
  });

  it("counts dues by goal and asks only when the goal choice is ambiguous", () => {
    seedPracticeProfile("learner");
    withDatabase("learner", db => {
      createGoal(db, { id: "next", name: "Next goal", confirmedAt });
      db.prepare(`INSERT INTO review_cards
        (objective_id, due_at, card_json, last_rating, source_review_seq, scheduler_version, updated_at)
        VALUES (?, ?, '{}', 'Good', 1, 'fixture', ?)`).run(OBJECTIVE_ID, dueAt, confirmedAt);
    });
    profiles.select({ profile: "learner" });
    expect(profiles.goals({ now: dueAt })).toMatchObject({
      recommendedGoalId: null, needsGoalChoice: true, resumeReason: "multiple_goals",
      recovery: {
        code: "GOAL_SELECTION_REQUIRED",
        suggestedActions: [{ tool: "study_resume", args: { profile: "learner" } }],
      },
      goals: [
        { goalId: "next", activeObjectiveCount: 0, dueCount: 0 },
        { goalId: GOAL_ID, activeObjectiveCount: 1, dueCount: 1 },
      ],
    });
    expect(profiles.current({ now: confirmedAt })).toMatchObject({
      goals: [{ goalId: "next", dueCount: 0 }, { goalId: GOAL_ID, dueCount: 0 }],
    });
    const study = startTracked();
    const availableGoals = [
      { goalId: "next", name: "Next goal", purpose: "interview" },
      { goalId: GOAL_ID, name: "Goal", purpose: "interview" },
    ];
    for (const continueStudy of [() => study.resume(), () => study.park({})]) {
      expect(continueStudy).toThrowError(expect.objectContaining({
        code: "GOAL_SELECTION_REQUIRED", details: { profile: "learner", availableGoals, recovery: expect.any(String) },
      }));
    }
    expect(() => study.resume({ goalId: "missing" })).toThrowError(expect.objectContaining({
      code: "GOAL_NOT_FOUND", details: { profile: "learner", availableGoals, recovery: expect.any(String) },
    }));

    const { sessionId } = startAttempt("learner");
    expect(profiles.goals()).toMatchObject({
      recommendedGoalId: GOAL_ID, needsGoalChoice: false, resumeReason: "active_session",
    });
    study.park({ goalId: GOAL_ID, sessionId });
    expect(profiles.goals()).toMatchObject({
      recommendedGoalId: GOAL_ID, needsGoalChoice: false, resumeReason: "parked_session",
    });
    withDatabase("learner", db => setGoalObjective(db, {
      goalId: "next", objectiveId: OBJECTIVE_ID, importance: "core", targetReadiness: "guided",
    }));
    const next = startAttempt("learner", "next");
    expect(profiles.goals()).toMatchObject({
      recommendedGoalId: "next", needsGoalChoice: false, resumeReason: "active_session",
    });
    study.unpark({ goalId: GOAL_ID });
    expect(profiles.goals()).toMatchObject({
      recommendedGoalId: null, needsGoalChoice: true, resumeReason: "multiple_active_sessions",
    });
    expect(study.resume({ goalId: "next" })).toMatchObject({ state: { sessionId: next.sessionId } });
    withDatabase("learner", db => {
      setGoalBookmark(db, GOAL_ID, { parkedSessionId: sessionId });
      setGoalBookmark(db, "next", { parkedSessionId: next.sessionId });
    });
    expect(profiles.goals()).toMatchObject({
      recommendedGoalId: null, needsGoalChoice: true, resumeReason: "multiple_goals",
    });
  });

  it("offers onboarding for an existing profile without goals", () => {
    createProfile({ id: "empty", displayName: "Empty" }, { dataDir });
    expect(profiles.select({ profile: "empty" })).toMatchObject({
      goals: [], recommendedGoalId: null, needsGoalChoice: false, resumeReason: "no_goals",
      recovery: { code: "NO_GOALS", suggestedActions: [{ tool: "study_onboard" }] },
    });
    expect(() => startTracked().resume()).toThrowError(expect.objectContaining({
      code: "NO_GOALS",
      details: { profile: "empty", availableGoals: [], recovery: expect.stringContaining("study_onboard") },
    }));
  });

  it.each(["../escape", "/etc/passwd", "a/b", "a\\b", "UPPER", "  ", "", "a--b"])(
    "rejects invalid profile ID %j without touching the store",
    profile => {
      expect(StudyProfileSchema.safeParse({ action: "select", profile }).success).toBe(false);
      for (const read of [() => profiles.select({ profile }), () => profiles.goals({ profile })]) {
        expect(read).toThrowError(expect.objectContaining({
          code: "INVALID_ARGUMENT", message: "Profile ID must use lowercase letters, numbers, and hyphens.",
          details: { recovery: expect.stringContaining("study_profile") },
        }));
      }
      expect(readdirSync(root)).toEqual([]);
    },
  );

  it("returns available profiles for an unknown slug and hides missing database paths", () => {
    createProfile({ id: "learner", displayName: "Learner" }, { dataDir });
    const before = registry();
    const availableProfiles = [{ id: "learner", displayName: "Learner" }];
    const readMissing = () => profiles.select({ profile: "missing" });
    expect(readMissing).toThrowError(OperationError);
    expect(readMissing).toThrowError(expect.objectContaining({
      code: "PROFILE_NOT_FOUND",
      details: { requestedProfile: "missing", availableProfiles, recovery: expect.stringContaining("study_profile") },
    }));
    unlinkSync(databasePath("learner"));
    expect(() => profiles.select({ profile: "learner" })).toThrowError(expect.objectContaining({
      code: "OPERATION_FAILED", message: "Could not read the learner profile database.", details: { profile: "learner" },
    }));
    expect(() => startTracked().resume({ profile: "learner" })).toThrowError(expect.objectContaining({
      code: "INVALID_ARGUMENT", message: "INVALID_ARGUMENT",
    }));
    expect(registry()).toEqual(before);
  });

  it("isolates explicitly scoped tracked writes from the active profile even when attempt IDs match", () => {
    seedPracticeProfile("active");
    seedPracticeProfile("other");
    profiles.select({ profile: "active" });
    const active = startAttempt("active");
    const other = startAttempt("other");
    expect(active).toEqual(other);
    const before = registry();
    const databaseBefore = readFileSync(databasePath("active"));
    const study = startTracked();
    study.commitAnswer({ profile: "other", attemptId: other.attemptId, responseText: "Scoped answer.", expectedQuestionSeq: 1 });
    expect(study.resume({ profile: "other" })).toMatchObject({
      profile: "other", state: { sessionId: other.sessionId, attemptId: other.attemptId },
    });
    expect(profiles.goals({ profile: "other" }).goals[0]?.openSessions[0]?.hasSubmittedWork).toBe(true);
    expect(profiles.goals().goals[0]?.openSessions[0]?.hasSubmittedWork).toBe(false);
    expect(getActiveProfile({ dataDir })?.id).toBe("active");
    expect(registry()).toEqual(before);
    expect(readFileSync(databasePath("active")).equals(databaseBefore)).toBe(true);
  });
});
