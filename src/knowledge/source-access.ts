/**
 * Authoritative pinned repository source-access implementation.
 *
 * Reads ONLY allowlisted code blobs from a pinned 40-character Git commit via
 * `git ls-tree` and `git cat-file blob`, excluding symlinks (mode 120000),
 * submodules (mode 160000), path traversal, binary files, oversized blobs,
 * test/fixture paths, and secret-bearing files.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  DEFAULT_MAX_EXCERPTS,
  DEFAULT_MAX_SOURCE_BYTES,
  type RegisteredRepoConfig,
  type ReposConfig,
} from "../runtime-config.js";

const git = promisify(execFile);
const MAX_BLOB_BYTES = 128 * 1024;
const COMMIT_ID_RE = /^[a-f0-9]{40}$/u;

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

async function loadSnapshot(entry: RegisteredRepoConfig): Promise<IndexedSnapshotFile[]> {
  const objectType = (await gitRead(entry.repoPath, ["cat-file", "-t", entry.commit], 64))
    .toString("utf8")
    .trim();
  if (objectType !== "commit") {
    throw new Error(`Configured Git object is not a commit: ${objectType || "unknown"}`);
  }
  const allowed = new Set(entry.allowedPaths.filter(isAllowedBlobPath));
  if (allowed.size === 0 || allowed.size > 64) return [];
  const tree = await gitRead(entry.repoPath, [
    "ls-tree",
    "-lz",
    "--full-tree",
    entry.commit,
    "--",
    ...allowed,
  ]);
  const files: IndexedSnapshotFile[] = [];
  for (const record of tree.toString("utf8").split("\0")) {
    // Only regular file blobs (100644 / 100755); excludes symlinks (120000) and submodules (160000).
    const match = /^(100644|100755) blob ([0-9a-f]{40}) +([0-9]+)\t(.+)$/u.exec(record);
    if (!match) continue;
    const [, , objectId, size, path] = match;
    if (!objectId || !size || !path) continue;
    if (!allowed.has(path) || Number(size) > MAX_BLOB_BYTES || Number(size) === 0) continue;
    const raw = await gitRead(entry.repoPath, ["cat-file", "blob", objectId], MAX_BLOB_BYTES);
    if (raw.includes(0)) continue;
    let content: string;
    try {
      content = new TextDecoder("utf-8", { fatal: true }).decode(raw);
    } catch {
      continue;
    }
    if (SECRET_PATTERN.test(content)) continue;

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
  const repos = reposConfig?.repos ?? {};
  const matchingIds = Object.keys(repos).filter((key) => key.toLowerCase() === requested.toLowerCase());
  const repoId = matchingIds.includes(requested) ? requested : matchingIds.length === 1 ? matchingIds[0] : undefined;
  const entry = repoId ? repos[repoId] : undefined;
  const missing = (reason: string): CodebaseRetrievalNeedsSource => ({
    status: "needs_source",
    repo: repoId || requested,
    reason,
    excerpts: [],
  });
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
      slices.push({ file, start, end: Math.min(file.lines.length, start + 110) });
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
    const numbered: string[] = [];
    let endLine = start;
    for (let i = start; i < end; i += 1) {
      const line = `${i + 1}: ${file.lines[i]!}`;
      const bytes = Buffer.byteLength(line, "utf8") + (numbered.length > 0 ? 1 : 0);
      if (bytes > remaining) break;
      remaining -= bytes;
      numbered.push(line);
      endLine = i + 1;
    }
    if (numbered.length === 0) continue;

    excerpts.push({
      path: file.path,
      startLine: start + 1,
      endLine,
      totalLines: file.lines.length,
      truncated: endLine < end,
      content: numbered.join("\n"),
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
