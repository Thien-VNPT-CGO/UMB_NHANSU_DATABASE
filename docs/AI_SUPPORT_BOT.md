# AI giám sát sự cố qua Telegram

Tính năng cho phép nhân viên báo lỗi trực tiếp cho bot Telegram (kèm ảnh chụp màn hình). Bot xác minh danh tính, dùng AI đọc ảnh + đối chiếu chẩn đoán hệ thống, tạo ticket rồi gửi Admin duyệt. Khi Admin duyệt, hệ thống tạo **nhánh + Pull Request GitHub** chứa báo cáo và hướng sửa. Admin review/bổ sung code rồi merge vào nhánh `vps` để autodeploy.

> AI **không tự sửa code production** và **không tự deploy**. Quyền quyết định cuối cùng luôn ở Admin.

## 1. Luồng hoạt động

```
Người dùng Telegram
   │  (text + ảnh chụp lỗi)
   ▼
Bot Telegram  ──►  Xác minh danh tính
   │                 • Nhân viên: Mã NV + SĐT
   │                 • Admin/HR/Kế toán/Giám đốc: chọn chức vụ (+ mã truy cập)
   ▼
Hội thoại AI (GPT-4o, đọc ảnh)
   │  + chẩn đoán hệ thống (health, cảnh báo, lỗi 5xx gần đây)
   ▼
Ticket  ──►  Admin nhận thông báo Telegram
   │            [✅ Duyệt tạo PR] [❌ Từ chối] [👁 Xem chi tiết]
   ▼
Duyệt  ──►  Tạo nhánh incident/<ticket> + PR (draft) trên GitHub
   ▼
Admin review PR, bổ sung code nếu cần, merge vào nhánh `vps`
   ▼
Autodeploy VPS (deploy/autodeploy) triển khai bản sửa
```

## 2. Cấu hình

Thêm vào `apps/backend/.env` (VPS: sửa file này rồi `docker compose up -d`):

```env
# --- Telegram bot ---
SUPPORT_TELEGRAM_BOT_TOKEN=123456789:AA...
TELEGRAM_WEBHOOK_SECRET=chuoi-bi-mat-ngau-nhien
SUPPORT_PUBLIC_WEBHOOK_URL=https://umbomilk-nhansu-diemdanh.duckdns.org/api/telegram/webhook
SUPPORT_ADMIN_CHAT_IDS=123456789,987654321

# --- Chạy bot trong nhóm Telegram (chat ID nhóm, cách nhau dấu phẩy) ---
# SUPPORT_SUPPORT_GROUP_IDS=-1001234567890
# User ID Telegram của Admin được bấm Duyệt/Từ chối khi dùng trong nhóm:
# SUPPORT_ADMIN_USER_IDS=123456789,987654321
# Nhóm Nội bộ: chỉ Admin/HR/Kế toán/Giám đốc, bắt buộc chọn chức vụ + PIN:
# SUPPORT_INTERNAL_GROUP_IDS=-1001234567890
# Nhóm Nội bộ xử lý tự động, không chờ Admin duyệt (mặc định bật):
# SUPPORT_INTERNAL_AUTO_PROCESS=1

# --- AI (OpenAI-compatible, cần model đọc ảnh) ---
OPENAI_API_KEY=sk-...
OPENAI_MODEL=gpt-4o
# OPENAI_BASE_URL=https://api.openai.com/v1

# --- PIN nội bộ theo chức vụ (đã có mặc định trong code) ---
# Admin 999999 · HR 393939 · Kế toán 686868 · Giám đốc 898989
# Chỉ đặt các biến dưới đây nếu muốn đổi PIN mà không sửa code:
# SUPPORT_ACCESS_CODE_ADMIN=
# SUPPORT_ACCESS_CODE_HR=
# SUPPORT_ACCESS_CODE_FINANCE=
# SUPPORT_ACCESS_CODE_DIRECTOR=
# SUPPORT_PRIVILEGED_ACCESS_CODE=   # mã chung dự phòng (legacy)

# --- GitHub tạo PR sau khi Admin duyệt ---
GITHUB_TOKEN=ghp_...
GITHUB_REPO=owner/repo
GITHUB_BASE_BRANCH=vps
SUPPORT_GITHUB_AUTO_PR=1

# --- Nơi lưu ảnh (Docker đã mount ./data -> /app/data) ---
SUPPORT_ATTACHMENT_DIR=/app/data/support-attachments
```

