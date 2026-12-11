import type { ReposConfig } from "../runtime-config.js";

export type SourceRouteDecision =
  | { kind: "general_or_curriculum" }
  | { kind: "registered_repository"; repo: string; evidence: string[]; requiresConfirmation: boolean }
  | { kind: "clarify_ambiguous"; candidates: string[]; reason: string };

const NON_REPO_DISCLAIMER =
  /\bnot\s+(?:(?:a|an|the|our|your|this)\s+)?(?:software\s+(?:project|(?:repos?|repositor(?:y|ies))|codebase)|(?:repos?|repositor(?:y|ies))|codebase)\b/iu;
const REPOSITORY_CUE =
  /\b(?:(?:repos?|repositor(?:y|ies))|codebase|source\s+(?:code|files?)|(?:renderer|compiler)\s+code|package\.json|tsconfig(?:\.json)?|pull\s+request)\b|\b(?:src|packages|apps|lib)\//iu;
const SOURCE_REFERENCE = "(?:code|files?|repos?|repositor(?:y|ies)|codebases?|(?:private\\s+)?sources?(?:\\s+(?:code|files?|excerpts?))?)";
const SOURCE_EXCLUSION = new RegExp(
  "\\bno\\s+(?:(?:private|local|project|repository)\\s+)?" + SOURCE_REFERENCE + "\\b|" +
  "\\b(?:without|avoid|exclude|skip|never|do\\s+not|don['’]t)\\b(?:\\s+[\\p{L}'’-]+){0,7}\\s+" + SOURCE_REFERENCE + "\\b|" +
  "\\bnot\\s+(?:from|using|through)(?:\\s+[\\p{L}'’-]+){0,5}\\s+" + SOURCE_REFERENCE + "\\b",
  "iu",
);

/** Resolve explicit source constraints before positive repository cues. */
export function excludesRepositorySources(question: string): boolean {
  return NON_REPO_DISCLAIMER.test(question) || SOURCE_EXCLUSION.test(question);
}

const FILE_REFERENCE = /\b(?:[\w.-]+\/)*[\w.-]+\.(?:[cm]?js|jsx|tsx?|json|py|rs|go|toml|ya?ml)\b/giu;
const SOFTWARE_TERMS = [
  "git", "commits?", "branches?", "typescript", "javascript", "python", "rust",
  "react", "node\\.js", "npm", "api", "cli", "sdk", "mcp", "sql", "http", "json", "yaml",
  "renderers?", "compilers?", "parsers?", "query\\s+engine", "ui", "runtimes?", "middleware",
  "endpoints?", "routing", "routers?", "handlers?", "patch(?:es|ed|ing)?", "sync(?:s|ed|ing)?",
  "bundles?", "bundlers?", "linters?", "packages?", "imports?", "exports?", "refactor(?:ing)?",
  "stack\\s+trace", "bugs?", "exceptions?", "entry[ -]?points?", "hooks?", "plugins?",
  "serializ(?:e|es|ed|ing|ation)", "schema\\s+validation",
].join("|");
const SOFTWARE_CUE = new RegExp("\\b(?:" + SOFTWARE_TERMS + ")\\b", "iu");
const LANGUAGE_OR_RUNTIME_CUE = /\b(?:in|with|uses?|using)\s+(Go|Node)\b|\b(Go|Node)\s+(?:code|modules?|runtimes?)\b/u;
const COMMON_NOUN_PREFIX =
  /\ban?\s+(?:(?!(?:and|or|in|of|for|to|is|was|with|at|named|called)\b)[\p{L}-]+\s+){0,2}["“]?$/iu;

const GENERIC_PATH_TOKENS = new Set([
  "src", "lib", "index", "main", "util", "type", "common", "core", "app", "pkg", "package",
  "test", "fixture", "spec", "readme", "config", "shared", "code", "repo", "repository", "codebase",
  "project", "file", "folder", "directory", "doc", "module", "base", "name", "helper", "data", "status",
  "function", "structure", "architecture", "system", "component", "state", "source", "design",
  "model", "material", "report", "element", "unit", "flow", "layer", "pattern", "table", "rule",
  "law", "class", "object", "interface", "context", "value", "key", "record", "network",
  "scale", "token", "block", "chain", "bridge",
]);

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^$\{\}()|[\]\\]/gu, "\\$&");
}

function namePattern(name: string): string {
  return "(?<![\\p{L}\\p{N}_])" + escapeRegex(name) + "(?![\\p{L}\\p{N}_])";
}

function usesGeneralFraming(question: string, name: string): boolean {
  const escaped = escapeRegex(name);
  const framing = new RegExp(
    "\\busing\\s+(?:[\\p{L}-]+\\s+){0,3}" + escaped +
      "(?:e|es|s)?\\s+as\\s+an?\\s+(?:analogy|metaphor)\\b|" +
    namePattern(name) + "\\s+(?:functions?|serves?|acts?)\\s+as\\s+an?\\s+(?:analogy|metaphor)\\b|" +
    "\\bwhy\\s+[^?.!]*\\b(?:named|called)\\s+(?:after\\s+)?[\"“]?" + namePattern(name) + "|" +
    "\\b(?:origin|etymology)\\s+of\\s+(?:the\\s+)?(?:(?:[\\p{L}-]+\\s+){0,3}(?:name|word|term)\\s+)?[\"“]?" +
      namePattern(name),
    "iu",
  );
  return framing.test(question);
}

