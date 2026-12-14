import { z } from 'zod';
import {
  PERIOD_RE,
  accuracyField,
  dateQuery,
  expectedVersion,
  gpsObject,
  idParams,
  latField,
  lngField,
  looseOptString,
  optString,
  photoField,
  queryString,
  shortId,
} from './common.js';

// --- Employees ---
// Handler hỗ trợ cả camelCase + snake_case và tự default, nên schema chỉ
// khóa kiểu/chặn payload quá khổ, dùng passthrough để không mất field lạ.
// Dùng looseOptString: form admin có thể gửi null/number (autofill) — vẫn
// chấp nhận thay vì trả VALIDATION_ERROR chung chung.
export const employeeCreateBody = z
  .object({
    fullName: looseOptString(100),
    full_name: looseOptString(100),
    phone: looseOptString(20),
    phone_normalized: looseOptString(20),
    branchId: looseOptString(32),
    branch_id: looseOptString(32),
    default_branch_id: looseOptString(32),
    employmentStatus: looseOptString(32),
    employment_status: looseOptString(32),
    gender: looseOptString(10),
    group: looseOptString(32),
    employeeCode: looseOptString(32),
    employee_code: looseOptString(32),
    idCardNumber: looseOptString(32),
    id_card_number: looseOptString(32),
    email: looseOptString(100),
    birthDate: looseOptString(64),
    birth_date: looseOptString(64),
    startDate: looseOptString(64),
    start_date: looseOptString(64),
    officialDate: looseOptString(64),
    official_date: looseOptString(64),
    currentRatePerHour: z.coerce.number().int().min(0).max(10_000_000).optional(),
    current_rate_per_hour: z.coerce.number().int().min(0).max(10_000_000).optional(),
    bankName: looseOptString(100),
    bank_name: looseOptString(100),
    bankAccount: looseOptString(64),
    bank_account: looseOptString(64),
    bankHolder: looseOptString(100),
    bank_holder: looseOptString(100),
    // Lương cơ bản + phụ cấp — server CHỈ áp dụng khi người tạo là ADMIN;
    // HR gửi lên sẽ bị bỏ qua (HR không được đặt lương — Kế toán cấu hình).
    baseSalary: z.coerce.number().min(0).max(1_000_000_000).optional(),
    base_salary: z.coerce.number().min(0).max(1_000_000_000).optional(),
    allowance: z.coerce.number().min(0).max(1_000_000_000).optional(),
    allowance_vnd: z.coerce.number().min(0).max(1_000_000_000).optional(),
    // Hình thức lương chọn lúc tạo: "Chính thức (Lương cơ bản)" -> MONTHLY.
    // Chỉ có hiệu lực với khối cho phép (Sale/Xưởng); khối Cửa hàng/Văn phòng
    // bị khóa theo quy định nên server tự bỏ qua, không ảnh hưởng dữ liệu cũ.
    payMode: z.enum(['MONTHLY', 'HOURLY']).optional(),
    pay_mode: z.enum(['MONTHLY', 'HOURLY']).optional(),
  })
  .passthrough();

export const bulkImportBody = z.object({
  employees: z.array(z.object({}).passthrough()).min(1).max(500),
});

// Upload hồ sơ nhân viên (Hợp đồng / CCCD / Giấy khám sức khỏe). Base64 tối đa
// ~28MB (file 20MB) — route hồ sơ dùng parser riêng 40MB, không dính trần 10MB.
export const employeeContractBody = z.object({
  kind: z.string().min(1).max(40),
  fileName: z.string().min(1).max(240),
  mimeType: z.string().max(120).optional(),
  base64: z.string().min(16).max(28_000_000),
});

// HR cập nhật nhận Đồng phục: ngày nhận + số lượng theo size L/XL (1 áo = 150.000đ).
// quantity = 0 (và L/XL đều 0) -> gỡ thông tin đồng phục. unit_price trống -> 150.000đ.
export const employeeUniformBody = z
  .object({
    received_date: z.string().max(32).optional().default(''),
    quantity: z.coerce.number().int().min(0).max(1000).default(0),
    sizes: z
      .object({
        L: z.coerce.number().int().min(0).max(1000).default(0),
        XL: z.coerce.number().int().min(0).max(1000).default(0),
      })
      .optional(),
    unit_price: z.coerce.number().int().min(0).max(10_000_000).optional(),
    // Tiền hỗ trợ khám sức khỏe HR nhập tay (hoàn cùng tiền đồng phục sau 6 tháng).
    health_support_amount: z.coerce.number().int().min(0).max(10_000_000).optional(),
  })
  .passthrough();

