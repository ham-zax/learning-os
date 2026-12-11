#!/usr/bin/env node

/**
 * CLI entry point for Learning OS.
 *
 * Commands:
 *   learning-os setup          Inspect installation and MCP configuration
 *   learning-os doctor         Check installation and store health
 *   learning-os status         Show evidence and pending work
 *   learning-os report         Write a private progress report
 *   learning-os study <tool>    Invoke the canonical learning operations
 *   learning-os repo <command>  Manage authorized pinned source
 *   learning-os profile        Manage learner profiles
 *   learning-os store          Inspect, back up, or restore a store
 *
 * Run learning-os --help for the complete operator command list.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { Command } from "commander";
import chalk from "chalk";

import type { createDatabase } from "./db/database.js";
import {
  backupLearnerStore,
  backupProfile,
  checkpointProfileDatabase,
  createProfile,
  getActiveProfile,
  getProfile,
  inspectLearnerStore,
  listProfiles,
  openProfileDatabase,
  restoreLearnerStore,
  restoreProfile,
  selectProfile,
} from "./profile/index.js";
import {
  resolveRuntimeConfig,
  resolveRuntimeDataDir,
  resolveRuntimeKnowledgeRoot,
} from "./runtime-config.js";
import {
  getGoalSummary,
  getTopicSummary,
  initializeTopic,
} from "./state.js";
import {
  startSession,
  prepareOrdinaryChallenge,
  endSession,
} from "./session/engine.js";
import { openJobHunterDb, getSkillGaps } from "./integrations/job-hunter.js";
import { openAiFeedsDb, getHighScoredPapers } from "./integrations/ai-feeds.js";
import {
  ingestFromSource,
  generateConceptFiles,
  syncGaps,
  syncSignals,
} from "./ingest/orchestrator.js";
import { getTodayMission, resolveTodayAvailableMinutes } from "./plan/today.js";
import { getDueObjectives } from "./scheduler/index.js";
import { searchConcepts, findRelatedConcepts } from "./knowledge/search.js";
import { exportToAnki } from "./sync/anki-export.js";
import { syncToObsidian } from "./sync/obsidian-sync.js";
import { createLLMClient } from "./llm/client.js";
import type { LLMClient } from "./llm/client.js";
import { startCodingDrill, submitCodingSolution, formatCodingResult } from "./interview/coding.js";
import {
  startDesignDrill,
  resumeDesignDrill,
  submitDesignResponse,
  assessDesignDrill,
  formatDesignResult,
} from "./interview/system-design.js";
import {
  getGoal,
  listGoals,
  getTopic,
  getConceptsByTopic,
  createTopic,
  listTopics,
  updateTopic,
  getGoalObjectives,
  setGoalObjective,
} from "./db/database.js";
import {
  completeSessionFeedback,
  finishSessionInteraction,
  openAttempt,
  recordExposure,
  submitAttempt,
} from "./kernel/foundation.js";
import {
  answerAttemptSubquestion,
  openAttemptSubquestion,
} from "./kernel/questions.js";

import {
  loadConcept,
  sectionText,
  extraSectionHeadings,
} from "./knowledge/loader.js";
import { generateGuidedDiscoverySequence } from "./session/modes/guided-discovery.js";
import {
  generateTeachBackSession,
  selectFeynmanFollowUp,
} from "./session/modes/teach-back.js";
import { generateRetrievalBatch } from "./session/modes/retrieval.js";

import type { ConceptMap, ConceptProposal, ConceptFile } from "./knowledge/types.js";
import { DeliveryContext, GoalImportance, GoalTargetReadiness } from "./db/types.js";
import { runOfflineOnboarding } from "./onboarding/cli.js";
import { getStudyContinuation } from "./study/continuation.js";
import {
  resolveConceptFile,
  resolveKnowledgeDir,
} from "./knowledge/resolve-concept-file.js";
import { inspectProfileHealth } from "./diagnostics.js";
import { serializeOperationError } from "./errors.js";
import { buildPublicToolCatalog } from "./mcp/catalog.js";
import {
  listRegisteredRepositories,
  registerRepository,
  removeRegisteredRepository,
  updateRepositoryRevision,
} from "./operations/repo-registry.js";
import { createLearningOsRuntime } from "./runtime.js";
import { registerOperatorCommands } from "./operator/commands.js";
import { readPackageVersion } from "./operator/setup.js";
import { registerProgressCommands } from "./progress-cli.js";

// ─── Config ──────────────────────────────────────────────────────────────────

const JOB_HUNTER_DB_PATH = resolve("../job-hunter/data/job_hunter.db");
const AI_FEEDS_DB_PATH = resolve("../ai-feeds/db/ai-feeds.sqlite");

interface TutorConfig {
  daily_minutes: number;
  knowledge_dir: string;
}

function loadConfig(): TutorConfig {
  try {
    const raw = readFileSync(resolve("./config.json"), "utf-8");
    return JSON.parse(raw) as TutorConfig;
  } catch {
    return { daily_minutes: 30, knowledge_dir: "./knowledge" };
  }
}

/** Create LLM client if configured, null otherwise. */
function tryCreateLLM(): LLMClient | null {
  try {
    const client = createLLMClient();
    return client.isConfigured() ? client : null;
  } catch {
    return null;
  }
}

// ─── Interactive helpers ─────────────────────────────────────────────────────

function createPrompt(): ReturnType<typeof createInterface> {
  return createInterface({ input: process.stdin, output: process.stdout });
}

function ask(rl: ReturnType<typeof createInterface>, question: string): Promise<string> {
  return new Promise((resolve) => {
    rl.question(question, (answer) => resolve(answer.trim()));
  });
}

function askYesNo(
  rl: ReturnType<typeof createInterface>,
  question: string,
): Promise<boolean> {
  return ask(rl, `${question} [y/N] `).then(
    (answer) => answer.toLowerCase() === "y" || answer.toLowerCase() === "yes",
  );
}

// ─── Display helpers ─────────────────────────────────────────────────────────

function header(text: string): void {
  console.log(chalk.bold.underline(`\n${text}\n`));
}

function info(text: string): void {
  console.log(chalk.dim(text));
}

function success(text: string): void {
  console.log(chalk.green(text));
}

function warn(text: string): void {
  console.log(chalk.yellow(text));
}

function error(text: string): void {
  console.error(chalk.red(text));
}

function cliDataDirOverride(localDataDir?: string): string | undefined {
  return localDataDir ?? program.opts<{ dataDir?: string }>().dataDir;
}

function cliReposConfigOverride(localReposConfig?: string): string | undefined {
  return localReposConfig ?? program.opts<{ reposConfig?: string }>().reposConfig;
}

function collectOption(value: string, previous: string[]): string[] {
  return [...previous, value];
}

function resolveCliDataDir(localDataDir?: string): string {
  return resolveRuntimeDataDir({ dataDir: cliDataDirOverride(localDataDir) });
}

function resolveCliKnowledgeRoot(): string {
  return resolveRuntimeKnowledgeRoot({
    fallbackKnowledgeRoot: resolveKnowledgeDir(loadConfig().knowledge_dir),
  });
}

function profileStoreOptions(localDataDir?: string) {
  return { dataDir: resolveCliDataDir(localDataDir) } as const;
}

function cliProfileOverride(): string | undefined {
  return program.opts<{ profile?: string }>().profile;
}

function openCliDatabase(): ReturnType<typeof createDatabase> {
  return openProfileDatabase(cliProfileOverride(), profileStoreOptions());
}

async function withCliDatabase(
  action: (db: ReturnType<typeof createDatabase>) => Promise<void> | void,
): Promise<void> {
  let db: ReturnType<typeof createDatabase> | undefined;
  try {
    db = openCliDatabase();
    await action(db);
  } catch (err) {
    error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  } finally {
    db?.close();
  }
}

// ─── Topic auto-detection ────────────────────────────────────────────────────

function topicExists(db: ReturnType<typeof createDatabase>, topicId: string): boolean {
  const topic = getTopic(db, topicId);
  return topic !== undefined;
}

function topicHasConcepts(db: ReturnType<typeof createDatabase>, topicId: string): boolean {
  const concepts = getConceptsByTopic(db, topicId);
  return concepts.length > 0;
}

// ─── Concept map display ─────────────────────────────────────────────────────

function displayConceptMap(concepts: ConceptProposal[]): void {
  header("Proposed Concept Map");
  for (let i = 0; i < concepts.length; i++) {
    const c = concepts[i];
    const diffBar = "=".repeat(c.difficulty) + ".".repeat(5 - c.difficulty);
    console.log(
      `  ${chalk.bold(`${i + 1}.`)} ${c.title} ${chalk.dim(`[${diffBar}] ${c.estimatedMinutes}min`)}`,
    );
    if (c.prerequisites.length > 0) {
      console.log(chalk.dim(`     prereqs: ${c.prerequisites.join(", ")}`));
    }
  }
  console.log();
}

