import { Prisma } from "@prisma/client";
import type { Job } from "bullmq";
import { env } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import type { GenerateQuizJobData } from "../../queues/queues.js";
import { logger } from "../../utils/logger.js";
import { DELETING_MARKER, notDeletingFilter } from "../documents/documents.service.js";
import { estimateLlmCostUsd } from "./llm/cost.js";
import { createQuizGenerator, type QuizGenerationResult, type QuizGenerator } from "./llm/quiz.generator.js";
import { extractJsonPayload, validateGeneratedQuiz } from "./llm/quiz.validator.js";
import {
  extractFocusKeywords,
  extractRequestedLanguage,
  extractRequestedPageRange,
  normalizeCustomPrompt,
} from "./prompt-analyzer.js";

export interface QuizModelAttempt {
  generator: QuizGenerator;
  model: string;
}

function appendOpenRouterAttempts(attempts: QuizModelAttempt[]) {
  if (!env.OPENROUTER_API_KEY) return;
  const openRouter = createQuizGenerator("openrouter");
  if (env.OPENROUTER_QUIZ_MODEL) {
    attempts.push({ generator: openRouter, model: env.OPENROUTER_QUIZ_MODEL });
  }
  if (
    env.OPENROUTER_QUIZ_FALLBACK_MODEL &&
    env.OPENROUTER_QUIZ_FALLBACK_MODEL !== env.OPENROUTER_QUIZ_MODEL
  ) {
    attempts.push({ generator: openRouter, model: env.OPENROUTER_QUIZ_FALLBACK_MODEL });
  }
}

export function buildDefaultAttempts(): QuizModelAttempt[] {
  const primary = createQuizGenerator(env.LLM_PROVIDER);
  if (env.LLM_PROVIDER === "fake") {
    return [{ generator: primary, model: "fake-quiz-v1" }];
  }

  const attempts: QuizModelAttempt[] = [];

  if (env.LLM_PROVIDER === "openrouter") {
    appendOpenRouterAttempts(attempts);
    if (env.GEMINI_API_KEY) {
      const gemini = createQuizGenerator("gemini");
      attempts.push({ generator: gemini, model: env.LLM_MODEL });
    }
    return attempts;
  }

  if (env.LLM_PROVIDER === "gemini") {
    if (env.GEMINI_API_KEY) {
      attempts.push({ generator: primary, model: env.LLM_MODEL });
      if (env.LLM_FALLBACK_MODEL && env.LLM_FALLBACK_MODEL !== env.LLM_MODEL) {
        attempts.push({ generator: primary, model: env.LLM_FALLBACK_MODEL });
      }
    }
    // Zero-cost OpenRouter fallback when Gemini fails, hits 429 quota, or has no API key configured
    appendOpenRouterAttempts(attempts);
    if (env.OPENAI_API_KEY) {
      attempts.push({ generator: createQuizGenerator("openai"), model: "gpt-4o-mini" });
    }
    if (attempts.length === 0) {
      attempts.push({ generator: primary, model: env.LLM_MODEL });
    }
    return attempts;
  }

  attempts.push({ generator: primary, model: env.LLM_MODEL });
  if (env.LLM_FALLBACK_MODEL && env.LLM_FALLBACK_MODEL !== env.LLM_MODEL) {
    attempts.push({ generator: primary, model: env.LLM_FALLBACK_MODEL });
  }
  appendOpenRouterAttempts(attempts);
  return attempts;
}

/**
 * R5: Persist LlmGenerationRun + LlmUsageEvent in its OWN committed transaction
 * independent of quiz publish, so usage/cost is NEVER lost if publish rolls back.
 */
async function persistUsageRun(params: {
  quizSetId: string;
  provider: string;
  model: string;
  status: string;
  latencyMs: number;
  usage?: {
    inputTokens: number;
    outputTokens: number;
    cachedTokens: number;
    estimatedCostUsd: number;
  };
}): Promise<string> {
  return prisma.$transaction(async (tx) => {
    const run = await tx.llmGenerationRun.create({
      data: {
        quizSetId: params.quizSetId,
        provider: params.provider,
        model: params.model,
        status: params.status,
        latencyMs: params.latencyMs,
      },
    });
    if (params.usage) {
      await tx.llmUsageEvent.create({
        data: {
          generationRunId: run.id,
          inputTokens: params.usage.inputTokens,
          outputTokens: params.usage.outputTokens,
          cachedTokens: params.usage.cachedTokens,
          estimatedCostUsd: new Prisma.Decimal(params.usage.estimatedCostUsd.toFixed(6)),
        },
      });
    }
    return run.id;
  });
}

export async function markQuizJobFailed(quizSetId: string) {
  await prisma.quizSet.updateMany({
    where: { id: quizSetId, status: { not: "READY" } },
    data: { status: "FAILED_LLM" },
  });
}

