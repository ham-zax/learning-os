import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type { Attempt, ChallengeSpecInput, PracticalWorkPreference } from "../db/types.js";
import { getAttemptSubquestions } from "../kernel/questions.js";
import { buildCalibratedPredictionChallenge, loadCalibratedPredictionPack, type CalibratedPredictionCaseRef } from "../knowledge/challenge-calibration.js";
import type { ChallengeIntent } from "../selection/types.js";
import type { TeacherKernel } from "../teacher.js";

export function matchingScaffoldPacks(kernel: TeacherKernel, intent: Pick<ChallengeIntent, "conceptId" | "capabilityId">) {
  return kernel.listScaffoldPacks().filter(pack =>
    pack.objective.conceptId === intent.conceptId && pack.objective.capabilityId === intent.capabilityId);
}

export function matchedScaffolds(kernel: TeacherKernel, intent: Pick<ChallengeIntent, "conceptId" | "capabilityId">) {
  return matchingScaffoldPacks(kernel, intent).map(({ packId, title, stages }) => ({ packId, title, stages }));
}

export function computeStepProgress(db: Database.Database, attempt?: Attempt | null) {
  if (!attempt || attempt.challenge_id === null || attempt.challenge_version === null) {
    return { coveredCriteria: 0, totalCriteria: 0, nextUncoveredCriterionId: null };
  }
  const criteria = db.prepare("SELECT criterion_id FROM challenge_criteria WHERE challenge_id = ? AND version = ? ORDER BY position ASC")
    .all(attempt.challenge_id, attempt.challenge_version) as { criterion_id: string }[];
  const covered = new Set(getAttemptSubquestions(db, attempt.id)
    .filter(q => q.purpose === "response" && q.superseded_at === null && q.scope_criterion_id !== null)
    .map(q => q.scope_criterion_id));
  return {
    coveredCriteria: covered.size,
    totalCriteria: criteria.length,
    nextUncoveredCriterionId: criteria.find(row => !covered.has(row.criterion_id))?.criterion_id ?? null,
  };
}

export function structuralProgress(progress: ReturnType<typeof computeStepProgress>) {
  return { assignedCriteria: progress.coveredCriteria, totalCriteria: progress.totalCriteria };
}

export function safeStepProgress(progress: ReturnType<typeof computeStepProgress>) {
  return { coveredCriteria: progress.coveredCriteria, totalCriteria: progress.totalCriteria };
}

/** Open a frozen episode as a single kernel transaction. An outer transaction
 * may also stage a durable intent operation before committing.
 */
export function openStudyEpisode(db: Database.Database, kernel: TeacherKernel, input: {
  challenge: ChallengeSpecInput;
  intent: ChallengeIntent;
  practicalWork?: PracticalWorkPreference;
  promptText: string;
  contextText?: string;
}) {
  return db.transaction(() => {
    const challenge = kernel.registerChallenge(input.challenge, input.intent);
    const session = kernel.createSession(input.intent.goalId, input.intent.deliveryContext, input.practicalWork);
    const { attempt } = kernel.openAttempt(challenge.id, challenge.version, session.id);
    const subquestion = kernel.openAttemptSubquestion(attempt.id, {
      contextText: input.contextText,
      promptText: input.promptText,
      questionChunking: "default",
    });
    return {
      session, attempt, challenge, subquestion,
      presentation: kernel.getSessionQuestionPresentation(session.id),
      feedback: kernel.getSessionFeedback(session.id),
    };
  }).immediate();
}

export function openCalibratedEpisode(db: Database.Database, kernel: TeacherKernel, input: {
  knowledgeRoot: string;
  intent: ChallengeIntent;
  match: CalibratedPredictionCaseRef;
  practicalWork: PracticalWorkPreference;
  minutes?: number;
}) {
  const { knowledgeRoot, intent, match } = input;
  const pack = loadCalibratedPredictionPack(knowledgeRoot, match.packId);
  const itemCase = pack.cases.find(item => item.id === match.caseId);
  if (!itemCase) throw new Error("Selected calibrated case not found.");
  const built = buildCalibratedPredictionChallenge({
    knowledgeRoot, packId: match.packId, caseId: match.caseId, intent,
    challengeId: `calibrated:${match.packId}:${match.caseId}:${randomUUID().slice(0, 8)}`,
    timeBudgetMinutes: input.minutes || undefined,
  });
  const suffix = `\n\n${itemCase.question}`;
  const prompt = built.challenge.publicPrompt;
  const contextText = prompt.endsWith(suffix) ? prompt.slice(0, -suffix.length).trim() || prompt : prompt;
  return {
    ...openStudyEpisode(db, kernel, {
      challenge: built.challenge, intent, practicalWork: input.practicalWork,
      promptText: itemCase.question, contextText,
    }),
    teacherOnlyCalibration: built.calibration,
  };
}
