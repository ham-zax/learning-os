/**
 * SQLite database access for the current Learning OS schema.
 *
 * Fresh databases are created directly at the current schema version. Older
 * persisted schemas are rejected instead of replaying historical migrations.
 */

import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import Database from "better-sqlite3";
import { refreshObjectiveProjections } from "../kernel/evidence.js";
import {
  GoalObjectiveSchema,
  GoalPreparationSchema,
  GoalSchema,
  InteractionInputMode,
  QuestionChunking,
  PracticalWorkPreference,
  SessionSchema,
  StudyFocusEpisodeSchema,
} from "./types.js";
import type {
  Topic,
  Goal,
  Concept,
  Session,
  SyncedGap,
  SyncedSignal,
  Problem,
  DeliveryContext,
  GoalObjective,
  GoalImportance,
  GoalTargetReadiness,
  GoalPreparation,
  StudyFocusEpisode,
  PreparationPurpose,
  PreparationStrategy,
  InitialDiagnosticKind,
} from "./types.js";
import { CURRENT_SCHEMA_SQL, CURRENT_SCHEMA_VERSION } from "./schema.js";

// ─── Database lifecycle ─────────────────────────────────────────────────────

function initializeCurrentSchema(db: Database.Database): void {
  const currentVersion = db.pragma("user_version", { simple: true }) as number;
  if (currentVersion === CURRENT_SCHEMA_VERSION) return;

  const { count } = db
    .prepare(
      `SELECT COUNT(*) AS count
       FROM sqlite_master
       WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`,
    )
    .get() as { count: number };

  if (currentVersion !== 0 || count !== 0) {
    throw new Error(
      `Unsupported learner database schema v${currentVersion}. ` +
        `Learning OS now requires schema v${CURRENT_SCHEMA_VERSION}; recreate or explicitly migrate this profile before opening it.`,
    );
  }

  db.transaction(() => {
    db.exec(CURRENT_SCHEMA_SQL);
    db.pragma(`user_version = ${CURRENT_SCHEMA_VERSION}`);
  })();
}

