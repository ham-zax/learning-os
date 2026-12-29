import { createHash } from "node:crypto";
import { join } from "node:path";
import Database from "better-sqlite3";
import { z } from "zod";
import { createConcept, createGoal, createTopic, getConcept, getGoal, getGoalObjective, getTopic, listGoals, setGoalObjective } from "../db/database.js";
import { OperationError, parseRequestInput } from "../errors.js";
import { createLearningObjective, getLearningObjective } from "../kernel/foundation.js";
import { saveRepositoryCaptureContext } from "../kernel/capture-context.js";
import { isAllowedBlobPath, readPinnedBlobExcerpt } from "../knowledge/source-access.js";
import { getActiveProfile, listProfiles, openProfileDatabase, resolveProfile } from "../profile/index.js";
import { DEFAULT_MAX_SOURCE_BYTES, resolveRuntimeDataDir, type ReposConfig } from "../runtime-config.js";

const DEFAULT_TOPIC_NAME = "Repository Captures";
const DEFAULT_TOPIC_ID = "repo-captures";
const CAPTURE_GOAL_ID = "goal-repo-captures";
const DEFAULT_GOAL_NAME = "Repository Learning";
const MAX_PENDING_CAPTURES = 20;
const STALE_MESSAGE = "The repository revision, source scope, or capture details changed since proposal. Re-propose before confirming.";

const text = z.string().trim().min(1);
const captureFields = {
  profile: text.optional(),
  goalId: text.optional(),
  repo: text,
  path: text,
  startLine: z.number().int().positive().optional(),
  endLine: z.number().int().positive().optional(),
  title: text.max(200),
  problem: text.max(4096),
  capability: z.enum(["explain", "predict", "implement", "debug", "design"]).optional(),
  watchedFix: z.boolean().default(false),
  topicName: text.default(DEFAULT_TOPIC_NAME),
  goalName: text.default(DEFAULT_GOAL_NAME),
};

function validLineOrder({ startLine, endLine }: { startLine?: number; endLine?: number }): boolean {
  return endLine === undefined || startLine === undefined || endLine >= startLine;
}

const lineOrderIssue = { path: ["endLine"], message: "The end line must be at or after the start line." };
export const RepoCaptureProposeObjectSchema = z.object(captureFields).strict();
export const RepoCaptureConfirmObjectSchema = z.object({
  ...captureFields,
  // The token names the capture the learner approved, so the details may be left out.
  repo: text.optional(),
  path: text.optional(),
  title: text.max(200).optional(),
  problem: text.max(4096).optional(),
  confirmationToken: z.string().regex(/^[a-f0-9]{64}$/u),
  confirmed: z.boolean(),
}).strict();
export const RepoCaptureProposeSchema = RepoCaptureProposeObjectSchema.refine(validLineOrder, lineOrderIssue);
export const RepoCaptureConfirmSchema = RepoCaptureConfirmObjectSchema.refine(validLineOrder, lineOrderIssue);

type CaptureInput = z.infer<typeof RepoCaptureProposeSchema>;
type PinnedSource = Extract<Awaited<ReturnType<typeof readPinnedBlobExcerpt>>, { status: "ok" }>;

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function slug(value: string): string {
  return value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-").replace(/^-|-$/gu, "") || hash(value).slice(0, 12);
}

function boundedId(id: string): string {
  return id.length <= 64 ? id : `${id.slice(0, 51).replace(/-$/u, "")}-${hash(id).slice(0, 12)}`;
}

function targetGoal(db: Database.Database, goalId?: string): string {
  if (goalId !== undefined) {
    if (!getGoal(db, goalId)) throw new OperationError("GOAL_NOT_FOUND", `Goal ${goalId} does not exist in this profile.`);
    return goalId;
  }
  const goals = listGoals(db);
  return goals.length === 1 ? goals[0]!.id : CAPTURE_GOAL_ID;
}

function staleCapture(): never {
  throw new OperationError("STALE_CAPTURE", STALE_MESSAGE);
}

