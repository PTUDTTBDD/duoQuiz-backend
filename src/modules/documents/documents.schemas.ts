import { z } from "zod";

export const createDocumentSchema = z.object({
  subjectId: z.string().uuid(),
  originalFilename: z.string().trim().min(1).max(255).regex(/\.[pP][dD][fF]$/, "Tên file phải kết thúc bằng .pdf"),
  mimeType: z.literal("application/pdf"),
  sizeBytes: z.number().int().positive().max(25 * 1024 * 1024),
}).strict();
export const documentParamsSchema = z.object({ documentId: z.string().uuid() });
export const pageParamsSchema = documentParamsSchema.extend({ pageNumber: z.coerce.number().int().positive() });
export const listDocumentsQuerySchema = z.object({ subjectId: z.string().uuid().optional() }).strict();
export const processDocumentQuerySchema = z.object({
  force: z.enum(["true", "false"]).optional().transform((value) => value === "true"),
}).strict();
