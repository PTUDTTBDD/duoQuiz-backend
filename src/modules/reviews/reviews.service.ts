import type { Prisma } from "@prisma/client";
import type { z } from "zod";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../utils/errors.js";
import { computeLeitnerUpdate } from "./leitner.js";
import type { answerReviewSchema, dueReviewsQuerySchema } from "./reviews.schemas.js";

interface FormattedSource {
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

export async function getDueReviews(
  userId: string,
  query: z.infer<typeof dueReviewsQuerySchema>,
  now: Date = new Date(),
) {
  if (query.subjectId) {
    const subject = await prisma.subject.findFirst({
      where: { id: query.subjectId, userId },
      select: { id: true },
    });
    if (!subject) {
      throw new AppError(404, "SUBJECT_NOT_FOUND", "Không tìm thấy môn học.");
    }
  }

  const baseWhere: Prisma.ReviewCardWhereInput = {
    userId,
    question: {
      status: { not: "HIDDEN" },
      ...(query.subjectId ? { quizSet: { subjectId: query.subjectId } } : {}),
    },
  };

  const [allCards, dueCards] = await Promise.all([
    prisma.reviewCard.findMany({
      where: baseWhere,
      select: { box: true, status: true, nextReviewAt: true },
    }),
    prisma.reviewCard.findMany({
      where: {
        ...baseWhere,
        nextReviewAt: { lte: now },
      },
      orderBy: [{ nextReviewAt: "asc" }, { box: "asc" }],
      take: query.limit,
      include: {
        question: {
          select: {
            id: true,
            questionText: true,
            options: true,
            difficulty: true,
            quizSet: {
              select: {
                subjectId: true,
                subject: { select: { name: true } },
              },
            },
          },
        },
      },
    }),
  ]);

  const boxes = { box1: 0, box2: 0, box3: 0, box4: 0 };
  let dueCount = 0;
  let masteredCount = 0;

  for (const card of allCards) {
    if (card.box === 1) boxes.box1 += 1;
    else if (card.box === 2) boxes.box2 += 1;
    else if (card.box === 3) boxes.box3 += 1;
    else if (card.box >= 4) boxes.box4 += 1;

    if (card.status === "MASTERED") masteredCount += 1;
    if (card.nextReviewAt <= now) dueCount += 1;
  }

  return {
    summary: {
      totalCards: allCards.length,
      dueCount,
      masteredCount,
      boxes,
    },
    dueCards: dueCards.map((c) => ({
      cardId: c.id,
      questionId: c.questionId,
      subjectId: c.question.quizSet.subjectId,
      subjectName: c.question.quizSet.subject.name,
      box: c.box,
      intervalDays: c.intervalDays,
      wrongCount: c.wrongCount,
      correctStreak: c.correctStreak,
      status: c.status,
      lastReviewedAt: c.lastReviewedAt,
      nextReviewAt: c.nextReviewAt,
      question: {
        id: c.question.id,
        questionText: c.question.questionText,
        options: c.question.options as string[],
        difficulty: c.question.difficulty,
      },
    })),
  };
}

export async function answerReview(
  userId: string,
  questionId: string,
  input: z.infer<typeof answerReviewSchema>,
  now: Date = new Date(),
) {
  const card = await prisma.reviewCard.findUnique({
    where: { userId_questionId: { userId, questionId } },
    include: {
      question: {
        include: {
          sources: {
            include: { document: { select: { originalFilename: true } } },
            orderBy: { pageNumber: "asc" },
          },
        },
      },
      events: {
        orderBy: { reviewedAt: "desc" },
        take: 1,
      },
    },
  });

  if (!card) {
    throw new AppError(404, "REVIEW_CARD_NOT_FOUND", "Không tìm thấy thẻ ôn tập cho câu hỏi này.");
  }

  const sources = formatSources(card.question.sources);
  const sourceUnavailableReason = sources.length === 0 ? "NO_GROUNDED_SOURCE" : null;

  // Idempotency guard: if card is not yet due (e.g. duplicate submit), do not promote twice
  if (card.nextReviewAt > now) {
    const lastEvent = card.events[0];
    return {
      reviewEventId: lastEvent?.id ?? null,
      questionId,
      selectedIndex: lastEvent?.selectedIndex ?? input.selectedIndex,
      alreadyReviewed: true,
      isCorrect: lastEvent ? lastEvent.wasCorrect : input.selectedIndex === card.question.correctIndex,
      correctIndex: card.question.correctIndex,
      explanation: card.question.explanation,
      sources,
      sourceUnavailableReason,
      previousBox: lastEvent?.previousBox ?? card.box,
      newBox: card.box,
      intervalDays: card.intervalDays,
      status: card.status,
      correctStreak: card.correctStreak,
      wrongCount: card.wrongCount,
      nextReviewAt: card.nextReviewAt,
    };
  }

  const isCorrect = input.selectedIndex === card.question.correctIndex;
  const update = computeLeitnerUpdate(card.box, isCorrect, now);

  const applied = await prisma.$transaction(async (tx) => {
    const changed = await tx.reviewCard.updateMany({
      where: { id: card.id, userId, nextReviewAt: { lte: now } },
      data: {
        box: update.newBox,
        intervalDays: update.intervalDays,
        status: update.status,
        correctStreak: isCorrect ? card.correctStreak + 1 : 0,
        wrongCount: isCorrect ? card.wrongCount : card.wrongCount + 1,
        lastReviewedAt: now,
        nextReviewAt: update.nextReviewAt,
      },
    });

    if (changed.count !== 1) {
      return null;
    }

    const createdEvent = await tx.reviewEvent.create({
      data: {
        reviewCardId: card.id,
        selectedIndex: input.selectedIndex,
        wasCorrect: isCorrect,
        previousBox: update.previousBox,
        newBox: update.newBox,
        reviewedAt: now,
      },
    });

    const updatedCard = await tx.reviewCard.findUniqueOrThrow({ where: { id: card.id } });
    return { card: updatedCard, eventId: createdEvent.id };
  });

  if (!applied) {
    // Lost a concurrent race to another identical submit; return latest state without double promotion
    const latest = await prisma.reviewCard.findUniqueOrThrow({
      where: { id: card.id },
      include: { events: { orderBy: { reviewedAt: "desc" }, take: 1 } },
    });
    const lastEvent = latest.events[0];
    return {
      reviewEventId: lastEvent?.id ?? null,
      questionId,
      selectedIndex: lastEvent?.selectedIndex ?? input.selectedIndex,
      alreadyReviewed: true,
      isCorrect: lastEvent ? lastEvent.wasCorrect : isCorrect,
      correctIndex: card.question.correctIndex,
      explanation: card.question.explanation,
      sources,
      sourceUnavailableReason,
      previousBox: lastEvent?.previousBox ?? latest.box,
      newBox: latest.box,
      intervalDays: latest.intervalDays,
      status: latest.status,
      correctStreak: latest.correctStreak,
      wrongCount: latest.wrongCount,
      nextReviewAt: latest.nextReviewAt,
    };
  }

  return {
    reviewEventId: applied.eventId,
    questionId,
    selectedIndex: input.selectedIndex,
    alreadyReviewed: false,
    isCorrect,
    correctIndex: card.question.correctIndex,
    explanation: card.question.explanation,
    sources,
    sourceUnavailableReason,
    previousBox: update.previousBox,
    newBox: applied.card.box,
    intervalDays: applied.card.intervalDays,
    status: applied.card.status,
    correctStreak: applied.card.correctStreak,
    wrongCount: applied.card.wrongCount,
    nextReviewAt: applied.card.nextReviewAt,
  };
}
