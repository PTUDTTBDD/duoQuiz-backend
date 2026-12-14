import { GoogleGenAI } from "@google/genai";
import OpenAI from "openai";
import { env } from "../../../config/env.js";
import type { PageRangeFilter, QuizOutputLanguage } from "../prompt-analyzer.js";
import type { PromptChunk, ResolvedOutputLanguage } from "./prompt.js";
import { buildQuizGenerationPrompt } from "./prompt.js";

const OPENROUTER_API_URL = "https://openrouter.ai/api/v1/chat/completions";
const OPENROUTER_TIMEOUT_MS = 55_000;
const OPENROUTER_RETRY_DELAYS_MS = [1500];
const OPENROUTER_RETRYABLE_STATUS = new Set([429, 502, 503, 504]);

function isOpenRouterReasoningModel(model: string): boolean {
  const lower = model.toLowerCase();
  return (
    lower.includes("muse-ember") ||
    lower.includes("nemotron") ||
    lower.includes("deepseek-r1") ||
    lower.includes("qwen") ||
    lower.includes("thinking") ||
    lower.includes("reason") ||
    /\bo[134](-|:|$)/.test(lower)
  );
}

function isThinkingConfigRejection(error: unknown): boolean {
  const message = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  return (
    message.includes("thinking") ||
    message.includes("thinkingconfig") ||
    message.includes("thinking_budget") ||
    message.includes("unknown name") ||
    message.includes("invalid_argument")
  );
}

export type LlmProviderName = "gemini" | "openrouter" | "openai" | "fake";

export interface QuizGenerationInput {
  subjectName: string;
  questionCount: number;
  difficulty: string;
  chunks: PromptChunk[];
  model: string;
  customPrompt?: string;
  outputLanguage?: QuizOutputLanguage;
  pageRange?: PageRangeFilter;
  focusKeywords?: string[];
}

export interface QuizGenerationResult {
  provider: LlmProviderName;
  model: string;
  rawPayload?: unknown;
  rawText?: string;
  usedChunkIds: Set<string>;
  aliasToChunkId?: Map<string, string>;
  resolvedLanguage?: ResolvedOutputLanguage;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  usageKnown?: boolean;
  latencyMs: number;
}

export interface QuizGenerator {
  readonly provider: LlmProviderName;
  generateQuiz(input: QuizGenerationInput): Promise<QuizGenerationResult>;
}

export class GeminiQuizGenerator implements QuizGenerator {
  readonly provider = "gemini" as const;
  private readonly apiKey: string;

  constructor(apiKey: string = env.GEMINI_API_KEY) {
    this.apiKey = apiKey;
  }

  async generateQuiz(input: QuizGenerationInput): Promise<QuizGenerationResult> {
    if (!this.apiKey) {
      throw new Error("GEMINI_API_KEY is not configured");
    }
    const { systemPrompt, userPrompt, usedChunkIds, aliasToChunkId, resolvedLanguage } =
      buildQuizGenerationPrompt(input);
    const ai = new GoogleGenAI({ apiKey: this.apiKey });
    const started = Date.now();
    const thinkingBudget = input.difficulty === "hard" ? 512 : 0;

    let response;
    try {
      response = await ai.models.generateContent({
        model: input.model,
        contents: userPrompt,
        config: {
          systemInstruction: systemPrompt,
          responseMimeType: "application/json",
          temperature: 0.3,
          thinkingConfig: { thinkingBudget },
        },
      });
    } catch (error) {
      if (!isThinkingConfigRejection(error)) {
        throw error;
      }
      response = await ai.models.generateContent({
        model: input.model,
        contents: userPrompt,
        config: {
          systemInstruction: systemPrompt,
          responseMimeType: "application/json",
          temperature: 0.3,
        },
      });
    }

    const latencyMs = Date.now() - started;
    const usage = response.usageMetadata;

    // M8: Return rawText alongside token usage BEFORE parsing JSON so usage/cost is recorded even on malformed JSON
    return {
      provider: this.provider,
      model: input.model,
      rawText: response.text ?? "",
      usedChunkIds,
      aliasToChunkId,
      resolvedLanguage,
      inputTokens: usage?.promptTokenCount ?? 0,
      outputTokens: usage?.candidatesTokenCount ?? 0,
      cachedTokens: usage?.cachedContentTokenCount ?? 0,
      usageKnown: Boolean(usage),
      latencyMs,
    };
  }
}

