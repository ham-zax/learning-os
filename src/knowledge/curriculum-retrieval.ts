/**
 * DB-free authored curriculum retrieval authority for universal ad-hoc teaching.
 *
 * Reads only manifest metadata and top-level Summary / Definition / Overview
 * sections from authored concept markdown files under a trusted knowledge root.
 * Never exposes challenges, scaffolds, practice questions, or private rubrics,
 * and rejects symlinks, path traversal, and oversized files.
 */
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { resolveContainedPath } from "./safe-path.js";

const MAX_MANIFEST_BYTES = 128 * 1024;
const MAX_MARKDOWN_BYTES = 32 * 1024;
const MAX_EXCERPT_BYTES = 3500;
const ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "can", "do", "does", "explain", "for", "from",
  "how", "i", "in", "is", "it", "learn", "me", "of", "on", "or", "please", "teach", "tell", "that",
  "the", "this", "to", "what", "when", "where", "why", "with", "work", "works", "about",
]);

export interface CurriculumExcerpt {
  topicId: string;
  topicName: string;
  conceptId: string;
  title: string;
  sourceRef: string;
  excerpt: string;
  truncated: boolean;
}

interface RawTopicEntry {
  id?: unknown;
}

interface RawConceptEntry {
  id?: unknown;
  title?: unknown;
}

interface RawTopicManifest {
  topicName?: unknown;
  concepts?: unknown;
}

function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((word) => word.length >= 2 && !STOP_WORDS.has(word))
    .map((word) =>
      word.length > 4 && word.endsWith("s") && !word.endsWith("ss") && word !== "postgres"
        ? word.slice(0, -1)
        : word,
    );
}

interface TopicQualifier {
  precedingTerms: string[];
  terms: string[];
}

function topicQualifiers(question: string): TopicQualifier[] {
  const firstSentence = question.split(/[?!;\r\n]+|\.(?=\s|$)/u, 1)[0]!;
  const leading = /^\s*(?:in|within)\s+([^,]+),/iu.exec(firstSentence);
  const subject = firstSentence.slice(leading?.[0].length ?? 0);
  const qualifiers = [...subject.matchAll(/\b(?:in|within|of)\s+/giu)].map((match) => ({
    precedingTerms: tokens(subject.slice(0, match.index)),
    terms: tokens(subject.slice(match.index + match[0].length).split(",", 1)[0]!),
  }));
  if (leading) qualifiers.unshift({ precedingTerms: [], terms: tokens(leading[1]!) });
  return qualifiers;
}

const CONTEXT_ALIASES = new Map([
  ["javascript", "js"],
  ["nodejs", "node"],
  ["postgres", "database"],
  ["postgresql", "database"],
]);

function supportsQualifier(qualifier: TopicQualifier, names: Set<string>, context: Set<string>): boolean {
  const { precedingTerms, terms } = qualifier;
  // A preposition inside the concept name does not start a domain qualifier.
  if (precedingTerms.length && new Set(precedingTerms.filter((term) => names.has(term))).size < 2) {
    return true;
  }
  const extraTerms = terms.filter((term) => !precedingTerms.includes(term));
  const qualifierText = extraTerms.join(" ");
  if (!qualifierText || /^(?:(?:simple|plain|practical|technical) (?:term|language|way)|practice)$/u.test(qualifierText)) {
    return true;
  }
  return extraTerms.some((term) => context.has(CONTEXT_ALIASES.get(term) ?? term));
}

