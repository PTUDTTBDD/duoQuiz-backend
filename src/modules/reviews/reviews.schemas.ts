import { z } from "zod";

export const dueReviewsQuerySchema = z
  .object({
    subjectId: z.string().uuid().optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .strict();

export const reviewQuestionParamsSchema = z.object({
  questionId: z.string().uuid(),
});

export const answerReviewSchema = z
  .object({
    selectedIndex: z.number().int().min(0).max(3),
  })
  .strict();
