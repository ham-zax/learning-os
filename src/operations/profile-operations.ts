import { join } from "node:path";
import Database from "better-sqlite3";
import { z } from "zod";
import { getGoal, getGoalBookmark, getGoalObjectives, listGoals } from "../db/database.js";
import type { Goal } from "../db/types.js";
import { OperationError } from "../errors.js";
import { listResumableSessions } from "../kernel/foundation.js";
import { describeGoal } from "../learner-view.js";
import {
  getActiveProfile,
  getProfile,
  listProfiles,
  selectProfile,
  type LearnerProfile,
} from "../profile/index.js";
import { resolveRuntimeDataDir } from "../runtime-config.js";
import { getDueFirstChecks } from "../scheduler/first-check.js";
import { getDueObjectives } from "../scheduler/index.js";

const profileIdSchema = z.string().max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const nowSchema = z.string().refine(value => Number.isFinite(Date.parse(value)), "Use a valid date or timestamp.").optional();

export const ProfileListInputSchema = z.strictObject({});
export const ProfileCurrentInputSchema = z.strictObject({ now: nowSchema });
export const ProfileSelectInputSchema = z.strictObject({ profile: profileIdSchema, now: nowSchema });
export const ProfileGoalsInputSchema = z.strictObject({ profile: profileIdSchema.optional(), now: nowSchema });

export const StudyProfileSchema = z.discriminatedUnion("action", [
  ProfileListInputSchema.extend({ action: z.literal("list") }),
  ProfileCurrentInputSchema.extend({ action: z.literal("current") }),
  ProfileSelectInputSchema.extend({ action: z.literal("select") }),
  ProfileGoalsInputSchema.extend({ action: z.literal("goals") }),
]);

const noProfilesMessage = "No tracked learning profile exists yet.";
const noProfilesGuidance = "Start ordinary explanation with teach_topic, or create a tracked goal with study_onboard.";
const selectProfileMessage = "Select a learner profile before continuing tracked study.";
const selectProfileGuidance = "Ask the learner which profile to use and call study_profile(action='select') or pass profile explicitly.";
const profileNotFoundGuidance = "Ask the learner which available profile to use and call study_profile(action='select') or pass profile explicitly.";

function profileChoices(profiles: LearnerProfile[]) {
  return profiles.map(({ id, displayName }) => ({ id, displayName }));
}

/** Goals can share a name, so the topics tell them apart. */
export function goalChoices(db: Database.Database, goals: Goal[]) {
  return goals.map(({ id, name, purpose }) => ({ goalId: id, name, purpose, topics: describeGoal(db, id, new Date().toISOString()).topicsInPlan }));
}

function invalidProfileId(): never {
  throw new OperationError("INVALID_ARGUMENT", "Profile ID must use lowercase letters, numbers, and hyphens.", false, {
    recovery: "List registered profile IDs with study_profile(action='list') and use one of those IDs.",
  });
}

function parseInput<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  if (parsed.error.issues.some(issue => issue.path[0] === "profile")) invalidProfileId();
  throw new OperationError("INVALID_ARGUMENT", "Invalid profile operation input.", false, {
    issues: parsed.error.issues.map(({ path, message }) => ({ path, message })),
  });
}

export function resolveManagedProfileOrThrow(profileId: string | undefined, dataDir: string): LearnerProfile {
  if (profileId !== undefined) {
    if (!profileIdSchema.safeParse(profileId).success) invalidProfileId();
    const profile = getProfile(profileId, { dataDir });
    if (profile) return profile;
    throw new OperationError("PROFILE_NOT_FOUND", `Profile "${profileId}" was not found.`, false, {
      requestedProfile: profileId,
      availableProfiles: profileChoices(listProfiles({ dataDir })),
      recovery: profileNotFoundGuidance,
    });
  }

  const activeProfile = getActiveProfile({ dataDir });
  if (activeProfile) return activeProfile;
  const availableProfiles = profileChoices(listProfiles({ dataDir }));
  if (availableProfiles.length === 0) {
    throw new OperationError("NO_PROFILES", noProfilesMessage, false, {
      availableProfiles,
      recovery: noProfilesGuidance,
    });
  }
  throw new OperationError("PROFILE_SELECTION_REQUIRED", selectProfileMessage, false, {
    availableProfiles,
    recovery: selectProfileGuidance,
  });
}