/** Create or open a database using the single current Learning OS schema. */
export function createDatabase(dbPath: string): Database.Database {
  if (dbPath !== ":memory:") {
    mkdirSync(dirname(dbPath), { recursive: true });
  }

  let db: Database.Database;
  try {
    db = new Database(dbPath);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message.includes("Could not locate the bindings file") || message.includes("better_sqlite3.node")) {
      throw new Error(
        "Learning OS could not load the better-sqlite3 native binding. Reinstall dependencies with lifecycle scripts enabled (run `npm ci` from the repository root).",
      );
    }
    throw err;
  }

  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");

  try {
    initializeCurrentSchema(db);
    refreshObjectiveProjections(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export interface InteractionPreferences {
  inputMode: InteractionInputMode;
  questionChunking: QuestionChunking;
  practicalWork: PracticalWorkPreference;
  source: "default" | "learner_explicit";
  updatedAt: string | null;
}

export interface SetInteractionPreferencesInput {
  inputMode?: InteractionInputMode;
  questionChunking?: QuestionChunking;
  practicalWork?: PracticalWorkPreference;
}

export function getInteractionPreferences(db: Database.Database): InteractionPreferences {
  const row = db
    .prepare(`SELECT input_mode, question_chunking, practical_work, source, updated_at
              FROM interaction_preferences WHERE singleton = 1`)
    .get() as
    | {
        input_mode: InteractionInputMode;
        question_chunking: QuestionChunking;
        practical_work: PracticalWorkPreference;
        source: "learner_explicit";
        updated_at: string;
      }
    | undefined;
  if (!row) {
    return {
      inputMode: "default",
      questionChunking: "default",
      practicalWork: "ask_first",
      source: "default",
      updatedAt: null,
    };
  }
  return {
    inputMode: row.input_mode,
    questionChunking: row.question_chunking,
    practicalWork: row.practical_work,
    source: row.source,
    updatedAt: row.updated_at,
  };
}

export function setInteractionPreferences(
  db: Database.Database,
  input: SetInteractionPreferencesInput,
): InteractionPreferences {
  if (input.inputMode === undefined && input.questionChunking === undefined && input.practicalWork === undefined) {
    throw new Error("At least one interaction preference must be supplied");
  }
  const current = getInteractionPreferences(db);
  const inputMode = input.inputMode === undefined
    ? current.inputMode
    : InteractionInputMode.parse(input.inputMode);
  const questionChunking = input.questionChunking === undefined
    ? current.questionChunking
    : QuestionChunking.parse(input.questionChunking);
  const practicalWork = input.practicalWork === undefined
    ? current.practicalWork
    : PracticalWorkPreference.parse(input.practicalWork);
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO interaction_preferences (singleton, input_mode, question_chunking, practical_work, source, updated_at)
     VALUES (1, ?, ?, ?, 'learner_explicit', ?)
     ON CONFLICT(singleton) DO UPDATE SET
       input_mode = excluded.input_mode,
       question_chunking = excluded.question_chunking,
       practical_work = excluded.practical_work,
       source = excluded.source,
       updated_at = excluded.updated_at`,
  ).run(inputMode, questionChunking, practicalWork, now);
  return getInteractionPreferences(db);
}

export interface PracticalWorkPolicy {
  preference: PracticalWorkPreference;
  source: "session" | "profile" | "default";
}

export function getPracticalWorkPolicy(db: Database.Database, sessionId?: number): PracticalWorkPolicy {
  if (sessionId !== undefined) {
    const session = getSession(db, sessionId);
    if (!session) throw new Error(`Session not found: ${sessionId}`);
    if (session.practical_work !== null) {
      return { preference: session.practical_work, source: "session" };
    }
  }
  const preferences = getInteractionPreferences(db);
  return {
    preference: preferences.practicalWork,
    source: preferences.source === "default" ? "default" : "profile",
  };
}

/** Explicit episode choice; null restores the profile preference. Never learner evidence. */
export function setSessionPracticalWork(
  db: Database.Database,
  sessionId: number,
  preference: PracticalWorkPreference | null,
): PracticalWorkPolicy {
  const parsed = PracticalWorkPreference.nullable().parse(preference);
  if (!getSession(db, sessionId)) throw new Error(`Session not found: ${sessionId}`);
  db.prepare(`UPDATE sessions SET practical_work = ? WHERE id = ?`).run(parsed, sessionId);
  return getPracticalWorkPolicy(db, sessionId);
}

// ─── CRUD: Topics ─────────────────────────────────────────────────────────

export function createTopic(
  db: Database.Database,
  input: { id: string; name: string; goal?: string; deadline?: string },
): Topic {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO topics (id, name, goal, deadline, created_at)
     VALUES (@id, @name, @goal, @deadline, @created_at)`,
  ).run({
    id: input.id,
    name: input.name,
    goal: input.goal ?? null,
    deadline: input.deadline ?? null,
    created_at: now,
  });
  return getTopic(db, input.id)!;
}

export function getTopic(
  db: Database.Database,
  id: string,
): Topic | undefined {
  return db.prepare(`SELECT * FROM topics WHERE id = ?`).get(id) as
    | Topic
    | undefined;
}

export function listTopics(db: Database.Database): Topic[] {
  return db.prepare(`SELECT * FROM topics ORDER BY created_at DESC`).all() as Topic[];
}

export function updateTopic(
  db: Database.Database,
  id: string,
  updates: Partial<Pick<Topic, "name" | "goal" | "deadline">>,
): void {
  const allowed = ["name", "goal", "deadline"] as const;
  const entries = Object.entries(updates).filter(([k]) =>
    (allowed as readonly string[]).includes(k),
  );
  if (entries.length === 0) return;
  const sets = entries.map(([k]) => `${k} = @${k}`).join(", ");
  db.prepare(`UPDATE topics SET ${sets} WHERE id = @id`).run({ id, ...Object.fromEntries(entries) });
}

// ─── CRUD: Goals & Bookmarks ──────────────────────────────────────────────

export interface CreateGoalInput {
  id: string;
  name: string;
  target?: string | null;
  deadline?: string | null;
  purpose?: PreparationPurpose;
  targetRole?: string | null;
  targetOutcome?: string | null;
  minutesPerDay?: number | null;
  daysPerWeek?: number | null;
  minutesPerWeek?: number | null;
  confirmedAt?: string;
}

export interface GoalBookmark {
  goalId: string;
  note: string | null;
  nextMove: string | null;
  parkedSessionId: number | null;
  updatedAt: string | null;
}

export interface SetGoalBookmarkInput {
  note?: string | null;
  nextMove?: string | null;
  parkedSessionId?: number | null;
}

function validateGoalScheduleFields(input: {
  minutesPerDay?: number | null;
  daysPerWeek?: number | null;
  minutesPerWeek?: number | null;
}): void {
  for (const [label, value] of [
    ["minutesPerDay", input.minutesPerDay],
    ["minutesPerWeek", input.minutesPerWeek],
  ] as const) {
    if (value !== undefined && value !== null && (!Number.isInteger(value) || value <= 0)) {
      throw new Error(`${label} must be a positive integer when provided`);
    }
  }
  if (
    input.daysPerWeek !== undefined &&
    input.daysPerWeek !== null &&
    (!Number.isInteger(input.daysPerWeek) || input.daysPerWeek < 1 || input.daysPerWeek > 7)
  ) {
    throw new Error("daysPerWeek must be an integer from 1 to 7 when provided");
  }
}

export function createGoal(
  db: Database.Database,
  input: CreateGoalInput,
): Goal {
  validateGoalScheduleFields(input);
  const now = new Date().toISOString();
  const confirmedAtRaw = input.confirmedAt ?? now;
  const confirmedAt = new Date(confirmedAtRaw);
  if (Number.isNaN(confirmedAt.getTime())) {
    throw new Error(`Invalid goal confirmation time: ${confirmedAtRaw}`);
  }
  db.prepare(
    `INSERT INTO goals (
       id, name, target, deadline, purpose, target_role, target_outcome,
       minutes_per_day, days_per_week, minutes_per_week,
       confirmed_at, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.id,
    input.name,
    input.target ?? null,
    input.deadline ?? null,
    input.purpose ?? "interview",
    input.targetRole ?? null,
    input.targetOutcome ?? null,
    input.minutesPerDay ?? null,
    input.daysPerWeek ?? null,
    input.minutesPerWeek ?? null,
    confirmedAt.toISOString(),
    now,
    now,
  );
  return getGoal(db, input.id)!;
}

export function getGoal(
  db: Database.Database,
  id: string,
): Goal | undefined {
  const row = db.prepare(`SELECT * FROM goals WHERE id = ?`).get(id);
  return row === undefined ? undefined : GoalSchema.parse(row);
}

export function listGoals(db: Database.Database): Goal[] {
  const rows = db.prepare(`SELECT * FROM goals ORDER BY confirmed_at DESC, id`).all();
  return GoalSchema.array().parse(rows);
}

export function resolveGoalIdForTopic(
  db: Database.Database,
  topicId: string,
): string {
  const direct = getGoal(db, topicId);
  if (direct) return direct.id;

  const matchingGoals = db
    .prepare(
      `SELECT DISTINCT membership.goal_id
       FROM goal_objectives membership
       JOIN learning_objectives objective ON objective.id = membership.objective_id
       JOIN concepts concept ON concept.id = objective.concept_id
       WHERE concept.topic_id = ? AND membership.is_active = 1
       ORDER BY membership.goal_id`,
    )
    .all(topicId) as Array<{ goal_id: string }>;
  if (matchingGoals.length === 1) return matchingGoals[0]!.goal_id;
  if (matchingGoals.length > 1) {
    throw new Error(
      `Multiple goals cover topic ${topicId} (${matchingGoals.map((g) => g.goal_id).join(", ")}); specify goalId explicitly.`,
    );
  }

  const allGoals = listGoals(db);
  if (allGoals.length === 1) return allGoals[0]!.id;
  if (allGoals.length > 1) {
    throw new Error(
      `Multiple goals exist (${allGoals.map((g) => g.id).join(", ")}); specify goalId explicitly.`,
    );
  }

  throw new Error(
    `No goal found for topic ${topicId}. Create or onboard a goal first before opening a session.`,
  );
}

export function getGoalBookmark(
  db: Database.Database,
  goalId: string,
): GoalBookmark {
  const goal = getGoal(db, goalId);
  if (!goal) {
    throw new Error(`Goal not found: ${goalId}`);
  }
  return {
    goalId: goal.id,
    note: goal.bookmark_note,
    nextMove: goal.bookmark_next_move,
    parkedSessionId: goal.parked_session_id,
    updatedAt: goal.bookmark_updated_at,
  };
}

export function setGoalBookmark(
  db: Database.Database,
  goalId: string,
  input: SetGoalBookmarkInput,
): GoalBookmark {
  const goal = getGoal(db, goalId);
  if (!goal) {
    throw new Error(`Goal not found: ${goalId}`);
  }
  const nextParkedSessionId =
    input.parkedSessionId !== undefined ? input.parkedSessionId : goal.parked_session_id;
  if (nextParkedSessionId !== null) {
    const session = getSession(db, nextParkedSessionId);
    if (!session) {
      throw new Error(`Parked session not found: ${nextParkedSessionId}`);
    }
    if (session.goal_id !== goalId) {
      throw new Error(`Session ${nextParkedSessionId} does not belong to goal ${goalId}`);
    }
    if (session.phase === "complete") {
      throw new Error(`Cannot park completed session ${nextParkedSessionId}`);
    }
    if (session.reconstruction_status === "required") {
      throw new Error(
        `Cannot park session ${nextParkedSessionId}: learner reconstruction is required`,
      );
    }
    if (session.phase !== "awaiting_response" || session.pending_action !== "collect_response") {
      throw new Error(
        `Cannot park session ${nextParkedSessionId}: only unsubmitted sessions awaiting a response can be parked (current phase=${session.phase}, pending_action=${session.pending_action})`,
      );
    }
    const submittedUnfinished = db
      .prepare(
        `SELECT a.id
         FROM attempts a
         LEFT JOIN challenge_attempt_dispositions d ON d.attempt_id = a.id
         WHERE a.session_id = ? AND a.submitted_at IS NOT NULL AND d.attempt_id IS NULL
         LIMIT 1`,
      )
      .get(nextParkedSessionId) as { id: number } | undefined;
    if (submittedUnfinished) {
      throw new Error(
        `Cannot park session ${nextParkedSessionId}: attempt ${submittedUnfinished.id} is already submitted and must finish verification/assessment`,
      );
    }
    if (session.active_attempt_id !== null) {
      const activeAttempt = db
        .prepare(`SELECT submitted_at FROM attempts WHERE id = ?`)
        .get(session.active_attempt_id) as { submitted_at: string | null } | undefined;
      if (activeAttempt?.submitted_at !== null) {
        throw new Error(
          `Cannot park session ${nextParkedSessionId}: active attempt ${session.active_attempt_id} is already submitted`,
        );
      }
    }
  }
  const nextNote = input.note !== undefined ? (input.note?.trim() || null) : goal.bookmark_note;
  const nextMove =
    input.nextMove !== undefined ? (input.nextMove?.trim() || null) : goal.bookmark_next_move;
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE goals
     SET bookmark_note = ?,
         bookmark_next_move = ?,
         parked_session_id = ?,
         bookmark_updated_at = ?,
         updated_at = ?
     WHERE id = ?`,
  ).run(nextNote, nextMove, nextParkedSessionId, now, now, goalId);
  return getGoalBookmark(db, goalId);
}

export function clearGoalParkedSession(
  db: Database.Database,
  goalId: string,
  sessionId?: number,
): void {
  const now = new Date().toISOString();
  if (sessionId !== undefined) {
    db.prepare(
      `UPDATE goals
       SET parked_session_id = NULL,
           bookmark_updated_at = ?,
           updated_at = ?
       WHERE id = ? AND parked_session_id = ?`,
    ).run(now, now, goalId, sessionId);
  } else {
    db.prepare(
      `UPDATE goals
       SET parked_session_id = NULL,
           bookmark_updated_at = ?,
           updated_at = ?
       WHERE id = ? AND parked_session_id IS NOT NULL`,
    ).run(now, now, goalId);
  }
}

export function getGoalLastSessionAt(db: Database.Database, goalId: string): string | null {
  const row = db
    .prepare(
      `SELECT MAX(COALESCE(ended_at, started_at)) AS last_session
       FROM sessions
       WHERE goal_id = ?`,
    )
    .get(goalId) as { last_session: string | null } | undefined;
  return row?.last_session ?? null;
}

export function getTopicLastSessionAt(db: Database.Database, topicId: string): string | null {
  const row = db
    .prepare(
      `SELECT MAX(COALESCE(session.ended_at, session.started_at)) AS last_session
       FROM sessions session
       JOIN attempts attempt ON attempt.session_id = session.id
       JOIN challenge_targets target
         ON target.challenge_id = attempt.challenge_id
        AND target.version = attempt.challenge_version
       JOIN learning_objectives objective ON objective.id = target.objective_id
       JOIN concepts concept ON concept.id = objective.concept_id
       WHERE concept.topic_id = ?`,
    )
    .get(topicId) as { last_session: string | null } | undefined;
  return row?.last_session ?? null;
}

// ─── CRUD: Goal objectives ─────────────────────────────────────────────────

export interface SetGoalObjectiveInput {
  goalId: string;
  objectiveId: string;
  isActive?: boolean;
  importance?: GoalImportance;
  targetReadiness?: GoalTargetReadiness;
  requireTransfer?: boolean;
  requireDurability?: boolean;
  preparationStrategy?: PreparationStrategy;
  initialDiagnosticKind?: InitialDiagnosticKind;
}

export function setGoalObjective(
  db: Database.Database,
  input: SetGoalObjectiveInput,
): GoalObjective {
  if (!getGoal(db, input.goalId)) {
    throw new Error(`Goal not found: ${input.goalId}`);
  }

  const objectiveExists = db
    .prepare(`SELECT 1 FROM learning_objectives WHERE id = ?`)
    .get(input.objectiveId);
  if (!objectiveExists) {
    throw new Error(`Learning objective not found: ${input.objectiveId}`);
  }

  if (input.isActive === false) {
    const activeFocus = getActiveGoalStudyFocusEpisode(db, input.goalId);
    if (activeFocus?.target_objective_ids.includes(input.objectiveId)) {
      throw new Error(
        `Cannot deactivate study-focus objective ${input.objectiveId}; clear or replace active focus ${activeFocus.id} first`,
      );
    }
  }

  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO goal_objectives (
       goal_id,
       objective_id,
       is_active,
       importance,
       target_readiness,
       require_transfer,
       require_durability,
       preparation_strategy,
       initial_diagnostic_kind,
       created_at,
       updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(goal_id, objective_id) DO UPDATE SET
       is_active = excluded.is_active,
       importance = excluded.importance,
       target_readiness = excluded.target_readiness,
       require_transfer = excluded.require_transfer,
       require_durability = excluded.require_durability,
       preparation_strategy = COALESCE(excluded.preparation_strategy, goal_objectives.preparation_strategy),
       initial_diagnostic_kind = COALESCE(excluded.initial_diagnostic_kind, goal_objectives.initial_diagnostic_kind),
       updated_at = excluded.updated_at`,
  ).run(
    input.goalId,
    input.objectiveId,
    input.isActive === false ? 0 : 1,
    input.importance ?? "important",
    input.targetReadiness ?? "independent",
    input.requireTransfer ? 1 : 0,
    input.requireDurability ? 1 : 0,
    input.preparationStrategy ?? null,
    input.initialDiagnosticKind ?? null,
    now,
    now,
  );

  return getGoalObjective(db, input.goalId, input.objectiveId)!;
}

export function getGoalObjective(
  db: Database.Database,
  goalId: string,
  objectiveId: string,
): GoalObjective | undefined {
  const row = db
    .prepare(`SELECT * FROM goal_objectives WHERE goal_id = ? AND objective_id = ?`)
    .get(goalId, objectiveId);
  return row === undefined ? undefined : GoalObjectiveSchema.parse(row);
}

/** Most important first, then in the order the plan added them. */
export function getGoalObjectives(
  db: Database.Database,
  goalId: string,
  options: { includeInactive?: boolean } = {},
): GoalObjective[] {
  const rows = options.includeInactive
    ? db
        .prepare(
          `SELECT * FROM goal_objectives
           WHERE goal_id = ?
           ORDER BY CASE importance WHEN 'core' THEN 0 WHEN 'important' THEN 1 ELSE 2 END,
                    rowid`,
        )
        .all(goalId)
    : db
        .prepare(
          `SELECT * FROM goal_objectives
           WHERE goal_id = ? AND is_active = 1
           ORDER BY CASE importance WHEN 'core' THEN 0 WHEN 'important' THEN 1 ELSE 2 END,
                    rowid`,
        )
        .all(goalId);
  return GoalObjectiveSchema.array().parse(rows);
}

export interface SetGoalPreparationInput {
  goalId: string;
  name?: string;
  target?: string | null;
  deadline?: string | null;
  purpose: PreparationPurpose;
  targetRole?: string | null;
  targetOutcome?: string | null;
  minutesPerDay?: number | null;
  daysPerWeek?: number | null;
  minutesPerWeek?: number | null;
  confirmedAt: string;
}

export function setGoalPreparation(
  db: Database.Database,
  input: SetGoalPreparationInput,
): GoalPreparation {
  const existingGoal = getGoal(db, input.goalId);
  const existingTopic = existingGoal ? undefined : getTopic(db, input.goalId);
  if (!existingGoal && !existingTopic && !input.name) {
    throw new Error(`Goal not found: ${input.goalId}`);
  }
  const confirmedAt = new Date(input.confirmedAt);
  if (Number.isNaN(confirmedAt.getTime())) {
    throw new Error(`Invalid onboarding confirmation time: ${input.confirmedAt}`);
  }
  validateGoalScheduleFields(input);
  const now = new Date().toISOString();
  const name = input.name ?? existingGoal?.name ?? existingTopic?.name ?? input.goalId;
  const target =
    input.target !== undefined
      ? input.target
      : existingGoal?.target ?? existingTopic?.goal ?? null;
  const deadline =
    input.deadline !== undefined
      ? input.deadline
      : existingGoal?.deadline ?? existingTopic?.deadline ?? null;
  db.prepare(
    `INSERT INTO goals (
       id,
       name,
       target,
       deadline,
       purpose,
       target_role,
       target_outcome,
       minutes_per_day,
       days_per_week,
       minutes_per_week,
       confirmed_at,
       created_at,
       updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name,
       target = excluded.target,
       deadline = excluded.deadline,
       purpose = excluded.purpose,
       target_role = excluded.target_role,
       target_outcome = excluded.target_outcome,
       minutes_per_day = excluded.minutes_per_day,
       days_per_week = excluded.days_per_week,
       minutes_per_week = excluded.minutes_per_week,
       confirmed_at = excluded.confirmed_at,
       updated_at = excluded.updated_at`,
  ).run(
    input.goalId,
    name,
    target,
    deadline,
    input.purpose,
    input.targetRole ?? null,
    input.targetOutcome ?? null,
    input.minutesPerDay ?? null,
    input.daysPerWeek ?? null,
    input.minutesPerWeek ?? null,
    confirmedAt.toISOString(),
    now,
    now,
  );
  return getGoalPreparation(db, input.goalId)!;
}

export function getGoalPreparation(
  db: Database.Database,
  goalId: string,
): GoalPreparation | undefined {
  const goal = getGoal(db, goalId);
  if (!goal) return undefined;
  return GoalPreparationSchema.parse({
    goal_id: goal.id,
    purpose: goal.purpose,
    target_role: goal.target_role,
    target_outcome: goal.target_outcome,
    minutes_per_day: goal.minutes_per_day,
    days_per_week: goal.days_per_week,
    minutes_per_week: goal.minutes_per_week,
    confirmed_at: goal.confirmed_at,
    created_at: goal.created_at,
    updated_at: goal.updated_at,
  });
}

export interface SetGoalStudyFocusInput {
  goalId: string;
  label?: string | null;
  objectiveIds: readonly string[];
}

export function getStudyFocusEpisode(
  db: Database.Database,
  episodeId: string,
): StudyFocusEpisode | undefined {
  const row = db.prepare(`SELECT * FROM study_focus_episodes WHERE id = ?`).get(episodeId);
  return row === undefined ? undefined : StudyFocusEpisodeSchema.parse(row);
}

export function getActiveGoalStudyFocusEpisode(
  db: Database.Database,
  goalId: string,
): StudyFocusEpisode | undefined {
  const row = db
    .prepare(
      `SELECT * FROM study_focus_episodes
       WHERE goal_id = ? AND closed_at IS NULL
       ORDER BY opened_at DESC, id DESC
       LIMIT 1`,
    )
    .get(goalId);
  return row === undefined ? undefined : StudyFocusEpisodeSchema.parse(row);
}

export function listGoalStudyFocusEpisodes(
  db: Database.Database,
  goalId: string,
): StudyFocusEpisode[] {
  return StudyFocusEpisodeSchema.array().parse(
    db
      .prepare(
        `SELECT * FROM study_focus_episodes
         WHERE goal_id = ?
         ORDER BY opened_at DESC, id DESC`,
      )
      .all(goalId),
  );
}

function sameIds(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const rightSet = new Set(right);
  return left.every((value) => rightSet.has(value));
}

function resolveGoalStudyFocusObjectiveClosure(
  db: Database.Database,
  goalId: string,
  focusObjectiveIds: readonly string[],
  prerequisiteCapabilityId = "explain",
): string[] {
  const objectiveIds = [...new Set(focusObjectiveIds)];
  if (objectiveIds.length === 0) {
    throw new Error("Study focus requires at least one active goal objective");
  }
  const activeObjectiveIds = new Set(
    getGoalObjectives(db, goalId).map((objective) => objective.objective_id),
  );
  for (const objectiveId of objectiveIds) {
    if (!activeObjectiveIds.has(objectiveId)) {
      throw new Error(`Study focus objective is not active for goal ${goalId}: ${objectiveId}`);
    }
  }

  const result = [...objectiveIds];
  const resultSet = new Set(result);
  const visitedConcepts = new Set<string>();
  const queue: string[] = [];
  const objectiveConcept = db.prepare(`SELECT concept_id FROM learning_objectives WHERE id = ?`);
  for (const objectiveId of objectiveIds) {
    const row = objectiveConcept.get(objectiveId) as { concept_id: string } | undefined;
    if (row) queue.push(row.concept_id);
  }

  const conceptPrerequisites = db.prepare(`SELECT prerequisites FROM concepts WHERE id = ?`);
  const prerequisiteObjective = db.prepare(
    `SELECT id FROM learning_objectives WHERE concept_id = ? AND capability_id = ?`,
  );
  while (queue.length > 0) {
    const conceptId = queue.shift()!;
    if (visitedConcepts.has(conceptId)) continue;
    visitedConcepts.add(conceptId);
    const row = conceptPrerequisites.get(conceptId) as { prerequisites: string } | undefined;
    if (!row) continue;
    const prerequisites = JSON.parse(row.prerequisites) as unknown;
    if (!Array.isArray(prerequisites) || prerequisites.some((value) => typeof value !== "string")) {
      throw new Error(`Concept ${conceptId} has invalid prerequisites`);
    }
    for (const prerequisiteConceptId of prerequisites) {
      const objective = prerequisiteObjective.get(
        prerequisiteConceptId,
        prerequisiteCapabilityId,
      ) as { id: string } | undefined;
      if (objective) {
        const membership = getGoalObjective(db, goalId, objective.id);
        if (membership && !membership.is_active) continue;
        if (!resultSet.has(objective.id)) {
          resultSet.add(objective.id);
          result.push(objective.id);
        }
      }
      queue.push(prerequisiteConceptId);
    }
  }
  return result;
}

export function setGoalStudyFocus(
  db: Database.Database,
  input: SetGoalStudyFocusInput,
): StudyFocusEpisode {
  if (!getGoalPreparation(db, input.goalId)) {
    throw new Error(`Goal preparation not found: ${input.goalId}`);
  }
  const objectiveIds = [...new Set(input.objectiveIds)];
  const resolvedObjectiveIds = resolveGoalStudyFocusObjectiveClosure(
    db,
    input.goalId,
    objectiveIds,
  );
  const label = input.label?.trim() || null;

  return db.transaction(() => {
    const activeEpisode = getActiveGoalStudyFocusEpisode(db, input.goalId);
    if (
      activeEpisode &&
      activeEpisode.label === label &&
      sameIds(activeEpisode.target_objective_ids, objectiveIds)
    ) {
      return activeEpisode;
    }

    const now = new Date().toISOString();
    if (activeEpisode) {
      db.prepare(
        `UPDATE study_focus_episodes SET closed_at = ? WHERE id = ? AND closed_at IS NULL`,
      ).run(now, activeEpisode.id);
    }

    const id = `focus-${randomUUID()}`;
    db.prepare(
      `INSERT INTO study_focus_episodes (
         id, goal_id, label, target_objective_ids, resolved_objective_ids,
         opened_at, closed_at
       ) VALUES (?, ?, ?, ?, ?, ?, NULL)`,
    ).run(
      id,
      input.goalId,
      label,
      JSON.stringify(objectiveIds),
      JSON.stringify(resolvedObjectiveIds),
      now,
    );
    return getStudyFocusEpisode(db, id)!;
  })();
}

export function clearGoalStudyFocus(
  db: Database.Database,
  goalId: string,
): StudyFocusEpisode | undefined {
  if (!getGoalPreparation(db, goalId)) {
    throw new Error(`Goal preparation not found: ${goalId}`);
  }
  return db.transaction(() => {
    const activeEpisode = getActiveGoalStudyFocusEpisode(db, goalId);
    if (!activeEpisode) return undefined;
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE study_focus_episodes SET closed_at = ? WHERE id = ? AND closed_at IS NULL`,
    ).run(now, activeEpisode.id);
    return getStudyFocusEpisode(db, activeEpisode.id)!;
  })();
}