### Lấy `SUPPORT_ADMIN_CHAT_IDS`

1. Mở Telegram, chat với bot (do Admin tạo qua `@BotFather`).
2. Gửi `/start`, sau đó mở:
   `https://api.telegram.org/bot<TOKEN>/getUpdates`
3. Tìm `message.chat.id` của Admin và điền vào `SUPPORT_ADMIN_CHAT_IDS`.

### Dùng bot trong nhóm Telegram

Bot có thể nhận yêu cầu trực tiếp trong một nhóm/siêu nhóm thay vì chat riêng:

1. **Tắt privacy mode** (bắt buộc): mở `@BotFather` → `/setprivacy` → chọn bot → **Disable**.
   Nếu để `Enable`, bot trong nhóm chỉ thấy lệnh `/...`, không thấy mô tả lỗi hay ảnh chụp.
2. Thêm bot vào nhóm, rồi gõ `/id` trong nhóm. Bot trả về **Chat ID** (dạng `-100...`) và **User ID** của bạn.
3. Điền vào `.env`:
   ```env
   SUPPORT_SUPPORT_GROUP_IDS=-1001234567890
   SUPPORT_ADMIN_USER_IDS=111111111,222222222
   # Nhóm chỉ dành cho nhân viên cửa hàng (không có Admin/HR/Kế toán/Giám đốc):
   SUPPORT_EMPLOYEE_GROUP_IDS=-1001234567890
   ```
   - `SUPPORT_SUPPORT_GROUP_IDS`: các nhóm được phép nhận yêu cầu hỗ trợ (bot trả lời mọi tin nhắn trong các nhóm này).
   - `SUPPORT_ADMIN_USER_IDS`: User ID Telegram của người được bấm **Duyệt/Từ chối** trong nhóm.
   - Nhóm chỉ nằm trong `SUPPORT_ADMIN_CHAT_IDS` (không nằm trong `SUPPORT_SUPPORT_GROUP_IDS`) được coi là nhóm điều hành: bot chỉ trả lời khi có lệnh `/...`, khi được `@mention` hoặc reply vào tin của bot.
4. Nếu vừa tắt privacy mode sau khi bot đã ở trong nhóm, hãy **xóa bot khỏi nhóm rồi thêm lại** để Telegram áp dụng.
5. Khởi động lại backend.

Lưu ý khi chạy trong nhóm:
- Mỗi thành viên có phiên hội thoại riêng (khóa theo `chat ID + user ID`), không ghi đè nhau.
- Nội dung, ảnh và SĐT có thể hiện trước thành viên khác. Bot sẽ cảnh báo và khuyến nghị nhắn riêng nếu cần bảo mật.
- Chỉ Chat ID nhóm nằm trong danh sách mới được bot phản hồi; nhóm lạ bot im lặng.
- Nếu muốn tách nhóm Admin duyệt riêng: đặt Chat ID nhóm đó vào `SUPPORT_ADMIN_CHAT_IDS` và User ID Admin vào `SUPPORT_ADMIN_USER_IDS`.

### Nhóm nhân viên cửa hàng (chỉ vai trò nhân viên)

Các nhóm dành cho nhân viên tại cửa hàng chỉ hiển thị **một vai trò nhân viên**, không có Admin/HR/Kế toán/Giám đốc:

```env
SUPPORT_EMPLOYEE_GROUP_IDS=-1005791154979,-1005776072232,-1005764828983
```

- Bỏ trống biến này thì mặc định dùng toàn bộ `SUPPORT_SUPPORT_GROUP_IDS`.
- Nút bắt đầu hiển thị theo tên nhóm, ví dụ nhóm `Ủm Bò Milk AI - 130` sẽ có nút **👤 Nhân viên - 130**.
- Nhân viên xác minh bằng **Mã NV + SĐT** như bình thường.
- Nếu ai đó bấm nút chức vụ cũ hoặc đang có phiên xác minh chức vụ dở dang, bot sẽ chặn và đưa về luồng nhân viên.
- Nhóm Nội bộ (`SUPPORT_INTERNAL_GROUP_IDS`) vẫn giữ nguyên luồng chức vụ + PIN.

### Nhóm Nội bộ (chỉ Admin/HR/Kế toán/Giám đốc)

Đặt Chat ID nhóm vào `SUPPORT_INTERNAL_GROUP_IDS`:

```env
SUPPORT_INTERNAL_GROUP_IDS=-1005636670982
```

