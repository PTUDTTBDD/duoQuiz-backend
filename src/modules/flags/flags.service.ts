import { Prisma } from "@prisma/client";
import type { z } from "zod";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../utils/errors.js";
import type { createFlagSchema } from "./flags.schemas.js";

export const FLAG_UNDER_REVIEW_THRESHOLD = 1;

export async function flagQuestion(
  userId: string,
  questionId: string,
  input: z.infer<typeof createFlagSchema>,
) {
  const question = await prisma.quizQuestion.findFirst({
    where: { id: questionId, quizSet: { userId } },
    select: { id: true, status: true },
  });
  if (!question) {
    throw new AppError(404, "QUESTION_NOT_FOUND", "Không tìm thấy câu hỏi.");
  }

  try {
    const result = await prisma.$transaction(async (tx) => {
      const flag = await tx.questionFlag.create({
        data: {
          userId,
          questionId,
          reasonCode: input.reasonCode,
          note: input.note ?? null,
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
        createdAt: result.flag.createdAt,
      },
      questionStatus: result.questionStatus,
    };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new AppError(409, "QUESTION_ALREADY_FLAGGED", "Bạn đã báo lỗi câu hỏi này trước đó.");
    }
    throw error;
  }
}
