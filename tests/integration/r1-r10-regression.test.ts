import { randomUUID } from "node:crypto";
import { DeleteObjectCommand, HeadObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import type { Job } from "bullmq";
import request from "supertest";
import { afterAll, describe, expect, it, vi } from "vitest";
import { createDocumentSchema } from "../../src/modules/documents/documents.schemas.js";
import type { QuizGenerator } from "../../src/modules/quizzes/llm/quiz.generator.js";
import { FakeQuizGenerator } from "../../src/modules/quizzes/llm/quiz.generator.js";
import type { GenerateQuizJobData, ProcessDocumentJobData } from "../../src/queues/queues.js";

const runDb = process.env.RUN_BACKEND_DB_TEST === "1";
const runS3 = process.env.RUN_BACKEND_S3_TEST === "1";

const mockParse = vi.hoisted(() => vi.fn());
vi.mock("../../src/integrations/docling.client.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, callDoclingParse: mockParse };
});

const { createApp } = await import("../../src/app.js");
const { env } = await import("../../src/config/env.js");
const { prisma } = await import("../../src/config/prisma.js");
const { s3Client } = await import("../../src/config/storage.js");
const { documentQueue, quizQueue } = await import("../../src/queues/queues.js");
const { reconcileStuckJobs } = await import("../../src/queues/reconcile.js");
const { cleanupOrphanUploadedObjects, DELETING_MARKER } = await import("../../src/modules/documents/documents.service.js");
const { processDocumentJob } = await import("../../src/modules/documents/documents.worker.js");
const { processQuizJob } = await import("../../src/modules/quizzes/quizzes.worker.js");
const app = createApp();

afterAll(async () => {
  if (runDb || runS3) {
    await Promise.all([documentQueue.close(), quizQueue.close()]);
    await prisma.$disconnect();
  }
});

describe("R10: case-insensitive PDF filename regex matches between Zod runtime and OpenAPI contract", () => {
  it("accepts and rejects the exact same filenames in Zod and OpenAPI JSON Schema pattern", async () => {
    const res = await request(app).get("/api/v1/openapi.json");
    expect(res.status).toBe(200);
    const pattern: string =
      res.body.paths["/api/v1/documents"].post.requestBody.content["application/json"].schema.properties
        .originalFilename.pattern;
    const contractRegex = new RegExp(pattern);
    const validUuid = randomUUID();

    const cases: Array<[string, boolean]> = [
      ["slide.pdf", true],
      ["SLIDE.PDF", true],
      ["Mixed.PdF", true],
      ["notes.txt", false],
      ["slide.pdf.exe", false],
      ["pdf", false],
    ];

    for (const [filename, expected] of cases) {
      const zodOk = createDocumentSchema.safeParse({
        subjectId: validUuid,
        originalFilename: filename,
        mimeType: "application/pdf",
        sizeBytes: 1024,
      }).success;
      const contractOk = contractRegex.test(filename);
      expect(zodOk).toBe(expected);
      expect(contractOk).toBe(expected);
    }
  });
});

