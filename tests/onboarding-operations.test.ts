import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createConcept, createTopic, getConcept, listGoals, setGoalObjective } from "../src/db/database.js";
import { applyConfirmedOnboarding, getDurablePreparationContext } from "../src/onboarding/apply.js";
import { loadKnowledgeCatalog } from "../src/onboarding/catalog.js";
import { answerInformationNeed } from "../src/onboarding/cli.js";
import type { OnboardingIntake } from "../src/onboarding/types.js";
import { buildOnboardingProposal } from "../src/onboarding/planner.js";
import {
  createOnboardingOperations,
  OnboardingIntakeSchema,
  OnboardingTargetProfileSchema,
  type OnboardingProposeInput,
} from "../src/operations/onboarding.js";
import { createTrackedOperations } from "../src/operations/tracked-operations.js";
import { createLearningOsRuntime } from "../src/runtime.js";
import * as profiles from "../src/profile/index.js";

const now = "2026-12-11T08:45:00.000Z";
const economics: OnboardingProposeInput = {
  now,
  target: { mode: "create_profile", displayName: "Economics" },
  topic: "Economics",
  intake: {
    targetOutcome: "Understand foundational economics",
    purpose: "long_term_mastery",
    deadlineAt: null,
    availability: { minutesPerDay: 20, daysPerWeek: 3 },
    mustCover: [
      { label: "Price elasticity", custom: true },
      { label: "Supply and demand", custom: true },
    ],
  },
};

function philosophy(target: OnboardingProposeInput["target"]): OnboardingProposeInput {
  return {
    ...economics,
    target,
    topic: "Philosophy",
    intake: {
      ...economics.intake,
      targetOutcome: "Understand introductory philosophy",
      mustCover: [{ label: "Inductive reasoning", custom: true }],
    },
  };
}

