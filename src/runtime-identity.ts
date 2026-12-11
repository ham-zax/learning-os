import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { OperationError } from "./errors.js";

const moduleDir = dirname(fileURLToPath(import.meta.url));
const packageRoot = dirname(moduleDir);
let cachedDefault: string | undefined;

function identity(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new OperationError("INVALID_CONFIG", "Invalid runtime identity.");
  }
  return value.trim();
}

/** Resolve an executable identity without depending on the checkout location. */
export function resolveRuntimeIdentity(options: {
  explicit?: string;
  env?: NodeJS.ProcessEnv;
  version: string;
  contract: string;
  root?: string;
  moduleDirectory?: "src" | "dist";
}): string {
  if (options.explicit !== undefined) return identity(options.explicit);
  const env = options.env ?? process.env;
  if (env.LEARNING_OS_CORE_REVISION !== undefined) return identity(env.LEARNING_OS_CORE_REVISION);
  const root = options.root ?? packageRoot;
  let manifest: string | undefined;
  try { manifest = readFileSync(join(root, "MANIFEST.json"), "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new OperationError("INVALID_CONFIG", "Unable to read runtime identity manifest.");
  }
  if (manifest !== undefined) {
    try {
      const parsed: unknown = JSON.parse(manifest);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
      return identity((parsed as { coreRevision?: unknown }).coreRevision);
    } catch { throw new OperationError("INVALID_CONFIG", "Invalid runtime identity manifest."); }
  }
  if (!options.root && cachedDefault !== undefined) return cachedDefault;
  const directory = options.moduleDirectory ?? (basename(moduleDir) === "dist" ? "dist" : "src");
  const base = join(root, directory);
  const files: string[] = [];
  function collect(dir: string): void {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) collect(path);
      else if (entry.isFile() && (directory === "dist" ? entry.name.endsWith(".js") : entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts"))) files.push(path);
    }
  }
  collect(base);
  files.sort((a, b) => relative(base, a) < relative(base, b) ? -1 : relative(base, a) > relative(base, b) ? 1 : 0);
  if (files.length === 0) throw new OperationError("INVALID_CONFIG", "Runtime executable modules are unavailable.");
  const hash = createHash("sha256");
  hash.update(JSON.stringify([options.version, options.contract]));
  for (const file of files) {
    const bytes = readFileSync(file);
    hash.update(JSON.stringify([relative(base, file).replaceAll("\\", "/"), bytes.length]));
    hash.update(bytes);
  }
  const result = `sha256:${hash.digest("hex")}`;
  if (!options.root) cachedDefault = result;
  return result;
}
