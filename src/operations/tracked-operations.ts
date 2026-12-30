/**
 * One managed-profile operation authority for the entire tracked study
 * lifecycle: recommendation, challenge authoring, rejection, answer commitment,
 * assessment (with idempotent retry & conflict rejection), step progression,
 * clarification, assistance/scaffolds/exposure, repair/reconstruction,
 * feedback completion, evidence revision, parking/abandonment, and settings.
 *
 * No transport, tool names, or JSON-RPC. The kernel owns learner evidence;
 * the journal owns durable open/reject intent receipts; tracked-projection
 * owns the single phase-safe response representation.
 */
import type Database from "better-sqlite3";
import { existsSync } from "node:fs";
import { z } from "zod";
import {
  clearGoalStudyFocus,
  getGoal,
  getInteractionPreferences,
  getPracticalWorkPolicy,
  getSession,
  setGoalStudyFocus,
  setInteractionPreferences,
  setSessionPracticalWork,
} from "../db/database.js";
import {
  AuthoredCriterionIdSchema,
  ChallengeDefectScope,
  ChallengeRejectionReason,
  DeliveryContext,
  EvidenceEventSchema,
  EvidenceResult,
  EvidenceRevisionAction,
  ObjectiveAssessmentResultSchema,
  PracticalWorkPreference,
  TaskIdentitySchema,
  type Attempt,
  type ChallengeSpec,
  type ChallengeSpecInput,
} from "../db/types.js";
import { OperationError } from "../errors.js";
import {
  getClaim,
  getClaimObservationsForEvidence,
  getEffectiveClaimObservations,
  resolveObjectiveClaimObservations,
} from "../kernel/evidence.js";
import { describeAssessment, getSessionFeedback, recordAttemptConfidence } from "../kernel/feedback.js";
import {
  commitAttemptResponse,
  getAttempt,
  getChallengeAttemptDisposition,
  persistActiveTime,
  resumeSession,
} from "../kernel/foundation.js";
import {
  advanceAttemptSubquestion,
  allowsDesignInterviewProbe,
  answerAttemptSubquestion,
  getAttemptSubquestions,
  getSessionQuestionPresentation,
} from "../kernel/questions.js";
import { findCalibratedPredictionCase } from "../knowledge/challenge-calibration.js";
import { listProfiles, openProfileDatabase } from "../profile/index.js";
import { ChallengeIntentSchema, type ChallengeIntent } from "../selection/types.js";
import { deriveConfidenceFeedbackDirective } from "../teacher-pedagogy.js";
import { teachingContractSha256 as DEFAULT_TEACHING_CONTRACT_SHA256 } from "../teacher-guidance.js";
import { createTeacherKernel, type TeacherKernel } from "../teacher.js";
import {
  computeStepProgress,
  matchedScaffolds,
  openCalibratedEpisode,
  openStudyEpisode,
  safeStepProgress,
} from "./episode.js";
import { isIntentOperationCommitted } from "./intent-recovery.js";
import { resolveManagedGoalOrThrow, resolveManagedProfileOrThrow, resolveMutationProfileOrThrow } from "./profile-operations.js";
import {
  createIntentStore,
  hashPayload,
  type IntentBinding,
  type JournalOperation,
  type OperationInput,
} from "./intent-store.js";
import {
  assessmentBasisForChallenge,
  challengeNeedsVerification,
  computeRelianceSummary,
  projectAttemptState,
  projectSessionState,
  withRepositoryCaptureContext,
  resolveVerificationOutput,
  type TrackedSessionState,
} from "./tracked-projection.js";

const INTERVIEW_MODES = new Set<string>(["interview", "mock"]);
const text = z.string().refine(value => value.trim().length > 0);
const positive = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const nonNegative = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const scope = { profile: text.optional(), goalId: text.optional() };
const sessionScope = { ...scope, sessionId: positive.optional(), attemptId: positive.optional() };

const resumeSchema = z.object({
  ...scope,
  now: text.optional(),
  availableMinutes: positive.optional(),
  oneEpisode: z.boolean().optional(),
  resumeParked: z.boolean().optional(),
  practicalWork: PracticalWorkPreference.optional(),
  retestEligibleWeaknessKeys: z.array(text).optional(),
  mainDeliveryContext: DeliveryContext.optional(),
  transferDeliveryContext: DeliveryContext.optional(),
  autoOpenCalibrated: z.boolean().optional(),
}).strict();

const criterionSchema = z.object({
  id: AuthoredCriterionIdSchema,
  description: text.transform(value => value.trim()),
  claimIds: z.array(text.transform(value => value.trim())).optional(),
}).strict();

const openSchema = z.object({
  ...scope,
  intentBinding: text.transform(value => value.trim()),
  promptText: text.transform(value => value.trim()),
  contextText: text.transform(value => value.trim()).optional(),
  taskIdentity: TaskIdentitySchema.optional(),
  criteria: z.array(criterionSchema).min(1).max(5).refine(items => new Set(items.map(item => item.id)).size === items.length),
  minutes: positive.optional(),
}).strict();

const rejectSchema = z.object({
  ...sessionScope,
  attemptId: positive,
  reason: ChallengeRejectionReason,
  defectScope: ChallengeDefectScope,
  detail: text.transform(value => value.trim()),
  expectedQuestionSeq: positive.optional(),
}).strict();

const clearSchema = z.object(scope).strict();

const commitAnswerSchema = z.object({
  ...scope,
  attemptId: positive,
  responseText: text,
  expectedQuestionSeq: positive,
  splitCompletion: z.enum(["combined_answer_complete", "learner_ended_partial"]).optional(),
}).strict();

const claimObservationInputSchema = z.object({
  claimId: text.transform(v => v.trim()),
  criterionId: text.transform(v => v.trim()),
  disposition: z.enum(["observed", "cleared"]),
  description: text.transform(v => v.trim()).optional(),
  correctionStrategy: text.transform(v => v.trim()).optional(),
}).strict();

const objectiveGradeInputSchema = z.object({
  objectiveId: text.transform(v => v.trim()),
  result: EvidenceResult,
  rationale: text.transform(v => v.trim()).optional(),
}).strict();

const assessSchema = z.object({
  ...scope,
  attemptId: positive,
  metCriterionIds: z.array(text.transform(v => v.trim())),
  result: EvidenceResult.optional(),
  objectiveGrades: z.array(objectiveGradeInputSchema).min(1).optional(),
  rationale: text.transform(v => v.trim()).optional(),
  claimObservations: z.array(claimObservationInputSchema).optional(),
  learnerConfidence: z.enum(["low", "medium", "high"]).optional(),
  responseText: text.optional(),
  closeIfComplete: z.boolean().optional(),
  activeTimeSeconds: nonNegative.optional(),
}).strict();

const clarifySchema = z.object({
  ...scope,
  attemptId: positive,
  responseText: text,
  followUpQuestion: text.transform(v => v.trim()),
  expectedQuestionSeq: positive,
}).strict();

const splitQuestionSchema = z.object({
  ...scope,
  attemptId: positive,
  promptText: text.transform(v => v.trim()),
  scopeNote: text.transform(v => v.trim()),
  expectedQuestionSeq: positive,
  criterionIndex: nonNegative.optional(),
}).strict();

const advanceStepSchema = z.object({
  ...scope,
  attemptId: positive,
  responseText: text,
  nextPromptText: text.transform(v => v.trim()),
  expectedQuestionSeq: positive,
  criterionIndex: nonNegative.optional(),
  scopeNote: text.transform(v => v.trim()).optional(),
  interactionKind: z.enum(["design_probe"]).optional(),
}).strict();

const teachFirstSchema = z.object({
  ...scope,
  attemptId: positive,
  requestText: text,
  explanation: text,
  exposureType: z.enum(["worked_example_shown", "explanation_shown", "answer_revealed", "solution_walkthrough"]).optional(),
}).strict();

const recordHintSchema = z.object({
  ...scope,
  attemptId: positive,
  level: z.number().int().min(1).max(5),
}).strict();

const showScaffoldSchema = z.object({
  ...scope,
  attemptId: positive,
  packId: text.transform(v => v.trim()),
  stage: z.enum(["worked_example", "completion"]),
}).strict();

const recordRepairSchema = z.object({
  ...sessionScope,
  activeTimeSeconds: nonNegative.optional(),
  attemptId: positive,
  explanation: text,
  reconstructionQuestion: text.optional(),
}).strict();

const recordReconstructionSchema = z.object({
  ...sessionScope,
  activeTimeSeconds: nonNegative.optional(),
  attemptId: positive,
  outcome: z.enum(["completed", "opted_out"]),
  responseText: z.string().optional(),
}).strict();

const closeFeedbackSchema = z.object({
  ...sessionScope,
  activeTimeSeconds: nonNegative.optional(),
}).strict().refine(input => input.sessionId !== undefined || input.attemptId !== undefined);

const reviseEvidenceSchema = z.object({
  ...sessionScope,
  evidenceEventId: text.transform(v => v.trim()),
  revisionAction: EvidenceRevisionAction,
  reason: text.transform(v => v.trim()),
  correctedObjectiveResult: ObjectiveAssessmentResultSchema.optional(),
}).strict();

const parkSchema = z.object({
  ...sessionScope,
  note: text.optional(),
  nextMove: text.optional(),
}).strict();

const unparkSchema = z.object({
  ...sessionScope,
  note: text.optional(),
  nextMove: text.optional(),
}).strict();

const abandonSchema = z.object(sessionScope).strict();

const updateSettingsSchema = z.object({
  ...scope,
  scope: z.enum(["profile", "session"]).optional(),
  sessionId: positive.optional(),
  clearSessionPracticalWork: z.boolean().optional(),
  questionChunking: z.enum(["default", "atomic"]).optional(),
  practicalWork: PracticalWorkPreference.optional(),
  inputMode: z.enum(["default", "speech_to_text"]).optional(),
  focusObjectiveIds: z.array(text.transform(v => v.trim())).min(1).optional(),
  focusLabel: text.transform(v => v.trim()).optional(),
  clearFocus: z.boolean().optional(),
}).strict();

const workSchema = z.object({ preference: PracticalWorkPreference, source: z.enum(["session", "profile", "default", "request"]) });
const effectiveSchema = z.object({
  practicalWork: workSchema.optional(),
  minutes: positive.optional(),
  resumeParked: z.boolean().optional(),
}).passthrough();
const anchorSchema = z.object({
  state: text,
  rejectedAttemptId: positive.nullable(),
  rejectedSessionId: positive.nullable().optional(),
  focusHash: text.optional(),
  maxSessionId: z.number().int().nonnegative().optional(),
  maxEvidenceSeq: z.number().int().nonnegative().optional(),
  maxRevisionSeq: z.number().int().nonnegative().optional(),
}).passthrough();