export async function processQuizJob(
  job: Job<GenerateQuizJobData>,
  deps?: { attempts?: QuizModelAttempt[] },
) {
  const { quizSetId, userId, documentIds, questionCount, difficulty, customPrompt, requestId } = job.data;

  try {
    const quizSet = await prisma.quizSet.findFirst({
      where: { id: quizSetId, userId },
      include: { subject: { select: { name: true } } },
    });

    if (!quizSet || quizSet.status === "READY") return;

    // R6: Only read chunks from READY documents that are NOT being deleted
    const validDocCount = await prisma.document.count({
      where: { id: { in: documentIds }, userId, status: "READY", ...notDeletingFilter },
    });
    if (validDocCount !== documentIds.length) {
      await markQuizJobFailed(quizSetId);
      return;
    }

    const chunks = await prisma.documentChunk.findMany({
      where: {
        documentId: { in: documentIds },
        document: { userId, status: "READY", ...notDeletingFilter },
        page: { isSkipped: false },
      },
      include: {
        document: { select: { id: true, originalFilename: true } },
        page: { select: { pageNumber: true } },
      },
      orderBy: [{ documentId: "asc" }, { page: { pageNumber: "asc" } }, { chunkIndex: "asc" }],
    });

    if (chunks.length === 0) {
      await markQuizJobFailed(quizSetId);
      return;
    }

    const chunkMap = new Map(
      chunks.map((c) => [
        c.id,
        {
          documentId: c.documentId,
          pageNumber: c.page.pageNumber,
          bbox: c.bbox,
        },
      ]),
    );

    const promptChunks = chunks.map((c) => ({
      id: c.id,
      documentId: c.documentId,
      documentName: c.document.originalFilename,
      pageNumber: c.page.pageNumber,
      elementType: c.elementType,
      content: c.content,
    }));

    const effectiveDifficulty = difficulty || quizSet.difficulty || "mixed";
    const effectiveCustomPrompt = normalizeCustomPrompt(customPrompt ?? quizSet.customPrompt);
    const outputLanguage = effectiveCustomPrompt ? extractRequestedLanguage(effectiveCustomPrompt) : undefined;
    const pageRange = effectiveCustomPrompt ? extractRequestedPageRange(effectiveCustomPrompt) : undefined;
    const focusKeywords = effectiveCustomPrompt ? extractFocusKeywords(effectiveCustomPrompt) : [];
    const attempts = deps?.attempts ?? buildDefaultAttempts();
    let lastError: unknown;

    for (const attempt of attempts) {
      const startedAt = Date.now();
      let llmResult: QuizGenerationResult | null = null;
      let usagePayload:
        | { inputTokens: number; outputTokens: number; cachedTokens: number; estimatedCostUsd: number }
        | undefined;
      let persistedRunId: string | null = null;

      try {
        llmResult = await attempt.generator.generateQuiz({
          subjectName: quizSet.subject.name,
          questionCount,
          difficulty: effectiveDifficulty,
          chunks: promptChunks,
          model: attempt.model,
          customPrompt: effectiveCustomPrompt,
          outputLanguage,
          pageRange,
          focusKeywords,
        });

        const estimatedCostUsd = estimateLlmCostUsd({
          model: llmResult.model,
          inputTokens: llmResult.inputTokens,
          outputTokens: llmResult.outputTokens,
          cachedTokens: llmResult.cachedTokens,
        });

        if (llmResult.usageKnown !== false) {
          usagePayload = {
            inputTokens: llmResult.inputTokens,
            outputTokens: llmResult.outputTokens,
            cachedTokens: llmResult.cachedTokens,
            estimatedCostUsd,
          };
        }

        // R5: Commit LLM usage BEFORE validation and BEFORE publish transaction so rollbacks never erase cost telemetry
        persistedRunId = await persistUsageRun({
          quizSetId,
          provider: llmResult.provider,
          model: llmResult.model,
          status: "RECEIVED",
          latencyMs: llmResult.latencyMs,
          usage: usagePayload,
        });

        const rawPayload =
          llmResult.rawPayload !== undefined
            ? llmResult.rawPayload
            : extractJsonPayload(llmResult.rawText ?? "");

        const validated = validateGeneratedQuiz({
          rawPayload,
          expectedCount: questionCount,
          allowedChunkIds: llmResult.usedChunkIds,
          aliasToChunkId: llmResult.aliasToChunkId,
          expectedLanguage: llmResult.resolvedLanguage,
        });

        // H3 / R6 / S2: Lock referenced documents in canonical sorted UUID order (deadlock-free with DELETE),
        // then lock QuizSet, and re-verify documents are READY & not DELETING under lock before publishing!
        const sortedDocIds = [...new Set(documentIds)].sort();
        const publishOutcome = await prisma.$transaction<"SUCCESS" | "DISCARDED_DUPLICATE" | "SOURCE_DELETING">(async (tx) => {
          if (typeof tx.$queryRaw === "function") {
            if (sortedDocIds.length > 0) {
              await tx.$queryRaw`SELECT id FROM documents WHERE id = ANY(${sortedDocIds}::uuid[]) ORDER BY id ASC FOR UPDATE`;
            }
            await tx.$queryRaw`SELECT id FROM quiz_sets WHERE id = ${quizSetId}::uuid FOR UPDATE`;
          }
          const current = await tx.quizSet.findUnique({
            where: { id: quizSetId },
            select: {
              id: true,
              status: true,
              documents: { include: { document: { select: { status: true, errorCode: true } } } },
            },
          });

          if (!current || current.status === "READY") {
            return "DISCARDED_DUPLICATE";
          }

          if (
            current.documents.length !== documentIds.length ||
            current.documents.some((d) => d.document.status !== "READY" || d.document.errorCode === DELETING_MARKER)
          ) {
            await tx.quizSet.update({ where: { id: quizSetId }, data: { status: "FAILED_LLM" } });
            return "SOURCE_DELETING";
          }

          await tx.quizQuestion.deleteMany({ where: { quizSetId } });
          for (const q of validated.questions) {
            const createdQuestion = await tx.quizQuestion.create({
              data: {
                quizSetId,
                questionText: q.questionText,
                options: q.options,
                correctIndex: q.correctIndex,
                explanation: q.explanation,
                difficulty: q.difficulty,
                status: "ACTIVE",
              },
            });

            const groundedSources = q.sourceChunkIds
              .map((chunkId) => {
                const ref = chunkMap.get(chunkId);
                if (!ref) return null;
                return {
                  questionId: createdQuestion.id,
                  chunkId,
                  documentId: ref.documentId,
                  pageNumber: ref.pageNumber,
                  bbox: ref.bbox ?? Prisma.JsonNull,
                };
              })
              .filter((s): s is NonNullable<typeof s> => s !== null);

            if (groundedSources.length > 0) {
              await tx.questionSource.createMany({ data: groundedSources });
            }
          }

          await tx.quizSet.update({
            where: { id: quizSetId },
            data: { status: "READY" },
          });
          return "SUCCESS";
        });

        await prisma.llmGenerationRun.update({
          where: { id: persistedRunId },
          data: { status: publishOutcome === "SOURCE_DELETING" ? "FAILED" : publishOutcome },
        });

        logger.info(
          {
            jobId: job.id,
            requestId,
            quizSetId,
            provider: llmResult.provider,
            model: llmResult.model,
            status: publishOutcome,
            latencyMs: llmResult.latencyMs,
            inputTokens: llmResult.inputTokens,
            outputTokens: llmResult.outputTokens,
            cachedTokens: llmResult.cachedTokens,
            estimatedCostUsd,
            droppedInvalidSourceRefs: validated.droppedInvalidSourceRefs,
            unverifiedSourceCount: validated.unverifiedSourceCount,
            lengthBiasCount: validated.lengthBiasCount,
            mathRigorIssueCount: validated.mathRigorIssueCount,
          },
          publishOutcome === "SUCCESS" ? "Quiz generation completed" : "Quiz generation did not publish",
        );
        return;
      } catch (error) {
        lastError = error;
        const latencyMs = llmResult?.latencyMs ?? Date.now() - startedAt;
        // R5: Update already-persisted usage run to FAILED (never losing usage & never double-counting)
        if (persistedRunId) {
          await prisma.llmGenerationRun
            .update({ where: { id: persistedRunId }, data: { status: "FAILED" } })
            .catch(() => undefined);
        } else {
          await persistUsageRun({
            quizSetId,
            provider: llmResult?.provider ?? attempt.generator.provider,
            model: llmResult?.model ?? attempt.model,
            status: "FAILED",
            latencyMs,
            usage: usagePayload,
          }).catch(() => undefined);
        }

        logger.warn(
          {
            jobId: job.id,
            requestId,
            quizSetId,
            provider: attempt.generator.provider,
            model: attempt.model,
            status: "FAILED",
            latencyMs,
            errorType: error instanceof Error ? error.name : "UnknownError",
            usageRecorded: Boolean(usagePayload),
          },
          "Quiz generation attempt failed",
        );
      }
    }

    throw lastError instanceof Error ? lastError : new Error("Quiz generation failed");
  } catch (error) {
    const isFinalAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 2);
    if (isFinalAttempt) {
      await markQuizJobFailed(quizSetId).catch(() => undefined);
    }
    throw error;
  }
}
