import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, describe, expect, it, vi } from "vitest";
import { HeadObjectCommand, DeleteObjectsCommand, GetObjectCommand } from "@aws-sdk/client-s3";

const fake = vi.hoisted(() => ({ send: vi.fn(), add: vi.fn(), parse: vi.fn() }));
vi.mock("../../src/config/storage.js", () => ({ s3Client: { send: fake.send }, s3PublicClient: { config: {} } }));
vi.mock("@aws-sdk/s3-request-presigner", () => ({ getSignedUrl: async () => "http://localhost/signed" }));
vi.mock("../../src/queues/queues.js", () => ({ documentQueue: { add: fake.add }, quizQueue: {}, DOCUMENT_QUEUE_NAME: "process-document", QUIZ_QUEUE_NAME: "generate-quiz" }));
vi.mock("../../src/integrations/docling.client.js", () => ({ callDoclingParse: fake.parse }));

import { createApp } from "../../src/app.js";
import { prisma } from "../../src/config/prisma.js";
import { processDocumentJob } from "../../src/modules/documents/documents.worker.js";
import type { Job } from "bullmq";
import { UnrecoverableError } from "bullmq";
import type { ProcessDocumentJobData } from "../../src/queues/queues.js";

const run = process.env.RUN_BACKEND_DB_TEST === "1";
const app = createApp();
afterAll(async () => { if (run) await prisma.$disconnect(); });

