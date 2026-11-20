import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  OpenAPIRegistry,
  OpenApiGeneratorV31,
  extendZodWithOpenApi,
} from "@asteasolutions/zod-to-openapi";
import { z } from "zod";

extendZodWithOpenApi(z);

const ErrorEnvelopeSchema = z
  .object({
    error: z.object({
      code: z.string(),
      message: z.string(),
      requestId: z.string(),
      details: z.record(z.unknown()),
    }),
  })
  .openapi("ErrorEnvelope");

const HealthResponseSchema = z
  .object({
    status: z.enum(["ok", "degraded"]),
    service: z.string(),
    timestamp: z.string(),
    dependencies: z.object({
      postgres: z.enum(["ok", "degraded", "down"]),
      redis: z.enum(["ok", "degraded", "down"]),
      storage: z.enum(["ok", "degraded", "down"]),
      docling: z.enum(["ok", "degraded", "down"]),
    }),
  })
  .openapi("HealthResponse");

const RegisterRequestSchema = z
  .object({
    email: z.string().email(),
    password: z.string().min(8),
    fullName: z.string().min(1).max(100).optional(),
  })
  .openapi("RegisterRequest");

const AuthTokensSchema = z
  .object({
    accessToken: z.string(),
    refreshToken: z.string(),
    user: z.object({
      id: z.string().uuid(),
      email: z.string().email(),
      fullName: z.string().nullable(),
      reminderEnabled: z.boolean(),
      reminderTime: z.string(),
    }),
  })
  .openapi("AuthTokensResponse");

const GenerateQuizRequestSchema = z
  .object({
    subjectId: z.string().uuid(),
    documentIds: z.array(z.string().uuid()).min(1),
    questionCount: z.number().int().min(1).max(25).default(10),
  })
  .openapi("GenerateQuizRequest");

const LeitnerAnswerRequestSchema = z
  .object({
    selectedIndex: z.number().int().min(0).max(3),
  })
  .openapi("LeitnerAnswerRequest");

const LeitnerAnswerResponseSchema = z
  .object({
    isCorrect: z.boolean(),
    correctIndex: z.number().int().min(0).max(3),
    explanation: z.string(),
    previousBox: z.number().int().min(1).max(4),
    newBox: z.number().int().min(1).max(4),
    intervalDays: z.number().int(),
    nextReviewAt: z.string().datetime(),
  })
  .openapi("LeitnerAnswerResponse");

export function buildOpenApiDocument() {
  const registry = new OpenAPIRegistry();

  registry.registerComponent("securitySchemes", "BearerAuth", {
    type: "http",
    scheme: "bearer",
    bearerFormat: "JWT",
  });

  registry.registerPath({
    method: "get",
    path: "/api/v1/health",
    summary: "Check backend and Docker dependencies health",
    responses: {
      200: {
        description: "All dependencies healthy",
        content: { "application/json": { schema: HealthResponseSchema } },
      },
      503: {
        description: "One or more dependencies degraded",
        content: { "application/json": { schema: HealthResponseSchema } },
      },
    },
  });

  registry.registerPath({
    method: "post",
    path: "/api/v1/auth/register",
    summary: "Register account with email and password",
    request: {
      body: { content: { "application/json": { schema: RegisterRequestSchema } } },
    },
    responses: {
      201: {
        description: "Registered successfully",
        content: { "application/json": { schema: AuthTokensSchema } },
      },
      400: {
        description: "Validation error",
        content: { "application/json": { schema: ErrorEnvelopeSchema } },
      },
    },
  });

  registry.registerPath({
    method: "post",
    path: "/api/v1/quizzes/generate",
    summary: "Generate or reuse cached quiz from selected PDF documents (1-25 questions)",
    security: [{ BearerAuth: [] }],
    request: {
      body: { content: { "application/json": { schema: GenerateQuizRequestSchema } } },
    },
    responses: {
      202: {
        description: "Quiz generation queued or cache hit returned",
        content: {
          "application/json": {
            schema: z.object({ quizSetId: z.string().uuid(), cacheHit: z.boolean() }),
          },
        },
      },
    },
  });

  registry.registerPath({
    method: "post",
    path: "/api/v1/reviews/{questionId}/answer",
    summary: "Submit review answer and update 4-box Leitner schedule",
    security: [{ BearerAuth: [] }],
    request: {
      params: z.object({ questionId: z.string().uuid() }),
      body: { content: { "application/json": { schema: LeitnerAnswerRequestSchema } } },
    },
    responses: {
      200: {
        description: "Graded and Leitner card updated",
        content: { "application/json": { schema: LeitnerAnswerResponseSchema } },
      },
    },
  });

  const generator = new OpenApiGeneratorV31(registry.definitions);
  return generator.generateDocument({
    openapi: "3.1.0",
    info: {
      title: "DuoQuiz API",
      version: "2.0.0",
      description: "ExpressJS + Prisma + PostgreSQL API contract for DuoQuiz",
    },
    servers: [{ url: "http://localhost:4000" }],
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const outPath = path.resolve(__dirname, "../../../duoQuiz-infra/contracts/openapi.json");
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(buildOpenApiDocument(), null, 2), "utf8");
  console.log(`Exported OpenAPI contract to ${outPath}`);
}

