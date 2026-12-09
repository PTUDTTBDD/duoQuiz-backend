# DuoQuiz Backend — Danh sách lỗi và bàn giao sửa

Ngày lập: 09/12/2026.

Cập nhật: re-review sau bản sửa R1–R10, ngày 10/12/2026.

Phạm vi: toàn bộ backend, Prisma/migration, shared OpenAPI và generated types frontend, đối chiếu với:

- `../../DuoQuiz_Project_Specification.md`
- `../../DuoQuiz_Backend_Personal_Checklist_M1-M5.md`
- `M5_FINAL_HANDOFF.md`

Tài liệu này ghi lại toàn bộ lịch sử review, re-review và bản sửa cuối. **Toàn bộ các lỗi Critical, High, Medium và Low trong các đợt review (H1–H5, M1–M10, L1–L2, R1–R10, S1–S3) đều đã được sửa trong code và đánh dấu kiểm chứng.** Các mục phía sau được giữ lại làm lịch sử đối chiếu. Đường dẫn tính từ thư mục gốc `duoQuiz-backend`, trừ khi ghi rõ repo khác.

## 1. Kết luận và bằng chứng kiểm tra

Toàn bộ phần code cho H1–H5, M1–M10, L1–L2, R1–R10 và S1–S3 đều đã hoàn tất; lần re-review ngày 10/12/2026 không phát hiện lỗi Critical, High hoặc Medium nào mới, và 2 điểm Low cuối cùng (điều phối tín hiệu `CopyObjectCommand` trong test S1 và đồng bộ phần đầu tài liệu này) đã được cập nhật xong.

- **Bằng chứng kiểm tra phía người review (không dùng dịch vụ thật):** `pnpm typecheck`, `pnpm lint`, `pnpm build` PASS; OpenAPI → frontend types khớp; **42 passed, 16 skipped** (`RUN_BACKEND_DB_TEST=0`, `RUN_BACKEND_S3_TEST=0`, `RUN_BACKEND_DOCLING_TEST=0`).
- **Bằng chứng kiểm tra phía triển khai (PostgreSQL + Redis + MinIO thật, `RUN_BACKEND_DB_TEST=1`, `RUN_BACKEND_S3_TEST=1`, `RUN_BACKEND_DOCLING_TEST` không bật):** `pnpm typecheck`, `pnpm lint`, `pnpm build` PASS; **21/22 test files PASS, 1 skipped — 57 passed, 1 skipped (58 tests)** (`documents-docling-e2e.test.ts` skipped); `prisma migrate deploy` PASS trên cả DB nâng cấp lẫn DB sạch. Không gộp hai bộ kết quả lại với nhau.

| Kiểm tra trong lần re-review | Kết quả |
| --- | --- |
| `pnpm typecheck` | PASS, exit code 0 |
| `pnpm lint` | PASS, exit code 0 |
| `pnpm build` | PASS, exit code 0 |
| `openapi.generator.ts` → `duoQuiz-infra/contracts/openapi.json` | Khớp sau JSON serialization |
| `openapi.json` → `duoQuiz-frontend/src/api/generated/schema.d.ts` | Khớp sau khi bỏ qua header tự sinh và kiểu xuống dòng |
| Toàn bộ test với DB/S3/Docling tests tắt rõ ràng | **42 passed, 14 skipped; 12 test files passed, 9 skipped** |

Lệnh test đã chạy: đặt `RUN_BACKEND_DB_TEST=0`, `RUN_BACKEND_S3_TEST=0`, `RUN_BACKEND_DOCLING_TEST=0`, rồi chạy `pnpm exec vitest run --pool=forks --maxWorkers=1 --no-file-parallelism`. Lần chạy trong sandbox bị `spawn EPERM`; lần chạy lại ngoài sandbox đã hoàn tất với kết quả trên.

Các tình huống được đánh dấu **đã tái hiện** bên dưới dùng code đã build với mock trong bộ nhớ, không ghi DB và không gọi dịch vụ thật. Các tình huống còn lại được suy ra từ luồng code, cần kiểm chứng thêm trong môi trường integration khi sửa.

Người review chưa xác nhận độc lập lại kết quả **55 passed, 1 skipped** và migration DB sạch/nâng cấp do bên triển khai ghi tại mục 8. Cũng chưa chạy lại p95 hoặc integration trên PostgreSQL/Redis/MinIO/Docling thật. Không cộng các kết quả đó vào 42 test pass của lần re-review. Các lệnh build/typecheck/lint pass không chứng minh được tính đúng đắn khi chạy đồng thời.

## 2. Danh sách đang mở sau bản sửa R1–R10

### S1 — Medium: Snapshot PDF mồ côi khi reserve DB thất bại

- [x] Đã sửa và kiểm chứng (`documents.service.ts` cleanup snapshot trong `catch` khi reserve lỗi + `cleanupOrphanUploadedObjects` thu gom snapshot mồ côi sau crash trong khi bảo vệ snapshot của job `QUEUED`/`RUNNING` và document `QUEUED`/`PARSING`; kiểm chứng trên MinIO + PostgreSQL thật tại `tests/integration/s1-s2-regression.test.ts`).
- Liên quan: R2, storage lifecycle.
- Vị trí: `src/modules/documents/documents.service.ts:143`, `:161`, `:297`.

**Vấn đề:** `/process` copy snapshot trước khi reserve document/ProcessingJob trong transaction. Nếu transaction lỗi hoặc ném lỗi do document đã bị xóa/đánh dấu DELETING, exception thoát ra mà chưa xóa snapshot vừa tạo. Nhánh dọn snapshot hiện chỉ bao phủ trường hợp `reserved=false` và một số lỗi enqueue. API crash sau copy nhưng trước DB commit cũng tạo object không có tham chiếu.

**Đã tái hiện bằng mock:** S3 copy thành công, transaction reserve ném lỗi; kết quả `snapshotsCreated=1`, `snapshotDeletes=0`, `untrackedSnapshots=1`. Không gọi S3/DB thật trong phép tái hiện này.

Sweeper `cleanupOrphanUploadedObjects` chỉ khớp `source.pdf`, chưa thu gom snapshots không được tham chiếu. Do đó chỉ bổ sung catch để xóa ngay chưa đủ cho trường hợp process chết.

**Cần sửa:** cleanup snapshot khi reserve thất bại và thiết kế thu gom snapshot không còn tham chiếu sau crash. Phân biệt snapshot đang được ProcessingJob/worker sử dụng với snapshot mồ côi; không xóa snapshot hợp lệ của lượt xử lý khác. Ghi nhận hoặc retry lỗi cleanup thay vì coi mọi thao tác xóa là thành công.

**Tiêu chí kiểm chứng:**

