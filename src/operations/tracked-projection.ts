/**
 * Single phase-safe response projection derived directly from authoritative
 * persisted SQLite state. Enforces phase privacy before serialization:
 * private rubric criteria and calibration are never exposed before the
 * awaiting_assessment phase.
 */
import type Database from "better-sqlite3";
import { getRepositoryCaptureContext, type RepositoryCaptureContext } from "../kernel/capture-context.js";
import {
  getGoalBookmark,
  getInteractionPreferences,
  getPracticalWorkPolicy,
  getSession,
  type GoalBookmark,
  type PracticalWorkPolicy,
} from "../db/database.js";
import type {
  Attempt,
  ChallengeCriterion,
  ChallengeSpec,
  DeliveryContext,
  PracticalWorkPreference,
  VerificationBasis,
  VerificationOutput,
} from "../db/types.js";
import { getAttempt, resumeSession, type ResumedSession } from "../kernel/foundation.js";
import { EFFECTIVE_EVIDENCE_PREDICATE } from "../kernel/evidence.js";
import { getSessionFeedback, type SessionFeedback } from "../kernel/feedback.js";
import { allowsDesignInterviewProbe, getAttemptSubquestions, getSessionQuestionPresentation, type QuestionPresentation } from "../kernel/questions.js";
import { getSessionScaffoldPresentations } from "../kernel/scaffolds.js";
import { verifyPackagedPredictionChallenge, type CalibratedPredictionCaseRef } from "../knowledge/challenge-calibration.js";
import type { ChallengeIntent } from "../selection/types.js";
import { derivePedagogyDirective, type PedagogyDirective } from "../teacher-pedagogy.js";
import type { TeacherKernel } from "../teacher.js";
import { computeStepProgress, matchedScaffolds, safeStepProgress, structuralProgress } from "./episode.js";

const MAX_EXPOSURE_CONTENT_CHARS = 2000;
const INTERVIEW_MODES = new Set<DeliveryContext>(["interview", "mock"]);

export interface RelianceSummary {
  totalGradableEvidence: number;
  cleanIndependentCorrect: number;
  assistedOrHinted: number;
  independentSuccessRate: number | null;
}

export function computeRelianceSummary(
  db: Database.Database,
  scope?: string | readonly string[],
): RelianceSummary {
  const objectiveIds = typeof scope === "string" ? [scope] : scope;
  // SQLite treats an empty IN list as false. Only an omitted scope is profile-wide.
  const whereObjective = objectiveIds === undefined ? ""
    : `AND evidence.objective_id IN (${objectiveIds.map(() => "?").join(", ")})`;
  const sql = `
    SELECT
      COUNT(*) AS total,
      COALESCE(SUM(CASE WHEN evidence.retrieval_valid = 1 AND evidence.hint_level = 0 AND evidence.result = 'correct' THEN 1 ELSE 0 END), 0) AS clean_independent,
      COALESCE(SUM(CASE WHEN evidence.retrieval_valid = 0 OR evidence.hint_level > 0 THEN 1 ELSE 0 END), 0) AS assisted
    FROM evidence_events evidence
    WHERE evidence.result <> 'ungradable'
      ${whereObjective}
      AND ${EFFECTIVE_EVIDENCE_PREDICATE}
  `;
  const row = db.prepare(sql).get(...(objectiveIds ?? [])) as {
    total: number;
    clean_independent: number;
    assisted: number;
  };
  return {
    totalGradableEvidence: row.total,
    cleanIndependentCorrect: row.clean_independent,
    assistedOrHinted: row.assisted,
    independentSuccessRate:
      row.total === 0 ? null : Number((row.clean_independent / row.total).toFixed(2)),
  };
}

export interface CleanPrompt {
  context: string | null;
  question: string | null;
}

