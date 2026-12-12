/**
 * Database row types and Zod schemas for the tutor engine.
 *
 * Each table gets:
 *   1. A Zod schema that validates/coerces raw DB rows (SQLite stores
 *      JSON arrays as TEXT, booleans as 0/1, etc.)
 *   2. A TypeScript type inferred from the schema so the two never drift.
 *
 * The schemas are written for *DB → app* conversion.  When writing back,
 * call `.parse()` to ensure invariants hold before INSERT/UPDATE.
 */

import { z } from "zod";

// ─── Shared enums / constants ───────────────────────────────────────────────

export const DeliveryContext = z.enum([
  "learn",
  "practice",
  "review",
  "interview",
  "mock",
]);
export type DeliveryContext = z.infer<typeof DeliveryContext>;

export const TaskForm = z.enum([
  "explanation",
  "runtime_trace",
  "implementation",
  "debugging",
  "design",
]);
export type TaskForm = z.infer<typeof TaskForm>;

export const Novelty = z.enum(["same", "variant", "transfer"]);
export type Novelty = z.infer<typeof Novelty>;

export const VerificationBasis = z.enum([
  "deterministic_execution",
  "frozen_rubric",
  "human",
  "mixed",
]);
export type VerificationBasis = z.infer<typeof VerificationBasis>;

export const EvidenceResult = z.enum([
  "correct",
  "partially_correct",
  "incorrect",
  "ungradable",
]);
export type EvidenceResult = z.infer<typeof EvidenceResult>;

export const EvaluatorType = z.enum(["kernel", "agent", "llm", "human"]);
export type EvaluatorType = z.infer<typeof EvaluatorType>;

export const EvidenceRevisionAction = z.enum(["invalidate", "restore"]);
export type EvidenceRevisionAction = z.infer<typeof EvidenceRevisionAction>;

export const ChallengeAttemptDisposition = z.enum([
  "rejected_before_submission",
  "voided_after_submission",
]);
export type ChallengeAttemptDisposition = z.infer<typeof ChallengeAttemptDisposition>;

export const ChallengeRejectionReason = z.enum([
  "ambiguous",
  "unanswerable",
  "answer_leaking",
  "objective_mismatch",
  "task_form_mismatch",
  "fails_selected_weakness",
  "changed_surface_violation",
  "invalid_rubric",
  "verification_mismatch",
  "other_contract_violation",
]);
export type ChallengeRejectionReason = z.infer<typeof ChallengeRejectionReason>;

export const ChallengeDefectScope = z.enum(["attempt_context", "challenge_intrinsic"]);
export type ChallengeDefectScope = z.infer<typeof ChallengeDefectScope>;

export const ReviewRating = z.enum(["Again", "Hard", "Good"]);
export type ReviewRating = z.infer<typeof ReviewRating>;

export const ClaimKind = z.enum(["misconception", "error_claim"]);
export type ClaimKind = z.infer<typeof ClaimKind>;

export const ClaimDisposition = z.enum(["observed", "cleared"]);
export type ClaimDisposition = z.infer<typeof ClaimDisposition>;

export const MisconceptionDisposition = ClaimDisposition;
export type MisconceptionDisposition = ClaimDisposition;

export const WeaknessLifecycle = z.enum([
  "new",
  "recurring",
  "improving",
  "resolved",
  "retest",
]);
export type WeaknessLifecycle = z.infer<typeof WeaknessLifecycle>;

export const VerificationOutcome = z.enum(["passed", "failed"]);
// "passed" means the deterministic run completed and produced output. It says nothing
// about whether the learner's answer was correct; that lives in the assessment result.
export type VerificationOutcome = z.infer<typeof VerificationOutcome>;

export const HintScopeKind = z.enum(["objective", "criteria", "all_targets"]);
export type HintScopeKind = z.infer<typeof HintScopeKind>;

export const ExposureType = z.enum([
  "explanation_shown",
  "answer_revealed",
  "worked_example_shown",
  "corrective_feedback_shown",
  "solution_walkthrough",
]);
export type ExposureType = z.infer<typeof ExposureType>;

export const TeachingArtifactFormat = z.enum(["text", "markdown"]);
export type TeachingArtifactFormat = z.infer<typeof TeachingArtifactFormat>;

