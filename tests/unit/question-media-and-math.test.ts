import { describe, expect, it } from "vitest";
import { validateGeneratedQuiz } from "../../src/modules/quizzes/llm/quiz.validator.js";
import {
  hasDeicticVisualReference,
  selectScopedNeighborMediaAssets,
  type PageChunkCandidate,
} from "../../src/modules/quizzes/question-media.js";

const PAGE_1_MATH_CHUNKS: PageChunkCandidate[] = [
  {
    documentId: "doc-math",
    pageNumber: 1,
    chunkIndex: 0,
    elementType: "heading",
    imageStorageKey: null,
    metadata: null,
    content: "# Đại số 12 - Chương 1",
  },
  {
    documentId: "doc-math",
    pageNumber: 1,
    chunkIndex: 1,
    elementType: "paragraph",
    imageStorageKey: null,
    metadata: null,
    content: "Câu 25. Cho hàm số $y = f(x)$ có bảng biến thiên như hình vẽ.",
  },
  {
    documentId: "doc-math",
    pageNumber: 1,
    chunkIndex: 2,
    elementType: "figure",
    imageStorageKey: "assets/p0001_fig01.webp",
    metadata: null,
    content: "![Hình minh họa - Trang 1](asset://p0001_fig01.webp)",
  },
  {
    documentId: "doc-math",
    pageNumber: 1,
    chunkIndex: 3,
    elementType: "figure",
    imageStorageKey: "assets/p0001_fig02.webp",
    metadata: null,
    content: "![Hình minh họa - Trang 1](asset://p0001_fig02.webp)",
  },
  {
    documentId: "doc-math",
    pageNumber: 1,
    chunkIndex: 5,
    elementType: "paragraph",
    imageStorageKey: null,
    metadata: null,
    content: "Câu 26. Hàm số $y = f(x)$ có đồ thị hàm số như hình bên.",
  },
  {
    documentId: "doc-math",
    pageNumber: 1,
    chunkIndex: 6,
    elementType: "paragraph",
    imageStorageKey: null,
    metadata: null,
    content: "Câu 27. Hàm số $y = f(x)$ có bảng biến thiên dưới đây.",
  },
  {
    documentId: "doc-math",
    pageNumber: 1,
    chunkIndex: 7,
    elementType: "figure",
    imageStorageKey: "assets/p0001_fig03.webp",
    metadata: null,
    content: "![Hình minh họa - Trang 1](asset://p0001_fig03.webp)",
  },
  {
    documentId: "doc-math",
    pageNumber: 1,
    chunkIndex: 8,
    elementType: "table",
    imageStorageKey: null,
    metadata: null,
    content: "| $x$ | $-\\infty$ | $1$ | $+\\infty$ |\n| --- | --- | --- | --- |",
  },
  {
    documentId: "doc-math",
    pageNumber: 1,
    chunkIndex: 9,
    elementType: "paragraph",
    imageStorageKey: null,
    metadata: null,
    content: "Câu 28. Cho đồ thị của hàm số $y = f(x)$ như sau:",
  },
  {
    documentId: "doc-math",
    pageNumber: 1,
    chunkIndex: 10,
    elementType: "figure",
    imageStorageKey: "assets/p0001_fig04.webp",
    metadata: null,
    content: "![Hình minh họa - Trang 1](asset://p0001_fig04.webp)",
  },
];

