import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildHrFeedMessage,
  formatVnDateTime,
  getHrFeedChatId,
  getHrFeedStats,
  isHrFeedEnabled,
} from '../src/services/support/hr-feed.service.js';

test('getHrFeedChatId: mặc định là nhóm thông báo vận hành -1005948491887', () => {
  const previous = process.env.SUPPORT_HR_FEED_CHAT_ID;
  try {
    delete process.env.SUPPORT_HR_FEED_CHAT_ID;
    assert.equal(getHrFeedChatId(), '-1005948491887');

    process.env.SUPPORT_HR_FEED_CHAT_ID = '-100999';
    assert.equal(getHrFeedChatId(), '-100999');
  } finally {
    if (previous === undefined) delete process.env.SUPPORT_HR_FEED_CHAT_ID;
    else process.env.SUPPORT_HR_FEED_CHAT_ID = previous;
  }
});

test('isHrFeedEnabled: cần token bot và có thể tắt bằng biến môi trường', () => {
  const keys = ['SUPPORT_HR_FEED_ENABLED', 'SUPPORT_TELEGRAM_BOT_TOKEN', 'TELEGRAM_BOT_TOKEN'];
  const previous = new Map(keys.map(key => [key, process.env[key]]));
  try {
    delete process.env.SUPPORT_TELEGRAM_BOT_TOKEN;
    delete process.env.TELEGRAM_BOT_TOKEN;
    process.env.SUPPORT_HR_FEED_ENABLED = '1';
    assert.equal(isHrFeedEnabled(), false);

    process.env.SUPPORT_TELEGRAM_BOT_TOKEN = '123:abc';
    assert.equal(isHrFeedEnabled(), true);

    process.env.SUPPORT_HR_FEED_ENABLED = '0';
    assert.equal(isHrFeedEnabled(), false);
  } finally {
    for (const key of keys) {
      const value = previous.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('formatVnDateTime: đổi UTC sang giờ Việt Nam dd/mm/yyyy hh:mm', () => {
  assert.equal(formatVnDateTime(new Date('2026-12-04T08:05:00.000Z')), '04/12/2026 15:05');
});

test('buildHrFeedMessage: có tiêu đề, người liên quan, chi nhánh và escape HTML', () => {
  const text = buildHrFeedMessage({
    category: 'SHIFT',
    title: 'Yêu cầu đổi ca mới',
    person: { name: 'Nguyễn <A>', code: 'NV001', branch: 'CN130' },
    lines: ['Ca 1 ngày 05/12/2026', 'Ghi chú: A & B'],
    occurredAt: new Date('2026-12-04T08:05:00.000Z'),
  });

  assert.ok(text.includes('🤖 <b>UBM HR</b>'));
  assert.ok(text.includes('🔁 <b>Yêu cầu đổi ca mới</b>'));
  assert.ok(text.includes('<blockquote>'));
  assert.ok(text.includes('Nguyễn &lt;A&gt;'));
  assert.ok(text.includes('NV001'));
  assert.ok(text.includes('CN130'));
  assert.ok(text.includes('A &amp; B'));
  assert.ok(text.includes('04/12/2026 15:05'));
  assert.ok(!text.includes('<A>'));
});

test('getHrFeedStats: trả đủ số liệu vận hành cho Admin', () => {
  const stats = getHrFeedStats();
  assert.equal(typeof stats.sent, 'number');
  assert.equal(typeof stats.failed, 'number');
  assert.equal(typeof stats.queued, 'number');
  assert.equal(typeof stats.lastSentAt, 'number');
  assert.equal(typeof stats.lastTitle, 'string');
  assert.equal(typeof stats.lastError, 'string');
  assert.equal(typeof stats.enabled, 'boolean');
  assert.equal(stats.chatId, getHrFeedChatId());
});

test('buildHrFeedMessage: không có người/chi nhánh vẫn hợp lệ', () => {
  const text = buildHrFeedMessage({
    category: 'SCHEDULE',
    title: 'Lịch làm việc đã được phát hành',
    occurredAt: new Date('2026-12-04T08:05:00.000Z'),
  });
  assert.ok(text.includes('📢 <b>Lịch làm việc đã được phát hành</b>'));
  assert.ok(!text.includes('👤'));
  assert.ok(!text.includes('🏬'));
});
