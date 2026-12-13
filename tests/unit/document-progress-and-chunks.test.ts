import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { buildDoclingResponseSchema, doclingResponseSchema, MAX_PDF_PAGES } from "../../src/modules/documents/documents.worker.schemas.js";

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

describe("doclingResponseSchema Markdown & multimodal assets", () => {
  it("accepts Markdown heading, table, figure, and formula chunks with cropped asset keys and metadata", () => {
    const docId = "11111111-2222-4333-8444-555555555555";
    const prefix = `users/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee/documents/${docId}/pages/run-1`;

    const tableMd = '| x | -oo | 1 | +oo |\n| --- | --- | --- | --- |\n\n![Bảng biểu - Trang 1](asset://p0001_table01.webp "bbox:0.5000,0.2000,0.4000,0.1800")';
    const figMd = 'Đồ thị hàm hữu tỉ\n\n![Đồ thị hàm hữu tỉ](asset://p0001_fig01.webp "bbox:0.6500,0.4500,0.2500,0.3500")';
    const formulaMd = '![Công thức toán - Trang 1](asset://p0001_formula01.webp "bbox:0.2000,0.6000,0.3000,0.0800")';

    const parsed = doclingResponseSchema.parse({
      document_id: docId,
      page_count: 2,
      skipped_pages: [{ page_number: 2, reason: "TABLE_OF_CONTENTS" }],
      pages: [
        {
          page_number: 1,
          width: 1440,
          height: 2036,
          image_storage_key: `${prefix}/page-0001.webp`,
          text_char_count: 142,
          is_skipped: false,
          skip_reason: null,
          chunks: [
            {
              chunk_index: 0,
              element_type: "heading",
              content: "## Chương 1: Khảo sát hàm số",
              bbox: { x: 0.1, y: 0.05, width: 0.8, height: 0.04 },
              content_hash: sha256("## Chương 1: Khảo sát hàm số"),
              image_storage_key: null,
              metadata: { format: "markdown" },
            },
            {
              chunk_index: 1,
              element_type: "table",
              content: tableMd,
              bbox: { x: 0.5, y: 0.2, width: 0.4, height: 0.18 },
              content_hash: sha256(tableMd),
              image_storage_key: `${prefix}/assets/p0001_table01.webp`,
              metadata: { format: "markdown", assetKind: "table", imageWidth: 590, imageHeight: 380 },
            },
            {
              chunk_index: 2,
              element_type: "figure",
              content: figMd,
              bbox: { x: 0.65, y: 0.45, width: 0.25, height: 0.35 },
              content_hash: sha256(figMd),
              image_storage_key: `${prefix}/assets/p0001_fig01.webp`,
              metadata: { format: "markdown", assetKind: "figure", caption: "Đồ thị hàm hữu tỉ" },
            },
            {
              chunk_index: 3,
              element_type: "formula",
              content: formulaMd,
              bbox: { x: 0.2, y: 0.6, width: 0.3, height: 0.08 },
              content_hash: sha256(formulaMd),
              image_storage_key: `${prefix}/assets/p0001_formula01.webp`,
              metadata: { format: "markdown", assetKind: "formula" },
            },
          ],
        },
        {
          page_number: 2,
          width: 1440,
          height: 2036,
          image_storage_key: `${prefix}/page-0002.webp`,
          text_char_count: 60,
          is_skipped: true,
          skip_reason: "TABLE_OF_CONTENTS",
          chunks: [],
        },
      ],
    });

    expect(parsed.pages[0].chunks).toHaveLength(4);
    expect(parsed.pages[0].chunks[1].image_storage_key).toContain("/assets/p0001_table01.webp");
    expect(parsed.skipped_pages[0].reason).toBe("TABLE_OF_CONTENTS");
  });

  it("accepts up to configured MAX_PDF_PAGES and rejects MAX_PDF_PAGES + 1, including dynamic custom limits", () => {
    expect(MAX_PDF_PAGES).toBeGreaterThanOrEqual(1);
    const docId = "11111111-2222-4333-8444-555555555555";
    const prefix = `users/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee/documents/${docId}/pages/run-limit`;

    const buildPayload = (count: number) => ({
      document_id: docId,
      page_count: count,
      skipped_pages: [],
      pages: Array.from({ length: count }, (_, idx) => ({
        page_number: idx + 1,
        width: 1440,
        height: 1080,
        image_storage_key: `${prefix}/page-${String(idx + 1).padStart(4, "0")}.webp`,
        text_char_count: 100,
        is_skipped: false,
        skip_reason: null,
        chunks: [],
      })),
    });

    const okDefault = doclingResponseSchema.parse(buildPayload(MAX_PDF_PAGES));
    expect(okDefault.page_count).toBe(MAX_PDF_PAGES);
    expect(() => doclingResponseSchema.parse(buildPayload(MAX_PDF_PAGES + 1))).toThrow();

    // Custom dynamic limit (e.g. MAX_PDF_PAGES=320 or 80 in .env)
    const schema320 = buildDoclingResponseSchema(320);
    expect(schema320.parse(buildPayload(320)).page_count).toBe(320);
    expect(() => schema320.parse(buildPayload(321))).toThrow();

    const schema80 = buildDoclingResponseSchema(80);
    expect(schema80.parse(buildPayload(80)).page_count).toBe(80);
    expect(() => schema80.parse(buildPayload(81))).toThrow();
  });
});

