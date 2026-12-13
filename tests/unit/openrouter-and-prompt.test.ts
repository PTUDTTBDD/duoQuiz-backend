import { afterEach, describe, expect, it, vi } from "vitest";
import { computeQuizCacheKey } from "../../src/modules/quizzes/cache-key.js";
import { estimateLlmCostUsd } from "../../src/modules/quizzes/llm/cost.js";
import {
  buildQuizGenerationPrompt,
  computePromptCharBudget,
  sanitizeChunkContentForLlm,
  selectChunksWithinBudget,
  type PromptChunk,
} from "../../src/modules/quizzes/llm/prompt.js";
import { OpenRouterQuizGenerator } from "../../src/modules/quizzes/llm/quiz.generator.js";
import { extractJsonPayload } from "../../src/modules/quizzes/llm/quiz.validator.js";
import { computeQuizAttemptStats } from "../../src/modules/quizzes/quizzes.service.js";

afterEach(() => vi.unstubAllGlobals());

describe("OpenRouter generator, 250-page stratified chunking & LaTeX JSON parsing", () => {
  it("retries OpenRouter without reasoning parameter when provider rejects it with HTTP 400", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn().mockImplementation(async (_url: string, init?: { body?: string }) => {
      const parsed = JSON.parse(init?.body ?? "{}") as Record<string, unknown>;
      bodies.push(parsed);
      if (bodies.length === 1) {
        return { ok: false, status: 400, json: async () => ({ error: { message: "reasoning unsupported" } }) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{ message: { content: JSON.stringify({ questions: [] }) } }],
          usage: { prompt_tokens: 500, completion_tokens: 200 },
        }),
      };
    });
    vi.stubGlobal("fetch", fetchMock);

    const gen = new OpenRouterQuizGenerator("test-openrouter-key");
    const res = await gen.generateQuiz({
      subjectName: "Toán 12",
      questionCount: 5,
      difficulty: "mixed",
      model: "meta/muse-ember-1.1:free",
      chunks: [
        {
          id: "chunk-1",
          documentId: "doc-1",
          documentName: "toan12.pdf",
          pageNumber: 1,
          elementType: "paragraph",
          content: "Hàm số $y = \\frac{x-2}{x-1}$ có tiệm cận đứng $x = 1$.",
        },
      ],
    });

    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toHaveProperty("reasoning");
    expect(bodies[1]).not.toHaveProperty("reasoning");
    expect(res.provider).toBe("openrouter");
    expect(res.inputTokens).toBe(500);
    expect(estimateLlmCostUsd({ model: "meta/muse-ember-1.1:free", inputTokens: 50000, outputTokens: 10000 })).toBe(0);
    expect(estimateLlmCostUsd({ model: "openrouter/free", inputTokens: 50000, outputTokens: 10000 })).toBe(0);
  });

  it("extracts JSON safely even when LLM emits unescaped LaTeX backslashes or outer text", () => {
    const raw = `Here is the quiz JSON:\n{"questions":[{"questionText":"Tìm tiệm cận của $y = \\frac{x-2}{x-1}$ trên $(-\\infty; +\\infty)$ với $x \\in \\mathbb{R}$"}]}\nDone!`;
    const parsed = extractJsonPayload(raw) as { questions: Array<{ questionText: string }> };
    expect(parsed.questions).toHaveLength(1);
    expect(parsed.questions[0].questionText).toContain("\\infty");
    expect(parsed.questions[0].questionText).toContain("\\mathbb{R}");
  });

  it("uses stratified sampling across 200 pages instead of truncating after page 30", () => {
    const largeChunks: PromptChunk[] = Array.from({ length: 200 }, (_, i) => ({
      id: `chunk-${i + 1}`,
      documentId: "doc-200",
      documentName: "Chapter_3_v9.0.pdf",
      pageNumber: i + 1,
      elementType: "paragraph",
      content: `Trang ${i + 1}: ` + "A".repeat(450),
    }));

    const selected = selectChunksWithinBudget(largeChunks, 12_000);
    const maxPageSelected = Math.max(...selected.map((c) => c.pageNumber));
    const minPageSelected = Math.min(...selected.map((c) => c.pageNumber));

    expect(minPageSelected).toBe(1);
    expect(maxPageSelected).toBeGreaterThan(150);
  });

  it("produces distinct cache keys for distinct customPrompt instructions while keeping backward compatibility", () => {
    const base = {
      documentSha256List: ["a".repeat(64)],
      questionCount: 10,
      difficulty: "mixed",
      promptVersion: "quiz-v1",
      modelPolicyVersion: "gemini:gemini-3.5-flash-lite:gemini-3.5-flash",
    };

    const kDefault = computeQuizCacheKey(base);
    const kEmpty = computeQuizCacheKey({ ...base, customPrompt: "   " });
    const kPromptA = computeQuizCacheKey({ ...base, customPrompt: "Tập trung phần TCP" });
    const kPromptB = computeQuizCacheKey({ ...base, customPrompt: "Tập trung phần UDP" });

    expect(kDefault.cacheKey).toBe(kEmpty.cacheKey);
    expect(kPromptA.cacheKey).not.toBe(kDefault.cacheKey);
    expect(kPromptA.cacheKey).not.toBe(kPromptB.cacheKey);
  });

  it("applies dynamic char budget, compact aliases, bbox stripping and cache-friendly prefix ordering", () => {
    expect(computePromptCharBudget(10)).toBe(14_000);
    expect(computePromptCharBudget(15)).toBe(18_000);
    expect(computePromptCharBudget(20)).toBe(22_000);

    expect(
      sanitizeChunkContentForLlm(
        '![Hình minh họa - Trang 1](asset://p0001_fig02.webp "bbox:0.7368,0.2044,0.2165,0.1510")',
        "figure",
      ),
    ).toBe("[HÌNH]");

    const prompt = buildQuizGenerationPrompt({
      subjectName: "Mạng máy tính",
      questionCount: 10,
      difficulty: "hard",
      customPrompt: "Tập trung vào TCP",
      chunks: [
        {
          id: "11111111-1111-4111-8111-111111111111",
          documentId: "doc-1",
          documentName: "Chapter_3_v9.0.pdf",
          pageNumber: 70,
          elementType: "paragraph",
          content: 'Go-Back-N timeout ![Hình minh họa](asset://p0070_fig01.webp "bbox:0.1,0.2,0.3,0.4")',
        },
      ],
    });

    expect(prompt.aliasToChunkId.get("C1")).toBe("11111111-1111-4111-8111-111111111111");
    expect(prompt.userPrompt).toContain("[C1|p70]");
    expect(prompt.userPrompt).toContain("[HÌNH]");
    expect(prompt.userPrompt).not.toContain("asset://");
    expect(prompt.userPrompt).not.toContain("11111111-1111-4111-8111-111111111111");
    expect(prompt.userPrompt.indexOf("Danh sách nguồn:")).toBeLessThan(
      prompt.userPrompt.indexOf("Yêu cầu phiên này:"),
    );
  });

  it("enables low reasoning effort for nemotron and fails fast on TimeoutError without triple retrying", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const timeoutErr = Object.assign(new Error("The operation timed out"), { name: "TimeoutError" });
    const fetchMock = vi.fn().mockImplementation(async (_url: string, init?: { body?: string }) => {
      bodies.push(JSON.parse(init?.body ?? "{}") as Record<string, unknown>);
      throw timeoutErr;
    });
    vi.stubGlobal("fetch", fetchMock);

    const gen = new OpenRouterQuizGenerator("test-openrouter-key");
    await expect(
      gen.generateQuiz({
        subjectName: "Mạng máy tính",
        questionCount: 10,
        difficulty: "medium",
        model: "nvidia/nemotron-3-ultra-550b-a55b:free",
        chunks: [
          {
            id: "chunk-1",
            documentId: "doc-1",
            documentName: "ch3.pdf",
            pageNumber: 1,
            elementType: "paragraph",
            content: "TCP cung cấp truyền dữ liệu tin cậy.",
          },
        ],
      }),
    ).rejects.toThrow(/timed out/i);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(bodies[0]).toHaveProperty("reasoning", { effort: "low" });
  });

  it("computes quiz attemptStats accurately across completed and in-progress attempts", () => {
    const stats = computeQuizAttemptStats([
      {
        id: "att-3",
        mode: "IMMEDIATE",
        score: null,
        totalQuestions: 10,
        startedAt: new Date("2026-12-13T10:00:00.000Z"),
        completedAt: null,
      },
      {
        id: "att-2",
        mode: "REVIEW_AFTER_SUBMIT",
        score: 9,
        totalQuestions: 10,
        startedAt: new Date("2026-12-13T09:00:00.000Z"),
        completedAt: new Date("2026-12-13T09:10:00.000Z"),
      },
      {
        id: "att-1",
        mode: "IMMEDIATE",
        score: 7,
        totalQuestions: 10,
        startedAt: new Date("2026-12-13T08:00:00.000Z"),
        completedAt: new Date("2026-12-13T08:08:00.000Z"),
      },
    ]);

    expect(stats.completedCount).toBe(2);
    expect(stats.inProgressAttemptId).toBe("att-3");
    expect(stats.bestScore).toBe(9);
    expect(stats.bestTotalQuestions).toBe(10);
    expect(stats.bestPercent).toBe(90);
    expect(stats.lastAttemptAt?.toISOString()).toBe("2026-12-13T09:10:00.000Z");
  });
});

