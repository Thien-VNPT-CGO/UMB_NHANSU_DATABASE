import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeEmployeeCode,
  normalizePhoneDigits,
  phoneMatches,
  roleFromLabel,
  verifyEmployeeIdentity,
  verifyPrivilegedRole,
} from '../src/services/support/identity.service.js';
import { parseAiResponse } from '../src/services/support/ai.client.js';
import { redactSecrets } from '../src/services/support/error-buffer.js';
import { splitTelegramText } from '../src/services/support/telegram.client.js';
import { collectSupportDiagnostics } from '../src/services/support/diagnostics.service.js';
import { listSupportAudit, recordSupportAudit } from '../src/services/support/support.store.js';
import {
  branchFromGroupTitle,
  buildWelcomeKeyboard,
  getEmployeeGroupIds,
  isHrFeedGroup,
  isInternalAutoProcessEnabled,
  supportSessionKey,
} from '../src/services/support/support-bot.service.js';

const EMPLOYEES = [
  {
    employee_id: 'emp-1',
    employee_code: 'UBM_NV000001',
    full_name: 'Nguyễn Văn A',
    phone_normalized: '0901234567',
    employment_status: 'OFFICIAL',
  },
  {
    employee_id: 'emp-2',
    employee_code: 'UBM_NV000002',
    full_name: 'Trần Thị B',
    phone_normalized: '0912345678',
    employment_status: 'TERMINATED',
  },
];

test('normalizeEmployeeCode: nhận nhiều cách nhập Mã NV', () => {
  assert.equal(normalizeEmployeeCode('000001'), 'UBM_NV000001');
  assert.equal(normalizeEmployeeCode('NV1'), 'UBM_NV000001');
  assert.equal(normalizeEmployeeCode('ubm_nv000001'), 'UBM_NV000001');
  assert.equal(normalizeEmployeeCode(' UBM_NV000123 '), 'UBM_NV000123');
});

test('phone: chuẩn hóa +84 và so khớp 9 số cuối', () => {
  assert.equal(normalizePhoneDigits('+84 901 234 567'), '0901234567');
  assert.equal(phoneMatches('0901234567', '+84901234567'), true);
  assert.equal(phoneMatches('0901234567', '0901234568'), false);
  assert.equal(phoneMatches('123', '0901234567'), false);
});

test('verifyEmployeeIdentity: đúng Mã NV + SĐT thì thành công', () => {
  const result = verifyEmployeeIdentity(EMPLOYEES, '000001', '0901234567');
  assert.equal(result.ok, true);
  assert.equal(result.employee?.employee_code, 'UBM_NV000001');
});

test('verifyEmployeeIdentity: sai SĐT / mã không tồn tại / đã nghỉ đều bị chặn', () => {
  assert.equal(verifyEmployeeIdentity(EMPLOYEES, '000001', '0909999999').reason, 'PHONE_MISMATCH');
  assert.equal(verifyEmployeeIdentity(EMPLOYEES, '000999', '0901234567').reason, 'EMPLOYEE_NOT_FOUND');
  assert.equal(verifyEmployeeIdentity(EMPLOYEES, '000002', '0912345678').reason, 'EMPLOYEE_TERMINATED');
});

test('roleFromLabel: nhận diện chức vụ tiếng Việt', () => {
  assert.equal(roleFromLabel('Kế toán'), 'FINANCE');
  assert.equal(roleFromLabel('ke toan'), 'FINANCE');
  assert.equal(roleFromLabel('Nhân sự'), 'HR');
  assert.equal(roleFromLabel('Giám đốc'), 'DIRECTOR');
  assert.equal(roleFromLabel('Admin'), 'ADMIN');
  assert.equal(roleFromLabel('Nhân viên'), null);
});

