import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { getConcept, getGoalObjectives, listGoals } from "../db/database.js";
import { getLearningObjective } from "../kernel/foundation.js";
import { describeGoal } from "../learner-view.js";
import type { RepositoryRef } from "./repository.js";
import { topicKey } from "./trail.js";

/** What a plan says about a lesson beyond its name: the phase it is in and the pages it is taught from. */
export type Placing = { phase?: string; source?: RepositoryRef & { pages: string[] } };
export type Placed = Placing & { name: string };

const prefix = (goalId: string) => `topic-place:${goalId}:`;

export function savePlacings(db: Database.Database, goalId: string, placed: readonly Placed[]): void {
  const concepts = new Map(getGoalObjectives(db, goalId, { includeInactive: true }).flatMap(({ objective_id }) => {
    const concept = getConcept(db, getLearningObjective(db, objective_id)?.concept_id ?? "");
    return concept ? [[topicKey(concept.title), concept.id] as const] : [];
  }));
  const insert = db.prepare("INSERT OR IGNORE INTO teaching_artifacts (id, content, content_format, created_at) VALUES (?, ?, 'text', ?)");
  for (const { name, ...placing } of placed) {
    const concept = concepts.get(topicKey(name));
    if (!concept || (!placing.phase && !placing.source)) continue;
    const content = JSON.stringify(placing);
    insert.run(`${prefix(goalId)}${concept}:${createHash("sha256").update(content).digest("hex").slice(0, 16)}`, content, new Date().toISOString());
  }
}

/** By concept. The table is insert-only, so the newest entry counts. */
export function placings(db: Database.Database, goalId: string): Map<string, Placing> {
  const start = prefix(goalId);
  const rows = db.prepare("SELECT id, content FROM teaching_artifacts WHERE substr(id, 1, ?) = ? ORDER BY rowid").all(start.length, start) as { id: string; content: string }[];
  return new Map(rows.map(({ id, content }) => [id.slice(start.length, id.lastIndexOf(":")), JSON.parse(content) as Placing]));
}

/** The pages for a topic in this plan, or in another plan if this one names none. */
export function placingOf(db: Database.Database, goalId: string, conceptId: string): Placing {
  const own = placings(db, goalId).get(conceptId);
  if (own?.source) return own;
  const other = listGoals(db).map(({ id }) => placings(db, id).get(conceptId)).find((placing) => placing?.source);
  return { ...own, ...(other ? { source: other.source } : {}) };
}

/** How far each phase is. Empty for a plan without phases. */
export function phaseProgress(db: Database.Database, goalId: string, done: readonly string[]) {
  const byConcept = placings(db, goalId);
  const phases = new Map<string, Set<string>>();
  for (const { objective_id } of getGoalObjectives(db, goalId)) {
    const concept = getConcept(db, getLearningObjective(db, objective_id)?.concept_id ?? "");
    const phase = concept && byConcept.get(concept.id)?.phase;
    if (concept && phase) phases.set(phase, (phases.get(phase) ?? new Set()).add(concept.title));
  }
  return [...phases].map(([phase, lessons]) => ({ phase, lessons: lessons.size, doneWithoutHelp: [...lessons].filter((name) => done.includes(name)).length }));
}

/** What they already study, so a new plan can say what is covered and what is missing. */
export function studying(db: Database.Database) {
  const now = new Date().toISOString();
  return listGoals(db).slice(0, 6).map(({ id, name }) => {
    const { topicsInPlan, doneWithoutHelp } = describeGoal(db, id, now);
    return { plan: name, topics: topicsInPlan.slice(0, 40), ...(doneWithoutHelp.length ? { doneWithoutHelp } : {}) };
  });
}
