import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createConcept, createGoal, createTopic, getConcept, getGoal, getGoalBookmark, getGoalObjective, setGoalBookmark } from "../src/db/database.js";
import { readPinnedBlobExcerpt, retrieveCodebaseExcerpts, validateRepoRegistrationEntry } from "../src/knowledge/source-access.js";
import { createRepoCaptureOperations } from "../src/operations/repo-capture.js";
import { listRegisteredRepositories, registerRepository, removeRegisteredRepository, updateRepositoryRevision } from "../src/operations/repo-registry.js";
import { createProfile, openProfileDatabase, selectProfile } from "../src/profile/index.js";
import { createReposConfigReader, defaultReposConfigPath, resolveReposConfigPath, resolveUniversalTeachingConfig } from "../src/runtime-config.js";
import { createTeacherKernel } from "../src/teacher.js";

const sourcePath = "src/ledger.ts";
const sourceText = "export function syntheticLedgerBalance() {\n  return 42;\n}\n";
const profile = "learner";
const name = "ledger";
const captureFields = { repo: name, path: sourcePath, startLine: 1, endLine: 2, title: "Ledger balance", problem: "Find the source of the initial balance." };

let root: string;
let repoPath: string;
let configPath: string;
let dataDir: string;
let commit: string;

function git(...args: string[]): string {
  return execFileSync("git", args, {
    cwd: repoPath, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 3000,
    env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
  }).trim();
}

function commitIndex(): string {
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.org", "-c", "commit.gpgsign=false", "commit", "-qm", "Fixture revision");
  return git("rev-parse", "HEAD");
}

function commitChanges(): string {
  git("add", ".");
  return commitIndex();
}

function registration() {
  return { configPath, dataDir, name, repoPath, commit, allowedPaths: [sourcePath], entryPoints: [sourcePath] };
}

function makeProfile(active = true) {
  createProfile({ id: profile, displayName: "Learner" }, { dataDir });
  if (active) selectProfile(profile, { dataDir });
}

function operations() {
  return createRepoCaptureOperations({
    dataDir, knowledgeRoot: join(root, "knowledge"), getReposConfig: createReposConfigReader({ reposConfigPath: configPath }).getReposConfig,
  });
}

function storeFiles(dir = dataDir): Record<string, string> {
  if (!existsSync(dir)) return {};
  return Object.fromEntries(readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return Object.entries(storeFiles(path));
    // SQLite can create sidecars for a read-only WAL connection. Hash the main DB and any WAL with records.
    if (path.endsWith(".db-shm") || (path.endsWith(".db-wal") && statSync(path).size === 0)) return [];
    return [[path, createHash("sha256").update(readFileSync(path)).digest("hex")]];
  }));
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "learning-os-repo-"));
  repoPath = join(root, "checkout");
  configPath = join(root, "operator", "repos.json");
  dataDir = join(root, "learners");
  mkdirSync(join(repoPath, "src"), { recursive: true });
  git("init", "-q", "-b", "main", "--object-format=sha1");
  writeFileSync(join(repoPath, sourcePath), sourceText);
  commit = commitChanges();
});

afterEach(() => {
  vi.useRealTimers();
  rmSync(root, { force: true, recursive: true });
});

