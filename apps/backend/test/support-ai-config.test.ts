import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GEMINI_DEFAULT_MODEL,
  GEMINI_OPENAI_BASE_URL,
  getAiBaseUrl,
  getAiKey,
  getAiModel,
  getAiReasoningEffort,
  getOpsAiModel,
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
  'SUPPORT_OPS_AI_MODEL',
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

/** Bản async của withEnv (dùng cho test gọi network/mock fetch). */
async function withEnvAsync(env: Record<string, string>, run: () => Promise<void>) {
  const saved: Record<string, string | undefined> = {};
  for (const key of ENV_KEYS) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
  Object.assign(process.env, env);
  try {
    await run();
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
  // Key Gemini mới (Google AI Studio) có dạng "AQ....".
  withEnv({ SUPPORT_AI_API_KEY: 'AQ.Ab8RN6JexampleKeyForTest1234567890' }, () => {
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

test('getOpsAiModel: model riêng cho trợ lý vận hành', () => {
  withEnv({ GEMINI_API_KEY: GEMINI_KEY }, () => {
    assert.equal(getOpsAiModel(), GEMINI_DEFAULT_MODEL);
  });
  withEnv({ GEMINI_API_KEY: GEMINI_KEY, SUPPORT_OPS_AI_MODEL: 'gemini-3.5-flash-lite' }, () => {
    assert.equal(getOpsAiModel(), 'gemini-3.5-flash-lite');
  });
});

test('chatCompletionRaw: tự thử lại khi gặp 503 rồi thành công', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    if (calls < 3) {
      return new Response('{"error":{"message":"model overloaded"}}', {
        status: 503,
        headers: { 'content-type': 'application/json', 'retry-after': '0.01' },
      });
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    await withEnvAsync({
      SUPPORT_AI_API_KEY: 'sk-test',
      SUPPORT_AI_BASE_URL: 'https://example.test/v1',
    }, async () => {
      const { chatCompletionRaw } = await import('../src/services/support/ai.client.js');
      const data: any = await chatCompletionRaw({ model: 'test', messages: [] });
      assert.equal(data.choices[0].message.content, 'OK');
      assert.equal(calls, 3);
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('chatCompletionRaw: lỗi 400 không thử lại', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return new Response('{"error":{"message":"bad request"}}', {
      status: 400,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    await withEnvAsync({
      SUPPORT_AI_API_KEY: 'sk-test',
      SUPPORT_AI_BASE_URL: 'https://example.test/v1',
    }, async () => {
      const { chatCompletionRaw } = await import('../src/services/support/ai.client.js');
      await assert.rejects(() => chatCompletionRaw({ model: 'test', messages: [] }), /bad request/);
      assert.equal(calls, 1);
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});
