/**
 * Dựng nội dung Telegram cho phiếu điều chỉnh công + thông báo lương tự duyệt.
 *
 * Tách khỏi support-bot.service để dễ test thuần (không cần DB/Telegram) và
 * giữ một ngôn ngữ thị giác thống nhất với support-ui.
 */

import { escapeHtml } from './telegram.client.js';
import { formatVnDateTime } from './hr-feed.service.js';
import {
  uiCard,
  uiChip,
  uiField,
  uiHeader,
  uiTip,
} from './support-ui.js';

export interface AdjustmentLike {
  adjustment_id?: string;
  assignment_id?: string;
  employee_id?: string;
  branch_id?: string;
  reason?: string;
  minutes_requested?: number;
  minutes_approved?: number;
  approver_id?: string;
  status?: string;
  review_note?: string;
  evidence_drive_id?: string;
  evidence_photo?: string;
  points_charged?: number;
  created_at?: string;
  updated_at?: string;
  /** Đánh dấu thẻ đã tải được ảnh bằng chứng (kể cả ảnh chỉ còn trên đĩa/Drive). */
  has_photo?: boolean;
  /** Trường do enrichAdjustmentsWithShift gắn thêm. */
  shift_code?: string;
  shift_date?: string;
  shift_start_at?: string;
  shift_end_at?: string;
  shift_status?: string;
}

export interface EmployeeLike {
  full_name?: string;
  employee_code?: string;
  default_branch_id?: string;
  branch_name?: string;
}

const KIND_META: Record<string, { icon: string; label: string }> = {
  QUEN_CHECKIN: { icon: '⏰', label: 'Quên check-in' },
  QUEN_CHECKOUT: { icon: '🕘', label: 'Quên check-out' },
  LOI_GPS: { icon: '📍', label: 'Lỗi GPS' },
  BU_CONG_NGAY: { icon: '🌤️', label: 'Bù công ngày' },
  BO_SUNG_CONG: { icon: '🧾', label: 'Bổ sung công' },
  BOSUNG_CONG: { icon: '🧾', label: 'Bổ sung công' },
  QUEN_CHAM_CONG: { icon: '⏰', label: 'Quên chấm công' },
};

/** Loại phiếu từ tiền tố `[TYPE]` trong lý do. */
export function adjustmentKindOf(reason: string): string {
  return String(reason || '').match(/^\[([A-Z_]+)\]/)?.[1] || '';
}

export function adjustmentKindMeta(reason: string): { icon: string; label: string; code: string } {
  const code = adjustmentKindOf(reason);
  const meta = KIND_META[code];
  if (meta) return { ...meta, code };
  if (/BU_CONG_NGAY/i.test(String(reason || ''))) return { ...KIND_META.BU_CONG_NGAY, code: 'BU_CONG_NGAY' };
  if (/QUEN_CHECKIN/i.test(String(reason || ''))) return { ...KIND_META.QUEN_CHECKIN, code: 'QUEN_CHECKIN' };
  if (/QUEN_CHECKOUT/i.test(String(reason || ''))) return { ...KIND_META.QUEN_CHECKOUT, code: 'QUEN_CHECKOUT' };
  if (/LOI_GPS/i.test(String(reason || ''))) return { ...KIND_META.LOI_GPS, code: 'LOI_GPS' };
  return { icon: '🧾', label: 'Điều chỉnh công', code: code || 'KHAC' };
}

/** Ngày sự cố: ưu tiên trường shift_date, sau đó tới ngày trong lý do. */
export function adjustmentIncidentDate(adj: AdjustmentLike): string {
  const fromShift = String(adj?.shift_date || '').slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(fromShift)) return fromShift;
  return String(adj?.reason || '').match(/(\d{4}-\d{2}-\d{2})/)?.[1] || '';
}

/** Nội dung lý do đã bỏ tiền tố loại phiếu + ngày sự cố. */
export function adjustmentReasonBody(reason: string): string {
  return String(reason || '')
    .replace(/^\s*\[[A-Z_]+\]\s*/, '')
    .replace(/^\s*\d{4}-\d{2}-\d{2}\s*[:\-–]?\s*/, '')
    .trim();
}