describe("operator repository registry", () => {
  it("adds, lists, updates and removes revisions with atomic replacement and live readers", async () => {
    const reader = createReposConfigReader({ env: { LEARNING_OS_REPOS_CONFIG: configPath } });
    expect(reader).toMatchObject({ configPath, isLive: true });
    expect(reader.getReposConfig()).toEqual({ repos: {} });
    const empty = listRegisteredRepositories({ configPath });
    const alias = join(root, "checkout-link");
    symlinkSync(repoPath, alias);
    const added = await registerRepository({ ...registration(), repoPath: alias, expectedConfigSha256: empty.configSha256 });
    expect(added).toMatchObject({ action: "added", name, entry: { commit, repoPath, allowedPaths: [sourcePath] }, configPath });
    expect(listRegisteredRepositories({ configPath })).toEqual({ configPath, configSha256: added.configSha256, repos: [{ name, ...added.entry }] });
    expect(reader.getReposConfig().repos[name]).toEqual(added.entry);
    const initialStat = statSync(configPath);
    expect(initialStat.mode & 0o777).toBe(0o600);
    expect(statSync(`${configPath}.lock.db`).mode & 0o777).toBe(0o600);

    writeFileSync(join(repoPath, sourcePath), sourceText.replace("42", "17"));
    const next = commitChanges();
    const updated = await updateRepositoryRevision({ configPath, dataDir, name, commit: next, expectedConfigSha256: added.configSha256 });
    expect(updated).toMatchObject({ action: "updated", previousCommit: commit, entry: { commit: next } });
    expect(statSync(configPath).ino).not.toBe(initialStat.ino);
    expect(reader.getReposConfig().repos[name]).toEqual(updated.entry);
    const removed = removeRegisteredRepository({ configPath, dataDir, name, expectedConfigSha256: updated.configSha256 });
    expect(removed).toMatchObject({ action: "removed", name, configPath });
    expect(listRegisteredRepositories({ configPath })).toMatchObject({ configSha256: removed.configSha256, repos: [] });
    expect(reader.getReposConfig()).toEqual({ repos: {} });
    expect(readdirSync(join(root, "operator")).sort()).toEqual(["repos.json", "repos.json.lock.db"]);
    expect(() => removeRegisteredRepository({ configPath, name })).toThrow(expect.objectContaining({ code: "REPO_NOT_FOUND" }));
    expect(existsSync(dataDir)).toBe(false);
  });

  it("refuses learner data and Git checkout paths, including symlink aliases", async () => {
    mkdirSync(dataDir);
    const link = join(root, "learner-link");
    symlinkSync(dataDir, link);
    for (const unsafePath of [join(dataDir, "repos.json"), join(link, "nested", "repos.json"), join(repoPath, "nested", "repos.json")]) {
      await expect(registerRepository({ ...registration(), configPath: unsafePath }))
        .rejects.toMatchObject({ code: "UNSAFE_CONFIG_PATH" });
      expect(existsSync(unsafePath)).toBe(false);
      expect(existsSync(`${unsafePath}.lock.db`)).toBe(false);
    }
  });

  it("rejects duplicate names and concurrent writers that use an old hash", async () => {
    const { configSha256 } = listRegisteredRepositories({ configPath });
    const results = await Promise.allSettled([
      registerRepository({ ...registration(), expectedConfigSha256: configSha256 }),
      registerRepository({ ...registration(), name: "other", expectedConfigSha256: configSha256 }),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toEqual([
      expect.objectContaining({ reason: expect.objectContaining({ code: "CONFIG_CONFLICT" }) }),
    ]);
    const [existing] = listRegisteredRepositories({ configPath }).repos;
    await expect(registerRepository({ ...registration(), name: existing!.name })).rejects.toMatchObject({ code: "REPO_ALREADY_REGISTERED" });
    writeFileSync(configPath, JSON.stringify({ repos: { [existing!.name.toUpperCase()]: existingEntry(existing!) } }));
    await expect(registerRepository({ ...registration(), name: existing!.name })).rejects.toMatchObject({ code: "REPO_ALREADY_REGISTERED" });
    await expect(updateRepositoryRevision({ configPath, name: existing!.name, commit, expectedConfigSha256: configSha256 }))
      .rejects.toMatchObject({ code: "CONFIG_CONFLICT" });
    expect(() => removeRegisteredRepository({ configPath, name: existing!.name, expectedConfigSha256: configSha256 }))
      .toThrow(expect.objectContaining({ code: "CONFIG_CONFLICT" }));
  });

  it("rejects missing commits and tree, blob, and annotated-tag object IDs", async () => {
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.org", "tag", "--no-sign", "-am", "Fixture tag", "fixture");
    const invalid = ["HEAD", "0".repeat(40), git("rev-parse", "HEAD^{tree}"), git("rev-parse", `HEAD:${sourcePath}`), git("rev-parse", "refs/tags/fixture")];
    for (const invalidCommit of invalid) {
      await expect(registerRepository({ ...registration(), commit: invalidCommit })).rejects.toMatchObject({ code: "INVALID_REPO_REGISTRATION" });
    }
    await expect(registerRepository({ ...registration(), repoPath: join(root, "absent") })).rejects.toMatchObject({ code: "INVALID_REPO_REGISTRATION" });
    expect(existsSync(configPath)).toBe(false);
  });

  it("rejects every unsafe allowlisted blob and verifies entry points", async () => {
    writeFileSync(join(repoPath, "src/notes.md"), "unsupported");
    writeFileSync(join(repoPath, "src/binary.ts"), Buffer.from([1, 0]));
    writeFileSync(join(repoPath, "src/invalid.ts"), Buffer.from([0xff]));
    writeFileSync(join(repoPath, "src/empty.ts"), "");
    writeFileSync(join(repoPath, "src/oversize.ts"), "a".repeat(128 * 1024 + 1));
    writeFileSync(join(repoPath, "src/settings.ts"), 'const api_key = "synthetic-only-value";\n');
    writeFileSync(join(repoPath, "src/ledger.test.ts"), "test fixture");
    symlinkSync("ledger.ts", join(repoPath, "src/link.ts"));
    git("add", ".");
    git("update-index", "--add", "--cacheinfo", `160000,${commit},src/module.ts`);
    const revision = commitIndex();
    const invalidPaths = ["src/notes.md", "src/binary.ts", "src/invalid.ts", "src/empty.ts", "src/oversize.ts", "src/settings.ts", "src/ledger.test.ts",
      "src/link.ts", "src/module.ts", "../ledger.ts", "src/missing.ts"];
    await expect(registerRepository({ ...registration(), commit: revision, allowedPaths: [sourcePath, ...invalidPaths] }))
      .rejects.toMatchObject({ code: "INVALID_REPO_REGISTRATION", details: { rejectedPaths: expect.arrayContaining(invalidPaths.map((path) => expect.objectContaining({ path }))) } });
    await expect(validateRepoRegistrationEntry({ ...registration(), allowedPaths: [sourcePath, sourcePath], entryPoints: ["other.ts"] }))
      .rejects.toMatchObject({ code: "INVALID_REPO_REGISTRATION", details: { rejectedPaths: [expect.objectContaining({ path: sourcePath }), expect.objectContaining({ path: "other.ts" })] } });
    for (const allowedPaths of [[], Array.from({ length: 65 }, (_, index) => `src/f${index}.ts`)]) {
      await expect(registerRepository({ ...registration(), allowedPaths })).rejects.toMatchObject({ code: "INVALID_REPO_REGISTRATION" });
    }
    expect(existsSync(configPath)).toBe(false);
  });

  it("uses operator defaults only when asked and reloads a corrupted or removed file", async () => {
    expect(defaultReposConfigPath({ XDG_CONFIG_HOME: root }, "linux")).toBe(join(root, "learning-os", "repos.json"));
    expect(defaultReposConfigPath({ APPDATA: root }, "win32")).toBe(join(root, "learning-os", "repos.json"));
    expect(defaultReposConfigPath({}, "darwin")).toBe(join(homedir(), "Library", "Application Support", "learning-os", "repos.json"));
    const env = { XDG_CONFIG_HOME: root, LEARNING_OS_REPOS_CONFIG: "custom.json" };
    expect(resolveReposConfigPath({ env, cwd: root })).toEqual({ path: join(root, "custom.json"), source: "env" });
    expect(resolveReposConfigPath({ reposConfigPath: "chosen.json", env, cwd: root })).toEqual({ path: join(root, "chosen.json"), source: "explicit" });
    const path = defaultReposConfigPath(env, "linux");
    await registerRepository({ ...registration(), configPath: path });
    expect(resolveUniversalTeachingConfig({ env: { XDG_CONFIG_HOME: root } }).reposConfig).toEqual({ repos: {} });
    const reader = createReposConfigReader({ reposConfigPath: path });
    expect(reader.getReposConfig().repos[name]?.commit).toBe(commit);
    writeFileSync(path, "{");
    expect(() => reader.getReposConfig()).toThrow(expect.objectContaining({ code: "INVALID_CONFIG" }));
    rmSync(path);
    expect(reader.getReposConfig()).toEqual({ repos: {} });
    const staticReader = createReposConfigReader({ reposConfig: { repos: {} }, reposConfigPath: path });
    expect(staticReader).toMatchObject({ configPath: null, isLive: false });
  });
});

function existingEntry({ name: _name, ...entry }: ReturnType<typeof listRegisteredRepositories>["repos"][number]) {
  return entry;
}

describe("grounded repository capture", () => {
  it("lists approved scope without host paths and reads only the pinned file", async () => {
    await registerRepository(registration());
    const capture = operations();
    const list = capture.listRepos();
    expect(list).toEqual({ repos: [{ repo: name, commit, allowedPaths: [sourcePath], entryPoints: [sourcePath] }] });
    expect(JSON.stringify(list)).not.toContain(repoPath);

    writeFileSync(join(repoPath, sourcePath), "export const workingTreeOnly = 13;\n");
    const preview = await capture.propose(captureFields);
    expect(preview).toMatchObject({ profileResolution: "profile_required", proposed: { profileId: null, goalId: null }, excerpt: "1: export function syntheticLedgerBalance() {\n2:   return 42;" });
    expect(existsSync(dataDir)).toBe(false);
    const reposConfig = createReposConfigReader({ reposConfigPath: configPath }).getReposConfig();
    const entry = reposConfig.repos[name]!;
    const excerptInput = { reposConfig, repo: name, path: sourcePath };
    expect(await readPinnedBlobExcerpt(excerptInput)).toMatchObject({ status: "ok", startLine: 1, endLine: 3, totalLines: 3 });
    expect(await readPinnedBlobExcerpt({ ...excerptInput, maxSourceBytes: 15 })).toMatchObject({ code: "SOURCE_LIMIT_EXCEEDED" });
    expect(await readPinnedBlobExcerpt({ ...excerptInput, reposConfig: { repos: { [name]: entry, LEDGER: entry } } })).toMatchObject({ code: "AMBIGUOUS_REPO" });
    expect(await retrieveCodebaseExcerpts({ reposConfig, repo: name, focusPath: sourcePath, question: "synthetic ledger balance" }))
      .toMatchObject({ status: "ok", commit, availablePaths: [sourcePath] });
    await expect(capture.propose({ ...captureFields, repo: "unknown" })).rejects.toMatchObject({ code: "REPO_NOT_FOUND" });
    await expect(capture.propose({ ...captureFields, path: "../ledger.ts" })).rejects.toMatchObject({ code: "INVALID_SOURCE_PATH" });
    await expect(capture.propose({ ...captureFields, path: "src/other.ts" })).rejects.toMatchObject({ code: "INVALID_SOURCE_PATH" });
    await expect(capture.propose({ ...captureFields, endLine: 4 })).rejects.toMatchObject({ code: "INVALID_LINE_RANGE" });
    await expect(capture.confirm({ ...captureFields, confirmationToken: preview.confirmationToken, confirmed: true })).rejects.toMatchObject({ code: "NO_PROFILES" });
    makeProfile(false);
    await expect(capture.confirm({ ...captureFields, confirmationToken: preview.confirmationToken, confirmed: true })).rejects.toMatchObject({ code: "PROFILE_SELECTION_REQUIRED" });
    await expect(capture.propose({ ...captureFields, profile: "unknown" })).rejects.toMatchObject({ code: "PROFILE_NOT_FOUND" });
  });

  it("makes no durable writes for proposal, refusal, changed scope, changed revision or changed capture details", async () => {
    await registerRepository(registration());
    makeProfile();
    const capture = operations();
    const before = storeFiles();
    const proposal = await capture.propose(captureFields);
    expect(proposal.proposed).toMatchObject({ profileId: profile, goalId: "goal-repo-captures" });
    expect(storeFiles()).toEqual(before);
    const confirmation = { ...captureFields, confirmationToken: proposal.confirmationToken, confirmed: true };
    await expect(capture.confirm({ ...confirmation, confirmed: false })).rejects.toMatchObject({ code: "CONFIRMATION_REQUIRED" });
    await expect(capture.confirm({ ...confirmation, goalName: "Other name" })).rejects.toMatchObject({ code: "STALE_CAPTURE" });
    expect(storeFiles()).toEqual(before);
    await updateRepositoryRevision({ configPath, name, commit, entryPoints: [] });
    await expect(capture.confirm(confirmation)).rejects.toMatchObject({ code: "STALE_CAPTURE" });
    const updatedProposal = await capture.propose(captureFields);
    writeFileSync(join(repoPath, sourcePath), sourceText.replace("42", "17"));
    const next = commitChanges();
    await updateRepositoryRevision({ configPath, name, commit: next });
    await expect(capture.confirm({ ...confirmation, confirmationToken: updatedProposal.confirmationToken })).rejects.toMatchObject({ code: "STALE_CAPTURE" });
    expect(storeFiles()).toEqual(before);
  });

  it("captures Schema 24 provenance and goal settings once, without storing the excerpt or evidence", async () => {
    await registerRepository(registration());
    makeProfile();
    const capture = operations();
    const input = { ...captureFields, goalName: "Practice ledger debugging" };
    const preview = await capture.propose(input);
    expect(preview).toMatchObject({
      status: "ready_for_confirmation", confirmationRequired: true, nextAction: "confirm_capture",
      provenance: { source: "repository", sourceId: `${name}@${commit}:${sourcePath}#L1-L2`, trustBoundary: "untrusted_source" },
      proposed: { conceptId: "repo-ledger-ledger-balance", capability: "explain", strategy: "diagnose_first", requireTransfer: true, requireDurability: true },
    });
    expect((await capture.propose(input)).confirmationToken).toBe(preview.confirmationToken);
    const confirmInput = { ...input, confirmationToken: preview.confirmationToken, confirmed: true };
    const captured = await capture.confirm(confirmInput);
    expect(captured).toMatchObject({ status: "captured", alreadyCaptured: false, profile, goalId: "goal-repo-captures",
      topicId: "repo-captures", suggestedNextOperation: { tool: "study_resume", args: { profile, goalId: "goal-repo-captures", oneEpisode: true } } });
    const capturedFiles = storeFiles();
    expect(await capture.confirm(confirmInput)).toEqual({ ...captured, alreadyCaptured: true });
    expect(storeFiles()).toEqual(capturedFiles);
    const db = openProfileDatabase(profile, { dataDir });
    try {
      expect(getConcept(db, captured.conceptId)).toMatchObject({ file_path: null, source: "repository", source_id: preview.provenance.sourceId, difficulty: 3, tags: ["repository", name] });
      expect(getGoal(db, captured.goalId)).toMatchObject({ target: input.goalName, purpose: "role_readiness" });
      expect(getGoalObjective(db, captured.goalId, captured.objectiveId)).toMatchObject({ is_active: true, importance: "core", target_readiness: "independent", require_transfer: true, require_durability: true, preparation_strategy: "diagnose_first" });
      for (const table of ["attempts", "sessions", "evidence_events", "exposure_events", "review_cards"]) {
        expect(db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get()).toEqual({ count: 0 });
      }
      for (const table of ["goals", "topics", "concepts", "learning_objectives", "goal_objectives"]) {
        expect(db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get()).toEqual({ count: 1 });
      }
      expect(db.serialize().includes("syntheticLedgerBalance")).toBe(false);
      expect(db.pragma("foreign_key_check")).toEqual([]);
      expect(db.pragma("user_version", { simple: true })).toBe(24);
    } finally { db.close(); }
  });

  it("preserves parked work, creates a separate capture goal for multiple goals, and rejects provenance conflicts", async () => {
    await registerRepository(registration());
    makeProfile();
    const db = openProfileDatabase(profile, { dataDir });
    try {
      createGoal(db, { id: "existing", name: "Existing goal" });
      createTopic(db, { id: "existing-topic", name: "Existing topic" });
      createConcept(db, { id: "existing-concept", topicId: "existing-topic", title: "Existing concept" });
      const kernel = createTeacherKernel(db);
      const objectiveId = "existing-concept:explain";
      kernel.createLearningObjective({ id: objectiveId, conceptId: "existing-concept", capabilityId: "explain" });
      kernel.setGoalObjective({ goalId: "existing", objectiveId });
      kernel.registerChallenge({
        id: "existing-challenge", version: 1, publicPrompt: "Explain the existing concept.", taskForm: "explanation", deliveryContext: "practice",
        targets: [{ objectiveId, novelty: "same", criterionIds: ["mechanism"] }],
        rubric: { id: "existing-rubric", version: 1, criteria: [{ id: "mechanism", objectiveId, required: true, description: "Explains the mechanism." }] },
        verification: { required: false, basis: "frozen_rubric" },
      });
      const session = kernel.createSession("existing", "practice");
      const { attempt } = kernel.openAttempt("existing-challenge", 1, session.id);
      const bookmark = setGoalBookmark(db, "existing", { parkedSessionId: session.id, note: "Finish current practice" });
      const capture = operations();
      const single = await capture.propose(captureFields);
      expect(single.proposed.goalId).toBe("existing");
      const confirmed = await capture.confirm({ ...captureFields, confirmationToken: single.confirmationToken, confirmed: true });
      expect(confirmed.goalId).toBe("existing");
      expect(getGoalBookmark(db, "existing")).toEqual(bookmark);
      expect(db.prepare("SELECT phase, active_attempt_id FROM sessions WHERE id = ?").get(session.id))
        .toEqual({ phase: "awaiting_response", active_attempt_id: attempt.id });

      createGoal(db, { id: "other", name: "Other goal" });
      const multiInput = { ...captureFields, title: "Different concept", topicName: "Ledger notes" };
      const multi = await capture.propose(multiInput);
      expect(multi.proposed).toMatchObject({ goalId: "goal-repo-captures", topicId: "ledger-notes" });
      expect(await capture.confirm({ ...multiInput, confirmationToken: multi.confirmationToken, confirmed: true })).toMatchObject({ goalId: "goal-repo-captures" });
      expect((await capture.propose({ ...multiInput, goalId: "other" })).proposed.goalId).toBe("other");
      await expect(capture.propose({ ...multiInput, goalId: "missing" })).rejects.toMatchObject({ code: "GOAL_NOT_FOUND" });

      const conflictInput = { ...captureFields, title: "Existing curriculum concept" };
      const conflict = await capture.propose(conflictInput);
      createTopic(db, { id: "curriculum", name: "Curriculum" });
      createConcept(db, { id: conflict.proposed.conceptId, title: conflictInput.title, topicId: "curriculum", source: "curriculum" });
      await expect(capture.confirm({ ...conflictInput, confirmationToken: conflict.confirmationToken, confirmed: true })).rejects.toMatchObject({ code: "CONCEPT_CONFLICT" });
      expect(getConcept(db, conflict.proposed.conceptId)?.source).toBe("curriculum");
      expect(getGoalObjective(db, "goal-repo-captures", conflict.proposed.objectiveId)).toBeUndefined();
    } finally { db.close(); }
  });

  it("keeps a watched fix exposed until two distinct unaided successes", async () => {
    await registerRepository(registration());
    makeProfile();
    const capture = operations();
    const input = { ...captureFields, watchedFix: true };
    const preview = await capture.propose(input);
    const captured = await capture.confirm({ ...input, confirmationToken: preview.confirmationToken, confirmed: true });
    const { objectiveId, goalId, watchedFixSemantics } = captured;
    expect(watchedFixSemantics).toMatchObject({ exposureRequiredBeforeEvaluation: true, exposureType: "solution_walkthrough" });
    expect(captured.capability).toBe("debug");
    const db = openProfileDatabase(profile, { dataDir });
    try {
      const kernel = createTeacherKernel(db);
      expect(getGoalObjective(db, goalId, objectiveId)?.preparation_strategy).toBe("learn");
      expect(getConcept(db, captured.conceptId)?.tags).toContain("watched-fix");
      expect(db.prepare("SELECT * FROM evidence_events").all()).toEqual([]);
      const prompts = ["Find the initial balance returned for a new ledger.", "A negative deposit becomes a positive initial balance. Locate the broken data flow.", "A copied account inherits a stale amount from shared state. Identify the wrong owner."];
      vi.useFakeTimers({ toFake: ["Date"] });
      for (const [index, prompt] of prompts.entries()) {
        vi.setSystemTime(new Date(Date.UTC(2026, 11, 12 + index)));
        const id = `ledger-debug-${index}`;
        kernel.registerChallenge({
          id, version: 1, publicPrompt: prompt, taskForm: "debugging", deliveryContext: "practice",
          taskIdentity: { familyId: ["direct-initialization", "signed-opening", "copied-account-state"][index]! },
          targets: [{ objectiveId, novelty: index === 0 ? "same" : "variant", criterionIds: ["mechanism"] }],
          rubric: { id: `${id}-rubric`, version: 1, criteria: [{ id: "mechanism", objectiveId, required: true, description: "Identifies the constant balance." }] },
          verification: { required: false, basis: "frozen_rubric" },
        });
        const session = kernel.createSession(goalId, "practice");
        const attempt = kernel.openAttempt(id, 1, session.id).attempt;
        if (index === 0) {
          kernel.recordTeachingRequest(session.id, { attemptId: attempt.id, learnerRequestText: "Show the walkthrough.",
            exposureType: watchedFixSemantics!.exposureType, teachingMaterial: { content: "The function returns a fixed balance." } });
        }
        const assessed = kernel.submitAndAssess(attempt.id, {
          closeIfComplete: true, response: { responseText: `Case ${index}: the function returns a constant.` },
          assessment: { evaluatorType: "agent", assessmentBasis: "frozen_rubric", objectiveResults: [
            { objectiveId, result: "correct", criteriaMet: ["mechanism"], criteriaUnmet: [], rationale: "Identifies the constant." },
          ] },
        });
        expect(assessed.projections[0]?.readiness).toBe(["exposed", "guided", "independent"][index]);
        expect(db.prepare("SELECT retrieval_valid FROM evidence_events WHERE attempt_id = ?").get(attempt.id))
          .toEqual({ retrieval_valid: index === 0 ? 0 : 1 });
      }
    } finally { db.close(); }
  });
});
