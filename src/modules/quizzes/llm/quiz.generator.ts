import { GoogleGenAI } from "@google/genai";
import OpenAI from "openai";
import { env } from "../../../config/env.js";
import type { PromptChunk } from "./prompt.js";
import { buildQuizGenerationPrompt } from "./prompt.js";

export interface QuizGenerationInput {
  subjectName: string;
  questionCount: number;
  difficulty: string;
  chunks: PromptChunk[];
  model: string;
}

export interface QuizGenerationResult {
  provider: "gemini" | "openai" | "fake";
  model: string;
  rawPayload?: unknown;
  rawText?: string;
  usedChunkIds: Set<string>;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  usageKnown?: boolean;
  latencyMs: number;
}

export interface QuizGenerator {
  readonly provider: "gemini" | "openai" | "fake";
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
    const { systemPrompt, userPrompt, usedChunkIds } = buildQuizGenerationPrompt(input);
    const ai = new GoogleGenAI({ apiKey: this.apiKey });
    const started = Date.now();
    const response = await ai.models.generateContent({
      model: input.model,
      contents: userPrompt,
      config: {
        systemInstruction: systemPrompt,
        responseMimeType: "application/json",
        temperature: 0.3,
      },
    });
    const latencyMs = Date.now() - started;
    const usage = response.usageMetadata;

    // M8: Return rawText alongside token usage BEFORE parsing JSON so usage/cost is recorded even on malformed JSON
    return {
      provider: this.provider,
      model: input.model,
      rawText: response.text ?? "",
      usedChunkIds,
      inputTokens: usage?.promptTokenCount ?? 0,
      outputTokens: usage?.candidatesTokenCount ?? 0,
      cachedTokens: usage?.cachedContentTokenCount ?? 0,
      usageKnown: Boolean(usage),
      latencyMs,
    };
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
    const { systemPrompt, userPrompt, usedChunkIds } = buildQuizGenerationPrompt(input);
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

export function createQuizGenerator(provider: "gemini" | "openai" | "fake" = env.LLM_PROVIDER): QuizGenerator {
  switch (provider) {
    case "gemini":
      return new GeminiQuizGenerator();
    case "openai":
      return new OpenAiQuizGenerator();
    case "fake":
      return new FakeQuizGenerator();
  }
}
