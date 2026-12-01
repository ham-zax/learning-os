/**
 * Agent-led system design interview: one open problem, optional neutral
 * adaptive probes, then one assessment of the frozen rubric and full transcript.
 * The kernel persists the interaction; it never selects a probe or grades mastery.
 */

import type { Database } from "better-sqlite3";
import { getSystemDesignProblems } from "./problems.js";
import type { SystemDesignProblem } from "./problems.js";
import { assessDesignAgainstRubric } from "../llm/grader.js";
import type {
  DesignCriterionAssessment,
  DesignRubricAssessment,
  DesignSubmission,
} from "../llm/grader.js";
import type { LLMClient } from "../llm/client.js";
import type { Novelty } from "../db/types.js";
import { commitAttemptResponse, getAttempt, getChallenge, openAttempt } from "../kernel/foundation.js";
import { getLearningObjective, getChallengeAttemptDisposition } from "../kernel/foundation.js";
import { getSession } from "../db/database.js";
import { advanceAttemptSubquestion, getAttemptSubquestions, openAttemptSubquestion } from "../kernel/questions.js";
import { recordAssessment } from "../kernel/evidence.js";
import { createInterviewSessionForConcept, prepareInterviewChallenge } from "./evidence.js";

// ─── Exported types ────────────────────────────────────────────────────────

export interface DesignDrillConfig {
  problemId?: string;
  conceptId?: string;
  difficulty?: number;
  /** Overall interview budget, not a mandatory sequence of phase timers. */
  timeBudgetMinutes?: number;
  /** Challenge novelty is independent from interview delivery context. */
  novelty?: Novelty;
}

export interface DesignInterviewTurn {
  seq: number;
  question: string;
  response: string | null;
}

export interface DesignDrillState {
  problem: Omit<SystemDesignProblem, "difficulty"> & { difficulty?: number };
  sessionId: number;
  objectiveId: string;
  challengeId: string;
  challengeVersion: number;
  attemptId: number;
  submitted: boolean;
  pendingQuestion: DesignInterviewTurn | null;
  turns: DesignInterviewTurn[];
  timeBudgetMinutes?: number;
  startedAt: number;
}

export interface DesignDrillResult {
  problemId: string;
  objectiveId: string;
  attemptId: number;
  timeSpentSeconds: number;
  assessmentStatus: "pending" | "recorded";
  criteria: DesignCriterionAssessment[];
  feedback: string;
}



// ─── Constants ─────────────────────────────────────────────────────────────



const DEFAULT_DESIGN_BUDGET_MINUTES = 45;

// ─── Helpers ───────────────────────────────────────────────────────────────

function pickRandom<T>(items: T[]): T {
  return items[Math.floor(Math.random() * items.length)];
}



function frozenDesignCriteria(problem: SystemDesignProblem) {
  const phases = ["requirements", "highLevel", "deepDive", "tradeOffs"] as const;
  return phases.flatMap((phase) =>
    problem.rubric[phase].map((description, index) => ({
      id: `${phase}-${index + 1}`,
      description,
    })),
  );
}

// ─── Exported functions ────────────────────────────────────────────────────

/**
 * Select or generate a system design problem and return the initial drill state.
 *
 * Resolution order:
 *   1. If `problemId` is set, look up that problem directly.
 *   2. Otherwise query the DB filtered by `conceptId` / `difficulty`.
 *   3. If no match, pick a random system-design problem from the DB.
 */
export function startDesignDrill(
  db: Database,
  config?: DesignDrillConfig,
): DesignDrillState {
  return db.transaction(() => startDesignDrillInTransaction(db, config))();
}

