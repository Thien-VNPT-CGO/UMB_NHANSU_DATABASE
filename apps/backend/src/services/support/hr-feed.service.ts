/**
 * Kênh Telegram "Thông báo vận hành Nhân sự" (realtime).
 *
 * Nhóm này CHỈ NHẬN thông tin từ hệ thống, không phải nhóm hỗ trợ sự cố:
 *  - Phiếu đổi ca / nhường ca
 *  - Đăng ký lịch OFF
 *  - Điểm danh, quên check-in / check-out
 *  - Ứng viên mới, lịch phỏng vấn
 *  - Nhân viên bắt đầu / kết thúc thử việc
 *  - Lịch làm việc được phát hành
 *
 * Tin nhắn được đưa vào hàng đợi giãn cách để không vượt giới hạn ~20 tin/phút
 * của Telegram và không làm chậm nghiệp vụ chính (fire-and-forget).
 */

import {
  escapeHtml,
  isTelegramConfigured,
  sendMessage,
  type TelegramSendResult,
} from './telegram.client.js';

export type HrFeedCategory =
  | 'SHIFT'
  | 'OFF'
  | 'ATTENDANCE'
  | 'MISSED_PUNCH'
  | 'CANDIDATE'
  | 'INTERVIEW'
  | 'PROBATION'
  | 'SCHEDULE'
  | 'CHARGING'
  | 'SYSTEM';

export interface HrFeedField {
  /** Nhãn hiển thị, VD "Người nhận ca". */
  label: string;
  /** Giá trị plain text (sẽ được escape HTML). */
  value?: string | number | null | undefined | false;
}

export interface HrFeedEvent {
  category: HrFeedCategory;
  /** Tiêu đề ngắn, không cần HTML. */
  title: string;
  /** Các dòng mô tả (plain text, sẽ được escape HTML). */
  lines?: Array<string | null | undefined | false>;
  /** Các cặp nhãn/giá trị hiển thị thành từng dòng rõ ràng. */
  fields?: HrFeedField[];
  /** Nhân viên/ứng viên liên quan. */
  person?: { name?: string; code?: string; branch?: string } | null;
  branch?: string;
  occurredAt?: Date | string;
  /** Khóa chống trùng (VD `swap:SW123`, `candidate-new:SUB123`). */
  dedupeKey?: string;
}

const DEFAULT_HR_FEED_CHAT_ID = '-1005948491887';
/** Giãn cách tối thiểu giữa 2 tin để an toàn với giới hạn của Telegram. */
const MIN_SEND_GAP_MS = 3_000;
const DEDUPE_TTL_MS = 10 * 60_000;
const MAX_QUEUE = 150;

const CATEGORY_META: Record<HrFeedCategory, { icon: string; label: string }> = {
  SHIFT: { icon: '🔁', label: 'Đổi ca / nhường ca' },
  OFF: { icon: '🗓️', label: 'Đăng ký lịch OFF' },
  ATTENDANCE: { icon: '🕘', label: 'Điểm danh' },
  MISSED_PUNCH: { icon: '⚠️', label: 'Quên check-in / check-out' },
  CANDIDATE: { icon: '🧑‍💼', label: 'Ứng viên' },
  INTERVIEW: { icon: '📅', label: 'Lịch phỏng vấn' },
  PROBATION: { icon: '🧪', label: 'Thử việc' },
  SCHEDULE: { icon: '📢', label: 'Lịch làm việc' },
  CHARGING: { icon: '⚡', label: 'Phiếu sạc' },
  SYSTEM: { icon: '⚙️', label: 'Hệ thống' },
};

export function getHrFeedChatId(): string {
  return String(process.env.SUPPORT_HR_FEED_CHAT_ID || DEFAULT_HR_FEED_CHAT_ID).trim();
}

export function isHrFeedEnabled(): boolean {
  const raw = String(process.env.SUPPORT_HR_FEED_ENABLED ?? '1').trim().toLowerCase();
  if (['0', 'false', 'off', 'no'].includes(raw)) return false;
  return isTelegramConfigured() && !!getHrFeedChatId();
}

