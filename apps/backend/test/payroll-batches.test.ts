import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PayrollService } from '../src/services/payroll.service.js';
import { normalizeSheetPeriod } from '../src/services/google-sheets-sync.service.js';
import { PAYROLL_BATCHES, employeeInBatch } from '@ubm/shared';

/**
 * TÍNH LƯƠNG THEO 2 ĐỢT (Cửa hàng / Tổng hợp):
 *  - Mỗi đợt sinh 1 kỳ lương (run) RIÊNG, chỉ chứa nhân viên thuộc khối của đợt đó.
 *  - Tính đợt này KHÔNG được tạo/ghi đè/sửa phiếu của đợt còn lại.
 *  - Chọn đợt nào tính trước cũng được (STORE → TONG_HOP hoặc ngược lại).
 *  - getPeriodSlips gộp phiếu 2 đợt thành 1 kỳ hiển thị; getWorkflowStatus báo
 *    đợt nào đã tính / còn thiếu để Kế toán biết đường làm tiếp.
 */

const EMP_STORE = {
  employee_id: 'E1', employee_code: 'NV01', full_name: 'Nhân viên Cửa hàng',
  group: 'STORE', employment_status: 'OFFICIAL', default_branch_id: 'CN130',
};
const EMP_OFFICE = {
  employee_id: 'E2', employee_code: 'NV02', full_name: 'Nhân viên Văn phòng',
  group: 'VAN_PHONG', employment_status: 'OFFICIAL', default_branch_id: 'VAN_PHONG',
};

function makeState(employees: any[] = [EMP_STORE, EMP_OFFICE]) {
  return { employees, runs: [] as any[], slips: [] as any[] };
}

function makeRepo(state: any) {
  const repo: any = {
    getPayrollFormula: async () => ({ rateTV: 20000, rateCT: 25000, otThreshold1: 10, otThreshold2: 15 }),
    getPayrollInputs: async () => [],
    listEmployees: async () => state.employees,
    getStageHistory: async () => [],
    getShiftsForEmployee: async () => [],
    getAttendanceEvents: async () => [],
    createPayrollRun: async (run: any, items: any[]) => {
      const now = new Date().toISOString();
      const savedRun = { ...run, created_at: now, updated_at: now, version: 1 };
      const savedItems = items.map((it: any) => ({ ...it, created_at: now, updated_at: now, version: 1 }));
      state.runs.push(savedRun);
      state.slips.push(...savedItems);
      return { run: savedRun, items: savedItems };
    },
    listPayrollRuns: async () => state.runs,
    getPayslipsByRunId: async (runId: string) => state.slips.filter((s: any) => s.run_id === runId),
    getPayslipById: async (itemId: string) => state.slips.find((s: any) => s.item_id === itemId) || null,
    updatePayslip: async (itemId: string, updates: any) => {
      const slip = state.slips.find((s: any) => s.item_id === itemId);
      if (!slip) throw new Error('PAYSLIP_NOT_FOUND');
      Object.assign(slip, updates, { updated_at: new Date().toISOString() });
      return { ...slip };
    },
    getSystemSettings: async () => ({}),
  };
  return repo;
}

async function calc(svc: any, period: string, batch?: string) {
  const res: any = await svc.calculateFormulaPayroll(period, '*', 'FIN_001', { batch });
  return res?.result ?? res;
}

test('đợt STORE: chỉ tạo phiếu cho nhân viên Cửa hàng, run_id mang mã đợt', async () => {
  const state = makeState();
  const svc: any = new PayrollService(makeRepo(state) as any);

  const inner = await calc(svc, '2026-11', 'STORE');

  assert.equal(inner.run.batch_scope, 'STORE');
  assert.match(String(inner.run.run_id), /^PAY_2026_11_STORE_\d+$/);
  assert.equal(inner.items.length, 1);
  assert.equal(inner.items[0].employee_id, 'E1');
  assert.equal(inner.items[0].batch_scope, 'STORE');
  assert.equal(state.runs.length, 1);
  assert.equal(state.slips.length, 1);
  // Không có phiếu nào của khối Tổng hợp bị tạo ra.
  assert.equal(state.slips.some((s: any) => s.employee_id === 'E2'), false);
});

