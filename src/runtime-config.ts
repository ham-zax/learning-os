import { existsSync, lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PACKAGED_KNOWLEDGE_DIR } from "./knowledge/resolve-concept-file.js";

export const LEARNING_OS_DATA_DIR_ENV = "LEARNING_OS_DATA_DIR";
export const LEARNING_OS_KNOWLEDGE_ROOT_ENV = "LEARNING_OS_KNOWLEDGE_ROOT";
export const PACKAGED_DATA_DIR = fileURLToPath(new URL("../data", import.meta.url));
export { PACKAGED_KNOWLEDGE_DIR } from "./knowledge/resolve-concept-file.js";

export type RuntimePathSource = "explicit" | "env" | "fallback";

export interface ResolvedRuntimePath {
  path: string;
  source: RuntimePathSource;
}

export interface ResolveRuntimeDataDirOptions {
  dataDir?: string;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  fallbackDataDir?: string;
}

export interface ResolveRuntimeKnowledgeRootOptions {
  knowledgeRoot?: string;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  fallbackKnowledgeRoot?: string;
}

export interface RuntimeConfig {
  dataDir: string;
  dataDirSource: RuntimePathSource;
  knowledgeRoot: string;
  knowledgeRootSource: RuntimePathSource;
  defaultUserDataDir: string;
}

/**
 * Canonical OS/XDG user data directory outside any Git checkout.
 * Operators migrating personal learner state out of a repository checkout
 * should point LEARNING_OS_DATA_DIR here (or to an explicit deployment store).
 */
export function defaultUserDataDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform === "win32") {
    const localAppData = env.LOCALAPPDATA?.trim() || join(homedir(), "AppData", "Local");
    return resolve(localAppData, "learning-os");
  }
  if (platform === "darwin") {
    return resolve(homedir(), "Library", "Application Support", "learning-os");
  }
  const xdg = env.XDG_DATA_HOME?.trim();
  if (xdg) return resolve(xdg, "learning-os");
  return resolve(homedir(), ".local", "share", "learning-os");
}

function resolveBase(cwd?: string): string {
  return cwd ? resolve(cwd) : process.cwd();
}

export function resolveRuntimeDataDirWithSource(
  options: ResolveRuntimeDataDirOptions = {},
): ResolvedRuntimePath {
  const base = resolveBase(options.cwd);
  if (options.dataDir !== undefined) {
    if (!options.dataDir.trim()) {
      throw new Error("Learning OS dataDir must not be empty.");
    }
    return { path: resolve(base, options.dataDir), source: "explicit" };
  }
  const env = options.env ?? process.env;
  const fromEnv = env[LEARNING_OS_DATA_DIR_ENV];
  if (fromEnv?.trim()) {
    return { path: resolve(base, fromEnv), source: "env" };
  }
  const fallback = options.fallbackDataDir || "data";
  return { path: resolve(base, fallback), source: "fallback" };
}

export function resolveRuntimeDataDir(options: ResolveRuntimeDataDirOptions = {}): string {
  return resolveRuntimeDataDirWithSource(options).path;
}

export function resolveRuntimeKnowledgeRootWithSource(
  options: ResolveRuntimeKnowledgeRootOptions = {},
): ResolvedRuntimePath {
  const base = resolveBase(options.cwd);
  if (options.knowledgeRoot !== undefined) {
    if (!options.knowledgeRoot.trim()) {
      throw new Error("Learning OS knowledgeRoot must not be empty.");
    }
    return { path: resolve(base, options.knowledgeRoot), source: "explicit" };
  }
  const env = options.env ?? process.env;
  const fromEnv = env[LEARNING_OS_KNOWLEDGE_ROOT_ENV];
  if (fromEnv?.trim()) {
    return { path: resolve(base, fromEnv), source: "env" };
  }
  const fallback = options.fallbackKnowledgeRoot || "knowledge";
  return { path: resolve(base, fallback), source: "fallback" };
}

export function resolveRuntimeKnowledgeRoot(
  options: ResolveRuntimeKnowledgeRootOptions = {},
): string {
  return resolveRuntimeKnowledgeRootWithSource(options).path;
}

export function resolveRuntimeConfig(
  options: ResolveRuntimeDataDirOptions & ResolveRuntimeKnowledgeRootOptions = {},
): RuntimeConfig {
  const data = resolveRuntimeDataDirWithSource(options);
  const knowledge = resolveRuntimeKnowledgeRootWithSource(options);
  return {
    dataDir: data.path,
    dataDirSource: data.source,
    knowledgeRoot: knowledge.path,
    knowledgeRootSource: knowledge.source,
    defaultUserDataDir: defaultUserDataDir(options.env),
  };
}

/** Resolve the packaged defaults once for each stdio or HTTP server. */
export function resolveMcpRuntimeContextFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  overrides: { allowDbPath?: boolean; dataDir?: string; knowledgeRoot?: string; cwd?: string } = {},
) {
  return {
    ...(overrides.allowDbPath === undefined ? {} : { allowDbPath: overrides.allowDbPath }),
    dataDir: resolveRuntimeDataDir({ ...overrides, env, fallbackDataDir: PACKAGED_DATA_DIR }),
    knowledgeRoot: resolveRuntimeKnowledgeRoot({ ...overrides, env, fallbackKnowledgeRoot: PACKAGED_KNOWLEDGE_DIR }),
  };
}

/** Resolve symlinks before creating any missing path components. */
export function resolveProspectivePath(path: string): string {
  try {
    lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return join(resolveProspectivePath(dirname(path)), basename(path));
  }
  return realpathSync(path);
}

/** Read-only check whether a target path sits inside a Git worktree/checkout. */
export function isPathInsideGitRepo(targetPath: string): boolean {
  let current = resolve(targetPath);
  // Resolve the nearest existing ancestor as well as the lexical checkout path.
  // This detects a symlink into a checkout, including a not-yet-created store.
  let physical = resolveProspectivePath(current);
  while (true) {
    if (existsSync(join(physical, ".git"))) return true;
    const parent = dirname(physical);
    if (parent === physical) break;
    physical = parent;
  }
  while (true) {
    if (existsSync(join(current, ".git"))) return true;
    const parent = dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}
