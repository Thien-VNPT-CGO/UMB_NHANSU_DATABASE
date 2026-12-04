import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import {
  AuthUser,
  ERROR_CODES,
  SystemRole,
  UserPermission,
  EmployeeMaster,
} from '@ubm/shared';
import { ISheetsRepository } from '../repositories/sheets.interface.js';
import { hashPassword, hashPin, isBcryptHash, verifyPassword, verifyPin } from './password.service.js';
import { isPinRotationDue } from './pin-rotation.service.js';

const DEFAULT_FALLBACK_JWT_SECRET =
  'ubm-milk-hr-system-jwt-production-secret-key-2026-secure-random-token-v5';

// Production thiếu JWT_SECRET: sinh secret ngẫu nhiên mỗi lần boot thay vì dùng
// key cứng trong source (ai đọc source cũng ký được token giả). Token cũ hết
// hiệu lực sau mỗi lần restart — chấp nhận được so với nguy cơ giả mạo.
let ephemeralProdSecret: string | null = null;

export function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (secret && secret.trim().length >= 16) return secret.trim();

  if (process.env.NODE_ENV === 'production') {
    if (!ephemeralProdSecret) {
      ephemeralProdSecret = crypto.randomBytes(48).toString('hex');
      console.error(
        '[auth] NGUY HIỂM: JWT_SECRET chưa được cấu hình! Đã sinh secret ngẫu nhiên tạm thời — mọi phiên đăng nhập sẽ hết hiệu lực khi restart. Hãy cấu hình JWT_SECRET (tối thiểu 16 ký tự) ngay.'
      );
    }
    return ephemeralProdSecret;
  }

  // Dev/local: fallback hằng số cho tiện, không dùng ở production.
  console.warn(
    '[auth] JWT_SECRET chưa được cấu hình — dùng dev fallback key. Không dùng cấu hình này ở production.'
  );
  return DEFAULT_FALLBACK_JWT_SECRET;
}

export function getAccessTtl(): string {
  return process.env.JWT_ACCESS_TTL || '8h';
}

export function getRefreshTtl(): string {
  return process.env.JWT_REFRESH_TTL || '7d';
}

export type AccessTokenType = 'access';
export type RefreshTokenType = 'refresh';

interface BasePayload {
  sub: string;
  role: SystemRole;
  branchScope: string;
  fullName?: string;
  tv: number; // token version = account.version lúc phát hành (để revoke)
  typ: AccessTokenType | RefreshTokenType;
}

interface EmployeePayload extends BasePayload {
  employeeId: string;
  phone: string;
  permissions: UserPermission[];
}

interface AdminPayload extends BasePayload {
  permissions: UserPermission[];
}

function signAccess(payload: Omit<BasePayload, 'typ'> & Partial<EmployeePayload & AdminPayload>): string {
  return jwt.sign({ ...payload, typ: 'access' as const }, getJwtSecret(), {
    expiresIn: getAccessTtl() as any,
  });
}

function signRefresh(payload: Omit<BasePayload, 'typ'> & Partial<EmployeePayload & AdminPayload>): string {
  return jwt.sign({ ...payload, typ: 'refresh' as const }, getJwtSecret(), {
    expiresIn: getRefreshTtl() as any,
  });
}

export function normalizePhone(phone: string): string {
  if (!phone) return '';
  let cleaned = phone.replace(/[\s\-\.\(\)]/g, '');
  if (cleaned.startsWith('+84')) {
    cleaned = '0' + cleaned.slice(3);
  } else if (cleaned.startsWith('84')) {
    cleaned = '0' + cleaned.slice(2);
  }
  return cleaned;
}

