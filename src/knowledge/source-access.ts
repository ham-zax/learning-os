/**
 * Authoritative pinned repository source-access implementation.
 *
 * Reads ONLY allowlisted code blobs from a pinned 40-character Git commit via
 * `git ls-tree` and `git cat-file blob`, excluding symlinks (mode 120000),
 * submodules (mode 160000), path traversal, binary files, oversized blobs,
 * test/fixture paths, and secret-bearing files.
 */
import { execFile } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import { promisify } from "node:util";
import { OperationError } from "../errors.js";
import {
  COMMIT_ID_RE,
  DEFAULT_MAX_EXCERPTS,
  DEFAULT_MAX_SOURCE_BYTES,
  type RegisteredRepoConfig,
  type ReposConfig,
} from "../runtime-config.js";

export { COMMIT_ID_RE } from "../runtime-config.js";
export const MAX_ALLOWED_PATHS = 64;
const git = promisify(execFile);
const MAX_BLOB_BYTES = 128 * 1024;
const MAX_EXCERPT_LINES = 110;

const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "can", "code", "codebase", "do", "does", "explain",
  "for", "from", "how", "i", "in", "is", "it", "learn", "me", "my", "of", "on", "or", "repo", "repository",
  "teach", "tell", "that", "the", "this", "to", "what", "when", "where", "why", "with",
  "work", "works", "actually", "engine", "system", "dynamic", "have", "has", "happens", "after", "into",
  // Natural pedagogical / architectural framing words that are not domain identifiers
  "about", "across", "also", "app", "architecture", "around", "based", "basic", "behavior", "between",
  "brief", "build", "built", "concept", "concrete", "connect", "core", "deep", "depth", "describe",
  "design", "detail", "end", "entire", "example", "explanation", "feature", "first", "fit", "flow",
  "full", "general", "give", "handle", "help", "high", "inside", "interact", "just", "level",
  "lifecycle", "main", "make", "mechanism", "more", "one", "only", "overall", "overview", "part",
  "piece", "pipeline", "please", "process", "project", "real", "run", "show", "simple", "step",
  "structure", "subsystem", "summary", "their", "then", "through", "together", "trace", "understand",
  "using", "walk", "walkthrough", "way", "whole", "without",
  // Learner pacing, formatting, and meta-instruction words (e.g., "Explanation only — no quiz")
  "answer", "beginner", "briefly", "clearly", "compare", "comparison", "concise", "could", "deeply",
  "demo", "detailed", "diagram", "difference", "dont", "drill", "hint", "interactive", "intuition",
  "intuitive", "keep", "mental", "need", "no", "not", "question", "quiz", "quizzes", "short",
  "should", "simply", "simulate", "simulation", "skip", "stepwise", "stop", "thanks", "versus",
  "visual", "visualize", "vs", "want", "would",
]);

