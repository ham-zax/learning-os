import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { createConcept, createDatabase, createGoal, createTopic, setGoalObjective } from "../src/db/database.js";
import type { SessionFeedback } from "../src/kernel/feedback.js";
import { createLearningObjective } from "../src/kernel/foundation.js";
import type { TrackedSessionState } from "../src/operations/tracked-projection.js";
import { backupLearnerStore, createProfile, restoreLearnerStore, selectProfile } from "../src/profile/index.js";
import { createLearningOsRuntime, type LearningOsRuntime } from "../src/runtime.js";
import { deriveTeachingDecision, type TeachingDecision } from "../src/teacher-decision.js";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const knowledgeRoot = join(repoRoot, "knowledge");
const OBJECTIVE_ID = "database-transactions-and-concurrent-correctness:predict";
const GOAL_ID = "goal-backend";

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()!();
  }
});

type TrackedCallResult = {
  receipt?: Record<string, unknown>;
  state: TrackedSessionState;
  teachingGuidance?: { version: string; sha256: string; situations: string[]; rules: string[] };
  teachingDecision?: TeachingDecision;
};

function createManagedRuntime(): { runtime: LearningOsRuntime; dataDir: string } {
  const root = mkdtempSync(join(tmpdir(), "learning-os-decision-"));
  const dataDir = join(root, "data");
  createProfile({ id: "learner", displayName: "Learner" }, { dataDir });
  selectProfile("learner", { dataDir });
  const db = createDatabase(join(dataDir, "profiles", "learner", "tutor.db"));
  try {
    createTopic(db, { id: "backend-systems", name: "Backend Systems" });
    createConcept(db, {
      id: "database-transactions-and-concurrent-correctness",
      topicId: "backend-systems",
      title: "Database transactions and concurrent correctness",
    });
    createLearningObjective(db, {
      id: OBJECTIVE_ID,
      conceptId: "database-transactions-and-concurrent-correctness",
      capabilityId: "predict",
    });
    createGoal(db, {
      id: GOAL_ID,
      name: "Backend Systems",
      purpose: "interview",
      minutesPerDay: 30,
    });
    setGoalObjective(db, {
      goalId: GOAL_ID,
      objectiveId: OBJECTIVE_ID,
      importance: "core",
    });
  } finally {
    db.close();
  }
  const runtime = createLearningOsRuntime({ dataDir, knowledgeRoot });
  cleanups.push(() => {
    runtime.close();
    rmSync(root, { recursive: true, force: true });
  });
  return { runtime, dataDir };
}

function makeAwaitingResponse(
  overrides: Partial<Extract<TrackedSessionState, { phase: "awaiting_response" }>> = {},
): Extract<TrackedSessionState, { phase: "awaiting_response" }> {
  return {
    phase: "awaiting_response",
    profile: "learner",
    goalId: GOAL_ID,
    sessionId: 1,
    attemptId: 1,
    deliveryContext: "practice",
    designInterviewProbes: false,
    prompt: { context: null, question: "What happens under READ COMMITTED?" },
    originalPublicPrompt: "What happens under READ COMMITTED?",
    currentQuestion: { seq: 1, chunking: "default" },
    currentQuestionSeq: 1,
    presentation: {
      kind: "question",
      seq: 1,
      purpose: "response",
      promptText: "What happens under READ COMMITTED?",
      contextText: null,
      questionChunking: "default",
      scopeCriterionId: null,
      scopeNote: null,
    },
    totalCriteria: 1,
    stepProgress: { coveredCriteria: 0, totalCriteria: 1 },
    structuralStepProgress: { assignedCriteria: 0, totalCriteria: 1 },
    hasAssistance: false,
    exposureCount: 0,
    hintCount: 0,
    assistanceHistoryStatus: "none",
    assistanceHistory: null,
    availableScaffolds: [],
    pedagogy: {
      scaffold: "independent",
      stage: "independent",
      confidenceGuidance: "none",
      commitBeforeReveal: true,
      questionChunking: "default",
    },
    answeredSubquestions: [],
    bookmark: null,
    ...overrides,
  };
}

function makeFeedback(overrides: Partial<SessionFeedback> = {}): SessionFeedback {
  return {
    attemptId: 1,
    nextAction: "review_gap",
    reason: "Address the assessed gap.",
    objectives: [
      {
        objectiveId: OBJECTIVE_ID,
        evidenceEventId: "ev-1",
        result: "incorrect",
        criteria: [
          {
            id: "mechanism",
            objectiveId: OBJECTIVE_ID,
            required: true,
            description: "Explains why both transactions read seats = 1 before either writes.",
            status: "unmet",
          },
        ],
        rationale: "Assumes transactions serialize automatically.",
        claimObservations: [],
        observedErrors: [],
        retrievalValid: true,
        hintLevel: 0,
        novelty: "same",
      },
    ],
    ...overrides,
  };
}

