import { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { estimateLlmCostUsd } from "../quizzes/llm/cost.js";
import {
  verifyFlaggedQuestionWithLlm,
  type FlagVerificationInput,
  type FlagVerificationResult,
  type QuestionVerificationDetail,
  type VerificationPdfPage,
  type VerificationSources,
  type VerificationWebSource,
  type VerifierPdfChunk,
} from "./flag-verifier.js";

export const MAX_FLAG_VERIFICATIONS_PER_QUESTION = 3;
const STALE_VERIFYING_MS = 2 * 60 * 1000;
const VERIFICATION_CONCURRENCY = 2;

export interface VerificationBatchSummary {
  processedCount: number;
  revisedCount: number;
  confirmedCount: number;
  failedCount: number;
}

export function parseVerificationSources(raw: Prisma.JsonValue | null | undefined): VerificationSources {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { pdfPages: [], webSources: [], usedWebSearch: false };
  }
  const obj = raw as Record<string, unknown>;
  const pdfPages: VerificationPdfPage[] = Array.isArray(obj.pdfPages)
    ? obj.pdfPages
        .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === "object"))
        .map((p) => ({
          documentId: String(p.documentId ?? ""),
          documentName: String(p.documentName ?? ""),
          pageNumber: Number(p.pageNumber ?? 0),
        }))
        .filter((p) => p.documentId && p.pageNumber > 0)
    : [];
  const webSources: VerificationWebSource[] = Array.isArray(obj.webSources)
    ? obj.webSources
        .filter((w): w is Record<string, unknown> => Boolean(w && typeof w === "object"))
        .map((w) => ({
          title: String(w.title ?? ""),
          url: String(w.url ?? ""),
        }))
        .filter((w) => w.url.startsWith("http://") || w.url.startsWith("https://"))
    : [];
  const usedWebSearch = Boolean(obj.usedWebSearch);
  return { pdfPages, webSources, usedWebSearch };
}

export function formatQuestionVerificationDetail(question: {
  verificationStatus: "NONE" | "VERIFIED_REVISED" | "VERIFIED_CONFIRMED";
  verifiedAt: Date | null;
  verificationSummary: string | null;
  verificationSources: Prisma.JsonValue | null;
}): QuestionVerificationDetail | null {
  if (question.verificationStatus === "NONE") {
    return null;
  }
  const sources = parseVerificationSources(question.verificationSources);
  return {
    status: question.verificationStatus,
    verifiedAt: question.verifiedAt ? question.verifiedAt.toISOString() : null,
    summary: question.verificationSummary,
    pdfPages: sources.pdfPages,
    webSources: sources.webSources,
    usedWebSearch: sources.usedWebSearch,
  };
}

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  let index = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (index < items.length) {
      const current = items[index];
      index += 1;
      await worker(current);
    }
  });
  await Promise.all(workers);
}

