# Hỗ Trợ Nhân Viên – UmBoMilk_AI 24/7

Tab hỗ trợ mới trên **tất cả cổng nhân viên** (Văn phòng, Thử việc, Chính thức,
Cửa hàng/Xưởng/Sale và App Tài xế) cho phép nhân viên báo lỗi hệ thống, nhận
chẩn đoán từ AI và theo dõi kết quả xử lý trong Hộp thư.

## 1. Luồng nghiệp vụ

1. Nhân viên mở tab **Hỗ trợ 24/7**.
2. Hệ thống tự điền họ tên, mã nhân viên, chi nhánh.
3. Nhân viên chọn **loại lỗi** (danh mục dùng chung trong
   `packages/shared/src/constants/employee-ticket-types.ts`), mô tả lỗi và đính
   kèm tối đa **5 ảnh** (không giới hạn dung lượng ảnh).
4. Khi gửi, hệ thống tự sinh **mã ticket** dạng `UBM-TKT-YYMMDD-XXXXXX` và
   ngày yêu cầu.
5. Backend chạy nền:
   - Sinh PDF phiếu hỗ trợ (font Be Vietnam Pro, logo + tên công ty).
   - Đồng bộ PDF lên Google Drive.
   - Gửi thông báo realtime vào nhóm Telegram ticket chưa xử lý.
   - Gọi AI phân tích và trả hướng xử lý vào **Hộp thư** của nhân viên.
6. Admin/BOT xử lý xong → PDF được đẩy sang thư mục **Ticker Đã Xử Lý**, kết
   quả được ghi vào Hộp thư và báo realtime vào nhóm Telegram ticket đã xử lý.

## 2. Ràng buộc chống spam

- Sau khi tạo ticket, nhân viên bị khóa gửi ticket mới trong **30 phút**
  (`EMPLOYEE_TICKET_COOLDOWN_MINUTES`, mặc định `30`).
- Nếu ticket mới nhất đã **RESOLVED** hoặc **REJECTED**, nhân viên được tạo
  ticket mới ngay, không cần chờ.
- Ticket quá 30 phút vẫn chưa xử lý cũng được phép tạo ticket mới.

## 3. Cấu trúc Google Drive

Thư mục gốc mặc định:
`1GSPFkD5LB0LxEb9leqRA1truiWL4IMtQ`
(folder **06. AI XỬ LÝ YÊU CẦU - TICKER** trên Drive của `umbomilk@gmail.com`)

> ID Google Drive **phân biệt chữ HOA/thường** — đuôi phải là `...WL4IMtQ`
> (chữ **M** hoa), không phải `...WL4ImtQ`.

```
<ROOT>/
├── Ticker Chưa Xử Lý/
│   └── <Chi nhánh>/
│       └── <YYYY-MM-DD>/
│           └── <Tên nhân viên> + <MÃ NV>/
│               └── UBM-TKT-YYMMDD-XXXXXX.pdf
└── Ticker Đã Xử Lý/
    └── <Chi nhánh>/
        └── <YYYY-MM-DD>/
            └── <Tên nhân viên> + <MÃ NV>/
                └── UBM-TKT-YYMMDD-XXXXXX_DA_XU_LY.pdf
```

> **Quan trọng:** thư mục gốc phải được chia sẻ quyền **Editor** cho tài khoản
> dịch vụ Google (`GOOGLE_SERVICE_ACCOUNT_EMAIL`) hoặc cấu hình
> `GOOGLE_DRIVE_UPLOAD_WEBHOOK_URL` / OAuth2. Nếu tài khoản dịch vụ không có
> quyền, PDF vẫn được tạo và lưu local nhưng không đẩy được lên Drive.

## 4. Biến môi trường

