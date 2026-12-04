import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PayrollService } from '../src/services/payroll.service.js';

/**
 * "Kế toán ký lập" = gửi phiếu lương cho Giám đốc duyệt.
 * Theo quy trình mới, hệ thống tự gắn chữ ký mẫu Giám đốc ngay tại bước này
 * để không còn thao tác thủ công (Giám đốc chỉ theo dõi trong nhóm Nội bộ).
 */

function makeService(slip: any, settings: any) {
  const patches: any[] = [];
  const repo: any = {
    getPayslipById: async () => ({ ...slip }),
    updatePayslip: async (_id: string, patch: any) => {
      patches.push(patch);
      return { ...slip, ...patch };
    },
    getSystemSettings: async () => settings,
    listPayrollRuns: async () => [],
  };
  return { svc: new PayrollService(repo), patches };
}

const SETTINGS = {
  payroll_signatures: {
    lap: { name: 'Kế toán viên', img: 'data:image/png;base64,LAP' },
    giamdoc: { name: 'Giám Đốc', img: 'data:image/png;base64,GD' },
  },
};

test('fast-sign (Kế toán ký lập) tự gắn chữ ký Giám đốc và báo tự duyệt', async () => {
  const { svc } = makeService({
    item_id: 'S1', period: '2026-11', status: 'DRAFT', sign_lap: null, sign_giamdoc: null,
  }, SETTINGS);
  const out: any = await (svc as any).applyBothSignatures('S1', 'Kế toán viên', '', '', '', 'ACC1');
  const slip: any = out?.result ?? out;
  assert.ok(slip.sign_lap, 'phải có chữ ký Kế toán');
  assert.equal(slip.sign_giamdoc?.name, 'Giám Đốc');
  assert.equal(slip.sign_giamdoc?.img, 'data:image/png;base64,GD');
  assert.equal(slip.sign_giamdoc?.by, 'AUTO_FINANCE_SEND');
  assert.equal(slip._auto_director_signed, true);
});

test('sign role=lap cũng tự gắn chữ ký Giám đốc', async () => {
  const { svc } = makeService({
    item_id: 'S2', period: '2026-11', status: 'DRAFT', sign_lap: null, sign_giamdoc: null,
  }, SETTINGS);
  const out: any = await (svc as any).signSlip('S2', 'lap', 'Kế toán viên', '', 'ACC1');
  const slip: any = out?.result ?? out;
  assert.ok(slip.sign_lap, 'phải có chữ ký Kế toán');
  assert.equal(slip.sign_giamdoc?.name, 'Giám Đốc');
  assert.equal(slip._auto_director_signed, true);
});

test('phiếu đã có chữ ký Giám đốc thì không ghi đè khi Kế toán ký lập', async () => {
  const existingGd = { name: 'GĐ đã ký tay', at: '2026-11-01T00:00:00.000Z' };
  const { svc } = makeService({
    item_id: 'S3', period: '2026-11', status: 'DRAFT', sign_lap: null, sign_giamdoc: existingGd,
  }, SETTINGS);
  const out: any = await (svc as any).applyBothSignatures('S3', 'Kế toán viên', '', '', '', 'ACC1');
  const slip: any = out?.result ?? out;
  assert.deepEqual(slip.sign_giamdoc, existingGd);
  assert.equal(slip._auto_director_signed, undefined);
});