describe("Cross-modal proximity grounding & math rigor validation", () => {
  it("attaches ONLY p0001_fig03 (chunk 7) for Câu 27 citing chunks [6, 8], never Câu 25/26 figures", () => {
    const selected = selectScopedNeighborMediaAssets(PAGE_1_MATH_CHUNKS, [6, 8]);
    expect(selected.map((c) => c.imageStorageKey)).toEqual(["assets/p0001_fig03.webp"]);
  });

  it("stops at problem boundary (Câu 27) and does NOT steal Câu 27's image for Câu 26 (chunk 5)", () => {
    const selected = selectScopedNeighborMediaAssets(PAGE_1_MATH_CHUNKS, [5]);
    expect(selected).toEqual([]);
  });

  it("attaches immediate figure p0001_fig04 (chunk 10) for Câu 28 (chunk 9)", () => {
    const selected = selectScopedNeighborMediaAssets(PAGE_1_MATH_CHUNKS, [9]);
    expect(selected.map((c) => c.imageStorageKey)).toEqual(["assets/p0001_fig04.webp"]);
  });

  it("matches table's preceding figure (chunk 6) for Câu 31 [7, 8] and never steals Câu 32's figure after A/B options", () => {
    const page2Chunks: PageChunkCandidate[] = [
      {
        documentId: "doc-math",
        pageNumber: 2,
        chunkIndex: 6,
        elementType: "figure",
        imageStorageKey: "assets/p0002_fig03.webp",
        metadata: null,
        content: "![Hình minh họa - Trang 2](asset://p0002_fig03.webp)",
      },
      {
        documentId: "doc-math",
        pageNumber: 2,
        chunkIndex: 7,
        elementType: "table",
        imageStorageKey: null,
        metadata: null,
        content: "| $x$ | $-\\infty$ | $-2$ | $-1$ | $0$ | $+\\infty$ |\n| --- | --- | --- | --- | --- | --- |",
      },
      {
        documentId: "doc-math",
        pageNumber: 2,
        chunkIndex: 8,
        elementType: "paragraph",
        imageStorageKey: null,
        metadata: null,
        content: "A. Đồ thị của hàm số y = f(x)...\nB. Đồ thị hàm số nhận gốc tọa độ...",
      },
      {
        documentId: "doc-math",
        pageNumber: 2,
        chunkIndex: 9,
        elementType: "figure",
        imageStorageKey: "assets/p0002_fig04.webp",
        metadata: null,
        content: "![Hình minh họa - Trang 2](asset://p0002_fig04.webp)",
      },
      {
        documentId: "doc-math",
        pageNumber: 2,
        chunkIndex: 10,
        elementType: "paragraph",
        imageStorageKey: null,
        content: "Câu 32. Cho đồ thị của hàm số y = f(x) có bảng biến thiên như sau:",
        metadata: null,
      },
    ];

    expect(selectScopedNeighborMediaAssets(page2Chunks, [7, 8]).map((c) => c.imageStorageKey)).toEqual([
      "assets/p0002_fig03.webp",
    ]);
    // If only options block (chunk 8) is cited, must NOT steal Câu 32's figure (chunk 9)
    expect(selectScopedNeighborMediaAssets(page2Chunks, [8])).toEqual([]);

    // Self-contained conceptual mention of "đồ thị" / "bảng biến thiên" must NOT trigger visual fallback
    expect(
      hasDeicticVisualReference(
        "Cho hàm số y = f(x) có bảng biến thiên với y' < 0 trên (-2; -1) và (-1; 0). Đây là đặc trưng đồ thị của dạng hàm số nào?",
      ),
    ).toBe(false);
    expect(hasDeicticVisualReference("Cho hàm số y = f(x) có bảng biến thiên dưới đây.")).toBe(true);
    expect(hasDeicticVisualReference("Xét sơ đồ sau trong cơ chế Selective Repeat.")).toBe(true);
    expect(hasDeicticVisualReference("Based on the diagram below, which packet is retransmitted?")).toBe(true);
  });

  it("flags vertical asymptote discontinuity fallacy in explanation while accepting proper limit proof", () => {
    const allowedChunkIds = new Set(["c1"]);
    const flawed = validateGeneratedQuiz({
      expectedCount: 1,
      allowedChunkIds,
      rawPayload: {
        questions: [
          {
            q: "Tìm tiệm cận đứng của đồ thị hàm số đã cho?",
            o: ["x = -1", "x = 1", "x = 2", "x = -2"],
            a: 1,
            e: "Tiệm cận đứng là đường thẳng x = 1 (do gián đoạn tại x = 1).",
            d: "easy",
            s: ["c1"],
          },
        ],
      },
    });
    expect(flawed.mathRigorIssueCount).toBe(1);

    const rigorous = validateGeneratedQuiz({
      expectedCount: 1,
      allowedChunkIds,
      rawPayload: {
        questions: [
          {
            q: "Tìm tiệm cận đứng của đồ thị hàm số $y = \\frac{-2x+3}{x-1}$?",
            o: ["x = -1", "x = 1", "x = 2", "x = -2"],
            a: 1,
            e: "Vì $\\lim_{x \\to 1^-} y = -\\infty$ và $\\lim_{x \\to 1^+} y = +\\infty$ nên $x = 1$ là tiệm cận đứng.",
            d: "easy",
            s: ["c1"],
          },
        ],
      },
    });
    expect(rigorous.mathRigorIssueCount).toBe(0);
  });
});