export function buildCleanPrompt(
  presentation: QuestionPresentation | null | undefined,
  fallbackPublicPrompt: string | null | undefined,
): CleanPrompt {
  if (!presentation || presentation.kind !== "question") {
    return { context: null, question: fallbackPublicPrompt?.trim() || null };
  }
  const contextText = presentation.contextText?.trim() || null;
  const promptText = presentation.promptText?.trim() || null;
  if (contextText && promptText && contextText === promptText) {
    return { context: null, question: promptText };
  }
  if (contextText && promptText && !contextText.includes(promptText)) {
    return { context: contextText, question: promptText };
  }
  return { context: null, question: promptText ?? contextText ?? fallbackPublicPrompt?.trim() ?? null };
}

export interface CurrentQuestionMeta {
  seq: number;
  chunking: "default" | "atomic";
  openedAt?: string;
  scopeNote?: string;
}

export function buildCurrentQuestionMeta(presentation: QuestionPresentation | null | undefined): CurrentQuestionMeta | null {
  if (!presentation || presentation.kind !== "question" || !Number.isSafeInteger(presentation.seq)) {
    return null;
  }
  const scopeNote = presentation.scopeNote?.trim();
  return {
    seq: presentation.seq,
    chunking: presentation.questionChunking ?? "default",
    ...(scopeNote ? { scopeNote } : {}),
  };
}

export function assessmentBasisForChallenge(challenge: Pick<ChallengeSpec, "gradingBasis" | "verification">): VerificationBasis {
  return challenge.gradingBasis ?? (challenge.verification.required ? "mixed" : "frozen_rubric");
}

export function challengeNeedsVerification(challenge: Pick<ChallengeSpec, "gradingBasis" | "verification">): boolean {
  const basis = assessmentBasisForChallenge(challenge);
  return challenge.verification.required || basis === "mixed" || basis === "deterministic_execution";
}

export function hasUsableVerificationOutput(output: VerificationOutput | null | undefined): output is VerificationOutput {
  if (!output) return false;
  if (output.outcome !== "passed" && output.outcome !== "failed") return false;
  if (!output.basis?.trim() || !output.summary?.trim()) return false;
  const details = output.details as Record<string, unknown> | undefined;
  const candidates = [details?.stdout, details?.output];
  return candidates.some(
    (value) => typeof value === "string" || (Array.isArray(value) && value.every((line) => typeof line === "string")),
  );
}

export function resolveVerificationOutput(
  knowledgeRoot: string,
  challenge: ChallengeSpec,
  attempt: Attempt,
): VerificationOutput | null {
  if (!challengeNeedsVerification(challenge)) return null;
  if (hasUsableVerificationOutput(attempt.verification_output_json)) {
    return attempt.verification_output_json;
  }
  if (attempt.submitted_at === null) return null;
  try {
    const verified = verifyPackagedPredictionChallenge(knowledgeRoot, challenge);
    return hasUsableVerificationOutput(verified.verificationOutput) ? verified.verificationOutput : null;
  } catch {
    return null;
  }
}

export interface AssistanceHistoryProjection {
  exposures: Array<{
    exposureType: string;
    sourceRef: string | null;
    occurredAt: string;
    content?: string;
    contentFormat?: string;
  }>;
  hints: Array<{ level: number; recordedAt: string }>;
  scaffolds: Array<{ stage: string; sourceRef: string | null; teachingArtifactId: string }>;
}

