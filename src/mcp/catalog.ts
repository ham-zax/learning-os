/**
 * Single authoritative public MCP tool contract for Learning OS.
 *
 * Each tool has one Zod schema used for both runtime validation and advertised
 * JSON Schema generation (via Zod v4 `z.toJSONSchema`). No caller-controlled
 * database paths or filesystem roots are exposed.
 */
import { z } from "zod";
import {
  AuthoredCriterionIdSchema,
  ChallengeDefectScope,
  ChallengeRejectionReason,
  DeliveryContext,
  EvidenceResult,
  EvidenceRevisionAction,
  ObjectiveAssessmentResultSchema,
  PracticalWorkPreference,
  TaskIdentitySchema,
} from "../db/types.js";
import {
  OnboardingConfirmInputSchema,
  OnboardingProposeInputSchema,
} from "../operations/onboarding.js";
import { StudyProfileSchema } from "../operations/profile-operations.js";
import {
  RepoCaptureConfirmObjectSchema,
  RepoCaptureProposeObjectSchema,
} from "../operations/repo-capture.js";

export { StudyProfileSchema };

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
  modeHint: AdhocModeHintSchema.optional().describe(
    "Omit by default. Set explain only if learner explicitly asks for no questions; never for summaries.",
  ),
  questioning: QuestioningPreferenceSchema.optional().describe(
    "Omit by default (auto). Set none only if learner explicitly refuses questions; never for summaries.",
  ),
  pace: PacePreferenceSchema.optional().describe(
    "Omit unless learner explicitly asks to slow down (one distinction per turn).",
  ),
  depth: DepthPreferenceSchema.optional().describe(
    "Omit unless learner explicitly asks for overview or deep detail.",
  ),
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
  id: AuthoredCriterionIdSchema,
  description: z.string().min(1).max(512),
  claimIds: z.array(nonEmpty).optional(),
}).strict();

export const StudyOpenSchema = z.object({
  ...profileScope,
  intentBinding: nonEmpty,
  promptText: z.string().min(1).max(2048),
  contextText: z.string().min(1).max(4096).optional(),
  criteria: z.array(CriterionInputSchema).min(1).max(5),
  taskIdentity: TaskIdentitySchema.optional(),
  minutes: positiveInt.optional(),
}).strict();

export const StudyRespondSchema = z.discriminatedUnion("action", [
  z.object({
    ...profileScope,
    action: z.literal("commit"),
    attemptId: positiveInt,
    expectedQuestionSeq: positiveInt,
    responseText: nonEmpty,
    splitCompletion: z.enum(["combined_answer_complete", "learner_ended_partial"]).optional(),
  }).strict(),
  z.object({
    ...profileScope,
    action: z.literal("advance_step"),
    attemptId: positiveInt,
    expectedQuestionSeq: positiveInt,
    responseText: nonEmpty,
    nextPromptText: z.string().min(1).max(1024),
    criterionIndex: nonNegativeInt.optional(),
    scopeNote: z.string().min(1).max(512).optional(),
    interactionKind: z.enum(["design_probe"]).optional(),
  }).strict(),
  z.object({
    ...profileScope,
    action: z.literal("clarify"),
    attemptId: positiveInt,
    expectedQuestionSeq: positiveInt,
    responseText: nonEmpty,
    followUpQuestion: nonEmpty,
  }).strict(),
  z.object({
    ...profileScope,
    action: z.literal("split"),
    attemptId: positiveInt,
    expectedQuestionSeq: positiveInt,
    promptText: z.string().min(1).max(1024),
    scopeNote: z.string().min(1).max(512),
    criterionIndex: nonNegativeInt.optional(),
  }).strict(),
]);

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
  activeTimeSeconds: nonNegativeInt.optional(),
}).strict();

export const StudyAssistSchema = z.discriminatedUnion("kind", [
  z.object({
    ...profileScope,
    kind: z.literal("teach_first"),
    attemptId: positiveInt,
    requestText: nonEmpty.optional(),
    explanation: nonEmpty,
    exposureType: z.enum(["worked_example_shown", "explanation_shown", "answer_revealed", "solution_walkthrough"]).optional(),
  }).strict(),
  z.object({
    ...profileScope,
    kind: z.literal("hint"),
    attemptId: positiveInt,
    level: z.number().int().min(1).max(5),
  }).strict(),
  z.object({
    ...profileScope,
    kind: z.literal("scaffold"),
    attemptId: positiveInt,
    packId: nonEmpty,
    stage: z.enum(["worked_example", "completion"]),
  }).strict(),
]);

