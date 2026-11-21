# Checklist cá nhân — phụ trách toàn bộ Backend (Người 3 + Người 4)

> Phạm vi: `duoQuiz-backend`, từ **M1 đến M5** theo đặc tả v2.0 trong thư mục workspace gốc và [kế hoạch nhóm](DuoQuiz_Team_Implementation_Plan_M1-M5.md). Bạn phụ trách API và BullMQ worker của cả hai vai trò Backend. Người 5 phụ trách `docling-service`/Docker; Người 1–2 phụ trách app. M0 đã có khung mã, schema ban đầu, OpenAPI ban đầu và một số helper/test; các ô bên dưới chỉ được đánh dấu khi chức năng chạy và được kiểm chứng.

## Cách dùng checklist

- Đánh dấu `[x]` cho từng mục khi đã có **code và bằng chứng kiểm tra** của chính mục đó; các mục bàn giao/đối chiếu với FE được đánh dấu riêng. Không đánh dấu chỉ vì đã tạo route hoặc khai báo schema.
- Mỗi nhóm API phải cập nhật Zod/OpenAPI, có response/lỗi mẫu và được FE gọi thử từ môi trường dev.
- Mỗi milestone kết thúc bằng cổng nghiệm thu ở cuối file. Các việc có thể triển khai song song được ghi rõ trong phần phụ thuộc.
- Không đưa secret, token, OTP, nội dung slide đầy đủ hoặc dữ liệu người dùng thật vào commit/log/fixture.

### Tiến độ phần Auth & hồ sơ — 21/11/2026

Đã nối các route auth và `/users/me` vào Express, triển khai service với Prisma, xuất OpenAPI vào `duoQuiz-infra/contracts/openapi.json`, thêm placeholder cấu hình trong `.env.example` và hướng dẫn trong `duoQuiz-backend/README.md`. Typecheck, lint, build và **23 test** đã qua, trong đó có test đăng ký/refresh/hồ sơ và OTP với PostgreSQL thật trong schema thử nghiệm riêng `duoquiz_auth_test` (mailer giả lập). Google ID Token được kiểm tra bằng mock, chưa có OAuth Client ID thật. SMTP chưa có cấu hình thật; chưa gửi email ra ngoài.

**Còn mở trước khi bàn giao M1 cho FE:** điền và thử Google OAuth/SMTP thật; đồng bộ generated types ở frontend (môi trường hiện chưa cài được dependencies frontend qua registry); demo toàn luồng trên app. Checklist bên dưới chỉ đánh dấu các mục đã có bằng chứng kiểm tra tương ứng.

### Tiến độ môn học & ownership — 21/11/2026

Đã triển khai 5 endpoint CRUD môn học, lọc `userId` từ access token cho mọi truy vấn, trả `404` khi truy cập ID của người khác và kiểm tra body/query giả mạo `userId`. Xóa môn khi còn PDF trả `409 SUBJECT_NOT_EMPTY` để tránh file storage mồ côi; khi không còn PDF, quiz liên quan được xóa theo cascade. Đã cập nhật OpenAPI và README. **24 test** đã qua, gồm integration test với hai user trên PostgreSQL thật. Generated types frontend và demo trên app vẫn thuộc phần bàn giao chưa hoàn tất.

## M1 — Auth, người dùng, quyền dữ liệu và môn học (F13, F1)

### 1. API Auth và hồ sơ

