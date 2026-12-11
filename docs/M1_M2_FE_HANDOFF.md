# Tài liệu bàn giao Backend M1 & M2 cho Frontend (Người 1, Người 2) & M3 (Người 4)

> Cập nhật: 23/11/2026  
> Nguồn contract chuẩn: `duoQuiz-infra/contracts/openapi.json`  
> Types TypeScript đã đồng bộ sẵn cho FE: `duoQuiz-frontend/src/api/generated/schema.d.ts` (đã qua `tsc --noEmit`).

---

## 1. Môi trường Dev & Base URL

| Thành phần | URL trên máy host | URL từ Android Emulator | Ghi chú |
| --- | --- | --- | --- |
| Backend API | `http://localhost:4000/api/v1` | `http://10.0.2.2:4000/api/v1` | Healthcheck: `GET /api/v1/health` |
| Swagger UI | `http://localhost:4000/api/v1/docs/` | — | Có nút **Authorize** (Bearer JWT) và ví dụ mẫu cho mọi endpoint |
| OpenAPI JSON | `http://localhost:4000/api/v1/openapi.json` | — | Bản động tương ứng với file `duoQuiz-infra/contracts/openapi.json` |
| MinIO (presigned URL) | `http://localhost:9000` | `http://10.0.2.2:9000` | Backend cần đặt `S3_PUBLIC_ENDPOINT` tương ứng để presigned PUT/GET mở được từ thiết bị |

**Khởi chạy local đầy đủ (API + Worker + Docker infra):**
1. Trong `duoQuiz-infra`: `docker compose up -d` (chạy PostgreSQL, Redis, MinIO, Docling).
2. Trong `duoQuiz-backend`: terminal 1 chạy `pnpm dev` (API), terminal 2 chạy `pnpm dev:worker` (BullMQ worker xử lý PDF).
3. Đồng bộ lại types FE khi có cập nhật OpenAPI: chạy `node ../duoQuiz-infra/contracts/sync-frontend-types.mjs` trong `duoQuiz-frontend`.

---

## 2. Quy ước chung: Error Envelope, Auth & Refresh 401

