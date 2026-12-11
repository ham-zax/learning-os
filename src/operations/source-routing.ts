/**
 * Conservative source routing for universal ad-hoc teaching.
 *
 * Detects when an ad-hoc conceptual question actually targets a configured
 * local repository's implementation, while keeping historical, etymological,
 * analogical, and explicitly disclaimed non-repo questions on the ad-hoc path.
 */
import type { ReposConfig } from "../runtime-config.js";

const NON_REPO_DISCLAIMER_RE =
  /\bnot\s+(?:a|the|our|this)?\s*(?:software\s+(?:repo(?:sitory)?|project)|repo(?:sitory)?|codebase)\b/iu;

const STRONG_CODEBASE_CUE_RE =
  /(?:(?:\b(?:repo(?:sitory)?|codebase|source\s+code|source\s+file|surface-renderer|renderer\s+code|app-runtime|agent-runtime|workspace-session)\b)|(?:\b(?:packages|apps|src)\/)|(?:\.(?:ts|tsx|js|mjs|json)\b))/iu;

const PROJECT_TECH_NOUN =
  "(?:project|renderer|renderers|compiler|compilers|ui\\s+engine|dynamic\\s+ui|query\\s+engine|implementation|implementations|architecture|code|routing|handler|handlers|pipeline|pipelines|component|components|module|modules|package|packages|function|functions|schema|schemas|spec|specs|surface|surfaces|cli|api|sync|runtime|store|state|repo(?:sitory)?|codebase)";

export function configuredRepoNames(reposConfig?: ReposConfig): string[] {
  return Object.keys(reposConfig?.repos ?? {});
}

export function matchConfiguredRepoInQuestion(
  reposConfig: ReposConfig | undefined,
  question: string,
): string | null {
  const names = configuredRepoNames(reposConfig);
  const text = String(question ?? "");
  for (const name of names) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (!new RegExp(`\\b${escaped}\\b`, "iu").test(text)) continue;

    // Priority 1: Explicit disclaimer of software/repository intent stays ad-hoc.
    if (NON_REPO_DISCLAIMER_RE.test(text)) continue;

    // Priority 2: Explicit repo-bound analogy, metaphor, naming, or etymology framing stays ad-hoc.
    const analogyOrNaming = new RegExp(
      `(?:\\busing\\s+(?:a\\s+)?${escaped}\\s+as\\s+an?\\s+(?:analogy|metaphor)\\b|\\b${escaped}\\s+(?:functions?|serves?|acts?)\\s+as\\s+an?\\s+(?:analogy|metaphor)\\b|\\bwhy\\s+[^?.!]*\\bwas\\s+named\\s+${escaped}\\b|\\bnamed\\s+(?:after\\s+)?${escaped}\\b|\\b(?:origin|etymology)\\s+of\\s+(?:the\\s+(?:[a-z]+\\s+)?word\\s+)?${escaped}\\b)`,
      "iu",
    );
    if (analogyOrNaming.test(text)) continue;

    // Priority 3: Historical/classical/art domain context stays ad-hoc unless explicit
    // repository/codebase cues or possessive project framing appear.
    const hasPossessiveRepo = new RegExp(`\\b${escaped}(?:'s|’s)\\b`, "iu").test(text);
    const hasExplicitRepoCue =
      /\b(?:repo(?:sitory)?|codebase|source\s+code|renderer\s+code|package\.json)\b/iu.test(text);
    const historicalContext =
      /\b(?:roman|byzantine|greco-roman|ancient|latin|greek|mosaic|mosaics|archaeolog(?:y|ists?|ical)|antiquity|museum|museums|abacus)\b/iu.test(
        text,
      );
    if (historicalContext && !hasPossessiveRepo && !hasExplicitRepoCue) continue;

    // Priority 4: Explicitly project-bound technical pattern (outranks generic English articles).
    const projectBoundTech = new RegExp(
      `(?:\\b${escaped}(?:'s|’s)?\\s+(?:[a-z0-9-]+\\s+){0,2}${PROJECT_TECH_NOUN}\\b|\\b${PROJECT_TECH_NOUN}\\s+(?:in|of|for|to|from|into|within)\\s+(?:the\\s+)?${escaped}\\b|\\b(?:in|within)\\s+${escaped}\\s*,\\s*[^?.!]*\\b${PROJECT_TECH_NOUN}\\b)`,
      "iu",
    );
    if (projectBoundTech.test(text)) return name;

    // Priority 5: Generic article common-noun usage without project-bound tech stays ad-hoc
    // unless an explicit repository/codebase cue is present.
    const articleCommonNoun = new RegExp(`\\b(?:a|an)\\s+${escaped}\\b`, "iu");
    if (articleCommonNoun.test(text) && !hasExplicitRepoCue) continue;

    // Priority 6: Strong unambiguous codebase/file cue referring to the configured project.
    if (STRONG_CODEBASE_CUE_RE.test(text)) return name;

    // Priority 7: Established project-behavior shorthand (e.g., "Teach me how <repo> works").
    if (
      new RegExp(
        `\\bhow\\s+(?:does\\s+)?${escaped}\\s+(?:works?|syncs?|renders?|compiles?|handles?|patches?)\\b`,
        "iu",
      ).test(text)
    ) {
      return name;
    }
  }
  return null;
}
