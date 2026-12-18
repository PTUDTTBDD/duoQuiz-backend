import { Prisma } from "@prisma/client";
import type { z } from "zod";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../utils/errors.js";
import {
  formatQuestionVerificationDetail,
  verifyPendingFlagsForQuiz,
} from "../flags/flag-verification.service.js";
import { recordWrongAnswerToLeitner } from "../reviews/review-cards.service.js";
import { resolveQuestionMediaAssetsMap } from "../quizzes/question-media.js";
import type { createAttemptSchema, submitAnswerSchema } from "./attempts.schemas.js";

export interface FormattedSource {
  documentId: string;
  documentName: string;
  pageNumber: number;
  bbox: { x: number; y: number; width: number; height: number } | null;
}

function formatSources(
  sources: {
    documentId: string;
    pageNumber: number;
    bbox: Prisma.JsonValue;
    document: { originalFilename: string };
  }[],
): FormattedSource[] {
  return sources.map((s) => ({
    documentId: s.documentId,
    documentName: s.document.originalFilename,
    pageNumber: s.pageNumber,
    bbox: (s.bbox as FormattedSource["bbox"]) ?? null,
  }));
}

function shuffleIds(ids: string[]): string[] {
  const copy = [...ids];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function calcPercent(score: number, totalQuestions: number): number {
  if (totalQuestions <= 0) return 0;
  return Math.round((score / totalQuestions) * 100);
}

async function computeAttemptResultStats(
  userId: string,
  quizSetId: string,
  currentAttemptId: string,
  currentScore: number,
  currentTotalQuestions: number,
) {
  const completedAttempts = await prisma.quizAttempt.findMany({
    where: { userId, quizSetId, completedAt: { not: null } },
    select: { id: true, score: true, totalQuestions: true, completedAt: true },
    orderBy: { completedAt: "asc" },
  });

  let bestScore = currentScore;
  let bestTotalQuestions = currentTotalQuestions;
  let bestPercent = calcPercent(currentScore, currentTotalQuestions);
  let previousBestScore: number | null = null;
  let previousBestPercent: number | null = null;

  const currentAttempt = completedAttempts.find((a) => a.id === currentAttemptId);
  const currentCompletedAt = currentAttempt?.completedAt ?? null;

  for (const a of completedAttempts) {
    const score = a.score ?? 0;
    const pct = calcPercent(score, a.totalQuestions);
    if (pct > bestPercent || (pct === bestPercent && score > bestScore)) {
      bestScore = score;
      bestTotalQuestions = a.totalQuestions;
      bestPercent = pct;
    }

    const isPrior =
      a.id !== currentAttemptId &&
      (currentCompletedAt === null ||
        (a.completedAt !== null && a.completedAt <= currentCompletedAt));
    if (isPrior) {
      if (
        previousBestPercent === null ||
        pct > previousBestPercent ||
        (pct === previousBestPercent && (previousBestScore === null || score > previousBestScore))
      ) {
        previousBestScore = score;
        previousBestPercent = pct;
      }
    }
  }

  const currentPercent = calcPercent(currentScore, currentTotalQuestions);
  const isNewBestScore =
    previousBestPercent === null
      ? currentScore > 0
      : currentPercent === bestPercent &&
        currentScore === bestScore &&
        (currentPercent > previousBestPercent ||
          (currentPercent === previousBestPercent && currentScore > (previousBestScore ?? -1)));

  return {
    bestScore,
    bestTotalQuestions,
    bestPercent,
    previousBestScore,
    completedAttemptCount: completedAttempts.length,
    isNewBestScore,
  };
}

export async function createAttempt(
  userId: string,
  quizId: string,
  input: z.infer<typeof createAttemptSchema>,
) {
  const existingQuiz = await prisma.quizSet.findFirst({
    where: { id: quizId, userId },
    select: { id: true, status: true },
  });
  if (!existingQuiz) {
    throw new AppError(404, "QUIZ_NOT_FOUND", "Không tìm thấy bộ câu hỏi.");
  }
  if (existingQuiz.status !== "READY") {
    throw new AppError(400, "QUIZ_NOT_READY", "Bộ câu hỏi chưa sẵn sàng để làm bài.");
  }

  // Lazy on Retake: only verify pending flagged questions when the user actually starts a retake
  const verificationSummary = await verifyPendingFlagsForQuiz(userId, quizId);

  const quiz = await prisma.quizSet.findFirst({
    where: { id: quizId, userId },
    include: {
      questions: {
        where: { status: "ACTIVE" },
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          questionText: true,
          options: true,
          difficulty: true,
          verificationStatus: true,
          verifiedAt: true,
          sources: {
            select: {
              documentId: true,
              pageNumber: true,
              chunk: {
                select: {
                  chunkIndex: true,
                  imageStorageKey: true,
                  elementType: true,
                  metadata: true,
                },
              },
            },
          },
        },
      },
    },
  });

  if (!quiz) {
    throw new AppError(404, "QUIZ_NOT_FOUND", "Không tìm thấy bộ câu hỏi.");
  }
  if (quiz.questions.length === 0) {
    throw new AppError(400, "QUIZ_HAS_NO_ACTIVE_QUESTIONS", "Bộ câu hỏi không còn câu hỏi hợp lệ.");
  }

  const questionOrder = shuffleIds(quiz.questions.map((q) => q.id));
  const questionById = new Map(quiz.questions.map((q) => [q.id, q]));

  const attempt = await prisma.quizAttempt.create({
    data: {
      userId,
      quizSetId: quiz.id,
      mode: input.mode,
      questionOrder,
      totalQuestions: questionOrder.length,
    },
  });

  const mediaMap = await resolveQuestionMediaAssetsMap(
    quiz.questions.map((q) => ({
      id: q.id,
      questionText: q.questionText,
      sources: q.sources,
    })),
  );

  return {
    attempt: {
      id: attempt.id,
      quizSetId: attempt.quizSetId,
      mode: attempt.mode,
      totalQuestions: attempt.totalQuestions,
      score: attempt.score,
      startedAt: attempt.startedAt,
      completedAt: attempt.completedAt,
    },
    verificationSummary,
    questions: questionOrder.map((id) => {
      const q = questionById.get(id)!;
      return {
        id: q.id,
        questionText: q.questionText,
        options: q.options as string[],
        difficulty: q.difficulty,
        verificationStatus: q.verificationStatus,
        verifiedAt: q.verifiedAt ? q.verifiedAt.toISOString() : null,
        mediaAssets: mediaMap.get(q.id) ?? [],
      };
    }),
  };
}

