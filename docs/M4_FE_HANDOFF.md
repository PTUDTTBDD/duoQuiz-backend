# Tài liệu bàn giao Backend M4 cho Frontend (Người 2)

> Cập nhật: 23/11/2026  
> Swagger UI: `http://localhost:4000/api/v1/docs/` (nhóm **Reviews**, **Users**, **Flags**)  
> OpenAPI JSON: `duoQuiz-infra/contracts/openapi.json`  
> Types FE đã đồng bộ sẵn: `duoQuiz-frontend/src/api/generated/schema.d.ts` (đã qua `tsc --noEmit`).

---

## 1. Quy tắc Leitner 4 hộp (Server làm chuẩn, Timestamp UTC)

- Mọi câu trả lời sai trong cả hai chế độ quiz (`IMMEDIATE` và `REVIEW_AFTER_SUBMIT`) khi nộp bài (`POST /api/v1/attempts/:attemptId/complete`) đều tự động tạo/reset thẻ về **Box 1** (`intervalDays = 1`, `correctStreak = 0`, `nextReviewAt = now + 1 ngày`).
- Lịch ôn theo hộp:
  - **Box 1:** 1 ngày (`ACTIVE`)
  - **Box 2:** 3 ngày (`ACTIVE`)
  - **Box 3:** 7 ngày (`ACTIVE`)
  - **Box 4:** 14 ngày (`MASTERED` — vẫn có lịch ôn định kỳ)
- Trả lời đúng: tăng hộp tối đa Box 4; trả lời sai: quay về Box 1.
- Mọi mốc thời gian (`lastReviewedAt`, `nextReviewAt`, `reviewedAt`) đều trả theo **ISO 8601 UTC** — FE tự định dạng theo múi giờ thiết bị.

---

## 2. Danh sách câu đến hạn ôn — `GET /api/v1/reviews/due` (Bearer JWT)

Query tùy chọn: `?subjectId=<uuid>&limit=20` (`limit` 1..50, mặc định 20).

Response `200 OK`:
```json
{
  "summary": {
    "totalCards": 4,
    "dueCount": 1,
    "masteredCount": 1,
    "boxes": { "box1": 2, "box2": 1, "box3": 0, "box4": 1 }
  },
  "dueCards": [
    {
      "cardId": "uuid",
      "questionId": "uuid",
      "subjectId": "uuid",
      "subjectName": "Hệ điều hành",
      "box": 1,
      "intervalDays": 1,
      "wrongCount": 1,
      "correctStreak": 0,
      "status": "ACTIVE",
      "lastReviewedAt": null,
      "nextReviewAt": "2026-11-23T00:00:00.000Z",
      "question": {
        "id": "uuid",
        "questionText": "Thuật toán nào dùng time quantum?",
        "options": ["Round Robin", "FCFS", "SJF", "LIFO"],
        "difficulty": "easy"
      }
    }
  ]
}
```
- Không lộ `correctIndex`, `explanation` hay `sources` trước khi người dùng chọn đáp án.
- Khi không có câu đến hạn: `dueCards: []`, `summary.dueCount: 0` (FE hiển thị trạng thái "Hôm nay đã ôn xong").

---

## 3. Chấm câu ôn tập — `POST /api/v1/reviews/:questionId/answer` (Bearer JWT)

Request body:
```json
{ "selectedIndex": 0 }
```

Response `200 OK`:
```json
{
  "questionId": "uuid",
  "selectedIndex": 0,
  "alreadyReviewed": false,
  "isCorrect": true,
  "correctIndex": 0,
  "explanation": "Round Robin cấp phát CPU theo quantum.",
  "sources": [
    {
      "documentId": "uuid",
      "documentName": "os-scheduling.pdf",
      "pageNumber": 1,
      "bbox": { "x": 0.1, "y": 0.1, "width": 0.8, "height": 0.2 }
    }
  ],
  "sourceUnavailableReason": null,
  "previousBox": 1,
  "newBox": 2,
  "intervalDays": 3,
  "status": "ACTIVE",
  "correctStreak": 1,
  "wrongCount": 1,
  "nextReviewAt": "2026-11-26T00:00:00.000Z"
}
```
- **Chống bấm đúp / gửi lặp:** Nếu thẻ chưa đến hạn (`nextReviewAt > now`), API trả `alreadyReviewed: true` cùng trạng thái hiện tại, **không** thăng hộp hai lần và không ghi trùng `review_events`.
- Lỗi: `404 REVIEW_CARD_NOT_FOUND`, `400 VALIDATION_ERROR`.

---

## 4. Cài đặt nhắc ôn cục bộ & Báo lỗi câu hỏi

- **Đồng bộ cài đặt nhắc ôn:** `GET /api/v1/users/me` và `PATCH /api/v1/users/me` với `{ "reminderEnabled": true, "reminderTime": "20:00" }` (định dạng `HH:mm`). BE **không** gửi push notification; app dùng `expo-notifications` để lập lịch local theo giờ này.
- **Báo lỗi câu hỏi (Flag):** `POST /api/v1/questions/:questionId/flags` với `{ "reasonCode": "WRONG_ANSWER" | "WRONG_SOURCE" | "UNCLEAR" | "OFF_TOPIC" | "OTHER", "note"?: "..." }`. Trả `201 { flag, questionStatus: "UNDER_REVIEW" }` hoặc `409 QUESTION_ALREADY_FLAGGED` nếu đã báo trước đó.