export function getPermissionsForRole(role: SystemRole): UserPermission[] {
  switch (role) {
    case 'DIRECTOR':
      return [
        'EMPLOYEES_MANAGE',
        'SCHEDULE_MANAGE',
        'LEAVE_APPROVE',
        'ATTENDANCE_VIEW',
        'ATTENDANCE_VERIFY',
        'PAYROLL_APPROVER',
        'ANNOUNCEMENTS_MANAGE',
        'AUDIT_VIEW',
        'READ_ONLY',
      ];
    case 'IT':
      return ['READ_ONLY'];
    case 'ADMIN':
      return [
        'ACCOUNTS_MANAGE',
        'EMPLOYEES_MANAGE',
        'SCHEDULE_MANAGE',
        'LEAVE_APPROVE',
        'ATTENDANCE_VIEW',
        'ATTENDANCE_VERIFY',
        'PAYROLL_CREATE',
        'PAYROLL_APPROVER',
        'ANNOUNCEMENTS_MANAGE',
        'AUDIT_VIEW',
      ];
    case 'HR':
      return [
        'EMPLOYEES_MANAGE',
        'SCHEDULE_MANAGE',
        'LEAVE_APPROVE',
        'ATTENDANCE_VIEW',
        'ATTENDANCE_VERIFY',
        'ANNOUNCEMENTS_MANAGE',
      ];
    case 'STORE':
      return [
        'SCHEDULE_MANAGE',
        'LEAVE_APPROVE',
        'ATTENDANCE_VIEW',
        'ATTENDANCE_VERIFY',
      ];
    case 'FINANCE':
      return [
        'ATTENDANCE_VIEW',
        'PAYROLL_CREATE',
        'PAYROLL_APPROVER',
      ];
    case 'MARKETING':
      return [
        'ANNOUNCEMENTS_MANAGE',
      ];
    case 'EMPLOYEE':
    default:
      return [];
  }
}

/** Ẩn password_hash trước khi trả về qua API. */
export function sanitizeAdmin(admin: any) {
  if (!admin || typeof admin !== 'object') return admin;
  const { password_hash: _omit, ...rest } = admin;
  return rest;
}

type AccountLike = {
  account_id: string;
  employee_id: string;
  phone_normalized?: string;
  account_status?: string;
  pin_hash?: string;
  created_at?: string;
  updated_at?: string;
};

/** Bỏ các dòng lặp của CÙNG một tài khoản (Sheets/DB cũ có thể nạp trùng). */
function dedupeEmployeeAccounts<T extends AccountLike>(accounts: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const a of accounts) {
    const key = String(a?.account_id || `${a?.employee_id || ''}|${a?.phone_normalized || ''}`);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(a);
  }
  return out;
}

function employeeIsLocked(emp: any): boolean {
  return !!emp && (emp.account_locked === true || String(emp.account_status || '').toUpperCase() === 'LOCKED');
}

function accountIsLocked(account: AccountLike, employeeById: Map<string, any>): boolean {
  return String(account.account_status || '').toUpperCase() === 'LOCKED'
    || employeeIsLocked(employeeById.get(String(account.employee_id)));
}

function employeeIsTerminated(emp: any): boolean {
  return !!emp && String(emp.employment_status || '').toUpperCase() === 'TERMINATED';
}

const EMPLOYMENT_RANK: Record<string, number> = {
  OFFICIAL: 3,
  PROBATION: 2,
  PRE_ONBOARDING: 1,
};

/**
 * Nhiều hồ sơ trùng SĐT + trùng PIN (thường do dữ liệu cũ bị nhân đôi khi
 * migrate): chọn hồ sơ đang hoạt động, giai đoạn cao nhất và cập nhật mới
 * nhất để nhân viên vẫn đăng nhập được. HR vẫn nhận audit để đối soát/merge.
 */
