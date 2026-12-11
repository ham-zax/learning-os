import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import Database from "better-sqlite3";
import { inspectProfileHealth } from "../diagnostics.js";
import { validateRepoRegistrationEntry } from "../knowledge/source-access.js";
import { buildPublicToolCatalog } from "../mcp/catalog.js";
import { parseIntentJournal, summarizeIntentJournal } from "../operations/intent-store.js";
import { getActiveProfile, inspectLearnerStore, listProfiles } from "../profile/index.js";
import {
  createReposConfigReader, PACKAGED_KNOWLEDGE_DIR, resolveProspectivePath, resolveReposConfigPath,
  resolveRuntimeConfig,
} from "../runtime-config.js";
import { resolveRuntimeIdentity } from "../runtime-identity.js";
import { teachingContractSha256, teachingContractVersion } from "../teacher-guidance.js";
import { readPackageVersion, resolveStdioLaunch } from "./setup.js";

type State = "healthy" | "not_configured" | "warning" | "blocked" | "failed";

interface Check {
  id: string;
  state: State;
  message: string;
  details?: Record<string, unknown>;
}

interface DoctorOptions {
  dataDir?: string;
  knowledgeRoot?: string;
  fallbackKnowledgeRoot?: string;
  reposConfigPath?: string;
  profile?: string;
  mcp?: boolean;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
}

const severity: Record<State, number> = { healthy: 0, not_configured: 1, warning: 2, blocked: 3, failed: 4 };

function optionalStat(path: string) {
  return lstatSync(path, { throwIfNoEntry: false });
}

