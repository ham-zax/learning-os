// npm 10/11 report an array. npm 12 keys the same records by package name.
export function singlePackResult(report) {
  const packages = Array.isArray(report) ? report :
    report && Object.keys(report).length === 1 && Object.hasOwn(report, "learning-os") ? [report["learning-os"]] : [];
  const [pkg] = packages;
  if (packages.length !== 1 || pkg?.name !== "learning-os" || typeof pkg.filename !== "string" ||
      !/^learning-os-[a-zA-Z0-9.+_-]+\.tgz$/u.test(pkg.filename) || !Array.isArray(pkg.files) ||
      !pkg.files.length || pkg.files.some(file => typeof file?.path !== "string" || !file.path)) {
    throw new Error("Expected npm pack --json output for one Learning OS package.");
  }
  return pkg;
}

// tsconfig.json compiles tracked src/**/*.ts with rootDir=src, outDir=dist,
// declaration/declarationMap/sourceMap enabled. No other dist files are public.
const generatedSuffixes = [".js", ".js.map", ".d.ts", ".d.ts.map"];

export function expectedCompiledFiles(trackedFiles) {
  const expected = new Set();
  for (const source of trackedFiles) {
    if (!source.startsWith("src/") || !source.endsWith(".ts") || source.endsWith(".d.ts")) {
      continue;
    }
    const stem = source.slice("src/".length, -".ts".length);
    for (const suffix of generatedSuffixes) {
      expected.add(`dist/${stem}${suffix}`);
    }
  }
  return expected;
}

// Validate the exact npm pack file list, not just the local dist directory.
export function compiledPackageProblems(packageFiles, trackedFiles) {
  const expected = expectedCompiledFiles(trackedFiles);
  const packed = new Set(packageFiles.filter((path) => path.startsWith("dist/")));
  return {
    unexpected: [...packed].filter((path) => !expected.has(path)).sort(),
    missing: [...expected].filter((path) => !packed.has(path)).sort(),
  };
}

const curriculumIds = [
  "backend-systems", "coding-interview", "foundry", "frontend-revision",
  "kubernetes", "llm", "spring-framework", "system-design", "trader",
];
const teacherSkill = "skills/learning-os-teacher";
const requiredFiles = [
  "docs/first-use.md",
  "docs/operations.md",
  "dist/cli.js",
  "dist/kernel-cli.js",
  "dist/mcp-server.js",
  "dist/mcp-http.js",
  "knowledge/manifest.json",
  ...curriculumIds.map((id) => `knowledge/${id}/manifest.json`),
  `${teacherSkill}/SKILL.md`,
  `${teacherSkill}/references/shared-teaching-contract.md`,
];

const publicRoots = [
  "dist/",
  ...curriculumIds.map((id) => `knowledge/${id}/`),
  "templates/",
  `${teacherSkill}/`,
];
const publicFiles = new Set(["LICENSE", "README.md", "package.json", "knowledge/manifest.json", "docs/first-use.md", "docs/operations.md"]);
const privateDirectory = /(^|\/)(data|state|plans|specs|profiles|private|internal|evals?|evaluations?|artifacts?|reports?|results?|runs?|holdouts?|fixtures|transcripts?|resumes?|secrets?|credentials?)(\/|$)/i;
const privateConfig = /(^|\/)(\.env[^/]*(\/|$)|(?:config|repos|registry|credentials?|secrets?)\.(?:json|ya?ml|toml)$|intent-bindings\.json[^/]*$|\.provisioning\.json$)/i;
const privateOutput = /(^|\/)(behavioral-prep\.md|progress(?:-report)?\.html|[^/]*(?:holdout|transcript|eval-report|evaluation-report)[^/]*\.(?:jsonl?|md|txt|html))$/i;

// Check the names npm reports after applying its allowlist and ignore rules.
// Tracked runtime implementation and source maps pass only via the dist gate.
export function packageResourceProblems(packageFiles, trackedFiles) {
  const packed = new Set(packageFiles);
  const tracked = new Set(trackedFiles);
  const forbidden = [...packed].filter((path) =>
    (!publicFiles.has(path) && !publicRoots.some((root) => path.startsWith(root)))
    || privateDirectory.test(path.replace(/^dist\/evaluation\//u, "dist/"))
    || privateConfig.test(path)
    || /\.(db|sqlite|sqlite3)(-|$)/i.test(path)
    || privateOutput.test(path)
    || (!path.startsWith("dist/") && !tracked.has(path)));
  return {
    forbidden: forbidden.sort(),
    missing: requiredFiles.filter((path) => !packed.has(path)),
  };
}