export function readAssistanceHistory(
  db: Database.Database,
  sessionId: number,
  resumed: ResumedSession,
): AssistanceHistoryProjection {
  const state = resumed.activeAttemptState;
  const artifactStmt = db.prepare("SELECT content, content_format FROM teaching_artifacts WHERE id = ?");
  const scaffolds = getSessionScaffoldPresentations(db, sessionId).map((item) => ({
    stage: item.stage,
    sourceRef: item.sourceRef,
    teachingArtifactId: item.teachingArtifactId,
  }));
  const exposures = (state?.exposureEvents ?? []).map((item) => {
    const artifact = item.teaching_artifact_id
      ? (artifactStmt.get(item.teaching_artifact_id) as { content?: string; content_format?: string } | undefined)
      : undefined;
    const content = typeof artifact?.content === "string"
      ? (artifact.content.length > MAX_EXPOSURE_CONTENT_CHARS
        ? artifact.content.slice(0, MAX_EXPOSURE_CONTENT_CHARS) + "..."
        : artifact.content)
      : null;
    return {
      exposureType: item.exposure_type,
      sourceRef: item.source_ref,
      occurredAt: item.occurred_at,
      ...(content !== null ? { content, contentFormat: artifact?.content_format ?? "markdown" } : {}),
    };
  });
  const hints = (state?.hintObservations ?? []).map((item) => ({
    level: item.level,
    recordedAt: item.recorded_at,
  }));
  return { exposures, hints, scaffolds };
}

export interface AnsweredSubquestionProjection {
  seq: number;
  purpose: "response" | "reconstruction";
  promptText: string;
  responseText: string;
  scopeNote: string | null;
  answeredAt: string | null;
}

export function readAnsweredSubquestions(db: Database.Database, attemptId: number): AnsweredSubquestionProjection[] {
  return getAttemptSubquestions(db, attemptId)
    .filter((q) => q.response_text !== null)
    .sort((a, b) => a.seq - b.seq)
    .map((q) => ({
      seq: q.seq,
      purpose: q.purpose,
      promptText: q.prompt_text,
      responseText: q.response_text!,
      scopeNote: q.scope_note ?? null,
      answeredAt: q.answered_at ?? null,
    }));
}

export interface CorrectionTarget {
  objectiveId: string;
  latestEvidenceEventId: string;
}

export function readCorrectionTargets(db: Database.Database, attemptId: number, challenge: ChallengeSpec): CorrectionTarget[] {
  const rows = db.prepare(`
    SELECT e.id, e.objective_id,
      COALESCE((
        SELECT r.action FROM evidence_revisions r
        WHERE r.evidence_event_id = e.id ORDER BY r.seq DESC LIMIT 1
      ), 'restore') AS latest_revision
    FROM evidence_events e
    WHERE e.attempt_id = ?
    ORDER BY e.seq DESC
  `).all(attemptId) as Array<{ id: string; objective_id: string; latest_revision: string }>;
  const latestByObjective = new Map<string, { id: string; latest_revision: string }>();
  for (const row of rows) {
    if (!latestByObjective.has(row.objective_id)) {
      latestByObjective.set(row.objective_id, { id: row.id, latest_revision: row.latest_revision });
    }
  }
  const targets: CorrectionTarget[] = [];
  for (const target of challenge.targets) {
    const latest = latestByObjective.get(target.objectiveId);
    if (latest && latest.latest_revision === "invalidate") {
      targets.push({ objectiveId: target.objectiveId, latestEvidenceEventId: latest.id });
    }
  }
  return targets;
}

export interface TrackedStateBase {
  captureContext?: RepositoryCaptureContext[];
  profile: string;
  goalId: string;
  sessionId: number | null;
  attemptId: number | null;
  practicalWork?: PracticalWorkPolicy | { preference: PracticalWorkPreference; source: "request" } | null;
}