function withTemporaryStore<T>(dataDir: string, operation: (path: string) => T): T {
  const relativeTemp = relative(resolveProspectivePath(dataDir), resolveProspectivePath(tmpdir()));
  if (relativeTemp === "" || (relativeTemp !== ".." && !relativeTemp.startsWith(`..${sep}`) && !isAbsolute(relativeTemp))) {
    throw new Error("Temporary storage is inside the learner store.");
  }
  const temporary = mkdtempSync(join(tmpdir(), "learning-os-doctor-"));
  try {
    return operation(temporary);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

function fileVersion(path: string): string | null {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile()) throw new Error("Unsafe database file.");
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
}

function snapshotHealth(dataDir: string, profileId: string) {
  const source = join(dataDir, "profiles", profileId, "tutor.db");
  const files = [source, source + "-wal", source + "-journal"];
  if (!optionalStat(join(dataDir, "profiles", profileId))?.isDirectory()) throw new Error("Unsafe profile directory.");
  const versions = files.map(fileVersion);
  if (!versions[0]) throw new Error("Database is missing.");
  // Opening even a read-only WAL database can create or change its SHM file.
  // Copy the database and journals, then let SQLite open only the private copies.
  return withTemporaryStore(dataDir, temporary => {
    const directory = join(temporary, "profiles", profileId);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const target = join(directory, "tutor.db");
    const targets = [target, target + "-wal", target + "-journal"];
    for (const [index, path] of files.entries()) {
      if (versions[index] !== null) copyFileSync(path, targets[index]!);
    }
    if (files.some((path, index) => fileVersion(path) !== versions[index])) return null;
    writeFileSync(join(temporary, "profiles", "registry.json"), JSON.stringify({
      version: 1,
      activeProfileId: profileId,
      profiles: [{ id: profileId, displayName: "Doctor", description: null, createdAt: new Date(0).toISOString() }],
    }), { mode: 0o600, flag: "wx" });
    return inspectProfileHealth(profileId, { dataDir: temporary });
  });
}

function inspectJournal(dataDir: string, registered: ReadonlySet<string> | undefined, report: (check: Check) => void) {
  const path = join(dataDir, "intent-bindings.json");
  try {
    const stat = optionalStat(path);
    if (!stat) {
      report({ id: "journal", state: "not_configured", message: "No operation journal exists." });
    } else {
      if (!stat.isFile()) throw new Error();
      const summary = summarizeIntentJournal(parseIntentJournal(readFileSync(path), registered));
      report({
        id: "journal", state: summary.pendingOperationCount ? "warning" : "healthy",
        message: summary.pendingOperationCount ? "The matching runtime must reconcile pending operations." : "The operation journal is valid.",
        details: summary,
      });
    }
  } catch {
    report({ id: "journal", state: "failed", message: "The operation journal is unreadable, invalid, or references missing profiles." });
  }

  try {
    const marker = `${path}.lock`;
    const stat = optionalStat(marker);
    if (!stat) {
      report({ id: "journal_owner", state: "healthy", message: "No journal ownership marker exists." });
      return;
    }
    if (!stat.isFile()) throw new Error();
    const owner = JSON.parse(readFileSync(marker, "utf8")) as { pid?: unknown; token?: unknown } | null;
    if (typeof owner?.pid !== "number" || !Number.isSafeInteger(owner.pid) || owner.pid <= 0 ||
        owner.pid > 0x7fffffff || typeof owner.token !== "string" || !owner.token) throw new Error();
    let alive = true;
    try {
      process.kill(owner.pid, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") alive = false;
      else if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
    }
    report({
      id: "journal_owner", state: alive ? "warning" : "blocked",
      message: alive ? "The journal ownership marker names a live process." : "The journal ownership marker is stale.",
    });
  } catch {
    report({ id: "journal_owner", state: "blocked", message: "The journal ownership marker is unreadable or invalid." });
  }
}

function inspectStore(runtime: ReturnType<typeof resolveRuntimeConfig>, options: DoctorOptions, report: (check: Check) => void) {
  const { dataDir, dataDirSource } = runtime;
  const target = { path: dataDir, source: dataDirSource };
  const selected = options.profile ?? (options.env ?? process.env).LEARNING_OS_DEFAULT_PROFILE?.trim();
  try {
    const stat = statSync(dataDir, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw new Error();
    if (!stat) {
      report({ id: "store", state: "not_configured", message: "The learner store directory does not exist.", details: target });
      if (selected) report({ id: "profile_override", state: "blocked", message: "The profile override is not registered." });
      return;
    }
  } catch {
    report({ id: "store", state: "failed", message: "The learner store path is unreadable or is not a directory.", details: target });
    return;
  }

  const profilesDir = join(dataDir, "profiles");
  let profiles: string[];
  let unregistered: string[];
  let active: string | null | undefined;
  try {
    const store = inspectLearnerStore({ dataDir });
    profiles = store.profiles.map(profile => profile.id);
    unregistered = store.unregisteredProfileDirectories;
    active = store.activeProfileId;
    report({
      id: "store", state: store.insideGitRepo ? "warning" : store.registryPresent ? "healthy" : "not_configured",
      message: store.insideGitRepo ? "The learner store is inside a Git checkout." :
        store.registryPresent ? "The learner registry is readable." : "No learner registry exists.",
      details: { ...target, profileCount: profiles.length, insideGitRepo: store.insideGitRepo },
    });
  } catch {
    // Invalid journal contents or one unsafe database can prevent the full inventory.
    // Read the registry independently so unrelated profiles still receive health checks.
    try {
      const dir = optionalStat(profilesDir);
      const registry = join(profilesDir, "registry.json");
      if (dir && !dir.isDirectory()) throw new Error();
      const file = optionalStat(registry);
      if (file && !file.isFile()) throw new Error();
      profiles = listProfiles({ dataDir }).map(profile => profile.id);
      unregistered = dir ? readdirSync(profilesDir, { withFileTypes: true })
        .filter(entry => (entry.isDirectory() || entry.isSymbolicLink()) && !profiles.includes(entry.name))
        .map(entry => entry.name) : [];
    } catch {
      report({ id: "store", state: "failed", message: "The learner registry is unreadable or invalid.", details: target });
      inspectJournal(dataDir, undefined, report);
      return;
    }
    report({ id: "store", state: "warning", message: "The full store inventory could not complete.", details: target });
    try {
      active = getActiveProfile({ dataDir })?.id ?? null;
    } catch {
      active = undefined;
      report({ id: "selection", state: "failed", message: "The active profile is not registered." });
    }
  }

  if (typeof active === "string") {
    report({ id: "selection", state: "healthy", message: "The active profile is registered.", details: { activeProfileId: active } });
  } else if (active === null) {
    report({
      id: "selection", state: profiles.length ? "warning" : "not_configured",
      message: "No active profile is selected.",
    });
  }
  if (selected) {
    report({
      id: "profile_override", state: profiles.includes(selected) ? "healthy" : "blocked",
      message: profiles.includes(selected) ? "The profile override is registered." : "The profile override is not registered.",
    });
  }

  for (const id of profiles) {
    try {
      const directory = join(profilesDir, id);
      if (optionalStat(directory)?.isDirectory() && optionalStat(join(directory, ".provisioning.json"))) {
        report({
          id: "provisioning", state: "blocked", message: "A registered profile has an incomplete provisioning marker.",
          details: { profileId: id },
        });
      }
      const health = snapshotHealth(dataDir, id);
      if (health === null) {
        report({ id: "profile", state: "blocked", message: "The database changed during inspection. Retry when idle.", details: { profileId: id } });
        continue;
      }
      report({
        id: "profile", state: health.healthy ? "healthy" : "failed",
        message: health.healthy ? "Profile database schema and integrity checks passed." : "Profile database schema or integrity checks failed.",
        details: {
          profileId: id, schemaVersion: health.schemaVersion, expectedSchemaVersion: health.expectedSchemaVersion,
          integrityOk: health.integrity.length === 1 && health.integrity[0] === "ok",
          foreignKeyViolationCount: health.foreignKeyViolationCount,
        },
      });
    } catch {
      report({ id: "profile", state: "failed", message: "The profile database could not be inspected.", details: { profileId: id } });
    }
  }
  if (unregistered.length) {
    let markers = 0;
    for (const name of unregistered) {
      const directory = join(profilesDir, name);
      try {
        if (optionalStat(directory)?.isDirectory() && optionalStat(join(directory, ".provisioning.json"))) markers++;
      } catch {
        report({ id: "provisioning", state: "failed", message: "An unregistered profile directory could not be inspected." });
      }
    }
    report({
      id: "provisioning", state: "blocked",
      message: markers ? "An unpublished profile has an incomplete provisioning marker." : "Unregistered profile directories need inspection.",
      details: { unregisteredCount: unregistered.length, markerCount: markers },
    });
  }
  inspectJournal(dataDir, new Set(profiles), report);
}

async function inspectRepositories(options: DoctorOptions): Promise<Check> {
  try {
    const config = resolveReposConfigPath(options);
    if (!config.path) return { id: "repositories", state: "not_configured", message: "No repository config is set." };
    if (!statSync(config.path, { throwIfNoEntry: false })?.isFile()) {
      return { id: "repositories", state: "blocked", message: "The configured repository file is missing or is not a file." };
    }
    const { repos } = createReposConfigReader(options).getReposConfig();
    const entries = Object.values(repos);
    let invalidCount = 0;
    for (const entry of entries) {
      try {
        await validateRepoRegistrationEntry(entry);
      } catch {
        invalidCount++;
      }
    }
    return {
      id: "repositories", state: invalidCount ? "blocked" : entries.length ? "healthy" : "not_configured",
      message: invalidCount ? "A repository has an invalid pin, allowed path, or entry point." :
        entries.length ? "Repository pins and allowed paths passed validation." : "No repositories are registered.",
      details: { count: entries.length, invalidCount, source: config.source },
    };
  } catch {
    return { id: "repositories", state: "failed", message: "The configured repository file is unreadable or invalid." };
  }
}

function inspectMcp(dataDir: string, version: string | undefined): Check {
  try {
    const { command, args } = resolveStdioLaunch();
    if (!version || !statSync(args.at(-1)!, { throwIfNoEntry: false })?.isFile()) {
      return { id: "mcp", state: "blocked", message: "The package version or MCP entry point is unavailable." };
    }
    const toolCount = withTemporaryStore(dataDir, temporary => {
      const requests = [
        { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "learning-os-doctor", version } } },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: 2, method: "tools/list" },
      ];
      const child = spawnSync(command, args, {
        cwd: temporary,
        env: {
          PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
          LEARNING_OS_DATA_DIR: temporary, LEARNING_OS_KNOWLEDGE_ROOT: PACKAGED_KNOWLEDGE_DIR,
        },
        input: requests.map(request => JSON.stringify(request)).join("\n") + "\n",
        encoding: "utf8", timeout: 10_000, maxBuffer: 1024 * 1024,
      });
      if (child.status !== 0 || child.error) throw new Error();
      const lines = child.stdout.trim().split("\n");
      if (lines.length !== 2) throw new Error();
      const hello = JSON.parse(lines[0]!);
      const list = JSON.parse(lines[1]!);
      const expected = buildPublicToolCatalog().map(tool => tool.name).sort();
      const names = Array.isArray(list?.result?.tools) ? list.result.tools.map((tool: { name?: unknown }) => tool?.name).sort() : [];
      if (hello?.jsonrpc !== "2.0" || hello.id !== 1 || hello.error ||
          hello.result?.protocolVersion !== "2025-11-25" || hello.result?.serverInfo?.name !== "learning-os" ||
          hello.result?.serverInfo?.version !== version || list?.jsonrpc !== "2.0" || list.id !== 2 ||
          list.error || JSON.stringify(names) !== JSON.stringify(expected)) throw new Error();
      return names.length;
    });
    return { id: "mcp", state: "healthy", message: "The stdio MCP process completed discovery.", details: { toolCount } };
  } catch {
    return { id: "mcp", state: "failed", message: "The isolated stdio MCP process could not complete discovery." };
  }
}

