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
import {
  completeProfileInitialization,
  completeProfileSelection,
  deriveProfileId,
  getActiveProfile,
  getProfile,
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
const experienceDepth = z.enum(["none", "exposed", "working", "deep"]);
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
  }).optional(),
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
};

export const OnboardingProposeInputSchema = z.strictObject({
  ...proposalFields,
  target: OnboardingTargetProfileSchema.optional(),
  now: timestamp.optional(),
});

export const OnboardingConfirmInputSchema = z.strictObject({
  ...proposalFields,
  confirmationToken: z.string().regex(/^[a-f0-9]{64}$/i),
  confirmed: z.boolean(),
  planningNow: timestamp,
  target: OnboardingTargetProfileSchema,
  selectProfile: z.boolean().optional(),
  confirmedAt: timestamp.optional(),
});

export type OnboardingTargetProfile = z.infer<typeof OnboardingTargetProfileSchema>;
export type OnboardingProposeInput = z.infer<typeof OnboardingProposeInputSchema>;
export type OnboardingConfirmInput = z.infer<typeof OnboardingConfirmInputSchema>;

type NormalizedIntake = ReturnType<typeof normalizeOnboardingIntake>;
type Activation = ReturnType<typeof buildOnboardingActivation>;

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
      missingConcepts.push(deriveMissingConceptMaterialization({
        proposal,
        catalog,
        coverageKey: coverage.key,
        topic: coverage.topicId ? undefined : (
          input.topic ?? proposal.interpretedTarget.outcome ?? proposal.interpretedTarget.role ?? undefined
        ),
      }));
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      needs.push(blockingNeed("concept_scope", coverage.label, error.message));
    }
  }
  return missingConcepts.sort((left, right) => left.coverageKey.localeCompare(right.coverageKey));
}

function prepareProposal(input: OnboardingProposeInput, catalog: KnowledgeCatalog) {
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
    ? materializeMissing(input, proposal, catalog, needs)
    : [];
  // Keep the requested topic bound to the preview even when overrides supply every topic.
  const preview = { ...proposal, ...(input.topic === undefined ? {} : { topic: input.topic }) };
  if (proposal.status === "ready_for_confirmation" && needs.length === 0 && target && resolvedProfileId) {
    try {
      const activation = buildOnboardingActivation(proposal, catalog, missingConcepts);
      const confirmationToken = sha256({
        v: 1, target, normalizedIntake, planningNow, proposal: preview,
        missingConcepts, catalogFingerprint: fingerprintCatalog(catalog),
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
    context.availability.minutesPerWeek !== proposal.timeBudget.minutesPerWeek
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
  return isDeepStrictEqual(active, activation.activatedObjectives);
}

export function createOnboardingOperations({ dataDir, knowledgeRoot, beforeApply }: {
  dataDir: string; knowledgeRoot: string; beforeApply?: () => void;
}) {
  const profileStore = { dataDir };

  function propose(raw: unknown) {
    const input = parseRequestInput(OnboardingProposeInputSchema, raw, { label: "onboarding proposal" });
    const prepared = prepareProposal(input, loadKnowledgeCatalog(knowledgeRoot));
    const result = {
      proposal: prepared.preview,
      target: prepared.target,
      planningNow: prepared.planningNow,
      missingConcepts: prepared.missingConcepts,
    };
    if (prepared.status === "collecting") return { ...result, status: prepared.status };
    return {
      ...result,
      status: prepared.status,
      confirmationToken: prepared.confirmationToken,
      confirmationGuidance: "Present this proposal and wait for explicit learner approval before calling study_onboard(action='confirm', confirmed=true).",
    };
  }

  function confirm(raw: unknown) {
    if (typeof raw !== "object" || raw === null || !("confirmed" in raw) || raw.confirmed !== true) {
      throw new OperationError("CONFIRMATION_REQUIRED", "Confirm the current onboarding proposal before provisioning.");
    }
    const input = parseRequestInput(OnboardingConfirmInputSchema, raw, { label: "onboarding confirmation" });
    const catalog = loadKnowledgeCatalog(knowledgeRoot);
    const prepared = prepareProposal({ ...input, now: input.planningNow }, catalog);
    if (prepared.status !== "ready_for_confirmation") {
      throw new OperationError("PROPOSAL_INCOMPLETE", "Resolve the onboarding proposal's blocking information needs.", false, {
        unresolvedQuestions: prepared.preview.unresolvedQuestions,
      });
    }
    if (prepared.confirmationToken !== input.confirmationToken) {
      throw new OperationError("STALE_PROPOSAL", "The onboarding proposal or curriculum catalog changed since confirmation was requested. Generate a fresh proposal and re-confirm.");
    }
    const { activation, profileId, proposal } = prepared;
    const goalId = confirmedGoalId(proposal, prepared.confirmationToken);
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
        if (context && matchesPreparation(context, proposal, prepared.normalizedIntake, activation)) {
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
        if (context) {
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
