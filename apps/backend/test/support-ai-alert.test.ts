import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AI_FAILURE_LABELS,
  aiAlertCooldownMs,
  buildAiOutageAlert,
  classifyAiFailure,
  resetAiAlertState,
  shouldSendAiAlert,
} from '../src/services/support/ai-alert.js';
import { getAiAlertChatIds } from '../src/services/support/support-bot.service.js';

const ENV_KEYS = [
  'SUPPORT_AI_ALERT_CHAT_ID',
  'SUPPORT_AI_ALERT_COOLDOWN_MINUTES',
  'SUPPORT_INTERNAL_GROUP_IDS',
  'SUPPORT_ADMIN_CHAT_IDS',
  'ALERT_TELEGRAM_CHAT_ID',
  'TELEGRAM_ADMIN_CHAT_ID',
];

function withEnv(env: Record<string, string>, run: () => void) {
  const saved: Record<string, string | undefined> = {};
  for (const key of ENV_KEYS) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
  Object.assign(process.env, env);
  try {
    run();
  } finally {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key] as string;
    }
  }
}

test('classifyAiFailure: nhận đúng loại lỗi AI', () => {
  assert.equal(classifyAiFailure('You have no credits remaining'), 'quota');
  assert.equal(classifyAiFailure('HTTP 429 Too Many Requests'), 'quota');
  assert.equal(classifyAiFailure('RESOURCE_EXHAUSTED: quota exceeded'), 'quota');
  assert.equal(classifyAiFailure('HTTP 503'), 'overload');
  assert.equal(classifyAiFailure('The model is overloaded. Please try again later.'), 'overload');
  assert.equal(classifyAiFailure('fetch failed'), 'overload');
  assert.equal(classifyAiFailure('AI_NOT_CONFIGURED'), 'config');
  assert.equal(classifyAiFailure('API key not valid. Please pass a valid API key.'), 'config');
  assert.equal(classifyAiFailure('something odd happened'), 'other');
  assert.equal(classifyAiFailure(''), 'other');
});

test('shouldSendAiAlert: chống spam theo loại lỗi', () => {
  resetAiAlertState();
  withEnv({ SUPPORT_AI_ALERT_COOLDOWN_MINUTES: '30' }, () => {
    const t0 = 1_000_000;
    assert.equal(shouldSendAiAlert('quota', t0), true);
    assert.equal(shouldSendAiAlert('quota', t0 + 60_000), false);
    assert.equal(shouldSendAiAlert('quota', t0 + 30 * 60_000), true);
    // Loại lỗi khác có bộ đếm riêng.
    assert.equal(shouldSendAiAlert('overload', t0 + 60_000), true);
    // Lỗi không rõ loại thì không báo.
    assert.equal(shouldSendAiAlert('other', t0), false);
  });
});

test('aiAlertCooldownMs: mặc định 30 phút, tối thiểu 5 phút', () => {
  withEnv({}, () => assert.equal(aiAlertCooldownMs(), 30 * 60_000));
  withEnv({ SUPPORT_AI_ALERT_COOLDOWN_MINUTES: '10' }, () => assert.equal(aiAlertCooldownMs(), 10 * 60_000));
  withEnv({ SUPPORT_AI_ALERT_COOLDOWN_MINUTES: '1' }, () => assert.equal(aiAlertCooldownMs(), 5 * 60_000));
});

test('buildAiOutageAlert: đủ thông tin, escape HTML, không lộ key', () => {
  const text = buildAiOutageAlert({
    kind: 'overload',
    error: 'HTTP 503 <script>',
    source: 'OPS',
    model: 'gemini-4-hydrogen',
    opsModel: 'gemini-3.5-flash-lite',
    now: Date.UTC(2026, 11, 5, 1, 30, 0),
  });
  assert.match(text, /CẦN KEY \/ HẠN MỨC MỚI/);
  assert.match(text, /Trợ lý vận hành \(\/hoi\)/);
  assert.match(text, new RegExp(AI_FAILURE_LABELS.overload.replace(/[()]/g, '\\$&')));
  assert.match(text, /gemini-3\.5-flash-lite/);
  assert.match(text, /gemini-4-hydrogen/);
  assert.match(text, /05 12 2026|2026-12-05/);
  assert.match(text, /&lt;script&gt;/);
  assert.doesNotMatch(text, /<script>/);
  assert.match(text, /API key mới/);
});

test('getAiAlertChatIds: ưu tiên cấu hình riêng, mặc định nhóm Nội bộ', () => {
  withEnv({ SUPPORT_AI_ALERT_CHAT_ID: '-100111, -100222' }, () => {
    assert.deepEqual(getAiAlertChatIds(), ['-100111', '-100222']);
  });
  withEnv({}, () => {
    assert.deepEqual(getAiAlertChatIds(), ['-1005636670982']);
  });
  withEnv({ SUPPORT_INTERNAL_GROUP_IDS: '-100999' }, () => {
    assert.deepEqual(getAiAlertChatIds(), ['-100999']);
  });
});
