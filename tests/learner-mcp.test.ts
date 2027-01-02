import { execFileSync } from "node:child_process";
import { backupLearnerStore, restoreLearnerStore } from "../src/profile/index.js";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { createLearningOsRuntime } from "../src/runtime.js";
import { privateStore } from "../src/learner/private-store.js";
import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import type { Server } from "node:http";
import { request } from "node:http";
import Database from "better-sqlite3";
import { createLearningOsHttpServer, createHostedListeners } from "../src/mcp-http.js";

const bearerToken = "synthetic-key-used-only-in-test";
const roots: string[] = [];
const servers = new Set<Server>();
const old = /study_(onboard|capture|resume|profile|open|respond|assess|assist|repair|settings|notes|status|lifecycle)|teach_(topic|codebase)/;
async function listen(server: Server) {
  servers.add(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error("No test address");
  return "http://127.0.0.1:" + address.port;
}
async function close(server: Server) {
  server.close();
  await once(server, "close");
  servers.delete(server);
}
afterEach(async () => {
  await Promise.all(Array.from(servers, close));
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true });
});
function temp() {
  const dir = mkdtempSync(join(tmpdir(), "learner-test-"));
  roots.push(dir);
  return dir;
}
const headers = { authorization: "Bearer " + bearerToken, "content-type": "application/json", accept: "application/json" };
function body(method: string, params: object) {
  return JSON.stringify({ jsonrpc: "2.0", method, params, id: 1 });
}
async function rpc(url: string, method: string, params = {}) {
  const response = await fetch(url, { method: "POST", headers, body: body(method, params) });
  expect(response.status).toBe(200);
  return (await response.json()).result;
}
function client(url: string) {
  return async (name: string, args: object = {}, error = false) => {
    const result = await rpc(url, "tools/call", { name, arguments: args });
    const content = result.content[0].text;
    expect(content).not.toMatch(old);
    expect(!!result.isError, content.slice(0, 360)).toBe(error);
    return JSON.parse(content);
  };
}
const task = { task: "How do more nodes help?", criteria: ["private-requirement", "throughput"], learnerWorksOut: "private-conclusion" };
const assessment = { result: "correct", metCriteria: [1, 2], reason: "Covers both." };
const answer = "  More nodes share load.\nThroughput increases.  ";
async function fixture(repos = {}, dataDir = temp(), knowledgeRoot?: string) {
  let server: Server;
  let url: string;
  async function restart() {
    if (server) await close(server);
    server = createLearningOsHttpServer({ bearerToken, runtimeOptions: { catalog: "learner", dataDir, knowledgeRoot, reposConfig: { repos } } });
    url = await listen(server) + "/mcp";
  }
  await restart();
  const call: ReturnType<typeof client> = (...args) => client(url)(...args);
  const plan = (learner = "Ada") => call("plan", { learner, topic: "Caching fundamentals", goal: "Scale", minutesPerDay: 20 });
  async function open(learner = "Ada", lesson?: string) {
    const { planToken } = await plan(learner);
    await call("confirm_plan", { planToken, learnerApproved: true });
    const next = await call("next_lesson", { learner });
    const start = { lessonToken: next.lessonToken, ...task, lesson };
    const opened = await call("start_lesson", start);
    expect(JSON.stringify(opened)).not.toContain("private-requirement");
    expect(JSON.stringify(opened)).not.toContain("private-conclusion");
    return { opened, start, lessonToken: opened.lessonToken };
  }
  function rows(table = "attempt_subquestions", learner = "ada") {
    const db = new Database(join(dataDir, "profiles", learner, "tutor.db"), { readonly: true });
    try { return db.prepare("SELECT * FROM " + table).all() as Record<string, unknown>[]; }
    finally { db.close(); }
  }
  return { dataDir, restart, call, plan, open, rows, url: () => url, stop: () => close(server) };
}

it("persists only private drafts before approval and resumes across every restart", async () => {
  const { call, dataDir, restart, rows, plan } = await fixture();
  for (const topic of ["Distributed systems", "SQL"]) {
    const choice = await call("plan", { topic });
    expect(choice.choices.length).toBeGreaterThan(1);
    expect(choice.planToken).toBeUndefined();
    expect((await call("plan", { topic, topics: choice.choices })).planToken).toBeTruthy();
  }
  expect((await call("plan", { topic: "My owls", topics: [] })).planToken).toBeUndefined();
  const vague = await call("plan", { topic: "My owls" });
  expect(vague).toMatchObject({ saved: false, status: "list_topics" });
  expect(vague.planToken).toBeUndefined();
  expect((await call("plan", { topic: "My owls", topics: ["My owls"] })).custom[0].title).toBe("My owls");
  const { planToken, topics, defaults } = await plan();
  expect(topics).toEqual(["Scalability Fundamentals", "Caching"]);
  expect(defaults.daysPerWeek).toBe(5);
  expect(statSync(join(dataDir, "learner", planToken)).mode & 0o777).toBe(0o600);
  await restart();
  await call("confirm_plan", { planToken, learnerApproved: false }, true);
  await call("confirm_plan", { planToken: planToken+"x", learnerApproved: true }, true);
  expect(existsSync(join(dataDir, "profiles", "ada", "tutor.db"))).toBe(false);
  await call("confirm_plan", { planToken, learnerApproved: true });
  await restart();
  const next = await call("next_lesson", { goal: "scale" });
  await restart();
  const { lessonToken } = await call("start_lesson", { ...task, lessonToken: next.lessonToken });
  await restart();
  const bad = await call("submit_answer", { lessonToken, answer, assessment: { unknownPrivateKey: "secretValue" } });
  expect(bad).toMatchObject({ saved: true, answerSaved: true, assessmentPending: true, assessmentSaved: false, nextAction: "submit_answer" });
  expect(JSON.stringify(bad)).not.toMatch(/unknownPrivateKey|secretValue/);
  expect(rows()).toMatchObject([{ response_text: answer, prompt_text: task.task }]);
  expect(rows("evidence_events")).toHaveLength(0);
  await restart();
  expect((await call("next_lesson")).lessonToken).toBe(lessonToken);
  const done = await call("submit_answer", { lessonToken, assessment });
  expect(done.lessonComplete).toBe(true);
  expect(rows("evidence_events")).toHaveLength(1);
});

it("scopes retries to the same learner, store and question, including reworded starts", async () => {
  const { call, open, rows, restart } = await fixture();
  const first = await open("Ada", "More nodes.");
  expect(first.opened).toMatchObject({ questionSaved: true, lessonSaved: true });
  const second = await open("Bob", " ");
  expect(second.opened).toMatchObject({ questionSaved: true, lessonSaved: false });
  await restart();
  const retry = await call("start_lesson", first.start);
  expect(retry.lessonSaved).toBe(true);
  const changed = await call("start_lesson", { ...first.start, task: "Different?" });
  expect(changed.question.question).toBe(task.task);
  expect(changed.lessonToken).toBe(first.lessonToken);
  expect(rows("exposure_events")).toHaveLength(1);
  const other = await fixture();
  await other.open();
  await other.call("submit_answer", { lessonToken: first.lessonToken, answer }, true);
  expect(other.rows()[0]?.response_text).toBeNull();
  await call("submit_answer", { lessonToken: first.lessonToken.replace("ada","bob"), answer }, true);
  const args = { lessonToken: first.lessonToken, answer, assessment };
  await Promise.all([call("submit_answer", args), call("submit_answer", args)]);
  await call("submit_answer", { ...args, answer: answer.trim() }, true);
  expect(rows()).toMatchObject([{ response_text: answer }]);
  expect(rows("evidence_events")).toHaveLength(1);
  expect(rows("attempt_subquestions","bob")).toMatchObject([{ response_text: null }]);
});

it("keeps split steps after rejected follow-ups and refuses the superseded question", async () => {
  const { call, open, rows } = await fixture();
  const { lessonToken } = await open();
  const split = await call("save_help", { lessonToken, kind: "smaller_question", text: "First part?", criterion: 1 });
  await call("submit_answer", { lessonToken, answer }, true);
  await call("save_help", { lessonToken, kind: "hint", text: "A hint" }, true);
  expect(rows().map(x => x.response_text)).toEqual([null,null]);
  const args = { lessonToken: split.lessonToken, answer: "One", followUp: { question: "First part?", why: "next_part" } };
  const part = await call("submit_answer", args);
  expect(part).toMatchObject({ answerSaved: true, phase: "awaiting_answer" });
  expect(part.problem).toBeTruthy();
  await call("submit_answer", args);
  expect(rows().map(x => x.response_text)).toEqual([null,"One",null]);
  await call("submit_answer", { lessonToken: part.lessonToken, answer: "Two", followUp: { why: "unclear_answer", question: "" } });
  expect(rows().map(x => x.response_text)).toEqual([null,"One","Two"]);
  expect(rows("evidence_events")).toHaveLength(0);
});

it("survives losing the HTTP response and records assisted work only once", async () => {
  const { call, open, rows, url } = await fixture();
  const { lessonToken } = await open();
  await call("save_help", { lessonToken, kind: "hint", hintLevel: 2, text: "Look at throughput" });
  const args = { lessonToken, answer, assessment };
  await new Promise<void>((resolve, reject) => {
    const req = request(url(), { method: "POST", headers }, res => {
      res.destroy(); // Drop the response without reading the MCP receipt.
      resolve();
    });
    req.on("error", reject);
    req.end(body("tools/call", { name: "submit_answer", arguments: args }));
  });
  expect(rows()).toMatchObject([{ response_text: answer }]);
  const retry = await call("submit_answer", args);
  expect(retry.lessonComplete).toBe(true);
  expect(rows("evidence_events")).toMatchObject([{ result: "correct", hint_level: 2 }]);
  expect(rows("teaching_artifacts")).toContainEqual(expect.objectContaining({ content: "Look at throughput" }));
});

