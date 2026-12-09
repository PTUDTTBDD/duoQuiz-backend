import { randomUUID } from "node:crypto";
import type { Job } from "bullmq";
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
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

describe.skipIf(!run)("M5 End-to-End Flow, Security Audit, Telemetry KPIs & CRUD p95", () => {
  it("enforces JWT on every private endpoint and passes full M1->M4 journey + 10 KPIs + p95 < 500ms", async () => {
    const fakeUuid = randomUUID();
    // 1. Security audit: all private routes reject unauthenticated requests with 401
    const unauthChecks = await Promise.all([
      request(app).get("/api/v1/users/me"),
      request(app).patch("/api/v1/users/me").send({ reminderEnabled: false }),
      request(app).get("/api/v1/subjects"),
      request(app).get("/api/v1/documents"),
      request(app).post("/api/v1/quizzes/generate").send({ subjectId: fakeUuid, documentIds: [fakeUuid] }),
      request(app).get(`/api/v1/quizzes/${fakeUuid}`),
      request(app).post(`/api/v1/quizzes/${fakeUuid}/attempts`).send({ mode: "IMMEDIATE" }),
      request(app).post(`/api/v1/attempts/${fakeUuid}/answers`).send({ questionId: fakeUuid, selectedIndex: 0 }),
      request(app).post(`/api/v1/attempts/${fakeUuid}/complete`),
      request(app).get("/api/v1/reviews/due"),
      request(app).post(`/api/v1/reviews/${fakeUuid}/answer`).send({ selectedIndex: 0 }),
      request(app).post(`/api/v1/questions/${fakeUuid}/flags`).send({ reasonCode: "OTHER" }),
      request(app).post("/api/v1/telemetry/source-opened").send({ questionId: fakeUuid, documentId: fakeUuid, pageNumber: 1 }),
      request(app).get("/api/v1/telemetry/metrics"),
    ]);
    for (const res of unauthChecks) {
      expect(res.status).toBe(401);
      expect(res.body.error.requestId).toBeTruthy();
    }

    const email = `m5-e2e-${randomUUID()}@example.com`;
    let createdQuizId: string | undefined;

    try {
      // 2. Full journey: Register -> Subject -> READY PDF -> Quiz -> 2 Attempts -> Source Open -> Flag -> Leitner Recovery
      const reg = await request(app).post("/api/v1/auth/register").send({ email, password: "password123", fullName: "M5 Tester" });
      expect(reg.status).toBe(201);
      const auth = { Authorization: `Bearer ${reg.body.accessToken}` };
      const userId = reg.body.user.id as string;

      const subj = await request(app).post("/api/v1/subjects").set(auth).send({ name: "Kiến trúc máy tính" });
      const subjectId = subj.body.subject.id as string;

      const docId = randomUUID();
      await prisma.document.create({
        data: {
          id: docId,
          userId,
          subjectId,
          originalFilename: "cpu-pipeline.pdf",
          storageKey: `users/${userId}/documents/${docId}/source.pdf`,
          mimeType: "application/pdf",
          sizeBytes: 8192,
          sha256: "e".repeat(64),
          pageCount: 2,
          skippedPages: [{ page_number: 2, reason: "LOW_TEXT_CONTENT" }],
          status: "READY",
          processedAt: new Date(),
          pages: {
            create: [
              {
                pageNumber: 1,
                width: 1440,
                height: 1920,
                imageStorageKey: `users/${userId}/documents/${docId}/pages/page-1.webp`,
                textCharCount: 260,
                isSkipped: false,
                chunks: {
                  create: [
                    {
                      documentId: docId,
                      chunkIndex: 0,
                      elementType: "paragraph",
                      content: "Pipeline 5 tầng RISC gồm IF, ID, EX, MEM, WB giúp tăng thông lượng lệnh.",
                      bbox: { x: 0.1, y: 0.15, width: 0.8, height: 0.2 },
                      contentHash: "5".repeat(64),
                    },
                  ],
                },
              },
              {
                pageNumber: 2,
                width: 1440,
                height: 1920,
                imageStorageKey: `users/${userId}/documents/${docId}/pages/page-2.webp`,
                textCharCount: 5,
                isSkipped: true,
                skipReason: "LOW_TEXT_CONTENT",
              },
            ],
          },
        },
      });

      // Generate quiz (202) and process via worker
      const gen = await request(app)
        .post("/api/v1/quizzes/generate")
        .set(auth)
        .send({ subjectId, documentIds: [docId], questionCount: 2 });
      expect(gen.status).toBe(202);
      createdQuizId = gen.body.quiz.id as string;

      await processQuizJob(
        {
          id: createdQuizId,
          attemptsMade: 0,
          opts: { attempts: 2 },
          data: {
            quizSetId: createdQuizId,
            userId,
            documentIds: [docId],
            questionCount: 2,
            difficulty: "mixed",
            requestId: "req-m5-e2e",
          },
        } as Job<GenerateQuizJobData>,
        { attempts: [{ generator: new FakeQuizGenerator(), model: "fake-quiz-v1" }] },
      );

      // Cache hit check
      const genHit = await request(app)
        .post("/api/v1/quizzes/generate")
        .set(auth)
        .send({ subjectId, documentIds: [docId], questionCount: 2 });
      expect(genHit.status).toBe(200);
      expect(genHit.body.cacheHit).toBe(true);

      // Attempt in REVIEW_AFTER_SUBMIT mode: answer Q0 wrong, Q1 right
      const att = await request(app)
        .post(`/api/v1/quizzes/${createdQuizId}/attempts`)
        .set(auth)
        .send({ mode: "REVIEW_AFTER_SUBMIT" });
      const attemptId = att.body.attempt.id as string;
      const dbQs = await prisma.quizQuestion.findMany({ where: { quizSetId: createdQuizId } });
      const wrongQ = dbQs[0];
      const rightQ = dbQs[1];

      await request(app)
        .post(`/api/v1/attempts/${attemptId}/answers`)
        .set(auth)
        .send({ questionId: wrongQ.id, selectedIndex: (wrongQ.correctIndex + 1) % 4 });
      await request(app)
        .post(`/api/v1/attempts/${attemptId}/answers`)
        .set(auth)
        .send({ questionId: rightQ.id, selectedIndex: rightQ.correctIndex });
      const completed = await request(app).post(`/api/v1/attempts/${attemptId}/complete`).set(auth);
      expect(completed.body.attempt.score).toBe(1);

      // Record source open & flag the rightQ
      await request(app)
        .post("/api/v1/telemetry/source-opened")
        .set(auth)
        .send({ questionId: wrongQ.id, documentId: docId, pageNumber: 1, attemptId, hadBbox: true });
      await request(app)
        .post(`/api/v1/questions/${rightQ.id}/flags`)
        .set(auth)
        .send({ reasonCode: "UNCLEAR", note: "M5 check" });

      // Fast-forward wrongQ review card to due, answer correctly -> wrong-to-right recovery = 1/1
      await prisma.reviewCard.update({
        where: { userId_questionId: { userId, questionId: wrongQ.id } },
        data: { nextReviewAt: new Date(Date.now() - 60_000) },
      });
      const revAns = await request(app)
        .post(`/api/v1/reviews/${wrongQ.id}/answer`)
        .set(auth)
        .send({ selectedIndex: wrongQ.correctIndex });
      expect(revAns.status).toBe(200);
      expect(revAns.body.newBox).toBe(2);

      // 3. Verify all 10 M5 KPIs + hypothesis checks
      const metricsRes = await request(app).get("/api/v1/telemetry/metrics").set(auth);
      expect(metricsRes.status).toBe(200);
      const m = metricsRes.body.metrics;
      expect(m.uploadToReadyRate).toEqual({ value: 1, numerator: 1, denominator: 1 });
      expect(m.skippedPagesRatio).toEqual({ value: 0.5, numerator: 1, denominator: 2 });
      expect(m.quizCompletionRate).toEqual({ value: 1, numerator: 1, denominator: 1 });
      expect(m.sourceOpenRate).toEqual({ value: 0.3333, numerator: 1, denominator: 3 });
      expect(m.flagRate).toEqual({ value: 0.5, numerator: 1, denominator: 2 });
      expect(m.wrongToRightRecovery).toEqual({ value: 1, numerator: 1, denominator: 1 });
      expect(m.weeklyActiveReviewDays.numerator).toBe(1);
      expect(m.reminderOptOutRate).toEqual({ value: 0, numerator: 0, denominator: 1 });
      expect(m.cacheReuseRate).toEqual({ value: 0.5, numerator: 1, denominator: 2 });
      expect(m.hypothesisChecks.sourceOpenTargetMet).toBe(true);
      expect(m.hypothesisChecks.flagRateStatus).toBe("STOP_AND_FIX_PIPELINE");

      // 4. Performance check: measure 20 CRUD calls -> p95 must be < 500ms
      const durations: number[] = [];
      const endpoints = [
        "/api/v1/users/me",
        "/api/v1/subjects",
        "/api/v1/documents",
        "/api/v1/reviews/due",
      ];
      for (let i = 0; i < 20; i += 1) {
        const start = performance.now();
        const r = await request(app).get(endpoints[i % endpoints.length]).set(auth);
        durations.push(performance.now() - start);
        expect(r.status).toBe(200);
      }
      durations.sort((a, b) => a - b);
      const p95 = durations[Math.ceil(durations.length * 0.95) - 1];
      expect(p95).toBeLessThan(500);
    } finally {
      if (createdQuizId) await (await quizQueue.getJob(createdQuizId))?.remove();
      await prisma.user.deleteMany({ where: { email } });
    }
  }, 60_000);
});
