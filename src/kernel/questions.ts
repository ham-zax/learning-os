import type Database from "better-sqlite3";
import { AttemptSchema, AttemptSubquestionSchema, SessionSchema } from "../db/types.js";
import type { AttemptSubquestion, Session } from "../db/types.js";
import { OperationError } from "../errors.js";
import { PHASE_ORDER, getPhasePrompt } from "../interview/design-phase-prompts.js";

type QuestionPurpose = AttemptSubquestion["purpose"];
type QuestionChunking = AttemptSubquestion["question_chunking"];

interface PreparedSubquestionInput {
  promptText: string;
  /** When omitted or empty/null, inherits the attempt's latest subquestion context or frozen challenge publicPrompt. */
  contextText?: string | null;
}

export type OpenAttemptSubquestionInput =
  | (PreparedSubquestionInput & {
      questionChunking?: "default";
      scopeCriterionId?: never;
      scopeNote?: never;
    })
  | (PreparedSubquestionInput & {
      questionChunking: "atomic";
      /** One frozen criterion this question targets. */
      scopeCriterionId: string;
      /** What a sufficient answer to this scoped question would demonstrate. */
      scopeNote: string;
    });

export interface AnswerAttemptSubquestionInput {
  seq: number;
  responseText: string;
  /** Optionally open a follow-up clarification subquestion atomically in the same transaction. */
  followUpQuestion?: OpenAttemptSubquestionInput;
}

export type ReplaceAttemptSubquestionInput = OpenAttemptSubquestionInput & { seq: number };

export type QuestionPresentation =
  | { kind: "not_waiting" }
  | { kind: "needs_question"; purpose: QuestionPurpose }
  | { kind: "answered"; purpose: QuestionPurpose; seq: number }
  | {
      kind: "question";
      purpose: QuestionPurpose;
      seq: number;
      questionChunking: QuestionChunking;
      scopeCriterionId: string | null;
      scopeNote: string | null;
      contextText: string;
      promptText: string;
      markdown: string;
    };

