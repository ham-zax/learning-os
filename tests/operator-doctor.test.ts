import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { inspectDoctor } from "../src/operator/doctor.js";
import { createProfile, selectProfile } from "../src/profile/index.js";

const repo = fileURLToPath(new URL("../", import.meta.url));
const compiled = join(repo, "dist", "cli.js");
const cliArgs = existsSync(compiled) ? [compiled] : ["--import", "tsx", join(repo, "src", "cli.ts")];

describe("operator doctor", () => {
  let root: string;
  let dataDir: string;
  const env = {};

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "learning-os-doctor-test-"));
    dataDir = join(root, "store");
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  function run(args: string[], childEnv: NodeJS.ProcessEnv = {}, before: string[] = []) {
    return spawnSync(process.execPath, [...cliArgs, ...before, "doctor", ...args], {
      cwd: repo,
      env: {
        ...process.env,
        LEARNING_OS_DATA_DIR: dataDir,
        LEARNING_OS_DEFAULT_PROFILE: undefined,
        LEARNING_OS_KNOWLEDGE_ROOT: undefined,
        LEARNING_OS_REPOS_CONFIG: undefined,
        ...childEnv,
      },
      encoding: "utf8",
    });
  }

  it("reports an absent store and an empty existing store with zero filesystem writes", () => {
    const result = run(["--json"]);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      state: "not_configured", exitCode: 0,
      checks: expect.arrayContaining([
        expect.objectContaining({ id: "store", state: "not_configured", details: { path: dataDir, source: "env" } }),
        expect.objectContaining({ id: "sqlite", state: "healthy" }),
        expect.objectContaining({ id: "identity", details: expect.objectContaining({ contractVersion: "1.9.0", contractSha256: expect.stringMatching(/^[a-f0-9]{64}$/) }) }),
      ]),
    });
    expect(readdirSync(root)).toEqual([]);
    mkdirSync(dataDir);
    const human = run([], {}, ["--data-dir", dataDir]);
    expect(human).toMatchObject({ status: 0, stdout: expect.stringContaining("[not_configured] store") });
    expect(readdirSync(dataDir)).toEqual([]);
  });

  it("runs real MCP discovery in isolation without creating the diagnosed store", () => {
    const result = run(["--json", "--mcp"], { LEARNING_OS_REPOS_CONFIG: join(root, "missing-repos.json") });
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stdout).checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "mcp", state: "healthy", details: { toolCount: 15 } }),
      expect.objectContaining({ id: "repositories", state: "blocked" }),
    ]));
    expect(readdirSync(root)).toEqual([]);
  });

  it("reports a selected healthy store when the optional journal and repos are absent", async () => {
    createProfile({ id: "profile", displayName: "Profile" }, { dataDir });
    selectProfile("profile", { dataDir });
    const result = await inspectDoctor({ dataDir, env });
    expect(result).toMatchObject({ state: "healthy", exitCode: 0 });
    expect(result.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "selection", state: "healthy", details: { activeProfileId: "profile" } }),
      expect.objectContaining({ id: "journal", state: "not_configured" }),
      expect.objectContaining({ id: "repositories", state: "not_configured" }),
    ]));
  });

  it("keeps profile doctor inspection free of SQLite sidecars", () => {
    createProfile({ id: "profile", displayName: "Profile" }, { dataDir });
    const directory = join(dataDir, "profiles", "profile");
    const path = join(directory, "tutor.db");
    const before = readdirSync(directory);
    const bytes = readFileSync(path);
    const timestamp = statSync(path, { bigint: true }).mtimeNs;
    const result = spawnSync(process.execPath, [...cliArgs, "--data-dir", dataDir, "profile", "doctor", "profile"], {
      cwd: repo, encoding: "utf8", env: { ...process.env, LEARNING_OS_REPOS_CONFIG: undefined },
    });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).healthy).toBe(true);
    expect(readdirSync(directory)).toEqual(before);
    expect(readFileSync(path).equals(bytes)).toBe(true);
    expect(statSync(path, { bigint: true }).mtimeNs).toBe(timestamp);
  });

  it("blocks published and unpublished provisioning markers without reading their content", async () => {
    createProfile({ id: "published", displayName: "Private Display Name" }, { dataDir });
    const published = join(dataDir, "profiles", "published", ".provisioning.json");
    const unpublishedDir = join(dataDir, "profiles", "unpublished");
    const unpublished = join(unpublishedDir, ".provisioning.json");
    mkdirSync(unpublishedDir);
    writeFileSync(published, "private-confirmation-key");
    writeFileSync(unpublished, "private-second-confirmation-key");
    const result = await inspectDoctor({ dataDir, env });
    expect(result).toMatchObject({ state: "blocked", exitCode: 1 });
    expect(result.checks.filter(check => check.id === "provisioning")).toEqual([
      expect.objectContaining({ state: "blocked", details: { profileId: "published" } }),
      expect.objectContaining({ state: "blocked", details: { unregisteredCount: 1, markerCount: 1 } }),
    ]);
    expect(JSON.stringify(result)).not.toMatch(/private-confirmation-key|private-second-confirmation-key|Private Display Name/);
    expect(readFileSync(published, "utf8")).toBe("private-confirmation-key");
    expect(readFileSync(unpublished, "utf8")).toBe("private-second-confirmation-key");
    expect(readdirSync(dataDir)).toEqual(["profiles"]);
  });

  it("reports a bad journal and invalid ownership marker alongside each profile", async () => {
    createProfile({ id: "first", displayName: "First" }, { dataDir });
    createProfile({ id: "second", displayName: "Second" }, { dataDir });
    const journal = join(dataDir, "intent-bindings.json");
    const marker = `${journal}.lock`;
    writeFileSync(journal, "private-journal-fixture");
    writeFileSync(marker, "private-marker-fixture");
    const result = await inspectDoctor({ dataDir, env: { LEARNING_OS_CORE_REVISION: "private-revision-fixture" } });
    expect(result).toMatchObject({ state: "failed", exitCode: 1 });
    const humanAndJson = JSON.stringify(result);
    expect(humanAndJson).not.toContain("private-");
    expect(result.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "journal", state: "failed" }),
      expect.objectContaining({ id: "journal_owner", state: "blocked" }),
      expect.objectContaining({ id: "profile", state: "healthy", details: expect.objectContaining({ profileId: "first", schemaVersion: 24 }) }),
      expect.objectContaining({ id: "profile", state: "healthy", details: expect.objectContaining({ profileId: "second" }) }),
    ]));
    expect(readdirSync(dataDir).sort()).toEqual(["intent-bindings.json", "intent-bindings.json.lock", "profiles"]);
    expect(readFileSync(marker, "utf8")).toBe("private-marker-fixture");
  });

  it("identifies a live owner without accessing the journal guard", async () => {
    mkdirSync(dataDir);
    const marker = join(dataDir, "intent-bindings.json.lock");
    writeFileSync(marker, JSON.stringify({ pid: process.pid, token: "private-owner-token" }));
    const result = await inspectDoctor({ dataDir, env });
    expect(result).toMatchObject({ state: "warning", exitCode: 0 });
    expect(result.checks).toContainEqual(expect.objectContaining({ id: "journal_owner", state: "warning" }));
    expect(JSON.stringify(result)).not.toContain("private-owner-token");
    expect(readdirSync(dataDir)).toEqual(["intent-bindings.json.lock"]);
  });

  it("checks a committed WAL snapshot without creating or changing diagnosed sidecars", async () => {
    createProfile({ id: "profile", displayName: "Profile" }, { dataDir });
    const directory = join(dataDir, "profiles", "profile");
    const path = join(directory, "tutor.db");
    const writer = new Database(path);
    try {
      writer.pragma("foreign_keys = OFF");
      writer.exec(`
        CREATE TABLE parent_fixture (id INTEGER PRIMARY KEY);
        CREATE TABLE child_fixture (parent INTEGER REFERENCES parent_fixture(id));
        INSERT INTO child_fixture VALUES (1);
      `);
      unlinkSync(path + "-shm");
      const versions = [path, path + "-wal"].map(file => statSync(file, { bigint: true }).mtimeNs);
      const result = await inspectDoctor({ dataDir, env });
      expect(result.checks).toContainEqual(expect.objectContaining({
        id: "profile", state: "failed", details: expect.objectContaining({ integrityOk: true, foreignKeyViolationCount: 1 }),
      }));
      expect(readdirSync(directory).sort()).toEqual(["tutor.db", "tutor.db-wal"]);
      expect([path, path + "-wal"].map(file => statSync(file, { bigint: true }).mtimeNs)).toEqual(versions);
    } finally {
      writer.close();
    }
  });

  it("validates configured repository JSON, pinned commits, and paths without emitting source data", async () => {
    const repository = join(root, "repository");
    const config = join(root, "repos.json");
    mkdirSync(repository);
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repository, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    git("init");
    writeFileSync(join(repository, "index.ts"), "export const test = true;\n");
    git("add", "index.ts");
    git("-c", "user.name=Doctor Test", "-c", "user.email=doctor@example.test", "commit", "-m", "fixture");
    const commit = git("rev-parse", "HEAD");
    const options = { dataDir, reposConfigPath: config, env };
    const register = (pin: string, file: string) => writeFileSync(config, JSON.stringify({
      repos: { "private-repo-name": { repoPath: repository, commit: pin, allowedPaths: [file] } },
    }));
    register(commit, "index.ts");
    expect((await inspectDoctor(options)).checks).toContainEqual(expect.objectContaining({ id: "repositories", state: "healthy" }));
    for (const [pin, file] of [["0".repeat(40), "index.ts"], [commit, "private-missing-file.ts"]] as const) {
      register(pin, file);
      const result = await inspectDoctor(options);
      expect(result.checks).toContainEqual(expect.objectContaining({ id: "repositories", state: "blocked" }));
      expect(JSON.stringify(result)).not.toMatch(/private-repo-name|private-missing-file|export const test/);
    }
    writeFileSync(config, "invalid-json-private-fixture");
    const failed = await inspectDoctor(options);
    expect(failed.checks).toContainEqual(expect.objectContaining({ id: "repositories", state: "failed" }));
    expect(JSON.stringify(failed)).not.toContain("invalid-json-private-fixture");
  });
});
