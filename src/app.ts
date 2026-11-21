import cors from "cors";
import express from "express";
import helmet from "helmet";
import { buildOpenApiDocument } from "./docs/openapi.generator.js";
import { errorMiddleware } from "./middlewares/error.middleware.js";
import { requestIdMiddleware } from "./middlewares/requestId.middleware.js";
import { healthRouter } from "./modules/health/health.route.js";
import { authRouter } from "./modules/auth/auth.route.js";
import { usersRouter } from "./modules/users/users.route.js";
import { subjectsRouter } from "./modules/subjects/subjects.route.js";
import { AppError } from "./utils/errors.js";

export function createApp() {
  const app = express();

  app.use(helmet());
  app.use(cors());
  app.use(express.json({ limit: "1mb" }));
  app.use(requestIdMiddleware);

  app.use("/api/v1/health", healthRouter);
  app.use("/api/v1/auth", authRouter);
  app.use("/api/v1/users", usersRouter);
  app.use("/api/v1/subjects", subjectsRouter);
  app.get("/api/v1/openapi.json", (_req, res) => {
    res.json(buildOpenApiDocument());
  });

  app.use((req, _res, next) => {
    next(new AppError(404, "NOT_FOUND", `Route ${req.method} ${req.path} không tồn tại.`));
  });

  app.use(errorMiddleware);
  return app;
}