const SECRET_PATTERN =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:AKIA[0-9A-Z]{16}|gh[pousr]_[a-z0-9]{24,}|github_pat_[a-z0-9_]{30,}|sk-[a-z0-9_-]{24,})\b|\b(?:password|secret|api[_-]?key|access[_-]?token)\b\s*[:=]\s*["'`][^"'\x60\r\n]{8,}["'`]/i;

interface IndexedSnapshotFile {
  path: string;
  lines: string[];
  importLineMask: boolean[];
  firstExport: number;
  pathTokens: Set<string>;
  filenameTokens: Set<string>;
  lineTokens: Set<string>[];
}

interface RankedFile {
  file: IndexedSnapshotFile;
  anchor: number;
  score: number;
}

export interface CodebaseExcerpt {
  path: string;
  startLine: number;
  endLine: number;
  totalLines: number;
  truncated: boolean;
  content: string;
}

export interface CodebaseRetrievalOk {
  status: "ok";
  repo: string;
  commit: string;
  scannedFileCount: number;
  availablePaths: string[];
  excerpts: CodebaseExcerpt[];
}

export interface CodebaseRetrievalNeedsSource {
  status: "needs_source";
  repo: string;
  reason: string;
  excerpts: [];
}

export type CodebaseRetrievalResult = CodebaseRetrievalOk | CodebaseRetrievalNeedsSource;

export interface RetrieveCodebaseExcerptsInput {
  reposConfig?: ReposConfig;
  repo: string;
  question: string;
  focusPath?: string;
  startLine?: number;
  maxExcerpts?: number;
  maxSourceBytes?: number;
}

const snapshots = new WeakMap<RegisteredRepoConfig, Promise<IndexedSnapshotFile[]>>();

function identifierTokens(value: string): string[] {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((token) => token.length >= 2)
    .map((token) =>
      STOP_WORDS.has(token)
        ? token
        : /^(compile|compiler|compiled|compiling|compilation)$/u.test(token)
          ? "compile"
          : token.replace(/(?:ies$|(?<!s)s$)/u, (ending) => (ending === "ies" ? "y" : "")),
    );
}

export function isAllowedBlobPath(filePath: unknown): boolean {
  return (
    typeof filePath === "string" &&
    /^(?:[a-z0-9_][a-z0-9_.-]*\/)*[a-z0-9_][a-z0-9_.-]*\.(?:[cm]?js|jsx|tsx?)$/i.test(filePath) &&
    !filePath.includes("..") &&
    !/(^|\/)(credentials?|secrets?|fixtures?|tests?|__tests__)([./-]|$)/i.test(filePath) &&
    !/\.(test|spec)\.[^.]+$/i.test(filePath)
  );
}

function isSafeFocusPath(focusPath: string): boolean {
  return (
    /^(?:[a-z0-9_][a-z0-9_.-]*\/)*[a-z0-9_][a-z0-9_.-]*$/i.test(focusPath) &&
    !focusPath.includes("..")
  );
}

async function gitRead(repoPath: string, args: string[], maxBuffer = 1024 * 1024): Promise<Buffer> {
  const { stdout } = await git(
    "git",
    ["--no-replace-objects", "--literal-pathspecs", ...args],
    {
      cwd: repoPath,
      env: {
        PATH: process.env.PATH,
        GIT_OPTIONAL_LOCKS: "0",
        GIT_NO_LAZY_FETCH: "1",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
      },
      encoding: "buffer",
      maxBuffer,
      timeout: 3000,
    },
  );
  return stdout;
}

async function resolvePinnedCommit(repoPath: string, commit: string): Promise<string> {
  if (!COMMIT_ID_RE.test(commit)) throw new Error("Expected a 40-character lowercase Git commit SHA.");
  let resolvedRepoPath: string;
  try {
    resolvedRepoPath = realpathSync(repoPath);
    if (!statSync(resolvedRepoPath).isDirectory()) throw new Error();
  } catch {
    throw new Error("The repository path must be an existing directory.");
  }
  let type: string;
  try {
    type = (await gitRead(resolvedRepoPath, ["cat-file", "-t", commit], 64)).toString("utf8").trim();
  } catch {
    throw new Error("The directory must be a Git repository containing the pinned commit.");
  }
  if (type !== "commit") {
    throw new Error(`The pinned Git object must be a commit. Its type is ${type}.`);
  }
  return resolvedRepoPath;
}

type BlobInspection = { path: string; content: string } | { path: string; reason: string };

async function inspectPinnedBlobs(repoPath: string, commit: string, allowed: string[]): Promise<BlobInspection[]> {
  if (allowed.length === 0) return [];
  const tree = await gitRead(repoPath, [
    "ls-tree",
    "-lz",
    "--full-tree",
    commit,
    "--",
    ...allowed,
  ]);
  const records = new Map<string, string>();
  for (const record of tree.toString("utf8").split("\0")) {
    const tab = record.indexOf("\t");
    if (tab >= 0) records.set(record.slice(tab + 1), record.slice(0, tab));
  }
  const missing = new Set(allowed);
  const present = [...records.keys()].filter((path) => missing.delete(path));
  const inspected: BlobInspection[] = [];
  for (const path of [...present, ...missing]) {
    const record = records.get(path);
    const match = /^(100644|100755) blob ([0-9a-f]{40}) +([0-9]+)$/u.exec(record ?? "");
    if (!match) {
      inspected.push({ path, reason: record ? "Not a regular Git blob." : "Missing at the pinned commit." });
      continue;
    }
    const size = Number(match[3]);
    if (size === 0 || size > MAX_BLOB_BYTES) {
      inspected.push({ path, reason: `Blob must contain between 1 and ${MAX_BLOB_BYTES} bytes.` });
      continue;
    }
    let raw: Buffer;
    try {
      raw = await gitRead(repoPath, ["cat-file", "blob", match[2]!], MAX_BLOB_BYTES);
    } catch {
      inspected.push({ path, reason: "Unable to read the pinned blob." });
      continue;
    }
    if (raw.length !== size || raw.some((byte) => byte < 32 && ![9, 10, 12, 13].includes(byte))) {
      inspected.push({ path, reason: "Binary or invalid blob content." });
      continue;
    }
    let content: string;
    try {
      content = new TextDecoder("utf-8", { fatal: true }).decode(raw);
    } catch {
      inspected.push({ path, reason: "Blob is not valid UTF-8." });
      continue;
    }
    if (SECRET_PATTERN.test(content)) {
      inspected.push({ path, reason: "Blob appears to contain a secret." });
      continue;
    }
    inspected.push({ path, content });
  }
  return inspected;
}

export async function validateRepoRegistrationEntry(entry: RegisteredRepoConfig): Promise<{
  resolvedRepoPath: string;
  commit: string;
  validatedPaths: string[];
  entryPoints: string[];
  rejectedPaths: Array<{ path: string; reason: string }>;
}> {
  function invalid(reason: string): never {
    throw new OperationError("INVALID_REPO_REGISTRATION", reason);
  }
  if (!Array.isArray(entry.allowedPaths) || entry.allowedPaths.length === 0 || entry.allowedPaths.length > MAX_ALLOWED_PATHS) {
    invalid(`Provide between 1 and ${MAX_ALLOWED_PATHS} allowed paths.`);
  }
  const allowed = new Set<string>();
  const rejectedPaths: Array<{ path: string; reason: string }> = [];
  for (const path of entry.allowedPaths) {
    if (!isAllowedBlobPath(path)) rejectedPaths.push({ path, reason: "Path is not allowed." });
    else if (allowed.has(path)) rejectedPaths.push({ path, reason: "Duplicate allowed path." });
    else allowed.add(path);
  }
  const entryPoints = entry.entryPoints ?? [];
  if (!Array.isArray(entryPoints)) invalid("Entry points must be an array of allowed paths.");
  for (const path of entryPoints) {
    if (!allowed.has(path)) rejectedPaths.push({ path, reason: "Entry point is not in the allowed paths." });
  }

  let resolvedRepoPath: string;
  try {
    resolvedRepoPath = await resolvePinnedCommit(entry.repoPath, entry.commit);
  } catch (error) {
    return invalid((error as Error).message);
  }
  let inspected: BlobInspection[];
  try {
    inspected = await inspectPinnedBlobs(resolvedRepoPath, entry.commit, [...allowed]);
  } catch {
    return invalid("Unable to read the tree at the pinned commit.");
  }
  for (const blob of inspected) {
    if ("reason" in blob) rejectedPaths.push(blob);
  }
  if (rejectedPaths.length) {
    throw new OperationError("INVALID_REPO_REGISTRATION", rejectedPaths
      .map(({ path, reason }) => `${JSON.stringify(path)}: ${reason}`).join("\n"), false, { rejectedPaths });
  }
  return { resolvedRepoPath, commit: entry.commit, validatedPaths: [...allowed], entryPoints: [...entryPoints], rejectedPaths };
}

async function loadSnapshot(entry: RegisteredRepoConfig): Promise<IndexedSnapshotFile[]> {
  const repoPath = await resolvePinnedCommit(entry.repoPath, entry.commit);
  const allowed = [...new Set(entry.allowedPaths.filter(isAllowedBlobPath))];
  if (allowed.length > MAX_ALLOWED_PATHS) return [];
  const blobs = await inspectPinnedBlobs(repoPath, entry.commit, allowed);
  const files: IndexedSnapshotFile[] = [];
  for (const blob of blobs) {
    if ("reason" in blob) continue;
    const { path, content } = blob;
    const lines = content.split(/\r?\n/u);
    const importLineMask = new Array<boolean>(lines.length).fill(false);
    let inImport = false;
    for (let i = 0; i < lines.length; i += 1) {
      const trimmed = lines[i]!.trim();
      if (/^import\b/.test(trimmed)) inImport = true;
      if (inImport) {
        importLineMask[i] = true;
        if (
          /\bfrom\s+["'`]/.test(trimmed) ||
          /^import\s+["'`]/.test(trimmed) ||
          trimmed.endsWith(";")
        ) {
          inImport = false;
        }
      }
    }
    const primaryFn = lines.findIndex((line) =>
      /^\s*export\s+(?:default\s+)?(?:async\s+)?(?:function|class)\b/u.test(line),
    );
    const firstExport = lines.findIndex((line) => /^\s*export\s+/u.test(line));
    files.push({
      path,
      lines,
      importLineMask,
      firstExport: primaryFn >= 0 ? primaryFn : firstExport >= 0 ? firstExport : 0,
      pathTokens: new Set(identifierTokens(path)),
      filenameTokens: new Set(identifierTokens(path.split("/").at(-1) ?? path)),
      lineTokens: lines.map((line) => new Set(identifierTokens(line))),
    });
  }
  return files;
}