// ─── Concept file resolution ─────────────────────────────────────────────────

/** Load a concept's markdown, or null if it is missing or unparseable. */
function tryLoadConceptFile(
  knowledgeDir: string,
  topicId: string,
  conceptId: string,
  storedPath?: string | null,
): ConceptFile | null {
  let filePath: string | null;
  try {
    filePath = resolveConceptFile(knowledgeDir, topicId, conceptId, storedPath);
  } catch {
    warn(`Concept path for ${conceptId} is unsafe or invalid; using metadata only.`);
    return null;
  }
  if (!filePath) return null;
  try {
    return loadConcept(filePath);
  } catch {
    warn(`Concept material for ${conceptId} is invalid; using metadata only.`);
    return null;
  }
}

/** Print a titled block of markdown, indented, skipping empty content. */
function reveal(label: string, content: string): void {
  if (!content.trim()) return;
  console.log(chalk.bold.cyan(`\n  ── ${label} ──\n`));
  for (const line of content.split("\n")) {
    console.log(line ? `  ${line}` : "");
  }
}

type MaterialRevealRecorder = (sourceRef: string, content: string) => void;

function revealWithExposure(
  label: string,
  content: string,
  sourceRef: string,
  recordMaterialExposure: MaterialRevealRecorder,
): void {
  if (!content.trim()) return;
  recordMaterialExposure(sourceRef, content);
  reveal(label, content);
}

/** Reveal any sections the typed fields don't claim (Common Patterns, References…). */
function revealExtraSections(
  file: ConceptFile,
  recordMaterialExposure: MaterialRevealRecorder,
): void {
  for (const heading of extraSectionHeadings(file)) {
    const content = file.sections[heading] ?? "";
    if (!content.trim()) continue;
    recordMaterialExposure(`section:${heading}`, content);
    reveal(heading, content);
  }
}

function challengeReferenceMaterial(file: ConceptFile | null): string[] {
  if (!file) return [];
  return [file.summary, ...file.keyPoints, file.deepDive].filter(
    (item) => item.trim().length > 0,
  );
}

// ─── Mode presenters ─────────────────────────────────────────────────────────

/**
 * Present guided-discovery material before the frozen restatement response.
 * Every material reveal is recorded before it is shown.
 */
async function presentGuidedDiscoveryAcquisition(
  rl: ReturnType<typeof createInterface>,
  file: ConceptFile | null,
  recordMaterialExposure: MaterialRevealRecorder,
): Promise<void> {
  if (!file) {
    await ask(rl, chalk.dim("\n  Press Enter when ready to answer..."));
    return;
  }

  const sequence = generateGuidedDiscoverySequence(file);

  for (const step of sequence.steps) {
    if (step.type === "question") {
      await ask(rl, chalk.yellow(`\n  ${step.content.replace(/\*\*/g, "")}\n  > `));
      continue;
    }

    const label =
      step.section === "keyPoints"
        ? "Key Points"
        : step.section === "deepDive"
          ? "Deep Dive"
          : "Summary";
    revealWithExposure(
      label,
      sectionText(file, step.section ?? ""),
      `section:${step.section ?? "material"}`,
      recordMaterialExposure,
    );
  }

  revealWithExposure(
    "Gotchas",
    sectionText(file, "misconceptions"),
    "section:misconceptions",
    recordMaterialExposure,
  );
  revealExtraSections(file, recordMaterialExposure);
}

function revealTeachBackReference(
  file: ConceptFile | null,
  recordMaterialExposure: MaterialRevealRecorder,
): void {
  if (!file) return;
  revealWithExposure("Summary", sectionText(file, "summary"), "section:summary", recordMaterialExposure);
  revealWithExposure(
    "Key Points",
    sectionText(file, "keyPoints"),
    "section:keyPoints",
    recordMaterialExposure,
  );
  revealWithExposure(
    "Deep Dive",
    sectionText(file, "deepDive"),
    "section:deepDive",
    recordMaterialExposure,
  );
  revealWithExposure(
    "Gotchas",
    sectionText(file, "misconceptions"),
    "section:misconceptions",
    recordMaterialExposure,
  );
}

function revealRetrievalReference(
  file: ConceptFile | null,
  recordMaterialExposure: MaterialRevealRecorder,
): void {
  if (!file) return;
  revealWithExposure("Summary", sectionText(file, "summary"), "section:summary", recordMaterialExposure);
  revealWithExposure(
    "Key Points",
    sectionText(file, "keyPoints"),
    "section:keyPoints",
    recordMaterialExposure,
  );
  revealWithExposure(
    "Gotchas",
    sectionText(file, "misconceptions"),
    "section:misconceptions",
    recordMaterialExposure,
  );
}

// ─── Session delivery context ────────────────────────────────────────────────

function parseSessionDeliveryContext(value: string): DeliveryContext {
  if (value === "learn" || value === "practice" || value === "review") return value;
  throw new Error(
    `Unknown session delivery context "${value}". Use learn, practice, or review.`,
  );
}

async function runSession(
  db: ReturnType<typeof createDatabase>,
  topicId: string,
  mode: DeliveryContext = "learn",
): Promise<void> {
  const sessionState = startSession(db, { topicId, mode });

  if (sessionState.concepts.length === 0) {
    warn("No concepts available for this session.");
    return;
  }

  const rl = createPrompt();
  try {
    console.log(
      chalk.bold(`\nSession started — ${mode} context, ${sessionState.concepts.length} concepts\n`),
    );

    const knowledgeDir = resolveCliKnowledgeRoot();
    let missingFiles = 0;

    for (const concept of sessionState.concepts) {
      console.log(chalk.bold.underline(`\nConcept: ${concept.title}`));
      console.log(chalk.dim(`  Difficulty: ${concept.difficulty}/5`));

      const file = tryLoadConceptFile(knowledgeDir, topicId, concept.id, concept.file_path);
      if (!file) missingFiles++;

      let surfaceId: string;
      let prompt: string;

      if (mode === "learn") {
        const sequence = file ? generateGuidedDiscoverySequence(file) : null;
        surfaceId = sequence?.surfaceId ?? "restatement";
        prompt =
          sequence?.assessmentPrompt ??
          `Explain **${concept.title}** in your own words as if teaching someone new to it.`;
      } else if (mode === "practice") {
        const teachBack = file ? generateTeachBackSession(file) : null;
        surfaceId = teachBack?.surfaceId ?? "teach-back";
        prompt =
          teachBack?.openingPrompt ??
          `Explain **${concept.title}** to me like I'm new to this topic. Focus on the mechanism and intuition.`;
      } else if (mode === "review") {
        const question = file ? generateRetrievalBatch([file], 1).questions[0] : undefined;
        surfaceId = question?.surfaceId ?? "general-explanation";
        prompt =
          question?.question ??
          `Explain the key ideas behind **${concept.title}** in your own words.`;
      } else {
        throw new Error(`Delivery context ${mode} is not supported by ordinary sessions.`);
      }

      const prepared = prepareOrdinaryChallenge(db, concept, mode, {
        surfaceId,
        prompt,
        referenceMaterial: challengeReferenceMaterial(file),
      });
      const opened = openAttempt(
        db,
        prepared.challenge.id,
        prepared.challenge.version,
        sessionState.sessionId,
      );

      const recordLearnExposure: MaterialRevealRecorder = (sourceRef, content) => {
        recordExposure(db, sessionState.sessionId, {
          attemptId: opened.attempt.id,
          objectiveIds: [prepared.objectiveId],
          exposureType: "explanation_shown",
          sourceRef,
          teachingMaterial: { content, format: "markdown" },
        });
      };
      const recordPostResponseExposure: MaterialRevealRecorder = (sourceRef, content) => {
        recordExposure(db, sessionState.sessionId, {
          attemptId: opened.attempt.id,
          objectiveIds: [prepared.objectiveId],
          exposureType: "answer_revealed",
          sourceRef,
          teachingMaterial: { content, format: "markdown" },
        });
      };

      if (mode === "learn") {
        console.log(
          chalk.dim(`  Prerequisites: ${concept.prerequisites.join(", ") || "none"}`),
        );
        await presentGuidedDiscoveryAcquisition(rl, file, recordLearnExposure);
      }

      const response = await ask(
        rl,
        chalk.yellow(`\n  ${opened.challenge.publicPrompt.replace(/\*\*/g, "")}\n  > `),
      );

      const followUp = mode === "practice" ? selectFeynmanFollowUp(response, file) : null;
      if (followUp) {
        const openingSubq = openAttemptSubquestion(db, opened.attempt.id, {
          promptText: opened.challenge.publicPrompt,
        });
        const followUpSubq = answerAttemptSubquestion(db, opened.attempt.id, {
          seq: openingSubq.seq,
          responseText: response,
          followUpQuestion: { promptText: followUp.prompt },
        });
        const clarification = await ask(
          rl,
          chalk.cyan(
            `\n  [Feynman probe] ${followUp.prompt}\n  (press Enter to keep your initial answer)\n  > `,
          ),
        );
        const clarificationText = clarification.trim();
        answerAttemptSubquestion(db, opened.attempt.id, {
          seq: followUpSubq.seq,
          responseText: clarificationText || "(kept initial explanation)",
        });
        submitAttempt(db, opened.attempt.id, {
          responseText: clarificationText ? `${response}\n\n${clarificationText}` : response,
        });
      } else {
        submitAttempt(db, opened.attempt.id, { responseText: response });
      }

      if (mode === "practice") {
        revealTeachBackReference(file, recordPostResponseExposure);
      } else if (mode === "review") {
        revealRetrievalReference(file, recordPostResponseExposure);
      }

      info("  Response submitted. Assessment pending; no trusted evaluator is configured in this CLI.");
    }

    const summary = endSession(db, sessionState.sessionId, sessionState.topicId);

    header("Session Complete");
    if (missingFiles > 0) {
      warn(
        `  ${missingFiles} of ${sessionState.concepts.length} concept(s) had no markdown file — ` +
          `those used a generic explanation prompt.`,
      );
    }
    console.log(`  Challenges attempted: ${summary.challengesAttempted}`);
    console.log(`  Submitted attempts: ${summary.submittedAttempts}`);
    console.log(`  Assessed attempts: ${summary.assessedAttempts}`);
    console.log(`  Awaiting assessment: ${summary.pendingAssessmentAttempts}`);
    console.log(`  Wall elapsed: ${Math.floor(summary.duration / 60)}m ${summary.duration % 60}s (not active study time)`);
  } finally {
    rl.close();
  }
}