test('đợt không có nhân viên: báo EMPTY_BATCH, không tạo kỳ rỗng', async () => {
  const state = makeState([EMP_STORE]);
  const svc: any = new PayrollService(makeRepo(state) as any);

  await assert.rejects(() => calc(svc, '2026-11', 'TONG_HOP'), /EMPTY_BATCH/);
  assert.equal(state.runs.length, 0);
  assert.equal(state.slips.length, 0);
});

test('tính đợt Tổng hợp TRƯỚC rồi đợt Cửa hàng: 2 kỳ độc lập, không đụng số liệu nhau', async () => {
  const state = makeState();
  const svc: any = new PayrollService(makeRepo(state) as any);

  const tongHop = await calc(svc, '2026-11', 'TONG_HOP');
  const tongHopSlip = state.slips.find((s: any) => s.employee_id === 'E2');
  const tongHopSnapshot = { ...tongHopSlip };

  const store = await calc(svc, '2026-11', 'STORE');

  assert.equal(tongHop.run.batch_scope, 'TONG_HOP');
  assert.equal(store.run.batch_scope, 'STORE');
  assert.notEqual(tongHop.run.run_id, store.run.run_id);
  assert.equal(tongHop.items.length, 1);
  assert.equal(store.items.length, 1);
  // Đợt Tổng hợp vẫn còn nguyên kỳ + phiếu cũ, không bị tính lại/ghi đè.
  assert.equal(state.runs.length, 2);
  const tongHopSlipAfter = state.slips.find((s: any) => s.employee_id === 'E2');
  assert.deepEqual(tongHopSlipAfter, tongHopSnapshot);
  assert.equal(tongHopSlipAfter.run_id, tongHop.run.run_id);
});

test('tính đợt Cửa hàng TRƯỚC rồi đợt Tổng hợp: đảo thứ tự vẫn đúng', async () => {
  const state = makeState();
  const svc: any = new PayrollService(makeRepo(state) as any);

  const store = await calc(svc, '2026-11', 'STORE');
  const storeSlip = { ...state.slips.find((s: any) => s.employee_id === 'E1') };

  const tongHop = await calc(svc, '2026-11', 'TONG_HOP');

  assert.equal(state.runs.length, 2);
  assert.equal(store.items[0].employee_id, 'E1');
  assert.equal(tongHop.items[0].employee_id, 'E2');
  assert.deepEqual({ ...state.slips.find((s: any) => s.employee_id === 'E1') }, storeSlip);
});

test('tính lại 1 đợt: kỳ mới của đợt đó thay kỳ cũ, đợt kia không đổi', async () => {
  const state = makeState();
  const svc: any = new PayrollService(makeRepo(state) as any);

  const store1 = await calc(svc, '2026-11', 'STORE');
  const tongHop = await calc(svc, '2026-11', 'TONG_HOP');
  const store2 = await calc(svc, '2026-11', 'STORE');

  assert.notEqual(store1.run.run_id, store2.run.run_id);
  // Cả 2 lần tính STORE đều được lưu (lịch sử đối chiếu), nhưng kỳ hiển thị chỉ
  // lấy phiếu MỚI NHẤT của từng nhân viên.
  const merged: any = await svc.getPeriodSlips('2026-11');
  const e1 = merged.slips.filter((s: any) => s.employee_id === 'E1');
  const e2 = merged.slips.filter((s: any) => s.employee_id === 'E2');
  assert.equal(e1.length, 1);
  assert.equal(e2.length, 1);
  assert.equal(e1[0].run_id, store2.run.run_id);
  assert.equal(e2[0].run_id, tongHop.run.run_id);
  // Kỳ gộp: phủ đủ 2 đợt, tổng NV/tiền = tổng phiếu.
  assert.equal(merged.run.batch_scope, 'ALL');
  assert.equal(merged.run.total_employees, 2);
  assert.equal(merged.run.batches.length, 2);
  const mergedBatches = merged.run.batches.map((b: any) => b.batch_scope).sort();
  assert.deepEqual(mergedBatches, ['STORE', 'TONG_HOP']);
});

