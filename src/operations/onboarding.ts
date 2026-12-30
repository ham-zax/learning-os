import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { OperationError, parseRequestInput } from "../errors.js";
import {
  applyConfirmedOnboarding,
  buildOnboardingActivation,
  deriveMissingConceptMaterialization,
  getDurablePreparationContext,
  summarizeOnboardingProgress,
  validateMissingMaterialization,
  type DurablePreparationContext,
  type MissingConceptMaterialization,
} from "../onboarding/apply.js";
import { loadKnowledgeCatalog } from "../onboarding/catalog.js";
import { buildOnboardingProposal } from "../onboarding/planner.js";
import {
  normalizeAreaKey,
  normalizeOnboardingIntake,
  ONBOARDING_CAPABILITIES,
  type InformationNeed,
  type KnowledgeCatalog,
  type OnboardingProposal,
} from "../onboarding/types.js";
import { getConcept, getTopic, listGoals } from "../db/database.js";
import type { Concept, Goal } from "../db/types.js";
import { readProfile } from "./profile-operations.js";
import {
  completeProfileInitialization,
  completeProfileSelection,
  deriveProfileId,
  getActiveProfile,
  getProfile,
  listProfiles,
  hasPendingProfileInitialization,
  hasPendingProfileSelection,
  openProfileDatabase,
  selectProfile,
} from "../profile/index.js";

const nonBlank = z.string().trim().min(1);
const slug = nonBlank.regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const profileId = slug.max(64);
const isoDateTimeCheck = z.iso.datetime({ offset: true });
const isoDateCheck = z.iso.date();
const timestamp = z.string().refine((value) => isoDateTimeCheck.safeParse(value).success, "Expected ISO-8601 timestamp with offset.");
const deadlineDateOrTime = z.string().refine(
  (value) => isoDateCheck.safeParse(value).success || isoDateTimeCheck.safeParse(value).success,
  "Expected ISO-8601 date or timestamp with offset.",
);
const purpose = z.enum(["interview", "role_readiness", "long_term_mastery"]);
const experienceDepth = z.enum(["none", "exposed", "working", "deep"])
  .describe("none: new, rusty or wants the basics; taught first. Any other value: the learner tries a question before any teaching.");
const areaFields = {
  label: nonBlank,
  topicId: nonBlank.optional(),
  conceptId: nonBlank.optional(),
  custom: z.boolean().optional(),
  capabilities: z.array(z.enum(ONBOARDING_CAPABILITIES)).optional(),
};
const area = z.strictObject(areaFields);

export const OnboardingIntakeSchema = z.strictObject({
  targetRole: nonBlank.optional(),
  targetOutcome: nonBlank.optional(),
  purpose: purpose.optional(),
  deadlineAt: deadlineDateOrTime.nullable().optional(),
  availability: z.strictObject({
    minutesPerDay: z.number().min(0.5).optional(),
    daysPerWeek: z.number().min(0.5).lt(7.5).optional(),
    minutesPerWeek: z.number().min(0.5).optional(),
  }).nullable().optional(),
  stack: z.array(area).optional(),
  mustCover: z.array(area).optional(),
  weakAreas: z.array(area).optional(),
  strengths: z.array(area).optional(),
  existingExperience: z.array(z.strictObject({
    ...areaFields,
    depth: experienceDepth.optional(),
    years: z.number().nonnegative().optional(),
  })).optional(),
  currentStudyPlan: z.array(area).optional(),
  exclusions: z.array(area).optional(),
  depriorities: z.array(area).optional(),
  sourceClaims: z.array(z.strictObject({
    source: z.enum(["resume", "job_description", "user_statement", "study_plan"]),
    kind: z.enum(["experience", "requirement", "strength", "weakness", "coverage", "exclusion"]),
    area,
    detail: z.string().optional(),
    experienceDepth: experienceDepth.optional(),
    importance: z.enum(["core", "important", "supporting"]).optional(),
  })).optional(),
});

export const OnboardingTargetProfileSchema = z.discriminatedUnion("mode", [
  z.strictObject({
    mode: z.literal("existing_profile"),
    profileId,
  }),
  z.strictObject({
    mode: z.literal("create_profile"),
    id: profileId.optional(),
    displayName: nonBlank,
    description: z.string().trim().optional(),
  }),
]);

