import test from 'node:test';
import assert from 'node:assert/strict';
import { MockSheetsAdapter } from '../src/repositories/mock-sheets.adapter.js';
import { AutoScheduleService } from '../src/services/auto-schedule.service.js';
import { NotificationsService } from '../src/services/notifications.service.js';
import { SchedulesService } from '../src/services/schedules.service.js';
import { autoPublishWeeklySchedulesTick } from '../src/services/auto-publish-schedule.service.js';

/**
 * Auto-publish lịch tuần sau khi cổng OFF đóng T7 09:00.
 * Mốc test: 2026-11-14 (Thứ 7) → tuần mục tiêu 2026-11-16 → 2026-11-22.
 */

const MON = '2026-11-16';
const SUN = '2026-11-22';
const SAT_0915 = new Date('2026-11-14T02:15:00.000Z'); // 09:15 VN
const SAT_0905 = new Date('2026-11-14T02:05:00.000Z'); // 09:05 VN
const MONDAY_MORNING = new Date('2026-11-16T00:00:00.000Z'); // 07:00 VN thứ 2

function employee(employeeId: string, branchId = 'CN130') {
  return {
    employee_id: employeeId,
    employee_code: employeeId,
    full_name: employeeId,
    employment_status: 'OFFICIAL',
    default_branch_id: branchId,
    default_shift_code: 'CA_1',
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

function setup() {
  const repo = new MockSheetsAdapter();
  repo.employees.push(employee('EMP_1'), employee('EMP_2'));
  const schedulesService = new SchedulesService(repo);
  const autoScheduleService = new AutoScheduleService(repo);
  const notificationsService = new NotificationsService(repo);
  const published: any[] = [];
  return {
    repo,
    published,
    deps: {
      schedulesService,
      autoScheduleService,
      notificationsService,
      onPublished: (info: any) => published.push(info),
    },
  };
}

test('auto-publish: 09:15 T7 tự xếp + publish tuần sau và báo NV', async () => {
  const { repo, deps, published } = setup();

  const res = await autoPublishWeeklySchedulesTick(repo, deps, SAT_0915);

  assert.equal(res.ran, true);
  assert.equal(res.weekMon, MON);
  assert.equal(res.weekSun, SUN);
  const cn1 = res.branches?.find((b) => b.branchId === 'CN130');
  assert.ok(cn1, 'phải xử lý chi nhánh CN130');
  assert.equal(cn1!.status, 'PUBLISHED');
  assert.ok(cn1!.count > 0, 'phải publish ít nhất 1 ca');
  assert.ok(cn1!.created > 0, 'BOT phải tự xếp ca trống trước khi publish');

  const shifts = repo.shifts.filter((s) => s.branch_id === 'CN130');
  assert.ok(shifts.length > 0, 'phải có ca được tạo');
  assert.ok(shifts.every((s) => s.status === 'PUBLISHED'), 'mọi ca phải PUBLISHED');
  assert.ok(
    shifts.every((s) => String(s.date).slice(0, 10) >= MON && String(s.date).slice(0, 10) <= SUN),
    'chỉ publish ca trong tuần mục tiêu'
  );

  const inbox = repo.notificationInbox.filter(
    (n) => n.type === 'schedule.published' && n.recipient_id === 'EMP_1'
  );
  assert.ok(inbox.length > 0, 'nhân viên có ca phải nhận thông báo');
  assert.equal(published.length, 1, 'callback realtime/HR feed chạy 1 lần cho CN130');
});

test('auto-publish: chạy lặp không publish/gửi thông báo trùng', async () => {
  const { repo, deps } = setup();
  await autoPublishWeeklySchedulesTick(repo, deps, SAT_0915);
  const shiftCount = repo.shifts.length;
  const inboxCount = repo.notificationInbox.length;

  const second = await autoPublishWeeklySchedulesTick(repo, deps, SAT_0915);

  assert.equal(second.ran, true);
  assert.equal(repo.shifts.length, shiftCount, 'không tạo thêm ca ở lượt 2');
  assert.equal(repo.notificationInbox.length, inboxCount, 'không gửi thông báo lặp');
  const cn1 = second.branches?.find((b) => b.branchId === 'CN130');
  assert.equal(cn1?.status, 'PUBLISHED');
});

test('auto-publish: chưa nạp được nhân viên thì chưa publish/đánh dấu EMPTY', async () => {
  const { repo, deps } = setup();
  repo.employees = [];

  const res = await autoPublishWeeklySchedulesTick(repo, deps, SAT_0915);

  assert.equal(res.ran, false);
  assert.equal(res.reason, 'no-employee-data');
  assert.equal(repo.shifts.length, 0);
  const settings = await repo.getSystemSettings();
  assert.equal(settings.autoPublishSchedule, undefined, 'không ghi mốc khi dữ liệu chưa sẵn sàng');
});

test('auto-publish: trước 09:10 T7 (mốc chờ 10 phút) chưa chạy', async () => {
  const { repo, deps } = setup();

  const res = await autoPublishWeeklySchedulesTick(repo, deps, SAT_0905);

  assert.equal(res.ran, false);
  assert.equal(res.reason, 'outside-window');
  assert.equal(repo.shifts.length, 0, 'chưa được tạo ca');
  assert.equal(repo.notificationInbox.length, 0);
});

test('auto-publish: sang thứ 2 thì bỏ qua (không publish muộn)', async () => {
  const { repo, deps } = setup();

  const res = await autoPublishWeeklySchedulesTick(repo, deps, MONDAY_MORNING);

  assert.equal(res.ran, false);
  assert.equal(res.reason, 'outside-window');
  assert.equal(repo.shifts.length, 0);
});

test('auto-publish: HR đã publish tay trước đó thì không đụng vào', async () => {
  const { repo, deps } = setup();
  repo.shifts.push(
    shift({ assignment_id: 'ALREADY', status: 'PUBLISHED', schedule_version: 5 }),
    shift({ assignment_id: 'DRAFT_LATER', date: '2026-11-17' })
  );

  const res = await autoPublishWeeklySchedulesTick(repo, deps, SAT_0915);

  const cn1 = res.branches?.find((b) => b.branchId === 'CN130');
  assert.equal(cn1?.status, 'ALREADY_PUBLISHED');
  assert.equal(cn1?.created, 0, 'không xếp thêm ca');
  assert.equal(repo.shifts.length, 2, 'không tạo ca mới');
  assert.equal(
    repo.shifts.find((s) => s.assignment_id === 'DRAFT_LATER')!.status,
    'DRAFT',
    'không tự publish ca nháp khi HR đã publish tay'
  );
  assert.equal(repo.notificationInbox.length, 0, 'không gửi thông báo trùng');
});

test('auto-publish: chưa nạp được danh sách chi nhánh thì không publish (tránh nhầm chi nhánh khóa)', async () => {
  const { repo, deps } = setup();
  repo.branches = [];

  const res = await autoPublishWeeklySchedulesTick(repo, deps, SAT_0915);

  assert.equal(res.ran, false);
  assert.equal(res.reason, 'no-active-branch');
  assert.equal(repo.shifts.length, 0);
});

test('auto-publish: chi nhánh đã ngừng hoạt động/ẩn lịch bị bỏ qua', async () => {
  const { repo, deps } = setup();
  repo.branches = repo.branches.map((b) =>
    b.id === 'CN130' ? ({ ...b, status: 'CLOSED' } as any) : b
  );

  const res = await autoPublishWeeklySchedulesTick(repo, deps, SAT_0915);

  assert.equal(res.ran, true);
  assert.equal(
    res.branches?.some((b) => b.branchId === 'CN130'),
    false,
    'không xử lý chi nhánh bị ẩn'
  );
  assert.equal(
    repo.shifts.some((s) => s.branch_id === 'CN130'),
    false,
    'không tạo ca cho chi nhánh bị ẩn'
  );
});
