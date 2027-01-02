import type Database from "better-sqlite3";
import type { z } from "zod";
import {
  getActiveGoalStudyFocusEpisode, getGoal, getGoalObjectives, getGoalPreparation, setGoalObjective, setGoalPreparation,
} from "../db/database.js";
import { InputError } from "./input-error.js";
import { listResumableSessions } from "../kernel/foundation.js";
import { topicOf } from "../learner-view.js";
import type { PlanSchema } from "./catalog.js";
import { gather, partsNamed, topicsByPart } from "./parts.js";
import { compareTopic } from "./trail.js";

type Change = NonNullable<z.infer<typeof PlanSchema>["change"]>;
type Schedule = { minutesPerDay: number | null; daysPerWeek: number | null; deadline: string | null };
type PlanState = Schedule & { removed: string[] };
export type PlanChange = { profile: string; goalId: string; before: PlanState; after: PlanState };

const names = (db: Database.Database, ids: readonly string[]) => [...new Set(ids.map(id => topicOf(db, id)))];

function stateOf(db: Database.Database, goalId: string): PlanState {
  const { minutes_per_day, days_per_week } = getGoalPreparation(db, goalId)!;
  return {
    minutesPerDay: minutes_per_day, daysPerWeek: days_per_week, deadline: getGoal(db, goalId)?.deadline ?? null,
    removed: getGoalObjectives(db, goalId, { includeInactive: true }).filter(link => !link.is_active).map(link => link.objective_id).sort(),
  };
}
const same = (a: PlanState, b: PlanState) => JSON.stringify(a) === JSON.stringify(b);

function deadlineFrom(value: string, now: number): string | null {
  if (value === "none") return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw new InputError("INVALID_ARGUMENT", "Give a real date as YYYY-MM-DD, or none.");
  if (date.getTime() + 86400000 <= now) throw new InputError("INVALID_ARGUMENT", "That deadline has already passed. Ask for a later one.");
  return date.toISOString();
}

/** Works out the change and shows it. Nothing is saved until the learner approves. */
export function proposeChange(db: Database.Database, profile: string, goalId: string, change: Change, now = Date.now()) {
  const before = stateOf(db, goalId);
  const links = getGoalObjectives(db, goalId, { includeInactive: true });
  const owner = topicsByPart(db, goalId);
  const shownTopics = (ids: readonly string[]) => gather(names(db, ids), owner);
  const find = (wanted: readonly string[], active: boolean) => wanted.flatMap(name => {
    const pool = links.filter(link => !!link.is_active === active).map(link => link.objective_id);
    // Naming a topic means all its parts.
    const parts = partsNamed(owner, name);
    const found = pool.filter(id => compareTopic(topicOf(db, id), name) === "same" || parts.includes(topicOf(db, id)));
    if (found.length) return found;
    throw new InputError("TOPIC_NOT_IN_PLAN", active ? "No topic in this plan has that name." : "No removed topic has that name. Use addToGoal for a new topic.", false,
      { asked: name, topics: shownTopics(pool) });
  });
  if (change.noFixedTime && (change.minutesPerDay || change.daysPerWeek)) throw new InputError("INVALID_ARGUMENT", "Choose a time or noFixedTime, not both.");
  if (change.daysPerWeek && !change.minutesPerDay && before.minutesPerDay === null) throw new InputError("INVALID_ARGUMENT", "daysPerWeek needs minutesPerDay, because this plan has no fixed time.");
  const off = find(change.remove ?? [], true);
  const on = find(change.putBack ?? [], false);
  const after: PlanState = {
    minutesPerDay: change.noFixedTime ? null : change.minutesPerDay ?? before.minutesPerDay,
    daysPerWeek: change.noFixedTime ? null : change.daysPerWeek ?? before.daysPerWeek ?? (change.minutesPerDay ? 5 : null),
    deadline: change.deadline === undefined ? before.deadline : deadlineFrom(change.deadline, now),
    removed: [...new Set([...before.removed.filter(id => !on.includes(id)), ...off])].sort(),
  };
  const kept = links.filter(link => !after.removed.includes(link.objective_id)).map(link => link.objective_id);
  if (!kept.length) throw new InputError("EMPTY_PLAN", "A plan needs at least one topic. Add the new topics first, or make a new plan. An unused plan can simply be left.");
  if (same(before, after)) return { unchanged: true as const, topics: shownTopics(kept) };
  const shown = ({ minutesPerDay, daysPerWeek, deadline }: PlanState) => ({ minutesPerDay: minutesPerDay ?? "none", daysPerWeek: daysPerWeek ?? "none", deadline: deadline?.slice(0, 10) ?? "none" });
  const [was, will] = [shown(before), shown(after)];
  return {
    draft: { profile, goalId, before, after } satisfies PlanChange,
    preview: {
      goal: getGoal(db, goalId)?.name, topics: shownTopics(kept),
      ...(off.length ? { removes: shownTopics(off), removesNote: "Past answers stay saved. An unanswered question on it is closed without a mark. putBack brings the topic back later." } : {}),
      ...(on.length ? { putsBack: shownTopics(on) } : {}),
      ...Object.fromEntries((["minutesPerDay", "daysPerWeek", "deadline"] as const).filter(field => was[field] !== will[field])
        .map(field => [field, { from: was[field], to: will[field] }])),
    },
  };
}