// ─── Ingestion mode ──────────────────────────────────────────────────────────

async function runIngestion(
  db: ReturnType<typeof createDatabase>,
  topicId: string,
  sourceType: "job-hunter" | "ai-feeds" | "manual",
  manualMaterial?: string,
): Promise<void> {
  const rl = createPrompt();
  try {
    // Ensure topic exists
    if (!topicExists(db, topicId)) {
      const topicName = topicId.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
      createTopic(db, { id: topicId, name: topicName });
      success(`Created topic: ${topicName}`);
    }

    let material = manualMaterial;

    if (sourceType === "manual" && !material) {
      console.log(chalk.dim("Enter concept material (one concept per line). Type END on a blank line to finish:\n"));
      const lines: string[] = [];
      let line: string;
      while ((line = await ask(rl, "")) !== "END") {
        lines.push(line);
      }
      material = lines.join("\n");
    }

    info(`\nIngesting from ${sourceType}...`);

    const result = await ingestFromSource({
      topic: topicId,
      source: { type: sourceType, data: material },
      jobHunterDbPath: JOB_HUNTER_DB_PATH,
      aiFeedsDbPath: AI_FEEDS_DB_PATH,
      manualMaterial: material,
    });

    if (result.validationErrors.length > 0) {
      for (const err of result.validationErrors) {
        error(`  Validation: ${err}`);
      }
    }

    if (result.concepts.length === 0) {
      warn("No concepts proposed from this source.");
      return;
    }

    displayConceptMap(result.concepts);

    const approved = await askYesNo(rl, "Approve this concept map?");
    if (!approved) {
      warn("Ingestion cancelled.");
      return;
    }

    info("\nGenerating concept files...");

    const conceptMap: ConceptMap = {
      topic: topicId,
      description: result.description,
      concepts: result.concepts,
    };

    // Use LLM enrichment if available
    const llm = tryCreateLLM();
    if (llm) {
      info("LLM enrichment enabled — generating rich content...");
    }

    const outputKnowledgeDir = resolveRuntimeKnowledgeRoot({ fallbackKnowledgeRoot: loadConfig().knowledge_dir });
    const files = await generateConceptFiles(db, topicId, conceptMap, outputKnowledgeDir, llm);
    success(`Generated ${files.length} concept file(s).`);

    for (const f of files) {
      console.log(chalk.dim(`  ${f}`));
    }

    console.log();
  } finally {
    rl.close();
  }
}

// ─── Interview drills ────────────────────────────────────────────────────────