/** Giờ Việt Nam dạng `dd/mm/yyyy hh:mm`. */
export function formatVnDateTime(value?: Date | string): string {
  const date = value instanceof Date ? value : value ? new Date(value) : new Date();
  const valid = Number.isFinite(date.getTime()) ? date : new Date();
  const shifted = new Date(valid.getTime() + 7 * 3_600_000);
  const iso = shifted.toISOString();
  const [day, time] = iso.split('T');
  const [year, month, dateOfMonth] = day.split('-');
  return `${dateOfMonth}/${month}/${year} ${time.slice(0, 5)}`;
}

/** Nội dung tin nhắn HTML gửi Telegram (cùng ngôn ngữ thị giác với bot hỗ trợ). */
export function buildHrFeedMessage(event: HrFeedEvent): string {
  const meta = CATEGORY_META[event.category] || CATEGORY_META.SYSTEM;
  const card: string[] = [];

  if (event.person?.name || event.person?.code) {
    const name = escapeHtml(event.person?.name || 'Nhân viên');
    const code = event.person?.code ? ` <i>(${escapeHtml(event.person.code)})</i>` : '';
    card.push(`👤 <b>${name}</b>${code}`);
  }

  const branch = event.person?.branch || event.branch;
  if (branch) card.push(`🏬 ${escapeHtml(branch)}`);

  // Cặp nhãn/giá trị: mỗi dòng một mục, nhãn in đậm để quét nhanh trên điện thoại.
  for (const field of event.fields || []) {
    if (!field) continue;
    const value = field.value;
    if (value === null || value === undefined || value === false || value === '') continue;
    const label = String(field.label || '').trim();
    const text = escapeHtml(String(value));
    card.push(label ? `<b>${escapeHtml(label)}:</b> ${text}` : text);
  }

  for (const line of event.lines || []) {
    if (line) card.push(escapeHtml(String(line)));
  }

  return [
    '🤖 <b>UBM HR</b> · <i>Thông báo vận hành</i>',
    '━━━━━━━━━━━━━━━',
    `${meta.icon} <b>${escapeHtml(event.title)}</b>`,
    card.length ? `<blockquote>${card.join('\n')}</blockquote>` : '',
    '',
    `🕒 <i>${formatVnDateTime(event.occurredAt)}</i> · ${meta.label}`,
  ].filter(Boolean).join('\n');
}

type Sender = (chatId: string, text: string) => Promise<TelegramSendResult>;

interface QueueItem {
  event: HrFeedEvent;
  attempts: number;
}

const queue: QueueItem[] = [];
const recentKeys = new Map<string, number>();
let draining = false;
let lastSentAt = 0;
let sender: Sender = (chatId, text) => sendMessage(chatId, text, { parseMode: 'HTML' });

interface HrFeedStats {
  sent: number;
  failed: number;
  queued: number;
  lastSentAt: number;
  lastTitle: string;
  lastError: string;
  enabled: boolean;
  chatId: string;
}

const stats = {
  sent: 0,
  failed: 0,
  lastSentAt: 0,
  lastTitle: '',
  lastError: '',
};

/** Số liệu vận hành để Admin kiểm tra kênh còn sống hay không. */
export function getHrFeedStats(): HrFeedStats {
  return {
    ...stats,
    queued: queue.length,
    enabled: isHrFeedEnabled(),
    chatId: getHrFeedChatId(),
  };
}

function dedupeKeyOf(event: HrFeedEvent): string {
  if (event.dedupeKey) return String(event.dedupeKey);
  return [
    event.category,
    event.title,
    event.person?.name || '',
    event.person?.code || '',
    ...(event.lines || []).map(line => String(line || '')),
  ].join('|');
}

function pruneDedupe(now: number): void {
  for (const [key, at] of recentKeys) {
    if (now - at > DEDUPE_TTL_MS) recentKeys.delete(key);
  }
  if (recentKeys.size > 500) {
    const oldest = [...recentKeys.entries()].sort((a, b) => a[1] - b[1]).slice(0, 100);
    for (const [key] of oldest) recentKeys.delete(key);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, Math.max(0, ms)));
}