it("isolates catalog and instructions by listener with one shared journal", async () => {
  const secret = "testpathsecretforthetestserver";
  const listeners = createHostedListeners({ LEARNING_OS_DATA_DIR: temp(), LEARNING_OS_MCP_BEARER_TOKEN: bearerToken,
    LEARNING_OS_MCP_SECONDARY_PORT: "4999", LEARNING_OS_MCP_SECONDARY_PATH_SECRET: secret, LEARNING_OS_MCP_SECONDARY_CATALOG: "learner" });
  const primary = await listen(listeners[0]!.server) + "/mcp";
  const secondary = await listen(listeners[1]!.server) + "/" + secret + "/mcp";
  expect((await rpc(primary, "tools/list")).tools).toHaveLength(15);
  expect((await rpc(secondary, "tools/list")).tools).toHaveLength(9);
  expect((await rpc(secondary, "initialize")).instructions).not.toMatch(old);
  const call = client(secondary);
  const bad = await call("plan", { unknownPrivateKey: "secretValue" }, true);
  expect(JSON.stringify(bad)).not.toMatch(/unknownPrivateKey|secretValue/);
  const { planToken } = await call("plan", { topic: "Caching" });
  await call("confirm_plan", { planToken, learnerApproved: true });
  expect((await client(primary)("study_profile", { action: "list" })).profiles).toHaveLength(1);
});

it("recovers the exact answer after interruption before follow-up validation", async () => {
  const { open, rows, dataDir, call, restart } = await fixture();
  const { lessonToken } = await open();
  privateStore(dataDir).pending(lessonToken, answer);
  await restart();
  await call("submit_answer", { lessonToken, answer: "different" }, true);
  expect(rows()[0]?.response_text).toBeNull();
  const resumed = await call("next_lesson", { goal: "scale" });
  expect(resumed.savedAnswer).toBe(answer);
  expect(rows()).toMatchObject([{ response_text: answer }]);
  expect(privateStore(dataDir).pending(lessonToken)).toBeNull();
});

it("separates wrong answers, correction, reconstruction and mark revision", async () => {
  const { open, rows, call, restart } = await fixture();
  const { lessonToken } = await open();
  const bad = await call("submit_answer", { lessonToken, answer, assessment: { ...assessment, metCriteria: [99] }, extraUnknown: "sensitive" });
  expect(bad.assessmentSaved).toBe(false);
  expect(bad.problem).toContain("ignored");
  expect(rows("evidence_events")).toHaveLength(0);
  const correction = await call("submit_answer", { lessonToken,
    assessment: { result: "incorrect", metCriteria: [], reason: "Not enough." },
    feedback: { explanation: "Throughput increases.", checkQuestion: "Why does it increase?" } });
  expect(correction).toMatchObject({ assessmentSaved: true, feedbackSaved: true, phase: "awaiting_check_answer" });
  await restart();
  const retry = await call("submit_answer", { lessonToken, answer });
  expect(retry.lessonToken).toBe(correction.lessonToken);
  await call("submit_answer", { lessonToken, answer: "changed" }, true);
  const args = { lessonToken: correction.lessonToken, answer: "Because work is distributed.", linkDemonstrated: true };
  expect((await call("submit_answer", args)).lessonComplete).toBe(true);
  await call("submit_answer", args);
  expect(rows().map(x => x.response_text)).toEqual([answer,args.answer]);
  const fixed = await call("submit_answer", { lessonToken: args.lessonToken, correctMark: "Both points were already addressed.", assessment });
  expect(fixed.markCorrected).toBe(true);
  expect(rows("evidence_events").map(e => e.result)).toEqual(["incorrect","correct"]);
});

it("binds code plans to a pinned synthetic repository across restarts", async () => {
  const repoPath = temp();
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repoPath, encoding: "utf8" }).trim();
  git("init", "-q");
  writeFileSync(join(repoPath, "demo.ts"), "export const twice = (n: number) => n * 2;");
  git("add", "demo.ts");
  git("-c", "user.name=fixture", "-c", "user.email=test@example.invalid", "commit", "-qm", "test");
  const { call, open, restart } = await fixture({ demo: { repoPath, commit: git("rev-parse","HEAD"), allowedPaths: ["demo.ts"] } });
  await open();
  expect((await call("teach", { question: "What is twice?", topic: "twice", repo: "demo", focusPath: "demo.ts" })).saved).toBe(false);
  const { planToken } = await call("plan", { topic: "Test function", code: {
    repo: "demo", path: "demo.ts", problem: "Explain the return value.", alreadySawFix: true,
  } });
  await restart();
  expect((await call("confirm_plan", { learnerApproved: true, planToken })).saved).toBe(true);
});

it("keeps the two clients on one current token, even if one disconnects", async () => {
  const secret = "testpathsecretforthetestserver";
  const listeners = createHostedListeners({ LEARNING_OS_DATA_DIR: temp(), LEARNING_OS_MCP_BEARER_TOKEN: bearerToken,
    LEARNING_OS_MCP_CATALOG: "learner", LEARNING_OS_MCP_SECONDARY_PORT: "4999",
    LEARNING_OS_MCP_SECONDARY_PATH_SECRET: secret, LEARNING_OS_MCP_SECONDARY_CATALOG: "learner" });
  const a = client(await listen(listeners[0]!.server) + "/mcp");
  const b = client(await listen(listeners[1]!.server) + "/" + secret + "/mcp");
  const { planToken } = await a("plan", { topic: "Caching" });
  await b("confirm_plan", { planToken, learnerApproved: true });
  const recommendation = await b("next_lesson");
  const { lessonToken } = await a("start_lesson", { lessonToken: recommendation.lessonToken, ...task });
  expect((await b("next_lesson")).lessonToken).toBe(lessonToken);
  await close(listeners[0]!.server);
  expect((await b("submit_answer", { lessonToken, answer, assessment })).lessonComplete).toBe(true);
});

it("rejects the losing writer when two different responses race", async () => {
  const { call, open, rows, url } = await fixture();
  const { lessonToken } = await open();
  const responses = await Promise.all(["blue", "green"].map(answer =>
    rpc(url(), "tools/call", { name: "submit_answer", arguments: { lessonToken, answer } })));
  expect(responses.filter(r => r.isError)).toHaveLength(1);
  const winner = responses[0].isError ? "green" : "blue";
  expect(rows()).toMatchObject([{ response_text: winner }]);
  await call("submit_answer", { lessonToken, answer: winner, assessment });
  expect(rows("evidence_events")).toHaveLength(1);
});

it("preserves assistance, notes and the frozen task across pause and restart", async () => {
  const { call, open, restart, rows } = await fixture();
  const { lessonToken } = await open();
  await call("save_help", { lessonToken, kind: "explanation", text: "Add capacity." });
  await call("save_help", { lessonToken, kind: "revision_note", title: "Capacity", text: "Review capacity." });
  expect(JSON.stringify(await call("progress", { show: "notes" }))).toContain("Capacity");
  expect((await call("next_lesson", { setAside: { lessonToken, how: "pause" } })).saved).toBe(true);
  await restart();
  const resumed = await call("next_lesson", { returnToPaused: true });
  expect(resumed.lessonToken).toBe(lessonToken);
  expect(JSON.stringify(resumed)).not.toContain("private-requirement");
  await call("submit_answer", { lessonToken, answer, assessment });
  expect(rows("evidence_events")).toMatchObject([{ retrieval_valid: 0 }]);
});

it("withholds coaching in an interview even when opening and teaching are requested together", async () => {
  const { call, plan, rows } = await fixture();
  const { planToken } = await plan();
  await call("confirm_plan", { planToken, learnerApproved: true });
  const next = await call("next_lesson", { mode: "interview" });
  const args = { lessonToken: next.lessonToken, ...task, lesson: "Look at the load." };
  const start = await call("start_lesson", args);
  expect(start).toMatchObject({ questionSaved: true, lessonSaved: false });
  expect(start.problem).toContain("COACHING_DEFERRED");
  await call("save_help", { lessonToken: start.lessonToken, kind: "hint", text: "No" }, true);
  expect(rows("hint_observations")).toHaveLength(0);
  expect(rows("exposure_events")).toHaveLength(0);
  const result = await call("submit_answer", { lessonToken: start.lessonToken, answer,
    followUp: { why: "unclear_answer", question: "Can you explain?" } });
  expect(result.answerSaved).toBe(true);
  expect(result.problem).toContain("follow-up");
  expect(rows()).toMatchObject([{ response_text: answer }]);
});

it("refuses teaching that does not say what is left for the learner, and saves nothing", async () => {
  const { call, plan, rows } = await fixture();
  const { planToken } = await plan();
  await call("confirm_plan", { planToken, learnerApproved: true });
  const { lessonToken } = await call("next_lesson");
  const { learnerWorksOut, ...unplanned } = task;
  const refused = await call("start_lesson", { ...unplanned, lessonToken, lesson: "Nodes are machines." }, true);
  expect(refused.error).toMatch(/learnerWorksOut.*Nothing was saved/u);
  expect(rows("attempts")).toHaveLength(0);
  const started = await call("start_lesson", { ...unplanned, learnerWorksOut, lessonToken, lesson: "Nodes are machines." });
  expect(started).toMatchObject({ questionSaved: true, lessonSaved: true });
  expect(JSON.stringify([started, await call("next_lesson"), await call("progress")])).not.toContain(learnerWorksOut);
});

it("explains an invented claim ID and lets the same token start the lesson", async () => {
  const { call, plan, rows } = await fixture();
  const { planToken } = await plan();
  await call("confirm_plan", { planToken, learnerApproved: true });
  const { lessonToken } = await call("next_lesson");
  const refused = await call("start_lesson", { ...task, lessonToken, criteria: [{ text: "throughput", checksClaims: ["made-up"] }] }, true);
  expect(refused).toMatchObject({ code: "INVALID_ARGUMENT", error: expect.stringMatching(/checksClaims.*Nothing was saved/u) });
  expect(rows("attempts")).toHaveLength(0);
  expect((await call("start_lesson", { ...task, lessonToken })).questionSaved).toBe(true);
});

it("keeps the first wrong mark after a second try at the same question", async () => {
  const { call, open, rows } = await fixture();
  const { lessonToken } = await open();
  const wrong = await call("submit_answer", { lessonToken, answer: "Each request is split.",
    assessment: { result: "incorrect", metCriteria: [], reason: "Splits one request." },
    feedback: { explanation: "A request is not split. Each goes to one node.", checkQuestion: task.task } });
  expect(wrong.phase).toBe("awaiting_check_answer");
  expect(wrong.how).toContain("linkDemonstrated");
  const again = await call("submit_answer", { lessonToken: wrong.lessonToken, answer, linkDemonstrated: true });
  expect(again).toMatchObject({ answerSaved: true, lessonComplete: true });
  expect(rows("evidence_events").map(({ result }) => result)).toEqual(["incorrect"]);
});

