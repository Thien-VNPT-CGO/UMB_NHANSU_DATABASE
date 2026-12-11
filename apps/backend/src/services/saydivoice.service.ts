import fs from 'fs';
import path from 'path';

/**
 * SaydiVoice API — chuyển văn bản thành giọng nói tiếng Việt.
 *
 * Tài liệu chính thức: https://voice.saydi.ai/llms-full.txt
 * Endpoint dùng trong hệ thống: POST {SAYDI_BASE_URL}/v1/audio/speech
 *
 * Nguyên tắc:
 *  - Khoá đọc từ biến môi trường SAYDI_API_KEY, không hardcode trong code.
 *  - Thành công trả về audio bytes; JSON là lỗi.
 *  - Gặp 429 thì chờ theo header Retry-After rồi thử lại 1 lần.
 */

const DEFAULT_BASE_URL = 'https://voice.saydi.ai/api';
const DEFAULT_VOICE_ID = 'vi-adam';
const DEFAULT_MODEL = 'tts-1';
const MAX_INPUT_CHARS = 4096;
const VOICE_CACHE_TTL_MS = 10 * 60_000;

export type SaydiVoiceFormat = 'mp3' | 'wav' | 'opus' | 'flac' | 'pcm' | 'aac';

export interface SaydiVoiceItem {
  voice_id: string;
  display_name: string;
  name?: string;
  gender?: string;
  language?: string;
  locale?: string;
  use_case?: string;
  featured?: boolean;
  usage_count?: number;
}

export interface SaydiSynthesizeInput {
  text: string;
  voiceId?: string;
  format?: SaydiVoiceFormat;
  speed?: number;
  model?: string;
}

export interface SaydiAudioResult {
  buffer: Buffer;
  mime: string;
  voiceId: string;
  characters: number;
  audioDuration?: number;
  generationTime?: number;
}

export class SaydiVoiceError extends Error {
  status: number;
  code?: string;
  retryAfterSeconds?: number;

  constructor(message: string, options: { status?: number; code?: string; retryAfterSeconds?: number } = {}) {
    super(message);
    this.name = 'SaydiVoiceError';
    this.status = options.status || 0;
    this.code = options.code;
    this.retryAfterSeconds = options.retryAfterSeconds;
  }
}

function trimTrailingSlash(value: string): string {
  return value.replace(/\/+$/, '');
}

