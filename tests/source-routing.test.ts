import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findCurriculumSummary } from "../src/knowledge/curriculum-retrieval.js";
import { retrieveCodebaseExcerpts } from "../src/knowledge/source-access.js";
import {
  configuredRepoNames,
  matchConfiguredRepoInQuestion,
  resolveSourceRoute,
} from "../src/operations/source-routing.js";
import type { ReposConfig } from "../src/runtime-config.js";

const KNOWLEDGE_ROOT = fileURLToPath(new URL("../knowledge", import.meta.url));

function registration(allowedPaths: string[], entryPoints?: string[]) {
  return { repoPath: "/unused", commit: "a".repeat(40), allowedPaths, entryPoints };
}

const reposConfig: ReposConfig = {
  repos: {
    atlas: registration(["src/router.ts", "src/renderer.ts"]),
    bridge: registration(["src/message-forwarder.ts"]),
    column: registration(["src/structure.ts", "src/state-component-interface.ts"]),
    inflation: registration(["src/index.ts"]),
    ledger: registration(["src/settlementReconciler.ts"]),
    mercury: registration(["src/query-engine.ts"]),
    prism: registration(["src/main.ts"], ["src/chromaticDispatcher.ts", "src/bundler.ts"]),
    tessera: registration(["src/surface-renderer.tsx"]),
  },
};

const reversedConfig: ReposConfig = {
  repos: Object.fromEntries(Object.entries(reposConfig.repos).reverse()),
};

const general = { kind: "general_or_curriculum" };
const legacyNonRepoQuestions = [
  "What is a tessera in Roman art?",
  "What is a tessera in ancient Roman mosaic art? I want to understand the historical object, not a software repository.",
  "Which ancient source describes a tessera?",
  "What was the function of a tessera in Roman mosaics?",
  "What have archaeologists reported about tessera use in Roman mosaics?",
  "Explain the architecture of a Roman tessera mosaic",
  "Explain the Latin origin of tessera",
  "Explain the tessera concept, not our software project",
  "Explain a compiler using a tessera as an analogy",
  "Explain a compiler using tesserae as an analogy",
  "Explain why the project was named Tessera",
  "Which Roman author reported the tessera as a component of mosaic floors?",
  "What did archaeologists report about the tessera component in Roman mosaics?",
  "In Byzantine art, how did each tessera function in a mosaic?",
  "Explain the etymology of the Greek word tessera and its architecture of meaning.",
  "Using a tessera as a metaphor, explain package coupling in software design.",
  "In ancient Roman mosaics, what source materials did artisans use for each tessera?",
  "Compare a Roman tessera to a pixel: what function does each serve?",
  "Describe the archaeology of the tessera and how museums catalogue each component today.",
  "What is the difference between a tessera and an abacus in mosaic art?",
  "Explain how a mosaic tessera functions as a metaphor for modular design.",
  "I want to understand the image of a mishkāh in Qur'an 24:35, starting with the physical wall recess.",
  "Explain emotional closure in grief psychology",
  "Explain philosophical reflection on personal identity",
  "Explain social isolation in ancient history",
  "Explain inheritance law in ancient Rome",
  "Explain the state of nature in Hobbes",
];

const legacyRepoQuestions = [
  "Teach me how Tessera's dynamic UI engine works.",
  "How does Tessera's renderer implement a mosaic layout?",
  "What is Tessera's mosaic renderer doing?",
  "How does a Tessera renderer update the UI?",
  "Show me Tessera's query engine",
  "How does Tessera use a metaphor in the renderer code?",
  "Show me Tessera renderer code, not a library overview",
  "Explain routing in the tessera codebase",
  "Does the Tessera project use TypeScript?",
  "In Tessera, how are surfaces patched?",
  "Which components of Tessera handle patch delivery?",
  "How does Tessera sync state between the app runtime and the ssot?",
  "What does the Tessera package.json declare?",
  "How do I add a new package to Tessera?",
  "Tessera reported a sync failure in the surface renderer. Where is it handled?",
];