describe("deriveTeachingDecision", () => {
  it("selects cold, in-progress, interview, and assistance-ordered moves during awaiting_response", () => {
    expect(deriveTeachingDecision(makeAwaitingResponse())).toMatchObject({
      learnerState: "unassessed",
      recommendedMove: "ask_independently",
      assistanceLevel: "none",
      nextIndependentCheck: null,
    });

    expect(deriveTeachingDecision(makeAwaitingResponse({ deliveryContext: "interview" }))).toMatchObject({
      recommendedMove: "continue_performance",
    });

    expect(deriveTeachingDecision(makeAwaitingResponse({
      pedagogy: { scaffold: "guided", stage: "worked_example", confidenceGuidance: "none", commitBeforeReveal: true, questionChunking: "default" },
    }))).toMatchObject({ recommendedMove: "offer_worked_example", assistanceLevel: "guided" });

    expect(deriveTeachingDecision(makeAwaitingResponse({
      pedagogy: { scaffold: "independent", stage: "transfer", confidenceGuidance: "none", commitBeforeReveal: true, questionChunking: "default" },
    }))).toMatchObject({ recommendedMove: "ask_without_cues", assistanceLevel: "none" });

    expect(deriveTeachingDecision(makeAwaitingResponse({
      currentQuestion: { seq: 1, chunking: "atomic" },
    }))).toMatchObject({ learnerState: "in_progress", recommendedMove: "continue_saved_question" });

    // Worked example -> fade_worked_example
    expect(deriveTeachingDecision(makeAwaitingResponse({
      hasAssistance: true,
      exposureCount: 1,
      assistanceHistoryStatus: "ok",
      assistanceHistory: {
        exposures: [{ exposureType: "worked_example_shown", sourceRef: "scaffold:pack", occurredAt: "2026-12-12T00:00:01.000Z" }],
        hints: [],
        scaffolds: [{ stage: "worked_example", sourceRef: "pack", teachingArtifactId: "art-1" }],
      },
    }))).toMatchObject({
      learnerState: "assisted_practice",
      recommendedMove: "fade_worked_example",
      nextIndependentCheck: "unseen_variant",
    });

    // Hints taken after a teach_first request take precedence over explain_directly
    expect(deriveTeachingDecision(makeAwaitingResponse({
      hasAssistance: true,
      exposureCount: 1,
      hintCount: 2,
      assistanceHistoryStatus: "ok",
      assistanceHistory: {
        exposures: [{ exposureType: "explanation_shown", sourceRef: "learner_teaching_request", occurredAt: "2026-12-12T00:00:01.000Z" }],
        hints: [
          { level: 1, recordedAt: "2026-12-12T00:00:02.000Z" },
          { level: 2, recordedAt: "2026-12-12T00:00:03.000Z" },
        ],
        scaffolds: [],
      },
    }))).toMatchObject({
      learnerState: "assisted_practice",
      recommendedMove: "change_representation",
      assistanceLevel: "minimal",
    });

    // Direct explanation requested AFTER hints honors explain_directly
    expect(deriveTeachingDecision(makeAwaitingResponse({
      hasAssistance: true,
      exposureCount: 1,
      hintCount: 2,
      assistanceHistoryStatus: "ok",
      assistanceHistory: {
        exposures: [{ exposureType: "explanation_shown", sourceRef: "learner_teaching_request", occurredAt: "2026-12-12T00:00:05.000Z" }],
        hints: [
          { level: 1, recordedAt: "2026-12-12T00:00:02.000Z" },
          { level: 2, recordedAt: "2026-12-12T00:00:03.000Z" },
        ],
        scaffolds: [],
      },
    }))).toMatchObject({
      learnerState: "assisted_practice",
      recommendedMove: "explain_directly",
      assistanceLevel: "direct",
    });
  });

  it("targets blocking claims, correctionStrategy, repeated gaps, hypercorrection, and bounded excerpts", () => {
    const longDescription = "x".repeat(200);
    const feedback = makeFeedback({
      objectives: [{
        ...makeFeedback().objectives[0]!,
        criteria: [
          { id: "atomicity", objectiveId: OBJECTIVE_ID, required: true, description: "Explains atomicity", status: "met" },
          { id: "mechanism", objectiveId: OBJECTIVE_ID, required: true, description: longDescription, status: "unmet" },
        ],
        claimObservations: [
          {
            claimId: "minor-claim",
            kind: "error_claim",
            criterionId: "mechanism",
            disposition: "observed",
            description: "Minor slip",
            isBlocking: false,
          },
          {
            claimId: "auto-serialize",
            kind: "misconception",
            criterionId: "mechanism",
            disposition: "observed",
            description: "Believes BEGIN TRANSACTION automatically serializes concurrent readers.",
            correctionStrategy: "Interleave two READ COMMITTED transactions reading seats = 1 before either writes.",
            isBlocking: true,
          },
        ],
      }],
    });

    const decision = deriveTeachingDecision({
      phase: "feedback_repair",
      profile: "learner",
      goalId: GOAL_ID,
      sessionId: 1,
      attemptId: 1,
      objectiveIds: [OBJECTIVE_ID],
      submittedResponse: "Transactions prevent races.",
      criteria: feedback.objectives[0]!.criteria,
      unmetCriteria: [feedback.objectives[0]!.criteria[1]!],
      feedback,
    });

    expect(decision).toMatchObject({
      learnerState: "partial_understanding",
      demonstrated: ["Explains atomicity"],
      observedClaim: "Believes BEGIN TRANSACTION automatically serializes concurrent readers.",
      correctionStrategy: "Interleave two READ COMMITTED transactions reading seats = 1 before either writes.",
      recommendedMove: "contrast_counterexample",
      assistanceLevel: "minimal",
      nextIndependentCheck: "unseen_variant",
    });
    expect(decision?.missingLink?.length).toBe(160);
    expect(decision?.missingLink?.endsWith("…")).toBe(true);

    // Repeated gap switches to change_representation with guided assistance
    const repeated = deriveTeachingDecision({
      phase: "feedback_repair",
      profile: "learner",
      goalId: GOAL_ID,
      sessionId: 1,
      attemptId: 2,
      objectiveIds: [OBJECTIVE_ID],
      submittedResponse: "Still serialized.",
      criteria: feedback.objectives[0]!.criteria,
      unmetCriteria: [feedback.objectives[0]!.criteria[1]!],
      feedback: {
        ...feedback,
        objectives: [{ ...feedback.objectives[0]!, repeatedGap: true }],
      },
    });
    expect(repeated).toMatchObject({
      recommendedMove: "change_representation",
      assistanceLevel: "guided",
    });

    // High-confidence miss without claim triggers contrast_counterexample
    const hyper = deriveTeachingDecision({
      phase: "feedback_repair",
      profile: "learner",
      goalId: GOAL_ID,
      sessionId: 1,
      attemptId: 3,
      objectiveIds: [OBJECTIVE_ID],
      submittedResponse: "Definitely serialized.",
      criteria: makeFeedback().objectives[0]!.criteria,
      unmetCriteria: makeFeedback().objectives[0]!.criteria,
      feedback: makeFeedback(),
    }, "hypercorrection_repair");
    expect(hyper).toMatchObject({
      learnerState: "incorrect",
      recommendedMove: "contrast_counterexample",
    });
  });

  it("handles recommendation discrimination, verification, assessment, ungradable, and reconstruction closure", () => {
    expect(deriveTeachingDecision({
      phase: "recommendation",
      profile: "learner",
      goalId: GOAL_ID,
      sessionId: null,
      attemptId: null,
      source: "recommendation",
      intent: {
        goalId: GOAL_ID,
        objectiveId: OBJECTIVE_ID,
        conceptId: "database-transactions-and-concurrent-correctness",
        capabilityId: "predict",
        taskForm: "runtime_trace",
        deliveryContext: "practice",
        novelty: "same",
        reasonKind: "new_objective",
        reason: "New objective",
        dueAt: null,
        weakness: null,
        requiresChangedSurface: false,
        avoidRecentChallenges: [],
        discriminationHint: { confusedWithConceptId: "locks", reason: "Often confused" },
      },
      intentBinding: "bind-1",
      activeClaims: [],
      availableScaffolds: [],
      pedagogy: { scaffold: "independent", stage: "independent", confidenceGuidance: "none", commitBeforeReveal: true, questionChunking: "default" },
    })).toMatchObject({ recommendedMove: "contrast_conditions" });

    expect(deriveTeachingDecision({
      phase: "completion",
      profile: "learner",
      goalId: GOAL_ID,
      sessionId: 1,
      attemptId: 1,
      feedbackClosed: true,
      assessmentStatus: "ungradable",
    })).toMatchObject({ learnerState: "ungradable", recommendedMove: "explain_limitation", nextIndependentCheck: null });

    expect(deriveTeachingDecision({
      phase: "completion",
      profile: "learner",
      goalId: GOAL_ID,
      sessionId: 1,
      attemptId: 1,
      feedbackClosed: true,
    }, "none", "opted_out")).toMatchObject({
      learnerState: "opted_out",
      recommendedMove: "stop",
      nextIndependentCheck: "unseen_variant",
    });
  });
});