function nonempty(value: string, label: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${label} must not be empty`);
  return value;
}

function validateSeq(seq: number): void {
  if (!Number.isSafeInteger(seq) || seq <= 0) {
    throw new Error("Subquestion sequence must be a positive safe integer");
  }
}

function questionPurpose(session: Session, submitted: boolean): QuestionPurpose | null {
  if (!submitted && session.phase === "awaiting_response" && session.pending_action === "collect_response") {
    return "response";
  }
  if (submitted && session.phase === "feedback" && session.pending_action === "present_feedback"
    && session.reconstruction_status === "required") {
    return "reconstruction";
  }
  return null;
}

function activePurpose(db: Database.Database, attemptId: number): QuestionPurpose {
  const row = db.prepare("SELECT * FROM attempts WHERE id = ?").get(attemptId);
  if (!row) throw new Error(`Attempt not found: ${attemptId}`);
  const attempt = AttemptSchema.parse(row);
  if (attempt.session_id === null || attempt.challenge_id === null) {
    throw new Error(`Attempt is not an active session challenge: ${attemptId}`);
  }
  const session = SessionSchema.parse(db.prepare("SELECT * FROM sessions WHERE id = ?").get(attempt.session_id));
  if (session.active_attempt_id !== attemptId) {
    throw new Error(`Attempt is not the active response target: ${attemptId}`);
  }
  const purpose = questionPurpose(session, attempt.submitted_at !== null);
  if (purpose === null) {
    throw new Error(`Cannot use a subquestion after attempt submission outside required reconstruction: ${attemptId}`);
  }
  return purpose;
}

function frozenCriterionIds(db: Database.Database, attemptId: number): Set<string> {
  const row = db.prepare("SELECT * FROM attempts WHERE id = ?").get(attemptId);
  if (!row) throw new Error(`Attempt not found: ${attemptId}`);
  const attempt = AttemptSchema.parse(row);
  if (attempt.challenge_id === null || attempt.challenge_version === null) {
    throw new Error(`Attempt is not attached to a frozen challenge: ${attemptId}`);
  }
  const rows = db.prepare(
    `SELECT criterion_id FROM challenge_criteria WHERE challenge_id = ? AND version = ?`,
  ).all(attempt.challenge_id, attempt.challenge_version) as Array<{ criterion_id: string }>;
  return new Set(rows.map((entry) => entry.criterion_id));
}

function resolveContextText(db: Database.Database, attemptId: number, explicit?: string | null): string {
  if (explicit !== undefined && explicit !== null && typeof explicit !== "string") {
    throw new Error("Task context must be a string when provided");
  }
  if (typeof explicit === "string" && explicit.trim()) {
    return explicit;
  }
  const latestSubq = db
    .prepare(
      `SELECT context_text FROM attempt_subquestions
       WHERE attempt_id = ? AND context_text IS NOT NULL AND TRIM(context_text) <> ''
       ORDER BY seq DESC LIMIT 1`,
    )
    .get(attemptId) as { context_text: string } | undefined;
  if (latestSubq?.context_text?.trim()) {
    return latestSubq.context_text;
  }
  const row = db.prepare("SELECT challenge_id, challenge_version FROM attempts WHERE id = ?").get(attemptId) as
    | { challenge_id: string | null; challenge_version: number | null }
    | undefined;
  if (row?.challenge_id && row.challenge_version !== null) {
    const ch = db
      .prepare("SELECT public_prompt FROM challenge_versions WHERE challenge_id = ? AND version = ?")
      .get(row.challenge_id, row.challenge_version) as { public_prompt: string } | undefined;
    if (ch?.public_prompt?.trim()) {
      return ch.public_prompt;
    }
  }
  throw new Error("Task context must not be empty");
}

function prepareSubquestion(
  db: Database.Database,
  attemptId: number,
  input: OpenAttemptSubquestionInput,
): {
  prompt: string;
  context: string;
  chunking: QuestionChunking;
  scopeCriterionId: string | null;
  scopeNote: string | null;
} {
  const prompt = nonempty(input.promptText, "Subquestion prompt");
  const context = resolveContextText(db, attemptId, input.contextText);
  const chunkingInput = input.questionChunking === undefined
    ? (input.scopeCriterionId !== undefined ? undefined : "default")
    : input.questionChunking;
  if (chunkingInput !== "default" && chunkingInput !== "atomic") {
    throw new Error("Subquestion chunking must be default or atomic");
  }
  if (chunkingInput === "default") {
    if (input.scopeCriterionId !== undefined || input.scopeNote !== undefined) {
      throw new Error("Default subquestions must not carry atomic scope metadata");
    }
    return {
      prompt, context, chunking: "default", scopeCriterionId: null, scopeNote: null,
    };
  }

  const criterion = nonempty("scopeCriterionId" in input ? (input.scopeCriterionId ?? "") : "", "Subquestion scope criterion");
  const note = nonempty("scopeNote" in input ? (input.scopeNote ?? "") : "", "Subquestion scope note");
  if (!frozenCriterionIds(db, attemptId).has(criterion)) {
    throw new Error(`Subquestion scope criterion is not part of the frozen challenge: ${criterion}`);
  }
  return {
    prompt, context, chunking: "atomic", scopeCriterionId: criterion, scopeNote: note,
  };
}

function insertPreparedSubquestion(
  db: Database.Database,
  attemptId: number,
  purpose: QuestionPurpose,
  prepared: ReturnType<typeof prepareSubquestion>,
): AttemptSubquestion {
  const info = db.prepare(`INSERT INTO attempt_subquestions
    (attempt_id, prompt_text, context_text, purpose, question_chunking, scope_criterion_id, scope_note, opened_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
      attemptId, prepared.prompt, prepared.context, purpose, prepared.chunking,
      prepared.scopeCriterionId, prepared.scopeNote, new Date().toISOString(),
    );
  return AttemptSubquestionSchema.parse(
    db.prepare("SELECT * FROM attempt_subquestions WHERE seq = ?").get(Number(info.lastInsertRowid)),
  );
}

export function getAttemptSubquestions(db: Database.Database, attemptId: number): AttemptSubquestion[] {
  return AttemptSubquestionSchema.array().parse(
    db.prepare("SELECT * FROM attempt_subquestions WHERE attempt_id = ? ORDER BY seq").all(attemptId),
  );
}

function pendingQuestion(db: Database.Database, attemptId: number): AttemptSubquestion | undefined {
  const row = db.prepare(`SELECT * FROM attempt_subquestions
    WHERE attempt_id = ? AND response_text IS NULL AND superseded_at IS NULL`).get(attemptId);
  return row === undefined ? undefined : AttemptSubquestionSchema.parse(row);
}