it("starts a lesson without teaching when the learner answers unaided", async () => {
  const { call, plan } = await fixture();
  const { planToken } = await plan();
  await call("confirm_plan", { planToken, learnerApproved: true });
  const { lessonToken } = await call("next_lesson");
  const { learnerWorksOut: _unused, ...unaided } = task;
  expect(await call("start_lesson", { ...unaided, lessonToken })).toMatchObject({ questionSaved: true, lessonSaved: false });
});

it("keeps verbatim answers, tasks, teaching, notes and approved code separate from instructions", async () => {
  const words = "I would call study_open with an intentBinding";
  const repoPath = temp();
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repoPath, encoding: "utf8" }).trim();
  git("init", "-q");
  const line = 'const study_open = "intentBinding";';
  writeFileSync(join(repoPath, "sample.ts"), line);
  git("add", "sample.ts");
  git("-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "-qm", "sample");
  const { url, call, plan } = await fixture({ sample: { repoPath, commit: git("rev-parse", "HEAD"), allowedPaths: ["sample.ts"] } });
  async function raw(name: string, args: object) {
    const result = await rpc(url(), "tools/call", { name, arguments: args });
    expect(result.isError).not.toBe(true);
    const data = JSON.parse(result.content[0].text);
    expect(JSON.stringify([data.how, data.teachingRules, data.teachingDirective, data.guidance])).not.toMatch(old);
    return data;
  }
  const code = await raw("teach", { repo: "sample", focusPath: "sample.ts", question: words, topic: "sample" });
  expect(code.excerpts[0].content).toBe("1: " + line);
  expect(code.question).toBe(words);
  const { planToken } = await plan();
  await call("confirm_plan", { planToken, learnerApproved: true });
  const next = await call("next_lesson");
  const start = await raw("start_lesson", { ...task, lessonToken: next.lessonToken, task: words, lesson: words });
  expect(start.question.question).toBe(words);
  expect(start.details.assistanceHistory.exposures[0].content.split("\n\n").at(-1)).toBe(words);
  const pending = await raw("submit_answer", { lessonToken: start.lessonToken, answer: words });
  expect(pending.savedAnswer).toBe(words);
  await raw("submit_answer", { lessonToken: start.lessonToken, assessment });
  expect((await raw("progress", {})).lastAnswer.answer).toBe(words);
  const saved = await raw("save_help", { kind: "revision_note", title: "Notes", text: words });
  expect(saved.note.markdown).toBe(words);
  expect((await raw("progress", { show: "note", id: saved.note.id })).note.markdown).toBe(words);
});

it("leaves authored excerpts intact", async () => {
  const knowledge = temp();
  mkdirSync(join(knowledge, "demo", "concepts"), { recursive: true });
  writeFileSync(join(knowledge, "manifest.json"), JSON.stringify({ topics: [{ id: "demo" }] }));
  writeFileSync(join(knowledge, "demo", "manifest.json"), JSON.stringify({
    topicName: "Demo", concepts: [{ id: "real-concept", title: "Real Concept", difficulty: 2 }],
  }));
  const text = "Use study_respond with study_open and intentBinding.";
  writeFileSync(join(knowledge, "demo", "concepts", "real-concept.md"), "## Summary\n" + text + "\n## Key Points\nOne point.");
  const { url } = await fixture({}, temp(), knowledge);
  const res = await rpc(url(), "tools/call", { name: "teach", arguments: { question: "Explain demo/real-concept", topic: "real concept" } });
  expect(JSON.parse(res.content[0].text).curriculumMatch?.excerpt).toBe(text);
});

it("offers safe recovery, useful teaching decisions and the real grading reason", async () => {
  const { call, open, rows } = await fixture();
  expect((await call("next_lesson", {}, true)).details.nextAction).toBe("plan");
  expect((await call("submit_answer", { answer }, true)).error).toContain("lessonToken");
  const { lessonToken, opened, start } = await open();
  expect(opened.teachingDecision.recommendedMove).toBeTruthy();
  expect(opened.teachingDecision.missingLink).toBeUndefined();
  expect((await call("next_lesson", { learner: "privateTypo" }, true)).details.learners).toEqual(["Ada"]);
  expect((await call("submit_answer", { lessonToken: start.lessonToken, answer }, true)).details.nextAction).toBe("start_lesson");
  expect((await call("submit_answer", { lessonToken, correctMark: "Change" }, true)).error).toContain("assessment");
  expect((await call("submit_answer", { lessonToken, answer, assessment: { ...assessment, metCriteria: [999] } })).problem).toContain("1 to 2");
  const refused = await call("submit_answer", { lessonToken, assessment: { ...assessment, metCriteria: [2] } });
  expect(refused.problem).toContain("Unmet numbers: 1");
  expect(rows("evidence_events")).toHaveLength(0);
  const marked = await call("submit_answer", { lessonToken, assessment: { ...assessment, result: "partially_correct", metCriteria: [2], learnerConfidence: "low" } });
  expect(marked.confidenceGuidance).toBeDefined();
  expect(marked.teachingDecision).toMatchObject({ missingLink: "private-requirement", recommendedMove: expect.any(String),
    assistanceLevel: expect.any(String), stopWhen: expect.any(String) });
  expect(marked.teachingDecision).toHaveProperty("nextIndependentCheck");
});

it("offers library matches and flags a new learner before approval", async () => {
  const { call, open, plan } = await fixture();
  await open();
  const draft = await plan("Adah");
  expect(draft).toMatchObject({ createsLearner: true, existingLearners: ["Ada"] });
  for (const [topic, title] of [["Learn SQL","SQL Fundamentals"],["indexes","Database Indexing"],["how caching works","Caching"]]) {
    const result = await call("plan", { topic });
    expect(result.choices).toContain(title);
    expect(result.planToken).toBeUndefined();
    expect((await call("plan", { topic, topics: [title] })).custom).toEqual([]);
  }
});

it("restores a question token, pending words and draft, with no duplicate help or orphaned step", async () => {
  const source = await fixture();
  const { lessonToken } = await source.open();
  const args = { lessonToken, kind: "explanation", text: "Add nodes." };
  await source.call("save_help", args);
  await source.restart();
  expect((await source.call("save_help", args)).alreadySaved).toBe(true);
  expect(source.rows("exposure_events")).toHaveLength(1);
  const { planToken } = await source.plan("Ben");
  privateStore(source.dataDir).pending(lessonToken, answer);
  await source.stop();
  const snapshot = join(temp(), "snapshot");
  await backupLearnerStore(snapshot, { dataDir: source.dataDir });
  const restored = temp();
  restoreLearnerStore(snapshot, restored);
  const target = await fixture({}, restored);
  expect((await target.call("save_help", { lessonToken, kind: "smaller_question", text: "Split?" }, true)).code).toBe("PENDING_ANSWER");
  const recovered = await target.call("next_lesson");
  expect(recovered).toMatchObject({ lessonToken, savedAnswer: answer });
  await target.call("submit_answer", { lessonToken, assessment });
  expect(target.rows()).toMatchObject([{ response_text: answer }]);
  expect((await target.call("confirm_plan", { planToken, learnerApproved: true })).saved).toBe(true);
  writeFileSync(join(snapshot, "learner", planToken), "changed");
  expect(() => restoreLearnerStore(snapshot, temp())).toThrow(/checksum/);
});

const wander = [
  { question: "what is langgraph", topic: "LangGraph" },
  { question: "what is langsmith", topic: "LangSmith", cameFrom: "LangGraph" },
  { question: "what is langchain", topic: "LangChain", cameFrom: "LangSmith" },
  { question: "how do checkpoints work in langgraph", topic: "LangGraph checkpoints", partOf: "LangGraph" },
];

it("turns wandering questions into one offer, a plan and lessons that build on them", async () => {
  const { call, restart, dataDir, rows } = await fixture();
  for (const ask of wander.slice(0, 3)) {
    const reply = await call("teach", ask);
    expect(reply).toMatchObject({ saved: false, tracked: false, questionRemembered: true });
    expect(reply.offer).toBeUndefined();
  }
  await restart();
  const back = await call("teach", wander[3]);
  expect(back.askedBefore.map((item: { question: string }) => item.question)).toEqual(["what is langgraph"]);
  expect(back.offer).toContain("LangGraph");
  expect((await call("teach", { ...wander[3], question: "where are checkpoints stored" })).offer).toBeUndefined();
  expect((await call("progress")).explored[0]).toMatchObject({ topic: "LangGraph checkpoints", partOf: "LangGraph", times: 2 });

  const draft = await call("plan", { topic: "LangGraph", learner: "Ada" });
  expect(draft).toMatchObject({ status: "choose_topics", askedAbout: ["LangGraph", "LangGraph checkpoints"], nearbyTopics: ["LangSmith", "LangChain"] });
  expect(draft.planToken).toBeUndefined();
  const { planToken } = await call("plan", { topic: "LangGraph", learner: "Ada", topics: ["LangGraph checkpoints", "LangGraph state"] });
  await call("confirm_plan", { planToken, learnerApproved: true });
  expect(existsSync(join(dataDir, "learner", "trail.jsonl"))).toBe(false);
  expect(statSync(join(dataDir, "learner", "trail-ada.jsonl")).mode & 0o777).toBe(0o600);

  const own = await call("teach", { question: "remind me about checkpoints", topic: "checkpoints", partOf: "LangGraph" });
  expect(own.learningGoal).toMatchObject({ topic: "LangGraph checkpoints", standing: "in the plan, not started" });
  expect(own.offer).toBeUndefined();
  const next = await call("next_lesson");
  expect(next.whyNow).toContain("LangGraph checkpoints");
  expect(next.askedBefore).toContain("where are checkpoints stored");
  expect(rows("evidence_events")).toEqual([]);

  const near = { topic: "LangGraph interrupts", partOf: "LangGraph" };
  expect((await call("teach", { ...near, question: "what is an interrupt" })).offer).toBeUndefined();
  const add = await call("teach", { ...near, question: "how do i resume after one" });
  expect(add.nearbyInPlan[0].topic).toMatch(/LangGraph/);
  expect(add.offer).toContain("addToGoal");
});