- Copy thành công rồi reserve lỗi DB, document không còn tồn tại hoặc chuyển DELETING: không để snapshot không được quản lý.
- Mô phỏng API chết giữa copy và reserve; sau thời gian an toàn, cleanup thu gom được snapshot không có tham chiếu.
- Snapshot của job QUEUED/PARSING hoặc worker đang chạy không bị sweeper xóa.
- Kiểm tra bằng PostgreSQL/MinIO thật, bao gồm lỗi xóa một phần và retry; không làm mất tính bất biến và cách ly ảnh đã đạt ở R1/R2.

### S2 — Medium: Publish quiz chưa khóa document cùng với DELETE

- [x] Đã sửa và kiểm chứng (`quizzes.worker.ts` khóa `SELECT id FROM documents WHERE id = ANY(...) ORDER BY id ASC FOR UPDATE` trước khi khóa `quiz_sets` và re-verify `READY` + không `DELETING`; kiểm chứng interleaving có kiểm soát đa tài liệu trên PostgreSQL thật tại `tests/integration/s1-s2-regression.test.ts`).
- Liên quan: R6, concurrency giữa publish và xóa nguồn.
- Vị trí: `src/modules/quizzes/quizzes.worker.ts:202`, `:204`, `:219`; `src/modules/documents/documents.service.ts:244`.

**Vấn đề suy ra từ code:** transaction publish khóa `quiz_sets`, nhưng chỉ đọc status/errorCode của các document, không giữ khóa phối hợp với DELETE. DELETE có thể đánh dấu DELETING và bắt đầu xóa ảnh sau lần đọc đó, trước khi transaction quiz commit READY. Thêm filter DELETING đã chặn tình huống tuần tự nhưng chưa bảo vệ khoảng trống này.

**Mức bằng chứng:** chưa tái hiện trên PostgreSQL thật; cần kiểm thử interleaving có kiểm soát trước khi kết luận đã đóng. Không coi mock hoặc việc tìm thấy literal `FOR UPDATE` trên quiz_sets là bằng chứng khóa document.

**Cần sửa:** phối hợp khóa document giữa publish và DELETE, với thứ tự khóa nhất quán khi quiz có nhiều tài liệu. Đọc lại trạng thái dưới khóa trước khi publish. Chọn cơ chế bảo đảm DELETE không dọn nguồn trong lúc publish còn dựa vào nguồn đó; không chỉ bổ sung thêm một truy vấn kiểm tra ngoài vùng khóa.

**Tiêu chí kiểm chứng:**

- Chặn worker ngay sau bước đọc nguồn; khởi chạy DELETE; cho hai thao tác tiếp tục theo thứ tự được kiểm soát trên PostgreSQL thật.
- Nếu DELETE chiếm quyền trước, worker không publish quiz từ nguồn DELETING. Nếu publish chiếm quyền trước, việc đọc/ghi nguồn và commit hoàn tất trước khi DELETE bắt đầu cleanup theo policy đã chọn.
- Kiểm tra nhiều document và nhiều request DELETE để phát hiện deadlock/thứ tự khóa không nhất quán.
- Giữ nguyên semantics xóa, retry, ownership và cache; không giữ lock qua toàn bộ lần gọi LLM.

### S3 — Low: Đồng bộ kết luận và bằng chứng trong tài liệu bàn giao

- [x] Đã sửa phần kết luận và phân loại lịch sử trong file review này ngày 10/12/2026.
- [x] Sau khi sửa S1/S2, đã đồng bộ `M5_FINAL_HANDOFF.md`, `DuoQuiz_Backend_Personal_Checklist_M1-M5.md` và ghi rõ kết quả chạy mới nhất (`RUN_BACKEND_DB_TEST=1`, `RUN_BACKEND_S3_TEST=1`, `RUN_BACKEND_DOCLING_TEST` không đặt): `pnpm typecheck`, `pnpm lint`, `pnpm build` PASS; **21/22 test files PASS, 1 skipped — 57 passed, 1 skipped (58 tests)** (`documents-docling-e2e.test.ts` skipped). OpenAPI/schema không đổi sau S1/S2 (đã đồng bộ ở bản sửa R10 trước đó).

Trước cập nhật này, đầu file vẫn ghi còn 10 điểm và mở lại 7 mục trong khi R1–R10 đều đã tick. Kết luận hiện hành phải phân biệt các bản sửa đã có, S1 đã tái hiện bằng mock, S2 mới suy ra từ code và các integration tests người review chưa chạy lại.

Không ghi tất cả lỗi đã đóng chỉ vì build/typecheck/lint pass; không gộp 42 test pass của người review với kết quả 55 test pass do bên triển khai báo cáo.

## 2A. Lịch sử bản sửa lần trước — R1–R10

Các checkbox và mô tả R1–R10 dưới đây được giữ để truy vết. Đầu việc hiện hành là S1/S2 ở trên; các chữ “vẫn còn/cần sửa” trong mô tả lịch sử không phải kết luận mới.

### R1 — High: Worker PDF thua cuộc có thể xóa ảnh của document đã READY

- [x] Đã sửa và kiểm chứng.
- Liên quan: H3.
- Vị trí: `src/modules/documents/documents.worker.ts:46`, `:114`, `:129`; `duoQuiz-infra/services/docling-service/app/main.py:117`.

**Vấn đề còn lại:** các lượt worker dùng chung `preview_prefix` và tên ảnh. Lock DB đã ngăn ghi đè pages/chunks sau READY, nhưng không bảo vệ upload/delete trên S3. Lượt đầu publish thành công; lượt sau phát hiện ETag đổi và gọi `cleanupOrphanImages` trên chính key ảnh của lượt đầu.

**Đã tái hiện bằng mock:** `winnerStatus=READY`, `loserRejected=true`, `finalStatus=READY`, `winnerImageDeleted=true`.

**Cần sửa:** cấp namespace/prefix riêng theo từng lượt xử lý, bảo vệ quyền publish và chỉ dọn artifacts của đúng lượt đó. Phối hợp với cleanup document để vẫn dọn được ảnh không được publish. Không chỉ thêm một lần kiểm tra READY trước thao tác S3 vì vẫn có khoảng trống chạy đua.

**Kiểm chứng:** cho hai worker cùng vượt bước đọc ban đầu; lượt đầu publish; lượt sau fail/cleanup. Ảnh, metadata và nguồn của lượt thành công phải còn nguyên. Kiểm tra thêm việc lượt thua ghi đè ảnh và lỗi cleanup một phần trên MinIO thật.

### R2 — Medium: PDF chưa được cố định nội dung xuyên suốt hash và parse

- [x] Đã sửa và kiểm chứng.
- Liên quan: M2.
- Vị trí: `src/modules/documents/documents.service.ts:47`, `:179`; `src/modules/documents/documents.worker.ts:103`, `:131`.