- [x] Hoàn thiện `POST /api/v1/auth/register`: validate email/password, email duy nhất, hash mật khẩu bằng Argon2id hoặc bcrypt; trả cặp token và thông tin người dùng theo contract.
- [x] Hoàn thiện `POST /api/v1/auth/login`: kiểm tra mật khẩu, trả lỗi không tiết lộ tài khoản có tồn tại hay không; áp dụng rate limit.
- [x] Hoàn thiện code `POST /api/v1/auth/google`: xác minh Google ID Token ở backend bằng `google-auth-library`, tạo/liên kết tài khoản hợp lệ, trả token DuoQuiz; đã kiểm tra bằng Google verifier giả lập.
- [ ] Điền OAuth Client ID thật và thử đăng nhập Google từ app bằng ID Token thật. Cần cấu hình từ chủ dự án.
- [x] Hoàn thiện phát hành JWT Access Token ngắn hạn (cấu hình mặc định 15 phút) và Refresh Token (mặc định 30 ngày); lưu **hash** refresh token, thời hạn và trạng thái revoke trong DB.
- [x] Hoàn thiện `POST /api/v1/auth/refresh`: xác minh token còn hạn/chưa revoke, xoay vòng hoặc thay token theo chính sách đã chọn; xử lý token dùng lại/hết hạn an toàn.
- [x] Hoàn thiện `POST /api/v1/auth/logout`: revoke refresh token và đảm bảo không refresh lại được.
- [x] Hoàn thiện code `POST /api/v1/auth/forgot-password`: tạo OTP email 6 số, lưu hash, TTL 10 phút, giới hạn yêu cầu; gửi qua SMTP, không log OTP; đã kiểm tra với PostgreSQL thật và mailer giả lập.
- [ ] Điền SMTP thật và thử nhận email OTP trong hộp thư. Cần cấu hình từ chủ dự án.
- [x] Hoàn thiện `POST /api/v1/auth/verify-otp`: giới hạn số lần nhập sai, OTP chỉ dùng một lần, trả reset token ngắn hạn khi hợp lệ.
- [x] Hoàn thiện `POST /api/v1/auth/reset-password`: kiểm tra reset token, đổi mật khẩu đã hash, vô hiệu hóa OTP/token đặt lại và xử lý phiên cũ theo chính sách đã chọn.
- [x] Hoàn thiện `GET /api/v1/users/me` và `PATCH /api/v1/users/me` cho hồ sơ và `reminderEnabled`/`reminderTime` (mặc định `true`/`20:00`); validate định dạng giờ.
- [x] Middleware xác thực chỉ lấy `userId` từ JWT đã xác minh, không tin `userId` từ body/query; đã áp dụng và kiểm tra với endpoint riêng tư hiện có `/users/me`. Các endpoint riêng tư bổ sung ở M1–M4 phải tiếp tục dùng middleware này.

### 2. Môn học và ownership

- [x] Hoàn thiện `GET/POST /api/v1/subjects` và `GET/PATCH/DELETE /api/v1/subjects/:subjectId` với validate tên, mô tả, màu và lỗi rõ ràng.
- [x] Mọi truy vấn/sửa/xóa môn học lọc theo `userId` từ token; tài khoản A không thể đọc/sửa/xóa môn của B qua ID đoán được.
- [x] Kiểm tra ảnh hưởng của xóa môn tới tài liệu/quiz liên quan và trả contract nhất quán; không để object storage mồ côi nếu xóa dây chuyền.
- [x] Chuẩn hóa Error Envelope `{ error: { code, message, requestId, details } }`, Zod validation và structured log có `requestId` cho các endpoint M1.

### 3. Kiểm tra và bàn giao M1

- [ ] Unit/integration test cho register/login/refresh/logout, mật khẩu sai, Google token không hợp lệ, OTP đúng/sai/hết hạn/quá số lần thử và reset password.
- [x] Integration test ownership với ít nhất hai user: User A không truy cập được subject/profile của User B; không có đường bypass qua body/query.
- [ ] Xuất OpenAPI M1 và đồng bộ TypeScript types cho frontend; kiểm tra build/typecheck của backend và contract được sinh.
- [ ] Bàn giao cho **Người 1**: base URL dev, endpoint/auth flow, ví dụ request/response/lỗi, cách lấy test account, quy tắc refresh/401, dữ liệu môn học mẫu.
- [ ] Demo M1 từ app cùng Người 1: đăng ký/đăng nhập Email và Google, OTP reset, refresh/logout, CRUD môn học, cách ly dữ liệu.