function getSnapshot(entry: RegisteredRepoConfig): Promise<IndexedSnapshotFile[]> {
  if (!snapshots.has(entry)) {
    snapshots.set(
      entry,
      loadSnapshot(entry).catch((error) => {
        snapshots.delete(entry);
        throw error;
      }),
    );
  }
  return snapshots.get(entry)!;
}

type RegisteredRepoLookup =
  | { status: "ok"; repoId: string; entry: RegisteredRepoConfig }
  | { status: "error"; code: "AMBIGUOUS_REPO" | "REPO_NOT_FOUND"; reason: string };

function resolveRegisteredRepo(reposConfig: ReposConfig | undefined, repo: string): RegisteredRepoLookup {
  const repos = reposConfig?.repos ?? {};
  const folded = repo.trim().toLowerCase();
  const matches = Object.keys(repos).filter((name) => name.toLowerCase() === folded);
  if (matches.length > 1) {
    return { status: "error", code: "AMBIGUOUS_REPO", reason: "More than one repository matches this name." };
  }
  const repoId = matches[0];
  const entry = repoId === undefined ? undefined : repos[repoId];
  if (!repoId || !entry) {
    return { status: "error", code: "REPO_NOT_FOUND", reason: "No approved snapshot is registered for this repository." };
  }
  return { status: "ok", repoId, entry };
}

