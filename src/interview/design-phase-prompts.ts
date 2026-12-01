// Pure, fixed system-design phase prompts, shared by the drill and its kernel guard.
// No caller-supplied coaching text or mutable problem-bank lookup is needed.
import type { SystemDesignProblem } from "./problems.js";

export type DesignPhase = "requirements" | "highLevel" | "deepDive" | "tradeOffs" | "complete";
export const PHASE_ORDER: readonly DesignPhase[] = ["requirements", "highLevel", "deepDive", "tradeOffs"];

export interface InterviewerPrompt {
  phase: string;
  prompt: string;
  followUp?: string;
}
type PromptState = {
  problem: Pick<SystemDesignProblem, "title" | "description" | "tags" | "rubric">;
  currentPhase: DesignPhase;
};

function extractFirstComponent(problem: Pick<SystemDesignProblem, "rubric" | "tags" | "title">): string {
  // Try to pull a component name from the first rubric deepDive entry.
  const first = problem.rubric.deepDive[0];
  if (first) {
    const match = first.match(/(?:deep dive into|component|service|module)[:\s]*(.+)/i);
    if (match?.[1]) return match[1].trim();
  }
  // Fallback: first tag or the problem title.
  return problem.tags[0] ?? problem.title.replace(/^System Design:\s*/i, "");
}

export function getPhasePrompt(state: PromptState): InterviewerPrompt {
  const { problem, currentPhase } = state;

  switch (currentPhase) {
    case "requirements":
      return {
        phase: "requirements",
        prompt: `For the problem "${problem.title}":\n\n${problem.description}\n\nWhat are the functional and non-functional requirements? Consider scalability, availability, latency, and any constraints or assumptions.`,
        followUp: "Can you estimate the scale? How many users, requests per second, data volume?",
      };

    case "highLevel":
      return {
        phase: "highLevel",
        prompt: "Walk me through the high-level architecture. What are the major components, and how does data flow between them?",
        followUp: "How would you sketch this on a whiteboard? What are the key interfaces between components?",
      };

    case "deepDive": {
      const component = extractFirstComponent(problem);
      return {
        phase: "deepDive",
        prompt: `Let's dive deeper into ${component}. How does it work internally? What are the data structures, algorithms, or protocols involved?`,
        followUp: "How does this component handle failure? What happens when it goes down?",
      };
    }

    case "tradeOffs":
      return {
        phase: "tradeOffs",
        prompt: "What trade-offs did you make in this design? What alternatives did you consider, and why did you choose this approach?",
        followUp: "If you had to scale this 10x, what would you change? What are the bottlenecks?",
      };

    case "complete":
      return {
        phase: "complete",
        prompt: "The design drill is complete. Submit your responses for grading.",
      };
  }
}
