import type Database from "better-sqlite3";
import { resolve } from "node:path";
import { getScaffoldMaterial, listScaffoldPacks } from "./knowledge/scaffolds.js";
import type { ScaffoldStage } from "./knowledge/scaffolds.js";
import { getSessionScaffoldPresentations, prepareScaffoldPresentation } from "./kernel/scaffolds.js";
import type { ScaffoldPresentationInput } from "./kernel/scaffolds.js";
import {
  clearGoalParkedSession,
  clearGoalStudyFocus,
  createGoal,
  createSession,
  getGoal,
  getGoalBookmark,
  getGoalObjectives,
  getInteractionPreferences,
  getPracticalWorkPolicy,
  getStudyFocusEpisode,
  listGoalStudyFocusEpisodes,
  listGoals,
  setGoalBookmark,
  setInteractionPreferences,
  setSessionPracticalWork,
  setGoalObjective,
  setGoalStudyFocus,
} from "./db/database.js";
import type {
  CreateGoalInput,
  SetGoalBookmarkInput,
  SetGoalObjectiveInput,
  SetGoalStudyFocusInput,
  SetInteractionPreferencesInput,
} from "./db/database.js";
import type {
  ChallengeSpecInput,
  DeliveryContext,
  PracticalWorkPreference,
} from "./db/types.js";
import {
  abandonUnsubmittedSession,
  completeSessionFeedback,
  createLearningObjective,
  finishSessionInteraction,
  getChallenge,
  getChallengeAuthoringContract,
  getLearningObjective,
  listCapabilities,
  listResumableSessions,
  openAttempt,
  recordExposure,
  recordHintUse,
  recordTeachingRequest,
  registerChallenge,
  resolveSessionReconstruction,
  resumeSession,
  submitAttempt,
} from "./kernel/foundation.js";
import type {
  CompleteSessionFeedbackInput,
  LearningObjectiveInput,
  RecordExposureInput,
  RecordHintUseInput,
  RecordTeachingRequestInput,
  ResolveSessionReconstructionInput,
  SubmitAttemptInput,
} from "./kernel/foundation.js";
import { submitAndAssess } from "./kernel/composite.js";
import type { SubmitAndAssessInput } from "./kernel/composite.js";
import {
  createClaim,
  createMisconception,
  getClaim,
  getEffectiveEvidenceEventsByObjective,
  getMisconception,
  recordAssessment,
  reviseEvidence,
} from "./kernel/evidence.js";
import type { CreateClaimInput, CreateMisconceptionInput, ReviseEvidenceInput } from "./kernel/evidence.js";
import { getObjectiveEvidenceReceipt } from "./kernel/evidence-receipt.js";
import { getSessionFeedback } from "./kernel/feedback.js";
import type { AssessmentResultInput } from "./db/types.js";
import { getTodayMission, resolveRequestedChallenge } from "./plan/today.js";
import type { RequestedChallengeInput, TodayMissionInput } from "./plan/today.js";
import type { ChallengeIntent } from "./selection/types.js";
import {
  getRejectedAttemptReplacementIntent,
  rejectActiveChallengeAttempt,
} from "./kernel/challenge-rejection.js";
import type { RejectActiveChallengeAttemptInput } from "./kernel/challenge-rejection.js";
import {
  getDurablePreparationContext,
  listDurablePreparationContexts,
} from "./onboarding/apply.js";
import {
  getRevisionNote,
  getRevisionNoteContext,
  listRevisionNotes,
  saveRevisionNote,
} from "./revision-notes.js";
import {
  activateQuestionBankItem,
  getQuestionBankItem,
  listQuestionBankItems,
} from "./ingest/question-bank.js";
import type { ActivateQuestionBankItemInput } from "./ingest/question-bank.js";
import { getStudyContinuation } from "./study/continuation.js";
import type { StudyContinuationInput } from "./study/continuation.js";
import {
  advanceAttemptSubquestion,
  answerAttemptSubquestion,
  getSessionQuestionPresentation,
  openAttemptSubquestion,
  replaceAttemptSubquestion,
} from "./kernel/questions.js";
import type {
  AdvanceAttemptSubquestionInput,
  AnswerAttemptSubquestionInput,
  OpenAttemptSubquestionInput,
  ReplaceAttemptSubquestionInput,
} from "./kernel/questions.js";
import { derivePedagogyDirective } from "./teacher-pedagogy.js";
import type { LearnerConfidence } from "./teacher-pedagogy.js";
import type {
  RevisionNoteContextInput,
  SaveRevisionNoteInput,
} from "./revision-notes.js";

