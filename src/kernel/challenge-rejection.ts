import type Database from "better-sqlite3";
import { OperationError } from "../errors.js";
import { getSessionQuestionPresentation } from "./questions.js";
import {
  ChallengeDefectScope,
  ChallengeRejectionReason,
  ChallengeAttemptDispositionRowSchema,
  SessionSchema,
} from "../db/types.js";
import type {
  ChallengeAttemptDispositionRow,
  Session,
} from "../db/types.js";
import {
  ChallengeIntentSchema,
} from "../selection/types.js";
import type {
  ChallengeIntent,
  RecentChallengeRef,
} from "../selection/types.js";
import {
  abandonUnsubmittedSession,
  closeSessionAfterRejectedAttempt,
  effectiveEvidenceIdsForAttempt,
  getAttempt,
  getChallenge,
  getChallengeAttemptDisposition,
  getChallengeAuthoringContract,
} from "./foundation.js";
import { reviseEvidence } from "./evidence.js";

export interface RejectActiveChallengeAttemptInput {
  reason: ChallengeRejectionReason;
  defectScope: ChallengeDefectScope;
  detail: string;
  /** Optional for legacy callers; interactive callers bind the exact attempt and question. */
  expectedAttemptId?: number;
  expectedQuestionSeq?: number;
}

export interface ChallengeAttemptRejectionResult {
  disposition: ChallengeAttemptDispositionRow;
  session: Session;
  replacementIntent: ChallengeIntent;
  rejectedChallenge: RecentChallengeRef;
  invalidatedEvidenceIds: string[];
}

export interface RejectedAttemptReplacementContext {
  disposition: ChallengeAttemptDispositionRow;
  session: Session;
  replacementIntent: ChallengeIntent;
  rejectedChallenge: RecentChallengeRef;
}

function buildReplacementIntent(
  db: Database.Database,
  attemptId: number,
  challengeId: string,
  challengeVersion: number,
  performedAt: string,
): { replacementIntent: ChallengeIntent; rejectedChallenge: RecentChallengeRef } {
  const challenge = getChallenge(db, challengeId, challengeVersion);
  if (!challenge) {
    throw new Error(`Frozen challenge version not found: ${challengeId}@${challengeVersion}`);
  }
  const contract = getChallengeAuthoringContract(db, challenge.id, challenge.version);
  if (!contract) {
    throw new OperationError(
      "MISSING_AUTHORING_CONTRACT",
      `Challenge ${challenge.id}@${challenge.version} has no persisted authoring contract; same-intent replacement cannot be reconstructed safely`,
    );
  }
  const rejectedChallenge: RecentChallengeRef = {
    challengeId: challenge.id,
    version: challenge.version,
    attemptId,
    taskForm: challenge.taskForm,
    novelty: challenge.targets[0]?.novelty ?? contract.novelty,
    performedAt,
  };
  const { contractVersion: _contractVersion, ...baseIntent } = contract;
  const replacementIntent = ChallengeIntentSchema.parse({
    ...baseIntent,
    avoidRecentChallenges: [
      rejectedChallenge,
      ...contract.avoidRecentChallenges.filter(
        (item) =>
          item.challengeId !== rejectedChallenge.challengeId ||
          item.version !== rejectedChallenge.version ||
          item.attemptId !== rejectedChallenge.attemptId,
      ),
    ],
  });
  return { replacementIntent, rejectedChallenge };
}

export function getRejectedAttemptReplacementIntent(
  db: Database.Database,
  attemptId: number,
): RejectedAttemptReplacementContext {
  const attempt = getAttempt(db, attemptId);
  if (!attempt) {
    throw new OperationError("INVALID_ARGUMENT", `Attempt not found: ${attemptId}`);
  }
  const disposition = getChallengeAttemptDisposition(db, attemptId);
  if (!disposition) {
    throw new OperationError(
      "INVALID_ARGUMENT",
      `Attempt ${attemptId} has not been rejected; call study_submit(action='reject_challenge') first.`,
    );
  }
  if (attempt.session_id === null) {
    throw new OperationError("INVALID_ARGUMENT", `Rejected attempt ${attemptId} has no associated session.`);
  }
  if (attempt.challenge_id === null || attempt.challenge_version === null) {
    throw new OperationError("INVALID_ARGUMENT", `Rejected attempt ${attemptId} has no frozen challenge reference.`);
  }
  const session = SessionSchema.parse(
    db.prepare(`SELECT * FROM sessions WHERE id = ?`).get(attempt.session_id),
  );
  const { replacementIntent, rejectedChallenge } = buildReplacementIntent(
    db,
    attempt.id,
    attempt.challenge_id,
    attempt.challenge_version,
    attempt.submitted_at ?? attempt.started_at,
  );
  return { disposition, session, replacementIntent, rejectedChallenge };
}

