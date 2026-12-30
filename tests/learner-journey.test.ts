import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLearningOsRuntime, type LearningOsRuntime } from "../src/runtime.js";

/** One learner across several days, through the public tools only. */
describe("learner journey across sessions", () => {
  let dir: string;
  let runtime: LearningOsRuntime;
  let profile: string;
  let goalId: string;
  const call = async (tool: string, args: unknown = {}) => await runtime.callTool(tool, args) as any;
  const resume = () => call("study_resume", { oneEpisode: true });

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-09-14T18:00:00Z"));
    dir = mkdtempSync(join(tmpdir(), "learner-journey-"));
    runtime = createLearningOsRuntime({ dataDir: join(dir, "store"), reposConfig: { repos: {} },
      bindingStorePath: join(dir, "store", "bindings.json"), coreRevision: "test", env: {} });
    const intake = { targetOutcome: "Pass backend interviews", purpose: "interview", deadlineAt: null,
      availability: { minutesPerDay: 30, daysPerWeek: 5 }, mustCover: ["Caching"] };
    const proposed = await call("study_onboard", { action: "propose", topic: "System design",
      target: { mode: "create_profile", displayName: "Me" }, intake });
    expect(proposed.proposal.coverage.map((item: any) => item.label)).toEqual(["Caching", "Scalability Fundamentals"]);
    const confirmed = await call("study_onboard", { action: "confirm", confirmed: true, confirmationToken: proposed.confirmationToken });
    profile = confirmed.selectedProfile;
    goalId = confirmed.goalId;
  });
  afterEach(() => {
    runtime.close();
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  });

  async function study(options: { taught?: boolean; correct?: boolean } = {}, scope = { profile, goalId }) {
    const { taught = false, correct = true } = options;
    const offered = await call("study_resume", { ...scope, oneEpisode: true });
    const { intent, intentBinding } = offered.state;
    const day = new Date().toISOString();
    const opened = await call("study_open", { ...scope, intentBinding, promptText: `Explain ${intent.objectiveId} on ${day}.`,
      criteria: [{ id: "m", description: "names the mechanism" }],
      taskIdentity: { familyId: `${intent.conceptId}-${day.slice(0, 13)}`, transferBasis: "A different case." } });
    const attemptId = opened.state.attemptId;
    if (taught) {
      await call("study_assist", { ...scope, kind: "teach_first", attemptId, requestText: "It is new to me.",
        explanation: "A simpler example.", exposureType: "worked_example_shown" });
    }
    await call("study_respond", { ...scope, action: "commit", attemptId,
      expectedQuestionSeq: opened.state.currentQuestionSeq, responseText: "My answer." });
    const assessed = await call("study_assess", { ...scope, attemptId, result: correct ? "correct" : "incorrect",
      rationale: "Checked.", metCriterionIds: correct ? ["m"] : [] });
    return { offered, opened, assessed };
  }

  it("teaches the foundation, opens the requested topic, then brings both back for a check without help", async () => {
    const first = await study({ taught: true });
    expect(first.offered.state).toMatchObject({ intent: { conceptId: "scalability" }, pedagogy: { stage: "worked_example" } });
    expect(first.offered.whyNow).toBe("Scalability Fundamentals comes first because Caching builds on it.");
    expect(first.offered.topicNotes).toMatchObject({ sourceRef: "knowledge/system-design/scalability.md" });
    expect(first.opened.state.presentation.markdown.match(/Explain scalability/gu)).toHaveLength(1);
    // The day it ends, the lesson says what is next and when this topic returns.
    expect(first.assessed.nextStep).toMatchObject({ kind: "recommend", topic: "Caching",
      thisTopicReturns: "2026-09-15T14:00:00.000Z", thisTopicReturnsWhen: "tomorrow", suggestedNextOperation: { tool: "study_resume" } });

    vi.setSystemTime(new Date("2026-09-14T18:20:00Z"));
    const second = await study({ taught: true });
    expect(second.offered.state.intent.conceptId).toBe("caching");
    expect(second.assessed.nextStep).toMatchObject({ kind: "done_for_now", why: expect.stringContaining("good place to stop") });
    expect(await call("study_status")).toMatchObject({ dueCount: 0, goal: { readyToCheck: [], lastStudied: "earlier today" } });

    vi.setSystemTime(new Date("2026-09-15T18:00:00Z"));
    expect(await call("study_status")).toMatchObject({ dueCount: 2, goal: {
      practisedWithHelp: ["Caching", "Scalability Fundamentals"], doneWithoutHelp: [],
      readyToCheck: ["Caching", "Scalability Fundamentals"], lastStudied: "yesterday",
    } });
    // Topics return in the order they were taught and promised.
    const oldest = await study();
    expect(oldest.offered.state.intent).toMatchObject({ conceptId: "scalability", reasonKind: "due_retrieval" });
    const check = await study();
    expect(check.offered.state).toMatchObject({ pedagogy: { stage: "independent" },
      intent: { conceptId: "caching", reasonKind: "due_retrieval", novelty: "variant", requiresChangedSurface: true } });
    expect(check.offered.whyNow).toBe("You learned Caching with help yesterday. This short check, without hints, shows what stuck.");
    // The teacher sees what was covered, so the check tests nothing new.
    expect(check.offered.lastLesson).toMatchObject({ when: "yesterday", taught: expect.stringContaining("A simpler example."), answer: "My answer." });
    // An unaided success is reviewed days later, never minutes later.
    expect(Date.parse(check.assessed.nextStep.thisTopicReturns) - Date.now()).toBeGreaterThanOrEqual(86_400_000);
    expect((await call("study_status")).goal).toMatchObject({ doneWithoutHelp: ["Caching", "Scalability Fundamentals"], practisedWithHelp: [] });
  });

  it("never calls an answer given without help practice with help", async () => {
    await study({ taught: true });
    expect((await call("study_status")).goal).not.toHaveProperty("triedWithoutHelp");
    vi.setSystemTime(new Date("2026-09-15T18:00:00Z"));
    const check = await study({ correct: false });
    expect(check.offered.state.intent).toMatchObject({ conceptId: "scalability", reasonKind: "due_retrieval" });
    expect((await call("study_status")).goal).toMatchObject({
      triedWithoutHelp: ["Scalability Fundamentals"], practisedWithHelp: [], doneWithoutHelp: [] });
  });

  it("gives a timed session room for a returning design check", async () => {
    await study({ taught: true });
    await study({ taught: true });
    vi.setSystemTime(new Date("2026-09-16T18:00:00Z"));
    const timed = await call("study_resume", { minutes: 30 });
    expect(timed.state.intent).toMatchObject({ conceptId: "caching", taskForm: "design", reasonKind: "due_retrieval" });
  });

  it("keeps the next topic closed while a foundation answer is wrong", async () => {
    const failed = await study({ taught: true, correct: false });
    expect(failed.assessed.state.phase).toBe("feedback_repair");
    expect(failed.assessed.topicNotes.pitfalls ?? failed.assessed.topicNotes.keyPoints).toBeTruthy();
    expect(failed.assessed.nextStep).toBeUndefined();
    await call("study_repair", { profile, goalId, action: "close_feedback", attemptId: failed.assessed.state.attemptId });
    expect((await resume()).state.intent.conceptId).toBe("scalability");
  });

  it("links an ad-hoc question to the goal that contains it, without recording anything", async () => {
    const linked = await call("teach_topic", { question: "what is caching" });
    expect(linked).toMatchObject({ tracked: false, persistence: "none",
      learningGoal: { profile, goalId, topic: "Caching", standing: "in the plan, not started" } });
    expect(linked.teachingDirective.join(" ")).toContain("offer to practise it there");
    expect(linked.learningGoal).not.toHaveProperty("openAttemptId");

    const outside = await call("teach_topic", { question: "what is a javascript closure" });
    expect(outside).not.toHaveProperty("learningGoal");
    expect(outside.teachingDirective.join(" ")).not.toContain("learningGoal");
    expect((await call("study_status")).reliance.totalGradableEvidence).toBe(0);
  });

  it("warns the teacher when an ad-hoc question touches an unfinished exercise", async () => {
    const { state } = await resume();
    const opened = await call("study_open", { profile, goalId, intentBinding: state.intentBinding,
      promptText: "Why add a second server?", criteria: [{ id: "m", description: "capacity" }] });
    const linked = await call("teach_topic", { question: "explain scalability fundamentals" });
    expect(linked.learningGoal).toMatchObject({ openAttemptId: opened.state.attemptId });
    // Nothing was answered yet, so it is not called unfinished work.
    expect((await call("study_status")).nextStep).toMatchObject({ kind: "resume", topic: "Scalability Fundamentals",
      why: "Scalability Fundamentals is open and waiting for your first answer." });
  });

  it("explains what to change when a plan or lesson call is wrong", async () => {
    const intake = { targetOutcome: "Learn economics", purpose: "long_term_mastery", deadlineAt: null, availability: { minutesPerDay: 20, daysPerWeek: 3 },
      mustCover: [{ label: "Price elasticity", custom: true }] };
    const target = { mode: "create_profile", displayName: "Economics" };
    await expect(call("study_onboard", { action: "propose", target, intake: { ...intake, purpose: "interviews" } }))
      .rejects.toMatchObject({ code: "INVALID_ARGUMENT", message: expect.stringContaining('intake.purpose: Expected one of: "interview"') });
    const shown = await call("study_onboard", { action: "propose", topic: "Economics", target, intake });
    // Echoing a changed plan is refused; the token alone saves exactly what the learner approved.
    await expect(call("study_onboard", { action: "confirm", confirmed: true, confirmationToken: shown.confirmationToken,
      planningNow: shown.planningNow, target, intake: { ...intake, targetOutcome: "Something else" } }))
      .rejects.toMatchObject({ code: "STALE_PROPOSAL", details: { recovery: expect.stringContaining("only confirmationToken") } });
    await expect(call("study_onboard", { action: "confirm", confirmed: false, confirmationToken: shown.confirmationToken }))
      .rejects.toMatchObject({ code: "CONFIRMATION_REQUIRED" });
    await expect(call("study_onboard", { action: "confirm", confirmed: true, confirmationToken: "0".repeat(64) }))
      .rejects.toMatchObject({ code: "PROPOSAL_NOT_FOUND", details: { recovery: expect.stringContaining("propose") } });
    expect(await call("study_onboard", { action: "confirm", confirmed: true, confirmationToken: shown.confirmationToken }))
      .toMatchObject({ status: "provisioned", profile: { displayName: "Economics" } });

    // A teacher's own time estimate must not block a lesson.
    const { state } = await call("study_resume", { profile, goalId, oneEpisode: true });
    const task = { profile, goalId, promptText: "Why add a second server?", criteria: [{ id: "m", description: "capacity" }] };
    await expect(call("study_open", { ...task, intentBinding: "ib_unknown" }))
      .rejects.toMatchObject({ code: "INTENT_MISMATCH", details: { recovery: expect.stringContaining("study_resume") } });
    expect(await call("study_open", { ...task, intentBinding: state.intentBinding, minutes: 25 }))
      .toMatchObject({ state: { phase: "awaiting_response" } });
  });

  it("brings an overdue topic back before starting a new one", async () => {
    await study();
    await study({ taught: true });
    vi.setSystemTime(new Date("2026-09-24T18:00:00Z"));
    const status = await call("study_status", { view: "progress", goalId });
    expect(status).toMatchObject({ summary: { readyToCheck: ["Caching", "Scalability Fundamentals"] }, nextStep: { kind: "recommend" } });
    const offered = await resume();
    expect(offered.state.intent.reasonKind).toBe("due_retrieval");
    expect(status.nextStep.topic).toBe(offered.whyNow.match(/Caching|Scalability Fundamentals/u)?.[0]);
  });

  it("lets an experienced learner start the topic they asked for", async () => {
    const claim = (label: string) => ({ label, depth: "deep" });
    const shown = await call("study_onboard", { action: "propose", topic: "System design",
      target: { mode: "create_profile", displayName: "Expert" },
      intake: { targetOutcome: "Pass senior interviews", purpose: "interview", deadlineAt: null,
        availability: { minutesPerDay: 30, daysPerWeek: 5 }, mustCover: ["Caching", "Database Indexing"],
        strengths: ["Caching", "Database Indexing"], existingExperience: [claim("Caching"), claim("Database Indexing")] } });
    const plan = await call("study_onboard", { action: "confirm", confirmed: true, confirmationToken: shown.confirmationToken });
    const own = { profile: plan.profile.id, goalId: plan.goalId };
    const { state } = await call("study_resume", { ...own, oneEpisode: true });
    expect(state).toMatchObject({ phase: "recommendation", intent: { capabilityId: "design" }, pedagogy: { stage: "independent" } });
  });

  it("teaches the foundation first in a subject outside the library", async () => {
    const own = (label: string) => ({ label, custom: true });
    const request = (extra: object = {}) => ({ action: "propose", topic: "Economics",
      target: { mode: "create_profile", displayName: "Economics" }, ...extra,
      intake: { targetOutcome: "Pass the economics exam", purpose: "long_term_mastery", deadlineAt: null,
        availability: { minutesPerDay: 30, daysPerWeek: 5 }, mustCover: [own("Price elasticity"), own("Supply and demand")],
        sourceClaims: [{ source: "user_statement", kind: "requirement", area: own("Price elasticity"), importance: "core" }] } });

    // Naming a topic says nothing about knowing it, so the teacher still asks, and also asks for the order.
    const unordered = await call("study_onboard", request());
    expect(unordered).toMatchObject({ levelGuidance: expect.any(String), orderGuidance: expect.stringContaining("buildsOn") });

    const order = (topic: string, ...needs: string[]) => ({ topic, needs });
    const circular = await call("study_onboard", request({ buildsOn: [
      order("Price elasticity", "Supply and demand"), order("Supply and demand", "Price elasticity")] }));
    expect(circular).toMatchObject({ status: "collecting" });
    expect(circular).not.toHaveProperty("confirmationToken");
    expect(await call("study_onboard", request({ buildsOn: [order("Price elasticity", "Algebra")] }))).toMatchObject({ status: "collecting",
      proposal: { unresolvedQuestions: [expect.objectContaining({ subject: "Algebra", reason: expect.stringContaining("not in the plan") })] } });

    const shown = await call("study_onboard", request({ buildsOn: [order("price elasticity", "Supply and Demand")] }));
    expect(shown).not.toHaveProperty("orderGuidance");
    const plan = await call("study_onboard", { action: "confirm", confirmed: true, confirmationToken: shown.confirmationToken });
    const scope = { profile: plan.profile.id, goalId: plan.goalId };
    const first = await study({ taught: true }, scope);
    expect(first.offered).toMatchObject({ whyNow: "Supply and demand comes first because Price elasticity builds on it.",
      state: { intent: { conceptId: "supply-and-demand" }, pedagogy: { stage: "worked_example" } } });
    expect(first.assessed.nextStep).toMatchObject({ topic: "Price elasticity" });
  });

  it("never contradicts itself about a topic that was answered without help", async () => {
    await study();
    const caching = await study();
    // Both are answered and scheduled, so anything more today is extra.
    expect(caching.assessed.nextStep).toMatchObject({ kind: "done_for_now", thisTopicReturns: expect.any(String) });
    expect((await resume()).whyNow).toMatch(/^You answered .+ without help earlier today\. .+ optional\.$/u);
  });

  it("puts each topic under one heading, and an open first exercise is not \"not started\"", async () => {
    const { state } = await resume();
    await call("study_open", { profile, goalId, intentBinding: state.intentBinding,
      promptText: "Why add a second server?", criteria: [{ id: "m", description: "capacity" }] });
    expect((await call("study_status")).goal).toMatchObject({
      inProgress: ["Scalability Fundamentals"], notStarted: ["Caching"], doneWithoutHelp: [], practisedWithHelp: [] });
  });

  it("offers the topic itself when a short plan leaves out its prerequisite", async () => {
    const shown = await call("study_onboard", { action: "propose", topic: "System design",
      target: { mode: "create_profile", displayName: "Urgent" },
      intake: { targetOutcome: "Interview this week", purpose: "interview", deadlineAt: "2026-09-17",
        availability: { minutesPerDay: 60, daysPerWeek: 7 }, mustCover: ["Caching"] } });
    expect(shown.proposal.coverage.map((item: any) => item.label)).toEqual(["Caching"]);
    const plan = await call("study_onboard", { action: "confirm", confirmed: true, confirmationToken: shown.confirmationToken });
    const { state } = await call("study_resume", { profile: plan.profile.id, goalId: plan.goalId, oneEpisode: true });
    expect(state).toMatchObject({ phase: "recommendation", intent: { conceptId: "caching" } });

    // A wrong answer must not close the topic for good, because the plan has nothing else to offer.
    const own = { profile: plan.profile.id, goalId: plan.goalId };
    const failed = await study({ correct: false }, own);
    await call("study_repair", { ...own, action: "close_feedback", attemptId: failed.assessed.state.attemptId });
    vi.setSystemTime(new Date("2026-09-16T18:00:00Z"));
    expect(await call("study_resume", { ...own, oneEpisode: true }))
      .toMatchObject({ state: { phase: "recommendation", intent: { conceptId: "caching" } } });
  });

  it("stops asking for the level once the learner keeps answering without help", async () => {
    const shown = await call("study_onboard", { action: "propose", topic: "System design",
      target: { mode: "create_profile", displayName: "Fast" },
      intake: { targetOutcome: "Interviews", purpose: "interview", deadlineAt: null,
        availability: { minutesPerDay: 30, daysPerWeek: 5 }, mustCover: ["Caching", "Database Indexing"] } });
    expect(shown.levelGuidance).toContain("how well they know these topics");
    const plan = await call("study_onboard", { action: "confirm", confirmed: true, confirmationToken: shown.confirmationToken });
    const own = { profile: plan.profile.id, goalId: plan.goalId };
    expect((await study({}, own)).offered).not.toHaveProperty("learnerLevel");
    await study({}, own);
    const third = await call("study_resume", { ...own, oneEpisode: true });
    expect(third.learnerLevel).toContain("Do not ask whether the topic is new or rusty");
  });
});