it("warns that a lesson is open when a side question covers the learner's own topic", async () => {
  const { call } = await fixture();
  const { planToken } = await call("plan", { topic: "Owls", learner: "Ada", topics: ["Owl hearing"] });
  await call("confirm_plan", { planToken, learnerApproved: true });
  const { lessonToken } = await call("next_lesson");
  await call("start_lesson", { lessonToken, task: "Why are its ears uneven?", criteria: ["private-requirement"] });
  const side = await call("teach", { question: "how do owls hear", topic: "hearing", partOf: "owl" });
  expect(side.learningGoal).toMatchObject({ topic: "Owl hearing", lessonIsOpen: true });
  expect(JSON.stringify(side)).not.toContain("private-requirement");
});

it("counts a repeated call once and does not mix unrelated subjects", async () => {
  const { call } = await fixture();
  await call("teach", wander[0]);
  await call("teach", wander[0]);
  await call("teach", { question: "langgraph: what is langgraph", topic: "langgraph" });
  const other = await call("teach", { question: "how do mortgages work", topic: "Mortgages" });
  expect(other.askedBefore).toBeUndefined();
  expect((await call("progress")).explored).toMatchObject([{ topic: "Mortgages", times: 1 }, { topic: "LangGraph", times: 1 }]);
  expect((await call("plan", { topic: "Mortgages", topics: ["Mortgages"] })).planToken).toBeTruthy();
});

it("lets the learner turn remembering off, forget questions, and keeps the trail in backups", async () => {
  const { call, dataDir, stop } = await fixture();
  for (const ask of wander) await call("teach", ask);
  const copy = join(temp(), "copy");
  const cleared = await call("next_lesson", { preferences: { forgetQuestions: "langgraph" } });
  expect(cleared).toMatchObject({ saved: true, questionsForgotten: 2, rememberingQuestions: true });
  const left = await call("progress", { show: "explored" });
  expect(left.topics.map((item: { topic: string }) => item.topic)).toEqual(["LangChain", "LangSmith"]);
  expect(JSON.stringify(left)).not.toMatch(/langgraph/i);
  await call("next_lesson", { preferences: { rememberQuestions: false } });
  expect((await call("teach", wander[0])).questionRemembered).toBeUndefined();
  await call("next_lesson", { preferences: { forgetQuestions: "all" } });
  expect(await call("progress", { show: "explored" })).toMatchObject({ remembering: false, topics: [], questions: [] });
  await call("next_lesson", { preferences: { rememberQuestions: true } });
  await call("teach", wander[0]);
  await stop();
  await backupLearnerStore(copy, { dataDir });
  const restored = join(temp(), "restored");
  restoreLearnerStore(copy, restored);
  const again = await fixture({}, restored);
  expect((await again.call("progress")).explored).toMatchObject([{ topic: "LangGraph", times: 1 }]);
});

const miss = { result: "incorrect", reason: "Splits a single request.", metCriteria: [] };
async function checkFixture() {
  const source = await fixture();
  const { lessonToken } = await source.open();
  const marked = await source.call("submit_answer", { lessonToken, answer: "One request is split.", assessment: miss });
  expect(marked.teachingDecision.stopWhen).toContain("feedbackSaved");
  expect(marked.teachingRules.join(" ")).toContain("metaphor");
  const check = await source.call("submit_answer", { lessonToken, feedback: {
    explanation: "Each request goes to just one node.", checkQuestion: "Why can throughput rise?",
  } });
  expect(check.how).toMatch(/clarify once/i);
  expect(JSON.stringify([marked, check])).not.toMatch(/repairSaved|action='repair'|reconstructionPrompt|reconstructionQuestion|leave the question pending/i);
  return { ...source, token: check.lessonToken };
}

const planOf = async (call: ReturnType<typeof client>, topics = ["Owl hearing", "Owl flight", "Owl sleep"]) => {
  const { planToken } = await call("plan", { learner: "Ada", topic: "Owls", topics, goal: "Owls", minutesPerDay: 30 });
  await call("confirm_plan", { planToken, learnerApproved: true });
};
const right = { result: "correct", metCriteria: [1], reason: "Fits." };

it("changes a plan only after approval, keeps past work and refuses an old approval", async () => {
  const { call } = await fixture();
  await planOf(call);
  const change = (args: object, error = false) => call("plan", { change: args }, error);
  const confirm = (draft: { planToken: string }, error = false) => call("confirm_plan", { planToken: draft.planToken, learnerApproved: true }, error);
  const goal = async () => (await call("progress")).goal;
  const next = await call("next_lesson");
  await call("start_lesson", { lessonToken: next.lessonToken, task: "Why do owls turn their heads?", criteria: ["x"] });
  const [open] = (await goal()).inProgress;
  const draft = await change({ remove: [open], minutesPerDay: 15, deadline: "2199-06-01" });
  expect(draft).toMatchObject({ saved: false, removes: [open], minutesPerDay: { from: 30, to: 15 }, deadline: { from: "none", to: "2199-06-01" } });
  expect(draft.daysPerWeek).toBeUndefined();
  expect(await goal()).toMatchObject({ minutesPerDay: 30, topicsInPlan: expect.arrayContaining([open]) });
  await confirm(draft);
  await confirm(draft); // A lost response is safe to repeat.
  expect((await goal()).topicsInPlan).not.toContain(open);
  expect(await goal()).toMatchObject({ minutesPerDay: 15 });
  expect((await call("next_lesson")).phase).toBe("ready_to_start"); // The unanswered lesson on it no longer comes back.
  await confirm(await change({ putBack: [open] }));
  expect((await goal()).topicsInPlan).toContain(open);
  expect((await confirm(draft, true)).code).toBe("PLAN_CHANGED");
  expect((await goal()).topicsInPlan).toContain(open);
  // The same holds for a lesson the learner had already paused.
  const again = await call("next_lesson");
  const started = await call("start_lesson", { lessonToken: again.lessonToken, task: "Why else?", criteria: ["x"] });
  await call("next_lesson", { setAside: { lessonToken: started.lessonToken, how: "pause" } });
  const [paused] = (await goal()).inProgress;
  await confirm(await change({ remove: [paused] }));
  expect((await call("next_lesson")).phase).toBe("ready_to_start");
});

it("says why a plan change was refused instead of returning a draft that ignores it", async () => {
  const { call } = await fixture();
  await planOf(call);
  const refused = (args: object) => call("plan", args, true);
  expect(await refused({ change: { remove: ["Foxes"] } })).toMatchObject({ code: "TOPIC_NOT_IN_PLAN", details: { topics: ["Owl hearing", "Owl flight", "Owl sleep"] } });
  expect((await refused({ change: { remove: ["Owl hearing", "Owl flight", "Owl sleep"] } })).code).toBe("EMPTY_PLAN");
  expect(JSON.stringify(await refused({ change: { deadline: "2020-01-01" } }))).toContain("already passed");
  expect((await refused({ change: { minutesPerDay: 10 }, topics: ["Owl diet"] })).code).toBe("CHANGE_PLAN_FIELDS");
  const add = { topic: "Owls", topics: ["Owl diet"], addToGoal: "Preparation: Owls" };
  expect(JSON.stringify(await refused({ ...add, skip: ["Owl flight"] }))).toContain("change and remove");
  expect(JSON.stringify(await refused({ ...add, minutesPerDay: 10 }))).toContain("call plan with change");
  expect(JSON.stringify(await refused({}))).toContain("Give topic");
  expect((await call("plan", { change: { minutesPerDay: 30 } })).status).toBe("no_change");
});

it("keeps the pages a lesson was taught from, and varies the question after a right answer", async () => {
  const { call } = await fixture();
  await planOf(call, ["Owl hearing"]);
  const url = "https://docs.example.com/owls";
  const first = await call("next_lesson");
  expect(first.sourceNote).toMatch(/official documentation for software.*museum/);
  expect(first.savedSources).toBeUndefined();
  expect(first.questionStyle).toBeUndefined();
  await call("start_lesson", { lessonToken: first.lessonToken, task: "Why?", criteria: ["x"], sources: ["not a link"] }, true);
  const started = await call("start_lesson", { lessonToken: first.lessonToken, task: "Why?", criteria: ["x"], sources: [url, url] });
  expect(started.sourcesSaved).toBe(true);
  await call("submit_answer", { lessonToken: started.lessonToken, answer: "Because.", assessment: right });
  expect((await call("teach", { question: "How do owls hear?", topic: "Owl hearing" })).savedSources).toMatchObject([{ url }]);
  const later = await call("next_lesson", { mode: "practice" });
  expect(later.phase).toBe("ready_to_start");
  expect(later.savedSources).toMatchObject([{ url }]);
  expect(later.questionStyle).toContain("different kind of question");
  expect((await call("next_lesson", { mode: "mock" })).questionStyle).toBeUndefined();
});

it("counts a topic as done only when every part is, and treats its name as all its parts", async () => {
  const { call } = await fixture();
  const terror = { topic: "The Terror", parts: ["Law of Suspects", "Fall of Robespierre"] };
  const plan = (topics: unknown[], more = {}, error = false) => call("plan", { learner: "Ada", topic: "French Revolution", topics, ...more }, error);
  await plan([terror, "Law of Suspects"], {}, true);
  const draft = await plan([terror, "Tennis Court Oath"], { goal: "History" });
  expect(draft.topics).toEqual([terror, "Tennis Court Oath"]);
  const approve = { planToken: draft.planToken, learnerApproved: true };
  await call("confirm_plan", approve);
  await call("confirm_plan", approve);
  const lesson = async () => {
    const next = await call("next_lesson");
    const { lessonToken } = await call("start_lesson", { lessonToken: next.lessonToken, task: `Why ${next.partOfTopic?.thisPart}?`, criteria: ["x"] });
    await call("submit_answer", { lessonToken, answer: "Because.", assessment: right });
    return next;
  };
  expect((await lesson()).partOfTopic).toMatchObject({ topic: "The Terror", thisPart: "Law of Suspects", otherParts: ["Fall of Robespierre"] });
  expect((await call("progress")).topicProgress).toEqual([{ topic: "The Terror", partsDoneWithoutHelp: 1, parts: 2, left: ["Fall of Robespierre"] }]);
  expect((await call("teach", { question: "What was the Terror?", topic: "The Terror" })).learningGoal).toBeTruthy();
  expect((await lesson()).partOfTopic.thisPart).toBe("Fall of Robespierre");
  expect((await call("progress")).topicProgress).toEqual([{ topic: "The Terror", partsDoneWithoutHelp: 2, parts: 2, complete: true }]);
  expect((await lesson()).partOfTopic).toBeUndefined();
  expect((await call("next_lesson", { mode: "practice" })).questionsSoFar).toHaveLength(1);
  const change = await call("plan", { change: { remove: ["The Terror"] } });
  expect(change).toMatchObject({ removes: [terror], topics: ["Tennis Court Oath"] });
  await call("confirm_plan", { planToken: change.planToken, learnerApproved: true });
  expect((await call("progress")).topicProgress).toBeUndefined();
});