interface OpenRouterCompletionResponse {
  choices?: Array<{
    message?: {
      content?: string | Array<{ type?: string; text?: string }>;
    };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: {
      cached_tokens?: number;
    };
  };
  error?: {
    message?: string;
  };
}

function extractOpenRouterContent(resp: OpenRouterCompletionResponse): string {
  const content = resp.choices?.[0]?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .filter((part) => part?.type === "text" && typeof part.text === "string")
      .map((part) => part.text ?? "")
      .join("");
  }
  return "";
}

export class OpenRouterQuizGenerator implements QuizGenerator {
  readonly provider = "openrouter" as const;
  private readonly apiKey: string;

  constructor(apiKey: string = env.OPENROUTER_API_KEY) {
    this.apiKey = apiKey;
  }

  async generateQuiz(input: QuizGenerationInput): Promise<QuizGenerationResult> {
    if (!this.apiKey) {
      throw new Error("OPENROUTER_API_KEY is not configured");
    }

    const { systemPrompt, userPrompt, usedChunkIds, aliasToChunkId, resolvedLanguage } =
      buildQuizGenerationPrompt(input);
    const body: Record<string, unknown> = {
      model: input.model,
      temperature: 0.25,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
    };
    if (isOpenRouterReasoningModel(input.model)) {
      body.reasoning = { effort: "low" };
    }

    const started = Date.now();
    let retryCount = 0;
    let reasoningStripped = false;
    let lastError: unknown;

    while (retryCount <= OPENROUTER_RETRY_DELAYS_MS.length) {
      const signal =
        typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
          ? AbortSignal.timeout(OPENROUTER_TIMEOUT_MS)
          : undefined;

      try {
        const response = await fetch(OPENROUTER_API_URL, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            "Content-Type": "application/json",
            "HTTP-Referer": "https://duoquiz.app",
            "X-Title": "DuoQuiz Quiz Generator",
          },
          body: JSON.stringify(body),
          ...(signal ? { signal } : {}),
        });

        if (response.status === 400 && "reasoning" in body && !reasoningStripped) {
          delete body.reasoning;
          reasoningStripped = true;
          continue;
        }

        if (!response.ok) {
          const err = new Error(`OpenRouter request failed (${response.status})`);
          if (OPENROUTER_RETRYABLE_STATUS.has(response.status) && retryCount < OPENROUTER_RETRY_DELAYS_MS.length) {
            const delayMs = OPENROUTER_RETRY_DELAYS_MS[retryCount];
            retryCount += 1;
            await new Promise((resolve) => setTimeout(resolve, delayMs));
            continue;
          }
          throw err;
        }

        const data = (await response.json()) as OpenRouterCompletionResponse;
        if (data.error) {
          throw new Error(`OpenRouter API error: ${data.error.message ?? "unknown"}`);
        }

        const latencyMs = Date.now() - started;
        return {
          provider: this.provider,
          model: input.model,
          rawText: extractOpenRouterContent(data),
          usedChunkIds,
          aliasToChunkId,
          resolvedLanguage,
          inputTokens: data.usage?.prompt_tokens ?? 0,
          outputTokens: data.usage?.completion_tokens ?? 0,
          cachedTokens: data.usage?.prompt_tokens_details?.cached_tokens ?? 0,
          usageKnown: Boolean(data.usage),
          latencyMs,
        };
      } catch (error) {
        lastError = error;
        // Fail fast on TimeoutError/AbortError so worker immediately falls back to next model instead of stalling 3x
        const isTransientNetworkError = error instanceof TypeError;
        if (isTransientNetworkError && retryCount < OPENROUTER_RETRY_DELAYS_MS.length) {
          const delayMs = OPENROUTER_RETRY_DELAYS_MS[retryCount];
          retryCount += 1;
          await new Promise((resolve) => setTimeout(resolve, delayMs));
          continue;
        }
        throw error;
      }
    }

    throw lastError instanceof Error ? lastError : new Error("OpenRouter quiz generation failed");
  }
}

