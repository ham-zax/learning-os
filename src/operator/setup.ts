import { randomUUID } from "node:crypto";
import {
  chmodSync, linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "node:url";
import {
  defaultReposConfigPath, PACKAGED_KNOWLEDGE_DIR, resolveProspectivePath, resolveReposConfigPath, resolveRuntimeConfig,
} from "../runtime-config.js";

const packageRoot = fileURLToPath(new URL("../../", import.meta.url));
const skillSource = join(packageRoot, "skills", "learning-os-teacher");
export function resolveStdioLaunch(): { command: string; args: string[] } {
  if (extname(fileURLToPath(import.meta.url)) === ".ts") {
    const loader = createRequire(import.meta.url).resolve("tsx");
    return { command: process.execPath, args: ["--import", loader, join(packageRoot, "src", "mcp-server.ts")] };
  }
  return { command: process.execPath, args: [join(packageRoot, "dist", "mcp-server.js")] };
}

export function readPackageVersion(): string {
  const { version } = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8")) as { version?: unknown };
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/u.test(version)) {
    throw new Error("Learning OS package version is invalid.");
  }
  return version;
}

export class SetupError extends Error {}

interface SetupOptions {
  dataDir?: string;
  reposConfigPath?: string;
  clientConfig?: string;
  skillDestination?: string;
  confirm?: boolean;
  dryRun?: boolean;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
}

