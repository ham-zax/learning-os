import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { getConcept, getGoalObjectives, listGoals } from "../db/database.js";
import { getLearningObjective } from "../kernel/foundation.js";
import type { CatalogConcept, OnboardingProposal } from "../onboarding/types.js";
import type { Connection } from "./catalog.js";
import { InputError } from "./input-error.js";

export const connectionGuidance = "Use your subject knowledge and any source pages to propose connections yourself. "
  + "Use exact lesson or part names. Compare with this learner's alreadyLearning for links across subjects. "
  + "For each topic, prerequisite means it needs the other first, builds_on means it extends the other, related means either can come first. "
  + "For example, Depth of field builds_on Aperture. Never infer a connection from list order alone. Send connections: [] if none fit.";

type Node = { id: string; name: string; needs: string[]; goal: string; plan: string };
export type Edge = { goal: string; from: string; kind: Connection["kind"]; otherGoal: string; to: string };
export type PendingConnections = { links: Edge[]; added: Node[]; profile: string | null };
const key = (s: string) => s.trim().toLowerCase();
const planName = (s: string) => key(s.replace(/^Preparation: /iu, ""));
const invalid = (message: string): never => { throw new InputError("INVALID_CONNECTION", message); };

// Match only active lessons in this profile. A removed topic loses its links until it returns.
type Membership = { goalId: string; removed: string[] };
function inventory(db: Database.Database, preview?: Membership): Node[] {
  return listGoals(db).flatMap(goal => {
    const links = preview?.goalId === goal.id
      ? getGoalObjectives(db, goal.id, { includeInactive: true }).filter(row => !preview.removed.includes(row.objective_id))
      : getGoalObjectives(db, goal.id);
    const ids = new Set(links.map(row => getLearningObjective(db, row.objective_id)?.concept_id));
    return [...ids].flatMap(id => {
      const c = id && getConcept(db, id);
      return c ? [{ goal: goal.id, plan: goal.name, id: c.id, name: c.title, needs: c.prerequisites }] : [];
    });
  });
}

export function savedConnections(db: Database.Database): Edge[] {
  const rows = db.prepare("SELECT content FROM teaching_artifacts WHERE id GLOB 'topic-link:*'").pluck().all();
  return rows.map(row => JSON.parse(String(row)) as Edge);
}

const vertex = (goal: string, id: string) => JSON.stringify([goal, id]);

function validate(nodes: Node[], library: CatalogConcept[], saved: Edge[], proposed: Edge[]) {
  const catalog = new Map(library.map(c => [c.conceptId, [...c.prerequisites, ...(c.buildsOn ?? [])]]));
  const parents = new Map<string, Set<string>>();
  for (const n of nodes) {
    const id = vertex(n.goal, n.id);
    const needs = parents.get(id) ?? new Set<string>();
    for (const parent of [...n.needs, ...(catalog.get(n.id) ?? [])]) needs.add(vertex(n.goal, parent));
    parents.set(id, needs);
  }
  const active = (goal: string, id: string) => parents.has(vertex(goal, id));
  for (const edge of saved) {
    if (edge.kind !== "related" && active(edge.goal, edge.from) && active(edge.otherGoal, edge.to)) {
      parents.get(vertex(edge.goal, edge.from))!.add(vertex(edge.otherGoal, edge.to));
    }
  }
  for (const { goal, from, kind, otherGoal, to } of proposed) {
    if (!active(goal, from) || !active(otherGoal, to)) invalid("A topic has left the plan. Draft the connections again.");
    const source = vertex(goal, from);
    const target = vertex(otherGoal, to);
    if (source === target) invalid("A lesson cannot link to itself.");
    const previous = saved.find(e => (e.goal === goal && e.from === from && e.otherGoal === otherGoal && e.to === to)
      || (e.goal === otherGoal && e.from === to && e.otherGoal === goal && e.to === from));
    if (previous && previous.kind !== kind) invalid("The plan already has a different connection for these two topics.");
    if (kind === "related") {
      if (parents.get(source)?.has(target) || parents.get(target)?.has(source)) {
        invalid("These lessons already have a prerequisite or builds_on connection.");
      }
      continue;
    }
    const seen = new Set<string>();
    const pending = [target];
    while (pending.length) {
      const id = pending.pop()!;
      if (id === source) invalid("These connections form a cycle. Remove a direction or use related for peers.");
      if (seen.has(id)) continue;
      seen.add(id);
      pending.push(...(parents.get(id) ?? []));
    }
    parents.get(source)!.add(target);
  }
}

