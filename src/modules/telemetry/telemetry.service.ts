import type { z } from "zod";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../utils/errors.js";
import { notDeletingFilter } from "../documents/documents.service.js";
import type { sourceOpenedSchema } from "./telemetry.schemas.js";

function ratio(numerator: number, denominator: number) {
  return {
    value: denominator > 0 ? Number((numerator / denominator).toFixed(4)) : 0,
    numerator,
    denominator,
  };
}

export async function recordSourceOpened(
  userId: string,
  input: z.infer<typeof sourceOpenedSchema>,
) {
  if (input.attemptId && input.reviewEventId) {
    throw new AppError(
      400,
      "INVALID_TELEMETRY_CONTEXT",
      "Chỉ truyền attemptId (làm quiz) hoặc reviewEventId (ôn Leitner), không truyền cả hai.",
    );
  }

  const [question, document, attempt] = await Promise.all([
    prisma.quizQuestion.findFirst({
      where: { id: input.questionId, quizSet: { userId } },
      select: {
        id: true,
        quizSetId: true,
        sources: {
          select: { documentId: true, pageNumber: true, bbox: true },
        },
      },
    }),
    prisma.document.findFirst({
      where: { id: input.documentId, userId },
      select: { id: true },
    }),
    input.attemptId
      ? prisma.quizAttempt.findFirst({
          where: { id: input.attemptId, userId },
          select: { id: true, quizSetId: true, questionOrder: true },
        })
      : Promise.resolve(null),
  ]);

  if (!question) throw new AppError(404, "QUESTION_NOT_FOUND", "Không tìm thấy câu hỏi.");
  if (!document) throw new AppError(404, "DOCUMENT_NOT_FOUND", "Không tìm thấy tài liệu.");
  if (input.attemptId && !attempt) {
    throw new AppError(404, "ATTEMPT_NOT_FOUND", "Không tìm thấy lượt làm bài.");
  }

  let resolvedReviewEventId: string | null = null;

  // M7 & R8: Validate either quiz attempt context OR verified Leitner review event context
  if (attempt) {
    const order = Array.isArray(attempt.questionOrder) ? (attempt.questionOrder as string[]) : [];
    if (attempt.quizSetId !== question.quizSetId || !order.includes(question.id)) {
      throw new AppError(400, "INVALID_TELEMETRY_CONTEXT", "Câu hỏi không thuộc lượt làm bài này.");
    }
  } else {
    const reviewEvent = input.reviewEventId
      ? await prisma.reviewEvent.findFirst({
          where: {
            id: input.reviewEventId,
            reviewCard: { userId, questionId: question.id },
          },
          select: { id: true },
        })
      : await prisma.reviewEvent.findFirst({
          where: {
            reviewCard: { userId, questionId: question.id },
          },
          orderBy: { reviewedAt: "desc" },
          select: { id: true },
        });

    if (!reviewEvent) {
      throw new AppError(
        400,
        "INVALID_TELEMETRY_CONTEXT",
        "Không tìm thấy lượt ôn tập Leitner hợp lệ cho câu hỏi này.",
      );
    }
    resolvedReviewEventId = reviewEvent.id;
  }

  const matchedSources = question.sources.filter(
    (s) => s.documentId === input.documentId && s.pageNumber === input.pageNumber,
  );
  if (matchedSources.length === 0) {
    throw new AppError(400, "INVALID_SOURCE_REFERENCE", "Tài liệu hoặc số trang không khớp với nguồn của câu hỏi.");
  }

  // M7: Derive hadBbox strictly from trusted DB sources rather than client input
  const hadBbox = matchedSources.some((s) => s.bbox !== null);

  const event = await prisma.sourceOpenEvent.create({
    data: {
      userId,
      attemptId: input.attemptId ?? null,
      reviewEventId: resolvedReviewEventId,
      questionId: input.questionId,
      documentId: input.documentId,
      pageNumber: input.pageNumber,
      hadBbox,
    },
  });

  return {
    event: {
      id: event.id,
      attemptId: event.attemptId,
      reviewEventId: event.reviewEventId,
      questionId: event.questionId,
      documentId: event.documentId,
      pageNumber: event.pageNumber,
      hadBbox: event.hadBbox,
      openedAt: event.openedAt,
    },
  };
}

