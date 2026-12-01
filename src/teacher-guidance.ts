import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const text = readFileSync(new URL("../skills/learning-os-teacher/references/shared-teaching-contract.md", import.meta.url), "utf8");
export const teachingContractSha256 = createHash("sha256").update(text).digest("hex");
export const teachingContractVersion = /^Version: (\d+\.\d+\.\d+)$/m.exec(text)?.[1];
if (!teachingContractVersion) throw new Error("Shared teaching contract version is missing.");
const sections = new Map<string, string[]>();
let current: string[] | undefined;
for (const line of text.split("\n")) {
  if (line.startsWith("## ")) {
    const name = line.slice(3).trim();
    if (sections.has(name)) throw new Error("Duplicate teaching situation: " + name);
    current = [];
    sections.set(name, current);
  } else if (current && line.startsWith("- ")) current.push(line.slice(2));
}
export function getTeachingGuidance(...situations: string[]) {
  const rules = situations.flatMap(situation => {
    const section = sections.get(situation);
    if (!section?.length) throw new Error("Unknown teaching situation: " + situation);
    return section;
  });
  return { version: teachingContractVersion, sha256: teachingContractSha256, situations, rules };
}
export function getResponseGuidance(mode: string, designInterviewProbes = false) {
  return mode === "interview" || mode === "mock"
    ? getTeachingGuidance("performance_coverage", "interview_mock", ...(mode === "interview" && designInterviewProbes ? ["design_interview"] : []))
    : getTeachingGuidance("answer_coverage", "learner_signals", "capability_visuals");
}
