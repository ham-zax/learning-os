/**
 * DB-free authored curriculum retrieval authority for universal ad-hoc teaching.
 *
 * Reads only manifest metadata and top-level Summary / Definition / Overview
 * plus key point and pitfall (misconceptions, gotchas, mistakes) sections from authored concept
 * markdown files under a trusted knowledge root.
 * Never exposes challenges, scaffolds, practice questions, or private rubrics,
 * and rejects symlinks, path traversal, and oversized files.
 */
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { resolveContainedPath } from "./safe-path.js";

const MAX_MANIFEST_BYTES = 128 * 1024;
const MAX_MARKDOWN_BYTES = 32 * 1024;
const MAX_EXCERPT_BYTES = 3500;
const SUMMARY_HEADING = /^(?:Summary|Definition|Overview)[ \t]*\r?\n/u;
const KEY_POINT_HEADING = /^(?:Key Points|Key Terms|Key Insights)[ \t]*\r?\n/u;
const PITFALL_HEADING = /^(?:Common Misconceptions|Gotchas|Common Mistakes)[ \t]*\r?\n/u;
const ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "can", "do", "does", "explain", "for", "from",
  "how", "i", "in", "is", "it", "learn", "me", "of", "on", "or", "please", "teach", "tell", "that",
  "the", "this", "to", "what", "when", "where", "why", "with", "work", "works", "about",
  "difference", "help", "if", "my", "need", "problem", "should", "solve", "understand", "use", "used", "we", "you",
]);

export interface CurriculumExcerpt {
  topicId: string;
  topicName: string;
  conceptId: string;
  title: string;
  sourceRef: string;
  excerpt: string;
  truncated: boolean;
  /** Authored key points or terms, or null when the note has none. */
  keyPoints: string | null;
  /** Authored misconceptions, gotchas and mistakes, or null when the note has none. */
  pitfalls: string | null;
}

interface RawTopicEntry {
  id?: unknown;
}

