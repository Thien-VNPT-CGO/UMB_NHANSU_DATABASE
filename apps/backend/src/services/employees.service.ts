import { v4 as uuidv4 } from 'uuid';
import jwt from 'jsonwebtoken';
import {
  CandidateApplication,
  EmployeeMaster,
  EmployeeUniformInfo,
  EmploymentStatus,
  STANDARD_HOURLY_RATES,
} from '@ubm/shared';
import { ISheetsRepository } from '../repositories/sheets.interface.js';
import { singleWriterQueue } from '../repositories/single-writer-queue.js';
import { getJwtSecret, normalizePhone } from './auth.service.js';
import { generateAutoPin, hashPin } from './password.service.js';
import {
  buildConflictMessage,
  findSlotConflict,
  suggestFreeSlots,
  validateInterviewSlot,
  validateProposalSlot,
} from './interview-slots.service.js';
import { decodeQrDataUrl, isPlausibleHolder, parseVietQRPartial } from '../utils/vietqr.js';
import { bankAccountKey } from './bank-change.service.js';
import {
  CONTRACT_MAX_BYTES,
  ContractDocMeta,
  ContractKey,
  contractBufferLooksValid,
  contractDriveFileName,
  contractFileInfo,
  contractKeyOf,
  contractKindOfKey,
  parseContractDocs,
} from '../utils/contracts.js';
import { readContractDisk, removeContractDisk, saveContractDisk } from './contract-disk.store.js';
import { parseUniform, uniformSizesLabel } from '../utils/uniform.js';
import {
  getBranchFolderLabel,
  getEmployeeProfilesFolder,
} from '../config/drive-folders.js';

/** Làm sạch 1 cấp tên thư mục Drive (bỏ ký tự cấm, giới hạn độ dài). */
function safeDriveSegment(value: unknown, fallback: string): string {
  const clean = String(value ?? '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  return clean || fallback;
}

/**
 * Cây thư mục hồ sơ nhân viên:
 *   <Chi nhánh> / <Tên nhân viên - Mã NV>
 * (đặt bên trong "05. HỒ SƠ NHÂN VIÊN").
 */
function employeeProfileDriveSegments(emp: any): string[] {
  const code = String(emp?.employee_code || emp?.employee_id || 'KHONG_MA').trim() || 'KHONG_MA';
  const name = String(emp?.full_name || '').trim() || code;
  return [
    getBranchFolderLabel(emp?.default_branch_id || emp?.branch_id),
    safeDriveSegment(`${name} - ${code}`, code),
  ];
}

/**
 * Upload 1 tài liệu hồ sơ (hợp đồng/CCCD) lên Drive theo đúng cấu trúc.
 * Ưu tiên API mới; giữ fallback cho adapter/mock cũ để không vỡ luồng.
 */
async function uploadEmployeeProfileDocument(
  sync: any,
  fileName: string,
  mimeType: string,
  buffer: Buffer,
  emp: any,
): Promise<{ fileId: string; webViewLink?: string } | null> {
  if (!sync) return null;
  const segments = employeeProfileDriveSegments(emp);
  if (sync.uploadEmployeeProfileToDrive) {
    return sync.uploadEmployeeProfileToDrive(fileName, mimeType, buffer, segments);
  }
  if (sync.uploadContractToDrive) {
    return sync.uploadContractToDrive(fileName, mimeType, buffer, {
      segments,
      rootId: getEmployeeProfilesFolder(),
    });
  }
  if (sync.uploadFileToDrive) {
    return sync.uploadFileToDrive(fileName, mimeType, buffer.toString('base64'));
  }
  return null;
}

/** Chuẩn hóa SĐT về dạng so sánh được (10 số, đầu 0) — DÙNG DUY NHẤT ở mọi nơi.
 *  Bao phủ: '+84...'/84... (Sheet ghi quốc tế), số bị rớt số 0 đầu (ô numeric),
 *  khoảng trắng/gạch/ngoặc/chấm, dấu nháy text "'" của Sheets. */
export function canonicalPhone(phone: string): string {
  let digits = normalizePhone(phone || '').replace(/\D/g, '');
  if (!digits) return '';
  // 0084... -> 0...
  if (digits.startsWith('0084') && digits.length > 4) digits = '0' + digits.slice(4);
  // 84 + 9 số (11 chữ số) -> 0 + 9 số
  if (digits.length === 11 && digits.startsWith('84')) return '0' + digits.slice(2);
  // Rớt số 0 đầu do ô numeric (9 số di động VN: 3/5/7/8/9...) -> thêm 0
  if (digits.length === 9 && /^[35789]/.test(digits)) return '0' + digits;
  return digits;
}

/** Chuẩn hóa mọi biến thể ngày về YYYY-MM-DD — DÙNG DUY NHẤT ở mọi nơi.
 *  Bao phủ: 'YYYY-MM-DD', ISO datetime ('....T..'), số serial Sheets, và chuỗi
 *  ngày theo locale do Sheets trả về ('M/D/YYYY' US hoặc 'D/M/YYYY' VN — Sheets
 *  tự biến '2026-10-05' ghi bằng USER_ENTERED thành serial rồi đọc lại theo
 *  locale, từng gây mất ngày bắt đầu NV thử việc sau reload). Không parse được -> ''. */
export function normSheetDate(input: unknown): string {
  let s = String(input ?? '').trim().replace(/^'/, '');
  if (!s) return '';
  // Serial Sheets (số ngày từ 1899-12-30): '45929' hoặc 45929
  if (/^\d{4,6}$/.test(s)) {
    const n = Number(s);
    if (n > 20000 && n < 80000) {
      const ms = Math.round((n - 25569) * 86_400_000);
      return new Date(ms).toISOString().slice(0, 10);
    }
    return '';
  }
  // ISO: 'YYYY-MM-DD' hoặc 'YYYY-MM-DDTHH...' (kể cả có giờ +07:00)
  const iso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) {
    const y = Number(iso[1]); const m = Number(iso[2]); const d = Number(iso[3]);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
    return '';
  }
  // Slash: 'a/b/yyyy' — a>12 chắc chắn D/M/Y; b>12 chắc chắn M/D/Y;
  // còn lại mơ hồ -> ưu tiên D/M/Y (locale vi của Sheet sản xuất).
  const sl = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (sl) {
    let y = Number(sl[3]); if (y < 100) y += 2000;
    const a = Number(sl[1]); const b = Number(sl[2]);
    let m: number; let d: number;
    if (a > 12 && b <= 12) { d = a; m = b; }
    else if (b > 12 && a <= 12) { m = a; d = b; }
    else { d = a; m = b; }
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
    return '';
  }
  // Thử Date parser cuối cùng (VD 'Oct 5, 2026'), quy về ngày UTC để ổn định.
  const t = new Date(s).getTime();
  if (Number.isFinite(t)) return new Date(t).toISOString().slice(0, 10);
  return '';
}

/** Ép Sheets lưu ngày dạng TEXT ('YYYY-MM-DD) để USER_ENTERED không biến thành
 *  serial rồi đọc lại theo locale. Đọc về vẫn ra đúng 'YYYY-MM-DD' (dấu nháy là
 *  marker nhập liệu, không nằm trong giá trị). */
export function sheetDateText(input: unknown): string {
  const iso = normSheetDate(input);
  return iso ? `'${iso}` : '';
}

/** Chuẩn hóa mọi biến thể GIỜ GIẤC về ISO instant (UTC, '...Z') — DÙNG cho mọi
 *  cột datetime đọc từ Sheet (client_time, start_at...). Bao phủ: ISO có/không
 *  múi giờ (kể cả prefix TEXT nháy đơn '...), serial Sheets (nguyên + thập phân),
 *  chuỗi locale 'M/D/YYYY [H:mm:ss]' hoặc 'D/M/YYYY [...]' (ưu tiên D/M/Y theo
 *  locale vi, giờ wall hiểu là giờ VN +07:00). Không parse được -> ''. */
export function normSheetDateTime(input: unknown): string {
  let s = String(input ?? '').trim().replace(/^'/, '');
  if (!s) return '';
  // ISO: có T + giờ là instant tuyệt đối (kể cả thiếu Z — hiểu là UTC như cũ).
  if (/^\d{4}-\d{1,2}-\d{1,2}T/.test(s)) {
    const t = new Date(s).getTime();
    return Number.isFinite(t) ? new Date(t).toISOString() : '';
  }
  // Serial Sheets (số ngày từ 1899-12-30, phần thập phân = giờ trong ngày UTC).
  if (/^\d{4,6}(\.\d+)?$/.test(s)) {
    const n = Number(s);
    if (n > 20000 && n < 80000) {
      return new Date(Math.round((n - 25569) * 86_400_000)).toISOString();
    }
    return '';
  }
  // Locale 'a/b/yyyy[ hh:mm[:ss]]' — a>12 chắc chắn D/M/Y; b>12 chắc chắn M/D/Y;
  // còn lại mơ hồ -> ưu tiên D/M/Y (locale vi). Giờ wall = giờ VN.
  const sl = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})(?:\s+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/);
  if (sl) {
    let y = Number(sl[3]); if (y < 100) y += 2000;
    const a = Number(sl[1]); const b = Number(sl[2]);
    let m: number; let d: number;
    if (a > 12 && b <= 12) { d = a; m = b; }
    else if (b > 12 && a <= 12) { m = a; d = b; }
    else { d = a; m = b; }
    const hh = Number(sl[4] ?? 0); const mm = Number(sl[5] ?? 0); const ss = Number(sl[6] ?? 0);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31 && hh <= 23 && mm <= 59 && ss <= 59) {
      return new Date(Date.UTC(y, m - 1, d, hh - 7, mm, ss)).toISOString();
    }
    return '';
  }
  const t = new Date(s).getTime();
  return Number.isFinite(t) ? new Date(t).toISOString() : '';
}

/** Ép Sheets lưu datetime dạng TEXT ('iso) để USER_ENTERED không parse thành
 *  datetime locale rồi đọc lại sai giờ sau restart (từng gây mất check-in/out
 *  sau reload). Đọc về qua normSheetDateTime (tự strip nháy đơn). */
export function sheetDateTimeText(input: unknown): string {
  const iso = normSheetDateTime(input);
  return iso ? `'${iso}` : '';
}

export interface DuplicatePhoneGroup {
  phone: string;
  employees: { employee_id: string; employee_code: string; full_name: string }[];
  accounts: { account_id: string; employee_id: string; account_status: string }[];
}

/** Tách giá trị đa lựa chọn (ca / chi nhánh): "A / B, C" -> ["A","B","C"]. */
export function splitMultiValue(input: unknown): string[] {
  return String(input || '')
    .split(/[,/+;|]/)
    .map(s => s.trim())
    .filter(Boolean);
}

/** Chuẩn hóa khối/vị trí về 4 mã chuẩn (dữ liệu Sheets cũ ghi tiếng Việt tự do,
 *  VD: 'Nhân viên bán hàng', 'Nhân viên cửa hàng'). Nhận diện theo từ khóa. */
export function normalizeGroup(input: unknown): 'STORE' | 'XUONG' | 'VAN_PHONG' | 'SALE' {
  const g = String(input || '').trim().toUpperCase();
  if (!g) throw new Error(`INVALID_GROUP: khối '' không hợp lệ (STORE/XUONG/VAN_PHONG/SALE).`);
  if (g === 'STORE' || g.includes('CỬA HÀNG') || g.includes('CUA HANG') || g.includes('SHOP') || g.includes('STORE')) return 'STORE';
  if (g === 'XUONG' || g.includes('XƯỞNG') || g.includes('XUONG') || g.includes('SẢN XUẤT') || g.includes('SAN XUAT') || g.includes('CÔNG NHÂN') || g.includes('CONG NHAN')) return 'XUONG';
  if (g === 'VAN_PHONG' || g.includes('VĂN PHÒNG') || g.includes('VAN PHONG') || g.includes('OFFICE') || g.includes('TRỤ SỞ') || g.includes('TRU SO')) return 'VAN_PHONG';
  if (g === 'SALE' || g.includes('BÁN HÀNG') || g.includes('BAN HANG') || g.includes('KINH DOANH') || g.includes('SALE')) return 'SALE';
  throw new Error(`INVALID_GROUP: khối '${input}' không hợp lệ (STORE/XUONG/VAN_PHONG/SALE).`);
}

/** Quét toàn bộ SĐT trùng trên Sheets (nhân viên + tài khoản). */
export async function findDuplicatePhones(repo: ISheetsRepository): Promise<DuplicatePhoneGroup[]> {
  const [emps, accs] = await Promise.all([repo.listEmployees(), repo.listAccounts()]);
  const byPhone = new Map<string, DuplicatePhoneGroup>();
  const key = (phone: string) => {
    const c = canonicalPhone(phone);
    if (!c) return null;
    let g = byPhone.get(c);
    if (!g) {
      g = { phone: c, employees: [], accounts: [] };
      byPhone.set(c, g);
    }
    return g;
  };
  for (const e of emps) {
    const g = key(e.phone_normalized);
    if (g) g.employees.push({ employee_id: e.employee_id, employee_code: e.employee_code, full_name: e.full_name });
  }
  for (const a of accs) {
    const g = key(a.phone_normalized);
    if (g) g.accounts.push({ account_id: a.account_id, employee_id: a.employee_id, account_status: a.account_status });
  }
  return [...byPhone.values()].filter(g => g.employees.length + g.accounts.length > 2 || (g.employees.length > 1 || g.accounts.length > 1));
}

export class EmployeesService {
  constructor(private repo: ISheetsRepository) {}

  async listEmployees(branchScope?: string, status?: string) {
    return this.repo.listEmployees({ branch: branchScope, status });
  }

  async getEmployee(id: string) {
    return this.repo.getEmployeeById(id);
  }