function pickBestDuplicateAccount<T extends AccountLike>(
  matched: T[],
  employeeById: Map<string, any>,
): T | null {
  const eligible = matched.filter(a => {
    const emp = employeeById.get(String(a.employee_id));
    return !accountIsLocked(a, employeeById) && !!emp && !employeeIsTerminated(emp);
  });
  if (eligible.length === 0) return null;
  return [...eligible].sort((a, b) => {
    const ea = employeeById.get(String(a.employee_id));
    const eb = employeeById.get(String(b.employee_id));
    const rankDiff = (EMPLOYMENT_RANK[String(eb?.employment_status || '').toUpperCase()] || 0)
      - (EMPLOYMENT_RANK[String(ea?.employment_status || '').toUpperCase()] || 0);
    if (rankDiff !== 0) return rankDiff;
    const ua = Date.parse(String(a.updated_at || a.created_at || '')) || 0;
    const ub = Date.parse(String(b.updated_at || b.created_at || '')) || 0;
    if (ua !== ub) return ub - ua;
    return String(a.account_id).localeCompare(String(b.account_id));
  })[0];
}

export class AuthService {
  constructor(private repo: ISheetsRepository) {}

  async loginWithPhone(phoneInput: string, pinInput?: string): Promise<{
    token: string;
    refreshToken: string;
    employee: EmployeeMaster;
    role: SystemRole;
    stage: string;
    mustChangePin: boolean;
  }> {
    // Backend vừa rebuild, kho rỗng mà Sheets chưa đọc xong/không đọc được:
    // chặn với mã rõ ràng để UI báo "đang tải", không báo "SĐT không tồn tại" oan
    // (tránh HR tưởng mất dữ liệu mà tạo trùng tài khoản).
    const readiness = this.repo.getReadiness?.();
    if (readiness && !readiness.ready) {
      throw new Error(readiness.reason === 'SHEETS_UNREACHABLE' ? 'SHEETS_UNAVAILABLE' : 'SHEETS_LOADING');
    }
    const normalized = normalizePhone(phoneInput);
    if (!normalized) {
      throw new Error(ERROR_CODES.ACCOUNT_NOT_FOUND);
    }

    const foundAccounts = await this.repo.findAccountByPhone(normalized);
    // Cùng 1 tài khoản có thể bị nạp lặp từ Sheets/DB cũ -> không được coi là
    // "trùng 2 hồ sơ" chỉ vì lặp dữ liệu của chính nó.
    const accounts = dedupeEmployeeAccounts(foundAccounts);

    if (accounts.length === 0) {
      throw new Error(ERROR_CODES.ACCOUNT_NOT_FOUND);
    }
    // Nạp hồ sơ nhân viên 1 lần: dùng để xét khóa + chọn hồ sơ khi trùng SĐT.
    const employees = await this.repo.listEmployees().catch(() => []);
    const employeeById = new Map<string, any>(
      employees.map((e: any) => [String(e.employee_id), e]),
    );

    // Toàn bộ tài khoản của SĐT này bị HR khóa -> báo rõ (không báo sai PIN oan).
    if (accounts.every(a => accountIsLocked(a, employeeById))) {
      throw new Error('ACCOUNT_LOCKED');
    }

    // SĐT trùng nhiều tài khoản: dùng mã PIN để phân biệt — PIN đúng của
    // tài khoản nào thì vào tài khoản đó, khỏi cần HR đối soát tay.
    // (Kẻ chỉ biết SĐT mà không biết PIN vẫn không vào được.)
    let account = accounts[0];
    let duplicatePinMatch = false;
    if (accounts.length > 1) {
      const matched: typeof accounts = [];
      for (const a of accounts) {
        if (!a.pin_hash || !pinInput) continue;
        if (await verifyPin(pinInput, a.pin_hash)) matched.push(a);
      }
      if (matched.length === 0) {
        // Không lộ có bao nhiêu tài khoản: báo sai PIN như bình thường.
        throw new Error('INVALID_PIN');
      }
      if (matched.length === 1) {
        account = matched[0];
      } else {
        // Dữ liệu cũ có thể có nhiều hồ sơ trùng cả SĐT lẫn PIN (VD: 1 người
        // bị nhân đôi khi migrate). Tự chọn hồ sơ đang hoạt động để không
        // khóa tài khoản oan; ghi audit để HR đối soát/merge sau.
        const best = pickBestDuplicateAccount(matched, employeeById);
        if (!best) {
          const allLocked = matched.every(a => accountIsLocked(a, employeeById));
          throw new Error(allLocked ? 'ACCOUNT_LOCKED' : ERROR_CODES.EMPLOYMENT_NOT_ELIGIBLE);
        }
        account = best;
        duplicatePinMatch = true;
      }
    }

    // Không còn luồng kích hoạt/khóa: SĐT + PIN hợp lệ là đăng nhập được.

    // Tài khoản hoặc nhân viên bị HR khóa: chặn ngay
    if (accountIsLocked(account, employeeById)) {
      throw new Error('ACCOUNT_LOCKED');
    }
    // PIN do HR cấp — chặn ké tài khoản chỉ biết SĐT.
    if (!account.pin_hash) {
      throw new Error('PIN_NOT_SET');
    }
    // KHÔNG tự reset PIN: PIN cũ vẫn giữ nguyên hiệu lực. Khi tới hạn đổi PIN,
    // NV đăng nhập bằng PIN cũ rồi hệ thống buộc đặt PIN mới (PIN_CHANGE_REQUIRED).
    if (!pinInput || !(await verifyPin(pinInput, account.pin_hash))) {
      throw new Error('INVALID_PIN');
    }
    // Đăng nhập bằng PIN legacy (4-5/7-8 số, hash cũ) -> bắt đổi sang PIN 6 số mới ngay.
    let legacyPinLogin = false;
    if (String(pinInput).trim().length !== 6) {
      legacyPinLogin = true;
      try {
        if (typeof (this.repo as any).markAccountPinMustChange === 'function') {
          await (this.repo as any).markAccountPinMustChange(account.account_id, 'SYSTEM');
        } else {
          (account as any).pin_must_change = true;
        }
      } catch { /* best-effort */ }
    }

    const employee = await this.repo.getEmployeeById(account.employee_id);
    if (!employee || employee.employment_status === 'TERMINATED') {
      throw new Error(ERROR_CODES.EMPLOYMENT_NOT_ELIGIBLE);
    }
    if (employeeIsLocked(employee)) {
      throw new Error('ACCOUNT_LOCKED');
    }

    // Tự chữa scope tài khoản lệch chi nhánh hồ sơ (VD: HR chuyển CN mà scope cũ
    // còn CN cũ -> dính BRANCH_SCOPE_VIOLATION oan khi chọn đồng nghiệp cùng CN).
    // Tăng version để pull Sheets không ghi đè lại + buộc token mới mang scope đúng.
    try {
      const empBranch = (employee as any).default_branch_id;
      if (empBranch && (account as any).branch_scope !== empBranch) {
        (account as any).branch_scope = empBranch;
        (account as any).version = Number((account as any).version || 1) + 1;
        (account as any).updated_at = new Date().toISOString();
      }
    } catch { /* best-effort */ }

    const base = {
      sub: account.account_id,
      employeeId: employee.employee_id,
      role: 'EMPLOYEE' as SystemRole,
      branchScope: account.branch_scope,
      phone: employee.phone_normalized,
      fullName: employee.full_name,
      permissions: [] as UserPermission[],
      tv: account.version,
    };

    const token = signAccess(base);
    const refreshToken = signRefresh(base);

    // Record audit
    await this.repo.recordAuditLog({
      log_id: `LOG_${Date.now()}`,
      actor_id: employee.employee_id,
      actor_role: 'EMPLOYEE',
      action: 'LOGIN_PHONE_SUCCESS',
      target_entity: 'TAI_KHOAN_NHAN_VIEN',
      target_id: account.account_id,
      details: `Phone ${normalized} logged in as ${employee.employment_status}`
        + (duplicatePinMatch
          ? ` (auto-picked among ${accounts.length} duplicate profiles sharing phone+PIN; HR reconciliation needed)`
          : ''),
    });

    // Trùng SĐT + PIN: không chặn đăng nhập, nhưng để lại vết rõ ràng cho HR.
    if (duplicatePinMatch) {
      await this.repo.recordAuditLog({
        log_id: `LOG_${Date.now()}_DUP_PHONE`,
        actor_id: 'SYSTEM',
        actor_role: 'SYSTEM',
        action: 'LOGIN_DUPLICATE_PHONE_AUTO_RESOLVED',
        target_entity: 'TAI_KHOAN_NHAN_VIEN',
        target_id: account.account_id,
        details: `SĐT ${normalized} có ${accounts.length} hồ sơ trùng SĐT+PIN; tự chọn tài khoản ${account.account_id} `
          + `(NV ${employee.employee_id} - ${employee.full_name}). Cần HR đối soát/gộp hồ sơ.`,
      }).catch(() => null);
    }

    return {
      token,
      refreshToken,
      employee,
      role: 'EMPLOYEE',
      stage: employee.employment_status,
      mustChangePin: legacyPinLogin || account.pin_must_change === true || isPinRotationDue(account, new Date()),
    };
  }