const sessionScope = { ...profileScope, sessionId: positiveInt.optional(), attemptId: positiveInt.optional() };
const feedbackScope = { ...sessionScope, activeTimeSeconds: nonNegativeInt.optional() };

export const StudyRepairSchema = z.discriminatedUnion("action", [
  z.object({
    ...feedbackScope,
    action: z.literal("repair"),
    attemptId: positiveInt,
    explanation: nonEmpty,
    reconstructionQuestion: nonEmpty.optional(),
  }).strict(),
  z.object({
    ...feedbackScope,
    action: z.literal("reconstruct"),
    attemptId: positiveInt,
    outcome: z.enum(["completed", "opted_out"]),
    responseText: nonEmpty.optional(),
  }).strict(),
  z.object({
    ...feedbackScope,
    action: z.literal("close_feedback"),
  }).strict(),
]).superRefine((value, ctx) => {
  if (value.action === "close_feedback" && value.sessionId === undefined && value.attemptId === undefined) {
    ctx.addIssue({ code: "custom", path: ["sessionId"], message: "Provide sessionId or attemptId for close_feedback." });
  }
});

export const StudyLifecycleSchema = z.discriminatedUnion("action", [
  z.object({
    ...sessionScope,
    action: z.literal("reject"),
    attemptId: positiveInt,
    reason: ChallengeRejectionReason,
    defectScope: ChallengeDefectScope,
    detail: nonEmpty,
    expectedQuestionSeq: positiveInt.optional(),
  }).strict(),
  z.object({
    ...sessionScope,
    action: z.literal("revise"),
    evidenceEventId: nonEmpty,
    revisionAction: EvidenceRevisionAction,
    reason: nonEmpty,
    correctedObjectiveResult: ObjectiveAssessmentResultSchema.optional(),
  }).strict(),
  z.object({
    ...sessionScope,
    action: z.literal("park"),
    note: nonEmpty.optional(),
    nextMove: nonEmpty.optional(),
  }).strict(),
  z.object({
    ...sessionScope,
    action: z.literal("unpark"),
    note: nonEmpty.optional(),
    nextMove: nonEmpty.optional(),
  }).strict(),
  z.object({
    ...sessionScope,
    action: z.literal("abandon"),
  }).strict(),
]);

export const StudyStatusSchema = z.object({
  view: z.enum(["summary", "progress"]).optional(),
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

const NoteScopeKindSchema = z.enum([
  "profile",
  "goal",
  "concept",
  "objective",
  "session",
  "current_focus",
  "focus_episode",
]);

export const StudyNotesSchema = z.discriminatedUnion("action", [
  z.object({
    profile: nonEmpty.optional(),
    action: z.literal("evidence_receipt"),
    objectiveId: nonEmpty,
  }).strict(),
  z.object({
    profile: nonEmpty.optional(),
    action: z.literal("get_context"),
    scopeKind: NoteScopeKindSchema,
    scopeId: nonEmpty.optional(),
    maxInteractions: z.number().int().min(1).max(40).optional(),
  }).strict(),
  z.object({
    profile: nonEmpty.optional(),
    action: z.literal("save"),
    scopeKind: NoteScopeKindSchema,
    scopeId: nonEmpty.optional(),
    markdown: z.string().min(1).max(16384),
    title: z.string().min(1).max(200).optional(),
    maxInteractions: z.number().int().min(1).max(40).optional(),
  }).strict(),
  z.object({
    profile: nonEmpty.optional(),
    action: z.literal("list"),
  }).strict(),
  z.object({
    profile: nonEmpty.optional(),
    action: z.literal("get"),
    noteId: nonEmpty,
  }).strict(),
]);

export const StudyOnboardSchema = z.discriminatedUnion("action", [
  OnboardingProposeInputSchema.extend({ action: z.literal("propose") }),
  OnboardingConfirmInputSchema.extend({ action: z.literal("confirm") }),
]);

export const StudyCaptureSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("list_repos") }),
  RepoCaptureProposeObjectSchema.extend({ action: z.literal("propose") }),
  RepoCaptureConfirmObjectSchema.extend({ action: z.literal("confirm") }),
]).superRefine((value, ctx) => {
  if (value.action !== "list_repos" && value.endLine !== undefined && value.startLine !== undefined && value.endLine < value.startLine) {
    ctx.addIssue({ code: "custom", path: ["endLine"], message: "The end line must be at or after the start line." });
  }
});