export async function inspectDoctor(options: DoctorOptions = {}) {
  const checks: Check[] = [];
  const report = (check: Check) => { checks.push(check); };
  const major = Number(process.versions.node.split(".")[0]);
  report({
    id: "node", state: major === 22 || major === 24 ? "healthy" : major < 22 ? "blocked" : "warning",
    message: major === 22 || major === 24 ? "This Node major is supported." : "Learning OS tests Node 22 and 24.",
    details: { version: process.versions.node },
  });
  try {
    const db = new Database(":memory:");
    try {
      const row = db.prepare("SELECT sqlite_version() AS version").get() as { version: string };
      report({ id: "sqlite", state: "healthy", message: "Native SQLite loaded.", details: { version: row.version } });
    } finally {
      db.close();
    }
  } catch {
    report({ id: "sqlite", state: "failed", message: "The native SQLite binding could not be loaded." });
  }

  let version: string | undefined;
  try {
    version = readPackageVersion();
    const coreRevision = resolveRuntimeIdentity({ env: options.env, version, contract: teachingContractSha256 });
    // The canonical identity accepts arbitrary environment or manifest text.
    // Report unknown formats by fingerprint so accidental credentials stay private.
    const revision = /^(?:[a-f0-9]{40}|sha256:[a-f0-9]{64})$/u.test(coreRevision)
      ? { coreRevision }
      : { coreRevisionFingerprint: `sha256:${createHash("sha256").update(coreRevision).digest("hex")}` };
    report({
      id: "identity", state: "healthy", message: "Package, runtime, and teaching contract identities resolved.",
      details: { packageVersion: version, ...revision, contractVersion: teachingContractVersion, contractSha256: teachingContractSha256 },
    });
  } catch {
    report({ id: "identity", state: "failed", message: "The package or runtime identity could not be resolved." });
  }

  let runtime: ReturnType<typeof resolveRuntimeConfig> | undefined;
  try {
    runtime = resolveRuntimeConfig({ ...options, fallbackKnowledgeRoot: options.fallbackKnowledgeRoot ?? PACKAGED_KNOWLEDGE_DIR });
  } catch {
    report({ id: "runtime_config", state: "failed", message: "Learning OS could not resolve the runtime paths." });
  }

  if (runtime) {
    try {
      if (!statSync(runtime.knowledgeRoot).isDirectory()) throw new Error();
      const entries = readdirSync(runtime.knowledgeRoot);
      report({
        id: "knowledge", state: entries.length ? "healthy" : "warning",
        message: entries.length ? "The knowledge root is readable." : "The knowledge root is empty.",
        details: { path: runtime.knowledgeRoot, source: runtime.knowledgeRootSource },
      });
    } catch {
      report({
        id: "knowledge", state: "blocked", message: "The knowledge root is missing or unreadable.",
        details: { path: runtime.knowledgeRoot, source: runtime.knowledgeRootSource },
      });
    }
    inspectStore(runtime, options, report);
  }
  report(await inspectRepositories(options));
  if (options.mcp && runtime) report(inspectMcp(runtime.dataDir, version));

  const highest = checks.reduce<State>((state, check) => severity[check.state] > severity[state] ? check.state : state, "healthy");
  const needsStore = checks.some(check => check.state === "not_configured" && ["store", "selection"].includes(check.id));
  const state = severity[highest] >= severity.warning ? highest : needsStore ? "not_configured" : "healthy";
  return { state, exitCode: severity[state] >= severity.blocked ? 1 : 0, checks };
}
