import { GoogleGenAI } from "@google/genai";
import OpenAI from "openai";
import { z } from "zod";
import { env } from "../../config/env.js";
import type { LlmProviderName } from "../quizzes/llm/quiz.generator.js";
import {
  buildSearchQueryFromQuestion,
  detectQueryLanguage,
  extractTechnicalEnglishQuery,
  searchWebFallback,
  type WebSearchResult,
} from "./web-search.js";

export const MAX_PDF_CONTEXT_CHARS = 7_000;
const OPENROUTER_API_URL = "https://openrouter.ai/api/v1/chat/completions";
const OPENROUTER_TIMEOUT_MS = 45_000;

export interface VerificationPdfPage {
  documentId: string;
  documentName: string;
  pageNumber: number;
}

export interface VerificationWebSource {
  title: string;
  url: string;
}

export interface VerificationSources {
  pdfPages: VerificationPdfPage[];
  webSources: VerificationWebSource[];
  usedWebSearch: boolean;
}

export interface QuestionVerificationDetail {
  status: "NONE" | "VERIFIED_REVISED" | "VERIFIED_CONFIRMED";
  verifiedAt: string | null;
  summary: string | null;
  pdfPages: VerificationPdfPage[];
  webSources: VerificationWebSource[];
  usedWebSearch: boolean;
}

export interface VerifierPdfChunk {
  id: string;
  documentId: string;
  documentName: string;
  pageNumber: number;
  chunkIndex: number;
  elementType: string;
  content: string;
  bbox: unknown;
}

export interface FlagVerificationInput {
  subjectName: string;
  question: {
    id: string;
    questionText: string;
    options: string[];
    correctIndex: number;
    explanation: string;
    difficulty: string;
    sources: Array<{
      chunkId: string;
      documentId: string;
      documentName: string;
      pageNumber: number;
    }>;
  };
  flag: {
    reasonCode: string;
    note: string | null;
  };
  documentChunks: VerifierPdfChunk[];
  provider?: LlmProviderName;
  model?: string;
}

export interface RevisedQuestionPayload {
  questionText: string;
  options: [string, string, string, string];
  correctIndex: number;
  explanation: string;
  sourceChunkIds: string[];
}

export interface FlagVerificationResult {
  verdict: "ACCEPTED_FIXED" | "REJECTED_VALID";
  verificationSummary: string;
  revisedQuestion: RevisedQuestionPayload | null;
  sources: VerificationSources;
  provider: LlmProviderName;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  latencyMs: number;
}

const revisedQuestionSchema = z.object({
  questionText: z.string().trim().min(5),
  options: z.array(z.string().trim().min(1)).length(4),
  correctIndex: z.number().int().min(0).max(3),
  explanation: z.string().trim().min(5),
  sourceChunkAliases: z.array(z.string().trim().min(1)).max(4).optional().default([]),
});

const llmVerdictSchema = z.object({
  verdict: z.enum(["ACCEPTED_FIXED", "REJECTED_VALID"]),
  verificationSummary: z.string().trim().min(5).max(800),
  revisedQuestion: revisedQuestionSchema.nullable().optional(),
});

const REASON_LABELS: Record<string, string> = {
  WRONG_ANSWER: "Đáp án đúng bị sai",
  WRONG_SOURCE: "Sai trang slide nguồn",
  UNCLEAR: "Câu hỏi hoặc phương án mơ hồ",
  OFF_TOPIC: "Lệch nội dung tài liệu",
  OTHER: "Lý do khác",
};

function normalizeTokens(text: string): Set<string> {
  const cleaned = text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, " ");
  const tokens = cleaned
    .split(/\s+/)
    .filter((token) => token.length >= 3);
  return new Set(tokens);
}

export function extractMentionedPages(note?: string | null): Set<number> {
  const pages = new Set<number>();
  if (!note) return pages;
  const regex = /(?:trang|tr\.?|page|p\.?|slide)\s*(\d{1,4})/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(note)) !== null) {
    const pageNum = Number.parseInt(match[1], 10);
    if (Number.isFinite(pageNum) && pageNum >= 1 && pageNum <= 2000) {
      pages.add(pageNum);
    }
  }
  return pages;
}

export interface SelectedPdfContext {
  selectedChunks: Array<VerifierPdfChunk & { alias: string }>;
  aliasToChunk: Map<string, VerifierPdfChunk>;
  pdfPages: VerificationPdfPage[];
  formattedContext: string;
}

