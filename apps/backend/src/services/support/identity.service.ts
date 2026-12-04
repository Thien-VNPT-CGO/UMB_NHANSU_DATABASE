/**
 * Xác minh danh tính người báo lỗi qua Telegram.
 *
 * - Nhân viên: phải cung cấp Mã NV + SĐT đã đăng ký (khớp 9 số cuối).
 *   Bot chỉ gắn ticket với đúng nhân viên đó, không mở dữ liệu người khác.
 * - Admin / HR / Kế toán / Giám đốc: chọn đúng chức vụ để bot định tuyến
 *   ticket về đúng nhóm xử lý. Nếu cấu hình mã truy cập thì phải nhập thêm.
 */

export type PrivilegedRole = 'ADMIN' | 'HR' | 'FINANCE' | 'DIRECTOR';

export interface RoleOption {
  role: PrivilegedRole;
  label: string;
  aliases: string[];
}

export const ROLE_OPTIONS: RoleOption[] = [
  { role: 'ADMIN', label: 'Admin (Quản trị hệ thống)', aliases: ['admin', 'quản trị', 'quan tri', 'quản trị viên', 'system admin'] },
  { role: 'HR', label: 'HR (Nhân sự)', aliases: ['hr', 'nhân sự', 'nhan su', 'human resource'] },
  { role: 'FINANCE', label: 'Kế toán', aliases: ['kế toán', 'ke toan', 'finance', 'accountant', 'kế toán trưởng'] },
  { role: 'DIRECTOR', label: 'Giám đốc', aliases: ['giám đốc', 'giam doc', 'director', 'gđ', 'gd', 'tổng giám đốc'] },
];

export function roleLabel(role: string): string {
  const found = ROLE_OPTIONS.find(item => item.role === String(role || '').toUpperCase());
  return found ? found.label : String(role || 'Nhân viên');
}

export function isPrivilegedRole(role: string): role is PrivilegedRole {
  return ROLE_OPTIONS.some(item => item.role === String(role || '').toUpperCase());
}

export function roleFromLabel(label: string): PrivilegedRole | null {
  const needle = String(label || '').trim().toLowerCase();
  if (!needle) return null;
  for (const option of ROLE_OPTIONS) {
    if (option.label.toLowerCase() === needle) return option.role;
    if (option.aliases.some(alias => alias === needle)) return option.role;
  }
  for (const option of ROLE_OPTIONS) {
    if (option.aliases.some(alias => needle.includes(alias))) return option.role;
  }
  return null;
}

/** Chuẩn hóa mã nhân viên: bỏ khoảng trắng, viết hoa, chấp nhận thiếu tiền tố UBM_. */
export function normalizeEmployeeCode(value: unknown): string {
  const raw = String(value ?? '').trim().toUpperCase().replace(/\s+/g, '');
  if (!raw) return '';
  if (/^\d{1,8}$/.test(raw)) return `UBM_NV${raw.padStart(6, '0')}`;
  if (/^NV\d{1,8}$/.test(raw)) return `UBM_NV${raw.slice(2).padStart(6, '0')}`;
  if (/^UBM_NV\d{1,8}$/.test(raw)) return `UBM_NV${raw.replace(/^UBM_NV/, '').padStart(6, '0')}`;
  return raw;
}

export function normalizePhoneDigits(value: unknown): string {
  let digits = String(value ?? '').replace(/\D/g, '');
  if (digits.startsWith('84') && digits.length >= 11) digits = `0${digits.slice(2)}`;
  return digits;
}

/** So khớp SĐT theo 9 số cuối (tránh lệch +84 / 0 ở đầu). */
export function phoneMatches(a: unknown, b: unknown): boolean {
  const left = normalizePhoneDigits(a);
  const right = normalizePhoneDigits(b);
  if (left.length < 9 || right.length < 9) return false;
  return left.slice(-9) === right.slice(-9);
}

export function maskPhone(value: unknown): string {
  const digits = normalizePhoneDigits(value);
  if (digits.length < 6) return '';
  return `${digits.slice(0, 3)}***${digits.slice(-3)}`;
}

