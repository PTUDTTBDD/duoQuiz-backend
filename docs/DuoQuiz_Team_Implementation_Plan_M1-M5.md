# Kế hoạch triển khai DuoQuiz — phân công 5 người từ M1 đến M5

> Căn cứ: DuoQuiz Project Specification v2.0 trong thư mục workspace gốc, cập nhật 20/11/2026. Kế hoạch này giữ nguyên phân công **2 Mobile FE, 2 Backend API/Worker, 1 PDF pipeline & Infra** đã chốt. M0 là nền tảng đã có trong mã nguồn; công việc dưới đây bắt đầu từ M1. Trạng thái chạy thực tế của toàn stack được xác nhận tại các cổng nghiệm thu, không mặc định là đã đạt chỉ vì có khung mã.

## 1. Phạm vi và người phụ trách

| Người | Vai trò | Repo chính | Khu vực sở hữu | Đầu mối phối hợp |
| --- | --- | --- | --- | --- |
| **1** | Mobile: tài khoản & tài liệu | `duoQuiz-frontend` | `auth`, `subjects`, `documents`, `profile`, phần tổng quan `home` | Người 3 cho auth/tài liệu; Người 2 cho điều hướng vào quiz và ôn tập |
| **2** | Mobile: quiz & ôn tập | `duoQuiz-frontend` | `quizzes`, `reviews`, Source Viewer, `notifications`, `flags` | Người 4 cho quiz/review; Người 3 cho ảnh trang và cài đặt nhắc ôn; Người 5 cho `bbox`/WebP |
| **3** | Backend: auth & tài liệu | `duoQuiz-backend` | API `auth`, `users`, `subjects`, `documents`; job `PROCESS_DOCUMENT` phía Node.js | Người 1, Người 2 và Người 5 |
| **4** | Backend: quiz & ôn tập | `duoQuiz-backend` | API `quizzes`, `attempts`, `reviews`, `flags`, `telemetry`; job `GENERATE_QUIZ` | Người 2, Người 3 và Người 5 |
| **5** | PDF pipeline & triển khai | `duoQuiz-infra` | `docling-service`, Docker Compose, smoke test, môi trường triển khai | Người 3 cho worker PDF; Người 4 cho grounding; Người 2 cho Source Viewer |

**Nguyên tắc sở hữu:** repo chính chỉ là nơi người đó làm nhiều nhất. Người 5 có thể cần PR nhỏ trong backend để tích hợp Docling; Người 3–4 cần cập nhật contract trong infra. Mỗi PR ghi rõ người sở hữu tính năng và người cần review. Không có phần FE/BE nào được coi là xong nếu phía còn lại chưa thể tích hợp theo contract đã bàn giao.

## 2. Đầu ra chung phải bàn giao giữa BE và FE

Với mỗi nhóm API, Người 3 hoặc 4 bàn giao cho Người 1 hoặc 2 **trước khi yêu cầu tích hợp**:

1. Endpoint đang chạy ở môi trường dev; base URL truy cập được từ Android Emulator và thiết bị thật. Ghi rõ URL dùng cho từng môi trường, không đưa `localhost` của máy dev cho điện thoại thật.
2. OpenAPI sinh từ Zod, gồm method/path, auth, request, response thành công, các mã lỗi và Error Envelope `{ error: { code, message, requestId, details } }`. Đồng bộ `duoQuiz-infra/contracts/openapi.json` và sinh lại `duoQuiz-frontend/src/api/generated/schema.d.ts`; không sửa file types được sinh bằng tay.
3. Ít nhất một ví dụ request/response thật hoặc fixture cho trạng thái thành công, đang xử lý và lỗi. Với job bất đồng bộ, ghi rõ thứ tự gọi API, trạng thái polling, điều kiện dừng và cách retry.
4. Dữ liệu kiểm thử: tài khoản dev hoặc cách tạo tài khoản, PDF mẫu hợp lệ/không hợp lệ, quiz có nguồn và trường hợp thiếu `bbox`. Không commit token, OTP, mật khẩu hay khóa dịch vụ thật.
5. Kết quả kiểm tra endpoint tối thiểu bằng integration test hoặc lệnh tái hiện được; ghi rõ phiên bản contract/PR để FE biết mình đang tích hợp bản nào.

FE bàn giao ngược lại: màn hình và luồng gọi API thật, trạng thái loading/empty/error, xử lý token hết hạn, kết quả chạy trên Android Emulator/thiết bị thật, cùng lỗi contract phát hiện trong quá trình tích hợp.

