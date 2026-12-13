import { Worker } from "bullmq";
import { env } from "./config/env.js";
import { prisma } from "./config/prisma.js";
import {
  DOCUMENT_QUEUE_NAME,
  QUIZ_QUEUE_NAME,
  type GenerateQuizJobData,
  type ProcessDocumentJobData,
} from "./queues/queues.js";
import { reconcileStuckJobs } from "./queues/reconcile.js";
import { logger } from "./utils/logger.js";
import { markDocumentJobFailed, processDocumentJob } from "./modules/documents/documents.worker.js";
import { markQuizJobFailed, processQuizJob } from "./modules/quizzes/quizzes.worker.js";

const connection = { url: env.REDIS_URL };
const RECONCILE_INTERVAL_MS = 60 * 1000;

export { reconcileStuckJobs };

const documentWorker = new Worker<ProcessDocumentJobData>(
  DOCUMENT_QUEUE_NAME,
  async (job) => {
    logger.info({ jobId: job.id, documentId: job.data.documentId, requestId: job.data.requestId }, "Processing document job");
    await processDocumentJob(job);
  },
  { connection, concurrency: 2, lockDuration: 120_000 },
);

const quizWorker = new Worker<GenerateQuizJobData>(
  QUIZ_QUEUE_NAME,
  async (job) => {
    logger.info({ jobId: job.id, quizSetId: job.data.quizSetId, requestId: job.data.requestId }, "Processing quiz generation job");
    await processQuizJob(job);
  },
  { connection, concurrency: 3 },
);

documentWorker.on("failed", (job, err) => {
  if (!job) return;
  const maxAttempts = job.opts.attempts ?? 3;
  if (job.attemptsMade >= maxAttempts) {
    void markDocumentJobFailed(job.data.documentId, err).catch(() => undefined);
  }
});

quizWorker.on("failed", (job) => {
  if (!job) return;
  const maxAttempts = job.opts.attempts ?? 2;
  if (job.attemptsMade >= maxAttempts) {
    void markQuizJobFailed(job.data.quizSetId).catch(() => undefined);
  }
});

void reconcileStuckJobs().catch(() => undefined);
const reconcileTimer = setInterval(() => {
  void reconcileStuckJobs().catch(() => undefined);
}, RECONCILE_INTERVAL_MS);
reconcileTimer.unref();

logger.info("DuoQuiz BullMQ Worker started");

async function shutdown(signal: string) {
  logger.info({ signal }, "Shutting down BullMQ worker...");
  clearInterval(reconcileTimer);
  await Promise.all([documentWorker.close(), quizWorker.close()]);
  await prisma.$disconnect();
  process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