Trong nhóm này bot hoạt động khác nhóm hỗ trợ thường:

- Màn hình chào chỉ có nút **Bắt đầu xác minh nội bộ**, không có lựa chọn nhân viên.
- Người dùng chọn chức vụ rồi nhập **mã PIN** tương ứng.
- PIN mặc định: **Admin `999999`**, **HR `393939`**, **Kế toán `686868`**, **Giám đốc `898989`**.
- Sau khi nhập đúng PIN, bot **xóa ngay tin nhắn chứa PIN** (và tin hướng dẫn/cảnh báo sai) khỏi khung chat. Trong nhóm, bot cần quyền **Delete messages**; trong chat riêng bot luôn xóa được tin nhắn người dùng gửi tới.
- Sau khi xác minh, bot hiển thị **“Bạn có yêu cầu gì?”** kèm ví dụ. Người dùng gõ yêu cầu bằng tiếng Việt, bot **tự xử lý ngay** — không cần Admin bấm duyệt.
- Có thể đổi PIN bằng `SUPPORT_ACCESS_CODE_ADMIN`, `SUPPORT_ACCESS_CODE_HR`, `SUPPORT_ACCESS_CODE_FINANCE`, `SUPPORT_ACCESS_CODE_DIRECTOR`.
- Nhân viên thường bấm "nhân viên" hoặc gửi nội dung khi chưa xác minh sẽ bị từ chối và được hướng dẫn sang nhóm hỗ trợ chung.

#### Xử lý tự động + lịch sử đối chiếu

- Mọi yêu cầu trong nhóm Nội bộ được xử lý tự động, **không chờ Admin duyệt**:
  - Yêu cầu vận hành (tra cứu ứng viên, điểm AI, lịch PV, đặt lịch PV...) do trợ lý AI thực thi ngay.
  - Báo lỗi phần mềm: ticket được tạo rồi **tự động duyệt**; nếu cấu hình GitHub thì tạo luôn nhánh + PR như luồng duyệt thủ công.
- Đặt `SUPPORT_INTERNAL_AUTO_PROCESS=0` để tắt tự xử lý và quay lại luồng chờ Admin duyệt.
- Mỗi yêu cầu đều được ghi vào bảng **`support_audit_log`**: ai gửi (tên + chức vụ + Telegram user ID), nội dung yêu cầu, thời điểm, kết quả và mã ticket (nếu có).
- Xem lại ngay trong nhóm bằng **`/lichsu`** (10 yêu cầu gần nhất), hoặc API `GET /support/audit?limit=100&chatId=-1005636670982`.
- Admin vẫn nhận tin **FYI** khi ticket được tự xử lý, nhưng không có nút Duyệt/Từ chối.

#### Cú pháp gửi yêu cầu xử lý

Sau khi xác minh PIN, gõ trực tiếp bằng tiếng Việt (hoặc dùng `/hoi <yêu cầu>` nếu bot chưa nhận ra):

| Mục đích | Ví dụ cú pháp |
| --- | --- |
| Tuyển dụng: đếm / lọc ứng viên | `Bao nhiêu ứng viên đăng ký hôm nay có điểm 10/14?` |
| Tuyển dụng: xem chi tiết / lịch PV | `Xem chi tiết UV Nguyễn Văn A`, `Lịch phỏng vấn ngày 10/12` |
| Tuyển dụng: đặt lịch phỏng vấn | `Đặt lịch PV cho UV A ngày 10/12/2026 lúc 14h00` |
| Hồ sơ nhân sự | `Danh sách nhân viên thử việc chi nhánh CN130`, `Chi tiết NV UBM_NV000123` |
| Chấm công | `Hôm nay ai đi trễ?`, `Phiếu bù công tháng 12`, `Bảng công ngày 4/12` |
| Lịch làm việc / nghỉ phép | `Lịch làm việc tuần này chi nhánh CN130`, `Phiếu nghỉ chờ duyệt` |
| Lương / kế toán | `Tổng lương tháng 11 đã tính chưa?`, `Phiếu lương tháng 11 chi nhánh CN130` |
| Vi phạm / quy định | `Phiếu vi phạm tháng 11`, `Mức phạt đi trễ quy định thế nào?` |
| Tổng quan điều hành | `Tình hình nhân sự và lương tháng này?` |
| Trạng thái hệ thống | `Phiên bản hệ thống và model AI đang dùng?` |
| Báo lỗi phần mềm | `/baoloi` rồi mô tả lỗi + gửi ảnh |
| Xem lịch sử yêu cầu | `/lichsu` |