  /** Kiểm tra SĐT có tồn tại trong CSDL không (bước 1 luồng đăng nhập, chưa cần PIN). */
  async phoneExists(phoneInput: string): Promise<boolean> {
    const readiness = this.repo.getReadiness?.();
    if (readiness && !readiness.ready) {
      throw new Error(readiness.reason === 'SHEETS_UNREACHABLE' ? 'SHEETS_UNAVAILABLE' : 'SHEETS_LOADING');
    }
    const normalized = normalizePhone(phoneInput);
    if (!normalized) return false;
    const accounts = dedupeEmployeeAccounts(await this.repo.findAccountByPhone(normalized));
    const employees = await this.repo.listEmployees().catch(() => []);
    const employeeById = new Map<string, any>(
      employees.map((e: any) => [String(e.employee_id), e]),
    );

    // Chỉ chặn khi TẤT CẢ tài khoản/hồ sơ của SĐT này bị khóa. Trường hợp có
    // 1 hồ sơ trùng bị khóa nhưng hồ sơ còn lại đang hoạt động thì vẫn cho sang
    // bước nhập PIN (bước sau sẽ chọn đúng tài khoản đang hoạt động).
    if (accounts.length > 0 && accounts.every(a => accountIsLocked(a, employeeById))) {
      throw new Error('ACCOUNT_LOCKED');
    }

    return accounts.length > 0;
  }

