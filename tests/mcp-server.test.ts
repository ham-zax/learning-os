import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { createConcept, createDatabase, createGoal, createTopic, setGoalObjective } from "../src/db/database.js";
import { createLearningObjective, getAttempt } from "../src/kernel/foundation.js";
import type { TrackedSessionState } from "../src/operations/tracked-projection.js";
import { handleJsonRpcMessage, loadPackagedSkillInstructions } from "../src/mcp-server.js";
import { createProfile, selectProfile } from "../src/profile/index.js";
import { createLearningOsRuntime, type LearningOsRuntime } from "../src/runtime.js";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const knowledgeRoot = join(repoRoot, "knowledge");
const tsxBin = join(repoRoot, "node_modules", ".bin", "tsx");

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()!();
  }
});

function createManagedRuntime(): { runtime: LearningOsRuntime; dataDir: string } {
  const root = mkdtempSync(join(tmpdir(), "learning-os-mcp-canon-"));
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
      id: "database-transactions-and-concurrent-correctness:predict",
      conceptId: "database-transactions-and-concurrent-correctness",
      capabilityId: "predict",
    });
    createGoal(db, {
      id: "goal-backend",
      name: "Backend Systems",
      purpose: "interview",
      minutesPerDay: 30,
    });
    setGoalObjective(db, {
      goalId: "goal-backend",
      objectiveId: "database-transactions-and-concurrent-correctness:predict",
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

describe("Learning OS canonical MCP server and unified dispatcher", () => {
  it("handles JSON-RPC initialize, notifications, ping, tools/list, and unknown methods/tools", async () => {
    const { runtime } = createManagedRuntime();

    const init = await handleJsonRpcMessage(
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25" } },
      runtime,
    );
    expect(init).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      result: {
        protocolVersion: "2025-11-25",
        capabilities: { tools: {} },
        serverInfo: { name: "learning-os" },
        instructions: loadPackagedSkillInstructions(),
      },
    });

    expect(await handleJsonRpcMessage({ jsonrpc: "2.0", method: "notifications/initialized" }, runtime)).toBeNull();
    expect(await handleJsonRpcMessage({ jsonrpc: "2.0", id: 2, method: "ping" }, runtime)).toEqual({
      jsonrpc: "2.0",
      id: 2,
      result: {},
    });

    const listed = await handleJsonRpcMessage({ jsonrpc: "2.0", id: 3, method: "tools/list" }, runtime);
    const tools = ((listed?.result as { tools: Array<{ name: string; inputSchema: Record<string, unknown> }> }).tools);
    expect(tools.map((t) => t.name)).toEqual([
      "teach_topic",
      "teach_codebase",
      "study_onboard",
      "study_profile",
      "study_capture",
      "study_resume",
      "study_open",
      "study_respond",
      "study_assess",
      "study_assist",
      "study_repair",
      "study_lifecycle",
      "study_status",
      "study_settings",
      "study_notes",
    ]);
    for (const tool of tools) {
      expect(tool.inputSchema).toMatchObject({ type: "object", additionalProperties: false });
      expect(JSON.stringify(tool.inputSchema)).not.toContain("dbPath");
    }

    const unknownMethod = await handleJsonRpcMessage({ jsonrpc: "2.0", id: 4, method: "resources/list" }, runtime);
    expect(unknownMethod?.error?.code).toBe(-32601);

    const unknownTool = await handleJsonRpcMessage(
      { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "does_not_exist", arguments: {} } },
      runtime,
    );
    expect(unknownTool?.error?.code).toBe(-32602);
  });

  it("exposes goal progress through JSON-RPC without revealing open challenge material", async () => {
    const { runtime } = createManagedRuntime();
    await runtime.callTool("study_resume", { oneEpisode: true });
    const report = await handleJsonRpcMessage({
      jsonrpc: "2.0", id: 8, method: "tools/call",
      params: { name: "study_status", arguments: { view: "progress", profile: "learner", goalId: "goal-backend" } },
    }, runtime);
    const result = report!.result as { content: Array<{ text: string }> };
    const body = result.content[0]!.text;
    expect(JSON.parse(body)).toMatchObject({ profile: "learner", progress: {
      id: "goal-backend", objectives: [{ readiness: "unknown" }], recentOutcomes: [],
    } });
    expect(body).not.toMatch(/criteria|correctAnswer|teacherOnlyCalibration|publicPrompt|responseText|dbPath/);
    await expect(runtime.callTool("study_status", { view: "progress", goalId: "other" })).rejects.toMatchObject({ code: "GOAL_NOT_FOUND" });
    await expect(runtime.callTool("study_status", { view: "progress", dbPath: "other.db" })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
  });

  it("runs universal teaching and the complete tracked lifecycle through the same canonical dispatcher", async () => {
    const { runtime, dataDir } = createManagedRuntime();

    // 1. Universal ad-hoc teaching works without touching learner databases
    const topic = await runtime.callTool("teach_topic", { question: "What is MVCC?", modeHint: "explain" });
    expect(topic).toMatchObject({ mode: "ad_hoc_topic", tracked: false, persistence: "none" });

    // 2. Tracked study_resume auto-opens a calibrated prediction case with zero rubric leak
    await expect(runtime.callTool("study_resume", { oneEpisode: true, minutes: 20 }))
      .rejects.toMatchObject({ code: "INVALID_ARGUMENT", message: expect.stringMatching(/oneEpisode.*minutes/) });
    const opened = await runtime.callTool("study_resume", { oneEpisode: true }) as {
      state: Extract<TrackedSessionState, { phase: "awaiting_response" }>;
    };
    expect(opened.state.phase).toBe("awaiting_response");
    expect(JSON.stringify(opened)).not.toContain("criteria");
    const { attemptId, currentQuestionSeq } = opened.state;

    const saved = { note: "Seat count prediction", nextMove: "Compare the two writes" };
    const bookmark = { goalId: opened.state.goalId, parkedSessionId: opened.state.sessionId, ...saved };
    await expect(runtime.callTool("study_lifecycle", { action: "park", attemptId, ...saved }))
      .resolves.toMatchObject({
        receipt: { action: "park", bookmark },
        state: { phase: "awaiting_response", bookmark, currentQuestionSeq },
      });
    await runtime.callTool("study_lifecycle", { action: "unpark", attemptId, ...saved });

    // 3. Clarify, commit, assess (incorrect -> feedback_repair), repair -> reconstruction -> completion
    const clarified = await runtime.callTool("study_respond", {
      action: "clarify",
      attemptId,
      expectedQuestionSeq: currentQuestionSeq,
      responseText: "Something goes wrong.",
      followUpQuestion: "Which transaction fails and what row value remains?",
    }) as { receipt: { nextQuestionSeq: number }; state: { phase: string } };
    expect(clarified.state.phase).toBe("awaiting_response");

    const committed = await runtime.callTool("study_respond", {
      action: "commit",
      attemptId,
      expectedQuestionSeq: clarified.receipt.nextQuestionSeq,
      responseText: "Both transactions succeed and leave seats = 0.",
    }) as { state: { phase: string; criteria: Array<{ id: string }> } };
    expect(committed.state.phase).toBe("awaiting_assessment");
    expect(committed.state.criteria.length).toBeGreaterThan(0);

    const assessed = await runtime.callTool("study_assess", {
      attemptId,
      result: "incorrect",
      metCriterionIds: [],
      rationale: "Missed lost-update anomaly.",
    }) as { state: { phase: string } };
    expect(assessed.state.phase).toBe("feedback_repair");

    const reconstructionQuestion = "What lock would make the second transaction wait before reading seats?";
    const repaired = await runtime.callTool("study_repair", {
      action: "repair",
      attemptId,
      explanation: "Under READ COMMITTED, concurrent read-modify-write overwrites the earlier commit unless locked.",
      reconstructionQuestion,
    }) as { state: Extract<TrackedSessionState, { phase: "reconstruction" }> };
    expect(repaired.state.phase).toBe("reconstruction");
    expect(repaired.state.currentQuestionSeq).toBeGreaterThan(0);

    const { profile, goalId } = repaired.state;
    const reconstruction = {
      action: "reconstruct",
      profile,
      goalId,
      attemptId,
      outcome: "completed",
      activeTimeSeconds: 30,
    };
    for (const responseText of ["yes", "NO!", "Got it.", " \n", "?", "👍", "yes 👍", "OK ✅", "👍!", "Yes—got it"]) {
      const response = await handleJsonRpcMessage({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "study_repair", arguments: { ...reconstruction, responseText } },
      }, runtime);
      expect(response?.result).toMatchObject({ isError: true });
      const { content } = response!.result as { content: Array<{ text: string }> };
      expect(JSON.parse(content[0]!.text)).toMatchObject({
        code: "RECONSTRUCTION_RESPONSE_REQUIRED",
        error: expect.stringMatching(/Answer the saved question in your own words.*opted_out/),
        retryable: true,
      });
    }
    for (const responseText of ["", undefined]) {
      const response = await handleJsonRpcMessage({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "study_repair", arguments: { ...reconstruction, responseText } },
      }, runtime);
      expect(response?.result).toMatchObject({ isError: true });
      const { content } = response!.result as { content: Array<{ text: string }> };
      expect(JSON.parse(content[0]!.text)).toMatchObject({ code: "INVALID_ARGUMENT" });
    }

    expect(repaired.state.reconstructionPrompt.question).toBe(reconstructionQuestion);
    expect(repaired.state.bookmark).toMatchObject({ goalId, parkedSessionId: null, ...saved, updatedAt: expect.any(String) });
    await expect(runtime.callTool("study_lifecycle", {
      action: "park", profile, goalId, attemptId, note: "Locking checkpoint", nextMove: "Name the lock",
    })).rejects.toMatchObject({
      code: "INVALID_PHASE",
      message: expect.stringMatching(/saved no bookmark or label.*study_resume.*opted_out only for an explicit decline/),
    });
    runtime.close();
    const restarted = createLearningOsRuntime({ dataDir, knowledgeRoot });
    cleanups.push(() => restarted.close());
    await expect(restarted.callTool("study_resume", { profile, goalId, oneEpisode: true }))
      .resolves.toMatchObject({ state: repaired.state });
    const answer = "  FOR UPDATE\n";
    const reconstructed = await restarted.callTool("study_repair", {
      ...reconstruction,
      activeTimeSeconds: undefined,
      responseText: answer,
    }) as { state: { phase: string } };
    expect(reconstructed.state.phase).toBe("completion");
    const db = createDatabase(join(dataDir, "profiles", profile, "tutor.db"));
    try {
      expect(getAttempt(db, attemptId)).toMatchObject({
        response_text: "Both transactions succeed and leave seats = 0.",
        reconstruction_response_text: answer,
        time_spent_seconds: null,
      });
    } finally {
      db.close();
    }

    // 4. Progress status, evidence receipt, and revision notes
    const status = await restarted.callTool("study_status", {});
    expect(status).toMatchObject({ profile: "learner", openSessions: [] });

    const receipt = await restarted.callTool("study_notes", {
      action: "evidence_receipt",
      objectiveId: "database-transactions-and-concurrent-correctness:predict",
    });
    expect(receipt).toMatchObject({ action: "evidence_receipt" });

    const savedNote = await restarted.callTool("study_notes", {
      action: "save",
      scopeKind: "objective",
      scopeId: "database-transactions-and-concurrent-correctness:predict",
      title: "READ COMMITTED lost updates",
      markdown: "Use SELECT ... FOR UPDATE to serialize concurrent read-modify-write.",
    }) as { note: { id: string } };
    expect(savedNote.note.id).toBeTruthy();

    const fetched = await restarted.callTool("study_notes", { action: "get", noteId: savedNote.note.id });
    expect(fetched).toMatchObject({ note: { title: "READ COMMITTED lost updates" } });
  });

  it("executes real stdio MCP JSON-RPC requests over stdin/stdout", () => {
    const root = mkdtempSync(join(tmpdir(), "learning-os-stdio-"));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const dataDir = join(root, "data");
    createProfile({ id: "stdio-learner", displayName: "Stdio Learner" }, { dataDir });
    selectProfile("stdio-learner", { dataDir });

    const requests = [
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25" } }),
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "teach_topic", arguments: { question: "What is an index?" } } }),
      JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "study_status", arguments: {} } }),
    ].join("\n") + "\n";

    const res = spawnSync(tsxBin, [join(repoRoot, "src", "mcp-server.ts")], {
      cwd: repoRoot,
      env: { ...process.env, LEARNING_OS_DATA_DIR: dataDir, LEARNING_OS_KNOWLEDGE_ROOT: knowledgeRoot },
      input: requests,
      encoding: "utf8",
    });
    expect(res.status, res.stderr).toBe(0);
    const lines = res.stdout.trim().split("\n").map((line) => JSON.parse(line));
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatchObject({ id: 1, result: { protocolVersion: "2025-11-25" } });
    expect(JSON.parse(lines[1].result.content[0].text)).toMatchObject({ mode: "ad_hoc_topic", tracked: false });
    expect(JSON.parse(lines[2].result.content[0].text)).toMatchObject({ profile: "stdio-learner" });
  }, 20000);
});
