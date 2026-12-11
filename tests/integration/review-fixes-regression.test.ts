import { randomUUID } from "node:crypto";
import type { Job } from "bullmq";
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { env } from "../../src/config/env.js";
import type { QuizGenerator } from "../../src/modules/quizzes/llm/quiz.generator.js";
import { FakeQuizGenerator } from "../../src/modules/quizzes/llm/quiz.generator.js";
import type { GenerateQuizJobData } from "../../src/queues/queues.js";

const run = process.env.RUN_BACKEND_DB_TEST === "1";

const { createApp } = await import("../../src/app.js");
const { prisma } = await import("../../src/config/prisma.js");
const { quizQueue, documentQueue } = await import("../../src/queues/queues.js");
const { processQuizJob } = await import("../../src/modules/quizzes/quizzes.worker.js");
const { createResetToken, hashOtp } = await import("../../src/modules/auth/auth.tokens.js");
const { resetPassword } = await import("../../src/modules/auth/auth.service.js");
const app = createApp();

afterAll(async () => {
  if (run) {
    await Promise.all([quizQueue.close(), documentQueue.close()]);
    await prisma.$disconnect();
  }
});

describe("Review regression checks (M9, M10 — no DB required)", () => {
  it("M9: maps malformed JSON to 400 and oversized body to 413 with real requestId", async () => {
    const badJson = await request(app)
      .post("/api/v1/auth/login")
      .set("Content-Type", "application/json")
      .send('{"email": "broken');
    expect(badJson.status).toBe(400);
    expect(badJson.body.error.code).toBe("INVALID_JSON");
    expect(badJson.body.error.requestId).toMatch(/^req_/);
    expect(badJson.body.error.requestId).not.toBe("req_unknown");

    const huge = await request(app)
      .post("/api/v1/auth/login")
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ email: "a@b.com", password: "x".repeat(1_200_000) }));
    expect(huge.status).toBe(413);
    expect(huge.body.error.code).toBe("PAYLOAD_TOO_LARGE");
    expect(huge.body.error.requestId).toMatch(/^req_/);
    expect(huge.body.error.requestId).not.toBe("req_unknown");
  });

  it("M10: OpenAPI sets requestBody.required=true, .pdf pattern, minProperties, 429/400/503 responses", async () => {
    const res = await request(app).get("/api/v1/openapi.json");
    expect(res.status).toBe(200);
    const paths = res.body.paths;

    expect(paths["/api/v1/auth/register"].post.requestBody.required).toBe(true);
    expect(paths["/api/v1/auth/register"].post.responses["429"]).toBeDefined();
    expect(paths["/api/v1/auth/google"].post.responses["429"]).toBeDefined();
    expect(paths["/api/v1/auth/refresh"].post.responses["429"]).toBeDefined();
    expect(paths["/api/v1/auth/logout"].post.responses["429"]).toBeDefined();
    expect(paths["/api/v1/reviews/due"].get.responses["400"]).toBeDefined();
    expect(paths["/api/v1/documents/{documentId}"].delete.responses["503"]).toBeDefined();
    expect(paths["/api/v1/documents/{documentId}/pages/{pageNumber}"].get.responses["503"]).toBeDefined();
    expect(
      paths["/api/v1/documents"].post.requestBody.content["application/json"].schema.properties.originalFilename.pattern,
    ).toBeTruthy();
    expect(
      paths["/api/v1/users/me"].patch.requestBody.content["application/json"].schema.minProperties,
    ).toBe(1);
    expect(
      paths["/api/v1/subjects/{subjectId}"].patch.requestBody.content["application/json"].schema.minProperties,
    ).toBe(1);
  });
});