export const PUBLIC_TOOL_SCHEMAS = {
  teach_topic: TeachTopicSchema,
  teach_codebase: TeachCodebaseSchema,
  study_onboard: StudyOnboardSchema,
  study_profile: StudyProfileSchema,
  study_capture: StudyCaptureSchema,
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

/** Clients such as ChatGPT treat an unlabelled tool as one that changes data, and ask before each call. */
const READ_ONLY = { readOnlyHint: true } as const;

export interface McpToolDefinition {
  name: PublicToolName | import("../learner/catalog.js").LearnerToolName;
  description: string;
  annotations?: { readOnlyHint: true };
  inputSchema: Record<string, unknown>;
}

type JsonRecord = Record<string, unknown>;

function isJsonRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function countRefUses(node: unknown, counts: Map<string, number>): void {
  if (Array.isArray(node)) {
    for (const item of node) countRefUses(item, counts);
    return;
  }
  if (!isJsonRecord(node)) return;
  if (typeof node.$ref === "string" && node.$ref.startsWith("#/$defs/")) {
    const key = node.$ref.slice("#/$defs/".length);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (const [k, v] of Object.entries(node)) {
    if (k === "$defs") continue;
    countRefUses(v, counts);
  }
}

function resolveTopRef(node: unknown, defs: JsonRecord): unknown {
  if (isJsonRecord(node) && typeof node.$ref === "string" && node.$ref.startsWith("#/$defs/")) {
    const key = node.$ref.slice("#/$defs/".length);
    if (isJsonRecord(defs[key])) return resolveTopRef(defs[key], defs);
  }
  return node;
}

function replaceRefs(
  node: unknown,
  defs: JsonRecord,
  inlineKeys: Set<string>,
  renameMap?: Map<string, string>,
  depth = 0,
): unknown {
  if (depth > 16) return node;
  if (Array.isArray(node)) {
    return node.map((item) => replaceRefs(item, defs, inlineKeys, renameMap, depth + 1));
  }
  if (!isJsonRecord(node)) return node;
  if (typeof node.$ref === "string" && node.$ref.startsWith("#/$defs/")) {
    const key = node.$ref.slice("#/$defs/".length);
    if (inlineKeys.has(key) && isJsonRecord(defs[key])) {
      const target = replaceRefs(defs[key], defs, inlineKeys, renameMap, depth + 1);
      if (isJsonRecord(target)) {
        const rest = Object.fromEntries(
          Object.entries(node)
            .filter(([k]) => k !== "$ref")
            .map(([k, v]) => [k, replaceRefs(v, defs, inlineKeys, renameMap, depth + 1)]),
        );
        return { ...target, ...rest };
      }
      return target;
    }
    if (renameMap?.has(key)) {
      const rest = Object.fromEntries(
        Object.entries(node)
          .filter(([k]) => k !== "$ref")
          .map(([k, v]) => [k, replaceRefs(v, defs, inlineKeys, renameMap, depth + 1)]),
      );
      return { $ref: `#/$defs/${renameMap.get(key)!}`, ...rest };
    }
  }
  const out: JsonRecord = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === "$defs") continue;
    out[k] = replaceRefs(v, defs, inlineKeys, renameMap, depth + 1);
  }
  return out;
}

function compactDefs(root: JsonRecord): JsonRecord {
  if (!isJsonRecord(root.$defs)) return root;
  let current: JsonRecord = root;
  for (let pass = 0; pass < 6; pass += 1) {
    if (!isJsonRecord(current.$defs)) break;
    const defs = current.$defs;
    const counts = new Map<string, number>();
    countRefUses(current, counts);
    for (const defVal of Object.values(defs)) countRefUses(defVal, counts);
    const inlineKeys = new Set<string>();
    const refLen = '{"$ref":"#/$defs/d0"}'.length;
    for (const [key, val] of Object.entries(defs)) {
      const uses = counts.get(key) ?? 0;
      const serializedLen = JSON.stringify(val).length;
      if (uses <= 1 || serializedLen * uses <= refLen * uses + serializedLen + 6) {
        inlineKeys.add(key);
      }
    }
    if (inlineKeys.size === 0) break;
    const nextRoot = replaceRefs(current, defs, inlineKeys) as JsonRecord;
    const remainingDefs: JsonRecord = {};
    for (const [key, val] of Object.entries(defs)) {
      if (!inlineKeys.has(key)) {
        remainingDefs[key] = replaceRefs(val, defs, inlineKeys);
      }
    }
    const finalCounts = new Map<string, number>();
    countRefUses(nextRoot, finalCounts);
    for (const defVal of Object.values(remainingDefs)) countRefUses(defVal, finalCounts);
    const prunedDefs = Object.fromEntries(
      Object.entries(remainingDefs).filter(([key]) => (finalCounts.get(key) ?? 0) > 0),
    );
    if (Object.keys(prunedDefs).length > 0) {
      nextRoot.$defs = prunedDefs;
    }
    current = nextRoot;
  }
  if (isJsonRecord(current.$defs)) {
    const curDefs = current.$defs;
    const keys = Object.keys(curDefs);
    const rename = new Map(keys.map((key, index) => [key, `d${index}`]));
    const nextRoot = replaceRefs(current, curDefs, new Set(), rename) as JsonRecord;
    nextRoot.$defs = Object.fromEntries(
      keys.map((key, index) => [
        `d${index}`,
        replaceRefs(curDefs[key], curDefs, new Set(), rename),
      ]),
    );
    current = nextRoot;
  }
  return current;
}

