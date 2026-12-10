import { randomUUID } from "node:crypto";
import { CopyObjectCommand, DeleteObjectCommand, DeleteObjectsCommand, HeadObjectCommand, ListObjectsV2Command, PutObjectCommand } from "@aws-sdk/client-s3";
import type { Job } from "bullmq";
import request from "supertest";
import { afterAll, describe, expect, it, vi } from "vitest";
import { FakeQuizGenerator } from "../../src/modules/quizzes/llm/quiz.generator.js";
import type { GenerateQuizJobData } from "../../src/queues/queues.js";

const runDb = process.env.RUN_BACKEND_DB_TEST === "1";
const runS3 = process.env.RUN_BACKEND_S3_TEST === "1";

const { createApp } = await import("../../src/app.js");
const { env } = await import("../../src/config/env.js");
const { prisma } = await import("../../src/config/prisma.js");
const { s3Client } = await import("../../src/config/storage.js");
const { documentQueue, quizQueue } = await import("../../src/queues/queues.js");
const { reconcileStuckJobs } = await import("../../src/queues/reconcile.js");
const { cleanupOrphanUploadedObjects, DELETING_MARKER } = await import("../../src/modules/documents/documents.service.js");
const { processQuizJob } = await import("../../src/modules/quizzes/quizzes.worker.js");
const app = createApp();

afterAll(async () => {
  if (runDb || runS3) {
    await Promise.all([documentQueue.close(), quizQueue.close()]);
    await prisma.$disconnect();
  }
});

