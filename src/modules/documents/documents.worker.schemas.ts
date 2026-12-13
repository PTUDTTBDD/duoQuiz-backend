import { z } from "zod";
import { env } from "../../config/env.js";

const bbox = z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1), width: z.number().min(0).max(1), height: z.number().min(0).max(1) }).strict().refine((v) => v.x + v.width <= 1.00001 && v.y + v.height <= 1.00001);
const chunk = z.object({
  chunk_index: z.number().int().nonnegative(),
  element_type: z.enum(["paragraph", "heading", "list", "table", "figure", "formula", "ocr_text"]),
  content: z.string().min(1),
  bbox: bbox.nullable(),
  content_hash: z.string().regex(/^[a-f0-9]{64}$/),
  image_storage_key: z.string().min(1).nullable().optional(),
  metadata: z.record(z.unknown()).nullable().optional(),
}).strict();

export const MAX_PDF_PAGES = env.MAX_PDF_PAGES;

export function buildDoclingResponseSchema(maxPages: number = env.MAX_PDF_PAGES) {
  return z.object({
    document_id: z.string().uuid(), page_count: z.number().int().min(1).max(maxPages),
    skipped_pages: z.array(z.object({ page_number: z.number().int().positive(), reason: z.string().min(1) }).strict()),
    pages: z.array(z.object({ page_number: z.number().int().positive(), width: z.number().int().positive(), height: z.number().int().positive(), image_storage_key: z.string().min(1), text_char_count: z.number().int().nonnegative(), is_skipped: z.boolean(), skip_reason: z.string().nullable(), chunks: z.array(chunk) }).strict()),
  }).strict().superRefine((v, ctx) => {
    const numbers = v.pages.map((p) => p.page_number);
    if (new Set(numbers).size !== v.page_count || numbers.some((n) => n > v.page_count)) ctx.addIssue({ code: "custom", message: "Invalid page numbering" });
    for (const page of v.pages) {
      if (new Set(page.chunks.map((c) => c.chunk_index)).size !== page.chunks.length) ctx.addIssue({ code: "custom", message: "Duplicate chunk index" });
      if (page.is_skipped !== Boolean(page.skip_reason)) ctx.addIssue({ code: "custom", message: "Invalid skipped page reason" });
    }
  });
}

export const doclingResponseSchema = buildDoclingResponseSchema(MAX_PDF_PAGES);