async function runCodingDrill(
  db: ReturnType<typeof createDatabase>,
  conceptId: string,
  difficulty?: number,
): Promise<void> {
  try {
    const state = startCodingDrill(db, { conceptId, difficulty });
    const { problem } = state;

    header(`Coding Problem: ${problem.title}`);
    console.log(`Difficulty: ${problem.difficulty}/5`);
    console.log(`Tags: ${problem.tags.join(", ") || "none"}`);
    console.log(`Time limit: ${Math.round(state.timeLimitMs / 60000)} minutes`);
    console.log();
    console.log(problem.description);
    console.log();

    if (problem.testCases.length > 0) {
      info("Descriptive scenarios (not executable verification):");
      for (const tc of problem.testCases) {
        console.log(chalk.dim(`  Input:  ${tc.input}`));
        console.log(chalk.dim(`  Output: ${tc.expectedOutput}`));
      }
      console.log();
    }

    warn("Submit your solution (type END on a blank line to finish):\n");

    const rl = createPrompt();
    const lines: string[] = [];
    try {
      let line: string;
      while ((line = await ask(rl, "")) !== "END") {
        lines.push(line);
      }
    } finally {
      rl.close();
    }

    const code = lines.join("\n");
    if (!code.trim()) {
      warn("Empty submission — leaving the opened attempt unsubmitted.");
      return;
    }

    const llm = tryCreateLLM();
    info("\nSubmitting attempt; deterministic verification is separate from qualitative review.");
    const result = await submitCodingSolution(llm, db, state, code);
    const formattedResult = formatCodingResult(result);

    if (result.verificationOutput || result.qualitativeFeedback) {
      recordExposure(db, state.sessionId, {
        objectiveIds: [result.objectiveId],
        attemptId: result.attemptId,
        exposureType: "corrective_feedback_shown",
        sourceRef: "coding-post-submission-feedback",
        teachingMaterial: { content: formattedResult, format: "text" },
      });
      if (result.qualitativeFeedback?.optimalSolution) {
        recordExposure(db, state.sessionId, {
          objectiveIds: [result.objectiveId],
          attemptId: result.attemptId,
          exposureType: "solution_walkthrough",
          sourceRef: "coding-suggested-approach",
          teachingMaterial: {
            content: result.qualitativeFeedback.optimalSolution,
            format: "text",
          },
        });
      }
    }

    console.log(formattedResult);
    if (result.assessmentStatus === "recorded") {
      completeSessionFeedback(db, state.sessionId);
    } else {
      finishSessionInteraction(db, state.sessionId);
    }
  } catch (err) {
    error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}

async function runDesignDrill(
  db: ReturnType<typeof createDatabase>,
  conceptId: string,
  difficulty?: number,
  resumeAttemptId?: number,
): Promise<void> {
  try {
    const state = resumeAttemptId === undefined
      ? startDesignDrill(db, { conceptId, difficulty })
      : resumeDesignDrill(db, resumeAttemptId);
    const rl = createPrompt();
    let currentState = state;
    try {
      header(`System Design: ${state.problem.title}`);
      console.log(`Difficulty: ${state.problem.difficulty}/5`);
      console.log(`Tags: ${state.problem.tags.join(", ") || "none"}`);
      console.log();
      console.log(state.problem.description);
      console.log();

      // The standalone CLI has no configured interviewer model. It presents
      // the open task and commits one complete response; agent teachers use
      // advance_step/design_probe for adaptive performance follow-ups.
      while (!currentState.submitted) {
        const question = currentState.pendingQuestion;
        if (!question) throw new Error("Resume the pending design interview question with an agent teacher.");
        console.log(chalk.bold.underline("\nDesign interview"));
        console.log(question.question);
        console.log();

        warn("Enter your response (type END on a blank line to finish):\n");
        const lines: string[] = [];
        let line: string;
        while ((line = await ask(rl, "")) !== "END") {
          lines.push(line);
        }

        const response = lines.join("\n");
        currentState = submitDesignResponse(db, currentState, response);
        success("  Performance response recorded.");
      }
    } finally {
      rl.close();
    }

    const llm = tryCreateLLM();
    info("\nAttempt submitted; assessing the frozen rubric when a trusted evaluator is available.");
    const result = await assessDesignDrill(llm, db, currentState);
    const formattedResult = formatDesignResult(result);
    if (result.assessmentStatus === "recorded" && (result.criteria.length > 0 || result.feedback)) {
      recordExposure(db, currentState.sessionId, {
        objectiveIds: [result.objectiveId],
        attemptId: result.attemptId,
        exposureType: "corrective_feedback_shown",
        sourceRef: "system-design-rubric-feedback",
        teachingMaterial: { content: formattedResult, format: "text" },
      });
    }
    console.log(formattedResult);
    if (result.assessmentStatus === "recorded") {
      completeSessionFeedback(db, currentState.sessionId);
    } else {
      finishSessionInteraction(db, currentState.sessionId);
    }
  } catch (err) {
    error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}

// ─── Commands ────────────────────────────────────────────────────────────────

const program = new Command();

program
  .name("learning-os")
  .description("Learning OS for local study, interview practice, and MCP operation")
  .version(readPackageVersion())
  .option("--profile <id>", "Use a learner profile for this command")
  .option(
    "--data-dir <path>",
    "Explicit learner data directory (overrides LEARNING_OS_DATA_DIR and the user data directory)",
  )
  .option(
    "--repos-config <path>",
    "Explicit registered repositories config JSON path (overrides LEARNING_OS_REPOS_CONFIG)",
  );

registerOperatorCommands(program, () => resolveKnowledgeDir(loadConfig().knowledge_dir));
registerProgressCommands(program);

const profileCommand = program.command("profile").description("Manage learner profiles");

profileCommand
  .command("doctor")
  .description("Read-only database integrity and runtime diagnostics")
  .argument("[id]", "Profile ID (defaults to selected profile)")
  .action((id?: string) => {
    try {
      const health = inspectProfileHealth(id ?? cliProfileOverride(), profileStoreOptions());
      console.log(JSON.stringify(health, null, 2));
      if (!health.healthy) process.exitCode = 1;
    } catch (err) {
      error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  });

profileCommand
  .command("backup")
  .description("Create a consistent, private learner-state snapshot")
  .argument("<destination>", "New snapshot directory; never overwrites an existing destination")
  .argument("[id]", "Profile ID (defaults to selected profile)")
  .action(async (destination: string, id?: string) => {
    try {
      const snapshot = await backupProfile(destination, id ?? cliProfileOverride(), profileStoreOptions());
      success(`Backed up profile ${snapshot.manifest.profile.id} to ${snapshot.snapshotDir}.`);
    } catch (err) {
      error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  });

profileCommand
  .command("restore")
  .description("Validate and restore a snapshot into a new, unselected profile")
  .argument("<snapshot>", "Snapshot directory")
  .requiredOption("--id <id>", "New profile ID")
  .requiredOption("--name <name>", "Display name for the restored profile")
  .action((snapshot: string, opts: { id: string; name: string }) => {
    try {
      const profile = restoreProfile(snapshot, { id: opts.id, displayName: opts.name }, profileStoreOptions());
      success(`Restored profile ${profile.id}. Select it explicitly with profile use ${profile.id}.`);
    } catch (err) {
      error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  });

profileCommand
  .command("create")
  .description("Create and select a fresh learner profile")
  .argument("<name>", "Learner-facing display name")
  .option("--id <id>", "Filesystem-safe profile ID (derived from name by default)")
  .option("-d, --description <text>", "Short profile label or description")
  .action((name: string, opts: { id?: string; description?: string }) => {
    try {
      const profile = createProfile(
        { displayName: name, id: opts.id, description: opts.description },
        profileStoreOptions(),
      );
      selectProfile(profile.id, profileStoreOptions());
      success(`Created and selected profile ${profile.id} (${profile.displayName}).`);
    } catch (err) {
      error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  });

profileCommand
  .command("list")
  .description("List local learner profiles")
  .action(() => {
    try {
      const profiles = listProfiles(profileStoreOptions());
      const active = getActiveProfile(profileStoreOptions());
      if (profiles.length === 0) {
        warn("No learner profiles exist yet. Create one with `learning-os profile create <name>`.");
        return;
      }
      header("Learner Profiles");
      for (const profile of profiles) {
        const marker = profile.id === active?.id ? "*" : " ";
        console.log(`${marker} ${profile.id.padEnd(20)} ${profile.displayName}`);
      }
    } catch (err) {
      error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  });

profileCommand
  .command("use")
  .description("Select the learner profile used by ordinary learning commands")
  .argument("<id>", "Profile ID")
  .action((id: string) => {
    try {
      const profile = selectProfile(id, profileStoreOptions());
      success(`Selected profile ${profile.id} (${profile.displayName}).`);
    } catch (err) {
      error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  });

profileCommand
  .command("show")
  .description("Show the selected learner profile")
  .argument("[id]", "Profile ID (defaults to selected profile)")
  .action((id?: string) => {
    try {
      const requestedId = id ?? cliProfileOverride();
      const profile = requestedId
        ? getProfile(requestedId, profileStoreOptions())
        : getActiveProfile(profileStoreOptions());
      if (!profile) {
        throw new Error(
          requestedId
            ? `Profile not found: ${requestedId}`
            : "No learner profile is selected.",
        );
      }
      header("Learner Profile");
      console.log(`  ID:          ${profile.id}`);
      console.log(`  Name:        ${profile.displayName}`);
      console.log(`  Created:     ${profile.createdAt}`);
      console.log(`  Description: ${profile.description ?? "(none)"}`);
    } catch (err) {
      error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  });

profileCommand
  .command("checkpoint")
  .description("Checkpoint a learner database before committing it to Git")
  .argument("[id]", "Profile ID (defaults to selected profile)")
  .action((id?: string) => {
    try {
      const checkpoint = checkpointProfileDatabase(
        id ?? cliProfileOverride(),
        profileStoreOptions(),
      );
      success(`Checkpointed profile ${checkpoint.profile.id}.`);
      console.log(`  Database: ${checkpoint.databasePath}`);
      console.log(`  Integrity: ${checkpoint.integrity}`);
      console.log(`  WAL frames checkpointed: ${checkpoint.walFramesCheckpointed}`);
      console.log(`  WAL frames remaining: ${checkpoint.walFramesRemaining}`);
    } catch (err) {
      error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  });

const storeCommand = program
  .command("store")
  .description("Inspect, back up, and restore an authoritative learner data store");

storeCommand
  .command("info")
  .description("Show resolved runtime configuration, store ownership, profiles, and journal state")
  .option("--json", "Emit machine-readable JSON")
  .action((opts: { json?: boolean }) => {
    try {
      const runtime = resolveRuntimeConfig({
        dataDir: cliDataDirOverride(),
        fallbackKnowledgeRoot: resolveKnowledgeDir(loadConfig().knowledge_dir),
      });
      const store = inspectLearnerStore({ dataDir: runtime.dataDir });
      const payload = { runtime, store };
      if (opts.json) {
        console.log(JSON.stringify(payload, null, 2));
        return;
      }
      header("Learner Store");
      console.log(`  Data dir:       ${runtime.dataDir} (${runtime.dataDirSource})`);
      console.log(`  Knowledge root: ${runtime.knowledgeRoot} (${runtime.knowledgeRootSource})`);
      console.log(`  Default XDG:    ${runtime.defaultUserDataDir}`);
      console.log(`  Inside Git:     ${store.insideGitRepo ? "yes (prefer external LEARNING_OS_DATA_DIR for personal state)" : "no"}`);
      console.log(`  Active profile: ${store.activeProfileId ?? "(none)"}`);
      console.log(`  Profiles:       ${store.profiles.length}`);
      console.log(`  Missing DBs:    ${store.profiles.filter(profile => !profile.databasePresent).length}`);
      console.log(`  Unregistered:   ${store.unregisteredProfileDirectories.length}`);
      console.log(
        `  Journal:        ${store.operationJournal.present ? `present (pending ops: ${store.operationJournal.pendingOperationCount}, active bindings: ${store.operationJournal.activeBindingCount})` : "none"}`,
      );
      console.log(`  Journal lock:   ${store.operationJournal.locked ? "present" : "none"}`);
    } catch (err) {
      error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  });

storeCommand
  .command("backup")
  .description("Create a coordinated snapshot of registry, all profile databases, and operation journal")
  .argument("<destination>", "New snapshot directory; never overwrites an existing destination")
  .action(async (destination: string) => {
    try {
      const snapshot = await backupLearnerStore(destination, profileStoreOptions());
      success(
        `Backed up learner store (${snapshot.manifest.profiles.length} profile(s), journal=${snapshot.manifest.operationJournal.present ? "included" : "none"}) to ${snapshot.snapshotDir}.`,
      );
    } catch (err) {
      error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  });

storeCommand
  .command("restore")
  .description("Validate and restore a coordinated store snapshot into a fresh, empty target data directory")
  .argument("<snapshot>", "Coordinated store snapshot directory")
  .argument("<target-data-dir>", "New or empty target learner data directory")
  .action((snapshot: string, targetDataDir: string) => {
    try {
      const restored = restoreLearnerStore(snapshot, targetDataDir);
      success(
        `Restored ${restored.restoredProfiles.length} profile(s) to ${restored.targetDataDir} (active=${restored.activeProfileId ?? "none"}, journal=${restored.journalRestored ? "restored" : "none"}).`,
      );
    } catch (err) {
      error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  });

program
  .command("onboard")
  .description("Run structured offline onboarding and create a profile only after confirmation")
  .option(
    "--data-dir <path>",
    "Explicit learner data directory (overrides LEARNING_OS_DATA_DIR and the user data directory)",
  )
  .action(async (opts: { dataDir?: string }) => {
    try {
      await runOfflineOnboarding({
        dataDir: resolveCliDataDir(opts.dataDir),
        knowledgeRoot: resolveCliKnowledgeRoot(),
      });
    } catch (err) {
      error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  });

program
  .command("continue")
  .description("Resume unfinished work or select the next study action")
  .argument("<goal>", "Goal/topic ID")
  .option("-m, --minutes <n>", "Remaining active-study minutes")
  .option("--one-episode", "Select one useful episode without assuming available minutes")
  .option("--context <context>", "Override the main delivery context")
  .option("--transfer-context <context>", "Override the transfer delivery context")
  .option(
    "--retest <weakness-key>",
    "Make a resolved weakness eligible for retest (repeatable)",
    (value: string, previous: string[]) => [...previous, value],
    [] as string[],
  )
  .option("--json", "Emit one machine-readable JSON value")
  .action(
    (
      goal: string,
      opts: {
        minutes?: string;
        oneEpisode?: boolean;
        context?: string;
        transferContext?: string;
        retest: string[];
        json?: boolean;
      },
    ) =>
      withCliDatabase((db) => {
        const availableMinutes = opts.minutes === undefined
          ? undefined
          : Number(opts.minutes);
        if (
          availableMinutes !== undefined &&
          (!Number.isInteger(availableMinutes) || availableMinutes <= 0)
        ) {
          throw new Error("Available minutes must be a positive integer");
        }
        const mainDeliveryContext = opts.context === undefined
          ? undefined
          : DeliveryContext.parse(opts.context);
        const transferDeliveryContext = opts.transferContext === undefined
          ? undefined
          : DeliveryContext.parse(opts.transferContext);
        const continuation = getStudyContinuation(db, {
          goalId: goal,
          now: new Date().toISOString(),
          availableMinutes,
          oneEpisode: opts.oneEpisode,
          retestEligibleWeaknessKeys: opts.retest,
          mainDeliveryContext,
          transferDeliveryContext,
        });

        if (opts.json) {
          console.log(JSON.stringify(continuation));
          return;
        }

        switch (continuation.kind) {
          case "resume": {
            header("Resume Study");
            console.log(`  Session: ${continuation.commitment.sessionId}`);
            console.log(`  Phase: ${continuation.commitment.phase}`);
            console.log(`  Pending action: ${continuation.commitment.pendingAction}`);
            if (continuation.presentation.kind === "question") {
              console.log(`  Prompt: ${continuation.presentation.promptText}`);
            }
            if (continuation.additionalResumableSessionIds.length > 0) {
              console.log(
                `  Other open sessions: ${continuation.additionalResumableSessionIds.join(", ")}`,
              );
            }
            break;
          }
          case "needs_budget": {
            warn("Remaining active-study minutes are unknown.");
            if (continuation.suggestedMinutes !== null) {
              info(
                `Configured daily suggestion: ${continuation.suggestedMinutes} minutes ` +
                  "(not assumed remaining).",
              );
            }
            console.log(`Run: learning-os continue ${goal} --minutes <n> or --one-episode`);
            break;
          }
          case "recommend": {
            header("Recommended Next Action");
            console.log(
              `  ${continuation.item.kind.toUpperCase()} ` +
                `${continuation.mission.availableMinutes === null ? "one episode" : `${continuation.item.minutes}m`}  ${continuation.item.objectiveId}`,
            );
            console.log(`  ${continuation.item.reason}`);
            info("No attempt has been opened; accept the recommendation before starting it.");
            break;
          }
          case "no_action": {
            if (continuation.mission.deferredPracticalObjectiveIds.length > 0) {
              info("Practical objectives are deferred by your conversation-only choice; their goal requirements remain open.");
            } else if (continuation.mission.blocked.length > 0) {
              warn("No action is available because goal work is prerequisite-blocked.");
            } else {
              success("No goal work is currently actionable.");
            }
            break;
          }
        }
      }),
  );

// tutor <topic> — auto-detect mode
program
  .argument("<topic>", "Topic to study (auto-detects session vs ingestion)")
  .option(
    "-m, --mode <mode>",
    "Session delivery context: learn, practice, or review",
    "learn",
  )
  .action(async (topic: string, opts: { mode: string }) =>
    withCliDatabase(async (db) => {
      const topicId = topic.toLowerCase().replace(/\s+/g, "-");

      if (topicExists(db, topicId) && topicHasConcepts(db, topicId)) {
        const mode = parseSessionDeliveryContext(opts.mode);
        await runSession(db, topicId, mode);
      } else {
        // Ingestion mode
        warn(`Topic "${topicId}" has no concepts yet. Entering ingestion mode.\n`);
        await runIngestion(db, topicId, "manual");
        // After ingestion, start a session
        if (topicHasConcepts(db, topicId)) {
          await runSession(db, topicId, "learn");
        }
      }
    }),
  );

// tutor ingest <topic>
program
  .command("ingest")
  .description("Run ingestion pipeline for a topic")
  .argument("<topic>", "Topic to ingest concepts for")
  .option("-f, --from <source>", "Source: job-hunter, ai-feeds, manual", "manual")
  .option("--material <text>", "Raw material text (for manual source)")
  .action(
    async (
      topic: string,
      opts: { from: string; material?: string },
    ) =>
      withCliDatabase(async (db) => {
        const topicId = topic.toLowerCase().replace(/\s+/g, "-");
        const sourceType = opts.from as "job-hunter" | "ai-feeds" | "manual";
        await runIngestion(db, topicId, sourceType, opts.material);
      }),
  );

// tutor init <topic> <manifest-path>
program
  .command("init")
  .description("Initialize a topic from a manifest JSON file")
  .argument("<topic>", "Topic ID (e.g., kubernetes)")
  .argument("<manifest-path>", "Path to manifest JSON file")
  .action(async (topicArg: string, manifestPath: string) =>
    withCliDatabase((db) => {
      const topicId = topicArg.toLowerCase().replace(/\s+/g, "-");
      const resolvedPath = resolve(manifestPath);
      initializeTopic(db, topicId, resolvedPath);
      const topicRow = getTopic(db, topicId);
      const concepts = getConceptsByTopic(db, topicId);
      success(
        `Initialized topic "${topicRow?.name ?? topicId}" with ${concepts.length} concept(s).`,
      );
    }),
  );

// tutor gaps
program
  .command("gaps")
  .description("Show skill gaps from job-hunter")
  .option("-j, --job-id <id>", "Scope to a specific job listing")
  .option("-n, --top <n>", "Show top N gaps", "20")
  .action(async (opts: { jobId?: string; top: string }) =>
    withCliDatabase(() => {
      let jhDb: ReturnType<typeof openJobHunterDb>;
      try {
        jhDb = openJobHunterDb(JOB_HUNTER_DB_PATH);
      } catch {
        error(`Could not open job-hunter DB at ${JOB_HUNTER_DB_PATH}`);
        process.exitCode = 1;
        return;
      }

      const gaps = getSkillGaps(jhDb, opts.jobId);
      jhDb.close();

      if (gaps.length === 0) {
        warn("No skill gaps found.");
        return;
      }

      const topN = parseInt(opts.top, 10) || 20;
      const displayed = gaps.slice(0, topN);

      header("Skill Gaps");
      console.log(
        chalk.bold(
          "  " +
            "Skill".padEnd(30) +
            "Frequency".padEnd(12) +
            "Resources",
        ),
      );
      console.log("  " + "-".repeat(60));

      for (const gap of displayed) {
        console.log(
          `  ${gap.skill.padEnd(30)}${String(gap.frequency).padEnd(12)}${gap.resources.length}`,
        );
      }

      if (gaps.length > topN) {
        console.log(chalk.dim(`\n  ... and ${gaps.length - topN} more`));
      }
    }),
  );

// tutor interview <concept-id>
program
  .command("interview")
  .description("Start an interview drill")
  .argument("<concept-id>", "Concept ID to interview")
  .option("-t, --type <type>", "Interview type: coding or system-design", "coding")
  .option("-d, --difficulty <n>", "Difficulty level (1-5)")
  .option("--resume-attempt <id>", "Resume a durable system-design attempt")
  .action(async (conceptId: string, opts: { type: string; difficulty?: string; resumeAttempt?: string }) =>
    withCliDatabase(async (db) => {
      const difficulty = opts.difficulty === undefined ? undefined : Number(opts.difficulty);
      if (difficulty !== undefined && (!Number.isInteger(difficulty) || difficulty < 1 || difficulty > 5)) {
        throw new Error("Difficulty must be an integer from 1 to 5.");
      }
      const resumeAttemptId = opts.resumeAttempt === undefined ? undefined : Number(opts.resumeAttempt);
      if (resumeAttemptId !== undefined && (!Number.isSafeInteger(resumeAttemptId) || resumeAttemptId <= 0)) {
        throw new Error("Resume attempt must be a positive integer.");
      }

      if (opts.type === "system-design") {
        await runDesignDrill(db, conceptId, difficulty, resumeAttemptId);
      } else {
        if (opts.type !== "coding" || resumeAttemptId !== undefined) throw new Error("Use coding or system-design; resume-attempt requires system-design.");
        await runCodingDrill(db, conceptId, difficulty);
      }
    }),
  );

// tutor goal <topic> [objective]
program
  .command("goal")
  .description("Configure or list objective requirements for a topic-backed goal")
  .argument("<topic>", "Goal/topic ID")
  .argument("[objective]", "Learning objective ID to configure")
  .option("--importance <level>", "Importance: core, important, supporting")
  .option("--target <readiness>", "Target readiness: guided or independent")
  .option("--transfer", "Require demonstrated transfer")
  .option("--durability", "Require demonstrated delayed retrieval")
  .option("--inactive", "Keep the objective configured but inactive")
  .action(
    async (
      topic: string,
      objective: string | undefined,
      opts: {
        importance?: string;
        target?: string;
        transfer?: boolean;
        durability?: boolean;
        inactive?: boolean;
      },
    ) =>
      withCliDatabase((db) => {
        const goalId = topic.toLowerCase().replace(/\s+/g, "-");
        const goalRow = getGoal(db, goalId);
        const topicRow = goalRow ? undefined : getTopic(db, goalId);
        if (!goalRow && !topicRow) {
          throw new Error(`Goal not found: ${goalId}`);
        }

        if (objective) {
          const importance = opts.importance === undefined
            ? undefined
            : GoalImportance.parse(opts.importance);
          const targetReadiness = opts.target === undefined
            ? undefined
            : GoalTargetReadiness.parse(opts.target);
          const configured = setGoalObjective(db, {
            goalId,
            objectiveId: objective,
            isActive: !opts.inactive,
            importance,
            targetReadiness,
            requireTransfer: opts.transfer === true,
            requireDurability: opts.durability === true,
          });
          success(
            `${configured.objective_id} → ${configured.importance}, target ${configured.target_readiness}` +
              `${configured.require_transfer ? ", transfer" : ""}` +
              `${configured.require_durability ? ", durability" : ""}` +
              `${configured.is_active ? "" : ", inactive"}`,
          );
          return;
        }

        header(`Goal: ${goalRow?.name ?? topicRow!.name}`);
        console.log(`  Goal ID:  ${goalId}`);
        console.log(`  Goal:     ${goalRow?.target ?? topicRow?.goal ?? "(not set)"}`);
        console.log(`  Deadline: ${goalRow?.deadline ?? topicRow?.deadline ?? "(none)"}`);

        const configured = getGoalObjectives(db, goalId, { includeInactive: true });
        if (configured.length > 0) {
          console.log();
          console.log(chalk.bold("  Configured objectives:"));
          for (const item of configured) {
            console.log(
              `  ${item.objective_id}  ${item.importance}/${item.target_readiness}` +
                `${item.require_transfer ? " transfer" : ""}` +
                `${item.require_durability ? " durability" : ""}` +
                `${item.is_active ? "" : " inactive"}`,
            );
          }
        } else {
          warn("\n  No goal objectives configured yet.");
        }

        const available = db
          .prepare(
            `SELECT objective.id, objective.capability_id, concept.title
             FROM learning_objectives objective
             JOIN concepts concept ON concept.id = objective.concept_id
             WHERE concept.topic_id = ?
             ORDER BY concept.title, objective.capability_id`,
          )
          .all(goalId) as Array<{ id: string; capability_id: string; title: string }>;
        if (available.length > 0) {
          console.log();
          console.log(chalk.bold("  Topic-local objectives:"));
          for (const item of available) {
            console.log(`  ${item.id}  ${item.capability_id}  ${item.title}`);
          }
        } else {
          warn("\n  No learning objectives exist yet; run learning/interview work first.");
        }
      }),
  );

// tutor today <topic>
program
  .command("today")
  .description("Build today's bounded evidence-driven mission for a topic-backed goal")
  .argument("<topic>", "Goal/topic ID")
  .option("-m, --minutes <n>", "Available minutes")
  .option("--context <context>", "Override the main delivery context")
  .option("--transfer-context <context>", "Override the transfer delivery context")
  .option(
    "--retest <weakness-key>",
    "Make a resolved weakness eligible for retest today (repeatable)",
    (value: string, previous: string[]) => [...previous, value],
    [] as string[],
  )
  .action(
    async (
      topic: string,
      opts: {
        minutes?: string;
        context?: string;
        transferContext?: string;
        retest: string[];
      },
    ) =>
      withCliDatabase((db) => {
        const goalId = topic.toLowerCase().replace(/\s+/g, "-");
        const goalRow = getGoal(db, goalId);
        if (!goalRow) {
          throw new Error(`Goal not found: ${goalId}`);
        }
        const explicitMinutes = opts.minutes
          ? Number.parseInt(opts.minutes, 10)
          : undefined;
        const configuredMinutes = resolveTodayAvailableMinutes(
          db,
          goalId,
          explicitMinutes,
          loadConfig().daily_minutes,
        );
        const mainContext = opts.context === undefined
          ? undefined
          : DeliveryContext.parse(opts.context);
        const transferContext = opts.transferContext === undefined
          ? undefined
          : DeliveryContext.parse(opts.transferContext);
        const mission = getTodayMission(db, {
          goalId,
          availableMinutes: configuredMinutes,
          now: new Date().toISOString(),
          mainDeliveryContext: mainContext,
          transferDeliveryContext: transferContext,
          retestEligibleWeaknessKeys: opts.retest,
        });

        header(`Today: ${goalRow.name}`);
        if (mission.goal) console.log(`  Goal: ${mission.goal}`);
        if (mission.deadlineAt) console.log(`  Deadline: ${mission.deadlineAt}`);
        console.log(
          `  Planned: ${mission.plannedMinutes}/${mission.availableMinutes} min` +
            (mission.unallocatedMinutes > 0
              ? ` (${mission.unallocatedMinutes} min intentionally unallocated)`
              : ""),
        );

        if (mission.items.length === 0) {
          const active = getGoalObjectives(db, goalId);
          if (active.length === 0) {
            warn(
              "\n  No active goal objectives. Configure one with `learning-os goal <topic> <objective>`.",
            );
          } else if (mission.deferredPracticalObjectiveIds.length > 0) {
            info("\n  Practical objectives are deferred by your conversation-only choice; their goal requirements remain open.");
          } else if (mission.blocked.length > 0) {
            warn("\n  No eligible mission item; active objectives are prerequisite-blocked.");
          } else {
            success("\n  No actionable goal work is due or currently below target.");
          }
        } else {
          console.log();
          mission.items.forEach((item, index) => {
            const label = item.kind.toUpperCase().padEnd(9);
            console.log(
              chalk.bold(
                `  ${index + 1}. ${label} ${String(item.minutes).padStart(2)}m  ${item.objectiveId}`,
              ),
            );
            console.log(
              chalk.dim(
                `     ${item.intent.capabilityId} / ${item.intent.taskForm} / ` +
                  `${item.intent.deliveryContext} / ${item.intent.novelty}`,
              ),
            );
            console.log(`     ${item.reason}`);
            if (item.intent.requiresChangedSurface) {
              console.log(chalk.dim("     Requires a materially changed surface before freezing."));
            }
          });
        }

        if (mission.blocked.length > 0) {
          console.log();
          console.log(chalk.bold("  Blocked candidates:"));
          for (const item of mission.blocked) {
            console.log(`  ${item.objectiveId}: ${item.blockers.join("; ")}`);
          }
        }
      }),
  );

// tutor due
program
  .command("due")
  .description("Show learning objectives due for review")
  .option("-t, --topic <topic>", "Filter by topic")
  .action(async (opts: { topic?: string }) =>
    withCliDatabase((db) => {
      const topicId = opts.topic?.toLowerCase().replace(/\s+/g, "-");
      const due = getDueObjectives(db, { topicId });

      if (due.length === 0) {
        success("No learning objectives are due for review. You're all caught up!");
        return;
      }

      header(`Due Objectives (${due.length})`);
      console.log(
        chalk.bold(
          "  " +
            "Objective".padEnd(42) +
            "Concept".padEnd(28) +
            "Capability".padEnd(14) +
            "Due",
        ),
      );
      console.log("  " + "-".repeat(110));

      for (const item of due) {
        console.log(
          `  ${item.objectiveId.padEnd(42)}${item.conceptTitle.slice(0, 26).padEnd(28)}${item.capabilityId.padEnd(14)}${item.dueAt}`,
        );
      }
    }),
  );

// tutor stats
program
  .command("stats")
  .description("Show goal and content-topic statistics")
  .option("-t, --topic <topic>", "Content topic ID to show stats for")
  .option("-g, --goal <goal>", "Goal ID to show stats for")
  .action(async (opts: { topic?: string; goal?: string }) =>
    withCliDatabase((db) => {
      if (opts.goal) {
        const goalId = opts.goal.toLowerCase().replace(/\s+/g, "-");
        const summary = getGoalSummary(db, goalId);

        header(`Goal: ${summary.goalName}`);
        console.log(`  Goal ID:    ${summary.goalId}`);
        console.log(`  Active:     ${summary.activeObjectives}/${summary.totalConfiguredObjectives} objectives`);
        if (summary.parkedSessionId !== null) {
          console.log(`  Parked:     session ${summary.parkedSessionId}`);
        }
        console.log();
        console.log("  Active objective readiness:");
        console.log(`    Unknown:     ${chalk.dim(String(summary.unknown))}`);
        console.log(`    Exposed:     ${chalk.yellow(String(summary.exposed))}`);
        console.log(`    Guided:      ${chalk.cyan(String(summary.guided))}`);
        console.log(`    Independent: ${chalk.green(String(summary.independent))}`);
        console.log();
        console.log(`  Due for review:   ${chalk.bold(String(summary.dueCount))}`);
        console.log(`  Overdue:          ${chalk.red(String(summary.overdueCount))}`);
        if (summary.lastSession) {
          console.log(`  Last session:     ${summary.lastSession}`);
        }
        return;
      }

      if (opts.topic) {
        const topicId = opts.topic.toLowerCase().replace(/\s+/g, "-");
        const summary = getTopicSummary(db, topicId);

        header(`Topic: ${summary.topic}`);
        console.log(`  Concepts:   ${summary.totalConcepts}`);
        console.log(`  Objectives: ${summary.totalObjectives}`);
        console.log();
        console.log("  Objective readiness:");
        console.log(`    Unknown:     ${chalk.dim(String(summary.unknown))}`);
        console.log(`    Exposed:     ${chalk.yellow(String(summary.exposed))}`);
        console.log(`    Guided:      ${chalk.cyan(String(summary.guided))}`);
        console.log(`    Independent: ${chalk.green(String(summary.independent))}`);
        console.log();
        console.log(`  Due for review:   ${chalk.bold(String(summary.dueCount))}`);
        console.log(`  Overdue:          ${chalk.red(String(summary.overdueCount))}`);
        if (summary.lastSession) {
          console.log(`  Last session:     ${summary.lastSession}`);
        }
        return;
      }

      const goals = listGoals(db);
      const topics = listTopics(db);

      if (goals.length === 0 && topics.length === 0) {
        warn("No goals or topics found. Run `learning-os onboard` or `learning-os ingest <topic>` to get started.");
        return;
      }

      if (goals.length > 0) {
        header("Goals");
        console.log(
          chalk.bold(
            "  " +
              "Goal".padEnd(36) +
              "Active".padEnd(12) +
              "Due".padEnd(6) +
              "Parked".padEnd(9) +
              "Last Session",
          ),
        );
        console.log("  " + "-".repeat(82));
        for (const g of goals) {
          const summary = getGoalSummary(db, g.id);
          const label = summary.goalName.length > 34 ? `${summary.goalName.slice(0, 33)}…` : summary.goalName;
          const activeCell = `${summary.activeObjectives}/${summary.totalConfiguredObjectives}`;
          const parkedCell = summary.parkedSessionId !== null ? `#${summary.parkedSessionId}` : "-";
          console.log(
            `  ${label.padEnd(36)}${activeCell.padEnd(12)}${String(summary.dueCount).padEnd(6)}${parkedCell.padEnd(9)}${summary.lastSession ?? "never"}`,
          );
        }
        console.log();
      }

      if (topics.length > 0) {
        header("Content Topics");
        console.log(
          chalk.bold(
            "  " +
              "Topic".padEnd(36) +
              "Concepts".padEnd(10) +
              "Objectives".padEnd(12) +
              "Due".padEnd(6) +
              "Last Session",
          ),
        );
        console.log("  " + "-".repeat(82));
        for (const t of topics) {
          const summary = getTopicSummary(db, t.id);
          const label = summary.topic.length > 34 ? `${summary.topic.slice(0, 33)}…` : summary.topic;
          console.log(
            `  ${label.padEnd(36)}${String(summary.totalConcepts).padEnd(10)}${String(summary.totalObjectives).padEnd(12)}${String(summary.dueCount).padEnd(6)}${summary.lastSession ?? "never"}`,
          );
        }
      }
    }),
  );

// tutor sync
program
  .command("sync")
  .description("Sync gaps from job-hunter, signals from ai-feeds, or export to Anki/Obsidian")
  .option("-t, --topic <topic>", "Topic to export (required for anki/obsidian)")
  .option("--anki <path>", "Export to Anki TSV format at the given path")
  .option("--obsidian <vault>", "Sync to Obsidian vault at the given path")
  .action(async (opts: { topic?: string; anki?: string; obsidian?: string }) =>
    withCliDatabase(async (db) => {
      // Anki export
      if (opts.anki) {
        if (!opts.topic) {
          error("--topic is required for Anki export.");
          process.exitCode = 1;
          return;
        }
        const topicId = opts.topic.toLowerCase().replace(/\s+/g, "-");
        const count = await exportToAnki({
          db,
          topicId,
          outputPath: resolve(opts.anki),
        });
        success(`Exported ${count} card(s) to ${opts.anki}`);
        return;
      }

      // Obsidian sync
      if (opts.obsidian) {
        if (!opts.topic) {
          error("--topic is required for Obsidian sync.");
          process.exitCode = 1;
          return;
        }
        const topicId = opts.topic.toLowerCase().replace(/\s+/g, "-");
        const result = await syncToObsidian({
          db,
          topicId,
          vaultPath: resolve(opts.obsidian),
        });
        success(
          `Synced ${result.synced} concept(s) and ${result.revisionNotesSynced} revision note(s) to ${result.outputPath}`,
        );
        return;
      }

      // Default: sync gaps and signals
      info("Syncing skill gaps from job-hunter...");
      const gapCount = await syncGaps(db, JOB_HUNTER_DB_PATH);
      success(`  Synced ${gapCount} skill gap(s).`);

      info("Syncing signals from ai-feeds...");
      const signalCount = await syncSignals(db, AI_FEEDS_DB_PATH);
      success(`  Synced ${signalCount} signal(s).`);

      console.log();
      success(`Total: ${gapCount} gaps, ${signalCount} signals synced.`);
    }),
  );

// tutor search
program
  .command("search")
  .description("Search for concepts by query")
  .argument("<query>", "Search query")
  .option("-t, --topic <topic>", "Scope to a specific topic")
  .action(async (query: string, opts: { topic?: string }) =>
    withCliDatabase((db) => {
      if (!opts.topic) {
        error("--topic is required for search.");
        process.exitCode = 1;
        return;
      }

      const topicId = opts.topic.toLowerCase().replace(/\s+/g, "-");
      const results = searchConcepts(db, topicId, query);

      if (results.length === 0) {
        warn(`No concepts found matching "${query}".`);
        return;
      }

      header(`Search Results (${results.length})`);
      for (const r of results) {
        console.log(
          `  ${chalk.bold(r.title)} ${chalk.dim(`(${r.matchReason}, score: ${r.score.toFixed(1)})`)}`,
        );
        console.log(chalk.dim(`    ID: ${r.conceptId}`));
      }
    }),
  );

// tutor repo <add|list|update|remove>
const repoCommand = program
  .command("repo")
  .description("Operator-only local repository registration for grounded codebase learning");

repoCommand
  .command("add")
  .description("Register a local Git repository with an explicit pinned commit and approved source paths")
  .argument("<name>", "Logical repository name (lowercase letters, digits, dots, underscores, hyphens)")
  .requiredOption("--path <repoPath>", "Local Git repository path")
  .requiredOption("--commit <sha>", "Pinned 40-character lowercase hex Git commit SHA")
  .option("--allow <path>", "Approved repository-relative file path (repeatable)", collectOption, [])
  .option("--entry <path>", "Entry-point repository-relative file path (repeatable)", collectOption, [])
  .option("--repos-config <path>", "Explicit registered repositories config JSON path")
  .option("--expected-sha <sha>", "Expected current config SHA-256 for optimistic concurrency")
  .option("--json", "Output structured JSON")
  .action(async (
    name: string,
    opts: {
      path: string;
      commit: string;
      allow: string[];
      entry: string[];
      reposConfig?: string;
      expectedSha?: string;
      json?: boolean;
    },
  ) => {
    try {
      const result = await registerRepository({
        name,
        repoPath: opts.path,
        commit: opts.commit,
        allowedPaths: opts.allow,
        ...(opts.entry.length > 0 ? { entryPoints: opts.entry } : {}),
        configPath: cliReposConfigOverride(opts.reposConfig),
        dataDir: resolveCliDataDir(),
        expectedConfigSha256: opts.expectedSha,
      });
      if (opts.json) {
        console.log(JSON.stringify(result));
      } else {
        success(`Registered repository ${result.name} @ ${result.entry.commit.slice(0, 12)} (${result.entry.allowedPaths.length} approved path(s)).`);
        info(`  Config: ${result.configPath}`);
      }
    } catch (err) {
      if (opts.json) {
        console.error(JSON.stringify(serializeOperationError(err, "repo:add")));
      } else {
        error(err instanceof Error ? err.message : String(err));
      }
      process.exitCode = 1;
    }
  });

repoCommand
  .command("list")
  .description("List locally registered repositories and their pinned commits")
  .option("--repos-config <path>", "Explicit registered repositories config JSON path")
  .option("--json", "Output structured JSON")
  .action((opts: { reposConfig?: string; json?: boolean }) => {
    try {
      const result = listRegisteredRepositories({ configPath: cliReposConfigOverride(opts.reposConfig) });
      if (opts.json) {
        console.log(JSON.stringify(result));
        return;
      }
      if (result.repos.length === 0) {
        warn(`No repositories registered in ${result.configPath}.`);
        return;
      }
      header(`Registered Repositories (${result.repos.length})`);
      for (const repo of result.repos) {
        console.log(`  ${chalk.bold(repo.name)} ${chalk.dim(`@ ${repo.commit.slice(0, 12)}`)}  ${repo.repoPath}`);
        console.log(chalk.dim(`    allowedPaths (${repo.allowedPaths.length}): ${repo.allowedPaths.join(", ")}`));
      }
      info(`\n  Config: ${result.configPath} (sha256: ${result.configSha256.slice(0, 12)})`);
    } catch (err) {
      if (opts.json) {
        console.error(JSON.stringify(serializeOperationError(err, "repo:list")));
      } else {
        error(err instanceof Error ? err.message : String(err));
      }
      process.exitCode = 1;
    }
  });

repoCommand
  .command("update")
  .description("Update a registered repository's pinned commit (and optionally approved paths)")
  .argument("<name>", "Registered repository name")
  .requiredOption("--commit <sha>", "New pinned 40-character lowercase hex Git commit SHA")
  .option("--allow <path>", "Replace approved repository-relative file paths (repeatable)", collectOption, [])
  .option("--entry <path>", "Replace entry-point file paths (repeatable)", collectOption, [])
  .option("--repos-config <path>", "Explicit registered repositories config JSON path")
  .option("--expected-sha <sha>", "Expected current config SHA-256 for optimistic concurrency")
  .option("--json", "Output structured JSON")
  .action(async (
    name: string,
    opts: {
      commit: string;
      allow: string[];
      entry: string[];
      reposConfig?: string;
      expectedSha?: string;
      json?: boolean;
    },
  ) => {
    try {
      const result = await updateRepositoryRevision({
        name,
        commit: opts.commit,
        ...(opts.allow.length > 0 ? { allowedPaths: opts.allow } : {}),
        ...(opts.entry.length > 0 ? { entryPoints: opts.entry } : {}),
        configPath: cliReposConfigOverride(opts.reposConfig),
        dataDir: resolveCliDataDir(),
        expectedConfigSha256: opts.expectedSha,
      });
      if (opts.json) {
        console.log(JSON.stringify(result));
      } else {
        success(`Updated repository ${result.name}: ${result.previousCommit.slice(0, 12)} -> ${result.entry.commit.slice(0, 12)}.`);
        info(`  Config: ${result.configPath}`);
      }
    } catch (err) {
      if (opts.json) {
        console.error(JSON.stringify(serializeOperationError(err, "repo:update")));
      } else {
        error(err instanceof Error ? err.message : String(err));
      }
      process.exitCode = 1;
    }
  });

repoCommand
  .command("remove")
  .description("Remove a registered repository from the local config")
  .argument("<name>", "Registered repository name")
  .option("--repos-config <path>", "Explicit registered repositories config JSON path")
  .option("--expected-sha <sha>", "Expected current config SHA-256 for optimistic concurrency")
  .option("--json", "Output structured JSON")
  .action((name: string, opts: { reposConfig?: string; expectedSha?: string; json?: boolean }) => {
    try {
      const result = removeRegisteredRepository({
        name,
        configPath: cliReposConfigOverride(opts.reposConfig),
        dataDir: resolveCliDataDir(),
        expectedConfigSha256: opts.expectedSha,
      });
      if (opts.json) {
        console.log(JSON.stringify(result));
      } else {
        success(`Removed repository ${result.name}.`);
        info(`  Config: ${result.configPath}`);
      }
    } catch (err) {
      if (opts.json) {
        console.error(JSON.stringify(serializeOperationError(err, "repo:remove")));
      } else {
        error(err instanceof Error ? err.message : String(err));
      }
      process.exitCode = 1;
    }
  });

// tutor study <tool> [json] | tutor study describe [tool]
const PUBLIC_CLI_TOOLS = buildPublicToolCatalog();
const studyCommand = program
  .command("study")
  .description("Invoke the canonical Learning OS tool interface directly over JSON");

studyCommand
  .command("describe [tool]")
  .description("Print JSON schema for one tool (or all public tools)")
  .action((tool?: string) => {
    if (!tool) {
      console.log(JSON.stringify(PUBLIC_CLI_TOOLS, null, 2));
      return;
    }
    const found = PUBLIC_CLI_TOOLS.find((entry) => entry.name === tool);
    if (!found) {
      console.error(
        JSON.stringify({
          error: `Unknown study tool: ${tool}`,
          code: "UNKNOWN_TOOL",
          available: PUBLIC_CLI_TOOLS.map((entry) => entry.name),
        }),
      );
      process.exitCode = 1;
      return;
    }
    console.log(JSON.stringify(found, null, 2));
  });

for (const toolDef of PUBLIC_CLI_TOOLS) {
  studyCommand
    .command(`${toolDef.name} [json]`)
    .description(toolDef.description)
    .action(async (rawJson?: string) => {
      const runtime = createLearningOsRuntime({
        dataDir: resolveCliDataDir(),
        knowledgeRoot: resolveCliKnowledgeRoot(),
        deferTrackedStartup: true,
        ...(cliReposConfigOverride() ? { reposConfigPath: cliReposConfigOverride() } : {}),
      });
      try {
        const parsed = rawJson ? (JSON.parse(rawJson) as unknown) : {};
        const result = await runtime.callTool(toolDef.name, parsed);
        console.log(JSON.stringify(result));
      } catch (err) {
        console.error(JSON.stringify(serializeOperationError(err, `study:${toolDef.name}`)));
        process.exitCode = 1;
      } finally {
        runtime.close();
      }
    });
}

// ─── Parse and run ───────────────────────────────────────────────────────────

program.parseAsync().catch((err: unknown) => {
  error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
