/**
 * Transport-independent universal teaching operations for Learning OS Core.
 *
 * Covers non-tracked ad-hoc topic teaching, authored curriculum summary
 * retrieval, conservative repository routing, and pinned repository source
 * access. No HTTP transport, MCP catalog, profile lookup, SQLite database, or
 * tracked mastery persistence.
 */
import { z } from "zod";
import { OperationError } from "../errors.js";
import {
  findCurriculumSummary,
  type CurriculumExcerpt,
} from "../knowledge/curriculum-retrieval.js";
import {
  retrieveCodebaseExcerpts,
  type CodebaseExcerpt,
} from "../knowledge/source-access.js";
import {
  resolveUniversalTeachingConfig,
  type ResolveUniversalTeachingConfigOptions,
} from "../runtime-config.js";
import {
  buildAdhocTopicDirective,
  buildCodebaseDirective,
  buildCodebaseRedirectDirective,
  teachingContractSha256,
  teachingContractVersion,
  type AdhocModeHint,
} from "../teacher-guidance.js";
import { configuredRepoNames, matchConfiguredRepoInQuestion } from "./source-routing.js";

const TeachTopicInputSchema = z
  .object({
    question: z
      .string()
      .max(4096)
      .refine((value) => value.trim().length > 0, "question must be a non-empty string."),
    modeHint: z.enum(["adaptive", "explain", "stepwise"]).optional(),
  })
  .strict();

const TeachCodebaseInputSchema = z
  .object({
    repo: z
      .string()
      .max(128)
      .refine((value) => value.trim().length > 0, "repo must be a non-empty string."),
    question: z
      .string()
      .max(4096)
      .refine((value) => value.trim().length > 0, "question must be a non-empty string."),
    focusPath: z
      .string()
      .max(240)
      .refine((value) => value.trim().length > 0, "focusPath must be a non-empty string.")
      .optional(),
    startLine: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional(),
  })
  .strict();

export type TeachTopicInput = z.input<typeof TeachTopicInputSchema>;
export type TeachCodebaseInput = z.input<typeof TeachCodebaseInputSchema>;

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
  untrustedSource: true;
}

export interface TeachTopicRedirectResult {
  mode: "redirect_to_codebase";
  tracked: false;
  persistence: "none";
  sourceKind: "registered_repository_redirect";
  question: string;
  requestedModeHint?: AdhocModeHint;
  recommendedOperation: "teach_codebase";
  recommendedTool: "teach_codebase";
  recommendedArgs: { repo: string; question: string };
  teachingDirective: string[];
  contract: TeachingContractRef;
}

export interface TeachTopicAdhocResult {
  mode: "ad_hoc_topic";
  tracked: false;
  persistence: "none";
  sourceKind: "authored_curriculum" | "general_knowledge";
  question: string;
  modeHint: AdhocModeHint;
  curriculumMatch: CurriculumExcerpt | null;
  provenance: AuthoredCurriculumProvenance | GeneralKnowledgeProvenance;
  teachingDirective: string[];
  contract: TeachingContractRef;
}

export type TeachTopicResult = TeachTopicRedirectResult | TeachTopicAdhocResult;

export interface TeachCodebaseOkResult {
  mode: "ad_hoc_codebase";
  tracked: false;
  persistence: "none";
  sourceKind: "registered_repository";
  status: "ok";
  question: string;
  repo: string;
  commit: string;
  scannedFileCount: number;
  availablePaths: string[];
  excerpts: CodebaseExcerpt[];
  provenance: RegisteredRepositoryProvenance;
  teachingDirective: string[];
  contract: TeachingContractRef;
}

export interface TeachCodebaseNeedsSourceResult {
  mode: "ad_hoc_codebase";
  tracked: false;
  persistence: "none";
  sourceKind: "registered_repository";
  status: "needs_source";
  question: string;
  repo: string;
  reason: string;
  excerpts: [];
  provenance: RegisteredRepositoryProvenance;
  teachingDirective: string[];
  contract: TeachingContractRef;
}

export type TeachCodebaseResult = TeachCodebaseOkResult | TeachCodebaseNeedsSourceResult;

export type UniversalTeachingOperationsOptions = ResolveUniversalTeachingConfigOptions;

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
  const contract: TeachingContractRef = {
    version: teachingContractVersion!,
    sha256: teachingContractSha256,
  };

  return {
    teachTopic(rawInput: unknown): TeachTopicResult {
      const parsed = parseInput(TeachTopicInputSchema, rawInput);
      const question = parsed.question.trim();
      const requestedModeHint = parsed.modeHint ?? null;

      const matchedRepo = matchConfiguredRepoInQuestion(config.reposConfig, question);
      if (matchedRepo) {
        return {
          mode: "redirect_to_codebase",
          tracked: false,
          persistence: "none",
          sourceKind: "registered_repository_redirect",
          question,
          ...(requestedModeHint ? { requestedModeHint } : {}),
          recommendedOperation: "teach_codebase",
          recommendedTool: "teach_codebase",
          recommendedArgs: { repo: matchedRepo, question },
          teachingDirective: buildCodebaseRedirectDirective({
            repo: matchedRepo,
            modeHint: requestedModeHint,
          }),
          contract,
        };
      }

      const modeHint: AdhocModeHint = requestedModeHint ?? "adaptive";
      const curriculumMatch = findCurriculumSummary(config.knowledgeRoot, question);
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
        sourceKind: curriculumMatch ? "authored_curriculum" : "general_knowledge",
        question,
        modeHint,
        curriculumMatch,
        provenance,
        teachingDirective: buildAdhocTopicDirective({
          hasCurriculumExcerpt: Boolean(curriculumMatch),
          modeHint,
        }),
        contract,
      };
    },

    async teachCodebase(rawInput: unknown): Promise<TeachCodebaseResult> {
      const parsed = parseInput(TeachCodebaseInputSchema, rawInput);
      const repo = parsed.repo.trim();
      const question = parsed.question.trim();

      const retrieved = await retrieveCodebaseExcerpts({
        reposConfig: config.reposConfig,
        repo,
        question,
        focusPath: parsed.focusPath,
        startLine: parsed.startLine,
        maxExcerpts: config.maxExcerpts,
        maxSourceBytes: config.maxSourceBytes,
      });

      const provenance: RegisteredRepositoryProvenance = {
        sourceKind: "registered_repository",
        repo: retrieved.repo,
        commit: retrieved.status === "ok" ? retrieved.commit : null,
        trustBoundary: "untrusted_source",
        untrustedSource: true,
      };

      const teachingDirective = buildCodebaseDirective({
        hasSource: retrieved.status === "ok",
      });

      if (retrieved.status === "ok") {
        return {
          mode: "ad_hoc_codebase",
          tracked: false,
          persistence: "none",
          sourceKind: "registered_repository",
          status: "ok",
          question,
          repo: retrieved.repo,
          commit: retrieved.commit,
          scannedFileCount: retrieved.scannedFileCount,
          availablePaths: retrieved.availablePaths,
          excerpts: retrieved.excerpts,
          provenance,
          teachingDirective,
          contract,
        };
      }

      return {
        mode: "ad_hoc_codebase",
        tracked: false,
        persistence: "none",
        sourceKind: "registered_repository",
        status: "needs_source",
        question,
        repo: retrieved.repo,
        reason: retrieved.reason,
        excerpts: [],
        provenance,
        teachingDirective,
        contract,
      };
    },

    getConfiguredRepos(): string[] {
      return configuredRepoNames(config.reposConfig);
    },

    getTeachingContractMeta(): TeachingContractRef {
      return { ...contract };
    },
  };
}
