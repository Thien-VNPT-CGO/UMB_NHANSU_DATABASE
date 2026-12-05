/**
 * Danh mục lỗi hệ thống để nhân viên chọn khi tạo ticket hỗ trợ
 * "Hỗ Trợ Nhân Viên – UmBoMilk_AI 24/7".
 *
 * Danh sách được dùng chung backend (validate + lưu nhãn) và cổng nhân viên
 * (hiển thị dropdown). Thêm loại mới chỉ cần bổ sung vào đây.
 */
export interface EmployeeTicketType {
  /** Mã lưu trong DB, luôn là chữ hoa + dấu gạch dưới. */
  code: string;
  /** Nhãn hiển thị cho nhân viên. */
  label: string;
  /** Gợi ý ngắn để nhân viên mô tả đúng lỗi. */
  hint: string;
  /** Nhóm nghiệp vụ để Admin lọc nhanh. */
  group: string;
}

export const EMPLOYEE_TICKET_TYPES: EmployeeTicketType[] = [
  { code: 'LOGIN_PIN', label: 'Không đăng nhập được / lỗi PIN', hint: 'Sai PIN, quên PIN, tài khoản bị khóa, không nhận được mã xác minh.', group: 'TÀI KHOẢN' },
  { code: 'APP_LOAD', label: 'Ứng dụng tải chậm / trắng trang / mất kết nối', hint: 'Màn hình trắng, quay vòng tải mãi, báo mất mạng dù Wi-Fi/4G vẫn tốt.', group: 'ỨNG DỤNG' },
  { code: 'ATTENDANCE_GPS', label: 'Điểm danh lỗi GPS / ngoài phạm vi', hint: 'Không lấy được vị trí, báo ngoài bán kính dù đang đứng tại cửa hàng.', group: 'ĐIỂM DANH' },
  { code: 'ATTENDANCE_CAMERA', label: 'Không chụp được ảnh điểm danh', hint: 'Camera không mở, ảnh đen, không gửi được ảnh đồng phục/thẻ tên.', group: 'ĐIỂM DANH' },
  { code: 'ATTENDANCE_CHECKIN', label: 'Không check-in / check-out được', hint: 'Bấm điểm danh báo lỗi, không lưu giờ vào/ra ca.', group: 'ĐIỂM DANH' },
  { code: 'ATTENDANCE_DUPLICATE', label: 'Điểm danh bị trùng / sai giờ', hint: 'Bị ghi 2 lần, sai giờ vào/ra, thiếu lượt điểm danh.', group: 'ĐIỂM DANH' },
  { code: 'SCHEDULE_MISSING', label: 'Lịch làm việc không hiển thị / sai ca', hint: 'Không thấy ca đã được xếp, sai ngày, sai chi nhánh, sai giờ.', group: 'LỊCH LÀM VIỆC' },
  { code: 'SHIFT_SWAP', label: 'Lỗi đổi ca / nhường ca', hint: 'Không gửi được phiếu đổi ca, đồng nghiệp không nhận được, phiếu bị treo.', group: 'ĐỔI CA' },
  { code: 'SHIFT_REREG', label: 'Lỗi Cập Nhật Ca Làm', hint: 'Không mở được tab, gửi phiếu lỗi, cập nhật ca không đúng.', group: 'ĐỔI CA' },
  { code: 'WEEKLY_OFF', label: 'Lỗi đăng ký nghỉ OFF tuần', hint: 'Không chọn được 2 ngày OFF, cổng khóa oan, đăng ký không lưu.', group: 'NGHỈ PHÉP' },
  { code: 'LEAVE', label: 'Lỗi đăng ký nghỉ phép', hint: 'Không gửi được phiếu nghỉ, sai số ngày, không thấy trạng thái duyệt.', group: 'NGHỈ PHÉP' },
  { code: 'ADJUSTMENT', label: 'Lỗi bổ sung công / quên check-in, check-out', hint: 'Không tạo được phiếu bù công, ảnh bằng chứng không tải lên.', group: 'CHẤM CÔNG' },
  { code: 'TIMESHEET', label: 'Công tháng sai / thiếu công', hint: 'Bảng công tháng thiếu ca, sai giờ công, sai tiền ca.', group: 'CHẤM CÔNG' },
  { code: 'PAYSLIP', label: 'Lỗi phiếu lương / không xem được phiếu lương', hint: 'Không mở được phiếu, sai số tiền, không ký xác nhận được.', group: 'LƯƠNG' },
  { code: 'SALARY', label: 'Lỗi lương, phụ cấp, hoa hồng', hint: 'Sai lương cơ bản, thiếu phụ cấp, sai hoa hồng doanh số.', group: 'LƯƠNG' },
  { code: 'PROFILE', label: 'Lỗi hồ sơ cá nhân / CCCD / ngân hàng', hint: 'Không lưu được hồ sơ, ảnh CCCD lỗi, đổi số tài khoản không được.', group: 'HỒ SƠ' },
  { code: 'CONTRACT', label: 'Lỗi hợp đồng / tải file', hint: 'Không xem hoặc tải được hợp đồng, hồ sơ, giấy tờ.', group: 'HỒ SƠ' },
  { code: 'NOTIFICATION', label: 'Không nhận thông báo', hint: 'Không có thông báo lịch, lương, phiếu duyệt; hộp thư trống.', group: 'THÔNG BÁO' },
  { code: 'TEST_TRAINING', label: 'Lỗi bài thi / đào tạo', hint: 'Không vào được bài thi, không nộp được bài, sai kết quả.', group: 'ĐÀO TẠO' },
  { code: 'DRIVER_APP', label: 'Lỗi App tài xế / GPS / sạc / thu nhập', hint: 'App tài xế lỗi ca, bản đồ, phiếu sạc, giải trình hoặc thu nhập.', group: 'TÀI XẾ' },
  { code: 'DATA_WRONG', label: 'Dữ liệu hiển thị sai', hint: 'Thông tin nhân viên, lịch, công, lương hiển thị không đúng.', group: 'DỮ LIỆU' },
  { code: 'OTHER', label: 'Lỗi khác / cần hỗ trợ', hint: 'Mô tả rõ lỗi và thao tác bạn đang làm để AI hỗ trợ nhanh hơn.', group: 'KHÁC' },
];

export const EMPLOYEE_TICKET_TYPE_CODES = EMPLOYEE_TICKET_TYPES.map((item) => item.code);

export function findEmployeeTicketType(code: string): EmployeeTicketType | null {
  const key = String(code || '').trim().toUpperCase();
  return EMPLOYEE_TICKET_TYPES.find((item) => item.code === key) || null;
}