test('tính lại chỉ NV được chọn: phiếu NV khác giữ nguyên số liệu + trạng thái', async () => {
  const state = makeState();
  const svc: any = new PayrollService(makeRepo(state) as any);

  const store = await calc(svc, '2026-11', 'STORE');
  const tongHop = await calc(svc, '2026-11', 'TONG_HOP');
  // Cả 2 phiếu đã được phát hành trước khi Kế toán tính lại 1 NV.
  const e1Slip = state.slips.find((s: any) => s.employee_id === 'E1' && s.run_id === store.run.run_id);
  const e2Slip = state.slips.find((s: any) => s.employee_id === 'E2' && s.run_id === tongHop.run.run_id);
  e1Slip.status = 'PUBLISHED';
  e2Slip.status = 'PUBLISHED';
  const e2Snapshot = { ...e2Slip };

  const res: any = await svc.calculateFormulaPayroll('2026-11', '*', 'FIN_001', {
    batch: 'STORE',
    employeeIds: ['E1'],
  });
  const inner = res?.result ?? res;
  assert.equal(inner.items.length, 1);
  assert.equal(inner.items[0].employee_id, 'E1');
  assert.equal(inner.items[0].status, 'DRAFT');
  // NV không chọn (E2) không bị tạo phiếu mới, giữ nguyên từng trường + trạng thái.
  assert.deepEqual({ ...state.slips.find((s: any) => s.item_id === e2Slip.item_id) }, e2Snapshot);
  assert.equal(state.slips.filter((s: any) => s.employee_id === 'E2').length, 1);

  // Bản xem kỳ: E1 = phiếu mới DRAFT, E2 = phiếu cũ PUBLISHED.
  const merged: any = await svc.getPeriodSlips('2026-11');
  const m1 = merged.slips.find((s: any) => s.employee_id === 'E1');
  const m2 = merged.slips.find((s: any) => s.employee_id === 'E2');
  assert.equal(m1.status, 'DRAFT');
  assert.equal(m1.run_id, inner.run.run_id);
  assert.equal(m2.status, 'PUBLISHED');
  assert.equal(m2.run_id, tongHop.run.run_id);
  assert.equal(merged.slips.length, 2);
});

test('tính lại chỉ NV được chọn: chặn chọn NV ngoài đợt / mã không tồn tại', async () => {
  const state = makeState();
  const svc: any = new PayrollService(makeRepo(state) as any);

  await assert.rejects(
    () => svc.calculateFormulaPayroll('2026-11', '*', 'FIN_001', { batch: 'STORE', employeeIds: ['E2'] }),
    /EMPLOYEE_NOT_IN_BATCH/,
  );
  await assert.rejects(
    () => svc.calculateFormulaPayroll('2026-11', '*', 'FIN_001', { batch: 'STORE', employeeIds: ['E_NOT_EXIST'] }),
    /EMPLOYEE_NOT_IN_BATCH/,
  );
  assert.equal(state.runs.length, 0);
});

test('khôi phục trạng thái đã gửi: chỉ chép lại phiếu cũ, không gửi thông báo', async () => {
  const emp3 = { ...EMP_STORE, employee_id: 'E3', employee_code: 'NV03', full_name: 'NV Cửa hàng 2' };
  const state = makeState([EMP_STORE, emp3]);
  const svc: any = new PayrollService(makeRepo(state) as any);

  const first = await calc(svc, '2026-11', 'STORE');
  const e1 = state.slips.find((s: any) => s.employee_id === 'E1' && s.run_id === first.run.run_id);
  const e3 = state.slips.find((s: any) => s.employee_id === 'E3' && s.run_id === first.run.run_id);
  // Trước khi lỡ tính lại cả đợt: E1 đã gửi, E3 đã được NV xác nhận.
  Object.assign(e1, {
    status: 'PUBLISHED',
    slip_published_at: '2026-12-07T06:19:24.317Z',
    sign_lap: { name: 'Kế toán viên', img: 'x', at: '2026-12-07T06:19:24.317Z' },
    sign_giamdoc: { name: 'Giám đốc', img: 'y', at: '2026-12-07T06:19:24.317Z' },
  });
  Object.assign(e3, {
    status: 'CONFIRMED',
    slip_published_at: '2026-12-07T06:19:24.317Z',
    slip_confirmed_at: '2026-12-07T08:08:09.023Z',
    sign_nhanvien: { name: 'NV Cửa hàng 2', img: 'z', at: '2026-12-07T08:08:09.023Z' },
  });
  const e1Source = { ...e1 };

  // Chờ 5ms để run_id epoch-ms của lần tính lại khác lần đầu.
  await new Promise(r => setTimeout(r, 5));
  const second = await calc(svc, '2026-11', 'STORE');
  assert.equal(second.items.every((s: any) => s.status === 'DRAFT'), true);

  // dryRun: báo sẽ khôi phục nhưng KHÔNG ghi.
  const dry: any = await svc.restoreSentSlips('2026-11', { batch: 'STORE', dryRun: true });
  assert.equal(dry.dryRun, true);
  assert.equal(dry.restoredCount, 2);
  assert.equal(state.slips.find((s: any) => s.employee_id === 'E1' && s.run_id === second.run.run_id).status, 'DRAFT');

  const res: any = await svc.restoreSentSlips('2026-11', { batch: 'STORE', excludeEmployeeIds: ['E3'] });
  assert.equal(res.runId, second.run.run_id);
  assert.equal(res.restoredCount, 1);
  assert.equal(res.skipped.length, 1);

  const t1 = state.slips.find((s: any) => s.employee_id === 'E1' && s.run_id === second.run.run_id);
  const t3 = state.slips.find((s: any) => s.employee_id === 'E3' && s.run_id === second.run.run_id);
  // Phiếu mới của E1 được khôi phục đúng trạng thái + chữ ký + mốc gửi cũ.
  assert.equal(t1.status, 'PUBLISHED');
  assert.equal(t1.slip_published_at, e1Source.slip_published_at);
  assert.deepEqual(t1.sign_lap, e1Source.sign_lap);
  assert.deepEqual(t1.sign_giamdoc, e1Source.sign_giamdoc);
  // Vẫn là phiếu của run MỚI (không đổi item_id/run_id), không sinh phiếu mới.
  assert.equal(t1.run_id, second.run.run_id);
  assert.equal(state.runs.length, 2);
  assert.equal(state.slips.length, 4);
  // NV bị loại trừ (VD vừa được tính lại riêng) giữ nguyên DRAFT.
  assert.equal(t3.status, 'DRAFT');
});