describe.skipIf(!run)("Review regression & concurrency checks on real PostgreSQL + Redis (H2, H3, H5, M3, M5, M6, M7, M8)", () => {
  it("H2, H3, M3, M5, M6, M7, M8: enforces locks, coalescing, usage logging, telemetry integrity and reset revocation", async () => {
    const email = `review-fix-${randomUUID()}@example.com`;
    const quizIdsToClean: string[] = [];

    try {
      const reg = await request(app).post("/api/v1/auth/register").send({ email, password: "password123" });
      expect(reg.status).toBe(201);
      const userId = reg.body.user.id as string;
      let auth = { Authorization: `Bearer ${reg.body.accessToken}` };

      // M5: Two verified OTPs -> resetting with second revokes the first token as well
      const now = new Date();
      const otp1 = await prisma.otpCode.create({
        data: { userId, email, purpose: "PASSWORD_RESET", codeHash: hashOtp(email, "111111"), usedAt: now, expiresAt: new Date(now.getTime() + 600_000) },
      });
      const otp2 = await prisma.otpCode.create({
        data: { userId, email, purpose: "PASSWORD_RESET", codeHash: hashOtp(email, "222222"), usedAt: now, expiresAt: new Date(now.getTime() + 600_000) },
      });
      const resetToken1 = createResetToken(userId, otp1.id);
      const resetToken2 = createResetToken(userId, otp2.id);

      await resetPassword(resetToken2, "newPassword123!");
      await expect(resetPassword(resetToken1, "hijackedPassword123!")).rejects.toMatchObject({
        statusCode: 401,
        code: "INVALID_TOKEN",
      });

      // Re-login after password reset
      const relogin = await request(app).post("/api/v1/auth/login").send({ email, password: "newPassword123!" });
      expect(relogin.status).toBe(200);
      auth = { Authorization: `Bearer ${relogin.body.accessToken}` };

      // Seed subject + 1 READY doc + 1 un-uploaded UPLOADED draft (for M6 uploadToReadyRate)
      const subj = await request(app).post("/api/v1/subjects").set(auth).send({ name: "Concurrency" });
      const subjectId = subj.body.subject.id as string;
      const docId = randomUUID();
      const draftDocId = randomUUID();

      await prisma.document.create({
        data: {
          id: docId,
          userId,
          subjectId,
          originalFilename: "real-doc.pdf",
          storageKey: `users/${userId}/documents/${docId}/source.pdf`,
          mimeType: "application/pdf",
          sizeBytes: 4096,
          sha256: "f".repeat(64),
          pageCount: 1,
          status: "READY",
          processedAt: new Date(),
          pages: {
            create: {
              pageNumber: 1,
              width: 1200,
              height: 1600,
              imageStorageKey: `users/${userId}/documents/${docId}/pages/page-1.webp`,
              textCharCount: 200,
              isSkipped: false,
              chunks: {
                create: {
                  documentId: docId,
                  chunkIndex: 0,
                  elementType: "paragraph",
                  content: "PostgreSQL SELECT FOR UPDATE serializes concurrent transactions on the same row.",
                  bbox: { x: 0.1, y: 0.2, width: 0.8, height: 0.1 },
                  contentHash: "9".repeat(64),
                },
              },
            },
          },
        },
      });
      await prisma.document.create({
        data: {
          id: draftDocId,
          userId,
          subjectId,
          originalFilename: "draft-not-uploaded.pdf",
          storageKey: `users/${userId}/documents/${draftDocId}/source.pdf`,
          mimeType: "application/pdf",
          sizeBytes: 1024,
          status: "UPLOADED",
        },
      });

      // M3: Concurrent cache-miss requests coalesce into a SINGLE QuizSet ID
      const [g1, g2] = await Promise.all([
        request(app).post("/api/v1/quizzes/generate").set(auth).send({ subjectId, documentIds: [docId], questionCount: 2, difficulty: "medium" }),
        request(app).post("/api/v1/quizzes/generate").set(auth).send({ subjectId, documentIds: [docId], questionCount: 2, difficulty: "medium" }),
      ]);
      expect(g1.status).toBe(202);
      expect(g2.status).toBe(202);
      expect(g1.body.quiz.id).toBe(g2.body.quiz.id);
      const quizId = g1.body.quiz.id as string;
      quizIdsToClean.push(quizId);

      // M8: Malformed JSON from LLM still records LlmUsageEvent with tokens/cost before fallback succeeds
      const malformedWithUsage: QuizGenerator = {
        provider: "gemini",
        async generateQuiz(input) {
          return {
            provider: "gemini",
            model: input.model,
            rawText: "{broken json output",
            usedChunkIds: new Set(input.chunks.map((c) => c.id)),
            inputTokens: 2000,
            outputTokens: 300,
            cachedTokens: 0,
            usageKnown: true,
            latencyMs: 50,
          };
        },
      };

      const jobData: GenerateQuizJobData = {
        quizSetId: quizId,
        userId,
        documentIds: [docId],
        questionCount: 2,
        difficulty: "medium",
        requestId: "req-m8-h3",
      };
      const fakeJob = { id: quizId, attemptsMade: 0, opts: { attempts: 2 }, data: jobData } as Job<GenerateQuizJobData>;

      // H3: Two concurrent quiz worker executions both passing initial read -> only ONE publishes questions
      const delayedFake: QuizGenerator = {
        provider: "fake",
        async generateQuiz(input) {
          await new Promise((r) => setTimeout(r, 80));
          return new FakeQuizGenerator().generateQuiz(input);
        },
      };

      await Promise.all([
        processQuizJob(fakeJob, {
          attempts: [
            { generator: malformedWithUsage, model: env.LLM_MODEL },
            { generator: new FakeQuizGenerator(), model: "fake-quiz-v1" },
          ],
        }),
        processQuizJob(fakeJob, {
          attempts: [{ generator: delayedFake, model: "fake-quiz-v1" }],
        }),
      ]);

      const runs = await prisma.llmGenerationRun.findMany({
        where: { quizSetId: quizId },
        include: { usageEvents: true },
      });
      const failedRun = runs.find((r) => r.status === "FAILED");
      expect(failedRun).toBeTruthy();
      expect(failedRun!.usageEvents).toHaveLength(1);
      expect(failedRun!.usageEvents[0].inputTokens).toBe(2000);
      expect(Number(failedRun!.usageEvents[0].estimatedCostUsd)).toBeGreaterThan(0);

      const publishedQuestions = await prisma.quizQuestion.findMany({ where: { quizSetId: quizId } });
      expect(publishedQuestions).toHaveLength(2);

      // H2: Concurrent submitAnswer + completeAttempt on same attempt must stay 100% consistent
      const attRes = await request(app).post(`/api/v1/quizzes/${quizId}/attempts`).set(auth).send({ mode: "REVIEW_AFTER_SUBMIT" });
      const attemptId = attRes.body.attempt.id as string;
      const q0 = publishedQuestions[0];

      const [ansRace, compRace] = await Promise.all([
        request(app).post(`/api/v1/attempts/${attemptId}/answers`).set(auth).send({ questionId: q0.id, selectedIndex: q0.correctIndex }),
        request(app).post(`/api/v1/attempts/${attemptId}/complete`).set(auth),
      ]);

      expect(compRace.status).toBe(200);
      if (ansRace.status === 200) {
        // Answer won the lock first -> score MUST include this correct answer (score === 1)
        const afterComp = await request(app).post(`/api/v1/attempts/${attemptId}/complete`).set(auth);
        expect(afterComp.body.attempt.score).toBe(1);
      } else {
        // Complete won the lock first -> answer MUST be rejected with 409 and score === 0
        expect(ansRace.status).toBe(409);
        expect(ansRace.body.error.code).toBe("ATTEMPT_ALREADY_COMPLETED");
        expect(compRace.body.attempt.score).toBe(0);
      }

      // M7: source-opened rejects wrong pageNumber & derives hadBbox strictly from DB
      const badPageOpen = await request(app)
        .post("/api/v1/telemetry/source-opened")
        .set(auth)
        .send({ questionId: q0.id, documentId: docId, pageNumber: 99, attemptId, hadBbox: true });
      expect(badPageOpen.status).toBe(400);
      expect(badPageOpen.body.error.code).toBe("INVALID_SOURCE_REFERENCE");

      const spoofedBboxOpen = await request(app)
        .post("/api/v1/telemetry/source-opened")
        .set(auth)
        .send({ questionId: q0.id, documentId: docId, pageNumber: 1, attemptId, hadBbox: false });
      expect(spoofedBboxOpen.status).toBe(201);
      expect(spoofedBboxOpen.body.event.hadBbox).toBe(true); // server derived from DB bbox!

      // M6: uploadToReadyRate ignores the un-uploaded UPLOADED draft (1/1, not 1/2)
      const metricsRes = await request(app).get("/api/v1/telemetry/metrics").set(auth);
      expect(metricsRes.status).toBe(200);
      expect(metricsRes.body.metrics.uploadToReadyRate).toEqual({ value: 1, numerator: 1, denominator: 1 });
      expect(metricsRes.body.metrics.sourceOpenRate).toEqual({ value: 0.5, numerator: 1, denominator: 2 });
    } finally {
      for (const id of quizIdsToClean) {
        await (await quizQueue.getJob(id))?.remove().catch(() => undefined);
      }
      await prisma.user.deleteMany({ where: { email } });
    }
  }, 60_000);
});
