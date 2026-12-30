/**
 * Canonical Learning OS runtime composition root.
 *
 * Owns resolved configuration, managed profile access, tracked operations
 * (including durable intent journal startup reconciliation and shutdown),
 * universal teaching operations, authoritative teaching guidance, and the
 * single async public tool dispatcher. No HTTP loopback or legacy adapters.
 */
import type Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  getGoal,
  getGoalBookmark,
  listGoals,
} from "./db/database.js";
import { goalProgress } from "./progress.js";
import { formatZodValidationIssues, OperationError } from "./errors.js";
import { getWeaknessProjections } from "./kernel/evidence.js";
import { getLearningObjective, getObjectiveProjection, listResumableSessions } from "./kernel/foundation.js";
import {
  buildPublicToolCatalog,
  PUBLIC_FIELD_NAMES,
  PUBLIC_TOOL_SCHEMAS,
  type McpToolDefinition,
  type PublicToolName,
} from "./mcp/catalog.js";
import { createIntentStore } from "./operations/intent-store.js";
import { createOnboardingOperations, expandAreaNames } from "./operations/onboarding.js";
import {
  createProfileOperations,
  readProfile,
  ProfileSelectInputSchema,
  resolveManagedGoalOrThrow,
  resolveManagedProfileOrThrow,
  resolveMutationProfileOrThrow,
  type ProfileOperations,
} from "./operations/profile-operations.js";
import { createRepoCaptureOperations } from "./operations/repo-capture.js";
import {
  createTrackedOperations,
  type TrackedOperations,
  type TrackedOperationsOptions,
} from "./operations/tracked-operations.js";
import { computeRelianceSummary, type TrackedSessionState } from "./operations/tracked-projection.js";
import {
  createUniversalTeachingOperations,
  type UniversalTeachingOperations,
  listReadablePaths,
} from "./operations/universal-teaching.js";
import { resolveSourceRoute } from "./operations/source-routing.js";
import {
  getActiveProfile,
  listProfiles,
  openProfileDatabase,
} from "./profile/index.js";
import type { RevisionNoteScope } from "./revision-notes.js";
import {
  createReposConfigReader,
  PACKAGED_KNOWLEDGE_DIR,
  resolveRuntimeDataDir,
  resolveRuntimeProfileId,
  resolveUniversalTeachingPathsAndLimits,
  type ReposConfig,
} from "./runtime-config.js";
import { createLearnerTools } from "./learner/tools.js";
import { LEARNER_INSTRUCTIONS } from "./learner/catalog.js";
import { resolveRuntimeIdentity } from "./runtime-identity.js";
import {
  describeGoal,
  describeNextStep,
  explainWhyNow,
  findLearningGoal,
  levelHint,
  lastAnswerIn,
  lastLessonOn,
  openExerciseTopics,
  returnsInWords,
  topicNotesFor,
  topicReturnsAt,
} from "./learner-view.js";
import { getDueFirstChecks } from "./scheduler/first-check.js";
import { getDueObjectives } from "./scheduler/index.js";
import { deriveTeachingDecision } from "./teacher-decision.js";
import {
  getTeachingContractSlice,
  getTrackedPhaseGuidance,
  teachingContractSha256,
  teachingContractVersion,
} from "./teacher-guidance.js";
import type { ConfidenceFeedbackDirective } from "./teacher-pedagogy.js";
import { createTeacherKernel, type TeacherKernel } from "./teacher.js";

const PACKAGE_VERSION: string = (() => {
  try {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version?: string };
    return pkg.version ?? "0.1.0";
  } catch {
    return "0.1.0";
  }
})();

export interface RuntimeEvent {
  event: "tool_call" | "journal_recovery";
  tool?: string;
  action?: string | null;
  phase?: string | null;
  errorCode?: string | null;
  ms: number;
  ok: boolean;
  replayed?: boolean;
}

export type Catalog = "legacy" | "learner";
export function catalogSetting(value?: string): Catalog {
  if (!value || value === "legacy") return "legacy";
  if (value === "learner") return value;
  throw new Error("Invalid MCP catalog. Choose legacy or learner.");
}

export interface LearningOsRuntimeOptions {
  catalog?: Catalog;
  dataDir?: string;
  knowledgeRoot?: string;
  reposConfig?: ReposConfig;
  reposConfigPath?: string;
  bindingStorePath?: string;
  coreRevision?: string;
  defaultProfile?: string;
  /** Defer tracked ownership for ad-hoc CLI and stdio sessions. Tracked calls still acquire the guard. */
  deferTrackedStartup?: boolean;
  maxExcerpts?: number;
  maxSourceBytes?: number;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  /** Testing hook only. */
  intentStore?: ReturnType<typeof createIntentStore> | null;
  /** Testing hook only. */
  onOperationBoundary?: TrackedOperationsOptions["onOperationBoundary"];
  /** Safe structured telemetry sink (never receives learner responses, secrets, or source content). */
  onEvent?: (event: RuntimeEvent) => void | Promise<void>;
}

