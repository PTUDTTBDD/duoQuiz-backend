import { describe, expect, it } from "vitest";
import { computeDocumentSetHash, computeQuizCacheKey } from "../../src/modules/quizzes/cache-key.js";

describe("computeQuizCacheKey", () => {
  it("produces identical hash regardless of selected document order", () => {
    const h1 = computeDocumentSetHash(["aaa111", "bbb222"]);
    const h2 = computeDocumentSetHash(["BBB222", "AAA111"]);
    expect(h1).toBe(h2);
  });

  it("produces different cache keys when questionCount changes (F14)", () => {
    const k10 = computeQuizCacheKey({
      documentSha256List: ["docA", "docB"],
      questionCount: 10,
      difficulty: "medium",
      promptVersion: "quiz-v1",
      modelPolicyVersion: "gemini-2.5-flash-lite",
    });

    const k15 = computeQuizCacheKey({
      documentSha256List: ["docB", "docA"],
      questionCount: 15,
      difficulty: "medium",
      promptVersion: "quiz-v1",
      modelPolicyVersion: "gemini-2.5-flash-lite",
    });

    expect(k10.documentSetHash).toBe(k15.documentSetHash);
    expect(k10.cacheKey).not.toBe(k15.cacheKey);
  });
});