function numberHeader(value: string | null): number | undefined {
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function audioMimeOf(format?: string, responseType?: string | null): string {
  const type = String(responseType || '').split(';')[0].trim().toLowerCase();
  if (type.startsWith('audio/')) return type;
  switch (String(format || 'mp3').toLowerCase()) {
    case 'wav': return 'audio/wav';
    case 'opus': return 'audio/opus';
    case 'flac': return 'audio/flac';
    case 'pcm': return 'audio/pcm';
    case 'aac': return 'audio/aac';
    default: return 'audio/mpeg';
  }
}

/** Xoá emoji/link/markdown để giọng đọc tự nhiên hơn, giới hạn 4096 ký tự. */
export function notificationSpeechText(title?: unknown, summary?: unknown): string {
  const clean = (value: unknown): string => String(value ?? '')
    // Bỏ URL (SaydiVoice sẽ đọc từng ký tự rất khó nghe).
    .replace(/https?:\/\/\S+/gi, ' ')
    // Bỏ ký hiệu markdown/trang trí thường gặp.
    .replace(/[*_`#>|]+/g, ' ')
    // Bỏ emoji & pictograph.
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const text = [clean(title), clean(summary)].filter(Boolean).join('. ');
  return text.slice(0, MAX_INPUT_CHARS).trim();
}

/** Câu lỗi tiếng Việt thân thiện để UI hiển thị trực tiếp. */
export function toVietnameseSaydiError(err: any): string {
  const status = Number(err?.status || 0);
  const code = String(err?.code || '');
  if (code === 'SAYDI_NOT_CONFIGURED') {
    return 'Chưa cấu hình SAYDI_API_KEY trên máy chủ. Vui lòng thêm khoá SaydiVoice vào file .env rồi khởi động lại backend.';
  }
  if (status === 401 || status === 403) {
    return 'Khoá SaydiVoice không hợp lệ hoặc đã bị thu hồi. Vui lòng kiểm tra lại SAYDI_API_KEY.';
  }
  if (status === 402 || code === 'insufficient_quota' || code === 'voice_limit_reached') {
    return 'Tài khoản SaydiVoice đã hết hạn mức tháng này. Vui lòng nâng cấp gói hoặc kiểm tra lại hạn mức.';
  }
  if (status === 429) {
    return 'SaydiVoice đang giới hạn tần suất. Vui lòng thử lại sau ít phút.';
  }
  if (status >= 500) {
    return 'SaydiVoice tạm thời gặp sự cố. Vui lòng thử lại sau ít phút.';
  }
  const detail = String(err?.message || '').trim();
  if (detail && !/^HTTP \d+/.test(detail)) return detail;
  return 'Không tạo được giọng đọc từ SaydiVoice. Vui lòng thử lại.';
}

export class SaydivoiceService {
  private voiceCache?: { at: number; voices: SaydiVoiceItem[] };

  get apiKey(): string {
    return String(process.env.SAYDI_API_KEY || '').trim();
  }

  get baseUrl(): string {
    return trimTrailingSlash(String(process.env.SAYDI_BASE_URL || DEFAULT_BASE_URL).trim() || DEFAULT_BASE_URL);
  }

  get defaultVoiceId(): string {
    return String(process.env.SAYDI_VOICE_ID || process.env.SAYDI_DEFAULT_VOICE || DEFAULT_VOICE_ID).trim() || DEFAULT_VOICE_ID;
  }

  get defaultModel(): string {
    return String(process.env.SAYDI_MODEL || DEFAULT_MODEL).trim() || DEFAULT_MODEL;
  }

  get defaultFormat(): SaydiVoiceFormat {
    const format = String(process.env.SAYDI_AUDIO_FORMAT || 'mp3').trim().toLowerCase() as SaydiVoiceFormat;
    return (['mp3', 'wav', 'opus', 'flac', 'pcm', 'aac'] as string[]).includes(format) ? format : 'mp3';
  }

  get timeoutMs(): number {
    const n = Number(process.env.SAYDI_TIMEOUT_MS);
    return Number.isFinite(n) && n >= 5_000 ? n : 120_000;
  }

  /** Bật ngầm định khi có API key; có thể tắt rõ ràng bằng SAYDI_ENABLED=0. */
  isEnabled(): boolean {
    if (String(process.env.SAYDI_ENABLED || '').trim() === '0') return false;
    return !!this.apiKey;
  }

  async listVoices(options: { lang?: string; limit?: number; force?: boolean } = {}): Promise<SaydiVoiceItem[]> {
    const lang = String(options.lang || 'vi').trim();
    const limit = Math.max(1, Math.min(200, Number(options.limit) || 60));
    const cacheKey = `${lang}:${limit}`;

    // Chỉ cache danh sách mặc định (vi) để tránh trả nhầm danh sách theo ngôn ngữ khác.
    if (!options.force && lang === 'vi' && limit >= 60 && this.voiceCache && Date.now() - this.voiceCache.at < VOICE_CACHE_TTL_MS) {
      return this.voiceCache.voices;
    }

    const qs = new URLSearchParams({ lang, limit: String(limit) });
    const res = await this.request(`/samples?${qs.toString()}`, { method: 'GET' });
    if (!res.ok) await this.throwResponseError(res);
    const data = await res.json().catch(() => null);
    const voices = Array.isArray(data) ? data : [];
    const normalized: SaydiVoiceItem[] = voices
      .map((v: any) => ({
        voice_id: String(v?.voice_id || v?.name || '').trim(),
        display_name: String(v?.display_name || v?.name || v?.voice_id || '').trim(),
        name: v?.name ? String(v.name) : undefined,
        gender: v?.gender ? String(v.gender) : undefined,
        language: v?.language ? String(v.language) : undefined,
        locale: v?.locale ? String(v.locale) : undefined,
        use_case: v?.use_case ? String(v.use_case) : undefined,
        featured: !!v?.featured,
        usage_count: Number(v?.usage_count) || 0,
      }))
      .filter((v: SaydiVoiceItem) => !!v.voice_id);

    if (lang === 'vi' && limit >= 60) this.voiceCache = { at: Date.now(), voices: normalized };
    return normalized;
  }

  async synthesize(input: SaydiSynthesizeInput): Promise<SaydiAudioResult> {
    if (!this.isEnabled()) {
      throw new SaydiVoiceError('Chưa cấu hình SAYDI_API_KEY.', { code: 'SAYDI_NOT_CONFIGURED' });
    }

    const text = String(input.text || '').trim();
    if (!text) {
      throw new SaydiVoiceError('Nội dung cần đọc đang trống.', { status: 400, code: 'EMPTY_TEXT' });
    }
    if (text.length > MAX_INPUT_CHARS) {
      throw new SaydiVoiceError(
        `Nội dung quá dài (${text.length}/${MAX_INPUT_CHARS} ký tự). Vui lòng rút ngắn nội dung đọc.`,
        { status: 400, code: 'TEXT_TOO_LONG' },
      );
    }

    const format = input.format || this.defaultFormat;
    const voice = String(input.voiceId || this.defaultVoiceId).trim() || this.defaultVoiceId;
    const body: Record<string, any> = {
      model: String(input.model || this.defaultModel).trim() || this.defaultModel,
      voice,
      input: text,
      response_format: format,
    };
    const speed = Number(input.speed);
    if (Number.isFinite(speed) && speed >= 0.25 && speed <= 4) body.speed = speed;

    const res = await this.request('/v1/audio/speech', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    if (!res.ok) await this.throwResponseError(res);

    const contentType = res.headers.get('content-type');
    if (String(contentType || '').toLowerCase().includes('application/json')) {
      const data: any = await res.json().catch(() => null);
      throw new SaydiVoiceError(
        String(data?.error?.message || data?.message || 'SaydiVoice trả về JSON thay vì audio.'),
        { status: Number(res.status) || 0, code: String(data?.error?.code || ''), retryAfterSeconds: numberHeader(res.headers.get('retry-after')) },
      );
    }

    const buffer = Buffer.from(await res.arrayBuffer());
    if (!buffer.length) {
      throw new SaydiVoiceError('SaydiVoice trả về file audio rỗng. Vui lòng thử lại.', { status: 502 });
    }

    return {
      buffer,
      mime: audioMimeOf(format, contentType),
      voiceId: String(res.headers.get('x-ov-voice') || voice).trim() || voice,
      characters: numberHeader(res.headers.get('x-ov-chars')) || text.length,
      audioDuration: numberHeader(res.headers.get('x-audio-duration')),
      generationTime: numberHeader(res.headers.get('x-generation-time')),
    };
  }

  private async request(pathname: string, init: RequestInit): Promise<Response> {
    if (!this.apiKey) {
      throw new SaydiVoiceError('Chưa cấu hình SAYDI_API_KEY.', { code: 'SAYDI_NOT_CONFIGURED' });
    }

    const url = `${this.baseUrl}${pathname.startsWith('/') ? pathname : `/${pathname}`}`;
    const headers = new Headers(init.headers || {});
    headers.set('Authorization', `Bearer ${this.apiKey}`);
    headers.set('Accept', 'audio/*, application/json');

    const runOnce = async (): Promise<Response> => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      try {
        return await fetch(url, { ...init, headers, signal: controller.signal });
      } catch (err: any) {
        if (err?.name === 'AbortError') {
          throw new SaydiVoiceError('SaydiVoice phản hồi quá lâu. Vui lòng thử lại.', { status: 504 });
        }
        throw new SaydiVoiceError(`Không kết nối được SaydiVoice: ${String(err?.message || err)}`, { status: 502 });
      } finally {
        clearTimeout(timer);
      }
    };

    let res = await runOnce();
    if (res.status === 429) {
      const retryAfter = numberHeader(res.headers.get('retry-after')) || 1;
      const waitMs = Math.max(0, Math.min(30, retryAfter)) * 1000;
      await new Promise(resolve => setTimeout(resolve, waitMs));
      res = await runOnce();
    }
    return res;
  }

  private async throwResponseError(res: Response): Promise<never> {
    const retryAfterSeconds = numberHeader(res.headers.get('retry-after'));
    let message = `HTTP ${res.status}`;
    let code = '';
    try {
      const data: any = await res.json();
      message = String(data?.error?.message || data?.message || data?.detail || message);
      code = String(data?.error?.code || data?.code || '');
    } catch {
      const text = await res.text().catch(() => '');
      if (text) message = `${message}: ${text.slice(0, 300)}`;
    }
    throw new SaydiVoiceError(message, { status: res.status, code, retryAfterSeconds });
  }
}

// ---------------------------------------------------------------------------
// Lưu file MP3 theo notification_id để cổng Admin/Nhân viên phát lại.
// Docker mount ./data -> /app/data nên file sống qua restart/redeploy.
// ---------------------------------------------------------------------------

function resolveAnnouncementAudioDir(): string {
  if (process.env.ANNOUNCEMENT_AUDIO_DIR) {
    try { fs.mkdirSync(process.env.ANNOUNCEMENT_AUDIO_DIR, { recursive: true }); } catch { /* ignore */ }
    return process.env.ANNOUNCEMENT_AUDIO_DIR;
  }
  const cwd = process.cwd();
  const rootData = path.join(cwd, 'data', 'announcement-audio');
  const backendData = path.join(cwd, 'apps', 'backend', 'data', 'announcement-audio');
  const selected = !fs.existsSync(path.join(cwd, 'data')) && fs.existsSync(path.join(cwd, 'apps', 'backend', 'data'))
    ? backendData
    : rootData;
  try { fs.mkdirSync(selected, { recursive: true }); } catch { /* ignore */ }
  return selected;
}

const ANNOUNCEMENT_AUDIO_DIR = resolveAnnouncementAudioDir();

function safeNotificationId(id: string): string {
  return String(id || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 100) || 'unknown';
}

export function announcementAudioDir(): string {
  return ANNOUNCEMENT_AUDIO_DIR;
}

export function announcementAudioPath(notificationId: string): string {
  return path.join(ANNOUNCEMENT_AUDIO_DIR, `${safeNotificationId(notificationId)}.mp3`);
}

export function saveAnnouncementAudio(notificationId: string, buffer: Buffer): string {
  const filePath = announcementAudioPath(notificationId);
  fs.writeFileSync(filePath, buffer);
  return filePath;
}

export function hasAnnouncementAudio(notificationId: string): boolean {
  if (!notificationId) return false;
  try {
    const st = fs.statSync(announcementAudioPath(notificationId));
    return st.isFile() && st.size > 0;
  } catch {
    return false;
  }
}

export function readAnnouncementAudio(notificationId: string): Buffer | null {
  if (!notificationId) return null;
  try {
    return fs.readFileSync(announcementAudioPath(notificationId));
  } catch {
    return null;
  }
}

/** Xoá file giọng đọc cũ (best-effort) để không phình dung lượng VPS. */
export function cleanupAnnouncementAudioBefore(cutoffDate: string): { scanned: number; removed: number; bytes: number } {
  const cutoff = Date.parse(`${String(cutoffDate || '').slice(0, 10)}T00:00:00+07:00`);
  if (!Number.isFinite(cutoff)) return { scanned: 0, removed: 0, bytes: 0 };
  let scanned = 0;
  let removed = 0;
  let bytes = 0;
  try {
    for (const name of fs.readdirSync(ANNOUNCEMENT_AUDIO_DIR)) {
      const filePath = path.join(ANNOUNCEMENT_AUDIO_DIR, name);
      try {
        const st = fs.statSync(filePath);
        if (!st.isFile()) continue;
        scanned++;
        if (st.mtimeMs < cutoff) {
          fs.unlinkSync(filePath);
          removed++;
          bytes += st.size;
        }
      } catch { /* file đang đọc: bỏ qua */ }
    }
  } catch { /* best-effort */ }
  return { scanned, removed, bytes };
}
