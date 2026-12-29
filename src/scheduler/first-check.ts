/**
 * First unaided check for topics that were only practised with help.
 *
 * FSRS schedules a review after an unaided answer. A lesson that teaches first
 * ends with an assisted answer, so without this rule the topic would never come
 * back. The check is derived from evidence: it writes nothing and gives no credit.
 */
import type Database from "better-sqlite3";
import { EFFECTIVE_EVIDENCE_PREDICATE } from "../kernel/evidence.js";

/** Long enough to need real recall, short enough for tomorrow's session to qualify. */
const FIRST_CHECK_DELAY_MS = 20 * 60 * 60 * 1000;

export interface FirstCheck {
  taughtAt: string;
  checkAt: string;
  /** The learner's latest assisted answer was correct. */
  succeeded: boolean;
}

/** Null once an FSRS card owns the objective, or before any assessed work. */
export function getFirstCheck(db: Database.Database, objectiveId: string): FirstCheck | null {
  const row = db.prepare(
    `SELECT evidence.performed_at AS taught_at, evidence.result
     FROM evidence_events evidence
     WHERE evidence.objective_id = ?
       AND evidence.result <> 'ungradable'
       AND ${EFFECTIVE_EVIDENCE_PREDICATE}
       AND NOT EXISTS (SELECT 1 FROM review_cards card WHERE card.objective_id = evidence.objective_id)
     ORDER BY evidence.performed_at DESC, evidence.seq DESC
     LIMIT 1`,
  ).get(objectiveId) as { taught_at: string; result: string } | undefined;
  if (!row) return null;
  return {
    taughtAt: row.taught_at,
    checkAt: new Date(Date.parse(row.taught_at) + FIRST_CHECK_DELAY_MS).toISOString(),
    succeeded: row.result === "correct",
  };
}

export interface DueFirstCheck extends FirstCheck {
  objectiveId: string;
  conceptTitle: string;
}

export function getDueFirstChecks(db: Database.Database, asOf: string): DueFirstCheck[] {
  const rows = db.prepare(
    `SELECT DISTINCT objective.id AS objective_id, concept.title AS concept_title
     FROM learning_objectives objective
     JOIN concepts concept ON concept.id = objective.concept_id
     JOIN evidence_events evidence ON evidence.objective_id = objective.id
     WHERE NOT EXISTS (SELECT 1 FROM review_cards card WHERE card.objective_id = objective.id)
     ORDER BY objective.id`,
  ).all() as Array<{ objective_id: string; concept_title: string }>;
  return rows.flatMap((row) => {
    const check = getFirstCheck(db, row.objective_id);
    return check && check.checkAt <= asOf
      ? [{ ...check, objectiveId: row.objective_id, conceptTitle: row.concept_title }]
      : [];
  });
}