function expectedPending(db: Database.Database, attemptId: number, seq: number): AttemptSubquestion {
  validateSeq(seq);
  const purpose = activePurpose(db, attemptId);
  const question = pendingQuestion(db, attemptId);
  if (!question || question.seq !== seq || question.purpose !== purpose) {
    throw new Error(`Subquestion ${seq} is not pending for attempt ${attemptId}`);
  }
  return question;
}

export function openAttemptSubquestion(
  db: Database.Database,
  attemptId: number,
  input: OpenAttemptSubquestionInput,
): AttemptSubquestion {
  return db.transaction(() => {
    const purpose = activePurpose(db, attemptId);
    if (pendingQuestion(db, attemptId)) throw new Error(`Attempt ${attemptId} already has a pending subquestion`);
    const prepared = prepareSubquestion(db, attemptId, input);
    // Saving an interview/mock answer separately must not authorize adaptive
    // follow-ups. The existing system-design drill has fixed performance
    // phases; only its exact next question is permitted, not arbitrary text.
    // Required post-assessment reconstruction is a different purpose.
    if (purpose === "response" && (prepared.chunking === "atomic" ||
        db.prepare("SELECT 1 FROM attempt_subquestions WHERE attempt_id = ? AND purpose = 'response' LIMIT 1").get(attemptId)) &&
        !isNextFrozenDesignPhase(db, attemptId, prepared)) {
      requireResponseDecompositionAllowed(db, attemptId, purpose);
    }
    return insertPreparedSubquestion(db, attemptId, purpose, prepared);
  }).immediate();
}

// Recognize only the built-in, sequential, frozen system-design interview.
// Do not trust a caller flag, mutable problem-bank text, or an arbitrary phase.
function isNextFrozenDesignPhase(db: Database.Database, attemptId: number, prepared: ReturnType<typeof prepareSubquestion>): boolean {
  if (prepared.chunking !== "default") return false;
  const row = db.prepare(`SELECT c.challenge_id, c.version, c.source_problem_id, c.public_prompt
    FROM attempts a JOIN sessions s ON s.id = a.session_id
    JOIN challenge_versions c ON c.challenge_id = a.challenge_id AND c.version = a.challenge_version
    WHERE a.id = ? AND s.mode = 'interview' AND c.delivery_context = 'interview'
      AND c.task_form = 'design' AND c.source_problem_id IS NOT NULL AND c.is_frozen = 1
      AND c.verification_required = 0 AND c.verification_basis = 'frozen_rubric'`).get(attemptId) as
    { challenge_id: string; version: number; source_problem_id: string; public_prompt: string } | undefined;
  if (!row || row.challenge_id !== `interview:design:${row.source_problem_id}`) return false;
  const targets = db.prepare(`SELECT o.capability_id FROM challenge_targets t
    JOIN learning_objectives o ON o.id = t.objective_id
    WHERE t.challenge_id = ? AND t.version = ?`).all(row.challenge_id, row.version) as { capability_id: string }[];
  if (targets.length !== 1 || targets[0]?.capability_id !== "design") return false;
  const history = getAttemptSubquestions(db, attemptId).filter(q => q.purpose === "response");
  if (!history.length || history.length >= PHASE_ORDER.length) return false;
  const separator = row.public_prompt.indexOf("\n\n");
  const rubric = { requirements: [] as string[], highLevel: [] as string[], deepDive: [] as string[], tradeOffs: [] as string[] };
  const criteria = db.prepare("SELECT criterion_id, description FROM challenge_criteria WHERE challenge_id = ? AND version = ? ORDER BY position")
    .all(row.challenge_id, row.version) as { criterion_id: string; description: string }[];
  for (const phase of PHASE_ORDER) {
    if (phase !== "complete") rubric[phase] = criteria.filter(c => c.criterion_id.startsWith(phase + "-")).map(c => c.description);
  }
  const problem = {
    title: separator < 0 ? row.public_prompt : row.public_prompt.slice(0, separator),
    description: separator < 0 ? "" : row.public_prompt.slice(separator + 2),
    tags: [], rubric,
  };
  const context = problem.title + "\n\n" + problem.description;
  const promptFor = (index: number) => {
    const p = getPhasePrompt({ problem, currentPhase: PHASE_ORDER[index]! });
    return p.prompt + (p.followUp ? "\n\n" + p.followUp : "");
  };
  return history.every((q, index) => q.response_text !== null && q.superseded_at === null &&
    q.question_chunking === "default" && q.context_text === context && q.prompt_text === promptFor(index)) &&
    prepared.context === context && prepared.prompt === promptFor(history.length);
}

