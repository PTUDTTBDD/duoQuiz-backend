import { describe, expect, it } from "vitest";
import { computeLeitnerUpdate } from "../../src/modules/reviews/leitner.js";

describe("computeLeitnerUpdate (4-box Leitner)", () => {
  const baseDate = new Date("2026-11-20T12:00:00.000Z");

  it("promotes Box 1 -> Box 2 (+3 days) on correct answer", () => {
    const res = computeLeitnerUpdate(1, true, baseDate);
    expect(res.previousBox).toBe(1);
    expect(res.newBox).toBe(2);
    expect(res.intervalDays).toBe(3);
    expect(res.status).toBe("ACTIVE");
    expect(res.nextReviewAt.toISOString()).toBe("2026-11-23T12:00:00.000Z");
  });

  it("promotes Box 3 -> Box 4 (+14 days, MASTERED) on correct answer", () => {
    const res = computeLeitnerUpdate(3, true, baseDate);
    expect(res.newBox).toBe(4);
    expect(res.intervalDays).toBe(14);
    expect(res.status).toBe("MASTERED");
    expect(res.nextReviewAt.toISOString()).toBe("2026-12-04T12:00:00.000Z");
  });

  it("caps at Box 4 on consecutive correct answers", () => {
    const res = computeLeitnerUpdate(4, true, baseDate);
    expect(res.newBox).toBe(4);
    expect(res.intervalDays).toBe(14);
    expect(res.status).toBe("MASTERED");
  });

  it("resets any box back to Box 1 (+1 day, ACTIVE) on wrong answer", () => {
    const res = computeLeitnerUpdate(4, false, baseDate);
    expect(res.previousBox).toBe(4);
    expect(res.newBox).toBe(1);
    expect(res.intervalDays).toBe(1);
    expect(res.status).toBe("ACTIVE");
    expect(res.nextReviewAt.toISOString()).toBe("2026-11-21T12:00:00.000Z");
  });
});