async function drain(): Promise<void> {
  if (draining) return;
  draining = true;
  try {
    while (queue.length > 0) {
      const wait = MIN_SEND_GAP_MS - (Date.now() - lastSentAt);
      if (wait > 0) await sleep(wait);
      const item = queue.shift();
      if (!item) break;
      const text = buildHrFeedMessage(item.event);
      const result = await sender(getHrFeedChatId(), text).catch((err: any) => ({
        ok: false,
        description: String(err?.message || err),
      }));
      lastSentAt = Date.now();
      if (result.ok) {
        stats.sent += 1;
        stats.lastSentAt = lastSentAt;
        stats.lastTitle = item.event.title;
        stats.lastError = '';
        console.log(`[hr-feed] Đã gửi · ${item.event.category} · ${item.event.title}`);
      } else {
        stats.failed += 1;
        stats.lastError = String(result.description || 'unknown').slice(0, 300);
        // Thử lại 1 lần cho lỗi mạng tạm thời; lỗi quyền/chat không tồn tại thì bỏ.
        const retryable = !/chat not found|not enough rights|bot was blocked|forbidden/i
          .test(String(result.description || ''));
        if (retryable && item.attempts < 1) {
          queue.push({ ...item, attempts: item.attempts + 1 });
        } else {
          console.warn('[hr-feed] Gửi thông báo thất bại:', result.description || 'unknown');
        }
      }
    }
  } finally {
    draining = false;
  }
}

/** Đưa một sự kiện vào hàng đợi gửi Telegram (không chặn nghiệp vụ). */
export function notifyHrFeed(event: HrFeedEvent): void {
  if (!isHrFeedEnabled()) return;
  const now = Date.now();
  pruneDedupe(now);
  const key = dedupeKeyOf(event);
  const seenAt = recentKeys.get(key);
  if (seenAt && now - seenAt < DEDUPE_TTL_MS) return;
  recentKeys.set(key, now);

  if (queue.length >= MAX_QUEUE) {
    const dropped = queue.shift();
    if (dropped) console.warn('[hr-feed] Hàng đợi đầy, bỏ sự kiện cũ:', dropped.event.title);
  }
  queue.push({ event, attempts: 0 });
  console.log(`[hr-feed] Nhận sự kiện · ${event.category} · ${event.title}`);
  void drain();
}

/**
 * Chuyển thông báo nội bộ (broadcastNotification) sang kênh HR.
 * Bỏ qua các loại không thuộc phạm vi vận hành nhân sự.
 */
export function notifyHrFeedFromNotification(notif: {
  type?: string;
  title?: string;
  message?: string;
  metadata?: any;
}): void {
  const type = String(notif.type || '').toUpperCase();
  if (!type || ['SYSTEM', 'TEST', 'PIN_CHANGED', 'PIN_SENT'].includes(type)) return;

  const title = String(notif.title || '');
  const category: HrFeedCategory | null =
    type === 'SWAP' ? 'SHIFT'
      : type === 'LEAVE' ? 'OFF'
        : type === 'CANDIDATE' ? 'CANDIDATE'
          : type === 'ADJUSTMENT'
            ? (/cập nhật ca|đổi ca|nhường ca/i.test(title) ? 'SHIFT' : 'MISSED_PUNCH')
            : (type === 'CHECKIN' || type === 'CHECKOUT' || type === 'INFO') ? 'ATTENDANCE'
              : null;
  if (!category) return;

  const meta = notif.metadata || {};
  const identity = meta.swapId || meta.leaveId || meta.adjustmentId || meta.employeeId || meta.submissionId || '';
  // Các route có thể gửi kèm `metadata.hrFeed` để thẻ Telegram hiển thị đầy đủ
  // người liên quan, ca, chi nhánh, trạng thái… thay vì chỉ 1 dòng message.
  const rich = meta.hrFeed && typeof meta.hrFeed === 'object' ? meta.hrFeed : null;
  const richLines = Array.isArray(rich?.lines)
    ? rich.lines.filter((line: any) => line !== null && line !== undefined && line !== false && line !== '')
    : null;
  const richFields = Array.isArray(rich?.fields) ? rich.fields : null;
  const fallbackMessage = String(notif.message || '').trim();
  // Thẻ đã có fields chi tiết thì không chèn thêm câu tóm tắt chung (tránh trùng ý).
  const lines = richLines && richLines.length > 0
    ? richLines
    : (richFields && richFields.length > 0 ? [] : (fallbackMessage ? [fallbackMessage] : []));
  notifyHrFeed({
    category: (rich?.category as HrFeedCategory) || category,
    title: String(rich?.title || notif.title || 'Thông báo nhân sự'),
    person: rich?.person || undefined,
    branch: rich?.branch || undefined,
    fields: richFields || undefined,
    lines,
    occurredAt: rich?.occurredAt,
    dedupeKey: String(rich?.dedupeKey || `notif:${type}:${identity}:${String(notif.title || '').slice(0, 60)}`),
  });
}