/** A local identifier is only meaningful inside the profile that issued it. */
export function resolveMutationProfileOrThrow(profileId: string | undefined, dataDir: string, defaultProfile?: string): LearnerProfile {
  const selected = resolveManagedProfileOrThrow(profileId ?? defaultProfile, dataDir);
  if (profileId === undefined) {
    const profiles = listProfiles({ dataDir });
    if (profiles.length > 1) {
      throw new OperationError("PROFILE_SELECTION_REQUIRED", "This write requires an explicit learner profile.", false, {
        availableProfiles: profileChoices(profiles),
        recovery: "Pass the original profile from study_resume or study_open, including on retries.",
      });
    }
  }
  return selected;
}

export function resolveManagedGoalOrThrow(db: Database.Database, profileId: string, explicitGoalId?: string): string {
  if (explicitGoalId !== undefined) {
    if (getGoal(db, explicitGoalId)) return explicitGoalId;
    throw new OperationError("GOAL_NOT_FOUND", `Goal "${explicitGoalId}" was not found in profile "${profileId}".`, false, {
      profile: profileId,
      availableGoals: goalChoices(db, listGoals(db)),
      recovery: "List goals with study_profile(action='goals') and ask the learner which goal to use.",
    });
  }

  const goals = listGoals(db);
  if (goals.length === 1) return goals[0]!.id;
  if (goals.length === 0) {
    throw new OperationError("NO_GOALS", `Profile "${profileId}" has no learning goals yet.`, false, {
      profile: profileId,
      availableGoals: [],
      recovery: "Create a learning goal for this profile with study_onboard.",
    });
  }
  throw new OperationError("GOAL_SELECTION_REQUIRED", `Profile "${profileId}" has multiple learning goals; specify goalId.`, false, {
    profile: profileId,
    availableGoals: goalChoices(db, goals),
    recovery: "Ask the learner which goal to continue and pass goalId.",
  });
}

function noProfilesRecovery() {
  return {
    code: "NO_PROFILES",
    message: noProfilesMessage,
    suggestedActions: [{ tool: "study_onboard" }, { tool: "teach_topic" }],
  };
}

function profileSelectionRecovery(availableProfiles: ReturnType<typeof profileChoices>) {
  return {
    code: "PROFILE_SELECTION_REQUIRED",
    message: "Which learner profile would you like to use?",
    availableProfiles,
    suggestedActions: [{ tool: "study_profile", args: { action: "select" } }],
  };
}

export function readProfile<T>(dataDir: string, profile: LearnerProfile, read: (db: Database.Database) => T): T {
  // The managed write opener initializes the schema, so summaries use a read-only connection.
  try {
    const db = new Database(join(dataDir, "profiles", profile.id, "tutor.db"), { readonly: true, fileMustExist: true });
    try {
      return db.transaction(() => read(db)).deferred();
    } finally {
      db.close();
    }
  } catch {
    throw new OperationError("OPERATION_FAILED", "Could not read the learner profile database.", false, {
      profile: profile.id,
    });
  }
}

function summarizeGoals(db: Database.Database, profileId: string, now?: string) {
  const asOf = now === undefined ? undefined : new Date(now).toISOString();
  const dueIds = new Set([
    ...getDueObjectives(db, { asOf }),
    ...getDueFirstChecks(db, asOf ?? new Date().toISOString()),
  ].map(objective => objective.objectiveId));
  const goals = listGoals(db).map(goal => {
    const { note, nextMove, parkedSessionId, updatedAt } = getGoalBookmark(db, goal.id);
    const objectives = getGoalObjectives(db, goal.id);
    const openSessions = listResumableSessions(db, goal.id).map(resumed => ({
      sessionId: resumed.session.id,
      mode: resumed.session.mode,
      phase: resumed.phase,
      pendingAction: resumed.pendingAction,
      activeAttemptId: resumed.session.active_attempt_id,
      isParked: resumed.session.id === parkedSessionId,
      hasSubmittedWork:
        (resumed.activeAttempt !== null && resumed.activeAttempt.submitted_at !== null) ||
        resumed.unresolvedVerificationAttempts.length > 0 ||
        resumed.unresolvedAssessmentAttempts.length > 0 ||
        ["awaiting_verification", "awaiting_assessment", "feedback"].includes(resumed.phase),
      reconstructionRequired: resumed.reconstructionRequired,
    }));
    return {
      goalId: goal.id,
      name: goal.name,
      purpose: goal.purpose,
      target: goal.target,
      deadline: goal.deadline,
      minutesPerDay: goal.minutes_per_day,
      minutesPerWeek: goal.minutes_per_week,
      confirmedAt: goal.confirmed_at,
      activeObjectiveCount: objectives.length,
      dueCount: objectives.filter(objective => dueIds.has(objective.objective_id)).length,
      bookmark: note === null && nextMove === null && parkedSessionId === null
        ? null : { note, nextMove, parkedSessionId, updatedAt },
      openSessions,
    };
  });

  const base = { goals, recommendedGoalId: null, needsGoalChoice: false };
  const active = goals.filter(goal => goal.openSessions.some(session => !session.isParked));
  if (active.length === 1) {
    return { ...base, recommendedGoalId: active[0]!.goalId, resumeReason: "active_session" as const };
  }
  if (active.length === 0) {
    if (goals.length === 1) {
      return { ...base, recommendedGoalId: goals[0]!.goalId, resumeReason: "single_goal" as const };
    }
    const parked = goals.filter(goal => goal.openSessions.some(session => session.isParked));
    if (parked.length === 1) {
      return { ...base, recommendedGoalId: parked[0]!.goalId, resumeReason: "parked_session" as const };
    }
    if (goals.length === 0) {
      return {
        ...base,
        resumeReason: "no_goals" as const,
        recovery: {
          code: "NO_GOALS",
          message: "This profile has no learning goals yet.",
          suggestedActions: [{ tool: "study_onboard" }],
        },
      };
    }
  }
  return {
    ...base,
    needsGoalChoice: true,
    resumeReason: active.length > 1 ? "multiple_active_sessions" as const : "multiple_goals" as const,
    recovery: {
      code: "GOAL_SELECTION_REQUIRED",
      message: "Which learning goal would you like to continue?",
      suggestedActions: [{ tool: "study_resume", args: { profile: profileId } }],
    },
  };
}

