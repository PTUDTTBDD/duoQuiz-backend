import { Router } from "express";
import { authMiddleware } from "../../middlewares/auth.middleware.js";
import { validateBody } from "../../middlewares/validate.middleware.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { answerReviewSchema, dueReviewsQuerySchema, reviewQuestionParamsSchema } from "./reviews.schemas.js";
import { answerReview, getDueReviews } from "./reviews.service.js";

export const reviewsRouter = Router();
reviewsRouter.use(authMiddleware);

reviewsRouter.get(
  "/due",
  asyncHandler(async (req, res) => {
    const query = dueReviewsQuerySchema.parse(req.query);
    res.json(await getDueReviews(req.userId!, query));
  }),
);

reviewsRouter.post(
  "/:questionId/answer",
  validateBody(answerReviewSchema),
  asyncHandler(async (req, res) => {
    const { questionId } = reviewQuestionParamsSchema.parse(req.params);
    res.json(await answerReview(req.userId!, questionId, req.body));
  }),
);
