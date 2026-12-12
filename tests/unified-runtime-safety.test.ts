import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { createConcept, createDatabase, createGoal, createTopic, setGoalObjective } from "../src/db/database.js";
import { createLearningObjective } from "../src/kernel/foundation.js";
import { createLearningOsHttpServer } from "../src/mcp-http.js";
import { parseIntentJournal } from "../src/operations/intent-store.js";
import { backupLearnerStore, restoreLearnerStore, createProfile, openProfileDatabase, selectProfile } from "../src/profile/index.js";
import { StudyOpenSchema, toPublicInputSchema } from "../src/mcp/catalog.js";
import { getRejectedAttemptReplacementIntent } from "../src/kernel/challenge-rejection.js";
import { createLearningOsRuntime } from "../src/runtime.js";
import { createKernelFixture } from "./helpers/kernel-fixture.js";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const knowledgeRoot = join(repoRoot, "knowledge");
const tsxBin = join(repoRoot, "node_modules", ".bin", "tsx");

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function seedProfile(dataDir: string, id: string) {
  createProfile({ id, displayName: id }, { dataDir });
  selectProfile(id, { dataDir });
  const fixture = createKernelFixture(join(dataDir, "profiles", id, "tutor.db"));
  fixture.db.close();
}

function seedTxProfile(dataDir: string, id: string) {
  createProfile({ id, displayName: id }, { dataDir });
  selectProfile(id, { dataDir });
  const db = createDatabase(join(dataDir, "profiles", id, "tutor.db"));
  try {
    createTopic(db, { id: "goal-tx", name: "Backend Transactions" });
    createGoal(db, { id: "goal-tx", name: "Backend Transactions", purpose: "interview", minutesPerDay: 30 });
    createConcept(db, {
      id: "database-transactions-and-concurrent-correctness",
      topicId: "goal-tx",
      title: "Database transactions and concurrent correctness",
    });
    createLearningObjective(db, {
      id: "database-transactions-and-concurrent-correctness:predict",
      conceptId: "database-transactions-and-concurrent-correctness",
      capabilityId: "predict",
    });
    setGoalObjective(db, {
      goalId: "goal-tx",
      objectiveId: "database-transactions-and-concurrent-correctness:predict",
      importance: "core",
      targetReadiness: "independent",
    });
  } finally {
    db.close();
  }
}

