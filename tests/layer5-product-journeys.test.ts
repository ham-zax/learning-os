import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PublicToolName } from "../src/mcp/catalog.js";
import { handleJsonRpcMessage } from "../src/mcp-server.js";
import type { OnboardingProposeInput } from "../src/operations/onboarding.js";
import { listRegisteredRepositories, registerRepository, removeRegisteredRepository, updateRepositoryRevision } from "../src/operations/repo-registry.js";
import type { TrackedSessionState } from "../src/operations/tracked-projection.js";
import { createLearningOsRuntime, type LearningOsRuntime } from "../src/runtime.js";

const now = "2026-12-11T08:45:00.000Z";
const exec = promisify(execFile);
const criterion = { id: "mechanism", description: "PRIVATE_RUBRIC: identifies the mechanism and its result." };
const elasticityAnswer = "Demand elasticity is the percentage change in quantity demanded divided by the percentage change in price.";
const sourcePath = "src/ledger.ts";
const alternatePath = "src/money.ts";
const privatePath = "src/internal.ts";
const secretPath = ".env";
const captureInput = {
  repo: "alpha", path: sourcePath, startLine: 1, endLine: 2,
  title: "Ledger starting balance", problem: "Find which statement determines the starting balance.",
};

type Args = Record<string, unknown>;
type Scope = { profile?: string; goalId?: string };
type Episode = Scope & { sessionId: number; attemptId: number; questionSeq: number };

let root: string;
let dataDir: string;
let knowledgeRoot: string;
let configPath: string;
let runtime: LearningOsRuntime | undefined;
let startupFiles: Record<string, string>;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "los-layer5-"));
  dataDir = join(root, "store");
  knowledgeRoot = join(root, "knowledge");
  configPath = join(root, "operator", "repos.json");
  mkdirSync(knowledgeRoot);
});

afterEach(() => {
  try {
    runtime?.close();
  } finally {
    runtime = undefined;
    vi.useRealTimers();
    rmSync(root, { recursive: true, force: true });
  }
});

function start(defaultProfile?: string) {
  runtime?.close();
  runtime = createLearningOsRuntime({
    dataDir, knowledgeRoot, reposConfigPath: configPath, defaultProfile, env: {}, coreRevision: "layer5-product-test",
  });
  startupFiles = snapshot();
  return runtime;
}

function call(tool: PublicToolName, args: Args = {}) {
  if (!runtime) throw new Error("Start the runtime before calling a tool.");
  return runtime.callTool(tool, args);
}

function studyPlan(displayName = "Economics learner", topic = "Economics", concepts = ["Price elasticity"]): OnboardingProposeInput {
  return {
    target: { mode: "create_profile", displayName },
    topic,
    now,
    intake: {
      targetOutcome: `Explain ${topic} fundamentals`,
      purpose: "long_term_mastery",
      deadlineAt: null,
      availability: { minutesPerDay: 20, daysPerWeek: 3 },
      mustCover: concepts.map(label => ({ label, custom: true })),
    },
  };
}

async function proposal(input: OnboardingProposeInput) {
  const preview = await call("study_onboard", { action: "propose", ...input });
  expect(preview).toMatchObject({
    status: "ready_for_confirmation", confirmationToken: expect.stringMatching(/^[a-f0-9]{64}$/),
    target: expect.any(Object), planningNow: now,
  });
  return {
    action: "confirm", confirmed: true, confirmedAt: now,
    intake: input.intake, topic: input.topic, target: preview.target,
    planningNow: preview.planningNow, missingConcepts: preview.missingConcepts,
    confirmationToken: preview.confirmationToken,
  };
}

async function onboard(input: OnboardingProposeInput) {
  const result = await call("study_onboard", await proposal(input));
  expect(result).toMatchObject({ status: "provisioned", alreadyApplied: false, activatedObjectives: expect.any(Array) });
  const { profile, goalId } = result as { profile: { id: string }; goalId: string };
  return { profile: profile.id, goalId };
}

function snapshot(dir = dataDir): Record<string, string> {
  if (!existsSync(dir)) return {};
  const files = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && !entry.name.endsWith(".db-shm"));
  return Object.fromEntries(files.flatMap(entry => {
    const path = join(entry.parentPath, entry.name);
    const bytes = readFileSync(path);
    // SQLite can create an empty WAL during a read. Include any WAL with records.
    if (entry.name.endsWith(".db-wal") && bytes.length === 0) return [];
    return [[path, createHash("sha256").update(bytes).digest("hex")]];
  }));
}

function expectEmptyStore() {
  // Compare each operation with runtime startup. The separate zero-file test
  // checks that startup itself leaves an unused store empty.
  expect(snapshot()).toEqual(startupFiles);
  expect(existsSync(join(dataDir, "profiles"))).toBe(false);
  expect(existsSync(join(dataDir, "intent-bindings.json"))).toBe(false);
}

function database<T>(profile: string, read: (db: Database.Database) => T): T {
  const db = new Database(join(dataDir, "profiles", profile, "tutor.db"), { readonly: true, fileMustExist: true });
  try {
    return read(db);
  } finally {
    db.close();
  }
}

function evidence(profile: string) {
  return database(profile, db => db.prepare(
    "SELECT id, objective_id, attempt_id, task_id, result, retrieval_valid, performed_at FROM evidence_events ORDER BY seq",
  ).all() as Array<{
    id: string; objective_id: string; attempt_id: number; task_id: string;
    result: string; retrieval_valid: number; performed_at: string;
  }>);
}

function cards(profile: string) {
  return database(profile, db => db.prepare(
    "SELECT objective_id, last_rating, due_at, source_review_seq FROM review_cards ORDER BY objective_id",
  ).all());
}

function phase<P extends TrackedSessionState["phase"]>(output: Args, expected: P) {
  const state = output.state as TrackedSessionState;
  expect(state?.phase).toBe(expected);
  return state as Extract<TrackedSessionState, { phase: P }>;
}

function resume(scope: Scope = {}, options: Args = {}) {
  return call("study_resume", {
    ...scope, oneEpisode: true, deliveryContext: "practice", autoOpenCalibrated: false, ...options,
  });
}

async function open(scope: Scope, prompt: string, taskIdentity?: { familyId: string; transferBasis?: string }) {
  const recommendation = phase(await resume(scope), "recommendation");
  const output = await call("study_open", {
    ...scope, intentBinding: recommendation.intentBinding, promptText: prompt, criteria: [criterion], taskIdentity,
  });
  const state = phase(output, "awaiting_response");
  expect(state.prompt.question).toBe(prompt);
  expect(state.currentQuestionSeq).toEqual(expect.any(Number));
  expect(JSON.stringify(output)).not.toContain(criterion.description);
  expect(JSON.stringify(output)).not.toContain('"criteria"');
  return {
    ...scope, sessionId: state.sessionId, attemptId: state.attemptId, questionSeq: state.currentQuestionSeq!,
    objectiveId: recommendation.intent.objectiveId, conceptId: recommendation.intent.conceptId,
  };
}

