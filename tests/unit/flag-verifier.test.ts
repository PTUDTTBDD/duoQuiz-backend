import { describe, expect, it } from "vitest";
import {
  extractJsonObjectFromText,
  extractMentionedPages,
  selectRelevantPdfChunks,
  verifyFlaggedQuestionWithLlm,
  type VerifierPdfChunk,
} from "../../src/modules/flags/flag-verifier.js";
import {
  formatQuestionVerificationDetail,
  parseVerificationSources,
} from "../../src/modules/flags/flag-verification.service.js";
import {
  buildSearchQueryFromQuestion,
  extractTechnicalEnglishQuery,
} from "../../src/modules/flags/web-search.js";

function makeChunk(overrides: Partial<VerifierPdfChunk> & { id: string; pageNumber: number }): VerifierPdfChunk {
  return {
    documentId: "doc-1",
    documentName: "giai-tich.pdf",
    chunkIndex: 0,
    elementType: "paragraph",
    content: `Nội dung trang ${overrides.pageNumber}`,
    bbox: null,
    ...overrides,
  };
}

describe("flag-verifier unit tests", () => {
  it("extracts Vietnamese and English page mentions from flag notes", () => {
    const pages = extractMentionedPages("Xem lại trang 12, slide 4 và page 25 (tr. 8)");
    expect(Array.from(pages).sort((a, b) => a - b)).toEqual([4, 8, 12, 25]);
  });

  it("prioritizes source pages, mentioned pages, and adjacent pages within char budget", () => {
    const chunks: VerifierPdfChunk[] = [
      makeChunk({ id: "c1", pageNumber: 1, content: "Giới thiệu môn học" }),
      makeChunk({ id: "c2", pageNumber: 4, content: "Tiệm cận đứng x = 1 và giới hạn trái phải" }),
      makeChunk({ id: "c3", pageNumber: 5, content: "Tiệm cận ngang y = -2 khi x tiến ra vô cực" }),
      makeChunk({ id: "c4", pageNumber: 6, content: "Ví dụ minh họa đồ thị hàm phân thức" }),
      makeChunk({ id: "c5", pageNumber: 12, content: "Trang 12 ghi rõ tiệm cận đứng x = -1" }),
      makeChunk({ id: "c6", pageNumber: 30, content: "Nội dung hoàn toàn khác không liên quan" }),
    ];

    const selected = selectRelevantPdfChunks({
      questionText: "Tìm tiệm cận đứng và tiệm cận ngang của đồ thị hàm số",
      options: ["x = 1, y = -2", "x = -1, y = -2", "x = -2, y = 1", "x = 2, y = 1"],
      currentSources: [{ chunkId: "c3", documentId: "doc-1", pageNumber: 5 }],
      flagNote: "Trang 12 ghi tiệm cận đứng là x = -1",
      allChunks: chunks,
      maxChars: 900,
    });

    const ids = selected.selectedChunks.map((c) => c.id);
    expect(ids).toContain("c3"); // source chunk
    expect(ids).toContain("c5"); // mentioned page 12
    expect(selected.aliasToChunk.get("C1")).toBeDefined();
    expect(selected.pdfPages.length).toBeGreaterThan(0);
  });

  it("extracts JSON from fenced markdown and repairs unescaped LaTeX backslashes", () => {
    const raw = [
      "Dưới đây là kết quả đối chứng:",
      "```json",
      '{',
      '  "verdict": "ACCEPTED_FIXED",',
      '  "verificationSummary": "Công thức chuẩn là $\\lim_{x \\to -\\infty} y = -2$ và $\\frac{2x-1}{x-1}$.",',
      '  "revisedQuestion": {',
      '    "questionText": "Tính $\\lim_{x \\to -\\infty} \\frac{2x-1}{x-1}$?",',
      '    "options": ["2", "-2", "1", "0"],',
      '    "correctIndex": 0,',
      '    "explanation": "Chia tử và mẫu cho x.",',
      '    "sourceChunkAliases": ["C1"]',
      '  }',
      '}',
      "```",
    ].join("\n");

    const parsed = extractJsonObjectFromText(raw) as { verdict: string; revisedQuestion: { correctIndex: number } };
    expect(parsed.verdict).toBe("ACCEPTED_FIXED");
    expect(parsed.revisedQuestion.correctIndex).toBe(0);

    // Unescaped single backslash LaTeX in JSON
    const brokenLatexJson =
      '{"verdict":"REJECTED_VALID","verificationSummary":"Hàm số có \\lim_{x \\to 1} và \\frac{1}{x}.","revisedQuestion":null}';
    const repaired = extractJsonObjectFromText(brokenLatexJson) as { verdict: string; verificationSummary: string };
    expect(repaired.verdict).toBe("REJECTED_VALID");
    expect(repaired.verificationSummary).toContain("\\lim");
  });

  it("verifies flagged questions deterministically in fake provider mode", async () => {
    const baseChunks = [
      makeChunk({ id: "c1", pageNumber: 2, content: "Primary Key phải duy nhất và NOT NULL." }),
    ];

    const fixed = await verifyFlaggedQuestionWithLlm({
      provider: "fake",
      subjectName: "Cơ sở dữ liệu",
      question: {
        id: "q-1",
        questionText: "Khóa chính có thể NULL không?",
        options: ["Có", "Không", "Tùy DBMS", "Chỉ khi có index"],
        correctIndex: 0,
        explanation: "Sai đáp án cũ",
        difficulty: "easy",
        sources: [{ chunkId: "c1", documentId: "doc-1", documentName: "db.pdf", pageNumber: 2 }],
      },
      flag: { reasonCode: "WRONG_ANSWER", note: "Đáp án đúng phải là Không" },
      documentChunks: baseChunks,
    });

    expect(fixed.verdict).toBe("ACCEPTED_FIXED");
    expect(fixed.revisedQuestion).not.toBeNull();
    expect(fixed.sources.usedWebSearch).toBe(true);
    expect(fixed.sources.webSources.length).toBeGreaterThan(0);

    const confirmed = await verifyFlaggedQuestionWithLlm({
      provider: "fake",
      subjectName: "Cơ sở dữ liệu",
      question: {
        id: "q-2",
        questionText: "Khóa chính phải duy nhất đúng không?",
        options: ["Đúng", "Sai", "Không xác định", "Chỉ trên bảng nhỏ"],
        correctIndex: 0,
        explanation: "Theo slide trang 2.",
        difficulty: "easy",
        sources: [{ chunkId: "c1", documentId: "doc-1", documentName: "db.pdf", pageNumber: 2 }],
      },
      flag: { reasonCode: "OTHER", note: "valid_original" },
      documentChunks: baseChunks,
    });

    expect(confirmed.verdict).toBe("REJECTED_VALID");
    expect(confirmed.revisedQuestion).toBeNull();
  });

  it("formats verification detail safely and filters invalid web URLs", () => {
    expect(
      formatQuestionVerificationDetail({
        verificationStatus: "NONE",
        verifiedAt: null,
        verificationSummary: null,
        verificationSources: null,
      }),
    ).toBeNull();

    const parsed = parseVerificationSources({
      pdfPages: [{ documentId: "doc-1", documentName: "a.pdf", pageNumber: 3 }],
      webSources: [
        { title: "Valid", url: "https://example.com/math" },
        { title: "Bad", url: "javascript:alert(1)" },
      ],
      usedWebSearch: true,
    });
    expect(parsed.pdfPages).toHaveLength(1);
    expect(parsed.webSources).toEqual([{ title: "Valid", url: "https://example.com/math" }]);
  });

  it("extracts concise technical search queries without Vietnamese stopwords", () => {
    const q = "Trong HTTP Response, thông tin về mã trạng thái (Status Code) được định nghĩa tại đâu?";
    const opts = ["Response Message", "Response Header", "Response Target", "Response Body"];
    const query = buildSearchQueryFromQuestion(q, null, opts);
    const tech = extractTechnicalEnglishQuery(q, null, opts);
    expect(query).toContain("HTTP");
    expect(query).toContain("Status");
    expect(query).toContain("Code");
    expect(query.toLowerCase()).not.toContain("được");
    expect(tech).toContain("HTTP");
    expect(tech).toContain("Header");
  });
});

