import { z } from "zod";

export const updateMeSchema = z.object({
  fullName: z.string().trim().min(1).max(100).nullable().optional(),
  reminderEnabled: z.boolean().optional(),
  reminderTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
}).strict().refine((value) => Object.keys(value).length > 0, "Cần ít nhất một trường để cập nhật.");