export const MissingConceptMaterializationSchema = z.strictObject({
  coverageKey: nonBlank,
  topicId: slug,
  topicName: nonBlank,
  conceptId: slug,
  title: nonBlank,
  prerequisites: z.array(nonBlank).optional(),
  difficulty: z.number().int().min(1).max(5),
  tags: z.array(nonBlank).optional(),
});

const proposalFields = {
  intake: OnboardingIntakeSchema,
  topic: z.string().trim().optional(),
  missingConcepts: z.array(MissingConceptMaterializationSchema).optional(),
  extendGoalId: nonBlank.optional()
    .describe("Add topics to this existing goal instead of making a second one. Put only the new topics in intake. Purpose, time and deadline come from the goal."),
};

export const OnboardingProposeInputSchema = z.strictObject({
  ...proposalFields,
  target: OnboardingTargetProfileSchema.optional(),
  buildsOn: z.array(z.strictObject({ topic: nonBlank, needs: z.array(nonBlank).min(1) })).optional()
    .describe("Study order for topics outside the library: which topics each one needs first, by the names used in intake. Library topics already have an order."),
  now: timestamp.optional(),
});

/** The token names the proposal the learner approved, so nothing else is needed. */
export const OnboardingConfirmInputSchema = z.strictObject({
  ...proposalFields,
  intake: OnboardingIntakeSchema.optional(),
  confirmationToken: z.string().regex(/^[a-f0-9]{64}$/i),
  confirmed: z.boolean(),
  planningNow: timestamp.optional(),
  target: OnboardingTargetProfileSchema.optional(),
  selectProfile: z.boolean().optional(),
  confirmedAt: timestamp.optional(),
});

export type OnboardingTargetProfile = z.infer<typeof OnboardingTargetProfileSchema>;
export type OnboardingProposeInput = z.infer<typeof OnboardingProposeInputSchema>;
export type OnboardingConfirmInput = z.infer<typeof OnboardingConfirmInputSchema>;

type NormalizedIntake = ReturnType<typeof normalizeOnboardingIntake>;
type Activation = ReturnType<typeof buildOnboardingActivation>;

const AREA_LISTS = ["stack", "mustCover", "weakAreas", "strengths", "existingExperience", "currentStudyPlan", "exclusions", "depriorities"];
const asArea = (value: unknown) => typeof value === "string" ? { label: value } : value;

/** Accept a bare topic name where a { label } is expected. */
export function expandAreaNames(raw: unknown): unknown {
  const input = raw as { intake?: Record<string, unknown> } | null | undefined;
  if (typeof input?.intake !== "object" || input.intake === null) return raw;
  const intake = { ...input.intake };
  for (const key of AREA_LISTS) {
    if (Array.isArray(intake[key])) intake[key] = (intake[key] as unknown[]).map(asArea);
  }
  if (Array.isArray(intake.sourceClaims)) {
    intake.sourceClaims = intake.sourceClaims.map((claim: unknown) => {
      if (typeof claim !== "object" || claim === null || !("area" in claim)) return claim;
      const { experienceDepth: depth, ...rest } = claim as Record<string, unknown>;
      // A weakness or strength already states the level, so a depth beside it adds nothing.
      const keepsDepth = depth !== undefined && rest.kind !== "weakness" && rest.kind !== "strength";
      return { ...rest, area: asArea(rest.area), ...(keepsDepth ? { experienceDepth: depth } : {}) };
    });
  }
  return { ...input, intake };
}

function levelUnknown(intake: OnboardingProposeInput["intake"]): boolean {
  return ![intake.strengths, intake.weakAreas, intake.existingExperience].some((items) => items?.length) &&
    !intake.sourceClaims?.some(({ kind }) => kind === "experience" || kind === "strength" || kind === "weakness");
}

const MAX_PENDING_PROPOSALS = 20;

function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (item === null || typeof item !== "object" || Array.isArray(item)) return item;
    const record = item as Record<string, unknown>;
    return Object.fromEntries(Object.keys(record).sort().map((key) => [key, record[key]]));
  });
}

