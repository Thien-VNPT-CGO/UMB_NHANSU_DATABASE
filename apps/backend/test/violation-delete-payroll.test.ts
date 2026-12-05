import test from 'node:test';
import assert from 'node:assert/strict';
import { MockSheetsAdapter } from '../src/repositories/mock-sheets.adapter.js';
import {
  applyPayrollDeduction,
  deleteViolationTicket,
  listViolationTickets,
  VIOLATION_ADMIN_ACCOUNT_ID,
  type ViolationTicket,
} from '../src/services/violation.service.js';

const admin = { id: VIOLATION_ADMIN_ACCOUNT_ID, name: 'Quản trị', role: 'ADMIN' as const };

async function makeRepo(): Promise<MockSheetsAdapter> {
  const repo = new MockSheetsAdapter();
  (repo as any).employees = [
    {
      employee_id: 'EMP1',
      employee_code: 'NV001',
      full_name: 'Nguyễn Văn A',
      default_branch_id: 'BR1',
      employment_status: 'ACTIVE',
    },
  ];
  repo.getBranches = async () => [{ id: 'BR1', name: 'Chi nhánh 1' }] as any;
  return repo;
}

let ticketSeq = 0;

function makeTicket(amount: number, status: 'PENDING' | 'APPROVED' = 'APPROVED'): ViolationTicket {
  const seq = ++ticketSeq;
  const now = new Date().toISOString();
  return {
    ticket_id: `VT_TEST_${seq}`,
    ticket_code: `VP-20261120-${String(seq).padStart(4, '0')}`,
    employee_id: 'EMP1',
    employee_code: 'NV001',
    employee_name: 'Nguyễn Văn A',
    branch_id: 'BR1',
    branch_name: 'Chi nhánh 1',
    violation_date: '2026-11-20',
    period: '2026-11',
    items: [{ regulation_id: 'REG1', name: 'Lỗi test', category: 'TÁC PHONG', fine_amount: amount }],
    total_amount: amount,
    status,
    created_by: 'VIOLATION_PORTAL',
    created_at: now,
    updated_at: now,
  };
}

async function persistTickets(repo: MockSheetsAdapter, tickets: ViolationTicket[]) {
  const settings = (await repo.getSystemSettings()) || {};
  await repo.updateSystemSettings({ ...(settings as any), violationTickets: tickets });
}

/**
 * Tạo phiếu đã duyệt kèm hiệu ứng TRỪ KPI/ghi chú giống luồng duyệt thật,
 * nhưng bỏ qua bước Drive để test nhanh và không gọi mạng.
 */
async function seedApprovedTicket(repo: MockSheetsAdapter, amount: number): Promise<ViolationTicket> {
  const ticket = makeTicket(amount, 'APPROVED');
  await persistTickets(repo, [ticket]);
  await applyPayrollDeduction(repo, ticket);
  ticket.payroll_applied_amount = ticket.total_amount;
  ticket.payroll_applied_at = new Date().toISOString();
  ticket.payroll_period = ticket.period;
  await persistTickets(repo, [ticket]);
  return ticket;
}

async function appendApprovedTicket(repo: MockSheetsAdapter, amount: number): Promise<ViolationTicket> {
  const existing = await listViolationTickets(repo);
  const ticket = makeTicket(amount, 'APPROVED');
  await persistTickets(repo, [...existing, ticket]);
  await applyPayrollDeduction(repo, ticket);
  ticket.payroll_applied_amount = ticket.total_amount;
  ticket.payroll_applied_at = new Date().toISOString();
  ticket.payroll_period = ticket.period;
  const refreshed = await listViolationTickets(repo);
  await persistTickets(
    repo,
    refreshed.map(item => (item.ticket_id === ticket.ticket_id ? ticket : item)),
  );
  return ticket;
}

test('duyệt phiếu vi phạm ghi đúng NV/đúng tháng: tổng phạt + nội dung ghi chú + từng lỗi', async () => {
  const repo = await makeRepo();
  const ticket = makeTicket(50_000, 'APPROVED');
  ticket.note = 'Khách báo thiếu 2 hộp sữa\nQuản lý chứng kiến';
  ticket.items = [
    { regulation_id: 'REG1', name: 'Không xuất bill', category: 'VẬN HÀNH', fine_amount: 50_000 },
    { regulation_id: 'REG2', name: 'Vào trễ 30 phút', category: 'TÁC PHONG', fine_amount: 0, fine_note: '50% lương/ca' },
  ];
  ticket.total_amount = 50_000;
  await persistTickets(repo, [ticket]);

  // Có sẵn dòng nhập tay của NV khác trong cùng tháng — không được đụng tới.
  await repo.upsertPayrollInput({
    period: '2026-11', employee_id: 'EMP2', luong_cb: 0, phu_cap: 0,
    ot_extra: 0, bonus_extra: 0, ung_luong: 0, tru_kpi: 0, dong_phuc: 0,
    note: 'Ghi chú của EMP2',
  });

  await applyPayrollDeduction(repo, ticket);

  const inputs = await repo.getPayrollInputs('2026-11');
  const row = inputs.find(i => i.employee_id === 'EMP1')!;
  assert.ok(row, 'phải tạo đúng dòng cho NV vi phạm');
  assert.equal(row.tru_kpi, 50_000);
  const note = String(row.note || '');
  assert.match(note, /Tổng phạt 50\.000đ/);
  assert.match(note, /Ghi chú: Khách báo thiếu 2 hộp sữa/);
  assert.match(note, /Quản lý chứng kiến/);
  assert.match(note, /Không xuất bill: 50\.000đ/);
  assert.match(note, /Vào trễ 30 phút: 50% lương\/ca/);

  const other = inputs.find(i => i.employee_id === 'EMP2')!;
  assert.equal(other.note, 'Ghi chú của EMP2', 'không được ghi chú sang NV khác');
  assert.equal(other.tru_kpi, 0);
  // Không tạo dòng cho tháng khác.
  assert.deepEqual(await repo.getPayrollInputs('2026-12'), []);
});