**Phân quyền theo chức vụ** (ma trận `OPS_DOMAIN_ROLES` trong `ops-assistant.ts`, kiểm tra ở executor — không tin lời model):

| Chức vụ | Phân hệ được hỏi |
| --- | --- |
| **Admin** | Toàn bộ: tuyển dụng, hồ sơ, chấm công, lịch, lương/kế toán, vi phạm, quy định, tổng quan, trạng thái hệ thống |
| **HR** | Tuyển dụng, hồ sơ nhân sự, chấm công, lịch làm việc/nghỉ phép, vi phạm, quy định công ty |
| **Kế toán** | Lương, phiếu lương, bảng công kế toán, cấu hình lương, quy định công ty |
| **Giám đốc** | HR + Kế toán + tổng quan điều hành (trừ trạng thái hệ thống) |

- Tool gửi cho model được **lọc theo chức vụ** (`getOpsToolsForRole`); nếu model tự gọi tool ngoài quyền, executor vẫn chặn và trả lỗi “không có quyền tra cứu”.
- Thay đổi dữ liệu (đặt lịch, duyệt phiếu) chỉ Admin/HR; Kế toán và Giám đốc chỉ đọc.
- Muốn bổ sung phân hệ/công cụ mới: thêm tool vào `OPS_TOOLS`, khai báo domain trong `OPS_TOOL_DOMAINS`, rồi gán chức vụ trong `OPS_DOMAIN_ROLES`. Người dùng chỉ cần gõ yêu cầu tự nhiên; model sẽ tự chọn tool.


#### Duyệt phiếu bù công ngay trong nhóm

- Khi nhân viên gửi phiếu **bù công / quên check-in / quên check-out / lỗi GPS**, bot gửi vào nhóm Nội bộ một thẻ đầy đủ trường: nhân viên, mã NV, chi nhánh, ngày sự cố, ca làm, số phút đề nghị, điểm trừ, lý do, mã phiếu, thời gian tạo.
- Nếu phiếu có **ảnh bằng chứng**, bot gửi kèm ảnh (đọc từ dữ liệu inline, đĩa hoặc Google Drive).
- Admin / HR / Kế toán / Giám đốc bấm **✅ Duyệt** hoặc **❌ Từ chối**, sau đó nhập **PIN của chức vụ**. Bot tự nhận đúng chức vụ theo PIN, không cần chọn trước.
- Bot xóa ngay tin nhắn chứa PIN, thay thẻ phiếu bằng thẻ kết quả (bỏ nút) và phát realtime để cổng nhân viên/bảng công cập nhật ngay.
- Sai PIN 3 lần: bot khóa phiên duyệt, phiếu vẫn ở trạng thái chờ và có thể bấm lại nút trên thẻ.
- Nếu chưa cấu hình `SUPPORT_INTERNAL_GROUP_IDS`, bot dùng nhóm mặc định `-1005636670982`.

#### Phiếu lương tự duyệt khi Kế toán gửi

- Khi Kế toán bấm **Kế toán ký lập** (hoặc phát hành phiếu còn thiếu chữ ký Giám đốc), hệ thống tự gắn **chữ ký mẫu Giám đốc** — không cần Giám đốc thao tác hay nhập PIN.
- Bot gửi một thẻ tóm tắt kỳ lương (số phiếu, số phiếu tự ký, tổng thực lãnh) vào nhóm Nội bộ. Nhiều lần ký/phát hành liên tiếp được gộp trong 4 giây để không spam.
- Cấu hình chữ ký mẫu tại **Cổng Kế toán → Chữ ký mẫu** (mục Giám đốc). Nếu chưa có ảnh mẫu, hệ thống vẫn gắn chữ ký tên để không chặn luồng phát hành.

#### Trợ lý nghiệp vụ: hỏi đáp toàn hệ thống theo quyền

Sau khi xác minh PIN, **Admin / HR / Kế toán / Giám đốc** có thể hỏi trợ lý AI ngay trong nhóm Nội bộ bằng ngôn ngữ tự nhiên. Mỗi chức vụ chỉ nhận đúng phân hệ của mình (xem bảng phân quyền phía trên):