## 3. Kế hoạch chi tiết theo người

### Người 1 — Mobile: tài khoản & tài liệu

**M1 — Auth, môn học và hồ sơ**

- Hoàn thiện `SignInPage`, `SignUpPage`, `ForgotPasswordPage`: Email/Password, Google ID Token, gửi/xác minh OTP 6 số và đặt lại mật khẩu.
- Nối `src/api/client.ts` với Bearer Access Token; lưu Access/Refresh Token bằng `expo-secure-store`; tự refresh một lần khi token hết hạn; đăng xuất xóa phiên và điều hướng về màn đăng nhập.
- Hoàn thiện `SubjectsPage`, `CreateSubjectPage`, `SubjectDetailPage`: danh sách, tạo, sửa, xóa môn; trạng thái loading/empty/error và xác nhận trước khi xóa.
- Hoàn thiện `ProfilePage`: thông tin tài khoản, đăng xuất; chừa khu vực/đường dẫn cài đặt nhắc ôn để Người 2 tích hợp ở M4. Hoàn thiện `HomePage` ở mức tổng quan môn/tài liệu gần đây; phần câu đến hạn ôn lấy dữ liệu khi API review của Người 4 sẵn sàng.
- Kiểm tra route guard: chưa đăng nhập không vào khu vực chính; token hết hạn được refresh hoặc quay về đăng nhập khi refresh thất bại.

**M2 — Tài liệu PDF phía app**

- Dùng `expo-document-picker`, kiểm tra PDF và giới hạn 25 MB trên app; vẫn hiển thị lỗi do server trả về cho MIME, magic bytes và giới hạn 150 trang.
- Thực hiện đúng chuỗi: `POST /documents` → PUT PDF vào presigned URL → `POST /documents/:id/process` → poll `GET /documents/:id/status` đến `READY` hoặc `FAILED_PARSING`.
- Hoàn thiện `UploadPage`, `DocumentStatusPage`, `DocumentDetailPage`; hiển thị tiến độ/trạng thái, lỗi an toàn và danh sách `skippedPages` kèm lý do. Hỗ trợ xóa tài liệu và làm mới danh sách trong môn học.
- Bàn giao cho Người 2 điều hướng từ chi tiết môn/tài liệu sang cấu hình tạo quiz; chỉ cho chọn tài liệu `READY`.

**Đầu ra:** bản app có thể đăng nhập, quản lý môn và upload PDF thật đến `READY`; mã UI, API calls, test cần thiết cho session/validation và video hoặc checklist demo trên Android. **Phụ thuộc:** contract auth/subjects/documents của Người 3.

### Người 2 — Mobile: quiz & ôn tập

**M3 — Tạo quiz, làm bài và kiểm chứng nguồn**

- Hoàn thiện `ConfigureQuizPage`: chọn một/nhiều PDF `READY` trong cùng môn, số câu 1–25 (mặc định 10), chọn `IMMEDIATE` hoặc `REVIEW_AFTER_SUBMIT`; chặn cấu hình không hợp lệ.
- Hoàn thiện màn trạng thái/chi tiết quiz, `QuizSessionPage`, `QuizResultPage`: 4 lựa chọn mỗi câu, loading/error/retry, tiến độ và kết quả.
- Với `IMMEDIATE`, hiển thị đúng/sai, đáp án và giải thích ngay sau mỗi câu. Với `REVIEW_AFTER_SUBMIT`, chỉ ghi nhận lựa chọn, không hé lộ đáp án hoặc giải thích trước khi nộp toàn bài.
- Ở review sau khi hoàn thành, mọi câu đúng/sai đều có thông tin trang nguồn và nút **Mở nguồn**. Chỉ mở khi người dùng bấm; gửi `SOURCE_OPENED` đúng một lần cho hành động mở.
- Hoàn thiện `DocumentViewerPage` dùng WebP + SVG `bbox` chuẩn hóa; tự zoom/pan đến vùng nguồn khi có `bbox`, cho phép xem toàn trang và chuyển trang trước/sau. Nếu không có `bbox`, hiển thị toàn trang; nếu không xác định được nguồn, báo rõ. Kiểm tra độ mượt trên thiết bị tầm trung.

**M4 — Ôn tập, nhắc ôn và báo sai**