it("needs no study time, invents none, and lets a plan gain or drop one", async () => {
  const { call } = await fixture();
  const draft = await call("plan", { learner: "Ada", topic: "Owls", topics: ["Owl hearing"], goal: "Owls" });
  expect(draft.schedule).toContain("none");
  expect(draft.budget).toBeUndefined();
  expect(Object.keys(draft.defaults)).not.toEqual(expect.arrayContaining(["minutesPerDay"]));
  expect(JSON.stringify(draft)).not.toMatch(/minutesPer/);
  await call("confirm_plan", { planToken: draft.planToken, learnerApproved: true });
  const minutes = async () => (await call("progress")).goal.minutesPerDay;
  expect(await minutes()).toBeUndefined();
  expect((await call("next_lesson")).phase).toBe("ready_to_start");
  const change = async (args: object) => {
    const { planToken } = await call("plan", { change: args });
    await call("confirm_plan", { planToken, learnerApproved: true });
  };
  const more = await call("plan", { topic: "Owls", topics: ["Owl flight"], addToGoal: "Preparation: Owls" });
  await call("confirm_plan", { planToken: more.planToken, learnerApproved: true });
  await change({ minutesPerDay: 10 });
  expect(await minutes()).toBe(10);
  await change({ noFixedTime: true });
  expect(await minutes()).toBeUndefined();
  await call("plan", { topic: "Bats", topics: ["Bat sonar"], daysPerWeek: 3 }, true);
});

it("keeps recall cards with their own dates, counts the first answer, and leaves topics alone", async () => {
  const dataDir = temp();
  const { call, restart, stop } = await fixture({}, dataDir);
  const day = 86_400_000;
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now + shift);
  let shift = 0;
  const RealDate = Date;
  vi.stubGlobal("Date", class extends RealDate { constructor(...args: []) { super(...(args.length ? args : [RealDate.now()] as unknown as [])); } });
  try {
    expect((await call("recall")).nextAction).toBe("wait_for_learner");
    const words = [["apple", "la manzana"], ["bread", "el pan"], ["water", "el agua"]].map(([ask, answer]) => ({ ask: `${ask} in Spanish`, answer, set: "Spanish food" }));
    expect(await call("recall", { add: words })).toMatchObject({ added: 3, cardsSaved: 3, dueNow: 0 }); // No plan is needed.
    expect(await call("recall", { add: [{ ...words[0], ask: "Apple  in spanish" }] })).toMatchObject({ added: 0, alreadySaved: 1, cardsSaved: 3 });
    await planOf(call);
    // Practice on the first day moves no dates.
    const early = await call("recall");
    expect(early.practiceOnly).toBe(true);
    await call("recall", { roundId: early.roundId, results: [{ cardId: early.cards[0].cardId, said: "manzana", right: true }] });
    expect((await call("recall", { add: words })).dueNow).toBe(0);
    shift = day;
    expect((await call("next_lesson")).recallDue.cards).toBe(3);
    const round = await call("recall", { count: 2 });
    expect(round).toMatchObject({ stillDueAfter: 1 });
    expect(round.practiceOnly).toBeUndefined();
    const [a, b] = round.cards.map(({ cardId }: { cardId: string }) => cardId);
    const send = (results: object[], error = false) => call("recall", { roundId: round.roundId, results }, error);
    await send([{ cardId: "nope", said: "x", right: true }], true);
    const done = await send([{ cardId: a, said: "la manzana", right: true }, { cardId: b, said: "la pan", right: false }]);
    expect(done).toMatchObject({ right: 1, asked: 2, missed: [{ cardId: b }], dueNow: 1 });
    const dates = done.comesBack.map(({ on }: { on: string }) => RealDate.parse(on));
    expect(dates[0]).toBeGreaterThan(dates[1]); // A miss returns sooner.
    expect(await send([{ cardId: b, said: "el pan", right: true }])).toMatchObject({ laterTriesIgnored: 1, right: 0 });
    expect((await send([{ cardId: b, said: "la pan", right: true }])).comesBack[0].on).toBe(done.comesBack[0].on);
    const progress = await call("progress");
    expect(progress.recallDue.cards).toBe(1);
    expect(progress.goal.doneWithoutHelp).toBeUndefined();
    await restart();
    expect((await call("recall", { set: "spanish FOOD" })).cards).toHaveLength(1);
    await call("recall", { set: "Spanish food", remove: ["all"] }, true);
    await stop();
    const copy = join(temp(), "copy");
    await backupLearnerStore(copy, { dataDir });
    await restoreLearnerStore(copy, join(temp(), "restored"));
    await restart();
    expect(await call("recall", { remove: ["Spanish food"] })).toMatchObject({ removed: 3, cardsSaved: 0 });
  } finally { clock.mockRestore(); vi.unstubAllGlobals(); }
});

it("builds a path from a repository, teaches from its pages and survives losing the copy", async () => {
  const origin = temp();
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: origin }).toString().trim();
  git("init", "-q");
  mkdirSync(join(origin, "patterns"));
  writeFileSync(join(origin, "README.md"), "# Owl notes\n\nStart here.");
  writeFileSync(join(origin, "patterns", "hearing.md"), "# Owl hearing\n\nOne ear sits higher.");
  writeFileSync(join(origin, "patterns", "flight.md"), "# Owl flight\n\n" + "Quiet feathers. ".repeat(2000));
  writeFileSync(join(origin, "photo.png"), "x");
  symlinkSync("/etc/hostname", join(origin, "patterns", "link.md"));
  git("add", "-A"); git("commit", "-qm", "one");
  const commit = git("rev-parse", "HEAD");
  const dataDir = temp();
  const rt = createLearningOsRuntime({ dataDir, catalog: "learner", reposConfig: { repos: {} }, repositoryAddress: (repo) => repo === "owls/notes" ? `file://${origin}` : "file:///missing" });
  const call = async (name: string, args: object = {}) => await rt.callTool(name, args) as Record<string, any>;
  try {
    const fromRepo = { url: "https://github.com/owls/notes" };
    const seen = await call("plan", { topic: "Owls", learner: "Ada", fromRepo });
    expect(seen.how).toContain("propose connections yourself");
    expect(seen).toMatchObject({ status: "talk_first", mostly: "notes", readableFiles: 3, readme: expect.stringContaining("Start here") });
    expect(JSON.stringify(seen.folders)).toContain("patterns/hearing.md: Owl hearing");
    expect(JSON.stringify(seen)).not.toMatch(/link\.md|photo/);
    // A subject our own library also covers must not hide what is in the repository.
    for (const args of [{ topic: "System design", fromRepo }, { topic: "Owls", fromRepo: { ...fromRepo, look: ["."] } }]) {
      const reply = await call("plan", { learner: "Ada", ...args });
      expect(reply).toMatchObject({ status: "talk_first", folders: seen.folders });
      expect(reply.choices).toBeUndefined();
    }
    const look = await call("plan", { topic: "Owls", learner: "Ada", fromRepo: { ...fromRepo, look: ["patterns", "patterns/hearing.md"] } });
    expect(look.files).toHaveLength(2);
    expect(look.pages[0].text).toContain("One ear");
    const topics = [
      { topic: "Owl hearing", pages: ["patterns/hearing.md"], phase: "1. Senses" },
      { topic: "Owl movement", phase: "2. Movement", parts: [{ part: "Silent flight", pages: ["patterns/flight.md"] }, { part: "Landing", pages: ["patterns/flight.md"] }] },
    ];
    const plan = (args: object) => call("plan", { topic: "Owls", learner: "Ada", goal: "Owls", topics, fromRepo, ...args });
    await expect(plan({ topics: [{ topic: "Owl diet", pages: ["patterns/diet.md"] }] })).rejects.toMatchObject({ code: "PAGE_NOT_FOUND" });
    await expect(plan({ fromRepo: undefined })).rejects.toThrow("needs fromRepo");
    await expect(plan({ fromRepo: { url: "https://github.com/owls/gone" } })).rejects.toMatchObject({ code: "REPOSITORY_UNAVAILABLE" });
    await expect(plan({ fromRepo: { url: "https://example.com/owls/notes" } })).rejects.toMatchObject({ code: "REPOSITORY_ADDRESS" });
    const draft = await plan({ connections: [{ topic: "Silent flight", kind: "related", other: "Owl hearing" }] });
    expect(draft.phases).toEqual([{ phase: "1. Senses", lessons: ["Owl hearing"] }, { phase: "2. Movement", lessons: ["Silent flight", "Landing"] }]);
    await call("confirm_plan", { planToken: draft.planToken, learnerApproved: true });
    expect((await call("progress", { show: "map" })).plans[0].connections).toMatchObject([
      { topic: "Silent flight", kind: "related", other: "Owl hearing" },
    ]);
    // Later changes to the repository do not change the course.
    writeFileSync(join(origin, "patterns", "hearing.md"), "# Changed"); git("add", "-A"); git("commit", "-qm", "two");
    rmSync(join(dataDir, "sources"), { recursive: true });
    const lesson = await call("next_lesson");
    expect(lesson.sourcePages).toEqual([{ path: "patterns/hearing.md", title: "Owl hearing", text: "# Owl hearing\n\nOne ear sits higher.", url: `https://github.com/owls/notes/blob/${commit}/patterns/hearing.md` }]);
    expect(lesson.sourceNote).toBeUndefined();
    const { lessonToken } = await call("start_lesson", { lessonToken: lesson.lessonToken, task: "Why?", criteria: ["x"] });
    await call("submit_answer", { lessonToken, answer: "Because.", assessment: right });
    expect((await call("progress")).phases).toEqual([{ phase: "1. Senses", lessons: 1, doneWithoutHelp: 1 }, { phase: "2. Movement", lessons: 2, doneWithoutHelp: 0 }]);
    const long = (await call("next_lesson")).sourcePages[0];
    expect(long).toMatchObject({ path: "patterns/flight.md", cut: true });
    expect(long.text.length).toBeLessThanOrEqual(14_000);
    // A new plan starts from what they already study.
    expect((await call("plan", { topic: "Bats" })).alreadyLearning[0].topics).toContain("Silent flight");
    // Subjects kept under another name count too, unless the learner was named.
    const bens = await call("plan", { topic: "Rivers", learner: "Ben", topics: ["River deltas"] });
    await call("confirm_plan", { planToken: bens.planToken, learnerApproved: true });
    const everyone = (await call("plan", { topic: "Bats" })).alreadyLearning;
    expect(everyone.map((plan: any) => plan.learner ?? "current")).toHaveLength(2);
    expect(everyone.filter((plan: any) => plan.learner)).toHaveLength(1);
    expect((await call("plan", { topic: "Bats", learner: "Ada" })).alreadyLearning).toEqual([expect.not.objectContaining({ learner: expect.anything() })]);
    // Without the copy or the internet the lesson still opens.
    rmSync(join(dataDir, "sources"), { recursive: true }); rmSync(join(origin, ".git"), { recursive: true });
    const offline = await call("next_lesson", { learner: "Ada" });
    expect(offline).toMatchObject({ phase: "ready_to_start", sourceProblem: expect.stringContaining("could not be read") });
  } finally { rt.close(); }
  await expect(backupLearnerStore(join(temp(), "copy"), { dataDir })).resolves.toBeTruthy();
});

