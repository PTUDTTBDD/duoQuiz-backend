import { Prisma } from "@prisma/client";
import type { z } from "zod";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../utils/errors.js";
import { MAX_FLAG_VERIFICATIONS_PER_QUESTION } from "./flag-verification.service.js";
import type { createFlagSchema } from "./flags.schemas.js";

export const FLAG_UNDER_REVIEW_THRESHOLD = 1;

export async function flagQuestion(
  userId: string,
  questionId: string,
  input: z.infer<typeof createFlagSchema>,
) {
  const question = await prisma.quizQuestion.findFirst({
    where: { id: questionId, quizSet: { userId } },
    select: {
      id: true,
      status: true,
      verificationCount: true,
      verificationStatus: true,
    },
  });
  if (!question) {
    throw new AppError(404, "QUESTION_NOT_FOUND", "Không tìm thấy câu hỏi.");
  }

  if (question.verificationCount >= MAX_FLAG_VERIFICATIONS_PER_QUESTION) {
    throw new AppError(
      409,
      "FLAG_VERIFICATION_LIMIT_REACHED",
      `Câu hỏi này đã được AI đối chứng tối đa ${MAX_FLAG_VERIFICATIONS_PER_QUESTION} lần.`,
    );
  }

  const existingFlag = await prisma.questionFlag.findUnique({
    where: { userId_questionId: { userId, questionId } },
    select: { id: true, verificationStatus: true },
  });

  if (
    existingFlag &&
    (existingFlag.verificationStatus === "PENDING" ||
      existingFlag.verificationStatus === "VERIFYING")
  ) {
    throw new AppError(
      409,
      "QUESTION_ALREADY_FLAGGED",
      "Bạn đã báo lỗi câu hỏi này. AI sẽ tự động đối chứng khi bạn làm lại bộ quiz.",
    );
  }

  try {
    const result = await prisma.$transaction(async (tx) => {
      const flag = existingFlag
        ? await tx.questionFlag.update({
            where: { id: existingFlag.id },
            data: {
              reasonCode: input.reasonCode,
              note: input.note ?? null,
              verificationStatus: "PENDING",
            },
          })
        : await tx.questionFlag.create({
            data: {
              userId,
              questionId,
              reasonCode: input.reasonCode,
              note: input.note ?? null,
              verificationStatus: "PENDING",
            },
          });

      const totalFlags = await tx.questionFlag.count({ where: { questionId } });
      let questionStatus = question.status;
      if (totalFlags >= FLAG_UNDER_REVIEW_THRESHOLD && question.status === "ACTIVE") {
        await tx.quizQuestion.update({
          where: { id: questionId },
          data: { status: "UNDER_REVIEW" },
        });
        questionStatus = "UNDER_REVIEW";
      }

      return { flag, questionStatus };
    });

    return {
      flag: {
        id: result.flag.id,
        questionId: result.flag.questionId,
        reasonCode: result.flag.reasonCode,
        note: result.flag.note,
        verificationStatus: result.flag.verificationStatus,
        createdAt: result.flag.createdAt,
      },
      questionStatus: result.questionStatus,
      remainingVerifications: Math.max(
        0,
        MAX_FLAG_VERIFICATIONS_PER_QUESTION - question.verificationCount,
      ),
    };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new AppError(409, "QUESTION_ALREADY_FLAGGED", "Bạn đã báo lỗi câu hỏi này trước đó.");
    }
    throw error;
  }
}
