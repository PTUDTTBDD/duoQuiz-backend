import { Router } from "express";
import { authMiddleware } from "../../middlewares/auth.middleware.js";
import { validateBody } from "../../middlewares/validate.middleware.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { createAttemptSchema } from "../attempts/attempts.schemas.js";
import { createAttempt } from "../attempts/attempts.service.js";
import { generateQuizSchema, listQuizzesQuerySchema, quizIdParamsSchema } from "./quizzes.schemas.js";
import { generateQuiz, getQuiz, listQuizzes } from "./quizzes.service.js";

export const quizzesRouter = Router();
quizzesRouter.use(authMiddleware);

quizzesRouter.post(
  "/generate",
  validateBody(generateQuizSchema),
  asyncHandler(async (req, res) => {
    const result = await generateQuiz(req.userId!, req.body, req.requestId);
    res.status(result.statusCode).json(result.body);
  }),
);

quizzesRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const { subjectId } = listQuizzesQuerySchema.parse(req.query);
    res.json(await listQuizzes(req.userId!, subjectId));
  }),
);

quizzesRouter.get(
  "/:quizId",
  asyncHandler(async (req, res) => {
    const { quizId } = quizIdParamsSchema.parse(req.params);
    res.json(await getQuiz(req.userId!, quizId));
  }),
);

quizzesRouter.post(
  "/:quizId/attempts",
  validateBody(createAttemptSchema),
  asyncHandler(async (req, res) => {
    const { quizId } = quizIdParamsSchema.parse(req.params);
    res.status(201).json(await createAttempt(req.userId!, quizId, req.body));
  }),
);