// ─── CRUD: Concepts ───────────────────────────────────────────────────────

export function createConcept(
  db: Database.Database,
  input: {
    id: string;
    topicId: string;
    title: string;
    difficulty?: number;
    prerequisites?: string[];
    tags?: string[];
    source?: string;
    sourceId?: string;
  },
): Concept {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO concepts (id, topic_id, title, difficulty, prerequisites, tags, source, source_id, created_at)
     VALUES (@id, @topic_id, @title, @difficulty, @prerequisites, @tags, @source, @source_id, @created_at)`,
  ).run({
    id: input.id,
    topic_id: input.topicId,
    title: input.title,
    difficulty: input.difficulty ?? 1,
    prerequisites: JSON.stringify(input.prerequisites ?? []),
    tags: JSON.stringify(input.tags ?? []),
    source: input.source ?? null,
    source_id: input.sourceId ?? null,
    created_at: now,
  });
  return getConcept(db, input.id)!;
}

/**
 * Parse JSON fields in a concept row.
 * SQLite stores JSON arrays as TEXT, so we need to parse them.
 */
function parseConcept(row: any): Concept {
  if (!row) return row;
  return {
    ...row,
    prerequisites: typeof row.prerequisites === 'string' ? JSON.parse(row.prerequisites) : row.prerequisites ?? [],
    tags: typeof row.tags === 'string' ? JSON.parse(row.tags) : row.tags ?? [],
  };
}

export function getConcept(
  db: Database.Database,
  id: string,
): Concept | undefined {
  const row = db.prepare(`SELECT * FROM concepts WHERE id = ?`).get(id);
  return parseConcept(row) as Concept | undefined;
}

export function getConceptsByTopic(
  db: Database.Database,
  topicId: string,
): Concept[] {
  const rows = db
    .prepare(`SELECT * FROM concepts WHERE topic_id = ? ORDER BY created_at`)
    .all(topicId);
  return rows.map(parseConcept) as Concept[];
}

export function updateConcept(
  db: Database.Database,
  id: string,
  updates: Partial<
    Pick<
      Concept,
      | "title"
      | "difficulty"
      | "prerequisites"
      | "tags"
      | "file_path"
      | "source"
      | "source_id"
    >
  >,
): void {
  const allowed = [
    "title",
    "difficulty",
    "prerequisites",
    "tags",
    "file_path",
    "source",
    "source_id",
  ] as const;
  const entries = Object.entries(updates).filter(([k]) =>
    (allowed as readonly string[]).includes(k),
  );
  if (entries.length === 0) return;
  const serialised = entries.map(([k, v]) => {
    if ((k === "prerequisites" || k === "tags") && Array.isArray(v)) {
      return [k, JSON.stringify(v)];
    }
    return [k, v];
  });
  const sets = serialised.map(([k]) => `${k} = @${k}`).join(", ");
  db.prepare(`UPDATE concepts SET ${sets} WHERE id = @id`).run({
    id,
    ...Object.fromEntries(serialised),
  });
}

// ─── CRUD: Sessions ───────────────────────────────────────────────────────

export function createSession(
  db: Database.Database,
  input: { goalId?: string; topicId?: string; mode: DeliveryContext; practicalWork?: PracticalWorkPreference },
): Session {
  const resolvedGoalId = input.goalId ?? input.topicId;
  if (!resolvedGoalId) {
    throw new Error("createSession requires goalId");
  }
  // Validate shell/agent inputs before any durable write, including untyped callers.
  SessionSchema.pick({ goal_id: true, mode: true, practical_work: true }).parse({
    goal_id: resolvedGoalId,
    mode: input.mode,
    practical_work: input.practicalWork === undefined ? null : input.practicalWork,
  });
  if (!getGoal(db, resolvedGoalId)) {
    throw new Error(`Goal not found: ${resolvedGoalId}`);
  }
  const practicalWork = input.practicalWork === undefined
    ? null : PracticalWorkPreference.parse(input.practicalWork);
  const requiredRepair = db
    .prepare(
      `SELECT id
       FROM sessions
       WHERE goal_id = ?
         AND phase = 'feedback'
         AND pending_action = 'present_feedback'
         AND reconstruction_status = 'required'
       ORDER BY COALESCE(started_at, '') DESC, id DESC
       LIMIT 1`,
    )
    .get(resolvedGoalId) as { id: number } | undefined;
  if (requiredRepair) {
    throw new Error(
      `Session ${requiredRepair.id} requires learner reconstruction or explicit opt-out before another session can start`,
    );
  }

  const now = new Date().toISOString();
  const info = db
    .prepare(
      `INSERT INTO sessions (goal_id, mode, started_at, practical_work)
       VALUES (@goal_id, @mode, @started_at, @practical_work)`,
    )
    .run({
      goal_id: resolvedGoalId,
      mode: input.mode,
      started_at: now,
      practical_work: practicalWork,
    });
  return getSession(db, Number(info.lastInsertRowid))!;
}

export function getSession(
  db: Database.Database,
  id: number,
): Session | undefined {
  const row = db.prepare(`SELECT * FROM sessions WHERE id = ?`).get(id);
  return row === undefined ? undefined : SessionSchema.parse(row);
}

export function updateSession(
  db: Database.Database,
  id: number,
  updates: { endedAt?: string },
): void {
  if (updates.endedAt === undefined) return;
  db.prepare(`UPDATE sessions SET ended_at = ? WHERE id = ?`).run(updates.endedAt, id);
}

// ─── CRUD: Synced Gaps ────────────────────────────────────────────────────

export function upsertGap(
  db: Database.Database,
  input: { jobId: string; skill: string; frequency?: number; source?: string },
): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO synced_gaps (job_id, skill, frequency, source, synced_at)
     VALUES (@job_id, @skill, @frequency, @source, @synced_at)
     ON CONFLICT(job_id, skill) DO UPDATE SET
       frequency = excluded.frequency,
       source = excluded.source,
       synced_at = excluded.synced_at`,
  ).run({
    job_id: input.jobId,
    skill: input.skill,
    frequency: input.frequency ?? 1,
    source: input.source ?? "job-hunter",
    synced_at: now,
  });
}

