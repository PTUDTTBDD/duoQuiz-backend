export interface ModelPricing {
  inputPer1M: number;
  outputPer1M: number;
  cachedInputPer1M: number;
}

const PRICING_TABLE: Record<string, ModelPricing> = {
  "gemini-3.6-flash": { inputPer1M: 0.3, outputPer1M: 2.5, cachedInputPer1M: 0.075 },
  "gemini-3.5-flash-lite": { inputPer1M: 0.1, outputPer1M: 0.4, cachedInputPer1M: 0.025 },
  "gemini-3.5-flash": { inputPer1M: 0.3, outputPer1M: 2.5, cachedInputPer1M: 0.075 },
  "gemini-2.5-flash-lite": { inputPer1M: 0.1, outputPer1M: 0.4, cachedInputPer1M: 0.025 },
  "gemini-2.5-flash": { inputPer1M: 0.3, outputPer1M: 2.5, cachedInputPer1M: 0.075 },
  "gemini-2.0-flash": { inputPer1M: 0.1, outputPer1M: 0.4, cachedInputPer1M: 0.025 },
  "gpt-4o-mini": { inputPer1M: 0.15, outputPer1M: 0.6, cachedInputPer1M: 0.075 },
  "gpt-4o": { inputPer1M: 2.5, outputPer1M: 10.0, cachedInputPer1M: 1.25 },
  "fake-quiz-v1": { inputPer1M: 0, outputPer1M: 0, cachedInputPer1M: 0 },
};

const DEFAULT_PRICING: ModelPricing = { inputPer1M: 0.3, outputPer1M: 2.5, cachedInputPer1M: 0.075 };

export function estimateLlmCostUsd(params: {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cachedTokens?: number;
}): number {
  if (params.model.endsWith(":free") || params.model === "openrouter/free") {
    return 0;
  }
  const pricing = PRICING_TABLE[params.model] ?? DEFAULT_PRICING;
  const cached = Math.max(0, params.cachedTokens ?? 0);
  const uncachedInput = Math.max(0, params.inputTokens - cached);
  const output = Math.max(0, params.outputTokens);

  const cost =
    (uncachedInput / 1_000_000) * pricing.inputPer1M +
    (cached / 1_000_000) * pricing.cachedInputPer1M +
    (output / 1_000_000) * pricing.outputPer1M;

  return Number(cost.toFixed(6));
}
