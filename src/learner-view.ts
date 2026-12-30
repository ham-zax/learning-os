/**
 * Plain-language view of where the learner is and what comes next.
 *
 * One owner for the sentences that lessons, status and ad-hoc teaching share, so
 * every part of Learning OS gives the same answer. Read-only: it grades nothing,
 * schedules nothing and never exposes private criteria.
 */
import type Database from "better-sqlite3";
import { getConcept, getGoalObjectives, listGoals } from "./db/database.js";
import { getLearningObjective, listResumableSessions } from "./kernel/foundation.js";
import { getEffectiveEvidenceEventsByObjective } from "./kernel/evidence.js";
import { getAttemptSubquestions } from "./kernel/questions.js";
import { findConceptSummaryById, type CurriculumExcerpt } from "./knowledge/curriculum-retrieval.js";
import { getFirstCheck } from "./scheduler/first-check.js";
import { getObjectiveReviewCard } from "./scheduler/index.js";
import type { ChallengeIntent } from "./selection/types.js";
import type { StudyContinuation } from "./study/continuation.js";

const DAY_MS = 86_400_000;

function daysAgo(then: string, now: string): string {
  const days = Math.round((Date.parse(now) - Date.parse(then)) / DAY_MS);
  if (days <= 0) return "earlier today";
  return days === 1 ? "yesterday" : `${days} days ago`;
}

/** A date plus words a teacher can say. Twenty hours from an evening lesson is tomorrow, not later today. */
export function returnsInWords(at: string | null, now: string): { thisTopicReturns: string | null; thisTopicReturnsWhen?: string } {
  if (at === null) return { thisTopicReturns: null };
  const hours = (Date.parse(at) - Date.parse(now)) / 3_600_000;
  const days = Math.max(1, Math.round(hours / 24));
  return { thisTopicReturns: at, thisTopicReturnsWhen: hours <= 0 ? "now" : hours < 12 ? "later today" : days === 1 ? "tomorrow" : `in ${days} days` };
}