## M2 — API tài liệu và PDF worker phía Node.js (F1, F3)

### 1. Hợp đồng tích hợp với Người 5

- [ ] Chốt request/response `docling-service` `/internal/parse`: `storageKey`, `documentId`, pages, WebP storage keys, kích thước ảnh, chunks, `bbox` chuẩn hóa `{x,y,width,height}` từ góc trên trái, `skippedPages` và lý do.
- [ ] Chốt trách nhiệm kiểm tra PDF: API kiểm tra metadata/object thực; Docling kiểm tra `%PDF-`, dung lượng ≤25 MB, số trang ≤150. Backend không coi metadata client gửi là bằng chứng file hợp lệ.
- [ ] Có fixture PDF: hợp lệ, không phải PDF, quá dung lượng, quá 150 trang, trang có OCR, trang ít chữ và file parse lỗi.

### 2. API tài liệu và storage

- [ ] Hoàn thiện `POST /api/v1/documents`: kiểm tra subject thuộc user, chỉ nhận PDF, tạo bản ghi `UPLOADED`, tạo storage key riêng theo user/document và presigned PUT URL hạn ngắn (mục tiêu tối đa 5 phút).
- [ ] Hoàn thiện `POST /api/v1/documents/:documentId/process`: kiểm tra owner và trạng thái, `HeadObject` xác nhận file tồn tại/size/MIME thực, enqueue `PROCESS_DOCUMENT`, cập nhật `QUEUED`, trả `202 Accepted`.
- [ ] Làm endpoint process an toàn khi client gọi lặp; không tạo nhiều job hoặc ghi trùng pages/chunks cho cùng document.
- [ ] Hoàn thiện `GET /api/v1/documents/:documentId/status`: trả trạng thái `UPLOADED`, `QUEUED`, `PARSING`, `READY`, `FAILED_PARSING`, tiến độ có thể xác định, `skippedPages` và thông báo lỗi an toàn.
- [ ] Hoàn thiện `GET /api/v1/documents/:documentId/pages/:pageNumber`: kiểm tra owner, cấp signed GET URL WebP hạn ngắn (mục tiêu tối đa 15 phút), kích thước ảnh, số trang và metadata trang trước/sau; xử lý ảnh/trang không tồn tại.
- [ ] Hoàn thiện `DELETE /api/v1/documents/:documentId`: kiểm tra owner, xóa PDF gốc/ảnh WebP khỏi private bucket và dữ liệu liên quan ở PostgreSQL; xử lý lỗi một phần để có thể retry an toàn.
- [ ] Nếu cần API danh sách tài liệu theo môn hoặc chi tiết tài liệu để app hoạt động, bổ sung endpoint, Zod/OpenAPI và ownership tương ứng; không để FE phải truy cập DB trực tiếp.

### 3. BullMQ document worker

- [ ] Hoàn thiện `PROCESS_DOCUMENT` trong `src/worker.ts`/module riêng: cập nhật `PARSING`, gọi Docling nội bộ, nhận và validate response trước khi lưu.
- [ ] Lưu `document_pages`, `document_chunks`, `skipped_pages`, `page_count`, hash/metadata cần cho cache; `bbox` và số trang phải bám dữ liệu Docling, không tự đoán.
- [ ] Ghi `processing_jobs`, `jobId`, trạng thái, thời gian và lỗi an toàn; retry với exponential backoff cho lỗi tạm thời, có xử lý job thất bại cuối cùng/dead-letter rõ ràng.
- [ ] Bảo đảm idempotency bằng job ID/transaction/upsert hoặc cơ chế tương đương; retry không tạo trùng trang/chunk và chỉ chuyển `READY` sau khi lưu đủ dữ liệu.
- [ ] Gắn correlation ID giữa request, job, Docling và log; không log toàn bộ nội dung slide.

### 4. Kiểm tra và bàn giao M2

