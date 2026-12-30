import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { z } from "zod";
import type {
  AdhocModeHintSchema,
  DepthPreferenceSchema,
  PacePreferenceSchema,
  QuestioningPreferenceSchema,
} from "./mcp/catalog.js";
import type { PedagogyStage } from "./teacher-pedagogy.js";

export type AdhocModeHint = z.infer<typeof AdhocModeHintSchema>;
export type QuestioningPreference = z.infer<typeof QuestioningPreferenceSchema>;
export type PacePreference = z.infer<typeof PacePreferenceSchema>;
export type DepthPreference = z.infer<typeof DepthPreferenceSchema>;

export interface ResolvedTeachingPreferences {
  modeHint: AdhocModeHint;
  questioning: QuestioningPreference;
  pace: PacePreference;
  depth: DepthPreference;
}

export type TeachingPreferences = Partial<ResolvedTeachingPreferences>;

export function resolveTeachingPreferences(input: TeachingPreferences = {}): ResolvedTeachingPreferences {
  const { modeHint = "adaptive", questioning = "auto", pace = "standard", depth = "standard" } = input;
  return {
    modeHint,
    questioning: modeHint === "explain" && questioning === "auto" ? "none" : questioning,
    pace,
    depth,
  };
}

const REQUIRED_SITUATIONS = [
  "teaching_preferences",
  "challenge_authoring",
  "answer_coverage",
  "assessment_integrity",
  "performance_coverage",
  "capability_visuals",
  "learner_signals",
  "assisted_response",
  "resume_worked_example",
  "continue_response",
  "successful_feedback",
  "adhoc_boundary",
  "adhoc_adaptive",
  "adhoc_presentation",
  "adhoc_grounding",
  "adhoc_curriculum_context",
  "adhoc_learning_goal",
  "why_now",
  "next_step",
  "progress_answer",
  "revision_note",
  "goal_code",
  "adhoc_source_privacy",
  "adhoc_explain",
  "adhoc_stepwise",
  "questioning_auto",
  "questioning_none",
  "questioning_guided",
  "questioning_stop",
  "pace_slow",
  "depth_overview",
  "depth_deep",
  "interview_mock",
  "design_interview",
  "causal_repair",
  "reconstruction_guidance",
  "feynman_clarify",
  "worked_example",
  "completion",
  "independent",
  "transfer",
] as const;

const FADING_STAGE_KEYS = ["worked_example", "completion", "independent", "transfer"] as const;

const text = readFileSync(new URL("../skills/learning-os-teacher/references/shared-teaching-contract.md", import.meta.url), "utf8");
export const teachingContractSha256 = createHash("sha256").update(text).digest("hex");
export const teachingContractVersion = /^Version: (\d+\.\d+\.\d+)$/m.exec(text)?.[1];
if (!teachingContractVersion) throw new Error("Shared teaching contract version is missing.");
const sections = new Map<string, string[]>();
let current: string[] | undefined;
for (const line of text.split("\n")) {
  if (line.startsWith("## ")) {
    const name = line.slice(3).trim();
    if (sections.has(name)) throw new Error("Duplicate teaching situation: " + name);
    current = [];
    sections.set(name, current);
  } else if (current && line.startsWith("- ")) current.push(line.slice(2));
}
for (const name of REQUIRED_SITUATIONS) {
  if (!sections.get(name)?.length) {
    throw new Error("Missing shared teaching situation: " + name);
  }
}

const fadingLadderRules = FADING_STAGE_KEYS.map((key) => sections.get(key)![0]!);

export function getTeachingGuidance(...situations: string[]) {
  const rules = situations.flatMap(situation => {
    const section = sections.get(situation);
    if (!section?.length) throw new Error("Unknown teaching situation: " + situation);
    return section;
  });
  return { version: teachingContractVersion, sha256: teachingContractSha256, situations, rules };
}

export function getResponseGuidance(
  mode: string,
  designInterviewProbes = false,
  pedagogyStage?: PedagogyStage | null,
  progress?: "assisted_response" | "continue_response",
  resumeWorkedExample = false,
  clarified = false,
) {
  if (mode === "interview" || mode === "mock") {
    return getTeachingGuidance(
      "performance_coverage",
      "interview_mock",
      ...(mode === "interview" && designInterviewProbes ? ["design_interview"] : []),
      ...(pedagogyStage === "transfer" ? ["transfer"] : []),
    );
  }
  return getTeachingGuidance(
    "answer_coverage",
    ...(clarified ? ["feynman_clarify"] : []),
    "learner_signals",
    "capability_visuals",
    ...(progress ? [progress] : []),
    ...(progress === "assisted_response" && resumeWorkedExample ? ["resume_worked_example"] : []),
    ...(pedagogyStage && (!progress || (progress === "continue_response" && pedagogyStage === "transfer"))
      ? [pedagogyStage] : []),
  );
}

export interface TrackedGuidanceInput {
  phase: string;
  /** Present on a recommendation, before a session exists. */
  intent?: { deliveryContext?: string };
  deliveryContext?: string;
  designInterviewProbes?: boolean;
  pedagogy?: { stage: PedagogyStage } | null;
  hasAssistance?: boolean;
  answeredSubquestions?: readonly unknown[];
  currentQuestion?: { chunking: string } | null;
  feedback?: { nextAction: string } | null;
}

/**
 * Single authoritative tracked-phase guidance composer. Returns only the rules
 * needed for the active tracked phase without relying on earlier tool turns.
 */
