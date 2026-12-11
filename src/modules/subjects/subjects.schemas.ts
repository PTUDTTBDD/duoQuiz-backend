import { z } from "zod";

const name = z.string().trim().min(1).max(120);
const description = z.string().trim().max(1000).nullable();
const color = z.string().trim().min(1).max(20).nullable();

export const createSubjectSchema = z.object({
  name,
  description: description.optional(),
  color: color.optional(),
}).strict();

export const updateSubjectSchema = z.object({
  name: name.optional(),
  description: description.optional(),
  color: color.optional(),
}).strict().refine((value) => Object.keys(value).length > 0, "Cần ít nhất một trường để cập nhật.");

export const subjectIdParamsSchema = z.object({
  subjectId: z.string().uuid(),
});
