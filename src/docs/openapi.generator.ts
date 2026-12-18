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
import { createDocumentSchema, documentParamsSchema, listDocumentsQuerySchema, pageParamsSchema, processDocumentQuerySchema } from "../modules/documents/documents.schemas.js";
import {
  createSubjectSchema, subjectIdParamsSchema, updateSubjectSchema,
} from "../modules/subjects/subjects.schemas.js";
import { generateQuizSchema, listQuizzesQuerySchema, quizIdParamsSchema } from "../modules/quizzes/quizzes.schemas.js";
import { attemptIdParamsSchema, createAttemptSchema, submitAnswerSchema } from "../modules/attempts/attempts.schemas.js";
import { createFlagSchema, questionIdParamsSchema } from "../modules/flags/flags.schemas.js";
import { sourceOpenedSchema } from "../modules/telemetry/telemetry.schemas.js";
import { answerReviewSchema, dueReviewsQuerySchema, reviewQuestionParamsSchema } from "../modules/reviews/reviews.schemas.js";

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

const DocumentLimitsSchema = z
  .object({
    maxPdfPages: z.number().int().positive(),
    maxPdfSizeBytes: z.number().int().positive(),
  })
  .openapi("DocumentLimits");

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
    limits: DocumentLimitsSchema,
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

const exampleUser = {
  id: "2f6f52fa-60f2-4a36-94b8-21cd4c5d53ef",
  email: "student.demo@example.com",
  fullName: "Nguyễn Văn Demo",
  avatarUrl: null,
  reminderEnabled: true,
  reminderTime: "20:00",
};
const exampleAuthTokens = {
  accessToken: "<access-token-from-register-or-login>",
  refreshToken: "<refresh-token-from-register-or-login>",
  user: exampleUser,
};
const exampleSubject = {
  id: "a9484cc4-d991-4e9e-8329-f4a707761640",
  name: "Cơ sở dữ liệu",
  description: "Tài liệu và quiz môn Cơ sở dữ liệu",
  color: "#4F46E5",
  createdAt: "2026-11-21T10:00:00.000Z",
  updatedAt: "2026-11-21T10:00:00.000Z",
};
const exampleError = {
  error: {
    code: "VALIDATION_ERROR",
    message: "Dữ liệu không hợp lệ.",
    requestId: "req_6ab97ee6-cf97-42a7-a710-b5d4262c85ba",
    details: {},
  },
};