- **Admin** hỏi được mọi nghiệp vụ: tuyển dụng, hồ sơ, chấm công, lịch/nghỉ phép, lương, vi phạm, quy định, tổng quan và trạng thái hệ thống.
- **HR** hỏi nghiệp vụ nhân sự: ứng viên/phỏng vấn, hồ sơ nhân viên, bảng công/điều chỉnh công, lịch làm việc/nghỉ phép, vi phạm/quy chế, quy định công ty.
- **Kế toán** hỏi nghiệp vụ kế toán: đợt lương, quy trình kỳ lương, phiếu lương, bảng công kế toán, cấu hình lương, quy định công ty.
- **Giám đốc** hỏi được HR + Kế toán + tổng quan điều hành.

Ví dụ:

- *“Bao nhiêu ứng viên mới đăng ký ngày 4/12 có điểm 10/14?”* — Tuyển dụng.
- *“Danh sách nhân viên thử việc chi nhánh CN130”* — Hồ sơ nhân sự.
- *“Hôm nay ai đi trễ?”*, *“Phiếu bù công tháng 12 còn chờ duyệt”* — Chấm công.
- *“Lịch làm việc tuần này chi nhánh CN130”*, *“Phiếu nghỉ chờ duyệt”* — Lịch/nghỉ phép.
- *“Tổng lương tháng 11 đã tính chưa?”*, *“Phiếu lương tháng 11 chi nhánh CN130”* — Lương/kế toán.
- *“Phiếu vi phạm tháng 11”*, *“Mức phạt đi trễ quy định thế nào?”* — Vi phạm/quy định.

Quy tắc:

- Bot dùng **tool calling** tra cứu dữ liệu thật, không bịa số. Tool gửi cho model được lọc theo chức vụ; executor kiểm tra lại quyền nên model không thể vượt phạm vi.
- **Đặt lịch phỏng vấn** chỉ **HR / Admin** được ghi; Kế toán và Giám đốc chỉ đọc. Khi thiếu quyền, bot hướng dẫn nhờ đúng bộ phận.
- Tin nhắn báo lỗi phần mềm vẫn đi luồng ticket như cũ. Dùng `/baoloi` để chuyển hẳn sang báo lỗi, `/hoi <câu hỏi>` để buộc hỏi trợ lý.
- Bot chỉ nhận câu hỏi nghiệp vụ khi tin nhắn được reply/@mention hoặc có từ khóa liên quan (ứng viên, nhân viên, chấm công, lịch, lương, vi phạm…), tránh chen ngang hội thoại thường.
- Cần cấu hình `OPENAI_API_KEY` + model hỗ trợ function calling (mặc định `gpt-4o`). Nếu proxy không hỗ trợ tools, bot vẫn trả lời nhưng không truy cập được dữ liệu.

**Kiểm tra nhanh sau khi deploy:**

1. Trong nhóm Nội bộ gõ `/start` → bấm **Xác minh nội bộ** → chọn chức vụ → nhập PIN.
2. Gõ thử: `Bao nhiêu ứng viên đăng ký hôm nay có điểm 10/14?` — bot trả lời ngay, không chờ duyệt.
3. Gõ `/lichsu` — thấy đúng dòng vừa ghi (người hỏi, nội dung, thời gian, kết quả).
4. Mở Admin web → **Sự cố hỗ trợ** → bảng **Lịch sử yêu cầu xử lý tự động** để đối chiếu.
5. Báo lỗi thử bằng `/baoloi` → mô tả lỗi → `/gui`; bot phải trả thẻ **⚡ ĐÃ XỬ LÝ TỰ ĐỘNG** và ghi thêm một dòng lịch sử loại `TICKET_AUTO_PROCESS`.

**Khi AI hết credits / mất kết nối:** các câu hỏi đơn giản vẫn được trả lời từ dữ liệu thật (đếm/liệt kê ứng viên, lịch phỏng vấn theo ngày, xem chi tiết ứng viên) và có ghi chú “Trả lời nhanh từ dữ liệu hệ thống”. Câu phức tạp hoặc đặt lịch sẽ báo Admin kiểm tra credits/cấu hình. Nạp thêm tại `platform.openai.com → Billing`, hoặc đổi sang key/proxy khác bằng `SUPPORT_AI_API_KEY` + `SUPPORT_AI_BASE_URL` + `SUPPORT_AI_MODEL`.

**Phương án miễn phí — Google Gemini free tier** (hỗ trợ tool calling, đọc ảnh chụp màn hình, JSON output):

