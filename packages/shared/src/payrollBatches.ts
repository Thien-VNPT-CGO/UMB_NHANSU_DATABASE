/**
 * ĐỢT TÍNH LƯƠNG — chia 1 kỳ lương thành 2 đợt độc lập:
 *
 *  - Đợt 1 · Khối Cửa hàng (STORE): chỉ tính nhân viên khối Cửa hàng.
 *  - Đợt 2 · Khối Tổng hợp (TONG_HOP): Văn phòng + Xưởng + Sales.
 *
 * Kế toán được chọn tính đợt nào trước cũng được (1 → 2 hoặc 2 → 1), thậm chí
 * tính lại riêng 1 đợt mà không đụng số liệu đợt còn lại. Mỗi đợt sinh 1 kỳ
 * lương (run) riêng, phiếu lương của 2 đợt được gộp lại khi xem kỳ/tháng.
 */
import { payGroupKey } from './payMode.js';

export type PayrollBatchId = 'STORE' | 'TONG_HOP';

/** 'ALL' = tính toàn bộ công ty (tương thích dữ liệu/quy trình cũ). */
export type PayrollBatchScope = PayrollBatchId | 'ALL';

export interface PayrollBatchDef {
  id: PayrollBatchId;
  /** Thứ tự hiển thị mặc định (kế toán vẫn được chọn tính đợt 2 trước). */
  order: number;
  label: string;
  shortLabel: string;
  /** Khối nhân sự thuộc đợt này (giá trị cột `group` của NHAN_VIEN_MASTER). */
  groups: string[];
  desc: string;
  /** Màu nhận diện (dùng cho badge/tile ở cổng Kế toán). */
  color: string;
  bg: string;
}

export const PAYROLL_BATCHES: PayrollBatchDef[] = [
  {
    id: 'STORE',
    order: 1,
    label: 'Khối Cửa hàng',
    shortLabel: 'Cửa hàng',
    groups: ['STORE'],
    desc: 'Toàn bộ nhân viên khối Cửa hàng (STORE) — lương theo ca.',
    color: '#E85D92',
    bg: '#FDF2F7',
  },
  {
    id: 'TONG_HOP',
    order: 2,
    label: 'Khối Tổng hợp',
    shortLabel: 'Tổng hợp',
    groups: ['VAN_PHONG', 'XUONG', 'SALE'],
    desc: 'Khối Văn phòng + Xưởng + Sales — lương tháng/theo ca theo cấu hình từng NV.',
    color: '#0F766E',
    bg: '#ECFDF5',
  },
];

export const PAYROLL_BATCH_ALL_LABEL = 'Toàn công ty';

export function isPayrollBatchId(value: unknown): value is PayrollBatchId {
  const v = String(value ?? '').trim().toUpperCase();
  return v === 'STORE' || v === 'TONG_HOP';
}

/** Chuẩn hóa 1 giá trị đợt từ input thô. Không hợp lệ -> null. */
export function normalizePayrollBatch(value: unknown): PayrollBatchId | null {
  const v = String(value ?? '').trim().toUpperCase();
  if (v === 'STORE' || v === 'CUA_HANG' || v === 'CUAHANG') return 'STORE';
  if (v === 'TONG_HOP' || v === 'TONGHOP') return 'TONG_HOP';
  return null;
}

/** Đợt của 1 nhân viên theo khối (STORE -> đợt 1, còn lại -> đợt 2). */
export function batchOfGroup(group: unknown): PayrollBatchId {
  const g = payGroupKey(group);
  if (g === 'STORE' || g === 'CUA_HANG' || g === 'CUAHANG' || g.startsWith('CUA_HANG')) return 'STORE';
  return 'TONG_HOP';
}

/** Nhân viên thuộc đợt đang chọn? (batch 'ALL' luôn đúng). */
export function employeeInBatch(group: unknown, batch?: PayrollBatchScope | null): boolean {
  if (!batch || batch === 'ALL') return true;
  return batchOfGroup(group) === batch;
}

/** Nhãn tiếng Việt đầy đủ của đợt. */
export function payrollBatchLabel(batch?: PayrollBatchScope | string | null): string {
  const id = String(batch || '').trim().toUpperCase();
  if (!id || id === 'ALL') return PAYROLL_BATCH_ALL_LABEL;
  return PAYROLL_BATCHES.find(b => b.id === id)?.label || id;
}

/** Nhãn ngắn gọn (dùng cho cột bảng). */
export function payrollBatchShortLabel(batch?: PayrollBatchScope | string | null): string {
  const id = String(batch || '').trim().toUpperCase();
  if (!id || id === 'ALL') return 'Tất cả';
  return PAYROLL_BATCHES.find(b => b.id === id)?.shortLabel || id;
}