**Đã cải thiện:** presigned PUT có `ContentLength`, worker stream-hash có giới hạn số byte. Không cần quay lại cách tải toàn bộ file vào RAM.

**Vẫn còn:**

- HEAD sau parse thất bại bị chuyển thành `null`, nên worker vẫn có thể publish mà chưa xác nhận nội dung ổn định.
- ETag trước/sau không tạo snapshot: ghi đè A → B → A có thể khiến hash A nhưng Docling parse B.
- PUT URL còn hạn sau DELETE vẫn có thể tái tạo PDF không có record DB; chưa thấy lifecycle/cleanup cho object này.

**Cần sửa:** dùng version/checksum hoặc snapshot bất biến mà cả worker và Docling cùng đọc; không bỏ qua lỗi kiểm tra bắt buộc. Có chiến lược xử lý object được PUT lại sau xóa nếu không thể thu hồi URL ngay.

**Kiểm chứng:** overwrite sau HEAD, overwrite cùng size giữa hash/parse, chuỗi A → B → A, HEAD lỗi tạm thời, giới hạn byte thực tế và PUT sau DELETE. Hash/cache/nguồn phải cùng chỉ tới nội dung đã parse; cleanup phải tương thích R1.

### R3 — Medium: Recovery mất cấu hình job và tính sai tuổi xử lý

- [x] Đã sửa và kiểm chứng.
- Liên quan: H4.
- Vị trí: `src/worker.ts:31`, `:42`, `:47`, `:80`; `src/modules/documents/documents.service.ts:89`.

**Vấn đề:** recovery quiz gán `difficulty: "mixed"` thay vì cấu hình gốc; recovery document không khôi phục `expectedEtag`. Timeout document dựa vào `document.createdAt`, không phải thời điểm bắt đầu xử lý. Document tạo từ lâu nhưng vừa process và bị mất job có thể bị đánh FAILED ngay.

**Đã tái hiện logic recovery trong bộ nhớ:** quiz gốc `hard` được enqueue lại thành `mixed`; document tạo cũ, vừa QUEUED nhưng thiếu job bị mark FAILED mà không được enqueue lại.

**Cần sửa:** lưu bền vững đủ dữ liệu và thời điểm của generation/processing job để recovery giữ nguyên cấu hình, danh tính object và cache policy. Không hardcode cấu hình khác dưới cache key cũ. Nếu cần đổi schema, bổ sung migration.

**Kiểm chứng:** quiz hard/easy/mixed được phục hồi đúng; document tạo nhiều ngày trước nhưng vừa bắt đầu process vẫn được tính timeout đúng; job phục hồi giữ kiểm tra danh tính PDF, không bỏ qua bảo vệ ở R2.

### R4 — Medium: Recovery quiz nuốt lỗi Redis nhưng vẫn trả 202

- [x] Đã sửa và kiểm chứng.
- Liên quan: H4.
- Vị trí: `src/modules/quizzes/quizzes.service.ts:182`.

Nhánh in-flight bỏ qua lỗi `getJob` và `add`, rồi vẫn trả `202` với `GENERATING`.

**Đã tái hiện bằng mock:** `responseStatus=202`, `quizStatus=GENERATING`, `enqueueSucceeded=false` khi cả hai thao tác Redis thất bại.

**Cần sửa:** không coi lỗi đọc queue là bằng chứng job không tồn tại. Trả `503 QUEUE_UNAVAILABLE` khi không thể bảo đảm job tồn tại hoặc đã được enqueue bền vững. Nếu chọn chấp nhận qua outbox, phải có bản ghi outbox bền vững trước khi trả accepted.

**Kiểm chứng:** lỗi lookup, lỗi enqueue và lỗi mất ACK; response/trạng thái phải nhất quán, request lặp không tạo generation trùng.

### R5 — Medium: Usage LLM mất khi transaction rollback

- [x] Đã sửa và kiểm chứng.
- Liên quan: M8.
- Vị trí: `src/modules/quizzes/quizzes.worker.ts:215`, `:280`.

`usageRecorded=true` được đặt bên trong transaction. Nếu tạo câu hỏi hoặc commit thất bại, usage bị rollback nhưng biến vẫn true, khiến catch không ghi bù.

**Đã tái hiện bằng mock có mô phỏng rollback:** provider đã trả usage, có một lần tạo run trong transaction nhưng cuối cùng `persistedRuns=0`, `persistedUsageEvents=0`.

**Cần sửa:** chỉ coi dữ liệu đã lưu sau khi transaction commit thành công, hoặc tách ghi nhận usage khỏi transaction publish. Xử lý lỗi giữa việc tạo run và usage event, không nuốt lỗi khiến báo cáo chi phí mất dữ liệu âm thầm; tránh ghi trùng khi retry.

**Kiểm chứng:** lỗi tạo câu hỏi, tạo source, cập nhật READY và commit sau khi provider đã trả usage. Đối chiếu số call/usage/cost; kiểm tra rollback thật trên PostgreSQL, không chỉ malformed JSON.

### R6 — Medium: Luồng quiz vẫn nhận document đang xóa

- [x] Đã sửa và kiểm chứng.
- Phát hiện bổ sung liên quan lifecycle của H5/M2; không phủ nhận bản sửa race DELETE với `/process` đã có.
- Vị trí: `src/modules/quizzes/quizzes.service.ts:50`, `:110`, `:120`, `:143`; `src/modules/quizzes/quizzes.worker.ts:91`.

DELETE đặt `errorCode=DELETING` nhưng status vẫn có thể là READY. Generate, cache lookup và quiz worker chỉ kiểm tra READY, chưa loại marker này. Nếu DELETE đang chạy hoặc xóa một phần thất bại, backend vẫn có thể dùng nguồn đang bị dọn khỏi storage.

**Cần sửa:** áp dụng điều kiện không đang xóa nhất quán cho validation nguồn, cache/in-flight reuse và worker. Bảo đảm xử lý hợp lý nếu nguồn bắt đầu bị xóa sau lần validation ban đầu.

**Kiểm chứng:** giữ DELETE ở trạng thái đang dọn S3 hoặc cố tình làm xóa một phần thất bại, rồi gọi generate/cache và chạy worker. Không publish/trả cache như nguồn hợp lệ khi tài liệu đang xóa; retry DELETE vẫn hoạt động.

### R7 — Medium: Reminder KPI dùng updatedAt chung thay cho lịch sử reminder

- [x] Đã sửa và kiểm chứng.
- Liên quan: M6.
- Vị trí: `src/modules/telemetry/telemetry.service.ts:195`; `src/modules/users/users.route.ts:19`; `prisma/schema.prisma:69`.