export class OpenAiQuizGenerator implements QuizGenerator {
  readonly provider = "openai" as const;
  private readonly apiKey: string;

  constructor(apiKey: string = env.OPENAI_API_KEY) {
    this.apiKey = apiKey;
  }

  async generateQuiz(input: QuizGenerationInput): Promise<QuizGenerationResult> {
    if (!this.apiKey) {
      throw new Error("OPENAI_API_KEY is not configured");
    }
    const { systemPrompt, userPrompt, usedChunkIds, aliasToChunkId, resolvedLanguage } =
      buildQuizGenerationPrompt(input);
    const client = new OpenAI({ apiKey: this.apiKey });
    const started = Date.now();
    const completion = await client.chat.completions.create({
      model: input.model,
      temperature: 0.3,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
    });
    const latencyMs = Date.now() - started;

    // M8: Return rawText + usage before JSON parsing
    return {
      provider: this.provider,
      model: input.model,
      rawText: completion.choices[0]?.message?.content ?? "",
      usedChunkIds,
      aliasToChunkId,
      resolvedLanguage,
      inputTokens: completion.usage?.prompt_tokens ?? 0,
      outputTokens: completion.usage?.completion_tokens ?? 0,
      cachedTokens: completion.usage?.prompt_tokens_details?.cached_tokens ?? 0,
      usageKnown: Boolean(completion.usage),
      latencyMs,
    };
  }
}

export class FakeQuizGenerator implements QuizGenerator {
  readonly provider = "fake" as const;

  async generateQuiz(input: QuizGenerationInput): Promise<QuizGenerationResult> {
    const { usedChunkIds } = buildQuizGenerationPrompt(input);
    const started = Date.now();
    const usable = input.chunks.filter((c) => usedChunkIds.has(c.id));
    if (usable.length === 0) {
      throw new Error("No usable chunks available for quiz generation");
    }

    const diff =
      input.difficulty === "easy" || input.difficulty === "medium" || input.difficulty === "hard"
        ? input.difficulty
        : "medium";

    const questions = Array.from({ length: input.questionCount }, (_, index) => {
      const chunk = usable[index % usable.length];
      const snippet = chunk.content.replace(/\s+/g, " ").trim().slice(0, 90);
      const correctIndex = index % 4;
      const options = [
        `Nội dung đúng theo trang ${chunk.pageNumber}: ${snippet}`,
        `Phương án nhiễu A cho câu ${index + 1}`,
        `Phương án nhiễu B cho câu ${index + 1}`,
        `Phương án nhiễu C cho câu ${index + 1}`,
      ];
      if (correctIndex !== 0) {
        [options[0], options[correctIndex]] = [options[correctIndex], options[0]];
      }
      return {
        questionText: `Câu hỏi ${index + 1} (${input.subjectName} - trang ${chunk.pageNumber}): Ý nào phù hợp nhất với tài liệu?`,
        options,
        correctIndex,
        explanation: `Đáp án dựa trên nội dung trang ${chunk.pageNumber} của tài liệu ${chunk.documentName}.`,
        difficulty: diff,
        sourceChunkIds: [chunk.id],
      };
    });

    return {
      provider: this.provider,
      model: "fake-quiz-v1",
      rawPayload: { questions },
      usedChunkIds,
      inputTokens: Math.max(100, usable.reduce((sum, c) => sum + Math.ceil(c.content.length / 4), 0)),
      outputTokens: input.questionCount * 60,
      cachedTokens: 0,
      usageKnown: true,
      latencyMs: Math.max(1, Date.now() - started),
    };
  }
}

export function createQuizGenerator(provider: LlmProviderName = env.LLM_PROVIDER): QuizGenerator {
  switch (provider) {
    case "gemini":
      return new GeminiQuizGenerator();
    case "openrouter":
      return new OpenRouterQuizGenerator();
    case "openai":
      return new OpenAiQuizGenerator();
    case "fake":
      return new FakeQuizGenerator();
  }
}