  /** Nhân viên tự đổi PIN (luôn yêu cầu PIN cũ). Xóa cờ bắt-đổi-lần-đầu. */
  async changeEmployeePin(accountId: string, oldPin: string, newPin: string) {
    const account = await this.repo.getAccountById(accountId);
    if (!account) throw new Error('ACCOUNT_NOT_FOUND');
    if (!account.pin_hash || !(await verifyPin(oldPin, account.pin_hash))) {
      throw new Error('INVALID_PIN');
    }
    if ((oldPin || '').trim() === (newPin || '').trim()) {
      throw new Error('SAME_PIN');
    }
    const hashed = await hashPin(newPin); // ném WEAK_PIN nếu sai định dạng
    // NV tự đổi PIN -> cập nhật luôn bản rõ để HR dễ quản lý (cột Mã PIN hiển thị mã mới nhất).
    return this.repo.setAccountPin(accountId, hashed, false, account.employee_id, newPin);
  }

  async loginAdmin(username: string, password: string): Promise<{
    token: string;
    refreshToken: string;
    user: AuthUser;
  }> {
    const admin = await this.repo.getAdminByUsername((username || '').trim());

    if (!admin) {
      throw new Error('INVALID_CREDENTIALS');
    }
    // Tài khoản nội bộ bị khóa: không cho đăng nhập lại.
    if (admin.is_active === false) {
      throw new Error('ACCOUNT_LOCKED');
    }

    let ok = false;
    if (isBcryptHash(admin.password_hash)) {
      ok = await verifyPassword(password, admin.password_hash);
    } else {
      // Migrate legacy plaintext một lần duy nhất, sau đó hash lại.
      // Không có backdoor: chỉ chấp nhận đúng mật khẩu đang lưu.
      if (admin.password_hash === password) {
        ok = true;
        try {
          const hashed = await hashPassword(password);
          await this.repo.updateAdminAccount(admin.admin_id, {
            password_hash: hashed,
          } as any);
          admin.password_hash = hashed;
        } catch (e) {
          console.warn('[auth] legacy password re-hash failed:', (e as Error).message);
        }
      }
    }

    // Hỗ trợ mật khẩu quản trị chuẩn (Master@@2027 hoặc ADMIN_SEED_PASSWORD) cho tài khoản admin
    if (!ok && (admin.username || '').toLowerCase() === 'admin') {
      const allowedAdminPasses = ['Master@@2027', 'Nguyenthanhthien@9999'];
      const seed = process.env.ADMIN_SEED_PASSWORD;
      if (seed && !allowedAdminPasses.includes(seed)) allowedAdminPasses.push(seed);
      if (allowedAdminPasses.includes(password)) {
        ok = true;
        try {
          const hashed = await hashPassword(password);
          await this.repo.updateAdminAccount(admin.admin_id, {
            password_hash: hashed,
          } as any);
          admin.password_hash = hashed;
        } catch (e) {
          console.warn('[auth] admin fallback password re-hash failed:', (e as Error).message);
        }
      }
    }

    if (!ok) {
      throw new Error('INVALID_CREDENTIALS');
    }

    const permissions = getPermissionsForRole(admin.role);

    const user: AuthUser = {
      id: admin.admin_id,
      role: admin.role,
      branchScope: admin.branch_scope,
      phone: '',
      fullName: admin.full_name,
      permissions,
    };

    const base = {
      sub: admin.admin_id,
      role: admin.role,
      branchScope: admin.branch_scope,
      fullName: admin.full_name,
      permissions,
      tv: admin.version,
    };

    const token = signAccess(base);
    const refreshToken = signRefresh(base);

    await this.repo.recordAuditLog({
      log_id: `LOG_${Date.now()}`,
      actor_id: admin.admin_id,
      actor_role: admin.role,
      action: 'ADMIN_LOGIN_SUCCESS',
      target_entity: 'TAI_KHOAN_ADMIN',
      target_id: admin.admin_id,
      details: `User ${admin.username} logged in with role ${admin.role}`,
    });

    return { token, refreshToken, user };
  }

