import { z } from "zod";

export const questionIdParamsSchema = z.object({
  questionId: z.string().uuid(),
});

export const createFlagSchema = z
  .object({
    reasonCode: z.enum(["WRONG_ANSWER", "WRONG_SOURCE", "UNCLEAR", "OFF_TOPIC", "OTHER"]),
    note: z.string().trim().min(1).max(500).optional(),
  })
  .strict();