- [ ] Integration test luồng upload → process → worker → Docling fake/fixture → `READY`; kiểm tra `skippedPages`, pages/chunks, `bbox`, lỗi parse và retry.
- [ ] Integration test User A không process/xem trang/xóa tài liệu của User B; kiểm tra presigned URL chỉ áp dụng object đúng và bucket private.
- [ ] Xuất OpenAPI M2, đồng bộ types; bàn giao **Người 1** trình tự API, trạng thái polling và dữ liệu mẫu; bàn giao **Người 2** response trang ảnh/`bbox`; bàn giao **Người 4** cấu trúc chunk để sinh quiz.
- [ ] Demo M2 cùng Người 1 và 5: PDF hợp lệ tới `READY`, PDF lỗi tới trạng thái lỗi, trang ít chữ có thông báo, ảnh WebP mở được.

## M3 — Sinh quiz, làm bài và kiểm chứng nguồn (F2, F14, F3, F6, F7)

### 1. Chọn tài liệu và tạo quiz

- [ ] Hoàn thiện `POST /api/v1/quizzes/generate`: `subjectId`, `documentIds[]`, `questionCount` 1–25 (mặc định 10); mọi document phải thuộc user, cùng subject và `READY`; loại ID trùng.
- [ ] Tính `document_set_hash` từ danh sách SHA-256 tài liệu đã sắp xếp; tính `cache_key` với số câu, độ khó nếu có, `promptVersion` và `modelPolicy`. Xác định rõ policy version trong config/contract.
- [ ] Kiểm tra cache quiz hợp lệ của chính user trước khi enqueue; không tái sử dụng quiz `FAILED_LLM`, bị ẩn/hủy do flag hoặc có nguồn không còn hợp lệ. Ghi cache hit để tính cache reuse rate.
- [ ] Nếu cache miss, tạo `quiz_sets` trạng thái `GENERATING`, enqueue `GENERATE_QUIZ`, trả response/`202` rõ để FE poll `GET /api/v1/quizzes/:quizId`.
- [ ] Hoàn thiện `GET /api/v1/quizzes/:quizId`: trạng thái `GENERATING | READY | FAILED_LLM`, metadata và câu hỏi phù hợp từng thời điểm; kiểm tra owner.

### 2. LLM adapter, validation và nguồn

- [ ] Hoàn thiện `QuizGenerator` interface với Gemini là provider chính, OpenAI là fallback/thay thế, Fake provider cho test offline.
- [ ] Tạo prompt chỉ từ chunks phù hợp, giữ ranh giới trang và nguồn; giới hạn nội dung đầu vào theo chính sách để kiểm soát token/chi phí.
- [ ] Validate JSON bằng Zod và business rules: 1–25 câu theo yêu cầu, mỗi câu đúng 4 options không rỗng/không trùng sau chuẩn hóa, `correctIndex` 0–3, giải thích/difficulty hợp lệ, `sourceChunkIds` tồn tại trong tập chunk đã đưa vào prompt.
- [ ] Khi LLM trả chunk ID không hợp lệ, loại tham chiếu giả hoặc retry; không tin `documentId`, `pageNumber`, `bbox` do LLM tự điền. Tự ánh xạ nguồn từ DB vào `question_sources`.
- [ ] Quy định đường fallback khi không xác định được nguồn: đánh dấu/response rõ ràng để FE hiển thị thông báo, không gắn trang hoặc `bbox` giả.
- [ ] Retry có giới hạn; thử fallback model khi cần; cuối cùng chuyển `FAILED_LLM` và trả lỗi an toàn. Job sinh quiz idempotent, không tạo trùng câu khi retry.
- [ ] Ghi mỗi lần gọi LLM: provider, model, input/output/cached tokens, latency, status, estimated USD cost, `requestId`/`jobId`; không log API key hoặc nội dung slide đầy đủ.

### 3. Hai chế độ làm bài và kết quả