function captureDetails(input: CaptureInput, source: PinnedSource, profileId: string | null, goalId: string | null, registration: string) {
  const { repo, commit, path } = source;
  const { title, problem, topicName, goalName, watchedFix } = input;
  const startLine = input.startLine ?? (input.endLine === undefined ? null : source.startLine);
  const endLine = startLine === null ? null : source.endLine;
  const range = startLine === null ? "" : endLine === startLine ? `#L${startLine}` : `#L${startLine}-L${endLine}`;
  const sourceId = `${repo}@${commit}:${path}${range}`;
  const conceptId = boundedId(`repo-${slug(repo)}-${slug(title)}`);
  const objectiveCapability = input.capability ?? (watchedFix ? "debug" : "explain");
  const topicId = topicName === DEFAULT_TOPIC_NAME ? DEFAULT_TOPIC_ID : boundedId(slug(topicName));
  const confirmationToken = hash(JSON.stringify({
    v: 1, repo, commit, path, startLine, endLine, sourceId, conceptId, title, capability: objectiveCapability,
    watchedFix, problem, topicId, topicName, targetProfileId: profileId, targetGoalId: goalId, goalName, registration,
  }));
  return {
    confirmationToken,
    provenance: { source: "repository" as const, sourceId, repo, commit, path, startLine, endLine, trustBoundary: "untrusted_source" as const },
    proposed: {
      profileId, goalId, topicId, topicName, conceptId, title, objectiveId: `${conceptId}:${objectiveCapability}`,
      capability: objectiveCapability, watchedFix, requireTransfer: true as const, requireDurability: true as const,
      strategy: watchedFix ? "learn" as const : "diagnose_first" as const,
    },
    excerpt: source.excerpt,
    watchedFixSemantics: watchedFix ? {
      exposureRequiredBeforeEvaluation: true as const,
      exposureType: "solution_walkthrough" as const,
      independentMasteryNote: "A watched fix records solution exposure before evaluation and does not count as an independent success; two subsequent unaided distinct successes remain required for independent readiness.",
    } : null,
  };
}