type Change = "pending" | "unchanged" | "written";
type ServerEntry = { command: string; args: string[]; env: Record<string, string> };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function entryStat(path: string) {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function contains(parent: string, path: string): boolean {
  const rel = relative(parent, path);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function destination(value: string, cwd: string | undefined, dataDir: string): string {
  if (!value.trim()) throw new SetupError("Setup destinations must not be empty.");
  const path = resolve(cwd ?? process.cwd(), value);
  const physical = resolveProspectivePath(path);
  const physicalStore = resolveProspectivePath(dataDir);
  if (contains(physicalStore, physical) || contains(physical, physicalStore) ||
      contains(dataDir, path) || contains(path, dataDir)) {
    throw new SetupError("Choose setup destinations outside the learner store.");
  }
  if (!statSync(dirname(path), { throwIfNoEntry: false })?.isDirectory()) {
    throw new SetupError("The destination parent must be an existing directory.");
  }
  return path;
}

function readClientConfig(path: string, server: ServerEntry) {
  const stat = entryStat(path);
  if (stat && (!stat.isFile() || stat.nlink !== 1)) {
    throw new SetupError("Client config must be a regular JSON file with one link.");
  }
  const bytes = stat ? readFileSync(path) : null;
  let json: unknown = {};
  if (bytes) {
    try {
      json = JSON.parse(bytes.toString("utf8"));
    } catch {
      throw new SetupError("Client config contains invalid JSON.");
    }
  }
  if (!isRecord(json)) throw new SetupError("Client config must contain a JSON object.");
  const servers = Object.hasOwn(json, "mcpServers") ? json.mcpServers : {};
  if (!isRecord(servers)) throw new SetupError("Client config mcpServers must be a JSON object.");

  const names = Object.keys(servers).filter(name => name.toLowerCase() === "learning-os");
  if (names.length === 1 && names[0] === "learning-os" && isDeepStrictEqual(servers["learning-os"], server)) {
    return null;
  }
  if (names.length > 0) throw new SetupError("Client config already contains a different Learning OS entry.");
  return {
    bytes, mode: stat ? stat.mode & 0o777 : 0o600,
    updated: `${JSON.stringify({ ...json, mcpServers: { ...servers, "learning-os": server } }, null, 2)}\n`,
  };
}

function installClientConfig(path: string, server: ServerEntry): Change {
  const lock = `${path}.learning-os-setup.lock`;
  try {
    mkdirSync(lock, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new SetupError("Another setup owns the client config lock.");
    throw error;
  }
  const temporary = join(lock, randomUUID());
  try {
    const plan = readClientConfig(path, server);
    if (plan === null) return "unchanged";
    writeFileSync(temporary, plan.updated, { flag: "wx", mode: 0o600 });
    chmodSync(temporary, plan.mode);
    if (plan.bytes === null) {
      linkSync(temporary, path);
    } else {
      const current = readClientConfig(path, server);
      if (current === null) return "unchanged";
      if (!current.bytes?.equals(plan.bytes) || current.mode !== plan.mode) {
        throw new SetupError("Client config changed during setup. Inspect it before retrying.");
      }
      renameSync(temporary, path);
    }
    return "written";
  } finally {
    rmSync(temporary, { force: true });
    rmdirSync(lock);
  }
}

interface SkillTree {
  directories: string[];
  files: Map<string, Buffer>;
}

function readSkill(path: string): SkillTree {
  const tree: SkillTree = { directories: [], files: new Map() };
  function visit(subdir: string) {
    const directory = join(path, subdir);
    if (!lstatSync(directory).isDirectory()) throw new SetupError("Teacher skill destination contains an unsafe entry.");
    for (const name of readdirSync(directory).sort()) {
      const relativePath = join(subdir, name);
      const full = join(path, relativePath);
      const stat = lstatSync(full);
      if (stat.isDirectory()) {
        tree.directories.push(relativePath);
        visit(relativePath);
      } else if (stat.isFile() && stat.nlink === 1) {
        tree.files.set(relativePath, readFileSync(full));
      } else {
        throw new SetupError("Teacher skill directory contains an unsafe entry.");
      }
    }
  }
  visit("");
  return tree;
}

function skillNeedsInstall(path: string, source: SkillTree): boolean {
  if (!entryStat(path)) return true;
  if (isDeepStrictEqual(readSkill(path), source)) return false;
  throw new SetupError("Teacher skill destination already contains different files.");
}

function installSkill(path: string, source: SkillTree): Change {
  if (!skillNeedsInstall(path, source)) return "unchanged";
  try {
    mkdirSync(path, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new SetupError("Teacher skill destination changed during setup. Inspect it before retrying.");
    }
    throw error;
  }
  try {
    for (const directory of source.directories) mkdirSync(join(path, directory), { mode: 0o700 });
    for (const [file, bytes] of source.files) writeFileSync(join(path, file), bytes, { mode: 0o600, flag: "wx" });
  } catch (error) {
    rmSync(path, { recursive: true, force: true });
    throw error;
  }
  return "written";
}

export function inspectSetup(options: SetupOptions = {}) {
  const { confirm, dryRun, cwd, env } = options;
  if (confirm && !dryRun && options.clientConfig === undefined && options.skillDestination === undefined) {
    throw new SetupError("Use --confirm with --client-config or --skill-destination.");
  }
  const runtime = resolveRuntimeConfig({ ...options, fallbackKnowledgeRoot: PACKAGED_KNOWLEDGE_DIR });
  const repos = resolveReposConfigPath(options);
  const server: ServerEntry = {
    ...resolveStdioLaunch(),
    env: { LEARNING_OS_DATA_DIR: runtime.dataDir, LEARNING_OS_KNOWLEDGE_ROOT: runtime.knowledgeRoot },
  };
  if (repos.path) server.env.LEARNING_OS_REPOS_CONFIG = repos.path;

  const configPath = options.clientConfig === undefined ? undefined : destination(options.clientConfig, cwd, runtime.dataDir);
  const skillPath = options.skillDestination === undefined ? undefined : destination(options.skillDestination, cwd, runtime.dataDir);
  for (const path of [configPath, skillPath]) {
    if (!path) continue;
    const physical = resolveProspectivePath(path);
    if (contains(resolveProspectivePath(skillSource), physical) ||
        (repos.path && contains(physical, resolveProspectivePath(repos.path)))) {
      throw new SetupError("A setup destination conflicts with the maintained skill or repository config.");
    }
  }
  if (configPath && skillPath) {
    const config = resolveProspectivePath(configPath);
    const skill = resolveProspectivePath(skillPath);
    if (contains(skill, config) || contains(config, skill)) {
      throw new SetupError("Choose separate client config and teacher skill destinations.");
    }
  }
  const source = skillPath ? readSkill(skillSource) : undefined;
  if (source && !source.files.has("SKILL.md")) throw new SetupError("The maintained teacher skill is missing.");
  const needsConfig = configPath ? readClientConfig(configPath, server) !== null : false;
  const needsSkill = skillPath && source ? skillNeedsInstall(skillPath, source) : false;
  const write = confirm && !dryRun;
  if (write && needsConfig && !statSync(server.args.at(-1)!, { throwIfNoEntry: false })?.isFile()) {
    throw new SetupError("The MCP entry point is missing from this Learning OS installation.");
  }

  return {
    mode: dryRun ? "dry-run" : write ? "apply" : "inspect",
    installation: { packageRoot, version: readPackageVersion(), executable: join(packageRoot, "dist", "cli.js") },
    runtime,
    repositories: { path: repos.path ?? defaultReposConfigPath(env), source: repos.source, configured: repos.path !== null },
    stdio: { mcpServers: { "learning-os": server } },
    http: {
      command: "learning-os-mcp-http",
      url: "http://127.0.0.1:3090/mcp",
      authorization: 'Authorization: Bearer ${LEARNING_OS_MCP_BEARER_TOKEN}',
    },
    clientConfig: configPath
      ? { path: configPath, state: write && needsConfig ? installClientConfig(configPath, server) : needsConfig ? "pending" : "unchanged" }
      : null,
    teacherSkill: skillPath && source
      ? { path: skillPath, state: write && needsSkill ? installSkill(skillPath, source) : needsSkill ? "pending" : "unchanged" }
      : null,
  };
}