function sha256(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

function fingerprintCatalog(catalog: KnowledgeCatalog): string {
  // The catalog loader sorts topics, concepts, prerequisites, and tags.
  return sha256(catalog.topics.map(({ topicId, topicName, concepts }) => ({
    topicId,
    topicName,
    concepts: concepts.map(({ conceptId, title, prerequisites, difficulty, tags }) => ({
      conceptId, title, prerequisites, difficulty, tags,
    })),
  })));
}

function blockingNeed(
  code: InformationNeed["code"], subject: string | null, reason: string,
): InformationNeed {
  return { code, subject, reason, blocking: true, changes: ["coverage"] };
}

function targetProfileId(target: OnboardingTargetProfile): string {
  return target.mode === "existing_profile" ? target.profileId : (target.id ?? deriveProfileId(target.displayName));
}

function materializeMissing(
  input: OnboardingProposeInput,
  proposal: OnboardingProposal,
  catalog: KnowledgeCatalog,
  needs: InformationNeed[],
  saved: SavedCurriculum,
): MissingConceptMaterialization[] {
  const missingConcepts = (input.missingConcepts ?? []).map(validateMissingMaterialization);
  const explicitKeys = new Set(missingConcepts.map((concept) => concept.coverageKey));
  for (const coverage of proposal.coverage) {
    if (coverage.disposition !== "include" || coverage.action !== "create_missing" || explicitKeys.has(coverage.key)) {
      continue;
    }
    if (coverage.suggestedConceptId === "unnamed-concept" && !normalizeAreaKey(coverage.label)) {
      needs.push(blockingNeed("concept_scope", coverage.label, "Provide a concept label or an explicit concept ID that can be used as a slug."));
      continue;
    }
    try {
      const derived = deriveMissingConceptMaterialization({
        proposal,
        catalog,
        coverageKey: coverage.key,
        topic: coverage.topicId ? undefined : (
          input.topic ?? proposal.interpretedTarget.outcome ?? proposal.interpretedTarget.role ?? undefined
        ),
      });
      // A topic this learner already has keeps its saved subject and order.
      const known = saved.concepts.get(derived.conceptId);
      const sameTopic = known?.source === "onboarding_custom" && normalizeAreaKey(known.title) === normalizeAreaKey(derived.title);
      missingConcepts.push(known && sameTopic ? {
        ...derived, topicId: known.topic_id, topicName: saved.topicNames.get(known.topic_id) ?? derived.topicName,
        title: known.title, difficulty: known.difficulty, prerequisites: [...known.prerequisites], tags: [...known.tags],
      } : derived);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      needs.push(blockingNeed("concept_scope", coverage.label, error.message));
    }
  }
  applyStudyOrder(input.buildsOn ?? [], missingConcepts, proposal, catalog, needs, saved);
  return missingConcepts.sort((left, right) => left.coverageKey.localeCompare(right.coverageKey));
}

/** Record which topics a custom topic needs first, so the foundation is taught first. */
function applyStudyOrder(
  order: NonNullable<OnboardingProposeInput["buildsOn"]>,
  missingConcepts: MissingConceptMaterialization[],
  proposal: OnboardingProposal,
  catalog: KnowledgeCatalog,
  needs: InformationNeed[],
  saved: SavedCurriculum,
): void {
  const reject = (subject: string, reason: string) => needs.push(blockingNeed("concept_scope", subject, reason));
  const custom = new Map(missingConcepts.map((concept) => [concept.conceptId, concept]));
  const customNamed = (name: string) =>
    missingConcepts.find((concept) => [concept.title, concept.conceptId].some((value) => normalizeAreaKey(value) === normalizeAreaKey(name)));
  const savedNamed = (name: string) => [...saved.concepts.values()]
    .find((concept) => [concept.title, concept.id].some((value) => normalizeAreaKey(value) === normalizeAreaKey(name)))?.id;
  const libraryNamed = (name: string) => {
    const key = normalizeAreaKey(name);
    const planned = proposal.coverage.find((item) => item.conceptId && item.disposition === "include" && normalizeAreaKey(item.label) === key)?.conceptId;
    return planned ?? catalog.topics.flatMap((topic) => topic.concepts)
      .find((concept) => concept.conceptId === key || normalizeAreaKey(concept.title) === key)?.conceptId;
  };
  for (const { topic, needs: names } of order) {
    const dependent = customNamed(topic);
    if (!dependent) {
      reject(topic, "buildsOn can only order topics in this plan that are outside the library. Use the name from intake, or leave this one out.");
      continue;
    }
    if (saved.concepts.has(dependent.conceptId)) {
      reject(topic, `${topic} is already saved for this learner, so its order cannot change here. Leave it out of buildsOn.`);
      continue;
    }
    const prerequisites = new Set(dependent.prerequisites);
    for (const name of names) {
      const conceptId = customNamed(name)?.conceptId ?? savedNamed(name) ?? libraryNamed(name);
      if (conceptId) prerequisites.add(conceptId);
      else reject(name, `${topic} builds on ${name}, but ${name} is not in the plan. Add it to mustCover or remove it from buildsOn.`);
    }
    dependent.prerequisites = [...prerequisites].sort();
  }
  const needsItself = (conceptId: string) => {
    const seen = new Set<string>();
    const queue = [...(custom.get(conceptId)?.prerequisites ?? [])];
    for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
      if (id === conceptId) return true;
      if (seen.has(id)) continue;
      seen.add(id);
      queue.push(...(custom.get(id)?.prerequisites ?? []));
    }
    return false;
  };
  const circular = missingConcepts.filter((concept) => needsItself(concept.conceptId)).map((concept) => concept.title);
  if (circular.length > 0) reject(circular.join(", "), "These topics need each other first, so none could start. Remove one direction from buildsOn.");
}