export type PinnedBlobExcerptResult =
  | { status: "ok"; repo: string; commit: string; path: string; startLine: number; endLine: number; totalLines: number; excerpt: string }
  | { status: "error"; code: string; reason: string };

export async function readPinnedBlobExcerpt({
  reposConfig,
  repo,
  path,
  startLine,
  endLine,
  maxSourceBytes = DEFAULT_MAX_SOURCE_BYTES,
}: {
  reposConfig?: ReposConfig;
  repo: string;
  path: string;
  startLine?: number;
  endLine?: number;
  maxSourceBytes?: number;
}): Promise<PinnedBlobExcerptResult> {
  const unavailable = (code: string, reason: string): PinnedBlobExcerptResult => ({ status: "error", code, reason });
  const resolved = resolveRegisteredRepo(reposConfig, repo);
  if (resolved.status === "error") return unavailable(resolved.code, resolved.reason);
  const { repoId, entry } = resolved;
  if (!isSafeFocusPath(path) || !isAllowedBlobPath(path) || !entry.allowedPaths.includes(path)) {
    return unavailable("INVALID_SOURCE_PATH", "The requested path is outside the approved source scope.");
  }
  if (!Number.isSafeInteger(maxSourceBytes) || maxSourceBytes < 1) {
    return unavailable("INVALID_SOURCE_LIMIT", "The source byte limit must be a positive integer.");
  }

  let files: IndexedSnapshotFile[];
  try {
    files = await getSnapshot(entry);
  } catch {
    return unavailable("SOURCE_UNAVAILABLE", "The approved repository snapshot is unavailable.");
  }
  const file = files.find((candidate) => candidate.path === path);
  if (!file) return unavailable("INVALID_SOURCE_PATH", "The requested path has no safe blob at the pinned commit.");

  const hasTrailingNewline = file.lines.length > 1 && file.lines.at(-1) === "";
  const totalLines = file.lines.length - Number(hasTrailingNewline);
  const start = startLine ?? 1;
  const explicitRange = startLine !== undefined || endLine !== undefined;
  const end = endLine ?? (explicitRange ? start : Math.min(totalLines, MAX_EXCERPT_LINES));
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || start > end || end > totalLines) {
    return unavailable("INVALID_LINE_RANGE", `Select a line range within lines 1 to ${totalLines}.`);
  }
  if (end - start + 1 > MAX_EXCERPT_LINES) {
    return unavailable("INVALID_LINE_RANGE", `Select no more than ${MAX_EXCERPT_LINES} lines.`);
  }
  const numbered = numberExcerpt(file.lines, start - 1, end, Math.min(maxSourceBytes, DEFAULT_MAX_SOURCE_BYTES));
  if (!numbered.content || (explicitRange && numbered.endLine !== end)) {
    return unavailable("SOURCE_LIMIT_EXCEEDED", "The selected source exceeds the excerpt byte limit.");
  }
  return { status: "ok", repo: repoId, commit: entry.commit, path, startLine: start, endLine: numbered.endLine, totalLines, excerpt: numbered.content };
}

