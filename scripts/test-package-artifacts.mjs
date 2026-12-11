import assert from "node:assert/strict";
import test from "node:test";
import {
  singlePackResult,
  compiledPackageProblems,
  expectedCompiledFiles,
  packageResourceProblems,
} from "./package-artifacts.mjs";

const sources = ["src/cli.ts", "src/kernel/teacher.ts", "src/types.d.ts"];
const validFiles = [...expectedCompiledFiles(sources)];

test("only tracked TypeScript modules produce allowed compiled artifacts", () => {
  assert.equal(validFiles.length, 8);
  assert.ok(validFiles.includes("dist/cli.js"));
  assert.ok(validFiles.includes("dist/kernel/teacher.d.ts.map"));
  assert.ok(!validFiles.some((file) => file.includes("types.d")));
  assert.deepEqual(compiledPackageProblems(validFiles, sources), {
    unexpected: [],
    missing: [],
  });
});

test("a retired compiled module cannot enter the package", () => {
  const files = [...validFiles, "dist/interview/retired.js", "dist/interview/retired.js.map"];
  assert.deepEqual(compiledPackageProblems(files, sources), {
    unexpected: ["dist/interview/retired.js", "dist/interview/retired.js.map"],
    missing: [],
  });
});

test("unexpected non-JavaScript artifacts are also rejected", () => {
  const result = compiledPackageProblems([...validFiles, "dist/legacy.txt"], sources);
  assert.deepEqual(result.unexpected, ["dist/legacy.txt"]);
});

test("missing build outputs fail package verification", () => {
  const result = compiledPackageProblems(validFiles.filter((path) => path !== "dist/cli.js"), sources);
  assert.deepEqual(result, { unexpected: [], missing: ["dist/cli.js"] });
});

test("other tracked package resources are not compiled artifacts", () => {
  const result = compiledPackageProblems([...validFiles, "knowledge/manifest.json"], sources);
  assert.deepEqual(result, { unexpected: [], missing: [] });
});

test("tracked private data, config, and evaluation output still fail package verification", () => {
  const privateFiles = [
    "data/profiles/frontend/tutor.db",
    "docs/agent-plans/private-qualification.md",
    "knowledge/backend-systems/config.json",
    "knowledge/backend-systems/holdouts/scenario.md",
    "knowledge/backend-systems/evaluation/run.json",
    "knowledge/backend-systems/intent-bindings.json.guard.db",
    "knowledge/backend-systems/learner.sqlite3-wal",
    "knowledge/backend-systems/progress.html",
    "knowledge/backend-systems/repos.json",
    "knowledge/backend-systems/results/run.json",
    "knowledge/backend-systems/session-transcript.jsonl",
    "knowledge/coding-interview/behavioral-prep.md",
    "skills/learning-os-teacher/.env.local",
    "skills/learning-os-teacher/config.toml",
  ];
  assert.deepEqual(packageResourceProblems(privateFiles, privateFiles).forbidden, privateFiles.sort());
});

test("untracked public-looking curriculum and teacher files fail package verification", () => {
  const files = [
    "knowledge/backend-systems/concepts/new-personal-topic.md",
    "skills/learning-os-teacher/references/unreviewed.md",
  ];
  assert.deepEqual(packageResourceProblems(files, []).forbidden, files);
});

test("tracked curriculum, maintained skill, and compiled evaluation implementation can ship", () => {
  const resources = [
    "docs/first-use.md",
    "docs/operations.md",
    "knowledge/backend-systems/concepts/database-transactions-and-concurrent-correctness.md",
    "knowledge/frontend-revision/challenges/js-promises-predict/calibration.json",
    "skills/learning-os-teacher/SKILL.md",
    "skills/learning-os-teacher/references/shared-teaching-contract.md",
  ];
  const compiled = [...expectedCompiledFiles(["src/evaluation/cli.ts"])];
  assert.deepEqual(packageResourceProblems([...resources, ...compiled], resources).forbidden, []);
});

test("missing resources include both transports, indexed curricula, and teacher guidance", () => {
  const [present, absent] = [
    "skills/learning-os-teacher/SKILL.md",
    "skills/learning-os-teacher/references/shared-teaching-contract.md",
  ];
  const { missing } = packageResourceProblems([present], [present]);
  assert.ok(missing.includes(absent));
  assert.ok(!missing.includes(present));
  assert.ok(missing.includes("dist/mcp-server.js"));
  assert.ok(missing.includes("dist/mcp-http.js"));
  assert.ok(missing.includes("docs/first-use.md"));
  assert.ok(missing.includes("docs/operations.md"));
  assert.equal(missing.filter((path) => /^knowledge\/[^/]+\/manifest\.json$/.test(path)).length, 9);
});

test("pack reports identify one tarball and retain private paths for rejection on npm 10–12", () => {
  const pkg = { name: "learning-os", filename: "learning-os-0.1.0.tgz", files: [{ path: "data/profiles/private/tutor.db" }] };
  for (const report of [[pkg], { "learning-os": pkg }]) {
    const result = singlePackResult(report);
    assert.equal(result.filename, pkg.filename);
    assert.deepEqual(packageResourceProblems(result.files.map(file => file.path), []).forbidden, [pkg.files[0].path]);
  }
  for (const report of [null, [], [pkg, pkg], { "learning-os": pkg, other: pkg }, { other: pkg },
    [{ ...pkg, files: [{}] }], [{ ...pkg, filename: "../learning-os-1.tgz" }]]) {
    assert.throws(() => singlePackResult(report));
  }
});