function orderUnknown(missingConcepts: readonly MissingConceptMaterialization[]): boolean {
  return missingConcepts.length > 1 && missingConcepts.every((concept) => !concept.prerequisites?.length);
}

/** What the target profile already holds. New plans build on it instead of colliding with it. */
type SavedCurriculum = { concepts: Map<string, Concept>; topicNames: Map<string, string>; goals: Goal[] };

function readSavedCurriculum(dataDir: string, profileId: string | null): SavedCurriculum {
  const profile = profileId === null ? undefined : getProfile(profileId, { dataDir });
  if (!profile) return { concepts: new Map(), topicNames: new Map(), goals: [] };
  return readProfile(dataDir, profile, (db) => {
    const concepts = (db.prepare("SELECT id FROM concepts ORDER BY id").all() as Array<{ id: string }>)
      .map(({ id }) => getConcept(db, id)!);
    return {
      concepts: new Map(concepts.map((concept) => [concept.id, concept])),
      topicNames: new Map(concepts.map(({ topic_id: id }) => [id, getTopic(db, id)?.name ?? id])),
      goals: listGoals(db),
    };
  });
}

function prepareProposal(input: OnboardingProposeInput, catalog: KnowledgeCatalog, saved: SavedCurriculum) {
  const normalizedIntake = normalizeOnboardingIntake(input.intake);
  const proposal = buildOnboardingProposal({ intake: input.intake, catalog, now: input.now ?? new Date().toISOString() });
  const planningNow = proposal.timeBudget.now;
  const targetName = proposal.interpretedTarget.outcome ?? proposal.interpretedTarget.role;
  const target = input.target ?? (targetName ? { mode: "create_profile" as const, displayName: targetName } : null);
  const needs: InformationNeed[] = [];
  let resolvedProfileId: string | undefined;
  if (target) {
    try {
      resolvedProfileId = targetProfileId(target);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      needs.push(blockingNeed("target_scope", "targetMode", "Provide a profile ID or a display name that can be used to derive one."));
    }
  } else {
    needs.push(blockingNeed("target_scope", "targetMode", "Choose an existing learner profile or provide a name for a new one."));
  }

  const missingConcepts = proposal.status === "ready_for_confirmation"
    ? materializeMissing(input, proposal, catalog, needs, saved)
    : [];
  // Keep the requested topic bound to the preview even when overrides supply every topic.
  const preview = { ...proposal, ...(input.topic === undefined ? {} : { topic: input.topic }) };
  if (proposal.status === "ready_for_confirmation" && needs.length === 0 && target && resolvedProfileId) {
    try {
      const activation = buildOnboardingActivation(proposal, catalog, missingConcepts, new Set(saved.concepts.keys()));
      const confirmationToken = sha256({
        v: 1, target, normalizedIntake, planningNow, proposal: preview,
        missingConcepts, catalogFingerprint: fingerprintCatalog(catalog),
        ...(input.extendGoalId === undefined ? {} : { extendGoalId: input.extendGoalId }),
      });
      return {
        status: "ready_for_confirmation" as const,
        preview,
        proposal,
        target,
        planningNow,
        missingConcepts,
        confirmationToken,
        normalizedIntake,
        activation,
        profileId: resolvedProfileId,
      };
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      needs.push(blockingNeed("concept_scope", null, error.message));
    }
  }
  return {
    status: "collecting" as const,
    preview: {
      ...preview,
      status: "collecting" as const,
      unresolvedQuestions: [...proposal.unresolvedQuestions, ...needs],
    },
    target,
    planningNow,
    missingConcepts,
  };
}

