# Tài liệu bàn giao cuối cùng — DuoQuiz Backend (M1–M5)

> Cập nhật: 10/12/2026  
> Phạm vi: Toàn bộ Backend API, BullMQ Workers, OpenAPI/Swagger, Docker/Healthcheck, Hardening (H1–H5, M1–M10, L1–L2, R1–R10, S1–S3) và Telemetry Observability (Semester MVP).  
> Bằng chứng kiểm chứng mới nhất (`RUN_BACKEND_DB_TEST=1`, `RUN_BACKEND_S3_TEST=1`, `RUN_BACKEND_DOCLING_TEST` không bật): `pnpm typecheck`, `pnpm lint`, `pnpm build` PASS; **21/22 test files PASS, 1 skipped — 57 passed, 1 skipped (58 tests)** (`documents-docling-e2e.test.ts` skipped); migration `20261209160000_r1_r10_hardening` đã kiểm chứng cả upgrade DB lẫn DB sạch; frontend `schema.d.ts` đồng bộ và qua `tsc --noEmit`.

---

## 1. Tổng hợp toàn bộ API đã triển khai (tiền tố `/api/v1`)

| Nhóm | Endpoint | Auth | Người nhận bàn giao |
| --- | --- | --- | --- |
| System | `GET /health`, `GET /docs/`, `GET /openapi.json` | Public | Người 5, Người 1–2 |
| Auth | `POST /auth/register`, `/auth/login`, `/auth/google`, `/auth/refresh`, `/auth/logout`, `/auth/forgot-password`, `/auth/verify-otp`, `/auth/reset-password` | Public | Người 1 |
| Users | `GET /users/me`, `PATCH /users/me` (`reminderEnabled`, `reminderTime`) | Bearer JWT | Người 1, Người 2 |
| Subjects | `GET/POST /subjects`, `GET/PATCH/DELETE /subjects/:subjectId` | Bearer JWT | Người 1 |
| Documents | `POST /documents`, `GET /documents`, `GET /documents/:documentId`, `POST /documents/:documentId/process`, `GET /documents/:documentId/status`, `GET /documents/:documentId/pages/:pageNumber`, `DELETE /documents/:documentId` | Bearer JWT | Người 1, Người 2 |
| Quizzes | `POST /quizzes/generate`, `GET /quizzes`, `GET /quizzes/:quizId` | Bearer JWT | Người 2 |
| Attempts | `POST /quizzes/:quizId/attempts`, `POST /attempts/:attemptId/answers`, `POST /attempts/:attemptId/complete` | Bearer JWT | Người 2 |
| Reviews | `GET /reviews/due`, `POST /reviews/:questionId/answer` | Bearer JWT | Người 2 |
| Flags | `POST /questions/:questionId/flags` | Bearer JWT | Người 2 |
| Telemetry | `POST /telemetry/source-opened`, `GET /telemetry/metrics` | Bearer JWT | Người 2, Nhóm đánh giá |

- **OpenAPI Contract:** `duoQuiz-infra/contracts/openapi.json`
- **Generated Frontend Types:** `duoQuiz-frontend/src/api/generated/schema.d.ts` (đã đồng bộ và qua `tsc --noEmit`)
- **Chi tiết từng giai đoạn cho FE:**
  - M1 & M2: `duoQuiz-backend/docs/M1_M2_FE_HANDOFF.md`
  - M3: `duoQuiz-backend/docs/M3_FE_HANDOFF.md`
  - M4: `duoQuiz-backend/docs/M4_FE_HANDOFF.md`

---

## 2. Hướng dẫn chạy & triển khai cho Người 5 (DevOps / Docker)

### Chạy bằng Docker Compose (khuyến nghị)
1. Sao chép `duoQuiz-infra/.env.example` → `duoQuiz-infra/.env` và `duoQuiz-backend/.env.example` → `duoQuiz-backend/.env`.
   - **Bắt buộc ở production:** thay `JWT_ACCESS_SECRET` và `JWT_REFRESH_SECRET` thành 2 chuỗi ngẫu nhiên khác nhau (≥ 32 ký tự); không commit `.env`.
   - Đặt `S3_PUBLIC_ENDPOINT` là địa chỉ host mà điện thoại Android truy cập được (ví dụ `http://10.0.2.2:9000` cho emulator hoặc IP LAN/HTTPS domain cho máy thật).
   - Điền `GEMINI_API_KEY` (hoặc `LLM_PROVIDER=fake` khi test offline), `GOOGLE_CLIENT_ID`, và `SMTP_*` nếu bật đăng nhập Google / quên mật khẩu thật.
2. Khởi chạy hạ tầng + backend:
   ```bash
   cd duoQuiz-infra
   docker compose up -d --build
   ```
3. Chạy Prisma migration từ DB sạch:
   ```bash
   cd duoQuiz-backend
   pnpm prisma:migrate:deploy
   ```