function identifierTokens(text: string): string[] {
  return text
    .replace(/([\p{Lu}])([\p{Lu}][\p{Ll}])/gu, "$1 $2")
    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token.length >= 2)
    .map((token) => token.replace(/(?:ies$|(?<!s|u)s$)/u, (ending) => ending === "ies" ? "y" : ""));
}

export function configuredRepoNames(reposConfig?: ReposConfig): string[] {
  return Object.keys(reposConfig?.repos ?? {});
}

export function resolveSourceRoute(
  reposConfig: ReposConfig | undefined,
  question: string,
): SourceRouteDecision {
  const general = { kind: "general_or_curriculum" } as const;
  const names = configuredRepoNames(reposConfig).sort();
  if (!reposConfig || !names.length || excludesRepositorySources(question)) return general;
  if (names.some((name) => usesGeneralFraming(question, name))) return general;

  const registeredNameTokens = new Set(names.flatMap(identifierTokens));
  const repos = names.map((repo) => {
    const entry = reposConfig.repos[repo]!;
    const paths = [...new Set([...entry.allowedPaths, ...(entry.entryPoints ?? [])])];
    const identifiers = new Set(paths
      .flatMap((path) => identifierTokens(path.replace(/\.[^./]+$/u, "")))
      .filter((token) => !GENERIC_PATH_TOKENS.has(token) && !registeredNameTokens.has(token)));
    const name = namePattern(repo);
    return {
      repo,
      paths,
      identifiers,
      mention: new RegExp(name, "giu"),
      boundSoftwareCue: new RegExp(
        name + "(?:['’]s)?\\s+(?:(?!(?:in|of|for|to|is|was|with|at)\\b)[\\p{L}-]+\\s+){0,2}" +
          "(?:" + SOFTWARE_TERMS + "|(?:repos?|repositor(?:y|ies))|codebase)\\b",
        "iu",
      ),
    };
  });
  const named = new Map<string, Set<string>>();
  const inferred = new Map<string, Set<string>>();
  const byPath = new Map<string, Set<string>>();
  const bySubsystem = new Map<string, Set<string>>();
  let hasNamedReference = false;
  let hasRepositoryCue = false;

  for (const sentence of question.split(/[?!;\r\n]+|\.(?=\s|$)/u)) {
    const repositoryCue = sentence.match(REPOSITORY_CUE)?.[0];
    const subject = sentence.replace(/,?\s*\b(?:in|as)\s+(?:a\s+)?(?:json|yaml)(?:\s+(?:format|object))?\s*$/iu, "");
    const language = subject.match(LANGUAGE_OR_RUNTIME_CUE);
    const softwareCue = subject.match(SOFTWARE_CUE)?.[0] ?? language?.[1] ?? language?.[2];
    const files = [...sentence.matchAll(FILE_REFERENCE)].map(([file]) => file!.toLowerCase());
    const terms = new Set(identifierTokens(sentence));
    hasRepositoryCue ||= Boolean(repositoryCue || files.length);

    for (const { repo, paths, identifiers, mention, boundSoftwareCue } of repos) {
      const pathEvidence = paths.filter((path) => {
        const lower = path.toLowerCase();
        return files.some((file) => file === lower || lower.endsWith("/" + file));
      });
      const subsystemEvidence = [...terms].filter((term) => identifiers.has(term));
      const mentions = [...sentence.matchAll(mention)];
      hasNamedReference ||= mentions.length > 0;
      if (mentions.length) {
        const usesCommonNoun = mentions.every(({ index }) => COMMON_NOUN_PREFIX.test(sentence.slice(0, index)));
        if (usesCommonNoun && !pathEvidence.length && !boundSoftwareCue.test(subject)) continue;
        const cue = repositoryCue ?? softwareCue ?? files[0];
        // A word from an approved filename suggests relevance, not permission to read.
        if (!cue && !pathEvidence.length) {
          addEvidence(inferred, repo, subsystemEvidence);
          continue;
        }
        addEvidence(named, repo, [...pathEvidence, ...subsystemEvidence, ...(cue ? [cue] : [])]);
      } else {
        addEvidence(byPath, repo, pathEvidence);
        if (repositoryCue || softwareCue) addEvidence(bySubsystem, repo, subsystemEvidence);
      }
    }
  }

  if (hasNamedReference) return chooseRoute(named) ?? chooseRoute(inferred, true) ?? general;
  if (byPath.size) return chooseRoute(byPath)!;
  if (hasRepositoryCue && bySubsystem.size) {
    return chooseRoute(bySubsystem)!;
  }
  if (hasRepositoryCue && names.length > 1) return clarify(names);
  return general;
}

function addEvidence(matches: Map<string, Set<string>>, repo: string, evidence: string[]): void {
  if (!evidence.length) return;
  const accumulated = matches.get(repo) ?? new Set<string>();
  for (const item of evidence) accumulated.add(item);
  matches.set(repo, accumulated);
}

function clarify(candidates: string[]): SourceRouteDecision {
  return {
    kind: "clarify_ambiguous",
    candidates,
    reason: "Which registered repository do you mean?",
  };
}

function chooseRoute(matches: Map<string, Set<string>>, requiresConfirmation = false): SourceRouteDecision | null {
  if (matches.size > 1) return clarify([...matches.keys()].sort());
  for (const [repo, evidence] of matches) {
    return { kind: "registered_repository", repo, evidence: [...evidence], requiresConfirmation };
  }
  return null;
}

export function matchConfiguredRepoInQuestion(
  reposConfig: ReposConfig | undefined,
  question: string,
): string | null {
  const decision = resolveSourceRoute(reposConfig, question);
  return decision.kind === "registered_repository" && !decision.requiresConfirmation ? decision.repo : null;
}
