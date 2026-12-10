import { prisma } from "../config/prisma.js";
import { cleanupOrphanUploadedObjects, DELETING_MARKER, notDeletingFilter } from "../modules/documents/documents.service.js";
import { markDocumentJobFailed } from "../modules/documents/documents.worker.js";
import { markQuizJobFailed } from "../modules/quizzes/quizzes.worker.js";
import { logger } from "../utils/logger.js";
import { documentQueue, quizQueue } from "./queues.js";

const STUCK_RECOVERY_AGE_MS = 2 * 60 * 1000;
const STUCK_FAIL_AGE_MS = 15 * 60 * 1000;

export async function reconcileStuckJobs(now: Date = new Date()): Promise<void> {
  const recoverBefore = new Date(now.getTime() - STUCK_RECOVERY_AGE_MS);
  const failBefore = new Date(now.getTime() - STUCK_FAIL_AGE_MS);

  // H4 / R3: Compute document processing age from latest ProcessingJob.createdAt (NOT document.createdAt)
  // and restore expectedEtag + snapshotKey when re-enqueuing!
  const stuckDocs = await prisma.document.findMany({
    where: {
      status: { in: ["QUEUED", "PARSING"] },
      ...notDeletingFilter,
    },
    select: {
      id: true,
      userId: true,
      storageKey: true,
      status: true,
      createdAt: true,
      processingJobs: {
        orderBy: { createdAt: "desc" },
        take: 1,
        select: { id: true, createdAt: true, expectedEtag: true, snapshotKey: true },
      },
    },
    take: 50,
  });

  for (const doc of stuckDocs) {
    const latestJob = doc.processingJobs[0];
    const processingStartedAt = latestJob?.createdAt ?? doc.createdAt;
    if (processingStartedAt >= recoverBefore) continue;

    let existingJob;
    try {
      existingJob = await documentQueue.getJob(doc.id);
    } catch {
      continue; // R4: Redis lookup failed; do not assume job is missing
    }
    let state: string | null = null;
    if (existingJob) {
      try {
        state = await existingJob.getState();
      } catch {
        continue; // Redis error reading job state; skip this reconcile tick instead of falsely failing
      }
    }
    if (state === "active" || state === "waiting" || state === "delayed" || state === "unknown") continue;

    if (processingStartedAt < failBefore || state === "failed") {
      await markDocumentJobFailed(doc.id);
      logger.warn({ documentId: doc.id, previousState: state }, "Reconciled stuck document to FAILED_PARSING");
    } else if (!existingJob) {
      await documentQueue
        .add(
          "PROCESS_DOCUMENT",
          {
            documentId: doc.id,
            userId: doc.userId,
            storageKey: doc.storageKey,
            snapshotKey: latestJob?.snapshotKey ?? undefined,
            expectedEtag: latestJob?.expectedEtag ?? undefined,
          },
          { jobId: doc.id },
        )
        .catch(() => undefined);
      logger.info({ documentId: doc.id }, "Re-enqueued orphaned QUEUED document job with snapshot metadata");
    }
  }

  // H4 / R3 / R6: Reconcile stuck GENERATING quiz sets preserving original quiz.difficulty and checking source validity
  const stuckQuizzes = await prisma.quizSet.findMany({
    where: {
      status: "GENERATING",
      createdAt: { lt: recoverBefore },
    },
    include: { documents: { include: { document: { select: { id: true, status: true, errorCode: true } } } } },
    take: 50,
  });

  for (const quiz of stuckQuizzes) {
    let existingJob;
    try {
      existingJob = await quizQueue.getJob(quiz.id);
    } catch {
      continue; // R4: Redis lookup failed; skip until Redis recovers
    }
    let state: string | null = null;
    if (existingJob) {
      try {
        state = await existingJob.getState();
      } catch {
        continue; // Redis error reading job state; skip this reconcile tick instead of falsely failing
      }
    }
    if (state === "active" || state === "waiting" || state === "delayed" || state === "unknown") continue;

    const hasValidDocs =
      quiz.documents.length > 0 &&
      quiz.documents.every((d) => d.document.status === "READY" && d.document.errorCode !== DELETING_MARKER);

    if (quiz.createdAt < failBefore || state === "failed" || !hasValidDocs) {
      await markQuizJobFailed(quiz.id);
      logger.warn({ quizSetId: quiz.id, previousState: state, hasValidDocs }, "Reconciled stuck quiz set to FAILED_LLM");
    } else if (!existingJob) {
      await quizQueue
        .add(
          "GENERATE_QUIZ",
          {
            quizSetId: quiz.id,
            userId: quiz.userId,
            documentIds: quiz.documents.map((d) => d.documentId),
            questionCount: quiz.questionCount,
            difficulty: quiz.difficulty,
          },
          { jobId: quiz.id },
        )
        .catch(() => undefined);
      logger.info({ quizSetId: quiz.id, difficulty: quiz.difficulty }, "Re-enqueued orphaned GENERATING quiz job");
    }
  }

  // R2: Sweep orphan source.pdf objects re-uploaded after DELETE once presigned PUT TTL (5m) has elapsed
  await cleanupOrphanUploadedObjects(now).catch(() => undefined);
}
