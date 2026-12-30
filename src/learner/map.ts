import { timingSafeEqual } from "node:crypto";
import type Database from "better-sqlite3";
import { getConcept, getGoalObjectives, listGoals } from "../db/database.js";
import { getLearningObjective } from "../kernel/foundation.js";
import { describeGoal, describeNextStep } from "../learner-view.js";
import { allCatalogConcepts, loadKnowledgeCatalog } from "../onboarding/catalog.js";
import type { LearnerProfile } from "../profile/index.js";
import type { TeacherKernel } from "../teacher.js";
import { topicsByPart } from "./parts.js";
import { placings } from "./syllabus.js";
import { withOpenGaps } from "./teaching.js";
import { savedConnections } from "./connections.js";
import type { Connection } from "./catalog.js";

export const STATES = {
  done: { mark: "✓", label: "Can do without help" },
  helped: { mark: "◐", label: "Practised with help" },
  unclear: { mark: "!", label: "Tried, still unclear" },
  open: { mark: "◒", label: "In progress" },
  new: { mark: "○", label: "Not started" },
} as const;

export type MapTopic = {
  id: string;
  name: string;
  group?: string;
  phase?: string;
  state: keyof typeof STATES;
  check: boolean;
  next: boolean;
  after: string[];
  required?: string[];
};
type MapConnection = { kind: Connection["kind"]; from: number; plan: number; to: number };
export type MapPlan = { name: string; topics: MapTopic[]; connections?: MapConnection[] };

/** Use the same standing, open corrections and next step as progress. Never resume a session. */
export function learningMap(db: Database.Database, profile: string, kernel: TeacherKernel, knowledgeRoot: string): MapPlan[] {
  const now = new Date().toISOString();
  const catalog = new Map(allCatalogConcepts(loadKnowledgeCatalog(knowledgeRoot)).map(c => [c.conceptId, c]));
  const goals = listGoals(db);
  const plans: MapPlan[] = goals.map(({ id: goalId, name }) => {
    const step = describeNextStep(db, kernel.getStudyContinuation({ goalId, oneEpisode: true, now }), { profile, goalId, now });
    const next = step.kind === "resume" || step.kind === "recommend" ? step.topic : null;
    const view = withOpenGaps(db, goalId, { ...describeGoal(db, goalId, now) }) as Record<string, string[] | undefined>;
    const states: Array<[MapTopic["state"], string[] | undefined]> = [
      ["unclear", view.stillUnclear], ["unclear", view.triedWithoutHelp], ["done", view.doneWithoutHelp],
      ["helped", view.practisedWithHelp], ["open", view.inProgress],
    ];
    const groups = topicsByPart(db, goalId);
    const places = placings(db, goalId);
    const ids = new Set(getGoalObjectives(db, goalId).flatMap(({ objective_id }) => getLearningObjective(db, objective_id)?.concept_id ?? []));
    const topics = [...ids].flatMap(id => {
      const concept = getConcept(db, id);
      if (!concept) return [];
      const title = concept.title;
      const course = catalog.get(id);
      const included = (other: string) => other !== id && ids.has(other);
      const required = [...new Set([...concept.prerequisites, ...course?.prerequisites ?? []])].filter(included);
      const links = new Set([...required, ...course?.buildsOn ?? []]);
      return [{
        id, name: title, group: groups.get(title), phase: places.get(id)?.phase,
        state: states.find(([, names]) => names?.includes(title))?.[0] ?? "new",
        check: view.readyToCheck?.includes(title) ?? false, next: title === next,
        required, after: [...links].filter(included),
      }];
    });
    return { name: name.replace(/^Preparation: /u, ""), topics };
  });
  // Bind both endpoints to active plan membership. Never reconnect by a similar title.
  for (const link of savedConnections(db)) {
    const source = plans[goals.findIndex(g => g.id === link.goal)];
    const plan = goals.findIndex(g => g.id === link.otherGoal);
    const dest = plans[plan];
    if (!source || !dest) continue;
    const from = source.topics.findIndex(t => t.id === link.from);
    const to = dest.topics.findIndex(t => t.id === link.to);
    if (from < 0 || to < 0) continue;
    const topic = source.topics[from]!;
    if (source === dest && link.kind !== "related") {
      if (!topic.after.includes(link.to)) topic.after.push(link.to);
      if (link.kind === "prerequisite" && !topic.required?.includes(link.to)) topic.required!.push(link.to);
    } else {
      (source.connections ??= []).push({ from, kind: link.kind, plan, to });
    }
  }
  return plans;
}

/** Stdio and private installations without a web origin can show the same map in chat. */
export function mapInWords(plans: MapPlan[]) {
  return plans.map(({ name, topics, connections }) => {
    const titles = new Map(topics.map(topic => [topic.id, topic.name]));
    return { name,
      ...(connections && { connections: connections.map(link => ({
        topic: topics[link.from]!.name, kind: link.kind, otherPlan: plans[link.plan]!.name, other: plans[link.plan]!.topics[link.to]!.name,
      })) }),
      topics: topics.map(({ name, group, phase, state, check, next, after, required }) => ({
      name, group, phase, standing: STATES[state].label, ...(next && { next }), ...(check && { readyToCheck: true }),
      ...(after.length && { buildsOn: after.map(id => titles.get(id)) }),
      ...(required?.length && { prerequisites: required.map(id => titles.get(id)) }),
    })) };
  });
}

type Sign = (...parts: unknown[]) => string;
const seal = (sign: Sign, owner: LearnerProfile, until: number) => sign("map", owner.id, owner.createdAt, until);

export function mapLink(origin: string, sign: Sign, owner: LearnerProfile) {
  const until = Date.now() + 7 * 86_400_000;
  return {
    mapUrl: `${origin}/map/${until}.${seal(sign, owner, until)}`,
    expiresAt: new Date(until).toISOString(),
    how: "Show the private link as 'My learning map'. Anyone with it can see topics and progress for seven days. Do not send it to another service.",
  };
}

/** No names in URLs. A change of active learner must never redirect an existing link. */
export function mapOwner(sign: Sign, profiles: LearnerProfile[], token: string): string | undefined {
  const match = /^(\d{13})\.([a-f0-9]{64})$/u.exec(token);
  if (!match || Number(match[1]) <= Date.now()) return;
  const given = Buffer.from(match[2]!, "hex");
  return profiles.find(profile => timingSafeEqual(given, Buffer.from(seal(sign, profile, Number(match[1])), "hex")))?.id;
}
