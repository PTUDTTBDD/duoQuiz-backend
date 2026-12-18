import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import { prisma } from "../../src/config/prisma.js";
import { createAccessToken } from "../../src/modules/auth/auth.tokens.js";
import {
  MAX_FLAG_VERIFICATIONS_PER_QUESTION,
  verifyPendingFlagsForQuiz,
} from "../../src/modules/flags/flag-verification.service.js";

const run = process.env.RUN_BACKEND_DB_TEST === "1";
const app = createApp();

describe.skipIf(!run)("Flag Verification Lazy-on-Retake integration", () => {
  const createdUserIds: string[] = [];

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
  });

  it("defers AI verification until retake, updates question & snapshots, caches subsequent retakes, and enforces 3-time cap", async () => {
    const email = `flag-verify-${randomUUID()}@example.com`;
    const user = await prisma.user.create({
      data: { email, fullName: "Flag Tester" },
    });
    createdUserIds.push(user.id);
    const auth = { Authorization: `Bearer ${createAccessToken(user.id)}` };

    const subject = await prisma.subject.create({
      data: { userId: user.id, name: "Giải tích 1" },
    });
    const doc = await prisma.document.create({
      data: {
        userId: user.id,
        subjectId: subject.id,
        originalFilename: "giai-tich-chuong1.pdf",
        storageKey: `users/${user.id}/giai-tich.pdf`,
        mimeType: "application/pdf",
        sizeBytes: 1024,
        sha256: "a".repeat(64),
        status: "READY",
        pageCount: 2,
      },
    });
    const page1 = await prisma.documentPage.create({
      data: {
        documentId: doc.id,
        pageNumber: 1,
        width: 1000,
        height: 1400,
        imageStorageKey: `users/${user.id}/p1.webp`,
        textCharCount: 120,
      },
    });
    const chunk1 = await prisma.documentChunk.create({
      data: {
        documentId: doc.id,
        pageId: page1.id,
        chunkIndex: 0,
        elementType: "paragraph",
        content: "Đồ thị hàm số y = (2x-1)/(x-1) có tiệm cận đứng x = 1 và tiệm cận ngang y = 2.",
        contentHash: "b".repeat(64),
      },
    });

    const quiz = await prisma.quizSet.create({
      data: {
        userId: user.id,
        subjectId: subject.id,
        title: "Quiz Giải tích",
        questionCount: 2,
        difficulty: "medium",
        documentSetHash: "c".repeat(64),
        cacheKey: "d".repeat(64),
        status: "READY",
        promptVersion: "quiz-v2",
        documents: { create: [{ documentId: doc.id }] },
      },
    });

    const q1 = await prisma.quizQuestion.create({
      data: {
        quizSetId: quiz.id,
        questionText: "Tiệm cận ngang của y = (2x-1)/(x-1) là đường nào?",
        options: ["y = 1", "y = 2", "y = -1", "y = 0"],
        correctIndex: 0, // intentionally wrong!
        explanation: "Sai ban đầu: y = 1",
        difficulty: "medium",
        sources: {
          create: [{ chunkId: chunk1.id, documentId: doc.id, pageNumber: 1 }],
        },
      },
    });
    const q2 = await prisma.quizQuestion.create({
      data: {
        quizSetId: quiz.id,
        questionText: "Tiệm cận đứng của y = (2x-1)/(x-1) là đường nào?",
        options: ["x = 1", "x = 2", "x = -1", "x = 0"],
        correctIndex: 0,
        explanation: "Mẫu bằng 0 tại x = 1.",
        difficulty: "easy",
        sources: {
          create: [{ chunkId: chunk1.id, documentId: doc.id, pageNumber: 1 }],
        },
      },
    });

    // 1. User flags q1 -> saved as PENDING with 0 LLM calls
    const flagRes = await request(app)
      .post(`/api/v1/questions/${q1.id}/flags`)
      .set(auth)
      .send({ reasonCode: "WRONG_ANSWER", note: "Trang 1 ghi tiệm cận ngang là y = 2." });
    expect(flagRes.status).toBe(201);
    expect(flagRes.body.flag.verificationStatus).toBe("PENDING");
    expect(flagRes.body.questionStatus).toBe("UNDER_REVIEW");
    expect(flagRes.body.remainingVerifications).toBe(MAX_FLAG_VERIFICATIONS_PER_QUESTION);

    // Duplicate flag while PENDING -> 409
    const dupRes = await request(app)
      .post(`/api/v1/questions/${q1.id}/flags`)
      .set(auth)
      .send({ reasonCode: "UNCLEAR" });
    expect(dupRes.status).toBe(409);

    // Quiz detail exposes pendingFlagCount = 1 before retake
    const detailBefore = await request(app).get(`/api/v1/quizzes/${quiz.id}`).set(auth);
    expect(detailBefore.status).toBe(200);
    expect(detailBefore.body.quiz.pendingFlagCount).toBe(1);

    // Zero LLM verification runs before retake
    const runsBefore = await prisma.llmGenerationRun.count({ where: { quizSetId: quiz.id } });
    expect(runsBefore).toBe(0);

    // 2. Verify via service with deterministic verifier (mirrors createAttempt hook)
    let llmCallCount = 0;
    const summary1 = await verifyPendingFlagsForQuiz(user.id, quiz.id, {
      verifier: async (input) => {
        llmCallCount += 1;
        return {
          verdict: "ACCEPTED_FIXED",
          verificationSummary: "Đã đối chứng trang 1 và công thức giới hạn: tiệm cận ngang là y = 2.",
          revisedQuestion: {
            questionText: input.question.questionText,
            options: ["y = 1", "y = 2", "y = -1", "y = 0"],
            correctIndex: 1,
            explanation: "Vì lim_{x -> ±∞} (2x-1)/(x-1) = 2 nên tiệm cận ngang là y = 2.",
            sourceChunkIds: [chunk1.id],
          },
          sources: {
            pdfPages: [{ documentId: doc.id, documentName: doc.originalFilename, pageNumber: 1 }],
            webSources: [{ title: "Asymptote - Wikipedia", url: "https://en.wikipedia.org/wiki/Asymptote" }],
            usedWebSearch: true,
          },
          provider: "fake",
          model: "fake-quiz-v1",
          inputTokens: 400,
          outputTokens: 150,
          cachedTokens: 0,
          latencyMs: 25,
        };
      },
    });

    expect(llmCallCount).toBe(1);
    expect(summary1).toEqual({
      processedCount: 1,
      revisedCount: 1,
      confirmedCount: 0,
      failedCount: 0,
    });

    // Check DB state: q1 restored ACTIVE + VERIFIED_REVISED + updated correctIndex + snapshot saved
    const updatedQ1 = await prisma.quizQuestion.findUniqueOrThrow({ where: { id: q1.id } });
    expect(updatedQ1.status).toBe("ACTIVE");
    expect(updatedQ1.correctIndex).toBe(1);
    expect(updatedQ1.verificationStatus).toBe("VERIFIED_REVISED");
    expect(updatedQ1.verificationCount).toBe(1);

    const updatedFlag = await prisma.questionFlag.findUniqueOrThrow({
      where: { userId_questionId: { userId: user.id, questionId: q1.id } },
    });
    expect(updatedFlag.verificationStatus).toBe("ACCEPTED_FIXED");
    expect(updatedFlag.previousSnapshot).toBeTruthy();
    expect(updatedFlag.revisedSnapshot).toBeTruthy();

    // 3. Starting an attempt now costs 0 LLM tokens and returns both q1 & q2 with safe verificationStatus (no summary leak!)
    const attemptRes = await request(app)
      .post(`/api/v1/quizzes/${quiz.id}/attempts`)
      .set(auth)
      .send({ mode: "IMMEDIATE" });
    expect(attemptRes.status).toBe(201);
    expect(attemptRes.body.verificationSummary.processedCount).toBe(0);
    expect(attemptRes.body.questions).toHaveLength(2);
    const attemptQ1 = attemptRes.body.questions.find((q: { id: string }) => q.id === q1.id);
    expect(attemptQ1.verificationStatus).toBe("VERIFIED_REVISED");
    expect(attemptQ1.verificationSummary).toBeUndefined();
    expect(attemptQ1.verification).toBeUndefined();

    // Submitting answer in IMMEDIATE mode returns full verification details
    const ansRes = await request(app)
      .post(`/api/v1/attempts/${attemptRes.body.attempt.id}/answers`)
      .set(auth)
      .send({ questionId: q1.id, selectedIndex: 1 });
    expect(ansRes.status).toBe(200);
    expect(ansRes.body.isCorrect).toBe(true);
    expect(ansRes.body.verification.status).toBe("VERIFIED_REVISED");
    expect(ansRes.body.verification.webSources).toHaveLength(1);

    // 4. Re-flagging after verification is allowed until verificationCount reaches 3
    const reflagRes = await request(app)
      .post(`/api/v1/questions/${q1.id}/flags`)
      .set(auth)
      .send({ reasonCode: "UNCLEAR", note: "Cần ghi rõ hơn" });
    expect(reflagRes.status).toBe(201);
    expect(reflagRes.body.remainingVerifications).toBe(2);

    // Simulate reaching the cap (verificationCount = 3)
    await prisma.quizQuestion.update({
      where: { id: q1.id },
      data: { verificationCount: MAX_FLAG_VERIFICATIONS_PER_QUESTION, status: "ACTIVE" },
    });
    const capRes = await request(app)
      .post(`/api/v1/questions/${q1.id}/flags`)
      .set(auth)
      .send({ reasonCode: "WRONG_ANSWER" });
    expect(capRes.status).toBe(409);
    expect(capRes.body.error.code).toBe("FLAG_VERIFICATION_LIMIT_REACHED");

    // Ensure q2 remains untouched
    const unchangedQ2 = await prisma.quizQuestion.findUniqueOrThrow({ where: { id: q2.id } });
    expect(unchangedQ2.verificationStatus).toBe("NONE");
  });
});