function startDesignDrillInTransaction(db: Database, config?: DesignDrillConfig): DesignDrillState {
  let problem: SystemDesignProblem | undefined;

  if (config?.problemId) {
    const rows = db
      .prepare(`SELECT * FROM problems WHERE id = ? AND type = 'system-design'`)
      .all(config.problemId) as import("../db/types.js").Problem[];
    if (rows.length > 0) {
      const row = rows[0];
      problem = {
        id: row.id,
        title: row.title,
        description: row.description,
        difficulty: row.difficulty,
        tags: typeof row.tags === 'string' ? JSON.parse(row.tags) : row.tags,
        rubric: row.rubric ? JSON.parse(row.rubric) : { requirements: [], highLevel: [], deepDive: [], tradeOffs: [] },
        conceptId: row.concept_id,
      };
    }
  }

  if (!problem) {
    const candidates = getSystemDesignProblems(db, {
      conceptId: config?.conceptId,
      difficulty: config?.difficulty,
    }).filter((candidate) => candidate.conceptId !== null);
    if (candidates.length > 0) {
      problem = pickRandom(candidates);
    }
  }

  if (!problem && config?.conceptId) {
    throw new Error(
      `No system design problems available for concept ${config.conceptId}${config.difficulty ? ` at difficulty ${config.difficulty}` : ""}.`,
    );
  }

  if (!problem) {
    // Last resort only when the caller did not request a specific concept.
    const all = getSystemDesignProblems(db).filter((candidate) => candidate.conceptId !== null);
    if (all.length === 0) {
      throw new Error("No system design problems found in the database. Seed problems first.");
    }
    problem = pickRandom(all);
  }

  if (!problem.conceptId) {
    throw new Error(
      `System design problem ${problem.id} is not mapped to a concept and cannot produce authoritative interview evidence.`,
    );
  }

  const criteria = frozenDesignCriteria(problem);
  const timeBudgetMinutes = config?.timeBudgetMinutes ?? DEFAULT_DESIGN_BUDGET_MINUTES;
  if (!Number.isFinite(timeBudgetMinutes) || timeBudgetMinutes <= 0) {
    throw new Error("System design interview budget must be positive.");
  }
  const prepared = prepareInterviewChallenge(db, {
    problemId: problem.id,
    conceptId: problem.conceptId,
    capabilityId: "design",
    taskForm: "design",
    publicPrompt: `${problem.title}\n\n${problem.description}`,
    novelty: config?.novelty,
    timeBudgetMinutes,
    criteria,
    verificationRequired: false,
    verificationBasis: "frozen_rubric",
  });
  const sessionId = createInterviewSessionForConcept(db, problem.conceptId);
  const opened = openAttempt(db, prepared.challenge.id, prepared.challenge.version, sessionId);

  openAttemptSubquestion(db, opened.attempt.id, {
    contextText: prepared.challenge.publicPrompt,
    promptText: "How would you design this system end to end? Explain your assumptions, architecture and reasoning in the order you choose.",
    questionChunking: "default",
  });
  const state = resumeDesignDrill(db, opened.attempt.id);
  // These catalog fields are for the initial display only; resumed pedagogical
  // content comes from the frozen challenge, even if the catalog later changes.
  return { ...state, problem: { ...state.problem, difficulty: problem.difficulty, tags: problem.tags } };
}

