import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { OperationError } from "./errors.js";
import { PACKAGED_KNOWLEDGE_DIR } from "./knowledge/resolve-concept-file.js";

export const LEARNING_OS_DATA_DIR_ENV = "LEARNING_OS_DATA_DIR";
export const LEARNING_OS_KNOWLEDGE_ROOT_ENV = "LEARNING_OS_KNOWLEDGE_ROOT";
export const LEARNING_OS_REPOS_CONFIG_ENV = "LEARNING_OS_REPOS_CONFIG";
export const LEARNING_OS_MAX_EXCERPTS_ENV = "LEARNING_OS_MAX_EXCERPTS";
export const LEARNING_OS_MAX_SOURCE_BYTES_ENV = "LEARNING_OS_MAX_SOURCE_BYTES";
export const DEFAULT_MAX_EXCERPTS = 3;
export const DEFAULT_MAX_SOURCE_BYTES = 12 * 1024;
export const PACKAGED_DATA_DIR = fileURLToPath(new URL("../data", import.meta.url));
export { PACKAGED_KNOWLEDGE_DIR } from "./knowledge/resolve-concept-file.js";

const COMMIT_SHA_RE = /^[a-f0-9]{40}$/u;

export const RegisteredRepoConfigSchema = z
  .object({
    repoPath: z.string().trim().min(1),
    commit: z.string().regex(COMMIT_SHA_RE, "Expected 40-character lowercase hex Git commit SHA."),
    allowedPaths: z.array(z.string().min(1)),
    entryPoints: z.array(z.string().min(1)).optional(),
  })
  .strict();

export const ReposConfigSchema = z
  .object({
    repos: z.record(z.string().min(1), RegisteredRepoConfigSchema),
  })
  .strict();

export type RegisteredRepoConfig = z.infer<typeof RegisteredRepoConfigSchema>;
export type ReposConfig = z.infer<typeof ReposConfigSchema>;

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

export interface ResolveUniversalTeachingConfigOptions {
  knowledgeRoot?: string;
  reposConfig?: ReposConfig;
  reposConfigPath?: string;
  maxExcerpts?: number;
  maxSourceBytes?: number;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  fallbackKnowledgeRoot?: string;
}

export interface UniversalTeachingConfig {
  knowledgeRoot: string;
  knowledgeRootSource: RuntimePathSource;
  reposConfig: ReposConfig;
  maxExcerpts: number;
  maxSourceBytes: number;
}

function parseBoundedPositiveLimit(value: unknown, cap: number): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? Math.min(parsed, cap) : cap;
}

/**
 * Load and validate a registered-repositories JSON config file.
 * Returns `{ repos: {} }` when no path is given or the file does not exist.
 * Throws `OperationError("INVALID_CONFIG")` on malformed JSON or invalid schema.
 */
export function loadReposConfig(configPath?: string, cwd?: string): ReposConfig {
  if (!configPath) return { repos: {} };
  const trimmed = configPath.trim();
  if (!trimmed) return { repos: {} };
  const absPath = resolve(resolveBase(cwd), trimmed);
  if (!existsSync(absPath)) return { repos: {} };

  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(absPath, "utf8"));
  } catch {
    throw new OperationError("INVALID_CONFIG", 'Invalid repos config JSON. Expected { "repos": { ... } }.');
  }
  const parsed = ReposConfigSchema.safeParse(raw);
  if (!parsed.success) {
    throw new OperationError("INVALID_CONFIG", 'Invalid repos config. Expected { "repos": { ... } } with pinned commits and allowedPaths.');
  }
  return parsed.data;
}

export function resolveUniversalTeachingConfig(
  options: ResolveUniversalTeachingConfigOptions = {},
): UniversalTeachingConfig {
  const env = options.env ?? process.env;
  const knowledge = resolveRuntimeKnowledgeRootWithSource({
    knowledgeRoot: options.knowledgeRoot,
    env,
    cwd: options.cwd,
    fallbackKnowledgeRoot: options.fallbackKnowledgeRoot ?? PACKAGED_KNOWLEDGE_DIR,
  });

  let reposConfig: ReposConfig;
  if (options.reposConfig !== undefined) {
    const parsed = ReposConfigSchema.safeParse(options.reposConfig);
    if (!parsed.success) {
      throw new OperationError("INVALID_CONFIG", 'Invalid repos config. Expected { "repos": { ... } } with pinned commits and allowedPaths.');
    }
    reposConfig = parsed.data;
  } else {
    const configPath = options.reposConfigPath !== undefined
      ? options.reposConfigPath
      : env[LEARNING_OS_REPOS_CONFIG_ENV]?.trim() || undefined;
    if (options.reposConfigPath !== undefined && !options.reposConfigPath.trim()) {
      throw new OperationError("INVALID_CONFIG", "Learning OS reposConfigPath must not be empty.");
    }
    reposConfig = loadReposConfig(configPath, options.cwd);
  }

  const maxExcerpts = parseBoundedPositiveLimit(
    options.maxExcerpts ?? env[LEARNING_OS_MAX_EXCERPTS_ENV],
    DEFAULT_MAX_EXCERPTS,
  );
  const maxSourceBytes = parseBoundedPositiveLimit(
    options.maxSourceBytes ?? env[LEARNING_OS_MAX_SOURCE_BYTES_ENV],
    DEFAULT_MAX_SOURCE_BYTES,
  );

  return {
    knowledgeRoot: knowledge.path,
    knowledgeRootSource: knowledge.source,
    reposConfig,
    maxExcerpts,
    maxSourceBytes,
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
