import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  OpenAPIRegistry,
  OpenApiGeneratorV31,
  extendZodWithOpenApi,
} from "@asteasolutions/zod-to-openapi";
import { z } from "zod";
import {
  forgotPasswordSchema,
  googleSchema,
  loginSchema,
  refreshSchema,
  registerSchema,
  resetPasswordSchema,
  verifyOtpSchema,
} from "../modules/auth/auth.schemas.js";
import { updateMeSchema } from "../modules/users/users.schemas.js";
import {
  createSubjectSchema, subjectIdParamsSchema, updateSubjectSchema,
} from "../modules/subjects/subjects.schemas.js";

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

const PublicUserSchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  fullName: z.string().nullable(),
  avatarUrl: z.string().nullable(),
  reminderEnabled: z.boolean(),
  reminderTime: z.string(),
}).openapi("PublicUser");

const AuthTokensSchema = z.object({
  accessToken: z.string(),
  refreshToken: z.string(),
  user: PublicUserSchema,
}).openapi("AuthTokensResponse");

const UserResponseSchema = z.object({ user: PublicUserSchema }).openapi("UserResponse");
const ResetTokenSchema = z.object({ resetToken: z.string() }).openapi("ResetTokenResponse");
const ForgotResponseSchema = z.object({ message: z.string() }).openapi("ForgotPasswordResponse");
const SubjectSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  description: z.string().nullable(),
  color: z.string().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
}).openapi("Subject");
const SubjectResponseSchema = z.object({ subject: SubjectSchema }).openapi("SubjectResponse");
const SubjectsResponseSchema = z.object({ subjects: z.array(SubjectSchema) }).openapi("SubjectsResponse");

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
  const jsonResponse = (schema: z.ZodTypeAny, description: string) => ({
    description,
    content: { "application/json": { schema } },
  });
  const errorResponse = jsonResponse(ErrorEnvelopeSchema, "Error envelope");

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
      body: { content: { "application/json": { schema: registerSchema } } },
    },
    responses: {
      201: jsonResponse(AuthTokensSchema, "Registered successfully"),
      400: errorResponse,
      409: errorResponse,
    },
  });

  registry.registerPath({
    method: "post", path: "/api/v1/auth/login", summary: "Login with email and password",
    request: { body: { content: { "application/json": { schema: loginSchema } } } },
    responses: { 200: jsonResponse(AuthTokensSchema, "Logged in"), 400: errorResponse, 401: errorResponse, 429: errorResponse },
  });
  registry.registerPath({
    method: "post", path: "/api/v1/auth/google", summary: "Login or register with a Google ID Token",
    request: { body: { content: { "application/json": { schema: googleSchema } } } },
    responses: { 200: jsonResponse(AuthTokensSchema, "Logged in"), 400: errorResponse, 401: errorResponse, 409: errorResponse, 503: errorResponse },
  });
  registry.registerPath({
    method: "post", path: "/api/v1/auth/refresh", summary: "Rotate refresh token",
    request: { body: { content: { "application/json": { schema: refreshSchema } } } },
    responses: { 200: jsonResponse(AuthTokensSchema, "Tokens rotated"), 400: errorResponse, 401: errorResponse },
  });
  registry.registerPath({
    method: "post", path: "/api/v1/auth/logout", summary: "Revoke refresh token",
    request: { body: { content: { "application/json": { schema: refreshSchema } } } },
    responses: { 204: { description: "Logged out" }, 400: errorResponse, 401: errorResponse },
  });
  registry.registerPath({
    method: "post", path: "/api/v1/auth/forgot-password", summary: "Send a password reset OTP by email",
    request: { body: { content: { "application/json": { schema: forgotPasswordSchema } } } },
    responses: { 202: jsonResponse(ForgotResponseSchema, "Request accepted"), 400: errorResponse, 429: errorResponse, 503: errorResponse },
  });
  registry.registerPath({
    method: "post", path: "/api/v1/auth/verify-otp", summary: "Verify a six-digit reset OTP",
    request: { body: { content: { "application/json": { schema: verifyOtpSchema } } } },
    responses: { 200: jsonResponse(ResetTokenSchema, "OTP verified"), 400: errorResponse, 429: errorResponse },
  });
  registry.registerPath({
    method: "post", path: "/api/v1/auth/reset-password", summary: "Reset password with a short-lived reset token",
    request: { body: { content: { "application/json": { schema: resetPasswordSchema } } } },
    responses: { 204: { description: "Password reset" }, 400: errorResponse, 401: errorResponse, 429: errorResponse },
  });
  registry.registerPath({
    method: "get", path: "/api/v1/users/me", summary: "Get current user profile",
    security: [{ BearerAuth: [] }],
    responses: { 200: jsonResponse(UserResponseSchema, "Current profile"), 401: errorResponse, 404: errorResponse },
  });
  registry.registerPath({
    method: "patch", path: "/api/v1/users/me", summary: "Update current user profile and reminder preferences",
    security: [{ BearerAuth: [] }],
    request: { body: { content: { "application/json": { schema: updateMeSchema } } } },
    responses: { 200: jsonResponse(UserResponseSchema, "Updated profile"), 400: errorResponse, 401: errorResponse, 404: errorResponse },
  });

  registry.registerPath({
    method: "get", path: "/api/v1/subjects", summary: "List current user's subjects",
    security: [{ BearerAuth: [] }],
    responses: { 200: jsonResponse(SubjectsResponseSchema, "Subject list"), 401: errorResponse },
  });
  registry.registerPath({
    method: "post", path: "/api/v1/subjects", summary: "Create a subject",
    security: [{ BearerAuth: [] }],
    request: { body: { content: { "application/json": { schema: createSubjectSchema } } } },
    responses: { 201: jsonResponse(SubjectResponseSchema, "Subject created"), 400: errorResponse, 401: errorResponse },
  });
  registry.registerPath({
    method: "get", path: "/api/v1/subjects/{subjectId}", summary: "Get an owned subject",
    security: [{ BearerAuth: [] }],
    request: { params: subjectIdParamsSchema },
    responses: { 200: jsonResponse(SubjectResponseSchema, "Subject details"), 400: errorResponse, 401: errorResponse, 404: errorResponse },
  });
  registry.registerPath({
    method: "patch", path: "/api/v1/subjects/{subjectId}", summary: "Update an owned subject",
    security: [{ BearerAuth: [] }],
    request: {
      params: subjectIdParamsSchema,
      body: { content: { "application/json": { schema: updateSubjectSchema } } },
    },
    responses: { 200: jsonResponse(SubjectResponseSchema, "Subject updated"), 400: errorResponse, 401: errorResponse, 404: errorResponse },
  });
  registry.registerPath({
    method: "delete", path: "/api/v1/subjects/{subjectId}",
    summary: "Delete an owned subject after its PDF documents are removed; related quizzes cascade",
    security: [{ BearerAuth: [] }],
    request: { params: subjectIdParamsSchema },
    responses: { 204: { description: "Subject deleted" }, 400: errorResponse, 401: errorResponse, 404: errorResponse, 409: errorResponse },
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

