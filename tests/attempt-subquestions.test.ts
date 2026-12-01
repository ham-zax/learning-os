import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDatabase, createSession } from "../src/db/database.js";
import { callLearningOsTool } from "../src/mcp/tools.js";
import { createTeacherKernel } from "../src/teacher.js";
import { createKernelFixture, GOAL_ID, OBJECTIVE_ID } from "./helpers/kernel-fixture.js";

describe("durable attempt subquestions", () => {
  let root: string;
  let dbPath: string;
  let db: ReturnType<typeof createDatabase>;
  let kernel: ReturnType<typeof createTeacherKernel>;
  let sessionId: number;
  let attemptId: number;
  const contextText = "Task context.";

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "learning-os-subquestions-"));
    dbPath = join(root, "tutor.db");
    const fixture = createKernelFixture(dbPath);
    db = fixture.db;
    ({ sessionId, attemptId } = fixture.openPracticeAttempt());
    kernel = createTeacherKernel(db);
  });

  afterEach(() => {
    if (db.open) db.close();
    rmSync(root, { recursive: true, force: true });
  });

  it("resumes answered and pending questions with exact text and assistance after reopening", () => {
    const promptText = "  What triggers the transition?\n";
    const responseText = "  An input.\n";
    const first = kernel.openAttemptSubquestion(attemptId, {
      contextText, promptText, questionChunking: "default",
    });
    kernel.answerAttemptSubquestion(attemptId, { seq: first.seq, responseText });
    const second = kernel.openAttemptSubquestion(attemptId, {
      contextText, promptText: "What changes?", questionChunking: "default",
    });
    kernel.recordExposure(sessionId, {
      attemptId,
      objectiveIds: [OBJECTIVE_ID],
      exposureType: "explanation_shown",
      teachingMaterial: { content: "Consider the state before and after the input." },
    });
    db.close();
    db = createDatabase(dbPath);
    kernel = createTeacherKernel(db);

    const continuation = kernel.getStudyContinuation({
      goalId: GOAL_ID,
      now: "2026-09-14T00:00:00.000Z",
      oneEpisode: true,
    });
    expect(continuation.kind).toBe("resume");
    if (continuation.kind !== "resume") throw new Error("Expected resumed work");
    const resumed = kernel.resumeSession(continuation.commitment.sessionId).activeAttemptState!;
    expect(resumed.subquestions).toMatchObject([
      { seq: first.seq, prompt_text: promptText, response_text: responseText },
      { seq: second.seq, response_text: null, answered_at: null },
    ]);
    expect(resumed.exposureEvents).toHaveLength(1);
    expect(db.prepare("SELECT * FROM evidence_events").all()).toEqual([]);
    expect(db.prepare("SELECT * FROM review_cards").all()).toEqual([]);

    kernel.answerAttemptSubquestion(attemptId, { seq: second.seq, responseText: "The state." });
    kernel.submitAttempt(attemptId, { responseText: "An input changes the state." });
    expect(kernel.resumeSession(sessionId).pendingAction).toBe("assess_response");
    expect(() => kernel.openAttemptSubquestion(attemptId, {
      contextText, promptText: "Another?", questionChunking: "default",
    }))
      .toThrow("after attempt submission");
  });

  it("Task 42 regression: advances partial split answers, prevents premature grading, and replays without replacing the current question", () => {
    kernel.registerChallenge({
      id: "closure-regression", version: 1, publicPrompt: "Explain closure binding and predict the returned count.",
      taskForm: "explanation", deliveryContext: "practice",
      targets: [{ objectiveId: OBJECTIVE_ID, novelty: "same", criterionIds: ["binding", "prediction"] }],
      rubric: { id: "closure-regression-rubric", version: 1, criteria: [
        { id: "binding", objectiveId: OBJECTIVE_ID, required: true, description: "Explains live lexical binding" },
        { id: "prediction", objectiveId: OBJECTIVE_ID, required: true, description: "Predicts the count" },
      ] },
      verification: { required: false, basis: "frozen_rubric" },
    });
    const session = createSession(db, { goalId: GOAL_ID, mode: "practice" });
    const id = kernel.openAttempt("closure-regression", 1, session.id).attempt.id;
    const first = kernel.openAttemptSubquestion(id, {
      questionChunking: "atomic", scopeCriterionId: "binding", scopeNote: "Explain live binding", promptText: "Why does the closure retain count?",
    });
    const partial = "It retains a live lexical binding.";
    const assessment = {
      evaluatorType: "agent", assessmentBasis: "frozen_rubric",
      objectiveResults: [{ objectiveId: OBJECTIVE_ID, result: "partially_correct", criteriaMet: ["binding"], criteriaUnmet: ["prediction"], rationale: "Missing prediction." }],
    };
    expect(() => callLearningOsTool("study_submit", { dbPath, action: "assess", attemptId: id, questionSeq: first.seq, responseText: partial, assessment }))
      .toThrow(/unattempted frozen criteria/);
    expect(db.prepare("SELECT response_text, submitted_at FROM attempts WHERE id = ?").get(id)).toEqual({ response_text: null, submitted_at: null });
    expect(db.prepare("SELECT response_text FROM attempt_subquestions WHERE seq = ?").get(first.seq)).toEqual({ response_text: null });
    const advanceArgs = { dbPath, action: "advance_step", attemptId: id, expectedQuestionSeq: first.seq, responseText: partial,
      nextQuestion: { questionChunking: "atomic", scopeCriterionId: "prediction", scopeNote: "Predict the value", promptText: "What count is returned?" } };
    const advanced = callLearningOsTool("study_submit", advanceArgs) as { presentation: { seq: number } };
    const secondSeq = advanced.presentation.seq;
    expect(advanced).toMatchObject({ operationReceipt: { answeredSeq: first.seq, openedSeq: secondSeq, alreadyAdvanced: false } });
    expect(() => callLearningOsTool("study_submit", { ...advanceArgs, responseText: "different" })).toThrow(/different transition/);
    const replay = callLearningOsTool("study_submit", advanceArgs);
    expect(replay).toMatchObject({ operationReceipt: { answeredSeq: first.seq, openedSeq: secondSeq, alreadyAdvanced: true }, presentation: { seq: secondSeq } });
    expect(db.prepare("SELECT COUNT(*) AS n FROM evidence_events WHERE attempt_id = ?").get(id)).toEqual({ n: 0 });
    const commitArgs = { dbPath, action: "commit", attemptId: id, questionSeq: secondSeq, responseText: "1" };
    expect(() => callLearningOsTool("study_submit", { ...commitArgs, questionSeq: first.seq })).toThrow(/exact pending/);
    expect(() => callLearningOsTool("study_submit", { ...commitArgs, questionSeq: undefined })).toThrow(/exact pending/);
    expect(callLearningOsTool("study_submit", commitArgs)).toMatchObject({ alreadySubmitted: false });
    expect(callLearningOsTool("study_submit", commitArgs)).toMatchObject({ alreadySubmitted: true });
    expect(() => callLearningOsTool("study_submit", { ...commitArgs, responseText: "2" })).toThrow(/different response/);
    expect(() => callLearningOsTool("study_submit", { ...commitArgs, questionSeq: undefined })).toThrow(/exact final/);
    expect(db.prepare("SELECT response_text FROM attempt_subquestions WHERE seq = ?").get(first.seq)).toEqual({ response_text: partial });
    expect(db.prepare("SELECT response_text FROM attempt_subquestions WHERE seq = ?").get(secondSeq)).toEqual({ response_text: "1" });
    expect(db.prepare("SELECT COUNT(*) AS n FROM evidence_events WHERE attempt_id = ?").get(id)).toEqual({ n: 0 });
    kernel.recordAssessment(id, { evaluatorType: "agent", assessmentBasis: "frozen_rubric",
      objectiveResults: [{ objectiveId: OBJECTIVE_ID, result: "correct", criteriaMet: ["binding", "prediction"], criteriaUnmet: [], rationale: "Both steps demonstrate the mechanism and prediction." }],
    });
    const receipt = kernel.getObjectiveEvidenceReceipt(OBJECTIVE_ID).evidenceHistory.find(e => e.attemptId === id)!;
    expect(receipt.challenge.publicPrompt).toBe("Explain closure binding and predict the returned count.");
    expect(receipt.attempt?.presentedSubquestions).toMatchObject([
      { seq: first.seq, promptText: "Why does the closure retain count?", responseText: partial, scopeCriterionId: "binding" },
      { seq: secondSeq, promptText: "What count is returned?", responseText: "1", scopeCriterionId: "prediction" },
    ]);
    expect(receipt.attempt?.answeredSubquestions).toHaveLength(2);
    expect(receipt.attempt?.hintObservations).toEqual([]);
    expect(receipt.attempt?.exposureHistory).toEqual([]);
  });

  it.each(["mock", "interview"] as const)("blocks pre-debrief coaching at shared write boundaries (%s)", (mode) => {
    // Keep the existing practice challenge fixture but open a compatible performance challenge.
    kernel.registerChallenge({
      id: "performance", version: 1, publicPrompt: "Explain the mechanism.",
      taskForm: "explanation", deliveryContext: mode,
      targets: [{ objectiveId: OBJECTIVE_ID, novelty: "same", criterionIds: ["mechanism"] }],
      rubric: { id: "performance-rubric", version: 1, criteria: [{ id: "mechanism", objectiveId: OBJECTIVE_ID, required: true, description: "Explains the mechanism" }] },
      verification: { required: false, basis: "frozen_rubric" },
    });
    const session = createSession(db, { goalId: GOAL_ID, mode });
    const id = kernel.openAttempt("performance", 1, session.id).attempt.id;
    const snapshot = () => ({
      session: kernel.resumeSession(session.id),
      attempts: db.prepare("SELECT * FROM attempts ORDER BY id").all(),
      questions: db.prepare("SELECT * FROM attempt_subquestions ORDER BY seq").all(),
      hints: db.prepare("SELECT * FROM hint_observations ORDER BY seq").all(),
      exposures: db.prepare("SELECT * FROM exposure_events ORDER BY seq").all(),
      evidence: db.prepare("SELECT * FROM evidence_events ORDER BY seq").all(),
      reviews: db.prepare("SELECT * FROM review_cards").all(),
    });
    const initial = snapshot();
    expect(() => kernel.openAttemptSubquestion(id, { promptText: "One small part?", questionChunking: "atomic", scopeCriterionId: "mechanism", scopeNote: "One step" })).toThrow(/decomposition/);
    expect(snapshot()).toEqual(initial);
    const q = kernel.openAttemptSubquestion(id, { promptText: "Explain the mechanism.", questionChunking: "default" });
    const before = snapshot();
    const presentation = kernel.getSessionQuestionPresentation(session.id);
    expect(presentation).toMatchObject({ kind: "question", purpose: "response", seq: q.seq, promptText: q.prompt_text });
    expect(kernel.getSessionQuestionPresentation(session.id)).toEqual(presentation);
    expect(snapshot()).toEqual(before); // Neutral restatement is a read, not a new question.
    expect(() => kernel.recordHintUse(id, { level: 1, scope: { allTargets: true } })).toThrow(/debrief/);
    expect(() => kernel.recordTeachingRequest(session.id, { attemptId: id, learnerRequestText: "Help", teachingMaterial: { content: "Example", format: "markdown" } })).toThrow(/debrief/);
    expect(() => kernel.recordExposure(null, { attemptId: id, objectiveIds: [OBJECTIVE_ID], exposureType: "worked_example_shown", teachingMaterial: { content: "Example", format: "markdown" } })).toThrow(/debrief/);
    expect(() => kernel.replaceAttemptSubquestion(id, { seq: q.seq, promptText: "Smaller question?", questionChunking: "atomic", scopeCriterionId: "mechanism", scopeNote: "One step" })).toThrow(/decomposition/);
    expect(() => kernel.answerAttemptSubquestion(id, { seq: q.seq, responseText: "Partial", followUpQuestion: { promptText: "What next?", questionChunking: "default" } })).toThrow(/decomposition/);
    expect(() => kernel.advanceAttemptSubquestion(id, { expectedQuestionSeq: q.seq, responseText: "Partial", nextQuestion: { promptText: "What next?" }, interactionKind: "design_probe" })).toThrow(/unavailable/);
    expect(snapshot()).toEqual(before);
    expect(() => kernel.openAttemptSubquestion(id, { promptText: "Another question?" })).toThrow(/pending subquestion/);
    expect(snapshot()).toEqual(before);
    // The formerly successful separate-call bypass: a legitimate saved answer
    // does not authorize another response question (default or atomic).
    const responseText = "My complete answer.";
    kernel.answerAttemptSubquestion(id, { seq: q.seq, responseText });
    const answered = snapshot();
    for (const input of [
      { promptText: "What next?" },
      { promptText: "One part?", questionChunking: "atomic" as const, scopeCriterionId: "mechanism", scopeNote: "One step" },
    ]) {
      expect(() => kernel.openAttemptSubquestion(id, input)).toThrow(/decomposition/);
      expect(snapshot()).toEqual(answered);
    }
    expect(kernel.getSessionQuestionPresentation(session.id)).toMatchObject({ kind: "answered", purpose: "response", seq: q.seq });
    expect(kernel.submitAttempt(id, { responseText }).response_text).toBe(responseText);
    kernel.recordAssessment(id, { evaluatorType: "agent", assessmentBasis: "frozen_rubric",
      objectiveResults: [{ objectiveId: OBJECTIVE_ID, result: "incorrect", criteriaMet: [], criteriaUnmet: ["mechanism"], rationale: "Mechanism missing." }],
    });
    kernel.recordExposure(session.id, {
      attemptId: id, objectiveIds: [OBJECTIVE_ID], exposureType: "corrective_feedback_shown",
      teachingMaterial: { content: "Explain the mechanism with a causal example." }, requireReconstruction: true,
    });
    const reconstruction = kernel.openAttemptSubquestion(id, { promptText: "In your own words, what causes it?", questionChunking: "atomic", scopeCriterionId: "mechanism", scopeNote: "Reconstruct the repaired relation." });
    expect(reconstruction.purpose).toBe("reconstruction");
    const evidence = db.prepare("SELECT * FROM evidence_events ORDER BY seq").all();
    kernel.answerAttemptSubquestion(id, { seq: reconstruction.seq, responseText: "Reconstructed mechanism." });
    kernel.resolveSessionReconstruction(session.id, { outcome: "completed", responseText: "Reconstructed mechanism." });
    expect(kernel.resumeSession(session.id).phase).toBe("complete");
    expect(db.prepare("SELECT * FROM evidence_events ORDER BY seq").all()).toEqual(evidence);
  });

  it.each(["mock", "interview"] as const)("still commits the first full question atomically (%s)", mode => {
    kernel.registerChallenge({
      id: "performance-direct", version: 1, publicPrompt: "Explain the mechanism.", taskForm: "explanation", deliveryContext: mode,
      targets: [{ objectiveId: OBJECTIVE_ID, novelty: "same", criterionIds: ["mechanism"] }],
      rubric: { id: "performance-direct-rubric", version: 1, criteria: [{ id: "mechanism", objectiveId: OBJECTIVE_ID, required: true, description: "Explains the mechanism" }] },
      verification: { required: false, basis: "frozen_rubric" },
    });
    const session = createSession(db, { goalId: GOAL_ID, mode });
    const id = kernel.openAttempt("performance-direct", 1, session.id).attempt.id;
    const q = kernel.openAttemptSubquestion(id, { promptText: "Explain the mechanism." });
    const answer = "My complete answer.";
    expect(kernel.submitAttempt(id, { questionSeq: q.seq, responseText: answer }).response_text).toBe(answer);
    expect(kernel.resumeSession(session.id).activeAttemptState?.subquestions).toMatchObject([{ seq: q.seq, response_text: answer }]);
  });

  it("rejects stale defect rejection without changing active learner state", () => {
    const q = kernel.openAttemptSubquestion(attemptId, { promptText: "Explain the mechanism.", questionChunking: "default" });
    const before = kernel.resumeSession(sessionId);
    const defect = { reason: "ambiguous" as const, defectScope: "challenge_intrinsic" as const, detail: "Ambiguous test fixture." };
    expect(() => kernel.rejectActiveChallengeAttempt(sessionId, { ...defect, expectedAttemptId: attemptId + 1 })).toThrow(/active attempt changed/);
    expect(() => kernel.rejectActiveChallengeAttempt(sessionId, { ...defect, expectedAttemptId: attemptId, expectedQuestionSeq: q.seq + 1 })).toThrow(/question changed/);
    expect(() => kernel.rejectActiveChallengeAttempt(sessionId, { ...defect, expectedAttemptId: attemptId, expectedQuestionSeq: q.seq })).toThrow(/no persisted authoring contract/);
    expect(kernel.resumeSession(sessionId)).toEqual(before);
    expect(db.prepare("SELECT COUNT(*) AS n FROM challenge_attempt_dispositions").get()).toEqual({n:0});
  });

  it("rejects a stale answer instead of applying it to the next pending question", () => {
    const first = kernel.openAttemptSubquestion(attemptId, {
      contextText, promptText: "First part?", questionChunking: "default",
    });
    kernel.answerAttemptSubquestion(attemptId, { seq: first.seq, responseText: "First answer" });
    const second = kernel.openAttemptSubquestion(attemptId, {
      contextText, promptText: "Second part?", questionChunking: "default",
    });

    expect(() => kernel.answerAttemptSubquestion(attemptId, {
      seq: first.seq,
      responseText: "Retried first answer",
    })).toThrow("is not pending");
    expect(() => kernel.answerAttemptSubquestion(attemptId, {
      seq: second.seq + 100,
      responseText: "Answer for another question",
    })).toThrow("is not pending");
    expect(kernel.resumeSession(sessionId).activeAttemptState?.subquestions).toMatchObject([
      { seq: first.seq, response_text: "First answer" },
      { seq: second.seq, response_text: null },
    ]);
  });

  it("answers and submits one pending question atomically with identical response text", () => {
    const question = kernel.openAttemptSubquestion(attemptId, {
      contextText, promptText: "What changes?", questionChunking: "default",
    });
    const responseText = "  The state changes.\nSecond line.  ";

    const submitted = kernel.submitAttempt(attemptId, {
      questionSeq: question.seq, responseText,
    });

    expect(submitted.response_text).toBe(responseText);
    expect(kernel.resumeSession(sessionId).activeAttemptState?.subquestions[0]?.response_text)
      .toBe(responseText);
    expect(kernel.resumeSession(sessionId).pendingAction).toBe("assess_response");
  });

  it("leaves the question and attempt untouched when combined submission fails", () => {
    const question = kernel.openAttemptSubquestion(attemptId, {
      contextText, promptText: "What changes?", questionChunking: "default",
    });

    expect(() => kernel.submitAttempt(attemptId, {
      questionSeq: question.seq + 1, responseText: "An answer",
    })).toThrow("is not pending");
    expect(() => kernel.submitAttempt(attemptId, {
      questionSeq: question.seq, responseText: "An answer", activeTimeSeconds: -1,
    })).toThrow("activeTimeSeconds must be a non-negative integer");
    expect(() => kernel.submitAttempt(attemptId, {
      questionSeq: question.seq, artifactRef: { kind: "text" },
    })).toThrow("questionSeq requires responseText");
    db.exec(`CREATE TEMP TRIGGER reject_submission BEFORE UPDATE OF submitted_at ON attempts
      WHEN NEW.submitted_at IS NOT NULL BEGIN SELECT RAISE(ABORT, 'submission rejected'); END;`);
    expect(() => kernel.submitAttempt(attemptId, {
      questionSeq: question.seq, responseText: "An answer",
    })).toThrow("submission rejected");

    const resumed = kernel.resumeSession(sessionId);
    expect(resumed.activeAttemptState?.subquestions[0]?.response_text).toBeNull();
    expect(resumed.activeAttemptState?.attempt.submitted_at).toBeNull();
    expect(resumed.pendingAction).toBe("collect_response");
  });

  it("blocks premature submission but allows the learner to abandon without answering", () => {
    const pending = kernel.openAttemptSubquestion(attemptId, {
      contextText, promptText: "First part?", questionChunking: "default",
    });
    expect(() => kernel.openAttemptSubquestion(attemptId, {
      contextText, promptText: "Second part?", questionChunking: "default",
    }))
      .toThrow("already has a pending subquestion");
    expect(() => kernel.submitAttempt(attemptId, { responseText: "Partial" }))
      .toThrow("unanswered subquestion");
    kernel.abandonUnsubmittedSession(sessionId);
    expect(kernel.listResumableSessions(GOAL_ID)).toEqual([]);
    expect(() => kernel.answerAttemptSubquestion(attemptId, {
      seq: pending.seq,
      responseText: "Late answer",
    })).toThrow("not the active response target");
    expect(db.prepare("SELECT * FROM evidence_events").all()).toEqual([]);
  });

  it("keeps persisted prompt identity and recorded answers immutable", () => {
    const question = kernel.openAttemptSubquestion(attemptId, {
      contextText, promptText: "First part?", questionChunking: "default",
    });
    expect(() => db.prepare("UPDATE attempt_subquestions SET seq = seq + 100 WHERE seq = ?")
      .run(question.seq)).toThrow("identity is immutable");
    expect(() => db.prepare("UPDATE attempt_subquestions SET prompt_text = 'New prompt' WHERE seq = ?")
      .run(question.seq)).toThrow("identity is immutable");
    kernel.answerAttemptSubquestion(attemptId, { seq: question.seq, responseText: "Original" });
    expect(() => db.prepare("UPDATE attempt_subquestions SET response_text = 'Replacement' WHERE seq = ?")
      .run(question.seq)).toThrow("answered exactly once");
    expect(() => db.prepare("DELETE FROM attempt_subquestions WHERE seq = ?")
      .run(question.seq)).toThrow("durable interaction observations");
  });

  it("inherits contextText automatically and opens followUpQuestion atomically in answerAttemptSubquestion", () => {
    const q1 = kernel.openAttemptSubquestion(attemptId, {
      contextText,
      promptText: "What does the script print?",
      questionChunking: "default",
    });
    const res = kernel.answerAttemptSubquestion(attemptId, {
      seq: q1.seq,
      responseText: "Maybe 10 or 12?",
      followUpQuestion: {
        promptText: "Which single output are you committing to?",
        questionChunking: "default",
      },
    });
    expect(res.seq).toBe(q1.seq + 1);
    expect(res.context_text).toBe(contextText);
    expect(res.prompt_text).toBe("Which single output are you committing to?");

    const allAfterAnswer = kernel.resumeSession(sessionId).activeAttemptState?.subquestions ?? [];
    expect(allAfterAnswer[0]?.response_text).toBe("Maybe 10 or 12?");

    const replaced = kernel.replaceAttemptSubquestion(attemptId, {
      seq: res.seq,
      promptText: "First step only: what is x?",
      questionChunking: "default",
    });
    expect(replaced.context_text).toBe(contextText);
    expect(replaced.prompt_text).toBe("First step only: what is x?");
  });

  it("inherits the frozen prompt for the first question and defaults to ordinary chunking", () => {
    const frozenPrompt = kernel.resumeSession(sessionId).activeChallenge!.publicPrompt;
    const question = kernel.openAttemptSubquestion(attemptId, { promptText: "What changes?" });
    expect(question.context_text).toBe(frozenPrompt);
    expect(question.question_chunking).toBe("default");
  });

  it.each([undefined, null, "", "  "])("inherits the previous context for %j", (context) => {
    const first = kernel.openAttemptSubquestion(attemptId, { contextText, promptText: "First part?" });
    const next = kernel.answerAttemptSubquestion(attemptId, {
      seq: first.seq, responseText: "Partial answer",
      followUpQuestion: { contextText: context, promptText: "Which part?" },
    });
    expect(next.context_text).toBe(contextText);
  });

  it("preserves a literal null expression as task context and inherits it unchanged", () => {
    const first = kernel.openAttemptSubquestion(attemptId, { contextText: "null", promptText: "What value is this?" });
    expect(first.context_text).toBe("null");
    const next = kernel.answerAttemptSubquestion(attemptId, {
      seq: first.seq, responseText: "Unsure",
      followUpQuestion: { promptText: "Which type?" },
    });
    expect(next.context_text).toBe("null");
  });

  it("rejects invalid context types instead of silently inheriting", () => {
    expect(() => kernel.openAttemptSubquestion(attemptId, {
      contextText: 42 as unknown as string, promptText: "What changes?",
    })).toThrow("Task context must be a string");
    expect(kernel.resumeSession(sessionId).activeAttemptState?.subquestions).toEqual([]);
  });

  it.each([
    { scopeNote: "One part" },
    { questionChunking: "default", scopeNote: "One part" },
    { scopeCriterionId: "mechanism" },
  ])("rejects default-question scope metadata: %j", (metadata) => {
    expect(() => kernel.openAttemptSubquestion(attemptId, {
      contextText, promptText: "What changes?", ...metadata,
    } as never)).toThrow();
    expect(kernel.resumeSession(sessionId).activeAttemptState?.subquestions).toEqual([]);
  });

  it("rolls back the original answer when opening its follow-up fails", () => {
    const first = kernel.openAttemptSubquestion(attemptId, { contextText, promptText: "First part?" });
    expect(() => kernel.answerAttemptSubquestion(attemptId, {
      seq: first.seq, responseText: "Partial answer",
      followUpQuestion: { promptText: "Which part?", questionChunking: "atomic",
        scopeCriterionId: "not-a-frozen-criterion", scopeNote: "One part" },
    })).toThrow("not part of the frozen challenge");
    expect(kernel.resumeSession(sessionId).activeAttemptState?.subquestions).toMatchObject([
      { seq: first.seq, response_text: null, answered_at: null },
    ]);
    expect(kernel.resumeSession(sessionId).activeAttemptState?.subquestions).toHaveLength(1);
  });

  it("rejects null chunking instead of treating it as omitted", () => {
    expect(() => kernel.openAttemptSubquestion(attemptId, {
      contextText, promptText: "What changes?", questionChunking: null,
    } as never)).toThrow("Subquestion chunking must be default or atomic");
  });

  it("rejects an unsupported historical schema instead of replaying migrations", () => {
    db.pragma("user_version = 21");
    db.close();

    expect(() => createDatabase(dbPath)).toThrow(
      "Unsupported learner database schema v21. Learning OS now requires schema v24",
    );
  });
});