/** Reconstruct the complete interview from its frozen problem and durable questions and answers. */
export function resumeDesignDrill(db: Database, attemptId: number): DesignDrillState {
  const attempt = getAttempt(db, attemptId);
  if (!attempt || attempt.session_id === null || attempt.challenge_id === null || attempt.challenge_version === null) {
    throw new Error(`Design attempt not found: ${attemptId}`);
  }
  if (getChallengeAttemptDisposition(db, attemptId)) throw new Error(`Design attempt has a terminal disposition: ${attemptId}`);
  const challenge = getChallenge(db, attempt.challenge_id, attempt.challenge_version);
  if (!challenge || challenge.deliveryContext !== "interview" || challenge.taskForm !== "design"
    || challenge.targets.length !== 1 || !challenge.sourceProblemId
    || challenge.verification.required || challenge.verification.basis !== "frozen_rubric") {
    throw new Error(`Attempt is not a frozen design drill: ${attemptId}`);
  }
  const session = getSession(db, attempt.session_id);
  if (!session || (attempt.submitted_at === null && (session.phase !== "awaiting_response"
    || session.pending_action !== "collect_response" || session.active_attempt_id !== attemptId
    || session.active_challenge_id !== challenge.id || session.active_challenge_version !== challenge.version))) {
    throw new Error(`Design attempt is not the active response target: ${attemptId}`);
  }
  const objective = getLearningObjective(db, challenge.targets[0].objectiveId);
  if (!objective || objective.capability_id !== "design") {
    throw new Error(`Design objective not found: ${challenge.targets[0].objectiveId}`);
  }
  const separator = challenge.publicPrompt.indexOf("\n\n");
  const title = separator < 0 ? challenge.publicPrompt : challenge.publicPrompt.slice(0, separator);
  const description = separator < 0 ? "" : challenge.publicPrompt.slice(separator + 2);
  const rubric = { requirements: [] as string[], highLevel: [] as string[], deepDive: [] as string[], tradeOffs: [] as string[] };
  for (const area of ["requirements", "highLevel", "deepDive", "tradeOffs"] as const) {
    rubric[area] = challenge.rubric.criteria
      .filter((criterion) => criterion.id.startsWith(`${area}-`)).map((criterion) => criterion.description);
  }
  const questions = getAttemptSubquestions(db, attemptId)
    .filter(question => question.purpose === "response" && question.superseded_at === null);
  const turns = questions.map(q => ({ seq: q.seq, question: q.prompt_text, response: q.response_text }));
  if (turns.some((q, index) => q.response === null && index !== turns.length - 1)) {
    throw new Error(`Invalid design interview question history: ${attemptId}`);
  }
  const pendingQuestion = turns.at(-1)?.response === null ? turns.at(-1)! : null;
  if (attempt.submitted_at !== null && pendingQuestion) {
    throw new Error(`Submitted design interview has an unanswered question: ${attemptId}`);
  }
  return {
    problem: { id: challenge.sourceProblemId, title, description, tags: [], rubric, conceptId: objective.concept_id },
    sessionId: attempt.session_id, objectiveId: objective.id,
    challengeId: challenge.id, challengeVersion: challenge.version, attemptId,
    submitted: attempt.submitted_at !== null, pendingQuestion, turns,
    timeBudgetMinutes: challenge.timeBudgetMinutes ?? undefined,
    startedAt: Date.parse(attempt.started_at ?? attempt.created_at),
  };
}

/** The interviewer decides whether a distinct neutral probe is warranted.
 * Omitting nextProbe commits the performance immediately, even after one answer.
 */
export function submitDesignResponse(
  db: Database,
  state: DesignDrillState,
  response: string,
  nextProbe?: string,
): DesignDrillState {
  return db.transaction(() => {
    const durable = resumeDesignDrill(db, state.attemptId);
    if (durable.submitted) throw new Error("Design interview is already submitted.");
    const pending = durable.pendingQuestion;
    if (!pending || state.pendingQuestion?.seq !== pending.seq) {
      throw new Error("Design interview state is stale; resume before answering");
    }
    if (!response.trim()) throw new Error("Design response must not be empty");
    if (nextProbe !== undefined) {
      advanceAttemptSubquestion(db, state.attemptId, {
        expectedQuestionSeq: pending.seq, responseText: response,
        nextQuestion: { promptText: nextProbe }, interactionKind: "design_probe",
      });
    } else {
      commitAttemptResponse(db, state.attemptId, { questionSeq: pending.seq, responseText: response });
    }
    return resumeDesignDrill(db, state.attemptId);
  }).immediate();
}

