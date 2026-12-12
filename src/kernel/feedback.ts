import type Database from "better-sqlite3";
import { ATTEMPT_CONFIDENCE_SQL, HAS_ATTEMPT_CONFIDENCE_SQL } from "../db/schema.js";
import { EvidenceEventSchema } from "../db/types.js";
import type { ChallengeCriterion, ChallengeSpec, EvidenceEvent } from "../db/types.js";
import { deriveConfidenceFeedbackDirective, type ConfidenceFeedbackDirective, type LearnerConfidence } from "../teacher-pedagogy.js";
import { getClaimObservationsForEvidence, getEffectiveEvidenceEventsByObjective } from "./evidence.js";
import type { EvidenceClaimObservationSummary } from "./evidence.js";
import { resumeSession } from "./foundation.js";

export interface FeedbackObjective {
  objectiveId: string;
  evidenceEventId: string;
  result: EvidenceEvent["result"];
  criteria: Array<ChallengeCriterion & { status: "met" | "unmet" | "unassessed" }>;
  rationale: string;
  claimObservations: EvidenceClaimObservationSummary[];
  observedErrors: string[];
  repeatedGap?: boolean;
  retrievalValid: boolean;
  hintLevel: number;
  novelty: EvidenceEvent["novelty"];
}

export interface SessionFeedback {
  attemptId: number | null;
  confidenceGuidance?: ConfidenceFeedbackDirective;
  nextAction: "none" | "collect_response" | "run_verification" | "assess_response"
    | "complete_feedback" | "review_gap" | "review_ungradable" | "reconstruct";
  reason: string;
  /** Private assessment context, present only after assessment; not a question payload. */
  objectives: FeedbackObjective[];
}

// Optional v24 teaching metadata. Only a fresh assessment with explicit confidence
// creates it, in the same writer transaction. Older stores remain readable as-is.
export function recordAttemptConfidence(db: Database.Database, attemptId: number, confidence: LearnerConfidence) {
  db.exec(ATTEMPT_CONFIDENCE_SQL);
  db.prepare("INSERT INTO attempt_confidence (attempt_id, confidence) VALUES (?, ?)").run(attemptId, confidence);
}

function readAttemptConfidence(db: Database.Database, attemptId: number): LearnerConfidence | undefined {
  if (!db.prepare(HAS_ATTEMPT_CONFIDENCE_SQL).get()) return undefined;
  return db.prepare("SELECT confidence FROM attempt_confidence WHERE attempt_id = ?")
    .pluck().get(attemptId) as LearnerConfidence | undefined;
}

/** Use the same effective, gradable history for planning and feedback, even after revisions. */
export function recentPerformance(db: Database.Database, objectiveId: string, throughEventId?: string) {
  const events = getEffectiveEvidenceEventsByObjective(db, objectiveId);
  let latestResult: EvidenceEvent["result"] | null = null;
  let consecutiveFailures = 0;
  let index = throughEventId ? events.findIndex(event => event.id === throughEventId) : events.length - 1;
  for (; index >= 0; index--) {
    const { result } = events[index]!;
    if (result === "ungradable") continue;
    latestResult ??= result;
    if (result === "correct") break;
    consecutiveFailures++;
  }
  return { latestResult, consecutiveFailures };
}

/** Derives the next feedback step from effective evidence; never grades text or changes state. */
export function getSessionFeedback(db: Database.Database, sessionId: number): SessionFeedback {
  const resumed = resumeSession(db, sessionId);
  const base = { attemptId: resumed.activeAttempt?.id ?? null, objectives: [] };
  switch (resumed.pendingAction) {
    case "none":
      return { ...base, nextAction: "none", reason: "No active answer needs feedback." };
    case "collect_response":
      return { ...base, nextAction: "collect_response", reason:
        "Await or interpret the saved answer. Clarify ambiguous wording before grading; ambiguity alone is not a failure." };
    case "run_verification":
      return { ...base, nextAction: "run_verification", reason: "Executable verification is required before assessment." };
    case "assess_response":
      // A correction can leave some targets assessed and others unresolved.
      // Keep the surviving effective results visible below.
      break;
  }

  const state = resumed.activeAttemptState;
  if (!state) throw new Error(`Session ${sessionId} feedback has no active attempt`);
  const getEvidence = db.prepare(`SELECT * FROM evidence_events WHERE id = ?`);
  const events = state.effectiveEvidenceIds.map((id) => EvidenceEventSchema.parse(getEvidence.get(id)));
  return describeAssessment(db, state.challenge, state.attempt.id, events, resumed.reconstructionRequired);
}

/** Rebuild the same private feedback for an idempotent retry after automatic closure. */
export function describeAssessment(
  db: Database.Database, challenge: ChallengeSpec, attemptId: number,
  events: EvidenceEvent[], reconstructionRequired = false,
): SessionFeedback {
  const objectives: FeedbackObjective[] = events.map((event) => {
    const claimObservations = getClaimObservationsForEvidence(db, event.id);
    return {
      objectiveId: event.objective_id,
      evidenceEventId: event.id,
      result: event.result,
      criteria: challenge.rubric.criteria
        .filter((criterion) => criterion.objectiveId === event.objective_id)
        .map((criterion) => ({
          ...criterion,
          status: event.criteria_json.met.includes(criterion.id) ? "met"
            : event.criteria_json.unmet.includes(criterion.id) ? "unmet" : "unassessed",
        })),
      rationale: event.rationale,
      ...(event.result === "incorrect" || event.result === "partially_correct"
        ? { repeatedGap: recentPerformance(db, event.objective_id, event.id).consecutiveFailures >= 2 }
        : {}),
      claimObservations,
      observedErrors: claimObservations
        .filter((obs) => obs.disposition === "observed")
        .map((obs) => obs.claimId),
      retrievalValid: event.retrieval_valid,
      hintLevel: event.hint_level,
      novelty: event.novelty,
    };
  });
  const confidence = readAttemptConfidence(db, attemptId);
  const primary = events.find(event => event.objective_id === challenge.targets[0]?.objectiveId);
  const assessed = {
    attemptId, objectives,
    ...(confidence ? { confidenceGuidance: deriveConfidenceFeedbackDirective(confidence, primary?.result) } : {}),
  };
  if (reconstructionRequired) {
    return { ...assessed, nextAction: "reconstruct", reason:
      "Use the saved question, which should ask for the specific relation that was repaired rather than a general paraphrase. This is practice, not a new test." };
  }
  if (objectives.length !== challenge.targets.length) {
    return { ...assessed, nextAction: "assess_response", reason:
      "Effective assessment is incomplete. Preserve surviving results; inspect evidence receipts and use the correction lifecycle for targets with assessment history rather than resubmitting the attempt's assessment." };
  }
  if (objectives.some((objective) => objective.result === "ungradable")) {
    return { ...assessed, nextAction: "review_ungradable", reason:
      "Some work could not be assessed. Explain the assessment limitation; do not infer a misconception from it." };
  }
  if (objectives.every((objective) => objective.result === "correct")) {
    return { ...assessed, nextAction: "complete_feedback", reason:
      "The frozen targets are satisfied. State what this answer demonstrated and close this feedback step without another question." };
  }
  return { ...assessed, nextAction: "review_gap", reason:
    "Address the assessed gap. Correct a slip briefly; a demonstrated causal misconception needs recorded teaching and focused reconstruction." };
}