test('workflow: báo đúng đợt đã tính / còn thiếu, đợt đã tính vẫn đối soát được', async () => {
  const state = makeState();
  const svc: any = new PayrollService(makeRepo(state) as any);
  svc.getFinanceTimesheet = async () => ({
    totals: { totalShifts: 2, full: 2, partial: 0, absent: 0 },
    rows: [
      { employeeId: 'E1', group: 'STORE' },
      { employeeId: 'E2', group: 'VAN_PHONG' },
    ],
  });

  await calc(svc, '2026-11', 'STORE');
  const wfOne: any = await svc.getWorkflowStatus('2026-11');
  assert.deepEqual([...wfOne.requiredBatches].sort(), ['STORE', 'TONG_HOP']);
  assert.deepEqual(wfOne.missingBatches, ['TONG_HOP']);
  assert.equal(wfOne.allBatchesCalculated, false);
  const step3One: any = wfOne.steps.find((s: any) => s.id === 'fin-calculate');
  // Một đợt đã có phiếu → bước 3 xong để Kế toán đối soát/duyệt đợt đó ngay,
  // không bị chặn bởi đợt còn lại (2 đợt độc lập).
  assert.equal(step3One.done, true);
  assert.match(step3One.stat, /1\/2 đợt/);
  const storeInfo: any = wfOne.batches.find((b: any) => b.id === 'STORE');
  const tongHopInfo: any = wfOne.batches.find((b: any) => b.id === 'TONG_HOP');
  assert.equal(storeInfo.calculated, true);
  assert.equal(storeInfo.slipCount, 1);
  assert.equal(storeInfo.status, 'DRAFT');
  assert.equal(tongHopInfo.calculated, false);
  assert.equal(tongHopInfo.slipCount, 0);
  assert.equal(tongHopInfo.required, true);
  assert.equal(tongHopInfo.run_id, null);

  await calc(svc, '2026-11', 'TONG_HOP');
  const wfBoth: any = await svc.getWorkflowStatus('2026-11');
  assert.deepEqual(wfBoth.missingBatches, []);
  assert.equal(wfBoth.allBatchesCalculated, true);
  const tongHopAfter: any = wfBoth.batches.find((b: any) => b.id === 'TONG_HOP');
  assert.equal(tongHopAfter.calculated, true);
  assert.equal(tongHopAfter.slipCount, 1);
  assert.match(String(tongHopAfter.run_id), /_TONG_HOP_/);
});