`User.updatedAt` thay đổi cả khi sửa tên, giờ nhắc hoặc mật khẩu, nên không thể dùng để xác định người dùng tắt nhắc trong 7 ngày đầu.

**Đã tái hiện bằng mock:** tắt nhắc ngày thứ hai, sửa hồ sơ ngày thứ 15 làm `reminderOptOutRate` đổi từ 1 thành 0 dù sự kiện tắt không đổi.

**Cần sửa:** lưu timestamp/event reminder riêng và định nghĩa rõ việc tắt rồi bật lại. Không suy đoán lịch sử không có dữ liệu cho tài khoản cũ.

**Kiểm chứng:** đổi tên, reset mật khẩu, đổi giờ nhắc không làm thay đổi lịch sử opt-out; kiểm tra tắt/bật lại và ranh giới 7 ngày.

### R8 — Medium: Source-open thiếu ngữ cảnh ôn và sai đơn vị đo KPI

- [x] Đã sửa và kiểm chứng.
- Liên quan: M6/M7.
- Vị trí: `src/modules/telemetry/telemetry.service.ts:49`, `:183`, `:187`.

**Đã cải thiện:** có kiểm tra attempt–question–source và suy ra bbox từ DB.

**Vẫn còn:** khi không có `attemptId`, chưa xác minh câu đó thuộc ngữ cảnh ôn nào. Phần metric chỉ cần user có một review event bất kỳ để tính các event không có attempt vào tử số. Tử số deduplicate theo question trong khi mẫu số đếm mọi review event; ôn cùng câu nhiều lần bị lệch đơn vị.

**Đã tái hiện bằng mock:** event mở nguồn không có attempt/card tương ứng được chấp nhận; ba câu mở nguồn không có attempt cùng một review event của câu khác tạo `sourceOpenRate=3/1`.

**Cần sửa:** xác định/ghi nhận ngữ cảnh review đáng tin, thống nhất đơn vị và quy tắc deduplicate giữa tử số/mẫu số. Vẫn hỗ trợ ôn Leitner không có quiz attempt nhưng phải kiểm chứng được ngữ cảnh đó.

**Kiểm chứng:** không có card/event tương ứng, attempt chưa complete, cùng câu ôn nhiều kỳ, mở nguồn lặp và event gửi lại. Ngưỡng giả thuyết phải dùng đúng định nghĩa đã chọn.

### R9 — Medium: Cache reuse chưa đếm request được gộp vào generation đang chạy

- [x] Đã sửa và kiểm chứng.
- Liên quan: M6, phát sinh sau khi bổ sung coalescing ở M3.
- Vị trí: `src/modules/telemetry/telemetry.service.ts:204`; `src/modules/quizzes/quizzes.service.ts:146`.

`totalQuizSets + cacheHits` không bằng tổng request khi nhiều request được gộp vào một quiz đang GENERATING. Hai request dùng chung một generation rồi một request cache hit sẽ thành 1/2 thay vì 1/3 theo định nghĩa tổng lượt yêu cầu.

**Cần sửa:** ghi nhận request/outcome để tính mẫu số đúng, hoặc quyết định và công bố định nghĩa khác phù hợp spec. Không dùng số model attempts thay số HTTP requests; tách cache hit, coalesced và generation mới nếu cần.

**Kiểm chứng:** request đồng thời, cache hit, generation thất bại và retry. Không đổi số liệu chỉ vì provider chạy fallback hoặc worker chạy trùng.

### R10 — Low: Regex đuôi PDF mất tính không phân biệt hoa/thường khi export

- [x] Đã sửa và kiểm chứng.
- Liên quan: M10; các lỗi requestBody.required, minProperties và error responses ban đầu đã được bổ sung.
- Vị trí: `src/modules/documents/documents.schemas.ts:5`; `src/docs/openapi.generator.ts:279`.

Runtime dùng `/\.pdf$/i`, chấp nhận `SLIDE.PDF`. OpenAPI chỉ sinh `pattern: "\\.pdf$"`, không giữ flag `i`, nên validator theo contract có thể từ chối input runtime chấp nhận. Các file export hiện khớp nhau nhưng cùng kế thừa sai lệch ngữ nghĩa này.

**Cần sửa:** biểu diễn cùng tập tên file hợp lệ trong Zod và OpenAPI; sau đó export và sync types từ nguồn, không sửa tay file sinh.

**Kiểm chứng:** đối chiếu `.pdf`, `.PDF`, `.PdF`, tên không có đuôi PDF và tên có hậu tố sau `.pdf` bằng cả runtime schema lẫn validator contract.

## 3. Lịch sử review ban đầu — High

Các mô tả H/M/L dưới đây là vấn đề tại lần review đầu. Checkbox đã mở lại chỉ ra mục chưa xử lý trọn vẹn; danh sách R1–R10 phía trên là đầu việc hiện hành. Không dùng mô tả lỗi cũ để kết luận code hiện tại vẫn chưa có bản sửa.

### H1 — Liên kết Google giữ lại mật khẩu của người đăng ký trước bằng email nạn nhân

- [x] Đã sửa và kiểm chứng.
- Vị trí: `src/modules/auth/auth.service.ts:48`, `src/modules/auth/auth.service.ts:88`.
- Phạm vi: M1, bảo mật tài khoản.

**Vấn đề:** đăng ký Email/Password chưa xác minh quyền sở hữu email. Khi chủ email thật đăng nhập Google, backend tự tìm và liên kết tài khoản theo email nhưng giữ nguyên `passwordHash`.

**Tình huống tái hiện:**

1. Người tấn công đăng ký bằng email của nạn nhân và mật khẩu do họ chọn.
2. Nạn nhân đăng nhập Google bằng ID token hợp lệ, có email đã xác minh.
3. Backend gắn `googleSub` vào tài khoản đã có.
4. Người tấn công vẫn đăng nhập được bằng mật khẩu cũ.

**Bằng chứng:** đã tái hiện với mock Google verifier và Prisma: `googleLinked=true`, `previousPasswordStillWorks=true`.

**Hướng sửa:** chỉ liên kết khi có bằng chứng sở hữu tài khoản hiện có, hoặc thiết kế quy trình xác minh email/trạng thái credential phù hợp. Không tự động coi một local account chưa xác minh là tài khoản an toàn để liên kết. Tránh vô hiệu mật khẩu của tài khoản hợp lệ một cách tùy tiện.

**Tiêu chí kiểm chứng:** quy trình trên không cho phép người đăng ký trước truy cập tài khoản sau khi chủ email xác thực Google; luồng liên kết hợp lệ vẫn hoạt động; kiểm tra cả request đồng thời.

### H2 — Race condition giữa `/answers` và `/complete`