interface RawConceptEntry {
  id?: unknown;
  title?: unknown;
  aliases?: unknown;
  tags?: unknown;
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
      word.length > 3 && word.endsWith("s") && !word.endsWith("ss") && word !== "postgres"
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

function containsPhrase(words: string[], phrase: string[]): boolean {
  return phrase.length > 0 && words.some((_, i) => phrase.every((word, j) => words[i + j] === word));
}

function supportsQualifier(
  qualifier: TopicQualifier,
  names: Set<string>,
  context: Set<string>,
  minNameTerms: number,
): boolean {
  const { precedingTerms, terms } = qualifier;
  // A preposition inside the concept name does not start a domain qualifier.
  if (precedingTerms.length && new Set(precedingTerms.filter((term) => names.has(term))).size < minNameTerms) {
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

function sectionText(section: string | undefined): string {
  return (section ?? "")
    .slice((section ?? "").indexOf("\n") + 1)
    .replace(/\[([^\]]+)\]\([^)]+\)/gu, "$1")
    .trim();
}

function readSummary(
  root: string,
  topicId: string,
  conceptId: string,
): Pick<CurriculumExcerpt, "sourceRef" | "excerpt" | "truncated" | "keyPoints" | "pitfalls"> | null {
  const candidatePaths: string[][] = [
    [topicId, "concepts", `${conceptId}.md`],
    [topicId, conceptId, "concept.md"],
    [topicId, `${conceptId}.md`],
  ];
  for (const parts of candidatePaths) {
    const raw = readApprovedFile(root, parts, MAX_MARKDOWN_BYTES);
    const sections = raw?.split(/^##\s+/mu).slice(1) ?? [];
    const summary = sectionText(sections.find((section) => SUMMARY_HEADING.test(section)));
    if (!summary) continue;

    const joined = (heading: RegExp) =>
      sections.filter((section) => heading.test(section)).map(sectionText).filter(Boolean).join("\n") || null;
    return {
      sourceRef: `knowledge/${parts.join("/")}`,
      excerpt: Buffer.from(summary, "utf8").subarray(0, MAX_EXCERPT_BYTES).toString("utf8").replace(/\uFFFD$/u, ""),
      truncated: Buffer.byteLength(summary, "utf8") > MAX_EXCERPT_BYTES,
      keyPoints: joined(KEY_POINT_HEADING),
      pitfalls: joined(PITFALL_HEADING),
    };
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

function eachSubject(root: string): { topicId: string; topicName: string; concepts: RawConceptEntry[] }[] {
  const topics = readManifest(root)?.topics;
  return (Array.isArray(topics) ? topics as RawTopicEntry[] : []).flatMap(({ id }) => {
    if (typeof id !== "string" || !ID_RE.test(id)) return [];
    const manifest = readManifest(root, id) as RawTopicManifest | null;
    return Array.isArray(manifest?.concepts)
      ? [{ topicId: id, topicName: typeof manifest.topicName === "string" ? manifest.topicName : id, concepts: manifest.concepts as RawConceptEntry[] }] : [];
  });
}

/** Every library topic by subject. The teacher picks one by meaning when word matching finds none. */
export function listLibraryTopics(knowledgeRoot: string | undefined): Record<string, string> {
  const root = resolveTrustedKnowledgeRoot(knowledgeRoot);
  return Object.fromEntries((root ? eachSubject(root) : []).map(({ topicId, concepts }) =>
    [topicId, concepts.flatMap(({ id }) => typeof id === "string" && ID_RE.test(id) ? [id] : []).join(" ")]));
}

const SEARCH_STOP_WORDS = new Set(("a an the is are was be to of in on for and or it its i im my me we you your so do does did how what why when " +
  "which that this with if can could just like about not no but at by from as have has had get got some thing things really keep whats dont hey there they them").split(" "));

function searchWords(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9+#]+/gu) ?? []).filter((word) => !SEARCH_STOP_WORDS.has(word))
    .map((word) => word.replace(/(?:ing|ies|es|s|ed)$/u, "") || word);
}

export interface TopicSuggestion { id: string; about: string }

/** Ranks every topic by shared words (BM25). It only suggests; the teacher picks by meaning. */
export function suggestLibraryTopics(knowledgeRoot: string | undefined, question: string, limit = 8): TopicSuggestion[] {
  const root = resolveTrustedKnowledgeRoot(knowledgeRoot);
  const query = new Set(searchWords(question));
  if (!root || !query.size) return [];
  const topics = eachSubject(root).flatMap(({ topicId, topicName, concepts }) => concepts.flatMap(({ id, title, aliases, tags }) => {
    if (typeof id !== "string" || !ID_RE.test(id)) return [];
    const summary = readSummary(root, topicId, id)?.excerpt ?? "";
    const name = typeof title === "string" ? title : id;
    const strings = (value: unknown) => Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
    const counts = new Map<string, number>();
    const words = searchWords([name, name, name, ...strings(aliases), ...strings(aliases), topicName, ...strings(tags), summary].join(" "));
    for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1);
    return [{ id: `${topicId}/${id}`, about: (summary.trim().split(/(?<=[.])\s/u)[0] || name).slice(0, 170), counts, length: words.length }];
  }));
  const average = topics.reduce((sum, topic) => sum + topic.length, 0) / topics.length;
  const weights = [...query].map((word) => {
    const found = topics.filter((topic) => topic.counts.has(word)).length;
    return [word, Math.log(1 + (topics.length - found + 0.5) / (found + 0.5))] as const;
  });
  return topics.map(({ id, about, counts, length }) => ({ id, about, score: weights.reduce((sum, [word, weight]) => {
    const count = counts.get(word) ?? 0;
    return sum + weight * count * 2.2 / (count + 1.2 * (0.25 + 0.75 * length / average));
  }, 0) })).filter(({ score }) => score > 0).sort((left, right) => right.score - left.score || left.id.localeCompare(right.id))
    .slice(0, limit).map(({ id, about }) => ({ id, about }));
}

/** Reads the topic whose exact "subject/topic" ID appears in the text. */
export function findCurriculumByRef(knowledgeRoot: string | undefined, text: string): CurriculumExcerpt | null {
  const root = resolveTrustedKnowledgeRoot(knowledgeRoot);
  const refs = new Set(text.match(/(?<![\w/.-])[a-z0-9]+(?:-[a-z0-9]+)*\/[a-z0-9]+(?:-[a-z0-9]+)*(?![\w/-])/gu));
  if (!root || !refs.size) return null;
  for (const { topicId, topicName, concepts } of eachSubject(root)) {
    for (const { id, title } of concepts) {
      if (typeof id !== "string" || !refs.has(`${topicId}/${id}`)) continue;
      const summary = readSummary(root, topicId, id);
      if (summary) return { topicId, topicName, conceptId: id, title: typeof title === "string" ? title : id, ...summary };
    }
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
  if (!query.length) return null;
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
    /** Alias words that matched, so context checks can recognise them. */
    aliasTerms: string[];
  }

  const candidates: Candidate[] = [];
  const prefixCandidates: Candidate[] = [];

  for (const topic of topics as RawTopicEntry[]) {
    const topicId = topic?.id;
    if (typeof topicId !== "string" || !ID_RE.test(topicId)) continue;
    const manifest = readManifest(root, topicId) as RawTopicManifest | null;
    if (!Array.isArray(manifest?.concepts)) continue;
    const topicTerms = tokens(`${typeof manifest.topicName === "string" ? manifest.topicName : ""} ${topicId}`);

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
        containsPhrase(orderedQuery, titleTokens.slice(0, prefixLength));
      // Authored aliases are unambiguous everyday names, so one contiguous hit is enough.
      const aliasTerms = (Array.isArray(concept.aliases) ? concept.aliases : [])
        .map((alias) => (typeof alias === "string" ? tokens(alias) : []))
        .filter((alias) => containsPhrase(orderedQuery, alias))
        .sort((a, b) => b.length - a.length)[0] ?? [];
      // A one-word title such as "Pods" matches only when nothing else in the
      // question points to another subject.
      const known = new Set([...names, ...topicTerms]);
      const bareTitleMatch =
        titleTokens.length === 1 &&
        query.includes(titleTokens[0]!) &&
        query.every((term) => known.has(term) || known.has(CONTEXT_ALIASES.get(term) ?? term));
      const strongMatch = nameMatch || bareTitleMatch || aliasTerms.length > 0;
      const normalMatch = strongMatch || (overlap >= 2 && overlap / query.length >= 0.5);
      if (!normalMatch && !prefixMatch) continue;

      (normalMatch ? candidates : prefixCandidates).push({
        score: (strongMatch ? 10 : 0) + aliasTerms.length + overlap * (overlap / query.length),
        topicId,
        topicName: typeof manifest.topicName === "string" ? manifest.topicName : topicId,
        conceptId: concept.id,
        title: concept.title,
        aliasTerms,
      });
    }
  }

  if (!candidates.length && prefixCandidates.length === 1) {
    candidates.push(prefixCandidates[0]!);
  }
  candidates.sort((a, b) => b.score - a.score);
  for (const { score: _score, aliasTerms, ...concept } of candidates) {
    const summary = readSummary(root, concept.topicId, concept.conceptId);
    if (!summary) continue;

    // A title (or title prefix) can name different concepts in different fields.
    // Require authored context for an explicit qualifier before returning a match.
    const names = new Set([...tokens(concept.title + " " + concept.conceptId), ...aliasTerms]);
    const context = new Set([...names, ...tokens(concept.topicName + " " + summary.excerpt)]);
    if (qualifiers.every((qualifier) => supportsQualifier(qualifier, names, context, aliasTerms.length ? 1 : 2))) {
      return { ...concept, ...summary };
    }
  }
  return null;
}
