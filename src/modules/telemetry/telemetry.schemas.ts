import { z } from "zod";

export const sourceOpenedSchema = z
  .object({
    questionId: z.string().uuid(),
    documentId: z.string().uuid(),
    pageNumber: z.number().int().positive(),
    attemptId: z.string().uuid().optional(),
    reviewEventId: z.string().uuid().optional(),
    hadBbox: z.boolean().default(false),
  })
  .strict();
