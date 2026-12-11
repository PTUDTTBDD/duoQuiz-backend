import type { Subject } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../utils/errors.js";
import type { z } from "zod";
import type { createSubjectSchema, updateSubjectSchema } from "./subjects.schemas.js";

type CreateSubjectInput = z.infer<typeof createSubjectSchema>;
type UpdateSubjectInput = z.infer<typeof updateSubjectSchema>;

export function publicSubject(subject: Subject) {
  return {
    id: subject.id,
    name: subject.name,
    description: subject.description,
    color: subject.color,
    createdAt: subject.createdAt,
    updatedAt: subject.updatedAt,
  };
}

export async function listSubjects(userId: string) {
  const subjects = await prisma.subject.findMany({
    where: { userId },
    orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
  });
  return { subjects: subjects.map(publicSubject) };
}

export async function createSubject(userId: string, input: CreateSubjectInput) {
  const subject = await prisma.subject.create({ data: { ...input, userId } });
  return { subject: publicSubject(subject) };
}

export async function getSubject(userId: string, subjectId: string) {
  const subject = await prisma.subject.findFirst({ where: { id: subjectId, userId } });
  if (!subject) throw new AppError(404, "SUBJECT_NOT_FOUND", "Không tìm thấy môn học.");
  return { subject: publicSubject(subject) };
}

export async function updateSubject(userId: string, subjectId: string, input: UpdateSubjectInput) {
  const updated = await prisma.subject.updateMany({
    where: { id: subjectId, userId },
    data: input,
  });
  if (updated.count !== 1) throw new AppError(404, "SUBJECT_NOT_FOUND", "Không tìm thấy môn học.");
  return getSubject(userId, subjectId);
}

export async function deleteSubject(userId: string, subjectId: string) {
  await prisma.$transaction(async (tx) => {
    // Lock the subject row so a concurrent document insert cannot race with the empty check.
    const owned = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM subjects
      WHERE id = ${subjectId}::uuid AND user_id = ${userId}::uuid
      FOR UPDATE
    `;
    if (owned.length !== 1) {
      throw new AppError(404, "SUBJECT_NOT_FOUND", "Không tìm thấy môn học.");
    }
    const documentCount = await tx.document.count({ where: { subjectId, userId } });
    if (documentCount > 0) {
      throw new AppError(409, "SUBJECT_NOT_EMPTY", "Hãy xóa tài liệu trước khi xóa môn học.", {
        documentCount,
      });
    }
    // With no stored PDF objects left, database cascades remove quizzes and attempts safely.
    await tx.subject.delete({ where: { id: subjectId } });
  });
}