describe.skipIf(!(runDb && runS3))("R1 & R2 on real MinIO + PostgreSQL: per-run S3 isolation, immutable snapshot, orphan cleanup", () => {
  it("R1 & R2: losing document worker never deletes winner WebP images, snapshot resists source overwrite, and orphan PUT is swept", async () => {
    const email = `r1-r2-${randomUUID()}@example.com`;
    const orphanDocId = randomUUID();
    const orphanUserId = randomUUID();
    const orphanKey = `users/${orphanUserId}/documents/${orphanDocId}/source.pdf`;
    let docId: string | undefined;
    let userId: string | undefined;

    try {
      const reg = await request(app).post("/api/v1/auth/register").send({ email, password: "password123" });
      userId = reg.body.user.id as string;
      const auth = { Authorization: `Bearer ${reg.body.accessToken}` };
      const subj = await request(app).post("/api/v1/subjects").set(auth).send({ name: "R1-R2" });

      const originalPdf = Buffer.from("%PDF-1.4\nORIGINAL_SNAPSHOT_CONTENT_A");
      const created = await request(app).post("/api/v1/documents").set(auth).send({
        subjectId: subj.body.subject.id,
        originalFilename: "SNAPSHOT.PDF",
        mimeType: "application/pdf",
        sizeBytes: originalPdf.length,
      });
      expect(created.status).toBe(201);
      docId = created.body.document.id as string;
      const storageKey = `users/${userId}/documents/${docId}/source.pdf`;

      // Upload original A directly to MinIO
      await s3Client.send(
        new PutObjectCommand({ Bucket: env.S3_BUCKET, Key: storageKey, Body: originalPdf, ContentType: "application/pdf" }),
      );

      // Call /process -> creates immutable snapshotKey
      const proc = await request(app).post(`/api/v1/documents/${docId}/process`).set(auth);
      expect(proc.status).toBe(202);
      const dbJob = await prisma.processingJob.findFirstOrThrow({ where: { documentId: docId } });
      expect(dbJob.snapshotKey).toContain("/snapshots/");

      // R2: Overwrite source.pdf on MinIO AFTER /process with different content B of same length!
      const overwrittenPdf = Buffer.from("%PDF-1.4\nMUTATED_CLIENT_CONTENT____B");
      expect(overwrittenPdf.length).toBe(originalPdf.length);
      await s3Client.send(
        new PutObjectCommand({ Bucket: env.S3_BUCKET, Key: storageKey, Body: overwrittenPdf, ContentType: "application/pdf" }),
      );

      // R1: Run TWO concurrent workers; both upload WebP to their own isolated runPrefix on real MinIO.
      // Worker 1 finishes first (winner); Worker 2 finishes later (loser) and triggers cleanupRunPrefix.
      let callCount = 0;
      const seenPrefixes: string[] = [];
      const seenStorageKeys: string[] = [];
      mockParse.mockImplementation(async (payload: { document_id: string; storage_key: string; preview_prefix: string }) => {
        const myCall = ++callCount;
        seenPrefixes.push(payload.preview_prefix);
        seenStorageKeys.push(payload.storage_key);
        const key = `${payload.preview_prefix}/page-0001.webp`;
        await s3Client.send(
          new PutObjectCommand({ Bucket: env.S3_BUCKET, Key: key, Body: Buffer.from(`RIFF-run-${myCall}`), ContentType: "image/webp" }),
        );
        if (myCall === 2) {
          await new Promise((r) => setTimeout(r, 150));
        }
        return {
          document_id: payload.document_id,
          page_count: 1,
          skipped_pages: [],
          pages: [
            {
              page_number: 1,
              width: 800,
              height: 600,
              image_storage_key: key,
              text_char_count: 100,
              is_skipped: false,
              skip_reason: null,
              chunks: [{ chunk_index: 0, element_type: "paragraph", content: "Snapshot text", bbox: { x: 0.1, y: 0.1, width: 0.5, height: 0.1 }, content_hash: "a".repeat(64) }],
            },
          ],
        };
      });

      const workerJob = {
        id: docId,
        attemptsMade: 0,
        opts: { attempts: 3 },
        data: { documentId: docId, userId, storageKey, snapshotKey: dbJob.snapshotKey!, expectedEtag: dbJob.expectedEtag ?? undefined },
      } as Job<ProcessDocumentJobData>;

      await Promise.all([processDocumentJob(workerJob), processDocumentJob(workerJob)]);

      // Both runs read from the immutable snapshotKey (NOT mutated source.pdf) and used distinct prefixes
      expect(seenStorageKeys[0]).toBe(dbJob.snapshotKey);
      expect(seenPrefixes[0]).not.toBe(seenPrefixes[1]);

      // Winner's published image MUST STILL EXIST on MinIO; loser's image MUST be deleted!
      const publishedPage = await prisma.documentPage.findFirstOrThrow({ where: { documentId: docId } });
      await expect(
        s3Client.send(new HeadObjectCommand({ Bucket: env.S3_BUCKET, Key: publishedPage.imageStorageKey })),
      ).resolves.toBeTruthy();

      const loserPrefix = seenPrefixes.find((p) => !publishedPage.imageStorageKey.startsWith(`${p}/`))!;
      await expect(
        s3Client.send(new HeadObjectCommand({ Bucket: env.S3_BUCKET, Key: `${loserPrefix}/page-0001.webp` })),
      ).rejects.toThrow();

      // R2: Orphan PUT-after-DELETE sweeper deletes source.pdf that has no Document row in DB
      await s3Client.send(
        new PutObjectCommand({ Bucket: env.S3_BUCKET, Key: orphanKey, Body: Buffer.from("%PDF-1.4\nORPHAN"), ContentType: "application/pdf" }),
      );
      const swept = await cleanupOrphanUploadedObjects(new Date(Date.now() + 10_000), 0);
      expect(swept).toBeGreaterThanOrEqual(1);
      await expect(s3Client.send(new HeadObjectCommand({ Bucket: env.S3_BUCKET, Key: orphanKey }))).rejects.toThrow();

      // Clean up test document via DELETE API
      const del = await request(app).delete(`/api/v1/documents/${docId}`).set(auth);
      expect(del.status).toBe(204);
    } finally {
      if (docId) await (await documentQueue.getJob(docId))?.remove().catch(() => undefined);
      await s3Client.send(new DeleteObjectCommand({ Bucket: env.S3_BUCKET, Key: orphanKey })).catch(() => undefined);
      await prisma.user.deleteMany({ where: { email } });
    }
  }, 60_000);
});

