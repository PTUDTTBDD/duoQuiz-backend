import { describe, expect, it, vi, beforeEach } from "vitest";
import {
  answerReviewSchema,
  dueReviewsQuerySchema,
} from "../../src/modules/reviews/reviews.schemas.js";

const mockFindUnique = vi.fn();
const mockTransaction = vi.fn();

vi.mock("../../src/config/prisma.js", () => ({
  prisma: {
    reviewCard: {
      findUnique: (...args: unknown[]) => mockFindUnique(...args),
    },
    $transaction: (...args: unknown[]) => mockTransaction(...args),
  },
}));

import { answerReview } from "../../src/modules/reviews/reviews.service.js";

describe("reviews M4 schemas & early practice grading", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("validates dueReviewsQuerySchema scope defaults to due and supports early", () => {
    expect(dueReviewsQuerySchema.parse({})).toEqual({ limit: 20, scope: "due" });
    expect(dueReviewsQuerySchema.parse({ scope: "early", limit: "15" })).toEqual({
      limit: 15,
      scope: "early",
    });
    expect(answerReviewSchema.parse({ selectedIndex: 2 })).toEqual({
      selectedIndex: 2,
      practiceEarly: false,
    });
    expect(answerReviewSchema.parse({ selectedIndex: 1, practiceEarly: true })).toEqual({
      selectedIndex: 1,
      practiceEarly: true,
    });
  });

  it("grades early practice answers accurately without mutating Leitner box or nextReviewAt", async () => {
    const now = new Date("2026-12-17T10:00:00.000Z");
    const tomorrow = new Date("2026-12-18T10:00:00.000Z");

    mockFindUnique.mockResolvedValue({
      id: "card-1",
      userId: "user-1",
      questionId: "q-1",
      box: 1,
      intervalDays: 1,
      status: "ACTIVE",
      correctStreak: 0,
      wrongCount: 2,
      nextReviewAt: tomorrow,
      events: [],
      question: {
        id: "q-1",
        correctIndex: 2,
        explanation: "Vì định nghĩa trong slide trang 4.",
        sources: [
          {
            documentId: "doc-1",
            pageNumber: 4,
            bbox: { x: 0.1, y: 0.2, width: 0.5, height: 0.1 },
            document: { originalFilename: "Chuong1.pdf" },
          },
        ],
      },
    });

    const result = await answerReview(
      "user-1",
      "q-1",
      { selectedIndex: 2, practiceEarly: true },
      now,
    );

    expect(mockTransaction).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      reviewEventId: null,
      alreadyReviewed: false,
      isEarlyPractice: true,
      isCorrect: true,
      correctIndex: 2,
      previousBox: 1,
      newBox: 1,
      intervalDays: 1,
      nextReviewAt: tomorrow,
      sources: [
        {
          documentId: "doc-1",
          documentName: "Chuong1.pdf",
          pageNumber: 4,
        },
      ],
    });
  });
});