function employeeFrom(value: any): { name?: string; code?: string; branch?: string } | null {
  if (!value || typeof value !== 'object') return null;
  const name = String(value.full_name || value.employee_name || value.name || '').trim();
  const code = String(value.employee_code || value.code || '').trim();
  const branch = String(value.default_branch_id || value.branch_id || value.branch_name || '').trim();
  if (!name && !code && !branch) return null;
  return { name: name || undefined, code: code || undefined, branch: branch || undefined };
}

function dateText(value: unknown): string {
  const raw = String(value || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return String(value || '');
  const [year, month, day] = raw.split('-');
  return `${day}/${month}/${year}`;
}

/**
 * Chuyển sự kiện realtime (broadcastUpdate) sang kênh HR.
 * Chỉ xử lý các sự kiện CHƯA có thông báo human-readable riêng để tránh trùng.
 */
export function notifyHrFeedFromBroadcast(entity: string, data?: any): void {
  const ent = String(entity || '').toLowerCase();
  const action = String(data?.action || '').toLowerCase();
  if (!ent || !action) return;

  if (ent === 'candidates' && action === 'import') {
    const candidate = data?.candidate || {};
    const id = String(candidate.submission_id || '');
    notifyHrFeed({
      category: 'CANDIDATE',
      title: 'Ứng viên mới',
      person: {
        name: candidate.full_name,
        code: candidate.phone_normalized || candidate.phone,
        branch: candidate.branch_name || candidate.preferred_branch_id,
      },
      lines: [
        candidate.apply_position ? `💼 Vị trí: ${candidate.apply_position}` : '',
        candidate.registered_shift ? `🕘 Ca đăng ký: ${candidate.registered_shift}` : '',
        candidate.screening_result ? `🤖 Sàng lọc AI: ${candidate.screening_result}` : '',
      ],
      dedupeKey: `candidate-new:${id || candidate.full_name || candidate.phone_normalized || ''}`,
    });
    return;
  }

  if (ent === 'schedules' && action === 'publish') {
    const week = String(data?.week || '').slice(0, 10);
    const branch = String(data?.branchId || data?.branch_id || '');
    notifyHrFeed({
      category: 'SCHEDULE',
      title: 'Lịch làm việc đã được phát hành',
      branch,
      lines: [
        week ? `📆 Tuần từ ${dateText(week)}` : '',
        data?.count ? `👥 ${data.count} ca đã phát hành` : '',
        data?.employeeCount ? `🧑‍🤝‍🧑 ${data.employeeCount} nhân viên nhận thông báo` : '',
      ],
      dedupeKey: `schedule-publish:${branch}:${week}`,
    });
    return;
  }

  if (ent === 'employees' && action === 'create') {
    const person = employeeFrom(data?.employee);
    const status = String(data?.employee?.employment_status || '').toUpperCase();
    notifyHrFeed({
      category: 'PROBATION',
      title: status === 'OFFICIAL' ? 'Nhân viên chính thức mới' : 'Nhân viên bắt đầu thử việc',
      person,
      lines: [
        data?.employee?.start_date ? `📆 Bắt đầu: ${dateText(data.employee.start_date)}` : '',
        data?.employee?.official_date ? `🎯 Dự kiến chính thức: ${dateText(data.employee.official_date)}` : '',
      ],
      dedupeKey: `probation-start:${data?.employee?.employee_id || person?.code || person?.name || ''}`,
    });
    return;
  }

  if (ent === 'employees' && action === 'transition') {
    const employee = data?.employee?.employee || data?.employee?.result || data?.employee;
    const person = employeeFrom(employee);
    notifyHrFeed({
      category: 'PROBATION',
      title: 'Nhân viên kết thúc thử việc — chuyển chính thức',
      person,
      lines: [
        employee?.official_date ? `📆 Ngày chính thức: ${dateText(employee.official_date)}` : '',
        employee?.deletedShifts ? `🧹 Đã gỡ ${employee.deletedShifts} ca thử việc tương lai` : '',
      ],
      dedupeKey: `probation-end:${employee?.employee_id || person?.code || person?.name || ''}`,
    });
    return;
  }

  if (ent === 'probationassessment') {
    if (action === 'schedule') {
      notifyHrFeed({
        category: 'PROBATION',
        title: 'Đã lên lịch kiểm tra đầu ra thử việc',
        lines: [data?.employeeId ? `👤 Mã NV: ${data.employeeId}` : ''],
        dedupeKey: `probation-assessment:${data?.employeeId || ''}`,
      });
    } else if (action === 'meet-done') {
      notifyHrFeed({
        category: 'PROBATION',
        title: data?.passed ? 'Kiểm tra đầu ra thử việc ĐẠT' : 'Kiểm tra đầu ra thử việc CHƯA ĐẠT',
        lines: [data?.employeeId ? `👤 Mã NV: ${data.employeeId}` : ''],
        dedupeKey: `probation-meet:${data?.employeeId || ''}:${data?.passed ? 'pass' : 'fail'}`,
      });
    }
    return;
  }

  if (ent === 'leaves' && action === 'weekly-off-replace') {
    const leaves = Array.isArray(data?.leaves) ? data.leaves : [];
    const dates = [...new Set(leaves.map((leave: any) => dateText(leave?.requested_date)).filter(Boolean))];
    notifyHrFeed({
      category: 'OFF',
      title: 'Đăng ký lịch OFF tuần',
      lines: [
        dates.length ? `🗓️ Ngày OFF: ${dates.join(', ')}` : '',
        leaves[0]?.employee_id ? `👤 Mã NV: ${leaves[0].employee_id}` : '',
      ],
      dedupeKey: `weekly-off:${leaves[0]?.employee_id || ''}:${dates.join(',')}`,
    });
    return;
  }

  if (ent === 'office-attendance' && (action === 'checkin' || action === 'checkout')) {
    notifyHrFeed({
      category: 'ATTENDANCE',
      title: action === 'checkin' ? 'Điểm danh vào ca (Văn phòng)' : 'Điểm danh ra ca (Văn phòng)',
      lines: [data?.employeeId ? `👤 Mã NV: ${data.employeeId}` : ''],
      dedupeKey: `office-${action}:${data?.employeeId || ''}`,
    });
  }
}

/** Gửi 1 tin kiểm tra ngay lập tức (dùng cho nút test trên web). */
export async function sendHrFeedTest(): Promise<TelegramSendResult> {
  if (!isTelegramConfigured()) {
    return { ok: false, description: 'TELEGRAM_BOT_TOKEN chưa được cấu hình' };
  }
  return sender(getHrFeedChatId(), buildHrFeedMessage({
    category: 'SYSTEM',
    title: 'Kiểm tra kết nối kênh thông báo nhân sự',
    lines: ['Kênh đã sẵn sàng nhận thông tin vận hành realtime từ hệ thống UBM HR.'],
  }));
}

/** Ghi log cấu hình khi khởi động. */
export function initHrFeed(): void {
  if (!isTelegramConfigured()) return;
  if (!isHrFeedEnabled()) {
    console.log('[hr-feed] Kênh thông báo nhân sự đang TẮT (SUPPORT_HR_FEED_ENABLED=0).');
    return;
  }
  console.log(`[hr-feed] Kênh thông báo nhân sự realtime: ${getHrFeedChatId()}`);
}

/** Dùng cho unit test: xóa hàng đợi/khóa chống trùng và thay bộ gửi. */
export function __resetHrFeedForTests(customSender?: Sender): void {
  queue.length = 0;
  recentKeys.clear();
  draining = false;
  lastSentAt = 0;
  stats.sent = 0;
  stats.failed = 0;
  stats.lastSentAt = 0;
  stats.lastTitle = '';
  stats.lastError = '';
  sender = customSender || ((chatId, text) => sendMessage(chatId, text, { parseMode: 'HTML' }));
}