- Hoàn thiện `ReviewOverviewPage`, `ReviewSessionPage`, `ReviewCompletedPage`: thống kê 4 hộp, danh sách đến hạn, chấm từng câu theo response server và tổng kết phiên.
- Dùng `expo-notifications` đặt lịch cục bộ tối đa 1 lần/ngày, mặc định 20:00 theo múi giờ thiết bị; đổi giờ/tắt sẽ cập nhật/hủy lịch cũ. Chạm thông báo deep link vào `/review/session`.
- Làm phần cài đặt nhắc ôn trong màn ôn tập và phối hợp Người 1 hiển thị/điều hướng từ `ProfilePage`; đồng bộ `reminderEnabled`, `reminderTime` qua API của Người 3.
- Hoàn thiện `FlagQuestionPage`: chọn một trong các lý do quy định, ghi chú ngắn, gửi một lần và hiển thị xác nhận.

**Đầu ra:** luồng quiz 2 chế độ, Source Viewer, ôn tập và thông báo chạy trên app; unit test có ý nghĩa cho xử lý chế độ, biến đổi tọa độ `bbox` và lịch nhắc; E2E Android cho đường đi chính. **Phụ thuộc:** API quiz/review/flags của Người 4, API ảnh trang của Người 3, định dạng `bbox`/WebP từ Người 5.

### Người 3 — Backend: auth & tài liệu

**M1 — Auth, quyền dữ liệu và môn học**

- Hoàn thiện API register/login/Google/refresh/logout, forgot-password/verify-otp/reset-password và `GET/PATCH /users/me`.
- Hash mật khẩu bằng Argon2id hoặc bcrypt; xác minh Google ID Token tại server; OTP 6 số có TTL 10 phút và giới hạn lần thử; hash refresh token/OTP trước khi lưu; revoke refresh token khi logout.
- Middleware JWT lấy `userId` từ token, không tin ID người dùng từ body/query. Mọi truy vấn dữ liệu cá nhân áp dụng ownership guard trong service/repository.
- CRUD môn học; chuẩn hóa Zod request/response, OpenAPI và Error Envelope. Áp dụng rate limit phù hợp cho login/OTP.
- Integration test: đăng nhập/refresh/logout, OTP hợp lệ/hết hạn/quá số lần thử, Google token không hợp lệ, tài khoản A không truy cập môn của B.

**M2 — API tài liệu và worker phía Node.js**

- `POST /documents`: tạo bản ghi `UPLOADED`, cấp presigned PUT URL ngắn hạn cho bucket private. `POST /documents/:id/process`: kiểm tra quyền sở hữu và object thực tế, MIME/size/magic bytes/số trang theo trách nhiệm từng service, enqueue `PROCESS_DOCUMENT`, trả `202`.
- Hoàn thiện document worker: gọi `docling-service` của Người 5, lưu pages/chunks/`skipped_pages`, cập nhật `QUEUED → PARSING → READY` hoặc `FAILED_PARSING`; retry với backoff, idempotency theo job ID/transaction và ghi lỗi an toàn.
- API status trả trạng thái và danh sách trang bỏ qua; API pages cấp signed GET URL WebP ngắn hạn cùng kích thước và metadata trang lân cận; xóa tài liệu trong PostgreSQL và MinIO/S3, xử lý bản ghi liên quan theo schema.
- Bàn giao contract PDF/pages cho Người 1–2 và cấu trúc chunk đã lưu cho Người 4.

**Đầu ra:** API auth/subjects/documents chạy được; OpenAPI/types cập nhật, migration cần thiết, integration test về ownership và pipeline PDF với Docling fake/real theo môi trường. **Phụ thuộc:** response `/internal/parse` và storage keys từ Người 5.

### Người 4 — Backend: quiz & ôn tập

**M3 — Sinh quiz và attempt**

- `POST /quizzes/generate`: xác minh ownership, tài liệu đều `READY` và cùng môn, `questionCount` 1–25 (mặc định 10); trả quiz cache hoặc enqueue `GENERATE_QUIZ`, không giữ HTTP chờ LLM.
- Sinh `document_set_hash`/`cache_key` nhất quán với tài liệu đã sắp xếp, số câu, độ khó nếu dùng, prompt version và model policy. Chỉ tái dùng quiz hợp lệ, không tái dùng quiz bị hủy do flag.
- Implement `QuizGenerator` với Gemini chính, OpenAI thay thế/fallback, Fake cho test. Validate output bằng Zod: đúng 4 lựa chọn không trùng, đáp án 0–3, giải thích, số câu và `sourceChunkIds` hợp lệ. Tự lấy document/page/`bbox` từ DB, không tin số trang do LLM tạo.
- Retry/fallback có giới hạn; nếu thất bại chuyển `FAILED_LLM`. Ghi provider/model, token, latency, status, chi phí ước tính và correlation ID; không log nội dung slide đầy đủ.
- API bắt đầu attempt, trả lời từng câu, hoàn thành. `IMMEDIATE` trả đáp án/giải thích sau từng câu; `REVIEW_AFTER_SUBMIT` chỉ xác nhận đã lưu đến khi complete. Complete tính điểm, trả review/sources và gọi logic tạo/reset thẻ câu sai vào Box 1.
- API `SOURCE_OPENED` ghi sự kiện chỉ khi người dùng chủ động bấm; API flag một lần/người/câu kèm lý do và ghi chú; hỗ trợ trạng thái `UNDER_REVIEW`/ẩn theo chính sách flag đã chốt.