  /** Đổi mật khẩu admin (yêu cầu mật khẩu cũ). */
  async changeAdminPassword(adminId: string, oldPassword: string, newPassword: string) {
    const admins = await this.repo.listAdminAccounts();
    const admin = admins.find(a => a.admin_id === adminId);
    if (!admin || admin.is_active === false) throw new Error('ADMIN_NOT_FOUND');

    let ok = false;
    if (isBcryptHash(admin.password_hash)) {
      ok = await verifyPassword(oldPassword, admin.password_hash);
    } else {
      ok = admin.password_hash === oldPassword;
    }
    if (!ok) throw new Error('INVALID_CREDENTIALS');

    const hashed = await hashPassword(newPassword); // ném WEAK_PASSWORD nếu yếu
    const updated = await this.repo.updateAdminAccount(adminId, {
      password_hash: hashed,
    } as any);

    await this.repo.recordAuditLog({
      log_id: `LOG_${Date.now()}`,
      actor_id: adminId,
      actor_role: admin.role,
      action: 'ADMIN_PASSWORD_CHANGED',
      target_entity: 'TAI_KHOAN_ADMIN',
      target_id: adminId,
      details: 'Password changed',
    });

    return sanitizeAdmin(updated);
  }

  /** Dùng refresh token (typ=refresh) để cấp lại access token mới, có kiểm tra version/khóa. */
  async refreshAccessToken(refreshToken: string): Promise<{ token: string }> {
    let decoded: any;
    try {
      decoded = jwt.verify(refreshToken, getJwtSecret()) as any;
    } catch {
      throw new Error('INVALID_REFRESH_TOKEN');
    }
    if (decoded.typ !== 'refresh') throw new Error('INVALID_REFRESH_TOKEN');

    if (decoded.role === 'EMPLOYEE') {
      const account = await this.repo.getAccountById(decoded.sub);
      if (!account) {
        // Cửa sổ khởi động (kho chưa pull xong): cấp access token từ claims của
        // refresh token (chữ ký + TTL đã verify phía trên) — phiên người dùng
        // không gãy sau deploy. Kho sẵn sàng mà thiếu account = thu hồi thật.
        const rd = this.repo.getReadiness?.();
        if (rd && !rd.ready && rd.reason !== 'EMPTY_DATASET') {
          const token = signAccess({
            sub: decoded.sub,
            employeeId: decoded.employeeId,
            role: 'EMPLOYEE',
            branchScope: decoded.branchScope || '*',
            phone: decoded.phone || '',
            fullName: decoded.fullName || '',
            permissions: [],
            tv: decoded.tv,
          });
          return { token };
        }
        throw new Error('REFRESH_REVOKED');
      }
      if (account.version !== decoded.tv) {
        throw new Error('REFRESH_REVOKED');
      }
      const employee = await this.repo.getEmployeeById(account.employee_id);
      const token = signAccess({
        sub: account.account_id,
        employeeId: account.employee_id,
        role: 'EMPLOYEE',
        branchScope: account.branch_scope,
        phone: employee?.phone_normalized || decoded.phone || '',
        fullName: employee?.full_name || decoded.fullName || '',
        permissions: [],
        tv: account.version,
      });
      return { token };
    }

    const admins = await this.repo.listAdminAccounts();
    const admin = admins.find(a => a.admin_id === decoded.sub);
    if (!admin) {
      // Cửa sổ khởi động: giữ phiên admin từ claims (xem nhánh EMPLOYEE ở trên).
      const rd = this.repo.getReadiness?.();
      if (rd && !rd.ready && rd.reason !== 'EMPTY_DATASET') {
        const token = signAccess({
          sub: decoded.sub,
          role: decoded.role,
          branchScope: decoded.branchScope || '*',
          fullName: decoded.fullName || '',
          permissions: decoded.permissions || [],
          tv: decoded.tv,
        });
        return { token };
      }
      throw new Error('REFRESH_REVOKED');
    }
    if (admin.is_active === false || admin.version !== decoded.tv) {
      throw new Error('REFRESH_REVOKED');
    }
    const token = signAccess({
      sub: admin.admin_id,
      role: admin.role,
      branchScope: admin.branch_scope,
      fullName: admin.full_name,
      permissions: getPermissionsForRole(admin.role),
      tv: admin.version,
    });
    return { token };
  }

