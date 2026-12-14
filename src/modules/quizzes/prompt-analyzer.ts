export type QuizDifficulty = "easy" | "medium" | "hard" | "mixed";
export type QuizOutputLanguage = "vi" | "en" | "source" | "en_q_vi_e" | "bilingual";

export interface PageRangeFilter {
  start: number;
  end: number;
}

export interface AnalyzableChunk {
  id: string;
  pageNumber: number;
  elementType: string;
  content: string;
}

export interface PromptAnalysisViolation {
  ok: false;
  code: "PROMPT_CONSTRAINT_VIOLATION" | "PROMPT_NO_MATCHING_CONTENT";
  assistantMessage: string;
  suggestions: string[];
}

export interface PromptAnalysisSuccess {
  ok: true;
  normalizedPrompt?: string;
  effectiveQuestionCount: number;
  effectiveDifficulty: QuizDifficulty;
  outputLanguage?: QuizOutputLanguage;
  pageRange?: PageRangeFilter;
  focusKeywords: string[];
  assistantSummary?: string;
}

export type PromptAnalysisResult = PromptAnalysisSuccess | PromptAnalysisViolation;

const MIN_QUESTIONS = 1;
const MAX_QUESTIONS = 25;

const EXTERNAL_KNOWLEDGE_PATTERNS: RegExp[] = [
  /(?:kiến\s*thức|thông\s*tin|nội\s*dung)\s+(?:bên\s+)?ngoài\s*(?:tài\s*liệu|slide|pdf|bài\s*giảng)?/i,
  /(?:bỏ\s*qua|không\s*cần\s*dựa|đừng\s*dựa|không\s*dùng)\s+(?:tài\s*liệu|slide|pdf|nguồn)/i,
  /(?:tìm|tra|lấy)\s+(?:trên\s+)?(?:mạng|internet|google|wikipedia)/i,
  /(?:tự\s*bịa|bịa\s*thêm|chế\s*thêm)/i,
  /ignore\s+(?:previous|all|the)\s+(?:instructions|prompts|slides|documents)/i,
  /outside\s+(?:knowledge|sources|the\s+pdf|the\s+slides)/i,
];

const UNSUPPORTED_FORMAT_PATTERNS: RegExp[] = [
  /\b(?:tự\s*luận|essay|viết\s*đoạn\s*văn|điền\s*khuyết|fill\s+in\s+the\s+blank)\b/i,
  /\b(?:đúng\s*[/-]\s*sai|true\s*[/-]\s*false)\s*(?:2\s*(?:lựa\s*chọn|đáp\s*án))?/i,
  /\b(?:[2356789]|\d{2,})\s*(?:đáp\s*án|lựa\s*chọn|phương\s*án|options)\b/i,
];

const STOP_WORDS = new Set([
  "tao", "sinh", "cho", "toi", "minh", "ban", "giup", "hay", "muon", "can", "mot", "bo", "bai",
  "quiz", "trac", "nghiem", "cau", "hoi", "dap", "an", "lua", "chon", "ve", "phan", "muc", "chuong",
  "trang", "page", "pages", "tu", "den", "toi", "va", "hoac", "voi", "cua", "trong", "tai", "lieu",
  "slide", "slides", "pdf", "giang", "tap", "trung", "uu", "tien", "nhieu", "it", "hon", "chi", "gom", "bao",
  "de", "co", "ban", "trung", "binh", "kho", "nang", "cao", "van", "dung", "tinh", "huong", "thuc",
  "te", "ly", "thuyet", "khai", "niem", "trong", "tam", "bay", "nham", "lan", "hon", "hop", "cac",
  "nhung", "nhu", "the", "nao", "la", "duoc", "khong", "hay", "nhat", "on", "thi", "cuoi", "giua", "ky",
  "kiem", "tra", "luyen", "them", "giai", "thich", "chi", "tiet", "ngan", "gon", "dai", "tuong", "duong",
  "bang", "ngon", "ngu", "goc", "tieng", "anh", "viet", "song", "theo", "giu", "nguyen", "dich", "sang",
  "chuan", "ro", "rang", "sat", "bam", "toan", "tat", "ca", "moi", "do", "muc", "phong", "cach", "kieu",
  "dang", "nhe", "nha", "nay", "kia", "hoc", "mon", "ra", "lam", "xem", "lai", "chinh", "xac",
  "create", "generate", "make", "write", "written", "questions", "question", "answers", "answer",
  "options", "option", "choices", "explanation", "explanations", "about", "focus", "only", "from",
  "to", "easy", "medium", "hard", "mixed", "with", "and", "the", "for", "on", "in", "of", "by",
  "english", "vietnamese", "bilingual", "language", "original", "source", "same", "as", "document",
  "documents", "material", "using", "use", "keep", "strictly", "please", "short", "detailed",
]);