```env
SUPPORT_AI_API_KEY=AIza...                     # https://aistudio.google.com/apikey
SUPPORT_AI_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai
SUPPORT_AI_MODEL=gemini-4-hydrogen             # chẩn đoán sự cố + đọc ảnh
SUPPORT_OPS_AI_MODEL=gemini-3.5-flash-lite     # chat vận hành cho phản hồi nhanh
SUPPORT_AI_REASONING_EFFORT=low                # giảm thinking, phản hồi nhanh
```

- `SUPPORT_OPS_AI_MODEL` là tuỳ chọn: nếu bỏ trống, trợ lý vận hành dùng chung `SUPPORT_AI_MODEL`. Đo thực tế trên VPS: `gemini-3.5-flash-lite` gọi tool ~3s (Hydrogen ~29s lần đầu), nên tách ra để chat không bị chờ lâu.

**Cảnh báo khi AI hết hạn mức / quá tải:** khi LLM lỗi (quota, 429, 503, timeout, thiếu key), bot gửi cảnh báo vào nhóm để Admin cung cấp API key mới:

```env
SUPPORT_AI_ALERT_CHAT_ID=-1005636670982       # mặc định: nhóm Nội bộ
SUPPORT_AI_ALERT_COOLDOWN_MINUTES=30          # chống spam (tối thiểu 5 phút)
```

- Cảnh báo ghi rõ nguồn (`/hoi` hay `/baoloi`), loại lỗi, model đang dùng, thời điểm và nội dung lỗi; **không in API key**.
- Chống spam theo từng loại lỗi: tối đa 1 tin / 30 phút. Trong lúc chờ key mới, câu hỏi đơn giản vẫn được trả lời bằng dữ liệu thật.

- Có thể chỉ đặt `GEMINI_API_KEY`; hệ thống tự nhận diện key `AIza…` và dùng base URL + model Gemini mặc định.
- Bản free tier dùng nội dung gửi lên để cải thiện sản phẩm — nếu cần kín dữ liệu ứng viên thì chuyển sang bản trả phí (Gemini 4 Hydrogen ~$1.50/1M token input).
- Các nhà cung cấp OpenAI-compatible khác dùng cùng 3 biến (`SUPPORT_AI_BASE_URL` + `SUPPORT_AI_MODEL` + key), ví dụ Groq `https://api.groq.com/openai/v1` với `openai/gpt-oss-120b`.

### Kênh thông báo vận hành nhân sự (realtime)

Nhóm `-1005948491887` là **nhóm nhận tin**, không phải nhóm hỗ trợ sự cố. Bot tự gửi thông báo realtime khi hệ thống phát sinh:

```env
SUPPORT_HR_FEED_CHAT_ID=-1005948491887
SUPPORT_HR_FEED_ENABLED=1
```

- Phiếu **đổi ca / nhường ca** (tạo, nhận hỗ trợ, phản hồi, duyệt/từ chối).
- **Đăng ký lịch OFF** tuần và lịch OFF của nhân viên thử việc.
- **Điểm danh** vào ca / ra ca.
- **Phiếu quên check-in / check-out**, bổ sung công, lỗi GPS.
- **Ứng viên mới** (kể cả hồ sơ tự lên từ Google Form).
- **Lịch phỏng vấn** mới, nhắc trước giờ PV, ứng viên vắng PV.
- **Nhân viên bắt đầu / kết thúc thử việc** (chuyển chính thức).
- **Lịch làm việc được phát hành** theo chi nhánh/tuần.

Mỗi thẻ trong nhóm được trình bày theo cùng một bố cục để đọc nhanh trên điện thoại:

```
🤖 UBM HR · Thông báo vận hành
━━━━━━━━━━━━━━━
🔁 Tiêu đề thẻ
<blockquote>
👤 Nhãn: Giá trị
🕘 Ca / ngày / chi nhánh
📌 Trạng thái
🆔 Mã phiếu
</blockquote>
🕒 Thời điểm · Nhóm sự kiện
```

Riêng phiếu đổi ca / nhường ca luôn ghi rõ **ai gửi – ai nhận – ca nào – ngày nào – chi nhánh nào – trạng thái – mã phiếu**, không còn câu tóm tắt chung chung.

Lưu ý:

