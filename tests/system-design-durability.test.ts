import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createDatabase, createProblem, createSession } from "../src/db/database.js";
import { getAttempt, getChallenge, openAttempt, registerChallenge } from "../src/kernel/foundation.js";
import { advanceAttemptSubquestion, answerAttemptSubquestion, getAttemptSubquestions, getSessionQuestionPresentation, openAttemptSubquestion } from "../src/kernel/questions.js";
import { assessDesignDrill, resumeDesignDrill, startDesignDrill, submitDesignResponse } from "../src/interview/system-design.js";
import { createProfile, openProfileDatabase, selectProfile } from "../src/profile/index.js";
import { createLearningOsRuntime } from "../src/runtime.js";
import { getStudyContinuation } from "../src/study/continuation.js";
import { CONCEPT_ID, GOAL_ID, createKernelFixture } from "./helpers/kernel-fixture.js";

function addProblem(db: ReturnType<typeof createDatabase>) {
  createProblem(db, {
    id: "design-problem", type: "system-design", title: "Design a Queue", description: "Deliver queued work reliably.",
    conceptId: CONCEPT_ID, difficulty: 3,
    rubric: JSON.stringify({ requirements: ["Delivery requirements"], highLevel: ["Queue and workers"], deepDive: ["component: queue storage"], tradeOffs: ["Delivery trade-offs"] }),
  });
}
const evidenceCount = (db: ReturnType<typeof createDatabase>) => db.prepare("SELECT COUNT(*) AS count FROM evidence_events").get();
const stateSnapshot = (db: ReturnType<typeof createDatabase>) => Object.fromEntries(
  ["attempts", "sessions", "attempt_subquestions", "hint_observations", "exposure_events", "evidence_events", "review_cards"]
    .map(table => [table, db.prepare("SELECT * FROM " + table + " ORDER BY rowid").all()]),
);