export type TrackedSessionState =
  | (TrackedStateBase & {
      phase: "recommendation";
      source: "recommendation" | "replacement";
      intent: ChallengeIntent;
      intentBinding: string;
      activeClaims: Array<{ claimId: string; description: string; kind: string }>;
      availableScaffolds: Array<{ packId: string; title: string; stages: string[] }>;
      pedagogy: PedagogyDirective | null;
      reason?: string | null;
      bookmark?: GoalBookmark | null;
      calibratedMatch?: CalibratedPredictionCaseRef | null;
      staleReplacementCleared?: boolean;
    })
  | (TrackedStateBase & {
      phase: "needs_budget";
      suggestedMinutes: number | null;
      bookmark: GoalBookmark | null;
      staleReplacementCleared?: boolean;
    })
  | (TrackedStateBase & {
      phase: "no_action";
      mission: unknown;
      bookmark: GoalBookmark | null;
      staleReplacementCleared?: boolean;
    })
  | (TrackedStateBase & {
      phase: "awaiting_response";
      sessionId: number;
      attemptId: number;
      deliveryContext: DeliveryContext;
      designInterviewProbes: boolean;
      prompt: CleanPrompt;
      originalPublicPrompt: string | null;
      currentQuestion: CurrentQuestionMeta | null;
      currentQuestionSeq: number | null;
      presentation: QuestionPresentation;
      totalCriteria: number;
      stepProgress: { coveredCriteria: number; totalCriteria: number };
      structuralStepProgress: { assignedCriteria: number; totalCriteria: number };
      hasAssistance: boolean;
      exposureCount: number;
      hintCount: number;
      assistanceHistoryStatus: "none" | "ok";
      assistanceHistory: AssistanceHistoryProjection | null;
      availableScaffolds: Array<{ packId: string; title: string; stages: string[] }>;
      pedagogy: PedagogyDirective | null;
      answeredSubquestions: AnsweredSubquestionProjection[];
      bookmark: GoalBookmark | null;
    })
  | (TrackedStateBase & {
      phase: "awaiting_verification";
      sessionId: number;
      attemptId: number;
      objectiveIds: string[];
      submittedResponse: string | null;
      answeredSubquestions: AnsweredSubquestionProjection[];
      gradingBasis: VerificationBasis;
      verificationBasis: VerificationBasis;
    })
  | (TrackedStateBase & {
      phase: "awaiting_assessment";
      sessionId: number;
      attemptId: number;
      objectiveIds: string[];
      submittedResponse: string | null;
      answeredSubquestions: AnsweredSubquestionProjection[];
      gradingBasis: VerificationBasis;
      criteria: ChallengeCriterion[];
      verificationOutput: VerificationOutput | null;
    })
  | (TrackedStateBase & {
      phase: "needs_evidence_revision";
      sessionId: number;
      attemptId: number;
      correctionTargets: CorrectionTarget[];
    })
  | (TrackedStateBase & {
      phase: "feedback_repair";
      sessionId: number;
      attemptId: number;
      objectiveIds: string[];
      submittedResponse: string | null;
      criteria: ChallengeCriterion[];
      unmetCriteria: ChallengeCriterion[];
      feedback: SessionFeedback;
    })
  | (TrackedStateBase & {
      phase: "reconstruction";
      sessionId: number;
      attemptId: number;
      feedback: SessionFeedback;
      repairExplanation: string | null;
      reconstructionPrompt: CleanPrompt;
      bookmark: GoalBookmark | null;
      currentQuestion: CurrentQuestionMeta | null;
      currentQuestionSeq: number | null;
    })
  | (TrackedStateBase & {
      phase: "completion";
      feedbackClosed?: boolean;
      assessmentStatus?: "ungradable";
      feedback?: SessionFeedback | null;
    })
  | (TrackedStateBase & {
      phase: "pending_attempt";
      sessionId: number;
      pendingAttemptId: number | null;
      feedbackClosed?: boolean;
      assessmentStatus?: "ungradable";
      feedback?: SessionFeedback | null;
    })
  | (TrackedStateBase & {
      phase: "abandoned";
      sessionId: number;
    })
  | (TrackedStateBase & {
      phase: "replacement_cleared";
    });

/**
 * Project the current phase-safe state of a persisted session directly from
 * SQLite. Never leaks private rubric criteria or calibration before the
 * awaiting_assessment phase.
 */