4. Kiểm tra healthcheck:
   - `duoQuiz-backend/Dockerfile` và `duoQuiz-infra/docker-compose.yml` đã cấu hình `HEALTHCHECK` gọi `GET /api/v1/health`.
   - `GET http://localhost:4000/api/v1/health` trả trạng thái của `postgres`, `redis`, `storage`, `docling`.

### Chạy phát triển trên máy local
```bash
cd duoQuiz-backend
pnpm install
pnpm prisma:generate
pnpm prisma:migrate:deploy
pnpm dev         # Terminal 1: API server (port 4000)
pnpm dev:worker  # Terminal 2: BullMQ worker (process-document + generate-quiz)
```

---

## 3. Lệnh kiểm thử & nghiệm thu kỹ thuật

```powershell
cd duoQuiz-backend
pnpm typecheck
pnpm lint
pnpm build
pnpm openapi:export

# Chạy toàn bộ test (yêu cầu Docker Postgres, Redis, MinIO đang chạy)
$env:RUN_BACKEND_DB_TEST = "1"
$env:RUN_BACKEND_S3_TEST = "1"
pnpm exec vitest run --pool=forks --maxWorkers=1 --no-file-parallelism

# Chạy E2E với Docling thật (yêu cầu duoquiz-docling đang healthy)
$env:RUN_BACKEND_DOCLING_TEST = "1"
pnpm exec vitest run tests/integration/documents-docling-e2e.test.ts --pool=forks --maxWorkers=1 --no-file-parallelism
```

---

## 4. Quan sát, Telemetry (10 KPI) & Bảo mật

Endpoint `GET /api/v1/telemetry/metrics` tính đầy đủ 10 chỉ số kèm `numerator`, `denominator` và `hypothesisChecks`:

| KPI | Tử số / Mẫu số | Ghi chú & giới hạn |
| --- | --- | --- |
| `uploadToReadyRate` | Số PDF `READY` / Tổng số PDF đã upload và xử lý (`QUEUED/PARSING/READY/FAILED_PARSING`, loại bỏ bản nháp chưa upload) | Đo theo tài khoản đang đăng nhập |
| `skippedPagesRatio` | Số trang `isSkipped = true` / Tổng `document_pages` | Phản ánh tỷ lệ trang bìa/ít chữ |
| `quizCompletionRate` | Số `quiz_attempts` đã complete / Tổng attempts | — |
| `sourceOpenRate` | Số câu review riêng biệt có `source_open_events` (distinct `(attemptId, questionId)` cho attempt đã complete + distinct `reviewEventId` cho ôn Leitner) / Tổng số câu review (tổng câu attempt đã complete + tổng `review_events`) | Ngưỡng giả thuyết mục tiêu: **≥ 30%** |
| `flagRate` | Tổng `question_flags` / Tổng số câu hỏi riêng biệt đã hiển thị trong attempt/review | Chấp nhận **≤ 10%**; **≥ 20%** trả trạng thái `STOP_AND_FIX_PIPELINE` |
| `wrongToRightRecovery` | Số `review_cards` có ≥1 `review_events` đúng / Tổng `review_cards` | Đo khả năng nhớ lại câu từng làm sai |
| `weeklyActiveReviewDays` | Số ngày UTC riêng biệt có `review_events` trong 7 ngày gần nhất / 7 | — |
| `reminderOptOutRate` | User tắt nhắc ôn trong 7 ngày đầu sau đăng ký (dùng trường riêng `reminder_opted_out_at`, không dùng `updated_at`; bật lại sẽ reset `null`) / 1 | Phạm vi single-user trên endpoint cá nhân; tài khoản cũ thiếu timestamp trả mẫu số `0` |
| `costPerReadyDocumentUsd` | Tổng `estimated_cost_usd` / Số PDF `READY` | Tính từ `llm_usage_events` (commit độc lập trước publish để không mất khi rollback) |
| `cacheReuseRate` | Số run `CACHE_HIT` / Tổng lượt yêu cầu tạo quiz (`quiz_sets` gồm cả `FAILED_LLM` + `coalesced_request_count` + `CACHE_HIT`) | Không bị lệch bởi LLM fallback hay worker retry |

**Bảo mật & riêng tư:**
- Toàn bộ route riêng tư bắt buộc qua `authMiddleware` (JWT Bearer), lọc `userId` ở tầng service/DB, không tin `userId` từ body/query.
- Presigned PUT (5 phút) và presigned GET WebP (15 phút) trên private bucket; không gửi secret xuống app.
- Structured JSON log (`pino`) đã cấu hình `redact` toàn bộ `authorization`, `password`, `passwordHash`, `otp`, `code`, `token`, `accessToken`, `refreshToken`, `resetToken`, `apiKey`, `GEMINI_API_KEY`, `OPENAI_API_KEY`, `SMTP_PASS`, `S3_SECRET_KEY`; không log nội dung slide đầy đủ.