export const ReconstructionStatus = z.enum([
  "not_required",
  "required",
  "completed",
  "opted_out",
]);
export type ReconstructionStatus = z.infer<typeof ReconstructionStatus>;

export const InteractionInputMode = z.enum(["default", "speech_to_text"]);
export type InteractionInputMode = z.infer<typeof InteractionInputMode>;

export const QuestionChunking = z.enum(["default", "atomic"]);
export type QuestionChunking = z.infer<typeof QuestionChunking>;

export const PracticalWorkPreference = z.enum(["ask_first", "conversation_only"]);
export type PracticalWorkPreference = z.infer<typeof PracticalWorkPreference>;

export const RevisionNoteScopeKind = z.enum([
  "profile",
  "goal",
  "concept",
  "objective",
  "session",
  "current_focus",
  "focus_episode",
]);
export type RevisionNoteScopeKind = z.infer<typeof RevisionNoteScopeKind>;

export const Readiness = z.enum(["unknown", "exposed", "guided", "independent"]);
export type Readiness = z.infer<typeof Readiness>;

export const GoalImportance = z.enum(["core", "important", "supporting"]);
export type GoalImportance = z.infer<typeof GoalImportance>;

export const GoalTargetReadiness = z.enum(["guided", "independent"]);
export type GoalTargetReadiness = z.infer<typeof GoalTargetReadiness>;

export const PreparationPurpose = z.enum(["interview", "role_readiness", "long_term_mastery"]);
export type PreparationPurpose = z.infer<typeof PreparationPurpose>;

export const PreparationStrategy = z.enum(["learn", "refresh", "diagnose_first", "transfer_practice"]);
export type PreparationStrategy = z.infer<typeof PreparationStrategy>;

export const InitialDiagnosticKind = z.enum([
  "baseline",
  "refresh_check",
  "strength_check",
  "prerequisite_check",
  "transfer_check",
]);
export type InitialDiagnosticKind = z.infer<typeof InitialDiagnosticKind>;

export const TransferState = z.enum([
  "untested",
  "not_demonstrated",
  "demonstrated",
  "contradicted",
]);
export type TransferState = z.infer<typeof TransferState>;

export const DurabilityState = z.enum([
  "untested",
  "not_demonstrated",
  "demonstrated",
  "contradicted",
]);
export type DurabilityState = z.infer<typeof DurabilityState>;

export const ProblemType = z.enum([
  "coding",
  "conceptual",
  "mcq",
  "short-answer",
  "system-design",
]);
export type ProblemType = z.infer<typeof ProblemType>;

export const GapSource = z.enum(["job-hunter", "manual", "feed"]);
export type GapSource = z.infer<typeof GapSource>;

export const SignalSource = z.enum([
  "ai-feeds",
  "hn",
  "arxiv",
  "github",
  "manual",
]);
export type SignalSource = z.infer<typeof SignalSource>;

// ─── Helpers ────────────────────────────────────────────────────────────────

/**
 * SQLite stores JSON arrays as TEXT.  This schema accepts either a parsed
 * array or a JSON string and always yields `string[]`.
 */
const jsonArrayOfStrings = z
  .union([z.string(), z.array(z.string())])
  .transform((v: string | string[]) => (typeof v === "string" ? JSON.parse(v) : v))
  .pipe(z.array(z.string()));

/**
 * Same pattern for arrays of arbitrary objects (e.g. test_cases).
 */
const jsonArrayOfObjects = z
  .union([z.string(), z.array(z.record(z.string(), z.unknown()))])
  .transform((v: string | Record<string, unknown>[]) =>
    typeof v === "string" ? JSON.parse(v) : v,
  )
  .pipe(z.array(z.record(z.string(), z.unknown())));

const jsonRecord = z
  .union([z.string(), z.record(z.string(), z.unknown())])
  .transform((v: string | Record<string, unknown>) =>
    typeof v === "string" ? JSON.parse(v) : v,
  )
  .pipe(z.record(z.string(), z.unknown()));

const sqliteBoolean = z
  .union([z.boolean(), z.number().int().min(0).max(1)])
  .transform((v: boolean | number) => (typeof v === "boolean" ? v : v === 1));

