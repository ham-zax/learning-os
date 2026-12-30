import type { z } from "zod";
import { loadKnowledgeCatalog } from "../onboarding/catalog.js";
import type { OnboardingProposal } from "../onboarding/types.js";
import { listProfiles } from "../profile/index.js";
import type { ConfirmPlanSchema, PlanSchema } from "./catalog.js";
import type { privateStore } from "./private-store.js";
import type { createTrail } from "./trail.js";
import { OperationError } from "../errors.js";

type Result = Record<string, unknown>;
type Planning = {
  dataDir: string;
  knowledgeRoot: string;
  study(tool: string, args: Result): Promise<Result>;
  learnerId(name?: string): string | null;
  goalId(profile: string, name: string): string;
  store: ReturnType<typeof privateStore>;
  trail: ReturnType<typeof createTrail>;
};
const key = (name: string) => name.toLowerCase().trim().replace(/[-_ ]+/gu, " ");
const broad = new Map([
  ["distributed systems", ["Scalability Fundamentals", "CAP Theorem", "Consistent Hashing", "Caching"]],
  ["sql", ["SQL Fundamentals", "SQL vs NoSQL", "Database Indexing"]],
]);

function ordered(proposal: OnboardingProposal, custom: {coverageKey: string; conceptId: string; prerequisites: string[]}[]) {
  const included = proposal.coverage.filter(item => item.disposition === "include");
  const topics: string[] = [];
  const seen = new Set<string>();
  function visit(item: typeof included[number]) {
    if (seen.has(item.key)) return;
    seen.add(item.key);
    const added = custom.find(c => c.coverageKey === item.key);
    for (const id of added?.prerequisites ?? item.prerequisites) {
      const parent = included.find(c => c.conceptId === id || custom.some(m => m.coverageKey === c.key && m.conceptId === id));
      if (parent) visit(parent);
    }
    topics.push(item.label);
  }
  included.forEach(visit);
  return topics;
}