export async function verifyPendingFlagsForQuiz(
  userId: string,
  quizId: string,
  options?: {
    verifier?: (input: FlagVerificationInput) => Promise<FlagVerificationResult>;
  },
): Promise<VerificationBatchSummary> {
  const emptySummary: VerificationBatchSummary = {
    processedCount: 0,
    revisedCount: 0,
    confirmedCount: 0,
    failedCount: 0,
  };

  const staleThreshold = new Date(Date.now() - STALE_VERIFYING_MS);

  const pendingFlags = await prisma.questionFlag.findMany({
    where: {
      userId,
      question: {
        quizSetId: quizId,
        status: { not: "HIDDEN" },
        verificationCount: { lt: MAX_FLAG_VERIFICATIONS_PER_QUESTION },
      },
      OR: [
        { verificationStatus: { in: ["PENDING", "FAILED"] } },
        {
          verificationStatus: "VERIFYING",
          updatedAt: { lt: staleThreshold },
        },
      ],
    },
    include: {
      question: {
        include: {
          quizSet: {
            select: {
              id: true,
              subject: { select: { name: true } },
              documents: { select: { documentId: true } },
            },
          },
          sources: {
            include: {
              document: { select: { originalFilename: true } },
            },
            orderBy: { pageNumber: "asc" },
          },
        },
      },
    },
    orderBy: { createdAt: "asc" },
  });

  if (pendingFlags.length === 0) {
    return emptySummary;
  }

  const subjectName = pendingFlags[0].question.quizSet.subject.name;
  const docIds = Array.from(
    new Set(pendingFlags[0].question.quizSet.documents.map((d) => d.documentId)),
  );

  // Fetch all extractable chunks across the quiz's documents ONCE
  const rawChunks =
    docIds.length > 0
      ? await prisma.documentChunk.findMany({
          where: {
            documentId: { in: docIds },
            page: { isSkipped: false },
          },
          select: {
            id: true,
            documentId: true,
            chunkIndex: true,
            elementType: true,
            content: true,
            bbox: true,
            document: { select: { originalFilename: true } },
            page: { select: { pageNumber: true } },
          },
          orderBy: [
            { documentId: "asc" },
            { page: { pageNumber: "asc" } },
            { chunkIndex: "asc" },
          ],
        })
      : [];

  const allChunks: VerifierPdfChunk[] = rawChunks.map((c) => ({
    id: c.id,
    documentId: c.documentId,
    documentName: c.document.originalFilename,
    pageNumber: c.page.pageNumber,
    chunkIndex: c.chunkIndex,
    elementType: c.elementType,
    content: c.content,
    bbox: c.bbox,
  }));
  const chunkById = new Map(allChunks.map((c) => [c.id, c]));

  const verifierFn = options?.verifier ?? verifyFlaggedQuestionWithLlm;
  const summary: VerificationBatchSummary = { ...emptySummary };

  await runWithConcurrency(pendingFlags, VERIFICATION_CONCURRENCY, async (flag) => {
    // Atomic claim to prevent concurrent double-retake calls from spending duplicate LLM tokens
    const claim = await prisma.questionFlag.updateMany({
      where: {
        id: flag.id,
        OR: [
          { verificationStatus: { in: ["PENDING", "FAILED"] } },
          { verificationStatus: "VERIFYING", updatedAt: { lt: staleThreshold } },
        ],
      },
      data: {
        verificationStatus: "VERIFYING",
      },
    });
    if (claim.count === 0) {
      return;
    }

    const q = flag.question;
    const previousSnapshot = {
      questionText: q.questionText,
      options: q.options as string[],
      correctIndex: q.correctIndex,
      explanation: q.explanation,
      sources: q.sources.map((s) => ({
        chunkId: s.chunkId,
        documentId: s.documentId,
        documentName: s.document.originalFilename,
        pageNumber: s.pageNumber,
      })),
      capturedAt: new Date().toISOString(),
    };

    try {
      const result = await verifierFn({
        subjectName,
        question: {
          id: q.id,
          questionText: q.questionText,
          options: q.options as string[],
          correctIndex: q.correctIndex,
          explanation: q.explanation,
          difficulty: q.difficulty,
          sources: q.sources.map((s) => ({
            chunkId: s.chunkId,
            documentId: s.documentId,
            documentName: s.document.originalFilename,
            pageNumber: s.pageNumber,
          })),
        },
        flag: {
          reasonCode: flag.reasonCode,
          note: flag.note,
        },
        documentChunks: allChunks,
      });

      const verifiedAt = new Date();
      const questionVerificationStatus =
        result.verdict === "ACCEPTED_FIXED" ? "VERIFIED_REVISED" : "VERIFIED_CONFIRMED";

      const revisedSnapshot = result.revisedQuestion
        ? {
            questionText: result.revisedQuestion.questionText,
            options: result.revisedQuestion.options,
            correctIndex: result.revisedQuestion.correctIndex,
            explanation: result.revisedQuestion.explanation,
            sourceChunkIds: result.revisedQuestion.sourceChunkIds,
            appliedAt: verifiedAt.toISOString(),
          }
        : null;

      await prisma.$transaction(async (tx) => {
        if (result.verdict === "ACCEPTED_FIXED" && result.revisedQuestion) {
          await tx.quizQuestion.update({
            where: { id: q.id },
            data: {
              questionText: result.revisedQuestion.questionText,
              options: result.revisedQuestion.options,
              correctIndex: result.revisedQuestion.correctIndex,
              explanation: result.revisedQuestion.explanation,
              status: "ACTIVE",
              verificationStatus: questionVerificationStatus,
              verifiedAt,
              verificationSummary: result.verificationSummary,
              verificationSources: result.sources as unknown as Prisma.InputJsonValue,
              verificationCount: { increment: 1 },
            },
          });

          // Replace grounded sources when AI resolved valid chunk IDs
          const resolvedSourceChunks = result.revisedQuestion.sourceChunkIds
            .map((id) => chunkById.get(id))
            .filter((c): c is VerifierPdfChunk => Boolean(c));

          if (resolvedSourceChunks.length > 0) {
            await tx.questionSource.deleteMany({ where: { questionId: q.id } });
            await tx.questionSource.createMany({
              data: resolvedSourceChunks.map((chunk) => ({
                questionId: q.id,
                chunkId: chunk.id,
                documentId: chunk.documentId,
                pageNumber: chunk.pageNumber,
                bbox:
                  chunk.bbox !== null && chunk.bbox !== undefined
                    ? (chunk.bbox as Prisma.InputJsonValue)
                    : Prisma.JsonNull,
              })),
            });
          }
        } else {
          await tx.quizQuestion.update({
            where: { id: q.id },
            data: {
              status: "ACTIVE",
              verificationStatus: questionVerificationStatus,
              verifiedAt,
              verificationSummary: result.verificationSummary,
              verificationSources: result.sources as unknown as Prisma.InputJsonValue,
              verificationCount: { increment: 1 },
            },
          });
        }

        await tx.questionFlag.update({
          where: { id: flag.id },
          data: {
            verificationStatus: result.verdict,
            verdictSummary: result.verificationSummary,
            verificationSources: result.sources as unknown as Prisma.InputJsonValue,
            previousSnapshot: previousSnapshot as unknown as Prisma.InputJsonValue,
            revisedSnapshot: revisedSnapshot
              ? (revisedSnapshot as unknown as Prisma.InputJsonValue)
              : Prisma.JsonNull,
            attemptCount: { increment: 1 },
            verifiedAt,
          },
        });

        const estimatedCostUsd = estimateLlmCostUsd({
          model: result.model,
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens,
          cachedTokens: result.cachedTokens,
        });

        const genRun = await tx.llmGenerationRun.create({
          data: {
            quizSetId: q.quizSetId,
            provider: result.provider,
            model: result.model,
            status: `FLAG_VERIFY_${result.verdict}`,
            latencyMs: result.latencyMs,
          },
        });

        await tx.llmUsageEvent.create({
          data: {
            generationRunId: genRun.id,
            inputTokens: result.inputTokens,
            outputTokens: result.outputTokens,
            cachedTokens: result.cachedTokens,
            estimatedCostUsd,
          },
        });
      });

      summary.processedCount += 1;
      if (result.verdict === "ACCEPTED_FIXED") {
        summary.revisedCount += 1;
      } else {
        summary.confirmedCount += 1;
      }
    } catch {
      // Never block user from retaking the quiz if LLM/web temporarily fails
      await prisma.$transaction(async (tx) => {
        await tx.questionFlag.update({
          where: { id: flag.id },
          data: {
            verificationStatus: "FAILED",
            attemptCount: { increment: 1 },
          },
        });
        await tx.quizQuestion.update({
          where: { id: q.id },
          data: {
            status: "ACTIVE",
          },
        });
      });
      summary.failedCount += 1;
    }
  });

  return summary;
}