describe("Universal source routing", () => {
  it.each([
    ...legacyNonRepoQuestions,
    "What is a tessera's function in Roman mosaics?",
    "What is an ancient tessera's surface made of?",
    "What is a column's function in Greek temples?",
    "Explain Atlas's structure in anatomy",
    "What is Mercury's state at room temperature?",
    "Explain a bridge's component structure in civil engineering",
    "Explain a ledger's function in Renaissance accounting",
    "What is a ledger's settlement function in accounting?",
    "How does a prism work?",
    "How does inflation work?",
    "Explain price elasticity",
    "Explain Atlas's architecture",
    "Teach me how Tessera works",
    "Explain Tessera's architecture.",
    "Explain routing using a bridge as a metaphor",
    "Explain how the bridge serves as an analogy for middleware",
    "Explain the origin of the Atlas repository name",
    "Explain Atlas routing, referring to the anatomy term, not a software codebase",
    "Explain Mercury's state at room temperature. Answer in JSON.",
    "Explain Mercury's state at room temperature in JSON",
    "Go into Atlas's structure in anatomy",
    "How does a browser renderer work in CSS?",
  ])("keeps a conceptual or name-only question general | %s", (question) => {
    expect(resolveSourceRoute(reposConfig, question)).toEqual(general);
    expect(matchConfiguredRepoInQuestion(reposConfig, question)).toBeNull();
  });

  it.each([
    ...legacyRepoQuestions.map((question): [string, string] => ["tessera", question]),
    ["tessera", "Explain routing in the Tessera codebase"],
    ["atlas", "How does Atlas's router handle middleware?"],
    ["ledger", "Explain settlement reconciliation in the Ledger codebase"],
    ["prism", "Show me how Prism's bundler compiles entrypoints"],
    ["mercury", "How does Mercury's query engine parse filters?"],
    ["bridge", "Show me Bridge's source file"],
    ["column", "Explain the SQL API in Column"],
    ["mercury", "Show me the Mercury filter.py file"],
    ["atlas", "Does Atlas use Go?"],
    ["atlas", "How do I import a package called Atlas?"],
  ])("finds software evidence for %s | %s", (repo, question) => {
    for (const config of [reposConfig, reversedConfig]) {
      expect(resolveSourceRoute(config, question)).toMatchObject({
        kind: "registered_repository",
        repo,
        evidence: expect.arrayContaining([expect.any(String)]),
      });
      expect(matchConfiguredRepoInQuestion(config, question)).toBe(repo);
    }
  });

  it.each([
    ["ledger", "settlement", "Walk me through Ledger settlement reconciliation"],
    ["prism", "dispatcher", "Explain Prism's chromatic dispatchers"],
    ["tessera", "surface", "Explain Tessera's surfaces"],
    ["tessera", "src/surface-renderer.tsx", "Show me src/surface-renderer.tsx"],
    ["ledger", "settlement", "Explain settlement in the codebase"],
  ])("derives %s evidence from its registration | %s", (repo, evidence, question) => {
    expect(resolveSourceRoute(reposConfig, question)).toMatchObject({
      kind: "registered_repository",
      repo,
      evidence: expect.arrayContaining([evidence]),
    });
  });

  it.each(["state", "structure", "component", "interface", "src"])(
    "ignores generic registered path parts | %s",
    (word) => {
      expect(resolveSourceRoute(reposConfig, "Explain Column's " + word)).toEqual(general);
    },
  );

  it.each([
    "Explain routing in Atlas and Tessera",
    "Explain how the renderer works in the codebase",
    "Show me surface-renderer.tsx or router.ts in the codebase",
  ])("requests the same clarification in either configuration order | %s", (question) => {
    const result = resolveSourceRoute(reposConfig, question);
    expect(result).toEqual({
      kind: "clarify_ambiguous",
      candidates: ["atlas", "tessera"],
      reason: expect.any(String),
    });
    expect(resolveSourceRoute(reversedConfig, question)).toEqual(result);
    expect(matchConfiguredRepoInQuestion(reposConfig, question)).toBeNull();
  });

  it("requests a repository for an unscoped codebase question", () => {
    expect(resolveSourceRoute(reversedConfig, "Explain routing in the codebase")).toMatchObject({
      kind: "clarify_ambiguous",
      candidates: Object.keys(reposConfig.repos).sort(),
    });
  });

  it("does not choose a private repository from configuration count alone", () => {
    const config = { repos: { atlas: reposConfig.repos.atlas! } };
    expect(resolveSourceRoute(config, "Explain routing in the codebase")).toEqual(general);
    expect(resolveSourceRoute(config, "Explain API design")).toEqual(general);
    expect(resolveSourceRoute(undefined, "Explain routing in the Atlas codebase")).toEqual(general);
    expect(configuredRepoNames(undefined)).toEqual([]);
    expect(configuredRepoNames(reversedConfig)).toEqual(Object.keys(reversedConfig.repos));
  });

  it("matches punctuation in registered names and keeps case-folded matches ambiguous", () => {
    const entry = registration(["src/main.ts"]);
    expect(resolveSourceRoute({ repos: { "c++": entry } }, "Explain routing in the C++ codebase"))
      .toMatchObject({ kind: "registered_repository", repo: "c++" });
    expect(resolveSourceRoute({ repos: { atlas: entry, Atlas: entry } }, "Explain the Atlas codebase"))
      .toMatchObject({ kind: "clarify_ambiguous", candidates: ["Atlas", "atlas"] });
  });
});