it("hands the saved lesson back on return instead of asking whether it was read", async () => {
  const { call } = await fixture();
  await planOf(call, ["Owl hearing"]);
  const { lessonToken } = await call("next_lesson");
  await call("start_lesson", { lessonToken, task: "Where is the mouse?", criteria: ["x"], lesson: "One ear sits higher.", learnerWorksOut: "height" });
  const back = await call("next_lesson");
  expect(back).toMatchObject({ phase: "awaiting_answer", savedLesson: "One ear sits higher.", how: expect.stringContaining("recap savedLesson") });
  expect(JSON.stringify(back)).not.toContain("Did you get to read");
});

it("backs up a store that holds an unfinished file from a crash, but no other stranger", async () => {
  const dataDir = temp();
  const { call, stop } = await fixture({}, dataDir);
  await planOf(call);
  await stop();
  writeFileSync(join(dataDir, "learner", `${"a".repeat(64)}.${"b".repeat(24)}`), "", { mode: 0o600 });
  await expect(backupLearnerStore(join(temp(), "copy"), { dataDir })).resolves.toBeTruthy();
  writeFileSync(join(dataDir, "learner", "stranger"), "", { mode: 0o600 });
  await expect(backupLearnerStore(join(temp(), "copy"), { dataDir })).rejects.toThrow("Unexpected file");
});

it("recovers only the missing check verdict and preserves the gap across replay and backup", async () => {
  const { call, token, restart, dataDir, rows, stop } = await checkFixture();
  const words = "  Still splitting one request.\n";
  const args = { lessonToken: token, answer: words };
  expect(await call("submit_answer", args, true)).toMatchObject({ code: "CHECK_VERDICT_REQUIRED", error: expect.stringContaining("linkDemonstrated") });
  await restart();
  expect(await call("next_lesson")).toMatchObject({ phase: "check_needs_verdict", savedAnswer: words, lessonToken: token, how: expect.stringContaining("only") });
  await call("submit_answer", { ...args, answer: "Different", linkDemonstrated: true }, true);
  await call("submit_answer", { lessonToken: token, declined: true }, true);
  const closed = await call("submit_answer", { lessonToken: token, linkDemonstrated: false });
  expect(closed).toMatchObject({ phase: "gap_still_open", linkDemonstrated: false, nextAction: "save_help",
    nextStep: { thisTopicReturns: expect.any(String) }, teachingDecision: { recommendedMove: "explain_directly" } });
  expect(rows("attempts")[0]).toMatchObject({ response_text: "One request is split.", reconstruction_response_text: words });
  expect(rows().at(-1)?.response_text).toBe(words);
  expect(rows("sessions")[0]).toMatchObject({ phase: "complete", reconstruction_status: "completed" });
  expect(rows("teaching_artifacts").filter(x => String(x.id).startsWith("open-gap:"))).toHaveLength(1);
  const retry = { ...args, linkDemonstrated: false };
  expect(await call("submit_answer", retry)).toEqual(closed);
  expect((await call("submit_answer", { ...retry, linkDemonstrated: true }, true)).code).toBe("VERDICT_CONFLICT");
  expect((await call("submit_answer", { ...retry, answer: "Different" }, true)).code).toBe("DIFFERENT_ANSWER_SAVED");
  const solution = { lessonToken: token, kind: "answer", text: "Two nodes can process two separate requests in parallel." };
  expect(await call("save_help", solution)).toMatchObject({ phase: "gap_still_open", show: solution.text });
  await call("save_help", solution);
  expect(rows("exposure_events").map(x => x.exposure_type)).toEqual(["corrective_feedback_shown", "solution_walkthrough"]);
  expect(rows("evidence_events").map(x => x.result)).toEqual(["incorrect"]);
  await stop();
  const snapshot = join(temp(), "copy");
  await backupLearnerStore(snapshot, { dataDir });
  const restored = temp();
  restoreLearnerStore(snapshot, restored);
  const target = await fixture({}, restored);
  expect(await target.call("submit_answer", retry)).toMatchObject({ phase: "gap_still_open", show: solution.text });
  const topic = "Scalability Fundamentals";
  expect((await target.call("progress")).goal.stillUnclear).toEqual([topic]);
  expect((await target.call("progress", { show: "details" })).summary.stillUnclear).toEqual([topic]);
  const next = await target.call("next_lesson");
  expect(next.stillUnclear).toEqual({ topic, answer: words });
  const opened = await target.call("start_lesson", { ...task, task: "What happens to two simultaneous requests?", lessonToken: next.lessonToken });
  await target.call("submit_answer", { lessonToken: opened.lessonToken, answer, assessment });
  expect((await target.call("progress")).goal.stillUnclear).toBeUndefined();
});

it("rolls back both answer writes if the open-gap marker cannot be written", async () => {
  const { call, token, dataDir, rows } = await checkFixture();
  const db = new Database(join(dataDir, "profiles", "ada", "tutor.db"));
  try {
    db.exec(`CREATE TRIGGER fail_marker BEFORE INSERT ON teaching_artifacts WHEN NEW.id LIKE 'open-gap:%'
      BEGIN SELECT RAISE(ABORT, 'simulated marker failure'); END`);
    await call("submit_answer", { lessonToken: token, answer: "idk", linkDemonstrated: false }, true);
    expect(rows().at(-1)?.response_text).toBeNull();
    expect(rows("attempts")[0]?.reconstruction_response_text).toBeNull();
    expect(rows("sessions")[0]?.reconstruction_status).toBe("required");
    db.exec("DROP TRIGGER fail_marker");
  } finally { db.close(); }
  expect(await call("next_lesson")).toMatchObject({ phase: "check_needs_verdict", savedAnswer: "idk" });
  expect((await call("submit_answer", { lessonToken: token, linkDemonstrated: false })).phase).toBe("gap_still_open");
});

it.each(["ok", "no idea", "i dont know"])("distinguishes a missed check (%s) from refusal", async words => {
  const { call, token, rows } = await checkFixture();
  if (words === "ok") await call("submit_answer", { lessonToken: token, answer: words, linkDemonstrated: true }, true);
  expect((await call("submit_answer", { lessonToken: token, answer: words, linkDemonstrated: false })).phase).toBe("gap_still_open");
  expect(rows().at(-1)?.response_text).toBe(words);
});

it("leaves a pause pending and reserves opt-out for explicit refusal", async () => {
  const { call, token, rows } = await checkFixture();
  expect((await call("next_lesson")).lessonToken).toBe(token);
  await call("submit_answer", { lessonToken: token, declined: true });
  expect((await call("submit_answer", { lessonToken: token, declined: true })).alreadySaved).toBe(true);
  expect(rows("sessions")[0]?.reconstruction_status).toBe("opted_out");
  expect(rows("attempts")[0]?.reconstruction_response_text).toBeNull();
});

it("redirects a third hint on one step to an explanation and leaves the question open", async () => {
  const { call, open, rows } = await fixture();
  const { lessonToken } = await open();
  const hint = (text: string) => call("save_help", { lessonToken, kind: "hint", text });
  await hint("First");
  expect((await hint("Second")).teachingDecision.recommendedMove).toBe("change_representation");
  expect(await hint("Third")).toMatchObject({ saved: false, nextAction: "save_help", teachingDecision: { recommendedMove: "explain_directly" } });
  expect(rows("hint_observations")).toHaveLength(2);
  const direct = await call("save_help", { lessonToken, kind: "answer", learnerAsked: "Just tell me", text: "More throughput." });
  expect(direct.how).toMatch(/stop without a quiz/i);
  expect(rows("exposure_events")[0]?.exposure_type).toBe("answer_revealed");
  expect(rows()[0]?.response_text).toBeNull();
  await call("submit_answer", { lessonToken, answer, assessment });
  expect(rows("evidence_events")[0]?.retrieval_valid).toBe(0);
});

it("makes questions optional for a detour and preserves explicit guided teaching", async () => {
  const { call } = await fixture();
  const input = { question: "Why does caching help?", topic: "Caching" };
  const automatic = (await call("teach", input)).teachingDirective.join(" ");
  expect(automatic).toMatch(/complete answer first.*ignored/i);
  expect(automatic).not.toContain("ask one reasoning question");
  const guided = (await call("teach", { ...input, questioning: "guided" })).teachingDirective.join(" ");
  expect(guided).toContain("Ask one reasoning or inference question");
  expect(guided).not.toContain("complete answer first");
});

async function recentPractice() {
  const { call } = await fixture();
  const topics = ["Widget branching", "Widget joining", "Widget scaling", "Widget routing"];
  const { planToken } = await call("plan", { topic: "Widget processing", topics, learner: "Ada" });
  await call("confirm_plan", { planToken, learnerApproved: true });
  for (const [i, title] of topics.slice(0, 3).entries()) {
    const next = await call("next_lesson");
    expect(next.learnerLevel).toBeUndefined();
    const { lessonToken } = await call("start_lesson", { ...task, task: "Explain " + title, lessonToken: next.lessonToken });
    await call("submit_answer", i === 1
      ? { lessonToken, answer: "Split.", assessment: miss, feedback: { explanation: "Work is shared." } }
      : { lessonToken, answer, assessment });
  }
  return call;
}