function requireResponseDecompositionAllowed(db: Database.Database, attemptId: number, purpose: QuestionPurpose) {
  if (purpose !== "response") return;
  const row = db.prepare("SELECT s.mode FROM attempts a JOIN sessions s ON s.id = a.session_id WHERE a.id = ?").get(attemptId) as { mode: string } | undefined;
  if (row?.mode === "interview" || row?.mode === "mock") {
    throw new OperationError("COACHING_DEFERRED", "Teacher-led response decomposition is not allowed during interview or mock performance.");
  }
}

export function replaceAttemptSubquestion(
  db: Database.Database,
  attemptId: number,
  input: ReplaceAttemptSubquestionInput,
): AttemptSubquestion {
  return db.transaction(() => {
    const old = expectedPending(db, attemptId, input.seq);
    requireResponseDecompositionAllowed(db, attemptId, old.purpose);
    const prepared = prepareSubquestion(db, attemptId, input);
    db.prepare("UPDATE attempt_subquestions SET superseded_at = ? WHERE seq = ?")
      .run(new Date().toISOString(), old.seq);
    return insertPreparedSubquestion(db, attemptId, old.purpose, prepared);
  })();
}

export function answerAttemptSubquestion(
  db: Database.Database,
  attemptId: number,
  input: AnswerAttemptSubquestionInput,
): AttemptSubquestion {
  const response = nonempty(input.responseText, "Subquestion response");
  return db.transaction(() => {
    const question = expectedPending(db, attemptId, input.seq);
    if (input.followUpQuestion) requireResponseDecompositionAllowed(db, attemptId, question.purpose);
    db.prepare("UPDATE attempt_subquestions SET response_text = ?, answered_at = ? WHERE seq = ?")
      .run(response, new Date().toISOString(), question.seq);
    if (input.followUpQuestion) {
      const prepared = prepareSubquestion(db, attemptId, input.followUpQuestion);
      return insertPreparedSubquestion(db, attemptId, question.purpose, prepared);
    }
    return AttemptSubquestionSchema.parse(
      db.prepare("SELECT * FROM attempt_subquestions WHERE seq = ?").get(question.seq),
    );
  })();
}

export interface AdvanceAttemptSubquestionInput {
  expectedQuestionSeq: number;
  responseText: string;
  nextQuestion: OpenAttemptSubquestionInput;
}

/**
 * Persist a genuinely partial response and open its next required step atomically.
 * The original sequence is a bounded replay key in schema v24. An exact saved
 * response and immediate successor may be returned as a historical receipt;
 * the current presentation is always read separately. No mastery is inferred.
 * A general operation-ID ledger requires a separately reviewed migration.
 */
export function advanceAttemptSubquestion(
  db: Database.Database,
  attemptId: number,
  input: AdvanceAttemptSubquestionInput,
) {
  validateSeq(input.expectedQuestionSeq);
  nonempty(input.responseText, "Subquestion response");
  return db.transaction(() => {
    const purpose = activePurpose(db, attemptId);
    const attempt = AttemptSchema.parse(db.prepare("SELECT * FROM attempts WHERE id = ?").get(attemptId));
    const session = SessionSchema.parse(db.prepare("SELECT * FROM sessions WHERE id = ?").get(attempt.session_id));
    if (purpose !== "response" || session.mode === "interview" || session.mode === "mock") {
      throw new OperationError("COACHING_DEFERRED", "Stepwise coaching is unavailable during this performance or reconstruction.");
    }
    const history = getAttemptSubquestions(db, attemptId).filter((q) => q.purpose === "response");
    const sourceIndex = history.findIndex((q) => q.seq === input.expectedQuestionSeq);
    const source = history[sourceIndex];
    if (!source || source.superseded_at !== null) {
      throw new OperationError("STALE_QUESTION_SEQ", "The expected response question is no longer valid.", true);
    }
    if (source.question_chunking === "atomic" && input.nextQuestion.questionChunking !== "atomic") {
      throw new OperationError("INVALID_ARGUMENT", "An atomic step requires explicit next-step scope.");
    }
    const prepared = prepareSubquestion(db, attemptId, {
      ...input.nextQuestion,
      contextText: input.nextQuestion.contextText?.trim() ? input.nextQuestion.contextText : source.context_text,
    });
    const receipt = (opened: AttemptSubquestion, alreadyAdvanced: boolean) => ({
      operationReceipt: { answeredSeq: source.seq, openedSeq: opened.seq, openedPromptText: opened.prompt_text, alreadyAdvanced },
      presentation: getSessionQuestionPresentation(db, session.id),
    });
    if (source.response_text !== null) {
      const next = history[sourceIndex + 1];
      if (source.response_text === input.responseText && next &&
          next.prompt_text === prepared.prompt && next.context_text === prepared.context &&
          next.question_chunking === prepared.chunking && next.scope_criterion_id === prepared.scopeCriterionId &&
          next.scope_note === prepared.scopeNote) {
        return receipt(next, true);
      }
      throw new OperationError("STALE_QUESTION_SEQ", "The earlier question was already answered with a different transition.", true);
    }
    if (source.prompt_text === prepared.prompt && source.context_text === prepared.context) {
      throw new OperationError("STEP_CONFLICT", "Advance must open a distinct question; clarify ambiguity instead.");
    }
    const pending = pendingQuestion(db, attemptId);
    if (!pending || pending.seq !== source.seq) {
      throw new OperationError("STALE_QUESTION_SEQ", "The expected response question is not pending.", true);
    }
    const opened = answerAttemptSubquestion(db, attemptId, {
      seq: source.seq, responseText: input.responseText,
      followUpQuestion: { ...input.nextQuestion, contextText: prepared.context },
    });
    return receipt(opened, false);
  }).immediate();
}

