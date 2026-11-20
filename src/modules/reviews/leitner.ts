export const LEITNER_INTERVAL_DAYS: Record<number, number> = {
  1: 1,
  2: 3,
  3: 7,
  4: 14,
};

export const MAX_LEITNER_BOX = 4;

export interface LeitnerUpdateResult {
  previousBox: number;
  newBox: number;
  intervalDays: number;
  status: "ACTIVE" | "MASTERED";
  nextReviewAt: Date;
}

/**
 * Compute next Leitner box and review timestamp (UTC) using the 4-box rule:
 * Box 1 -> 1d, Box 2 -> 3d, Box 3 -> 7d, Box 4 -> 14d (MASTERED).
 */
export function computeLeitnerUpdate(
  currentBox: number,
  wasCorrect: boolean,
  now: Date = new Date()
): LeitnerUpdateResult {
  const safeBox = Math.min(Math.max(Math.trunc(currentBox), 1), MAX_LEITNER_BOX);
  const newBox = wasCorrect ? Math.min(safeBox + 1, MAX_LEITNER_BOX) : 1;
  const intervalDays = LEITNER_INTERVAL_DAYS[newBox] ?? 1;
  const nextReviewAt = new Date(now.getTime() + intervalDays * 24 * 60 * 60 * 1000);

  return {
    previousBox: safeBox,
    newBox,
    intervalDays,
    status: newBox >= MAX_LEITNER_BOX ? "MASTERED" : "ACTIVE",
    nextReviewAt,
  };
}