export const VerificationOutputSchema = z.object({
  outcome: VerificationOutcome,
  basis: z.string().min(1),
  summary: z.string().min(1),
  details: z.record(z.string(), z.unknown()).default({}),
}).strict();
export type VerificationOutput = z.infer<typeof VerificationOutputSchema>;

const verificationOutputJson = z
  .union([z.string(), VerificationOutputSchema])
  .transform((v: string | VerificationOutput) =>
    typeof v === "string" ? JSON.parse(v) : v,
  )
  .pipe(VerificationOutputSchema);

export const ClaimObservationInputSchema = z.object({
  claimId: z.string().min(1),
  criterionId: z.string().min(1),
  disposition: ClaimDisposition,
  kind: ClaimKind.optional(),
  description: z.string().min(1).optional(),
  correctionStrategy: z.string().min(1).optional(),
  isBlocking: z.boolean().optional(),
}).strict();
export type ClaimObservationInput = z.infer<typeof ClaimObservationInputSchema>;

export const ObjectiveAssessmentResultSchema = z.object({
  objectiveId: z.string().min(1),
  result: EvidenceResult,
  criteriaMet: z.array(z.string().min(1)).default([]),
  criteriaUnmet: z.array(z.string().min(1)).default([]),
  claimObservations: z.array(ClaimObservationInputSchema).default([]),
  misconceptionsObserved: z.array(z.string().min(1)).default([]),
  misconceptionsCleared: z.array(z.string().min(1)).default([]),
  rationale: z.string().min(1),
}).strict();
export type ObjectiveAssessmentResult = z.infer<typeof ObjectiveAssessmentResultSchema>;

export const AssessmentResultSchema = z.object({
  evaluatorType: EvaluatorType,
  assessmentBasis: VerificationBasis,
  verificationOutput: VerificationOutputSchema.nullable().optional(),
  objectiveResults: z.array(ObjectiveAssessmentResultSchema).min(1),
}).strict();
export type AssessmentResult = z.infer<typeof AssessmentResultSchema>;
export type AssessmentResultInput = z.input<typeof AssessmentResultSchema>;

export const EvidenceCriteriaSnapshotSchema = z.object({
  met: z.array(z.string()),
  unmet: z.array(z.string()),
}).strict();
export type EvidenceCriteriaSnapshot = z.infer<typeof EvidenceCriteriaSnapshotSchema>;

const evidenceCriteriaJson = z
  .union([z.string(), EvidenceCriteriaSnapshotSchema])
  .transform((v: string | EvidenceCriteriaSnapshot) =>
    typeof v === "string" ? JSON.parse(v) : v,
  )
  .pipe(EvidenceCriteriaSnapshotSchema);

// ─── challenge contract ─────────────────────────────────────────────────────

export const ChallengeTargetSchema = z.object({
  objectiveId: z.string().min(1),
  novelty: Novelty,
  criterionIds: z.array(z.string().min(1)).min(1),
}).strict();
export type ChallengeTarget = z.infer<typeof ChallengeTargetSchema>;

/** IDs for newly authored study criteria. Stored and imported rubrics may use other IDs. */
export const AuthoredCriterionIdSchema = z.string().min(1).max(64).regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/);

export const ChallengeCriterionSchema = z.object({
  id: z.string().min(1),
  objectiveId: z.string().min(1),
  required: z.boolean(),
  description: z.string().min(1),
  acceptableVariants: z.array(z.string()).default([]),
  claimIds: z.array(z.string().min(1)).default([]),
}).strict();
export type ChallengeCriterion = z.infer<typeof ChallengeCriterionSchema>;

export const ChallengeRubricSchema = z.object({
  id: z.string().min(1),
  version: z.number().int().positive(),
  criteria: z.array(ChallengeCriterionSchema).min(1),
}).strict();
export type ChallengeRubric = z.infer<typeof ChallengeRubricSchema>;

export const HintLadderSchema = z.object({
  L1: z.string().min(1).optional(),
  L2: z.string().min(1).optional(),
  L3: z.string().min(1).optional(),
  L4: z.string().min(1).optional(),
  L5: z.string().min(1).optional(),
}).strict();
export type HintLadder = z.infer<typeof HintLadderSchema>;

export const VerificationSpecSchema = z.object({
  required: z.boolean(),
  basis: VerificationBasis,
}).strict();
export type VerificationSpec = z.infer<typeof VerificationSpecSchema>;