export function selectRelevantPdfChunks(params: {
  questionText: string;
  options: string[];
  currentSources: Array<{ chunkId: string; documentId: string; pageNumber: number }>;
  flagNote: string | null;
  allChunks: VerifierPdfChunk[];
  maxChars?: number;
}): SelectedPdfContext {
  const maxChars = params.maxChars ?? MAX_PDF_CONTEXT_CHARS;
  const sourceChunkIds = new Set(params.currentSources.map((s) => s.chunkId));
  const sourcePageKeys = new Set(
    params.currentSources.map((s) => `${s.documentId}:${s.pageNumber}`),
  );
  const adjacentPageKeys = new Set<string>();
  for (const src of params.currentSources) {
    adjacentPageKeys.add(`${src.documentId}:${src.pageNumber - 1}`);
    adjacentPageKeys.add(`${src.documentId}:${src.pageNumber + 1}`);
  }

  const mentionedPages = extractMentionedPages(params.flagNote);
  const queryTokens = normalizeTokens(
    [params.questionText, ...params.options, params.flagNote ?? ""].join(" "),
  );

  const scored = params.allChunks.map((chunk) => {
    let score = 0;
    const pageKey = `${chunk.documentId}:${chunk.pageNumber}`;
    if (sourceChunkIds.has(chunk.id)) score += 140;
    else if (sourcePageKeys.has(pageKey)) score += 100;
    else if (mentionedPages.has(chunk.pageNumber)) score += 95;
    else if (adjacentPageKeys.has(pageKey)) score += 50;

    if (queryTokens.size > 0) {
      const chunkTokens = normalizeTokens(chunk.content);
      let overlap = 0;
      for (const token of queryTokens) {
        if (chunkTokens.has(token)) overlap += 1;
      }
      score += Math.min(45, overlap * 4);
    }

    return { chunk, score };
  });

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.chunk.pageNumber !== b.chunk.pageNumber) return a.chunk.pageNumber - b.chunk.pageNumber;
    return a.chunk.chunkIndex - b.chunk.chunkIndex;
  });

  const picked: VerifierPdfChunk[] = [];
  let charBudget = 0;
  for (const item of scored) {
    const snippet = item.chunk.content.trim();
    if (!snippet) continue;
    const entryLen = Math.min(snippet.length, 1200) + 80;
    if (picked.length > 0 && charBudget + entryLen > maxChars) {
      continue;
    }
    picked.push(item.chunk);
    charBudget += entryLen;
    if (picked.length >= 14 || charBudget >= maxChars) break;
  }

  // Sort picked chunks in natural reading order for the LLM
  picked.sort((a, b) => {
    if (a.documentId !== b.documentId) return a.documentId.localeCompare(b.documentId);
    if (a.pageNumber !== b.pageNumber) return a.pageNumber - b.pageNumber;
    return a.chunkIndex - b.chunkIndex;
  });

  const aliasToChunk = new Map<string, VerifierPdfChunk>();
  const selectedChunks: Array<VerifierPdfChunk & { alias: string }> = [];
  const seenPages = new Map<string, VerificationPdfPage>();

  const lines: string[] = [];
  picked.forEach((chunk, idx) => {
    const alias = `C${idx + 1}`;
    aliasToChunk.set(alias, chunk);
    selectedChunks.push({ ...chunk, alias });
    const pageKey = `${chunk.documentId}:${chunk.pageNumber}`;
    if (!seenPages.has(pageKey)) {
      seenPages.set(pageKey, {
        documentId: chunk.documentId,
        documentName: chunk.documentName,
        pageNumber: chunk.pageNumber,
      });
    }
    const contentTrimmed = chunk.content.trim().slice(0, 1200);
    lines.push(
      `[${alias} | Tài liệu: "${chunk.documentName}" | Trang ${chunk.pageNumber} | Loại: ${chunk.elementType}]\n${contentTrimmed}`,
    );
  });

  return {
    selectedChunks,
    aliasToChunk,
    pdfPages: Array.from(seenPages.values()),
    formattedContext: lines.join("\n\n---\n\n"),
  };
}

