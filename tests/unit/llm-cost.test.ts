import { describe, expect, it } from "vitest";
import { estimateLlmCostUsd } from "../../src/modules/quizzes/llm/cost.js";

describe("estimateLlmCostUsd", () => {
  it("calculates Gemini flash-lite cost including cached tokens", () => {
    const cost = estimateLlmCostUsd({
      model: "gemini-2.5-flash-lite",
      inputTokens: 100_000,
      cachedTokens: 40_000,
      outputTokens: 10_000,
    });
    // uncached: 60k * 0.1/1M = 0.006, cached: 40k * 0.025/1M = 0.001, output: 10k * 0.4/1M = 0.004 => 0.011
    expect(cost).toBe(0.011);
  });

  it("returns 0 for fake provider model", () => {
    expect(
      estimateLlmCostUsd({ model: "fake-quiz-v1", inputTokens: 5000, outputTokens: 2000 }),
    ).toBe(0);
  });

  it("calculates OpenAI gpt-4o-mini cost", () => {
    const cost = estimateLlmCostUsd({
      model: "gpt-4o-mini",
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
    });
    expect(cost).toBe(0.75);
  });
});
