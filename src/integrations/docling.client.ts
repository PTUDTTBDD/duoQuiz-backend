import { env } from "../config/env.js";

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
  element_type: "paragraph" | "list" | "table" | "ocr_text";
  content: string;
  bbox: DoclingNormalizedBBox | null;
  content_hash: string;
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

export async function callDoclingParse(
  payload: DoclingParseRequest
): Promise<DoclingParseResponse> {
  const response = await fetch(`${env.DOCLING_SERVICE_URL}/internal/parse`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Docling service failed (${response.status}): ${text}`);
  }

  return (await response.json()) as DoclingParseResponse;
}