export function extractJsonObjectFromText(rawText: string): unknown {
  const trimmed = rawText.trim();
  const candidates: string[] = [];

  const fencedMatches = trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi);
  for (const match of fencedMatches) {
    if (match[1]?.trim()) {
      candidates.push(match[1].trim());
    }
  }

  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }
  candidates.push(trimmed);

  let lastError: unknown = new Error("Empty LLM response");
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch (err) {
      lastError = err;
      // Repair unescaped LaTeX backslashes inside JSON strings (e.g. \frac, \lim, \infty, \vec)
      try {
        const repaired = candidate.replace(/\\(?!["\\/bfnrtu])/g, "\\\\");
        return JSON.parse(repaired);
      } catch (err2) {
        lastError = err2;
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Cannot parse verification JSON");
}

function buildWebResearchPrompt(params: {
  input: FlagVerificationInput;
  pdfContext: SelectedPdfContext;
}): string {
  const { input, pdfContext } = params;
  const optionLetters = ["A", "B", "C", "D"];
  const formattedOptions = input.question.options
    .map((opt, idx) => `${optionLetters[idx] ?? idx}. ${opt}`)
    .join("\n");
  const docNames = Array.from(new Set(pdfContext.pdfPages.map((p) => p.documentName))).join(", ");
  const reasonLabel = REASON_LABELS[input.flag.reasonCode] ?? input.flag.reasonCode;

  return [
    "BẮT BUỘC SỬ DỤNG CÔNG CỤ GOOGLE SEARCH ĐỂ KIỂM CHỨNG ĐỘC LẬP CÂU HỎI TRẮC NGHIỆM SAU:",
    `Môn học: ${input.subjectName}`,
    docNames ? `Tên tài liệu/đề gốc: ${docNames}` : "",
    "",
    `Câu hỏi: ${input.question.questionText}`,
    "Các phương án:",
    formattedOptions,
    "",
    `Người dùng báo lỗi: ${reasonLabel}${input.flag.note?.trim() ? ` — Ghi chú: "${input.flag.note.trim()}"` : ""}`,
    "",
    "YÊU CẦU TÌM KIẾM (KHÔNG đoán mò, PHẢI dùng Google Search):",
    "1. Tìm kiếm kiến thức chuẩn mực quốc tế (RFC, MDN, tài liệu chính thức, giáo trình chuẩn) liên quan trực tiếp tới câu hỏi và từng phương án.",
    "2. Tìm kiếm xem câu hỏi này có xuất hiện trong ngân hàng câu hỏi / đề thi / slide môn học tương ứng hay không (thử tìm cả cụm từ tiếng Việt và thuật ngữ tiếng Anh).",
    "3. Nếu có sự khác biệt giữa định nghĩa chuẩn quốc tế (VD: RFC) và cách dạy/đáp án thường gặp trong đề thi đại học, hãy nêu rõ CẢ HAI khía cạnh.",
    "4. Tóm tắt ngắn gọn kết quả đối chứng trong 5-8 câu, chỉ rõ phương án nào hợp lý nhất và vì sao.",
  ]
    .filter(Boolean)
    .join("\n");
}

function buildVerificationPrompts(params: {
  input: FlagVerificationInput;
  pdfContext: SelectedPdfContext;
  webResearchNotes?: string;
  fallbackWebResults?: WebSearchResult[];
}): { systemPrompt: string; userPrompt: string } {
  const { input, pdfContext, webResearchNotes, fallbackWebResults } = params;
  const reasonLabel = REASON_LABELS[input.flag.reasonCode] ?? input.flag.reasonCode;
  const optionLetters = ["A", "B", "C", "D"];
  const formattedOptions = input.question.options
    .map((opt, idx) => `${optionLetters[idx] ?? idx}. ${opt}`)
    .join("\n");

  const currentSourcePages =
    input.question.sources.length > 0
      ? input.question.sources
          .map((s) => `${s.documentName} (Trang ${s.pageNumber})`)
          .join(", ")
      : "Chưa có trang nguồn";

  const systemPrompt = [
    "Bạn là chuyên gia thẩm định học thuật và kiểm chứng câu hỏi trắc nghiệm cho hệ thống DuoQuiz.",
    "Nhiệm vụ: Tự giải độc lập và đối chiếu thật kỹ câu hỏi trắc nghiệm bị người dùng báo sai dựa trên (1) Tài liệu PDF gốc của môn học và (2) Bằng chứng Web Search thực tế đã được thu thập.",
    "",
    "NGUYÊN TẮC BẮT BUỘC (CHỐNG THIÊN VỊ & CHỐNG ẢO GIÁC):",
    "1. CHỐNG ẢO GIÁC TÀI LIỆU ĐỀ THI: Kiểm tra xem đoạn PDF gốc là 'slide/giáo trình có giải thích kiến thức' hay chỉ là 'đề thi trắc nghiệm KHÔNG kèm đáp án'. Nếu PDF chỉ ghi đề câu hỏi và 4 đáp án A/B/C/D mà KHÔNG có đáp án đúng hay giải thích, TUYỆT ĐỐI KHÔNG ĐƯỢC viết 'theo đề thi gốc đáp án là X' hay viện dẫn mã [C...] làm bằng chứng đáp án!",
    "2. CHỐNG THIÊN VỊ XÁC NHẬN: KHÔNG mặc định đáp án cũ đang chấm đúng là chính xác. Hãy tự phân tích từ đầu dựa trên bằng chứng Web Search, kiến thức chuẩn và phản hồi người dùng.",
    "3. ƯU TIÊN NGUỒN: Tài liệu slide bài giảng (khi có nội dung giải thích rõ) là chuẩn về phạm vi/quy ước môn học; Web Search dùng để kiểm chứng tính đúng sai khách quan (toán học, logic, định lý, RFC/MDN, công thức chuẩn) và tìm đáp án/quy ước cho các đề thi không kèm lời giải.",
    "4. XỬ LÝ CÂU MƠ HỒ / GIẢI THÍCH CŨ KÉM CHẤT LƯỢNG: Nếu câu hỏi gốc bị mơ hồ giữa chuẩn quốc tế và cách hiểu trên lớp, hoặc phần giải thích cũ chứa mã thô như [C20|p3] hay lập luận sai, hãy sửa lại câu hỏi/đáp án/giải thích cho rõ ràng, chuẩn xác (verdict = \"ACCEPTED_FIXED\"). Nếu có điểm dễ gây nhầm lẫn giữa hai khái niệm (VD: Status Line trong Response Message vs Response Header), phải giải thích rành mạch trong phần explanation.",
    "5. Nếu sau khi tự giải độc lập dựa trên PDF và Web Search mà thấy câu hỏi, đáp án đúng, giải thích và trang nguồn gốc ĐỀU CHÍNH XÁC, rõ ràng, không chứa mã thô [C...|p...] và không có lỗ hổng nào, hãy trả verdict = \"REJECTED_VALID\", giữ revisedQuestion = null, và viết verificationSummary giải thích thuyết phục, lịch sự vì sao câu gốc đúng.",
    "",
    "QUY CHUẨN CHẤT LƯỢNG KHI CHỈNH SỬA (revisedQuestion):",
    "- Giữ nguyên NGÔN NGỮ GỐC của câu hỏi (Tiếng Việt / Tiếng Anh). Riêng verificationSummary luôn viết bằng tiếng Việt ngắn gọn (1-3 câu), KHÔNG viết các mã nội bộ như [C6], [C20|p3].",
    "- Phần explanation tuyệt đối KHÔNG chứa mã chunk thô kiểu [C20|p3].",
    "- Công thức toán/vật lý/hóa học phải viết đúng cú pháp LaTeX đặt trong $...$ (ví dụ $\\lim_{x \\to -\\infty} f(x) = -2$, $\\frac{2x-1}{x-1}$).",
    "- Bắt buộc đúng 4 phương án trả lời (options) có độ dài cân bằng tương đương nhau, chỉ có duy nhất 1 đáp án đúng (correctIndex từ 0 đến 3).",
    "- sourceChunkAliases chỉ chứa mã chunk hợp lệ (ví dụ [\"C1\", \"C2\"]) có trong phần TÀI LIỆU PDF GỐC.",
    "",
    "ĐỊNH DẠNG ĐẦU RA: Chỉ trả về DUY NHẤT 1 đối tượng JSON hợp lệ theo schema:",
    "{",
    '  "verdict": "ACCEPTED_FIXED" | "REJECTED_VALID",',
    '  "verificationSummary": "Tóm tắt ngắn gọn 1-3 câu bằng tiếng Việt nêu rõ kết quả đối chiếu PDF & web (không dùng mã [C...]).",',
    '  "revisedQuestion": null | {',
    '    "questionText": "...",',
    '    "options": ["...", "...", "...", "..."],',
    '    "correctIndex": 0,',
    '    "explanation": "...",',
    '    "sourceChunkAliases": ["C1"]',
    "  }",
    "}",
  ].join("\n");

  const webSections: string[] = [];
  if (webResearchNotes?.trim()) {
    webSections.push(`TỔNG HỢP KẾT QUẢ GOOGLE SEARCH:\n${webResearchNotes.trim()}`);
  }
  if (fallbackWebResults && fallbackWebResults.length > 0) {
    webSections.push(
      [
        "NGUỒN WEB THAM KHẢO TRỰC TIẾP:",
        ...fallbackWebResults.map(
          (r, i) => `[W${i + 1}] ${r.title} (${r.url})\n${r.snippet}`,
        ),
      ].join("\n"),
    );
  }
  const webSection =
    webSections.length > 0
      ? webSections.join("\n\n")
      : "KẾT QUẢ TÌM KIẾM WEB THAM KHẢO: (Không truy xuất được nguồn web — hãy đối chứng kỹ bằng tài liệu PDF gốc và suy luận học thuật chuẩn xác).";

  const userPrompt = [
    `MÔN HỌC: ${input.subjectName}`,
    "",
    "=== CÂU HỎI CẦN ĐỐI CHỨNG ===",
    `Độ khó: ${input.question.difficulty}`,
    `Câu hỏi: ${input.question.questionText}`,
    `Các phương án:\n${formattedOptions}`,
    `Đáp án cũ đang lưu (CHƯA CHẮC ĐÚNG — cần kiểm chứng độc lập): ${optionLetters[input.question.correctIndex] ?? input.question.correctIndex} (index=${input.question.correctIndex})`,
    `Giải thích cũ: ${input.question.explanation}`,
    `Trang nguồn hiện gắn: ${currentSourcePages}`,
    "",
    "=== PHẢN HỒI BÁO SAI CỦA NGƯỜI DÙNG ===",
    `Lý do: ${reasonLabel} (${input.flag.reasonCode})`,
    `Ghi chú của người dùng: ${input.flag.note?.trim() || "(Không có ghi chú thêm)"}`,
    "",
    "=== TÀI LIỆU PDF GỐC (CÁC ĐOẠN LIÊN QUAN) ===",
    pdfContext.formattedContext || "(Không tìm thấy đoạn văn bản PDF nào)",
    "",
    `=== BẰNG CHỨNG WEB SEARCH ===\n${webSection}`,
    "",
    "Hãy tự giải độc lập, đối chiếu kỹ mọi bằng chứng trên và trả về duy nhất JSON đúng schema.",
  ].join("\n");

  return { systemPrompt, userPrompt };
}

function extractGeminiGroundingWebSources(response: unknown): {
  webSources: VerificationWebSource[];
  searchQueries: string[];
} {
  const sources: VerificationWebSource[] = [];
  const seen = new Set<string>();
  const candidates = (response as {
    candidates?: Array<{
      groundingMetadata?: {
        webSearchQueries?: string[];
        groundingChunks?: Array<{
          web?: { uri?: string; title?: string };
        }>;
      };
    }>;
  })?.candidates;

  const metadata = candidates?.[0]?.groundingMetadata;
  const searchQueries = Array.isArray(metadata?.webSearchQueries)
    ? metadata.webSearchQueries.filter((q): q is string => typeof q === "string" && q.trim().length > 0)
    : [];

  const chunks = metadata?.groundingChunks ?? [];
  for (const chunk of chunks) {
    const url = chunk?.web?.uri?.trim();
    if (!url || seen.has(url)) continue;
    seen.add(url);
    sources.push({
      title: chunk?.web?.title?.trim() || url,
      url,
    });
    if (sources.length >= 6) break;
  }
  return { webSources: sources, searchQueries };
}

function finalizeVerificationOutput(params: {
  rawText: string;
  input: FlagVerificationInput;
  pdfContext: SelectedPdfContext;
  webSources: VerificationWebSource[];
  usedWebSearch: boolean;
  provider: LlmProviderName;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  latencyMs: number;
}): FlagVerificationResult {
  const parsedJson = extractJsonObjectFromText(params.rawText);
  const validated = llmVerdictSchema.parse(parsedJson);

  let revisedQuestion: RevisedQuestionPayload | null = null;
  let effectiveVerdict: "ACCEPTED_FIXED" | "REJECTED_VALID" = validated.verdict;

  if (validated.verdict === "ACCEPTED_FIXED") {
    if (!validated.revisedQuestion) {
      throw new Error("LLM returned ACCEPTED_FIXED without revisedQuestion");
    }
    const resolvedChunkIds = validated.revisedQuestion.sourceChunkAliases
      .map((alias) => params.pdfContext.aliasToChunk.get(alias.toUpperCase())?.id)
      .filter((id): id is string => Boolean(id));

    const fallbackChunkIds = params.input.question.sources.map((s) => s.chunkId);
    const uniqueSourceChunkIds = Array.from(
      new Set(resolvedChunkIds.length > 0 ? resolvedChunkIds : fallbackChunkIds),
    );

    revisedQuestion = {
      questionText: validated.revisedQuestion.questionText,
      options: validated.revisedQuestion.options as [string, string, string, string],
      correctIndex: validated.revisedQuestion.correctIndex,
      explanation: validated.revisedQuestion.explanation,
      sourceChunkIds: uniqueSourceChunkIds,
    };
  } else {
    effectiveVerdict = "REJECTED_VALID";
  }

  return {
    verdict: effectiveVerdict,
    verificationSummary: validated.verificationSummary,
    revisedQuestion,
    sources: {
      pdfPages: params.pdfContext.pdfPages.slice(0, 6),
      webSources: params.webSources.slice(0, 6),
      usedWebSearch: params.usedWebSearch,
    },
    provider: params.provider,
    model: params.model,
    inputTokens: params.inputTokens,
    outputTokens: params.outputTokens,
    cachedTokens: params.cachedTokens,
    latencyMs: params.latencyMs,
  };
}

async function runFallbackWebSearchForInput(
  input: FlagVerificationInput,
): Promise<WebSearchResult[]> {
  const query = buildSearchQueryFromQuestion(
    input.question.questionText,
    input.flag.note,
    input.question.options,
  );
  const technicalQuery = extractTechnicalEnglishQuery(
    input.question.questionText,
    input.flag.note,
    input.question.options,
  );
  return searchWebFallback(query, {
    language: detectQueryLanguage(input.question.questionText),
    technicalQuery,
  });
}

async function runGeminiVerification(
  input: FlagVerificationInput,
  pdfContext: SelectedPdfContext,
  model: string,
): Promise<FlagVerificationResult> {
  if (!env.GEMINI_API_KEY) {
    throw new Error("GEMINI_API_KEY is not configured");
  }
  const ai = new GoogleGenAI({ apiKey: env.GEMINI_API_KEY });
  const started = Date.now();

  let webResearchNotes = "";
  let webSources: VerificationWebSource[] = [];
  let fallbackWebResults: WebSearchResult[] = [];
  let stage1InputTokens = 0;
  let stage1OutputTokens = 0;
  let stage1CachedTokens = 0;

  // Stage 1: Natural-language Google Search Grounding (NEVER constrained by JSON mode so Gemini actually runs web search)
  try {
    const researchPrompt = buildWebResearchPrompt({ input, pdfContext });
    const researchResponse = await ai.models.generateContent({
      model,
      contents: researchPrompt,
      config: {
        temperature: 0.1,
        tools: [{ googleSearch: {} }],
      },
    });
    const extracted = extractGeminiGroundingWebSources(researchResponse);
    webSources = extracted.webSources;
    webResearchNotes = (researchResponse.text ?? "").trim().slice(0, 2200);
    stage1InputTokens = researchResponse.usageMetadata?.promptTokenCount ?? 0;
    stage1OutputTokens = researchResponse.usageMetadata?.candidatesTokenCount ?? 0;
    stage1CachedTokens = researchResponse.usageMetadata?.cachedContentTokenCount ?? 0;
  } catch {
    // Fall through to free multi-source technical web search below
  }

  // If Gemini Search Grounding failed or returned 0 web citations, run our multi-source fallback (MDN + StackOverflow + Wikipedia + DDG)
  if (webSources.length === 0) {
    fallbackWebResults = await runFallbackWebSearchForInput(input);
    webSources = fallbackWebResults.map((r) => ({ title: r.title, url: r.url }));
  }

  // Stage 2: Independent fact-check & structured JSON verdict grounded on BOTH PDF chunks + real Web Search results
  const { systemPrompt, userPrompt } = buildVerificationPrompts({
    input,
    pdfContext,
    webResearchNotes,
    fallbackWebResults,
  });

  const verdictResponse = await ai.models.generateContent({
    model,
    contents: userPrompt,
    config: {
      systemInstruction: systemPrompt,
      responseMimeType: "application/json",
      temperature: 0.15,
    },
  });

  const latencyMs = Date.now() - started;
  const usage = verdictResponse.usageMetadata;

  return finalizeVerificationOutput({
    rawText: verdictResponse.text ?? "",
    input,
    pdfContext,
    webSources,
    usedWebSearch: webSources.length > 0,
    provider: "gemini",
    model,
    inputTokens: stage1InputTokens + (usage?.promptTokenCount ?? 0),
    outputTokens: stage1OutputTokens + (usage?.candidatesTokenCount ?? 0),
    cachedTokens: stage1CachedTokens + (usage?.cachedContentTokenCount ?? 0),
    latencyMs,
  });
}

async function runOpenRouterVerification(
  input: FlagVerificationInput,
  pdfContext: SelectedPdfContext,
  model: string,
): Promise<FlagVerificationResult> {
  if (!env.OPENROUTER_API_KEY) {
    throw new Error("OPENROUTER_API_KEY is not configured");
  }

  const webResults = await runFallbackWebSearchForInput(input);
  const { systemPrompt, userPrompt } = buildVerificationPrompts({
    input,
    pdfContext,
    fallbackWebResults: webResults,
  });

  const signal =
    typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
      ? AbortSignal.timeout(OPENROUTER_TIMEOUT_MS)
      : undefined;

  const started = Date.now();
  const response = await fetch(OPENROUTER_API_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
      "Content-Type": "application/json",
      "HTTP-Referer": "https://duoquiz.app",
      "X-Title": "DuoQuiz Flag Verifier",
    },
    body: JSON.stringify({
      model,
      temperature: 0.15,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
    }),
    ...(signal ? { signal } : {}),
  });

  if (!response.ok) {
    throw new Error(`OpenRouter verification failed (${response.status})`);
  }

  const data = (await response.json()) as {
    choices?: Array<{ message?: { content?: string | Array<{ type?: string; text?: string }> } }>;
    usage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
      prompt_tokens_details?: { cached_tokens?: number };
    };
    error?: { message?: string };
  };
  if (data.error) {
    throw new Error(`OpenRouter verification error: ${data.error.message ?? "unknown"}`);
  }

  const content = data.choices?.[0]?.message?.content;
  const rawText =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content
            .filter((p) => p?.type === "text" && typeof p.text === "string")
            .map((p) => p.text ?? "")
            .join("")
        : "";

  return finalizeVerificationOutput({
    rawText,
    input,
    pdfContext,
    webSources: webResults.map((r) => ({ title: r.title, url: r.url })),
    usedWebSearch: webResults.length > 0,
    provider: "openrouter",
    model,
    inputTokens: data.usage?.prompt_tokens ?? 0,
    outputTokens: data.usage?.completion_tokens ?? 0,
    cachedTokens: data.usage?.prompt_tokens_details?.cached_tokens ?? 0,
    latencyMs: Date.now() - started,
  });
}

async function runOpenAiVerification(
  input: FlagVerificationInput,
  pdfContext: SelectedPdfContext,
  model: string,
): Promise<FlagVerificationResult> {
  if (!env.OPENAI_API_KEY) {
    throw new Error("OPENAI_API_KEY is not configured");
  }
  const webResults = await runFallbackWebSearchForInput(input);
  const { systemPrompt, userPrompt } = buildVerificationPrompts({
    input,
    pdfContext,
    fallbackWebResults: webResults,
  });

  const client = new OpenAI({ apiKey: env.OPENAI_API_KEY });
  const started = Date.now();
  const completion = await client.chat.completions.create({
    model,
    temperature: 0.15,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
  });

  return finalizeVerificationOutput({
    rawText: completion.choices[0]?.message?.content ?? "",
    input,
    pdfContext,
    webSources: webResults.map((r) => ({ title: r.title, url: r.url })),
    usedWebSearch: webResults.length > 0,
    provider: "openai",
    model,
    inputTokens: completion.usage?.prompt_tokens ?? 0,
    outputTokens: completion.usage?.completion_tokens ?? 0,
    cachedTokens: 0,
    latencyMs: Date.now() - started,
  });
}

function runFakeVerification(
  input: FlagVerificationInput,
  pdfContext: SelectedPdfContext,
): FlagVerificationResult {
  const noteLower = (input.flag.note ?? "").toLowerCase();
  const shouldKeepOriginal =
    noteLower.includes("valid_original") || input.flag.reasonCode === "OTHER";

  const webSources: VerificationWebSource[] = [
    {
      title: "DuoQuiz Academic Verification Reference",
      url: "https://en.wikipedia.org/wiki/Fact-checking",
    },
  ];

  if (shouldKeepOriginal) {
    return {
      verdict: "REJECTED_VALID",
      verificationSummary:
        "Đã đối chiếu lại tài liệu PDF gốc và nguồn tham khảo trên web: câu hỏi và đáp án gốc hoàn toàn chính xác nên được giữ nguyên.",
      revisedQuestion: null,
      sources: {
        pdfPages: pdfContext.pdfPages.slice(0, 4),
        webSources,
        usedWebSearch: true,
      },
      provider: "fake",
      model: "fake-quiz-v1",
      inputTokens: 420,
      outputTokens: 120,
      cachedTokens: 0,
      latencyMs: 15,
    };
  }

  const firstChunkId =
    pdfContext.selectedChunks[0]?.id ?? input.question.sources[0]?.chunkId ?? "";
  const revisedCorrectIndex = (input.question.correctIndex + 1) % 4;
  const revisedOptions = input.question.options.map((opt, idx) =>
    idx === revisedCorrectIndex ? `${opt} (đã chuẩn hóa)` : opt,
  ) as [string, string, string, string];

  return {
    verdict: "ACCEPTED_FIXED",
    verificationSummary:
      "Đã đối chiếu lại tài liệu PDF gốc và kết quả tìm kiếm web: phản hồi hợp lý, câu hỏi và đáp án đã được hiệu chỉnh chính xác hơn.",
    revisedQuestion: {
      questionText: `${input.question.questionText.replace(/\s*\(đã đối chứng\)$/i, "")} (đã đối chứng)`,
      options: revisedOptions,
      correctIndex: revisedCorrectIndex,
      explanation: `${input.question.explanation} Đã được đối chứng lại với tài liệu gốc và kiến thức chuẩn.`,
      sourceChunkIds: firstChunkId ? [firstChunkId] : [],
    },
    sources: {
      pdfPages: pdfContext.pdfPages.slice(0, 4),
      webSources,
      usedWebSearch: true,
    },
    provider: "fake",
    model: "fake-quiz-v1",
    inputTokens: 560,
    outputTokens: 210,
    cachedTokens: 0,
    latencyMs: 20,
  };
}

export async function verifyFlaggedQuestionWithLlm(
  input: FlagVerificationInput,
): Promise<FlagVerificationResult> {
  const provider = input.provider ?? env.LLM_PROVIDER;
  const pdfContext = selectRelevantPdfChunks({
    questionText: input.question.questionText,
    options: input.question.options,
    currentSources: input.question.sources,
    flagNote: input.flag.note,
    allChunks: input.documentChunks,
  });

  if (provider === "fake") {
    return runFakeVerification(input, pdfContext);
  }

  const attempts: Array<() => Promise<FlagVerificationResult>> = [];

  if (provider === "gemini") {
    const primaryModel = input.model ?? env.LLM_MODEL;
    attempts.push(() => runGeminiVerification(input, pdfContext, primaryModel));
    if (env.LLM_FALLBACK_MODEL && env.LLM_FALLBACK_MODEL !== primaryModel) {
      attempts.push(() => runGeminiVerification(input, pdfContext, env.LLM_FALLBACK_MODEL));
    }
    if (env.OPENROUTER_API_KEY) {
      attempts.push(() =>
        runOpenRouterVerification(input, pdfContext, env.OPENROUTER_QUIZ_MODEL),
      );
    }
  } else if (provider === "openrouter") {
    const primaryModel = input.model ?? env.OPENROUTER_QUIZ_MODEL;
    attempts.push(() => runOpenRouterVerification(input, pdfContext, primaryModel));
    if (
      env.OPENROUTER_QUIZ_FALLBACK_MODEL &&
      env.OPENROUTER_QUIZ_FALLBACK_MODEL !== primaryModel
    ) {
      attempts.push(() =>
        runOpenRouterVerification(input, pdfContext, env.OPENROUTER_QUIZ_FALLBACK_MODEL),
      );
    }
    if (env.GEMINI_API_KEY) {
      attempts.push(() => runGeminiVerification(input, pdfContext, env.LLM_MODEL));
    }
  } else if (provider === "openai") {
    const primaryModel = input.model ?? env.LLM_MODEL;
    attempts.push(() => runOpenAiVerification(input, pdfContext, primaryModel));
  }

  let lastError: unknown;
  for (const run of attempts) {
    try {
      return await run();
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error("Không thể đối chứng câu hỏi với mô hình AI lúc này.");
}

