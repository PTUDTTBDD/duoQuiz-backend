# Kiểm tra M2 — tài liệu PDF

## Tự động

Từ `duoQuiz-backend`, khi PostgreSQL, Redis và MinIO đã chạy:

```powershell
$env:RUN_BACKEND_DB_TEST = "1"
$env:RUN_BACKEND_S3_TEST = "1"
.\node_modules\.bin\vitest.cmd run --pool=forks --maxWorkers=1 --no-file-parallelism
```

Test dùng PostgreSQL thật cho ownership và worker, MinIO thật cho presigned PUT/GET và xóa, Redis thật cho enqueue. Docling response được giả lập trong test worker để kiểm tra `READY`, pages, chunks, `bbox`, `skippedPages`, retry và lỗi cuối cùng.

Khi container Docling đã healthy, chạy riêng bài kiểm thử toàn luồng với sidecar thật (có thể mất vài phút ở lần đầu tải model OCR):

```powershell
$env:RUN_BACKEND_DOCLING_TEST = "1"
.\node_modules\.bin\vitest.cmd run tests/integration/documents-docling-e2e.test.ts --pool=forks --maxWorkers=1 --no-file-parallelism
```

## PDF thật qua Swagger

1. Chạy `docker compose up -d --build docling-service` trong `duoQuiz-infra`; kiểm tra `docker compose ps` cho trạng thái healthy. Chạy API và `pnpm dev:worker` trong hai terminal backend riêng. Endpoint Docling trên host là `http://localhost:8001/health`.
2. Mở `http://localhost:4000/api/v1/docs/`, đăng ký/đăng nhập, dán access token vào **Authorize**, rồi tạo môn học.
3. Gọi `POST /api/v1/documents` với `subjectId`, tên PDF, `mimeType: application/pdf`, và `sizeBytes` chính xác. Lấy `document.id` và `uploadUrl`.
4. Swagger không upload file nhị phân đến MinIO. Trong PowerShell dùng `Invoke-WebRequest -Method Put -Uri "<uploadUrl>" -ContentType "application/pdf" -InFile "<duong-dan-pdf>"`. Dùng URL vừa được trả; nó hết hạn sau 5 phút.
5. Gọi `POST /api/v1/documents/{documentId}/process` rồi `GET /api/v1/documents/{documentId}/status` cho đến `READY`. Gọi lại `/process` không được tạo job thứ hai.
6. Gọi `GET /api/v1/documents/{documentId}` để xem danh sách trang bỏ qua, `GET /api/v1/documents/{documentId}/pages/1` để lấy URL WebP; mở `imageUrl` trong trình duyệt. Kiểm tra `previousPageNumber`/`nextPageNumber`.
7. Gọi `DELETE /api/v1/documents/{documentId}`, sau đó GET cùng ID phải trả 404.

Kiểm tra lỗi trong Swagger bằng một tài liệu mới cho mỗi trường hợp: dùng `broken.pdf` hoặc `not-a-pdf.bin` (đổi tên thành `.pdf` trước khi upload) để xác nhận `FAILED_PARSING`; dùng `too-many-pages.pdf` để xác nhận giới hạn 150 trang. `scanned-ocr.pdf` phải có chunk văn bản sau xử lý OCR. Không gọi `DELETE` khi trạng thái còn `QUEUED`/`PARSING` vì API trả `409` để tránh xóa file đang được worker đọc.

Fixture trong `tests/fixtures/m2/`: PDF hai trang có trang ít chữ, PDF 151 trang, PDF ảnh cần OCR, file không phải PDF và PDF hỏng. Tạo lại PDF thường bằng `node scripts/create-m2-fixtures.mjs`; tạo PDF ảnh bằng `python scripts/create-m2-ocr-fixture.py` (cần Pillow). Với file không phải PDF, có thể sửa tên thành `.pdf` và khai báo `application/pdf` để xác minh sidecar vẫn từ chối dựa trên chữ ký `%PDF-`. File >25 MB bị từ chối tại API hoặc sidecar; không lưu fixture lớn vào repo.

`S3_PUBLIC_ENDPOINT` trong backend phải trỏ đến MinIO từ máy chạy Swagger (`http://localhost:9000`), hoặc `http://10.0.2.2:9000` nếu upload từ Android emulator. Đừng chia sẻ signed URL vì nó tạm thời cho phép upload/tải object.
