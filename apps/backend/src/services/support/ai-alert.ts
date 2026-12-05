/**
 * Phân loại lỗi AI + chống spam cảnh báo khi trợ lý AI hết hạn mức/quá tải.
 *
 * Mục tiêu: khi Gemini/LLM không dùng được, bot vẫn trả lời được câu đơn giản
 * bằng dữ liệu thật, đồng thời báo vào nhóm Nội bộ để Admin cung cấp key mới.
 */

export type AiFailureKind = 'quota' | 'overload' | 'config' | 'other';

export const AI_FAILURE_LABELS: Record<AiFailureKind, string> = {
  quota: 'Hết hạn mức / bị giới hạn tần suất (quota, 429)',
  overload: 'Nhà cung cấp AI đang quá tải / tạm gián đoạn (5xx, timeout)',
  config: 'Chưa cấu hình hoặc API key không hợp lệ',
  other: 'Lỗi không xác định',
};

const QUOTA_PATTERN = /no credits|insufficient|quota|billing|resource_exhausted|rate limit|too many requests|exceeded|\b429\b/i;
const OVERLOAD_PATTERN = /overload|high demand|unavailable|temporar|service unavailable|\b50[0234]\b|timeout|timed out|econn|fetch failed|network|socket hang up/i;
const CONFIG_PATTERN = /ai_not_configured|chưa cấu hình|not configured|invalid api key|api key not valid|permission denied|\b401\b|\b403\b/i;

export function classifyAiFailure(message: unknown): AiFailureKind {
  const text = String(message ?? '').trim();
  if (!text) return 'other';
  if (QUOTA_PATTERN.test(text)) return 'quota';
  if (OVERLOAD_PATTERN.test(text)) return 'overload';
  if (CONFIG_PATTERN.test(text)) return 'config';
  return 'other';
}

/** Thời gian chờ giữa 2 cảnh báo cùng loại (mặc định 30 phút). */
export function aiAlertCooldownMs(): number {
  const minutes = Number(process.env.SUPPORT_AI_ALERT_COOLDOWN_MINUTES || '') || 30;
  return Math.max(5, minutes) * 60_000;
}

const lastAlertAt = new Map<AiFailureKind, number>();

/**
 * Chỉ gửi cảnh báo khi: loại lỗi đáng báo và đã hết thời gian chờ.
 * Gọi hàm này là "đặt lịch" luôn, tránh bắn liên tục mỗi tin nhắn lỗi.
 */
export function shouldSendAiAlert(kind: AiFailureKind, now = Date.now()): boolean {
  if (kind === 'other') return false;
  const cooldown = aiAlertCooldownMs();
  const last = lastAlertAt.get(kind) || 0;
  if (last && now - last < cooldown) return false;
  lastAlertAt.set(kind, now);
  return true;
}

export function resetAiAlertState(): void {
  lastAlertAt.clear();
}

function escapeAlertHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function buildAiOutageAlert(input: {
  kind: AiFailureKind;
  error: unknown;
  source: 'OPS' | 'TICKET';
  model: string;
  opsModel?: string;
  now?: number;
}): string {
  const detail = String(input.error ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
  const at = new Date((input.now ?? Date.now()) + 7 * 3_600_000)
    .toISOString()
    .slice(0, 16)
    .replace('T', ' ');
  const sourceLabel = input.source === 'OPS'
    ? 'Trợ lý vận hành (/hoi)'
    : 'Chẩn đoán sự cố (/baoloi)';
  const lines: Array<string | null> = [
    '🚨 <b>TRỢ LÝ AI CẦN KEY / HẠN MỨC MỚI</b>',
    '',
    `• Nguồn: ${sourceLabel}`,
    `• Tình trạng: ${AI_FAILURE_LABELS[input.kind]}`,
    `• Model: ${escapeAlertHtml(input.opsModel || input.model)} · chẩn đoán: ${escapeAlertHtml(input.model)}`,
    `• Thời điểm: ${at} (giờ VN)`,
    detail ? `• Chi tiết: <code>${escapeAlertHtml(detail)}</code>` : null,
    '',
    'Admin vui lòng gửi <b>API key mới</b> (Gemini AI Studio / nhà cung cấp khác) cho kỹ thuật để cập nhật.',
    'Trong lúc chờ, bot vẫn trả lời các câu hỏi đơn giản từ dữ liệu hệ thống.',
  ];
  return lines.filter((line): line is string => line !== null).join('\n');
}