**M4 — Ôn tập Leitner và cài đặt liên quan**

- `GET /reviews/due` trả câu đến hạn và thống kê 4 hộp; `POST /reviews/:questionId/answer` tự chấm và cập nhật hộp: đúng lên tối đa Box 4, sai về Box 1, chu kỳ 1/3/7/14 ngày.
- Đảm bảo một `(userId, questionId)` chỉ có một review card; câu sai ở cả hai chế độ quiz đều tạo/reset Box 1, mặc định `nextReviewAt = now + 1 ngày`. Lưu thời gian UTC; không nhận đánh giá thủ công `quality 1..5`.
- Unit/integration test cho cache, validator, hai chế độ attempt, Leitner, quyền truy cập quiz/review và tính chi phí.

**Đầu ra:** API quiz/attempt/review/flag/telemetry và job sinh quiz chạy được, contract cho Người 2, bộ test và số liệu chất lượng quiz trên tài liệu thật. **Phụ thuộc:** chunks đã chuẩn hóa của Người 3–5; phối hợp Người 3 cho ảnh trang và `users/me` preferences.

### Người 5 — PDF pipeline & triển khai

**M2 — Docling sidecar và hạ tầng chạy thật**

- Hoàn thiện `docling-service` chỉ dùng nội bộ: kiểm tra PDF `%PDF-`, ≤25 MB và ≤150 trang; parse text/layout, OCR chữ trong ảnh, phát hiện trang ít chữ hoặc chỉ sơ đồ với lý do `LOW_TEXT_CONTENT`/`DIAGRAM_ONLY`.
- Chunk không vượt ranh giới trang; loại header/footer lặp; mỗi chunk có loại phần tử, nội dung, hash và `bbox` dạng `{x,y,width,height}` chuẩn hóa `[0..1]` từ góc trên trái.
- Render WebP từng trang ở kích thước/chất lượng phù hợp mobile; upload storage private; trả `pageNumber`, kích thước ảnh, storage key, chunks và `skippedPages` theo contract đã chốt với Người 3.
- Kiểm tra Docker Compose chạy PostgreSQL, Redis, MinIO, API, worker và Docling; `docling-service` không expose public; healthcheck, biến môi trường và khởi tạo bucket private hoạt động.

**M3 — Grounding và hỗ trợ tích hợp**

- Cung cấp fixture PDF nhiều chữ, có chữ trong ảnh, ít chữ/sơ đồ và tài liệu lỗi; cùng Người 4 đối chiếu `sourceChunkId → pageNumber/bbox → WebP` trên một vài câu hỏi thật.
- Cùng Người 2 kiểm tra khung `bbox` khớp vị trí chữ trên ảnh; sửa sai lệch hệ tọa độ hoặc ảnh render tại nguồn.

**M5 — Smoke test và triển khai**

- Duy trì script smoke test: health, upload/process PDF, `READY`, quiz từ tài liệu, trang ảnh và các phụ thuộc chính. Ghi hướng dẫn dựng stack một lệnh, chạy migration, kiểm tra log và xử lý lỗi thường gặp.
- Đóng gói/deploy backend Docker lên môi trường dùng để kiểm thử APK; bảo đảm TLS và cấu hình storage URL truy cập được từ điện thoại thật; không đưa secret vào frontend.

**Đầu ra:** `docling-service` trả dữ liệu đúng contract, Docker stack dựng được, fixture và smoke test tái hiện được, hướng dẫn triển khai và URL môi trường kiểm thử. **Phụ thuộc:** Người 3 nối worker/DB; Người 4 xác nhận dữ liệu grounding; Người 2 xác nhận `bbox` trên mobile.

## 4. Cổng nghiệm thu theo milestone