/** Next step for codes that are otherwise raised without an explanation. */
const DEFAULT_RECOVERY: Record<string, string> = {
  STALE_INTENT: "The plan changed since this recommendation. Call study_resume again and use its new intentBinding.",
  BINDING_CONFLICT: "This recommendation already opened a different task. Call study_resume to continue the saved one.",
  INTENT_MISMATCH: "Call study_resume again, then pass its intentBinding, profile and goalId unchanged.",
  ATTEMPT_MISMATCH: "Call study_resume and use the attemptId, profile and goalId it returns.",
  INVALID_PHASE: "Call study_resume to see what this exercise is waiting for.",
};

function fail(code: string, message?: string, details?: Record<string, unknown>): never {
  const recovery = DEFAULT_RECOVERY[code];
  throw new OperationError(code, message ?? code, false, recovery ? { recovery, ...details } : details);
}

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) fail("INVALID_ARGUMENT");
  return result.data;
}

function bindingState(binding: IntentBinding) {
  const intent = ChallengeIntentSchema.safeParse(binding.intent);
  const effective = effectiveSchema.safeParse(binding.effective);
  const anchor = anchorSchema.safeParse(binding.anchor);
  if (!intent.success || !effective.success || !anchor.success || intent.data.goalId !== binding.goalId) fail("STALE_INTENT");
  return { intent: intent.data, effective: effective.data, anchor: anchor.data };
}

function activeClaims(db: Database.Database, intent: ChallengeIntent) {
  const latest = new Map<string, string>();
  for (const { observation } of getEffectiveClaimObservations(db, intent.objectiveId)) {
    latest.set(observation.claim_id, observation.disposition);
  }
  return [...latest].flatMap(([claimId, disposition]) => {
    if (disposition !== "observed") return [];
    const claim = getClaim(db, claimId);
    return claim ? [{ claimId, description: claim.description, kind: claim.kind }] : [];
  });
}

function focusRows(db: Database.Database, goalId: string) {
  return db.prepare("SELECT * FROM study_focus_episodes WHERE goal_id = ? ORDER BY id").all(goalId);
}

function maxSequence(db: Database.Database, table: "evidence_events" | "evidence_revisions") {
  return (db.prepare(`SELECT COALESCE(MAX(seq), 0) AS seq FROM ${table}`).get() as { seq: number }).seq;
}

function bindingAnchor(db: Database.Database, kernel: TeacherKernel, goalId: string, rejectedAttemptId: number | null = null, rejectedSessionId: number | null = null) {
  const focus = focusRows(db, goalId);
  const sessions = db.prepare("SELECT * FROM sessions WHERE goal_id = ? ORDER BY id").all(goalId) as { id: number }[];
  const maxSessionId = sessions.reduce((max, row) => Math.max(max, row.id ?? 0), 0);
  const evidenceSeq = maxSequence(db, "evidence_events");
  const revisionSeq = maxSequence(db, "evidence_revisions");
  return {
    rejectedAttemptId, rejectedSessionId, focusHash: hashPayload(focus),
    maxSessionId, maxEvidenceSeq: evidenceSeq, maxRevisionSeq: revisionSeq,
    state: hashPayload({
      bookmark: kernel.getGoalBookmark(goalId), goal: getGoal(db, goalId), objectives: kernel.getGoalObjectives(goalId),
      focus, preferences: getInteractionPreferences(db), sessions, evidence: { seq: evidenceSeq }, revisions: { seq: revisionSeq },
    }),
  };
}

function assertContinuationAllowsOpen(kernel: TeacherKernel, goalId: string, resumeParked?: boolean) {
  const continuation = kernel.getStudyContinuation({ goalId, resumeParked: resumeParked === true });
  if (continuation.kind === "resume") fail("CONTINUATION_BLOCKED", "Continuation is blocked by an active session.", {
    reason: continuation.reason, sessionId: continuation.commitment.sessionId,
  });
}

function assertCoachingAllowed(mode: string, code = "COACHING_DEFERRED") {
  if (INTERVIEW_MODES.has(mode)) {
    fail(code, "Coaching is deferred during interview and mock sessions.", {
      deliveryContext: mode,
      recovery: "Offer neutral restatement of the frozen prompt now. Offer a switch to practice mode if the learner wants guided help.",
    });
  }
}

/** An explicit target must never fall back to another open or parked session. */
function resolveSessionTarget(
  db: Database.Database,
  input: { sessionId?: number; attemptId?: number; goalId?: string },
) {
  const { attemptId, goalId } = input;
  const sessionId = input.sessionId ?? (attemptId !== undefined ? getAttempt(db, attemptId)?.session_id : null);
  if (sessionId == null) {
    if (attemptId !== undefined) fail("ATTEMPT_MISMATCH", "The requested attempt has no session.");
    return null;
  }
  const session = getSession(db, sessionId);
  if (attemptId !== undefined && session?.active_attempt_id !== attemptId) {
    fail("ATTEMPT_MISMATCH", "The requested attempt is not active in this session.");
  }
  if (!session || (goalId !== undefined && session.goal_id !== goalId)) {
    fail("SESSION_MISMATCH", "The requested session does not match the goal.");
  }
  if (session.phase === "complete") fail("INVALID_PHASE", "This session is no longer active.");
  return session;
}

function resolveActiveAttemptContext(
  db: Database.Database,
  kernel: TeacherKernel,
  attemptId: number,
  goalId?: string,
  sessionId?: number,
) {
  const attempt = getAttempt(db, attemptId);
  if (!attempt || attempt.session_id === null || (sessionId !== undefined && sessionId !== attempt.session_id)) {
    fail("ATTEMPT_MISMATCH", "The requested attempt is not active.");
  }
  const session = getSession(db, attempt.session_id);
  if (!session || (goalId !== undefined && session.goal_id !== goalId)) {
    fail("ATTEMPT_MISMATCH", "The requested attempt does not match the goal or session.");
  }
  if (session.phase === "complete") {
    fail("INVALID_PHASE", "This session is no longer active.");
  }
  const resumed = resumeSession(db, session.id);
  if (resumed.activeAttempt?.id !== attemptId) {
    fail("ATTEMPT_MISMATCH", "The requested attempt is not the active attempt in its session.");
  }
  if (attempt.challenge_id === null || attempt.challenge_version === null) {
    fail("INVALID_PHASE", "Active attempt has no frozen challenge.");
  }
  const challenge = kernel.getChallenge(attempt.challenge_id, attempt.challenge_version);
  if (!challenge) {
    fail("INVALID_PHASE", "Frozen challenge not found for active attempt.");
  }
  const feedback = getSessionFeedback(db, session.id);
  const presentation = getSessionQuestionPresentation(db, session.id);
  return { attempt, session, resumed, challenge, feedback, presentation };
}

function committedResponseForAttempt(
  db: Database.Database,
  attempt: Attempt,
  feedback: ReturnType<typeof getSessionFeedback>,
  presentation: ReturnType<typeof getSessionQuestionPresentation>,
): string | null {
  if (attempt.submitted_at !== null) return attempt.response_text;
  if (feedback.nextAction === "collect_response" && presentation.kind === "answered" && presentation.purpose === "response") {
    const answered = getAttemptSubquestions(db, attempt.id).find(q => q.seq === presentation.seq);
    return answered?.response_text ?? null;
  }
  return null;
}

function rejectionRecovery(db: Database.Database, attempt: Attempt) {
  if (attempt.submitted_at === null) return {
    action: "abandon_unsubmitted",
    message: "No authoring contract is available. Abandon the unsubmitted attempt without recording mastery evidence.",
  };
  const evidence = db.prepare(`
    SELECT (SELECT r.action FROM evidence_revisions r WHERE r.evidence_event_id = e.id ORDER BY r.seq DESC LIMIT 1) AS revision
    FROM evidence_events e WHERE e.attempt_id = ?
  `).all(attempt.id) as { revision: string | null }[];
  if (!evidence.length || evidence.some(row => row.revision !== "invalidate")) return {
    action: "finish_assessment_or_feedback",
    message: "No authoring contract is available. Finish the saved assessment or feedback before opening fresh work.",
  };
  return { action: "revise_evidence", message: "The saved evidence is invalidated. Revise it or request an explicit repair handoff." };
}

function canonicalizeAssessmentObjectives(
  objectives: Array<{
    objectiveId: string;
    result: string;
    rationale: string;
    criteriaMet: string[];
    criteriaUnmet: string[];
    claimObservations?: Array<{ claimId: string; criterionId: string; disposition: string }>;
  }>,
) {
  return [...objectives]
    .sort((a, b) => a.objectiveId.localeCompare(b.objectiveId))
    .map(item => ({
      objectiveId: item.objectiveId,
      result: item.result,
      rationale: item.rationale.trim(),
      criteriaMet: [...item.criteriaMet].sort(),
      criteriaUnmet: [...item.criteriaUnmet].sort(),
      claimObservations: [...(item.claimObservations ?? [])]
        .map(obs => ({ claimId: obs.claimId, criterionId: obs.criterionId, disposition: obs.disposition }))
        .sort((a, b) =>
          a.claimId.localeCompare(b.claimId) ||
          a.criterionId.localeCompare(b.criterionId) ||
          a.disposition.localeCompare(b.disposition)),
    }));
}

function normalizeAssessmentRequest(
  input: z.infer<typeof assessSchema>,
  challenge: ChallengeSpec,
) {
  const criteria = challenge.rubric.criteria;
  const objectiveIds = challenge.targets.map(t => t.objectiveId);
  let rawGrades = input.objectiveGrades;
  if (rawGrades === undefined && objectiveIds.length === 1) {
    if (input.result === undefined) {
      fail("INVALID_ARGUMENT", "Provide result or objectiveGrades.");
    }
    rawGrades = [{ objectiveId: objectiveIds[0]!, result: input.result, rationale: input.rationale }];
  } else if (input.result !== undefined || !rawGrades || rawGrades.length !== objectiveIds.length) {
    fail("INVALID_ARGUMENT", "Provide objectiveGrades for every objective and omit result.");
  }

  const byObjective = new Map<string, { objectiveId: string; result: z.infer<typeof EvidenceResult>; rationale: string }>();
  for (const entry of rawGrades) {
    const rationale = (entry.rationale ?? input.rationale)?.trim();
    if (!rationale || !objectiveIds.includes(entry.objectiveId) || byObjective.has(entry.objectiveId)) {
      fail("INVALID_ARGUMENT", "Provide one valid result and rationale for each frozen objective.");
    }
    byObjective.set(entry.objectiveId, {
      objectiveId: entry.objectiveId,
      result: entry.result,
      rationale,
    });
  }
  const grades = objectiveIds.map(id => byObjective.get(id)!);

  const validCriterionIds = new Set(criteria.map(c => c.id));
  const metSet = new Set<string>();
  for (const id of input.metCriterionIds) {
    if (!validCriterionIds.has(id)) {
      fail("INVALID_ARGUMENT", "metCriterionIds contains an unknown criterion.");
    }
    metSet.add(id);
  }

  const observations = (input.claimObservations ?? []).map(obs => {
    if (!validCriterionIds.has(obs.criterionId)) {
      fail("INVALID_ARGUMENT", "claimObservations[].criterionId is not in the frozen rubric criteria.");
    }
    return obs;
  });

  const objectiveResults = grades.map(grade => {
    const scoped = criteria.filter(c => c.objectiveId === grade.objectiveId);
    const criteriaMet = scoped.filter(c => metSet.has(c.id)).map(c => c.id);
    const claims = observations.filter(obs => scoped.some(c => c.id === obs.criterionId));
    if (grade.result === "ungradable" && (criteriaMet.length > 0 || claims.length > 0)) {
      fail("INVALID_ARGUMENT", "Omit met criteria and claim observations for ungradable objectives.");
    }
    return {
      ...grade,
      criteriaMet,
      criteriaUnmet: grade.result === "ungradable"
        ? []
        : scoped.filter(c => !metSet.has(c.id)).map(c => c.id),
      ...(claims.length > 0 ? { claimObservations: claims } : {}),
    };
  });

  return { grades, objectiveResults };
}