- Chỉ cần bot là thành viên nhóm; không cần bật privacy mode hay thêm nhóm này vào `SUPPORT_SUPPORT_GROUP_IDS`.
- Tin nhắn được giãn cách ~3 giây/tin để tránh giới hạn 20 tin/phút của Telegram; sự kiện dồn dập sẽ vào hàng đợi.
- Đặt `SUPPORT_HR_FEED_ENABLED=0` để tạm tắt kênh mà không cần xóa cấu hình.
- Kiểm tra kết nối: `POST /api/support/hr-feed/test` (Admin/Giám đốc) hoặc xem `GET /api/support/status` mục `hrFeed`.

Lệnh trong nhóm thông báo:

| Lệnh | Tác dụng |
| --- | --- |
| `/start` | Mở lại thẻ giới thiệu kênh |
| `/kenh` hoặc `/trangthai` | Xem trạng thái realtime: đã gửi, lỗi, hàng đợi, tin gần nhất |
| `/help` | Hướng dẫn kênh thông báo |
| `/id` | Lấy Chat ID nhóm & User ID |

Bot **không trả lời tin nhắn thường** trong nhóm này để tránh nhiễu; chỉ phản hồi lệnh và khi được reply/mention.

### Giao diện tin nhắn

Toàn bộ bot dùng chung bộ dựng giao diện `services/support/support-ui.ts`:

- Dòng thương hiệu `🤖 UBM SUPPORT · AI 24/7`.
- Tiêu đề in hoa, mô tả trong khối `blockquote`.
- Thanh tiến trình `▰▰▱ 2/3` cho các bước xác minh.
- Nhãn trạng thái màu 🟢 🟡 🔴 🔵 và ghi chú 💡 cuối tin.
- Nút bấm thống nhất: `👤 Nhân viên`, `🛡 Xác minh nội bộ`, `📨 Gửi Admin`, `🔄 Làm mới`, `🧪 Gửi tin thử`.

### Đăng ký webhook

Sau khi deploy backend:

```bash
curl -X POST https://umbomilk-nhansu-diemdanh.duckdns.org/api/support/telegram/set-webhook \
  -H "Authorization: Bearer <ADMIN_TOKEN>"
```

Hoặc đăng nhập web Admin → tab **Sự cố & AI** → **Set webhook**.

Kiểm tra:

```bash
curl "https://api.telegram.org/bot<TOKEN>/getWebhookInfo"
```

### Phân quyền GitHub

Token cần quyền `repo` (fine-grained: `Contents: read/write`, `Pull requests: read/write`) trên repository đích. Bot chỉ:
- đọc SHA nhánh `vps`;
- tạo nhánh `incident/<ticket>`;
- ghi 1 file `docs/incidents/<ticket>.md`;
- mở PR draft vào `vps`.

Không push trực tiếp vào `vps`, không merge, không deploy.

## 3. Xác minh danh tính

| Đối tượng | Yêu cầu | Ghi chú |
|---|---|---|
| Nhân viên | Mã NV + SĐT đã đăng ký | Khớp 9 số cuối; chỉ gắn ticket với đúng nhân viên đó |
| Admin / HR / Kế toán / Giám đốc | Chọn chức vụ | Nếu đặt `SUPPORT_PRIVILEGED_ACCESS_CODE` thì phải nhập mã |
| Admin duyệt | User ID trong `SUPPORT_ADMIN_USER_IDS` hoặc đã xác minh chức vụ Admin/Director | Trong nhóm bắt buộc đặt `SUPPORT_ADMIN_USER_IDS` |

Bot từ chối:
- nhân viên đã nghỉ việc (`TERMINATED`);
- SĐT không khớp Mã NV;
- quá 3 lần xác minh sai.

## 4. Dữ liệu lưu

Ba bảng PostgreSQL riêng (tự tạo khi khởi động), không ảnh hưởng PostgresStore/đồng bộ Sheet:

- `support_tickets` — ticket + hội thoại + chẩn đoán AI + trạng thái + link PR.
- `support_sessions` — trạng thái hội thoại Telegram theo chat/nhóm.
- `support_audit_log` — lịch sử yêu cầu xử lý tự động (ai hỏi, hỏi gì, kết quả, mã ticket).

Kết nối DB dùng **`SUPPORT_DATABASE_URL`** (ví dụ `postgresql://ubm:matkhau@postgres:5432/ubm_hr`). Không đặt `DATABASE_URL` chỉ để lưu ticket, vì biến đó sẽ chuyển toàn bộ ứng dụng sang PostgreSQL thay vì Google Sheets.

