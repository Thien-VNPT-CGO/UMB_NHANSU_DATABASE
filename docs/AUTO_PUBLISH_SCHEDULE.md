# Tự động phát hành lịch làm việc sau khi đóng cổng OFF

## Khi nào chạy?

- Cổng đăng ký 2 ngày OFF/tuần đóng lúc **Thứ 7 09:00 (giờ VN)**.
- Server chờ thêm **10 phút** (mặc định) rồi tự chạy job auto-publish.
- Khung chạy: **Thứ 7 09:10 → Chủ nhật 23:59**. Sang Thứ 2 thì bỏ qua để không
  phát hành lịch muộn khi tuần mới đã bắt đầu.
- Nếu server restart trong khung này, job tự chạy lại và bỏ qua các chi nhánh
  đã hoàn tất (mốc lưu trong `systemSettings.autoPublishSchedule`).

## Job làm gì?

Với các chi nhánh cửa hàng đang hoạt động (`CN130`, `CN261`, `CN111` — chi
nhánh nào `CLOSED` hoặc `schedule_visible = false` sẽ tự bỏ qua):

1. Bỏ qua chi nhánh đã ngừng hoạt động hoặc bị ẩn lịch (`CLOSED` /
   `schedule_visible = false`). Nếu chưa nạp được `DANH_SACH_CHI_NHANH`, job
   không fallback về danh sách cứng — tick sau thử lại để tránh publish nhầm
   chi nhánh đã khóa.
2. Nếu HR đã publish tay tuần đó → không đụng vào, chỉ ghi mốc.
3. Ngược lại, BOT tự xếp ca còn trống cho tuần kế tiếp (trừ 2 ngày OFF nhân
   viên đã đăng ký), rồi publish toàn bộ ca của chi nhánh.
4. Gửi thông báo `schedule.published` cho từng nhân viên có ca.
5. Bắn realtime `data:updated` (entity `schedules`) và đẩy tin vào HR feed.

Khối Văn Phòng không nằm trong job này vì lịch hành chính của VP đã được tạo ở
trạng thái `PUBLISHED` ngay khi tạo tài khoản nhân viên.

## Quy tắc xếp ca & chống trùng lịch

- **Cùng chi nhánh + cùng ca + cùng ngày: tối đa 1 người.** BOT chia đều ngày
  cho các NV cùng ca, ưu tiên người **chưa đủ sàn tuần** và người **ít ngày khả
  dụng** (dễ kẹt) trước — không dồn hết ngày cho 1 người rồi phải xếp người thứ
  2 vào cùng ca/ngày.
- **Khác chi nhánh hoặc khác ca: độc lập**, được trùng ngày.
- **Mỗi NV chính thức ít nhất 3 ca/tuần** (`MIN_WEEKLY_SHIFTS`), hướng tới **12
  ngày công/tháng** (sàn cảnh báo 10, mục tiêu 12). Chỉ khi số ngày khả dụng
  không đủ cho sàn tuần (VD nhiều NV trùng ngày OFF) BOT mới xếp thêm **người
  thứ 2** vào cùng ca/ngày — tối đa 2 người/ca/ngày. Đây là trường hợp "thiếu
  chỗ" duy nhất được phép trùng ca.
- **Một nhân viên chỉ 1 ca/ngày do BOT xếp.** Khi tính kế hoạch, BOT đọc ca
  hiện có của **tất cả chi nhánh** (không chỉ chi nhánh đang xếp) nên không thể
  xếp chéo chi nhánh trong cùng ngày. Ngày OFF đã đăng ký luôn bị loại.
- **Tính kế hoạch nằm trong hàng đợi ghi** (`singleWriterQueue`) và lọc lại dữ
  liệu tươi ngay trước khi ghi: 2 lượt BOT chạy sát nhau không còn cùng thấy dữ
  liệu cũ rồi tạo 2 mã ca cho cùng NV/ngày.
- **Khi publish**, ca `SHIFT_AUTO_` (máy tạo) dư cùng NV/ngày bị **hủy** thay vì
  publish. Ưu tiên giữ: ca có điểm danh thật → ca HR xếp tay → ca đúng mã ca cố
  định của NV → ca đã publish. Kết quả trả về thêm `skippedDuplicates`.
- **Không chặn HR xếp tay nhiều ca/ngày** (tối đa 3 ca/ngày): chỉ ca máy tạo dư
  mới bị dọn.
- **Dọn ca trùng tồn đọng:** `POST /admin/shifts/dedupe-duplicates` (nút trong
  Admin/HR) hủy ca máy tạo dư từ tuần hiện tại trở đi, bỏ qua ca có
  `CHECK_IN/CHECK_OUT` thật và không đụng ca HR xếp tay.

## Cấu hình

| Biến môi trường | Mặc định | Ý nghĩa |
|---|---|---|
| `AUTO_PUBLISH_SCHEDULE_ENABLED` | `true` | `false` để tắt hoàn toàn auto-publish |
| `AUTO_PUBLISH_SCHEDULE_DELAY_MINUTES` | `10` | Số phút chờ sau T7 09:00 trước khi publish |
| `WEEKLY_OFF_TZ_OFFSET_HOURS` | `7` | Múi giờ dùng cho mốc T6/T7 (giờ VN) |

Ví dụ publish đúng 09:05:

```env
AUTO_PUBLISH_SCHEDULE_DELAY_MINUTES=5
```

## Kiểm tra

- Log server: `[schedule-auto-publish] Tuần YYYY-MM-DD → YYYY-MM-DD: CN130 ... ca.`
- Mốc đã xử lý: `systemSettings.autoPublishSchedule`.
- Nhân viên nhận thông báo **“Lịch tuần … đã được phát hành tự động”** trong app.
