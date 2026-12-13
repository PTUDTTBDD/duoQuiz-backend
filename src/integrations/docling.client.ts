import { env } from "../config/env.js";
import { UnrecoverableError } from "bullmq";

export interface DoclingParseRequest {
  document_id: string;
  storage_key: string;
  preview_prefix: string;
  min_chars_per_page?: number;
}

export interface DoclingNormalizedBBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DoclingChunk {
  chunk_index: number;
  element_type: "paragraph" | "heading" | "list" | "table" | "figure" | "formula" | "ocr_text";
  content: string;
  bbox: DoclingNormalizedBBox | null;
  content_hash: string;
  image_storage_key?: string | null;
  metadata?: Record<string, unknown> | null;
}

export interface DoclingPage {
  page_number: number;
  width: number;
  height: number;
  image_storage_key: string;
  text_char_count: number;
  is_skipped: boolean;
  skip_reason: string | null;
  chunks: DoclingChunk[];
}

export interface DoclingParseResponse {
  document_id: string;
  page_count: number;
  skipped_pages: Array<{ page_number: number; reason: string }>;
  pages: DoclingPage[];
}

const DOCLING_FETCH_TIMEOUT_MS = 15 * 60 * 1000;

export class DoclingRejectedError extends UnrecoverableError {
  readonly safeErrorCode?: string;
  readonly safeUserMessage?: string;

  constructor(message: string, safe?: { code: string; userMessage: string }) {
    super(message);
    this.name = "DoclingRejectedError";
    this.safeErrorCode = safe?.code;
    this.safeUserMessage = safe?.userMessage;
  }
}

function mapSafeDoclingDetail(rawBody: string): { code: string; userMessage: string } | undefined {
  let detail = rawBody;
  try {
    const parsed = JSON.parse(rawBody) as { detail?: unknown };
    if (typeof parsed?.detail === "string") detail = parsed.detail;
  } catch {
    // Non-JSON error body: fall through to strict whitelist check only
  }

  const pageLimitMatch = detail.match(/PDF exceeds maximum allowed (\d+) pages \(got (\d+)\)/i);
  if (pageLimitMatch) {
    const maxPages = pageLimitMatch[1];
    const actualPages = pageLimitMatch[2];
    return {
      code: "PDF_PAGE_LIMIT_EXCEEDED",
      userMessage: `Tệp PDF có ${actualPages} trang, vượt quá giới hạn tối đa ${maxPages} trang/tệp.`,
    };
  }
  if (/PDF must be 1 byte to 25 MB/i.test(detail)) {
    return {
      code: "PDF_SIZE_LIMIT_EXCEEDED",
      userMessage: "Tệp PDF vượt quá giới hạn tối đa 25 MB.",
    };
  }
  if (/Invalid PDF signature/i.test(detail)) {
    return {
      code: "INVALID_PDF_SIGNATURE",
      userMessage: "Tệp tải lên không đúng định dạng PDF hợp lệ.",
    };
  }
  if (/PDF file contains zero pages/i.test(detail)) {
    return {
      code: "PDF_EMPTY",
      userMessage: "Tệp PDF trống, không có trang nào.",
    };
  }
  return undefined;
}

export async function callDoclingParse(
  payload: DoclingParseRequest,
  requestId?: string,
): Promise<DoclingParseResponse> {
  const signal =
    typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
      ? AbortSignal.timeout(DOCLING_FETCH_TIMEOUT_MS)
      : undefined;

  const response = await fetch(`${env.DOCLING_SERVICE_URL}/internal/parse`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(requestId ? { "x-request-id": requestId } : {}) },
    body: JSON.stringify(payload),
    ...(signal ? { signal } : {}),
  });

  if (!response.ok) {
    if (response.status >= 400 && response.status < 500) {
      const rawBody = typeof response.text === "function" ? await response.text().catch(() => "") : "";
      const safe = mapSafeDoclingDetail(rawBody);
      throw new DoclingRejectedError(`Docling rejected PDF (${response.status})`, safe);
    }
    throw new Error(`Docling service failed (${response.status})`);
  }

  return (await response.json()) as DoclingParseResponse;
}

