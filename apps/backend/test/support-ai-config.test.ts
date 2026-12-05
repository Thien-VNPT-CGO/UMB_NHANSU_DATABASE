import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GEMINI_DEFAULT_MODEL,
  GEMINI_OPENAI_BASE_URL,
  getAiBaseUrl,
  getAiKey,
  getAiModel,
  getAiReasoningEffort,
  isAiConfigured,
  isGeminiEndpoint,
} from '../src/services/support/ai.client.js';

const ENV_KEYS = [
  'SUPPORT_AI_API_KEY',
  'OPENAI_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_AI_API_KEY',
  'SUPPORT_AI_BASE_URL',
  'OPENAI_BASE_URL',
  'SUPPORT_AI_MODEL',
  'OPENAI_MODEL',
  'SUPPORT_AI_REASONING_EFFORT',
];

const GEMINI_KEY = 'AIzaSyDummyKeyForTest_1234567890';

/** Chạy test trong môi trường env sạch, tự khôi phục sau khi xong. */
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

test('getAiKey: ưu tiên SUPPORT_AI_API_KEY rồi OPENAI_API_KEY rồi GEMINI_API_KEY', () => {
  withEnv({ GEMINI_API_KEY: GEMINI_KEY }, () => {
    assert.equal(getAiKey(), GEMINI_KEY);
    assert.equal(isAiConfigured(), true);
  });
  withEnv({ OPENAI_API_KEY: 'sk-openai', GEMINI_API_KEY: GEMINI_KEY }, () => {
    assert.equal(getAiKey(), 'sk-openai');
  });
  withEnv({ SUPPORT_AI_API_KEY: 'sk-support', OPENAI_API_KEY: 'sk-openai' }, () => {
    assert.equal(getAiKey(), 'sk-support');
  });
  withEnv({}, () => {
    assert.equal(getAiKey(), '');
    assert.equal(isAiConfigured(), false);
  });
});

test('getAiBaseUrl/getAiModel: chỉ có key Gemini thì tự nhận diện', () => {
  withEnv({ GEMINI_API_KEY: GEMINI_KEY }, () => {
    assert.equal(getAiBaseUrl(), GEMINI_OPENAI_BASE_URL);
    assert.equal(isGeminiEndpoint(), true);
    assert.equal(getAiModel(), GEMINI_DEFAULT_MODEL);
  });
  withEnv({ OPENAI_API_KEY: 'sk-openai' }, () => {
    assert.equal(getAiBaseUrl(), 'https://api.openai.com/v1');
    assert.equal(isGeminiEndpoint(), false);
    assert.equal(getAiModel(), 'gpt-4o');
  });
});

test('getAiBaseUrl/getAiModel: cấu hình tường minh được ưu tiên', () => {
  withEnv({
    GEMINI_API_KEY: GEMINI_KEY,
    SUPPORT_AI_BASE_URL: 'https://api.groq.com/openai/v1/',
    SUPPORT_AI_MODEL: 'openai/gpt-oss-120b',
  }, () => {
    assert.equal(getAiBaseUrl(), 'https://api.groq.com/openai/v1');
    assert.equal(isGeminiEndpoint(), false);
    assert.equal(getAiModel(), 'openai/gpt-oss-120b');
  });
});

test('getAiReasoningEffort: Gemini mặc định low, có thể tắt bằng off', () => {
  withEnv({ GEMINI_API_KEY: GEMINI_KEY }, () => {
    assert.equal(getAiReasoningEffort(), 'low');
  });
  withEnv({ GEMINI_API_KEY: GEMINI_KEY, SUPPORT_AI_REASONING_EFFORT: 'off' }, () => {
    assert.equal(getAiReasoningEffort(), '');
  });
  withEnv({ OPENAI_API_KEY: 'sk-openai' }, () => {
    assert.equal(getAiReasoningEffort(), '');
  });
});