function list(names: readonly string[]): string {
  return names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

export function objectiveOfAttempt(db: Database.Database, attemptId: number | null): string | null {
  if (attemptId === null) return null;
  const row = db.prepare(`SELECT target.objective_id FROM attempts attempt
    JOIN challenge_targets target ON target.challenge_id = attempt.challenge_id AND target.version = attempt.challenge_version
    WHERE attempt.id = ? ORDER BY target.position LIMIT 1`).get(attemptId) as { objective_id: string } | undefined;
  return row?.objective_id ?? null;
}

export function topicOf(db: Database.Database, objectiveId: string): string {
  const objective = getLearningObjective(db, objectiveId);
  return (objective && getConcept(db, objective.concept_id)?.title) ?? "this topic";
}

/** Goal topics that name this concept as a prerequisite. */
function topicsBuildingOn(db: Database.Database, goalId: string, conceptId: string): string[] {
  const titles = getGoalObjectives(db, goalId).flatMap((link) => {
    const objective = getLearningObjective(db, link.objective_id);
    const concept = objective && getConcept(db, objective.concept_id);
    return concept?.prerequisites.includes(conceptId) ? [concept.title] : [];
  });
  return [...new Set(titles)];
}

/** The last answer was right and a later check is already set, so work before then is extra. */
function isOptionalPractice(db: Database.Database, intent: ChallengeIntent, now: string): boolean {
  if (intent.weakness || (intent.reasonKind !== "weak_capability" && intent.reasonKind !== "reinforcement")) return false;
  const returnsAt = topicReturnsAt(db, intent.objectiveId);
  return returnsAt !== null && returnsAt > now &&
    getEffectiveEvidenceEventsByObjective(db, intent.objectiveId).at(-1)?.result === "correct";
}

/** Why this task, why now, in words a teacher can say to the learner. */
export function explainWhyNow(db: Database.Database, intent: ChallengeIntent, now: string): string {
  const topic = topicOf(db, intent.objectiveId);
  const last = getEffectiveEvidenceEventsByObjective(db, intent.objectiveId).at(-1);
  const when = last ? daysAgo(last.performed_at, now) : null;
  if (intent.deliveryContext === "interview" || intent.deliveryContext === "mock") {
    return last ? `This is ${intent.deliveryContext === "mock" ? "mock" : "interview"} practice on ${topic}, which you last worked on ${when}. Feedback comes at the end.`
      : `You have not studied ${topic} yet. This tests it without a lesson first, so a normal lesson may help more.`;
  }
  switch (intent.reasonKind) {
    case "due_retrieval":
      return getFirstCheck(db, intent.objectiveId)
        ? `You learned ${topic} with help ${when}. This short check, without hints, shows what stuck.`
        : `You last practised ${topic} ${when}. Recalling it now helps you keep it.`;
    case "recurring_weakness":
      return `The same gap in ${topic} has come up more than once, so we work on it before anything new.`;
    case "resolved_weakness_retest":
      return `You fixed a mistake in ${topic} earlier. This checks that the fix held.`;
    case "transfer_needed":
      return `You can handle ${topic} in a familiar case. This tries it in a new situation.`;
    case "reinforcement":
      return `You know ${topic}. This keeps it fresh.`;
    case "weak_capability":
      if (intent.weakness) return `Your last answer on ${topic} left a gap, so we close it now.`;
      if (getFirstCheck(db, intent.objectiveId)) {
        return `You practised ${topic} with help ${when}. It comes back by itself for a check without help, so more practice now is optional.`;
      }
      if (isOptionalPractice(db, intent, now)) {
        return `You answered ${topic} without help ${when}. It comes back by itself later, so more practice now is optional.`;
      }
      return last ? `You have started ${topic} but have not yet done it without help.` : `${topic} is next in your plan.`;
    default: {
      // One topic can hold several skills. A new skill on a studied topic is not a new topic.
      const studied = getGoalObjectives(db, intent.goalId).some(({ objective_id: id }) => id !== intent.objectiveId &&
        getLearningObjective(db, id)?.concept_id === intent.conceptId && getEffectiveEvidenceEventsByObjective(db, id).length > 0);
      if (studied) return `You have already worked on ${topic}. This practises another skill in it: ${intent.capabilityId.replace(/[-_]/gu, " ")}.`;
      const next = topicsBuildingOn(db, intent.goalId, intent.conceptId);
      return next.length
        ? `${topic} comes first because ${list(next)} ${next.length === 1 ? "builds" : "build"} on it.`
        : `${topic} is the next new topic in your plan.`;
    }
  }
}

/**
 * Teachers ask whether a new topic is familiar. Someone who keeps answering without help has
 * already shown the answer, so say so instead of asking on every topic.
 */
export function levelHint(db: Database.Database, goalId: string, objectiveId: string | null = null): string | null {
  const { doneWithoutHelp, practisedWithHelp, triedWithoutHelp } = describeGoal(db, goalId, new Date().toISOString());
  if (doneWithoutHelp.length < 2 || practisedWithHelp.length > 0 || triedWithoutHelp) return statedLevelHint(db, goalId, objectiveId);
  return `This learner answered ${list(doneWithoutHelp)} without help and has needed no teaching so far. Do not ask whether the topic is new or rusty. Give the question at once, at a demanding level, and teach only the gaps the answer shows.`;
}

const statedBasicsRef = (goalId: string, objectiveId: string) => `stated-basics:${goalId}:${objectiveId}`;

/** Remembers that the learner asked for the basics when the plan was made. It is never evidence of skill. */
export function saveStatedBasics(db: Database.Database, goalId: string, objectiveIds: readonly string[], at: string): void {
  const insert = db.prepare("INSERT OR IGNORE INTO teaching_artifacts (id, content, content_format, created_at) VALUES (?, 'basics', 'text', ?)");
  for (const id of objectiveIds) insert.run(statedBasicsRef(goalId, id), at);
}

/** What the learner said about their level when the plan was made, so no lesson asks again. */
export function statedLevelHint(db: Database.Database, goalId: string, objectiveId: string | null): string | null {
  if (objectiveId === null) return null;
  const saved = db.prepare("SELECT 1 FROM teaching_artifacts WHERE id = ?");
  const basics = getGoalObjectives(db, goalId).map((link) => link.objective_id).filter((id) => saved.get(statedBasicsRef(goalId, id)));
  if (basics.length === 0) return null;
  const topic = topicOf(db, objectiveId);
  return basics.includes(objectiveId)
    ? `The learner already said ${topic} is new or rusty and wants the basics. Do not ask again. Teach it before the task.`
    : `The learner asked for the basics on ${list([...new Set(basics.map((id) => topicOf(db, id)))])} when the plan was made. Treat ${topic} the same way. Do not ask. Teach it before the task, and mention once that they can skip the lesson if they know it.`;
}

export interface LastLesson {
  when: string;
  question: string;
  taught: string | null;
  answer: string | null;
  result: string;
}

const MAX_LESSON_TEXT = 1500;
const clip = (text: string | null) => text && (text.length > MAX_LESSON_TEXT ? `${text.slice(0, MAX_LESSON_TEXT)}…` : text);

/** What the learner last met on this topic, so a later task tests only what was covered. */
export function lastLessonOn(db: Database.Database, objectiveId: string, now: string): LastLesson | null {
  const last = getEffectiveEvidenceEventsByObjective(db, objectiveId).filter((event) => event.attempt_id !== null).at(-1);
  if (!last) return null;
  const attempt = db.prepare(`SELECT attempt.response_text, challenge.public_prompt
    FROM attempts attempt
    JOIN challenge_versions challenge ON challenge.challenge_id = attempt.challenge_id AND challenge.version = attempt.challenge_version
    WHERE attempt.id = ?`).get(last.attempt_id) as { response_text: string | null; public_prompt: string } | undefined;
  if (!attempt) return null;
  const taught = db.prepare(`SELECT artifact.content
    FROM exposure_events exposure
    JOIN teaching_artifacts artifact ON artifact.id = exposure.teaching_artifact_id
    WHERE exposure.objective_id = ?
    ORDER BY exposure.seq DESC LIMIT 1`).get(objectiveId) as { content: string } | undefined;
  return {
    when: daysAgo(last.performed_at, now), question: clip(attempt.public_prompt)!,
    taught: clip(taught?.content ?? null), answer: clip(attempt.response_text), result: last.result,
  };
}

/** The newest answer in a goal, so a new chat can say what the learner last wrote. */
export function lastAnswerIn(db: Database.Database, goalId: string): { topic: string; question: string; answer: string; result: string } | null {
  const row = db.prepare(`SELECT attempt.id, attempt.response_text AS answer, challenge.public_prompt AS question, target.objective_id AS objectiveId
    FROM attempts attempt
    JOIN sessions session ON session.id = attempt.session_id
    JOIN challenge_versions challenge ON challenge.challenge_id = attempt.challenge_id AND challenge.version = attempt.challenge_version
    JOIN challenge_targets target ON target.challenge_id = attempt.challenge_id AND target.version = attempt.challenge_version
    WHERE session.goal_id = ? AND attempt.response_text IS NOT NULL
    ORDER BY attempt.id DESC, target.position LIMIT 1`).get(goalId) as { id: number; answer: string; question: string; objectiveId: string } | undefined;
  if (!row) return null;
  const graded = getEffectiveEvidenceEventsByObjective(db, row.objectiveId).filter((event) => event.attempt_id === row.id).at(-1);
  return { topic: topicOf(db, row.objectiveId), question: clip(row.question)!, answer: clip(row.answer)!, result: graded?.result ?? "not checked yet" };
}

export interface NextStep {
  /** done_for_now: everything new is covered, and more practice today is optional. */
  kind: "resume" | "recommend" | "done_for_now" | "no_action";
  topic: string | null;
  why: string;
  suggestedNextOperation?: { tool: "study_resume"; args: Record<string, unknown> };
}

export function describeNextStep(
  db: Database.Database,
  continuation: StudyContinuation,
  target: { profile: string; goalId: string; now: string },
): NextStep {
  const suggestedNextOperation = {
    tool: "study_resume" as const,
    args: { profile: target.profile, goalId: target.goalId, oneEpisode: true },
  };
  if (continuation.kind === "resume") {
    const attempt = listResumableSessions(db, target.goalId)
      .find((entry) => entry.session.id === continuation.commitment.sessionId)?.activeAttemptState;
    const objectiveId = attempt?.challenge.targets[0]?.objectiveId;
    const topic = objectiveId ? topicOf(db, objectiveId) : null;
    const started = attempt?.attempt.submitted_at != null || attempt?.exposureEvents.length || attempt?.hintObservations.length ||
      (attempt && getAttemptSubquestions(db, attempt.attempt.id).some((step) => step.response_text !== null));
    if (topic && !started) {
      return { kind: "resume", topic, suggestedNextOperation, why: `${topic} is open and waiting for your first answer.` };
    }
    return { kind: "resume", topic, suggestedNextOperation,
      why: `You have an unfinished exercise${topic ? ` on ${topic}` : ""}. It is saved where you left it.` };
  }
  if (continuation.kind === "recommend") {
    const { intent } = continuation.item;
    if (isOptionalPractice(db, intent, target.now)) {
      return { kind: "done_for_now", topic: topicOf(db, intent.objectiveId), suggestedNextOperation,
        why: "You have covered everything new for now. This is a good place to stop. These topics come back by themselves for a check without help, and more practice today is optional." };
    }
    return { kind: "recommend", topic: topicOf(db, intent.objectiveId), suggestedNextOperation,
      why: explainWhyNow(db, intent, target.now) };
  }
  const upcoming = getGoalObjectives(db, target.goalId)
    .flatMap(({ objective_id: id }) => {
      const at = topicReturnsAt(db, id);
      return at && at > target.now ? [{ topic: topicOf(db, id), at }] : [];
    })
    .sort((left, right) => left.at.localeCompare(right.at))[0];
  return { kind: "no_action", topic: upcoming?.topic ?? null,
    why: upcoming ? `Nothing needs work now. ${upcoming.topic} comes back on ${upcoming.at.slice(0, 10)}.`
      : "Nothing needs work now. You can add another topic or stop here." };
}

/** When this objective next comes back for an unaided check, or null if never assessed. */
export function topicReturnsAt(db: Database.Database, objectiveId: string): string | null {
  return getObjectiveReviewCard(db, objectiveId)?.due_at ?? getFirstCheck(db, objectiveId)?.checkAt ?? null;
}

export interface LearnerOverview {
  lastStudied: string | null;
  topicsInPlan: string[];
  doneWithoutHelp: string[];
  practisedWithHelp: string[];
  /** The latest answer had no help and was not fully right. Left out when empty, so nobody reads out an empty heading. */
  triedWithoutHelp?: string[];
  /** An exercise is open, or only part of the topic is done. */
  inProgress: string[];
  notStarted: string[];
  readyToCheck: string[];
}

export function describeGoal(db: Database.Database, goalId: string, now: string): LearnerOverview {
  const overview: LearnerOverview = {
    lastStudied: null, topicsInPlan: [], doneWithoutHelp: [], practisedWithHelp: [], inProgress: [], notStarted: [], readyToCheck: [],
  };
  let last: string | null = null;
  const add = (names: string[], name: string) => { if (!names.includes(name)) names.push(name); };
  const open = new Set(listResumableSessions(db, goalId)
    .flatMap((entry) => entry.activeAttemptState?.challenge.targets.map((target) => target.objectiveId) ?? []));
  // A topic can have several objectives. It still belongs under exactly one heading.
  const standings = new Map<string, Set<"doneWithoutHelp" | "practisedWithHelp" | "triedWithoutHelp" | "inProgress" | "notStarted">>();
  for (const { objective_id: id } of getGoalObjectives(db, goalId)) {
    const topic = topicOf(db, id);
    const events = getEffectiveEvidenceEventsByObjective(db, id).filter((event) => event.result !== "ungradable");
    add(overview.topicsInPlan, topic);
    const latest = events.at(-1)?.performed_at;
    if (latest && (last === null || latest > last)) last = latest;
    const returnsAt = topicReturnsAt(db, id);
    if (returnsAt && returnsAt <= now) add(overview.readyToCheck, topic);
    const unaided = (event: (typeof events)[number]) => Boolean(event.retrieval_valid) && event.hint_level === 0;
    const standing = events.some((event) => event.result === "correct" && unaided(event)) ? "doneWithoutHelp"
      : events.length ? (unaided(events.at(-1)!) ? "triedWithoutHelp" : "practisedWithHelp") : open.has(id) ? "inProgress" : "notStarted";
    standings.set(topic, (standings.get(topic) ?? new Set()).add(standing));
  }
  for (const [topic, found] of standings) {
    (overview[found.size === 1 ? [...found][0]! : "inProgress"] ??= []).push(topic);
  }
  overview.lastStudied = last && daysAgo(last, now);
  return overview;
}

/** Topics with an exercise the learner has not finished, so notes and recaps can keep its answer back. */
export function openExerciseTopics(db: Database.Database): string[] {
  return [...new Set(listGoals(db).flatMap((goal) => listResumableSessions(db, goal.id))
    .flatMap((entry) => entry.activeAttemptState?.challenge.targets.map((target) => topicOf(db, target.objectiveId)) ?? []))];
}

/** Authored notes for a tracked concept. Custom concepts and mismatched subjects return null. */
export function topicNotesFor(
  db: Database.Database,
  knowledgeRoot: string,
  conceptId: string,
): Pick<CurriculumExcerpt, "sourceRef" | "excerpt" | "keyPoints" | "pitfalls"> | null {
  const match = findConceptSummaryById(knowledgeRoot, conceptId);
  if (!match || getConcept(db, conceptId)?.topic_id !== match.topicId) return null;
  const { sourceRef, excerpt, keyPoints, pitfalls } = match;
  return { sourceRef, excerpt, keyPoints, pitfalls };
}

export interface LearningGoalLink {
  profile: string;
  goalId: string;
  goalName: string;
  topic: string;
  standing: string;
  /** An unfinished exercise on this topic. Help with it must be recorded first. */
  openAttemptId?: number;
}

/** Connects an ad-hoc question to a goal that already contains the topic. */
export function findLearningGoal(
  db: Database.Database,
  profile: string,
  match: { topicId: string; conceptId: string },
  now: string,
): LearningGoalLink | null {
  for (const goal of listGoals(db)) {
    const ids = getGoalObjectives(db, goal.id).map((link) => link.objective_id)
      .filter((id) => getLearningObjective(db, id)?.concept_id === match.conceptId);
    const concept = ids.length ? getConcept(db, match.conceptId) : undefined;
    if (!concept || concept.topic_id !== match.topicId) continue;
    const { doneWithoutHelp, practisedWithHelp, triedWithoutHelp, inProgress, readyToCheck } = describeGoal(db, goal.id, now);
    const standing = readyToCheck.includes(concept.title) ? "ready for a check without help"
      : doneWithoutHelp.includes(concept.title) ? "answered without help before"
      : practisedWithHelp.includes(concept.title) ? "practised with help so far"
      : triedWithoutHelp?.includes(concept.title) ? "tried without help, not fully right yet"
      : inProgress.includes(concept.title) ? "in progress"
      : "in the plan, not started";
    const open = listResumableSessions(db, goal.id).find((entry) =>
      entry.activeAttemptState?.challenge.targets.some((target) => ids.includes(target.objectiveId)));
    return {
      profile, goalId: goal.id, goalName: goal.name, topic: concept.title, standing,
      ...(open?.activeAttempt ? { openAttemptId: open.activeAttempt.id } : {}),
    };
  }
  return null;
}
