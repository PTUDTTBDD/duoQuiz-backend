import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import request from "supertest";
import { DeleteObjectCommand } from "@aws-sdk/client-s3";
import { afterAll, describe, expect, it } from "vitest";

const run = process.env.RUN_BACKEND_DOCLING_TEST === "1";
if (run) process.env.S3_PUBLIC_ENDPOINT = "http://localhost:9000";

const { createApp } = await import("../../src/app.js");
const { prisma } = await import("../../src/config/prisma.js");
const { s3Client } = await import("../../src/config/storage.js");
const { env } = await import("../../src/config/env.js");
const { documentQueue } = await import("../../src/queues/queues.js");
const { processDocumentJob } = await import("../../src/modules/documents/documents.worker.js");
const app = createApp();

afterAll(async () => { if (run) await prisma.$disconnect(); });

describe.skipIf(!run)("full PDF parsing through real Docling, MinIO, Redis and PostgreSQL", () => {
  it("processes a two-page PDF, skips the empty page, stores chunks and serves WebP", async () => {
    const email = `m2-docling-${randomUUID()}@example.com`;
    let documentId: string | undefined;
    let storageKey: string | undefined;
    let pageKeys: string[] = [];
    try {
      const registered = await request(app).post("/api/v1/auth/register").send({ email, password: "password123" });
      expect(registered.status).toBe(201);
      const auth = { Authorization: `Bearer ${registered.body.accessToken}` };
      const subject = await request(app).post("/api/v1/subjects").set(auth).send({ name: "Docling E2E" });
      const bytes = await readFile(resolve("tests/fixtures/m2/valid-two-pages.pdf"));
      const created = await request(app).post("/api/v1/documents").set(auth).send({ subjectId: subject.body.subject.id, originalFilename: "valid-two-pages.pdf", mimeType: "application/pdf", sizeBytes: bytes.length });
      expect(created.status).toBe(201);
      documentId = created.body.document.id;
      storageKey = (await prisma.document.findUniqueOrThrow({ where: { id: documentId } })).storageKey;
      expect((await fetch(created.body.uploadUrl, { method: "PUT", headers: created.body.uploadHeaders, body: bytes })).status).toBe(200);
      expect((await request(app).post(`/api/v1/documents/${documentId}/process`).set(auth)).status).toBe(202);
      const job = await documentQueue.getJob(documentId);
      expect(job).toBeTruthy();
      await processDocumentJob(job!);
      const status = await request(app).get(`/api/v1/documents/${documentId}/status`).set(auth);
      expect(status.status).toBe(200);
      expect(status.body.document.status).toBe("READY");
      expect(status.body.document.pageCount).toBe(2);
      expect(status.body.document.skippedPages).toEqual([{ page_number: 2, reason: "LOW_TEXT_CONTENT" }]);
      const pages = await prisma.documentPage.findMany({ where: { documentId }, include: { chunks: true }, orderBy: { pageNumber: "asc" } });
      expect(pages).toHaveLength(2);
      expect(pages[0].chunks.length).toBeGreaterThan(0);
      expect(pages[1].isSkipped).toBe(true);
      pageKeys = pages.map((page) => page.imageStorageKey);
      const page = await request(app).get(`/api/v1/documents/${documentId}/pages/1`).set(auth);
      expect(page.status).toBe(200);
      const image = await fetch(page.body.page.imageUrl);
      expect(image.status).toBe(200);
      expect(image.headers.get("content-type")).toContain("image/webp");
      const header = Buffer.from(await image.arrayBuffer()).subarray(0, 4).toString("ascii");
      expect(header).toBe("RIFF");
      expect((await request(app).delete(`/api/v1/documents/${documentId}`).set(auth)).status).toBe(204);
    } finally {
      if (documentId) await (await documentQueue.getJob(documentId))?.remove();
      if (storageKey) await s3Client.send(new DeleteObjectCommand({ Bucket: env.S3_BUCKET, Key: storageKey }));
      for (const key of pageKeys) await s3Client.send(new DeleteObjectCommand({ Bucket: env.S3_BUCKET, Key: key }));
      await prisma.user.deleteMany({ where: { email } });
      await documentQueue.close();
    }
  }, 600_000);
});
