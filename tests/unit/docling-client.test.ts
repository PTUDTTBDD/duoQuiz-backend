import { UnrecoverableError } from "bullmq";
import { afterEach, describe, expect, it, vi } from "vitest";
import { callDoclingParse, DoclingRejectedError } from "../../src/integrations/docling.client.js";

const payload = {
  document_id: "00000000-0000-4000-8000-000000000001",
  storage_key: "users/u/documents/d/source.pdf",
  preview_prefix: "users/u/documents/d/pages",
};

afterEach(() => vi.unstubAllGlobals());

describe("Docling failure classification", () => {
  it("stops retrying rejected PDFs without exposing sidecar response details", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 422, text: async () => "private parser details" }));
    await expect(callDoclingParse(payload)).rejects.toBeInstanceOf(UnrecoverableError);
    await expect(callDoclingParse(payload)).rejects.toThrow("Docling rejected PDF (422)");
    try {
      await callDoclingParse(payload);
    } catch (err) {
      expect(err).toBeInstanceOf(DoclingRejectedError);
      expect((err as DoclingRejectedError).safeErrorCode).toBeUndefined();
      expect((err as DoclingRejectedError).safeUserMessage).toBeUndefined();
    }
  });

  it("maps whitelisted 250-page limit rejection to a safe Vietnamese user message", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 422,
        text: async () => JSON.stringify({ detail: "PDF exceeds maximum allowed 250 pages (got 264)." }),
      }),
    );
    try {
      await callDoclingParse(payload);
      expect.unreachable("Expected callDoclingParse to reject");
    } catch (err) {
      expect(err).toBeInstanceOf(UnrecoverableError);
      expect(err).toBeInstanceOf(DoclingRejectedError);
      expect((err as DoclingRejectedError).message).toBe("Docling rejected PDF (422)");
      expect((err as DoclingRejectedError).safeErrorCode).toBe("PDF_PAGE_LIMIT_EXCEEDED");
      expect((err as DoclingRejectedError).safeUserMessage).toBe(
        "Tệp PDF có 264 trang, vượt quá giới hạn tối đa 250 trang/tệp.",
      );
    }
  });

  it("retries temporary server failures", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 503, text: async () => "internal error" }));
    await expect(callDoclingParse(payload)).rejects.toThrow("Docling service failed (503)");
  });
});