export function getGaps(
  db: Database.Database,
  jobId?: string,
): SyncedGap[] {
  if (jobId) {
    return db
      .prepare(`SELECT * FROM synced_gaps WHERE job_id = ? ORDER BY skill`)
      .all(jobId) as SyncedGap[];
  }
  return db.prepare(`SELECT * FROM synced_gaps ORDER BY job_id, skill`).all() as SyncedGap[];
}

// ─── CRUD: Synced Signals ─────────────────────────────────────────────────

export function upsertSignal(
  db: Database.Database,
  input: {
    sourceId: string;
    title: string;
    url?: string;
    score?: number;
    source?: string;
  },
): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO synced_signals (source_id, title, url, score, source, synced_at)
     VALUES (@source_id, @title, @url, @score, @source, @synced_at)
     ON CONFLICT(source_id, source) DO UPDATE SET
       title = excluded.title,
       url = excluded.url,
       score = excluded.score,
       synced_at = excluded.synced_at`,
  ).run({
    source_id: input.sourceId,
    title: input.title,
    url: input.url ?? null,
    score: input.score ?? null,
    source: input.source ?? "ai-feeds",
    synced_at: now,
  });
}

export function getSignals(
  db: Database.Database,
  minScore?: number,
): SyncedSignal[] {
  if (minScore !== undefined) {
    return db
      .prepare(
        `SELECT * FROM synced_signals WHERE score >= ? ORDER BY score DESC`,
      )
      .all(minScore) as SyncedSignal[];
  }
  return db
    .prepare(`SELECT * FROM synced_signals ORDER BY score DESC`)
    .all() as SyncedSignal[];
}

// ─── CRUD: Problems ───────────────────────────────────────────────────────

export function createProblem(
  db: Database.Database,
  input: {
    id: string;
    type: string;
    title: string;
    description: string;
    difficulty?: number;
    tags?: string[];
    testCases?: Record<string, unknown>[];
    rubric?: string;
    conceptId?: string;
    source?: string;
    externalId?: string;
  },
): Problem {
  db.prepare(
    `INSERT INTO problems (id, type, title, description, difficulty, tags, test_cases, rubric, concept_id, source, external_id)
     VALUES (@id, @type, @title, @description, @difficulty, @tags, @test_cases, @rubric, @concept_id, @source, @external_id)`,
  ).run({
    id: input.id,
    type: input.type,
    title: input.title,
    description: input.description,
    difficulty: input.difficulty ?? 1,
    tags: JSON.stringify(input.tags ?? []),
    test_cases: JSON.stringify(input.testCases ?? []),
    rubric: input.rubric ?? null,
    concept_id: input.conceptId ?? null,
    source: input.source ?? null,
    external_id: input.externalId ?? null,
  });
  return getProblem(db, input.id)!;
}

export function getProblem(
  db: Database.Database,
  id: string,
): Problem | undefined {
  return db.prepare(`SELECT * FROM problems WHERE id = ?`).get(id) as
    | Problem
    | undefined;
}

export function getProblemsByConcept(
  db: Database.Database,
  conceptId: string,
): Problem[] {
  return db
    .prepare(`SELECT * FROM problems WHERE concept_id = ? ORDER BY difficulty`)
    .all(conceptId) as Problem[];
}