export const transitionBody = z.object({
  expectedVersion,
  officialDate: looseOptString(32),
});

export const employeeUpdateBody = z
  .object({
    fullName: looseOptString(100),
    phone: looseOptString(20),
    branchId: looseOptString(32),
    group: looseOptString(32),
    currentRatePerHour: z.coerce.number().int().min(0).max(10_000_000).optional(),
    defaultShiftCode: looseOptString(16),
    startDate: looseOptString(64),
    officialDate: looseOptString(64),
    email: looseOptString(100),
    gender: looseOptString(10),
    birthDate: looseOptString(64),
    idCardNumber: looseOptString(32),
    bankName: looseOptString(100),
    bank_name: looseOptString(100),
    bankAccount: looseOptString(64),
    bank_account: looseOptString(64),
    bankHolder: looseOptString(100),
    bank_holder: looseOptString(100),
    /** Ảnh avatar HR upload ở tab Hồ Sơ (base64 data URL) — adapter upload Drive rồi bỏ. */
    avatar_base64: photoField,
    expectedVersion: z.coerce.number().int().min(0).optional(),
  })
  .passthrough();

// NV tự cập nhật hồ sơ của chính mình (whitelist chặt — KHÔNG passthrough).
export const employeeSelfUpdateBody = z.object({
  email: looseOptString(100),
  gender: looseOptString(10),
  birthDate: looseOptString(64),
  birth_date: looseOptString(64),
  idCardNumber: looseOptString(32),
  id_card_number: looseOptString(32),
  bankName: looseOptString(100),
  bank_name: looseOptString(100),
  bankAccount: looseOptString(64),
  bank_account: looseOptString(64),
  bankHolder: looseOptString(100),
  bank_holder: looseOptString(100),
  /** Ảnh chụp CCCD mặt trước & mặt sau */
  id_card_front_img: photoField,
  idCardFrontImg: photoField,
  id_card_back_img: photoField,
  idCardBackImg: photoField,
});

export const idCardPhotoBody = z.object({
  kind: z.string().min(1).max(30),
  base64: z.string().min(16).max(9_000_000),
  fileName: looseOptString(240),
  mimeType: looseOptString(120),
});

// --- Recruitment ---
export const candidateImportBody = z
  .object({
    full_name: optString(100),
    phone: optString(20),
    phone_normalized: optString(20),
  })
  .passthrough();

export const interviewBody = z.object({
  submissionId: shortId(),
  interviewDate: z.string().trim().min(1).max(64),
  timeSlot: z.string().trim().min(1).max(64),
});

// --- Ứng viên: cập nhật ca đăng ký / khôi phục / chấm rubric ---
export const candidateUpdateBody = z.object({
  registered_shift: optString(200),
  preferred_branch_id: optString(32),
  branch_name: optString(200),
  status: optString(16),
  hr_note: optString(1000),
}).passthrough();

export const candidateScoreBody = z.object({
  rubric: z.enum(['store', 'office']),
  answers: z.record(z.union([z.coerce.number().int().min(0).max(20), z.array(z.coerce.number().int().min(0).max(20)).max(10)])),
});

export const candidateRejectBody = z.object({
  reason: optString(500),
}).passthrough();

// --- Zalo cá nhân HR ---
export const zaloLoginIdParams = z.object({
  loginId: shortId(128),
});

export const zaloFindUserBody = z.object({
  phone: z.string().trim().min(9).max(15),
});

export const zaloFriendRequestBody = z
  .object({
    phone: optString(20),
    uid: optString(64),
    message: z.string().trim().min(1).max(500).default('Chào bạn, mình là HR Ụm Bò Milk. Kết bạn để trao đổi lịch phỏng vấn nhé!'),
  })
  .superRefine((v, ctx) => {
    if (!v.phone && !v.uid) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Cần phone hoặc uid', path: ['phone'] });
    }
  });

export const zaloSendInviteBody = z.object({
  interviewDate: optString(64),
  timeSlot: optString(64),
  meetUrl: optString(500),
  branchName: optString(128),
});

// Nháp setup lịch mời PV của HR (tự động lưu realtime — reload không mất).
export const interviewDraftBody = z.object({
  candidateId: optString(128),
  datetime: optString(32),
  branchId: optString(32),
  mode: optString(16),
}).passthrough();