function commit({ profile, goalId, attemptId, questionSeq }: Episode, responseText: string) {
  return call("study_respond", { profile, goalId, action: "commit", attemptId, expectedQuestionSeq: questionSeq, responseText });
}

function assessment({ profile, goalId, attemptId }: Episode, closeIfComplete = true) {
  return {
    profile, goalId, attemptId, result: "correct", closeIfComplete,
    metCriterionIds: [criterion.id], rationale: "The answer identifies the mechanism and its result.",
  };
}

async function finish(episode: Episode, answer: string) {
  expect(phase(await commit(episode, answer), "awaiting_assessment")).toMatchObject({ submittedResponse: answer });
  const assessed = await call("study_assess", assessment(episode));
  phase(assessed, "completion");
  return assessed;
}

function assist({ profile, goalId, attemptId }: Episode, explanation: string, exposureType: string) {
  return call("study_assist", {
    profile, goalId, attemptId, kind: "teach_first", requestText: "Please explain the mechanism first.",
    explanation, exposureType,
  });
}

async function git(repoPath: string, ...args: string[]) {
  const { stdout } = await exec("git", args, {
    cwd: repoPath, encoding: "utf8", timeout: 5000,
    env: {
      PATH: process.env.PATH, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Layer 5 fixture", GIT_AUTHOR_EMAIL: "fixture@example.test", GIT_AUTHOR_DATE: now,
      GIT_COMMITTER_NAME: "Layer 5 fixture", GIT_COMMITTER_EMAIL: "fixture@example.test", GIT_COMMITTER_DATE: now,
    },
  });
  return stdout.trim();
}

async function commitRepo(repoPath: string) {
  await git(repoPath, "add", ".");
  await git(repoPath, "-c", "commit.gpgsign=false", "commit", "-qm", "Synthetic ledger");
  return git(repoPath, "rev-parse", "HEAD");
}

function ledger(marker: string, balance: number) {
  return `export function ${marker}() {\n  return ${balance};\n}\n`;
}

async function repository(name = "alpha") {
  const repoPath = join(root, name);
  mkdirSync(join(repoPath, dirname(sourcePath)), { recursive: true });
  await git(repoPath, "init", "-q", "-b", "main", "--object-format=sha1");
  const marker = `PINNED_${name.toUpperCase()}_LEDGER`;
  writeFileSync(join(repoPath, sourcePath), ledger(marker, 42));
  writeFileSync(join(repoPath, alternatePath), "export const currency = 'USD';\n");
  writeFileSync(join(repoPath, privatePath), "export const PRIVATE_LEDGER = 50;\n");
  writeFileSync(join(repoPath, secretPath), "SYNTHETIC_SECRET=fixture-only-value\n");
  const commit = await commitRepo(repoPath);
  return { configPath, dataDir, name, repoPath, commit, allowedPaths: [sourcePath], entryPoints: [sourcePath], marker };
}

async function captureProposal(args: Args = captureInput) {
  const preview = await call("study_capture", { action: "propose", ...args });
  expect(preview).toMatchObject({
    status: "ready_for_confirmation", confirmationRequired: true, confirmationToken: expect.any(String),
  });
  return { ...args, action: "confirm", confirmationToken: preview.confirmationToken, confirmed: true };
}

