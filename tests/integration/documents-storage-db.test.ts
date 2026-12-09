import { randomUUID } from "node:crypto";
import request from "supertest";
import { DeleteObjectCommand, HeadObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { afterAll, describe, expect, it } from "vitest";

const run = process.env.RUN_BACKEND_S3_TEST === "1";
if (run) process.env.S3_PUBLIC_ENDPOINT = "http://localhost:9000";

const { createApp } = await import("../../src/app.js");
const { prisma } = await import("../../src/config/prisma.js");
const { s3Client } = await import("../../src/config/storage.js");
const { env } = await import("../../src/config/env.js");
const { documentQueue } = await import("../../src/queues/queues.js");
const app = createApp();

afterAll(async () => { if (run) await prisma.$disconnect(); });

describe.skipIf(!run)("document storage with real MinIO and PostgreSQL", () => {
  it("uploads via presigned PUT, serves signed WebP, and deletes both objects", async () => {
    const email = `m2-storage-${randomUUID()}@example.com`;
    let documentId: string | undefined;
    let storageKey: string | undefined;
    let pageKey: string | undefined;
    let orphanKey: string | undefined;
    try {
      const registered = await request(app).post("/api/v1/auth/register").send({ email, password: "password123" });
      expect(registered.status).toBe(201);
      const auth = { Authorization: `Bearer ${registered.body.accessToken}` };
      const subject = await request(app).post("/api/v1/subjects").set(auth).send({ name: "MinIO" });
      const bytes = Buffer.from("%PDF-1.4\nreal MinIO upload fixture\n");
      const created = await request(app).post("/api/v1/documents").set(auth).send({ subjectId: subject.body.subject.id, originalFilename: "test.pdf", mimeType: "application/pdf", sizeBytes: bytes.length });
      expect(created.status).toBe(201);
      documentId = created.body.document.id;
      storageKey = (await prisma.document.findUniqueOrThrow({ where: { id: documentId } })).storageKey;
      const put = await fetch(created.body.uploadUrl, { method: "PUT", headers: created.body.uploadHeaders, body: bytes });
      expect(put.status).toBe(200);
      // A missing worker is fine: this test verifies storage and queue submission.
      const queued = await request(app).post(`/api/v1/documents/${documentId}/process`).set(auth);
      expect(queued.status).toBe(202);
      expect(queued.body.queued).toBe(true);
      pageKey = `users/${registered.body.user.id}/documents/${documentId}/pages/page-0001.webp`;
      orphanKey = `users/${registered.body.user.id}/documents/${documentId}/pages/orphan.webp`;
      await s3Client.send(new PutObjectCommand({ Bucket: env.S3_BUCKET, Key: pageKey, Body: Buffer.from("RIFFfixtureWEBP"), ContentType: "image/webp" }));
      await s3Client.send(new PutObjectCommand({ Bucket: env.S3_BUCKET, Key: orphanKey, Body: Buffer.from("RIFFfixtureWEBP"), ContentType: "image/webp" }));
      await prisma.documentPage.create({ data: { documentId, pageNumber: 1, width: 100, height: 100, imageStorageKey: pageKey } });
      await prisma.document.update({ where: { id: documentId }, data: { status: "READY" } });
      const page = await request(app).get(`/api/v1/documents/${documentId}/pages/1`).set(auth);
      expect(page.status).toBe(200);
      expect((await fetch(page.body.page.imageUrl.split("?")[0])).status).toBe(403);
      expect((await fetch(page.body.page.imageUrl)).status).toBe(200);
      expect((await request(app).delete(`/api/v1/documents/${documentId}`).set(auth)).status).toBe(204);
      expect(await prisma.document.count({ where: { id: documentId } })).toBe(0);
      for (const key of [storageKey, pageKey, orphanKey]) {
        await expect(s3Client.send(new HeadObjectCommand({ Bucket: env.S3_BUCKET, Key: key }))).rejects.toBeTruthy();
      }
    } finally {
      if (documentId) await (await documentQueue.getJob(documentId))?.remove();
      if (storageKey) await s3Client.send(new DeleteObjectCommand({ Bucket: env.S3_BUCKET, Key: storageKey }));
      if (pageKey) await s3Client.send(new DeleteObjectCommand({ Bucket: env.S3_BUCKET, Key: pageKey }));
      if (orphanKey) await s3Client.send(new DeleteObjectCommand({ Bucket: env.S3_BUCKET, Key: orphanKey }));
      await prisma.user.deleteMany({ where: { email } });
      await documentQueue.close();
    }
  });
});