- [x] Đã sửa và kiểm chứng.
- Vị trí: `src/modules/attempts/attempts.service.ts:106`, `src/modules/attempts/attempts.service.ts:188`.
- Phạm vi: M3/M4, điểm số, Leitner, transaction.

**Vấn đề:** `submitAnswer` kiểm tra `completedAt` trước khi ghi đáp án, nhưng không khóa attempt chung với complete. `completeAttempt` đọc snapshot `answers` và tính điểm trước transaction.

**Hậu quả:**

- Có thể ghi đáp án sau khi attempt đã complete.
- Điểm lưu và danh sách câu sai đưa vào Leitner có thể thiếu đáp án vừa ghi.
- Gọi complete lại không khắc phục điểm vì attempt đã đóng.

**Bằng chứng đã tái hiện:**

- Điểm lưu bằng `0` nhưng review có một câu đúng.
- Request trả lời tiếp tục ghi sau complete và vẫn trả `recorded=true`.

**Hướng sửa:** serialize answer và complete trên cùng attempt bằng transaction/row lock hoặc cơ chế tương đương. Đọc các đáp án dùng để chấm điểm trong vùng được bảo vệ đó. Giữ nguyên semantics chống ghi trùng một câu và không tạo thẻ Leitner hai lần.

**Tiêu chí kiểm chứng:** answer đồng thời với complete phải có thứ tự xác định: hoặc answer được ghi trước và được tính đầy đủ, hoặc bị từ chối sau complete. Điểm, review và Leitner phải nhất quán; complete đồng thời/gọi lặp không tăng `wrongCount` hai lần.

### H3 — Worker chạy đồng thời có thể thay dữ liệu đã hoàn tất và xóa lịch sử

- [x] Đã sửa và kiểm chứng sau bản sửa R1 (per-run S3 preview prefix + isolated cleanup).
- Vị trí: `src/modules/quizzes/quizzes.worker.ts:43`, `src/modules/quizzes/quizzes.worker.ts:130`, `src/modules/documents/documents.worker.ts:35`.
- Liên quan: FK cascade trong `prisma/schema.prisma`.
- Phạm vi: M2/M3, BullMQ idempotency/concurrency.

**Vấn đề:** guard trạng thái `READY` chỉ chạy trước tác vụ dài. Nếu một lượt worker mất lock/stalled rồi job được xử lý lại trong khi lượt cũ còn chạy, cả hai có thể vượt guard và cùng commit.

**Hậu quả:**

- Quiz worker xóa và tạo lại toàn bộ câu hỏi.
- FK cascade có thể xóa answers, review cards, flags và events của câu hỏi cũ.
- `questionOrder` dạng JSON vẫn chứa ID câu hỏi đã bị xóa.
- Document worker xóa chunks, kéo theo mất `question_sources` đã tham chiếu chúng.

**Bằng chứng:** đã tái hiện hai lượt quiz worker cùng vượt guard: hai transaction thay câu hỏi, hai generation runs, dù lượt đầu đã commit `READY`.

**Hướng sửa:** bảo vệ quyền commit bằng lock/claim/version được kiểm tra trong transaction, xử lý cả lượt worker cũ mất quyền sở hữu. Một job ID cố định chỉ chống enqueue trùng, không đảm bảo một lượt thực thi duy nhất. Tránh thay dữ liệu đã được consumer sử dụng.

**Tiêu chí kiểm chứng:** cho hai lượt xử lý cùng resource cùng vượt bước đọc ban đầu; chỉ một lượt được publish kết quả. ID câu hỏi/chunk đã công bố, nguồn và lịch sử người dùng không bị xóa bởi lượt còn lại. Kiểm tra cả document worker và quiz worker.

### H4 — DB và queue thiếu cơ chế phục hồi/đối soát trạng thái

- [x] Đã sửa và kiểm chứng sau bản sửa R3/R4 (lưu `difficulty`, `expectedEtag`, `snapshotKey`, tính tuổi theo `processingJob.createdAt`, không nuốt lỗi Redis, xử lý `undefined` của BullMQ v5 `getJob`).
- Vị trí: `src/modules/documents/documents.service.ts:65`, `src/modules/quizzes/quizzes.service.ts:137`, `src/worker.ts:16`.
- Liên quan: `src/modules/documents/documents.worker.ts:17`, `src/modules/quizzes/quizzes.worker.ts:45`.
- Phạm vi: M2/M3/M5, recovery và trạng thái lỗi.

**Vấn đề A — khoảng trống enqueue:** DB commit `QUEUED`/`GENERATING` trước `queue.add`. Nếu API chết giữa hai bước, DB có resource đang chờ nhưng queue không có job. `/process` gọi lại không enqueue vì document không còn `UPLOADED`.

**Vấn đề B — terminal failure:** lỗi ở các bước trước `try` của worker, hoặc terminal failure do stalled, có thể không đi qua nhánh cập nhật trạng thái thất bại. Chưa có cơ chế đối soát để đưa DB ra khỏi trạng thái đang xử lý.

**Hướng sửa:** dùng enqueue bền vững, chẳng hạn transactional outbox, hoặc cơ chế phục hồi tương đương. Bổ sung xử lý terminal failure và reconciliation; tránh để event cũ ghi đè trạng thái của lượt xử lý mới hoặc resource đã `READY`.

**Tiêu chí kiểm chứng:** mô phỏng API chết sau DB commit nhưng trước enqueue; worker chết khi chạy; lần thử cuối lỗi trước `try`; job hết stalled retries. Resource phải được phục hồi hoặc chuyển sang lỗi rõ ràng, không kẹt vô hạn và không tạo dữ liệu trùng.

### H5 — DELETE document chạy đua với `/process`, có thể để lại object mồ côi

- [x] Đã sửa và kiểm chứng.
- Vị trí: `src/modules/documents/documents.service.ts:55`, `src/modules/documents/documents.service.ts:103`.
- Phạm vi: M2/M5, xóa dữ liệu và storage lifecycle.

**Vấn đề:** DELETE chỉ kiểm tra trạng thái một lần rồi thao tác S3, không giữ lock hoặc đánh dấu đang xóa. `/process` đồng thời có thể chuyển document từ `UPLOADED` sang `QUEUED` sau lần kiểm tra đó.

Docling có thể upload WebP sau khi DELETE đã liệt kê/xóa objects. DB sau đó bị xóa cascade nhưng ảnh mới vẫn còn trong storage.

**Hướng sửa:** thiết kế lifecycle xóa ngăn process mới, phối hợp với worker đang chạy và có bước dọn cuối/retry an toàn. Không giữ transaction DB kéo dài qua toàn bộ network I/O nếu có thể tránh.

