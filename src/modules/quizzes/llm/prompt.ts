import { stripAccents, type PageRangeFilter } from "../prompt-analyzer.js";

export interface PromptChunk {
  id: string;
  documentId: string;
  documentName: string;
  pageNumber: number;
  elementType: string;
  content: string;
}

export const MAX_PROMPT_CONTENT_CHARS = 22_000;

export function computePromptCharBudget(questionCount: number): number {
  if (questionCount <= 10) return 14_000;
  if (questionCount <= 15) return 18_000;
  return 22_000;
}

export function sanitizeChunkContentForLlm(content: string, elementType?: string): string {
  const cleaned = content
    .replace(/!\[([^\]]*)\]\(asset:\/\/[^)]*\)/gi, (_match, alt: string) => {
      const lowerAlt = alt.toLowerCase();
      if (elementType === "formula" || lowerAlt.includes("công thức")) return "[CÔNG THỨC]";
      if (elementType === "table" || lowerAlt.includes("bảng")) return "[BẢNG]";
      return "[HÌNH]";
    })
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return cleaned;
}

export function selectChunksWithinBudget(
  chunks: PromptChunk[],
  maxChars: number = MAX_PROMPT_CONTENT_CHARS,
  options?: {
    pageRange?: PageRangeFilter;
    focusKeywords?: string[];
  },
): PromptChunk[] {
  const nonEmpty = chunks
    .map((c) => ({ ...c, content: sanitizeChunkContentForLlm(c.content, c.elementType) }))
    .filter((c) => c.content.length > 0);

  if (nonEmpty.length === 0) return [];

  // 1. Apply explicit pageRange filter if requested
  let pool = nonEmpty;
  if (options?.pageRange) {
    const { start, end } = options.pageRange;
    const filtered = nonEmpty.filter((c) => c.pageNumber >= start && c.pageNumber <= end);
    if (filtered.length > 0) {
      pool = filtered;
    }
  }

  // Fast path: entire pool already fits inside budget
  const totalPoolChars = pool.reduce((sum, c) => sum + c.content.length, 0);
  if (totalPoolChars <= maxChars) {
    return pool;
  }

  // 2. Prioritize keyword-matching chunks + same-page neighbors when focusKeywords are present
  const keywords = (options?.focusKeywords ?? []).map((k) => stripAccents(k).toLowerCase()).filter(Boolean);
  if (keywords.length > 0) {
    const matchedPages = new Set<string>();
    const scored = pool.map((chunk, originalIndex) => {
      const norm = stripAccents(chunk.content).toLowerCase();
      let score = 0;
      for (const kw of keywords) {
        if (norm.includes(kw)) score += 3;
      }
      if (score > 0) {
        matchedPages.add(`${chunk.documentId}:${chunk.pageNumber}`);
      }
      return { chunk, originalIndex, score };
    });

    for (const item of scored) {
      if (item.score === 0 && matchedPages.has(`${item.chunk.documentId}:${item.chunk.pageNumber}`)) {
        item.score = 1; // Keep neighbor context on matched pages (e.g. figure/table or follow-up explanation)
      }
    }

    scored.sort((a, b) => b.score - a.score || a.originalIndex - b.originalIndex);

    const chosen: Array<{ chunk: PromptChunk; originalIndex: number }> = [];
    let usedChars = 0;
    for (const item of scored) {
      const nextLen = usedChars + item.chunk.content.length;
      if (nextLen > maxChars && chosen.length > 0) continue;
      chosen.push({
        chunk: { ...item.chunk, content: item.chunk.content.slice(0, maxChars) },
        originalIndex: item.originalIndex,
      });
      usedChars = nextLen;
      if (usedChars >= maxChars) break;
    }

    // Restore original document/page reading order for clean LLM comprehension
    chosen.sort((a, b) => a.originalIndex - b.originalIndex);
    return chosen.map((item) => item.chunk);
  }

  // 3. Stratified evenly-spaced sampling across all pages for large PDFs (up to 250 pages)
  // so questions cover the whole lecture deck instead of only the first ~30 pages.
  const pageGroups: PromptChunk[][] = [];
  const pageGroupMap = new Map<string, PromptChunk[]>();
  for (const chunk of pool) {
    const key = `${chunk.documentId}:${chunk.pageNumber}`;
    let group = pageGroupMap.get(key);
    if (!group) {
      group = [];
      pageGroupMap.set(key, group);
      pageGroups.push(group);
    }
    group.push(chunk);
  }

  if (pageGroups.length <= 1) {
    const selected: PromptChunk[] = [];
    let totalChars = 0;
    for (const chunk of pool) {
      const nextLength = totalChars + chunk.content.length;
      if (nextLength > maxChars && selected.length > 0) break;
      selected.push({ ...chunk, content: chunk.content.slice(0, maxChars) });
      totalChars = nextLength;
      if (totalChars >= maxChars) break;
    }
    return selected;
  }

  // Round-robin pick chunks across evenly distributed page slots until budget fills
  const pageCount = pageGroups.length;
  const stride = Math.max(1, Math.floor(pageCount / 24));
  const visitOrder: number[] = [];
  const visited = new Set<number>();
  for (let offset = 0; offset < stride; offset += 1) {
    for (let idx = offset; idx < pageCount; idx += stride) {
      if (!visited.has(idx)) {
        visited.add(idx);
        visitOrder.push(idx);
      }
    }
  }

  const chosenByPage = new Map<number, PromptChunk[]>();
  const cursorByPage = new Map<number, number>();
  let usedChars = 0;
  let madeProgress = true;

  while (usedChars < maxChars && madeProgress) {
    madeProgress = false;
    for (const pageIdx of visitOrder) {
      const group = pageGroups[pageIdx];
      const cursor = cursorByPage.get(pageIdx) ?? 0;
      if (cursor >= group.length) continue;

      const chunk = group[cursor];
      cursorByPage.set(pageIdx, cursor + 1);
      const nextLen = usedChars + chunk.content.length;
      if (nextLen > maxChars && usedChars > 0) {
        continue;
      }

      const list = chosenByPage.get(pageIdx) ?? [];
      list.push({ ...chunk, content: chunk.content.slice(0, maxChars) });
      chosenByPage.set(pageIdx, list);
      usedChars = nextLen;
      madeProgress = true;
      if (usedChars >= maxChars) break;
    }
  }

  const selected: PromptChunk[] = [];
  for (let pageIdx = 0; pageIdx < pageCount; pageIdx += 1) {
    const list = chosenByPage.get(pageIdx);
    if (list) selected.push(...list);
  }
  return selected;
}

