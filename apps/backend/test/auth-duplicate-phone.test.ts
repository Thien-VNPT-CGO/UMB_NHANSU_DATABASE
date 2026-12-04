import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AuthService } from '../src/services/auth.service.js';
import { MockSheetsAdapter } from '../src/repositories/mock-sheets.adapter.js';
import { hashPin } from '../src/services/password.service.js';

/**
 * ĐĂNG NHẬP KHI SĐT BỊ TRÙNG HỒ SƠ:
 *  - Dữ liệu cũ/migrate có thể sinh 2 hồ sơ cùng SĐT (đôi khi cùng cả PIN).
 *  - Trước đây trường hợp trùng cả SĐT lẫn PIN bị chặn bằng
 *    DUPLICATE_PHONE_NEEDS_HR, khiến nhân viên thật không đăng nhập được.
 *  - Nay: tự chọn hồ sơ đang hoạt động (ưu tiên OFFICIAL, mới cập nhật) và ghi
 *    audit để HR đối soát/gộp hồ sơ; tài khoản bị khóa/đã nghỉ vẫn bị loại.
 */

const NOW = '2026-12-01T00:00:00.000Z';
const PHONE = '0817906903';

function makeEmployee(id: string, status: string, fullName: string, updatedAt = NOW): any {
  return {
    employee_id: id,
    employee_code: `UBM_${id}`,
    full_name: fullName,
    phone_normalized: PHONE,
    employment_status: status,
    group: 'STORE',
    default_branch_id: 'CN130',
    current_rate_per_hour: 25500,
    start_date: '2026-01-01',
    created_at: NOW,
    updated_at: updatedAt,
    version: 1,
  };
}

function makeAccount(id: string, employeeId: string, pinHash: string, status = 'ACTIVE', updatedAt = NOW): any {
  return {
    account_id: id,
    employee_id: employeeId,
    phone_normalized: PHONE,
    account_status: status,
    role: 'EMPLOYEE',
    branch_scope: 'CN130',
    pin_hash: pinHash,
    pin_must_change: false,
    created_at: NOW,
    updated_at: updatedAt,
    version: 1,
  };
}

async function setup(accounts: any[], employees: any[]) {
  const repo = new MockSheetsAdapter();
  repo.accounts = accounts;
  repo.employees = employees;
  repo.auditLogs = [];
  return { repo, auth: new AuthService(repo as any) };
}

test('trùng SĐT + PIN: tự chọn hồ sơ OFFICIAL đang hoạt động thay vì chặn đăng nhập', async () => {
  const pinHash = await hashPin('123456');
  const { repo, auth } = await setup(
    [
      makeAccount('ACC_PROBATION', 'EMP_PROBATION', pinHash, 'ACTIVE', '2026-11-01T00:00:00.000Z'),
      makeAccount('ACC_OFFICIAL', 'EMP_OFFICIAL', pinHash, 'ACTIVE', '2026-11-20T00:00:00.000Z'),
    ],
    [
      makeEmployee('EMP_PROBATION', 'PROBATION', 'Nhân viên thử việc'),
      makeEmployee('EMP_OFFICIAL', 'OFFICIAL', 'Nhân viên chính thức'),
    ],
  );

  const res = await auth.loginWithPhone(PHONE, '123456');
  assert.equal(res.employee.employee_id, 'EMP_OFFICIAL');
  assert.ok(res.token);
  assert.ok(
    repo.auditLogs.some(l => l.action === 'LOGIN_DUPLICATE_PHONE_AUTO_RESOLVED'),
    'phải ghi audit để HR đối soát',
  );
});

test('trùng SĐT + PIN: bỏ qua hồ sơ bị khóa, chọn hồ sơ còn hoạt động', async () => {
  const pinHash = await hashPin('123456');
  const { auth } = await setup(
    [
      makeAccount('ACC_LOCKED', 'EMP_LOCKED', pinHash, 'LOCKED', '2026-11-25T00:00:00.000Z'),
      makeAccount('ACC_ACTIVE', 'EMP_ACTIVE', pinHash, 'ACTIVE', '2026-11-10T00:00:00.000Z'),
    ],
    [
      makeEmployee('EMP_LOCKED', 'OFFICIAL', 'Hồ sơ đã khóa'),
      makeEmployee('EMP_ACTIVE', 'PROBATION', 'Hồ sơ hoạt động'),
    ],
  );

  const res = await auth.loginWithPhone(PHONE, '123456');
  assert.equal(res.employee.employee_id, 'EMP_ACTIVE');
});

test('dữ liệu lặp đúng 1 tài khoản không bị coi là trùng 2 hồ sơ', async () => {
  const pinHash = await hashPin('123456');
  const acc = makeAccount('ACC_ONLY', 'EMP_ONLY', pinHash);
  const { auth } = await setup([acc, { ...acc }], [makeEmployee('EMP_ONLY', 'OFFICIAL', 'Chỉ 1 hồ sơ')]);

  const res = await auth.loginWithPhone(PHONE, '123456');
  assert.equal(res.employee.employee_id, 'EMP_ONLY');
});

test('trùng SĐT nhưng PIN khác nhau: chọn đúng tài khoản theo PIN', async () => {
  const { auth } = await setup(
    [
      makeAccount('ACC_A', 'EMP_A', await hashPin('111111')),
      makeAccount('ACC_B', 'EMP_B', await hashPin('222222')),
    ],
    [
      makeEmployee('EMP_A', 'OFFICIAL', 'Nhân viên A'),
      makeEmployee('EMP_B', 'OFFICIAL', 'Nhân viên B'),
    ],
  );

  const res = await auth.loginWithPhone(PHONE, '222222');
  assert.equal(res.employee.employee_id, 'EMP_B');
});

test('tất cả tài khoản của SĐT bị khóa vẫn báo ACCOUNT_LOCKED', async () => {
  const pinHash = await hashPin('123456');
  const { auth } = await setup(
    [
      makeAccount('ACC_L1', 'EMP_L1', pinHash, 'LOCKED'),
      makeAccount('ACC_L2', 'EMP_L2', pinHash, 'LOCKED'),
    ],
    [
      makeEmployee('EMP_L1', 'OFFICIAL', 'Khóa 1'),
      makeEmployee('EMP_L2', 'OFFICIAL', 'Khóa 2'),
    ],
  );

  await assert.rejects(
    () => auth.loginWithPhone(PHONE, '123456'),
    /ACCOUNT_LOCKED/,
  );
});
