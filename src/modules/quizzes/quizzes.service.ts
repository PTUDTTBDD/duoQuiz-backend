import { randomUUID } from "node:crypto";
import type { z } from "zod";
import { env } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import { quizQueue } from "../../queues/queues.js";
import { AppError } from "../../utils/errors.js";
import { DELETING_MARKER, notDeletingFilter } from "../documents/documents.service.js";
import { computeQuizCacheKey } from "./cache-key.js";
import type { generateQuizSchema } from "./quizzes.schemas.js";

export function getModelPolicyVersion(): string {
  return `${env.LLM_PROVIDER}:${env.LLM_MODEL}:${env.LLM_FALLBACK_MODEL}`;
}

function formatQuizSummary(q: {
  id: string;
  subjectId: string;
  title: string;
  questionCount: number;
  status: string;
  promptVersion: string;
  createdAt: Date;
  documents?: { documentId: string }[];
}) {
  return {
    id: q.id,
    subjectId: q.subjectId,
    title: q.title,
    questionCount: q.questionCount,
    status: q.status,
    promptVersion: q.promptVersion,
    documentIds: q.documents ? q.documents.map((d) => d.documentId) : [],
    createdAt: q.createdAt,
  };
}

export async function generateQuiz(
  userId: string,
  input: z.infer<typeof generateQuizSchema>,
  requestId?: string,
) {
  const uniqueDocIds = [...new Set(input.documentIds)];

  const subject = await prisma.subject.findFirst({
    where: { id: input.subjectId, userId },
  });
  if (!subject) {
    throw new AppError(404, "SUBJECT_NOT_FOUND", "Không tìm thấy môn học.");
  }

  // R6: Reject documents marked DELETING so quiz generation never relies on files being removed from storage
  const docs = await prisma.document.findMany({
    where: { id: { in: uniqueDocIds }, userId, subjectId: input.subjectId, ...notDeletingFilter },
    select: { id: true, originalFilename: true, status: true, sha256: true },
  });

  if (docs.length !== uniqueDocIds.length) {
    throw new AppError(
      404,
      "DOCUMENT_NOT_FOUND",
      "Một hoặc nhiều tài liệu không tồn tại, đang bị xóa hoặc không thuộc môn học này.",
    );
  }

  const notReady = docs.filter((d) => d.status !== "READY" || !d.sha256);
  if (notReady.length > 0) {
    throw new AppError(
      400,
      "DOCUMENT_NOT_READY",
      "Tất cả tài liệu phải ở trạng thái READY trước khi tạo quiz.",
      { notReadyDocumentIds: notReady.map((d) => d.id) },
    );
  }

  const chunkCount = await prisma.documentChunk.count({
    where: {
      documentId: { in: uniqueDocIds },
      document: { userId, status: "READY", ...notDeletingFilter },
      page: { isSkipped: false },
    },
  });
  if (chunkCount === 0) {
    throw new AppError(
      400,
      "NO_EXTRACTABLE_CONTENT",
      "Các tài liệu đã chọn không có đủ nội dung văn bản để tạo câu hỏi.",
    );
  }

  const { documentSetHash, cacheKey } = computeQuizCacheKey({
    documentSha256List: docs.map((d) => d.sha256!),
    questionCount: input.questionCount,
    difficulty: input.difficulty,
    promptVersion: env.LLM_PROMPT_VERSION,
    modelPolicyVersion: getModelPolicyVersion(),
  });

  const lockKey = `quiz-gen:${userId}:${input.subjectId}:${cacheKey}`;
  const defaultTitle =
    input.title ??
    `${subject.name} — ${docs.length === 1 ? docs[0].originalFilename.replace(/\.pdf$/i, "") : `${docs.length} tài liệu`}`;

  // M3 / R6: Serialize cache lookup, in-flight coalescing, and QuizSet creation per (user, subject, cacheKey)
  const decision = await prisma.$transaction(async (tx) => {
    if (typeof tx.$executeRaw === "function") {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
    }

    const candidates = await tx.quizSet.findMany({
      where: { userId, subjectId: input.subjectId, cacheKey, status: { in: ["READY", "GENERATING"] } },
      orderBy: { createdAt: "desc" },
      include: {
        documents: { include: { document: { select: { status: true, errorCode: true } } } },
        questions: { select: { id: true, status: true } },
      },
    });

    const isValidDocSet = (c: (typeof candidates)[number]) =>
      c.documents.length === uniqueDocIds.length &&
      c.documents.every((d) => d.document.status === "READY" && d.document.errorCode !== DELETING_MARKER);

    const cached = candidates.find(
      (c) =>
        c.status === "READY" &&
        c.questions.length === input.questionCount &&
        c.questions.every((q) => q.status === "ACTIVE") &&
        isValidDocSet(c),
    );

    if (cached) {
      await tx.llmGenerationRun.create({
        data: {
          quizSetId: cached.id,
          provider: "cache",
          model: "cache",
          status: "CACHE_HIT",
          latencyMs: 0,
        },
      });
      return { kind: "cache_hit" as const, quiz: cached };
    }

    // M3: Coalesce concurrent cache misses into the existing GENERATING quiz
    const inFlight = candidates.find(
      (c) => c.status === "GENERATING" && c.questionCount === input.questionCount && isValidDocSet(c),
    );

    if (inFlight) {
      return { kind: "in_flight" as const, quiz: inFlight };
    }

    const quizSetId = randomUUID();
    const created = await tx.quizSet.create({
      data: {
        id: quizSetId,
        userId,
        subjectId: input.subjectId,
        title: defaultTitle.slice(0, 160),
        questionCount: input.questionCount,
        difficulty: input.difficulty,
        documentSetHash,
        cacheKey,
        status: "GENERATING",
        promptVersion: env.LLM_PROMPT_VERSION,
        documents: {
          create: uniqueDocIds.map((documentId) => ({ documentId })),
        },
      },
      include: { documents: { select: { documentId: true } } },
    });

    return { kind: "created" as const, quiz: created };
  });

  if (decision.kind === "cache_hit") {
    return {
      statusCode: 200 as const,
      body: {
        quiz: formatQuizSummary(decision.quiz),
        cacheHit: true,
      },
    };
  }

  if (decision.kind === "in_flight") {
    // R4: Never swallow Redis errors on in-flight recovery — fail fast with 503 if job cannot be guaranteed
    let existingJob: unknown = { id: decision.quiz.id };
    if (typeof quizQueue.getJob === "function") {
      try {
        existingJob = await quizQueue.getJob(decision.quiz.id);
      } catch {
        throw new AppError(503, "QUEUE_UNAVAILABLE", "Hàng đợi sinh quiz tạm thời không khả dụng.");
      }
    }
    if (!existingJob) {
      try {
        await quizQueue.add(
          "GENERATE_QUIZ",
          {
            quizSetId: decision.quiz.id,
            userId,
            documentIds: uniqueDocIds,
            questionCount: decision.quiz.questionCount,
            difficulty: decision.quiz.difficulty,
            requestId,
          },
          { jobId: decision.quiz.id },
        );
      } catch {
        throw new AppError(503, "QUEUE_UNAVAILABLE", "Hàng đợi sinh quiz tạm thời không khả dụng.");
      }
    }
    // R9: Count coalesced request toward total HTTP quiz generation requests for accurate cacheReuseRate
    await prisma.quizSet.update({
      where: { id: decision.quiz.id },
      data: { coalescedRequestCount: { increment: 1 } },
    });
    return {
      statusCode: 202 as const,
      body: {
        quiz: formatQuizSummary(decision.quiz),
        cacheHit: false,
      },
    };
  }

  const quizSetId = decision.quiz.id;
  try {
    await quizQueue.add(
      "GENERATE_QUIZ",
      {
        quizSetId,
        userId,
        documentIds: uniqueDocIds,
        questionCount: input.questionCount,
        difficulty: input.difficulty,
        requestId,
      },
      { jobId: quizSetId },
    );
  } catch {
    // Only mark FAILED_LLM if Redis positively confirms the job is absent; if getJob() throws, preserve GENERATING for worker/reconciler
    let confirmedAbsent = typeof quizQueue.getJob !== "function";
    if (typeof quizQueue.getJob === "function") {
      try {
        confirmedAbsent = !(await quizQueue.getJob(quizSetId));
      } catch {
        confirmedAbsent = false;
      }
    }
    if (confirmedAbsent) {
      await prisma.quizSet.updateMany({
        where: { id: quizSetId, status: "GENERATING", coalescedRequestCount: 0 },
        data: { status: "FAILED_LLM" },
      });
    }
    throw new AppError(503, "QUEUE_UNAVAILABLE", "Hàng đợi sinh quiz tạm thời không khả dụng.");
  }

  return {
    statusCode: 202 as const,
    body: {
      quiz: formatQuizSummary(decision.quiz),
      cacheHit: false,
    },
  };
}

