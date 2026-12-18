import { z } from "zod";

export const dueReviewsQuerySchema = z
  .object({
    subjectId: z.string().uuid().optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
    scope: z.enum(["due", "early"]).default("due"),
  })
  .strict();

export const reviewQuestionParamsSchema = z.object({
  questionId: z.string().uuid(),
});

export const answerReviewSchema = z
  .object({
    selectedIndex: z.number().int().min(0).max(3),
    practiceEarly: z.boolean().optional().default(false),
  })
  .strict();