describe.skipIf(!runDb)("R4, R5, R6, R7, R8, R9 on real PostgreSQL + Redis", () => {
  it("verifies R4 (no 202 on Redis fail), R5 (usage survives publish failure), R6 (block DELETING docs), R7 (reminderOptedOutAt), R8 (verified Leitner source-open), R9 (coalesced cacheReuseRate)", async () => {
    const email = `r4-r9-${randomUUID()}@example.com`;
    const quizIds: string[] = [];

    try {
      const reg = await request(app).post("/api/v1/auth/register").send({ email, password: "password123" });
      const userId = reg.body.user.id as string;
      const auth = { Authorization: `Bearer ${reg.body.accessToken}` };

      // R7: Opt out on day 2, edit profile on day 15 -> reminderOptOutRate MUST remain 1/1
      const optOutRes = await request(app).patch("/api/v1/users/me").set(auth).send({ reminderEnabled: false });
      expect(optOutRes.status).toBe(200);
      const day0 = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000);
      const day2 = new Date(day0.getTime() + 2 * 24 * 60 * 60 * 1000);
      await prisma.user.update({ where: { id: userId }, data: { createdAt: day0, reminderOptedOutAt: day2 } });
      // Edit fullName today (day 15 -> User.updatedAt becomes day 15, reminderOptedOutAt stays day 2!)
      await request(app).patch("/api/v1/users/me").set(auth).send({ fullName: "Updated On Day 15" });
      const mOptOut = await request(app).get("/api/v1/telemetry/metrics").set(auth);
      expect(mOptOut.body.metrics.reminderOptOutRate).toEqual({ value: 1, numerator: 1, denominator: 1 });
      // Re-enabling reminders clears reminderOptedOutAt -> 0/1
      await request(app).patch("/api/v1/users/me").set(auth).send({ reminderEnabled: true });
      const mOptIn = await request(app).get("/api/v1/telemetry/metrics").set(auth);
      expect(mOptIn.body.metrics.reminderOptOutRate).toEqual({ value: 0, numerator: 0, denominator: 1 });

      // Seed subject + READY document
      const subj = await request(app).post("/api/v1/subjects").set(auth).send({ name: "R4-R9 Subject" });
      const subjectId = subj.body.subject.id as string;
      const docId = randomUUID();
      await prisma.document.create({
        data: {
          id: docId,
          userId,
          subjectId,
          originalFilename: "lecture.pdf",
          storageKey: `users/${userId}/documents/${docId}/source.pdf`,
          mimeType: "application/pdf",
          sizeBytes: 2048,
          sha256: "7".repeat(64),
          pageCount: 1,
          status: "READY",
          processedAt: new Date(),
          pages: {
            create: {
              pageNumber: 1,
              width: 1000,
              height: 1400,
              imageStorageKey: `users/${userId}/documents/${docId}/pages/run0/page-0001.webp`,
              textCharCount: 150,
              isSkipped: false,
              chunks: {
                create: {
                  documentId: docId,
                  chunkIndex: 0,
                  elementType: "paragraph",
                  content: "ACID transactions guarantee atomicity, consistency, isolation, and durability.",
                  bbox: { x: 0.1, y: 0.1, width: 0.7, height: 0.1 },
                  contentHash: "8".repeat(64),
                },
              },
            },
          },
        },
      });

      // R9: Two concurrent cache-miss requests (1 created + 1 coalesced) -> later 1 cache hit => cacheReuseRate = 1/3
      const [g1, g2] = await Promise.all([
        request(app).post("/api/v1/quizzes/generate").set(auth).send({ subjectId, documentIds: [docId], questionCount: 2, difficulty: "hard" }),
        request(app).post("/api/v1/quizzes/generate").set(auth).send({ subjectId, documentIds: [docId], questionCount: 2, difficulty: "hard" }),
      ]);
      expect(g1.status).toBe(202);
      expect(g2.status).toBe(202);
      expect(g1.body.quiz.id).toBe(g2.body.quiz.id);
      const quizId = g1.body.quiz.id as string;
      quizIds.push(quizId);

      // R3: Verify difficulty="hard" was persisted on QuizSet
      const dbQuiz = await prisma.quizSet.findUniqueOrThrow({ where: { id: quizId } });
      expect(dbQuiz.difficulty).toBe("hard");
      expect(dbQuiz.coalescedRequestCount).toBe(1);

      // R4: If Redis lookup fails on an in-flight quiz, API MUST return 503 (never 202!)
      const getJobSpy = vi.spyOn(quizQueue, "getJob").mockRejectedValueOnce(new Error("Redis ECONNREFUSED"));
      const r4Res = await request(app)
        .post("/api/v1/quizzes/generate")
        .set(auth)
        .send({ subjectId, documentIds: [docId], questionCount: 2, difficulty: "hard" });
      getJobSpy.mockRestore();
      expect(r4Res.status).toBe(503);
      expect(r4Res.body.error.code).toBe("QUEUE_UNAVAILABLE");

      // Publish quiz using FakeQuizGenerator
      const job: Job<GenerateQuizJobData> = {
        id: quizId,
        attemptsMade: 0,
        opts: { attempts: 2 },
        data: { quizSetId: quizId, userId, documentIds: [docId], questionCount: 2, difficulty: "hard" },
      } as Job<GenerateQuizJobData>;
      await processQuizJob(job, { attempts: [{ generator: new FakeQuizGenerator(), model: "fake-quiz-v1" }] });

      // 3rd request hits cache -> total HTTP requests = 1 created + 1 coalesced + 1 cacheHit = 3 => 1/3
      const g3 = await request(app)
        .post("/api/v1/quizzes/generate")
        .set(auth)
        .send({ subjectId, documentIds: [docId], questionCount: 2, difficulty: "hard" });
      expect(g3.status).toBe(200);
      expect(g3.body.cacheHit).toBe(true);

      const mR9 = await request(app).get("/api/v1/telemetry/metrics").set(auth);
      expect(mR9.body.metrics.cacheReuseRate).toEqual({ value: 0.3333, numerator: 1, denominator: 3 });

      // R8: Source-open without attemptId rejected when no Leitner review event exists!
      const qs = await prisma.quizQuestion.findMany({ where: { quizSetId: quizId } });
      const badLeitnerOpen = await request(app)
        .post("/api/v1/telemetry/source-opened")
        .set(auth)
        .send({ questionId: qs[0].id, documentId: docId, pageNumber: 1 });
      expect(badLeitnerOpen.status).toBe(400);
      expect(badLeitnerOpen.body.error.code).toBe("INVALID_TELEMETRY_CONTEXT");

      // Create Leitner card + 2 review events across two periods, open source on event 1 twice -> 1/2 (unified unit!)
      await prisma.reviewCard.create({
        data: { userId, questionId: qs[0].id, box: 1, intervalDays: 1, wrongCount: 1, correctStreak: 0, nextReviewAt: new Date(Date.now() - 60_000) },
      });
      const rev1 = await request(app).post(`/api/v1/reviews/${qs[0].id}/answer`).set(auth).send({ selectedIndex: qs[0].correctIndex });
      expect(rev1.status).toBe(200);
      expect(rev1.body.reviewEventId).toBeTruthy();

      await prisma.reviewCard.update({ where: { userId_questionId: { userId, questionId: qs[0].id } }, data: { nextReviewAt: new Date(Date.now() - 60_000) } });
      const rev2 = await request(app).post(`/api/v1/reviews/${qs[0].id}/answer`).set(auth).send({ selectedIndex: qs[0].correctIndex });
      expect(rev2.status).toBe(200);

      // Open source twice on rev1 (deduped to 1), none on rev2 -> numerator=1, denominator=2
      const open1 = await request(app)
        .post("/api/v1/telemetry/source-opened")
        .set(auth)
        .send({ questionId: qs[0].id, documentId: docId, pageNumber: 1, reviewEventId: rev1.body.reviewEventId });
      const open1Dup = await request(app)
        .post("/api/v1/telemetry/source-opened")
        .set(auth)
        .send({ questionId: qs[0].id, documentId: docId, pageNumber: 1, reviewEventId: rev1.body.reviewEventId });
      expect(open1.status).toBe(201);
      expect(open1Dup.status).toBe(201);

      const mR8 = await request(app).get("/api/v1/telemetry/metrics").set(auth);
      expect(mR8.body.metrics.sourceOpenRate).toEqual({ value: 0.5, numerator: 1, denominator: 2 });

      // R5: LLM usage MUST survive when quiz publish transaction fails/rolls back (real Postgres!)
      const rollbackQuiz = await prisma.quizSet.create({
        data: {
          userId,
          subjectId,
          title: "Rollback Usage Test",
          questionCount: 1,
          difficulty: "easy",
          documentSetHash: "1".repeat(64),
          cacheKey: "2".repeat(64),
          status: "GENERATING",
          promptVersion: "quiz-v1",
          documents: { create: { documentId: docId } },
        },
      });
      const paidGenerator: QuizGenerator = {
        provider: "gemini",
        async generateQuiz(input) {
          const fakeRes = await new FakeQuizGenerator().generateQuiz(input);
          return { ...fakeRes, provider: "gemini", model: "gemini-3.5-flash-lite", inputTokens: 3000, outputTokens: 500 };
        },
      };
      // Force publish transaction failure after usage commit by mocking prisma.$transaction once on the publish call
      const origTx = prisma.$transaction.bind(prisma);
      let txCount = 0;
      const txSpy = vi.spyOn(prisma, "$transaction").mockImplementation(((arg: unknown, opts?: unknown) => {
        txCount += 1;
        if (txCount === 2) {
          return Promise.reject(new Error("Simulated DB publish rollback"));
        }
        return (origTx as (a: unknown, o?: unknown) => unknown)(arg, opts);
      }) as typeof prisma.$transaction);

      const rbJob = {
        id: rollbackQuiz.id,
        attemptsMade: 1,
        opts: { attempts: 2 },
        data: { quizSetId: rollbackQuiz.id, userId, documentIds: [docId], questionCount: 1, difficulty: "easy" },
      } as Job<GenerateQuizJobData>;
      await expect(processQuizJob(rbJob, { attempts: [{ generator: paidGenerator, model: "gemini-3.5-flash-lite" }] })).rejects.toThrow("Simulated DB publish rollback");
      txSpy.mockRestore();

      const rbRuns = await prisma.llmGenerationRun.findMany({
        where: { quizSetId: rollbackQuiz.id },
        include: { usageEvents: true },
      });
      expect(rbRuns).toHaveLength(1);
      expect(rbRuns[0].status).toBe("FAILED");
      expect(rbRuns[0].usageEvents).toHaveLength(1);
      expect(rbRuns[0].usageEvents[0].inputTokens).toBe(3000);
      expect(Number(rbRuns[0].usageEvents[0].estimatedCostUsd)).toBeGreaterThan(0);

      // R6: Document marked DELETING must be rejected by /quizzes/generate and NOT served from cache!
      await prisma.document.update({ where: { id: docId }, data: { errorCode: DELETING_MARKER } });
      const genDeleting = await request(app)
        .post("/api/v1/quizzes/generate")
        .set(auth)
        .send({ subjectId, documentIds: [docId], questionCount: 2, difficulty: "hard" });
      expect(genDeleting.status).toBe(404);

      // R3: Reconcile stuck jobs preserves ProcessingJob.createdAt age + snapshotKey/ETag & QuizSet.difficulty
      const oldDocId = randomUUID();
      const recQuizId = randomUUID();
      const tenDaysAgo = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
      const threeMinAgo = new Date(Date.now() - 3 * 60 * 1000);
      const snapKey = `users/${userId}/documents/${oldDocId}/snapshots/snap1.pdf`;

      await prisma.document.create({
        data: {
          id: oldDocId,
          userId,
          subjectId,
          originalFilename: "old-doc.pdf",
          storageKey: `users/${userId}/documents/${oldDocId}/source.pdf`,
          mimeType: "application/pdf",
          sizeBytes: 1024,
          status: "QUEUED",
          createdAt: tenDaysAgo,
          processingJobs: {
            create: {
              status: "QUEUED",
              expectedEtag: '"etag-r3-123"',
              snapshotKey: snapKey,
              createdAt: threeMinAgo,
            },
          },
        },
      });

      // Reset docId to READY (clear DELETING) for stuck quiz recovery test
      await prisma.document.update({ where: { id: docId }, data: { errorCode: null } });
      await prisma.quizSet.create({
        data: {
          id: recQuizId,
          userId,
          subjectId,
          title: "Stuck Hard Quiz",
          questionCount: 2,
          difficulty: "hard",
          documentSetHash: "a".repeat(64),
          cacheKey: "b".repeat(64),
          status: "GENERATING",
          promptVersion: "quiz-v1",
          createdAt: threeMinAgo,
          documents: { create: { documentId: docId } },
        },
      });
      quizIds.push(recQuizId);

      await reconcileStuckJobs(new Date());

      // Document created 10 days ago but queued 3 min ago MUST be re-enqueued (NOT marked FAILED_PARSING!)
      const recoveredDoc = await prisma.document.findUniqueOrThrow({ where: { id: oldDocId } });
      expect(recoveredDoc.status).toBe("QUEUED");
      const recoveredDocJob = await documentQueue.getJob(oldDocId);
      expect(recoveredDocJob?.data.snapshotKey).toBe(snapKey);
      expect(recoveredDocJob?.data.expectedEtag).toBe('"etag-r3-123"');
      await recoveredDocJob?.remove().catch(() => undefined);

      // Quiz created 3 min ago with difficulty="hard" MUST be re-enqueued with difficulty="hard" (NOT "mixed"!)
      const recoveredQuizJob = await quizQueue.getJob(recQuizId);
      expect(recoveredQuizJob?.data.difficulty).toBe("hard");
    } finally {
      for (const id of quizIds) {
        await (await quizQueue.getJob(id))?.remove().catch(() => undefined);
      }
      await prisma.user.deleteMany({ where: { email } });
    }
  }, 60_000);
});