export async function getQuiz(userId: string, quizId: string) {
  const quiz = await prisma.quizSet.findFirst({
    where: { id: quizId, userId },
    include: {
      documents: { select: { documentId: true } },
      questions: {
        where: { status: "ACTIVE" },
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          questionText: true,
          options: true,
          difficulty: true,
          status: true,
          _count: { select: { sources: true } },
        },
      },
    },
  });

  if (!quiz) {
    throw new AppError(404, "QUIZ_NOT_FOUND", "Không tìm thấy bộ câu hỏi.");
  }

  const questions =
    quiz.status === "READY"
      ? quiz.questions.map((q) => ({
          id: q.id,
          questionText: q.questionText,
          options: q.options as string[],
          difficulty: q.difficulty,
          status: q.status,
          hasSource: q._count.sources > 0,
        }))
      : [];

  return {
    quiz: {
      ...formatQuizSummary(quiz),
      error:
        quiz.status === "FAILED_LLM"
          ? { code: "QUIZ_GENERATION_FAILED", message: "Không thể tạo bộ câu hỏi từ tài liệu. Vui lòng thử lại." }
          : null,
    },
    questions,
  };
}

export async function listQuizzes(userId: string, subjectId?: string) {
  if (subjectId) {
    const subject = await prisma.subject.findFirst({ where: { id: subjectId, userId } });
    if (!subject) throw new AppError(404, "SUBJECT_NOT_FOUND", "Không tìm thấy môn học.");
  }

  const quizzes = await prisma.quizSet.findMany({
    where: { userId, ...(subjectId ? { subjectId } : {}) },
    orderBy: { createdAt: "desc" },
    include: { documents: { select: { documentId: true } } },
  });

  return { quizzes: quizzes.map(formatQuizSummary) };
}
