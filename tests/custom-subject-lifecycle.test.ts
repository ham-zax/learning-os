import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createTeacherWorkspace } from "../src/workspace.js";
import { callLearningOsTool } from "../src/mcp/tools.js";
import { openProfileDatabase } from "../src/profile/index.js";
import type { ChallengeIntent } from "../src/selection/types.js";
import type { OnboardingIntake } from "../src/onboarding/types.js";

const knowledgeRoot = resolve(fileURLToPath(new URL("../knowledge", import.meta.url)));
let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "learning-os-economics-")); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("provisions a custom non-technical subject and preserves assistance, commitment, review and continuation semantics", () => {
  const dataDir = join(root, "data");
  const context = { dataDir, knowledgeRoot };
  const workspace = createTeacherWorkspace(context);
  const intake: OnboardingIntake = {
    targetOutcome: "Understand foundational economics", purpose: "long_term_mastery", deadlineAt: null,
    availability: { minutesPerDay: 20, daysPerWeek: 3 },
    mustCover: ["Inflation and purchasing power", "Price elasticity", "Scarcity and opportunity cost", "Supply and demand"].map(label => ({ label, custom: true })),
  };
  const planningNow = "2026-12-11T08:45:00Z";
  const proposal = workspace.buildOnboardingProposal({ intake, now: planningNow });
  expect(proposal.status).toBe("ready_for_confirmation");
  expect(proposal.objectives).toHaveLength(4);
  expect(proposal.objectives.every(o => o.capability === "explain")).toBe(true);
  const missingConcepts = proposal.coverage.map(c => workspace.deriveMissingConceptMaterialization({ proposal, coverageKey: c.key, topic: "Economics" }));
  const apply = { intake, proposal, planningNow, confirmedAt: planningNow, confirmed: true, profile: { id: "economics", displayName: "Economics" }, missingConcepts };
  expect(() => workspace.applyConfirmedOnboarding({ ...apply, confirmed: false })).toThrow(/confirmation/i);
  expect(() => workspace.applyConfirmedOnboarding({ ...apply, intake: { ...intake, targetOutcome: "Different outcome" } })).toThrow(/stale/i);
  expect(workspace.listProfiles()).toEqual([]);
  workspace.applyConfirmedOnboarding(apply);
  const profile = "economics";
  const tool = (name: string, args: Record<string, unknown> = {}) => callLearningOsTool(name, { profile, ...args }, context);
  expect(tool("study_status")).toMatchObject({ profile, goal: { totalActiveObjectives: 4, byReadiness: { unknown: 4 } }, dueCount: 0 });
  const prompts: Record<string, [string, string]> = {
    "inflation-and-purchasing-power": ["What happens to purchasing power when prices rise but income stays fixed?", "The same nominal income buys fewer goods as prices rise."],
    "price-elasticity": ["What does elastic demand mean?", "Quantity demanded changes proportionally more than price."],
    "scarcity-and-opportunity-cost": ["Why does choosing one use of a limited resource incur opportunity cost?", "Resources are limited, so choosing one option gives up the value of the next-best alternative."],
    "supply-and-demand": ["What happens to equilibrium price when demand rises, other things equal?", "With an upward-sloping supply curve, the equilibrium price rises."],
  };
  const cases = ["exposed", "hinted", "unaided"] as const;
  const results: { objectiveId: string; response: string; attemptId: number; retrieval: number; readiness: string }[] = [];
  for (const [index, assistance] of cases.entries()) {
    const rec = tool("study_next", { oneEpisode: true });
    expect(rec).toMatchObject({ continuation: { kind: "recommend", item: { intent: { taskForm: "explanation", capabilityId: "explain" } } }, calibratedMatch: null, availableScaffolds: [] });
    const intent = (rec.continuation as { item: { intent: ChallengeIntent } }).item.intent;
    const [prompt, response] = prompts[intent.conceptId]!;
    const id = "economics-synthetic-" + index;
    const opened = tool("study_next", {
      oneEpisode: true, promptText: prompt,
      challengeSpec: {
        id, version: 1, publicPrompt: prompt, taskForm: intent.taskForm, deliveryContext: intent.deliveryContext,
        targets: [{ objectiveId: intent.objectiveId, novelty: intent.novelty, criterionIds: ["mechanism"] }],
        rubric: { id: id + "-rubric", version: 1, criteria: [{ id: "mechanism", objectiveId: intent.objectiveId, required: true, description: "Explains the relevant economic relationship." }] },
        verification: { required: false, basis: "frozen_rubric" }, gradingBasis: "frozen_rubric",
      },
    });
    expect(opened.kind).toBe("opened");
    const attemptId = (opened.attempt as { id: number }).id;
    const sessionId = (opened.session as { id: number }).id;
    const questionSeq = (opened.presentation as { seq: number }).seq;
    const resumed = tool("study_next", { oneEpisode: true });
    expect(resumed).toMatchObject({ continuation: { kind: "resume" } });
    if (assistance === "exposed") tool("study_submit", { action: "teach_first", attemptId, sessionId, learnerRequestText: "Explain the answer first (synthetic fixture).", objectiveIds: [intent.objectiveId], exposureType: "solution_walkthrough", content: response });
    if (assistance === "hinted") tool("study_help", { kind: "hint", attemptId, level: 3, scope: { objectiveId: intent.objectiveId } });
    const answer = { action: "commit", attemptId, questionSeq, responseText: response };
    expect(() => tool("study_submit", { ...answer, questionSeq: 999 })).toThrow();
    tool("study_submit", answer);
    expect(tool("study_submit", answer)).toMatchObject({ alreadySubmitted: true });
    const assessed = tool("study_submit", { action: "assess", attemptId, assessment: {
      evaluatorType: "agent", assessmentBasis: "frozen_rubric",
      objectiveResults: [{ objectiveId: intent.objectiveId, result: "correct", criteriaMet: ["mechanism"], criteriaUnmet: [], rationale: "Synthetic mechanical fixture; not learner performance." }],
    } });
    expect(assessed.feedbackClosed).toBe(true);
    results.push({ objectiveId: intent.objectiveId, response, attemptId, retrieval: assistance === "unaided" ? 1 : 0, readiness: assistance === "exposed" ? "exposed" : "guided" });
  }
  const db = openProfileDatabase(profile, { dataDir });
  try {
    expect(db.pragma("user_version", { simple: true })).toBe(24);
    for (const row of results) {
      expect(db.prepare("SELECT response_text FROM attempts WHERE id = ?").get(row.attemptId)).toEqual({ response_text: row.response });
      expect(db.prepare("SELECT retrieval_valid FROM evidence_events WHERE objective_id = ?").get(row.objectiveId)).toEqual({ retrieval_valid: row.retrieval });
      expect(db.prepare("SELECT readiness FROM objective_projections WHERE objective_id = ?").get(row.objectiveId)).toEqual({ readiness: row.readiness });
    }
    expect(db.prepare("SELECT COUNT(*) AS n FROM attempts").get()).toEqual({ n: 3 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM evidence_events").get()).toEqual({ n: 3 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM review_cards").get()).toEqual({ n: 1 });
    expect(db.prepare("SELECT objective_id FROM review_cards").get()).toEqual({ objective_id: results[2]!.objectiveId });
    expect(db.pragma("foreign_key_check")).toEqual([]);
  } finally { db.close(); }
  expect(tool("study_status")).toMatchObject({ goal: { byReadiness: { unknown: 1, exposed: 1, guided: 2, independent: 0 } } });
  expect(tool("study_next", { oneEpisode: true })).toMatchObject({ continuation: { kind: "recommend" } });
});