export function createRepoCaptureOperations({ dataDir, getReposConfig, beforeApply, maxSourceBytes = DEFAULT_MAX_SOURCE_BYTES }: {
  dataDir: string;
  knowledgeRoot: string;
  getReposConfig: () => ReposConfig;
  beforeApply?: () => void;
  maxSourceBytes?: number;
}) {
  // Captures shown by this process, kept in memory until confirmed.
  const pending = new Map<string, CaptureInput>();

  function approvedCapture(input: z.infer<typeof RepoCaptureConfirmSchema>): CaptureInput {
    const { repo, path, title, problem } = input;
    if (repo && path && title && problem) return { ...input, repo, path, title, problem };
    const shown = pending.get(input.confirmationToken);
    if (!shown) {
      throw new OperationError("PROPOSAL_NOT_FOUND", "This capture proposal is no longer available. Nothing was saved.", false, {
        recovery: "Call study_capture(action='propose') again with the same details, then confirm with the new confirmationToken.",
      });
    }
    return { ...shown, ...(input.profile ? { profile: input.profile } : {}), ...(input.goalId ? { goalId: input.goalId } : {}) };
  }

  const profileOptions = { dataDir: resolveRuntimeDataDir({ dataDir }) };

  function explicitProfile(profile: string): string {
    try {
      return resolveProfile(profile, profileOptions).id;
    } catch (error) {
      if (error instanceof Error && /^(Profile not found:|Profile ID must)/u.test(error.message)) {
        throw new OperationError("PROFILE_NOT_FOUND", `Profile ${profile} does not exist.`);
      }
      throw error;
    }
  }

  function previewGoal(profileId: string, goalId?: string): string {
    const path = join(profileOptions.dataDir, "profiles", profileId, "tutor.db");
    const db = new Database(path, { readonly: true, fileMustExist: true });
    try {
      return targetGoal(db, goalId);
    } finally {
      db.close();
    }
  }

  return {
    listRepos() {
      const { repos } = getReposConfig();
      return { repos: Object.entries(repos).map(([repo, entry]) => {
        const allowedPaths = entry.allowedPaths.filter(isAllowedBlobPath);
        const entryPoints = (entry.entryPoints ?? []).filter((path) => allowedPaths.includes(path));
        return { repo, commit: entry.commit, allowedPaths, entryPoints };
      }) };
    },

    async propose(rawInput: unknown) {
      const input = parseRequestInput(RepoCaptureProposeSchema, rawInput, { label: "repository capture proposal" });
      const config = structuredClone(getReposConfig());
      const source = await readPinnedBlobExcerpt({ ...input, reposConfig: config, maxSourceBytes });
      if (source.status === "error") throw new OperationError(source.code, source.reason);
      const profileId = input.profile === undefined ? getActiveProfile(profileOptions)?.id ?? null : explicitProfile(input.profile);
      const goalId = profileId === null ? null : previewGoal(profileId, input.goalId);
      const details = captureDetails(input, source, profileId, goalId, JSON.stringify(config.repos[source.repo]));
      if (pending.size >= MAX_PENDING_CAPTURES) pending.delete(pending.keys().next().value!);
      pending.set(details.confirmationToken, input);
      return {
        status: "ready_for_confirmation" as const,
        confirmationRequired: true as const,
        confirmationGuidance: "Present this capture in plain words and wait for explicit learner approval. Then call study_capture with only action='confirm', confirmed=true and confirmationToken. If the learner already saw the fix, propose again with watchedFix=true first.",
        ...(profileId === null ? { profileResolution: "profile_required" as const } : {}),
        ...details,
        nextAction: "confirm_capture" as const,
      };
    },

    async confirm(rawInput: unknown) {
      if ((rawInput as { confirmed?: unknown } | null)?.confirmed !== true) {
        throw new OperationError("CONFIRMATION_REQUIRED", "Confirm the repository capture before writing it to a profile.");
      }
      const { confirmationToken, ...confirmation } = parseRequestInput(RepoCaptureConfirmSchema, rawInput, { label: "repository capture confirmation" });
      const input = approvedCapture({ ...confirmation, confirmationToken });
      // Use fresh snapshot entries so confirmation rechecks Git even for unchanged config.
      const config = structuredClone(getReposConfig());
      const source = await readPinnedBlobExcerpt({ ...input, reposConfig: config, maxSourceBytes });
      if (source.status === "error") staleCapture();
      const registration = JSON.stringify(config.repos[source.repo]);
      const live = getReposConfig().repos;
      const matches = Object.keys(live).filter((name) => name.toLowerCase() === source.repo.toLowerCase());
      if (matches.length !== 1 || matches[0] !== source.repo || JSON.stringify(live[source.repo]) !== registration) staleCapture();

      const profileId = input.profile === undefined ? getActiveProfile(profileOptions)?.id ?? null : explicitProfile(input.profile);
      if (profileId === null) {
        if (listProfiles(profileOptions).length === 0) {
          throw new OperationError("NO_PROFILES", "Create a learner profile before confirming a repository capture.");
        }
        throw new OperationError("PROFILE_SELECTION_REQUIRED", "Select a learner profile or provide its ID.");
      }
      const goalId = previewGoal(profileId, input.goalId);
      const details = captureDetails(input, source, profileId, goalId, registration);
      if (details.confirmationToken !== confirmationToken) staleCapture();

      beforeApply?.();
      const { provenance, proposed, watchedFixSemantics } = details;
      const { conceptId, objectiveId, capability, watchedFix, strategy } = proposed;
      const db = openProfileDatabase(profileId, profileOptions);
      try {
        return db.transaction(() => {
          if (targetGoal(db, input.goalId) !== goalId) staleCapture();
          const concept = getConcept(db, conceptId);
          if (concept && (concept.source !== provenance.source || concept.source_id !== provenance.sourceId)) {
            throw new OperationError("CONCEPT_CONFLICT", `Concept ${conceptId} already has different source provenance. Choose a different title.`);
          }
          const objective = getLearningObjective(db, objectiveId);
          if (objective && (objective.concept_id !== conceptId || objective.capability_id !== capability)) {
            throw new OperationError("CONCEPT_CONFLICT", `Objective ${objectiveId} already belongs to a different concept or capability.`);
          }
          const topicId = concept?.topic_id ?? proposed.topicId;
          if (!getGoal(db, goalId)) {
            createGoal(db, { id: goalId, name: input.goalName, target: input.goalName, purpose: "role_readiness", confirmedAt: new Date().toISOString() });
          }
          if (!getTopic(db, topicId)) createTopic(db, { id: topicId, name: proposed.topicName });
          if (!concept) {
            createConcept(db, {
              id: conceptId, topicId, title: proposed.title, difficulty: 3,
              source: provenance.source, sourceId: provenance.sourceId,
              tags: ["repository", provenance.repo, ...(watchedFix ? ["watched-fix"] : [])],
            });
          }
          if (!objective) createLearningObjective(db, { id: objectiveId, conceptId, capabilityId: capability });
          saveRepositoryCaptureContext(db, { version: 1, objectiveId, problem: input.problem, watchedFix, provenance });
          const link = getGoalObjective(db, goalId, objectiveId);
          const linkMatches = link?.is_active === true && link.importance === "core" && link.target_readiness === "independent" &&
            link.require_transfer && link.require_durability && link.preparation_strategy === strategy;
          if (!linkMatches) {
            setGoalObjective(db, {
              goalId, objectiveId, importance: "core", targetReadiness: "independent",
              requireTransfer: true, requireDurability: true, preparationStrategy: strategy,
            });
          }
          return {
            status: "captured" as const, alreadyCaptured: Boolean(concept && objective && linkMatches),
            profile: profileId, goalId, topicId, conceptId, objectiveId, capability, watchedFix,
            provenance, watchedFixSemantics,
            suggestedNextOperation: { tool: "study_resume" as const, args: { profile: profileId, goalId, oneEpisode: true as const } },
          };
        }).immediate();
      } finally {
        db.close();
      }
    },
  };
}
