import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLearningOsRuntime, type LearningOsRuntime } from "../src/runtime.js";
import { getActiveProfile, listProfiles, openProfileDatabase } from "../src/profile/index.js";
import { getGoalSummary, getTopicSummary } from "../src/state.js";
import { getObjectiveProjection } from "../src/kernel/foundation.js";
import { taskSurface } from "../src/kernel/task-identity.js";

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
});