export const TaskIdentitySchema = z.object({
  familyId: z.string().trim().min(1).max(128),
  transferBasis: z.string().trim().min(1).max(1024).optional(),
}).strict();
export type TaskIdentity = z.infer<typeof TaskIdentitySchema>;

export const ChallengeSpecSchema = z.object({
  id: z.string().min(1),
  version: z.number().int().positive(),
  sourceProblemId: z.string().min(1).nullable().optional(),
  publicPrompt: z.string().min(1),
  taskForm: TaskForm,
  deliveryContext: DeliveryContext,
  timeBudgetMinutes: z.number().int().positive().nullable().optional(),
  targets: z.array(ChallengeTargetSchema).min(1),
  rubric: ChallengeRubricSchema,
  hintLadder: HintLadderSchema.default({}),
  verification: VerificationSpecSchema,
  gradingBasis: VerificationBasis.optional(),
  privateSolutionRef: z.string().min(1).nullable().optional(),
  taskIdentity: TaskIdentitySchema.optional(),
}).strict();
export type ChallengeSpec = z.infer<typeof ChallengeSpecSchema>;
export type ChallengeSpecInput = z.input<typeof ChallengeSpecSchema>;

export const HintScopeSchema = z.union([
  z.object({ objectiveId: z.string().min(1) }).strict(),
  z.object({ criterionIds: z.array(z.string().min(1)).min(1) }).strict(),
  z.object({ allTargets: z.literal(true) }).strict(),
]);
export type HintScope = z.infer<typeof HintScopeSchema>;

// ─── topics ─────────────────────────────────────────────────────────────────

export const TopicSchema = z.object({
  id: z.string(),
  name: z.string(),
  goal: z.string().nullable().default(null),
  deadline: z.string().nullable().default(null),
  created_at: z.string().nullable().default(null),
});
export type Topic = z.infer<typeof TopicSchema>;

