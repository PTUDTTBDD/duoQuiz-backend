import { Router } from "express";
import { authMiddleware } from "../../middlewares/auth.middleware.js";
import { validateBody } from "../../middlewares/validate.middleware.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { sourceOpenedSchema } from "./telemetry.schemas.js";
import { getUserTelemetryMetrics, recordSourceOpened } from "./telemetry.service.js";

export const telemetryRouter = Router();
telemetryRouter.use(authMiddleware);

telemetryRouter.post(
  "/source-opened",
  validateBody(sourceOpenedSchema),
  asyncHandler(async (req, res) => {
    res.status(201).json(await recordSourceOpened(req.userId!, req.body));
  }),
);

telemetryRouter.get(
  "/metrics",
  asyncHandler(async (req, res) => {
    res.json(await getUserTelemetryMetrics(req.userId!));
  }),
);
