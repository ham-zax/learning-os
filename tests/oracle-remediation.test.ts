import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLearningOsRuntime, type LearningOsRuntime } from "../src/runtime.js";
import { backupLearnerStore, getActiveProfile, listProfiles, openProfileDatabase } from "../src/profile/index.js";
import { getGoalSummary, getTopicSummary } from "../src/state.js";
import { getObjectiveProjection } from "../src/kernel/foundation.js";
import { taskSurface } from "../src/kernel/task-identity.js";
import { handleJsonRpcMessage } from "../src/mcp-server.js";
import { readPinnedBlobExcerpt, retrieveCodebaseExcerpts } from "../src/knowledge/source-access.js";
import { createReposConfigReader, loadReposConfig } from "../src/runtime-config.js";
import { teachingContractVersion } from "../src/teacher-guidance.js";

const project = fileURLToPath(new URL("..", import.meta.url));
const now = "2026-12-11T09:00:00Z";
const criterion = { id: "mechanism", description: "Identify the causal mechanism and its result." };
let root: string;
let dataDir: string;
let knowledgeRoot: string;
let reposConfig: { repos: Record<string, { repoPath: string; commit: string; allowedPaths: string[] }> };
const runtimes: LearningOsRuntime[] = [];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "los-oracle-fix-"));
  dataDir = join(root, "data"); knowledgeRoot = join(root, "knowledge"); mkdirSync(knowledgeRoot);
  const repoPath = join(root, "repo"); mkdirSync(join(repoPath, "src"), { recursive: true });
  writeFileSync(join(repoPath, "src/balance.ts"), "export function balance(opening: number) { return 42; }\n");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repoPath, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } }).trim();
  git("init", "-q", "-b", "main"); git("add", ".");
  git("-c", "user.name=Oracle fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "Synthetic source");
  reposConfig = { repos: { Mercury: { repoPath, commit: git("rev-parse", "HEAD"), allowedPaths: ["src/balance.ts"] } } };
});
afterEach(() => { for (const runtime of runtimes.splice(0)) runtime.close(); rmSync(root, { recursive: true, force: true }); });
function start(extra: Parameters<typeof createLearningOsRuntime>[0] = {}) {
  const runtime = createLearningOsRuntime({ dataDir, knowledgeRoot, reposConfig, env: {}, coreRevision: "oracle-fixes", ...extra });
  runtimes.push(runtime); return runtime;
}
function plan() { return { topic: "Economics", now, target: { mode: "create_profile", id: "learner", displayName: "Learner" },
  intake: { targetOutcome: "Explain economic decisions", purpose: "long_term_mastery", availability: { minutesPerDay: 20, daysPerWeek: 3 },
    mustCover: [{ label: "Opportunity cost", custom: true }] } }; }
async function confirmation(runtime: LearningOsRuntime, input: Record<string, unknown> = plan()) {
  const preview = await runtime.callTool("study_onboard", { action: "propose", ...input });
  expect(preview.status).toBe("ready_for_confirmation");
  return { action: "confirm", confirmed: true, topic: input.topic, intake: input.intake, target: preview.target,
    planningNow: preview.planningNow, missingConcepts: preview.missingConcepts, confirmationToken: preview.confirmationToken };
}
async function capture(runtime: LearningOsRuntime, watchedFix = false) {
  const learner = await runtime.callTool("study_onboard", await confirmation(runtime));
  const input = { profile: "learner", goalId: learner.goalId, repo: "Mercury", path: "src/balance.ts", title: "Opening balance",
    problem: "Find why the opening parameter has no effect on a new account.", watchedFix };
  const preview = await runtime.callTool("study_capture", { action: "propose", ...input });
  const saved = await runtime.callTool("study_capture", { action: "confirm", ...input, confirmed: true, confirmationToken: preview.confirmationToken });
  await runtime.callTool("study_settings", { profile: "learner", goalId: learner.goalId, focusObjectiveIds: [saved.objectiveId] });
  return { input, saved, goalId: learner.goalId as string, objectiveId: saved.objectiveId as string };
}
function rows(query: string, ...args: unknown[]) {
  const db = openProfileDatabase("learner", { dataDir }); try { return db.prepare(query).all(...args) as Record<string, any>[]; } finally { db.close(); }
}
async function recommendation(runtime: LearningOsRuntime, goalId: string, index = 0) {
  const result = await runtime.callTool("study_resume", { profile: "learner", goalId, oneEpisode: true, autoOpenCalibrated: false,
    now: `2026-12-${12 + index}T09:00:00Z` });
  expect(result.state).toMatchObject({ phase: "recommendation" }); return result.state as any;
}
async function open(runtime: LearningOsRuntime, goalId: string, prompt: string, index = 0, taskIdentity?: { familyId: string; transferBasis?: string }) {
  const rec = await recommendation(runtime, goalId, index);
  return runtime.callTool("study_open", { profile: "learner", goalId, intentBinding: rec.intentBinding, promptText: prompt, criteria: [criterion], taskIdentity });
}
async function finish(runtime: LearningOsRuntime, opened: any) {
  const attemptId = opened.receipt.attemptId;
  await runtime.callTool("study_respond", { profile: "learner", action: "commit", attemptId,
    expectedQuestionSeq: opened.state.currentQuestionSeq, responseText: "The fixed return ignores the supplied input and gives every account the same amount." });
  return runtime.callTool("study_assess", { profile: "learner", attemptId, result: "correct", metCriterionIds: [criterion.id],
    rationale: "Synthetic deterministic grade.", closeIfComplete: true });
}

