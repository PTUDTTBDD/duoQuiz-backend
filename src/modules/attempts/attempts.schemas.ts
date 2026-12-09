import { z } from "zod";

export const createAttemptSchema = z
  .object({
    mode: z.enum(["IMMEDIATE", "REVIEW_AFTER_SUBMIT"]),
  })
  .strict();

export const attemptIdParamsSchema = z.object({
  attemptId: z.string().uuid(),
});

export const submitAnswerSchema = z
  .object({
    questionId: z.string().uuid(),
    selectedIndex: z.number().int().min(0).max(3),
  })
  .strict();
