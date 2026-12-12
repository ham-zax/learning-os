import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, openProfileDatabase, selectProfile } from "../src/profile/index.js";
import { createTrackedOperations, type TrackedOperationsOptions } from "../src/operations/tracked-operations.js";
import { parseIntentJournal } from "../src/operations/intent-store.js";
import { getObjectiveReviewCard } from "../src/scheduler/index.js";
import { createClaim } from "../src/kernel/evidence.js";
import { CONCEPT_ID, createKernelFixture, OBJECTIVE_ID } from "./helpers/kernel-fixture.js";

const knowledgeRoot = resolve(fileURLToPath(new URL("../knowledge", import.meta.url)));
const prompt = "Explain the underlying relationship.";
const privateCriterion = "SYNTHETIC_PRIVATE_CRITERION: explain the mechanism in full.";
const secondCriterion = "SYNTHETIC_PRIVATE_CRITERION_2: explain the trade-off.";

describe("Core tracked operations without a transport or Lab runtime", () => {
  let root: string;
  let dataDir: string;
  let journal: string;
  let service: ReturnType<typeof createTrackedOperations> | undefined;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "los-tracked-ops-"));
    dataDir = join(root, "data");
    journal = join(dataDir, "intent-bindings.json");
    for (const id of ["learner", "other"]) {
      createProfile({ id, displayName: id }, { dataDir });
      const fixture = createKernelFixture(join(dataDir, "profiles", id, "tutor.db"));
      fixture.db.close();
    }
    selectProfile("learner", { dataDir });
  });
  afterEach(() => {
    service?.close();
    service = undefined;
    rmSync(root, { recursive: true, force: true });
  });

  function start(onOperationBoundary?: TrackedOperationsOptions["onOperationBoundary"]) {
    service?.close();
    service = createTrackedOperations({ dataDir, knowledgeRoot, coreRevision: "fixture", bindingStorePath: journal, onOperationBoundary });
    service.recoverPending();
    return service;
  }
  function recommend(now?: string) {
    const rec = service!.resume({ oneEpisode: true, ...(now ? { now } : {}) });
    if (rec.state.phase !== "recommendation") throw new Error(`Expected recommendation, got ${rec.state.phase}`);
    return rec.state.intentBinding;
  }
  function request(intentBinding: string, twoCriteria = false) {
    return {
      intentBinding,
      promptText: prompt,
      criteria: twoCriteria
        ? [
            { id: "mechanism", description: privateCriterion },
            { id: "tradeoff", description: secondCriterion },
          ]
        : [{ id: "mechanism", description: privateCriterion }],
    };
  }
  function count(table: "attempts" | "challenge_attempt_dispositions" | "evidence_events" | "review_events" | "hint_observations" | "exposure_events") {
    const db = openProfileDatabase("learner", { dataDir });
    try { return (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n; }
    finally { db.close(); }
  }
  function reviewCard() {
    const db = openProfileDatabase("learner", { dataDir });
    try { return getObjectiveReviewCard(db, OBJECTIVE_ID); }
    finally { db.close(); }
  }
  function projection() {
    const db = openProfileDatabase("learner", { dataDir });
    try { return db.prepare("SELECT * FROM objective_projections WHERE objective_id = ?").get(OBJECTIVE_ID); }
    finally { db.close(); }
  }
  function attemptTime(attemptId: number) {
    const db = openProfileDatabase("learner", { dataDir });
    try { return db.prepare("SELECT time_spent_seconds FROM attempts WHERE id = ?").pluck().get(attemptId) as number | null; }
    finally { db.close(); }
  }
  function seedClaim(id: string) {
    const db = openProfileDatabase("learner", { dataDir });
    try {
      createClaim(db, { id, conceptId: CONCEPT_ID, kind: "misconception", description: `Claim ${id}` });
    } finally { db.close(); }
  }

  it("opens, commits, and resumes with phase privacy before submission, then replays immutable receipts", () => {
    start();
    const input = request(recommend());
    expect(() => service!.open({ ...input, profile: "other" })).toThrow("INTENT_MISMATCH");
    expect(() => service!.open({ ...input, criteria: [input.criteria[0], input.criteria[0]] })).toThrow("INVALID_ARGUMENT");
    expect(count("attempts")).toBe(0);

    const opened = service!.open(input);
    expect(opened.replayed).toBe(false);
    expect(opened.receipt).toMatchObject({ profile: "learner", publicPrompt: prompt });
    expect(opened.state).toMatchObject({ phase: "awaiting_response", currentQuestionSeq: 1, totalCriteria: 1 });
    expect(JSON.stringify(opened)).not.toContain(privateCriterion);

    const saved = parseIntentJournal(readFileSync(journal));
    const operation = saved.operations[opened.receipt.operationId]!;
    expect(Object.keys(operation.receipt).sort()).toEqual(["attemptId", "challengeId", "challengeVersion", "goalId", "profile", "publicPrompt", "sessionId"].sort());
    expect(operation.completed).toBe(true);

    const resumed = start().resume({ oneEpisode: true });
    expect(resumed.state).toMatchObject({ phase: "awaiting_response", attemptId: opened.receipt.attemptId, totalCriteria: 1 });
    expect(JSON.stringify(resumed)).not.toContain(privateCriterion);

    const retry = service!.open(input);
    expect(retry).toEqual({ ...opened, replayed: true });
    expect(() => service!.open({ ...input, promptText: "Different question." })).toThrow("BINDING_CONFLICT");

    const committed = service!.commitAnswer({
      profile: "learner",
      attemptId: opened.receipt.attemptId,
      responseText: "Synthetic committed answer.",
      expectedQuestionSeq: 1,
    });
    expect(committed.receipt.alreadySubmitted).toBe(false);
    expect(committed.state).toMatchObject({ phase: "awaiting_assessment", attemptId: opened.receipt.attemptId });
    expect(JSON.stringify(committed.state)).toContain(privateCriterion);

    // Identical commit replay returns alreadySubmitted=true; conflicting commit fails.
    const commitReplay = service!.commitAnswer({
      profile: "learner",
      attemptId: opened.receipt.attemptId,
      responseText: "Synthetic committed answer.",
      expectedQuestionSeq: 1,
    });
    expect(commitReplay.receipt.alreadySubmitted).toBe(true);
    expect(() => service!.commitAnswer({
      profile: "learner",
      attemptId: opened.receipt.attemptId,
      responseText: "Different answer.",
      expectedQuestionSeq: 1,
    })).toThrowError(expect.objectContaining({ code: "RESPONSE_MISMATCH" }));

    expect(service!.open(input)).toMatchObject({ replayed: true, receipt: opened.receipt, state: { phase: "awaiting_assessment" } });
    expect(JSON.stringify(service!.resume({ oneEpisode: true }))).toContain(privateCriterion);
    expect(count("attempts")).toBe(1);
    expect(count("evidence_events")).toBe(0);
  });

  it("enforces idempotent assessment retries without duplicate evidence/FSRS and rejects conflicting retries", () => {
    start();
    const opened = service!.open(request(recommend()));
    const attemptId = opened.receipt.attemptId;
    service!.commitAnswer({ profile: "learner", attemptId, responseText: "Full causal answer.", expectedQuestionSeq: 1 });

    const assessInput = {
      profile: "learner",
      attemptId,
      result: "correct" as const,
      metCriterionIds: ["mechanism"],
      rationale: "Demonstrated full causal mechanism.",
      learnerConfidence: "low" as const,
    };
    const first = service!.assess(assessInput);
    expect(first.receipt.replayed).toBe(false);
    expect(first.receipt.feedbackClosed).toBe(true);
    expect(first.receipt.confidenceGuidance).toBe("confirm_uncertain_success");
    expect(first.state.phase).toBe("completion");
    expect(count("evidence_events")).toBe(1);
    expect(count("review_events")).toBe(1);
    const cardAfterFirst = reviewCard();

    // Identical retry after lost response recovers the exact outcome with zero duplicate writes.
    const replay = service!.assess(assessInput);
    expect(replay.receipt.replayed).toBe(true);
    expect(replay.receipt.evidenceEventIds).toEqual(first.receipt.evidenceEventIds);
    expect(replay.receipt.feedbackClosed).toBe(true);
    expect(replay.state.phase).toBe("completion");
    expect(count("evidence_events")).toBe(1);
    expect(count("review_events")).toBe(1);
    expect(reviewCard()).toEqual(cardAfterFirst);

    // Conflicting retries fail explicitly without mutating durable state.
    expect(() => service!.assess({ ...assessInput, result: "incorrect", metCriterionIds: [] })).toThrowError(expect.objectContaining({ code: "ASSESSMENT_CONFLICT" }));
    expect(() => service!.assess({ ...assessInput, rationale: "Changed rationale." })).toThrowError(expect.objectContaining({ code: "ASSESSMENT_CONFLICT" }));
    expect(() => service!.assess({ ...assessInput, responseText: "Wrong answer." })).toThrowError(expect.objectContaining({ code: "RESPONSE_MISMATCH" }));
    expect(count("evidence_events")).toBe(1);
    expect(count("review_events")).toBe(1);
    expect(reviewCard()).toEqual(cardAfterFirst);

    // Evidence revision remains a separate intentional operation; retrying assess after revision fails explicitly.
    const evidenceEventId = first.receipt.evidenceEventIds[0]!;
    const revised = service!.reviseEvidence({
      profile: "learner",
      evidenceEventId,
      revisionAction: "invalidate",
      reason: "Grading review found an error.",
    });
    expect(revised.receipt.revision.action).toBe("invalidate");
    expect(() => service!.assess(assessInput)).toThrowError(expect.objectContaining({ code: "EVIDENCE_REVISION_REQUIRED" }));
  });

  it("handles assessment retries with auto-cleared, auto-observed, explicit, and multi-criterion linked claims across restarts", () => {
    seedClaim("claim-auto-clear");
    seedClaim("claim-auto-observe");
    seedClaim("claim-shared");

    // 1. Automatically cleared claim (linked criterion met without explicit claimObservations) + restart replay + presentation-only variation
    start();
    const open1 = service!.open({
      intentBinding: recommend(),
      promptText: prompt,
      criteria: [{ id: "mechanism", description: privateCriterion, claimIds: ["claim-auto-clear"] }],
    });
    service!.commitAnswer({ profile: "learner", attemptId: open1.receipt.attemptId, responseText: "Correct answer.", expectedQuestionSeq: 1 });
    const req1 = {
      profile: "learner",
      attemptId: open1.receipt.attemptId,
      result: "correct" as const,
      metCriterionIds: ["mechanism"],
      rationale: "Met linked criterion.",
    };
    const res1 = service!.assess(req1);
    expect(res1.receipt.replayed).toBe(false);
    expect(res1.state.phase).toBe("completion");
    const proj1 = projection();
    const card1 = reviewCard();

    // Retry after process restart with presentation-only preference difference (learnerConfidence, closeIfComplete)
    const replay1 = start().assess({ ...req1, learnerConfidence: "low", closeIfComplete: false });
    expect(replay1.receipt.replayed).toBe(true);
    expect(replay1.receipt.evidenceEventIds).toEqual(res1.receipt.evidenceEventIds);
    expect(replay1.receipt.confidenceGuidance).toBe("confirm_uncertain_success");
    expect(count("evidence_events")).toBe(1);
    expect(count("review_events")).toBe(1);
    expect(projection()).toEqual(proj1);
    expect(reviewCard()).toEqual(card1);

    // 2. Automatically observed claim (linked criterion unmet without explicit claimObservations) + conflicting retry
    const open2 = service!.open({
      intentBinding: recommend("2027-01-15T00:00:00Z"),
      promptText: "Second question.",
      criteria: [{ id: "mechanism", description: privateCriterion, claimIds: ["claim-auto-observe"] }],
    });
    if (open2.state.phase !== "awaiting_response") throw new Error("Expected awaiting_response");
    service!.commitAnswer({ profile: "learner", attemptId: open2.receipt.attemptId, responseText: "Wrong answer.", expectedQuestionSeq: open2.state.currentQuestionSeq! });
    const req2 = {
      profile: "learner",
      attemptId: open2.receipt.attemptId,
      result: "incorrect" as const,
      metCriterionIds: [],
      rationale: "Missed linked criterion.",
    };
    const res2 = service!.assess(req2);
    expect(res2.receipt.replayed).toBe(false);
    expect(res2.state.phase).toBe("feedback_repair");
    const proj2 = projection();
    const card2 = reviewCard();

    const replay2 = start().assess(req2);
    expect(replay2.receipt.replayed).toBe(true);
    expect(replay2.receipt.evidenceEventIds).toEqual(res2.receipt.evidenceEventIds);
    expect(replay2.state.phase).toBe("feedback_repair");
    expect(projection()).toEqual(proj2);
    expect(reviewCard()).toEqual(card2);

    expect(() => service!.assess({
      ...req2,
      claimObservations: [{ claimId: "claim-different", criterionId: "mechanism", disposition: "observed" }],
    })).toThrowError(expect.objectContaining({ code: "ASSESSMENT_CONFLICT" }));

    // Close feedback on attempt 2 so attempt 3 can open
    service!.recordRepair({ profile: "learner", attemptId: open2.receipt.attemptId, explanation: "Corrected explanation." });

    // 3. Multiple criteria referencing the same claim (one met, one unmet -> observed wins) + explicit claim observation
    const open3 = service!.open({
      intentBinding: recommend("2027-02-01T00:00:00Z"),
      promptText: "Third question with shared claim.",
      criteria: [
        { id: "mechanism", description: privateCriterion, claimIds: ["claim-shared"] },
        { id: "tradeoff", description: secondCriterion, claimIds: ["claim-shared"] },
      ],
    });
    if (open3.state.phase !== "awaiting_response") throw new Error("Expected awaiting_response");
    service!.commitAnswer({ profile: "learner", attemptId: open3.receipt.attemptId, responseText: "Partial answer.", expectedQuestionSeq: open3.state.currentQuestionSeq! });
    const req3 = {
      profile: "learner",
      attemptId: open3.receipt.attemptId,
      result: "partially_correct" as const,
      metCriterionIds: ["mechanism"],
      rationale: "Met mechanism but missed tradeoff.",
      claimObservations: [{ claimId: "explicit-extra", criterionId: "tradeoff", disposition: "observed" as const }],
    };
    const res3 = service!.assess(req3);
    expect(res3.receipt.replayed).toBe(false);
    const proj3 = projection();
    const card3 = reviewCard();

    const replay3 = start().assess(req3);
    expect(replay3.receipt.replayed).toBe(true);
    expect(replay3.receipt.evidenceEventIds).toEqual(res3.receipt.evidenceEventIds);
    expect(count("evidence_events")).toBe(3);
    expect(count("review_events")).toBe(3);
    expect(projection()).toEqual(proj3);
    expect(reviewCard()).toEqual(card3);

    // After revision on attempt 3, retrying assess must fail with EVIDENCE_REVISION_REQUIRED
    service!.reviseEvidence({
      profile: "learner",
      evidenceEventId: res3.receipt.evidenceEventIds[0]!,
      revisionAction: "invalidate",
      reason: "Re-grading required.",
    });
    expect(() => service!.assess(req3)).toThrowError(expect.objectContaining({ code: "EVIDENCE_REVISION_REQUIRED" }));
  });

  it("runs the full repair, reconstruction, clarification, split, step, assistance, parking, and settings lifecycle directly in Core", () => {
    start();
    const opened = service!.open(request(recommend(), true));
    const attemptId = opened.receipt.attemptId;

    // Clarify vague reply
    const clarified = service!.clarify({
      profile: "learner",
      attemptId,
      responseText: "It just balances out.",
      followUpQuestion: "What specific mechanism causes that balance?",
      expectedQuestionSeq: 1,
    });
    expect(clarified.state.phase).toBe("awaiting_response");
    expect(clarified.receipt.nextQuestionSeq).toBe(2);
    expect(JSON.stringify(clarified)).not.toContain(privateCriterion);

    // Split into atomic step
    const split = service!.splitQuestion({
      profile: "learner",
      attemptId,
      promptText: "First, state the primary mechanism.",
      scopeNote: "Primary mechanism only.",
      expectedQuestionSeq: 2,
      criterionIndex: 0,
    });
    expect(split.receipt.nextQuestionSeq).toBe(3);

    // Record hint + teach-first assistance (preserves assisted evidence semantics)
    const hint = service!.recordHint({ profile: "learner", attemptId, level: 2 });
    expect(hint.receipt.hintSaved).toBe(true);
    expect(count("hint_observations")).toBe(1);

    const taught = service!.teachFirst({
      profile: "learner",
      attemptId,
      requestText: "Explain how this works first.",
      explanation: "Here is the core mechanism.",
      exposureType: "explanation_shown",
    });
    expect(taught.receipt.saved).toBe(true);
    expect(count("exposure_events")).toBe(1);
    expect(taught.state).toMatchObject({ phase: "awaiting_response", hasAssistance: true, hintCount: 1, exposureCount: 1 });

    // Advance step to second criterion
    const advanced = service!.advanceStep({
      profile: "learner",
      attemptId,
      responseText: "Step 1 answer.",
      nextPromptText: "Now explain the trade-off.",
      expectedQuestionSeq: 3,
      criterionIndex: 1,
      scopeNote: "Trade-off criterion.",
    });
    expect(advanced.receipt.openedSeq).toBe(4);
    expect(advanced.receipt.answeredStepCount).toBe(2);

    // Commit final answer
    const committed = service!.commitAnswer({
      profile: "learner",
      attemptId,
      responseText: "Step 2 answer with trade-off.",
      expectedQuestionSeq: 4,
    });
    expect(committed.state.phase).toBe("awaiting_assessment");

    // Assess as incorrect -> enters feedback_repair
    const assessed = service!.assess({
      profile: "learner",
      attemptId,
      result: "incorrect",
      metCriterionIds: [],
      rationale: "Missed causal mechanism.",
      claimObservations: [{ claimId: "causal-inversion", criterionId: "mechanism", disposition: "observed", description: "Inverted cause and effect." }],
    });
    expect(assessed.state.phase).toBe("feedback_repair");
    expect(assessed.receipt.feedbackClosed).toBe(false);
    // Assisted evidence must not count as clean independent mastery.
    expect(assessed.receipt.relianceSummary.cleanIndependentCorrect).toBe(0);
    expect(assessed.receipt.relianceSummary.assistedOrHinted).toBe(1);

    // Identical retry in feedback_repair phase replays cleanly
    const replayGap = service!.assess({
      profile: "learner",
      attemptId,
      result: "incorrect",
      metCriterionIds: [],
      rationale: "Missed causal mechanism.",
      claimObservations: [{ claimId: "causal-inversion", criterionId: "mechanism", disposition: "observed", description: "Inverted cause and effect." }],
    });
    expect(replayGap.receipt.replayed).toBe(true);
    expect(replayGap.state.phase).toBe("feedback_repair");

    // Record repair with reconstruction question -> enters reconstruction
    const repaired = service!.recordRepair({
      profile: "learner",
      attemptId,
      explanation: "Cause precedes effect in this mechanism.",
      reconstructionQuestion: "In your own words, why does A cause B rather than B causing A?",
    });
    expect(repaired.state.phase).toBe("reconstruction");

    // Complete reconstruction -> enters completion
    const reconstructed = service!.recordReconstruction({
      profile: "learner",
      attemptId,
      outcome: "completed",
      responseText: "A triggers B because of the state invariant.",
    });
    expect(reconstructed.state.phase).toBe("completion");

    // Settings, parking, and abandonment
    const settings = service!.updateSettings({ profile: "learner", questionChunking: "atomic", practicalWork: "conversation_only" });
    expect(settings.interactionPreferences.questionChunking).toBe("atomic");
    expect(settings.practicalWork.preference).toBe("conversation_only");

    const opened2 = service!.open({ ...request(recommend()), promptText: "Explain the relationship when another operation delays the triggering event." });
    const parked = service!.park({ profile: "learner", note: "Paused mid-way", nextMove: "Finish later" });
    expect(parked.receipt.bookmark?.parkedSessionId).toBe(opened2.receipt.sessionId);
    const unparked = service!.unpark({ profile: "learner", note: "Ready again" });
    expect(unparked.receipt.bookmark?.parkedSessionId).toBeNull();
    const abandoned = service!.abandon({ profile: "learner" });
    expect(abandoned.state.phase).toBe("abandoned");
  });

  it("persists optional activeTimeSeconds on assess while preserving NULL-when-unknown, replay safety, repair overwrite, and disconnect/resume survival", () => {
    function openAndCommit(now: string, answer: string) {
      const opened = service!.open(request(recommend(now)));
      if (opened.state.phase !== "awaiting_response") throw new Error(`Expected awaiting_response, got ${opened.state.phase}`);
      service!.commitAnswer({
        profile: "learner",
        attemptId: opened.receipt.attemptId,
        responseText: answer,
        expectedQuestionSeq: opened.state.currentQuestionSeq!,
      });
      return opened.receipt;
    }

    // 1. Omitted activeTimeSeconds stays NULL; retry with activeTimeSeconds is read-only and keeps NULL.
    start();
    const openUntimed = openAndCommit("2027-01-01T00:00:00Z", "Answer 1.");
    const untimedReq = {
      profile: "learner",
      attemptId: openUntimed.attemptId,
      result: "correct" as const,
      metCriterionIds: ["mechanism"],
      rationale: "Correct without timing.",
    };
    const untimed = service!.assess(untimedReq);
    expect(untimed.receipt.feedbackClosed).toBe(true);
    expect(attemptTime(openUntimed.attemptId)).toBeNull();
    const untimedReplay = start().assess({ ...untimedReq, activeTimeSeconds: 73 });
    expect(untimedReplay.receipt.replayed).toBe(true);
    expect(attemptTime(openUntimed.attemptId)).toBeNull();

    // 2. Default auto-close persists activeTimeSeconds (including 0) and rejects invalid values before writing.
    const openAuto = openAndCommit("2027-01-10T00:00:00Z", "Answer 2.");
    const autoReq = {
      profile: "learner",
      attemptId: openAuto.attemptId,
      result: "correct" as const,
      metCriterionIds: ["mechanism"],
      rationale: "Correct with auto-close timing.",
    };
    expect(() => service!.assess({ ...autoReq, activeTimeSeconds: -1 })).toThrow();
    expect(() => service!.assess({ ...autoReq, activeTimeSeconds: 1.5 })).toThrow();
    expect(count("evidence_events")).toBe(1);
    expect(attemptTime(openAuto.attemptId)).toBeNull();

    const autoTimed = service!.assess({ ...autoReq, activeTimeSeconds: 73 });
    expect(autoTimed.receipt.replayed).toBe(false);
    expect(autoTimed.receipt.feedbackClosed).toBe(true);
    expect(attemptTime(openAuto.attemptId)).toBe(73);
    // Identical and omitted-time retries never overwrite or duplicate.
    expect(start().assess({ ...autoReq, activeTimeSeconds: 73 }).receipt.replayed).toBe(true);
    expect(start().assess(autoReq).receipt.replayed).toBe(true);
    expect(attemptTime(openAuto.attemptId)).toBe(73);
    expect(count("evidence_events")).toBe(2);

    const openZero = openAndCommit("2027-01-20T00:00:00Z", "Answer 3.");
    service!.assess({
      profile: "learner",
      attemptId: openZero.attemptId,
      result: "correct",
      metCriterionIds: ["mechanism"],
      rationale: "Zero-second timing.",
      activeTimeSeconds: 0,
    });
    expect(attemptTime(openZero.attemptId)).toBe(0);

    // 3. closeIfComplete: false + activeTimeSeconds survives disconnect and fresh resume() auto-close.
    const openDisconnect = openAndCommit("2027-02-01T00:00:00Z", "Answer 4.");
    const deferred = service!.assess({
      profile: "learner",
      attemptId: openDisconnect.attemptId,
      result: "correct",
      metCriterionIds: ["mechanism"],
      rationale: "Deferred close with timing.",
      closeIfComplete: false,
      activeTimeSeconds: 68,
    });
    expect(deferred.receipt.feedbackClosed).toBe(false);
    expect(attemptTime(openDisconnect.attemptId)).toBe(68);
    const resumedAfterDisconnect = start().resume({ profile: "learner", oneEpisode: true, now: "2027-02-01T00:05:00Z" });
    expect(resumedAfterDisconnect.state.phase).toBe("completion");
    if (resumedAfterDisconnect.state.phase === "completion") {
      expect(resumedAfterDisconnect.state.feedbackClosed).toBe(true);
    }
    expect(attemptTime(openDisconnect.attemptId)).toBe(68);

    // 4. closeIfComplete: false + activeTimeSeconds can be overwritten by closeFeedback, and stale assess replay never clobbers.
    const openClose = openAndCommit("2027-02-10T00:00:00Z", "Answer 5.");
    const closeAssessReq = {
      profile: "learner",
      attemptId: openClose.attemptId,
      result: "correct" as const,
      metCriterionIds: ["mechanism"],
      rationale: "Deferred close then explicit closeFeedback.",
      closeIfComplete: false,
      activeTimeSeconds: 50,
    };
    service!.assess(closeAssessReq);
    expect(attemptTime(openClose.attemptId)).toBe(50);
    service!.closeFeedback({ profile: "learner", sessionId: openClose.sessionId, activeTimeSeconds: 95 });
    expect(attemptTime(openClose.attemptId)).toBe(95);
    expect(start().assess(closeAssessReq).receipt.replayed).toBe(true);
    expect(attemptTime(openClose.attemptId)).toBe(95);

    // 5. Incorrect assessment saves initial time; repair and reconstruction overwrite it (or preserve it when omitted), and stale assess replay never clobbers.
    const openRepair = openAndCommit("2027-02-20T00:00:00Z", "Wrong answer.");
    const repairAssessReq = {
      profile: "learner",
      attemptId: openRepair.attemptId,
      result: "incorrect" as const,
      metCriterionIds: [],
      rationale: "Missed mechanism.",
      activeTimeSeconds: 60,
    };
    const gap = service!.assess(repairAssessReq);
    expect(gap.state.phase).toBe("feedback_repair");
    expect(attemptTime(openRepair.attemptId)).toBe(60);
    // Repair without activeTimeSeconds preserves 60; reconstruction with 105 overwrites it.
    service!.recordRepair({
      profile: "learner",
      attemptId: openRepair.attemptId,
      explanation: "Correct causal link.",
      reconstructionQuestion: "Restate the causal link.",
    });
    expect(attemptTime(openRepair.attemptId)).toBe(60);
    service!.recordReconstruction({
      profile: "learner",
      attemptId: openRepair.attemptId,
      outcome: "completed",
      responseText: "Cause precedes effect because of the invariant.",
      activeTimeSeconds: 105,
    });
    expect(attemptTime(openRepair.attemptId)).toBe(105);
    // Stale assess retry with earlier activeTimeSeconds must not overwrite 105.
    expect(start().assess(repairAssessReq).receipt.replayed).toBe(true);
    expect(attemptTime(openRepair.attemptId)).toBe(105);
  });

  it("records a rejection once and never resurrects an explicitly cancelled replacement", () => {
    start();
    const opened = service!.open(request(recommend()));
    const input = { profile: "learner", attemptId: opened.receipt.attemptId, reason: "ambiguous", defectScope: "attempt_context", detail: "Fixture lacks a premise.", expectedQuestionSeq: 1 };
    const rejected = service!.reject(input);
    expect(rejected.replayed).toBe(false);
    expect(rejected.receipt.intentBinding).toBeTruthy();
    expect(count("challenge_attempt_dispositions")).toBe(1);
    expect(count("evidence_events")).toBe(0);
    expect(service!.clearReplacement({ profile: "learner" })).toMatchObject({ cleared: true, bindingId: rejected.receipt.intentBinding });
    expect(start().reject(input)).toEqual({ ...rejected, replayed: true });
    expect(() => service!.open(request(rejected.receipt.intentBinding))).toThrow("BINDING_CONFLICT");
    expect(count("attempts")).toBe(1);
    expect(count("challenge_attempt_dispositions")).toBe(1);
  });

  it.each(["journal_prepared", "core_committed"] as const)("recovers a failed open at %s using durable commit evidence", stage => {
    start((kind, boundary) => { if (kind === "open" && stage === boundary) throw new Error("Injected interruption"); });
    const input = request(recommend());
    expect(() => service!.open(input)).toThrow("Injected interruption");
    expect(count("attempts")).toBe(stage === "core_committed" ? 1 : 0);
    const retry = start().open(input);
    expect(retry.replayed).toBe(stage === "core_committed");
    expect(count("attempts")).toBe(1);
    expect(Object.values(parseIntentJournal(readFileSync(journal)).operations)).toHaveLength(1);
    expect(count("evidence_events")).toBe(0);
  });
});