function numberExcerpt(lines: string[], start: number, end: number, maxBytes: number) {
  const numbered: string[] = [];
  let remaining = maxBytes;
  for (let i = start; i < end; i += 1) {
    const line = `${i + 1}: ${lines[i]!}`;
    const bytes = Buffer.byteLength(line, "utf8") + (numbered.length > 0 ? 1 : 0);
    if (bytes > remaining) break;
    remaining -= bytes;
    numbered.push(line);
  }
  return { content: numbered.join("\n"), endLine: start + numbered.length, bytes: maxBytes - remaining };
}

function relevance(
  file: IndexedSnapshotFile,
  query: string[],
  explicitFocus: boolean,
  entryPoint: boolean,
): RankedFile | null {
  const matched = new Set<string>();
  const nameHits = query.filter((word) => file.filenameTokens.has(word));
  const pathHits = query.filter(
    (word) => file.pathTokens.has(word) && !file.filenameTokens.has(word),
  );
  const identifierPattern = /\b(?:function|class|interface|const|type)\s+([a-z][a-z0-9_]*)/i;
  let anchor = file.firstExport;
  let bestLineScore = 0;

  for (const [index, lineTokens] of file.lineTokens.entries()) {
    const hits = query.filter((word) => lineTokens.has(word));
    for (const hit of hits) matched.add(hit);
    if (hits.length === 0) continue;

    if (file.importLineMask[index]) continue;
    const line = file.lines[index]!;
    if (/^\s*(\/\*\*|\*|\/\/)/.test(line)) continue;
    const exported = /^\s*export\s+/u.test(line);
    const identifier = identifierPattern.exec(line)?.[1];
    const isFeatureFlag = /\b(?:SHOW|HIDE|ENABLE|DISABLE)_[A-Z0-9_]+\b/.test(line);
    const identifierHits = identifier
      ? identifierTokens(identifier).filter((word) => query.includes(word)).length
      : 0;
    const score =
      hits.length * 3 + (exported ? identifierHits * 4 : identifierHits * 2) - (isFeatureFlag ? 6 : 0);
    if (score > bestLineScore) {
      bestLineScore = score;
      anchor = index;
    }
  }

  if (!explicitFocus) {
    const distinctHits = new Set([...nameHits, ...pathHits, ...matched]).size;
    if (query.length === 0) {
      if (!entryPoint) return null;
      return { file, anchor: file.firstExport, score: 10 };
    }
    if (query.length === 1) {
      if (distinctHits === 0) return null;
      return {
        file,
        anchor,
        score:
          bestLineScore +
          nameHits.length * 9 +
          pathHits.length * 4 +
          matched.size * 2 +
          (entryPoint ? 6 : 0),
      };
    }
    if (distinctHits < 2) return null;
    if (query.length >= 4 && distinctHits / query.length < 0.5) return null;
  }

  return {
    file,
    anchor,
    score:
      bestLineScore +
      nameHits.length * 7 +
      pathHits.length * 3 +
      matched.size * 2 +
      (entryPoint ? 2 : 0),
  };
}

