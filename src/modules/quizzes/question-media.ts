import { GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { Prisma } from "@prisma/client";
import { env } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import { s3PublicClient } from "../../config/storage.js";

export interface QuestionMediaAsset {
  imageUrl: string;
  kind: "figure" | "table" | "formula";
  caption: string | null;
  pageNumber: number;
}

export interface SourceWithChunkMedia {
  documentId: string;
  pageNumber: number;
  chunk?: {
    chunkIndex?: number | null;
    imageStorageKey: string | null;
    elementType: string;
    metadata: Prisma.JsonValue;
  } | null;
}

export interface PageChunkCandidate {
  documentId: string;
  pageNumber: number;
  chunkIndex: number;
  elementType: string;
  imageStorageKey: string | null;
  metadata: Prisma.JsonValue;
  content: string;
}

// Only match DEICTIC references that genuinely expect an attached figure/diagram/table.
// Self-contained questions mentioning generic terms like "đặc trưng đồ thị" or "có bảng biến thiên với y' < 0" must NOT trigger fallback images.
const DEICTIC_VISUAL_CUE_RE =
  /(?:như\s+hình(?:\s*(?:vẽ|bên|dưới|trên|sau|minh\s*họa))?|hình\s*(?:vẽ\s*(?:bên|dưới|trên|sau)|bên|dưới|trên|sau|minh\s*họa|\d+)|(?:đồ\s*thị|sơ\s*đồ|biểu\s*đồ|bảng\s*(?:biến\s*thiên|số\s*liệu)?)\s*(?:bên|dưới\s*đây|dưới|trên|sau|như\s*sau|như\s*hình|\d+)|xét\s+(?:hình|sơ\s*đồ|đồ\s*thị|biểu\s*đồ)\s*(?:bên|sau|dưới|trên|này|\d+)|\b(?:figure|fig\.?|diagram|chart|graph|table)\s*(?:\d+|below|above|shown)\b|\b(?:in|from|on|shown\s+in)\s+the\s+(?:figure|fig\.?|diagram|chart|graph|table)\b)/i;

const PROBLEM_BOUNDARY_RE =
  /^\s*(?:#{1,6}\s+)?(?:câu|bài|ví\s*dụ|question|problem|exercise|example)\s*\d+\b/i;

const OPTIONS_BLOCK_RE = /(?:^|\n)\s*A\.\s+.+(?:\n[\s\S]*?)?\n\s*B\.\s+/;

const EMBEDDED_MARKDOWN_TABLE_RE = /\|[^\n]+\|\s*\n\s*\|[\s:|-]+\|/;

export function hasDeicticVisualReference(questionText: string): boolean {
  return DEICTIC_VISUAL_CUE_RE.test(questionText);
}

function resolveAssetKind(
  elementType: string | undefined,
  metadata: Prisma.JsonValue | undefined,
): "figure" | "table" | "formula" {
  if (metadata && typeof metadata === "object" && !Array.isArray(metadata)) {
    const rawKind = (metadata as Record<string, unknown>).assetKind;
    if (rawKind === "figure" || rawKind === "table" || rawKind === "formula") {
      return rawKind;
    }
  }
  if (elementType === "table") return "table";
  if (elementType === "formula") return "formula";
  return "figure";
}

function resolveCaption(metadata: Prisma.JsonValue | undefined): string | null {
  if (metadata && typeof metadata === "object" && !Array.isArray(metadata)) {
    const caption = (metadata as Record<string, unknown>).caption;
    if (typeof caption === "string" && caption.trim().length > 0) {
      return caption.trim();
    }
  }
  return null;
}

function isProblemBoundaryChunk(chunk: Pick<PageChunkCandidate, "elementType" | "content">): boolean {
  if (chunk.elementType === "heading") return true;
  return PROBLEM_BOUNDARY_RE.test(chunk.content);
}

/**
 * Strictly scopes fallback figure/table attachment to the SAME problem block as the cited chunks.
 * Prevents cross-modal contamination where a page has multiple exercises (e.g. Câu 25, 26, 27, 28)
 * and a naive page-wide slice would attach Câu 25/26's images to a question generated from Câu 27.
 */
export function selectScopedNeighborMediaAssets(
  pageChunks: PageChunkCandidate[],
  citedIndices: number[],
): PageChunkCandidate[] {
  if (citedIndices.length === 0 || pageChunks.length === 0) return [];

  const sorted = [...pageChunks].sort((a, b) => a.chunkIndex - b.chunkIndex);
  const byIndex = new Map(sorted.map((c) => [c.chunkIndex, c]));
  const minIdx = Math.min(...citedIndices);
  const maxIdx = Math.max(...citedIndices);

  const isVisualAsset = (c: PageChunkCandidate) =>
    Boolean(c.imageStorageKey) &&
    (c.elementType === "figure" || c.elementType === "table" || c.elementType === "formula");

  // Case 1: A figure/table chunk sits directly INSIDE the cited chunk span (e.g. cited [6, 8] -> picks 7)
  const insideSpan = sorted.filter(
    (c) => c.chunkIndex > minIdx && c.chunkIndex < maxIdx && isVisualAsset(c),
  );
  if (insideSpan.length > 0) {
    return [insideSpan[0]];
  }

  // Case 2: If the earliest cited chunk is a Markdown table, Docling places its source figure right BEFORE it (minIdx - 1)
  const minChunk = byIndex.get(minIdx);
  if (minChunk?.elementType === "table") {
    const prevChunk = byIndex.get(minIdx - 1);
    if (prevChunk && isVisualAsset(prevChunk)) {
      return [prevChunk];
    }
  }

  // Case 3: Immediately following maxIdx (distance 1..2) BEFORE any new problem/heading boundary,
  // unless maxChunk itself is already an A/B/C/D options tail (a figure after options belongs to the next problem)
  const maxChunk = byIndex.get(maxIdx);
  if (maxChunk && OPTIONS_BLOCK_RE.test(maxChunk.content)) {
    return [];
  }

  for (const chunk of sorted) {
    if (chunk.chunkIndex <= maxIdx) continue;
    if (chunk.chunkIndex > maxIdx + 2) break;
    if (isProblemBoundaryChunk(chunk)) break;
    if (isVisualAsset(chunk)) {
      return [chunk];
    }
  }

  return [];
}

/**
 * Resolve signed WebP URLs for cropped figure/table/formula assets tied to each question's grounded sources.
 * Only attaches strictly adjacent same-problem figure/table assets when the question explicitly references
 * a visual element and does not already embed a Markdown table in questionText.
 */
export async function resolveQuestionMediaAssetsMap(
  questions: Array<{
    id: string;
    questionText: string;
    sources: SourceWithChunkMedia[];
  }>,
): Promise<Map<string, QuestionMediaAsset[]>> {
  const result = new Map<string, QuestionMediaAsset[]>();
  const rawByQuestion = new Map<
    string,
    Array<{ key: string; kind: "figure" | "table" | "formula"; caption: string | null; pageNumber: number }>
  >();
  const visualLookupTargets: Array<{
    questionId: string;
    documentId: string;
    pageNumber: number;
    citedIndices: number[];
  }> = [];

  for (const q of questions) {
    const items: Array<{ key: string; kind: "figure" | "table" | "formula"; caption: string | null; pageNumber: number }> = [];
    const seenKeys = new Set<string>();

    for (const src of q.sources) {
      const key = src.chunk?.imageStorageKey;
      if (key && !seenKeys.has(key)) {
        seenKeys.add(key);
        items.push({
          key,
          kind: resolveAssetKind(src.chunk?.elementType, src.chunk?.metadata),
          caption: resolveCaption(src.chunk?.metadata),
          pageNumber: src.pageNumber,
        });
      }
    }

    const alreadyHasEmbeddedTable = EMBEDDED_MARKDOWN_TABLE_RE.test(q.questionText);
    if (
      items.length === 0 &&
      !alreadyHasEmbeddedTable &&
      q.sources.length > 0 &&
      hasDeicticVisualReference(q.questionText)
    ) {
      const firstSource = q.sources[0];
      const citedIndices = q.sources
        .filter(
          (s) =>
            s.documentId === firstSource.documentId &&
            s.pageNumber === firstSource.pageNumber &&
            typeof s.chunk?.chunkIndex === "number",
        )
        .map((s) => s.chunk!.chunkIndex!);

      if (citedIndices.length > 0) {
        visualLookupTargets.push({
          questionId: q.id,
          documentId: firstSource.documentId,
          pageNumber: firstSource.pageNumber,
          citedIndices,
        });
      }
    }

    rawByQuestion.set(q.id, items);
  }

  if (visualLookupTargets.length > 0 && typeof prisma.documentChunk?.findMany === "function") {
    const uniqueDocIds = [...new Set(visualLookupTargets.map((t) => t.documentId))];
    const uniquePages = [...new Set(visualLookupTargets.map((t) => t.pageNumber))];
    const pageRows = await prisma.documentChunk
      .findMany({
        where: {
          documentId: { in: uniqueDocIds },
          page: { pageNumber: { in: uniquePages } },
        },
        select: {
          documentId: true,
          chunkIndex: true,
          elementType: true,
          imageStorageKey: true,
          metadata: true,
          content: true,
          page: { select: { pageNumber: true } },
        },
        orderBy: { chunkIndex: "asc" },
      })
      .catch(() => []);

    const chunksByDocPage = new Map<string, PageChunkCandidate[]>();
    for (const row of pageRows) {
      const mapKey = `${row.documentId}:${row.page.pageNumber}`;
      const bucket = chunksByDocPage.get(mapKey) ?? [];
      bucket.push({
        documentId: row.documentId,
        pageNumber: row.page.pageNumber,
        chunkIndex: row.chunkIndex,
        elementType: row.elementType,
        imageStorageKey: row.imageStorageKey,
        metadata: row.metadata,
        content: row.content,
      });
      chunksByDocPage.set(mapKey, bucket);
    }

    for (const target of visualLookupTargets) {
      const pageChunks = chunksByDocPage.get(`${target.documentId}:${target.pageNumber}`) ?? [];
      const matching = selectScopedNeighborMediaAssets(pageChunks, target.citedIndices);
      if (matching.length > 0) {
        const list = rawByQuestion.get(target.questionId) ?? [];
        const seenKeys = new Set(list.map((item) => item.key));
        for (const asset of matching) {
          if (!asset.imageStorageKey || seenKeys.has(asset.imageStorageKey)) continue;
          seenKeys.add(asset.imageStorageKey);
          list.push({
            key: asset.imageStorageKey,
            kind: resolveAssetKind(asset.elementType, asset.metadata),
            caption: resolveCaption(asset.metadata),
            pageNumber: target.pageNumber,
          });
        }
        rawByQuestion.set(target.questionId, list);
      }
    }
  }

  const allUniqueKeys = new Set<string>();
  for (const list of rawByQuestion.values()) {
    for (const item of list) allUniqueKeys.add(item.key);
  }

  const signedUrlByKey = new Map<string, string>();
  await Promise.all(
    [...allUniqueKeys].map(async (key) => {
      try {
        const url = await getSignedUrl(
          s3PublicClient,
          new GetObjectCommand({ Bucket: env.S3_BUCKET, Key: key }),
          { expiresIn: 900 },
        );
        signedUrlByKey.set(key, url);
      } catch {
        // Skip signing failure gracefully without failing quiz load
      }
    }),
  );

  for (const q of questions) {
    const rawItems = rawByQuestion.get(q.id) ?? [];
    const signed: QuestionMediaAsset[] = [];
    for (const item of rawItems) {
      const url = signedUrlByKey.get(item.key);
      if (url) {
        signed.push({
          imageUrl: url,
          kind: item.kind,
          caption: item.caption,
          pageNumber: item.pageNumber,
        });
      }
    }
    result.set(q.id, signed);
  }

  return result;
}