test('xóa phiếu vi phạm gỡ đúng khối ghi chú phạt, giữ ghi chú kế toán tự nhập', async () => {
  const repo = await makeRepo();
  await repo.upsertPayrollInput({
    period: '2026-11', employee_id: 'EMP1', luong_cb: 0, phu_cap: 0,
    ot_extra: 0, bonus_extra: 0, ung_luong: 0, tru_kpi: 0, dong_phuc: 0,
    note: 'Ghi chú kế toán tự nhập',
  });
  const ticket = makeTicket(30_000, 'APPROVED');
  ticket.note = 'Nội dung biên bản vi phạm\nNgười chứng kiến: Quản lý A';
  ticket.payroll_applied_amount = 30_000;
  ticket.payroll_applied_at = new Date().toISOString();
  ticket.payroll_period = '2026-11';
  await persistTickets(repo, [ticket]);
  await applyPayrollDeduction(repo, ticket);

  let inputs = await repo.getPayrollInputs('2026-11');
  assert.match(String(inputs[0].note || ''), /Nội dung biên bản vi phạm/);

  await deleteViolationTicket(repo, ticket.ticket_id, admin);

  inputs = await repo.getPayrollInputs('2026-11');
  assert.equal(inputs[0].tru_kpi, 0);
  assert.equal(inputs[0].note, 'Ghi chú kế toán tự nhập');
});

test('Admin xóa phiếu đã duyệt: hoàn lại TRỪ KPI và gỡ dòng lỗi vi phạm trong bảng lương', async () => {
  const repo = await makeRepo();
  const ticket = await seedApprovedTicket(repo, 50_000);

  let inputs = await repo.getPayrollInputs('2026-11');
  assert.equal(inputs.length, 1);
  assert.equal(inputs[0].tru_kpi, 50_000);
  assert.match(String(inputs[0].note || ''), new RegExp(ticket.ticket_code));

  const result = await deleteViolationTicket(repo, ticket.ticket_id, admin);
  assert.equal(result.deleted, true);
  assert.equal(result.payroll_reverted, true);
  assert.equal(result.payroll_period, '2026-11');
  assert.equal(result.payroll_amount, 50_000);

  inputs = await repo.getPayrollInputs('2026-11');
  assert.equal(inputs[0].tru_kpi, 0, 'TRỪ KPI phải được hoàn lại');
  assert.doesNotMatch(String(inputs[0].note || ''), new RegExp(ticket.ticket_code));
  assert.doesNotMatch(String(inputs[0].note || ''), /\[VI PHẠM/);

  const remaining = await listViolationTickets(repo);
  assert.equal(remaining.find(t => t.ticket_id === ticket.ticket_id), undefined);
});

test('Xóa một phiếu không làm mất ghi chú TRỪ KPI của phiếu khác cùng ngày', async () => {
  const repo = await makeRepo();
  const first = await seedApprovedTicket(repo, 30_000);
  const second = await appendApprovedTicket(repo, 20_000);

  let inputs = await repo.getPayrollInputs('2026-11');
  assert.equal(inputs[0].tru_kpi, 50_000);
  assert.match(String(inputs[0].note || ''), new RegExp(second.ticket_code));

  await deleteViolationTicket(repo, first.ticket_id, admin);

  inputs = await repo.getPayrollInputs('2026-11');
  assert.equal(inputs[0].tru_kpi, 20_000, 'chỉ hoàn lại phần của phiếu bị xóa');
  assert.match(String(inputs[0].note || ''), new RegExp(second.ticket_code));
  assert.doesNotMatch(String(inputs[0].note || ''), new RegExp(first.ticket_code));
});

test('Xóa phiếu chờ duyệt không đụng tới bảng lương', async () => {
  const repo = await makeRepo();
  const ticket = makeTicket(40_000, 'PENDING');
  await persistTickets(repo, [ticket]);

  const result = await deleteViolationTicket(repo, ticket.ticket_id, admin);
  assert.equal(result.deleted, true);
  assert.equal(result.payroll_reverted, false);
  assert.deepEqual(await repo.getPayrollInputs('2026-11'), []);
});

test('xóa phiếu không tồn tại trả về deleted=false', async () => {
  const repo = await makeRepo();
  const result = await deleteViolationTicket(repo, 'VT_KHONG_TON_TAI', admin);
  assert.equal(result.deleted, false);
});