export interface LearningOsRuntime {
  readonly instructions?: string;
  forCatalog(catalog: Catalog): LearningOsRuntime;
  readonly version: string;
  readonly coreRevision: string;
  readonly dataDir: string;
  readonly knowledgeRoot: string;
  readonly contract: { version: string; sha256: string };
  readonly tracked: TrackedOperations;
  readonly universal: UniversalTeachingOperations;
  readonly profiles: ProfileOperations;
  getTools(): McpToolDefinition[];
  callTool(name: string, rawArgs?: unknown): Promise<Record<string, unknown>>;
  close(): void;
}

/** Names the call that saves the learner's work. An agent that loads tools on demand may not know it exists. */
const NEXT_CALL: Partial<Record<TrackedSessionState["phase"], string>> = {
  recommendation: "Write one task and call study_open with state.intentBinding before you teach. Nothing in the lesson or the answers is saved until then, and study_assist and study_respond need the attemptId it returns.",
  awaiting_response: "When the learner answers, call study_respond with action=commit and their exact words, then study_assess. Otherwise the answer is not saved.",
  awaiting_assessment: "Call study_assess for this attempt before you give feedback. The result is not saved until then.",
};

function withTrackedTeaching<T extends { state?: TrackedSessionState | null }>(
  result: T,
  options?: {
    resumed?: boolean;
    clarified?: boolean;
    confidence?: ConfidenceFeedbackDirective;
    reconstructionOutcome?: "completed" | "opted_out";
  },
) {
  const decision = result.state
    ? deriveTeachingDecision(result.state, options?.confidence, options?.reconstructionOutcome)
    : undefined;
  const guidance = getTrackedPhaseGuidance(result.state, {
    clarified: options?.clarified,
    resumeWorkedExample: options?.resumed && decision?.recommendedMove === "fade_worked_example",
  });
  const nextCall = result.state ? NEXT_CALL[result.state.phase] : undefined;
  return {
    ...(nextCall ? { nextCall } : {}),
    ...result,
    ...(guidance ? { teachingGuidance: guidance } : {}),
    ...(decision ? { teachingDecision: decision } : {}),
  };
}

function objectiveOfAttempt(db: Database.Database, attemptId: number | null): string | null {
  if (attemptId === null) return null;
  const row = db.prepare(`SELECT target.objective_id FROM attempts attempt
    JOIN challenge_targets target ON target.challenge_id = attempt.challenge_id AND target.version = attempt.challenge_version
    WHERE attempt.id = ? ORDER BY target.position LIMIT 1`).get(attemptId) as { objective_id: string } | undefined;
  return row?.objective_id ?? null;
}

function conceptOfAttempt(db: Database.Database, attemptId: number | null): string | null {
  const objectiveId = objectiveOfAttempt(db, attemptId);
  return objectiveId === null ? null : getLearningObjective(db, objectiveId)?.concept_id ?? null;
}

function parseNoteScope(scopeKind: string | undefined, scopeId: string | undefined): RevisionNoteScope {
  if (!scopeKind) {
    throw new OperationError("INVALID_ARGUMENT", "scopeKind is required.");
  }
  if (scopeKind === "profile") return { kind: "profile" };
  const trimmed = scopeId?.trim();
  if (!trimmed) {
    throw new OperationError("INVALID_ARGUMENT", "scopeId is required for this scopeKind.");
  }
  switch (scopeKind) {
    case "goal": return { kind: "goal", goalId: trimmed };
    case "concept": return { kind: "concept", conceptId: trimmed };
    case "objective": return { kind: "objective", objectiveId: trimmed };
    case "current_focus": return { kind: "current_focus", goalId: trimmed };
    case "focus_episode": return { kind: "focus_episode", focusEpisodeId: trimmed };
    case "session": {
      const sessionId = Number(trimmed);
      if (!Number.isSafeInteger(sessionId) || sessionId < 1) {
        throw new OperationError("INVALID_ARGUMENT", "scopeId must be a positive integer for scopeKind='session'.");
      }
      return { kind: "session", sessionId };
    }
    default:
      throw new OperationError("INVALID_ARGUMENT", "Unsupported scopeKind.");
  }
}

