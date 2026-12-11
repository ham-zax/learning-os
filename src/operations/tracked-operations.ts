/**
 * One managed-profile operation service for tracked recommendation, challenge
 * authoring, rejection and recovery. No transport, tool names or JSON-RPC.
 * The kernel owns learner evidence; the journal owns durable intent receipts.
 */
import type Database from "better-sqlite3";
import { z } from "zod";
import { getGoal, getInteractionPreferences, getPracticalWorkPolicy, getSession, listGoals } from "../db/database.js";
import { ChallengeDefectScope, ChallengeRejectionReason, DeliveryContext, PracticalWorkPreference, type Attempt, type ChallengeSpecInput } from "../db/types.js";
import { OperationError } from "../errors.js";
import { getClaim, getEffectiveClaimObservations } from "../kernel/evidence.js";
import { getAttempt, getChallengeAttemptDisposition, resumeSession } from "../kernel/foundation.js";
import { allowsDesignInterviewProbe, getAttemptSubquestions, getSessionQuestionPresentation } from "../kernel/questions.js";
import { findCalibratedPredictionCase } from "../knowledge/challenge-calibration.js";
import { openProfileDatabase, resolveProfile } from "../profile/index.js";
import { ChallengeIntentSchema, type ChallengeIntent } from "../selection/types.js";
import type { StudyContinuation } from "../study/continuation.js";
import { createTeacherKernel, type TeacherKernel } from "../teacher.js";
import { computeStepProgress, matchedScaffolds, openCalibratedEpisode, openStudyEpisode, safeStepProgress, structuralProgress } from "./episode.js";
import { isIntentOperationCommitted } from "./intent-recovery.js";
import { createIntentStore, hashPayload, type IntentBinding, type JournalOperation, type OperationInput } from "./intent-store.js";

const text = z.string().refine(value => value.trim().length > 0);
const positive = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const scope = { profile: text.optional(), goalId: text.optional() };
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
}).strict().refine(input => !input.oneEpisode || input.availableMinutes === undefined);
const criterionSchema = z.object({
  id: text.transform(value => value.trim()).pipe(z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/i)),
  description: text.transform(value => value.trim()),
  claimIds: z.array(text.transform(value => value.trim())).optional(),
}).strict();
const openSchema = z.object({
  ...scope,
  intentBinding: text.transform(value => value.trim()),
  promptText: text.transform(value => value.trim()),
  contextText: text.transform(value => value.trim()).optional(),
  criteria: z.array(criterionSchema).min(1).max(5).refine(items => new Set(items.map(item => item.id)).size === items.length),
  minutes: positive.optional(),
}).strict();
const rejectSchema = z.object({
  ...scope,
  attemptId: positive,
  reason: ChallengeRejectionReason,
  defectScope: ChallengeDefectScope,
  detail: text.transform(value => value.trim()),
  expectedQuestionSeq: positive.optional(),
}).strict();
const clearSchema = z.object(scope).strict();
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

function fail(code: string, details?: Record<string, unknown>): never {
  throw new OperationError(code, code, false, details);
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

/** A change to the authoritative goal/session/evidence snapshot invalidates an
 * unconsumed authorization. Keep its digest order stable across recovery.
 */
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
  if (continuation.kind === "resume") fail("CONTINUATION_BLOCKED", {
    reason: continuation.reason, sessionId: continuation.commitment.sessionId,
  });
}

/** The tracked response path must not disclose a rubric before commitment.
 * Internal kernel readers remain available to operation executors.
 */
function visibleContinuation(continuation: StudyContinuation) {
  if (continuation.kind !== "resume" || continuation.commitment.alreadySubmitted) return continuation;
  const { criteria, ...commitment } = continuation.commitment;
  return { ...continuation, commitment: { ...commitment, totalCriteria: criteria.length } };
}