function requireDetail(value: string): string {
  const detail = value.trim();
  if (detail.length === 0) {
    throw new Error("Challenge rejection detail must not be empty");
  }
  return detail;
}

function insertDisposition(
  db: Database.Database,
  attemptId: number,
  disposition: ChallengeAttemptDispositionRow["disposition"],
  reason: ChallengeRejectionReason,
  defectScope: ChallengeDefectScope,
  detail: string,
): ChallengeAttemptDispositionRow {
  if (getChallengeAttemptDisposition(db, attemptId) !== null) {
    throw new Error(`Challenge attempt already has a terminal disposition: ${attemptId}`);
  }
  const createdAt = new Date().toISOString();
  db.prepare(
    `INSERT INTO challenge_attempt_dispositions (
       attempt_id, disposition, reason_code, defect_scope, detail, created_at
     ) VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(attemptId, disposition, reason, defectScope, detail, createdAt);
  return ChallengeAttemptDispositionRowSchema.parse(
    db.prepare(`SELECT * FROM challenge_attempt_dispositions WHERE attempt_id = ?`).get(attemptId),
  );
}

export function rejectActiveChallengeAttempt(
  db: Database.Database,
  sessionId: number,
  input: RejectActiveChallengeAttemptInput,
): ChallengeAttemptRejectionResult {
  const reason = ChallengeRejectionReason.parse(input.reason);
  const defectScope = ChallengeDefectScope.parse(input.defectScope);
  const detail = requireDetail(input.detail);

  return db.transaction(() => {
    const session = SessionSchema.parse(db.prepare(`SELECT * FROM sessions WHERE id = ?`).get(sessionId));
    if (session.active_attempt_id === null || session.active_challenge_id === null || session.active_challenge_version === null) {
      throw new Error(`Session ${sessionId} has no active challenge attempt to reject`);
    }

    if (input.expectedAttemptId !== undefined && session.active_attempt_id !== input.expectedAttemptId) {
      throw new OperationError("ATTEMPT_MISMATCH", "The active attempt changed before rejection.", true);
    }
    if (input.expectedQuestionSeq !== undefined) {
      const presentation = getSessionQuestionPresentation(db, sessionId);
      if (presentation.kind !== "question" || presentation.purpose !== "response" || presentation.seq !== input.expectedQuestionSeq) {
        throw new OperationError("STALE_ATTEMPT", "The response question changed before rejection.", true);
      }
    }
    const attempt = getAttempt(db, session.active_attempt_id);
    if (!attempt) {
      throw new Error(`Active attempt not found: ${session.active_attempt_id}`);
    }
    if (
      attempt.session_id !== sessionId ||
      attempt.challenge_id !== session.active_challenge_id ||
      attempt.challenge_version !== session.active_challenge_version
    ) {
      throw new Error(`Session ${sessionId} active attempt does not match its frozen challenge reference`);
    }

    const { replacementIntent, rejectedChallenge } = buildReplacementIntent(
      db,
      attempt.id,
      session.active_challenge_id,
      session.active_challenge_version,
      attempt.submitted_at ?? attempt.started_at,
    );

    if (attempt.submitted_at === null) {
      const disposition = insertDisposition(
        db,
        attempt.id,
        "rejected_before_submission",
        reason,
        defectScope,
        detail,
      );
      const closedSession = abandonUnsubmittedSession(db, sessionId);
      return {
        disposition,
        session: closedSession,
        replacementIntent,
        rejectedChallenge,
        invalidatedEvidenceIds: [],
      };
    }

    if (reason === "fails_selected_weakness") {
      throw new Error(
        "A selected-weakness mismatch alone does not invalidate an already-submitted assessment opportunity; " +
        "finish the normal evidence lifecycle and leave the weakness unresolved",
      );
    }

    const invalidatedEvidenceIds = effectiveEvidenceIdsForAttempt(db, attempt.id);
    for (const evidenceEventId of invalidatedEvidenceIds) {
      reviseEvidence(db, evidenceEventId, {
        action: "invalidate",
        reason: `Challenge attempt voided (${reason}): ${detail}`,
      });
    }

    const disposition = insertDisposition(
      db,
      attempt.id,
      "voided_after_submission",
      reason,
      defectScope,
      detail,
    );
    const closedSession = closeSessionAfterRejectedAttempt(db, sessionId, attempt.id);

    return {
      disposition,
      session: closedSession,
      replacementIntent,
      rejectedChallenge,
      invalidatedEvidenceIds,
    };
  }).immediate();
}
