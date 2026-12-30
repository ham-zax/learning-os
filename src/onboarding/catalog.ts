import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import type {
  CatalogConcept,
  CatalogResolution,
  CatalogTopic,
  IntakeArea,
  KnowledgeCatalog,
  OnboardingIntake,
} from "./types.js";
import { assertSafeId, resolveContainedPath } from "../knowledge/safe-path.js";
import { normalizeAreaKey } from "./types.js";

type RawManifestConcept = {
  id?: unknown;
  title?: unknown;
  prerequisites?: unknown;
  buildsOn?: unknown;
  difficulty?: unknown;
  tags?: unknown;
};

type RawTopicManifest = {
  topicId?: unknown;
  topicName?: unknown;
  description?: unknown;
  concepts?: unknown;
};

function stringArray(value: unknown, label: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error(`${label} must be an array of strings`);
  }
  return [...new Set(value.map((item) => item.trim()).filter(Boolean))].sort();
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${label} must be a non-empty string`);
  }
  return value.trim();
}

function materialRefs(knowledgeRoot: string, topicDir: string, conceptId: string): string[] {
  const candidates = [
    resolveContainedPath(knowledgeRoot, relative(knowledgeRoot, join(topicDir, `${conceptId}.md`))),
    resolveContainedPath(knowledgeRoot, relative(knowledgeRoot, join(topicDir, "concepts", `${conceptId}.md`))),
    resolveContainedPath(knowledgeRoot, relative(knowledgeRoot, join(topicDir, conceptId, "concept.md"))),
  ];
  const exact = candidates.filter((path) => existsSync(path));
  if (exact.length > 0) {
    return exact.map((path) => relative(knowledgeRoot, path)).sort();
  }

  const topicIndex = resolveContainedPath(knowledgeRoot, relative(knowledgeRoot, join(topicDir, "INDEX.md")));
  return existsSync(topicIndex) ? [relative(knowledgeRoot, topicIndex)] : [];
}

function readTopicManifest(knowledgeRoot: string, manifestPath: string): CatalogTopic {
  const raw = JSON.parse(readFileSync(manifestPath, "utf8")) as RawTopicManifest;
  const topicId = requiredString(raw.topicId, `${manifestPath}: topicId`);
  assertSafeId(topicId, "Topic ID");
  const topicName = requiredString(raw.topicName, `${manifestPath}: topicName`);
  const description = typeof raw.description === "string" ? raw.description.trim() : "";
  if (!Array.isArray(raw.concepts)) {
    throw new Error(`${manifestPath}: concepts must be an array`);
  }

  const topicDir = dirname(manifestPath);
  const seen = new Set<string>();
  const concepts = (raw.concepts as RawManifestConcept[])
    .map((entry, index): CatalogConcept => {
      const conceptId = requiredString(entry.id, `${manifestPath}: concepts[${index}].id`);
      assertSafeId(conceptId, "Concept ID");
      if (seen.has(conceptId)) throw new Error(`${manifestPath}: duplicate concept id ${conceptId}`);
      seen.add(conceptId);
      const difficulty = Number(entry.difficulty);
      if (!Number.isInteger(difficulty) || difficulty < 1 || difficulty > 5) {
        throw new Error(`${manifestPath}: invalid difficulty for ${conceptId}`);
      }
      return {
        topicId,
        topicName,
        conceptId,
        title: requiredString(entry.title, `${manifestPath}: ${conceptId}.title`),
        prerequisites: stringArray(entry.prerequisites, `${manifestPath}: ${conceptId}.prerequisites`),
        ...(entry.buildsOn === undefined ? {} : { buildsOn: stringArray(entry.buildsOn, `${manifestPath}: ${conceptId}.buildsOn`) }),
        difficulty,
        tags: stringArray(entry.tags, `${manifestPath}: ${conceptId}.tags`),
        manifestPath: relative(knowledgeRoot, manifestPath),
        materialRefs: materialRefs(knowledgeRoot, topicDir, conceptId),
      };
    })
    .sort((left, right) => left.conceptId.localeCompare(right.conceptId));

  for (const concept of concepts) {
    for (const foundation of concept.buildsOn ?? []) {
      if (!seen.has(foundation) || foundation === concept.conceptId) {
        throw new Error(`${manifestPath}: ${concept.conceptId} has invalid buildsOn reference ${foundation}`);
      }
    }
    for (const prerequisite of concept.prerequisites) {
      if (!seen.has(prerequisite)) {
        throw new Error(`${manifestPath}: ${concept.conceptId} references unknown prerequisite ${prerequisite}`);
      }
    }
  }

  return {
    topicId,
    topicName,
    description,
    manifestPath: relative(knowledgeRoot, manifestPath),
    concepts,
  };
}

/** Read-only snapshot of the repository knowledge catalog. No learner state is touched. */
export function loadKnowledgeCatalog(knowledgeRoot: string): KnowledgeCatalog {
  const topics: CatalogTopic[] = [];
  const seenTopicIds = new Map<string, string>();
  const seenConceptIds = new Map<string, string>();
  const entries = readdirSync(knowledgeRoot, { withFileTypes: true }) as Array<{
    name: string;
    isDirectory(): boolean;
  }>;
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    const manifestPath = resolveContainedPath(knowledgeRoot, `${entry.name}/manifest.json`);
    if (!existsSync(manifestPath)) continue;
    const topic = readTopicManifest(knowledgeRoot, manifestPath);
    const previousTopic = seenTopicIds.get(topic.topicId);
    if (previousTopic) {
      throw new Error(
        `Duplicate catalog topic ID ${topic.topicId}: ${previousTopic} and ${topic.manifestPath}`,
      );
    }
    seenTopicIds.set(topic.topicId, topic.manifestPath);
    for (const concept of topic.concepts) {
      const previousConcept = seenConceptIds.get(concept.conceptId);
      if (previousConcept) {
        throw new Error(
          `Duplicate catalog concept ID ${concept.conceptId}: ${previousConcept} and ${topic.topicId}/${concept.conceptId}`,
        );
      }
      seenConceptIds.set(concept.conceptId, `${topic.topicId}/${concept.conceptId}`);
    }
    topics.push(topic);
  }
  return { topics: topics.sort((left, right) => left.topicId.localeCompare(right.topicId)) };
}

export function allCatalogConcepts(catalog: KnowledgeCatalog): CatalogConcept[] {
  return catalog.topics.flatMap((topic) => topic.concepts);
}

const SUGGESTION_STOP_WORDS = new Set(["a", "an", "and", "for", "of", "or", "the", "to", "vs", "with"]);
const SUGGESTION_GENERIC_TOKENS = new Set([
  "backend",
  "database",
  "design",
  "foundation",
  "fundamental",
  "system",
]);
const SUGGESTION_ALIASES: Readonly<Record<string, readonly string[]>> = {
  transaction: ["acid"],
  isolation: ["acid"],
};

function normalizeSuggestionToken(token: string): string {
  if (token.length > 4 && token.endsWith("s") && !token.endsWith("ss")) {
    return token.slice(0, -1);
  }
  return token;
}

function suggestionTokens(value: string): Set<string> {
  return new Set(
    normalizeAreaKey(value)
      .split("-")
      .map(normalizeSuggestionToken)
      .filter((token) => token.length >= 3 && !SUGGESTION_STOP_WORDS.has(token)),
  );
}

function suggestionInputTokens(value: string): Set<string> {
  const tokens = suggestionTokens(value);
  for (const token of [...tokens]) {
    for (const alias of SUGGESTION_ALIASES[token] ?? []) tokens.add(alias);
  }
  if (tokens.has("database") && tokens.has("fundamental")) tokens.add("sql");
  return tokens;
}

function suggestionScore(concept: CatalogConcept, label: string, inputTokens: ReadonlySet<string>): number {
  const normalized = normalizeAreaKey(label);
  const conceptId = normalizeAreaKey(concept.conceptId);
  const title = normalizeAreaKey(concept.title);
  if (normalized.includes(conceptId) || normalized.includes(title)) return 100;

  const identityTokens = new Set([
    ...suggestionTokens(concept.conceptId),
    ...suggestionTokens(concept.title),
  ]);
  const candidateTokens = new Set([
    ...identityTokens,
    ...concept.tags.flatMap((tag) => [...suggestionTokens(tag)]),
  ]);

  let score = 0;
  for (const token of candidateTokens) {
    if (!inputTokens.has(token)) continue;
    score += SUGGESTION_GENERIC_TOKENS.has(token) ? 1 : 4;
  }
  if (identityTokens.size > 0 && [...identityTokens].every((token) => inputTokens.has(token))) {
    score += 20;
  }
  return score;
}

function suggestedCatalogConcepts(concepts: readonly CatalogConcept[], label: string): CatalogConcept[] {
  const normalized = normalizeAreaKey(label);
  const inputTokens = suggestionInputTokens(label);
  if (!normalized || inputTokens.size === 0) return [];

  return concepts
    .map((concept) => ({ concept, score: suggestionScore(concept, label, inputTokens) }))
    .filter((candidate) => candidate.score >= 4)
    .sort(
      (left, right) =>
        right.score - left.score ||
        left.concept.topicId.localeCompare(right.concept.topicId) ||
        left.concept.conceptId.localeCompare(right.concept.conceptId),
    )
    .slice(0, 5)
    .map((candidate) => candidate.concept);
}

export function resolveCatalogArea(catalog: KnowledgeCatalog, area: IntakeArea): CatalogResolution {
  const concepts = allCatalogConcepts(catalog);

  if (area.custom) {
    return { kind: "missing", suggestedConceptId: normalizeAreaKey(area.label) || "unnamed-concept" };
  }

  if (area.topicId && area.conceptId) {
    const concept = concepts.find(
      (candidate) => candidate.topicId === area.topicId && candidate.conceptId === area.conceptId,
    );
    return concept ? { kind: "concept", concept } : { kind: "missing", suggestedConceptId: area.conceptId };
  }

  if (area.conceptId) {
    const matches = concepts.filter((candidate) => candidate.conceptId === area.conceptId);
    if (matches.length === 1) return { kind: "concept", concept: matches[0] };
    if (matches.length > 1) return { kind: "ambiguous", concepts: matches };
    return { kind: "missing", suggestedConceptId: area.conceptId };
  }

  const normalized = normalizeAreaKey(area.label);
  const conceptMatches = concepts.filter(
    (candidate) =>
      normalizeAreaKey(candidate.conceptId) === normalized ||
      normalizeAreaKey(candidate.title) === normalized,
  );
  if (conceptMatches.length === 1) return { kind: "concept", concept: conceptMatches[0] };
  if (conceptMatches.length > 1) return { kind: "ambiguous", concepts: conceptMatches };

  const topicMatches = catalog.topics.filter(
    (topic) =>
      normalizeAreaKey(topic.topicId) === normalized || normalizeAreaKey(topic.topicName) === normalized,
  );
  if (topicMatches.length === 1) return { kind: "topic", topic: topicMatches[0] };

  const suggestions = suggestedCatalogConcepts(concepts, area.label);
  if (suggestions.length > 0) return { kind: "suggested", concepts: suggestions };

  return { kind: "missing", suggestedConceptId: normalized || "unnamed-concept" };
}

/** Canonical identity key for a resolved or missing onboarding area. */
export function resolutionKey(resolution: CatalogResolution, area: IntakeArea): string {
  if (resolution.kind === "concept") {
    return `concept:${resolution.concept.topicId}/${resolution.concept.conceptId}`;
  }
  if (resolution.kind === "topic") return `topic:${resolution.topic.topicId}`;
  if (resolution.kind === "ambiguous") return `ambiguous:${normalizeAreaKey(area.label)}`;
  if (resolution.kind === "suggested") return `suggested:${normalizeAreaKey(area.label)}`;
  return `missing:${resolution.suggestedConceptId}`;
}

/** Resolve an onboarding area against the catalog and return its canonical identity key. */
export function resolveCatalogAreaKey(catalog: KnowledgeCatalog, area: IntakeArea): string {
  return resolutionKey(resolveCatalogArea(catalog, area), area);
}

/** Collect all excluded areas from direct exclusions and structured exclusion claims. */
export function excludedIntakeAreas(
  intake: Pick<OnboardingIntake, "exclusions" | "sourceClaims">,
): IntakeArea[] {
  return [
    ...(intake.exclusions ?? []),
    ...(intake.sourceClaims ?? []).filter((claim) => claim.kind === "exclusion").map((claim) => claim.area),
  ];
}
