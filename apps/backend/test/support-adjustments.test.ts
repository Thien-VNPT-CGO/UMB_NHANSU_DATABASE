import test from 'node:test';
import assert from 'node:assert/strict';
import {
  adjustmentIncidentDate,
  adjustmentKindMeta,
  adjustmentReasonBody,
  buildAdjustmentKeyboard,
  formatAdjustmentCard,
  formatAdjustmentPinPrompt,
  formatAdjustmentResultCard,
  formatMinutes,
  formatPayrollAutoApproveCard,
  formatVnd,
} from '../src/services/support/adjustment-notify.js';
import { verifyAnyPrivilegedPin } from '../src/services/support/identity.service.js';

const ADJ = {
  adjustment_id: 'ADJ_1712345678901_123',
  assignment_id: 'SHIFT_1',
  employee_id: 'emp-1',
  branch_id: 'CN130',
  reason: '[BU_CONG_NGAY] 2026-12-01: Quên check-in buổi sáng <script>alert(1)</script>',
  minutes_requested: 90,
  minutes_approved: 0,
  points_charged: 5,
  status: 'PENDING',
  evidence_drive_id: '1AbCdEfGhIjKlMnOp',
  created_at: '2026-12-01T01:30:00.000Z',
  shift_code: 'CA1',
  shift_date: '2026-12-01',
  shift_start_at: '2026-12-01T08:00:00+07:00',
  shift_end_at: '2026-12-01T17:00:00+07:00',
};

test('adjustmentKindMeta: nhận loại phiếu từ tiền tố và fallback theo nội dung', () => {
  assert.equal(adjustmentKindMeta('[QUEN_CHECKIN] 2026-12-01').label, 'Quên check-in');
  assert.equal(adjustmentKindMeta('[QUEN_CHECKOUT] 2026-12-01').label, 'Quên check-out');
  assert.equal(adjustmentKindMeta('[LOI_GPS] 2026-12-01').label, 'Lỗi GPS');
  assert.equal(adjustmentKindMeta('[BU_CONG_NGAY] 2026-12-01').label, 'Bù công ngày');
  assert.equal(adjustmentKindMeta('BU_CONG_NGAY 2026-12-01').label, 'Bù công ngày');
  assert.equal(adjustmentKindMeta('Không rõ').label, 'Điều chỉnh công');
});

test('adjustmentIncidentDate/adjustmentReasonBody: bỏ tiền tố và lấy đúng ngày', () => {
  assert.equal(adjustmentIncidentDate(ADJ), '2026-12-01');
  assert.equal(
    adjustmentIncidentDate({ reason: '[QUEN_CHECKIN] 2026-11-30: Quên chấm công' }),
    '2026-11-30',
  );
  assert.equal(adjustmentReasonBody(ADJ.reason), 'Quên check-in buổi sáng <script>alert(1)</script>');
});

test('formatMinutes/formatVnd: định dạng thân thiện', () => {
  assert.equal(formatMinutes(45), '45 phút');
  assert.equal(formatMinutes(90), '1 giờ 30 phút (90 phút)');
  assert.equal(formatMinutes(120), '2 giờ (120 phút)');
  assert.equal(formatVnd(1234567), '1.234.567 đ');
  assert.equal(formatVnd('abc'), '0 đ');
});

test('formatAdjustmentCard: đủ trường, có mã phiếu và escape HTML', () => {
  const text = formatAdjustmentCard(ADJ, {
    full_name: 'Nguyễn Văn A',
    employee_code: 'UBM_NV000001',
    branch_name: 'Đầm Bá Milk - 130',
  });
  assert.ok(text.includes('PHIẾU ĐIỀU CHỈNH CÔNG'));
  assert.ok(text.includes('Nguyễn Văn A'));
  assert.ok(text.includes('UBM_NV000001'));
  assert.ok(text.includes('Đầm Bá Milk - 130'));
  assert.ok(text.includes('CA1'));
  assert.ok(text.includes('1 giờ 30 phút (90 phút)'));
  assert.ok(text.includes('5 điểm'));
  assert.ok(text.includes('ADJ_1712345678901_123'));
  assert.ok(text.includes('Có ảnh đính kèm'));
  assert.ok(!text.includes('<script>'));
  assert.ok(text.includes('&lt;script&gt;'));

  // Ảnh chỉ còn trên đĩa/Drive (mã DRV_LOCAL_*) vẫn phải báo có ảnh.
  const diskPhoto = formatAdjustmentCard(
    { ...ADJ, evidence_drive_id: 'DRV_LOCAL_1712345678901', has_photo: true },
    null,
  );
  assert.ok(diskPhoto.includes('Có ảnh đính kèm'));
});

