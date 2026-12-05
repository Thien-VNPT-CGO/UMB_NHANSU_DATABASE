import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildHrFeedMessage,
  formatVnDateTime,
  getHrFeedChatId,
  getHrFeedStats,
  isHrFeedEnabled,
  notifyHrFeedFromNotification,
  __resetHrFeedForTests,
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

test('buildHrFeedMessage: fields hiển thị từng dòng nhãn/giá trị rõ ràng + escape HTML', () => {
  const text = buildHrFeedMessage({
    category: 'SHIFT',
    title: 'Đồng Nghiệp Đã Nhận Đổi Ca',
    fields: [
      { label: '👤 Người nhận đổi', value: 'Trần Thị B (NV002)' },
      { label: '🕘 Ca nhận', value: 'Ca 1 (07:00–12:00) · 05/12/2026' },
      { label: '🏬 Chi nhánh', value: 'Ụm Bò Milk <Q1>' },
      { label: '📌 Trạng thái', value: 'Hoàn tất' },
    ],
    occurredAt: new Date('2026-12-04T08:05:00.000Z'),
  });

  assert.ok(text.includes('🔁 <b>Đồng Nghiệp Đã Nhận Đổi Ca</b>'));
  assert.ok(text.includes('<b>👤 Người nhận đổi:</b> Trần Thị B (NV002)'));
  assert.ok(text.includes('<b>🕘 Ca nhận:</b> Ca 1 (07:00–12:00) · 05/12/2026'));
  assert.ok(text.includes('Ụm Bò Milk &lt;Q1&gt;'));
  assert.ok(!text.includes('<Q1>'));
  assert.ok(text.includes('<blockquote>'));
});

test('notifyHrFeedFromNotification: dùng fields chi tiết, không chèn câu tóm tắt trùng', async () => {
  const keys = ['SUPPORT_TELEGRAM_BOT_TOKEN', 'TELEGRAM_BOT_TOKEN', 'SUPPORT_HR_FEED_ENABLED', 'SUPPORT_HR_FEED_CHAT_ID'];
  const previous = new Map(keys.map(key => [key, process.env[key]]));
  const sent: string[] = [];
  try {
    process.env.SUPPORT_TELEGRAM_BOT_TOKEN = '123:test';
    process.env.SUPPORT_HR_FEED_ENABLED = '1';
    __resetHrFeedForTests(async (_chatId, text) => {
      sent.push(text);
      return { ok: true };
    });

    notifyHrFeedFromNotification({
      type: 'SWAP',
      title: '🤝 Đồng Nghiệp Đã Nhận Đổi Ca',
      message: 'Câu tóm tắt chung không được lặp lại',
      metadata: {
        swapId: 'SW1',
        hrFeed: {
          category: 'SHIFT',
          title: 'Đồng Nghiệp Đã Nhận Đổi Ca',
          fields: [
            { label: '👤 Người nhận đổi', value: 'Trần Thị B (NV002)' },
            { label: '📌 Trạng thái', value: 'Hoàn tất' },
          ],
          dedupeKey: 'test:rich-fields',
        },
      },
    });

    for (let i = 0; i < 100 && sent.length === 0; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }

    assert.equal(sent.length, 1);
    assert.ok(sent[0].includes('<b>👤 Người nhận đổi:</b> Trần Thị B (NV002)'));
    assert.ok(sent[0].includes('<b>📌 Trạng thái:</b> Hoàn tất'));
    assert.ok(!sent[0].includes('Câu tóm tắt chung'));
  } finally {
    __resetHrFeedForTests();
    for (const key of keys) {
      const value = previous.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
