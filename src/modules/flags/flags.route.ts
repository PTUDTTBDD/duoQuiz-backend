import { Router } from "express";
import { authMiddleware } from "../../middlewares/auth.middleware.js";
import { validateBody } from "../../middlewares/validate.middleware.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { createFlagSchema, questionIdParamsSchema } from "./flags.schemas.js";
import { flagQuestion } from "./flags.service.js";

export const questionsRouter = Router();
questionsRouter.use(authMiddleware);

questionsRouter.post(
  "/:questionId/flags",
  validateBody(createFlagSchema),
  asyncHandler(async (req, res) => {
    const { questionId } = questionIdParamsSchema.parse(req.params);
    res.status(201).json(await flagQuestion(req.userId!, questionId, req.body));
  }),
);
