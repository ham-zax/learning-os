import type Database from "better-sqlite3";
import { getGoalObjectives } from "../db/database.js";
import { EFFECTIVE_EVIDENCE_PREDICATE, getEffectiveEvidenceEventsByObjective } from "../kernel/evidence.js";
import { getAttempt, openGapId } from "../kernel/foundation.js";
import { objectiveOfAttempt, statedLevelHint, topicOf } from "../learner-view.js";
import { getTeachingContractSlice } from "../teacher-guidance.js";
import type { TeachingDecision } from "../teacher-decision.js";
import type { TrackedSessionState } from "../operations/tracked-projection.js";

export const explain = "Prefer changing one input in the current example. Trace changes over time. Contrast confused ideas side by side. Work through procedures or code. For an unfamiliar abstract mechanism, or when plain explanation fails, use an analogy the learner knows and say where it breaks. Use metaphor only as a memory hook. Explain the missing link and stop when it is clear.";

export function hasGap(db: Database.Database, attemptId: number): boolean {
  return !!db.prepare("SELECT 1 FROM teaching_artifacts WHERE id = ?").get(openGapId(attemptId));
}

function latestGap(db: Database.Database, objectiveId: string) {
  const last = getEffectiveEvidenceEventsByObjective(db, objectiveId).findLast(event => event.attempt_id !== null);
  if (!last?.attempt_id || !["incorrect", "partially_correct"].includes(last.result) || !hasGap(db, last.attempt_id)) return;
  return { topic: topicOf(db, objectiveId), answer: getAttempt(db, last.attempt_id)?.reconstruction_response_text };
}

/** Questions they already answered on a skill, so the next one can test another side of it. */
export function questionsOn(db: Database.Database, objectiveId: string): string[] {
  return db.prepare(`SELECT challenge.public_prompt FROM attempts attempt
    JOIN challenge_versions challenge ON challenge.challenge_id = attempt.challenge_id AND challenge.version = attempt.challenge_version
    WHERE attempt.id IN (SELECT attempt_id FROM evidence_events WHERE objective_id = ? AND attempt_id IS NOT NULL)
    ORDER BY attempt.id DESC LIMIT 5`).pluck().all(objectiveId).map(text => String(text).slice(0, 300));
}

// describeGoal retains historical independent successes. On the learner surface
// a later unresolved check takes precedence until the next effective attempt.
export function withOpenGaps(db: Database.Database, goalId: string, summary: Record<string, unknown>) {
  const topics = new Set(getGoalObjectives(db, goalId).flatMap(({ objective_id }) => {
    const gap = latestGap(db, objective_id);
    return gap ? [gap.topic] : [];
  }));
  if (!topics.size) return summary;
  const result: Record<string, unknown> = { ...summary, stillUnclear: [...topics] };
  for (const key of ["doneWithoutHelp", "practisedWithHelp", "triedWithoutHelp", "inProgress"]) {
    if (Array.isArray(summary[key])) result[key] = summary[key].filter(topic => !topics.has(topic));
  }
  return result;
}

// Count each attempt once, including misses and assisted work in the window.
// A multi-target attempt needs every graded target correct and unaided.
function askFirst(db: Database.Database, goalId: string, now: number) {
  const recent = db.prepare(`
    SELECT MIN(objective.concept_id) AS topic,
           MIN(evidence.result = 'correct' AND evidence.retrieval_valid AND evidence.hint_level = 0) AS independent
    FROM evidence_events evidence
    JOIN sessions session ON session.id = evidence.session_id
    JOIN learning_objectives objective ON objective.id = evidence.objective_id
    WHERE session.goal_id = ? AND evidence.attempt_id IS NOT NULL AND evidence.result != 'ungradable'
      AND evidence.performed_at BETWEEN ? AND ? AND ${EFFECTIVE_EVIDENCE_PREDICATE}
    GROUP BY evidence.attempt_id
    ORDER BY MAX(evidence.performed_at) DESC, MAX(evidence.seq) DESC LIMIT 3
  `).all(goalId, new Date(now - 14 * 86400000).toISOString(), new Date(now).toISOString()) as { topic: string; independent: number }[];
  return new Set(recent.filter(row => row.independent).map(row => row.topic)).size >= 2;
}

const styles = [
  "Have them use it: a small real task, a real event, or something they write or say themselves.",
  "Show something with a mistake or a weak claim in it, and ask what is wrong and why. Do not say that this is the mistake you mean.",
  "Compare two choices, causes or points of view, and ask which is stronger here and what speaks against it.",
  "Change one condition and ask what follows, or ask how we know this is true.",
];
// "Explain" is the only skill recorded for a topic outside the library. Without
// this, the learner is asked to explain the same idea at every return.
function nextStyle(db: Database.Database, intent: { objectiveId: string; capabilityId: string }) {
  if (intent.capabilityId !== "explain") return;
  const graded = getEffectiveEvidenceEventsByObjective(db, intent.objectiveId).filter(event => event.attempt_id !== null && event.result !== "ungradable");
  if (graded.at(-1)?.result !== "correct") return;
  const right = graded.filter(event => event.result === "correct").length;
  return `They got this right before, so ask a different kind of question about the same subject matter. ${styles[(right - 1) % styles.length]} If that does not fit the subject, choose another kind.`;
}