- [ ] Hoàn thiện `POST /api/v1/quizzes/:quizId/attempts`: validate quiz `READY`, owner và `mode = IMMEDIATE | REVIEW_AFTER_SUBMIT`; tạo thứ tự câu và attempt riêng theo user.
- [ ] Hoàn thiện `POST /api/v1/attempts/:attemptId/answers`: chỉ nhận câu thuộc attempt và `selectedIndex` 0–3; xử lý câu trả lời lặp theo quy tắc rõ ràng, không cộng điểm hai lần.
- [ ] Với `IMMEDIATE`, response sau mỗi câu trả `isCorrect`, `correctIndex`, `explanation`, `sources`.
- [ ] Với `REVIEW_AFTER_SUBMIT`, response trước khi complete **không có** `correctIndex`, `isCorrect`, đáp án đúng, giải thích hay nguồn có thể tiết lộ đáp án; chỉ xác nhận đã ghi lựa chọn.
- [ ] Hoàn thiện `POST /api/v1/attempts/:attemptId/complete`: tính điểm một lần, trả toàn bộ review + `sources` cho mọi câu đúng/sai, đưa câu sai vào Leitner Box 1 qua logic dùng chung; complete gọi lặp không tạo sự kiện/thẻ trùng.
- [ ] Kiểm tra nguồn trả về gồm tên tài liệu, `documentId`, `pageNumber`, `bbox` khi có; xử lý câu không xác định được nguồn theo contract với FE.

### 4. Mở nguồn, flag và telemetry

- [ ] Hoàn thiện `POST /api/v1/telemetry/source-opened`: kiểm tra question/attempt/document thuộc user, lưu `pageNumber`, `hadBBox`, thời gian và ngữ cảnh; chỉ gọi khi FE chủ động bấm Mở nguồn.
- [ ] Hoàn thiện `POST /api/v1/questions/:questionId/flags`: lý do `WRONG_ANSWER | WRONG_SOURCE | UNCLEAR | OFF_TOPIC | OTHER`, ghi chú ngắn; unique `(userId, questionId)`; phản hồi rõ nếu đã flag.
- [ ] Xác định và triển khai ngưỡng chuyển `UNDER_REVIEW`/ẩn khỏi quiz mặc định nếu áp dụng; loại quiz/câu không hợp lệ khỏi cache reuse.
- [ ] Có cách truy xuất/tổng hợp source-open rate, flag rate, chi phí LLM và cache reuse rate từ dữ liệu đã ghi; mẫu số của chỉ số phải xác định được.

### 5. Kiểm tra và bàn giao M3

- [ ] Unit test quiz validator, cache hash/key và cost calculator; integration test cache hit/miss, job success/fallback/failure, ownership và nguồn hợp lệ.
- [ ] Integration test hai chế độ, đặc biệt chứng minh `REVIEW_AFTER_SUBMIT` không lộ đáp án trước complete; complete/answer gọi lặp không tạo dữ liệu trùng.
- [ ] Xuất OpenAPI M3, đồng bộ types; bàn giao **Người 2** response tạo/poll quiz, attempt 2 chế độ, complete, nguồn, lỗi và fixture đủ các trường hợp có/không có `bbox`.
- [ ] Demo M3 cùng Người 2 và 5: chọn PDF → sinh hoặc cache quiz → làm cả hai chế độ → review → mở đúng ảnh nguồn.

## M4 — Leitner, câu sai, nhắc ôn và báo sai (F4, F5, F9)

