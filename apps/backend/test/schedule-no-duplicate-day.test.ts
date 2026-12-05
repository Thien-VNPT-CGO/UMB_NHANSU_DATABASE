import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MockSheetsAdapter } from '../src/repositories/mock-sheets.adapter.js';
import { AutoScheduleService, buildAutoPlan } from '../src/services/auto-schedule.service.js';
import { SchedulesService } from '../src/services/schedules.service.js';

/**
 * HỒI QUY: lịch làm việc bị trùng (1 NV nhiều ca cùng ngày).
 *
 * Nguyên nhân gốc:
 *  1. BOT tính plan NGOÀI hàng đợi single-writer → 2 lượt chạy gần nhau cùng
 *     thấy trạng thái cũ, mỗi lượt chọn ca khác cho cùng NV/ngày rồi cùng ghi.
 *  2. BOT chỉ chặn trùng đúng mã ca, không chặn NV đã có ca MÃ KHÁC trong ngày.
 *  3. Publish duyệt mọi ca DRAFT, kể cả ca máy tạo dư cùng ngày.
 *
 * Các test dưới đây khoá lại: BOT không bao giờ tạo ca thứ 2/ngày cho 1 NV và
 * publish không duyệt ca máy tạo dư (nhưng KHÔNG đụng ca HR xếp tay).
 */

const MON = '2026-11-23';
const SUN = '2026-11-29';
// Tuần hiện tại/tương lai — dọn ca trùng chỉ áp dụng từ tuần hiện tại trở đi.
const FUTURE = '2026-12-07';

function employee(employeeId: string, branchId = 'CN130', shiftCode = 'CA_1') {
  return {
    employee_id: employeeId,
    employee_code: employeeId,
    full_name: employeeId,
    employment_status: 'OFFICIAL',
    default_branch_id: branchId,
    default_shift_code: shiftCode,
  } as any;
}

function shift(overrides: Record<string, any>) {
  return {
    assignment_id: 'SHIFT_1',
    employee_id: 'EMP_1',
    branch_id: 'CN130',
    shift_code: 'CA_1',
    date: MON,
    start_at: `${MON}T07:00:00+07:00`,
    end_at: `${MON}T12:00:00+07:00`,
    status: 'DRAFT',
    schedule_version: 1,
    created_at: '2026-11-01T00:00:00.000Z',
    updated_at: '2026-11-01T00:00:00.000Z',
    ...overrides,
  } as any;
}

function seedEmployees(repo: MockSheetsAdapter, n: number, branchId = 'CN130') {
  for (let i = 1; i <= n; i++) repo.employees.push(employee(`EMP_${i}`, branchId));
}