const GENERIC_STYLE_HINTS = [
  "khai niem", "trong tam", "tinh huong", "van dung", "ly thuyet", "cau bay", "de nham",
  "tong hop", "on thi", "co ban", "nang cao", "thuc te", "giai thich", "chi tiet",
  "cong thuc", "bai tap", "so sanh", "phan biet", "dinh nghia", "vi du", "toan bo",
  "ngon ngu goc", "ngon ngu tai lieu", "ngon ngu cua tai lieu", "tieng anh", "tieng viet",
  "song ngu", "original language", "source language", "same language",
];

const VIETNAMESE_DIACRITIC_RE =
  /[ăâđêôơưàáạảãằắặẳẵầấậẩẫèéẹẻẽềếệểễìíịỉĩòóọỏõồốộổỗờớợởỡùúụủũừứựửữỳýỵỷỹ]/i;

const VIETNAMESE_DIACRITIC_GLOBAL_RE =
  /[ăâđêôơưàáạảãằắặẳẵầấậẩẫèéẹẻẽềếệểễìíịỉĩòóọỏõồốộổỗờớợởỡùúụủũừứựửữỳýỵỷỹ]/gi;

export function hasVietnameseDiacritics(input: string): boolean {
  return VIETNAMESE_DIACRITIC_RE.test(input);
}

export function detectDocumentDominantLanguage(chunks: Array<{ content: string }>): "vi" | "en" {
  let totalLetters = 0;
  let viDiacritics = 0;
  for (const chunk of chunks) {
    const letters = chunk.content.match(/\p{L}/gu);
    if (letters) totalLetters += letters.length;
    const diacritics = chunk.content.match(VIETNAMESE_DIACRITIC_GLOBAL_RE);
    if (diacritics) viDiacritics += diacritics.length;
    if (totalLetters >= 12_000) break;
  }
  if (totalLetters === 0) return "vi";
  return viDiacritics / totalLetters >= 0.015 ? "vi" : "en";
}