/**
 * Đợt được MÃ HÓA trong run_id (`PAY_2026_11_STORE_...`) — dùng để khôi phục
 * đợt sau khi đọc lại từ Google Sheets / DB cũ chưa có cột batch_scope.
 * Trả null nếu run cũ (tính gộp toàn công ty).
 */
export function payrollBatchOfRunId(runId?: string | null): PayrollBatchId | null {
  const s = String(runId || '').toUpperCase();
  if (!s) return null;
  if (s.includes('_TONG_HOP_') || s.includes('_TONGHOP_')) return 'TONG_HOP';
  if (s.includes('_STORE_') || s.includes('_CUAHANG_') || s.includes('_CUA_HANG_')) return 'STORE';
  return null;
}

/** Đợt hiệu lực của 1 kỳ lương: ưu tiên batch_scope, sau đó suy ra từ run_id. */
export function batchOfRun(run: any): PayrollBatchScope | null {
  const raw = String(run?.batch_scope ?? '').trim().toUpperCase();
  if (raw === 'STORE' || raw === 'TONG_HOP' || raw === 'ALL') return raw as PayrollBatchScope;
  return payrollBatchOfRunId(run?.run_id);
}

/** Kỳ lương đã qua bước ĐỐI SOÁT (trở lên) — đợt đủ điều kiện xuất PAYMENT. */
export const PAYROLL_RECONCILED_STATUSES = ['RECONCILED', 'APPROVED', 'PUBLISHED', 'PAID'];

export function isRunReconciled(run: any): boolean {
  return PAYROLL_RECONCILED_STATUSES.includes(String(run?.status || '').trim().toUpperCase());
}

/**
 * Các ĐỢT đã ĐỐI SOÁT của 1 kỳ lương.
 *
 * Quy tắc: kỳ nào CÓ run tính RIÊNG theo đợt (STORE/TONG_HOP) thì chỉ tính đúng
 * run của đợt đó. Run GỘP cũ (batch ALL — hoặc run cũ không ghi đợt) KHÔNG được
 * coi là "đã đối soát cả 2 khối", vì như vậy sẽ xuất Payment kèm khối mà kế toán
 * chưa hề đối soát. Chỉ khi kỳ cũ hoàn toàn chưa chia đợt mới suy ra cả 2 khối.
 */
export function reconciledBatchesOfRuns(runs: any[], period?: string | null): Set<PayrollBatchId> {
  const list = (runs || []).filter(r => !period || String(r?.period || '') === String(period));
  const hasBatchRuns = list.some(r => {
    const b = batchOfRun(r);
    return b === 'STORE' || b === 'TONG_HOP';
  });
  const out = new Set<PayrollBatchId>();
  for (const r of list) {
    if (!isRunReconciled(r)) continue;
    const b = batchOfRun(r);
    if (b === 'STORE' || b === 'TONG_HOP') out.add(b);
    else if (!hasBatchRuns) { out.add('STORE'); out.add('TONG_HOP'); }
  }
  return out;
}

/**
 * Mốc phát sinh THẬT của 1 kỳ lương (epoch-ms), ưu tiên timestamp nhúng trong
 * run_id (`PAY_2026_11_STORE_1794199425848`).
 *
 * created_at/updated_at của dữ liệu cũ có thể bị ghi đè lúc đồng bộ Google
 * Sheets (run tính 02/11 hiện created_at 17/11; phiếu zero-net "cập nhật" sau
 * phiếu đã ký) → xếp "mới nhất" theo 2 trường này sẽ chọn nhầm đợt/phiếu cũ.
 */
export function payrollRunTimestamp(run: any): number {
  const m = String(run?.run_id || '').match(/_(\d{10,})$/);
  if (m) {
    const t = Number(m[1]);
    if (Number.isFinite(t) && t > 0) return t;
  }
  const t = Date.parse(String(run?.created_at || run?.updated_at || ''));
  return Number.isFinite(t) ? t : 0;
}

/**
 * BẬT/TẮT khóa quy trình kế toán trên các tab (khóa tuần tự + khóa tháng cũ).
 *
 * `false` = TẮT: Kế toán mở được mọi tab và thao tác mọi bước bất kể thứ tự,
 * kể cả tháng đã kết thúc. Thanh quy trình vẫn hiển thị tiến độ (đã xong/chưa)
 * nhưng không chặn thao tác. Đặt `true` để bật lại khóa như trước.
 */
export const PAYROLL_WORKFLOW_LOCK_ENABLED = false;
