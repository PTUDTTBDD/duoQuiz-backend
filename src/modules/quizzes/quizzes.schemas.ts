import { z } from "zod";

export const generateQuizSchema = z
  .object({
    subjectId: z.string().uuid(),
    documentIds: z.array(z.string().uuid()).min(1).max(20),
    questionCount: z.number().int().min(1).max(25).default(10),
    difficulty: z.enum(["easy", "medium", "hard", "mixed"]).default("mixed"),
    title: z.string().trim().min(1).max(160).optional(),
    customPrompt: z.string().trim().max(500).optional(),
  })
  .strict();

export const quizIdParamsSchema = z.object({
  quizId: z.string().uuid(),
});

export const listQuizzesQuerySchema = z
  .object({
    subjectId: z.string().uuid().optional(),
  })
  .strict();