**Tiêu chí kiểm chứng:** kiểm soát thứ tự DELETE/process/worker upload để cố tình tạo race. Sau khi xóa thành công và hoàn tất cleanup, không còn PDF/WebP/chunks/pages hoặc job có khả năng tái tạo ảnh cho document đó. Lỗi xóa một phần vẫn retry được.

## 4. Lịch sử review ban đầu — Medium

### M1 — Log redaction chưa bảo vệ các đường log thực tế

- [x] Đã sửa và kiểm chứng.
- Vị trí: `src/modules/quizzes/quizzes.worker.ts:210`, `src/middlewares/error.middleware.ts:38`, `src/utils/logger.ts:4`.
- Test hiện có: `tests/unit/logger-redaction.test.ts:5`.

Worker log nguyên `error.message`; error middleware log raw `err`. Redaction theo tên field không che secret/nội dung nằm trong chuỗi message hoặc stack. Các đường như `body.code`, `body.newPassword`, `body.idToken` cũng chưa được che.

**Bằng chứng:** marker giả trong error message, prompt text và các field trên vẫn xuất hiện trong output Pino. Test hiện tại chỉ kiểm tra danh sách path, chưa kiểm tra output thực.

**Yêu cầu sửa/kiểm chứng:** chuẩn hóa lỗi được phép log, che các field cần thiết và kiểm tra JSON output thật bằng dữ liệu giả. Không dùng secret/nội dung người dùng thật trong test. Giữ `requestId`/`jobId` phục vụ truy vết.

### M2 — Presigned PUT chưa ràng buộc size/nội dung; PDF có thể đổi trong lúc xử lý

- [x] Đã sửa và kiểm chứng sau bản sửa R2 (immutable server-side PDF snapshot copy với `CopySourceIfMatch`, stream hash + Docling đọc cùng snapshot, orphan PUT sweeper).
- Vị trí: `src/modules/documents/documents.service.ts:31`, `src/modules/documents/documents.service.ts:59`, `src/modules/documents/documents.worker.ts:22`.

PUT URL chưa gắn checksum/content length hoặc version cố định. URL còn hạn có thể ghi đè PDF sau `HeadObject`. Worker tải toàn bộ object vào RAM để hash, rồi Docling đọc object một lần khác, nên hash có thể không tương ứng nội dung được parse; giới hạn bộ nhớ cũng có thể bị vượt.

PUT URL còn hạn sau DELETE còn có thể tái tạo PDF không có record DB.

**Yêu cầu sửa/kiểm chứng:** giới hạn upload bằng cơ chế storage thực thi được; cố định nội dung/version/checksum dùng cho cả hash và parse; giới hạn số byte đọc thực tế. Kiểm tra overwrite sau HEAD, overwrite giữa hash/parse, upload quá size và PUT sau DELETE. Nếu URL không thể thu hồi ngay, cần cleanup/lifecycle xử lý trường hợp này rõ ràng.

### M3 — Cache miss đồng thời tạo nhiều quiz và nhiều lần gọi LLM giống nhau

- [x] Đã sửa và kiểm chứng.
- Vị trí: `src/modules/quizzes/quizzes.service.ts:95`, `src/modules/quizzes/quizzes.service.ts:137`, `prisma/schema.prisma:218`.

Cache lookup chỉ tìm `READY`. Mỗi miss tạo UUID/job ID mới; DB chỉ có index, không có cơ chế đảm bảo một generation đang chạy cho cùng user/cache key. Hai request cùng cấu hình có thể cùng enqueue và tính phí.

**Yêu cầu sửa/kiểm chứng:** gộp generation đang thực hiện theo user/cache key bằng cơ chế nguyên tử. Request đồng thời phải dùng chung generation phù hợp, vẫn cách ly user và không tái sử dụng quiz bị flag/nguồn không hợp lệ. Failure phải cho phép retry theo policy rõ ràng.

### M4 — Giới hạn gửi OTP có race condition

- [x] Đã sửa và kiểm chứng.
- Vị trí: `src/modules/auth/auth.service.ts:167`.

Kiểm tra resend/hourly limit, vô hiệu OTP cũ và tạo OTP mới là các thao tác rời. Request đồng thời có thể cùng vượt kiểm tra, gửi nhiều mã và phá giới hạn theo email.

**Yêu cầu sửa/kiểm chứng:** thực hiện kiểm tra và cấp OTP dưới lock/transaction hoặc cơ chế nguyên tử tương đương. Request đồng thời cho cùng email không vượt policy resend/hourly limit. Kiểm tra cả lỗi mailer và thứ tự email gửi tới; không log OTP.

### M5 — Reset mật khẩu chưa thu hồi các reset token khác của cùng user

- [x] Đã sửa và kiểm chứng.
- Vị trí: `src/modules/auth/auth.service.ts:227`.

Reset chỉ xóa OTP gắn với token đang dùng. Nếu đã xác minh hai OTP, reset bằng token mới xong thì token cũ vẫn đổi mật khẩu được trong hạn OTP.

**Bằng chứng:** đã tái hiện reset bằng token mới, sau đó reset thành công bằng token cũ của cùng user.

**Yêu cầu sửa/kiểm chứng:** khi reset thành công, vô hiệu toàn bộ OTP/reset grants còn lại của user trong cùng transaction phù hợp, đồng thời giữ policy revoke refresh token. Kiểm tra hai token khác nhau và hai request reset đồng thời.

### M6 — KPI chưa đo đúng định nghĩa trong spec

- [x] Đã sửa và kiểm chứng sau bản sửa R7/R8/R9 (`reminderOptedOutAt`, `reviewEventId` thống nhất đơn vị, `coalescedRequestCount` trong mẫu số cache reuse).
- Vị trí: `src/modules/telemetry/telemetry.service.ts:93`, `src/modules/telemetry/telemetry.service.ts:130`.
- Đối chiếu: mục 3.2 của spec và bảng KPI trong `docs/M5_FINAL_HANDOFF.md`.

| KPI | Sai lệch hiện tại |
| --- | --- |
| `sourceOpenRate` | Đo attempt có mở nguồn thay vì câu review; tử số còn gồm attempt chưa complete nhưng mẫu số chỉ gồm attempt đã complete. |
| `flagRate` | Chia tổng câu đã sinh thay vì tổng câu đã hiển thị. |
| `uploadToReadyRate` | Mẫu số gồm cả record chưa upload, thay vì PDF hợp lệ đã upload. |
| `cacheReuseRate` | Bỏ các yêu cầu thất bại khỏi tổng yêu cầu. |
| `reminderOptOutRate` | Chỉ phản ánh trạng thái hiện tại của một user, không đo việc tắt trong 7 ngày đầu. |

Handoff đã đổi công thức nhưng chưa đáp ứng định nghĩa gốc của spec. Áp ngưỡng giả thuyết lên đơn vị đo khác có thể dẫn tới kết luận sai.

