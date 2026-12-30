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
};
export type MapPlan = { name: string; topics: MapTopic[] };

/** Use the same standing, open corrections and next step as progress. Never resume a session. */
export function learningMap(db: Database.Database, profile: string, kernel: TeacherKernel, knowledgeRoot: string): MapPlan[] {
  const now = new Date().toISOString();
  const catalog = new Map(allCatalogConcepts(loadKnowledgeCatalog(knowledgeRoot))
    .map(c => [c.conceptId, [...c.prerequisites, ...c.buildsOn ?? []]]));
  return listGoals(db).map(({ id: goalId, name }) => {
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
      const links = new Set([...concept.prerequisites, ...catalog.get(id) ?? []]);
      return [{
        id, name: title, group: groups.get(title), phase: places.get(id)?.phase,
        state: states.find(([, names]) => names?.includes(title))?.[0] ?? "new",
        check: view.readyToCheck?.includes(title) ?? false, next: title === next,
        after: [...links].filter(other => other !== id && ids.has(other)),
      }];
    });
    return { name: name.replace(/^Preparation: /u, ""), topics };
  });
}

/** Stdio and private installations without a web origin can show the same map in chat. */
export function mapInWords(plans: MapPlan[]) {
  return plans.map(({ name, topics }) => {
    const titles = new Map(topics.map(topic => [topic.id, topic.name]));
    return { name, topics: topics.map(({ name, group, phase, state, check, next, after }) => ({
      name, group, phase, standing: STATES[state].label, ...(next && { next }), ...(check && { readyToCheck: true }),
      ...(after.length && { buildsOn: after.map(id => titles.get(id)) }),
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
