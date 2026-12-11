/**
 * Single authoritative public MCP tool contract for Learning OS.
 *
 * Each tool has one Zod schema used for both runtime validation and advertised
 * JSON Schema generation (via Zod v4 `z.toJSONSchema`). No caller-controlled
 * database paths or filesystem roots are exposed.
 */
import { z } from "zod";
import {
  ChallengeDefectScope,
  ChallengeRejectionReason,
  DeliveryContext,
  EvidenceResult,
  EvidenceRevisionAction,
  ObjectiveAssessmentResultSchema,
  PracticalWorkPreference,
} from "../db/types.js";

const nonEmpty = z.string().min(1);
const positiveInt = z.number().int().positive();
const nonNegativeInt = z.number().int().nonnegative();
const profileScope = {
  profile: nonEmpty.optional(),
  goalId: nonEmpty.optional(),
};

export const AdhocModeHintSchema = z.enum(["adaptive", "explain", "stepwise"]);
export const QuestioningPreferenceSchema = z.enum(["auto", "none", "guided"]);
export const PacePreferenceSchema = z.enum(["standard", "slow"]);
export const DepthPreferenceSchema = z.enum(["overview", "standard", "deep"]);

const teachingPreferences = {
  modeHint: AdhocModeHintSchema.optional(),
  questioning: QuestioningPreferenceSchema.optional(),
  pace: PacePreferenceSchema.optional(),
  depth: DepthPreferenceSchema.optional(),
};
const nonBlank = nonEmpty.regex(/\S/);
const teachingQuestion = nonBlank.max(4096);

export const TeachTopicSchema = z.object({
  question: teachingQuestion,
  ...teachingPreferences,
}).strict();

export const TeachCodebaseSchema = z.object({
  repo: nonBlank.max(128),
  question: teachingQuestion,
  focusPath: nonBlank.max(240).optional(),
  startLine: positiveInt.optional(),
  ...teachingPreferences,
}).strict();

export const StudyResumeSchema = z.object({
  ...profileScope,
  now: nonEmpty.optional(),
  minutes: positiveInt.optional(),
  oneEpisode: z.boolean().optional(),
  resumeParked: z.boolean().optional(),
  practicalWork: PracticalWorkPreference.optional(),
  deliveryContext: DeliveryContext.optional(),
  transferDeliveryContext: DeliveryContext.optional(),
  autoOpenCalibrated: z.boolean().optional(),
}).strict();

const CriterionInputSchema = z.object({
  id: z.string().min(1).max(64),
  description: z.string().min(1).max(512),
  claimIds: z.array(nonEmpty).optional(),
}).strict();

export const StudyOpenSchema = z.object({
  ...profileScope,
  intentBinding: nonEmpty,
  promptText: z.string().min(1).max(2048),
  contextText: z.string().min(1).max(4096).optional(),
  criteria: z.array(CriterionInputSchema).min(1).max(5),
  minutes: positiveInt.optional(),
}).strict();

export const StudyRespondSchema = z.object({
  ...profileScope,
  action: z.enum(["commit", "advance_step", "clarify", "split"]),
  attemptId: positiveInt,
  expectedQuestionSeq: positiveInt,
  responseText: nonEmpty.optional(),
  splitCompletion: z.enum(["combined_answer_complete", "learner_ended_partial"]).optional(),
  followUpQuestion: nonEmpty.optional(),
  promptText: z.string().min(1).max(1024).optional(),
  nextPromptText: z.string().min(1).max(1024).optional(),
  scopeNote: z.string().min(1).max(512).optional(),
  criterionIndex: nonNegativeInt.optional(),
  interactionKind: z.enum(["design_probe"]).optional(),
}).strict();

const ClaimObservationSchema = z.object({
  claimId: nonEmpty,
  criterionId: nonEmpty,
  disposition: z.enum(["observed", "cleared"]),
  description: nonEmpty.optional(),
  correctionStrategy: nonEmpty.optional(),
}).strict();

const ObjectiveGradeSchema = z.object({
  objectiveId: nonEmpty,
  result: EvidenceResult,
  rationale: nonEmpty.optional(),
}).strict();

export const StudyAssessSchema = z.object({
  ...profileScope,
  attemptId: positiveInt,
  metCriterionIds: z.array(nonEmpty),
  result: EvidenceResult.optional(),
  objectiveGrades: z.array(ObjectiveGradeSchema).min(1).optional(),
  rationale: nonEmpty.optional(),
  claimObservations: z.array(ClaimObservationSchema).optional(),
  learnerConfidence: z.enum(["low", "medium", "high"]).optional(),
  responseText: nonEmpty.optional(),
  closeIfComplete: z.boolean().optional(),
}).strict();

export const StudyAssistSchema = z.object({
  ...profileScope,
  kind: z.enum(["teach_first", "hint", "scaffold"]),
  attemptId: positiveInt,
  requestText: nonEmpty.optional(),
  explanation: nonEmpty.optional(),
  exposureType: z.enum(["worked_example_shown", "explanation_shown", "answer_revealed", "solution_walkthrough"]).optional(),
  level: z.number().int().min(1).max(5).optional(),
  packId: nonEmpty.optional(),
  stage: z.enum(["worked_example", "completion"]).optional(),
}).strict();

export const StudyRepairSchema = z.object({
  ...profileScope,
  action: z.enum(["repair", "reconstruct", "close_feedback"]),
  attemptId: positiveInt.optional(),
  sessionId: positiveInt.optional(),
  explanation: nonEmpty.optional(),
  reconstructionQuestion: nonEmpty.optional(),
  outcome: z.enum(["completed", "opted_out"]).optional(),
  responseText: nonEmpty.optional(),
  activeTimeSeconds: nonNegativeInt.optional(),
}).strict();

