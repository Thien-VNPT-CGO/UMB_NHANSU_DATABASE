/**
 * Bộ đệm lỗi gần đây cho trợ lý AI hỗ trợ sự cố.
 *
 * Mục đích: khi người dùng báo lỗi qua Telegram, AI cần một ít ngữ cảnh
 * "hệ thống đang có lỗi gì" để chẩn đoán. Bộ đệm này chỉ giữ tối đa 50 lỗi
 * gần nhất trong RAM, đã lọc bỏ token/mật khẩu — KHÔNG ghi xuống đĩa và
 * KHÔNG gửi toàn bộ log lên AI.
 */

export interface SupportErrorEntry {
  at: string;
  source: string;
  message: string;
  method?: string;
  path?: string;
  status?: number;
}

const MAX_ENTRIES = 50;
const entries: SupportErrorEntry[] = [];

/** Che các chuỗi có khả năng là bí mật trước khi đưa vào ngữ cảnh AI/log. */
export function redactSecrets(value: unknown): string {
  return String(value ?? '')
    .replace(/\b\d{6,12}:[A-Za-z0-9_-]{20,}\b/g, '<telegram-token>')
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, '<openai-key>')
    .replace(/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, '<github-token>')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1<redacted>')
    .replace(/\b(?:\+?84|0)(?:[\s.-]?\d){8,10}\b/g, '<phone>')
    .replace(/(password|mat\s*khau|pin|token|secret)\s*[:=]\s*[^\s,;]+/gi, '$1=<redacted>');
}

export function recordSupportError(input: {
  source: string;
  message: unknown;
  method?: string;
  path?: string;
  status?: number;
}): void {
  try {
    const message = redactSecrets(input.message).slice(0, 1200);
    if (!message) return;
    entries.push({
      at: new Date().toISOString(),
      source: String(input.source || 'unknown').slice(0, 60),
      message,
      method: input.method ? String(input.method).slice(0, 10) : undefined,
      path: input.path ? String(input.path).split('?')[0].slice(0, 300) : undefined,
      status: Number.isFinite(Number(input.status)) ? Number(input.status) : undefined,
    });
    if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES);
  } catch {
    /* bộ đệm lỗi không được phép làm hỏng request */
  }
}

export function getRecentSupportErrors(limit = 20): SupportErrorEntry[] {
  const n = Math.max(1, Math.min(MAX_ENTRIES, Number(limit) || 20));
  return entries.slice(-n).reverse();
}

export function clearSupportErrors(): void {
  entries.length = 0;
}