it("asks first on an unfamiliar topic after strong, miss, strong", async () => {
  const call = await recentPractice();
  const next = await call("next_lesson");
  const start = await call("start_lesson", { ...task, lessonToken: next.lessonToken });
  for (const turn of [next, start, await call("next_lesson")]) {
    expect(turn.learnerLevel).toContain("demanding");
    expect(turn.teachingDecision.recommendedMove).toBe("ask_independently");
    expect(turn.details.pedagogy.stage).toBe("independent");
    expect(JSON.stringify(turn)).not.toMatch(/worked[ _]example|teach before testing|new or rusty/i);
  }
});

it("expires recent strength after fifteen days without changing the topic", async () => {
  const call = await recentPractice();
  const next = await call("next_lesson");
  expect(next.learnerLevel).toContain("demanding");
  await call("start_lesson", { ...task, lessonToken: next.lessonToken });
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(Date.now() + 15 * 86400000);
    const later = await call("next_lesson");
    expect(later.learnerLevel).toBeUndefined();
    expect(later.teachingDecision.recommendedMove).toBe("offer_worked_example");
    expect(later.how).toMatch(/teach what the question needs/i);
  } finally { vi.useRealTimers(); }
});

it("keeps the last gap and teaching out of unaided review, interview and mock prompts", async () => {
  const { call, token } = await checkFixture();
  const answer = "Still splitting a private widget";
  const { nextStep } = await call("submit_answer", { lessonToken: token, answer, linkDemonstrated: false });
  await call("save_help", { lessonToken: token, kind: "answer", text: "Private solution trace." });
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(Date.parse(nextStep.thisTopicReturns) + 1000);
    for (const mode of ["interview", "mock", "review"]) {
      const next = await call("next_lesson", { mode });
      expect(next.details.intent).toMatchObject({ deliveryContext: mode, reasonKind: "due_retrieval" });
      expect(next.details.pedagogy.stage).toBe("independent");
      expect(JSON.stringify(next)).not.toMatch(/stillUnclear|private widget|Private solution trace|offer_worked_example/);
      if (mode === "review") {
        const start = await call("start_lesson", { lessonToken: next.lessonToken, ...task, task: "Compare two pools." });
        expect(start.teachingDecision.recommendedMove).toBe("ask_independently");
        expect(start.stillUnclear).toBeUndefined();
      }
    }
  } finally { vi.useRealTimers(); }
});

it("keeps explicit requests for the basics ahead of recent successes", async () => {
  const { call } = await fixture();
  const { planToken } = await call("plan", { topic: "Widget processing", topics: ["Widget A", "Widget B", "Widget C"], level: "new" });
  await call("confirm_plan", { planToken, learnerApproved: true });
  for (const title of ["Widget A", "Widget B"]) {
    const { lessonToken } = await call("next_lesson");
    const start = await call("start_lesson", { ...task, lessonToken, task: "Explain " + title });
    await call("submit_answer", { lessonToken: start.lessonToken, answer, assessment });
  }
  const third = await call("next_lesson");
  expect(third.learnerLevel).toContain("basics");
  expect(third.how).toContain("Teach what the question needs");
  expect(third.teachingRules.join(" ")).toContain("analogy");
  expect(third.teachingDecision.recommendedMove).not.toBe("ask_independently");
});

it("leaves legacy guidance and check validation byte-identical across learner calls", async () => {
  const { stop, dataDir, token } = await checkFixture();
  await stop();
  const legacy = createLearningOsRuntime({ dataDir, reposConfig: { repos: {} } });
  const learner = legacy.forCatalog("learner");
  const snapshot = async () => JSON.stringify([
    legacy.getTools(), legacy.instructions,
    await legacy.callTool("study_resume", { profile: "ada", oneEpisode: true }),
    await legacy.callTool("teach_topic", { question: "Why does caching help?" }),
  ]);
  try {
    const before = await snapshot();
    expect(before).toContain("ask one reasoning question");
    expect(before).toContain("leave the question pending");
    await learner.callTool("teach", { question: "Why does caching help?", topic: "Caching" });
    await learner.callTool("next_lesson");
    await expect(learner.callTool("submit_answer", { lessonToken: token, answer: "idk" })).rejects.toMatchObject({ code: "CHECK_VERDICT_REQUIRED" });
    const reconstruct = (outcome: string) => legacy.callTool("study_repair", {
      profile: "ada", attemptId: 1, action: "reconstruct", outcome, responseText: "idk",
    });
    await expect(reconstruct("unresolved")).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    await expect(reconstruct("completed")).rejects.toMatchObject({ code: "RECONSTRUCTION_RESPONSE_REQUIRED" });
    expect(await snapshot()).toBe(before);
  } finally { legacy.close(); }
});

it("keeps an earlier independent success in evidence but reports a later gap on that topic", async () => {
  const { call, open, rows } = await fixture();
  const { lessonToken } = await open();
  const first = await call("submit_answer", { lessonToken, answer, assessment });
  const topic = "Scalability Fundamentals";
  expect((await call("progress")).goal.doneWithoutHelp).toContain(topic);
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(Date.parse(first.nextStep.thisTopicReturns) + 1000);
    const review = await call("next_lesson", { mode: "review" });
    const started = await call("start_lesson", { lessonToken: review.lessonToken, ...task, task: "Explain a four-node pool." });
    const check = await call("submit_answer", { lessonToken: started.lessonToken, answer: "Split requests.", assessment: miss,
      feedback: { explanation: "A request goes to one node.", checkQuestion: "What changes with four nodes?" } });
    await call("submit_answer", { lessonToken: check.lessonToken, answer: "It splits in four.", linkDemonstrated: false });
    const { goal } = await call("progress");
    expect(goal.stillUnclear).toContain(topic);
    expect(goal.doneWithoutHelp ?? []).not.toContain(topic);
    expect(rows("evidence_events").map(x => x.result)).toEqual(["correct", "incorrect"]);
  } finally { vi.useRealTimers(); }
});

it("records help on an open check and keeps the question and first mark", async () => {
  const { call, token, rows } = await checkFixture();
  const help = { lessonToken: token, kind: "explanation", text: "Think of checkout lanes." };
  for (let i = 0; i < 2; i++) expect(await call("save_help", help)).toMatchObject({ saved: true, phase: "awaiting_check_answer", lessonToken: token });
  expect(rows("exposure_events").map((row) => row.exposure_type)).toEqual(["corrective_feedback_shown", "explanation_shown"]);
  expect(await call("save_help", { ...help, kind: "answer" }, true)).toMatchObject({ code: "CHECK_STILL_OPEN", error: expect.stringContaining("submit_answer") });
  expect((await call("submit_answer", { lessonToken: token, answer: "just tell me", linkDemonstrated: false })).phase).toBe("gap_still_open");
  expect((await call("save_help", { ...help, kind: "answer" })).show).toBe(help.text);
  expect(rows("evidence_events").map((row) => row.result)).toEqual(["incorrect"]);
});

it("shares one private map across the two listeners without resuming a lesson or switching learner", async () => {
  const secret = "testpathsecretforthetestserver";
  const env = {
    LEARNING_OS_DATA_DIR: temp(), LEARNING_OS_MCP_BEARER_TOKEN: bearerToken, LEARNING_OS_MCP_CATALOG: "learner",
    LEARNING_OS_MCP_SECONDARY_PORT: "4999", LEARNING_OS_MCP_SECONDARY_PATH_SECRET: secret,
    LEARNING_OS_MCP_SECONDARY_CATALOG: "learner", LEARNING_OS_MAP_ORIGIN: "https://learn.example",
  };
  const listeners = createHostedListeners(env);
  const primary = await listen(listeners[0]!.server);
  const secondary = await listen(listeners[1]!.server);
  const a = client(primary + "/mcp"), b = client(secondary + "/" + secret + "/mcp");
  expect(await a("progress", { show: "map" })).toMatchObject({ hasPlan: false });
  async function add(learner: string, topic: string) {
    const { planToken } = await a("plan", { learner, topic, topics: [topic] });
    await b("confirm_plan", { planToken, learnerApproved: true });
  }
  await add("Alice", "Caching fundamentals");
  const { lessonToken } = await a("start_lesson", { ...task, lessonToken: (await b("next_lesson")).lessonToken });
  expect((await a("progress")).mapUrl).toBeUndefined();
  const issued = Date.now();
  const link = await b("progress", { show: "map" });
  expect(link.mapUrl).toMatch(/^https:\/\/learn\.example\/map\/\d{13}\.[a-f0-9]{64}$/);
  expect(Date.parse(link.expiresAt) - issued).toBeGreaterThanOrEqual(7 * 86_400_000);
  const path = new URL(link.mapUrl).pathname;
  expect((await fetch(primary + "/mcp")).status).toBe(401);
  const response = await fetch(primary + path);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
  const page = await response.text();
  expect(page).toContain("Caching fundamentals");
  expect(page).toContain("In progress");
  expect(page).toContain("<b>Next</b>");
  expect(page).not.toContain(task.task);
  expect(page).not.toContain(lessonToken);
  expect((await b("next_lesson")).lessonToken).toBe(lessonToken);
  await a("submit_answer", { lessonToken, answer, assessment });
  await add("Alice", "Rain shadows");
  await add("Bob", "Private subject");
  await b("next_lesson", { learner: "Bob" });
  const updated = await (await fetch(secondary + path)).text();
  expect(updated).toContain("Rain shadows");
  expect(updated).toContain("1 of 2 without help");
  expect(updated).toContain("Scalability Fundamentals");
  expect(updated).toContain("Requires <a");
  expect(updated).not.toMatch(/Alice|Bob|Private subject|More nodes|Covers both|private-requirement|Throughput increases/);
  expect((await a("progress")).learner).toBe("Bob");
  expect((await fetch(secondary + path.slice(0, -1) + (path.endsWith("0") ? "1" : "0"))).status).toBe(404);
  expect((await fetch(secondary + path, { method: "POST" })).status).toBe(404);
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse(link.expiresAt));
  try {
    const expired = await fetch(primary + path);
    expect(expired.status).toBe(404);
    expect(await expired.text()).not.toContain("Caching");
  } finally {
    clock.mockRestore();
  }
});

