# duoQuiz-backend

Backend API & BullMQ Worker cho **DuoQuiz** (Node.js + ExpressJS + TypeScript + Prisma + PostgreSQL).

## Quy ước Port PostgreSQL

- **Chạy từ máy local (Prisma migrate, dev server trên host):** `localhost:5434`
- **Chạy trong Docker network (`duoquiz-net`):** `postgres:5432`

## Lệnh phát triển nhanh

```bash
cp .env.example .env
pnpm install
pnpm prisma:generate
pnpm prisma:migrate:dev
pnpm dev
```

Chạy kiểm tra chất lượng mã nguồn:

```bash
pnpm typecheck
pnpm lint
pnpm test
pnpm openapi:export
```

## API Auth và hồ sơ

Các route đã có: `POST /api/v1/auth/{register,login,google,refresh,logout,forgot-password,verify-otp,reset-password}` và `GET/PATCH /api/v1/users/me`. Swagger UI để thử API trực tiếp ở `GET /api/v1/docs`; bấm **Authorize** và nhập Access Token cho endpoint yêu cầu đăng nhập. Contract JSON ở `GET /api/v1/openapi.json`; xuất file chia sẻ bằng `pnpm openapi:export`.

Quy ước bắt buộc: module API chỉ được xem là hoàn thành khi route thực thi, Zod schema, OpenAPI/Swagger (request, response, lỗi và Bearer Auth nếu có) và kiểm thử liên quan đều được cập nhật. Swagger không được liệt kê endpoint chưa được hiện thực.

Mỗi endpoint trong Swagger phải có dữ liệu mẫu request/response đủ để FE hiểu contract và thử luồng. Giá trị token/OTP trong tài liệu chỉ là placeholder: lấy giá trị thật từ response bước trước. Luồng thử đề xuất: Register → copy `accessToken` → **Authorize** → Users/Subjects; dùng `refreshToken` cho Refresh/Logout. Email mẫu phải đổi nếu đã đăng ký, và phải dùng email thật đã đăng ký khi kiểm tra SMTP.

1. Sao chép `.env.example` thành `.env`. Thay **hai** JWT secret bằng hai chuỗi ngẫu nhiên khác nhau, mỗi chuỗi tối thiểu 32 ký tự trước khi triển khai production. Không commit `.env`.
2. Để bật Google Sign-In, tạo OAuth Web Client ID cho ứng dụng và điền `GOOGLE_CLIENT_ID` ở backend. Điền cùng Web Client ID vào `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID` của frontend; Android Client ID của app dùng ở cấu hình mobile riêng. Mobile phải lấy **Google ID Token** có audience tương ứng rồi gửi `{ "idToken": "..." }` tới `/auth/google`. Nếu chưa điền, endpoint trả `GOOGLE_NOT_CONFIGURED` (503); Email/Password vẫn dùng được.
3. Để bật quên mật khẩu qua email, điền `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM`. Nếu chưa điền, `/auth/forgot-password` trả `EMAIL_NOT_CONFIGURED` (503). OTP chỉ lưu dạng HMAC-SHA-256, hiệu lực 10 phút, tối đa 5 lần thử và giới hạn gửi lại.
4. Chạy migration và API. `POST /auth/register` hoặc `/auth/login` trả `accessToken`, `refreshToken`, `user`. Gửi `Authorization: Bearer <accessToken>` khi gọi `/users/me`. Khi access token hết hạn, gọi `/auth/refresh` với refresh token hiện tại và thay **cả hai** token trên app; refresh token cũ bị vô hiệu. `POST /auth/logout` nhận refresh token để thu hồi. Sau khi đặt lại mật khẩu, các refresh token cũ bị thu hồi.

PostgreSQL lưu user, refresh token và OTP; Redis không bắt buộc cho riêng nhóm API này. Cần PostgreSQL chạy để kiểm tra các luồng có dữ liệu thật. Có thể dùng OpenAPI và unit/API tests trong lúc chưa cấu hình Google/SMTP.

Để chạy các integration test với PostgreSQL thật, tạo một schema thử nghiệm riêng, chạy migration vào schema đó, rồi đặt `RUN_BACKEND_DB_TEST=1` và `DATABASE_URL` trỏ tới schema thử nghiệm khi chạy `pnpm test`. Các test tạo email ngẫu nhiên và xóa user sau khi chạy; email gửi đi được giả lập. Sau khi frontend cài dependencies, chạy `pnpm api:sync` trong `duoQuiz-frontend` để cập nhật types từ OpenAPI đã export.

## API môn học

Các route yêu cầu Bearer Access Token: `GET/POST /api/v1/subjects` và `GET/PATCH/DELETE /api/v1/subjects/:subjectId`. Danh sách trả `{ "subjects": [...] }`; tạo/xem/sửa trả `{ "subject": { "id", "name", "description", "color", "createdAt", "updatedAt" } }`. Mỗi truy vấn lọc bằng `userId` từ token; ID môn của người khác trả `404 SUBJECT_NOT_FOUND`.

Môn có PDF chưa được xóa sẽ trả `409 SUBJECT_NOT_EMPTY` khi gọi DELETE, kèm `details.documentCount`. Hãy xóa tài liệu qua API tài liệu ở M2 trước để PDF và WebP được dọn khỏi storage. Khi môn không còn PDF, DELETE xóa môn và các quiz liên quan qua khóa ngoại cascade; không cần API xóa quiz riêng.

## API tài liệu PDF (M2)

Swagger `/api/v1/docs/` có nhóm **Documents** với request/response mẫu. Luồng: `POST /documents` → PUT tệp PDF nguyên bản đến `uploadUrl` kèm `Content-Type: application/pdf` → `POST /documents/{documentId}/process` → poll `GET /documents/{documentId}/status` đến `READY` → `GET /documents/{documentId}/pages/{pageNumber}` để lấy URL WebP. `GET /documents?subjectId=...` và `GET /documents/{documentId}` phục vụ danh sách/chi tiết; `DELETE` dọn storage và DB. Chạy `pnpm dev:worker` ở terminal riêng để xử lý hàng đợi. Docling service cần chạy và kết nối chung bucket với backend. `S3_PUBLIC_ENDPOINT` phải là host mà thiết bị Android truy cập được, còn `S3_ENDPOINT` là host nội bộ của backend.
