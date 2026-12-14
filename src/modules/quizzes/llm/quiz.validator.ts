import { z } from "zod";
import { hasVietnameseDiacritics } from "../prompt-analyzer.js";
import type { ResolvedOutputLanguage } from "./prompt.js";

const rawQuestionSchema = z.object({
  questionText: z.string().trim().min(5).max(1000),
  options: z.array(z.string().trim().min(1).max(400)).length(4),
  correctIndex: z.number().int().min(0).max(3),
  explanation: z.string().trim().min(3).max(1500),
  difficulty: z.enum(["easy", "medium", "hard"]).default("medium"),
  sourceChunkIds: z.array(z.string().trim().min(1)).default([]),
});

const rawQuizOutputSchema = z.object({
  questions: z.array(rawQuestionSchema).min(1).max(30),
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
  lengthBiasCount: number;
  mathRigorIssueCount: number;
}

function normalizeOption(option: string): string {
  return option.trim().toLowerCase().replace(/\s+/g, " ");
}

function normalizeRawQuizPayload(rawPayload: unknown): unknown {
  if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) {
    return rawPayload;
  }
  const obj = rawPayload as Record<string, unknown>;
  const rawQuestions = Array.isArray(obj.questions)
    ? obj.questions
    : Array.isArray(obj.q)
      ? obj.q
      : obj.questions;

  if (!Array.isArray(rawQuestions)) {
    return rawPayload;
  }

  return {
    questions: rawQuestions.map((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return item;
      const r = item as Record<string, unknown>;
      return {
        questionText: r.questionText ?? r.q,
        options: r.options ?? r.o,
        correctIndex: r.correctIndex ?? r.a,
        explanation: r.explanation ?? r.e,
        difficulty: r.difficulty ?? r.d ?? "medium",
        sourceChunkIds: r.sourceChunkIds ?? r.s ?? [],
      };
    }),
  };
}

function resolveChunkReference(rawRef: string, aliasToChunkId?: Map<string, string>): string {
  if (!aliasToChunkId) return rawRef;
  const stripped = rawRef.replace(/^\[|\]$/g, "").trim();
  const direct = aliasToChunkId.get(stripped);
  if (direct) return direct;
  const upper = aliasToChunkId.get(stripped.toUpperCase());
  if (upper) return upper;
  return stripped;
}

function shuffleQuestionOptions(
  options: [string, string, string, string],
  correctIndex: number,
): { options: [string, string, string, string]; correctIndex: number } {
  const indexed = options.map((text, idx) => ({ text, isCorrect: idx === correctIndex }));
  for (let i = indexed.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [indexed[i], indexed[j]] = [indexed[j], indexed[i]];
  }
  const newCorrectIndex = indexed.findIndex((item) => item.isCorrect);
  return {
    options: [indexed[0].text, indexed[1].text, indexed[2].text, indexed[3].text],
    correctIndex: newCorrectIndex >= 0 ? newCorrectIndex : 0,
  };
}

function hasVerticalAsymptoteDiscontinuityFallacy(explanation: string): boolean {
  const lower = explanation.toLowerCase();
  const mentionsVerticalAsymptote = /tiệm\s*cận\s*đứng|vertical\s+asymptote/.test(lower);
  const blamesDiscontinuity =
    /(?:do|vì|bởi)\s+(?:hàm\s*số\s*)?(?:gián\s*đoạn|không\s*xác\s*định)|because\s+it\s+is\s+(?:discontinuous|undefined)/.test(
      lower,
    );
  const mentionsInfinityLimit = /\\infty|∞|vô\s*cực|vô\s*cùng|infinity/.test(lower);
  return mentionsVerticalAsymptote && blamesDiscontinuity && !mentionsInfinityLimit;
}

function isLengthBiasedQuestion(options: [string, string, string, string], correctIndex: number): boolean {
  const correctLen = options[correctIndex].length;
  let distractorSum = 0;
  for (let i = 0; i < options.length; i += 1) {
    if (i !== correctIndex) distractorSum += options[i].length;
  }
  const avgDistractorLen = distractorSum / 3;
  return correctLen > avgDistractorLen * 1.6 && correctLen - avgDistractorLen >= 25;
}