export function getEmployeeCodes(employee: any): string[] {
  const values = [
    employee?.employee_code,
    employee?.employee_id,
    employee?.ma_nv,
  ].map(item => normalizeEmployeeCode(item)).filter(Boolean);
  return [...new Set(values)];
}

export interface IdentityResult {
  ok: boolean;
  reason?: string;
  employee?: any;
}

export function verifyEmployeeIdentity(
  employees: any[],
  rawCode: string,
  rawPhone: string,
): IdentityResult {
  const code = normalizeEmployeeCode(rawCode);
  const phone = normalizePhoneDigits(rawPhone);
  if (!code) return { ok: false, reason: 'MISSING_CODE' };
  if (phone.length < 9) return { ok: false, reason: 'INVALID_PHONE' };

  const list = Array.isArray(employees) ? employees : [];
  const byCode = list.filter(employee => getEmployeeCodes(employee).includes(code));
  if (byCode.length === 0) {
    return { ok: false, reason: 'EMPLOYEE_NOT_FOUND' };
  }
  const matched = byCode.find(employee => phoneMatches(employee?.phone_normalized || employee?.phone, phone));
  if (!matched) {
    return { ok: false, reason: 'PHONE_MISMATCH' };
  }
  if (String(matched?.employment_status || '').toUpperCase() === 'TERMINATED') {
    return { ok: false, reason: 'EMPLOYEE_TERMINATED' };
  }
  return { ok: true, employee: matched };
}

/**
 * PIN nội bộ cố định theo chức vụ.
 * Có thể ghi đè bằng biến môi trường SUPPORT_ACCESS_CODE_<ROLE> khi cần đổi gấp
 * mà không phải build lại code.
 */
export const DEFAULT_PRIVILEGED_PINS: Record<PrivilegedRole, string> = {
  ADMIN: '999999',
  HR: '393939',
  FINANCE: '686868',
  DIRECTOR: '898989',
};

/** PIN theo chức vụ: env riêng > PIN mặc định > mã truy cập chung (legacy). */
export function getPrivilegedAccessCode(role: PrivilegedRole): string {
  const normalized = String(role || '').toUpperCase() as PrivilegedRole;
  const specific = String(process.env[`SUPPORT_ACCESS_CODE_${normalized}`] || '').trim();
  if (specific) return specific;
  const fixed = DEFAULT_PRIVILEGED_PINS[normalized];
  if (fixed) return fixed;
  return String(process.env.SUPPORT_PRIVILEGED_ACCESS_CODE || '').trim();
}

export function verifyPrivilegedRole(
  rawRole: string,
  accessCode: string,
): { ok: boolean; role?: PrivilegedRole; reason?: string } {
  const role = roleFromLabel(rawRole);
  if (!role) return { ok: false, reason: 'INVALID_ROLE' };
  const expected = getPrivilegedAccessCode(role);
  if (expected && String(accessCode || '').trim() !== expected) {
    return { ok: false, reason: 'INVALID_ACCESS_CODE' };
  }
  return { ok: true, role };
}

/**
 * Duyệt phiếu từ Telegram: người dùng chỉ nhập PIN, không chọn trước chức vụ.
 * Thử lần lượt PIN của 4 chức vụ và trả về chức vụ khớp (PIN riêng của từng
 * chức vụ đang là duy nhất nên xác định đúng người duyệt).
 */
export function verifyAnyPrivilegedPin(
  accessCode: string,
): { ok: boolean; role?: PrivilegedRole; reason?: string } {
  const pin = String(accessCode || '').trim();
  if (!pin) return { ok: false, reason: 'MISSING_ACCESS_CODE' };
  for (const option of ROLE_OPTIONS) {
    const expected = getPrivilegedAccessCode(option.role);
    if (expected && pin === expected) {
      return { ok: true, role: option.role };
    }
  }
  return { ok: false, reason: 'INVALID_ACCESS_CODE' };
}
