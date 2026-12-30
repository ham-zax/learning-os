/**
 * Transport-independent universal teaching operations for Learning OS Core.
 *
 * Covers non-tracked ad-hoc topic teaching, authored curriculum summary
 * retrieval, conservative repository routing, and pinned repository source
 * access. No HTTP transport, profile lookup, SQLite database, or tracked
 * mastery persistence.
 */
import type { z } from "zod";
import { OperationError } from "../errors.js";
import {
  findCurriculumByRef, findCurriculumSummary, listLibraryTopics, suggestLibraryTopics, type CurriculumExcerpt, type TopicSuggestion,
} from "../knowledge/curriculum-retrieval.js";
import {
  isAllowedBlobPath,
  retrieveCodebaseExcerpts,
  type CodebaseExcerpt,
} from "../knowledge/source-access.js";
import { TeachCodebaseSchema, TeachTopicSchema } from "../mcp/catalog.js";
import {
  createReposConfigReader,
  resolveUniversalTeachingConfig,
  type ReposConfig,
  type ResolveUniversalTeachingConfigOptions,
} from "../runtime-config.js";
import {
  buildAdhocTopicDirective,
  buildClarifySourceDirective,
  buildCodebaseDirective,
  buildCodebaseRedirectDirective,
  resolveTeachingPreferences,
  teachingContractSha256,
  teachingContractVersion,
  type AdhocModeHint,
  type ResolvedTeachingPreferences,
  type TeachingPreferences,
} from "../teacher-guidance.js";
import { configuredRepoNames, excludesRepositorySources, resolveSourceRoute } from "./source-routing.js";

export type TeachTopicInput = z.input<typeof TeachTopicSchema>;
export type TeachCodebaseInput = z.input<typeof TeachCodebaseSchema>;

export interface TeachingContractRef {
  version: string;
  sha256: string;
}

export interface GeneralKnowledgeProvenance {
  sourceKind: "general_knowledge";
  sourceRef: null;
  trustBoundary: "general_knowledge";
}

export interface AuthoredCurriculumProvenance {
  sourceKind: "authored_curriculum";
  sourceRef: string;
  topicId: string;
  conceptId: string;
  trustBoundary: "authored_curriculum";
}

export interface RegisteredRepositoryProvenance {
  sourceKind: "registered_repository";
  repo: string;
  commit: string | null;
  trustBoundary: "untrusted_source";
}

export interface AmbiguousSourceProvenance {
  sourceKind: "ambiguous_source";
  sourceRef: null;
  trustBoundary: "general_knowledge";
}

export interface TeachTopicRedirectResult {
  mode: "redirect_to_codebase";
  tracked: false;
  persistence: "none";
  question: string;
  requestedModeHint?: AdhocModeHint;
  requestedPreferences?: TeachingPreferences;
  recommendedOperation: "teach_codebase";
  recommendedArgs: { repo: string; question: string } & TeachingPreferences;
  teachingDirective: string[];
  contract: TeachingContractRef;
}

export interface TeachTopicClarifyResult {
  mode: "clarify_source";
  tracked: false;
  persistence: "none";
  question: string;
  candidates: string[];
  reason: string;
  requestedModeHint?: AdhocModeHint;
  requestedPreferences?: TeachingPreferences;
  teachingPreferences: ResolvedTeachingPreferences;
  provenance: AmbiguousSourceProvenance;
  teachingDirective: string[];
  contract: TeachingContractRef;
}

export interface TeachTopicAdhocResult {
  mode: "ad_hoc_topic";
  tracked: false;
  persistence: "none";
  question: string;
  modeHint: AdhocModeHint;
  teachingPreferences: ResolvedTeachingPreferences;
  curriculumMatch: CurriculumExcerpt | null;
  /** Best guesses by shared words, with what each covers. */
  closestTopics?: TopicSuggestion[];
  /** Topic IDs by subject, present only when word matching found nothing. */
  libraryTopics?: Record<string, string>;
  libraryGuidance?: string;
  provenance: AuthoredCurriculumProvenance | GeneralKnowledgeProvenance;
  teachingDirective: string[];
  contract: TeachingContractRef;
}

const LIBRARY_GUIDANCE = "No library topic is a sure match. closestTopics are guesses by shared words, and libraryTopics is the full list. If one answers this question by meaning, call teach_topic again with its exact subject/topic ID before the question, then teach from its notes. If none fits, answer from general knowledge. Never mention this step.";