describe("conversational onboarding without a transport", () => {
  let root: string;
  let dataDir: string;
  let knowledgeRoot: string;
  let onboarding: ReturnType<typeof createOnboardingOperations>;
  let tracked: ReturnType<typeof createTrackedOperations> | undefined;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "los-onboarding-"));
    dataDir = join(root, "data");
    knowledgeRoot = join(root, "knowledge");
    mkdirSync(knowledgeRoot);
    onboarding = createOnboardingOperations({ dataDir, knowledgeRoot });
  });

  afterEach(() => {
    tracked?.close();
    tracked = undefined;
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  });

  function confirmation(input: OnboardingProposeInput) {
    const preview = onboarding.propose(input);
    if (preview.status !== "ready_for_confirmation" || !preview.target) {
      throw new Error(JSON.stringify(preview.proposal.unresolvedQuestions));
    }
    return {
      preview,
      request: {
        confirmed: true,
        confirmationToken: preview.confirmationToken,
        intake: input.intake,
        target: preview.target,
        topic: input.topic,
        missingConcepts: input.missingConcepts,
        planningNow: preview.planningNow,
        confirmedAt: now,
      },
    };
  }

  function readDb<T>(profile: string, operation: (db: ReturnType<typeof profiles.openProfileDatabase>) => T): T {
    const db = profiles.openProfileDatabase(profile, { dataDir });
    try { return operation(db); } finally { db.close(); }
  }

  it("takes ownership before confirmation or replay can refresh stale projections", async () => {
    const original = confirmation(economics).request;
    onboarding.confirm(original);
    const next = confirmation(philosophy({ mode: "existing_profile", profileId: "economics" })).request;
    readDb("economics", db => {
      db.prepare("UPDATE objective_projections SET readiness = 'independent', projector_version = 'stale'").run();
      db.pragma("wal_checkpoint(TRUNCATE)");
    });
    const owner = createLearningOsRuntime({ dataDir, knowledgeRoot });
    const contender = createLearningOsRuntime({ dataDir, knowledgeRoot, deferTrackedStartup: true });
    try {
      const before = durableFiles();
      for (const request of [next, original]) {
        await expect(contender.callTool("study_onboard", { action: "confirm", ...request }))
          .rejects.toMatchObject({ code: "INTENT_STORE_LOCKED" });
        expectUnchangedFiles(before);
      }
      owner.close();
      expect(await contender.callTool("study_onboard", { action: "confirm", ...original })).toMatchObject({ alreadyApplied: true });
      expect(await contender.callTool("study_onboard", { action: "confirm", ...next })).toMatchObject({ alreadyApplied: false });
      expect(readDb("economics", listGoals)).toHaveLength(2);
    } finally {
      owner.close();
      contender.close();
    }
  });

  it.each([
    ["Same ID", "Another label", "price-sensitivity", false, true],
    ["Distinct IDs", "Price sensitivity", "other-concept", false, false],
    ["Structured exclusion", "Another label", "price-sensitivity", true, true],
  ] as const)("resolves coverage by concept identity for %s", (_case, label, conceptId, structured, conflict) => {
    const area = { label, conceptId };
    const preview = onboarding.propose({ ...economics, intake: {
      ...economics.intake, mustCover: [{ label: "Price sensitivity", conceptId: "price-sensitivity" }, { label: "Supply", custom: true }],
      ...(structured ? { sourceClaims: [{ kind: "exclusion", source: "user_statement", area }] } : { exclusions: [area] }),
    } });
    expect(preview.status).toBe(conflict ? "collecting" : "ready_for_confirmation");
    expect(preview.proposal.unresolvedQuestions.some(need => need.code === "coverage_conflict" && need.blocking)).toBe(conflict);
  });

  it.each(["yes", "no"])("applies a CLI coverage answer (%s) only to the conflicted concept", async answer => {
    const target = { label: "Rates", conceptId: "interest" };
    const other = { label: "Rates", conceptId: "exchange" };
    const alias = { label: "Interest rates", conceptId: "interest" };
    const intake: OnboardingIntake = {
      ...economics.intake, mustCover: [target, other], exclusions: [alias],
      sourceClaims: [
        { source: "user_statement", kind: "exclusion", area: alias },
        { source: "job_description", kind: "requirement", area: target },
      ],
    };
    const catalog = loadKnowledgeCatalog(knowledgeRoot);
    const needs = () => buildOnboardingProposal({ catalog, intake, now }).unresolvedQuestions;
    const conflict = needs().find(need => need.code === "coverage_conflict")!;
    expect(conflict).toMatchObject({ subject: "Rates", areaKey: "missing:interest" });
    const input = new PassThrough();
    const rl = createInterface({ input });
    try {
      const pending = answerInformationNeed(rl, intake, conflict, catalog);
      input.end(answer + "\n");
      await pending;
    } finally { rl.close(); }
    expect(intake.mustCover).toEqual(answer === "yes" ? [target, other] : [other]);
    expect(intake.exclusions).toEqual(answer === "yes" ? [] : [alias]);
    expect(intake.sourceClaims?.map(claim => claim.kind)).toEqual([answer === "yes" ? "requirement" : "exclusion"]);
    expect(needs().some(need => need.code === "coverage_conflict")).toBe(false);
  });

  function durableFiles() {
    return readdirSync(dataDir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .sort()
      .map((path) => [path, readFileSync(path)] as const);
  }

  function expectUnchangedFiles(before: ReturnType<typeof durableFiles>) {
    const after = durableFiles();
    expect(after.map(([path]) => path)).toEqual(before.map(([path]) => path));
    // Compare the entire file without asking Vitest to traverse each byte.
    for (const [index, [path, bytes]] of after.entries()) {
      expect(bytes.equals(before[index]![1]), `File changed: ${path}`).toBe(true);
    }
  }

  function expectEmptyStore() {
    expect(profiles.listProfiles({ dataDir })).toEqual([]);
    expect(existsSync(dataDir)).toBe(false);
  }

  function study() {
    tracked ??= createTrackedOperations({
      dataDir, knowledgeRoot, coreRevision: "onboarding-fixture",
      bindingStorePath: join(dataDir, "intent-bindings.json"),
    });
    return tracked;
  }

  function openEpisode(profile: string, goalId: string) {
    const operation = study();
    const resumed = operation.resume({ profile, goalId, oneEpisode: true });
    expect(resumed.state).toMatchObject({ phase: "recommendation", intent: { capabilityId: "explain" } });
    if (resumed.state.phase !== "recommendation") throw new Error("Expected a recommendation.");
    const { intentBinding, intent } = resumed.state;
    const opened = operation.open({
      profile,
      intentBinding,
      promptText: `Explain how ${intent.conceptId.replaceAll("-", " ")} affects a market.`,
      criteria: [{ id: "mechanism", description: "Explain the relevant economic relationship." }],
    });
    if (opened.state.phase !== "awaiting_response" || opened.state.presentation.kind !== "question") {
      throw new Error("Expected a frozen question.");
    }
    return { attemptId: opened.receipt.attemptId, questionSeq: opened.state.presentation.seq, conceptId: intent.conceptId };
  }

  function finishEpisode(profile: string, episode: ReturnType<typeof openEpisode>) {
    const operation = study();
    const responseText = episode.conceptId === "price-elasticity"
      ? "Elasticity measures how much quantity demanded changes when price changes."
      : "When demand increases with fixed supply, the equilibrium price rises.";
    const committed = operation.commitAnswer({
      profile, attemptId: episode.attemptId, expectedQuestionSeq: episode.questionSeq, responseText,
    });
    expect(committed.state.phase).toBe("awaiting_assessment");
    const assessed = operation.assess({
      profile, attemptId: episode.attemptId, result: "correct",
      metCriterionIds: ["mechanism"], rationale: "The answer explains the expected economic relationship.",
    });
    expect(assessed.state.phase).toBe("completion");
  }

  it("collects missing learner information without creating files", () => {
    const result = onboarding.propose({ intake: {}, now });
    expect(result).toMatchObject({
      status: "collecting",
      target: null,
      proposal: {
        status: "collecting",
        unresolvedQuestions: expect.arrayContaining([
          expect.objectContaining({ code: "target_outcome", blocking: true }),
          expect.objectContaining({ subject: "targetMode", blocking: true }),
        ]),
      },
    });
    expect(result).not.toHaveProperty("confirmationToken");
    expectEmptyStore();
  });

  it("validates nested inputs and collects a usable concept or topic identity", () => {
    expect(OnboardingIntakeSchema.safeParse({ mustCover: [{ label: " " }] }).success).toBe(false);
    expect(OnboardingIntakeSchema.safeParse({ stack: [{ label: "Economics", unknownField: 1 }] }).success).toBe(false);
    expect(OnboardingIntakeSchema.safeParse({ stack: [{ label: "Economics", capabilities: ["read"] }] }).success).toBe(false);
    expect(OnboardingTargetProfileSchema.safeParse({ mode: "existing_profile", profileId: "../other" }).success).toBe(false);
    const input = {
      ...economics,
      intake: { ...economics.intake, mustCover: [{ label: "哲学", custom: true }] },
    };
    const unusable = onboarding.propose(input);
    expect(unusable).toMatchObject({ status: "collecting", proposal: { unresolvedQuestions: [
      expect.objectContaining({ code: "concept_scope", subject: "哲学", blocking: true }),
    ] } });
    const explicit = onboarding.propose({
      ...input,
      missingConcepts: [{
        coverageKey: unusable.proposal.coverage[0]!.key,
        topicId: "philosophy", topicName: "Philosophy", conceptId: "philosophy-basics", title: "哲学", difficulty: 3,
      }],
    });
    expect(explicit.status).toBe("ready_for_confirmation");
    expect(onboarding.propose({ ...economics, topic: "哲学" })).toMatchObject({
      status: "collecting",
      proposal: { unresolvedQuestions: expect.arrayContaining([expect.objectContaining({ code: "concept_scope" })]) },
    });
    expectEmptyStore();
  });

  it("previews custom Economics and provisions only after confirmation", () => {
    const inferred = onboarding.propose({ ...economics, target: undefined, topic: undefined });
    expect(inferred).toMatchObject({
      status: "ready_for_confirmation",
      target: { mode: "create_profile", displayName: economics.intake.targetOutcome },
      missingConcepts: expect.arrayContaining([expect.objectContaining({ topicId: "understand-foundational-economics" })]),
    });
    const { preview, request } = confirmation(economics);
    expect(preview.confirmationToken).toMatch(/^[a-f0-9]{64}$/);
    expect(confirmation(economics).preview.confirmationToken).toBe(preview.confirmationToken);
    expect(preview.missingConcepts).toMatchObject([
      { topicId: "economics", conceptId: "price-elasticity" },
      { topicId: "economics", conceptId: "supply-and-demand" },
    ]);
    expectEmptyStore();

    const result = onboarding.confirm({ ...request, missingConcepts: preview.missingConcepts });
    expect(result).toMatchObject({
      status: "provisioned", alreadyApplied: false, profile: { id: "economics" }, selectedProfile: "economics",
      suggestedNextOperation: { tool: "study_resume", args: { profile: "economics", goalId: result.goalId, oneEpisode: true } },
    });
    expect(result.goalId).toBe(`goal-understand-foundational-economics-${preview.confirmationToken.slice(0, 8)}`);
    expect(result.activatedObjectives.map(({ capabilityId }) => capabilityId)).toEqual(["explain", "explain"]);
    readDb("economics", (db) => {
      expect(listGoals(db)).toHaveLength(1);
      expect(getDurablePreparationContext(db, result.goalId)).toMatchObject({
        purpose: "long_term_mastery", targetOutcome: economics.intake.targetOutcome,
      });
    });
  });

  it("rejects revised scope, time, target, topic, and overrides without learner writes", () => {
    const { preview, request } = confirmation(economics);
    const variations = [
      { intake: { ...request.intake, mustCover: [{ label: "Opportunity cost", custom: true }] } },
      { planningNow: "2026-12-12T08:45:00.000Z" },
      { target: { mode: "create_profile", displayName: "Different learner" } },
      { topic: "Economic theory", missingConcepts: preview.missingConcepts },
      { missingConcepts: [{ ...preview.missingConcepts[0], difficulty: 5 }] },
    ];
    for (const changes of variations) {
      expect(() => onboarding.confirm({ ...request, ...changes })).toThrowError(expect.objectContaining({ code: "STALE_PROPOSAL" }));
      expectEmptyStore();
    }
    expect(() => onboarding.confirm({ ...request, intake: {} })).toThrowError(expect.objectContaining({ code: "PROPOSAL_INCOMPLETE" }));
    expectEmptyStore();
  });

  it("reloads the catalog and rejects changes even outside the confirmed scope", () => {
    const dir = join(knowledgeRoot, "astronomy");
    mkdirSync(dir);
    const path = join(dir, "manifest.json");
    const write = (difficulty: number) => writeFileSync(path, JSON.stringify({
      topicId: "astronomy", topicName: "Astronomy",
      concepts: [{ id: "orbits", title: "Orbits", difficulty, tags: ["space"] }],
    }));
    write(2);
    const { request } = confirmation(economics);
    write(3);
    expect(() => onboarding.confirm(request)).toThrowError(expect.objectContaining({ code: "STALE_PROPOSAL" }));
    expectEmptyStore();
  });

  it("requires explicit confirmation before provisioning", () => {
    const { request } = confirmation(economics);
    expect(() => onboarding.confirm({ ...request, confirmed: false })).toThrowError(expect.objectContaining({ code: "CONFIRMATION_REQUIRED" }));
    expectEmptyStore();
  });

  it("records claimed strengths as diagnostic planning with unknown readiness", () => {
    const priceElasticity = { label: "Price elasticity", custom: true };
    const { request } = confirmation({
      ...economics,
      intake: {
        ...economics.intake,
        strengths: [priceElasticity],
        sourceClaims: [{ source: "resume", kind: "experience", area: priceElasticity, experienceDepth: "deep" }],
      },
    });
    const result = onboarding.confirm(request);
    expect(result).toMatchObject({
      nextAction: "run_initial_diagnostics",
      diagnostics: expect.arrayContaining([expect.objectContaining({ objectiveId: "price-elasticity:explain", pending: true })]),
    });
    readDb("economics", (db) => {
      const context = getDurablePreparationContext(db, result.goalId)!;
      expect(context.objectives).toEqual(expect.arrayContaining([
        expect.objectContaining({
          conceptId: "price-elasticity", strategy: "refresh", initialDiagnosticKind: "refresh_check",
          readiness: "unknown", diagnosticPending: true,
        }),
      ]));
      expect(context.objectives.every((objective) => objective.readiness === "unknown")).toBe(true);
      expect(db.prepare("SELECT * FROM evidence_events").all()).toEqual([]);
      expect(db.prepare("SELECT * FROM review_cards").all()).toEqual([]);
    });
  });

  it("adds a second subject while preserving completed and active work", () => {
    const first = onboarding.confirm(confirmation(economics).request);
    finishEpisode("economics", openEpisode("economics", first.goalId));
    const active = openEpisode("economics", first.goalId);
    profiles.createProfile({ id: "other", displayName: "Other learner" }, { dataDir });
    profiles.selectProfile("other", { dataDir });
    const snapshot = () => readDb("economics", (db) => ({
      firstGoal: listGoals(db).find(({ id }) => id === first.goalId),
      sessions: db.prepare("SELECT * FROM sessions ORDER BY id").all(),
      attempts: db.prepare("SELECT * FROM attempts ORDER BY id").all(),
      evidence: db.prepare("SELECT * FROM evidence_events ORDER BY id").all(),
      cards: db.prepare("SELECT * FROM review_cards").all(),
    }));
    const before = snapshot();
    expect(before).toMatchObject({
      sessions: expect.arrayContaining([expect.objectContaining({ active_attempt_id: active.attemptId })]),
      attempts: expect.arrayContaining([expect.objectContaining({ id: active.attemptId })]),
      evidence: [expect.any(Object)],
      cards: [expect.any(Object)],
    });
    const { request } = confirmation(philosophy({ mode: "existing_profile", profileId: "economics" }));
    const second = onboarding.confirm(request);
    expect(second).toMatchObject({ profile: { id: "economics" }, selectedProfile: "other", alreadyApplied: false });
    expect(snapshot()).toEqual(before);
    expect(readDb("economics", (db) => listGoals(db))).toHaveLength(2);
    expect(study().resume({ profile: "economics", goalId: first.goalId, oneEpisode: true }).state)
      .toMatchObject({ phase: "awaiting_response", attemptId: active.attemptId });
  });

  it("selects a second new profile only with the learner's explicit opt-in", () => {
    expect(onboarding.confirm(confirmation(economics).request).selectedProfile).toBe("economics");
    const second = confirmation(philosophy({ mode: "create_profile", displayName: "Philosophy" }));
    expect(onboarding.confirm(second.request).selectedProfile).toBe("economics");
    const third = confirmation(philosophy({ mode: "create_profile", displayName: "New learner" }));
    expect(onboarding.confirm({ ...third.request, selectProfile: true }).selectedProfile).toBe("new-learner");
  });

  it("honors explicit nonselection and selects an existing profile when none is active", () => {
    const first = onboarding.confirm({ ...confirmation(economics).request, selectProfile: false });
    expect(first.selectedProfile).toBeNull();
    const second = confirmation(philosophy({ mode: "existing_profile", profileId: "economics" }));
    expect(onboarding.confirm(second.request).selectedProfile).toBe("economics");
  });

  it.each(["create_profile", "existing_profile"] as const)("replays %s confirmation without durable writes", (mode) => {
    const target = mode === "create_profile"
      ? economics.target
      : { mode, profileId: "economics" };
    if (mode === "existing_profile") profiles.createProfile({ id: "economics", displayName: "Economics" }, { dataDir });
    const { request } = confirmation({ ...economics, target });
    const first = onboarding.confirm({ ...request, selectProfile: false });
    const before = durableFiles();
    expect(onboarding.confirm({ ...request, selectProfile: false }).alreadyApplied).toBe(true);
    const duplicate = onboarding.confirm({
      ...request, selectProfile: true, confirmedAt: "2026-12-12T08:45:00.000Z",
    });
    expect(duplicate).toMatchObject({
      alreadyApplied: true,
      profile: first.profile,
      goalId: first.goalId,
      activatedObjectives: first.activatedObjectives,
      selectedProfile: null,
    });
    expectUnchangedFiles(before);
    readDb("economics", (db) => {
      expect(listGoals(db)).toHaveLength(1);
      expect(db.prepare("SELECT id FROM learning_objectives").all()).toHaveLength(2);
    });
    expect(profiles.listProfiles({ dataDir })).toHaveLength(1);
  });

  it("checks durable goal scope before reporting a replay", () => {
    profiles.createProfile({ id: "economics", displayName: "Economics" }, { dataDir });
    const { request } = confirmation({ ...economics, target: { mode: "existing_profile", profileId: "economics" } });
    const result = onboarding.confirm(request);
    readDb("economics", (db) => setGoalObjective(db, {
      goalId: result.goalId, objectiveId: "price-elasticity:explain", importance: "supporting",
    }));
    const before = durableFiles();
    expect(() => onboarding.confirm(request)).toThrowError(expect.objectContaining({ code: "GOAL_CONFLICT" }));
    expectUnchangedFiles(before);
  });

  it("rejects missing and occupied profile targets without writes", () => {
    const missing = confirmation(philosophy({ mode: "existing_profile", profileId: "other" }));
    expect(() => onboarding.confirm(missing.request)).toThrowError(expect.objectContaining({ code: "PROFILE_NOT_FOUND" }));
    expectEmptyStore();

    profiles.createProfile({ id: "economics", displayName: "Existing learner" }, { dataDir });
    const before = durableFiles();
    expect(() => onboarding.confirm(confirmation(economics).request)).toThrowError(expect.objectContaining({ code: "PROFILE_EXISTS" }));
    expectUnchangedFiles(before);
  });

  it("reuses matching topics and objectives without changing their evidence, cards, or projections", () => {
    const first = onboarding.confirm(confirmation(economics).request);
    finishEpisode("economics", openEpisode("economics", first.goalId));
    readDb("economics", (db) => db.prepare("UPDATE topics SET goal = 'Previous goal' WHERE id = 'economics'").run());
    const snapshot = () => readDb("economics", (db) => ({
      topics: db.prepare("SELECT * FROM topics").all(),
      concepts: db.prepare("SELECT * FROM concepts").all(),
      objectives: db.prepare("SELECT * FROM learning_objectives").all(),
      projections: db.prepare("SELECT * FROM objective_projections").all(),
      evidence: db.prepare("SELECT * FROM evidence_events").all(),
      cards: db.prepare("SELECT * FROM review_cards").all(),
    }));
    const before = snapshot();
    const { request } = confirmation({ ...economics, target: { mode: "existing_profile", profileId: "economics" } });
    const second = onboarding.confirm(request);
    expect(second.goalId).not.toBe(first.goalId);
    expect(second.activatedObjectives).toEqual(first.activatedObjectives);
    expect(snapshot()).toEqual(before);
  });

  it("reuses a saved topic of the same name, even under another subject", () => {
    onboarding.confirm(confirmation(economics).request);
    readDb("economics", (db) => {
      createTopic(db, { id: "unrelated", name: "Unrelated" });
      createConcept(db, { id: "inductive-reasoning", topicId: "unrelated", title: "Inductive reasoning", difficulty: 3, source: "onboarding_custom" });
    });
    const second = onboarding.confirm(confirmation(philosophy({ mode: "existing_profile", profileId: "economics" })).request);
    expect(second.activatedObjectives).toContainEqual(expect.objectContaining({ conceptId: "inductive-reasoning" }));
    expect(readDb("economics", (db) => getConcept(db, "inductive-reasoning")?.topic_id)).toBe("unrelated");
  });

  it.each(["source", "title"] as const)("rolls back a conflicting existing concept %s", (conflict) => {
    const first = onboarding.confirm(confirmation(economics).request);
    readDb("economics", (db) => {
      createTopic(db, { id: "unrelated", name: "Unrelated" });
      createTopic(db, { id: "philosophy", name: "Philosophy" });
      createConcept(db, {
        id: "inductive-reasoning",
        topicId: "philosophy",
        title: conflict === "title" ? "A different concept" : "Inductive reasoning",
        difficulty: 3,
        source: conflict === "source" ? "knowledge_catalog" : "onboarding_custom",
      });
    });
    const before = durableFiles();
    const input = philosophy({ mode: "existing_profile", profileId: "economics" });
    input.intake.mustCover!.push({ label: "Deductive reasoning", custom: true });
    const { request } = confirmation(input);
    expect(() => onboarding.confirm(request)).toThrow(/Existing concept metadata conflicts.*inductive-reasoning/);
    expectUnchangedFiles(before);
    expect(readDb("economics", (db) => listGoals(db).map(({ id }) => id))).toEqual([first.goalId]);
    expect(profiles.getActiveProfile({ dataDir })?.id).toBe("economics");
  });

  it("discards a new profile if provisioning fails after creating it", () => {
    const prior = profiles.createProfile({ id: "prior", displayName: "Prior learner" }, { dataDir });
    profiles.selectProfile(prior.id, { dataDir });
    const { request } = confirmation(economics);
    vi.spyOn(profiles, "selectProfile").mockImplementation(() => { throw new Error("Selection failed"); });
    expect(() => onboarding.confirm({ ...request, selectProfile: true })).toThrow("Selection failed");
    expect(profiles.listProfiles({ dataDir })).toEqual([prior]);
    expect(profiles.getActiveProfile({ dataDir })).toEqual(prior);
    expect(existsSync(join(dataDir, "profiles", "economics"))).toBe(false);
  });

  it("reports invalid custom prerequisite overrides before creating a profile", () => {
    const { preview, request } = confirmation(economics);
    const missingConcepts = [{ ...preview.missingConcepts[0]!, prerequisites: ["unknown-prerequisite"] }];
    expect(onboarding.propose({ ...economics, missingConcepts })).toMatchObject({
      status: "collecting",
      proposal: { unresolvedQuestions: [expect.objectContaining({ blocking: true, reason: expect.stringMatching(/unknown-prerequisite/) })] },
    });
    expect(() => onboarding.confirm({ ...request, missingConcepts }))
      .toThrowError(expect.objectContaining({ code: "PROPOSAL_INCOMPLETE" }));
    expectEmptyStore();
  });

  it("assigns unused default goal IDs for legacy application to an existing profile", () => {
    const { preview, request } = confirmation(economics);
    const catalog = loadKnowledgeCatalog(knowledgeRoot);
    const apply = {
      catalog,
      proposal: buildOnboardingProposal({ catalog, intake: request.intake, now }),
      intake: request.intake,
      planningNow: request.planningNow,
      confirmed: true,
      confirmedAt: now,
      profile: { id: "economics", displayName: "Economics" },
      profileStore: { dataDir },
      missingConcepts: preview.missingConcepts,
    };
    expect(applyConfirmedOnboarding({ ...apply, selectAfterApply: false }).goalId).toBe("goal-economics");
    expect(applyConfirmedOnboarding({ ...apply, targetMode: "existing_profile" }).goalId).toBe("goal-economics-2");
    expect(profiles.getActiveProfile({ dataDir })).toBeNull();
    expect(() => applyConfirmedOnboarding({ ...apply, targetMode: "existing_profile", goalId: "goal-economics" }))
      .toThrow("Goal already exists");
    expect(() => applyConfirmedOnboarding({ ...apply, targetMode: "existing_profile", goalId: "../economics" }))
      .toThrow("Goal ID must use lowercase");
  });

  it("completes a tracked Economics episode through the Core operations", () => {
    const result = onboarding.confirm(confirmation(economics).request);
    const episode = openEpisode(result.profile.id, result.goalId);
    finishEpisode(result.profile.id, episode);
    readDb(result.profile.id, (db) => {
      expect(db.prepare("SELECT retrieval_valid FROM evidence_events WHERE objective_id = ?").all(`${episode.conceptId}:explain`))
        .toEqual([{ retrieval_valid: 1 }]);
      expect(db.prepare("SELECT objective_id FROM review_cards").all()).toEqual([{ objective_id: `${episode.conceptId}:explain` }]);
      expect(db.pragma("foreign_key_check")).toEqual([]);
    });
  });
});