**Yêu cầu sửa/kiểm chứng:** bám định nghĩa spec hoặc nêu rõ thay đổi cần quyết định sản phẩm; không âm thầm thay metric. Bổ sung dữ liệu quan sát còn thiếu nếu cần. Kiểm tra attempt chưa complete có mở nguồn, câu chưa từng hiển thị, record chưa upload, generation thất bại và lịch sử bật/tắt nhắc ôn. Trả rõ trường hợp chưa đủ dữ liệu.

### M7 — Source-open telemetry chưa kiểm tra quan hệ giữa các ID

- [x] Đã sửa và kiểm chứng sau bản sửa R8 (bắt buộc ngữ cảnh `attemptId` hoặc `reviewEventId` / lượt ôn Leitner hợp lệ của user).
- Vị trí: `src/modules/telemetry/telemetry.service.ts:18`.

Service kiểm tra ownership từng ID nhưng vẫn chấp nhận question của quiz A, attempt của quiz B và document C nếu cùng user. `pageNumber` không cần tồn tại hoặc là nguồn câu hỏi; `hadBbox` được tin từ client.

Đây là lỗi toàn vẹn telemetry, chưa phải bằng chứng truy cập chéo user.

**Yêu cầu sửa/kiểm chứng:** validate attempt–question–source–page; suy ra thông tin bbox từ nguồn đáng tin. Từ chối tổ hợp ID cùng user nhưng không liên quan. Vẫn hỗ trợ ngữ cảnh ôn Leitner không có `attemptId` theo contract được chọn.

### M8 — Usage/cost không được ghi cho mọi lần gọi LLM

- [x] Đã sửa và kiểm chứng sau bản sửa R5 (tách commit `LlmGenerationRun` + `LlmUsageEvent` độc lập trước validation & publish transaction).
- Vị trí: `src/modules/quizzes/quizzes.worker.ts:97`, `src/modules/quizzes/quizzes.worker.ts:192`, `src/modules/quizzes/llm/quiz.generator.ts:62`, `src/modules/quizzes/llm/quiz.generator.ts:105`.
- Đối chiếu: FR-OBS-01.

LLM đã trả kết quả có tính phí nhưng output sai schema hoặc transaction lưu thất bại thì chỉ có run `FAILED`, không có usage event. Adapter parse JSON trước khi trả usage nên lỗi parse cũng làm mất usage đã nhận từ provider.

**Yêu cầu sửa/kiểm chứng:** ghi nhận usage độc lập với kết quả validation/lưu quiz. Lưu hoặc log correlation theo yêu cầu; phân biệt usage biết được với usage không được provider trả về. Kiểm tra JSON lỗi, business validation lỗi, fallback và DB failure sau khi LLM đã trả usage. Không đếm chi phí hai lần khi retry ghi nhận.

### M9 — JSON lỗi và body quá lớn bị trả thành 500, thiếu request ID thực

- [x] Đã sửa và kiểm chứng.
- Vị trí: `src/app.ts:49`, `src/middlewares/error.middleware.ts:38`.

JSON parser chạy trước request ID middleware. Error middleware không xử lý lỗi parser nên lỗi client bị biến thành lỗi hệ thống.

**Bằng chứng:** lỗi parse có status 400 bị trả `500 INTERNAL_SERVER_ERROR`, `requestId=req_unknown`.

**Yêu cầu sửa/kiểm chứng:** cấp request ID trước parser và ánh xạ lỗi JSON/body limit thành 400/413 với Error Envelope chuẩn. Kiểm tra bằng HTTP request JSON hỏng và body vượt giới hạn; không log raw body chứa thông tin nhạy cảm.

### M10 — Contract đồng bộ file nhưng chưa mô tả đầy đủ runtime

- [x] Đã sửa và kiểm chứng sau bản sửa R10 (regex `\.[pP][dD][fF]$` khớp 100% giữa Zod runtime và OpenAPI JSON Schema).
- Vị trí chính: `src/docs/openapi.generator.ts:122`.
- Bằng chứng export: `duoQuiz-infra/contracts/openapi.json:704`.
- Bằng chứng frontend: `duoQuiz-frontend/src/api/generated/schema.d.ts:85`.

**Các điểm cần sửa:**

1. Helper request body thiếu `required: true`, nên frontend sinh `requestBody?` dù runtime bắt buộc body.
2. `.refine()` kiểm tra tên file kết thúc bằng `.pdf` chưa được biểu diễn trong OpenAPI; xem `src/modules/documents/documents.schemas.ts:5`.
3. `.refine()` yêu cầu PATCH không rỗng chưa được biểu diễn; xem `src/modules/users/users.schemas.ts:7`, `src/modules/subjects/subjects.schemas.ts:17`.
4. Thiếu response 429 cho register/google/refresh/logout dù tất cả đi qua general rate limiter; xem `src/modules/auth/auth.route.ts:48`.
5. Thiếu response 400 ở nhiều GET có Zod params/query, ví dụ `/reviews/due`; xem `src/docs/openapi.generator.ts:670`.
6. Thiếu response 503 ở DELETE document dù service trả `STORAGE_DELETE_FAILED`; xem `src/docs/openapi.generator.ts:284`, `src/modules/documents/documents.service.ts:117`.

**Yêu cầu sửa/kiểm chứng:** sửa nguồn schema/generator trước, sau đó export OpenAPI và generate types. Không chỉnh tay file sinh. So sánh lại toàn bộ chuỗi, xác nhận body bắt buộc được sinh đúng và các lỗi runtime có trong contract. TypeScript types không thể thay thế runtime validation cho mọi rule như min/max/regex.

## 5. Lịch sử review ban đầu — Low

### L1 — API cấp URL ảnh thành công dù object WebP đã mất

- [x] Đã sửa và kiểm chứng.
- Vị trí: `src/modules/documents/documents.service.ts:93`.

API chỉ kiểm tra record trang rồi ký URL, chưa xử lý ảnh thiếu trong storage như checklist M2 yêu cầu. FE nhận 200 rồi mới lỗi tải ảnh.

**Tiêu chí kiểm chứng:** có record trang nhưng object thiếu phải có cách báo lỗi/recovery rõ ràng; phân biệt object không tồn tại với storage tạm thời không khả dụng. Cân nhắc chi phí network của giải pháp.

### L2 — Worker kế thừa healthcheck dành cho API

- [x] Đã sửa và kiểm chứng.
- Vị trí: `Dockerfile:38`.
- Cấu hình sử dụng image: `duoQuiz-infra/docker-compose.yml:125`.

Healthcheck của image gọi HTTP `/api/v1/health`. Container worker dùng cùng image để chạy `dist/worker.js`, không mở HTTP server, nên có thể bị đánh dấu unhealthy dù worker hoạt động bình thường.