function liveGroupsByEmpDay(repo: MockSheetsAdapter) {
  const groups = new Map<string, any[]>();
  for (const s of repo.shifts) {
    if (String(s.status || '').toUpperCase() === 'CANCELLED') continue;
    const d = String(s.date || '').slice(0, 10);
    if (!d || d < MON || d > SUN) continue;
    const k = `${String(s.employee_id || '').trim()}|${d}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(s);
  }
  return groups;
}

test('BOT: NV đã có ca MÃ KHÁC trong ngày thì không xếp thêm ca ngày đó', async () => {
  const repo = new MockSheetsAdapter();
  seedEmployees(repo, 2);
  // Ca cố định/HR xếp tay mã CA_3 (khác mã mặc định CA_1 của NV).
  repo.shifts.push(shift({ assignment_id: 'MANUAL', employee_id: 'EMP_1', shift_code: 'CA_3', status: 'PUBLISHED' }));

  const plan = await buildAutoPlan(repo, 'CN130', MON);

  assert.equal(
    plan.items.some((it) => it.employee_id === 'EMP_1' && it.date === MON),
    false,
    'BOT không được xếp ca thứ 2 cho EMP_1 trong ngày đã có ca'
  );
  // Các ngày khác vẫn xếp bình thường (không chặn oan cả tuần).
  assert.ok(plan.items.some((it) => it.employee_id === 'EMP_1' && it.date !== MON));
});

test('BOT: ca ở chi nhánh KHÁC cùng ngày cũng chặn (không xếp chéo chi nhánh)', async () => {
  const repo = new MockSheetsAdapter();
  seedEmployees(repo, 2);
  repo.shifts.push(shift({ assignment_id: 'OTHER_BRANCH', employee_id: 'EMP_1', branch_id: 'CN261', shift_code: 'CA_2' }));

  const plan = await buildAutoPlan(repo, 'CN130', MON);

  assert.equal(
    plan.items.some((it) => it.employee_id === 'EMP_1' && it.date === MON),
    false,
    'NV đã có ca chi nhánh khác trong ngày → BOT không xếp thêm'
  );
});

test('BOT: 2 lượt chạy đồng thời vẫn tối đa 1 ca/NV/ngày (plan tính trong hàng đợi)', async () => {
  const repo = new MockSheetsAdapter();
  seedEmployees(repo, 6);
  const svc = new AutoScheduleService(repo);

  // Mô phỏng HR bấm BOT + job tự publish chạy sát nhau.
  await Promise.all([
    svc.execute('CN130', MON, 'HR_1'),
    svc.execute('CN130', MON, 'SYSTEM_AUTO'),
  ]);

  const groups = liveGroupsByEmpDay(repo);
  const dup = [...groups.entries()].filter(([, list]) => list.length > 1);
  assert.equal(
    dup.length,
    0,
    `không NV nào được có >1 ca/ngày, thực tế: ${dup
      .slice(0, 5)
      .map(([k, list]) => `${k} (${list.map((s) => s.shift_code).join('+')})`)
      .join(', ')}`
  );
  assert.ok(groups.size > 0, 'vẫn phải xếp được ca');
});

test('PUBLISH: ca máy tạo dư cùng ngày bị hủy, chỉ duyệt 1 ca', async () => {
  const repo = new MockSheetsAdapter();
  repo.shifts.push(
    shift({ assignment_id: 'SHIFT_AUTO_1', employee_id: 'EMP_1', shift_code: 'CA_1' }),
    // Lượt BOT chạy song song trước đây tạo thêm ca mã khác cùng ngày.
    shift({ assignment_id: 'SHIFT_AUTO_2', employee_id: 'EMP_1', shift_code: 'CA_2' })
  );
  const svc = new SchedulesService(repo);

  const raw = await svc.publishWeekSchedule('CN130', MON, 'HR_1');
  const out: any = (raw as any)?.result ?? raw;

  assert.equal(out.count, 1, 'chỉ publish 1 ca cho NV/ngày');
  assert.equal(out.skippedDuplicates.length, 1, 'ca máy tạo dư phải bị bỏ');
  const live = repo.shifts.filter((s) => String(s.status).toUpperCase() !== 'CANCELLED');
  assert.equal(live.length, 1);
  assert.equal(String(live[0].status), 'PUBLISHED');
});

test('PUBLISH: ưu tiên ca HR xếp tay, hủy ca máy tạo trùng ngày', async () => {
  const repo = new MockSheetsAdapter();
  repo.shifts.push(
    shift({ assignment_id: 'MANUAL_HR', employee_id: 'EMP_1', shift_code: 'CA_3' }),
    shift({ assignment_id: 'SHIFT_AUTO_X', employee_id: 'EMP_1', shift_code: 'CA_1' })
  );
  const svc = new SchedulesService(repo);

  const raw = await svc.publishWeekSchedule('CN130', MON, 'HR_1');
  const out: any = (raw as any)?.result ?? raw;

  assert.equal(out.count, 1);
  assert.equal(out.skippedDuplicates.length, 1);
  assert.equal(out.skippedDuplicates[0].assignment_id, 'SHIFT_AUTO_X');
  assert.equal(
    repo.shifts.find((s) => s.assignment_id === 'MANUAL_HR')!.status,
    'PUBLISHED',
    'ca HR xếp tay phải được duyệt'
  );
  assert.equal(
    repo.shifts.find((s) => s.assignment_id === 'SHIFT_AUTO_X')!.status,
    'CANCELLED',
    'ca máy tạo dư phải bị hủy'
  );
});

test('PUBLISH: HR cố ý xếp nhiều ca tay/ngày vẫn được giữ nguyên', async () => {
  const repo = new MockSheetsAdapter();
  repo.shifts.push(
    shift({ assignment_id: 'MANUAL_1', employee_id: 'EMP_1', shift_code: 'CA_1' }),
    shift({ assignment_id: 'MANUAL_2', employee_id: 'EMP_1', shift_code: 'CA_2' }),
    shift({ assignment_id: 'MANUAL_3', employee_id: 'EMP_1', shift_code: 'CA_3' })
  );
  const svc = new SchedulesService(repo);

  const raw = await svc.publishWeekSchedule('CN130', MON, 'HR_1');
  const out: any = (raw as any)?.result ?? raw;

  assert.equal(out.count, 3, 'HR được phép xếp nhiều ca/ngày');
  assert.equal(out.skippedDuplicates.length, 0);
  assert.equal(repo.shifts.filter((s) => String(s.status).toUpperCase() === 'PUBLISHED').length, 3);
});

test('DỌN CA TRÙNG: hủy ca máy tạo dư cùng ngày, giữ ca HR xếp tay', async () => {
  const repo = new MockSheetsAdapter();
  repo.employees.push(employee('EMP_1', 'CN130', 'CA_2'));
  repo.shifts.push(
    shift({ assignment_id: 'MANUAL_KEEP', employee_id: 'EMP_1', shift_code: 'CA_1', status: 'PUBLISHED', date: FUTURE }),
    shift({ assignment_id: 'SHIFT_AUTO_1', employee_id: 'EMP_1', shift_code: 'CA_2', status: 'PUBLISHED', date: FUTURE }),
    shift({ assignment_id: 'SHIFT_AUTO_2', employee_id: 'EMP_1', shift_code: 'CA_3', status: 'PUBLISHED', date: FUTURE })
  );
  const svc = new SchedulesService(repo);

  const raw = await svc.dedupeDuplicateShifts('HR_1');
  const out: any = (raw as any)?.result ?? raw;

  assert.equal(out.autoDayCancelled, 2);
  assert.equal(repo.shifts.find((s) => s.assignment_id === 'MANUAL_KEEP')!.status, 'PUBLISHED');
  assert.equal(repo.shifts.find((s) => s.assignment_id === 'SHIFT_AUTO_1')!.status, 'CANCELLED');
  assert.equal(repo.shifts.find((s) => s.assignment_id === 'SHIFT_AUTO_2')!.status, 'CANCELLED');
});

test('DỌN CA TRÙNG: 2 ca máy cùng ngày — giữ ca đúng mã ca cố định của NV', async () => {
  const repo = new MockSheetsAdapter();
  repo.employees.push(employee('EMP_1', 'CN130', 'CA_2'));
  repo.shifts.push(
    shift({ assignment_id: 'SHIFT_AUTO_CA1', employee_id: 'EMP_1', shift_code: 'CA_1', status: 'PUBLISHED', date: FUTURE }),
    shift({ assignment_id: 'SHIFT_AUTO_CA2', employee_id: 'EMP_1', shift_code: 'CA_2', status: 'PUBLISHED', date: FUTURE })
  );
  const svc = new SchedulesService(repo);

  const raw = await svc.dedupeDuplicateShifts('HR_1');
  const out: any = (raw as any)?.result ?? raw;

  assert.equal(out.autoDayCancelled, 1);
  assert.equal(repo.shifts.find((s) => s.assignment_id === 'SHIFT_AUTO_CA2')!.status, 'PUBLISHED');
  assert.equal(repo.shifts.find((s) => s.assignment_id === 'SHIFT_AUTO_CA1')!.status, 'CANCELLED');
});

test('DỌN CA TRÙNG: 2 ca máy cùng có điểm danh thật thì KHÔNG hủy ca nào', async () => {
  const repo = new MockSheetsAdapter();
  repo.employees.push(employee('EMP_1', 'CN130', 'CA_1'));
  repo.shifts.push(
    shift({ assignment_id: 'SHIFT_AUTO_CA1', employee_id: 'EMP_1', shift_code: 'CA_1', status: 'PUBLISHED', date: FUTURE }),
    shift({ assignment_id: 'SHIFT_AUTO_CA2', employee_id: 'EMP_1', shift_code: 'CA_2', status: 'PUBLISHED', date: FUTURE })
  );
  for (const [id, aid] of [['EV_1', 'SHIFT_AUTO_CA1'], ['EV_2', 'SHIFT_AUTO_CA2']] as const) {
    repo.attendanceEvents.push({
      event_id: id,
      assignment_id: aid,
      employee_id: 'EMP_1',
      type: 'CHECK_IN',
      client_time: `${FUTURE}T01:00:00.000Z`,
      server_received_at: `${FUTURE}T01:00:01.000Z`,
      gps_status: 'OK',
      request_id: `REQ_${id}`,
    } as any);
  }
  const svc = new SchedulesService(repo);

  const raw = await svc.dedupeDuplicateShifts('HR_1');
  const out: any = (raw as any)?.result ?? raw;

  assert.equal(out.autoDayCancelled, 0, 'không hủy ca có điểm danh');
  assert.equal(repo.shifts.find((s) => s.assignment_id === 'SHIFT_AUTO_CA2')!.status, 'PUBLISHED');
  assert.equal(repo.shifts.find((s) => s.assignment_id === 'SHIFT_AUTO_CA1')!.status, 'PUBLISHED');
  assert.ok(out.skipped.some((x: string) => x.includes('điểm danh')));
});
