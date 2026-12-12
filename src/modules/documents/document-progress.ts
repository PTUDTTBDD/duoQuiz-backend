import { redis } from "../../config/redis.js";

const PROGRESS_KEY_PREFIX = "doc:progress:";
const PROGRESS_TTL_SECONDS = 3600;

export interface LiveDocumentProgress {
  percent: number;
  stage: string;
  stageLabel: string;
  processedPages: number;
  totalPages: number;
  updatedAt: string;
}

function progressKey(documentId: string): string {
  return `${PROGRESS_KEY_PREFIX}${documentId}`;
}

export async function getLiveDocumentProgress(documentId: string): Promise<LiveDocumentProgress | null> {
  if (typeof redis?.get !== "function") return null;
  try {
    const raw = await redis.get(progressKey(documentId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LiveDocumentProgress>;
    if (typeof parsed.percent !== "number" || !Number.isFinite(parsed.percent)) {
      return null;
    }
    return {
      percent: Math.max(0, Math.min(99, Math.round(parsed.percent))),
      stage: typeof parsed.stage === "string" ? parsed.stage : "PARSING_CONTENT",
      stageLabel: typeof parsed.stageLabel === "string" ? parsed.stageLabel : "",
      processedPages: typeof parsed.processedPages === "number" && Number.isFinite(parsed.processedPages) ? Math.max(0, Math.round(parsed.processedPages)) : 0,
      totalPages: typeof parsed.totalPages === "number" && Number.isFinite(parsed.totalPages) ? Math.max(0, Math.round(parsed.totalPages)) : 0,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export async function setLiveDocumentProgress(
  documentId: string,
  progress: Omit<LiveDocumentProgress, "updatedAt">,
): Promise<void> {
  if (typeof redis?.set !== "function") return;
  try {
    const payload: LiveDocumentProgress = {
      ...progress,
      percent: Math.max(0, Math.min(99, Math.round(progress.percent))),
      updatedAt: new Date().toISOString(),
    };
    await redis.set(progressKey(documentId), JSON.stringify(payload), "EX", PROGRESS_TTL_SECONDS);
  } catch {
    // Best-effort live progress; never fail processing
  }
}

export async function clearLiveDocumentProgress(documentId: string): Promise<void> {
  if (typeof redis?.del !== "function") return;
  try {
    await redis.del(progressKey(documentId));
  } catch {
    // Best-effort cleanup
  }
}

