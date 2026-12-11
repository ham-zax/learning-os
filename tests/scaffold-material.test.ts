import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createConcept, createDatabase, createGoal, createTopic, getSession, setGoalObjective } from "../src/db/database.js";
import { buildCalibratedAsyncPredictChallenge } from "../src/knowledge/challenge-calibration.js";
import { getScaffoldMaterial, listScaffoldPacks } from "../src/knowledge/scaffolds.js";
import { createTeacherKernel } from "../src/teacher.js";
import { createTeacherWorkspace } from "../src/workspace.js";
import { runFile } from "./helpers/spawn.js";

const knowledgeRoot = fileURLToPath(new URL("../knowledge", import.meta.url));
const packId = "js-async-await-predict";
const objectiveId = "imported-async-objective";
const debugPackId = "database-transactions-debug";
const debugConceptId = "database-transactions-and-concurrent-correctness";

function debugFixture(options: {
  path?: string; knowledgeRoot?: string; context?: "learn" | "interview" | "mock";
  mismatch?: "concept" | "capability" | "taskForm";
} = {}) {
  const db = createDatabase(options.path ?? ":memory:");
  const kernel = createTeacherKernel(db, { knowledgeRoot: options.knowledgeRoot ?? knowledgeRoot });
  createTopic(db, { id: "debug-goal", name: "Synthetic debug goal" });
  createGoal(db, { id: "debug-goal", name: "Synthetic debug goal", purpose: "interview" });
  createConcept(db, { id: debugConceptId, topicId: "debug-goal", title: "Transactions" });
  if (options.mismatch === "concept") {
    createConcept(db, { id: "other-concurrency", topicId: "debug-goal", title: "Other concurrency" });
  }
  const conceptId = options.mismatch === "concept" ? "other-concurrency" : debugConceptId;
  const capabilityId = options.mismatch === "capability" ? "predict" : "debug";
  const objective = `${conceptId}:${capabilityId}`;
  const context = options.context ?? "learn";
  kernel.createLearningObjective({ id: objective, conceptId, capabilityId });
  setGoalObjective(db, { goalId: "debug-goal", objectiveId: objective, importance: "core" });
  kernel.registerChallenge({
    id: "debug-target", version: 1,
    publicPrompt: "Investigate the unrelated frozen reservation defect and justify a fix.",
    taskForm: options.mismatch === "taskForm" ? "runtime_trace" : "debugging",
    deliveryContext: context,
    targets: [{ objectiveId: objective, novelty: "same", criterionIds: ["diagnosis"] }],
    rubric: { id: "debug-rubric", version: 1,
      criteria: [{ id: "diagnosis", objectiveId: objective, required: true,
        description: "Localizes the defect, its invariant and a meaningful falsifier." }] },
    verification: { required: false, basis: "frozen_rubric" },
  });
  const sessionId = kernel.createSession("debug-goal", context).id;
  const attemptId = kernel.openAttempt("debug-target", 1, sessionId).attempt.id;
  const assessIncorrect = () => {
    kernel.submitAttempt(attemptId, { responseText: "The model still has a failed invariant." });
    kernel.recordAssessment(attemptId, { evaluatorType: "agent", assessmentBasis: "frozen_rubric",
      objectiveResults: [{ objectiveId: objective, result: "incorrect",
        criteriaMet: [], criteriaUnmet: ["diagnosis"], rationale: "Synthetic gap for scaffold feedback." }] });
  };
  return { db, kernel, sessionId, attemptId, objective, assessIncorrect };
}

