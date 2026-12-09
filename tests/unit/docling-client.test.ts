import { UnrecoverableError } from "bullmq";
import { afterEach, describe, expect, it, vi } from "vitest";
import { callDoclingParse } from "../../src/integrations/docling.client.js";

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
  });

  it("retries temporary server failures", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 503, text: async () => "internal error" }));
    await expect(callDoclingParse(payload)).rejects.toThrow("Docling service failed (503)");
  });
});
