import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";

const run = process.env.RUN_BACKEND_DB_TEST === "1";

const { createApp } = await import("../../src/app.js");
const { prisma } = await import("../../src/config/prisma.js");
const app = createApp();

afterAll(async () => {
  if (run) {
    await prisma.$disconnect();
  }
});

describe.skipIf(!run)("M4 Leitner Reviews (/reviews/due & /reviews/:questionId/answer)", () => {
  it("creates Box 1 cards from both quiz modes, promotes Box 1->4, resets on wrong, blocks duplicates and enforces ownership", async () => {
    const emailA = `m4-a-${randomUUID()}@example.com`;
    const emailB = `m4-b-${randomUUID()}@example.com`;

    try {
      const regA = await request(app).post("/api/v1/auth/register").send({ email: emailA, password: "password123" });
      const regB = await request(app).post("/api/v1/auth/register").send({ email: emailB, password: "password123" });
      const authA = { Authorization: `Bearer ${regA.body.accessToken}` };
      const authB = { Authorization: `Bearer ${regB.body.accessToken}` };
      const userIdA = regA.body.user.id as string;

      // Empty due list initially
      const emptyDue = await request(app).get("/api/v1/reviews/due").set(authA);
      expect(emptyDue.status).toBe(200);
      expect(emptyDue.body.summary).toEqual({
        totalCards: 0,
        dueCount: 0,
        masteredCount: 0,
        boxes: { box1: 0, box2: 0, box3: 0, box4: 0 },
      });
      expect(emptyDue.body.dueCards).toEqual([]);

      // Seed subject, document, page, chunk, READY quiz with 2 questions
      const subjRes = await request(app).post("/api/v1/subjects").set(authA).send({ name: "Hệ điều hành" });
      const subjectId = subjRes.body.subject.id as string;

      const docId = randomUUID();
      const pageId = randomUUID();
      const chunkId = randomUUID();
      const quizId = randomUUID();
      const q1Id = randomUUID();
      const q2Id = randomUUID();

      await prisma.document.create({
        data: {
          id: docId,
          userId: userIdA,
          subjectId,
          originalFilename: "os-scheduling.pdf",
          storageKey: `users/${userIdA}/documents/${docId}/source.pdf`,
          mimeType: "application/pdf",
          sizeBytes: 5000,
          sha256: "b".repeat(64),
          pageCount: 1,
          status: "READY",
          processedAt: new Date(),
          pages: {
            create: {
              id: pageId,
              pageNumber: 1,
              width: 1440,
              height: 1920,
              imageStorageKey: `users/${userIdA}/documents/${docId}/pages/page-1.webp`,
              textCharCount: 180,
              isSkipped: false,
              chunks: {
                create: {
                  id: chunkId,
                  documentId: docId,
                  chunkIndex: 0,
                  elementType: "paragraph",
                  content: "Round Robin chia thời gian CPU theo quantum đều nhau cho các tiến trình.",
                  bbox: { x: 0.1, y: 0.1, width: 0.8, height: 0.2 },
                  contentHash: "3".repeat(64),
                },
              },
            },
          },
        },
      });

      await prisma.quizSet.create({
        data: {
          id: quizId,
          userId: userIdA,
          subjectId,
          title: "OS Quiz",
          questionCount: 2,
          documentSetHash: "c".repeat(64),
          cacheKey: "d".repeat(64),
          status: "READY",
          promptVersion: "quiz-v1",
          documents: { create: { documentId: docId } },
          questions: {
            create: [
              {
                id: q1Id,
                questionText: "Thuật toán nào dùng time quantum?",
                options: ["Round Robin", "FCFS", "SJF", "LIFO"],
                correctIndex: 0,
                explanation: "Round Robin cấp phát CPU theo quantum.",
                difficulty: "easy",
                sources: {
                  create: {
                    chunkId,
                    documentId: docId,
                    pageNumber: 1,
                    bbox: { x: 0.1, y: 0.1, width: 0.8, height: 0.2 },
                  },
                },
              },
              {
                id: q2Id,
                questionText: "Deadlock có bao nhiêu điều kiện Coffman?",
                options: ["2", "3", "4", "5"],
                correctIndex: 2,
                explanation: "Có 4 điều kiện Coffman gây deadlock.",
                difficulty: "medium",
              },
            ],
          },
        },
      });

      // Wrong answer on q1 in IMMEDIATE mode -> Box 1
      const attImm = await request(app).post(`/api/v1/quizzes/${quizId}/attempts`).set(authA).send({ mode: "IMMEDIATE" });
      await request(app).post(`/api/v1/attempts/${attImm.body.attempt.id}/answers`).set(authA).send({ questionId: q1Id, selectedIndex: 1 });
      await request(app).post(`/api/v1/attempts/${attImm.body.attempt.id}/complete`).set(authA);

      // Wrong answer on q2 in REVIEW_AFTER_SUBMIT mode -> Box 1
      const attRev = await request(app).post(`/api/v1/quizzes/${quizId}/attempts`).set(authA).send({ mode: "REVIEW_AFTER_SUBMIT" });
      await request(app).post(`/api/v1/attempts/${attRev.body.attempt.id}/answers`).set(authA).send({ questionId: q2Id, selectedIndex: 0 });
      await request(app).post(`/api/v1/attempts/${attRev.body.attempt.id}/complete`).set(authA);

      // Both cards exist in Box 1 with nextReviewAt in +1 day -> dueCount = 0 right now
      const futureDue = await request(app).get("/api/v1/reviews/due").set(authA);
      expect(futureDue.status).toBe(200);
      expect(futureDue.body.summary).toEqual({
        totalCards: 2,
        dueCount: 0,
        masteredCount: 0,
        boxes: { box1: 2, box2: 0, box3: 0, box4: 0 },
      });

      // Make q1 due now
      const past = new Date(Date.now() - 60_000);
      await prisma.reviewCard.update({
        where: { userId_questionId: { userId: userIdA, questionId: q1Id } },
        data: { nextReviewAt: past },
      });

      // Ownership: User B sees 0 due cards and gets 404 when answering User A's card
      const dueB = await request(app).get("/api/v1/reviews/due").set(authB);
      expect(dueB.body.dueCards).toEqual([]);
      const ansB = await request(app).post(`/api/v1/reviews/${q1Id}/answer`).set(authB).send({ selectedIndex: 0 });
      expect(ansB.status).toBe(404);

      // User A sees q1 due without leaking correctIndex/explanation
      const dueA = await request(app).get("/api/v1/reviews/due").set(authA);
      expect(dueA.body.summary.dueCount).toBe(1);
      expect(dueA.body.dueCards).toHaveLength(1);
      expect(dueA.body.dueCards[0].questionId).toBe(q1Id);
      expect(dueA.body.dueCards[0].question.correctIndex).toBeUndefined();

      // Answer q1 correctly -> Box 1 -> Box 2 (interval 3 days)
      const ans1 = await request(app).post(`/api/v1/reviews/${q1Id}/answer`).set(authA).send({ selectedIndex: 0 });
      expect(ans1.status).toBe(200);
      expect(ans1.body.alreadyReviewed).toBe(false);
      expect(ans1.body.isCorrect).toBe(true);
      expect(ans1.body.previousBox).toBe(1);
      expect(ans1.body.newBox).toBe(2);
      expect(ans1.body.intervalDays).toBe(3);
      expect(ans1.body.status).toBe("ACTIVE");
      expect(ans1.body.sources).toHaveLength(1);

      // Immediate duplicate submit -> alreadyReviewed: true, does NOT promote to Box 3
      const dupAns = await request(app).post(`/api/v1/reviews/${q1Id}/answer`).set(authA).send({ selectedIndex: 0 });
      expect(dupAns.status).toBe(200);
      expect(dupAns.body.alreadyReviewed).toBe(true);
      expect(dupAns.body.newBox).toBe(2);

      const eventsAfterDup = await prisma.reviewEvent.count({
        where: { reviewCard: { userId: userIdA, questionId: q1Id } },
      });
      expect(eventsAfterDup).toBe(1);

      // Fast-forward to Box 3 (7d) -> Box 4 (14d, MASTERED)
      await prisma.reviewCard.update({ where: { userId_questionId: { userId: userIdA, questionId: q1Id } }, data: { nextReviewAt: past } });
      const ansBox3 = await request(app).post(`/api/v1/reviews/${q1Id}/answer`).set(authA).send({ selectedIndex: 0 });
      expect(ansBox3.body.newBox).toBe(3);
      expect(ansBox3.body.intervalDays).toBe(7);

      await prisma.reviewCard.update({ where: { userId_questionId: { userId: userIdA, questionId: q1Id } }, data: { nextReviewAt: past } });
      const ansBox4 = await request(app).post(`/api/v1/reviews/${q1Id}/answer`).set(authA).send({ selectedIndex: 0 });
      expect(ansBox4.body.newBox).toBe(4);
      expect(ansBox4.body.intervalDays).toBe(14);
      expect(ansBox4.body.status).toBe("MASTERED");

      // Wrong answer at Box 4 -> resets to Box 1 (1d, ACTIVE, correctStreak 0)
      await prisma.reviewCard.update({ where: { userId_questionId: { userId: userIdA, questionId: q1Id } }, data: { nextReviewAt: past } });
      const ansWrong = await request(app).post(`/api/v1/reviews/${q1Id}/answer`).set(authA).send({ selectedIndex: 3 });
      expect(ansWrong.body.isCorrect).toBe(false);
      expect(ansWrong.body.previousBox).toBe(4);
      expect(ansWrong.body.newBox).toBe(1);
      expect(ansWrong.body.intervalDays).toBe(1);
      expect(ansWrong.body.status).toBe("ACTIVE");
      expect(ansWrong.body.correctStreak).toBe(0);
    } finally {
      await prisma.user.deleteMany({ where: { email: { in: [emailA, emailB] } } });
    }
  }, 60_000);
});