Mọi lỗi từ API đều trả theo chuẩn **Error Envelope**:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Dữ liệu không hợp lệ.",
    "requestId": "c2f8a1e4-...",
    "details": {}
  }
}
```

### Quy tắc Access Token / Refresh Token & xử lý 401 (Người 1)
- **Access Token**: JWT ngắn hạn (mặc định `15 phút`), gửi qua header `Authorization: Bearer <accessToken>`.
- **Refresh Token**: JWT dài hạn (mặc định `30 ngày`), lưu hash trong DB.
- **Xoay vòng token (Rotation)**: Khi gọi `POST /api/v1/auth/refresh` với `{ "refreshToken": "..." }`, backend thu hồi refresh token cũ và trả về **cặp `accessToken` + `refreshToken` mới**. FE **bắt buộc ghi đè cả hai token** vào SecureStore; dùng lại refresh token cũ sẽ nhận `401 INVALID_REFRESH_TOKEN`.
- **Chiến lược interceptor khi gặp `401`**:
  1. Nếu request riêng tư trả `401`, gọi `POST /api/v1/auth/refresh` đúng 1 lần (dùng lock/queue để các request song song không cùng gọi refresh và làm hỏng rotation).
  2. Nếu refresh thành công: lưu cặp token mới và retry request ban đầu.
  3. Nếu refresh thất bại (`401 INVALID_REFRESH_TOKEN`): xóa phiên đăng nhập cục bộ và điều hướng về màn hình Login.
- **Lấy tài khoản test dev**: Gọi `POST /api/v1/auth/register` với email bất kỳ và mật khẩu tối thiểu 8 ký tự (VD: `student1@duoquiz.dev` / `password123`).

---

## 3. Bàn giao M1 — Auth, Hồ sơ & Môn học (Người 1; Reminder cho Người 2)

### 3.1. Auth & Hồ sơ

| Method & Path | Auth | Request Body chính | Response thành công | Mã lỗi thường gặp |
| --- | --- | --- | --- | --- |
| `POST /auth/register` | Public | `{ email, password (≥8), fullName? }` | `201` `{ accessToken, refreshToken, user }` | `409 EMAIL_ALREADY_EXISTS`, `400 VALIDATION_ERROR` |
| `POST /auth/login` | Public | `{ email, password }` | `200` `{ accessToken, refreshToken, user }` | `401 INVALID_CREDENTIALS`, `429` (rate limit) |
| `POST /auth/google` | Public | `{ idToken }` | `200` `{ accessToken, refreshToken, user }` | `503 GOOGLE_NOT_CONFIGURED` (nếu chưa điền `GOOGLE_CLIENT_ID`), `401 INVALID_GOOGLE_TOKEN`, `409 GOOGLE_ACCOUNT_CONFLICT` |
| `POST /auth/refresh` | Public | `{ refreshToken }` | `200` `{ accessToken, refreshToken, user }` | `401 INVALID_REFRESH_TOKEN` |
| `POST /auth/logout` | Public | `{ refreshToken }` | `204 No Content` | `401 INVALID_REFRESH_TOKEN` |
| `POST /auth/forgot-password` | Public | `{ email }` | `202` `{ message }` (trả giống nhau dù email tồn tại hay không) | `503 EMAIL_NOT_CONFIGURED` / `EMAIL_DELIVERY_FAILED` |
| `POST /auth/verify-otp` | Public | `{ email, code (6 số) }` | `200` `{ resetToken }` (OTP hạn 10 phút, tối đa 5 lần sai) | `400 INVALID_OTP` |
| `POST /auth/reset-password` | Public | `{ resetToken, newPassword (≥8) }` | `204 No Content` (thu hồi toàn bộ refresh token cũ) | `401 INVALID_TOKEN` |
| `GET /users/me` | Bearer | — | `200` `{ user }` | `401` |
| `PATCH /users/me` | Bearer | `{ fullName?, reminderEnabled?, reminderTime? ("HH:mm") }` | `200` `{ user }` | `400 VALIDATION_ERROR` |

**Cấu trúc `user`:**
```json
{
  "id": "uuid",
  "email": "student1@duoquiz.dev",
  "fullName": "Nguyễn Văn A",
  "avatarUrl": null,
  "reminderEnabled": true,
  "reminderTime": "20:00"
}
```
> **Lưu ý cho Người 2 (Local Notification):** `reminderEnabled` mặc định `true`, `reminderTime` mặc định `"20:00"` (định dạng 24h `HH:mm`). BE chỉ lưu đồng bộ cài đặt; app tự lập lịch thông báo cục bộ bằng `expo-notifications`.

### 3.2. Môn học (Subjects)

Tất cả endpoint yêu cầu `Authorization: Bearer <accessToken>` và tự lọc theo `userId` từ JWT (truy cập ID của user khác trả `404 SUBJECT_NOT_FOUND`).

| Method & Path | Request Body | Response thành công | Ghi chú |
| --- | --- | --- | --- |
| `GET /subjects` | — | `200` `{ subjects: Subject[] }` | Danh sách môn của user |
| `POST /subjects` | `{ name (1..120), description? (≤1000 \| null), color? (≤20 \| null) }` | `201` `{ subject }` | Tạo môn mới |
| `GET /subjects/:subjectId` | — | `200` `{ subject }` | `404 SUBJECT_NOT_FOUND` nếu không phải owner |
| `PATCH /subjects/:subjectId` | `{ name?, description?, color? }` (ít nhất 1 field) | `200` `{ subject }` | Cập nhật môn |
| `DELETE /subjects/:subjectId` | — | `204 No Content` | Nếu môn còn PDF sẽ trả **`409 SUBJECT_NOT_EMPTY`** kèm `details.documentCount`; phải xóa PDF trước |

**Ví dụ `subject`:**
```json
{
  "id": "uuid",
  "name": "Cơ sở dữ liệu",
  "description": "Slide môn CSDL học kỳ 1",
  "color": "#4F46E5",
  "createdAt": "2026-11-22T12:00:00.000Z",
  "updatedAt": "2026-11-22T12:00:00.000Z"
}
```

---

## 4. Bàn giao M2 — Tài liệu PDF, Polling & Trang ảnh WebP

### 4.1. Trình tự 4 bước Upload → Process → Poll → Xem trang (Người 1)

1. **Khởi tạo & lấy Presigned PUT URL:**
   `POST /api/v1/documents`
   ```json
   {
     "subjectId": "<subject-uuid>",
     "originalFilename": "chuong-1.pdf",
     "mimeType": "application/pdf",
     "sizeBytes": 124560
   }
   ```
   - Giới hạn: chỉ nhận `.pdf`, `mimeType === "application/pdf"`, `sizeBytes <= 26214400` (25 MB).
   - Response `201`:
     ```json
     {
       "document": {
         "id": "<doc-uuid>",
         "subjectId": "<subject-uuid>",
         "originalFilename": "chuong-1.pdf",
         "sizeBytes": 124560,
         "status": "UPLOADED",
         "pageCount": null,
         "skippedPages": [],
         "error": null,
         "createdAt": "2026-11-22T12:05:00.000Z",
         "processedAt": null
       },
       "uploadUrl": "http://10.0.2.2:9000/...",
       "uploadMethod": "PUT",
       "uploadHeaders": { "Content-Type": "application/pdf" },
       "uploadExpiresInSeconds": 300
     }
     ```

2. **Upload file nhị phân trực tiếp lên MinIO:**
   - Gửi `PUT` tới `uploadUrl` với raw bytes của file PDF và header `Content-Type: application/pdf` (không gửi `Authorization` header của backend vào MinIO).
   - URL hết hạn sau **5 phút** (300 giây).

3. **Kích hoạt xử lý PDF:**
   `POST /api/v1/documents/:documentId/process`
   - Response `202 Accepted`: `{ "document": { ...status: "QUEUED" }, "queued": true }`.
   - **Idempotent**: nếu gọi lặp khi tài liệu đã ở trạng thái `QUEUED | PARSING | READY | FAILED_PARSING`, API trả `202` với `queued: false`, không tạo job trùng.
   - Lỗi nếu chưa upload hoặc sai size/MIME thực tế trên storage: `400 PDF_NOT_UPLOADED` hoặc `400 INVALID_PDF_OBJECT`.

4. **Poll trạng thái đến khi kết thúc:**
   `GET /api/v1/documents/:documentId/status`
   ```json
   {
     "document": {
       "id": "<doc-uuid>",
       "status": "READY",
       "pageCount": 12,
       "skippedPages": [
         { "page_number": 2, "reason": "LOW_TEXT_CONTENT" }
       ],
       "error": null,
       "...": "..."
     },
     "progress": 100
   }
   ```
   - **Vòng đời trạng thái & `progress`:**
     - `UPLOADED` (`progress: 0`) → `QUEUED` (`progress: 10`) → `PARSING` (`progress: 50`) → `READY` (`progress: 100`) hoặc `FAILED_PARSING` (`progress: 0`, có `document.error: { code, message }`).
   - Dừng polling khi `status === "READY"` hoặc `status === "FAILED_PARSING"`.
   - Nếu `skippedPages.length > 0`: FE hiển thị thông báo nhẹ cho người dùng biết các trang bị bỏ qua (VD: trang bìa/ít chữ).

**Các API quản lý tài liệu bổ sung:**
- `GET /api/v1/documents?subjectId=<uuid>` → `200 { documents: Document[] }` (bỏ `subjectId` để lấy tất cả tài liệu của user).
- `GET /api/v1/documents/:documentId` → `200 { document, pages: [{ pageNumber, isSkipped, skipReason }] }`.
- `DELETE /api/v1/documents/:documentId` → `204 No Content`. Trả **`409 DOCUMENT_PROCESSING`** nếu tài liệu đang `QUEUED` hoặc `PARSING`.

### 4.2. Response Trang ảnh WebP & Hệ tọa độ `bbox` (Người 2 — Source Viewer)

Endpoint: `GET /api/v1/documents/:documentId/pages/:pageNumber` (Bearer JWT, `pageNumber >= 1`)

Response `200`:
```json
{
  "page": {
    "pageNumber": 1,
    "width": 1600,
    "height": 900,
    "isSkipped": false,
    "skipReason": null,
    "previousPageNumber": null,
    "nextPageNumber": 2,
    "imageUrl": "http://10.0.2.2:9000/...",
    "imageExpiresInSeconds": 900
  }
}
```

- `imageUrl` là **signed GET URL** trỏ trực tiếp tới ảnh `image/webp` trong private bucket, hết hạn sau **15 phút** (900 giây). Nếu ảnh hết hạn khi user mở lại sau thời gian dài, chỉ cần gọi lại endpoint này để lấy URL mới.
- Dùng `width` và `height` để giữ đúng tỷ lệ khung hình (`aspectRatio = width / height`) trước khi ảnh tải xong, tránh giật layout và để vẽ khung highlight chính xác.
- **Quy ước `bbox` chuẩn hóa** (trả về trong `sources` của câu hỏi ở M3):
  - Dạng `{ "x": number, "y": number, "width": number, "height": number }` hoặc `null` nếu không có tọa độ.
  - Mọi giá trị nằm trong đoạn `[0, 1]`, gốc tọa độ `(0, 0)` ở **góc trên bên trái** ảnh trang PDF (`x + width <= 1`, `y + height <= 1`).
  - Công thức vẽ overlay trên màn hình với kích thước ảnh hiển thị `(renderedW, renderedH)`:
    - `left = bbox.x * renderedW`
    - `top = bbox.y * renderedH`
    - `boxWidth = bbox.width * renderedW`
    - `boxHeight = bbox.height * renderedH`
  - Nếu `bbox === null`: vẫn mở đúng ảnh `pageNumber` nhưng không vẽ khung highlight (hiển thị banner nhẹ "Nguồn nằm ở trang X").

---

## 5. Cấu trúc Chunk lưu trong DB cho M3 — Sinh Quiz (Người 4 / Backend)

Sau khi `PROCESS_DOCUMENT` hoàn tất và chuyển tài liệu sang `READY`, dữ liệu đã được lưu chuẩn hóa trong PostgreSQL (xem `duoQuiz-backend/prisma/schema.prisma`):

- `documents.sha256` (`VarChar(64)`): dùng để tính `document_set_hash` và `cache_key` của `QuizSet`.
- `document_pages`: gồm `id`, `documentId`, `pageNumber`, `width`, `height`, `imageStorageKey`, `textCharCount`, `isSkipped`, `skipReason`.
- `document_chunks`: mỗi bản ghi gồm:
  - `id` (`UUID`): đưa trực tiếp vào prompt LLM làm `chunkId` để LLM trả về `sourceChunkIds[]`.
  - `documentId` (`UUID`), `pageId` (`UUID`, join sang `document_pages.pageNumber`).
  - `chunkIndex` (`Int`): thứ tự đọc trong trang.
  - `elementType`: `"paragraph" | "list" | "table" | "ocr_text"`.
  - `content` (`String`): văn bản sạch đã trích xuất (đã qua OCR với trang ảnh).
  - `bbox` (`Json | null`): `{ x, y, width, height }` chuẩn hóa `[0..1]` từ góc trên trái.
  - `contentHash` (`VarChar(64)`): SHA-256 hex của nội dung chunk.

> **Nguyên tắc grounding M3:** Khi LLM trả về `sourceChunkIds`, worker M3 **chỉ ánh xạ** `documentId`, `pageNumber`, `bbox` từ bảng `document_chunks` + `document_pages` tương ứng vào `question_sources`, tuyệt đối không tin tọa độ hoặc số trang do LLM tự sinh.