describe.skipIf(!(runDb && runS3))("S1 on real MinIO + PostgreSQL: snapshot cleanup on reserve failure & crash sweeper", () => {
  it("S1: deletes snapshot immediately if reserve fails, sweeps crashed orphan snapshots, and preserves active job snapshots", async () => {
    const email = `s1-${randomUUID()}@example.com`;
    const activeDocId = randomUUID();
    const orphanSnapDocId = randomUUID();
    const activeSnapKey = `users/${randomUUID()}/documents/${activeDocId}/snapshots/active-job.pdf`;
    const orphanSnapKey = `users/${randomUUID()}/documents/${orphanSnapDocId}/snapshots/crashed-orphan.pdf`;
    let docId: string | undefined;
    let userId: string | undefined;

    try {
      const reg = await request(app).post("/api/v1/auth/register").send({ email, password: "password123" });
      userId = reg.body.user.id as string;
      const auth = { Authorization: `Bearer ${reg.body.accessToken}` };
      const subj = await request(app).post("/api/v1/subjects").set(auth).send({ name: "S1 Snapshots" });
      const subjectId = subj.body.subject.id as string;

      // Case 1: Copy succeeds, then reserve transaction throws (simulate DB DELETING race or failure) -> snapshot deleted!
      const pdfBytes = Buffer.from("%PDF-1.4\nS1_RESERVE_FAILURE_TEST");
      const created = await request(app).post("/api/v1/documents").set(auth).send({
        subjectId,
        originalFilename: "s1-test.pdf",
        mimeType: "application/pdf",
        sizeBytes: pdfBytes.length,
      });
      docId = created.body.document.id as string;
      const storageKey = `users/${userId}/documents/${docId}/source.pdf`;
      await s3Client.send(
        new PutObjectCommand({ Bucket: env.S3_BUCKET, Key: storageKey, Body: pdfBytes, ContentType: "application/pdf" }),
      );

      // Deterministic interleaving: spy on s3Client.send to wait for real CopyObjectCommand completion
      // BEFORE releasing the FOR UPDATE lock that marks the document DELETING!
      let releaseLock!: () => void;
      const lockHeld = new Promise<void>((resolve) => {
        releaseLock = resolve;
      });
      let lockAcquired!: () => void;
      const waitForLock = new Promise<void>((resolve) => {
        lockAcquired = resolve;
      });
      let copyFinished!: () => void;
      const waitForCopy = new Promise<void>((resolve) => {
        copyFinished = resolve;
      });
      let copiedSnapshotKey: string | undefined;
      let deletedSnapshotCount = 0;

      const origSend = s3Client.send.bind(s3Client);
      const sendSpy = vi.spyOn(s3Client, "send").mockImplementation((async (cmd: unknown) => {
        const res = await origSend(cmd as never);
        if (cmd instanceof CopyObjectCommand) {
          copiedSnapshotKey = cmd.input.Key;
          copyFinished();
        } else if (cmd instanceof DeleteObjectsCommand && copiedSnapshotKey) {
          if ((cmd.input.Delete?.Objects ?? []).some((o) => o.Key === copiedSnapshotKey)) {
            deletedSnapshotCount += 1;
          }
        }
        return res;
      }) as typeof s3Client.send);

      const txPromise = prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM documents WHERE id = ${docId}::uuid FOR UPDATE`;
        lockAcquired();
        await lockHeld;
        await tx.document.update({ where: { id: docId }, data: { errorCode: DELETING_MARKER } });
      });

      await waitForLock;
      // Calling .then(...) eagerly starts the Supertest HTTP request immediately (Supertest is lazy until awaited/then'd)
      const procPromise = request(app)
        .post(`/api/v1/documents/${docId}/process`)
        .set(auth)
        .then((res) => res);

      // Wait until CopyObjectCommand genuinely finishes on real MinIO, then mark DELETING & release lock
      await waitForCopy;
      releaseLock();

      const [, procRes] = await Promise.all([txPromise, procPromise]);
      sendSpy.mockRestore();

      expect(copiedSnapshotKey).toContain("/snapshots/");
      expect(procRes.status).toBe(409);
      expect(procRes.body.error.code).toBe("DOCUMENT_DELETING");
      expect(deletedSnapshotCount).toBe(1);

      // Verify ZERO orphan snapshots remain under this document's snapshots/ prefix!
      const listed = await s3Client.send(
        new ListObjectsV2Command({ Bucket: env.S3_BUCKET, Prefix: `users/${userId}/documents/${docId}/snapshots/` }),
      );
      expect(listed.Contents ?? []).toHaveLength(0);

      // Case 2: Sweeper deletes untracked crashed snapshot while preserving active QUEUED job snapshot!
      await prisma.document.create({
        data: {
          id: activeDocId,
          userId,
          subjectId,
          originalFilename: "active-queued.pdf",
          storageKey: `users/${userId}/documents/${activeDocId}/source.pdf`,
          mimeType: "application/pdf",
          sizeBytes: 100,
          status: "QUEUED",
          processingJobs: { create: { status: "QUEUED", snapshotKey: activeSnapKey } },
        },
      });

      await s3Client.send(new PutObjectCommand({ Bucket: env.S3_BUCKET, Key: activeSnapKey, Body: pdfBytes, ContentType: "application/pdf" }));
      await s3Client.send(new PutObjectCommand({ Bucket: env.S3_BUCKET, Key: orphanSnapKey, Body: pdfBytes, ContentType: "application/pdf" }));

      const swept = await cleanupOrphanUploadedObjects(new Date(Date.now() + 10_000), 0);
      expect(swept).toBeGreaterThanOrEqual(1);

      // Active snapshot MUST still exist; crashed orphan snapshot MUST be gone!
      await expect(s3Client.send(new HeadObjectCommand({ Bucket: env.S3_BUCKET, Key: activeSnapKey }))).resolves.toBeTruthy();
      await expect(s3Client.send(new HeadObjectCommand({ Bucket: env.S3_BUCKET, Key: orphanSnapKey }))).rejects.toThrow();
    } finally {
      if (docId && userId) {
        await s3Client.send(new DeleteObjectCommand({ Bucket: env.S3_BUCKET, Key: `users/${userId}/documents/${docId}/source.pdf` })).catch(() => undefined);
      }
      await s3Client.send(new DeleteObjectCommand({ Bucket: env.S3_BUCKET, Key: activeSnapKey })).catch(() => undefined);
      await s3Client.send(new DeleteObjectCommand({ Bucket: env.S3_BUCKET, Key: orphanSnapKey })).catch(() => undefined);
      await prisma.user.deleteMany({ where: { email } });
    }
  }, 60_000);
});

describe.skipIf(!runDb)("S2 on real PostgreSQL: coordinated document FOR UPDATE lock between Quiz Publish and DELETE", () => {
  it("S2: serializes multi-document quiz publish with DELETE without deadlock and never publishes from DELETING source", async () => {
    const email = `s2-${randomUUID()}@example.com`;
    try {
      const reg = await request(app).post("/api/v1/auth/register").send({ email, password: "password123" });
      const userId = reg.body.user.id as string;
      const auth = { Authorization: `Bearer ${reg.body.accessToken}` };
      const subj = await request(app).post("/api/v1/subjects").set(auth).send({ name: "S2 Locking" });
      const subjectId = subj.body.subject.id as string;

      const doc1Id = randomUUID();
      const doc2Id = randomUUID();

      for (const [id, name] of [
        [doc1Id, "doc1.pdf"],
        [doc2Id, "doc2.pdf"],
      ] as const) {
        await prisma.document.create({
          data: {
            id,
            userId,
            subjectId,
            originalFilename: name,
            storageKey: `users/${userId}/documents/${id}/source.pdf`,
            mimeType: "application/pdf",
            sizeBytes: 1024,
            sha256: id.replace(/-/g, "").padEnd(64, "a"),
            pageCount: 1,
            status: "READY",
            processedAt: new Date(),
            pages: {
              create: {
                pageNumber: 1,
                width: 800,
                height: 600,
                imageStorageKey: `users/${userId}/documents/${id}/pages/r0/page-0001.webp`,
                textCharCount: 120,
                isSkipped: false,
                chunks: {
                  create: {
                    documentId: id,
                    chunkIndex: 0,
                    elementType: "paragraph",
                    content: `Content of ${name} for S2 locking verification.`,
                    bbox: { x: 0.1, y: 0.1, width: 0.5, height: 0.1 },
                    contentHash: "c".repeat(64),
                  },
                },
              },
            },
          },
        });
      }

      const quiz = await prisma.quizSet.create({
        data: {
          userId,
          subjectId,
          title: "S2 Multi-doc Quiz",
          questionCount: 2,
          difficulty: "medium",
          documentSetHash: "d".repeat(64),
          cacheKey: "e".repeat(64),
          status: "GENERATING",
          promptVersion: "quiz-v1",
          documents: { create: [{ documentId: doc1Id }, { documentId: doc2Id }] },
        },
      });

      // Controlled interleaving on real PostgreSQL:
      // Hold FOR UPDATE lock on doc2 (simulating DELETE marking doc2 DELETING after worker passed initial chunk read),
      // let processQuizJob block on the coordinated `SELECT ... FROM documents ORDER BY id ASC FOR UPDATE` lock,
      // then commit DELETING and release lock -> worker MUST observe DELETING and transition quiz to FAILED_LLM!
      let releaseDeleteTx!: () => void;
      const holdDeleteTx = new Promise<void>((resolve) => {
        releaseDeleteTx = resolve;
      });
      let deleteLockReady!: () => void;
      const waitDeleteLock = new Promise<void>((resolve) => {
        deleteLockReady = resolve;
      });

      const deleteTx = prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM documents WHERE id = ${doc2Id}::uuid FOR UPDATE`;
        deleteLockReady();
        await holdDeleteTx;
        await tx.document.update({ where: { id: doc2Id }, data: { errorCode: DELETING_MARKER } });
      });

      const job: Job<GenerateQuizJobData> = {
        id: quiz.id,
        attemptsMade: 0,
        opts: { attempts: 2 },
        data: { quizSetId: quiz.id, userId, documentIds: [doc2Id, doc1Id], questionCount: 2, difficulty: "medium" },
      } as Job<GenerateQuizJobData>;

      // Generator waits until DELETE holds doc2 lock (ensuring worker already passed initial chunk read!)
      const coordinatedGen = new FakeQuizGenerator();
      const origGen = coordinatedGen.generateQuiz.bind(coordinatedGen);
      coordinatedGen.generateQuiz = async (input) => {
        const res = await origGen(input);
        await waitDeleteLock;
        // Release DELETE 150ms after worker starts its publish transaction so worker genuinely blocks on FOR UPDATE
        setTimeout(() => releaseDeleteTx(), 150);
        return res;
      };

      await Promise.all([
        deleteTx,
        processQuizJob(job, { attempts: [{ generator: coordinatedGen, model: "fake-quiz-v1" }] }),
      ]);

      // Because DELETE won the document lock first, quiz MUST be FAILED_LLM with 0 published questions!
      const finalQuiz = await prisma.quizSet.findUniqueOrThrow({
        where: { id: quiz.id },
        include: { questions: true },
      });
      expect(finalQuiz.status).toBe("FAILED_LLM");
      expect(finalQuiz.questions).toHaveLength(0);
    } finally {
      await prisma.user.deleteMany({ where: { email } });
    }
  }, 60_000);

  it("P2-1 & P2-2: enqueue rollback preserves concurrently recovered job/snapshot, and reconcile skips jobs when getState() errors", async () => {
    const email = `p2-fixes-${randomUUID()}@example.com`;
    let docId: string | undefined;
    let userId: string | undefined;
    let snapshotKey: string | undefined;

    try {
      const reg = await request(app).post("/api/v1/auth/register").send({ email, password: "password123" });
      userId = reg.body.user.id as string;
      const auth = { Authorization: `Bearer ${reg.body.accessToken}` };
      const subj = await request(app).post("/api/v1/subjects").set(auth).send({ name: "P2 Fixes" });
      const subjectId = subj.body.subject.id as string;

      // P2-1: Request A reserves doc & starts enqueue; concurrent real Request B recovers & enqueues;
      // Request A's add() then fails (and even if getJob returns undefined, FOR UPDATE + bullmqJobId guard
      // MUST preserve ProcessingJob, QUEUED status, and MinIO snapshot).
      const pdfBytes = Buffer.from("%PDF-1.4\nP2_ROLLBACK_PRESERVE_TEST");
      const created = await request(app).post("/api/v1/documents").set(auth).send({
        subjectId,
        originalFilename: "p2-test.pdf",
        mimeType: "application/pdf",
        sizeBytes: pdfBytes.length,
      });
      docId = created.body.document.id as string;
      const storageKey = `users/${userId}/documents/${docId}/source.pdf`;
      await s3Client.send(
        new PutObjectCommand({ Bucket: env.S3_BUCKET, Key: storageKey, Body: pdfBytes, ContentType: "application/pdf" }),
      );

      let resBStatus: number | undefined;
      const getJobSpy = vi.spyOn(documentQueue, "getJob").mockResolvedValue(undefined);
      const addSpy = vi
        .spyOn(documentQueue, "add")
        .mockImplementationOnce(async () => {
          // Request A's enqueue is in-flight; invoke real Request B recovery endpoint concurrently
          const pj = await prisma.processingJob.findFirstOrThrow({ where: { documentId: docId } });
          snapshotKey = pj.snapshotKey ?? undefined;
          const resB = await request(app).post(`/api/v1/documents/${docId}/process`).set(auth);
          resBStatus = resB.status;
          throw new Error("Simulated Request A timeout after Request B recovered");
        })
        .mockResolvedValueOnce({ id: docId } as never);

      const resA = await request(app).post(`/api/v1/documents/${docId}/process`).set(auth);
      addSpy.mockRestore();
      getJobSpy.mockRestore();
      expect(resBStatus).toBe(202);
      expect(resA.status).toBe(503);

      // Verify Document stayed QUEUED, ProcessingJob still exists with bullmqJobId, and snapshot still exists on MinIO!
      const docAfter = await prisma.document.findUniqueOrThrow({ where: { id: docId } });
      expect(docAfter.status).toBe("QUEUED");
      const pjAfter = await prisma.processingJob.findFirst({ where: { documentId: docId } });
      expect(pjAfter?.bullmqJobId).toBe(docId);
      expect(snapshotKey).toBeTruthy();
      if (runS3 && snapshotKey) {
        await expect(s3Client.send(new HeadObjectCommand({ Bucket: env.S3_BUCKET, Key: snapshotKey }))).resolves.toBeTruthy();
      }

      // P2-2: Reconciler skips jobs older than 15m when Redis getState() fails instead of marking FAILED
      const oldTime = new Date(Date.now() - 20 * 60 * 1000);
      await prisma.processingJob.update({ where: { id: pjAfter!.id }, data: { createdAt: oldTime } });
      const oldQuiz = await prisma.quizSet.create({
        data: {
          userId,
          subjectId,
          title: "Old Running Quiz",
          questionCount: 2,
          difficulty: "medium",
          documentSetHash: "f".repeat(64),
          cacheKey: "0".repeat(64),
          status: "GENERATING",
          promptVersion: "quiz-v1",
          createdAt: oldTime,
          documents: { create: { documentId: docId } },
        },
      });

      const brokenStateJob = { getState: () => Promise.reject(new Error("Redis timeout")) };
      const docGetSpy = vi.spyOn(documentQueue, "getJob").mockResolvedValue(brokenStateJob as never);
      const quizGetSpy = vi.spyOn(quizQueue, "getJob").mockResolvedValue(brokenStateJob as never);

      await reconcileStuckJobs(new Date());

      docGetSpy.mockRestore();
      quizGetSpy.mockRestore();

      expect((await prisma.document.findUniqueOrThrow({ where: { id: docId } })).status).toBe("QUEUED");
      expect((await prisma.quizSet.findUniqueOrThrow({ where: { id: oldQuiz.id } })).status).toBe("GENERATING");
    } finally {
      if (docId && userId) {
        await s3Client.send(new DeleteObjectCommand({ Bucket: env.S3_BUCKET, Key: `users/${userId}/documents/${docId}/source.pdf` })).catch(() => undefined);
      }
      if (snapshotKey) {
        await s3Client.send(new DeleteObjectCommand({ Bucket: env.S3_BUCKET, Key: snapshotKey })).catch(() => undefined);
      }
      await prisma.user.deleteMany({ where: { email } });
    }
  }, 60_000);

  it("P2-1b: preserves QUEUED/ProcessingJob/snapshot (and Quiz GENERATING) when add() drops response AND getJob() throws Redis error", async () => {
    const email = `p2-unknown-redis-${randomUUID()}@example.com`;
    let docId: string | undefined;
    let userId: string | undefined;
    let snapshotKey: string | undefined;

    try {
      const reg = await request(app).post("/api/v1/auth/register").send({ email, password: "password123" });
      userId = reg.body.user.id as string;
      const auth = { Authorization: `Bearer ${reg.body.accessToken}` };
      const subj = await request(app).post("/api/v1/subjects").set(auth).send({ name: "P2 Unknown Redis" });
      const subjectId = subj.body.subject.id as string;

      // 1) Document enqueue: Redis actually accepts the job, client drops response (add throws), and getJob() also throws
      const pdfBytes = Buffer.from("%PDF-1.4\nP2_UNKNOWN_GETJOB_TEST");
      const created = await request(app).post("/api/v1/documents").set(auth).send({
        subjectId,
        originalFilename: "p2-unknown.pdf",
        mimeType: "application/pdf",
        sizeBytes: pdfBytes.length,
      });
      docId = created.body.document.id as string;
      const storageKey = `users/${userId}/documents/${docId}/source.pdf`;
      await s3Client.send(
        new PutObjectCommand({ Bucket: env.S3_BUCKET, Key: storageKey, Body: pdfBytes, ContentType: "application/pdf" }),
      );

      const realAdd = documentQueue.add.bind(documentQueue);
      const addSpy = vi.spyOn(documentQueue, "add").mockImplementationOnce(async (...args) => {
        await realAdd(...args); // Job genuinely persisted in Redis as waiting
        throw new Error("Simulated dropped response after Redis accepted job");
      });
      const getJobSpy = vi.spyOn(documentQueue, "getJob").mockRejectedValueOnce(new Error("Simulated Redis read timeout"));

      const docRes = await request(app).post(`/api/v1/documents/${docId}/process`).set(auth);
      addSpy.mockRestore();
      getJobSpy.mockRestore();
      expect(docRes.status).toBe(503);

      // Verify Redis job exists, DB stayed QUEUED, ProcessingJob & MinIO snapshot are preserved!
      const redisJob = await documentQueue.getJob(docId);
      expect(redisJob).toBeTruthy();
      expect((await prisma.document.findUniqueOrThrow({ where: { id: docId } })).status).toBe("QUEUED");
      const pj = await prisma.processingJob.findFirst({ where: { documentId: docId } });
      expect(pj).toBeTruthy();
      snapshotKey = pj?.snapshotKey ?? undefined;
      expect(snapshotKey).toBeTruthy();
      if (runS3 && snapshotKey) {
        await expect(s3Client.send(new HeadObjectCommand({ Bucket: env.S3_BUCKET, Key: snapshotKey }))).resolves.toBeTruthy();
      }

      // 2) Quiz enqueue: add() throws AND getJob() throws -> QuizSet MUST stay GENERATING (not FAILED_LLM)
      await prisma.document.update({
        where: { id: docId },
        data: {
          status: "READY",
          sha256: docId.replace(/-/g, "").padEnd(64, "9"),
          pageCount: 1,
          processedAt: new Date(),
          pages: {
            create: {
              pageNumber: 1,
              width: 800,
              height: 600,
              imageStorageKey: `users/${userId}/documents/${docId}/pages/r0/page-0001.webp`,
              textCharCount: 100,
              isSkipped: false,
              chunks: {
                create: {
                  documentId: docId,
                  chunkIndex: 0,
                  elementType: "paragraph",
                  content: "Sample text for P2-1b unknown Redis getJob error test.",
                  bbox: { x: 0.1, y: 0.1, width: 0.5, height: 0.1 },
                  contentHash: "a".repeat(64),
                },
              },
            },
          },
        },
      });

      const quizAddSpy = vi.spyOn(quizQueue, "add").mockRejectedValueOnce(new Error("Simulated dropped quiz enqueue"));
      const quizGetSpy = vi.spyOn(quizQueue, "getJob").mockRejectedValueOnce(new Error("Simulated quiz Redis read timeout"));

      const quizRes = await request(app).post("/api/v1/quizzes/generate").set(auth).send({
        subjectId,
        documentIds: [docId],
        questionCount: 2,
        difficulty: "medium",
      });
      quizAddSpy.mockRestore();
      quizGetSpy.mockRestore();
      expect(quizRes.status).toBe(503);

      const createdQuiz = await prisma.quizSet.findFirstOrThrow({ where: { userId, subjectId } });
      expect(createdQuiz.status).toBe("GENERATING");
    } finally {
      if (docId) {
        await documentQueue.getJob(docId).then((j) => j?.remove()).catch(() => undefined);
      }
      if (docId && userId) {
        await s3Client.send(new DeleteObjectCommand({ Bucket: env.S3_BUCKET, Key: `users/${userId}/documents/${docId}/source.pdf` })).catch(() => undefined);
      }
      if (snapshotKey) {
        await s3Client.send(new DeleteObjectCommand({ Bucket: env.S3_BUCKET, Key: snapshotKey })).catch(() => undefined);
      }
      await prisma.user.deleteMany({ where: { email } });
    }
  }, 60_000);
});