function fixture(path = ":memory:", deliveryContext: "learn" | "interview" | "mock" = "learn") {
  const db = createDatabase(path);
  const kernel = createTeacherKernel(db, { knowledgeRoot });
  createTopic(db, { id: "goal", name: "Goal" });
  createGoal(db, { id: "goal", name: "Goal", purpose: "interview" });
  createConcept(db, { id: "js-async-await", topicId: "goal", title: "Async" });
  kernel.createLearningObjective({ id: objectiveId, conceptId: "js-async-await", capabilityId: "predict" });
  setGoalObjective(db, { goalId: "goal", objectiveId, importance: "core", targetReadiness: "guided" });
  const continuation = kernel.getStudyContinuation({ goalId: "goal", now: new Date().toISOString(), oneEpisode: true });
  if (continuation.kind !== "recommend") throw new Error("Expected intent");
  const built = buildCalibratedAsyncPredictChallenge({ knowledgeRoot, intent: continuation.item.intent,
    caseId: "async-prefix-baseline", challengeId: "scaffold-target" });
  kernel.registerChallenge({ ...built.challenge, deliveryContext }, { ...continuation.item.intent, deliveryContext });
  const sessionId = kernel.createSession("goal", deliveryContext).id;
  const attemptId = kernel.openAttempt(built.challenge.id, 1, sessionId).attempt.id;
  const assess = (result: "correct" | "incorrect") => {
    kernel.submitAttempt(attemptId, { responseText: "My committed trace and suspension explanation." });
    const output = runFile(join(knowledgeRoot, "frontend-revision/challenges/js-async-await-predict/baseline.mjs"));
    return kernel.recordAssessment(attemptId, {
      evaluatorType: "agent", assessmentBasis: "mixed",
      verificationOutput: { outcome: "passed", basis: "Node ESM", summary: output.join(", "), details: { stdout: output } },
      objectiveResults: [{ objectiveId, result,
        criteriaMet: result === "correct" ? ["output_order", "suspension_boundary"] : [],
        criteriaUnmet: result === "incorrect" ? ["output_order", "suspension_boundary"] : [],
        rationale: "Fixture assessment under frozen rubric." }],
    });
  };
  return { db, kernel, sessionId, attemptId, assess };
}