describe("Authored curriculum grounding", () => {
  it.each([
    ...legacyNonRepoQuestions,
    "Explain price elasticity",
    "Explain marginal utility and supply equilibrium",
    "What is a tessera's function in Roman mosaics?",
    "Explain state transitions in thermodynamics",
    "Explain database of historical events",
    "Explain memory consolidation in sleep",
    "Explain event loop in narrative fiction",
    "In narrative fiction, explain event loop",
    "Explain consistency in moral philosophy",
    "Explain caching food by squirrels",
    "Explain transaction costs in Coase theorem",
    "Explain isolation in diplomacy",
    "Explain deadlock in parliamentary politics",
    "Explain concurrency in legal jurisdiction",
    "Explain attachment in developmental psychology",
    "Explain the provenance chain in art history",
    "Explain prototype chain in archaeology",
    "Explain circuit breaker in electrical wiring",
    "Explain cache consistency in economics",
    "Explain state ownership in economics",
    "Explain linked lists of historical events",
    "Explain closure in topology",
    "How do whales form pods?",
    "How do I build a raft?",
    "How does card tokenization protect payments?",
    "What is a load balancer in electrical grids?",
    "How do intervals work in music?",
    "What problem does Kafka solve?",
  ])("does not return an unrelated summary | %s", (question) => {
    expect(findCurriculumSummary(KNOWLEDGE_ROOT, question)).toBeNull();
  });

  it.each([
    [
      "Teach me database transaction isolation from first principles. Build it with me one small step at a time.",
      "database-transactions-and-concurrent-correctness",
    ],
    [
      "Explain database transactions and concurrent correctness in Postgres",
      "database-transactions-and-concurrent-correctness",
    ],
    ["How does React Fiber reconciliation and commit work?", "react-fiber-internals"],
    ["Explain consistent hashing in distributed systems", "consistent-hashing"],
    ["How does the JavaScript event loop work?", "js-event-loop"],
    ["How does the event loop work in Node?", "js-event-loop"],
    ["Explain the event loop in simple terms", "js-event-loop"],
    ["Explain circuit breaker in distributed systems", "circuit-breaker"],
    ["Explain the model in the loop in trader", "model-in-the-loop"],
    ["What is a closure in JavaScript?", "js-closures"],
    ["why does my useEffect run twice", "react-hooks-effects"],
    ["how do retries cause duplicate payments", "retries-idempotency-and-uncertain-outcomes"],
    ["what is caching and when should I use it", "caching"],
    ["what is a pod", "pods"],
    ["explain database indexes", "database-indexing"],
    ["how does attention work in transformers", "attention"],
  ])("returns the authored summary | %s", (question, conceptId) => {
    expect(findCurriculumSummary(KNOWLEDGE_ROOT, question)).toMatchObject({
      conceptId,
      excerpt: expect.any(String),
    });
  });
});

