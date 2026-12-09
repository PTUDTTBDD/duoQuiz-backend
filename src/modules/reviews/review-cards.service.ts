import type { Prisma } from "@prisma/client";
import { LEITNER_INTERVAL_DAYS } from "./leitner.js";

/**
 * Shared helper for M3 & M4: creates or resets a user's Leitner review card
 * to Box 1 (nextReviewAt = now + 1 day) whenever a question is answered wrong.
 * Must be called inside a transaction guarded against duplicate completion.
 */
export async function recordWrongAnswerToLeitner(
  tx: Prisma.TransactionClient,
  userId: string,
  questionId: string,
  now: Date = new Date(),
) {
  const intervalDays = LEITNER_INTERVAL_DAYS[1] ?? 1;
  const nextReviewAt = new Date(now.getTime() + intervalDays * 24 * 60 * 60 * 1000);

  return tx.reviewCard.upsert({
    where: { userId_questionId: { userId, questionId } },
    create: {
      userId,
      questionId,
      box: 1,
      intervalDays,
      wrongCount: 1,
      correctStreak: 0,
      status: "ACTIVE",
      nextReviewAt,
    },
    update: {
      box: 1,
      intervalDays,
      wrongCount: { increment: 1 },
      correctStreak: 0,
      status: "ACTIVE",
      nextReviewAt,
    },
  });
}
