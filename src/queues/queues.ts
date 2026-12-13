import { Queue } from "bullmq";
import { env } from "../config/env.js";

export const DOCUMENT_QUEUE_NAME = "process-document";
export const QUIZ_QUEUE_NAME = "generate-quiz";

export interface ProcessDocumentJobData {
  documentId: string;
  userId: string;
  storageKey: string;
  snapshotKey?: string;
  expectedEtag?: string;
  requestId?: string;
}

export interface GenerateQuizJobData {
  quizSetId: string;
  userId: string;
  documentIds: string[];
  questionCount: number;
  difficulty: string;
  customPrompt?: string;
  requestId?: string;
}

const connection = { url: env.REDIS_URL };

export const documentQueue = new Queue<ProcessDocumentJobData>(DOCUMENT_QUEUE_NAME, {
  connection,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: "exponential", delay: 3000 },
    removeOnComplete: 100,
    removeOnFail: 200,
  },
});

export const quizQueue = new Queue<GenerateQuizJobData>(QUIZ_QUEUE_NAME, {
  connection,
  defaultJobOptions: {
    attempts: 2,
    backoff: { type: "exponential", delay: 3000 },
    removeOnComplete: 100,
    removeOnFail: 200,
  },
});