export const GoalSchema = z.object({
  id: z.string(),
  name: z.string(),
  target: z.string().nullable().default(null),
  deadline: z.string().nullable().default(null),
  purpose: PreparationPurpose,
  target_role: z.string().nullable().default(null),
  target_outcome: z.string().nullable().default(null),
  minutes_per_day: z.number().int().positive().nullable().default(null),
  days_per_week: z.number().int().min(1).max(7).nullable().default(null),
  minutes_per_week: z.number().int().positive().nullable().default(null),
  bookmark_note: z.string().nullable().default(null),
  bookmark_next_move: z.string().nullable().default(null),
  parked_session_id: z.number().int().positive().nullable().default(null),
  bookmark_updated_at: z.string().nullable().default(null),
  confirmed_at: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type Goal = z.infer<typeof GoalSchema>;

// ─── concepts ───────────────────────────────────────────────────────────────

export const ConceptSchema = z.object({
  id: z.string(),
  topic_id: z.string(),
  title: z.string(),
  difficulty: z.number().int().default(1),
  prerequisites: jsonArrayOfStrings.default([]),
  tags: jsonArrayOfStrings.default([]),
  file_path: z.string().nullable().default(null),
  source: z.string().nullable().default(null),
  source_id: z.string().nullable().default(null),
  created_at: z.string().nullable().default(null),
});
export type Concept = z.infer<typeof ConceptSchema>;

// ─── kernel objective identity ───────────────────────────────────────────────

export const CapabilitySchema = z.object({
  id: z.string(),
  description: z.string(),
  is_core: sqliteBoolean,
  created_at: z.string(),
});
export type Capability = z.infer<typeof CapabilitySchema>;

export const LearningObjectiveSchema = z.object({
  id: z.string(),
  concept_id: z.string(),
  capability_id: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type LearningObjective = z.infer<typeof LearningObjectiveSchema>;

export const GoalObjectiveSchema = z.object({
  goal_id: z.string(),
  objective_id: z.string(),
  is_active: sqliteBoolean,
  importance: GoalImportance,
  target_readiness: GoalTargetReadiness,
  require_transfer: sqliteBoolean,
  require_durability: sqliteBoolean,
  preparation_strategy: PreparationStrategy.nullable().default(null),
  initial_diagnostic_kind: InitialDiagnosticKind.nullable().default(null),
  created_at: z.string(),
  updated_at: z.string(),
});
export type GoalObjective = z.infer<typeof GoalObjectiveSchema>;

export const GoalPreparationSchema = z.object({
  goal_id: z.string(),
  purpose: PreparationPurpose,
  target_role: z.string().nullable().default(null),
  target_outcome: z.string().nullable().default(null),
  minutes_per_day: z.number().int().positive().nullable().default(null),
  days_per_week: z.number().int().min(1).max(7).nullable().default(null),
  minutes_per_week: z.number().int().positive().nullable().default(null),
  confirmed_at: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type GoalPreparation = z.infer<typeof GoalPreparationSchema>;

export const StudyFocusEpisodeSchema = z.object({
  id: z.string(),
  goal_id: z.string(),
  label: z.string().nullable().default(null),
  target_objective_ids: jsonArrayOfStrings,
  resolved_objective_ids: jsonArrayOfStrings,
  opened_at: z.string(),
  closed_at: z.string().nullable().default(null),
});
export type StudyFocusEpisode = z.infer<typeof StudyFocusEpisodeSchema>;

export const ObjectiveProjectionSchema = z.object({
  objective_id: z.string(),
  readiness: Readiness,
  historical_highest_readiness: Readiness,
  transfer_state: TransferState,
  durability_state: DurabilityState,
  blocking_misconception_count: z.number().int().nonnegative(),
  recent_failure: sqliteBoolean,
  last_qualifying_evidence_at: z.string().nullable().default(null),
  last_event_seq: z.number().int().nonnegative(),
  projector_version: z.string(),
  rebuilt_at: z.string(),
});
export type ObjectiveProjection = z.infer<typeof ObjectiveProjectionSchema>;

// ─── sessions ───────────────────────────────────────────────────────────────

export const SessionPhase = z.enum([
  "idle",
  "challenge_prepared",
  "awaiting_response",
  "awaiting_verification",
  "awaiting_assessment",
  "feedback",
  "complete",
]);
export type SessionPhase = z.infer<typeof SessionPhase>;

export const SessionPendingAction = z.enum([
  "none",
  "collect_response",
  "run_verification",
  "assess_response",
  "present_feedback",
]);
export type SessionPendingAction = z.infer<typeof SessionPendingAction>;

export const SessionSchema = z.object({
  id: z.number().int(),
  goal_id: z.string(),
  mode: DeliveryContext,
  started_at: z.string().nullable().default(null),
  ended_at: z.string().nullable().default(null),
  phase: SessionPhase.default("idle"),
  pending_action: SessionPendingAction.default("none"),
  active_challenge_id: z.string().nullable().default(null),
  active_challenge_version: z.number().int().positive().nullable().default(null),
  active_attempt_id: z.number().int().positive().nullable().default(null),
  reconstruction_status: ReconstructionStatus.default("not_required"),
  practical_work: PracticalWorkPreference.nullable().default(null),
});
export type Session = z.infer<typeof SessionSchema>;

export const InteractionPreferencesRowSchema = z.object({
  singleton: z.literal(1),
  input_mode: InteractionInputMode,
  question_chunking: QuestionChunking,
  source: z.literal("learner_explicit"),
  updated_at: z.string(),
  practical_work: PracticalWorkPreference,
});
export type InteractionPreferencesRow = z.infer<typeof InteractionPreferencesRowSchema>;

// ─── synced_gaps ────────────────────────────────────────────────────────────

export const SyncedGapSchema = z.object({
  id: z.number().int(),
  job_id: z.string(),
  skill: z.string(),
  frequency: z.number().int().default(1),
  source: GapSource.default("job-hunter"),
  synced_at: z.string().nullable().default(null),
});
export type SyncedGap = z.infer<typeof SyncedGapSchema>;

// ─── synced_signals ─────────────────────────────────────────────────────────

export const SyncedSignalSchema = z.object({
  id: z.number().int(),
  source_id: z.string(),
  title: z.string(),
  url: z.string().nullable().default(null),
  score: z.number().nullable().default(null),
  concept_ids: jsonArrayOfStrings.default([]),
  source: SignalSource.default("ai-feeds"),
  synced_at: z.string().nullable().default(null),
});
export type SyncedSignal = z.infer<typeof SyncedSignalSchema>;

// ─── problems ───────────────────────────────────────────────────────────────

export const ProblemSchema = z.object({
  id: z.string(),
  type: ProblemType,
  title: z.string(),
  description: z.string(),
  difficulty: z.number().int().default(1),
  tags: jsonArrayOfStrings.default([]),
  test_cases: jsonArrayOfObjects.default([]),
  rubric: z.string().nullable().default(null),
  concept_id: z.string().nullable().default(null),
  source: z.string().nullable().default(null),
  external_id: z.string().nullable().default(null),
});
export type Problem = z.infer<typeof ProblemSchema>;

export const QuestionBankItemRowSchema = z.object({
  id: z.string(),
  topic_id: z.string(),
  concept_id: z.string(),
  concept_title: z.string(),
  concept_difficulty: z.number().int().default(1),
  concept_prerequisites: jsonArrayOfStrings.default([]),
  concept_tags: jsonArrayOfStrings.default([]),
  capability_id: z.string(),
  task_form: TaskForm,
  delivery_context: DeliveryContext,
  prompt: z.string(),
  criterion: z.string(),
  acceptable_variants_json: jsonArrayOfStrings.default([]),
  difficulty: z.number().int().default(1),
  tags_json: jsonArrayOfStrings.default([]),
  time_budget_minutes: z.number().int().positive().nullable().default(null),
  verification_required: sqliteBoolean,
  verification_basis: VerificationBasis,
  grading_basis: VerificationBasis,
  private_solution_ref: z.string().nullable().default(null),
  source: z.string(),
  external_id: z.string(),
  created_at: z.string(),
});
export type QuestionBankItemRow = z.infer<typeof QuestionBankItemRowSchema>;

// ─── frozen challenge persistence ───────────────────────────────────────────

export const ChallengeVersionRowSchema = z.object({
  challenge_id: z.string(),
  version: z.number().int().positive(),
  source_problem_id: z.string().nullable().default(null),
  public_prompt: z.string(),
  task_form: TaskForm,
  delivery_context: DeliveryContext,
  time_budget_minutes: z.number().int().positive().nullable().default(null),
  rubric_id: z.string(),
  rubric_version: z.number().int().positive(),
  hint_ladder_json: jsonRecord,
  verification_required: sqliteBoolean,
  verification_basis: VerificationBasis,
  grading_basis: VerificationBasis,
  authoring_contract_json: z.string().nullable().default(null),
  private_solution_ref: z.string().nullable().default(null),
  is_frozen: sqliteBoolean,
  created_at: z.string(),
});
export type ChallengeVersionRow = z.infer<typeof ChallengeVersionRowSchema>;

export const ChallengeTargetRowSchema = z.object({
  challenge_id: z.string(),
  version: z.number().int().positive(),
  objective_id: z.string(),
  novelty: Novelty,
  position: z.number().int().nonnegative(),
});
export type ChallengeTargetRow = z.infer<typeof ChallengeTargetRowSchema>;

export const ChallengeCriterionRowSchema = z.object({
  challenge_id: z.string(),
  version: z.number().int().positive(),
  criterion_id: z.string(),
  objective_id: z.string(),
  required: sqliteBoolean,
  description: z.string(),
  acceptable_variants_json: jsonArrayOfStrings,
  claim_ids_json: jsonArrayOfStrings,
  position: z.number().int().nonnegative(),
});
export type ChallengeCriterionRow = z.infer<typeof ChallengeCriterionRowSchema>;

// ─── attempts ───────────────────────────────────────────────────────────────

export const AttemptSchema = z.object({
  id: z.number().int(),
  challenge_id: z.string().nullable().default(null),
  challenge_version: z.number().int().positive().nullable().default(null),
  session_id: z.number().int().nullable().default(null),
  response_text: z.string().nullable().default(null),
  artifact_ref_json: jsonRecord.nullable().default(null),
  verification_output_json: verificationOutputJson.nullable().default(null),
  reconstruction_response_text: z.string().nullable().default(null),
  time_spent_seconds: z.number().int().nullable().default(null),
  started_at: z.string(),
  submitted_at: z.string().nullable().default(null),
  created_at: z.string(),
});
export type Attempt = z.infer<typeof AttemptSchema>;

export const ChallengeAttemptDispositionRowSchema = z.object({
  attempt_id: z.number().int().positive(),
  disposition: ChallengeAttemptDisposition,
  reason_code: ChallengeRejectionReason,
  defect_scope: ChallengeDefectScope,
  detail: z.string(),
  created_at: z.string(),
});
export type ChallengeAttemptDispositionRow = z.infer<typeof ChallengeAttemptDispositionRowSchema>;

// ─── interaction provenance ─────────────────────────────────────────────────

export const HintObservationSchema = z.object({
  seq: z.number().int(),
  attempt_id: z.number().int(),
  level: z.number().int().min(1).max(5),
  scope_kind: HintScopeKind,
  objective_id: z.string().nullable().default(null),
  criterion_ids_json: jsonArrayOfStrings.nullable().default(null),
  recorded_at: z.string(),
});
export type HintObservation = z.infer<typeof HintObservationSchema>;

const AttemptSubquestionBaseSchema = z.object({
  seq: z.number().int().positive(),
  attempt_id: z.number().int().positive(),
  prompt_text: z.string().min(1),
  response_text: z.string().nullable(),
  opened_at: z.string(),
  answered_at: z.string().nullable(),
  purpose: z.enum(["response", "reconstruction"]),
  context_text: z.string().min(1),
  superseded_at: z.string().nullable(),
});

export const AttemptSubquestionSchema = z.discriminatedUnion("question_chunking", [
  AttemptSubquestionBaseSchema.extend({
    question_chunking: z.literal("default"),
    scope_criterion_id: z.null(),
    scope_note: z.null(),
  }),
  AttemptSubquestionBaseSchema.extend({
    question_chunking: z.literal("atomic"),
    scope_criterion_id: z.string().min(1),
    scope_note: z.string().min(1),
  }),
]);
export type AttemptSubquestion = z.infer<typeof AttemptSubquestionSchema>;

export const TeachingArtifactSchema = z.object({
  id: z.string(),
  content: z.string(),
  content_format: TeachingArtifactFormat,
  created_at: z.string(),
});
export type TeachingArtifact = z.infer<typeof TeachingArtifactSchema>;

export const ExposureEventSchema = z.object({
  seq: z.number().int(),
  objective_id: z.string(),
  session_id: z.number().int().nullable().default(null),
  challenge_id: z.string().nullable().default(null),
  challenge_version: z.number().int().positive().nullable().default(null),
  attempt_id: z.number().int().nullable().default(null),
  exposure_type: ExposureType,
  source_ref: z.string().nullable().default(null),
  teaching_artifact_id: z.string().nullable().default(null),
  occurred_at: z.string(),
});
export type ExposureEvent = z.infer<typeof ExposureEventSchema>;

export const RevisionNoteSchema = z.object({
  id: z.string(),
  scope_kind: RevisionNoteScopeKind,
  scope_json: jsonRecord,
  title: z.string(),
  markdown: z.string(),
  source_state_json: jsonRecord,
  source_refs_json: jsonRecord,
  generated_at: z.string(),
});
export type RevisionNote = z.infer<typeof RevisionNoteSchema>;

// ─── evidence / correction / misconception state ───────────────────────────

export const EvidenceEventSchema = z.object({
  seq: z.number().int(),
  id: z.string(),
  objective_id: z.string(),
  supersedes_event_id: z.string().nullable().default(null),
  session_id: z.number().int().nullable().default(null),
  problem_id: z.string().nullable().default(null),
  attempt_id: z.number().int().nullable().default(null),
  task_id: z.string(),
  task_version: z.number().int().positive(),
  rubric_id: z.string().nullable().default(null),
  rubric_version: z.number().int().positive().nullable().default(null),
  task_form: TaskForm,
  delivery_context: DeliveryContext,
  result: EvidenceResult,
  hint_level: z.number().int().min(0).max(5),
  novelty: Novelty,
  retrieval_valid: sqliteBoolean,
  delay_anchor_at: z.string().nullable().default(null),
  delay_seconds: z.number().int().nonnegative().nullable().default(null),
  assessment_basis: VerificationBasis,
  evaluator_type: EvaluatorType,
  criteria_json: evidenceCriteriaJson,
  rationale: z.string(),
  performed_at: z.string(),
  created_at: z.string(),
});
export type EvidenceEvent = z.infer<typeof EvidenceEventSchema>;

export const EvidenceRevisionSchema = z.object({
  seq: z.number().int(),
  evidence_event_id: z.string(),
  action: EvidenceRevisionAction,
  reason: z.string(),
  created_at: z.string(),
});
export type EvidenceRevision = z.infer<typeof EvidenceRevisionSchema>;

export const ClaimSchema = z.object({
  id: z.string(),
  concept_id: z.string(),
  kind: ClaimKind,
  description: z.string(),
  correction_strategy: z.string().nullable().default(null),
  is_blocking: sqliteBoolean,
  created_at: z.string(),
});
export type Claim = z.infer<typeof ClaimSchema>;

export const ClaimObservationSchema = z.object({
  seq: z.number().int(),
  claim_id: z.string(),
  objective_id: z.string(),
  evidence_event_id: z.string(),
  criterion_id: z.string(),
  disposition: ClaimDisposition,
  created_at: z.string(),
});
export type ClaimObservation = z.infer<typeof ClaimObservationSchema>;

export const MisconceptionSchema = ClaimSchema;
export type Misconception = Claim;

export const MisconceptionObservationSchema = ClaimObservationSchema;
export type MisconceptionObservation = ClaimObservation;

export const WeaknessProjectionSchema = z.object({
  key: z.string(),
  objective_id: z.string(),
  category: z.string(),
  lifecycle: WeaknessLifecycle,
  last_event_seq: z.number().int().nonnegative(),
  projector_version: z.string(),
  rebuilt_at: z.string(),
});
export type WeaknessProjection = z.infer<typeof WeaknessProjectionSchema>;

// ─── objective scheduler state ──────────────────────────────────────────────

export const ReviewEventSchema = z.object({
  seq: z.number().int().positive(),
  objective_id: z.string(),
  evidence_event_id: z.string(),
  rating: ReviewRating,
  mapper_version: z.string(),
  reviewed_at: z.string(),
  scheduler_version: z.string(),
  parameters_json: jsonRecord,
});
export type ReviewEvent = z.infer<typeof ReviewEventSchema>;

export const ReviewCardSchema = z.object({
  objective_id: z.string(),
  due_at: z.string(),
  card_json: jsonRecord,
  last_rating: ReviewRating.nullable().default(null),
  source_review_seq: z.number().int().positive(),
  scheduler_version: z.string(),
  updated_at: z.string(),
});
export type ReviewCard = z.infer<typeof ReviewCardSchema>;

// ─── Schema registry (convenient for generic helpers) ───────────────────────

export const schemas = {
  topics: TopicSchema,
  goals: GoalSchema,
  concepts: ConceptSchema,
  capabilities: CapabilitySchema,
  learning_objectives: LearningObjectiveSchema,
  goal_objectives: GoalObjectiveSchema,
  study_focus_episodes: StudyFocusEpisodeSchema,
  objective_projections: ObjectiveProjectionSchema,
  sessions: SessionSchema,
  interaction_preferences: InteractionPreferencesRowSchema,
  synced_gaps: SyncedGapSchema,
  synced_signals: SyncedSignalSchema,
  problems: ProblemSchema,
  question_bank_items: QuestionBankItemRowSchema,
  challenge_versions: ChallengeVersionRowSchema,
  challenge_targets: ChallengeTargetRowSchema,
  challenge_criteria: ChallengeCriterionRowSchema,
  attempts: AttemptSchema,
  challenge_attempt_dispositions: ChallengeAttemptDispositionRowSchema,
  hint_observations: HintObservationSchema,
  attempt_subquestions: AttemptSubquestionSchema,
  teaching_artifacts: TeachingArtifactSchema,
  exposure_events: ExposureEventSchema,
  revision_notes: RevisionNoteSchema,
  evidence_events: EvidenceEventSchema,
  evidence_revisions: EvidenceRevisionSchema,
  claims: ClaimSchema,
  claim_observations: ClaimObservationSchema,
  weakness_projections: WeaknessProjectionSchema,
  review_events: ReviewEventSchema,
  review_cards: ReviewCardSchema,
} as const;

export type TableName = keyof typeof schemas;

/** Row type for a given table name. */
export type RowOf<T extends TableName> = z.infer<(typeof schemas)[T]>;