export function createLearningOsRuntime(options: LearningOsRuntimeOptions = {}): LearningOsRuntime {
  const env = options.env ?? process.env;
  const dataDir = resolveRuntimeDataDir({
    dataDir: options.dataDir,
    env,
    cwd: options.cwd,
  });
  const universalConfig = resolveUniversalTeachingPathsAndLimits({
    knowledgeRoot: options.knowledgeRoot,
    reposConfig: options.reposConfig,
    reposConfigPath: options.reposConfigPath,
    maxExcerpts: options.maxExcerpts,
    maxSourceBytes: options.maxSourceBytes,
    env,
    cwd: options.cwd,
    fallbackKnowledgeRoot: PACKAGED_KNOWLEDGE_DIR,
  });
  const knowledgeRoot = universalConfig.knowledgeRoot;
  const coreRevision = resolveRuntimeIdentity({ explicit: options.coreRevision, env, version: PACKAGE_VERSION, contract: teachingContractSha256 });
  const bindingStorePath = resolve(options.bindingStorePath ?? join(dataDir, "intent-bindings.json"));
  const defaultProfile = resolveRuntimeProfileId(undefined, { defaultProfile: options.defaultProfile, env });
  const emit = (event: RuntimeEvent) => {
    try { void Promise.resolve(options.onEvent?.(event)).catch(() => {}); } catch { /* Telemetry cannot change a durable outcome. */ }
  };

  const reposReader = createReposConfigReader({
    reposConfig: options.reposConfig,
    reposConfigPath: options.reposConfigPath,
    env,
    cwd: options.cwd,
  });

  const universal = createUniversalTeachingOperations({
    knowledgeRoot,
    getReposConfig: () => reposReader.getReposConfig(),
    maxExcerpts: universalConfig.maxExcerpts,
    maxSourceBytes: universalConfig.maxSourceBytes,
  });

  const tracked = createTrackedOperations({
    defaultProfile,
    dataDir,
    knowledgeRoot,
    coreRevision,
    bindingStorePath,
    intentStore: options.intentStore,
    onOperationBoundary: options.onOperationBoundary,
    deferOwnership: options.deferTrackedStartup,
  });

  try {
    if (!options.deferTrackedStartup) tracked.recoverPending(undefined, (operation, error, elapsedMs) => {
      emit?.({
        event: "journal_recovery",
        action: operation.kind,
        errorCode: error ? "JOURNAL_RECOVERY_FAILED" : null,
        ms: elapsedMs,
        ok: !error,
      });
    });
  } catch (error) {
    tracked.close();
    throw error;
  }

  const onboarding = createOnboardingOperations({
    dataDir, knowledgeRoot, beforeApply: tracked.ensureOwnership,
  });
  const rawProfiles = createProfileOperations({ dataDir, knowledgeRoot });
  const capture = createRepoCaptureOperations({
    dataDir,
    knowledgeRoot,
    getReposConfig: () => reposReader.getReposConfig(),
    beforeApply: tracked.ensureOwnership,
    maxSourceBytes: universalConfig.maxSourceBytes,
  });

  let closed = false;
  let cachedCatalogKey: string | null = null;
  let cachedCatalog: McpToolDefinition[] = [];
  const contract = {
    version: teachingContractVersion!,
    sha256: teachingContractSha256,
  };

  function assertOpen(): void {
    if (closed) {
      throw new OperationError("RUNTIME_CLOSED", "Learning OS runtime is closed.");
    }
  }

  const profiles: ProfileOperations = {
    list() {
      assertOpen();
      return rawProfiles.list();
    },
    current(raw) {
      assertOpen();
      return rawProfiles.current(raw);
    },
    select(raw) {
      assertOpen();
      const parsed = ProfileSelectInputSchema.safeParse(raw);
      if (parsed.success) {
        resolveManagedProfileOrThrow(parsed.data.profile, dataDir);
        tracked.ensureOwnership();
      }
      return rawProfiles.select(raw);
    },
    goals(raw) {
      assertOpen();
      return rawProfiles.goals(raw);
    },
  };

  function withProfile<T>(
    profile: string | undefined,
    action: (db: Database.Database, profileId: string, kernel: TeacherKernel) => T,
  ): T {
    let profileId: string;
    let db: Database.Database;
    try {
      profileId = resolveManagedProfileOrThrow(profile ?? defaultProfile, dataDir).id;
      tracked.ensureOwnership();
      db = openProfileDatabase(profileId, { dataDir });
    } catch (error) {
      if (error instanceof OperationError) throw error;
      throw new OperationError("INVALID_ARGUMENT", "Check the selected study profile.");
    }
    try {
      const kernel = createTeacherKernel(db, { knowledgeRoot });
      return action(db, profileId, kernel);
    } finally {
      db.close();
    }
  }

  function withDefaultProfile<T extends { profile?: string }>(args: T): T {
    if (args.profile !== undefined || !defaultProfile) return args;
    return { ...args, profile: defaultProfile };
  }

  /** Adds what the learner should hear: why this now, and what comes next. */
  function withLearnerView<T extends { state?: TrackedSessionState | null }>(result: T, options: { resumed?: boolean; now?: string } = {}) {
    const state = result.state;
    if (!state) return result;
    const now = options.now ?? new Date().toISOString();
    return withProfile(state.profile, (db, profile, kernel) => {
      const conceptId = state.phase === "recommendation" ? state.intent.conceptId
        : state.phase === "feedback_repair" ||
          (state.phase === "awaiting_response" && options.resumed && state.pedagogy?.stage === "worked_example")
          ? conceptOfAttempt(db, state.attemptId) : null;
      const topicNotes = conceptId ? topicNotesFor(db, knowledgeRoot, conceptId) : null;
      const lastLesson = state.phase === "recommendation" ? lastLessonOn(db, state.intent.objectiveId, now) : null;
      const stage = state.phase === "recommendation" || state.phase === "awaiting_response" ? state.pedagogy?.stage : null;
      const learnerLevel = stage === "worked_example" ? levelHint(db, state.goalId,
        state.phase === "recommendation" ? state.intent.objectiveId : objectiveOfAttempt(db, "attemptId" in state ? state.attemptId : null)) : null;
      const goalCode = state.phase === "recommendation" || stage === "worked_example" ? goalCodeFor(db, state.goalId) : null;
      const finished = state.phase === "completion" || state.phase === "no_action" ||
        (state.phase === "pending_attempt" && state.feedback?.nextAction === "complete_feedback");
      const objectiveId = finished ? objectiveOfAttempt(db, state.attemptId) : null;
      return {
        ...result,
        ...(state.phase === "recommendation" ? { whyNow: explainWhyNow(db, state.intent, now) } : {}),
        ...(learnerLevel ? { learnerLevel } : {}),
        ...(goalCode ? { goalCode } : {}),
        ...(lastLesson ? { lastLesson } : {}),
        ...(topicNotes ? { topicNotes } : {}),
        ...(finished ? {
          nextStep: {
            ...(objectiveId ? returnsInWords(topicReturnsAt(db, objectiveId), now) : {}),
            ...describeNextStep(db, kernel.getStudyContinuation({ goalId: state.goalId, oneEpisode: true, now }),
              { profile, goalId: state.goalId, now }),
          },
        } : {}),
      };
    });
  }

  /** The approved repository a goal is about, when its aim names one. */
  function goalCodeFor(db: Database.Database, goalId: string) {
    const goal = getGoal(db, goalId);
    const reposConfig = reposReader.getReposConfig();
    // The learner approved this aim, so a repository name with a matching file name is enough here.
    const route = goal && resolveSourceRoute(reposConfig, goal.target_outcome ?? goal.target ?? goal.name);
    const repo = route?.kind === "registered_repository" ? route.repo : null;
    return repo ? { repo, paths: listReadablePaths(reposConfig, repo), guidance: getTeachingContractSlice("goal_code") } : null;
  }

  /** Links an ad-hoc question to the learner's own goal. Teaching works the same without one. */
  function learningGoalFor(match: { topicId: string; conceptId: string } | null | undefined) {
    if (!match) return null;
    try {
      const profile = resolveManagedProfileOrThrow(defaultProfile, dataDir);
      return readProfile(dataDir, profile, db => findLearningGoal(db, profile.id, match, new Date().toISOString()));
    } catch {
      return null;
    }
  }

  function handleStudyStatus(rawArgs: ReturnType<typeof PUBLIC_TOOL_SCHEMAS.study_status.parse>): Record<string, unknown> {
    const nowMs = rawArgs.now === undefined ? Date.now() : Date.parse(rawArgs.now);
    if (!Number.isFinite(nowMs)) {
      throw new OperationError("INVALID_ARGUMENT", "Use a valid date or timestamp for now.");
    }
    const now = new Date(nowMs).toISOString();
    const profiles = listProfiles({ dataDir });
    const activeProfileId = getActiveProfile({ dataDir })?.id ?? null;
    return withProfile(rawArgs.profile, (db, profileId, kernel) => {
      const goals = listGoals(db);
      const goal = rawArgs.goalId
        ? getGoal(db, resolveManagedGoalOrThrow(db, profileId, rawArgs.goalId))
        : goals.length === 1
          ? goals[0]
          : null;

      if (rawArgs.view === "progress") {
        if (!goal) throw new OperationError("GOAL_SELECTION_REQUIRED", "Select one goalId for a progress report.");
        const progress = db.transaction(() => goalProgress(db, goal, now))();
        return {
          profile: profileId, asOf: now,
          summary: describeGoal(db, goal.id, now),
          lastAnswer: lastAnswerIn(db, goal.id),
          nextStep: describeNextStep(db, kernel.getStudyContinuation({ goalId: goal.id, oneEpisode: true, now }),
            { profile: profileId, goalId: goal.id, now }),
          guidance: [
            ...getTeachingContractSlice("progress_answer"),
            "Speak from summary and nextStep. The progress field is reference data for a specific question. Untested retention is unknown. A due date alone does not show forgetting.",
          ],
          progress,
        };
      }

      const resumable = listResumableSessions(db, goal?.id);
      const bookmarksByGoal = new Map<string, number | null>();
      const parkedSessionFor = (goalId: string): number | null => {
        if (!bookmarksByGoal.has(goalId)) {
          bookmarksByGoal.set(goalId, getGoalBookmark(db, goalId)?.parkedSessionId ?? null);
        }
        return bookmarksByGoal.get(goalId)!;
      };

      const activeObjectives = goal ? kernel.getGoalObjectives(goal.id) : undefined;
      const objectiveIds = activeObjectives?.map(objective => objective.objective_id);
      const membership = objectiveIds && new Set(objectiveIds);
      const inScope = (item: { objectiveId: string }) => !membership || membership.has(item.objectiveId);
      const due = getDueObjectives(db, { asOf: now }).filter(inScope);
      const firstChecks = getDueFirstChecks(db, now).filter(inScope);
      let goalSummary: Record<string, unknown> | null = null;
      const activeWeaknesses: ReturnType<typeof getWeaknessProjections> = [];
      if (goal && activeObjectives) {
        const byReadiness: Record<string, number> = {
          unknown: 0,
          exposed: 0,
          guided: 0,
          independent: 0,
        };
        for (const obj of activeObjectives) {
          const proj = getObjectiveProjection(db, obj.objective_id);
          const key = proj?.readiness ?? "unknown";
          byReadiness[key] = (byReadiness[key] ?? 0) + 1;
          activeWeaknesses.push(...getWeaknessProjections(db, obj.objective_id).filter(w => w.lifecycle !== "resolved"));
        }
        goalSummary = {
          id: goal.id,
          name: goal.name,
          purpose: goal.purpose,
          minutesPerDay: goal.minutes_per_day,
          ...describeGoal(db, goal.id, now),
          totalActiveObjectives: activeObjectives.length,
          byReadiness,
          bookmark: getGoalBookmark(db, goal.id) ?? null,
        };
      }

      return {
        profile: profileId,
        activeProfileId,
        profiles: profiles.map(p => ({ id: p.id, displayName: p.displayName })),
        goal: goalSummary,
        ...(goal === null && goals.length > 1 ? {
          goals: goals.map(({ id, name }) => {
            const { topicsInPlan, lastStudied, readyToCheck } = describeGoal(db, id, now);
            return { goalId: id, name, topicsInPlan, lastStudied, readyToCheck };
          }),
          goalChoice: "This learner has several goals. Name them by their topics, ask which one to look at, then pass its goalId.",
        } : {}),
        openSessions: resumable.map(r => ({
          sessionId: r.session.id,
          goalId: r.session.goal_id,
          mode: r.session.mode,
          phase: r.phase,
          pendingAction: r.pendingAction,
          activeAttemptId: r.activeAttempt?.id ?? null,
          isParked: parkedSessionFor(r.session.goal_id) === r.session.id,
        })),
        ...(goal ? {
          nextStep: describeNextStep(db, kernel.getStudyContinuation({ goalId: goal.id, oneEpisode: true, now }),
            { profile: profileId, goalId: goal.id, now }),
          lastAnswer: lastAnswerIn(db, goal.id),
        } : {}),
        guidance: getTeachingContractSlice("progress_answer"),
        dueCount: due.length + firstChecks.length,
        firstUnaidedChecks: firstChecks.slice(0, 15).map(({ objectiveId, conceptTitle, checkAt }) => ({ objectiveId, conceptTitle, dueAt: checkAt })),
        dueObjectives: due.slice(0, 15).map(item => ({
          objectiveId: item.objectiveId,
          conceptTitle: item.conceptTitle,
          dueAt: item.dueAt,
          lastRating: item.card.last_rating,
        })),
        activeWeaknesses: activeWeaknesses.slice(0, 15),
        reliance: computeRelianceSummary(db, objectiveIds),
        recentRevisionNotes: kernel.listRevisionNotes().slice(0, 10).map(({ id, title, scope, generatedAt, stale }) => ({ id, title, scope, generatedAt, stale })),
      };
    });
  }

  function handleStudyNotes(input: {
    profile?: string;
    action: "evidence_receipt" | "get_context" | "save" | "list" | "get";
    objectiveId?: string;
    noteId?: string;
    scopeKind?: string;
    scopeId?: string;
    markdown?: string;
    title?: string;
    maxInteractions?: number;
  }): Record<string, unknown> {
    const target = input.action === "save"
      ? resolveMutationProfileOrThrow(input.profile, dataDir, defaultProfile).id
      : input.profile;
    return withProfile(target, (db, profileId, kernel) => {
      switch (input.action) {
        case "evidence_receipt": {
          if (!input.objectiveId) throw new OperationError("INVALID_ARGUMENT", "objectiveId is required.");
          return {
            profile: profileId,
            action: "evidence_receipt",
            receipt: kernel.getObjectiveEvidenceReceipt(input.objectiveId),
          };
        }
        case "list":
          return {
            profile: profileId,
            action: "list",
            notes: kernel.listRevisionNotes(),
          };
        case "get": {
          if (!input.noteId) throw new OperationError("INVALID_ARGUMENT", "noteId is required.");
          const note = kernel.getRevisionNote(input.noteId);
          if (!note) throw new OperationError("INVALID_ARGUMENT", `Revision note not found: ${input.noteId}`);
          return {
            profile: profileId,
            action: "get",
            note,
          };
        }
        case "get_context": {
          const scope = parseNoteScope(input.scopeKind, input.scopeId);
          const openExercises = openExerciseTopics(db);
          return {
            profile: profileId,
            action: "get_context",
            ...(openExercises.length ? { openExercises } : {}),
            context: kernel.getRevisionNoteContext({
              scope,
              ...(input.maxInteractions !== undefined ? { maxInteractions: input.maxInteractions } : {}),
            }),
            guidance: getTeachingContractSlice("revision_note"),
          };
        }
        case "save": {
          if (!input.markdown) throw new OperationError("INVALID_ARGUMENT", "markdown is required.");
          const scope = parseNoteScope(input.scopeKind, input.scopeId);
          const context = kernel.getRevisionNoteContext({
            scope,
            ...(input.maxInteractions !== undefined ? { maxInteractions: input.maxInteractions } : {}),
          });
          return {
            profile: profileId,
            action: "save",
            note: kernel.saveRevisionNote({
              context,
              markdown: input.markdown,
              ...(input.title ? { title: input.title } : {}),
            }),
          };
        }
      }
    });
  }

  async function dispatch(name: PublicToolName, rawArgs: unknown): Promise<Record<string, unknown>> {
    const schema = PUBLIC_TOOL_SCHEMAS[name];
    const parsed = schema.safeParse(name === "study_onboard" ? expandAreaNames(rawArgs ?? {}) : rawArgs ?? {});
    if (!parsed.success) {
      if (
        (name === "study_onboard" || name === "study_capture") &&
        typeof rawArgs === "object" &&
        rawArgs !== null &&
        !Array.isArray(rawArgs) &&
        (rawArgs as Record<string, unknown>).action === "confirm" &&
        (rawArgs as Record<string, unknown>).confirmed === undefined &&
        schema.safeParse({ ...(rawArgs as Record<string, unknown>), confirmed: true }).success
      ) {
        throw new OperationError(
          "CONFIRMATION_REQUIRED",
          name === "study_onboard"
            ? "Confirm the current onboarding proposal before provisioning."
            : "Confirm the repository capture before writing it to a profile.",
        );
      }
      const issues = formatZodValidationIssues(parsed.error, rawArgs, PUBLIC_FIELD_NAMES);
      const summary = issues.slice(0, 3).map(issue => `${issue.path}: ${issue.message}`).join(" ");
      throw new OperationError("INVALID_ARGUMENT", `Invalid arguments for ${name}. ${summary}`.trim(), false, { issues: issues.slice(0, 10) });
    }

    switch (name) {
      case "teach_topic": {
        const result = universal.teachTopic(parsed.data) as unknown as Record<string, unknown>;
        const learningGoal = learningGoalFor(result.curriculumMatch as { topicId: string; conceptId: string } | null | undefined);
        if (!learningGoal) return result;
        const directive = result.teachingDirective;
        return {
          ...result, learningGoal,
          ...(Array.isArray(directive) ? { teachingDirective: [...directive, ...getTeachingContractSlice("adhoc_learning_goal")] } : {}),
        };
      }

      case "teach_codebase":
        return (await universal.teachCodebase(parsed.data)) as unknown as Record<string, unknown>;

      case "study_onboard": {
        const data = parsed.data as ReturnType<typeof PUBLIC_TOOL_SCHEMAS.study_onboard.parse>;
        if (data.action === "propose") {
          const { action: _action, ...rest } = data;
          return onboarding.propose(rest) as unknown as Record<string, unknown>;
        }
        const { action: _action, ...rest } = data;
        return onboarding.confirm(rest) as unknown as Record<string, unknown>;
      }

      case "study_profile": {
        const data = parsed.data as ReturnType<typeof PUBLIC_TOOL_SCHEMAS.study_profile.parse>;
        if (data.action === "list") return profiles.list() as unknown as Record<string, unknown>;
        if (data.action === "current") {
          const { action: _action, ...rest } = data;
          return profiles.current(rest) as unknown as Record<string, unknown>;
        }
        if (data.action === "select") {
          return profiles.select({ profile: data.profile, ...(data.now !== undefined ? { now: data.now } : {}) }) as unknown as Record<string, unknown>;
        }
        const { action: _action, ...rest } = data;
        return profiles.goals(withDefaultProfile(rest)) as unknown as Record<string, unknown>;
      }

      case "study_capture": {
        const data = parsed.data as ReturnType<typeof PUBLIC_TOOL_SCHEMAS.study_capture.parse>;
        if (data.action === "list_repos") return capture.listRepos() as unknown as Record<string, unknown>;
        if (data.action === "propose") {
          const { action: _action, ...rest } = data;
          return (await capture.propose(withDefaultProfile(rest))) as unknown as Record<string, unknown>;
        }
        const { action: _action, ...rest } = data;
        return (await capture.confirm(withDefaultProfile(rest))) as unknown as Record<string, unknown>;
      }

      case "study_resume": {
        const args = withDefaultProfile(parsed.data as ReturnType<typeof PUBLIC_TOOL_SCHEMAS.study_resume.parse>);
        const { minutes, deliveryContext, ...rest } = args;
        const result = tracked.resume({
          ...rest,
          ...(minutes !== undefined ? { availableMinutes: minutes } : {}),
          ...(deliveryContext !== undefined ? { mainDeliveryContext: deliveryContext } : {}),
          autoOpenCalibrated: args.autoOpenCalibrated ?? true,
        });
        return withLearnerView(withTrackedTeaching(result, { resumed: true }), { resumed: true, now: args.now });
      }

      case "study_open": {
        const args = withDefaultProfile(parsed.data as ReturnType<typeof PUBLIC_TOOL_SCHEMAS.study_open.parse>);
        const result = tracked.open(args);
        return withLearnerView(withTrackedTeaching(result));
      }

      case "study_respond": {
        const args = parsed.data as ReturnType<typeof PUBLIC_TOOL_SCHEMAS.study_respond.parse>;
        let result: { receipt: Record<string, unknown>; state: TrackedSessionState };
        if (args.action === "commit") {
          result = tracked.commitAnswer({
            ...(args.profile ? { profile: args.profile } : {}),
            ...(args.goalId ? { goalId: args.goalId } : {}),
            attemptId: args.attemptId,
            expectedQuestionSeq: args.expectedQuestionSeq,
            responseText: args.responseText,
            ...(args.splitCompletion ? { splitCompletion: args.splitCompletion } : {}),
          });
        } else if (args.action === "advance_step") {
          result = tracked.advanceStep({
            ...(args.profile ? { profile: args.profile } : {}),
            ...(args.goalId ? { goalId: args.goalId } : {}),
            attemptId: args.attemptId,
            expectedQuestionSeq: args.expectedQuestionSeq,
            responseText: args.responseText,
            nextPromptText: args.nextPromptText,
            ...(args.criterionIndex !== undefined ? { criterionIndex: args.criterionIndex } : {}),
            ...(args.scopeNote ? { scopeNote: args.scopeNote } : {}),
            ...(args.interactionKind ? { interactionKind: args.interactionKind } : {}),
          });
        } else if (args.action === "clarify") {
          result = tracked.clarify({
            ...(args.profile ? { profile: args.profile } : {}),
            ...(args.goalId ? { goalId: args.goalId } : {}),
            attemptId: args.attemptId,
            expectedQuestionSeq: args.expectedQuestionSeq,
            responseText: args.responseText,
            followUpQuestion: args.followUpQuestion,
          });
        } else {
          result = tracked.splitQuestion({
            ...(args.profile ? { profile: args.profile } : {}),
            ...(args.goalId ? { goalId: args.goalId } : {}),
            attemptId: args.attemptId,
            expectedQuestionSeq: args.expectedQuestionSeq,
            promptText: args.promptText,
            scopeNote: args.scopeNote,
            ...(args.criterionIndex !== undefined ? { criterionIndex: args.criterionIndex } : {}),
          });
        }
        return withTrackedTeaching(result, { clarified: args.action === "clarify" });
      }

      case "study_assess": {
        const args = parsed.data as ReturnType<typeof PUBLIC_TOOL_SCHEMAS.study_assess.parse>;
        const result = tracked.assess(args);
        const confidence = result.receipt.confidenceGuidance as ConfidenceFeedbackDirective | undefined;
        return withLearnerView(withTrackedTeaching(result, { confidence }));
      }

      case "study_assist": {
        const args = parsed.data as ReturnType<typeof PUBLIC_TOOL_SCHEMAS.study_assist.parse>;
        let result: { receipt: Record<string, unknown>; state: TrackedSessionState };
        if (args.kind === "teach_first") {
          result = tracked.teachFirst({
            ...(args.profile ? { profile: args.profile } : {}),
            ...(args.goalId ? { goalId: args.goalId } : {}),
            attemptId: args.attemptId,
            requestText: args.requestText ?? "No learner request. The plan starts with this lesson.",
            explanation: args.explanation,
            ...(args.exposureType ? { exposureType: args.exposureType } : {}),
          });
        } else if (args.kind === "hint") {
          result = tracked.recordHint({
            ...(args.profile ? { profile: args.profile } : {}),
            ...(args.goalId ? { goalId: args.goalId } : {}),
            attemptId: args.attemptId,
            level: args.level,
          });
        } else {
          result = tracked.showScaffold({
            ...(args.profile ? { profile: args.profile } : {}),
            ...(args.goalId ? { goalId: args.goalId } : {}),
            attemptId: args.attemptId,
            packId: args.packId,
            stage: args.stage,
          });
        }
        return withTrackedTeaching(result);
      }

      case "study_repair": {
        const args = parsed.data as ReturnType<typeof PUBLIC_TOOL_SCHEMAS.study_repair.parse>;
        const { action, ...input } = args;
        const result = action === "repair" ? tracked.recordRepair(input)
          : action === "reconstruct" ? tracked.recordReconstruction(input)
          : tracked.closeFeedback(input);
        return withLearnerView(withTrackedTeaching(result, {
          reconstructionOutcome: args.action === "reconstruct" ? args.outcome : undefined,
        }));
      }

      case "study_lifecycle": {
        const { action, ...input } = parsed.data as ReturnType<typeof PUBLIC_TOOL_SCHEMAS.study_lifecycle.parse>;
        if (action === "reject") return tracked.reject(input);
        if (action === "revise") return tracked.reviseEvidence(input);
        if (action === "park") {
          const parked = tracked.park(input);
          const { profile, goalId } = parked.receipt;
          const resume = (resumeParked: boolean) => ({ tool: "study_resume" as const, args: { profile, goalId, oneEpisode: true, resumeParked } });
          return { ...parked, nextStep: {
            kind: "parked", why: "This exercise is saved. The learner can stop here, or work on something else now and return to it later.",
            workOnSomethingElse: resume(false), returnToThis: resume(true),
          } };
        }
        const result = action === "unpark" ? tracked.unpark(input) : tracked.abandon(input);
        const { profile, goalId } = result.receipt;
        const now = new Date().toISOString();
        return { ...result, nextStep: withProfile(profile, (db, _profile, kernel) =>
          describeNextStep(db, kernel.getStudyContinuation({ goalId, oneEpisode: true, now }), { profile, goalId, now })) };
      }

      case "study_status":
        return handleStudyStatus(withDefaultProfile(parsed.data as ReturnType<typeof PUBLIC_TOOL_SCHEMAS.study_status.parse>));

      case "study_settings":
        return tracked.updateSettings(parsed.data as ReturnType<typeof PUBLIC_TOOL_SCHEMAS.study_settings.parse>);

      case "study_notes":
        return handleStudyNotes(parsed.data as ReturnType<typeof PUBLIC_TOOL_SCHEMAS.study_notes.parse>);
    }
  }

  const legacy: LearningOsRuntime = {
    forCatalog,
    version: PACKAGE_VERSION,
    coreRevision,
    dataDir,
    knowledgeRoot,
    contract,
    tracked,
    universal,
    profiles,
    getTools() {
      const repos = universal.getConfiguredRepos();
      const key = repos.join("\0");
      if (cachedCatalogKey !== key) {
        cachedCatalog = buildPublicToolCatalog(repos);
        cachedCatalogKey = key;
      }
      return cachedCatalog;
    },
    async callTool(name: string, rawArgs?: unknown): Promise<Record<string, unknown>> {
      if (closed) {
        throw new OperationError("RUNTIME_CLOSED", "Learning OS runtime is closed.");
      }
      if (!Object.hasOwn(PUBLIC_TOOL_SCHEMAS, name)) {
        throw new OperationError("UNKNOWN_TOOL", `Unknown Learning OS tool: ${name}`);
      }
      const started = Date.now();
      const telemetryInput = PUBLIC_TOOL_SCHEMAS[name as PublicToolName].safeParse(rawArgs ?? {});
      const parsedArgs = telemetryInput.success ? telemetryInput.data as Record<string, unknown> : {};
      const action = typeof parsedArgs.action === "string" ? parsedArgs.action
        : typeof parsedArgs.kind === "string" ? parsedArgs.kind : null;
      try {
        const result = await dispatch(name as PublicToolName, rawArgs);
        const phase = typeof (result.state as { phase?: unknown } | undefined)?.phase === "string"
          ? (result.state as { phase: string }).phase
          : typeof result.mode === "string"
            ? result.mode
            : null;
        const receipt = result.receipt as { replayed?: boolean; alreadySubmitted?: boolean } | undefined;
        emit({ event: "tool_call", tool: name, action, phase, errorCode: null, ms: Date.now() - started, ok: true,
          replayed: result.replayed === true || receipt?.replayed === true || receipt?.alreadySubmitted === true });
        return result;
      } catch (error) {
        const errorCode = error instanceof OperationError ? error.code : "INTERNAL_ERROR";
        emit?.({ event: "tool_call", tool: name, action, phase: null, errorCode, ms: Date.now() - started, ok: false });
        throw error;
      }
    },
    close() {
      if (closed) return;
      closed = true;
      tracked.close();
    },
  };
  let learner: LearningOsRuntime | undefined;
  function forCatalog(catalog: Catalog): LearningOsRuntime {
    if (catalog === "legacy") return legacy;
    if (learner) return learner;
    const tools = createLearnerTools({
      dataDir, knowledgeRoot, withProfile, defaultProfile, profiles,
      getRepos: () => universal.getConfiguredRepos(), study: dispatchStudy,
      openedLesson: tracked.openedLesson, hint: tracked.recordHint, split: args => tracked.splitQuestion(args, true),
    });
    function dispatchStudy(name: string, args: Record<string, unknown>) {
      return dispatch(name as PublicToolName, args);
    }
    return learner = {
      ...legacy, instructions: LEARNER_INSTRUCTIONS,
      getTools: tools.getTools,
      async callTool(name, args) {
        if (closed) throw new OperationError("RUNTIME_CLOSED", "Learning OS runtime is closed.");
        const started = Date.now();
        const tool = tools.getTools().some(t => t.name === name) ? name : "unknown";
        try {
          const result = await tools.callTool(name, args);
          const rejected = result.problem !== undefined || result.assessmentSaved === false;
          emit({ event: "tool_call", tool, ms: Date.now() - started, ok: !rejected,
            errorCode: rejected ? "PARTIAL_FAILURE" : null, phase: typeof result.phase === "string" ? result.phase : null });
          return result;
        } catch (error) {
          emit({ event: "tool_call", tool, ms: Date.now() - started, ok: false,
            errorCode: error instanceof OperationError ? error.code : "INTERNAL_ERROR" });
          throw error;
        }
      },
    };
  }
  return forCatalog(options.catalog ?? "legacy");
}
