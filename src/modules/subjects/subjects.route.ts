import { Router } from "express";
import { authMiddleware } from "../../middlewares/auth.middleware.js";
import { validateBody } from "../../middlewares/validate.middleware.js";
import { asyncHandler } from "../../utils/async-handler.js";
import {
  createSubject, deleteSubject, getSubject, listSubjects, updateSubject,
} from "./subjects.service.js";
import {
  createSubjectSchema, subjectIdParamsSchema, updateSubjectSchema,
} from "./subjects.schemas.js";

export const subjectsRouter = Router();
subjectsRouter.use(authMiddleware);

subjectsRouter.get("/", asyncHandler(async (req, res) => {
  res.json(await listSubjects(req.userId!));
}));

subjectsRouter.post("/", validateBody(createSubjectSchema), asyncHandler(async (req, res) => {
  res.status(201).json(await createSubject(req.userId!, req.body));
}));

subjectsRouter.get("/:subjectId", asyncHandler(async (req, res) => {
  const { subjectId } = subjectIdParamsSchema.parse(req.params);
  res.json(await getSubject(req.userId!, subjectId));
}));

subjectsRouter.patch("/:subjectId", validateBody(updateSubjectSchema), asyncHandler(async (req, res) => {
  const { subjectId } = subjectIdParamsSchema.parse(req.params);
  res.json(await updateSubject(req.userId!, subjectId, req.body));
}));

subjectsRouter.delete("/:subjectId", asyncHandler(async (req, res) => {
  const { subjectId } = subjectIdParamsSchema.parse(req.params);
  await deleteSubject(req.userId!, subjectId);
  res.status(204).send();
}));
