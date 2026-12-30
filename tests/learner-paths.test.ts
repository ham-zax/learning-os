import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLearningOsRuntime, type LearningOsRuntime } from "../src/runtime.js";

/** Everything around the lesson itself, through the public tools only. */
describe("paths around a lesson", () => {
  let dir: string;
  let runtime: LearningOsRuntime;
  let scope: { profile: string; goalId: string };
  const call = async (tool: string, args: unknown = {}) => await runtime.callTool(tool, args) as any;
  const git = (...args: string[]) => execFileSync("git", ["-C", join(dir, "repo"), "-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" }).trim();

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-09-14T18:00:00Z"));
    dir = mkdtempSync(join(tmpdir(), "learner-paths-"));
    mkdirSync(join(dir, "repo"));
    writeFileSync(join(dir, "repo", "pool.ts"), "export const size = 4;\nexport const idle = 30;\n");
    git("init", "-q");
    git("add", ".");
    git("commit", "-qm", "init");
    runtime = createLearningOsRuntime({ dataDir: join(dir, "store"), bindingStorePath: join(dir, "store", "bindings.json"),
      reposConfig: { repos: { shop: { repoPath: join(dir, "repo"), commit: git("rev-parse", "HEAD"), allowedPaths: ["pool.ts"] } } },
      coreRevision: "test", env: {} });
    const shown = await call("study_onboard", { action: "propose", topic: "System design",
      target: { mode: "create_profile", displayName: "Me" },
      intake: { targetOutcome: "Pass backend interviews", purpose: "interview", deadlineAt: null,
        availability: { minutesPerDay: 30, daysPerWeek: 5 }, mustCover: ["Caching"] } });
    const plan = await call("study_onboard", { action: "confirm", confirmed: true, confirmationToken: shown.confirmationToken });
    scope = { profile: plan.selectedProfile, goalId: plan.goalId };
  });
  afterEach(() => {
    runtime.close();
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  });

  async function open(extra: object = {}) {
    const { state } = await call("study_resume", { ...scope, oneEpisode: true, ...extra });
    const opened = await call("study_open", { ...scope, intentBinding: state.intentBinding, promptText: `Explain ${state.intent.objectiveId}.`,
      criteria: [{ id: "m", description: "names the mechanism" }] });
    return { topic: state.intent.conceptId as string, attemptId: opened.state.attemptId as number, seq: opened.state.currentQuestionSeq as number };
  }
  async function finish({ attemptId, seq }: { attemptId: number; seq: number }) {
    await call("study_respond", { ...scope, action: "commit", attemptId, expectedQuestionSeq: seq, responseText: "My answer." });
    return await finishAssess(attemptId);
  }
  async function finishAssess(attemptId: number) {
    return await call("study_assess", { ...scope, attemptId, result: "correct", rationale: "Checked.", metCriterionIds: ["m"] });
  }

  it("adds topics to the learner's goal instead of making a second one", async () => {
    await finish(await open());
    const separate = await call("study_onboard", { action: "propose", target: { mode: "existing_profile", profileId: scope.profile },
      intake: { targetOutcome: "Pass backend interviews", purpose: "interview", deadlineAt: null,
        availability: { minutesPerDay: 30, daysPerWeek: 5 }, mustCover: ["Database Indexing"] } });
    expect(separate.existingGoalGuidance).toContain(scope.goalId);

    // Only the new topics are needed, and they may build on topics already in the goal.
    const added = await call("study_onboard", { action: "propose", extendGoalId: scope.goalId, buildsOn: [{ topic: "Cost tuning", needs: ["Caching"] }],
      intake: { mustCover: ["Database Indexing", { label: "Cost tuning", custom: true }] } });
    expect(added).not.toHaveProperty("existingGoalGuidance");
    const confirm = { action: "confirm", confirmed: true, confirmationToken: added.confirmationToken };
    expect(await call("study_onboard", confirm)).toMatchObject({ goalId: scope.goalId, alreadyApplied: false });
    expect(await call("study_onboard", confirm)).toMatchObject({ goalId: scope.goalId, alreadyApplied: true });
    expect((await call("study_profile", { action: "goals", profile: scope.profile })).goals).toHaveLength(1);
    expect((await call("study_status")).goal).toMatchObject({ doneWithoutHelp: ["Scalability Fundamentals"], minutesPerDay: 30,
      topicsInPlan: ["Caching", "Database Indexing", "Cost tuning", "Scalability Fundamentals", "SQL Fundamentals"] });
    await expect(call("study_onboard", { action: "propose", extendGoalId: "nope", intake: { mustCover: ["Caching"] } }))
      .rejects.toMatchObject({ code: "GOAL_NOT_FOUND" });

    // A separate goal is still possible, and status then tells the goals apart by topic.
    await call("study_onboard", { action: "confirm", confirmed: true, confirmationToken: separate.confirmationToken });
    const status = await call("study_status");
    expect(status).toMatchObject({ goal: null, goalChoice: expect.any(String) });
    expect(status.goals.map((goal: any) => goal.topicsInPlan.length).sort()).toEqual([2, 5]);
  });

  it("lets the learner park an exercise, work on something else, and come back", async () => {
    await call("study_onboard", { action: "confirm", confirmed: true, confirmationToken: (await call("study_onboard", { action: "propose",
      extendGoalId: scope.goalId, intake: { mustCover: ["Database Indexing"] } })).confirmationToken });
    const parked = await open();
    const { nextStep } = await call("study_lifecycle", { ...scope, action: "park", attemptId: parked.attemptId });
    const other = await call(nextStep.workOnSomethingElse.tool, nextStep.workOnSomethingElse.args);
    expect(other.state).toMatchObject({ phase: "recommendation" });
    expect(other.state.intent.conceptId).not.toBe(parked.topic);
    await finish(await open({ resumeParked: false }));
    expect((await call(nextStep.returnToThis.tool, nextStep.returnToThis.args)).state).toMatchObject({ attemptId: parked.attemptId });
    const dropped = await call("study_lifecycle", { ...scope, action: "abandon", attemptId: parked.attemptId });
    expect(dropped.nextStep).toMatchObject({ kind: "recommend", topic: expect.any(String) });
  });

  it("rehearses studied topics in a mock interview, and says so when there are none", async () => {
    const early = await call("study_resume", { ...scope, oneEpisode: true, deliveryContext: "mock" });
    expect(early.whyNow).toContain("You have not studied Scalability Fundamentals yet");
    expect(early.teachingGuidance.situations).toContain("interview_mock");
    await finish(await open());
    // Caching is next to learn, but a mock tests what was studied.
    expect((await call("study_resume", { ...scope, oneEpisode: true })).state.intent.conceptId).toBe("caching");
    const mock = await call("study_resume", { ...scope, oneEpisode: true, deliveryContext: "mock" });
    expect(mock.state.intent).toMatchObject({ conceptId: "scalability", deliveryContext: "mock" });
    expect(mock.whyNow).toContain("mock practice on Scalability Fundamentals");
  });

  it("offers readable files when a code question matches none, and saves code with only the token", async () => {
    expect(await call("teach_codebase", { repo: "shop", question: "why is the site slow at noon?" }))
      .toMatchObject({ status: "needs_source", availablePaths: ["pool.ts"] });
    expect(await call("teach_codebase", { repo: "other", question: "why?" })).toMatchObject({ availableRepos: ["shop"] });
    const shown = await call("study_capture", { action: "propose", repo: "shop", path: "pool.ts", title: "Pool size", problem: "Requests queued." });
    const confirm = { action: "confirm", confirmed: true, confirmationToken: shown.confirmationToken };
    expect(await call("study_capture", confirm)).toMatchObject({ status: "captured", goalId: scope.goalId });
    expect(await call("study_capture", confirm)).toMatchObject({ alreadyCaptured: true });
    await expect(call("study_capture", { ...confirm, confirmationToken: "0".repeat(64) })).rejects.toMatchObject({ code: "PROPOSAL_NOT_FOUND" });
  });

  it("explains settings mistakes, guides notes, and keeps status short", async () => {
    await expect(call("study_settings", scope)).rejects.toThrow("Pass one setting to change");
    await expect(call("study_settings", { ...scope, focusObjectiveIds: ["nope"] })).rejects.toMatchObject({
      code: "INVALID_ARGUMENT", message: expect.stringContaining("caching:design") });
    const note = { scopeKind: "concept", scopeId: "scalability" };
    const context = await call("study_notes", { action: "get_context", ...note });
    expect(context.guidance.join(" ")).toContain("mistakes they made");
    expect(context).not.toHaveProperty("openExercises");
    // Notes must not print the answer to an exercise the learner still has to do.
    const exercise = await open();
    expect(await call("study_notes", { action: "get_context", ...note })).toMatchObject({ openExercises: ["Scalability Fundamentals"] });
    await finish(exercise);
    expect(await call("study_notes", { action: "get_context", ...note })).not.toHaveProperty("openExercises");
    await call("study_notes", { action: "save", ...note, title: "Scaling", markdown: "Add servers behind a balancer." });
    const [listed] = (await call("study_status")).recentRevisionNotes;
    expect(listed).toMatchObject({ title: "Scaling", stale: false });
    expect(listed).not.toHaveProperty("markdown");
  });

  it("remembers the level the learner gave when the plan was made", async () => {
    const plan = async (id: string, existingExperience: object[]) => {
      const { confirmationToken } = await call("study_onboard", { action: "propose", target: { mode: "create_profile", id, displayName: id },
        intake: { targetOutcome: "Pass backend interviews", purpose: "interview", deadlineAt: null,
          availability: { minutesPerDay: 30, daysPerWeek: 5 }, mustCover: ["Caching"], existingExperience } });
      const { goalId } = await call("study_onboard", { action: "confirm", confirmed: true, confirmationToken });
      return await call("study_resume", { profile: id, goalId, oneEpisode: true });
    };
    const caching = { label: "Caching", topicId: "system-design", conceptId: "caching", depth: "none" };
    // The plan starts with the foundation, which the learner did not mention.
    const first = await plan("said", [caching]);
    expect(first.state.intent.conceptId).toBe("scalability");
    expect(first.learnerLevel).toContain("basics on Caching when the plan was made. Treat Scalability Fundamentals the same way. Do not ask");
    vi.setSystemTime(new Date("2026-09-14T18:20:00Z"));
    const saved = scope; scope = { profile: "said", goalId: first.state.goalId };
    await finish(await open());
    expect((await call("study_resume", { ...scope, oneEpisode: true })).learnerLevel).toContain("already said Caching is new or rusty");
    scope = saved;
    expect(await plan("said-none", [])).not.toHaveProperty("learnerLevel");
  });

  it("ties lessons to the learner's own code only when the goal names it", async () => {
    expect(await call("study_resume", { ...scope, oneEpisode: true })).not.toHaveProperty("goalCode");
    const { confirmationToken } = await call("study_onboard", { action: "propose", target: { mode: "create_profile", id: "code", displayName: "Code" },
      intake: { targetOutcome: "Prepare for a code review of shop covering its pool", purpose: "role_readiness", deadlineAt: null,
        availability: { minutesPerDay: 30, daysPerWeek: 5 }, mustCover: ["Caching"] } });
    const { goalId } = await call("study_onboard", { action: "confirm", confirmed: true, confirmationToken });
    const { goalCode } = await call("study_resume", { profile: "code", goalId, oneEpisode: true });
    expect(goalCode).toMatchObject({ repo: "shop", paths: ["pool.ts"] });
    expect(goalCode.guidance.join(" ")).toContain("focusPath");
  });

  it("lets the teacher pick a library topic by meaning when no words match", async () => {
    const question = "one script hammered our signup page and knocked it over, how do I cap that?";
    const missed = await call("teach_topic", { question });
    expect(missed.curriculumMatch).toBeNull();
    expect(missed.closestTopics).toHaveLength(8);
    expect(missed.closestTopics[0]).toEqual({ id: expect.stringMatching(/^[a-z-]+\/[a-z0-9-]+$/u), about: expect.any(String) });
    const retry = await call("teach_topic", { question: "if a payment times out and the client retries, how do we not charge twice?" });
    expect(retry.closestTopics.map(({ id }: { id: string }) => id)).toContain("backend-systems/retries-idempotency-and-uncertain-outcomes");
    expect(missed.libraryTopics["system-design"].split(" ")).toContain("rate-limiting");
    expect(missed.libraryGuidance).toContain("exact subject/topic ID");
    const picked = await call("teach_topic", { question: `system-design/rate-limiting ${question}` });
    expect(picked.curriculumMatch).toMatchObject({ topicId: "system-design", conceptId: "rate-limiting" });
    expect(picked).not.toHaveProperty("libraryTopics");
    expect((await call("teach_topic", { question: "how do I redirect input/output streams in zsh?" })).curriculumMatch).toBeNull();
  });

  it("does not call a studied topic new when the plan has a second skill for it", async () => {
    const { confirmationToken } = await call("study_onboard", { action: "propose", target: { mode: "create_profile", id: "two", displayName: "Two" },
      intake: { targetOutcome: "Understand scaling", purpose: "role_readiness", deadlineAt: null, availability: { minutesPerDay: 30, daysPerWeek: 5 },
        mustCover: [{ label: "Scalability", topicId: "system-design", conceptId: "scalability", capabilities: ["explain", "design"] }] } });
    const { goalId } = await call("study_onboard", { action: "confirm", confirmed: true, confirmationToken });
    scope = { profile: "two", goalId };
    const { nextStep } = await finish(await open());
    expect(nextStep).toMatchObject({ topic: "Scalability Fundamentals", why: expect.stringContaining("already worked on Scalability Fundamentals. This practises another skill in it") });
  });

  it("tells a new chat what the learner last answered, and names a wrong field", async () => {
    expect((await call("study_status")).lastAnswer).toBeNull();
    await finish(await open());
    expect((await call("study_status")).lastAnswer).toMatchObject({ topic: "Scalability Fundamentals",
      question: expect.stringContaining("Explain scalability"), answer: "My answer.", result: "correct" });
    expect((await call("study_status", { ...scope, view: "progress" })).lastAnswer).toMatchObject({ answer: "My answer." });
    const intake = { targetOutcome: "Pass interviews", purpose: "interview", deadlineAt: null, availability: { minutesPerDay: 30, daysPerWeek: 5 } };
    await expect(call("study_onboard", { action: "propose", intake: { ...intake, target: {}, privateText: 1 } }))
      .rejects.toThrow(/intake: Unrecognized field\(s\): target\. /u);
    expect(await call("study_onboard", { action: "propose", target: { mode: "create_profile", displayName: "Weak" }, intake: { ...intake,
      mustCover: ["Caching"], sourceClaims: [{ source: "user_statement", kind: "weakness", area: "Caching", experienceDepth: "none" }] } }))
      .toMatchObject({ status: "ready_for_confirmation" });
  });

  it("teaches topics in the order the plan asked for them, not by name", async () => {
    const topics = ["Zero to caching basics", "Read strategies", "Avoiding stale entries"];
    const { confirmationToken } = await call("study_onboard", { action: "propose", target: { mode: "create_profile", id: "ordered", displayName: "Ordered" },
      intake: { targetOutcome: "Pass interviews", purpose: "interview", deadlineAt: null, availability: { minutesPerDay: 30, daysPerWeek: 5 },
        mustCover: topics.map((label) => ({ label, custom: true, capabilities: ["debug", "explain"] })) } });
    const { goalId } = await call("study_onboard", { action: "confirm", confirmed: true, confirmationToken });
    scope = { profile: "ordered", goalId };
    expect((await call("study_status", scope)).goal.topicsInPlan).toEqual(topics);
    const { state } = await call("study_resume", { ...scope, oneEpisode: true });
    expect(state.intent).toMatchObject({ conceptId: "zero-to-caching-basics", capabilityId: "explain" });
  });

  it("names the call that saves the work at each step of a lesson", async () => {
    expect((await call("study_resume", { ...scope, oneEpisode: true })).nextCall).toContain("study_open");
    const { attemptId, seq } = await open();
    await call("study_assist", { ...scope, kind: "teach_first", attemptId, explanation: "Add machines, or a bigger one." });
    expect((await call("study_resume", { ...scope, oneEpisode: true })).nextCall).toContain("study_respond");
    const committed = await call("study_respond", { ...scope, action: "commit", attemptId, expectedQuestionSeq: seq, responseText: "My answer." });
    expect(committed.nextCall).toContain("study_assess");
    expect(await finishAssess(attemptId)).not.toHaveProperty("nextCall");
  });

  it("labels only the tools that never change learner data as read-only", () => {
    expect(runtime.getTools().filter((tool) => tool.annotations?.readOnlyHint).map((tool) => tool.name))
      .toEqual(["teach_topic", "teach_codebase", "study_status"]);
  });
});
