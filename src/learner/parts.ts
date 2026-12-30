import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { getConcept, getGoalObjectives } from "../db/database.js";
import { getLearningObjective } from "../kernel/foundation.js";
import { describeGoal } from "../learner-view.js";
import { compareTopic, topicKey } from "./trail.js";

/** A topic too big for one question. Each part is a skill of its own; this only remembers what they belong to. */
export type Topic = { topic: string; parts: string[] };

const prefix = (goalId: string) => `topic-part:${goalId}:`;

function conceptsOf(db: Database.Database, goalId: string) {
  const ids = getGoalObjectives(db, goalId, { includeInactive: true }).map(link => getLearningObjective(db, link.objective_id)?.concept_id);
  return [...new Set(ids)].flatMap(id => { const concept = id ? getConcept(db, id) : undefined; return concept ? [concept] : []; });
}

export function saveParts(db: Database.Database, goalId: string, topics: readonly Topic[]): void {
  const concepts = conceptsOf(db, goalId);
  const insert = db.prepare("INSERT OR IGNORE INTO teaching_artifacts (id, content, content_format, created_at) VALUES (?, ?, 'text', ?)");
  for (const { topic, parts } of topics) for (const part of parts) {
    const concept = concepts.find(({ title }) => topicKey(title) === topicKey(part));
    if (concept) insert.run(`${prefix(goalId)}${concept.id}:${createHash("sha256").update(topic).digest("hex").slice(0, 16)}`, topic, new Date().toISOString());
  }
}

/** Part title to the topic it belongs to. The table is insert-only, so the newest entry counts. */
export function topicsByPart(db: Database.Database, goalId: string): Map<string, string> {
  const rows = db.prepare("SELECT id, content FROM teaching_artifacts WHERE substr(id, 1, ?) = ? ORDER BY rowid")
    .all(prefix(goalId).length, prefix(goalId)) as { id: string; content: string }[];
  const byConcept = new Map(rows.map(({ id, content }) => [id.slice(prefix(goalId).length, id.lastIndexOf(":")), content]));
  return new Map(conceptsOf(db, goalId).flatMap(({ id, title }) => byConcept.has(id) ? [[title, byConcept.get(id)!] as const] : []));
}

/** Gathers parts under their topic, in plan order. A topic without parts stays a plain name. */
export function gather(names: readonly string[], owner: ReadonlyMap<string, string>): Array<string | Topic> {
  const result: Array<string | Topic> = [];
  for (const name of names) {
    const topic = owner.get(name);
    const open = topic && result.find((item): item is Topic => typeof item !== "string" && item.topic === topic);
    if (!topic) result.push(name);
    else if (open) open.parts.push(name);
    else result.push({ topic, parts: [name] });
  }
  return result;
}

/** Parts a name covers: the topic's parts, or nothing if it is not such a topic. */
export function partsNamed(owner: ReadonlyMap<string, string>, name: string): string[] {
  return [...owner].filter(([, topic]) => compareTopic(topic, name) === "same").map(([part]) => part);
}

/** One part done is not the topic done, so say how far each topic is. */
export function topicProgress(db: Database.Database, goalId: string, done: readonly string[]) {
  const names = describeGoal(db, goalId, new Date().toISOString()).topicsInPlan;
  return gather(names, topicsByPart(db, goalId)).flatMap(item => {
    if (typeof item === "string") return [];
    const left = item.parts.filter(part => !done.includes(part));
    return [{ topic: item.topic, partsDoneWithoutHelp: item.parts.length - left.length, parts: item.parts.length, ...(left.length ? { left } : { complete: true }) }];
  });
}