describe("tracked runtime teachingDecision & assistance continuity", () => {
  it("follows the current step across restart and fades new scaffolds after earlier hints", async () => {
    const { runtime, dataDir } = createManagedRuntime();
    const { state } = await runtime.callTool("study_resume", { oneEpisode: true }) as TrackedCallResult;
    if (state.phase !== "awaiting_response") throw new Error(state.phase);
    const { attemptId, currentQuestionSeq } = state;
    const explain = { kind: "teach_first", attemptId, requestText: "Explain the read first.",
      explanation: "Each transaction can read the last committed version." };
    await expect(runtime.callTool("study_assist", explain)).resolves.toMatchObject({
      teachingDecision: { recommendedMove: "explain_directly" },
    });
    const advanced = await runtime.callTool("study_respond", {
      attemptId, action: "advance_step", expectedQuestionSeq: currentQuestionSeq,
      responseText: "Both see one seat.", nextPromptText: "What happens at the write?",
    }) as TrackedCallResult;
    expect(advanced.teachingDecision).toMatchObject({
      learnerState: "assisted_practice", recommendedMove: "continue_saved_question",
      nextIndependentCheck: "unseen_variant",
    });
    runtime.close();
    const restarted = createLearningOsRuntime({ dataDir, knowledgeRoot });
    cleanups.push(() => restarted.close());
    await expect(restarted.callTool("study_resume", { oneEpisode: true })).resolves.toMatchObject({
      teachingDecision: advanced.teachingDecision, state: { hasAssistance: true },
    });
    const assist = (args: Record<string, unknown>) => restarted.callTool("study_assist", { attemptId, ...args });
    const move = (recommendedMove: string) => ({ teachingDecision: { recommendedMove } });
    await expect(assist({ kind: "hint", level: 1 })).resolves.toMatchObject(move("finish_remaining_step"));
    await expect(assist({ kind: "hint", level: 2 })).resolves.toMatchObject(move("change_representation"));
    const scaffold = { kind: "scaffold", packId: state.availableScaffolds[0]!.packId };
    await expect(assist({ ...scaffold, stage: "worked_example" })).resolves.toMatchObject(move("fade_worked_example"));
    await expect(assist({ kind: "hint", level: 1 })).resolves.toMatchObject(move("finish_remaining_step"));
    const afterHint = await restarted.callTool("study_resume", { oneEpisode: true }) as TrackedCallResult;
    expect(afterHint.teachingGuidance?.situations).not.toContain("resume_worked_example");
    await expect(assist({ ...scaffold, stage: "completion" })).resolves.toMatchObject(move("finish_remaining_step"));
    await expect(assist({ kind: "hint", level: 1 })).resolves.toMatchObject({
      ...move("finish_remaining_step"), state: { hintCount: 4, exposureCount: 3 },
    });
    await expect(assist(explain)).resolves.toMatchObject(move("explain_directly"));
  });

  it.each([
    ["high", "incorrect", "contrast_counterexample", "hypercorrection_repair"],
    ["low", "correct", "reinforce_reasoning", "confirm_uncertain_success"],
  ] as const)("recovers %s confidence for pending feedback and retries without regrading", async (
    learnerConfidence, result, recommendedMove, confidenceGuidance,
  ) => {
    const { runtime, dataDir } = createManagedRuntime();
    const { state } = await runtime.callTool("study_resume", { oneEpisode: true }) as TrackedCallResult;
    if (state.phase !== "awaiting_response") throw new Error(state.phase);
    const { attemptId, currentQuestionSeq } = state;
    const committed = await runtime.callTool("study_respond", {
      attemptId, action: "commit", expectedQuestionSeq: currentQuestionSeq,
      responseText: result === "correct" ? "Both read one before either writes." : "These serialize automatically.",
    }) as TrackedCallResult;
    if (committed.state.phase !== "awaiting_assessment") throw new Error(committed.state.phase);
    const grade = { attemptId, result, closeIfComplete: false, rationale: "Checked the interleaving.",
      metCriterionIds: result === "correct" ? committed.state.criteria.map(c => c.id) : [] };
    const first = await runtime.callTool("study_assess", { ...grade, learnerConfidence }) as TrackedCallResult;
    expect(first.teachingDecision?.recommendedMove).toBe(recommendedMove);
    const snapshot = (dir: string) => {
      const db = createDatabase(join(dir, "profiles", "learner", "tutor.db"));
      try {
        return ["evidence_events", "review_events", "review_cards"].map(table => db.prepare("SELECT * FROM " + table).all());
      } finally { db.close(); }
    };
    const before = snapshot(dataDir);
    runtime.close();
    const backup = join(dataDir, "..", "backup");
    const restored = join(dataDir, "..", "restored");
    await backupLearnerStore(backup, { dataDir });
    restoreLearnerStore(backup, restored);
    const restarted = createLearningOsRuntime({ dataDir: restored, knowledgeRoot });
    cleanups.push(() => restarted.close());
    await expect(restarted.callTool("study_assess", grade)).resolves.toMatchObject({
      receipt: { replayed: true, confidenceGuidance }, teachingDecision: first.teachingDecision,
    });
    await restarted.callTool("study_assess", { ...grade, learnerConfidence: "medium" });
    await expect(restarted.callTool("study_resume", { oneEpisode: true })).resolves.toMatchObject({
      teachingDecision: first.teachingDecision,
    });
    expect(snapshot(restored)).toEqual(before);
  });

  it("preserves assisted guidance and teachingDecision across worked-example scaffold, restart, and assisted completion without granting independent mastery", async () => {
    const { runtime, dataDir } = createManagedRuntime();
    expect(runtime.getTools()).toHaveLength(15);

    const resumed = await runtime.callTool("study_resume", { oneEpisode: true }) as TrackedCallResult;
    expect(resumed.state.phase).toBe("awaiting_response");
    expect(resumed.teachingDecision).toMatchObject({
      learnerState: "unassessed",
      recommendedMove: "offer_worked_example",
    });

    const active = resumed.state as Extract<TrackedSessionState, { phase: "awaiting_response" }>;
    const packId = active.availableScaffolds[0]!.packId;
    const worked = await runtime.callTool("study_assist", {
      kind: "scaffold",
      attemptId: active.attemptId,
      packId,
      stage: "worked_example",
    }) as TrackedCallResult;
    expect(worked.state.phase).toBe("awaiting_response");
    expect((worked.state as Extract<TrackedSessionState, { phase: "awaiting_response" }>).pedagogy?.stage).toBe("completion");
    expect(worked.teachingGuidance?.situations).toContain("assisted_response");
    expect(worked.teachingGuidance?.situations).not.toContain("resume_worked_example");
    expect(worked.teachingGuidance?.situations).not.toContain("independent");
    expect(worked.teachingDecision).toMatchObject({
      learnerState: "assisted_practice",
      recommendedMove: "fade_worked_example",
      nextIndependentCheck: "unseen_variant",
    });

    // Restart runtime and confirm the assisted posture survives durability boundaries
    runtime.close();
    const restarted = createLearningOsRuntime({ dataDir, knowledgeRoot });
    cleanups.push(() => restarted.close());

    const afterRestart = await restarted.callTool("study_resume", { oneEpisode: true }) as TrackedCallResult;
    expect(afterRestart.state.phase).toBe("awaiting_response");
    const restartedActive = afterRestart.state as Extract<TrackedSessionState, { phase: "awaiting_response" }>;
    expect(restartedActive.hasAssistance).toBe(true);
    expect(restartedActive.exposureCount).toBe(1);
    expect(restartedActive.pedagogy?.stage).toBe("completion");
    expect(afterRestart.teachingGuidance?.situations).toContain("assisted_response");
    expect(afterRestart.teachingGuidance?.situations).toContain("resume_worked_example");
    expect(afterRestart.teachingGuidance?.rules.join(" ")).toMatch(/ask once whether the worked example arrived/i);
    expect(afterRestart.teachingGuidance?.situations).not.toContain("independent");
    expect(afterRestart.teachingDecision).toMatchObject({
      learnerState: "assisted_practice",
      recommendedMove: "fade_worked_example",
      nextIndependentCheck: "unseen_variant",
    });

    // Stepping to completion scaffold fades to finish_remaining_step
    const completion = await restarted.callTool("study_assist", {
      kind: "scaffold",
      attemptId: active.attemptId,
      packId,
      stage: "completion",
    }) as TrackedCallResult;
    expect(completion.teachingDecision).toMatchObject({
      learnerState: "assisted_practice",
      recommendedMove: "finish_remaining_step",
      nextIndependentCheck: "unseen_variant",
    });

    // Completing the assisted answer produces assisted_success without FSRS credit
    const committed = await restarted.callTool("study_respond", {
      action: "commit",
      attemptId: active.attemptId,
      expectedQuestionSeq: restartedActive.currentQuestionSeq!,
      responseText: "Both transactions read seats = 1 under READ COMMITTED and both update it to 0 without row locking.",
    }) as TrackedCallResult;
    expect(committed.state.phase).toBe("awaiting_assessment");
    expect(committed.teachingDecision).toMatchObject({
      learnerState: "committed",
      recommendedMove: "assess_reasoning",
    });

    const criteria = (committed.state as Extract<TrackedSessionState, { phase: "awaiting_assessment" }>).criteria;
    const assessed = await restarted.callTool("study_assess", {
      attemptId: active.attemptId,
      result: "correct",
      metCriterionIds: criteria.map((c) => c.id),
      rationale: "Explains the stale read and lost update under READ COMMITTED.",
    }) as TrackedCallResult;
    expect(assessed.state.phase).toBe("completion");
    expect(assessed.teachingGuidance?.situations).toEqual(["successful_feedback", "next_step"]);
    expect(assessed.teachingDecision).toMatchObject({
      learnerState: "assisted_success",
      recommendedMove: "confirm_and_advance",
      nextIndependentCheck: "unseen_variant",
    });

    const db = createDatabase(join(dataDir, "profiles", "learner", "tutor.db"));
    try {
      expect(db.prepare("SELECT COUNT(*) AS c FROM review_cards").get()).toEqual({ c: 0 });
    } finally {
      db.close();
    }
  });

  it("wires confidence reinforcement, ungradable limitation, and idempotent replay decisions", async () => {
    const { runtime } = createManagedRuntime();
    const first = await runtime.callTool("study_resume", { oneEpisode: true }) as TrackedCallResult;
    const active = first.state as Extract<TrackedSessionState, { phase: "awaiting_response" }>;

    const committed = await runtime.callTool("study_respond", {
      action: "commit",
      attemptId: active.attemptId,
      expectedQuestionSeq: active.currentQuestionSeq!,
      responseText: "I'm not sure, maybe both read seats = 1 and overwrite each other without FOR UPDATE.",
    }) as TrackedCallResult;
    const criteria = (committed.state as Extract<TrackedSessionState, { phase: "awaiting_assessment" }>).criteria;
    const assessArgs = {
      attemptId: active.attemptId,
      result: "correct" as const,
      metCriterionIds: criteria.map((c) => c.id),
      rationale: "Correctly predicts both reads and the lost update.",
      learnerConfidence: "low" as const,
    };

    const assessed = await runtime.callTool("study_assess", assessArgs) as TrackedCallResult;
    expect(assessed.state.phase).toBe("completion");
    expect(assessed.teachingGuidance?.situations).toEqual(["successful_feedback", "next_step"]);
    expect(assessed.teachingDecision).toMatchObject({
      learnerState: "correct",
      recommendedMove: "reinforce_reasoning",
      assistanceLevel: "minimal",
      nextIndependentCheck: "scheduled_review",
    });

    // Idempotent replay preserves the same feedback, guidance, and decision
    const replayed = await runtime.callTool("study_assess", assessArgs) as TrackedCallResult;
    expect(replayed.receipt?.replayed).toBe(true);
    expect(replayed.teachingGuidance?.situations).toEqual(["successful_feedback", "next_step"]);
    expect(replayed.teachingDecision).toEqual(assessed.teachingDecision);

    // Next challenge: ungradable assessment auto-closes with explain_limitation
    const next = await runtime.callTool("study_resume", { oneEpisode: true, autoOpenCalibrated: false }) as TrackedCallResult;
    const opened = next.state.phase === "recommendation"
      ? await runtime.callTool("study_open", {
          intentBinding: next.state.intentBinding,
          promptText: "Predict what happens when two transactions read and decrement stock concurrently.",
          criteria: [{ id: "mechanism", description: "Explains concurrent read-modify-write under READ COMMITTED." }],
        }) as TrackedCallResult
      : next;
    const secondActive = opened.state as Extract<TrackedSessionState, { phase: "awaiting_response" }>;
    await runtime.callTool("study_respond", {
      action: "commit",
      attemptId: secondActive.attemptId,
      expectedQuestionSeq: secondActive.currentQuestionSeq!,
      responseText: "[garbled audio]",
    });
    const ungradableArgs = {
      attemptId: secondActive.attemptId,
      result: "ungradable" as const,
      metCriterionIds: [],
      rationale: "Transcript was unintelligible.",
    };
    const ungradable = await runtime.callTool("study_assess", ungradableArgs) as TrackedCallResult;
    expect(ungradable.state.phase).toBe("completion");
    expect(ungradable.teachingGuidance?.situations).toEqual(["next_step"]);
    expect(ungradable.teachingDecision).toMatchObject({
      learnerState: "ungradable",
      recommendedMove: "explain_limitation",
      nextIndependentCheck: null,
    });
    const ungradableReplay = await runtime.callTool("study_assess", ungradableArgs) as TrackedCallResult;
    expect(ungradableReplay.receipt?.replayed).toBe(true);
    expect(ungradableReplay.teachingDecision).toEqual(ungradable.teachingDecision);
  });

  it("resumes the exact mock debrief question without changing the score or adding exposure", async () => {
    const { runtime, dataDir } = createManagedRuntime();
    const start = await runtime.callTool("study_resume", {
      deliveryContext: "mock", oneEpisode: true, autoOpenCalibrated: false,
    }) as TrackedCallResult;
    if (start.state.phase !== "recommendation") throw new Error(start.state.phase);
    const opened = await runtime.callTool("study_open", {
      intentBinding: start.state.intentBinding,
      promptText: "Can two READ COMMITTED transactions both read the last seat before either writes?",
      criteria: [{ id: "reads", description: "Explains why concurrent reads can see the same committed value." }],
    }) as TrackedCallResult;
    if (opened.state.phase !== "awaiting_response") throw new Error(opened.state.phase);
    expect(opened.state.deliveryContext).toBe("mock");
    const { attemptId, currentQuestionSeq } = opened.state;
    await runtime.callTool("study_respond", {
      action: "commit", attemptId, expectedQuestionSeq: currentQuestionSeq!,
      responseText: "No, the first SELECT blocks the second.",
    });
    const assessed = await runtime.callTool("study_assess", {
      attemptId, result: "incorrect", metCriterionIds: [], rationale: "Assumes ordinary reads block each other.",
    }) as TrackedCallResult;
    const feedback = { attemptId, objectives: [{ result: "incorrect" }] };
    expect(assessed.state).toMatchObject({ phase: "feedback_repair", feedback });
    const instructions = assessed.teachingDecision?.stopWhen;
    expect(instructions).toMatch(/study_repair.*explanation.*reconstructionQuestion.*before display/i);
    expect(instructions).toMatch(/receipt.*reconstructionPrompt[.]question.*verbatim/i);

    const explanation = "Both ordinary reads can see the same committed row before either transaction writes.";
    const reconstructionQuestion = "At T2’s SELECT, which seat count is committed — and why?";
    const saved = await runtime.callTool("study_repair", {
      action: "repair", attemptId, explanation, reconstructionQuestion,
    }) as TrackedCallResult;
    expect(saved.receipt).toMatchObject({ repairSaved: true, reconstructionQuestion });
    const pending = {
      phase: "reconstruction", feedback, repairExplanation: explanation,
      reconstructionPrompt: { question: reconstructionQuestion },
    };
    expect(saved.state).toMatchObject(pending);
    const exposures = () => {
      const db = createDatabase(join(dataDir, "profiles", "learner", "tutor.db"));
      try {
        return db.prepare("SELECT seq FROM exposure_events ORDER BY seq").all();
      } finally { db.close(); }
    };
    const before = exposures();
    expect(before.length).toBeGreaterThan(0);
    runtime.close();
    const restarted = createLearningOsRuntime({ dataDir, knowledgeRoot });
    cleanups.push(() => restarted.close());
    const resumed = await restarted.callTool("study_resume", { oneEpisode: true }) as TrackedCallResult;
    expect(resumed.state).toMatchObject(pending);
    expect(resumed.teachingDecision?.stopWhen).toMatch(/reconstructionPrompt[.]question.*verbatim/i);
    expect(exposures()).toEqual(before);
  });

  it("tracks misconception correctionStrategy, repeatedGap escalation, and reconstruction opt-out across restart", async () => {
    const { runtime, dataDir } = createManagedRuntime();

    // First miss with observed claim & correctionStrategy
    const first = await runtime.callTool("study_resume", { oneEpisode: true, autoOpenCalibrated: false }) as TrackedCallResult;
    expect(first.state.phase).toBe("recommendation");
    expect(first.teachingDecision?.recommendedMove).toBe("author_challenge");
    const rec1 = first.state as Extract<TrackedSessionState, { phase: "recommendation" }>;
    const open1 = await runtime.callTool("study_open", {
      intentBinding: rec1.intentBinding,
      promptText: "Two READ COMMITTED transactions check seats = 1 and decrement. What happens?",
      criteria: [{ id: "mechanism", description: "Explains why both transactions read seats = 1 concurrently." }],
    }) as TrackedCallResult;
    const act1 = open1.state as Extract<TrackedSessionState, { phase: "awaiting_response" }>;
    await runtime.callTool("study_respond", {
      action: "commit",
      attemptId: act1.attemptId,
      expectedQuestionSeq: act1.currentQuestionSeq!,
      responseText: "Transactions automatically serialize reads and writes.",
    });
    const assess1 = await runtime.callTool("study_assess", {
      attemptId: act1.attemptId,
      result: "incorrect",
      metCriterionIds: [],
      rationale: "Assumed READ COMMITTED serializes concurrent readers.",
      claimObservations: [{
        claimId: "read-committed-serializes",
        criterionId: "mechanism",
        disposition: "observed",
        description: "Assumes READ COMMITTED blocks concurrent reads before writes.",
        correctionStrategy: "Trace two interleaved transactions reading committed seats = 1 before either updates.",
      }],
    }) as TrackedCallResult;
    expect(assess1.state.phase).toBe("feedback_repair");
    expect(assess1.teachingDecision).toMatchObject({
      learnerState: "incorrect",
      recommendedMove: "contrast_counterexample",
      observedClaim: "Assumes READ COMMITTED blocks concurrent reads before writes.",
      correctionStrategy: "Trace two interleaved transactions reading committed seats = 1 before either updates.",
      assistanceLevel: "minimal",
      nextIndependentCheck: "unseen_variant",
    });

    const repair1 = await runtime.callTool("study_repair", {
      action: "repair",
      attemptId: act1.attemptId,
      explanation: "READ COMMITTED lets both SELECTs see seats = 1 before either UPDATE acquires a row lock.",
      reconstructionQuestion: "Why can both transactions read seats = 1 before either writes?",
    }) as TrackedCallResult;
    expect(repair1.state.phase).toBe("reconstruction");
    expect(repair1.teachingDecision).toMatchObject({
      learnerState: "reconstruction_pending",
      recommendedMove: "verify_reconstruction",
      observedClaim: "Assumes READ COMMITTED blocks concurrent reads before writes.",
      correctionStrategy: "Trace two interleaved transactions reading committed seats = 1 before either updates.",
    });

    // Restart and confirm reconstruction feedback + repairExplanation + decision survive
    runtime.close();
    const restarted = createLearningOsRuntime({ dataDir, knowledgeRoot });
    cleanups.push(() => restarted.close());
    const resumedRecon = await restarted.callTool("study_resume", { oneEpisode: true }) as TrackedCallResult;
    expect(resumedRecon.state.phase).toBe("reconstruction");
    expect((resumedRecon.state as Extract<TrackedSessionState, { phase: "reconstruction" }>).repairExplanation)
      .toContain("READ COMMITTED lets both SELECTs see seats = 1");
    expect(resumedRecon.teachingDecision).toEqual(repair1.teachingDecision);

    // Explicit opt-out closes with opted_out decision
    const optedOut = await restarted.callTool("study_repair", {
      action: "reconstruct",
      attemptId: act1.attemptId,
      outcome: "opted_out",
    }) as TrackedCallResult;
    expect(optedOut.state.phase).toBe("completion");
    expect(optedOut.teachingDecision).toMatchObject({
      learnerState: "opted_out",
      recommendedMove: "stop",
      nextIndependentCheck: "unseen_variant",
    });

    // Second consecutive miss on the same objective escalates to change_representation (repeatedGap)
    const second = await restarted.callTool("study_resume", { oneEpisode: true, autoOpenCalibrated: false }) as TrackedCallResult;
    const rec2 = second.state as Extract<TrackedSessionState, { phase: "recommendation" }>;
    const open2 = await restarted.callTool("study_open", {
      intentBinding: rec2.intentBinding,
      promptText: "Two READ COMMITTED checkouts verify stock = 1 and decrement stock. What happens?",
      criteria: [{ id: "mechanism", description: "Explains stale read before row lock acquisition." }],
    }) as TrackedCallResult;
    const act2 = open2.state as Extract<TrackedSessionState, { phase: "awaiting_response" }>;
    await restarted.callTool("study_respond", {
      action: "commit",
      attemptId: act2.attemptId,
      expectedQuestionSeq: act2.currentQuestionSeq!,
      responseText: "The database queues the second checkout automatically.",
    });
    const assess2 = await restarted.callTool("study_assess", {
      attemptId: act2.attemptId,
      result: "incorrect",
      metCriterionIds: [],
      rationale: "Still assumes automatic serialization under READ COMMITTED.",
    }) as TrackedCallResult;
    expect(assess2.state.phase).toBe("feedback_repair");
    expect(assess2.teachingDecision).toMatchObject({
      learnerState: "incorrect",
      recommendedMove: "change_representation",
      assistanceLevel: "guided",
      nextIndependentCheck: "unseen_variant",
    });
  });
});