function topAnchorsInFile(
  file: IndexedSnapshotFile,
  query: string[],
  maxAnchors = 3,
  minGap = 60,
): number[] {
  const identifierPattern = /\b(?:function|class|interface|const|type)\s+([a-z][a-z0-9_]*)/i;
  const candidates: Array<{ index: number; score: number }> = [];
  for (const [index, lineTokens] of file.lineTokens.entries()) {
    const hits = query.filter((word) => lineTokens.has(word));
    if (hits.length === 0 || file.importLineMask[index]) continue;
    const line = file.lines[index]!;
    if (/^\s*(\/\*\*|\*|\/\/)/.test(line)) continue;
    const exported = /^\s*export\s+/u.test(line);
    const identifier = identifierPattern.exec(line)?.[1];
    const isFeatureFlag = /\b(?:SHOW|HIDE|ENABLE|DISABLE)_[A-Z0-9_]+\b/.test(line);
    const identifierHits = identifier
      ? identifierTokens(identifier).filter((word) => query.includes(word)).length
      : 0;
    const score =
      hits.length * 3 + (exported ? identifierHits * 4 : identifierHits * 2) - (isFeatureFlag ? 6 : 0);
    if (score > 0) candidates.push({ index, score });
  }
  candidates.sort((a, b) => b.score - a.score || a.index - b.index);
  const anchors: number[] = [];
  for (const c of candidates) {
    if (anchors.length >= maxAnchors) break;
    if (anchors.some((a) => Math.abs(a - c.index) < minGap)) continue;
    anchors.push(c.index);
  }
  if (anchors.length === 0) anchors.push(file.firstExport);
  return anchors.sort((a, b) => a - b);
}