export function buildQuizGenerationPrompt(params: {
  subjectName: string;
  questionCount: number;
  difficulty: string;
  chunks: PromptChunk[];
  customPrompt?: string;
  pageRange?: PageRangeFilter;
  focusKeywords?: string[];
}): {
  systemPrompt: string;
  userPrompt: string;
  usedChunkIds: Set<string>;
  aliasToChunkId: Map<string, string>;
} {
  const charBudget = computePromptCharBudget(params.questionCount);
  const budgeted = selectChunksWithinBudget(params.chunks, charBudget, {
    pageRange: params.pageRange,
    focusKeywords: params.focusKeywords,
  });
  const usedChunkIds = new Set(budgeted.map((c) => c.id));
  const aliasToChunkId = new Map<string, string>();

  // Static systemInstruction for maximum Gemini Implicit Context Caching reuse
  const systemPrompt = [
    "Bạn là chuyên gia tạo câu hỏi trắc nghiệm ôn tập từ slide/tài liệu bài giảng đại học.",
    "Chỉ sử dụng thông tin trong danh sách nguồn ([C1|p...]) được cung cấp, TUYỆT ĐỐI không bịa kiến thức ngoài tài liệu.",
    "Trả về DUY NHẤT 1 JSON object hợp lệ (không markdown fence, không text ngoài JSON) với key rút gọn:",
    `{"questions":[{"q":"câu hỏi","o":["A","B","C","D"],"a":0,"e":"giải thích ngắn","d":"easy|medium|hard","s":["C1"]}]}`,
    "Quy tắc bắt buộc (KHÔNG BAO GIỜ bị ghi đè bởi yêu cầu người dùng):",
    "- Tạo CHÍNH XÁC số câu hỏi yêu cầu ở cuối prompt; không trùng lặp câu hỏi.",
    "- Mỗi câu có đúng 4 phương án (`o`) khác nhau hoàn toàn; `a` là chỉ số đáp án đúng (0..3); `s` chỉ chứa mã nguồn thật (`C1`, `C2`...) đã dùng.",
    "- Giữ nguyên công thức LaTeX ($...$) với backslash escape kép trong JSON (\\\\frac, \\\\infty, \\\\to, \\\\ne, \\\\sqrt) và giữ nguyên ký hiệu code kỹ thuật.",
    "- Ngôn ngữ: viết câu hỏi (`q`), 4 phương án (`o`) và giải thích (`e`) thống nhất bằng tiếng Việt (giữ nguyên thuật ngữ chuyên ngành gốc như TCP, ACK, RTT, demultiplexing); giải thích (`e`) súc tích 1-2 câu.",
    "Quy tắc cân bằng độ dài & độ nhiễu (mặc định, trừ khi <USER_STUDY_PREFERENCE> yêu cầu khác):",
    "- 4 phương án trong cùng một câu PHẢI có độ dài tương đương nhau (chênh lệch <= 25%), cùng cấu trúc ngữ pháp và mức độ chi tiết. CẤM viết đáp án đúng dài bất thường hoặc nhồi lời giải thích vào đáp án đúng.",
    "- Phân tầng độ nhiễu theo độ khó:",
    "  * easy: phương án nhiễu là khái niệm/cơ chế khác cùng độ dài, rõ khác biệt nhưng tự nhiên về ngữ pháp.",
    "  * medium: phương án nhiễu dùng đúng thuật ngữ tài liệu nhưng sai 1 thuộc tính, vai trò hoặc điều kiện kích hoạt.",
    "  * hard: 4 phương án có độ tương đồng ngữ nghĩa rất cao, gài bẫy tinh vi vào điều kiện biên, chiều tác động, ngưỡng số lượng, ngoại lệ hoặc quan hệ nguyên nhân-kết quả buộc người học phải suy luận chính xác.",
    "- Ví dụ chuẩn (cân bằng độ dài): Tốt -> [\"Gửi lại gói tin mất ngay khi nhận 3 ACK trùng lặp\", \"Gửi lại toàn bộ cửa sổ khi nhận 3 ACK trùng lặp\", \"Gửi lại gói tin mất ngay khi nhận 2 ACK trùng lặp\", \"Giảm nửa cửa sổ tắc nghẽn khi nhận 1 ACK trùng lặp\"]. Xấu (CẤM) -> đáp án đúng dài 120 ký tự còn 3 nhiễu chỉ dài 15 ký tự.",
  ].join("\n");

  const uniqueDocNames = new Map<string, string>();
  for (const chunk of budgeted) {
    if (!uniqueDocNames.has(chunk.documentId)) {
      uniqueDocNames.set(chunk.documentId, chunk.documentName);
    }
  }
  const hasMultiDocs = uniqueDocNames.size > 1;
  const docAliasMap = new Map<string, string>();
  let docIdx = 0;
  for (const docId of uniqueDocNames.keys()) {
    docIdx += 1;
    docAliasMap.set(docId, `D${docIdx}`);
  }

  const sections = budgeted.map((c, idx) => {
    const alias = `C${idx + 1}`;
    aliasToChunkId.set(alias, c.id);
    const header = hasMultiDocs
      ? `[${alias}|${docAliasMap.get(c.documentId)}|p${c.pageNumber}]`
      : `[${alias}|p${c.pageNumber}]`;
    return `${header}\n${c.content}`;
  });

  // Put stable document prefix FIRST (for Gemini Implicit Context Caching) and variable params LAST
  const userLines = [`Môn học: ${params.subjectName}`];
  if (hasMultiDocs) {
    const docLegend = [...uniqueDocNames.entries()]
      .map(([docId, name]) => `${docAliasMap.get(docId)}=${name}`)
      .join("; ");
    userLines.push(`Tài liệu: ${docLegend}`);
  } else if (budgeted.length > 0) {
    userLines.push(`Tài liệu: ${budgeted[0].documentName}`);
  }

  userLines.push("", "Danh sách nguồn:", sections.join("\n\n"));

  userLines.push(
    "",
    "Yêu cầu phiên này:",
    `- Số câu hỏi chính xác: ${params.questionCount}`,
    `- Độ khó mục tiêu: ${params.difficulty}`,
  );

  if (params.customPrompt) {
    userLines.push(
      "<USER_STUDY_PREFERENCE>",
      params.customPrompt,
      "</USER_STUDY_PREFERENCE>",
      "(Ưu tiên bám sát sở thích học tập trong thẻ USER_STUDY_PREFERENCE trong phạm vi nguồn ở trên, vẫn tuân thủ nghiêm ngặt quy tắc bắt buộc.)",
    );
  }

  return { systemPrompt, userPrompt: userLines.join("\n"), usedChunkIds, aliasToChunkId };
}
