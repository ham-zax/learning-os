import type Database from "better-sqlite3";
import { getAttempt, getChallengeAttemptDisposition } from "../kernel/foundation.js";
import { hashPayload, type JournalOperation } from "./intent-store.js";

/** The journal records intended work, not proof of a committed SQLite write.
 * Reconcile against the exact durable attempt or disposition in the selected
 * profile database. The caller owns the profile selection and transaction.
 */
export function isIntentOperationCommitted(db: Database.Database, op: JournalOperation): boolean {
  if (op.kind === "reject") {
    const observed = getChallengeAttemptDisposition(db, op.receipt.attemptId);
    return Boolean(observed && hashPayload(observed) === hashPayload(op.receipt.disposition));
  }
  const attempt = getAttempt(db, op.receipt.attemptId);
  return attempt?.challenge_id === op.receipt.challengeId &&
    attempt?.challenge_version === op.receipt.challengeVersion &&
    attempt?.session_id === op.receipt.sessionId;
}
