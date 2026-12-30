import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { createConcept, createDatabase, createGoal, createTopic, getConcept, setGoalObjective } from "../src/db/database.js";
import { createLearningObjective } from "../src/kernel/foundation.js";
import { learningMap, mapInWords, type MapTopic } from "../src/learner/map.js";
import { drawMap } from "../src/learner/map-page.js";
import { parseHostedHttpConfigFromEnv } from "../src/mcp-http.js";
import { createTeacherKernel } from "../src/teacher.js";

it("connects older plans via the course library without changing their lesson order", () => {
  const dir = mkdtempSync(join(tmpdir(), "learning-map-"));
  const db = createDatabase(join(dir, "tutor.db"));
  try {
    const knowledgeRoot = resolve("knowledge");
    const kernel = createTeacherKernel(db, { knowledgeRoot });
    createTopic(db, { id: "js", name: "JavaScript" });
    createGoal(db, { id: "goal-js", name: "JavaScript", purpose: "interview" });
    for (const [id, title] of [["js-async-await", "async/await"], ["js-promises", "Promises"], ["js-closures", "Closures"]] as const) {
      createConcept(db, { id, topicId: "js", title });
      const objectiveId = id + ":explain";
      createLearningObjective(db, { id: objectiveId, conceptId: id, capabilityId: "explain" });
      setGoalObjective(db, { goalId: "goal-js", objectiveId, importance: "core" });
    }
    const continuation = () => kernel.getStudyContinuation({ goalId: "goal-js", oneEpisode: true });
    const before = continuation();
    expect(before.kind).toBe("recommend");
    const map = learningMap(db, "test", kernel, knowledgeRoot);
    const topics = mapInWords(map)[0]!.topics;
    expect(topics).toHaveLength(3);
    expect(topics.find(t => t.name === "async/await")?.buildsOn).toEqual(["Promises"]);
    expect(topics.find(t => t.name === "Closures")?.buildsOn).toBeUndefined();
    expect(drawMap(map)).toContain('class="graph"');
    expect(getConcept(db, "js-async-await")?.prerequisites).toEqual([]);
    const after = continuation();
    expect(after.kind === "recommend" && after.item.intent.objectiveId)
      .toBe(before.kind === "recommend" && before.item.intent.objectiveId);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("escapes plan and topic labels and keeps every connection readable even with cycles", () => {
  const topic: MapTopic = { id: "a", name: "<script>test</script>", state: "unclear", check: true, next: true, after: ["b"] };
  const page = drawMap([{ name: '<img src="x">', topics: [topic, { ...topic, id: "b", name: "B & C", after: ["a"] }] }]);
  expect(page).not.toMatch(/<script|<img|class="graph"/);
  expect(page).toContain("&#60;script&#62;");
  expect(page).toContain("B &#38; C");
  expect(page.match(/Builds on/g)).toHaveLength(2);
  expect(page).toContain("Tried, still unclear");
  expect(page).toContain("Check due");
});

it("rejects unsafe or non-origin map destinations before starting a listener", () => {
  for (const origin of ["http://example.org", "https://user@example.org", "https://example.org/path", "https://example.org?q"]) {
    expect(() => parseHostedHttpConfigFromEnv({
      LEARNING_OS_MCP_BEARER_TOKEN: "synthetic-key-used-only-in-test", LEARNING_OS_MAP_ORIGIN: origin,
    })).toThrow(/MAP_ORIGIN/);
  }
});
