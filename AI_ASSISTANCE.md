# Khai báo sử dụng AI trong kho mã nguồn `duoQuiz-backend`

> **Môn học:** CO3043 -- Phát triển Ứng dụng trên Thiết bị Di động (HK261)  
> **Nhóm thực hiện:** Nhóm 05 -- *Thanh tịnh gặp 5 yêu tinh* (Lớp L01)  
> **Kho mã nguồn:** [`PTUDTTBDD/duoQuiz-backend`](https://github.com/PTUDTTBDD/duoQuiz-backend)  
> **Căn cứ:** Mục 5.1--5.4 (*Sử dụng AI, quyền tác giả và đóng góp của sinh viên*), Đề Bài tập lớn 3.

---

## 1. Quy ước mức độ đóng góp của AI

| Mức | Mô tả |
| --- | --- |
| **L0** | **Thực hiện độc lập:** Sinh viên tự hoàn thành toàn bộ công việc không dùng AI. |
| **L1** | **Có AI hỗ trợ:** AI gợi ý, giải thích, rà soát hoặc hỗ trợ gỡ lỗi; sinh viên thực hiện phần việc chính. |
| **L2** | **AI tạo nội dung với đóng góp đáng kể của sinh viên:** AI tạo khung mã/test ban đầu; sinh viên thiết kế, phát triển phần logic còn lại, tích hợp thực tế và kiểm chứng. |
| **L3** | **Phần lớn công việc do AI tạo:** AI tạo phần lớn kết quả với chỉnh sửa hạn chế từ sinh viên. |

---

## 2. Bảng khai báo chi tiết theo mô-đun và hạng mục

*(Lưu ý: Bỏ qua các gợi ý tự động hoàn thành mã thông thường và chỉnh sửa định dạng nhỏ theo Mục 5.3. Thành viên phụ trách đối chiếu theo lịch sử commit/PR thực tế của kho mã nguồn; nhóm có thể rà soát và bổ sung tên thành viên phối hợp nếu cần trước khi nộp.)*

| Mô-đun / Tệp liên quan | Công cụ AI & Mức độ | Đóng góp của AI | Đóng góp của sinh viên | Thành viên phụ trách | Bằng chứng Commit / PR & Kiểm chứng |
| --- | --- | --- | --- | --- | --- |
| **Kiến trúc Express/TypeScript, Prisma Schema (`prisma/schema.prisma`, `prisma/migrations/`) & Hợp đồng OpenAPI (`src/docs/`)** | ChatGPT / Claude -- **L1** | Gợi ý phương án tách `server.ts` / `worker.ts`, chuẩn hóa schema 20 bảng và cấu hình `@asteasolutions/zod-to-openapi`. | Tự thiết kế mô hình dữ liệu quan hệ (Công) và xây dựng bộ API gốc + OpenAPI (Phúc), ràng buộc ownership theo `userId`, kiểm chứng 5 SQL migrations trên cả DB nâng cấp lẫn DB sạch và xuất `openapi.json`. | Hồ Chí Công (`2310370`), Nguyễn Huy Phúc (`2312696`) | `prisma/migrations/*`, `tests/integration/swagger-docs.test.ts`, `pnpm openapi:export`. |
| **Xác thực, Bảo mật & Người dùng (`src/modules/auth/`, `src/modules/users/`, `src/middlewares/`)** | ChatGPT / Claude / Codex -- **L2** | Tạo khung mã Argon2id, JWT rotation, rate limiting, template HTML email OTP và Pino redaction. | Tự cấu hình Google ID Token verification, HMAC-SHA-256 cho OTP (TTL 10 phút, tối đa 5 lần thử), thiết kế mẫu email OTP nội tuyến (CID) và viết/chạy bộ test bảo mật. | Hồ Chí Công (`2310370`), Nguyễn Huy Phúc (`2312696`) | Commit `a98a5ef`, `a2be2d8`; `tests/unit/auth-service.test.ts`, `tests/unit/auth-tokens.test.ts`, `tests/unit/auth-email-template.test.ts`, `tests/unit/logger-redaction.test.ts`, `tests/integration/auth-api.test.ts`, `auth-db.test.ts`, `auth-otp-db.test.ts`. |
| **Môn học, Tài liệu PDF & BullMQ Document Worker (`src/modules/subjects/`, `src/modules/documents/`, `src/integrations/storage.*`, `src/queues/`)** | Claude / Codex -- **L2** | Hỗ trợ viết client S3 SDK v3 (Presigned PUT/GET), khung xử lý job `PROCESS_DOCUMENT` và cơ chế reconcile hàng đợi. | Tự tích hợp Cloudflare R2 + MinIO fallback, đồng bộ tiến độ OCR từ Redis, xử lý idempotency/dọn sạch storage khi xóa tài liệu và chạy E2E với Docling Sidecar thật. | Hồ Chí Công (`2310370`), Nguyễn Huy Phúc (`2312696`) | Nhánh `feat/m2-pdf-pipeline`; `tests/storage-r2-config.test.ts`, `tests/unit/docling-client.test.ts`, `tests/unit/document-progress-and-chunks.test.ts`, `tests/integration/documents-db.test.ts`, `documents-storage-db.test.ts`, `documents-docling-e2e.test.ts`. |
| **Sinh Quiz bám nguồn, Prompt Guardrail, Cache 2 tầng & Làm bài (`src/modules/quizzes/`, `src/modules/attempts/`, `src/integrations/llm.*`)** | Claude / Codex -- **L2** | Tạo khung tích hợp `@google/genai` + OpenRouter fallback, gợi ý bộ lọc `prompt-analyzer.ts` và Zod validator chống ảo giác trang nguồn. | Phúc xây dựng luồng API gốc; Công phát hiện và sửa lỗi mâu thuẫn ngôn ngữ systemPrompt, sửa lỗi ghép nhầm hình ảnh giữa các câu cùng trang, thiết kế quy tắc hậu kiểm 0-token và kiểm chứng chi phí/token thật. | Nguyễn Huy Phúc (`2312696`), Hồ Chí Công (`2310370`) | Commit `9d68476`, `aa275fc`, `8847928`, PR `#1`, `#3`, `#4`; `tests/unit/prompt-analyzer.test.ts`, `tests/unit/quiz-validator.test.ts`, `tests/unit/cache-key.test.ts`, `tests/unit/llm-cost.test.ts`, `tests/unit/openrouter-and-prompt.test.ts`, `tests/unit/question-media-and-math.test.ts`, `tests/integration/quizzes-attempts-m3.test.ts`. |
| **Ôn tập Leitner 4 hộp & AI Kiểm chứng câu hỏi bị báo lỗi (`src/modules/reviews/`, `src/modules/flags/`)** | Claude / Codex -- **L2** | Gợi ý cấu trúc luồng kiểm chứng báo lỗi kết hợp đối chiếu slide + tìm kiếm web (`flag-verifier.ts`, `web-search.ts`) và mở rộng API ôn sớm (`scope=early`). | Phúc dựng bộ API Leitner/Flag gốc; Công mở rộng thiết kế chuyển trạng thái `PENDING -> VERIFYING -> ACCEPTED_FIXED / REJECTED_VALID`, lưu snapshot trước/sau sửa và thêm chế độ ôn sớm. | Nguyễn Huy Phúc (`2312696`), Hồ Chí Công (`2310370`) | Commit `19d53c7`, `9df329a`, `e8157ed`, PR `#1`, `#5`; `tests/unit/leitner.test.ts`, `tests/unit/reviews-service.test.ts`, `tests/unit/flag-verifier.test.ts`, `tests/integration/reviews-leitner-m4.test.ts`, `tests/integration/flag-verification.test.ts`. |
| **Telemetry 10 KPI & Kiểm thử hồi quy M5 (`src/modules/telemetry/`, `tests/integration/r1-r10-*`, `s1-s2-*`, `m5-*`)** | Claude / ChatGPT -- **L2** | Hỗ trợ viết các test case hồi quy R1--R10, S1--S2 và hàm tính tử số/mẫu số cho 10 KPI trong spec. | Tự kiểm định công thức mẫu số để không bị lệch bởi LLM fallback/retry, chạy xác minh trên DB thật và lập tài liệu bàn giao `docs/M5_FINAL_HANDOFF.md`. | Hồ Chí Công (`2310370`), Nguyễn Huy Phúc (`2312696`) | `docs/M5_FINAL_HANDOFF.md`, `tests/integration/r1-r10-regression.test.ts`, `s1-s2-regression.test.ts`, `m5-full-e2e-and-perf.test.ts`. |
| **Tài liệu kỹ thuật & `README.md`** | ChatGPT / Gemini -- **L1** | Hỗ trợ rà soát bố cục, ngữ pháp và định dạng bảng hướng dẫn triển khai. | Tự đối chiếu toàn bộ biến môi trường, quy ước port và lệnh chạy thực tế trên server Production. | Hồ Chí Công (`2310370`) | Commit `081bbdd`. |

---

## 3. Quy trình kiểm chứng của sinh viên

1. **Kiểm tra tĩnh & biên dịch:**
   - `pnpm typecheck` (`tsc --noEmit`) -- **PASS (0 lỗi)**.
   - `pnpm lint` (`eslint src tests`) -- **PASS (0 lỗi)**.
   - `pnpm build` (`tsc -p tsconfig.json`) -- **PASS**.
2. **Kiểm thử đơn vị & tích hợp (Vitest + Supertest):**
   - Chạy chế độ chuẩn (`pnpm test` -- không bật DB integration): **20/31 test files PASS** (11 file yêu cầu PostgreSQL/S3/Docling tự động skip an toàn), **79 passed | 19 skipped (98 tests)**.
   - Chạy chế độ đầy đủ có PostgreSQL & S3 (`RUN_BACKEND_DB_TEST=1`, `RUN_BACKEND_S3_TEST=1`, ghi nhận trong `docs/M5_FINAL_HANDOFF.md`): xác minh migration sạch, ownership isolation và các lỗi hồi quy R1--R10, S1--S2.
3. **Kiểm chứng trực tiếp trên môi trường Production Cloud:** Endpoint `GET https://duoquiz-api-hcmut.duckdns.org/api/v1/health` trả về `HTTP 200 OK` với cả 4 dịch vụ phụ thuộc (`postgres`, `redis`, `storage`, `docling`) ở trạng thái `"ok"`.