// --- Schedules ---
export const schedulesQuery = z.object({
  branchId: queryString(32),
  week: dateQuery,
});

export const meScheduleQuery = z.object({
  fromDate: dateQuery,
  toDate: dateQuery,
});

// Ca của đồng nghiệp cùng chi nhánh để đổi ca (xác thực theo hồ sơ, không theo scope token).
export const colleagueShiftsQuery = z.object({
  employeeId: queryString(64),
  fromDate: dateQuery,
  toDate: dateQuery,
});

export const shiftCreateBody = z
  .object({
    branchId: optString(32),
    date: optString(32),
    shift_code: optString(32),
    shiftCode: optString(32),
  })
  .passthrough();

// HR cập nhật ca (kể cả ca ĐÃ ĐIỂM DANH): đổi ca/nhân viên/chi nhánh;
// đổi ngày bị chặn khi đã có điểm danh (giờ check-in/out gắn ngày cũ).
// HR sắp lịch CẢ TUẦN cho 1 nhân viên (Sale/Xưởng/Cửa hàng...): mỗi ngày gửi
// danh sách mã ca đã chọn (rỗng = nghỉ/không xếp ca ngày đó).
export const assignWeekBody = z
  .object({
    employeeId: z.string().trim().min(1).max(64),
    week: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/),
    // true = phát hành ngay (NV thấy ca chính thức, được điểm danh/tính công).
    publish: z.boolean().optional(),
    days: z
      .array(
        z.object({
          date: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/),
          shiftCodes: z.array(z.string().trim().min(1).max(16)).max(8).default([]),
        })
      )
      .min(1)
      .max(7),
  })
  .strict();

// Ca cố định CẢ NĂM cho nhân viên Sale: chọn 1 trong 4 ca, hệ thống tự xếp
// mọi ngày (trừ ngày nghỉ phép đã duyệt) và tự nối sang năm sau.
export const saleFixedShiftBody = z
  .object({
    employeeId: z.string().trim().min(1).max(64),
    shiftCode: z.enum(['CA_1', 'CA_2', 'CA_3', 'CA_4']),
  })
  .strict();

export const shiftUpdateBody = z
  .object({
    shiftCode: optString(16),
    date: optString(32),
    employeeId: optString(64),
    branchId: optString(32),
  })
  .passthrough()
  .refine((d) => d.shiftCode || d.date || d.employeeId || d.branchId, {
    message: 'UPDATE_SHIFT_EMPTY: phải đổi ít nhất 1 trường (ca/ngày/nhân viên/chi nhánh)!',
  });

export const publishWeekParams = z.object({
  week: z.string().trim().min(1).max(32),
});

// Nhập lịch làm việc tuần bằng file Excel (.xlsx) — body kiểu base64/dataURL
// (cùng pattern ảnh avatar), kèm tuần dự phòng khi file không ghi ngày.
export const excelImportBody = z
  .object({
    // .xlsx ~50-300KB → base64 phình ~33%: giới hạn 5MB cho chắc.
    file_base64: z.string().min(50).max(5_000_000, 'EXCEL_TOO_LARGE: file Excel quá lớn (tối đa ~3.5MB).'),
    week: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  })
  .passthrough();

