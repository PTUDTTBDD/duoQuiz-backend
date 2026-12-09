import { z } from "zod";

const rawQuestionSchema = z.object({
  questionText: z.string().trim().min(5).max(1000),
  options: z.array(z.string().trim().min(1).max(400)).length(4),
  correctIndex: z.number().int().min(0).max(3),
  explanation: z.string().trim().min(3).max(1500),
  difficulty: z.enum(["easy", "medium", "hard"]).default("medium"),
  sourceChunkIds: z.array(z.string().trim().min(1)).default([]),
});

const rawQuizOutputSchema = z.object({
  questions: z.array(rawQuestionSchema).min(1).max(25),
});

export interface ValidatedQuizQuestion {
  questionText: string;
  options: [string, string, string, string];
  correctIndex: number;
  explanation: string;
  difficulty: "easy" | "medium" | "hard";
  sourceChunkIds: string[];
}

export interface QuizValidationResult {
  questions: ValidatedQuizQuestion[];
  droppedInvalidSourceRefs: number;
  unverifiedSourceCount: number;
}

function normalizeOption(option: string): string {
  return option.trim().toLowerCase().replace(/\s+/g, " ");
}

export function extractJsonPayload(rawText: string): unknown {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const candidate = fenced ? fenced[1] : trimmed;
  return JSON.parse(candidate);
}

export function validateGeneratedQuiz(params: {
  rawPayload: unknown;
  expectedCount: number;
  allowedChunkIds: Set<string>;
}): QuizValidationResult {
  const parsed = rawQuizOutputSchema.parse(params.rawPayload);

  if (parsed.questions.length !== params.expectedCount) {
    throw new Error(
      `Expected ${params.expectedCount} questions, received ${parsed.questions.length}`,
    );
  }

  let droppedInvalidSourceRefs = 0;
  let unverifiedSourceCount = 0;
  const seenQuestions = new Set<string>();

  const questions: ValidatedQuizQuestion[] = parsed.questions.map((q, index) => {
    const normalizedQuestion = normalizeOption(q.questionText);
    if (seenQuestions.has(normalizedQuestion)) {
      throw new Error(`Duplicate question text at index ${index}`);
    }
    seenQuestions.add(normalizedQuestion);

    const normalizedOptions = q.options.map(normalizeOption);
    if (new Set(normalizedOptions).size !== 4) {
      throw new Error(`Duplicate options in question at index ${index}`);
    }

    const validChunkIds: string[] = [];
    const seenChunkIds = new Set<string>();
    for (const chunkId of q.sourceChunkIds) {
      if (params.allowedChunkIds.has(chunkId)) {
        if (!seenChunkIds.has(chunkId)) {
          seenChunkIds.add(chunkId);
          validChunkIds.push(chunkId);
        }
      } else {
        droppedInvalidSourceRefs += 1;
      }
    }

    if (validChunkIds.length === 0) {
      unverifiedSourceCount += 1;
    }

    return {
      questionText: q.questionText,
      options: q.options as [string, string, string, string],
      correctIndex: q.correctIndex,
      explanation: q.explanation,
      difficulty: q.difficulty,
      sourceChunkIds: validChunkIds,
    };
  });

  return {
    questions,
    droppedInvalidSourceRefs,
    unverifiedSourceCount,
  };
}
