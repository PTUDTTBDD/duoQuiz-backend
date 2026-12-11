export interface PromptChunk {
  id: string;
  documentId: string;
  documentName: string;
  pageNumber: number;
  elementType: string;
  content: string;
}

export const MAX_PROMPT_CONTENT_CHARS = 36_000;

export function selectChunksWithinBudget(
  chunks: PromptChunk[],
  maxChars: number = MAX_PROMPT_CONTENT_CHARS,
): PromptChunk[] {
  const selected: PromptChunk[] = [];
  let totalChars = 0;

  for (const chunk of chunks) {
    const trimmed = chunk.content.trim();
    if (!trimmed) continue;
    const nextLength = totalChars + trimmed.length;
    if (nextLength > maxChars && selected.length > 0) break;
    selected.push({ ...chunk, content: trimmed.slice(0, maxChars) });
    totalChars = nextLength;
    if (totalChars >= maxChars) break;
  }

  return selected;
}

export function buildQuizGenerationPrompt(params: {
  subjectName: string;
  questionCount: number;
  difficulty: string;
  chunks: PromptChunk[];
}): { systemPrompt: string; userPrompt: string; usedChunkIds: Set<string> } {
  const budgeted = selectChunksWithinBudget(params.chunks);
  const usedChunkIds = new Set(budgeted.map((c) => c.id));

  const systemPrompt = [
    "Bạn là trợ lý tạo câu hỏi trắc nghiệm ôn tập từ slide bài giảng của sinh viên.",
    "Chỉ sử dụng thông tin có trong các đoạn nguồn (chunks) được cung cấp, không bịa kiến thức ngoài tài liệu.",
    "Trả về DUY NHẤT một JSON object hợp lệ (không markdown, không giải thích ngoài JSON) theo cấu trúc:",
    `{ "questions": [ { "questionText": string, "options": [string, string, string, string], "correctIndex": 0|1|2|3, "explanation": string, "difficulty": "easy"|"medium"|"hard", "sourceChunkIds": [string] } ] }`,
    "Quy tắc bắt buộc:",
    `- Tạo chính xác ${params.questionCount} câu hỏi.`,
    "- Mỗi câu có đúng 4 phương án không rỗng và không trùng lặp ý/chữ.",
    "- correctIndex nằm trong khoảng 0..3.",
    "- sourceChunkIds chỉ chứa các chunkId thật sự có trong danh sách nguồn bên dưới.",
  ].join("\n");

  const sections = budgeted.map(
    (c) => `[chunkId=${c.id} | doc=${c.documentName} | page=${c.pageNumber} | type=${c.elementType}]\n${c.content}`,
  );

  const userPrompt = [
    `Môn học: ${params.subjectName}`,
    `Số câu hỏi yêu cầu: ${params.questionCount}`,
    `Độ khó ưu tiên: ${params.difficulty}`,
    "",
    "Danh sách nguồn (chunks):",
    sections.join("\n\n---\n\n"),
  ].join("\n");

  return { systemPrompt, userPrompt, usedChunkIds };
}