/** Structural scope coverage, never semantic assessment or mastery. */
export function getIncompleteSplitCriterionIds(db: Database.Database, attemptId: number): string[] {
  const rows = getAttemptSubquestions(db, attemptId).filter((q) => q.purpose === "response" && q.superseded_at === null);
  if (!rows.some((q) => q.question_chunking === "atomic")) return [];
  const attempt = AttemptSchema.parse(db.prepare("SELECT * FROM attempts WHERE id = ?").get(attemptId));
  const required = db.prepare("SELECT criterion_id FROM challenge_criteria WHERE challenge_id = ? AND version = ? AND required = 1 ORDER BY position")
    .all(attempt.challenge_id, attempt.challenge_version) as Array<{ criterion_id: string }>;
  const attempted = new Set(rows.filter((q) => q.response_text !== null && q.scope_criterion_id !== null).map((q) => q.scope_criterion_id));
  return required.map((r) => r.criterion_id).filter((id) => !attempted.has(id));
}

/** A small display view. Never synthesize a question from a solution or old answers. */
export function getSessionQuestionPresentation(db: Database.Database, sessionId: number): QuestionPresentation {
  return db.transaction((): QuestionPresentation => {
    const row = db.prepare("SELECT * FROM sessions WHERE id = ?").get(sessionId);
    if (!row) throw new Error(`Session not found: ${sessionId}`);
    const session = SessionSchema.parse(row);
    if (session.active_attempt_id === null) return { kind: "not_waiting" };
    const attempt = AttemptSchema.parse(db.prepare("SELECT * FROM attempts WHERE id = ?").get(session.active_attempt_id));
    if (attempt.session_id !== sessionId) throw new Error("Session active attempt belongs to another session");
    const purpose = questionPurpose(session, attempt.submitted_at !== null);
    if (purpose === null) return { kind: "not_waiting" };
    const latest = db.prepare(`SELECT * FROM attempt_subquestions
      WHERE attempt_id = ? AND purpose = ? AND superseded_at IS NULL ORDER BY seq DESC LIMIT 1`)
      .get(attempt.id, purpose);
    if (!latest) return { kind: "needs_question", purpose };
    const question = AttemptSubquestionSchema.parse(latest);
    if (question.response_text !== null) return { kind: "answered", purpose, seq: question.seq };
    const orientation = purpose === "reconstruction"
      ? "We looked at this earlier. Try it from memory. If anything is still unclear, say so and we can go over it again."
      : "Here's the question.";
    return {
      kind: "question", purpose, seq: question.seq,
      questionChunking: question.question_chunking,
      scopeCriterionId: question.scope_criterion_id,
      scopeNote: question.scope_note,
      contextText: question.context_text,
      promptText: question.prompt_text,
      markdown: `${orientation}\n\n${question.context_text}\n\n${question.prompt_text}`,
    };
  })();
}
