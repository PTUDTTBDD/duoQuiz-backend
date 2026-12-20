# DuoQuiz Backend (`duoQuiz-backend`)

Dịch vụ **Backend API & BullMQ Background Worker** cho ứng dụng học tập **DuoQuiz**, xây dựng bằng Node.js 22, ExpressJS, TypeScript, Prisma ORM, PostgreSQL 16 và Redis 7.

## Hệ sinh thái 3 kho mã nguồn (`PTUDTTBDD`)

| Kho mã nguồn                                                        | Vai trò                                                                            |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| [`duoQuiz-frontend`](https://github.com/PTUDTTBDD/duoQuiz-frontend) | Ứng dụng di động React Native / Expo                                               |
| [`duoQuiz-backend`](https://github.com/PTUDTTBDD/duoQuiz-backend)   | REST API, Prisma ORM, BullMQ Worker, LLM Quiz Generator & Flag Verifier            |
| [`duoQuiz-infra`](https://github.com/PTUDTTBDD/duoQuiz-infra)       | Docker Compose, Docling PDF Sidecar, OpenAPI Contract & hướng dẫn triển khai Cloud |

## Dịch vụ Production đang hoạt động (Mục 3.6)

- **Base URL:** `https://duoquiz-api-hcmut.duckdns.org/api/v1`
- **Healthcheck (Postgres + Redis + R2 + Docling):** `https://duoquiz-api-hcmut.duckdns.org/api/v1/health`
- **Swagger UI (thử API trực tiếp):** `https://duoquiz-api-hcmut.duckdns.org/api/v1/docs`
- **OpenAPI JSON Contract:** `https://duoquiz-api-hcmut.duckdns.org/api/v1/openapi.json`

---

## Công nghệ & Kiến trúc hệ thống

- **Runtime & Framework:** Node.js `22`, Express `4`, TypeScript `5.7`, `helmet`, `cors`, `express-rate-limit`, `pino` (structured logging có redaction bí mật)
- **Dữ liệu & Hàng đợi:** PostgreSQL `16` + Prisma ORM `6`, Redis `7` (`ioredis`) + BullMQ `5`
- **Xác thực & Email:** Argon2id password hashing, JWT Access/Refresh Token rotation, `google-auth-library`, `nodemailer` (OTP lưu dạng HMAC-SHA-256)
- **Lưu trữ & AI:** AWS S3 SDK v3 (Cloudflare R2 mặc định, MinIO dự phòng), Docling OCR sidecar, Google Gemini (`@google/genai`) tự động fallback sang OpenRouter (`openai` SDK)
- **Contract & Kiểm thử:** Zod + `@asteasolutions/zod-to-openapi`, Swagger UI, Vitest + Supertest

### Cấu trúc thư mục

```text
duoQuiz-backend/
├── prisma/
│   ├── schema.prisma            # Mô hình dữ liệu (users, subjects, documents, quizzes, attempts, reviews, flags...)
│   └── migrations/              # Lịch sử migration SQL cho PostgreSQL
├── src/
│   ├── app.ts                   # Khởi tạo Express app, middleware bảo mật, Swagger UI và mount router
│   ├── server.ts                # Entrypoint HTTP API Server (port 4000)
│   ├── worker.ts                # Entrypoint BullMQ Worker xử lý nền (OCR PDF & sinh Quiz)
│   ├── config/                  # Validate biến môi trường (env.ts), Prisma & Redis client
│   ├── docs/                    # openapi.generator.ts (xuất Shared OpenAPI Contract)
│   ├── integrations/            # Client kết nối S3/R2, Docling, Gemini/OpenRouter LLM, SMTP Email
│   ├── middlewares/             # Auth JWT, requestId, rate limiting, error handler chuẩn hóa
│   ├── queues/                  # Định nghĩa hàng đợi BullMQ (process-document, generate-quiz)
│   └── modules/                 # Kiến trúc phân tách theo miền nghiệp vụ
│       ├── health/              # GET /api/v1/health (kiểm tra Postgres, Redis, R2, Docling)
│       ├── auth/                # Đăng ký, đăng nhập, Google OAuth, Refresh/Logout, Quên mật khẩu OTP
│       ├── users/               # Hồ sơ cá nhân & cấu hình nhắc ôn hằng ngày
│       ├── subjects/            # Quản lý thư mục môn học (CRUD, ràng buộc SUBJECT_NOT_EMPTY)
│       ├── documents/           # Presigned upload PDF, kích hoạt Docling OCR, theo dõi tiến độ & trang WebP
│       ├── quizzes/             # Phân tích prompt guardrail, sinh câu hỏi bám nguồn slide + cache key
│       ├── attempts/            # Phiên làm bài (IMMEDIATE & REVIEW_AFTER_SUBMIT), lịch sử & điểm cao nhất
│       ├── reviews/             # Hệ thống ôn tập ngắt quãng Leitner (4 hộp 1–3–7–14 ngày, ôn sớm)
│       ├── flags/               # Báo lỗi câu hỏi & kiểm chứng tự động (AI + đối chiếu nguồn/web search)
│       └── telemetry/           # Ghi nhận sự kiện mở nguồn slide & theo dõi sử dụng
├── tests/
│   ├── unit/                    # Unit test (auth, leitner, prompt analyzer, quiz validator, flag verifier...)
│   └── integration/             # Integration test (API, Swagger docs, DB/storage regression)
└── Dockerfile                   # Multi-stage build Node 22 Alpine (user không phải root)
```

---

## Tổng quan các nhóm API (`/api/v1`)

| Nhóm                  | Prefix                              | Chức năng chính                                                                                                      |
| --------------------- | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| **Health & Docs**     | `/health`, `/docs`, `/openapi.json` | Kiểm tra kết nối 4 dịch vụ phụ thuộc, tài liệu Swagger tương tác và contract JSON                                    |
| **Auth**              | `/auth/*`                           | `register`, `login`, `google`, `refresh`, `logout`, `forgot-password`, `verify-otp`, `reset-password`                |
| **Users**             | `/users/me`                         | Lấy / cập nhật tên hiển thị, bật/tắt và đổi giờ nhắc ôn tập                                                          |
| **Subjects**          | `/subjects/*`                       | CRUD môn học tách biệt theo `userId`; chặn xóa (`409 SUBJECT_NOT_EMPTY`) nếu còn PDF                                 |
| **Documents**         | `/documents/*`                      | Xin presigned `uploadUrl` (PUT PDF lên R2), kích hoạt OCR `process`, poll `status`, lấy trang WebP & xóa dọn storage |
| **Quizzes**           | `/quizzes/*`                        | Sinh bộ quiz 1–25 câu từ PDF đã `READY` theo prompt tùy chỉnh, xem danh sách & chi tiết bộ quiz                      |
| **Attempts**          | `/attempts/*`                       | Tạo phiên làm bài (2 chế độ), lưu/chấm đáp án, nộp bài, xem kết quả kèm trích dẫn nguồn & tọa độ bbox                |
| **Reviews (Leitner)** | `/reviews/*`                        | Tổng quan 4 hộp Leitner, lấy danh sách thẻ đến hạn / ôn sớm (`scope=due\|early`), chấm kết quả thăng/hạ hộp          |
| **Flags**             | `/questions/:questionId/flags`      | Báo lỗi câu hỏi sai/mơ hồ và chạy luồng kiểm chứng tự động                                                           |
| **Telemetry**         | `/telemetry/*`                      | Ghi nhận tương tác mở nguồn slide và theo dõi chi phí/sử dụng                                                        |

> **Quy ước phát triển API:** Mỗi thay đổi endpoint phải đồng bộ đầy đủ route, Zod schema, OpenAPI/Swagger (`src/docs/openapi.generator.ts`) và unit/integration test. Sau khi sửa contract, chạy `pnpm openapi:export` để cập nhật `../duoQuiz-infra/contracts/openapi.json`, rồi chạy `pnpm api:sync` bên `duoQuiz-frontend`.

---

## Quy ước Port & Cấu hình môi trường (`.env`)

### Quy ước Port PostgreSQL

- **Chạy từ máy local (host Windows/macOS/Linux):** `localhost:5434`
- **Chạy trong Docker network (`duoquiz-net`):** `postgres:5432`

### Các biến môi trường chính (`.env.example`)

Sao chép `.env.example` thành `.env` _(tuyệt đối không commit `.env`)_:

| Nhóm biến            | Biến chính                                                                                                                                                                 | Ghi chú                                                                                                                         |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| **Server**           | `NODE_ENV`, `PORT`                                                                                                                                                         | Mặc định `PORT=4000`                                                                                                            |
| **Database & Queue** | `DATABASE_URL`, `REDIS_URL`                                                                                                                                                | Local dùng `localhost:5434` và `localhost:6379`                                                                                 |
| **JWT Auth**         | `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `JWT_ACCESS_EXPIRES_IN`, `JWT_REFRESH_EXPIRES_IN`                                                                               | Thay bằng **2 chuỗi ngẫu nhiên khác nhau tối thiểu 32 ký tự** khi deploy production                                             |
| **Google OAuth**     | `GOOGLE_CLIENT_ID`                                                                                                                                                         | Dùng chung Web Client ID với `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID` của frontend; để trống sẽ trả `503 GOOGLE_NOT_CONFIGURED`       |
| **SMTP Email OTP**   | `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM`                                                                                                           | Để trống `/auth/forgot-password` trả `503 EMAIL_NOT_CONFIGURED`; OTP lưu dạng HMAC-SHA-256, hiệu lực 10 phút, tối đa 5 lần thử  |
| **Object Storage**   | `S3_ENDPOINT`, `S3_PUBLIC_ENDPOINT`, `S3_REGION`, `S3_FORCE_PATH_STYLE`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`                                                     | Mặc định **Cloudflare R2** (`S3_PUBLIC_ENDPOINT` phải là URL điện thoại truy cập được); có hỗ trợ MinIO dự phòng cho offline/CI |
| **Docling Sidecar**  | `DOCLING_SERVICE_URL`, `MAX_PDF_PAGES`                                                                                                                                     | Local: `http://localhost:8001`, Docker: `http://docling-service:8001`; mặc định `MAX_PDF_PAGES=250`                             |
| **LLM Provider**     | `LLM_PROVIDER`, `GEMINI_API_KEY`, `LLM_MODEL`, `LLM_FALLBACK_MODEL`, `OPENROUTER_API_KEY`, `OPENROUTER_QUIZ_MODEL`, `OPENROUTER_QUIZ_FALLBACK_MODEL`, `LLM_PROMPT_VERSION` | Ưu tiên Gemini (`gemini-3.5-flash-lite`), tự động fallback sang OpenRouter khi lỗi/hết quota                                    |

---

## Hướng dẫn cài đặt, build và chạy dự án (Mục 3.6)

### 1. Yêu cầu môi trường

- **Node.js `22.x`** và **pnpm `10.33.0`** (`corepack enable`).
- Hạ tầng **PostgreSQL 16**, **Redis 7** và **Docling Service** đang chạy (khởi chạy nhanh từ `duoQuiz-infra` bằng `docker compose up -d postgres redis docling-service`).

### 2. Chạy môi trường phát triển (Local Development)

```bash
cp .env.example .env
pnpm install
pnpm prisma:generate
pnpm prisma:migrate:dev

# Terminal 1: Chạy HTTP API Server (hot-reload)
pnpm dev

# Terminal 2: Chạy BullMQ Worker (bắt buộc để xử lý OCR PDF và sinh Quiz)
pnpm dev:worker
```

Mở Swagger UI tại `http://localhost:4000/api/v1/docs` để thử API (bấm **Authorize** và dán `accessToken` sau khi đăng ký/đăng nhập).

### 3. Build & chạy chế độ Production (trên host)

```bash
pnpm install --frozen-lockfile
pnpm prisma:generate
pnpm build
pnpm prisma:migrate:deploy

# Chạy HTTP API Server
pnpm start

# Chạy Worker ở tiến trình riêng
pnpm start:worker
```

### 4. Build & chạy bằng Docker

Trong thực tế Production, cả `backend-api` và `backend-worker` được đóng gói từ cùng [`Dockerfile`](Dockerfile) và điều phối qua `duoQuiz-infra/docker-compose.yml`:

```bash
# Build image độc lập để kiểm tra
docker build -t duoquiz-backend:local .

# Hoặc build & chạy trọn bộ cùng Postgres, Redis, Docling từ thư mục duoQuiz-infra
cd ../duoQuiz-infra
docker compose up -d --build
docker compose exec backend-api npx prisma migrate deploy
```

---

## Kiểm thử & đảm bảo chất lượng

```bash
pnpm typecheck       # Kiểm tra kiểu TypeScript (tsc --noEmit)
pnpm lint            # Kiểm tra ESLint (src, tests)
pnpm test            # Chạy toàn bộ unit & API tests (Vitest)
pnpm openapi:export  # Xuất đặc tả OpenAPI sang ../duoQuiz-infra/contracts/openapi.json
```

### Chạy Integration Test với PostgreSQL thật

Tạo một schema thử nghiệm riêng, đẩy migration vào schema đó, rồi chạy:

```bash
# Linux / macOS
RUN_BACKEND_DB_TEST=1 DATABASE_URL="postgresql://duoquiz:duoquiz_secret@localhost:5434/duoquiz?schema=test_it" pnpm test

# Windows PowerShell
$env:RUN_BACKEND_DB_TEST="1"
$env:DATABASE_URL="postgresql://duoquiz:duoquiz_secret@localhost:5434/duoquiz?schema=test_it"
pnpm test
```

_(Các integration test tự tạo email ngẫu nhiên, giả lập gửi email và dọn sạch bản ghi sau khi chạy.)_

---

## Bảo mật & Tài liệu dự án

- Không commit `.env`, khóa API hoặc chuỗi JWT thật vào kho mã nguồn.
- Luôn chạy `pnpm prisma:migrate:deploy` (không dùng `migrate:dev`) trên môi trường Production.
