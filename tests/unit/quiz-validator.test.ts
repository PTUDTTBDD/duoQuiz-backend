import { describe, expect, it } from "vitest";
import { extractJsonPayload, validateGeneratedQuiz } from "../../src/modules/quizzes/llm/quiz.validator.js";

describe("quiz.validator", () => {
  const allowedChunkIds = new Set(["chunk-1", "chunk-2"]);

  it("extracts JSON from markdown code fences", () => {
    const parsed = extractJsonPayload('```json\n{"questions": []}\n```');
    expect(parsed).toEqual({ questions: [] });
  });

  it("validates a well-formed quiz and drops hallucinated chunk IDs", () => {
    const result = validateGeneratedQuiz({
      expectedCount: 2,
      allowedChunkIds,
      rawPayload: {
        questions: [
          {
            questionText: "Khóa chính là gì?",
            options: ["Định danh duy nhất", "Cho phép NULL", "Trùng lặp được", "Chỉ là số nguyên"],
            correctIndex: 0,
            explanation: "Khóa chính xác định duy nhất mỗi hàng.",
            difficulty: "easy",
            sourceChunkIds: ["chunk-1", "fake-chunk-999", "chunk-1"],
          },
          {
            questionText: "Chỉ mục B-Tree dùng để làm gì?",
            options: ["Tăng tốc truy vấn", "Xóa dữ liệu", "Nén ảnh", "Gửi email"],
            correctIndex: 0,
            explanation: "B-Tree tối ưu tốc độ tìm kiếm theo khóa.",
            difficulty: "medium",
            sourceChunkIds: ["non-existent-chunk"],
          },
        ],
      },
    });

    expect(result.questions).toHaveLength(2);
    expect(result.questions[0].sourceChunkIds).toEqual(["chunk-1"]);
    expect(result.questions[1].sourceChunkIds).toEqual([]);
    expect(result.droppedInvalidSourceRefs).toBe(2);
    expect(result.unverifiedSourceCount).toBe(1);
  });

  it("rejects mismatched question count", () => {
    expect(() =>
      validateGeneratedQuiz({
        expectedCount: 2,
        allowedChunkIds,
        rawPayload: {
          questions: [
            {
              questionText: "Câu hỏi duy nhất?",
              options: ["A", "B", "C", "D"],
              correctIndex: 1,
              explanation: "Giải thích hợp lệ.",
              difficulty: "medium",
              sourceChunkIds: ["chunk-1"],
            },
          ],
        },
      }),
    ).toThrow(/Expected 2 questions/);
  });

  it("rejects duplicate options after whitespace/case normalization", () => {
    expect(() =>
      validateGeneratedQuiz({
        expectedCount: 1,
        allowedChunkIds,
        rawPayload: {
          questions: [
            {
              questionText: "Câu hỏi kiểm tra trùng phương án?",
              options: ["Đáp án  A", "đáp án a", "Đáp án C", "Đáp án D"],
              correctIndex: 0,
              explanation: "Giải thích.",
              difficulty: "hard",
              sourceChunkIds: ["chunk-1"],
            },
          ],
        },
      }),
    ).toThrow(/Duplicate options/);
  });

  it("rejects out-of-range correctIndex", () => {
    expect(() =>
      validateGeneratedQuiz({
        expectedCount: 1,
        allowedChunkIds,
        rawPayload: {
          questions: [
            {
              questionText: "Câu hỏi sai chỉ số?",
              options: ["A", "B", "C", "D"],
              correctIndex: 4,
              explanation: "Giải thích.",
              difficulty: "easy",
              sourceChunkIds: ["chunk-1"],
            },
          ],
        },
      }),
    ).toThrow();
  });
});