- [ ] Hoàn thiện hàm dùng chung tạo/reset `review_cards` cho mọi câu sai từ cả hai chế độ quiz: một `(userId, questionId)` duy nhất, Box 1, `correctStreak = 0`, tăng `wrongCount` đúng một lần, mặc định `nextReviewAt = now + 1 ngày`.
- [ ] Hoàn thiện `GET /api/v1/reviews/due`: chỉ thẻ của user với `next_review_at <= now`, trả thống kê Box 1–4, câu hỏi/đáp án theo contract an toàn và hỗ trợ trường hợp không có câu đến hạn.
- [ ] Hoàn thiện `POST /api/v1/reviews/:questionId/answer`: server tự chấm `selectedIndex`; đúng tăng hộp tối đa 4, sai về Box 1; lịch Box 1/2/3/4 lần lượt 1/3/7/14 ngày; Box 4 là `MASTERED` nhưng vẫn có lịch ôn định kỳ.
- [ ] Ghi `review_events` với hộp trước/sau, đúng/sai, thời gian; xử lý gửi lặp để không thăng hộp hai lần; mọi timestamp lưu UTC, FE tự hiển thị theo múi giờ thiết bị.
- [ ] `PATCH /api/v1/users/me` lưu cài đặt `reminderEnabled`/`reminderTime` để FE đồng bộ. **BE không lập lịch server cron hoặc gửi push**; local notification thuộc Người 2.
- [ ] Hoàn thiện phần M3 còn lại của flag nếu chưa xong: lý do/ghi chú, unique per user/question, trạng thái câu bị flag và khả năng báo cáo flag rate.
- [ ] Unit test Leitner đúng/sai, reset Box 1, Box 4, mốc thời gian; integration test ownership, câu sai từ hai chế độ, due list và trả lời lặp.
- [ ] Xuất OpenAPI M4; bàn giao **Người 2** due list, answer response (`isCorrect`, `explanation`, `sources`, `newBox`, `nextReviewAt`), reminder preferences và flag response.
- [ ] Demo M4 cùng Người 2: câu sai vào Box 1 → ôn → chuyển hộp → app đổi/tắt nhắc ôn → flag câu hỏi.

## M5 — Kiểm thử, quan sát, bảo mật và bàn giao bản chạy thật

### 1. Kiểm thử và hiệu năng

- [ ] Chạy `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build`, `pnpm openapi:export`; xử lý lỗi thực tế, không bỏ qua kiểm tra để tạo bản bàn giao.
- [ ] Chạy migration từ DB sạch bằng quy trình triển khai; kiểm tra schema/index/unique cho ownership, cache và review cards.
- [ ] Integration test toàn luồng: auth → subject → PDF `READY` → quiz → attempt 2 chế độ → source-open/flag → Leitner review.
- [ ] Kiểm tra API CRUD thông thường theo mục tiêu p95 < 500 ms trong môi trường đo xác định; job PDF/quiz trả `202` và không block HTTP thread.
- [ ] Thử lỗi Redis/MinIO/Docling/LLM tạm thời: retry/backoff, job FAILED, error safe, không lưu dữ liệu nửa chừng hoặc tạo bản ghi trùng.
- [ ] Kiểm tra PDF và câu hỏi thực tế từ 2–3 môn; cùng Người 5 đánh giá trang bỏ qua/grounding và cùng Người 2 xác nhận Source Viewer trên Android thật.

### 2. Bảo mật, riêng tư và telemetry

- [ ] Rà toàn bộ endpoint riêng tư: JWT bắt buộc, ownership trong truy vấn service/repository, không lộ quiz/attempt/review/document của user khác.
- [ ] Kiểm tra presigned PUT/GET ngắn hạn, bucket private, TLS ở môi trường triển khai và không gửi secret xuống app.
- [ ] Kiểm tra structured JSON log có `requestId`/`jobId` nhưng không có token, OTP, mật khẩu, API key hoặc toàn bộ nội dung slide.
- [ ] Tính được upload-to-ready rate, skipped pages ratio, quiz completion rate, source-open rate, flag rate, wrong-to-right recovery, weekly active review days, reminder opt-out rate, cost per ready document và cache reuse rate từ dữ liệu hệ thống; ghi rõ công thức/mẫu số và giới hạn dữ liệu quan sát.
- [ ] Đối chiếu ngưỡng giả thuyết: lượt review có mở nguồn ≥30%; flag được chấp nhận ≤10%; khi flag ≥20% thì đề xuất dừng/sửa pipeline sinh quiz. Chỉ báo cáo kết quả khi có dữ liệu thử nghiệm thực.