describe("adaptive durable design interview", () => {
  it("requires commitment before assessment, but permits finishing after a single full response", async () => {
    const { db } = createKernelFixture();
    try {
      addProblem(db);
      const state = startDesignDrill(db, { problemId: "design-problem", timeBudgetMinutes: 20 });
      expect(state.pendingQuestion?.question).toContain("in the order you choose");
      expect(state.pendingQuestion?.question).not.toContain("queue storage");
      expect(state.timeBudgetMinutes).toBe(20);
      await expect(assessDesignDrill(null, db, { ...state, submitted: true })).rejects.toThrow("unsubmitted");
      const complete = submitDesignResponse(db, state, "At-least-once queue, durable log, idempotent workers; trade reliability against latency.");
      expect(complete.submitted).toBe(true);
      expect(complete.turns).toHaveLength(1);
      expect((await assessDesignDrill(null, db, complete)).assessmentStatus).toBe("pending");
      expect(evidenceCount(db)).toEqual({ count: 0 });
    } finally { db.close(); }
  });

  it("persists arbitrary neutral probe order across reconnection and assesses actual candidate answers", async () => {
    const root = mkdtempSync(join(tmpdir(), "learning-os-design-"));
    const path = join(root, "tutor.db");
    let db: ReturnType<typeof createDatabase> | undefined;
    try {
      db = createKernelFixture(path).db;
      addProblem(db);
      let state = startDesignDrill(db, { problemId: "design-problem" });
      const initial = state;
      const answers = ["I would keep an append-only log and workers.", "A worker may retry after a crash.", "Use an idempotency key and acknowledge only after the effect is committed."];
      const probes = ["What happens if a worker crashes after applying the effect?", "How does your proposal prevent the same effect from happening twice?"];
      for (let index = 0; index < probes.length; index++) {
        const prior = state;
        state = submitDesignResponse(db, state, answers[index]!, probes[index]!);
        expect(state.pendingQuestion?.question).toBe(probes[index]);
        expect(() => submitDesignResponse(db!, prior, "stale duplicate")).toThrow(/stale/);
        db.prepare("UPDATE problems SET title = 'Changed', description = 'Changed', rubric = '{}' WHERE id = 'design-problem'").run();
        db.close();
        db = createDatabase(path);
        state = resumeDesignDrill(db, initial.attemptId);
        expect(state.problem.title).toBe("Design a Queue");
        expect(state.problem.rubric.deepDive).toEqual(["component: queue storage"]);
        expect(state.pendingQuestion?.question).toBe(probes[index]);
        expect(getSessionQuestionPresentation(db, initial.sessionId)).toMatchObject({ kind: "question", promptText: probes[index] });
        expect(state.turns.filter(q => q.response !== null)).toHaveLength(index + 1);
        expect(evidenceCount(db)).toEqual({ count: 0 });
      }
      state = submitDesignResponse(db, state, answers[2]!);
      expect(state.submitted).toBe(true);
      expect(state.turns.map(q => q.response)).toEqual(answers);
      expect(getAttempt(db, state.attemptId)?.response_text).toBe(answers[2]);
      expect(evidenceCount(db)).toEqual({ count: 0 });
      const challenge = getChallenge(db, state.challengeId, state.challengeVersion)!;
      let graderPrompt = "";
      const result = await assessDesignDrill({
        isConfigured: () => true,
        complete: async (prompt) => {
          graderPrompt = prompt;
          return JSON.stringify({ criteria: challenge.rubric.criteria.map(c => ({ criterionId: c.id, met: true, rationale: "Demonstrated in candidate response." })), feedback: "Review completed." });
        },
      }, db, state);
      expect(result.assessmentStatus).toBe("recorded");
      for (const text of [...answers, ...probes]) expect(graderPrompt).toContain(text);
      expect(graderPrompt).toContain("Never credit a fact merely supplied by the interviewer");
      expect(graderPrompt).not.toContain("Phase 1");
      expect(evidenceCount(db)).toEqual({ count: 1 });
    } finally { db?.close(); rmSync(root, { recursive: true, force: true }); }
  });

  it("requires explicit design_probe and rolls back stale, repeated, scoped or context-changing operations", () => {
    const { db } = createKernelFixture();
    try {
      addProblem(db);
      const state = startDesignDrill(db, { problemId: "design-problem" });
      const first = state.pendingQuestion!;
      const base = { expectedQuestionSeq: first.seq, responseText: "A durable log.", nextQuestion: { promptText: "What happens if a worker crashes?" } };
      const before = stateSnapshot(db);
      expect(() => advanceAttemptSubquestion(db, state.attemptId, base)).toThrow(/unavailable/);
      expect(() => answerAttemptSubquestion(db, state.attemptId, { seq: first.seq, responseText: base.responseText, followUpQuestion: base.nextQuestion })).toThrow(/decomposition/);
      for (const nextQuestion of [
        { promptText: first.question },
        { promptText: "What next?", contextText: "A changed problem containing the answer." },
        { promptText: "Here is a suggested solution." },
        { promptText: "What about storage?", questionChunking: "atomic" as const, scopeCriterionId: "deepDive-1", scopeNote: "Private criterion" },
      ]) {
        expect(() => advanceAttemptSubquestion(db, state.attemptId, { ...base, interactionKind: "design_probe", nextQuestion })).toThrow();
        expect(stateSnapshot(db)).toEqual(before);
      }
      const moved = advanceAttemptSubquestion(db, state.attemptId, { ...base, interactionKind: "design_probe" });
      const after = stateSnapshot(db);
      expect(moved.operationReceipt.alreadyAdvanced).toBe(false);
      expect(advanceAttemptSubquestion(db, state.attemptId, { ...base, interactionKind: "design_probe" }).operationReceipt.alreadyAdvanced).toBe(true);
      expect(() => advanceAttemptSubquestion(db, state.attemptId, { ...base, interactionKind: "design_probe", responseText: "Conflicting retry" })).toThrow(/already answered/);
      expect(stateSnapshot(db)).toEqual(after);
      const second = resumeDesignDrill(db, state.attemptId).pendingQuestion!;
      answerAttemptSubquestion(db, state.attemptId, { seq: second.seq, responseText: "Retry." });
      const answered = stateSnapshot(db);
      expect(() => openAttemptSubquestion(db, state.attemptId, { promptText: "Use deduplication; why?" })).toThrow(/decomposition/);
      expect(stateSnapshot(db)).toEqual(answered);
    } finally { db.close(); }
  });

  it("exposes explicit probes through the canonical runtime, not through a new tool", async () => {
    const root = mkdtempSync(join(tmpdir(), "learning-os-design-tool-"));
    const dataDir = join(root, "data");
    createProfile({ id: "design", displayName: "Design" }, { dataDir });
    selectProfile("design", { dataDir });
    const path = join(dataDir, "profiles", "design", "tutor.db");
    const { db } = createKernelFixture(path);
    addProblem(db);
    const state = startDesignDrill(db, { problemId: "design-problem" });
    db.close();
    const runtime = createLearningOsRuntime({ dataDir });
    try {
      const resume = await runtime.callTool("study_resume", { profile: "design", goalId: GOAL_ID }) as { state: { phase: string; designInterviewProbes?: boolean }; teachingGuidance?: { situations: string[] } };
      expect(resume.state.phase).toBe("awaiting_response");
      expect(resume.state.designInterviewProbes).toBe(true);
      expect(resume.teachingGuidance?.situations).toContain("design_interview");
      const reply = await runtime.callTool("study_respond", {
        profile: "design",
        action: "advance_step",
        attemptId: state.attemptId,
        expectedQuestionSeq: state.pendingQuestion!.seq,
        responseText: "Log with workers.",
        interactionKind: "design_probe",
        nextPromptText: "What happens when workers cannot keep up?",
      });
      expect(reply).toMatchObject({
        receipt: { alreadyAdvanced: false },
        state: { phase: "awaiting_response", prompt: { question: "What happens when workers cannot keep up?" } },
      });
      const checkDb = openProfileDatabase("design", { dataDir });
      try {
        expect(evidenceCount(checkDb)).toEqual({ count: 0 });
      } finally { checkDb.close(); }
    } finally { runtime.close(); rmSync(root, { recursive: true, force: true }); }
  });

  it("strict design mocks still forbid design_probe and ordinary stepwise decomposition", () => {
    const { db } = createKernelFixture();
    try {
      addProblem(db);
      const interview = startDesignDrill(db, { problemId: "design-problem" });
      const original = getChallenge(db, interview.challengeId, interview.challengeVersion)!;
      const challenge = registerChallenge(db, { ...original, id: "design-mock", version: 1, deliveryContext: "mock" });
      const session = createSession(db, { goalId: GOAL_ID, mode: "mock" });
      const attempt = openAttempt(db, challenge.id, challenge.version, session.id).attempt;
      const q = openAttemptSubquestion(db, attempt.id, { promptText: original.publicPrompt });
      const before = stateSnapshot(db);
      const input = { expectedQuestionSeq: q.seq, responseText: "A queue.", nextQuestion: { promptText: "What is the failure mode?" } };
      expect(() => advanceAttemptSubquestion(db, attempt.id, { ...input, interactionKind: "design_probe" })).toThrow(/unavailable/);
      expect(() => advanceAttemptSubquestion(db, attempt.id, input)).toThrow(/unavailable/);
      expect(stateSnapshot(db)).toEqual(before);
    } finally { db.close(); }
  });
});