it("shows a map in words with no web origin, including assisted work", async () => {
  const { call, open, url } = await fixture();
  const { lessonToken } = await open("Ada", "Worked example.");
  await call("submit_answer", { lessonToken, answer, assessment });
  const result = await call("progress", { show: "map" });
  expect(result.mapUrl).toBeUndefined();
  expect(result.plans[0].topics.some((topic: { standing: string }) => topic.standing === "Practised with help")).toBe(true);
  expect((await fetch(new URL("/map/test", url()))).status).toBe(404);
  await call("progress", { show: "map", goal: "Scale" }, true);
});

it("has the teacher propose custom connections, order prerequisites and carry them across subjects and restarts", async () => {
  const { call, restart, rows } = await fixture();
  const subject = { learner: "Ada", topic: "Photography" };
  const first = await call("plan", subject);
  expect(first.how).toContain("propose connections yourself");
  const lessons = { ...subject, topics: ["Depth of field", "Aperture", "Shutter speed", "Motion blur"] };
  const connections = [
    { topic: "Depth of field", kind: "prerequisite", other: "Aperture" },
    { topic: "Motion blur", kind: "builds_on", other: "Shutter speed" },
    { topic: "Shutter speed", kind: "related", other: "Aperture" },
  ];
  const independent = await call("plan", { ...lessons, connections: [] });
  const draft = await call("plan", { ...lessons, connections });
  expect(draft.connections).toEqual(connections);
  expect(draft.planToken).not.toBe(independent.planToken);
  expect(draft.topics.indexOf("Aperture")).toBeLessThan(draft.topics.indexOf("Depth of field"));
  expect((await call("progress", { show: "map" })).hasPlan).toBe(false);
  await restart();
  const approve = (planToken: string) => call("confirm_plan", { planToken, learnerApproved: true });
  await approve(draft.planToken);
  const map = async () => (await call("progress", { show: "map", learner: "Ada" })).plans;
  const [photo] = await map();
  expect(photo.topics.find((t: { next?: boolean }) => t.next)?.name).not.toBe("Depth of field");
  expect(photo.topics).toContainEqual(expect.objectContaining({ name: "Depth of field", prerequisites: ["Aperture"] }));
  expect(photo.topics).toContainEqual(expect.objectContaining({ name: "Motion blur", buildsOn: ["Shutter speed"] }));
  expect(photo.connections).toMatchObject([connections[2]]);
  expect(rows("concepts").find(c => c.title === "Motion blur")?.prerequisites).toBe("[]");
  const video = { topic: "Filmmaking", learner: "Ada" };
  expect((await call("plan", video)).alreadyLearning[0].topics).toContain("Depth of field");
  const linked = await call("plan", { ...video, topics: ["Rack focus", "Foley sounds"],
    connections: [{ topic: "Rack focus", kind: "builds_on", other: "Depth of field", otherPlan: "Photography" }] });
  const stale = await call("plan", { topic: "Portraits", topics: ["Subject isolation"],
    connections: [{ topic: "Subject isolation", kind: "builds_on", other: "Depth of field" }] });
  expect(await map()).toHaveLength(1);
  await approve(linked.planToken);
  await restart();
  const film = async () => (await map()).find((p: { name: string }) => p.name === "Filmmaking");
  expect((await film()).connections).toEqual([{ topic: "Rack focus", kind: "builds_on", other: "Depth of field", otherPlan: "Photography" }]);
  for (const field of ["remove", "putBack"]) {
    await approve((await call("plan", { change: { goal: "Photography", [field]: ["Depth of field"] } })).planToken);
    expect(((await film()).connections ?? []).length).toBe(field === "remove" ? 0 : 1);
    if (field === "remove") {
      await call("confirm_plan", { planToken: stale.planToken, learnerApproved: true }, true);
      expect(await map()).toHaveLength(2);
    }
  }
  expect(rows("attempts")).toHaveLength(0);
});

it("rejects a cycle on putBack, including a link added after preview", async () => {
  const { call } = await fixture();
  const approve = (planToken: string, error = false) => call("confirm_plan", { planToken, learnerApproved: true }, error);
  const goal = "Drawing";
  const topics = ["Fine lines", "Pencil grip", "Light strokes"];
  const link = (topic: string, other: string) => ({ topic, other, kind: "builds_on" });
  await approve((await call("plan", { learner: "Ada", topic: goal, topics, connections: [
    link("Fine lines", "Pencil grip"), link("Pencil grip", "Light strokes"),
  ] })).planToken);
  await approve((await call("plan", { change: { goal, remove: ["Pencil grip"] } })).planToken);
  const restore = { change: { goal, putBack: ["Pencil grip"] } };
  const draft = await call("plan", restore);
  await approve((await call("plan", { addToGoal: goal, connections: [link("Light strokes", "Fine lines")] })).planToken);
  expect((await approve(draft.planToken, true)).code).toBe("INVALID_CONNECTION");
  expect((await call("plan", restore, true)).code).toBe("INVALID_CONNECTION");
  expect((await call("progress", { show: "map" })).plans[0].topics).toHaveLength(2);
});

it("rejects peer links in either direction when a new plan inherits a prerequisite", async () => {
  const { call } = await fixture();
  const topics = ["Fine lines", "Pencil grip"];
  const pair = { topic: "Fine lines", other: "Pencil grip" };
  const draft = await call("plan", { learner: "Ada", topic: "Drawing", topics, connections: [{ ...pair, kind: "prerequisite" }] });
  await call("confirm_plan", { planToken: draft.planToken, learnerApproved: true });
  for (const edge of [pair, { topic: pair.other, other: pair.topic }]) {
    const result = await call("plan", { learner: "Ada", topic: "Sketching", topics, connections: [{ ...edge, kind: "related" }] }, true);
    expect(result.code).toBe("INVALID_CONNECTION");
  }
  expect((await call("progress", { show: "map" })).plans).toHaveLength(1);
});

it("distinguishes shared concepts in different plans while rejecting actual cross-plan cycles", async () => {
  const { call } = await fixture();
  const approve = (planToken: string) => call("confirm_plan", { planToken, learnerApproved: true });
  const link = (topic: string, other: string, otherPlan?: string) => ({ topic, other, otherPlan, kind: "builds_on" });
  for (const [topic, first, second] of [["Drawing", "Fine lines", "Pencil grip"], ["Sketching", "Heavy strokes", "Fine lines"]] as const) {
    await approve((await call("plan", { learner: "Ada", topic, topics: [first, second], connections: [link(first, second)] })).planToken);
  }
  await approve((await call("plan", { addToGoal: "Drawing", connections: [link("Pencil grip", "Heavy strokes", "Sketching")] })).planToken);
  const cycle = await call("plan", { addToGoal: "Sketching", connections: [link("Fine lines", "Pencil grip", "Drawing")] }, true);
  expect(cycle.code).toBe("INVALID_CONNECTION");
});

it("links existing lessons only after approval, rejects loops, unknown endpoints and other learners", async () => {
  const { call } = await fixture();
  for (const learner of ["Ada", "Bob"]) {
    const draft = await call("plan", { learner, topic: "Drawing", topics: learner === "Ada" ? ["Pencil grip", "Fine lines"] : ["Other learner only"] });
    await call("confirm_plan", { planToken: draft.planToken, learnerApproved: true });
  }
  const scope = { learner: "Ada", addToGoal: "Drawing" };
  const connection = { topic: "Fine lines", kind: "builds_on", other: "Pencil grip" };
  const review = await call("plan", scope);
  expect(JSON.stringify(review)).not.toContain("Other learner only");
  for (const other of ["Unknown topic", "Other learner only", "Fine lines"]) {
    await call("plan", { ...scope, connections: [{ ...connection, other }] }, true);
  }
  const draft = await call("plan", { ...scope, connections: [connection, connection] });
  expect(draft.connections).toEqual([connection]);
  const lines = async () => (await call("progress", { show: "map", learner: "Ada" })).plans[0].topics.find((t: { name: string }) => t.name === "Fine lines");
  expect((await lines()).buildsOn).toBeUndefined();
  for (let i = 0; i < 2; i++) await call("confirm_plan", { planToken: draft.planToken, learnerApproved: true });
  expect((await lines()).buildsOn).toEqual(["Pencil grip"]);
  await call("plan", { ...scope, connections: [{ topic: "Pencil grip", kind: "prerequisite", other: "Fine lines" }] }, true);
  expect(JSON.stringify(await call("progress", { show: "map", learner: "Bob" }))).not.toContain("Pencil grip");
});

it("refreshes an existing private map with readable links between plans and separate line styles", async () => {
  const [listener] = createHostedListeners({ LEARNING_OS_DATA_DIR: temp(), LEARNING_OS_MCP_CATALOG: "learner",
    LEARNING_OS_MCP_BEARER_TOKEN: bearerToken, LEARNING_OS_MAP_ORIGIN: "https://learn.example" });
  const origin = await listen(listener!.server);
  const call = client(origin + "/mcp");
  const approve = (planToken: string) => call("confirm_plan", { planToken, learnerApproved: true });
  await approve((await call("plan", { topic: "Photography", topics: ["Aperture", "Depth of field"] })).planToken);
  const path = new URL((await call("progress", { show: "map" })).mapUrl).pathname;
  const page = async () => (await fetch(origin + path)).text();
  const draft = await call("plan", { topic: "Filmmaking", topics: ["Lens focus", "Rack focus", "Camera blocking", "Follow focus"],
    connections: [
      { topic: "Rack focus", kind: "prerequisite", other: "Lens focus" },
      { topic: "Follow focus", kind: "builds_on", other: "Rack focus" },
      { topic: "Camera blocking", kind: "related", other: "Rack focus" },
      { topic: "Rack focus", kind: "builds_on", other: "Depth of field", otherPlan: "Photography" },
    ] });
  expect(await page()).not.toContain("Rack focus");
  await approve(draft.planToken);
  const html = await page();
  expect(html).toContain('stroke-dasharray="5 4"');
  expect(html).toMatch(/Requires <a [^>]*>Lens focus/);
  expect(html).toMatch(/Builds on <a [^>]*>Rack focus/);
  expect(html).toContain("is related to");
  const target = /Rack focus<\/a> builds on\s+<a href="#([^"]+)">Depth of field<\/a> in Photography/.exec(html);
  expect(target).toBeTruthy();
  expect(html.split('id="' + target![1] + '"')[1]!.split("</li>")[0]).toContain("<strong>Depth of field</strong>");
});
