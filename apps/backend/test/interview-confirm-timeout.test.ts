import test from 'node:test';
import assert from 'node:assert/strict';
import {
  INTERVIEW_CONFIRM_CUTOFF_MINUTES,
  interviewConfirmTimeoutTick,
} from '../src/services/interview-reminders.service.js';

/**
 * Tự bỏ lịch PV chưa xác nhận:
 *  - Trước mốc T-30 phút: giữ lịch.
 *  - Tới mốc T-30 phút mà vẫn INVITED_INTERVIEW: hủy, KHÔNG phụ thuộc trạng
 *    thái/thời điểm gửi thư mời Zalo (SENT/FAILED/NO_ZALO/trống đều hủy).
 *  - Đã xác nhận (CONFIRMED): không đụng tới.
 */

const INTERVIEW_START = new Date('2026-11-12T10:00:00+07:00').getTime();
const MINUTE = 60_000;
const cutoffAt = INTERVIEW_START - INTERVIEW_CONFIRM_CUTOFF_MINUTES * MINUTE;

function makeCandidate(overrides: any = {}) {
  return {
    submission_id: 'CAND_0001',
    full_name: 'Ứng viên A',
    phone_normalized: '0901234567',
    status: 'INVITED_INTERVIEW',
    interview_date: '2026-11-12',
    interview_time_slot: '10:00',
    zalo_invite_status: 'SENT',
    // Thư mời gửi trước mốc hủy 60 phút -> có đủ cửa sổ xác nhận.
    zalo_invite_at: new Date(INTERVIEW_START - 60 * MINUTE).toISOString(),
    ...overrides,
  } as any;
}

function makeRepo(candidate: any) {
  return {
    listCandidates: async () => [candidate],
    listAdminAccounts: async () => [
      { admin_id: 'ADMIN_1', role: 'ADMIN', is_active: true },
    ],
  } as any;
}

function makeNotifications() {
  const sent: any[] = [];
  const notifications = {
    sendNotification: async (payload: any) => {
      sent.push(payload);
      return { success: true };
    },
  } as any;
  return { notifications, sent };
}

test('trước mốc T-30 phút: chưa bỏ lịch', async () => {
  const candidate = makeCandidate();
  const { notifications, sent } = makeNotifications();
  let cancelled = 0;
  const res = await interviewConfirmTimeoutTick(
    makeRepo(candidate),
    notifications,
    async () => { cancelled += 1; return candidate; },
    cutoffAt - MINUTE
  );
  assert.equal(res.expired.length, 0);
  assert.equal(cancelled, 0);
  assert.equal(sent.length, 0);
});

test('tới T-30 phút vẫn chưa xác nhận: tự bỏ lịch + báo HR', async () => {
  const candidate = makeCandidate();
  const { notifications, sent } = makeNotifications();
  const calls: any[] = [];
  const res = await interviewConfirmTimeoutTick(
    makeRepo(candidate),
    notifications,
    async (sid, expected) => {
      calls.push({ sid, expected });
      candidate.status = 'NEW';
      candidate.interview_date = undefined;
      candidate.interview_time_slot = undefined;
      return candidate;
    },
    cutoffAt
  );
  assert.equal(res.expired.length, 1);
  assert.equal(res.expired[0].submissionId, 'CAND_0001');
  assert.deepEqual(calls, [
    { sid: 'CAND_0001', expected: { date: '2026-11-12', timeSlot: '10:00' } },
  ]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'INTERVIEW_CONFIRM_TIMEOUT');
  assert.match(sent[0].title, /chưa xác nhận PV/);

  // Lịch đã được bỏ: lượt quét sau không xử lý lại.
  const again = await interviewConfirmTimeoutTick(
    makeRepo(candidate),
    notifications,
    async () => { throw new Error('không được gọi lại'); },
    cutoffAt + MINUTE
  );
  assert.equal(again.expired.length, 0);
});

test('ứng viên đã xác nhận: không tự hủy', async () => {
  const candidate = makeCandidate({ status: 'CONFIRMED' });
  const { notifications } = makeNotifications();
  const res = await interviewConfirmTimeoutTick(
    makeRepo(candidate),
    notifications,
    async () => { throw new Error('không được hủy lịch đã xác nhận'); },
    cutoffAt
  );
  assert.equal(res.expired.length, 0);
});

test('thư mời gửi sau mốc T-30 nhưng quá giờ vẫn chưa xác nhận: vẫn hủy', async () => {
  const candidate = makeCandidate({
    zalo_invite_at: new Date(INTERVIEW_START - 20 * MINUTE).toISOString(),
  });
  const { notifications, sent } = makeNotifications();
  let cancelled = 0;
  const res = await interviewConfirmTimeoutTick(
    makeRepo(candidate),
    notifications,
    async () => { cancelled += 1; return candidate; },
    cutoffAt
  );
  assert.equal(res.expired.length, 1);
  assert.equal(cancelled, 1);
  assert.equal(sent[0].type, 'INTERVIEW_CONFIRM_TIMEOUT');
});

test('chưa gửi thư mời/link xác nhận (zalo_invite_at trống): vẫn hủy đúng T-30', async () => {
  // Lỗi thực tế: lịch chỉ được nhắc qua tick Zalo (tick gửi link RSVP nhưng
  // không ghi zalo_invite_at) -> trước đây bị bỏ sót tới lúc đánh Vắng PV.
  const candidate = makeCandidate({
    zalo_invite_at: undefined,
    zalo_invite_status: undefined,
    interview_reminder_key: '2026-11-12|10:00',
    interview_reminder_count: 2,
    interview_reminder_at: new Date(INTERVIEW_START - 30 * MINUTE).toISOString(),
  });
  const { notifications, sent } = makeNotifications();
  let cancelled = 0;
  const res = await interviewConfirmTimeoutTick(
    makeRepo(candidate),
    notifications,
    async () => { cancelled += 1; return candidate; },
    cutoffAt
  );
  assert.equal(res.expired.length, 1);
  assert.equal(cancelled, 1);
  assert.equal(sent[0].type, 'INTERVIEW_CONFIRM_TIMEOUT');
});

test('thư mời gửi LỖI/không có Zalo: vẫn tự hủy về Chờ xếp lịch', async () => {
  for (const zalo_invite_status of ['FAILED', 'NO_ZALO', 'NOT_FRIEND']) {
    const candidate = makeCandidate({ zalo_invite_status });
    const { notifications, sent } = makeNotifications();
    let cancelled = 0;
    const res = await interviewConfirmTimeoutTick(
      makeRepo(candidate),
      notifications,
      async () => { cancelled += 1; return candidate; },
      cutoffAt
    );
    assert.equal(res.expired.length, 1, `phải hủy khi trạng thái ${zalo_invite_status}`);
    assert.equal(cancelled, 1);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].type, 'INTERVIEW_CONFIRM_TIMEOUT');
  }
});

test('ứng viên vừa xác nhận trong lúc quét (cancel trả null): không báo nhầm', async () => {
  const candidate = makeCandidate();
  const { notifications, sent } = makeNotifications();
  const res = await interviewConfirmTimeoutTick(
    makeRepo(candidate),
    notifications,
    async () => null,
    cutoffAt
  );
  assert.equal(res.expired.length, 0);
  assert.equal(sent.length, 0);
});