type OpenOperation = Extract<OperationInput, { kind: "open" }>;
type RejectOperation = Extract<OperationInput, { kind: "reject" }>;

export interface TrackedOperationsOptions {
  defaultProfile?: string;
  dataDir: string;
  knowledgeRoot: string;
  coreRevision: string;
  bindingStorePath: string;
  teachingContractSha256?: string;
  deferOwnership?: boolean;
  /** Injection only for disposable failure/expiry probes. */
  intentStore?: ReturnType<typeof createIntentStore> | null;
  onOperationBoundary?: (kind: "open" | "reject", stage: "journal_prepared" | "core_committed" | "journal_completed") => void;
}

export function createTrackedOperations({
  defaultProfile,
  dataDir,
  knowledgeRoot,
  coreRevision,
  bindingStorePath,
  teachingContractSha256 = DEFAULT_TEACHING_CONTRACT_SHA256,
  intentStore,
  deferOwnership = false,
  onOperationBoundary = () => {},
}: TrackedOperationsOptions) {
  let ownedStore = intentStore ?? undefined;
  let closed = false;

  function hasExistingState() {
    return existsSync(bindingStorePath) || existsSync(`${bindingStorePath}.lock`) ||
      existsSync(`${bindingStorePath}.guard.db`) || listProfiles({ dataDir }).length > 0;
  }

  function acquireStore() {
    if (closed) fail("RUNTIME_CLOSED", "Tracked operations are closed.");
    try {
      return ownedStore ??= createIntentStore({ path: bindingStorePath, coreRevision, teachingContractSha256 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "INTENT_STORE_LOCKED") {
        throw new OperationError("INTENT_STORE_LOCKED", "The intent journal is already owned by another runtime.", true, {
          recovery: "Use the connected HTTP server for tracked work. Use learning-os doctor, status, report, or store info for read-only inspection.",
        });
      }
      throw error;
    }
  }

  // Hosted writers recover on startup. Ad-hoc sessions acquire and recover
  // the same exclusive guard when their first tracked operation begins.
  if (!ownedStore && !deferOwnership && hasExistingState()) acquireStore();

  function journal() {
    if (closed) fail("RUNTIME_CLOSED", "Tracked operations are closed.");
    if (ownedStore) return ownedStore;
    const acquired = acquireStore();
    try {
      recoverPending();
      return acquired;
    } catch (error) {
      acquired.close();
      ownedStore = undefined;
      throw error;
    }
  }

  const contractMatches = (binding: IntentBinding) =>
    binding.coreRevision === coreRevision &&
    binding.contractVersion === journal().contractVersion &&
    (intentStore ? binding.teachingContractSha256 === undefined || binding.teachingContractSha256 === teachingContractSha256 : binding.teachingContractSha256 === teachingContractSha256);

  function profileOperation<T>(
    profile: string | undefined,
    write: boolean,
    action: (db: Database.Database, selected: string, kernel: TeacherKernel) => T,
  ): T {
    let db: Database.Database;
    let selected: string;
    try {
      selected = resolveMutationProfileOrThrow(profile, dataDir, defaultProfile).id;
      journal();
      db = openProfileDatabase(selected, { dataDir });
    } catch (error) {
      if (error instanceof OperationError) throw error;
      return fail("INVALID_ARGUMENT");
    }
    try {
      const kernel = createTeacherKernel(db, { knowledgeRoot });
      if (write) db.pragma("synchronous = FULL");
      const transaction = db.transaction(() => action(db, selected, kernel));
      return write ? transaction.immediate() : transaction.deferred();
    } finally {
      db.close();
    }
  }

  function reconcile(operation: JournalOperation | null) {
    if (!operation || operation.completed) return operation?.receipt ?? null;
    const committed = profileOperation(operation.profile, false, db => isIntentOperationCommitted(db, operation));
    if (!committed) {
      journal().abort(operation.operationId);
      return null;
    }
    journal().complete(operation);
    return operation.receipt;
  }

  function recoverPending(
    profile?: string,
    observe?: (operation: JournalOperation, error: unknown | null, elapsedMs: number) => void,
  ) {
    if (closed) fail("RUNTIME_CLOSED", "Tracked operations are closed.");
    if (!ownedStore && !hasExistingState()) return;
    for (const operation of acquireStore().pendingOperations()) {
      if (profile !== undefined && operation.profile !== profile) continue;
      const started = Date.now();
      try {
        reconcile(operation);
      } catch (error) {
        observe?.(operation, error, Date.now() - started);
        throw error;
      }
      observe?.(operation, null, Date.now() - started);
    }
  }

  function prepare<T extends OperationInput>(operation: T): T {
    journal().prepare(operation);
    onOperationBoundary(operation.kind, "journal_prepared");
    return operation;
  }

  function complete(operation: OperationInput) {
    onOperationBoundary(operation.kind, "core_committed");
    journal().complete(operation);
    onOperationBoundary(operation.kind, "journal_completed");
  }

  function openResult(operation: OpenOperation, intent: ChallengeIntent, replayed: boolean) {
    const { receipt } = operation;
    return profileOperation(receipt.profile, false, (db, _profile, kernel) => {
      const challenge = kernel.getChallenge(receipt.challengeId, receipt.challengeVersion);
      if (!challenge) fail("VALIDATION_FAILED");
      const state = projectSessionState(db, kernel, {
        profile: receipt.profile,
        sessionId: receipt.sessionId,
        knowledgeRoot,
        expectedAttemptId: receipt.attemptId,
      });
      return {
        receipt: {
          operationId: operation.operationId,
          profile: receipt.profile,
          goalId: intent.goalId,
          sessionId: receipt.sessionId,
          attemptId: receipt.attemptId,
          challengeId: receipt.challengeId,
          challengeVersion: receipt.challengeVersion,
          publicPrompt: challenge.publicPrompt,
        },
        state,
        replayed,
      };
    });
  }

  function open(raw: unknown) {
    const input = parse(openSchema, raw);
    if (!ownedStore && !hasExistingState()) fail("INTENT_MISMATCH");
    const store = journal();
    const binding = store.peek(input.intentBinding);
    if (!binding || (input.profile !== undefined && input.profile !== binding.profile) ||
        (input.goalId !== undefined && input.goalId !== binding.goalId)) fail("INTENT_MISMATCH");
    if (!contractMatches(binding)) fail("STALE_INTENT");
    const { intent, effective, anchor } = bindingState(binding);
    const criteria = input.criteria.map(({ id, description, claimIds }) => ({ id, description, ...(claimIds?.length ? { claimIds } : {}) }));
    const payloadHash = hashPayload({ promptText: input.promptText, contextText: input.contextText ?? null, criteria, taskIdentity: input.taskIdentity ?? null, minutes: input.minutes ?? null });
    const { operationId, existing, blocked } = store.openOperationFor(binding);
    if (blocked) fail("BINDING_CONFLICT");
    const previous = reconcile(existing);
    if (previous) {
      if (!existing || existing.kind !== "open" || existing.payloadHash !== payloadHash) fail("BINDING_CONFLICT");
      return openResult(existing, intent, true);
    }
    if (store.isExpired(binding)) fail("STALE_INTENT", "Intent binding expired.", { reason: "expired" });

    const challengeId = `authored:${intent.conceptId}:${operationId.slice(0, 24)}`;
    const preference = effective.practicalWork?.preference ?? "ask_first";
    const publicPrompt = input.contextText && !input.contextText.includes(input.promptText)
      ? `${input.contextText}\n\n${input.promptText}` : input.promptText;
    const challengeSpec: ChallengeSpecInput = {
      id: challengeId, version: 1, publicPrompt, taskForm: intent.taskForm, deliveryContext: intent.deliveryContext,
      taskIdentity: input.taskIdentity ?? { familyId: `unproven:${hashPayload(intent.objectiveId)}` },
      timeBudgetMinutes: input.minutes ?? effective.minutes,
      targets: [{ objectiveId: intent.objectiveId, novelty: intent.novelty, criterionIds: criteria.map(item => item.id) }],
      rubric: { id: `${challengeId}-rubric`, version: 1, criteria: criteria.map(item => ({
        id: item.id, objectiveId: intent.objectiveId, required: true, description: item.description, claimIds: item.claimIds ?? [],
      })) },
      verification: { required: false, basis: "frozen_rubric" }, gradingBasis: "frozen_rubric",
    };

    const operation = profileOperation(binding.profile, true, (db, profile, kernel) => {
      assertContinuationAllowsOpen(kernel, intent.goalId, effective.resumeParked);
      if ((anchor.rejectedAttemptId !== null && !getChallengeAttemptDisposition(db, anchor.rejectedAttemptId)) ||
          anchor.state !== bindingAnchor(db, kernel, intent.goalId, anchor.rejectedAttemptId).state) fail("STALE_INTENT");
      if (preference === "conversation_only" && (challengeSpec.taskForm === "implementation" || challengeSpec.verification.required)) fail("PRACTICAL_WORK_DEFERRED", "Practical work is deferred for this session.", {
        preference, recovery: "Ask the learner to change the practical-work choice, or author a discussion-only challenge. Zero writes occurred.",
      });
      const { challenge, session, attempt } = openStudyEpisode(db, kernel, {
        challenge: challengeSpec, intent, practicalWork: preference, promptText: input.promptText, contextText: input.contextText,
      });
      const receipt: OpenOperation["receipt"] = {
        profile, goalId: intent.goalId, sessionId: session.id, attemptId: attempt.id, challengeId: challenge.id, challengeVersion: challenge.version,
        publicPrompt,
      };
      return prepare<OpenOperation>({ operationId, kind: "open", profile, bindingId: binding.bindingId, payloadHash, receipt });
    });
    complete(operation);
    return openResult(operation, intent, false);
  }

  function reject(raw: unknown) {
    const input = parse(rejectSchema, raw);
    const { attemptId, reason, defectScope, detail, expectedQuestionSeq, goalId } = input;
    const profile = profileOperation(input.profile, false, (_db, selected) => selected);
    const payloadHash = hashPayload([attemptId, reason, defectScope, detail, expectedQuestionSeq, goalId]);
    const store = journal();
    const { operationId, existing } = store.operationFor("reject", profile, attemptId);
    const previous = reconcile(existing);
    if (previous) {
      if (!existing || existing.kind !== "reject" || existing.payloadHash !== payloadHash ||
          (input.sessionId !== undefined && existing.receipt.sessionId !== input.sessionId)) fail("ATTEMPT_MISMATCH");
      return { receipt: { ...existing.receipt, operationId }, replayed: true };
    }
    const operation = profileOperation(profile, true, (db, selected, kernel) => {
      const attempt = getAttempt(db, attemptId);
      const session = attempt?.session_id != null ? getSession(db, attempt.session_id) : undefined;
      if (!attempt || !session || session.active_attempt_id !== attemptId ||
          (input.sessionId !== undefined && input.sessionId !== session.id) ||
          (goalId !== undefined && goalId !== session.goal_id)) fail("ATTEMPT_MISMATCH");
      if (attempt.submitted_at === null && expectedQuestionSeq !== undefined) {
        const presentation = getSessionQuestionPresentation(db, session.id);
        if (presentation.kind !== "question" || presentation.seq !== expectedQuestionSeq) fail("STALE_ATTEMPT", "Question sequence is stale.", { currentQuestionSeq: "seq" in presentation ? presentation.seq : null });
      }
      const contract = attempt.challenge_id === null || attempt.challenge_version === null ? null : kernel.getChallengeAuthoringContract(attempt.challenge_id, attempt.challenge_version);
      if (!contract) fail("MISSING_AUTHORING_CONTRACT", "Missing authoring contract.", { attemptId, submitted: attempt.submitted_at !== null, recovery: rejectionRecovery(db, attempt) });
      if (attempt.submitted_at !== null && reason === "fails_selected_weakness") fail("REJECTION_REFUSED", "Cannot reject submitted attempt for fails_selected_weakness.", { reason, recovery: "Finish the submitted assessment and leave the weakness unresolved." });

      const practicalWork = kernel.getPracticalWorkPolicy(session.id);
      const result = kernel.rejectActiveChallengeAttempt(session.id, {
        reason, defectScope, detail, expectedAttemptId: attemptId,
        ...(attempt.submitted_at === null && expectedQuestionSeq !== undefined ? { expectedQuestionSeq } : {}),
      });
      const remaining = resumeSession(db, session.id);
      if (remaining.unresolvedVerificationAttempts.length || remaining.unresolvedAssessmentAttempts.length) kernel.finishSessionInteraction(session.id);
      const after = getSession(db, session.id)!;
      const intent = result.replacementIntent;
      const replacement = store.makeBinding({
        source: "replacement", profile: selected, goalId: session.goal_id, intent,
        effective: { practicalWork, deliveryContext: intent.deliveryContext, oneEpisode: true },
        anchor: bindingAnchor(db, kernel, session.goal_id, attemptId, session.id),
      });
      return prepare<RejectOperation>({
        operationId, kind: "reject", profile: selected, payloadHash, replacement,
        receipt: {
          profile: selected, goalId: session.goal_id, attemptId, sessionId: session.id, disposition: result.disposition,
          rejectedChallenge: result.rejectedChallenge, invalidatedEvidenceIds: result.invalidatedEvidenceIds,
          replacementIntent: intent, activeClaims: activeClaims(db, intent), intentBinding: replacement.bindingId,
          session: { id: after.id, phase: after.phase, active_attempt_id: after.active_attempt_id },
          practicalWork, availableScaffolds: matchedScaffolds(kernel, intent), pedagogy: kernel.getPedagogyRecommendation(intent),
        },
      });
    });
    complete(operation);
    return { receipt: { ...operation.receipt, operationId }, replayed: false };
  }

  function clearReplacement(raw: unknown) {
    const input = parse(clearSchema, raw);
    const target = profileOperation(input.profile, false, (db, profile) => ({
      profile,
      goalId: resolveManagedGoalOrThrow(db, profile, input.goalId),
    }));
    recoverPending(target.profile);
    return { ...target, ...journal().clearReplacement(target.profile, target.goalId) };
  }

  function replacementVerdict(db: Database.Database, kernel: TeacherKernel, binding: IntentBinding, goalId: string, requestedPracticalWork?: z.infer<typeof PracticalWorkPreference>) {
    const stale = (reason: string) => ({ status: "stale" as const, reason });
    if (!contractMatches(binding)) return stale("contract_changed");
    const { intent, effective, anchor } = bindingState(binding);
    const rejectedAttemptId = anchor.rejectedAttemptId;
    const rejectedSessionId = anchor.rejectedSessionId ?? null;
    if (rejectedAttemptId === null || !getChallengeAttemptDisposition(db, rejectedAttemptId)) return stale("missing_disposition");
    if (!getGoal(db, goalId)) return stale("goal_removed");
    if (!kernel.getGoalObjectives(goalId).some(obj => obj.objective_id === intent.objectiveId)) return stale("objective_removed");
    if (anchor.focusHash && hashPayload(focusRows(db, goalId)) !== anchor.focusHash) return stale("focus_changed");
    if (anchor.maxSessionId !== undefined) {
      const latest = db.prepare("SELECT COALESCE(MAX(id), 0) AS id FROM sessions WHERE goal_id = ?").get(goalId) as { id: number };
      if (latest.id > anchor.maxSessionId) return stale("subsequent_session");
    }
    if (anchor.maxEvidenceSeq !== undefined) {
      const extra = db.prepare("SELECT COUNT(*) AS n FROM evidence_events WHERE seq > ? AND (session_id IS NULL OR session_id <> ?)").get(anchor.maxEvidenceSeq, rejectedSessionId ?? -1) as { n: number };
      if (extra.n > 0) return stale("subsequent_evidence");
    }
    if (anchor.maxRevisionSeq !== undefined) {
      const extra = db.prepare(`
        SELECT COUNT(*) AS n FROM evidence_revisions r LEFT JOIN evidence_events e ON e.id = r.evidence_event_id
        WHERE r.seq > ? AND (e.session_id IS NULL OR e.session_id <> ?)
      `).get(anchor.maxRevisionSeq, rejectedSessionId ?? -1) as { n: number };
      if (extra.n > 0) return stale("subsequent_revision");
    }
    const profilePref = getInteractionPreferences(db).practicalWork;
    const practicalWork = requestedPracticalWork !== undefined
      ? { preference: requestedPracticalWork, source: "request" }
      : profilePref !== effective.practicalWork?.preference ? { preference: profilePref, source: "profile" } : effective.practicalWork;
    return { status: "valid" as const, anchor: bindingAnchor(db, kernel, goalId, rejectedAttemptId, rejectedSessionId), effective: { ...binding.effective, practicalWork } };
  }

  function resume(raw: unknown = {}): { profile: string; state: TrackedSessionState } {
    const input = parse(resumeSchema, raw);
    if (input.oneEpisode && input.availableMinutes !== undefined) {
      fail("INVALID_ARGUMENT", "Choose oneEpisode=true for one exercise or minutes for a timed block. Omit the other field.");
    }
    const { profile: profileId, goalId: requestedGoalId, autoOpenCalibrated, resumeParked, ...continuationArgs } = input;
    recoverPending(profileId);
    // Navigation may follow selection. Subsequent writes must identify the original profile.
    const selected = profileId ?? resolveManagedProfileOrThrow(defaultProfile, dataDir).id;
    return profileOperation(selected, true, (db, profile, kernel) => {
      const goalId = resolveManagedGoalOrThrow(db, profile, requestedGoalId);
      const continuation = kernel.getStudyContinuation({ ...continuationArgs, goalId, resumeParked: resumeParked === true });
      if (continuation.kind === "resume") {
        const state = projectSessionState(db, kernel, {
          profile,
          sessionId: continuation.commitment.sessionId,
          knowledgeRoot,
          autoCloseCompleteFeedback: true,
        });
        return { profile, state: withRepositoryCaptureContext(db, state) };
      }
      const replacement = journal().pendingReplacement(profile, goalId, binding => replacementVerdict(db, kernel, binding, goalId, input.practicalWork));
      if (replacement?.binding) {
        const { intent, effective } = bindingState(replacement.binding);
        const state: TrackedSessionState = {
          phase: "recommendation",
          source: "replacement",
          profile,
          goalId,
          sessionId: null,
          attemptId: null,
          intent,
          intentBinding: replacement.binding.bindingId,
          activeClaims: activeClaims(db, intent),
          practicalWork: effective.practicalWork ?? continuation.practicalWork,
          availableScaffolds: matchedScaffolds(kernel, intent),
          pedagogy: kernel.getPedagogyRecommendation(intent),
          bookmark: continuation.bookmark ?? null,
        };
        return { profile, state: withRepositoryCaptureContext(db, state) };
      }
      const staleReplacementCleared = replacement?.status === "stale" ? true : undefined;
      if (resumeParked === undefined && continuation.kind !== "needs_budget") {
        const parked = kernel.getStudyContinuation({ ...continuationArgs, goalId });
        if (parked.kind === "resume") {
          const state = projectSessionState(db, kernel, {
            profile,
            sessionId: parked.commitment.sessionId,
            knowledgeRoot,
            autoCloseCompleteFeedback: true,
          });
          return { profile, state: withRepositoryCaptureContext(db, state) };
        }
      }
      if (continuation.kind === "needs_budget") {
        return {
          profile,
          state: {
            phase: "needs_budget",
            profile,
            goalId,
            sessionId: null,
            attemptId: null,
            suggestedMinutes: continuation.suggestedMinutes ?? null,
            bookmark: continuation.bookmark ?? null,
            practicalWork: continuation.practicalWork,
            ...(staleReplacementCleared ? { staleReplacementCleared } : {}),
          },
        };
      }
      if (continuation.kind === "no_action") {
        return {
          profile,
          state: {
            phase: "no_action",
            profile,
            goalId,
            sessionId: null,
            attemptId: null,
            mission: continuation.mission ?? null,
            bookmark: continuation.bookmark ?? null,
            practicalWork: continuation.practicalWork,
            ...(staleReplacementCleared ? { staleReplacementCleared } : {}),
          },
        };
      }

      const intent = continuation.item.intent;
      const practicalWork = continuation.practicalWork;
      const calibratedMatch = practicalWork.preference === "conversation_only"
        ? null
        : findCalibratedPredictionCase(knowledgeRoot, intent, kernel.getChallenge);
      const availableScaffolds = matchedScaffolds(kernel, intent);
      if (autoOpenCalibrated && calibratedMatch) {
        const opened = openCalibratedEpisode(db, kernel, {
          knowledgeRoot,
          intent,
          match: calibratedMatch,
          practicalWork: practicalWork.preference,
          minutes: continuation.item.minutes,
        });
        const state = projectSessionState(db, kernel, {
          profile,
          sessionId: opened.session.id,
          knowledgeRoot,
          expectedAttemptId: opened.attempt.id,
        });
        return { profile, state: withRepositoryCaptureContext(db, state) };
      }
      const binding = journal().issue({
        source: "recommendation",
        profile,
        goalId,
        intent,
        effective: {
          practicalWork,
          deliveryContext: intent.deliveryContext,
          transferDeliveryContext: input.transferDeliveryContext,
          resumeParked: resumeParked === true,
          minutes: input.availableMinutes ?? continuation.item.minutes,
          oneEpisode: input.oneEpisode === true,
        },
        anchor: bindingAnchor(db, kernel, goalId),
      });
      const state: TrackedSessionState = {
        phase: "recommendation",
        source: "recommendation",
        profile,
        goalId,
        sessionId: null,
        attemptId: null,
        intent,
        intentBinding: binding.bindingId,
        activeClaims: activeClaims(db, intent),
        availableScaffolds,
        pedagogy: continuation.pedagogy ?? null,
        reason: continuation.item.reason ?? null,
        practicalWork,
        bookmark: continuation.bookmark ?? null,
        calibratedMatch: calibratedMatch ?? null,
        ...(staleReplacementCleared ? { staleReplacementCleared } : {}),
      };
      return { profile, state: withRepositoryCaptureContext(db, state) };
    });
  }

  function commitAnswer(raw: unknown) {
    const input = parse(commitAnswerSchema, raw);
    return profileOperation(input.profile, true, (db, profile, kernel) => {
      const ctx = resolveActiveAttemptContext(db, kernel, input.attemptId, input.goalId);
      if (!["collect_response", "run_verification", "assess_response"].includes(ctx.feedback.nextAction)) {
        fail("INVALID_PHASE", "This attempt is no longer accepting an answer.");
      }
      if (ctx.attempt.submitted_at === null && (ctx.presentation.kind !== "question" || ctx.presentation.purpose !== "response")) {
        fail("NO_PENDING_QUESTION", "Learning OS has no saved response question for this attempt.");
      }
      let committed: ReturnType<typeof commitAttemptResponse>;
      try {
        committed = commitAttemptResponse(db, input.attemptId, {
          responseText: input.responseText,
          questionSeq: input.expectedQuestionSeq,
          splitCompletion: input.splitCompletion,
        });
      } catch (error) {
        if (error instanceof OperationError) {
          if (error.code === "INCOMPLETE_SPLIT_STEPS") {
            fail("INCOMPLETE_SPLIT_STEPS", error.message, safeStepProgress(computeStepProgress(db, getAttempt(db, input.attemptId))));
          }
          if (error.code === "STALE_QUESTION_SEQ") {
            const q = getSessionQuestionPresentation(db, ctx.session.id);
            fail("STALE_QUESTION_SEQ", error.message, q.kind === "question" ? { currentQuestionSeq: q.seq } : undefined);
          }
          if (error.code === "COMMIT_CONFLICT") {
            fail("RESPONSE_MISMATCH", "The supplied response differs from the saved answer.");
          }
          throw error;
        }
        throw error;
      }
      const state = projectSessionState(db, kernel, {
        profile,
        sessionId: ctx.session.id,
        knowledgeRoot,
        expectedAttemptId: input.attemptId,
      });
      return {
        receipt: {
          profile,
          goalId: ctx.session.goal_id,
          sessionId: ctx.session.id,
          attemptId: input.attemptId,
          responseText: committed.attempt.response_text,
          alreadySubmitted: committed.alreadySubmitted,
        },
        state,
      };
    });
  }

  function assess(raw: unknown) {
    const input = parse(assessSchema, raw);
    const closeIfComplete = input.closeIfComplete ?? true;
    return profileOperation(input.profile, true, (db, profile, kernel) => {
      const attempt = getAttempt(db, input.attemptId);
      if (!attempt || attempt.session_id === null) {
        fail("ATTEMPT_MISMATCH", "The requested attempt was not found.");
      }
      const session = getSession(db, attempt.session_id);
      if (!session || (input.goalId !== undefined && session.goal_id !== input.goalId)) {
        fail("ATTEMPT_MISMATCH", "The requested attempt does not match the goal or session.");
      }
      if (attempt.challenge_id === null || attempt.challenge_version === null) {
        fail("INVALID_PHASE", "Attempt has no frozen challenge.");
      }
      const challenge = kernel.getChallenge(attempt.challenge_id, attempt.challenge_version);
      if (!challenge) {
        fail("INVALID_PHASE", "Frozen challenge not found for attempt.");
      }

      const existingRows = db.prepare(`
        SELECT * FROM evidence_events WHERE attempt_id = ? ORDER BY seq ASC
      `).all(attempt.id).map(row => EvidenceEventSchema.parse(row));

      // Idempotent retry & conflict rejection using durable committed evidence_events.
      if (existingRows.length > 0) {
        const hasRevisionOrSupersession = existingRows.some(row => row.supersedes_event_id !== null) ||
          (db.prepare(`
            SELECT COUNT(*) AS n
            FROM evidence_revisions r
            JOIN evidence_events e ON e.id = r.evidence_event_id
            WHERE e.attempt_id = ?
          `).get(attempt.id) as { n: number }).n > 0;
        if (hasRevisionOrSupersession) {
          fail("EVIDENCE_REVISION_REQUIRED", "This attempt already has revised evidence history. Use evidence revision instead of retrying assessment.");
        }
        if (input.responseText !== undefined && input.responseText !== attempt.response_text) {
          fail("RESPONSE_MISMATCH", "The supplied response differs from the saved answer.");
        }
        const { grades, objectiveResults } = normalizeAssessmentRequest(input, challenge);
        const committedCanonical = canonicalizeAssessmentObjectives(existingRows.map(event => ({
          objectiveId: event.objective_id,
          result: event.result,
          rationale: event.rationale,
          criteriaMet: event.criteria_json.met,
          criteriaUnmet: event.criteria_json.unmet,
          claimObservations: getClaimObservationsForEvidence(db, event.id),
        })));
        const incomingCanonical = canonicalizeAssessmentObjectives(
          objectiveResults.map(item => ({
            objectiveId: item.objectiveId,
            result: item.result,
            rationale: item.rationale,
            criteriaMet: item.criteriaMet,
            criteriaUnmet: item.criteriaUnmet,
            claimObservations: resolveObjectiveClaimObservations(challenge, {
              objectiveId: item.objectiveId,
              criteriaMet: item.criteriaMet,
              criteriaUnmet: item.criteriaUnmet,
              claimObservations: item.claimObservations ?? [],
              misconceptionsObserved: [],
              misconceptionsCleared: [],
            }),
          })),
        );
        if (hashPayload(committedCanonical) !== hashPayload(incomingCanonical)) {
          fail("ASSESSMENT_CONFLICT", "Attempt was already assessed with different results. Use evidence revision to change a recorded assessment.");
        }
        const state = projectSessionState(db, kernel, {
          profile,
          sessionId: session.id,
          knowledgeRoot,
          expectedAttemptId: attempt.id,
        });
        const primaryObjectiveId = objectiveResults[0]?.objectiveId;
        const ungradable = grades.some(g => g.result === "ungradable");
        const replayFeedback = describeAssessment(db, challenge, attempt.id, existingRows);
        // A retry can request a different presentation without rewriting the original report.
        const confidenceGuidance = input.learnerConfidence
          ? deriveConfidenceFeedbackDirective(input.learnerConfidence, objectiveResults[0]?.result)
          : replayFeedback.confidenceGuidance ?? "none";
        if (state.phase === "completion" || state.phase === "pending_attempt") {
          if (replayFeedback.nextAction === "complete_feedback") {
            state.feedback = replayFeedback;
          } else if (replayFeedback.nextAction === "review_ungradable") {
            state.assessmentStatus = "ungradable";
            state.feedback = replayFeedback;
          }
        }
        return {
          receipt: {
            profile,
            goalId: session.goal_id,
            sessionId: session.id,
            attemptId: attempt.id,
            ...(grades.length === 1 ? { result: grades[0]!.result } : {}),
            objectiveGrades: grades,
            evidenceEventIds: existingRows.map(e => e.id),
            relianceSummary: computeRelianceSummary(db, primaryObjectiveId),
            confidenceGuidance,
            feedbackClosed: state.phase === "pending_attempt" || (state.phase === "completion" && state.feedbackClosed === true),
            ...(ungradable ? { assessmentStatus: "ungradable" as const, feedback: replayFeedback } : {}),
            replayed: true,
          },
          state,
        };
      }

      // Fresh assessment path: enforce active session and committed answer BEFORE validating rubric criteria.
      const ctx = resolveActiveAttemptContext(db, kernel, input.attemptId, input.goalId);
      if (!["collect_response", "run_verification", "assess_response"].includes(ctx.feedback.nextAction)) {
        fail("INVALID_PHASE", "This attempt is no longer awaiting assessment.");
      }
      const committedText = committedResponseForAttempt(db, ctx.attempt, ctx.feedback, ctx.presentation);
      if (committedText === null && ctx.attempt.submitted_at === null) {
        fail("COMMIT_REQUIRED", "Commit the learner's answer before assessing it.");
      }
      if (input.responseText !== undefined && input.responseText !== committedText) {
        fail("RESPONSE_MISMATCH", "The supplied response differs from the saved answer.");
      }
      const { grades, objectiveResults } = normalizeAssessmentRequest(input, challenge);

      const gradable = grades.some(g => g.result !== "ungradable");
      const verificationOutput = gradable ? resolveVerificationOutput(knowledgeRoot, challenge, ctx.attempt) : null;
      if (gradable && challengeNeedsVerification(challenge) && !verificationOutput) {
        fail("VERIFICATION_REQUIRED", "Complete verification before recording a gradable assessment.");
      }

      if (ctx.attempt.submitted_at === null) {
        kernel.submitAttempt(attempt.id, { responseText: committedText ?? undefined });
      }
      const assessed = kernel.recordAssessment(attempt.id, {
        evaluatorType: "agent",
        assessmentBasis: assessmentBasisForChallenge(challenge),
        ...(verificationOutput ? { verificationOutput } : {}),
        objectiveResults,
      });

      if (input.learnerConfidence) recordAttemptConfidence(db, attempt.id, input.learnerConfidence);
      const postFeedback = getSessionFeedback(db, session.id);
      let feedbackClosed = false;
      if (closeIfComplete && (postFeedback.nextAction === "complete_feedback" || postFeedback.nextAction === "review_ungradable")) {
        kernel.completeSessionFeedback(session.id, { activeTimeSeconds: input.activeTimeSeconds });
        feedbackClosed = true;
      } else {
        persistActiveTime(db, attempt.id, input.activeTimeSeconds);
      }

      const state = projectSessionState(db, kernel, {
        profile,
        sessionId: session.id,
        knowledgeRoot,
        expectedAttemptId: attempt.id,
      });
      const primaryObjectiveId = objectiveResults[0]?.objectiveId;
      const confidenceGuidance = postFeedback.confidenceGuidance ?? "none";
      const ungradable = grades.some(g => g.result === "ungradable");
      if (state.phase === "completion" || state.phase === "pending_attempt") {
        if (postFeedback.nextAction === "complete_feedback") {
          state.feedback = postFeedback;
        } else if (postFeedback.nextAction === "review_ungradable") {
          state.assessmentStatus = "ungradable";
          state.feedback = postFeedback;
        }
      }
      return {
        receipt: {
          profile,
          goalId: session.goal_id,
          sessionId: session.id,
          attemptId: attempt.id,
          ...(grades.length === 1 ? { result: grades[0]!.result } : {}),
          objectiveGrades: grades,
          evidenceEventIds: assessed.evidenceEvents.map(e => e.id),
          relianceSummary: computeRelianceSummary(db, primaryObjectiveId),
          confidenceGuidance,
          feedbackClosed,
          ...(ungradable ? { assessmentStatus: "ungradable" as const, feedback: postFeedback } : {}),
          replayed: false,
        },
        state,
      };
    });
  }

  function clarify(raw: unknown) {
    const input = parse(clarifySchema, raw);
    return profileOperation(input.profile, true, (db, profile, kernel) => {
      const ctx = resolveActiveAttemptContext(db, kernel, input.attemptId, input.goalId);
      assertCoachingAllowed(ctx.session.mode);
      if (ctx.feedback.nextAction !== "collect_response" || ctx.attempt.submitted_at !== null) {
        fail("INVALID_PHASE", "Clarification is only available while awaiting a response.");
      }
      if (ctx.presentation.kind !== "question" || ctx.presentation.purpose !== "response") {
        fail("NO_PENDING_QUESTION", "No pending response question to clarify.");
      }
      const currentSeq = ctx.presentation.seq;
      if (currentSeq !== input.expectedQuestionSeq) {
        fail("STALE_QUESTION_SEQ", "Expected question sequence is stale.", { currentQuestionSeq: currentSeq });
      }
      const pending = getAttemptSubquestions(db, input.attemptId).find(q => q.seq === currentSeq && q.superseded_at === null);
      if (!pending || pending.response_text !== null) {
        fail("NO_PENDING_QUESTION", "No pending response question to clarify.");
      }
      const followUpQuestion = pending.question_chunking === "atomic" && pending.scope_criterion_id && pending.scope_note
        ? {
            promptText: input.followUpQuestion,
            questionChunking: "atomic" as const,
            scopeCriterionId: pending.scope_criterion_id,
            scopeNote: pending.scope_note,
          }
        : {
            promptText: input.followUpQuestion,
            questionChunking: "default" as const,
          };
      const subquestion = answerAttemptSubquestion(db, input.attemptId, {
        seq: pending.seq,
        responseText: input.responseText,
        followUpQuestion,
      });
      const state = projectSessionState(db, kernel, {
        profile,
        sessionId: ctx.session.id,
        knowledgeRoot,
        expectedAttemptId: input.attemptId,
      });
      return {
        receipt: {
          profile,
          goalId: ctx.session.goal_id,
          sessionId: ctx.session.id,
          attemptId: input.attemptId,
          answeredSeq: pending.seq,
          nextQuestionSeq: subquestion.seq,
          followUpQuestion: input.followUpQuestion,
        },
        state,
      };
    });
  }

  function splitQuestion(raw: unknown, assisted = false) {
    const input = parse(splitQuestionSchema, raw);
    const criterionIndex = input.criterionIndex ?? 0;
    return profileOperation(input.profile, true, (db, profile, kernel) => {
      const ctx = resolveActiveAttemptContext(db, kernel, input.attemptId, input.goalId);
      assertCoachingAllowed(ctx.session.mode);
      if (ctx.feedback.nextAction !== "collect_response" || ctx.attempt.submitted_at !== null) {
        fail("INVALID_PHASE", "Splitting is only available while awaiting a response.");
      }
      if (ctx.presentation.kind !== "question" || ctx.presentation.purpose !== "response") {
        fail("NO_PENDING_QUESTION", "No pending response question to split.");
      }
      if (ctx.presentation.seq !== input.expectedQuestionSeq) {
        fail("STALE_QUESTION_SEQ", "Expected question sequence is stale.", { currentQuestionSeq: ctx.presentation.seq });
      }
      const criteria = ctx.challenge.rubric.criteria;
      if (criteria.length === 0) {
        fail("INVALID_PHASE", "This attempt has no frozen criteria to scope a split question.");
      }
      if (criterionIndex >= criteria.length) {
        fail("INVALID_ARGUMENT", `criterionIndex must be between 0 and ${criteria.length - 1}.`);
      }
      const chosen = criteria[criterionIndex]!;
      const subquestion = kernel.replaceAttemptSubquestion(input.attemptId, {
        seq: ctx.presentation.seq,
        promptText: input.promptText,
        questionChunking: "atomic",
        scopeCriterionId: chosen.id,
        scopeNote: input.scopeNote,
      });
      if (assisted) kernel.recordHintUse(input.attemptId, { level: 1, scope: { allTargets: true } });
      const state = projectSessionState(db, kernel, {
        profile,
        sessionId: ctx.session.id,
        knowledgeRoot,
        expectedAttemptId: input.attemptId,
      });
      return {
        receipt: {
          profile,
          goalId: ctx.session.goal_id,
          sessionId: ctx.session.id,
          attemptId: input.attemptId,
          replacedSeq: ctx.presentation.seq,
          nextQuestionSeq: subquestion.seq,
          scopeNote: input.scopeNote,
        },
        state,
      };
    });
  }

  function advanceStep(raw: unknown) {
    const input = parse(advanceStepSchema, raw);
    const designProbe = input.interactionKind === "design_probe";
    if (designProbe && (input.criterionIndex !== undefined || input.scopeNote !== undefined)) {
      fail("INVALID_ARGUMENT", "Design interview probes must not carry atomic criterion scope.");
    }
    return profileOperation(input.profile, true, (db, profile, kernel) => {
      const ctx = resolveActiveAttemptContext(db, kernel, input.attemptId, input.goalId);
      if (ctx.feedback.nextAction !== "collect_response" || ctx.attempt.submitted_at !== null) {
        fail("INVALID_PHASE", "Step advancement is only available while awaiting a response.");
      }
      if (designProbe) {
        if (!allowsDesignInterviewProbe(db, input.attemptId)) {
          fail("COACHING_DEFERRED", "Neutral design probes are only allowed in a designated design interview.");
        }
      } else {
        assertCoachingAllowed(ctx.session.mode);
      }
      if (ctx.presentation.kind !== "question" || ctx.presentation.purpose !== "response") {
        fail("NO_PENDING_QUESTION", "No pending response question to advance.");
      }
      const history = getAttemptSubquestions(db, input.attemptId).filter(q => q.purpose === "response");
      const sourceIndex = history.findIndex(q => q.seq === input.expectedQuestionSeq);
      const source = history[sourceIndex];
      if (!source || source.superseded_at !== null) {
        fail("STALE_QUESTION_SEQ", "Expected question sequence is stale.", { currentQuestionSeq: ctx.presentation.seq });
      }

      let explicitCriterionId: string | undefined;
      if (input.criterionIndex !== undefined) {
        const criteria = ctx.challenge.rubric.criteria;
        if (criteria.length === 0) fail("INVALID_PHASE", "This attempt has no frozen criteria to scope a step.");
        if (input.criterionIndex >= criteria.length) {
          fail("INVALID_ARGUMENT", `criterionIndex must be between 0 and ${criteria.length - 1}.`);
        }
        explicitCriterionId = criteria[input.criterionIndex]!.id;
      }

      const successor = source.response_text !== null ? history[sourceIndex + 1] : null;
      const progress = computeStepProgress(db, ctx.attempt);
      const atomic = successor?.question_chunking === "atomic" || source.question_chunking === "atomic" ||
        explicitCriterionId !== undefined || input.scopeNote !== undefined;
      const scopeCriterionId = explicitCriterionId ??
        (atomic ? (successor?.scope_criterion_id ?? progress.nextUncoveredCriterionId ?? source.scope_criterion_id ?? undefined) : undefined);
      const scopeNote = input.scopeNote ??
        (atomic ? (successor?.scope_note ?? "Next incremental step in split challenge.") : undefined);
      if (atomic && (!scopeCriterionId || !scopeNote)) {
        fail("INVALID_ARGUMENT", "Atomic step requires a valid criterion scope and scope note.");
      }
      const nextQuestion = atomic
        ? { promptText: input.nextPromptText, questionChunking: "atomic" as const, scopeCriterionId: scopeCriterionId!, scopeNote: scopeNote! }
        : { promptText: input.nextPromptText, questionChunking: "default" as const };

      let result: ReturnType<typeof advanceAttemptSubquestion>;
      try {
        result = advanceAttemptSubquestion(db, input.attemptId, {
          expectedQuestionSeq: input.expectedQuestionSeq,
          responseText: input.responseText,
          nextQuestion,
          interactionKind: input.interactionKind,
        });
      } catch (error) {
        if (error instanceof OperationError && ["STALE_QUESTION_SEQ", "STEP_CONFLICT", "COACHING_DEFERRED", "INVALID_ARGUMENT"].includes(error.code)) {
          fail(error.code, error.message, { currentQuestionSeq: ctx.presentation.seq });
        }
        throw error;
      }
      const answeredStepCount = getAttemptSubquestions(db, input.attemptId)
        .filter(q => q.purpose === "response" && q.superseded_at === null && q.response_text !== null).length;
      const state = projectSessionState(db, kernel, {
        profile,
        sessionId: ctx.session.id,
        knowledgeRoot,
        expectedAttemptId: input.attemptId,
      });
      return {
        receipt: {
          profile,
          goalId: ctx.session.goal_id,
          sessionId: ctx.session.id,
          attemptId: input.attemptId,
          ...result.operationReceipt,
          answeredStepCount,
        },
        state,
      };
    });
  }

  function teachFirst(raw: unknown) {
    const input = parse(teachFirstSchema, raw);
    const exposureType = input.exposureType ?? "explanation_shown";
    return profileOperation(input.profile, true, (db, profile, kernel) => {
      const ctx = resolveActiveAttemptContext(db, kernel, input.attemptId, input.goalId);
      assertCoachingAllowed(ctx.session.mode);
      if (ctx.feedback.nextAction !== "collect_response" || ctx.attempt.submitted_at !== null) {
        fail("INVALID_PHASE", "Teaching before response is only available while awaiting a response.");
      }
      const objectiveIds = ctx.challenge.targets.map(t => t.objectiveId);
      const recorded = kernel.recordTeachingRequest(ctx.session.id, {
        attemptId: input.attemptId,
        learnerRequestText: input.requestText,
        objectiveIds,
        exposureType,
        teachingMaterial: {
          content: `Learner request (JSON string): ${JSON.stringify(input.requestText)}\n\n${input.explanation}`,
        },
      });
      const state = projectSessionState(db, kernel, {
        profile,
        sessionId: ctx.session.id,
        knowledgeRoot,
        expectedAttemptId: input.attemptId,
      });
      return {
        receipt: {
          profile,
          goalId: ctx.session.goal_id,
          sessionId: ctx.session.id,
          attemptId: input.attemptId,
          saved: true,
          exposureType,
          exposureReceipts: recorded.exposures.map(e => ({
            seq: e.seq,
            attemptId: e.attempt_id,
            exposureType: e.exposure_type,
            teachingArtifactId: e.teaching_artifact_id,
          })),
        },
        state,
      };
    });
  }

  function recordHint(raw: unknown, content?: string) {
    const input = parse(recordHintSchema, raw);
    return profileOperation(input.profile, true, (db, profile, kernel) => {
      const ctx = resolveActiveAttemptContext(db, kernel, input.attemptId, input.goalId);
      assertCoachingAllowed(ctx.session.mode);
      if (ctx.feedback.nextAction !== "collect_response" || ctx.attempt.submitted_at !== null) {
        fail("INVALID_PHASE", "Hints are only available while awaiting a response.");
      }
      const observation = kernel.recordHintUse(input.attemptId, {
        level: input.level,
        scope: { allTargets: true },
      });
      if (content !== undefined) {
        db.prepare("INSERT INTO teaching_artifacts (id, content, content_format, created_at) VALUES (?, ?, 'markdown', ?)")
          .run(`hint:${observation.seq}`, content, observation.recorded_at);
      }
      const state = projectSessionState(db, kernel, {
        profile,
        sessionId: ctx.session.id,
        knowledgeRoot,
        expectedAttemptId: input.attemptId,
      });
      return {
        receipt: {
          profile,
          goalId: ctx.session.goal_id,
          sessionId: ctx.session.id,
          attemptId: input.attemptId,
          hintSaved: true,
          level: input.level,
          observation,
        },
        state,
      };
    });
  }

  function showScaffold(raw: unknown) {
    const input = parse(showScaffoldSchema, raw);
    return profileOperation(input.profile, true, (db, profile, kernel) => {
      const ctx = resolveActiveAttemptContext(db, kernel, input.attemptId, input.goalId);
      assertCoachingAllowed(ctx.session.mode);
      if (ctx.feedback.nextAction !== "collect_response" || ctx.attempt.submitted_at !== null) {
        fail("INVALID_PHASE", "Scaffolds are only available while awaiting a response.");
      }
      const presented = kernel.prepareScaffoldPresentation(ctx.session.id, {
        packId: input.packId,
        stage: input.stage,
      });
      const state = projectSessionState(db, kernel, {
        profile,
        sessionId: ctx.session.id,
        knowledgeRoot,
        expectedAttemptId: input.attemptId,
      });
      return {
        receipt: {
          profile,
          goalId: ctx.session.goal_id,
          sessionId: ctx.session.id,
          attemptId: input.attemptId,
          scaffoldSaved: true,
          packId: input.packId,
          stage: input.stage,
          exposureReceipts: presented.exposureSeqs.map(seq => ({
            seq,
            attemptId: presented.attemptId,
            exposureType: input.stage === "worked_example" ? "worked_example_shown" : "explanation_shown",
            teachingArtifactId: presented.teachingArtifactId,
          })),
          markdown: presented.markdown,
        },
        state,
      };
    });
  }

  function recordRepair(raw: unknown) {
    const input = parse(recordRepairSchema, raw);
    return profileOperation(input.profile, true, (db, profile, kernel) => {
      const ctx = resolveActiveAttemptContext(db, kernel, input.attemptId, input.goalId, input.sessionId);
      if (ctx.feedback.attemptId !== input.attemptId || ctx.feedback.nextAction !== "review_gap") {
        fail("INVALID_PHASE", "Repair is only available when the attempt has an assessed gap to review.");
      }
      const repairObjectiveIds = ctx.feedback.objectives
        .filter(({ result }) => result === "incorrect" || result === "partially_correct")
        .map(({ objectiveId }) => objectiveId);
      if (repairObjectiveIds.length === 0) {
        fail("INVALID_PHASE", "No incorrect or partially correct objectives require repair.");
      }
      kernel.recordExposure(ctx.session.id, {
        attemptId: input.attemptId,
        objectiveIds: repairObjectiveIds,
        exposureType: "corrective_feedback_shown",
        teachingMaterial: { content: input.explanation },
        requireReconstruction: input.reconstructionQuestion !== undefined,
        ...(input.reconstructionQuestion ? { reconstructionQuestion: { promptText: input.reconstructionQuestion } } : {}),
      });
      if (input.reconstructionQuestion) {
        persistActiveTime(db, ctx.attempt.id, input.activeTimeSeconds);
      } else {
        kernel.completeSessionFeedback(ctx.session.id, { activeTimeSeconds: input.activeTimeSeconds });
      }
      const state = projectSessionState(db, kernel, {
        profile,
        sessionId: ctx.session.id,
        knowledgeRoot,
        expectedAttemptId: input.attemptId,
      });
      return {
        receipt: {
          profile,
          goalId: ctx.session.goal_id,
          sessionId: ctx.session.id,
          attemptId: input.attemptId,
          repairSaved: true,
          feedbackClosed: !input.reconstructionQuestion,
          ...(input.reconstructionQuestion ? { reconstructionQuestion: input.reconstructionQuestion } : {}),
        },
        state,
      };
    });
  }

  function recordReconstruction(raw: unknown) {
    const input = parse(recordReconstructionSchema, raw);
    if (input.outcome === "completed" && input.responseText === undefined) {
      fail("INVALID_ARGUMENT", "responseText is required when outcome='completed'.");
    }
    if (input.outcome === "opted_out" && input.responseText !== undefined) {
      fail("INVALID_ARGUMENT", "Omit responseText when outcome='opted_out'.");
    }
    return profileOperation(input.profile, true, (db, profile, kernel) => {
      const ctx = resolveActiveAttemptContext(db, kernel, input.attemptId, input.goalId, input.sessionId);
      if (ctx.feedback.nextAction !== "reconstruct") {
        fail("INVALID_PHASE", "Reconstruction is not currently pending for this attempt.");
      }
      if (input.outcome === "completed") {
        if (ctx.presentation.kind !== "question" || ctx.presentation.purpose !== "reconstruction") {
          fail("NO_PENDING_QUESTION", "No pending reconstruction question is saved.");
        }
        kernel.resolveSessionReconstruction(ctx.session.id, {
          activeTimeSeconds: input.activeTimeSeconds,
          outcome: "completed",
          responseText: input.responseText ?? "",
          questionSeq: ctx.presentation.seq,
        });
      } else {
        kernel.resolveSessionReconstruction(ctx.session.id, {
          activeTimeSeconds: input.activeTimeSeconds,
          outcome: "opted_out",
        });
      }
      const state = projectSessionState(db, kernel, {
        profile,
        sessionId: ctx.session.id,
        knowledgeRoot,
        expectedAttemptId: input.attemptId,
      });
      return {
        receipt: {
          profile,
          goalId: ctx.session.goal_id,
          sessionId: ctx.session.id,
          attemptId: input.attemptId,
          outcome: input.outcome,
          feedbackClosed: true,
        },
        state,
      };
    });
  }

  function closeFeedback(raw: unknown) {
    const input = parse(closeFeedbackSchema, raw);
    return profileOperation(input.profile, true, (db, profile, kernel) => {
      const session = resolveSessionTarget(db, input);
      if (!session || session.phase !== "feedback" || session.active_attempt_id === null) {
        fail("INVALID_PHASE", "This session has no pending feedback.");
      }
      const attemptId = session.active_attempt_id;
      kernel.completeSessionFeedback(session.id, { activeTimeSeconds: input.activeTimeSeconds });
      const state = projectSessionState(db, kernel, {
        profile,
        sessionId: session.id,
        knowledgeRoot,
        expectedAttemptId: attemptId,
      });
      return {
        receipt: {
          profile,
          goalId: session.goal_id,
          sessionId: session.id,
          attemptId,
          feedbackClosed: true,
        },
        state,
      };
    });
  }

  function reviseEvidence(raw: unknown) {
    const input = parse(reviseEvidenceSchema, raw);
    return profileOperation(input.profile, true, (db, profile, kernel) => {
      const event = db.prepare(`
        SELECT e.attempt_id, a.response_text, e.session_id, s.goal_id
        FROM evidence_events e LEFT JOIN attempts a ON a.id = e.attempt_id
        LEFT JOIN sessions s ON s.id = e.session_id WHERE e.id = ?
      `).get(input.evidenceEventId) as {
        attempt_id: number | null;
        goal_id: string | null;
        response_text: string | null;
        session_id: number | null;
      } | undefined;
      if (input.goalId !== undefined && event?.goal_id !== input.goalId) {
        fail("EVIDENCE_GOAL_MISMATCH", "The evidence does not belong to the requested goal.");
      }
      if (input.attemptId !== undefined && event?.attempt_id !== input.attemptId) fail("ATTEMPT_MISMATCH");
      if (input.sessionId !== undefined && event?.session_id !== input.sessionId) fail("SESSION_MISMATCH");
      let revised: ReturnType<TeacherKernel["reviseEvidence"]>;
      try {
        revised = kernel.reviseEvidence(input.evidenceEventId, {
          action: input.revisionAction,
          reason: input.reason,
          ...(input.correctedObjectiveResult ? { correctedObjectiveResult: input.correctedObjectiveResult } : {}),
        });
      } catch (error) {
        const message = String((error as Error)?.message ?? "");
        if (/Voided\/rejected attempt evidence/.test(message)) fail("EVIDENCE_VOIDED_ATTEMPT");
        if (/already invalidated/.test(message)) fail("EVIDENCE_ALREADY_INVALIDATED");
        if (/already effective/.test(message)) fail("EVIDENCE_ALREADY_EFFECTIVE");
        if (/conflict with effective replacement/.test(message)) fail("EVIDENCE_RESTORE_CONFLICT");
        if (/only allowed with invalidate/.test(message)) fail("INVALID_ARGUMENT");
        fail("EVIDENCE_REVISION_REFUSED", "Evidence revision was refused.", {
          recovery: "Resume tracked study and confirm the evidence belongs to an effective assessment of an active attempt.",
        });
      }
      const state = event?.attempt_id && event.session_id
        ? projectAttemptState(db, kernel, { profile, attemptId: event.attempt_id, knowledgeRoot })
        : null;
      return {
        receipt: {
          profile,
          evidenceEventId: input.evidenceEventId,
          revisionAction: input.revisionAction,
          revision: revised.revision,
          replacementEvent: revised.replacementEvent,
          projection: revised.projection,
          weaknesses: revised.weaknesses,
          responseText: event?.response_text ?? null,
        },
        state,
      };
    });
  }

  function park(raw: unknown) {
    const input = parse(parkSchema, raw);
    return profileOperation(input.profile, true, (db, profile, kernel) => {
      const goalId = resolveManagedGoalOrThrow(db, profile, input.goalId);
      const session = resolveSessionTarget(db, { ...input, goalId })
        ?? kernel.listResumableSessions(goalId)[0]?.session;
      if (session?.reconstruction_status === "required") {
        fail("INVALID_PHASE", "The reconstruction question is still pending. This request saved no bookmark or label. Any existing bookmark remains unchanged. Pause here and use study_resume on return. Use opted_out only for an explicit decline.");
      }
      const sessionId = session?.id ?? null;
      const bookmark = kernel.setGoalBookmark(goalId, {
        parkedSessionId: sessionId,
        note: input.note,
        nextMove: input.nextMove,
      });
      return {
        receipt: { profile, goalId, action: "park" as const, bookmark },
        state: sessionId !== null
          ? projectSessionState(db, kernel, { profile, sessionId, knowledgeRoot })
          : null,
      };
    });
  }

  function unpark(raw: unknown) {
    const input = parse(unparkSchema, raw);
    return profileOperation(input.profile, true, (db, profile, kernel) => {
      const goalId = resolveManagedGoalOrThrow(db, profile, input.goalId);
      const target = resolveSessionTarget(db, { ...input, goalId });
      if (target && kernel.getGoalBookmark(goalId).parkedSessionId !== target.id) {
        fail("SESSION_MISMATCH", "The requested session is not parked.");
      }
      const bookmark = kernel.setGoalBookmark(goalId, {
        parkedSessionId: null,
        note: input.note,
        nextMove: input.nextMove,
      });
      return {
        receipt: { profile, goalId, action: "unpark" as const, bookmark },
        state: null,
      };
    });
  }

  function abandon(raw: unknown) {
    const input = parse(abandonSchema, raw);
    const profile = profileOperation(input.profile, false, (_db, selected) => selected);
    recoverPending(profile);
    return profileOperation(profile, true, (db, selected, kernel) => {
      const goalId = resolveManagedGoalOrThrow(db, selected, input.goalId);
      let targetSessionId = resolveSessionTarget(db, { ...input, goalId })?.id ?? null;
      if (targetSessionId === null) {
        const active = kernel.getStudyContinuation({ goalId, resumeParked: false });
        if (active.kind === "resume") {
          targetSessionId = active.commitment.sessionId;
        } else {
          const parked = kernel.getStudyContinuation({ goalId, resumeParked: true });
          if (parked.kind === "resume") targetSessionId = parked.commitment.sessionId;
        }
      }
      if (targetSessionId === null) {
        const cleared = journal().clearReplacement(selected, goalId);
        if (cleared.cleared) {
          const state: TrackedSessionState = {
            phase: "replacement_cleared",
            profile: selected,
            goalId,
            sessionId: null,
            attemptId: null,
          };
          return {
            receipt: {
              profile: selected,
              goalId,
              action: "abandon" as const,
              replacementCleared: true,
              bindingId: cleared.bindingId,
            },
            state,
          };
        }
        fail("NO_ACTIVE_ATTEMPT", "No open unsubmitted session exists to abandon.");
      }

      const resumed = resumeSession(db, targetSessionId);
      const attempt = resumed.activeAttempt;
      if (attempt) {
        const feedback = getSessionFeedback(db, targetSessionId);
        const presentation = getSessionQuestionPresentation(db, targetSessionId);
        if (committedResponseForAttempt(db, attempt, feedback, presentation) !== null) {
          fail("INVALID_PHASE", "Cannot abandon a session after work has been submitted.");
        }
      }
      const session = kernel.abandonUnsubmittedSession(targetSessionId);
      const state: TrackedSessionState = {
        phase: "abandoned",
        profile: selected,
        goalId: session.goal_id,
        sessionId: session.id,
        attemptId: attempt?.id ?? null,
        practicalWork: getPracticalWorkPolicy(db, session.id),
      };
      return {
        receipt: {
          profile: selected,
          goalId: session.goal_id,
          sessionId: session.id,
          action: "abandon" as const,
          replacementCleared: false,
        },
        state,
      };
    });
  }

  function updateSettings(raw: unknown) {
    const input = parse(updateSettingsSchema, raw);
    const targetScope = input.scope ?? "profile";
    if (targetScope === "session") {
      if (
        input.sessionId === undefined ||
        input.questionChunking !== undefined ||
        input.inputMode !== undefined ||
        input.focusObjectiveIds !== undefined ||
        input.focusLabel !== undefined ||
        input.clearFocus !== undefined ||
        (input.practicalWork === undefined && input.clearSessionPracticalWork !== true) ||
        (input.practicalWork !== undefined && input.clearSessionPracticalWork === true)
      ) {
        fail("INVALID_ARGUMENT", "scope='session' needs a sessionId and either practicalWork or clearSessionPracticalWork=true. Every other setting belongs to scope='profile'.");
      }
      return profileOperation(input.profile, true, (db, selected, kernel) => {
        if (input.goalId !== undefined && getSession(db, input.sessionId!)?.goal_id !== input.goalId) {
          fail("SESSION_MISMATCH", "The session does not belong to the requested goal.");
        }
        const policy = setSessionPracticalWork(
          db,
          input.sessionId!,
          input.clearSessionPracticalWork === true ? null : input.practicalWork!,
        );
        let recoveryGuidance: Record<string, unknown> | undefined;
        if (input.clearSessionPracticalWork !== true && input.practicalWork === "conversation_only") {
          const resumed = resumeSession(db, input.sessionId!);
          const attempt = resumed.activeAttempt;
          const challenge = attempt?.challenge_id && attempt.challenge_version
            ? kernel.getChallenge(attempt.challenge_id, attempt.challenge_version)
            : null;
          const requiresPracticalWork = Boolean(
            challenge && (challenge.taskForm === "implementation" || challenge.verification?.required),
          );
          const hasSubmittedWork = Boolean(
            (attempt && (attempt.submitted_at !== null || committedResponseForAttempt(
              db, attempt, getSessionFeedback(db, resumed.session.id), getSessionQuestionPresentation(db, resumed.session.id),
            ) !== null)) ||
            resumed.unresolvedVerificationAttempts.length > 0 ||
            resumed.unresolvedAssessmentAttempts.length > 0 ||
            ["awaiting_verification", "awaiting_assessment", "feedback"].includes(resumed.phase),
          );
          if (hasSubmittedWork) {
            recoveryGuidance = {
              status: "finish_submitted_work",
              activeAttemptId: attempt?.id ?? null,
              submitted: true,
              requiresPracticalWork,
              recommendedActions: ["study_resume"],
              message: "Use study_resume to finish the saved assessment and feedback. Conversation-only study applies to subsequent challenges.",
            };
          } else if (attempt && requiresPracticalWork && challenge) {
            recoveryGuidance = {
              status: "practical_work_active",
              activeAttemptId: attempt.id,
              submitted: false,
              requiresPracticalWork: true,
              taskForm: challenge.taskForm,
              verificationRequired: Boolean(challenge.verification?.required),
              recommendedActions: ["study_lifecycle"],
              message: "Use study_lifecycle with action='reject' for a conversational replacement, 'park' to return later, or 'abandon' to end the session without recording mastery evidence.",
            };
          } else {
            recoveryGuidance = {
              status: "continue_normally",
              activeAttemptId: attempt?.id ?? null,
              submitted: false,
              requiresPracticalWork: false,
              recommendedActions: [],
              message: "The active challenge is already conversational. Continue the current attempt normally.",
            };
          }
        }
        return {
          profile: selected,
          scope: "session" as const,
          sessionId: input.sessionId!,
          sessionPracticalWork: policy,
          practicalWork: policy,
          interactionPreferences: getInteractionPreferences(db),
          ...(recoveryGuidance ? { recoveryGuidance } : {}),
        };
      });
    }

    if (input.sessionId !== undefined || input.clearSessionPracticalWork !== undefined) {
      fail("INVALID_ARGUMENT", "sessionId and clearSessionPracticalWork need scope='session'.");
    }
    const hasPref = input.questionChunking !== undefined || input.practicalWork !== undefined || input.inputMode !== undefined;
    const hasFocus = input.focusObjectiveIds !== undefined && input.focusObjectiveIds.length > 0;
    const hasClear = input.clearFocus === true;
    if ((!hasPref && !hasFocus && !hasClear) || (hasFocus && hasClear)) {
      fail("INVALID_ARGUMENT", "Pass one setting to change: inputMode, questionChunking, practicalWork, focusObjectiveIds or clearFocus. Do not set and clear the focus together.");
    }
    return profileOperation(input.profile, true, (db, selected, kernel) => {
      const targetGoalId = (hasFocus || hasClear) ? resolveManagedGoalOrThrow(db, selected, input.goalId) : undefined;
      if (hasFocus) {
        const inGoal = kernel.getGoalObjectives(targetGoalId!).map((objective) => objective.objective_id);
        const unknown = input.focusObjectiveIds!.filter((id) => !inGoal.includes(id));
        if (unknown.length > 0) {
          fail("INVALID_ARGUMENT", `Not in this goal: ${unknown.join(", ")}. Choose focusObjectiveIds from: ${inGoal.join(", ")}.`);
        }
      }
      let interactionPreferences = getInteractionPreferences(db);
      if (hasPref) {
        interactionPreferences = setInteractionPreferences(db, {
          ...(input.questionChunking !== undefined ? { questionChunking: input.questionChunking } : {}),
          ...(input.practicalWork !== undefined ? { practicalWork: input.practicalWork } : {}),
          ...(input.inputMode !== undefined ? { inputMode: input.inputMode } : {}),
        });
      }
      let studyFocus: unknown = undefined;
      if (hasFocus || hasClear) {
        studyFocus = hasClear
          ? (clearGoalStudyFocus(db, targetGoalId!) ?? null)
          : setGoalStudyFocus(db, {
              goalId: targetGoalId!,
              objectiveIds: input.focusObjectiveIds!,
              ...(input.focusLabel ? { label: input.focusLabel } : {}),
            });
      }
      return {
        profile: selected,
        scope: "profile" as const,
        interactionPreferences,
        practicalWork: {
          preference: interactionPreferences.practicalWork,
          source: interactionPreferences.source === "default" ? "default" : "profile",
        },
        ...(studyFocus !== undefined ? { studyFocus } : {}),
      };
    });
  }

  return {
    resume,
    open,
    // Resolve only the original binding. A different active profile or session is irrelevant.
    openedLesson(intentBinding: string) {
      const store = journal();
      const binding = store.peek(intentBinding);
      if (!binding || !contractMatches(binding)) fail("STALE_INTENT");
      const { existing } = store.openOperationFor(binding);
      if (existing?.kind !== "open" || !reconcile(existing)) fail("BINDING_CONFLICT");
      return openResult(existing, bindingState(binding).intent, true);
    },
    reject,
    clearReplacement,
    commitAnswer,
    assess,
    clarify,
    splitQuestion,
    advanceStep,
    teachFirst,
    recordHint,
    showScaffold,
    recordRepair,
    recordReconstruction,
    closeFeedback,
    reviseEvidence,
    park,
    unpark,
    abandon,
    updateSettings,
    recoverPending,
    ensureOwnership: () => { journal(); },
    close: () => {
      if (closed) return;
      closed = true;
      ownedStore?.close();
    },
  };
}

export type TrackedOperations = ReturnType<typeof createTrackedOperations>;
