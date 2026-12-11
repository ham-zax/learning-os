import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, fchmodSync, fstatSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import Database from "better-sqlite3";
import { OperationError } from "../errors.js";
import { validateRepoRegistrationEntry } from "../knowledge/source-access.js";
import {
  defaultReposConfigPath,
  isPathInsideGitRepo,
  parseReposConfigJson,
  resolveProspectivePath,
  resolveReposConfigPath,
  type RegisteredRepoConfig,
  type ReposConfig,
} from "../runtime-config.js";

const REPO_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/u;
const LOCK_TIMEOUT_MS = 5000;

interface RegistryMutation {
  configPath?: string;
  dataDir?: string;
  name: string;
  expectedConfigSha256?: string;
  allowInsideGitRepo?: boolean;
}

function registryPath(configPath?: string): string {
  return resolveReposConfigPath({ reposConfigPath: configPath }).path ?? defaultReposConfigPath();
}

function isWithin(parent: string, path: string): boolean {
  const rel = relative(parent, path);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function writableRegistryPath({ configPath, dataDir, allowInsideGitRepo }: RegistryMutation): string {
  const requested = registryPath(configPath);
  const physical = resolveProspectivePath(requested);
  if (dataDir !== undefined && (
    isWithin(resolve(dataDir), requested) || isWithin(resolveProspectivePath(resolve(dataDir)), physical)
  )) {
    throw new OperationError("UNSAFE_CONFIG_PATH", "Store the repos config outside the learner data directory.");
  }
  if (!allowInsideGitRepo && isPathInsideGitRepo(requested)) {
    throw new OperationError("UNSAFE_CONFIG_PATH", "Store the repos config outside Git checkouts.");
  }
  return physical;
}

function sha256(data: Buffer | string): string {
  return createHash("sha256").update(data).digest("hex");
}

function readRegistry(configPath: string): { config: ReposConfig; configSha256: string } {
  let bytes: Buffer;
  try {
    bytes = readFileSync(configPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { config: { repos: {} }, configSha256: sha256("") };
    }
    throw new OperationError("INVALID_CONFIG", "Unable to read the repos config file.");
  }
  return { config: parseReposConfigJson(bytes.toString("utf8")), configSha256: sha256(bytes) };
}

function checkExpectedHash(actual: string, expected?: string): void {
  if (expected !== undefined && actual !== expected) {
    throw new OperationError("CONFIG_CONFLICT", "The repos config changed. List repositories before retrying.", true);
  }
}

function findName(config: ReposConfig, name: string): string | undefined {
  const matches = Object.keys(config.repos).filter((key) => key.toLowerCase() === name.toLowerCase());
  if (matches.length > 1) throw new OperationError("AMBIGUOUS_REPO", `More than one repository matches ${name}.`);
  return matches[0];
}

function requireName(config: ReposConfig, name: string): string {
  const existing = findName(config, name);
  if (existing === undefined) throw new OperationError("REPO_NOT_FOUND", `Repository ${name} is not registered.`);
  return existing;
}

function syncPath(path: string): void {
  const descriptor = openSync(path, "r");
  try {
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

function writeRegistry(configPath: string, config: ReposConfig): string {
  const json = `${JSON.stringify(config, null, 2)}\n`;
  const tempFile = `${configPath}.tmp-${randomUUID()}`;
  const descriptor = openSync(tempFile, "wx", 0o600);
  try {
    try {
      writeFileSync(descriptor, json);
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
    renameSync(tempFile, configPath);
    syncPath(dirname(configPath));
  } finally {
    rmSync(tempFile, { force: true });
  }
  return sha256(json);
}

function withRegistryLock<T>(configPath: string, operation: () => T): T {
  mkdirSync(dirname(configPath), { recursive: true, mode: 0o700 });
  const lockPath = `${configPath}.lock.db`;
  const descriptor = openSync(lockPath, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
  try {
    const stat = fstatSync(descriptor);
    if (!stat.isFile() || stat.nlink !== 1) {
      throw new OperationError("UNSAFE_CONFIG_PATH", "The repos config lock must be a regular file with one link.");
    }
    fchmodSync(descriptor, 0o600);
  } finally {
    closeSync(descriptor);
  }
  const lock = new Database(lockPath, { timeout: LOCK_TIMEOUT_MS });
  try {
    lock.pragma(`busy_timeout = ${LOCK_TIMEOUT_MS}`);
    return lock.transaction(operation).immediate();
  } finally {
    lock.close();
  }
}

async function validateEntry(entry: RegisteredRepoConfig): Promise<RegisteredRepoConfig> {
  const checked = await validateRepoRegistrationEntry(entry);
  return {
    repoPath: checked.resolvedRepoPath,
    commit: checked.commit,
    allowedPaths: checked.validatedPaths,
    entryPoints: checked.entryPoints,
  };
}

export async function registerRepository(options: RegistryMutation & RegisteredRepoConfig) {
  const { name, repoPath, commit, allowedPaths, entryPoints, expectedConfigSha256 } = options;
  if (!REPO_NAME_RE.test(name)) {
    throw new OperationError("INVALID_REPO_REGISTRATION", "Use a repository name of 1 to 64 lowercase letters, digits, dots, underscores or hyphens, starting with a letter or digit.");
  }
  const configPath = writableRegistryPath(options);
  const entry = await validateEntry({ repoPath, commit, allowedPaths, entryPoints });
  return withRegistryLock(configPath, () => {
    const { config, configSha256 } = readRegistry(configPath);
    checkExpectedHash(configSha256, expectedConfigSha256);
    if (findName(config, name) !== undefined) {
      throw new OperationError("REPO_ALREADY_REGISTERED", `Repository ${name} is already registered. Use updateRepositoryRevision to change its revision.`);
    }
    config.repos[name] = entry;
    return { action: "added" as const, name, entry, configPath, configSha256: writeRegistry(configPath, config) };
  });
}

export function listRegisteredRepositories(options: { configPath?: string } = {}) {
  const configPath = registryPath(options.configPath);
  const { config, configSha256 } = readRegistry(configPath);
  const repos = Object.keys(config.repos).sort().map((name) => ({ name, ...config.repos[name]! }));
  return { configPath, configSha256, repos };
}

export async function updateRepositoryRevision(options: RegistryMutation & {
  commit: string;
  allowedPaths?: string[];
  entryPoints?: string[];
}) {
  const configPath = writableRegistryPath(options);
  const before = readRegistry(configPath);
  checkExpectedHash(before.configSha256, options.expectedConfigSha256);
  const name = requireName(before.config, options.name);
  const previous = before.config.repos[name]!;
  // Git reads happen before acquiring the writer lock. Check the validated base again under the lock.
  const entry = await validateEntry({
    repoPath: previous.repoPath,
    commit: options.commit,
    allowedPaths: options.allowedPaths ?? previous.allowedPaths,
    entryPoints: options.entryPoints ?? previous.entryPoints,
  });
  return withRegistryLock(configPath, () => {
    const { config, configSha256 } = readRegistry(configPath);
    checkExpectedHash(configSha256, options.expectedConfigSha256);
    if (findName(config, options.name) !== name || JSON.stringify(config.repos[name]) !== JSON.stringify(previous)) {
      throw new OperationError("CONFIG_CONFLICT", `Repository ${name} changed during validation. List repositories before retrying.`, true);
    }
    config.repos[name] = entry;
    return {
      action: "updated" as const, name, previousCommit: previous.commit, entry, configPath,
      configSha256: writeRegistry(configPath, config),
    };
  });
}

export function removeRegisteredRepository(options: RegistryMutation) {
  const configPath = writableRegistryPath(options);
  return withRegistryLock(configPath, () => {
    const { config, configSha256 } = readRegistry(configPath);
    checkExpectedHash(configSha256, options.expectedConfigSha256);
    const name = requireName(config, options.name);
    delete config.repos[name];
    return { action: "removed" as const, name, configPath, configSha256: writeRegistry(configPath, config) };
  });
}
