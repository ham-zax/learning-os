import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, openProfileDatabase, selectProfile } from "../src/profile/index.js";
import { createTrackedOperations, type TrackedOperationsOptions } from "../src/operations/tracked-operations.js";
import { parseIntentJournal } from "../src/operations/intent-store.js";
import { createKernelFixture } from "./helpers/kernel-fixture.js";
import { commitAttemptResponse } from "../src/kernel/foundation.js";

const knowledgeRoot = resolve(fileURLToPath(new URL("../knowledge", import.meta.url)));
const prompt = "Explain the underlying relationship.";
const privateCriterion = "SYNTHETIC_PRIVATE_CRITERION: explain the mechanism in full.";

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
  function recommend() {
    const rec = service!.resume({ oneEpisode: true });
    if (!("intentBinding" in rec) || !rec.intentBinding) throw new Error("Expected recommendation.");
    return rec.intentBinding;
  }
  function request(intentBinding: string) {
    return { intentBinding, promptText: prompt, criteria: [{ id: "mechanism", description: privateCriterion }] };
  }
  function count(table: "attempts" | "challenge_attempt_dispositions" | "evidence_events") {
    const db = openProfileDatabase("learner", { dataDir });
    try { return (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n; }
    finally { db.close(); }
  }

  it("opens and resumes a frozen attempt with no private rubric until submission, then replays the immutable receipt and current state", () => {
    start();
    const input = request(recommend());
    expect(() => service!.open({ ...input, profile: "other" })).toThrow("INTENT_MISMATCH");
    expect(() => service!.open({ ...input, criteria: [input.criteria[0], input.criteria[0]] })).toThrow("INVALID_ARGUMENT");
    expect(count("attempts")).toBe(0);
    const opened = service!.open(input);
    expect(opened.replayed).toBe(false);
    expect(opened.receipt).toMatchObject({ profile: "learner", publicPrompt: prompt });
    expect(opened.state).toMatchObject({ status: "awaiting_response", presentation: { kind: "question", seq: 1 } });
    expect(JSON.stringify(opened)).not.toContain(privateCriterion);
    const saved = parseIntentJournal(readFileSync(journal));
    const operation = saved.operations[opened.receipt.operationId]!;
    expect(Object.keys(operation.receipt).sort()).toEqual(["attemptId", "challengeId", "challengeVersion", "goalId", "profile", "publicPrompt", "sessionId"].sort());
    expect(operation.completed).toBe(true);
    const resumed = start().resume({ oneEpisode: true });
    expect(resumed).toMatchObject({ continuation: { kind: "resume", commitment: { attemptId: opened.receipt.attemptId, totalCriteria: 1 } } });
    expect(JSON.stringify(resumed)).not.toContain(privateCriterion);
    const retry = service!.open(input);
    expect(retry).toEqual({ ...opened, replayed: true });
    expect(() => service!.open({ ...input, promptText: "Different question." })).toThrow("BINDING_CONFLICT");
    const db = openProfileDatabase("learner", { dataDir });
    try {
      commitAttemptResponse(db, opened.receipt.attemptId, { questionSeq: 1, responseText: "Synthetic committed answer." });
    } finally { db.close(); }
    expect(service!.open(input)).toMatchObject({ replayed: true, receipt: opened.receipt, state: { status: "advanced", submitted: true } });
    expect(JSON.stringify(service!.resume({ oneEpisode: true }))).toContain(privateCriterion);
    expect(count("attempts")).toBe(1);
    expect(count("evidence_events")).toBe(0);
  });

  it("records a rejection once and never resurrects an explicitly cancelled replacement", () => {
    start();
    const opened = service!.open(request(recommend()));
    const input = { attemptId: opened.receipt.attemptId, reason: "ambiguous", defectScope: "attempt_context", detail: "Fixture lacks a premise.", expectedQuestionSeq: 1 };
    const rejected = service!.reject(input);
    expect(rejected.replayed).toBe(false);
    expect(rejected.receipt.intentBinding).toBeTruthy();
    expect(count("challenge_attempt_dispositions")).toBe(1);
    expect(count("evidence_events")).toBe(0);
    expect(service!.clearReplacement({})).toMatchObject({ cleared: true, bindingId: rejected.receipt.intentBinding });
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