export function createPlanning({ dataDir, knowledgeRoot, study, learnerId, goalId, store, trail }: Planning) {
  const instructions = { saved: false, nextAction: "confirm_plan",
    how: "Show this plan and its defaults. Wait for explicit approval before confirm_plan. If anything changes, call plan again." };
  async function plan(input: z.infer<typeof PlanSchema>): Promise<Result> {
    const profile = learnerId(input.learner);
    const existingLearners = listProfiles({ dataDir }).map(p => p.displayName);
    const selection = profile ? { createsLearner: false } : {
      createsLearner: true, existingLearners,
      notice: "Approval creates a new learner profile. Check the name against existing learners before confirming.",
    };
    if (!profile && (input.addToGoal || input.code || (!input.learner && listProfiles({ dataDir }).length))) {
      return { saved: false, nextAction: "plan", how: "Choose an existing learner first.", learners: listProfiles({dataDir}).map(p => p.id) };
    }
    const extendGoalId = input.addToGoal && profile ? goalId(profile, input.addToGoal) : undefined;
    if (input.code) {
      if (Object.keys(input).some(field => !["code", "learner", "topic", "addToGoal"].includes(field))) {
        throw new OperationError("CODE_PLAN_FIELDS", "Use only topic, code, learner and addToGoal for a code plan.");
      }
      const { alreadySawFix, ...source } = input.code;
      const args = { ...source, profile, goalId: extendGoalId, title: input.topic, watchedFix: alreadySawFix ?? false };
      const { confirmationToken, confirmationGuidance: _, ...preview } = await study("study_capture", { action: "propose", ...args });
      const planToken = store.draft({ tool: "study_capture", args: { ...args, confirmationToken } });
      return { ...preview, ...instructions, planToken, defaults: { watchedFix: args.watchedFix, learner: profile } };
    }
    const catalog = loadKnowledgeCatalog(knowledgeRoot).topics;
    const concepts = catalog.flatMap(t => t.concepts);
    const match = (label: string) => {
      const name = key(label);
      const exact = concepts.filter(c => [key(c.title), key(c.conceptId)].includes(name));
      const matches = exact.length ? exact : concepts.filter(c => key(c.title) === name.replace(/ (basics|fundamentals)$/u, ""));
      const c = matches.length === 1 ? matches[0] : undefined;
      return c ? { label: c.title, topicId: c.topicId, conceptId: c.conceptId } : { label, custom: true };
    };
    const name = key(input.topic);
    if (!name || input.topics?.length === 0) return {
      saved: false, status: "needs_topics", nextAction: "plan", how: "Choose at least one topic.",
    };
    const subject = name.replace(/^(?:learn|study|how) /u, "").replace(/ works?$/u, "");
    const terms = subject.split(" ").map(word => word.replace(/^(?:indexes|indexing)$/u, "index"));
    const likely = concepts.filter(c => terms.some(term => term.length >= 3 &&
      key(c.title).split(" ").some(word => word === term || word === term + "ing"))).map(c => c.title);
    const choices = broad.get(subject) ?? catalog.find(t => key(t.topicName) === subject)?.concepts.map(c => c.title)
      ?? ("custom" in match(input.topic) || subject !== name ? likely : undefined);
    if (!input.topics && choices?.length) return {
      ...selection, saved: false, status: "choose_topics", choices, nextAction: "plan",
      how: "Ask which topics to include, then repeat plan with topics and the original details.",
    };
    if (!input.topics) {
      const { topics: asked, linked } = trail.around(profile, subject);
      if (asked.length + linked.length > 1) return {
        ...selection, saved: false, status: "choose_topics", choices: [...asked, ...linked], nextAction: "plan",
        askedAbout: asked, ...(linked.length ? { nearbyTopics: linked } : {}),
        how: "These come from the learner's own questions. Draft a short list of small topics, first to last: what the subject needs first, then what they asked about. Include a nearby topic only where the subject needs it, and add important parts they have not met. Asking is not knowing, so skip nothing. Then repeat plan with topics and the original details.",
      };
    }
    const areas = (input.topics ?? [input.topic]).map(match);
    const defaults: Result = {};
    const value = <T>(field: string, actual: T | undefined, fallback: T) => actual ?? (defaults[field] = fallback);
    const target = profile ? { mode: "existing_profile", profileId: profile }
      : { mode: "create_profile", displayName: input.learner ?? "Learner" };
    if (!input.learner) defaults.learner = profile ?? "Learner";
    if (!input.level) defaults.level = "unknown";
    if (extendGoalId && [input.goal,input.minutesPerDay,input.daysPerWeek,input.purpose,input.deadline].some(x => x !== undefined))
      throw new OperationError("INHERITED_GOAL", "An extension uses the existing goal and schedule.");
    const intake = {
      ...(extendGoalId ? {} : {
        targetOutcome: value("goal", input.goal, input.topic),
        purpose: value("purpose", input.purpose, "long_term_mastery"),
        deadlineAt: value("deadline", input.deadline, null),
        availability: { minutesPerDay: value("minutesPerDay", input.minutesPerDay, 30), daysPerWeek: value("daysPerWeek", input.daysPerWeek, 5) },
      }),
      mustCover: areas, strengths: input.strongIn?.map(match), weakAreas: input.weakIn?.map(match), exclusions: input.skip?.map(match),
      existingExperience: input.level && areas.map(a => ({ ...a, depth: ({ new: "none", rusty: "none", some: "working", strong: "deep" } as const)[input.level!] })),
    };
    const args = { target, intake, topic: input.topic, extendGoalId };
    const result = await study("study_onboard", { action: "propose", ...args });
    const proposal = result.proposal as OnboardingProposal;
    const topics = ordered(proposal, result.missingConcepts as Parameters<typeof ordered>[1]);
    if (!areas.length || !topics.length || !result.confirmationToken) return {
      saved: false, status: "needs_topics", nextAction: "plan", how: "Choose at least one included topic and resolve any open questions.",
      questions: proposal.unresolvedQuestions,
    };
    const planToken = store.draft({ tool: "study_onboard", args: { ...args, missingConcepts: result.missingConcepts,
      planningNow: result.planningNow, confirmationToken: result.confirmationToken } });
    return { ...instructions, ...selection, planToken, status: result.status, learner: profile ?? target.displayName, topics, defaults,
      goal: proposal.interpretedTarget, purpose: proposal.purpose, budget: proposal.timeBudget, assumptions: proposal.assumptions,
      custom: result.missingConcepts, deferred: proposal.coverage.filter(c => c.disposition !== "include").map(c => c.label) };
  }

  async function confirm({ planToken }: z.infer<typeof ConfirmPlanSchema>) {
    const { tool, args } = store.approved(planToken);
    const result = await study(tool, { ...args, action: "confirm", confirmed: true });
    trail.adopt((result.profile as {id?: string})?.id ?? null);
    return { saved: true, status: result.status, learner: (result.profile as {id?: string})?.id ?? result.profile,
      goal: result.goalId, nextAction: "next_lesson", how: "Use next_lesson with this learner and goal when ready." };
  }
  return { plan, confirm };
}