/** Định dạng phút: 90 -> "1 giờ 30 phút (90 phút)". */
export function formatMinutes(value: unknown): string {
  const minutes = Math.max(0, Math.round(Number(value) || 0));
  if (minutes < 60) return `${minutes} phút`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} giờ ${rest} phút (${minutes} phút)` : `${hours} giờ (${minutes} phút)`;
}

/** Tiền VNĐ: 1234567 -> "1.234.567 đ". */
export function formatVnd(value: unknown): string {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return '0 đ';
  return `${Math.round(amount).toLocaleString('vi-VN')} đ`;
}

function shiftTime(adj: AdjustmentLike): string {
  const start = String(adj?.shift_start_at || '').slice(11, 16);
  const end = String(adj?.shift_end_at || '').slice(11, 16);
  return start && end ? `${start}–${end}` : '';
}

function statusChip(status: string): string {
  const value = String(status || '').toUpperCase();
  if (value === 'APPROVED') return uiChip('ok', 'Đã duyệt');
  if (value === 'REJECTED') return uiChip('bad', 'Đã từ chối');
  return uiChip('warn', 'Đang chờ duyệt');
}

function hasPhoto(adj: AdjustmentLike): boolean {
  // Thẻ được dựng sau khi bot đã thử tải ảnh (đĩa/Drive) sẽ truyền cờ này để
  // không báo "Không có ảnh" oan khi Drive trả về mã DRV_LOCAL_*.
  if (adj?.has_photo) return true;
  return Boolean(
    adj?.evidence_photo
    || (adj?.evidence_drive_id && !String(adj.evidence_drive_id).startsWith('DRV_') && !String(adj.evidence_drive_id).startsWith('INLINE_')),
  );
}

/**
 * Thẻ phiếu điều chỉnh công đầy đủ trường, dùng cho nhóm Nội bộ.
 * `employee` là hồ sơ nhân sự (nếu tra được) để hiện tên/mã thay vì ID thô.
 */
export function formatAdjustmentCard(adj: AdjustmentLike, employee?: EmployeeLike | null): string {
  const meta = adjustmentKindMeta(adj?.reason || '');
  const id = String(adj?.adjustment_id || '');
  const status = String(adj?.status || 'PENDING').toUpperCase();
  const name = employee?.full_name || (adj as any)?.full_name || 'Nhân viên';
  const code = employee?.employee_code || (adj as any)?.employee_code || adj?.employee_id || '';
  // Ưu tiên tên chi nhánh do bot tra từ danh mục; nếu chưa có thì hiện mã.
  const branch = employee?.branch_name || adj?.branch_id || employee?.default_branch_id || '';
  const date = adjustmentIncidentDate(adj);
  const time = shiftTime(adj);
  const shift = [adj?.shift_code, time].filter(Boolean).join(' · ');
  const minutes = Number(adj?.minutes_requested) || 0;
  const approved = Number(adj?.minutes_approved);
  const reason = adjustmentReasonBody(adj?.reason || '');
  const points = Number(adj?.points_charged) || 0;

  return [
    uiHeader(
      '🧾 <b>PHIẾU ĐIỀU CHỈNH CÔNG</b>',
      `${meta.icon} ${meta.label} · ${statusChip(status)}`,
    ),
    '',
    uiCard([
      uiField('👤', 'Nhân viên', `${escapeHtml(name)}${code ? ` <i>(${escapeHtml(code)})</i>` : ''}`),
      branch ? uiField('🏬', 'Chi nhánh', escapeHtml(branch)) : '',
      date ? uiField('🗓️', 'Ngày sự cố', escapeHtml(formatVnDateTime(`${date}T00:00:00+07:00`).slice(0, 10))) : '',
      shift ? uiField('🕘', 'Ca làm', escapeHtml(shift)) : '',
      uiField('⏱️', 'Số phút đề nghị', formatMinutes(minutes)),
      approved > 0 ? uiField('✅', 'Số phút duyệt', formatMinutes(approved)) : '',
      points > 0 ? uiField('💠', 'Điểm đã trừ', `${points} điểm`) : '',
      reason ? uiField('📝', 'Lý do', escapeHtml(reason)) : '',
      hasPhoto(adj) ? uiField('📸', 'Bằng chứng', 'Có ảnh đính kèm bên dưới') : uiField('📸', 'Bằng chứng', 'Không có ảnh'),
    ]),
    '',
    uiCard([
      `🆔 <b>Mã phiếu</b> · <code>${escapeHtml(id)}</code>`,
      `🕒 <b>Tạo lúc</b> · ${escapeHtml(formatVnDateTime(adj?.created_at))}`,
    ]),
    '',
    uiTip(status === 'PENDING'
      ? 'Admin · HR · Kế toán · Giám đốc bấm nút duyệt/từ chối rồi nhập PIN.'
      : status === 'APPROVED'
        ? 'Phiếu đã được duyệt — không cần thao tác thêm.'
        : 'Phiếu đã bị từ chối — không cần thao tác thêm.'),
  ].filter(Boolean).join('\n');
}

/** Bàn phím thao tác trên thẻ phiếu. */
export function buildAdjustmentKeyboard(adjustmentId: string) {
  const id = String(adjustmentId || '');
  return {
    inline_keyboard: [
      [
        { text: '✅ Duyệt', callback_data: `adj:approve:${id}` },
        { text: '❌ Từ chối', callback_data: `adj:reject:${id}` },
      ],
      [{ text: '🔎 Xem chi tiết', callback_data: `adj:detail:${id}` }],
    ],
  };
}

/** Thẻ kết quả sau khi duyệt/từ chối (thay thế thẻ cũ, bỏ nút). */
export function formatAdjustmentResultCard(
  adj: AdjustmentLike,
  status: 'APPROVED' | 'REJECTED',
  approverRoleLabel: string,
  approverName: string,
  note?: string,
): string {
  const meta = adjustmentKindMeta(adj?.reason || '');
  const id = String(adj?.adjustment_id || '');
  const approved = status === 'APPROVED';
  return [
    uiHeader(
      approved ? '✅ <b>PHIẾU ĐÃ ĐƯỢC DUYỆT</b>' : '❌ <b>PHIẾU BỊ TỪ CHỐI</b>',
      `${meta.icon} ${meta.label} · <code>${escapeHtml(id)}</code>`,
    ),
    '',
    uiCard([
      statusChip(status),
      uiField('🛡', 'Người xử lý', escapeHtml(approverName || 'Người duyệt')),
      uiField('🏷️', 'Chức vụ', escapeHtml(approverRoleLabel || 'Nội bộ')),
      uiField('⏱️', 'Số phút', formatMinutes(adj?.minutes_approved ?? adj?.minutes_requested ?? 0)),
      note ? uiField('📝', 'Ghi chú', escapeHtml(note)) : '',
      uiField('🕒', 'Xử lý lúc', escapeHtml(formatVnDateTime(new Date()))),
    ]),
    '',
    uiTip(approved
      ? 'Hệ thống đã cập nhật bảng công và đồng bộ realtime tới nhân viên.'
      : 'Nhân viên sẽ nhận thông báo và có thể gửi lại phiếu mới nếu cần.'),
  ].filter(Boolean).join('\n');
}

/** Thẻ yêu cầu nhập PIN (không hiển thị PIN thật). */
export function formatAdjustmentPinPrompt(
  adj: AdjustmentLike,
  action: 'APPROVED' | 'REJECTED',
  requestedBy: string,
): string {
  const meta = adjustmentKindMeta(adj?.reason || '');
  return [
    uiHeader(
      '🔐 <b>NHẬP PIN XÁC NHẬN</b>',
      `${action === 'APPROVED' ? 'Duyệt' : 'Từ chối'} · ${meta.icon} ${meta.label}`,
    ),
    '',
    uiCard([
      `🆔 <b>Mã phiếu</b> · <code>${escapeHtml(adj?.adjustment_id || '')}</code>`,
      uiField('👤', 'Người thao tác', escapeHtml(requestedBy || 'Nội bộ')),
      uiField('⚡', 'Thao tác', action === 'APPROVED' ? 'Duyệt phiếu' : 'Từ chối phiếu'),
    ]),
    '',
    'Nhập <b>PIN nội bộ</b> của bạn vào chat.',
    uiTip('PIN và tin nhắn hướng dẫn sẽ được xóa ngay sau khi xác minh.'),
  ].filter(Boolean).join('\n');
}

export interface PayrollAutoApproveSummary {
  period: string;
  runId?: string;
  slipCount: number;
  autoApproved: number;
  totalNet?: number;
  actorName?: string;
  branchScope?: string;
}

/** Thẻ thông báo Kế toán gửi lương → hệ thống tự duyệt (ký Giám đốc). */
export function formatPayrollAutoApproveCard(summary: PayrollAutoApproveSummary): string {
  const period = String(summary?.period || '').slice(0, 7);
  const [year, month] = period.split('-');
  const periodLabel = year && month ? `Tháng ${month}/${year}` : (period || 'Kỳ lương');
  const count = Math.max(0, Number(summary?.slipCount) || 0);
  const auto = Math.max(0, Number(summary?.autoApproved) || 0);
  return [
    uiHeader('💰 <b>LƯƠNG ĐÃ ĐƯỢC TỰ ĐỘNG DUYỆT</b>', `${periodLabel} · Kế toán gửi`),
    '',
    uiCard([
      uiField('👤', 'Người gửi', escapeHtml(summary?.actorName || 'Kế toán')),
      summary?.branchScope ? uiField('🏬', 'Phạm vi', escapeHtml(summary.branchScope)) : '',
      uiField('📄', 'Số phiếu phát hành', `${count} phiếu`),
      uiField('✍️', 'Tự ký Giám đốc', `${auto} phiếu`),
      uiField('💵', 'Tổng thực lãnh', formatVnd(summary?.totalNet || 0)),
    ]),
    '',
    uiChip('ok', 'Đã phát hành đến nhân viên'),
    '',
    uiTip('Hệ thống tự gắn chữ ký Giám đốc theo mẫu cấu hình khi Kế toán gửi phiếu.'),
  ].filter(Boolean).join('\n');
}
