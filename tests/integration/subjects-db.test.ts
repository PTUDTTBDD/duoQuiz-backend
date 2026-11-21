import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import { prisma } from "../../src/config/prisma.js";

const run = process.env.RUN_BACKEND_DB_TEST === "1";
const app = createApp();

afterAll(async () => {
  if (run) await prisma.$disconnect();
});

describe.skipIf(!run)("subjects and ownership with real PostgreSQL", () => {
  it("allows CRUD only for the owner and prevents orphaning stored PDFs", async () => {
    const emailA = `subject-a-${randomUUID()}@example.com`;
    const emailB = `subject-b-${randomUUID()}@example.com`;
    let subjectId: string | undefined;
    try {
      const a = await request(app).post("/api/v1/auth/register")
        .send({ email: emailA, password: "long-password-123" });
      const b = await request(app).post("/api/v1/auth/register")
        .send({ email: emailB, password: "long-password-123" });
      expect(a.status).toBe(201);
      expect(b.status).toBe(201);
      const tokenA = a.body.accessToken as string;
      const tokenB = b.body.accessToken as string;
      const userA = a.body.user.id as string;

      expect((await request(app).get("/api/v1/subjects")).status).toBe(401);
      const invalid = await request(app).post("/api/v1/subjects")
        .set("Authorization", `Bearer ${tokenA}`)
        .send({ name: "", userId: b.body.user.id });
      expect(invalid.status).toBe(400);
      expect(invalid.body.error.code).toBe("VALIDATION_ERROR");
      expect(invalid.body.error.requestId).toBeTruthy();

      const created = await request(app).post(`/api/v1/subjects?userId=${b.body.user.id}`)
        .set("Authorization", `Bearer ${tokenA}`)
        .send({ name: "  Toán cao cấp  ", description: "Học kỳ 1", color: "#2563EB" });
      expect(created.status).toBe(201);
      expect(created.body.subject.name).toBe("Toán cao cấp");
      subjectId = created.body.subject.id;
      const stored = await prisma.subject.findUniqueOrThrow({ where: { id: subjectId } });
      expect(stored.userId).toBe(userA);

      const listA = await request(app).get("/api/v1/subjects")
        .set("Authorization", `Bearer ${tokenA}`);
      const listB = await request(app).get("/api/v1/subjects")
        .set("Authorization", `Bearer ${tokenB}`);
      expect(listA.body.subjects.map((item: { id: string }) => item.id)).toContain(subjectId);
      expect(listB.body.subjects).toEqual([]);

      for (const method of ["get", "patch", "delete"] as const) {
        const call = request(app)[method](`/api/v1/subjects/${subjectId}`)
          .set("Authorization", `Bearer ${tokenB}`);
        const res = method === "patch" ? await call.send({ name: "Chiếm quyền" }) : await call;
        expect(res.status).toBe(404);
        expect(res.body.error.code).toBe("SUBJECT_NOT_FOUND");
      }
      const stillOwned = await prisma.subject.findUniqueOrThrow({ where: { id: subjectId } });
      expect(stillOwned.name).toBe("Toán cao cấp");

      const updated = await request(app).patch(`/api/v1/subjects/${subjectId}`)
        .set("Authorization", `Bearer ${tokenA}`)
        .send({ name: "Giải tích", description: null });
      expect(updated.status).toBe(200);
      expect(updated.body.subject.name).toBe("Giải tích");
      expect(updated.body.subject.description).toBeNull();

      const document = await prisma.document.create({
        data: {
          userId: userA, subjectId, originalFilename: "sample.pdf", storageKey: "test/sample.pdf",
          mimeType: "application/pdf", sizeBytes: 100,
        },
      });
      const blockedByDocument = await request(app).delete(`/api/v1/subjects/${subjectId}`)
        .set("Authorization", `Bearer ${tokenA}`);
      expect(blockedByDocument.status).toBe(409);
      expect(blockedByDocument.body.error.code).toBe("SUBJECT_NOT_EMPTY");
      expect(blockedByDocument.body.error.details.documentCount).toBe(1);
      expect(await prisma.document.count({ where: { id: document.id } })).toBe(1);
      await prisma.document.delete({ where: { id: document.id } });

      const quiz = await prisma.quizSet.create({
        data: {
          userId: userA, subjectId, title: "Quiz thử nghiệm", questionCount: 1,
          documentSetHash: "a".repeat(64), cacheKey: "b".repeat(64), promptVersion: "test",
        },
      });
      const deleted = await request(app).delete(`/api/v1/subjects/${subjectId}`)
        .set("Authorization", `Bearer ${tokenA}`);
      expect(deleted.status).toBe(204);
      expect(await prisma.subject.count({ where: { id: subjectId } })).toBe(0);
      expect(await prisma.quizSet.count({ where: { id: quiz.id } })).toBe(0);
    } finally {
      await prisma.user.deleteMany({ where: { email: { in: [emailA, emailB] } } });
    }
  });
});