/** Recheck the graph that will be visible after a removed lesson returns. */
export function checkRestoration(db: Database.Database, membership: Membership, library: CatalogConcept[]) {
  const nodes = inventory(db, membership);
  const active = new Set(nodes.map(n => vertex(n.goal, n.id)));
  const edges = savedConnections(db).filter(e =>
    active.has(vertex(e.goal, e.from)) && active.has(vertex(e.otherGoal, e.to)));
  validate(nodes, library, edges, edges);
}

/** Resolve names before approval. An empty goal denotes the new plan until onboarding assigns it an ID. */
export function proposeConnections(
  requests: Connection[], db: Database.Database | null, library: CatalogConcept[],
  goal = "", proposal?: OnboardingProposal,
) {
  const saved = db ? inventory(db) : [];
  const added = (proposal?.coverage ?? []).flatMap(c => {
    const id = c.conceptId ?? c.suggestedConceptId;
    if (!id || c.disposition !== "include") return [];
    const inherited = db && getConcept(db, id);
    return [{ id, name: c.label, goal, plan: "", needs: inherited?.prerequisites ?? c.prerequisites }];
  });
  const nodes = [...added, ...saved.filter(n => !added.some(a => n.id === a.id && n.goal === a.goal))];
  const local = nodes.filter(n => n.goal === goal);
  function find(name: string, candidates: Node[]): Node {
    const matches = candidates.filter(n => key(n.name) === key(name));
    if (matches.length === 1) return matches[0]!;
    return invalid(matches.length ? "Ambiguous topic. Specify its otherPlan." : "Use an exact lesson or part in this plan or the learner's own saved plans.");
  }
  const links: Edge[] = [];
  const preview: Connection[] = [];
  const order: { topic: string; needs: string[] }[] = [];
  for (const request of requests) {
    const from = find(request.topic, local);
    const pool = request.otherPlan ? saved.filter(n => planName(n.plan) === planName(request.otherPlan!))
      : local.some(n => key(n.name) === key(request.other)) ? local : saved;
    const other = find(request.other, pool);
    const { kind } = request;
    const duplicate = links.find(e => (e.from === from.id && e.to === other.id && e.otherGoal === other.goal)
      || (e.otherGoal === goal && other.goal === goal && e.from === other.id && e.to === from.id));
    if (duplicate) {
      if (duplicate.kind !== kind || (kind !== "related" && duplicate.from !== from.id)) invalid("Choose one relationship and direction for each pair.");
      continue;
    }
    links.push({ goal, from: from.id, kind, otherGoal: other.goal, to: other.id });
    preview.push({ topic: from.name, kind, other: other.name, ...(other.goal !== goal && { otherPlan: other.plan }) });
    // The engine can order newly authored lessons. Existing courses and other subjects keep their own timing.
    if (kind === "prerequisite" && other.goal === goal && added.includes(from)
      && !library.some(c => c.conceptId === from.id) && !(db && getConcept(db, from.id))) {
      order.push({ topic: from.name, needs: [other.name] });
    }
  }
  validate(nodes, library, db ? savedConnections(db) : [], links);
  return { links, added, preview, order };
}

/** Check active endpoints again before onboarding writes a new goal or extends an old one. */
export function checkPending(db: Database.Database, { added, links }: PendingConnections, library: CatalogConcept[]) {
  validate([...added, ...inventory(db)], library, savedConnections(db), links);
}

export function saveConnections(db: Database.Database, goalId: string, links: Edge[], library: CatalogConcept[]) {
  const edges = links.map(e => ({ ...e, goal: e.goal || goalId, otherGoal: e.otherGoal || goalId }));
  db.transaction(() => {
    const saved = savedConnections(db);
    validate(inventory(db), library, saved, edges);
    const insert = db.prepare("INSERT OR IGNORE INTO teaching_artifacts (id, content, content_format, created_at) VALUES (?, ?, 'text', ?)");
    for (const edge of edges) {
      if (edge.kind === "related" && saved.some(e => e.kind === edge.kind && e.goal === edge.otherGoal
        && e.otherGoal === edge.goal && e.from === edge.to && e.to === edge.from)) continue;
      const content = JSON.stringify(edge);
      insert.run("topic-link:" + createHash("sha256").update(content).digest("hex"), content, new Date().toISOString());
    }
  }).immediate();
}