describe.skipIf(!run)("document API with real PostgreSQL", () => {
  it("creates, verifies, queues once, isolates ownership and deletes storage", async () => {
    const emails = [`m2-a-${randomUUID()}@example.com`, `m2-b-${randomUUID()}@example.com`];
    let failDelete = true;
    fake.add.mockResolvedValue({ id: "job-1" });
    fake.send.mockImplementation(async (command: unknown) => {
      if (command instanceof HeadObjectCommand) return { ContentLength: 1024, ContentType: "application/pdf" };
      if (command instanceof DeleteObjectsCommand) {
        if (failDelete) { failDelete = false; return { Errors: [{ Key: "source.pdf", Code: "InternalError" }] }; }
        return { Errors: [] };
      }
      return {};
    });
    try {
      const a = await request(app).post("/api/v1/auth/register").send({ email: emails[0], password: "password123" });
      const b = await request(app).post("/api/v1/auth/register").send({ email: emails[1], password: "password123" });
      const authA = { Authorization: `Bearer ${a.body.accessToken}` };
      const authB = { Authorization: `Bearer ${b.body.accessToken}` };
      const s = await request(app).post("/api/v1/subjects").set(authA).send({ name: "M2" });
      const created = await request(app).post("/api/v1/documents").set(authA).send({ subjectId: s.body.subject.id, originalFilename: "lecture.pdf", mimeType: "application/pdf", sizeBytes: 1024 });
      expect(created.status).toBe(201);
      expect(created.body.uploadHeaders["Content-Type"]).toBe("application/pdf");
      const id = created.body.document.id;
      expect((await request(app).get(`/api/v1/documents/${id}`).set(authB)).status).toBe(404);
      expect((await request(app).post(`/api/v1/documents/${id}/process`).set(authB)).status).toBe(404);
      expect((await request(app).get(`/api/v1/documents/${id}/status`).set(authB)).status).toBe(404);
      expect((await request(app).get(`/api/v1/documents/${id}/pages/1`).set(authB)).status).toBe(404);
      const first = await request(app).post(`/api/v1/documents/${id}/process`).set(authA);
      expect(first.status).toBe(202);
      expect(first.body.queued).toBe(true);
      const second = await request(app).post(`/api/v1/documents/${id}/process`).set(authA);
      expect(second.body.queued).toBe(false);
      expect(fake.add).toHaveBeenCalledTimes(1);
      expect((await request(app).delete(`/api/v1/documents/${id}`).set(authA)).status).toBe(409);
      await prisma.document.update({ where: { id }, data: { status: "READY" } });
      expect((await request(app).delete(`/api/v1/documents/${id}`).set(authB)).status).toBe(404);
      expect((await request(app).delete(`/api/v1/documents/${id}`).set(authA)).status).toBe(503);
      expect(await prisma.document.count({ where: { id } })).toBe(1);
      expect((await request(app).delete(`/api/v1/documents/${id}`).set(authA)).status).toBe(204);
      expect(await prisma.document.count({ where: { id } })).toBe(0);
    } finally {
      await prisma.user.deleteMany({ where: { email: { in: emails } } });
    }
  });

  it("persists Docling pages, skippedPages and bbox, then handles retry and final failure", async () => {
    const email = `m2-worker-${randomUUID()}@example.com`;
    fake.add.mockResolvedValue({ id: "job-worker" });
    fake.send.mockImplementation(async (command: unknown) => command instanceof GetObjectCommand
      ? { Body: { transformToByteArray: async () => Buffer.from("%PDF-1.4\nfixture") } }
      : { ContentLength: 1024, ContentType: "application/pdf", Errors: [] });
    try {
      const registered = await request(app).post("/api/v1/auth/register").send({ email, password: "password123" });
      const userId = registered.body.user.id as string;
      const auth = { Authorization: `Bearer ${registered.body.accessToken}` };
      const subject = await request(app).post("/api/v1/subjects").set(auth).send({ name: "Worker" });
      const created = await request(app).post("/api/v1/documents").set(auth).send({ subjectId: subject.body.subject.id, originalFilename: "lecture.pdf", mimeType: "application/pdf", sizeBytes: 1024 });
      const id = created.body.document.id as string;
      await request(app).post(`/api/v1/documents/${id}/process`).set(auth);
      const storageKey = (await prisma.document.findUniqueOrThrow({ where: { id } })).storageKey;
      const job = { id: "job-worker", data: { documentId: id, userId, storageKey }, attemptsMade: 0, opts: { attempts: 3 } } as Job<ProcessDocumentJobData>;
      fake.parse.mockImplementationOnce(async (payload: { preview_prefix: string }) => ({
        document_id: id, page_count: 2, skipped_pages: [{ page_number: 2, reason: "LOW_TEXT_CONTENT" }], pages: [
          { page_number: 1, width: 1200, height: 1600, image_storage_key: `${payload.preview_prefix}/page-0001.webp`, text_char_count: 100, is_skipped: false, skip_reason: null, chunks: [{ chunk_index: 0, element_type: "paragraph", content: "Meaningful text", bbox: { x: 0.1, y: 0.2, width: 0.3, height: 0.1 }, content_hash: "a".repeat(64) }] },
          { page_number: 2, width: 1200, height: 1600, image_storage_key: `${payload.preview_prefix}/page-0002.webp`, text_char_count: 0, is_skipped: true, skip_reason: "LOW_TEXT_CONTENT", chunks: [] },
        ],
      }));
      await processDocumentJob(job);
      const status = await request(app).get(`/api/v1/documents/${id}/status`).set(auth);
      expect(status.body.document.status).toBe("READY");
      expect((await prisma.document.findUniqueOrThrow({ where: { id } })).sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(status.body.document.skippedPages).toEqual([{ page_number: 2, reason: "LOW_TEXT_CONTENT" }]);
      expect(await prisma.documentPage.count({ where: { documentId: id } })).toBe(2);
      const chunk = await prisma.documentChunk.findFirstOrThrow({ where: { documentId: id } });
      expect(chunk.bbox).toEqual({ x: 0.1, y: 0.2, width: 0.3, height: 0.1 });
      const page = await request(app).get(`/api/v1/documents/${id}/pages/1`).set(auth);
      expect(page.body.page.nextPageNumber).toBe(2);
      await processDocumentJob(job);
      expect(await prisma.documentPage.count({ where: { documentId: id } })).toBe(2);

      await prisma.document.update({ where: { id }, data: { status: "QUEUED" } });
      fake.parse.mockRejectedValueOnce(new Error("transient"));
      await expect(processDocumentJob(job)).rejects.toThrow("transient");
      expect((await prisma.document.findUniqueOrThrow({ where: { id } })).status).toBe("QUEUED");
      fake.parse.mockRejectedValueOnce(new Error("permanent"));
      await expect(processDocumentJob({ ...job, attemptsMade: 2 } as Job<ProcessDocumentJobData>)).rejects.toThrow("permanent");
      expect((await prisma.document.findUniqueOrThrow({ where: { id } })).status).toBe("FAILED_PARSING");
      await prisma.document.update({ where: { id }, data: { status: "QUEUED" } });
      fake.parse.mockRejectedValueOnce(new UnrecoverableError("invalid PDF"));
      await expect(processDocumentJob(job)).rejects.toThrow("invalid PDF");
      expect((await prisma.document.findUniqueOrThrow({ where: { id } })).status).toBe("FAILED_PARSING");
    } finally {
      await prisma.user.deleteMany({ where: { email } });
    }
  });

  it("rejects mismatched uploaded PDF and restores state when queue is unavailable", async () => {
    const email = `m2-failure-${randomUUID()}@example.com`;
    try {
      const registered = await request(app).post("/api/v1/auth/register").send({ email, password: "password123" });
      const auth = { Authorization: `Bearer ${registered.body.accessToken}` };
      const subject = await request(app).post("/api/v1/subjects").set(auth).send({ name: "Failures" });
      const created = await request(app).post("/api/v1/documents").set(auth).send({ subjectId: subject.body.subject.id, originalFilename: "test.pdf", mimeType: "application/pdf", sizeBytes: 1024 });
      const id = created.body.document.id as string;
      fake.send.mockResolvedValue({ ContentLength: 10, ContentType: "application/pdf" });
      const invalid = await request(app).post(`/api/v1/documents/${id}/process`).set(auth);
      expect(invalid.status).toBe(400);
      expect(invalid.body.error.code).toBe("INVALID_PDF_OBJECT");
      fake.send.mockResolvedValue({ ContentLength: 1024, ContentType: "application/pdf" });
      fake.add.mockRejectedValueOnce(new Error("redis unavailable"));
      const unavailable = await request(app).post(`/api/v1/documents/${id}/process`).set(auth);
      expect(unavailable.status).toBe(503);
      expect((await prisma.document.findUniqueOrThrow({ where: { id } })).status).toBe("UPLOADED");
      expect(await prisma.processingJob.count({ where: { documentId: id } })).toBe(0);
    } finally {
      await prisma.user.deleteMany({ where: { email } });
    }
  });
});