export const StudyLifecycleSchema = z.object({
  ...profileScope,
  action: z.enum(["reject", "revise", "park", "unpark", "abandon"]),
  attemptId: positiveInt.optional(),
  sessionId: positiveInt.optional(),
  expectedQuestionSeq: positiveInt.optional(),
  reason: ChallengeRejectionReason.or(nonEmpty).optional(),
  defectScope: ChallengeDefectScope.optional(),
  detail: nonEmpty.optional(),
  evidenceEventId: nonEmpty.optional(),
  revisionAction: EvidenceRevisionAction.optional(),
  correctedObjectiveResult: ObjectiveAssessmentResultSchema.optional(),
  note: nonEmpty.optional(),
  nextMove: nonEmpty.optional(),
}).strict();

export const StudyStatusSchema = z.object({
  ...profileScope,
  now: nonEmpty.optional(),
}).strict();

export const StudySettingsSchema = z.object({
  ...profileScope,
  scope: z.enum(["profile", "session"]).optional(),
  sessionId: positiveInt.optional(),
  clearSessionPracticalWork: z.boolean().optional(),
  questionChunking: z.enum(["default", "atomic"]).optional(),
  practicalWork: PracticalWorkPreference.optional(),
  inputMode: z.enum(["default", "speech_to_text"]).optional(),
  focusObjectiveIds: z.array(nonEmpty).min(1).optional(),
  focusLabel: nonEmpty.optional(),
  clearFocus: z.boolean().optional(),
}).strict();

export const StudyNotesSchema = z.object({
  profile: nonEmpty.optional(),
  action: z.enum(["evidence_receipt", "get_context", "save", "list", "get"]),
  objectiveId: nonEmpty.optional(),
  noteId: nonEmpty.optional(),
  scopeKind: z.enum(["profile", "goal", "concept", "objective", "session", "current_focus", "focus_episode"]).optional(),
  scopeId: nonEmpty.optional(),
  markdown: z.string().min(1).max(16384).optional(),
  title: z.string().min(1).max(200).optional(),
  maxInteractions: z.number().int().min(1).max(40).optional(),
}).strict();

export const PUBLIC_TOOL_SCHEMAS = {
  teach_topic: TeachTopicSchema,
  teach_codebase: TeachCodebaseSchema,
  study_resume: StudyResumeSchema,
  study_open: StudyOpenSchema,
  study_respond: StudyRespondSchema,
  study_assess: StudyAssessSchema,
  study_assist: StudyAssistSchema,
  study_repair: StudyRepairSchema,
  study_lifecycle: StudyLifecycleSchema,
  study_status: StudyStatusSchema,
  study_settings: StudySettingsSchema,
  study_notes: StudyNotesSchema,
} as const;

export type PublicToolName = keyof typeof PUBLIC_TOOL_SCHEMAS;

export interface McpToolDefinition {
  name: PublicToolName;
  description: string;
  inputSchema: Record<string, unknown>;
}

function toInputSchema(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema, { unrepresentable: "any" }) as Record<string, unknown>;
  delete json.$schema;
  return json;
}

export function buildPublicToolCatalog(configuredRepos: readonly string[] = []): McpToolDefinition[] {
  const repoHint = configuredRepos.length > 0
    ? ` Configured repos: ${configuredRepos.join(", ")}.`
    : "";
  return [
    {
      name: "teach_topic",
      description: "One-off conceptual teaching across any subject without accessing tracked learner databases.",
      inputSchema: toInputSchema(TeachTopicSchema),
    },
    {
      name: "teach_codebase",
      description: `Inspect pinned source excerpts from an approved local repository.${repoHint}`,
      inputSchema: toInputSchema(TeachCodebaseSchema),
    },
    {
      name: "study_resume",
      description: "Start or resume tracked study; returns phase-safe state, recommendation binding, or calibrated episode.",
      inputSchema: toInputSchema(StudyResumeSchema),
    },
    {
      name: "study_open",
      description: "Register and open a frozen challenge from a bound recommendation or replacement.",
      inputSchema: toInputSchema(StudyOpenSchema),
    },
    {
      name: "study_respond",
      description: "Commit a learner answer, advance a step or design probe, clarify ambiguity, or split a question.",
      inputSchema: toInputSchema(StudyRespondSchema),
    },
    {
      name: "study_assess",
      description: "Record criterion-level assessment on a committed attempt with idempotent retry and conflict checks.",
      inputSchema: toInputSchema(StudyAssessSchema),
    },
    {
      name: "study_assist",
      description: "Record pre-response assistance (teach_first, hint, or scaffold) before displaying material.",
      inputSchema: toInputSchema(StudyAssistSchema),
    },
    {
      name: "study_repair",
      description: "Record corrective repair, resolve reconstruction, or close completed feedback.",
      inputSchema: toInputSchema(StudyRepairSchema),
    },
    {
      name: "study_lifecycle",
      description: "Reject a defective challenge, revise recorded evidence, or park, unpark, or abandon a session.",
      inputSchema: toInputSchema(StudyLifecycleSchema),
    },
    {
      name: "study_status",
      description: "Read saved study progress, open or parked sessions, due reviews, weaknesses, and reliance.",
      inputSchema: toInputSchema(StudyStatusSchema),
    },
    {
      name: "study_settings",
      description: "Update lasting study preferences, active focus, or session practical-work policy.",
      inputSchema: toInputSchema(StudySettingsSchema),
    },
    {
      name: "study_notes",
      description: "Read objective evidence receipts or inspect, list, get, and save revision notes.",
      inputSchema: toInputSchema(StudyNotesSchema),
    },
  ];
}