export async function getUserTelemetryMetrics(userId: string, now: Date = new Date()) {
  const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);

  const [
    user,
    uploadedValidDocuments,
    readyDocuments,
    totalPages,
    skippedPages,
    attempts,
    sourceOpenEvents,
    flaggedQuestions,
    totalReviewCards,
    recoveredReviewCards,
    allReviewEventsCount,
    recentReviewEvents,
    quizSetAgg,
    cacheHits,
    usageAgg,
  ] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: { reminderEnabled: true, reminderOptedOutAt: true, createdAt: true },
    }),
    prisma.document.count({
      where: {
        userId,
        status: { in: ["QUEUED", "PARSING", "READY", "FAILED_PARSING"] },
        ...notDeletingFilter,
      },
    }),
    prisma.document.count({
      where: { userId, status: "READY", ...notDeletingFilter },
    }),
    prisma.documentPage.count({ where: { document: { userId } } }),
    prisma.documentPage.count({ where: { document: { userId }, isSkipped: true } }),
    prisma.quizAttempt.findMany({
      where: { userId },
      select: { id: true, completedAt: true, totalQuestions: true, questionOrder: true },
    }),
    prisma.sourceOpenEvent.findMany({
      where: { userId },
      select: {
        attemptId: true,
        reviewEventId: true,
        questionId: true,
        attempt: { select: { completedAt: true } },
      },
    }),
    prisma.questionFlag.count({ where: { userId } }),
    prisma.reviewCard.count({ where: { userId } }),
    prisma.reviewCard.count({
      where: { userId, events: { some: { wasCorrect: true } } },
    }),
    prisma.reviewEvent.count({ where: { reviewCard: { userId } } }),
    prisma.reviewEvent.findMany({
      where: { reviewCard: { userId }, reviewedAt: { gte: sevenDaysAgo } },
      select: { reviewedAt: true },
    }),
    // R9: Count ALL QuizSets (including FAILED_LLM) + coalesced HTTP requests + CACHE_HIT runs
    prisma.quizSet.aggregate({
      where: { userId },
      _count: { id: true },
      _sum: { coalescedRequestCount: true },
    }),
    prisma.llmGenerationRun.count({
      where: { quizSet: { userId }, status: "CACHE_HIT" },
    }),
    prisma.llmUsageEvent.aggregate({
      where: { generationRun: { quizSet: { userId } } },
      _sum: {
        inputTokens: true,
        outputTokens: true,
        cachedTokens: true,
        estimatedCostUsd: true,
      },
    }),
  ]);

  const completedAttempts = attempts.filter((a) => a.completedAt !== null);

  // M6: Displayed questions = distinct questionIds shown in any attempt or review card
  const displayedQuestionIds = new Set<string>();
  for (const att of attempts) {
    if (Array.isArray(att.questionOrder)) {
      for (const qId of att.questionOrder) {
        if (typeof qId === "string") displayedQuestionIds.add(qId);
      }
    }
  }
  const reviewCardQuestionIds = await prisma.reviewCard.findMany({
    where: { userId },
    select: { questionId: true },
  });
  for (const rc of reviewCardQuestionIds) displayedQuestionIds.add(rc.questionId);

  // R8: Unified unit across numerator and denominator:
  // - Completed quiz attempts: distinct (attemptId, questionId) vs sum(completedAttempts.totalQuestions)
  // - Leitner reviews: distinct reviewEventId vs total reviewEvents
  const openedReviewKeys = new Set<string>();
  for (const ev of sourceOpenEvents) {
    if (ev.attemptId && ev.attempt?.completedAt) {
      openedReviewKeys.add(`attempt:${ev.attemptId}:${ev.questionId}`);
    } else if (!ev.attemptId && ev.reviewEventId) {
      openedReviewKeys.add(`reviewEvent:${ev.reviewEventId}`);
    }
  }
  const totalReviewedQuestions =
    completedAttempts.reduce((sum, a) => sum + a.totalQuestions, 0) + allReviewEventsCount;

  const activeReviewDayKeys = new Set(
    recentReviewEvents.map((e) => e.reviewedAt.toISOString().slice(0, 10)),
  );
  const totalCostUsd = Number(usageAgg._sum.estimatedCostUsd ?? 0);

  // R7: Dedicated reminderOptedOutAt timestamp (never relies on User.updatedAt)
  let reminderOptOutRate = ratio(0, 0);
  if (user) {
    if (!user.reminderEnabled && !user.reminderOptedOutAt) {
      // Legacy record without opt-out timestamp: do not fabricate history
      reminderOptOutRate = ratio(0, 0);
    } else {
      const sevenDaysAfterSignup = new Date(user.createdAt.getTime() + 7 * 24 * 60 * 60 * 1000);
      const optedOutInFirst7Days = Boolean(
        !user.reminderEnabled &&
          user.reminderOptedOutAt &&
          user.reminderOptedOutAt <= sevenDaysAfterSignup,
      );
      reminderOptOutRate = ratio(optedOutInFirst7Days ? 1 : 0, 1);
    }
  }

  // R9: Total HTTP quiz generation requests = newly created QuizSets + coalesced requests + cache hits
  const totalQuizGenerateRequests =
    quizSetAgg._count.id + (quizSetAgg._sum.coalescedRequestCount ?? 0) + cacheHits;

  const sourceOpenRate = ratio(openedReviewKeys.size, totalReviewedQuestions);
  const flagRate = ratio(flaggedQuestions, displayedQuestionIds.size);
  const cacheReuseRate = ratio(cacheHits, totalQuizGenerateRequests);
  const uploadToReadyRate = ratio(readyDocuments, uploadedValidDocuments);
  const skippedPagesRatio = ratio(skippedPages, totalPages);
  const quizCompletionRate = ratio(completedAttempts.length, attempts.length);
  const wrongToRightRecovery = ratio(recoveredReviewCards, totalReviewCards);
  const weeklyActiveReviewDays = ratio(activeReviewDayKeys.size, 7);
  const costPerReadyDocumentUsd = {
    value: readyDocuments > 0 ? Number((totalCostUsd / readyDocuments).toFixed(6)) : 0,
    numerator: totalCostUsd,
    denominator: readyDocuments,
  };

  let flagRateStatus: "INSUFFICIENT_DATA" | "ACCEPTABLE" | "WARNING" | "STOP_AND_FIX_PIPELINE" =
    "INSUFFICIENT_DATA";
  if (flagRate.denominator > 0) {
    if (flagRate.value >= 0.2) flagRateStatus = "STOP_AND_FIX_PIPELINE";
    else if (flagRate.value > 0.1) flagRateStatus = "WARNING";
    else flagRateStatus = "ACCEPTABLE";
  }

  return {
    metrics: {
      uploadToReadyRate,
      skippedPagesRatio,
      quizCompletionRate,
      sourceOpenRate,
      flagRate,
      wrongToRightRecovery,
      weeklyActiveReviewDays,
      reminderOptOutRate,
      costPerReadyDocumentUsd,
      cacheReuseRate,
      llmUsage: {
        inputTokens: usageAgg._sum.inputTokens ?? 0,
        outputTokens: usageAgg._sum.outputTokens ?? 0,
        cachedTokens: usageAgg._sum.cachedTokens ?? 0,
        estimatedCostUsd: totalCostUsd,
      },
      hypothesisChecks: {
        sourceOpenTargetThreshold: 0.3,
        sourceOpenTargetMet:
          sourceOpenRate.denominator > 0 ? sourceOpenRate.value >= 0.3 : null,
        flagAcceptableMaxThreshold: 0.1,
        flagStopPipelineThreshold: 0.2,
        flagRateStatus,
      },
    },
  };
}