| Cổng | Luồng phải demo được | Người xác nhận |
| --- | --- | --- |
| **M1** | Đăng ký/đăng nhập Email và Google; OTP reset; token refresh/logout; tạo/sửa/xóa môn; tài khoản A không thấy môn của B | 1 + 3; 5 kiểm tra môi trường |
| **M2** | Chọn PDF hợp lệ → presigned PUT → process `202` → `READY`/lỗi → `skippedPages`; lấy ảnh trang và xóa sạch tài liệu | 1 + 3 + 5; 2 kiểm tra dữ liệu ảnh/`bbox` |
| **M3** | Chọn 1 hoặc nhiều PDF cùng môn, 1–25 câu → cache hoặc sinh quiz → làm bài ở cả hai chế độ → review và chủ động Mở nguồn cho câu đúng/sai | 2 + 4; 3 + 5 xác nhận nguồn |
| **M4** | Câu sai vào Box 1 → ôn đến hạn và chuyển Box 1–4 → notification tối đa 1 lần/ngày, đổi giờ/tắt/deep link → flag câu hỏi | 2 + 4; 1 hỗ trợ profile |
| **M5** | `docker compose up`, integration tests, E2E trên Android thật, chất lượng quiz với PDF 2–3 môn, APK cài/chạy được | Cả 5; 5 điều phối stack, 2 điều phối E2E/APK |

Các chỉ số cần có dữ liệu để báo cáo ở M5: upload-to-ready rate, skipped pages ratio, quiz completion rate, source-open rate, flag rate, wrong-to-right recovery, weekly active review days, reminder opt-out rate, cost per ready document và cache reuse rate. Ngưỡng đánh giá giả thuyết trong spec gồm lượt review có mở nguồn ≥30%, câu bị flag được chấp nhận ≤10% và ngưỡng xem xét lại pipeline khi flag ≥20%. Không đánh dấu đạt chỉ vì đã có sự kiện log; phải tính được mẫu số của từng chỉ số.

## 5. Quy ước tích hợp và tránh xung đột

- **Prisma:** Người 3–4 là hai người chính sửa `schema.prisma`. Thống nhất thay đổi model trước khi tạo migration; gộp migration tuần tự và kiểm tra migrate trên DB sạch. Người 5 không tự đổi schema khi sửa sidecar.
- **API routes:** mỗi nhóm đặt route/service/schema trong `src/modules/<feature>/`; thay đổi `src/app.ts` chỉ để đăng ký router. Người 3 đăng ký auth/subjects/documents/users; Người 4 đăng ký quizzes/attempts/reviews/flags/telemetry.
- **Workers:** Người 3 sở hữu `PROCESS_DOCUMENT`, Người 4 sở hữu `GENERATE_QUIZ`. Người 5 sở hữu API nội bộ `/internal/parse` của Docling. Khi cùng sửa `src/worker.ts`, gộp PR từng cái một.
- **OpenAPI:** BE tạo/cập nhật Zod schema và xuất contract; Người 5 duy trì script đồng bộ; FE chạy sinh types và báo sai lệch contract. Không sửa `openapi.json` hay `schema.d.ts` bằng tay nếu chúng được sinh tự động.
- **Mobile:** Người 1 giữ phần session/API client và khung điều hướng auth; Người 2 dùng client chung, giữ màn quiz/review. Cùng thống nhất cách hiển thị lỗi, loading và refresh token. `ProfilePage` thuộc Người 1; phần cài đặt nhắc ôn thuộc Người 2, dữ liệu preferences API thuộc Người 3.
- **Thay đổi contract:** người thay đổi gửi trước request/response mẫu cho người dùng API, cập nhật OpenAPI/types trong PR và kiểm tra lại luồng FE liên quan. Nếu đổi tên field/trạng thái, ghi rõ cách chuyển đổi và không để FE phải đoán.
- **Kiểm thử và bảo mật:** người sở hữu chức năng viết test cho logic trọng yếu của mình; mọi API người dùng phải kiểm tra ownership. Không log nội dung slide đầy đủ, token hay OTP; không đưa khóa LLM, DB, JWT hoặc storage vào mobile. Test trên Android thật là bắt buộc cho upload, Source Viewer và notification.

## 6. Ngoài phạm vi kế hoạch M1–M5

Không triển khai camera chụp slide (F8), PPTX trực tiếp (F10), mạng xã hội/xếp hạng (F11), VLM cho sơ đồ/công thức phức tạp (F12), thanh toán, RAG/Vector DB, Kubernetes, server push/cron nhắc ôn hay phát hành iOS App Store. Những hạng mục này thuộc post-MVP theo spec.
