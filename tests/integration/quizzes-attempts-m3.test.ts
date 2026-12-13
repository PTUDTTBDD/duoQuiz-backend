import { randomUUID } from "node:crypto";
import type { Job } from "bullmq";
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import type { QuizGenerator } from "../../src/modules/quizzes/llm/quiz.generator.js";
import { FakeQuizGenerator } from "../../src/modules/quizzes/llm/quiz.generator.js";
import type { GenerateQuizJobData } from "../../src/queues/queues.js";

const run = process.env.RUN_BACKEND_DB_TEST === "1";

const { createApp } = await import("../../src/app.js");
const { prisma } = await import("../../src/config/prisma.js");
const { quizQueue } = await import("../../src/queues/queues.js");
const { processQuizJob } = await import("../../src/modules/quizzes/quizzes.worker.js");
const app = createApp();

afterAll(async () => {
  if (run) {
    await quizQueue.close();
    await prisma.$disconnect();
  }
});

describe.skipIf(!run)("M3 Quizzes, Attempts (2 modes), Grounding, Flags & Telemetry", () => {
  it("supports full M3 lifecycle with fallback, cache hit/invalidation, ownership, non-leakage and Leitner Box 1", async () => {
    const emailA = `m3-a-${randomUUID()}@example.com`;
    const emailB = `m3-b-${randomUUID()}@example.com`;
    const queuedQuizIds: string[] = [];

    try {
      // 1. Register User A & User B
      const regA = await request(app).post("/api/v1/auth/register").send({ email: emailA, password: "password123" });
      const regB = await request(app).post("/api/v1/auth/register").send({ email: emailB, password: "password123" });
      expect(regA.status).toBe(201);
      expect(regB.status).toBe(201);

      const authA = { Authorization: `Bearer ${regA.body.accessToken}` };
      const authB = { Authorization: `Bearer ${regB.body.accessToken}` };

      // 2. Create Subject & a READY Document with grounded page + chunks for User A
      const subjRes = await request(app).post("/api/v1/subjects").set(authA).send({ name: "Mạng máy tính" });
      expect(subjRes.status).toBe(201);
      const subjectId = subjRes.body.subject.id as string;

      const docId = randomUUID();
      const pageId = randomUUID();
      const chunk1Id = randomUUID();
      const chunk2Id = randomUUID();

      await prisma.document.create({
        data: {
          id: docId,
          userId: regA.body.user.id,
          subjectId,
          originalFilename: "chuong-tcp.pdf",
          storageKey: `users/${regA.body.user.id}/documents/${docId}/source.pdf`,
          mimeType: "application/pdf",
          sizeBytes: 12345,
          sha256: "a".repeat(64),
          pageCount: 1,
          status: "READY",
          processedAt: new Date(),
          pages: {
            create: {
              id: pageId,
              pageNumber: 1,
              width: 1440,
              height: 1920,
              imageStorageKey: `users/${regA.body.user.id}/documents/${docId}/pages/page-1.webp`,
              textCharCount: 240,
              isSkipped: false,
              chunks: {
                create: [
                  {
                    id: chunk1Id,
                    documentId: docId,
                    chunkIndex: 0,
                    elementType: "paragraph",
                    content: "TCP sử dụng bắt tay ba bước (SYN, SYN-ACK, ACK) để thiết lập kết nối tin cậy.",
                    bbox: { x: 0.1, y: 0.2, width: 0.8, height: 0.15 },
                    contentHash: "1".repeat(64),
                  },
                  {
                    id: chunk2Id,
                    documentId: docId,
                    chunkIndex: 1,
                    elementType: "paragraph",
                    content: "UDP là giao thức không kết nối, độ trễ thấp, không đảm bảo thứ tự gói tin.",
                    bbox: { x: 0.1, y: 0.4, width: 0.8, height: 0.15 },
                    contentHash: "2".repeat(64),
                  },
                ],
              },
            },
          },
        },
      });

      // Ownership: User B cannot generate quiz using User A's subject/document
      const forbiddenGen = await request(app)
        .post("/api/v1/quizzes/generate")
        .set(authB)
        .send({ subjectId, documentIds: [docId], questionCount: 2 });
      expect(forbiddenGen.status).toBe(404);

      // 3. Cache miss -> 202 GENERATING (deduplicates documentIds)
      const gen1 = await request(app)
        .post("/api/v1/quizzes/generate")
        .set(authA)
        .send({ subjectId, documentIds: [docId, docId], questionCount: 2, difficulty: "medium" });
      expect(gen1.status).toBe(202);
      expect(gen1.body.cacheHit).toBe(false);
      expect(gen1.body.quiz.status).toBe("GENERATING");
      expect(gen1.body.quiz.documentIds).toEqual([docId]);
      const quizId = gen1.body.quiz.id as string;
      queuedQuizIds.push(quizId);

      // User B cannot view User A's quiz
      expect((await request(app).get(`/api/v1/quizzes/${quizId}`).set(authB)).status).toBe(404);

      // 4. Process job with failing primary -> fallback succeeds + maps grounded sources
      const failingGenerator: QuizGenerator = {
        provider: "gemini",
        async generateQuiz() {
          throw new Error("Simulated transient primary model failure");
        },
      };
      const fakeJob = {
        id: quizId,
        attemptsMade: 0,
        opts: { attempts: 2 },
        data: {
          quizSetId: quizId,
          userId: regA.body.user.id,
          documentIds: [docId],
          questionCount: 2,
          difficulty: "medium",
          requestId: "req-test-m3",
        },
      } as Job<GenerateQuizJobData>;

      await processQuizJob(fakeJob, {
        attempts: [
          { generator: failingGenerator, model: "gemini-2.5-flash-lite" },
          { generator: new FakeQuizGenerator(), model: "fake-quiz-v1" },
        ],
      });

      // Re-running job is idempotent (does not duplicate questions)
      await processQuizJob(fakeJob, {
        attempts: [{ generator: new FakeQuizGenerator(), model: "fake-quiz-v1" }],
      });

      const quizDetail = await request(app).get(`/api/v1/quizzes/${quizId}`).set(authA);
      expect(quizDetail.status).toBe(200);
      expect(quizDetail.body.quiz.status).toBe("READY");
      expect(quizDetail.body.questions).toHaveLength(2);
      expect(quizDetail.body.questions[0].correctIndex).toBeUndefined();
      expect(quizDetail.body.questions[0].hasSource).toBe(true);

      // 5. Cache hit on identical request -> 200 cacheHit: true
      const gen2 = await request(app)
        .post("/api/v1/quizzes/generate")
        .set(authA)
        .send({ subjectId, documentIds: [docId], questionCount: 2, difficulty: "medium" });
      expect(gen2.status).toBe(200);
      expect(gen2.body.cacheHit).toBe(true);
      expect(gen2.body.quiz.id).toBe(quizId);

      // 6. Mode 1: REVIEW_AFTER_SUBMIT must NOT leak correctIndex/isCorrect/explanation/sources before complete
      const attemptReview = await request(app)
        .post(`/api/v1/quizzes/${quizId}/attempts`)
        .set(authA)
        .send({ mode: "REVIEW_AFTER_SUBMIT" });
      expect(attemptReview.status).toBe(201);
      const reviewAttemptId = attemptReview.body.attempt.id as string;
      const q0Id = attemptReview.body.questions[0].id as string;
      const q1Id = attemptReview.body.questions[1].id as string;

      // Get ground truth from DB to deliberately answer q0 wrong and q1 right
      const dbQuestions = await prisma.quizQuestion.findMany({ where: { quizSetId: quizId } });
      const dbQ0 = dbQuestions.find((q) => q.id === q0Id)!;
      const dbQ1 = dbQuestions.find((q) => q.id === q1Id)!;
      const wrongIdx0 = (dbQ0.correctIndex + 1) % 4;

      const ansReview0 = await request(app)
        .post(`/api/v1/attempts/${reviewAttemptId}/answers`)
        .set(authA)
        .send({ questionId: q0Id, selectedIndex: wrongIdx0 });
      expect(ansReview0.status).toBe(200);
      expect(ansReview0.body.recorded).toBe(true);
      expect(ansReview0.body.isCorrect).toBeUndefined();
      expect(ansReview0.body.correctIndex).toBeUndefined();
      expect(ansReview0.body.explanation).toBeUndefined();
      expect(ansReview0.body.sources).toBeUndefined();

      // In REVIEW_AFTER_SUBMIT mode, changing selection before complete updates the answer cleanly
      const updatedAns = await request(app)
        .post(`/api/v1/attempts/${reviewAttemptId}/answers`)
        .set(authA)
        .send({ questionId: q0Id, selectedIndex: dbQ0.correctIndex });
      expect(updatedAns.status).toBe(200);
      expect(updatedAns.body.alreadyAnswered).toBe(true);
      expect(updatedAns.body.selectedIndex).toBe(dbQ0.correctIndex);

      // Change back to wrongIdx0 so subsequent assertions verify Leitner Box 1 creation
      const revertedAns = await request(app)
        .post(`/api/v1/attempts/${reviewAttemptId}/answers`)
        .set(authA)
        .send({ questionId: q0Id, selectedIndex: wrongIdx0 });
      expect(revertedAns.status).toBe(200);
      expect(revertedAns.body.selectedIndex).toBe(wrongIdx0);

      await request(app)
        .post(`/api/v1/attempts/${reviewAttemptId}/answers`)
        .set(authA)
        .send({ questionId: q1Id, selectedIndex: dbQ1.correctIndex });

      // Complete attempt twice -> idempotent score & single Leitner Box 1 card (wrongCount === 1)
      const complete1 = await request(app).post(`/api/v1/attempts/${reviewAttemptId}/complete`).set(authA);
      const complete2 = await request(app).post(`/api/v1/attempts/${reviewAttemptId}/complete`).set(authA);
      expect(complete1.status).toBe(200);
      expect(complete2.status).toBe(200);
      expect(complete1.body.attempt.score).toBe(1);
      expect(complete1.body.review).toHaveLength(2);
      expect(complete1.body.review[0].sources[0]).toMatchObject({
        documentId: docId,
        documentName: "chuong-tcp.pdf",
        pageNumber: 1,
      });

      const leitnerCard = await prisma.reviewCard.findUnique({
        where: { userId_questionId: { userId: regA.body.user.id, questionId: q0Id } },
      });
      expect(leitnerCard).toBeTruthy();
      expect(leitnerCard!.box).toBe(1);
      expect(leitnerCard!.wrongCount).toBe(1);

      // 7. Mode 2: IMMEDIATE returns isCorrect/correctIndex/explanation/sources right away
      const attemptImm = await request(app)
        .post(`/api/v1/quizzes/${quizId}/attempts`)
        .set(authA)
        .send({ mode: "IMMEDIATE" });
      expect(attemptImm.status).toBe(201);
      const immAttemptId = attemptImm.body.attempt.id as string;

      const ansImm = await request(app)
        .post(`/api/v1/attempts/${immAttemptId}/answers`)
        .set(authA)
        .send({ questionId: q1Id, selectedIndex: dbQ1.correctIndex });
      expect(ansImm.status).toBe(200);
      expect(ansImm.body.isCorrect).toBe(true);
      expect(ansImm.body.correctIndex).toBe(dbQ1.correctIndex);
      expect(ansImm.body.explanation).toBeTruthy();
      expect(ansImm.body.sources).toHaveLength(1);

      // 8. Telemetry source-opened + Flag question + Cache invalidation
      const srcEvent = await request(app)
        .post("/api/v1/telemetry/source-opened")
        .set(authA)
        .send({ questionId: q0Id, documentId: docId, pageNumber: 1, attemptId: reviewAttemptId, hadBbox: true });
      expect(srcEvent.status).toBe(201);

      const flag1 = await request(app)
        .post(`/api/v1/questions/${q0Id}/flags`)
        .set(authA)
        .send({ reasonCode: "WRONG_SOURCE", note: "Kiểm tra flag" });
      expect(flag1.status).toBe(201);
      expect(flag1.body.questionStatus).toBe("UNDER_REVIEW");

      // Duplicate flag -> 409
      const flag2 = await request(app)
        .post(`/api/v1/questions/${q0Id}/flags`)
        .set(authA)
        .send({ reasonCode: "UNCLEAR" });
      expect(flag2.status).toBe(409);

      // Because a question is now UNDER_REVIEW, next generate must be a cache MISS (202)
      const gen3 = await request(app)
        .post("/api/v1/quizzes/generate")
        .set(authA)
        .send({ subjectId, documentIds: [docId], questionCount: 2, difficulty: "medium" });
      expect(gen3.status).toBe(202);
      expect(gen3.body.cacheHit).toBe(false);
      queuedQuizIds.push(gen3.body.quiz.id as string);

      // Metrics endpoint aggregates rates accurately
      const metricsRes = await request(app).get("/api/v1/telemetry/metrics").set(authA);
      expect(metricsRes.status).toBe(200);
      expect(metricsRes.body.metrics.sourceOpenRate.numerator).toBe(1);
      expect(metricsRes.body.metrics.flagRate.numerator).toBe(1);
      expect(metricsRes.body.metrics.cacheReuseRate.numerator).toBe(1);
    } finally {
      for (const id of queuedQuizIds) {
        await (await quizQueue.getJob(id))?.remove();
      }
      await prisma.user.deleteMany({ where: { email: { in: [emailA, emailB] } } });
    }
  }, 60_000);
});
