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
    imageStorageKey: string | null;
    elementType: string;
    metadata: Prisma.JsonValue;
  } | null;
}

const VISUAL_CUE_RE =
  /(?:hình\s*(?:vẽ|bên|dưới|trên|sau|minh\s*họa|\d+)|đồ\s*thị|sơ\s*đồ|bảng\s*(?:biến\s*thiên|sau|dưới|trên|số\s*liệu|\d+)|biểu\s*đồ|\b(?:figure|fig\.|diagram|chart|graph|table)\b)/i;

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

/**
 * Resolve signed WebP URLs for cropped figure/table/formula assets tied to each question's grounded sources.
 * Only attaches page-neighbor figure/table assets when the question text explicitly references a figure/graph/table.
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
  const visualLookupTargets: Array<{ questionId: string; documentId: string; pageNumber: number }> = [];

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

    if (items.length === 0 && q.sources.length > 0 && VISUAL_CUE_RE.test(q.questionText)) {
      const firstSource = q.sources[0];
      visualLookupTargets.push({
        questionId: q.id,
        documentId: firstSource.documentId,
        pageNumber: firstSource.pageNumber,
      });
    }

    rawByQuestion.set(q.id, items);
  }

  if (visualLookupTargets.length > 0 && typeof prisma.documentChunk?.findMany === "function") {
    const uniqueDocIds = [...new Set(visualLookupTargets.map((t) => t.documentId))];
    const uniquePages = [...new Set(visualLookupTargets.map((t) => t.pageNumber))];
    const neighborAssets = await prisma.documentChunk
      .findMany({
        where: {
          documentId: { in: uniqueDocIds },
          imageStorageKey: { not: null },
          elementType: { in: ["figure", "table", "formula"] },
          page: { pageNumber: { in: uniquePages } },
        },
        select: {
          documentId: true,
          elementType: true,
          imageStorageKey: true,
          metadata: true,
          page: { select: { pageNumber: true } },
        },
        orderBy: { chunkIndex: "asc" },
      })
      .catch(() => []);

    for (const target of visualLookupTargets) {
      const matching = neighborAssets
        .filter((a) => a.documentId === target.documentId && a.page.pageNumber === target.pageNumber && a.imageStorageKey)
        .slice(0, 2);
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

