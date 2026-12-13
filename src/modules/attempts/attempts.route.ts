import { Router } from "express";
import { authMiddleware } from "../../middlewares/auth.middleware.js";
import { validateBody } from "../../middlewares/validate.middleware.js";
import { asyncHandler } from "../../utils/async-handler.js";
import {
  attemptIdParamsSchema,
  submitAnswerSchema,
} from "./attempts.schemas.js";
import {
  completeAttempt,
  getAttempt,
  submitAnswer,
} from "./attempts.service.js";

export const attemptsRouter = Router();
attemptsRouter.use(authMiddleware);

attemptsRouter.get(
  "/:attemptId",
  asyncHandler(async (req, res) => {
    const { attemptId } = attemptIdParamsSchema.parse(req.params);
    res.json(await getAttempt(req.userId!, attemptId));
  }),
);

attemptsRouter.post(
  "/:attemptId/answers",
  validateBody(submitAnswerSchema),
  asyncHandler(async (req, res) => {
    const { attemptId } = attemptIdParamsSchema.parse(req.params);
    res.json(await submitAnswer(req.userId!, attemptId, req.body));
  }),
);

attemptsRouter.post(
  "/:attemptId/complete",
  asyncHandler(async (req, res) => {
    const { attemptId } = attemptIdParamsSchema.parse(req.params);
    res.json(await completeAttempt(req.userId!, attemptId));
  }),
);