function sanitizeUnescapedBackslashesInJson(raw: string): string {
  // Repair invalid JSON backslash escapes commonly emitted in LaTeX commands (e.g. \frac, \infty, \sqrt, \mathbb)
  return raw.replace(/\\([^"\\/bfnrtu])/g, "\\\\$1");
}

export function extractJsonPayload(rawText: string): unknown {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;

  try {
    return JSON.parse(candidate);
  } catch {
    // Try extracting outermost JSON object if LLM added brief leading/trailing prose
    const firstBrace = candidate.indexOf("{");
    const lastBrace = candidate.lastIndexOf("}");
    const sliced =
      firstBrace >= 0 && lastBrace > firstBrace
        ? candidate.slice(firstBrace, lastBrace + 1)
        : candidate;

    try {
      return JSON.parse(sliced);
    } catch {
      return JSON.parse(sanitizeUnescapedBackslashesInJson(sliced));
    }
  }
}

export function validateGeneratedQuiz(params: {
  rawPayload: unknown;
  expectedCount: number;
  allowedChunkIds: Set<string>;
  aliasToChunkId?: Map<string, string>;
  shuffleOptions?: boolean;
  expectedLanguage?: ResolvedOutputLanguage;
}): QuizValidationResult {
  const parsed = rawQuizOutputSchema.parse(normalizeRawQuizPayload(params.rawPayload));

  if (
    parsed.questions.length < params.expectedCount ||
    parsed.questions.length > params.expectedCount + 3
  ) {
    throw new Error(
      `Expected ${params.expectedCount} questions, received ${parsed.questions.length}`,
    );
  }

  const trimmedQuestions = parsed.questions.slice(0, params.expectedCount);
  const shouldShuffle = params.shuffleOptions ?? true;

  let droppedInvalidSourceRefs = 0;
  let unverifiedSourceCount = 0;
  let lengthBiasCount = 0;
  let mathRigorIssueCount = 0;
  const seenQuestions = new Set<string>();

  const questions: ValidatedQuizQuestion[] = trimmedQuestions.map((q, index) => {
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
    for (const rawChunkRef of q.sourceChunkIds) {
      const chunkId = resolveChunkReference(rawChunkRef, params.aliasToChunkId);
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

    const rawTuple = q.options as [string, string, string, string];
    const arranged = shouldShuffle
      ? shuffleQuestionOptions(rawTuple, q.correctIndex)
      : { options: rawTuple, correctIndex: q.correctIndex };

    if (isLengthBiasedQuestion(arranged.options, arranged.correctIndex)) {
      lengthBiasCount += 1;
    }

    if (hasVerticalAsymptoteDiscontinuityFallacy(q.explanation)) {
      mathRigorIssueCount += 1;
    }

    return {
      questionText: q.questionText,
      options: arranged.options,
      correctIndex: arranged.correctIndex,
      explanation: q.explanation,
      difficulty: q.difficulty,
      sourceChunkIds: validChunkIds,
    };
  });

  if (params.expectedLanguage === "en") {
    const viCount = questions.filter((q) => {
      const viOptionCount = q.options.filter((opt) => hasVietnameseDiacritics(opt)).length;
      return (
        hasVietnameseDiacritics(q.questionText) ||
        viOptionCount >= 2 ||
        hasVietnameseDiacritics(q.explanation)
      );
    }).length;
    if (viCount >= Math.ceil(questions.length * 0.5)) {
      throw new Error(
        `Language mismatch: expected English output, received ${viCount}/${questions.length} Vietnamese questions`,
      );
    }
  } else if (params.expectedLanguage === "en_q_vi_e") {
    const viQuestionCount = questions.filter(
      (q) =>
        hasVietnameseDiacritics(q.questionText) ||
        q.options.filter((opt) => hasVietnameseDiacritics(opt)).length >= 2,
    ).length;
    if (viQuestionCount >= Math.ceil(questions.length * 0.5)) {
      throw new Error(
        `Language mismatch: expected English questions, received ${viQuestionCount}/${questions.length} Vietnamese questions`,
      );
    }
  }

  return {
    questions,
    droppedInvalidSourceRefs,
    unverifiedSourceCount,
    lengthBiasCount,
    mathRigorIssueCount,
  };
}