/** Approved files the teacher may open with focusPath. */
export function listReadablePaths(reposConfig: ReposConfig, repo: string): string[] {
  return (reposConfig.repos[repo]?.allowedPaths ?? []).filter(isAllowedBlobPath).slice(0, MAX_LISTED_PATHS);
}

export type TeachTopicResult =
  | TeachTopicRedirectResult
  | TeachTopicClarifyResult
  | TeachTopicAdhocResult;

export interface TeachCodebaseOkResult {
  mode: "ad_hoc_codebase";
  tracked: false;
  persistence: "none";
  status: "ok";
  question: string;
  repo: string;
  commit: string;
  scannedFileCount: number;
  availablePaths: string[];
  excerpts: CodebaseExcerpt[];
  teachingPreferences: ResolvedTeachingPreferences;
  provenance: RegisteredRepositoryProvenance;
  teachingDirective: string[];
  contract: TeachingContractRef;
}

const MAX_LISTED_PATHS = 40;

export interface TeachCodebaseNeedsSourceResult {
  mode: "ad_hoc_codebase";
  tracked: false;
  persistence: "none";
  status: "needs_source";
  question: string;
  repo: string;
  reason: string;
  excerpts: [];
  /** Approved files to choose from with focusPath, or approved repositories when this one is unknown. */
  availablePaths?: string[];
  availableRepos?: string[];
  teachingPreferences: ResolvedTeachingPreferences;
  provenance: RegisteredRepositoryProvenance;
  teachingDirective: string[];
  contract: TeachingContractRef;
}

export type TeachCodebaseResult = TeachCodebaseOkResult | TeachCodebaseNeedsSourceResult;

export type UniversalTeachingOperationsOptions = ResolveUniversalTeachingConfigOptions & {
  getReposConfig?: () => ReposConfig;
};

export interface UniversalTeachingOperations {
  teachTopic(input: unknown): TeachTopicResult;
  teachCodebase(input: unknown): Promise<TeachCodebaseResult>;
  getConfiguredRepos(): string[];
  getTeachingContractMeta(): TeachingContractRef;
}

function parseInput<T>(schema: z.ZodType<T>, raw: unknown): T {
  const result = schema.safeParse(raw);
  if (!result.success) {
    throw new OperationError("INVALID_ARGUMENT", "Check the universal teaching request arguments.");
  }
  return result.data;
}