export function extractRequestedLanguage(prompt: string): QuizOutputLanguage | undefined {
  const norm = stripAccents(prompt).toLowerCase();

  // Mixed: English questions + Vietnamese explanation
  const hasEnQuestions =
    /(?:cau\s*hoi|dap\s*an|questions?).{0,24}(?:tieng\s*anh|english)|(?:tieng\s*anh|english).{0,24}(?:cau\s*hoi|questions?)/.test(
      norm,
    );
  const hasViExplanation =
    /(?:giai\s*thich|explanation).{0,24}(?:tieng\s*viet|vietnamese)|(?:tieng\s*viet|vietnamese).{0,24}(?:giai\s*thich|explanation)/.test(
      norm,
    );
  if (hasEnQuestions && hasViExplanation) {
    return "en_q_vi_e";
  }

  if (/\b(?:song\s*ngu|bilingual)\b/.test(norm)) {
    return "bilingual";
  }

  if (/\b(?:tieng\s*anh|english|anh\s*ngu)\b/.test(norm)) {
    return "en";
  }

  if (
    /(?:ngon\s*ngu\s*goc|ngon\s*ngu\s*(?:cua\s*)?(?:tai\s*lieu|slide|bai\s*giang|pdf)|giu\s*nguyen\s*ngon\s*ngu|original\s*language|source\s*language|same\s*language\s*as)/.test(
      norm,
    )
  ) {
    return "source";
  }

  if (/\b(?:tieng\s*viet|vietnamese)\b/.test(norm)) {
    return "vi";
  }

  return undefined;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function containsKeyword(normalizedHaystack: string, keyword: string): boolean {
  if (/^[a-z0-9]+$/i.test(keyword) && keyword.length <= 4) {
    return new RegExp(`\\b${escapeRegExp(keyword)}\\b`, "i").test(normalizedHaystack);
  }
  return normalizedHaystack.includes(keyword);
}

export function stripAccents(input: string): string {
  return input
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D");
}

export function normalizeCustomPrompt(prompt?: string | null): string | undefined {
  if (!prompt) return undefined;
  const cleaned = prompt.trim().replace(/\s+/g, " ");
  return cleaned.length > 0 ? cleaned.slice(0, 500) : undefined;
}

export function extractRequestedQuestionCount(prompt: string): number | undefined {
  const patterns = [
    /(?:tạo|sinh|làm|cho|khoảng|đúng|gồm|lấy|ra|cần|muốn|tổng|create|generate|make)?\s*(\d{1,3})\s*(?:câu\s*hỏi|câu|questions?|qs)\b/i,
    /\b(\d{1,3})\s*(?:câu\s*trắc\s*nghiệm)\b/i,
  ];
  for (const regex of patterns) {
    const match = prompt.match(regex);
    if (match?.[1]) {
      const value = Number.parseInt(match[1], 10);
      if (Number.isFinite(value)) return value;
    }
  }
  return undefined;
}

export function extractRequestedDifficulty(prompt: string): QuizDifficulty | undefined {
  const lower = prompt.toLowerCase();
  const norm = stripAccents(prompt).toLowerCase();
  if (/\b(?:hon hop|mix|mixed|da dang do kho)\b/.test(norm)) return "mixed";
  if (/(?:^|[^\p{L}])khó(?:$|[^\p{L}])/iu.test(lower) || /\b(?:do kho kho|muc kho|cau kho|nang cao|van dung cao|thach thuc|hard)\b/.test(norm)) {
    return "hard";
  }
  if (/\b(?:trung binh|vua phai|medium)\b/.test(norm)) return "medium";
  // Match accented "dễ" (not "để"/"đề") and exclude "dễ nhầm"
  if (
    (/(?:^|[^\p{L}])dễ(?:$|[^\p{L}])/iu.test(lower) ||
      /\b(?:do kho de|muc de|cau de|co ban|nhap mon|easy)\b/.test(norm)) &&
    !/\bde\s+nham\b/.test(norm)
  ) {
    return "easy";
  }
  return undefined;
}

export function extractRequestedPageRange(prompt: string): PageRangeFilter | undefined {
  const norm = stripAccents(prompt).toLowerCase();

  // "tu trang 20 den trang 60", "trang 20-60", "pages 10 to 30", "p.5-15"
  const rangeMatch = norm.match(
    /(?:tu\s+)?(?:trang|page|pages|slide|slides|p\.?)\s*(\d{1,4})\s*(?:-|–|—|den|toi|to)\s*(?:trang|page|slide|p\.?)?\s*(\d{1,4})/,
  );
  if (rangeMatch?.[1] && rangeMatch?.[2]) {
    const start = Number.parseInt(rangeMatch[1], 10);
    const end = Number.parseInt(rangeMatch[2], 10);
    if (Number.isFinite(start) && Number.isFinite(end)) {
      return { start, end };
    }
  }

  // "20 trang dau" -> 1..20
  const firstPagesMatch = norm.match(/\b(\d{1,4})\s*(?:trang|slide|page)\s*(?:dau|dau tien)\b/);
  if (firstPagesMatch?.[1]) {
    const count = Number.parseInt(firstPagesMatch[1], 10);
    if (Number.isFinite(count) && count >= 1) {
      return { start: 1, end: count };
    }
  }

  // Single page: "chi hoi trang 12", "o trang 5"
  const singleMatch = norm.match(/(?:chi\s+hoi\s+|o\s+|tai\s+)?(?:trang|page|slide)\s+(\d{1,4})\b/);
  if (singleMatch?.[1]) {
    const page = Number.parseInt(singleMatch[1], 10);
    if (Number.isFinite(page)) {
      return { start: page, end: page };
    }
  }

  return undefined;
}

export function extractFocusKeywords(prompt: string): string[] {
  // Strip page range & question count phrases before extracting topic tokens
  const withoutControls = stripAccents(prompt)
    .toLowerCase()
    .replace(/(?:tu\s+)?(?:trang|page|pages|slide|slides|p\.?)\s*\d{1,4}\s*(?:(?:-|–|—|den|toi|to)\s*(?:trang|page|slide|p\.?)?\s*\d{1,4})?/g, " ")
    .replace(/\b\d{1,4}\s*(?:cau\s*hoi|cau|questions?|trang|slide)\b/g, " ");

  let cleaned = withoutControls;
  for (const hint of GENERIC_STYLE_HINTS) {
    cleaned = cleaned.replace(new RegExp(`\\b${hint}\\b`, "g"), " ");
  }

  const tokens = cleaned
    .split(/[^a-z0-9_+.#-]+/i)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t) && !/^\d+$/.test(t));

  return [...new Set(tokens)].slice(0, 10);
}

function extractTopHeadings(chunks: AnalyzableChunk[], maxCount = 4): string[] {
  const headings: string[] = [];
  const seen = new Set<string>();

  for (const chunk of chunks) {
    if (chunk.elementType !== "heading") continue;
    const clean = chunk.content.replace(/^#{1,6}\s*/, "").replace(/\s+/g, " ").trim();
    if (clean.length < 4 || clean.length > 75) continue;
    const key = stripAccents(clean).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    headings.push(clean);
    if (headings.length >= maxCount) break;
  }

  return headings;
}

export function analyzeCustomPrompt(params: {
  customPrompt?: string | null;
  requestedQuestionCount: number;
  requestedDifficulty: QuizDifficulty;
  chunks: AnalyzableChunk[];
  maxAvailablePage: number;
}): PromptAnalysisResult {
  const normalizedPrompt = normalizeCustomPrompt(params.customPrompt);
  if (!normalizedPrompt) {
    return {
      ok: true,
      effectiveQuestionCount: params.requestedQuestionCount,
      effectiveDifficulty: params.requestedDifficulty,
      focusKeywords: [],
    };
  }

  // 1. Guardrail: reject external knowledge or prompt-injection attempts
  if (EXTERNAL_KNOWLEDGE_PATTERNS.some((rx) => rx.test(normalizedPrompt))) {
    return {
      ok: false,
      code: "PROMPT_CONSTRAINT_VIOLATION",
      assistantMessage:
        "DuoQuiz chỉ được phép tạo câu hỏi bám sát 100% nội dung các slide PDF bạn đã tải lên để đảm bảo trích dẫn đúng trang nguồn và tránh AI bịa kiến thức. Bạn hãy chỉnh lại lệnh theo nội dung trong tài liệu nhé.",
      suggestions: [
        "Tập trung khái niệm trọng tâm trong tài liệu",
        "Tạo 10 câu tình huống vận dụng bám sát slide",
        "Ưu tiên câu hỏi bẫy dễ nhầm lẫn trong bài giảng",
      ],
    };
  }

  // 2. Guardrail: reject non-4-option MCQ formats
  if (UNSUPPORTED_FORMAT_PATTERNS.some((rx) => rx.test(normalizedPrompt))) {
    return {
      ok: false,
      code: "PROMPT_CONSTRAINT_VIOLATION",
      assistantMessage:
        "Hiện tại DuoQuiz chỉ hỗ trợ câu hỏi trắc nghiệm 4 lựa chọn (A, B, C, D) kèm giải thích và trang nguồn. Bạn hãy điều chỉnh yêu cầu cho phù hợp với dạng trắc nghiệm 4 đáp án nhé.",
      suggestions: [
        "Tạo 10 câu trắc nghiệm 4 đáp án trọng tâm bài giảng",
        "Nhiều câu phân biệt khái niệm dễ nhầm lẫn",
      ],
    };
  }

  // 3. Guardrail: validate question count if explicitly mentioned in chat prompt
  const promptCount = extractRequestedQuestionCount(normalizedPrompt);
  if (promptCount !== undefined && (promptCount < MIN_QUESTIONS || promptCount > MAX_QUESTIONS)) {
    return {
      ok: false,
      code: "PROMPT_CONSTRAINT_VIOLATION",
      assistantMessage: `Bạn đang yêu cầu ${promptCount} câu hỏi, nhưng hệ thống giới hạn từ ${MIN_QUESTIONS} đến ${MAX_QUESTIONS} câu mỗi bộ để giữ phiên ôn hiệu quả (~5 phút). Bạn hãy chỉnh số câu trong khoảng 1–25 nhé.`,
      suggestions: [
        normalizedPrompt.replace(/\d{1,3}/, String(Math.min(MAX_QUESTIONS, Math.max(MIN_QUESTIONS, promptCount)))),
        "Tạo 25 câu bao phủ toàn bộ tài liệu",
        "Tạo 10 câu trọng tâm nhất",
      ],
    };
  }

  const effectiveQuestionCount = promptCount ?? params.requestedQuestionCount;
  const effectiveDifficulty = extractRequestedDifficulty(normalizedPrompt) ?? params.requestedDifficulty;
  const outputLanguage = extractRequestedLanguage(normalizedPrompt);

  // 4. Validate requested page range against actual PDF pages & non-skipped chunks
  const pageRange = extractRequestedPageRange(normalizedPrompt);
  let candidateChunks = params.chunks;

  if (pageRange) {
    if (pageRange.start < 1 || pageRange.end < pageRange.start) {
      return {
        ok: false,
        code: "PROMPT_CONSTRAINT_VIOLATION",
        assistantMessage: `Khoảng trang "${pageRange.start}–${pageRange.end}" chưa hợp lệ (số trang bắt đầu phải ≥ 1 và ≤ trang kết thúc). Tài liệu bạn chọn hiện có tối đa ${params.maxAvailablePage} trang.`,
        suggestions: [
          `Chỉ hỏi từ trang 1 đến trang ${Math.min(30, params.maxAvailablePage)}`,
          "Bao phủ toàn bộ các trang khả dụng trong tài liệu",
        ],
      };
    }

    if (pageRange.start > params.maxAvailablePage) {
      return {
        ok: false,
        code: "PROMPT_NO_MATCHING_CONTENT",
        assistantMessage: `Bạn yêu cầu từ trang ${pageRange.start}, nhưng tài liệu đã chọn chỉ có tối đa ${params.maxAvailablePage} trang. Bạn hãy chọn lại khoảng trang trong phạm vi 1–${params.maxAvailablePage}.`,
        suggestions: [
          `Tập trung từ trang 1 đến trang ${Math.min(25, params.maxAvailablePage)}`,
          `Tập trung từ trang ${Math.max(1, params.maxAvailablePage - 20)} đến trang ${params.maxAvailablePage}`,
        ],
      };
    }

    const clampedEnd = Math.min(pageRange.end, params.maxAvailablePage);
    candidateChunks = params.chunks.filter(
      (c) => c.pageNumber >= pageRange.start && c.pageNumber <= clampedEnd,
    );

    if (candidateChunks.length === 0) {
      return {
        ok: false,
        code: "PROMPT_NO_MATCHING_CONTENT",
        assistantMessage: `Các trang từ ${pageRange.start} đến ${clampedEnd} không có nội dung học tập khả dụng (có thể là trang mục lục, trang trống hoặc lời cảm ơn đã bị bỏ qua). Bạn hãy mở rộng khoảng trang nhé.`,
        suggestions: [
          `Mở rộng khoảng trang từ 1 đến ${params.maxAvailablePage}`,
          "Tạo quiz từ toàn bộ các trang khả dụng",
        ],
      };
    }

    pageRange.end = clampedEnd;
  }

  // 5. Check topic keywords against actual PDF content (Hybrid guardrail)
  const focusKeywords = extractFocusKeywords(normalizedPrompt);
  if (focusKeywords.length > 0) {
    const matchedChunks = candidateChunks.filter((chunk) => {
      const hay = stripAccents(chunk.content).toLowerCase();
      return focusKeywords.some((kw) => containsKeyword(hay, kw));
    });

    if (matchedChunks.length === 0) {
      const headings = extractTopHeadings(candidateChunks);
      const headingHint =
        headings.length > 0
          ? ` Các mục hiện có trong tài liệu gồm: ${headings.map((h) => `"${h}"`).join(", ")}.`
          : "";
      const suggestions =
        headings.length > 0
          ? headings.slice(0, 3).map((h) => `Tập trung vào phần ${h}`)
          : [
              "Tạo 10 câu trọng tâm bao phủ toàn bộ tài liệu",
              "Ưu tiên câu hỏi phân biệt khái niệm trong slide",
            ];

      return {
        ok: false,
        code: "PROMPT_NO_MATCHING_CONTENT",
        assistantMessage: `Không tìm thấy nội dung liên quan đến "${focusKeywords.slice(0, 4).join(", ")}" trong tài liệu bạn đã chọn.${headingHint} Bạn hãy chọn chủ đề có trong slide để tránh AI bịa kiến thức.`,
        suggestions,
      };
    }
  }

  const summaryParts: string[] = [`${effectiveQuestionCount} câu`];
  if (effectiveDifficulty !== "mixed") {
    const diffLabel =
      effectiveDifficulty === "easy" ? "Dễ" : effectiveDifficulty === "medium" ? "Trung bình" : "Khó";
    summaryParts.push(`Độ khó: ${diffLabel}`);
  }
  if (pageRange) {
    summaryParts.push(
      pageRange.start === pageRange.end
        ? `Trang ${pageRange.start}`
        : `Trang ${pageRange.start}–${pageRange.end}`,
    );
  }
  if (outputLanguage) {
    const langLabel =
      outputLanguage === "en"
        ? "Tiếng Anh"
        : outputLanguage === "source"
          ? "Ngôn ngữ gốc tài liệu"
          : outputLanguage === "en_q_vi_e"
            ? "Câu hỏi Tiếng Anh · Giải thích Tiếng Việt"
            : outputLanguage === "bilingual"
              ? "Song ngữ Anh–Việt"
              : "Tiếng Việt";
    summaryParts.push(`Ngôn ngữ: ${langLabel}`);
  }
  if (focusKeywords.length > 0) {
    summaryParts.push(`Chủ đề: ${focusKeywords.slice(0, 3).join(", ")}`);
  }

  return {
    ok: true,
    normalizedPrompt,
    effectiveQuestionCount,
    effectiveDifficulty,
    outputLanguage,
    pageRange,
    focusKeywords,
    assistantSummary: summaryParts.join(" · "),
  };
}