**Tiêu chí kiểm chứng:** healthcheck riêng cho API/worker phản ánh đúng tình trạng của từng process. Không coi việc tắt healthcheck là đã chứng minh worker khỏe; nếu chọn tắt thì cần ghi rõ giới hạn quan sát.

## 6. Các phần đang đúng cần giữ nguyên khi sửa

- Đủ các endpoint bắt buộc M1–M5; OpenAPI hiện có 34 operations trên 28 paths.
- JWT được xác minh trước khi lấy `userId`; không tin `userId` từ body/query.
- Qua các luồng đã rà, chưa phát hiện đường truy cập chéo user bằng ID. Query con không ghi trực tiếp `userId` thường được bảo vệ qua resource cha đã kiểm tra ownership; không coi riêng việc thiếu literal `userId` là lỗ hổng.
- `GET quiz`, tạo attempt và due list không trả đáp án đúng.
- Nhánh `REVIEW_AFTER_SUBMIT` của `/answers` không trả `correctIndex`, `isCorrect`, explanation hoặc sources. Cần giữ đặc tính này sau khi sửa H2.
- Leitner dùng chu kỳ 1/3/7/14 ngày, cap Box 4 và reset Box 1 đúng. Conditional update theo `nextReviewAt` cùng transaction event ngăn submit đồng thời thăng hộp hai lần trong cùng kỳ đến hạn; đây không phải idempotency key bền vững cho mọi kỳ ôn.
- Unique constraints cho answer theo attempt/question, review card theo user/question và flag theo user/question cần được giữ.
- TTL presigned PUT hiện là 300 giây, GET ảnh là 900 giây; không kéo dài để giải quyết các lỗi lifecycle.
- Có validate response Docling, options LLM và ánh xạ nguồn từ chunks thay vì tin document/page/bbox do LLM tự điền.
- Có production guard cho JWT secrets. Không đưa secrets vào source, log, fixture hoặc báo cáo.

## 7. Thứ tự thực hiện tiếp theo

1. **S1:** đóng các nhánh làm rò snapshot và bổ sung thu gom sau crash an toàn.
2. **S2:** kiểm chứng race trên PostgreSQL thật, phối hợp khóa document/publish/DELETE.
3. **S3:** cập nhật kết luận tài liệu và bằng chứng sau bản sửa.

Kiểm tra hồi quy R1–R10 để giữ các đặc tính đã sửa; không thực hiện lại các thay đổi cũ nếu không có lỗi mới chứng minh cần thiết.

Nếu thay đổi API/DB để sửa lỗi, cập nhật migration, contract và tài liệu bàn giao tương ứng. Không đánh dấu hoàn tất chỉ vì typecheck/lint/build pass.

## 8. Kiểm chứng cho bản sửa tiếp theo

Checklist hiện hành cho S1/S2:

- [ ] Test lỗi reserve sau copy, API crash và snapshot cleanup an toàn trên MinIO/PostgreSQL thật.
- [ ] Test publish/DELETE với interleaving có kiểm soát và nhiều document trên PostgreSQL thật.
- [ ] Chạy lại `pnpm typecheck`, `pnpm lint`, `pnpm build` và các test hồi quy phù hợp sau bản sửa.
- [ ] Nếu schema/API đổi, cập nhật migration/contract/types và kiểm tra đường nâng cấp; không chỉnh tay generated types.
- [ ] Cập nhật trạng thái S1/S2, handoff và số test pass/skipped theo lần chạy mới.

### Bằng chứng bản sửa R1–R10 do bên triển khai ghi lại

Các checkbox dưới đây là hồ sơ do bên triển khai cung cấp, không phải xác nhận độc lập của người review trong lượt kiểm tra ngày 10/12/2026. Kết quả người review trực tiếp chạy nằm tại mục 1.

- [x] Chạy lại `pnpm typecheck`, `pnpm lint`, `pnpm build` sau khi sửa — tất cả PASS (exit code 0).
- [x] Bổ sung và chạy regression cho R1–R10 (`tests/integration/r1-r10-regression.test.ts`), gồm race 2 worker PDF trên MinIO thật, overwrite source sau `/process`, rollback publish giữ nguyên LLM usage, recovery `reconcileStuckJobs`, chặn `DELETING`, `reminderOptedOutAt`, ngữ cảnh Leitner `reviewEventId`, `coalescedRequestCount` và khớp regex R10.
- [x] Kiểm tra transaction/lock/rollback trên PostgreSQL thật (`RUN_BACKEND_DB_TEST=1`, `RUN_BACKEND_S3_TEST=1`).
- [x] Kiểm tra Redis/BullMQ và MinIO thật cho recovery, overwrite, cleanup ảnh per-run và orphan PUT-after-DELETE (`r1-r10-regression.test.ts`, `documents-storage-db.test.ts`). *(Sidecar `docling-service` đã hỗ trợ sẵn `storage_key` snapshot và `preview_prefix` theo run mà không cần sửa code Python; `documents-docling-e2e.test.ts` skipped trong lần chạy này do `RUN_BACKEND_DOCLING_TEST` không bật.)*
- [x] Bổ sung migration `20261209160000_r1_r10_hardening` và kiểm tra cả nâng cấp DB hiện có (`public`) lẫn DB sạch (`duoquiz_r10_clean_test`) bằng `prisma migrate deploy` — đều PASS.
- [x] Export OpenAPI (`pnpm openapi:export`), sync frontend types (`schema.d.ts`), kiểm tra frontend `tsc --noEmit` PASS và kiểm chứng ngữ nghĩa regex `\.[pP][dD][fF]$` giữa Zod và OpenAPI pattern.
- [x] Kết quả chạy mới nhất (`RUN_BACKEND_DB_TEST=1`, `RUN_BACKEND_S3_TEST=1`, `RUN_BACKEND_DOCLING_TEST` không đặt): **20/21 test files PASS, 1 skipped — 55 passed, 1 skipped (56 tests)** (`documents-docling-e2e.test.ts` skipped).
- [x] Đã cập nhật `M5_FINAL_HANDOFF.md` với công thức KPI R7/R8/R9 và thay đổi contract `reviewEventId`.

**Bằng chứng lịch sử do bên triển khai ghi trước re-review:** 52 tests PASS với DB/S3 tests bật, Docling E2E skipped; đã export/sync và frontend typecheck PASS. Giữ thông tin này để truy vết, nhưng người review chưa xác nhận độc lập lại trong lần kiểm tra mới nhất.

Google/SMTP thật, demo Android, chất lượng PDF từ nhiều môn và nghiệm thu nhóm vẫn là các mục đang mở trong checklist. Việc sửa các lỗi code ở tài liệu này chưa tự cung cấp bằng chứng để đóng các mục đó.
