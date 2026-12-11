import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { compiledPackageProblems, packageResourceProblems } from "./package-artifacts.mjs";

function inspectLocalPackage() {
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const packed = spawnSync(npm, ["pack", "--dry-run", "--ignore-scripts", "--json"], { encoding: "utf8" });
  if (packed.status !== 0) throw new Error(`Package inspection failed: ${packed.error ?? packed.stderr}`);
  return packed.stdout;
}

const [packResult, ...extra] = process.argv.slice(2);
if (extra.length) throw new Error("Usage: node scripts/check-package.mjs [npm-pack-result.json]");
const packages = JSON.parse(packResult ? readFileSync(packResult, "utf8") : inspectLocalPackage());
if (!Array.isArray(packages) || packages.length !== 1 || packages[0]?.name !== "learning-os" ||
    !Array.isArray(packages[0].files) || packages[0].files.some((file) => typeof file?.path !== "string")) {
  throw new Error("Expected npm pack --json output for one Learning OS package.");
}
const files = packages[0].files.map((file) => file.path);
const tracked = spawnSync("git", ["ls-files", "-z"], { encoding: "utf8" });
if (tracked.status !== 0) throw new Error("Package privacy verification requires the source Git checkout.");
const sources = tracked.stdout.split("\0").filter(Boolean);
const { unexpected, missing } = compiledPackageProblems(files, sources);
const resources = packageResourceProblems(files, sources);
const problems = [
  ...resources.forbidden.map((path) => `Private or unreviewed package file: ${path}`),
  ...unexpected.map((path) => `Unexpected compiled artifact without tracked source: ${path}`),
  ...missing.map((path) => `Missing compiled artifact (run npm run build): ${path}`),
  ...resources.missing.filter((path) => !missing.includes(path)).map((path) => `Required package file is missing: ${path}`),
];
if (problems.length) throw new Error(problems.join("\n"));
console.log(`Package privacy check passed (${files.length} files; no learner state or unreviewed sources).`);
