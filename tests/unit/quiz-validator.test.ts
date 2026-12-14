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
    expect(result.questions[0].options[result.questions[0].correctIndex]).toBe("Định danh duy nhất");
    expect(result.questions[1].options[result.questions[1].correctIndex]).toBe("Tăng tốc truy vấn");
  });

  it("supports compact JSON keys (q/o/a/e/d/s), resolves C1 aliases, trims 1-2 extra questions and tracks lengthBiasCount", () => {
    const aliasToChunkId = new Map([
      ["C1", "chunk-1"],
      ["C2", "chunk-2"],
    ]);

    const result = validateGeneratedQuiz({
      expectedCount: 2,
      allowedChunkIds,
      aliasToChunkId,
      rawPayload: {
        questions: [
          {
            q: "TCP fast retransmit được kích hoạt khi nào?",
            o: [
              "Gửi lại đoạn mất ngay khi nhận 3 ACK trùng lặp",
              "Gửi lại toàn bộ cửa sổ khi nhận 3 ACK trùng lặp",
              "Gửi lại đoạn mất ngay khi nhận 2 ACK trùng lặp",
              "Giảm cửa sổ tắc nghẽn khi nhận 1 ACK trùng lặp",
            ],
            a: 0,
            e: "Nhận 3 duplicate ACK kích hoạt gửi lại nhanh.",
            d: "hard",
            s: ["C1", "[c2]", "C99"],
          },
          {
            q: "UDP cung cấp dịch vụ gì?",
            o: [
              "Truyền gói tin không kết nối, không đảm bảo thứ tự và không có kiểm soát tắc nghẽn phức tạp như TCP",
              "Có kết nối",
              "Đảm bảo thứ tự",
              "Chống tắc nghẽn",
            ],
            a: 0,
            e: "UDP là giao thức không kết nối.",
            d: "easy",
            s: ["C2"],
          },
          {
            q: "Câu hỏi dư thứ 3 sẽ được cắt gọn?",
            o: ["Phương án 1", "Phương án 2", "Phương án 3", "Phương án 4"],
            a: 2,
            e: "Giải thích câu 3.",
            d: "medium",
            s: ["C1"],
          },
        ],
      },
    });

    expect(result.questions).toHaveLength(2);
    expect(result.questions[0].sourceChunkIds).toEqual(["chunk-1", "chunk-2"]);
    expect(result.questions[0].options[result.questions[0].correctIndex]).toBe(
      "Gửi lại đoạn mất ngay khi nhận 3 ACK trùng lặp",
    );
    expect(result.questions[1].options[result.questions[1].correctIndex]).toContain(
      "Truyền gói tin không kết nối",
    );
    expect(result.droppedInvalidSourceRefs).toBe(1);
    expect(result.lengthBiasCount).toBe(1);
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

  it("enforces expectedLanguage='en' by rejecting Vietnamese output and accepting English output", () => {
    expect(() =>
      validateGeneratedQuiz({
        expectedCount: 1,
        allowedChunkIds,
        expectedLanguage: "en",
        rawPayload: {
          questions: [
            {
              q: "Khóa chính trong mô hình quan hệ có tính chất nào?",
              o: ["Duy nhất và không NULL", "Có thể trùng lặp", "Luôn là kiểu chuỗi", "Chỉ có một thuộc tính"],
              a: 0,
              e: "Khóa chính định danh duy nhất mỗi bộ trong quan hệ.",
              d: "medium",
              s: ["chunk-1"],
            },
          ],
        },
      }),
    ).toThrow(/Language mismatch/);

    const okEn = validateGeneratedQuiz({
      expectedCount: 1,
      allowedChunkIds,
      expectedLanguage: "en",
      rawPayload: {
        questions: [
          {
            q: "Which property must a primary key satisfy in the relational model?",
            o: [
              "Uniquely identifies each tuple and disallows NULL values",
              "Allows duplicate values across distinct relation tuples",
              "Must always consist of a single integer attribute",
              "Can contain NULL values in referencing foreign keys",
            ],
            a: 0,
            e: "Entity integrity requires primary key values to be unique and non-null.",
            d: "medium",
            s: ["chunk-1"],
          },
        ],
      },
    });
    expect(okEn.questions).toHaveLength(1);

    const okMixed = validateGeneratedQuiz({
      expectedCount: 1,
      allowedChunkIds,
      expectedLanguage: "en_q_vi_e",
      rawPayload: {
        questions: [
          {
            q: "Which operator selects rows satisfying a predicate in relational algebra?",
            o: ["SELECT ($\\sigma$)", "PROJECT ($\\pi$)", "RENAME ($\\rho$)", "UNION ($\\cup$)"],
            a: 0,
            e: "Phép chọn SELECT lọc các bộ thỏa mãn điều kiện logic.",
            d: "easy",
            s: ["chunk-1"],
          },
        ],
      },
    });
    expect(okMixed.questions).toHaveLength(1);
  });
});