type OpenOperation = Extract<OperationInput, { kind: "open" }>;
type RejectOperation = Extract<OperationInput, { kind: "reject" }>;
function openLiveState(db: Database.Database, kernel: TeacherKernel, receipt: OpenOperation["receipt"], intent: ChallengeIntent) {
  const session = getSession(db, receipt.sessionId);
  const attempt = getAttempt(db, receipt.attemptId);
  if (session && attempt && attempt.submitted_at === null && session.phase === "awaiting_response") {
    const resumed = resumeSession(db, session.id);
    if (resumed.activeAttempt?.id === attempt.id) {
      const step = computeStepProgress(db, attempt);
      const state = resumed.activeAttemptState;
      const exposureCount = state?.exposureEvents.length ?? 0;
      const hintCount = state?.hintObservations.length ?? 0;
      return {
        status: "awaiting_response" as const, designInterviewProbes: allowsDesignInterviewProbe(db, attempt.id),
        sessionPhase: session.phase, deliveryContext: session.mode, presentation: kernel.getSessionQuestionPresentation(session.id),
        availableScaffolds: matchedScaffolds(kernel, intent), pedagogy: kernel.getPedagogyRecommendation(intent),
        stepProgress: safeStepProgress(step), structuralStepProgress: structuralProgress(step),
        hasAssistance: exposureCount > 0 || hintCount > 0, exposureCount, hintCount,
        answeredSubquestions: getAttemptSubquestions(db, attempt.id)
          .filter(q => q.purpose === "response" && q.response_text !== null)
          .map(q => ({ seq: q.seq, promptText: q.prompt_text, responseText: q.response_text, scopeNote: q.scope_note ?? null })),
        practicalWork: getPracticalWorkPolicy(db, session.id),
      };
    }
  }
  return { status: "advanced" as const, sessionPhase: session?.phase ?? "unknown", submitted: attempt ? attempt.submitted_at !== null : null, activeAttemptId: session?.active_attempt_id ?? null };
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

export interface TrackedOperationsOptions {
  dataDir: string;
  knowledgeRoot: string;
  coreRevision: string;
  bindingStorePath: string;
  /** Injection only for disposable failure/expiry probes. */
  intentStore?: ReturnType<typeof createIntentStore> | null;
  onOperationBoundary?: (kind: "open" | "reject", stage: "journal_prepared" | "core_committed" | "journal_completed") => void;
}

export function createTrackedOperations({ dataDir, knowledgeRoot, coreRevision, bindingStorePath, intentStore, onOperationBoundary = () => {} }: TrackedOperationsOptions) {
  const store = intentStore ?? createIntentStore({ path: bindingStorePath, coreRevision });

  function profileOperation<T>(profile: string | undefined, write: boolean, action: (db: Database.Database, selected: string, kernel: TeacherKernel) => T): T {
    let db: Database.Database;
    let selected: string;
    try {
      selected = resolveProfile(profile, { dataDir }).id;
      db = openProfileDatabase(selected, { dataDir });
    } catch {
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
      store.abort(operation.operationId);
      return null;
    }
    store.complete(operation);
    return operation.receipt;
  }

  function recoverPending(profile?: string, observe?: (operation: JournalOperation, error: unknown | null, elapsedMs: number) => void) {
    for (const operation of store.pendingOperations()) {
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
    store.prepare(operation);
    onOperationBoundary(operation.kind, "journal_prepared");
    return operation;
  }

  function complete(operation: OperationInput) {
    onOperationBoundary(operation.kind, "core_committed");
    store.complete(operation);
    onOperationBoundary(operation.kind, "journal_completed");
  }

  function openResult(operation: OpenOperation, intent: ChallengeIntent, replayed: boolean) {
    const { receipt } = operation;
    return profileOperation(receipt.profile, false, (db, _profile, kernel) => {
      const challenge = kernel.getChallenge(receipt.challengeId, receipt.challengeVersion);
      if (!challenge) fail("VALIDATION_FAILED");
      // The immutable receipt contains identity, not cached teaching state.
      // Derive the present view from the durable attempt on every response.
      return {
        receipt: {
          operationId: operation.operationId, profile: receipt.profile, goalId: intent.goalId, sessionId: receipt.sessionId, attemptId: receipt.attemptId,
          challengeId: receipt.challengeId, challengeVersion: receipt.challengeVersion, publicPrompt: challenge.publicPrompt,
        },
        state: openLiveState(db, kernel, receipt, intent), replayed,
      };
    });
  }

  function open(raw: unknown) {
    const input = parse(openSchema, raw);
    const binding = store.peek(input.intentBinding);
    if (!binding || (input.profile !== undefined && input.profile !== binding.profile) ||
        (input.goalId !== undefined && input.goalId !== binding.goalId)) fail("INTENT_MISMATCH");
    if (binding.coreRevision !== coreRevision || binding.contractVersion !== store.contractVersion) fail("STALE_INTENT");
    const { intent, effective, anchor } = bindingState(binding);
    const criteria = input.criteria.map(({ id, description, claimIds }) => ({ id, description, ...(claimIds?.length ? { claimIds } : {}) }));
    const payloadHash = hashPayload({ promptText: input.promptText, contextText: input.contextText ?? null, criteria, minutes: input.minutes ?? null });
    const { operationId, existing, blocked } = store.openOperationFor(binding);
    if (blocked) fail("BINDING_CONFLICT");
    const previous = reconcile(existing);
    if (previous) {
      if (!existing || existing.kind !== "open" || existing.payloadHash !== payloadHash) fail("BINDING_CONFLICT");
      return openResult(existing, intent, true);
    }
    if (store.isExpired(binding)) fail("STALE_INTENT", { reason: "expired" });

    const challengeId = `authored:${intent.conceptId}:${operationId.slice(0, 24)}`;
    const preference = effective.practicalWork?.preference ?? "ask_first";
    const publicPrompt = input.contextText && !input.contextText.includes(input.promptText)
      ? `${input.contextText}\n\n${input.promptText}` : input.promptText;
    const challengeSpec: ChallengeSpecInput = {
      id: challengeId, version: 1, publicPrompt, taskForm: intent.taskForm, deliveryContext: intent.deliveryContext,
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
      if (input.minutes !== undefined && input.minutes !== effective.minutes) fail("INTENT_MISMATCH");
      if (preference === "conversation_only" && (challengeSpec.taskForm === "implementation" || challengeSpec.verification.required)) fail("PRACTICAL_WORK_DEFERRED", {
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
    const { operationId, existing } = store.operationFor("reject", profile, attemptId);
    const previous = reconcile(existing);
    if (previous) {
      if (!existing || existing.kind !== "reject" || existing.payloadHash !== payloadHash) fail("ATTEMPT_MISMATCH");
      return { receipt: { ...existing.receipt, operationId }, replayed: true };
    }
    const operation = profileOperation(profile, true, (db, selected, kernel) => {
      const attempt = getAttempt(db, attemptId);
      const session = attempt?.session_id != null ? getSession(db, attempt.session_id) : undefined;
      if (!attempt || !session || session.active_attempt_id !== attemptId || (goalId !== undefined && goalId !== session.goal_id)) fail("ATTEMPT_MISMATCH");
      if (attempt.submitted_at === null && expectedQuestionSeq !== undefined) {
        const presentation = getSessionQuestionPresentation(db, session.id);
        if (presentation.kind !== "question" || presentation.seq !== expectedQuestionSeq) fail("STALE_ATTEMPT", { currentQuestionSeq: "seq" in presentation ? presentation.seq : null });
      }
      const contract = attempt.challenge_id === null || attempt.challenge_version === null ? null : kernel.getChallengeAuthoringContract(attempt.challenge_id, attempt.challenge_version);
      if (!contract) fail("MISSING_AUTHORING_CONTRACT", { attemptId, submitted: attempt.submitted_at !== null, recovery: rejectionRecovery(db, attempt) });
      if (attempt.submitted_at !== null && reason === "fails_selected_weakness") fail("REJECTION_REFUSED", { reason, recovery: "Finish the submitted assessment and leave the weakness unresolved." });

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
    const target = profileOperation(input.profile, false, (db, profile) => {
      const goals = listGoals(db);
      const goalId = input.goalId ?? (goals.length === 1 ? goals[0]!.id : undefined);
      if (!goalId || !getGoal(db, goalId)) fail("INVALID_ARGUMENT");
      return { profile, goalId };
    });
    // Resolve a previously interrupted reject before cancelling its obligation.
    recoverPending(target.profile);
    return { ...target, ...store.clearReplacement(target.profile, target.goalId) };
  }

  function replacementVerdict(db: Database.Database, kernel: TeacherKernel, binding: IntentBinding, goalId: string, requestedPracticalWork?: z.infer<typeof PracticalWorkPreference>) {
    const stale = (reason: string) => ({ status: "stale" as const, reason });
    if (binding.coreRevision !== coreRevision || binding.contractVersion !== store.contractVersion) return stale("contract_changed");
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

  function resume(raw: unknown = {}) {
    const input = parse(resumeSchema, raw);
    const { profile: profileId, autoOpenCalibrated, resumeParked, ...continuationArgs } = input;
    recoverPending(profileId);
    return profileOperation(profileId, true, (db, profile, kernel) => {
      const continuation = kernel.getStudyContinuation({ ...continuationArgs, resumeParked: resumeParked === true });
      if (continuation.kind === "resume") return { profile, continuation: visibleContinuation(continuation) };
      const goalId = continuation.kind === "needs_budget" ? continuation.goalId : continuation.mission.goalId;
      const replacement = store.pendingReplacement(profile, goalId, binding => replacementVerdict(db, kernel, binding, goalId, input.practicalWork));
      if (replacement?.binding) {
        const { intent, effective } = bindingState(replacement.binding);
        return { profile, continuation, replacementObligation: {
          intent, activeClaims: activeClaims(db, intent), intentBinding: replacement.binding.bindingId,
          practicalWork: effective.practicalWork, availableScaffolds: matchedScaffolds(kernel, intent), pedagogy: kernel.getPedagogyRecommendation(intent),
        } };
      }
      const stale = replacement?.status === "stale" ? { staleReplacementCleared: true } : {};
      if (resumeParked === undefined && continuation.kind !== "needs_budget") {
        const parked = kernel.getStudyContinuation(continuationArgs);
        if (parked.kind === "resume") return { profile, continuation: visibleContinuation(parked), ...stale };
      }
      if (continuation.kind !== "recommend") return { profile, continuation, ...stale };
      const intent = continuation.item.intent;
      const calibratedMatch = findCalibratedPredictionCase(knowledgeRoot, intent, kernel.getChallenge);
      const availableScaffolds = matchedScaffolds(kernel, intent);
      const practicalWork = continuation.practicalWork;
      if (autoOpenCalibrated && calibratedMatch) {
        if (practicalWork.preference === "conversation_only") fail("PRACTICAL_WORK_DEFERRED", { practicalWork });
        const opened = openCalibratedEpisode(db, kernel, { knowledgeRoot, intent, match: calibratedMatch, practicalWork: practicalWork.preference, minutes: continuation.item.minutes });
        // The operation response does not need the frozen private rubric or calibration.
        return { profile, kind: "opened" as const, calibratedMatch, availableScaffolds, intent,
          session: opened.session, attempt: { id: opened.attempt.id }, publicPrompt: opened.challenge.publicPrompt,
          totalCriteria: opened.challenge.rubric.criteria.length, presentation: opened.presentation,
          practicalWork: getPracticalWorkPolicy(db, opened.session.id), pedagogy: continuation.pedagogy, ...stale };
      }
      const binding = store.issue({
        source: "recommendation", profile, goalId, intent,
        effective: { practicalWork, deliveryContext: intent.deliveryContext, transferDeliveryContext: input.transferDeliveryContext,
          resumeParked: resumeParked === true, minutes: input.availableMinutes ?? continuation.item.minutes, oneEpisode: input.oneEpisode === true },
        anchor: bindingAnchor(db, kernel, goalId),
      });
      return { profile, continuation, calibratedMatch, availableScaffolds, intentBinding: binding.bindingId, activeClaims: activeClaims(db, intent), ...stale };
    });
  }

  return { open, reject, resume, clearReplacement, recoverPending, close: () => store.close() };
}