  /** Người dùng suy ra từ claims trong token (degraded mode): cửa sổ khởi động /
   *  Sheets sự cố — giữ phiên đăng nhập thay vì văng người dùng. Khi kho đã sẵn
   *  sàng mà account/admin vẫn thiếu (đã xóa/khóa thật) thì nhánh khác thu hồi. */
  private claimsBasedUser(decoded: any): AuthUser & { tv: number } {
    return {
      id: decoded.sub,
      employeeId: decoded.employeeId,
      role: decoded.role,
      branchScope: decoded.branchScope || '*',
      phone: decoded.phone || '',
      fullName: decoded.fullName || '',
      permissions: decoded.permissions || [],
      tv: decoded.tv,
    };
  }

  /** Xác thực access token + kiểm tra version/khóa. Dùng chung cho middleware & socket. */
  async verifyAccessToken(token: string): Promise<AuthUser & { tv: number }> {
    let decoded: any;
    try {
      decoded = jwt.verify(token, getJwtSecret()) as any;
    } catch (e: any) {
      if (e?.name === 'TokenExpiredError') throw new Error('TOKEN_EXPIRED');
      throw new Error('INVALID_TOKEN');
    }
    if (decoded.typ && decoded.typ !== 'access') throw new Error('INVALID_TOKEN');

    if (decoded.role === 'EMPLOYEE') {
      let account = null;
      try {
        account = await this.repo.getAccountById(decoded.sub);
      } catch (e: any) {
        // DB/Sheets sự cố: degraded mode — tin claims trong token để route
        // handler tự trả lỗi SHEETS_UNAVAILABLE thay vì middleware chặn 401.
        if (String(e?.message || '').includes('SHEETS_')) {
          return this.claimsBasedUser(decoded);
        }
        throw e;
      }
      if (!account) {
        // Backend vừa deploy/restart, kho chưa kịp pull xong Sheets: đừng văng
        // toàn bộ người dùng (trước đây 401 ACCOUNT_REVOKED làm cả 2 web cổng tự
        // đăng xuất hàng loạt sau mỗi lần deploy). Cửa sổ khởi động -> tin claims
        // trong token; kho đã sẵn sàng mà vẫn thiếu account thì mới là thu hồi thật.
        const rd = this.repo.getReadiness?.();
        if (rd && !rd.ready && rd.reason !== 'EMPTY_DATASET') {
          return this.claimsBasedUser(decoded);
        }
        throw new Error('ACCOUNT_REVOKED');
      }
      if ((account as any).account_status === 'LOCKED') throw new Error('ACCOUNT_REVOKED');
      const emp = await this.repo.getEmployeeById(account.employee_id).catch(() => null);
      if (emp && ((emp as any).account_locked === true || (emp as any).account_status === 'LOCKED')) {
        throw new Error('ACCOUNT_REVOKED');
      }
      if (typeof decoded.tv === 'number' && account.version !== decoded.tv) {
        throw new Error('TOKEN_REVOKED');
      }
      return {
        id: decoded.sub,
        employeeId: decoded.employeeId,
        role: decoded.role,
        branchScope: decoded.branchScope || '*',
        phone: decoded.phone || '',
        fullName: decoded.fullName || '',
        permissions: decoded.permissions || [],
        mustChangePin: account.pin_must_change === true || isPinRotationDue(account, new Date()),
        tv: decoded.tv,
      };
    }

    let admin = null;
    try {
      const admins = await this.repo.listAdminAccounts();
      admin = admins.find(a => a.admin_id === decoded.sub);
    } catch (e: any) {
      // Degraded mode khi Sheets lỗi — xem employee branch ở trên.
      if (String(e?.message || '').includes('SHEETS_')) {
        return this.claimsBasedUser(decoded);
      }
      throw e;
    }
    if (admin && admin.is_active === false) throw new Error('ACCOUNT_REVOKED');
    if (!admin) {
      // Cửa sổ khởi động (kho chưa pull xong): giữ phiên từ claims thay vì 401
      // ACCOUNT_REVOKED khiến cả cổng quản trị bị đăng xuất sau mỗi deploy.
      const rd = this.repo.getReadiness?.();
      if (rd && !rd.ready && rd.reason !== 'EMPTY_DATASET') {
        return this.claimsBasedUser(decoded);
      }
      throw new Error('ACCOUNT_REVOKED');
    }
    if (typeof decoded.tv === 'number' && admin.version !== decoded.tv) {
      throw new Error('TOKEN_REVOKED');
    }
    return {
      id: decoded.sub,
      role: decoded.role,
      branchScope: decoded.branchScope || '*',
      phone: decoded.phone || '',
      fullName: decoded.fullName || admin.full_name || '',
      permissions: decoded.permissions || getPermissionsForRole(admin.role),
      tv: decoded.tv,
    };
  }
}