  async createEmployee(data: {
    fullName: string;
    phone: string;
    branchId: string;
    employmentStatus: EmploymentStatus;
    gender?: 'NAM' | 'NU' | 'KHAC';
    birthDate?: string;
    group?: 'STORE' | 'XUONG' | 'VAN_PHONG' | 'SALE';
    employeeCode?: string;
    idCardNumber?: string;
    email?: string;
    startDate?: string;
    officialDate?: string;
    ratePerHour?: number;
    defaultShiftCode?: 'CA_1' | 'CA_2' | 'CA_3' | 'CA_4';
    bankName?: string;
    bankAccount?: string;
    bankHolder?: string;
    actorId: string;
  }) {
    const employeeId = `EMP_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
    let employeeCode = data.employeeCode?.trim();
    if (!employeeCode || !/^UBM_NV\d+$/i.test(employeeCode)) {
      const randomDigits = Math.floor(Math.random() * 1000000).toString().padStart(6, '0');
      employeeCode = `UBM_NV${randomDigits}`;
    } else {
      employeeCode = employeeCode.toUpperCase();
    }
    const rate = data.ratePerHour || (data.employmentStatus === 'PROBATION'
      ? STANDARD_HOURLY_RATES.PROBATION
      : STANDARD_HOURLY_RATES.OFFICIAL);

    return singleWriterQueue.enqueue({
      entityType: 'NHAN_VIEN_MASTER',
      entityId: employeeId,
      actorId: data.actorId,
      execute: async () => {
        // Ràng buộc SĐT duy nhất toàn hệ thống (so sánh sau chuẩn hóa).
        // Chuẩn hóa về digits-only ngay từ đầu để login exact-match luôn trúng
        // (tránh SĐT có khoảng trắng/gạch ngang tạo ở POST /employees).
        const normPhone = canonicalPhone(data.phone);
        if (!normPhone) throw new Error('INVALID_PHONE');
        const existingEmps = await this.repo.listEmployees();
        const clashEmp = existingEmps.find(e => canonicalPhone(e.phone_normalized) === normPhone);
        if (clashEmp) {
          throw new Error(`DUPLICATE_PHONE: SĐT ${data.phone} đã thuộc về ${clashEmp.full_name} (${clashEmp.employee_code})! Mỗi SĐT chỉ dùng cho 1 nhân viên.`);
        }
        const clashAccs = (await this.repo.listAccounts()).filter(
          a => canonicalPhone(a.phone_normalized) === normPhone
        );
        if (clashAccs.length > 0) {
          throw new Error(`DUPLICATE_PHONE: SĐT ${data.phone} đã có tài khoản ${clashAccs[0].account_id}! Mỗi SĐT chỉ dùng cho 1 nhân viên.`);
        }
        // Chặn trùng STK ngay khi tạo (cùng quy tắc với cập nhật hồ sơ).
        const nextBankKey = bankAccountKey(data.bankAccount);
        if (nextBankKey) {
          const clashSt = existingEmps.find(e => bankAccountKey(e.bank_account) === nextBankKey);
          if (clashSt) {
            throw new Error(`DUPLICATE_BANK_ACCOUNT: STK đã thuộc về ${clashSt.full_name} (${clashSt.employee_code})! Không thể dùng trùng STK.`);
          }
        }

        const emp = await this.repo.createEmployee({
          employee_id: employeeId,
          employee_code: employeeCode,
          full_name: data.fullName,
          phone_normalized: normPhone,
          employment_status: data.employmentStatus,
          group: data.group || 'STORE',
          default_branch_id: data.branchId,
          current_rate_per_hour: rate,
          // Chuẩn hóa YYYY-MM-DD ngay khi ghi để mọi nguồn (form/import/Sheet tay)
          // đều lưu 1 định dạng, không vỡ tiến độ 12 ngày sau reload.
          start_date: normSheetDate(data.startDate) || new Date().toISOString().split('T')[0],
          official_date: normSheetDate(data.officialDate) || (data.employmentStatus === 'OFFICIAL' ? (normSheetDate(data.startDate) || new Date().toISOString().split('T')[0]) : undefined),
          gender: data.gender,
          birth_date: data.birthDate,
          id_card_number: data.idCardNumber,
          email: data.email,
          ...(data.bankName ? { bank_name: String(data.bankName).trim().slice(0, 100) } : {}),
          ...(data.bankAccount ? { bank_account: String(data.bankAccount).trim().slice(0, 64) } : {}),
          ...(data.bankHolder ? { bank_holder: String(data.bankHolder).trim().slice(0, 100) } : {}),
          ...(data.defaultShiftCode ? { default_shift_code: data.defaultShiftCode } : {}),
        });

        // Add stage history
        await this.repo.addStageHistory({
          period_id: uuidv4(),
          employee_id: employeeId,
          stage: data.employmentStatus,
          effective_from: emp.start_date,
          rate_per_hour: rate,
          approved_by: data.actorId,
          note: 'Khởi tạo hồ sơ ban đầu',
        });

        // Tự động tạo tài khoản nhân viên tương ứng và đồng bộ xuống Sheet TAI_KHOAN_NHAN_VIEN.
        // Không còn luồng kích hoạt/cấp PIN tay: tài khoản luôn ACTIVE, hệ thống tự sinh
        // mã PIN khởi tạo — nhân viên đăng nhập lần đầu rồi đặt PIN riêng ngay.
        const newAcc = await this.repo.createAccount({
          account_id: `ACC_${Date.now()}`,
          employee_id: employeeId,
          phone_normalized: normPhone,
          account_status: 'ACTIVE',
          role: 'EMPLOYEE',
          branch_scope: data.branchId || 'CN130',
        });
        const autoPin = generateAutoPin();
        await this.repo.setAccountPin(
          newAcc.account_id,
          await hashPin(autoPin),
          true,
          data.actorId,
          autoPin
        );
        // Audit việc cấp PIN khởi tạo (kể cả bulk import không trả PIN ra UI).
        await this.repo.recordAuditLog({
          log_id: `LOG_${Date.now()}_${newAcc.account_id}`,
          actor_id: data.actorId,
          actor_role: 'HR',
          action: 'PIN_ISSUED',
          target_entity: 'TAI_KHOAN_NHAN_VIEN',
          target_id: newAcc.account_id,
          details: `Cấp PIN khởi tạo cho NV ${data.fullName || employeeId} (${newAcc.account_id})`,
        } as any).catch(() => null);

        return emp;
      },
    });
  }

  async transitionToOfficial(employeeId: string, actorId: string, expectedVersion: number, officialDate?: string) {
    return singleWriterQueue.enqueue({
      entityType: 'NHAN_VIEN_MASTER',
      entityId: employeeId,
      expectedVersion,
      actorId,
      execute: async () => {
        const cur = await this.repo.getEmployeeById(employeeId).catch(() => null);
        if (!cur) throw new Error('EMPLOYEE_NOT_FOUND');
        const curStatus = String((cur as any).employment_status || '');
        if (curStatus === 'OFFICIAL') {
          throw new Error(`Ứng viên ${(cur as any).full_name || ''} đã là nhân viên chính thức rồi!`);
        }
        if (curStatus === 'TERMINATED') {
          throw new Error(`Ứng viên ${(cur as any).full_name || ''} đã nghỉ việc — không thể chuyển chính thức!`);
        }
        if (curStatus !== 'PROBATION') {
          throw new Error(`Chỉ chuyển chính thức được nhân viên đang thử việc (hiện: ${curStatus})!`);
        }
        // Mốc hiệu lực chính thức = ngày HR duyệt (mặc định hôm nay VN).
        // Ví dụ: thử việc 01-09/10, HR duyệt 13/10 -> official_date=13/10:
        // ngày < 13/10 tính lương thử việc, từ 13/10 tính lương chính thức.
        const todayVn = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
        const effDate = normSheetDate(officialDate || '') || todayVn;
        let deletedShifts = 0;
        try {
          deletedShifts = (await this.repo.deleteShiftsForEmployee(employeeId, todayVn).catch(() => 0)) || 0;
        } catch { deletedShifts = 0; }
        const updated = await this.repo.updateEmployee(
          employeeId,
          {
            employment_status: 'OFFICIAL',
            current_rate_per_hour: STANDARD_HOURLY_RATES.OFFICIAL,
            // Ngày VN (UTC+7) để mốc giai đoạn tính lương khớp ngày công thực tế.
            official_date: effDate,
          },
          expectedVersion
        );

        await this.repo.addStageHistory({
          period_id: uuidv4(),
          employee_id: employeeId,
          stage: 'OFFICIAL',
          effective_from: updated.official_date!,
          rate_per_hour: STANDARD_HOURLY_RATES.OFFICIAL,
          approved_by: actorId,
          note: 'Xét duyệt chuyển nhân viên chính thức',
        });

        await this.repo.recordAuditLog({
          log_id: `LOG_${Date.now()}`,
          actor_id: actorId,
          actor_role: 'HR',
          action: 'PROBATION_SCHEDULE_CLEARED',
          target_entity: 'NHAN_VIEN_MASTER',
          target_id: employeeId,
          details: `Kích hoạt chính thức ${(cur as any).full_name || employeeId}: đã gỡ ${deletedShifts} ca thử việc từ ${todayVn} (giữ lịch sử đã qua); NV đăng ký 2 ngày OFF theo quy chế chính thức`,
        } as any).catch(() => null);

        return { ...(updated as any), deletedShifts };
      },
    });
  }

  /**
   * Nâng cấp nội bộ NV đang thử việc lên chính thức (dùng cả bởi HR edit Hồ Sơ
   * lẫn tick tự heal): set status + rate chuẩn + mốc official_date + lịch sử
   * giai đoạn + gỡ ca thử việc còn ở tương lai (giữ lịch sử đã qua lương TV).
   * KHÔng pop nhầm NV OFFICIAL/TERMINATED/OUT.
   */
  private async promoteEmployeeToOfficial(
    empId: string,
    effDate: string,
    actorId: string,
    reason: string
  ): Promise<{ ok: boolean; deletedShifts: number } | null> {
    const cur = await this.repo.getEmployeeById(empId).catch(() => null);
    if (!cur) return null;
    const st = String((cur as any).employment_status || '').toUpperCase();
    if (st !== 'PROBATION' && st !== 'PRE_ONBOARDING') return null;
    let deletedShifts = 0;
    try {
      deletedShifts = (await this.repo.deleteShiftsForEmployee(empId, effDate).catch(() => 0)) || 0;
    } catch { deletedShifts = 0; }
    const updated = await this.repo.updateEmployee(
      empId,
      {
        employment_status: 'OFFICIAL',
        current_rate_per_hour: STANDARD_HOURLY_RATES.OFFICIAL,
        official_date: effDate,
      },
      (cur as any).version
    );
    await this.repo.addStageHistory({
      period_id: uuidv4(),
      employee_id: empId,
      stage: 'OFFICIAL',
      effective_from: updated.official_date!,
      rate_per_hour: STANDARD_HOURLY_RATES.OFFICIAL,
      approved_by: actorId,
      note: reason,
    } as any).catch(() => null);
    await this.repo.recordAuditLog({
      log_id: `LOG_${Date.now()}_${empId}`,
      actor_id: actorId,
      actor_role: 'SYSTEM',
      action: 'AUTO_PROMOTE_OFFICIAL',
      target_entity: 'NHAN_VIEN_MASTER',
      target_id: empId,
      details: `${reason}: ${(cur as any).full_name || empId} -> OFFICIAL ngày ${effDate}, gỡ ${deletedShifts} ca thử việc từ ${effDate}`,
    } as any).catch(() => null);
    return { ok: true, deletedShifts };
  }

  /**
   * Tick tự heal (chạy mỗi 5 phút): NV còn PROBATION/PRE_ONBOARDING nhưng
   * official_date đã đến/quá hôm nay -> tự chuyển chính thức. Che 2 lỗ hổng:
   * (1) HR sửa ngày chính thức ở tab Hồ Sơ mà quên bấm "Chuyển chính thức";
   * (2) HR sửa trực tiếp cột Trạng thái trong Google Sheet nhưng merge pull
   * chọn bản bộ nhớ theo version. Nhờ tick, không NV nào "dính" lương/sách
   * thử việc khi ngày chính thức đã qua.
   */
  async reconcileProbationStatuses(): Promise<{ promoted: string[]; today: string }> {
    const today = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
    const employees = await this.repo.listEmployees().catch(() => []);
    const promoted: string[] = [];
    for (const e of (employees || []) as any[]) {
      const st = String(e?.employment_status || '').toUpperCase();
      if (st !== 'PROBATION' && st !== 'PRE_ONBOARDING') continue;
      const off = String(e?.official_date || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(off) || off > today) continue;
      try {
        const r = await this.promoteEmployeeToOfficial(
          String(e.employee_id),
          off,
          'SYSTEM',
          'Rà soát tự động: NV còn trạng thái thử việc nhưng ngày chính thức đã đến'
        );
        if (r?.ok) promoted.push(String(e.employee_id));
      } catch (err: any) {
        console.warn(`[employees-reconcile] heal ${e?.full_name || e?.employee_id} lỗi: ${err?.message || err}`);
      }
    }
    if (promoted.length > 0) {
      console.log(`[employees-reconcile] Tự chuyển chính thức ${promoted.length} NV (đến official_date): ${promoted.join(', ')}`);
    }
    return { promoted, today };
  }

  /**
   * Rà soát lịch thử việc còn sót ở NV đã lên chính thức: NV OFFICIAL mà vẫn còn
   * ca (không phải BOT xếp — SHIFT_AUTO_) nằm trong cửa sổ 12 ngày thử việc,
   * từ hôm nay trở đi, tạo trước hôm nay. Lịch sử đã qua giữ nguyên.
   * dryRun=true chỉ xem trước; dryRun=false hủy (CANCELLED) các ca sót + audit.
   */
  async previewOrCleanupProbationLeftovers(
    actorId: string,
    dryRun = true
  ): Promise<{
    dryRun: boolean;
    today: string;
    groups: {
      employee_id: string;
      employee: string;
      branch: string;
      official_date?: string;
      window_end: string;
      shifts: { assignment_id: string; date: string; shift_code: string; status: string }[];
    }[];
    totalShifts: number;
    cancelledCount: number;
  }> {
    const today = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
    const addDays = (s: string, n: number): string => {
      const d = new Date(`${s}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + n);
      return d.toISOString().slice(0, 10);
    };
    const [employees, futureShifts] = await Promise.all([
      this.repo.listEmployees().catch(() => []),
      this.repo.getShiftsForWeek('*', today).catch(() => []),
    ]);
    const groups: {
      employee_id: string;
      employee: string;
      branch: string;
      official_date?: string;
      window_end: string;
      shifts: { assignment_id: string; date: string; shift_code: string; status: string }[];
    }[] = [];
    for (const e of (employees || []) as any[]) {
      if ((e as any)?.employment_status !== 'OFFICIAL') continue;
      const start = String((e as any)?.start_date || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) continue;
      const windowEnd = addDays(start, 11);
      if (windowEnd < today) continue; // cửa sổ thử việc đã qua hết — không thể sót ca tương lai
      const shifts = (futureShifts || []).filter((s: any) => {
        if (String((s as any)?.employee_id || '') !== String((e as any)?.employee_id || '')) return false;
        if ((s as any)?.status === 'CANCELLED') return false;
        const d = String((s as any)?.date || '').slice(0, 10);
        if (!d || d < today || d > windowEnd) return false;
        // Ca BOT chính thức xếp (SHIFT_AUTO_) không phải ca thử việc sót.
        if (String((s as any)?.assignment_id || '').startsWith('SHIFT_AUTO_')) return false;
        // Ca tạo từ hôm nay (HR xếp tay/BOT chạy sau kích hoạt) không phải sót.
        const created = String((s as any)?.created_at || '').slice(0, 10);
        if (created && /^\d{4}-\d{2}-\d{2}$/.test(created) && created >= today) return false;
        return true;
      }).map((s: any) => ({
        assignment_id: String((s as any)?.assignment_id || ''),
        date: String((s as any)?.date || '').slice(0, 10),
        shift_code: String((s as any)?.shift_code || ''),
        status: String((s as any)?.status || ''),
      })).sort((a: any, b: any) => a.date.localeCompare(b.date));
      if (shifts.length === 0) continue;
      groups.push({
        employee_id: String((e as any)?.employee_id || ''),
        employee: String((e as any)?.full_name || (e as any)?.employee_id || ''),
        branch: String((e as any)?.default_branch_id || (e as any)?.branch_id || ''),
        official_date: String((e as any)?.official_date || '').slice(0, 10) || undefined,
        window_end: windowEnd,
        shifts,
      });
    }
    groups.sort((a, b) => a.employee.localeCompare(b.employee, 'vi'));
    const totalShifts = groups.reduce((n, g) => n + g.shifts.length, 0);
    if (dryRun || groups.length === 0) {
      return { dryRun: true, today, groups, totalShifts, cancelledCount: 0 };
    }
    let cancelledCount = 0;
    for (const g of groups) {
      for (const s of g.shifts) {
        await this.repo.updateShiftAssignment(s.assignment_id, { status: 'CANCELLED' }).catch(() => null);
        cancelledCount++;
      }
      await this.repo.recordAuditLog({
        log_id: `LOG_${Date.now()}_${g.employee_id}`,
        actor_id: actorId,
        actor_role: 'HR',
        action: 'PROBATION_LEFTOVER_CLEANUP',
        target_entity: 'PHAN_CONG_CA',
        target_id: g.employee_id,
        details: `Gỡ ${g.shifts.length} ca thử việc sót của ${g.employee} (${g.shifts.map(s => `${s.shift_code} ${s.date}`).join(', ')}) — đã lên chính thức`,
      } as any).catch(() => null);
    }
    return { dryRun: false, today, groups, totalShifts, cancelledCount };
  }

  /** Gán / đổi ca cố định cho nhân viên (BOT dựa vào đây để tự xếp lịch). */
  async setDefaultShift(employeeId: string, shiftCode: 'CA_1' | 'CA_2' | 'CA_3' | 'CA_4' | null, actorId: string) {
    const emp = await this.repo.getEmployeeById(employeeId);
    if (!emp) throw new Error('EMPLOYEE_NOT_FOUND');
    return singleWriterQueue.enqueue({
      entityType: 'NHAN_VIEN_MASTER',
      entityId: employeeId,
      actorId,
      execute: async () => {
        const fresh = await this.repo.getEmployeeById(employeeId);
        if (!fresh) throw new Error('EMPLOYEE_NOT_FOUND');
        return this.repo.updateEmployee(
          employeeId,
          shiftCode ? { default_shift_code: shiftCode } : { default_shift_code: undefined } as any,
          fresh.version
        );
      },
    });
  }

  /** HR/Admin cập nhật hồ sơ nhân viên (tên, SĐT, chi nhánh, khối, lương, ca...). */
  async updateEmployee(
    employeeId: string,
    updates: {
      fullName?: string;
      phone?: string;
      branchId?: string;
      group?: 'STORE' | 'XUONG' | 'VAN_PHONG' | 'SALE';
      ratePerHour?: number;
      defaultShiftCode?: 'CA_1' | 'CA_2' | 'CA_3' | 'CA_4' | null;
      startDate?: string;
      officialDate?: string;
      email?: string;
      gender?: 'NAM' | 'NU' | 'KHAC';
      birthDate?: string;
      idCardNumber?: string;
      bankName?: string;
      bankAccount?: string;
      bankHolder?: string;
      /** Ảnh mã QR ngân hàng NV tự tải lên (dataURL ≤45KB, lưu trực tiếp). Chuỗi rỗng = gỡ QR. */
      bankQrImg?: string;
      /** Ảnh avatar base64 (transient) — adapter upload Drive thành avatar_drive_id rồi bỏ. Chuỗi rỗng = xóa avatar. */
      avatarBase64?: string;
      expectedVersion?: number;
    },
    actorId: string
  ) {
    const emp = await this.repo.getEmployeeById(employeeId);
    if (!emp) throw new Error('EMPLOYEE_NOT_FOUND');
    const patch: any = {};
    if (updates.fullName !== undefined) {
      const name = String(updates.fullName).trim();
      if (!name) throw new Error('INVALID_FULL_NAME: Họ tên không được để trống.');
      patch.full_name = name;
    }
    let normPhone: string | undefined;
    if (updates.phone !== undefined) {
      normPhone = canonicalPhone(updates.phone);
      if (!normPhone) throw new Error('INVALID_PHONE');
      if (normPhone !== canonicalPhone(emp.phone_normalized)) {
        const existingEmps = await this.repo.listEmployees();
        const clash = existingEmps.find(
          e => e.employee_id !== employeeId && canonicalPhone(e.phone_normalized) === normPhone
        );
        if (clash) throw new Error(`DUPLICATE_PHONE: SĐT đã thuộc về ${clash.full_name} (${clash.employee_code})!`);
        patch.phone_normalized = normPhone;
      }
    }
    if (updates.branchId !== undefined) patch.default_branch_id = String(updates.branchId).trim() || emp.default_branch_id;
    if (updates.group !== undefined && updates.group !== null && String(updates.group).trim() !== '') {
      patch.group = normalizeGroup(updates.group);
    }
    if (updates.ratePerHour !== undefined) {
      const rate = Number(updates.ratePerHour);
      if (!Number.isFinite(rate) || rate < 0 || rate > 10_000_000) throw new Error('INVALID_RATE');
      patch.current_rate_per_hour = Math.floor(rate);
    }
    if (updates.defaultShiftCode !== undefined) {
      patch.default_shift_code = updates.defaultShiftCode || undefined;
    }
    // Chuẩn hóa YYYY-MM-DD trước khi lưu: input có thể là 'D/M/YYYY' do HR gõ tay
    // hoặc locale-string từ Sheet — không chuẩn hóa sẽ vỡ tiến độ 12 ngày sau reload.
    if (updates.startDate !== undefined && updates.startDate) {
      patch.start_date = normSheetDate(updates.startDate) || String(updates.startDate).trim();
    }
    if (updates.officialDate !== undefined && updates.officialDate) {
      patch.official_date = normSheetDate(updates.officialDate) || String(updates.officialDate).trim();
    }
    if (updates.email !== undefined) patch.email = String(updates.email).trim() || undefined;
    if (updates.gender !== undefined) patch.gender = updates.gender;
    if (updates.birthDate !== undefined && updates.birthDate) patch.birth_date = String(updates.birthDate);
    if (updates.idCardNumber !== undefined) patch.id_card_number = String(updates.idCardNumber).trim() || undefined;
    if (updates.bankName !== undefined) patch.bank_name = String(updates.bankName).trim().slice(0, 100) || undefined;
    if (updates.bankAccount !== undefined) {
      // Chặn trùng STK ở tầng ghi cuối: áp dụng cho cả NV tự đổi, HR sửa hồ sơ
      // và duyệt yêu cầu cũ. STK rỗng (xóa STK) hoặc giữ nguyên STK cũ không kiểm tra.
      const nextBankKey = bankAccountKey(updates.bankAccount);
      const prevBankKey = bankAccountKey(emp.bank_account);
      if (nextBankKey && nextBankKey !== prevBankKey) {
        const existingEmps = await this.repo.listEmployees();
        const clash = existingEmps.find(
          e => e.employee_id !== employeeId && bankAccountKey(e.bank_account) === nextBankKey
        );
        if (clash) {
          throw new Error(`DUPLICATE_BANK_ACCOUNT: STK đã thuộc về ${clash.full_name} (${clash.employee_code})! Không thể dùng trùng STK.`);
        }
      }
      patch.bank_account = String(updates.bankAccount).trim().slice(0, 64) || undefined;
    }
    if (updates.bankHolder !== undefined) patch.bank_holder = String(updates.bankHolder).trim().slice(0, 100) || undefined;
    // Ảnh QR ngân hàng NV tự tải lên: cắt ngưỡng như chữ ký phiếu lương để
    // không phình RAM/payload danh sách (client đã nén nhỏ trước khi gửi).
    if ((updates as any).bankQrImg !== undefined || (updates as any).bank_qr_img !== undefined) {
      const qrRaw = String((updates as any).bankQrImg ?? (updates as any).bank_qr_img ?? '').trim();
      (patch as any).bank_qr_img = qrRaw ? qrRaw.slice(0, 45000) : undefined;
    }
    // Avatar: chuỗi rỗng = HR xóa avatar; có ảnh = adapter upload Drive rồi bỏ base64.
    if (updates.avatarBase64 !== undefined) {
      if (String(updates.avatarBase64).trim() === '') {
        (patch as any).clear_avatar = true;
      } else {
        (patch as any).photo_base64 = String(updates.avatarBase64);
      }
    }

    return singleWriterQueue.enqueue({
      entityType: 'NHAN_VIEN_MASTER',
      entityId: employeeId,
      actorId,
      execute: async () => {
        const fresh = await this.repo.getEmployeeById(employeeId);
        if (!fresh) throw new Error('EMPLOYEE_NOT_FOUND');
        const expected = Number(updates.expectedVersion) || fresh.version;
        if (expected !== fresh.version) throw new Error('VERSION_CONFLICT: Dữ liệu vừa bị thay đổi, tải lại rồi sửa tiếp.');
        // HR sửa "Ngày chính thức" ở tab Hồ Sơ cho NV đang thử việc mà ngày đó
        // đã đến/quá -> coi như DUYỆT CHÍNH THỨC: tự set trạng thái + lương chuẩn
        // + lịch sử giai đoạn + gỡ ca thử việc tương lai (trước đây chỉ sửa mốc
        // ngày, trạng thái đứng yên PROBATION -> lương/sách cứ tính thử việc).
        const stNow = String((fresh as any).employment_status || '').toUpperCase();
        const patchOff = patch.official_date ? String(patch.official_date).slice(0, 10) : '';
        const todayVn = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
        const isPromote =
          patchOff !== '' &&
          patchOff <= todayVn &&
          (stNow === 'PROBATION' || stNow === 'PRE_ONBOARDING');
        if (isPromote) {
          patch.employment_status = 'OFFICIAL';
          patch.current_rate_per_hour = STANDARD_HOURLY_RATES.OFFICIAL;
        }
        const updated = await this.repo.updateEmployee(employeeId, patch, fresh.version);
        if (isPromote) {
          try {
            await this.repo.addStageHistory({
              period_id: uuidv4(),
              employee_id: employeeId,
              stage: 'OFFICIAL',
              effective_from: patchOff,
              rate_per_hour: STANDARD_HOURLY_RATES.OFFICIAL,
              approved_by: actorId,
              note: `HR lưu Hồ Sơ vớiNgày chính thức ${patchOff} — tự duyệt chuyển chính thức`,
            } as any);
          } catch { /* non-fatal */ }
          try {
            await this.repo.recordAuditLog({
              log_id: `LOG_${Date.now()}_${employeeId}`,
              actor_id: actorId,
              actor_role: 'HR',
              action: 'AUTO_PROMOTE_OFFICIAL',
              target_entity: 'NHAN_VIEN_MASTER',
              target_id: employeeId,
              details: `Sửa Hồ Sơ đặt Ngày chính thức ${patchOff}: ${(updated as any).full_name || employeeId} tự chuyển OFFICIAL`,
            } as any);
          } catch { /* non-fatal */ }
          try {
            await this.repo.deleteShiftsForEmployee(employeeId, todayVn);
          } catch { /* non-fatal */ }
        }
        // Đổi SĐT / chi nhánh -> đồng bộ tài khoản đăng nhập theo để NV vẫn login
        // được số mới và không dính BRANCH_SCOPE_VIOLATION oan khi đổi ca cùng chi nhánh.
        if (patch.phone_normalized || patch.default_branch_id) {
          const accs = await this.repo.listAccounts().catch(() => []);
          for (const acc of accs) {
            if (acc.employee_id !== employeeId) continue;
            let touched = false;
            if (patch.phone_normalized && acc.phone_normalized !== patch.phone_normalized) {
              (acc as any).phone_normalized = patch.phone_normalized;
              touched = true;
            }
            if (patch.default_branch_id && (acc as any).branch_scope !== patch.default_branch_id) {
              (acc as any).branch_scope = patch.default_branch_id;
              touched = true;
            }
            if (touched) (acc as any).updated_at = new Date().toISOString();
          }
        }
        return updated;
      },
    });
  }

  /**
   * Lưu file Hợp đồng lao động (Thử việc / Chính thức) cho 1 NV.
   *
   * - File lưu trên Google Drive (chính) + đĩa VPS (fallback khi Drive lỗi).
   * - Metadata (Drive ID, tên file, MIME, thời điểm upload) lưu 1 ô JSON trên
   *   NHAN_VIEN_MASTER, KHÔNG nhét base64 vào Sheet.
   * - Upload file mới cùng loại sẽ thay thế bản cũ (xóa file Drive cũ best-effort).
   */
  async saveContract(
    employeeId: string,
    input: { kind: string; fileName: string; mimeType: string; base64: string },
    actorId: string,
  ): Promise<{ employee: EmployeeMaster; meta: ContractDocMeta }> {
    const key = contractKeyOf(input.kind);
    if (!key) throw new Error('INVALID_CONTRACT_KIND: Loại tài liệu phải là PROBATION, OFFICIAL, ID_CARD_FRONT, ID_CARD_BACK hoặc HEALTH_CERT.');
    const emp = await this.repo.getEmployeeById(employeeId);
    if (!emp) throw new Error('EMPLOYEE_NOT_FOUND');

    const info = contractFileInfo(input.mimeType, input.fileName);
    if (!info) throw new Error('CONTRACT_FILE_TYPE: Chỉ nhận file PDF, JPG, PNG, WEBP, DOC hoặc DOCX.');
    const raw = String(input.base64 || '').replace(/^data:[^;,]+;base64,/, '');
    const buffer = Buffer.from(raw, 'base64');
    if (!buffer.length) throw new Error('CONTRACT_FILE_INVALID: File rỗng hoặc không đọc được.');
    if (buffer.length > CONTRACT_MAX_BYTES) {
      throw new Error(`CONTRACT_FILE_TOO_LARGE: File tối đa ${Math.round(CONTRACT_MAX_BYTES / 1024 / 1024)}MB.`);
    }
    if (!contractBufferLooksValid(buffer, info.mime)) {
      throw new Error('CONTRACT_FILE_INVALID: Nội dung file không khớp định dạng (PDF/ảnh/Word).');
    }

    const kind = contractKindOfKey(key);
    // Tên file cố định để mỗi nhân viên chỉ có đúng 4 tài liệu trên Drive.
    const driveName = contractDriveFileName(key, info.ext);

    // Luôn ghi bản đĩa VPS trước (mở được ngay cả khi Drive chưa cấu hình).
    saveContractDisk(employeeId, kind, info.ext, buffer);
    let driveId = '';
    let storage: 'DRIVE' | 'DISK' = 'DISK';
    try {
      const up = await uploadEmployeeProfileDocument(
        (this.repo as any).syncService,
        driveName,
        info.mime,
        buffer,
        emp,
      );
      if (up?.fileId && !String(up.fileId).startsWith('DRV_')) {
        driveId = String(up.fileId);
        storage = 'DRIVE';
      }
    } catch (err: any) {
      console.warn('[EmployeesService] Upload hợp đồng/CCCD lên Drive thất bại (giữ bản VPS):', err?.message || err);
    }

    const meta: ContractDocMeta = {
      drive_id: driveId,
      file_name: input.fileName ? String(input.fileName).slice(0, 240) : driveName,
      mime_type: info.mime,
      size: buffer.length,
      uploaded_at: new Date().toISOString(),
      uploaded_by: String(actorId || ''),
      storage,
    };

    const { result } = await singleWriterQueue.enqueue({
      entityType: 'NHAN_VIEN_MASTER',
      entityId: employeeId,
      actorId,
      execute: async () => {
        const fresh = await this.repo.getEmployeeById(employeeId);
        if (!fresh) throw new Error('EMPLOYEE_NOT_FOUND');
        const docs = parseContractDocs((fresh as any).contract_docs);
        const oldDriveId = docs[key]?.drive_id || '';
        docs[key] = meta;
        const updated = await this.repo.updateEmployee(employeeId, { contract_docs: docs } as any, fresh.version);
        // Thay tài liệu -> xóa file Drive cũ để không phình dung lượng.
        if (oldDriveId && oldDriveId !== driveId) {
          try { await (this.repo as any).syncService?.deleteDriveFile?.(oldDriveId); } catch { /* best-effort */ }
        }
        const docLabel =
          key === 'id_card_front'
            ? 'ảnh CCCD mặt trước'
            : key === 'id_card_back'
              ? 'ảnh CCCD mặt sau'
              : key === 'probation'
                ? 'hợp đồng thử việc'
                : key === 'health_cert'
                  ? 'giấy khám sức khỏe'
                  : 'hợp đồng chính thức';
        try {
          await this.repo.recordAuditLog({
            log_id: `LOG_${Date.now()}_${employeeId}`,
            actor_id: actorId,
            actor_role: actorId === employeeId ? 'EMPLOYEE' : 'HR',
            action: key.startsWith('id_card') ? 'UPLOAD_ID_CARD' : key === 'health_cert' ? 'UPLOAD_HEALTH_CERT' : 'UPLOAD_CONTRACT',
            target_entity: 'NHAN_VIEN_MASTER',
            target_id: employeeId,
            details: `Upload ${docLabel}: ${meta.file_name} (${Math.round(meta.size / 1024)}KB, ${storage})`,
          } as any);
        } catch { /* non-fatal */ }
        return { employee: updated as EmployeeMaster, meta };
      },
    });
    return result;
  }

  /** Gỡ file hợp đồng / CCCD: xóa metadata + file Drive/đĩa. */
  async removeContract(employeeId: string, kindRaw: string, actorId: string): Promise<EmployeeMaster> {
    const key = contractKeyOf(kindRaw);
    if (!key) throw new Error('INVALID_CONTRACT_KIND: Loại tài liệu phải là PROBATION, OFFICIAL, ID_CARD_FRONT, ID_CARD_BACK hoặc HEALTH_CERT.');
    const { result } = await singleWriterQueue.enqueue({
      entityType: 'NHAN_VIEN_MASTER',
      entityId: employeeId,
      actorId,
      execute: async () => {
        const fresh = await this.repo.getEmployeeById(employeeId);
        if (!fresh) throw new Error('EMPLOYEE_NOT_FOUND');
        const docs = parseContractDocs((fresh as any).contract_docs);
        const old = docs[key];
        if (!old) return fresh as EmployeeMaster;
        delete docs[key];
        const hasAnyDoc = Boolean(docs.probation || docs.official || docs.id_card_front || docs.id_card_back || docs.health_cert);
        const updated = await this.repo.updateEmployee(
          employeeId,
          { contract_docs: hasAnyDoc ? docs : undefined } as any,
          fresh.version,
        );
        removeContractDisk(employeeId, contractKindOfKey(key));
        if (old.drive_id) {
          try { await (this.repo as any).syncService?.deleteDriveFile?.(old.drive_id); } catch { /* best-effort */ }
        }
        const docLabel =
          key === 'id_card_front'
            ? 'ảnh CCCD mặt trước'
            : key === 'id_card_back'
              ? 'ảnh CCCD mặt sau'
              : key === 'probation'
                ? 'hợp đồng thử việc'
                : key === 'health_cert'
                  ? 'giấy khám sức khỏe'
                  : 'hợp đồng chính thức';
        try {
          await this.repo.recordAuditLog({
            log_id: `LOG_${Date.now()}_${employeeId}`,
            actor_id: actorId,
            actor_role: actorId === employeeId ? 'EMPLOYEE' : 'HR',
            action: key.startsWith('id_card') ? 'REMOVE_ID_CARD' : key === 'health_cert' ? 'REMOVE_HEALTH_CERT' : 'REMOVE_CONTRACT',
            target_entity: 'NHAN_VIEN_MASTER',
            target_id: employeeId,
            details: `Gỡ ${docLabel}: ${old.file_name}`,
          } as any);
        } catch { /* non-fatal */ }
        return updated as EmployeeMaster;
      },
    });
    return result;
  }

  /**
   * HR cập nhật thông tin nhận ĐỒNG PHỤC (ngày nhận + số lượng).
   *
   * - 1 áo = 150.000đ (hoặc `unit_price` truyền vào), thành tiền = số lượng × đơn giá.
   * - Số lượng 0 / ngày rỗng -> gỡ thông tin đồng phục của nhân viên.
   * - Trả về cả bản ghi TRƯỚC ĐÓ để route Kế toán biết có phải dọn tiền ở
   *   tháng cũ hay không (khi HR đổi sang tháng khác).
   */
  async saveUniform(
    employeeId: string,
    input: {
      received_date?: string;
      quantity?: number;
      unit_price?: number;
      health_support_amount?: number;
      sizes?: { L?: number; XL?: number };
    },
    actorId: string,
  ): Promise<{ employee: EmployeeMaster; previous: EmployeeUniformInfo | null; current: EmployeeUniformInfo | null }> {
    const { result } = await singleWriterQueue.enqueue({
      entityType: 'NHAN_VIEN_MASTER',
      entityId: employeeId,
      actorId,
      execute: async () => {
        const fresh = await this.repo.getEmployeeById(employeeId);
        if (!fresh) throw new Error('EMPLOYEE_NOT_FOUND');
        const previous = parseUniform((fresh as any).uniform);
        const current = parseUniform({
          received_date: input.received_date,
          quantity: input.quantity,
          sizes: input.sizes,
          unit_price: input.unit_price,
          // Không gửi trường này (client cũ) -> giữ nguyên số tiền hỗ trợ KSK
          // đã nhập trước đó; gửi 0 -> xóa hẳn.
          health_support_amount: input.health_support_amount ?? previous?.health_support_amount,
          updated_at: new Date().toISOString(),
          updated_by: String(actorId || ''),
        });

        if (!current) {
          if (!previous) return { employee: fresh as EmployeeMaster, previous: null, current: null };
          const updated = await this.repo.updateEmployee(employeeId, { uniform: undefined } as any, fresh.version);
          try {
            await this.repo.recordAuditLog({
              log_id: `LOG_${Date.now()}_${employeeId}`,
              actor_id: actorId,
              actor_role: 'HR',
              action: 'REMOVE_UNIFORM',
              target_entity: 'NHAN_VIEN_MASTER',
              target_id: employeeId,
              details: `Gỡ thông tin đồng phục (trước đó ${previous.quantity} áo, ngày ${previous.received_date})`,
            } as any);
          } catch { /* non-fatal */ }
          return { employee: updated as EmployeeMaster, previous, current: null };
        }

        const updated = await this.repo.updateEmployee(employeeId, { uniform: current } as any, fresh.version);
        try {
          await this.repo.recordAuditLog({
            log_id: `LOG_${Date.now()}_${employeeId}`,
            actor_id: actorId,
            actor_role: 'HR',
            action: 'UPDATE_UNIFORM',
            target_entity: 'NHAN_VIEN_MASTER',
            target_id: employeeId,
            details: `Nhận đồng phục: ${current.quantity} áo${uniformSizesLabel(current) ? ` (${uniformSizesLabel(current)})` : ''} × ${current.unit_price.toLocaleString('vi-VN')}đ = ${current.amount.toLocaleString('vi-VN')}đ (ngày ${current.received_date})${current.health_support_amount ? ` + hỗ trợ khám sức khỏe ${current.health_support_amount.toLocaleString('vi-VN')}đ` : ''}`,
          } as any);
        } catch { /* non-fatal */ }
        return { employee: updated as EmployeeMaster, previous, current };
      },
    });

    // Đẩy RIÊNG tab NHAN_VIEN_MASTER lên Sheet ngay (cùng pattern Danh sách đen):
    // full-sync nền bị hoãn tới ~3 phút và có thể thất bại, nên nếu không đẩy ngay
    // thì cột "Đồng Phục (JSON)" (size L/XL) còn là bản cũ trên Sheet — backend
    // restart/pull trước lúc push sẽ thấy dữ liệu cũ. Bộ nhớ + socket vẫn trả lời
    // tức thì, chỉ chờ tối đa 20s cho lượt ghi Sheet.
    try {
      const sync = (this.repo as any).syncService;
      if (sync?.pushEmployeesTab) {
        await Promise.race([
          sync.pushEmployeesTab((this.repo as any).fallbackAdapter || this.repo),
          new Promise((_, reject) => setTimeout(() => reject(new Error('PUSH_UNIFORM_TIMEOUT')), 20_000)),
        ]);
      }
    } catch (e: any) {
      // Rớt mạng/quota: full-sync nền (đã hẹn trong adapter.updateEmployee) sẽ thử lại.
      console.warn('[employeesService] Đẩy Sheet sau khi lưu đồng phục thất bại:', e?.message || e);
    }
    return result;
  }

  /** Đọc file hợp đồng: ưu tiên Drive, rớt xuống bản lưu trên đĩa VPS. */
  async getContractFile(
    employeeId: string,
    kindRaw: string,
  ): Promise<{ buffer: Buffer; mimeType: string; fileName: string } | null> {
    const key = contractKeyOf(kindRaw);
    if (!key) return null;
    const emp = await this.repo.getEmployeeById(employeeId).catch(() => null);
    if (!emp) return null;
    const meta = parseContractDocs((emp as any).contract_docs)[key];
    if (!meta) return null;
    if (meta.drive_id && !meta.drive_id.startsWith('DRV_')) {
      try {
        const sync = (this.repo as any).syncService;
        if (sync?.downloadDriveFile) {
          const dl = await sync.downloadDriveFile(meta.drive_id);
          if (dl?.buffer?.length) {
            return { buffer: dl.buffer, mimeType: meta.mime_type || dl.mimeType || 'application/octet-stream', fileName: meta.file_name };
          }
        }
      } catch { /* rớt xuống bản đĩa */ }
    }
    const disk = readContractDisk(employeeId, contractKindOfKey(key));
    if (disk) {
      return { buffer: disk.buffer, mimeType: meta.mime_type || 'application/octet-stream', fileName: meta.file_name || disk.fileName };
    }
    return null;
  }

  /**
   * Tự động đồng bộ toàn bộ Hợp đồng lao động lưu trên đĩa VPS lên Google Drive.
   *
   * - Quét danh sách nhân viên có hợp đồng ở trạng thái DISK hoặc chưa có drive_id hợp lệ.
   * - Đọc file từ đĩa VPS và upload lên Google Drive vào thư mục chuyên biệt HOP_DONG_LAO_DONG.
   * - Cập nhật metadata `storage: 'DRIVE'`, `drive_id: ...` và lưu vào NHAN_VIEN_MASTER (Google Sheets).
   * - Idempotent, an toàn khi chạy định kỳ trong background hoặc kích hoạt thủ công.
   */
  async syncPendingContractsToDrive(actorId = 'SYSTEM'): Promise<{
    checked: number;
    synced: number;
    failed: number;
    skipped: number;
    details: Array<{ employeeId: string; employeeName: string; kind: string; driveId?: string; error?: string }>;
  }> {
    const sync = (this.repo as any).syncService;
    if (!sync?.isDriveReady?.()) {
      return { checked: 0, synced: 0, failed: 0, skipped: 0, details: [] };
    }
    const employees = await this.repo.listEmployees().catch(() => []);
    const keys: ContractKey[] = ['probation', 'official', 'id_card_front', 'id_card_back', 'health_cert'];
    let checked = 0;
    let synced = 0;
    let failed = 0;
    let skipped = 0;
    const details: Array<{ employeeId: string; employeeName: string; kind: string; driveId?: string; error?: string }> = [];

    for (const emp of (employees || []) as EmployeeMaster[]) {
      const empId = emp.employee_id;
      const docs = parseContractDocs((emp as any).contract_docs);
      let changed = false;

      for (const k of keys) {
        const meta = docs[k];
        const kind = contractKindOfKey(k);
        const disk = readContractDisk(empId, kind);

        // TH1: Đã có metadata trong contract_docs
        if (meta) {
          checked++;
          const hasRealDriveId = meta.drive_id && !meta.drive_id.startsWith('DRV_');
          if (hasRealDriveId && meta.storage === 'DRIVE') {
            skipped++;
            continue;
          }

          let buffer: Buffer | null = disk?.buffer || null;
          let mime = meta.mime_type || 'application/octet-stream';
          let fileName = meta.file_name || disk?.fileName || `${k}_${empId}.jpg`;

          if (!buffer) {
            if (hasRealDriveId) {
              meta.storage = 'DRIVE';
              changed = true;
              synced++;
              details.push({ employeeId: empId, employeeName: emp.full_name || empId, kind: k, driveId: meta.drive_id });
            } else {
              skipped++;
            }
            continue;
          }

          try {
            const ext = fileName.includes('.') ? fileName.split('.').pop() : (k.startsWith('id_card') ? 'jpg' : 'pdf');
            const driveName = contractDriveFileName(k, String(ext || (k.startsWith('id_card') ? 'jpg' : 'pdf')));
            const up = await uploadEmployeeProfileDocument(sync, driveName, mime, buffer, emp);

            if (up?.fileId && !String(up.fileId).startsWith('DRV_')) {
              meta.drive_id = String(up.fileId);
              meta.storage = 'DRIVE';
              meta.size = buffer.length;
              changed = true;
              synced++;
              details.push({ employeeId: empId, employeeName: emp.full_name || empId, kind: k, driveId: up.fileId });
            } else {
              failed++;
              details.push({ employeeId: empId, employeeName: emp.full_name || empId, kind: k, error: 'DRIVE_RETURNED_MOCK_ID' });
            }
          } catch (err: any) {
            failed++;
            details.push({ employeeId: empId, employeeName: emp.full_name || empId, kind: k, error: err?.message || String(err) });
            console.warn(`[syncContractsToDrive] Lỗi đồng bộ tài liệu ${k} của ${emp.full_name || empId}:`, err?.message || err);
          }
        } else if (disk?.buffer?.length) {
          // TH2: Có file trên đĩa VPS nhưng chưa gắn metadata
          checked++;
          try {
            const ext = disk.fileName.includes('.') ? disk.fileName.split('.').pop() : (k.startsWith('id_card') ? 'jpg' : 'pdf');
            const driveName = contractDriveFileName(k, String(ext || (k.startsWith('id_card') ? 'jpg' : 'pdf')));

            const info = contractFileInfo('', disk.fileName);
            const mime = info?.mime || (k.startsWith('id_card') ? 'image/jpeg' : 'application/octet-stream');

            const up = await uploadEmployeeProfileDocument(sync, driveName, mime, disk.buffer, emp);

            if (up?.fileId && !String(up.fileId).startsWith('DRV_')) {
              docs[k] = {
                drive_id: String(up.fileId),
                file_name: disk.fileName,
                mime_type: mime,
                size: disk.buffer.length,
                uploaded_at: new Date().toISOString(),
                uploaded_by: actorId,
                storage: 'DRIVE',
              };
              changed = true;
              synced++;
              details.push({ employeeId: empId, employeeName: emp.full_name || empId, kind: k, driveId: up.fileId });
            } else {
              failed++;
            }
          } catch (err: any) {
            failed++;
            console.warn(`[syncContractsToDrive] Lỗi upload file đĩa ${disk.fileName}:`, err?.message || err);
          }
        }
      }

      if (changed) {
        try {
          await singleWriterQueue.enqueue({
            entityType: 'NHAN_VIEN_MASTER',
            entityId: empId,
            actorId,
            execute: async () => {
              const fresh = await this.repo.getEmployeeById(empId);
              if (!fresh) return;
              const currentDocs = parseContractDocs((fresh as any).contract_docs);
              for (const k of keys) {
                if (docs[k]) currentDocs[k] = docs[k];
              }
              await this.repo.updateEmployee(empId, { contract_docs: currentDocs } as any, fresh.version);
              await this.repo.recordAuditLog({
                log_id: `LOG_${Date.now()}_${empId}`,
                actor_id: actorId,
                actor_role: 'SYSTEM',
                action: 'AUTO_SYNC_CONTRACT_DRIVE',
                target_entity: 'NHAN_VIEN_MASTER',
                target_id: empId,
                details: `Tự động đồng bộ hợp đồng lao động lên Google Drive: ${JSON.stringify(currentDocs)}`,
              } as any);
            },
          });
        } catch (err: any) {
          console.warn(`[syncContractsToDrive] Cập nhật contract_docs cho ${empId} thất bại:`, err?.message || err);
        }
      }
    }

    if (synced > 0) {
      console.log(`[syncContractsToDrive] Đã tự động đồng bộ thành công ${synced} hợp đồng lao động lên Google Drive.`);
    }
    return { checked, synced, failed, skipped, details };
  }

  /**
   * Rà soát QR ngân hàng đã lưu của toàn bộ NV: đọc lại payload QR trong ảnh,
   * - QR đọc được đủ 3 trường (tên chủ TK hợp lệ: có họ VN hoặc khớp tên NV)
   *   mà thông tin chữ đang lưu SAI -> SỬA đúng theo payload (nguồn chuẩn nhất).
   * - Tên chủ TK đang lưu là RÁC (OCR nhận nhầm, không phải tên người) -> GỠ ảnh
   *   để NV tải lại, tránh Finance chuyển sai.
   * - QR thiếu trường mà chữ cũng thiếu -> GỠ ảnh, bên gọi báo NV.
   * - QR không giải mã được nhưng chữ đủ + tên hợp lệ -> GIỮ NGUYÊN.
   * Trả về danh sách đã sửa/gỡ để bên gọi thông báo + realtime.
   */
  async auditBankQrCodes(): Promise<{
    checked: number;
    fixed: { employee_id: string; full_name: string; bank: string; account: string; holder: string }[];
    cleared: { employee_id: string; full_name: string }[];
  }> {
    const emps = await this.repo.listEmployees().catch(() => []);
    const fixed: { employee_id: string; full_name: string; bank: string; account: string; holder: string }[] = [];
    const cleared: { employee_id: string; full_name: string }[] = [];
    let checked = 0;
    for (const e of emps || []) {
      const qr = String((e as any)?.bank_qr_img || '').trim();
      if (!qr) continue;
      checked++;
      const empId = String((e as any).employee_id || '');
      const name = String((e as any).full_name || empId);
      const stored = {
        bank: String((e as any)?.bank_name || '').trim(),
        // NV có thể nhập tay "0123 456 789" — so khớp trên phần số.
        account: String((e as any)?.bank_account || '').replace(/[^0-9]/g, ''),
        holder: String((e as any)?.bank_holder || '').trim(),
      };
      const storedHolderOk = isPlausibleHolder(stored.holder, name);
      const trioOk = !!stored.bank && /^[0-9]{6,19}$/.test(stored.account) && storedHolderOk;
      let payload: string | null = null;
      try {
        payload = decodeQrDataUrl(qr);
      } catch { payload = null; }
      const p = payload ? parseVietQRPartial(payload) : null;
      // Tên trong payload cũng phải hợp lệ (ngân hàng không bao giờ ghi rác vào
      // trường 59, nhưng chặn chắc để khỏi ghi đè tên đúng bằng rác).
      // QR nhiều ngân hàng KHÔNG ghi tên chủ TK → lấy tên hồ sơ NV làm mặc định
      // thay vì coi là "không đọc được" rồi xóa ảnh của NV.
      const nameAsHolderOk = isPlausibleHolder(name, name);
      const payloadHolder = p && p.holder && isPlausibleHolder(p.holder, name)
        ? p.holder
        : (p?.isVietQR && p.bank && p.account && nameAsHolderOk ? name : '');
      const payloadOk = !!(p && p.isVietQR && p.bank && p.account && payloadHolder);
      try {
        if (payloadOk && (stored.bank !== (p as any).bank || stored.account !== (p as any).account || stored.holder !== payloadHolder)) {
          await this.updateEmployee(empId, {
            bankName: (p as any).bank,
            bankAccount: (p as any).account,
            bankHolder: payloadHolder,
          }, 'SYSTEM');
          fixed.push({ employee_id: empId, full_name: name, bank: (p as any).bank, account: (p as any).account, holder: payloadHolder });
        } else if (!payloadOk && !trioOk) {
          await this.updateEmployee(empId, { bankQrImg: '' }, 'SYSTEM');
          cleared.push({ employee_id: empId, full_name: name });
        }
      } catch { /* version conflict — vòng sau rà tiếp */ }
    }
    return { checked, fixed, cleared };
  }

  /**
   * HR khóa tài khoản NV (cột Thao tác tab Chính thức): LOCKED + XÓA PIN
   * (hash + bản rõ) + văng phiên đang dùng ngay. Hồ sơ, điểm danh, công, lương
   * GIỮ NGUYÊN tuyệt đối — chỉ chặn đăng nhập + ẩn khỏi Lịch làm việc.
   */
  async lockEmployeeAccount(employeeId: string, actorId: string) {
    const emp = await this.repo.getEmployeeById(employeeId);
    if (!emp) throw new Error('EMPLOYEE_NOT_FOUND');
    const normPhone = emp.phone_normalized ? canonicalPhone(emp.phone_normalized) : '';
    const allAccs = await this.repo.listAccounts().catch(() => []);
    let accs = allAccs.filter(a =>
      a.employee_id === employeeId ||
      (normPhone && a.phone_normalized && canonicalPhone(a.phone_normalized) === normPhone)
    );
    if (accs.length === 0) {
      // Tự động tạo tài khoản trạng thái LOCKED để đảm bảo hồ sơ luôn có tài khoản bị khóa
      const newAcc = await this.repo.createAccount({
        account_id: `ACC_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
        employee_id: employeeId,
        phone_normalized: emp.phone_normalized || '',
        account_status: 'LOCKED',
        role: 'EMPLOYEE',
        branch_scope: emp.default_branch_id || 'CN130',
      });
      accs = [newAcc];
    }
    const locked: string[] = [];
    for (const a of accs) {
      await this.repo.setAccountStatus(a.account_id, 'LOCKED', actorId);
      // Xóa PIN triệt để: hash rỗng + xóa bản rõ, cờ đổi PIN về false.
      await this.repo.setAccountPin(a.account_id, '', false, actorId, null);
      (a as any).account_status = 'LOCKED';
      (a as any).pin_hash = '';
      (a as any).pin_code = '';
      delete (a as any).pin_code;
      delete (a as any).pin_hash;
      (a as any).pin_must_change = false;
      locked.push(a.account_id);
    }

    // Cập nhật trạng thái khóa trực tiếp lên hồ sơ EmployeeMaster
    (emp as any).account_locked = true;
    (emp as any).account_status = 'LOCKED';
    if ((this.repo as any).updateEmployee) {
      await (this.repo as any).updateEmployee(employeeId, {
        account_locked: true,
        account_status: 'LOCKED',
      } as any, emp.version).catch(() => null);
    }

    // Đẩy cập nhật tab TAI_KHOAN_NHAN_VIEN lên Google Sheets ngay lập tức (xóa trắng PIN trên Sheet)
    if ((this.repo as any).syncService?.pushAccountsTab) {
      try {
        await (this.repo as any).syncService.pushAccountsTab((this.repo as any).fallbackAdapter || this.repo);
      } catch (e) {
        console.warn('[employeesService] pushAccountsTab sau khi khóa thất bại:', e);
      }
    }

    // XÓA LỊCH LÀM VIỆC TỪ HÔM NAY TRỞ ĐI RA KHỎI LỊCH LÀM VIỆC LẬP TỨC:
    // Ca quá khứ giữ nguyên để đối soát điểm danh/công/lương.
    const today = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
    let shiftsCancelled = 0;
    try {
      if ((this.repo as any).deleteShiftsForEmployee) {
        shiftsCancelled = await (this.repo as any).deleteShiftsForEmployee(employeeId, today);
      } else {
        const all = await this.repo.getShiftsForWeek('*', '2000-01-01').catch(() => []);
        for (const s of all || []) {
          if (String((s as any).employee_id) !== String(employeeId)) continue;
          if (String((s as any).date || '').slice(0, 10) < today) continue;
          if ((s as any).status === 'CANCELLED') continue;
          try {
            await this.repo.updateShiftAssignment((s as any).assignment_id, { status: 'CANCELLED' } as any);
            shiftsCancelled++;
          } catch { /* tiếp ca khác */ }
        }
      }
    } catch { /* best-effort */ }

    await this.repo.recordAuditLog({
      log_id: `LOG_${Date.now()}`,
      actor_id: actorId,
      actor_role: 'HR',
      action: 'EMPLOYEE_LOCKED',
      target_entity: 'TAI_KHOAN_NHAN_VIEN',
      target_id: employeeId,
      details: `HR khóa tài khoản + xóa PIN của ${(emp as any).full_name || employeeId} (giữ hồ sơ/công/lương) + xóa ${shiftsCancelled} ca từ hôm nay ra khỏi lịch`,
    } as any).catch(() => null);
    return { employeeId, locked, shiftsCancelled };
  }

  /**
   * HR mở khóa lại: ACTIVE + cấp PIN 6 số mới (bắt đổi) — trả PIN để trao tay NV.
   */
  async unlockEmployeeAccount(employeeId: string, actorId: string) {
    const emp = await this.repo.getEmployeeById(employeeId);
    if (!emp) throw new Error('EMPLOYEE_NOT_FOUND');
    const normPhone = emp.phone_normalized ? canonicalPhone(emp.phone_normalized) : '';
    const allAccs = await this.repo.listAccounts().catch(() => []);
    let accs = allAccs.filter(a =>
      a.employee_id === employeeId ||
      (normPhone && a.phone_normalized && canonicalPhone(a.phone_normalized) === normPhone)
    );
    if (accs.length === 0) throw new Error('ACCOUNT_NOT_FOUND: NV chưa có tài khoản đăng nhập!');
    const locked = accs.filter(a => (a as any).account_status === 'LOCKED');
    if (locked.length === 0) throw new Error('ACCOUNT_NOT_LOCKED: Tài khoản đang hoạt động bình thường!');
    const freshPin = generateAutoPin();
    const hash = await hashPin(freshPin);
    const opened: string[] = [];
    for (const a of locked) {
      await this.repo.setAccountStatus(a.account_id, 'ACTIVE', actorId);
      await this.repo.setAccountPin(a.account_id, hash, true, actorId, freshPin);
      opened.push(a.account_id);
    }
    // Gỡ cờ khóa trực tiếp trên hồ sơ EmployeeMaster
    (emp as any).account_locked = false;
    (emp as any).account_status = 'ACTIVE';
    if ((this.repo as any).updateEmployee) {
      await (this.repo as any).updateEmployee(employeeId, {
        account_locked: false,
        account_status: 'ACTIVE',
      } as any, emp.version).catch(() => null);
    }
    await this.repo.recordAuditLog({
      log_id: `LOG_${Date.now()}`,
      actor_id: actorId,
      actor_role: 'HR',
      action: 'EMPLOYEE_UNLOCKED',
      target_entity: 'TAI_KHOAN_NHAN_VIEN',
      target_id: employeeId,
      details: `HR mở khóa + cấp PIN mới cho ${(emp as any).full_name || employeeId}`,
    } as any).catch(() => null);
    await this.repo.recordAuditLog({
      log_id: `LOG_${Date.now()}_${employeeId}_PIN`,
      actor_id: actorId,
      actor_role: 'HR',
      action: 'PIN_REISSUED',
      target_entity: 'TAI_KHOAN_NHAN_VIEN',
      target_id: (opened[0] || employeeId),
      details: `Cấp lại PIN khởi tạo sau mở khóa cho ${(emp as any).full_name || employeeId}`,
    } as any).catch(() => null);
    return { employeeId, opened, pin: freshPin };
  }

  /**
   * DANH SÁCH ĐEN — NV THỬ VIỆC nghỉ giữa kỳ (chưa đủ hoặc đã đủ 7 ngày thử việc):
   *  1) Khóa đăng nhập web app + xóa PIN + văng phiên + hủy lịch từ hôm nay
   *     (dùng lại lockEmployeeAccount) => NV biến mất khỏi Lịch làm việc admin.
   *  2) Ghi cờ blacklisted + lý do/ghi chú vào cột JSON "Danh Sách Đen (JSON)".
   *  3) TUYỆT ĐỐI KHÔNG đổi employment_status sang TERMINATED — bảng lương chỉ
   *     loại TERMINATED, nên giữ PROBATION để Phiếu lương vẫn hiện đầy đủ để
   *     tính lương (hồ sơ/điểm danh/công/lương giữ nguyên 100%).
   */
  async blacklistEmployee(
    employeeId: string,
    input: { reason?: string; note?: string } | undefined,
    actorId: string
  ) {
    const emp = await this.repo.getEmployeeById(employeeId);
    if (!emp) throw new Error('EMPLOYEE_NOT_FOUND');
    if ((emp as any).blacklisted === true) {
      throw new Error('ALREADY_BLACKLISTED: Nhân viên này đã nằm trong Danh sách đen!');
    }
    if (String((emp as any).employment_status || '').toUpperCase() !== 'PROBATION') {
      throw new Error('BLACKLIST_PROBATION_ONLY: Chỉ đưa nhân viên THỬ VIỆC vào Danh sách đen!');
    }
    const reason = String(input?.reason || '').trim().slice(0, 300) || 'Nghỉ giữa kỳ thử việc';
    const note = String(input?.note || '').trim().slice(0, 1000);
    // Số ngày thử việc đã trải qua (1..12) — cột mốc 7 ngày để HR đối soát.
    const probationDays = (() => {
      const s = String((emp as any).start_date || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return 0;
      const startMs = new Date(`${s}T00:00:00+07:00`).getTime();
      if (!Number.isFinite(startMs)) return 0;
      const todayStr = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
      const todayMs = new Date(`${todayStr}T00:00:00+07:00`).getTime();
      return Math.max(0, Math.min(12, Math.floor((todayMs - startMs) / 86_400_000) + 1));
    })();
    // 1) Khóa đăng nhập trước (xóa PIN + hủy ca từ hôm nay) => ẩn khỏi Lịch.
    const lock = await this.lockEmployeeAccount(employeeId, actorId);
    // 2) Đánh dấu danh sách đen trên hồ sơ (re-fetch để lấy version vừa bump).
    const fresh = (await this.repo.getEmployeeById(employeeId).catch(() => null)) || emp;
    const record = {
      reason,
      note,
      blacklisted_at: new Date().toISOString(),
      blacklisted_by: actorId,
      stage: 'PROBATION' as const,
      probation_days: probationDays,
    };
    if ((this.repo as any).updateEmployee) {
      let saved = false;
      for (let attempt = 0; attempt < 3 && !saved; attempt++) {
        const cur = (await this.repo.getEmployeeById(employeeId).catch(() => null)) || fresh;
        try {
          await (this.repo as any).updateEmployee(employeeId, {
            blacklisted: true,
            blacklist: record,
          } as any, cur.version);
          saved = true;
        } catch (e) {
          if (attempt === 2) {
            console.error('[employeesService] Lưu danh sách đen thất bại:', e);
          }
        }
      }
      if (!saved) {
        throw new Error('BLACKLIST_SAVE_FAILED: Đã khóa đăng nhập nhưng chưa lưu được Danh sách đen — bấm lại để thử tiếp!');
      }
    }
    // 3) Đẩy Sheet ngay: cột JSON danh sách đen + tài khoản LOCKED/PIN trắng.
    if ((this.repo as any).syncService?.pushEmployeesTab) {
      try {
        await (this.repo as any).syncService.pushEmployeesTab((this.repo as any).fallbackAdapter || this.repo);
      } catch (e) {
        console.warn('[employeesService] pushEmployeesTab sau khi blacklist thất bại:', e);
      }
    }
    await this.repo.recordAuditLog({
      log_id: `LOG_${Date.now()}_BL`,
      actor_id: actorId,
      actor_role: 'HR',
      action: 'EMPLOYEE_BLACKLISTED',
      target_entity: 'NHAN_VIEN_MASTER',
      target_id: employeeId,
      details: `Đưa ${(emp as any).full_name || employeeId} vào DANH SÁCH ĐEN (thử việc ${probationDays}/12 ngày). Lý do: ${reason}. Đã khóa đăng nhập + xóa ${lock.shiftsCancelled} ca từ hôm nay; giữ hồ sơ/công/lương.`,
    } as any).catch(() => null);
    return { ...lock, blacklist: record };
  }

  /**
   * Bỏ khỏi DANH SÁCH ĐEN: gỡ cờ + xóa metadata, mở khóa đăng nhập và cấp PIN
   * 6 số mới (nếu tài khoản đang ACTIVE thì chỉ gỡ cờ).
   */
  async unblacklistEmployee(employeeId: string, actorId: string) {
    const emp = await this.repo.getEmployeeById(employeeId);
    if (!emp) throw new Error('EMPLOYEE_NOT_FOUND');
    if ((emp as any).blacklisted !== true && !(emp as any).blacklist) {
      throw new Error('NOT_BLACKLISTED: Nhân viên này không nằm trong Danh sách đen!');
    }
    if ((this.repo as any).updateEmployee) {
      let saved = false;
      for (let attempt = 0; attempt < 3 && !saved; attempt++) {
        const cur = (await this.repo.getEmployeeById(employeeId).catch(() => null)) || emp;
        try {
          await (this.repo as any).updateEmployee(employeeId, {
            blacklisted: false,
            blacklist: null,
          } as any, cur.version);
          saved = true;
        } catch (e) {
          if (attempt === 2) console.error('[employeesService] Gỡ danh sách đen thất bại:', e);
        }
      }
      if (!saved) throw new Error('UNBLACKLIST_SAVE_FAILED: Chưa gỡ được Danh sách đen — thử lại!');
    }
    let pin = '';
    let opened: string[] = [];
    try {
      const res = await this.unlockEmployeeAccount(employeeId, actorId);
      pin = res.pin;
      opened = res.opened;
    } catch (e: any) {
      // Tài khoản đang ACTIVE (chưa từng bị khóa) -> chỉ cần gỡ cờ danh sách đen.
      if (!/ACCOUNT_NOT_LOCKED/.test(String(e?.message || ''))) throw e;
    }
    if ((this.repo as any).syncService?.pushEmployeesTab) {
      try {
        await (this.repo as any).syncService.pushEmployeesTab((this.repo as any).fallbackAdapter || this.repo);
      } catch (e) {
        console.warn('[employeesService] pushEmployeesTab sau khi bỏ blacklist thất bại:', e);
      }
    }
    await this.repo.recordAuditLog({
      log_id: `LOG_${Date.now()}_UNBL`,
      actor_id: actorId,
      actor_role: 'HR',
      action: 'EMPLOYEE_UNBLACKLISTED',
      target_entity: 'NHAN_VIEN_MASTER',
      target_id: employeeId,
      details: `Bỏ ${(emp as any).full_name || employeeId} khỏi DANH SÁCH ĐEN + mở khóa đăng nhập${pin ? ' + cấp PIN mới' : ''}`,
    } as any).catch(() => null);
    return { employeeId, pin, opened, removed: true };
  }

  // Candidates & Recruitment
  async listCandidates() {
    const list = await this.repo.listCandidates();
    // Hồ sơ quá 20 ngày chưa được HR xếp lịch PV bị hệ thống tự ẩn. Vẫn giữ
    // nguyên bản ghi + dòng Google Sheet, chỉ không trả về giao diện vận hành.
    return (list || []).filter((c: any) => !c?.auto_hidden_at);
  }

  async importCandidate(candidateData: Omit<CandidateApplication, 'submission_id' | 'created_at'>) {
    const submissionId = `SUB_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
    return this.repo.createCandidate({
      ...candidateData,
      submission_id: submissionId,
    });
  }

  async scheduleInterview(
    submissionId: string,
    interviewDate: string,
    timeSlot: string,
    interviewerId: string
  ) {
    // Ứng viên đã bị LOẠI: chặn xếp lịch, yêu cầu xem lại.
    const existing = (await this.repo.listCandidates().catch(() => []))
      .find((c: any) => c.submission_id === submissionId) as any;
    if (existing?.status === 'REJECTED') {
      throw new Error(`Ứng viên ${existing.full_name || ''} đã bị LOẠI khỏi quy trình tuyển dụng! Không thể xếp lịch phỏng vấn.`);
    }
    if (existing?.status === 'BLACKLIST') {
      throw new Error(`Ứng viên ${existing.full_name || ''} đang trong DANH SÁCH ĐEN! Bấm "Bỏ đen" trước khi xếp lịch phỏng vấn.`);
    }
    // Ứng viên đã phỏng vấn xong (đã chấm điểm / đã duyệt thử việc): không sắp lịch tiếp.
    const existStatus = String((existing as any)?.status || '');
    const existScore = (existing as any)?.interview_score;
    if (existStatus === 'SCORED' || existStatus === 'ACCEPTED') {
      throw new Error(
        `Ứng viên ${(existing as any)?.full_name || ''} đã phỏng vấn xong${existStatus === 'ACCEPTED' ? ' và đã duyệt thử việc' : ' (đã chấm điểm)'}! Không được sắp lịch tiếp.`
      );
    }
    if (existScore !== undefined && existScore !== null && String(existScore).trim() !== '') {
      throw new Error(
        `Ứng viên ${(existing as any)?.full_name || ''} đã có điểm phỏng vấn (${existScore}) — đã phỏng vấn xong, không được sắp lịch tiếp.`
      );
    }
    // Lịch HR đã đặt còn sắp tới: giữ nguyên — muốn đổi thì Hủy lịch trước rồi đặt lại.
    const curDate = String((existing as any)?.interview_date || '').slice(0, 10);
    const todayVn = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
    if (curDate && curDate >= todayVn && ['INVITED_INTERVIEW', 'CONFIRMED'].includes(existStatus)) {
      const curSlot = String((existing as any)?.interview_time_slot || '').slice(0, 5);
      throw new Error(
        `Ứng viên ${(existing as any)?.full_name || ''} đã có lịch PV ${curSlot} ngày ${curDate} (HR đã đặt — giữ nguyên)! Muốn đổi thì bấm Hủy lịch trước rồi đặt lại khung mới.`
      );
    }
    try {
      const { evaluateCandidateAiScore } = await import('./ai-scorer.js');
      if (evaluateCandidateAiScore(existing || {}).result === 'Loại') {
        throw new Error(`Ứng viên ${existing?.full_name || ''} có Kết Quả sàng lọc là LOẠI! Không thể xếp lịch — cần HR xem lại hồ sơ.`);
      }
    } catch (e: any) {
      if (String(e?.message || '').includes('LOẠI')) throw e;
      // AI lỗi thì bỏ qua, validate khung giờ bên dưới vẫn chạy.
    }
    // Ràng buộc khung cố định 30 phút: sai khung -> lỗi + yêu cầu đăng ký lại.
    const checked = validateInterviewSlot(interviewDate, timeSlot);
    if (!checked.ok) {
      throw new Error(checked.error);
    }
    // Trùng lịch cùng ngày (< 30 phút với bạn khác) -> lỗi + gợi ý khung trống.
    const all = await this.repo.listCandidates().catch(() => []);
    const conflict = findSlotConflict(all, String(interviewDate).slice(0, 10), checked.value.startMs, submissionId);
    if (conflict) {
      throw new Error(buildConflictMessage(conflict, String(interviewDate).slice(0, 10), suggestFreeSlots(all, String(interviewDate).slice(0, 10), 5, submissionId)));
    }
    return this.repo.updateCandidate(submissionId, {
      status: 'INVITED_INTERVIEW',
      interview_date: String(interviewDate).slice(0, 10),
      interview_time_slot: checked.value.normalized,
      interviewer_id: interviewerId,
      interview_decline_reason: undefined,
      // Lịch mới -> reset chuỗi nhắc Zalo (tối đa 3 lần × 15 phút) để nhắc lại
      // cho đúng lịch mới, kể cả khi trùng lại đúng ngày/giờ cũ.
      interview_reminder_at: undefined,
      interview_reminder_count: undefined,
      interview_reminder_key: undefined,
      // Lịch mới cũng phải coi như CHƯA gửi thư mời: nếu giữ mốc/trạng thái gửi
      // của lịch cũ, tick tự bỏ lịch T-30 sẽ tưởng ứng viên đã được mời từ trước
      // và hủy oan khi HR chưa kịp gửi thư mời cho lịch mới.
      zalo_invite_status: undefined,
      zalo_invite_at: undefined,
      zalo_invite_error: undefined,
    } as any);
  }

  /** Cập nhật thông tin ứng viên (ca đăng ký, chi nhánh...): whitelist chặt. */
  async updateCandidateFields(submissionId: string, updates: any, actorId: string) {
    // VIP rank cần đọc snapshot cùng chi nhánh rồi tính hạng — bắt buộc đi qua
    // hàng đợi ghi tuần tự, nếu không 2 lần bấm VIP liên tiếp sẽ đọc cùng 1
    // snapshot → cả 2 đều ra rank 1 → VIP 2 ghi đè VIP 1 (tưởng "mất VIP").
    if (updates.vip !== undefined) {
      return singleWriterQueue.enqueue({
        entityType: 'UNG_VIEN',
        entityId: submissionId,
        actorId,
        execute: () => this.updateCandidateFieldsInternal(submissionId, updates, actorId),
      }).then((r: any) => r.result);
    }
    return this.updateCandidateFieldsInternal(submissionId, updates, actorId);
  }

  private async updateCandidateFieldsInternal(submissionId: string, updates: any, actorId: string) {
    const allowed: any = {};
    if (updates.registered_shift !== undefined) {
      const v = String(updates.registered_shift || '').trim().slice(0, 200);
      if (!v) throw new Error('Ca đăng ký không được để trống!');
      allowed.registered_shift = v;
    }
    if (updates.preferred_branch_id !== undefined) {
      allowed.preferred_branch_id = String(updates.preferred_branch_id || '').trim().slice(0, 32);
    }
    if (updates.branch_name !== undefined) {
      allowed.branch_name = String(updates.branch_name || '').trim().slice(0, 200);
    }
    // Ghi chú nội bộ của HR: cho phép chuỗi rỗng (= xóa ghi chú).
    if (updates.hr_note !== undefined) {
      allowed.hr_note = String(updates.hr_note ?? '').trim().slice(0, 1000);
      allowed.hr_note_at = new Date().toISOString();
      allowed.hr_note_by = actorId;
    }
    // Đánh dấu ưu tiên vào việc (HR chọn sau khi phỏng vấn xong).
    // Cấp bậc VIP độc lập theo chi nhánh: cùng chi nhánh xếp hạng 1,2,3...
    // khác chi nhánh thì không so sánh (mỗi chi nhánh có bảng xếp hạng riêng).
    if (updates.vip !== undefined) {
      const nextVip = !!updates.vip;
      allowed.vip = nextVip;
      allowed.vip_at = nextVip ? new Date().toISOString() : undefined;
      allowed.vip_by = nextVip ? actorId : undefined;
      if (nextVip) {
        const cur = (await this.repo.listCandidates().catch(() => []))
          .find((c: any) => c.submission_id === submissionId) as any;
        if (!cur) throw new Error('CANDIDATE_NOT_FOUND');
        const branch = cur.preferred_branch_id || cur.branch_id || '';
        const sameBranchVips = (await this.repo.listCandidates().catch(() => []))
          .filter((c: any) => c.submission_id !== submissionId
            && (c.preferred_branch_id || c.branch_id || '') === branch
            && c.vip)
          .map((c: any) => Number(c.vip_rank) || 0)
          .filter((r: number) => r > 0)
          .sort((a: number, b: number) => a - b);
        let rank = 1;
        for (const r of sameBranchVips) {
          if (r === rank) rank++;
          else if (r > rank) break;
        }
        allowed.vip_rank = rank;
      } else {
        // Bỏ VIP: giảm hạng các ứng viên cùng chi nhánh có rank cao hơn.
        const cur = (await this.repo.listCandidates().catch(() => []))
          .find((c: any) => c.submission_id === submissionId) as any;
        if (cur) {
          const branch = cur.preferred_branch_id || cur.branch_id || '';
          const oldRank = Number(cur.vip_rank) || 0;
          const others = (await this.repo.listCandidates().catch(() => []))
            .filter((c: any) => c.submission_id !== submissionId
              && (c.preferred_branch_id || c.branch_id || '') === branch
              && c.vip
              && (Number(c.vip_rank) || 0) > oldRank)
            .sort((a: any, b: any) => (Number(a.vip_rank) || 0) - (Number(b.vip_rank) || 0));
          for (const o of others) {
            await this.repo.updateCandidate(o.submission_id, { vip_rank: (Number(o.vip_rank) || 0) - 1 });
          }
        }
        allowed.vip_rank = undefined;
      }
    }
    // Khôi phục ứng viên bị loại -> về MỚI (HR xem xét lại).
    if (updates.status === 'NEW') {
      const cur = (await this.repo.listCandidates().catch(() => []))
        .find((c: any) => c.submission_id === submissionId) as any;
      if (!cur) throw new Error('CANDIDATE_NOT_FOUND');
      if (cur.status !== 'REJECTED') throw new Error('Chỉ khôi phục được ứng viên đang bị LOẠI!');
      allowed.status = 'NEW';
    }
    if (Object.keys(allowed).length === 0) throw new Error('Không có trường nào được phép cập nhật!');
    const updated = await this.repo.updateCandidate(submissionId, allowed);
    await this.repo.recordAuditLog({
      log_id: `LOG_${Date.now()}`,
      actor_id: actorId,
      actor_role: 'HR',
      action: 'CANDIDATE_UPDATED',
      target_entity: 'UNG_VIEN',
      target_id: submissionId,
      details: `Updated ${Object.keys(allowed).join(', ')} for ${(updated as any).full_name || submissionId}`,
    }).catch(() => null);
    return updated;
  }

  /** HR hủy lịch PV (quá 5 phút không vào Meet / chủ động hủy): xóa ngày+khung giờ
   *  đã đăng ký, trạng thái về NEW (chưa đăng ký lịch PV). Giữ nguyên điểm đã chấm. */
  async cancelInterviewSchedule(submissionId: string, actorId: string, reason?: string) {
    const cur = (await this.repo.listCandidates().catch(() => []))
      .find((c: any) => c.submission_id === submissionId) as any;
    if (!cur) throw new Error('CANDIDATE_NOT_FOUND');
    if (!cur.interview_date) throw new Error('Ứng viên chưa có lịch phỏng vấn để hủy!');
    if (cur.status === 'ACCEPTED') throw new Error('Ứng viên đã duyệt thử việc — không thể hủy lịch PV!');
    const updated = await this.repo.updateCandidate(submissionId, {
      status: 'NEW',
      interview_date: undefined,
      interview_time_slot: undefined,
      interviewer_id: undefined,
    } as any);
    await this.repo.recordAuditLog({
      log_id: `LOG_${Date.now()}`,
      actor_id: actorId,
      actor_role: 'HR',
      action: 'INTERVIEW_CANCELLED',
      target_entity: 'UNG_VIEN',
      target_id: submissionId,
      details: `Hủy lịch PV ${cur.interview_time_slot || ''} ${String(cur.interview_date || '').slice(0, 10)} của ${(updated as any).full_name || submissionId}${reason ? ` — ${reason}` : ''}; về trạng thái chưa đăng ký lịch`,
    }).catch(() => null);
    return updated;
  }

  /** TỰ BỎ LỊCH PV CHƯA XÁC NHẬN (tick T-30 phút): chỉ hủy khi hồ sơ VẪN đang
   *  INVITED_INTERVIEW và đúng lịch đã quét (tránh đua với thao tác xác nhận /
   *  đổi lịch cùng lúc). Trả về null khi không còn phù hợp — tick sẽ bỏ qua.
   *  Hồ sơ về NEW ("Chờ xếp lịch") + giữ lý do để HR thấy và không bị tự ẩn. */
  async autoCancelUnconfirmedInterview(
    submissionId: string,
    actorId: string,
    reason?: string,
    expected?: { date?: string; timeSlot?: string }
  ) {
    const cur = (await this.repo.listCandidates().catch(() => []))
      .find((c: any) => c.submission_id === submissionId) as any;
    if (!cur) return null;
    if (String(cur.status || '') !== 'INVITED_INTERVIEW') return null;
    if (!cur.interview_date) return null;
    const date = String(cur.interview_date || '').slice(0, 10);
    const timeSlot = String(cur.interview_time_slot || '').slice(0, 5);
    if (expected?.date && date !== String(expected.date).slice(0, 10)) return null;
    if (expected?.timeSlot && timeSlot !== String(expected.timeSlot).slice(0, 5)) return null;
    const note = String(
      reason
      || 'Ứng viên không bấm xác nhận tham gia trước giờ phỏng vấn 30 phút'
    ).trim().slice(0, 500);
    const updated = await this.repo.updateCandidate(submissionId, {
      status: 'NEW',
      interview_date: undefined,
      interview_time_slot: undefined,
      interviewer_id: undefined,
      // Giữ dấu vết để HR thấy lý do ở tab "Chờ xếp lịch" và hồ sơ không bị
      // bộ quét tự ẩn 20 ngày (đây không phải hồ sơ chưa từng được xử lý).
      interview_decline_reason: note,
      interview_reminder_at: undefined,
      interview_reminder_count: undefined,
      interview_reminder_key: undefined,
    } as any);
    await this.repo.recordAuditLog({
      log_id: `LOG_${Date.now()}`,
      actor_id: actorId,
      actor_role: actorId === 'SYSTEM' ? 'SYSTEM' : 'HR',
      action: 'INTERVIEW_CONFIRM_TIMEOUT',
      target_entity: 'UNG_VIEN',
      target_id: submissionId,
      details: `${(updated as any).full_name || submissionId} không xác nhận tham gia trước giờ PV 30 phút — tự bỏ lịch ${timeSlot} ${date}, đưa về tab "Chờ xếp lịch"`,
    }).catch(() => null);
    return updated;
  }

  /** Xác nhận ứng viên SẼ tham gia PV (UV tự bấm link xác nhận; HR xác nhận tay đã bỏ).
   *  Chỉ từ INVITED_INTERVIEW; bấm lại khi đã CONFIRMED thì idempotent (giữ lịch). */
  async confirmInterview(submissionId: string, actorId: string, by: 'HR' | 'CANDIDATE' = 'CANDIDATE') {
    const cur = (await this.repo.listCandidates().catch(() => []))
      .find((c: any) => c.submission_id === submissionId) as any;
    if (!cur) throw new Error('CANDIDATE_NOT_FOUND');
    if (cur.status === 'CONFIRMED') return cur; // Đã xác nhận: bấm lại -> giữ nguyên (idempotent)
    if (cur.status !== 'INVITED_INTERVIEW') {
      throw new Error(`Chỉ xác nhận được lịch đang chờ (hiện: ${cur.status})!`);
    }
    if (!cur.interview_date) throw new Error('Ứng viên chưa có lịch phỏng vấn để xác nhận!');
    const updated = await this.repo.updateCandidate(submissionId, {
      status: 'CONFIRMED',
      interview_decline_reason: undefined,
      interview_proposed_date: undefined,
      interview_proposed_time_slot: undefined,
      interview_proposed_note: undefined,
      interview_proposed_at: undefined,
    } as any);
    await this.repo.recordAuditLog({
      log_id: `LOG_${Date.now()}`,
      actor_id: actorId,
      actor_role: by === 'HR' ? 'HR' : 'SYSTEM',
      action: 'INTERVIEW_CONFIRMED',
      target_entity: 'UNG_VIEN',
      target_id: submissionId,
      details: `${(updated as any).full_name || submissionId} xác nhận tham gia PV ${cur.interview_time_slot || ''} ${String(cur.interview_date || '').slice(0, 10)} (qua ${by === 'HR' ? 'HR' : 'link ứng viên'})`,
    }).catch(() => null);
    return updated;
  }

  /** Đánh dấu ứng viên VẮNG không phép (HR bấm tay, hoặc tick tự động khi quá giờ
   *  30 phút vẫn im lặng): trạng thái NO_SHOW + XÓA lịch để giải phóng slot.
   *  Muốn PV lại thì HR đặt lịch mới (lịch mới về INVITED). */
  async markInterviewNoShow(submissionId: string, actorId: string, reason?: string) {
    const cur = (await this.repo.listCandidates().catch(() => []))
      .find((c: any) => c.submission_id === submissionId) as any;
    if (!cur) throw new Error('CANDIDATE_NOT_FOUND');
    if (!['INVITED_INTERVIEW', 'CONFIRMED'].includes(String(cur.status || ''))) {
      throw new Error(`Chỉ đánh vắng được lịch đang chờ/đã xác nhận (hiện: ${cur.status})!`);
    }
    const slot = `${cur.interview_time_slot || ''} ${String(cur.interview_date || '').slice(0, 10)}`.trim();
    const updated = await this.repo.updateCandidate(submissionId, {
      status: 'NO_SHOW',
      interview_date: undefined,
      interview_time_slot: undefined,
      interviewer_id: undefined,
      no_show_at: new Date().toISOString(),
    } as any);
    await this.repo.recordAuditLog({
      log_id: `LOG_${Date.now()}`,
      actor_id: actorId,
      actor_role: actorId === 'SYSTEM' ? 'SYSTEM' : 'HR',
      action: 'INTERVIEW_NO_SHOW',
      target_entity: 'UNG_VIEN',
      target_id: submissionId,
      details: `${(updated as any).full_name || submissionId} vắng PV ${slot}${reason ? ` — ${reason}` : ''}; đã giải phóng slot, cần đặt lịch mới nếu PV lại`,
    }).catch(() => null);
    return updated;
  }

  /** Ứng viên bấm "Từ chối" qua link RSVP: BẮT BUỘC lý do (1-500 ký tự).
   *  - Có đề xuất ngày + khung giờ mới -> RESCHEDULE_PROPOSED (tab "Đề xuất lịch mới").
   *  - Không đề xuất -> DECLINED (tab "Vắng phỏng vấn").
   *  Cả hai đều XÓA lịch cũ để giải phóng slot. */
  async declineInterview(
    submissionId: string,
    reason: string,
    proposal?: { date?: string; time?: string; note?: string }
  ) {
    const all = (await this.repo.listCandidates().catch(() => [])) as any[];
    const cur = all.find((c: any) => c.submission_id === submissionId) as any;
    if (!cur) throw new Error('CANDIDATE_NOT_FOUND');
    if (!['INVITED_INTERVIEW', 'CONFIRMED', 'RESCHEDULE_PROPOSED'].includes(String(cur.status || ''))) {
      throw new Error('Lịch này không còn hiệu lực để từ chối! Liên hệ HR đặt lịch mới.');
    }
    const clean = String(reason || '').trim().slice(0, 500);
    if (!clean) throw new Error('Vui lòng nhập lý do từ chối (bắt buộc để HR nắm được và xếp lại lịch).');

    const wantedDate = String(proposal?.date || '').trim().slice(0, 10);
    const wantedTime = String(proposal?.time || '').trim().slice(0, 5);
    const note = String(proposal?.note || '').trim().slice(0, 500);
    const wantsProposal = !!(wantedDate || wantedTime);
    if (wantsProposal) {
      const check = validateProposalSlot(wantedDate, wantedTime, all, submissionId);
      if (!check.ok) throw new Error(check.error);
    }

    const patch: any = {
      status: wantsProposal ? 'RESCHEDULE_PROPOSED' : 'DECLINED',
      interview_date: undefined,
      interview_time_slot: undefined,
      interviewer_id: undefined,
      interview_decline_reason: clean,
      interview_reminder_at: undefined,
      interview_reminder_count: undefined,
      interview_reminder_key: undefined,
      declined_at: new Date().toISOString(),
    };
    if (wantsProposal) {
      patch.interview_proposed_date = wantedDate;
      patch.interview_proposed_time_slot = wantedTime;
      patch.interview_proposed_note = note || undefined;
      patch.interview_proposed_at = new Date().toISOString();
    } else {
      patch.interview_proposed_date = undefined;
      patch.interview_proposed_time_slot = undefined;
      patch.interview_proposed_note = undefined;
      patch.interview_proposed_at = undefined;
    }
    const updated = await this.repo.updateCandidate(submissionId, patch as any);
    await this.repo.recordAuditLog({
      log_id: `LOG_${Date.now()}`,
      actor_id: 'CANDIDATE',
      actor_role: 'SYSTEM',
      action: wantsProposal ? 'INTERVIEW_RESCHEDULE_PROPOSED' : 'INTERVIEW_DECLINED',
      target_entity: 'UNG_VIEN',
      target_id: submissionId,
      details: `${(updated as any).full_name || submissionId} TỪ CHỐI tham gia PV qua link xác nhận; lý do: ${clean}${wantsProposal ? `; ĐỀ XUẤT lịch mới ${wantedTime} ngày ${wantedDate}${note ? ` (ghi chú: ${note})` : ''}` : ''}; slot cũ đã giải phóng`,
    }).catch(() => null);
    return updated;
  }

  /** HR chốt lịch theo đề xuất của ứng viên: ghi lịch PV mới + chuyển về
   *  INVITED_INTERVIEW để chờ ứng viên xác nhận lại (và hệ thống tự nhắc Zalo
   *  trước giờ hẹn 30 phút). Có thể truyền ngày/giờ khác đề xuất nếu HR muốn. */
  async approveProposedSchedule(
    submissionId: string,
    actorId: string,
    override?: { date?: string; time?: string }
  ) {
    const all = (await this.repo.listCandidates().catch(() => [])) as any[];
    const cur = all.find((c: any) => c.submission_id === submissionId) as any;
    if (!cur) throw new Error('CANDIDATE_NOT_FOUND');
    if (String(cur.status || '') !== 'RESCHEDULE_PROPOSED') {
      throw new Error('Ứng viên không ở trạng thái "Đề xuất lịch mới" — không cần chốt đề xuất.');
    }
    const date = String(override?.date || cur.interview_proposed_date || '').trim().slice(0, 10);
    const time = String(override?.time || cur.interview_proposed_time_slot || '').trim().slice(0, 5);
    if (!date || !time) throw new Error('Ứng viên chưa đề xuất ngày/giờ — vui lòng đặt lịch thủ công.');
    const check = validateProposalSlot(date, time, all, submissionId);
    if (!check.ok) throw new Error(check.error);
    const updated = await this.repo.updateCandidate(submissionId, {
      status: 'INVITED_INTERVIEW',
      interview_date: date,
      interview_time_slot: time,
      interviewer_id: undefined,
      interview_reminder_at: undefined,
      interview_reminder_count: undefined,
      interview_reminder_key: undefined,
      // Chốt lịch mới theo đề xuất -> thư mời cũ không còn giá trị; chờ HR gửi
      // lại thư mời/link xác nhận cho lịch này.
      zalo_invite_status: undefined,
      zalo_invite_at: undefined,
      zalo_invite_error: undefined,
      // Đã chốt theo đề xuất -> xóa đề xuất để không hiển thị lại như đang chờ.
      interview_proposed_date: undefined,
      interview_proposed_time_slot: undefined,
      interview_proposed_note: undefined,
      interview_proposed_at: undefined,
    } as any);
    await this.repo.recordAuditLog({
      log_id: `LOG_${Date.now()}`,
      actor_id: actorId,
      actor_role: 'HR',
      action: 'INTERVIEW_PROPOSAL_APPROVED',
      target_entity: 'UNG_VIEN',
      target_id: submissionId,
      details: `HR chốt lịch PV mới ${time} ngày ${date} theo đề xuất của ${(updated as any).full_name || submissionId}${(cur as any).interview_proposed_note ? ` — ghi chú UV: ${(cur as any).interview_proposed_note}` : ''}`,
    }).catch(() => null);
    return updated;
  }

  /** Đưa ứng viên vào DANH SÁCH ĐEN (vi phạm quy chế / gian dối / xác nhận mà
   *  không đến PV): xóa lịch + đề xuất, giữ lý do để HR tra cứu. */
  async blacklistCandidate(submissionId: string, actorId: string, reason?: string) {
    const cur = (await this.repo.listCandidates().catch(() => []))
      .find((c: any) => c.submission_id === submissionId) as any;
    if (!cur) throw new Error('CANDIDATE_NOT_FOUND');
    if (cur.status === 'ACCEPTED') throw new Error('Ứng viên đã duyệt thử việc — không thể đưa vào danh sách đen!');
    const clean = String(reason || '').trim().slice(0, 500);
    const updated = await this.repo.updateCandidate(submissionId, {
      status: 'BLACKLIST',
      interview_date: undefined,
      interview_time_slot: undefined,
      interviewer_id: undefined,
      interview_reminder_at: undefined,
      interview_reminder_count: undefined,
      interview_reminder_key: undefined,
      interview_proposed_date: undefined,
      interview_proposed_time_slot: undefined,
      interview_proposed_note: undefined,
      interview_proposed_at: undefined,
      blacklist_reason: clean || 'Không đến phỏng vấn theo lịch đã xác nhận (vi phạm quy chế tuyển dụng).',
      blacklist_at: new Date().toISOString(),
    } as any);
    await this.repo.recordAuditLog({
      log_id: `LOG_${Date.now()}`,
      actor_id: actorId,
      actor_role: actorId === 'SYSTEM' ? 'SYSTEM' : 'HR',
      action: 'CANDIDATE_BLACKLISTED',
      target_entity: 'UNG_VIEN',
      target_id: submissionId,
      details: `${(updated as any).full_name || submissionId} vào DANH SÁCH ĐEN${clean ? ` — lý do: ${clean}` : ''}`,
    }).catch(() => null);
    return updated;
  }

  /** Bỏ ứng viên khỏi danh sách đen (HR xử lý nhầm) -> về chưa xếp lịch. */
  async restoreFromBlacklist(submissionId: string, actorId: string) {
    const cur = (await this.repo.listCandidates().catch(() => []))
      .find((c: any) => c.submission_id === submissionId) as any;
    if (!cur) throw new Error('CANDIDATE_NOT_FOUND');
    if (String(cur.status || '') !== 'BLACKLIST') throw new Error('Ứng viên này không nằm trong danh sách đen!');
    const updated = await this.repo.updateCandidate(submissionId, {
      status: 'NEW',
      blacklist_reason: undefined,
      blacklist_at: undefined,
    } as any);
    await this.repo.recordAuditLog({
      log_id: `LOG_${Date.now()}`,
      actor_id: actorId,
      actor_role: 'HR',
      action: 'CANDIDATE_RESTORED_FROM_BLACKLIST',
      target_entity: 'UNG_VIEN',
      target_id: submissionId,
      details: `Bỏ ${(updated as any).full_name || submissionId} khỏi DANH SÁCH ĐEN, đưa về chưa xếp lịch`,
    }).catch(() => null);
    return updated;
  }

  /** Ứng viên bấm "Xin dời lịch" qua link RSVP (link cũ): trạng thái RESCHEDULE_REQUESTED +
   *  XÓA lịch cũ để giải phóng slot, HR đặt lịch mới cho bạn. */
  async requestInterviewReschedule(submissionId: string) {
    const cur = (await this.repo.listCandidates().catch(() => []))
      .find((c: any) => c.submission_id === submissionId) as any;
    if (!cur) throw new Error('CANDIDATE_NOT_FOUND');
    if (!['INVITED_INTERVIEW', 'CONFIRMED'].includes(String(cur.status || ''))) {
      throw new Error('Lịch này không còn hiệu lực để xin dời! Liên hệ HR đặt lịch mới.');
    }
    const updated = await this.repo.updateCandidate(submissionId, {
      status: 'RESCHEDULE_REQUESTED',
      interview_date: undefined,
      interview_time_slot: undefined,
      interviewer_id: undefined,
    } as any);
    await this.repo.recordAuditLog({
      log_id: `LOG_${Date.now()}`,
      actor_id: 'CANDIDATE',
      actor_role: 'SYSTEM',
      action: 'INTERVIEW_RESCHEDULE_REQUESTED',
      target_entity: 'UNG_VIEN',
      target_id: submissionId,
      details: `${(updated as any).full_name || submissionId} xin dời lịch PV qua link xác nhận; chờ HR đặt lịch mới`,
    }).catch(() => null);
    return updated;
  }

  /** Link RSVP cho ứng viên bấm xác nhận/dời lịch (không cần đăng nhập):
   *  JWT ký theo submission_id, hết hạn 7 ngày. Giả mạo = verify rớt. */
  buildRsvpToken(submissionId: string): string {
    return jwt.sign({ typ: 'interview-rsvp', sid: submissionId }, getJwtSecret(), {
      expiresIn: '7d',
    } as any);
  }

  verifyRsvpToken(token: string): string {
    try {
      const d: any = jwt.verify(String(token || ''), getJwtSecret());
      if (!d || d.typ !== 'interview-rsvp' || !d.sid) throw new Error('BAD_TOKEN');
      return String(d.sid);
    } catch {
      throw new Error('RSVP_LINK_INVALID: Link xác nhận hết hạn hoặc không hợp lệ! Liên hệ HR gửi lại thư mời.');
    }
  }

  /** Đánh LOẠI: trạng thái REJECTED + xóa lịch PV + xóa thư mời Zalo (ẩn khỏi 2 danh sách). */
  async rejectCandidate(submissionId: string, actorId: string, reason?: string) {
    const updated = await this.repo.updateCandidate(submissionId, {
      status: 'REJECTED',
      interview_date: undefined,
      interview_time_slot: undefined,
      interviewer_id: undefined,
      zalo_invite_status: undefined,
      zalo_uid: undefined,
      zalo_invite_at: undefined,
      zalo_invite_error: undefined,
    } as any);
    await this.repo.recordAuditLog({
      log_id: `LOG_${Date.now()}`,
      actor_id: actorId,
      actor_role: 'HR',
      action: 'CANDIDATE_REJECTED',
      target_entity: 'UNG_VIEN',
      target_id: submissionId,
      details: `Rejected ${(updated as any).full_name || submissionId}${reason ? ` — ${reason}` : ''}; interview schedule cleared`,
    }).catch(() => null);
    return updated;
  }

  /** Chấm điểm rubric PV (server tự tính từ đáp án; có LOẠI thẳng -> REJECTED luôn). */
  async scoreCandidate(
    submissionId: string,
    rubricId: string,
    answers: Record<string, number | number[]>,
    actorId: string
  ) {
    const { computeRubricScore } = await import('./interview-rubric.service.js');
    const scored = computeRubricScore(rubricId, answers || {});
    const detail = JSON.stringify({ ...scored, answers: answers || {}, scoredBy: actorId, scoredAt: new Date().toISOString() });
    if (scored.hasLoai) {
      await this.repo.updateCandidate(submissionId, {
        interview_score: scored.total,
        interview_rubric: rubricId,
        interview_score_detail: detail,
      } as any);
      const rejected = await this.rejectCandidate(
        submissionId,
        actorId,
        `Rubric ${rubricId}: dính đáp án LOẠI (${scored.loaiQuestions.slice(0, 2).join('; ')})`
      );
      return { total: scored.total, passed: false, verdict: scored.verdict, autoRejected: true, candidate: rejected };
    }
    const cur = (await this.repo.listCandidates().catch(() => []))
      .find((c: any) => c.submission_id === submissionId) as any;
    // PV xong thì gỡ lịch khỏi danh sách "Đã Lên Lịch" (giữ nguyên điểm đã chấm):
    // lịch cũ để lại khiến tab vẫn đếm ngược + cho vào Meet dù đã xong.
    const doneSlot = `${(cur as any)?.interview_time_slot || ''} ${String((cur as any)?.interview_date || '').slice(0, 10)}`.trim();
    const updated = await this.repo.updateCandidate(submissionId, {
      interview_score: scored.total,
      interview_rubric: rubricId,
      interview_score_detail: detail,
      // Chấm xong -> chờ HR duyệt thử việc (nút Chấm điểm ẩn đi, không chấm lại).
      ...(cur && cur.status !== 'ACCEPTED' ? { status: 'SCORED' } : {}),
      interview_date: undefined,
      interview_time_slot: undefined,
      interviewer_id: undefined,
    } as any);
    await this.repo.recordAuditLog({
      log_id: `LOG_${Date.now()}`,
      actor_id: actorId,
      actor_role: 'HR',
      action: 'CANDIDATE_SCORED',
      target_entity: 'UNG_VIEN',
      target_id: submissionId,
      details: `Rubric ${rubricId}: ${scored.total}/${scored.max} (${scored.verdict})${doneSlot ? `; lịch PV ${doneSlot} đã xong và được gỡ` : ''}`,
    }).catch(() => null);
    return { total: scored.total, passed: scored.passed, verdict: scored.verdict, autoRejected: false, candidate: updated };
  }

  /** Duyệt thử việc: yêu cầu rubric PASS (≥12, không LOẠI) -> tạo NV thử việc + PIN, ACCEPTED. */
  async approveCandidate(submissionId: string, actorId: string) {
    const cand = (await this.repo.listCandidates().catch(() => []))
      .find((c: any) => c.submission_id === submissionId) as any;
    if (!cand) throw new Error('CANDIDATE_NOT_FOUND');
    if (cand.status === 'ACCEPTED') throw new Error('Ứng viên này đã được duyệt thử việc rồi!');
    if (cand.status === 'REJECTED') throw new Error('Ứng viên đã bị LOẠI! Khôi phục trước khi duyệt.');
    // Chặn duyệt khi đăng ký từ 2 ca / 2 chi nhánh trở lên: HR cập nhật lại 1 giá trị trước.
    const shiftParts = splitMultiValue(cand.registered_shift);
    if (shiftParts.length >= 2) {
      throw new Error(`⛔ ${cand.full_name} đăng ký ${shiftParts.length} ca (${shiftParts.join(' + ')})! HR bấm "Cập nhật TT" cập nhật lại đúng 1 ca làm việc rồi mới được duyệt chính thức!`);
    }
    const branchParts = splitMultiValue(cand.preferred_branch_id).length >= 2
      ? splitMultiValue(cand.preferred_branch_id)
      : splitMultiValue(cand.branch_name);
    if (branchParts.length >= 2) {
      throw new Error(`⛔ ${cand.full_name} đăng ký ${branchParts.length} chi nhánh (${branchParts.join(' + ')})! HR bấm "Cập nhật TT" cập nhật lại đúng 1 chi nhánh rồi mới được duyệt chính thức!`);
    }
    // Tính lại điểm từ đáp án đã lưu (logic khóa chéo / ngưỡng hiện hành).
    const { computeRubricScore, parseScoreDetail } = await import('./interview-rubric.service.js');
    const saved = parseScoreDetail((cand as any).interview_score_detail);
    let detail = saved;
    if (saved?.rubricId && saved.answers) {
      try {
        detail = { ...computeRubricScore(saved.rubricId, saved.answers), answers: saved.answers };
      } catch {
        detail = saved;
      }
    }
    if (!detail || detail.total < Math.min(12, detail.achievableMax ?? 12) || detail.hasLoai) {
      throw new Error(
        !detail
          ? 'Ứng viên chưa được chấm điểm rubric! HR chấm điểm trước (tab Lịch PV → Chấm điểm).'
          : `Chưa đạt TIÊU CHÍ (đang ${detail.total}/${detail.achievableMax ?? detail.max}${detail.hasLoai ? ', dính đáp án LOẠI' : ''})! Cần PASS từ 12 điểm và không có đáp án LOẠI mới được duyệt thử việc.`
      );
    }
    const branchId = (cand.preferred_branch_id || 'CN130').trim() || 'CN130';
    const genderRaw = String(cand.gender || '').trim().toLowerCase();
    // Map ca đăng ký (1 ca duy nhất) -> ca cố định để BOT tự xếp lịch thử việc.
    const shiftText = String(cand.registered_shift || '').toLowerCase();
    const defaultShiftCode = /sáng|morning|ca\s*1/.test(shiftText) ? 'CA_1' as const
      : /chiều|chieu|afternoon|ca\s*2/.test(shiftText) ? 'CA_2' as const
      : /tối|toi|evening|night|ca\s*3/.test(shiftText) ? 'CA_3' as const
      : undefined;
    const created: any = await this.createEmployee({
      fullName: cand.full_name,
      phone: cand.phone_normalized || cand.phone,
      branchId,
      employmentStatus: 'PROBATION',
      gender: genderRaw.startsWith('nữ') || genderRaw === 'nu' ? 'NU' : 'NAM',
      group: 'STORE',
      ...(defaultShiftCode ? { defaultShiftCode } : {}),
      actorId,
    });
    const emp = created?.result || created;
    // Lịch thử việc 12 ngày để hiển thị cho HR + NV mới.
    const startDate = normSheetDate((emp as any).start_date) || new Date().toISOString().slice(0, 10);
    const endDate = new Date(`${startDate}T00:00:00Z`);
    endDate.setUTCDate(endDate.getUTCDate() + 11);
    const probation = {
      startDate,
      endDate: endDate.toISOString().slice(0, 10),
      days: 12,
      branchId,
      shiftCode: defaultShiftCode || null,
      shiftLabel: String(cand.registered_shift || ''),
    };
    const updated = await this.repo.updateCandidate(submissionId, {
      status: 'ACCEPTED',
    } as any);
    await this.repo.recordAuditLog({
      log_id: `LOG_${Date.now()}`,
      actor_id: actorId,
      actor_role: 'HR',
      action: 'CANDIDATE_APPROVED',
      target_entity: 'UNG_VIEN',
      target_id: submissionId,
      details: `Approved ${(cand as any).full_name} (rubric ${detail.total}/13) -> employee ${(emp as any).employee_code}`,
    }).catch(() => null);
    // Kèm tài khoản + PIN khởi tạo để HR trao cho NV mới.
    let account: any = null;
    try {
      const accs = await this.repo.findAccountByPhone(canonicalPhone(cand.phone_normalized || cand.phone));
      const found = accs.find(a => a.employee_id === (emp as any).employee_id) || accs[0];
      if (found) {
        const { pin_hash: _omit, ...rest } = found as any;
        account = rest;
      }
    } catch { /* UI tự tải lại */ }
    return { employee: emp, account, candidate: updated, probation };
  }
}