function confirmedGoalId(proposal: OnboardingProposal, confirmationToken: string): string {
  const target = proposal.interpretedTarget.outcome ?? proposal.interpretedTarget.role ?? "";
  const slug = normalizeAreaKey(target).slice(0, 50).replace(/-+$/g, "") || "study";
  return `goal-${slug}-${confirmationToken.slice(0, 8)}`;
}

function matchesPreparation(
  context: DurablePreparationContext,
  proposal: OnboardingProposal,
  intake: NormalizedIntake,
  activation: Activation,
): boolean {
  if (
    context.target !== (proposal.interpretedTarget.outcome ?? proposal.interpretedTarget.role) ||
    context.targetRole !== proposal.interpretedTarget.role ||
    context.targetOutcome !== proposal.interpretedTarget.outcome ||
    context.purpose !== proposal.purpose ||
    context.deadlineAt !== proposal.timeBudget.deadlineAt ||
    context.availability.minutesPerDay !== (intake.availability?.minutesPerDay ?? null) ||
    context.availability.daysPerWeek !== (intake.availability?.daysPerWeek ?? null) ||
    context.availability.minutesPerWeek !== (proposal.timeBudget.minutesPerWeek || null)
  ) return false;

  const active = context.objectives.filter((objective) => objective.isActive).map((objective) => ({
    objectiveId: objective.objectiveId,
    conceptId: objective.conceptId,
    capabilityId: objective.capabilityId,
    importance: objective.importance,
    targetReadiness: objective.targetReadiness,
    requireTransfer: objective.requireTransfer,
    requireDurability: objective.requireDurability,
    strategy: objective.strategy,
    initialDiagnosticKind: objective.initialDiagnosticKind,
  })).sort((left, right) => left.objectiveId.localeCompare(right.objectiveId));
  return isDeepStrictEqual(active, [...activation.activatedObjectives].sort((left, right) => left.objectiveId.localeCompare(right.objectiveId)));
}