describe("Layer 5 product journeys", () => {
  it("creates zero files in the learner store for explanation-only use", async () => {
    expect(snapshot()).toEqual({});
    const explanationRuntime = start();
    expect.soft(Object.keys(snapshot()).map(path => path.replace(dataDir + "/", "")), "after runtime startup").toEqual([]);
    expect(await call("teach_topic", { question: "Why does the Moon have phases?" })).toMatchObject({
      tracked: false, persistence: "none",
    });
    explanationRuntime.close();
    expect(Object.keys(snapshot()).map(path => path.replace(dataDir + "/", "")), "after runtime close").toEqual([]);
  });

  it("explains without a store, confirms a revised first goal, and retains a completed episode", async () => {
    start();
    expectEmptyStore();
    expect(await call("teach_topic", { question: "Why does the Moon have phases?" })).toMatchObject({
      mode: "ad_hoc_topic", tracked: false, persistence: "none",
    });
    expectEmptyStore();

    const recovery = {
      code: "NO_PROFILES",
      suggestedActions: [{ tool: "study_onboard" }, { tool: "teach_topic" }],
    };
    expect(await call("study_profile", { action: "current" })).toMatchObject({
      status: "no_profiles", activeProfile: null, goals: [], recovery,
    });
    expect(await call("study_profile", { action: "list" })).toMatchObject({
      status: "empty", activeProfileId: null, profiles: [], recovery,
    });
    await expect(resume()).rejects.toMatchObject({
      code: "NO_PROFILES", retryable: false, details: { availableProfiles: [], recovery: expect.stringContaining("study_onboard") },
    });
    expectEmptyStore();

    const collecting = await call("study_onboard", { action: "propose", intake: {}, now });
    expect(collecting).toMatchObject({ status: "collecting", proposal: { unresolvedQuestions: expect.arrayContaining([
      expect.objectContaining({ code: "target_outcome", blocking: true }),
    ]) } });
    expect(collecting).not.toHaveProperty("confirmationToken");
    expectEmptyStore();

    const initial = await proposal(studyPlan("First learner", "Economics", ["Supply and demand"]));
    const revised = await proposal(studyPlan("First learner"));
    expect(revised.confirmationToken).not.toBe(initial.confirmationToken);
    await expect(call("study_onboard", { ...revised, confirmationToken: initial.confirmationToken }))
      .rejects.toMatchObject({ code: "STALE_PROPOSAL" });
    expectEmptyStore();

    const result = await call("study_onboard", revised);
    expect(result).toMatchObject({ status: "provisioned", profile: { id: "first-learner" }, selectedProfile: "first-learner" });
    const profile = "first-learner";
    const goalId = result.goalId as string;
    expect(await call("study_profile", { action: "current" })).toMatchObject({
      activeProfile: { id: profile }, recommendedGoalId: goalId, goals: [{ goalId }],
    });
    const episode = await open({}, "How do you calculate demand elasticity?");
    expect(episode.conceptId).toBe("price-elasticity");
    phase(await commit(episode, elasticityAnswer), "awaiting_assessment");
    const assessed = await call("study_assess", assessment(episode, false));
    expect(phase(assessed, "completion")).toMatchObject({ feedbackClosed: false });
    expect(await call("study_assess", assessment(episode))).toMatchObject({
      receipt: { replayed: true, feedbackClosed: false }, state: { feedbackClosed: false },
    });
    expect(phase(await call("study_repair", {
      action: "close_feedback", sessionId: episode.sessionId,
    }), "completion")).toMatchObject({ feedbackClosed: true });

    const saved = evidence(profile);
    expect(saved).toMatchObject([{ attempt_id: episode.attemptId, result: "correct", retrieval_valid: 1 }]);
    expect(cards(profile)).toHaveLength(1);
    start();
    expect(await call("study_status")).toMatchObject({
      profile, activeProfileId: profile, goal: { id: goalId, totalActiveObjectives: 1 }, openSessions: [],
    });
    expect(evidence(profile)).toEqual(saved);
    expect(database(profile, db => db.prepare("SELECT response_text FROM attempts WHERE id = ?").get(episode.attemptId)))
      .toEqual({ response_text: elasticityAnswer });
    expect(cards(profile)).toHaveLength(1);
  });

  it("studies unpackaged Economics and distinguishes assisted evidence from later unaided review", async () => {
    start();
    const input = studyPlan();
    const { profile, goalId } = await onboard({
      ...input, intake: { ...input.intake, strengths: [{ label: "Price elasticity", custom: true }] },
    });
    expect(evidence(profile)).toEqual([]);
    expect(cards(profile)).toEqual([]);
    expect(await call("study_status", { goalId })).toMatchObject({ goal: { byReadiness: { unknown: 1, independent: 0 } } });

    const scope = { profile, goalId };
    const episode = await open(scope, "What does price elasticity of demand measure?");
    expect(episode.conceptId).toBe("price-elasticity");
    const explanation = await assist(episode, elasticityAnswer, "explanation_shown");
    expect(explanation.receipt).toMatchObject({
      saved: true, exposureType: "explanation_shown",
      exposureReceipts: [expect.objectContaining({ attemptId: episode.attemptId, exposureType: "explanation_shown" })],
    });
    expect(phase(explanation, "awaiting_response"))
      .toMatchObject({ attemptId: episode.attemptId, currentQuestionSeq: episode.questionSeq });
    expect(evidence(profile)).toEqual([]);
    expect(cards(profile)).toEqual([]);
    expect(phase(await commit(episode, elasticityAnswer), "awaiting_assessment")).toMatchObject({
      submittedResponse: elasticityAnswer, criteria: [expect.objectContaining(criterion)],
    });

    const request = assessment(episode);
    const result = await call("study_assess", request);
    phase(result, "completion");
    const saved = evidence(profile);
    expect(saved).toMatchObject([{ attempt_id: episode.attemptId, result: "correct", retrieval_valid: 0 }]);
    expect(result.receipt).toMatchObject({ replayed: false, evidenceEventIds: [saved[0]!.id] });
    const beforeReplay = snapshot();
    const replay = await call("study_assess", request);
    phase(replay, "completion");
    expect(replay.receipt).toMatchObject({ replayed: true, evidenceEventIds: [saved[0]!.id] });
    expect(snapshot()).toEqual(beforeReplay);
    expect(cards(profile)).toEqual([]);
    expect(await call("study_status", scope)).toMatchObject({ goal: { byReadiness: { independent: 0 } } });

    const unaided = await open(scope, "Price rises 10% and demand falls 20%. What is the elasticity?");
    await finish(unaided, "Elasticity is -2 because -20% divided by 10% is -2.");
    expect(evidence(profile)).toMatchObject([
      saved[0], { attempt_id: unaided.attemptId, result: "correct", retrieval_valid: 1 },
    ]);
    expect(cards(profile)).toEqual([expect.objectContaining({ objective_id: episode.objectiveId, last_rating: "Good", due_at: expect.any(String) })]);
    const beforeProgress = snapshot();
    const progress = await call("study_status", { ...scope, view: "progress" });
    expect(progress).toMatchObject({ profile, progress: { id: goalId, objectives: [{
      id: episode.objectiveId, assistance: { assistedOrHinted: 1, cleanIndependentCorrect: 1 },
      delayedRetention: "untested", transfer: "untested",
    }] } });
    expect(JSON.stringify(progress)).not.toContain(elasticityAnswer);
    expect(JSON.stringify(progress)).not.toContain("PRIVATE_RUBRIC");
    expect(snapshot()).toEqual(beforeProgress);
    expect(phase(await resume(scope), "recommendation").intent).toMatchObject({ objectiveId: episode.objectiveId });
  });

  it("preserves parked work, goals, and evidence when a learner adds goals and switches profiles", async () => {
    start();
    const a = await onboard(studyPlan("Learner A"));
    const completed = await open(a, "How does elasticity compare changes in quantity and price?");
    await finish(completed, elasticityAnswer);
    const savedEvidence = evidence(a.profile);
    expect(savedEvidence).toHaveLength(1);
    const parked = await open(a, "What does an elasticity of -2 mean?");
    await call("study_lifecycle", {
      ...a, action: "park", sessionId: parked.sessionId, note: "Continue from the signed ratio", nextMove: "Explain the magnitude",
    });

    const b = await onboard(studyPlan("Learner B", "Philosophy", ["Inductive reasoning"]));
    expect(await call("study_profile", { action: "current" })).toMatchObject({ activeProfile: { id: a.profile } });

    const aDir = join(dataDir, "profiles", a.profile);
    const aBeforeB = snapshot(aDir);
    const bEpisode = await open(b, "How does an inductive argument use observations?");
    expect(snapshot(aDir)).toEqual(aBeforeB);
    expect(await call("study_profile", { action: "select", profile: b.profile })).toMatchObject({
      status: "selected", previousActiveProfileId: a.profile, selectedProfile: { id: b.profile },
    });

    const bDir = join(dataDir, "profiles", b.profile);
    const bBeforeA = snapshot(bDir);
    const readHistory = () => database(a.profile, db => ({
      goals: db.prepare("SELECT * FROM goals ORDER BY id").all(),
      sessions: db.prepare("SELECT * FROM sessions ORDER BY id").all(),
      attempts: db.prepare("SELECT * FROM attempts ORDER BY id").all(),
      evidence: db.prepare("SELECT * FROM evidence_events ORDER BY seq").all(),
    }));
    const history = readHistory();
    const extra = await onboard({
      ...studyPlan("Learner A", "Astronomy", ["Orbital periods"]),
      target: { mode: "existing_profile", profileId: a.profile },
    });
    expect(extra.profile).toBe(a.profile);
    const after = readHistory();
    expect(after.goals).toHaveLength(2);
    expect(after.goals).toEqual(expect.arrayContaining(history.goals));
    expect(after).toMatchObject({ attempts: history.attempts, sessions: history.sessions, evidence: history.evidence });
    expect(snapshot(bDir)).toEqual(bBeforeA);

    const beforeReads = snapshot();
    expect(await call("study_profile", { action: "list" })).toMatchObject({
      activeProfileId: b.profile, profiles: expect.arrayContaining([
        expect.objectContaining({ id: a.profile, isActive: false, goalCount: 2, parkedSessionCount: 1 }),
        expect.objectContaining({ id: b.profile, isActive: true, goalCount: 1, openSessionCount: 1 }),
      ]),
    });
    expect(await call("study_profile", { action: "current" })).toMatchObject({ activeProfile: { id: b.profile } });
    expect(await call("study_profile", { action: "goals", profile: a.profile, now })).toMatchObject({
      profile: a.profile, goals: expect.arrayContaining([
        expect.objectContaining({
          goalId: a.goalId,
          bookmark: expect.objectContaining({ parkedSessionId: parked.sessionId, note: "Continue from the signed ratio" }),
        }),
        expect.objectContaining({ goalId: extra.goalId }),
      ]),
    });
    expect(await call("study_status", { ...a, now })).toMatchObject({
      profile: a.profile, activeProfileId: b.profile,
      openSessions: [{ sessionId: parked.sessionId, activeAttemptId: parked.attemptId, isParked: true }],
    });
    expect(await call("study_status", { now })).toMatchObject({
      profile: b.profile, activeProfileId: b.profile,
      openSessions: [{ sessionId: bEpisode.sessionId, activeAttemptId: bEpisode.attemptId, isParked: false }],
    });
    expect(snapshot()).toEqual(beforeReads);

    await call("study_profile", { action: "select", profile: a.profile });
    expect(phase(await resume({ goalId: a.goalId }, { resumeParked: true }), "awaiting_response")).toMatchObject({
      sessionId: parked.sessionId, attemptId: parked.attemptId,
      prompt: { question: "What does an elasticity of -2 mean?" },
    });
    await finish(parked, "A 1% increase in price causes a 2% fall in quantity demanded.");
    expect(evidence(a.profile)).toMatchObject([savedEvidence[0], { attempt_id: parked.attemptId }]);
    const beforeAmbiguous = snapshot();
    await expect(resume()).rejects.toMatchObject({
      code: "GOAL_SELECTION_REQUIRED", retryable: false, details: {
        profile: a.profile, recovery: expect.stringContaining("goalId"), availableGoals: expect.arrayContaining([
          expect.objectContaining({ goalId: a.goalId }), expect.objectContaining({ goalId: extra.goalId }),
        ]),
      },
    });
    expect(snapshot()).toEqual(beforeAmbiguous);
    expect(snapshot(bDir)).toEqual(bBeforeA);
  });

  it("refuses delayed writes and assessment retries against a different active profile", async () => {
    start();
    const a = await onboard(studyPlan("Learner A"));
    const first = await open(a, "Explain price elasticity.");
    const b = await onboard(studyPlan("Learner B", "Philosophy", ["Inductive reasoning"]));
    const second = await open(b, "Explain induction.");
    expect(first.attemptId).toBe(second.attemptId);
    expect(first.questionSeq).toBe(second.questionSeq);
    await call("study_profile", { action: "select", profile: b.profile });
    start();
    const before = snapshot();
    const ambiguous = { code: "PROFILE_SELECTION_REQUIRED", details: { recovery: expect.stringContaining("profile") } };
    await expect(commit({ ...first, profile: undefined, goalId: undefined }, elasticityAnswer)).rejects.toMatchObject(ambiguous);
    await expect(call("study_assist", { kind: "hint", attemptId: first.attemptId, level: 1 })).rejects.toMatchObject(ambiguous);
    await expect(call("study_lifecycle", { action: "park", sessionId: first.sessionId })).rejects.toMatchObject(ambiguous);
    await expect(call("study_notes", { action: "save", scopeKind: "session", scopeId: String(first.sessionId), markdown: "Review this." }))
      .rejects.toMatchObject(ambiguous);
    await expect(call("study_settings", { ...b, goalId: a.goalId, scope: "session", sessionId: second.sessionId, practicalWork: "conversation_only" }))
      .rejects.toMatchObject({ code: "SESSION_MISMATCH" });
    await expect(call("study_settings", { scope: "session", sessionId: first.sessionId, practicalWork: "conversation_only" }))
      .rejects.toMatchObject(ambiguous);
    expect(snapshot()).toEqual(before);

    await commit(second, "An inductive conclusion extrapolates from observations.");
    await call("study_profile", { action: "select", profile: a.profile });
    await finish(first, elasticityAnswer);
    await call("study_profile", { action: "select", profile: b.profile });
    start(b.profile);
    const bBefore = snapshot(join(dataDir, "profiles", b.profile));
    await expect(call("study_assess", assessment({ ...first, profile: undefined, goalId: undefined })))
      .rejects.toMatchObject(ambiguous);
    expect(await call("study_assess", assessment(first))).toMatchObject({ receipt: { replayed: true } });
    expect(snapshot(join(dataDir, "profiles", b.profile))).toEqual(bBefore);
    expect(evidence(b.profile)).toHaveLength(0);
    expect(cards(b.profile)).toHaveLength(0);
    expect(evidence(a.profile)).toHaveLength(1);
    expect(cards(a.profile)).toHaveLength(1);
  });

  it("requires the original profile when the default conflicts with an open binding", async () => {
    start();
    const a = await onboard(studyPlan());
    const b = await onboard(studyPlan("Second learner", "Astronomy", ["Orbits"]));
    start(b.profile);
    const recommendation = phase(await resume(a), "recommendation");
    const input = { intentBinding: recommendation.intentBinding, promptText: "Explain elasticity.", criteria: [criterion] };
    const before = snapshot();
    await expect(call("study_open", input)).rejects.toMatchObject({ code: "INTENT_MISMATCH" });
    expect(snapshot()).toEqual(before);
    expect(await call("study_open", { ...input, ...a })).toMatchObject({ state: { profile: a.profile, goalId: a.goalId } });
  });

  it.each(["park", "abandon"] as const)("binds %s to the supplied attempt, session and goal before writing", async action => {
    start();
    const a = await onboard(studyPlan());
    const first = await open(a, "Explain price elasticity.");
    const b = await onboard({
      ...studyPlan("Economics learner", "Astronomy", ["Orbital periods"]),
      target: { mode: "existing_profile", profileId: a.profile },
    });
    const second = await open(b, "Explain orbits.");
    const before = snapshot();
    for (const target of [
      { sessionId: second.sessionId },
      { attemptId: second.attemptId },
      { sessionId: first.sessionId, attemptId: second.attemptId },
      { attemptId: 9999 },
    ]) {
      await expect(call("study_lifecycle", { ...a, action, ...target })).rejects.toMatchObject({
        code: expect.stringMatching(/^(SESSION|ATTEMPT)_MISMATCH$/),
      });
      expect(snapshot()).toEqual(before);
    }
    expect(await call("study_lifecycle", { ...a, action, attemptId: first.attemptId }))
      .toMatchObject({ state: { sessionId: first.sessionId, attemptId: first.attemptId } });
    expect(await call("study_status", b)).toMatchObject({ openSessions: [{ sessionId: second.sessionId, isParked: false }] });
  });

  async function twoSessions() {
    start();
    const scope = await onboard(studyPlan("Economics learner", "Economics", ["Demand", "Supply"]));
    const first = await open(scope, "What is demand?");
    await call("study_lifecycle", { ...scope, action: "park", sessionId: first.sessionId });
    const recommendation = phase(await resume(scope, { resumeParked: false }), "recommendation");
    const state = phase(await call("study_open", {
      ...scope, intentBinding: recommendation.intentBinding, promptText: "What is supply?", criteria: [criterion],
    }), "awaiting_response");
    const second = { ...scope, sessionId: state.sessionId, attemptId: state.attemptId, questionSeq: state.currentQuestionSeq! };
    return { scope, first, second };
  }

  it("targets a parked attempt even when a newer session is active for the same goal", async () => {
    const { scope, first, second } = await twoSessions();
    const before = snapshot();
    await expect(call("study_lifecycle", { ...scope, action: "unpark", attemptId: second.attemptId }))
      .rejects.toMatchObject({ code: "SESSION_MISMATCH" });
    await expect(call("study_lifecycle", { ...scope, action: "reject", attemptId: first.attemptId, sessionId: second.sessionId,
      reason: "ambiguous", defectScope: "attempt_context", detail: "Missing context." })).rejects.toMatchObject({ code: "ATTEMPT_MISMATCH" });
    expect(snapshot()).toEqual(before);
    expect(await call("study_lifecycle", { ...scope, action: "abandon", attemptId: first.attemptId }))
      .toMatchObject({ state: { phase: "abandoned", sessionId: first.sessionId, attemptId: first.attemptId } });
    await expect(call("study_lifecycle", { ...scope, action: "abandon", attemptId: first.attemptId })).rejects.toThrow();
    expect(await call("study_status", scope)).toMatchObject({ openSessions: [{ sessionId: second.sessionId }] });
  });

  it("rejects contradictory feedback targets and replays the saved feedback state across restarts", async () => {
    const { scope, first, second } = await twoSessions();
    await commit(second, "Quantity offered.");
    await call("study_assess", assessment(second, false));
    start();
    const close = { ...scope, action: "close_feedback", sessionId: second.sessionId, activeTimeSeconds: 120 };
    const before = snapshot();
    await expect(call("study_repair", { ...close, attemptId: first.attemptId })).rejects.toMatchObject({ code: "ATTEMPT_MISMATCH" });
    expect(snapshot()).toEqual(before);
    expect(await call("study_assess", assessment(second))).toMatchObject({
      receipt: { replayed: true, feedbackClosed: false }, state: { feedbackClosed: false },
    });
    expect(await call("study_repair", close)).toMatchObject({ receipt: { attemptId: second.attemptId, feedbackClosed: true } });
    expect(await call("study_assess", assessment(second, false))).toMatchObject({ receipt: { replayed: true, feedbackClosed: true } });
    expect(evidence(scope.profile)).toHaveLength(1);
    expect(database(scope.profile, db => db.prepare("SELECT time_spent_seconds FROM attempts ORDER BY id").pluck().all()))
      .toEqual([null, 120]);
  });

  it.each([
    ["repair", 120, undefined, 120],
    ["completed", undefined, 120, 120],
    ["opted_out", undefined, 120, 120],
    ["completed", 90, undefined, 90],
    ["completed", 90, 0, 0],
    ["opted_out", undefined, undefined, null],
  ] as const)("records episode time for %s with repair %s and reconstruction %s", async (outcome, repairTime, finalTime, expected) => {
    start();
    const scope = await onboard(studyPlan());
    const episode = await open(scope, "What is elasticity?");
    await commit(episode, "Unsure.");
    await call("study_assess", { ...assessment(episode), result: "incorrect", metCriterionIds: [] });
    const target = { ...scope, sessionId: episode.sessionId, attemptId: episode.attemptId };
    const repair = { ...target, action: "repair", explanation: elasticityAnswer };
    if (outcome === "repair") {
      await expect(call("study_repair", { ...repair, sessionId: 9999 })).rejects.toMatchObject({ code: "ATTEMPT_MISMATCH" });
    }
    await call("study_repair", { ...repair, activeTimeSeconds: repairTime,
      ...(outcome === "repair" ? {} : { reconstructionQuestion: "Restate the relationship." }) });
    if (outcome !== "repair") {
      await call("study_repair", { ...target, action: "reconstruct", outcome, activeTimeSeconds: finalTime,
        ...(outcome === "completed" ? { responseText: elasticityAnswer } : {}) });
    }
    expect(database(scope.profile, db => db.prepare("SELECT time_spent_seconds FROM attempts").pluck().get())).toBe(expected);
  });

  it("persists optional activeTimeSeconds through study_assess across default close, disconnect resume, repair overwrite, and stale replay", async () => {
    start();
    const scope = await onboard(studyPlan());

    // 1. Default auto-close persists activeTimeSeconds and rejects invalid values at the MCP schema boundary.
    const first = await open(scope, "What is price elasticity?");
    await commit(first, elasticityAnswer);
    await expect(call("study_assess", { ...assessment(first), activeTimeSeconds: -1 })).rejects.toThrow();
    expect(await call("study_assess", { ...assessment(first), activeTimeSeconds: 74 })).toMatchObject({
      receipt: { replayed: false, feedbackClosed: true },
    });
    expect(database(scope.profile, db => db.prepare("SELECT time_spent_seconds FROM attempts WHERE id = ?").pluck().get(first.attemptId))).toBe(74);

    // 2. closeIfComplete: false + activeTimeSeconds survives disconnect and fresh study_resume auto-close.
    const second = await open(scope, "What is opportunity cost?");
    await commit(second, "The value of the next best foregone alternative.");
    expect(await call("study_assess", { ...assessment(second, false), activeTimeSeconds: 82 })).toMatchObject({
      receipt: { replayed: false, feedbackClosed: false },
    });
    start();
    expect(await resume(scope)).toMatchObject({ state: { phase: "completion", feedbackClosed: true } });
    expect(database(scope.profile, db => db.prepare("SELECT time_spent_seconds FROM attempts WHERE id = ?").pluck().get(second.attemptId))).toBe(82);

    // 3. Gap assessment activeTimeSeconds is overwritten by study_repair and never clobbered by stale study_assess replay.
    const third = await open(scope, "What shifts demand?");
    await commit(third, "Unsure.");
    const assessGap = { ...assessment(third), result: "incorrect" as const, metCriterionIds: [], activeTimeSeconds: 45 };
    await call("study_assess", assessGap);
    expect(database(scope.profile, db => db.prepare("SELECT time_spent_seconds FROM attempts WHERE id = ?").pluck().get(third.attemptId))).toBe(45);
    await call("study_repair", {
      ...scope, sessionId: third.sessionId, attemptId: third.attemptId,
      action: "repair", explanation: "Non-price factors shift the entire demand curve.", activeTimeSeconds: 88,
    });
    expect(database(scope.profile, db => db.prepare("SELECT time_spent_seconds FROM attempts WHERE id = ?").pluck().get(third.attemptId))).toBe(88);
    expect(await call("study_assess", assessGap)).toMatchObject({ receipt: { replayed: true, feedbackClosed: true } });
    expect(database(scope.profile, db => db.prepare("SELECT time_spent_seconds FROM attempts WHERE id = ?").pluck().get(third.attemptId))).toBe(88);
  });

  it("checks a revision against the original session goal before changing evidence or scheduling", async () => {
    start();
    const a = await onboard(studyPlan());
    await finish(await open(a, "Explain price elasticity."), elasticityAnswer);
    const b = await onboard({
      ...studyPlan("Economics learner", "Astronomy", ["Orbital periods"]),
      target: { mode: "existing_profile", profileId: a.profile },
    });
    await finish(await open(b, "Explain the orbital period."), "A period measures the time for one revolution.");
    const shared = await onboard({
      ...studyPlan("Economics learner", "Economics", ["Price elasticity", "Opportunity cost"]),
      target: { mode: "existing_profile", profileId: a.profile },
    });
    const event = evidence(a.profile)[0]!;
    expect(database(a.profile, db => db.prepare("SELECT 1 FROM goal_objectives WHERE goal_id = ? AND objective_id = ?")
      .get(shared.goalId, event.objective_id))).toBeDefined();
    const revision = { action: "revise", evidenceEventId: event.id, revisionAction: "invalidate", reason: "Recheck the rubric." };
    expect(cards(a.profile)).toHaveLength(2);
    const before = snapshot();
    for (const wrongGoal of [b, shared]) {
      await expect(call("study_lifecycle", { ...wrongGoal, ...revision })).rejects.toMatchObject({ code: "EVIDENCE_GOAL_MISMATCH" });
    }
    expect(snapshot()).toEqual(before);
    await call("study_lifecycle", { ...a, ...revision });
    expect(cards(a.profile)).toHaveLength(1);
    const invalidated = snapshot();
    await expect(call("study_lifecycle", { ...a, ...revision, goalId: "missing", revisionAction: "restore" }))
      .rejects.toMatchObject({ code: "EVIDENCE_GOAL_MISMATCH" });
    expect(snapshot()).toEqual(invalidated);
    await call("study_lifecycle", { ...a, ...revision, revisionAction: "restore" });
    expect(cards(a.profile)).toHaveLength(2);
    expect(evidence(a.profile)).toHaveLength(2);
  });

  it("changes the active profile when the learner explicitly selects it during onboarding", async () => {
    start();
    const a = await onboard(studyPlan("Original learner"));
    const confirmation = await proposal(studyPlan("Selected learner"));
    expect(await call("study_onboard", { ...confirmation, selectProfile: true })).toMatchObject({
      profile: { id: "selected-learner" }, selectedProfile: "selected-learner",
    });
    expect(await call("study_profile", { action: "list" })).toMatchObject({
      activeProfileId: "selected-learner",
      profiles: expect.arrayContaining([expect.objectContaining({ id: a.profile, isActive: false })]),
    });
  });

  it("reloads pinned repositories, clarifies a collision, and captures provenance without source text", async () => {
    const liveRuntime = start();
    const repoTool = () => liveRuntime.getTools().find(tool => tool.name === "teach_codebase");
    expect(repoTool()?.description).not.toContain("Configured repos");
    const alpha = await repository("alpha");
    const beta = await repository("beta");
    await registerRepository(alpha);
    expect(repoTool()?.description).toContain("Configured repos: alpha.");
    await registerRepository(beta);
    expect(repoTool()?.description).toContain("Configured repos: alpha, beta.");
    expect(await call("study_capture", { action: "list_repos" })).toEqual({
      repos: [alpha, beta].map(({ name, commit, allowedPaths, entryPoints }) => ({ repo: name, commit, allowedPaths, entryPoints })),
    });

    const collision = await call("teach_topic", { question: "Explain ledger balances in the alpha and beta codebases." });
    expect(collision).toMatchObject({
      mode: "clarify_source", tracked: false, persistence: "none", candidates: ["alpha", "beta"],
    });
    expect(collision).not.toHaveProperty("excerpts");
    expect(collision).not.toHaveProperty("recommendedArgs");

    writeFileSync(join(alpha.repoPath, sourcePath), ledger("UNCOMMITTED_LEDGER", 99));
    const query = { repo: "alpha", question: "Explain ledger." };
    const grounded = await call("teach_codebase", query);
    expect(grounded).toMatchObject({
      status: "ok", repo: alpha.name, commit: alpha.commit, tracked: false, persistence: "none",
      provenance: { sourceKind: "registered_repository", trustBoundary: "untrusted_source" },
      excerpts: [expect.objectContaining({ path: sourcePath, content: expect.stringContaining(alpha.marker) })],
    });
    expect(JSON.stringify(grounded)).not.toMatch(/UNCOMMITTED_LEDGER|PINNED_BETA_LEDGER|PRIVATE_LEDGER|SYNTHETIC_SECRET/);
    const focused = await call("teach_codebase", { ...query, focusPath: sourcePath, startLine: 2 });
    expect(focused).toMatchObject({
      status: "ok", commit: alpha.commit, excerpts: [
        expect.objectContaining({ path: sourcePath, startLine: 2, content: expect.stringContaining("2:   return 42;") }),
      ],
    });

    for (const [selection, reason] of [
      [{ repo: "unregistered" }, /no approved snapshot/i],
      [{ focusPath: privatePath }, /approved|allowed/i],
      [{ focusPath: secretPath }, /approved|allowed/i],
      [{ focusPath: "../ledger.ts" }, /allowed/i],
    ] as const) {
      expect(await call("teach_codebase", { ...query, ...selection })).toMatchObject({
        status: "needs_source", excerpts: [], reason: expect.stringMatching(reason),
      });
    }
    await expect(call("study_capture", { action: "propose", ...captureInput, repo: "unregistered" }))
      .rejects.toMatchObject({ code: "REPO_NOT_FOUND" });
    for (const path of [privatePath, secretPath, "../ledger.ts"]) {
      await expect(call("study_capture", { action: "propose", ...captureInput, path }))
        .rejects.toMatchObject({ code: "INVALID_SOURCE_PATH" });
    }
    expectEmptyStore();

    const next = await commitRepo(alpha.repoPath);
    await updateRepositoryRevision({ configPath, dataDir, name: alpha.name, commit: next });
    expect(repoTool()?.description).toContain("Configured repos: alpha, beta.");
    expect(await call("teach_codebase", query)).toMatchObject({
      status: "ok", commit: next, excerpts: [expect.objectContaining({ content: expect.stringContaining("UNCOMMITTED_LEDGER") })],
    });
    removeRegisteredRepository({ configPath, dataDir, name: beta.name });
    expect(repoTool()?.description).toContain("Configured repos: alpha.");
    expect(await call("study_capture", { action: "list_repos" })).toEqual({
      repos: [{ repo: "alpha", commit: next, allowedPaths: [sourcePath], entryPoints: [sourcePath] }],
    });

    const learner = await onboard(studyPlan("Repository learner"));
    const beforeProposal = snapshot();
    const preview = await call("study_capture", { action: "propose", ...captureInput });
    const sourceId = `alpha@${next}:${sourcePath}#L1-L2`;
    expect(preview).toMatchObject({
      status: "ready_for_confirmation", excerpt: expect.stringContaining("UNCOMMITTED_LEDGER"),
      provenance: { source: "repository", sourceId, trustBoundary: "untrusted_source" },
    });
    expect(snapshot()).toEqual(beforeProposal);
    const result = await call("study_capture", {
      action: "confirm", ...captureInput, confirmed: true, confirmationToken: preview.confirmationToken,
    });
    expect(result).toMatchObject({ status: "captured", profile: learner.profile, goalId: learner.goalId });
    database(learner.profile, db => {
      expect(db.pragma("user_version", { simple: true })).toBe(24);
      expect(db.prepare("SELECT source, source_id, file_path FROM concepts WHERE id = ?").get(result.conceptId))
        .toEqual({ source: "repository", source_id: sourceId, file_path: null });
    });
    // Check every durable learner file, including the WAL and binding journal.
    for (const path of Object.keys(snapshot())) {
      expect(readFileSync(path).includes("UNCOMMITTED_LEDGER"), path).toBe(false);
      expect(readFileSync(path).includes("return 99;"), path).toBe(false);
    }
    expect(evidence(learner.profile)).toEqual([]);
    expect(cards(learner.profile)).toEqual([]);
  });

  it("requires two later unaided successes to reach independent readiness after a watched fix", async () => {
    start();
    await registerRepository(await repository());
    const learner = await onboard(studyPlan("Watched-fix learner"));
    const captured = await call("study_capture", await captureProposal({ ...captureInput, watchedFix: true }));
    expect(captured).toMatchObject({
      status: "captured", capability: "debug",
      watchedFixSemantics: { exposureRequiredBeforeEvaluation: true, exposureType: "solution_walkthrough" },
    });
    const objectiveId = captured.objectiveId as string;
    const goalId = captured.goalId as string;
    // The existing goal also has an Economics objective. Focus the public
    // recommendation on the newly captured repository objective.
    await call("study_settings", { profile: learner.profile, goalId, focusObjectiveIds: [objectiveId] });
    expect(evidence(learner.profile)).toEqual([]);

    const scope = { profile: learner.profile, goalId };
    vi.useFakeTimers({ toFake: ["Date"] });
    const cases = [
      { familyId: "direct-initialization", prompt: "What fixes a ledger that starts with the wrong fixed amount?", answer: "Replace the fixed 42 with the supplied opening balance." },
      { familyId: "signed-opening", prompt: "A negative opening deposit produces a positive balance. Locate the broken data flow.", answer: "The return value ignores the signed opening parameter." },
      { familyId: "copied-account-state", prompt: "Copying an account reuses an older account's opening amount. Identify the owner of the stale state.", answer: "The initializer reuses shared state instead of the new account input." },
    ];
    for (const [index, scenario] of cases.entries()) {
      vi.setSystemTime(new Date(Date.UTC(2026, 11, 12 + index, 9)));
      const episode = await open(scope, scenario.prompt, { familyId: scenario.familyId });
      expect(episode.objectiveId).toBe(objectiveId);
      if (index === 0) {
        const walkthrough = await assist(episode, scenario.answer, "solution_walkthrough");
        phase(walkthrough, "awaiting_response");
        expect(evidence(learner.profile)).toEqual([]);
        expect(database(learner.profile, db => db.prepare(
          "SELECT exposure_type FROM exposure_events WHERE attempt_id = ?",
        ).all(episode.attemptId))).toEqual([{ exposure_type: "solution_walkthrough" }, { exposure_type: "solution_walkthrough" }]);
      }
      await finish(episode, scenario.answer);
      expect(database(learner.profile, db => db.prepare(
        "SELECT readiness FROM objective_projections WHERE objective_id = ?",
      ).get(objectiveId))).toEqual({ readiness: ["exposed", "guided", "independent"][index] });
    }
    const events = evidence(learner.profile);
    expect(events.map(event => [event.objective_id, event.result, event.retrieval_valid])).toEqual([
      [objectiveId, "correct", 0], [objectiveId, "correct", 1], [objectiveId, "correct", 1],
    ]);
    const unaided = events.filter(event => event.retrieval_valid === 1);
    expect(new Set(unaided.map(event => event.task_id)).size).toBe(2);
    expect(new Set(unaided.map(event => event.performed_at.slice(0, 10))).size).toBe(2);
  });

  it("rejects unconfirmed, incomplete, and stale onboarding and replays successful confirmation once", async () => {
    start();
    const input = studyPlan("Recovery learner");
    const request = await proposal(input);
    for (const [changes, code] of [
      [{ confirmed: false }, "CONFIRMATION_REQUIRED"],
      [{ confirmed: undefined }, "CONFIRMATION_REQUIRED"],
      [{ intake: {} }, "PROPOSAL_INCOMPLETE"],
      [{ planningNow: "2026-12-12T08:45:00.000Z" }, "STALE_PROPOSAL"],
    ] as const) {
      await expect(call("study_onboard", { ...request, ...changes })).rejects.toMatchObject({ code, retryable: false });
      expectEmptyStore();
    }
    const first = await call("study_onboard", request);
    expect(first).toMatchObject({ status: "provisioned", alreadyApplied: false, profile: { id: "recovery-learner" } });
    const before = snapshot();
    const replay = await call("study_onboard", request);
    expect(replay).toMatchObject({
      status: "provisioned", alreadyApplied: true, profile: first.profile, goalId: first.goalId,
      activatedObjectives: first.activatedObjectives,
    });
    expect(snapshot()).toEqual(before);
    expect(await call("study_profile", { action: "list" })).toMatchObject({
      activeProfileId: "recovery-learner", profiles: [{ id: "recovery-learner", goalCount: 1 }],
    });
    database("recovery-learner", db => {
      for (const table of ["goals", "learning_objectives", "goal_objectives"]) {
        expect(db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get()).toEqual({ count: 1 });
      }
    });

    for (const [profile, code] of [
      ["../escape", "INVALID_ARGUMENT"], ["Uppercase", "INVALID_ARGUMENT"], ["unknown", "PROFILE_NOT_FOUND"],
    ]) {
      await expect(call("study_profile", { action: "select", profile })).rejects.toMatchObject({ code, retryable: false });
      await expect(call("study_status", { profile })).rejects.toMatchObject({ code, retryable: false });
      expect(snapshot()).toEqual(before);
      expect(existsSync(join(dataDir, "escape"))).toBe(false);
    }
    expect(await call("study_profile", { action: "current" })).toMatchObject({ activeProfile: { id: "recovery-learner" } });
  });

  it("rejects invalid registry updates and stale or declined captures without changing durable learning", async () => {
    start();
    const repo = await repository();
    const { configSha256: emptyHash } = listRegisteredRepositories({ configPath });
    const added = await registerRepository(repo);
    const beforeConfig = snapshot(dirname(configPath));
    const tree = await git(repo.repoPath, "rev-parse", "HEAD^{tree}");
    const outsidePath = "src/uncommitted.ts";
    writeFileSync(join(repo.repoPath, outsidePath), "export const worktreeOnly = 13;\n");
    const update = { configPath, dataDir, name: repo.name, commit: repo.commit };
    for (const changes of [
      { commit: "0".repeat(40) }, { commit: tree }, { allowedPaths: [sourcePath, secretPath] },
      { allowedPaths: [sourcePath, outsidePath] },
    ]) {
      await expect(updateRepositoryRevision({ ...update, ...changes }))
        .rejects.toMatchObject({ code: "INVALID_REPO_REGISTRATION" });
      expect(snapshot(dirname(configPath))).toEqual(beforeConfig);
    }
    await expect(updateRepositoryRevision({ ...update, expectedConfigSha256: emptyHash }))
      .rejects.toMatchObject({ code: "CONFIG_CONFLICT", retryable: true });
    expect(snapshot(dirname(configPath))).toEqual(beforeConfig);
    for (const unsafePath of [join(dataDir, "repos.json"), join(repo.repoPath, "repos.json")]) {
      await expect(registerRepository({ ...repo, configPath: unsafePath })).rejects.toMatchObject({ code: "UNSAFE_CONFIG_PATH" });
      expect(existsSync(unsafePath)).toBe(false);
      expect(existsSync(`${unsafePath}.lock.db`)).toBe(false);
      expect(snapshot(dirname(configPath))).toEqual(beforeConfig);
    }
    expectEmptyStore();

    await onboard(studyPlan("Capture recovery"));
    const beforeLearner = snapshot();
    await expectRpcParity("study_capture", { action: "list_repos" });
    await expectRpcParity("study_capture", { action: "propose", ...captureInput });
    const cancelled = await captureProposal();
    expect(snapshot()).toEqual(beforeLearner);
    for (const confirmed of [false, undefined]) {
      await expect(call("study_capture", { ...cancelled, confirmed }))
        .rejects.toMatchObject({ code: "CONFIRMATION_REQUIRED" });
      expect(snapshot()).toEqual(beforeLearner);
    }

    const scopeProposal = await captureProposal();
    const updated = await updateRepositoryRevision({
      ...update, allowedPaths: [sourcePath, alternatePath], expectedConfigSha256: added.configSha256,
    });
    await expect(call("study_capture", scopeProposal)).rejects.toMatchObject({ code: "STALE_CAPTURE" });
    expect(snapshot()).toEqual(beforeLearner);

    const revisionProposal = await captureProposal();
    writeFileSync(join(repo.repoPath, sourcePath), ledger("NEW_PINNED_LEDGER", 17));
    const next = await commitRepo(repo.repoPath);
    await updateRepositoryRevision({ ...update, commit: next, expectedConfigSha256: updated.configSha256 });
    await expect(call("study_capture", revisionProposal)).rejects.toMatchObject({ code: "STALE_CAPTURE" });
    expect(snapshot()).toEqual(beforeLearner);

    const fresh = await captureProposal();
    expect(fresh.confirmationToken).not.toBe(revisionProposal.confirmationToken);
    const result = await rpcCall("study_capture", fresh);
    expect(result).toMatchObject({
      isError: false, payload: { status: "captured", alreadyCaptured: false, profile: "capture-recovery" },
    });
    const afterCapture = snapshot();
    expect(await call("study_capture", fresh)).toEqual({ ...result.payload, alreadyCaptured: true });
    expect(snapshot()).toEqual(afterCapture);
  });

  it("resumes the same frozen question and committed answer across two restarts", async () => {
    start();
    const { profile, goalId } = await onboard(studyPlan("Restart learner"));
    const text = "How does elasticity describe sensitivity to changing prices?";
    const episode = await open({}, text);
    expect(evidence(profile)).toEqual([]);
    start();
    const waiting = await resume();
    expect(phase(waiting, "awaiting_response")).toMatchObject({
      profile, goalId, sessionId: episode.sessionId, attemptId: episode.attemptId,
      currentQuestionSeq: episode.questionSeq, prompt: { question: text },
    });
    expect(JSON.stringify(waiting)).not.toContain(criterion.description);
    phase(await commit(episode, elasticityAnswer), "awaiting_assessment");
    expect(evidence(profile)).toEqual([]);
    start();
    expect(phase(await resume(), "awaiting_assessment")).toMatchObject({
      profile, goalId, sessionId: episode.sessionId, attemptId: episode.attemptId,
      submittedResponse: elasticityAnswer, criteria: [expect.objectContaining(criterion)],
    });
    phase(await call("study_assess", assessment(episode)), "completion");
    expect(evidence(profile)).toMatchObject([{ attempt_id: episode.attemptId, result: "correct" }]);
    expect(await call("study_status")).toMatchObject({ profile, activeProfileId: profile, openSessions: [] });
  });

  it("exposes the same catalog, successful operations, and structured recovery through MCP JSON-RPC", async () => {
    const direct = start();
    const listed = await handleJsonRpcMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" }, direct);
    expect(listed).toEqual({ jsonrpc: "2.0", id: 1, result: { tools: direct.getTools() } });
    expect(direct.getTools().map(tool => tool.name)).toEqual(expect.arrayContaining([
      "study_onboard", "study_profile", "study_capture",
    ]));
    const listRepos = { action: "list_repos" };
    await expectRpcParity("study_capture", listRepos);
    await expectRpcParity("study_profile", { action: "current" });
    const input = studyPlan("MCP learner");
    await expectRpcParity("study_onboard", { action: "propose", ...input });
    expectEmptyStore();

    const request = await proposal(input);
    const unconfirmed = { ...request, confirmed: false };
    await expect(call("study_onboard", unconfirmed)).rejects.toMatchObject({ code: "CONFIRMATION_REQUIRED" });
    expect(await rpcCall("study_onboard", unconfirmed)).toMatchObject({
      isError: true, payload: { code: "CONFIRMATION_REQUIRED", operation: "mcp:study_onboard", retryable: false },
    });
    expectEmptyStore();

    const applied = await rpcCall("study_onboard", request);
    expect(applied).toMatchObject({
      isError: false, payload: { status: "provisioned", alreadyApplied: false, profile: { id: "mcp-learner" } },
    });
    const before = snapshot();
    await expectRpcParity("study_onboard", request);
    await expectRpcParity("study_profile", { action: "list" });
    await expectRpcParity("study_profile", { action: "goals", profile: "mcp-learner", now });
    const missing = { action: "goals", profile: "missing" };
    await expect(call("study_profile", missing)).rejects.toMatchObject({ code: "PROFILE_NOT_FOUND" });
    expect(await rpcCall("study_profile", missing)).toMatchObject({
      isError: true, payload: { code: "PROFILE_NOT_FOUND", details: { requestedProfile: "missing" } },
    });
    const unavailable = { action: "propose", ...captureInput };
    await expect(call("study_capture", unavailable)).rejects.toMatchObject({ code: "REPO_NOT_FOUND" });
    expect(await rpcCall("study_capture", unavailable)).toMatchObject({
      isError: true, payload: { code: "REPO_NOT_FOUND", operation: "mcp:study_capture", retryable: false },
    });
    expect(snapshot()).toEqual(before);
  });
});

async function rpcCall(name: PublicToolName, args: Args) {
  if (!runtime) throw new Error("Start the runtime before calling MCP.");
  const response = await handleJsonRpcMessage({
    jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args },
  }, runtime);
  expect(response).toMatchObject({ jsonrpc: "2.0", id: 2, result: { content: [{ type: "text", text: expect.any(String) }] } });
  expect(response?.error).toBeUndefined();
  const result = response?.result as { isError?: boolean; content: [{ text: string }] };
  return { isError: result.isError === true, payload: JSON.parse(result.content[0].text) as Args };
}

async function expectRpcParity(name: PublicToolName, args: Args) {
  const direct = await call(name, args);
  expect(await rpcCall(name, args)).toEqual({ isError: false, payload: JSON.parse(JSON.stringify(direct)) });
}
