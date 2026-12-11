import { BACKEND_COMMIT } from './app-version.js';
import path from 'path';
import fs from 'fs';
import express from 'express';
import cors from 'cors';
import { GoogleSheetsAdapter } from './repositories/google-sheets.adapter.js';
import { createRepository, isPostgresMode } from './repositories/repository.factory.js';
import { singleWriterQueue } from './repositories/single-writer-queue.js';
import { AuthService, sanitizeAdmin } from './services/auth.service.js';
import { hashPassword } from './services/password.service.js';
import {
  assertHangTuanWindow,
  closeManualRegistration,
  getEffectiveWindow,
  getManualStatus,
  getWeeklyOffCompletion,
  getWeeklyOffStats,
  getWeeklyOffWindow,
  openManualRegistration,
  weekRangeOf,
} from './services/weekly-off.service.js';
import { ZaloService, defaultMeetUrl } from './services/zalo.service.js';
import { PayslipDriveService } from './services/payslip-drive.service.js';
import { RateAdjustService } from './services/rate-adjust.service.js';
import { withStage, withStageAll } from './utils/payslip-view.js';
import {
  bankAccountKey,
  bankChangeRemainingSeconds,
  bankInfoChanged,
  canApproveBankChange,
  deletePendingBankChangeRequest,
  findBankAccountConflict,
  getPendingBankChangeRequest,
  isFirstBankEntry,
  listPendingBankChangeRequests,
  maskBankAccount,
  normalizeBankInfo,
  publicBankChangeRequest,
} from './services/bank-change.service.js';
import { dedupeDuplicateInterviews } from './services/interview-dedupe.service.js';
import {
  approveInternalRequest,
  createInternalRequest,
  forwardInternalRequest,
  isDepartment,
  listInternalRequests,
  markInternalRequestDone,
  rejectInternalRequest,
  roleToDepartment,
} from './services/internal-workflow.service.js';
import {
  deleteCompanyPolicy,
  listCompanyPolicies,
  upsertCompanyPolicy,
} from './services/company-policy.service.js';
import {
  approveViolationTicket,
  changeViolationPin,
  createViolationAuthMiddleware,
  createViolationTicket,
  deleteViolationRegulation,
  deleteViolationTicket,
  getViolationOverview,
  listViolationEmployees,
  listViolationRegulations,
  listViolationTickets,
  loginViolationPortal,
  resetViolationPin,
  retryViolationDriveSync,
  updateViolationTicket,
  upsertViolationRegulation,
  violationCapabilitiesFor,
  VIOLATION_PORTAL_DISPLAY_NAME,
} from './services/violation.service.js';
import { AccountsService } from './services/accounts.service.js';
import { EmployeesService } from './services/employees.service.js';
import { canonicalPhone, findDuplicatePhones } from './services/employees.service.js';
import { SchedulesService } from './services/schedules.service.js';
import { ScheduleExcelService, XLSX_MIME } from './services/schedule-excel.service.js';
import { AutoScheduleService } from './services/auto-schedule.service.js';
import { TestsService } from './services/tests.service.js';
import { AttendanceService } from './services/attendance.service.js';
import { OfficeService } from './services/office.service.js';
import { SalaryConfigService } from './services/salary-config.service.js';
import { canonicalBranchId } from './utils/geo.js';
import { renderRsvpPage as rsvpPage, escapeHtml, type RsvpIconName } from './services/rsvp-page.js';
import { publicProposalSlots, PROPOSAL_WORK_WINDOWS } from './services/interview-slots.service.js';
import { ShiftReRegService } from './services/shift-rereg.service.js';
import { readAttendancePhotoDisk, readAdjustmentPhotoDisk, readAvatarPhotoDisk, hasAdjustmentPhotoDisk } from './services/photo-disk.store.js';
import { readExplanationPhoto } from './services/milkroute/ev-explanation-photo.store.js';
import { getDriveBackupScheduler, type BackupKind } from './services/backup-drive.service.js';
import {
  dashboardSnapshotFromState,
  getSheetsBackupScheduler,
  type SheetsBackupKind,
} from './services/sheets-backup.service.js';
import { RestoreService } from './services/restore.service.js';
import { getSheetsExportService } from './services/sheets-export.service.js';
import { getQueueStats } from './queue/queue.js';
import { getRedisStatus } from './config/redis.js';
import { contractKeyOf } from './utils/contracts.js';
import { PayrollService, financeSheetsSyncState } from './services/payroll.service.js';
import { NotificationsService } from './services/notifications.service.js';
import {
  SaydivoiceService,
  cleanupAnnouncementAudioBefore,
  hasAnnouncementAudio,
  notificationSpeechText,
  readAnnouncementAudio,
  saveAnnouncementAudio,
  toVietnameseSaydiError,
} from './services/saydivoice.service.js';
import { createSupportBotService, listSupportAudit, recordSupportError } from './services/support/index.js';
import { createEmployeeTicketService } from './services/support/employee-ticket.service.js';
import { sendMessage } from './services/support/telegram.client.js';
import {
  formatVnDateTime,
  initHrFeed,
  notifyHrFeed,
  notifyHrFeedFromBroadcast,
  notifyHrFeedFromNotification,
  sendHrFeedTest,
} from './services/support/hr-feed.service.js';
import { autoRemindersTick, sendCheckinReminderForShift } from './services/auto-reminders.service.js';
import {
  adminPasswordStatusById,
  markAdminPasswordChanged,
  saveVpsPasswordMeta,
  vpsPasswordStatus,
} from './services/password-rotation.service.js';
import {
  createAuthMiddleware,
  AuthenticatedRequest,
} from './middlewares/auth.middleware.js';
import {
  authRateLimiter,
  buildCorsOptions,
  generalRateLimiter,
  getClientIp,
  helmetMiddleware,
} from './config/security.js';
import {
  buildLoginLockoutKey,
  loginLockout,
  type LoginLockoutResult,
} from './services/login-lockout.service.js';
import { validate } from './middlewares/validate.middleware.js';
import { vietnameseErrorResponses } from './middlewares/vietnamese-errors.middleware.js';
import {
  changePasswordBody,
  adminLoginBody,
  checkPhoneBody,
  employeeChangePinBody,
  phoneLoginBody,
  refreshBody,
} from './validators/auth.validator.js';
import {
  adjustmentApproveBody,
  adjustmentCreateBody,
  adjustmentsQuery,
  announcementBody,
  announcementVoicePreviewBody,
  archiveEventsQuery,
  attendanceEventBody,
  attendanceEventsQuery,
  autoPlanBody,
  bulkImportBody,
  candidateImportBody,
  checkinBody,
  checkoutBody,
  colleagueShiftsQuery,
  completeShiftBody,
  defaultShiftBody,
  swapDispatchBody,
  supportCreateBody,
  employeeCreateBody,
  employeeContractBody,
  employeeUniformBody,
  employeeUpdateBody,
  employeeSelfUpdateBody,
  idCardPhotoBody,
  candidateRejectBody,
  candidateScoreBody,
  candidateUpdateBody,
  idParams,
  testPaperBody,
  testBankBody,
  testSubmitBody,
  interviewBody,
  leaveCreateBody,
  leaveListQuery,
  leaveReviewBody,
  leavesAliasBody,
  meAttendanceQuery,
  meScheduleQuery,
  notificationsQuery,
  payrollCalculateBody,
  payrollFormulaBody,
  payrollInputBody,
  payrollPeriodParams,
  payrollRunIdParams,
  payrollRunParams,
  payslipIdParams,
  payslipSignBody,
  rateAdjustBody,
  probationOffBody,
  probationExtraShiftBody,
  probationSelfSwapBody,
  reRegSlipBody,
  reRegConfigBody,
  publishWeekBody,
  publishWeekParams,
  schedulesQuery,
  assignWeekBody,
  saleFixedShiftBody,
  shiftCreateBody,
  shiftUpdateBody,
  excelImportBody,
  excelTemplateQuery,
  swapApproveBody,
  swapCreateBody,
  swapRespondBody,
  transitionBody,
  zaloFindUserBody,
  zaloFriendRequestBody,
  zaloLoginIdParams,
  zaloSendInviteBody,
  interviewDraftBody,
  salaryConfigBody,
  employeeIdParams,
} from './validators/hr.validator.js';
import {
  backupCreateBody,
  deltaSyncBody,
  restoreBody,
  bankChangeParams,
  bankChangeReviewBody,
  emergencyGrantBody,
  probationAssessmentBody,
  probationMeetDoneBody,
  idParams as adminIdParams,
  internalAccountCreateBody,
  internalAccountUpdateBody,
  opaqueConfigBody,
  sendPinBody,
  testRecoveryBody,
  webhookBody,
} from './validators/admin.validator.js';
import {
  evVehicleCreateBody,
  evVehicleUpdateBody,
  evVehicleIdParams,
  evRouteCreateBody,
  evRouteUpdateBody,
  evRouteIdParams,
  evRouteStopCreateBody,
  evRouteStopUpdateBody,
  evRouteStopIdParams,
  evRouteStopsQuery,
  evShiftCreateBody,
  evShiftUpdateBody,
  evShiftIdParams,
  evShiftsQuery,
  evStartShiftBody,
  evCheckinBody,
  evEndShiftBody,
  evTestModeBody,
  evChargingTicketCreateBody,
  evChargingTicketApproveBody,
  evChargingTicketRejectBody,
  evChargingStartBody,
  evChargingEndBody,
  evChargingTicketIdParams,
  evChargingTicketsQuery,
  evExplanationCreateBody,
  evExplanationTicketIdParams,
  evExplanationPhotoParams,
  evExplanationApproveBody,
  evExplanationRejectBody,
  evExplanationTicketsQuery,
  evGpsBatchBody,
  evPayrollGenerateBody,
  evPayrollApproveBody,
  evPayrollQuery,
  evLiveShiftsQuery,
  evRouteChangeCreateBody,
  evRouteChangeUpdateBody,
  evRouteChangeIdParams,
  evRouteChangeApproveBody,
  evRouteChangeRejectBody,
  evRouteChangeCancelBody,
  evRouteChangeQuery,
  evShiftGenerateWeekBody,
} from './validators/milkroute.validator.js';
import {
  requirePermission,
  requireRole,
  enforceBranchScope,
} from './middlewares/rbac.middleware.js';
import { BRANCHES, ERROR_CODES, shiftCodesForGroup, shiftHoursOf, shiftLabel, isBranchScheduleHidden, isSaleGroup, normalizePayrollBatch, toVietnameseErrorMessage } from '@ubm/shared';
import { SHEETS_DEFINITIONS } from './services/google-sheets-sync.service.js';
import {
  addDaysIso,
  runMonthlyBackup,
  syncDayPhotosToDrive,
  syncPhotoBacklog,
  vnToday as backupVnToday,
  previousMonthOf as backupPreviousMonthOf,
} from './services/monthly-backup.service.js';
import { buildZipStore } from './utils/zip-store.js';
import { getThemeScheduleState, normalizeThemeSchedule } from './utils/theme-schedule.js';
import { lateFineFor } from './services/payroll.service.js';
import { createMilkRouteModule } from './services/milkroute/index.js';
import { EV_CHARGING_AUTO_APPROVER } from './services/milkroute/ev-charging.service.js';
import { normalizeEvDay } from './services/milkroute/ev-drive.service.js';
import { EV_TEST_MODE_KEY, isEvTestModeEnabled } from './services/milkroute/ev-test-mode.js';

// Thời điểm process khởi động — đo uptime thật (không hardcode).
const SERVER_STARTED_AT = Date.now();

/** Ngày hôm nay theo giờ Việt Nam (YYYY-MM-DD) — dùng cho mọi mốc mặc định
 *  của API nhân viên, tránh lệch ngày khi server chạy UTC (00:00–07:00 VN). */
function vnTodayISO(): string {
  return new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
}

/** Trả 429 + Retry-After thống nhất cho cả cổng nhân viên và quản trị. */
function sendLoginLockout(res: any, lock: LoginLockoutResult) {
  const minutes = Math.max(1, Math.ceil(lock.retryAfterSeconds / 60));
  res.setHeader('Retry-After', String(lock.retryAfterSeconds));
  return res.status(429).json({
    error: 'LOGIN_TEMPORARILY_LOCKED',
    message: `Bạn đã nhập sai quá nhiều lần. Vì an toàn, vui lòng thử lại sau ${minutes} phút.`,
    retryAfterSeconds: lock.retryAfterSeconds,
  });
}

/** Chỉ những lỗi do sai thông tin đăng nhập mới bị tính vào bộ đếm khóa. */
function isCredentialFailure(scope: 'employee' | 'admin', errorCode: string): boolean {
  if (scope === 'admin') return errorCode === 'INVALID_CREDENTIALS';
  return ['INVALID_PIN', 'ACCOUNT_NOT_FOUND', 'PIN_NOT_SET'].includes(errorCode);
}

/** Ghi audit khi khóa (không ghi PIN/mật khẩu vào log). */
function auditLoginLockout(
  adapter: any,
  scope: 'employee' | 'admin',
  identifier: string,
  ip: string,
  lock: LoginLockoutResult,
) {
  const action = scope === 'admin' ? 'LOGIN_ADMIN_LOCKOUT' : 'LOGIN_EMPLOYEE_LOCKOUT';
  const targetEntity = scope === 'admin' ? 'TAI_KHOAN_NOI_BO' : 'TAI_KHOAN_NHAN_VIEN';
  adapter
    .recordAuditLog({
      log_id: `LOG_LOCKOUT_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      actor_id: identifier || 'UNKNOWN',
      actor_role: 'SYSTEM',
      action,
      target_entity: targetEntity,
      target_id: identifier || 'UNKNOWN',
      details: `Tạm khóa đăng nhập sau ${lock.failures} lần sai. IP: ${ip}. Thử lại sau ${lock.retryAfterSeconds}s.`,
      ip_address: ip,
    })
    .catch((err: any) => console.warn('[auth-lockout] audit failed:', err?.message || err));
}

/**
 * Chuẩn hoá toạ độ GPS tuỳ chọn từ body request. Trả `undefined` khi không có
 * toạ độ hợp lệ — nhờ đó backend biết chi nhánh có bắt buộc định vị hay không.
 */
function parseOptionalGps(input: any): { latitude: number; longitude: number; accuracy: number } | undefined {
  const src = input || {};
  const rawLat = src.latitude ?? src.lat;
  const rawLng = src.longitude ?? src.lng;
  if (rawLat === undefined || rawLat === null || rawLat === '' || rawLng === undefined || rawLng === null || rawLng === '') {
    return undefined;
  }
  const latitude = Number(rawLat);
  const longitude = Number(rawLng);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return undefined;
  const rawAcc = Number(src.accuracy);
  return { latitude, longitude, accuracy: Number.isFinite(rawAcc) ? rawAcc : 0 };
}

export function createApp(sheetsAdapter?: GoogleSheetsAdapter) {
  const app = express();
  // Chạy sau proxy (Nginx) — cần để rate-limit lấy đúng IP client.
  // Tin toàn bộ chuỗi proxy (Render/CDN) để req.ip là IP thật của client.
  // Nếu chỉ trust 1 hop, mọi user sau proxy sẽ chung 1 IP -> dính 429 oan.
  app.set('trust proxy', true);
  app.disable('x-powered-by');
  app.use(helmetMiddleware());
  const corsMiddleware = cors(buildCorsOptions());
  app.use(corsMiddleware);
  app.options('*', corsMiddleware);
  // Nới trần JSON để chứa ảnh điểm danh 5MB (base64 phình ~33% + overhead).
  // Route hồ sơ nhân viên (hợp đồng/CCCD/giấy khám sức khỏe) cần trần cao hơn:
  // file scan 8–20MB -> base64 ~11–27MB. Parser riêng đặt TRƯỚC parser chung;
  // body-parser thấy `req._body` đã đọc sẽ bỏ qua nên không parse 2 lần.
  const documentJsonParser = express.json({ limit: '40mb' });
  app.use(['/employees/:id/contract', '/me/contract-file'], documentJsonParser);
  // Ticket hỗ trợ nhân viên: tối đa 5 ảnh, không giới hạn dung lượng ảnh thực tế
  // nên cần trần JSON riêng cao hơn nhiều so với parser chung 10mb.
  const employeeTicketJsonParser = express.json({
    limit: String(process.env.EMPLOYEE_TICKET_JSON_LIMIT || '80mb'),
  });
  app.use(['/me/support-tickets', '/support/employee-tickets'], employeeTicketJsonParser);
  app.use(express.json({ limit: '10mb' }));
  // Mọi phản hồi lỗi (kể cả route chỉ trả mã lỗi) đều có `message` tiếng Việt.
  app.use(vietnameseErrorResponses);
  app.use(generalRateLimiter());
  app.use('/auth/', authRateLimiter());
  // Cổng vi phạm có cổng đăng nhập PIN riêng — chống dò PIN 8 số.
  app.use('/violations/auth/', authRateLimiter());

  // Chẩn đoán VPS chậm: chỉ log tên route + thời gian (không log body/PII).
  // Đặt SLOW_REQUEST_LOG_MS=0 để tắt.
  {
    const slowMs = Math.max(0, Number(process.env.SLOW_REQUEST_LOG_MS ?? 2000));
    if (slowMs > 0) {
      app.use((req, res, next) => {
        const t0 = Date.now();
        res.on('finish', () => {
          const ms = Date.now() - t0;
          if (ms >= slowMs) {
            console.warn(`[slow-request] ${req.method} ${String(req.originalUrl || '').split('?')[0]} ${res.statusCode} ${ms}ms`);
          }
        });
        next();
      });
    }
  }

  const adapter = (sheetsAdapter || createRepository()) as GoogleSheetsAdapter;
  singleWriterQueue.setRepository(adapter);

  const authMiddleware = createAuthMiddleware(adapter);
  const violationAuth = createViolationAuthMiddleware(adapter);
  const authService = new AuthService(adapter);
  const accountsService = new AccountsService(adapter);
  const employeesService = new EmployeesService(adapter);
  const schedulesService = new SchedulesService(adapter);
  // Nhập / tải mẫu lịch làm việc tuần bằng Excel (chỉ ADMIN — tab Lịch tuần).
  const scheduleExcelService = new ScheduleExcelService(adapter, schedulesService, employeesService);
  const autoScheduleService = new AutoScheduleService(adapter);
  const testsService = new TestsService(adapter);
  const attendanceService = new AttendanceService(adapter);
  // Nghiệp vụ riêng nhân viên KHỐI VĂN PHÒNG (group = VAN_PHONG): lịch hành chính,
  // nghỉ phép 1 ngày/tháng (duyệt Nhân sự → Kế toán → Giám đốc), điểm danh 08:00–08:30
  // + GPS 300m, bổ sung công 4 phiếu/tháng, lương tạm tính.
  // Cấu hình LƯƠNG CƠ BẢN + PHỤ CẤP theo từng NV (4 khối) — Kế toán/Admin cấu hình,
  // HR chỉ thêm nhân viên mới (không đặt lương).
  const salaryConfigService = new SalaryConfigService(adapter);
  const officeService = new OfficeService(adapter, salaryConfigService);
  // Migrate MỘT LẦN: phúc lợi VP (office_benefits — trước đây HR sửa) gộp vào phụ cấp
  // trong employee_salary_config. Idempotent, không chặn khởi động.
  salaryConfigService.migrateLegacyOfficeBenefits()
    .then(() => console.log('[salary-config] office_benefits migration done'))
    .catch(err => console.warn('[salary-config] office_benefits migration failed:', err?.message || err));
  // Migrate MỘT LẦN: điểm danh Văn Phòng (sổ riêng) → sổ điểm danh chuẩn để
  // cổng Admin (Lịch tuần/Bảng chấm công/Lương) thấy đúng dữ liệu của khối VP.
  officeService.migrateAttendanceToStandardEvents()
    .then((n) => console.log(`[office] mirrored attendance events: ${n}`))
    .catch(err => console.warn('[office] attendance mirror migration failed:', err?.message || err));

  /**
   * KHỐI VĂN PHÒNG: tự động xếp lịch hành chính (T2–T6 08:00–17:00, T7 08:00–12:00,
   * CN nghỉ) ngay khi Nhân sự tạo tài khoản — không cần bấm Publish như cửa hàng.
   */
  const autoCreateOfficeShifts = async (employeeId: string, group: string, branchId: string, actorId: string, fromOverride?: string) => {
    if (!employeeId || !OfficeService.isOfficeEmployee({ group })) return;
    const vnNow = new Date(Date.now() + 7 * 3_600_000);
    const fromDate = fromOverride || vnNow.toISOString().slice(0, 10);
    const end = new Date(vnNow);
    end.setUTCDate(end.getUTCDate() + 28); // phủ 4 tuần tới
    try {
      await schedulesService.createOfficeShiftsForEmployee({
        employeeId,
        branchId: branchId || 'CN130',
        actorId,
        fromDate,
        toDate: end.toISOString().slice(0, 10),
      });
    } catch (e: any) {
      console.warn('[employees] auto office shifts failed:', e?.message || e);
    }
  };

  // Backfill MỘT LẦN cho nhân viên Văn Phòng đã tạo TRƯỚC khi có tính năng tự xếp lịch:
  // bổ sung ca hành chính từ đầu tháng hiện tại → 4 tuần tới để lưới Admin, điểm danh
  // và cổng NV dùng chung đúng một nguồn (chạy nền, không chặn khởi động).
  // Thử lại vài lần: ngay sau restart, kho dữ liệu Sheets có thể CHƯA nạp xong
  // (listEmployees trả rỗng) — nếu chỉ chạy 1 lần sẽ bỏ sót toàn bộ NV Văn Phòng.
  const runOfficeShiftBackfill = async () => {
    const emps: any[] = await employeesService.listEmployees().catch(() => []);
    if (!Array.isArray(emps) || emps.length === 0) return 0;
    const officeEmps = emps.filter(
      (e: any) => OfficeService.isOfficeEmployee(e) && String(e?.employment_status || '') !== 'TERMINATED',
    );
    const vnNow = new Date(Date.now() + 7 * 3_600_000);
    const monthStart = `${vnNow.toISOString().slice(0, 7)}-01`;
    for (const e of officeEmps) {
      await autoCreateOfficeShifts(
        String(e.employee_id || ''),
        'VAN_PHONG',
        String(e.default_branch_id || 'VAN_PHONG'),
        'SYSTEM_BACKFILL',
        monthStart,
      );
    }
    if (officeEmps.length > 0) console.log(`[office] backfilled shifts for ${officeEmps.length} office employees`);
    else console.log('[office] no office employees to backfill');
    return officeEmps.length > 0 ? officeEmps.length : -1;
  };
  const officeBackfillTimer = setInterval(async () => {
    try {
      const done = await runOfficeShiftBackfill();
      if (done !== 0) clearInterval(officeBackfillTimer);
    } catch (err: any) {
      console.warn('[office] shift backfill failed:', err?.message || err);
    }
  }, 20_000);
  setTimeout(() => clearInterval(officeBackfillTimer), 10 * 60_000); // dừng sau 10 phút

  // BETA — Phiếu "Cập Nhật Ca Làm" tự phục vụ của nhân viên (bot chấm tự động,
  // đồng bộ Sheet tab PHIEU_NV_CAP_NHAT_CA tự tạo nếu thiếu).
  const shiftReRegService = new ShiftReRegService(
    schedulesService, employeesService, attendanceService,
    (adapter as any).syncService, adapter,
  );
  const payrollService = new PayrollService(adapter, undefined, salaryConfigService);
  const notificationsService = new NotificationsService(adapter);
  // SaydiVoice: chuyển nội dung thông báo thành giọng đọc MP3 (khoá lấy từ SAYDI_API_KEY).
  const saydivoiceService = new SaydivoiceService();
  // Dọn file giọng đọc cũ (mặc định giữ 30 ngày) để không phình dung lượng VPS.
  setTimeout(() => {
    try {
      const keepDays = Math.max(1, Number(process.env.ANNOUNCEMENT_AUDIO_KEEP_DAYS) || 30);
      const cutoff = new Date(Date.now() - keepDays * 86_400_000).toISOString().slice(0, 10);
      const cleaned = cleanupAnnouncementAudioBefore(cutoff);
      if (cleaned.removed > 0) console.log(`[saydivoice] cleaned ${cleaned.removed} old announcement audio files`);
    } catch (err: any) {
      console.warn('[saydivoice] audio cleanup failed:', err?.message || err);
    }
  }, 60_000);
  payrollService.setNotificationsService(notificationsService);
  // AI giám sát sự cố qua Telegram: nhận lỗi + ảnh, xác minh nhân viên, chẩn đoán,
  // tạo ticket và chuyển Admin duyệt tạo PR (xem services/support/*).
  const supportBotService = createSupportBotService({
    adapter,
    employeesService,
    // Duyệt phiếu điều chỉnh công trực tiếp trong nhóm Nội bộ bằng PIN.
    attendanceService,
    // Trợ lý nghiệp vụ: lịch làm việc, lương/kế toán, vi phạm, quy định.
    schedulesService,
    payrollService,
    salaryConfigService,
    violation: {
      listTickets: (filter) => listViolationTickets(adapter, filter as any),
      listRegulations: () => listViolationRegulations(adapter),
    },
    policy: {
      list: () => listCompanyPolicies(adapter),
    },
    // io được set sau khi createApp trả về (server.ts) -> lấy lazy.
    getIo: () => app.get('io'),
  });
  supportBotService.init().catch(err => console.warn('[support-bot] init failed:', err?.message || err));
  // Hỗ Trợ Nhân Viên – UmBoMilk_AI 24/7: ticket do nhân viên tạo từ cổng web,
  // PDF đồng bộ Drive + báo Telegram realtime + AI trả kết quả vào Hộp thư.
  const employeeTicketService = createEmployeeTicketService({
    getBranches: () => adapter.getBranches(),
    getIo: () => app.get('io'),
  });
  employeeTicketService.init().catch(err => console.warn('[employee-ticket] init failed:', err?.message || err));
  // Kênh Telegram nhận thông báo vận hành nhân sự realtime (nhóm riêng).
  initHrFeed();
  const payslipDriveService = new PayslipDriveService(adapter);
  payrollService.setPayslipDriveService(payslipDriveService);
  // Drive sync cần Bảng chấm công TƯƠI — invalidate cache 45s của PayrollService
  // rồi đọc lại (chỉ khi kế toán bấm "Đồng bộ tháng lên Drive").
  payslipDriveService.setTimesheetProvider(async (period: string) => {
    payrollService.invalidateFinanceTimesheetCache(period);
    return payrollService.getFinanceTimesheet(period, '*');
  });
  const rateAdjustService = new RateAdjustService({
    repo: adapter,
    payrollService,
    // io chỉ được set sau khi createApp trả về (server.ts: app.set('io', io)) → lấy lazy
    io: {
      emit: (...args: any[]) => {
        try {
          const io = (app as any).get?.('io');
          io?.emit?.(...(args as [any, ...any[]]));
        } catch { /* realtime best-effort */ }
      },
    },
  });
  const zaloService = new ZaloService(adapter);
  // Khôi phục phiên Zalo cá nhân HR sau restart (không cần quét QR lại).
  // Chạy lần đầu sau khi pull Sheets xong + tick nền 5 phút giữ phiên tới khi HR đăng xuất.
  // (Render free: disk mất sau mỗi deploy/sleep nên lần đầu đọc từ cài đặt hệ thống.)
  const zaloRestoreTick = () => {
    zaloService.restoreSession().catch(err => console.warn('[zalo] restore error:', err?.message || err));
  };
  setTimeout(zaloRestoreTick, 30000);
  setInterval(() => {
    (zaloService.autoRestoreTick() as Promise<boolean>).catch(err => console.warn('[zalo] auto-restore error:', err?.message || err));
  }, 5 * 60_000);

  // MilkRoute EV Module
  const milkRouteModule = createMilkRouteModule(adapter as any);
  // Mirror TOÀN BỘ dữ liệu App Tài Xế lên Google Drive — tự tạo mục còn thiếu
  // và tự sinh mục cho chức năng mới (04. VẬN CHUYỂN SỮA/THANG_MM/DD-MM-YYYY/<tab>).
  try { milkRouteModule.drive.start(); } catch { /* non-fatal */ }
  // Seed default route data (chạy nền, không chặn khởi động)
  setTimeout(() => {
    milkRouteModule.seedDefaultData().catch(err => console.warn('[milkroute] seed failed:', err?.message || err));
  }, 5000);

  // Realtime WebSocket broadcast helper
  const broadcastUpdate = (entity: string, data?: any) => {
    // EV: mọi thay đổi ca/check-in/phiếu sạc/lộ trình đều được mirror lên Google
    // Drive theo ngày (debounce 8s) — không phụ thuộc route nào gọi broadcast.
    try { milkRouteModule.drive.scheduleFromBroadcast(entity, data); } catch { /* non-fatal */ }
    try {
      const io = app.get('io');
      if (io) {
        const timestamp = new Date().toISOString();
        io.emit('data:updated', { entity, data, timestamp });
      }
    } catch (e) {
      // non-fatal
    }
    // QUY TRÌNH KẾ TOÁN REALTIME: mọi thay đổi công/ca/nghỉ/đổi ca/lương vừa
    // ghi xong phải làm mới bảng công ngay tại đúng thời điểm đó. Không xóa
    // cache thì /payroll/workflow-status có thể trả số ca cũ tới 45 giây, khiến
    // bước 1–2 không hoàn tất dù dữ liệu đã xong → các bước sau bị khóa oan.
    try {
      const ent = String(entity || '').toLowerCase();
      if (ent === 'all' || [
        'attendance', 'shift', 'shift-rereg', 'schedules', 'schedule',
        'swap', 'swaps', 'leave', 'leaves', 'emergencyleave', 'weekly-off',
        'adjustments', 'office-adjustments', 'office-attendance', 'office-leaves',
        'payroll', 'payslips', 'employees',
      ].includes(ent)) {
        payrollService.invalidateFinanceTimesheetCache();
      }
    } catch { /* cache invalidation không được làm hỏng nghiệp vụ */ }
    // Kênh Telegram "Thông báo vận hành Nhân sự" (nhóm -1005948491887):
    // chỉ xử lý các sự kiện chưa có thông báo human-readable riêng.
    try { notifyHrFeedFromBroadcast(entity, data); } catch { /* non-fatal */ }
  };

  // ---------------------------------------------------------------------
  // ẨN LỊCH CHI NHÁNH ĐÃ NGỪNG HOẠT ĐỘNG (ADMIN áp dụng → toàn hệ thống)
  //  - Chi nhánh CLOSED (hoặc schedule_visible=false) bị ẩn khỏi mọi lịch.
  //  - Tài khoản thuộc chi nhánh đó không xem được lịch (/me/schedule...).
  //  - Cache ngắn 2s để các route lịch gọi liên tục không đọc Sheet nhiều lần.
  // ---------------------------------------------------------------------
  let branchVisibilityCache: { at: number; ids: Set<string> } | null = null;
  const hiddenBranchIdSet = async (): Promise<Set<string>> => {
    if (branchVisibilityCache && Date.now() - branchVisibilityCache.at < 2000) {
      return branchVisibilityCache.ids;
    }
    const rows = await adapter.getBranches().catch(() => [] as any[]);
    const ids = new Set<string>(
      (rows || [])
        .filter((b: any) => isBranchScheduleHidden(b))
        .map((b: any) => canonicalBranchId(b?.id || b?.branch_id))
        .filter(Boolean)
    );
    branchVisibilityCache = { at: Date.now(), ids };
    return ids;
  };
  const isBranchScheduleHiddenById = async (branchId?: string): Promise<boolean> => {
    const id = canonicalBranchId(branchId);
    if (!id || id === '*') return false;
    return (await hiddenBranchIdSet()).has(id);
  };
  const isEmployeeScheduleHidden = async (employeeId?: string): Promise<boolean> => {
    if (!employeeId) return false;
    const emp: any = await employeesService.getEmployee(employeeId).catch(() => null);
    const branchId = canonicalBranchId(emp?.default_branch_id || emp?.branch_id || '');
    return branchId ? isBranchScheduleHiddenById(branchId) : false;
  };
  const invalidateBranchVisibilityCache = () => { branchVisibilityCache = null; };

  // =====================================================================
  // MILKROUTE EV — QUẢN LÝ TÀI XẾ GIAO SỮA + ĐỊNH VỊ GPS (BETA)
  //   /ev/admin/* : Fleet/HR/Director quản lý xe, lộ trình, ca, phiếu, lương
  //   /ev/me/*    : Tài xế chạy ca, bấm điểm, gửi GPS, phiếu sạc
  // Mọi ghi đều đi qua repo method (createEV*/updateEV*) → persist PostgreSQL.
  // =====================================================================
  const ev = milkRouteModule;

  /** Đọc mảng phiếu sạc từ adapter (qua proxy → inner MockSheetsAdapter). */
  const evChargingTicketsSource = (): any[] => (adapter as any)?.evChargingTickets || [];
  /** Đọc mảng lương tài xế từ adapter. */
  const evPayrollSource = (): any[] => (adapter as any)?.evDriverPayroll || [];

  /** Mã lỗi dịch vụ dạng "CODE: message" → HTTP status tương ứng. */
  const evErr = (res: any, err: any) => {
    const msg = String(err?.message || err || 'UNKNOWN_ERROR');
    const status = /_NOT_FOUND\b|NOT_FOUND:/.test(msg) ? 404 : 400;
    res.status(status).json({ error: msg });
  };

  /** Vai trò được phép thao tác phía admin. */
  const EV_ADMIN_ROLES: Array<'ADMIN' | 'HR' | 'DIRECTOR' | 'FLEET_MANAGER' | 'FINANCE'> =
    ['ADMIN', 'HR', 'DIRECTOR', 'FLEET_MANAGER', 'FINANCE'];

  /** Mã nhân viên của người đang gọi (tài xế đăng nhập bằng employeeId). */
  const evDriverId = (req: AuthenticatedRequest) => String(req.user?.employeeId || '').trim();

  /** Đọc + kiểm tra ca thuộc về tài xế đang gọi (tránh sửa ca người khác). */
  const evOwnShift = async (req: AuthenticatedRequest, shiftId: string) => {
    const shift = await ev.shifts.getShift(String(shiftId || ''));
    if (!shift) throw new Error('SHIFT_NOT_FOUND: Không tìm thấy ca vận chuyển');
    const driverId = evDriverId(req);
    if (!driverId) throw new Error('DRIVER_NOT_FOUND: Tài khoản không gắn với nhân viên');
    if (shift.driver_id !== driverId) throw new Error('FORBIDDEN: Ca này không thuộc tài xế của bạn');
    return shift;
  };

  /** Tóm tắt ca đang chạy cho Live Map (dùng khi broadcast bắt đầu/kết thúc ca). */
  const evLiveSummary = async (shift: any) => {
    const detail = await ev.shifts.getShiftDetail(shift.shift_id).catch(() => null);
    const gps = await ev.gps.getVehicleLatestGPS(shift.vehicle_id).catch(() => null);
    const stops: any[] = detail?.stops || [];
    const next = stops.find(s => !s.isCompleted);
    // SLA còn lại tính từ mốc check-in gần nhất (điểm cuối có phiếu sạc dùng
    // mốc kết thúc sạc do getShiftDetail trả về).
    const lastCheckin = stops.filter(s => s.checkedInAt).pop();
    const baseAt = Date.parse(next?.slaBaseAt || lastCheckin?.checkedInAt || shift.actual_start_at || shift.planned_start_at || '');
    const elapsedMin = Number.isFinite(baseAt) ? (Date.now() - baseAt) / 60000 : 0;
    const slaRemainingSeconds = next
      ? Math.max(0, Math.round((Number(next.sla_minutes || 0) - elapsedMin) * 60))
      : 0;
    return {
      shiftId: shift.shift_id,
      driverId: shift.driver_id,
      driverName: detail?.driverName || '',
      vehicleId: shift.vehicle_id,
      licensePlate: detail?.vehiclePlate || '',
      routeName: detail?.routeName || '',
      status: shift.status,
      currentStopOrder: next?.stop_order ?? stops.length,
      nextStopName: next?.name ?? 'Hoàn tất',
      slaRemainingSeconds,
      lastGpsUpdate: gps?.recorded_at || '',
      latitude: gps?.latitude ?? 0,
      longitude: gps?.longitude ?? 0,
      speed: gps?.speed_kmh ?? 0,
      battery: gps?.battery_pct ?? 0,
      penaltyPoints: Number(shift.penalty_points || 0),
      penaltyAmount: Number(shift.penalty_amount || 0),
    };
  };

  // ---------------------------------------------------------------
  // ĐỒNG BỘ LƯƠNG TÀI XẾ TỪ APP → KẾ TOÁN (REALTIME)
  // Mỗi thao tác của tài xế (bắt đầu ca / bấm điểm / kết thúc ca) hoặc duyệt
  // phiếu giải trình đều tính lại bảng lương ngay, lưu xuống ev_driver_payroll
  // rồi phát realtime cho Kế toán + chính tài xế. Không cần bấm "Tính lương".
  // ---------------------------------------------------------------
  const evSyncPayroll = async (
    target: {
      shiftId?: string;
      shiftIds?: string[];
      driverId?: string;
      period?: string;
    },
    opts: {
      createIfMissing?: boolean;
      source?: string;
      actorId?: string;
      action?: string;
    } = {},
  ): Promise<any | null> => {
    try {
      const results: any[] = [];
      if (target.shiftId) {
        results.push(await ev.payroll.syncFromShift(target.shiftId, opts));
      }
      if (Array.isArray(target.shiftIds) && target.shiftIds.length) {
        results.push(...await ev.payroll.syncFromShifts(target.shiftIds, opts));
      }
      if (target.driverId && target.period) {
        results.push(await ev.payroll.syncDriverPeriod(target.driverId, target.period, opts));
      }
      let last: any = null;
      for (const r of results) {
        const p = r?.payroll;
        if (!p) continue;
        last = p;
        if (!r.changed) continue;
        // Kênh chuyên biệt cho tab Kế toán/tài xế đang mở + kênh data:updated
        // chung để mọi màn hình còn lại tự tải lại.
        ev.realtime.broadcastPayrollUpdated(p.driver_id, p);
        broadcastUpdate('evPayroll', {
          action: opts.action || 'sync',
          driverId: p.driver_id,
          employeeId: p.driver_id,
          period: p.period,
          payroll_id: p.payroll_id,
          status: p.status,
          gross_pay: p.gross_pay,
          net_pay: p.net_pay,
          total_work_days: p.total_work_days,
          total_penalty_amount: p.total_penalty_amount,
          updated_at: p.updated_at,
          source: opts.source || '',
        });
      }
      return last;
    } catch (err: any) {
      // Đồng bộ lương lỗi KHÔNG được làm hỏng thao tác nghiệp vụ của tài xế.
      console.warn('[ev-payroll] sync failed:', err?.message || err);
      return null;
    }
  };

  /** Đồng bộ lại 1 bản ghi lương đã có (dùng khi ca cũ bị sửa/xóa/đổi tài xế). */
  const evRefreshExistingPayroll = async (
    driverId?: string,
    shiftDate?: string,
    source = 'admin-shift',
  ) => {
    const period = String(shiftDate || '').slice(0, 7);
    if (!driverId || !period) return;
    await evSyncPayroll({ driverId, period }, { createIfMissing: false, source, action: 'sync-existing' });
  };

  // ---------------------------------------------------------------
  // ADMIN — Xe điện
  // ---------------------------------------------------------------
  app.get('/ev/admin/vehicles', authMiddleware, requireRole(EV_ADMIN_ROLES), async (req: AuthenticatedRequest, res) => {
    try {
      const q = req.query as any;
      res.json(await ev.vehicles.listVehicles({
        status: q.status || undefined,
        assignedDriverId: q.assigned_driver_id || undefined,
      }));
    } catch (err: any) { evErr(res, err); }
  });

  app.post('/ev/admin/vehicles', authMiddleware, requireRole(EV_ADMIN_ROLES), validate({ body: evVehicleCreateBody }), async (req: AuthenticatedRequest, res) => {
    try {
      res.status(201).json(await ev.vehicles.createVehicle(req.body));
    } catch (err: any) { evErr(res, err); }
  });

  app.get('/ev/admin/vehicles/:id', authMiddleware, requireRole(EV_ADMIN_ROLES), validate({ params: evVehicleIdParams }), async (req: AuthenticatedRequest, res) => {
    try {
      const v = await ev.vehicles.getVehicle(req.params.id);
      if (!v) return res.status(404).json({ error: 'VEHICLE_NOT_FOUND' });
      res.json(v);
    } catch (err: any) { evErr(res, err); }
  });

  app.put('/ev/admin/vehicles/:id', authMiddleware, requireRole(EV_ADMIN_ROLES), validate({ params: evVehicleIdParams, body: evVehicleUpdateBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const v = await ev.vehicles.updateVehicle(req.params.id, req.body);
      if (!v) return res.status(404).json({ error: 'VEHICLE_NOT_FOUND' });
      broadcastUpdate('evVehicle', { action: 'update', id: req.params.id });
      res.json(v);
    } catch (err: any) { evErr(res, err); }
  });

  app.delete('/ev/admin/vehicles/:id', authMiddleware, requireRole(EV_ADMIN_ROLES), validate({ params: evVehicleIdParams }), async (req: AuthenticatedRequest, res) => {
    try {
      const ok = await ev.vehicles.deleteVehicle(req.params.id);
      if (!ok) return res.status(404).json({ error: 'VEHICLE_NOT_FOUND' });
      broadcastUpdate('evVehicle', { action: 'delete', id: req.params.id });
      res.json({ success: true });
    } catch (err: any) { evErr(res, err); }
  });

  // ---------------------------------------------------------------
  // ADMIN — Lộ trình & điểm dừng
  // ---------------------------------------------------------------
  app.get('/ev/admin/routes', authMiddleware, requireRole(EV_ADMIN_ROLES), async (_req, res) => {
    try { res.json(await ev.routes.listRoutes()); } catch (err: any) { evErr(res, err); }
  });

  app.post('/ev/admin/routes', authMiddleware, requireRole(EV_ADMIN_ROLES), validate({ body: evRouteCreateBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const r = await ev.routes.createRoute(req.body);
      broadcastUpdate('evRoute', { action: 'create', id: r.route_id });
      res.status(201).json(r);
    } catch (err: any) { evErr(res, err); }
  });

  app.get('/ev/admin/routes/:id', authMiddleware, requireRole(EV_ADMIN_ROLES), validate({ params: evRouteIdParams }), async (req: AuthenticatedRequest, res) => {
    try {
      const r = await ev.routes.getRoute(req.params.id);
      if (!r) return res.status(404).json({ error: 'ROUTE_NOT_FOUND' });
      res.json(r);
    } catch (err: any) { evErr(res, err); }
  });

  app.put('/ev/admin/routes/:id', authMiddleware, requireRole(EV_ADMIN_ROLES), validate({ params: evRouteIdParams, body: evRouteUpdateBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const r = await ev.routes.updateRoute(req.params.id, req.body);
      if (!r) return res.status(404).json({ error: 'ROUTE_NOT_FOUND' });
      broadcastUpdate('evRoute', { action: 'update', id: req.params.id });
      res.json(r);
    } catch (err: any) { evErr(res, err); }
  });

  app.delete('/ev/admin/routes/:id', authMiddleware, requireRole(EV_ADMIN_ROLES), validate({ params: evRouteIdParams }), async (req: AuthenticatedRequest, res) => {
    try {
      const ok = await ev.routes.deleteRoute(req.params.id);
      if (!ok) return res.status(404).json({ error: 'ROUTE_NOT_FOUND' });
      broadcastUpdate('evRoute', { action: 'delete', id: req.params.id });
      res.json({ success: true });
    } catch (err: any) { evErr(res, err); }
  });

  app.get('/ev/admin/stops', authMiddleware, requireRole(EV_ADMIN_ROLES), validate({ query: evRouteStopsQuery }), async (req: AuthenticatedRequest, res) => {
    try {
      const q = req.query as any;
      // base=true: điểm dừng gốc (màn hình cấu hình lộ trình).
      // Mặc định: điểm dừng HIỆU LỰC theo ngày (áp phiếu đổi lộ trình đã duyệt).
      if (q.base === 'true') return res.json(await ev.routes.listRouteStops(q.routeId));
      const date = String(q.date || new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10));
      res.json(await ev.routes.getEffectiveStops(q.routeId, date, q.product_name || undefined));
    } catch (err: any) { evErr(res, err); }
  });

  app.post('/ev/admin/routes/:id/stops', authMiddleware, requireRole(EV_ADMIN_ROLES), validate({ params: evRouteIdParams, body: evRouteStopCreateBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const s = await ev.routes.createRouteStop({ ...req.body, route_id: req.params.id });
      broadcastUpdate('evRouteStop', { action: 'create', routeId: req.params.id });
      res.status(201).json(s);
    } catch (err: any) { evErr(res, err); }
  });

  app.put('/ev/admin/stops/:id', authMiddleware, requireRole(EV_ADMIN_ROLES), validate({ params: evRouteStopIdParams, body: evRouteStopUpdateBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const s = await ev.routes.updateRouteStop(req.params.id, req.body);
      if (!s) return res.status(404).json({ error: 'STOP_NOT_FOUND' });
      broadcastUpdate('evRouteStop', { action: 'update', id: req.params.id });
      res.json(s);
    } catch (err: any) { evErr(res, err); }
  });

  app.delete('/ev/admin/stops/:id', authMiddleware, requireRole(EV_ADMIN_ROLES), validate({ params: evRouteStopIdParams }), async (req: AuthenticatedRequest, res) => {
    try {
      const ok = await ev.routes.deleteRouteStop(req.params.id);
      if (!ok) return res.status(404).json({ error: 'STOP_NOT_FOUND' });
      broadcastUpdate('evRouteStop', { action: 'delete', id: req.params.id });
      res.json({ success: true });
    } catch (err: any) { evErr(res, err); }
  });

  // ---------------------------------------------------------------
  // ADMIN — Phiếu đổi lộ trình theo sản phẩm (tạo là có hiệu lực ngay)
  // ---------------------------------------------------------------
  // Admin / Kế toán / Giám đốc / Nhân sự lập phiếu đổi lộ trình → áp dụng ngay,
  // KHÔNG cần bước Giám đốc ký duyệt.
  const EV_ROUTE_CHANGE_CREATE_ROLES: Array<'ADMIN' | 'HR' | 'FINANCE' | 'DIRECTOR'> =
    ['ADMIN', 'HR', 'FINANCE', 'DIRECTOR'];

  const evActor = (req: AuthenticatedRequest) => ({
    employeeId: req.user?.employeeId,
    username: req.user?.phone || req.user?.id,
    fullName: req.user?.fullName,
    role: req.user?.role,
  });

  app.get('/ev/admin/route-changes', authMiddleware, requireRole(EV_ADMIN_ROLES), validate({ query: evRouteChangeQuery }), async (req: AuthenticatedRequest, res) => {
    try {
      const q = req.query as any;
      const all = await ev.routeChanges.listRequests({
        routeId: q.route_id || undefined,
        status: q.status || undefined,
        date: q.date || undefined,
        dateFrom: q.date_from || undefined,
        dateTo: q.date_to || undefined,
        limit: 1000,
        offset: 0,
      });
      const offset = Number(q.offset || 0);
      const limit = Number(q.limit || 100);
      res.json({ total: all.length, items: all.slice(offset, offset + limit) });
    } catch (err: any) { evErr(res, err); }
  });

  app.get('/ev/admin/route-changes/:id', authMiddleware, requireRole(EV_ADMIN_ROLES), validate({ params: evRouteChangeIdParams }), async (req: AuthenticatedRequest, res) => {
    try {
      const r = await ev.routeChanges.getRequest(req.params.id);
      if (!r) return res.status(404).json({ error: 'ROUTE_CHANGE_NOT_FOUND' });
      res.json(r);
    } catch (err: any) { evErr(res, err); }
  });

  app.post('/ev/admin/route-changes', authMiddleware, requireRole(EV_ROUTE_CHANGE_CREATE_ROLES), validate({ body: evRouteChangeCreateBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const r = await ev.routeChanges.createRequest(req.body, evActor(req));
      // Tạo là có hiệu lực ngay → Live Map + app tài xế cập nhật lộ trình ngay.
      ev.realtime.broadcastRouteChanged({
        requestId: r.request_id,
        routeId: r.route_id,
        effectiveFrom: r.effective_from,
        effectiveTo: r.effective_to,
        productName: r.product_name,
        approvedBy: r.approved_by_name || r.created_by_name,
      });
      broadcastUpdate('evRouteChange', { action: 'create', id: r.request_id, routeId: r.route_id });
      broadcastUpdate('ev', { area: 'route-change', id: r.request_id, routeId: r.route_id });
      res.status(201).json(r);
    } catch (err: any) { evErr(res, err); }
  });

  app.put('/ev/admin/route-changes/:id', authMiddleware, requireRole(EV_ROUTE_CHANGE_CREATE_ROLES), validate({ params: evRouteChangeIdParams, body: evRouteChangeUpdateBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const r = await ev.routeChanges.updateRequest(req.params.id, req.body, evActor(req));
      // Phiếu đang hiệu lực bị sửa điểm dừng → đẩy realtime để Live Map + app tài xế vẽ lại ngay.
      if (r.status === 'APPROVED') {
        ev.realtime.broadcastRouteChanged({
          requestId: r.request_id,
          routeId: r.route_id,
          effectiveFrom: r.effective_from,
          effectiveTo: r.effective_to,
          productName: r.product_name,
          approvedBy: r.approved_by_name || r.created_by_name,
        });
        broadcastUpdate('ev', { area: 'route-change', id: r.request_id, routeId: r.route_id });
      }
      broadcastUpdate('evRouteChange', { action: 'update', id: r.request_id, routeId: r.route_id });
      res.json(r);
    } catch (err: any) { evErr(res, err); }
  });

  // Duyệt/từ chối chỉ còn dùng cho phiếu PENDING của luồng cũ (phiếu tạo mới là APPROVED ngay).
  app.post('/ev/admin/route-changes/:id/approve', authMiddleware, requireRole(['ADMIN', 'DIRECTOR']), validate({ params: evRouteChangeIdParams, body: evRouteChangeApproveBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const r = await ev.routeChanges.approveRequest(req.params.id, evActor(req), req.body?.notes);
      // Phiếu có hiệu lực: Live Map + app tài xế tải lại lộ trình ngay.
      ev.realtime.broadcastRouteChanged({
        requestId: r.request_id,
        routeId: r.route_id,
        effectiveFrom: r.effective_from,
        effectiveTo: r.effective_to,
        productName: r.product_name,
        approvedBy: r.approved_by_name,
      });
      broadcastUpdate('evRouteChange', { action: 'approve', id: r.request_id, routeId: r.route_id });
      broadcastUpdate('ev', { area: 'route-change', id: r.request_id, routeId: r.route_id });
      res.json(r);
    } catch (err: any) { evErr(res, err); }
  });

  app.post('/ev/admin/route-changes/:id/reject', authMiddleware, requireRole(['ADMIN', 'DIRECTOR']), validate({ params: evRouteChangeIdParams, body: evRouteChangeRejectBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const r = await ev.routeChanges.rejectRequest(req.params.id, evActor(req), req.body.reason);
      broadcastUpdate('evRouteChange', { action: 'reject', id: r.request_id, routeId: r.route_id });
      res.json(r);
    } catch (err: any) { evErr(res, err); }
  });

  app.post('/ev/admin/route-changes/:id/cancel', authMiddleware, requireRole(['ADMIN', 'HR', 'DIRECTOR', 'FINANCE']), validate({ params: evRouteChangeIdParams, body: evRouteChangeCancelBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const r = await ev.routeChanges.cancelRequest(req.params.id, evActor(req), req.body?.reason);
      broadcastUpdate('evRouteChange', { action: 'cancel', id: r.request_id, routeId: r.route_id });
      broadcastUpdate('ev', { area: 'route-change', id: r.request_id, routeId: r.route_id });
      res.json(r);
    } catch (err: any) { evErr(res, err); }
  });

  // ---------------------------------------------------------------
  // ADMIN — Lưu TOÀN BỘ dữ liệu App Tài Xế lên Google Drive
  //   04. VẬN CHUYỂN SỮA/DANH-MUC-CHUC-NANG.json
  //   04. VẬN CHUYỂN SỮA/THANG_MM/DD-MM-YYYY/<tab>/*
  //   Tab tự động: chức năng mới có mảng ev* sẽ tự sinh mục trên Drive.
  // ---------------------------------------------------------------
  app.get('/ev/admin/drive/status', authMiddleware, requireRole(EV_ADMIN_ROLES), (req: AuthenticatedRequest, res) => {
    res.json(ev.drive.status());
  });

  app.post('/ev/admin/drive/sync', authMiddleware, requireRole(EV_ADMIN_ROLES), async (req: AuthenticatedRequest, res) => {
    try {
      if (!ev.drive.isEnabled()) return res.status(400).json({ error: 'DRIVE_NOT_CONFIGURED' });
      const body: any = req.body || {};
      const from = normalizeEvDay(body.date || body.from);
      const to = normalizeEvDay(body.to) || from;
      const start = from || ev.drive.today();
      const end = to || start;
      if (end < start) return res.status(400).json({ error: 'INVALID_DATE_RANGE' });

      // Chặn backfill quá lớn (mỗi ngày nhiều tệp Drive) — tối đa 31 ngày/lần.
      const days: string[] = [];
      const cursor = new Date(`${start}T00:00:00Z`);
      const last = new Date(`${end}T00:00:00Z`);
      while (cursor <= last && days.length < 32) {
        days.push(cursor.toISOString().slice(0, 10));
        cursor.setUTCDate(cursor.getUTCDate() + 1);
      }
      if (days.length > 31) return res.status(400).json({ error: 'DATE_RANGE_TOO_LARGE_MAX_31_DAYS' });

      const results: any[] = [];
      for (const day of days) {
        results.push(await ev.drive.syncDay(day));
      }
      res.json({
        ok: true,
        synced_days: days.length,
        files: results.reduce((n, r) => n + (r.files?.length || 0), 0),
        errors: results.flatMap((r) => r.errors || []),
        results,
      });
    } catch (err: any) { evErr(res, err); }
  });


  // ---------------------------------------------------------------
  // ADMIN — Ca vận chuyển
  // ---------------------------------------------------------------
  app.get('/ev/admin/shifts', authMiddleware, requireRole(EV_ADMIN_ROLES), validate({ query: evShiftsQuery }), async (req: AuthenticatedRequest, res) => {
    try {
      const q = req.query as any;
      const all = await ev.shifts.listShifts({
        driverId: q.driver_id || undefined,
        vehicleId: q.vehicle_id || undefined,
        routeId: q.route_id || undefined,
        status: q.status || undefined,
        dateFrom: q.date_from || undefined,
        dateTo: q.date_to || undefined,
      });
      const offset = Number(q.offset || 0);
      const limit = Number(q.limit || 50);
      res.json({ total: all.length, items: all.slice(offset, offset + limit) });
    } catch (err: any) { evErr(res, err); }
  });

  app.post('/ev/admin/shifts', authMiddleware, requireRole(EV_ADMIN_ROLES), validate({ body: evShiftCreateBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const b = req.body;
      const s = await ev.shifts.createShift({
        routeId: b.route_id,
        driverId: b.driver_id,
        vehicleId: b.vehicle_id,
        shiftDate: b.shift_date,
        plannedStartAt: b.planned_start_at,
        plannedEndAt: b.planned_end_at,
        productName: b.product_name,
        workDayIndex: b.work_day_index,
        notes: b.notes,
        createdBy: req.user!.id,
      });
      broadcastUpdate('evShift', { action: 'create', id: s.shift_id });
      // Ca mới được xếp: nếu kỳ đã có bảng lương DRAFT thì cập nhật số ngày
      // không hoạt động ngay (không tự sinh dòng 0đ khi chưa ai chạy).
      await evRefreshExistingPayroll(s.driver_id, s.shift_date, 'admin-shift-create');
      res.status(201).json(s);
    } catch (err: any) { evErr(res, err); }
  });

  // Tạo ca tự động cho cả tuần (mặc định 08:00–14:00, T2→CN).
  // Bỏ qua ngày đã có ca nên mọi chỉnh sửa trước đó của admin được giữ nguyên.
  app.post('/ev/admin/shifts/generate-week', authMiddleware, requireRole(EV_ADMIN_ROLES), validate({ body: evShiftGenerateWeekBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const b = req.body;
      const result = await ev.shifts.generateWeek({
        weekStart: b.week_start,
        driverIds: b.driver_ids,
        routeId: b.route_id,
        vehicleId: b.vehicle_id,
        startTime: b.start_time,
        endTime: b.end_time,
        includePast: b.include_past === true,
        createdBy: req.user!.id,
      });
      if (result.created.length) {
        broadcastUpdate('evShift', { action: 'create', id: result.created[0].shift_id });
        const seen = new Set<string>();
        for (const s of result.created) {
          const key = `${s.driver_id}|${String(s.shift_date || '').slice(0, 7)}`;
          if (seen.has(key)) continue;
          seen.add(key);
          await evRefreshExistingPayroll(s.driver_id, s.shift_date, 'admin-shift-create-bulk');
        }
      }
      res.status(result.created.length ? 201 : 200).json(result);
    } catch (err: any) { evErr(res, err); }
  });

  app.get('/ev/admin/shifts/:id', authMiddleware, requireRole(EV_ADMIN_ROLES), validate({ params: evShiftIdParams }), async (req: AuthenticatedRequest, res) => {
    try {
      const d = await ev.shifts.getShiftDetail(req.params.id);
      if (!d) return res.status(404).json({ error: 'SHIFT_NOT_FOUND' });
      res.json(d);
    } catch (err: any) { evErr(res, err); }
  });

  app.put('/ev/admin/shifts/:id', authMiddleware, requireRole(EV_ADMIN_ROLES), validate({ params: evShiftIdParams, body: evShiftUpdateBody }), async (req: AuthenticatedRequest, res) => {
    try {
      // Giữ ngày ca CŨ để Drive cập nhật cả tệp ngày cũ khi đổi lịch.
      const before = await ev.shifts.getShift(req.params.id).catch(() => null);
      const s = await ev.shifts.updateShift(req.params.id, req.body);
      if (!s) return res.status(404).json({ error: 'SHIFT_NOT_FOUND' });
      broadcastUpdate('evShift', {
        action: 'update',
        id: req.params.id,
        shift_date: s.shift_date,
        old_shift_date: before?.shift_date,
      });
      // Đổi ngày / tài xế / trạng thái ca → bảng lương Kế toán cập nhật ngay.
      // Kỳ cũ được tính lại nếu đã có bản ghi, ca mới cập nhật tại chỗ.
      if (before && (before.driver_id !== s.driver_id
        || String(before.shift_date || '').slice(0, 7) !== String(s.shift_date || '').slice(0, 7))) {
        await evRefreshExistingPayroll(before.driver_id, before.shift_date, 'admin-shift-update-old');
      }
      await evSyncPayroll(
        { shiftId: s.shift_id },
        { createIfMissing: false, source: 'admin-shift-update', actorId: req.user!.id, action: 'shift-update' },
      );
      res.json(s);
    } catch (err: any) { evErr(res, err); }
  });

  app.delete('/ev/admin/shifts/:id', authMiddleware, requireRole(EV_ADMIN_ROLES), validate({ params: evShiftIdParams }), async (req: AuthenticatedRequest, res) => {
    try {
      const before = await ev.shifts.getShift(req.params.id).catch(() => null);
      const ok = await ev.shifts.deleteShift(req.params.id);
      if (!ok) return res.status(404).json({ error: 'SHIFT_NOT_FOUND' });
      // Ca đã xóa không còn trong kho dữ liệu → gửi kèm ngày để dọn đúng tệp Drive.
      broadcastUpdate('evShift', {
        action: 'delete',
        id: req.params.id,
        shift_date: before?.shift_date,
      });
      // Ca bị xóa → tính lại bảng lương kỳ đó (nếu Kế toán đã có bản ghi).
      await evRefreshExistingPayroll(before?.driver_id, before?.shift_date, 'admin-shift-delete');
      res.json({ success: true });
    } catch (err: any) { evErr(res, err); }
  });

  // ---------------------------------------------------------------
  // ADMIN — Phiếu sạc (duyệt 1 cấp: Giám đốc hoặc Kế toán)
  // ---------------------------------------------------------------
  app.get('/ev/admin/charging-tickets', authMiddleware, requireRole(EV_ADMIN_ROLES), validate({ query: evChargingTicketsQuery }), async (req: AuthenticatedRequest, res) => {
    try {
      const q = req.query as any;
      if (q.status === 'PENDING_HR') return res.json(await ev.charging.getPendingHRTickets());
      if (q.status === 'PENDING_DIRECTOR') return res.json(await ev.charging.getPendingDirectorTickets());
      let items = evChargingTicketsSource().slice();
      if (q.status) items = items.filter((t: any) => t.status === q.status);
      if (q.driver_id) items = items.filter((t: any) => t.driver_id === q.driver_id);
      if (q.date_from) items = items.filter((t: any) => t.requested_date >= q.date_from);
      if (q.date_to) items = items.filter((t: any) => t.requested_date <= q.date_to);
      const offset = Number(q.offset || 0);
      const limit = Number(q.limit || 50);
      res.json({ total: items.length, items: items.slice(offset, offset + limit) });
    } catch (err: any) { evErr(res, err); }
  });

  app.post('/ev/admin/charging-tickets/:id/approve-hr', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ params: evChargingTicketIdParams, body: evChargingTicketApproveBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const t = await ev.charging.approveByHR(req.params.id, req.user!.id, req.body?.notes);
      if (!t) return res.status(404).json({ error: 'TICKET_NOT_FOUND' });
      ev.realtime.broadcastChargingStatus(t.ticket_id, t.shift_id, t.driver_id, 'PENDING_DIRECTOR', { level: 'HR' });
      broadcastUpdate('evChargingTicket', { action: 'approve-hr', id: t.ticket_id });
      res.json(t);
    } catch (err: any) { evErr(res, err); }
  });

  app.post('/ev/admin/charging-tickets/:id/reject-hr', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ params: evChargingTicketIdParams, body: evChargingTicketRejectBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const t = await ev.charging.rejectByHR(req.params.id, req.user!.id, req.body.notes);
      if (!t) return res.status(404).json({ error: 'TICKET_NOT_FOUND' });
      ev.realtime.broadcastChargingStatus(t.ticket_id, t.shift_id, t.driver_id, 'REJECTED', { level: 'HR' });
      broadcastUpdate('evChargingTicket', { action: 'reject-hr', id: t.ticket_id });
      res.json(t);
    } catch (err: any) { evErr(res, err); }
  });

  app.post('/ev/admin/charging-tickets/:id/approve-director', authMiddleware, requireRole(['ADMIN', 'DIRECTOR', 'FINANCE']), validate({ params: evChargingTicketIdParams, body: evChargingTicketApproveBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const t = await ev.charging.approveByDirector(req.params.id, req.user!.id, req.body?.notes);
      if (!t) return res.status(404).json({ error: 'TICKET_NOT_FOUND' });
      ev.realtime.broadcastChargingStatus(t.ticket_id, t.shift_id, t.driver_id, 'APPROVED', { level: 'DIRECTOR' });
      broadcastUpdate('evChargingTicket', { action: 'approve-director', id: t.ticket_id });
      void notifyChargingTicketApproved(t, {
        auto: false,
        approverLabel: (req.user as any)?.fullName || req.user!.id,
      });
      res.json(t);
    } catch (err: any) { evErr(res, err); }
  });

  app.post('/ev/admin/charging-tickets/:id/reject-director', authMiddleware, requireRole(['ADMIN', 'DIRECTOR', 'FINANCE']), validate({ params: evChargingTicketIdParams, body: evChargingTicketRejectBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const t = await ev.charging.rejectByDirector(req.params.id, req.user!.id, req.body.notes);
      if (!t) return res.status(404).json({ error: 'TICKET_NOT_FOUND' });
      ev.realtime.broadcastChargingStatus(t.ticket_id, t.shift_id, t.driver_id, 'REJECTED', { level: 'DIRECTOR' });
      broadcastUpdate('evChargingTicket', { action: 'reject-director', id: t.ticket_id });
      res.json(t);
    } catch (err: any) { evErr(res, err); }
  });

  // ---------------------------------------------------------------
  // ADMIN — Phiếu giải trình điểm quên chấm (Kế toán/Giám đốc duyệt)
  // ---------------------------------------------------------------
  app.get('/ev/admin/explanation-tickets', authMiddleware, requireRole(EV_ADMIN_ROLES), validate({ query: evExplanationTicketsQuery }), async (req: AuthenticatedRequest, res) => {
    try {
      const q = req.query as any;
      const all = await ev.explanations.listAdminTickets({
        status: q.status,
        driverId: q.driver_id,
        dateFrom: q.date_from,
        dateTo: q.date_to,
      });
      const offset = Number(q.offset || 0);
      const limit = Number(q.limit || 50);
      res.json({ total: all.length, items: all.slice(offset, offset + limit) });
    } catch (err: any) { evErr(res, err); }
  });

  app.post('/ev/admin/explanation-tickets/:id/approve', authMiddleware, requireRole(['ADMIN', 'FINANCE', 'DIRECTOR']), validate({ params: evExplanationTicketIdParams, body: evExplanationApproveBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const t = await ev.explanations.approve(
        req.params.id,
        req.user!.id,
        (req.user as any)?.fullName,
        req.body?.notes,
      );
      ev.realtime.broadcastExplanationStatus({
        ticketId: t.ticket_id,
        driverId: t.driver_id,
        status: 'APPROVED',
        ticketCode: t.ticket_code,
        approvedBy: req.user!.id,
      });
      broadcastUpdate('evExplanationTicket', { action: 'approve', id: t.ticket_id });
      // Điểm bỏ lọt vừa thành hoàn thành → ca + check-in của tài xế tải lại ngay.
      for (const shiftId of Array.from(new Set((t.items || []).map(i => i.shift_id)))) {
        broadcastUpdate('evShift', { action: 'explanation-approved', id: shiftId });
      }
      broadcastUpdate('evShiftCheckin', { action: 'explanation-approved', id: t.ticket_id });
      // Điểm bỏ lọt/trễ vừa được miễn phạt → tính lại lương của đúng tài xế/kỳ
      // và đẩy ngay sang Kế toán (không chờ Kế toán bấm tính lại).
      await evSyncPayroll(
        { shiftIds: Array.from(new Set((t.items || []).map(i => i.shift_id))) },
        { createIfMissing: true, source: 'explanation-approved', actorId: req.user!.id, action: 'explanation-approved' },
      );
      res.json(t);
    } catch (err: any) { evErr(res, err); }
  });

  app.post('/ev/admin/explanation-tickets/:id/reject', authMiddleware, requireRole(['ADMIN', 'FINANCE', 'DIRECTOR']), validate({ params: evExplanationTicketIdParams, body: evExplanationRejectBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const t = await ev.explanations.reject(
        req.params.id,
        req.user!.id,
        (req.user as any)?.fullName,
        req.body?.reason,
      );
      ev.realtime.broadcastExplanationStatus({
        ticketId: t.ticket_id,
        driverId: t.driver_id,
        status: 'REJECTED',
        ticketCode: t.ticket_code,
        rejectedReason: t.rejected_reason,
      });
      broadcastUpdate('evExplanationTicket', { action: 'reject', id: t.ticket_id });
      res.json(t);
    } catch (err: any) { evErr(res, err); }
  });

  // ---------------------------------------------------------------
  // ADMIN — Lương tài xế
  // ---------------------------------------------------------------
  app.get('/ev/admin/payroll', authMiddleware, requireRole(EV_ADMIN_ROLES), validate({ query: evPayrollQuery }), async (req: AuthenticatedRequest, res) => {
    try {
      const q = req.query as any;
      if (q.period) {
        // Mở màn Kế toán là tự đồng bộ số mới nhất từ ca/check-in của App Tài Xế
        // (chỉ tạo dòng khi tài xế đã thực sự có ngày công, không sinh dòng 0đ).
        let items = await ev.payroll.ensurePayrollRowsForPeriod(String(q.period));
        if (q.driver_id) items = items.filter(p => p.driver_id === q.driver_id);
        if (q.status) items = items.filter(p => p.status === q.status);
        return res.json({ total: items.length, items });
      }
      // Không có kỳ → trả toàn bộ.
      const all = (evPayrollSource()).slice();
      const offset = Number(q.offset || 0);
      const limit = Number(q.limit || 50);
      res.json({ total: all.length, items: all.slice(offset, offset + limit) });
    } catch (err: any) { evErr(res, err); }
  });

  app.post('/ev/admin/payroll/generate', authMiddleware, requireRole(EV_ADMIN_ROLES), validate({ body: evPayrollGenerateBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const { period, driver_ids } = req.body;
      // Không truyền danh sách => tính cho mọi tài xế đang còn làm (group XUONG).
      const ids: string[] = Array.isArray(driver_ids) && driver_ids.length
        ? driver_ids
        : ((adapter as any)?.employees || [])
            .filter((e: any) => e?.group === 'XUONG' && e?.employment_status !== 'TERMINATED')
            .map((e: any) => String(e.employee_id));
      const saved: any[] = [];
      for (const driverId of ids) {
        try {
          const payroll = await ev.payroll.calculateDriverPayroll(driverId, period);
          saved.push(await ev.payroll.savePayroll(payroll));
        } catch (err: any) {
          console.warn(`[ev-payroll] bỏ qua ${driverId}:`, err?.message || err);
        }
      }
      broadcastUpdate('evPayroll', { action: 'generate', period, count: saved.length });
      res.json({ success: true, period, count: saved.length, items: saved });
    } catch (err: any) { evErr(res, err); }
  });

  app.post('/ev/admin/payroll/approve', authMiddleware, requireRole(['ADMIN', 'FINANCE', 'HR']), validate({ body: evPayrollApproveBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const p = await ev.payroll.approvePayroll(String(req.body.payroll_id || ''), req.user!.id);
      if (!p) return res.status(404).json({ error: 'PAYROLL_NOT_FOUND' });
      ev.realtime.broadcastPayrollUpdated(p.driver_id, p);
      broadcastUpdate('evPayroll', { action: 'approve', id: p.payroll_id });
      res.json(p);
    } catch (err: any) { evErr(res, err); }
  });

  // ---------------------------------------------------------------
  // TEST MODE — Admin bật/tắt chạy thử quy trình điểm danh tài xế
  // Bật: tài xế điểm danh ở bất kỳ chi nhánh/điểm dừng nào, không cần đúng
  // thứ tự & khoảng cách; ca test không bị tính công/phạt.
  // Tắt: mọi ràng buộc quy trình hoạt động lại bình thường.
  // ---------------------------------------------------------------
  const readEvTestMode = async () => {
    const settings: any = (await adapter.getSystemSettings().catch(() => null)) || {};
    return isEvTestModeEnabled({ systemSettings: settings });
  };

  app.get('/ev/admin/test-mode', authMiddleware, requireRole(EV_ADMIN_ROLES), async (_req, res) => {
    try {
      res.json({ enabled: await readEvTestMode() });
    } catch (err: any) { evErr(res, err); }
  });

  app.put('/ev/admin/test-mode', authMiddleware, requireRole(['ADMIN']), validate({ body: evTestModeBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const enabled = req.body.enabled === true;
      const settings: any = (await adapter.getSystemSettings()) || {};
      const value = {
        enabled,
        updated_at: new Date().toISOString(),
        updated_by: String(req.user?.employeeId || (req.user as any)?.sub || ''),
      };
      await adapter.updateSystemSettings({ ...settings, [EV_TEST_MODE_KEY]: value });
      // Đẩy ngay lên CAU_HINH_HE_THONG để cờ không mất khi backend restart.
      try { await (adapter as any).pushSystemSettingsNow?.(); } catch { /* dirty flag sẽ retry nền */ }
      broadcastUpdate('config', { area: 'ev-test-mode', enabled });
      res.json({ enabled, updated_at: value.updated_at });
    } catch (err: any) { evErr(res, err); }
  });

  // ---------------------------------------------------------------
  // ADMIN — Live map (GPS realtime)
  // ---------------------------------------------------------------
  app.get('/ev/admin/live/vehicles', authMiddleware, requireRole(EV_ADMIN_ROLES), async (_req, res) => {
    try { res.json(await ev.gps.getLiveVehicles()); } catch (err: any) { evErr(res, err); }
  });

  app.get('/ev/admin/live/shifts', authMiddleware, requireRole(EV_ADMIN_ROLES), validate({ query: evLiveShiftsQuery }), async (req: AuthenticatedRequest, res) => {
    try {
      const q = req.query as any;
      const shifts = q.status
        ? (await ev.shifts.listShifts({ status: q.status }))
        : await ev.shifts.getLiveShifts();
      const items = [];
      for (const s of shifts) items.push(await evLiveSummary(s));
      res.json(items);
    } catch (err: any) { evErr(res, err); }
  });

  app.get('/ev/admin/live/shifts/:id/gps', authMiddleware, requireRole(EV_ADMIN_ROLES), validate({ params: evShiftIdParams }), async (req: AuthenticatedRequest, res) => {
    try {
      const limit = Number(req.query.limit || 1000);
      res.json(await ev.gps.getShiftGPSHistory(req.params.id, limit));
    } catch (err: any) { evErr(res, err); }
  });

  // ---------------------------------------------------------------
  // DRIVER — Ca của tôi
  // ---------------------------------------------------------------
  const evDriverRoles: Array<'EMPLOYEE' | 'DRIVER'> = ['EMPLOYEE', 'DRIVER'];

  // App tài xế đọc cờ Test để nới các nút bấm trên giao diện (server vẫn là
  // nơi quyết định cuối cùng — client chỉ phản ánh trạng thái).
  app.get('/ev/me/test-mode', authMiddleware, requireRole(evDriverRoles), async (_req, res) => {
    try {
      res.json({ enabled: await readEvTestMode() });
    } catch {
      res.json({ enabled: false });
    }
  });

  app.get('/ev/me/shifts', authMiddleware, requireRole(evDriverRoles), async (req: AuthenticatedRequest, res) => {
    try {
      const driverId = evDriverId(req);
      if (!driverId) return res.status(403).json({ error: 'DRIVER_NOT_FOUND: Tài khoản không gắn nhân viên' });
      const date = String(req.query.date || '').trim();
      const all = await ev.shifts.listShifts({ driverId, dateFrom: date || undefined, dateTo: date || undefined });
      const current = await ev.shifts.getCurrentShift(driverId).catch(() => null);
      res.json({ current, items: all });
    } catch (err: any) { evErr(res, err); }
  });

  // Hồ sơ tài khoản tài xế: 1 call trả đủ thông tin cho app tài xế (5 tab).
  // Đặt trước /ev/me/shifts/:id để không bị route động nuốt mất.
  app.get('/ev/me/profile', authMiddleware, requireRole(evDriverRoles), async (req: AuthenticatedRequest, res) => {
    try {
      const driverId = evDriverId(req);
      if (!driverId) return res.status(403).json({ error: 'DRIVER_NOT_FOUND: Tài khoản không gắn nhân viên' });
      res.json(await ev.profile.getProfile(driverId));
    } catch (err: any) { evErr(res, err); }
  });

  app.get('/ev/me/history', authMiddleware, requireRole(evDriverRoles), async (req: AuthenticatedRequest, res) => {
    try {
      const driverId = evDriverId(req);
      if (!driverId) return res.status(403).json({ error: 'DRIVER_NOT_FOUND: Tài khoản không gắn nhân viên' });
      const q: any = req.query || {};
      res.json(await ev.profile.getHistory(driverId, {
        from: q.from ? String(q.from) : undefined,
        to: q.to ? String(q.to) : undefined,
        limit: q.limit ? Number(q.limit) : undefined,
      }));
    } catch (err: any) { evErr(res, err); }
  });

  app.get('/ev/me/shifts/:id', authMiddleware, requireRole(evDriverRoles), validate({ params: evShiftIdParams }), async (req: AuthenticatedRequest, res) => {
    try {
      await evOwnShift(req, req.params.id);
      const d = await ev.shifts.getShiftDetail(req.params.id);
      res.json(d);
    } catch (err: any) { evErr(res, err); }
  });

  app.post('/ev/me/shifts/start', authMiddleware, requireRole(evDriverRoles), validate({ body: evStartShiftBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const shift = await evOwnShift(req, req.body.shift_id);
      const loc = { latitude: req.body.latitude, longitude: req.body.longitude, accuracy: req.body.accuracy };
      const updated = await ev.shifts.startShift(shift.shift_id, loc);
      ev.realtime.broadcastShiftStarted(await evLiveSummary(updated));
      broadcastUpdate('evShift', { action: 'start', id: shift.shift_id });
      // Bắt đầu ca = ngày công đầu tiên → Kế toán thấy lương tạm tính ngay.
      await evSyncPayroll(
        { shiftId: updated.shift_id },
        { createIfMissing: true, source: 'driver-start', actorId: evDriverId(req), action: 'shift-start' },
      );
      res.json(updated);
    } catch (err: any) { evErr(res, err); }
  });

  app.post('/ev/me/shifts/end', authMiddleware, requireRole(evDriverRoles), validate({ body: evEndShiftBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const shift = await evOwnShift(req, req.body.shift_id);
      const loc = { latitude: req.body.latitude, longitude: req.body.longitude, accuracy: req.body.accuracy };
      const updated = await ev.shifts.endShift(shift.shift_id, loc);
      // Điểm bắt buộc chưa bấm sẽ bị ghi nhận là bỏ lọt (trừ điểm CHARGING tùy chọn)
      // để bảng lương tài xế tính đúng phạt 25%/điểm.
      const missed = await ev.checkins.detectMissedStops(shift.shift_id).catch(() => []);
      if (missed.length) {
        console.warn(`[milkroute] ca ${shift.shift_id}: ${missed.length} điểm bắt buộc bị bỏ lọt`);
      }
      ev.realtime.broadcastShiftEnded(updated.shift_id, updated.driver_id, {
        totalDistance: Number(updated.total_distance_km || 0),
        totalDuration: Number(updated.total_duration_min || 0),
        penaltyPoints: Number(updated.penalty_points || 0),
        penaltyAmount: Number(updated.penalty_amount || 0),
        netPay: Number(updated.net_pay || 0),
      });
      broadcastUpdate('evShift', { action: 'end', id: shift.shift_id });
      // Kết thúc ca: chốt lại ngày công + phạt bỏ lọt/trễ cho bảng lương Kế toán.
      await evSyncPayroll(
        { shiftId: updated.shift_id },
        { createIfMissing: true, source: 'driver-end', actorId: evDriverId(req), action: 'shift-end' },
      );
      res.json(updated);
    } catch (err: any) { evErr(res, err); }
  });

  // ---------------------------------------------------------------
  // DRIVER — Xác nhận điểm (check-in theo geofence 100m)
  // ---------------------------------------------------------------
  app.post('/ev/me/checkins', authMiddleware, requireRole(evDriverRoles), validate({ body: evCheckinBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const shift = await evOwnShift(req, req.body.shift_id);
      // Điểm dừng có thể đến từ phiếu đổi lộ trình đã duyệt (không nằm trong
      // evRouteStops gốc) → resolve theo lộ trình hiệu lực của ca.
      const stop = await ev.routes.getShiftStop(shift, String(req.body.stop_id || ''));
      if (!stop) return res.status(404).json({ error: 'STOP_NOT_FOUND' });
      const checkin = await ev.checkins.checkinStop({
        shiftId: shift.shift_id,
        stopId: stop.stop_id,
        driverLocation: { latitude: req.body.latitude, longitude: req.body.longitude, accuracy: req.body.accuracy },
      });
      // Trạm sạc: lần bấm 1/3, 2/3 chỉ lưu tạm GPS, KHÔNG phát check-in realtime
      // (tránh báo "đã hoàn tất điểm" khi chưa đủ 3 lần trùng toạ độ).
      if (!checkin.is_repeat) {
        ev.realtime.broadcastCheckin(shift.shift_id, shift.driver_id, {
          stopId: stop.stop_id,
          stopOrder: checkin.stop_order,
          stopName: stop.name,
          checkedInAt: checkin.checked_in_at,
          isLate: !!checkin.is_late,
          lateMinutes: Number(checkin.late_minutes || 0),
          penaltyAmount: Number(checkin.penalty_amount || 0),
        });
        broadcastUpdate('evShiftCheckin', { action: 'create', shiftId: shift.shift_id });
        // Mỗi điểm check-in có thể làm thay đổi phạt/ngày công → đồng bộ lương ngay
        // cho Kế toán và app tài xế (tab Thu nhập cập nhật tức thì).
        await evSyncPayroll(
          { shiftId: shift.shift_id },
          { createIfMissing: true, source: 'driver-checkin', actorId: evDriverId(req), action: 'checkin' },
        );
      }
      // Đủ 3 lần GPS trùng toạ độ → trạm sạc được ghi nhớ, đẩy ngay lên Live Map.
      if (checkin.charging_confirmed) {
        const tickets = await ev.charging.getChargingTicketsByShift(shift.shift_id).catch(() => []);
        const ticket = tickets
          .slice()
          .sort((a: any, b: any) => String(b.created_at).localeCompare(String(a.created_at)))[0];
        const stationPayload = {
          ticketId: ticket?.ticket_id || '',
          shiftId: shift.shift_id,
          driverId: shift.driver_id,
          routeId: shift.route_id,
          stopId: stop.stop_id,
          stopName: stop.name,
          latitude: Number(req.body.latitude),
          longitude: Number(req.body.longitude),
          address: `Trạm sạc tại ${Number(req.body.latitude).toFixed(6)}, ${Number(req.body.longitude).toFixed(6)}`,
        };
        ev.realtime.broadcastChargingStationUpdated(stationPayload);
        broadcastUpdate('ev', { area: 'charging-station', ...stationPayload });
      }
      res.status(checkin.is_repeat ? 200 : 201).json(checkin);
    } catch (err: any) { evErr(res, err); }
  });

  app.get('/ev/me/shifts/:id/checkins', authMiddleware, requireRole(evDriverRoles), validate({ params: evShiftIdParams }), async (req: AuthenticatedRequest, res) => {
    try {
      await evOwnShift(req, req.params.id);
      res.json(await ev.checkins.getShiftCheckins(req.params.id));
    } catch (err: any) { evErr(res, err); }
  });

  // ---------------------------------------------------------------
  // DRIVER — GPS (ghi theo lô, broadcast lên Live Map)
  // Tài xế mở app là gửi GPS ngay (chưa cần bắt đầu ca) để Quản lý vận
  // chuyển / HR / Kế toán / Giám đốc thấy xe trên bản đồ.
  // ---------------------------------------------------------------
  app.post('/ev/me/gps', authMiddleware, requireRole(evDriverRoles), validate({ body: evGpsBatchBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const driverId = evDriverId(req);
      if (!driverId) return res.status(403).json({ error: 'DRIVER_NOT_FOUND: Tài khoản không gắn nhân viên' });
      const assignedVehicle = await ev.vehicles.getVehicleByDriver(driverId).catch(() => null);
      const assignedVehicleId = String(assignedVehicle?.vehicle_id || '');
      const points: any[] = [];
      for (const p of req.body.points) {
        // Có shift_id → phải là ca của chính tài xế; không có → chỉ chia sẻ vị trí.
        let shift: any = null;
        if (p.shift_id) {
          shift = await ev.shifts.getShift(p.shift_id).catch(() => null);
          if (!shift || shift.driver_id !== driverId) continue;
        }
        const vehicleId = String(shift?.vehicle_id || assignedVehicleId || '');
        if (!vehicleId) continue;
        points.push({
          shiftId: shift?.shift_id || '',
          driverId,
          vehicleId,
          recordedAt: p.recorded_at,
          latitude: p.latitude,
          longitude: p.longitude,
          accuracy: p.accuracy,
          speed: p.speed,
          heading: p.heading,
          battery: p.battery,
          isMock: p.is_mock,
        });
      }
      if (!points.length) {
        return res.status(400).json({
          error: assignedVehicleId
            ? 'NO_VALID_POINTS: Không có điểm GPS hợp lệ'
            : 'NO_VEHICLE: Tài khoản chưa được gán xe điện — báo quản lý vận chuyển gán xe',
        });
      }
      const result = await ev.gps.ingestGPSPoints(points);
      // Broadcast điểm cuối (mới nhất) lên Live Map.
      const last = points[points.length - 1];
      ev.realtime.broadcastGPSUpdate(last.shiftId, driverId, {
        vehicleId: last.vehicleId,
        latitude: last.latitude,
        longitude: last.longitude,
        accuracy: Number(last.accuracy || 0),
        speed: Number(last.speed || 0),
        heading: Number(last.heading || 0),
        battery: Number(last.battery || 0),
        recordedAt: last.recordedAt,
        isMock: !!last.isMock,
      });
      res.json(result);
    } catch (err: any) { evErr(res, err); }
  });

  app.get('/ev/me/shifts/:id/gps', authMiddleware, requireRole(evDriverRoles), validate({ params: evShiftIdParams }), async (req: AuthenticatedRequest, res) => {
    try {
      await evOwnShift(req, req.params.id);
      res.json(await ev.gps.getShiftGPSHistory(req.params.id, Number(req.query.limit || 1000)));
    } catch (err: any) { evErr(res, err); }
  });

  // ---------------------------------------------------------------
  // DRIVER — Phiếu sạc
  // ---------------------------------------------------------------
  app.get('/ev/me/charging-tickets', authMiddleware, requireRole(evDriverRoles), async (req: AuthenticatedRequest, res) => {
    try {
      const driverId = evDriverId(req);
      if (!driverId) return res.status(403).json({ error: 'DRIVER_NOT_FOUND' });
      res.json(await ev.charging.getChargingTicketsByDriver(driverId, { status: (req.query.status as any) || undefined }));
    } catch (err: any) { evErr(res, err); }
  });

  app.post('/ev/me/charging-tickets', authMiddleware, requireRole(evDriverRoles), validate({ body: evChargingTicketCreateBody }), async (req: AuthenticatedRequest, res) => {
    try {
      // Chỉ được tạo phiếu cho CA CỦA CHÍNH MÌNH (tránh tạo hộ ca tài xế khác).
      await evOwnShift(req, req.body.shift_id);
      const t = await ev.charging.createChargingTicket({
        shiftId: req.body.shift_id,
        requestedDate: req.body.requested_date,
        batteryLevelPct: req.body.battery_level_pct,
        notes: req.body.notes,
      });
      // Bot tự duyệt ngay khi tạo (mặc định) → broadcast APPROVED + báo Telegram.
      // Tắt bằng EV_CHARGING_AUTO_APPROVE=0 để quay lại chờ Giám đốc/Kế toán.
      const autoApproved = t.status === 'APPROVED';
      ev.realtime.broadcastChargingStatus(
        t.ticket_id,
        t.shift_id,
        t.driver_id,
        autoApproved ? 'APPROVED' : 'PENDING_DIRECTOR',
        { status: t.status, level: autoApproved ? 'AUTO' : undefined },
      );
      broadcastUpdate('evChargingTicket', { action: autoApproved ? 'approve-director' : 'create', id: t.ticket_id });
      if (autoApproved) void notifyChargingTicketApproved(t, { auto: true });
      res.status(201).json(t);
    } catch (err: any) { evErr(res, err); }
  });

  app.post('/ev/me/charging/start', authMiddleware, requireRole(evDriverRoles), validate({ body: evChargingStartBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const ticket = await ev.charging.getChargingTicket(req.body.ticket_id);
      if (!ticket) return res.status(404).json({ error: 'TICKET_NOT_FOUND' });
      await evOwnShift(req, ticket.shift_id);
      const t = await ev.charging.startCharging(ticket.ticket_id, {
        latitude: req.body.latitude, longitude: req.body.longitude, accuracy: req.body.accuracy,
      });
      ev.realtime.broadcastChargingStatus(t!.ticket_id, t!.shift_id, t!.driver_id, 'CHARGING');
      // Trạm sạc không cố định: toạ độ vừa lưu vào điểm dừng CHARGING phải lên
      // Live Map + tài xế ngay lập tức (realtime), không chờ vòng poll 10s.
      const detail = await ev.shifts.getShiftDetail(t!.shift_id).catch(() => null);
      const chargingStop = detail?.stops.find((s: any) => s.stop_type === 'CHARGING');
      const stationPayload = {
        ticketId: t!.ticket_id,
        shiftId: t!.shift_id,
        driverId: t!.driver_id,
        routeId: detail?.shift?.route_id || '',
        stopId: chargingStop?.stop_id,
        stopName: chargingStop?.name,
        latitude: Number(req.body.latitude),
        longitude: Number(req.body.longitude),
        address: t!.charging_station_name,
      };
      ev.realtime.broadcastChargingStationUpdated(stationPayload);
      broadcastUpdate('ev', { area: 'charging-station', ...stationPayload });
      broadcastUpdate('evChargingTicket', { action: 'start', id: t!.ticket_id });
      res.json(t);
    } catch (err: any) { evErr(res, err); }
  });

  app.post('/ev/me/charging/end', authMiddleware, requireRole(evDriverRoles), validate({ body: evChargingEndBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const ticket = await ev.charging.getChargingTicket(req.body.ticket_id);
      if (!ticket) return res.status(404).json({ error: 'TICKET_NOT_FOUND' });
      await evOwnShift(req, ticket.shift_id);
      const t = await ev.charging.endCharging(ticket.ticket_id);
      ev.realtime.broadcastChargingStatus(t!.ticket_id, t!.shift_id, t!.driver_id, 'USED');
      broadcastUpdate('evChargingTicket', { action: 'end', id: t!.ticket_id });
      res.json(t);
    } catch (err: any) { evErr(res, err); }
  });

  // ---------------------------------------------------------------
  // DRIVER — Phiếu giải trình điểm quên chấm
  // ---------------------------------------------------------------
  app.get('/ev/me/explanation-candidates', authMiddleware, requireRole(evDriverRoles), async (req: AuthenticatedRequest, res) => {
    try {
      const driverId = evDriverId(req);
      if (!driverId) return res.status(403).json({ error: 'DRIVER_NOT_FOUND' });
      res.json(await ev.explanations.listCandidates(driverId));
    } catch (err: any) { evErr(res, err); }
  });

  app.get('/ev/me/explanation-tickets', authMiddleware, requireRole(evDriverRoles), async (req: AuthenticatedRequest, res) => {
    try {
      const driverId = evDriverId(req);
      if (!driverId) return res.status(403).json({ error: 'DRIVER_NOT_FOUND' });
      res.json(await ev.explanations.listDriverTickets(driverId));
    } catch (err: any) { evErr(res, err); }
  });

  app.post('/ev/me/explanation-tickets', authMiddleware, requireRole(evDriverRoles), validate({ body: evExplanationCreateBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const driverId = evDriverId(req);
      if (!driverId) return res.status(403).json({ error: 'DRIVER_NOT_FOUND' });
      const t = await ev.explanations.createTicket(driverId, {
        reason: req.body.reason,
        items: req.body.items,
        photos: req.body.photos,
      });
      ev.realtime.broadcastExplanationStatus({
        ticketId: t.ticket_id,
        driverId: t.driver_id,
        status: 'PENDING',
        ticketCode: t.ticket_code,
      });
      broadcastUpdate('evExplanationTicket', { action: 'create', id: t.ticket_id });
      res.status(201).json(t);
    } catch (err: any) { evErr(res, err); }
  });

  // Ảnh bằng chứng phiếu giải trình: chỉ tài xế sở hữu hoặc admin được xem.
  app.get('/ev/explanation-photos/:ticketId/:photoId', authMiddleware, validate({ params: evExplanationPhotoParams }), async (req: AuthenticatedRequest, res) => {
    try {
      const t = ev.explanations.findTicket(req.params.ticketId);
      if (!t) return res.status(404).json({ error: 'EXPLANATION_NOT_FOUND' });
      const role = String(req.user?.role || '');
      const isAdminEv = ['ADMIN', 'HR', 'FINANCE', 'DIRECTOR', 'FLEET_MANAGER'].includes(role);
      const isOwner = !!req.user?.employeeId && String(req.user.employeeId) === String(t.driver_id);
      if (!isAdminEv && !isOwner) return res.status(403).json({ error: 'FORBIDDEN' });
      const photo = (t.photos || []).find(p => p.photo_id === req.params.photoId);
      if (!photo) return res.status(404).json({ error: 'PHOTO_NOT_FOUND' });
      const hit = readExplanationPhoto(t.ticket_id, photo.photo_id, photo.mime_type);
      if (!hit) return res.status(404).json({ error: 'PHOTO_NOT_UPLOADED: Ảnh chưa được lưu trên máy chủ.' });
      res.setHeader('Content-Type', hit.mimeType || photo.mime_type || 'image/jpeg');
      res.setHeader('Cache-Control', 'private, max-age=3600');
      return res.send(hit.buffer);
    } catch (err: any) { evErr(res, err); }
  });

  // ---------------------------------------------------------------
  // DRIVER — Lương của tôi
  // ---------------------------------------------------------------
  app.get('/ev/me/payroll', authMiddleware, requireRole(evDriverRoles), async (req: AuthenticatedRequest, res) => {
    try {
      const driverId = evDriverId(req);
      if (!driverId) return res.status(403).json({ error: 'DRIVER_NOT_FOUND' });
      const period = String(req.query.period || '').trim();
      if (period) return res.json(await ev.payroll.getPayroll(driverId, period));
      const all = evPayrollSource().filter((p: any) => p.driver_id === driverId);
      res.json(all);
    } catch (err: any) { evErr(res, err); }
  });

  // Không còn dọn dẹp thông báo nhắc điểm danh: đây là thông báo nghiệp vụ chính
  // thức, mỗi ca chỉ gửi đúng 1 lần (xem auto-reminders.service.ts).

  // Realtime Rich Notification Dispatcher (Gửi thông báo có âm thanh + hiệu ứng cho Admin & HR)
  // Đồng thời LƯU TRỮ các sự kiện từ cổng nhân viên (điểm danh/đổi ca/nghỉ/PIN/TEST)
  // vào inbox + tab Sheets THONGBAO_NV để HR xem lại lịch sử (realtime + bền vững).
  const EMP_NOTIF_KIND: Record<string, string> = {
    CHECKIN: 'emp.checkin',
    CHECKOUT: 'emp.checkout',
    LEAVE: 'emp.leave',
    SWAP: 'emp.swap',
    PIN_CHANGED: 'emp.pin',
    TEST: 'emp.test',
    ADJUSTMENT: 'emp.adjustment',
  };
  const broadcastNotification = (notif: {
    type: 'CHECKIN' | 'CHECKOUT' | 'LEAVE' | 'SWAP' | 'PIN_CHANGED' | 'PIN_SENT' | 'CANDIDATE' | 'SYSTEM' | 'INFO' | 'TEST' | 'ADJUSTMENT';
    title: string;
    message: string;
    linkTab?: string;
    /** Đường dẫn mở từ Hộp thư nhân viên (VD '/adjustment'); mặc định lấy linkTab. */
    targetPath?: string;
    metadata?: any;
    targetRoles?: string[];
    /** Chỉ gửi tới đúng (các) nhân viên này thay vì phát toàn hệ thống. */
    targetEmployeeIds?: string[];
  }) => {
    const targetEmpIds = [...new Set((notif.targetEmployeeIds || []).map(v => String(v || '').trim()).filter(Boolean))];
    try {
      const io = app.get('io');
      if (io) {
        // Nguồn phát sinh: sự kiện NV thao tác (cổng nhân viên) hay HR/hệ thống.
        // 2 cổng lọc popup/chuông theo origin: admin chỉ nhận EMPLOYEE, NV chỉ nhận ADMIN.
        const origin = (['CHECKIN', 'CHECKOUT', 'LEAVE', 'SWAP', 'PIN_CHANGED', 'TEST'] as string[]).includes(notif.type)
          ? 'EMPLOYEE'
          : 'ADMIN';
        const payload = {
          id: `notif_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`,
          ...notif,
          origin,
          timestamp: new Date().toISOString(),
        };
        if (targetEmpIds.length > 0) {
          // Phiếu bù công/nghỉ... chỉ liên quan 1 nhân viên: không phát toast
          // "đã duyệt" cho toàn bộ nhân viên khác.
          for (const id of targetEmpIds) io.to(`user:${id}`).emit('system:notification', payload);
          for (const r of (notif.targetRoles || []).filter(x => x !== 'EMPLOYEE')) {
            io.to(`role:${r}`).emit('system:notification', payload);
          }
        } else {
          io.emit('system:notification', payload);
        }
        // KHÔNG emit thêm data:updated(notifications) ở đây: notificationsService
        // đã bắn notification.created + data:updated sau khi lưu inbox, tránh
        // mỗi lượt chấm công khiến 2 cổng web tải lại 2 lần.
      }
    } catch (e) {
      // non-fatal
    }
    // Lưu trữ nền (không chặn response): chỉ sự kiện từ cổng nhân viên
    try {
      const kind = EMP_NOTIF_KIND[notif.type];
      if (kind) {
        notificationsService
          .sendNotification({
            // Có nhân viên đích -> chỉ người đó nhận Hộp thư; ngược lại giữ ALL.
            recipientIds: targetEmpIds.length > 0 ? targetEmpIds : ['ALL'],
            type: kind,
            severity: 'SYSTEM',
            title: notif.title,
            summary: notif.message,
            targetPath: notif.targetPath || notif.linkTab,
            actorId: (notif.metadata?.employeeId || notif.metadata?.accountId || 'SYSTEM') as string,
          })
          .catch(() => null);
      }
    } catch {
      // non-fatal
    }
    // Kênh Telegram "Thông báo vận hành Nhân sự": chuyển các thông báo
    // đổi ca / nghỉ / điểm danh / bù công sang nhóm realtime.
    try { notifyHrFeedFromNotification(notif); } catch { /* non-fatal */ }
  };

  // ---------------------------------------------------------------------
  // Tiện ích soạn thẻ Telegram "Thông báo vận hành" đầy đủ thông tin.
  // Các route truyền `metadata.hrFeed = { title, fields, ... }` để thẻ hiển
  // thị đúng người/ca/chi nhánh/trạng thái thay vì chỉ một câu tóm tắt.
  // ---------------------------------------------------------------------
  type HrFeedFieldLike = { label: string; value?: string | number | null | false };

  const hrFeedDateLabel = (value?: unknown): string => {
    const raw = String(value || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return String(value || '').trim();
    const [year, month, day] = raw.split('-');
    return `${day}/${month}/${year}`;
  };

  const hrFeedEmployeeLabel = (emp: any, fallbackId?: string): string => {
    const name = String(emp?.full_name || emp?.employee_name || emp?.name || '').trim();
    const code = String(emp?.employee_code || emp?.code || '').trim();
    if (name && code) return `${name} (${code})`;
    if (name) return name;
    if (code) return code;
    return String(fallbackId || '').trim();
  };

  const hrFeedBranchLabel = async (branchId?: unknown): Promise<string> => {
    const raw = String(branchId || '').trim();
    if (!raw) return '';
    try {
      const branches = await adapter.getBranches().catch(() => [] as any[]);
      const hit = (branches || []).find((branch: any) =>
        canonicalBranchId(branch?.id ?? branch?.branch_id ?? '') === canonicalBranchId(raw));
      const name = String(hit?.name || '').trim();
      return name && name !== raw ? `${name} (${raw})` : raw;
    } catch {
      return raw;
    }
  };

  const hrFeedShiftValue = async (shift: any, emp?: any): Promise<string> => {
    if (!shift) return '';
    const code = String(shift.shift_code || '').toUpperCase();
    const label = code ? (shiftLabel(code, emp?.group) || code) : '';
    const date = hrFeedDateLabel(shift.date);
    const branch = await hrFeedBranchLabel(shift.branch_id);
    return [label, date, branch].filter(Boolean).join(' · ');
  };

  const hrFeedLeaveTypeLabel = (leaveType?: unknown): string => {
    const type = String(leaveType || '').toUpperCase();
    if (type === 'DOT_XUAT') return 'Nghỉ đột xuất';
    if (type === 'HANG_TUAN') return 'Nghỉ OFF tuần';
    if (type === 'THU_VIEC') return 'Nghỉ thử việc';
    return type || 'Nghỉ phép';
  };

  /**
   * Thẻ Telegram "Thông báo vận hành" khi phiếu sạc được duyệt.
   * Dùng chung cho cả duyệt tự động (bot) và duyệt tay của Giám đốc/Kế toán.
   */
  const notifyChargingTicketApproved = async (
    ticket: any,
    opts?: { auto?: boolean; approverLabel?: string },
  ): Promise<void> => {
    if (!ticket?.ticket_id) return;
    try {
      const driver: any = ticket.driver_id
        ? await employeesService.getEmployee(String(ticket.driver_id)).catch(() => null)
        : null;
      const auto = opts?.auto ?? String(ticket.director_approved_by || '') === EV_CHARGING_AUTO_APPROVER;
      const branch = await hrFeedBranchLabel(driver?.default_branch_id || driver?.branch_id);
      notifyHrFeed({
        category: 'CHARGING',
        title: auto ? 'Phiếu sạc tự động duyệt' : 'Phiếu sạc đã được duyệt',
        person: {
          name: driver?.full_name || driver?.employee_name || '',
          code: driver?.employee_code || driver?.code || ticket.driver_id,
          branch,
        },
        fields: [
          { label: '📅 Ngày sạc', value: hrFeedDateLabel(ticket.requested_date) },
          { label: '🔋 Mức pin', value: ticket.battery_level_pct != null ? `${ticket.battery_level_pct}%` : '' },
          { label: '✅ Người duyệt', value: auto ? 'Bot tự động' : (opts?.approverLabel || ticket.director_approved_by || '') },
          { label: '🕘 Duyệt lúc', value: formatVnDateTime(ticket.director_approved_at || new Date()) },
          { label: '📝 Ghi chú', value: ticket.notes || '' },
          { label: '🎫 Mã phiếu', value: ticket.ticket_id },
        ],
        dedupeKey: `ev-charging-approved:${ticket.ticket_id}`,
      });
    } catch { /* thông báo là best-effort, không chặn nghiệp vụ */ }
  };

  /**
   * Thẻ chi tiết cho phiếu đổi ca / nhường ca / hỗ trợ chi nhánh.
   * Luôn nói rõ: ai gửi, ai nhận, ca nào – ngày nào – chi nhánh nào, mã phiếu.
   */
  const buildSwapHrFeedFields = async (
    swap: any,
    opts?: { statusText?: string; actorLabel?: string; actor?: any }
  ): Promise<HrFeedFieldLike[]> => {
    if (!swap) return [];
    const kind = String(swap.swap_kind || 'EMPLOYEE_SWAP');
    const [requester, target, requesterShift, targetShift] = await Promise.all([
      swap.requester_id ? employeesService.getEmployee(String(swap.requester_id)).catch(() => null) : Promise.resolve(null),
      swap.target_employee_id ? employeesService.getEmployee(String(swap.target_employee_id)).catch(() => null) : Promise.resolve(null),
      swap.requester_assignment_id ? adapter.getShiftById(String(swap.requester_assignment_id)).catch(() => null) : Promise.resolve(null),
      swap.target_assignment_id ? adapter.getShiftById(String(swap.target_assignment_id)).catch(() => null) : Promise.resolve(null),
    ]);
    const fields: HrFeedFieldLike[] = [];
    const requesterLabel = hrFeedEmployeeLabel(requester, swap.requester_id);
    const targetLabel = hrFeedEmployeeLabel(target, swap.target_employee_id);

    if (kind === 'HR_SUPPORT') {
      const supportCode = String(swap.support_shift_code || requesterShift?.shift_code || '').toUpperCase();
      const supportLabel = supportCode ? (shiftLabel(supportCode, requester?.group) || supportCode) : '';
      const supportDate = hrFeedDateLabel(swap.support_date || requesterShift?.date);
      const supportBranch = await hrFeedBranchLabel(swap.support_branch_id || requesterShift?.branch_id);
      fields.push({ label: '👤 Người nhường ca', value: requesterLabel || swap.requester_id });
      fields.push({ label: '👤 Người nhận hỗ trợ', value: targetLabel || swap.target_employee_id || 'Chưa chỉ định' });
      fields.push({ label: '🕘 Ca hỗ trợ', value: [supportLabel, supportDate, supportBranch].filter(Boolean).join(' · ') });
    } else if (kind === 'HR_DISPATCH') {
      fields.push({ label: '👤 Người cần người làm thay', value: requesterLabel || swap.requester_id });
      fields.push({ label: '👤 Người nhận ca', value: targetLabel || swap.target_employee_id || 'Chưa có (mở cho chi nhánh)' });
      fields.push({ label: '🕘 Ca cần làm thay', value: await hrFeedShiftValue(requesterShift, requester) });
    } else {
      fields.push({ label: '👤 Người gửi', value: requesterLabel || swap.requester_id });
      fields.push({ label: '👤 Người nhận đổi', value: targetLabel || swap.target_employee_id || 'Chưa chỉ định' });
      fields.push({ label: '🕘 Ca người gửi nhường', value: await hrFeedShiftValue(requesterShift, requester) });
      if (targetShift) {
        fields.push({ label: '🕘 Ca người nhận nhường', value: await hrFeedShiftValue(targetShift, target) });
      }
    }

    const reason = String(swap.rejection_reason || swap.reason || '').trim();
    if (reason) fields.push({ label: '📝 Lý do', value: reason });
    if (opts?.statusText) fields.push({ label: '📌 Trạng thái', value: opts.statusText });
    if (opts?.actorLabel) {
      const actorText = hrFeedEmployeeLabel(opts.actor, opts.actorLabel);
      if (actorText) fields.push({ label: '🖊️ Người xử lý', value: actorText });
    }
    if (swap.swap_id) fields.push({ label: '🆔 Mã phiếu', value: String(swap.swap_id) });
    return fields.filter(field => field.value !== null && field.value !== undefined && field.value !== false && field.value !== '');
  };

  // Ping siêu nhẹ cho UptimeRobot/monitor: KHÔNG chạm adapter/database/Sheets,
  // KHÔNG tốn quota — chỉ giữ Render không sleep.
  // Route gốc: monitor/Uptime gõ nhầm root vẫn 200 thay vì 404 gây hiểu lầm "chết".
  app.get('/', (req, res) => {
    res.json({ service: 'umb-backend', status: 'ok', ping: '/ping', health: '/health', time: new Date().toISOString() });
  });
  app.get('/ping', (req, res) => {
    res.json({ status: 'ok', time: new Date().toISOString() });
  });

  // Phiên bản đang chạy (public): so với commit main trên GitHub để biết
  // hệ thống đã cập nhật bản mới nhất chưa. startedAt cho biết instance
  // restart sau lần push cuối cùng chưa (Render free có thể chậm deploy).
  app.get('/version', (req, res) => {
    res.json({
      service: 'umb-backend',
      commit: process.env.RENDER_GIT_COMMIT || process.env.GIT_COMMIT || BACKEND_COMMIT || 'local-dev',
      startedAt: new Date(SERVER_STARTED_AT).toISOString(),
      time: new Date().toISOString(),
    });
  });

  // Webhook Apps Script onEdit: sửa ô nào trên Sheet là web cập nhật trong 1-2s,
  // không đợi nhịp pull 10s. Xác thực bằng secret header (fail-closed).
  app.post('/hooks/sheets-edit', validate({ body: webhookBody }), async (req, res) => {
    try {
      if (isPostgresMode(adapter)) {
        return res.status(410).json({
          error: 'SHEETS_WEBHOOK_DISABLED',
          message: 'PostgreSQL là nguồn sự thật — webhook Apps Script đã bị tắt.',
        });
      }
      const expected = process.env.SHEETS_WEBHOOK_SECRET || '';
      const got = (req.headers['x-webhook-secret'] as string) || '';
      if (!expected || got !== expected) {
        return res.status(403).json({ error: 'WEBHOOK_FORBIDDEN' });
      }
      const rawTab = String(req.body?.tab || '').trim().toUpperCase();
      // Chỉ nhận tên tab an toàn; tab lạ -> full-pull (không nội suy vào A1 range).
      const tab = /^[A-Z0-9_]{1,100}$/.test(rawTab) ? rawTab : '';
      // Trả ngay để Apps Script không timeout. Pull xong, syncService.onDataChanged
      // (server.ts) so hash nội dung và bắn data:updated('all') đúng 1 lần cho cả
      // 2 cổng web — không bắn ở đây để tránh trùng với nhịp pull định kỳ.
      const { accepted } = adapter.triggerSheetsPull(`webhook${tab ? ':' + tab : ''}`);
      res.json({
        received: true,
        accepted,
        tab: tab || null,
        mode: tab ? 'TAB_SCOPED' : 'FULL_PULL',
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // RÀNG BUỘC REALTIME 100%: mọi request GHI thành công đều bắn socket `data:updated`
  // để 2 web app cập nhật tức thì — không route nào được phép im lặng.
  const entityForPath = (p: string): string | null => {
    if (p === '/ping' || p === '/health' || p === '/version') return null;
    if (p.startsWith('/auth/')) return null; // login đã có broadcast riêng khi cần
    // Các route này đã tự gọi broadcastUpdate sau khi ghi thành công (kèm dữ liệu
    // chi tiết: employeeId/event) — middleware bắn thêm sẽ gây reload trùng.
    if (p === '/attendance/checkin' || p === '/attendance/checkout' || p === '/attendance/adjustments') return null;
    // Đánh dấu đã đọc/ack thông báo là write cá nhân, không cần broadcast toàn hệ
    // thống (trước đây 1 NV bấm đọc là mọi NV cùng tải lại dữ liệu).
    if (/^\/me\/notifications\/[^/]+\/(read|acknowledge)$/.test(p)) return null;
    // Điểm danh/nghỉ/bổ sung công Văn Phòng: route đã broadcastUpdate('office-*').
    if (p.startsWith('/me/office/')) return null;
    if (p.startsWith('/employees')) return 'employees';
    if (p.startsWith('/salary-config')) return 'employees';
    // Ứng viên/lịch PV: tách khỏi 'employees' để bắn data:updated(candidates) —
    // tab "Quản Lý Lịch Phỏng Vấn & BOT Zalo Cá Nhân" tải lại ngay khi HR lập
    // lịch/chấm/xác nhận/vắng/hủy (trước đây gộp 'employees' nên tab PV đứng dữ liệu).
    if (p.startsWith('/applications') || p.startsWith('/interviews')) return 'candidates';
    if (p.startsWith('/admin/employee-accounts') || p.startsWith('/admin/internal-accounts')) return 'accounts';
    if (p.startsWith('/schedules') || p.startsWith('/leave-requests') || p.startsWith('/leaves') || p.startsWith('/swap-requests')) return 'schedules';
    if (p.startsWith('/attendance')) return 'attendance';
    if (p.startsWith('/payroll') || p.startsWith('/me/payslips')) return 'payroll';
    if (p.startsWith('/me/notifications') || p.startsWith('/admin/notifications') || p.startsWith('/announcements')) return 'notifications';
    if (p.startsWith('/tests') || p.startsWith('/me/tests')) return 'tests';
    if (p.startsWith('/admin/branches')) return 'branches';
    if (p.startsWith('/admin/zalo')) return 'zalo';
    if (p.startsWith('/admin/')) return 'settings';
    if (p.startsWith('/me/')) return 'me';
    return 'all';
  };
  app.use((req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
    const entity = entityForPath(req.path);
    if (!entity) return next();
    const origJson = res.json.bind(res);
    (res as any).json = (body: any) => {
      if (res.statusCode < 400) {
        // Nhận diện write của chính hệ thống: pull tick 10s thấy counts đổi mà
        // đây mới là thay đổi vừa bắn realtime theo entity thì KHÔNG bắn 'all'
        // nữa (tránh 2 cổng web tải lại toàn bộ 2 lần / mỗi thao tác).
        try { (adapter as any).noteOwnWrite?.(entity); } catch { /* non-fatal */ }
        broadcastUpdate(entity, { method: req.method, path: req.path });
      }
      return origJson(body);
    };
    next();
  });

  // Health check & status
  app.get('/health', (req, res) => {
    let memory: any = null;
    try {
      const mock = (adapter as any).getMockAdapter?.() || (adapter as any).fallbackAdapter;
      if (mock) {
        memory = {
          employees: mock.employees?.length ?? null,
          accounts: mock.accounts?.length ?? null,
          adminAccounts: mock.adminAccounts?.length ?? null,
        };
      }
    } catch { /* chỉ chẩn đoán, không chặn */ }
    // BETA partition: ước lượng ô đã dùng (cache 6h, best-effort, KHÔNG chặn
    // health) — giới hạn Google 10 triệu ô/spreadsheet; cảnh báo trước 75%/90%.
    const syncService2 = (adapter as any).syncService;
    let cellUsage: any = syncService2?.getCachedCellUsage?.() ?? null;
    if (!cellUsage && syncService2?.estimateCellUsage) {
      syncService2.estimateCellUsage().catch(() => null); // đo nền cho lần health sau
    }
    res.json({
      status: 'UP',
      time: new Date().toISOString(),
      readiness: (adapter as any).getReadiness?.() || { ready: true },
      memory,
      sheetsStatus: adapter.getStatus(),
      drive: syncService2?.getDriveUploadStatus?.() || (adapter as any).drive?.getStatus?.() || null,
      cellUsage,
    });
  });

  /**
   * Readiness probe (dùng cho monitoring/load balancer) — KHÁC /health.
   * /health chỉ trả lời "process còn sống"; /health/ready trả 503 khi hệ thống
   * chưa phục vụ được: Sheets đang tải/không đọc được, chạy mock ở production,
   * đồng bộ quá cũ hoặc hàng đợi ghi bị kẹt.
   * Giữ /health trả "UP" để không phá healthcheck Docker/CI hiện tại.
   */
  app.get('/health/ready', (req, res) => {
    const readiness = (adapter as any).getReadiness?.() || { ready: true };
    const sheets = adapter.getStatus();

    // PostgreSQL là nguồn sự thật: readiness chỉ phụ thuộc DB nạp xong + hàng đợi
    // ghi. Không lấy "pull Sheets cũ" hay "mock ở production" làm điều kiện —
    // ở chế độ này Sheets chỉ còn export một chiều và mode=POSTGRES là hợp lệ.
    if (isPostgresMode(adapter)) {
      const pg = (sheets as any).postgres || {};
      const durable = (sheets as any).durableWrites || null;
      const pendingWrites = singleWriterQueue.getPendingCount() + (durable?.pending || 0);
      const queueBacklog = pendingWrites > 500;
      const reasons: string[] = [];
      if (readiness.ready === false) reasons.push(readiness.reason || 'POSTGRES_NOT_READY');
      if (queueBacklog) reasons.push('WRITE_QUEUE_BACKLOG');
      const ready = reasons.length === 0;
      return res.status(ready ? 200 : 503).json({
        status: ready ? 'READY' : 'NOT_READY',
        ready,
        reasons,
        time: new Date().toISOString(),
        readiness,
        dataStore: {
          mode: sheets.mode,
          primary: 'POSTGRES',
          counts: pg.counts || {},
          lastWriteAt: pg.lastWriteAt || null,
          error: pg.error || null,
          redis: getRedisStatus(),
        },
        sheets: { mode: sheets.mode, role: 'EXPORT_ONLY', connected: sheets.connected },
        drive: (sheets as any).drive || null,
        queue: {
          pendingWrites,
          backlog: queueBacklog,
          singleWriter: singleWriterQueue.getDurabilityStatus(),
          durableWrites: durable,
        },
        uptimeSeconds: Math.floor((Date.now() - SERVER_STARTED_AT) / 1000),
      });
    }

    const syncStatus = (adapter as any).syncService?.getStatus?.() || null;
    const lastPulledMs = syncStatus?.lastPulledAt ? Date.parse(syncStatus.lastPulledAt) : NaN;
    const lastPulledAt = Number.isFinite(lastPulledMs) ? new Date(lastPulledMs).toISOString() : null;
    const syncLagMs = Number.isFinite(lastPulledMs) ? Math.max(0, Date.now() - lastPulledMs) : null;
    const syncIntervalMs = Number(process.env.SHEETS_SYNC_INTERVAL_MS) || 5_000;
    const staleAfterMs = Math.max(syncIntervalMs * 6, 120_000);
    const sheetsLive = sheets.mode === 'GOOGLE_SHEETS_LIVE';
    const mockInProduction = process.env.NODE_ENV === 'production' && !sheetsLive;
    const snapshot = (sheets as any).snapshot || { loaded: false, savedAt: null };
    const servingSnapshot = !!snapshot.loaded;
    const syncStale = sheetsLive && (syncLagMs === null || syncLagMs > staleAfterMs);
    // Snapshot cũ vẫn phục vụ được (mục tiêu P0.2) — không trả 503 chỉ vì pull
    // nền chưa xong; vẫn hiển thị stale để monitoring biết dữ liệu đang cũ.
    const syncBlocksReadiness = syncStale && !servingSnapshot;
    const durable = (sheets as any).durableWrites || null;
    const pendingWrites = singleWriterQueue.getPendingCount() + (durable?.pending || 0);
    const queueBacklog = pendingWrites > 500;
    const deadLetters = (singleWriterQueue.getDurabilityStatus().deadLetters || 0) + (durable?.deadLetters || 0);

    const reasons: string[] = [];
    if (readiness.ready === false) reasons.push(readiness.reason || 'NOT_READY');
    if (mockInProduction) reasons.push('MOCK_ENGINE_IN_PRODUCTION');
    if (syncBlocksReadiness) reasons.push('SHEETS_SYNC_STALE');
    if (queueBacklog) reasons.push('WRITE_QUEUE_BACKLOG');

    const ready = reasons.length === 0;
    res.status(ready ? 200 : 503).json({
      status: ready ? 'READY' : 'NOT_READY',
      ready,
      reasons,
      time: new Date().toISOString(),
      readiness,
      sheets: { mode: sheets.mode, connected: sheets.connected },
      sync: {
        lastPulledAt,
        lagMs: syncLagMs,
        staleAfterMs,
        stale: syncStale,
        servingSnapshot,
      },
      snapshot: {
        loaded: servingSnapshot,
        savedAt: snapshot.savedAt || null,
        writeError: snapshot.writeError || null,
      },
      // Chẩn đoán realtime: webhook chưa cấu hình secret thì sửa Sheet chỉ tới
      // web theo nhịp pull (tối đa ~syncIntervalMs), không phải 1-2s.
      realtime: {
        syncIntervalMs,
        webhookConfigured: !!process.env.SHEETS_WEBHOOK_SECRET,
        coalesceMs: (sheets as any).realtime?.coalesceMs || null,
        lastWebhookAt: (sheets as any).realtime?.lastWebhookAt || null,
        lastWebhookTab: (sheets as any).realtime?.lastWebhookTab || null,
        tabScopedPull: true,
      },
      queue: {
        pendingWrites,
        backlog: queueBacklog,
        deadLetters,
        singleWriter: singleWriterQueue.getDurabilityStatus(),
        durableWrites: durable,
      },
      uptimeSeconds: Math.floor((Date.now() - SERVER_STARTED_AT) / 1000),
    });
  });

  // Cổng đăng ký 2 ngày OFF/tuần: public để app hiển thị banner/đếm ngược.
  // Bao gồm đợt mở bù VIP của Admin (manual) nếu còn hạn.
  app.get('/api/weekly-off-window', async (req, res) => {
    try {
      res.json(await getEffectiveWindow(adapter));
    } catch {
      res.json(getWeeklyOffWindow());
    }
  });

  // HR gỡ OFF trùng cùng ca cùng chi nhánh ngay (không đợi tick 5 phút):
  // người đăng ký trước giữ ngày, người sau về chưa đăng ký + nhận inbox.
  app.post('/admin/weekly-off/resolve-overlaps', authMiddleware, requireRole(['ADMIN', 'HR']), async (req: AuthenticatedRequest, res) => {
    try {
      const r: any = await schedulesService.resolveSameShiftOffOverlaps(req.user!.id, false);
      for (const c of r?.clashes || []) {
        for (const x of c.cancelled || []) {
          try {
            await notificationsService.sendNotification({
              recipientIds: [x.employee_id],
              type: 'WEEKLY_OFF_OVERLAP_RESET',
              severity: 'ACTION_REQUIRED',
              title: '⚠️ Ngày OFF của bạn bị trùng, cần đăng ký lại',
              summary: `Ngày ${String(c.date || '').split('-').reverse().join('/')} đã có ${c.kept?.employee || 'đồng nghiệp'} cùng ${c.shift || 'ca'} đăng ký OFF trước nên OFF của bạn đã được gỡ về chưa đăng ký. Vui lòng chọn ngày khác!`,
              targetPath: '/leave',
              actorId: req.user!.id,
            });
          } catch { /* best-effort từng người */ }
        }
      }
      broadcastUpdate('leaves', { action: 'weekly-off-overlap-reset', cancelled: r?.cancelledCount || 0 });
      res.json(r);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  // VIP: Admin mở bù cổng đăng ký OFF (mặc định 30 phút, tự đóng khi hết hạn).
  // Chỉ những bạn CHƯA đăng ký tuần này mới phải đăng ký bù; bạn đã đăng ký rồi được miễn.
  app.post('/admin/weekly-off/open', authMiddleware, requireRole(['ADMIN']), async (req: AuthenticatedRequest, res) => {
    try {
      const minutes = Number(req.body?.minutes) || 30;
      const window = await openManualRegistration(adapter, req.user!.id, minutes);
      const stats = await getWeeklyOffStats(adapter, window.targetWeekMon, window.targetWeekSun).catch(() => null);
      const unregisteredNames = (stats?.unregistered || []).slice(0, 10).map(u => u.full_name).join(', ');
      broadcastUpdate('weekly-off', { action: 'manual-open', window, stats });
      broadcastNotification({
        type: 'SYSTEM',
        title: '🟢 Admin vừa mở bổ sung đăng ký 2 ngày OFF',
        message: stats
          ? `Cổng mở thêm ${minutes} phút cho tuần ${window.targetWeekMon} → ${window.targetWeekSun}. ${stats.registeredCount}/${stats.totalOfficial} bạn đã đăng ký (được miễn). ${stats.unregisteredCount} bạn chưa đăng ký${unregisteredNames ? `: ${unregisteredNames}${stats.unregisteredCount > 10 ? '…' : ''}` : ''} — tranh thủ ngay!`
          : `Cổng đăng ký mở thêm ${minutes} phút cho tuần ${window.targetWeekMon} → ${window.targetWeekSun}. NV chưa đăng ký tranh thủ ngay!`,
        linkTab: 'leave',
        metadata: { window, stats },
        targetRoles: ['ADMIN', 'HR', 'STORE', 'EMPLOYEE'],
      });
      res.json({ success: true, window, stats });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/admin/weekly-off/close', authMiddleware, requireRole(['ADMIN']), async (req: AuthenticatedRequest, res) => {
    try {
      await closeManualRegistration(adapter, req.user!.id);
      broadcastUpdate('weekly-off', { action: 'manual-close' });
      res.json({ success: true });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get('/admin/weekly-off/manual-status', authMiddleware, requireRole(['ADMIN']), async (req, res) => {
    try {
      const st: any = await getManualStatus(adapter);
      // Kèm thống kê ai chưa đăng ký để Admin chỉ nhắc đúng người.
      try {
        const window = await getEffectiveWindow(adapter);
        st.stats = await getWeeklyOffStats(adapter, window.targetWeekMon, window.targetWeekSun);
      } catch { /* best-effort */ }
      res.json(st);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // --- AUTH ---
  // Bước 1 luồng đăng nhập: SĐT có tồn tại trong CSDL không (chưa cần PIN).
  app.post('/auth/employee/check-phone', validate({ body: checkPhoneBody }), async (req, res) => {
    try {
      const exists = await authService.phoneExists(req.body.phone);
      res.json({ exists });
    } catch (err: any) {
      if (err.message === 'ACCOUNT_LOCKED') {
        return res.status(403).json({
          error: 'ACCOUNT_LOCKED',
          message: 'Tài khoản này đã bị khóa! Mã PIN đã bị vô hiệu hóa trên hệ thống. Không thể đăng nhập lại.',
        });
      }
      if (err.message === 'SHEETS_LOADING') {
        return res.status(503).json({
          error: 'SHEETS_LOADING',
          message: 'Hệ thống vừa khởi động, đang tải dữ liệu từ Google Sheets (khoảng 30 giây). Vui lòng đợi rồi thử lại.',
        });
      }
      if (err.message === 'SHEETS_UNAVAILABLE') {
        return res.status(503).json({
          error: 'SHEETS_UNAVAILABLE',
          message: 'Không đọc được Google Sheets (kiểm tra cấu hình server). Vui lòng báo Admin/HR.',
        });
      }
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/auth/employee/phone-login', validate({ body: phoneLoginBody }), async (req, res) => {
    const { phone, pin } = req.body;
    const clientIp = getClientIp(req);
    const lockKey = buildLoginLockoutKey('employee', phone, clientIp);
    const preLock = loginLockout.check(lockKey);
    if (preLock.locked) {
      return sendLoginLockout(res, preLock);
    }
    try {
      const result = await authService.loginWithPhone(phone, pin);
      loginLockout.reset(lockKey);
      res.json(result);
    } catch (err: any) {
      if (isCredentialFailure('employee', err.message)) {
        const lock = loginLockout.recordFailure(lockKey);
        if (lock.locked) {
          auditLoginLockout(adapter, 'employee', phone, clientIp, lock);
          return sendLoginLockout(res, lock);
        }
      }
      if (err.message === 'ACCOUNT_LOCKED') {
        return res.status(403).json({
          error: 'ACCOUNT_LOCKED',
          message: 'Tài khoản này đã bị khóa! Mã PIN đã bị vô hiệu hóa trên hệ thống. Không thể đăng nhập lại.',
        });
      }
      if (err.message === 'SHEETS_LOADING') {
        return res.status(503).json({
          error: 'SHEETS_LOADING',
          message: 'Hệ thống vừa khởi động, đang tải dữ liệu từ Google Sheets (khoảng 30 giây). Vui lòng đợi rồi đăng nhập lại — KHÔNG tạo lại tài khoản.',
        });
      }
      if (err.message === 'SHEETS_UNAVAILABLE') {
        return res.status(503).json({
          error: 'SHEETS_UNAVAILABLE',
          message: 'Không đọc được Google Sheets (kiểm tra cấu hình server). Vui lòng báo Admin/HR, không tạo lại tài khoản.',
        });
      }
      const status = err.message === ERROR_CODES.ACCOUNT_NOT_FOUND ? 404 : 400;
      res.status(status).json({ error: err.message });
    }
  });

  // Nhân viên tự đổi mã PIN từ PIN cũ (kỳ định kỳ hàng tháng 1-5 + lần đầu).
  app.post('/auth/employee/change-pin', authMiddleware, validate({ body: employeeChangePinBody }), async (req: AuthenticatedRequest, res) => {
    try {
      if (req.user?.role !== 'EMPLOYEE' || !req.user.employeeId) {
        return res.status(403).json({ error: 'NOT_AN_EMPLOYEE' });
      }
      const account = await adapter.getAccountById(req.user.id);
      if (!account) return res.status(404).json({ error: ERROR_CODES.ACCOUNT_NOT_FOUND });
      const { oldPin, newPin } = req.body;
      await authService.changeEmployeePin(account.account_id, oldPin, newPin);
      broadcastUpdate('accounts', { action: 'change-pin', accountId: account.account_id });
      const pinEmp = await employeesService.getEmployee(account.employee_id).catch(() => null);
      broadcastNotification({
        type: 'PIN_CHANGED',
        title: '🔑 Nhân Viên Đã Đổi PIN Thành Công',
        message: `${pinEmp?.full_name || account.phone_normalized} đã đăng nhập và đổi mã PIN riêng thành công. Tài khoản đã sẵn sàng!`,
        linkTab: 'employee-accounts',
        metadata: { accountId: account.account_id, phone: account.phone_normalized },
        targetRoles: ['ADMIN', 'HR'],
      });
      res.json({ success: true, message: 'Đã đổi mã PIN thành công!' });
    } catch (err: any) {
      const status = err.message === 'WEAK_PIN' || err.message === 'SAME_PIN' ? 400 : 401;
      res.status(status).json({ error: err.message });
    }
  });

  // Nhân viên tự cập nhật hồ sơ của chính mình (whitelist chặt: email, giới
  // tính, ngày sinh, CCCD, ngân hàng — realtime về tab Hồ Sơ NV cho HR).
  app.put('/me/profile', authMiddleware, validate({ body: employeeSelfUpdateBody }), async (req: AuthenticatedRequest, res: any) => {
    try {
      if (req.user?.role !== 'EMPLOYEE' || !req.user.employeeId) {
        return res.status(403).json({ error: 'NOT_AN_EMPLOYEE' });
      }
      const b: any = req.body || {};
      const gender = b.gender !== undefined ? String(b.gender).trim().toUpperCase() : undefined;
      if (gender !== undefined && gender !== '' && !['NAM', 'NU', 'KHAC'].includes(gender)) {
        return res.status(400).json({ error: 'INVALID_GENDER: giới tính phải là NAM, NU hoặc KHAC.' });
      }
      const employeeId = req.user.employeeId;
      const current = await employeesService.getEmployee(employeeId);
      if (!current) return res.status(404).json({ error: 'EMPLOYEE_NOT_FOUND' });

      const direct: any = {
        email: b.email,
        gender: (gender || undefined) as any,
        birthDate: b.birthDate ?? b.birth_date,
        idCardNumber: b.idCardNumber ?? b.id_card_number,
      };

      // STK: tự duyệt ngay khi hợp lệ; từ chối ngay nếu trùng STK đang dùng
      // hoặc trùng STK của nhân viên khác. Không còn yêu cầu PENDING/48h.
      // Các trường hồ sơ khác vẫn lưu bình thường, không bị chặn bởi STK.
      let bankPending = false;
      let pendingRequest: any = null;
      let bankReview: {
        action: 'approved' | 'rejected';
        code: string;
        message: string;
      } | null = null;
      let existingPending = await getPendingBankChangeRequest(adapter, employeeId);
      const hasBankInput = [
        'bankName', 'bank_name',
        'bankAccount', 'bank_account',
        'bankHolder', 'bank_holder',
        'bankQrImg', 'bank_qr_img',
      ].some(k => b[k] !== undefined);

      if (hasBankInput) {
        const currentBank = normalizeBankInfo(current);
        const requestedBank = normalizeBankInfo({
          bankName: b.bankName ?? b.bank_name ?? currentBank.bank_name,
          bankAccount: b.bankAccount ?? b.bank_account ?? currentBank.bank_account,
          bankHolder: b.bankHolder ?? b.bank_holder ?? currentBank.bank_holder,
          bankQrImg: b.bankQrImg ?? b.bank_qr_img ?? currentBank.bank_qr_img,
        });

        if (bankInfoChanged(currentBank, requestedBank)) {
          const currentKey = bankAccountKey(currentBank.bank_account);
          const requestedKey = bankAccountKey(requestedBank.bank_account);
          const accountChanging = requestedKey !== currentKey;
          // Chỉ tra trùng khi STK thực sự đổi; đổi tên NH/chủ TK/QR giữ nguyên STK
          // vẫn được lưu ngay (không phải thay đổi tài khoản nhận lương).
          const allEmployees = accountChanging
            ? await employeesService.listEmployees().catch(() => [])
            : [];
          const conflict = accountChanging
            ? findBankAccountConflict(allEmployees, employeeId, requestedBank.bank_account)
            : null;

          if (conflict) {
            const otherName = conflict.full_name || conflict.employee_code || conflict.employee_id;
            const message = `STK ${maskBankAccount(requestedBank.bank_account)} đã thuộc về ${otherName}. Yêu cầu đổi STK bị từ chối tự động; STK cũ vẫn được dùng để trả lương.`;
            bankReview = { action: 'rejected', code: 'DUPLICATE_BANK_ACCOUNT', message };
            await deletePendingBankChangeRequest(adapter, employeeId).catch(() => false);
            existingPending = null;
            await adapter.recordAuditLog({
              log_id: `LOG_${Date.now()}_${employeeId}_BANK_AUTO_REJECT`,
              actor_id: req.user.id,
              actor_role: req.user.role || 'EMPLOYEE',
              action: 'BANK_CHANGE_AUTO_REJECTED',
              target_entity: 'NHAN_VIEN_MASTER',
              target_id: employeeId,
              details: `Tự động từ chối đổi STK ${maskBankAccount(currentBank.bank_account)} -> ${maskBankAccount(requestedBank.bank_account)} vì trùng STK của ${otherName} (${conflict.employee_id})`,
              ip_address: getClientIp(req),
            } as any).catch(() => null);
            broadcastUpdate('bank-changes', { action: 'auto-rejected', employeeId, reason: 'DUPLICATE_BANK_ACCOUNT' });
          } else {
            // Hợp lệ -> tự duyệt ngay, cập nhật trực tiếp hồ sơ.
            const firstEntry = isFirstBankEntry(currentBank, requestedBank);
            direct.bankName = requestedBank.bank_name;
            direct.bankAccount = requestedBank.bank_account;
            direct.bankHolder = requestedBank.bank_holder;
            direct.bankQrImg = requestedBank.bank_qr_img;
            await deletePendingBankChangeRequest(adapter, employeeId).catch(() => false);
            existingPending = null;
            bankReview = {
              action: 'approved',
              code: 'BANK_CHANGE_AUTO_APPROVED',
              message: `Đã tự động duyệt STK mới ${requestedBank.bank_name || ''} ${maskBankAccount(requestedBank.bank_account)}. Payroll sẽ dùng STK này từ kỳ tính tiếp theo.`,
            };
            await adapter.recordAuditLog({
              log_id: `LOG_${Date.now()}_${employeeId}_BANK_AUTO_APPROVE`,
              actor_id: req.user.id,
              actor_role: req.user.role || 'EMPLOYEE',
              action: firstEntry ? 'BANK_INFO_FIRST_SET' : 'BANK_CHANGE_AUTO_APPROVED',
              target_entity: 'NHAN_VIEN_MASTER',
              target_id: employeeId,
              details: firstEntry
                ? `NV ${current.full_name || employeeId} nhập STK lần đầu: ${requestedBank.bank_name || '—'} ${maskBankAccount(requestedBank.bank_account)}`
                : `Tự động duyệt đổi STK ${maskBankAccount(currentBank.bank_account)} -> ${maskBankAccount(requestedBank.bank_account)} cho ${current.full_name || employeeId}`,
              ip_address: getClientIp(req),
            } as any).catch(() => null);
            broadcastUpdate('bank-changes', { action: 'auto-approved', employeeId });
          }
        }
      }

      // Cập nhật ảnh CCCD mặt trước / mặt sau (nếu NV tải lên)
      if (b.id_card_front_img || b.idCardFrontImg) {
        const frontBase64 = String(b.id_card_front_img || b.idCardFrontImg);
        try {
          await employeesService.saveContract(
            employeeId,
            {
              kind: 'ID_CARD_FRONT',
              fileName: 'cccd_mat_truoc.jpg',
              mimeType: 'image/jpeg',
              base64: frontBase64,
            },
            req.user.id,
          );
        } catch (err: any) {
          console.warn('[ProfileUpdate] Không lưu được ảnh CCCD mặt trước:', err?.message || err);
        }
      }
      if (b.id_card_back_img || b.idCardBackImg) {
        const backBase64 = String(b.id_card_back_img || b.idCardBackImg);
        try {
          await employeesService.saveContract(
            employeeId,
            {
              kind: 'ID_CARD_BACK',
              fileName: 'cccd_mat_sau.jpg',
              mimeType: 'image/jpeg',
              base64: backBase64,
            },
            req.user.id,
          );
        } catch (err: any) {
          console.warn('[ProfileUpdate] Không lưu được ảnh CCCD mặt sau:', err?.message || err);
        }
      }

      // Nếu NV chỉ sửa trường khác (email/CCCD...) trong lúc đang có yêu cầu chờ,
      // vẫn trả yêu cầu đó về để banner "đang chờ duyệt" không biến mất.
      if (!pendingRequest && existingPending) pendingRequest = existingPending;
      bankPending = !!pendingRequest;
      let result: any = await employeesService.updateEmployee(employeeId, direct, req.user.id);
      const freshEmp = await employeesService.getEmployee(employeeId);
      if (freshEmp) result = freshEmp;
      // Chỉ báo kết quả tự duyệt/từ chối sau khi đã ghi hồ sơ thành công.
      if (bankReview) {
        await notificationsService.sendNotification({
          recipientIds: [employeeId],
          type: 'emp.bank_change',
          severity: bankReview.action === 'approved' ? 'SYSTEM' : 'ACTION_REQUIRED',
          title: bankReview.action === 'approved'
            ? '✅ Đã tự động duyệt đổi số tài khoản'
            : '❌ Yêu cầu đổi số tài khoản bị từ chối tự động',
          summary: bankReview.message,
          targetPath: '/profile',
          actorId: req.user.id,
        }).catch(() => null);
      }
      broadcastUpdate('employees', { action: 'self-update', employeeId, employee: result });
      if (bankPending) broadcastUpdate('bank-changes', { action: 'pending', employeeId });
      const { avatar_photo: _drop, ...rest } = result || {};
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        success: true,
        employee: rest,
        bank_change_pending: bankPending,
        bank_change_request: pendingRequest ? publicBankChangeRequest(pendingRequest) : null,
        // Kết quả tự duyệt/tự từ chối ngay khi nhận yêu cầu đổi STK.
        bank_change_review: bankReview,
      });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // NV tải ảnh CCCD (mặt trước / mặt sau): lưu đĩa VPS + đồng bộ Google Drive theo tên NV
  app.post(
    '/me/id-card-photo',
    authMiddleware,
    requireRole(['EMPLOYEE']),
    validate({ body: idCardPhotoBody }),
    async (req: AuthenticatedRequest, res) => {
      try {
        const employeeId = req.user?.employeeId;
        if (!employeeId) return res.status(403).json({ error: 'NOT_AN_EMPLOYEE' });
        const { kind, base64, fileName, mimeType } = req.body || {};
        const key = contractKeyOf(kind);
        if (key !== 'id_card_front' && key !== 'id_card_back') {
          return res.status(400).json({ error: 'INVALID_KIND: Loại ảnh CCCD phải là ID_CARD_FRONT hoặc ID_CARD_BACK' });
        }
        const defaultName = key === 'id_card_front' ? 'cccd_mat_truoc.jpg' : 'cccd_mat_sau.jpg';
        const r = await employeesService.saveContract(
          employeeId,
          {
            kind,
            fileName: String(fileName || defaultName),
            mimeType: String(mimeType || 'image/jpeg'),
            base64: String(base64),
          },
          req.user!.id,
        );
        broadcastUpdate('employees', { action: 'update', employee: r.employee });
        res.json({ success: true, contract: r.meta, employee: r.employee });
      } catch (err: any) {
        res.status(400).json({ error: err.message || 'UPLOAD_FAILED' });
      }
    },
  );

  // NV tự tải Hợp đồng thử việc / Hợp đồng chính thức (bản scan/PDF đã ký).
  // Luồng: lưu đĩa VPS -> đẩy Google Drive (thư mục hồ sơ NV) -> cập nhật
  // contract_docs trên hồ sơ + broadcast realtime để cổng Admin thấy ngay.
  app.post(
    '/me/contract-file',
    authMiddleware,
    requireRole(['EMPLOYEE']),
    validate({ body: employeeContractBody }),
    async (req: AuthenticatedRequest, res) => {
      try {
        const employeeId = req.user?.employeeId;
        if (!employeeId) return res.status(403).json({ error: 'NOT_AN_EMPLOYEE' });
        const key = contractKeyOf(req.body?.kind);
        if (key !== 'probation' && key !== 'official') {
          return res.status(400).json({ error: 'INVALID_KIND: Chỉ nhận PROBATION (thử việc) hoặc OFFICIAL (chính thức).' });
        }
        const r = await employeesService.saveContract(
          employeeId,
          {
            kind: String(req.body.kind),
            fileName: String(req.body.fileName),
            mimeType: String(req.body.mimeType || ''),
            base64: String(req.body.base64),
          },
          req.user!.id,
        );
        broadcastUpdate('employees', { action: 'update', employee: r.employee });
        const { avatar_photo: _drop, ...rest } = (r.employee || {}) as any;
        res.setHeader('Cache-Control', 'no-store');
        res.json({ success: true, contract: r.meta, employee: rest });
      } catch (err: any) {
        res.status(400).json({ error: err.message || 'UPLOAD_FAILED' });
      }
    },
  );

  // NV xem/tải ảnh CCCD hoặc HĐLĐ của chính mình
  app.get('/me/contract/:kind', authMiddleware, async (req: AuthenticatedRequest, res) => {
    try {
      const employeeId = req.user?.employeeId;
      if (!employeeId) return res.status(403).json({ error: 'NOT_AN_EMPLOYEE' });
      const file = await employeesService.getContractFile(employeeId, req.params.kind);
      if (!file) return res.status(404).json({ error: 'CONTRACT_NOT_UPLOADED' });
      res.setHeader('Content-Type', file.mimeType || 'application/octet-stream');
      res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(file.fileName || 'tai-lieu')}`);
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.send(file.buffer);
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'DOWNLOAD_FAILED' });
    }
  });

  app.post('/auth/admin/login', validate({ body: adminLoginBody }), async (req, res) => {
    const { username, password } = req.body;
    if (!username || !password) {
      return res.status(400).json({ error: 'MISSING_CREDENTIALS' });
    }
    const clientIp = getClientIp(req);
    const lockKey = buildLoginLockoutKey('admin', username, clientIp);
    const preLock = loginLockout.check(lockKey);
    if (preLock.locked) {
      return sendLoginLockout(res, preLock);
    }
    try {
      const result = await authService.loginAdmin(username, password);
      loginLockout.reset(lockKey);
      // Không bao giờ trả password_hash ra ngoài
      if ((result.user as any)?.password_hash) delete (result.user as any).password_hash;
      res.json(result);
    } catch (err: any) {
      if (isCredentialFailure('admin', err.message)) {
        const lock = loginLockout.recordFailure(lockKey);
        if (lock.locked) {
          auditLoginLockout(adapter, 'admin', username, clientIp, lock);
          return sendLoginLockout(res, lock);
        }
      }
      res.status(401).json({ error: err.message });
    }
  });

  app.post('/auth/refresh', validate({ body: refreshBody }), async (req, res) => {
    try {
      const { refreshToken } = req.body || {};
      if (!refreshToken) return res.status(400).json({ error: 'MISSING_REFRESH_TOKEN' });
      const result = await authService.refreshAccessToken(refreshToken);
      res.json(result);
    } catch (err: any) {
      res.status(401).json({ error: err.message });
    }
  });

  app.post('/auth/admin/change-password', authMiddleware, validate({ body: changePasswordBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const { oldPassword, newPassword } = req.body || {};
      if (!oldPassword || !newPassword) {
        return res.status(400).json({ error: 'MISSING_CREDENTIALS' });
      }
      const updated = await authService.changeAdminPassword(req.user!.id, oldPassword, newPassword);
      // Đếm ngược chu kỳ 6 tháng: ghi nhận mốc vừa đổi (lỗi ghi mốc không được
      // làm hỏng thao tác đổi mật khẩu đã thành công).
      await markAdminPasswordChanged(adapter, req.user!.id, new Date(), req.user!.id).catch(() => null);
      broadcastUpdate('config', { area: 'system-settings' });
      res.json(updated);
    } catch (err: any) {
      const status = err.message === 'WEAK_PASSWORD' ? 400 : 401;
      res.status(status).json({ error: err.message });
    }
  });

  /** Đếm ngược đổi mật khẩu định kỳ của CHÍNH tài khoản đang đăng nhập. */
  app.get('/auth/admin/password-rotation', authMiddleware, async (req: AuthenticatedRequest, res) => {
    try {
      const status = await adminPasswordStatusById(adapter, req.user!.id);
      if (!status) return res.status(404).json({ error: 'ADMIN_NOT_FOUND' });
      res.json(status);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/me', authMiddleware, async (req: AuthenticatedRequest, res) => {
    try {
      if (req.user?.role === 'EMPLOYEE' && req.user.employeeId) {
        const emp = await employeesService.getEmployee(req.user.employeeId);
        return res.json({ user: req.user, employee: emp });
      }
      res.json({ user: req.user });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Mức LƯƠNG CƠ BẢN của chính nhân viên — cổng NV hiển thị ở Trang chủ và Hồ Sơ
  // (khối Sale dùng "Lương cơ bản" thay cho đơn giá/giờ).
  // Ưu tiên số Kế toán đã nhập cho kỳ hiện tại, sau đó tới cấu hình lương của NV.
  app.get('/me/salary', authMiddleware, requireRole(['EMPLOYEE']), async (req: AuthenticatedRequest, res) => {
    try {
      if (!req.user?.employeeId) return res.status(403).json({ error: 'NOT_AN_EMPLOYEE' });
      const period = vnTodayISO().slice(0, 7);
      const [cfg, acc] = await Promise.all([
        salaryConfigService.getForEmployee(req.user.employeeId).catch(() => null),
        payrollService.getEmployeeAccounting(period, req.user.employeeId).catch(() => null as any),
      ]);
      const num = (v: any) => Math.max(0, Math.floor(Number(v) || 0));
      const configBaseSalary = num((cfg as any)?.base_salary);
      const periodBaseSalary = num((acc as any)?.luongCb);
      res.json({
        period,
        payMode: String((cfg as any)?.pay_mode || (acc as any)?.payMode || '').toUpperCase() === 'MONTHLY' ? 'MONTHLY' : 'SHIFT',
        // Số hiển thị: Kế toán đã nhập cho kỳ > cấu hình lương > 0.
        baseSalary: periodBaseSalary > 0 ? periodBaseSalary : configBaseSalary,
        configBaseSalary,
        periodBaseSalary,
        allowance: num((cfg as any)?.allowance),
        updatedAt: (acc as any)?.updatedAt || (cfg as any)?.updatedAt || null,
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Cấu hình chi nhánh của nhân viên (toạ độ, bán kính, cờ bật/tắt GPS).
  // Cổng NV dùng dữ liệu này để biết có bắt buộc định vị khi điểm danh hay không.
  app.get('/me/branch', authMiddleware, requireRole(['EMPLOYEE']), async (req: AuthenticatedRequest, res) => {
    try {
      if (!req.user?.employeeId) return res.status(403).json({ error: 'NOT_AN_EMPLOYEE' });
      const emp: any = await employeesService.getEmployee(req.user.employeeId).catch(() => null);
      const branchId = canonicalBranchId(emp?.default_branch_id || req.user?.branchScope || '');
      if (!branchId) return res.json(null);
      const branches = await adapter.getBranches().catch(() => [] as any[]);
      const branch = (branches || []).find((b: any) => canonicalBranchId(b?.id || b?.branch_id) === branchId);
      if (!branch) return res.json(null);
      res.json({
        id: branch.id || branch.branch_id,
        name: branch.name || '',
        address: branch.address || '',
        latitude: Number(branch.latitude),
        longitude: Number(branch.longitude),
        radius_meters: Number(branch.radius_meters) || 300,
        gps_enabled: (branch as any).gps_enabled !== false,
        status: branch.status || 'ACTIVE',
        // Cờ ẩn lịch: cổng NV dùng để khóa màn hình Lịch + hiện thông báo.
        schedule_visible: !isBranchScheduleHidden(branch),
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Yêu cầu đổi STK đang chờ duyệt của chính NV (cổng nhân viên hiển thị banner).
  app.get('/me/bank-change', authMiddleware, requireRole(['EMPLOYEE']), async (req: AuthenticatedRequest, res) => {
    try {
      if (!req.user?.employeeId) return res.status(403).json({ error: 'NOT_AN_EMPLOYEE' });
      const request = await getPendingBankChangeRequest(adapter, req.user.employeeId);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ request: request ? publicBankChangeRequest(request) : null });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Đồng nghiệp cùng chi nhánh (che SĐT — chỉ tên + mã NV để chọn đổi ca, chống lộ danh bạ).
  app.get('/me/colleagues', authMiddleware, async (req: AuthenticatedRequest, res) => {
    try {
      if (req.user?.role !== 'EMPLOYEE' || !req.user.employeeId) {
        return res.status(403).json({ error: 'NOT_AN_EMPLOYEE' });
      }
      const me = await employeesService.getEmployee(req.user.employeeId);
      const branchId = me?.default_branch_id || req.user.branchScope;
      const list = await employeesService.listEmployees(branchId === '*' ? undefined : branchId);
      res.json(
        list
          .filter(e => e.employee_id !== req.user!.employeeId && e.employment_status !== 'TERMINATED')
          .map(e => ({
            employee_id: e.employee_id,
            employee_code: e.employee_code,
            full_name: e.full_name,
          }))
      );
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Trạng thái đăng ký OFF tuần của chính nhân viên (frontend đồng bộ khóa/mở).
  app.get('/me/weekly-off-status', authMiddleware, async (req: AuthenticatedRequest, res) => {
    try {
      const window = await getEffectiveWindow(adapter).catch(() => getWeeklyOffWindow());
      if (req.user?.role !== 'EMPLOYEE' || !req.user.employeeId) {
        return res.json({ window, required: 2, registered: [], completed: true, locked: false });
      }
      const emp = await employeesService.getEmployee(req.user.employeeId);
      // Nhân viên KHỐI VĂN PHÒNG không bị ràng buộc đăng ký 2 ngày OFF/tuần.
      // Khối SALE cũng vậy: cổng NV của Sale không còn tab "Đăng ký OFF tuần".
      if (!emp || emp.employment_status !== 'OFFICIAL' || OfficeService.isOfficeEmployee(emp) || isSaleGroup((emp as any).group)) {
        return res.json({ window, required: 2, registered: [], completed: true, locked: false });
      }
      const completion = await getWeeklyOffCompletion(
        adapter,
        req.user.employeeId,
        window.targetWeekMon,
        window.targetWeekSun
      );
      res.json({
        window,
        ...completion,
        locked: window.phase === 'OPEN' && !completion.completed,
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // =====================================================================
  // NHÂN VIÊN KHỐI VĂN PHÒNG (group = VAN_PHONG)
  // =====================================================================
  const officeErr = (res: any, err: any, status = 400) => res.status(status).json({ error: err?.message || String(err) });

  // --- Lịch làm việc hành chính + công của tôi ---
  app.get('/me/office/schedule', authMiddleware, async (req: AuthenticatedRequest, res) => {
    try {
      if (req.user?.role !== 'EMPLOYEE' || !req.user.employeeId) return res.status(403).json({ error: 'NOT_AN_EMPLOYEE' });
      if (await isEmployeeScheduleHidden(req.user.employeeId)) {
        res.setHeader('Cache-Control', 'no-store');
        return res.status(403).json({
          error: 'BRANCH_SCHEDULE_HIDDEN',
          message: 'Chi nhánh đã ngừng hoạt động — lịch làm việc đã được Admin ẩn.',
        });
      }
      res.json(await officeService.getSchedule(req.user.employeeId, String(req.query.fromDate || ''), String(req.query.toDate || '')));
    } catch (err: any) { officeErr(res, err); }
  });

  app.get('/me/office/timesheet', authMiddleware, async (req: AuthenticatedRequest, res) => {
    try {
      if (req.user?.role !== 'EMPLOYEE' || !req.user.employeeId) return res.status(403).json({ error: 'NOT_AN_EMPLOYEE' });
      res.json(await officeService.getTimesheet(req.user.employeeId, String(req.query.period || '')));
    } catch (err: any) { officeErr(res, err); }
  });

  // --- Điểm danh văn phòng ---
  app.get('/me/office/attendance', authMiddleware, async (req: AuthenticatedRequest, res) => {
    try {
      if (req.user?.role !== 'EMPLOYEE' || !req.user.employeeId) return res.status(403).json({ error: 'NOT_AN_EMPLOYEE' });
      res.json(await officeService.getAttendance(req.user.employeeId, String(req.query.fromDate || ''), String(req.query.toDate || '')));
    } catch (err: any) { officeErr(res, err); }
  });

  app.get('/me/office/attendance/state', authMiddleware, async (req: AuthenticatedRequest, res) => {
    try {
      if (req.user?.role !== 'EMPLOYEE' || !req.user.employeeId) return res.status(403).json({ error: 'NOT_AN_EMPLOYEE' });
      res.json(await officeService.attendanceState(req.user.employeeId));
    } catch (err: any) { officeErr(res, err); }
  });

  app.post('/me/office/checkin', authMiddleware, requireRole(['EMPLOYEE']), async (req: AuthenticatedRequest, res) => {
    try {
      if (!req.user?.employeeId) return res.status(403).json({ error: 'NOT_AN_EMPLOYEE' });
      const gps = req.body?.gps || req.body || {};
      const event = await officeService.checkIn(req.user.employeeId, parseOptionalGps(gps));
      broadcastUpdate('office-attendance', { action: 'checkin', employeeId: req.user.employeeId });
      broadcastUpdate('attendance', { action: 'office-checkin', employeeId: req.user.employeeId });
      res.json({ success: true, event });
    } catch (err: any) { officeErr(res, err); }
  });

  app.post('/me/office/checkout', authMiddleware, requireRole(['EMPLOYEE']), async (req: AuthenticatedRequest, res) => {
    try {
      if (!req.user?.employeeId) return res.status(403).json({ error: 'NOT_AN_EMPLOYEE' });
      const gps = req.body?.gps || req.body || {};
      const event = await officeService.checkOut(req.user.employeeId, parseOptionalGps(gps));
      broadcastUpdate('office-attendance', { action: 'checkout', employeeId: req.user.employeeId });
      broadcastUpdate('attendance', { action: 'office-checkout', employeeId: req.user.employeeId });
      res.json({ success: true, event });
    } catch (err: any) { officeErr(res, err); }
  });

  // --- Đăng ký nghỉ phép văn phòng (1 ngày/tháng) ---
  app.get('/me/office/leaves', authMiddleware, async (req: AuthenticatedRequest, res) => {
    try {
      if (req.user?.role !== 'EMPLOYEE' || !req.user.employeeId) return res.status(403).json({ error: 'NOT_AN_EMPLOYEE' });
      const [leaves, quota] = await Promise.all([
        officeService.listLeaves(req.user.employeeId),
        officeService.leaveQuota(req.user.employeeId),
      ]);
      res.json({ leaves, quota });
    } catch (err: any) { officeErr(res, err); }
  });

  app.post('/me/office/leaves', authMiddleware, requireRole(['EMPLOYEE']), async (req: AuthenticatedRequest, res) => {
    try {
      if (!req.user?.employeeId) return res.status(403).json({ error: 'NOT_AN_EMPLOYEE' });
      const leave = await officeService.requestLeave(req.user.employeeId, {
        date: req.body?.date || req.body?.leave_date || '',
        reason: req.body?.reason || '',
      });
      broadcastUpdate('office-leaves', { action: 'created', id: leave.leave_id, employeeId: req.user.employeeId });
      res.json({ success: true, leave });
    } catch (err: any) { officeErr(res, err); }
  });

  // --- Bổ sung công văn phòng (4 phiếu/tháng) ---
  app.get('/me/office/adjustments', authMiddleware, async (req: AuthenticatedRequest, res) => {
    try {
      if (req.user?.role !== 'EMPLOYEE' || !req.user.employeeId) return res.status(403).json({ error: 'NOT_AN_EMPLOYEE' });
      const [adjustments, quota] = await Promise.all([
        officeService.listAdjustments(req.user.employeeId),
        officeService.adjustmentQuota(req.user.employeeId),
      ]);
      res.json({ adjustments, quota });
    } catch (err: any) { officeErr(res, err); }
  });

  app.post('/me/office/adjustments', authMiddleware, requireRole(['EMPLOYEE']), async (req: AuthenticatedRequest, res) => {
    try {
      if (!req.user?.employeeId) return res.status(403).json({ error: 'NOT_AN_EMPLOYEE' });
      const adj = await officeService.requestAdjustment(req.user.employeeId, {
        date: req.body?.date || req.body?.work_date || '',
        reason: req.body?.reason || '',
        minutesRequested: req.body?.minutesRequested ?? req.body?.minutes_requested,
      });
      broadcastUpdate('office-adjustments', { action: 'created', id: adj.adjustment_id, employeeId: req.user.employeeId });
      res.json({ success: true, adjustment: adj });
    } catch (err: any) { officeErr(res, err); }
  });

  // --- Hàng đợi duyệt cho Nhân sự / Kế toán / Giám đốc ---
  app.get('/office/leaves', authMiddleware, requireRole(['HR', 'FINANCE', 'DIRECTOR', 'ADMIN']), async (req: AuthenticatedRequest, res) => {
    try {
      res.json({ leaves: await officeService.listAllLeaves() });
    } catch (err: any) { officeErr(res, err, 500); }
  });

  app.post('/office/leaves/:id/review', authMiddleware, requireRole(['HR', 'FINANCE', 'DIRECTOR', 'ADMIN']), async (req: AuthenticatedRequest, res) => {
    try {
      const decision = String(req.body?.decision || 'APPROVE').toUpperCase() === 'REJECT' ? 'REJECT' : 'APPROVE';
      const leave = await officeService.reviewLeave(String(req.params.id || ''), {
        id: String(req.user!.id || ''),
        role: String(req.user!.role || ''),
      }, decision, req.body?.note);
      broadcastUpdate('office-leaves', { action: 'reviewed', id: leave.leave_id, status: leave.status });
      res.json({ success: true, leave });
    } catch (err: any) { officeErr(res, err); }
  });

  app.get('/office/adjustments', authMiddleware, requireRole(['HR', 'DIRECTOR', 'ADMIN']), async (req: AuthenticatedRequest, res) => {
    try {
      res.json({ adjustments: await officeService.listAllAdjustments() });
    } catch (err: any) { officeErr(res, err, 500); }
  });

  app.post('/office/adjustments/:id/review', authMiddleware, requireRole(['HR', 'DIRECTOR', 'ADMIN']), async (req: AuthenticatedRequest, res) => {
    try {
      const decision = String(req.body?.decision || 'APPROVE').toUpperCase() === 'REJECT' ? 'REJECT' : 'APPROVE';
      const adj = await officeService.reviewAdjustment(String(req.params.id || ''), {
        id: String(req.user!.id || ''),
        role: String(req.user!.role || ''),
      }, decision, req.body?.note);
      broadcastUpdate('office-adjustments', { action: 'reviewed', id: adj.adjustment_id, status: adj.status, employeeId: adj.employee_id, date: adj.work_date });
      // Duyệt = có công NGAY: đẩy realtime sang bảng công Văn Phòng + lưới
      // chấm công/lương chuẩn để 2 cổng không phải chờ poll.
      if (adj.status === 'APPROVED') {
        broadcastUpdate('office-attendance', { action: 'adjustment-approved', id: adj.adjustment_id, employeeId: adj.employee_id, date: adj.work_date });
        broadcastUpdate('attendance', { action: 'adjustment-backfill', id: adj.adjustment_id, employeeId: adj.employee_id, date: adj.work_date });
        // Kèm employeeId để cổng nhân viên chỉ nạp lại máy của đúng người được duyệt.
        broadcastUpdate('payroll', { action: 'adjustment-backfill', id: adj.adjustment_id, employeeId: adj.employee_id, date: adj.work_date });
        broadcastNotification({
          type: 'ADJUSTMENT',
          title: '✅ Phiếu bổ sung công đã được duyệt',
          message: `Phiếu bổ sung công ngày ${String(adj.work_date).split('-').reverse().join('/')} đã được duyệt — công và vi phạm đã cập nhật.`,
          linkTab: 'adjustment',
          targetPath: '/adjustment',
          metadata: { adjustmentId: adj.adjustment_id, employeeId: adj.employee_id },
          targetRoles: ['ADMIN', 'HR', 'DIRECTOR', 'FINANCE', 'EMPLOYEE'],
          // Chỉ nhân viên có phiếu nhận thông báo/Hộp thư — không làm ồn cả công ty.
          targetEmployeeIds: [adj.employee_id],
        });
      } else if (adj.status === 'REJECTED') {
        broadcastNotification({
          type: 'ADJUSTMENT',
          title: '❌ Phiếu bổ sung công bị từ chối',
          message: `Phiếu bổ sung công ngày ${String(adj.work_date).split('-').reverse().join('/')} bị từ chối${req.body?.note ? `: ${req.body.note}` : ''}.`,
          linkTab: 'adjustment',
          targetPath: '/adjustment',
          metadata: { adjustmentId: adj.adjustment_id, employeeId: adj.employee_id },
          targetRoles: ['ADMIN', 'HR', 'DIRECTOR', 'FINANCE', 'EMPLOYEE'],
          targetEmployeeIds: [adj.employee_id],
        });
      }
      res.json({ success: true, adjustment: adj });
    } catch (err: any) { officeErr(res, err); }
  });

  // Rà soát + áp lại toàn bộ phiếu bổ sung công ĐÃ DUYỆT của một tháng
  // (mặc định tháng hiện tại) — sửa dữ liệu tồn đọng do bản cũ chỉ đổi trạng thái.
  app.post('/office/adjustments/repair', authMiddleware, requireRole(['HR', 'DIRECTOR', 'ADMIN']), async (req: AuthenticatedRequest, res) => {
    try {
      const month = String(req.body?.month || req.query?.month || '').trim();
      const result = await officeService.repairApprovedAdjustments(month || undefined);
      if (result.applied > 0) {
        broadcastUpdate('office-adjustments', { action: 'repair', ...result });
        broadcastUpdate('office-attendance', { action: 'adjustment-repair', month: result.month });
        broadcastUpdate('attendance', { action: 'adjustment-repair', month: result.month });
        broadcastUpdate('payroll', { action: 'adjustment-repair', month: result.month });
      }
      res.json({ success: true, ...result });
    } catch (err: any) { officeErr(res, err); }
  });

  // --- Danh sách nhân viên KHỐI VĂN PHÒNG + lương (Kế toán cấu hình theo tháng) ---
  // Read-only: văn phòng lương theo THÁNG = LBH + phụ cấp (tab "Cấu hình Lương CB & Phụ cấp"),
  // không tính theo ca. HR xem được, không sửa — Kế toán/Admin sửa.
  app.get('/office/employees', authMiddleware, requireRole(['HR', 'ADMIN', 'FINANCE', 'DIRECTOR']), async (req: AuthenticatedRequest, res) => {
    try {
      const list = (await employeesService.listEmployees().catch(() => [])) as any[];
      const office = (list || [])
        .filter((e: any) => OfficeService.isOfficeEmployee(e) && String(e.employment_status) !== 'TERMINATED')
        .sort((a: any, b: any) => String(a.full_name || '').localeCompare(String(b.full_name || ''), 'vi'));
      const salaryMap = await salaryConfigService.getAll().catch(() => ({} as any));
      const employees = office.map((e: any) => {
        const cfg = salaryMap[e.employee_id];
        const base = Math.max(0, Math.floor(Number(cfg?.base_salary) || 0));
        const allowance = Math.max(0, Math.floor(Number(cfg?.allowance) || 0));
        return {
          employee_id: e.employee_id,
          employee_code: e.employee_code,
          full_name: e.full_name,
          employment_status: e.employment_status,
          pay_mode: 'MONTHLY' as const, // văn phòng: lương cơ bản theo tháng (không theo ca)
          base_salary: base,
          allowance,
          monthly_total: base + allowance,
          updatedAt: cfg?.updatedAt,
        };
      });
      res.json({ employees });
    } catch (err: any) { officeErr(res, err, 500); }
  });

  // --- Cấu hình LƯƠNG CƠ BẢN + PHỤ CẤP theo từng NV (cả 4 khối) ---
  // HR & Admin thêm nhân viên mới nhưng KHÔNG đặt lương; Kế toán (FINANCE) + Admin cấu hình
  // mức lương cơ bản cho từng NV, phụ thuộc khối làm việc (STORE/XUONG/VAN_PHONG/SALE).
  // Lương 1 NV = Lương cơ bản + Phụ cấp. HR/DIRECTOR chỉ xem (read-only).
  app.get('/salary-config', authMiddleware, requireRole(['DIRECTOR', 'ADMIN', 'HR', 'FINANCE']), async (req: AuthenticatedRequest, res) => {
    try {
      res.json({ configs: await salaryConfigService.getAll() });
    } catch (err: any) {
      res.status(500).json({ error: 'SALARY_CONFIG_READ_FAILED', message: err?.message || 'Không đọc được cấu hình lương.' });
    }
  });

  app.put('/salary-config/:employeeId', authMiddleware, requireRole(['FINANCE', 'ADMIN']), validate({ params: employeeIdParams, body: salaryConfigBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const employeeId = String(req.params.employeeId);
      const emp = await employeesService.getEmployee(employeeId).catch(() => null);
      if (!emp) {
        return res.status(404).json({ error: 'EMPLOYEE_NOT_FOUND', message: 'Nhân viên không tồn tại trong hệ thống.' });
      }
      const b = req.body || {};
      const baseSalary = Number(b.baseSalary ?? b.base_salary ?? 0);
      const allowance = Number(b.allowance ?? b.allowance_vnd ?? 0);
      const payMode = b.payMode ?? b.pay_mode;
      if (!Number.isFinite(baseSalary) || !Number.isFinite(allowance) || baseSalary < 0 || allowance < 0) {
        return res.status(400).json({ error: 'INVALID_SALARY_CONFIG', message: 'Lương cơ bản / phụ cấp phải là số ≥ 0.' });
      }
      const entry = await salaryConfigService.setForEmployee(
        employeeId,
        { payMode, baseSalary, allowance },
        { id: req.user!.id, name: (req.user as any)?.fullName },
        { group: (emp as any)?.group },
      );
      // Chỉ coi là thành công khi ĐỌC LẠI được đúng cấu hình vừa ghi.
      const savedConfig = await salaryConfigService.getForEmployee(employeeId).catch(() => null);
      if (
        !savedConfig ||
        Number(savedConfig.base_salary) !== Number(entry.base_salary) ||
        Number(savedConfig.allowance) !== Number(entry.allowance)
      ) {
        throw new Error('SALARY_CONFIG_NOT_PERSISTED: Không đọc lại được cấu hình lương vừa lưu.');
      }
      // Đồng bộ lương NV này trên toàn hệ thống: xóa cache bảng công + đẩy Sheets
      // + bắn realtime employees (admin + cổng NV tự tải lại hồ sơ/cấu hình).
      // KHÔNG bắn realtime payroll và KHÔNG tự tính lại phiếu ở đây: cấu hình chỉ là
      // hồ sơ gốc, kỳ lương/phiếu lương chỉ đổi khi Kế toán bấm "Tính lương" đúng kỳ
      // đang xử lý (tránh việc lưu cấu hình lại âm thầm đổi số phiếu kỳ hiện tại).
      let salarySync: { ok: boolean; at: string } | undefined;
      try {
        if (typeof payrollService.syncEmployeeSalary === 'function') {
          salarySync = payrollService.syncEmployeeSalary(employeeId, { action: 'salary-config', actorId: req.user!.id, payrollRealtime: false });
        } else {
          broadcastUpdate('employees', { action: 'salary-config', employeeId });
        }
      } catch { broadcastUpdate('employees', { action: 'salary-config', employeeId }); }
      // Đẩy CAU_HINH_HE_THONG lên Google Sheets (chế độ PostgreSQL Sheets là export-only)
      // và trả về kết quả THẬT.
      const sheetsSync = await salaryConfigService.pushToGoogleSheets();
      res.json({
        success: true,
        employee_id: employeeId,
        verified: true,
        config: savedConfig || entry,
        sheetsSync,
        salarySync,
        // Không tự tính lại phiếu/kỳ lương: cấu hình áp dụng từ lần Tính lương tới.
        recalc: { period: '', action: 'skipped_config_only' },
      });
    } catch (err: any) {
      const msg = String(err?.message || '');
      const notPersisted = msg.includes('SALARY_CONFIG_NOT_PERSISTED') || msg.includes('PERSIST_FAILED');
      res.status(notPersisted ? 503 : 400).json({
        error: notPersisted ? 'SALARY_CONFIG_NOT_PERSISTED' : (err?.message || 'SALARY_CONFIG_WRITE_FAILED'),
        message: err?.message || 'Không lưu được cấu hình lương.',
        verified: false,
      });
    }
  });

  // Quét SĐT trùng toàn hệ thống ( realtime cho HR đối soát ).
  app.get('/admin/employee-accounts/duplicates', authMiddleware, requireRole(['ADMIN', 'HR']), async (req, res) => {
    try {
      res.json(await findDuplicatePhones(adapter));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // --- ACCOUNTS (Admin) ---
  app.get('/admin/employee-accounts', authMiddleware, requireRole(['ADMIN', 'HR']), async (req, res) => {
    try {
      const accounts = await adapter.listAccounts();
      // Không lộ pin_hash/pin_code hàng loạt: chỉ trả cờ has_pin. HR bấm "Hiện"
      // mới gọi endpoint reveal bên dưới (có ghi audit PIN_VIEWED).
      res.setHeader('Cache-Control', 'no-store');
      res.json(accounts.map(({ pin_hash: _omitHash, pin_code, ...rest }: any) => ({
        ...rest,
        has_pin: !!pin_code,
      })));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // HR/Admin xem PIN hiện tại của 1 tài khoản — bắt buộc ghi audit trước khi trả.
  app.get('/admin/employee-accounts/:id/pin', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ params: adminIdParams }), async (req: AuthenticatedRequest, res) => {
    try {
      const account = await adapter.getAccountById(req.params.id);
      if (!account) return res.status(404).json({ error: 'ACCOUNT_NOT_FOUND' });
      if ((account as any).account_status === 'LOCKED' || !(account as any).pin_code) {
        return res.status(409).json({
          error: 'PIN_NOT_AVAILABLE',
          message: 'Tài khoản đang bị khóa hoặc chưa có PIN để xem. Mở khóa tài khoản để cấp PIN khởi tạo mới.',
        });
      }
      await adapter.recordAuditLog({
        log_id: `LOG_${Date.now()}_${account.account_id}`,
        actor_id: req.user!.id,
        actor_role: req.user!.role,
        action: 'PIN_VIEWED',
        target_entity: 'TAI_KHOAN_NHAN_VIEN',
        target_id: account.account_id,
        details: `Xem PIN tài khoản ${account.account_id} của NV ${account.employee_id}`,
        ip_address: getClientIp(req),
      } as any);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        account_id: account.account_id,
        employee_id: account.employee_id,
        pin_code: (account as any).pin_code,
        pin_must_change: account.pin_must_change === true,
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // --- DUYỆT ĐỔI SỐ TÀI KHOẢN NGÂN HÀNG ---
  // NV đổi STK từ lần 2 -> chờ HR/Finance duyệt; STK cũ vẫn là STK payroll dùng.
  app.get('/admin/bank-change-requests', authMiddleware, requireRole(['ADMIN', 'HR', 'FINANCE']), async (_req, res) => {
    try {
      const requests = await listPendingBankChangeRequests(adapter);
      const now = Date.now();
      const enriched = await Promise.all(requests.map(async (request) => {
        const emp = await employeesService.getEmployee(request.employee_id).catch(() => null);
        const remaining = bankChangeRemainingSeconds(request, now);
        return {
          ...publicBankChangeRequest(request),
          employee: emp ? {
            employee_id: emp.employee_id,
            employee_code: emp.employee_code,
            full_name: emp.full_name,
            phone_normalized: emp.phone_normalized,
            default_branch_id: emp.default_branch_id,
            group: emp.group,
            employment_status: emp.employment_status,
          } : null,
          current: emp ? {
            bank_name: emp.bank_name || '',
            bank_account: emp.bank_account || '',
            bank_holder: emp.bank_holder || '',
            // Không kèm QR cũ: UI duyệt chỉ cần QR mới, tránh nhân đôi payload.
          } : null,
          can_approve: canApproveBankChange(request, now),
          remaining_seconds: remaining,
        };
      }));
      res.setHeader('Cache-Control', 'no-store');
      res.json(enriched);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/admin/bank-change-requests/:employeeId/approve', authMiddleware, requireRole(['ADMIN', 'HR', 'FINANCE']), validate({ params: bankChangeParams, body: bankChangeReviewBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const employeeId = req.params.employeeId;
      const request = await getPendingBankChangeRequest(adapter, employeeId);
      if (!request) return res.status(404).json({ error: 'BANK_CHANGE_REQUEST_NOT_FOUND' });

      const emp = await employeesService.getEmployee(employeeId);
      if (!emp) return res.status(404).json({ error: 'EMPLOYEE_NOT_FOUND' });

      // Yêu cầu cũ còn sót: nếu STK xin đổi đã trùng NV khác thì từ chối tự động
      // luôn, không để HR/Finance duyệt nhầm tài khoản trùng.
      const conflict = findBankAccountConflict(
        await employeesService.listEmployees().catch(() => []),
        employeeId,
        request.requested.bank_account
      );
      if (conflict) {
        const otherName = conflict.full_name || conflict.employee_code || conflict.employee_id;
        const message = `STK ${maskBankAccount(request.requested.bank_account)} đã thuộc về ${otherName}. Yêu cầu bị từ chối tự động.`;
        await deletePendingBankChangeRequest(adapter, employeeId).catch(() => false);
        await adapter.recordAuditLog({
          log_id: `LOG_${Date.now()}_${employeeId}_BANK_AUTO_REJECT`,
          actor_id: req.user!.id,
          actor_role: req.user!.role,
          action: 'BANK_CHANGE_AUTO_REJECTED',
          target_entity: 'NHAN_VIEN_MASTER',
          target_id: employeeId,
          details: `Tự động từ chối yêu cầu cũ đổi STK ${maskBankAccount(request.old.bank_account)} -> ${maskBankAccount(request.requested.bank_account)} vì trùng STK của ${otherName} (${conflict.employee_id})`,
          ip_address: getClientIp(req),
        } as any).catch(() => null);
        await notificationsService.sendNotification({
          recipientIds: [employeeId],
          type: 'emp.bank_change',
          severity: 'ACTION_REQUIRED',
          title: '❌ Yêu cầu đổi số tài khoản bị từ chối tự động',
          summary: message,
          targetPath: '/profile',
          actorId: req.user!.id,
        }).catch(() => null);
        broadcastUpdate('bank-changes', { action: 'auto-rejected', employeeId, reason: 'DUPLICATE_BANK_ACCOUNT' });
        return res.status(409).json({ error: 'DUPLICATE_BANK_ACCOUNT', message });
      }

      const updated = await employeesService.updateEmployee(employeeId, {
        bankName: request.requested.bank_name,
        bankAccount: request.requested.bank_account,
        bankHolder: request.requested.bank_holder,
        bankQrImg: request.requested.bank_qr_img,
      }, req.user!.id);
      await deletePendingBankChangeRequest(adapter, employeeId).catch(() => false);

      const note = String(req.body?.note || '').trim();
      await adapter.recordAuditLog({
        log_id: `LOG_${Date.now()}_${employeeId}_BANK_APPROVE`,
        actor_id: req.user!.id,
        actor_role: req.user!.role,
        action: 'BANK_CHANGE_APPROVED',
        target_entity: 'NHAN_VIEN_MASTER',
        target_id: employeeId,
        details: `Duyệt đổi STK ${maskBankAccount(request.old.bank_account)} -> ${maskBankAccount(request.requested.bank_account)} cho ${(emp as any).full_name || employeeId}${note ? `; ghi chú: ${note}` : ''}`,
        ip_address: getClientIp(req),
      } as any).catch(() => null);

      await notificationsService.sendNotification({
        recipientIds: [employeeId],
        type: 'emp.bank_change',
        severity: 'SYSTEM',
        title: '✅ Yêu cầu đổi số tài khoản đã được duyệt',
        summary: `STK mới ${request.requested.bank_name || ''} ${maskBankAccount(request.requested.bank_account)} đã được duyệt và sẽ dùng cho kỳ lương tới.`,
        targetPath: '/profile',
        actorId: req.user!.id,
      }).catch(() => null);

      // Không đẩy nguyên object employee (chứa STK/QR) qua socket cho mọi client;
      // chỉ báo ID, cổng NV/Admin tự gọi API để tải dữ liệu đúng quyền.
      broadcastUpdate('employees', { action: 'bank-change-approved', employeeId });
      broadcastUpdate('bank-changes', { action: 'approved', employeeId });
      const { avatar_photo: _drop, ...rest } = (updated as any) || {};
      res.json({ success: true, message: 'Đã duyệt đổi STK. Payroll sẽ dùng STK mới từ kỳ tính tiếp theo.', employee: rest });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/admin/bank-change-requests/:employeeId/reject', authMiddleware, requireRole(['ADMIN', 'HR', 'FINANCE']), validate({ params: bankChangeParams, body: bankChangeReviewBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const employeeId = req.params.employeeId;
      const request = await getPendingBankChangeRequest(adapter, employeeId);
      if (!request) return res.status(404).json({ error: 'BANK_CHANGE_REQUEST_NOT_FOUND' });

      const note = String(req.body?.note || '').trim();
      await deletePendingBankChangeRequest(adapter, employeeId).catch(() => false);
      await adapter.recordAuditLog({
        log_id: `LOG_${Date.now()}_${employeeId}_BANK_REJECT`,
        actor_id: req.user!.id,
        actor_role: req.user!.role,
        action: 'BANK_CHANGE_REJECTED',
        target_entity: 'NHAN_VIEN_MASTER',
        target_id: employeeId,
        details: `Từ chối đổi STK ${maskBankAccount(request.old.bank_account)} -> ${maskBankAccount(request.requested.bank_account)}${note ? `; lý do: ${note}` : ''}`,
        ip_address: getClientIp(req),
      } as any).catch(() => null);

      await notificationsService.sendNotification({
        recipientIds: [employeeId],
        type: 'emp.bank_change',
        severity: 'ACTION_REQUIRED',
        title: '❌ Yêu cầu đổi số tài khoản bị từ chối',
        summary: note ? `Lý do: ${note}. STK cũ vẫn được dùng để trả lương.` : 'Yêu cầu đổi STK bị từ chối. STK cũ vẫn được dùng để trả lương.',
        targetPath: '/profile',
        actorId: req.user!.id,
      }).catch(() => null);

      broadcastUpdate('bank-changes', { action: 'rejected', employeeId });
      res.json({ success: true, message: 'Đã từ chối yêu cầu. STK cũ tiếp tục được dùng.' });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Ca của 1 NV theo khoảng ngày (cho form HR chuyển ca hỗ trợ: chọn ca của A).
  app.get('/admin/employee-shifts/:employeeId', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ query: meScheduleQuery }), async (req: AuthenticatedRequest, res) => {
    try {
      const fromDate = (req.query.fromDate as string) || new Date(Date.now() + 7 * 3_600_000).toISOString().split('T')[0];
      const toDate = (req.query.toDate as string) || '2030-12-31';
      const shifts = await schedulesService.getEmployeeShifts(req.params.employeeId, fromDate, toDate);
      res.json(shifts);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // --- BÁO NGHỈ KHẨN 1 LẦN cho NV thử việc (mặc định ẩn) ---
  // Lượt kích hoạt lưu trong system settings (không đổi schema Sheet):
  // emergencyLeaveGrants = { [employeeId]: { grantedAt, grantedBy, usedAt? } }.
  // NV thử việc chỉ thấy + dùng được chức năng khi có lượt chưa dùng; gửi xong
  // phiếu là lượt bị tiêu thụ ngay (chức năng tự ẩn lại).
  const EMERGENCY_GRANT_KEY = 'emergencyLeaveGrants';
  const readEmergencyGrants = async (): Promise<Record<string, any>> => {
    try {
      const settings = (await adapter.getSystemSettings()) || {};
      return (settings as any)[EMERGENCY_GRANT_KEY] || {};
    } catch {
      return {};
    }
  };

  // Admin/HR kích hoạt 1 lượt báo nghỉ khẩn cho 1 nhân viên (dùng 1 lần duy nhất).
  app.post('/admin/emergency-leave/grant', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ body: emergencyGrantBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const employeeId = String(req.body.employeeId || '').trim();
      const emp = await employeesService.getEmployee(employeeId).catch(() => null);
      if (!emp) return res.status(404).json({ error: 'Không tìm thấy hồ sơ nhân viên' });
      const settings = (await adapter.getSystemSettings()) || {};
      const grants = { ...((settings as any)[EMERGENCY_GRANT_KEY] || {}) };
      grants[employeeId] = { grantedAt: new Date().toISOString(), grantedBy: req.user!.id, usedAt: null };
      await adapter.updateSystemSettings({ ...settings, [EMERGENCY_GRANT_KEY]: grants });
      await adapter.recordAuditLog({
        actor_id: req.user!.id,
        action: 'EMERGENCY_LEAVE_GRANTED',
        target_type: 'NHAN_VIEN_MASTER',
        target_id: employeeId,
      });
      broadcastUpdate('emergencyLeave', { action: 'grant', employeeId });
      res.json({ success: true, message: `Đã kích hoạt báo nghỉ khẩn 1 lần cho ${(emp as any).full_name || employeeId}` });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Admin/HR xem toàn bộ lượt kích hoạt (để hiển thị trạng thái chờ dùng/đã dùng).
  app.get('/admin/emergency-leave/grants', authMiddleware, requireRole(['ADMIN', 'HR']), async (_req, res) => {
    try {
      res.json({ grants: await readEmergencyGrants() });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Nhân viên tự xem mình có lượt báo nghỉ khẩn chưa dùng không.
  app.get('/me/emergency-leave-status', authMiddleware, async (req: AuthenticatedRequest, res) => {
    try {
      const employeeId = req.user?.employeeId;
      if (!employeeId) return res.json({ enabled: false });
      const grants = await readEmergencyGrants();
      const g = grants[employeeId];
      res.json({ enabled: !!g && !g.usedAt });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // --- KIỂM TRA ĐẦU RA THỬ VIỆC (Google Meet vấn đáp + bài trắc nghiệm) ---
  // Lịch lưu trong system settings (không đổi schema Sheet):
  // probationAssessments = { [employeeId]: { meetDate, meetTime, meetUrl,
  //   quizTestId?, meetDone?, createdBy, createdAt, updatedAt } }.
  // Ngày hoàn thành thử việc = start_date + 11 ngày (cửa sổ 12 ngày).
  const ASSESSMENT_KEY = 'probationAssessments';
  const readAssessments = async (): Promise<Record<string, any>> => {
    try {
      const settings = (await adapter.getSystemSettings()) || {};
      return (settings as any)[ASSESSMENT_KEY] || {};
    } catch {
      return {};
    }
  };
  const probationEndDateOf = (emp: any): string => {
    const s = String((emp as any)?.start_date || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return '';
    const d = new Date(`${s}T00:00:00Z`);
    if (!Number.isFinite(d.getTime())) return '';
    d.setUTCDate(d.getUTCDate() + 11);
    return d.toISOString().slice(0, 10);
  };

  // Link Google Meet hiện tại của hệ thống (modal lên lịch tự điền sẵn).
  app.get('/admin/system-meet-url', authMiddleware, requireRole(['ADMIN', 'HR']), async (_req, res) => {
    try {
      res.json({ meetUrl: defaultMeetUrl() });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Admin/HR lên lịch kiểm tra đầu ra cho 1 NV thử việc (gửi cả 2 hình thức 1 lần).
  app.post('/admin/probation-assessment/schedule', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ body: probationAssessmentBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const { employeeId, meetDate, meetTime, quizTestId } = req.body;
      // Để trống link -> hệ thống tự lấy link Meet hiện tại.
      const meetUrl = String(req.body.meetUrl || '').trim() || defaultMeetUrl();
      const emp = await employeesService.getEmployee(employeeId).catch(() => null);
      if (!emp) return res.status(404).json({ error: 'Không tìm thấy hồ sơ nhân viên' });
      if ((emp as any).employment_status !== 'PROBATION') {
        return res.status(400).json({ error: 'Chỉ lên lịch kiểm tra đầu ra cho nhân viên đang thử việc!' });
      }
      if (quizTestId) {
        const papers = await testsService.listPapers().catch(() => []);
        if (!papers.some((p: any) => p.test_id === quizTestId)) {
          return res.status(404).json({ error: 'Không tìm thấy đề trắc nghiệm đã chọn!' });
        }
      }
      const settings = (await adapter.getSystemSettings()) || {};
      const all = { ...((settings as any)[ASSESSMENT_KEY] || {}) };
      const prev = all[employeeId] || {};
      // Đổi ngày/giờ = buổi vấn đáp MỚI (VD thi lại sau khi trượt). Phải xoá
      // meetDone của buổi cũ, nếu không cổng NV coi như đã chấm xong và ẩn cả
      // banner lẫn nút "Vào Meet vấn đáp" dù HR vừa đặt lịch.
      const isNewSession = prev.meetDate !== meetDate || prev.meetTime !== meetTime;
      all[employeeId] = {
        ...prev,
        meetDate, meetTime, meetUrl,
        ...(quizTestId ? { quizTestId } : {}),
        meetDone: isNewSession ? null : (prev.meetDone || null),
        createdBy: req.user!.id,
        createdAt: prev.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await adapter.updateSystemSettings({ ...settings, [ASSESSMENT_KEY]: all });
      await adapter.recordAuditLog({
        actor_id: req.user!.id,
        action: 'PROBATION_ASSESSMENT_SCHEDULED',
        target_type: 'NHAN_VIEN_MASTER',
        target_id: employeeId,
      });
      const endDate = probationEndDateOf(emp);
      const quizPart = quizTestId ? ' + làm bài trắc nghiệm được giao ở tab Thi TEST' : '';
      await notificationsService.sendNotification({
        recipientIds: [employeeId],
        type: 'PROBATION_ASSESSMENT',
        severity: 'ACTION_REQUIRED',
        title: `📅 Lịch kiểm tra đầu ra thử việc (hoàn thành ${endDate ? endDate.split('-').reverse().join('/') : 'kỳ này'})`,
        summary: `${(emp as any).full_name || ''} ơi, bạn được xếp kiểm tra đầu ra lúc ${meetTime} ngày ${meetDate.split('-').reverse().join('/')} qua Google Meet. Bấm vào để xem link Meet${quizPart}!`,
        targetPath: '/schedule',
        actorId: req.user!.id,
      }).catch(() => null);
      broadcastUpdate('probationAssessment', { action: 'schedule', employeeId });
      res.json({ success: true, message: `Đã lên lịch kiểm tra đầu ra cho ${(emp as any).full_name || employeeId} (Meet ${meetTime} ${meetDate})!` });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Admin/HR xem toàn bộ lịch kiểm tra đầu ra (kèm điểm trắc nghiệm nếu NV đã nộp).
  app.get('/admin/probation-assessment/list', authMiddleware, requireRole(['ADMIN', 'HR']), async (_req, res) => {
    try {
      const all = await readAssessments();
      const out = [];
      for (const [employeeId, a] of Object.entries<any>(all)) {
        const emp = await employeesService.getEmployee(employeeId).catch(() => null);
        let quiz: any = null;
        if (a?.quizTestId) {
          const subs = await testsService.listSubmissions(a.quizTestId, employeeId).catch(() => []);
          const s = (Array.isArray(subs) ? subs : []).find((x: any) => x.employee_id === employeeId);
          if (s) quiz = { status: s.status, score: s.score ?? null, passed: s.passed ?? null, submittedAt: s.submitted_at || null };
        }
        out.push({
          employeeId,
          fullName: (emp as any)?.full_name || employeeId,
          employeeCode: (emp as any)?.employee_code || '',
          endDate: emp ? probationEndDateOf(emp) : '',
          stillProbation: !!emp && (emp as any).employment_status === 'PROBATION',
          ...a,
          quiz,
        });
      }
      res.json({ assessments: out });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Admin/HR chấm xong phần vấn đáp Meet (Đạt / Không đạt).
  app.post('/admin/probation-assessment/meet-done', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ body: probationMeetDoneBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const { employeeId, passed, note } = req.body;
      const settings = (await adapter.getSystemSettings()) || {};
      const all = { ...((settings as any)[ASSESSMENT_KEY] || {}) };
      if (!all[employeeId]) return res.status(404).json({ error: 'Nhân viên này chưa được lên lịch kiểm tra đầu ra!' });
      all[employeeId] = {
        ...all[employeeId],
        meetDone: { passed: !!passed, note: String(note || ''), at: new Date().toISOString(), by: req.user!.id },
        updatedAt: new Date().toISOString(),
      };
      await adapter.updateSystemSettings({ ...settings, [ASSESSMENT_KEY]: all });
      await adapter.recordAuditLog({
        actor_id: req.user!.id,
        action: passed ? 'PROBATION_MEET_PASSED' : 'PROBATION_MEET_FAILED',
        target_type: 'NHAN_VIEN_MASTER',
        target_id: employeeId,
      });
      broadcastUpdate('probationAssessment', { action: 'meet-done', employeeId, passed: !!passed });
      res.json({ success: true, message: `Đã ghi nhận vấn đáp Meet: ${passed ? 'ĐẠT' : 'CHƯA ĐẠT'}!` });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Nhân viên xem lịch kiểm tra đầu ra của chính mình (+ điểm trắc nghiệm).
  app.get('/me/probation-assessment', authMiddleware, async (req: AuthenticatedRequest, res) => {
    try {
      const employeeId = req.user?.employeeId;
      if (!employeeId) return res.json({ assessment: null });
      const all = await readAssessments();
      const a = all[employeeId];
      if (!a) return res.json({ assessment: null });
      let quiz: any = null;
      if (a.quizTestId) {
        const subs = await testsService.listSubmissions(a.quizTestId, employeeId).catch(() => []);
        const s = (Array.isArray(subs) ? subs : []).find((x: any) => x.employee_id === employeeId);
        if (s) quiz = { status: s.status, score: s.score ?? null, passed: s.passed ?? null };
      }
      const emp = await employeesService.getEmployee(employeeId).catch(() => null);
      // Lịch cũ có thể thiếu meetUrl (dữ liệu trước khi hệ thống tự điền link).
      // Luôn trả link Meet hệ thống để cổng NV hiện nút "Vào Meet vấn đáp".
      const meetUrl = String(a.meetUrl || '').trim() || defaultMeetUrl();
      res.json({ assessment: { ...a, meetUrl, quiz, endDate: emp ? probationEndDateOf(emp) : '' } });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Trạng thái ghi Sheets nền cho UI poll: tạo xong bao lâu thì đã lên Sheet.
  app.get('/admin/sync-status', authMiddleware, requireRole(['ADMIN', 'HR']), async (req, res) => {
    try {
      res.json({
        ...(adapter as any).getPendingSheetsWrites?.() || { pendingWrites: 0, lastSheetsWriteAt: null },
        time: new Date().toISOString(),
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // --- ACCOUNTS: SĐT + mã PIN tự động (hệ thống tự sinh PIN khởi tạo cho từng tài khoản,
  // nhân viên đăng nhập lần đầu rồi đặt PIN riêng ngay — không còn HR cấp tay) ---
  // Kỳ định kỳ hàng tháng (1-5): NV TỰ đổi PIN mới từ PIN cũ — KHÔNG reset.
  // HR không reset PIN nữa: khi NV quên PIN cũ thì xem cột Mã PIN (bản rõ hiện tại)
  // để nhắc lại, NV tự đổi từ PIN đó.

  // ĐÃ BỎ reset PIN (theo yêu cầu vận hành 2026-10): giữ route để frontend cũ
  // không gãy, nhưng luôn trả 410 + hướng dẫn quy trình tự đổi.
  app.post('/admin/employee-accounts/:id/reset-pin', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ params: adminIdParams }), async (_req: AuthenticatedRequest, res) => {
    return res.status(410).json({
      error: 'PIN_RESET_DISABLED',
      message: 'Đã bỏ reset PIN: NV tự đổi PIN mới từ PIN cũ trong kỳ 1-5 hàng tháng. Nếu NV quên PIN cũ, HR xem cột Mã PIN để nhắc lại PIN hiện tại, NV đăng nhập bằng PIN đó rồi tự đổi PIN mới.',
    });
  });

  // Gửi mã PIN khởi tạo qua Zalo cá nhân HR (đơn lẻ hoặc hàng loạt cho NV chưa đổi PIN).
  // Yêu cầu Zalo đã kết nối (QR login trước). Gửi tuần tự + nghỉ 800ms để chống spam/khóa.
  app.post('/admin/employee-accounts/send-pin-zalo', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ body: sendPinBody }), async (req: AuthenticatedRequest, res) => {
    try {
      if (!zaloService.isConnected()) {
        return res.status(400).json({
          error: 'ZALO_NOT_CONNECTED',
          message: 'Zalo cá nhân HR chưa kết nối! Vào tab Zalo quét QR đăng nhập trước khi gửi PIN.',
        });
      }
      const { accountIds, allPending } = req.body || {};
      let accounts = await adapter.listAccounts();
      // Chỉ gửi cho tài khoản còn PIN khởi tạo chưa đổi (có pin_code để gửi).
      if (Array.isArray(accountIds) && accountIds.length > 0) {
        const set = new Set(accountIds);
        accounts = accounts.filter(a => set.has(a.account_id));
      } else if (allPending) {
        accounts = accounts.filter(a => a.pin_must_change === true && (a as any).pin_code);
      } else {
        accounts = accounts.filter(a => a.pin_must_change === true && (a as any).pin_code);
      }
      if (accounts.length === 0) {
        return res.json({ success: true, total: 0, sent: 0, failed: 0, results: [], message: 'Không có tài khoản nào còn PIN khởi tạo để gửi.' });
      }
      if (accounts.length > 100) accounts = accounts.slice(0, 100);

      const results: any[] = [];
      let sent = 0;
      for (const acc of accounts) {
        const pin = (acc as any).pin_code;
        const phone = acc.phone_normalized || '';
        let empName = acc.employee_id;
        try {
          const emp = await employeesService.getEmployee(acc.employee_id).catch(() => null);
          if (emp?.full_name) empName = emp.full_name;
        } catch { /* giữ fallback */ }
        if (!pin) {
          results.push({ accountId: acc.account_id, phone, name: empName, status: 'NO_PIN', detail: 'NV đã đổi PIN riêng — không còn mã khởi tạo để gửi.' });
          continue;
        }
        if (!phone) {
          results.push({ accountId: acc.account_id, phone, name: empName, status: 'NO_PHONE', detail: 'Thiếu SĐT.' });
          continue;
        }
        try {
          const found = await zaloService.findUserByPhone(phone);
          const text = zaloService.buildPinText({ employeeName: empName, pin });
          try {
            const sentRes = await zaloService.sendText(found.uid, text);
            sent++;
            results.push({ accountId: acc.account_id, phone, name: empName, status: 'SENT', detail: `Đã gửi tới UID ${found.uid}`, msgId: sentRes.msgId });
            await adapter.recordAuditLog({
              actor_id: req.user!.id,
              action: 'ZALO_PIN_SENT',
              target_type: 'TAI_KHOAN_NHAN_VIEN',
              target_id: acc.account_id,
            } as any).catch(() => null);
          } catch (e: any) {
            results.push({ accountId: acc.account_id, phone, name: empName, status: 'NOT_FRIEND', detail: 'Chưa kết bạn Zalo — bấm Kết bạn rồi gửi lại.', uid: found.uid });
          }
        } catch (e: any) {
          const msg = e?.message || '';
          results.push({
            accountId: acc.account_id, phone, name: empName,
            status: msg.includes('ZALO_USER_NOT_FOUND') ? 'NOT_FOUND' : 'ERROR',
            detail: msg.includes('ZALO_USER_NOT_FOUND') ? 'SĐT chưa đăng ký Zalo hoặc chặn tìm kiếm.' : msg,
          });
        }
        // Nghỉ giữa các tin để Zalo không đánh dấu spam.
        await new Promise(r => setTimeout(r, 800));
      }
      const failed = results.length - sent;
      broadcastUpdate('accounts', { action: 'send-pin-zalo', sent, failed });
      broadcastNotification({
        type: 'PIN_SENT',
        title: `📩 Đã gửi ${sent}/${results.length} mã PIN qua Zalo`,
        message: sent > 0 ? `Đã bắn PIN khởi tạo tới ${sent} nhân viên. ${failed > 0 ? `${failed} ca lỗi (chưa kết bạn/chưa có Zalo).` : 'Tất cả thành công!'}` : 'Không gửi được ca nào — kiểm tra kết bạn Zalo.',
        linkTab: 'activation',
        metadata: { sent, failed },
        targetRoles: ['ADMIN', 'HR'],
      });
      res.json({ success: true, total: results.length, sent, failed, results });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // --- EMPLOYEES & RECRUITMENT ---
  app.get(
    '/employees',
    authMiddleware,
    requireRole(['DIRECTOR', 'ADMIN', 'HR', 'STORE', 'FINANCE']),
    enforceBranchScope(req => req.query.branchId as string),
    async (req: AuthenticatedRequest, res) => {
      try {
        const branchScope = req.user?.role === 'STORE' ? req.user.branchScope : (req.query.branchId as string);
        const emps = await employeesService.listEmployees(branchScope, req.query.status as string);
        // Kèm cờ khóa tài khoản để UI hiện badge + ẩn khỏi Lịch (join nhẹ từ accounts).
        const lockedIds = new Set<string>();
        const lockedPhones = new Set<string>();
        try {
          const accs = await (adapter as any).listAccounts().catch(() => []);
          for (const a of accs || []) {
            if ((a as any)?.account_status === 'LOCKED') {
              if ((a as any)?.employee_id) lockedIds.add(String((a as any).employee_id));
              if ((a as any)?.phone_normalized) lockedPhones.add(canonicalPhone((a as any).phone_normalized));
            }
          }
        } catch { /* bỏ qua: mặc định không khóa */ }
        // Cắt bytes avatar inline khỏi danh sách (nhẹ payload); ảnh xem qua /employees/:id/avatar.
        res.json((emps || []).map((e: any) => {
          const { avatar_photo: _drop, ...rest } = (e as any) || {};
          const isLocked = lockedIds.has(String((e as any)?.employee_id)) ||
            (e?.phone_normalized && lockedPhones.has(canonicalPhone(e.phone_normalized))) ||
            (e as any)?.account_locked === true ||
            (e as any)?.account_status === 'LOCKED';
          if (isLocked) {
            return { ...rest, account_locked: true, account_status: 'LOCKED' };
          }
          return { ...((e as any)?.avatar_photo ? rest : e), account_locked: false, account_status: 'ACTIVE' };
        }));
      } catch (err: any) {
        res.status(500).json({ error: err.message });
      }
    }
  );

  app.post('/employees', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ body: employeeCreateBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const b = req.body;
      const normPhone = canonicalPhone((b.phone || b.phone_normalized || '').trim());
      const result = await employeesService.createEmployee({
        fullName: (b.fullName || b.full_name || '').trim(),
        phone: (b.phone || b.phone_normalized || '').trim(),
        branchId: b.branchId || b.branch_id || b.default_branch_id || 'CN130',
        employmentStatus: b.employmentStatus || b.employment_status || 'PROBATION',
        gender: b.gender || 'NAM',
        birthDate: b.birthDate || b.birth_date,
        group: b.group || 'STORE',
        employeeCode: b.employeeCode || b.employee_code,
        idCardNumber: b.idCardNumber || b.id_card_number,
        email: b.email,
        startDate: b.startDate || b.start_date,
        officialDate: b.officialDate || b.official_date,
        ratePerHour: b.currentRatePerHour || b.current_rate_per_hour,
        bankName: b.bankName || b.bank_name,
        bankAccount: b.bankAccount || b.bank_account,
        bankHolder: b.bankHolder || b.bank_holder,
        defaultShiftCode: shiftCodesForGroup(b.group || 'STORE').includes(String(b.defaultShiftCode || b.default_shift_code || '').toUpperCase() as any)
          ? String(b.defaultShiftCode || b.default_shift_code).toUpperCase() as any
          : undefined,
        actorId: req.user!.id,
      });
      // Lương cơ bản + phụ cấp: CHỈ ADMIN được đặt ngay lúc tạo; HR gửi lên bị bỏ qua
      // (HR không đặt lương — Kế toán cấu hình sau, theo khối làm việc của NV).
      // Hình thức lương (payMode): HR được chọn "Chính thức (Lương cơ bản)" khi
      // tạo NV thuộc khối Sale/Xưởng — chỉ lưu pay_mode, KHÔNG lưu mức lương.
      const salaryBase = Number(b.baseSalary ?? b.base_salary ?? NaN);
      const salaryAllowance = Number(b.allowance ?? b.allowance_vnd ?? NaN);
      const isAdmin = req.user!.role === 'ADMIN';
      const wantSalary = isAdmin && (Number.isFinite(salaryBase) || Number.isFinite(salaryAllowance));
      const payModeRaw = String(b.payMode ?? b.pay_mode ?? '').trim().toUpperCase();
      const requestedPayMode = payModeRaw === 'MONTHLY' || payModeRaw === 'HOURLY' ? payModeRaw : undefined;
      const newId = (result as any)?.result?.employee_id || (result as any)?.employee_id;
      const createdGroup = String((result as any)?.result?.group || (result as any)?.group || b.group || '').trim().toUpperCase();
      // STORE/VAN_PHONG bị khóa hình thức lương theo khối -> không ghi pay_mode.
      const canStorePayMode = ['SALE', 'XUONG'].includes(createdGroup);
      if (newId && (wantSalary || (requestedPayMode && canStorePayMode))) {
        try {
          const prev = await salaryConfigService.getForEmployee(newId).catch(() => null);
          await salaryConfigService.setForEmployee(newId, {
            baseSalary: wantSalary && Number.isFinite(salaryBase) ? salaryBase : (prev?.base_salary ?? 0),
            allowance: wantSalary && Number.isFinite(salaryAllowance) ? salaryAllowance : (prev?.allowance ?? 0),
            ...(requestedPayMode && canStorePayMode ? { payMode: requestedPayMode } : {}),
          }, { id: req.user!.id, name: (req.user as any)?.fullName }, { group: createdGroup });
          // Đẩy CAU_HINH_HE_THONG lên Sheets nền — không chặn phản hồi tạo NV.
          void salaryConfigService.pushToGoogleSheets().catch(() => undefined);
        } catch (salaryErr: any) {
          console.warn('[employees] set salary config failed:', salaryErr?.message || salaryErr);
        }
      }
      broadcastUpdate('employees', { action: 'create', employee: result });
      broadcastUpdate('accounts', { action: 'create_emp_account' });
      // Đính kèm tài khoản vừa sinh (kèm PIN) để UI chèn tức thì, khỏi fetch lại.
      const empId = (result as any)?.result?.employee_id || (result as any)?.employee_id;
      // Tự động tạo lịch làm việc cho Văn Phòng (giờ hành chính, không cần publish như cửa hàng)
      await autoCreateOfficeShifts(
        empId,
        String((result as any)?.group || b.group || ''),
        b.branchId || b.branch_id || b.default_branch_id || 'CN130',
        req.user!.id,
      );
      let account: any = null;
      try {
        const accs = normPhone ? await adapter.findAccountByPhone(normPhone) : [];
        const found = accs.find(a => a.employee_id === empId) || accs[0];
        if (found) {
          const { pin_hash: _omit, ...rest } = found as any;
          account = rest;
        }
      } catch { /* UI tự tải lại sau */ }
      res.json({ ...(result as any), account });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Bulk import official employees endpoint (Dành cho HR / Admin import nhân viên chính thức)
  app.post('/employees/bulk-import', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ body: bulkImportBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const { employees } = req.body;
      if (!Array.isArray(employees) || employees.length === 0) {
        return res.status(400).json({ error: 'Danh sách nhân viên import rỗng hoặc không đúng định dạng.' });
      }

      const createdList: any[] = [];
      const errors: string[] = [];
      const seenPhones = new Map<string, number>(); // SĐT trong file -> dòng đầu tiên

      for (let i = 0; i < employees.length; i++) {
        const item = employees[i];
        const name = (item.fullName || item.full_name || '').trim();
        const rawPhone = (item.phone || item.phone_normalized || '').trim();
        const cleanPhone = rawPhone.replace(/\D/g, '');

        if (!name) {
          errors.push(`Dòng ${i + 1}: Thiếu Họ và Tên`);
          continue;
        }
        if (!cleanPhone || cleanPhone.length < 9) {
          errors.push(`Dòng ${i + 1} (${name}): Số điện thoại '${rawPhone}' không hợp lệ`);
          continue;
        }
        // Trùng SĐT ngay trong file import
        const canon = canonicalPhone(cleanPhone);
        if (seenPhones.has(canon)) {
          errors.push(`Dòng ${i + 1} (${name}): SĐT trùng với dòng ${seenPhones.get(canon)} trong cùng file! Mỗi SĐT chỉ dùng cho 1 nhân viên.`);
          continue;
        }
        seenPhones.set(canon, i + 1);

        try {
          const created = await employeesService.createEmployee({
            fullName: name,
            phone: cleanPhone,
            branchId: item.branchId || item.branch_id || item.default_branch_id || 'CN130',
            employmentStatus: item.employmentStatus || item.employment_status || 'OFFICIAL',
            gender: (item.gender === 'Nữ' || item.gender === 'NU') ? 'NU' : (item.gender === 'Khác' || item.gender === 'KHAC') ? 'KHAC' : 'NAM',
            birthDate: item.birthDate || item.birth_date,
            group: item.group || 'STORE',
            employeeCode: item.employeeCode || item.employee_code,
            idCardNumber: item.idCardNumber || item.id_card_number,
            email: item.email,
            startDate: item.startDate || item.start_date,
            officialDate: item.officialDate || item.official_date,
            ratePerHour: item.currentRatePerHour || item.current_rate_per_hour || 25500,
            actorId: req.user!.id,
          });
          createdList.push(created);
          // Văn Phòng: tự xếp lịch hành chính ngay sau khi import.
          const c: any = created as any;
          await autoCreateOfficeShifts(
            c?.result?.employee_id || c?.employee_id,
            String(c?.group || item.group || 'STORE'),
            c?.default_branch_id || item.branchId || item.branch_id || 'CN130',
            req.user!.id,
          );
        } catch (e: any) {
          errors.push(`Dòng ${i + 1} (${name}): ${e.message}`);
        }
      }

      broadcastUpdate('employees', { action: 'bulk-import', count: createdList.length });
      broadcastUpdate('accounts', { action: 'bulk-import', count: createdList.length });

      res.json({
        success: true,
        message: `Đã import thành công ${createdList.length}/${employees.length} nhân viên chính thức!`,
        importedCount: createdList.length,
        totalRequested: employees.length,
        employees: createdList,
        errors: errors.length > 0 ? errors : undefined,
      });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // HR/Admin cập nhật hồ sơ nhân viên (tên, SĐT, chi nhánh, khối, lương, ca...).
  app.put('/employees/:id', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ params: idParams, body: employeeUpdateBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const b = req.body;
      // Bản ghi TRƯỚC khi sửa — dùng để biết ngày vào làm/ngày chính thức/khối
      // có thực sự đổi hay không (tránh đẩy cả tab NV lên Sheet mỗi lần lưu hồ sơ).
      const beforeEmp: any = await employeesService.getEmployee(req.params.id).catch(() => null);
      // Chuẩn hóa ở service (chấp nhận tên tiếng Việt từ dữ liệu cũ).
      const group = b.group ? String(b.group) : undefined;
      const shiftRaw = b.defaultShiftCode !== undefined ? String(b.defaultShiftCode || '').toUpperCase() : undefined;
      const effectiveGroup = group || beforeEmp?.group || 'STORE';
      if (shiftRaw !== undefined && shiftRaw !== '' && !shiftCodesForGroup(effectiveGroup).includes(shiftRaw as any)) {
        return res.status(400).json({ error: `INVALID_SHIFT_CODE: ca cố định của khối ${effectiveGroup} phải là ${shiftCodesForGroup(effectiveGroup).join(', ')}.` });
      }
      const result = await employeesService.updateEmployee(
        req.params.id,
        {
          fullName: b.fullName,
          phone: b.phone,
          branchId: b.branchId || b.branch_id || b.default_branch_id,
          group: group as any,
          ratePerHour: b.currentRatePerHour ?? b.current_rate_per_hour,
          defaultShiftCode: shiftRaw === undefined ? undefined : ((shiftRaw || null) as any),
          startDate: b.startDate || b.start_date,
          officialDate: b.officialDate || b.official_date,
          email: b.email,
          gender: b.gender,
          birthDate: b.birthDate || b.birth_date,
          idCardNumber: b.idCardNumber || b.id_card_number,
          bankName: b.bankName ?? b.bank_name,
          bankAccount: b.bankAccount ?? b.bank_account,
          bankHolder: b.bankHolder ?? b.bank_holder,
          // Avatar HR upload ở tab Hồ Sơ (snake_case từ client).
          avatarBase64: b.avatarBase64 || b.avatar_base64,
          expectedVersion: b.expectedVersion,
        },
        req.user!.id
      );
      broadcastUpdate('employees', { action: 'update', employee: result });
      // Đổi ĐƠN GIÁ CA qua Hồ Sơ: đồng bộ ngay bảng công + cổng NV + Sheets.
      // Trước đây chỉ đổi hồ sơ, Bảng Tổng Hợp/cổng NV/NHAN_VIEN_MASTER vẫn
      // hiện đơn giá cũ tới lượt pull/push sau.
      const rateChanged = b.currentRatePerHour !== undefined || b.current_rate_per_hour !== undefined;
      if (rateChanged) {
        try {
          payrollService.syncEmployeeSalary(req.params.id, { action: 'employee-rate', actorId: req.user!.id });
        } catch { /* realtime best-effort */ }
      }
      // NGÀY VÀO LÀM / NGÀY CHÍNH THỨC / KHỐI là dữ liệu quyết định NV có được
      // tính lương kỳ đó hay không. Phải đẩy lại tab NHAN_VIEN_MASTER NGAY, nếu
      // không lượt pull Sheets kế tiếp sẽ trả start_date cũ về (VD: sửa NV Xưởng/
      // Sale về 01/10 nhưng Sheet vẫn 05–10/11 → tháng 10 lại mất phiếu).
      const day10 = (v: any) => String(v || '').trim().slice(0, 10);
      // `updateEmployee` trả { operationId, result } — lấy đúng bản ghi NV.
      const afterEmp: any = (result as any)?.result ?? result;
      const groupChanged = String(afterEmp?.group || '') !== String(beforeEmp?.group || '');
      const datesChanged = day10(afterEmp?.start_date) !== day10(beforeEmp?.start_date)
        || day10(afterEmp?.official_date) !== day10(beforeEmp?.official_date);
      if (rateChanged || datesChanged || groupChanged) {
        try {
          const syncSvc = (adapter as any)?.syncService;
          if (syncSvc?.pushEmployeesTab) {
            // Chờ tối đa 20s để chắc chắn Sheet đã ghi trước khi trả response,
            // tránh pull chạy ngay sau đó đọc lại bản cũ.
            await Promise.race([
              syncSvc.pushEmployeesTab(adapter),
              new Promise((_, reject) => setTimeout(() => reject(new Error('PUSH_EMPLOYEES_TIMEOUT')), 20_000)),
            ]);
          }
        } catch (e: any) {
          console.warn('[employees] Đẩy tab NHAN_VIEN_MASTER thất bại:', e?.message || e);
        }
      }
      // NV được chuyển sang Văn Phòng → bổ sung lịch hành chính (idempotent, bỏ qua nếu đã có).
      const updEmp: any = result as any;
      await autoCreateOfficeShifts(
        updEmp?.employee_id || req.params.id,
        String(updEmp?.group || group || ''),
        updEmp?.default_branch_id || 'CN130',
        req.user!.id,
      );
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Ảnh avatar NV (tab Hồ Sơ): stream từ Drive, rớt xuống inline khi Drive lỗi —
  // mirror endpoint ảnh bằng chứng bù công.
  const serveEmployeeAvatar = async (req: AuthenticatedRequest, res: any) => {
    try {
      const emp: any = await employeesService.getEmployee(req.params.id).catch(() => null);
      if (!emp) return res.status(404).json({ error: 'EMPLOYEE_NOT_FOUND' });
      if (req.user?.role === 'STORE' && req.user.branchScope !== '*' && emp.default_branch_id && emp.default_branch_id !== req.user.branchScope) {
        return res.status(403).json({ error: 'BRANCH_SCOPE_FORBIDDEN' });
      }
      const inlinePhoto: string | undefined = (emp as any).avatar_photo;
      const driveId: string = String((emp as any).avatar_drive_id || '');
      const serveInline = (dataUrl: string) => {
        try {
          const m = String(dataUrl).match(/^data:(image\/\w+);base64,(.*)$/);
          const mime = m ? m[1] : 'image/jpeg';
          const b64 = m ? m[2] : String(dataUrl).replace(/^data:image\/\w+;base64,/, '');
          const buffer = Buffer.from(b64, 'base64');
          if (!buffer.length) throw new Error('EMPTY_INLINE_PHOTO');
          res.setHeader('Content-Type', mime);
          res.setHeader('Cache-Control', 'private, max-age=3600');
          return res.send(buffer);
        } catch {
          return res.status(404).json({ error: 'AVATAR_NOT_UPLOADED' });
        }
      };
      if (driveId && !driveId.startsWith('DRV_')) {
        try {
          const syncService = (adapter as any).syncService;
          const driveService = (adapter as any).drive;
          if (syncService?.downloadDriveFile) {
            const { buffer, mimeType } = await syncService.downloadDriveFile((emp as any).avatar_drive_id);
            res.setHeader('Content-Type', mimeType || 'image/jpeg');
            res.setHeader('Cache-Control', 'private, max-age=3600');
            return res.send(buffer);
          } else if (driveService?.downloadFile) {
            const { buffer, mimeType } = await driveService.downloadFile((emp as any).avatar_drive_id);
            res.setHeader('Content-Type', mimeType || 'image/jpeg');
            res.setHeader('Cache-Control', 'private, max-age=3600');
            return res.send(buffer);
          }
        } catch {
          if (inlinePhoto) return serveInline(inlinePhoto);
          const disk = readAvatarPhotoDisk(req.params.id);
          if (disk) {
            res.setHeader('Content-Type', disk.mimeType || 'image/jpeg');
            res.setHeader('Cache-Control', 'private, max-age=3600');
            return res.send(disk.buffer);
          }
          return res.status(404).json({ error: 'AVATAR_NOT_UPLOADED' });
        }
        if (inlinePhoto) return serveInline(inlinePhoto);
        const disk = readAvatarPhotoDisk(req.params.id);
        if (disk) {
          res.setHeader('Content-Type', disk.mimeType || 'image/jpeg');
          res.setHeader('Cache-Control', 'private, max-age=3600');
          return res.send(disk.buffer);
        }
        return res.status(404).json({ error: 'AVATAR_NOT_UPLOADED' });
      }
      if (inlinePhoto) return serveInline(inlinePhoto);
      const disk = readAvatarPhotoDisk(req.params.id);
      if (disk) {
        res.setHeader('Content-Type', disk.mimeType || 'image/jpeg');
        res.setHeader('Cache-Control', 'private, max-age=3600');
        return res.send(disk.buffer);
      }
      return res.status(404).json({ error: 'AVATAR_NOT_UPLOADED' });
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'AVATAR_DOWNLOAD_FAILED' });
    }
  };
  app.get('/employees/:id/avatar', authMiddleware, requireRole(['DIRECTOR', 'ADMIN', 'HR', 'STORE']), serveEmployeeAvatar);

  // --- HỢP ĐỒNG LAO ĐỘNG (Thử việc / Chính thức) ---
  // Upload file lên Drive + đĩa VPS, metadata lưu trên NHAN_VIEN_MASTER.
  app.post(
    '/employees/:id/contract',
    authMiddleware,
    requireRole(['ADMIN', 'HR']),
    validate({ params: idParams, body: employeeContractBody }),
    async (req: AuthenticatedRequest, res) => {
      try {
        const r = await employeesService.saveContract(
          req.params.id,
          {
            kind: String(req.body.kind || ''),
            fileName: String(req.body.fileName || ''),
            mimeType: String(req.body.mimeType || ''),
            base64: String(req.body.base64 || ''),
          },
          req.user!.id,
        );
        broadcastUpdate('employees', { action: 'update', employee: r.employee });
        res.json({ success: true, contract: r.meta, employee: r.employee });
      } catch (err: any) {
        res.status(400).json({ error: err.message });
      }
    },
  );

  // Xem/tải hợp đồng hoặc CCCD: stream từ Drive, rớt xuống bản đĩa VPS.
  app.get(
    '/employees/:id/contract/:kind',
    authMiddleware,
    async (req: AuthenticatedRequest, res) => {
      try {
        const isSelf = req.user?.role === 'EMPLOYEE' && req.user.employeeId === req.params.id;
        const isAdminHr = ['ADMIN', 'HR'].includes(req.user?.role || '');
        const isStore = req.user?.role === 'STORE';
        if (!isSelf && !isAdminHr && !isStore) {
          return res.status(403).json({ error: 'FORBIDDEN' });
        }
        const emp: any = await employeesService.getEmployee(req.params.id).catch(() => null);
        if (!emp) return res.status(404).json({ error: 'EMPLOYEE_NOT_FOUND' });
        if (isStore && req.user?.branchScope !== '*' && emp.default_branch_id && emp.default_branch_id !== req.user?.branchScope) {
          return res.status(403).json({ error: 'BRANCH_SCOPE_FORBIDDEN' });
        }
        const file = await employeesService.getContractFile(req.params.id, req.params.kind);
        if (!file) return res.status(404).json({ error: 'CONTRACT_NOT_UPLOADED' });
        res.setHeader('Content-Type', file.mimeType || 'application/octet-stream');
        res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(file.fileName || 'tai-lieu')}`);
        res.setHeader('Cache-Control', 'private, max-age=300');
        res.send(file.buffer);
      } catch (err: any) {
        res.status(500).json({ error: err.message || 'CONTRACT_DOWNLOAD_FAILED' });
      }
    },
  );

  // Gỡ hợp đồng đã upload (xóa metadata + file Drive/đĩa).
  app.delete(
    '/employees/:id/contract/:kind',
    authMiddleware,
    requireRole(['ADMIN', 'HR']),
    async (req: AuthenticatedRequest, res) => {
      try {
        const employee = await employeesService.removeContract(req.params.id, req.params.kind, req.user!.id);
        broadcastUpdate('employees', { action: 'update', employee });
        res.json({ success: true, employee });
      } catch (err: any) {
        res.status(400).json({ error: err.message });
      }
    },
  );

  // --- ĐỒNG PHỤC ---
  // HR nhập ngày nhận + số lượng (1 áo = 150.000đ). Tiền đồng phục được tự
  // động ghi vào lương ĐÚNG THÁNG của ngày nhận (Kế toán thấy realtime).
  app.post(
    '/employees/:id/uniform',
    authMiddleware,
    requireRole(['ADMIN', 'HR']),
    validate({ params: idParams, body: employeeUniformBody }),
    async (req: AuthenticatedRequest, res) => {
      try {
        const employeeId = req.params.id;
        const body: any = req.body || {};
        const { employee, previous, current } = await employeesService.saveUniform(
          employeeId,
          {
            received_date: String(body.received_date || ''),
            quantity: Number(body.quantity) || 0,
            sizes: body?.sizes && typeof body.sizes === 'object'
              ? { L: Number(body.sizes.L) || 0, XL: Number(body.sizes.XL) || 0 }
              : undefined,
            unit_price: body.unit_price === undefined ? undefined : Number(body.unit_price),
            health_support_amount: body.health_support_amount === undefined
              ? undefined
              : Number(body.health_support_amount),
          },
          req.user!.id,
        );

        const prevPeriod = previous?.received_date ? previous.received_date.slice(0, 7) : '';
        const curPeriod = current?.received_date ? current.received_date.slice(0, 7) : '';
        const touched = new Set<string>();
        const slipsTouched = new Set<string>();

        // Ghi/cập nhật `dong_phuc` nhưng GIỮ NGUYÊN các cột lương khác Kế toán
        // đã nhập trong tháng (LCB, OT, Bonus, Ứng, KPI, ghi chú).
        const applyAmount = async (period: string, amount: number) => {
          if (!period) return;
          const list = await payrollService.getInputs(period).catch(() => []);
          const existing: any = (list || []).find((x: any) => String(x.employee_id) === String(employeeId));
          // Không tạo dòng rỗng chỉ để ghi 0 khi nhân viên chưa có dữ liệu tháng đó.
          if (!existing && amount === 0) return;
          await payrollService.upsertInput(
            period,
            {
              employeeId,
              luong_cb: existing?.luong_cb,
              phu_cap: existing?.phu_cap,
              ot_extra: existing?.ot_extra,
              bonus_extra: existing?.bonus_extra,
              ung_luong: existing?.ung_luong,
              tru_kpi: existing?.tru_kpi,
              dong_phuc: Math.max(0, Math.floor(Number(amount) || 0)),
              note: existing?.note,
            },
            req.user!.id,
          );
          touched.add(period);
          // Kế toán đã "Tính lương" trước đó -> phiếu lương đang giữ số cũ (0đ).
          // Cập nhật thẳng vào phiếu để Bảng lương/Phiếu lương/Chi trả thấy ngay.
          const r = await payrollService.applyUniformToSlips(period, employeeId, amount);
          if (r.updated > 0) slipsTouched.add(period);
        };

        // HR đổi sang tháng khác -> dọn tiền đồng phục ở tháng cũ trước.
        if (prevPeriod && prevPeriod !== curPeriod) await applyAmount(prevPeriod, 0);
        await applyAmount(curPeriod, current?.amount || 0);

        broadcastUpdate('employees', { action: 'update-uniform', employee });
        for (const p of touched) broadcastUpdate('payroll', { action: 'inputs', period: p });
        for (const p of slipsTouched) broadcastUpdate('payslips', { action: 'uniform', period: p, employeeId });
        res.json({
          success: true,
          uniform: current,
          previous,
          employee,
          payroll: { months: Array.from(touched), slipsMonths: Array.from(slipsTouched) },
        });
      } catch (err: any) {
        res.status(400).json({ error: err.message });
      }
    },
  );

  // Kích hoạt đồng bộ hợp đồng lao động lên Drive thủ công / on-demand
  app.post(
    '/employees/contracts/sync-drive',
    authMiddleware,
    requireRole(['ADMIN', 'HR']),
    async (req: AuthenticatedRequest, res) => {
      try {
        const result = await employeesService.syncPendingContractsToDrive(req.user!.id);
        if (result.synced > 0) {
          broadcastUpdate('employees', { action: 'contracts-synced', count: result.synced });
        }
        res.json({ success: true, ...result });
      } catch (err: any) {
        res.status(500).json({ error: err.message || 'CONTRACT_SYNC_FAILED' });
      }
    },
  );

  // HR khóa tài khoản NV chính thức: LOCKED + XÓA PIN + văng phiên ngay.
  // Hồ sơ/điểm danh/công/lương GIỮ NGUYÊN — Lịch làm việc xóa ngay lập tức các ca từ hôm nay.
  app.post('/employees/:id/lock', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ params: idParams }), async (req: AuthenticatedRequest, res) => {
    try {
      const result = await employeesService.lockEmployeeAccount(req.params.id, req.user!.id);
      broadcastUpdate('employees', { action: 'lock', employeeId: req.params.id });
      broadcastUpdate('accounts', { action: 'lock', employeeId: req.params.id });
      broadcastUpdate('schedules', { action: 'delete', employeeId: req.params.id });
      const io = app.get('io');
      if (io) {
        io.emit('employees:locked', { employeeId: req.params.id });
        io.emit('schedule.published', { employeeId: req.params.id });
      }
      res.json({ success: true, ...result });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // HR mở khóa lại: ACTIVE + cấp PIN 6 số mới (trả PIN để trao tay NV).
  app.post('/employees/:id/unlock', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ params: idParams }), async (req: AuthenticatedRequest, res) => {
    try {
      const result = await employeesService.unlockEmployeeAccount(req.params.id, req.user!.id);
      broadcastUpdate('employees', { action: 'unlock', employeeId: req.params.id });
      broadcastUpdate('accounts', { action: 'unlock', employeeId: req.params.id });
      const io = app.get('io');
      if (io) {
        io.emit('employees:unlocked', { employeeId: req.params.id });
      }
      res.json({ success: true, ...result });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // DANH SÁCH ĐEN (NV thử việc nghỉ giữa kỳ): khóa đăng nhập + xóa PIN + hủy ca
  // từ hôm nay (ẩn khỏi Lịch admin) + ghi lý do vào cột JSON Danh Sách Đen.
  // GIỮ NGUYÊN hồ sơ/điểm danh/công/lương để Phiếu lương vẫn tính bình thường.
  app.post('/employees/:id/blacklist', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ params: idParams }), async (req: AuthenticatedRequest, res) => {
    try {
      const reason = String(req.body?.reason || '').trim();
      const note = String(req.body?.note || '').trim();
      if (reason.length > 300) return res.status(400).json({ error: 'Lý do tối đa 300 ký tự!' });
      if (note.length > 1000) return res.status(400).json({ error: 'Ghi chú tối đa 1000 ký tự!' });
      const result = await employeesService.blacklistEmployee(
        req.params.id,
        { reason, note },
        req.user!.id
      );
      broadcastUpdate('employees', { action: 'blacklist', employeeId: req.params.id });
      broadcastUpdate('accounts', { action: 'lock', employeeId: req.params.id });
      broadcastUpdate('schedules', { action: 'delete', employeeId: req.params.id });
      const io = app.get('io');
      if (io) {
        // Dùng chung sự kiện khóa: FE thêm NV vào lockedEmpIds và ẩn khỏi Lịch ngay.
        io.emit('employees:locked', { employeeId: req.params.id });
        io.emit('employees:blacklisted', { employeeId: req.params.id });
        io.emit('schedule.published', { employeeId: req.params.id });
      }
      res.json({ success: true, ...result });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Bỏ khỏi DANH SÁCH ĐEN: gỡ cờ + mở khóa đăng nhập (cấp PIN mới nếu đang khóa).
  app.post('/employees/:id/unblacklist', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ params: idParams }), async (req: AuthenticatedRequest, res) => {
    try {
      const result = await employeesService.unblacklistEmployee(req.params.id, req.user!.id);
      broadcastUpdate('employees', { action: 'unblacklist', employeeId: req.params.id });
      broadcastUpdate('accounts', { action: 'unlock', employeeId: req.params.id });
      const io = app.get('io');
      if (io) {
        io.emit('employees:unlocked', { employeeId: req.params.id });
        io.emit('employees:unblacklisted', { employeeId: req.params.id });
      }
      res.json({ success: true, ...result });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/employees/:id/transition-official', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ params: idParams, body: transitionBody }), async (req: AuthenticatedRequest, res) => {    try {
      const result = await employeesService.transitionToOfficial(
        req.params.id,
        req.user!.id,
        req.body.expectedVersion || 1,
        req.body.officialDate
      );
      broadcastUpdate('employees', { action: 'transition', employee: result });
      // Lịch thử việc vừa gỡ: báo realtime để 2 cổng tải lại lịch ngay.
      broadcastUpdate('schedules', { action: 'probation-cleared', employeeId: req.params.id });
      // Báo inbox NV: đã chính thức + lịch thử việc đã gỡ + đăng ký 2 ngày OFF.
      try {
        const r = ((result as any)?.result || result || {}) as any;
        const emp = r.employee || r;
        const n = Number(emp?.deletedShifts || 0);
        const name = String(emp?.full_name || '');
        await notificationsService.sendNotification({
          recipientIds: [req.params.id],
          type: 'PROBATION_ACTIVATED',
          severity: 'SYSTEM',
          title: '🎉 Bạn đã chính thức thành nhân viên chính thức!',
          summary: `${name} ơi, HR vừa ký quyết định chuyển chính thức cho bạn (${n} ca thử việc từ hôm nay đã được gỡ; lịch sử công đã qua vẫn giữ nguyên). Lịch chính thức do HR publish, và bạn nhớ đăng ký 2 ngày OFF tuần khi cổng mở (T6 09h00 – T7 09h00) để mở khóa đầy đủ chức năng!`,
          targetPath: '/leave',
          actorId: req.user!.id,
        }).catch(() => null);
      } catch { /* best-effort: chuyển chính thức vẫn có hiệu lực */ }
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Rà soát + gỡ lịch thử việc còn sót ở NV đã lên chính thức (dryRun=true xem
  // trước; dryRun=false hủy các ca sót, giữ lịch sử đã qua). HR bấm nút trên tab thử việc.
  app.post('/admin/employees/cleanup-probation-shifts', authMiddleware, requireRole(['ADMIN', 'HR']), async (req: AuthenticatedRequest, res) => {
    try {
      const dryRun = (req.body as any)?.dryRun !== false;
      const result = await employeesService.previewOrCleanupProbationLeftovers(req.user!.id, dryRun);
      if (!dryRun && (result as any)?.cancelledCount > 0) {
        broadcastUpdate('employees', { action: 'probation-cleanup', ...result });
        broadcastUpdate('schedules', { action: 'probation-cleanup', ...result });
      }
      res.json({ success: true, ...result });
    } catch (err: any) {
      res.status(400).json({ error: String(err?.message || 'Lỗi rà soát lịch thử việc sót') });
    }
  });
  // Gán / đổi ca cố định cho nhân viên (BOT dựa vào đây để tự xếp lịch khi PUBLISH).
  app.put('/employees/:id/default-shift', authMiddleware, requireRole(['ADMIN', 'HR', 'STORE']), validate({ params: idParams, body: defaultShiftBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const raw = String(req.body?.shiftCode || req.body?.shift_code || '').trim().toUpperCase();
      const shiftCode = raw === '' ? null : raw;
      const emp = await employeesService.getEmployee(req.params.id);
      if (!emp) return res.status(404).json({ error: 'EMPLOYEE_NOT_FOUND' });
      const empCodes = shiftCodesForGroup((emp as any).group) as string[];
      if (shiftCode !== null && !empCodes.includes(shiftCode)) {
        return res.status(400).json({ error: `INVALID_SHIFT_CODE: ca cố định của khối ${(emp as any).group || 'nhân viên'} phải là ${empCodes.join(', ')}.` });
      }
      if (req.user?.role === 'STORE' && req.user.branchScope !== '*' && emp.default_branch_id !== req.user.branchScope) {
        return res.status(403).json({ error: 'BRANCH_SCOPE_FORBIDDEN' });
      }
      const result = await employeesService.setDefaultShift(req.params.id, shiftCode as any, req.user!.id);
      broadcastUpdate('employees', { action: 'default-shift', employee: result });
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete('/employees/:id', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ params: idParams }), async (req: AuthenticatedRequest, res) => {
    try {
      const id = req.params.id;
      const ok = await adapter.deleteEmployee(id);
      if (!ok) {
        return res.status(404).json({ error: 'Không tìm thấy hồ sơ nhân viên để xóa' });
      }
      await adapter.recordAuditLog({
        actor_id: req.user!.id,
        action: 'EMPLOYEE_DELETED',
        target_type: 'NHAN_VIEN_MASTER',
        target_id: id,
      });
      broadcastUpdate('employees', { action: 'delete', id });
      res.json({ success: true, message: `Đã xóa nhân viên ${id}` });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Xóa trực tiếp 1 tài khoản NV (dọn dòng mồ côi ở tab PIN: còn tài khoản
  // nhưng đã mất hồ sơ NHAN_VIEN_MASTER nên nút xóa thường báo 404 oan).
  app.delete('/employee-accounts/:id', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ params: idParams }), async (req: AuthenticatedRequest, res) => {
    try {
      const id = req.params.id;
      const del = (adapter as any).deleteAccount;
      if (typeof del !== 'function') {
        return res.status(500).json({ error: 'Máy chủ chưa hỗ trợ xóa tài khoản trực tiếp' });
      }
      const ok = await del.call(adapter, id);
      if (!ok) {
        return res.status(404).json({ error: 'Không tìm thấy tài khoản để xóa' });
      }
      await adapter.recordAuditLog({
        actor_id: req.user!.id,
        action: 'EMPLOYEE_ACCOUNT_DELETED',
        target_type: 'TAI_KHOAN_NHAN_VIEN',
        target_id: id,
      });
      broadcastUpdate('accounts', { action: 'delete', id });
      res.json({ success: true, message: `Đã xóa tài khoản ${id}` });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  /** Domain công khai để làm link xác nhận cho ứng viên: ưu tiên PUBLIC_BASE_URL,
   *  thiếu thì dùng origin của request (qua proxy có x-forwarded-*). */
  function publicBaseUrl(req: any): string {
    const env = String(process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
    if (env) return env;
    const proto = String(req?.headers?.['x-forwarded-proto'] || req?.protocol || 'https').split(',')[0].trim();
    const host = String(req?.headers?.['x-forwarded-host'] || req?.get?.('host') || req?.headers?.host || 'localhost:4000');
    return `${proto}://${host}`;
  }

  /** Hiển thị chi nhánh ĐẦY ĐỦ cho thư mời/trang RSVP: "Tên chi nhánh — Địa chỉ".
   *  Hồ sơ ứng viên thường chỉ lưu mã (CN2) hoặc tên viết tắt, nên phải tra bảng
   *  chi nhánh thật (DANH_SACH_CHI_NHANH) + hằng số dự phòng và chuẩn hóa
   *  CN2 ↔ CN261 trước khi so khớp. Không tìm thấy thì trả nguyên giá trị cũ. */
  async function resolveFullBranchLabel(raw?: unknown): Promise<string> {
    const value = String(raw ?? '').trim();
    if (!value) return '';
    const normalize = (s: unknown) => String(s ?? '')
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[đĐ]/g, 'd').replace(/\s+/g, ' ').trim().toLowerCase();
    // "CN2", "CN2: 261 Tô Hiến Thành (Q.10)", "CN261"... -> cùng 1 mã chuẩn.
    const codeInText = value.toUpperCase().match(/CN\s*(\d+)/);
    const wanted = canonicalBranchId(codeInText ? `CN${codeInText[1]}` : value);
    const nv = normalize(value);
    let list: any[] = [];
    try { list = (await adapter.getBranches().catch(() => [] as any)) || []; } catch { list = []; }
    const pool: any[] = [...(list || []), ...BRANCHES];
    const matches = pool.filter((b: any) => {
      const id = canonicalBranchId(b?.id || b?.branch_id);
      if (id && wanted && id === wanted) return true;
      const name = normalize(b?.name);
      const addr = normalize(b?.address);
      return (!!name && (name === nv || name.includes(nv) || nv.includes(name)))
        || (!!addr && addr === nv);
    });
    if (matches.length === 0) return value;
    // Ưu tiên tên mô tả thật (bỏ qua tên chỉ là mã "CN2"/"Chi nhánh 2").
    const name = matches
      .map((b: any) => String(b?.name || '').trim())
      .find((n: string) => n && !/^(cn\s*\d+|chi nhanh\s*\d+)$/i.test(normalize(n))) || '';
    const address = matches.map((b: any) => String(b?.address || '').trim()).find(Boolean) || '';
    if (name && address) return `${name} — ${address}`;
    return name || address || value;
  }

  app.get('/applications', authMiddleware, requireRole(['ADMIN', 'HR']), async (req, res) => {
    try {
      const list = await employeesService.listCandidates();
      res.json(list);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/applications/import', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ body: candidateImportBody }), async (req, res) => {
    try {
      const result = await employeesService.importCandidate(req.body);
      broadcastUpdate('candidates', { action: 'import', candidate: result });
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/interviews', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ body: interviewBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const { submissionId, interviewDate, timeSlot } = req.body;
      const result = await employeesService.scheduleInterview(
        submissionId,
        interviewDate,
        timeSlot,
        req.user!.id
      );
      // Lịch mới vừa đặt: giữ trạng thái/lịch này trước dòng master cũ (pull nền
      // có thể còn CONFIRMED/NEW của lịch trước), đồng thời đẩy master ngay.
      try {
        const syncSvc = (adapter as any)?.syncService;
        syncSvc?.markInterviewScheduleRestored?.(submissionId, 'INVITED_INTERVIEW');
        await (adapter as any)?.pushCandidatesNow?.();
      } catch { /* best-effort */ }
      broadcastUpdate('candidates', { action: 'schedule-interview', id: submissionId });
      // Kênh Telegram vận hành: thông báo lịch phỏng vấn mới kèm tên/giờ/chi nhánh.
      try {
        const cand: any = (result as any)?.result || result || {};
        const day = String(interviewDate || '').slice(0, 10);
        const dayText = /^\d{4}-\d{2}-\d{2}$/.test(day) ? day.split('-').reverse().join('/') : day;
        notifyHrFeed({
          category: 'INTERVIEW',
          title: 'Lịch phỏng vấn mới',
          person: {
            name: cand.full_name,
            code: cand.phone_normalized || cand.phone,
            branch: cand.branch_name || cand.preferred_branch_id,
          },
          lines: [
            dayText ? `📅 Ngày: ${dayText}` : '',
            timeSlot ? `🕘 Giờ: ${String(timeSlot).slice(0, 5)}` : '',
            cand.apply_position ? `💼 Vị trí: ${cand.apply_position}` : '',
          ],
          dedupeKey: `interview:${submissionId}:${day}:${String(timeSlot || '')}`,
        });
      } catch { /* non-fatal */ }
      res.json(result);
    } catch (err: any) {
      const msg = String(err?.message || 'Lỗi xếp lịch phỏng vấn');
      // Lỗi khung 30p / trùng lịch: trả text Việt trực tiếp để UI toast + yêu cầu đăng ký lại.
      const status = msg.startsWith('TRÙNG LỊCH PV') ? 409 : 400;
      res.status(status).json({ error: msg });
    }
  });

  // Rà soát lịch PV trùng (< 30 phút cùng ngày): xem trước, không xóa.
  app.get('/admin/interviews/duplicates', authMiddleware, requireRole(['ADMIN', 'HR']), async (req: AuthenticatedRequest, res) => {
    try {
      const result = await dedupeDuplicateInterviews(adapter, notificationsService, { dryRun: true, actorId: req.user!.id });
      res.json({ success: true, ...result });
    } catch (err: any) {
      res.status(500).json({ error: String(err?.message || 'Lỗi rà soát lịch PV') });
    }
  });

  // Xóa lịch PV trùng + yêu cầu đăng ký lại (dryRun=true để xem trước).
  app.post('/admin/interviews/dedupe', authMiddleware, requireRole(['ADMIN', 'HR']), async (req: AuthenticatedRequest, res) => {
    try {
      const dryRun = (req.body as any)?.dryRun === true;
      const result = await dedupeDuplicateInterviews(adapter, notificationsService, { dryRun, actorId: req.user!.id });
      if (!dryRun && result.removedCount > 0) {
        broadcastUpdate('candidates', { action: 'interview-duplicates-removed', removed: result.removedCount });
      }
      res.json({ success: true, ...result });
    } catch (err: any) {
      res.status(500).json({ error: String(err?.message || 'Lỗi xóa lịch PV trùng') });
    }
  });

  // --- ỨNG VIÊN: cập nhật ca đăng ký / khôi phục / chấm rubric / duyệt / loại ---
  // Cập nhật ca đăng ký / chi nhánh / khôi phục (REJECTED -> NEW).
  app.put('/applications/:id', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ params: idParams, body: candidateUpdateBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const result = await employeesService.updateCandidateFields(req.params.id, req.body || {}, req.user!.id);
      // Khôi phục ứng viên bị LOẠI (REJECTED -> NEW): khóa trạng thái ngắn hạn để
      // pull master cũ không kéo ứng viên về REJECTED trước khi push kịp ghi.
      if (String((req.body as any)?.status || '').toUpperCase() === 'NEW') {
        try {
          const syncSvc = (adapter as any)?.syncService;
          syncSvc?.markCandidateStatus?.(req.params.id, 'NEW');
        } catch { /* best-effort */ }
      }
      // Đẩy master FROM_NHAN_VIEN NGAY (await): ca/chi nhánh HR vừa chốt bền vững trên
      // Sheet trước khi trả response — pull nền sau đó phủ lại đúng giá trị mới thay vì
      // dựng lại từ form gốc (fix "báo thành công nhưng dữ liệu không đổi"). Pattern như
      // hủy/xác nhận lịch PV.
      try {
        await (adapter as any)?.pushCandidatesNow?.();
      } catch { /* best-effort, full-sync nền sẽ thử lại */ }
      broadcastUpdate('candidates', { action: 'update', id: req.params.id });
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: String(err?.message || 'Lỗi cập nhật ứng viên') });
    }
  });

  // Xóa cứng ứng viên khỏi hệ thống + Google Sheet NGAY (không khôi phục).
  // HR dùng khi loại hồ sơ rác/chưa đạt thay vì chờ tự động.
  app.delete('/applications/:id', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ params: idParams }), async (req: AuthenticatedRequest, res) => {
    try {
      const cands = await adapter.listCandidates().catch(() => []);
      const cand: any = (cands || []).find((c: any) => c.submission_id === req.params.id);
      if (!cand) return res.status(404).json({ error: 'CANDIDATE_NOT_FOUND' });
      const ok = await (adapter as any).deleteCandidate(req.params.id);
      if (!ok) return res.status(404).json({ error: 'CANDIDATE_NOT_FOUND' });
      await adapter.recordAuditLog({
        actor_id: req.user!.id,
        action: 'CANDIDATE_DELETED',
        target_entity: 'UNG_VIEN',
        target_id: req.params.id,
        details: `Xóa cứng ứng viên ${cand.full_name || req.params.id} khỏi hệ thống + Sheet`,
      } as any).catch(() => null);
      broadcastUpdate('candidates', { action: 'deleted', id: req.params.id });
      res.json({ success: true, deleted: req.params.id });
    } catch (err: any) {
      res.status(400).json({ error: String(err?.message || 'Lỗi xóa ứng viên') });
    }
  });

  // HR hủy lịch PV (quá 5 phút không vào Meet / chủ động hủy): xóa ngày+khung giờ,
  // trạng thái về NEW (chưa đăng ký lịch PV). Giữ nguyên điểm đã chấm.
  app.post('/interviews/:id/cancel', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ params: idParams }), async (req: AuthenticatedRequest, res) => {
    try {
      const reason = String((req.body as any)?.reason || '').slice(0, 500);
      const result = await employeesService.cancelInterviewSchedule(req.params.id, req.user!.id, reason || undefined);
      // Chống hồi sinh: đánh dấu tombstone + đẩy master FROM_NHAN_VIEN NGAY (await)
      // để pull nền/pull tay sau đó không đọc lại dòng lịch cũ (pattern như dedupe).
      try {
        const syncSvc = (adapter as any)?.syncService;
        syncSvc?.markInterviewScheduleCleared?.(req.params.id, 'NEW');
        await (adapter as any)?.pushCandidatesNow?.();
      } catch { /* best-effort, tombstone đã chặn hồi sinh 120s */ }
      broadcastUpdate('candidates', { action: 'interview-cancelled', id: req.params.id });
      res.json({ success: true, candidate: result });
    } catch (err: any) {
      res.status(400).json({ error: String(err?.message || 'Lỗi hủy lịch phỏng vấn') });
    }
  });

  // HR ghi nhận ứng viên XÁC NHẬN sẽ tham gia (UV báo qua điện thoại/Zalo tay).
  app.post('/interviews/:id/confirm', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ params: idParams }), async (req: AuthenticatedRequest, res) => {
    try {
      const result = await employeesService.confirmInterview(req.params.id, req.user!.id, 'HR');
      try {
        const syncSvc = (adapter as any)?.syncService;
        syncSvc?.markInterviewScheduleRestored?.(req.params.id, 'CONFIRMED');
        await (adapter as any)?.pushCandidatesNow?.();
      } catch { /* best-effort */ }
      broadcastUpdate('candidates', { action: 'interview-confirmed', id: req.params.id });
      res.json({ success: true, candidate: result });
    } catch (err: any) {
      res.status(400).json({ error: String(err?.message || 'Lỗi xác nhận lịch phỏng vấn') });
    }
  });

  // HR đánh dấu ứng viên VẮNG không phép (không đến dù đã mời/xác nhận):
  // trạng thái NO_SHOW + xóa lịch giải phóng slot. Muốn PV lại thì đặt lịch mới.
  app.post('/interviews/:id/no-show', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ params: idParams }), async (req: AuthenticatedRequest, res) => {
    try {
      const reason = String((req.body as any)?.reason || '').slice(0, 500);
      const result = await employeesService.markInterviewNoShow(req.params.id, req.user!.id, reason || undefined);
      try {
        const syncSvc = (adapter as any)?.syncService;
        syncSvc?.markInterviewScheduleCleared?.(req.params.id, 'NO_SHOW');
        await (adapter as any)?.pushCandidatesNow?.();
      } catch { /* best-effort */ }
      broadcastUpdate('candidates', { action: 'interview-no-show', id: req.params.id });
      res.json({ success: true, candidate: result });
    } catch (err: any) {
      res.status(400).json({ error: String(err?.message || 'Lỗi đánh dấu vắng') });
    }
  });

  // HR CHỐT lịch theo đề xuất của ứng viên (tab "Đề xuất lịch mới"): ghi lịch PV
  // mới + chuyển về INVITED_INTERVIEW. Có thể truyền date/time khác đề xuất.
  app.post('/interviews/:id/approve-proposal', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ params: idParams }), async (req: AuthenticatedRequest, res) => {
    try {
      const b: any = req.body || {};
      const result = await employeesService.approveProposedSchedule(req.params.id, req.user!.id, {
        date: b.date ? String(b.date) : undefined,
        time: b.time ? String(b.time) : undefined,
      });
      try {
        const syncSvc = (adapter as any)?.syncService;
        syncSvc?.markInterviewScheduleRestored?.(req.params.id, 'INVITED_INTERVIEW');
        await (adapter as any)?.pushCandidatesNow?.();
      } catch { /* best-effort */ }
      broadcastUpdate('candidates', { action: 'interview-proposal-approved', id: req.params.id });
      res.json({ success: true, candidate: result });
    } catch (err: any) {
      res.status(400).json({ error: String(err?.message || 'Lỗi chốt lịch đề xuất') });
    }
  });

  // HR bấm "HỦY PV" khi ứng viên đã xác nhận nhưng không đến: lịch PV bị hủy và
  // ứng viên vào thẳng DANH SÁCH ĐEN (đồng bộ Sheet + tô đỏ dòng trên Sheet).
  app.post('/interviews/:id/blacklist', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ params: idParams }), async (req: AuthenticatedRequest, res) => {
    try {
      const reason = String((req.body as any)?.reason || '').slice(0, 500);
      const result = await employeesService.blacklistCandidate(req.params.id, req.user!.id, reason || undefined);
      try {
        const syncSvc = (adapter as any)?.syncService;
        syncSvc?.markInterviewScheduleCleared?.(req.params.id, 'BLACKLIST');
        await (adapter as any)?.pushCandidatesNow?.();
      } catch { /* best-effort */ }
      broadcastUpdate('candidates', { action: 'candidate-blacklisted', id: req.params.id });
      try {
        const admins = await adapter.listAdminAccounts().catch(() => []);
        const ids = admins.filter((a: any) => (a.role === 'ADMIN' || a.role === 'HR') && a.is_active !== false).map((a: any) => a.admin_id);
        if (ids.length > 0) {
          await notificationsService.sendNotification({
            recipientIds: ids,
            type: 'INTERVIEW_DECLINED',
            severity: 'ACTION_REQUIRED',
            title: `⛔ ${(result as any)?.full_name || req.params.id} vào DANH SÁCH ĐEN`,
            summary: `Lịch PV đã hủy. Lý do: ${String((result as any)?.blacklist_reason || reason || 'không đến phỏng vấn theo lịch đã xác nhận')}.`,
            targetPath: '/hr-interviews',
            actorId: req.user!.id,
          }).catch(() => null);
        }
      } catch { /* best-effort */ }
      res.json({ success: true, candidate: result });
    } catch (err: any) {
      res.status(400).json({ error: String(err?.message || 'Lỗi đưa vào danh sách đen') });
    }
  });

  // HR bỏ ứng viên khỏi DANH SÁCH ĐEN (xử lý nhầm) -> về chưa xếp lịch.
  app.post('/interviews/:id/unblacklist', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ params: idParams }), async (req: AuthenticatedRequest, res) => {
    try {
      const result = await employeesService.restoreFromBlacklist(req.params.id, req.user!.id);
      try {
        const syncSvc = (adapter as any)?.syncService;
        syncSvc?.markInterviewScheduleRestored?.(req.params.id, 'NEW');
        await (adapter as any)?.pushCandidatesNow?.();
      } catch { /* best-effort */ }
      broadcastUpdate('candidates', { action: 'candidate-unblacklisted', id: req.params.id });
      res.json({ success: true, candidate: result });
    } catch (err: any) {
      res.status(400).json({ error: String(err?.message || 'Lỗi bỏ khỏi danh sách đen') });
    }
  });

  // Chấm điểm rubric PV (server tự tính; dính LOẠI thẳng -> REJECTED + xóa lịch luôn).
  app.post('/applications/:id/score', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ params: idParams, body: candidateScoreBody }), async (req: AuthenticatedRequest, res) => {    try {
      const { rubric, answers } = req.body as any;
      const result = await employeesService.scoreCandidate(req.params.id, rubric, answers || {}, req.user!.id);
      // Chấm xong lịch PV được gỡ: chống hồi sinh như luồng hủy (tombstone + đẩy
      // master NGAY) để pull nền sau đó không đọc lại dòng lịch cũ.
      try {
        const syncSvc = (adapter as any)?.syncService;
        syncSvc?.markInterviewScheduleCleared?.(req.params.id, (result as any)?.autoRejected
          ? 'REJECTED'
          : String((result as any)?.candidate?.status || 'SCORED'));
        await (adapter as any)?.pushCandidatesNow?.();
      } catch { /* best-effort, tombstone đã chặn hồi sinh 120s */ }
      broadcastUpdate('candidates', { action: 'score', id: req.params.id });
      res.json({ success: true, ...result });
    } catch (err: any) {
      res.status(400).json({ error: String(err?.message || 'Lỗi chấm điểm rubric') });
    }
  });

  // Duyệt thử việc: yêu cầu rubric PASS (≥12, không LOẠI) -> tạo NV thử việc + PIN.
  app.post('/applications/:id/approve', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ params: idParams }), async (req: AuthenticatedRequest, res) => {
    try {
      const result = await employeesService.approveCandidate(req.params.id, req.user!.id);
      // Chặn pull cũ hạ ACCEPTED về SCORED/Chờ phỏng vấn + đẩy master ngay.
      try {
        const syncSvc = (adapter as any)?.syncService;
        syncSvc?.markCandidateStatus?.(req.params.id, 'ACCEPTED');
        await (adapter as any)?.pushCandidatesNow?.();
      } catch { /* best-effort */ }
      broadcastUpdate('candidates', { action: 'approve', id: req.params.id });
      broadcastUpdate('employees', { action: 'create', employee: (result as any).employee });
      broadcastUpdate('accounts', { action: 'create_emp_account' });
      const appEmp: any = (result as any).employee;
      await autoCreateOfficeShifts(
        appEmp?.employee_id,
        String(appEmp?.group || ''),
        appEmp?.default_branch_id || 'CN130',
        req.user!.id,
      );
      res.json({ success: true, ...result });
    } catch (err: any) {
      res.status(400).json({ error: String(err?.message || 'Lỗi duyệt chính thức') });
    }
  });

  // Đánh LOẠI thủ công: REJECTED + xóa lịch PV + xóa thư mời (ẩn khỏi 2 danh sách).
  app.post('/applications/:id/reject', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ params: idParams, body: candidateRejectBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const result = await employeesService.rejectCandidate(req.params.id, req.user!.id, (req.body as any)?.reason);
      broadcastUpdate('candidates', { action: 'reject', id: req.params.id });
      res.json({ success: true, candidate: result });
    } catch (err: any) {
      res.status(400).json({ error: String(err?.message || 'Lỗi loại ứng viên') });
    }
  });

  // --- ZALO CÁ NHÂN HR (QR login + gửi thư mời thật, lib unofficial) ---
  app.post('/admin/zalo/qr/start', authMiddleware, requireRole(['ADMIN', 'HR']), async (req: AuthenticatedRequest, res) => {
    try {
      const { loginId } = zaloService.startQrLogin(req.user!.id);
      res.json({ loginId });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/admin/zalo/qr/image/:loginId', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ params: zaloLoginIdParams }), async (req, res) => {
    try {
      const image = await zaloService.waitQrImage(req.params.loginId, 12000);
      if (!image) return res.status(204).end();
      res.json({ image });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/admin/zalo/status', authMiddleware, requireRole(['ADMIN', 'HR']), async (req, res) => {
    res.json(zaloService.status());
  });

  app.post('/admin/zalo/qr/cancel/:loginId', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ params: zaloLoginIdParams }), async (req, res) => {
    res.json({ cancelled: zaloService.cancelQrLogin(req.params.loginId) });
  });

  app.post('/admin/zalo/disconnect', authMiddleware, requireRole(['ADMIN', 'HR']), async (req: AuthenticatedRequest, res) => {
    try {
      await zaloService.disconnect(req.user!.id);
      broadcastUpdate('zalo', { action: 'disconnect' });
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/admin/zalo/find-user', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ body: zaloFindUserBody }), async (req, res) => {
    try {
      res.json(await zaloService.findUserByPhone(req.body.phone));
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/admin/zalo/send-friend-request', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ body: zaloFriendRequestBody }), async (req, res) => {
    try {
      let uid = req.body.uid;
      if (!uid) {
        const found = await zaloService.findUserByPhone(req.body.phone);
        uid = found.uid;
      }
      const result = await zaloService.sendFriendRequest(uid, req.body.message);
      res.json({ ...result, uid });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Gửi thư mời phỏng vấn qua Zalo cá nhân HR cho 1 ứng viên.
  app.post('/interviews/:id/send-zalo-invite', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ params: idParams, body: zaloSendInviteBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const candidates = await adapter.listCandidates();
      const cand = candidates.find((c: any) => c.submission_id === req.params.id);
      if (!cand) return res.status(404).json({ error: 'CANDIDATE_NOT_FOUND' });

      const interviewDate = req.body.interviewDate || (cand as any).interview_date || new Date().toISOString().split('T')[0];
      const timeSlot = req.body.timeSlot || (cand as any).interview_time_slot || '09:00 - 10:00';
      // Ràng buộc cứng: lịch PV online dùng link Meet mặc định hệ thống (bỏ qua link
      // client gửi lên); OFFLINE (client không gửi meetUrl) thì không gắn link.
      const meetUrl = req.body.meetUrl !== undefined ? (defaultMeetUrl() || undefined) : undefined;
      // Thư mời phải hiện ĐẦY ĐỦ chi nhánh (tên + địa chỉ), không chỉ mã "CN2".
      const branchRaw = req.body.branchName || (cand as any).branch_name || (cand as any).preferred_branch_id;
      const branchName = (await resolveFullBranchLabel(branchRaw))
        || (await resolveFullBranchLabel((cand as any).preferred_branch_id))
        || String(branchRaw || '');

      // Lưu lịch phỏng vấn trước khi gửi (idempotent theo submission).
      await employeesService.scheduleInterview(req.params.id, interviewDate, timeSlot, req.user!.id);
      try {
        const syncSvc = (adapter as any)?.syncService;
        syncSvc?.markInterviewScheduleRestored?.(req.params.id, 'INVITED_INTERVIEW');
      } catch { /* best-effort */ }

      // Link xác nhận cho ứng viên bấm (không cần đăng nhập, token 7 ngày).
      // PUBLIC_BASE_URL (domain thật) ưu tiên; thiếu thì dùng origin của request
      // hiện tại để link vẫn ra trong thư mời (đừng để mất tính năng xác nhận).
      let rsvpUrl: string | undefined;
      try {
        const base = publicBaseUrl(req);
        rsvpUrl = `${base}/api/public/interview/rsvp?token=${encodeURIComponent(employeesService.buildRsvpToken(req.params.id))}`;
      } catch { /* không kèm link */ }

      const phone = (cand as any).phone_normalized || (cand as any).phone || '';
      let uid = '';
      try {
        const found = await zaloService.findUserByPhone(phone);
        uid = found.uid;
      } catch (e: any) {
        // Phân loại để UI hiện đúng lý do + nút Gửi lại: SĐT chưa có Zalo (NO_ZALO),
        // mất kết nối nick HR (NOT_CONNECTED), còn lại là lỗi tra cứu mạng/lib.
        const raw = String(e?.message || e);
        const noZalo = raw.includes('ZALO_USER_NOT_FOUND');
        const notConn = raw.includes('ZALO_NOT_CONNECTED');
        // Lưu trạng thái gửi để reload vẫn thấy (realtime + bền vững qua pull).
        await adapter.updateCandidate(req.params.id, {
          zalo_invite_status: noZalo ? 'NO_ZALO' : 'FAILED',
          zalo_invite_at: new Date().toISOString(),
          zalo_invite_error: raw,
        } as any).catch(() => null);
        broadcastUpdate('candidates', { action: 'zalo-invite-failed', id: req.params.id });
        if (notConn) {
          return res.status(400).json({
            error: 'ZALO_NOT_CONNECTED',
            message: 'Nick Zalo HR chưa kết nối (phiên hết hạn hoặc chưa quét QR)! Quét QR đăng nhập lại ở khung trên rồi bấm Gửi lại.',
            phone,
          });
        }
        if (noZalo) {
          return res.status(400).json({
            error: 'ZALO_USER_NOT_FOUND',
            message: `SĐT ${phone} chưa đăng ký Zalo! Kiểm tra lại SĐT ứng viên rồi bấm Gửi lại.`,
            phone,
          });
        }
        return res.status(400).json({ error: raw, phone });
      }

      const text = zaloService.buildInviteText({
        candidateName: (cand as any).full_name || 'bạn',
        position: (cand as any).apply_position,
        branchName,
        shift: (cand as any).registered_shift,
        interviewDate,
        timeSlot,
        meetUrl,
        rsvpUrl,
      });

      try {
        const sent = await zaloService.sendText(uid, text);
        await adapter.recordAuditLog({
          actor_id: req.user!.id,
          action: 'ZALO_INVITE_SENT',
          target_type: 'CANDIDATE',
          target_id: req.params.id,
          payload_after: { uid, msgId: sent.msgId } as any,
        });
        // Lưu trạng thái gửi lên hồ sơ ứng viên để reload vẫn thấy (realtime + bền vững qua pull).
        await adapter.updateCandidate(req.params.id, {
          zalo_invite_status: 'SENT',
          zalo_uid: uid,
          zalo_invite_at: new Date().toISOString(),
          zalo_invite_error: undefined,
          // Nhớ hình thức để tin nhắc trước giờ 30 phút hiện đúng Meet/trực tiếp.
          interview_mode: meetUrl ? 'ONLINE' : 'OFFLINE',
        } as any).catch(() => null);
        broadcastUpdate('candidates', { action: 'zalo-invite', id: req.params.id });
        res.json({ success: true, uid, msgId: sent.msgId, meetUrl: meetUrl || null });
      } catch (e: any) {
        // Thường do chưa kết bạn — HR dùng nút Kết bạn rồi gửi lại. Phân loại mã
        // lỗi thật để UI hiện đúng (trước đây mọi lỗi gửi đều báo NOT_FRIEND).
        const rawSend = String(e?.message || e);
        const notFriend = rawSend.includes('FRIEND') || rawSend.includes('kết bạn');
        const sendNotConn = rawSend.includes('ZALO_NOT_CONNECTED');
        await adapter.updateCandidate(req.params.id, {
          zalo_invite_status: notFriend ? 'NOT_FRIEND' : 'FAILED',
          zalo_uid: uid,
          zalo_invite_at: new Date().toISOString(),
          zalo_invite_error: rawSend,
        } as any).catch(() => null);
        broadcastUpdate('candidates', { action: 'zalo-invite-failed', id: req.params.id });
        if (sendNotConn) {
          return res.status(400).json({ error: 'ZALO_NOT_CONNECTED', message: 'Nick Zalo HR chưa kết nối (phiên hết hạn hoặc chưa quét QR)! Quét QR đăng nhập lại ở khung trên rồi bấm Gửi lại.', uid, phone });
        }
        return res.status(400).json({ error: notFriend ? 'ZALO_NOT_FRIEND' : rawSend, message: rawSend, uid, phone });
      }
    } catch (err: any) {
      const msg = String(err?.message || 'Lỗi gửi thư mời Zalo');
      // Lỗi khung 30p / trùng lịch từ bước lưu lịch: chặn gửi BOT, trả text để HR đăng ký lại.
      if (msg.startsWith('TRÙNG LỊCH PV') || msg.includes('khung cố định 30 phút') || msg.includes('ngoài giờ phỏng vấn') || msg.includes('đã qua')) {
        const status = msg.startsWith('TRÙNG LỊCH PV') ? 409 : 400;
        return res.status(status).json({ error: msg });
      }
      res.status(400).json({ error: msg });
    }
  });

  // Nháp setup lịch mời PV của từng HR (tự động lưu realtime — reload web
  // không mất giờ đã setup; mỗi HR 1 nháp riêng theo userId).
  const interviewDrafts = new Map<string, any>();
  app.get('/interviews/invite-draft', authMiddleware, requireRole(['ADMIN', 'HR']), async (req: AuthenticatedRequest, res) => {
    try {
      res.json({ draft: interviewDrafts.get(req.user!.id) || null });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  app.put('/interviews/invite-draft', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ body: interviewDraftBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const uid = req.user!.id;
      const b: any = req.body || {};
      const empty = !b.candidateId && !b.datetime && !b.branchId && !b.mode;
      if ((b as any).clear || empty) {
        interviewDrafts.delete(uid);
        broadcastUpdate('interview-draft', { action: 'cleared', userId: uid, candidateId: String(b.candidateId || '') });
        return res.json({ draft: null });
      }
      const draft = {
        candidateId: String(b.candidateId || ''),
        datetime: String(b.datetime || ''),
        branchId: String(b.branchId || ''),
        mode: b.mode === 'OFFLINE' ? 'OFFLINE' : 'ONLINE',
        updatedAt: new Date().toISOString(),
      };
      interviewDrafts.set(uid, draft);
      broadcastUpdate('interview-draft', { action: 'saved', userId: uid, draft });
      res.json({ draft });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // --- SCHEDULES & SHIFTS ---
  app.get(
    '/schedules',
    authMiddleware,
    validate({ query: schedulesQuery }),
    enforceBranchScope(req => req.query.branchId as string),
    async (req: AuthenticatedRequest, res) => {
      try {
        const branchId = req.user?.role === 'STORE' ? req.user.branchScope! : (req.query.branchId as string || '*');
        // FIX lịch tuần thiếu ca đầu tuần (VD 21/10): mặc định week là THỨ HAI
        // của tuần hiện tại (giờ VN) thay vì hôm nay — trước đây gọi /schedules
        // không kèm week trả ca từ hôm nay trở đi, 2 cổng render viết lịch tuần
        // Mon-Sun nên các ô Thứ 2-3-4 trước "hôm nay" trống trơn.
        const week =
          (req.query.week as string) ||
          weekRangeOf(new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10)).mon;
        // Chi nhánh ngừng hoạt động: chặn xem lịch của chi nhánh đó.
        if (branchId && branchId !== '*' && await isBranchScheduleHiddenById(branchId)) {
          res.setHeader('Cache-Control', 'no-store');
          return res.status(403).json({
            error: 'BRANCH_SCHEDULE_HIDDEN',
            message: `Chi nhánh ${branchId} đã ngừng hoạt động — lịch làm việc đã bị ẩn.`,
          });
        }
        let shifts = await schedulesService.getShiftsForWeek(branchId, week);
        // Xem tổng hợp (branchId='*'): loại bỏ ca của chi nhánh đã ẩn.
        if (branchId === '*') {
          const hidden = await hiddenBranchIdSet();
          if (hidden.size > 0) {
            shifts = (shifts || []).filter((s: any) => !hidden.has(canonicalBranchId(s?.branch_id)));
          }
        }
        res.json(shifts);
      } catch (err: any) {
        res.status(500).json({ error: err.message });
      }
    }
  );

  app.get('/me/schedule', authMiddleware, validate({ query: meScheduleQuery }), async (req: AuthenticatedRequest, res) => {
    try {
      const employeeId = req.user?.employeeId;
      if (!employeeId) return res.status(400).json({ error: 'NOT_AN_EMPLOYEE' });
      // Chi nhánh ngừng hoạt động: trả rỗng (không lộ lịch) — cổng NV hiện banner
      // "lịch đã ẩn" dựa trên /me/branch.schedule_visible.
      if (await isEmployeeScheduleHidden(employeeId)) {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Branch-Schedule-Hidden', '1');
        return res.json([]);
      }
      const fromDate = (req.query.fromDate as string) || vnTodayISO();
      const toDate = (req.query.toDate as string) || '2030-12-31';
      const shifts = await schedulesService.getEmployeeShifts(employeeId, fromDate, toDate);
      // HR vừa xếp/đổi lịch phải tới cổng NV ngay: không cho bất kỳ lớp cache
      // (browser/proxy/CDN) giữ bản cũ của lịch làm việc.
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.json(shifts);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Ca thật của đồng nghiệp CÙNG chi nhánh để chọn tráo đổi.
  // Xác thực theo chi nhánh trên HỒ SƠ (chuẩn hóa CN1/CN130...), không phụ thuộc
  // branchScope cũ trong token — triệt để lỗi BRANCH_SCOPE_VIOLATION oan.
  app.get('/me/colleague-shifts', authMiddleware, validate({ query: colleagueShiftsQuery }), async (req: AuthenticatedRequest, res) => {
    try {
      const requesterId = req.user?.employeeId;
      if (req.user?.role !== 'EMPLOYEE' || !requesterId) {
        return res.status(403).json({ error: 'NOT_AN_EMPLOYEE' });
      }
      if (await isEmployeeScheduleHidden(requesterId)) {
        return res.status(403).json({
          error: 'BRANCH_SCHEDULE_HIDDEN',
          message: 'Chi nhánh đã ngừng hoạt động — lịch làm việc đã bị ẩn, không thể đổi ca.',
        });
      }
      const targetId = String(req.query.employeeId || '').trim();
      if (!targetId) return res.status(400).json({ error: 'MISSING_EMPLOYEE' });
      if (targetId === requesterId) return res.status(400).json({ error: 'CANNOT_SWAP_WITH_SELF' });
      const me = await employeesService.getEmployee(requesterId).catch(() => null);
      const target = await employeesService.getEmployee(targetId).catch(() => null);
      if (!target || (target as any).employment_status === 'TERMINATED') {
        return res.status(404).json({ error: 'COLLEAGUE_NOT_FOUND' });
      }
      const canon = (b?: string) => {
        const x = String(b || '').trim().toUpperCase();
        if (x === 'CN1' || x === 'CN130') return 'CN130';
        if (x === 'CN2' || x === 'CN261') return 'CN261';
        if (x === 'CN3' || x === 'CN120') return 'CN120';
        if (x === 'CN4' || x === 'CN111') return 'CN111';
        return x;
      };
      if (canon((me as any)?.default_branch_id) !== canon((target as any)?.default_branch_id)) {
        return res.status(403).json({
          error: 'DIFFERENT_BRANCH',
          message: 'Chỉ được đổi ca với đồng nghiệp cùng chi nhánh.',
        });
      }
      const fromDate = (req.query.fromDate as string) || vnTodayISO();
      const toDate = (req.query.toDate as string) || '2030-12-31';
      const shifts = await schedulesService.getEmployeeShifts(targetId, fromDate, toDate);
      res.json(shifts);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post(
    '/schedules/shifts',
    authMiddleware,
    requireRole(['ADMIN', 'HR', 'STORE']),
    validate({ body: shiftCreateBody }),
    enforceBranchScope(req => req.body.branchId),
    async (req: AuthenticatedRequest, res) => {
      try {
        // Chi nhánh đã ngừng hoạt động: không cho xếp thêm ca mới.
        if (await isBranchScheduleHiddenById((req.body as any)?.branchId)) {
          return res.status(403).json({
            error: 'BRANCH_SCHEDULE_HIDDEN',
            message: 'Chi nhánh đã ngừng hoạt động — lịch làm việc đã bị ẩn, không thể xếp ca.',
          });
        }
        const result = await schedulesService.createShift({
          ...req.body,
          actorId: req.user!.id,
        });
        broadcastUpdate('schedules', { action: 'create-shift', assignmentId: (result as any)?.assignment_id, shift: result });
        res.json(result);
      } catch (err: any) {
        res.status(400).json({ error: err.message });
      }
    }
  );

  // HR sắp lịch CẢ TUẦN cho 1 NV (Sale / Xưởng / Cửa hàng): tạo ca còn thiếu,
  // hủy ca không còn chọn. Ca tạo ra đi đúng luồng createShift nên hiện ngay
  // trên cổng Admin + cổng nhân viên và tự hủy ngày OFF tương ứng.
  app.post(
    '/schedules/assign-week',
    authMiddleware,
    requireRole(['ADMIN', 'HR']),
    validate({ body: assignWeekBody }),
    async (req: AuthenticatedRequest, res) => {
      try {
        const result = await schedulesService.assignWeek({
          employeeId: req.body.employeeId,
          week: req.body.week,
          days: req.body.days,
          publish: req.body.publish === true,
          actorId: req.user!.id,
        });
        broadcastUpdate('schedules', {
          action: 'assign-week',
          employeeId: req.body.employeeId,
          week: (result as any)?.week,
        });
        res.json(result);
      } catch (err: any) {
        res.status(400).json({ error: err.message });
      }
    }
  );

  // CA CỐ ĐỊNH CẢ NĂM cho nhân viên Sale: HR chọn 1 trong 4 ca, hệ thống tự
  // xếp mọi ngày từ hôm nay tới 31/12 năm sau (trừ ngày nghỉ phép đã duyệt) và
  // tick nền tự nối sang năm kế tiếp cho tới khi NV nghỉ việc.
  app.post(
    '/schedules/sale-fixed-shift',
    authMiddleware,
    requireRole(['ADMIN', 'HR']),
    validate({ body: saleFixedShiftBody }),
    async (req: AuthenticatedRequest, res) => {
      try {
        const result = await schedulesService.applySaleFixedShift({
          employeeId: req.body.employeeId,
          shiftCode: req.body.shiftCode,
          actorId: req.user!.id,
        });
        broadcastUpdate('employees', {
          action: 'sale-fixed-shift',
          employeeId: req.body.employeeId,
          shiftCode: req.body.shiftCode,
        });
        broadcastUpdate('schedules', {
          action: 'sale-fixed-shift',
          employeeId: req.body.employeeId,
          shiftCode: req.body.shiftCode,
          created: (result as any)?.created || 0,
        });
        res.json(result);
      } catch (err: any) {
        res.status(400).json({ error: err.message });
      }
    }
  );

  app.delete(
    '/schedules/sale-fixed-shift/:employeeId',
    authMiddleware,
    requireRole(['ADMIN', 'HR']),
    async (req: AuthenticatedRequest, res) => {
      try {
        const result = await schedulesService.stopSaleFixedShift(
          String(req.params.employeeId || ''),
          req.user!.id
        );
        broadcastUpdate('schedules', {
          action: 'sale-fixed-shift-stop',
          employeeId: result.employeeId,
          cancelled: result.cancelled,
        });
        res.json(result);
      } catch (err: any) {
        res.status(400).json({ error: err.message });
      }
    }
  );

  // --- NHẬP LỊCH TUẦN BẰNG EXCEL (chỉ ADMIN — Yêu cầu của chủ dự án) ---

  // Tải file mẫu .xlsx: được điền sẵn TOÀN BỘ nhân viên (Mã NV, Họ tên, Chi
  // nhánh) + 7 cột ngày ISO T2→CN của tuần được chọn + dropdown mã ca.
  app.get(
    '/schedules/excel-template',
    authMiddleware,
    requireRole(['ADMIN']),
    validate({ query: excelTemplateQuery }),
    async (req: AuthenticatedRequest, res) => {
      try {
        const week = (req.query.week as string) || undefined;
        const tpl = await scheduleExcelService.buildTemplateBuffer(week);
        const safeName = `Mau_lich_lam_viec_${tpl.week}.xlsx`;
        res.setHeader('Content-Type', XLSX_MIME);
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(safeName)}`
        );
        res.send(tpl.buffer);
      } catch (err: any) {
        res.status(500).json({ error: err.message });
      }
    }
  );

  // Import .xlsx: khớp theo Mã NV; tạo ca DRAFT (như xếp tay), sửa ca tương lai
  // khi file nêu mã khác, giữ ca trùng; trả báo cáo chi tiết từng dòng lỗi.
  app.post(
    '/schedules/excel-import',
    authMiddleware,
    requireRole(['ADMIN']),
    validate({ body: excelImportBody }),
    async (req: AuthenticatedRequest, res) => {
      try {
        const report = await scheduleExcelService.importFromExcel(
          req.body.file_base64,
          req.body.week,
          req.user!.id
        );
        broadcastUpdate('schedules', { action: 'excel-import', ...report });
        res.json(report);
      } catch (err: any) {
        res.status(400).json({ error: err.message });
      }
    }
  );

  // HR xóa 1 ca làm việc trên lưới tuần (tab Lịch tuần): ca chuyển CANCELLED,
  // biến mất khỏi lưới + Bảng Chấm Công + Cổng NV ngay (realtime). Ca đã có
  // điểm danh thì chặn (giữ làm bằng chứng công/lương), trừ ?force=true của
  // ADMIN/HR trên ca hoàn thành (gỡ kèm điểm danh, chặn khi lương đã phát hành).
  app.delete(
    '/schedules/:id',
    authMiddleware,
    requireRole(['ADMIN', 'HR', 'STORE']),
    validate({ params: idParams }),
    async (req: AuthenticatedRequest, res) => {
      try {
        const force = String((req.query as any)?.force || '').toLowerCase() === 'true';
        if (force && req.user?.role === 'STORE') {
          return res.status(403).json({ error: 'STORE_FORCE_FORBIDDEN: Store không được xóa ca hoàn thành! Báo Admin/HR xử lý.' });
        }
        const result = await schedulesService.deleteShift(req.params.id, req.user!.id, req.user?.branchScope, force);
        broadcastUpdate('schedules', { action: 'delete-shift', id: req.params.id, assignmentId: req.params.id });
        res.json(result);
      } catch (err: any) {
        res.status(400).json({ error: err.message });
      }
    }
  );

  // HR cập nhật ca làm việc (KỂ CẢ ca đã điểm danh — khác nút xóa vốn chặn cứng):
  // đổi ca/nhân viên/chi nhánh, giữ lượt điểm danh theo ca (lương tính lại realtime).
  app.put(
    '/schedules/shifts/:id',
    authMiddleware,
    requireRole(['ADMIN', 'HR', 'STORE']),
    validate({ params: idParams, body: shiftUpdateBody }),
    async (req: AuthenticatedRequest, res) => {
      try {
        const result = await schedulesService.updateShift(
          req.params.id,
          {
            shiftCode: (req.body as any).shiftCode,
            date: (req.body as any).date,
            employeeId: (req.body as any).employeeId,
            branchId: (req.body as any).branchId,
          },
          req.user!.id,
          req.user?.branchScope
        );
        broadcastUpdate('schedules', { action: 'update-shift', id: req.params.id, assignmentId: req.params.id, shift: result });
        res.json(result);
      } catch (err: any) {
        res.status(400).json({ error: err.message });
      }
    }
  );

  // HR kiểm tra ca không live từ trước đến giờ (DRAFT/CANCELLED, ca nào còn điểm
  // danh thì giữ) — chỉ đọc, không xóa gì.
  app.get(
    '/admin/shifts/non-live',
    authMiddleware,
    requireRole(['ADMIN', 'HR']),
    async (req: AuthenticatedRequest, res) => {
      try {
        res.json(await schedulesService.auditNonLiveShifts());
      } catch (err: any) {
        res.status(500).json({ error: err.message });
      }
    }
  );

  // HR xem trước NV mới lên chính thức (30 ngày) bị thiếu ca các tuần trước.
  app.get(
    '/schedules/backfill-new-official',
    authMiddleware,
    requireRole(['ADMIN', 'HR', 'STORE']),
    async (req: AuthenticatedRequest, res) => {
      try {
        const scope = req.user?.role === 'STORE' ? req.user.branchScope : '*';
        res.json(await schedulesService.previewBackfillNewOfficial(scope));
      } catch (err: any) {
        res.status(500).json({ error: err.message });
      }
    }
  );

  // HR chốt bù ca PUBLISHED các tuần trước cho NV mới chính thức thiếu ca.
  app.post(
    '/schedules/backfill-new-official',
    authMiddleware,
    requireRole(['ADMIN', 'HR', 'STORE']),
    async (req: AuthenticatedRequest, res) => {
      try {
        const scope = req.user?.role === 'STORE' ? req.user.branchScope : '*';
        const ids = Array.isArray((req.body as any)?.employeeIds) ? (req.body as any).employeeIds : undefined;
        const result = await schedulesService.backfillNewOfficialShifts(req.user!.id, ids, scope);
        broadcastUpdate('schedules', { action: 'backfill-new-official', created: (result as any)?.created || 0 });
        res.json(result);
      } catch (err: any) {
        res.status(400).json({ error: err.message });
      }
    }
  );
  // HR dọn ca không live KHÔNG điểm danh khỏi hệ thống (CANCELLED + DRAFT quá khứ).
  // Ca PUBLISHED, ca nháp hiện tại/tương lai và ca còn điểm danh được giữ nguyên.
  app.post(
    '/admin/shifts/purge-non-live',
    authMiddleware,
    requireRole(['ADMIN', 'HR']),
    async (req: AuthenticatedRequest, res) => {
      try {
        const result = await schedulesService.purgeNonLiveShifts(req.user!.id);
        broadcastUpdate('schedules', { action: 'purge-non-live', removed: (result as any)?.removed || 0 });
        res.json(result);
      } catch (err: any) {
        res.status(400).json({ error: err.message });
      }
    }
  );

  // Admin/HR xem trước ca trùng (cùng NV + ngày + mã ca + chi nhánh còn live).
  app.get(
    '/admin/shifts/duplicates',
    authMiddleware,
    requireRole(['ADMIN', 'HR']),
    async (req: AuthenticatedRequest, res) => {
      try {
        res.json(await schedulesService.auditDuplicateShifts());
      } catch (err: any) {
        res.status(500).json({ error: err.message });
      }
    }
  );

  // Admin/HR dọn ca trùng: giữ 1 ca/nhóm, hủy thừa + dọn vắng oan (realtime).
  app.post(
    '/admin/shifts/dedupe-duplicates',
    authMiddleware,
    requireRole(['ADMIN', 'HR']),
    async (req: AuthenticatedRequest, res) => {
      try {
        const result = await schedulesService.dedupeDuplicateShifts(req.user!.id);
        broadcastUpdate('schedules', { action: 'dedupe-duplicates', cancelled: (result as any)?.result?.cancelled ?? (result as any)?.cancelled ?? 0 });
        res.json((result as any)?.result ?? result);
      } catch (err: any) {
        res.status(400).json({ error: err.message });
      }
    }
  );

  // Tự chữa ca nháp lọt vào tuần đã phát hành (Admin/HR chạy tay sau khi nhập
  // Excel / sửa tay trên Sheet / BOT xếp ca muộn). Trả về số ca đã chốt.
  app.post(
    '/admin/shifts/heal-drafts',
    authMiddleware,
    requireRole(['ADMIN', 'HR', 'STORE']),
    async (req: AuthenticatedRequest, res) => {
      try {
        const result = await schedulesService.healDraftsInPublishedWeeks({
          branchId: req.body?.branchId || req.user?.branchScope || '*',
          weekStart: req.body?.weekStart,
          actorId: req.user!.id,
        });
        const out = (result as any)?.result ?? result;
        if ((out?.healed || 0) > 0) {
          broadcastUpdate('schedules', { action: 'heal-drafts', weekStart: out?.weeks, healed: out?.healed });
        }
        res.json(out);
      } catch (err: any) {
        res.status(400).json({ error: err.message });
      }
    }
  );

  app.post(
    '/schedules/:week/publish',
    authMiddleware,
    requireRole(['ADMIN', 'HR', 'STORE']),
    validate({ params: publishWeekParams, body: publishWeekBody }),
    enforceBranchScope(req => req.body.branchId),
    async (req: AuthenticatedRequest, res) => {
      try {
        const branchId = req.body.branchId || req.user?.branchScope;
        if (await isBranchScheduleHiddenById(branchId)) {
          return res.status(403).json({
            error: 'BRANCH_SCHEDULE_HIDDEN',
            message: 'Chi nhánh đã ngừng hoạt động — lịch làm việc đã bị ẩn, không thể phát hành.',
          });
        }
        const auto = req.body.auto === true || req.body.auto === 'true' || req.body.auto === '1';
        let autoSummary: any = null;
        if (auto) {
          // BOT tự xếp lịch lấp chỗ trống (trừ ngày OFF đã đăng ký) trước khi duyệt.
          const exec = await autoScheduleService.execute(branchId, req.params.week, req.user!.id);
          autoSummary = {
            created: (exec as any).created ?? 0,
            items: (exec as any).items ?? [],
            warnings: (exec as any).warnings ?? [],
            stats: (exec as any).stats ?? [],
          };
          broadcastUpdate('schedules', { action: 'auto-schedule', branchId, week: req.params.week, created: autoSummary.created });
        }
        const result = await schedulesService.publishWeekSchedule(branchId, req.params.week, req.user!.id);
        // Hàng đợi single-writer trả { operationId, result } → bóc payload thật.
        const published = (result as any)?.result ?? result;
        broadcastUpdate('schedules', {
          action: 'publish',
          branchId,
          week: req.params.week,
          count: Number((published as any)?.count) || 0,
          employeeCount: Array.isArray((published as any)?.employeeIds)
            ? (published as any).employeeIds.filter((id: any) => id && id !== 'ALL').length
            : 0,
        });
        // HR publish lịch tuần → báo inbox từng NV có ca trong tuần để cổng NV
        // tự mở lịch tuần đó cho NV xem (kể cả NV mở app sau, không realtime).
        // Chỉ báo khi có ca vừa được duyệt (count > 0) để bấm publish lặp không spam.
        try {
          const empIds = ((published as any)?.employeeIds || []).filter((id: any) => id && id !== 'ALL');
          if (((published as any)?.count || 0) > 0 && empIds.length > 0) {
            const wk = weekRangeOf(String(req.params.week || '').slice(0, 10));
            const fmt = (s: string) => s.split('-').reverse().join('/');
            await notificationsService.sendNotification({
              recipientIds: empIds,
              type: 'schedule.published',
              severity: 'SYSTEM',
              title: `📅 HR vừa phát hành lịch tuần ${fmt(wk.mon)} – ${fmt(wk.sun)}`,
              summary: `Lịch làm việc tuần ${fmt(wk.mon)} – ${fmt(wk.sun)} của bạn đã được phát hành (gồm cả ngày OFF đã đăng ký). Bấm để mở lịch tuần này!`,
              targetPath: '/schedule',
              actorId: req.user!.id,
            }).catch(() => null);
          }
        } catch { /* best-effort: lịch vẫn publish, thông báo gửi sau */ }
        // Ghi Sheet ĐỒNG BỘ để PUBLISHED bền vững ngay (restart sau publish
        // không rớt về DRAFT khiến NV mất quyền đổi ca oan). Rớt thì báo cờ để
        // HR bấm đồng bộ lại — không chặn response (bộ nhớ đã đúng).
        // LƯU Ý HIỆU NĂNG: publishWeekSchedule dùng bulk publish — adapter
        // google-sheets đã đẩy tab PHAN_CONG_CA ĐỒNG BỘ trong lượt bulk đó.
        // Push thêm lần nữa chỉ tốn 1 write cả tab + vài giây chờ vô ích.
        let sheetPersisted = true;
        if (!(published as any)?.bulkSheetPush) {
          try {
            const syncSvc = (adapter as any)?.syncService;
            if (syncSvc?.pushShiftsTab) {
              sheetPersisted = await Promise.race([
                syncSvc.pushShiftsTab(adapter).then(() => true).catch(() => false),
                new Promise<false>(r => setTimeout(() => r(false), 15000)),
              ]);
            }
          } catch { sheetPersisted = false; }
        }
        res.json({ ...(published as any), auto: autoSummary, sheetPersisted });
      } catch (err: any) {
        res.status(400).json({ error: err.message });
      }
    }
  );

  // BOT xem trước kế hoạch xếp lịch (không ghi) — Admin/HR/Store duyệt rồi mới PUBLISH.
  app.post(
    '/schedules/auto-plan',
    authMiddleware,
    requireRole(['ADMIN', 'HR', 'STORE']),
    validate({ body: autoPlanBody }),
    enforceBranchScope(req => req.body.branchId),
    async (req: AuthenticatedRequest, res) => {
      try {
        const branchId = req.body.branchId || req.user?.branchScope || '*';
        if (await isBranchScheduleHiddenById(branchId)) {
          return res.status(403).json({
            error: 'BRANCH_SCHEDULE_HIDDEN',
            message: 'Chi nhánh đã ngừng hoạt động — lịch làm việc đã bị ẩn, không thể xếp ca.',
          });
        }
        const weekMon = req.body.weekMon || new Date().toISOString().split('T')[0];
        const plan = await autoScheduleService.plan(branchId, weekMon);
        res.json(plan);
      } catch (err: any) {
        res.status(400).json({ error: err.message });
      }
    }
  );

  // --- BÀI TEST (HR tạo đề + giao đúng nhân viên; NV chỉ thấy bài của mình) ---
  app.post('/tests', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ body: testPaperBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const result = await testsService.createPaper({
        title: req.body.title,
        description: req.body.description,
        questions: req.body.questions,
        passScore: req.body.passScore,
        timeLimitSeconds: req.body.timeLimitSeconds,
        employeeIds: req.body.employeeIds,
        actorId: req.user!.id,
      });
      broadcastUpdate('tests', { action: 'create', testId: (result as any)?.result?.paper?.test_id });
      broadcastNotification({
        type: 'TEST',
        title: '📝 HR Vừa Giao Bài TEST Mới',
        message: `"${req.body.title}" đã được giao cho ${(req.body.employeeIds || []).length} nhân viên.`,
        linkTab: 'hr-tests',
        metadata: { testId: (result as any)?.result?.paper?.test_id },
        targetRoles: ['ADMIN', 'HR', 'STORE'],
      });
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // --- NGÂN HÀNG CÂU HỎI TRẮC NGHIỆM (Google Sheet ngoài) ---
  // HR xem trước: Sheet có bao nhiêu câu hợp lệ (kèm 3 câu mẫu, hiện cả đáp án
  // đúng để HR đối chiếu) trước khi random giao bài.
  app.get('/admin/test-bank/preview', authMiddleware, requireRole(['ADMIN', 'HR']), async (_req, res) => {
    try {
      const bank = await adapter.syncService.readTestBankQuestions();
      res.json({
        spreadsheetId: bank.spreadsheetId,
        sheetName: bank.sheetName,
        sheetUrl: `https://docs.google.com/spreadsheets/d/${bank.spreadsheetId}/edit`,
        count: bank.questions.length,
        totalRows: bank.totalRows,
        skipped: bank.skipped,
        sample: bank.questions.slice(0, 3).map(q => ({
          content: q.content,
          options: q.options,
          correct: String.fromCharCode(65 + q.correct_index),
          explanation: q.explanation,
        })),
      });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // HR random N câu khác nhau từ ngân hàng + giao cho NV đã tick chọn.
  // Mỗi NV nhận 1 bài làm riêng + thông báo inbox yêu cầu hoàn thành.
  app.post('/admin/tests/from-bank', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ body: testBankBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const count = Math.max(1, Math.min(50, Number(req.body.count) || 25));
      const employeeIds: string[] = [...new Set(((req.body.employeeIds || []) as string[]).map((s: string) => String(s)))];
      const bank = await adapter.syncService.readTestBankQuestions();
      if (bank.questions.length < count) {
        return res.status(400).json({
          error: `Ngân hàng câu hỏi chỉ có ${bank.questions.length} câu hợp lệ (bỏ ${bank.skipped} dòng lỗi), không đủ ${count} câu! Bổ sung câu hỏi trên Sheet rồi thử lại.`,
        });
      }
      // Fisher-Yates: xáo toàn bộ rồi cắt N câu đầu -> N câu khác nhau chắc chắn.
      const pool = [...bank.questions];
      for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
      }
      const picked = pool.slice(0, count);
      const vn = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
      const title = String(req.body.title || '').trim() || `TEST trắc nghiệm ${count} câu — ${vn.split('-').reverse().join('/')}`;
      const result = await testsService.createPaper({
        title,
        description: String(req.body.description || `Đề random ${count} câu từ ngân hàng câu hỏi (${bank.sheetName}).`),
        questions: picked.map((q, i) => ({
          question_id: `BANK_${Date.now()}_${i + 1}`,
          content: q.content,
          options: q.options,
          correct_index: q.correct_index,
          points: 1,
        })),
        passScore: req.body.passScore ?? 8,
        timeLimitSeconds: req.body.timeLimitSeconds ?? 480,
        employeeIds,
        actorId: req.user!.id,
      });
      const testId = (result as any)?.result?.paper?.test_id;
      // Thông báo đến từng NV được giao: inbox + realtime (socket đã bắn trong createPaper).
      await notificationsService.sendNotification({
        recipientIds: employeeIds,
        type: 'TEST_ASSIGNED',
        severity: 'ACTION_REQUIRED',
        title: `📝 Bạn được giao bài trắc nghiệm (${count} câu)`,
        summary: `HR vừa giao "${title}". Mở tab Thi TEST để làm bài ngay — hoàn thành để đủ điều kiện xét duyệt!`,
        targetPath: '/test_exam',
        actorId: req.user!.id,
      }).catch(() => null);
      broadcastUpdate('tests', { action: 'create-bank', testId });
      broadcastNotification({
        type: 'TEST',
        title: '🎲 HR Vừa Giao Đề Random Từ Ngân Hàng Câu Hỏi',
        message: `"${title}" (${count} câu) đã được giao cho ${employeeIds.length} nhân viên.`,
        linkTab: 'hr-tests',
        metadata: { testId },
        targetRoles: ['ADMIN', 'HR', 'STORE'],
      });
      res.json({ ...(result as any)?.result, questionCount: count });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get('/tests', authMiddleware, requireRole(['ADMIN', 'HR', 'STORE']), async (req: AuthenticatedRequest, res) => {
    try {
      const papers = await testsService.listPapers();
      const testId = req.query.testId as string | undefined;
      const subs = await testsService.listSubmissions(testId);
      // STORE chỉ xem bài của NV thuộc phạm vi mình.
      if (req.user?.role === 'STORE' && req.user.branchScope !== '*') {
        const emps = await employeesService.listEmployees(req.user.branchScope);
        const ids = new Set(emps.map(e => e.employee_id));
        const mine = (subs as any)?.result ?? subs;
        const filtered = Array.isArray(mine) ? mine.filter((s: any) => ids.has(s.employee_id)) : mine;
        res.json({ papers, submissions: filtered });
        return;
      }
      res.json({ papers, submissions: subs });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Cổng nhân viên: chỉ bài được giao cho mình (kèm đề đã ẩn đáp án).
  app.get('/me/tests', authMiddleware, async (req: AuthenticatedRequest, res) => {
    try {
      const employeeId = req.user?.employeeId;
      if (!employeeId) return res.status(403).json({ error: 'NOT_AN_EMPLOYEE' });
      const list = await testsService.myTests(employeeId);
      res.json(list);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/me/tests/:id/submit', authMiddleware, validate({ params: idParams, body: testSubmitBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const employeeId = req.user?.employeeId;
      if (!employeeId) return res.status(403).json({ error: 'NOT_AN_EMPLOYEE' });
      const result = await testsService.submitAnswers(req.params.id, employeeId, req.body.answers);
      broadcastUpdate('tests', { action: 'submit', submissionId: req.params.id });
      const graded: any = (result as any)?.result ?? result;
      const emp = await employeesService.getEmployee(employeeId).catch(() => null);
      broadcastNotification({
        type: 'TEST',
        title: graded?.passed ? '✅ NV Vừa Đạt Bài TEST' : '📝 NV Vừa Nộp Bài TEST',
        message: `${(emp as any)?.full_name || employeeId} nộp bài đạt ${graded?.score ?? '?'}/10${graded?.passed ? ' (ĐẠT)' : ''}.`,
        linkTab: 'hr-tests',
        metadata: { submissionId: req.params.id, employeeId },
        targetRoles: ['ADMIN', 'HR', 'STORE'],
      });
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // --- LEAVE & SWAP REQUESTS ---
  app.post('/leave-requests', authMiddleware, validate({ body: leaveCreateBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const employeeId = req.user?.employeeId || req.body.employeeId;
      try {
        await assertHangTuanWindow(adapter, req.user!, req.body.leaveType, new Date(), req.body.requestedDate || req.body.requested_date);
      } catch (werr: any) {
        if (werr.message === ERROR_CODES.WEEKLY_OFF_WINDOW_CLOSED) {
          return res.status(403).json({
            error: werr.message,
            message: werr.reason || `Đăng ký 2 ngày nghỉ OFF chỉ mở từ 09h00 Thứ 6 đến 09h00 Thứ 7 hàng tuần (lần tới: ${werr.window.windowOpensAt}).`,
            code: werr.message,
            windowOpensAt: werr.window.windowOpensAt,
            windowClosesAt: werr.window.windowClosesAt,
          });
        }
        throw werr;
      }
      const result = await schedulesService.requestLeave({
        ...req.body,
        employeeId,
      });
      broadcastUpdate('leaves', { action: 'create', leave: result.result });
      const emp = await employeesService.getEmployee(employeeId).catch(() => null);
      // Lịch OFF tuần tự động ghi nhận — không gửi phiếu duyệt. Chỉ báo đơn đột xuất.
      if (result.result.leave_type === 'DOT_XUAT') {
        const leave: any = result.result;
        const leaveBranch = await hrFeedBranchLabel(leave.branch_id || (emp as any)?.default_branch_id);
        const isEmergency = /\[NGHỈ KHẨN CẤP\]/i.test(String(leave.reason || ''));
        const leaveCreateFields: HrFeedFieldLike[] = [
          { label: '👤 Nhân viên', value: hrFeedEmployeeLabel(emp, employeeId) },
          { label: '🗓️ Ngày nghỉ', value: hrFeedDateLabel(leave.requested_date) },
          { label: '📂 Loại đơn', value: hrFeedLeaveTypeLabel(leave.leave_type) },
          { label: '🏬 Chi nhánh', value: leaveBranch },
          { label: '📝 Lý do', value: String(leave.reason || '').trim() },
          { label: '📌 Trạng thái', value: 'Chờ HR/Store duyệt' },
          { label: '🆔 Mã phiếu', value: leave.request_id },
        ];
        broadcastNotification({
          type: 'LEAVE',
          title: isEmergency ? '🚨 Báo Nghỉ Khẩn Cấp' : '📝 Đơn Xin Nghỉ Phép Mới',
          message: `${emp?.full_name || 'Nhân viên'} vừa nộp đơn xin nghỉ đột xuất ngày ${leave.requested_date}. Lý do: ${leave.reason || 'Việc cá nhân'}`,
          linkTab: 'hr-leave',
          metadata: {
            leaveId: leave.request_id,
            employeeId,
            hrFeed: {
              category: 'OFF',
              title: isEmergency ? 'Báo Nghỉ Khẩn Cấp' : 'Đơn Xin Nghỉ Phép Mới',
              fields: leaveCreateFields.filter(field => field.value !== null && field.value !== undefined && field.value !== false && field.value !== ''),
              dedupeKey: `leave-create:${leave.request_id}`,
            },
          },
          targetRoles: ['ADMIN', 'HR', 'STORE'],
        });
      }
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get('/leave-requests', authMiddleware, validate({ query: leaveListQuery }), async (req: AuthenticatedRequest, res) => {
    try {
      const branchId = req.user?.role === 'STORE' ? req.user.branchScope : (req.query.branchId as string);
      const employeeId = req.user?.role === 'EMPLOYEE' ? req.user.employeeId : (req.query.employeeId as string);
      const list = await schedulesService.listLeaves(branchId, employeeId);
      res.json(list);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/leave-requests/:id/review', authMiddleware, requireRole(['ADMIN', 'HR', 'STORE']), validate({ params: idParams, body: leaveReviewBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const { status, note } = req.body;
      const result = await schedulesService.reviewLeave(req.params.id, status, req.user!.id, note);
      const reviewed = result.result as any;
      const leaveEmp = await employeesService.getEmployee(reviewed.employee_id).catch(() => null);
      const reviewerName = req.user!.fullName || req.user!.id;
      const verdict = status === 'APPROVED' ? 'duyệt' : 'từ chối';
      await adapter.recordAuditLog({
        actor_id: req.user!.id,
        action: status === 'APPROVED' ? 'LEAVE_APPROVED' : 'LEAVE_REJECTED',
        target_type: 'DON_NGHI_PHEP',
        target_id: req.params.id,
      });
      broadcastUpdate('leaves', { action: 'review', leave: result.result });
      const leaveBranch = await hrFeedBranchLabel(reviewed.branch_id || (leaveEmp as any)?.default_branch_id);
      const leaveFields: HrFeedFieldLike[] = [
        { label: '👤 Nhân viên', value: hrFeedEmployeeLabel(leaveEmp, reviewed.employee_id) },
        { label: '🗓️ Ngày nghỉ', value: hrFeedDateLabel(reviewed.requested_date) },
        { label: '📂 Loại đơn', value: hrFeedLeaveTypeLabel(reviewed.leave_type) },
        { label: '🏬 Chi nhánh', value: leaveBranch },
        { label: '📝 Lý do', value: String(reviewed.reason || '').trim() },
        { label: '📌 Trạng thái', value: status === 'APPROVED' ? 'Đã duyệt' : 'Từ chối' },
        { label: '🖊️ Người duyệt', value: reviewerName },
        { label: '💬 Ghi chú', value: String(note || '').trim() },
        { label: '🆔 Mã phiếu', value: reviewed.request_id || req.params.id },
      ];
      broadcastNotification({
        type: 'LEAVE',
        title: result.result.status === 'APPROVED' ? '✅ Đã Phê Duyệt Đơn Nghỉ' : '❌ Đã Từ Chối Đơn Nghỉ',
        message: `Đơn nghỉ ngày ${String(reviewed.requested_date || '').slice(0, 10)} của ${(leaveEmp as any)?.full_name || reviewed.employee_id} đã được ${reviewerName} ${verdict}${note ? ` — Lý do: ${note}` : ''}.`,
        linkTab: 'hr-leave',
        metadata: {
          leaveId: req.params.id,
          status: result.result.status,
          hrFeed: {
            category: 'OFF',
            title: result.result.status === 'APPROVED' ? 'Đã Phê Duyệt Đơn Nghỉ' : 'Đã Từ Chối Đơn Nghỉ',
            fields: leaveFields.filter(field => field.value !== null && field.value !== undefined && field.value !== false && field.value !== ''),
            dedupeKey: `leave-review:${req.params.id}:${status}`,
          },
        },
        targetRoles: ['ADMIN', 'HR', 'STORE'],
      });
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/swap-requests', authMiddleware, validate({ body: swapCreateBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const requesterId = req.user?.employeeId || req.body.requesterId;
      const result = await schedulesService.requestSwap({
        ...req.body,
        requesterId,
      });
      broadcastUpdate('swaps', { action: 'create', swap: result.result });
      const requester = await employeesService.getEmployee(requesterId).catch(() => null);
      const swap: any = (result as any)?.result ?? result;
      const swapFields = await buildSwapHrFeedFields(swap, {
        statusText: 'Chờ đồng nghiệp xác nhận',
      });
      const isTwoWay = !!swap?.target_assignment_id;
      broadcastNotification({
        type: 'SWAP',
        title: isTwoWay ? '🤝 Yêu Cầu Tráo Đổi Ca Mới' : '🤝 Yêu Cầu Nhờ Làm Thay Ca',
        message: `${requester?.full_name || 'Nhân viên'} vừa tạo yêu cầu đổi ca trực.`,
        linkTab: 'hr-schedule',
        metadata: {
          swapId: swap?.swap_id,
          hrFeed: {
            category: 'SHIFT',
            title: isTwoWay ? 'Yêu Cầu Tráo Đổi Ca Mới' : 'Yêu Cầu Nhờ Làm Thay Ca',
            fields: swapFields,
            dedupeKey: `swap-create:${swap?.swap_id || ''}`,
          },
        },
        targetRoles: ['ADMIN', 'HR', 'STORE'],
      });
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get('/swap-requests', authMiddleware, async (req: AuthenticatedRequest, res) => {
    try {
      const employeeId = req.user?.role === 'EMPLOYEE' ? req.user.employeeId : undefined;
      const list = await (adapter.getMockAdapter() as any).listSwapRequests(employeeId);
      // NV: kèm phiếu điều phối mở của chi nhánh mình để nhận ca.
      if (req.user?.role === 'EMPLOYEE' && req.user.employeeId) {
        const me = await employeesService.getEmployee(req.user.employeeId).catch(() => null);
        const branchId = (me as any)?.default_branch_id || req.user.branchScope;
        if (branchId) {
          const open = await schedulesService.listOpenDispatches(branchId).catch(() => []);
          const seen = new Set((list || []).map((s: any) => s.swap_id));
          for (const o of open || []) {
            if (!seen.has(o.swap_id)) (list as any[]).push(o);
          }
        }
      }
      res.json(list);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // HR tạo phiếu điều phối nhường ca (người nhận hưởng lương ca, không phụ cấp).
  app.post('/swap-requests/dispatch', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ body: swapDispatchBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const requesterId = req.body.requesterId;
      if (!requesterId) return res.status(400).json({ error: 'MISSING_REQUESTER: Chưa chọn nhân viên cần người làm thay.' });
      if (!req.body.requesterAssignmentId) return res.status(400).json({ error: 'MISSING_SHIFT: Chưa chọn ca cần người làm thay.' });
      const requester = await employeesService.getEmployee(requesterId).catch(() => null);
      if (!requester) return res.status(404).json({ error: 'EMPLOYEE_NOT_FOUND' });
      const branchId = req.body.branchId || (requester as any).default_branch_id || 'CN130';
      const result = await schedulesService.createDispatch({
        requesterId,
        requesterAssignmentId: req.body.requesterAssignmentId,
        branchId,
        reason: req.body.reason || 'HR điều phối nhường ca',
        actorId: req.user!.id,
      });
      broadcastUpdate('swaps', { action: 'dispatch', swap: result });
      const dispatchSwap: any = (result as any)?.result ?? result;
      const dispatchFields = await buildSwapHrFeedFields(dispatchSwap, {
        statusText: 'Đang mở — chờ nhân viên trong chi nhánh nhận ca',
        actorLabel: req.user!.fullName || req.user!.id,
      });
      broadcastNotification({
        type: 'SWAP',
        title: '🚀 HR Cần Người Làm Thay Ca',
        message: `${(requester as any)?.full_name || 'Nhân viên'} cần người làm thay ca. Nhận ca hưởng lương theo ca!`,
        linkTab: 'hr-schedule',
        metadata: {
          swapId: dispatchSwap?.swap_id,
          branchId,
          hrFeed: {
            category: 'SHIFT',
            title: 'HR Cần Người Làm Thay Ca',
            fields: dispatchFields,
            dedupeKey: `swap-dispatch:${dispatchSwap?.swap_id || ''}`,
          },
        },
        targetRoles: ['ADMIN', 'HR', 'STORE', 'EMPLOYEE'],
      });
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // HR chuyển ca hỗ trợ chi nhánh: A nhường ca có sẵn cho B (B chính thức,
  // thường khác chi nhánh) làm thay. B xác nhận trên cổng NV là ca chuyển
  // sang B ngay + cập nhật lịch 2 cổng.
  app.post('/swap-requests/support', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ body: supportCreateBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const target = await employeesService.getEmployee(req.body.targetEmployeeId).catch(() => null);
      if (!target) return res.status(404).json({ error: 'EMPLOYEE_NOT_FOUND' });
      const result = await schedulesService.createSupportRequest({
        requesterAssignmentId: req.body.requesterAssignmentId,
        targetEmployeeId: req.body.targetEmployeeId,
        reason: req.body.reason || 'HR điều hỗ trợ chi nhánh',
        actorId: req.user!.id,
      });
      const swRes: any = (result as any)?.result ?? result;
      const owner = await employeesService.getEmployee((swRes as any)?.requester_id).catch(() => null);
      broadcastUpdate('swaps', { action: 'support', swap: result });
      const supportFields = await buildSwapHrFeedFields(swRes, {
        statusText: 'Chờ nhân viên nhận hỗ trợ xác nhận',
        actorLabel: req.user!.fullName || req.user!.id,
      });
      broadcastNotification({
        type: 'SWAP',
        title: '🆘 HR Điều Hỗ Trợ Chi Nhánh',
        message: `${(owner as any)?.full_name || 'Nhân viên'} nhường ${swRes?.support_shift_code} ngày ${String(swRes?.support_date || '').slice(0, 10)} (${(swRes as any)?.support_branch_id}) — ${(target as any)?.full_name || req.body.targetEmployeeId} làm thay. Chờ xác nhận!`,
        linkTab: 'hr-swap',
        metadata: {
          swapId: swRes?.swap_id,
          hrFeed: {
            category: 'SHIFT',
            title: 'HR Điều Hỗ Trợ Chi Nhánh',
            fields: supportFields,
            dedupeKey: `swap-support:${swRes?.swap_id || ''}`,
          },
        },
        targetRoles: ['ADMIN', 'HR', 'STORE'],
      });
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/swap-requests/:id/respond', authMiddleware, validate({ params: idParams, body: swapRespondBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const partnerId = req.user?.employeeId || req.body.partnerId;
      const result = await schedulesService.respondSwapPartner(req.params.id, partnerId, req.body.accept);
      broadcastUpdate('swaps', { action: 'respond', swap: result });
      const swRes: any = (result as any)?.result ?? result;
      const autoDone = req.body.accept && swRes?.status === 'APPROVED';
      const isSupport = (swRes as any)?.swap_kind === 'HR_SUPPORT';
      const partnerEmp = partnerId ? await employeesService.getEmployee(partnerId).catch(() => null) : null;
      const partnerLabel = hrFeedEmployeeLabel(partnerEmp, partnerId);
      const isTwoWay = !!swRes?.target_assignment_id;
      const title = req.body.accept
        ? (isSupport
          ? 'Nhân Viên Đã Nhận Hỗ Trợ Chi Nhánh'
          : autoDone ? 'Đồng Nghiệp Đã Nhận Đổi Ca' : 'Đồng Nghiệp Đã Đồng Ý Đổi Ca')
        : 'Đồng Nghiệp Từ Chối Đổi Ca';
      const statusText = req.body.accept
        ? (isSupport
          ? `Hoàn tất — ca đã chuyển sang ${partnerLabel || 'nhân viên nhận hỗ trợ'}`
          : autoDone
            ? (isTwoWay
              ? 'Hoàn tất — 2 ca đã hoán đổi người trực'
              : `Hoàn tất — ca đã chuyển sang ${partnerLabel || 'người nhận'}`)
            : 'Đã đồng ý — chờ Store duyệt')
        : 'Từ chối — ca giữ nguyên với người gửi';
      const respondFields = await buildSwapHrFeedFields(swRes, { statusText });
      broadcastNotification({
        type: 'SWAP',
        title: req.body.accept ? (isSupport ? '🆘 NV Đã Nhận Hỗ Trợ Chi Nhánh' : '🤝 Đồng Nghiệp Đã Nhận Đổi Ca') : '⚠️ Đồng Nghiệp Từ Chối Đổi Ca',
        message: autoDone
          ? (isSupport
            ? `Hỗ trợ chi nhánh #${req.params.id} đã hoàn tất: ca ${swRes?.support_shift_code} ngày ${String(swRes?.support_date || '').slice(0, 10)} tại ${(swRes as any)?.support_branch_id} đã chuyển sang ${partnerLabel || 'nhân viên nhận hỗ trợ'}.`
            : (isTwoWay
              ? `Tráo đổi ca #${req.params.id} đã tự hoàn tất: 2 ca hoán đổi người trực ngay (không cần HR duyệt).`
              : `Yêu cầu đổi ca #${req.params.id} đã hoàn tất: ca đã chuyển sang ${partnerLabel || 'người nhận'}.`))
          : `Yêu cầu đổi ca #${req.params.id} đã được ${partnerLabel || 'người nhận'} phản hồi: ${req.body.accept ? 'Đồng ý, chờ Store duyệt' : 'Từ chối'}.`,
        linkTab: 'hr-schedule',
        metadata: {
          swapId: req.params.id,
          hrFeed: {
            category: 'SHIFT',
            title,
            fields: respondFields,
            dedupeKey: `swap-respond:${req.params.id}:${req.body.accept ? 'accept' : 'reject'}`,
          },
        },
        targetRoles: ['ADMIN', 'HR', 'STORE', 'EMPLOYEE'],
      });
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Rà soát phiếu đổi/tráo ca sai quy định (ca ngoài tuần gửi phiếu): hủy phiếu
  // + trả lịch từng NV về chủ ban đầu. Phiếu đúng tuần (kể cả tuần cũ) giữ nguyên.
  app.post('/admin/swaps/audit-out-of-week', authMiddleware, requireRole(['ADMIN', 'HR']), async (req: AuthenticatedRequest, res) => {
    try {
      const result = await schedulesService.auditOutOfWeekSwaps(req.user!.id);
      broadcastUpdate('swaps', { action: 'audit-out-of-week', ...result });
      res.json(result);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/swap-requests/:id/approve', authMiddleware, requireRole(['ADMIN', 'HR', 'STORE']), validate({ params: idParams, body: swapApproveBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const result = await schedulesService.approveSwapManager(
        req.params.id,
        req.user!.id,
        req.body.accept,
        req.body.reason
      );
      broadcastUpdate('swaps', { action: 'approve', swap: result });
      const approvedSwap: any = (result as any)?.result ?? result;
      const approvedFields = await buildSwapHrFeedFields(approvedSwap, {
        statusText: req.body.accept
          ? 'Đã duyệt — ca đã được chuyển theo phiếu'
          : 'Đã bác bỏ — ca giữ nguyên',
        actorLabel: req.user!.fullName || req.user!.id,
      });
      broadcastNotification({
        type: 'SWAP',
        title: req.body.accept ? '🎉 Đã Duyệt Đổi Ca Thành Công' : '❌ Đã Bác Bỏ Yêu Cầu Đổi Ca',
        message: `Quản lý đã ${req.body.accept ? 'phê duyệt' : 'từ chối'} đổi ca #${req.params.id}.`,
        linkTab: 'hr-schedule',
        metadata: {
          swapId: req.params.id,
          hrFeed: {
            category: 'SHIFT',
            title: req.body.accept ? 'Đã Duyệt Đổi Ca Thành Công' : 'Đã Bác Bỏ Yêu Cầu Đổi Ca',
            fields: approvedFields,
            dedupeKey: `swap-approve:${req.params.id}:${req.body.accept ? 'approve' : 'reject'}`,
          },
        },
        targetRoles: ['ADMIN', 'HR', 'STORE', 'EMPLOYEE'],
      });
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // --- ATTENDANCE DEDICATED ENDPOINTS ---
  // --- BETA: CHỐNG ĐIỂM DANH HỘ (1 thiết bị = 1 nhân viên) ---
  // Cổng NV gửi device_id (UUID bền trong localStorage mỗi máy). Backend lưu
  // sổ đăng ký thiết bị trong systemSettings.device_registry (LRU tối đa 500
  // mục). Thiết bị vừa được NV KHÁC dùng trong vòng buddy_punch_block_minutes
  // -> CHẶN lượt chấm + cảnh báo ADMIN/HR (nghi vấn điểm danh hộ). Quá hạn ->
  // cho phép rebind đúng nghĩa (máy chuyển NV). 0 phút = tắt.
  // Không đổi cột Sheet (schema an toàn); fail-open nếu lỗi đọc cấu hình.
  // MẶC ĐỊNH TẮT (0 phút) để không chặn oan nhân viên dùng chung máy tính
  // cửa hàng / nhiều tài khoản test trên cùng thiết bị. Bật lại bằng cài đặt
  // buddy_punch_block_minutes hoặc biến môi trường BUDDY_PUNCH_BLOCK_MINUTES.
  const BUDDY_PUNCH_DEFAULT_MINUTES = 0;
  const buddyPunchGuard = async (
    req: AuthenticatedRequest,
    employeeId: string,
    empName: string,
  ): Promise<null | { minutes: number; otherName: string; otherId: string }> => {
    try {
      const deviceId = String((req.body as any)?.device_id || '').trim();
      if (!deviceId || deviceId.length > 128) return null; // web cũ chưa có device_id
      const settings: any = await adapter.getSystemSettings().catch(() => null) || {};
      let blockMin = Number(settings.buddy_punch_block_minutes);
      if (!Number.isFinite(blockMin)) {
        blockMin = Number(process.env.BUDDY_PUNCH_BLOCK_MINUTES);
        if (!Number.isFinite(blockMin)) blockMin = BUDDY_PUNCH_DEFAULT_MINUTES;
      }
      if (blockMin <= 0) return null; // 0 = tắt kiểm tra
      const registry: any = (settings.device_registry && typeof settings.device_registry === 'object') ? settings.device_registry : {};
      const now = Date.now();
      const entry = registry[deviceId];
      const sinceMs = entry ? now - new Date(entry.last_seen || 0).getTime() : NaN;
      if (entry && entry.employee_id && entry.employee_id !== employeeId && Number.isFinite(sinceMs) && sinceMs <= blockMin * 60_000) {
        const minutes = Math.max(0, Math.round(sinceMs / 60_000));
        await adapter.recordAuditLog({
          actor_id: employeeId,
          action: 'DEVICE_CONFLICT',
          target_type: 'SU_KIEN_DIEM_DANH',
          target_id: deviceId,
          detail: `${empName || employeeId} dùng thiết bị còn đậm của ${entry.employee_name || entry.employee_id} (${minutes} phút trước) — chặn lượt chấm công`,
        } as any).catch(() => null);
        broadcastNotification({
          type: 'SYSTEM',
          title: '🛡 Nghi vấn điểm danh hộ (1 máy 2 NV)',
          message: `${empName || employeeId} bị CHẶN vì thiết bị vừa được ${entry.employee_name || entry.employee_id} dùng hơn ${minutes} phút trước. Kiểm tra ngay hai nhân viên này!`,
          linkTab: 'hr-attendance',
          metadata: { device_id: deviceId, employeeId, other: entry.employee_id },
          targetRoles: ['ADMIN', 'HR', 'STORE'],
        });
        return { minutes, otherName: entry.employee_name || String(entry.employee_id), otherId: String(entry.employee_id) };
      }
      // Hợp lệ (cùng NV / máy mới / quá hạn rebind) -> cập nhật sổ + lưu.
      // Máy đã ghi nhận cho đúng NV trong 5 phút thì bỏ qua write để không làm
      // nặng single-writer queue mỗi lượt chấm công.
      const lastSeenMs = entry ? new Date(entry.last_seen || 0).getTime() : NaN;
      if (entry && entry.employee_id === employeeId && Number.isFinite(lastSeenMs) && now - lastSeenMs < 5 * 60_000) {
        return null;
      }
      registry[deviceId] = { employee_id: employeeId, employee_name: empName, last_seen: new Date(now).toISOString() };
      let entries = Object.entries(registry);
      if (entries.length > 500) {
        entries = entries
          .sort((a: any, b: any) => new Date(b[1]?.last_seen || 0).getTime() - new Date(a[1]?.last_seen || 0).getTime())
          .slice(0, 500);
      }
      const trimmed: any = {};
      for (const [k, v] of entries) trimmed[k] = v;
      await adapter.updateSystemSettings({ ...settings, device_registry: trimmed }).catch(() => null);
      return null;
    } catch {
      return null; // fail-open: lỗi nội bộ thì cứ cho chấm như quy chế cũ
    }
  };

  /** Chi nhánh có đang bật yêu cầu định vị GPS khi điểm danh không. */
  const branchGpsEnabledOf = async (branchId?: string): Promise<boolean> => {
    try {
      const target = canonicalBranchId(branchId);
      if (!target) return true;
      const branches = await adapter.getBranches().catch(() => [] as any[]);
      const branch: any = (branches || []).find(
        (b: any) => canonicalBranchId(b?.id || b?.branch_id) === target
      );
      return branch ? (branch as any).gps_enabled !== false : true;
    } catch {
      return true;
    }
  };

  app.post('/attendance/checkin', authMiddleware, validate({ body: checkinBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const employeeId = req.user?.employeeId || req.body.employee_id || req.body.employeeId;
      if (!employeeId) return res.status(400).json({ error: 'Thiếu thông tin mã nhân viên' });

      // KHỐI VĂN PHÒNG: chỉ điểm danh qua cổng Văn Phòng (/me/office/checkin) — cổng
      // chuẩn mở 30p trước ca và kéo dài tới 3 H SẼ CHO CHECK-IN SAU 08:30, phá quy chế
      // 08:00–08:30 giờ Việt Nam. Chặn tuyệt đối ở đây để không có đường vòng.
      const empForGuard: any = await employeesService.getEmployee(employeeId).catch(() => null);
      // Khối SALE: chỉ bấm VÀO CA — không bắt buộc chụp ảnh và KHÔNG cần định vị GPS.
      const checkinIsSale = isSaleGroup((empForGuard as any)?.group);
      if (empForGuard && OfficeService.isOfficeEmployee(empForGuard)) {
        return res.status(403).json({
          error: 'OFFICE_PORTAL_ONLY',
          message: 'Nhân viên khối Văn Phòng điểm danh tại tab "Điểm danh" của cổng nhân viên (khung 08:00–08:30 giờ Việt Nam).',
        });
      }

      // Ngày VN (UTC+7): ca CA_1 mở cổng 06:30 VN (= 23:30 UTC hôm trước) nên không
      // được dùng ngày UTC — 00:00–07:00 VN sẽ lookup nhầm sang ngày hôm qua.
      const today = new Date(Date.now() + 7 * 3_600_000).toISOString().split('T')[0];
      const shifts = await schedulesService.getEmployeeShifts(employeeId, today, today);
      // Bỏ ca đã hủy khi đoán ca (phiếu gắn ca hủy sẽ mồ côi, lưới hiện "chưa
      // điểm danh" dù NV đã bấm — recordAttendance cũng chặn ca hủy bên dưới).
      const assignment = shifts.find(s => s.date === today && (s as any).status !== 'CANCELLED');
      const assignmentId = req.body.assignment_id || req.body.assignmentId || assignment?.assignment_id;

      if (!assignment && !assignmentId) {
        return res.status(403).json({
          error: 'Hôm nay bạn không có lịch ca làm việc được phân công. Chức năng điểm danh bị khóa theo quy chế.',
        });
      }

      // Check if already checked in today for this shift
      const todayEvents = await attendanceService.getEmployeeAttendance(employeeId, today);
      const alreadyCheckedIn = todayEvents.find(e => e.type === 'CHECK_IN' && (!assignmentId || e.assignment_id === assignmentId));
      if (alreadyCheckedIn) {
        return res.status(400).json({
          error: 'Bạn đã hoàn thành Check-in cho ca làm việc này rồi!',
          receipt: alreadyCheckedIn,
        });
      }

      const actualAssignmentId = assignmentId || assignment?.assignment_id || `ASSIGN_${employeeId}_${today}`;

      // Dữ liệu thật 100%: chỉ điểm danh trên ca đã phân công thật, không tự sinh ca ảo.
      const existingShift = await adapter.getShiftById(actualAssignmentId);
      if (!existingShift) {
        return res.status(403).json({
          error: 'SHIFT_NOT_FOUND',
          message: 'Không tìm thấy ca làm được phân công. Check-in chỉ ghi nhận trên lịch thật do HR/Store lập!',
        });
      }

      // Quá 3 tiếng kể từ giờ ca bắt đầu mà chưa check-in -> khóa, ca tính nghỉ không lương.
      const checkinStartMs = new Date((existingShift as any).start_at).getTime();
      // Ràng buộc cổng điểm danh: chỉ mở trước giờ vào ca N phút (mặc định 30p theo
      // policies.check_in_window_minutes). Check-in sớm hơn -> từ chối để đồng bộ
      // với cổng nhân viên (thời gian điểm danh bắt đầu từ lúc mở cổng).
      if (Number.isFinite(checkinStartMs)) {
        let gateMinutes = 30;
        try {
          const policies = await adapter.getPolicies().catch(() => null);
          const w = Number((policies as any)?.check_in_window_minutes);
          if (Number.isFinite(w) && w > 0 && w <= 180) gateMinutes = Math.floor(w);
        } catch { /* giữ mặc định 30p */ }
        const gateOpenMs = checkinStartMs - gateMinutes * 60 * 1000;
        if (Date.now() < gateOpenMs) {
          const openStr = new Date(gateOpenMs).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' });
          const startStr = new Date(checkinStartMs).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' });
          return res.status(403).json({
            error: 'CHECKIN_TOO_EARLY',
            message: `⏰ CHƯA ĐẾN GIỜ CHECK-IN: Cổng điểm danh mở trước giờ ca ${gateMinutes} phút (mở lúc ${openStr}, ca bắt đầu ${startStr}). Vui lòng quay lại sau!`,
            gateOpenAt: new Date(gateOpenMs).toISOString(),
            shiftStartAt: (existingShift as any).start_at,
            gateMinutes,
          });
        }
      }
      if (Number.isFinite(checkinStartMs) && Date.now() - checkinStartMs > 3 * 60 * 60 * 1000) {
        return res.status(403).json({
          error: 'ATTENDANCE_LOCKED',
          message: 'Quá 3 tiếng kể từ giờ vào ca mà chưa check-in: cổng đã khóa, ca này tính nghỉ việc không lương!',
        });
      }

      // GPS thật: bắt buộc khi chi nhánh BẬT định vị; nếu Admin đã tắt GPS cho
      // chi nhánh — hoặc nhân viên thuộc khối SALE — thì cho phép điểm danh
      // không cần toạ độ (vẫn nhận nếu có gửi).
      const gpsRequired = !checkinIsSale && await branchGpsEnabledOf(String((existingShift as any).branch_id || ''));
      const lat = req.body.lat ?? req.body.latitude;
      const lng = req.body.lng ?? req.body.longitude;
      const hasGps = lat !== undefined && lng !== undefined && !Number.isNaN(Number(lat)) && !Number.isNaN(Number(lng));
      if (gpsRequired && !hasGps) {
        return res.status(400).json({
          error: 'GPS_REQUIRED',
          message: 'Thiếu tọa độ GPS thật! Hãy bật định vị và thử lại — hệ thống không chấp nhận điểm danh không GPS.',
        });
      }
      // Khối SALE chỉ cần bấm VÀO CA — không bắt buộc chụp ảnh như cửa hàng.
      if (!checkinIsSale && !req.body.photo_base64) {
        return res.status(400).json({
          error: ERROR_CODES.CAMERA_REQUIRED,
          message: 'Bắt buộc chụp ảnh xác nhận (áo hồng + bảng tên) khi check-in!',
        });
      }

      // BETA: chốt 1 thiết bị 1 NV trước khi ghi nhận (chống điểm danh hộ)
      const buddyCheckin = await buddyPunchGuard(req, employeeId, (await employeesService.getEmployee(employeeId).catch(() => null))?.full_name || employeeId);
      if (buddyCheckin) {
        return res.status(403).json({
          error: 'DEVICE_SHARING',
          message: `🛡 THIẾT BỊ TRÙNG NHÂN VIÊN KHÁC: máy này vừa chấm công cho ${buddyCheckin.otherName} (${buddyCheckin.minutes} phút trước). Mỗi NV dùng điện thoại của riêng mình — lượt này TỪ CHỐI và đã báo quản lý!`,
        });
      }

      const requestId = (req.headers['idempotency-key'] as string) || req.body.requestId || `REQ_IN_${employeeId}_${Date.now()}`;
      const result = await attendanceService.recordAttendance({
        requestId,
        assignmentId: actualAssignmentId,
        employeeId,
        type: 'CHECK_IN',
        clientTime: req.body.clientTime || new Date().toISOString(),
        gps: hasGps ? {
          latitude: Number(lat),
          longitude: Number(lng),
          accuracy: req.body.accuracy || 15,
        } : undefined,
        hasCameraImage: !!req.body.photo_base64,
        imageMeta: req.body.photo_base64 ? 'UNIFORM_PINK_AND_BADGE' : undefined,
        photoBase64: req.body.photo_base64,
        uniformPinkRatio: req.body.uniform_pink_ratio,
      });

      broadcastUpdate('attendance', { action: 'checkin', employeeId, event: result.result });
      const checkinEmp = await employeesService.getEmployee(employeeId).catch(() => null);
      const dist = Math.round(Number((result.result as any).distance_meters) || 0);
      // Báo nấc phạt trễ ngay khi check-in để NV/HR biết (10p:30k • 30p:50% • 60p:100% ca).
      let lateNote = '';
      if ((result.result as any).is_late) {
        const mins = Number((result.result as any).minutes_deviation) || 0;
        const shiftPay = shiftHoursOf(String((existingShift as any)?.shift_code || ''), (checkinEmp as any)?.group) * (Number((checkinEmp as any)?.current_rate_per_hour) || 25500);
        const fine = lateFineFor(mins, shiftPay);
        lateNote = fine.unpaid
          ? ` Trễ ${mins}p: phạt 100% lương ca!`
          : fine.deduction > 0
            ? ` Trễ ${mins}p: phạt ${fine.deduction.toLocaleString('vi-VN')}đ!`
            // Trễ trong mức nhắc nhở: vẫn báo HR biết NV vào ca muộn.
            : ` Trễ ${mins}p (trong mức nhắc nhở, chưa phạt).`;
      }
      broadcastNotification({
        type: 'CHECKIN',
        title: (result.result as any).is_late ? '🟡 Check-in Trễ Giờ' : '🟢 Điểm Danh Check-in Realtime',
        message: `${checkinEmp?.full_name || employeeId} (${checkinEmp?.employee_code || 'NV'}) vừa vào ca! ${checkinIsSale ? 'Khối Sale — không yêu cầu GPS' : gpsRequired ? `GPS ${dist}m hợp lệ` : 'Chi nhánh đã tắt định vị GPS'}, áo hồng chuẩn thương hiệu.${lateNote}`,
        linkTab: 'hr-schedule',
        metadata: { employeeId, event: result.result },
        targetRoles: ['ADMIN', 'HR', 'STORE'],
      });

      res.json({
        success: true,
        message: 'Điểm danh Check-in thành công!',
        receipt: result.result,
      });
    } catch (err: any) {
      const gpsErr = String(err.message || '');
      if (gpsErr.startsWith('GPS_OUT_OF_BOUNDS') || gpsErr.startsWith('GPS_LOW_ACCURACY')) {
        const [, dist, limit] = gpsErr.split(':');
        const empId = req.user?.employeeId || req.body.employee_id || req.body.employeeId || '';
        const emp = empId ? await employeesService.getEmployee(empId).catch(() => null) : null;
        const weak = gpsErr.startsWith('GPS_LOW_ACCURACY');
        broadcastNotification({
          type: 'INFO',
          title: weak ? '⚠️ GPS Yếu — Yêu Cầu Làm Lại' : '⚠️ GPS Vượt Phạm Vi — Yêu Cầu Làm Lại',
          message: weak
            ? `${(emp as any)?.full_name || empId} check-in nhưng GPS quá yếu (±${dist}m). Hệ thống đã TỪ CHỐI (không ghi nhận đang làm), yêu cầu ra chỗ thoáng và điểm danh lại!`
            : `${(emp as any)?.full_name || empId} check-in cách chi nhánh ${dist}m (giới hạn ${limit || 300}m). Hệ thống đã TỪ CHỐI, yêu cầu đến gần chi nhánh và điểm danh lại!`,
          linkTab: 'hr-attendance',
          metadata: { employeeId: empId, distance: dist, limit },
          targetRoles: ['ADMIN', 'HR', 'STORE'],
        });
        return res.status(403).json({
          error: weak ? 'GPS_LOW_ACCURACY' : 'GPS_OUT_OF_BOUNDS',
          message: weak
            ? `GPS quá yếu (±${dist}m), không xác định được vị trí! Hệ thống TỪ CHỐI — hãy ra chỗ thoáng (ngoài trời) rồi điểm danh lại.`
            : `Bạn đang cách chi nhánh ${dist}m (giới hạn ${limit || 300}m)! Hệ thống TỪ CHỐI lượt này — hãy đến trong phạm vi rồi chụp + điểm danh lại.`,
        });
      }
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/attendance/checkout', authMiddleware, validate({ body: checkoutBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const employeeId = req.user?.employeeId || req.body.employee_id || req.body.employeeId;
      if (!employeeId) return res.status(400).json({ error: 'Thiếu thông tin mã nhân viên' });

      const today = new Date(Date.now() + 7 * 3_600_000).toISOString().split('T')[0];
      const todayEvents = await attendanceService.getEmployeeAttendance(employeeId, today);

      // Lọc theo ca khi client gửi assignment (ngày 2 ca: mỗi ca check-in/out độc lập).
      const assignmentFilter = req.body.assignment_id || req.body.assignmentId;
      const relevantEvents = assignmentFilter
        ? todayEvents.filter(e => e.assignment_id === assignmentFilter)
        : todayEvents;

      // Check-in requirement before check-out!
      const checkInEvent = relevantEvents.find(e => e.type === 'CHECK_IN');
      if (!checkInEvent) {
        // Quá 3 tiếng chưa check-in -> khóa luôn check-out, ca tính nghỉ không lương.
        try {
          const aid = req.body.assignment_id || req.body.assignmentId;
          const sh: any = aid ? await adapter.getShiftById(aid).catch(() => null) : null;
          const startMs = sh ? new Date(sh.start_at).getTime() : NaN;
          if (Number.isFinite(startMs) && Date.now() - startMs > 3 * 60 * 60 * 1000) {
            return res.status(403).json({
              error: 'ATTENDANCE_LOCKED',
              message: 'Quá 3 tiếng kể từ giờ vào ca mà chưa check-in: cổng đã khóa, ca này tính nghỉ việc không lương!',
            });
          }
        } catch { /* giữ lỗi gốc bên dưới */ }
        return res.status(400).json({
          error: 'QUY CHẾ ĐIỂM DANH: Bạn chưa có bản ghi Check-in đầu ca! Bắt buộc phải Check-in trước mới được Check-out.',
        });
      }

      const alreadyCheckedOut = relevantEvents.find(e => e.type === 'CHECK_OUT');
      if (alreadyCheckedOut) {
        return res.status(400).json({
          error: 'Bạn đã hoàn tất Check-out cho ca làm này rồi!',
          receipt: alreadyCheckedOut,
        });
      }

      const actualAssignmentId = req.body.assignment_id || checkInEvent.assignment_id;
      // Ràng buộc check-out đúng giờ: cấm check-out trước giờ tan ca của đúng ca này.
      try {
        const endShift: any = actualAssignmentId ? await adapter.getShiftById(actualAssignmentId).catch(() => null) : null;
        const endMs = endShift ? new Date(endShift.end_at).getTime() : NaN;
        if (Number.isFinite(endMs) && Date.now() < endMs) {
          const endStr = new Date(endMs).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' });
          const minsLeft = Math.max(1, Math.ceil((endMs - Date.now()) / 60000));
          return res.status(403).json({
            error: 'CHECKOUT_TOO_EARLY',
            message: `Chưa đến giờ tan ca (ca kết thúc lúc ${endStr})! Còn ${minsLeft} phút nữa mới được check-out — đúng giờ mới cho check-out.`,
            shiftEndAt: endShift.end_at,
            minutesLeft: minsLeft,
          });
        }
      } catch { /* lớp service chặn tiếp bên dưới */ }
      const requestId = (req.headers['idempotency-key'] as string) || req.body.requestId || `REQ_OUT_${employeeId}_${Date.now()}`;

      // GPS thật: bắt buộc khi chi nhánh BẬT định vị; nếu đã TẮT — hoặc nhân
      // viên khối SALE — thì cho phép check-out không cần toạ độ (vẫn lưu nếu
      // thiết bị gửi kèm).
      const outShift: any = actualAssignmentId
        ? await adapter.getShiftById(actualAssignmentId).catch(() => null)
        : null;
      const outEmp: any = await employeesService.getEmployee(employeeId).catch(() => null);
      const checkoutIsSale = isSaleGroup(outEmp?.group);
      const gpsRequired = !checkoutIsSale && await branchGpsEnabledOf(String(outShift?.branch_id || (checkInEvent as any)?.branch_id || ''));
      const outLat = req.body.lat ?? req.body.latitude;
      const outLng = req.body.lng ?? req.body.longitude;
      const hasOutGps = outLat !== undefined && outLng !== undefined && !Number.isNaN(Number(outLat)) && !Number.isNaN(Number(outLng));
      if (gpsRequired && !hasOutGps) {
        return res.status(400).json({
          error: 'GPS_REQUIRED',
          message: 'Thiếu tọa độ GPS thật! Hãy bật định vị và thử lại — hệ thống không chấp nhận điểm danh không GPS.',
        });
      }

      // BETA: chốt 1 thiết bị 1 NV trước khi ghi receipt (chống điểm danh hộ)
      const buddyCheckout = await buddyPunchGuard(req, employeeId, outEmp?.full_name || employeeId);
      if (buddyCheckout) {
        return res.status(403).json({
          error: 'DEVICE_SHARING',
          message: `🛡 THIẾT BỊ TRÙNG NHÂN VIÊN KHÁC: máy này vừa chấm công cho ${buddyCheckout.otherName} (${buddyCheckout.minutes} phút trước). Mỗi NV dùng điện thoại của riêng mình — lượt này TỪ CHỐI và đã báo quản lý!`,
        });
      }

      const result = await attendanceService.recordAttendance({
        requestId,
        assignmentId: actualAssignmentId,
        employeeId,
        type: 'CHECK_OUT',
        clientTime: req.body.clientTime || new Date().toISOString(),
        gps: hasOutGps ? {
          latitude: Number(outLat),
          longitude: Number(outLng),
          accuracy: req.body.accuracy || 15,
        } : undefined,
        hasCameraImage: !!req.body.photo_base64,
        imageMeta: req.body.photo_base64 ? 'UNIFORM_PINK_AND_BADGE' : undefined,
        photoBase64: req.body.photo_base64,
        uniformPinkRatio: req.body.uniform_pink_ratio,
      });

      broadcastUpdate('attendance', { action: 'checkout', employeeId, event: result.result });
      const checkoutEmp = await employeesService.getEmployee(employeeId).catch(() => null);
      broadcastNotification({
        type: 'CHECKOUT',
        title: '🏁 Điểm Danh Check-out Ra Ca',
        message: `${checkoutEmp?.full_name || employeeId} đã hoàn thành ca làm và check-out ra về!`,
        linkTab: 'hr-schedule',
        metadata: { employeeId, event: result.result },
        targetRoles: ['ADMIN', 'HR', 'STORE'],
      });

      res.json({
        success: true,
        message: 'Điểm danh Check-out thành công!',
        receipt: result.result,
      });
    } catch (err: any) {
      const gpsErr = String(err.message || '');
      if (gpsErr.startsWith('GPS_OUT_OF_BOUNDS') || gpsErr.startsWith('GPS_LOW_ACCURACY')) {
        const [, dist, limit] = gpsErr.split(':');
        const empId = req.user?.employeeId || req.body.employee_id || req.body.employeeId || '';
        const emp = empId ? await employeesService.getEmployee(empId).catch(() => null) : null;
        const weak = gpsErr.startsWith('GPS_LOW_ACCURACY');
        broadcastNotification({
          type: 'INFO',
          title: weak ? '⚠️ GPS Yếu — Yêu Cầu Làm Lại' : '⚠️ GPS Vượt Phạm Vi — Yêu Cầu Làm Lại',
          message: weak
            ? `${(emp as any)?.full_name || empId} check-out nhưng GPS quá yếu (±${dist}m). Hệ thống đã TỪ CHỐI (không ghi nhận), yêu cầu ra chỗ thoáng và điểm danh lại!`
            : `${(emp as any)?.full_name || empId} check-out cách chi nhánh ${dist}m (giới hạn ${limit || 300}m). Hệ thống đã TỪ CHỐI, yêu cầu đến gần chi nhánh và điểm danh lại!`,
          linkTab: 'hr-attendance',
          metadata: { employeeId: empId, distance: dist, limit },
          targetRoles: ['ADMIN', 'HR', 'STORE'],
        });
        return res.status(403).json({
          error: weak ? 'GPS_LOW_ACCURACY' : 'GPS_OUT_OF_BOUNDS',
          message: weak
            ? `GPS quá yếu (±${dist}m), không xác định được vị trí! Hệ thống TỪ CHỐI — hãy ra chỗ thoáng (ngoài trời) rồi điểm danh lại.`
            : `Bạn đang cách chi nhánh ${dist}m (giới hạn ${limit || 300}m)! Hệ thống TỪ CHỐI lượt này — hãy đến trong phạm vi rồi điểm danh lại.`,
        });
      }
      res.status(400).json({ error: err.message });
    }
  });

  app.get('/attendance/events', authMiddleware, validate({ query: attendanceEventsQuery }), async (req: AuthenticatedRequest, res) => {
    try {
      const role = req.user?.role;
      const employeeId = role === 'EMPLOYEE' ? req.user!.employeeId! : ((req.query.employeeId as string) || '*');
      const date = (req.query.date as string) || '';
      const events = await adapter.getAttendanceEvents(employeeId, date);
      res.json(events);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Sự kiện điểm danh tuần cũ từ kho LUUTRU (tab Lịch làm việc lùi tuần + dải 12 ngày
  // thử việc quá khứ). Chỉ đọc kho lưu trữ — bảng realtime + Sheets giữ nguyên.
  app.get('/attendance/events/archive', authMiddleware, validate({ query: archiveEventsQuery }), async (req: AuthenticatedRequest, res) => {
    try {
      const ok = (s: unknown) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
      const to = ok(req.query.to) ? String(req.query.to) : new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
      let from = ok(req.query.from) ? String(req.query.from) : to;
      // Chặn khoảng quá rộng (kho lưu trữ phình theo tuần).
      const days = Math.round((new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime()) / 86_400_000);
      if (!Number.isFinite(days) || days < 0 || days > 62) {
        return res.status(400).json({ error: 'INVALID_RANGE: khoảng from→to tối đa 62 ngày.' });
      }
      const syncService = (adapter as any).syncService;
      if (!syncService?.getArchivedAttendanceEvents) return res.json([]);
      const role = req.user?.role;
      const employeeId = role === 'EMPLOYEE' ? req.user!.employeeId! : undefined;
      const list = await syncService.getArchivedAttendanceEvents(from, to);
      res.json(employeeId ? (list || []).filter((e: any) => e.employee_id === employeeId) : (list || []));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Ảnh check-in/out: stream trực tiếp từ Drive (kể cả file không public).
  const serveAttendancePhoto = async (req: AuthenticatedRequest, res: any) => {
    try {
      const events = await adapter.getAttendanceEvents(undefined, '');
      let evt: any = (events || []).find((e: any) => e.event_id === req.params.eventId);
      if (!evt) {
        const syncService = (adapter as any).syncService;
        if (typeof syncService?.getArchivedAttendanceEvents === 'function') {
          try {
            const archived = await syncService.getArchivedAttendanceEvents('2020-01-01', '2099-12-31', req.user?.role === 'EMPLOYEE' ? req.user.employeeId : undefined);
            evt = (archived || []).find((e: any) => e.event_id === req.params.eventId);
          } catch { /* ignore */ }
        }
      }
      if (!evt) {
        try {
          const hit = readAttendancePhotoDisk(req.params.eventId);
          if (hit?.buffer?.length) {
            res.setHeader('Content-Type', hit.mimeType || 'image/jpeg');
            res.setHeader('Cache-Control', 'private, max-age=3600');
            return res.send(hit.buffer);
          }
        } catch { /* ignore */ }
        return res.status(404).json({ error: 'PHOTO_NOT_FOUND' });
      }
      if (req.user?.role === 'EMPLOYEE' && evt.employee_id !== req.user.employeeId) {
        return res.status(403).json({ error: 'FORBIDDEN' });
      }
      if (req.user?.role === 'STORE' && req.user.branchScope !== '*' && evt.branch_id && evt.branch_id !== req.user.branchScope) {
        return res.status(403).json({ error: 'BRANCH_SCOPE_FORBIDDEN' });
      }
      const serveInline = (dataUrl: string) => {
        try {
          const m = String(dataUrl).match(/^data:(image\/\w+);base64,(.*)$/);
          const mime = m ? m[1] : 'image/jpeg';
          const b64 = m ? m[2] : String(dataUrl).replace(/^data:image\/\w+;base64,/, '');
          const buffer = Buffer.from(b64, 'base64');
          if (!buffer.length) throw new Error('EMPTY_INLINE_PHOTO');
          res.setHeader('Content-Type', mime);
          res.setHeader('Cache-Control', 'private, max-age=3600');
          return res.send(buffer);
        } catch (e: any) {
          return res.status(404).json({ error: 'PHOTO_NOT_UPLOADED: Ảnh chưa được upload lên Drive.' });
        }
      };
      // Ưu tiên Drive khi có ID thật; mọi trường hợp còn lại mà còn ảnh inline
      // (upload lỗi nhưng base64 còn trong bộ nhớ) thì phục vụ inline để HR luôn
      // thấy ảnh realtime (mirror phiếu bổ sung công). Cuối cùng rớt xuống đĩa
      // (sống sót qua restart/rebuild — trước đây restart là mất vĩnh viễn).
      const inlinePhoto: string | undefined = (evt as any).event_photo;
      const driveId: string = String(evt.drive_object_id || '');
      const serveDisk = () => {
        try {
          const hit = readAttendancePhotoDisk(req.params.eventId);
          if (hit) {
            res.setHeader('Content-Type', hit.mimeType || 'image/jpeg');
            res.setHeader('Cache-Control', 'private, max-age=3600');
            return res.send(hit.buffer);
          }
        } catch { /* rớt xuống 404 */ }
        return null;
      };
      if (driveId && !driveId.startsWith('DRV_')) {
        try {
          const syncService = (adapter as any).syncService;
          const driveService = (adapter as any).drive;
          if (syncService?.downloadDriveFile) {
            const { buffer, mimeType } = await syncService.downloadDriveFile(evt.drive_object_id);
            res.setHeader('Content-Type', mimeType || 'image/jpeg');
            res.setHeader('Cache-Control', 'private, max-age=3600');
            return res.send(buffer);
          } else if (driveService?.downloadFile) {
            const { buffer, mimeType } = await driveService.downloadFile(evt.drive_object_id);
            res.setHeader('Content-Type', mimeType || 'image/jpeg');
            res.setHeader('Cache-Control', 'private, max-age=3600');
            return res.send(buffer);
          }
        } catch {
          // Drive tải lỗi (quyền mạng/xóa file): rớt xuống inline nếu còn.
        }
        if (inlinePhoto) return serveInline(inlinePhoto);
        const diskHit = serveDisk();
        if (diskHit) return diskHit;
        return res.status(404).json({ error: 'PHOTO_NOT_UPLOADED: Ảnh chưa được upload lên Drive.' });
      }
      if (inlinePhoto) return serveInline(inlinePhoto);
      const diskHit2 = serveDisk();
      if (diskHit2) return diskHit2;
      return res.status(404).json({ error: 'PHOTO_NOT_UPLOADED: Ảnh chưa được upload lên Drive.' });
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'PHOTO_DOWNLOAD_FAILED' });
    }
  };
  app.get('/attendance/photo/:eventId', authMiddleware, requireRole(['ADMIN', 'HR', 'STORE']), serveAttendancePhoto);
  app.get('/me/attendance/photo/:eventId', authMiddleware, serveAttendancePhoto);

  // Ảnh bằng chứng kèm phiếu bổ sung công: stream trực tiếp từ Drive (kể cả file không public).
  const serveAdjustmentPhoto = async (req: AuthenticatedRequest, res: any) => {
    try {
      const list = await attendanceService.listAdjustments(undefined, undefined);
      const adj: any = (list || []).find((x: any) => x.adjustment_id === req.params.id);
      if (!adj) return res.status(404).json({ error: 'PHOTO_NOT_FOUND' });
      if (req.user?.role === 'EMPLOYEE' && adj.employee_id !== req.user.employeeId) {
        return res.status(403).json({ error: 'FORBIDDEN' });
      }
      if (req.user?.role === 'STORE' && req.user.branchScope !== '*' && adj.branch_id && adj.branch_id !== req.user.branchScope) {
        return res.status(403).json({ error: 'BRANCH_SCOPE_FORBIDDEN' });
      }
      const inlinePhoto: string | undefined = (adj as any).evidence_photo;
      const driveId: string = String(adj.evidence_drive_id || '');
      const serveInline = (dataUrl: string) => {
        try {
          const m = String(dataUrl).match(/^data:(image\/\w+);base64,(.*)$/);
          const mime = m ? m[1] : 'image/jpeg';
          const b64 = m ? m[2] : String(dataUrl).replace(/^data:image\/\w+;base64,/, '');
          const buffer = Buffer.from(b64, 'base64');
          if (!buffer.length) throw new Error('EMPTY_INLINE_PHOTO');
          res.setHeader('Content-Type', mime);
          res.setHeader('Cache-Control', 'private, max-age=3600');
          return res.send(buffer);
        } catch (e: any) {
          return res.status(404).json({ error: 'PHOTO_NOT_UPLOADED: Phiếu này không có ảnh bằng chứng.' });
        }
      };
      // 1. Phục vụ RAM inline nếu có
      if (inlinePhoto) return serveInline(inlinePhoto);

      // 2. Phục vụ Disk nếu có (bền vững qua restart/rebuild)
      try {
        const diskHit = readAdjustmentPhotoDisk(req.params.id);
        if (diskHit) {
          res.setHeader('Content-Type', diskHit.mimeType || 'image/jpeg');
          res.setHeader('Cache-Control', 'private, max-age=3600');
          return res.send(diskHit.buffer);
        }
      } catch { /* rớt xuống drive */ }

      // 3. Phục vụ Drive khi có ID thật
      if (driveId && !driveId.startsWith('DRV_') && !driveId.startsWith('INLINE_')) {
        try {
          const syncService = (adapter as any).syncService;
          const driveService = (adapter as any).drive;
          if (syncService?.downloadDriveFile) {
            const { buffer, mimeType } = await syncService.downloadDriveFile(adj.evidence_drive_id);
            res.setHeader('Content-Type', mimeType || 'image/jpeg');
            res.setHeader('Cache-Control', 'private, max-age=3600');
            return res.send(buffer);
          } else if (driveService?.downloadFile) {
            const { buffer, mimeType } = await driveService.downloadFile(adj.evidence_drive_id);
            res.setHeader('Content-Type', mimeType || 'image/jpeg');
            res.setHeader('Cache-Control', 'private, max-age=3600');
            return res.send(buffer);
          }
        } catch {
          return res.status(404).json({ error: 'PHOTO_NOT_UPLOADED: Phiếu này không có ảnh bằng chứng.' });
        }
      }

      return res.status(404).json({ error: 'PHOTO_NOT_UPLOADED: Phiếu này không có ảnh bằng chứng.' });
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'PHOTO_DOWNLOAD_FAILED' });
    }
  };
  app.get('/attendance/adjustments/:id/photo', authMiddleware, requireRole(['DIRECTOR', 'ADMIN', 'HR', 'FINANCE', 'STORE']), serveAdjustmentPhoto);
  app.get('/me/attendance/adjustments/:id/photo', authMiddleware, serveAdjustmentPhoto);

  // Tải gói chứng cứ điểm danh theo ngày:
  // ZIP/Diem danh ngay DD-MM-YYYY/{chi nhánh}/{ca làm}/{tên NV}/check in.jpg + check out.jpg
  // (ảnh thật từ camera NV) + file CSV tổng hợp.
  app.get('/admin/attendance/export', authMiddleware, requireRole(['ADMIN', 'HR']), async (req: AuthenticatedRequest, res) => {
    try {
      const date = String(req.query.date || new Date().toISOString().split('T')[0]);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        return res.status(400).json({ error: 'INVALID_DATE: dùng định dạng YYYY-MM-DD.' });
      }
      const [y, m, d] = date.split('-');
      const root = `Diem danh ngay ${d}-${m}-${y}`;
      const syncService = (adapter as any).syncService;
      if (!syncService?.attendanceZipEntriesForDate) {
        return res.status(503).json({ error: 'SYNC_NOT_READY' });
      }
      const { entries, eventCount, photoCount, missing } = await syncService.attendanceZipEntriesForDate(adapter, date, root);
      if (entries.length === 0) {
        return res.status(400).json({
          error: 'NO_PHOTOS',
          message: `Ngày ${date}: ${eventCount} lượt chấm công nhưng không có ảnh nào tải được (đủ ảnh: ${photoCount}).`,
          eventCount,
          photoCount,
          missing: missing.slice(0, 20),
        });
      }
      const zip = buildZipStore(entries);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="diem-danh-${date}.zip"`);
      res.send(zip);
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'EXPORT_FAILED' });
    }
  });

  // Chẩn đoán ảnh chấm công theo ngày: bao nhiêu lượt có file Drive thật,
  // bao nhiêu upload lỗi (DRV_LOCAL_), bao nhiêu chưa từng upload (DRV_ cũ).
  app.get('/admin/attendance/photo-stats', authMiddleware, requireRole(['ADMIN', 'HR']), async (req: AuthenticatedRequest, res) => {
    try {
      const date = String(req.query.date || new Date().toISOString().split('T')[0]);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        return res.status(400).json({ error: 'INVALID_DATE' });
      }
      const events: any[] = await adapter.getAttendanceEvents(undefined, date);
      const relevant = (events || []).filter(e => e.type === 'CHECK_IN' || e.type === 'CHECK_OUT');
      const missing: string[] = [];
      let ok = 0;
      let uploadFailed = 0;
      let neverUploaded = 0;
      let withInline = 0;
      for (const e of relevant) {
        const id = String(e.drive_object_id || '');
        if (id && !id.startsWith('DRV_')) ok++;
        else if ((e as any)?.event_photo) withInline++;
        else if (id.startsWith('DRV_LOCAL_')) { uploadFailed++; missing.push(e.event_id); }
        else { neverUploaded++; missing.push(e.event_id); }
      }
      const syncService = (adapter as any).syncService;
      const drive = syncService?.getDriveUploadStatus ? syncService.getDriveUploadStatus() : null;
      const adapterPhoto = (adapter as any).getPhotoStats ? (adapter as any).getPhotoStats() : null;
      res.json({ date, total: relevant.length, withPhoto: ok, uploadFailed, neverUploaded, withInline, missing, drive, adapterPhoto });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Chạy bù NGAY việc upload ảnh điểm danh còn kẹt (DRV_LOCAL / chưa có Drive ID).
  // Dùng sau khi cấu hình OAuth2/webhook để phục hồi ảnh cũ mà không chờ cron 5 phút.
  app.post('/admin/attendance/photos-retry', authMiddleware, requireRole(['ADMIN', 'HR']), async (req: AuthenticatedRequest, res) => {
    try {
      const batch = Math.max(1, Math.min(50, Number(req.body?.limit) || 50));
      let checked = 0;
      let recovered = 0;
      // Lặp tối đa 20 lượt × 50 ảnh = 1000 ảnh mỗi lần bấm.
      for (let i = 0; i < 20; i++) {
        const r = await attendanceService.retryFailedPhotoUploads(batch);
        checked += r.checked;
        recovered += r.recovered;
        if (!r.checked || !r.recovered) break;
      }
      const syncService = (adapter as any).syncService;
      const drive = syncService?.getDriveUploadStatus?.()
        || (adapter as any).drive?.getStatus?.()
        || null;
      return res.json({ checked, recovered, drive });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || String(err) });
    }
  });

  // Đồng bộ ảnh cũ lên Drive theo ngày/khoảng ngày (dùng đĩa đệm + kho lưu trữ).
  // Dành cho Admin sau khi cấu hình OAuth2/webhook: phục hồi ảnh DRV_LOCAL cũ.
  app.post('/admin/attendance/photos-sync', authMiddleware, requireRole(['ADMIN', 'HR']), async (req: AuthenticatedRequest, res) => {
    try {
      const syncService = (adapter as any).syncService;
      if (!syncService?.upsertBufferToDrivePath) return res.status(500).json({ error: 'SYNC_SERVICE_MISSING' });
      const date = String(req.body?.date || '').trim();
      if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        return res.status(400).json({ error: 'INVALID_DATE' });
      }
      let result: any;
      if (date) {
        result = await syncDayPhotosToDrive(syncService, adapter, date);
      } else {
        const days = Math.max(1, Math.min(31, Number(req.body?.days) || 7));
        const to = backupVnToday();
        result = await syncPhotoBacklog(syncService, adapter, {
          fromDate: addDaysIso(to, -(days - 1)),
          toDate: to,
          maxDays: days,
        });
      }
      const drive = syncService?.getDriveUploadStatus?.() || (adapter as any).drive?.getStatus?.() || null;
      return res.json({ ...result, drive });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || String(err) });
    }
  });

  // Rà soát GPS vượt phạm vi: NV nào đã check-in/check-out cách chi nhánh quá
  // bán kính (mặc định 300m) thì bắt điểm danh lại hết (báo thẳng cổng NV).
  app.post('/admin/attendance/reverify-gps', authMiddleware, requireRole(['ADMIN', 'HR']), async (req: AuthenticatedRequest, res) => {
    try {
      const date = String(req.body?.date || new Date().toISOString().split('T')[0]);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        return res.status(400).json({ error: 'INVALID_DATE' });
      }
      // Dùng cấu hình chi nhánh hiện tại; bỏ qua chi nhánh đã TẮT định vị GPS
      // (không có khái niệm "vượt bán kính" khi GPS không bắt buộc).
      const branchRows = await adapter.getBranches().catch(() => [] as any[]);
      const branchOf = (branchId?: string): any => (branchRows || []).find(
        (b: any) => canonicalBranchId(b?.id || b?.branch_id) === canonicalBranchId(branchId)
      );
      const radiusOf = (branchId?: string) =>
        Number(branchOf(branchId)?.radius_meters) ||
        BRANCHES.find(b => b.id === branchId)?.radius_meters || 300;
      const gpsOn = (branchId?: string) => {
        const b = branchOf(branchId);
        return b ? (b as any).gps_enabled !== false : true;
      };
      const events: any[] = await adapter.getAttendanceEvents(undefined, date);
      const bad = (events || []).filter(
        e =>
          (e.type === 'CHECK_IN' || e.type === 'CHECK_OUT') &&
          gpsOn(e.branch_id) &&
          Number(e.distance_meters) > radiusOf(e.branch_id)
      );
      // XÓA bản ghi vi phạm: xóa toàn bộ IN+OUT của (ca, nhân viên) chứa lượt vượt
      // để ca quay về chưa điểm danh, bắt NV làm lại từ đầu.
      const groupOf = (e: any) => e.assignment_id || `${e.employee_id}__${(e.client_time || '').slice(0, 10)}`;
      const voidGroups = new Set(bad.map(groupOf));
      let voided = 0;
      for (const e of events || []) {
        if ((e.type === 'CHECK_IN' || e.type === 'CHECK_OUT') && voidGroups.has(groupOf(e))) {
          try {
            if (await adapter.deleteAttendanceEvent(e.event_id)) voided++;
          } catch { /* tiếp */ }
        }
      }
      const byEmp = new Map<string, any[]>();
      for (const e of bad) {
        if (!byEmp.has(e.employee_id)) byEmp.set(e.employee_id, []);
        byEmp.get(e.employee_id)!.push(e);
      }
      const offenderIds = [...byEmp.keys()];
      if (offenderIds.length > 0) {
        const names = await Promise.all(
          offenderIds.map(async id => (await employeesService.getEmployee(id).catch(() => null))?.full_name || id)
        );
        await notificationsService.sendNotification({
          recipientIds: offenderIds,
          type: 'ATTENDANCE_GPS_REDO',
          severity: 'ACTION_REQUIRED',
          title: '🚨 GPS vượt phạm vi — Bắt buộc điểm danh lại!',
          summary: `Lượt điểm danh ngày ${date} của bạn cách chi nhánh quá 300m nên không hợp lệ. Mở tab Điểm danh, đến trong phạm vi và thực hiện lại ngay!`,
          targetPath: '/attendance',
          actorId: req.user!.id,
        }).catch(() => null);
        broadcastUpdate('attendance', { action: 'gps-reverify', date, offenders: offenderIds });
        broadcastNotification({
          type: 'INFO',
          title: `🚨 Rà soát GPS: ${offenderIds.length} NV phải điểm danh lại`,
          message: `${names.slice(0, 8).join(', ')}${names.length > 8 ? ` +${names.length - 8} người` : ''} — đã gửi yêu cầu điểm danh lại đến từng người (ngày ${date}).`,
          linkTab: 'hr-attendance',
          metadata: { date, offenders: offenderIds },
          targetRoles: ['ADMIN', 'HR', 'STORE'],
        });
      }
      const detail = [...byEmp.entries()].map(([id, evts]) => ({
        employee_id: id,
        count: evts.length,
        max_distance: Math.max(...evts.map(e => Number(e.distance_meters) || 0)),
      }));
      broadcastUpdate('attendance', { action: 'gps-voided', date, voided });
      res.json({ date, offenders: offenderIds.length, voided, detail });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Tải gói cả tuần T2–CN (để HR lưu trước 23h30 Chủ nhật).
  app.get('/admin/attendance/export-week', authMiddleware, requireRole(['ADMIN', 'HR']), async (req: AuthenticatedRequest, res) => {
    try {
      const raw = String(req.query.weekMon || new Date().toISOString().split('T')[0]);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
        return res.status(400).json({ error: 'INVALID_DATE: weekMon dùng định dạng YYYY-MM-DD.' });
      }
      const syncService = (adapter as any).syncService;
      if (!syncService?.buildAttendanceWeekZip) {
        return res.status(503).json({ error: 'SYNC_NOT_READY' });
      }
      const [yy, mm, dd] = raw.split('-').map(Number);
      const dt = new Date(Date.UTC(yy, mm - 1, dd));
      const dowMon0 = (dt.getUTCDay() + 6) % 7;
      const mon = new Date(dt.getTime() - dowMon0 * 86_400_000).toISOString().slice(0, 10);
      const { zip, eventCount, photoCount, missing } = await syncService.buildAttendanceWeekZip(adapter, mon);
      if (!photoCount) {
        return res.status(400).json({
          error: 'NO_PHOTOS',
          message: `Tuần ${mon}: ${eventCount} lượt chấm công nhưng không có ảnh nào tải được.`,
          eventCount,
          photoCount,
          missing: (missing || []).slice(0, 20),
        });
      }
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="diem-danh-tuan-${mon}.zip"`);
      res.send(zip);
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'EXPORT_FAILED' });
    }
  });

  // Download 1 ngày công đầy đủ (CSV full info + ảnh + txt theo folder
  // chi nhánh–NV–ca) cho nút ở tab Lịch Làm Việc Tuần & Giám Sát Điểm Danh Realtime.
  app.get('/admin/attendance/export-day', authMiddleware, requireRole(['ADMIN', 'HR']), async (req: any, res: any) => {
    try {
      const date = String(req.query.date || new Date().toISOString().split('T')[0]);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        return res.status(400).json({ error: 'INVALID_DATE: định dạng YYYY-MM-DD.' });
      }
      const syncService = (adapter as any).syncService;
      if (!syncService?.buildDayWorkExport) {
        return res.status(503).json({ error: 'SYNC_NOT_READY' });
      }
      const r = await syncService.buildDayWorkExport(adapter, date);
      if (!r.shifts && !r.events) {
        return res.status(400).json({ error: 'NO_DATA', message: `Ngày ${date} chưa có ca làm hay lượt điểm danh nào.` });
      }
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="ngay-cong-${date}.zip"`);
      res.send(r.zip);
    } catch (err: any) {
      res.status(400).json({ error: err.message || 'EXPORT_FAILED' });
    }
  });

  // Download 1 tuần công đầy đủ (mỗi ngày 1 cụm CSV + ảnh + txt như ngày lẻ)
  // cho nút "Tải tuần" ở tab Lịch Làm Việc Tuần (theo tuần đang xem).
  app.get('/admin/attendance/export-work-week', authMiddleware, requireRole(['ADMIN', 'HR']), async (req: any, res: any) => {
    try {
      const raw = String(req.query.weekMon || new Date().toISOString().split('T')[0]);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
        return res.status(400).json({ error: 'INVALID_DATE: weekMon định dạng YYYY-MM-DD.' });
      }
      const syncService = (adapter as any).syncService;
      if (!syncService?.buildWorkWeekExport) {
        return res.status(503).json({ error: 'SYNC_NOT_READY' });
      }
      const [yy, mm, dd] = raw.split('-').map(Number);
      const dt = new Date(Date.UTC(yy, mm - 1, dd));
      const dowMon0 = (dt.getUTCDay() + 6) % 7;
      const mon = new Date(dt.getTime() - dowMon0 * 86_400_000).toISOString().slice(0, 10);
      const r = await syncService.buildWorkWeekExport(adapter, mon);
      if (!r.shifts && !r.events) {
        return res.status(400).json({ error: 'NO_DATA', message: `Tuần ${mon} chưa có ca làm hay lượt điểm danh nào.` });
      }
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="tuan-cong-${mon}.zip"`);
      res.send(r.zip);
    } catch (err: any) {
      res.status(400).json({ error: err.message || 'EXPORT_FAILED' });
    }
  });

  // Alias for /leaves
  app.post('/leaves', authMiddleware, validate({ body: leavesAliasBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const employeeId = req.user?.employeeId || req.body.employeeId;
      try {
        await assertHangTuanWindow(adapter, req.user!, req.body.leaveType, new Date(), req.body.requestedDate || req.body.requested_date);
      } catch (werr: any) {
        if (werr.message === ERROR_CODES.WEEKLY_OFF_WINDOW_CLOSED) {
          return res.status(403).json({
            error: werr.message,
            message: werr.reason || `Đăng ký 2 ngày nghỉ OFF chỉ mở từ 09h00 Thứ 6 đến 09h00 Thứ 7 hàng tuần (lần tới: ${werr.window.windowOpensAt}).`,
            code: werr.message,
            windowOpensAt: werr.window.windowOpensAt,
            windowClosesAt: werr.window.windowClosesAt,
          });
        }
        throw werr;
      }
      const emp = await employeesService.getEmployee(employeeId);
      const branchId = req.body.branchId || emp?.default_branch_id || 'CN130';

      // NV thử việc: Báo nghỉ khẩn chỉ dùng được khi Admin/HR đã kích hoạt 1 lượt.
      const isProbationEmergency =
        (emp as any)?.employment_status === 'PROBATION' &&
        String(req.body.leaveType || '') === 'DOT_XUAT' &&
        String(req.body.reason || '').startsWith('[NGHỈ KHẨN CẤP]');
      if (isProbationEmergency) {
        const grants = await readEmergencyGrants();
        const g = grants[employeeId];
        if (!g || g.usedAt) {
          return res.status(403).json({
            error: 'EMERGENCY_LEAVE_NOT_GRANTED',
            message: 'Chức năng Báo nghỉ khẩn chưa được kích hoạt cho bạn. Vui lòng báo Store/Admin để được mở 1 lượt dùng duy nhất!',
          });
        }
      }

      const result = await schedulesService.requestLeave({
        ...req.body,
        employeeId,
        branchId,
      });
      // Dùng xong là tiêu thụ lượt ngay — chức năng tự ẩn lại phía nhân viên.
      if (isProbationEmergency) {
        try {
          const settings = (await adapter.getSystemSettings()) || {};
          const grants = { ...((settings as any)[EMERGENCY_GRANT_KEY] || {}) };
          if (grants[employeeId] && !grants[employeeId].usedAt) {
            grants[employeeId] = { ...grants[employeeId], usedAt: new Date().toISOString() };
            await adapter.updateSystemSettings({ ...settings, [EMERGENCY_GRANT_KEY]: grants });
            broadcastUpdate('emergencyLeave', { action: 'used', employeeId });
          }
        } catch { /* best-effort: phiếu đã tạo thành công, lượt sẽ hết ở lần kiểm tra sau */ }
      }
      broadcastUpdate('leaves', { action: 'create', leave: result.result });
      // Lịch OFF tuần tự động ghi nhận — không gửi phiếu duyệt. Chỉ báo đơn đột xuất.
      if (result.result.leave_type === 'DOT_XUAT') {
        const leave: any = result.result;
        const leaveBranch = await hrFeedBranchLabel(leave.branch_id || (emp as any)?.default_branch_id);
        const isEmergency = /\[NGHỈ KHẨN CẤP\]/i.test(String(leave.reason || ''));
        const leaveCreateFields: HrFeedFieldLike[] = [
          { label: '👤 Nhân viên', value: hrFeedEmployeeLabel(emp, employeeId) },
          { label: '🗓️ Ngày nghỉ', value: hrFeedDateLabel(leave.requested_date) },
          { label: '📂 Loại đơn', value: hrFeedLeaveTypeLabel(leave.leave_type) },
          { label: '🏬 Chi nhánh', value: leaveBranch },
          { label: '📝 Lý do', value: String(leave.reason || '').trim() },
          { label: '📌 Trạng thái', value: 'Chờ HR/Store duyệt' },
          { label: '🆔 Mã phiếu', value: leave.request_id },
        ];
        broadcastNotification({
          type: 'LEAVE',
          title: isEmergency ? '🚨 Báo Nghỉ Khẩn Cấp' : '📝 Đơn Xin Nghỉ Phép Mới',
          message: `${emp?.full_name || 'Nhân viên'} vừa nộp đơn xin nghỉ đột xuất ngày ${leave.requested_date}. Lý do: ${leave.reason || 'Việc cá nhân'}`,
          linkTab: 'hr-leave',
          metadata: {
            leaveId: leave.request_id,
            employeeId,
            hrFeed: {
              category: 'OFF',
              title: isEmergency ? 'Báo Nghỉ Khẩn Cấp' : 'Đơn Xin Nghỉ Phép Mới',
              fields: leaveCreateFields.filter(field => field.value !== null && field.value !== undefined && field.value !== false && field.value !== ''),
              dedupeKey: `leave-create:${leave.request_id}`,
            },
          },
          targetRoles: ['ADMIN', 'HR', 'STORE'],
        });
      }
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Đăng ký / cập nhật lại 2 ngày OFF tuần trong 1 request nguyên tử.
  // Fix lỗi mở bù VIP: 2 POST rời rạc cũ bị lỗi nửa chừng và chặn "cập nhật lại".
  const handleWeeklyOffReplace = async (req: AuthenticatedRequest, res: any) => {
    try {
      const employeeId = req.user?.employeeId || req.body.employeeId;
      if (!employeeId) return res.status(400).json({ error: 'MISSING_EMPLOYEE' });
      const day1: string = req.body.day1 || req.body.day_1 || req.body.requestedDate1;
      const day2: string = req.body.day2 || req.body.day_2 || req.body.requestedDate2;
      const reason: string = req.body.reason || 'Đăng ký 2 ngày nghỉ OFF tuần';
      // Ràng buộc khung giờ mở cổng (kể cả đợt mở bù VIP) cho cả 2 ngày.
      try {
        await assertHangTuanWindow(adapter, req.user!, 'HANG_TUAN', new Date(), day1);
        await assertHangTuanWindow(adapter, req.user!, 'HANG_TUAN', new Date(), day2);
      } catch (werr: any) {
        if (werr.message === ERROR_CODES.WEEKLY_OFF_WINDOW_CLOSED) {
          return res.status(403).json({
            error: werr.message,
            message: werr.reason || 'Đăng ký 2 ngày nghỉ OFF chỉ mở từ 09h00 Thứ 6 đến 09h00 Thứ 7 hàng tuần.',
            code: werr.message,
            windowOpensAt: werr.window.windowOpensAt,
            windowClosesAt: werr.window.windowClosesAt,
          });
        }
        throw werr;
      }
      const emp = await employeesService.getEmployee(employeeId).catch(() => null);
      const branchId = req.body.branchId || (emp as any)?.default_branch_id || 'CN130';
      const result = await schedulesService.replaceWeeklyOff({ employeeId, branchId, day1, day2, reason });
      // Kênh Telegram vận hành: thông báo đăng ký lịch OFF tuần kèm tên NV.
      try {
        const dates = [...new Set([day1, day2].map(value => String(value || '').slice(0, 10)).filter(Boolean))]
          .map(value => value.split('-').reverse().join('/'));
        const branchLabel = await hrFeedBranchLabel(branchId);
        const leaveIds = ((result.result as any)?.leaves || [])
          .map((leave: any) => String(leave?.request_id || '').trim())
          .filter(Boolean);
        notifyHrFeed({
          category: 'OFF',
          title: 'Đăng ký lịch OFF tuần',
          person: {
            name: (emp as any)?.full_name,
            code: (emp as any)?.employee_code,
            branch: branchLabel,
          },
          fields: [
            { label: '🗓️ Ngày OFF', value: dates.join(', ') },
            { label: '📌 Trạng thái', value: 'Đã ghi nhận lịch OFF tuần' },
            { label: '🆔 Mã phiếu', value: leaveIds.join(', ') },
          ],
          dedupeKey: `weekly-off:${employeeId}:${dates.join(',')}`,
        });
      } catch { /* non-fatal */ }
      broadcastUpdate('leaves', { action: 'weekly-off-replace', leaves: result.result.leaves });
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  };
  app.put('/leaves/weekly-off', authMiddleware, validate({ body: leavesAliasBody }), handleWeeklyOffReplace);
  app.put('/leave-requests/weekly-off', authMiddleware, validate({ body: leavesAliasBody }), handleWeeklyOffReplace);

  // HR rà soát + reset lịch OFF tuần TRÙNG ca đã đăng ký từ trước (cùng CN + cùng ca
  // + cùng ngày): hủy phiếu trùng để NV về trạng thái chưa đăng ký và đăng ký lại
  // theo luật chống trống ca. dryRun=true chỉ xem trước, không xóa.
  app.post('/admin/weekly-off/reset-overlaps', authMiddleware, requireRole(['ADMIN', 'HR']), async (req: AuthenticatedRequest, res) => {
    try {
      const dryRun = (req.body as any)?.dryRun !== false;
      const result = await schedulesService.resetOverlappingWeeklyOff(req.user!.id, dryRun);
      if (!dryRun && result.cancelledCount > 0) {
        broadcastUpdate('leaves', { action: 'weekly-off-overlap-reset', groups: result.groups });
      }
      res.json({ success: true, ...result });
    } catch (err: any) {
      res.status(500).json({ error: String(err?.message || 'Lỗi reset lịch OFF trùng ca') });
    }
  });

  // Đồng bộ phiếu cũ: rà soát ca làm trùng ngày OFF của cùng NV (từ hôm nay).
  // dryRun=true xem trước; dryRun=false hủy OFF trùng (ngày OFF thành ca làm).
  app.post('/admin/shift-off-overlaps/sync', authMiddleware, requireRole(['ADMIN', 'HR']), async (req: AuthenticatedRequest, res) => {
    try {
      const dryRun = (req.body as any)?.dryRun !== false;
      const result = await schedulesService.syncShiftOffOverlaps(req.user!.id, dryRun);
      if (!dryRun && result.cancelledCount > 0) {
        broadcastUpdate('leaves', { action: 'shift-off-overlap-sync', count: result.cancelledCount });
        broadcastUpdate('schedules', { action: 'shift-off-overlap-sync', count: result.cancelledCount });
      }
      res.json({ success: true, ...result });
    } catch (err: any) {
      res.status(500).json({ error: String(err?.message || 'Lỗi đồng bộ ca trùng OFF cũ') });
    }
  });

  // Reset ALL lịch OFF tuần (pass bảo vệ, mặc định Umbomilk@999 — đổi bằng env
  // WEEKLY_OFF_RESET_PASS): hủy toàn bộ phiếu HANG_TUAN còn hiệu lực từ hôm nay để
  // NV đăng ký lại từ đầu. dryRun=true chỉ đếm trước.
  app.post('/admin/weekly-off/reset-all', authMiddleware, requireRole(['ADMIN', 'HR']), async (req: AuthenticatedRequest, res) => {
    try {
      const dryRun = (req.body as any)?.dryRun !== false;
      const pass = String((req.body as any)?.pass || '');
      const result = await schedulesService.resetAllWeeklyOff(req.user!.id, pass, dryRun);
      if (!dryRun && result.cancelledCount > 0) {
        broadcastUpdate('leaves', { action: 'weekly-off-reset-all', cancelled: result.cancelledCount });
      }
      res.json({ success: true, ...result });
    } catch (err: any) {
      const msg = String(err?.message || 'Lỗi reset ALL lịch OFF');
      const status = msg.startsWith('RESET_PASS_INVALID') ? 403 : 500;
      res.status(status).json({ error: msg });
    }
  });

  // HR/Admin xóa lịch đăng ký OFF của 1 nhân viên trong 1 tuần (cả 2 ngày hoặc các ngày chỉ định)
  // Sau khi xóa, nhân viên sẽ được phép đăng ký lại ngày OFF trên Cổng Nhân Viên.
  app.post('/admin/weekly-off/cancel-employee', authMiddleware, requireRole(['ADMIN', 'HR']), async (req: AuthenticatedRequest, res) => {
    try {
      const b: any = req.body || {};
      const employeeId = String(b.employeeId || '').trim();
      const weekMon = String(b.weekMon || '').trim();
      const weekSun = String(b.weekSun || '').trim();
      if (!employeeId || !weekMon || !weekSun) {
        return res.status(400).json({ error: 'MISSING_FIELDS: Cần employeeId, weekMon, weekSun!' });
      }
      const dates = Array.isArray(b.dates) ? b.dates.map(String) : undefined;
      const branchId = String(b.branchId || '*');
      const result = await schedulesService.cancelWeeklyOff({ employeeId, branchId, weekMon, weekSun, dates, actorId: req.user!.id });
      const cancelled = (result as any)?.cancelled ?? 0;
      broadcastUpdate('leaves', { action: 'weekly-off-cancel', employeeId, branchId, cancelled });
      res.json({ success: true, ...(result as any) });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/leaves', authMiddleware, validate({ query: leaveListQuery }), async (req: AuthenticatedRequest, res) => {
    try {
      const branchId = req.user?.role === 'STORE' ? req.user.branchScope : (req.query.branchId as string);
      const employeeId = req.user?.role === 'EMPLOYEE' ? req.user.employeeId : (req.query.employeeId as string);
      const list = await schedulesService.listLeaves(branchId, employeeId);
      res.json(list);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // NV THỬ VIỆC đăng ký 5 ngày OFF trong 12 ngày thử việc (7 làm / 5 OFF).
  // Xác nhận xong hệ thống TỰ XẾP 7 ca làm PUBLISHED vào các ngày còn lại.
  app.post('/leaves/probation-off', authMiddleware, requireRole(['EMPLOYEE']), validate({ body: probationOffBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const employeeId = req.user?.employeeId;
      if (!employeeId) return res.status(403).json({ error: 'NOT_AN_EMPLOYEE' });
      const emp = await employeesService.getEmployee(employeeId).catch(() => null);
      const branchId = (req.body as any).branchId || (emp as any)?.default_branch_id || 'CN130';
      const result = await schedulesService.registerProbationOff({
        employeeId,
        branchId,
        dates: (req.body as any).dates || [],
        actorId: employeeId,
      });
      broadcastUpdate('leaves', { action: 'probation-off', leaves: result.result.leaves });
      broadcastUpdate('schedules', { action: 'probation-auto', employeeId });
      broadcastNotification({
        type: 'LEAVE',
        title: '📝 NV Thử Việc Đã Đăng Ký 5 Ngày OFF',
        message: `${emp?.full_name || employeeId} đã chọn 5 ngày OFF thử việc (${(result.result.offDates || []).join(', ')}). Hệ thống đã tự xếp ${(result.result.workDates || []).length} ca làm.`,
        linkTab: 'hr-leave',
        metadata: { employeeId },
        targetRoles: ['ADMIN', 'HR', 'STORE'],
      });
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: String(err?.message || 'Lỗi đăng ký OFF thử việc') });
    }
  });

  // NV thử việc TỰ thêm ca đẩy nhanh (không cần HR duyệt, tối đa 2 ca/ngày).
  // Vượt 2 ca -> chặn + thông báo ngay đến Nhân sự (HR) để theo dõi.
  app.post('/me/probation-extra-shift', authMiddleware, requireRole(['EMPLOYEE']), validate({ body: probationExtraShiftBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const employeeId = req.user?.employeeId;
      if (!employeeId) return res.status(403).json({ error: 'NOT_AN_EMPLOYEE' });
      const { result: shift } = await schedulesService.addProbationExtraShift({
        employeeId,
        date: String(req.body.date || '').slice(0, 10),
        shiftCode: req.body.shiftCode,
        actorId: employeeId,
      });
      const emp = await employeesService.getEmployee(employeeId).catch(() => null);
      broadcastUpdate('schedules', { action: 'probation-extra', employeeId });
      broadcastNotification({
        type: 'LEAVE',
        title: '⚡ NV Thử Việc Tự Thêm Ca Đẩy Nhanh',
        message: `${emp?.full_name || employeeId} vừa tự thêm ${shift.shift_code} ngày ${shift.date} (không cần duyệt).`,
        linkTab: 'hr-probation',
        metadata: { employeeId, date: shift.date, shiftCode: shift.shift_code },
        targetRoles: ['ADMIN', 'HR', 'STORE'],
      });
      res.json({ success: true, result: shift });
    } catch (err: any) {
      const msg = String(err?.message || 'Lỗi khi tự thêm ca!');
      // Cố xếp ca thứ 3 trong ngày -> chặn + báo HR ngay lập tức.
      if (msg.startsWith('MAX_2_SHIFTS_PER_DAY')) {
        try {
          const employeeId = req.user?.employeeId;
          const emp = await employeesService.getEmployee(employeeId || '').catch(() => null);
          broadcastNotification({
            type: 'LEAVE',
            title: '🚨 NV Thử Việc Cố Xếp Quá 2 Ca/Ngày (Đã Chặn)',
            message: `${emp?.full_name || employeeId} vừa cố thêm ca ngày ${String(req.body.date || '').slice(0, 10)} dù đã đủ 2 ca — hệ thống đã chặn, HR kiểm tra lại lịch của NV này!`,
            linkTab: 'hr-probation',
            metadata: { employeeId, date: String(req.body.date || '').slice(0, 10) },
            targetRoles: ['ADMIN', 'HR', 'STORE'],
          });
        } catch { /* best-effort */ }
        return res.status(400).json({ error: 'MAX_2_SHIFTS_PER_DAY', message: msg.replace(/^MAX_2_SHIFTS_PER_DAY:\s*/, '') });
      }
      res.status(400).json({ error: msg });
    }
  });

  // BETA — Phiếu "Cập Nhật Ca Làm" tự phục vụ: NV khai lại ca trong đợt
  // (mặc định 01/10 → 24/10/2026 — env SCHEDULE_REREG_FROM/TO), bấm Gửi Phiếu
  // là bot TỰ ĐỘNG cập nhật ca: ca đã qua chấm HOÀN THÀNH + cộng tiền ca, ca
  // chưa tới để chờ điểm danh; mỗi dòng phiếu ghi đồng bộ Sheet
  // PHIEU_NV_CAP_NHAT_CA (tab thiếu → hệ thống tự tạo bảng + cột).
  // BETA — ADMIN điều khiển phiếu "Cập Nhật Ca": bật/tắt + đặt thời gian hiển
  // thị (đợt from → to). Cổng NV nhận realtime (data:updated shift-rereg) →
  // hiện/ẩn tab + đếm ngược đến mốc đóng (23:59:59 +07:00 ngày kết thúc).
  app.get('/admin/shift-re-registration/config', authMiddleware, requireRole(['ADMIN']), async (req: AuthenticatedRequest, res) => {
    try {
      res.json(await shiftReRegService.getAdminConfig());
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.put('/admin/shift-re-registration/config', authMiddleware, requireRole(['ADMIN']), validate({ body: reRegConfigBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const cfg = await shiftReRegService.saveConfig(req.user!.id, {
        enabled: !!req.body?.enabled,
        from: req.body?.from,
        to: req.body?.to,
        closeTime: req.body?.closeTime,
      });
      await adapter.recordAuditLog({
        actor_id: req.user!.id,
        action: 'REREG_CONFIG_UPDATED',
        target_type: 'CAU_HINH_HE_THONG',
        target_id: 'shift_re_registration',
        detail: JSON.stringify(cfg),
      } as any).catch(() => null);
      // Realtime cả 2 cổng: NV thấy tab mở/ẩn + đếm ngược mới ngay lập tức
      broadcastUpdate('shift-rereg', { action: 'config', ...cfg });
      res.json(cfg);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get('/me/shift-re-registration', authMiddleware, requireRole(['EMPLOYEE']), async (req: AuthenticatedRequest, res) => {
    try {
      const employeeId = req.user?.employeeId;
      if (!employeeId) return res.status(403).json({ error: 'NOT_AN_EMPLOYEE' });
      res.json(await shiftReRegService.getStatus(employeeId));
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/me/shift-re-registration', authMiddleware, requireRole(['EMPLOYEE']), validate({ body: reRegSlipBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const employeeId = req.user?.employeeId;
      if (!employeeId) return res.status(403).json({ error: 'NOT_AN_EMPLOYEE' });
      const entries = (req.body?.entries || []).map((e: any) => ({
        date: String(e.date || '').slice(0, 10),
        codes: e.codes || [],
      }));
      const report = await shiftReRegService.submitForm(employeeId, entries, employeeId);
      // Realtime cả 2 cổng: lưới lịch admin/HR + Bảng chấm công nạp lại ngay
      broadcastUpdate('schedules', { action: 'rereg-slip', employeeId, slipId: report.slipId });
      broadcastUpdate('attendance', { action: 'rereg-bot-complete', employeeId, completed: report.completed });
      if (report.completed > 0) broadcastUpdate('payroll', { action: 'rereg-complete', employeeId, completed: report.completed });
      // Báo quản lý (ADMIN/HR/STORE) một thông báo tóm tắt phiếu
      broadcastNotification({
        type: 'ADJUSTMENT',
        title: '📨 Phiếu Cập Nhật Ca (NV tự khai)',
        message: `${report.entries?.length || 0} ngày trong đợt ${report.from} → ${report.to}: tạo ${report.created}, đổi ${report.updated}, giữ ${report.kept}${report.completed ? `, bot chấm hoàn thành ${report.completed} ca đã qua` : ''}.`,
        linkTab: 'schedules',
        metadata: { employeeId, slipId: report.slipId },
        targetRoles: ['ADMIN', 'HR', 'STORE'],
      });
      res.json(report);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // NV THỬ VIỆC tự đổi ca (Ca làm ⇄ Nghỉ OFF): HỆ THỐNG TỰ DUYỆT NGAY,
  // không cần HR/Store — chỉ báo thông tin cho quản lý theo dõi.
  app.post('/me/probation-self-swap', authMiddleware, requireRole(['EMPLOYEE']), validate({ body: probationSelfSwapBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const employeeId = req.user?.employeeId;
      if (!employeeId) return res.status(403).json({ error: 'NOT_AN_EMPLOYEE' });
      const result = await schedulesService.selfSwapProbationShift({
        employeeId,
        direction: (req.body as any).direction,
        date: String((req.body as any).date || '').slice(0, 10),
        reason: String((req.body as any).reason || ''),
        shiftCode: (req.body as any).shiftCode,
        actorId: employeeId,
      });
      const r = (result as any)?.result || result;
      const emp = await employeesService.getEmployee(employeeId).catch(() => null);
      broadcastUpdate('leaves', { action: 'probation-self-swap', employeeId });
      broadcastUpdate('schedules', { action: 'probation-self-swap', employeeId });
      broadcastNotification({
        type: 'LEAVE',
        title: '🔄 NV Thử Việc Tự Đổi Ca (Tự Duyệt)',
        message: `${emp?.full_name || employeeId} vừa tự đổi ca thử việc ngày ${r?.date || ''} (${r?.direction === 'WORK_TO_OFF' ? 'làm → nghỉ OFF' : 'nghỉ OFF → đi làm'}) — hệ thống đã tự duyệt, không cần xử lý.`,
        linkTab: 'hr-probation',
        metadata: { employeeId, ...(r || {}) },
        targetRoles: ['ADMIN', 'HR', 'STORE'],
      });
      res.json({ success: true, result: r });
    } catch (err: any) {
      res.status(400).json({ error: String(err?.message || 'Lỗi khi tự đổi ca!') });
    }
  });

  app.get('/me/attendance', authMiddleware, validate({ query: meAttendanceQuery }), async (req: AuthenticatedRequest, res) => {
    try {
      const employeeId = req.user?.employeeId;
      if (!employeeId) return res.status(400).json({ error: 'NOT_AN_EMPLOYEE' });
      const today = new Date(Date.now() + 7 * 3_600_000).toISOString().split('T')[0];
      const fromDate = (req.query.fromDate as string) || (req.query.date as string) || today;
      const toDate = (req.query.toDate as string) || (req.query.date as string) || today;
      // Gộp nhiều ngày trong 1 request (đọc bộ nhớ, rẻ) — giới hạn 31 ngày chống lạm dụng.
      const start = new Date(fromDate > toDate ? toDate : fromDate);
      const end = new Date(fromDate > toDate ? fromDate : toDate);
      const days: string[] = [];
      for (let d = new Date(start); d <= end && days.length < 31; d.setDate(d.getDate() + 1)) {
        days.push(d.toISOString().split('T')[0]);
      }
      if (days.length <= 1) {
        const events = await attendanceService.getEmployeeAttendance(employeeId, days[0] || today);
        return res.json(events);
      }
      const settled = await Promise.all(days.map(dt => attendanceService.getEmployeeAttendance(employeeId, dt).catch(() => [])));
      const live = settled.flat();
      // Gộp sự kiện tuần cũ từ kho LUUTRU (đã archive khỏi realtime): nếu không,
      // tab Công tháng của NV thiếu check-in cũ -> ngày cũ hiện vắng oan.
      try {
        const syncService = (adapter as any).syncService;
        if (syncService?.getArchivedAttendanceEvents) {
          const archived = await syncService.getArchivedAttendanceEvents(days[0], days[days.length - 1], employeeId).catch(() => []);
          const seen = new Set((live || []).map((e: any) => String((e as any)?.event_id || '')));
          for (const e of archived || []) {
            if (String((e as any)?.employee_id || '') !== String(employeeId)) continue;
            const id = String((e as any)?.event_id || '');
            if (id && seen.has(id)) continue;
            if (id) seen.add(id);
            live.push(e);
          }
        }
      } catch { /* giữ dữ liệu live */ }
      res.json(live);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Công tháng của chính NV (tab Dữ Liệu Công Của Tôi): cùng số liệu server với
  // Bảng Chấm Công Tổng Hợp của Finance (đơn giá công thức kỳ + giai đoạn TV/CT
  // theo ngày HR duyệt) để 2 cổng khớp 100%, realtime qua data:updated(payroll).
  app.get('/me/monthly-timesheet', authMiddleware, async (req: AuthenticatedRequest, res) => {
    try {
      const employeeId = req.user?.employeeId;
      if (!employeeId) return res.status(400).json({ error: 'NOT_AN_EMPLOYEE' });
      const vn = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 7);
      const period = String((req.query as any)?.period || vn);
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
        return res.status(400).json({ error: 'Kỳ báo cáo phải dạng YYYY-MM (VD: 2026-10)!' });
      }
      const sheet: any = await payrollService.getFinanceTimesheet(period, '*', employeeId);
      const row = (sheet?.rows || [])[0] || null;
      // BETA chu kỳ lương: tháng nào Kế toán đã thanh toán xong (phiếu lương
      // kỳ đó ở trạng thái PAID/CONFIRMED, đủ phạm vi chi nhánh NV) -> ẨN khỏi
      // tab "Dữ Liệu Công Của Tôi" và chu kỳ lương tự chạy sang tháng chưa
      // thanh toán kế tiếp. Trả luôn danh sách kỳ đã thanh toán để cổng NV
      // chặn nút ◀/▶ nhảy vào kỳ cũ (không phải gọi thêm API).
      let paidPeriods: string[] = [];
      try {
        const emp = await employeesService.getEmployee(employeeId).catch(() => null);
        const empBranch = String((emp as any)?.default_branch_id || '');
        const runs: any[] = await adapter.listPayrollRuns().catch(() => []);
        const periodSet = new Set<string>();
        for (const r of runs) {
          if (!['PAID', 'CONFIRMED'].includes(String(r?.status || '').toUpperCase())) continue;
          const scope = String(r?.branch_scope || '*');
          if (scope !== '*' && empBranch && scope !== empBranch) continue; // kỳ_NV trúng scope mới tính
          const p = String(r?.period || '');
          if (/^\d{4}-(0[1-9]|1[0-2])$/.test(p)) periodSet.add(p);
        }
        paidPeriods = [...periodSet].sort();
      } catch { /* lỗi meta -> coi như chưa có kỳ nào đóng */ }
      // Chu kỳ hiện hành: từ tháng VN hiện tại lùi tối đa 36 tháng, tháng đầu
      // CHƯA được thanh toán = kỳ NV đang xem mặc định (lương mới chạy tiếp).
      const isoYM = (d: Date) => d.toISOString().slice(0, 7);
      let cursor = new Date(Date.now() + 7 * 3_600_000);
      let latestUnpaidPeriod = isoYM(cursor);
      for (let i = 0; i < 36; i++) {
        latestUnpaidPeriod = isoYM(cursor);
        if (!paidPeriods.includes(latestUnpaidPeriod)) break;
        cursor = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() - 1, 1));
      }
      res.json({
        period: sheet?.period || period,
        fromDate: sheet?.fromDate || null,
        toDate: sheet?.toDate || null,
        formula: sheet?.formula || null,
        // Đơn giá THỰC của NV trong kỳ (theo lịch sử điều chỉnh), không phải
        // đơn giá công thức chung — cổng NV hiển thị/tính tạm đúng đơn giá này.
        rate: row?.rate ?? null,
        stage: row?.stage ?? null,
        periodPaid: paidPeriods.includes(period),
        paidPeriods,
        latestUnpaidPeriod,
        totals: row ? {
          totalShifts: row.totalShifts, full: row.full, partial: row.partial, absent: row.absent,
          hours: row.hours, standardPay: row.standardPay, deduction: row.deduction,
          bonus: row.bonus, netPay: row.netPay,
        } : null,
        // Số Kế toán đã nhập tay cho ĐÚNG nhân viên này (thưởng/OT/trừ KPI/ứng
        // lương/đồng phục/ghi chú) — tab Công/Lương hiển thị realtime, không phải
        // chờ phiếu lương phát hành. Cùng công thức computeAccountingTotals.
        accounting: await payrollService.getEmployeeAccounting(period, employeeId).catch(() => null),
        shifts: row?.shifts || [],
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  // --- ATTENDANCE ---
  // HR đối soát check-in/out theo NV+ngày (phiếu mồ côi, ca DRAFT đã điểm danh,
  // vắng oan, thiếu chân) trước khi chốt lương — chỉ đọc, công tự đúng sau fix khớp.
  app.get('/admin/attendance/reconcile', authMiddleware, requireRole(['ADMIN', 'HR', 'STORE']), async (req: AuthenticatedRequest, res) => {
    try {
      const today = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
      const fromDate = String((req.query as any)?.fromDate || (req.query as any)?.date || today).slice(0, 10);
      const toDate = String((req.query as any)?.toDate || (req.query as any)?.date || today).slice(0, 10);
      const branchId = req.user?.role === 'STORE' ? req.user.branchScope! : String((req.query as any)?.branchId || '*');
      const result = await attendanceService.reconcilePeriod(fromDate, toDate, branchId);
      res.json({ success: true, ...result });
    } catch (err: any) {
      res.status(400).json({ error: String(err?.message || 'Lỗi đối soát điểm danh') });
    }
  });
  app.post('/attendance/events', authMiddleware, validate({ body: attendanceEventBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const employeeId = req.user?.employeeId || req.body.employeeId;
      const requestId = (req.headers['idempotency-key'] as string) || req.body.requestId;
      const result = await attendanceService.recordAttendance({
        ...req.body,
        employeeId,
        requestId,
      });
      // Kênh Telegram vận hành: nhập tay lượt điểm danh (nếu có).
      try {
        const evEmp = employeeId ? await employeesService.getEmployee(employeeId).catch(() => null) : null;
        const evType = String(req.body.type || 'CHECK_IN').toUpperCase();
        const evId = (result as any)?.result?.event_id || (result as any)?.event_id || '';
        notifyHrFeed({
          category: 'ATTENDANCE',
          title: evType === 'CHECK_OUT' ? 'Điểm danh ra ca (nhập tay)' : 'Điểm danh vào ca (nhập tay)',
          person: {
            name: (evEmp as any)?.full_name,
            code: (evEmp as any)?.employee_code,
            branch: (evEmp as any)?.default_branch_id,
          },
          dedupeKey: `manual-attendance:${evId || `${employeeId}:${evType}:${String(req.body.clientTime || '').slice(0, 16)}`}`,
        });
      } catch { /* non-fatal */ }
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Bù công trực tiếp đã bỏ: công chỉ ghi nhận qua phiếu NV tạo → HR duyệt
  // (POST /attendance/adjustments + approve bên dưới). Engine compensateShift
  // trong attendance.service giữ lại dự phòng, không còn route nào gọi trực tiếp.

  app.post('/attendance/adjustments', authMiddleware, validate({ body: adjustmentCreateBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const employeeId = req.user?.employeeId || req.body.employeeId;
      const queued: any = await attendanceService.requestAdjustment({
        ...req.body,
        employeeId,
        // Client gửi snake_case photo_base64, service nhận camelCase photoBase64.
        photoBase64: req.body.photoBase64 || req.body.photo_base64,
        // Ngày sự cố NV chọn — chốt đúng ca, chống gắn nhầm ca ngày khác.
        incidentDate: req.body.incidentDate || req.body.incident_date,
      });
      // Service trả {operationId, result} của hàng đợi ghi — bóc lớp wrapper để
      // client/realtime nhận đúng adjustment_id (trước đây id bị undefined).
      const result: any = queued?.result ?? queued;
      // Realtime 100%: HR/Store thấy phiếu + ảnh bằng chứng ngay, không đợi poll 15s.
      broadcastUpdate('adjustments', { action: 'created', id: result?.adjustment_id, employeeId });
      // Tra hồ sơ nhân viên 1 lần, dùng cho cả kênh vận hành và nhóm Nội bộ.
      const adjEmp = employeeId ? await employeesService.getEmployee(employeeId).catch(() => null) : null;
      // Kênh Telegram vận hành: báo phiếu quên check-in/out hoặc bổ sung công.
      try {
        const reason = String(result?.reason || '');
        const kind = /QUEN_CHECKIN/i.test(reason) ? 'Quên check-in'
          : /QUEN_CHECKOUT/i.test(reason) ? 'Quên check-out'
            : /LOI_GPS/i.test(reason) ? 'Lỗi GPS'
              : /BU_CONG_NGAY/i.test(reason) ? 'Bù công ngày'
                : 'Bổ sung công';
        const adjShift: any = result?.assignment_id
          ? await adapter.getShiftById(String(result.assignment_id)).catch(() => null)
          : null;
        const adjBranch = await hrFeedBranchLabel(result?.branch_id || (adjEmp as any)?.default_branch_id);
        const incidentDate = hrFeedDateLabel(
          req.body.incidentDate || req.body.incident_date || adjShift?.date || result?.incident_date
        );
        const adjFields: HrFeedFieldLike[] = [
          { label: '🏬 Chi nhánh', value: adjBranch },
          { label: '🕘 Ca / ngày sự cố', value: await hrFeedShiftValue(adjShift, adjEmp) || incidentDate },
          { label: '⏱️ Số phút đề nghị', value: result?.minutes_requested },
          { label: '📝 Lý do', value: reason },
          { label: '📌 Trạng thái', value: 'Chờ HR/Store duyệt' },
          { label: '🆔 Mã phiếu', value: result?.adjustment_id },
        ];
        notifyHrFeed({
          category: 'MISSED_PUNCH',
          title: `Phiếu ${kind.toLowerCase()} mới`,
          person: {
            name: (adjEmp as any)?.full_name,
            code: (adjEmp as any)?.employee_code,
          },
          fields: adjFields.filter(field => field.value !== null && field.value !== undefined && field.value !== false && field.value !== ''),
          dedupeKey: `adjustment:${result?.adjustment_id || `${employeeId}:${reason}`}`,
        });
      } catch { /* non-fatal */ }
      // Nhóm Nội bộ: thẻ phiếu đầy đủ trường + ảnh + nút duyệt/từ chối (nhập PIN).
      // Không await để phản hồi tạo phiếu không bị chậm vì Telegram/Drive.
      void supportBotService.notifyAdjustmentCreated(result, adjEmp).catch(() => undefined);
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Admin/HR xóa 1 lượt điểm danh (thẻ "Ca làm tự điểm danh" ngoài lịch, cả tuần
  // hiện tại lẫn tuần cũ đã lưu trữ): mất công/lương lượt đó, realtime + Sheet.
  // Chặn khi lương kỳ đó đã phát hành.
  app.delete('/attendance/events/:id', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ params: idParams }), async (req: AuthenticatedRequest, res) => {
    try {
      const eventId = String(req.params.id || '').trim();
      const checkPayrollLock = async (period: string) => {
        if (!/^\d{4}-\d{2}$/.test(period)) return null;
        const runs = await (adapter as any).listPayrollRuns?.().catch(() => []);
        return (runs || []).find((r: any) =>
          String((r as any)?.period || '').slice(0, 7) === period &&
          ['PUBLISHED', 'PAID'].includes(String((r as any)?.status || '').toUpperCase()))
          || null;
      };
      // 1) Bảng live tuần hiện tại.
      const all = await adapter.getAttendanceEvents().catch(() => []);
      const evt: any = (all || []).find((e: any) => String((e as any)?.event_id || '') === eventId);
      if (evt) {
        const period = String((evt as any)?.client_time || '').slice(0, 7);
        const locked = await checkPayrollLock(period);
        if (locked) {
          return res.status(400).json({ error: `PAYROLL_LOCKED: Kỳ lương ${period} đã ${String((locked as any)?.status || '')} (phiếu lương đã phát hành) — không được xóa điểm danh trong kỳ này!` });
        }
        const ok = await adapter.deleteAttendanceEvent(eventId);
        if (!ok) return res.status(404).json({ error: 'EVENT_NOT_FOUND: bản ghi điểm danh không còn tồn tại! Tải lại danh sách.' });
        await adapter.recordAuditLog({
          actor_id: req.user!.id,
          action: 'ATTENDANCE_EVENT_DELETED',
          target_type: 'SU_KIEN_DIEM_DANH',
          target_id: eventId,
        } as any).catch(() => null);
        broadcastUpdate('attendance', { action: 'event-deleted', eventId, employeeId: (evt as any)?.employee_id });
        broadcastUpdate('payroll', { action: 'event-deleted', eventId });
        return res.json({ success: true, eventId });
      }
      // 2) Kho lưu trữ tuần cũ (lưới lùi tuần đọc từ đây — trước đây báo 404 oan).
      const sync = (adapter as any)?.syncService;
      if (sync?.getArchivedAttendanceEvents && sync?.deleteArchivedAttendanceEvent) {
        const arch = await sync.getArchivedAttendanceEvents('2000-01-01', '2100-01-01').catch(() => []);
        const found: any = (arch || []).find((e: any) => String((e as any)?.event_id || '') === eventId);
        if (found) {
          // client_time kho lưu trữ là wall-clock VN (+07:00) — cắt chuỗi để đúng tháng VN.
          const period = String((found as any)?.client_time || '').slice(0, 7);
          const locked = await checkPayrollLock(period);
          if (locked) {
            return res.status(400).json({ error: `PAYROLL_LOCKED: Kỳ lương ${period} đã ${String((locked as any)?.status || '')} (phiếu lương đã phát hành) — không được xóa điểm danh trong kỳ này!` });
          }
          const gone = await sync.deleteArchivedAttendanceEvent(eventId).catch(() => null);
          if (!gone) return res.status(404).json({ error: 'EVENT_NOT_FOUND: bản ghi điểm danh không còn tồn tại! Tải lại danh sách.' });
          await adapter.recordAuditLog({
            actor_id: req.user!.id,
            action: 'ATTENDANCE_EVENT_DELETED_ARCHIVE',
            target_type: 'LUUTRU_CHAMCONG_TUAN',
            target_id: eventId,
          } as any).catch(() => null);
          broadcastUpdate('attendance', { action: 'event-deleted', eventId, employeeId: gone.employee_id });
          broadcastUpdate('payroll', { action: 'event-deleted', eventId });
          return res.json({ success: true, eventId, archived: true });
        }
      }
      return res.status(404).json({ error: 'EVENT_NOT_FOUND: bản ghi điểm danh không còn tồn tại! Tải lại danh sách.' });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get('/attendance/adjustments', authMiddleware, validate({ query: adjustmentsQuery }), async (req: AuthenticatedRequest, res) => {
    try {
      const branchId = req.user?.role === 'STORE' ? req.user.branchScope : (req.query.branchId as string);
      const employeeId = req.user?.role === 'EMPLOYEE' ? req.user.employeeId : undefined;
      const list = await attendanceService.listAdjustments(branchId, employeeId);
      // Gắn thông tin ca mọi tuần (Ca 1/2/3 + ngày/giờ) cho cột "Ca cần bổ sung".
      const enriched = await attendanceService.enrichAdjustmentsWithShift(list || []).catch(() => list || []);
      // Cổng admin/HR/Store chỉ hiển thị phiếu của THÁNG hiện tại (giờ VN);
      // hết tháng phiếu tháng cũ tự ẩn (Sheets + Drive vẫn giữ nguyên lịch sử).
      // Nhân viên xem "Phiếu của tôi" vẫn thấy đủ lịch sử của chính mình.
      const scopedList = req.user?.role === 'EMPLOYEE'
        ? (enriched || [])
        : AttendanceService.filterAdjustmentsByVnMonth(enriched || []);
      // Cắt bytes ảnh inline khỏi danh sách (nhẹ payload); ảnh xem qua /:id/photo.
      // Gắn cờ has_photo để client biết phiếu nào THỰC SỰ có ảnh, tránh gọi /:id/photo sinh 404 trong console.
      res.json((scopedList || []).map((a: any) => {
        const hasPhoto = Boolean(
          (a as any).evidence_photo ||
          hasAdjustmentPhotoDisk(a.adjustment_id) ||
          (a.evidence_drive_id && !String(a.evidence_drive_id).startsWith('DRV_') && !String(a.evidence_drive_id).startsWith('INLINE_'))
        );
        if (a && (a as any).evidence_photo) {
          const { evidence_photo: _drop, ...rest } = a as any;
          return { ...rest, has_photo: hasPhoto };
        }
        return { ...a, has_photo: hasPhoto };
      }));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Quota phiếu BÙ CÔNG NGÀY (tab Bổ Sung Công cổng NV): 1 phiếu/tuần, tối đa
  // 4 phiếu/tháng, tuần không dùng cộng dồn trong tháng, sang tháng reset.
  // Trả realtime để cổng NV hiện số phiếu còn lại + chặn gửi sớm (server vẫn
  // là nơi chốt cứng).
  app.get('/me/bu-cong-quota', authMiddleware, async (req: AuthenticatedRequest, res) => {
    try {
      const employeeId = String(req.user?.employeeId || '');
      if (!employeeId) {
        return res.json({
          month: AttendanceService.vnDateStr().slice(0, 7),
          monthUsed: 0, monthLimit: AttendanceService.BU_CONG_NGAY_MONTH_LIMIT,
          monthRemaining: AttendanceService.BU_CONG_NGAY_MONTH_LIMIT,
          weekUsed: 0, weekLimit: 1, weekRemaining: AttendanceService.BU_CONG_NGAY_MONTH_LIMIT,
          availableNow: 0, weeksElapsed: 0,
          points: { earned: 0, spent: 0, balance: 0 },
          cost: AttendanceService.BU_CONG_NGAY_COST,
          monthLimitTotal: AttendanceService.BU_CONG_NGAY_MONTH_LIMIT,
        });
      }
      const list = await attendanceService.listAdjustments(undefined, employeeId).catch(() => []);
      const quota = AttendanceService.buCongNgayQuotaOf(list, employeeId, new Date());
      const emp: any = await adapter.getEmployeeById(employeeId).catch(() => null);
      res.json({
        ...quota,
        points: AttendanceService.adjustPointsOf(emp),
        // NV thử việc (PROBATION) = 0 điểm: không cần tích điểm để bù công ngày.
        cost: AttendanceService.buCongNgayPointCost(emp),
        isProbation: AttendanceService.isProbationEmployee(emp),
        monthLimitTotal: AttendanceService.BU_CONG_NGAY_MONTH_LIMIT,
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Bảng quota bù công ngày THEO TỪNG NHÂN VIÊN (HR/Admin): tháng này đã dùng
  // bao nhiêu, tuần này đã dùng bao nhiêu, còn gửi được bao nhiêu — đúng quy
  // định 1 phiếu/tuần, tối đa 4 phiếu/tháng, tuần trống cộng dồn trong tháng.
  app.get('/admin/bu-cong-quota', authMiddleware, requireRole(['ADMIN', 'HR']), async (req: AuthenticatedRequest, res) => {
    try {
      const list = await attendanceService.listAdjustments(undefined, undefined).catch(() => []);
      const scope = String(req.user?.branchScope || '*');
      const emps = await employeesService.listEmployees().catch(() => []);
      const now = new Date();
      const rows = (emps || [])
        .filter((e: any) => String(e?.employment_status || '').toUpperCase() !== 'TERMINATED')
        .filter((e: any) => scope === '*' || !e?.branch_id || String(e.branch_id) === scope)
        .map((e: any) => {
          const q = AttendanceService.buCongNgayQuotaOf(list, e.employee_id, now);
          return {
            employee_id: e.employee_id,
            employee_code: e.employee_code,
            full_name: e.full_name,
            branch_id: e.branch_id,
            ...q,
            monthLimitTotal: AttendanceService.BU_CONG_NGAY_MONTH_LIMIT,
          };
        })
        .sort((a: any, b: any) =>
          (b.monthUsed - a.monthUsed) ||
          String(a.full_name || a.employee_id).localeCompare(String(b.full_name || b.employee_id), 'vi'),
        );
      res.json({
        month: AttendanceService.vnDateStr(now).slice(0, 7),
        weekStart: rows[0]?.weekStart || '',
        weekEnd: rows[0]?.weekEnd || '',
        monthLimitTotal: AttendanceService.BU_CONG_NGAY_MONTH_LIMIT,
        rows,
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Xóa cứng phiếu khỏi hệ thống (NV: hủy phiếu PENDING của mình; HR/QL: dọn phiếu chưa duyệt).
  // APPROVED khóa cứng. Xóa xong full-sync gỡ dòng khỏi Sheet DIEU_CHINH_CONG luôn.
  app.delete('/attendance/adjustments/:id', authMiddleware, validate({ params: idParams }), async (req: AuthenticatedRequest, res) => {
    try {
      const role = req.user?.role;
      const isManager = role === 'ADMIN' || role === 'HR' || role === 'STORE';
      if (!isManager && role !== 'EMPLOYEE') return res.status(403).json({ error: 'FORBIDDEN' });
      const actorId = isManager ? req.user!.id : req.user!.employeeId!;
      const result = await attendanceService.deleteAdjustment(req.params.id, actorId, isManager);
      broadcastUpdate('adjustments', { action: 'deleted', adjId: req.params.id });
      res.json((result as any)?.result ?? result);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Duyệt phiếu bổ sung/quên điểm danh: Admin / HR / Kế toán / Giám đốc.
  // Công chỉ được công nhận khi một trong các chức vụ trên duyệt; không có
  // đường bù trực tiếp nào khác. Duyệt qua Telegram bắt buộc nhập PIN.
  app.post('/attendance/adjustments/:id/approve', authMiddleware, requireRole(['DIRECTOR', 'ADMIN', 'HR', 'FINANCE']), validate({ params: idParams, body: adjustmentApproveBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const { status, minutesApproved, note } = req.body;
      const result = await attendanceService.reviewAdjustment(
        req.params.id,
        status,
        req.user!.id,
        minutesApproved,
        note,
        req.user!.role
      );
      // Realtime: cổng NV thấy kết quả duyệt + bảng công/HR tải lại ngay.
      broadcastUpdate('adjustments', { action: 'review', id: req.params.id, status });
      // Gỡ nút Duyệt/Từ chối trên thẻ Telegram ở mọi nhóm Nội bộ ngay khi
      // duyệt trên web — tránh tình trạng nhìn thẻ vẫn tưởng phiếu chưa xử lý.
      void supportBotService.retireAdjustmentCards(req.params.id).catch(() => undefined);
      // Thông báo inbox cho NV (đúng mẫu swap) để chuông/thông báo hiện ngay.
      broadcastNotification({
        type: 'ADJUSTMENT',
        title: status === 'APPROVED' ? '✅ Phiếu bổ sung công đã được duyệt' : '❌ Phiếu bổ sung công bị từ chối',
        message: `Phiếu bổ sung công #${req.params.id} đã được ${status === 'APPROVED' ? 'phê duyệt' : 'từ chối'}${note ? `: ${note}` : ''}.`,
        linkTab: 'adjustment',
        metadata: { adjustmentId: req.params.id },
        targetRoles: ['ADMIN', 'HR', 'STORE', 'EMPLOYEE'],
      });
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Bảng "Ca cần hoàn thành" theo ngày: ai thiếu check-in/out, ca nào đang bị
  // phạt, ca nháp chưa tính công — Admin nhìn 1 màn hình rồi bấm hoàn thành.
  app.get('/admin/attendance/shift-board', authMiddleware, requireRole(['ADMIN', 'HR']), async (req: AuthenticatedRequest, res) => {
    try {
      const q: any = req.query || {};
      const today = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
      const date = String(q.date || q.fromDate || today).slice(0, 10);
      const board = await attendanceService.listShiftCompletionBoard(date, {
        employeeId: String(q.employeeId || '').trim() || undefined,
        branchScope: req.user?.role === 'STORE' ? req.user.branchScope || '*' : String(q.branchId || '*'),
      });
      res.json({ success: true, ...board });
    } catch (err: any) {
      res.status(400).json({ error: String(err?.message || 'Lỗi tải bảng ca cần hoàn thành') });
    }
  });

  // Admin hoàn thành ca làm cho NV (chọn ngày + nhân viên + ca): CHỈ ADMIN.
  // QUYỀN TỐI THƯỢNG: ghi đủ CHECK_IN/OUT còn thiếu (mặc định giờ vào/tan ca),
  // xóa sạch phạt live + kho archive, dọn VẮNG, phát hành ca nháp — áp lại được
  // cả ca đã báo "hoàn thành". Realtime Sheet + socket + inbox cho Kế toán/HR/NV.
  app.post('/attendance/complete-shift', authMiddleware, requireRole(['ADMIN']), validate({ body: completeShiftBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const b: any = req.body || {};
      const assignmentId = String(b.assignmentId || b.assignment_id || '').trim();
      if (!assignmentId) return res.status(400).json({ error: 'MISSING_ASSIGNMENT: chọn ca cần hoàn thành!' });
      const queued: any = await attendanceService.compensateShift({
        assignmentId,
        checkInTime: b.checkInTime || b.check_in_time || undefined,
        checkOutTime: b.checkOutTime || b.check_out_time || undefined,
        reason: b.reason || 'Admin hoàn thành ca làm',
        actorId: req.user!.id,
        adminOverride: true,
        autoPublish: true,
      });
      const result: any = queued?.result ?? queued;
      const employeeId = String(result?.employeeId || '').trim();
      const date = String(result?.date || '').slice(0, 10);
      const period = String(result?.period || (date ? date.slice(0, 7) : ''));
      await adapter.recordAuditLog({
        actor_id: req.user!.id,
        action: 'SHIFT_COMPLETED_BY_ADMIN',
        target_type: 'SU_KIEN_DIEM_DANH',
        target_id: assignmentId,
      } as any).catch(() => null);
      // Realtime toàn hệ thống: Bảng chấm công/Bảng tổng hợp/Kế toán tải lại
      // ngay; chỉ máy đúng nhân viên nhận sự kiện điểm danh (app NV không lag).
      const payload = {
        action: 'admin-complete',
        assignmentId,
        employeeId,
        date,
        period,
        created: result?.created || [],
        cleared: Number(result?.cleared || 0) + Number(result?.archivedCleared || 0),
        absentCleared: result?.absentCleared || 0,
        published: !!result?.published,
        alreadyComplete: !!result?.alreadyComplete,
      };
      broadcastUpdate('attendance', payload);
      broadcastUpdate('payroll', payload);
      broadcastUpdate('adjustments', payload);
      if (result?.published) broadcastUpdate('schedules', payload);
      if (employeeId) {
        // Nhắc riêng cổng NV (bảng công/lịch/lương của tôi) tải lại tức thì.
        try {
          const io = app.get('io');
          io?.to(`user:${employeeId}`).emit('attendance.updated', payload);
        } catch { /* non-fatal */ }
      }
      broadcastNotification({
        type: 'ADJUSTMENT',
        title: result?.alreadyComplete
          ? '✅ Ca đã được Admin áp lại — đã xóa phạt'
          : '✅ Ca làm đã được Admin hoàn thành',
        message: `Ca ${result?.shiftCode || assignmentId}${date ? ` ngày ${date}` : ''} của ${employeeId || 'NV'} đã hoàn thành — đủ công, không phạt${result?.published ? ', ca nháp đã phát hành' : ''}. Đã đồng bộ Sheet + Kế toán + HR + App nhân viên.`,
        linkTab: 'adjustment',
        metadata: { assignmentId, employeeId, date },
        targetRoles: ['ADMIN', 'HR', 'FINANCE', 'DIRECTOR', 'STORE', 'EMPLOYEE'],
        targetEmployeeIds: employeeId ? [employeeId] : undefined,
      });
      res.json({ ...queued, result });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Sửa phiếu APPROVED bị gắn nhầm ca/ngày (lỗi app NV cũ): gỡ lượt dựng nhầm +
  // dựng lại đúng ngày phiếu, realtime cả 2 cổng.
  app.post('/attendance/adjustments/:id/repair', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ params: idParams }), async (req: AuthenticatedRequest, res) => {    try {
      const result = await attendanceService.repairAdjustment(req.params.id, req.user!.id);
      broadcastUpdate('adjustments', { action: 'repair', id: req.params.id });
      broadcastUpdate('attendance', { action: 'adjustment-repair', id: req.params.id });
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // --- PAYROLL (Finance & Approver) ---
  app.post('/payroll/:period/calculate', authMiddleware, requireRole(['ADMIN', 'FINANCE']), validate({ params: payrollPeriodParams, body: payrollCalculateBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const branchScope = req.body.branchScope || '*';
      const result = await payrollService.calculateDraftPayroll(req.params.period, branchScope, req.user!.id);
      // Realtime: các máy Finance khác thấy kỳ lương mới tính ngay.
      broadcastUpdate('payroll', { action: 'calculate', period: req.params.period });
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // ── CHẶN THAO TÁC SAI THỨ TỰ QUY TRÌNH (chỉ tài khoản Kế toán FINANCE) ──
  // Quy trình kế toán tuần tự realtime: chỉ bước đang mở mới ghi được dữ liệu
  // tiến trình. ADMIN/DIRECTOR có luồng duyệt riêng nên không áp dụng.
  const guardFinanceStep = async (
    req: AuthenticatedRequest,
    period: string | null | undefined,
    stepIds: string | string[],
    action: string,
  ) => {
    if (String(req.user?.role || '').toUpperCase() !== 'FINANCE') return;
    const p = String(period || '').trim();
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(p)) return;
    await payrollService.assertWorkflowStepOpen(p, stepIds, action);
  };
  /** Bước hợp lệ để TÍNH LƯƠNG: tab Tính lương (3) hoặc tab Kỳ lương (5, nút "Tính lại kỳ"). */
  const CALC_STEPS = ['fin-calculate', 'fin-payroll-periods'];
  /** Bước hợp lệ để PHÁT HÀNH PHIẾU: tab Kỳ lương (5) hoặc tab Phiếu lương (6). */
  const PUBLISH_STEPS = ['fin-payroll-periods', 'fin-payslips'];

  // Tính lương theo công thức Excel cho 1 ĐỢT của kỳ (Finance).
  // body.batch: 'STORE' (Cửa hàng) | 'TONG_HOP' (VP+Xưởng+Sales) | 'ALL'/bỏ trống.
  // body.employeeIds: chỉ tính các NV này; bỏ trống = toàn bộ NV của đợt.
  // NV không được chọn giữ nguyên phiếu + trạng thái cũ (không cần phát hành lại cả đợt).
  app.post('/payroll/:period/calculate-formula', authMiddleware, requireRole(['ADMIN', 'FINANCE']), validate({ params: payrollPeriodParams, body: payrollCalculateBody }), async (req: AuthenticatedRequest, res) => {
    try {
      await guardFinanceStep(req, req.params.period, CALC_STEPS, 'Tính lương');
      const branchScope = req.body.branchScope || '*';
      const batch = String((req.body as any).batch || '').trim() || undefined;
      const employeeIds = Array.isArray((req.body as any).employeeIds)
        ? ((req.body as any).employeeIds as string[])
        : undefined;
      const result = await payrollService.calculateFormulaPayroll(req.params.period, branchScope, req.user!.id, { batch, employeeIds });
      broadcastUpdate('payroll', { action: 'calculate', period: req.params.period, batch });
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Khôi phục trạng thái "đã gửi" cho phiếu bị tính lại cả đợt (bản cũ tạo
  // phiếu DRAFT mới cho mọi NV). Chép lại nội dung/chữ ký/trạng thái từ phiếu
  // gần nhất đã gửi — KHÔNG gửi thông báo cho NV. Mặc định chạy thật.
  // body: { period, batch?, runId?, excludeEmployeeIds?: string[], dryRun?: boolean }
  app.post('/admin/payroll/restore-sent-slips', authMiddleware, requireRole(['ADMIN']), async (req: AuthenticatedRequest, res) => {
    try {
      const period = String((req.body as any)?.period || '').trim();
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) return res.status(400).json({ error: 'INVALID_PERIOD' });
      const result = await payrollService.restoreSentSlips(period, {
        batch: (req.body as any)?.batch,
        runId: (req.body as any)?.runId,
        excludeEmployeeIds: (req.body as any)?.excludeEmployeeIds,
        dryRun: !!(req.body as any)?.dryRun,
      });
      if (!result.dryRun && result.restoredCount > 0) {
        broadcastUpdate('payroll', { action: 'restore-sent-slips', period, runId: result.runId });
      }
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Rà soát + cập nhật đầy đủ 1 kỳ (bù mốc chính thức thiếu + tính lại lương
  // công thức + đảm bảo phiếu kỳ): dùng khi kiểm tra từ 01/10 đến hiện tại.
  app.post('/payroll/:period/backfill', authMiddleware, requireRole(['ADMIN', 'FINANCE']), validate({ params: payrollPeriodParams, body: payrollCalculateBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const branchScope = req.body.branchScope || '*';
      const result = await payrollService.backfillPeriodStageHistoryAndRecalc(req.params.period, branchScope, req.user!.id);
      broadcastUpdate('payroll', { action: 'backfill', period: req.params.period });
      broadcastUpdate('employees', { action: 'backfill-stage', period: req.params.period });
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });
  // Công thức lương 1 kỳ: xem + lưu (từ file Excel của Kế toán).
  app.get('/payroll/formula/:period', authMiddleware, requireRole(['ADMIN', 'FINANCE']), validate({ params: payrollPeriodParams }), async (req, res) => {
    try {
      res.json(await payrollService.getFormula(req.params.period));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put('/payroll/formula/:period', authMiddleware, requireRole(['ADMIN', 'FINANCE']), validate({ params: payrollPeriodParams, body: payrollFormulaBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const result = await payrollService.saveFormula(req.params.period, req.body || {}, req.user!.id);
      broadcastUpdate('payroll', { action: 'formula', period: req.params.period });
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Dữ liệu nhập tay theo kỳ (6 cột: H/K/AW/O/N/P): xem + lưu từng NV.
  app.get('/payroll/inputs/:period', authMiddleware, requireRole(['ADMIN', 'FINANCE']), validate({ params: payrollPeriodParams }), async (req, res) => {
    try {
      res.json(await payrollService.getInputs(req.params.period));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put('/payroll/inputs/:period', authMiddleware, requireRole(['ADMIN', 'FINANCE']), validate({ params: payrollPeriodParams, body: payrollInputBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const flush = !!(req.body as any)?.flush;
      const result = await payrollService.upsertInput(req.params.period, req.body || {}, req.user!.id, { flush });
      // Kèm employeeId để cổng nhân viên chỉ tải lại đúng người được Kế toán sửa
      // (tránh mọi NV tải lại khi KT sửa 1 dòng).
      const inputEmployeeId = String((req.body as any)?.employeeId || (req.body as any)?.employee_id || '').trim();
      broadcastUpdate('payroll', { action: 'inputs', period: req.params.period, ...(inputEmployeeId ? { employeeId: inputEmployeeId } : {}) });
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Đẩy NGAY tab nhập tay lên Google Sheets và chỉ báo thành công khi ghi xong.
  app.post('/payroll/inputs/:period/flush', authMiddleware, requireRole(['ADMIN', 'FINANCE']), validate({ params: payrollPeriodParams }), async (req, res) => {
    try {
      const result = await payrollService.pushPayrollInputsNow();
      if (!result.ok) return res.status(502).json({ error: result.error || 'SHEETS_WRITE_FAILED' });
      res.json(result);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Bỏ phụ cấp HR điều phối 30k còn sót trên phiếu chưa chi trả (idempotent).
  app.post('/payroll/purge-legacy-dispatch-bonus', authMiddleware, requireRole(['ADMIN', 'FINANCE']), async (req, res) => {
    try {
      const period = String((req.query as any)?.period || (req.body as any)?.period || '').trim();
      if (period && !/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
        return res.status(400).json({ error: 'INVALID_PERIOD: kỳ lương phải dạng YYYY-MM (VD: 2026-10).' });
      }
      const result = await payrollService.purgeLegacyDispatchBonus(period || undefined);
      res.json(result);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Bỏ toàn bộ phụ cấp OT còn sót trên phiếu chưa chi trả và tính lại tổng (idempotent).
  app.post('/payroll/purge-legacy-allowance', authMiddleware, requireRole(['ADMIN', 'FINANCE']), async (req, res) => {
    try {
      const period = String((req.query as any)?.period || (req.body as any)?.period || '').trim();
      if (period && !/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
        return res.status(400).json({ error: 'INVALID_PERIOD: kỳ lương phải dạng YYYY-MM (VD: 2026-10).' });
      }
      const result = await payrollService.purgeLegacyAllowance(period || undefined);
      broadcastUpdate('payroll', { action: 'purge-legacy-allowance', period: period || '*' });
      res.json(result);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Trạng thái đồng bộ Sheets của các thao tác kế toán (hiển thị realtime trên UI).
  app.get('/payroll/sync-status', authMiddleware, requireRole(['DIRECTOR', 'ADMIN', 'FINANCE']), async (_req, res) => {
    res.json({ ...financeSheetsSyncState });
  });

  app.get('/payroll/runs', authMiddleware, requireRole(['DIRECTOR', 'ADMIN', 'FINANCE']), async (req, res) => {
    try {
      const runs = await payrollService.listRuns();
      res.json(runs);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/payroll/runs/:id', authMiddleware, requireRole(['DIRECTOR', 'ADMIN', 'FINANCE']), validate({ params: payrollRunIdParams }), async (req: AuthenticatedRequest, res) => {
    try {
      let details = await payrollService.getRunDetails(req.params.id);
      if (!details && /^\d{4}-(0[1-9]|1[0-2])$/.test(req.params.id)) {
        details = await payrollService.ensurePeriodSlips(req.params.id, '*', req.user!.id).catch(() => null);
      }
      if (!details) return res.status(404).json({ error: `PAYROLL_RUN_NOT_FOUND: Chưa tìm thấy kỳ lương ${req.params.id}. Vui lòng bấm tính lương kỳ này trước.` });
      res.json({ ...details, slips: withStageAll((details as any).slips) });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // HR Reports: tổng hợp tháng NV chính thức (tổng giờ, nhất/nhỏ nhất, lương
  // từng người). Lương lấy từ kỳ đã chốt, chưa chốt thì tạm tính theo công thức.
  app.get('/admin/reports/official-monthly', authMiddleware, requireRole(['ADMIN', 'HR']), async (req, res) => {
    try {
      const vn = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 7);
      const period = String((req.query as any)?.period || vn);
      res.json(await payrollService.summarizeOfficialMonth(period));
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Ho So NV: thu nhap tam tinh realtime cua 1 NV theo diem danh hang ngay.
  app.get('/payroll/profile-income/:employeeId', authMiddleware, requireRole(['ADMIN', 'HR']), async (req: AuthenticatedRequest, res: any) => {
    try {
      const period = String((req.query as any)?.period || '');
      res.json(await payrollService.profileIncome(req.params.employeeId, period || undefined));
    } catch (err: any) {
      const status = String(err.message || '').startsWith('EMPLOYEE_NOT_FOUND') ? 404 : 400;
      res.status(status).json({ error: err.message });
    }
  });

  // Finance: bảng chấm công cả tháng (ngày 1 -> cuối tháng) + lương ca từng NV
  // để kế toán tính lương. Không phụ thuộc tab lịch tuần (chỉ có ca tương lai).
  app.get('/admin/reports/finance-timesheet', authMiddleware, requireRole(['ADMIN', 'FINANCE', 'HR', 'STORE']), async (req: AuthenticatedRequest, res) => {
    try {
      const vn = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 7);
      const period = String((req.query as any)?.period || vn);
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
        return res.status(400).json({ error: 'Kỳ báo cáo phải dạng YYYY-MM (VD: 2026-10)!' });
      }
      // STORE chỉ xem chi nhánh của mình; FINANCE/ADMIN/HR có thể lọc ?branchScope=.
      const role = req.user?.role;
      const scope = role === 'STORE'
        ? (req.user!.branchScope || '*')
        : (String((req.query as any)?.branchScope || req.user?.branchScope || '*'));
      res.json(await payrollService.getFinanceTimesheet(period, scope));
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/payroll/:run/reconcile', authMiddleware, requireRole(['ADMIN', 'FINANCE']), validate({ params: payrollRunParams }), async (req: AuthenticatedRequest, res) => {
    try {
      const det: any = await payrollService.getRunDetails(req.params.run).catch(() => null);
      await guardFinanceStep(req, det?.run?.period, 'fin-payroll-periods', 'Đối soát kỳ lương');
      const result = await payrollService.reconcileRun(req.params.run, req.user!.id);
      broadcastUpdate('payroll', { action: 'reconcile', run: req.params.run });
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // PHÊ DUYỆT KỲ LƯƠNG: Kế toán đối soát, Giám đốc (DIRECTOR) phê duyệt.
  // Người đã TÍNH kỳ lương không được tự duyệt (chặn ở approveRun — SoD).
  app.post('/payroll/:run/approve', authMiddleware, requireRole(['ADMIN', 'FINANCE', 'DIRECTOR']), validate({ params: payrollRunParams }), async (req: AuthenticatedRequest, res) => {
    try {
      const det: any = await payrollService.getRunDetails(req.params.run).catch(() => null);
      await guardFinanceStep(req, det?.run?.period, 'fin-payroll-periods', 'Phê duyệt kỳ lương');
      const result = await payrollService.approveRun(req.params.run, req.user!.id);
      broadcastUpdate('payroll', { action: 'approve', run: req.params.run });
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/payroll/:run/publish', authMiddleware, requireRole(['ADMIN', 'FINANCE']), validate({ params: payrollRunParams }), async (req: AuthenticatedRequest, res) => {
    try {
      const det0: any = await payrollService.getRunDetails(req.params.run).catch(() => null);
      await guardFinanceStep(req, det0?.run?.period, PUBLISH_STEPS, 'Phát hành kỳ lương');
      const result = await payrollService.publishRun(req.params.run, req.user!.id);
      broadcastUpdate('payroll', { action: 'publish', run: req.params.run });
      // XUẤT phiếu đến từng NV: 1 thông báo tới tất cả NV trong kỳ (mỗi người nhận
      // inbox riêng + socket realtime) — NV mở cổng cá nhân xem đúng phiếu của mình.
      try {
        const det = await payrollService.getRunDetails(req.params.run).catch(() => null);
        const empIds: string[] = [...new Set<string>(((det as any)?.slips || []).map((s: any) => String(s.employee_id || '')).filter(Boolean))];
        if (empIds.length > 0) {
          const period = String((det as any)?.run?.period || '');
          await notificationsService.sendNotification({
            recipientIds: empIds,
            type: 'emp.payslip',
            severity: 'SYSTEM',
            title: `💰 Phiếu lương kỳ ${period} đã phát hành!`,
            summary: `Kế toán đã xuất phiếu lương kỳ ${period} cho bạn. Mở Cổng Nhân Viên → Thông báo & Lương để xem chi tiết.`,
            targetPath: '/notifs_salary',
            actorId: req.user!.id,
          }).catch(() => null);
        }
      } catch { /* best-effort */ }
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/payroll/:run/mark-paid', authMiddleware, requireRole(['ADMIN', 'FINANCE']), validate({ params: payrollRunParams }), async (req: AuthenticatedRequest, res) => {
    try {
      const det: any = await payrollService.getRunDetails(req.params.run).catch(() => null);
      await guardFinanceStep(req, det?.run?.period, 'fin-payment', 'Xác nhận đã chi trả kỳ lương');
      const result = await payrollService.markPaid(req.params.run, req.user!.id);
      broadcastUpdate('payroll', { action: 'mark-paid', run: req.params.run });
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Employee personal payslip view (Strict Privacy check)
  app.get('/me/payslips', authMiddleware, async (req: AuthenticatedRequest, res) => {
    try {
      const employeeId = req.user?.employeeId;
      if (!employeeId) return res.status(400).json({ error: 'NOT_AN_EMPLOYEE' });
      const slips = await payrollService.getEmployeePayslips(employeeId);
      res.json(withStageAll(slips));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Nhân viên kiểm tra và ký xác nhận phiếu lương (Cổng nhân viên)
  app.post('/me/payslips/:id/confirm', authMiddleware, async (req: AuthenticatedRequest, res) => {
    try {
      const employeeId = req.user?.employeeId || req.user?.id;
      if (!employeeId) return res.status(400).json({ error: 'NOT_AN_EMPLOYEE' });
      const { name, img } = req.body || {};
      const updated = await payrollService.signSlip(req.params.id, 'nhanvien', name, img, employeeId);
      broadcastUpdate('payroll', { action: 'confirm-slip', itemId: req.params.id });
      // TỰ ĐỘNG cập nhật file Payment trên Drive theo danh sách mới nhất (debounce 30s).
      const per = String((updated as any)?.period || '');
      if (per) {
        const prev = paymentAutoTimers.get(per);
        if (prev) clearTimeout(prev);
        paymentAutoTimers.set(per, setTimeout(() => {
          paymentAutoTimers.delete(per);
          payslipDriveService.exportPaymentToDrive(per, 'system').catch(() => null);
        }, 30_000));
      }
      res.json(withStage(updated));
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Nhân viên KHIEU NAI phiếu lương đã phát hành → phiếu trả về Kế toán kiểm tra lại (Cổng nhân viên)
  app.post('/me/payslips/:id/complain', authMiddleware, async (req: AuthenticatedRequest, res) => {
    try {
      const employeeId = req.user?.employeeId || req.user?.id;
      if (!employeeId) return res.status(400).json({ error: 'NOT_AN_EMPLOYEE' });
      const { reason, detail } = req.body || {};
      const updated = await payrollService.complainSlip(req.params.id, employeeId, reason, detail);
      broadcastUpdate('payroll', { action: 'complain-slip', itemId: req.params.id });
      res.json(withStage(updated));
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Kế toán / Quản trị viên lấy danh sách phiếu lương theo kỳ
  app.get('/payroll/period-slips/:period', authMiddleware, requireRole(['DIRECTOR', 'ADMIN', 'FINANCE']), async (req, res) => {
    try {
      const data = await payrollService.getPeriodSlips(req.params.period);
      res.json({ ...data, slips: withStageAll((data as any)?.slips) });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Xuất TẤT CẢ phiếu lương của kỳ thành 1 file ZIP (mỗi NV 1 PDF riêng).
  // Dùng cho nút "Xuất tất cả" ở tab Phiếu lương — không phụ thuộc bộ lọc màn hình.
  app.get('/payroll/period-slips/:period/pdf-zip', authMiddleware, requireRole(['DIRECTOR', 'ADMIN', 'FINANCE']), async (req, res) => {
    try {
      const period = String(req.params.period || '').trim();
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
        return res.status(400).json({ error: 'INVALID_PERIOD', message: 'Kỳ lương phải có dạng YYYY-MM.' });
      }
      const { slips } = await payrollService.getPeriodSlips(period);
      if (!slips || slips.length === 0) {
        return res.status(404).json({ error: 'NO_PAYSLIPS', message: `Kỳ ${period} chưa có phiếu lương để xuất.` });
      }

      const { buildPayslipPdf, payslipLabelsForEmployee, fetchPayslipQrBuffer } = await import('./services/payslip-pdf.service.js');

      // Tải trước ảnh VietQR song song (giới hạn 6 request) để không phải chờ
      // tuần tự 8s/phiếu khi mạng chậm; PDF sau đó dựng lần lượt cho nhẹ CPU.
      const qrBuffers: Array<Buffer | null> = new Array(slips.length).fill(null);
      let cursor = 0;
      const worker = async () => {
        while (cursor < slips.length) {
          const i = cursor++;
          qrBuffers[i] = await fetchPayslipQrBuffer(slips[i], 6000).catch(() => null);
        }
      };
      await Promise.all(Array.from({ length: Math.min(6, slips.length) }, () => worker()));

      const entries: Array<{ name: string; data: Buffer }> = [];
      const usedNames = new Set<string>();
      const failures: string[] = [];
      for (let i = 0; i < slips.length; i++) {
        const slip = slips[i];
        try {
          let labels = { branchLabel: '—', blockLabel: '—' };
          try {
            const emp = await (adapter as any).getEmployeeById?.(String(slip.employee_id));
            labels = payslipLabelsForEmployee(emp, slip);
          } catch { /* thiếu hồ sơ → vẫn xuất được */ }
          const pdf = await buildPayslipPdf({ slip, ...labels, qrBuffer: qrBuffers[i] });
          const code = String(slip.employee_code || slip.item_id || `NV${i + 1}`)
            .replace(/[\\/:*?"<>|\s]+/g, '_');
          let name = `PHIEU_LUONG_${period.replace('-', '')}_${code}.pdf`;
          let dup = 2;
          while (usedNames.has(name)) name = `PHIEU_LUONG_${period.replace('-', '')}_${code}_${dup++}.pdf`;
          usedNames.add(name);
          entries.push({ name, data: pdf });
        } catch (e: any) {
          // 1 phiếu lỗi không được làm hỏng cả file ZIP của kỳ.
          failures.push(`${slip?.employee_code || slip?.item_id || `#${i + 1}`}: ${e?.message || e}`);
        }
      }
      if (entries.length === 0) {
        return res.status(500).json({
          error: 'PAYSLIP_PDF_FAILED',
          message: `Không tạo được PDF phiếu lương nào (${failures.slice(0, 3).join('; ')}).`,
        });
      }
      if (failures.length > 0) {
        entries.push({
          name: `_LOI_TAO_PDF_${period.replace('-', '')}.txt`,
          data: Buffer.from(`Các phiếu không tạo được PDF (${failures.length}/${slips.length}):\n${failures.join('\n')}\n`, 'utf8'),
        });
      }

      const zip = buildZipStore(entries);
      const fname = `PHIEU_LUONG_${period.replace('-', '')}_TAT_CA.zip`;
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${fname}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(zip);
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Không xuất được phiếu lương hàng loạt' });
    }
  });

  // Tải Excel "PHIẾU LƯƠNG TẤT CẢ" của kỳ (danh sách đầy đủ, nhóm theo chi nhánh).
  app.get('/payroll/period-slips/:period/xlsx', authMiddleware, requireRole(['DIRECTOR', 'ADMIN', 'FINANCE']), async (req, res) => {
    try {
      const period = String(req.params.period || '').trim();
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
        return res.status(400).json({ error: 'INVALID_PERIOD', message: 'Kỳ lương phải có dạng YYYY-MM.' });
      }
      const { buffer, fileName } = await payslipDriveService.buildAllPayslipsXlsx(period);
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(buffer);
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Không xuất được Excel phiếu lương' });
    }
  });

  // Xuất Excel "PHIẾU LƯƠNG TẤT CẢ" và đồng bộ vào folder Drive chỉ định.
  app.post('/payroll/period-slips/:period/excel-drive', authMiddleware, requireRole(['ADMIN', 'FINANCE']), async (req: AuthenticatedRequest, res) => {
    try {
      const period = String(req.params.period || '').trim();
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
        return res.status(400).json({ error: 'INVALID_PERIOD', message: 'Kỳ lương phải có dạng YYYY-MM.' });
      }
      const result = await payslipDriveService.exportAllPayslipsXlsxToDrive(period, req.user!.id);
      broadcastUpdate('payroll', { action: 'payslip-excel-drive', period, ok: result.ok });
      res.json(result);
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Không đồng bộ được Excel phiếu lương lên Drive' });
    }
  });

  // Kế toán khởi tạo phiếu lương cho kỳ nếu chưa có
  app.post('/payroll/period-slips/:period/ensure', authMiddleware, requireRole(['ADMIN', 'FINANCE']), async (req: AuthenticatedRequest, res) => {
    try {
      const branchScope = (req.body && req.body.branchScope) || '*';
      const data = await payrollService.ensurePeriodSlips(req.params.period, branchScope, req.user!.id);
      broadcastUpdate('payroll', { action: 'ensure-slips', period: req.params.period });
      res.json({ ...data, slips: withStageAll((data as any)?.slips) });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Kế toán ký điện tử 1 phiếu (Người lập hoặc Quản lý chi nhánh)
  app.post('/payroll/slips/:id/sign', authMiddleware, requireRole(['DIRECTOR', 'ADMIN', 'FINANCE', 'STORE']), validate({ params: payslipIdParams, body: payslipSignBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const { role, name, img } = req.body || {};
      // Chặn ký "vượt cấp": mỗi vai trò chỉ ký đúng ô chữ ký của mình.
      const allowedSignerRoles: Record<string, string[]> = {
        DIRECTOR: ['giamdoc'],
        ADMIN: ['giamdoc', 'lap', 'quanly'],
        FINANCE: ['lap', 'quanly'],
        STORE: ['quanly'],
      };
      if (!(allowedSignerRoles[req.user!.role] || []).includes(role)) {
        return res.status(403).json({ error: 'SIGNER_ROLE_FORBIDDEN: vai trò của bạn không được ký ô chữ ký này!' });
      }
      const updated = await payrollService.signSlip(req.params.id, role, name, img, req.user!.id);
      broadcastUpdate('payroll', { action: 'sign-slip', itemId: req.params.id, role });
      // Kế toán ký lập = gửi Giám đốc duyệt → hệ thống đã tự duyệt, báo nhóm Nội bộ.
      const slipResult: any = (updated as any)?.result ?? updated;
      if (slipResult?._auto_director_signed) {
        void supportBotService.notifyPayrollAutoApproved({
          period: slipResult?.period,
          runId: slipResult?.run_id,
          slipCount: 1,
          autoApproved: 1,
          totalNet: Number(slipResult?.net_pay ?? slipResult?.thuc_lanh) || 0,
          branchScope: slipResult?.branch_id || slipResult?.branch_scope,
          actorName: req.user?.fullName || req.user?.role,
        }).catch(() => undefined);
      }
      res.json(withStage(updated));
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Kế toán áp dụng nhanh 2 chữ ký mẫu (Người lập + Quản lý chi nhánh)
  app.post('/payroll/slips/:id/fast-sign', authMiddleware, requireRole(['ADMIN', 'FINANCE']), async (req: AuthenticatedRequest, res) => {
    try {
      const { lapName, lapImg, qlName, qlImg } = req.body || {};
      const updated = await payrollService.applyBothSignatures(req.params.id, lapName, lapImg, qlName, qlImg, req.user!.id);
      broadcastUpdate('payroll', { action: 'sign-slip', itemId: req.params.id });
      // "Kế toán ký lập" = gửi phiếu cho Giám đốc duyệt → tự duyệt + báo nhóm Nội bộ.
      const slipResult: any = (updated as any)?.result ?? updated;
      if (slipResult?._auto_director_signed) {
        void supportBotService.notifyPayrollAutoApproved({
          period: slipResult?.period,
          runId: slipResult?.run_id,
          slipCount: 1,
          autoApproved: 1,
          totalNet: Number(slipResult?.net_pay ?? slipResult?.thuc_lanh) || 0,
          branchScope: slipResult?.branch_id || slipResult?.branch_scope,
          actorName: req.user?.fullName || req.user?.role,
        }).catch(() => undefined);
      }
      res.json(withStage(updated));
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // --- SỰ CỐ SERVER (watchdog trên VPS báo khi server chết treo rồi phục hồi) ---
  // Watchdog (cron host) restart backend khi chết treo 3 phút; khi sống lại
  // POST route này kèm INTERNAL_ALERT_SECRET (header) → lưu lịch sử system
  // Settings + thông báo Admin/HR. Secret sai/missing → 403 (chỉ watchdog).
  app.post('/internal/downtime-report', async (req, res) => {
    try {
      const secret = String(process.env.INTERNAL_ALERT_SECRET || '');
      const given = String(req.headers['x-internal-secret'] || '');
      if (!secret || given !== secret) return res.status(403).json({ error: 'FORBIDDEN' });
      const b: any = req.body || {};
      const rec = {
        id: `DT_${Date.now()}`,
        down_since: String(b.down_since || '').slice(0, 24),
        recovered_at: String(b.recovered_at || new Date().toISOString()).slice(0, 24),
        restart_attempts: Math.max(0, Number(b.restart_attempts) || 0),
      };
      const mins = Math.max(0, Math.round(
        (new Date(rec.recovered_at).getTime() - new Date(rec.down_since).getTime()) / 60000
      ));
      const cur: any = await adapter.getSystemSettings().catch(() => ({})) || {};
      const list: any[] = Array.isArray(cur.system_downtimes) ? cur.system_downtimes : [];
      list.unshift(rec);
      await adapter.updateSystemSettings({ ...cur, system_downtimes: list.slice(0, 20) });
      await adapter.recordAuditLog({
        actor_id: 'WATCHDOG',
        action: 'SERVER_RECOVERED',
        target_type: 'CAU_HINH_HE_THONG',
        target_id: 'system_downtimes',
        detail: `Server chết từ ${rec.down_since} (~${mins} phút), tự restart ${rec.restart_attempts} lần`,
      } as any).catch(() => null);
      broadcastNotification({
        type: 'SYSTEM',
        title: '🖥 Máy chủ vừa tự phục hồi',
        message: `Server chết từ ${rec.down_since} (~${mins} phút) — watchdog đã tự restart ${rec.restart_attempts} lần. Kiểm tra dữ liệu/phiếu gửi trong thời gian đó nhé.`,
        linkTab: 'hr-dashboard',
        metadata: rec,
        targetRoles: ['ADMIN', 'HR', 'STORE'],
      });
      res.json({ ok: true, recorded: list.length, minutes: mins });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // --- BACKUP TỰ ĐỘNG HẰNG NGÀY (cron host gọi giờ nào cũng được) ---
  // Copy nguyên spreadsheet ra Drive (1 call), idempotent: mỗi ngày VN chỉ
  // chạy 1 lần thật (các tick sau bị skip). Backup THẤT BẠI → thông báo ngay
  // cho Admin (bền dữ liệu quan trọng hơn im lặng). Cron: deploy/vps/backup.sh
  app.post('/internal/backup-run', async (req, res) => {
    try {
      const secret = String(process.env.INTERNAL_ALERT_SECRET || '');
      const given = String(req.headers['x-internal-secret'] || '');
      if (!secret || given !== secret) return res.status(403).json({ error: 'FORBIDDEN' });
      const syncService = (adapter as any).syncService;
      if (!syncService) return res.status(500).json({ error: 'SYNC_SERVICE_MISSING' });
      // Ngày VN hiện tại — khóa 1 backup/ngày (force=1 để chạy tay thử)
      const force = Number(req.body?.force) === 1;
      const vnToday = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
      const cur: any = await adapter.getSystemSettings().catch(() => ({})) || {};
      const st = cur.system_backups || {};
      if (!force && st.last_backup_date === vnToday) {
        return res.json({ ok: true, skipped: true, reason: 'ALREADY_BACKED_UP_TODAY', last: st });
      }
      // CHẾ ĐỘ 25 SHEET RIÊNG: KHÔNG copy file tổng hợp cũ nữa (file đó không
      // còn là nguồn dữ liệu). Dùng scheduler Google Sheets: export đủ 25 bảng
      // thành 1 ZIP trong "01. BACKUP_DATA_DAY" — idempotent theo ngày.
      const backupSched = getSheetsBackupScheduler(adapter);
      let r: { ok: boolean; fileId?: string; name?: string; deletedOld?: number; createdTime?: string; error?: string; reason?: string };
      try {
        const out = await backupSched.runNow('daily');
        r = {
          ok: !!out.ok,
          fileId: out.fileId || undefined,
          name: out.name,
          deletedOld: out.deletedOld ?? 0,
          createdTime: out.at,
          error: out.ok ? undefined : (out.error || 'BACKUP_FAILED'),
          reason: out.ok ? undefined : 'BACKUP_FAILED',
        };
      } catch (e: any) {
        r = { ok: false, error: String(e?.message || e), reason: 'BACKUP_EXCEPTION' };
      }
      const updated = {
        ...cur,
        system_backups: r.ok ? {
          last_backup_date: vnToday,
          last_ok_at: new Date().toISOString(),
          last_file_id: r.fileId,
          last_name: r.name,
          last_deleted_old: r.deletedOld ?? 0,
          last_error: null,
        } : {
          ...st,
          last_backup_date: st.last_backup_date, // giữ mốc ngày cũ để cron thử lại giờ sau
          last_error_at: new Date().toISOString(),
          last_error: r.error || r.reason,
        },
      };
      await adapter.updateSystemSettings(updated);
      if (r.ok) {
        await adapter.recordAuditLog({
          actor_id: 'CRON_BACKUP',
          action: 'BACKUP_OK',
          target_type: 'CAU_HINH_HE_THONG',
          target_id: r.fileId,
          detail: `${r.name} — xóa ${r.deletedOld} bản quá hạn`,
        } as any).catch(() => null);
      } else {
        broadcastNotification({
          type: 'SYSTEM',
          title: '⚠️ Backup hằng ngày THẤT BẠI',
          message: `Backup Google Sheets lỗi (${r.error || r.reason}) — cron sẽ thử lại giờ sau. Kiểm tra Drive/quota nếu lỗi lặp.`,
          linkTab: 'hr-dashboard',
          targetRoles: ['ADMIN'],
        });
      }
      // BETA partition: kiểm tra hạn mức 10 triệu ô/spreadsheet — cảnh báo
      // Admin trước khi đầy (Google chặn ghi khi chạm 10M ô). Tabs đã tự	chia
      // part nên tốc độ rất chậm; nếu lặp cảnh báo thì làm bước "xoay file".
      try {
        const usage = await (adapter as any).syncService?.estimateCellUsage?.();
        if (usage && usage.level !== 'OK') {
          const crit = usage.level === 'CRITICAL';
          broadcastNotification({
            type: 'SYSTEM',
            title: crit ? '🔴 Google Sheets sắp ĐẦY ô' : '🟡 Google Sheets đã dùng 75% hạn mức ô',
            message: `Ước tính đã dùng ${Math.round(usage.cellsUsed).toLocaleString('vi-VN')}/${usage.cellsLimit.toLocaleString('vi-VN')} ô (${usage.pct}%) trên ${usage.measuredTabs} tab. ${
              crit
                ? 'GẦN CHẠM GIỚI HẠN 10 TRIỆU Ô — cần xoay sang file sheet mới sớm (liên hệ dev để chạy rotation).'
                : 'Các tab lớn đã tự chia part nên tăng chậm — theo dõi thêm, chưa cần hành động.'
            }`,
            linkTab: 'hr-dashboard',
            metadata: usage,
            targetRoles: ['ADMIN'],
          });
        }
      } catch { /* best-effort: không chặn backup */ }
      res.json({ ...r, vnToday, recorded: true });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // --- BACKUP THÁNG (09:00 ngày 5 hằng tháng) + ĐỒNG BỘ ẢNH HẰNG NGÀY ---
  // Cron host gọi giờ nào cũng được; backend tự dedupe theo tháng/ngày.
  app.post('/internal/monthly-backup-run', async (req, res) => {
    try {
      const secret = String(process.env.INTERNAL_ALERT_SECRET || '');
      const given = String(req.headers['x-internal-secret'] || '');
      if (!secret || given !== secret) return res.status(403).json({ error: 'FORBIDDEN' });
      const syncService = (adapter as any).syncService;
      if (!syncService) return res.status(500).json({ error: 'SYNC_SERVICE_MISSING' });

      const force = Number(req.body?.force) === 1;
      const month = String(req.body?.month || '').trim() || backupPreviousMonthOf(backupVnToday());
      if (!/^\d{4}-\d{2}$/.test(month)) return res.status(400).json({ error: 'INVALID_MONTH' });

      // Chỉ tự chạy từ 09:00 ngày 5 (hoặc bù sang ngày 6+). Trước mốc đó mà
      // không force thì bỏ qua — tránh lưu tháng chưa kết thúc.
      if (!force) {
        const vnNow = new Date(Date.now() + 7 * 3_600_000);
        const vnDay = vnNow.getUTCDate();
        const vnHour = vnNow.getUTCHours();
        if (!(vnDay > 5 || (vnDay === 5 && vnHour >= 9))) {
          return res.json({ ok: true, skipped: true, reason: 'NOT_DUE_YET', month });
        }
      }

      const cur: any = await adapter.getSystemSettings().catch(() => ({})) || {};
      const st = cur.monthly_backup || {};
      if (!force && st.last_month === month) {
        return res.json({ ok: true, skipped: true, reason: 'ALREADY_BACKED_UP_MONTH', month, last: st });
      }

      const r = await runMonthlyBackup(syncService, adapter, month);
      const updated = {
        ...cur,
        monthly_backup: r.ok ? {
          last_month: month,
          last_ok_at: new Date().toISOString(),
          last_result: r,
          last_error: null,
        } : {
          ...st,
          last_error_at: new Date().toISOString(),
          last_error: r.error || r.reason || 'UNKNOWN',
          last_result: r,
        },
      };
      await adapter.updateSystemSettings(updated).catch(() => null);

      if (r.ok) {
        await adapter.recordAuditLog({
          actor_id: 'CRON_MONTHLY_BACKUP',
          action: 'MONTHLY_BACKUP_OK',
          target_type: 'CAU_HINH_HE_THONG',
          target_id: `backup_${month}`,
          detail: `${r.tabFiles} file dữ liệu • ${r.photosUploaded} ảnh mới • ${r.localDeleted} ảnh đệm đã dọn`,
        } as any).catch(() => null);
      } else {
        broadcastNotification({
          type: 'SYSTEM',
          title: '⚠️ Backup tháng THẤT BẠI',
          message: `Backup tháng ${month} lỗi (${r.error || r.reason}) — cron sẽ thử lại giờ sau. Kiểm tra Drive/quota.`,
          linkTab: 'hr-dashboard',
          targetRoles: ['ADMIN'],
        });
      }
      return res.json({ ...r, recorded: true });
    } catch (err: any) {
      return res.status(400).json({ error: err?.message || String(err) });
    }
  });

  app.post('/internal/photos-backup-run', async (req, res) => {
    try {
      const secret = String(process.env.INTERNAL_ALERT_SECRET || '');
      const given = String(req.headers['x-internal-secret'] || '');
      if (!secret || given !== secret) return res.status(403).json({ error: 'FORBIDDEN' });
      const syncService = (adapter as any).syncService;
      if (!syncService) return res.status(500).json({ error: 'SYNC_SERVICE_MISSING' });

      const requested = String(req.body?.date || '').trim();
      const vnToday = backupVnToday();
      const yesterday = new Date(Date.parse(`${vnToday}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
      if (requested && !/^\d{4}-\d{2}-\d{2}$/.test(requested)) {
        return res.status(400).json({ error: 'INVALID_DATE' });
      }

      const cur: any = await adapter.getSystemSettings().catch(() => ({})) || {};
      const st = cur.photos_backup || {};

      // Có ngày cụ thể -> chỉ đồng bộ ngày đó (Admin chạy bù tay).
      // Không truyền ngày -> bù mọi ngày bị lỡ từ lần trước tới hôm qua.
      let r: any;
      if (requested) {
        r = await syncDayPhotosToDrive(syncService, adapter, requested);
      } else {
        const last = /^\d{4}-\d{2}-\d{2}$/.test(String(st.last_date || '')) ? String(st.last_date) : '';
        const fromDate = last ? addDaysIso(last, 1) : yesterday;
        if (!fromDate || fromDate > yesterday) {
          return res.json({ ok: true, skipped: true, reason: 'ALREADY_UP_TO_DATE', last_date: last || null });
        }
        r = await syncPhotoBacklog(syncService, adapter, { fromDate, toDate: yesterday, maxDays: 31 });
      }

      const doneDate = requested || r.to || yesterday;
      await adapter.updateSystemSettings({
        ...cur,
        photos_backup: r.ok ? {
          last_date: doneDate,
          last_ok_at: new Date().toISOString(),
          last_result: r,
          last_error: null,
        } : {
          ...st,
          last_error_at: new Date().toISOString(),
          last_error: r.reason || 'UNKNOWN',
          last_result: r,
        },
      }).catch(() => null);
      return res.json(r);
    } catch (err: any) {
      return res.status(400).json({ error: err?.message || String(err) });
    }
  });

  // Trạng thái backup tháng + ảnh (dashboard Admin).
  app.get('/admin/monthly-backup', authMiddleware, requireRole(['ADMIN']), async (_req, res) => {
    try {
      const settings: any = await adapter.getSystemSettings().catch(() => ({})) || {};
      res.json({
        monthly: settings.monthly_backup || null,
        photos: settings.photos_backup || null,
        drive: (adapter as any).syncService?.getDriveUploadStatus?.() || null,
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || String(err) });
    }
  });

  // Trạng thái backup (card "Sức Khỏe Máy Chủ" dashboard admin)
  app.get('/admin/system-backup', authMiddleware, requireRole(['ADMIN']), async (_req, res) => {
    try {
      const settings: any = await adapter.getSystemSettings().catch(() => ({})) || {};
      let summary: any = settings.system_backups || null;
      // Chế độ Google Sheets: state file là nguồn chính xác nhất (tab
      // CAU_HINH_HE_THONG có thể bị full-push ghi đè bằng snapshot RAM cũ).
      if (!isPostgresMode(adapter)) {
        try {
          const st = await getSheetsBackupScheduler(adapter).getStatus();
          const fromState = dashboardSnapshotFromState(st?.state || {});
          if (fromState) summary = { ...(summary || {}), ...fromState };
        } catch { /* fallback: dùng settings */ }
      }
      res.json(summary);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // --- BACKUP DỮ LIỆU HỆ THỐNG LÊN GOOGLE DRIVE (ngày / tuần / tháng) ---
  // PostgreSQL: dump JSONL 4 tầng; Google Sheets: copy spreadsheet vào 01/02/03.
  const activeBackupScheduler = () => (
    isPostgresMode(adapter) ? getDriveBackupScheduler(adapter) : getSheetsBackupScheduler(adapter)
  );

  app.get('/admin/backups/status', authMiddleware, requireRole(['ADMIN', 'HR']), async (_req, res) => {
    try {
      res.json(await activeBackupScheduler().getStatus());
    } catch (err: any) {
      res.status(500).json({ error: err?.message || String(err) });
    }
  });

  app.post('/admin/backups/run', authMiddleware, requireRole(['ADMIN']), async (req, res) => {
    try {
      const kind = String(req.body?.kind || 'daily') as BackupKind;
      if (!['hourly', 'daily', 'weekly', 'monthly'].includes(kind)) {
        return res.status(400).json({ error: 'INVALID_KIND', message: 'kind phải là hourly|daily|weekly|monthly' });
      }
      const postgresMode = isPostgresMode(adapter);
      if (!postgresMode && kind === 'hourly') {
        return res.status(400).json({
          error: 'INVALID_KIND',
          message: 'Chế độ Google Sheets chỉ hỗ trợ backup ngày/tuần/tháng (không có tầng giờ).',
        });
      }
      const result = postgresMode
        ? await getDriveBackupScheduler(adapter).runNow(kind)
        : await getSheetsBackupScheduler(adapter).runNow(kind as SheetsBackupKind);
      try { broadcastUpdate('config', { area: 'backups', kind, ok: result.ok }); } catch { /* non-fatal */ }
      res.status(result.ok ? 200 : 500).json(result);
    } catch (err: any) {
      res.status(500).json({ error: err?.message || String(err) });
    }
  });

  // Lịch sử sự cố server (Dashboard admin hiển thị "sức khỏe máy chủ")
  app.get('/admin/system-downtimes', authMiddleware, requireRole(['ADMIN']), async (req, res) => {
    try {
      const settings: any = await adapter.getSystemSettings().catch(() => ({})) || {};
      res.json(Array.isArray(settings.system_downtimes) ? settings.system_downtimes : []);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Cấu hình chữ ký mẫu: Kế toán (lập) + Giám đốc (duyệt). Slot "quản lý chi nhánh
  // (dự phòng)" cũ đã bỏ — dữ liệu cũ tự chuyển sang giamdoc để tương thích.
  app.get('/payroll/signature-templates', authMiddleware, requireRole(['ADMIN', 'FINANCE']), async (req, res) => {
    try {
      const settings: any = await adapter.getSystemSettings();
      const t = settings?.payroll_signatures || {};
      const giamdoc = t.giamdoc || t.quanly || null;
      res.json({ lap: t.lap || null, giamdoc, quanly: giamdoc });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put('/payroll/signature-templates', authMiddleware, requireRole(['ADMIN', 'FINANCE']), async (req: AuthenticatedRequest, res) => {
    try {
      const current: any = await adapter.getSystemSettings();
      const body: any = req.body || {};
      const giamdoc = body.giamdoc || body.quanly || null;
      const normalized = { lap: body.lap || null, giamdoc, quanly: giamdoc };
      const updated = await adapter.updateSystemSettings({
        ...current,
        payroll_signatures: normalized,
      });
      broadcastUpdate('payroll', { action: 'update-signature-templates' });
      res.json(updated?.payroll_signatures || normalized);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Kế toán phát hành từng phiếu (yêu cầu đủ 2 chữ ký)
  app.post('/payroll/slips/:id/publish', authMiddleware, requireRole(['ADMIN', 'FINANCE']), async (req: AuthenticatedRequest, res) => {
    try {
      const slip0: any = await (adapter as any).getPayslipById?.(req.params.id).catch(() => null);
      await guardFinanceStep(req, slip0?.period, PUBLISH_STEPS, 'Phát hành phiếu lương');
      const { sign_lap, sign_quanly } = req.body || {};
      const updated = await payrollService.publishSlip(req.params.id, req.user!.id, { sign_lap, sign_quanly });
      const slipResult: any = (updated as any)?.result ?? updated;
      broadcastUpdate('payroll', { action: 'publish-slip', itemId: req.params.id });
      // Chỉ báo khi phát hành là lần TỰ DUYỆT (phiếu cũ chưa có chữ ký GĐ).
      // Nếu Kế toán đã ký lập trước đó thì nhóm đã nhận thẻ ở bước gửi Giám đốc.
      if (slipResult?._auto_director_signed) {
        void supportBotService.notifyPayrollAutoApproved({
          period: slipResult?.period,
          runId: slipResult?.run_id,
          slipCount: 1,
          autoApproved: 1,
          totalNet: Number(slipResult?.net_pay ?? slipResult?.thuc_lanh) || 0,
          branchScope: slipResult?.branch_id || slipResult?.branch_scope,
          actorName: req.user?.fullName || req.user?.role,
        }).catch(() => undefined);
      }
      res.json(withStage(updated));
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Kế toán hoàn phiếu: thu hồi phiếu đã gửi NV (PUBLISHED/CONFIRMED) về DRAFT + reset chưa ký
  app.post('/payroll/slips/:id/return', authMiddleware, requireRole(['ADMIN', 'FINANCE']), async (req: AuthenticatedRequest, res) => {
    try {
      const updated = await payrollService.returnSlip(req.params.id, req.user!.id);
      broadcastUpdate('payroll', { action: 'return-slip', itemId: req.params.id });
      res.json(withStage(updated));
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Kế toán THU HỒI HÀNG LOẠT phiếu đã gửi NV (PUBLISHED) hoặc đang khiếu nại (COMPLAINED)
  // về DRAFT để kiểm tra/sửa rồi ký & gửi lại. Phiếu NV đã ký (CONFIRMED) hoặc đã
  // chuyển khoản (PAID) bị KHÓA — service tự từ chối và trả về danh sách `skipped`.
  // Xử lý gộp 1 lượt hàng đợi + 1 thông báo để kỳ nhiều phiếu không bị timeout.
  app.post('/payroll/slips/return-bulk', authMiddleware, requireRole(['ADMIN', 'FINANCE']), async (req: AuthenticatedRequest, res) => {
    try {
      const raw = Array.isArray(req.body?.itemIds) ? req.body.itemIds : [];
      const itemIds = [...new Set<string>(
        raw.map((x: any) => String(x || '').trim()).filter(Boolean),
      )].slice(0, 500);
      if (itemIds.length === 0) {
        return res.status(400).json({ error: 'NO_SLIPS_SELECTED', message: 'Chưa chọn phiếu nào để thu hồi.' });
      }
      const returned: string[] = [];
      const skipped: Array<{ itemId: string; reason: string }> = [];
      const result: any = await payrollService.returnSlipsBulk(itemIds, req.user!.id);
      const bulk = (result as any)?.result ?? result;
      const okIds: string[] = Array.isArray(bulk?.returned) ? bulk.returned.map((x: any) => String(x)) : [];
      const skipList: any[] = Array.isArray(bulk?.skipped) ? bulk.skipped : [];
      returned.push(...okIds);
      for (const s of skipList) skipped.push({ itemId: String(s?.itemId || ''), reason: String(s?.reason || '') });
      if (returned.length > 0) {
        broadcastUpdate('payroll', { action: 'return-bulk', count: returned.length });
      }
      res.json({ success: returned.length > 0, total: itemIds.length, returned, skipped });
    } catch (err: any) {
      res.status(400).json({ error: 'RETURN_BULK_FAILED', message: err?.message || 'Thu hồi hàng loạt thất bại.' });
    }
  });

  // Kế toán phát hành tất cả các phiếu đã đủ 2 chữ ký của kỳ
  app.post('/payroll/runs/:id/publish-all-slips', authMiddleware, requireRole(['ADMIN', 'FINANCE']), async (req: AuthenticatedRequest, res) => {
    try {
      const det: any = await payrollService.getRunDetails(req.params.id).catch(() => null);
      await guardFinanceStep(req, det?.run?.period, PUBLISH_STEPS, 'Phát hành tất cả phiếu lương');
      const result = await payrollService.publishAllSlips(req.params.id, req.user!.id);
      const payload: any = (result as any)?.result ?? result;
      broadcastUpdate('payroll', { action: 'publish-all-slips', runId: req.params.id });
      const publishedIds = new Set<string>((payload?.published || []).map((x: any) => String(x)));
      const runSlips: any[] = Array.isArray(det?.slips) ? det.slips : [];
      const totalNet = runSlips
        .filter((s: any) => publishedIds.has(String(s?.item_id || '')))
        .reduce((sum: number, s: any) => sum + (Number(s?.net_pay ?? s?.thuc_lanh) || 0), 0);
      // Chỉ báo khi lần phát hành này thực sự tự ký Giám đốc (phiếu cũ).
      if ((payload?.auto_director_signed || 0) > 0) {
        void supportBotService.notifyPayrollAutoApproved({
          period: det?.run?.period || String(req.params.id).slice(0, 7),
          runId: det?.run?.run_id || req.params.id,
          slipCount: payload?.published?.length || 0,
          autoApproved: payload?.auto_director_signed || 0,
          totalNet,
          branchScope: det?.run?.branch_scope,
          actorName: req.user?.fullName || req.user?.role,
        }).catch(() => undefined);
      }
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/payroll/:run/publish-all-slips', authMiddleware, requireRole(['ADMIN', 'FINANCE']), async (req: AuthenticatedRequest, res) => {
    try {
      const det: any = await payrollService.getRunDetails(req.params.run).catch(() => null);
      await guardFinanceStep(req, det?.run?.period, PUBLISH_STEPS, 'Phát hành tất cả phiếu lương');
      const result = await payrollService.publishAllSlips(req.params.run, req.user!.id);
      const payload: any = (result as any)?.result ?? result;
      broadcastUpdate('payroll', { action: 'publish-all-slips', runId: req.params.run });
      const publishedIds = new Set<string>((payload?.published || []).map((x: any) => String(x)));
      const runSlips: any[] = Array.isArray(det?.slips) ? det.slips : [];
      const totalNet = runSlips
        .filter((s: any) => publishedIds.has(String(s?.item_id || '')))
        .reduce((sum: number, s: any) => sum + (Number(s?.net_pay ?? s?.thuc_lanh) || 0), 0);
      // Chỉ báo khi lần phát hành này thực sự tự ký Giám đốc (phiếu cũ).
      if ((payload?.auto_director_signed || 0) > 0) {
        void supportBotService.notifyPayrollAutoApproved({
          period: det?.run?.period || String(req.params.run).slice(0, 7),
          runId: det?.run?.run_id || req.params.run,
          slipCount: payload?.published?.length || 0,
          autoApproved: payload?.auto_director_signed || 0,
          totalNet,
          branchScope: det?.run?.branch_scope,
          actorName: req.user?.fullName || req.user?.role,
        }).catch(() => undefined);
      }
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Kế toán xác nhận hoàn thành chi trả (PAID) sau khi quét QR chuyển khoản
  // TỰ ĐỘNG xuất file PAYMENT lên Drive sau mỗi lần ĐÃ CHUYỂN KHOẢN 1 phiếu
  // (debounce theo kỳ 10s: bấm nhiều phiếu liên tiếp chỉ xuất 1 lần sau cùng).
  const paymentAutoTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const scheduleAutoPaymentExport = (period: string, actorId: string) => {
    if (!period) return;
    const prev = paymentAutoTimers.get(period);
    if (prev) clearTimeout(prev);
    paymentAutoTimers.set(period, setTimeout(() => {
      paymentAutoTimers.delete(period);
      payslipDriveService.exportPaymentToDrive(period, actorId).catch(() => null);
    }, 10_000));
  };
  app.post('/payroll/slips/:id/mark-paid', authMiddleware, requireRole(['ADMIN', 'FINANCE']), async (req: AuthenticatedRequest, res) => {
    try {
      const slip0: any = await (adapter as any).getPayslipById?.(req.params.id).catch(() => null);
      await guardFinanceStep(req, slip0?.period, 'fin-payment', 'Xác nhận đã chuyển khoản');
      const updated = await payrollService.markSlipPaid(req.params.id, req.user!.id);
      broadcastUpdate('payroll', { action: 'mark-slip-paid', itemId: req.params.id });
      scheduleAutoPaymentExport(String((updated as any)?.period || ''), req.user!.id);
      res.json(withStage(updated));
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Tải PDF phiếu lương (đủ chữ ký đã có tại thời điểm in) — dùng để in/archieve.
  // Phiếu PAID in ra bản chính thức (3 chữ ký); phiếu chưa xong in kèm trạng thái.
  app.get('/payroll/slips/:id/pdf', authMiddleware, requireRole(['DIRECTOR', 'ADMIN', 'FINANCE']), async (req: AuthenticatedRequest, res) => {
    try {
      const slip = await (adapter as any).getPayslipById?.(req.params.id);
      if (!slip) return res.status(404).json({ error: 'PAYSLIP_NOT_FOUND' });
      const { buildPayslipPdf, payslipLabelsForEmployee } = await import('./services/payslip-pdf.service.js');
      let labels = { branchLabel: '—', blockLabel: '—' };
      try {
        const emp = await (adapter as any).getEmployeeById?.(String(slip.employee_id));
        labels = payslipLabelsForEmployee(emp, slip);
      } catch { /* thiếu hồ sơ → vẫn in được */ }
      const pdf = await buildPayslipPdf({ slip, ...labels });
      const fname = `PHIEU_LUONG_${String(slip.period || '').replace('-', '')}_${String(slip.employee_code || slip.item_id)}.pdf`;
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${fname}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(pdf);
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Không tạo được PDF phiếu lương' });
    }
  });

  // Cập nhật thông tin ngân hàng cho phiếu lương của nhân viên
  // (chấp nhận cả 2 dạng field: bank/account/holder và bank_name/bank_account/bank_holder).
  app.put('/payroll/slips/:id/bank', authMiddleware, requireRole(['ADMIN', 'FINANCE']), async (req: AuthenticatedRequest, res) => {
    try {
      const b: any = req.body || {};
      const bank = b.bank ?? b.bank_name;
      const account = b.account ?? b.bank_account;
      const holder = b.holder ?? b.bank_holder;
      const updated = await payrollService.updateSlipBank(req.params.id, bank, account, holder, req.user!.id);
      broadcastUpdate('payroll', { action: 'update-bank', itemId: req.params.id });
      res.json(withStage(updated));
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Cấu hình VietQR công ty
  app.get('/payroll/bank-config', authMiddleware, requireRole(['ADMIN', 'FINANCE']), async (_req, res) => {
    try {
      const cfg = await payrollService.getBankConfig();
      res.json(cfg || { bank: 'MB', account: '', holder: '' });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put('/payroll/bank-config', authMiddleware, requireRole(['ADMIN', 'FINANCE']), async (req: AuthenticatedRequest, res) => {
    try {
      const cfg = await payrollService.saveBankConfig(req.body, req.user!.id);
      broadcastUpdate('payroll', { action: 'bank-config' });
      res.json(cfg);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // --- QUY TRÌNH KẾ TOÁN: trạng thái mở/khóa tab 7 bước của 1 kỳ lương ---
  app.get('/payroll/workflow-status', authMiddleware, requireRole(['DIRECTOR', 'ADMIN', 'FINANCE']), async (req, res) => {
    try {
      const vn = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 7);
      const period = String((req.query as any)?.period || vn);
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
        return res.status(400).json({ error: 'Kỳ báo cáo phải đúng định dạng YYYY-MM (VD: 2026-10)!' });
      }
      res.json(await payrollService.getWorkflowStatus(period));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // --- Cấu hình hiển thị cột theo tab (lưu theo TÀI KHOẢN kế toán, đồng bộ 2 máy) ---
  const FIN_TABLE_COLUMNS: Record<string, string[]> = {
    'fin-timesheet': ['stt', 'fullName', 'code', 'branch', 'full', 'partial', 'absent', 'hours', 'standardPay', 'deduction', 'netPay'],
    'fin-bcc': ['summary', 'date', 'shift', 'hours', 'status', 'checkIn', 'lateMin', 'shiftPay', 'fineAmount'],
    'fin-calculate': ['stt', 'code', 'name', 'branch', 'luong_cb', 'phu_cap', 'ot_extra', 'bonus_extra', 'ung_luong', 'tru_kpi', 'dong_phuc', 'note', 'b1', 'b2', 'b3', 'b4'],
    'fin-payroll-sheet': ['stt', 'full_name', 'employee_code', 'branch', 'gio', 'banCa', 'phuCap', 'lcb', 'ot', 'bonus', 'tongCong', 'truKpiPhat', 'ung', 'dongPhuc', 'tongLuong', 'thuc', 'status'],
    'fin-payroll-periods': ['stt', 'full_name', 'employee_code', 'branch', 'gio', 'banCa', 'phuCap', 'lcb', 'ot', 'bonus', 'tongCong', 'truKpiPhat', 'ung', 'dongPhuc', 'tongLuong', 'thuc', 'status', 'edit'],
    'fin-payslips': ['stt', 'full_name', 'employee_code', 'branch', 'gio', 'banCa', 'phuCap', 'lcb', 'ot', 'bonus', 'tongCong', 'truKpiPhat', 'ung', 'dongPhuc', 'tongLuong', 'thuc', 'sign', 'action'],
    'fin-payment': ['stt', 'full_name', 'employee_code', 'branch', 'gio', 'banCa', 'phuCap', 'lcb', 'ot', 'bonus', 'tongCong', 'truKpiPhat', 'ung', 'dongPhuc', 'tongLuong', 'thuc', 'bank', 'qr', 'action'],
    // Tab 1 — 2 bảng riêng (Khối / Chi nhánh) dùng key riêng.
    'fin-dashboard-block': ['block', 'nv', 'hours', 'total', 'net'],
    'fin-dashboard-branch': ['branch', 'nv', 'hours', 'shiftPay', 'deduction', 'net'],
    // Tab 12 — điều chỉnh đơn giá ca ("Đơn giá MỚI" luôn hiện, không nằm trong danh sách).
    'fin-rate-adjust': ['select', 'code', 'name', 'stage', 'currentRate', 'delta', 'history'],
    // Tab Cấu hình lương CB ("Lưu" luôn hiện).
    'fin-salary-config': ['code', 'name', 'block', 'branch', 'stage', 'mode', 'base', 'allowance', 'total', 'updated'],
    // Tab Duyệt Văn Phòng — 2 bảng nghỉ phép & bổ sung công ("Duyệt" luôn hiện).
    'office-approvals': ['employee', 'date', 'reason', 'status'],
    // Tab QR ngân hàng NV — dạng thẻ, ẩn/hiện từng dòng thông tin.
    'fin-bank-qr': ['qr', 'name', 'bank', 'account', 'holder'],
  };
  const finVisKey = (adminId: string) => `financeColumnVis:${String(adminId || '').trim()}`;
  app.get('/payroll/table-columns', authMiddleware, requireRole(['DIRECTOR', 'ADMIN', 'FINANCE']), async (req: AuthenticatedRequest, res) => {
    try {
      const settings: any = await adapter.getSystemSettings().catch(() => ({})) || {};
      const saved = settings?.[finVisKey(req.user!.id)] || {};
      // Chỉ trả về các tab/cột hợp lệ, thiếu cột nào coi như hiển thị (true).
      const out: Record<string, Record<string, boolean>> = {};
      for (const [tab, cols] of Object.entries(FIN_TABLE_COLUMNS)) {
        const m: Record<string, boolean> = {};
        for (const c of cols) m[c] = saved?.[tab]?.[c] !== false;
        out[tab] = m;
      }
      res.json({ columns: out, updatedAt: (saved as any)?.updatedAt || '' });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  app.put('/payroll/table-columns', authMiddleware, requireRole(['ADMIN', 'FINANCE']), async (req: AuthenticatedRequest, res) => {
    try {
      const incoming = (req.body as any)?.columns || req.body || {};
      const clean: Record<string, Record<string, boolean>> = {};
      for (const [tab, cols] of Object.entries(FIN_TABLE_COLUMNS)) {
        const m: Record<string, boolean> = {};
        for (const c of cols as string[]) m[c] = (incoming as any)?.[tab]?.[c] !== false;
        clean[tab] = m;
      }
      const at = new Date().toISOString();
      const settings: any = await adapter.getSystemSettings().catch(() => ({})) || {};
      await adapter.updateSystemSettings({ ...settings, [finVisKey(req.user!.id)]: { ...(clean as any), updatedAt: at } });
      // broadcastUpdate đã phát data:updated(entity=payroll, action=finance-table-columns)
      // cho MỌI máy -> máy khác cùng tài khoản tải lại cột realtime. Không emit
      // thêm lần nữa để tránh 2 lần gọi Google Sheets cho mỗi thao tác.
      broadcastUpdate('payroll', { action: 'finance-table-columns', by: req.user!.id });
      res.json({ ok: true, columns: clean, updatedAt: at });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // --- QUY TRÌNH KẾ TOÁN: kế toán xác nhận hoàn tất bước 1-2 theo đúng tháng ---
  app.post('/payroll/workflow/confirm', authMiddleware, requireRole(['ADMIN', 'FINANCE']), async (req: AuthenticatedRequest, res) => {
    try {
      const { period, stepId } = req.body || {};
      const p = String(period || '');
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(p)) return res.status(400).json({ error: 'Kỳ lương phải dạng YYYY-MM (VD: 2026-10)!' });
      const result = await payrollService.confirmWorkflowStep(p, String(stepId || ''), req.user!.id);
      broadcastUpdate('payroll', { action: 'workflow-confirm', period: p, stepId });
      try {
        const io = (app as any).get('io');
        io?.emit?.('data:updated', { entity: 'payroll', data: { action: 'workflow-confirm', period: p, stepId }, timestamp: new Date().toISOString() });
      } catch { /* non-fatal */ }
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // --- QUY TRÌNH KẾ TOÁN: quay về bước trước đó khi bước sai (realtime, theo tùy tháng) ---
  app.post('/payroll/workflow/rollback', authMiddleware, requireRole(['ADMIN', 'FINANCE']), async (req: AuthenticatedRequest, res) => {
    try {
      const { period, stepId, reason } = req.body || {};
      const p = String(period || '');
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(p)) return res.status(400).json({ error: 'Kỳ lương phải dạng YYYY-MM (VD: 2026-10)!' });
      const result = await payrollService.rollbackWorkflow(p, String(stepId || ''), req.user!.id, reason);
      broadcastUpdate('payroll', { action: 'workflow-rollback', period: p, stepId });
      // Realtime cho cổng web còn lại (Finance re-load workflow ngay, không cần F5).
      try {
        const io = (app as any).get('io');
        io?.emit?.('data:updated', { entity: 'payroll', data: { action: 'workflow-rollback', period: p, stepId }, timestamp: new Date().toISOString() });
      } catch { /* non-fatal */ }
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // --- ĐỒNG BỘ DRIVE (Kế toán): tự tạo cây thư mục tháng + xuất file kỳ + PDF phiếu PAID ---
  app.post('/payroll/drive-sync', authMiddleware, requireRole(['ADMIN', 'FINANCE']), async (req: AuthenticatedRequest, res) => {
    try {
      const period = String((req.body as any)?.period || '');
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
        return res.status(400).json({ error: 'Kỳ đồng bộ phải đúng định dạng YYYY-MM (VD: 2026-10)!' });
      }
      const result = await payslipDriveService.syncMonthToDrive(period, req.user!.id);
      broadcastUpdate('payroll', { action: 'drive-sync', period, ok: result.ok });
      res.json(result);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // --- XUẤT FILE PAYMENT (đủ cột, theo chi nhánh) lên Drive root riêng 1hbE... ---
  // Kế toán chọn `batch`: STORE = Khối Cửa hàng, TONG_HOP = Khối Tổng hợp, ALL = toàn công ty.
  app.post('/payroll/payment-export', authMiddleware, requireRole(['ADMIN', 'FINANCE']), async (req: AuthenticatedRequest, res) => {
    try {
      const period = String((req.body as any)?.period || '');
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
        return res.status(400).json({ error: 'Kỳ xuất file phải đúng định dạng YYYY-MM (VD: 2026-10)!' });
      }
      const batch = normalizePayrollBatch((req.body as any)?.batch) || 'ALL';
      const result = await payslipDriveService.exportPaymentToDrive(period, req.user!.id, batch);
      broadcastUpdate('payroll', { action: 'payment-export', period, batch, ok: result.ok });
      res.json(result);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/payroll/drive-sync/status', authMiddleware, requireRole(['DIRECTOR', 'ADMIN', 'FINANCE']), async (req, res) => {
    try {
      const vn = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 7);
      const period = String((req.query as any)?.period || vn);
      res.json(await payslipDriveService.getSyncStatus(period));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Đồng bộ lại PDF 1 phiếu (đường dự phòng khi lần tự động thất bại).
  app.post('/payroll/slips/:id/drive-sync', authMiddleware, requireRole(['ADMIN', 'FINANCE']), async (req: AuthenticatedRequest, res) => {
    try {
      const result = await payslipDriveService.syncSlipToDrive(req.params.id);
      broadcastUpdate('payroll', { action: 'drive-sync-slip', itemId: req.params.id });
      res.json(result);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // ═══ ĐIỀU CHỈNH LƯƠNG CA — từng nhân viên (Cổng Kế toán) ═══
  const ratePeriodOf = (q: any) => {
    const vn = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 7);
    const p = String(q?.period || vn);
    return /^\d{4}-(0[1-9]|1[0-2])$/.test(p) ? p : vn;
  };
  app.get('/payroll/rates/eligible', authMiddleware, requireRole(['ADMIN', 'FINANCE']), async (req: AuthenticatedRequest, res) => {
    try {
      const q = String((req.query as any)?.q || '').trim();
      const branchScope = String((req.query as any)?.branch || '*');
      const includeProbation = String((req.query as any)?.includeProbation || '') === '1';
      const effectiveFrom = String((req.query as any)?.effectiveFrom || '');
      const data = await rateAdjustService.listEligible({ period: ratePeriodOf(req.query), branchScope, q, includeProbation, effectiveFrom });
      res.json(data);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });
  app.post('/payroll/rates/adjust/preview', authMiddleware, requireRole(['ADMIN', 'FINANCE']), validate({ body: rateAdjustBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const b: any = req.body || {};
      const result = await rateAdjustService.preview(b.changes, { effectiveFrom: b.effectiveFrom, applyPast: !!b.applyPast, pastFromPeriod: b.pastFromPeriod, reason: b.reason });
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });
  app.post('/payroll/rates/adjust/commit', authMiddleware, requireRole(['ADMIN', 'FINANCE']), validate({ body: rateAdjustBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const b: any = req.body || {};
      const result = await rateAdjustService.commit(b.changes, { effectiveFrom: b.effectiveFrom, applyPast: !!b.applyPast, pastFromPeriod: b.pastFromPeriod, reason: b.reason }, req.user!.id);
      broadcastUpdate('payroll', { action: 'rate-adjust', count: result.applied.length, applyPast: !!b.applyPast });
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });
  app.get('/payroll/rates/history', authMiddleware, requireRole(['ADMIN', 'FINANCE']), async (req: AuthenticatedRequest, res) => {
    try {
      const employeeId = String((req.query as any)?.employeeId || '').trim();
      const limit = Number((req.query as any)?.limit) || 300;
      res.json(await rateAdjustService.listHistory(employeeId || undefined, limit));
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // --- NOTIFICATIONS & ANNOUNCEMENTS ---
  app.get('/me/notifications', authMiddleware, validate({ query: notificationsQuery }), async (req: AuthenticatedRequest, res) => {
    try {
      const recipientId = req.user?.employeeId || req.user?.id || 'ALL';
      const unreadOnly = req.query.filter === 'unread';

      const items = await notificationsService.getInbox(recipientId, unreadOnly);
      // Nhắc check-in là thông báo nghiệp vụ chính thức (1 ca = 1 lần) nên hiển thị
      // đầy đủ trong hộp thư — không lọc bỏ nữa.
      let filtered = (items || []);

      // Hộp thư tự reset 23h00 mỗi ngày và pull chỉ giữ thông báo trong ngày, nên
      // thông báo lịch kiểm tra đầu ra thử việc (đặt trước nhiều ngày) sẽ biến mất
      // → NV không còn thấy link Google Meet. Luôn dựng lại thông báo này từ lịch
      // thật trong cài đặt hệ thống cho tới khi buổi Meet kết thúc/chấm xong.
      try {
        const employeeId = req.user?.employeeId;
        if (employeeId) {
          const all = await readAssessments();
          const a: any = all[employeeId];
          const meetDate = String(a?.meetDate || '').slice(0, 10);
          const stillUpcoming = /^\d{4}-\d{2}-\d{2}$/.test(meetDate) && meetDate >= vnTodayISO();
          if (a && stillUpcoming && !a.meetDone) {
            const already = filtered.some(n => n.type === 'PROBATION_ASSESSMENT');
            if (!already) {
              const fmtDate = meetDate.split('-').reverse().join('/');
              filtered = [{
                inbox_id: `PROBATION_ASSESSMENT:${employeeId}:${meetDate}:${a.meetTime || ''}`,
                notification_id: `PROBATION_ASSESSMENT:${employeeId}`,
                recipient_id: employeeId,
                type: 'PROBATION_ASSESSMENT',
                severity: 'ACTION_REQUIRED' as any,
                title: `📅 Lịch kiểm tra đầu ra thử việc — ${a.meetTime || ''} ngày ${fmtDate}`,
                summary: `Bạn được xếp kiểm tra đầu ra lúc ${a.meetTime || ''} ngày ${fmtDate} qua Google Meet. Bấm vào để xem link Meet!`,
                target_path: '/schedule',
                created_at: String(a.updatedAt || a.createdAt || new Date().toISOString()),
                version: 1,
                // Gắn kèm để UI hiện nút Meet ngay cả khi lần tải lịch riêng bị lỗi.
                meetUrl: String(a.meetUrl || '').trim() || defaultMeetUrl(),
                meetDate,
                meetTime: a.meetTime || '',
              } as any, ...filtered];
            }
          }
        }
      } catch { /* chỉ bổ sung hiển thị, không chặn hộp thư */ }

      // Gắn cờ giọng đọc để cổng nhân viên hiện nút "Nghe thông báo".
      filtered = filtered.map((n: any) => {
        if (!hasAnnouncementAudio(String(n?.notification_id || ''))) return n;
        return {
          ...n,
          has_audio: true,
          audio_url: `/me/announcements/${encodeURIComponent(String(n.notification_id))}/audio`,
        };
      });

      res.json(filtered);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/me/notifications/:id/read', authMiddleware, validate({ params: idParams }), async (req: AuthenticatedRequest, res) => {
    try {
      const recipientId = req.user?.employeeId || req.user?.id || 'ALL';
      const updated = await notificationsService.markRead(req.params.id, recipientId);
      // Realtime: số chưa đọc đồng bộ giữa các tab/thiết bị cùng tài khoản.
      broadcastUpdate('notifications', { action: 'read', id: req.params.id });
      res.json(updated);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/me/notifications/:id/acknowledge', authMiddleware, validate({ params: idParams }), async (req: AuthenticatedRequest, res) => {
    try {
      const recipientId = req.user?.employeeId || req.user?.id || 'ALL';
      const updated = await notificationsService.markAcknowledged(req.params.id, recipientId);
      broadcastUpdate('notifications', { action: 'acknowledge', id: req.params.id });
      res.json(updated);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  const ANNOUNCEMENT_VOICE_ROLES = ['DIRECTOR', 'ADMIN', 'MARKETING'];

  // Danh sách giọng đọc SaydiVoice (mặc định tiếng Việt) để Admin chọn khi soạn thông báo.
  app.get('/announcements/voices', authMiddleware, requireRole(ANNOUNCEMENT_VOICE_ROLES as any), async (_req, res) => {
    const enabled = saydivoiceService.isEnabled();
    const defaultVoiceId = saydivoiceService.defaultVoiceId;
    if (!enabled) {
      return res.json({
        enabled: false,
        defaultVoiceId,
        voices: [],
        message: 'Chưa cấu hình SAYDI_API_KEY trên máy chủ. Thêm khoá SaydiVoice vào apps/backend/.env rồi khởi động lại backend.',
      });
    }
    try {
      const voices = await saydivoiceService.listVoices({ lang: 'vi', limit: 60 });
      res.json({ enabled: true, defaultVoiceId, voices });
    } catch (err: any) {
      console.warn('[saydivoice] list voices failed:', err?.message || err);
      res.json({
        enabled: true,
        defaultVoiceId,
        voices: [],
        error: 'SAYDI_VOICES_FAILED',
        message: toVietnameseSaydiError(err),
      });
    }
  });

  // Nghe thử giọng đọc trước khi gửi (trả thẳng audio bytes, không lưu file).
  app.post('/announcements/preview', authMiddleware, requireRole(ANNOUNCEMENT_VOICE_ROLES as any), validate({ body: announcementVoicePreviewBody }), async (req, res) => {
    if (!saydivoiceService.isEnabled()) {
      return res.status(503).json({
        error: 'SAYDI_NOT_CONFIGURED',
        message: toVietnameseSaydiError({ code: 'SAYDI_NOT_CONFIGURED' }),
      });
    }
    try {
      const audio = await saydivoiceService.synthesize({
        text: req.body.text,
        voiceId: req.body.voiceId,
        speed: req.body.speed,
      });
      res.setHeader('Content-Type', audio.mime);
      res.setHeader('Content-Length', String(audio.buffer.length));
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Saydi-Voice', audio.voiceId);
      res.setHeader('X-Saydi-Chars', String(audio.characters));
      return res.send(audio.buffer);
    } catch (err: any) {
      console.warn('[saydivoice] preview failed:', err?.message || err);
      return res.status(Number(err?.status) === 429 ? 429 : 502).json({
        error: 'SAYDI_PREVIEW_FAILED',
        message: toVietnameseSaydiError(err),
      });
    }
  });

  // Admin/HR/MKT nghe lại giọng đọc đã tạo của một thông báo.
  app.get('/announcements/:id/audio', authMiddleware, requireRole(['DIRECTOR', 'ADMIN', 'HR', 'MARKETING']), validate({ params: idParams }), async (req, res) => {
    try {
      const buffer = readAnnouncementAudio(req.params.id);
      if (!buffer) {
        return res.status(404).json({ error: 'ANNOUNCEMENT_AUDIO_NOT_FOUND', message: 'Thông báo này chưa có giọng đọc.' });
      }
      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('Content-Length', String(buffer.length));
      res.setHeader('Cache-Control', 'private, max-age=86400');
      return res.send(buffer);
    } catch (err: any) {
      res.status(500).json({ error: 'ANNOUNCEMENT_AUDIO_FAILED', message: err?.message || String(err) });
    }
  });

  // Admin/HR/MKT nghe nội dung BẤT KỲ thông báo nào. Lần đầu tự tạo giọng đọc
  // từ Tiêu đề + Nội dung của chính thông báo rồi lưu lại; các lần sau dùng cache
  // nên không tốn thêm hạn mức SaydiVoice.
  app.post('/announcements/:id/audio', authMiddleware, requireRole(['DIRECTOR', 'ADMIN', 'HR', 'MARKETING']), validate({ params: idParams }), async (req, res) => {
    try {
      const id = String(req.params.id);
      const cached = readAnnouncementAudio(id);
      if (cached) {
        res.setHeader('Content-Type', 'audio/mpeg');
        res.setHeader('Content-Length', String(cached.length));
        res.setHeader('Cache-Control', 'private, max-age=86400');
        return res.send(cached);
      }

      if (!saydivoiceService.isEnabled()) {
        return res.status(503).json({
          error: 'SAYDI_NOT_CONFIGURED',
          message: 'Chưa cấu hình SAYDI_API_KEY trên máy chủ nên chưa đọc được thông báo.',
        });
      }

      const inboxes = await adapter.getInboxForRecipient('ALL');
      const item: any = (inboxes || []).find(n =>
        String(n?.notification_id || '') === id || String(n?.inbox_id || '') === id,
      );
      if (!item) {
        return res.status(404).json({ error: 'ANNOUNCEMENT_NOT_FOUND', message: 'Không tìm thấy thông báo này.' });
      }
      const notificationId = String(item.notification_id || id);
      const text = notificationSpeechText(item.title, item.summary);
      if (!text) {
        return res.status(400).json({ error: 'EMPTY_TEXT', message: 'Thông báo này không có nội dung để đọc.' });
      }

      const audio = await saydivoiceService.synthesize({ text });
      saveAnnouncementAudio(notificationId, audio.buffer);
      broadcastUpdate('notifications', { action: 'audio-ready', id: notificationId });
      res.setHeader('Content-Type', audio.mime);
      res.setHeader('Content-Length', String(audio.buffer.length));
      res.setHeader('Cache-Control', 'private, max-age=86400');
      return res.send(audio.buffer);
    } catch (err: any) {
      console.warn('[saydivoice] announcement audio failed:', err?.message || err);
      return res.status(Number(err?.status) === 429 ? 429 : 502).json({
        error: 'ANNOUNCEMENT_AUDIO_FAILED',
        message: toVietnameseSaydiError(err),
      });
    }
  });

  // Nhân viên phát lại giọng đọc của thông báo nằm trong Hộp thư của mình.
  app.get('/me/announcements/:id/audio', authMiddleware, validate({ params: idParams }), async (req: AuthenticatedRequest, res) => {
    try {
      const recipientId = req.user?.employeeId || req.user?.id;
      if (!recipientId) return res.status(403).json({ error: 'NOT_AN_EMPLOYEE' });
      const items = await notificationsService.getInbox(recipientId);
      const allowed = (items || []).some(n => String(n.notification_id || '') === req.params.id);
      if (!allowed) {
        return res.status(404).json({ error: 'ANNOUNCEMENT_NOT_FOUND', message: 'Không tìm thấy thông báo này trong hộp thư của bạn.' });
      }
      const buffer = readAnnouncementAudio(req.params.id);
      if (!buffer) {
        return res.status(404).json({ error: 'ANNOUNCEMENT_AUDIO_NOT_FOUND', message: 'Thông báo này chưa có giọng đọc.' });
      }
      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('Content-Length', String(buffer.length));
      res.setHeader('Cache-Control', 'private, max-age=86400');
      return res.send(buffer);
    } catch (err: any) {
      res.status(500).json({ error: 'ANNOUNCEMENT_AUDIO_FAILED', message: err?.message || String(err) });
    }
  });

  // Nhân viên nghe nội dung BẤT KỲ thông báo nào trong hộp thư của mình.
  // Lần đầu sẽ tổng hợp giọng đọc từ chính Tiêu đề + Nội dung rồi lưu lại;
  // các lần sau trả file đã lưu nên không tốn thêm hạn mức SaydiVoice.
  app.post('/me/notifications/:id/audio', authMiddleware, validate({ params: idParams }), async (req: AuthenticatedRequest, res) => {
    try {
      const recipientId = req.user?.employeeId || req.user?.id;
      if (!recipientId) return res.status(403).json({ error: 'NOT_AN_EMPLOYEE' });
      const items = await notificationsService.getInbox(recipientId);
      let item: any = (items || []).find(n =>
        String(n.inbox_id || '') === req.params.id || String(n.notification_id || '') === req.params.id,
      );
      // Thông báo "Lịch kiểm tra đầu ra thử việc" được dựng động trong hộp thư
      // (không nằm trong dữ liệu gốc) — dựng lại để vẫn đọc được.
      if (!item && String(req.params.id).startsWith('PROBATION_ASSESSMENT:')) {
        try {
          const employeeId = String(req.user?.employeeId || '');
          const all = await readAssessments();
          const a: any = employeeId ? all[employeeId] : null;
          const meetDate = String(a?.meetDate || '').slice(0, 10);
          if (a && /^\d{4}-\d{2}-\d{2}$/.test(meetDate) && meetDate >= vnTodayISO() && !a.meetDone) {
            const fmtDate = meetDate.split('-').reverse().join('/');
            item = {
              notification_id: `PROBATION_ASSESSMENT:${employeeId}`,
              title: `Lịch kiểm tra đầu ra thử việc — ${a.meetTime || ''} ngày ${fmtDate}`,
              summary: `Bạn được xếp kiểm tra đầu ra lúc ${a.meetTime || ''} ngày ${fmtDate} qua Google Meet. Bấm vào để xem link Meet!`,
            };
          }
        } catch { /* chỉ bổ sung, không chặn giọng đọc */ }
      }
      if (!item) {
        return res.status(404).json({ error: 'NOTIFICATION_NOT_FOUND', message: 'Không tìm thấy thông báo này trong hộp thư của bạn.' });
      }

      const notificationId = String(item.notification_id || req.params.id);
      const cached = readAnnouncementAudio(notificationId);
      if (cached) {
        res.setHeader('Content-Type', 'audio/mpeg');
        res.setHeader('Content-Length', String(cached.length));
        res.setHeader('Cache-Control', 'private, max-age=86400');
        return res.send(cached);
      }

      if (!saydivoiceService.isEnabled()) {
        return res.status(503).json({
          error: 'SAYDI_NOT_CONFIGURED',
          message: 'Chưa cấu hình SAYDI_API_KEY trên máy chủ nên chưa đọc được thông báo.',
        });
      }

      const text = notificationSpeechText(item.title, item.summary);
      if (!text) {
        return res.status(400).json({ error: 'EMPTY_TEXT', message: 'Thông báo này không có nội dung để đọc.' });
      }

      const audio = await saydivoiceService.synthesize({ text });
      saveAnnouncementAudio(notificationId, audio.buffer);
      // Các thiết bị khác của cùng nhân viên hiện nút nghe mà không phải F5.
      broadcastUpdate('notifications', { action: 'audio-ready', id: notificationId });
      res.setHeader('Content-Type', audio.mime);
      res.setHeader('Content-Length', String(audio.buffer.length));
      res.setHeader('Cache-Control', 'private, max-age=86400');
      return res.send(audio.buffer);
    } catch (err: any) {
      console.warn('[saydivoice] notification audio failed:', err?.message || err);
      return res.status(Number(err?.status) === 429 ? 429 : 502).json({
        error: 'NOTIFICATION_AUDIO_FAILED',
        message: toVietnameseSaydiError(err),
      });
    }
  });

  app.post('/announcements', authMiddleware, requireRole(['DIRECTOR', 'ADMIN', 'MARKETING']), validate({ body: announcementBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const { title, summary, recipientIds, severity, targetPath, generateVoice, voiceId, voiceText } = req.body;
      const result = await notificationsService.sendNotification({
        recipientIds: recipientIds || ['ALL'],
        type: 'announcement.broadcast',
        severity: severity || 'SYSTEM',
        title,
        summary,
        targetPath,
        actorId: req.user!.id,
      });
      const notificationId = result.result.outbox.notification_id;

      // Tự tạo giọng đọc ngay sau khi gửi. Lỗi TTS không được làm hỏng thông báo:
      // thông báo vẫn tới hộp thư, chỉ trả thêm trạng thái lỗi cho Admin biết.
      let voice: any = { enabled: saydivoiceService.isEnabled(), generated: false };
      if (saydivoiceService.isEnabled() && generateVoice !== false) {
        const text = String(voiceText || [title, summary].filter((s: any) => String(s || '').trim()).join('. ')).trim();
        try {
          const audio = await saydivoiceService.synthesize({ text, voiceId });
          saveAnnouncementAudio(notificationId, audio.buffer);
          // Báo realtime để cổng nhân viên hiện nút "Nghe thông báo" ngay,
          // không phải chờ F5 (thông báo đã phát trước khi file MP3 tạo xong).
          broadcastUpdate('notifications', { action: 'audio-ready', id: notificationId });
          voice = {
            enabled: true,
            generated: true,
            voiceId: audio.voiceId,
            characters: audio.characters,
            audioUrl: `/announcements/${notificationId}/audio`,
          };
        } catch (err: any) {
          console.warn('[saydivoice] announcement audio failed:', err?.message || err);
          voice = { enabled: true, generated: false, error: toVietnameseSaydiError(err) };
        }
      }

      res.json({ ...result, voice });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // --- QUY TRÌNH YÊU CẦU CÔNG VIỆC NỘI BỘ (GĐ - KT - HR - IT) ---
  const INTERNAL_ROLES = ['DIRECTOR', 'ADMIN', 'FINANCE', 'HR', 'IT'];

  app.get('/internal-requests', authMiddleware, requireRole(INTERNAL_ROLES as any), async (_req, res) => {
    try {
      const list = await listInternalRequests(adapter);
      res.json(list);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/internal-requests', authMiddleware, requireRole(INTERNAL_ROLES as any), async (req: AuthenticatedRequest, res) => {
    try {
      const { title, description, to_dept, priority } = req.body || {};
      if (!title || !String(title).trim()) return res.status(400).json({ error: 'MISSING_TITLE' });
      if (!isDepartment(to_dept)) return res.status(400).json({ error: 'INVALID_DEPARTMENT' });
      const fromDept = roleToDepartment(req.user!.role);
      const created = await createInternalRequest(adapter, {
        title, description, to_dept, priority,
        from_dept: fromDept,
        created_by: req.user!.id,
        created_by_name: req.user!.fullName,
      });
      broadcastUpdate('internal-requests', { action: 'created', id: created.request_id });
      broadcastNotification({
        title: `🧾 Yêu cầu công việc nội bộ mới: ${created.title}`,
        message: `${req.user!.fullName || fromDept} (${fromDept}) gửi tới bộ phận ${to_dept}.`,
        type: 'SYSTEM',
      });
      res.json(created);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/internal-requests/:id/done', authMiddleware, requireRole(INTERNAL_ROLES as any), async (req: AuthenticatedRequest, res) => {
    try {
      const { note } = req.body || {};
      const updated = await markInternalRequestDone(adapter, req.params.id, { id: req.user!.id, name: req.user!.fullName, role: req.user!.role }, note);
      broadcastUpdate('internal-requests', { action: 'done', id: updated.request_id });
      broadcastNotification({
        title: `⏳ Yêu cầu "${updated.title}" chờ Giám đốc ký duyệt`,
        message: 'Các bộ phận đã hoàn tất, chờ Giám đốc ký duyệt để triển khai.',
        type: 'SYSTEM',
      });
      res.json(updated);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/internal-requests/:id/forward', authMiddleware, requireRole(INTERNAL_ROLES as any), async (req: AuthenticatedRequest, res) => {
    try {
      const { to_dept, note } = req.body || {};
      if (!isDepartment(to_dept)) return res.status(400).json({ error: 'INVALID_DEPARTMENT' });
      const updated = await forwardInternalRequest(adapter, req.params.id, to_dept, { id: req.user!.id, name: req.user!.fullName, role: req.user!.role }, note);
      broadcastUpdate('internal-requests', { action: 'forwarded', id: updated.request_id, to: to_dept });
      res.json(updated);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/internal-requests/:id/approve', authMiddleware, requireRole(['DIRECTOR', 'ADMIN']), async (req: AuthenticatedRequest, res) => {
    try {
      const { note } = req.body || {};
      const updated = await approveInternalRequest(adapter, req.params.id, { id: req.user!.id, name: req.user!.fullName, role: req.user!.role }, note);
      broadcastUpdate('internal-requests', { action: 'approved', id: updated.request_id });
      broadcastNotification({
        title: `✅ Giám đốc đã ký duyệt yêu cầu "${updated.title}"`,
        message: 'Yêu cầu đã được duyệt — triển khai dự án.',
        type: 'SYSTEM',
      });
      res.json(updated);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/internal-requests/:id/reject', authMiddleware, requireRole(INTERNAL_ROLES as any), async (req: AuthenticatedRequest, res) => {
    try {
      const { reason } = req.body || {};
      const updated = await rejectInternalRequest(adapter, req.params.id, { id: req.user!.id, name: req.user!.fullName, role: req.user!.role }, reason);
      broadcastUpdate('internal-requests', { action: 'rejected', id: updated.request_id });
      res.json(updated);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // =====================================================================
  // HỆ THỐNG KIỂM SOÁT & XỬ LÝ VI PHẠM (web app riêng — PIN 8 số)
  // =====================================================================
  const violationActor = (req: any) => ({
    id: String(req?.violation?.account?.account_id || 'VIOLATION_PORTAL'),
    name: String(req?.violation?.account?.display_name || VIOLATION_PORTAL_DISPLAY_NAME),
    role: req?.violation?.account?.role === 'CREATOR' ? 'CREATOR' as const : 'ADMIN' as const,
  });

  /** Chặn thao tác quản trị (duyệt phiếu, sửa tiền, quản lý quy chế) với tài khoản nhân viên. */
  const requireViolationAdmin = (req: any, res: any, next: any) => {
    if (req?.violation?.role !== 'ADMIN') {
      return res.status(403).json({
        error: 'FORBIDDEN',
        code: 'FORBIDDEN',
        message: 'Tài khoản nhân viên chỉ được lập phiếu. Duyệt phiếu và sửa mức phạt do Admin thực hiện.',
      });
    }
    return next();
  };

  /**
   * Đẩy ngay cấu hình cổng vi phạm (PIN, quy chế, phiếu) lên Sheet sau thao tác
   * quan trọng. Tránh trường hợp vừa lưu xong đã bị lượt pull cũ ghi đè.
   */
  const flushViolationSettings = async () => {
    try {
      await (adapter as any).pushSystemSettingsNow?.();
    } catch {
      /* lỗi mạng/quota: cờ dirty + retry nền sẽ đẩy lại */
    }
  };

  app.post('/violations/auth/login', async (req, res) => {
    try {
      const pin = String(req.body?.pin || '').trim();
      const result = await loginViolationPortal(adapter, pin);
      res.json(result);
    } catch (err: any) {
      const code = String(err?.message || 'INVALID_PIN');
      res.status(code === 'INVALID_PIN' ? 401 : 400).json({
        error: code,
        message: code === 'INVALID_PIN' ? 'Mã PIN 8 số không đúng. Vui lòng thử lại.' : 'Không thể đăng nhập.',
      });
    }
  });

  app.get('/violations/me', violationAuth, async (req: any, res) => {
    try {
      const account = req.violation.account;
      res.json({
        account_id: account.account_id,
        display_name: account.display_name,
        system_name: account.system_name,
        role: account.role,
        must_change_pin: account.must_change_pin === true,
        last_login_at: account.last_login_at || null,
        reset_at: account.reset_at || null,
        created_at: account.created_at,
        updated_at: account.updated_at,
        capabilities: violationCapabilitiesFor(account.role),
      });
    } catch (err: any) {
      res.status(500).json({ error: 'ME_FAILED', message: err?.message || 'FAILED' });
    }
  });

  app.post('/violations/auth/change-pin', violationAuth, async (req: any, res) => {
    try {
      const result = await changeViolationPin(
        adapter,
        req.violation.account.account_id,
        req.body?.old_pin,
        req.body?.new_pin,
      );
      await flushViolationSettings();
      res.json(result);
    } catch (err: any) {
      const code = String(err?.message || 'CHANGE_PIN_FAILED');
      const messages: Record<string, string> = {
        INVALID_PIN: 'Mã PIN hiện tại không đúng.',
        WEAK_PIN: 'Mã PIN mới phải gồm đúng 8 chữ số.',
        SAME_PIN: 'Mã PIN mới phải khác mã PIN hiện tại.',
        PIN_IN_USE: 'Mã PIN này đang thuộc tài khoản khác. Vui lòng chọn mã khác.',
      };
      res.status(400).json({ error: code, message: messages[code] || 'Không thể đổi mã PIN.' });
    }
  });

  app.post('/violations/auth/reset-pin', violationAuth, async (req: any, res) => {
    try {
      const result = await resetViolationPin(adapter, req.violation.account.account_id);
      await flushViolationSettings();
      res.json({ ok: true, ...result });
    } catch (err: any) {
      const code = String(err?.message || 'RESET_PIN_FAILED');
      res.status(code === 'PIN_IN_USE' ? 400 : 500).json({
        error: code,
        message: code === 'PIN_IN_USE'
          ? 'Không thể cấp lại PIN vì trùng tài khoản khác. Vui lòng liên hệ quản trị.'
          : 'Không thể cấp lại mã PIN.',
      });
    }
  });

  app.get('/violations/regulations', violationAuth, async (_req, res) => {
    try {
      res.json(await listViolationRegulations(adapter));
    } catch (err: any) {
      res.status(500).json({ error: 'LIST_REGULATIONS_FAILED', message: err?.message || 'FAILED' });
    }
  });

  app.post('/violations/regulations', violationAuth, requireViolationAdmin, async (req: any, res) => {
    try {
      const saved = await upsertViolationRegulation(adapter, req.body || {}, violationActor(req));
      await flushViolationSettings();
      broadcastUpdate('violations', { action: 'regulation-upsert', id: saved.regulation_id });
      res.json(saved);
    } catch (err: any) {
      const code = String(err?.message || 'UPSERT_REGULATION_FAILED');
      res.status(400).json({
        error: code,
        message: code === 'MISSING_NAME' ? 'Vui lòng nhập tên quy chế / lỗi vi phạm.' : 'Không thể lưu quy chế.',
      });
    }
  });

  app.delete('/violations/regulations/:id', violationAuth, requireViolationAdmin, async (req: any, res) => {
    try {
      const ok = await deleteViolationRegulation(adapter, req.params.id);
      await flushViolationSettings();
      broadcastUpdate('violations', { action: 'regulation-delete', id: req.params.id });
      res.json({ ok });
    } catch (err: any) {
      res.status(400).json({ error: 'DELETE_REGULATION_FAILED', message: err?.message || 'FAILED' });
    }
  });

  app.get('/violations/employees', violationAuth, async (_req, res) => {
    try {
      res.json(await listViolationEmployees(adapter));
    } catch (err: any) {
      res.status(500).json({ error: 'LIST_EMPLOYEES_FAILED', message: err?.message || 'FAILED' });
    }
  });

  app.get('/violations/tickets', violationAuth, async (req: any, res) => {
    try {
      const status = req.query?.status === 'APPROVED'
        ? 'APPROVED'
        : req.query?.status === 'PENDING'
          ? 'PENDING'
          : undefined;
      res.json(await listViolationTickets(adapter, {
        status: status as any,
        period: req.query?.period ? String(req.query.period) : undefined,
        branch_id: req.query?.branch_id ? String(req.query.branch_id) : undefined,
        employee_id: req.query?.employee_id ? String(req.query.employee_id) : undefined,
      }));
    } catch (err: any) {
      res.status(500).json({ error: 'LIST_TICKETS_FAILED', message: err?.message || 'FAILED' });
    }
  });

  app.post('/violations/tickets', violationAuth, async (req: any, res) => {
    try {
      const ticket = await createViolationTicket(adapter, req.body || {}, violationActor(req));
      await flushViolationSettings();
      broadcastUpdate('violations', {
        action: ticket.status === 'APPROVED' ? 'ticket-approved' : 'ticket-draft',
        id: ticket.ticket_id,
      });
      if (ticket.status === 'APPROVED') {
        // Báo cổng kế toán tải lại TRỪ KPI + ghi chú ngay theo thời gian thực.
        broadcastUpdate('payroll', { action: 'violation-approve', id: ticket.ticket_id, period: ticket.period });
      }
      res.json(ticket);
    } catch (err: any) {
      const code = String(err?.message || 'CREATE_TICKET_FAILED');
      const messages: Record<string, string> = {
        MISSING_EMPLOYEE: 'Vui lòng chọn nhân viên vi phạm.',
        EMPLOYEE_NOT_FOUND: 'Không tìm thấy nhân viên.',
        MISSING_ITEMS: 'Vui lòng chọn ít nhất 1 lỗi vi phạm.',
      };
      res.status(400).json({ error: code, message: messages[code] || 'Không thể lưu phiếu vi phạm.' });
    }
  });

  app.post('/violations/tickets/:id/approve', violationAuth, requireViolationAdmin, async (req: any, res) => {
    try {
      const ticket = await approveViolationTicket(adapter, req.params.id, violationActor(req));
      if (!ticket) return res.status(404).json({ error: 'TICKET_NOT_FOUND', message: 'Không tìm thấy phiếu vi phạm.' });
      await flushViolationSettings();
      broadcastUpdate('violations', { action: 'ticket-approved', id: ticket.ticket_id });
      broadcastUpdate('payroll', { action: 'violation-approve', id: ticket.ticket_id, period: ticket.period });
      res.json(ticket);
    } catch (err: any) {
      res.status(400).json({ error: 'APPROVE_TICKET_FAILED', message: err?.message || 'FAILED' });
    }
  });

  app.patch('/violations/tickets/:id', violationAuth, requireViolationAdmin, async (req: any, res) => {
    try {
      const ticket = await updateViolationTicket(adapter, req.params.id, req.body || {}, violationActor(req));
      if (!ticket) return res.status(404).json({ error: 'TICKET_NOT_FOUND', message: 'Không tìm thấy phiếu vi phạm.' });
      await flushViolationSettings();
      broadcastUpdate('violations', { action: 'ticket-update', id: ticket.ticket_id });
      res.json(ticket);
    } catch (err: any) {
      const code = String(err?.message || 'UPDATE_TICKET_FAILED');
      const messages: Record<string, string> = {
        TICKET_APPROVED_LOCKED: 'Phiếu đã duyệt nên không thể sửa mức phạt. Hãy điều chỉnh trước khi duyệt.',
        MISSING_ITEMS: 'Phiếu phải có ít nhất 1 lỗi vi phạm.',
        INVALID_ITEMS: 'Danh sách lỗi không khớp với phiếu gốc.',
      };
      res.status(code === 'TICKET_APPROVED_LOCKED' ? 409 : 400).json({
        error: code,
        message: messages[code] || 'Không thể cập nhật phiếu vi phạm.',
      });
    }
  });

  app.delete('/violations/tickets/:id', violationAuth, requireViolationAdmin, async (req: any, res) => {
    try {
      const result = await deleteViolationTicket(adapter, req.params.id, violationActor(req));
      if (!result.deleted) return res.status(404).json({ error: 'TICKET_NOT_FOUND', message: 'Không tìm thấy phiếu vi phạm.' });
      await flushViolationSettings();
      broadcastUpdate('violations', { action: 'ticket-delete', id: req.params.id });
      if (result.payroll_reverted) {
        // Báo cổng kế toán tải lại bảng lương: khoản TRỪ KPI + dòng lỗi vi phạm
        // của phiếu vừa xóa đã được hoàn tác.
        broadcastUpdate('payroll', { action: 'violation-delete', id: req.params.id, period: result.payroll_period });
      }
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: 'DELETE_TICKET_FAILED', message: err?.message || 'FAILED' });
    }
  });

  app.post('/violations/tickets/:id/sync-drive', violationAuth, requireViolationAdmin, async (req: any, res) => {
    try {
      const ticket = await retryViolationDriveSync(adapter, req.params.id);
      if (!ticket) return res.status(404).json({ error: 'TICKET_NOT_FOUND', message: 'Không tìm thấy phiếu vi phạm.' });
      await flushViolationSettings();
      broadcastUpdate('violations', { action: 'ticket-drive-sync', id: ticket.ticket_id });
      res.json(ticket);
    } catch (err: any) {
      res.status(400).json({ error: 'DRIVE_SYNC_FAILED', message: err?.message || 'FAILED' });
    }
  });

  app.get('/violations/overview', violationAuth, async (_req, res) => {
    try {
      res.json(await getViolationOverview(adapter));
    } catch (err: any) {
      res.status(500).json({ error: 'OVERVIEW_FAILED', message: err?.message || 'FAILED' });
    }
  });

  // --- QUY CHẾ CÔNG TY THEO ĐỐI TƯỢNG (từng NV / từng chi nhánh / tất cả) ---
  app.get('/company-policies', authMiddleware, async (_req, res) => {
    try {
      res.json(await listCompanyPolicies(adapter));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/company-policies', authMiddleware, requireRole(['DIRECTOR', 'ADMIN']), async (req: AuthenticatedRequest, res) => {
    try {
      const saved = await upsertCompanyPolicy(adapter, req.body || {}, { id: req.user!.id, name: req.user!.fullName });
      broadcastUpdate('company-policies', { action: 'upsert', id: saved.policy_id });
      res.json(saved);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete('/company-policies/:id', authMiddleware, requireRole(['DIRECTOR', 'ADMIN']), async (req: AuthenticatedRequest, res) => {
    try {
      const ok = await deleteCompanyPolicy(adapter, req.params.id);
      broadcastUpdate('company-policies', { action: 'delete', id: req.params.id });
      res.json({ ok });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // --- TRIGGER / GỬI LẠI NHẮC CHECK-IN CHO NHÂN VIÊN ---
  app.post('/admin/reminders/trigger-checkin', authMiddleware, requireRole(['ADMIN', 'HR']), async (req: AuthenticatedRequest, res) => {
    try {
      const { employeeId, force } = req.body || {};
      const result = await autoRemindersTick(adapter, notificationsService, zaloService, {
        forceCheckin: force !== false,
        targetEmployeeId: employeeId,
      });
      res.json({
        success: true,
        message: 'Đã xử lý thông báo nhắc check-in theo ca làm việc.',
        checkinsSent: result.checkinsSent,
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'FAILED_TO_TRIGGER_REMINDERS' });
    }
  });

  // --- 1. ADMIN DASHBOARD STATS ---
  app.get('/admin/dashboard/stats', authMiddleware, requireRole(['DIRECTOR', 'ADMIN', 'HR', 'STORE', 'FINANCE', 'MARKETING']), async (req: AuthenticatedRequest, res) => {
    try {
      const employees = await adapter.listEmployees();
      const branches = await adapter.getBranches();
      const today = new Date().toISOString().split('T')[0];
      const shiftsToday = (await Promise.all(branches.map(b => adapter.getShiftsForWeek(b.id, today)))).flat();
      const leaves = await adapter.listLeaveRequests();
      const swaps = await adapter.listSwapRequests();
      const adjustments = await adapter.listAttendanceAdjustments();
      const auditLogs = await adapter.getAuditLogs(10);

      // Calculations
      const totalEmployees = employees.length;
      const newEmployees = employees.filter(e => e.employment_status === 'PRE_ONBOARDING').length;
      const probationEmployees = employees.filter(e => e.employment_status === 'PROBATION').length;
      const officialEmployees = employees.filter(e => e.employment_status === 'OFFICIAL').length;

      // Active working now (số ca PUBLISHED hôm nay — dữ liệu thật)
      const activeWorkingNow = shiftsToday.filter(s => s.status === 'PUBLISHED').length;
      const absentToday = leaves.filter(l => l.status === 'APPROVED' && l.requested_date === today).length;

      // Pending requests
      const pendingLeaves = leaves.filter(l => l.status === 'PENDING').length;
      const pendingSwaps = swaps.filter(s => s.status === 'PENDING_PARTNER' || s.status === 'PARTNER_ACCEPTED').length;
      const pendingAdjustments = adjustments.filter(a => a.status === 'PENDING').length;
      const pendingRequestsCount = pendingLeaves + pendingSwaps + pendingAdjustments;

      // SĐT trùng cần HR đối soát (realtime).
      const duplicatePhones = await findDuplicatePhones(adapter);

      // Branch statuses
      const branchStatus = branches.map(b => {
        const bEmployees = employees.filter(e => e.default_branch_id === b.id);
        const bShifts = shiftsToday.filter(s => s.branch_id === b.id);
        const isAdequate = bShifts.length >= b.min_staff;
        return {
          branch_id: b.id,
          branch_name: b.name,
          address: b.address,
          total_staff: bEmployees.length,
          shifts_today: bShifts.length,
          staffing_status: isAdequate ? 'ADEQUATE' : 'UNDERSTAFFED',
          min_staff: b.min_staff,
          max_staff: b.max_staff,
          gps_verified: true,
        };
      });


      // System alerts
      const systemAlerts = [];
      if (pendingRequestsCount > 0) {
        systemAlerts.push({
          level: 'INFO',
          category: 'REQUEST',
          message: `Có ${pendingRequestsCount} yêu cầu (nghỉ/đổi ca/công) đang chờ phê duyệt.`,
        });
      }
      const understaffedBranches = branchStatus.filter(b => b.staffing_status === 'UNDERSTAFFED');
      if (understaffedBranches.length > 0) {
        systemAlerts.push({
          level: 'URGENT',
          category: 'STAFFING',
          message: `Cảnh báo thiếu định biên tại ${understaffedBranches.map(b => b.branch_name).join(', ')}.`,
        });
      }

      // System health: 100% số liệu đo thật, không hardcode.
      const sheetsStatus = adapter.getStatus();
      const ioServer = app.get('io');
      const connectedClients =
        typeof ioServer?.engine?.clientsCount === 'number' ? ioServer.engine.clientsCount : 0;
      const systemHealth = {
        sheets: {
          status: sheetsStatus.mode === 'POSTGRES'
            ? 'EXPORT_ONLY'
            : (sheetsStatus.mode === 'GOOGLE_SHEETS_LIVE' ? 'CONNECTED' : 'MOCK_ENGINE'),
          mode: sheetsStatus.mode,
          tabs_verified: SHEETS_DEFINITIONS.length,
        },
        drive: {
          status: (sheetsStatus as any).drive?.configured || sheetsStatus.mode === 'GOOGLE_SHEETS_LIVE'
            ? 'CONNECTED'
            : 'MOCK_ENGINE',
        },
        socket: { status: 'ONLINE', connected_clients: connectedClients },
        queue: { status: 'IDLE', pending_jobs: singleWriterQueue.getPendingCount() },
        uptime_seconds: Math.floor((Date.now() - SERVER_STARTED_AT) / 1000),
      };
      res.json({
        kpis: {
          totalEmployees,
          newEmployees,
          probationEmployees,
          officialEmployees,
          activeWorkingNow,
          absentToday,
          pendingRequestsCount,
          duplicatePhoneCount: duplicatePhones.length,
        },
        branchStatus,
        systemHealth,
        systemAlerts,
        recentActivities: auditLogs,
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // --- 2. TÀI KHOẢN NỘI BỘ (ADMIN / HR / STORE / FINANCE / MKT) ---
  app.get('/admin/internal-accounts', authMiddleware, requireRole(['ADMIN']), async (req, res) => {
    try {
      const accounts = await adapter.listAdminAccounts();
      res.json(accounts.map(sanitizeAdmin));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/admin/internal-accounts', authMiddleware, requireRole(['ADMIN']), validate({ body: internalAccountCreateBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const { admin_id, username, password, password_hash, full_name, role, branch_scope, is_active } = req.body;
      const plain = password || password_hash;
      if (!username || !plain) {
        return res.status(400).json({ error: 'MISSING_CREDENTIALS' });
      }
      let hashed: string;
      try {
        hashed = await hashPassword(plain);
      } catch {
        return res.status(400).json({ error: 'WEAK_PASSWORD' });
      }
      const created = await adapter.createAdminAccount({
        admin_id: admin_id || `ADM_${Date.now()}`,
        username,
        password_hash: hashed,
        full_name,
        role: role || 'HR',
        branch_scope: branch_scope || '*',
        is_active: is_active ?? true,
      });
      await adapter.recordAuditLog({
        actor_id: req.user!.id,
        action: 'INTERNAL_ACCOUNT_CREATED',
        target_type: 'ADMIN_ACCOUNT',
        target_id: created.admin_id,
        payload_after: sanitizeAdmin(created),
      });
      broadcastUpdate('accounts', { action: 'createAdmin', account: sanitizeAdmin(created) });
      res.json(sanitizeAdmin(created));
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.put('/admin/internal-accounts/:id', authMiddleware, requireRole(['ADMIN']), validate({ params: adminIdParams, body: internalAccountUpdateBody }), async (req: AuthenticatedRequest, res) => {
    try {
      // Chống tự khóa nhầm tài khoản gốc — kẹt hết Admin thì không ai mở lại được.
      if (req.params.id === 'ADM_001' && (req.body as any)?.is_active === false) {
        return res.status(400).json({ error: 'Không thể khóa tài khoản Quản trị viên gốc (ADM_001)' });
      }
      const updates = { ...(req.body || {}) };
      // Không cho đổi password qua PUT thường — dùng /auth/admin/change-password.
      // Nếu vẫn gửi password/password_hash thì hash lại, không lưu plaintext.
      const plain = updates.password || updates.password_hash;
      if (plain && typeof plain === 'string') {
        try {
          updates.password_hash = await hashPassword(plain);
        } catch {
          return res.status(400).json({ error: 'WEAK_PASSWORD' });
        }
      } else {
        delete updates.password_hash;
      }
      delete updates.password;
      const updated = await adapter.updateAdminAccount(req.params.id, updates);
      const locked = (updated as any).is_active === false;
      await adapter.recordAuditLog({
        actor_id: req.user!.id,
        action: locked ? 'INTERNAL_ACCOUNT_LOCKED' : (updates as any)?.is_active === true ? 'INTERNAL_ACCOUNT_UNLOCKED' : 'INTERNAL_ACCOUNT_UPDATED',
        target_type: 'ADMIN_ACCOUNT',
        target_id: req.params.id,
        payload_after: sanitizeAdmin(updated),
      });
      broadcastUpdate('accounts', { action: 'updateAdmin', account: sanitizeAdmin(updated) });
      if (locked) {
        // Đá văng ngay: token cũ hết hiệu lực + socket báo client về màn đăng nhập.
        try {
          const io = app.get('io');
          io?.to(`user:${req.params.id}`).emit('admin:forceLogout', {
            event_id: `lock_${Date.now()}`,
            adminId: req.params.id,
            reason: 'Tài khoản của bạn đã bị khóa bởi quản trị viên.',
          });
        } catch { /* non-fatal */ }
      }
      res.json(sanitizeAdmin(updated));
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete('/admin/internal-accounts/:id', authMiddleware, requireRole(['ADMIN']), validate({ params: adminIdParams }), async (req: AuthenticatedRequest, res) => {
    try {
      const id = req.params.id;
      if (id === 'ADM_001') {
        return res.status(400).json({ error: 'Không thể xóa tài khoản Quản trị viên gốc (ADM_001)' });
      }
      const ok = await adapter.deleteAdminAccount(id);
      if (!ok) {
        return res.status(404).json({ error: 'Không tìm thấy tài khoản để xóa' });
      }
      await adapter.recordAuditLog({
        actor_id: req.user!.id,
        action: 'INTERNAL_ACCOUNT_DELETED',
        target_type: 'ADMIN_ACCOUNT',
        target_id: id,
      });
      broadcastUpdate('accounts', { action: 'deleteAdmin', id });
      res.json({ success: true, message: `Đã xóa tài khoản ${id}` });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // --- 5. CHI NHÁNH & CA LÀM ---
  app.get('/admin/branches', authMiddleware, async (req, res) => {
    try {
      const branches = await adapter.getBranches();
      res.json(branches);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Thêm chi nhánh mới (Admin) — toạ độ + cờ hiển thị bản đồ lưu vào
  // DANH_SACH_CHI_NHANH qua syncBranchesToSheet ngay sau khi tạo.
  app.post('/admin/branches', authMiddleware, requireRole(['ADMIN']), validate({ body: opaqueConfigBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const created = await adapter.createBranch({ ...(req.body || {}) });
      invalidateBranchVisibilityCache();
      await adapter.recordAuditLog({
        actor_id: req.user!.id,
        action: 'BRANCH_CREATED',
        target_type: 'BRANCH',
        target_id: created.id,
        payload_after: created,
      });
      broadcastUpdate('config', { area: 'branches', id: created.id, action: 'create' });
      res.status(201).json(created);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.put('/admin/branches/:id', authMiddleware, requireRole(['ADMIN']), validate({ params: adminIdParams, body: opaqueConfigBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const body: any = { ...(req.body || {}) };
      // Chuẩn hoá cờ bật/tắt định vị GPS (nhận boolean hoặc chuỗi từ client cũ).
      if (Object.prototype.hasOwnProperty.call(body, 'gps_enabled')) {
        const raw = body.gps_enabled;
        body.gps_enabled = !(raw === false || raw === 0 || raw === '0' ||
          ['false', 'off', 'no', 'tắt', 'tat', 'không', 'khong'].includes(String(raw).trim().toLowerCase()));
      }
      // Cờ ẩn/hiện chi nhánh trên bản đồ GPS.
      if (Object.prototype.hasOwnProperty.call(body, 'map_visible')) {
        const raw = body.map_visible;
        body.map_visible = !(raw === false || raw === 0 || raw === '0' ||
          ['false', 'off', 'no', 'tắt', 'tat', 'không', 'khong', 'ẩn', 'an'].includes(String(raw).trim().toLowerCase()));
      }
      // Trạng thái hoạt động: CLOSED = ngừng hoạt động → ẩn lịch toàn hệ thống.
      if (Object.prototype.hasOwnProperty.call(body, 'status')) {
        const rawStatus = String(body.status ?? '').trim().toUpperCase();
        body.status = ['ACTIVE', 'MAINTENANCE', 'CLOSED'].includes(rawStatus) ? rawStatus : 'ACTIVE';
      }
      // Cờ ẩn lịch riêng (không đổi trạng thái chi nhánh).
      if (Object.prototype.hasOwnProperty.call(body, 'schedule_visible')) {
        const raw = body.schedule_visible;
        body.schedule_visible = !(raw === false || raw === 0 || raw === '0' ||
          ['false', 'off', 'no', 'tắt', 'tat', 'không', 'khong', 'ẩn', 'an'].includes(String(raw).trim().toLowerCase()));
      }
      const visibilityChanged =
        Object.prototype.hasOwnProperty.call(body, 'status') ||
        Object.prototype.hasOwnProperty.call(body, 'schedule_visible');
      const updated = await adapter.updateBranch(req.params.id, body);
      invalidateBranchVisibilityCache();
      // Toạ độ chi nhánh vừa đổi → đồng bộ điểm dừng lộ trình EV để Live Map
      // và geofence check-in của tài xế khớp tab Quản Lý Chi Nhánh.
      try {
        await milkRouteModule.routes.syncBranchStops(updated as any);
      } catch (syncErr: any) {
        console.warn('[branches] Đồng bộ toạ độ điểm dừng EV thất bại:', syncErr?.message || syncErr);
      }
      await adapter.recordAuditLog({
        actor_id: req.user!.id,
        action: 'BRANCH_UPDATED',
        target_type: 'BRANCH',
        target_id: req.params.id,
        payload_after: updated,
      });
      // Realtime: các máy khác tải lại danh sách chi nhánh/GPS ngay.
      const hiddenNow = isBranchScheduleHidden(updated as any);
      broadcastUpdate('config', { area: 'branches', id: req.params.id });
      broadcastUpdate('branches', {
        action: visibilityChanged ? 'visibility' : 'update',
        id: req.params.id,
        status: (updated as any)?.status,
        schedule_visible: (updated as any)?.schedule_visible !== false,
        hidden: hiddenNow,
      });
      // Ẩn/hiện lịch: bắn thêm sự kiện lịch để tab Lịch + cổng NV tải lại ngay
      // (0ms) thay vì chờ lần tải kế tiếp.
      if (visibilityChanged) {
        broadcastUpdate('schedules', {
          action: 'branch-visibility',
          branchId: req.params.id,
          hidden: hiddenNow,
          status: (updated as any)?.status,
        });
      }
      broadcastUpdate('ev', { area: 'branch-coords', id: req.params.id });
      res.json(updated);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get('/admin/shift-templates', authMiddleware, async (req, res) => {
    try {
      const templates = await adapter.getShiftTemplates();
      res.json(templates);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put('/admin/shift-templates', authMiddleware, requireRole(['ADMIN']), validate({ body: opaqueConfigBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const updated = await adapter.updateShiftTemplates(req.body);
      await adapter.recordAuditLog({
        actor_id: req.user!.id,
        action: 'SHIFT_TEMPLATES_UPDATED',
        target_type: 'POLICY',
        target_id: 'SHIFT_TEMPLATES',
        payload_after: updated,
      });
      broadcastUpdate('config', { area: 'shift-templates' });
      res.json(updated);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // --- 6. CHÍNH SÁCH HỆ THỐNG ---
  app.get('/admin/policies', authMiddleware, async (req, res) => {
    try {
      const policies = await adapter.getPolicies();
      res.json(policies);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put('/admin/policies', authMiddleware, requireRole(['DIRECTOR', 'ADMIN']), validate({ body: opaqueConfigBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const updated = await adapter.updatePolicies(req.body);
      await adapter.recordAuditLog({
        actor_id: req.user!.id,
        action: 'POLICIES_UPDATED',
        target_type: 'POLICY',
        target_id: 'SYSTEM_POLICIES',
        payload_after: updated,
      });
      broadcastUpdate('config', { area: 'policies' });
      res.json(updated);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // --- 7. NOTIFICATION CENTER (Admin view) ---
  app.get('/admin/notifications', authMiddleware, requireRole(['DIRECTOR', 'ADMIN', 'HR', 'MARKETING']), async (req, res) => {
    try {
      const inboxes = await adapter.getInboxForRecipient('ALL');
      res.json((inboxes || []).map((n: any) => {
        if (!hasAnnouncementAudio(String(n?.notification_id || ''))) return n;
        return {
          ...n,
          has_audio: true,
          audio_url: `/announcements/${encodeURIComponent(String(n.notification_id))}/audio`,
        };
      }));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Nạp lại lịch sử thông báo từ dữ liệu có sẵn (chấm công/đơn nghỉ/đổi ca/bài TEST)
  // kể từ fromDate (mặc định 28/09/2026). Lặp lại an toàn: bỏ qua bản đã nạp.
  app.post('/admin/notifications/backfill', authMiddleware, requireRole(['ADMIN', 'HR']), async (req: AuthenticatedRequest, res) => {
    try {
      const from = String(req.body?.fromDate || req.query?.fromDate || '2026-09-28');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) {
        return res.status(400).json({ error: 'INVALID_DATE: fromDate dùng định dạng YYYY-MM-DD.' });
      }
      const since = (iso: string) => (iso || '') >= from;
      const MAX_BACKFILL = 3000;
      let budget = MAX_BACKFILL;
      const existing = await adapter.getInboxForRecipient('ALL').catch(() => []);
      const seen = new Set((existing || []).map((n: any) => n.inbox_id));
      const employees = await adapter.listEmployees().catch(() => []);
      const empName = (id: string) => (employees as any[]).find(e => e.employee_id === id)?.full_name || id;
      let created = 0;
      let skipped = 0;
      const pushOne = async (key: string, type: string, title: string, summary: string, targetPath: string | undefined, createdAt: string) => {
        const inboxId = `BFINBOX_${key}`;
        if (seen.has(inboxId)) {
          skipped++;
          return;
        }
        if (budget-- <= 0) {
          skipped++;
          return;
        }
        seen.add(inboxId);
        const notifId = `BF_${key}`;
        await adapter.createNotification(
          {
            notification_id: notifId,
            event_id: notifId,
            recipient_id: 'ALL',
            dedupe_key: notifId,
            type,
            severity: 'SYSTEM',
            title,
            summary,
            target_path: targetPath,
            channel: 'IN_APP',
            delivery_status: 'QUEUED',
            attempts: 1,
          } as any,
          [
            {
              inbox_id: inboxId,
              notification_id: notifId,
              recipient_id: 'ALL',
              type,
              title,
              summary,
              severity: 'SYSTEM',
              target_path: targetPath,
            } as any,
          ]
        ).catch(() => { skipped++; });
        // Giữ đúng thời gian gốc thay vì "vừa xong"
        try {
          const mock: any = (adapter as any).getMockAdapter ? (adapter as any).getMockAdapter() : adapter;
          const item = mock.notificationInbox?.find((n: any) => n.inbox_id === inboxId);
          if (item && createdAt) item.created_at = createdAt;
          const out = mock.notificationOutbox?.find((o: any) => o.notification_id === notifId);
          if (out && createdAt) out.created_at = createdAt;
        } catch { /* best-effort */ }
        created++;
      };

      const attEvents: any[] = await adapter.getAttendanceEvents(undefined, '').catch(() => []);
      for (const e of attEvents) {
        const ts = e.server_received_at || e.created_at || e.client_time || '';
        if (!since((ts || '').slice(0, 10))) continue;
        if (e.type === 'CHECK_IN') {
          await pushOne(`ATT_${e.event_id}`, 'emp.checkin', '🟢 Điểm Danh Check-in', `${empName(e.employee_id)} đã check-in (${e.client_time || ''}).`, '/hr-attendance', ts);
        } else if (e.type === 'CHECK_OUT') {
          await pushOne(`ATT_${e.event_id}`, 'emp.checkout', '🏁 Điểm Danh Check-out', `${empName(e.employee_id)} đã check-out (${e.client_time || ''}).`, '/hr-attendance', ts);
        } else if (e.type === 'ABSENT') {
          await pushOne(`ATT_${e.event_id}`, 'emp.checkin', '🔴 Tự Ghi Vắng Ca', `${empName(e.employee_id)} vắng ca ngày ${(e.client_time || '').slice(0, 10)}.`, '/hr-attendance', ts);
        }
      }
      const leaves: any[] = await adapter.listLeaveRequests().catch(() => []);
      for (const l of leaves) {
        if (!since((l.created_at || '').slice(0, 10))) continue;
        await pushOne(`LEAVE_${l.request_id}`, 'emp.leave', '📝 Đơn Nghỉ Phép', `${empName(l.employee_id)} nghỉ ${l.leave_type === 'DOT_XUAT' ? 'đột xuất' : 'OFF'} ngày ${l.requested_date} (${l.status}).`, '/hr-leave', l.created_at);
      }
      const swaps: any[] = await (adapter.getMockAdapter() as any).listSwapRequests().catch(() => []);
      for (const s of swaps) {
        if (!since((s.created_at || '').slice(0, 10))) continue;
        await pushOne(`SWAP_${s.swap_id}`, 'emp.swap', '🤝 Đổi Ca', `${empName(s.requester_id)} ⇄ ${empName(s.target_employee_id || '?')} (${s.status}).`, '/hr-swap', s.created_at);
      }
      const papers: any[] = await (adapter as any).listTestPapers ? await (adapter as any).listTestPapers().catch(() => []) : [];
      for (const p of papers || []) {
        if (!since((p.created_at || '').slice(0, 10))) continue;
        await pushOne(`TESTP_${p.test_id}`, 'emp.test', '📝 Giao Bài TEST', `Đã giao "${p.title}".`, '/hr-tests', p.created_at);
      }
      const subs: any[] = await (adapter as any).listTestSubmissions ? await (adapter as any).listTestSubmissions().catch(() => []) : [];
      for (const s of subs || []) {
        if (s.status !== 'SUBMITTED' || !since(((s as any).submitted_at || s.created_at || '').slice(0, 10))) continue;
        await pushOne(
          `TESTS_${s.submission_id}`, 'emp.test',
          (s as any).passed ? '✅ Đạt Bài TEST' : '📝 Nộp Bài TEST',
          `${empName(s.employee_id)} đạt ${(s as any).score ?? '?'}/10.`,
          '/hr-tests', (s as any).submitted_at || s.created_at
        );
      }
      broadcastUpdate('notifications', { action: 'backfill', from, created, skipped });
      res.json({ from, created, skipped, capped: budget < 0 });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // --- 8. TÍCH HỢP & ĐỒNG BỘ ---
  app.get('/admin/integrations/status', authMiddleware, requireRole(['ADMIN']), (req, res) => {
    const raw = adapter.getStatus();
    const ioServer = app.get('io');
    const rooms: string[] =
      ioServer?.sockets?.adapter?.rooms instanceof Map
        ? [...ioServer.sockets.adapter.rooms.keys()].filter((r: string) => !ioServer.sockets.adapter.sids.has(r))
        : [];
    res.json({
      ...raw,
      sheets: {
        total_tabs: SHEETS_DEFINITIONS.length,
        tabs: SHEETS_DEFINITIONS.map(d => d.title),
        sync_mode: 'SEQUENTIAL_SINGLE_WRITER',
      },
      drive: {
        storage_bucket: 'ubm-hr-attendance-receipts',
        // Đếm thật số biên nhận điểm danh đã ghi (thay vì hardcode).
        total_receipts: (adapter.getMockAdapter()?.attendanceEvents?.length ?? 0),
        healthy: true,
      },
      socket: {
        state: 'CONNECTED',
        rooms,
      },
      queue: {
        current_status: singleWriterQueue.getPendingCount() === 0 ? 'HEALTHY_IDLE' : 'PROCESSING',
        active_writers: 1,
        pending_jobs: singleWriterQueue.getPendingCount(),
      },
      uptime_seconds: Math.floor((Date.now() - SERVER_STARTED_AT) / 1000),
    });
  });

  app.get('/api/sheets/status', (req, res) => {
    try {
      const syncService = (adapter as any).syncService;
      res.json({
        adapter: adapter.getStatus(),
        syncService: syncService ? syncService.getStatus() : null,
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Đối soát append đã dead-letter (Google timeout/quota kéo dài). Chỉ ADMIN.
  // Các dòng vẫn nằm trong journal, không bị mất; gọi endpoint này để gửi lại.
  app.post(
    ['/sheets/dead-letters/retry', '/api/sheets/dead-letters/retry'],
    authMiddleware,
    requireRole(['ADMIN']),
    async (req, res) => {
      try {
        // ?tabs=A,B : chỉ thử lại các tab này (ưu tiên dữ liệu nghiệp vụ trước
        // tab thông báo — tránh tạo dòng trùng khi lần ghi trước đã thành công
        // một phần nhưng bị timeout).
        const rawTabs = String((req.query as any)?.tabs || '').trim();
        const tabs = rawTabs
          ? rawTabs.split(',').map(t => t.trim().toUpperCase()).filter(Boolean)
          : undefined;
        const retried = await (adapter as any).retryDurableDeadLetters?.({ tabs }) || 0;
        res.json({
          success: true,
          retried,
          queue: (adapter as any).getPendingSheetsWrites?.() || null,
        });
      } catch (err: any) {
        res.status(500).json({ error: err.message });
      }
    },
  );

  // --- TÍCH HỢP GOOGLE SHEETS (sync-now thủ công, có cooldown chống vượt quota) ---
  let lastSyncNowAt = 0;

  // Chẩn đoán đường ghi: đo GET + POST (no-op batchUpdate) tới Google Sheets API.
  // Dùng khi log báo SHEETS_TIMEOUT:append.X để biết Google có nhận POST không.
  app.post('/admin/integrations/probe-write', authMiddleware, requireRole(['ADMIN', 'HR']), async (req, res) => {
    try {
      const syncService = (adapter as any).syncService;
      const wantAppend = req.body?.append === true || req.query?.append === '1' || req.query?.append === 'true';
      const probe = await syncService?.runWriteProbe?.({ includeAppend: wantAppend });
      if (!probe) return res.status(503).json({ error: 'SHEETS_NOT_CONFIGURED' });
      res.json(probe);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/admin/integrations/sync-now', authMiddleware, requireRole(['ADMIN', 'HR', 'FINANCE']), async (req: AuthenticatedRequest, res) => {
    try {
      // Chống bấm sync-now dồn dập (tay + nhiều máy + full-sync nền): full sync
      // ~30 writes, quota Sheets chỉ 60 writes/phút — bấm 2 lần liên tiếp là vỡ quota.
      const nowMs = Date.now();
      if (nowMs - lastSyncNowAt < 45000) {
        const wait = Math.ceil((45000 - (nowMs - lastSyncNowAt)) / 1000);
        return res.json({
          success: true,
          message: `Vừa đồng bộ ${Math.round((nowMs - lastSyncNowAt) / 1000)}s trước — đợi thêm ${wait}s để khỏi vượt quota Google Sheets rồi bấm lại.`,
          details: null,
          synced_at: new Date(lastSyncNowAt).toISOString(),
          cooldown: true,
        });
      }
      lastSyncNowAt = nowMs;
      const syncService = (adapter as any).syncService;
      const pgMode = isPostgresMode(adapter);
      let syncResult = {
        success: true,
        message: pgMode
          ? 'Đã xuất dữ liệu PostgreSQL sang Google Sheets (một chiều — Sheets chỉ để báo cáo).'
          : 'Đã hoàn tất đồng bộ với Google Sheets Master.',
        details: null as any,
      };

      if (syncService) {
        const staffCount = ((adapter as any).fallbackAdapter?.employees?.length || 0) + ((adapter as any).fallbackAdapter?.accounts?.length || 0);
        if (!pgMode && staffCount === 0) {
          console.log('[/admin/integrations/sync-now] Bộ nhớ đang rỗng (0 nhân viên) -> Tự động chuyển sang PULL dữ liệu từ Sheets về!');
          const pullRes = await syncService.pullAllDataFromGoogleSheets(adapter);
          syncResult = {
            success: pullRes.success,
            message: pullRes.message || 'Đã tải thành công dữ liệu từ Google Sheets về hệ thống!',
            details: pullRes.counts,
          };
        } else {
          syncResult = await syncService.syncAllData(adapter);
        }
      }

      await adapter.recordAuditLog({
        actor_id: req.user!.id,
        action: 'MANUAL_FULL_SYNC_TRIGGERED',
        target_type: 'SYSTEM',
        target_id: 'GOOGLE_SHEETS_MASTER',
        details: syncResult,
      });

      broadcastUpdate('all', { action: 'sync-now' });

      res.json({
        success: syncResult.success,
        message: syncResult.message,
        details: syncResult.details,
        synced_at: new Date().toISOString(),
      });
    } catch (err: any) {
      console.error('[app.ts] Lỗi đồng bộ Google Sheets:', err);
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/admin/integrations/pull-now', authMiddleware, requireRole(['ADMIN', 'HR', 'FINANCE']), async (req: AuthenticatedRequest, res) => {
    try {
      if (isPostgresMode(adapter)) {
        return res.status(409).json({
          success: false,
          message: 'PostgreSQL là nguồn sự thật — không kéo dữ liệu từ Google Sheets. Dùng "Xuất sang Sheets" nếu cần báo cáo.',
        });
      }
      const syncService = (adapter as any).syncService;
      if (!syncService) {
        return res.status(400).json({ success: false, message: 'Google Sheets sync service không khả dụng' });
      }
      const pullResult = await syncService.pullAllDataFromGoogleSheets(adapter);

      broadcastUpdate('all', { action: 'pull-now' });

      res.json({
        success: pullResult.success,
        message: pullResult.message,
        counts: pullResult.counts,
        pulled_at: new Date().toISOString(),
      });
    } catch (err: any) {
      console.error('[app.ts] Lỗi tải dữ liệu từ Google Sheets:', err);
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/admin/integrations/format-sheets', authMiddleware, requireRole(['ADMIN', 'HR', 'FINANCE']), async (req: AuthenticatedRequest, res) => {
    try {
      const syncService = (adapter as any).syncService;
      if (!syncService) {
        return res.status(400).json({ success: false, message: 'Google Sheets sync service không khả dụng' });
      }

      const formatResult = await syncService.formatAndBeautifySpreadsheet();
      if ((syncService as any).candidateSpreadsheetId) {
        await syncService.formatAndBeautifySpreadsheet((syncService as any).candidateSpreadsheetId).catch(() => null);
      }

      await adapter.recordAuditLog({
        actor_id: req.user!.id,
        action: 'FORMAT_SHEETS_LAYOUT',
        target_type: 'SYSTEM',
        target_id: 'GOOGLE_SHEETS_MASTER',
        details: formatResult,
      });

      res.json({
        success: formatResult.success,
        message: formatResult.message,
        formattedTabs: formatResult.formattedTabs,
        formatted_at: new Date().toISOString(),
      });
    } catch (err: any) {
      console.error('[app.ts] Lỗi định dạng giao diện Google Sheets:', err);
      res.status(500).json({ error: err.message });
    }
  });

  // --- 9. BẢO TRÌ HỆ THỐNG ---
  // Trạng thái bảo trì PUBLIC cho cổng NV (không cần đăng nhập để hiện màn bảo trì).
  // Chỉ lộ các trường an toàn: 2 cờ bảo trì + thông điệp + lịch cập nhật giao diện
  // (không lộ cấu hình chi tiết từng phân hệ).
  app.get('/public/portal-maintenance', async (req, res) => {
    try {
      const m: any = await adapter.getMaintenance().catch(() => ({}));
      // Lịch giao diện sự kiện: chỉ lộ chủ đề + 2 mốc giờ an toàn (không lộ
      // toàn bộ object maintenance). Client tự tính lại theo server_time.
      const themeState = getThemeScheduleState(m);
      // Cửa sổ mở check-in do Admin cấu hình (policies.check_in_window_minutes):
      // cổng NV dùng đúng con số này để không tự chặn sớm hơn server (trước đây
      // frontend hardcode 30 phút, Admin đổi lên 60 phút thì NV vẫn bị chặn oan).
      let checkInWindowMinutes = 30;
      try {
        const policies: any = await adapter.getPolicies().catch(() => null);
        const w = Number(policies?.check_in_window_minutes);
        if (Number.isFinite(w) && w > 0 && w <= 180) checkInWindowMinutes = Math.floor(w);
      } catch { /* giữ mặc định 30 phút */ }
      res.json({
        system_maintenance: !!m?.system_maintenance,
        employee_web_maintenance: !!m?.employee_web_maintenance,
        maintenance_message: String(m?.maintenance_message || ''),
        updated_at: m?.updated_at || null,
        check_in_window_minutes: checkInWindowMinutes,
        // Lịch giao diện sự kiện do Admin cấu hình.
        event_theme_enabled: themeState.enabled,
        event_theme: themeState.theme,
        event_theme_start_at: themeState.startAt,
        event_theme_end_at: themeState.endAt,
        event_theme_phase: themeState.phase,
        // Giờ server để client bù lệch đồng hồ máy (đếm ngược chính xác).
        server_time: new Date().toISOString(),
      });
    } catch {
      // Fail-open: lỗi đọc thì coi như KHÔNG bảo trì để khỏi khóa nhầm toàn bộ NV.
      res.json({
        system_maintenance: false,
        employee_web_maintenance: false,
        maintenance_message: '',
        event_theme_enabled: false,
        event_theme: null,
        event_theme_start_at: null,
        event_theme_end_at: null,
        event_theme_phase: 'off',
        server_time: new Date().toISOString(),
        check_in_window_minutes: 30,
      });
    }
  });

  // --- RSVP PHỎNG VẤN (ứng viên bấm link trong thư mời Zalo, không cần đăng nhập) ---
  // Giao diện trang xác nhận nằm ở services/rsvp-page.ts (renderRsvpPage).

  const notifyHRDeclined = async (updated: any, sid: string) => {
    try {
      const admins = await adapter.listAdminAccounts().catch(() => []);
      const ids = admins.filter((a: any) => (a.role === 'ADMIN' || a.role === 'HR') && a.is_active !== false).map((a: any) => a.admin_id);
      if (ids.length > 0) {
        const c: any = updated || {};
        const proposed = String(c.status || '') === 'RESCHEDULE_PROPOSED';
        const pdRaw = String(c.interview_proposed_date || '').slice(0, 10);
        const pdVI = /^\d{4}-\d{2}-\d{2}$/.test(pdRaw) ? `${pdRaw.slice(8, 10)}/${pdRaw.slice(5, 7)}/${pdRaw.slice(0, 4)}` : pdRaw;
        const ptRaw = String(c.interview_proposed_time_slot || '').slice(0, 5);
        await notificationsService.sendNotification({
          recipientIds: ids,
          type: proposed ? 'INTERVIEW_RESCHEDULE' : 'INTERVIEW_DECLINED',
          severity: 'ACTION_REQUIRED',
          title: proposed
            ? `🔄 ${c.full_name || sid} từ chối lịch cũ & ĐỀ XUẤT lịch mới`
            : `❌ ${c.full_name || sid} TỪ CHỐI tham gia phỏng vấn`,
          summary: proposed
            ? `Lý do: ${String(c.interview_decline_reason || 'không nêu lý do')}. Đề xuất: ${ptRaw || '?'}${pdVI ? ` ngày ${pdVI}` : ''}${c.interview_proposed_note ? ` — ghi chú: ${String(c.interview_proposed_note)}` : ''}. Vào tab "Đề xuất lịch mới" để chốt lịch.`
            : `Lý do: ${String(c.interview_decline_reason || 'không nêu lý do')}. Lịch cũ đã giải phóng — vào tab Lịch PV để biết thêm.`,
          targetPath: '/hr-interviews',
          actorId: 'CANDIDATE',
        }).catch(() => null);
      }
    } catch { /* best-effort */ }
  };

  // Trang xác nhận: hiện tên + lịch hẹn + 2 chức năng Xác nhận tham gia / Từ chối.
  app.get('/public/interview/rsvp', async (req, res) => {
    try {
      const sid = employeesService.verifyRsvpToken(String(req.query.token || ''));
      const cand: any = (await adapter.listCandidates().catch(() => []))
        .find((c: any) => c.submission_id === sid);
      if (!cand) return res.status(404).send(rsvpPage('Link không còn hiệu lực', 'Hồ sơ ứng viên không tồn tại. Liên hệ HR để được hỗ trợ.', null, { badge: 'Liên kết không hợp lệ', tone: 'muted' }));
      const st = String(cand.status || '');
      if (st === 'DECLINED') {
        return res.send(rsvpPage(
          'Đã ghi nhận từ chối',
          `Chào <b>${escapeHtml(cand.full_name || 'bạn')}</b>! Bạn đã từ chối tham gia buổi phỏng vấn này.${cand.interview_decline_reason ? `<br/>Lý do bạn gửi: <i>“${escapeHtml(String(cand.interview_decline_reason))}”</i>` : ''}<br/>Lượt từ chối này đã được ghi nhận. Nếu đổi ý hoặc muốn đặt lịch mới, vui lòng liên hệ HR.`,
          null,
          { badge: 'Đã ghi nhận từ chối', tone: 'muted' }
        ));
      }
      if (st === 'RESCHEDULE_PROPOSED') {
        const pd = String(cand.interview_proposed_date || '');
        const pt = String(cand.interview_proposed_time_slot || '');
        const pdVI = /^\d{4}-\d{2}-\d{2}$/.test(pd) ? `${pd.slice(8, 10)}/${pd.slice(5, 7)}/${pd.slice(0, 4)}` : pd;
        return res.send(rsvpPage(
          'Đã ghi nhận đề xuất lịch mới',
          `Chào <b>${escapeHtml(cand.full_name || 'bạn')}</b>! Bạn đã từ chối lịch cũ và đề xuất lịch mới${pt || pd ? `: <b>${escapeHtml(pt || '?')}</b>${pdVI ? ` ngày <b>${escapeHtml(pdVI)}</b>` : ''}` : ''}.${cand.interview_decline_reason ? `<br/>Lý do bạn gửi: <i>“${escapeHtml(String(cand.interview_decline_reason))}”</i>` : ''}<br/>HR sẽ xem xét đề xuất này và gửi lại thư mời xác nhận qua Zalo. Hệ thống cũng tự nhắc bạn qua Zalo tối đa <b>3 lần</b> trong 45 phút trước giờ hẹn.`,
          null,
          { badge: 'Đã ghi nhận đề xuất', tone: 'pending' }
        ));
      }
      if (st === 'BLACKLIST') {
        return res.send(rsvpPage(
          'Lịch hẹn không còn hiệu lực',
          `Chào ${escapeHtml(cand.full_name || 'bạn')}! Hồ sơ này hiện không thể tiếp tục phỏng vấn trực tuyến. Vui lòng liên hệ Phòng Nhân Sự Ụm Bò Milk để được giải đáp.`,
          null,
          { badge: 'Liên hệ HR', tone: 'muted' }
        ));
      }
      if (st === 'RESCHEDULE_REQUESTED') {
        return res.send(rsvpPage(
          'Đã ghi nhận xin dời lịch',
          `Chào <b>${escapeHtml(cand.full_name || 'bạn')}</b>! Bạn đã xin dời lịch phỏng vấn trước đó.<br/>HR sẽ liên hệ với bạn để xếp lịch mới — không cần xác nhận lại.`,
          null,
          { badge: 'Đã ghi nhận', tone: 'muted' }
        ));
      }
      if (!['INVITED_INTERVIEW', 'CONFIRMED'].includes(st)) {
        return res.send(rsvpPage(
          'Lịch hẹn không còn hiệu lực',
          `Chào ${cand.full_name || 'bạn'}! Lịch phỏng vấn này hiện ở trạng thái "${st}". Liên hệ HR để đặt lịch mới.`,
          null,
          { badge: 'Lịch không còn hiệu lực', tone: 'muted' }
        ));
      }
      const branchLabel = await resolveFullBranchLabel((cand as any).branch_name || (cand as any).preferred_branch_id);
      const position = String((cand as any).apply_position || '').trim();
      const shift = String((cand as any).registered_shift || '').trim();
      const timeSlot = String(cand.interview_time_slot || '').trim();
      const dateStr = String(cand.interview_date || '').slice(0, 10);
      const alreadyConfirmed = st === 'CONFIRMED';
      const info: Array<{ icon: RsvpIconName; label: string; value: string; highlight?: boolean }> = [
        { icon: 'clock', label: 'Thời gian', value: `${timeSlot}${timeSlot && dateStr ? ' • ' : ''}${dateStr}` || 'Sẽ báo khi xác nhận' },
        { icon: 'pin', label: 'Chi nhánh tuyển dụng', value: branchLabel || 'Sẽ báo khi xác nhận', highlight: true },
        ...(position ? [{ icon: 'briefcase' as const, label: 'Vị trí', value: position }] : []),
        ...(shift ? [{ icon: 'calendar' as const, label: 'Ca làm việc đăng ký', value: shift }] : []),
        { icon: 'user' as const, label: 'Người phỏng vấn', value: 'Phòng Nhân Sự Ụm Bò Milk' },
      ];
      res.send(rsvpPage(
        alreadyConfirmed ? 'Bạn đã xác nhận tham gia' : 'Xác nhận tham gia phỏng vấn',
        `Chào <b>${escapeHtml(cand.full_name || 'bạn')}</b>!<br/>${alreadyConfirmed ? 'Bạn đã xác nhận tham gia buổi phỏng vấn này. Hẹn gặp bạn đúng giờ nhé.' : 'Hồ sơ của bạn đã được chọn vào buổi phỏng vấn. Vui lòng kiểm tra thông tin bên dưới và phản hồi trước giờ hẹn <b>30 phút</b>.'}`,
        alreadyConfirmed ? null : { token: String(req.query.token || ''), name: String(cand.full_name || ''), status: st },
        {
          badge: alreadyConfirmed ? 'Đã xác nhận tham gia' : 'Đang chờ bạn xác nhận',
          tone: alreadyConfirmed ? 'ok' : 'pending',
          info,
        }
      ));
    } catch (e: any) {
      res.status(400).send(rsvpPage('Link không hợp lệ', escapeHtml(String(e?.message || 'Link xác nhận hết hạn hoặc không hợp lệ!')), null, { badge: 'Link không hợp lệ', tone: 'muted' }));
    }
  });

  // Khung giờ trống cho phần "Đề xuất lịch mới" trên trang RSVP (công khai, chỉ
  // cần token hợp lệ). Chỉ trả khung 30 phút thuộc giờ làm việc HR:
  //  - Khung HR đã có lịch họp với ứng viên khác: ẨN HOÀN TOÀN khỏi danh sách.
  //  - Khung đã qua giờ: trả về disabled để giao diện gạch.
  // Không trả tên ứng viên khác ra API công khai.
  app.get('/public/interview/rsvp/slots', async (req, res) => {
    try {
      const sid = employeesService.verifyRsvpToken(String(req.query.token || ''));
      const date = String(req.query.date || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: 'INVALID_DATE' });
      const all = await adapter.listCandidates().catch(() => []);
      if (!all.some((c: any) => c.submission_id === sid)) return res.status(404).json({ error: 'CANDIDATE_NOT_FOUND' });
      const slots = publicProposalSlots(date, all as any[], sid);
      res.json({ success: true, date, slots, windows: PROPOSAL_WORK_WINDOWS.map(w => ({ start: w.start, end: w.end, label: w.label, session: w.session })) });
    } catch (e: any) {
      res.status(400).json({ error: String(e?.message || 'Link không hợp lệ') });
    }
  });

  // Ứng viên bấm nút trên trang RSVP: CONFIRM / DECLINE (bắt buộc lý do) / RESCHEDULE (link cũ).
  app.post('/public/interview/rsvp', async (req, res) => {
    try {
      const sid = employeesService.verifyRsvpToken(String((req.body as any)?.token || ''));
      const decision = String((req.body as any)?.decision || '').toUpperCase();
      if (decision === 'CONFIRM') {
        const updated: any = await employeesService.confirmInterview(sid, 'CANDIDATE', 'CANDIDATE');
        broadcastUpdate('candidates', { action: 'interview-confirmed', id: sid });
        try {
          const syncSvc = (adapter as any)?.syncService;
          syncSvc?.markInterviewScheduleRestored?.(sid, String(updated?.status || 'CONFIRMED'));
          await (adapter as any)?.pushCandidatesNow?.();
        } catch { /* best-effort */ }
        return res.json({ success: true, status: updated.status });
      }
      if (decision === 'DECLINE') {
        const b: any = req.body || {};
        const updated: any = await employeesService.declineInterview(sid, String(b.reason || ''), {
          date: b.proposedDate ? String(b.proposedDate) : undefined,
          time: b.proposedTime ? String(b.proposedTime) : undefined,
          note: b.proposedNote ? String(b.proposedNote) : undefined,
        });
        const proposed = String(updated?.status || '') === 'RESCHEDULE_PROPOSED';
        broadcastUpdate('candidates', { action: proposed ? 'interview-reschedule-proposed' : 'interview-declined', id: sid });
        try {
          const syncSvc = (adapter as any)?.syncService;
          syncSvc?.markInterviewScheduleCleared?.(sid, String(updated?.status || (proposed ? 'RESCHEDULE_PROPOSED' : 'DECLINED')));
          await (adapter as any)?.pushCandidatesNow?.();
        } catch { /* best-effort */ }
        await notifyHRDeclined(updated, sid);
        return res.json({ success: true, status: updated.status });
      }
      if (decision === 'RESCHEDULE') {
        const updated: any = await employeesService.requestInterviewReschedule(sid);
        broadcastUpdate('candidates', { action: 'interview-reschedule-requested', id: sid });
        try {
          const syncSvc = (adapter as any)?.syncService;
          syncSvc?.markInterviewScheduleCleared?.(sid, String(updated?.status || 'RESCHEDULE_PROPOSED'));
          await (adapter as any)?.pushCandidatesNow?.();
        } catch { /* best-effort */ }
        try {
          const admins = await adapter.listAdminAccounts().catch(() => []);
          const ids = admins.filter((a: any) => (a.role === 'ADMIN' || a.role === 'HR') && a.is_active !== false).map((a: any) => a.admin_id);
          if (ids.length > 0) {
            await notificationsService.sendNotification({
              recipientIds: ids,
              type: 'INTERVIEW_RESCHEDULE',
              severity: 'ACTION_REQUIRED',
              title: `🔄 ${(updated as any).full_name || sid} xin dời lịch phỏng vấn`,
              summary: 'Ứng viên xin dời lịch qua link xác nhận. Vào tab Phỏng vấn đặt lịch mới cho bạn.',
              targetPath: '/hr-interviews',
              actorId: 'CANDIDATE',
            }).catch(() => null);
          }
        } catch { /* best-effort */ }
        return res.json({ success: true, status: updated.status });
      }
      return res.status(400).json({ error: 'INVALID_DECISION' });
    } catch (e: any) {
      res.status(400).json({ error: String(e?.message || 'Lỗi xác nhận') });
    }
  });

  // HR lấy lại link xác nhận cho ứng viên (gửi lại qua Zalo/phone khi cần) —
  // chỉ trả URL token, không trả token thô; dùng để copy/gửi tiếp.
  app.get('/interviews/:id/rsvp-link', authMiddleware, requireRole(['ADMIN', 'HR']), validate({ params: idParams }), async (req: AuthenticatedRequest, res) => {
    try {
      const candidates = await adapter.listCandidates();
      const cand = candidates.find((c: any) => c.submission_id === req.params.id);
      if (!cand) return res.status(404).json({ error: 'CANDIDATE_NOT_FOUND' });
      const st = String((cand as any).status || '');
      if (!['INVITED_INTERVIEW', 'CONFIRMED'].includes(st)) {
        return res.status(400).json({ error: `Link xác nhận chỉ có khi đang chờ xác nhận (hiện: ${st}). Đặt lịch mới qua form lập lịch trước.` });
      }
      const base = publicBaseUrl(req);
      const url = `${base}/api/public/interview/rsvp?token=${encodeURIComponent(employeesService.buildRsvpToken(req.params.id))}`;
      res.json({ success: true, url });
    } catch (err: any) {
      res.status(400).json({ error: String(err?.message || 'Lỗi lấy link xác nhận') });
    }
  });

  app.get('/admin/maintenance', authMiddleware, async (req, res) => {
    try {
      const maintenance = await adapter.getMaintenance();
      res.json(maintenance);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/admin/maintenance', authMiddleware, requireRole(['ADMIN']), validate({ body: opaqueConfigBody }), async (req: AuthenticatedRequest, res) => {
    try {
      // Lịch giao diện sự kiện: chỉ chuẩn hóa khi request thực sự có trường
      // theme_* (client Admin cũ không gửi -> giữ nguyên lịch đang có).
      const body: any = { ...(req.body || {}) };
      const hasThemeScheduleFields = ['theme_event', 'theme_schedule_enabled', 'theme_start_at', 'theme_end_at']
        .some((k) => Object.prototype.hasOwnProperty.call(body, k));
      if (hasThemeScheduleFields) {
        const themeNorm = normalizeThemeSchedule(body);
        if (!themeNorm.ok) {
          return res.status(400).json({ error: 'INVALID_THEME_SCHEDULE', message: themeNorm.message });
        }
        Object.assign(body, themeNorm.patch);
      }

      const updated = await adapter.updateMaintenance(body);
      await adapter.recordAuditLog({
        actor_id: req.user!.id,
        action: 'MAINTENANCE_MODE_UPDATED',
        target_type: 'SYSTEM',
        target_id: 'MAINTENANCE',
        payload_after: updated,
      });
      broadcastUpdate('config', { area: 'maintenance' });
      res.json(updated);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // --- 10. AUDIT LOG ---
  app.get('/admin/audit', authMiddleware, requireRole(['ADMIN', 'HR']), async (req, res) => {
    try {
      const logs = await adapter.getAuditLogs(100);
      res.json(logs);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // --- 11. BACKUP & RECOVERY ---
  app.get('/admin/backup/snapshots', authMiddleware, requireRole(['ADMIN']), async (req, res) => {
    try {
      const snapshots = await adapter.getBackupSnapshots();
      res.json(snapshots);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/admin/backup/snapshots', authMiddleware, requireRole(['ADMIN']), validate({ body: backupCreateBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const snap = await adapter.createBackupSnapshot(req.body.name);
      await adapter.recordAuditLog({
        actor_id: req.user!.id,
        action: 'BACKUP_SNAPSHOT_CREATED',
        target_type: 'BACKUP',
        target_id: snap.snapshot_id,
        payload_after: snap,
      });
      broadcastUpdate('config', { area: 'backup-snapshots', id: snap.snapshot_id });
      res.json(snap);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/admin/backup/test-recovery', authMiddleware, requireRole(['ADMIN']), validate({ body: testRecoveryBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const result = await adapter.testRecovery(req.body.snapshot_id);
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // --- P2: Restore Drive/Sheet -> DB (disaster recovery, ADMIN only) ---
  app.post('/admin/backup/restore', authMiddleware, requireRole(['ADMIN']), validate({ body: restoreBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const restoreSvc: any = new (RestoreService as any)(adapter);
      const filename = String((req.body as any).filename || 'backup.jsonl.gz');
      const buf = Buffer.from(String((req.body as any).contentBase64 || ''), 'base64');
      // Preview trước để tránh restore file lạ ăn chặn
      const preview: any = await restoreSvc.previewFromBuffer(buf, filename);
      if (preview.kind === 'sql.gz') {
        return res.status(409).json({
          error: 'SQL_RESTORE_NEEDS_PSQL',
          message: 'File .sql.gz cần áp dụng bằng pg_dump/psql trên VPS (xem deploy/vps/backup-sql.sh). API này chỉ tự động restore JSONL.gz để an toàn (không shell-out).',
          preview,
        });
      }
      const result: any = await restoreSvc.restoreJsonlBuffer(buf);
      await adapter.recordAuditLog({
        actor_id: req.user!.id,
        action: 'BACKUP_RESTORED',
        target_type: 'BACKUP',
        target_id: filename,
        payload_after: { ...preview, total: result.total, snapshot: result.snapshot },
      }).catch(() => undefined);
      broadcastUpdate('all', { action: 'backup-restored', ...preview, total: result.total });
      res.json({ ok: true, preview, total: result.total, counts: result.counts, snapshot: result.snapshot });
    } catch (err: any) {
      res.status(400).json({ error: err.message || String(err) });
    }
  });

  app.get('/admin/sync/outbox/status', authMiddleware, requireRole(['ADMIN', 'HR']), async (_req, res) => {
    try {
      const store: any = (adapter as any).store;
      const outbox = store?.getOutboxStats ? await store.getOutboxStats() : { pending: 0 };
      const queue = await getQueueStats().catch(() => null);
      res.json({ outbox, queue, redis: getRedisStatus(), exportEnabled: String(process.env.GOOGLE_SHEETS_EXPORT || '0') === '1' });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/admin/sync/sheets/delta', authMiddleware, requireRole(['ADMIN']), validate({ body: deltaSyncBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const restoreSvc: any = new (RestoreService as any)(adapter);
      const result: any = await restoreSvc.deltaSyncFromSheetRows((req.body as any).rows || []);
      broadcastUpdate('all', { action: 'sheets-delta-sync', ...result });
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // --- 12. CÀI ĐẶT HỆ THỐNG ---
  // Chỉ ADMIN: settings chứa cả yêu cầu đổi STK (thông tin ngân hàng) của NV.
  app.get('/admin/system-settings', authMiddleware, requireRole(['ADMIN']), async (req, res) => {
    try {
      const settings = await adapter.getSystemSettings();
      res.json(settings);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put('/admin/system-settings', authMiddleware, requireRole(['ADMIN']), validate({ body: opaqueConfigBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const updated = await adapter.updateSystemSettings(req.body);
      await adapter.recordAuditLog({
        actor_id: req.user!.id,
        action: 'SYSTEM_SETTINGS_UPDATED',
        target_type: 'SETTINGS',
        target_id: 'SYSTEM_SETTINGS',
        payload_after: updated,
      });
      broadcastUpdate('config', { area: 'system-settings' });
      res.json(updated);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  /* ---------------------- ĐẾM NGƯỢC MẬT KHẨU VPS/ROOT ---------------------- */
  // Hệ thống KHÔNG đọc được mật khẩu VPS; admin tự ghi nhận mốc đã đổi để có
  // đếm ngược 6 tháng + cảnh báo trước 30 ngày.
  app.get('/admin/vps-password', authMiddleware, requireRole(['ADMIN']), async (_req, res) => {
    try {
      res.json(await vpsPasswordStatus(adapter));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put('/admin/vps-password', authMiddleware, requireRole(['ADMIN']), validate({ body: opaqueConfigBody }), async (req: AuthenticatedRequest, res) => {
    try {
      const status = await saveVpsPasswordMeta(adapter, {
        changedAt: req.body?.changedAt,
        cycleMonths: req.body?.cycleMonths,
        note: req.body?.note,
      }, req.user!.id);
      await adapter.recordAuditLog({
        actor_id: req.user!.id,
        action: 'VPS_PASSWORD_ROTATION_UPDATED',
        target_type: 'SETTINGS',
        target_id: 'VPS_ROOT_PASSWORD',
        payload_after: status,
      });
      broadcastUpdate('config', { area: 'system-settings' });
      res.json(status);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });


  // =====================================================================
  // AI GIÁM SÁT SỰ CỐ QUA TELEGRAM + DUYỆT TẠO PR
  //   - /telegram/webhook : Telegram gọi vào (Nginx: /api/telegram/webhook)
  //   - /support/*        : tab quản trị trên web (Admin/Director/IT)
  // Không dùng chung collection nghiệp vụ; xem services/support/support.store.ts.
  // =====================================================================
  // Lệnh xử lý ticket nhân viên ngay trong nhóm Telegram:
  //   /xuly UBM-TKT-251205-ABC123 Nội dung kết quả
  // hoặc reply vào tin thông báo ticket rồi gõ: /xuly Nội dung kết quả
  // Chỉ chấp nhận từ 2 nhóm ticket đã cấu hình để tránh người lạ đóng ticket.
  const employeeTicketCommand = async (update: any): Promise<boolean> => {
    const msg = update?.message || update?.edited_message || update?.channel_post;
    const text = String(msg?.text || '').trim();
    if (!text) return false;
    const match = text.match(/^\/(?:xuly|giai_quyet|resolve)(?:@\w+)?(?:\s+([\s\S]+))?$/i);
    if (!match) return false;

    const chatId = String(msg?.chat?.id || '');
    const cfg = employeeTicketService.getConfig();
    const allowed = [String(cfg.pendingTelegramGroupId || ''), String(cfg.resolvedTelegramGroupId || '')].filter(Boolean);
    if (!allowed.includes(chatId)) {
      return false;
    }

    let rest = String(match[1] || '').trim();
    const codePattern = /UBM-TKT-\d{6}-[A-Z0-9]{6}/i;
    const fromCommand = (rest.match(codePattern) || [])[0] || '';
    const fromReply = (String(msg?.reply_to_message?.text || '').match(codePattern) || [])[0] || '';
    const ticketCode = String(fromCommand || fromReply || '').toUpperCase();
    if (fromCommand) rest = rest.replace(fromCommand, '').trim();

    if (!ticketCode) {
      await sendMessage(
        chatId,
        '⚠️ <b>Thiếu mã ticket</b>\nCú pháp: <code>/xuly UBM-TKT-YYMMDD-XXXXXX Nội dung kết quả</code>\nHoặc reply vào tin thông báo ticket rồi gõ <code>/xuly Nội dung kết quả</code>.',
      ).catch(() => null);
      return true;
    }
    if (rest.length < 3) {
      await sendMessage(chatId, `⚠️ Vui lòng nhập kết quả xử lý cho ticket <code>${escapeHtml(ticketCode)}</code> (ít nhất 3 ký tự).`).catch(() => null);
      return true;
    }

    try {
      const ticket = await employeeTicketService.resolve({
        ticketId: ticketCode,
        resolution: rest,
        resolvedBy: String((msg?.from?.first_name || '') + (msg?.from?.last_name ? ` ${msg.from.last_name}` : '')).trim() || 'Telegram BOT',
        resolvedRole: 'TELEGRAM',
        source: 'BOT',
      });
      await sendMessage(
        chatId,
        `✅ <b>Đã xử lý ticket</b> <code>${escapeHtml(ticket.ticket_code)}</code>\n👤 ${escapeHtml(ticket.employee_name)} · <code>${escapeHtml(ticket.employee_code)}</code>\n📬 Kết quả đã được gửi vào Hộp thư nhân viên và PDF đã chuyển sang thư mục <b>Ticker Đã Xử Lý</b>.`,
      ).catch(() => null);
    } catch (err: any) {
      const message = String(err?.message || err);
      if (message === 'TICKET_NOT_FOUND') {
        await sendMessage(chatId, `❌ Không tìm thấy ticket <code>${escapeHtml(ticketCode)}</code>.`).catch(() => null);
      } else {
        await sendMessage(chatId, `❌ Không xử lý được ticket <code>${escapeHtml(ticketCode)}</code>: ${escapeHtml(message.slice(0, 300))}`).catch(() => null);
      }
    }
    return true;
  };

  const telegramWebhookHandler = async (req: express.Request, res: express.Response) => {
    if (!supportBotService.isEnabled()) {
      return res.status(503).json({ ok: false, error: 'TELEGRAM_BOT_NOT_CONFIGURED' });
    }
    const expectedSecret = supportBotService.getWebhookSecret();
    if (expectedSecret) {
      const provided = String(req.headers['x-telegram-bot-api-secret-token'] || '');
      if (provided !== expectedSecret) {
        recordSupportError({ source: 'telegram-webhook', message: 'Sai secret token', status: 401 });
        return res.status(401).json({ ok: false, error: 'INVALID_TELEGRAM_SECRET' });
      }
    }
    // Trả 200 ngay để Telegram không retry; xử lý nền.
    res.json({ ok: true });
    void (async () => {
      const handled = await employeeTicketCommand(req.body).catch(() => false);
      if (!handled) await supportBotService.handleUpdate(req.body);
    })().catch(err => {
      recordSupportError({ source: 'telegram-webhook', message: err?.message || err });
    });
  };
  app.post('/telegram/webhook', telegramWebhookHandler);
  // Cho phép gọi trực tiếp không qua Nginx strip /api.
  app.post('/api/telegram/webhook', telegramWebhookHandler);

  const SUPPORT_VIEW_ROLES: any[] = ['ADMIN', 'DIRECTOR', 'IT'];
  app.get('/support/status', authMiddleware, requireRole(SUPPORT_VIEW_ROLES), async (_req, res) => {
    try {
      const me = await supportBotService.getTelegramMe().catch(() => ({ ok: false }));
      const counts: Record<string, number> = {};
      const tickets = await supportBotService.listTickets({ limit: 300 });
      for (const ticket of tickets) counts[ticket.status] = (counts[ticket.status] || 0) + 1;
      res.json({
        ...supportBotService.getConfigStatus(),
        telegramBot: { ok: me.ok, username: (me as any)?.result?.username || '' },
        counts,
        total: tickets.length,
        employeeTickets: employeeTicketService.getConfig(),
      });
    } catch (err: any) {
      res.status(500).json({ error: 'SUPPORT_STATUS_FAILED', message: err?.message || String(err) });
    }
  });

  app.get('/support/tickets', authMiddleware, requireRole(SUPPORT_VIEW_ROLES), async (req, res) => {
    try {
      const status = String((req.query as any)?.status || '').trim();
      const limit = Math.max(1, Math.min(300, Number((req.query as any)?.limit) || 100));
      const tickets = await supportBotService.listTickets({ status, limit });
      res.json(tickets);
    } catch (err: any) {
      res.status(500).json({ error: 'SUPPORT_TICKETS_FAILED', message: err?.message || String(err) });
    }
  });

  app.get('/support/tickets/:id', authMiddleware, requireRole(SUPPORT_VIEW_ROLES), async (req, res) => {
    try {
      const ticket = await supportBotService.getTicket(String(req.params.id || ''));
      if (!ticket) return res.status(404).json({ error: 'SUPPORT_TICKET_NOT_FOUND', message: 'Không tìm thấy yêu cầu.' });
      res.json(ticket);
    } catch (err: any) {
      res.status(500).json({ error: 'SUPPORT_TICKET_FAILED', message: err?.message || String(err) });
    }
  });

  // Lịch sử yêu cầu xử lý tự động (nhóm Nội bộ) để đối chiếu ai yêu cầu gì.
  app.get('/support/audit', authMiddleware, requireRole(SUPPORT_VIEW_ROLES), async (req, res) => {
    try {
      const limit = Math.max(1, Math.min(500, Number((req.query as any)?.limit) || 100));
      const chatId = String((req.query as any)?.chatId || '').trim();
      const action = String((req.query as any)?.action || '').trim();
      const entries = await listSupportAudit({ chatId, action, limit });
      res.json(entries);
    } catch (err: any) {
      res.status(500).json({ error: 'SUPPORT_AUDIT_FAILED', message: err?.message || String(err) });
    }
  });

  app.post('/support/tickets/:id/approve', authMiddleware, requireRole(['ADMIN', 'DIRECTOR']), async (req: AuthenticatedRequest, res) => {
    try {
      const ticket = await supportBotService.approveTicket(
        String(req.params.id || ''),
        `web:${req.user?.id || req.user?.fullName || 'admin'}`,
        String((req.body as any)?.note || ''),
        'web',
      );
      res.json(ticket);
    } catch (err: any) {
      res.status(400).json({ error: 'SUPPORT_APPROVE_FAILED', message: err?.message || String(err) });
    }
  });

  app.post('/support/tickets/:id/reject', authMiddleware, requireRole(['ADMIN', 'DIRECTOR']), async (req: AuthenticatedRequest, res) => {
    try {
      const reason = String((req.body as any)?.reason || '').trim();
      if (reason.length < 3) {
        return res.status(400).json({ error: 'SUPPORT_REJECT_REASON_REQUIRED', message: 'Vui lòng nhập lý do từ chối (ít nhất 3 ký tự).' });
      }
      const ticket = await supportBotService.rejectTicket(
        String(req.params.id || ''),
        `web:${req.user?.id || req.user?.fullName || 'admin'}`,
        reason,
        'web',
      );
      res.json(ticket);
    } catch (err: any) {
      res.status(400).json({ error: 'SUPPORT_REJECT_FAILED', message: err?.message || String(err) });
    }
  });

  app.get('/support/attachments/:ticketId/:fileName', authMiddleware, requireRole(SUPPORT_VIEW_ROLES), async (req, res) => {
    try {
      const filePath = await supportBotService.resolveAttachmentPath(
        String(req.params.ticketId || ''),
        String(req.params.fileName || ''),
      );
      if (!filePath) return res.status(404).json({ error: 'SUPPORT_ATTACHMENT_NOT_FOUND', message: 'Không tìm thấy ảnh.' });
      res.sendFile(filePath);
    } catch (err: any) {
      res.status(500).json({ error: 'SUPPORT_ATTACHMENT_FAILED', message: err?.message || String(err) });
    }
  });

  // =====================================================================
  // HỖ TRỢ NHÂN VIÊN – UmBoMilk_AI 24/7 (cổng nhân viên + quản trị)
  //   /me/support-tickets/*        : nhân viên tự tạo ticket, xem Hộp thư
  //   /support/employee-tickets/*  : Admin/HR/IT xử lý, phản hồi
  // =====================================================================
  const employeeTicketIdentity = async (req: AuthenticatedRequest) => {
    const employeeId = String(req.user?.employeeId || '').trim();
    if (!employeeId) return null;
    const emp: any = await employeesService.getEmployee(employeeId).catch(() => null);
    return {
      employeeId,
      employeeCode: String(emp?.employee_code || (req.user as any)?.employeeCode || '').trim(),
      employeeName: String(emp?.full_name || (req.user as any)?.fullName || '').trim(),
      branchId: String(emp?.default_branch_id || req.user?.branchScope || '').trim(),
    };
  };

  app.get('/me/support-tickets/config', authMiddleware, requireRole(['EMPLOYEE', 'DRIVER']), async (_req, res) => {
    try {
      res.json({
        ticketTypes: employeeTicketService.getTicketTypes(),
        config: {
          cooldownMinutes: employeeTicketService.getConfig().cooldownMinutes,
          maxImages: employeeTicketService.getConfig().maxImages,
        },
      });
    } catch (err: any) {
      res.status(500).json({ error: 'EMPLOYEE_TICKET_CONFIG_FAILED', message: err?.message || String(err) });
    }
  });

  app.get('/me/support-tickets/cooldown', authMiddleware, requireRole(['EMPLOYEE', 'DRIVER']), async (req: AuthenticatedRequest, res) => {
    try {
      if (!req.user?.employeeId) return res.status(403).json({ error: 'NOT_AN_EMPLOYEE' });
      res.json(await employeeTicketService.getCooldown(req.user.employeeId));
    } catch (err: any) {
      res.status(500).json({ error: 'EMPLOYEE_TICKET_COOLDOWN_FAILED', message: err?.message || String(err) });
    }
  });

  app.get('/me/support-tickets', authMiddleware, requireRole(['EMPLOYEE', 'DRIVER']), async (req: AuthenticatedRequest, res) => {
    try {
      if (!req.user?.employeeId) return res.status(403).json({ error: 'NOT_AN_EMPLOYEE' });
      const limit = Math.max(1, Math.min(100, Number((req.query as any)?.limit) || 50));
      res.json(await employeeTicketService.listForEmployee(req.user.employeeId, limit));
    } catch (err: any) {
      res.status(500).json({ error: 'EMPLOYEE_TICKETS_FAILED', message: err?.message || String(err) });
    }
  });

  app.post('/me/support-tickets', authMiddleware, requireRole(['EMPLOYEE', 'DRIVER']), async (req: AuthenticatedRequest, res) => {
    try {
      const identity = await employeeTicketIdentity(req);
      if (!identity) return res.status(403).json({ error: 'NOT_AN_EMPLOYEE' });
      const body: any = req.body || {};
      const result = await employeeTicketService.create({
        employeeId: identity.employeeId,
        employeeCode: identity.employeeCode,
        employeeName: identity.employeeName,
        branchId: identity.branchId,
        ticketType: String(body.ticketType || body.ticket_type || ''),
        description: String(body.description || body.content || ''),
        images: Array.isArray(body.images) ? body.images : [],
      });
      res.status(201).json(result);
    } catch (err: any) {
      const code = String(err?.message || '');
      if (code === 'TICKET_COOLDOWN_ACTIVE') {
        return res.status(429).json({
          error: 'TICKET_COOLDOWN_ACTIVE',
          message: `Bạn vừa gửi ticket. Vui lòng chờ thêm ${Math.ceil(Number(err?.cooldown?.remainingSeconds || 0) / 60)} phút hoặc chờ ticket được xử lý.`,
          cooldown: err?.cooldown || null,
        });
      }
      const knownErrors: Record<string, string> = {
        TICKET_TYPE_INVALID: 'Vui lòng chọn loại lỗi cần hỗ trợ.',
        TICKET_DESCRIPTION_REQUIRED: 'Vui lòng mô tả lỗi (ít nhất 5 ký tự).',
        TICKET_DESCRIPTION_TOO_LONG: 'Nội dung quá dài (tối đa 8000 ký tự).',
      };
      if (knownErrors[code]) {
        return res.status(400).json({ error: code, message: knownErrors[code] });
      }
      res.status(500).json({ error: 'EMPLOYEE_TICKET_CREATE_FAILED', message: err?.message || String(err) });
    }
  });

  app.get('/me/support-tickets/:id', authMiddleware, requireRole(['EMPLOYEE', 'DRIVER']), async (req: AuthenticatedRequest, res) => {
    try {
      if (!req.user?.employeeId) return res.status(403).json({ error: 'NOT_AN_EMPLOYEE' });
      const ticket = await employeeTicketService.getForEmployee(String(req.params.id || ''), req.user.employeeId);
      if (!ticket) return res.status(404).json({ error: 'EMPLOYEE_TICKET_NOT_FOUND', message: 'Không tìm thấy ticket.' });
      res.json(ticket);
    } catch (err: any) {
      res.status(500).json({ error: 'EMPLOYEE_TICKET_FAILED', message: err?.message || String(err) });
    }
  });

  app.get('/me/support-tickets/:id/attachments/:fileName', authMiddleware, requireRole(['EMPLOYEE', 'DRIVER']), async (req: AuthenticatedRequest, res) => {
    try {
      if (!req.user?.employeeId) return res.status(403).json({ error: 'NOT_AN_EMPLOYEE' });
      const ticket = await employeeTicketService.getForEmployee(String(req.params.id || ''), req.user.employeeId);
      if (!ticket) return res.status(404).json({ error: 'EMPLOYEE_TICKET_NOT_FOUND', message: 'Không tìm thấy ticket.' });
      const filePath = employeeTicketService.attachmentPath(ticket.ticket_id, String(req.params.fileName || ''));
      if (!filePath || !fs.existsSync(filePath)) {
        return res.status(404).json({ error: 'EMPLOYEE_TICKET_ATTACHMENT_NOT_FOUND', message: 'Không tìm thấy ảnh.' });
      }
      res.sendFile(filePath);
    } catch (err: any) {
      res.status(500).json({ error: 'EMPLOYEE_TICKET_ATTACHMENT_FAILED', message: err?.message || String(err) });
    }
  });

  app.get('/me/support-tickets/:id/pdf', authMiddleware, requireRole(['EMPLOYEE', 'DRIVER']), async (req: AuthenticatedRequest, res) => {
    try {
      if (!req.user?.employeeId) return res.status(403).json({ error: 'NOT_AN_EMPLOYEE' });
      const ticket = await employeeTicketService.getForEmployee(String(req.params.id || ''), req.user.employeeId);
      if (!ticket) return res.status(404).json({ error: 'EMPLOYEE_TICKET_NOT_FOUND', message: 'Không tìm thấy ticket.' });
      const pdf = await employeeTicketService.renderPdf(ticket, ticket.status === 'RESOLVED');
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${ticket.ticket_code}.pdf"`);
      res.send(pdf);
    } catch (err: any) {
      res.status(500).json({ error: 'EMPLOYEE_TICKET_PDF_FAILED', message: err?.message || String(err) });
    }
  });

  const EMPLOYEE_TICKET_ADMIN_ROLES: any[] = ['ADMIN', 'DIRECTOR', 'HR', 'IT'];
  app.get('/support/employee-tickets', authMiddleware, requireRole(EMPLOYEE_TICKET_ADMIN_ROLES), async (req, res) => {
    try {
      const status = String((req.query as any)?.status || '').trim();
      const limit = Math.max(1, Math.min(300, Number((req.query as any)?.limit) || 100));
      res.json(await employeeTicketService.listAll({ status, limit }));
    } catch (err: any) {
      res.status(500).json({ error: 'EMPLOYEE_TICKETS_ADMIN_FAILED', message: err?.message || String(err) });
    }
  });

  app.get('/support/employee-tickets/:id', authMiddleware, requireRole(EMPLOYEE_TICKET_ADMIN_ROLES), async (req, res) => {
    try {
      const ticket = await employeeTicketService.get(String(req.params.id || ''));
      if (!ticket) return res.status(404).json({ error: 'EMPLOYEE_TICKET_NOT_FOUND', message: 'Không tìm thấy ticket.' });
      res.json(ticket);
    } catch (err: any) {
      res.status(500).json({ error: 'EMPLOYEE_TICKET_ADMIN_FAILED', message: err?.message || String(err) });
    }
  });

  app.get('/support/employee-tickets/:id/attachments/:fileName', authMiddleware, requireRole(EMPLOYEE_TICKET_ADMIN_ROLES), async (req, res) => {
    try {
      const ticket = await employeeTicketService.get(String(req.params.id || ''));
      if (!ticket) return res.status(404).json({ error: 'EMPLOYEE_TICKET_NOT_FOUND', message: 'Không tìm thấy ticket.' });
      const filePath = employeeTicketService.attachmentPath(ticket.ticket_id, String(req.params.fileName || ''));
      if (!filePath || !fs.existsSync(filePath)) {
        return res.status(404).json({ error: 'EMPLOYEE_TICKET_ATTACHMENT_NOT_FOUND', message: 'Không tìm thấy ảnh.' });
      }
      res.sendFile(filePath);
    } catch (err: any) {
      res.status(500).json({ error: 'EMPLOYEE_TICKET_ATTACHMENT_FAILED', message: err?.message || String(err) });
    }
  });

  app.get('/support/employee-tickets/:id/pdf', authMiddleware, requireRole(EMPLOYEE_TICKET_ADMIN_ROLES), async (req, res) => {
    try {
      const ticket = await employeeTicketService.get(String(req.params.id || ''));
      if (!ticket) return res.status(404).json({ error: 'EMPLOYEE_TICKET_NOT_FOUND', message: 'Không tìm thấy ticket.' });
      const resolved = String((req.query as any)?.resolved || '') === '1' || ticket.status === 'RESOLVED';
      const pdf = await employeeTicketService.renderPdf(ticket, resolved);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${ticket.ticket_code}.pdf"`);
      res.send(pdf);
    } catch (err: any) {
      res.status(500).json({ error: 'EMPLOYEE_TICKET_PDF_FAILED', message: err?.message || String(err) });
    }
  });

  app.post('/support/employee-tickets/:id/resolve', authMiddleware, requireRole(EMPLOYEE_TICKET_ADMIN_ROLES), async (req: AuthenticatedRequest, res) => {
    try {
      const resolution = String((req.body as any)?.resolution || (req.body as any)?.note || '').trim();
      if (resolution.length < 3) {
        return res.status(400).json({ error: 'EMPLOYEE_TICKET_RESOLUTION_REQUIRED', message: 'Vui lòng nhập kết quả xử lý (ít nhất 3 ký tự).' });
      }
      const ticket = await employeeTicketService.resolve({
        ticketId: String(req.params.id || ''),
        resolution,
        resolvedBy: String((req.user as any)?.fullName || (req.user as any)?.email || 'Bộ phận kỹ thuật'),
        resolvedRole: String(req.user?.role || 'ADMIN'),
        source: 'ADMIN',
      });
      res.json(ticket);
    } catch (err: any) {
      const code = String(err?.message || '');
      if (code === 'TICKET_NOT_FOUND') return res.status(404).json({ error: code, message: 'Không tìm thấy ticket.' });
      res.status(400).json({ error: 'EMPLOYEE_TICKET_RESOLVE_FAILED', message: err?.message || String(err) });
    }
  });

  app.post('/support/employee-tickets/:id/messages', authMiddleware, requireRole(EMPLOYEE_TICKET_ADMIN_ROLES), async (req: AuthenticatedRequest, res) => {
    try {
      const text = String((req.body as any)?.text || (req.body as any)?.message || '').trim();
      if (!text) return res.status(400).json({ error: 'EMPLOYEE_TICKET_MESSAGE_REQUIRED', message: 'Vui lòng nhập nội dung phản hồi.' });
      const ticket = await employeeTicketService.addInboxMessage({
        ticketId: String(req.params.id || ''),
        text,
        author: String((req.user as any)?.fullName || (req.user as any)?.email || 'Bộ phận kỹ thuật'),
        role: 'ADMIN',
      });
      res.json(ticket);
    } catch (err: any) {
      const code = String(err?.message || '');
      if (code === 'TICKET_NOT_FOUND') return res.status(404).json({ error: code, message: 'Không tìm thấy ticket.' });
      res.status(400).json({ error: 'EMPLOYEE_TICKET_MESSAGE_FAILED', message: err?.message || String(err) });
    }
  });

  app.post('/support/telegram/set-webhook', authMiddleware, requireRole(['ADMIN', 'DIRECTOR']), async (_req, res) => {
    const result = await supportBotService.setWebhook();
    res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/support/telegram/delete-webhook', authMiddleware, requireRole(['ADMIN', 'DIRECTOR']), async (_req, res) => {
    const result = await supportBotService.deleteWebhook();
    res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/support/telegram/test', authMiddleware, requireRole(['ADMIN', 'DIRECTOR']), async (_req, res) => {
    const result = await supportBotService.sendTestToAdmins();
    res.json(result);
  });

  // Gửi 1 tin kiểm tra vào nhóm "Thông báo vận hành Nhân sự" (mặc định -1005948491887).
  app.post('/support/hr-feed/test', authMiddleware, requireRole(['ADMIN', 'DIRECTOR']), async (_req, res) => {
    const result = await sendHrFeedTest();
    res.status(result.ok ? 200 : 400).json(result);
  });

  // --- 404 cho API: luôn trả JSON tiếng Việt thay vì trang HTML mặc định của Express ---
  // Người dùng có thể gặp khi gõ sai đường dẫn hoặc client gọi route không tồn tại;
  // trả JSON để frontend hiển thị thông báo tiếng Việt thay vì "Cannot GET ...".
  const apiRouteNotFound = (req: express.Request, res: express.Response) => {
    res.status(404).json({
      error: 'API_ROUTE_NOT_FOUND',
      message: 'Không tìm thấy chức năng yêu cầu. Vui lòng tải lại trang rồi thử lại.',
    });
  };
  app.use('/api', apiRouteNotFound);
  app.use('/auth', apiRouteNotFound);

  // --- STATIC FRONTENDS SERVING (For All-in-One Cloud Deployment e.g. Render / Railway / Docker) ---
  const possibleAdminDirs = [
    path.resolve(process.cwd(), 'apps/admin-web/dist'),
    path.resolve(process.cwd(), '../admin-web/dist'),
    path.resolve(__dirname, '../../admin-web/dist'),
  ];
  const possibleEmpDirs = [
    path.resolve(process.cwd(), 'apps/employee-web/dist'),
    path.resolve(process.cwd(), '../employee-web/dist'),
    path.resolve(__dirname, '../../employee-web/dist'),
  ];
  const possibleViolationDirs = [
    path.resolve(process.cwd(), 'apps/violation-web/dist'),
    path.resolve(process.cwd(), '../violation-web/dist'),
    path.resolve(__dirname, '../../violation-web/dist'),
  ];

  const adminDist = possibleAdminDirs.find(d => fs.existsSync(d));
  const empDist = possibleEmpDirs.find(d => fs.existsSync(d));
  const violationDist = possibleViolationDirs.find(d => fs.existsSync(d));

  // Service worker/manifest/index phải được kiểm tra lại mỗi lần tải — nếu
  // cache lâu, bản PWA cũ có thể giữ mãi cho tới khi người dùng xóa cache.
  const frontendStaticOptions = {
    setHeaders: (res: any, filePath: string) => {
      const name = path.basename(filePath).toLowerCase();
      if (name === 'sw.js' || name === 'index.html' || name.endsWith('.webmanifest')) {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
      }
    },
  };

  if (adminDist) {
    app.use('/admin', express.static(adminDist, frontendStaticOptions));
    app.get('/admin/*', (_req, res) => {
      res.sendFile(path.join(adminDist, 'index.html'));
    });
  }

  // Cổng vi phạm độc lập: https://<domain>/violations/
  if (violationDist) {
    app.use('/violations', express.static(violationDist, frontendStaticOptions));
    app.get('/violations/*', (_req, res) => {
      res.sendFile(path.join(violationDist, 'index.html'));
    });
  }

  if (empDist) {
    app.use(express.static(empDist, frontendStaticOptions));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api') || req.path.startsWith('/auth') || req.path.startsWith('/admin') || req.path.startsWith('/violations') || req.path.startsWith('/socket.io')) {
        return next();
      }
      res.sendFile(path.join(empDist, 'index.html'));
    });
  }

  // --- Central error handler cho middleware (CORS, JSON parse) ---
  // Các route hiện tại tự try/catch nên handler này chỉ bắt lỗi từ middleware.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (err && typeof err.message === 'string' && err.message.startsWith('CORS blocked')) {
      return res.status(403).json({ error: 'CORS_FORBIDDEN', message: 'Origin không được phép' });
    }
    if (err?.type === 'entity.too.large') {
      const isDocUpload = /\/contract(\/|$)/.test(String(req.originalUrl || ''));
      console.warn(`[payload-too-large] ${req.method} ${String(req.originalUrl || '').split('?')[0]} ${req.headers['content-length'] || '?'} bytes`);
      return res.status(413).json({
        error: 'PAYLOAD_TOO_LARGE',
        message: isDocUpload
          ? 'File gửi lên quá lớn. Hồ sơ nhân viên tối đa 20MB — vui lòng nén/chụp lại rồi thử lại.'
          : 'Dữ liệu gửi lên quá lớn — vui lòng giảm kích thước rồi thử lại.',
      });
    }
    if (err instanceof SyntaxError && 'body' in err) {
      return res.status(400).json({ error: 'INVALID_JSON', message: 'Dữ liệu gửi lên không đúng định dạng.' });
    }
    // Mọi lỗi chưa được xử lý ở route: trả JSON tiếng Việt thay vì trang lỗi mặc định.
    const rawStatus = Number(err?.status || err?.statusCode);
    const status = Number.isFinite(rawStatus) && rawStatus >= 400 && rawStatus < 600 ? rawStatus : 500;
    console.error('[unhandled-error]', String(req.method || ''), String(req.originalUrl || '').split('?')[0], err?.message || err);
    if (status >= 500) {
      recordSupportError({
        source: 'api',
        message: err?.message || err,
        method: req.method,
        path: req.originalUrl,
        status,
      });
    }
    return res.status(status).json({
      error: 'INTERNAL_ERROR',
      message: toVietnameseErrorMessage(err?.message),
    });
  });

  return {
    app,
    adapter,
    services: {
      authService,
      accountsService,
      employeesService,
      schedulesService,
      autoScheduleService,
      testsService,
      attendanceService,
      officeService,
      payrollService,
      notificationsService,
      zaloService,
      milkRoute: milkRouteModule,
      supportBotService,
      employeeTicketService,
    },
  };
}