/** What has to be tidied through the study operations first, so a removed topic does not come back. */
export function loose(db: Database.Database, { goalId, before, after }: PlanChange) {
  const now = stateOf(db, goalId);
  if (same(now, after)) return { done: true, focus: false, attempts: [] };
  // An old approval must not undo a later change.
  if (!same(now, before)) throw new InputError("PLAN_CHANGED", "The plan changed since this draft. Call plan again and show the new draft.");
  const gone = new Set(after.removed.filter(id => !before.removed.includes(id)));
  return {
    done: false,
    focus: !!getActiveGoalStudyFocusEpisode(db, goalId)?.target_objective_ids.some(id => gone.has(id)),
    attempts: listResumableSessions(db, goalId).flatMap(({ activeAttemptState: open }) =>
      open?.attempt.submitted_at == null && open?.challenge.targets.some(target => gone.has(target.objectiveId)) ? [open.attempt.id] : []),
  };
}

export function applyChange(db: Database.Database, draft: PlanChange, validate: (db: Database.Database, draft: PlanChange) => void): void {
  const { goalId, before, after } = draft;
  const at = new Date().toISOString();
  db.transaction(() => {
    if (!same(stateOf(db, goalId), before)) throw new InputError("PLAN_CHANGED", "The plan changed since this draft. Call plan again and show the new draft.");
    validate(db, draft);
    for (const link of getGoalObjectives(db, goalId, { includeInactive: true })) {
      const isActive = !after.removed.includes(link.objective_id);
      if (isActive === !!link.is_active) continue;
      setGoalObjective(db, {
        goalId, objectiveId: link.objective_id, isActive, importance: link.importance, targetReadiness: link.target_readiness,
        requireTransfer: !!link.require_transfer, requireDurability: !!link.require_durability,
      });
    }
    if (before.minutesPerDay === after.minutesPerDay && before.daysPerWeek === after.daysPerWeek && before.deadline === after.deadline) return;
    const { purpose, target_role, target_outcome, minutes_per_week } = getGoalPreparation(db, goalId)!;
    setGoalPreparation(db, {
      goalId, purpose, targetRole: target_role, targetOutcome: target_outcome, deadline: after.deadline,
      minutesPerDay: after.minutesPerDay, daysPerWeek: after.daysPerWeek, confirmedAt: at,
      minutesPerWeek: after.minutesPerDay && after.daysPerWeek ? after.minutesPerDay * after.daysPerWeek : after.minutesPerDay === null && after.daysPerWeek === null && before.minutesPerDay !== null ? null : minutes_per_week,
    });
  }).immediate();
}