export function opening(db: Database.Database, state: TrackedSessionState, now = Date.now()) {
  if (state.phase !== "recommendation" && state.phase !== "awaiting_response") return {};
  // The shared reason would say they learned it. The answer itself stays out of an unaided check.
  const open = state.phase === "recommendation" ? latestGap(db, state.intent.objectiveId) : undefined;
  const whyNow = open && `${open.topic} was still unclear last time. A new question shows whether it makes sense now.`;
  const context = state.phase === "recommendation" ? state.intent.deliveryContext : state.deliveryContext;
  const questionStyle = state.phase === "recommendation" && context !== "interview" && context !== "mock" ? nextStyle(db, state.intent) : undefined;
  if (context === "interview" || context === "mock" || context === "review" ||
      state.pedagogy?.stage === "transfer" || (state.phase === "recommendation" && state.intent.reasonKind === "due_retrieval")) {
    return { protectedTask: true, whyNow, questionStyle };
  }
  if (state.phase === "awaiting_response" && (state.hasAssistance || state.answeredSubquestions.length || state.currentQuestion?.chunking === "atomic")) return {};
  const id = state.phase === "recommendation" ? state.intent.objectiveId : objectiveOfAttempt(db, state.attemptId);
  if (!id) return {};
  const stillUnclear = latestGap(db, id);
  if (state.pedagogy?.stage !== "worked_example") return { stillUnclear, whyNow, questionStyle };
  const basics = statedLevelHint(db, state.goalId, id);
  const strong = !basics && context === "practice" && !getEffectiveEvidenceEventsByObjective(db, id).length &&
    askFirst(db, state.goalId, now);
  return { stillUnclear, whyNow, strong, basics, questionStyle };
}

export const checkGuidance = "Show the correction and ask the saved question verbatim. If unclear, clarify once in chat first. Submit their exact words (both messages if relevant) with linkDemonstrated true only if they explained the missing link, false for a miss, 'ok', 'no idea' or 'just tell me'. If they are confused or want a hint, save_help kind=explanation or hint, then wait. No new mark. Use declined only for refusal. On pause, stop.";

export function lessonGuidance(
  state: TrackedSessionState, info: ReturnType<typeof opening>, decision: TeachingDecision | undefined,
  situations: string[], pendingVerdict: boolean,
) {
  let how: string | undefined;
  let move = decision;
  let level = info.basics;
  const rules = situations.flatMap(situation => {
    switch (situation) {
      case "challenge_authoring":
        return ["Match criteria to the visible task. Keep criteria private. Reuse taskFamily for rewordings. For transfer, describe changed conditions in whatChanged."];
      case "design_interview":
        return ["Ask one neutral probe at a time using followUp with why=interview_probe. Do not steer or coach. Assess the entire transcript at the end."];
      case "learner_signals":
        return info.strong ? ["Honor explicit requests. Skip familiar basics."] : getTeachingContractSlice(situation);
      case "worked_example":
      case "reconstruction_guidance":
        return [];
      default:
        return getTeachingContractSlice(situation);
    }
  });

  if (state.phase === "reconstruction") {
    if (pendingVerdict) how = verdictOnly;
    if (move) move = { ...move, stopWhen: pendingVerdict ? "Do not ask again." : "Wait for their words or an explicit refusal." };
  } else if (state.phase === "feedback_repair") {
    if (move) move = { ...move, stopWhen: "Check feedbackSaved before display. Use the returned question verbatim." };
    rules.push(explain);
  } else if (info.strong) {
    level = "Recent unaided successes. Ask a demanding question first unless they request help.";
    how = state.phase === "recommendation" ? "Call start_lesson without lesson. Skip the level question." : "Ask the saved question without hints and wait.";
    if (move) move = { ...move, recommendedMove: "ask_independently", assistanceLevel: "none", stopWhen: "Wait for their own attempt." };
  } else if (state.phase === "recommendation" || state.phase === "awaiting_response") {
    if (move?.recommendedMove === "explain_directly") {
      how = "Give the requested explanation once. Stop without a quiz. Leave the task open.";
      rules.length = 0;
    } else if (move?.recommendedMove === "change_representation") {
      how = "Show the saved hint once. If still stuck, use save_help kind=explanation for the blocked step, then stop. No third hint.";
      move = { ...move, stopWhen: "Wait. Explain only if asked again." };
    } else if (state.pedagogy?.stage === "worked_example" && !info.protectedTask &&
               (state.phase === "recommendation" || move?.recommendedMove === "offer_worked_example")) {
      const starting = state.phase === "recommendation";
      const save = starting ? "start_lesson with lesson and learnerWorksOut" : "save_help with kind=worked_example";
      const familiar = starting ? "call start_lesson without lesson" : "ask the saved question";
      const start = info.basics ? "Teach" : `If familiarity is unknown, ask once and wait. If familiar, ${familiar}. If new or rusty, teach`;
      how = `${start} what the question needs before the task, at their level, with one simpler example. Explain each new term when it first appears. Before calling, cut every term the question can be answered without, even if topicNotes lists it. If they want more, go as deep as they ask. Call ${save} before teaching. Leave the decisive step open.`;
      if (info.basics) rules.push(explain);
    }
  }
  return { how, rules, move, level };
}

export const verdictOnly = "The check answer is saved. Call submit_answer with lessonToken and linkDemonstrated only. True if their words explained the missing link, otherwise false. Do not ask again.";

const auto = getTeachingContractSlice("questioning_auto");
export function oneOffRule(rule: string): string {
  return auto.includes(rule)
    ? "Give a complete answer first. Ask only for requested practice or one unresolved distinction. Stop if a question was ignored."
    : rule;
}
