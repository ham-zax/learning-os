import { statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type Database from "better-sqlite3";
import {
  getActiveGoalStudyFocusEpisode,
  getConcept,
  getGoalObjectives,
  listGoals,
} from "./db/database.js";
import type { Goal, GoalObjective } from "./db/types.js";
import { OperationError } from "./errors.js";
import {
  deriveObjectiveProjection,
  getEffectiveClaimObservations,
  getEffectiveEvidenceEventsByObjective,
} from "./kernel/evidence.js";
import { getLearningObjective, listResumableSessions } from "./kernel/foundation.js";
import { resolveManagedProfileOrThrow } from "./operations/profile-operations.js";
import { computeRelianceSummary } from "./operations/tracked-projection.js";
import { resolveRuntimeDataDir, resolveRuntimeProfileId } from "./runtime-config.js";
import { getObjectiveReviewCard } from "./scheduler/index.js";

interface ProgressOptions {
  dataDir?: string;
  profile?: string;
  goal?: string;
}

function hasPendingWal(path: string): boolean {
  return (statSync(`${path}-wal`, { throwIfNoEntry: false })?.size ?? 0) > 0;
}

function readProfileSnapshot<T>(path: string, read: (db: Database.Database) => T): T {
  const uri = pathToFileURL(path);
  const before = statSync(path, { bigint: true });
  const liveWal = hasPendingWal(path);
  // A plain read-only connection can still create SQLite WAL sidecars. Use
  // read-only shared memory for a live WAL, or read the checkpointed file
  // without sidecars and check that no writer changed it during collection.
  uri.searchParams.set("mode", "ro");
  uri.searchParams.set(liveWal ? "readonly_shm" : "immutable", "1");
  const sqlite = process.getBuiltinModule?.("node:sqlite") as typeof import("node:sqlite") | undefined;
  if (!sqlite) {
    throw new OperationError("PROGRESS_SQLITE_UNAVAILABLE", "Progress commands require Node.js with node:sqlite enabled.");
  }
  const db = new sqlite.DatabaseSync(uri.href, { readOnly: true });
  try {
    db.exec("PRAGMA query_only = ON; PRAGMA temp_store = MEMORY; BEGIN");
    // The canonical readers used here call only prepare/get/all. This
    // connection supplies those operations and opens the store read-only.
    const snapshot = read(db as unknown as Database.Database);
    db.exec("COMMIT");
    if (!liveWal) {
      const after = statSync(path, { bigint: true });
      if (before.ino !== after.ino || before.dev !== after.dev || before.size !== after.size ||
          before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs || hasPendingWal(path)) {
        throw new Error("The learner database changed during collection.");
      }
    }
    return snapshot;
  } finally {
    db.close();
  }
}

function objectiveProgress(db: Database.Database, link: GoalObjective) {
  const objective = getLearningObjective(db, link.objective_id)!;
  const concept = getConcept(db, objective.concept_id)!;
  const projection = deriveObjectiveProjection(db, objective.id);
  const { totalGradableEvidence, cleanIndependentCorrect, assistedOrHinted } =
    computeRelianceSummary(db, objective.id);
  const latestClaims = new Map(
    getEffectiveClaimObservations(db, objective.id).map(item => [item.observation.claim_id, item]),
  );
  const unresolved = [...latestClaims.values()].filter(item => item.observation.disposition === "observed");
  return {
    id: objective.id,
    concept: concept.title,
    capability: objective.capability_id,
    readiness: projection.readiness,
    targetReadiness: link.target_readiness,
    transfer: projection.transfer_state,
    requireTransfer: link.require_transfer,
    delayedRetention: projection.durability_state,
    requireDelayedRetention: link.require_durability,
    dueAt: getObjectiveReviewCard(db, objective.id)?.due_at ?? null,
    assistance: { totalGradableEvidence, cleanIndependentCorrect, assistedOrHinted },
    unresolvedMisconceptions: unresolved.filter(item => item.claimKind === "misconception").length,
    unresolvedErrors: unresolved.filter(item => item.claimKind === "error_claim").length,
    blockingMisconceptions: projection.blocking_misconception_count,
  };
}

export function goalProgress(db: Database.Database, goal: Goal, asOf: string) {
  const focus = getActiveGoalStudyFocusEpisode(db, goal.id);
  const objectives = getGoalObjectives(db, goal.id).map(link => objectiveProgress(db, link));
  const sessions = listResumableSessions(db, goal.id).map(resumed => ({
    id: resumed.session.id,
    mode: resumed.session.mode,
    phase: resumed.phase,
    pendingAction: resumed.pendingAction,
    parked: resumed.session.id === goal.parked_session_id,
    reconstructionRequired: resumed.reconstructionRequired,
    pendingVerificationCount: resumed.unresolvedVerificationAttempts.length,
    pendingAssessmentCount: resumed.unresolvedAssessmentAttempts.length,
  }));
  const retrieval = objectives.flatMap(({ id, concept, capability, dueAt }) => dueAt === null ? [] : [{
    objectiveId: id, concept, capability, dueAt, due: Date.parse(dueAt) <= Date.parse(asOf),
  }]).sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt) || a.objectiveId.localeCompare(b.objectiveId));
  const recentOutcomes = objectives.flatMap(({ id, concept, capability }) =>
    getEffectiveEvidenceEventsByObjective(db, id).slice(-5).map(event => ({
      objectiveId: id, concept, capability, performedAt: event.performed_at, seq: event.seq,
      result: event.result, novelty: event.novelty, hintLevel: event.hint_level,
      retrievalValid: event.retrieval_valid,
    })),
  ).sort((a, b) => b.performedAt.localeCompare(a.performedAt) || b.seq - a.seq).slice(0, 5);
  return {
    id: goal.id,
    name: goal.name,
    purpose: goal.purpose,
    commitment: {
      deadline: goal.deadline,
      confirmedAt: goal.confirmed_at,
      minutesPerDay: goal.minutes_per_day,
      daysPerWeek: goal.days_per_week,
      minutesPerWeek: goal.minutes_per_week,
      focusObjectiveCount: focus?.target_objective_ids.length ?? 0,
      hasBookmarkNote: goal.bookmark_note !== null,
      hasBookmarkedNextMove: goal.bookmark_next_move !== null,
      parkedSessionId: goal.parked_session_id,
    },
    objectives,
    sessions,
    retrieval,
    recentOutcomes,
  };
}