function foldDiscriminatedObjectUnion(json: JsonRecord): JsonRecord {
  const defs = isJsonRecord(json.$defs) ? json.$defs : {};
  const rawVariants = Array.isArray(json.oneOf) ? json.oneOf : Array.isArray(json.anyOf) ? json.anyOf : null;
  if (json.type !== undefined || !rawVariants || rawVariants.length === 0) {
    return json;
  }
  const variants = rawVariants.map((branch) => resolveTopRef(branch, defs));
  if (!variants.every((branch) => isJsonRecord(branch) && branch.type === "object" && isJsonRecord(branch.properties))) {
    return json;
  }
  const branches = variants as Array<JsonRecord & { properties: JsonRecord; required?: string[] }>;
  const firstProps = branches[0]!.properties;
  const disc = Object.keys(firstProps).find((key) =>
    branches.every((branch) => isJsonRecord(branch.properties[key]) && typeof branch.properties[key].const === "string"),
  );
  if (!disc) return json;

  const branchRequiredSets = branches.map((branch) => new Set(Array.isArray(branch.required) ? branch.required : []));
  const allKeys: string[] = [];
  for (const branch of branches) {
    for (const key of Object.keys(branch.properties)) {
      if (!allKeys.includes(key)) allKeys.push(key);
    }
  }
  const orderedKeys = [disc, ...allKeys.filter((k) => k !== disc)];
  const sharedRequired = orderedKeys.filter((key) => branchRequiredSets.every((set) => set.has(key)));
  const sharedRequiredSet = new Set(sharedRequired);

  const topProperties: JsonRecord = {
    [disc]: {
      type: "string",
      enum: branches.map((branch) => (branch.properties[disc] as JsonRecord).const),
    },
  };
  const sharedPropKeys = new Set<string>();
  for (const key of orderedKeys) {
    if (key === disc) continue;
    const schemas = branches
      .filter((branch) => Object.hasOwn(branch.properties, key))
      .map((branch) => branch.properties[key]);
    const serialized = new Set(schemas.map((s) => JSON.stringify(s)));
    if (serialized.size === 1) {
      topProperties[key] = schemas[0]!;
      sharedPropKeys.add(key);
    } else {
      const types = new Set(schemas.map((s) => (isJsonRecord(s) ? s.type : undefined)));
      topProperties[key] = types.size === 1 && typeof [...types][0] === "string"
        ? { type: [...types][0] }
        : {};
    }
  }

  const foldedOneOf = branches.map((branch) => {
    const branchProps: JsonRecord = {
      [disc]: { const: (branch.properties[disc] as JsonRecord).const },
    };
    for (const [key, schemaVal] of Object.entries(branch.properties)) {
      if (key === disc) continue;
      branchProps[key] = sharedPropKeys.has(key) ? {} : schemaVal;
    }
    const branchOnlyRequired = (Array.isArray(branch.required) ? branch.required : [])
      .filter((key) => !sharedRequiredSet.has(key));
    return {
      properties: branchProps,
      ...(branchOnlyRequired.length > 0 ? { required: branchOnlyRequired } : {}),
      additionalProperties: false,
    };
  });

  const folded: JsonRecord = {
    type: "object",
    properties: topProperties,
    required: sharedRequired,
    additionalProperties: false,
    oneOf: foldedOneOf,
  };
  if (Object.keys(defs).length > 0) {
    folded.$defs = defs;
  }
  return folded;
}

