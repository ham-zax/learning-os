import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { getResponseGuidance, getTeachingGuidance, teachingContractSha256, teachingContractVersion } from "../src/teacher-guidance.js";

describe("shared teaching contract", () => {
  it("uses the authoritative packaged bytes and version", () => {
    const doc = readFileSync(new URL("../skills/learning-os-teacher/references/shared-teaching-contract.md", import.meta.url));
    expect(teachingContractSha256).toBe(createHash("sha256").update(doc).digest("hex"));
    expect(teachingContractVersion).toBe("1.1.0");
    expect(getTeachingGuidance("answer_coverage").rules.join(" ")).toContain("single-criterion atomic split");
    expect(getResponseGuidance("practice").rules.join(" ")).toContain("entire original challenge");
    expect(getResponseGuidance("practice").rules.join(" ")).toContain("do not grade unrelated material");
    expect(() => getTeachingGuidance("unknown")).toThrow(/Unknown teaching situation/);
  });

  it.each(["interview", "mock"])("limits %s response guidance to uninterrupted performance", mode => {
    const guidance = getResponseGuidance(mode);
    expect(guidance.situations).toEqual(["performance_coverage", "interview_mock"]);
    expect(guidance.rules.join(" ")).toContain("Defer coaching");
    expect(guidance.rules.join(" ")).not.toContain("persist the verbatim partial answer and advance");
  });
});
