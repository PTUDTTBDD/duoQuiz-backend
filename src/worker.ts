import { Worker } from "bullmq";
import { env } from "./config/env.js";
import { prisma } from "./config/prisma.js";
import {
  DOCUMENT_QUEUE_NAME,
  QUIZ_QUEUE_NAME,
  type GenerateQuizJobData,
  type ProcessDocumentJobData,
} from "./queues/queues.js";
import { logger } from "./utils/logger.js";

const connection = { url: env.REDIS_URL };

const documentWorker = new Worker<ProcessDocumentJobData>(
  DOCUMENT_QUEUE_NAME,
  async (job) => {
    logger.info({ jobId: job.id, documentId: job.data.documentId }, "Processing document job");
    // Milestone M2 will wire callDoclingParse + Prisma page/chunk persistence
  },
  { connection, concurrency: 2 }
);

const quizWorker = new Worker<GenerateQuizJobData>(
  QUIZ_QUEUE_NAME,
  async (job) => {
    logger.info({ jobId: job.id, quizSetId: job.data.quizSetId }, "Processing quiz generation job");
    // Milestone M3 will wire LLM provider + Zod validator + Quiz persistence
  },
  { connection, concurrency: 3 }
);

logger.info("DuoQuiz BullMQ Worker started");

async function shutdown(signal: string) {
  logger.info({ signal }, "Shutting down BullMQ worker...");
  await Promise.all([documentWorker.close(), quizWorker.close()]);
  await prisma.$disconnect();
  process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