### 3. Bàn giao cuối cùng

- [ ] Bàn giao OpenAPI cuối, types đồng bộ, `.env.example` đầy đủ, hướng dẫn chạy API/worker/migration và các test command; không commit `.env` thật.
- [ ] Bàn giao cho Người 5 Dockerfile/config cần thiết, healthcheck và hỗ trợ `docker compose up`/deploy backend; xác nhận URL API và storage dùng được từ Android thật.
- [ ] Bàn giao cho Người 1–2 danh sách endpoint, ví dụ request/response/error, tài khoản/fixture dev và các thay đổi contract cuối; hỗ trợ E2E/APK đến khi luồng chạy trọn.
- [ ] Chốt checklist nghiệm thu Semester MVP trong spec cho toàn bộ phần BE; ghi rõ hạng mục chưa đạt nếu có, nguyên nhân và cách tái hiện.

## Danh sách API phải có trước khi bàn giao FE

| Nhóm | Endpoint | FE nhận bàn giao |
| --- | --- | --- |
| Auth/User | `POST /auth/register`, `/auth/login`, `/auth/google`, `/auth/refresh`, `/auth/logout`, `/auth/forgot-password`, `/auth/verify-otp`, `/auth/reset-password`; `GET/PATCH /users/me` | Người 1; preferences nhắc ôn thêm Người 2 |
| Subjects | `GET/POST /subjects`; `GET/PATCH/DELETE /subjects/:subjectId` | Người 1 |
| Documents | `POST /documents`; `POST /documents/:documentId/process`; `GET /documents/:documentId/status`; `GET /documents/:documentId/pages/:pageNumber`; `DELETE /documents/:documentId`; API danh sách/chi tiết nếu app cần | Người 1; pages thêm Người 2 |
| Quizzes | `POST /quizzes/generate`; `GET /quizzes/:quizId` | Người 2 |
| Attempts | `POST /quizzes/:quizId/attempts`; `POST /attempts/:attemptId/answers`; `POST /attempts/:attemptId/complete` | Người 2 |
| Reviews | `GET /reviews/due`; `POST /reviews/:questionId/answer` | Người 2 |
| Flags/Telemetry | `POST /questions/:questionId/flags`; `POST /telemetry/source-opened` | Người 2 |
| Health/Contract | `GET /health`; OpenAPI export và generated types | Người 5, Người 1–2 |

Tất cả path trong bảng dùng tiền tố `/api/v1`. Nếu bổ sung endpoint để phục vụ danh sách/tổng quan trên app, cập nhật OpenAPI và bảng này cùng lúc.

## Phụ thuộc cần chốt với nhóm

- [ ] **Người 5:** response Docling, `bbox` chuẩn hóa, WebP storage key, lỗi parse và fixture PDF trước khi hoàn thiện document worker.
- [ ] **Người 1:** auth response, refresh/401, cấu trúc subjects/documents, trạng thái polling, base URL trên Android.
- [ ] **Người 2:** quiz status, hai chế độ answer, complete review, thiếu nguồn/thiếu `bbox`, signed page URL, due list, reminder preferences và flag.
- [ ] **Cả nhóm:** mỗi thay đổi API có OpenAPI và types mới; BE không để FE suy đoán tên field, mã lỗi hoặc thời điểm có dữ liệu.

## Ngoài phạm vi BE của Semester MVP

Không triển khai Supabase/RLS, RAG/Vector DB, PPTX/camera, VLM đọc sơ đồ phức tạp, SM-2, server push/cron nhắc ôn, bảng xếp hạng, thanh toán hoặc hạ tầng Kubernetes/Kafka. Đây là hạng mục post-MVP hoặc đã bị loại trong spec.