describe("Oracle cross-layer remediation", () => {
  it("retains the confirmed problem and immutable provenance across restart without inventing evidence", async () => {
    const first = start(); const captured = await capture(first); first.close();
    const runtime = start(); const rec = await recommendation(runtime, captured.goalId);
    expect(rec.captureContext).toEqual([expect.objectContaining({ problem: captured.input.problem,
      provenance: expect.objectContaining({ sourceId: captured.saved.provenance && (captured.saved.provenance as any).sourceId }) })]);
    expect(rows("SELECT id FROM evidence_events")).toEqual([]);
    expect(rows("SELECT objective_id FROM review_cards")).toEqual([]);
    const artifacts = rows("SELECT content FROM teaching_artifacts");
    expect(JSON.stringify(artifacts)).not.toContain("export function balance");
    const changed = { ...captured.input, problem: "Explain a different property of the same file." };
    const proposed = await runtime.callTool("study_capture", { action: "propose", ...changed });
    await expect(runtime.callTool("study_capture", { action: "confirm", ...changed, confirmed: true, confirmationToken: proposed.confirmationToken }))
      .rejects.toMatchObject({ code: "CAPTURE_CONFLICT" });
    expect(rows("SELECT id FROM learning_objectives WHERE id = ?", captured.objectiveId)).toHaveLength(1);
  });

  it("enforces omitted watched-fix exposure across restarts and allows later distinct unaided work", async () => {
    const first = start(); const captured = await capture(first, true); first.close();
    let runtime = start();
    const initial = await open(runtime, captured.goalId, "Which statement ignores the opening amount?", 0, { familyId: "direct-initialization" });
    expect(rows("SELECT exposure_type FROM exposure_events")).toEqual([{ exposure_type: "solution_walkthrough" }]);
    await finish(runtime, initial); runtime.close(); runtime = start();
    expect(rows("SELECT retrieval_valid FROM evidence_events")).toEqual([{ retrieval_valid: 0 }]);
    expect(rows("SELECT readiness FROM objective_projections WHERE objective_id = ?", captured.objectiveId)).toEqual([{ readiness: "exposed" }]);
    expect(rows("SELECT objective_id FROM review_cards")).toEqual([]);
    await finish(runtime, await open(runtime, captured.goalId, "A constructor receives a negative deposit but creates a positive balance. Locate the broken data flow.", 1, { familyId: "signed-initialization" }));
    await finish(runtime, await open(runtime, captured.goalId, "A copied account starts with another account's amount. Identify the owner of the stale initialization state.", 2, { familyId: "copied-account-state" }));
    expect(rows("SELECT retrieval_valid FROM evidence_events ORDER BY seq")).toEqual([{ retrieval_valid: 0 }, { retrieval_valid: 1 }, { retrieval_valid: 1 }]);
    expect(rows("SELECT readiness FROM objective_projections WHERE objective_id = ?", captured.objectiveId)).toEqual([{ readiness: "independent" }]);
    expect(rows("SELECT count(*) n FROM exposure_events")).toEqual([{ n: 1 }]);
  });

  it("does not infer distinct tasks or transfer from fresh bindings and paraphrasing", async () => {
    const runtime = start(); const captured = await capture(runtime);
    const prompts = ["Why does a fixed return ignore the opening amount?", "Why does a constant disregard the initial amount?", "Why does a literal result ignore the opening balance?"];
    for (const [index, prompt] of prompts.entries()) await finish(runtime, await open(runtime, captured.goalId, prompt, index));
    expect(rows("SELECT readiness, transfer_state FROM objective_projections WHERE objective_id = ?", captured.objectiveId))
      .toEqual([{ readiness: "guided", transfer_state: "untested" }]);
    expect(rows("SELECT count(*) n FROM review_events")).toEqual([{ n: 3 }]);
  });

  it.each(["reject", "abandon"] as const)("keeps watched exposure pending after %s before assessment", async action => {
    let runtime = start(); const captured = await capture(runtime, true);
    const first = await open(runtime, captured.goalId, "Which statement ignores the opening amount?", 0, { familyId: "initial" });
    await runtime.callTool("study_lifecycle", { profile: "learner", goalId: captured.goalId, action,
      ...(action === "reject" ? { attemptId: first.receipt.attemptId, reason: "ambiguous", defectScope: "attempt_context",
        detail: "The scenario omits a required premise.", expectedQuestionSeq: first.state.currentQuestionSeq } : { sessionId: first.state.sessionId }) });
    runtime.close(); runtime = start();
    const replacement = await open(runtime, captured.goalId, "A negative opening deposit becomes a positive balance. Identify the broken flow.", 1, { familyId: "signed-opening" });
    await finish(runtime, replacement);
    expect(rows("SELECT retrieval_valid FROM evidence_events")).toEqual([{ retrieval_valid: 0 }]);
    expect(rows("SELECT exposure_type FROM exposure_events")).toHaveLength(2);
    expect(rows("SELECT objective_id FROM review_cards")).toEqual([]);
  });

  it("keeps watched exposure pending after grading and rejecting a defective exercise while feedback is open", async () => {
    let runtime = start(); const captured = await capture(runtime, true);
    const first = await open(runtime, captured.goalId, "Which statement ignores the opening amount?", 0, { familyId: "initial-defective" });
    expect(rows("SELECT exposure_type FROM exposure_events")).toEqual([{ exposure_type: "solution_walkthrough" }]);
    await runtime.callTool("study_respond", { profile: "learner", action: "commit", attemptId: first.receipt.attemptId,
      expectedQuestionSeq: first.state.currentQuestionSeq, responseText: "The fixed return ignores the supplied input." });
    await runtime.callTool("study_assess", { profile: "learner", attemptId: first.receipt.attemptId, result: "correct",
      metCriterionIds: [criterion.id], rationale: "Graded before defect discovery.", closeIfComplete: false });
    await runtime.callTool("study_lifecycle", { profile: "learner", goalId: captured.goalId, action: "reject",
      attemptId: first.receipt.attemptId, reason: "ambiguous", defectScope: "attempt_context",
      detail: "Defective exercise rejected while feedback is open." });
    runtime.close(); runtime = start();

    const replacement = await open(runtime, captured.goalId, "A negative opening deposit becomes a positive balance. Identify the broken flow.", 1, { familyId: "signed-opening" });
    expect(rows("SELECT attempt_id, exposure_type FROM exposure_events ORDER BY seq")).toEqual([
      { attempt_id: first.receipt.attemptId, exposure_type: "solution_walkthrough" },
      { attempt_id: replacement.receipt.attemptId, exposure_type: "solution_walkthrough" },
    ]);
    await finish(runtime, replacement);
    expect(rows("SELECT retrieval_valid FROM evidence_events WHERE attempt_id = ?", replacement.receipt.attemptId)).toEqual([{ retrieval_valid: 0 }]);
    expect(rows("SELECT objective_id FROM review_cards")).toEqual([]);
    expect(rows("SELECT readiness FROM objective_projections WHERE objective_id = ?", captured.objectiveId)).toEqual([{ readiness: "exposed" }]);

    const nextClean = await open(runtime, captured.goalId, "A copied account starts with another account's amount. Identify the owner of the stale initialization state.", 2, { familyId: "copied-account-state" });
    await finish(runtime, nextClean);
    expect(rows("SELECT retrieval_valid FROM evidence_events WHERE attempt_id = ?", nextClean.receipt.attemptId)).toEqual([{ retrieval_valid: 1 }]);
    expect(rows("SELECT readiness FROM objective_projections WHERE objective_id = ?", captured.objectiveId)).toEqual([{ readiness: "guided" }]);
  });

  it("consumes watched exposure when a graded watched-fix attempt is corrected via evidence revision", async () => {
    let runtime = start(); const captured = await capture(runtime, true);
    const first = await open(runtime, captured.goalId, "Which statement ignores the opening amount?", 0, { familyId: "initial-corrected" });
    await runtime.callTool("study_respond", { profile: "learner", action: "commit", attemptId: first.receipt.attemptId,
      expectedQuestionSeq: first.state.currentQuestionSeq, responseText: "The fixed return ignores the supplied input." });
    const assessed = await runtime.callTool("study_assess", { profile: "learner", attemptId: first.receipt.attemptId, result: "incorrect",
      metCriterionIds: [], rationale: "Initial misgrade.", closeIfComplete: false });
    const [evidenceId] = (assessed.receipt as { evidenceEventIds: string[] }).evidenceEventIds;
    await runtime.callTool("study_lifecycle", { profile: "learner", goalId: captured.goalId, action: "revise",
      evidenceEventId: evidenceId, revisionAction: "invalidate", reason: "Regraded after rubric check.",
      correctedObjectiveResult: { objectiveId: captured.objectiveId, result: "correct",
        criteriaMet: [criterion.id], criteriaUnmet: [], rationale: "Corrected grade." } });
    await runtime.callTool("study_repair", { profile: "learner", goalId: captured.goalId, action: "close_feedback",
      sessionId: first.state.sessionId });
    runtime.close(); runtime = start();

    const followUp = await open(runtime, captured.goalId, "A negative opening deposit becomes a positive balance. Identify the broken flow.", 1, { familyId: "signed-opening" });
    await finish(runtime, followUp);
    expect(rows("SELECT exposure_type FROM exposure_events")).toEqual([{ exposure_type: "solution_walkthrough" }]);
    expect(rows("SELECT retrieval_valid FROM evidence_events WHERE attempt_id = ?", followUp.receipt.attemptId)).toEqual([{ retrieval_valid: 1 }]);
  });

  it("preserves known exposure when another goal already has a pending attempt", async () => {
    let runtime = start(); const captured = await capture(runtime, true);
    const secondPlan = { ...plan(), target: { mode: "existing_profile", profileId: "learner" },
      intake: { ...plan().intake, mustCover: [{ label: "Budgeting", custom: true }] } };
    const secondGoal = await runtime.callTool("study_onboard", await confirmation(runtime, secondPlan));
    const input = { ...captured.input, goalId: secondGoal.goalId };
    const preview = await runtime.callTool("study_capture", { action: "propose", ...input });
    await runtime.callTool("study_capture", { action: "confirm", ...input, confirmed: true, confirmationToken: preview.confirmationToken });
    await runtime.callTool("study_settings", { profile: "learner", goalId: secondGoal.goalId, focusObjectiveIds: [captured.objectiveId] });
    await open(runtime, captured.goalId, "Which statement ignores the opening amount?", 0, { familyId: "initial" });
    runtime.close(); runtime = start();
    const other = await open(runtime, secondGoal.goalId as string, "A negative opening deposit becomes a positive balance. Identify the broken flow.", 1, { familyId: "signed-opening" });
    await finish(runtime, other);
    expect(rows("SELECT retrieval_valid FROM evidence_events")).toEqual([{ retrieval_valid: 0 }]);
    expect(rows("SELECT exposure_type FROM exposure_events")).toHaveLength(2);
    expect(rows("SELECT id FROM attempts WHERE submitted_at IS NULL")).toHaveLength(1);
  });

  it("reprojects old readiness without changing evidence, scheduling or read-only summaries", async () => {
    const runtime = start(); const captured = await capture(runtime);
    for (let index = 0; index < 2; index++) {
      await finish(runtime, await open(runtime, captured.goalId, "Explain the fixed opening amount.", index));
    }
    const evidence = rows("SELECT * FROM evidence_events");
    const reviews = rows("SELECT * FROM review_events");
    const dbPath = join(dataDir, "profiles/learner/tutor.db");
    const raw = new Database(dbPath);
    raw.prepare("UPDATE objective_projections SET projector_version = 'v2', readiness = 'independent', transfer_state = 'demonstrated' WHERE objective_id = ?").run(captured.objectiveId);
    const topic = raw.prepare("SELECT topic_id FROM concepts WHERE id = (SELECT concept_id FROM learning_objectives WHERE id = ?)").get(captured.objectiveId) as { topic_id: string };
    raw.close();
    const readonly = new Database(dbPath, { readonly: true });
    expect(getObjectiveProjection(readonly, captured.objectiveId)?.readiness).toBe("guided");
    expect(getGoalSummary(readonly, captured.goalId).independent).toBe(0);
    expect(getTopicSummary(readonly, topic.topic_id).independent).toBe(0);
    expect((readonly.prepare("SELECT projector_version FROM objective_projections WHERE objective_id = ?").get(captured.objectiveId) as any).projector_version).toBe("v2");
    readonly.close();
    expect(rows("SELECT readiness, transfer_state, projector_version FROM objective_projections WHERE objective_id = ?", captured.objectiveId))
      .toEqual([{ readiness: "guided", transfer_state: "untested", projector_version: "v3" }]);
    expect(rows("SELECT * FROM evidence_events")).toEqual(evidence);
    expect(rows("SELECT * FROM review_events")).toEqual(reviews);
  });

  it("preserves meaningful case, operators and indentation in task surfaces", () => {
    expect(taskSurface("  x > y\r\n")).toBe(taskSurface("x > y"));
    expect(taskSurface("x > y")).not.toBe(taskSurface("x < y"));
    expect(taskSurface("Balance")).not.toBe(taskSurface("balance"));
    expect(taskSurface("if x:\n  y()\nz()")).not.toBe(taskSurface("if x:\n  y()\n  z()"));
  });

  it("requires a transfer basis and rejects a repeated surface even with a different family", async () => {
    const runtime = start(); const captured = await capture(runtime);
    const prompts = ["Explain a fixed initialization result.", "A copied account inherits a stale amount. Locate the wrong state owner."];
    for (const [index, prompt] of prompts.entries()) await finish(runtime, await open(runtime, captured.goalId, prompt, index, { familyId: `case-${index}` }));
    const rec = await recommendation(runtime, captured.goalId, 2);
    expect(rec.intent).toMatchObject({ novelty: "transfer", requiresChangedSurface: true });
    const input = { profile: "learner", goalId: captured.goalId, intentBinding: rec.intentBinding, promptText: prompts[1], criteria: [criterion] };
    await expect(runtime.callTool("study_open", input)).rejects.toMatchObject({ code: "TRANSFER_BASIS_REQUIRED" });
    await expect(runtime.callTool("study_open", { ...input, taskIdentity: { familyId: "new-name", transferBasis: "Claims a change without making one." } }))
      .rejects.toMatchObject({ code: "TASK_SURFACE_REUSED" });
    expect(rows("SELECT id FROM attempts")).toHaveLength(2);
    const opened = await runtime.callTool("study_open", { ...input, promptText: "Two services initialize accounts from a shared stale cache. Identify the violated ownership boundary.",
      taskIdentity: { familyId: "distributed-initialization", transferBasis: "The state crosses service and cache boundaries rather than a local constructor." } });
    await finish(runtime, opened);
    expect(rows("SELECT transfer_state FROM objective_projections WHERE objective_id = ?", captured.objectiveId)).toEqual([{ transfer_state: "demonstrated" }]);
  });

  it("applies the configured capture byte budget during both proposal and confirmation", async () => {
    const runtime = start(); const learner = await runtime.callTool("study_onboard", await confirmation(runtime));
    const input = { profile: "learner", goalId: learner.goalId, repo: "Mercury", path: "src/balance.ts", title: "Budget", problem: "Explain initialization." };
    const proposed = await runtime.callTool("study_capture", { action: "propose", ...input }); runtime.close();
    const limited = start({ env: { LEARNING_OS_MAX_SOURCE_BYTES: "8" } });
    await expect(limited.callTool("study_capture", { action: "propose", ...input })).rejects.toMatchObject({ code: "SOURCE_LIMIT_EXCEEDED" });
    await expect(limited.callTool("study_capture", { action: "confirm", ...input, confirmationToken: proposed.confirmationToken, confirmed: true }))
      .rejects.toMatchObject({ code: "STALE_CAPTURE" });
    expect(rows("SELECT id FROM concepts WHERE source = 'repository'")).toEqual([]);
  });

  it("rejects confirmed prerequisite conflicts without changing existing goals or evidence", async () => {
    const runtime = start(); await runtime.callTool("study_onboard", await confirmation(runtime));
    const before = rows("SELECT id FROM goals");
    const input = { ...plan(), target: { mode: "existing_profile", profileId: "learner" },
      intake: { ...plan().intake, mustCover: [{ label: "Opportunity cost", custom: true }, { label: "Foundations", custom: true }] } };
    const preview = await runtime.callTool("study_onboard", { action: "propose", ...input });
    const missingConcepts = (preview.missingConcepts as any[]).map(concept => concept.conceptId === "opportunity-cost" ? { ...concept, prerequisites: ["foundations"] } : concept);
    const modified = await confirmation(runtime, { ...input, missingConcepts });
    await expect(runtime.callTool("study_onboard", modified)).rejects.toThrow(/Existing concept metadata conflicts/);
    expect(rows("SELECT id FROM goals")).toEqual(before);
    expect(rows("SELECT prerequisites FROM concepts WHERE id = 'opportunity-cost'")).toEqual([{ prerequisites: "[]" }]);
    expect(rows("SELECT id FROM concepts WHERE id = 'foundations'")).toEqual([]);
  });

  it("keeps filename hints separate from requests for private sources in either order", async () => {
    for (const names of [["Mercury", "Ledger"], ["Ledger", "Mercury"]]) {
      const repos = Object.fromEntries(names.map(name => [name, reposConfig.repos.Mercury!]));
      const runtime = start({ reposConfig: { repos } });
      for (const question of ["Ledger balance?", "Explain Mercury balance.", "Explain the balance in Mercury."]) {
        const result = await runtime.callTool("teach_topic", { question });
        expect(result).toMatchObject({ mode: "ad_hoc_topic" });
        expect(result).not.toHaveProperty("recommendedArgs");
      }
      for (const question of ["Explain balance in the Ledger repository. No quiz.", "Explain Ledger src/balance.ts"]) {
        const redirect = await runtime.callTool("teach_topic", { question, pace: "slow", questioning: "none" });
        expect(redirect).toMatchObject({ mode: "redirect_to_codebase", recommendedArgs: { repo: "Ledger", pace: "slow", questioning: "none" } });
        expect(await runtime.callTool("teach_codebase", redirect.recommendedArgs)).toMatchObject({
          status: "ok", excerpts: [expect.objectContaining({ content: expect.stringContaining("return 42") })],
        });
      }
      runtime.close();
    }
  });

  it.each([
    "Explain Mercury balance. No repo.",
    "Explain the balance in Mercury. No code.",
    "Explain Mercury's API. No repository access please.",
    "Explain Mercury src/balance.ts. Do not read any files.",
    "Explain Mercury's renderer. Don’t use its code.",
    "Explain Mercury's opening balance without using a repository.",
    "Do not use the Mercury repository. Explain the planet.",
    "Explain Mercury source code, but do not access the repository.",
  ])("respects source exclusion: %s", async question => {
    const runtime = start();
    expect(await runtime.callTool("teach_topic", { question })).toMatchObject({ mode: "ad_hoc_topic", persistence: "none" });
    await expect(runtime.callTool("teach_codebase", { repo: "Mercury", question })).rejects.toMatchObject({ code: "SOURCE_EXCLUDED" });
    await expect(runtime.callTool("teach_codebase", { repo: "Mercury", question, focusPath: "src/balance.ts" }))
      .rejects.toMatchObject({ code: "SOURCE_EXCLUDED" });
    expect(existsSync(dataDir)).toBe(false);
    expect(await runtime.callTool("teach_codebase", { repo: "Mercury", question: "Explain balance.", focusPath: "src/balance.ts" })).toMatchObject({ status: "ok" });
  });

  it("resumes its own unpublished profile after a process dies before goal insertion", async () => {
    const runtime = start(); const confirmed = await confirmation(runtime); runtime.close();
    const script = join(root, "provision-crash.mjs");
    writeFileSync(script, `import {createRequire} from 'node:module'; const require=createRequire(${JSON.stringify(join(project, "package.json"))});
const Database=require('better-sqlite3'); const original=Database.prototype.prepare;
Database.prototype.prepare=function(sql,...args){if(/INSERT INTO goals\\s*\\(/.test(sql))process.kill(process.pid,'SIGKILL');return original.call(this,sql,...args);};
const {createLearningOsRuntime}=await import(${JSON.stringify(pathToFileURL(join(project, "src/runtime.ts")).href)});
const r=createLearningOsRuntime(${JSON.stringify({ dataDir, knowledgeRoot, reposConfig, env: {}, coreRevision: "oracle-fixes" })});
await r.callTool('study_onboard',${JSON.stringify(confirmed)});`);
    const child = spawnSync(process.execPath, ["--import", "tsx", script], { cwd: project, encoding: "utf8" });
    expect(child.signal, child.stderr).toBe("SIGKILL");
    expect(listProfiles({ dataDir })).toEqual([]);
    const recovered = start();
    expect(await recovered.callTool("study_onboard", confirmed)).toMatchObject({ status: "provisioned", selectedProfile: "learner" });
    expect(rows("SELECT id FROM goals")).toHaveLength(1);
    expect(listProfiles({ dataDir })).toHaveLength(1);
    expect(getActiveProfile({ dataDir })?.id).toBe("learner");
  });

  it("replays a registry publication failure with its complete goal and intended selection", async () => {
    const runtime = start(); const confirmed = await confirmation(runtime); runtime.close();
    const script = join(root, "publication-fault.mjs");
    writeFileSync(script, `import fs from 'node:fs'; import {syncBuiltinESMExports} from 'node:module'; const original=fs.fsyncSync;
fs.fsyncSync=function(fd){if(fs.readlinkSync('/proc/self/fd/'+fd)===${JSON.stringify(join(dataDir, "profiles"))}&&fs.existsSync(${JSON.stringify(join(dataDir, "profiles/registry.json"))}))throw Object.assign(Error('Synthetic registry sync failure'),{code:'EIO'});return original(fd);};syncBuiltinESMExports();
const {createLearningOsRuntime}=await import(${JSON.stringify(pathToFileURL(join(project, "src/runtime.ts")).href)});
const r=createLearningOsRuntime(${JSON.stringify({ dataDir, knowledgeRoot, reposConfig, env: {}, coreRevision: "oracle-fixes" })});
try{await r.callTool('study_onboard',${JSON.stringify(confirmed)});}catch(e){console.log(e.code);}finally{r.close();}`);
    const child = spawnSync(process.execPath, ["--import", "tsx", script], { cwd: project, encoding: "utf8" });
    expect(child.status, child.stderr).toBe(0); expect(child.stdout).toContain("EIO");
    expect(rows("SELECT id FROM goals")).toHaveLength(1);
    expect(await start().callTool("study_onboard", confirmed)).toMatchObject({ alreadyApplied: true, selectedProfile: "learner" });
  });

  it("blocks closed and non-owning runtime handles from mutating profile selection (F4)", async () => {
    const first = start();
    await first.callTool("study_onboard", await confirmation(first, {
      ...plan(),
      target: { mode: "create_profile", id: "alpha", displayName: "Alpha" },
    }));
    await first.callTool("study_onboard", await confirmation(first, {
      ...plan(),
      target: { mode: "create_profile", id: "beta", displayName: "Beta" },
    }));
    await first.callTool("study_profile", { action: "select", profile: "alpha" });
    const registryPath = join(dataDir, "profiles", "registry.json");
    const registryBefore = readFileSync(registryPath);
    first.close();

    const owner = start();
    expect(() => first.profiles.select({ profile: "beta" })).toThrowError(expect.objectContaining({ code: "RUNTIME_CLOSED" }));
    expect(() => first.profiles.list()).toThrowError(expect.objectContaining({ code: "RUNTIME_CLOSED" }));
    expect(() => first.profiles.current()).toThrowError(expect.objectContaining({ code: "RUNTIME_CLOSED" }));
    expect(() => first.profiles.goals({ profile: "alpha" })).toThrowError(expect.objectContaining({ code: "RUNTIME_CLOSED" }));
    expect(readFileSync(registryPath)).toEqual(registryBefore);
    expect(await owner.callTool("study_profile", { action: "current" })).toMatchObject({ activeProfile: { id: "alpha" } });

    const deferred = start({ deferTrackedStartup: true });
    expect(() => deferred.profiles.select({ profile: "beta" })).toThrowError(expect.objectContaining({ code: "INTENT_STORE_LOCKED" }));
    expect(readFileSync(registryPath)).toEqual(registryBefore);
    expect(getActiveProfile({ dataDir })?.id).toBe("alpha");
  });

  it.each([false, true])("recovers interrupted selection unless superseded by a deliberate choice (F5, superseded=%s)", async superseded => {
    const setup = start();
    await setup.callTool("study_onboard", await confirmation(setup, {
      ...plan(),
      target: { mode: "create_profile", id: "alpha", displayName: "Alpha" },
    }));
    await setup.callTool("study_onboard", await confirmation(setup, {
      ...plan(),
      target: { mode: "create_profile", id: "beta", displayName: "Beta" },
    }));
    await setup.callTool("study_profile", { action: "select", profile: "beta" });

    const existingPlan = {
      topic: "Monetary Policy",
      now,
      target: { mode: "existing_profile", profileId: "alpha" },
      intake: {
        targetOutcome: "Explain inflation and interest rates",
        purpose: "long_term_mastery",
        availability: { minutesPerDay: 20, daysPerWeek: 3 },
        mustCover: [{ label: "Inflation", custom: true }],
      },
    };
    const confirmed = { ...(await confirmation(setup, existingPlan)), selectProfile: true };
    setup.close();

    const registryPath = join(dataDir, "profiles", "registry.json");
    const script = join(root, "existing-selection-fault.mjs");
    writeFileSync(script, `import fs from 'node:fs'; import {syncBuiltinESMExports} from 'node:module'; const original=fs.renameSync;
fs.renameSync=function(from,to){if(to===${JSON.stringify(registryPath)})throw Object.assign(Error('Synthetic registry rename failure'),{code:'EIO'});return original(from,to);};syncBuiltinESMExports();
const {createLearningOsRuntime}=await import(${JSON.stringify(pathToFileURL(join(project, "src/runtime.ts")).href)});
const r=createLearningOsRuntime(${JSON.stringify({ dataDir, knowledgeRoot, reposConfig, env: {}, coreRevision: "oracle-fixes" })});
try{await r.callTool('study_onboard',${JSON.stringify(confirmed)});}catch(e){console.log(e.code);}finally{r.close();}`);
    const child = spawnSync(process.execPath, ["--import", "tsx", script], { cwd: project, encoding: "utf8" });
    expect(child.status, child.stderr).toBe(0);
    expect(child.stdout).toContain("EIO");
    expect(getActiveProfile({ dataDir })?.id).toBe("beta");
    await expect(backupLearnerStore(join(root, "blocked-backup"), { dataDir })).rejects.toThrow(/incomplete/i);

    const recovered = start();
    if (superseded) {
      await recovered.callTool("study_profile", { action: "select", profile: "beta" });
    }
    const replayed = await recovered.callTool("study_onboard", confirmed);
    expect(replayed).toMatchObject({ status: "provisioned", alreadyApplied: true, selectedProfile: superseded ? "beta" : "alpha" });
    expect(getActiveProfile({ dataDir })?.id).toBe(superseded ? "beta" : "alpha");
    const alphaDb = openProfileDatabase("alpha", { dataDir });
    try {
      expect(alphaDb.prepare("SELECT id FROM goals").all()).toHaveLength(2);
    } finally {
      alphaDb.close();
    }

    // A later deliberate switch must not be overwritten when the old confirmation is replayed again.
    await recovered.callTool("study_profile", { action: "select", profile: "beta" });
    expect(getActiveProfile({ dataDir })?.id).toBe("beta");
    const laterReplay = await recovered.callTool("study_onboard", confirmed);
    expect(laterReplay).toMatchObject({ status: "provisioned", alreadyApplied: true, selectedProfile: "beta" });
    expect(getActiveProfile({ dataDir })?.id).toBe("beta");
    recovered.close();
    await expect(backupLearnerStore(join(root, "clean-backup"), { dataDir })).resolves.toMatchObject({
      manifest: { version: 1 },
    });
  });

  it("aligns advertised per-action JSON Schemas with executable validation across multi-action tools (F6)", async () => {
    const runtime = start();
    const tools = runtime.getTools();
    for (const tool of tools) {
      expect(tool.inputSchema.type, tool.name).toBe("object");
      expect(tool.inputSchema.additionalProperties, tool.name).toBe(false);
    }
    const branchOf = (toolName: string, key: "action" | "kind", val: string) => {
      const schema = tools.find((t) => t.name === toolName)!.inputSchema as {
        oneOf?: Array<{ properties: Record<string, unknown>; required?: string[]; additionalProperties?: boolean }>;
      };
      expect(Array.isArray(schema.oneOf), toolName).toBe(true);
      const branch = schema.oneOf!.find((b) => (b.properties[key] as { const?: string })?.const === val);
      expect(branch, `${toolName}:${val}`).toBeDefined();
      return branch!;
    };

    expect(branchOf("study_profile", "action", "select").required).toEqual(["profile"]);
    expect(branchOf("study_profile", "action", "list").properties).not.toHaveProperty("profile");
    expect(branchOf("study_capture", "action", "list_repos").properties).not.toHaveProperty("profile");
    expect(branchOf("study_capture", "action", "propose").required).toEqual(
      expect.arrayContaining(["repo", "path", "title", "problem"]),
    );
    expect(branchOf("study_capture", "action", "propose").required).not.toContain("watchedFix");
    expect(branchOf("study_respond", "action", "commit").required).toEqual(["responseText"]);
    expect(branchOf("study_respond", "action", "commit").properties).not.toHaveProperty("followUpQuestion");
    expect(branchOf("study_assist", "kind", "hint").required).toEqual(["level"]);
    expect(branchOf("study_repair", "action", "repair").required).toEqual(["attemptId", "explanation"]);
    expect(branchOf("study_lifecycle", "action", "reject").required).toEqual(
      expect.arrayContaining(["attemptId", "reason", "defectScope", "detail"]),
    );
    expect(branchOf("study_notes", "action", "evidence_receipt").required).toEqual(["objectiveId"]);

    const invalidCases: Array<[string, Record<string, unknown>]> = [
      ["study_profile", { action: "select" }],
      ["study_profile", { action: "list", profile: "learner" }],
      ["study_capture", { action: "propose" }],
      ["study_capture", { action: "list_repos", profile: "learner" }],
      ["study_respond", { action: "commit", attemptId: 1, expectedQuestionSeq: 1 }],
      ["study_respond", { action: "commit", attemptId: 1, expectedQuestionSeq: 1, responseText: "ok", followUpQuestion: "extra" }],
      ["study_assist", { kind: "hint", attemptId: 1 }],
      ["study_repair", { action: "repair", attemptId: 1 }],
      ["study_lifecycle", { action: "reject", attemptId: 1 }],
      ["study_notes", { action: "evidence_receipt" }],
    ];
    for (const [name, args] of invalidCases) {
      const resp = await handleJsonRpcMessage({
        jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args },
      }, runtime);
      const payload = JSON.parse(((resp?.result as { content: Array<{ text: string }> }).content[0]!).text);
      expect(resp?.result, `${name}:${JSON.stringify(args)}`).toMatchObject({ isError: true });
      expect(payload.code, `${name}:${JSON.stringify(args)}`).toBe("INVALID_ARGUMENT");
    }
  });

  it("rejects case-colliding repository identifiers consistently at config load and lookup (F9)", async () => {
    const entry = reposConfig.repos.Mercury!;
    for (const colliding of [
      { repos: { mercury: entry, Mercury: entry } },
      { repos: { Mercury: entry, mercury: entry } },
    ]) {
      const configPath = join(root, `repos-${Object.keys(colliding.repos).join("-")}.json`);
      writeFileSync(configPath, JSON.stringify(colliding));
      expect(() => loadReposConfig(configPath)).toThrowError(expect.objectContaining({ code: "INVALID_CONFIG" }));
      expect(() => createReposConfigReader({ reposConfig: colliding })).toThrowError(expect.objectContaining({ code: "INVALID_CONFIG" }));
      expect(() => start({ reposConfig: colliding })).toThrowError(expect.objectContaining({ code: "INVALID_CONFIG" }));

      for (const query of ["mercury", "Mercury", "MERCURY"]) {
        expect(await readPinnedBlobExcerpt({ reposConfig: colliding, repo: query, path: "src/balance.ts" }))
          .toMatchObject({ status: "error", code: "AMBIGUOUS_REPO" });
        expect(await retrieveCodebaseExcerpts({ reposConfig: colliding, repo: query, focusPath: "src/balance.ts", question: "Explain balance." }))
          .toMatchObject({ status: "needs_source", reason: expect.stringMatching(/more than one repository/i) });
      }
    }

    // Unique registration preserves case-insensitive lookup.
    expect(await retrieveCodebaseExcerpts({ reposConfig, repo: "mercury", focusPath: "src/balance.ts", question: "Explain balance." }))
      .toMatchObject({ status: "ok", repo: "Mercury" });
  });

  it("surfaces consent, watchedFix, verbatim/observation, and Feynman clarify guidance without initialize instructions", async () => {
    const runtime = start();
    const tools = Object.fromEntries(runtime.getTools().map((tool) => [tool.name, tool.description]));
    expect(tools.study_onboard).toMatch(/explicit learner approval/i);
    expect(tools.study_capture).toMatch(/watchedFix=true/i);
    expect(tools.study_capture).toMatch(/approval/i);
    expect(tools.study_respond).toMatch(/verbatim/i);
    expect(tools.study_respond).toMatch(/Feynman/i);
    expect(tools.study_assess).toMatch(/claimObservations/i);
    expect(teachingContractVersion).toBe("1.4.1");

    const onboardPreview = await runtime.callTool("study_onboard", { action: "propose", ...plan() });
    expect(onboardPreview.confirmationGuidance).toMatch(/explicit learner approval/i);
    const learner = await runtime.callTool("study_onboard", await confirmation(runtime));

    const capturePreview = await runtime.callTool("study_capture", {
      action: "propose",
      profile: "learner",
      goalId: learner.goalId,
      repo: "Mercury",
      path: "src/balance.ts",
      title: "Opening balance",
      problem: "Explain why opening parameter is ignored.",
    });
    expect(capturePreview.confirmationGuidance).toMatch(/explicit learner approval/i);
    expect(capturePreview.confirmationGuidance).toMatch(/watchedFix=true/i);

    const opened = await open(runtime, learner.goalId as string, "Explain opportunity cost.", 0, { familyId: "opp-cost" });
    expect((opened.teachingGuidance as { situations: string[] }).situations).not.toContain("feynman_clarify");
    const clarified = await runtime.callTool("study_respond", {
      profile: "learner",
      goalId: learner.goalId,
      action: "clarify",
      attemptId: opened.receipt.attemptId,
      expectedQuestionSeq: opened.state.currentQuestionSeq,
      responseText: "It is what you give up.",
      followUpQuestion: "Specifically which alternative determines the cost?",
    });
    expect(clarified.teachingDecision).toBeDefined();
    expect((clarified.teachingGuidance as { situations: string[] }).situations).toContain("feynman_clarify");
  });
});
