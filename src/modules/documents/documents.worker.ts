import { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { CopyObjectCommand, DeleteObjectsCommand, GetObjectCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";
import type { Job } from "bullmq";
import { UnrecoverableError } from "bullmq";
import { env } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import { s3Client } from "../../config/storage.js";
import { callDoclingParse } from "../../integrations/docling.client.js";
import type { ProcessDocumentJobData } from "../../queues/queues.js";
import { DELETING_MARKER, notDeletingFilter } from "./documents.service.js";
import { clearLiveDocumentProgress, setLiveDocumentProgress } from "./document-progress.js";
import { doclingResponseSchema } from "./documents.worker.schemas.js";

const MAX_PDF_BYTES = 25 * 1024 * 1024;

async function streamSha256WithinLimit(body: unknown): Promise<string> {
  const hash = createHash("sha256");
  let totalBytes = 0;

  if (body && typeof (body as AsyncIterable<Uint8Array>)[Symbol.asyncIterator] === "function") {
    for await (const chunk of body as AsyncIterable<Uint8Array>) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.byteLength;
      if (totalBytes > MAX_PDF_BYTES) {
        throw new UnrecoverableError("PDF exceeds maximum allowed size (25 MB)");
      }
      hash.update(buf);
    }
    if (totalBytes === 0) throw new UnrecoverableError("PDF object is empty");
    return hash.digest("hex");
  }

  if (body && typeof (body as { transformToByteArray?: () => Promise<Uint8Array> }).transformToByteArray === "function") {
    const bytes = await (body as { transformToByteArray: () => Promise<Uint8Array> }).transformToByteArray();
    if (!bytes.byteLength) throw new UnrecoverableError("PDF object is empty");
    if (bytes.byteLength > MAX_PDF_BYTES) {
      throw new UnrecoverableError("PDF exceeds maximum allowed size (25 MB)");
    }
    hash.update(bytes);
    return hash.digest("hex");
  }

  throw new Error("PDF object stream is empty");
}

/**
 * R1: Delete ONLY artifacts scoped strictly to a specific worker run prefix,
 * making it impossible for a losing/failed worker to delete a winning run's published images.
 */
async function cleanupRunPrefix(runPreviewPrefix: string, extraKeys: string[] = []) {
  const prefix = `${runPreviewPrefix.replace(/\/+$/, "")}/`;
  const keys = new Set(extraKeys.filter((k) => k.startsWith(prefix)));

  let cursor: string | undefined;
  do {
    const listed = await s3Client
      .send(new ListObjectsV2Command({ Bucket: env.S3_BUCKET, Prefix: prefix, ContinuationToken: cursor }))
      .catch(() => null);
    if (!listed) break;
    for (const obj of listed.Contents ?? []) {
      if (obj.Key && obj.Key.startsWith(prefix)) keys.add(obj.Key);
    }
    cursor = listed.NextContinuationToken;
  } while (cursor);

  const objects = [...keys];
  for (let i = 0; i < objects.length; i += 1000) {
    await s3Client
      .send(
        new DeleteObjectsCommand({
          Bucket: env.S3_BUCKET,
          Delete: { Objects: objects.slice(i, i + 1000).map((Key) => ({ Key })) },
        }),
      )
      .catch(() => undefined);
  }
}

async function deleteSnapshotObject(snapshotKey: string | undefined) {
  if (!snapshotKey || !snapshotKey.includes("/snapshots/")) return;
  await s3Client
    .send(new DeleteObjectsCommand({ Bucket: env.S3_BUCKET, Delete: { Objects: [{ Key: snapshotKey }] } }))
    .catch(() => undefined);
}

const DEFAULT_FAILURE_CODE = "PDF_PROCESSING_FAILED";
const DEFAULT_FAILURE_MESSAGE_SAFE = "Không xử lý được PDF. Vui lòng thử lại với tệp khác.";
const CHUNK_INSERT_BATCH_SIZE = 500;

export interface DocumentFailureInfo {
  errorCode: string;
  errorMessageSafe: string;
  errorMessage: string;
}

function extractSafeDocumentFailure(error: unknown): DocumentFailureInfo | undefined {
  if (!error || typeof error !== "object") return undefined;
  const candidate = error as { safeErrorCode?: unknown; safeUserMessage?: unknown; message?: unknown };
  if (typeof candidate.safeErrorCode === "string" && typeof candidate.safeUserMessage === "string") {
    return {
      errorCode: candidate.safeErrorCode,
      errorMessageSafe: candidate.safeUserMessage,
      errorMessage: typeof candidate.message === "string" ? candidate.message : candidate.safeErrorCode,
    };
  }
  return undefined;
}

export async function markDocumentJobFailed(documentId: string, error?: unknown) {
  const safe = extractSafeDocumentFailure(error);
  const errorCode = safe?.errorCode ?? DEFAULT_FAILURE_CODE;
  const errorMessageSafe = safe?.errorMessageSafe ?? DEFAULT_FAILURE_MESSAGE_SAFE;
  const errorMessage = safe?.errorMessage ?? "PDF processing failed";

  await prisma.document.updateMany({
    where: { id: documentId, status: { not: "READY" }, ...notDeletingFilter },
    data: {
      status: "FAILED_PARSING",
      errorCode,
      errorMessageSafe,
    },
  });
  await prisma.processingJob.updateMany({
    where: { documentId, status: { not: "COMPLETED" } },
    data: {
      status: "FAILED",
      errorCode,
      errorMessage,
      finishedAt: new Date(),
    },
  });
}

export async function processDocumentJob(job: Job<ProcessDocumentJobData>) {
  const { documentId, userId, storageKey } = job.data;
  // R1: Unique per-run preview prefix isolates this worker's WebP uploads from any other concurrent run
  const runId = randomUUID();
  const runPreviewPrefix = `users/${userId}/documents/${documentId}/pages/${runId}`;
  let createdLocalSnapshotKey: string | undefined;
  let activeSnapshotKey: string | undefined = job.data.snapshotKey;
  let parsedImageKeys: string[] = [];

  try {
    const d = await prisma.document.findFirst({ where: { id: documentId, userId, storageKey } });
    if (!d || d.status === "READY" || d.errorCode === DELETING_MARKER) return;

    const claimed = await prisma.document.updateMany({
      where: { id: documentId, status: { in: ["QUEUED", "PARSING"] }, ...notDeletingFilter },
      data: { status: "PARSING", errorCode: null, errorMessageSafe: null },
    });
    if (claimed.count === 0) return;

    await prisma.processingJob.updateMany({
      where: { documentId, status: { not: "COMPLETED" } },
      data: { status: "RUNNING", attempts: job.attemptsMade + 1, startedAt: new Date() },
    });

    await setLiveDocumentProgress(documentId, {
      percent: 2,
      stage: "PREPARING",
      stageLabel: "Worker đã nhận tài liệu, đang chuẩn bị bản sao PDF...",
      processedPages: 0,
      totalPages: 0,
    });

    // R2/R3: Resolve or create an immutable server-only PDF snapshot so both hash and Docling parse read identical bytes
    let expectedEtag = job.data.expectedEtag;
    if (!activeSnapshotKey) {
      const latestJob = await prisma.processingJob.findFirst({
        where: { documentId },
        orderBy: { createdAt: "desc" },
        select: { expectedEtag: true, snapshotKey: true },
      });
      activeSnapshotKey = latestJob?.snapshotKey ?? undefined;
      expectedEtag = expectedEtag ?? latestJob?.expectedEtag ?? undefined;
    }

    if (!activeSnapshotKey) {
      createdLocalSnapshotKey = `users/${userId}/documents/${documentId}/snapshots/${runId}.pdf`;
      await s3Client.send(
        new CopyObjectCommand({
          Bucket: env.S3_BUCKET,
          CopySource: `${env.S3_BUCKET}/${storageKey}`,
          Key: createdLocalSnapshotKey,
          ...(expectedEtag ? { CopySourceIfMatch: expectedEtag } : {}),
        }),
      );
      activeSnapshotKey = createdLocalSnapshotKey;
    }

    // Stream-hash the immutable snapshot with strict 25 MB byte cap
    const object = await s3Client.send(new GetObjectCommand({ Bucket: env.S3_BUCKET, Key: activeSnapshotKey }));
    if (!object.Body) throw new UnrecoverableError("PDF snapshot object is empty");
    const sha256 = await streamSha256WithinLimit(object.Body);

    // Docling parses the EXACT SAME immutable snapshot and writes WebP pages to this run's isolated prefix
    const parsed = doclingResponseSchema.parse(
      await callDoclingParse(
        { document_id: documentId, storage_key: activeSnapshotKey, preview_prefix: runPreviewPrefix },
        job.data.requestId,
      ),
    );
    parsedImageKeys = [
      ...parsed.pages.map((p) => p.image_storage_key),
      ...parsed.pages.flatMap((p) =>
        p.chunks
          .map((c) => c.image_storage_key)
          .filter((key): key is string => typeof key === "string" && key.length > 0),
      ),
    ];

    const expectedPrefix = `${runPreviewPrefix}/`;
    if (
      parsed.document_id !== documentId ||
      parsed.page_count !== parsed.pages.length ||
      parsed.page_count < 1 ||
      parsed.pages.some((p) => !p.image_storage_key.startsWith(expectedPrefix)) ||
      parsed.pages.some((p) =>
        p.chunks.some((c) => typeof c.image_storage_key === "string" && !c.image_storage_key.startsWith(expectedPrefix)),
      ) ||
      parsed.skipped_pages.some((s) => !parsed.pages.some((p) => p.page_number === s.page_number && p.is_skipped))
    ) {
      throw new Error("Invalid Docling response");
    }

    // H3 / R1 / H5: Acquire FOR UPDATE lock inside publish transaction; never overwrite READY or deleted document
    let published = false;
    const supersededObjectKeys: string[] = [];
    await prisma.$transaction(
      async (tx) => {
        if (typeof tx.$queryRaw === "function") {
          await tx.$queryRaw`SELECT id FROM documents WHERE id = ${documentId}::uuid FOR UPDATE`;
        }
        const current = await tx.document.findUnique({
          where: { id: documentId },
          select: { id: true, status: true, errorCode: true },
        });
        if (!current || current.errorCode === DELETING_MARKER || current.status === "READY") {
          return;
        }

        const [oldPages, oldChunks] = await Promise.all([
          typeof tx.documentPage.findMany === "function"
            ? tx.documentPage.findMany({ where: { documentId }, select: { imageStorageKey: true } })
            : Promise.resolve([]),
          typeof tx.documentChunk.findMany === "function"
            ? tx.documentChunk.findMany({
                where: { documentId, imageStorageKey: { not: null } },
                select: { imageStorageKey: true },
              })
            : Promise.resolve([]),
        ]);
        for (const oldPage of oldPages) {
          if (oldPage.imageStorageKey && !oldPage.imageStorageKey.startsWith(expectedPrefix)) {
            supersededObjectKeys.push(oldPage.imageStorageKey);
          }
        }
        for (const oldChunk of oldChunks) {
          if (oldChunk.imageStorageKey && !oldChunk.imageStorageKey.startsWith(expectedPrefix)) {
            supersededObjectKeys.push(oldChunk.imageStorageKey);
          }
        }

        await tx.documentChunk.deleteMany({ where: { documentId } });
        await tx.documentPage.deleteMany({ where: { documentId } });
        if (
          typeof tx.documentPage.createMany === "function" &&
          typeof tx.documentChunk.createMany === "function"
        ) {
          const pageRows: Prisma.DocumentPageCreateManyInput[] = [];
          const chunkRows: Prisma.DocumentChunkCreateManyInput[] = [];
          for (const p of parsed.pages) {
            const pageId = randomUUID();
            pageRows.push({
              id: pageId,
              documentId,
              pageNumber: p.page_number,
              width: p.width,
              height: p.height,
              imageStorageKey: p.image_storage_key,
              textCharCount: p.text_char_count,
              isSkipped: p.is_skipped,
              skipReason: p.skip_reason,
            });
            for (const c of p.chunks) {
              chunkRows.push({
                documentId,
                pageId,
                chunkIndex: c.chunk_index,
                elementType: c.element_type,
                content: c.content,
                contentHash: c.content_hash,
                bbox: c.bbox ?? Prisma.JsonNull,
                imageStorageKey: c.image_storage_key ?? null,
                metadata: (c.metadata as Prisma.InputJsonValue | undefined) ?? Prisma.JsonNull,
              });
            }
          }
          if (pageRows.length > 0) {
            await tx.documentPage.createMany({ data: pageRows });
          }
          for (let i = 0; i < chunkRows.length; i += CHUNK_INSERT_BATCH_SIZE) {
            await tx.documentChunk.createMany({ data: chunkRows.slice(i, i + CHUNK_INSERT_BATCH_SIZE) });
          }
        } else {
          for (const p of parsed.pages) {
            const page = await tx.documentPage.create({
              data: {
                documentId,
                pageNumber: p.page_number,
                width: p.width,
                height: p.height,
                imageStorageKey: p.image_storage_key,
                textCharCount: p.text_char_count,
                isSkipped: p.is_skipped,
                skipReason: p.skip_reason,
              },
            });
            for (const c of p.chunks) {
              await tx.documentChunk.create({
                data: {
                  documentId,
                  pageId: page.id,
                  chunkIndex: c.chunk_index,
                  elementType: c.element_type,
                  content: c.content,
                  contentHash: c.content_hash,
                  bbox: c.bbox ?? Prisma.JsonNull,
                  imageStorageKey: c.image_storage_key ?? null,
                  metadata: (c.metadata as Prisma.InputJsonValue | undefined) ?? Prisma.JsonNull,
                },
              });
            }
          }
        }
        await tx.document.update({
          where: { id: documentId },
          data: { status: "READY", sha256, pageCount: parsed.page_count, skippedPages: parsed.skipped_pages, processedAt: new Date() },
        });
        await tx.processingJob.updateMany({ where: { documentId }, data: { status: "COMPLETED", finishedAt: new Date() } });
        published = true;
      },
      { timeout: 120_000 },
    );

    if (!published) {
      // R1: Losing run ONLY cleans up its own isolated runPreviewPrefix; winner's published images stay untouched!
      await cleanupRunPrefix(runPreviewPrefix, parsedImageKeys);
    } else {
      await deleteSnapshotObject(activeSnapshotKey);
      await clearLiveDocumentProgress(documentId);
      // Clean up superseded page/asset objects from a previous run after force re-parse succeeds
      const uniqueOldKeys = [...new Set(supersededObjectKeys)].filter((k) =>
        k.startsWith(`users/${userId}/documents/${documentId}/pages/`),
      );
      for (let i = 0; i < uniqueOldKeys.length; i += 1000) {
        await s3Client
          .send(
            new DeleteObjectsCommand({
              Bucket: env.S3_BUCKET,
              Delete: { Objects: uniqueOldKeys.slice(i, i + 1000).map((Key) => ({ Key })) },
            }),
          )
          .catch(() => undefined);
      }
    }
    if (createdLocalSnapshotKey && createdLocalSnapshotKey !== activeSnapshotKey) {
      await deleteSnapshotObject(createdLocalSnapshotKey);
    }
  } catch (error) {
    // R1: Always clean up ONLY this failed run's isolated preview prefix
    await cleanupRunPrefix(runPreviewPrefix, parsedImageKeys);
    await deleteSnapshotObject(createdLocalSnapshotKey);

    const final = error instanceof UnrecoverableError || job.attemptsMade + 1 >= (job.opts.attempts ?? 3);
    if (final) {
      await markDocumentJobFailed(documentId, error);
      await deleteSnapshotObject(activeSnapshotKey);
      await clearLiveDocumentProgress(documentId);
    } else {
      await prisma.document.updateMany({
        where: { id: documentId, status: { not: "READY" }, ...notDeletingFilter },
        data: { status: "QUEUED", errorCode: null, errorMessageSafe: null },
      });
      await prisma.processingJob.updateMany({
        where: { documentId, status: { not: "COMPLETED" } },
        data: { status: "QUEUED", errorCode: null, errorMessage: null, finishedAt: null },
      });
    }
    throw error;
  }
}