export async function retrieveCodebaseExcerpts({
  reposConfig,
  repo,
  question,
  focusPath,
  startLine,
  maxExcerpts: requestedExcerpts = DEFAULT_MAX_EXCERPTS,
  maxSourceBytes: requestedBytes = DEFAULT_MAX_SOURCE_BYTES,
}: RetrieveCodebaseExcerptsInput): Promise<CodebaseRetrievalResult> {
  const requested = repo.trim();
  const resolved = resolveRegisteredRepo(reposConfig, requested);
  const repoId = resolved.status === "ok" ? resolved.repoId : undefined;
  const entry = resolved.status === "ok" ? resolved.entry : undefined;
  const missing = (reason: string): CodebaseRetrievalNeedsSource => ({
    status: "needs_source",
    repo: repoId || requested,
    reason,
    excerpts: [],
  });
  if (resolved.status === "error") {
    return missing(resolved.reason);
  }
  if (!entry?.repoPath || !COMMIT_ID_RE.test(entry.commit) || !Array.isArray(entry.allowedPaths)) {
    return missing("No approved snapshot is registered for this repository.");
  }

  const focus = focusPath?.trim();
  if (focus !== undefined && !isSafeFocusPath(focus)) {
    return missing("The requested focus path is not allowed.");
  }
  if (![requestedExcerpts, requestedBytes].every((limit) => Number.isSafeInteger(limit) && limit > 0)) {
    return missing("The requested source limits must be positive integers.");
  }
  const maxExcerpts = Math.min(requestedExcerpts, DEFAULT_MAX_EXCERPTS);
  const maxSourceBytes = Math.min(requestedBytes, DEFAULT_MAX_SOURCE_BYTES);

  let files: IndexedSnapshotFile[];
  try {
    files = await getSnapshot(entry);
  } catch {
    return missing("The approved repository snapshot is unavailable.");
  }

  const inFocus = (path: string) =>
    path === focus || path.endsWith("/" + focus) || path.startsWith(focus + "/");
  const repoTokens = new Set(identifierTokens(repoId!));
  const query = [
    ...new Set(
      identifierTokens(question).filter((word) => !STOP_WORDS.has(word) && !repoTokens.has(word)),
    ),
  ];
  const entries = new Set(entry.entryPoints ?? []);
  if (query.length === 0 && !focus && entries.size === 0) {
    return missing("The question needs a source path or an implementation term.");
  }

  const names = (question.match(/\b[A-Z]{3,}\b/gu) ?? [])
    .flatMap(identifierTokens)
    .filter((word) => query.includes(word));
  if (!focus && query.length > 0) {
    const knownTerms = new Set(
      query.filter((term) =>
        files.some(
          (file) => file.pathTokens.has(term) || file.lineTokens.some((line) => line.has(term)),
        ),
      ),
    );
    if (
      names.some((name) => !knownTerms.has(name)) ||
      (query.length === 1 && knownTerms.size === 0) ||
      (query.length >= 3 && knownTerms.size / query.length < 0.8)
    ) {
      return missing("The approved files do not cover key terms from this question.");
    }
  }

  const ranked = files
    .filter((file) => !focus || inFocus(file.path))
    .map((file) => relevance(file, query, Boolean(focus), entries.has(file.path)))
    .filter((item): item is RankedFile => item !== null)
    .sort((a, b) => b.score - a.score || a.file.path.localeCompare(b.file.path));

  // Prefer architectural diversity across directories when not explicitly focused.
  const chosen: RankedFile[] = [];
  if (focus) {
    chosen.push(...ranked.slice(0, maxExcerpts));
  } else {
    const seenAreas = new Set<string>();
    for (const item of ranked) {
      if (chosen.length >= maxExcerpts) break;
      const area = item.file.path.split("/").slice(0, 3).join("/");
      if (seenAreas.has(area)) continue;
      seenAreas.add(area);
      chosen.push(item);
    }
    for (const item of ranked) {
      if (chosen.length >= maxExcerpts) break;
      if (chosen.includes(item)) continue;
      chosen.push(item);
    }
  }

  const slices: Array<{ file: IndexedSnapshotFile; start: number; end: number }> = [];
  if (focus && chosen.length === 1) {
    const { file } = chosen[0]!;
    if (Number.isInteger(startLine) && startLine! >= 1) {
      const start = Math.min(Math.max(0, startLine! - 1), Math.max(0, file.lines.length - 1));
      slices.push({ file, start, end: Math.min(file.lines.length, start + MAX_EXCERPT_LINES) });
    } else {
      const anchors = topAnchorsInFile(file, query, maxExcerpts, 65);
      const winSize = anchors.length === 1 ? 90 : 64;
      for (const anchor of anchors) {
        const start = Math.max(0, anchor - 6);
        slices.push({ file, start, end: Math.min(file.lines.length, start + winSize) });
      }
    }
  } else {
    for (const { file, anchor } of chosen) {
      const start = Math.max(0, anchor - 6);
      slices.push({ file, start, end: Math.min(file.lines.length, start + 54) });
    }
  }

  const excerpts: CodebaseExcerpt[] = [];
  let remaining = maxSourceBytes;
  for (const { file, start, end } of slices) {
    const { content, endLine, bytes } = numberExcerpt(file.lines, start, end, remaining);
    if (!content) continue;
    remaining -= bytes;

    excerpts.push({
      path: file.path,
      startLine: start + 1,
      endLine,
      totalLines: file.lines.length,
      truncated: endLine < end,
      content,
    });
  }

  if (excerpts.length === 0) {
    return missing(
      focus
        ? "No approved implementation excerpt matches that focus path."
        : "The approved files did not provide enough evidence for this question.",
    );
  }
  return {
    status: "ok",
    repo: repoId!,
    commit: entry.commit,
    scannedFileCount: files.length,
    availablePaths: files.map((file) => file.path),
    excerpts,
  };
}
