import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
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
export { PACKAGED_KNOWLEDGE_DIR } from "./knowledge/resolve-concept-file.js";

export const COMMIT_ID_RE = /^[a-f0-9]{40}$/u;

export const RegisteredRepoConfigSchema = z
  .object({
    repoPath: z.string().trim().min(1),
    commit: z.string().regex(COMMIT_ID_RE, "Expected 40-character lowercase hex Git commit SHA."),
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

/** Shared profile routing. Active selection remains the managed profile resolver's fallback. */
export function resolveRuntimeProfileId(
  profile?: string,
  options: { defaultProfile?: string; env?: NodeJS.ProcessEnv } = {},
): string | undefined {
  return profile ?? (options.defaultProfile?.trim() ||
    (options.env ?? process.env).LEARNING_OS_DEFAULT_PROFILE?.trim() || undefined);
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

export function defaultReposConfigPath(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform === "win32") {
    return resolve(env.APPDATA?.trim() || join(homedir(), "AppData", "Roaming"), "learning-os", "repos.json");
  }
  if (platform === "darwin") {
    return resolve(homedir(), "Library", "Application Support", "learning-os", "repos.json");
  }
  return resolve(env.XDG_CONFIG_HOME?.trim() || join(homedir(), ".config"), "learning-os", "repos.json");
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
  const fallback = options.fallbackDataDir || defaultUserDataDir(env);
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
    dataDir: resolveRuntimeDataDir({ ...overrides, env }),
    knowledgeRoot: resolveRuntimeKnowledgeRoot({ ...overrides, env, fallbackKnowledgeRoot: PACKAGED_KNOWLEDGE_DIR }),
  };
}

export interface ResolveUniversalTeachingConfigOptions {
  getReposConfig?: () => ReposConfig;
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

interface ReposConfigPathOptions {
  reposConfigPath?: string;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
}

export function resolveReposConfigPath(options: ReposConfigPathOptions = {}): {
  path: string | null;
  source: "explicit" | "env" | "none";
} {
  if (options.reposConfigPath !== undefined) {
    const path = options.reposConfigPath.trim();
    if (!path) throw new OperationError("INVALID_CONFIG", "Learning OS reposConfigPath must not be empty.");
    return { path: resolve(resolveBase(options.cwd), path), source: "explicit" };
  }
  const path = (options.env ?? process.env)[LEARNING_OS_REPOS_CONFIG_ENV]?.trim();
  return path ? { path: resolve(resolveBase(options.cwd), path), source: "env" } : { path: null, source: "none" };
}

function parseReposConfig(raw: unknown): ReposConfig {
  const parsed = ReposConfigSchema.safeParse(raw);
  if (!parsed.success) {
    throw new OperationError("INVALID_CONFIG", 'Invalid repos config. Expected { "repos": { ... } } with pinned commits and allowedPaths.');
  }
  const seen = new Set<string>();
  for (const name of Object.keys(parsed.data.repos)) {
    const folded = name.toLowerCase();
    if (seen.has(folded)) {
      throw new OperationError("INVALID_CONFIG", "Invalid repos config. Repository names must be unique ignoring case.");
    }
    seen.add(folded);
  }
  return parsed.data;
}

export function parseReposConfigJson(json: string): ReposConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new OperationError("INVALID_CONFIG", 'Invalid repos config JSON. Expected { "repos": { ... } }.');
  }
  return parseReposConfig(raw);
}

export function loadReposConfig(configPath?: string, cwd?: string): ReposConfig {
  const trimmed = configPath?.trim();
  if (!trimmed) return { repos: {} };
  let json: string;
  try {
    json = readFileSync(resolve(resolveBase(cwd), trimmed), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { repos: {} };
    throw new OperationError("INVALID_CONFIG", "Unable to read the repos config file.");
  }
  return parseReposConfigJson(json);
}

function reposConfigFileVersion(path: string): string | null {
  try {
    const stat = statSync(path);
    if (stat.isFile()) return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
  }
  throw new OperationError("INVALID_CONFIG", "Unable to read the repos config file.");
}

export function createReposConfigReader(options: ReposConfigPathOptions & { reposConfig?: ReposConfig }): {
  getReposConfig(): ReposConfig;
  configPath: string | null;
  isLive: boolean;
} {
  const configPath = options.reposConfig === undefined ? resolveReposConfigPath(options).path : null;
  if (configPath === null) {
    const config = options.reposConfig === undefined ? { repos: {} } : parseReposConfig(options.reposConfig);
    return { configPath, isLive: false, getReposConfig: () => config };
  }

  return {
    configPath,
    isLive: true,
    getReposConfig() {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const version = reposConfigFileVersion(configPath);
        const config = version === null ? { repos: {} } : loadReposConfig(configPath);
        if (reposConfigFileVersion(configPath) !== version) continue;
        return config;
      }
      throw new OperationError("INVALID_CONFIG", "The repos config changed while reading it. Try again.", true);
    },
  };
}

export function resolveUniversalTeachingPathsAndLimits(
  options: ResolveUniversalTeachingConfigOptions = {},
): Omit<UniversalTeachingConfig, "reposConfig"> {
  const env = options.env ?? process.env;
  const knowledge = resolveRuntimeKnowledgeRootWithSource({
    knowledgeRoot: options.knowledgeRoot,
    env,
    cwd: options.cwd,
    fallbackKnowledgeRoot: options.fallbackKnowledgeRoot ?? PACKAGED_KNOWLEDGE_DIR,
  });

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
    maxExcerpts,
    maxSourceBytes,
  };
}

export function resolveUniversalTeachingConfig(options: ResolveUniversalTeachingConfigOptions = {}): UniversalTeachingConfig {
  if (options.getReposConfig) {
    const getReposConfig = options.getReposConfig;
    return { ...resolveUniversalTeachingPathsAndLimits(options), get reposConfig() { return getReposConfig(); } };
  }
  return {
    ...resolveUniversalTeachingPathsAndLimits(options),
    reposConfig: options.reposConfig === undefined
      ? loadReposConfig(resolveReposConfigPath(options).path ?? undefined)
      : parseReposConfig(options.reposConfig),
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
  function hasCheckoutMarker(path: string): boolean {
    const marker = join(path, ".git");
    if (!existsSync(marker)) return false;
    // Linked worktrees use a file. A directory needs a Git HEAD to count as a checkout.
    return !statSync(marker).isDirectory() || existsSync(join(marker, "HEAD"));
  }
  let current = resolve(targetPath);
  // Resolve the nearest existing ancestor as well as the lexical checkout path.
  // This detects a symlink into a checkout, including a not-yet-created store.
  let physical = resolveProspectivePath(current);
  while (true) {
    if (hasCheckoutMarker(physical)) return true;
    const parent = dirname(physical);
    if (parent === physical) break;
    physical = parent;
  }
  while (true) {
    if (hasCheckoutMarker(current)) return true;
    const parent = dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}
