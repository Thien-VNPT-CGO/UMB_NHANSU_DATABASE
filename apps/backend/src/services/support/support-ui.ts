/**
 * Bộ dựng giao diện tin nhắn Telegram dùng chung cho mọi nhóm hỗ trợ.
 *
 * Mục tiêu: một ngôn ngữ thị giác thống nhất, hiện đại và dễ đọc trên cả
 * Telegram mobile lẫn desktop:
 *  - Dòng thương hiệu + tiêu đề dạng thẻ.
 *  - Khối thông tin `<blockquote>` có thanh nhấn bên trái.
 *  - Thanh tiến trình dạng khối ▰▱ thay cho dấu chấm.
 *  - Nhãn trạng thái màu (🟢 🟡 🔴 🔵) và ghi chú 💡 cuối tin.
 *
 * Toàn bộ nội dung động vẫn phải được escape HTML trước khi đưa vào đây.
 */

/** Dòng thương hiệu xuất hiện đầu mọi màn hình. */
export const UI_BRAND = '🤖 <b>UBM SUPPORT</b> <i>· AI 24/7</i>';

/** Đường kẻ mảnh dùng cho các thẻ dạng văn bản thuần. */
export const UI_DIVIDER = '──────────────';

/**
 * Khung tiêu đề thống nhất.
 * `title` đã chứa HTML; `subtitle` là mô tả ngắn, sẽ nằm trong blockquote.
 */
export function uiHeader(title: string, subtitle?: string): string {
  return [
    UI_BRAND,
    '',
    title,
    subtitle ? `<blockquote>${subtitle}</blockquote>` : '',
  ].filter(Boolean).join('\n');
}

/** Thanh tiến trình dạng khối: ▰▰▱ <b>2/3</b> · Nhãn. */
export function uiSteps(current: number, total: number, label: string): string {
  const safeTotal = Math.max(1, Math.round(total));
  const safeCurrent = Math.min(Math.max(0, Math.round(current)), safeTotal);
  const bar = '▰'.repeat(safeCurrent) + '▱'.repeat(safeTotal - safeCurrent);
  return `${bar} <b>${safeCurrent}/${safeTotal}</b> · ${label}`;
}

/** Ghi chú nhỏ cuối thẻ. */
export function uiTip(text: string): string {
  return `<i>💡 ${text}</i>`;
}

/** Tiêu đề một khối nội dung. */
export function uiSection(title: string): string {
  return `<b>${title}</b>`;
}

/** Nhóm các dòng thông tin vào một khối có thanh nhấn. */
export function uiCard(lines: Array<string | null | undefined | false>): string {
  return `<blockquote>${lines.filter(Boolean).join('\n')}</blockquote>`;
}

/** Một dòng thông tin: `👤 <b>Nhân viên</b> · Nguyễn Văn A`. */
export function uiField(icon: string, label: string, value: string): string {
  return `${icon} <b>${label}</b> · ${value}`;
}

export type UiTone = 'ok' | 'warn' | 'bad' | 'info';

const TONE_ICON: Record<UiTone, string> = {
  ok: '🟢',
  warn: '🟡',
  bad: '🔴',
  info: '🔵',
};

/** Nhãn trạng thái màu. */
export function uiChip(tone: UiTone, text: string): string {
  return `${TONE_ICON[tone] || TONE_ICON.info} <b>${text}</b>`;
}

/** Danh sách gạch đầu dòng. */
export function uiBullets(items: Array<string | null | undefined | false>): string {
  return items.filter(Boolean).map(item => `• ${item}`).join('\n');
}

/** Danh sách đánh số. */
export function uiNumbered(items: Array<string | null | undefined | false>): string {
  return items.filter(Boolean).map((item, index) => `${index + 1}. ${item}`).join('\n');
}