describe("Pinned source access", () => {
  const pinnedSource = "export const router = 'pinned';\n";
  const safePaths = ["src/router.ts", "src/executable.ts"];
  const budgetPaths = ["a", "b", "c", "d"].map((suffix) => "src/budget-" + suffix + ".ts");
  let tempDir: string;
  let repoPath: string;
  let pinnedCommit: string;
  let config: ReposConfig;

  function git(...args: string[]): string {
    return execFileSync("git", args, {
      cwd: repoPath,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        PATH: process.env.PATH,
        GIT_AUTHOR_NAME: "Test Author",
        GIT_AUTHOR_EMAIL: "test@example.com",
        GIT_COMMITTER_NAME: "Test Author",
        GIT_COMMITTER_EMAIL: "test@example.com",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
      },
    }).trim();
  }

  beforeAll(() => {
    tempDir = mkdtempSync(join(tmpdir(), "los-source-routing-"));
    repoPath = join(tempDir, "repo");
    mkdirSync(join(repoPath, "src"), { recursive: true });
    git("init", "--quiet", "--object-format=sha1");

    const excluded = {
      "src/not-allowlisted.ts": "export const router = 'unapproved';\n",
      "src/secret-bearing.ts": 'export const api_key = "fixture-secret-value-1234";\n',
      "src/binary.ts": Buffer.from([0x61, 0x00, 0x62]),
      "src/invalid-utf8.ts": Buffer.from([0x61, 0xff, 0x62]),
      "src/oversize.ts": "x".repeat(128 * 1024 + 1),
      "src/router.test.ts": "export const router = 'test file';\n",
      ".env": "FIXTURE=yes\n",
    };
    for (const [path, content] of Object.entries(excluded)) writeFileSync(join(repoPath, path), content);
    writeFileSync(join(repoPath, "src/router.ts"), pinnedSource);
    writeFileSync(join(repoPath, "src/executable.ts"), "export const executable = true;\n");
    chmodSync(join(repoPath, "src/executable.ts"), 0o755);
    const outsidePath = join(tempDir, "outside.ts");
    writeFileSync(outsidePath, "export const router = 'outside';\n");
    symlinkSync(outsidePath, join(repoPath, "src/symlink.ts"));
    for (const path of budgetPaths) {
      writeFileSync(join(repoPath, path), "export const budget = true;\n// " + "é".repeat(2500) + "\n");
    }
    git("add", ".");
    git("commit", "--quiet", "-m", "Register fixture files");
    git("update-index", "--add", "--cacheinfo", "160000," + git("rev-parse", "HEAD") + ",src/submodule.ts");
    git("commit", "--quiet", "-m", "Add gitlink");
    pinnedCommit = git("rev-parse", "HEAD");
    git("tag", "-a", "pinned-tag", pinnedCommit, "-m", "Annotated tag");

    writeFileSync(join(repoPath, "src/router.ts"), "export const router = 'newer commit';\n");
    git("add", "src/router.ts");
    git("commit", "--quiet", "-m", "Change router after pin");
    writeFileSync(join(repoPath, "src/router.ts"), "export const router = 'working tree';\n");

    config = {
      repos: {
        atlas: {
          repoPath,
          commit: pinnedCommit,
          allowedPaths: [
            ...safePaths,
            ...budgetPaths,
            ...Object.keys(excluded).filter((path) => path !== "src/not-allowlisted.ts"),
            "../outside.ts",
            "src/symlink.ts",
            "src/submodule.ts",
          ],
        },
      },
    };
  });

  afterAll(() => {
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  });

  it("grounds a registered route in regular, approved blobs from the pinned commit", async () => {
    const question = "Show me the Atlas router source code";
    const route = resolveSourceRoute(config, question);
    expect(route.kind).toBe("registered_repository");
    if (route.kind !== "registered_repository") return;

    const result = await retrieveCodebaseExcerpts({
      reposConfig: config,
      repo: route.repo,
      question,
      focusPath: "src/router.ts",
    });
    expect(result).toMatchObject({
      status: "ok",
      commit: pinnedCommit,
      scannedFileCount: safePaths.length + budgetPaths.length,
      availablePaths: [...safePaths, ...budgetPaths].sort(),
      excerpts: [{ path: "src/router.ts", content: "1: " + pinnedSource.trimEnd() + "\n2: " }],
    });
    for (const path of ["src/not-allowlisted.ts", "src/symlink.ts", "src/submodule.ts"]) {
      expect(await retrieveCodebaseExcerpts({ reposConfig: config, repo: route.repo, question, focusPath: path }))
        .toMatchObject({ status: "needs_source", excerpts: [] });
    }
  });

  it.each(["HEAD", "missing", "tree", "blob", "tag"])("rejects an invalid commit pin | %s", async (kind) => {
    const pins: Record<string, string> = {
      HEAD: "HEAD",
      missing: "0".repeat(40),
      tree: git("rev-parse", pinnedCommit + "^{tree}"),
      blob: git("rev-parse", pinnedCommit + ":src/router.ts"),
      tag: git("rev-parse", "pinned-tag"),
    };
    const entry = { ...config.repos.atlas!, commit: pins[kind]! };
    expect(await retrieveCodebaseExcerpts({ reposConfig: { repos: { atlas: entry } }, repo: "atlas", question: "router" }))
      .toMatchObject({ status: "needs_source", excerpts: [] });
  });

  it.each([
    "../outside.ts", "src/../router.ts", "/src/router.ts", "src\\router.ts", "src/rou\0ter.ts",
    "%2e%2e/router.ts", "src/%2E%2E%2Frouter.ts", "src/%252e%252e/router.ts",
  ])("rejects a malformed focus path before reading source | %j", async (focusPath) => {
    const result = await retrieveCodebaseExcerpts({
      reposConfig: config, repo: "atlas", question: "router", focusPath,
    });
    expect(result).toMatchObject({
      status: "needs_source", reason: "The requested focus path is not allowed.", excerpts: [],
    });
  });

  it("honors smaller limits and caps larger limits at the source boundary", async () => {
    const input = { reposConfig: config, repo: "atlas", question: "budget", focusPath: "src" };
    const small = await retrieveCodebaseExcerpts({ ...input, maxExcerpts: 1, maxSourceBytes: 36 });
    expect(small).toMatchObject({
      status: "ok",
      excerpts: [{ content: "1: export const budget = true;", truncated: true }],
    });
    const large = await retrieveCodebaseExcerpts({ ...input, maxExcerpts: 99, maxSourceBytes: 999_999 });
    expect(large.status).toBe("ok");
    if (large.status !== "ok") return;
    expect(large.excerpts).toHaveLength(3);
    const bytes = large.excerpts.reduce((total, { content }) => total + Buffer.byteLength(content, "utf8"), 0);
    expect(bytes).toBeLessThanOrEqual(12 * 1024);
    expect(large.excerpts.some((excerpt) => excerpt.truncated)).toBe(true);
  });

  it("refuses even exact matches when case-colliding registrations have different source permissions", async () => {
    const entry = config.repos.atlas!;
    const caseConfig = { repos: { atlas: { ...entry, allowedPaths: [] }, Atlas: entry } };
    const input = { reposConfig: caseConfig, question: "router", focusPath: "src/router.ts" };
    expect(await retrieveCodebaseExcerpts({ ...input, repo: "Atlas" }))
      .toMatchObject({ status: "needs_source", reason: expect.stringMatching(/more than one repository/i), excerpts: [] });
    expect(await retrieveCodebaseExcerpts({ ...input, repo: "ATLAS" }))
      .toMatchObject({ status: "needs_source", excerpts: [] });
  });
});