test('verifyPrivilegedRole: PIN cố định theo từng chức vụ', () => {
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
    assert.equal(verifyPrivilegedRole('Admin', '999999').ok, true);
    assert.equal(verifyPrivilegedRole('HR', '393939').ok, true);
    assert.equal(verifyPrivilegedRole('Kế toán', '686868').ok, true);
    assert.equal(verifyPrivilegedRole('Giám đốc', '898989').ok, true);
    assert.equal(verifyPrivilegedRole('Admin', '000000').reason, 'INVALID_ACCESS_CODE');
    assert.equal(verifyPrivilegedRole('Kế toán', '246810').reason, 'INVALID_ACCESS_CODE');
    assert.equal(verifyPrivilegedRole('Không rõ', '999999').reason, 'INVALID_ROLE');
  } finally {
    for (const key of keys) {
      const value = previous.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('verifyPrivilegedRole: env riêng ghi đè PIN mặc định', () => {
  const previous = process.env.SUPPORT_ACCESS_CODE_FINANCE;
  process.env.SUPPORT_ACCESS_CODE_FINANCE = '135790';
  try {
    assert.equal(verifyPrivilegedRole('Kế toán', '135790').ok, true);
    assert.equal(verifyPrivilegedRole('Kế toán', '686868').reason, 'INVALID_ACCESS_CODE');
  } finally {
    if (previous === undefined) delete process.env.SUPPORT_ACCESS_CODE_FINANCE;
    else process.env.SUPPORT_ACCESS_CODE_FINANCE = previous;
  }
});

test('parseAiResponse: đọc JSON thuần và JSON bọc code fence', () => {
  const plain = parseAiResponse(JSON.stringify({
    reply: 'Bạn kiểm tra lại ca làm giúp mình.',
    need_more_info: true,
    title: 'Lỗi chấm công',
    summary: 'Không check-in được',
    suspected_area: 'attendance',
    severity: 'high',
    root_cause_hypothesis: 'Sai ca',
    fix_plan: ['Kiểm tra ca', 'Thử lại'],
    verification_steps: ['Check-in lại'],
    requested_info: ['Mã ca'],
  }));
  assert.equal(plain.need_more_info, true);
  assert.equal(plain.suspected_area, 'ATTENDANCE');
  assert.equal(plain.severity, 'HIGH');
  assert.deepEqual(plain.fix_plan, ['Kiểm tra ca', 'Thử lại']);

  const fenced = parseAiResponse('```json\n{"reply":"Xin chào","need_more_info":false}\n```');
  assert.equal(fenced.reply, 'Xin chào');
  assert.equal(fenced.need_more_info, false);
});

test('parseAiResponse: model trả văn bản thường vẫn dùng được', () => {
  const result = parseAiResponse('Mình cần thêm ảnh chụp màn hình lỗi.');
  assert.equal(result.reply, 'Mình cần thêm ảnh chụp màn hình lỗi.');
  assert.equal(result.need_more_info, true);
});

test('redactSecrets: che token/key/password', () => {
  const text = 'token=123456789:AAFakeTokenFakeTokenFake sk-abcdefghijklmnop password=abc123';
  const redacted = redactSecrets(text);
  assert.equal(redacted.includes('AAFakeToken'), false);
  assert.equal(redacted.includes('sk-abcdefghijklmnop'), false);
  assert.equal(redacted.includes('abc123'), false);
  assert.equal(redactSecrets('SĐT 0901234567').includes('0901234567'), false);
});

test('splitTelegramText: chia nhỏ tin nhắn dài dưới 4096 ký tự', () => {
  const parts = splitTelegramText('a'.repeat(9000), 3900);
  assert.equal(parts.length, 3);
  assert.ok(parts.every(part => part.length <= 3900));
});

test('collectSupportDiagnostics: không ném lỗi khi adapter rỗng', () => {
  const result: any = collectSupportDiagnostics(null);
  assert.equal(result.app.name, 'UBM HR');
  assert.ok(Array.isArray(result.recent_errors));
  assert.ok(result.generated_at);
});

test('supportSessionKey: chat riêng dùng chat ID, nhóm tách phiên theo từng user', () => {
  assert.equal(supportSessionKey('123456', 'private', '111'), '123456');
  assert.equal(supportSessionKey('-1001234567890', 'supergroup', '111'), '-1001234567890:u111');
  assert.equal(supportSessionKey('-1001234567890', 'group', '222'), '-1001234567890:u222');
  assert.notEqual(
    supportSessionKey('-1001234567890', 'supergroup', '111'),
    supportSessionKey('-1001234567890', 'supergroup', '222'),
  );
  // Thiếu user ID (một số update đặc biệt) thì quay về khóa theo chat.
  assert.equal(supportSessionKey('-1001234567890', 'supergroup', ''), '-1001234567890');
});

test('branchFromGroupTitle: lấy số chi nhánh từ tên nhóm', () => {
  assert.equal(branchFromGroupTitle('Ủm Bò Milk AI - 130'), '130');
  assert.equal(branchFromGroupTitle('Ủm Bò Milk AI - 261'), '261');
  assert.equal(branchFromGroupTitle('Nhân Sự AI - Hỗ trợ 24/7'), '');
  assert.equal(branchFromGroupTitle('Nhóm chi nhánh: 45'), '45');
  assert.equal(branchFromGroupTitle(''), '');
});

test('getEmployeeGroupIds: mặc định dùng nhóm hỗ trợ, có thể ghi đè riêng', () => {
  const keys = ['SUPPORT_SUPPORT_GROUP_IDS', 'SUPPORT_EMPLOYEE_GROUP_IDS'];
  const previous = new Map(keys.map(key => [key, process.env[key]]));
  try {
    process.env.SUPPORT_SUPPORT_GROUP_IDS = '-100111,-100222';
    delete process.env.SUPPORT_EMPLOYEE_GROUP_IDS;
    assert.deepEqual(getEmployeeGroupIds(), ['-100111', '-100222']);

    process.env.SUPPORT_EMPLOYEE_GROUP_IDS = '-100333';
    assert.deepEqual(getEmployeeGroupIds(), ['-100333']);
  } finally {
    for (const key of keys) {
      const value = previous.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('buildWelcomeKeyboard: nhóm nhân viên chỉ có nút nhân viên theo chi nhánh', () => {
  const employee = buildWelcomeKeyboard({ employeeOnly: true, branch: '130' });
  const callbacks = employee.inline_keyboard.flat().map((button: any) => button.callback_data);
  assert.deepEqual(callbacks, ['id:employee', 'help:main', 'id:chat']);
  assert.ok(employee.inline_keyboard[0][0].text.includes('130'));
  assert.ok(!callbacks.includes('id:privileged'));

  const full = buildWelcomeKeyboard({});
  const fullCallbacks = full.inline_keyboard.flat().map((button: any) => button.callback_data);
  assert.ok(fullCallbacks.includes('id:employee'));
  assert.ok(fullCallbacks.includes('id:privileged'));

  const internal = buildWelcomeKeyboard({ internal: true });
  const internalCallbacks = internal.inline_keyboard.flat().map((button: any) => button.callback_data);
  assert.ok(internalCallbacks.includes('id:privileged'));
  assert.ok(!internalCallbacks.includes('id:employee'));
});

test('buildWelcomeKeyboard: kênh thông báo chỉ có nút trạng thái, không mở phiên báo lỗi', () => {
  const feed = buildWelcomeKeyboard({ feed: true });
  const callbacks = feed.inline_keyboard.flat().map((button: any) => button.callback_data);
  assert.deepEqual(callbacks, ['feed:status', 'help:main', 'id:chat']);
  assert.ok(!callbacks.includes('id:employee'));
  assert.ok(!callbacks.includes('id:privileged'));
});

test('isHrFeedGroup: nhận diện đúng chat ID kênh thông báo', () => {
  const previous = process.env.SUPPORT_HR_FEED_CHAT_ID;
  process.env.SUPPORT_HR_FEED_CHAT_ID = '-1005948491887';
  try {
    assert.equal(isHrFeedGroup('-1005948491887'), true);
    assert.equal(isHrFeedGroup('-1000000000000'), false);
    assert.equal(isHrFeedGroup(''), false);
  } finally {
    if (previous === undefined) delete process.env.SUPPORT_HR_FEED_CHAT_ID;
    else process.env.SUPPORT_HR_FEED_CHAT_ID = previous;
  }
});

test('isInternalAutoProcessEnabled: mặc định bật, tắt được bằng env', () => {
  const previous = process.env.SUPPORT_INTERNAL_AUTO_PROCESS;
  try {
    delete process.env.SUPPORT_INTERNAL_AUTO_PROCESS;
    assert.equal(isInternalAutoProcessEnabled(), true);
    process.env.SUPPORT_INTERNAL_AUTO_PROCESS = '0';
    assert.equal(isInternalAutoProcessEnabled(), false);
    process.env.SUPPORT_INTERNAL_AUTO_PROCESS = 'true';
    assert.equal(isInternalAutoProcessEnabled(), true);
  } finally {
    if (previous === undefined) delete process.env.SUPPORT_INTERNAL_AUTO_PROCESS;
    else process.env.SUPPORT_INTERNAL_AUTO_PROCESS = previous;
  }
});

test('audit: ghi và đọc lịch sử yêu cầu theo nhóm để đối chiếu', async () => {
  const chatId = `-100999${Date.now()}${Math.floor(Math.random() * 1000)}`;
  await recordSupportAudit({
    chat_id: chatId,
    sender_name: 'Nguyễn HR',
    role: 'HR',
    action: 'OPS_REQUEST',
    request: 'Bao nhiêu ứng viên hôm nay?',
    result: '12 ứng viên',
  });
  await recordSupportAudit({
    chat_id: chatId,
    sender_name: 'Nguyễn HR',
    role: 'HR',
    action: 'TICKET_AUTO_PROCESS',
    request: 'Lỗi chấm công',
    result: 'Đã xử lý tự động (APPROVED)',
    ticket_id: 'SUP-1',
  });

  const rows = await listSupportAudit({ chatId, limit: 10 });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].action, 'TICKET_AUTO_PROCESS');
  assert.equal(rows[0].ticket_id, 'SUP-1');
  assert.equal(rows[1].action, 'OPS_REQUEST');
  assert.ok(rows.every(row => row.audit_id && row.created_at && row.sender_name === 'Nguyễn HR'));

  const onlyTickets = await listSupportAudit({ chatId, action: 'ticket_auto_process', limit: 10 });
  assert.equal(onlyTickets.length, 1);
  assert.equal(onlyTickets[0].ticket_id, 'SUP-1');
});