export async function submitAnswer(
  userId: string,
  attemptId: string,
  input: z.infer<typeof submitAnswerSchema>,
) {
  // H2: Serialize answer writes and completion on the same attempt row via FOR UPDATE lock
  const result = await prisma.$transaction(async (tx) => {
    if (typeof tx.$queryRaw === "function") {
      await tx.$queryRaw`SELECT id FROM quiz_attempts WHERE id = ${attemptId}::uuid AND user_id = ${userId}::uuid FOR UPDATE`;
    }

    const attempt = await tx.quizAttempt.findFirst({
      where: { id: attemptId, userId },
    });
    if (!attempt) {
      throw new AppError(404, "ATTEMPT_NOT_FOUND", "Không tìm thấy lượt làm bài.");
    }
    if (attempt.completedAt) {
      throw new AppError(409, "ATTEMPT_ALREADY_COMPLETED", "Lượt làm bài đã hoàn thành.");
    }

    const order = attempt.questionOrder as string[];
    if (!order.includes(input.questionId)) {
      throw new AppError(400, "QUESTION_NOT_IN_ATTEMPT", "Câu hỏi không thuộc lượt làm bài này.");
    }

    const question = await tx.quizQuestion.findFirst({
      where: { id: input.questionId, quizSetId: attempt.quizSetId },
      include: {
        sources: {
          include: { document: { select: { originalFilename: true } } },
          orderBy: { pageNumber: "asc" },
        },
      },
    });
    if (!question) {
      throw new AppError(404, "QUESTION_NOT_FOUND", "Không tìm thấy câu hỏi.");
    }

    let existing = await tx.attemptAnswer.findUnique({
      where: { attemptId_questionId: { attemptId, questionId: input.questionId } },
    });

    const isCorrect = input.selectedIndex === question.correctIndex;
    let alreadyAnswered = Boolean(existing);
    if (!existing) {
      try {
        existing = await tx.attemptAnswer.create({
          data: {
            attemptId,
            questionId: input.questionId,
            selectedIndex: input.selectedIndex,
            isCorrect,
          },
        });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
          existing = await tx.attemptAnswer.findUniqueOrThrow({
            where: { attemptId_questionId: { attemptId, questionId: input.questionId } },
          });
          alreadyAnswered = true;
        } else {
          throw error;
        }
      }
    }

    // In REVIEW_AFTER_SUBMIT (exam) mode, users haven't seen the answer yet so they may change their selection before completing
    if (
      existing &&
      alreadyAnswered &&
      attempt.mode === "REVIEW_AFTER_SUBMIT" &&
      existing.selectedIndex !== input.selectedIndex
    ) {
      existing = await tx.attemptAnswer.update({
        where: { id: existing.id },
        data: {
          selectedIndex: input.selectedIndex,
          isCorrect,
        },
      });
    }

    return { attempt, question, existing, alreadyAnswered };
  });

  // Strictly prevent leaking correct answers in REVIEW_AFTER_SUBMIT mode
  if (result.attempt.mode === "REVIEW_AFTER_SUBMIT") {
    return {
      attemptId,
      questionId: input.questionId,
      selectedIndex: result.existing.selectedIndex,
      alreadyAnswered: result.alreadyAnswered,
      recorded: true,
    };
  }

  const sources = formatSources(result.question.sources);
  return {
    attemptId,
    questionId: input.questionId,
    selectedIndex: result.existing.selectedIndex,
    alreadyAnswered: result.alreadyAnswered,
    recorded: true,
    isCorrect: result.existing.isCorrect,
    correctIndex: result.question.correctIndex,
    explanation: result.question.explanation,
    sources,
    sourceUnavailableReason: sources.length === 0 ? "NO_GROUNDED_SOURCE" : null,
    verification: formatQuestionVerificationDetail(result.question),
  };
}