| Biến | Mặc định | Mô tả |
|---|---|---|
| `SUPPORT_TICKET_DRIVE_ROOT_ID` | `1GSPFkD5LB0LxEb9leqRA1truiWL4IMtQ` | Thư mục gốc chứa 2 folder ticket (folder **06. AI XỬ LÝ YÊU CẦU - TICKER**) |
| `SUPPORT_TICKET_PENDING_GROUP_ID` | `-1005791154979` | Nhóm Telegram ticket chưa xử lý |
| `SUPPORT_TICKET_RESOLVED_GROUP_ID` | `-1005776072232` | Nhóm Telegram ticket đã xử lý |
| `EMPLOYEE_TICKET_COOLDOWN_MINUTES` | `30` | Thời gian khóa gửi ticket mới |
| `EMPLOYEE_TICKET_ATTACHMENT_DIR` | `data/employee-support-tickets` | Nơi lưu ảnh + PDF local |
| `EMPLOYEE_TICKET_JSON_LIMIT` | `80mb` | Trần JSON cho request gửi 5 ảnh |
| `SUPPORT_AI_API_KEY` | — | Khóa Gemini free (ưu tiên cao nhất cho UmBoMilk_AI) |
| `SUPPORT_AI_BASE_URL` | `https://generativelanguage.googleapis.com/v1beta/openai` | Endpoint OpenAI-compatible của Gemini |
| `SUPPORT_AI_MODEL` | `gemini-4-hydrogen` | Model chẩn đoán ticket (hỗ trợ đọc ảnh) |
| `SUPPORT_OPS_AI_MODEL` | `gemini-3.5-flash-lite` | Model chat vận hành nhanh (tùy chọn) |
| `SUPPORT_AI_REASONING_EFFORT` | `low` | Mức suy luận gửi kèm khi dùng Gemini |
| `EMPLOYEE_TICKET_AI_MODEL` | `gemini-3.5-flash-lite` | Model nhanh chuyên cho ticket (đọc ảnh, trả Hộp thư trong vài giây) |
| `SUPPORT_AI_TIMEOUT_MS` | `70000` | Thời gian chờ tối đa mỗi lượt gọi AI (mili-giây) |
| `GEMINI_API_KEY` / `GOOGLE_AI_API_KEY` | — | Có thể dùng thay `SUPPORT_AI_API_KEY`; hệ thống tự nhận diện Gemini |

Thứ tự ưu tiên khóa AI: `SUPPORT_AI_API_KEY` → `OPENAI_API_KEY` → `GEMINI_API_KEY`
→ `GOOGLE_AI_API_KEY`. Nếu key bắt đầu bằng `AIza` hoặc `AQ.` và không đặt
`SUPPORT_AI_BASE_URL`, hệ thống tự chuyển sang endpoint Gemini.

Khi chưa cấu hình AI, Hộp thư vẫn có tin xác nhận tiếp nhận và nhân viên vẫn
theo dõi được kết quả xử lý từ Admin/BOT.

Dùng chung bot token với hệ thống hỗ trợ:
`SUPPORT_TELEGRAM_BOT_TOKEN` hoặc `TELEGRAM_BOT_TOKEN`.

## 5. Xử lý ticket từ Telegram

Bot lắng nghe lệnh trong 2 nhóm ticket đã cấu hình:

```
/xuly UBM-TKT-YYMMDD-XXXXXX Nội dung kết quả xử lý
```

Hoặc **reply** vào tin thông báo ticket rồi gõ:

```
/xuly Nội dung kết quả xử lý
```

Hệ thống sẽ cập nhật trạng thái, ghi kết quả vào Hộp thư nhân viên, chuyển PDF
sang thư mục **Ticker Đã Xử Lý** và báo nhóm Telegram ticket đã xử lý.

## 6. API chính

Nhân viên:

- `GET /me/support-tickets/config` – danh mục lỗi + cấu hình
- `GET /me/support-tickets/cooldown` – trạng thái chờ 30 phút
- `GET /me/support-tickets` – danh sách ticket của tôi
- `POST /me/support-tickets` – tạo ticket
- `GET /me/support-tickets/:id` – chi tiết + Hộp thư
- `GET /me/support-tickets/:id/pdf` – tải PDF

Quản trị (`ADMIN`, `DIRECTOR`, `HR`, `IT`):

- `GET /support/employee-tickets?status=&limit=`
- `GET /support/employee-tickets/:id`
- `POST /support/employee-tickets/:id/messages` – phản hồi thêm vào Hộp thư
- `POST /support/employee-tickets/:id/resolve` – xác nhận đã xử lý
- `GET /support/employee-tickets/:id/attachments/:fileName`
- `GET /support/employee-tickets/:id/pdf`