test('kỳ lương cũ tính gộp (ALL) vẫn được coi là phủ cả 2 đợt, không phá dữ liệu cũ', async () => {
  const state = makeState();
  state.runs.push({
    run_id: 'PAY_2026_11_1730000000000', period: '2026-11', branch_scope: '*', status: 'DRAFT',
    total_employees: 2, created_at: '2026-11-01T00:00:00.000Z', updated_at: '2026-11-01T00:00:00.000Z',
  });
  for (const empId of ['E1', 'E2']) {
    state.slips.push({
      item_id: `SLIP_OLD_${empId}`, run_id: 'PAY_2026_11_1730000000000', employee_id: empId,
      employee_code: empId, period: '2026-11', standard_hours: 0, net_pay: 100000, status: 'DRAFT',
      created_at: '2026-11-01T00:00:00.000Z', updated_at: '2026-11-01T00:00:00.000Z',
    });
  }
  const svc: any = new PayrollService(makeRepo(state) as any);
  svc.getFinanceTimesheet = async () => ({
    totals: { totalShifts: 2, full: 2, partial: 0, absent: 0 },
    rows: [
      { employeeId: 'E1', group: 'STORE' },
      { employeeId: 'E2', group: 'VAN_PHONG' },
    ],
  });

  const wf: any = await svc.getWorkflowStatus('2026-11');
  assert.deepEqual(wf.missingBatches, []);
  assert.equal(wf.allBatchesCalculated, true);
  // Phiếu cũ không có batch_scope -> quy về đợt theo khối nhân viên.
  for (const b of PAYROLL_BATCHES) {
    const info: any = wf.batches.find((x: any) => x.id === b.id);
    const expected = state.employees.filter((e: any) => employeeInBatch(e.group, b.id)).length;
    assert.equal(info.employeeCount, expected);
    assert.equal(info.slipCount, expected);
  }
});

test('workflow: NV lương THÁNG không có ca chấm công vẫn là đợt bắt buộc + kỳ gộp cũ phủ cả 2 đợt', async () => {
  // Thực tế tháng 10/2026: chỉ khối Cửa hàng có ca, Văn phòng/Xưởng/Sales
  // hưởng lương tháng không có ca nào → trước đây đợt Tổng hợp hiện "chưa tính"
  // dù nhân sự vẫn phải được trả lương.
  const state = makeState();
  state.runs.push({
    run_id: 'PAY_2026_10_1794199425848', period: '2026-10', branch_scope: '*', status: 'APPROVED',
    total_employees: 2, created_at: '2026-11-09T04:43:45.930Z', updated_at: '2026-11-09T04:43:45.930Z',
  });
  for (const empId of ['E1', 'E2']) {
    state.slips.push({
      item_id: `SLIP_ALL_${empId}`, run_id: 'PAY_2026_10_1794199425848', employee_id: empId,
      employee_code: empId, period: '2026-10', standard_hours: 0, net_pay: 100000, status: 'APPROVED',
      created_at: '2026-11-09T04:43:45.930Z', updated_at: '2026-11-09T04:43:45.930Z',
    });
  }
  const svc: any = new PayrollService(makeRepo(state) as any);
  svc.getFinanceTimesheet = async () => ({
    totals: { totalShifts: 1, full: 1, partial: 0, absent: 0 },
    rows: [{ employeeId: 'E1', group: 'STORE' }],
  });

  const wf: any = await svc.getWorkflowStatus('2026-10');
  assert.deepEqual([...wf.requiredBatches].sort(), ['STORE', 'TONG_HOP']);
  assert.deepEqual(wf.missingBatches, []);
  assert.equal(wf.allBatchesCalculated, true);
  const store: any = wf.batches.find((b: any) => b.id === 'STORE');
  const tongHop: any = wf.batches.find((b: any) => b.id === 'TONG_HOP');
  assert.equal(store.calculated, true);
  assert.equal(store.slipCount, 1);
  assert.equal(tongHop.calculated, true);
  assert.equal(tongHop.status, 'APPROVED');
  assert.equal(tongHop.run_id, 'PAY_2026_10_1794199425848');
  assert.equal(tongHop.slipCount, 1);
  assert.equal(tongHop.employeeCount, 1);
});