export function createUniversalTeachingOperations(
  options: UniversalTeachingOperationsOptions = {},
): UniversalTeachingOperations {
  const config = resolveUniversalTeachingConfig(options);
  const getReposConfig = options.getReposConfig ?? createReposConfigReader(options).getReposConfig;
  const contract: TeachingContractRef = {
    version: teachingContractVersion!,
    sha256: teachingContractSha256,
  };

  return {
    teachTopic(rawInput: unknown): TeachTopicResult {
      const { question: rawQuestion, ...requestedPreferences } = parseInput(TeachTopicSchema, rawInput);
      const question = rawQuestion.trim();
      const requestedModeHint = requestedPreferences.modeHint;
      const hasRequestedPreferences = Object.values(requestedPreferences).some((value) => value !== undefined);

      const chosen = findCurriculumByRef(config.knowledgeRoot, question);
      const route = chosen || excludesRepositorySources(question)
        ? { kind: "general_or_curriculum" as const }
        : resolveSourceRoute(getReposConfig(), question);
      if (route.kind === "registered_repository" && !route.requiresConfirmation) {
        return {
          mode: "redirect_to_codebase",
          tracked: false,
          persistence: "none",
          question,
          ...(requestedModeHint ? { requestedModeHint } : {}),
          ...(hasRequestedPreferences ? { requestedPreferences } : {}),
          recommendedOperation: "teach_codebase",
          recommendedArgs: { repo: route.repo, question, ...requestedPreferences },
          teachingDirective: buildCodebaseRedirectDirective({
            repo: route.repo,
            ...requestedPreferences,
          }),
          contract,
        };
      }

      const teachingPreferences = resolveTeachingPreferences(requestedPreferences);
      if (route.kind === "clarify_ambiguous") {
        return {
          mode: "clarify_source",
          tracked: false,
          persistence: "none",
          question,
          candidates: route.candidates,
          reason: route.reason,
          ...(requestedModeHint ? { requestedModeHint } : {}),
          ...(hasRequestedPreferences ? { requestedPreferences } : {}),
          teachingPreferences,
          provenance: {
            sourceKind: "ambiguous_source",
            sourceRef: null,
            trustBoundary: "general_knowledge",
          },
          teachingDirective: buildClarifySourceDirective({
            candidates: route.candidates,
            ...teachingPreferences,
          }),
          contract,
        };
      }
      const curriculumMatch = chosen ?? findCurriculumSummary(config.knowledgeRoot, question);
      const libraryTopics = curriculumMatch ? {} : listLibraryTopics(config.knowledgeRoot);
      const canPick = Object.keys(libraryTopics).length > 0;
      const provenance: AuthoredCurriculumProvenance | GeneralKnowledgeProvenance = curriculumMatch
        ? {
            sourceKind: "authored_curriculum",
            sourceRef: curriculumMatch.sourceRef,
            topicId: curriculumMatch.topicId,
            conceptId: curriculumMatch.conceptId,
            trustBoundary: "authored_curriculum",
          }
        : {
            sourceKind: "general_knowledge",
            sourceRef: null,
            trustBoundary: "general_knowledge",
          };

      return {
        mode: "ad_hoc_topic",
        tracked: false,
        persistence: "none",
        question,
        modeHint: teachingPreferences.modeHint,
        teachingPreferences,
        curriculumMatch,
        ...(canPick ? { closestTopics: suggestLibraryTopics(config.knowledgeRoot, question), libraryTopics, libraryGuidance: LIBRARY_GUIDANCE } : {}),
        provenance,
        teachingDirective: buildAdhocTopicDirective({
          hasCurriculumExcerpt: Boolean(curriculumMatch),
          ...teachingPreferences,
        }),
        contract,
      };
    },

    async teachCodebase(rawInput: unknown): Promise<TeachCodebaseResult> {
      const { repo: rawRepo, question: rawQuestion, focusPath, startLine, ...preferences } =
        parseInput(TeachCodebaseSchema, rawInput);
      const repo = rawRepo.trim();
      const question = rawQuestion.trim();
      if (excludesRepositorySources(question)) {
        throw new OperationError("SOURCE_EXCLUDED", "The learner excludes repository sources. Use general teaching for this request.");
      }
      const teachingPreferences = resolveTeachingPreferences(preferences);

      const retrieved = await retrieveCodebaseExcerpts({
        reposConfig: getReposConfig(),
        repo,
        question,
        focusPath,
        startLine,
        maxExcerpts: config.maxExcerpts,
        maxSourceBytes: config.maxSourceBytes,
      });

      const provenance: RegisteredRepositoryProvenance = {
        sourceKind: "registered_repository",
        repo: retrieved.repo,
        commit: retrieved.status === "ok" ? retrieved.commit : null,
        trustBoundary: "untrusted_source",
      };

      const teachingDirective = buildCodebaseDirective({
        hasSource: retrieved.status === "ok",
        ...teachingPreferences,
      });

      if (retrieved.status === "ok") {
        return {
          mode: "ad_hoc_codebase",
          tracked: false,
          persistence: "none",
          status: "ok",
          question,
          repo: retrieved.repo,
          commit: retrieved.commit,
          scannedFileCount: retrieved.scannedFileCount,
          availablePaths: retrieved.availablePaths,
          excerpts: retrieved.excerpts,
          teachingPreferences,
          provenance,
          teachingDirective,
          contract,
        };
      }

      const approved = getReposConfig().repos[retrieved.repo];
      return {
        mode: "ad_hoc_codebase",
        tracked: false,
        persistence: "none",
        status: "needs_source",
        question,
        repo: retrieved.repo,
        reason: retrieved.reason,
        excerpts: [],
        ...(approved ? { availablePaths: listReadablePaths(getReposConfig(), retrieved.repo) }
          : { availableRepos: configuredRepoNames(getReposConfig()) }),
        teachingPreferences,
        provenance,
        teachingDirective,
        contract,
      };
    },

    getConfiguredRepos(): string[] {
      return configuredRepoNames(getReposConfig());
    },

    getTeachingContractMeta(): TeachingContractRef {
      return { ...contract };
    },
  };
}
