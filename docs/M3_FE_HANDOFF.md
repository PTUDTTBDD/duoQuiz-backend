# Tài liệu bàn giao Backend M3 cho Frontend (Người 2)

> Cập nhật: 23/11/2026  
> Swagger UI: `http://localhost:4000/api/v1/docs/` (nhóm **Quizzes**, **Attempts**, **Flags**, **Telemetry**)  
> OpenAPI JSON: `duoQuiz-infra/contracts/openapi.json`  
> Types FE đã đồng bộ sẵn: `duoQuiz-frontend/src/api/generated/schema.d.ts` (đã qua `tsc --noEmit`).

---

## 1. Cấu hình LLM để test cục bộ

- Nếu **chưa có API key Gemini/OpenAI**: đặt `LLM_PROVIDER=fake` trong `duoQuiz-backend/.env` rồi chạy `pnpm dev` và `pnpm dev:worker`. Worker sẽ tự sinh câu hỏi có nguồn thật từ chính các chunk trong DB của tài liệu PDF đã `READY`.
- Khi dùng **Gemini thật**: đặt `LLM_PROVIDER=gemini`, `GEMINI_API_KEY=...`, `LLM_MODEL=gemini-2.5-flash-lite`, `LLM_FALLBACK_MODEL=gemini-2.5-flash` (tùy chọn thêm `OPENAI_API_KEY` làm fallback chéo provider).

---

## 2. Tạo & Poll Quiz

### `POST /api/v1/quizzes/generate` (Bearer JWT)
```json
{
  "subjectId": "<subject-uuid>",
  "documentIds": ["<doc-uuid-1>"],
  "questionCount": 10,
  "difficulty": "mixed"
}
```
- **`200 OK` (`cacheHit: true`)**: tái sử dụng quiz `READY` hợp lệ của chính user → FE có thể mở ngay không cần poll.
- **`202 Accepted` (`cacheHit: false`)**: tạo `quiz` trạng thái `GENERATING` và đẩy job vào BullMQ → FE poll `GET /api/v1/quizzes/:quizId` đến khi `quiz.status === "READY"` hoặc `"FAILED_LLM"`.
- Lỗi: `400 DOCUMENT_NOT_READY`, `400 NO_EXTRACTABLE_CONTENT`, `404 SUBJECT_NOT_FOUND`, `404 DOCUMENT_NOT_FOUND`, `503 QUEUE_UNAVAILABLE`.

### `GET /api/v1/quizzes` & `GET /api/v1/quizzes/:quizId` (Bearer JWT)
- `GET /quizzes?subjectId=<uuid>` trả danh sách `{ quizzes: QuizSummary[] }`.
- `GET /quizzes/:quizId` trả `{ quiz, questions }` (khi `READY`, mỗi câu có `id`, `questionText`, `options`, `difficulty`, `status`, `hasSource` — **không trả** `correctIndex`/`explanation`).

---

## 3. Làm bài 2 chế độ & Review nguồn

### Bước 1: Tạo lượt làm bài — `POST /api/v1/quizzes/:quizId/attempts`
- Body: `{ "mode": "IMMEDIATE" }` hoặc `{ "mode": "REVIEW_AFTER_SUBMIT" }`.
- Response `201`: `{ attempt, questions }` (đã xáo trộn thứ tự, không lộ đáp án).

### Bước 2: Gửi câu trả lời — `POST /api/v1/attempts/:attemptId/answers`
- Body: `{ "questionId": "<uuid>", "selectedIndex": 0 }` (`0..3`).
- **`IMMEDIATE` mode** trả ngay:
  ```json
  {
    "attemptId": "...",
    "questionId": "...",
    "selectedIndex": 0,
    "alreadyAnswered": false,
    "recorded": true,
    "isCorrect": true,
    "correctIndex": 0,
    "explanation": "...",
    "sources": [
      {
        "documentId": "...",
        "documentName": "lecture-01.pdf",
        "pageNumber": 1,
        "bbox": { "x": 0.08, "y": 0.14, "width": 0.84, "height": 0.22 }
      }
    ],
    "sourceUnavailableReason": null
  }
  ```
- **`REVIEW_AFTER_SUBMIT` mode** chỉ trả:
  ```json
  {
    "attemptId": "...",
    "questionId": "...",
    "selectedIndex": 0,
    "alreadyAnswered": false,
    "recorded": true
  }
  ```
  *(Tuyệt đối không có `isCorrect`, `correctIndex`, `explanation` hay `sources` trước khi nộp bài.)*

### Bước 3: Nộp bài & xem kết quả — `POST /api/v1/attempts/:attemptId/complete`
- Idempotent (gọi lặp trả cùng kết quả, không nhân đôi thẻ Leitner Box 1 cho câu sai).
- Trả `{ attempt: { ..., score, totalQuestions, completedAt }, review: [...] }` chứa toàn bộ câu hỏi kèm `selectedIndex`, `correctIndex`, `isCorrect`, `explanation`, `sources` và `sourceUnavailableReason`.
- **Xử lý trường hợp nguồn / `bbox`:**
  - Có nguồn + có `bbox`: gọi `GET /api/v1/documents/:documentId/pages/:pageNumber` lấy ảnh WebP và vẽ khung highlight theo `bbox` chuẩn hóa `[0..1]`.
  - Có nguồn + `bbox === null`: mở đúng trang ảnh, không vẽ khung, hiện banner "Nguồn nằm ở trang X".
  - `sources.length === 0` (`sourceUnavailableReason === "NO_GROUNDED_SOURCE"`): ẩn nút Mở nguồn và hiển thị thông báo "Chưa xác định được vị trí nguồn cụ thể".

---

## 4. Telemetry Mở nguồn & Báo lỗi câu hỏi (Flag)

- **`POST /api/v1/telemetry/source-opened`**: chỉ gọi khi người dùng chủ động bấm nút **Mở nguồn**. Body: `{ questionId, documentId, pageNumber, attemptId?, hadBbox }`. Trả `201 { event }`.
- **`POST /api/v1/questions/:questionId/flags`**: Body: `{ reasonCode: "WRONG_ANSWER" | "WRONG_SOURCE" | "UNCLEAR" | "OFF_TOPIC" | "OTHER", note? }`. Trả `201 { flag, questionStatus: "UNDER_REVIEW" }`. Gọi lặp cùng câu trả `409 QUESTION_ALREADY_FLAGGED`.
- **`GET /api/v1/telemetry/metrics`**: trả tỷ lệ `sourceOpenRate`, `flagRate`, `cacheReuseRate` (có rõ `numerator` / `denominator`) và tổng `llmUsage` (`estimatedCostUsd`).
