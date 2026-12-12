import { randomUUID } from "node:crypto";
import { CopyObjectCommand, DeleteObjectsCommand, GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { env } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import { s3Client, s3PublicClient } from "../../config/storage.js";
import { documentQueue } from "../../queues/queues.js";
import { AppError } from "../../utils/errors.js";
import { logger } from "../../utils/logger.js";
import type { z } from "zod";
import type { createDocumentSchema } from "./documents.schemas.js";
import { clearLiveDocumentProgress, getLiveDocumentProgress } from "./document-progress.js";

const maxBytes = 25 * 1024 * 1024;
export const DELETING_MARKER = "DELETING";
export const notDeletingFilter = { OR: [{ errorCode: null }, { errorCode: { not: DELETING_MARKER } }] };

function isS3NotFound(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as { name?: string; Code?: string; $metadata?: { httpStatusCode?: number } };
  return (
    err.name === "NotFound" ||
    err.name === "NoSuchKey" ||
    err.Code === "NotFound" ||
    err.Code === "NoSuchKey" ||
    err.$metadata?.httpStatusCode === 404
  );
}

function isS3PreconditionFailed(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as { name?: string; Code?: string; $metadata?: { httpStatusCode?: number } };
  return err.name === "PreconditionFailed" || err.Code === "PreconditionFailed" || err.$metadata?.httpStatusCode === 412;
}

const view = (d: { id: string; subjectId: string; originalFilename: string; sizeBytes: number; status: string; pageCount: number | null; skippedPages: unknown; errorCode: string | null; errorMessageSafe: string | null; createdAt: Date; processedAt: Date | null }) => ({
  id: d.id, subjectId: d.subjectId, originalFilename: d.originalFilename, sizeBytes: d.sizeBytes,
  status: d.status, pageCount: d.pageCount, skippedPages: d.skippedPages ?? [],
  error: d.errorCode && d.errorCode !== DELETING_MARKER ? { code: d.errorCode, message: d.errorMessageSafe } : null,
  createdAt: d.createdAt, processedAt: d.processedAt,
});

async function owned(userId: string, documentId: string) {
  const d = await prisma.document.findFirst({ where: { id: documentId, userId } });
  if (!d) throw new AppError(404, "DOCUMENT_NOT_FOUND", "Không tìm thấy tài liệu.");
  return d;
}

export async function createDocument(userId: string, input: z.infer<typeof createDocumentSchema>) {
  const subject = await prisma.subject.findFirst({ where: { id: input.subjectId, userId } });
  if (!subject) throw new AppError(404, "SUBJECT_NOT_FOUND", "Không tìm thấy môn học.");
  const id = randomUUID();
  const storageKey = `users/${userId}/documents/${id}/source.pdf`;
  // M2: Bind ContentLength into the presigned PUT URL so storage rejects mismatched upload size
  const uploadUrl = await getSignedUrl(s3PublicClient, new PutObjectCommand({
    Bucket: env.S3_BUCKET, Key: storageKey, ContentType: "application/pdf", ContentLength: input.sizeBytes,
  }), { expiresIn: 300 });
  const document = await prisma.document.create({ data: {
    id, userId, subjectId: input.subjectId, originalFilename: input.originalFilename,
    storageKey, mimeType: input.mimeType, sizeBytes: input.sizeBytes,
  } });
  return { document: view(document), uploadUrl, uploadMethod: "PUT", uploadHeaders: { "Content-Type": "application/pdf" }, uploadExpiresInSeconds: 300 };
}

export async function listDocuments(userId: string, subjectId?: string) {
  if (subjectId && !await prisma.subject.findFirst({ where: { id: subjectId, userId } })) {
    throw new AppError(404, "SUBJECT_NOT_FOUND", "Không tìm thấy môn học.");
  }
  const docs = await prisma.document.findMany({
    where: { userId, ...(subjectId ? { subjectId } : {}), ...notDeletingFilter },
    orderBy: { createdAt: "desc" },
  });
  return { documents: docs.map(view) };
}

export async function getDocument(userId: string, id: string) {
  const d = await owned(userId, id);
  const rawPages = await prisma.documentPage.findMany({
    where: { documentId: id },
    orderBy: { pageNumber: "asc" },
    select: { pageNumber: true, width: true, height: true, imageStorageKey: true, isSkipped: true, skipReason: true },
  });
  const pages = await Promise.all(
    rawPages.map(async (page) => {
      const imageUrl = page.imageStorageKey
        ? await getSignedUrl(
            s3PublicClient,
            new GetObjectCommand({ Bucket: env.S3_BUCKET, Key: page.imageStorageKey }),
            { expiresIn: 900 },
          )
        : null;
      return {
        pageNumber: page.pageNumber,
        width: page.width,
        height: page.height,
        isSkipped: page.isSkipped,
        skipReason: page.skipReason,
        ...(imageUrl ? { imageUrl, imageExpiresInSeconds: 900 } : {}),
      };
    }),
  );
  return { document: view(d), pages };
}

export async function processDocument(
  userId: string,
  id: string,
  requestId?: string,
  options?: { force?: boolean },
) {
  const force = Boolean(options?.force);
  const d = await owned(userId, id);
  if (d.errorCode === DELETING_MARKER) {
    throw new AppError(409, "DOCUMENT_DELETING", "Tài liệu đang được xóa, không thể xử lý.");
  }

  // H4 / R3 / R4: Recover from enqueue gap preserving snapshotKey & expectedEtag; NEVER swallow Redis errors
  if (d.status === "QUEUED") {
    let existingJob: unknown = { id };
    if (typeof documentQueue.getJob === "function") {
      try {
        existingJob = await documentQueue.getJob(id);
      } catch {
        throw new AppError(503, "QUEUE_UNAVAILABLE", "Hàng đợi xử lý tạm thời không khả dụng.");
      }
    }
    if (existingJob) {
      return { document: view(d), queued: false };
    }

    // Claim recovery under FOR UPDATE lock so a failing concurrent enqueue rollback cannot delete this job/snapshot
    const claimed = await prisma.$transaction(async (tx) => {
      if (typeof tx.$queryRaw === "function") {
        await tx.$queryRaw`SELECT id FROM documents WHERE id = ${id}::uuid AND user_id = ${userId}::uuid FOR UPDATE`;
      }
      const lockedDoc = await tx.document.findFirst({ where: { id, userId }, select: { status: true, errorCode: true } });
      if (!lockedDoc || lockedDoc.errorCode === DELETING_MARKER || lockedDoc.status !== "QUEUED") {
        return null;
      }
      const latestJob = await tx.processingJob.findFirst({
        where: { documentId: id },
        orderBy: { createdAt: "desc" },
        select: { id: true, expectedEtag: true, snapshotKey: true, bullmqJobId: true, status: true },
      });
      if (!latestJob || latestJob.status !== "QUEUED") {
        return null;
      }
      if (!latestJob.bullmqJobId) {
        await tx.processingJob.updateMany({
          where: { id: latestJob.id, bullmqJobId: null, status: "QUEUED" },
          data: { bullmqJobId: id },
        });
      }
      return latestJob;
    });

    if (!claimed) {
      return { document: view(await owned(userId, id)), queued: false };
    }

    try {
      const recovered = await documentQueue.add(
        "PROCESS_DOCUMENT",
        {
          documentId: id,
          userId,
          storageKey: d.storageKey,
          snapshotKey: claimed.snapshotKey ?? undefined,
          expectedEtag: claimed.expectedEtag ?? undefined,
          requestId,
        },
        { jobId: id },
      );
      if (recovered.id && recovered.id !== id) {
        await prisma.processingJob.updateMany({ where: { id: claimed.id }, data: { bullmqJobId: recovered.id } });
      }
      return { document: view(d), queued: true };
    } catch {
      if (!claimed.bullmqJobId) {
        let confirmedAbsent = typeof documentQueue.getJob !== "function";
        if (typeof documentQueue.getJob === "function") {
          try {
            confirmedAbsent = !(await documentQueue.getJob(id));
          } catch {
            confirmedAbsent = false; // Unknown Redis state — keep bullmqJobId claimed
          }
        }
        if (confirmedAbsent) {
          await prisma.processingJob
            .updateMany({ where: { id: claimed.id, bullmqJobId: id, status: "QUEUED" }, data: { bullmqJobId: null } })
            .catch(() => undefined);
        }
      }
      throw new AppError(503, "QUEUE_UNAVAILABLE", "Hàng đợi xử lý tạm thời không khả dụng.");
    }
  }

  const allowedStatuses = force ? ["UPLOADED", "READY", "FAILED_PARSING"] : ["UPLOADED", "FAILED_PARSING"];
  if (!allowedStatuses.includes(d.status)) return { document: view(d), queued: false };
  const previousStatus = d.status as "UPLOADED" | "READY" | "FAILED_PARSING";

  let head;
  try {
    head = await s3Client.send(new HeadObjectCommand({ Bucket: env.S3_BUCKET, Key: d.storageKey }));
  } catch (error) {
    if (isS3NotFound(error)) {
      throw new AppError(400, "PDF_NOT_UPLOADED", "Chưa tìm thấy PDF đã tải lên.");
    }
    throw new AppError(503, "STORAGE_UNAVAILABLE", "Bộ lưu trữ tạm thời không khả dụng. Vui lòng thử lại.");
  }
  if (!head.ContentLength || head.ContentLength > maxBytes || head.ContentLength !== d.sizeBytes || head.ContentType?.split(";")[0] !== "application/pdf") {
    throw new AppError(400, "INVALID_PDF_OBJECT", "Kích thước hoặc loại file PDF không hợp lệ.");
  }

  const processingJobId = randomUUID();
  // R2: Copy uploaded source.pdf into an immutable server-only snapshot key guarded by CopySourceIfMatch (ETag)
  const snapshotKey = `users/${userId}/documents/${id}/snapshots/${processingJobId}.pdf`;
  try {
    await s3Client.send(
      new CopyObjectCommand({
        Bucket: env.S3_BUCKET,
        CopySource: `${env.S3_BUCKET}/${d.storageKey}`,
        Key: snapshotKey,
        ...(head.ETag ? { CopySourceIfMatch: head.ETag } : {}),
      }),
    );
  } catch (error) {
    if (isS3PreconditionFailed(error) || isS3NotFound(error)) {
      throw new AppError(400, "INVALID_PDF_OBJECT", "Tệp PDF đã thay đổi trong lúc xác minh. Vui lòng tải lên lại.");
    }
    throw new AppError(503, "STORAGE_UNAVAILABLE", "Không thể cố định bản sao PDF trên bộ lưu trữ.");
  }

  // H5 / S1: Lock document row FOR UPDATE so DELETE cannot race with /process; clean up snapshot on ANY reserve failure
  let reserveResult: { reserved: boolean };
  try {
    reserveResult = await prisma.$transaction(async (tx) => {
      if (typeof tx.$queryRaw === "function") {
        await tx.$queryRaw`SELECT id FROM documents WHERE id = ${id}::uuid AND user_id = ${userId}::uuid FOR UPDATE`;
      }
      const locked = await tx.document.findFirst({ where: { id, userId } });
      if (!locked) throw new AppError(404, "DOCUMENT_NOT_FOUND", "Không tìm thấy tài liệu.");
      if (locked.errorCode === DELETING_MARKER) {
        throw new AppError(409, "DOCUMENT_DELETING", "Tài liệu đang được xóa, không thể xử lý.");
      }
      if (!allowedStatuses.includes(locked.status)) return { reserved: false };

      const changed = await tx.document.updateMany({
        where: { id, userId, status: locked.status },
        data: { status: "QUEUED", errorCode: null, errorMessageSafe: null },
      });
      if (!changed.count) return { reserved: false };
      await tx.processingJob.create({
        data: {
          id: processingJobId,
          documentId: id,
          status: "QUEUED",
          expectedEtag: head.ETag ?? null,
          snapshotKey,
        },
      });
      return { reserved: true };
    });
  } catch (error) {
    await deleteSingleObjectSafe(snapshotKey);
    throw error;
  }

  if (!reserveResult.reserved) {
    await deleteSingleObjectSafe(snapshotKey);
    return { document: view(await owned(userId, id)), queued: false };
  }

  await clearLiveDocumentProgress(id);
  const bullmqJobId = force || previousStatus !== "UPLOADED" ? processingJobId : id;

  let job;
  try {
    job = await documentQueue.add(
      "PROCESS_DOCUMENT",
      { documentId: id, userId, storageKey: d.storageKey, snapshotKey, expectedEtag: head.ETag, requestId },
      { jobId: bullmqJobId },
    );
  } catch {
    // Only roll back DB + snapshot if Redis positively confirms the job is absent AND no concurrent recovery/worker claimed it.
    // If getJob() throws, job presence is unknown (Redis may have accepted it before dropping the response) -> preserve state & snapshot.
    let confirmedAbsent = typeof documentQueue.getJob !== "function";
    if (typeof documentQueue.getJob === "function") {
      try {
        confirmedAbsent = !(await documentQueue.getJob(bullmqJobId));
      } catch {
        confirmedAbsent = false;
      }
    }
    if (confirmedAbsent) {
      const rolledBack = await prisma.$transaction(async (tx) => {
        if (typeof tx.$queryRaw === "function") {
          await tx.$queryRaw`SELECT id FROM documents WHERE id = ${id}::uuid AND user_id = ${userId}::uuid FOR UPDATE`;
        }
        const removed = await tx.processingJob.deleteMany({
          where: { id: processingJobId, bullmqJobId: null, status: "QUEUED" },
        });
        if (removed.count !== 1) return false;
        await tx.document.updateMany({ where: { id, userId, status: "QUEUED" }, data: { status: previousStatus } });
        return true;
      });
      if (rolledBack) {
        await deleteSingleObjectSafe(snapshotKey);
      }
    }
    throw new AppError(503, "QUEUE_UNAVAILABLE", "Hàng đợi xử lý tạm thời không khả dụng.");
  }
  await prisma.processingJob.updateMany({ where: { id: processingJobId, bullmqJobId: null }, data: { bullmqJobId: job.id } });
  return { document: view(await owned(userId, id)), queued: true };
}

export async function getStatus(userId: string, id: string) {
  const d = await owned(userId, id);
  if (d.status === "READY") {
    const totalPages = d.pageCount ?? 0;
    return {
      document: view(d),
      progress: 100,
      stage: "READY",
      stageLabel: "Hoàn tất, sẵn sàng tạo câu hỏi bám nguồn",
      processedPages: totalPages,
      totalPages,
    };
  }
  if (d.status === "PARSING" || d.status === "QUEUED") {
    const live = await getLiveDocumentProgress(id);
    if (live) {
      return {
        document: view(d),
        progress: live.percent,
        stage: live.stage,
        stageLabel: live.stageLabel || (d.status === "PARSING" ? "Docling đang phân tích tài liệu..." : "Đang chờ worker xử lý..."),
        processedPages: live.processedPages,
        totalPages: live.totalPages,
      };
    }
    return {
      document: view(d),
      progress: d.status === "PARSING" ? 8 : 3,
      stage: d.status,
      stageLabel: d.status === "PARSING" ? "Docling đang khởi động phân tích tài liệu..." : "Đang chờ hàng đợi xử lý nền...",
      processedPages: 0,
      totalPages: d.pageCount ?? 0,
    };
  }
  return {
    document: view(d),
    progress: 0,
    stage: d.status,
    stageLabel: d.status === "FAILED_PARSING" ? "Xử lý gặp sự cố" : "Chưa hoàn tất tải tệp lên kho lưu trữ",
    processedPages: 0,
    totalPages: d.pageCount ?? 0,
  };
}

export async function getPage(userId: string, id: string, number: number) {
  await owned(userId, id);
  const page = await prisma.documentPage.findUnique({ where: { documentId_pageNumber: { documentId: id, pageNumber: number } } });
  if (!page) throw new AppError(404, "PAGE_NOT_FOUND", "Không tìm thấy trang ảnh.");

  // L1: Verify WebP object actually exists in private bucket before issuing a signed URL
  try {
    await s3Client.send(new HeadObjectCommand({ Bucket: env.S3_BUCKET, Key: page.imageStorageKey }));
  } catch (error) {
    if (isS3NotFound(error)) {
      throw new AppError(404, "PAGE_IMAGE_MISSING", "Ảnh trang tài liệu không tồn tại trên bộ lưu trữ.");
    }
    throw new AppError(503, "STORAGE_UNAVAILABLE", "Bộ lưu trữ ảnh tạm thời không khả dụng. Vui lòng thử lại.");
  }

  const imageUrl = await getSignedUrl(s3PublicClient, new GetObjectCommand({ Bucket: env.S3_BUCKET, Key: page.imageStorageKey }), { expiresIn: 900 });
  const [previous, next] = await Promise.all([
    prisma.documentPage.findFirst({ where: { documentId: id, pageNumber: { lt: number } }, orderBy: { pageNumber: "desc" }, select: { pageNumber: true } }),
    prisma.documentPage.findFirst({ where: { documentId: id, pageNumber: { gt: number } }, orderBy: { pageNumber: "asc" }, select: { pageNumber: true } }),
  ]);
  return { page: { pageNumber: page.pageNumber, width: page.width, height: page.height, isSkipped: page.isSkipped, skipReason: page.skipReason, previousPageNumber: previous?.pageNumber ?? null, nextPageNumber: next?.pageNumber ?? null, imageUrl, imageExpiresInSeconds: 900 } };
}

export async function deleteDocument(userId: string, id: string) {
  // H5: Atomically lock and mark DELETING so concurrent /process or quiz flows cannot use this document
  const d = await prisma.$transaction(async (tx) => {
    if (typeof tx.$queryRaw === "function") {
      await tx.$queryRaw`SELECT id FROM documents WHERE id = ${id}::uuid AND user_id = ${userId}::uuid FOR UPDATE`;
    }
    const current = await tx.document.findFirst({ where: { id, userId } });
    if (!current) throw new AppError(404, "DOCUMENT_NOT_FOUND", "Không tìm thấy tài liệu.");
    if (current.status === "QUEUED" || current.status === "PARSING") {
      throw new AppError(409, "DOCUMENT_PROCESSING", "Hãy đợi xử lý xong trước khi xóa tài liệu.");
    }
    if (current.errorCode !== DELETING_MARKER) {
      await tx.document.update({ where: { id }, data: { errorCode: DELETING_MARKER } });
    }
    return current;
  });

  if (typeof documentQueue.getJob === "function") {
    await documentQueue.getJob(id).then((job) => job?.remove()).catch(() => undefined);
  }

  const pages = await prisma.documentPage.findMany({ where: { documentId: id }, select: { imageStorageKey: true } });
  const keys = new Set([d.storageKey, ...pages.map((p) => p.imageStorageKey)]);

  // R1 & R2: List entire document prefix (source.pdf, snapshots/*, and all per-run pages/*)
  let cursor: string | undefined;
  do {
    const listed = await s3Client.send(
      new ListObjectsV2Command({
        Bucket: env.S3_BUCKET,
        Prefix: `users/${userId}/documents/${id}/`,
        ContinuationToken: cursor,
      }),
    );
    for (const object of listed.Contents ?? []) if (object.Key) keys.add(object.Key);
    cursor = listed.NextContinuationToken;
  } while (cursor);

  const objects = [...keys];
  for (let i = 0; i < objects.length; i += 1000) {
    const result = await s3Client.send(
      new DeleteObjectsCommand({
        Bucket: env.S3_BUCKET,
        Delete: { Objects: objects.slice(i, i + 1000).map((Key) => ({ Key })) },
      }),
    );
    if (result.Errors?.length) throw new AppError(503, "STORAGE_DELETE_FAILED", "Chưa xóa được toàn bộ file. Vui lòng thử lại.");
  }
  await prisma.document.deleteMany({ where: { id, userId } });
  await clearLiveDocumentProgress(id);
}

async function deleteSingleObjectSafe(key: string): Promise<boolean> {
  try {
    const res = await s3Client.send(
      new DeleteObjectsCommand({ Bucket: env.S3_BUCKET, Delete: { Objects: [{ Key: key }] } }),
    );
    if (res.Errors?.length) {
      logger.warn({ key }, "Failed to delete temporary snapshot object; sweeper will retry");
      return false;
    }
    return true;
  } catch {
    logger.warn({ key }, "Storage error deleting temporary snapshot object; sweeper will retry");
    return false;
  }
}

/**
 * R2 & S1: Periodic orphan-object sweeper for:
 * 1) source.pdf written by an unexpired presigned PUT URL after the Document row was deleted, AND
 * 2) snapshots/<id>.pdf left behind by an API crash or failed cleanup before DB reserve commit,
 *    strictly preserving snapshots referenced by active QUEUED/RUNNING jobs or QUEUED/PARSING documents.
 */
export async function cleanupOrphanUploadedObjects(
  now: Date = new Date(),
  minAgeMs: number = 6 * 60 * 1000,
): Promise<number> {
  const cutoff = new Date(now.getTime() - minAgeMs);
  const sourcePattern = /^users\/[0-9a-f-]{36}\/documents\/([0-9a-f-]{36})\/source\.pdf$/i;
  const snapshotPattern = /^users\/[0-9a-f-]{36}\/documents\/([0-9a-f-]{36})\/snapshots\/[^/]+\.pdf$/i;

  const sourceCandidates = new Map<string, string>();
  const snapshotCandidates: Array<{ docId: string; key: string }> = [];

  let cursor: string | undefined;
  do {
    const listed = await s3Client.send(
      new ListObjectsV2Command({ Bucket: env.S3_BUCKET, Prefix: "users/", ContinuationToken: cursor }),
    );
    for (const obj of listed.Contents ?? []) {
      if (!obj.Key || !obj.LastModified || obj.LastModified > cutoff) continue;
      const sourceMatch = obj.Key.match(sourcePattern);
      if (sourceMatch) {
        sourceCandidates.set(sourceMatch[1], obj.Key);
        continue;
      }
      const snapMatch = obj.Key.match(snapshotPattern);
      if (snapMatch) {
        snapshotCandidates.push({ docId: snapMatch[1], key: obj.Key });
      }
    }
    cursor = listed.NextContinuationToken;
  } while (cursor);

  const orphanKeys: string[] = [];

  if (sourceCandidates.size > 0) {
    const existingDocs = await prisma.document.findMany({
      where: { id: { in: [...sourceCandidates.keys()] } },
      select: { id: true },
    });
    const existingIds = new Set(existingDocs.map((d) => d.id));
    for (const [docId, key] of sourceCandidates.entries()) {
      if (!existingIds.has(docId)) orphanKeys.push(key);
    }
  }

  if (snapshotCandidates.length > 0) {
    const allSnapKeys = snapshotCandidates.map((s) => s.key);
    const allSnapDocIds = [...new Set(snapshotCandidates.map((s) => s.docId))];
    const [activeJobs, activeDocs] = await Promise.all([
      prisma.processingJob.findMany({
        where: { snapshotKey: { in: allSnapKeys }, status: { in: ["QUEUED", "RUNNING"] } },
        select: { snapshotKey: true },
      }),
      prisma.document.findMany({
        where: { id: { in: allSnapDocIds }, status: { in: ["QUEUED", "PARSING"] } },
        select: { id: true },
      }),
    ]);
    const activeSnapKeys = new Set(activeJobs.map((j) => j.snapshotKey).filter((k): k is string => Boolean(k)));
    const activeDocIds = new Set(activeDocs.map((d) => d.id));

    for (const snap of snapshotCandidates) {
      if (!activeSnapKeys.has(snap.key) && !activeDocIds.has(snap.docId)) {
        orphanKeys.push(snap.key);
      }
    }
  }

  let deletedCount = 0;
  for (let i = 0; i < orphanKeys.length; i += 1000) {
    const batch = orphanKeys.slice(i, i + 1000);
    const result = await s3Client.send(
      new DeleteObjectsCommand({
        Bucket: env.S3_BUCKET,
        Delete: { Objects: batch.map((Key) => ({ Key })) },
      }),
    );
    const errorCount = result.Errors?.length ?? 0;
    if (errorCount > 0) {
      logger.warn({ errorCount, batchSize: batch.length }, "Partial failure sweeping orphan storage objects; will retry");
    }
    deletedCount += Math.max(0, batch.length - errorCount);
  }
  return deletedCount;
}
