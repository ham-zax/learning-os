import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { getResponseGuidance, getTeachingGuidance, teachingContractSha256, teachingContractVersion } from "../src/teacher-guidance.js";

describe("shared teaching contract", () => {
  it("uses the authoritative packaged bytes and version", () => {
    const doc = readFileSync(new URL("../skills/learning-os-teacher/references/shared-teaching-contract.md", import.meta.url));
    expect(teachingContractSha256).toBe(createHash("sha256").update(doc).digest("hex"));
    expect(teachingContractVersion).toBe("1.2.1");
    const answerCoverage = getTeachingGuidance("answer_coverage").rules.join(" ");
    expect(answerCoverage).toContain("single-criterion atomic split");
    expect(answerCoverage).toContain("Never credit an undemonstrated required point");
    expect(answerCoverage).not.toMatch(/\bcriteria\b|\brubric\b/i);
    expect(answerCoverage).toContain("do not downgrade the assessment merely because an optional exploratory follow-up remains unanswered");
    expect(answerCoverage).toContain("Respect requests to pause or stop without automatically submitting or grading");
    expect(answerCoverage).toContain("quote verbatim or clearly identify excerpts and summaries");
    expect(getTeachingGuidance("performance_coverage").rules.join(" ")).toContain("quote verbatim or clearly identify excerpts and summaries");
    expect(getResponseGuidance("practice").rules.join(" ")).toContain("entire original challenge");
    expect(getResponseGuidance("practice").rules.join(" ")).toContain("do not grade unrelated material");
    expect(() => getTeachingGuidance("unknown")).toThrow(/Unknown teaching situation/);
  });

  it("keeps causal preconditions in both ordinary teaching routes without premature reveal", () => {
    const explain = getTeachingGuidance("adhoc_explain").rules;
    const stepwise = getTeachingGuidance("adhoc_stepwise").rules;
    const causal = "Explain the actual causal sequence and relevant preconditions, not merely operation names.";
    expect(explain).toContain(causal);
    expect(stepwise).toContain(causal);
    expect(stepwise.join(" ")).toContain("relevant curriculum references");
    expect(stepwise.join(" ")).toContain("do not reveal it prematurely");
    expect(stepwise.join(" ")).toContain("after two misses");
    expect(stepwise.join(" ")).toContain("Never create tracked evidence");
  });

  it("adds adaptive design probes only to an authorized interview", () => {
    expect(getResponseGuidance("interview", true).situations).toContain("design_interview");
    expect(getResponseGuidance("mock", true).situations).not.toContain("design_interview");
    expect(getResponseGuidance("practice", true).situations).not.toContain("design_interview");
  });

  it.each(["interview", "mock"])("limits %s response guidance to uninterrupted performance", mode => {
    const guidance = getResponseGuidance(mode);
    expect(guidance.situations).toEqual(["performance_coverage", "interview_mock"]);
    expect(guidance.rules.join(" ")).toContain("Defer coaching");
    expect(guidance.rules.join(" ")).not.toContain("persist the verbatim partial answer and advance");
  });
});
