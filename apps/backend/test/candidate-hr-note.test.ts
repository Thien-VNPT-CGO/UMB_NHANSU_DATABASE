import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GoogleSheetsSyncService } from '../src/services/google-sheets-sync.service.js';
import { MockSheetsAdapter } from '../src/repositories/mock-sheets.adapter.js';
import { EmployeesService } from '../src/services/employees.service.js';
import { candidateUpdateBody } from '../src/validators/hr.validator.js';

/**
 * Ghi chú HR chỉ có trong hệ thống, form gốc không có cột này: mỗi lượt pull dựng
 * lại danh sách ứng viên từ form nên phải giữ được ghi chú, đúng người.
 */
const formRow = (name: string, phone: string, at: string) => {
  const r = Array(17).fill('');
  r[0] = at; r[1] = name; r[6] = phone;
  return r;
};
const A = formRow('Nguyễn Thị A', '0901000001', '01/12/2026 08:00:00');
const B = formRow('Trần Văn B', '0901000002', '02/12/2026 08:00:00');
const C = formRow('Lê Thị C', '0901000003', '03/12/2026 08:00:00');
const masterRow = (row: string[], note: string) => {
  const r = [...row, ...Array(32 - row.length).fill('')];
  r[31] = note;
  return r;
};

function setup() {
  const svc: any = new GoogleSheetsSyncService();
  const repo: any = new MockSheetsAdapter();
  const state = { form: [A, B], master: [] as string[][] };
  svc.isConfigured = true;
  svc.sheetsClient = {};
  svc.readTabsBatch = async (tabs: string[]) => Object.fromEntries(tabs.map(t => [t, []]));
  svc.readHistoryTabs = async () => ({});
  svc.listSpreadsheetTabs = async () => [];
  svc.sheetsCall = async (label: string) => {
    if (label === 'read.candidates') return { data: { values: [Array(17).fill(''), ...state.form] } };
    if (label === 'read.candidatesOverlay') return { data: { values: state.master } };
    return { data: { values: [] } };
  };
  const pull = async () => {
    const res = await svc.doPullAllDataFromGoogleSheets(repo, { forceCandidates: true });
    assert.equal(res.success, true, res.message);
  };
  const find = (name: string) => repo.candidates.find((c: any) => c.full_name === name);
  return { repo, state, pull, find };
}

test('ghi chú HR còn nguyên sau pull và không dính sang người khác khi form chèn dòng', async () => {
  const { repo, state, pull, find } = setup();
  await pull();
  await repo.updateCandidate(find('Nguyễn Thị A').submission_id, { hr_note: 'Hẹn gọi lại 18h' });
  await pull();
  assert.equal(find('Nguyễn Thị A').hr_note, 'Hẹn gọi lại 18h');

  state.form = [C, A, B];
  await pull();
  assert.equal(find('Nguyễn Thị A').hr_note, 'Hẹn gọi lại 18h');
  assert.equal(find('Lê Thị C').hr_note, undefined);
});

test('khôi phục ghi chú từ Sheet khi bộ nhớ trắng, nhưng không hồi sinh ghi chú đã xóa', async () => {
  const { repo, state, pull, find } = setup();
  state.master = [masterRow(A, 'Có xe máy')];
  await pull();
  assert.equal(find('Nguyễn Thị A').hr_note, 'Có xe máy');

  await repo.updateCandidate(find('Nguyễn Thị A').submission_id, { hr_note: '' });
  await pull();
  assert.equal(find('Nguyễn Thị A').hr_note, '');
});

test('API cập nhật nhận ghi chú, cho phép xóa, chặn quá 1000 ký tự', async () => {
  const saved: any[] = [];
  const svc = new EmployeesService({
    updateCandidate: async (_id: string, u: any) => { saved.push(u); return u; },
    recordAuditLog: async () => undefined,
  } as any);
  await svc.updateCandidateFields('CAND_0001', candidateUpdateBody.parse({ hr_note: '  Đã gọi  ' }), 'HR_1');
  await svc.updateCandidateFields('CAND_0001', candidateUpdateBody.parse({ hr_note: '' }), 'HR_1');
  assert.equal(saved[0].hr_note, 'Đã gọi');
  assert.equal(saved[0].hr_note_by, 'HR_1');
  assert.equal(saved[1].hr_note, '');
  assert.equal(candidateUpdateBody.safeParse({ hr_note: 'x'.repeat(1001) }).success, false);
});