describe("curated scaffold presentation", () => {
  it("discovers optional packs through the workspace and separates teacher answers", () => {
    const workspace = createTeacherWorkspace({ knowledgeRoot });
    expect(workspace.listScaffoldPacks().map((pack) => pack.packId)).toEqual([
      "database-transactions-debug", "database-transactions-predict",
      "js-async-await-predict", "js-promises-predict", "retries-idempotency-predict",
    ]);
    const material = workspace.getScaffoldMaterial("async-predict", "completion");
    expect(material.packId).toBe(packId);
    expect(material.teacherOnly.notes).toContain("Solution:");
    expect(material.learnerMarkdown).not.toContain(material.teacherOnly.notes);
    expect(material.exposureType).toBe("explanation_shown");
    const debug = workspace.getScaffoldMaterial(debugPackId, "completion");
    expect(debug.objective).toEqual({ conceptId: debugConceptId, capabilityId: "debug", taskForm: "debugging" });
    expect(debug.sourceRef).toBe(
      "knowledge/backend-systems/scaffolds/database-transactions-debug/completion.md");
    expect(debug.teacherOnly.notes).toContain("Solution:");
    expect(debug.learnerMarkdown).not.toContain("remaining - quantity");
    expect(debug.learnerMarkdown).not.toContain(debug.teacherOnly.notes);
  });

  it.each(["js-promises-predict", "database-transactions-predict"])("serves %s with teacher answers separated", (id) => {
    const workspace = createTeacherWorkspace({ knowledgeRoot });
    for (const stage of ["worked_example", "completion"] as const) {
      const material = workspace.getScaffoldMaterial(id, stage);
      expect(material.packId).toBe(id);
      expect(material.teacherOnly.notes.length).toBeGreaterThan(0);
      expect(material.learnerMarkdown).not.toContain(material.teacherOnly.notes);
      expect(material.exposureType).toBe(stage === "worked_example" ? "worked_example_shown" : "explanation_shown");
    }
  });

  it.each(["worked_example", "completion"] as const)("persists %s before return without evidence or scheduling", (stage) => {
    const state = fixture();
    try {
      const cards = state.db.prepare("SELECT * FROM review_cards").all();
      const response = state.kernel.prepareScaffoldPresentation(state.sessionId, { packId, stage });
      const artifact = state.db.prepare("SELECT content FROM teaching_artifacts WHERE id = ?")
        .get(response.teachingArtifactId);
      expect(artifact).toEqual({ content: response.markdown });
      expect(state.db.prepare("SELECT objective_id FROM exposure_events").all()).toEqual([{ objective_id: objectiveId }]);
      expect(response).not.toHaveProperty("teacherOnly");
      expect(response).not.toHaveProperty("expectedOutput");
      expect(state.db.prepare("SELECT * FROM evidence_events").all()).toEqual([]);
      expect(state.db.prepare("SELECT * FROM review_cards").all()).toEqual(cards);
      expect(getSession(state.db, state.sessionId)?.phase).toBe("awaiting_response");
      const committed = state.assess("correct");
      expect(committed.evidenceEvents[0].retrieval_valid).toBe(false);
      expect(state.db.prepare("SELECT * FROM review_cards").all()).toEqual(cards);
    } finally { state.db.close(); }
  });

  it("rejects wrong objectives, inactive targets and invalid reconstruction without partial writes", () => {
    const state = fixture();
    const artifacts = state.db.prepare("SELECT * FROM teaching_artifacts").all();
    try {
      for (const input of [
        { packId: "retries-idempotency-predict", stage: "completion" as const },
        { packId, stage: "worked_example" as const, requireReconstruction: true },
        { packId, stage: "bad" },
      ]) {
        expect(() => state.kernel.prepareScaffoldPresentation(state.sessionId, input as never)).toThrow();
      }
      expect(() => state.kernel.prepareScaffoldPresentation(9999, { packId, stage: "completion" })).toThrow();
      state.kernel.abandonUnsubmittedSession(state.sessionId);
      expect(() => state.kernel.prepareScaffoldPresentation(state.sessionId, { packId, stage: "completion" })).toThrow();
      expect(state.db.prepare("SELECT * FROM exposure_events").all()).toEqual([]);
      expect(state.db.prepare("SELECT * FROM teaching_artifacts").all()).toEqual(artifacts);
    } finally { state.db.close(); }
  });

  it.each(["interview", "mock"] as const)("defers %s instruction until feedback", (context) => {
    const state = fixture(":memory:", context);
    try {
      expect(() => state.kernel.prepareScaffoldPresentation(state.sessionId, { packId, stage: "worked_example" }))
        .toThrow(/only during feedback/);
      expect(state.db.prepare("SELECT * FROM exposure_events").all()).toEqual([]);
      const committed = state.assess("incorrect");
      expect(committed.evidenceEvents[0].retrieval_valid).toBe(true);
      expect(state.kernel.prepareScaffoldPresentation(state.sessionId, { packId, stage: "worked_example" }))
        .toHaveProperty("markdown");
      expect(state.db.prepare("SELECT retrieval_valid FROM evidence_events").get()).toEqual({ retrieval_valid: 1 });
    } finally { state.db.close(); }
  });

  it("replays exact persisted instruction and required repair after restart without curriculum access", () => {
    const root = mkdtempSync(join(tmpdir(), "learning-os-scaffold-resume-"));
    let db: ReturnType<typeof createDatabase> | undefined;
    try {
      const path = join(root, "tutor.db");
      const state = fixture(path);
      db = state.db;
      state.assess("incorrect");
      const response = state.kernel.prepareScaffoldPresentation(state.sessionId,
        { packId, stage: "worked_example", requireReconstruction: true });
      db.close();
      db = createDatabase(path);
      const kernel = createTeacherKernel(db, { knowledgeRoot: join(root, "missing-curriculum") });
      expect(kernel.resumeSession(state.sessionId).reconstructionRequired).toBe(true);
      expect(kernel.getSessionScaffoldPresentations(state.sessionId)).toMatchObject([
        { markdown: response.markdown, teachingArtifactId: response.teachingArtifactId },
      ]);
      expect(() => kernel.completeSessionFeedback(state.sessionId, {})).toThrow(/reconstruction/);
      expect(db.prepare("SELECT COUNT(*) AS count FROM evidence_events").get()).toEqual({ count: 1 });
    } finally { if (db?.open) db.close(); rmSync(root, { recursive: true, force: true }); }
  });


  it("does not replay ordinary exposure with a scaffold-shaped source path", () => {
    const state = debugFixture();
    try {
      state.kernel.recordExposure(state.sessionId, {
        attemptId: state.attemptId, objectiveIds: [state.objective],
        exposureType: "explanation_shown",
        sourceRef: "knowledge/backend-systems/scaffolds/unrelated-notes/background.md",
        teachingMaterial: { content: "Unrelated explanation", format: "markdown" },
      });
      expect(state.db.prepare("SELECT COUNT(*) AS n FROM exposure_events").get()).toEqual({ n: 1 });
      expect(state.kernel.getSessionScaffoldPresentations(state.sessionId)).toEqual([]);
    } finally { state.db.close(); }
  });

  it("rejects unrelated content borrowing an exact published legacy stage path", () => {
    const state = fixture();
    try {
      const legacy = getScaffoldMaterial(knowledgeRoot, packId, "completion");
      state.kernel.recordExposure(state.sessionId, {
        attemptId: state.attemptId, objectiveIds: [objectiveId],
        exposureType: "explanation_shown", sourceRef: legacy.sourceRef,
        teachingMaterial: { content: "This is a different ordinary explanation.", format: "markdown" },
      });
      expect(state.kernel.getSessionScaffoldPresentations(state.sessionId)).toEqual([]);
    } finally { state.db.close(); }
  });

  it("rejects a tagged scaffold claim whose saved material differs from its fingerprint", () => {
    const state = debugFixture();
    try {
      const legitimate = getScaffoldMaterial(knowledgeRoot, debugPackId, "completion");
      const checksum = createHash("sha256").update(legitimate.learnerMarkdown).digest("hex");
      const ref = `scaffold:v1:${debugPackId}:completion:${debugConceptId}:debug:debugging:${checksum}:${legitimate.sourceRef}`;
      state.kernel.recordExposure(state.sessionId, {
        attemptId: state.attemptId, objectiveIds: [state.objective],
        exposureType: "explanation_shown", sourceRef: ref,
        teachingMaterial: { content: "This is not the tagged lesson.", format: "markdown" },
      });
      expect(state.kernel.getSessionScaffoldPresentations(state.sessionId)).toEqual([]);
    } finally { state.db.close(); }
  });

  it.each(["worked_example", "completion"] as const)(
    "replays a pre-v1 attached %s record only with its exact published path", (stage) => {
      const root = mkdtempSync(join(tmpdir(), "learning-os-legacy-scaffold-"));
      let db: ReturnType<typeof createDatabase> | undefined;
      try {
        const path = join(root, "tutor.db");
        const state = fixture(path);
        db = state.db;
        const historical = getScaffoldMaterial(knowledgeRoot, packId, stage);
        const originalBytes = historical.learnerMarkdown;
        state.kernel.recordExposure(state.sessionId, {
          attemptId: state.attemptId, objectiveIds: [objectiveId],
          exposureType: historical.exposureType, sourceRef: historical.sourceRef,
          teachingMaterial: { content: originalBytes, format: "markdown" },
        });
        db.close();
        db = createDatabase(path);
        const resumed = createTeacherKernel(db, { knowledgeRoot: join(root, "missing-curriculum") });
        expect(resumed.getSessionScaffoldPresentations(state.sessionId)).toMatchObject([
          { stage, sourceRef: historical.sourceRef, markdown: originalBytes },
        ]);
      } finally { if (db?.open) db.close(); rmSync(root, { recursive: true, force: true }); }
    });

  it.each(["worked_example", "completion"] as const)(
    "replays a pre-v1 standalone %s record after curriculum deletion", (stage) => {
      const root = mkdtempSync(join(tmpdir(), "learning-os-legacy-standalone-"));
      let db: ReturnType<typeof createDatabase> | undefined;
      try {
        const path = join(root, "tutor.db");
        const state = debugFixture({ path });
        db = state.db;
        const historical = getScaffoldMaterial(knowledgeRoot, debugPackId, stage);
        const originalBytes = historical.learnerMarkdown;
        state.kernel.recordExposure(state.sessionId, {
          attemptId: state.attemptId, objectiveIds: [state.objective],
          exposureType: historical.exposureType, sourceRef: historical.sourceRef,
          teachingMaterial: { content: originalBytes, format: "markdown" },
        });
        db.close();
        db = createDatabase(path);
        const resumed = createTeacherKernel(db, { knowledgeRoot: join(root, "missing-curriculum") });
        expect(resumed.getSessionScaffoldPresentations(state.sessionId)).toMatchObject([
          { stage, sourceRef: historical.sourceRef, markdown: originalBytes },
        ]);
      } finally { if (db?.open) db.close(); rmSync(root, { recursive: true, force: true }); }
    });

  it("rejects mismatched stage identity, path, objective and unsupported provenance versions", () => {
    const state = debugFixture();
    try {
      const stagePath = "knowledge/backend-systems/scaffolds/database-transactions-debug/completion.md";
      const content = "Not a valid scaffold";
      const digest = createHash("sha256").update(content).digest("hex");
      const prefix = `scaffold:v1:${debugPackId}:completion:${debugConceptId}:debug:debugging:${digest}:`;
      const forged = [
        { sourceRef: prefix + stagePath, exposureType: "worked_example_shown" as const },
        { sourceRef: prefix + stagePath.replace("completion.md", "worked-example.md"),
          exposureType: "explanation_shown" as const },
        { sourceRef: prefix.replace(`:${debugPackId}:`, ":unrelated-notes:") + stagePath,
          exposureType: "explanation_shown" as const },
        { sourceRef: prefix.replace(`:${debugConceptId}:`, ":unrelated-concept:") + stagePath,
          exposureType: "explanation_shown" as const },
        { sourceRef: prefix.replace(":debug:debugging:", ":predict:runtime_trace:") + stagePath,
          exposureType: "explanation_shown" as const },
        { sourceRef: (prefix + stagePath).replace("scaffold:v1:", "scaffold:v2:"),
          exposureType: "explanation_shown" as const },
        { sourceRef: stagePath.replace("completion.md", "background.md"),
          exposureType: "explanation_shown" as const },
        { sourceRef: stagePath, exposureType: "worked_example_shown" as const },
      ];
      for (const candidate of forged) {
        state.kernel.recordExposure(state.sessionId, {
          attemptId: state.attemptId, objectiveIds: [state.objective],
          exposureType: candidate.exposureType, sourceRef: candidate.sourceRef,
          teachingMaterial: { content, format: "markdown" },
        });
        expect(state.kernel.getSessionScaffoldPresentations(state.sessionId)).toEqual([]);
      }
      expect(state.db.prepare("SELECT COUNT(*) AS n FROM exposure_events").get())
        .toEqual({ n: forged.length });
    } finally { state.db.close(); }
  });

  it("rejects historical debug source paths on a mismatched frozen concept", () => {
    const state = debugFixture({ mismatch: "concept" });
    try {
      state.kernel.recordExposure(state.sessionId, {
        attemptId: state.attemptId, objectiveIds: [state.objective],
        exposureType: "explanation_shown",
        sourceRef: "knowledge/backend-systems/scaffolds/database-transactions-debug/completion.md",
        teachingMaterial: { content: "Mismatch despite exact legacy source", format: "markdown" },
      });
      expect(state.kernel.getSessionScaffoldPresentations(state.sessionId)).toEqual([]);
    } finally { state.db.close(); }
  });

  it.each(["worked_example", "completion"] as const)(
    "records standalone debug %s before display without evidence or review scheduling", (stage) => {
      const state = debugFixture();
      try {
        const beforeCards = state.db.prepare("SELECT * FROM review_cards").all();
        const response = state.kernel.prepareScaffoldPresentation(state.sessionId, { packId: debugPackId, stage });
        expect(response.sourceRef).toBe(
          `knowledge/backend-systems/scaffolds/database-transactions-debug/${stage === "worked_example" ? "worked-example" : "completion"}.md`);
        expect(state.db.prepare("SELECT content FROM teaching_artifacts WHERE id = ?")
          .get(response.teachingArtifactId)).toEqual({ content: response.markdown });
        expect(state.db.prepare("SELECT objective_id, exposure_type, source_ref FROM exposure_events").all())
          .toEqual([{ objective_id: state.objective,
            exposure_type: stage === "worked_example" ? "worked_example_shown" : "explanation_shown",
            source_ref: `scaffold:v1:${debugPackId}:${stage}:${debugConceptId}:debug:debugging:${createHash("sha256").update(response.markdown).digest("hex")}:${response.sourceRef}` }]);
        expect(response).not.toHaveProperty("teacherOnly");
        expect(response).not.toHaveProperty("expectedOutput");
        expect(state.db.prepare("SELECT * FROM evidence_events").all()).toEqual([]);
        expect(state.db.prepare("SELECT * FROM review_cards").all()).toEqual(beforeCards);
        expect(state.kernel.getSessionScaffoldPresentations(state.sessionId)).toMatchObject([
          { markdown: response.markdown, sourceRef: response.sourceRef, stage },
        ]);
      } finally { state.db.close(); }
    });

  it.each(["concept", "capability", "taskForm"] as const)(
    "rejects standalone debug %s mismatch before exposure or artifact storage", (mismatch) => {
      const state = debugFixture({ mismatch });
      const artifacts = state.db.prepare("SELECT * FROM teaching_artifacts").all();
      try {
        expect(() => state.kernel.prepareScaffoldPresentation(state.sessionId,
          { packId: debugPackId, stage: "completion" })).toThrow(/Scaffold/);
        expect(state.db.prepare("SELECT * FROM exposure_events").all()).toEqual([]);
        expect(state.db.prepare("SELECT * FROM teaching_artifacts").all()).toEqual(artifacts);
      } finally { state.db.close(); }
    });

  it.each(["interview", "mock"] as const)(
    "keeps standalone debug %s instruction feedback-only and supports required reconstruction", (context) => {
      const state = debugFixture({ context });
      try {
        expect(() => state.kernel.prepareScaffoldPresentation(state.sessionId,
          { packId: debugPackId, stage: "worked_example" })).toThrow(/only during feedback/);
        expect(state.db.prepare("SELECT * FROM exposure_events").all()).toEqual([]);
        state.assessIncorrect();
        const before = state.db.prepare("SELECT retrieval_valid FROM evidence_events").get();
        const presented = state.kernel.prepareScaffoldPresentation(state.sessionId,
          { packId: debugPackId, stage: "worked_example", requireReconstruction: true });
        expect(presented.markdown).toContain("Debug a reservation ledger");
        expect(state.kernel.resumeSession(state.sessionId).reconstructionRequired).toBe(true);
        expect(state.db.prepare("SELECT retrieval_valid FROM evidence_events").get()).toEqual(before);
        expect(() => state.kernel.completeSessionFeedback(state.sessionId)).toThrow(/reconstruction/);
      } finally { state.db.close(); }
    });

  it("replays standalone debug bytes from the saved artifact after source mutation and deletion", () => {
    const root = mkdtempSync(join(tmpdir(), "learning-os-standalone-replay-"));
    let db: ReturnType<typeof createDatabase> | undefined;
    try {
      const curriculumRoot = join(root, "knowledge");
      const clonedPack = join(curriculumRoot, "backend-systems/scaffolds/database-transactions-debug");
      cpSync(join(knowledgeRoot, "backend-systems/scaffolds/database-transactions-debug"),
        clonedPack, { recursive: true });
      const path = join(root, "tutor.db");
      const state = debugFixture({ path, knowledgeRoot: curriculumRoot });
      db = state.db;
      const response = state.kernel.prepareScaffoldPresentation(state.sessionId,
        { packId: debugPackId, stage: "completion" });
      writeFileSync(join(clonedPack, "completion.md"), "CORRUPTED REPLACEMENT");
      rmSync(clonedPack, { recursive: true, force: true });
      db.close();
      db = createDatabase(path);
      const resumed = createTeacherKernel(db, { knowledgeRoot: join(root, "unavailable") });
      expect(resumed.getSessionScaffoldPresentations(state.sessionId)).toMatchObject([
        { markdown: response.markdown, sourceRef: response.sourceRef, stage: "completion",
          teachingArtifactId: response.teachingArtifactId },
      ]);
      expect(resumed.getSessionScaffoldPresentations(state.sessionId)[0]!.markdown)
        .not.toContain("CORRUPTED REPLACEMENT");
      expect(db.prepare("SELECT COUNT(*) AS n FROM exposure_events").get()).toEqual({ n: 1 });
      expect(db.prepare("SELECT COUNT(*) AS n FROM attempts").get()).toEqual({ n: 1 });
    } finally { if (db?.open) db.close(); rmSync(root, { recursive: true, force: true }); }
  });

  it("rejects invalid standalone manifest paths and duplicate IDs across courses", () => {
    const root = mkdtempSync(join(tmpdir(), "learning-os-standalone-invalid-"));
    try {
      const source = join(knowledgeRoot, "backend-systems/scaffolds/database-transactions-debug");
      const copy = join(root, "backend-systems/scaffolds/database-transactions-debug");
      cpSync(source, copy, { recursive: true });
      const manifestPath = join(copy, "scaffold.json");
      const original = JSON.parse(readFileSync(manifestPath, "utf8"));
      for (const mutation of [
        { ...original, objective: { ...original.objective, capabilityId: "predict" } },
        { ...original, objective: { ...original.objective, taskForm: "runtime_trace" } },
        { ...original, stages: { ...original.stages, completion:
          { ...original.stages.completion, material: "../private.md" } } },
        { ...original, checks: [{ source: "missing-check.mjs", expectedOutput: ["none"] }] },
      ]) {
        writeFileSync(manifestPath, JSON.stringify(mutation));
        expect(() => listScaffoldPacks(root)).toThrow();
      }
      writeFileSync(manifestPath, JSON.stringify(original));
      cpSync(copy, join(root, "frontend-revision/scaffolds/database-transactions-debug"), { recursive: true });
      expect(() => listScaffoldPacks(root)).toThrow(/Duplicate scaffold pack ID/);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("rejects malformed manifests, mismatched objectives and traversal", () => {
    const root = mkdtempSync(join(tmpdir(), "learning-os-scaffold-invalid-"));
    try {
      const directory = "frontend-revision/challenges/js-async-await-predict";
      cpSync(join(knowledgeRoot, directory), join(root, directory), { recursive: true });
      const manifestPath = join(root, directory, "scaffold/scaffold.json");
      const original = JSON.parse(readFileSync(manifestPath, "utf8"));
      for (const change of [
        { ...original, extra: "unexpected" },
        { ...original, objective: { ...original.objective, conceptId: "wrong-concept" } },
        { ...original, stages: { ...original.stages, completion: { ...original.stages.completion, material: "../calibration.json" } } },
      ]) {
        writeFileSync(manifestPath, JSON.stringify(change));
        expect(() => getScaffoldMaterial(root, packId, "completion")).toThrow();
      }
      expect(() => listScaffoldPacks(root)).toThrow();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