/**
 * Bind the provider-neutral Learning OS kernel to one database handle.
 *
 * Nothing in this contract depends on provider conversation IDs, transcripts,
 * or tool state. A fresh compatible teacher can continue from getStudyContinuation().
 */
export function createTeacherKernel(db: Database.Database, options: { knowledgeRoot?: string } = {}) {
  const knowledgeRoot = resolve(options.knowledgeRoot ?? "knowledge");
  return {
    listScaffoldPacks: () => listScaffoldPacks(knowledgeRoot),
    getScaffoldMaterial: (packId: string, stage: ScaffoldStage) => getScaffoldMaterial(knowledgeRoot, packId, stage),
    prepareScaffoldPresentation: (sessionId: number, input: ScaffoldPresentationInput) =>
      prepareScaffoldPresentation(db, knowledgeRoot, sessionId, input),
    getSessionScaffoldPresentations: (sessionId: number) => getSessionScaffoldPresentations(db, sessionId),
    getStudyContinuation: (input: StudyContinuationInput = {}) =>
      getStudyContinuation(db, { knowledgeRoot, ...input }),
    getSessionQuestionPresentation: (sessionId: number) => getSessionQuestionPresentation(db, sessionId),
    getSessionFeedback: (sessionId: number) => getSessionFeedback(db, sessionId),
    getPracticalWorkPolicy: (sessionId?: number) => getPracticalWorkPolicy(db, sessionId),
    setSessionPracticalWork: (sessionId: number, preference: PracticalWorkPreference | null) =>
      setSessionPracticalWork(db, sessionId, preference),
    replaceAttemptSubquestion: (attemptId: number, input: ReplaceAttemptSubquestionInput) =>
      replaceAttemptSubquestion(db, attemptId, input),
    getTodayMission: (input: TodayMissionInput) => getTodayMission(db, { knowledgeRoot, ...input }),
    resolveRequestedChallenge: (input: RequestedChallengeInput) =>
      resolveRequestedChallenge(db, { knowledgeRoot, ...input }),
    createGoal: (input: CreateGoalInput) => createGoal(db, input),
    getGoal: (goalId: string) => getGoal(db, goalId),
    listGoals: () => listGoals(db),
    getGoalBookmark: (goalId: string) => getGoalBookmark(db, goalId),
    setGoalBookmark: (goalId: string, input: SetGoalBookmarkInput) =>
      setGoalBookmark(db, goalId, input),
    clearGoalParkedSession: (goalId: string, sessionId?: number) =>
      clearGoalParkedSession(db, goalId, sessionId),
    listPreparationContexts: () => listDurablePreparationContexts(db),
    getPreparationContext: (goalId: string) => getDurablePreparationContext(db, goalId),
    getPedagogyRecommendation: (
      intent: ChallengeIntent,
      options?: { learnerConfidence?: LearnerConfidence },
    ) => {
      const context = getDurablePreparationContext(db, intent.goalId);
      const objective = context?.objectives.find(
        (candidate) => candidate.objectiveId === intent.objectiveId,
      );
      const gradable = getEffectiveEvidenceEventsByObjective(db, intent.objectiveId).filter(
        (event) => event.result !== "ungradable",
      );
      let consecutiveFailures = 0;
      for (let i = gradable.length - 1; i >= 0; i -= 1) {
        if (gradable[i]!.result === "correct") break;
        consecutiveFailures += 1;
      }
      return derivePedagogyDirective({
        intent,
        objective,
        interactionPreferences: getInteractionPreferences(db),
        consecutiveFailures,
        learnerConfidence: options?.learnerConfidence ?? null,
        latestResult: gradable.at(-1)?.result ?? null,
      });
    },
    setInteractionPreferences: (input: SetInteractionPreferencesInput) =>
      setInteractionPreferences(db, input),
    setGoalObjective: (input: SetGoalObjectiveInput) => setGoalObjective(db, input),
    setGoalStudyFocus: (input: SetGoalStudyFocusInput) => setGoalStudyFocus(db, input),
    clearGoalStudyFocus: (goalId: string) => clearGoalStudyFocus(db, goalId),
    getStudyFocusEpisode: (episodeId: string) => getStudyFocusEpisode(db, episodeId),
    listGoalStudyFocusEpisodes: (goalId: string) => listGoalStudyFocusEpisodes(db, goalId),
    getGoalObjectives: (goalId: string, includeInactive = false) =>
      getGoalObjectives(db, goalId, { includeInactive }),
    listCapabilities: () => listCapabilities(db),
    createLearningObjective: (input: LearningObjectiveInput) =>
      createLearningObjective(db, input),
    getLearningObjective: (objectiveId: string) => getLearningObjective(db, objectiveId),
    createClaim: (input: CreateClaimInput) => createClaim(db, input),
    getClaim: (claimId: string) => getClaim(db, claimId),
    createMisconception: (input: CreateMisconceptionInput) => createMisconception(db, input),
    getMisconception: (misconceptionId: string) => getMisconception(db, misconceptionId),
    listQuestionBankItems: (filter?: { topicId?: string; conceptId?: string; query?: string; limit?: number }) =>
      listQuestionBankItems(db, filter),
    getQuestionBankItem: (itemId: string) => getQuestionBankItem(db, itemId),
    activateQuestionBankItem: (input: ActivateQuestionBankItemInput) =>
      activateQuestionBankItem(db, input),
    getObjectiveEvidenceReceipt: (objectiveId: string) =>
      getObjectiveEvidenceReceipt(db, objectiveId),
    getRevisionNoteContext: (input: RevisionNoteContextInput) =>
      getRevisionNoteContext(db, input),
    saveRevisionNote: (input: SaveRevisionNoteInput) => saveRevisionNote(db, input),
    getRevisionNote: (noteId: string) => getRevisionNote(db, noteId),
    listRevisionNotes: () => listRevisionNotes(db),
    createSession: (goalId: string, mode: DeliveryContext, practicalWork?: PracticalWorkPreference) =>
      createSession(db, { goalId, mode, practicalWork }),
    getChallenge: (challengeId: string, version: number) =>
      getChallenge(db, challengeId, version),
    getChallengeAuthoringContract: (challengeId: string, version: number) =>
      getChallengeAuthoringContract(db, challengeId, version),
    registerChallenge: (challenge: ChallengeSpecInput, intent?: ChallengeIntent) =>
      registerChallenge(db, challenge, intent),
    openAttempt: (challengeId: string, version: number, sessionId: number) =>
      openAttempt(db, challengeId, version, sessionId),
    openAttemptSubquestion: (attemptId: number, input: OpenAttemptSubquestionInput) =>
      openAttemptSubquestion(db, attemptId, input),
    answerAttemptSubquestion: (attemptId: number, input: AnswerAttemptSubquestionInput) =>
      answerAttemptSubquestion(db, attemptId, input),
    advanceAttemptSubquestion: (attemptId: number, input: AdvanceAttemptSubquestionInput) =>
      advanceAttemptSubquestion(db, attemptId, input),
    recordHintUse: (attemptId: number, input: RecordHintUseInput) =>
      recordHintUse(db, attemptId, input),
    recordExposure: (sessionId: number | null, input: RecordExposureInput) =>
      recordExposure(db, sessionId, input),
    recordTeachingRequest: (sessionId: number, input: RecordTeachingRequestInput) =>
      recordTeachingRequest(db, sessionId, input),
    submitAttempt: (attemptId: number, input: SubmitAttemptInput) =>
      submitAttempt(db, attemptId, input),
    submitAndAssess: (attemptId: number, input: SubmitAndAssessInput) =>
      submitAndAssess(db, attemptId, input),
    recordAssessment: (attemptId: number, assessment: AssessmentResultInput) =>
      recordAssessment(db, attemptId, assessment),
    reviseEvidence: (evidenceEventId: string, input: ReviseEvidenceInput) =>
      reviseEvidence(db, evidenceEventId, input),
    listResumableSessions: (goalId?: string) => listResumableSessions(db, goalId),
    resumeSession: (sessionId: number) => resumeSession(db, sessionId),
    abandonUnsubmittedSession: (sessionId: number) => abandonUnsubmittedSession(db, sessionId),
    rejectActiveChallengeAttempt: (sessionId: number, input: RejectActiveChallengeAttemptInput) =>
      rejectActiveChallengeAttempt(db, sessionId, input),
    getRejectedAttemptReplacementIntent: (attemptId: number) =>
      getRejectedAttemptReplacementIntent(db, attemptId),
    finishSessionInteraction: (sessionId: number) => finishSessionInteraction(db, sessionId),
    completeSessionFeedback: (sessionId: number, input: CompleteSessionFeedbackInput = {}) =>
      completeSessionFeedback(db, sessionId, input),
    resolveSessionReconstruction: (sessionId: number, input: ResolveSessionReconstructionInput) =>
      resolveSessionReconstruction(db, sessionId, input),
  };
}

export type TeacherKernel = ReturnType<typeof createTeacherKernel>;