export function createProfileOperations(options: { dataDir: string; knowledgeRoot: string }) {
  const dataDir = resolveRuntimeDataDir({ dataDir: options.dataDir });

  function list() {
    const activeProfileId = getActiveProfile({ dataDir })?.id ?? null;
    const registered = listProfiles({ dataDir });
    const profiles = registered.map(profile => readProfile(dataDir, profile, db => {
      const goals = listGoals(db);
      const sessions = listResumableSessions(db);
      const parkedIds = new Set(goals.map(goal => goal.parked_session_id));
      return {
        ...profile,
        isActive: profile.id === activeProfileId,
        goalCount: goals.length,
        goals: goals.map(({ id, name, purpose, target }) => ({ goalId: id, name, purpose, target })),
        openSessionCount: sessions.length,
        parkedSessionCount: sessions.filter(entry => parkedIds.has(entry.session.id)).length,
      };
    }));
    const result = { activeProfileId, profiles };
    if (profiles.length === 0) return { ...result, status: "empty" as const, recovery: noProfilesRecovery() };
    if (activeProfileId !== null) return { ...result, status: "active" as const };
    return { ...result, status: "selection_required" as const, recovery: profileSelectionRecovery(profileChoices(registered)) };
  }

  function current(raw: z.input<typeof ProfileCurrentInputSchema> = {}) {
    const { now } = parseInput(ProfileCurrentInputSchema, raw);
    const activeProfile = getActiveProfile({ dataDir });
    const availableProfiles = profileChoices(listProfiles({ dataDir }));
    if (activeProfile) {
      const summary = readProfile(dataDir, activeProfile, db => summarizeGoals(db, activeProfile.id, now));
      return { status: "ok" as const, activeProfile, availableProfiles, ...summary };
    }
    const result = { activeProfile, availableProfiles, goals: [], recommendedGoalId: null, needsGoalChoice: false };
    return availableProfiles.length === 0
      ? { ...result, status: "no_profiles" as const, recovery: noProfilesRecovery() }
      : { ...result, status: "no_active_profile" as const, recovery: profileSelectionRecovery(availableProfiles) };
  }

  function select(raw: z.input<typeof ProfileSelectInputSchema>) {
    const { profile, now } = parseInput(ProfileSelectInputSchema, raw);
    const target = resolveManagedProfileOrThrow(profile, dataDir);
    const summary = readProfile(dataDir, target, db => summarizeGoals(db, target.id, now));
    const previousActiveProfileId = getActiveProfile({ dataDir })?.id ?? null;
    const selectedProfile = selectProfile(profile, { dataDir });
    return { status: "selected" as const, selectedProfile, previousActiveProfileId, ...summary };
  }

  function goals(raw: z.input<typeof ProfileGoalsInputSchema> = {}) {
    const { profile, now } = parseInput(ProfileGoalsInputSchema, raw);
    const target = resolveManagedProfileOrThrow(profile, dataDir);
    return { profile: target.id, ...readProfile(dataDir, target, db => summarizeGoals(db, target.id, now)) };
  }

  return { list, current, select, goals };
}

export type ProfileOperations = ReturnType<typeof createProfileOperations>;