export function withRepositoryCaptureContext(db: Database.Database, state: TrackedSessionState): TrackedSessionState {
  const objectiveIds = "intent" in state ? [state.intent.objectiveId]
    : "objectiveIds" in state ? state.objectiveIds
    : state.attemptId === null ? [] : (db.prepare(`
      SELECT target.objective_id FROM attempts attempt
      JOIN challenge_targets target ON target.challenge_id = attempt.challenge_id AND target.version = attempt.challenge_version
      WHERE attempt.id = ?`).all(state.attemptId) as { objective_id: string }[]).map(row => row.objective_id);
  const captureContext = objectiveIds.map(id => getRepositoryCaptureContext(db, id))
    .filter((context): context is RepositoryCaptureContext => context !== null);
  return captureContext.length ? { ...state, captureContext } : state;
}

export function projectSessionState(
  db: Database.Database,
  kernel: TeacherKernel,
  options: Parameters<typeof projectSavedSessionState>[2],
): TrackedSessionState {
  return withRepositoryCaptureContext(db, projectSavedSessionState(db, kernel, options));
}

function projectSavedSessionState(
  db: Database.Database,
  kernel: TeacherKernel,
  options: {
    profile: string;
    sessionId: number;
    knowledgeRoot: string;
    expectedAttemptId?: number | null;
    autoCloseCompleteFeedback?: boolean;
  },
): TrackedSessionState {
  const { profile, sessionId, knowledgeRoot, expectedAttemptId = null, autoCloseCompleteFeedback = false } = options;
  const session = getSession(db, sessionId);
  if (!session) {
    throw new Error(`Session not found: ${sessionId}`);
  }
  const practicalWork = getPracticalWorkPolicy(db, session.id);
  const bookmark = getGoalBookmark(db, session.goal_id) ?? null;

  if (session.phase === "complete") {
    return {
      phase: "completion",
      profile,
      goalId: session.goal_id,
      sessionId: session.id,
      attemptId: expectedAttemptId ?? session.active_attempt_id ?? null,
      practicalWork,
      feedbackClosed: true,
    };
  }

  const resumed = resumeSession(db, session.id);
  const attempt = resumed.activeAttempt;
  if (expectedAttemptId !== null && attempt && attempt.id !== expectedAttemptId) {
    return {
      phase: "pending_attempt",
      profile,
      goalId: session.goal_id,
      sessionId: session.id,
      attemptId: expectedAttemptId,
      pendingAttemptId: attempt.id,
      practicalWork,
    };
  }
  if (!attempt || attempt.challenge_id === null || attempt.challenge_version === null) {
    return {
      phase: "completion",
      profile,
      goalId: session.goal_id,
      sessionId: session.id,
      attemptId: expectedAttemptId ?? null,
      practicalWork,
    };
  }

  const challenge = kernel.getChallenge(attempt.challenge_id, attempt.challenge_version);
  if (!challenge) {
    throw new Error(`Frozen challenge not found for attempt ${attempt.id}`);
  }
  const feedback = getSessionFeedback(db, session.id);
  const presentation = getSessionQuestionPresentation(db, session.id);
  const answeredSubquestions = readAnsweredSubquestions(db, attempt.id);
  const objectiveIds = challenge.targets.map((target) => target.objectiveId);

  const submittedResponse = attempt.submitted_at !== null
    ? attempt.response_text
    : (feedback.nextAction === "collect_response" && presentation.kind === "answered" && presentation.purpose === "response"
      ? (answeredSubquestions.find((q) => q.seq === presentation.seq)?.responseText ?? null)
      : null);
  const hasCommittedWork = attempt.submitted_at !== null || submittedResponse !== null;

  const projectVerificationOrAssessment = (): TrackedSessionState => {
    const correctionTargets = readCorrectionTargets(db, attempt.id, challenge);
    const hasEvidence = correctionTargets.length > 0 || feedback.objectives.length > 0;
    if (hasEvidence) {
      return {
        phase: "needs_evidence_revision",
        profile,
        goalId: session.goal_id,
        sessionId: session.id,
        attemptId: attempt.id,
        practicalWork,
        correctionTargets,
      };
    }
    const gradingBasis = assessmentBasisForChallenge(challenge);
    const verificationOutput = resolveVerificationOutput(knowledgeRoot, challenge, attempt);
    if (challengeNeedsVerification(challenge) && !verificationOutput) {
      return {
        phase: "awaiting_verification",
        profile,
        goalId: session.goal_id,
        sessionId: session.id,
        attemptId: attempt.id,
        practicalWork,
        objectiveIds,
        submittedResponse,
        answeredSubquestions,
        gradingBasis,
        verificationBasis: challenge.verification.basis ?? gradingBasis,
      };
    }
    return {
      phase: "awaiting_assessment",
      profile,
      goalId: session.goal_id,
      sessionId: session.id,
      attemptId: attempt.id,
      practicalWork,
      objectiveIds,
      submittedResponse,
      answeredSubquestions,
      gradingBasis,
      criteria: challenge.rubric.criteria,
      verificationOutput,
    };
  };

  switch (feedback.nextAction) {
    case "collect_response": {
      if (hasCommittedWork) {
        return projectVerificationOrAssessment();
      }
      const isInterview = INTERVIEW_MODES.has(session.mode);
      const step = computeStepProgress(db, attempt);
      const state = resumed.activeAttemptState;
      const exposureCount = state?.exposureEvents.length ?? 0;
      const hintCount = state?.hintObservations.length ?? 0;
      const hasAssistance = exposureCount > 0 || hintCount > 0;
      const intent = kernel.getChallengeAuthoringContract(challenge.id, challenge.version);
      const firstObjective = challenge.targets[0] ? kernel.getLearningObjective(challenge.targets[0].objectiveId) : undefined;
      const scaffoldIntent = intent ?? (firstObjective ? { conceptId: firstObjective.concept_id, capabilityId: firstObjective.capability_id as ChallengeIntent["capabilityId"] } : null);
      const availableScaffolds = !isInterview && scaffoldIntent ? matchedScaffolds(kernel, scaffoldIntent) : [];
      let pedagogy = intent ? kernel.getPedagogyRecommendation(intent, { hasAssistance }) : null;
      // Imported exercises can have frozen transfer targets without a selection intent.
      if (!intent && scaffoldIntent && challenge.targets.some(target => target.novelty === "transfer")) {
        pedagogy = derivePedagogyDirective({
          intent: { deliveryContext: session.mode, novelty: "transfer", capabilityId: scaffoldIntent.capabilityId },
          interactionPreferences: getInteractionPreferences(db), hasAssistance,
        });
      }
      const currentQuestion = buildCurrentQuestionMeta(presentation);
      if (currentQuestion && state) {
        currentQuestion.openedAt = state.subquestions.find(q => q.seq === currentQuestion.seq)?.opened_at;
      }
      return {
        phase: "awaiting_response",
        profile,
        goalId: session.goal_id,
        sessionId: session.id,
        attemptId: attempt.id,
        deliveryContext: session.mode,
        designInterviewProbes: allowsDesignInterviewProbe(db, attempt.id),
        prompt: buildCleanPrompt(presentation, challenge.publicPrompt),
        originalPublicPrompt: challenge.publicPrompt?.trim() || null,
        currentQuestion,
        currentQuestionSeq: currentQuestion?.seq ?? null,
        presentation,
        totalCriteria: challenge.rubric.criteria.length,
        stepProgress: safeStepProgress(step),
        structuralStepProgress: structuralProgress(step),
        hasAssistance,
        exposureCount,
        hintCount,
        assistanceHistoryStatus: hasAssistance ? "ok" : "none",
        assistanceHistory: hasAssistance ? readAssistanceHistory(db, session.id, resumed) : null,
        availableScaffolds,
        pedagogy,
        practicalWork,
        answeredSubquestions: answeredSubquestions.filter((q) => q.purpose === "response"),
        bookmark,
      };
    }

    case "run_verification":
    case "assess_response":
      return projectVerificationOrAssessment();

    case "review_gap": {
      const unmetIds = new Set(
        feedback.objectives.flatMap((obj) => obj.criteria.filter((c) => c.status === "unmet").map((c) => c.id)),
      );
      return {
        phase: "feedback_repair",
        profile,
        goalId: session.goal_id,
        sessionId: session.id,
        attemptId: attempt.id,
        practicalWork,
        objectiveIds,
        submittedResponse,
        criteria: challenge.rubric.criteria,
        unmetCriteria: challenge.rubric.criteria.filter((c) => unmetIds.has(c.id)),
        feedback,
      };
    }

    case "reconstruct": {
      const currentQuestion = buildCurrentQuestionMeta(presentation);
      const repair = readAssistanceHistory(db, session.id, resumed).exposures
        .findLast(item => item.exposureType === "corrective_feedback_shown");
      return {
        phase: "reconstruction",
        profile,
        goalId: session.goal_id,
        sessionId: session.id,
        attemptId: attempt.id,
        practicalWork,
        feedback,
        repairExplanation: repair?.content ?? null,
        reconstructionPrompt: buildCleanPrompt(presentation, null),
        bookmark,
        currentQuestion,
        currentQuestionSeq: currentQuestion?.seq ?? null,
      };
    }

    case "complete_feedback":
    case "review_ungradable": {
      const ungradable = feedback.nextAction === "review_ungradable";
      if (autoCloseCompleteFeedback) {
        kernel.completeSessionFeedback(session.id);
        const closed = getSession(db, session.id)!;
        if (closed.phase === "complete") {
          return {
            phase: "completion",
            profile,
            goalId: session.goal_id,
            sessionId: session.id,
            attemptId: attempt.id,
            practicalWork,
            feedbackClosed: true,
            feedback,
            ...(ungradable ? { assessmentStatus: "ungradable" as const } : {}),
          };
        }
        return {
          phase: "pending_attempt",
          profile,
          goalId: session.goal_id,
          sessionId: session.id,
          attemptId: attempt.id,
          pendingAttemptId: closed.active_attempt_id ?? null,
          practicalWork,
          feedbackClosed: true,
          feedback,
          ...(ungradable ? { assessmentStatus: "ungradable" as const } : {}),
        };
      }
      return {
        phase: "completion",
        profile,
        goalId: session.goal_id,
        sessionId: session.id,
        attemptId: attempt.id,
        practicalWork,
        feedbackClosed: false,
        feedback,
        ...(ungradable ? { assessmentStatus: "ungradable" as const } : {}),
      };
    }

    case "none":
    default:
      return {
        phase: "completion",
        profile,
        goalId: session.goal_id,
        sessionId: session.id,
        attemptId: attempt.id,
        practicalWork,
        feedbackClosed: true,
      };
  }
}

/**
 * Derive the phase-safe state for an attempt (for example, when replaying an
 * already-committed operation whose session may have since advanced).
 */
export function projectAttemptState(
  db: Database.Database,
  kernel: TeacherKernel,
  options: {
    profile: string;
    attemptId: number;
    knowledgeRoot: string;
    autoCloseCompleteFeedback?: boolean;
  },
): TrackedSessionState {
  const attempt = getAttempt(db, options.attemptId);
  if (!attempt || attempt.session_id === null) {
    throw new Error(`Attempt not found or detached from session: ${options.attemptId}`);
  }
  return projectSessionState(db, kernel, {
    profile: options.profile,
    sessionId: attempt.session_id,
    knowledgeRoot: options.knowledgeRoot,
    expectedAttemptId: attempt.id,
    autoCloseCompleteFeedback: options.autoCloseCompleteFeedback,
  });
}