export const excelTemplateQuery = z.object({
  week: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

export const publishWeekBody = z.object({
  branchId: optString(32),
  // Frontend gửi auto: true (boolean) — chấp nhận cả boolean lẫn string.
  auto: z.union([optString(16), z.boolean()]).optional(),
});

export const defaultShiftBody = z.object({
  shiftCode: optString(16),
});

// --- Bài TEST (HR tạo đề + giao đúng nhân viên) ---
export const testPaperBody = z.object({
  title: optString(200),
  description: optString(2000),
  questions: z.array(z.object({}).passthrough()).min(1).max(100).optional(),
  passScore: z.coerce.number().min(0).max(10).optional(),
  timeLimitSeconds: z.coerce.number().int().min(30).max(7200).optional(),
  employeeIds: z.array(z.string().trim().min(1).max(64)).min(1).max(200).optional(),
}).passthrough();

export const testSubmitBody = z.object({
  answers: z.array(z.coerce.number().int().min(0).max(25)).min(1).max(100),
});

// HR tạo đề random từ ngân hàng câu hỏi (Google Sheet) + giao cho NV đã tick chọn.
export const testBankBody = z.object({
  title: optString(200),
  description: optString(2000),
  passScore: z.coerce.number().min(0).max(10).optional(),
  timeLimitSeconds: z.coerce.number().int().min(30).max(7200).optional(),
  employeeIds: z.array(z.string().trim().min(1).max(64)).min(1).max(200),
  count: z.coerce.number().int().min(1).max(50).optional(),
});

export const autoPlanBody = z.object({
  branchId: optString(32),
  weekMon: optString(32),
});

// --- Leave & Swap ---
export const leaveCreateBody = z
  .object({
    employeeId: optString(64),
    branchId: optString(32),
    leaveType: optString(64),
    requestedDate: optString(32),
    reason: optString(1000),
  })
  .passthrough();

export const leaveListQuery = z.object({
  branchId: queryString(32),
  employeeId: queryString(64),
});

export const leaveReviewBody = z.object({
  status: z.string().trim().min(1).max(32),
  note: optString(500),
});

export const swapCreateBody = z
  .object({
    requesterId: optString(64),
    requesterAssignmentId: optString(160),
    targetEmployeeId: optString(64),
    targetAssignmentId: optString(160),
    reason: optString(1000),
  })
  .passthrough();

export const swapRespondBody = z.object({
  accept: z.boolean(),
  partnerId: optString(64),
});

export const swapApproveBody = z.object({
  accept: z.boolean(),
  reason: optString(500),
});

// NV thử việc đăng ký 5 ngày OFF trong 12 ngày thử việc (server kiểm tiếp).
export const probationOffBody = z.object({
  dates: z.array(z.string().trim().min(8).max(32)).min(1).max(12),
});

// NV thử việc TỰ thêm ca đẩy nhanh (không cần HR duyệt, tối đa 2 ca/ngày).
export const probationExtraShiftBody = z.object({
  date: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày phải dạng YYYY-MM-DD'),
  shiftCode: z.enum(['CA_1', 'CA_2', 'CA_3', 'CA_4']),
});

// BETA — Phiếu "Cập Nhật Ca Làm" tự phục vụ: NV khai lại ca trong đợt
// (mặc định 01/10 → 24/10), tối đa 2 ca/ngày, server kiểm cửa sổ tiếp.
export const reRegSlipBody = z.object({
  entries: z.array(z.object({
    date: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày phải dạng YYYY-MM-DD'),
    codes: z.array(z.enum(['CA_1', 'CA_2', 'CA_3', 'CA_4'])).min(1).max(2),
  })).min(1).max(180),
});

// BETA — ADMIN bật/tắt phiếu Cập Nhật Ca + đặt thời gian hiển thị (đợt from→to).
export const reRegConfigBody = z.object({
  enabled: z.boolean(),
  from: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày phải dạng YYYY-MM-DD').optional(),
  to: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày phải dạng YYYY-MM-DD').optional(),
  closeTime: z.string().trim().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Giờ đóng phải dạng HH:mm (ví dụ 18:30)').optional(),
});

// NV thử việc TỰ ĐỔI CA (Ca làm ⇄ Nghỉ OFF): hệ thống tự duyệt ngay, không cần HR.
export const probationSelfSwapBody = z.object({
  direction: z.enum(['WORK_TO_OFF', 'OFF_TO_WORK']),
  date: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày phải dạng YYYY-MM-DD'),
  reason: optString(500),
  shiftCode: z.enum(['CA_1', 'CA_2', 'CA_3', 'CA_4']).optional(),
});

// HR tạo phiếu điều phối nhường ca (người nhận hưởng lương ca, không phụ cấp)
export const swapDispatchBody = z.object({
  requesterId: optString(64),
  requesterAssignmentId: optString(160),
  branchId: optString(32),
  reason: optString(1000),
}).passthrough();

// HR chuyển ca hỗ trợ chi nhánh: A nhường ca có sẵn cho B (B khác CN) làm thay.
// B xác nhận trên cổng NV là ca chuyển sang B ngay (không cần duyệt thêm).
export const supportCreateBody = z.object({
  requesterAssignmentId: z.string().trim().min(1).max(160),
  targetEmployeeId: z.string().trim().min(1).max(64),
  reason: optString(1000),
}).passthrough();

// --- Attendance ---
const checkBody = z.object({
  employee_id: optString(64),
  employeeId: optString(64),
  // Ca Sale cố định do máy sinh có ID dạng SHIFT_FIXED_<emp>_<date>_<ca>_<time>_<seq>
  // nên dài hơn 64 ký tự — không được chặn ở 64.
  assignment_id: optString(160),
  assignmentId: optString(160),
  clientTime: optString(64),
  lat: latField,
  latitude: latField,
  lng: lngField,
  longitude: lngField,
  accuracy: accuracyField,
  photo_base64: photoField,
  uniform_pink_ratio: z.coerce.number().min(0).max(100).optional(),
  // BETA chống điểm danh hộ: máy quay Watches / UUID bền từ localStorage cổng NV
  device_id: optString(128),
  requestId: optString(128),
});

export const checkinBody = checkBody;
export const checkoutBody = checkBody;

export const leavesAliasBody = z
  .object({
    employeeId: optString(64),
    branchId: optString(32),
  })
  .passthrough();

export const meAttendanceQuery = z.object({
  date: dateQuery,
  // Khoảng ngày gộp 1 request (thay 30 request song song) — tối đa 31 ngày.
  fromDate: dateQuery,
  toDate: dateQuery,
});

export const attendanceEventBody = z
  .object({
    employeeId: optString(64),
    requestId: optString(128),
    assignmentId: optString(160),
    type: z.enum(['CHECK_IN', 'CHECK_OUT']).optional(),
    clientTime: optString(64),
    gps: gpsObject,
  })
  .passthrough();

export const attendanceEventsQuery = z.object({
  employeeId: queryString(64),
  date: dateQuery,
});

// Khoảng ngày đọc sự kiện lưu trữ (tab Lịch làm việc lùi tuần): YYYY-MM-DD, tối đa 62 ngày.
export const archiveEventsQuery = z.object({
  from: queryString(32),
  to: queryString(32),
});

export const adjustmentCreateBody = z
  .object({
    employeeId: optString(64),
    /** Ảnh bằng chứng NV upload kèm phiếu (base64 data URL, ≤5MB file) — adapter upload Drive rồi bỏ. */
    photo_base64: photoField,
  })
  .passthrough();

export const adjustmentsQuery = z.object({
  branchId: queryString(32),
});

export const adjustmentApproveBody = z.object({
  status: z.string().trim().min(1).max(32),
  minutesApproved: z.coerce.number().int().min(0).max(1440).optional(),
  note: optString(500),
});

// Admin hoàn thành ca làm cho NV (ngày + nhân viên + ca): ghi CHECK_IN/OUT
// còn thiếu về đúng ca qua engine compensateShift — lương đồng bộ theo.
export const completeShiftBody = z
  .object({
    assignmentId: optString(160),
    assignment_id: optString(160),
    checkInTime: optString(64),
    check_in_time: optString(64),
    checkOutTime: optString(64),
    check_out_time: optString(64),
    reason: optString(500),
  })
  .passthrough();

// --- Payroll ---
export const payrollPeriodParams = z.object({
  period: z.string().regex(PERIOD_RE, 'Kỳ lương phải dạng YYYY-MM'),
});

export const payrollCalculateBody = z.object({
  branchScope: z.string().trim().max(32).default('*'),
  /** Đợt tính lương: STORE (Cửa hàng) | TONG_HOP (VP+Xưởng+Sales) | ALL (toàn bộ). */
  batch: z.string().trim().max(20).optional(),
  /** Chỉ tính lại các nhân viên này (bỏ trống = toàn bộ nhân viên của đợt). */
  employeeIds: z.array(z.string().trim().min(1).max(64)).min(1).max(2000).optional(),
});

// Công thức lương 1 kỳ (lưu từ file Excel của Kế toán).
// otPerSlot là trường legacy đã bỏ phụ cấp OT — vẫn nhận (mặc định 0) để không
// làm hỏng client cũ, nhưng service luôn lưu 0 và không dùng để tính lương.
export const payrollFormulaBody = z.object({
  rateTV: z.coerce.number().int().min(0).max(10_000_000),
  rateCT: z.coerce.number().int().min(0).max(10_000_000),
  otPerSlot: z.coerce.number().int().min(0).max(10_000_000).default(0),
  otThreshold1: z.coerce.number().min(0).max(24).default(10),
  otThreshold2: z.coerce.number().min(0).max(24).default(15),
}).passthrough();

// Dữ liệu nhập tay theo kỳ cho 1 NV (7 cột: LCB/Phụ cấp/OT/Bonus/Ứng/KPI/ĐP).
// Chấp nhận cả employeeId (camel) lẫn employee_id (snake) để client cũ không 400 oan.
export const payrollInputBody = z.object({
  employeeId: z.string().trim().min(1).max(64).optional(),
  employee_id: z.string().trim().min(1).max(64).optional(),
  luong_cb: z.coerce.number().min(0).max(1_000_000_000).default(0),
  phu_cap: z.coerce.number().min(0).max(1_000_000_000).default(0),
  ot_extra: z.coerce.number().min(0).max(1_000_000_000).default(0),
  bonus_extra: z.coerce.number().min(0).max(1_000_000_000).default(0),
  ung_luong: z.coerce.number().min(0).max(1_000_000_000).default(0),
  tru_kpi: z.coerce.number().min(0).max(1_000_000_000).default(0),
  dong_phuc: z.coerce.number().min(0).max(1_000_000_000).default(0),
  note: optString(1000),
}).passthrough().refine(
  (v: any) => String(v?.employeeId || '').trim() !== '' || String(v?.employee_id || '').trim() !== '',
  { message: 'Thiếu nhân viên (employeeId)', path: ['employeeId'] }
);

// Điều chỉnh đơn giá lương ca theo từng NV (Cổng Kế toán)
export const rateAdjustBody = z.object({
  changes: z.array(z.object({
    employeeId: shortId(64),
    newRate: z.coerce.number().min(1000).max(1_000_000),
  })).min(1).max(500),
  effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày hiệu lực phải dạng YYYY-MM-DD!'),
  applyPast: z.coerce.boolean().default(false),
  pastFromPeriod: z.string().regex(PERIOD_RE, 'Kỳ hồi tố phải dạng YYYY-MM!').optional(),
  reason: z.string().trim().min(3, 'Bắt buộc nhập lý do (ít nhất 3 ký tự)!').max(300),
}).passthrough();

export const payrollRunParams = z.object({
  run: shortId(128),
});

export const payrollRunIdParams = z.object({
  id: shortId(128),
});

// --- Quy trình ký 3 bên từng phiếu lương ---
export const employeeIdParams = z.object({
  employeeId: shortId(160),
});

export const payslipIdParams = z.object({
  id: shortId(160),
});

/** Cấu hình lương: LBH / phụ cấp / hình thức lương cho 1 NV — Kế toán (FINANCE) / Admin. */
export const salaryConfigBody = z
  .object({
    baseSalary: z.coerce.number().min(0).max(1_000_000_000).optional(),
    base_salary: z.coerce.number().min(0).max(1_000_000_000).optional(),
    allowance: z.coerce.number().min(0).max(1_000_000_000).optional(),
    allowance_vnd: z.coerce.number().min(0).max(1_000_000_000).optional(),
    // Hình thức lương — chỉ lưu cho XUONG/SALE; STORE/VAN_PHONG bị khóa theo khối.
    payMode: z.enum(['MONTHLY', 'HOURLY']).optional(),
    pay_mode: z.enum(['MONTHLY', 'HOURLY']).optional(),
  })
  .passthrough();

export const payslipSignBody = z.object({
  role: z.enum(['giamdoc', 'lap', 'quanly', 'nhanvien']),
  name: z.string().trim().min(1).max(80),
  img: z.string().max(60000).optional(),
}).passthrough();

export const bankConfigBody = z.object({
  bank: z.string().trim().min(2).max(20),
  account: z.string().trim().min(6).max(30),
  holder: z.string().trim().max(80).default(''),
}).passthrough();

// --- Notifications / Announcements ---
export const notificationsQuery = z.object({
  filter: queryString(32),
});

export const announcementBody = z.object({
  title: z.string().trim().min(1).max(200),
  summary: optString(2000),
  recipientIds: z.array(z.string().trim().max(64)).max(200).default(['ALL']),
  severity: z.string().trim().max(32).default('SYSTEM'),
  targetPath: optString(256),
  // Giọng đọc SaydiVoice: bật/tắt tạo MP3 khi gửi + mã giọng + nội dung đọc riêng.
  generateVoice: z.boolean().optional(),
  voiceId: optString(64),
  voiceText: optString(4096),
}).passthrough();

// Nghe thử giọng đọc trước khi gửi thông báo (không lưu file, không tạo notification).
export const announcementVoicePreviewBody = z.object({
  text: z.string().trim().min(1).max(4096),
  voiceId: optString(64),
  speed: z.coerce.number().min(0.25).max(4).optional(),
}).passthrough();

export { idParams };