describe("Unified Core runtime safety, crash recovery, and transport guarantees", () => {
  for (const restoreSnapshot of [false, true]) {
  for (const kind of ["open", "reject"] as const) {
    for (const stage of ["journal_prepared", "core_committed", "journal_completed"] as const) {
      it(`reconciles a ${restoreSnapshot ? "restored" : "direct"} child-process crash during ${kind} at ${stage}`, async () => {
        const root = makeTempDir(`los-crash-${kind}-${stage}-`);
        let dataDir = join(root, "data");
        let journal = join(dataDir, "intent-bindings.json");
        seedProfile(dataDir, "learner");

        const runtimeUrl = pathToFileURL(join(repoRoot, "dist", "runtime.js")).href;
        const scriptPath = join(root, "crash-probe.mjs");
        writeFileSync(
          scriptPath,
          `
import { createLearningOsRuntime } from ${JSON.stringify(runtimeUrl)};
const runtime = createLearningOsRuntime({
  dataDir: ${JSON.stringify(dataDir)},
  knowledgeRoot: ${JSON.stringify(knowledgeRoot)},
  coreRevision: "crash-fixture",
  bindingStorePath: ${JSON.stringify(journal)},
  onOperationBoundary(k, s) {
    if (k === ${JSON.stringify(kind)} && s === ${JSON.stringify(stage)}) {
      process.kill(process.pid, "SIGKILL");
    }
  },
});
const rec = await runtime.callTool("study_resume", { profile: "learner", oneEpisode: true });
const openInput = {
  profile: "learner",
  intentBinding: rec.state.intentBinding,
  promptText: "Explain why lexical closures retain outer bindings.",
  criteria: [{ id: "mechanism", description: "Explains lexical environment retention." }],
};
if (${JSON.stringify(kind)} === "open") {
  await runtime.callTool("study_open", openInput);
} else {
  const opened = await runtime.callTool("study_open", openInput);
  await runtime.callTool("study_lifecycle", {
    profile: "learner",
    action: "reject",
    attemptId: opened.receipt.attemptId,
    reason: "ambiguous",
    defectScope: "attempt_context",
    detail: "Missing premise in prompt.",
    expectedQuestionSeq: 1,
  });
}
runtime.close();
`,
        );

        const exitSignal = await new Promise<NodeJS.Signals | null>((resolveExit, rejectExit) => {
          const child = spawn(process.execPath, [scriptPath], { cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"] });
          child.on("error", rejectExit);
          child.on("exit", (_code, signal) => resolveExit(signal));
        });
        expect(exitSignal).toBe("SIGKILL");
        if (restoreSnapshot) {
          // Remove only the dead synthetic child's lock before snapshotting.
          rmSync(journal + ".lock");
          const snapshot = join(root, "snapshot");
          await backupLearnerStore(snapshot, { dataDir });
          dataDir = join(root, "restored");
          restoreLearnerStore(snapshot, dataDir);
          journal = join(dataDir, "intent-bindings.json");
        }

        // Fresh runtime reconciles pending journal entry on startup
        const recovered = createLearningOsRuntime({
          dataDir,
          knowledgeRoot,
          coreRevision: "crash-fixture",
          bindingStorePath: journal,
        });
        cleanups.push(() => recovered.close());

        const durable = parseIntentJournal(readFileSync(journal));
        const entry = Object.values(durable.operations).find((op) => op.kind === kind);
        if (stage === "journal_prepared") {
          expect(entry).toBeUndefined();
        } else {
          expect(entry?.completed).toBe(true);
        }

        const db = openProfileDatabase("learner", { dataDir });
        try {
          const attemptCount = (db.prepare("SELECT COUNT(*) AS n FROM attempts").get() as { n: number }).n;
          const dispCount = (db.prepare("SELECT COUNT(*) AS n FROM challenge_attempt_dispositions").get() as { n: number }).n;
          if (kind === "open") {
            expect(attemptCount).toBe(stage === "journal_prepared" ? 0 : 1);
            expect(dispCount).toBe(0);
          } else {
            expect(attemptCount).toBe(1);
            expect(dispCount).toBe(stage === "journal_prepared" ? 0 : 1);
          }
        } finally {
          db.close();
        }

        // Verify post-recovery continuation works cleanly
        const afterResume = await recovered.callTool("study_resume", { profile: "learner", oneEpisode: true }) as {
          state: { phase: string; source?: string };
        };
        if (kind === "open") {
          expect(afterResume.state.phase).toBe(stage === "journal_prepared" ? "recommendation" : "awaiting_response");
        } else {
          expect(afterResume.state.phase).toBe(stage === "journal_prepared" ? "awaiting_response" : "recommendation");
          if (stage !== "journal_prepared") {
            expect(afterResume.state.source).toBe("replacement");
          }
        }
      }, 15000);
    }
  }

  }

  it("permits discussion when a calibrated prediction exists but practical work is deferred", async () => {
    const dataDir = makeTempDir("los-conversation-");
    seedTxProfile(dataDir, "learner");
    const runtime = createLearningOsRuntime({ dataDir, knowledgeRoot });
    cleanups.push(() => runtime.close());
    const { state } = await runtime.callTool("study_resume", {
      profile: "learner", oneEpisode: true, practicalWork: "conversation_only",
    }) as { state: { intentBinding: string } };
    expect(state).toMatchObject({ phase: "recommendation", sessionId: null, practicalWork: { preference: "conversation_only" } });
    expect(await runtime.callTool("study_open", {
      profile: "learner", intentBinding: state.intentBinding, promptText: "Explain transaction isolation.",
      criteria: [{ id: "Isolation_1", description: "Explains a concurrent read." }],
    })).toMatchObject({ state: { phase: "awaiting_response" } });
  });

  it("advertises and validates the same criterion ID alphabet", () => {
    type Criterion = { properties: { id: { pattern: string } } };
    const schema = toPublicInputSchema(StudyOpenSchema) as {
      properties: { criteria: { items: Criterion | { $ref: string } } };
      $defs: Record<string, Criterion>;
    };
    const items = schema.properties.criteria.items;
    const criterion = "$ref" in items ? schema.$defs[items.$ref.split("/").at(-1)!]! : items;
    const pattern = criterion.properties.id.pattern;
    expect(pattern).toBeDefined();
    for (const id of ["A_b-2", "7", "_bad", "white space", "bad.id", "a".repeat(65)]) {
      const valid = id === "A_b-2" || id === "7";
      expect(new RegExp(pattern).test(id)).toBe(valid);
      expect(StudyOpenSchema.safeParse({ intentBinding: "test", promptText: "Why?", criteria: [{ id, description: "Reason" }] }).success).toBe(valid);
    }
  });

  it("gives catalog recovery actions for unsubmitted and committed practical work", async () => {
    const dataDir = makeTempDir("los-recovery-");
    seedTxProfile(dataDir, "learner");
    const runtime = createLearningOsRuntime({ dataDir, knowledgeRoot });
    cleanups.push(() => runtime.close());
    const { state } = await runtime.callTool("study_resume", { profile: "learner", oneEpisode: true }) as {
      state: { sessionId: number; attemptId: number; currentQuestionSeq: number };
    };
    const settings = { profile: "learner", scope: "session", sessionId: state.sessionId, practicalWork: "conversation_only" };
    expect(await runtime.callTool("study_settings", settings)).toMatchObject({
      recoveryGuidance: { recommendedActions: ["study_lifecycle"], message: expect.stringMatching(/reject.*park/) },
    });
    const db = openProfileDatabase("learner", { dataDir });
    try {
      expect(() => getRejectedAttemptReplacementIntent(db, state.attemptId)).toThrow(/study_lifecycle.*reject/);
    } finally { db.close(); }
    await runtime.callTool("study_respond", { profile: "learner", action: "commit", attemptId: state.attemptId,
      expectedQuestionSeq: state.currentQuestionSeq, responseText: "My prediction." });
    expect(await runtime.callTool("study_settings", settings)).toMatchObject({
      recoveryGuidance: { recommendedActions: ["study_resume"] },
    });
  });

  it.each(["interview", "mock"] as const)(
    "blocks all coaching mutations in %s mode with COACHING_DEFERRED and zero durable writes",
    async (mode) => {
      const root = makeTempDir(`los-mode-${mode}-`);
      const dataDir = join(root, "data");
      seedTxProfile(dataDir, "perf");
      const runtime = createLearningOsRuntime({ dataDir, knowledgeRoot });
      cleanups.push(() => runtime.close());

      const opened = await runtime.callTool("study_resume", {
        profile: "perf",
        oneEpisode: true,
        deliveryContext: mode,
      }) as { state: { phase: string; attemptId: number; currentQuestionSeq: number; deliveryContext: string } };
      expect(opened.state.phase).toBe("awaiting_response");
      expect(opened.state.deliveryContext).toBe(mode);
      const { attemptId, currentQuestionSeq } = opened.state;

      const blockedCalls: Array<[string, Record<string, unknown>]> = [
        ["study_respond", { profile: "perf", action: "clarify", attemptId, expectedQuestionSeq: currentQuestionSeq, responseText: "Guess.", followUpQuestion: "Why?" }],
        ["study_respond", { profile: "perf", action: "split", attemptId, expectedQuestionSeq: currentQuestionSeq, promptText: "Part 1?", scopeNote: "Step 1" }],
        ["study_respond", { profile: "perf", action: "advance_step", attemptId, expectedQuestionSeq: currentQuestionSeq, responseText: "Guess.", nextPromptText: "Next?" }],
        ["study_assist", { profile: "perf", kind: "hint", attemptId, level: 1 }],
        ["study_assist", { profile: "perf", kind: "scaffold", attemptId, packId: "database-transactions-predict", stage: "worked_example" }],
        ["study_assist", { profile: "perf", kind: "teach_first", attemptId, requestText: "Help", explanation: "Use locks." }],
      ];

      for (const [tool, args] of blockedCalls) {
        await expect(runtime.callTool(tool, args)).rejects.toMatchObject({ code: "COACHING_DEFERRED" });
      }

      const db = openProfileDatabase("perf", { dataDir });
      try {
        expect((db.prepare("SELECT MAX(seq) AS seq FROM attempt_subquestions").get() as { seq: number }).seq).toBe(1);
        expect((db.prepare("SELECT response_text FROM attempt_subquestions").get() as { response_text: string | null }).response_text).toBeNull();
        for (const table of ["hint_observations", "exposure_events", "evidence_events"]) {
          expect((db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n).toBe(0);
        }
      } finally {
        db.close();
      }
    },
  );

  it("records assistance atomically before display and enforces exclusive journal ownership across runtimes", async () => {
    const root = makeTempDir("los-assist-lock-");
    const dataDir = join(root, "data");
    seedTxProfile(dataDir, "prac");

    const runtime1 = createLearningOsRuntime({ dataDir, knowledgeRoot });
    cleanups.push(() => runtime1.close());

    // A second concurrent runtime on the same store fails closed with INTENT_STORE_LOCKED
    expect(() => createLearningOsRuntime({ dataDir, knowledgeRoot })).toThrow(/already owned/i);

    const opened = await runtime1.callTool("study_resume", { profile: "prac", oneEpisode: true }) as {
      state: { phase: string; attemptId: number };
    };
    expect(opened.state.phase).toBe("awaiting_response");
    const { attemptId } = opened.state;

    // Invalid scaffold pack leaves zero exposure rows
    await expect(runtime1.callTool("study_assist", {
      profile: "prac",
      kind: "scaffold",
      attemptId,
      packId: "nonexistent-pack",
      stage: "worked_example",
    })).rejects.toThrow();
    const dbCheck0 = openProfileDatabase("prac", { dataDir });
    try {
      expect((dbCheck0.prepare("SELECT COUNT(*) AS n FROM exposure_events").get() as { n: number }).n).toBe(0);
    } finally {
      dbCheck0.close();
    }

    // Valid scaffold records exposure atomically before returning markdown
    const scaffold = await runtime1.callTool("study_assist", {
      profile: "prac",
      kind: "scaffold",
      attemptId,
      packId: "database-transactions-predict",
      stage: "worked_example",
    }) as { receipt: { scaffoldSaved: boolean; markdown: string; exposureReceipts: unknown[] }; state: { hasAssistance: boolean } };
    expect(scaffold.receipt.scaffoldSaved).toBe(true);
    expect(scaffold.receipt.markdown.length).toBeGreaterThan(20);
    expect(scaffold.receipt.exposureReceipts.length).toBeGreaterThan(0);
    expect(scaffold.state.hasAssistance).toBe(true);

    // Closing runtime1 releases the journal lock so runtime2 can acquire it cleanly
    runtime1.close();
    const runtime2 = createLearningOsRuntime({ dataDir, knowledgeRoot });
    cleanups.push(() => runtime2.close());
    const status = await runtime2.callTool("study_status", { profile: "prac" });
    expect(status).toMatchObject({ profile: "prac" });
  });

  it("keeps telemetry free of unvalidated arguments and does not let sink failures change outcomes", async () => {
    const root = makeTempDir("los-telemetry-");
    const dataDir = join(root, "data");
    seedTxProfile(dataDir, "prac");
    const events: unknown[] = [];
    const runtime = createLearningOsRuntime({
      dataDir, knowledgeRoot,
      onEvent(event) { events.push(event); throw new Error("Synthetic sink failure"); },
    });
    cleanups.push(() => runtime.close());
    await expect(runtime.callTool("study_assist", { kind: "SYNTHETIC_SECRET", attemptId: 1 })).rejects.toThrow();
    expect(JSON.stringify(events)).not.toContain("SYNTHETIC_SECRET");
    const result = await runtime.callTool("teach_topic", { question: "SYNTHETIC_PRIVATE_LEARNER_TEXT" });
    expect(result.tracked).toBe(false);
    expect(JSON.stringify(events)).not.toContain("SYNTHETIC_PRIVATE_LEARNER_TEXT");
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ tool: "study_assist", action: null, ok: false }),
      expect.objectContaining({ tool: "teach_topic", ok: true }),
    ]));
  });

  it("serves async teach_codebase and tracked study through the same canonical HTTP MCP server", async () => {
    const root = makeTempDir("los-http-async-");
    const dataDir = join(root, "data");
    const fixtureRepo = join(root, "demo-repo");
    seedProfile(dataDir, "learner");

    // Initialize a minimal pinned git repo with a source file and a secret file
    execFileSync("git", ["init", fixtureRepo], { stdio: "ignore" });
    execFileSync("git", ["-C", fixtureRepo, "config", "user.email", "test@example.com"]);
    execFileSync("git", ["-C", fixtureRepo, "config", "user.name", "Test"]);
    writeFileSync(join(fixtureRepo, "engine.ts"), "export function computeBalance(x: number) { return x * 2; }\n");
    writeFileSync(join(fixtureRepo, ".env"), "SECRET_KEY=top-secret-do-not-leak\n");
    execFileSync("git", ["-C", fixtureRepo, "add", "."]);
    execFileSync("git", ["-C", fixtureRepo, "commit", "-m", "initial"], { stdio: "ignore" });
    const commit = execFileSync("git", ["-C", fixtureRepo, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();

    const server = createLearningOsHttpServer({
      endpointPath: "/mcp",
      bearerToken: "bearer-token-for-async-http-test-0123456789",
      runtimeOptions: {
        dataDir,
        knowledgeRoot,
        reposConfig: {
          repos: {
            demo: { repoPath: fixtureRepo, commit, allowedPaths: ["engine.ts", ".env"] },
          },
        },
      },
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    cleanups.push(() => new Promise<void>((r, j) => server.close((e) => (e ? j(e) : r()))));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;

    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: "Bearer bearer-token-for-async-http-test-0123456789",
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "teach_codebase", arguments: { repo: "demo", question: "How does computeBalance work?" } },
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { result: { content: Array<{ text: string }> } };
    const payload = JSON.parse(body.result.content[0]!.text);
    expect(payload).toMatchObject({
      mode: "ad_hoc_codebase",
      tracked: false,
      status: "ok",
      repo: "demo",
      commit,
      provenance: { trustBoundary: "untrusted_source" },
    });
    expect(JSON.stringify(payload)).toContain("computeBalance");
    expect(JSON.stringify(payload)).not.toContain("top-secret-do-not-leak");
  }, 15000);
});
