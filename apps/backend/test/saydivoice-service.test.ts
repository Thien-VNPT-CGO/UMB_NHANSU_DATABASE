import test from 'node:test';
import assert from 'node:assert/strict';
import { SaydivoiceService, SaydiVoiceError } from '../src/services/saydivoice.service.js';

const originalFetch = globalThis.fetch;

function restoreFetch() {
  globalThis.fetch = originalFetch;
}

function setSaydiEnv(key = 'sv_live_test') {
  process.env.SAYDI_API_KEY = key;
  process.env.SAYDI_VOICE_ID = 'vi-adam';
  process.env.SAYDI_BASE_URL = 'https://voice.saydi.ai/api';
  process.env.SAYDI_ENABLED = '1';
}

test('synthesize gọi đúng endpoint, trả audio bytes và đọc header SaydiVoice', async () => {
  setSaydiEnv();
  let capturedUrl = '';
  let capturedBody: any = null;
  globalThis.fetch = (async (url: any, init: any) => {
    capturedUrl = String(url);
    capturedBody = JSON.parse(String(init?.body || '{}'));
    return new Response(Buffer.from([1, 2, 3, 4]), {
      status: 200,
      headers: {
        'content-type': 'audio/mpeg',
        'x-ov-voice': 'vi-adam',
        'x-ov-chars': '42',
        'x-audio-duration': '3.2',
      },
    });
  }) as any;

  try {
    const service = new SaydivoiceService();
    const result = await service.synthesize({ text: 'Xin chào, đây là thông báo thử.' });
    assert.equal(capturedUrl, 'https://voice.saydi.ai/api/v1/audio/speech');
    assert.equal(capturedBody.voice, 'vi-adam');
    assert.equal(capturedBody.input, 'Xin chào, đây là thông báo thử.');
    assert.equal(capturedBody.response_format, 'mp3');
    assert.equal(result.buffer.length, 4);
    assert.equal(result.mime, 'audio/mpeg');
    assert.equal(result.characters, 42);
    assert.equal(result.audioDuration, 3.2);
  } finally {
    restoreFetch();
  }
});

test('synthesize thử lại 1 lần khi gặp 429 theo Retry-After', async () => {
  setSaydiEnv();
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    if (calls === 1) {
      return new Response(JSON.stringify({ error: { message: 'rate limited' } }), {
        status: 429,
        headers: { 'content-type': 'application/json', 'retry-after': '0' },
      });
    }
    return new Response(Buffer.from('ok'), { status: 200, headers: { 'content-type': 'audio/mpeg' } });
  }) as any;

  try {
    const service = new SaydivoiceService();
    const result = await service.synthesize({ text: 'Thử lại.' });
    assert.equal(calls, 2);
    assert.equal(result.buffer.toString(), 'ok');
  } finally {
    restoreFetch();
  }
});

test('synthesize ném lỗi kèm message JSON khi SaydiVoice trả lỗi', async () => {
  setSaydiEnv();
  globalThis.fetch = (async () => new Response(JSON.stringify({
    error: { message: 'Nội dung quá dài', code: 'insufficient_quota' },
  }), {
    status: 402,
    headers: { 'content-type': 'application/json' },
  })) as any;

  try {
    const service = new SaydivoiceService();
    await assert.rejects(
      () => service.synthesize({ text: 'Xin chào.' }),
      (err: any) => err instanceof SaydiVoiceError && err.status === 402 && /Nội dung quá dài/.test(err.message),
    );
  } finally {
    restoreFetch();
  }
});

test('synthesize báo lỗi rõ khi chưa cấu hình SAYDI_API_KEY', async () => {
  setSaydiEnv('');
  try {
    const service = new SaydivoiceService();
    assert.equal(service.isEnabled(), false);
    await assert.rejects(
      () => service.synthesize({ text: 'Xin chào.' }),
      (err: any) => err instanceof SaydiVoiceError && err.code === 'SAYDI_NOT_CONFIGURED',
    );
  } finally {
    restoreFetch();
  }
});

test('listVoices chuẩn hoá dữ liệu và bỏ giọng thiếu voice_id', async () => {
  setSaydiEnv();
  globalThis.fetch = (async () => new Response(JSON.stringify([
    { voice_id: 'vi-adam', display_name: 'Adam', language: 'vi' },
    { display_name: 'Thiếu mã giọng' },
  ]), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })) as any;

  try {
    const service = new SaydivoiceService();
    const voices = await service.listVoices({ force: true });
    assert.equal(voices.length, 1);
    assert.equal(voices[0].voice_id, 'vi-adam');
    assert.equal(voices[0].display_name, 'Adam');
  } finally {
    restoreFetch();
  }
});