Ảnh lưu tại `SUPPORT_ATTACHMENT_DIR/<ticket>/`. Không lưu base64 trong DB.

Nếu chưa cấu hình `SUPPORT_DATABASE_URL` (và `DATABASE_URL`/`PGHOST` cũng trống), ticket lưu tạm trong RAM (mất khi restart) — chỉ dùng dev.

## 5. API quản trị

Tất cả yêu cầu Bearer token Admin/Director/IT (trừ webhook):

| Method | Đường dẫn | Mô tả |
|---|---|---|
| POST | `/telegram/webhook` | Telegram gọi vào (Nginx: `/api/telegram/webhook`) |
| GET | `/support/status` | Trạng thái cấu hình + số lượng ticket |
| GET | `/support/tickets?status=&limit=` | Danh sách ticket |
| GET | `/support/tickets/:id` | Chi tiết ticket |
| GET | `/support/audit?chatId=&action=&limit=` | Lịch sử yêu cầu xử lý tự động |
| POST | `/support/tickets/:id/approve` | Duyệt + tạo PR (`{ note }`) |
| POST | `/support/tickets/:id/reject` | Từ chối (`{ reason }`) |
| GET | `/support/attachments/:ticketId/:fileName` | Tải ảnh (có kiểm tra quyền) |
| POST | `/support/telegram/set-webhook` | Đăng ký webhook |
| POST | `/support/telegram/test` | Gửi tin test tới Admin |

## 6. Lệnh bot

| Lệnh | Tác dụng |
|---|---|
| `/start` | Bắt đầu / chọn vai trò |
| `/hoi <yêu cầu>` | Gửi yêu cầu xử lý tự động (nhóm Nội bộ) |
| `/yeucau <yêu cầu>` | Cách gọi khác của `/hoi` |
| `/baoloi` | Chuyển sang báo lỗi phần mềm |
| `/gui` | Gửi ngay khi đã mô tả đủ |
| `/lichsu` | Xem lịch sử yêu cầu đã xử lý (nhóm Nội bộ) |
| `/trangthai` | Xem trạng thái ticket gần nhất |
| `/huy` | Hủy phiên hiện tại |
| `/help` | Hướng dẫn |
| `/id` | Lấy Chat ID nhóm + User ID Telegram (dùng để cấu hình) |

## 7. Bảo mật & giới hạn

- Không gửi mật khẩu/PIN/token/CCCD qua chat; bot nhắc người dùng không gửi.
- System prompt cấm AI tiết lộ khóa, dữ liệu nhân viên khác, hoặc bịa số liệu.
- Bộ đệm lỗi 5xx được lọc token/key trước khi đưa vào ngữ cảnh AI.
- Webhook kiểm tra header `X-Telegram-Bot-Api-Secret-Token` nếu đặt `TELEGRAM_WEBHOOK_SECRET`.
- Ảnh tối đa 6 ảnh/ticket, mỗi ảnh ≤ 10MB.
- AI có thể sai. Vì vậy mọi thay đổi vẫn phải qua PR + Admin review + merge.

## 8. Kiểm thử nhanh

1. Đặt cấu hình Telegram + OpenAI, deploy.
2. Admin bấm **Gửi test Admin** trong tab Sự cố & AI.
3. Dùng một tài khoản nhân viên thật nhắn bot: chọn “Tôi là nhân viên”, nhập Mã NV + SĐT, gửi ảnh lỗi.
4. Kiểm tra Admin nhận thông báo, bấm **Duyệt tạo PR**.
5. Mở GitHub xem PR draft; merge vào `vps` để autodeploy.

## 9. Gỡ lỗi

| Hiện tượng | Kiểm tra |
|---|---|
| Bot không trả lời | `getWebhookInfo`, `SUPPORT_TELEGRAM_BOT_TOKEN`, Nginx `/api/` → backend |
| Webhook 401 | `TELEGRAM_WEBHOOK_SECRET` phải khớp header Telegram gửi |
| AI không chẩn đoán | `OPENAI_API_KEY`, `OPENAI_MODEL` hỗ trợ ảnh, log `[support-bot] AI error` |
| Không tạo PR | `GITHUB_TOKEN`, `GITHUB_REPO`, quyền token, nhánh `GITHUB_BASE_BRANCH` tồn tại |
| Không thấy tab | Tài khoản phải là ADMIN/DIRECTOR/IT; rebuild admin-web |

Log backend: `docker compose logs -f backend | grep support`.