export function toPublicInputSchema(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema, { io: "input", unrepresentable: "any", reused: "ref" }) as JsonRecord;
  delete json.$schema;
  return compactDefs(foldDiscriminatedObjectUnion(json));
}

/** Every field name the public tools accept. Validation errors may name these and nothing else. */
export const PUBLIC_FIELD_NAMES: ReadonlySet<string> = (() => {
  const names = new Set<string>();
  const visit = (node: unknown): void => {
    if (typeof node !== "object" || node === null) return;
    for (const [key, value] of Object.entries(node)) {
      if (key === "properties") Object.keys(value as object).forEach((name) => names.add(name));
      visit(value);
    }
  };
  Object.values(PUBLIC_TOOL_SCHEMAS).forEach((schema) => visit(toPublicInputSchema(schema)));
  return names;
})();

export function buildPublicToolCatalog(configuredRepos: readonly string[] = []): McpToolDefinition[] {
  const repoHint = configuredRepos.length > 0
    ? ` Configured repos: ${configuredRepos.join(", ")}.`
    : "";
  return [
    {
      name: "teach_topic",
      description: "Call first for any learning question. Omit modeHint, questioning, pace, and depth unless the learner explicitly requests direct explanation, no questions, or a specific pace/depth.",
      annotations: READ_ONLY,
      inputSchema: toPublicInputSchema(TeachTopicSchema),
    },
    {
      name: "teach_codebase",
      description: `Inspect pinned source excerpts from an approved local repository; omit preference overrides unless explicitly requested.${repoHint}`,
      annotations: READ_ONLY,
      inputSchema: toPublicInputSchema(TeachCodebaseSchema),
    },
    {
      name: "study_onboard",
      description: "Propose or confirm a study plan. Confirm only after explicit learner approval.",
      inputSchema: toPublicInputSchema(StudyOnboardSchema),
    },
    {
      name: "study_profile",
      description: "List learner profiles, inspect current selection, switch profiles, or list goals.",
      inputSchema: toPublicInputSchema(StudyProfileSchema),
    },
    {
      name: "study_capture",
      description: `List authorized repos or propose and confirm repo captures; set watchedFix=true if learner saw the fix and confirm only after approval.${repoHint}`,
      inputSchema: toPublicInputSchema(StudyCaptureSchema),
    },
    {
      name: "study_resume",
      description: "Start or resume tracked study. Pass its profile and goalId on every subsequent write and retry.",
      inputSchema: toPublicInputSchema(StudyResumeSchema),
    },
    {
      name: "study_open",
      description: "Register and open a frozen challenge from a bound recommendation or replacement.",
      inputSchema: toPublicInputSchema(StudyOpenSchema),
    },
    {
      name: "study_respond",
      description: "Commit verbatim learner answers (even if wrong), advance steps or neutral design probes, clarify vagueness (Feynman), or split a question.",
      inputSchema: toPublicInputSchema(StudyRespondSchema),
    },
    {
      name: "study_assess",
      description: "Assess a committed attempt against frozen criteria with relevant claimObservations, idempotent retry, and conflict checks.",
      inputSchema: toPublicInputSchema(StudyAssessSchema),
    },
    {
      name: "study_assist",
      description: "Record pre-response assistance (teach_first, hint, or scaffold) before displaying material.",
      inputSchema: toPublicInputSchema(StudyAssistSchema),
    },
    {
      name: "study_repair",
      description: "Save explanation and reconstructionQuestion before display, resolve reconstruction, or close feedback.",
      inputSchema: toPublicInputSchema(StudyRepairSchema),
    },
    {
      name: "study_lifecycle",
      description: "Reject a defective challenge, revise recorded evidence, or park, unpark, or abandon a session.",
      inputSchema: toPublicInputSchema(StudyLifecycleSchema),
    },
    {
      name: "study_status",
      description: "Read study status. Use view=progress for one goal’s progress, due reviews and recent outcomes.",
      annotations: READ_ONLY,
      inputSchema: toPublicInputSchema(StudyStatusSchema),
    },
    {
      name: "study_settings",
      description: "Update lasting study preferences, active focus, or session practical-work policy.",
      inputSchema: toPublicInputSchema(StudySettingsSchema),
    },
    {
      name: "study_notes",
      description: "Read objective evidence receipts or inspect, list, get, and save revision notes.",
      inputSchema: toPublicInputSchema(StudyNotesSchema),
    },
  ];
}