test('tính lương: NV có start_date SAU kỳ không được sinh phiếu kỳ đó', async () => {
  const futureHire = {
    ...EMP_OFFICE, employee_id: 'E3', employee_code: 'NV03',
    full_name: 'Nhân viên mới tháng 11', start_date: '2026-11-05',
  };
  const state = makeState([EMP_STORE, EMP_OFFICE, futureHire]);
  const svc: any = new PayrollService(makeRepo(state) as any);

  const oct = await calc(svc, '2026-10', 'TONG_HOP');
  assert.deepEqual(oct.items.map((i: any) => i.employee_id), ['E2']);

  const nov = await calc(svc, '2026-11', 'TONG_HOP');
  assert.deepEqual(nov.items.map((i: any) => i.employee_id).sort(), ['E2', 'E3']);
});

test('kỳ lương đọc từ Sheets: số serial Excel 46296/46327 quy về đúng YYYY-MM', () => {
  assert.equal(normalizeSheetPeriod(46296), '2026-10');
  assert.equal(normalizeSheetPeriod('46296'), '2026-10');
  assert.equal(normalizeSheetPeriod(46327), '2026-11');
  assert.equal(normalizeSheetPeriod('2026-10-01'), '2026-10');
  assert.equal(normalizeSheetPeriod('2026-10'), '2026-10');
  assert.equal(normalizeSheetPeriod('01/10/2026'), '2026-10');
});

test('dữ liệu cũ: chọn đợt/phiếu theo timestamp trong run_id, không theo created_at bị Sheets ghi đè', async () => {
  // Thực tế 10/2026: run rác tính 02/11 (run_id ..._1793611769124) bị ghi đè
  // created_at thành 17/11 và phiếu zero-net "cập nhật" sau phiếu đã ký 09/11,
  // làm đợt Cửa hàng hiện 0đ thay vì run APPROVED 58 triệu.
  const state = makeState();
  const goodRun = {
    run_id: 'PAY_2026_10_1794199425848', period: '2026-10', branch_scope: '*',
    status: 'APPROVED', total_employees: 1, total_hours: 0, total_amount: 10_000_000,
    created_at: '2026-11-09T04:43:45.930Z', updated_at: '2026-11-09T04:43:45.930Z',
  };
  const junkRun = {
    run_id: 'PAY_2026_10_1793611769124', period: '2026-10', branch_scope: '*',
    status: 'DRAFT', total_employees: 1, total_hours: 0, total_amount: 0,
    // created_at bị đồng bộ Sheets ghi đè thành "mới nhất".
    created_at: '2026-11-17T08:46:40.854Z', updated_at: '2026-11-17T08:46:40.854Z',
  };
  state.runs.push(junkRun, goodRun);
  state.slips.push(
    {
      item_id: 'SLIP_GOOD', run_id: goodRun.run_id, employee_id: 'E1', employee_code: 'NV01',
      period: '2026-10', standard_hours: 0, net_pay: 10_000_000, status: 'CONFIRMED',
      created_at: '2026-11-09T04:43:45.930Z', updated_at: '2026-11-09T14:38:45.000Z',
    },
    {
      item_id: 'SLIP_JUNK', run_id: junkRun.run_id, employee_id: 'E1', employee_code: 'NV01',
      period: '2026-10', standard_hours: 0, net_pay: 0, status: 'DRAFT',
      created_at: '2026-11-02T10:00:00.000Z', updated_at: '2026-11-09T14:38:58.000Z',
    },
  );

  const merged: any = await svcGetPeriodSlips(state);
  assert.equal(merged.slips.length, 1);
  assert.equal(merged.slips[0].run_id, goodRun.run_id);
  assert.equal(merged.slips[0].net_pay, 10_000_000);
  assert.equal(merged.run.status, 'APPROVED');

  const wf: any = await svcWorkflow(state);
  const store: any = wf.batches.find((b: any) => b.id === 'STORE');
  assert.equal(store.run_id, goodRun.run_id);
  assert.equal(store.status, 'APPROVED');
  assert.equal(store.totalAmount, 10_000_000);
});

async function svcGetPeriodSlips(state: any) {
  const svc: any = new PayrollService(makeRepo(state) as any);
  return svc.getPeriodSlips('2026-10');
}

async function svcWorkflow(state: any) {
  const svc: any = new PayrollService(makeRepo(state) as any);
  svc.getFinanceTimesheet = async () => ({
    totals: { totalShifts: 1, full: 1, partial: 0, absent: 0 },
    rows: [{ employeeId: 'E1', group: 'STORE' }],
  });
  return svc.getWorkflowStatus('2026-10');
}
