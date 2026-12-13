import { sha256 } from "../../utils/hash.js";

export interface QuizCacheKeyParams {
  documentSha256List: string[];
  questionCount: number;
  difficulty: string;
  promptVersion: string;
  modelPolicyVersion: string;
  customPrompt?: string;
}

export function computeDocumentSetHash(documentSha256List: string[]): string {
  const normalized = [...documentSha256List].map((h) => h.trim().toLowerCase()).sort();
  return sha256(normalized.join("\n"));
}

export function computeQuizCacheKey(params: QuizCacheKeyParams): {
  documentSetHash: string;
  cacheKey: string;
} {
  const documentSetHash = computeDocumentSetHash(params.documentSha256List);
  const parts = [
    documentSetHash,
    String(params.questionCount),
    params.difficulty.trim().toLowerCase(),
    params.promptVersion.trim(),
    params.modelPolicyVersion.trim(),
  ];
  const normalizedPrompt = params.customPrompt?.trim().replace(/\s+/g, " ").toLowerCase();
  if (normalizedPrompt) {
    parts.push(`prompt:${normalizedPrompt}`);
  }
  const rawKey = parts.join("|");

  return {
    documentSetHash,
    cacheKey: sha256(rawKey),
  };
}