export async function completeAttempt(userId: string, attemptId: string) {
  const now = new Date();

  // H2: Lock attempt row FOR UPDATE and read answers + score + update Leitner atomically inside transaction
  const finalized = await prisma.$transaction(async (tx) => {
    if (typeof tx.$queryRaw === "function") {
      await tx.$queryRaw`SELECT id FROM quiz_attempts WHERE id = ${attemptId}::uuid AND user_id = ${userId}::uuid FOR UPDATE`;
    }

    const attempt = await tx.quizAttempt.findFirst({
      where: { id: attemptId, userId },
      include: { answers: true },
    });
    if (!attempt) {
      throw new AppError(404, "ATTEMPT_NOT_FOUND", "Không tìm thấy lượt làm bài.");
    }

    if (!attempt.completedAt) {
      const score = attempt.answers.filter((a) => a.isCorrect).length;
      const updated = await tx.quizAttempt.updateMany({
        where: { id: attemptId, userId, completedAt: null },
        data: { completedAt: now, score },
      });
      if (updated.count === 1) {
        const wrongAnswers = attempt.answers.filter((a) => !a.isCorrect);
        for (const wrong of wrongAnswers) {
          await recordWrongAnswerToLeitner(tx, userId, wrong.questionId, now);
        }
      }
    }

    return tx.quizAttempt.findFirstOrThrow({
      where: { id: attemptId, userId },
      include: { answers: true },
    });
  });

  const order = finalized.questionOrder as string[];
  const questions = await prisma.quizQuestion.findMany({
    where: { id: { in: order } },
    include: {
      sources: {
        include: {
          document: { select: { originalFilename: true } },
          chunk: { select: { chunkIndex: true, imageStorageKey: true, elementType: true, metadata: true } },
        },
        orderBy: { pageNumber: "asc" },
      },
    },
  });

  const mediaMap = await resolveQuestionMediaAssetsMap(
    questions.map((q) => ({
      id: q.id,
      questionText: q.questionText,
      sources: q.sources,
    })),
  );

  const questionMap = new Map(questions.map((q) => [q.id, q]));
  const answerMap = new Map(finalized.answers.map((a) => [a.questionId, a]));

  const review = order
    .map((qId) => {
      const q = questionMap.get(qId);
      if (!q) return null;
      const ans = answerMap.get(qId);
      const sources = formatSources(q.sources);
      return {
        questionId: q.id,
        questionText: q.questionText,
        options: q.options as string[],
        difficulty: q.difficulty,
        selectedIndex: ans ? ans.selectedIndex : null,
        correctIndex: q.correctIndex,
        isCorrect: ans ? ans.isCorrect : false,
        explanation: q.explanation,
        sources,
        sourceUnavailableReason: sources.length === 0 ? "NO_GROUNDED_SOURCE" : null,
        verification: formatQuestionVerificationDetail(q),
        mediaAssets: mediaMap.get(q.id) ?? [],
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);

  const attemptStats = await computeAttemptResultStats(
    userId,
    finalized.quizSetId,
    finalized.id,
    finalized.score ?? 0,
    finalized.totalQuestions,
  );

  return {
    attempt: {
      id: finalized.id,
      quizSetId: finalized.quizSetId,
      mode: finalized.mode,
      score: finalized.score ?? 0,
      totalQuestions: finalized.totalQuestions,
      startedAt: finalized.startedAt,
      completedAt: finalized.completedAt,
    },
    attemptStats,
    review,
  };
}

export async function getAttempt(userId: string, attemptId: string) {
  const attempt = await prisma.quizAttempt.findFirst({
    where: { id: attemptId, userId },
    include: { answers: true },
  });
  if (!attempt) {
    throw new AppError(404, "ATTEMPT_NOT_FOUND", "Không tìm thấy lượt làm bài.");
  }

  const order = attempt.questionOrder as string[];
  const questions = await prisma.quizQuestion.findMany({
    where: { id: { in: order } },
    include: {
      sources: {
        include: {
          document: { select: { originalFilename: true } },
          chunk: { select: { chunkIndex: true, imageStorageKey: true, elementType: true, metadata: true } },
        },
        orderBy: { pageNumber: "asc" },
      },
    },
  });

  const mediaMap = await resolveQuestionMediaAssetsMap(
    questions.map((q) => ({
      id: q.id,
      questionText: q.questionText,
      sources: q.sources,
    })),
  );

  const questionMap = new Map(questions.map((q) => [q.id, q]));
  const answerMap = new Map(attempt.answers.map((a) => [a.questionId, a]));

  const summary = {
    id: attempt.id,
    quizSetId: attempt.quizSetId,
    mode: attempt.mode,
    score: attempt.score,
    totalQuestions: attempt.totalQuestions,
    startedAt: attempt.startedAt,
    completedAt: attempt.completedAt,
  };

  if (attempt.completedAt) {
    const review = order
      .map((qId) => {
        const q = questionMap.get(qId);
        if (!q) return null;
        const ans = answerMap.get(qId);
        const sources = formatSources(q.sources);
        return {
          questionId: q.id,
          questionText: q.questionText,
          options: q.options as string[],
          difficulty: q.difficulty,
          selectedIndex: ans ? ans.selectedIndex : null,
          correctIndex: q.correctIndex,
          isCorrect: ans ? ans.isCorrect : false,
          explanation: q.explanation,
          sources,
          sourceUnavailableReason: sources.length === 0 ? "NO_GROUNDED_SOURCE" : null,
          verification: formatQuestionVerificationDetail(q),
          mediaAssets: mediaMap.get(q.id) ?? [],
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);

    const attemptStats = await computeAttemptResultStats(
      userId,
      attempt.quizSetId,
      attempt.id,
      attempt.score ?? 0,
      attempt.totalQuestions,
    );

    return {
      attempt: { ...summary, score: attempt.score ?? 0 },
      attemptStats,
      questions: [],
      answers: [],
      review,
    };
  }

  // In-progress attempt: NEVER leak correctIndex/explanation for unanswered questions or REVIEW_AFTER_SUBMIT mode
  const publicQuestions = order
    .map((qId) => {
      const q = questionMap.get(qId);
      if (!q) return null;
      return {
        id: q.id,
        questionText: q.questionText,
        options: q.options as string[],
        difficulty: q.difficulty,
        verificationStatus: q.verificationStatus,
        verifiedAt: q.verifiedAt ? q.verifiedAt.toISOString() : null,
        mediaAssets: mediaMap.get(q.id) ?? [],
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);

  const recordedAnswers = attempt.answers.map((ans) => {
    const q = questionMap.get(ans.questionId);
    if (attempt.mode === "IMMEDIATE" && q) {
      const sources = formatSources(q.sources);
      return {
        questionId: ans.questionId,
        selectedIndex: ans.selectedIndex,
        isCorrect: ans.isCorrect,
        correctIndex: q.correctIndex,
        explanation: q.explanation,
        sources,
        sourceUnavailableReason: sources.length === 0 ? "NO_GROUNDED_SOURCE" : null,
        verification: formatQuestionVerificationDetail(q),
      };
    }
    return {
      questionId: ans.questionId,
      selectedIndex: ans.selectedIndex,
    };
  });

  return {
    attempt: summary,
    attemptStats: null,
    questions: publicQuestions,
    answers: recordedAnswers,
    review: null,
  };
}