export function collectProgress(options: ProgressOptions = {}) {
  const dataDir = resolveRuntimeDataDir({ dataDir: options.dataDir });
  const asOf = new Date().toISOString();
  const base = { asOf, requestedGoalId: options.goal ?? null };
  let profile;
  try {
    profile = resolveManagedProfileOrThrow(resolveRuntimeProfileId(options.profile), dataDir);
  } catch (error) {
    if (error instanceof OperationError && error.code === "NO_PROFILES" && options.goal === undefined) {
      return { ...base, profile: null, goals: [] };
    }
    if (error instanceof OperationError && error.code === "PROFILE_SELECTION_REQUIRED") {
      throw new Error("No learner profile is selected. Run learning-os profile list and pass --profile <id>.");
    }
    throw error;
  }
  const path = join(dataDir, "profiles", profile.id, "tutor.db");
  let goals;
  try {
    goals = readProfileSnapshot(path, db => {
      const available = listGoals(db);
      const selected = options.goal === undefined ? available : available.filter(goal => goal.id === options.goal);
      if (options.goal !== undefined && selected.length === 0) {
        throw new OperationError("GOAL_NOT_FOUND", "Goal not found. Run learning-os status with the same profile to list goal IDs.");
      }
      return selected.map(goal => goalProgress(db, goal, asOf));
    });
  } catch (error) {
    if (error instanceof OperationError) throw error;
    throw new Error("Could not read a stable profile snapshot. Retry when database writes are idle.", { cause: error });
  }
  return { ...base, profile: { id: profile.id, displayName: profile.displayName }, goals };
}

export type ProgressSnapshot = ReturnType<typeof collectProgress>;