export function buildOpenApiDocument() {
  const registry = new OpenAPIRegistry();
  const jsonResponse = (schema: z.ZodTypeAny, description: string, example?: unknown) => ({
    description,
    content: { "application/json": { schema, ...(example === undefined ? {} : { example }) } },
  });
  const requestBody = (schema: z.ZodTypeAny, example: unknown) => ({
    required: true,
    content: { "application/json": { schema, example } },
  });
  const errorResponse = jsonResponse(ErrorEnvelopeSchema, "Error envelope", exampleError);

  registry.registerComponent("securitySchemes", "BearerAuth", {
    type: "http",
    scheme: "bearer",
    bearerFormat: "JWT",
  });

  registry.registerPath({
    method: "get",
    path: "/api/v1/health",
    tags: ["System"],
    summary: "Check backend and Docker dependencies health",
    responses: {
      200: {
        description: "All dependencies healthy",
        content: { "application/json": { schema: HealthResponseSchema, example: {
          status: "ok", service: "duoquiz-backend", timestamp: "2026-11-21T10:00:00.000Z",
          dependencies: { postgres: "ok", redis: "ok", storage: "ok", docling: "ok" },
          limits: { maxPdfPages: 250, maxPdfSizeBytes: 25 * 1024 * 1024 },
        } } },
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
    tags: ["Auth"],
    summary: "Register account with email and password",
    description: "Đổi email mẫu nếu tài khoản demo đã được đăng ký trước đó. Response trả token để dùng cho nút Authorize.",
    request: {
      body: requestBody(registerSchema, {
        email: "student.demo@example.com",
        password: "DemoPassword123!",
        fullName: "Nguyễn Văn Demo",
      }),
    },
    responses: {
      201: jsonResponse(AuthTokensSchema, "Registered successfully", exampleAuthTokens),
      400: errorResponse,
      409: errorResponse,
      429: errorResponse,
    },
  });

  registry.registerPath({
    method: "post", path: "/api/v1/auth/login", tags: ["Auth"], summary: "Login with email and password",
    description: "Dùng email/password đã tạo ở bước Register.",
    request: { body: requestBody(loginSchema, { email: "student.demo@example.com", password: "DemoPassword123!" }) },
    responses: { 200: jsonResponse(AuthTokensSchema, "Logged in", exampleAuthTokens), 400: errorResponse, 401: errorResponse, 429: errorResponse },
  });
  registry.registerPath({
    method: "post", path: "/api/v1/auth/google", tags: ["Auth"], summary: "Login or register with a Google ID Token",
    description: "Thay giá trị mẫu bằng Google ID Token thật lấy từ ứng dụng mobile; không dùng OAuth client secret.",
    request: { body: requestBody(googleSchema, { idToken: "<google-id-token-from-mobile>" }) },
    responses: { 200: jsonResponse(AuthTokensSchema, "Logged in", exampleAuthTokens), 400: errorResponse, 401: errorResponse, 409: errorResponse, 429: errorResponse, 503: errorResponse },
  });
  registry.registerPath({
    method: "post", path: "/api/v1/auth/refresh", tags: ["Auth"], summary: "Rotate refresh token",
    description: "Dán refreshToken từ Register/Login. Sau khi thành công phải thay cả accessToken và refreshToken cũ.",
    request: { body: requestBody(refreshSchema, { refreshToken: "<refresh-token-from-register-or-login>" }) },
    responses: { 200: jsonResponse(AuthTokensSchema, "Tokens rotated", exampleAuthTokens), 400: errorResponse, 401: errorResponse, 429: errorResponse },
  });
  registry.registerPath({
    method: "post", path: "/api/v1/auth/logout", tags: ["Auth"], summary: "Revoke refresh token",
    description: "Dán refresh token hiện tại để thu hồi phiên đăng nhập.",
    request: { body: requestBody(refreshSchema, { refreshToken: "<current-refresh-token>" }) },
    responses: { 204: { description: "Logged out" }, 400: errorResponse, 401: errorResponse, 429: errorResponse },
  });
  registry.registerPath({
    method: "post", path: "/api/v1/auth/forgot-password", tags: ["Auth"], summary: "Send a password reset OTP by email",
    description: "Phải dùng email thật đã đăng ký nếu muốn nhận OTP qua SMTP. Response luôn chung chung để không làm lộ tài khoản.",
    request: { body: requestBody(forgotPasswordSchema, { email: "student.demo@example.com" }) },
    responses: { 202: jsonResponse(ForgotResponseSchema, "Request accepted", { message: "Nếu email tồn tại, mã đặt lại mật khẩu sẽ được gửi." }), 400: errorResponse, 429: errorResponse, 503: errorResponse },
  });
  registry.registerPath({
    method: "post", path: "/api/v1/auth/verify-otp", tags: ["Auth"], summary: "Verify a six-digit reset OTP",
    description: "Nhập mã OTP 6 chữ số nhận được qua email. Không chia sẻ hoặc ghi OTP vào source code.",
    request: { body: requestBody(verifyOtpSchema, { email: "student.demo@example.com", code: "123456" }) },
    responses: { 200: jsonResponse(ResetTokenSchema, "OTP verified", { resetToken: "<reset-token-from-verify-otp>" }), 400: errorResponse, 429: errorResponse },
  });
  registry.registerPath({
    method: "post", path: "/api/v1/auth/reset-password", tags: ["Auth"], summary: "Reset password with a short-lived reset token",
    description: "Dán resetToken từ Verify OTP và đặt mật khẩu mới tối thiểu 8 ký tự.",
    request: { body: requestBody(resetPasswordSchema, { resetToken: "<reset-token-from-verify-otp>", newPassword: "NewDemoPassword123!" }) },
    responses: { 204: { description: "Password reset" }, 400: errorResponse, 401: errorResponse, 429: errorResponse },
  });
  registry.registerPath({
    method: "get", path: "/api/v1/users/me", tags: ["Users"], summary: "Get current user profile",
    description: "Bấm Authorize và dán accessToken nhận từ Register/Login trước khi Execute.",
    security: [{ BearerAuth: [] }],
    responses: { 200: jsonResponse(UserResponseSchema, "Current profile", { user: exampleUser }), 401: errorResponse, 404: errorResponse },
  });
  registry.registerPath({
    method: "patch", path: "/api/v1/users/me", tags: ["Users"], summary: "Update current user profile and reminder preferences",
    security: [{ BearerAuth: [] }],
    request: { body: requestBody(updateMeSchema.openapi({ minProperties: 1 }), { fullName: "Nguyễn Văn Demo", reminderEnabled: true, reminderTime: "20:00" }) },
    responses: { 200: jsonResponse(UserResponseSchema, "Updated profile", { user: exampleUser }), 400: errorResponse, 401: errorResponse, 404: errorResponse },
  });

  registry.registerPath({
    method: "get", path: "/api/v1/subjects", tags: ["Subjects"], summary: "List current user's subjects",
    security: [{ BearerAuth: [] }],
    responses: { 200: jsonResponse(SubjectsResponseSchema, "Subject list", { subjects: [exampleSubject] }), 401: errorResponse },
  });
  registry.registerPath({
    method: "post", path: "/api/v1/subjects", tags: ["Subjects"], summary: "Create a subject",
    security: [{ BearerAuth: [] }],
    request: { body: requestBody(createSubjectSchema, { name: "Cơ sở dữ liệu", description: "Tài liệu và quiz môn Cơ sở dữ liệu", color: "#4F46E5" }) },
    responses: { 201: jsonResponse(SubjectResponseSchema, "Subject created", { subject: exampleSubject }), 400: errorResponse, 401: errorResponse },
  });
  registry.registerPath({
    method: "get", path: "/api/v1/subjects/{subjectId}", tags: ["Subjects"], summary: "Get an owned subject",
    security: [{ BearerAuth: [] }],
    request: { params: subjectIdParamsSchema },
    responses: { 200: jsonResponse(SubjectResponseSchema, "Subject details", { subject: exampleSubject }), 400: errorResponse, 401: errorResponse, 404: errorResponse },
  });
  registry.registerPath({
    method: "patch", path: "/api/v1/subjects/{subjectId}", tags: ["Subjects"], summary: "Update an owned subject",
    security: [{ BearerAuth: [] }],
    request: {
      params: subjectIdParamsSchema,
      body: requestBody(updateSubjectSchema.openapi({ minProperties: 1 }), { name: "Cơ sở dữ liệu nâng cao", description: "Đã cập nhật mô tả", color: "#7C3AED" }),
    },
    responses: { 200: jsonResponse(SubjectResponseSchema, "Subject updated", { subject: { ...exampleSubject, name: "Cơ sở dữ liệu nâng cao", description: "Đã cập nhật mô tả", color: "#7C3AED" } }), 400: errorResponse, 401: errorResponse, 404: errorResponse },
  });
  registry.registerPath({
    method: "delete", path: "/api/v1/subjects/{subjectId}",
    tags: ["Subjects"],
    summary: "Delete an owned subject after its PDF documents are removed; related quizzes cascade",
    security: [{ BearerAuth: [] }],
    request: { params: subjectIdParamsSchema },
    responses: { 204: { description: "Subject deleted" }, 400: errorResponse, 401: errorResponse, 404: errorResponse, 409: errorResponse },
  });

  const documentExample = {
    id: "bce9f36f-f369-49c7-88a9-91f75d66033d", subjectId: exampleSubject.id,
    originalFilename: "lecture-01.pdf", sizeBytes: 102400, status: "UPLOADED", pageCount: null,
    skippedPages: [], error: null, createdAt: "2026-11-21T10:00:00.000Z", processedAt: null,
  };
  const documentSchema = z.object({
    id: z.string().uuid(), subjectId: z.string().uuid(), originalFilename: z.string(), sizeBytes: z.number(),
    status: z.enum(["UPLOADED", "QUEUED", "PARSING", "READY", "FAILED_PARSING"]), pageCount: z.number().nullable(),
    skippedPages: z.array(z.object({ page_number: z.number(), reason: z.string() })),
    error: z.object({ code: z.string(), message: z.string().nullable() }).nullable(), createdAt: z.string(), processedAt: z.string().nullable(),
  }).openapi("Document");
  const params = { documentId: documentExample.id, pageNumber: 1 };
  registry.registerPath({ method: "post", path: "/api/v1/documents", tags: ["Documents"], summary: "Create PDF and presigned upload URL", security: [{ BearerAuth: [] }],
    description: "Upload raw PDF with PUT to uploadUrl using the returned Content-Type header, then call /process. Maximum 25 MB.",
    request: { body: requestBody(createDocumentSchema, { subjectId: exampleSubject.id, originalFilename: "lecture-01.pdf", mimeType: "application/pdf", sizeBytes: 102400 }) },
    responses: { 201: jsonResponse(z.object({ document: documentSchema, uploadUrl: z.string(), uploadMethod: z.string(), uploadHeaders: z.record(z.string()), uploadExpiresInSeconds: z.number() }), "Created", { document: documentExample, uploadUrl: "<presigned-put-url>", uploadMethod: "PUT", uploadHeaders: { "Content-Type": "application/pdf" }, uploadExpiresInSeconds: 300 }), 400: errorResponse, 401: errorResponse, 404: errorResponse } });
  registry.registerPath({ method: "get", path: "/api/v1/documents", tags: ["Documents"], summary: "List owned PDFs", security: [{ BearerAuth: [] }], request: { query: listDocumentsQuerySchema }, responses: { 200: jsonResponse(z.object({ documents: z.array(documentSchema) }), "Owned documents", { documents: [documentExample] }), 400: errorResponse, 401: errorResponse, 404: errorResponse } });
  registry.registerPath({
    method: "get",
    path: "/api/v1/documents/limits",
    tags: ["Documents"],
    summary: "Get server-configured PDF upload limits (maxPdfPages & maxPdfSizeBytes)",
    security: [{ BearerAuth: [] }],
    responses: {
      200: jsonResponse(DocumentLimitsSchema, "PDF upload limits", {
        maxPdfPages: 250,
        maxPdfSizeBytes: 25 * 1024 * 1024,
      }),
      401: errorResponse,
    },
  });
  registry.registerPath({ method: "get", path: "/api/v1/documents/{documentId}", tags: ["Documents"], summary: "Document details, skipped pages, and pre-signed WebP URLs", security: [{ BearerAuth: [] }], request: { params: documentParamsSchema }, responses: { 200: jsonResponse(z.object({ document: documentSchema, pages: z.array(z.object({ pageNumber: z.number(), width: z.number().optional(), height: z.number().optional(), isSkipped: z.boolean(), skipReason: z.string().nullable(), imageUrl: z.string().optional(), imageExpiresInSeconds: z.number().optional() })) }), "Document details", { document: documentExample, pages: [] }), 400: errorResponse, 401: errorResponse, 404: errorResponse } });
  registry.registerPath({ method: "post", path: "/api/v1/documents/{documentId}/process", tags: ["Documents"], summary: "Verify uploaded object and enqueue PDF processing (supports ?force=true for re-parse)", security: [{ BearerAuth: [] }], request: { params: documentParamsSchema, query: processDocumentQuerySchema }, responses: { 202: jsonResponse(z.object({ document: documentSchema, queued: z.boolean() }), "Queued or already processing", { document: { ...documentExample, status: "QUEUED" }, queued: true }), 400: errorResponse, 401: errorResponse, 404: errorResponse, 409: errorResponse, 503: errorResponse } });
  registry.registerPath({ method: "get", path: "/api/v1/documents/{documentId}/status", tags: ["Documents"], summary: "Poll live processing status", security: [{ BearerAuth: [] }], request: { params: documentParamsSchema }, responses: { 200: jsonResponse(z.object({ document: documentSchema, progress: z.number(), stage: z.string().optional(), stageLabel: z.string().optional(), processedPages: z.number().int().nonnegative().optional(), totalPages: z.number().int().nonnegative().optional() }), "Status", { document: { ...documentExample, status: "READY", pageCount: 3, skippedPages: [{ page_number: 2, reason: "TABLE_OF_CONTENTS" }] }, progress: 100, stage: "READY", stageLabel: "Hoàn tất, sẵn sàng tạo câu hỏi bám nguồn", processedPages: 3, totalPages: 3 }), 400: errorResponse, 401: errorResponse, 404: errorResponse } });
  registry.registerPath({ method: "get", path: "/api/v1/documents/{documentId}/pages/{pageNumber}", tags: ["Documents"], summary: "Get signed WebP page URL", security: [{ BearerAuth: [] }], request: { params: pageParamsSchema }, responses: { 200: jsonResponse(z.object({ page: z.object({ pageNumber: z.number(), width: z.number(), height: z.number(), isSkipped: z.boolean(), skipReason: z.string().nullable(), previousPageNumber: z.number().nullable(), nextPageNumber: z.number().nullable(), imageUrl: z.string(), imageExpiresInSeconds: z.number() }) }), "Page image", { page: { pageNumber: params.pageNumber, width: 1440, height: 1920, isSkipped: false, skipReason: null, previousPageNumber: null, nextPageNumber: 2, imageUrl: "<presigned-webp-url>", imageExpiresInSeconds: 900 } }), 400: errorResponse, 401: errorResponse, 404: errorResponse, 503: errorResponse } });
  registry.registerPath({ method: "delete", path: "/api/v1/documents/{documentId}", tags: ["Documents"], summary: "Delete PDF and its WebP images", security: [{ BearerAuth: [] }], request: { params: documentParamsSchema }, responses: { 204: { description: "Deleted" }, 400: errorResponse, 401: errorResponse, 404: errorResponse, 409: errorResponse, 503: errorResponse } });

  const bboxSchema = z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }).nullable();
  const questionSourceSchema = z.object({
    documentId: z.string().uuid(),
    documentName: z.string(),
    pageNumber: z.number().int().positive(),
    bbox: bboxSchema,
  }).openapi("QuestionSource");
  const questionMediaAssetSchema = z.object({
    imageUrl: z.string(),
    kind: z.enum(["figure", "table", "formula"]),
    caption: z.string().nullable(),
    pageNumber: z.number().int().positive(),
  }).openapi("QuestionMediaAsset");
  const quizSkippedDocSchema = z.object({
    documentId: z.string().uuid(),
    documentName: z.string(),
    pageCount: z.number().int().nonnegative(),
    skippedPages: z.array(z.object({ page_number: z.number(), reason: z.string() })),
  });
  const quizAttemptStatsSchema = z.object({
    completedCount: z.number().int().nonnegative(),
    inProgressAttemptId: z.string().uuid().nullable(),
    bestScore: z.number().int().nullable(),
    bestTotalQuestions: z.number().int().nullable(),
    bestPercent: z.number().int().nullable(),
    lastAttemptAt: z.string().nullable(),
  }).openapi("QuizAttemptStats");
  const quizAttemptHistoryItemSchema = z.object({
    id: z.string().uuid(),
    mode: z.enum(["IMMEDIATE", "REVIEW_AFTER_SUBMIT"]),
    score: z.number().int().nullable(),
    totalQuestions: z.number().int(),
    percent: z.number().int().nullable(),
    startedAt: z.string(),
    completedAt: z.string().nullable(),
    isBestScore: z.boolean(),
  }).openapi("QuizAttemptHistoryItem");
  const attemptResultStatsSchema = z.object({
    bestScore: z.number().int(),
    bestTotalQuestions: z.number().int(),
    bestPercent: z.number().int(),
    previousBestScore: z.number().int().nullable(),
    completedAttemptCount: z.number().int().nonnegative(),
    isNewBestScore: z.boolean(),
  }).openapi("AttemptResultStats");
  const quizSummarySchema = z.object({
    id: z.string().uuid(),
    subjectId: z.string().uuid(),
    title: z.string(),
    questionCount: z.number().int(),
    difficulty: z.string().optional(),
    customPrompt: z.string().nullable().optional(),
    status: z.enum(["GENERATING", "READY", "FAILED_LLM"]),
    promptVersion: z.string(),
    documentIds: z.array(z.string().uuid()),
    attemptStats: quizAttemptStatsSchema.optional(),
    createdAt: z.string(),
  }).openapi("QuizSummary");
  const questionVerificationStatusSchema = z
    .enum(["NONE", "VERIFIED_REVISED", "VERIFIED_CONFIRMED"])
    .openapi("QuestionVerificationStatus");
  const questionVerificationDetailSchema = z.object({
    status: questionVerificationStatusSchema,
    verifiedAt: z.string().nullable(),
    summary: z.string().nullable(),
    pdfPages: z.array(z.object({
      documentId: z.string().uuid(),
      documentName: z.string(),
      pageNumber: z.number().int().positive(),
    })),
    webSources: z.array(z.object({
      title: z.string(),
      url: z.string(),
    })),
    usedWebSearch: z.boolean(),
  }).openapi("QuestionVerificationDetail");
  const verificationBatchSummarySchema = z.object({
    processedCount: z.number().int().nonnegative(),
    revisedCount: z.number().int().nonnegative(),
    confirmedCount: z.number().int().nonnegative(),
    failedCount: z.number().int().nonnegative(),
  }).openapi("VerificationBatchSummary");
  const quizQuestionPublicSchema = z.object({
    id: z.string().uuid(),
    questionText: z.string(),
    options: z.array(z.string()).length(4),
    difficulty: z.string(),
    status: z.string().optional(),
    verificationStatus: questionVerificationStatusSchema.optional(),
    verifiedAt: z.string().nullable().optional(),
    hasSource: z.boolean().optional(),
    mediaAssets: z.array(questionMediaAssetSchema).optional(),
  }).openapi("QuizQuestionPublic");
  const attemptSummarySchema = z.object({
    id: z.string().uuid(),
    quizSetId: z.string().uuid(),
    mode: z.enum(["IMMEDIATE", "REVIEW_AFTER_SUBMIT"]),
    totalQuestions: z.number().int(),
    score: z.number().int().nullable(),
    startedAt: z.string(),
    completedAt: z.string().nullable(),
  }).openapi("AttemptSummary");
  const reviewItemSchema = z.object({
    questionId: z.string().uuid(),
    questionText: z.string(),
    options: z.array(z.string()).length(4),
    difficulty: z.string(),
    selectedIndex: z.number().int().nullable(),
    correctIndex: z.number().int(),
    isCorrect: z.boolean(),
    explanation: z.string(),
    sources: z.array(questionSourceSchema),
    sourceUnavailableReason: z.string().nullable(),
    verification: questionVerificationDetailSchema.nullable().optional(),
    mediaAssets: z.array(questionMediaAssetSchema).optional(),
  }).openapi("AttemptReviewItem");

  const exampleQuiz = {
    id: "8b7d4e21-3c65-4e3f-9d1a-6a1f2b3c4d5e",
    subjectId: exampleSubject.id,
    title: "Cơ sở dữ liệu — lecture-01",
    questionCount: 10,
    status: "READY",
    promptVersion: "quiz-v1",
    documentIds: [documentExample.id],
    createdAt: "2026-11-23T00:00:00.000Z",
  };
  const exampleQuestionId = "4f3e2d1c-1234-4a5b-8c9d-0e1f2a3b4c5d";
  const exampleAttemptId = "9a8b7c6d-4321-4e5f-9a0b-1c2d3e4f5a6b";
  const exampleSource = {
    documentId: documentExample.id,
    documentName: "lecture-01.pdf",
    pageNumber: 1,
    bbox: { x: 0.08, y: 0.14, width: 0.84, height: 0.22 },
  };
  const exampleQuestionPublic = {
    id: exampleQuestionId,
    questionText: "Khóa chính (Primary Key) trong bảng quan hệ có tính chất nào sau đây?",
    options: [
      "Duy nhất và không nhận giá trị NULL",
      "Có thể trùng lặp giữa các hàng",
      "Bắt buộc phải là kiểu chuỗi",
      "Chỉ được phép có tối đa 1 cột",
    ],
    difficulty: "medium",
    status: "ACTIVE",
    hasSource: true,
  };

  registry.registerPath({
    method: "post", path: "/api/v1/quizzes/generate", tags: ["Quizzes"],
    summary: "Generate a quiz from READY documents with optional natural-language chat prompt (or reuse valid user cache)",
    description: "Trả 200 nếu cache hit; trả 202 (GENERATING) nếu cache miss và đẩy job vào BullMQ; trả 422 kèm assistantMessage & suggestions nếu customPrompt vi phạm ràng buộc hoặc không khớp nội dung PDF.",
    security: [{ BearerAuth: [] }],
    request: {
      body: requestBody(generateQuizSchema, {
        subjectId: exampleSubject.id,
        documentIds: [documentExample.id],
        questionCount: 10,
        difficulty: "mixed",
        customPrompt: "Tập trung khái niệm trọng tâm trang 1-20, nhiều câu tình huống",
      }),
    },
    responses: {
      200: jsonResponse(z.object({ quiz: quizSummarySchema, cacheHit: z.boolean() }), "Reused cached READY quiz", { quiz: exampleQuiz, cacheHit: true }),
      202: jsonResponse(z.object({ quiz: quizSummarySchema, cacheHit: z.boolean() }), "Quiz generation enqueued", { quiz: { ...exampleQuiz, status: "GENERATING" }, cacheHit: false }),
      400: errorResponse, 401: errorResponse, 404: errorResponse, 422: errorResponse, 503: errorResponse,
    },
  });

  registry.registerPath({
    method: "get", path: "/api/v1/quizzes", tags: ["Quizzes"],
    summary: "List owned quizzes (optionally filtered by subjectId)",
    security: [{ BearerAuth: [] }],
    request: { query: listQuizzesQuerySchema },
    responses: {
      200: jsonResponse(z.object({ quizzes: z.array(quizSummarySchema) }), "Owned quizzes", { quizzes: [exampleQuiz] }),
      400: errorResponse, 401: errorResponse, 404: errorResponse,
    },
  });

  registry.registerPath({
    method: "get", path: "/api/v1/quizzes/{quizId}", tags: ["Quizzes"],
    summary: "Get quiz status, metadata, attempt history and active questions (without answers)",
    security: [{ BearerAuth: [] }],
    request: { params: quizIdParamsSchema },
    responses: {
      200: jsonResponse(
        z.object({
          quiz: quizSummarySchema.extend({
            pendingFlagCount: z.number().int().nonnegative().optional(),
            skippedPagesSummary: z.array(quizSkippedDocSchema).optional(),
            error: z.object({ code: z.string(), message: z.string() }).nullable(),
          }),
          questions: z.array(quizQuestionPublicSchema),
          attempts: z.array(quizAttemptHistoryItemSchema).optional(),
        }),
        "Quiz details",
        { quiz: { ...exampleQuiz, skippedPagesSummary: [], error: null }, questions: [exampleQuestionPublic], attempts: [] },
      ),
      400: errorResponse, 401: errorResponse, 404: errorResponse,
    },
  });

  registry.registerPath({
    method: "post", path: "/api/v1/quizzes/{quizId}/attempts", tags: ["Attempts"],
    summary: "Start a quiz attempt (lazily verifies pending flagged questions with PDF + Web Search before starting)",
    security: [{ BearerAuth: [] }],
    request: { params: quizIdParamsSchema, body: requestBody(createAttemptSchema, { mode: "IMMEDIATE" }) },
    responses: {
      201: jsonResponse(
        z.object({
          attempt: attemptSummarySchema,
          verificationSummary: verificationBatchSummarySchema.optional(),
          questions: z.array(quizQuestionPublicSchema),
        }),
        "Attempt created",
        {
          attempt: { id: exampleAttemptId, quizSetId: exampleQuiz.id, mode: "IMMEDIATE", totalQuestions: 10, score: null, startedAt: "2026-11-23T00:05:00.000Z", completedAt: null },
          verificationSummary: { processedCount: 0, revisedCount: 0, confirmedCount: 0, failedCount: 0 },
          questions: [{ id: exampleQuestionId, questionText: exampleQuestionPublic.questionText, options: exampleQuestionPublic.options, difficulty: "medium", verificationStatus: "NONE", verifiedAt: null }],
        },
      ),
      400: errorResponse, 401: errorResponse, 404: errorResponse,
    },
  });

  registry.registerPath({
    method: "get", path: "/api/v1/attempts/{attemptId}", tags: ["Attempts"],
    summary: "Get an owned attempt state (in-progress without answer leaks, or completed with full review)",
    security: [{ BearerAuth: [] }],
    request: { params: attemptIdParamsSchema },
    responses: {
      200: jsonResponse(
        z.object({
          attempt: attemptSummarySchema,
          attemptStats: attemptResultStatsSchema.nullable().optional(),
          questions: z.array(quizQuestionPublicSchema),
          answers: z.array(z.object({
            questionId: z.string().uuid(),
            selectedIndex: z.number().int(),
            isCorrect: z.boolean().optional(),
            correctIndex: z.number().int().optional(),
            explanation: z.string().optional(),
            sources: z.array(questionSourceSchema).optional(),
            sourceUnavailableReason: z.string().nullable().optional(),
            verification: questionVerificationDetailSchema.nullable().optional(),
          })),
          review: z.array(reviewItemSchema).nullable(),
        }),
        "Attempt state or completed review",
      ),
      400: errorResponse, 401: errorResponse, 404: errorResponse,
    },
  });

  registry.registerPath({
    method: "post", path: "/api/v1/attempts/{attemptId}/answers", tags: ["Attempts"],
    summary: "Submit an answer for a question in an attempt",
    description: "Với mode IMMEDIATE: trả kèm isCorrect, correctIndex, explanation và sources. Với mode REVIEW_AFTER_SUBMIT: chỉ trả xác nhận đã ghi lựa chọn (không lộ đáp án).",
    security: [{ BearerAuth: [] }],
    request: { params: attemptIdParamsSchema, body: requestBody(submitAnswerSchema, { questionId: exampleQuestionId, selectedIndex: 0 }) },
    responses: {
      200: jsonResponse(
        z.object({
          attemptId: z.string().uuid(),
          questionId: z.string().uuid(),
          selectedIndex: z.number().int(),
          alreadyAnswered: z.boolean(),
          recorded: z.boolean(),
          isCorrect: z.boolean().optional(),
          correctIndex: z.number().int().optional(),
          explanation: z.string().optional(),
          sources: z.array(questionSourceSchema).optional(),
          sourceUnavailableReason: z.string().nullable().optional(),
          verification: questionVerificationDetailSchema.nullable().optional(),
        }),
        "Answer recorded",
        {
          attemptId: exampleAttemptId,
          questionId: exampleQuestionId,
          selectedIndex: 0,
          alreadyAnswered: false,
          recorded: true,
          isCorrect: true,
          correctIndex: 0,
          explanation: "Khóa chính xác định duy nhất mỗi bản ghi và không được phép NULL.",
          sources: [exampleSource],
          sourceUnavailableReason: null,
        },
      ),
      400: errorResponse, 401: errorResponse, 404: errorResponse, 409: errorResponse,
    },
  });

  registry.registerPath({
    method: "post", path: "/api/v1/attempts/{attemptId}/complete", tags: ["Attempts"],
    summary: "Complete an attempt, score once, push wrong answers to Leitner Box 1 and return full review",
    description: "Idempotent: gọi lặp trả cùng kết quả, không tạo trùng thẻ Leitner.",
    security: [{ BearerAuth: [] }],
    request: { params: attemptIdParamsSchema },
    responses: {
      200: jsonResponse(
        z.object({
          attempt: attemptSummarySchema,
          attemptStats: attemptResultStatsSchema.optional(),
          review: z.array(reviewItemSchema),
        }),
        "Attempt completed with full review",
        {
          attempt: { id: exampleAttemptId, quizSetId: exampleQuiz.id, mode: "REVIEW_AFTER_SUBMIT", totalQuestions: 10, score: 8, startedAt: "2026-11-23T00:05:00.000Z", completedAt: "2026-11-23T00:12:00.000Z" },
          review: [{
            questionId: exampleQuestionId,
            questionText: exampleQuestionPublic.questionText,
            options: exampleQuestionPublic.options,
            difficulty: "medium",
            selectedIndex: 0,
            correctIndex: 0,
            isCorrect: true,
            explanation: "Khóa chính xác định duy nhất mỗi bản ghi và không được phép NULL.",
            sources: [exampleSource],
            sourceUnavailableReason: null,
          }],
        },
      ),
      400: errorResponse, 401: errorResponse, 404: errorResponse,
    },
  });

  registry.registerPath({
    method: "post", path: "/api/v1/questions/{questionId}/flags", tags: ["Flags"],
    summary: "Flag a question for AI cross-checking on next retake (up to 3 verifications per question)",
    security: [{ BearerAuth: [] }],
    request: { params: questionIdParamsSchema, body: requestBody(createFlagSchema, { reasonCode: "WRONG_SOURCE", note: "Trang nguồn không khớp với giải thích." }) },
    responses: {
      201: jsonResponse(
        z.object({
          flag: z.object({
            id: z.string().uuid(),
            questionId: z.string().uuid(),
            reasonCode: z.string(),
            note: z.string().nullable(),
            verificationStatus: z.enum(["PENDING", "VERIFYING", "ACCEPTED_FIXED", "REJECTED_VALID", "FAILED"]).optional(),
            createdAt: z.string(),
          }),
          questionStatus: z.enum(["ACTIVE", "UNDER_REVIEW", "HIDDEN"]),
          remainingVerifications: z.number().int().nonnegative().optional(),
        }),
        "Flag created",
        {
          flag: { id: "11111111-2222-4333-8444-555555555555", questionId: exampleQuestionId, reasonCode: "WRONG_SOURCE", note: "Trang nguồn không khớp với giải thích.", verificationStatus: "PENDING", createdAt: "2026-11-23T00:15:00.000Z" },
          questionStatus: "UNDER_REVIEW",
          remainingVerifications: 3,
        },
      ),
      400: errorResponse, 401: errorResponse, 404: errorResponse, 409: errorResponse,
    },
  });

  registry.registerPath({
    method: "post", path: "/api/v1/telemetry/source-opened", tags: ["Telemetry"],
    summary: "Record when the user explicitly opens a source page",
    security: [{ BearerAuth: [] }],
    request: {
      body: requestBody(sourceOpenedSchema, {
        questionId: exampleQuestionId,
        documentId: documentExample.id,
        pageNumber: 1,
        attemptId: exampleAttemptId,
        hadBbox: true,
      }),
    },
    responses: {
      201: jsonResponse(
        z.object({
          event: z.object({
            id: z.string().uuid(),
            attemptId: z.string().uuid().nullable(),
            reviewEventId: z.string().uuid().nullable(),
            questionId: z.string().uuid(),
            documentId: z.string().uuid(),
            pageNumber: z.number().int(),
            hadBbox: z.boolean(),
            openedAt: z.string(),
          }),
        }),
        "Source open event recorded",
        {
          event: {
            id: "22222222-3333-4444-8555-666666666666",
            attemptId: exampleAttemptId,
            reviewEventId: null,
            questionId: exampleQuestionId,
            documentId: documentExample.id,
            pageNumber: 1,
            hadBbox: true,
            openedAt: "2026-11-23T00:16:00.000Z",
          },
        },
      ),
      400: errorResponse, 401: errorResponse, 404: errorResponse,
    },
  });

  const ratioMetricSchema = z.object({ value: z.number(), numerator: z.number(), denominator: z.number() });
  registry.registerPath({
    method: "get", path: "/api/v1/telemetry/metrics", tags: ["Telemetry"],
    summary: "Aggregate all 10 DuoQuiz observability KPIs, LLM usage/cost and hypothesis thresholds",
    security: [{ BearerAuth: [] }],
    responses: {
      200: jsonResponse(
        z.object({
          metrics: z.object({
            uploadToReadyRate: ratioMetricSchema,
            skippedPagesRatio: ratioMetricSchema,
            quizCompletionRate: ratioMetricSchema,
            sourceOpenRate: ratioMetricSchema,
            flagRate: ratioMetricSchema,
            wrongToRightRecovery: ratioMetricSchema,
            weeklyActiveReviewDays: ratioMetricSchema,
            reminderOptOutRate: ratioMetricSchema,
            costPerReadyDocumentUsd: ratioMetricSchema,
            cacheReuseRate: ratioMetricSchema,
            llmUsage: z.object({ inputTokens: z.number(), outputTokens: z.number(), cachedTokens: z.number(), estimatedCostUsd: z.number() }),
            hypothesisChecks: z.object({
              sourceOpenTargetThreshold: z.number(),
              sourceOpenTargetMet: z.boolean().nullable(),
              flagAcceptableMaxThreshold: z.number(),
              flagStopPipelineThreshold: z.number(),
              flagRateStatus: z.enum(["INSUFFICIENT_DATA", "ACCEPTABLE", "WARNING", "STOP_AND_FIX_PIPELINE"]),
            }),
          }),
        }),
        "Aggregated telemetry metrics",
        {
          metrics: {
            uploadToReadyRate: { value: 1, numerator: 2, denominator: 2 },
            skippedPagesRatio: { value: 0.1, numerator: 1, denominator: 10 },
            quizCompletionRate: { value: 1, numerator: 2, denominator: 2 },
            sourceOpenRate: { value: 0.5, numerator: 1, denominator: 2 },
            flagRate: { value: 0.05, numerator: 1, denominator: 20 },
            wrongToRightRecovery: { value: 0.75, numerator: 3, denominator: 4 },
            weeklyActiveReviewDays: { value: 0.4286, numerator: 3, denominator: 7 },
            reminderOptOutRate: { value: 0, numerator: 0, denominator: 1 },
            costPerReadyDocumentUsd: { value: 0.00045, numerator: 0.0009, denominator: 2 },
            cacheReuseRate: { value: 0.3333, numerator: 1, denominator: 3 },
            llmUsage: { inputTokens: 4200, outputTokens: 1200, cachedTokens: 0, estimatedCostUsd: 0.0009 },
            hypothesisChecks: {
              sourceOpenTargetThreshold: 0.3,
              sourceOpenTargetMet: true,
              flagAcceptableMaxThreshold: 0.1,
              flagStopPipelineThreshold: 0.2,
              flagRateStatus: "ACCEPTABLE",
            },
          },
        },
      ),
      401: errorResponse,
    },
  });

  registry.registerPath({
    method: "get", path: "/api/v1/reviews/due", tags: ["Reviews"],
    summary: "List due or early-practice Leitner review cards and Box 1-4 summary",
    description: "Mặc định trả thẻ đã đến hạn ôn (scope=due, nextReviewAt <= now). Hỗ trợ scope=early để ôn sớm thẻ chưa đến hạn mà không lộ đáp án trước khi trả lời.",
    security: [{ BearerAuth: [] }],
    request: { query: dueReviewsQuerySchema },
    responses: {
      200: jsonResponse(
        z.object({
          scope: z.enum(["due", "early"]),
          summary: z.object({
            totalCards: z.number().int(),
            dueCount: z.number().int(),
            dueSubjectCount: z.number().int(),
            upcomingCount: z.number().int(),
            masteredCount: z.number().int(),
            nextDueAt: z.string().nullable(),
            boxes: z.object({ box1: z.number().int(), box2: z.number().int(), box3: z.number().int(), box4: z.number().int() }),
          }),
          dueCards: z.array(z.object({
            cardId: z.string().uuid(),
            questionId: z.string().uuid(),
            subjectId: z.string().uuid(),
            subjectName: z.string(),
            box: z.number().int(),
            intervalDays: z.number().int(),
            wrongCount: z.number().int(),
            correctStreak: z.number().int(),
            status: z.enum(["ACTIVE", "MASTERED"]),
            lastReviewedAt: z.string().nullable(),
            nextReviewAt: z.string(),
            question: z.object({
              id: z.string().uuid(),
              questionText: z.string(),
              options: z.array(z.string()).length(4),
              difficulty: z.string(),
              verificationStatus: questionVerificationStatusSchema.optional(),
              verifiedAt: z.string().nullable().optional(),
              mediaAssets: z.array(questionMediaAssetSchema),
            }),
          })),
        }),
        "Due or early-practice review cards",
        {
          scope: "due",
          summary: {
            totalCards: 4,
            dueCount: 1,
            dueSubjectCount: 1,
            upcomingCount: 3,
            masteredCount: 1,
            nextDueAt: "2026-11-24T00:00:00.000Z",
            boxes: { box1: 2, box2: 1, box3: 0, box4: 1 },
          },
          dueCards: [{
            cardId: "33333333-4444-4555-8666-777777777777",
            questionId: exampleQuestionId,
            subjectId: exampleSubject.id,
            subjectName: exampleSubject.name,
            box: 1,
            intervalDays: 1,
            wrongCount: 1,
            correctStreak: 0,
            status: "ACTIVE",
            lastReviewedAt: null,
            nextReviewAt: "2026-11-23T00:00:00.000Z",
            question: {
              id: exampleQuestionId,
              questionText: exampleQuestionPublic.questionText,
              options: exampleQuestionPublic.options,
              difficulty: "medium",
              mediaAssets: [],
            },
          }],
        },
      ),
      400: errorResponse, 401: errorResponse, 404: errorResponse,
    },
  });

  registry.registerPath({
    method: "post", path: "/api/v1/reviews/{questionId}/answer", tags: ["Reviews"],
    summary: "Submit an answer for a Leitner review card (Box 1-4: 1/3/7/14 days, or early practice)",
    description: "Server tự chấm điểm. Khi thẻ đến hạn: đúng tăng hộp tối đa 4 (MASTERED), sai về Box 1. Khi practiceEarly=true trên thẻ chưa đến hạn: chấm đúng/sai và trả giải thích/nguồn nhưng giữ nguyên hộp & lịch đến hạn.",
    security: [{ BearerAuth: [] }],
    request: { params: reviewQuestionParamsSchema, body: requestBody(answerReviewSchema, { selectedIndex: 0, practiceEarly: false }) },
    responses: {
      200: jsonResponse(
        z.object({
          reviewEventId: z.string().uuid().nullable(),
          questionId: z.string().uuid(),
          selectedIndex: z.number().int(),
          alreadyReviewed: z.boolean(),
          isEarlyPractice: z.boolean(),
          isCorrect: z.boolean(),
          correctIndex: z.number().int(),
          explanation: z.string(),
          sources: z.array(questionSourceSchema),
          sourceUnavailableReason: z.string().nullable(),
          verification: questionVerificationDetailSchema.nullable().optional(),
          previousBox: z.number().int(),
          newBox: z.number().int(),
          intervalDays: z.number().int(),
          status: z.enum(["ACTIVE", "MASTERED"]),
          correctStreak: z.number().int(),
          wrongCount: z.number().int(),
          nextReviewAt: z.string(),
        }),
        "Review graded and Leitner box updated",
        {
          reviewEventId: "44444444-5555-4666-8777-888888888888",
          questionId: exampleQuestionId,
          selectedIndex: 0,
          alreadyReviewed: false,
          isEarlyPractice: false,
          isCorrect: true,
          correctIndex: 0,
          explanation: "Khóa chính xác định duy nhất mỗi bản ghi và không được phép NULL.",
          sources: [exampleSource],
          sourceUnavailableReason: null,
          previousBox: 1,
          newBox: 2,
          intervalDays: 3,
          status: "ACTIVE",
          correctStreak: 1,
          wrongCount: 1,
          nextReviewAt: "2026-11-26T00:00:00.000Z",
        },
      ),
      400: errorResponse, 401: errorResponse, 404: errorResponse,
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
    tags: [
      { name: "System", description: "Service health and dependencies" },
      { name: "Auth", description: "Registration, login, token and password recovery" },
      { name: "Users", description: "Current user profile" },
      { name: "Subjects", description: "Owned subject CRUD" },
      { name: "Documents", description: "PDF upload, processing and source pages" },
      { name: "Quizzes", description: "Quiz generation, cache reuse and status polling" },
      { name: "Attempts", description: "IMMEDIATE and REVIEW_AFTER_SUBMIT quiz attempts" },
      { name: "Reviews", description: "Leitner Box 1-4 spaced repetition reviews" },
      { name: "Flags", description: "Question quality flagging" },
      { name: "Telemetry", description: "Source-opened events and aggregated quality/cost metrics" },
    ],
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

