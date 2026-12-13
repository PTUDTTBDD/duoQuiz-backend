import { Router } from "express";
import { env } from "../../config/env.js";
import { authMiddleware } from "../../middlewares/auth.middleware.js";
import { validateBody } from "../../middlewares/validate.middleware.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { createDocument, deleteDocument, getDocument, getPage, getStatus, listDocuments, processDocument } from "./documents.service.js";
import { createDocumentSchema, documentParamsSchema, listDocumentsQuerySchema, pageParamsSchema, processDocumentQuerySchema } from "./documents.schemas.js";

export const documentsRouter = Router();
documentsRouter.use(authMiddleware);
documentsRouter.post("/", validateBody(createDocumentSchema), asyncHandler(async (req, res) => {
  res.status(201).json(await createDocument(req.userId!, req.body));
}));
documentsRouter.get("/", asyncHandler(async (req, res) => {
  const { subjectId } = listDocumentsQuerySchema.parse(req.query);
  res.json(await listDocuments(req.userId!, subjectId));
}));
documentsRouter.get("/limits", (_req, res) => {
  res.json({
    maxPdfPages: env.MAX_PDF_PAGES,
    maxPdfSizeBytes: 25 * 1024 * 1024,
  });
});
documentsRouter.get("/:documentId", asyncHandler(async (req, res) => {
  const { documentId } = documentParamsSchema.parse(req.params);
  res.json(await getDocument(req.userId!, documentId));
}));
documentsRouter.post("/:documentId/process", asyncHandler(async (req, res) => {
  const { documentId } = documentParamsSchema.parse(req.params);
  const { force } = processDocumentQuerySchema.parse(req.query);
  res.status(202).json(await processDocument(req.userId!, documentId, req.requestId, { force }));
}));
documentsRouter.get("/:documentId/status", asyncHandler(async (req, res) => {
  const { documentId } = documentParamsSchema.parse(req.params);
  res.json(await getStatus(req.userId!, documentId));
}));
documentsRouter.get("/:documentId/pages/:pageNumber", asyncHandler(async (req, res) => {
  const { documentId, pageNumber } = pageParamsSchema.parse(req.params);
  res.json(await getPage(req.userId!, documentId, pageNumber));
}));
documentsRouter.delete("/:documentId", asyncHandler(async (req, res) => {
  const { documentId } = documentParamsSchema.parse(req.params);
  await deleteDocument(req.userId!, documentId);
  res.status(204).send();
}));