function readApprovedFile(root: string, parts: string[], maxBytes: number): string | null {
  let filePath: string;
  try {
    filePath = resolveContainedPath(root, parts.join("/"));
  } catch {
    return null;
  }
  try {
    const stat = lstatSync(filePath);
    if (!stat.isFile() || stat.size > maxBytes || realpathSync(filePath) !== filePath) {
      return null;
    }
    return readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function readManifest(root: string, ...parts: string[]): Record<string, unknown> | null {
  const raw = readApprovedFile(root, [...parts, "manifest.json"], MAX_MANIFEST_BYTES);
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function readSummary(
  root: string,
  topicId: string,
  conceptId: string,
): { sourceRef: string; excerpt: string; truncated: boolean } | null {
  const candidatePaths: string[][] = [
    [topicId, "concepts", `${conceptId}.md`],
    [topicId, conceptId, "concept.md"],
    [topicId, `${conceptId}.md`],
  ];
  for (const parts of candidatePaths) {
    const raw = readApprovedFile(root, parts, MAX_MARKDOWN_BYTES);
    const summary = raw
      ?.split(/^##\s+/mu)
      .slice(1)
      .find((section) => /^(?:Summary|Definition|Overview)[ \t]*\r?\n/u.test(section));
    if (!summary) continue;

    const text = summary
      .slice(summary.indexOf("\n") + 1)
      .replace(/\[([^\]]+)\]\([^)]+\)/gu, "$1")
      .trim();
    if (!text) continue;
    const bytes = Buffer.from(text, "utf8");
    const truncated = bytes.length > MAX_EXCERPT_BYTES;
    const excerpt = bytes.subarray(0, MAX_EXCERPT_BYTES).toString("utf8").replace(/\uFFFD$/u, "");
    return { sourceRef: `knowledge/${parts.join("/")}`, excerpt, truncated };
  }
  return null;
}

function resolveTrustedKnowledgeRoot(knowledgeRoot: string | undefined): string | null {
  if (!knowledgeRoot || !knowledgeRoot.trim()) return null;
  try {
    return realpathSync(knowledgeRoot);
  } catch {
    return null;
  }
}

export function findConceptSummaryById(
  knowledgeRoot: string | undefined,
  conceptId: string,
): CurriculumExcerpt | null {
  if (typeof conceptId !== "string" || !ID_RE.test(conceptId)) return null;
  const root = resolveTrustedKnowledgeRoot(knowledgeRoot);
  if (!root) return null;

  const topics = readManifest(root)?.topics;
  if (!Array.isArray(topics)) return null;

  for (const topic of topics as RawTopicEntry[]) {
    const topicId = topic?.id;
    if (typeof topicId !== "string" || !ID_RE.test(topicId)) continue;
    const manifest = readManifest(root, topicId) as RawTopicManifest | null;
    if (!Array.isArray(manifest?.concepts)) continue;
    const match = (manifest.concepts as RawConceptEntry[]).find((c) => c?.id === conceptId);
    if (!match) continue;
    const summary = readSummary(root, topicId, conceptId);
    if (!summary) return null;
    return {
      topicId,
      topicName: typeof manifest.topicName === "string" ? manifest.topicName : topicId,
      conceptId,
      title: typeof match.title === "string" ? match.title : conceptId,
      ...summary,
    };
  }
  return null;
}

export function findCurriculumSummary(
  knowledgeRoot: string | undefined,
  question: string,
): CurriculumExcerpt | null {
  if (typeof question !== "string") return null;
  const orderedQuery = tokens(question);
  const query = [...new Set(orderedQuery)];
  if (query.length < 2) return null;
  const qualifiers = topicQualifiers(question);

  const root = resolveTrustedKnowledgeRoot(knowledgeRoot);
  if (!root) return null;

  const topics = readManifest(root)?.topics;
  if (!Array.isArray(topics)) return null;

  interface Candidate {
    score: number;
    topicId: string;
    topicName: string;
    conceptId: string;
    title: string;
  }

  const candidates: Candidate[] = [];
  const prefixCandidates: Candidate[] = [];

  for (const topic of topics as RawTopicEntry[]) {
    const topicId = topic?.id;
    if (typeof topicId !== "string" || !ID_RE.test(topicId)) continue;
    const manifest = readManifest(root, topicId) as RawTopicManifest | null;
    if (!Array.isArray(manifest?.concepts)) continue;

    for (const concept of manifest.concepts as RawConceptEntry[]) {
      if (
        typeof concept?.id !== "string" ||
        !ID_RE.test(concept.id) ||
        typeof concept.title !== "string"
      ) {
        continue;
      }
      const titleTokens = tokens(concept.title);
      const names = new Set([...titleTokens, ...tokens(concept.id)]);
      const overlap = query.filter((term) => names.has(term)).length;
      const nameMatch =
        titleTokens.length >= 2 &&
        query.length >= titleTokens.length &&
        titleTokens.every((word) => query.includes(word));
      // A long natural-language learning request can dilute the overlap score.
      // Only fall back to a unique contiguous, substantial title prefix; never
      // choose an arbitrary concept on one shared word or an ambiguous prefix.
      const prefixLength = Math.max(2, Math.ceil(titleTokens.length / 2));
      const prefixMatch =
        titleTokens.length >= prefixLength &&
        orderedQuery.some((_, i) =>
          titleTokens.slice(0, prefixLength).every((word, j) => orderedQuery[i + j] === word),
        );
      const normalMatch = nameMatch || (overlap >= 2 && overlap / query.length >= 0.5);
      if (!normalMatch && !prefixMatch) continue;

      (normalMatch ? candidates : prefixCandidates).push({
        score: (nameMatch ? 10 : 0) + overlap * (overlap / query.length),
        topicId,
        topicName: typeof manifest.topicName === "string" ? manifest.topicName : topicId,
        conceptId: concept.id,
        title: concept.title,
      });
    }
  }

  if (!candidates.length && prefixCandidates.length === 1) {
    candidates.push(prefixCandidates[0]!);
  }
  candidates.sort((a, b) => b.score - a.score);
  for (const { score: _score, ...concept } of candidates) {
    const summary = readSummary(root, concept.topicId, concept.conceptId);
    if (!summary) continue;

    // A title (or title prefix) can name different concepts in different fields.
    // Require authored context for an explicit qualifier before returning a match.
    const names = new Set(tokens(concept.title + " " + concept.conceptId));
    const context = new Set([...names, ...tokens(concept.topicName + " " + summary.excerpt)]);
    if (qualifiers.every((qualifier) => supportsQualifier(qualifier, names, context))) {
      return { ...concept, ...summary };
    }
  }
  return null;
}