test('buildAdjustmentKeyboard: callback duyệt/từ chối/chi tiết đúng mã phiếu', () => {
  const keyboard = buildAdjustmentKeyboard('ADJ_1');
  const callbacks = keyboard.inline_keyboard.flat().map((button: any) => button.callback_data);
  assert.deepEqual(callbacks, ['adj:approve:ADJ_1', 'adj:reject:ADJ_1', 'adj:detail:ADJ_1']);
});

test('formatAdjustmentPinPrompt/formatAdjustmentResultCard: không lộ PIN và hiện đúng kết quả', () => {
  const prompt = formatAdjustmentPinPrompt(ADJ, 'APPROVED', 'Chị Kế toán');
  assert.ok(prompt.includes('NHẬP PIN'));
  assert.ok(prompt.includes('Chị Kế toán'));
  assert.ok(!prompt.includes('999999'));
  assert.ok(!prompt.includes('686868'));

  const approved = formatAdjustmentResultCard(ADJ, 'APPROVED', 'Kế toán', 'Chị Kế toán', 'OK');
  assert.ok(approved.includes('PHIẾU ĐÃ ĐƯỢC DUYỆT'));
  assert.ok(approved.includes('Kế toán'));
  assert.ok(approved.includes('OK'));

  const rejected = formatAdjustmentResultCard(ADJ, 'REJECTED', 'HR', 'Anh HR', 'Thiếu ảnh');
  assert.ok(rejected.includes('PHIẾU BỊ TỪ CHỐI'));
  assert.ok(rejected.includes('Thiếu ảnh'));
});

test('formatPayrollAutoApproveCard: tóm tắt kỳ lương và số tiền', () => {
  const text = formatPayrollAutoApproveCard({
    period: '2026-12',
    slipCount: 42,
    autoApproved: 40,
    totalNet: 123456789,
    actorName: 'Kế toán trưởng',
    branchScope: 'ALL',
  });
  assert.ok(text.includes('LƯƠNG ĐÃ ĐƯỢC TỰ ĐỘNG DUYỆT'));
  assert.ok(text.includes('Tháng 12/2026'));
  assert.ok(text.includes('42 phiếu'));
  assert.ok(text.includes('40 phiếu'));
  assert.ok(text.includes('123.456.789 đ'));
  assert.ok(text.includes('Kế toán trưởng'));
});

test('verifyAnyPrivilegedPin: nhận đúng PIN của cả 4 chức vụ, từ chối PIN lạ', () => {
  const keys = [
    'SUPPORT_ACCESS_CODE_ADMIN',
    'SUPPORT_ACCESS_CODE_HR',
    'SUPPORT_ACCESS_CODE_FINANCE',
    'SUPPORT_ACCESS_CODE_DIRECTOR',
    'SUPPORT_PRIVILEGED_ACCESS_CODE',
  ];
  const previous = new Map(keys.map(key => [key, process.env[key]]));
  for (const key of keys) delete process.env[key];
  try {
    assert.equal(verifyAnyPrivilegedPin('999999').role, 'ADMIN');
    assert.equal(verifyAnyPrivilegedPin('393939').role, 'HR');
    assert.equal(verifyAnyPrivilegedPin('686868').role, 'FINANCE');
    assert.equal(verifyAnyPrivilegedPin('898989').role, 'DIRECTOR');
    assert.equal(verifyAnyPrivilegedPin('000000').ok, false);
    assert.equal(verifyAnyPrivilegedPin('').ok, false);
  } finally {
    for (const key of keys) {
      const value = previous.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