export function getTrackedPhaseGuidance(
  state: TrackedGuidanceInput | null | undefined,
  options?: { resumeWorkedExample?: boolean; clarified?: boolean },
) {
  if (!state) return undefined;
  switch (state.phase) {
    case "recommendation":
      return getTeachingGuidance(
        "challenge_authoring",
        "why_now",
        ...(state.intent?.deliveryContext === "interview" || state.intent?.deliveryContext === "mock" ? ["interview_mock"] : []),
        ...(state.pedagogy?.stage ? [state.pedagogy.stage] : []),
      );
    case "awaiting_response": {
      const mode = state.deliveryContext ?? "practice";
      const continuing = state.answeredSubquestions?.length || state.currentQuestion?.chunking === "atomic";
      return getResponseGuidance(
        mode,
        Boolean(state.designInterviewProbes),
        state.pedagogy?.stage,
        state.hasAssistance ? "assisted_response" : continuing ? "continue_response" : undefined,
        options?.resumeWorkedExample,
        options?.clarified,
      );
    }
    case "awaiting_assessment":
      return getTeachingGuidance("assessment_integrity");
    case "feedback_repair":
      return getTeachingGuidance("causal_repair");
    case "reconstruction":
      return getTeachingGuidance("reconstruction_guidance");
    case "completion":
    case "pending_attempt":
      if (state.feedback?.nextAction === "complete_feedback") return getTeachingGuidance("successful_feedback", "next_step");
      return state.phase === "completion" ? getTeachingGuidance("next_step") : undefined;
    case "no_action":
      return getTeachingGuidance("next_step");
    default:
      return undefined;
  }
}

/**
 * Returns only the situation-specific rules. Unknown situations return an empty list so a new
 * caller can never inherit rules that do not apply to it.
 */
export function getTeachingContractSlice(situation: string): string[] {
  if (situation === "fading_ladder") return [...fadingLadderRules];
  const rules = sections.get(situation);
  return rules ? [...rules] : [];
}

function preferenceSituations(preferences: TeachingPreferences, compact = false): string[] {
  const { modeHint, questioning, pace, depth } = resolveTeachingPreferences(preferences);
  return [
    ...(compact ? [] : ["teaching_preferences"]),
    ...(compact && modeHint === "adaptive" ? [] : [`adhoc_${modeHint}`]),
    ...(pace === "slow" ? ["pace_slow"] : []),
    ...(depth === "standard" ? [] : [`depth_${depth}`]),
    `questioning_${questioning}`,
    ...(questioning === "none" ? [] : ["questioning_stop"]),
  ];
}

function composeAdhocDirective(
  preferences: TeachingPreferences,
  options: { compact?: boolean; extraSituations?: string[] } = {},
): string[] {
  const { compact = false, extraSituations = [] } = options;
  return getTeachingGuidance(
    "adhoc_boundary",
    "adhoc_source_privacy",
    ...preferenceSituations(preferences, compact),
    ...extraSituations,
  ).rules;
}

export function getAdhocTeachingSlice(modeOrPreferences: AdhocModeHint | TeachingPreferences = {}): string[] {
  const preferences = typeof modeOrPreferences === "string" ? { modeHint: modeOrPreferences } : modeOrPreferences;
  return composeAdhocDirective(preferences, {
    extraSituations: ["adhoc_presentation", "adhoc_grounding", "capability_visuals"],
  });
}

export function buildAdhocTopicDirective({ hasCurriculumExcerpt, ...preferences }: {
  hasCurriculumExcerpt: boolean;
} & TeachingPreferences): string[] {
  return [
    ...getAdhocTeachingSlice(preferences),
    ...(hasCurriculumExcerpt ? getTeachingContractSlice("adhoc_curriculum_context") : []),
  ];
}

export function buildCodebaseDirective({ hasSource, ...preferences }: {
  hasSource: boolean;
} & TeachingPreferences): string[] {
  if (!hasSource) {
    return [
      "Disclose the missing implementation evidence. Inspect authorized source or ask for the relevant path or snippet without fabricating code details. Pass the same teaching preferences when calling teach_codebase with focusPath.",
      ...composeAdhocDirective(preferences, { compact: true }),
    ];
  }
  return [
    "Trace concrete behavior from the excerpts. Cite paths and lines present in the evidence. Check referenced schema or runtime files from availablePaths before showing required fields or handoffs.",
    "To inspect another file from availablePaths, call teach_codebase with focusPath. Pass the same teaching preferences when calling teach_codebase with focusPath.",
    ...composeAdhocDirective(preferences, {
      extraSituations: ["adhoc_presentation", "capability_visuals"],
    }),
  ];
}

export function buildCodebaseRedirectDirective({ repo, modeHint, ...preferences }: {
  repo: string;
  modeHint?: AdhocModeHint | null;
} & Omit<TeachingPreferences, "modeHint">): string[] {
  return [
    `Call teach_codebase with recommendedArgs to inspect the approved snapshot of "${repo}" before answering, carrying forward the learner's teaching preferences.`,
    ...composeAdhocDirective({ ...preferences, modeHint: modeHint ?? undefined }, { compact: true }),
  ];
}

export function buildClarifySourceDirective({
  candidates,
  ...preferences
}: { candidates?: readonly string[] } & TeachingPreferences = {}): string[] {
  const candidateHint = candidates?.length ? ` (${candidates.join(", ")})` : "";
  return [
    `Clarify the intended source${candidateHint} before making source-specific claims without inventing implementation details. If the learner confirms a configured repository, call teach_codebase with the same teaching preferences.`,
    ...composeAdhocDirective(preferences, { compact: true }),
  ];
}
