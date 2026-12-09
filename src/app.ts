import cors from "cors";
import express from "express";
import helmet from "helmet";
import swaggerUi from "swagger-ui-express";
import { buildOpenApiDocument } from "./docs/openapi.generator.js";
import { errorMiddleware } from "./middlewares/error.middleware.js";
import { requestIdMiddleware } from "./middlewares/requestId.middleware.js";
import { healthRouter } from "./modules/health/health.route.js";
import { authRouter } from "./modules/auth/auth.route.js";
import { usersRouter } from "./modules/users/users.route.js";
import { subjectsRouter } from "./modules/subjects/subjects.route.js";
import { documentsRouter } from "./modules/documents/documents.route.js";
import { quizzesRouter } from "./modules/quizzes/quizzes.route.js";
import { attemptsRouter } from "./modules/attempts/attempts.route.js";
import { questionsRouter } from "./modules/flags/flags.route.js";
import { telemetryRouter } from "./modules/telemetry/telemetry.route.js";
import { reviewsRouter } from "./modules/reviews/reviews.route.js";
import { AppError } from "./utils/errors.js";

export function createApp() {
  const app = express();
  const openApiDocument = buildOpenApiDocument();

  app.use(
    "/api/v1/docs",
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          imgSrc: ["'self'", "data:"],
          scriptSrc: ["'self'", "'unsafe-inline'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
        },
      },
    }),
    swaggerUi.serve,
    swaggerUi.setup(openApiDocument, {
      customSiteTitle: "DuoQuiz API Docs",
      swaggerOptions: {
        persistAuthorization: true,
        displayRequestDuration: true,
        tryItOutEnabled: true,
      },
    }),
  );

  app.use(helmet());
  app.use(cors());
  // M9: Assign requestId BEFORE body parser so malformed JSON / 413 errors carry a real requestId
  app.use(requestIdMiddleware);
  app.use(express.json({ limit: "1mb" }));

  app.use("/api/v1/health", healthRouter);
  app.use("/api/v1/auth", authRouter);
  app.use("/api/v1/users", usersRouter);
  app.use("/api/v1/subjects", subjectsRouter);
  app.use("/api/v1/documents", documentsRouter);
  app.use("/api/v1/quizzes", quizzesRouter);
  app.use("/api/v1/attempts", attemptsRouter);
  app.use("/api/v1/questions", questionsRouter);
  app.use("/api/v1/telemetry", telemetryRouter);
  app.use("/api/v1/reviews", reviewsRouter);
  app.get("/api/v1/openapi.json", (_req, res) => {
    res.json(openApiDocument);
  });

  app.use((req, _res, next) => {
    next(new AppError(404, "NOT_FOUND", `Route ${req.method} ${req.path} không tồn tại.`));
  });

  app.use(errorMiddleware);
  return app;
}