export function assessDesignAttempt(
  db: Database,
  attemptId: number,
  evaluatorType: "llm" | "agent" | "human",
  assessment: DesignRubricAssessment,
): DesignRubricAssessment {
  const attempt = getAttempt(db, attemptId);
  if (!attempt || attempt.submitted_at === null) {
    throw new Error(`Submitted design attempt not found: ${attemptId}`);
  }
  if (attempt.challenge_id === null || attempt.challenge_version === null) {
    throw new Error(`Design attempt is not attached to a frozen challenge: ${attemptId}`);
  }
  const challenge = getChallenge(db, attempt.challenge_id, attempt.challenge_version);
  if (
    !challenge ||
    challenge.deliveryContext !== "interview" ||
    challenge.taskForm !== "design" ||
    challenge.targets.length !== 1 ||
    challenge.verification.required ||
    challenge.verification.basis !== "frozen_rubric"
  ) {
    throw new Error(`Attempt is not a single-objective frozen-rubric design interview: ${attemptId}`);
  }

  const expectedIds = challenge.rubric.criteria.map((criterion) => criterion.id);
  const returnedIds = assessment.criteria.map((criterion) => criterion.criterionId);
  if (
    returnedIds.length !== expectedIds.length ||
    new Set(returnedIds).size !== returnedIds.length ||
    expectedIds.some((criterionId) => !returnedIds.includes(criterionId))
  ) {
    throw new Error("Design assessment must classify every frozen criterion exactly once");
  }
  if (assessment.criteria.some((criterion) => criterion.rationale.trim().length === 0)) {
    throw new Error("Design assessment must provide a rationale for every frozen criterion");
  }

  const byId = new Map(assessment.criteria.map((criterion) => [criterion.criterionId, criterion]));
  const criteriaMet = expectedIds.filter((criterionId) => byId.get(criterionId)!.met);
  const criteriaUnmet = expectedIds.filter((criterionId) => !byId.get(criterionId)!.met);
  const result = criteriaUnmet.length === 0
    ? "correct"
    : criteriaMet.length > 0
      ? "partially_correct"
      : "incorrect";
  const rationale = expectedIds
    .map((criterionId) => `${criterionId}: ${byId.get(criterionId)!.rationale}`)
    .join("\n");

  recordAssessment(db, attemptId, {
    evaluatorType,
    assessmentBasis: "frozen_rubric",
    verificationOutput: null,
    objectiveResults: [
      {
        objectiveId: challenge.targets[0].objectiveId,
        result,
        criteriaMet,
        criteriaUnmet,
        rationale,
      },
    ],
  });

  return assessment;
}

/** Assess a completed, already-persisted design attempt when an evaluator is available. */
export async function assessDesignDrill(
  client: LLMClient | null,
  db: Database,
  state: DesignDrillState,
): Promise<DesignDrillResult> {
  state = resumeDesignDrill(db, state.attemptId);
  if (!state.submitted) throw new Error("Cannot assess an unsubmitted design interview.");

  const timeSpentSeconds = Math.round((Date.now() - state.startedAt) / 1000);
  if (!client) {
    return {
      problemId: state.problem.id,
      objectiveId: state.objectiveId,
      attemptId: state.attemptId,
      timeSpentSeconds,
      assessmentStatus: "pending",
      criteria: [],
      feedback: "",
    };
  }

  const challenge = getChallenge(db, state.challengeId, state.challengeVersion);
  if (!challenge) {
    throw new Error(`Frozen design challenge not found: ${state.challengeId}@${state.challengeVersion}`);
  }
  const submission: DesignSubmission = {
    problem: {
      title: state.problem.title,
      description: state.problem.description,
      criteria: challenge.rubric.criteria.map((criterion) => ({
        id: criterion.id,
        description: criterion.description,
        required: criterion.required,
      })),
    },
    turns: state.turns.map(turn => ({
      question: turn.question,
      response: turn.response ?? "",
    })),
    timeSpentSeconds,
  };
  const assessment = await assessDesignAgainstRubric(client, submission);
  assessDesignAttempt(db, state.attemptId, "llm", assessment);

  return {
    problemId: state.problem.id,
    objectiveId: state.objectiveId,
    attemptId: state.attemptId,
    timeSpentSeconds,
    assessmentStatus: "recorded",
    criteria: assessment.criteria,
    feedback: assessment.feedback,
  };
}

/** Format rubric-based design assessment without synthetic numeric phase scores. */
export function formatDesignResult(result: DesignDrillResult): string {
  const minutes = Math.floor(result.timeSpentSeconds / 60);
  const seconds = result.timeSpentSeconds % 60;
  const timeStr = minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`;
  const lines = [
    `System Design Drill — ${result.problemId}`,
    `Time: ${timeStr}`,
    `Assessment: ${result.assessmentStatus.toUpperCase()}`,
  ];

  if (result.assessmentStatus === "pending") {
    lines.push("No trusted rubric evaluator is available; the submitted attempt remains pending.");
    return lines.join("\n");
  }

  lines.push("", "Frozen criterion assessment:");
  for (const criterion of result.criteria) {
    lines.push(
      `  ${criterion.met ? "MET" : "UNMET"} ${criterion.criterionId}: ${criterion.rationale}`,
    );
  }
  if (result.feedback) {
    lines.push("", "Feedback:", result.feedback);
  }

  return lines.join("\n");
}