export function createOnboardingOperations({ dataDir, knowledgeRoot, beforeApply }: {
  dataDir: string; knowledgeRoot: string; beforeApply?: () => void;
}) {
  const profileStore = { dataDir };
  // Proposals shown by this process, kept in memory until confirmed. Nothing is saved before approval.
  const pending = new Map<string, Pick<OnboardingConfirmInput, "intake" | "topic" | "missingConcepts" | "planningNow" | "target" | "extendGoalId">>();

  function approvedProposal(input: OnboardingConfirmInput) {
    const { intake, planningNow, target } = input;
    if (intake && planningNow && target) return { ...input, intake, planningNow, target };
    const shown = pending.get(input.confirmationToken.toLowerCase());
    if (!shown?.intake || !shown.planningNow || !shown.target) {
      throw new OperationError("PROPOSAL_NOT_FOUND", "This proposal is no longer available. Nothing was saved.", false, {
        recovery: "Call study_onboard(action='propose') again with the same details, then confirm with the new confirmationToken. Ask the learner again only if the plan changed.",
      });
    }
    return { ...input, ...shown, intake: shown.intake, planningNow: shown.planningNow, target: shown.target };
  }

  /** The profile a plan belongs to. An added topic defaults to the learner's current profile. */
  function profileOf(input: Pick<OnboardingProposeInput, "target" | "extendGoalId">): string | null {
    if (input.target) return input.target.mode === "existing_profile" ? input.target.profileId : null;
    if (input.extendGoalId === undefined) return null;
    const profiles = listProfiles(profileStore);
    return getActiveProfile(profileStore)?.id ?? (profiles.length === 1 ? profiles[0]!.id : null);
  }

  /** An added topic takes the goal's own aim, schedule and deadline. */
  function withGoalDetails<T extends Pick<OnboardingProposeInput, "intake" | "target" | "extendGoalId">>(input: T, saved: SavedCurriculum): T {
    if (input.extendGoalId === undefined) return input;
    const goal = saved.goals.find(({ id }) => id === input.extendGoalId);
    const profileId = profileOf(input);
    if (!goal || profileId === null) {
      throw new OperationError("GOAL_NOT_FOUND", `Goal "${input.extendGoalId}" was not found in this learner's profile.`, false, {
        recovery: "List goals with study_profile(action='goals'), then pass that goalId as extendGoalId and its profile as target.",
      });
    }
    const { minutes_per_day: minutesPerDay, days_per_week: daysPerWeek, minutes_per_week: minutesPerWeek } = goal;
    const availability = minutesPerDay !== null && daysPerWeek !== null ? { minutesPerDay, daysPerWeek }
      : minutesPerWeek !== null ? { minutesPerWeek } : input.intake.availability ?? null;
    return {
      ...input,
      target: { mode: "existing_profile" as const, profileId },
      intake: {
        ...input.intake,
        targetRole: goal.target_role ?? undefined,
        targetOutcome: goal.target_outcome ?? (goal.target_role ? undefined : goal.target ?? goal.name),
        purpose: goal.purpose, deadlineAt: goal.deadline, availability,
      },
    };
  }

  /** Points at a goal the learner already has, so a new topic does not become a second goal by accident. */
  function existingGoalGuidance(input: OnboardingProposeInput): string | null {
    if (input.extendGoalId !== undefined) return null;
    const profileId = profileOf(input) ?? getActiveProfile(profileStore)?.id ?? null;
    const goals = readSavedCurriculum(dataDir, profileId).goals;
    if (goals.length === 0) return null;
    return `This learner already has: ${goals.slice(0, 5).map((goal) => `${goal.name} (goalId ${goal.id})`).join("; ")}. To add topics to one of these, propose again with extendGoalId and only the new topics. Confirm this separate plan only if they want one.`;
  }

  function propose(raw: unknown) {
    const parsed = parseRequestInput(OnboardingProposeInputSchema, expandAreaNames(raw), { label: "onboarding proposal" });
    const saved = readSavedCurriculum(dataDir, profileOf(parsed));
    const input = withGoalDetails(parsed, saved);
    const prepared = prepareProposal(input, loadKnowledgeCatalog(knowledgeRoot), saved);
    const goalGuidance = existingGoalGuidance(input);
    const result = {
      proposal: prepared.preview,
      target: prepared.target,
      planningNow: prepared.planningNow,
      missingConcepts: prepared.missingConcepts,
    };
    if (prepared.status === "collecting") return { ...result, status: prepared.status };
    if (pending.size >= MAX_PENDING_PROPOSALS) pending.delete(pending.keys().next().value!);
    pending.set(prepared.confirmationToken, {
      intake: input.intake, topic: input.topic,
      missingConcepts: prepared.missingConcepts.map(({ prerequisites, tags, ...concept }) => ({
        ...concept, ...(prerequisites ? { prerequisites: [...prerequisites] } : {}), ...(tags ? { tags: [...tags] } : {}),
      })),
      planningNow: prepared.planningNow, target: prepared.target,
      ...(input.extendGoalId === undefined ? {} : { extendGoalId: input.extendGoalId }),
    });
    return {
      ...result,
      status: prepared.status,
      confirmationToken: prepared.confirmationToken,
      ...(goalGuidance ? { existingGoalGuidance: goalGuidance } : {}),
      ...(levelUnknown(input.intake) ? { levelGuidance: "The plan does not know the learner's level. Unless they have said, ask in one question how well they know these topics before you present it. If they know some well, propose again with those in strengths. If some are new or rusty or they want the basics, use existingExperience with depth none, so those are taught first." } : {}),
      ...(orderUnknown(prepared.missingConcepts) ? { orderGuidance: "These topics are outside the library, so the plan does not know their order. If one builds on another, propose again with buildsOn so the foundation comes first." } : {}),
      confirmationGuidance: "Present this proposal in plain words and wait for explicit learner approval. Then call study_onboard with only action='confirm', confirmed=true and confirmationToken. If the learner changes anything, propose again.",
    };
  }

  function confirm(raw: unknown) {
    if (typeof raw !== "object" || raw === null || !("confirmed" in raw) || raw.confirmed !== true) {
      throw new OperationError("CONFIRMATION_REQUIRED", "Confirm the current onboarding proposal before provisioning.");
    }
    const approved = approvedProposal(
      parseRequestInput(OnboardingConfirmInputSchema, expandAreaNames(raw), { label: "onboarding confirmation" }),
    );
    const profile = profileOf(approved);
    // Reading a profile can touch its files, so own the store first.
    if (profile !== null && getProfile(profile, profileStore)) beforeApply?.();
    const saved = readSavedCurriculum(dataDir, profile);
    const input = withGoalDetails(approved, saved);
    const catalog = loadKnowledgeCatalog(knowledgeRoot);
    const prepared = prepareProposal({ ...input, now: input.planningNow }, catalog, saved);
    if (prepared.status !== "ready_for_confirmation") {
      throw new OperationError("PROPOSAL_INCOMPLETE", "Resolve the onboarding proposal's blocking information needs.", false, {
        unresolvedQuestions: prepared.preview.unresolvedQuestions,
      });
    }
    if (prepared.confirmationToken !== input.confirmationToken) {
      throw new OperationError("STALE_PROPOSAL", "The onboarding proposal or curriculum catalog changed since confirmation was requested. Generate a fresh proposal and re-confirm.", false, {
        recovery: "If the learner approved the proposal you showed, confirm with only confirmationToken and confirmed=true. If the plan changed, propose again.",
      });
    }
    const { activation, profileId, proposal } = prepared;
    const goalId = input.extendGoalId ?? confirmedGoalId(proposal, prepared.confirmationToken);
    const existing = getProfile(profileId, profileStore);
    if (!existing && input.target.mode === "existing_profile") {
      throw new OperationError("PROFILE_NOT_FOUND", `Profile not found: ${profileId}`);
    }
    // Even replay opens a writable database and can refresh stale projections.
    beforeApply?.();
    if (existing) {
      const db = openProfileDatabase(profileId, profileStore);
      try {
        const context = getDurablePreparationContext(db, goalId);
        const inGoal = new Set(context?.objectives.filter((objective) => objective.isActive).map((objective) => objective.objectiveId));
        const applied = context && (input.extendGoalId !== undefined
          ? activation.activatedObjectives.every((objective) => inGoal.has(objective.objectiveId))
          : matchesPreparation(context, proposal, prepared.normalizedIntake, activation));
        if (applied) {
          if (hasPendingProfileInitialization(existing, profileStore)) {
            if ((input.selectProfile ?? (getActiveProfile(profileStore) === null)) && getActiveProfile(profileStore)?.id !== profileId) {
              selectProfile(profileId, profileStore);
            }
            completeProfileInitialization(existing, profileStore);
          }
          if (hasPendingProfileSelection(existing, goalId, profileStore)) {
            if (getActiveProfile(profileStore)?.id !== profileId) {
              selectProfile(profileId, profileStore);
            } else {
              completeProfileSelection(existing, goalId, profileStore);
            }
          }
          return {
            status: "provisioned" as const,
            alreadyApplied: true,
            profile: existing,
            goalId,
            activatedObjectives: activation.activatedObjectives,
            ...summarizeOnboardingProgress(context, activation.diagnostics),
            selectedProfile: getActiveProfile(profileStore)?.id ?? null,
          };
        }
        if (input.target.mode === "create_profile") {
          throw new OperationError("PROFILE_EXISTS", `Profile already exists: ${profileId}`);
        }
        if (context && input.extendGoalId === undefined) {
          throw new OperationError("GOAL_CONFLICT", `Existing goal differs from the confirmed onboarding plan: ${goalId}`);
        }
      } finally {
        db.close();
      }
    }

    const applied = applyConfirmedOnboarding({
      intake: input.intake,
      catalog,
      planningNow: prepared.planningNow,
      proposal,
      missingConcepts: prepared.missingConcepts,
      confirmed: true,
      confirmedAt: input.confirmedAt ?? new Date().toISOString(),
      profile: input.target.mode === "create_profile"
        ? { id: profileId, displayName: input.target.displayName, description: input.target.description }
        : { id: profileId, displayName: existing!.displayName },
      targetMode: input.target.mode,
      goalId,
      extendGoal: input.extendGoalId !== undefined,
      savedConceptIds: new Set(saved.concepts.keys()),
      selectAfterApply: input.selectProfile ?? (getActiveProfile(profileStore) === null),
      profileStore,
    });
    return {
      ...applied,
      status: "provisioned" as const,
      alreadyApplied: false,
      selectedProfile: getActiveProfile(profileStore)?.id ?? null,
      suggestedNextOperation: {
        tool: "study_resume" as const,
        args: { profile: applied.profile.id, goalId, oneEpisode: true as const },
      },
    };
  }

  return { propose, confirm };
}
