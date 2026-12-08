/**
 * FINANCE MODULE — Cổng Kế toán tính lương (UMB Milk V5.1)
 * Bố cục thiết kế lại: topbar + chuyển dữ liệu tháng + Drive bar +
 * stepper quy trình 8 bước + bảng theo CHI NHÁNH (band + subtotal).
 * Nghiệp vụ giữ nguyên: đối soát → BCC → tính lương → kỳ lương →
 * phiếu lương (KT → GĐ → NV ký) → đã chuyển khoản (khóa + Drive PDF).
 */
// @ts-nocheck
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DollarSign, FileSpreadsheet, Calendar, CalendarRange, CreditCard, CheckCircle,
  PenTool, QrCode, FileText, Users, Loader2, RefreshCw,
  Upload, Download, Printer, ShieldAlert, ArrowRight,
  Plus, Save, LayoutDashboard, Activity, Receipt,
  Send, Check, X, ChevronDown, Folder, HardDrive, Lock,
  Clock, Wallet, History, Archive, Search, FileDown, Building2,
  ShieldCheck, AlertCircle, Banknote, Calculator, Settings2, Inbox,
  Maximize2, Minimize2,
} from 'lucide-react';
import { apiRequest, getApiBase, getAuthToken } from '../services/api.js';
import {
  payslipStage, PAYSLIP_STAGE_LABEL,
  monthShortFolder, periodLabel, parsePeriod,
  getErrorCode,
  PAYROLL_BATCHES, batchOfRun, employeeInBatch, isPayrollBatchId,
  payrollBatchLabel, payrollBatchShortLabel, payrollRunTimestamp,
  reconciledBatchesOfRuns,
  PAYROLL_WORKFLOW_LOCK_ENABLED,
} from '@ubm/shared';
import { SalaryConfigView } from './SalaryConfigView.js';
import { OfficeApprovalsView } from './OfficeApprovalsView.js';
import RateAdjustTab from './RateAdjustTab';
import { FinFullscreenButton } from './FinFullscreen';
import { FINANCE_COLUMN_DEFS as FIN_COL_DEFS, ColumnSettings, financeColHeaderCount as FIN_COL_HEADER_COUNT } from './finance-columns.js';
import { formatVND } from '../utils/FinanceFormat';
import './finance.css';

const BRANCH_LABEL: Record<string, string> = {
  CN130: 'CN1 — 130 Vạn Kiếp', CN261: 'CN2 — 261 Tô Hiến Thành',
  CN120: 'CN3 — 120 Hoàng Diệu 2', CN111: 'CN4 — 111 Tôn Đản',
  XUONG_SX: 'Xưởng Sản Xuất (Củ Chi)', VAN_PHONG: 'Văn Phòng Trụ Sở',
};
const BRANCH_ORDER = ['CN130', 'CN261', 'CN120', 'CN111', 'XUONG_SX', 'VAN_PHONG'];
const branchLabelOf = (id?: string | null) => BRANCH_LABEL[String(id || '').trim()] || String(id || '—');
const orderedBranchKeys = (keys: Iterable<string>) => {
  const set = new Set([...keys].map(k => String(k || 'KHAC')));
  return [...BRANCH_ORDER.filter(k => set.has(k)), ...[...set].filter(k => !BRANCH_ORDER.includes(k)).sort()];
};
const MONTH_KEY = 'ubm_fin_month';
const VN_OFFSET_MS = 7 * 3_600_000;
const currentPeriod = () => new Date(Date.now() + VN_OFFSET_MS).toISOString().slice(0, 7);
const defaultMonth = currentPeriod;
const monthOptions = () => {
  const out: Array<{ value: string; label: string }> = [];
  const base = new Date(Date.now() + VN_OFFSET_MS);
  for (let i = 0; i < 13; i++) {
    const d = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() - i, 1));
    const v = d.toISOString().slice(0, 7);
    out.push({ value: v, label: `Tháng ${v.slice(5, 7)}/${v.slice(0, 4)}${i === 0 ? ' (hiện tại)' : ''}` });
  }
  return out;
};

const STAGE_COLOR: Record<string, { bg: string; fg: string; border: string }> = {
  DRAFT: { bg: '#F1F5F9', fg: '#475569', border: '#CBD5E1' },
  CHO_GD_DUYET: { bg: '#FEF3C7', fg: '#92400E', border: '#FCD34D' },
  CHO_GUI_NV: { bg: '#E0E7FF', fg: '#3730A3', border: '#BFDBFE' },
  CHO_NV_KY: { bg: '#FFEDD5', fg: '#9A3412', border: '#FDBA74' },
  BI_KHIEU_NAI: { bg: '#FEE2E2', fg: '#991B1B', border: '#FCA5A5' },
  CHO_CHUYEN_KHOAN: { bg: '#FEF9C3', fg: '#854D0E', border: '#FDE047' },
  PAID: { bg: '#DCFCE7', fg: '#166534', border: '#86EFAC' },
};

/**
 * Quy trình kế toán (8 bước, khóa tuần tự theo workflow-status):
 * 1 Tổng quan → 2 Đối soát → 3 BCC → 4 Tính lương → 5 Bảng lương → 6 Kỳ lương → 7 Phiếu lương → 8 Thanh toán.
 * Khóa theo tháng: tháng đã hết → khóa toàn bộ (chỉ mở khóa tạm khi rollback có lý do);
 * tháng mới/hiện tại → không khóa theo tháng, chỉ khóa tuần tự.
 */
const PROCESS_STEPS = [
  { id: 'fin-dashboard', label: 'Tổng quan', icon: LayoutDashboard, step: 1 },
  { id: 'fin-timesheet', label: 'Đối soát công', icon: FileSpreadsheet, step: 2 },
  { id: 'fin-bcc', label: 'BCC theo ngày', icon: Calendar, step: 3 },
  { id: 'fin-calculate', label: 'Tính lương', icon: Calculator, step: 4 },
  { id: 'fin-payroll-sheet', label: 'Bảng lương tháng', icon: FileText, step: 5 },
  { id: 'fin-payroll-periods', label: 'Kỳ lương', icon: CalendarRange, step: 6 },
  { id: 'fin-payslips', label: 'Phiếu lương', icon: Receipt, step: 7 },
  { id: 'fin-payment', label: 'Thanh toán', icon: CreditCard, step: 8 },
];
/** Tiện ích & cài đặt (luôn mở, không thuộc chuỗi khóa). */
const UTIL_TABS = [
  { id: 'fin-signatures', label: 'Chữ ký mẫu', icon: PenTool },
  { id: 'fin-bank-qr', label: 'QR ngân hàng NV', icon: QrCode },
  { id: 'fin-rate-adjust', label: 'Điều chỉnh lương ca', icon: Banknote },
  { id: 'bank-changes', label: 'Duyệt đổi STK', icon: CreditCard },
  { id: 'office-approvals', label: 'Duyệt văn phòng', icon: FileText },
  { id: 'fin-salary-config', label: 'Cấu hình lương CB', icon: Settings2 },
];
const ALL_TAB_IDS = [...PROCESS_STEPS.map(t => t.id), ...UTIL_TABS.map(t => t.id)];

const accentStrip = (s: unknown) => String(s ?? '').replace(/đ/g, 'd').replace(/Đ/g, 'D').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
/** Slug ngân hàng cho ảnh VietQR (img.vietqr.io). */
const vietQrSlug = (bankName?: string | null) => {
  const s = String(bankName || '').trim().toLowerCase();
  if (s.includes('vietcom') || s === 'vcb') return 'vietcombank';
  if (s.includes('techcom') || s === 'tcb') return 'techcombank';
  if (s.includes('sacom') || s.includes('stb')) return 'sacombank';
  if (s.includes('mb') || s.includes('quan doi')) return 'mbbank';
  if (s.includes('bidv')) return 'bidv';
  if (s.includes('vietin') || s === 'ctg') return 'vietinbank';
  if (s.includes('acb') || s.includes('a chau')) return 'acb';
  if (s.includes('vpbank') || s.includes('vp')) return 'vpbank';
  if (s.includes('tpbank') || s.includes('tp') || s.includes('tien phong')) return 'tpbank';
  if (s.includes('hdbank') || s.includes('hdb')) return 'hdbank';
  if (s.includes('vib')) return 'vib';
  if (s.includes('shb')) return 'shb';
  if (s.includes('ocb')) return 'ocb';
  if (s.includes('msb') || s.includes('hang hai')) return 'msb';
  if (s.includes('agribank') || s.includes('nong nghiep')) return 'agribank';
  return accentStrip(s).toLowerCase().replace(/[^a-z0-9]/g, '') || 'vietcombank';
};
/** Tự lấy thông tin ngân hàng đúng NV: ưu tiên snapshot trên phiếu, thiếu thì
 * lấy từ hồ sơ nhân viên hiện tại (allEmployees) theo employee_id. */
const bankOfSlip = (s: any, allEmployees: any[] = []) => {
  const pick = (o: any) => ({ bank_name: String(o?.bank_name || o?.bankName || '').trim(), bank_account: String(o?.bank_account || o?.bankAccount || '').trim(), bank_holder: String(o?.bank_holder || o?.bankHolder || '').trim() });
  const fromSlip = pick(s);
  if (fromSlip.bank_account) return fromSlip;
  const emp = (allEmployees || []).find((e: any) => String(e?.employee_id) === String(s?.employee_id) || String(e?.employee_code) === String(s?.employee_code));
  const fromEmp = pick(emp || {});
  return fromEmp.bank_account ? fromEmp : fromSlip;
};
const copyText = async (t: string, showToast?: (m: string) => void) => {
  try {
    await navigator.clipboard.writeText(t);
    showToast?.(`Đã copy: ${t}`);
  } catch { showToast?.('Không copy được — bấm giữ để copiar tay'); }
};
/** QR phóng to khi đưa chuột vào + bấm để mở lớn. Số tiền trong QR đã gắn theo phiếu. */
function QrZoom({ src, alt, amountLabel, subLabel, size = 64 }: { src: string; alt: string; amountLabel?: string; subLabel?: string; size?: number }) {
  const [open, setOpen] = React.useState(false);
  const [hover, setHover] = React.useState(false);
  return (
    <>
      <span className="fin-qr-wrap" onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)} onClick={() => setOpen(true)} title={`Bấm để mở lớn — quét là tiền tự hiện: ${amountLabel || ''}`}>
        <img src={src} alt={alt} className="fin-qr" style={{ width: size, height: size, transform: hover ? 'scale(2.4)' : undefined, zIndex: hover ? 5 : undefined }} onError={(e: any) => { (e.target as any).style.display = 'none'; }} />
      </span>
      {open && (
        <div className="fin-qr-modal" onClick={() => setOpen(false)} role="dialog" aria-label="VietQR chuyển khoản">
          <div className="fin-qr-modal-card" onClick={e => e.stopPropagation()}>
            <div style={{ fontWeight: 800, fontSize: 14 }}>Quét VietQR để chuyển khoản</div>
            {amountLabel && <div style={{ fontSize: 13, fontWeight: 800, color: '#059669', marginTop: 2 }}>Số tiền tự động: {amountLabel}</div>}
            {subLabel && <div style={{ fontSize: 11, color: 'var(--fin-muted)', marginTop: 2 }}>{subLabel}</div>}
            <img src={src} alt={alt} style={{ width: 280, height: 280, margin: '12px auto', display: 'block', border: '1px solid #e2e8f0', borderRadius: 12, background: '#fff', padding: 8 }} />
            <div style={{ fontSize: 11, color: 'var(--fin-muted)' }}>Mở app ngân hàng → Quét QR → số tiền đã điền sẵn theo phiếu. Bấm ra ngoài để đóng.</div>
          </div>
        </div>
      )}
    </>
  );
}
/** QR chuyển khoản có số tiền theo phiếu (khi đã biết thực lãnh). */
const slipQrUrlOf = (s: any, allEmployees: any[] = []) => {
  const b = bankOfSlip(s, allEmployees);
  const acct = String(b.bank_account || '').trim();
  if (!acct) return null;
  const amt = Math.max(0, Math.round(Number(s?.thuc_lanh ?? s?.net_pay) || 0));
  const info = `LUONG ${s?.period || ''} ${s?.employee_code || ''}`.slice(0, 50);
  const holder = String(b.bank_holder || s?.full_name || '').slice(0, 50);
  return `https://img.vietqr.io/image/${vietQrSlug(b.bank_name)}-${encodeURIComponent(acct)}-compact2.png?amount=${amt}&addInfo=${encodeURIComponent(info)}&accountName=${encodeURIComponent(holder)}`;
};
/** QR đây/mã STK tự do (không gắn số tiền) — dùng tab QR Ngân Hàng NV. */
const bankQrUrlOf = (b: string, acct: string, holder?: string) => {
  if (!String(acct || '').trim()) return null;
  return `https://img.vietqr.io/image/${vietQrSlug(b)}-${encodeURIComponent(acct.trim())}-compact2.png?accountName=${encodeURIComponent(String(holder || '').slice(0, 50))}`;
};

/** Gom list theo chi nhánh — trả về [{id, rows}] theo thứ tự chuẩn toàn hệ thống. */
function branchGroups<T>(items: T[], getBranch: (x: T) => any) {
  const map = new Map<string, T[]>();
  for (const it of items) {
    const k = String(getBranch(it) ?? '—');
    const arr = map.get(k);
    if (arr) arr.push(it); else map.set(k, [it]);
  }
  return orderedBranchKeys(map.keys()).map(id => ({ id, rows: map.get(id)! }));
}

const sumBy = (rows: any[], key: string) => rows.reduce((s, r) => s + (Number(r?.[key]) || 0), 0);
const r1 = (n: number) => Math.round(n * 10) / 10;
const fmtDateTime = (v?: string | null) => (v ? new Date(v).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', year: 'numeric' }) : '—');

/* ---------- Full-column helper cho bảng phiếu lương (mọi bước Finance) ----------
 * Hiển thị ĐỦ các cột theo công thức Excel:
 * Giờ công · Lương ca · Phụ cấp · LCB · OT thêm · Bonus · TỔNG CỘNG
 * · Trừ KPI/phạt · Ứng lương · Trừ đồng phục · TỔNG LƯƠNG · THỰC LÃNH
 * Dùng chung cho: Bảng lương tháng, Kỳ lương, Phiếu lương, Thanh toán.
 */
const slipCalc = (s: any) => {
  const banCa = Number(s?.standard_pay) || 0;
  const lcb = Number(s?.luong_cb) || 0;
  const phuCap = Number(s?.allowance) || 0;
  const ot = Number(s?.ot_extra) || 0;
  const bonus = Number(s?.bonus) || 0;
  const tongCong = Number(s?.tong_cong) || (banCa + lcb + phuCap + ot + bonus);
  const truKpiPhat = (Number(s?.tru_kpi) || 0) + (Number(s?.deduction) || 0);
  const ung = Number(s?.ung_luong) || 0;
  const dongPhuc = Number(s?.dong_phuc) || 0;
  const tongLuong = Number(s?.tong_luong) || (tongCong - truKpiPhat);
  const thuc = Number(s?.thuc_lanh ?? s?.net_pay) || 0;
  return { banCa, lcb, phuCap, ot, bonus, tongCong, truKpiPhat, ung, dongPhuc, tongLuong, thuc, gio: Number(s?.standard_hours) || 0 };
};
const sumCalc = (rows: any[]) => rows.reduce((acc, s) => {
  const c = slipCalc(s);
  (['banCa','lcb','phuCap','ot','bonus','tongCong','truKpiPhat','ung','dongPhuc','tongLuong','thuc','gio'] as const).forEach(k => { (acc as any)[k] += (c as any)[k]; });
  return acc;
}, { banCa: 0, lcb: 0, phuCap: 0, ot: 0, bonus: 0, tongCong: 0, truKpiPhat: 0, ung: 0, dongPhuc: 0, tongLuong: 0, thuc: 0, gio: 0 } as ReturnType<typeof slipCalc>);

export interface FinanceModuleProps {
  activeTab: string; currentUser: any; allEmployees: any; shifts: any;
  payrollRuns: any; branches: any; salaryConfigs: any;
  systemNotifications: any; showToast: (msg: string) => void;
  onRefreshData?: () => void | Promise<void>; onSyncSheets?: () => void | Promise<void>; onPushSheets?: () => void | Promise<void>;
  /** Điều hướng tab (sidebar của cổng admin) — dùng cho nút "Quay về bước đang xử lý". */
  onNavigateTab?: (id: string) => void;
}

export default function FinanceModule(props: FinanceModuleProps) {
  const {
    activeTab, currentUser, allEmployees, shifts, payrollRuns, branches,
    salaryConfigs, showToast, onRefreshData, onPushSheets, onNavigateTab,
  } = props;
  const isFinance = String((currentUser as any)?.role || '').toUpperCase() === 'FINANCE';
  const curPeriod = useMemo(() => currentPeriod(), []);
  const [month, setMonth] = useState<string>(() => {
    const saved = localStorage.getItem(MONTH_KEY);
    if (/^\d{4}-(0[1-9]|1[0-2])$/.test(saved || '')) return saved || curPeriod;
    return curPeriod;
  });
  // Tháng xử lý hiện tại — mọi request workflow/bảng đều gắn theo tháng này (độc lập theo tháng).
  const monthRef = useRef(month);
  useEffect(() => {
    localStorage.setItem(MONTH_KEY, month);
    monthRef.current = month;
  }, [month]);
  const isCurrentMonth = month === curPeriod;
  const options = useMemo(() => {
    const base = monthOptions();
    if (month && !base.some(o => o.value === month)) {
      base.push({ value: month, label: periodLabel(month) });
    }
    return base;
  }, [month]);

  /** Hiển thị cột theo bảng — danh sách cột + nút panel nằm ở finance-columns.tsx
   *  (dùng chung cho cả các tab tách file như RateAdjustTab / SalaryConfigView). */
  const [colVis, setColVis] = useState<Record<string, Record<string, boolean>>>({});
  const [colVisSaving, setColVisSaving] = useState(false);
  // Mở/đóng panel chọn cột: mỗi ColumnSettings tự quản lý, không cần state chung.
  const colsVisible = useCallback((tabId: string) => {
    const defs = FIN_COL_DEFS[tabId] || [];
    return {
      show: (key: string) => colVis?.[tabId]?.[key] !== false,
      defs,
    };
  }, [colVis]);
  // ADMIN chỉ DUYỆT phiếu lương kỳ → ẩn cột "Sửa trực tiếp" (thao tác của Kế toán).
  const payrollPeriodsCols = useMemo(() => {
    const c = colsVisible('fin-payroll-periods');
    if (isFinance) return c;
    return { ...c, show: (key: string) => key !== 'edit' && c.show(key) };
  }, [colsVisible, isFinance]);
  // Lưu ẩn/hiện cột: debounce 300ms + LUÔN gửi trạng thái MỚI NHẤT.
  // Trước đây bấm nhanh nhiều cột thì chỉ lần bấm đầu được lưu (các lần sau bị
  // bỏ vì đang có request) → F5 lại thấy cột cũ. Giờ gộp mọi lần bấm và gửi
  // bản cuối cùng, kể cả khi có thay đổi mới trong lúc đang lưu.
  const colVisPendingRef = useRef<Record<string, Record<string, boolean>> | null>(null);
  const colVisTimerRef = useRef<number | null>(null);
  const colVisInFlightRef = useRef(false);
  const flushColVis = useCallback(async () => {
    if (colVisInFlightRef.current) return;
    const payload = colVisPendingRef.current;
    if (!payload) return;
    colVisPendingRef.current = null;
    colVisInFlightRef.current = true;
    setColVisSaving(true);
    try {
      await apiRequest('/payroll/table-columns', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ columns: payload }) });
    } catch (e: any) {
      showToast?.(e?.message || 'Lưu ẩn/hiện cột thất bại');
    } finally {
      colVisInFlightRef.current = false;
      setColVisSaving(false);
      // Có thay đổi mới phát sinh trong lúc đang lưu -> gửi tiếp bản mới nhất.
      if (colVisPendingRef.current) {
        if (colVisTimerRef.current) window.clearTimeout(colVisTimerRef.current);
        colVisTimerRef.current = window.setTimeout(() => { void flushColVis(); }, 250);
      }
    }
  }, [showToast]);
  const saveColVis = useCallback((next: Record<string, Record<string, boolean>>) => {
    colVisPendingRef.current = next;
    if (colVisTimerRef.current) window.clearTimeout(colVisTimerRef.current);
    colVisTimerRef.current = window.setTimeout(() => { void flushColVis(); }, 300);
  }, [flushColVis]);

  const toggleCol = useCallback((tabKey: string, colKey: string) => {
    setColVis(prev => {
      const next: Record<string, Record<string, boolean>> = {
        ...prev,
        [tabKey]: { ...(prev?.[tabKey] || {}), [colKey]: (prev?.[tabKey] || {})[colKey] === false ? true : false },
      };
      const defs = FIN_COL_DEFS[tabKey] || [];
      const visibleDefs = defs.filter(d => next[tabKey][d.key] !== false).length;
      if (visibleDefs === 0) return prev;
      void saveColVis(next);
      return next;
    });
  }, [saveColVis]);

  const showAllCols = useCallback((tabKey: string) => {
    const defs = FIN_COL_DEFS[tabKey] || [];
    const allTrue: Record<string, boolean> = {};
    defs.forEach(d => { allTrue[d.key] = true; });
    setColVis(prev => {
      const next = { ...prev, [tabKey]: allTrue };
      void saveColVis(next);
      return next;
    });
  }, [saveColVis]);

  const [workflow, setWorkflow] = useState<any>(null);
  const [syncStatus, setSyncStatus] = useState<any>(null);
  const [driveConfigured, setDriveConfigured] = useState(false);
  const [lastSync, setLastSync] = useState<any>(null);
  const [slips, setSlips] = useState<any[]>([]);
  const [slipsLoading, setSlipsLoading] = useState(false);
  const [exportingAllSlips, setExportingAllSlips] = useState(false);
  const [exportingSlipsExcel, setExportingSlipsExcel] = useState(false);
  const [exportingSlipsExcelDrive, setExportingSlipsExcelDrive] = useState(false);
  const [runs, setRuns] = useState<any[]>([]);
  const [runsLoading, setRunsLoading] = useState(false);
  const [formula, setFormula] = useState<any>(null);
  const [inputs, setInputs] = useState<any[]>([]);
  const [inputsLoading, setInputsLoading] = useState(false);
  const [finSheet, setFinSheet] = useState<any>(null);
  const [finSheetLoading, setFinSheetLoading] = useState(false);
  const [finSheetSync, setFinSheetSync] = useState<any>(null);
  const [calcBusy, setCalcBusy] = useState(false);
  // Nhập tay: lưu local ngay + debounce PUT 800ms (trước đây mỗi phím gõ là 1 PUT +
  // ghi đè toàn bộ tab Sheets → Google chặn quota → "nhập tay không hoạt động").
  const inputsRef = useRef<any[]>([]);
  /** Kỳ đã nạp xong bảng nhập tay — dùng để nạp lại khi lần nạp trước bị hoãn
   *  vì đang lưu dữ liệu của tháng cũ (tránh tháng mới trắng bảng/ghi chú). */
  const inputsLoadedPeriodRef = useRef<string | null>(null);
  const inputTimersRef = useRef<Map<string, any>>(new Map());
  const inputPendingRef = useRef<Map<string, { employeeId: string; field: string }>>(new Map());
  const inputInflightRef = useRef(0);
  const [pendingCount, setPendingCount] = useState(0);
  const [inputsSaving, setInputsSaving] = useState(false);
  const [inputsSavedAt, setInputsSavedAt] = useState<Date | null>(null);
  useEffect(() => { inputsRef.current = inputs; }, [inputs]);
  // RÀNG BUỘC KỲ: bảng nhập tay/ghi chú CHỈ nhận dòng có period === tháng đang
  // chọn. Lọc ngay ở nguồn để dù đang ở nhịp render đầu tiên sau khi đổi tháng
  // (effect xóa inputs chưa chạy) thì ghi chú của tháng trước cũng không thể
  // hiện lên hay bị autosave ghi chéo sang tháng mới.
  const monthInputs = useMemo(
    () => (Array.isArray(inputs) ? inputs : []).filter(
      (i: any) => String(i?.period || '') === String(month),
    ),
    [inputs, month],
  );
  // Đổi tháng: XÓA NGAY trạng thái tháng cũ (workflow/phiếu/kỳ/bảng công/nhập tay) để
  // tháng mới KHÔNG hiển thị khóa/mở theo quy trình của tháng cũ. Các response cũ
  // về trễ sẽ bị bỏ qua (kiểm tra monthRef trước khi set trong từng loader).
  useEffect(() => {
    setWorkflow(null);
    setSlips([]);
    setRuns([]);
    setFinSheet(null);
    setFormula(null);
    setInputs([]);
    // Ghi chú nhập tay CHỈ thuộc từng tháng: đổi tháng thì bỏ trạng thái "đã lưu"
    // của tháng cũ và đánh dấu chưa nạp kỳ mới.
    setInputsSavedAt(null);
    inputsLoadedPeriodRef.current = null;
  }, [month]);

  const mountedRef = useRef(true);
  // Chống "tự reload" làm mất ô đang gõ: nếu kế toán đang focus 1 ô nhập trong
  // module thì HOÃN việc tải lại dữ liệu chỉnh sửa (inputs) sang lần realtime sau.
  const rootRef = useRef<HTMLDivElement | null>(null);
  // Gộp bão realtime: backend bắn nhiều data:updated liên tiếp (điểm danh, lịch,
  // pull Sheets 15s...) — mỗi event một lần refresh sẽ nhấp nháy bảng & đốt API.
  // Gộp về 1 lần refresh "trailing" 2s, chỉ khi đang ở tab cần dữ liệu đó.
  const refreshTimerRef = useRef<any>(null);
  const api = useCallback((path: string, opts?: RequestInit) => apiRequest(path, opts), []);
  const post = useCallback((path: string, body: any, extra?: any) => api(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}), ...extra } as any), [api]);
  const put = useCallback((path: string, body: any) => api(path, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }), [api]);

  // Fix ReferenceError: Cannot access 'Bt' before initialization (TDZ):
  // Loaders MUST be declared BEFORE refreshCurrentTab / handleRealtime that
  // list them in their useCallback dependency arrays.
  // Mỗi loader gắn theo đúng tháng tại lúc gọi (monthRef) và CHỈ nhận kết quả
  // khi tháng đó còn đang hiển thị — chống race khi đổi tháng nhanh làm tháng mới
  // nhận khóa/mở của tháng cũ (tháng nào theo tháng đó).
  const loadWorkflow = useCallback(async () => { const p = monthRef.current; try { const wf = await api(`/payroll/workflow-status?period=${encodeURIComponent(p)}`); if (monthRef.current === p && String((wf as any)?.period || p) === p) setWorkflow(wf); } catch { if (monthRef.current === p) setWorkflow(null); } }, [api]);
  const loadRuns = useCallback(async () => { setRunsLoading(true); try { const d = await api('/payroll/runs'); setRuns(Array.isArray(d) ? d : []); } catch { setRuns([]); } finally { setRunsLoading(false); } }, [api]);
  const loadSlips = useCallback(async () => { const p = monthRef.current; setSlipsLoading(true); try { const d = await api(`/payroll/period-slips/${encodeURIComponent(p)}`); if (monthRef.current !== p) return; setSlips((d as any)?.slips || []); } catch { if (monthRef.current === p) setSlips([]); } finally { if (monthRef.current === p) setSlipsLoading(false); } }, [api]);
  const loadFinSheet = useCallback(async () => { const p = monthRef.current; setFinSheetLoading(true); try { const fs = await api(`/admin/reports/finance-timesheet?period=${encodeURIComponent(p)}&branchScope=*`); if (monthRef.current !== p) return; setFinSheet(fs); if (activeTab === 'fin-dashboard') { try { setFinSheetSync(await api('/payroll/sync-status')); } catch { setFinSheetSync(null); } } } catch { if (monthRef.current === p) setFinSheet(null); } finally { if (monthRef.current === p) setFinSheetLoading(false); } }, [api, activeTab]);
  const loadFormula = useCallback(async () => { const p = monthRef.current; try { const f = await api(`/payroll/formula/${encodeURIComponent(p)}`); if (monthRef.current === p) setFormula(f); } catch { if (monthRef.current === p) setFormula(null); } }, [api]);
  const loadInputs = useCallback(async () => {
    // KHÔNG ghi đè ô đang gõ / đang chờ lưu / đang gửi: một sự kiện realtime
    // chen ngang có thể trả về bản cũ hơn và xóa sạch số Kế toán vừa nhập.
    if (inputPendingRef.current.size > 0 || inputTimersRef.current.size > 0 || inputInflightRef.current > 0) return;
    const p = monthRef.current;
    setInputsLoading(true);
    try {
      const arr: any[] = await api(`/payroll/inputs/${encodeURIComponent(p)}`);
      // Lần nữa sau khi await: người dùng có thể vừa bắt đầu gõ hoặc vừa đổi tháng.
      if (monthRef.current !== p) return;
      if (inputPendingRef.current.size > 0 || inputTimersRef.current.size > 0 || inputInflightRef.current > 0) return;
      inputsLoadedPeriodRef.current = p;
      // Chỉ nhận dòng đúng kỳ; dòng cũ thiếu period được gán kỳ hiện tại vì API
      // đã lọc theo kỳ. Tuyệt đối không đưa dòng của tháng khác vào state.
      const rows = (Array.isArray(arr) ? arr : [])
        .filter((i: any) => !i?.period || String(i.period) === p)
        .map((i: any) => ({ ...i, period: String(i?.period || p), note: String(i?.note ?? '') }));
      setInputs(rows);
    } catch {
      if (monthRef.current === p) {
        inputsLoadedPeriodRef.current = p;
        setInputs([]);
      }
    } finally { if (monthRef.current === p) setInputsLoading(false); }
  }, [api]);
  const loadDriveStatus = useCallback(async () => { const p = monthRef.current; try { const st = await api(`/payroll/drive-sync/status?period=${encodeURIComponent(p)}`); if (monthRef.current === p) { setSyncStatus(st); setDriveConfigured(!!st?.configured); } } catch { if (monthRef.current === p) setDriveConfigured(false); } }, [api]);
  const loadColVis = useCallback(async () => { try { const d: any = await api('/payroll/table-columns'); if (d?.columns) setColVis(d.columns); } catch { /* giữ mặc định hiện tất cả */ } }, [api]);

  /** Đang có ô nhập liệu trong module được focus → không clobber dữ liệu đang gõ. */
  const isUserEditing = useCallback(() => {
    try {
      const el = document.activeElement as HTMLElement | null;
      if (!el) return false;
      const tag = el.tagName;
      return (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') && !!rootRef.current?.contains(el);
    } catch { return false; }
  }, []);

  // Nạp lại bảng nhập tay khi lần nạp trước bị HOÃN (đang lưu ô của tháng cũ).
  // Không có bước này, đổi tháng đúng lúc PUT đang chạy sẽ khiến tháng mới trắng
  // bảng (và mất ghi chú đã có) cho tới lần realtime/F5 kế tiếp.
  useEffect(() => {
    if (activeTab !== 'fin-calculate') return;
    if (pendingCount > 0 || inputsSaving) return;
    if (inputsLoadedPeriodRef.current === month) return;
    void loadInputs();
  }, [activeTab, month, pendingCount, inputsSaving, loadInputs]);

  const refreshCurrentTab = useCallback(() => {
    loadWorkflow();
    if (['fin-timesheet', 'fin-bcc', 'fin-dashboard', 'fin-calculate', 'fin-payroll-sheet'].includes(activeTab)) loadFinSheet();
    if (['fin-payslips', 'fin-payment', 'fin-payroll-periods', 'fin-signatures'].includes(activeTab)) loadSlips();
    if (['fin-payroll-periods', 'fin-dashboard', 'fin-calculate', 'fin-payment'].includes(activeTab)) loadRuns();
    if (activeTab === 'fin-calculate') { loadFormula(); if (!isUserEditing()) loadInputs(); }
    if (activeTab === 'fin-payment') loadSlips();
    // KHÔNG gọi onRefreshData (loadAllData 10 API của App) trong realtime nữa;
    // nút "Tải lại" trên topbar vẫn gọi onRefreshData như cũ.
  }, [activeTab, loadWorkflow, loadFinSheet, loadSlips, loadRuns, loadFormula, loadInputs, isUserEditing]);

  const handleRealtime = useCallback((evt: CustomEvent) => {
    // Một số tín hiệu làm mới có chủ đích (ubm:fin-timesheet-reload /
    // ubm:payslips-reload) không kèm entity — vẫn phải nạp lại tab đang mở.
    const ent = String((evt.detail as any)?.entity || 'all');
    if (!ent) return;
    // Mọi nguồn dữ liệu của quy trình (công, ca, nghỉ, đổi ca, lương, phiếu,
    // nhân sự) đều có thể làm đổi trạng thái bước 1–7 → nạp lại workflow ngay
    // tại thời điểm dữ liệu vừa ghi xong để tab khóa/mở realtime (không F5).
    // Workflow là API nhẹ nên gọi NGAY; bảng số liệu nặng hơn vẫn gom 2s mới tải.
    const workflowEnt = [
      'all', 'payroll', 'payslips', 'employees',
      'attendance', 'shift', 'shift-rereg', 'schedules', 'schedule',
      'swap', 'swaps', 'leave', 'leaves', 'weekly-off',
      'adjustments', 'office-adjustments', 'office-attendance', 'office-leaves',
    ].includes(ent);
    if (!workflowEnt) return;
    try { void loadWorkflow(); } catch { /* noop */ }
    // Debounce trailing 2s cho bảng: 10 sự kiện liên tiếp trong 2s chỉ tải 1 lần.
    if (refreshTimerRef.current) return;
    refreshTimerRef.current = setTimeout(() => {
      refreshTimerRef.current = null;
      if (!mountedRef.current) return;
      refreshCurrentTab();
    }, 2000);
  }, [refreshCurrentTab, loadWorkflow]);

  // Đổi lương 1 NV ở tab Cấu hình lương (máy này): bảng công + phiếu phải thấy
  // lương mới ngay, không chờ sự kiện socket vòng qua App (socket báo máy khác).
  const handleSalarySaved = useCallback(() => {
    if (['fin-timesheet', 'fin-bcc', 'fin-dashboard', 'fin-calculate', 'fin-payroll-sheet'].includes(activeTab)) loadFinSheet();
    if (activeTab === 'fin-calculate' && !isUserEditing()) loadInputs();
    loadWorkflow();
  }, [activeTab, loadFinSheet, loadInputs, loadWorkflow, isUserEditing]);

  useEffect(() => {
    window.addEventListener('ubm:fin-timesheet-reload', handleRealtime as any);
    window.addEventListener('ubm:payslips-reload', handleRealtime as any);
    window.addEventListener('data:updated', handleRealtime as any);
    window.addEventListener('ubm:salary-config-saved', handleSalarySaved as any);
    return () => { mountedRef.current = false; if (refreshTimerRef.current) { clearTimeout(refreshTimerRef.current); refreshTimerRef.current = null; } window.removeEventListener('ubm:fin-timesheet-reload', handleRealtime as any); window.removeEventListener('ubm:payslips-reload', handleRealtime as any); window.removeEventListener('data:updated', handleRealtime as any); window.removeEventListener('ubm:salary-config-saved', handleSalarySaved as any); };
  }, [handleRealtime, handleSalarySaved]);

  useEffect(() => {
    loadWorkflow();
    loadColVis();
    switch (activeTab) {
      case 'fin-dashboard': loadFinSheet(); loadRuns(); break;
      case 'fin-timesheet': case 'fin-bcc': case 'fin-calculate': case 'fin-payroll-sheet': loadFinSheet(); if (activeTab === 'fin-calculate') { loadFormula(); loadInputs(); loadRuns(); } break;
      case 'fin-payroll-periods': loadRuns(); loadSlips(); break;
      case 'fin-payslips': case 'fin-signatures': loadSlips(); break;
      case 'fin-payment': loadSlips(); loadRuns(); break;
    }
    if (activeTab === 'fin-payment' || activeTab === 'fin-payslips') loadDriveStatus();
  }, [activeTab, month, loadWorkflow, loadFinSheet, loadRuns, loadSlips, loadFormula, loadInputs, loadDriveStatus, loadColVis]);

  // Realtime ẩn/hiện cột: máy khác của CÙNG tài khoản kế toán vừa bấm lưu ->
  // tải lại cấu hình cột ngay (backend bắn data:updated action=finance-table-columns).
  // Bỏ qua khi máy này đang có thay đổi chưa lưu xong — tránh ghi đè lựa chọn
  // vừa bấm bằng bản cũ trên server (echo của chính mình).
  useEffect(() => {
    const onColsReload = () => {
      if (colVisPendingRef.current || colVisInFlightRef.current) return;
      void loadColVis();
    };
    window.addEventListener('ubm:finance-columns-reload', onColsReload as any);
    return () => window.removeEventListener('ubm:finance-columns-reload', onColsReload as any);
  }, [loadColVis]);

  // QUY TRÌNH TUẦN TỰ + KHÓA KHI HOÀN TẤT (realtime theo workflow-status):
  //  - Bước ĐÃ HOÀN TẤT -> khóa lại (tránh sửa số liệu đã chốt).
  //  - Bước CHƯA MỞ (bước trước chưa xong) -> khóa, chờ tới lượt.
  //  - Chỉ bước ĐANG XỬ LÝ (chưa xong, bước trước đã xong) là mở.
  //  - Tháng đã hết (periodMeta.monthLocked) -> khóa TOÀN BỘ bước; tháng mới/hiện tại
  //    không khóa theo tháng. Kế toán mở khóa tạm bằng nút "Quay về bước trước".
  // Workflow nạp lại ngay khi có sự kiện socket (handleRealtime gọi loadWorkflow),
  // nên khóa/mở thay đổi realtime, không cần F5.
  const monthLocked = PAYROLL_WORKFLOW_LOCK_ENABLED && !!workflow?.periodMeta?.monthLocked;
  const monthUnlockInfo = workflow?.periodMeta?.monthUnlock || null;
  const complainedCount = Number(workflow?.periodMeta?.complainedCount || 0);
  const tabLocked = useMemo(() => {
    if (!workflow?.steps?.length) return new Map<string, { locked: boolean; done: boolean; reason: string; completedReason: string; stat: string; completedAt: string; lockedDueToMonth: boolean; previousStepId: string | null; previousTitle: string | null; canRollback: boolean; canGoBack: boolean }>();
    const m = new Map<string, { locked: boolean; done: boolean; reason: string; completedReason: string; stat: string; completedAt: string; lockedDueToMonth: boolean; previousStepId: string | null; previousTitle: string | null; canRollback: boolean; canGoBack: boolean }>();
    for (const s of workflow.steps) {
      const idx = workflow.steps.indexOf(s);
      const prev = idx > 0 ? workflow.steps[idx - 1] : null;
      const done = !!s.done;
      const pending = !!(prev && !prev.done);
      const lockedDueToMonth = PAYROLL_WORKFLOW_LOCK_ENABLED && (!!s.lockedDueToMonth || !!monthLocked);
      // Tắt khóa quy trình (PAYROLL_WORKFLOW_LOCK_ENABLED = false): tab nào cũng mở.
      const locked = PAYROLL_WORKFLOW_LOCK_ENABLED
        ? (typeof s.locked === 'boolean' ? !!s.locked : (done || pending))
        : false;
      const monthReason = lockedDueToMonth ? 'Tháng đã kết thúc — quy trình kế toán của tháng này đã KHÓA (chỉ xem). Nếu bước nào sai, bấm "Quay về bước trước" để mở khóa tạm và xử lý lại.' : '';
      m.set(s.id, {
        locked,
        done,
        reason: lockedDueToMonth ? monthReason : (pending ? (prev.reason || 'Vui lòng hoàn tất bước trước.') : ''),
        completedReason: done && !lockedDueToMonth ? `Bước "${s.title || s.id}" đã hoàn tất — tab đã khóa để giữ số liệu đã chốt.` : (done ? `Bước "${s.title || s.id}" đã hoàn tất và tháng đã khóa — tab đã khóa để giữ số liệu đã chốt.` : ''),
        stat: s.stat,
        completedAt: s.completedAt || '',
        lockedDueToMonth,
        previousStepId: s.previousStepId || prev?.id || null,
        previousTitle: s.previousTitle || prev?.title || null,
        canRollback: !!s.canRollback,
        canGoBack: !!s.canGoBack || !!prev,
      });
    }
    return m;
  }, [workflow, monthLocked]);
  // Bước đang xử lý: chưa done đầu tiên theo đúng thứ tự workflow.
  const currentOpenStep = useMemo(() => {
    if (!workflow?.steps?.length) return null;
    return workflow.steps.find((s: any) => !s.done) || null;
  }, [workflow]);

  const isTabOpen = (id: string) => { const l = tabLocked.get(id); return !l ? true : !l.locked; };
  const stageBadge = (stage?: string | null) => { const c = (STAGE_COLOR as any)[String(stage || 'DRAFT')]; return { ...c, label: (PAYSLIP_STAGE_LABEL as any)[String(stage || 'DRAFT')] || '—' }; };
  const slipQrUrl = (s: any) => slipQrUrlOf(s, allEmployees);

  // --- QUAY VỀ BƯỚC TRƯỚC (khi bước sai): ghi lý do, mở đúng bước mục tiêu lại
  //     (backend workflowOverride ép bước mục tiêu chưa xong), rồi điều hướng về
  //     bước trước. Realtime qua workflow-status. Cho phép kể cả PAID.
  //     Lấy tiêu đề bước trước từ TAB ĐANG XEM (activeTab), không phải bước đang xử lý.
  const [rollbackBusy, setRollbackBusy] = useState(false);
  const rollbackToPrevious = useCallback(async (toStepId: string, fromTabId?: string) => {
    if (!toStepId) return;
    const lockedInfo = tabLocked.get(fromTabId || activeTab);
    const prevTitle = lockedInfo?.previousTitle || tabLocked.get(toStepId)?.previousTitle || '';
    const reason = window.prompt(`Quay về bước trước${prevTitle ? ` (${prevTitle})` : ''}?\nBước này sẽ MỞ LẠI để sửa (các bước sau khóa lại). Phiếu liên quan sẽ được hoàn về trạng thái trước bước đó. Vui lòng ghi LÝ DO quay về:`);
    if (reason === null) return;
    if (!String(reason).trim()) { showToast('Vui lòng ghi lý do quay về bước trước!'); return; }
    const paidSlips = slips.filter((s: any) => String(s?.status || '').toUpperCase() === 'PAID').length;
    const extraWarn = paidSlips > 0 ? `\n\n⚠️ Kỳ này có ${paidSlips} phiếu PAID — quay về sẽ hoàn ${paidSlips} phiếu để tính lại (xóa chữ ký NV). Hãy đối soát/thu hồi tiền ngoài hệ thống trước!` : '';
    if (!window.confirm(`Xác nhận quay về bước trước với lý do:\n${String(reason).trim()}\n\nTiếp tục?${extraWarn}`)) return;
    setRollbackBusy(true);
    try {
      const r: any = await post('/payroll/workflow/rollback', { period: month, stepId: toStepId, reason: String(reason).trim() });
      const payload: any = r?.result ?? r ?? {};
      const wf = payload?.workflow || r?.workflow || null;
      if (wf) setWorkflow(wf);
      showToast(`Đã quay về bước trước — hoàn ${payload?.revertedSlips ?? r?.revertedSlips ?? 0} phiếu${payload?.revertedPaid || r?.revertedPaid ? ` (gồm ${payload?.revertedPaid ?? r?.revertedPaid} PAID)` : ''} · đang mở bước ${prevTitle || toStepId}`);
      // Điều hướng NGAY tới bước mục tiêu; workflow mới đã chứa open=true cho bước đó.
      onNavigateTab?.(toStepId);
      await loadWorkflow();
    } catch (e: any) {
      showToast(e?.message || 'Quay về bước trước thất bại');
    } finally {
      setRollbackBusy(false);
      refreshCurrentTab();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month, post, showToast, tabLocked, refreshCurrentTab, onNavigateTab, activeTab, slips]);

  // Nút quay về ở tab Kỳ lương bắn event này → gọi cùng rollbackToPrevious
  // (đặt SAU rollbackToPrevious để tránh TDZ ReferenceError).
  const handleRollbackKyLuong = useCallback((_evt: Event) => {
    const lastStepId = workflow?.steps?.[workflow.steps.length - 1]?.id || 'fin-payment';
    const prevId = (workflow?.steps?.find((s: any) => s.id === lastStepId) as any)?.previousStepId || 'fin-payslips';
    void rollbackToPrevious(prevId, lastStepId);
  }, [workflow, rollbackToPrevious]);
  useEffect(() => {
    const h = handleRollbackKyLuong as any;
    window.addEventListener('ubm:rollback-kyluong', h);
    return () => { window.removeEventListener('ubm:rollback-kyluong', h); };
  }, [handleRollbackKyLuong]);

  const fastSignLap = useCallback(async (itemId: string) => { try { await post(`/payroll/slips/${encodeURIComponent(itemId)}/fast-sign`, { lapName: 'Kế toán viên', lapImg: '', qlName: '', qlImg: '' }); showToast(`Đã ký lập phiếu ${itemId.replace('SLIP_', '')}`); refreshCurrentTab(); } catch (e: any) { showToast(e?.message || 'Ký lập thất bại'); } }, [post, showToast, refreshCurrentTab]);
  const fastSignLapAll = useCallback(async () => {
    const targets = (slips || []).filter((s: any) => String(s?.status || '').toUpperCase() === 'DRAFT' && !s?.sign_lap);
    if (!targets.length) { showToast('Không có phiếu nào chờ Kế toán ký lập (tất cả đã có chữ ký KT hoặc không phải DRAFT).'); return; }
    if (!window.confirm(`KÝ LẬP HÀNG LOẠT ${targets.length} phiếu DRAFT chưa có chữ ký Kế toán bằng chữ ký mẫu? Kế toán ký xong là Giám đốc sẽ thấy phiếu để ký.`)) return;
    let ok = 0; const fails: string[] = [];
    for (const s of targets) {
      try { await post(`/payroll/slips/${encodeURIComponent(String((s as any).item_id))}/fast-sign`, { lapName: 'Kế toán viên', lapImg: '', qlName: '', qlImg: '' }); ok++; }
      catch (e: any) { fails.push(`${(s as any).full_name || (s as any).employee_code || (s as any).item_id}: ${e?.message || ''}`); }
    }
    showToast(`Đã ký lập ${ok}/${targets.length} phiếu${fails.length ? ` — lỗi ${fails.length}: ${fails.slice(0, 2).join('; ')}` : ''}`);
    refreshCurrentTab();
  }, [post, showToast, refreshCurrentTab, slips]);
  const fastSignLapBranch = useCallback(async (branchId: string, branchLabel: string, count: number) => {
    const targets = (slips || []).filter((s: any) => String(s?.status || '').toUpperCase() === 'DRAFT' && !s?.sign_lap && String(slipBranchId(s, allEmployees)) === String(branchId));
    if (!targets.length) { showToast(`Chi nhánh ${branchLabel} không có phiếu nào chờ Kế toán ký lập.`); return; }
    if (!window.confirm(`KÝ LẬP HÀNG LOẠT ${targets.length} phiếu chi nhánh ${branchLabel} bằng chữ ký mẫu? Giám đốc sẽ thấy phiếu của chi nhánh này ngay sau khi ký.`)) return;
    let ok = 0; const fails: string[] = [];
    for (const s of targets) {
      try { await post(`/payroll/slips/${encodeURIComponent(String((s as any).item_id))}/fast-sign`, { lapName: 'Kế toán viên', lapImg: '', qlName: '', qlImg: '' }); ok++; }
      catch (e: any) { fails.push(`${(s as any).full_name || (s as any).employee_code}: ${e?.message || ''}`); }
    }
    showToast(`Chi nhánh ${branchLabel}: đã ký lập ${ok}/${targets.length} phiếu${fails.length ? ` — lỗi ${fails.length}: ${fails.slice(0, 2).join('; ')}` : ''}`);
    refreshCurrentTab();
  }, [post, showToast, refreshCurrentTab, slips, allEmployees]);
  const publishBranch = useCallback(async (branchId: string, branchLabel: string) => {
    const targets = (slips || []).filter((s: any) => String(s?.status || '').toUpperCase() === 'DRAFT' && s?.sign_lap && s?.sign_giamdoc && String(slipBranchId(s, allEmployees)) === String(branchId));
    if (!targets.length) { showToast(`Chi nhánh ${branchLabel} chưa có phiếu nào đủ 2 chữ ký KT + GĐ để gửi.`); return; }
    if (!window.confirm(`GỬI HÀNG LOẠT ${targets.length} phiếu chi nhánh ${branchLabel} đến nhân viên? (Đã đủ 2 chữ ký KT + GĐ. NV sẽ thấy ghi chú phạt đầy đủ và ký xác nhận chữ ký thứ 3.)`)) return;
    let ok = 0; const fails: string[] = [];
    for (const s of targets) {
      try { await post(`/payroll/slips/${encodeURIComponent(String((s as any).item_id))}/publish`, {}); ok++; }
      catch (e: any) { fails.push(`${(s as any).full_name || (s as any).employee_code}: ${e?.message || ''}`); }
    }
    showToast(`Chi nhánh ${branchLabel}: đã gửi ${ok}/${targets.length} phiếu NV${fails.length ? ` — lỗi ${fails.length}: ${fails.slice(0, 2).join('; ')}` : ' (đủ 2 chữ ký KT + GĐ)'}`);
    refreshCurrentTab();
  }, [post, showToast, refreshCurrentTab, slips, allEmployees]);
  const publishSlip = useCallback(async (itemId: string) => { if (!window.confirm('Gửi phiếu này đến nhân viên? Phiếu bắt buộc đủ 2 chữ ký Kế toán + Giám đốc (đã đủ mới hiện nút Gửi). Sau khi gửi, nhân viên sẽ thấy ghi chú phạt đầy đủ và ký xác nhận chữ ký thứ 3.')) return; try { await post(`/payroll/slips/${encodeURIComponent(itemId)}/publish`, {}); showToast('Đã gửi phiếu lương đến nhân viên (đủ 2 chữ ký KT + GĐ)'); refreshCurrentTab(); } catch (e: any) { showToast(e?.message || 'Gửi thất bại'); } }, [post, showToast, refreshCurrentTab]);
  const returnSlip = useCallback(async (itemId: string) => { const reason = window.prompt('Thu hồi phiếu về DRAFT để kiểm tra lại? Vui lòng ghi lý do (hiển thị audit):', 'Kiểm tra lại sau khiếu nại chưa đúng'); if (reason === null) return; try { await post(`/payroll/slips/${encodeURIComponent(itemId)}/return`, {}); showToast('Đã hoàn phiếu về DRAFT — kiểm tra lại rồi ký/gửi lại'); refreshCurrentTab(); } catch (e: any) { showToast(e?.message || 'Hoàn phiếu thất bại'); } }, [post, showToast, refreshCurrentTab]);

  /**
   * Thu hồi HÀNG LOẠT các phiếu đã gửi NV (PUBLISHED) hoặc NV đang khiếu nại
   * (COMPLAINED) về DRAFT. Phiếu NV đã ký (CONFIRMED) / đã chuyển khoản (PAID)
   * bị khóa — server tự bỏ qua và trả về danh sách `skipped`.
   * Chỉ gọi 1 request để tránh bắn N lần realtime/thông báo rời rạc.
   */
  const returnSlipsBulk = useCallback(async (targets: any[], label: string) => {
    const ids = [...new Set(
      (targets || [])
        .filter((s: any) => ['PUBLISHED', 'COMPLAINED'].includes(String(s?.status || '').toUpperCase()))
        .map((s: any) => String(s?.item_id || '').trim())
        .filter(Boolean),
    )];
    if (!ids.length) {
      showToast(`${label}: không có phiếu nào đã gửi NV / đang khiếu nại để thu hồi (phiếu đã ký hoặc đã chuyển khoản bị khóa).`);
      return;
    }
    if (!window.confirm(
      `THU HỒI HÀNG LOẠT ${ids.length} phiếu ${label} về DRAFT?\n\n` +
      `• Áp dụng cho phiếu ĐÃ GỬI NV hoặc NV ĐANG KHIẾU NẠI.\n` +
      `• Phiếu NV đã ký xác nhận (CONFIRMED) hoặc đã chuyển khoản (PAID) bị KHÓA, không thu hồi được.\n` +
      `• Phiếu về DRAFT sẽ xóa chữ ký KT + NV để ký/gửi lại (giữ chữ ký Giám đốc).`,
    )) return;
    try {
      const r: any = await post('/payroll/slips/return-bulk', { itemIds: ids });
      const ok = Array.isArray(r?.returned) ? r.returned.length : 0;
      const skipped = Array.isArray(r?.skipped) ? r.skipped : [];
      showToast(`${label}: đã thu hồi ${ok}/${ids.length} phiếu về DRAFT${skipped.length ? ` — bỏ qua ${skipped.length}: ${String(skipped[0]?.reason || '').slice(0, 90)}` : ''}`);
      refreshCurrentTab();
    } catch (e: any) {
      showToast(e?.message || 'Thu hồi hàng loạt thất bại');
    }
  }, [post, showToast, refreshCurrentTab]);
  const returnSlipAll = useCallback(() => returnSlipsBulk(slips || [], 'toàn bộ danh sách'), [returnSlipsBulk, slips]);
  const returnSlipBranch = useCallback((branchId: string, branchLabel: string) => {
    const rows = (slips || []).filter((s: any) => String(slipBranchId(s, allEmployees)) === String(branchId));
    return returnSlipsBulk(rows, `chi nhánh ${branchLabel}`);
  }, [returnSlipsBulk, slips, allEmployees]);
  const markPaidSlip = useCallback(async (itemId: string) => { if (!window.confirm('Xác nhận ĐÃ CHUYỂN KHOẢN? Phiếu sẽ bị KHÓA và đồng bộ PDF lên Google Drive 04.')) return; try { const r = await post(`/payroll/slips/${encodeURIComponent(itemId)}/mark-paid`, {}); showToast('Đã chuyển khoản — phiếu khóa & đồng bộ Drive 04' + (r?.driveSync?.ok ? ' ✓' : '')); refreshCurrentTab(); } catch (e: any) { showToast(e?.message || 'Thanh toán thất bại'); } }, [post, showToast, refreshCurrentTab]);
  const calendarLabel = useMemo(() => { const p = parsePeriod(month); return p ? `THÁNG ${String(p.month).padStart(2, '0')}` : 'THÁNG'; }, [month]);
  const syncMonthDrive = useCallback(async () => {
    if (!driveConfigured) { showToast('Google Drive chưa cấu hình trên server.'); return; }
    if (!window.confirm(`Đồng bộ TOÀN BỘ dữ liệu ${periodLabel(month)} lên Google Drive?\nHệ thống sẽ tự tạo cây thư mục: ${calendarLabel}_${month.slice(0, 4)}/* (Excel từng chức năng) + PHIEU_LUONG/${calendarLabel}/CN/TÊN NV/*.pdf`)) return;
    try {
      setLastSync({ pending: true });
      const r = await post('/payroll/drive-sync', { period: month });
      setLastSync(r);
      const errs = Array.isArray(r?.exportErrors) ? r.exportErrors : [];
      showToast(r?.ok ? `Đồng bộ xong: ${r?.slips?.pdfSynced ?? 0}/${r?.slips?.paid ?? 0} phiếu PDF${errs.length ? ` — ${errs.length} mục lỗi` : ''}` : 'Hoàn tất (có lỗi)');
      await loadDriveStatus();
      refreshCurrentTab();
    } catch (e: any) { setLastSync(null); showToast('Lỗi Drive: ' + (e?.message || '')); }
  }, [post, driveConfigured, month, showToast, loadDriveStatus, refreshCurrentTab, calendarLabel]);
  const syncSlipDrive = useCallback(async (itemId: string) => { try { const r = await post(`/payroll/slips/${encodeURIComponent(itemId)}/drive-sync`, {}); showToast(r?.ok ? 'Đã đồng bộ PDF phiếu lên Drive' : 'Lỗi: ' + (r?.error || '')); refreshCurrentTab(); } catch (e: any) { showToast('Lỗi: ' + (e?.message || '')); } }, [post, showToast, refreshCurrentTab]);
  /** Xuất 3 file PAYMENT lên Drive theo khối kế toán chọn (Cửa hàng / Tổng hợp / toàn công ty). */
  const exportPaymentFile = useCallback(async (batch: string = 'ALL') => {
    const batchLabel = batch === 'STORE' ? 'Khối Cửa hàng' : batch === 'TONG_HOP' ? 'Khối Tổng hợp' : 'toàn công ty';
    if (!window.confirm(`Xuất 3 file PAYMENT ${batchLabel} ${periodLabel(month)} lên Drive?\n• PAYMENT CHƯA XUẤT PHIẾU LƯƠNG (mọi phiếu chưa gửi NV — kể cả kỳ chưa Đối soát; dùng để xuất/gửi phiếu lương trước)\n• PAYMENT CHƯA CHUYỂN KHOẢN\n• PAYMENT ĐÃ THANH TOÁN`)) return;
    try {
      const r: any = await post('/payroll/payment-export', { period: month, batch });
      if (r?.ok) {
        const fileCount = Array.isArray(r?.files) ? r.files.length : 3;
        const unpublished = Number(r?.unpublishedCount) || 0;
        showToast(`Đã xuất PAYMENT ${batchLabel}: ${r?.count || 0} phiếu chuyển khoản + ${unpublished} phiếu chưa xuất phiếu lương (${fileCount} file) lên Drive`);
        if (Array.isArray(r?.files)) r.files.forEach((f: any, i: number) => { if (f?.link && i < fileCount) window.open(f.link, '_blank'); });
        else if (r?.link) window.open(r.link, '_blank');
      } else {
        showToast('Xuất file lỗi: ' + (r?.error || 'không rõ'));
      }
    } catch (e: any) { showToast('Xuất file lỗi: ' + (e?.message || '')); }
  }, [post, month, showToast]);
  const downloadSlipPdf = useCallback(async (itemId: string, employeeCode?: string) => {
    try {
      const base = getApiBase();
      const token = getAuthToken();
      const resp = await fetch(`${base}/payroll/slips/${encodeURIComponent(itemId)}/pdf`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (!resp.ok) { const j = await resp.json().catch(() => ({})); throw new Error(j?.error || `HTTP ${resp.status}`); }
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `PHIEU_LUONG_${month.replace('-', '')}_${employeeCode || itemId}.pdf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (e: any) { showToast('Không tải được PDF: ' + (e?.message || '')); }
  }, [month, showToast]);
  /** Xuất phiếu lương để XEM CHI TIẾT lương từng nhân viên (mở PDF ở tab mới,
   *  dùng được ở MỌI trạng thái — kể cả phiếu còn Nháp/chờ ký). */
  const previewSlipPdf = useCallback(async (itemId: string, employeeCode?: string) => {
    try {
      const base = getApiBase();
      const token = getAuthToken();
      const resp = await fetch(`${base}/payroll/slips/${encodeURIComponent(itemId)}/pdf`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (!resp.ok) { const j = await resp.json().catch(() => ({})); throw new Error(j?.error || `HTTP ${resp.status}`); }
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const win = window.open(url, '_blank', 'noopener');
      if (!win) {
        // Trình duyệt chặn popup → tải file để kế toán mở xem.
        const a = document.createElement('a');
        a.href = url;
        a.download = `PHIEU_LUONG_${month.replace('-', '')}_${employeeCode || itemId}.pdf`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      }
      window.setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (e: any) { showToast('Không xuất được phiếu lương: ' + (e?.message || '')); }
  }, [month, showToast]);
  /** Xuất TẤT CẢ phiếu lương của kỳ hiện tại thành 1 file ZIP (mỗi NV 1 PDF). */
  const exportAllSlipPdfs = useCallback(async () => {
    if (!slips.length) { showToast('Chưa có phiếu lương kỳ này để xuất.'); return; }
    setExportingAllSlips(true);
    showToast(`Đang tạo ${slips.length} phiếu lương — vui lòng chờ…`);
    try {
      const base = getApiBase();
      const token = getAuthToken();
      const resp = await fetch(`${base}/payroll/period-slips/${encodeURIComponent(month)}/pdf-zip`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!resp.ok) {
        const j = await resp.json().catch(() => ({}));
        throw new Error(j?.message || j?.error || `HTTP ${resp.status}`);
      }
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `PHIEU_LUONG_${month.replace('-', '')}_TAT_CA.zip`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      showToast(`Đã xuất ${slips.length} phiếu lương (ZIP).`);
    } catch (e: any) {
      showToast('Xuất tất cả phiếu lương lỗi: ' + (e?.message || ''));
    } finally {
      setExportingAllSlips(false);
    }
  }, [month, slips.length, showToast]);
  /** Tải file Excel danh sách TẤT CẢ phiếu lương của kỳ. */
  const downloadSlipsExcel = useCallback(async () => {
    if (!slips.length) { showToast('Chưa có phiếu lương kỳ này để xuất.'); return; }
    setExportingSlipsExcel(true);
    try {
      const base = getApiBase();
      const token = getAuthToken();
      const resp = await fetch(`${base}/payroll/period-slips/${encodeURIComponent(month)}/xlsx`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!resp.ok) {
        const j = await resp.json().catch(() => ({}));
        throw new Error(j?.message || j?.error || `HTTP ${resp.status}`);
      }
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `PHIEU_LUONG_TAT_CA_T${month.slice(5, 7)}.${month.slice(0, 4)}.xlsx`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      showToast(`Đã xuất Excel ${slips.length} phiếu lương.`);
    } catch (e: any) {
      showToast('Xuất Excel phiếu lương lỗi: ' + (e?.message || ''));
    } finally {
      setExportingSlipsExcel(false);
    }
  }, [month, slips.length, showToast]);
  /** Xuất Excel TẤT CẢ phiếu lương và đồng bộ vào folder Drive chỉ định. */
  const exportSlipsExcelDrive = useCallback(async () => {
    if (!driveConfigured) { showToast('Google Drive chưa cấu hình trên server.'); return; }
    if (!slips.length) { showToast('Chưa có phiếu lương kỳ này để xuất.'); return; }
    if (!window.confirm(`Xuất Excel TẤT CẢ ${slips.length} phiếu lương ${periodLabel(month)} và đồng bộ vào Google Drive?`)) return;
    setExportingSlipsExcelDrive(true);
    try {
      const r: any = await post(`/payroll/period-slips/${encodeURIComponent(month)}/excel-drive`, {});
      if (r?.ok) {
        showToast(`Đã xuất Excel ${r?.count || slips.length} phiếu lương và đồng bộ Drive.`);
        if (r?.link) window.open(r.link, '_blank');
        await loadDriveStatus();
      } else {
        showToast('Đồng bộ Drive lỗi: ' + (r?.error || 'không rõ'));
      }
    } catch (e: any) {
      showToast('Đồng bộ Drive lỗi: ' + (e?.message || ''));
    } finally {
      setExportingSlipsExcelDrive(false);
    }
  }, [post, driveConfigured, slips.length, month, showToast, loadDriveStatus]);
  const saveFormula = useCallback(async () => {
    const rateTV = Math.floor(Number(formula?.rateTV));
    const rateCT = Math.floor(Number(formula?.rateCT));
    const t1 = Number(formula?.otThreshold1 ?? 10);
    const t2 = Number(formula?.otThreshold2 ?? 15);
    if (!Number.isFinite(rateTV) || rateTV <= 0) { showToast('Đơn giá TV phải > 0!'); return; }
    if (!Number.isFinite(rateCT) || rateCT <= 0) { showToast('Đơn giá CT phải > 0!'); return; }
    if (!Number.isFinite(t1) || !Number.isFinite(t2) || t1 < 0 || t2 <= t1 || t2 > 24) { showToast('Ngưỡng tăng ca phải 0 ≤ T1 < T2 ≤ 24!'); return; }
    try { await put(`/payroll/formula/${encodeURIComponent(month)}`, { rateTV, rateCT, otPerSlot: 0, otThreshold1: t1, otThreshold2: t2 }); showToast('Đã lưu công thức lương'); loadFormula(); } catch (e: any) { showToast(e?.message || 'Lưu công thức thất bại'); }
  }, [put, month, formula, showToast, loadFormula]);
  /** Tiền đồng phục HR đã nhập cho NV trong ĐÚNG tháng đang chọn (0 nếu không có). */
  const uniformAmountFor = useCallback((employeeId: string) => {
    const e = (allEmployees || []).find((x: any) => String(x?.employee_id) === String(employeeId));
    const u: any = e?.uniform;
    if (!u) return 0;
    if (String(u.received_date || '').slice(0, 7) !== month) return 0;
    const qty = Math.max(0, Math.floor(Number(u.quantity) || 0));
    if (!qty) return 0;
    return Number(u.amount) || qty * (Number(u.unit_price) || 150000);
  }, [allEmployees, month]);
  /** Payload chuẩn backend (employeeId camelCase + note string) từ ô đang sửa. */
  const buildInputPayload = useCallback((employeeId: string, field: string, value: string) => {
    // Chỉ lấy dòng của ĐÚNG kỳ đang chọn — không để ghi chú/số của tháng cũ
    // "dính" sang tháng mới khi bảng vừa đổi kỳ.
    const existing = (inputsRef.current || []).find((i: any) => i.employee_id === employeeId && String(i.period || '') === month) || {};
    // Lưu ý: period/employeeId phải thắng existing (tránh dính kỳ cũ sau khi đổi tháng).
    const payload: any = { luong_cb: 0, phu_cap: 0, ot_extra: 0, bonus_extra: 0, ung_luong: 0, tru_kpi: 0, dong_phuc: 0, note: '', ...existing, employeeId, employee_id: employeeId, period: month };
    const num = Number(value);
    payload[field] = field === 'note' ? String(value ?? '').slice(0, 1000) : (isNaN(num) ? 0 : Math.max(0, Math.floor(num)));
    // Chưa có dòng nhập tay (hoặc ô trống) -> giữ tiền đồng phục HR đã nhập,
    // tránh việc sửa 1 ô khác làm khoản trừ đồng phục về 0.
    const dp = payload.dong_phuc;
    if (dp === undefined || dp === null || String(dp).trim() === '') {
      payload.dong_phuc = uniformAmountFor(employeeId);
    }
    payload.note = String(payload.note ?? '').slice(0, 1000);
    payload.employeeId = employeeId;
    payload.employee_id = employeeId;
    return payload;
  }, [month, uniformAmountFor]);

  /** Gửi 1 ô đang chờ lên server (best-effort; lỗi thì trả lại hàng đợi để thử lại). */
  const flushInputKey = useCallback(async (key: string) => {
    const p = inputPendingRef.current.get(key);
    if (!p) return;
    inputPendingRef.current.delete(key);
    setPendingCount(inputPendingRef.current.size);
    const cur = (inputsRef.current || []).find((i: any) => i.employee_id === p.employeeId && String(i.period || '') === month) || ({} as any);
    inputInflightRef.current += 1;
    try {
      await put(`/payroll/inputs/${encodeURIComponent(month)}`, buildInputPayload(p.employeeId, p.field, String(cur[p.field] ?? '')));
      setInputsSavedAt(new Date());
    } catch (e: any) {
      inputPendingRef.current.set(key, p);
      setPendingCount(inputPendingRef.current.size);
      showToast(e?.message || 'Lưu nhập tay thất bại — sẽ thử lại khi bạn gõ tiếp');
    } finally {
      inputInflightRef.current = Math.max(0, inputInflightRef.current - 1);
      setInputsSaving(inputPendingRef.current.size > 0 || inputTimersRef.current.size > 0 || inputInflightRef.current > 0);
    }
  }, [put, month, buildInputPayload, showToast]);

  /** Gọi mỗi lần gõ phím: cập nhật local ngay + hẹn lưu server sau 800ms. */
  const upsertInput = useCallback((employeeId: string, field: string, value: string) => {
    // Giữ NGUYÊN chuỗi đang gõ ("" khi xóa trắng) để ô nhập xóa được & gõ tiếp được.
    // Quy đổi số chỉ khi gửi server (buildInputPayload/flush) — trước đây đổi số ngay
    // khiến xóa trắng là nhảy thành 0, không gõ tiếp được ("nhập tay không hoạt động").
    const val = field === 'note' ? String(value ?? '').slice(0, 1000) : String(value ?? '');
    setInputs((prev: any[]) => {
      const arr = Array.isArray(prev) ? [...prev] : [];
      // CHỈ cập nhật dòng của đúng tháng đang chọn. Nếu dòng còn sót của tháng
      // trước (trước khi effect đổi tháng chạy), bỏ qua và tạo dòng mới cho kỳ
      // này — tránh ghi chú/số liệu bị chèn lên dữ liệu tháng cũ.
      const i = arr.findIndex(x => x.employee_id === employeeId && String(x.period || '') === String(month));
      if (i >= 0) arr[i] = { ...arr[i], period: month, [field]: val };
      else arr.push({ employee_id: employeeId, employeeId, period: month, luong_cb: '', phu_cap: '', ot_extra: '', bonus_extra: '', ung_luong: '', tru_kpi: '', dong_phuc: '', note: field === 'note' ? val : '', [field]: val });
      return arr;
    });
    const key = `${employeeId}|${field}`;
    inputPendingRef.current.set(key, { employeeId, field });
    setPendingCount(inputPendingRef.current.size);
    setInputsSaving(true);
    const t = inputTimersRef.current.get(key);
    if (t) clearTimeout(t);
    inputTimersRef.current.set(key, setTimeout(() => { inputTimersRef.current.delete(key); void flushInputKey(key); }, 800));
  }, [flushInputKey, month]);

  /** Flush mọi ô đang chờ (dùng cho nút Lưu tất cả + khi rời tab). */
  const flushAllPendingInputs = useCallback(async () => {
    for (const [, t] of inputTimersRef.current) clearTimeout(t);
    inputTimersRef.current.clear();
    const keys = [...inputPendingRef.current.keys()];
    for (const key of keys) { await flushInputKey(key); }
    return keys.length;
  }, [flushInputKey]);

  // Rời module / đổi tháng / đổi tab → flush mọi ô đang chờ (không mất dữ liệu)
  useEffect(() => () => {
    for (const [, t] of inputTimersRef.current) clearTimeout(t);
    for (const key of [...inputPendingRef.current.keys()]) {
      const p = inputPendingRef.current.get(key);
      if (!p) continue;
      const cur = (inputsRef.current || []).find((i: any) => i.employee_id === p.employeeId && String(i.period || '') === month) || ({} as any);
      const payload = (() => {
        const existing = cur;
        const body: any = { employeeId: p.employeeId, employee_id: p.employeeId, period: month, luong_cb: 0, phu_cap: 0, ot_extra: 0, bonus_extra: 0, ung_luong: 0, tru_kpi: 0, dong_phuc: 0, note: '', ...existing };
        const num = Number(cur[p.field]);
        body[p.field] = p.field === 'note' ? String(cur[p.field] ?? '') : (isNaN(num) ? 0 : num);
        if (body.dong_phuc === undefined || body.dong_phuc === null || String(body.dong_phuc).trim() === '') {
          body.dong_phuc = uniformAmountFor(p.employeeId);
        }
        body.note = String(body.note ?? '');
        return body;
      })();
      // fire-and-forget khi unmount
      try { apiRequest(`/payroll/inputs/${encodeURIComponent(month)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }).catch(() => null); } catch { /* ignore */ }
    }
    inputPendingRef.current.clear();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month]);

  const saveAllInputs = useCallback(async () => {
    const flushed = await flushAllPendingInputs();
    // Chỉ báo "đã lưu" khi tab nhập tay đã ghi xong lên Google Sheets — reload
    // hoặc restart server ngay sau đó vẫn khôi phục đủ dữ liệu.
    try {
      await post(`/payroll/inputs/${encodeURIComponent(month)}/flush`, {});
      showToast(flushed > 0 ? `Đã lưu ${flushed} ô và đồng bộ Google Sheets` : 'Đã đồng bộ Google Sheets — không có ô nào chờ lưu');
    } catch (e: any) {
      showToast(e?.message || 'Đã lưu vào hệ thống nhưng CHƯA ghi được Google Sheets — vui lòng thử lại');
    }
  }, [flushAllPendingInputs, post, month, showToast]);
  /**
   * Chọn nhân viên cần tính lại. Mở hộp chọn khi bấm "Tính (lại) đợt này";
   * mặc định tick tất cả, Kế toán có thể bỏ tick người không cần tính.
   * `employees` là NV thuộc đúng đợt + đã vào làm trong kỳ.
   */
  const [recalcTarget, setRecalcTarget] = useState<any>(null);
  /**
   * Tính lương kỳ (công thức Excel) + tạo/cập nhật phiếu.
   * `batch` = 'STORE' (Khối Cửa hàng) | 'TONG_HOP' (VP + Xưởng + Sales).
   * `employeeIds` = chỉ tính các NV này; bỏ trống = toàn bộ nhân viên của đợt.
   */
  const executeCalculate = useCallback(async (batchArg?: any, opts?: { employeeIds?: string[] }) => {
    const batch = typeof batchArg === 'string' && isPayrollBatchId(batchArg) ? batchArg : undefined;
    if (!isFinance) {
      showToast?.('Chỉ tài khoản Kế toán (FINANCE) được tính lương. ADMIN chỉ duyệt phiếu lương kỳ.');
      return;
    }
    const employeeIds = Array.isArray(opts?.employeeIds)
      ? Array.from(new Set(opts!.employeeIds.map(id => String(id || '').trim()).filter(Boolean)))
      : [];
    const scopeLabel = employeeIds.length > 0
      ? `${employeeIds.length} nhân viên đã chọn${batch ? ` — ${payrollBatchLabel(batch)}` : ''}`
      : (batch ? payrollBatchLabel(batch) : 'TOÀN BỘ NHÂN VIÊN');
    // Chọn từ hộp thoại đã là bước xác nhận; chỉ hỏi lại khi gọi tính toàn bộ trực tiếp.
    if (employeeIds.length === 0) {
      if (!window.confirm(`TÍNH LƯƠNG ${periodLabel(month)} — ${scopeLabel} theo CÔNG THỨC EXCEL?\nTỔNG CỘNG = LCB + phụ cấp + giờ công + OT thêm + Bonus; THỰC LÃNH = TỔNG CỘNG − KPI − phạt − ứng − đồng phục.\nChỉ nhân viên thuộc đợt này được tính; đợt còn lại giữ nguyên.`)) return;
    }
    setCalcBusy(true);
    try {
      // Flush mọi ô nhập tay đang chờ trước khi tính — nếu không, kỳ lương đọc số cũ.
      await flushAllPendingInputs();
      const payload: any = { branchScope: '*' };
      if (batch) payload.batch = batch;
      if (employeeIds.length > 0) payload.employeeIds = employeeIds;
      const r: any = await post(`/payroll/${encodeURIComponent(month)}/calculate-formula`, payload, { _timeoutMs: 180000 });
      const res = r?.result ?? r;
      showToast(`Đã tính ${scopeLabel} kỳ ${periodLabel(month)}: ${res?.run?.total_employees ?? (employeeIds.length || '?')} NV — thực lãnh ${formatVND(res?.run?.total_amount || 0)}`);
      await post(`/payroll/period-slips/${encodeURIComponent(month)}/ensure`, { branchScope: '*' }, { _timeoutMs: 180000 }).catch(() => null);
      await Promise.all([loadSlips(), loadRuns(), loadWorkflow()]);
      refreshCurrentTab();
    } catch (e: any) { showToast(e?.message || 'Tính lương thất bại'); } finally { setCalcBusy(false); }
  }, [post, month, showToast, loadSlips, loadRuns, loadWorkflow, refreshCurrentTab, flushAllPendingInputs, isFinance]);

  /** Bấm "Tính (lại) đợt này" → mở hộp chọn nhân viên của đợt. */
  const runCalculate = useCallback((batchArg?: any) => {
    const batch = typeof batchArg === 'string' && isPayrollBatchId(batchArg) ? batchArg : undefined;
    if (!batch) { void executeCalculate(undefined); return; }
    const periodEnd = `${month}-31`;
    const employees = (Array.isArray(allEmployees) ? allEmployees : [])
      .filter((e: any) => employeeInBatch(e?.group, batch))
      .filter((e: any) => {
        const start = String(e?.start_date || e?.official_date || '').slice(0, 10);
        return !start || start <= periodEnd;
      })
      .filter((e: any) => !!e?.employee_id)
      .map((e: any) => ({
        employee_id: String(e.employee_id),
        employee_code: String(e.employee_code || ''),
        full_name: String(e.full_name || e.employee_code || e.employee_id),
        branch: String(e.default_branch_id || ''),
      }))
      .sort((a: any, b: any) => a.full_name.localeCompare(b.full_name, 'vi'));
    const isRecalc = (Array.isArray(runs) ? runs : []).some((r: any) => {
      if (String(r?.period || '') !== String(month)) return false;
      const rb = batchOfRun(r);
      return rb === batch || rb === 'ALL' || !rb;
    });
    setRecalcTarget({ batch, employees, isRecalc });
    if (!slips || slips.length === 0) void loadSlips();
  }, [executeCalculate, allEmployees, month, slips, loadSlips, runs]);

  /** Xác nhận trong hộp chọn → chỉ tính đúng các NV đã tick. */
  const confirmRecalc = useCallback(async (employeeIds: string[]) => {
    const target = recalcTarget;
    if (!target) return;
    setRecalcTarget(null);
    await executeCalculate(target.batch, { employeeIds });
  }, [recalcTarget, executeCalculate]);

  /** Tính LẦN LƯỢT cả 2 đợt (Cửa hàng → Tổng hợp). Đợt nào lỗi thì báo riêng, đợt kia vẫn chạy. */
  const runCalculateBoth = useCallback(async () => {
    if (!isFinance) {
      showToast?.('Chỉ tài khoản Kế toán (FINANCE) được tính lương. ADMIN chỉ duyệt phiếu lương kỳ.');
      return;
    }
    if (!window.confirm(`TÍNH LƯƠNG ${periodLabel(month)} CHO CẢ 2 ĐỢT (Cửa hàng + Tổng hợp)?\nHệ thống tính lần lượt từng đợt; đợt nào đã có số cũ (nếu tháng đã khóa) sẽ không tính được.`)) return;
    setCalcBusy(true);
    const failed: string[] = [];
    const counts: string[] = [];
    try {
      await flushAllPendingInputs();
      for (const b of PAYROLL_BATCHES) {
        try {
          const r: any = await post(`/payroll/${encodeURIComponent(month)}/calculate-formula`, { branchScope: '*', batch: b.id }, { _timeoutMs: 180000 });
          const res = r?.result ?? r;
          counts.push(`${b.shortLabel}: ${res?.run?.total_employees ?? 0} NV`);
        } catch (e: any) {
          failed.push(`${b.shortLabel}: ${e?.message || 'lỗi'}`);
        }
      }
      await post(`/payroll/period-slips/${encodeURIComponent(month)}/ensure`, { branchScope: '*' }, { _timeoutMs: 180000 }).catch(() => null);
      await Promise.all([loadSlips(), loadRuns(), loadWorkflow()]);
      refreshCurrentTab();
      if (failed.length) showToast(`Đã tính: ${counts.join(' · ') || '—'}. Lỗi: ${failed.join(' · ')}`);
      else showToast(`Đã tính xong 2 đợt kỳ ${periodLabel(month)} — ${counts.join(' · ')}`);
    } catch (e: any) { showToast(e?.message || 'Tính lương thất bại'); } finally { setCalcBusy(false); }
  }, [post, month, showToast, loadSlips, loadRuns, loadWorkflow, refreshCurrentTab, flushAllPendingInputs, isFinance]);

  // CHỈ tài khoản FINANCE mới thấy thanh QUY TRÌNH KẾ TOÁN tuần tự/sẽ bị khóa theo workflow.
  // Các tài khoản khác (ADMIN, DIRECTOR, HR...) không hiển thị thanh quy trình và không bị khóa tuần tự khi mở tab.
  const open = isFinance ? isTabOpen(activeTab) : true;
  const activeLock = tabLocked.get(activeTab);
  const activeStepDone = !!activeLock?.done;
  const lockReason = activeStepDone ? (activeLock?.completedReason || '') : (activeLock?.reason || '');
  const lockMeta = activeLock?.completedAt ? `Hoàn tất lúc: ${fmtDateTime(activeLock.completedAt)}` : '';
  // Cho phép XEM lại bước đã xong / tháng đã khóa ở chế độ chỉ xem (bấm nút ở lockscreen),
  // để kế toán kiểm tra dữ liệu trước khi quay về bước trước sửa số.
  const [viewLockedContent, setViewLockedContent] = useState(false);
  useEffect(() => { setViewLockedContent(false); }, [activeTab, month]);
  const isPendingLock = isFinance ? (!open && !activeStepDone) : false;
  // Tab Thanh toán: FINANCE được XEM danh sách chuyển khoản (chỉ xem) ngay cả khi
  // bước chưa mở / bước trước chưa xong — phiếu chờ CK (CONFIRMED) + QR + nút
  // Đã Chuyển Khoản vẫn dùng được nhờ thao tác độc lập từng phiếu.
  const [paymentPreview, setPaymentPreview] = useState(false);
  useEffect(() => { setPaymentPreview(false); }, [activeTab, month]);
  const showTabContent = isFinance ? (open || (activeStepDone && viewLockedContent) || (activeTab === 'fin-payment' && paymentPreview)) : true;
  // Bước đã khóa (đã xong / chưa mở / tháng đã kết thúc) → CHỈ XEM: nội dung
  // tab vẫn xem được nhưng mọi ô nhập & nút thao tác bị vô hiệu hóa. Muốn sửa
  // phải bấm "Quay về bước trước" (backend cũng chặn STEP_LOCKED).
  const contentReadOnly = isFinance && !open;
  const firstOpenStep = useMemo(() => {
    if (currentOpenStep?.id) return currentOpenStep.id;
    for (const s of PROCESS_STEPS) { if (s.id === 'fin-dashboard') continue; if (isTabOpen(s.id)) return s.id; }
    return 'fin-dashboard';
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workflow, currentOpenStep]);
  const goTab = useCallback((id: string) => { onNavigateTab?.(id); }, [onNavigateTab]);

  // Xác nhận hoàn tất bước Đối soát/BCC theo đúng tháng (realtime cho mọi máy).
  const confirmWorkflowStep = useCallback(async (stepId: string) => {
    const r: any = await post('/payroll/workflow/confirm', { period: month, stepId });
    const payload: any = r?.result ?? r ?? {};
    if (payload?.workflow) setWorkflow(payload.workflow);
    else await loadWorkflow();
    broadcastUpdate?.('payroll', { action: 'workflow-confirm', period: month, stepId });
    return payload;
  }, [post, month, loadWorkflow]);

  // Thanh cuộn ngang NGAY khi click chuột vào bảng: bấm vào bảng → dùng phím mũi tên
  // ← → cuộn ngang nhanh (Shift + ← → cuộn 3×), ↑ ↓ cuộn dọc. Kéo chuột để cuộn
  // cũng được (grab). Áp dụng cho MỌI bảng .fin-table-wrap của mọi tab Finance.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const enhance = (wrap: HTMLElement) => {
      if (!wrap.hasAttribute('tabindex')) { wrap.setAttribute('tabindex', '0'); wrap.setAttribute('role', 'region'); wrap.setAttribute('aria-label', wrap.getAttribute('aria-label') || 'Bảng — bấm rồi dùng phím ← → để cuộn ngang'); }
    };
    const enhanceAll = () => { root.querySelectorAll<HTMLElement>('.fin-table-wrap').forEach(enhance); };
    enhanceAll();
    const mo = new MutationObserver(() => enhanceAll());
    mo.observe(root, { childList: true, subtree: true });

    const onKeyDown = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const wrap = (t?.closest?.('.fin-table-wrap') as HTMLElement | null) || null;
      if (!wrap || !root.contains(wrap)) return;
      // Không cướp phím mũi tên khi đang gõ trong ô nhập liệu/textarea/select của bảng.
      const tag = t?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (t as any)?.isContentEditable) return;
      const step = e.shiftKey ? 240 : 80;
      const vStep = e.shiftKey ? 180 : 60;
      if (e.key === 'ArrowLeft') { e.preventDefault(); wrap.scrollBy({ left: -step }); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); wrap.scrollBy({ left: step }); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); wrap.scrollBy({ top: -vStep }); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); wrap.scrollBy({ top: vStep }); }
      else if (e.key === 'Home') { e.preventDefault(); wrap.scrollTo({ left: 0 }); }
      else if (e.key === 'End') { e.preventDefault(); wrap.scrollTo({ left: wrap.scrollWidth }); }
    };
    // Kéo chuột (grab) để cuộn ngang cho nhanh.
    let drag: { wrap: HTMLElement; x: number; y: number; sl: number; st: number } | null = null;
    const onPointerDown = (e: PointerEvent) => {
      const wrap = (e.target as HTMLElement | null)?.closest?.('.fin-table-wrap') as HTMLElement | null;
      if (!wrap || !root.contains(wrap)) return;
      if ((e.target as HTMLElement)?.closest?.('input,textarea,select,button,a,[contenteditable]')) return;
      drag = { wrap, x: e.clientX, y: e.clientY, sl: wrap.scrollLeft, st: wrap.scrollTop };
      wrap.setPointerCapture?.(e.pointerId);
      wrap.style.cursor = 'grabbing';
    };
    const onPointerMove = (e: PointerEvent) => {
      if (!drag) return;
      drag.wrap.scrollLeft = drag.sl - (e.clientX - drag.x);
      drag.wrap.scrollTop = drag.st - (e.clientY - drag.y);
    };
    const onPointerUp = () => {
      if (!drag) return;
      drag.wrap.style.cursor = '';
      drag = null;
    };
    document.addEventListener('keydown', onKeyDown as any, { passive: false });
    document.addEventListener('pointerdown', onPointerDown as any);
    document.addEventListener('pointermove', onPointerMove as any);
    document.addEventListener('pointerup', onPointerUp as any);
    document.addEventListener('pointercancel', onPointerUp as any);
    return () => {
      mo.disconnect();
      document.removeEventListener('keydown', onKeyDown as any);
      document.removeEventListener('pointerdown', onPointerDown as any);
      document.removeEventListener('pointermove', onPointerMove as any);
      document.removeEventListener('pointerup', onPointerUp as any);
      document.removeEventListener('pointercancel', onPointerUp as any);
    };
  }, []);

  // Chuyển trạng thái KỲ LƯƠNG cấp run: DRAFT -> RECONCILED (Đối soát) -> APPROVED (Phê duyệt).
  // PUBLISHED/PAID của PHỤC KHÔNG dùng ở đây: phiếu được phát hành/chi trả TỪNG PHIẾU
  // ở tab 7 (đủ chữ ký 3 bên) và tab 8 — nút chuyển trạng thái cấp kỳ sẽ phát hành/
  // chi trả hàng loạt không qua chữ ký, sai quy trình xuất phiếu.
  const payRunAction = useCallback(async (runId: string, action: 'reconcile' | 'approve') => {
    const labels: Record<string, string> = {
      reconcile: 'Đối soát (đánh dấu kỳ đã chốt số tính)',
      approve: 'Phê duyệt (người duyệt phải khác người tính)',
    };
    if (!window.confirm(`${labels[action]} kỳ ${runId}?`)) return;
    try {
      await post(`/payroll/${encodeURIComponent(runId)}/${action}`, {});
      showToast(`Đã ${labels[action].toLowerCase()} kỳ lương!`);
      refreshCurrentTab();
    } catch (e: any) {
      if (getErrorCode(e) === 'SEPARATION_OF_DUTIES_VIOLATION') showToast('⚠️ Người tính lương không được tự duyệt kỳ của mình!');
      else showToast(e?.message || 'Lỗi chuyển trạng thái kỳ!');
    }
  }, [post, showToast, refreshCurrentTab]);

  // ═══════════════════════════════════════════════════════════════════════
  // Tài khoản KHÔNG phải Kế toán (ADMIN / HR / DIRECTOR / STORE / …) không có
  // thẩm quyền với Cổng Kế toán. Chỉ render 2 màn hình DUYỆT DÙNG CHUNG là
  // "Duyệt đổi STK" và "Duyệt Văn Phòng" — KHÔNG render topbar, thanh chọn
  // tháng, Drive bar, stepper quy trình lương hay banner Kế toán.
  // ═══════════════════════════════════════════════════════════════════════
  if (!isFinance) {
    const isSharedApproval = activeTab === 'bank-changes' || activeTab === 'office-approvals';
    return (
      <div ref={rootRef} style={{ display: 'flex', flexDirection: 'column', gap: 12, width: '100%', maxWidth: 1760, margin: '0 auto' }}>
        {activeTab === 'bank-changes' && <BankChangesTab currentUser={currentUser} showToast={showToast} />}
        {activeTab === 'office-approvals' && <OfficeApprovalsView currentUser={currentUser} />}
        {!isSharedApproval && (
          <div className="fin-card" style={{ padding: 28, textAlign: 'center' }}>
            <div style={{ fontSize: 15, fontWeight: 800, color: 'var(--fin-ink)', marginBottom: 6 }}>Khu vực này chỉ dành cho tài khoản Kế toán</div>
            <div style={{ fontSize: 12, color: 'var(--fin-muted)' }}>
              Các chức năng tính lương, kỳ lương, phiếu lương và cấu hình lương chỉ hiển thị với tài khoản Kế toán (FINANCE).
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div ref={rootRef} className="fin-shell">
      {/* ═══════════ TOPBAR ═══════════ */}
      <header className="fin-topbar">
        <div className="fin-brand">
          <div className="fin-logo" aria-hidden="true"><Wallet size={22} strokeWidth={2.2} /></div>
          <div>
            <div className="fin-title">Cổng Kế toán — Tính lương</div>
            <div className="fin-subtitle">Tài khoản: {currentUser?.fullName || 'Kế toán'} &nbsp;•&nbsp; Vai trò: {currentUser?.role} &nbsp;•&nbsp; UMB Milk HR</div>
          </div>
        </div>
        <div className="fin-topbar-right">
          <span className="fin-realtime" title="Socket.IO — tự cập nhật khi có sự kiện mới, không cần F5"><span className="fin-dot" /> REALTIME</span>
          <button type="button" className="fin-btn fin-btn-ghost fin-btn-sm" onClick={onRefreshData} title="Tải lại toàn bộ dữ liệu tháng đang chọn">
            <RefreshCw size={13} /> Tải lại
          </button>
        </div>
      </header>

      {/* ═══════════ THANH CHUYỂN DỮ LIỆU THÁNG ═══════════ */}
      <section className={`fin-monthbar${isCurrentMonth ? '' : ' is-past'}`} aria-label="Chọn tháng xử lý">
        <div className="fin-monthbar-left">
          <div className="fin-monthbar-icon">{isCurrentMonth ? <CalendarRange size={20} /> : <History size={20} />}</div>
          <div>
            <div className="fin-monthbar-label">KẾ TOÁN ĐANG XỬ LÝ</div>
            <div className="fin-monthbar-value">
              {periodLabel(month)}
              {isCurrentMonth
                ? <span className="fin-chip fin-chip-current">THÁNG HIỆN TẠI</span>
                : <span className="fin-chip fin-chip-past">DỮ LIỆU THÁNG CŨ</span>}
            </div>
          </div>
          <select className="fin-month-select" value={month} onChange={e => setMonth(e.target.value)} aria-label="Chọn tháng xử lý">
            {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </div>
        {!isCurrentMonth ? (
          <button type="button" className="fin-btn fin-btn-amber" onClick={() => setMonth(curPeriod)}>
            <History size={14} /> Dùng dữ liệu hiện tại ({periodLabel(curPeriod)})
          </button>
        ) : (
          <div className="fin-monthbar-note">Dữ liệu realtime — tháng nào hiển thị tháng đó, không ảnh hưởng tháng khác.</div>
        )}
      </section>

      {!isCurrentMonth && (
        <div className="fin-past-banner" role="status">
          <Archive size={18} />
          <div>
            Bạn đang xử lý <b>{periodLabel(month)}</b>. Toàn bộ màn hình (đối soát, BCC, tính lương, phiếu lương, thanh toán) đang hiển thị <b>dữ liệu tháng này</b> — tháng hiện tại <b>{periodLabel(curPeriod)}</b> vẫn cập nhật bình thường ở chế độ nền, không bị ảnh hưởng.
            Khi xử lý xong, bấm <b>“Dùng dữ liệu hiện tại”</b> để quay về {periodLabel(curPeriod)} — lúc đó hệ thống sẽ nạp lại dữ liệu hiện tại.
          </div>
        </div>
      )}

      {isFinance && monthLocked && (
        <div className="fin-warn" role="alert" style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
          <Lock size={16} style={{ flexShrink: 0, marginTop: 2 }} />
          <div style={{ flex: 1 }}>
            <b>Tháng {periodLabel(month)} đã kết thúc — quy trình kế toán đã KHÓA toàn bộ các bước</b> (chỉ xem, không sửa).
            Tháng mới ({periodLabel(curPeriod)}) không bị khóa — chuyển sang tháng mới để xử lý tiếp.
            Nếu bước nào sai, bấm nút <b>“↩ Quay về bước trước”</b> ngay bên dưới để mở khóa tạm (ghi lý do, hoàn phiếu về DRAFT, realtime cho mọi máy), hoặc bấm vào từng bước ở thanh stepper để xem màn hình khóa của bước đó.
            {monthUnlockInfo ? <span style={{ display: 'block', marginTop: 4, fontSize: 11 }}>Đã mở khóa tạm lúc {fmtDateTime(monthUnlockInfo.at)} bởi {monthUnlockInfo.by} — lý do: {monthUnlockInfo.reason}</span> : null}
          </div>
          <button type="button" className="fin-btn fin-btn-amber fin-btn-sm" disabled={rollbackBusy || !currentOpenStep?.previousStepId && !workflow?.steps?.length}
            onClick={() => {
              const target = (currentOpenStep as any)?.previousStepId || workflow?.steps?.[workflow.steps.length - 1]?.previousStepId || 'fin-payroll-periods';
              void rollbackToPrevious(target, currentOpenStep?.id || 'fin-payment');
            }}>
            {rollbackBusy ? 'Đang quay về…' : '↩ Quay về bước trước'}
          </button>
        </div>
      )}

      {/* ═══════════ DRIVE SYNC BAR ═══════════ */}
      <section className="fin-drivebar" aria-label="Đồng bộ Google Drive">
        <span className={`fin-drive-chip ${driveConfigured ? 'ok' : 'err'}`}><HardDrive size={12} /> DRIVE: {driveConfigured ? 'SẴN SÀNG' : 'CHƯA CẤU HÌNH'}</span>
        {syncStatus?.last && (
          <span className="fin-drive-meta">Đồng bộ gần nhất ({periodLabel(syncStatus?.last?.period || month)}): {fmtDateTime(syncStatus?.last?.at)} — {syncStatus?.last?.ok ? '✓ OK' : '✗ LỖI'}</span>
        )}
        <span className="fin-drive-path" title="Cấu trúc thư mục tự tạo trên Google Drive">04. PHIẾU LƯƠNG NHÂN VIÊN → THANG_MM → CHI_NHANH_… → PHIEU_LUONG_TMM.YYYY_TÊN NV.pdf&nbsp;&nbsp;|&nbsp;&nbsp;THANG_MM_YYYY/01…07_*.xlsx</span>
        <div className="fin-drive-actions">
          <button type="button" className="fin-btn fin-btn-primary fin-btn-sm" disabled={!driveConfigured} onClick={syncMonthDrive}
            title="Tự tạo cây thư mục tháng + xuất Excel từng chức năng + PDF phiếu đã xác nhận/đã thanh toán lên Drive 04">
            <Upload size={13} /> Đồng bộ {calendarLabel.toLowerCase()} lên Drive
          </button>
        </div>
      </section>
      {(() => {
        const errs: string[] = (lastSync?.exportErrors?.length ? lastSync.exportErrors : (syncStatus?.last?.exportErrors || [])) as string[];
        if (!errs.length) return null;
        return (
          <div className="fin-warn" role="alert">
            <b>⚠ Một số file chưa đồng bộ được:</b>
            <ul style={{ margin: '6px 0 0 16px' }}>{errs.map((e: string, i: number) => <li key={i}>{e}</li>)}</ul>
          </div>
        );
      })()}

      {/* ═══════════ STEPPER QUY TRÌNH — CHỈ FINANCE ═══════════ */}
      {isFinance && (<nav className="fin-stepper-wrap" aria-label="Các bước xử lý lương">
        <div className="fin-stepper-title">
          <span>QUY TRÌNH KẾ TOÁN — XỬ LÝ TUẦN TỰ (REALTIME) · {periodLabel(month)} · THEO TỪNG THÁNG{monthLocked ? ' · ĐÃ KHÓA (HẾT THÁNG NÀY)' : ''}</span>
          <em>Tháng nào theo tháng đó (độc lập, không dùng chung): mỗi tháng mới tự bắt đầu lại từ bước 1 · {PAYROLL_WORKFLOW_LOCK_ENABLED ? 'chỉ bước đang xử lý được mở · xong bước nào khóa bước đó (chỉ xem) · bước sau mở khi bước trước xong' : 'đã TẮT KHÓA — mở và xử lý bất kỳ tab nào, không cần đúng thứ tự'}{currentOpenStep ? ` — đang xử lý: ${currentOpenStep.title}` : ' — đã hoàn tất toàn bộ'}{complainedCount ? ` · ⚠️ ${complainedCount} phiếu bị khiếu nại chờ kiểm tra lại` : ''}</em>
        </div>
        <div className="fin-stepper">
          {PROCESS_STEPS.map(t => {
            const l = tabLocked.get(t.id);
            const locked = t.id === 'fin-dashboard' ? false : (l ? l.locked : false);
            const wfStep = workflow?.steps?.find((s: any) => s.id === t.id);
            const done = !!wfStep?.done;
            const cur = activeTab === t.id;
            const cls = done && locked ? 'is-done is-locked' : locked ? 'is-locked' : cur ? 'is-current' : 'is-open';
            const Icon = t.icon;
            return (
              <button
                type="button"
                key={t.id}
                className={`fin-step ${cls}`}
                // KHÔNG disabled khi khóa: cho phép bấm vào để XEM màn hình khóa +
                // nút "Quay về bước trước" (sau khi xong/khóa hết/tháng đã khóa mới
                // cần quay về). Nút khóa vẫn giữ visual is-locked, chỉ không chặn click.
                onClick={() => goTab(t.id)}
                title={`${done ? (l?.completedReason || 'Đã hoàn tất — bấm để xem lý do khóa & nút quay về') : locked ? (l?.reason || 'Chưa mở khóa — hoàn tất bước trước') : t.label} — bấm để vào`}
                aria-current={cur ? 'step' : undefined}
              >
                <span className="fin-step-dot">{done ? <Check size={15} strokeWidth={3} /> : locked ? <Lock size={13} /> : <Icon size={15} />}</span>
                <span className="fin-step-name">{t.step}. {t.label}</span>
                <span className="fin-step-status">{done ? '✓ Xong — đã khóa (xem)' : locked ? 'Đã khóa (xem)' : (wfStep?.stat || 'Đang xử lý')}</span>
              </button>
            );
          })}
        </div>
        <div className="fin-utilbar">
          <span className="fin-utilbar-label">TIỆN ÍCH &amp; CÀI ĐẶT</span>
          {UTIL_TABS.map(t => {
            const Icon = t.icon;
            const cur = activeTab === t.id;
            return (
              <button key={t.id} type="button" className={`fin-util-chip${cur ? ' is-active' : ''}`} onClick={() => goTab(t.id)}>
                <Icon size={12} /> {t.label}
              </button>
            );
          })}
        </div>
      </nav>)}

      {/* ═══════════ LOCK SCREEN — bước chưa mở (pending) mới chặn hẳn; bước đã xong/tháng khóa cho xem lại ═══════════ */}
      {isPendingLock && !viewLockedContent && !(activeTab === 'fin-payment' && paymentPreview) ? (
        <div className="fin-lockscreen" role="alert">
          <div className="fin-lock-icon">{activeStepDone ? <Check size={30} strokeWidth={3} /> : <Lock size={30} />}</div>
          <h3>{activeStepDone ? 'Bước đã hoàn tất — tab đã khóa' : 'Bước này đang bị khóa theo quy trình kế toán'}</h3>
          <p>{lockReason || 'Vui lòng hoàn tất các bước trước trong quy trình.'}</p>
          {lockMeta && <p style={{ fontSize: 11, color: 'var(--fin-muted)' }}>{lockMeta} — số liệu bước này đã chốt, không sửa trên tab này nữa.</p>}
          {activeStepDone && currentOpenStep && <p style={{ fontSize: 11 }}>Bước đang xử lý tiếp theo: <b>{currentOpenStep.title}</b></p>}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center', marginTop: 6 }}>
            {activeLock?.previousStepId && (
              <button type="button" className="fin-btn fin-btn-amber" disabled={rollbackBusy} onClick={() => rollbackToPrevious(activeLock.previousStepId!)}>
                <ArrowRight size={14} style={{ transform: 'scaleX(-1)' }} /> {rollbackBusy ? 'Đang quay về…' : `↩ Quay về bước trước${activeLock.previousTitle ? ` — ${activeLock.previousTitle}` : ''}`}
              </button>
            )}
            {firstOpenStep !== activeTab && (
              <button type="button" className="fin-btn fin-btn-dark" onClick={() => goTab(firstOpenStep)}>
                <ArrowRight size={14} /> Quay về bước đang xử lý
              </button>
            )}
            <button type="button" className="fin-btn fin-btn-ghost" onClick={() => goTab('fin-dashboard')}>
              Về Tổng quan (chỉ xem)
            </button>
            {activeTab === 'fin-payment' && (
              <button type="button" className="fin-btn fin-btn-primary" onClick={() => setPaymentPreview(true)}>
                👁 Xem danh sách chờ chuyển khoản
              </button>
            )}
          </div>
          {activeLock?.previousStepId && <p style={{ fontSize: 11, color: 'var(--fin-muted)' }}>Nút quay về: hoàn phiếu (đã gửi/khiếu nại/xác nhận/ĐÃ CHUYỂN KHOẢN) về DRAFT + kỳ lương về DRAFT, mở khóa tháng, mọi máy cập nhật realtime.</p>}
        </div>
      ) : activeStepDone && viewLockedContent ? (
        <div className="fin-past-banner" role="status" style={{ alignItems: 'center' }}>
          <Lock size={16} />
          <div style={{ flex: 1 }}>
            <b>Đang xem lại bước đã hoàn tất ở chế độ chỉ xem</b> ({lockReason || 'Đã khóa để giữ số liệu'})
            {lockMeta ? ` — ${lockMeta}` : ''}
          </div>
          {activeLock?.previousStepId && (
            <button type="button" className="fin-btn fin-btn-amber" disabled={rollbackBusy} onClick={() => rollbackToPrevious(activeLock.previousStepId!)}>
              ↩ Quay về bước trước{activeLock.previousTitle ? ` — ${activeLock.previousTitle}` : ''}
            </button>
          )}
          <button type="button" className="fin-btn fin-btn-ghost" onClick={() => setViewLockedContent(false)}>Khóa lại</button>
        </div>
      ) : !open ? (
        <div className="fin-lockscreen" role="alert">
          <div className="fin-lock-icon"><Lock size={30} /></div>
          <h3>Bước này đang bị khóa theo quy trình kế toán</h3>
          <p>{lockReason || 'Vui lòng hoàn tất các bước trước trong quy trình.'}</p>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center', marginTop: 6 }}>
            {activeLock?.previousStepId && (
              <button type="button" className="fin-btn fin-btn-amber" disabled={rollbackBusy} onClick={() => rollbackToPrevious(activeLock.previousStepId!)}>
                ↩ Quay về bước trước{activeLock.previousTitle ? ` — ${activeLock.previousTitle}` : ''}
              </button>
            )}
            {firstOpenStep !== activeTab && (
              <button type="button" className="fin-btn fin-btn-dark" onClick={() => goTab(firstOpenStep)}>
                <ArrowRight size={14} /> Quay về bước đang xử lý
              </button>
            )}
            <button type="button" className="fin-btn fin-btn-ghost" onClick={() => goTab('fin-dashboard')}>Về Tổng quan (chỉ xem)</button>
            <button type="button" className="fin-btn fin-btn-ghost" onClick={() => setViewLockedContent(true)}>👁 Xem dữ liệu bước này (chỉ xem)</button>
          </div>
          <p style={{ fontSize: 11, color: 'var(--fin-muted)' }}>Bấm vào bước ở thanh stepper để quay lại màn hình này bất cứ lúc nào. Nếu bước này sai, bấm <b>“↩ Quay về bước trước”</b> để hoàn về DRAFT và xử lý lại.</p>
        </div>
      ) : null}

      {/* ═══════════ NỘI DUNG TAB ═══════════ */}
      {showTabContent && contentReadOnly && !(activeStepDone && viewLockedContent) && (
        <div className="fin-past-banner" role="status" style={{ alignItems: 'center' }}>
          <Lock size={16} />
          <div style={{ flex: 1 }}>
            <b>CHỈ XEM</b> — bước <b>{PROCESS_STEPS.find(t => t.id === activeTab)?.label || activeTab}</b> đang khóa theo quy trình tuần tự.
            Muốn sửa số liệu phải bấm <b>“↩ Quay về bước trước”</b> (kèm lý do) để mở lại đúng bước đó.
          </div>
          <button type="button" className="fin-btn fin-btn-ghost fin-btn-sm" onClick={() => setPaymentPreview(false)}>Khóa lại</button>
        </div>
      )}
      {showTabContent && (
        <main
          className={contentReadOnly ? 'fin-readonly' : undefined}
          aria-readonly={contentReadOnly || undefined}
          onKeyDownCapture={contentReadOnly ? (e: any) => {
            const tag = String(e?.target?.tagName || '').toUpperCase();
            if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e?.target?.isContentEditable) {
              e.preventDefault();
              e.stopPropagation();
            }
          } : undefined}
          style={{ flex: 1 }}
        >
          {activeTab === 'fin-dashboard' && <DashboardTab month={month} finSheet={finSheet} finSheetLoading={finSheetLoading} slips={slips} workflow={workflow} formatVND={formatVND} colVis={colVis} onToggleCol={toggleCol} onShowAllCols={showAllCols} colVisSaving={colVisSaving} />}
          {activeTab === 'fin-timesheet' && <TimesheetTab month={month} finSheet={finSheet} finSheetLoading={finSheetLoading} loadFinSheet={loadFinSheet} formatVND={formatVND} cols={colsVisible('fin-timesheet')} onToggleCol={toggleCol} onShowAllCols={showAllCols} colVis={colVis} colVisSaving={colVisSaving} colDefs={FIN_COL_DEFS['fin-timesheet']} workflowStep={workflow?.steps?.find((s: any) => s.id === 'fin-timesheet') || null} onConfirmStep={confirmWorkflowStep} showToast={showToast} />}
          {activeTab === 'fin-bcc' && <BccTab month={month} finSheet={finSheet} finSheetLoading={finSheetLoading} formatVND={formatVND} cols={colsVisible('fin-bcc')} onToggleCol={toggleCol} onShowAllCols={showAllCols} colVis={colVis} colVisSaving={colVisSaving} colDefs={FIN_COL_DEFS['fin-bcc']} workflowStep={workflow?.steps?.find((s: any) => s.id === 'fin-bcc') || null} onConfirmStep={confirmWorkflowStep} showToast={showToast} />}
          {activeTab === 'fin-calculate' && <CalculateTab month={month} formula={formula} setFormula={setFormula} inputs={monthInputs} inputsLoading={inputsLoading} allEmployees={allEmployees} finSheet={finSheet} finSheetLoading={finSheetLoading} salaryConfigs={salaryConfigs} saveFormula={saveFormula} upsertInput={upsertInput} saveAllInputs={saveAllInputs} loadFormula={loadFormula} loadInputs={loadInputs} runCalculate={runCalculate} runCalculateBoth={runCalculateBoth} calcBusy={calcBusy} runs={runs} workflow={workflow} inputsSaving={inputsSaving} pendingCount={pendingCount} inputsSavedAt={inputsSavedAt} cols={colsVisible('fin-calculate')} onToggleCol={toggleCol} onShowAllCols={showAllCols} colVis={colVis} colVisSaving={colVisSaving} colDefs={FIN_COL_DEFS['fin-calculate']} />}
          {activeTab === 'fin-payroll-sheet' && <PayrollSheetTab month={month} slips={slips} allEmployees={allEmployees} formatVND={formatVND} stageBadge={stageBadge} cols={colsVisible('fin-payroll-sheet')} onToggleCol={toggleCol} onShowAllCols={showAllCols} colVis={colVis} colVisSaving={colVisSaving} colDefs={FIN_COL_DEFS['fin-payroll-sheet']} />}
          {activeTab === 'fin-payroll-periods' && <PayrollPeriodsTab month={month} runs={runs} runsLoading={runsLoading} loadRuns={loadRuns} slips={slips} allEmployees={allEmployees} formatVND={formatVND} runCalculate={runCalculate} runCalculateBoth={runCalculateBoth} calcBusy={calcBusy} payRunAction={payRunAction} onNavigateTab={goTab} inputs={monthInputs} loadInputs={loadInputs} loadSlips={loadSlips} showToast={showToast} financeEditable={isFinance} workflow={workflow} currentUser={currentUser} cols={payrollPeriodsCols} onToggleCol={toggleCol} onShowAllCols={showAllCols} colVis={colVis} colVisSaving={colVisSaving} colDefs={FIN_COL_DEFS['fin-payroll-periods']} />}
          {activeTab === 'fin-payslips' && <PayslipsTab month={month} slips={slips} slipsLoading={slipsLoading} allEmployees={allEmployees} formatVND={formatVND} loadSlips={loadSlips} stageBadge={stageBadge} slipQrUrl={slipQrUrl} fastSignLap={fastSignLap} fastSignLapAll={fastSignLapAll} fastSignLapBranch={fastSignLapBranch} publishBranch={publishBranch} publishSlip={publishSlip} returnSlip={returnSlip} returnSlipAll={returnSlipAll} returnSlipBranch={returnSlipBranch} markPaidSlip={markPaidSlip} syncSlipDrive={syncSlipDrive} downloadSlipPdf={downloadSlipPdf} previewSlipPdf={previewSlipPdf} exportAllSlipPdfs={exportAllSlipPdfs} exportingAllSlips={exportingAllSlips} downloadSlipsExcel={downloadSlipsExcel} exportSlipsExcelDrive={exportSlipsExcelDrive} exportingSlipsExcel={exportingSlipsExcel} exportingSlipsExcelDrive={exportingSlipsExcelDrive} driveConfigured={driveConfigured} cols={colsVisible('fin-payslips')} onToggleCol={toggleCol} onShowAllCols={showAllCols} colVis={colVis} colVisSaving={colVisSaving} colDefs={FIN_COL_DEFS['fin-payslips']} />}
          {activeTab === 'fin-payment' && <PaymentTab month={month} slips={slips} runs={runs} allEmployees={allEmployees} formatVND={formatVND} loadSlips={loadSlips} slipQrUrl={slipQrUrl} markPaidSlip={markPaidSlip} downloadSlipPdf={downloadSlipPdf} exportPaymentFile={exportPaymentFile} readOnly={contentReadOnly} cols={colsVisible('fin-payment')} onToggleCol={toggleCol} onShowAllCols={showAllCols} colVis={colVis} colVisSaving={colVisSaving} colDefs={FIN_COL_DEFS['fin-payment']} />}
          {activeTab === 'fin-signatures' && <SignatureTemplatesTab currentUser={currentUser} showToast={showToast} />}
          {activeTab === 'fin-rate-adjust' && <RateAdjustTab month={month} currentUser={currentUser} showToast={showToast} cols={colsVisible('fin-rate-adjust')} onToggleCol={toggleCol} onShowAllCols={showAllCols} colVis={colVis} colVisSaving={colVisSaving} colDefs={FIN_COL_DEFS['fin-rate-adjust']} />}
          {activeTab === 'fin-bank-qr' && <BankQrTab allEmployees={allEmployees} month={month} cols={colsVisible('fin-bank-qr')} onToggleCol={toggleCol} onShowAllCols={showAllCols} colVis={colVis} colVisSaving={colVisSaving} colDefs={FIN_COL_DEFS['fin-bank-qr']} />}
          {activeTab === 'bank-changes' && <BankChangesTab currentUser={currentUser} showToast={showToast} />}
          {activeTab === 'fin-salary-config' && <SalaryConfigView currentUser={currentUser} cols={colsVisible('fin-salary-config')} onToggleCol={toggleCol} onShowAllCols={showAllCols} colVis={colVis} colVisSaving={colVisSaving} colDefs={FIN_COL_DEFS['fin-salary-config']} />}
          {activeTab === 'office-approvals' && <OfficeApprovalsView currentUser={currentUser} cols={colsVisible('office-approvals')} onToggleCol={toggleCol} onShowAllCols={showAllCols} colVis={colVis} colVisSaving={colVisSaving} colDefs={FIN_COL_DEFS['office-approvals']} />}
        </main>
      )}
      {recalcTarget && (
        <RecalcPickerModal
          target={recalcTarget}
          month={month}
          slips={slips}
          busy={calcBusy}
          onClose={() => setRecalcTarget(null)}
          onConfirm={confirmRecalc}
        />
      )}
    </div>
  );
}

/**
 * Hộp chọn nhân viên cho "Tính (lại) đợt này" — tick NV cần tính lại,
 * mặc định tick tất cả. NV không tick giữ nguyên phiếu + trạng thái cũ.
 */
function RecalcPickerModal({ target, month, slips, busy, onClose, onConfirm }: any) {
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  useEffect(() => {
    if (!target) return;
    setQ('');
    const ids = ((target.employees || []) as any[]).map((e: any) => String(e.employee_id));
    // Tính lần đầu: tick sẵn tất cả. Tính lại: KHÔNG tick sẵn — buộc Kế toán
    // chủ động chọn đúng NV, tránh bấm nhầm làm reset trạng thái cả đợt.
    setPicked(target.isRecalc ? [] : ids);
  }, [target]);
  useEffect(() => {
    if (!target) return;
    const onKey = (e: any) => { if (e.key === 'Escape' && !busy) onClose?.(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [target, busy, onClose]);
  if (!target) return null;
  const slipByEmp = new Map<string, any>(((slips || []) as any[]).map((s: any) => [String(s?.employee_id || ''), s]));
  const kw = q.trim().toLowerCase();
  const list = ((target.employees || []) as any[]).filter((e: any) =>
    !kw || [e.full_name, e.employee_code, branchLabelOf(e.branch)].some((v: any) => String(v || '').toLowerCase().includes(kw)));
  const pickedSet = new Set(picked);
  const toggle = (id: string) => setPicked((prev: string[]) => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);
  const toggleAllVisible = () => {
    const ids = list.map((e: any) => String(e.employee_id));
    setPicked((prev: string[]) => {
      const allOn = ids.length > 0 && ids.every(id => prev.includes(id));
      if (allOn) return prev.filter(id => !ids.includes(id));
      return Array.from(new Set([...prev, ...ids]));
    });
  };
  const lockedSelected = picked.filter(id => {
    const st = String(slipByEmp.get(id)?.status || '').toUpperCase();
    return ['PUBLISHED', 'CONFIRMED', 'PAID', 'COMPLAINED'].includes(st);
  });
  const allVisibleOn = list.length > 0 && list.every((e: any) => pickedSet.has(String(e.employee_id)));
  return (
    <div className="fin-recalc-modal" role="dialog" aria-modal="true" aria-label="Chọn nhân viên cần tính lại"
      onClick={() => { if (!busy) onClose?.(); }}>
      <div className="fin-recalc-card" onClick={(e) => e.stopPropagation()}>
        <div className="fin-recalc-head">
          <div>
            <div className="fin-recalc-title">{target.isRecalc ? 'Chọn nhân viên cần tính lại' : 'Chọn nhân viên cần tính'}</div>
            <div className="fin-recalc-sub">
              {payrollBatchLabel(target.batch)} · kỳ {periodLabel(month)} · tính theo công thức Excel của kỳ. NV không tick sẽ <b>giữ nguyên phiếu + trạng thái cũ</b>.
            </div>
          </div>
          <button type="button" className="fin-btn fin-btn-ghost fin-btn-sm" onClick={() => { if (!busy) onClose?.(); }} aria-label="Đóng">✕</button>
        </div>
        <div className="fin-recalc-toolbar">
          <div style={{ flex: '1 1 220px', minWidth: 180 }}>
            <SearchBox value={q} onChange={setQ} />
          </div>
          <button type="button" className="fin-btn fin-btn-ghost fin-btn-sm" onClick={toggleAllVisible}>
            {allVisibleOn ? 'Bỏ chọn' : 'Chọn tất cả'} ({list.length})
          </button>
          <span className="fin-chip-stat">{picked.length}/{((target.employees || []) as any[]).length} NV đã chọn</span>
        </div>
        <div className="fin-recalc-list">
          {list.length === 0 ? (
            <div className="fin-empty">Không có nhân viên phù hợp.</div>
          ) : list.map((e: any) => {
            const id = String(e.employee_id);
            const slip = slipByEmp.get(id);
            const st = String(slip?.status || '').toUpperCase();
            const stStyle = RUN_STATUS_STYLE[st] || { bg: '#F1F5F9', fg: '#64748B', label: 'Chưa có phiếu' };
            const on = pickedSet.has(id);
            return (
              <label key={id} className={`fin-recalc-row${on ? ' is-picked' : ''}`}>
                <input type="checkbox" checked={on} onChange={() => toggle(id)} />
                <span className="fin-recalc-name">
                  <b>{e.full_name}</b>
                  <span className="fin-mono">{e.employee_code || id}</span>
                </span>
                <span className="fin-recalc-branch">{branchLabelOf(e.branch)}</span>
                <span className="fin-badge" style={{ color: stStyle.fg, background: stStyle.bg, borderColor: stStyle.fg + '40' }}>
                  <span className="fin-badge-dot" />{stStyle.label}
                </span>
              </label>
            );
          })}
        </div>
        {lockedSelected.length > 0 && (
          <div className="fin-recalc-warn">
            ⚠ {lockedSelected.length} phiếu đã phát hành/đã ký/đã chi trả đang được chọn — tính lại sẽ đưa các phiếu này về DRAFT và phải gửi lại cho NV.
          </div>
        )}
        <div className="fin-recalc-foot">
          <span style={{ fontSize: 10.5, color: 'var(--fin-muted)' }}>
            {picked.length === 0
              ? 'Tick nhân viên cần tính — hoặc bấm “Chọn tất cả”.'
              : `Chỉ ${picked.length} NV được tính lại; các phiếu còn lại của đợt không bị đụng tới.`}
          </span>
          <div style={{ display: 'flex', gap: 8, marginLeft: 'auto' }}>
            <button type="button" className="fin-btn fin-btn-ghost fin-btn-sm" disabled={busy} onClick={() => onClose?.()}>Hủy</button>
            <button type="button" className="fin-btn fin-btn-primary fin-btn-sm" disabled={busy || picked.length === 0}
              onClick={() => onConfirm?.(picked)}>
              {busy ? <Loader2 size={13} className="fin-spin" /> : <Calculator size={13} />} {target.isRecalc ? 'Tính lại' : 'Tính'} {picked.length} NV
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ============================================================================
   SHARED PIECES
   ============================================================================ */

function Kpi({ icon, label, value, sub, tone }: { icon: React.ReactNode; label: string; value: string; sub: string; tone?: 'green' | 'blue' | 'violet' | 'amber' | 'red' }) {
  return (
    <div className="fin-kpi">
      <div className={`fin-kpi-icon${tone ? ' ' + tone : ''}`}>{icon}</div>
      <div style={{ minWidth: 0 }}>
        <div className="fin-kpi-label">{label}</div>
        <div className="fin-kpi-value">{value}</div>
        <div className="fin-kpi-sub">{sub}</div>
      </div>
    </div>
  );
}

function CardHead({ title, icon, sub, children }: { title: string; icon?: React.ReactNode; sub?: string; children?: React.ReactNode }) {
  return (
    <div className="fin-card-head">
      <div>
        <div className="fin-card-title">{icon}{title}</div>
        {sub && <div className="fin-card-sub">{sub}</div>}
      </div>
      {children && <div className="fin-chips">{children}</div>}
    </div>
  );
}

function TabHead({ step, title, desc, children }: { step: number | string; title: string; desc: string; children?: React.ReactNode }) {
  return (
    <div className="fin-tab-head">
      <div>
        <div className="fin-tab-title"><span className="fin-tab-num">{step}</span>{title}</div>
        <div className="fin-tab-desc">{desc}</div>
      </div>
      {children && <div className="fin-chips">{children}</div>}
    </div>
  );
}

const matchesFilter = (q: string) => (row: any) => {
  if (!q) return true;
  const s = q.toLowerCase();
  return [row?.fullName, row?.full_name, row?.employeeCode, row?.employee_code, row?.branchId, branchLabelOf(row?.branchId || row?.default_branch_id)]
    .some(v => String(v || '').toLowerCase().includes(s));
};

function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <div className="fin-search" role="search">
      <Search size={14} color="#94a3b8" />
      <input value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder || 'Tìm theo tên / mã NV / chi nhánh…'} aria-label="Tìm kiếm" />
      {value && <button type="button" className="fin-btn fin-btn-ghost fin-btn-sm" style={{ border: 'none', padding: 2 }} onClick={() => onChange('')} aria-label="Xóa tìm kiếm"><X size={14} /></button>}
    </div>
  );
}

function BranchBandRow({ label, count, cols, totalText, children }: { label: string; count: number; cols: number; totalText?: string; children?: React.ReactNode }) {
  return (
    <tr className="fin-band">
      <td colSpan={cols}>
        <Building2 size={12} style={{ verticalAlign: -1, marginRight: 6 }} />
        {label}
        <span className="fin-band-count">{count} NV</span>
        {totalText && <span className="fin-band-total">{totalText}</span>}
        {children && <span style={{ float: 'right', display: 'inline-flex', gap: 6 }}>{children}</span>}
      </td>
    </tr>
  );
}

const slipBranchId = (s: any, allEmployees: any[]) => {
  const emp = (allEmployees || []).find((e: any) => String(e.employee_id) === String(s?.employee_id));
  return emp?.default_branch_id || s?.branch_id || 'KHAC';
};

/* ============================================================================
   1 · DASHBOARD TÀI CHÍNH
   ============================================================================ */
function DashboardTab({ month, finSheet, finSheetLoading, slips, workflow, formatVND, colVis, onToggleCol, onShowAllCols, colVisSaving }: any) {
  const fs = finSheet;
  const rows: any[] = fs?.rows || [];
  const branchGroupsAll = useMemo(() => branchGroups(rows, (r: any) => r.branchId), [rows]);
  const publishedCount = slips.filter((s: any) => ['PUBLISHED', 'CONFIRMED', 'PAID'].includes(String(s?.status))).length;
  const blockEntries = Object.values(fs?.byBlock || {}) as any[];
  const showBlock = (k: string) => colVis?.['fin-dashboard-block']?.[k] !== false;
  const showBranch = (k: string) => colVis?.['fin-dashboard-branch']?.[k] !== false;
  const blockCols = FIN_COL_DEFS['fin-dashboard-block'].filter(d => showBlock(d.key)).length || 1;
  const branchCols = FIN_COL_DEFS['fin-dashboard-branch'].filter(d => showBranch(d.key)).length || 1;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <TabHead step={1} title="Tổng quan Tài chính & Quỹ lương" desc={`Tổng quan kỳ ${periodLabel(month)} — quỹ lương, giờ công, tiến độ phiếu lương. Bấm vào từng bước trên thanh quy trình để xử lý tuần tự.`} />
      {finSheetLoading && <div className="fin-empty">Đang tải dữ liệu {periodLabel(month)}…</div>}
      {!finSheetLoading && (
        <div className="fin-kpi-grid">
          <Kpi icon={<Banknote size={18} />} label="Quỹ lương dự kiến" value={formatVND(fs?.totals?.totalAmount ?? fs?.totals?.netPay ?? 0)} sub="Tổng thực nhận kỳ" />
          <Kpi icon={<Clock size={18} />} tone="blue" label="Tổng giờ công" value={`${Number(fs?.totals?.hours ?? 0).toFixed(1)} giờ`} sub="Từ chấm công thực tế" />
          <Kpi icon={<Receipt size={18} />} tone="violet" label="Phiếu đã phát hành" value={`${publishedCount} / ${slips.length}`} sub="PUBLISHED + CONFIRMED + PAID" />
          <Kpi icon={<Activity size={18} />} tone="amber" label="Trạng thái kỳ" value={workflow?.steps?.find((s: any) => s.id === 'fin-payroll-periods')?.stat || '—'} sub="Theo workflow kỳ lương" />
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 5fr) minmax(0, 7fr)', gap: 12, alignItems: 'start' }} className="fin-dash-grid">
        {/* Khối */}
        <div className="fin-card">
          <CardHead title="Lương theo Khối" icon={<Users size={14} color="#E85D92" />} sub={`Kỳ ${periodLabel(month)}`}>
            <FinFullscreenButton />
            <ColumnSettings tabKey="fin-dashboard-block" defs={FIN_COL_DEFS['fin-dashboard-block']} value={colVis} onToggle={onToggleCol} onShowAll={() => onShowAllCols('fin-dashboard-block')} saving={colVisSaving} />
          </CardHead>
          <div className="fin-table-wrap" style={{ maxHeight: 'none' }}>
            <table className="fin-table">
              <thead>
                <tr>{showBlock('block') && <th>Khối</th>}{showBlock('nv') && <th className="num">NV</th>}{showBlock('hours') && <th className="num">Giờ</th>}{showBlock('total') && <th className="num">T.Cộng</th>}{showBlock('net') && <th className="num">Thực lĩnh</th>}</tr>
              </thead>
              <tbody>
                {blockEntries.map((b: any) => (
                  <tr key={b.key}>
                    {showBlock('block') && <td style={{ fontWeight: 700 }}>{b.label}</td>}
                    {showBlock('nv') && <td className="num">{b.employees}</td>}
                    {showBlock('hours') && <td className="num">{Number(b.hours ?? 0).toFixed(1)}</td>}
                    {showBlock('total') && <td className="num fin-money">{formatVND(b.value ?? 0)}</td>}
                    {showBlock('net') && <td className="num fin-money" style={{ fontWeight: 800, color: 'var(--fin-green)' }}>{formatVND(b.netPay ?? 0)}</td>}
                  </tr>
                ))}
                {blockEntries.length === 0 && <tr><td colSpan={blockCols} className="fin-empty">Chưa có dữ liệu.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>

        {/* Chi nhánh */}
        <div className="fin-card">
          <CardHead title="Lương theo Chi nhánh" icon={<Building2 size={14} color="#E85D92" />} sub="Gộp từ bảng chấm công kỳ này">
            <FinFullscreenButton />
            <ColumnSettings tabKey="fin-dashboard-branch" defs={FIN_COL_DEFS['fin-dashboard-branch']} value={colVis} onToggle={onToggleCol} onShowAll={() => onShowAllCols('fin-dashboard-branch')} saving={colVisSaving} />
          </CardHead>
          <div className="fin-table-wrap" style={{ maxHeight: 'none' }}>
            <table className="fin-table">
              <thead>
                <tr>{showBranch('branch') && <th>Chi nhánh</th>}{showBranch('nv') && <th className="num">NV</th>}{showBranch('hours') && <th className="num">Giờ</th>}{showBranch('shiftPay') && <th className="num">Lương ca</th>}{showBranch('deduction') && <th className="num">Trừ</th>}{showBranch('net') && <th className="num">Thực nhận</th>}</tr>
              </thead>
              <tbody>
                {branchGroupsAll.map(g => (
                  <React.Fragment key={g.id}>
                    <tr className="fin-band"><td colSpan={branchCols}>{branchLabelOf(g.id)}<span className="fin-band-count">{g.rows.length} NV</span></td></tr>
                    <tr className="fin-subtotal">
                      <td>Cộng {branchLabelOf(g.id)}</td>
                      {showBranch('nv') && <td className="num">{g.rows.length}</td>}
                      {showBranch('hours') && <td className="num">{r1(sumBy(g.rows, 'hours')).toFixed(1)}</td>}
                      {showBranch('shiftPay') && <td className="num fin-money">{formatVND(sumBy(g.rows, 'standardPay'))}</td>}
                      {showBranch('deduction') && <td className="num fin-money" style={{ color: 'var(--fin-red)' }}>{formatVND(sumBy(g.rows, 'deduction'))}</td>}
                      {showBranch('net') && <td className="num fin-money">{formatVND(sumBy(g.rows, 'netPay'))}</td>}
                    </tr>
                  </React.Fragment>
                ))}
                {branchGroupsAll.length > 0 && (
                  <tr className="fin-grand"><td>TỔNG CỘNG</td>{showBranch('nv') && <td className="num">{rows.length}</td>}{showBranch('hours') && <td className="num">{r1(sumBy(rows, 'hours')).toFixed(1)}</td>}{showBranch('shiftPay') && <td className="num fin-money">{formatVND(sumBy(rows, 'standardPay'))}</td>}{showBranch('deduction') && <td className="num fin-money">{formatVND(sumBy(rows, 'deduction'))}</td>}{showBranch('net') && <td className="num fin-money">{formatVND(sumBy(rows, 'netPay'))}</td>}</tr>
                )}
                {branchGroupsAll.length === 0 && <tr><td colSpan={branchCols} className="fin-empty">Chưa có dữ liệu chi nhánh.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      </div>
      <style>{`@media (max-width: 1100px) { .fin-dash-grid { grid-template-columns: 1fr !important; } }`}</style>
    </div>
  );
}

/* ============================================================================
   2 · ĐỐI SOÁT CÔNG & BẢNG CHẤM CÔNG
   ============================================================================ */
function TimesheetTab({ month, finSheet, finSheetLoading, loadFinSheet, formatVND, cols, onToggleCol, onShowAllCols, colVis, colVisSaving, colDefs, workflowStep, onConfirmStep, showToast }: any) {
  const fs = finSheet;
  const [q, setQ] = useState('');
  const show = cols?.show || (() => true);
  const groups = useMemo(() => {
    const all: any[] = fs?.rows || [];
    const filtered = all.filter(matchesFilter(q.trim()));
    return branchGroups(filtered, (r: any) => r.branchId);
  }, [fs, q]);
  const filteredCount = groups.reduce((s, g) => s + g.rows.length, 0);
  const colCount = FIN_COL_HEADER_COUNT('fin-timesheet', colDefs, cols);
  const dataReady = !!(fs?.totals?.totalShifts > 0);
  const confirmed = !!workflowStep?.done;
  const [confirming, setConfirming] = useState(false);
  const doConfirm = async () => {
    if (!window.confirm(`Xác nhận đã đối soát công kỳ ${periodLabel(month)}? Sau khi xác nhận, bước này sẽ khóa và bước BCC sẽ mở.`)) return;
    setConfirming(true);
    try { await onConfirmStep('fin-timesheet'); showToast?.('Đã xác nhận Đối soát công — bước BCC đã mở'); }
    catch (e: any) { showToast?.(e?.message || 'Xác nhận thất bại'); }
    finally { setConfirming(false); }
  };
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <TabHead step={2} title="Đối soát công & Bảng chấm công" desc={`Tổng hợp ca/giờ/phạt theo nhân viên — kỳ ${periodLabel(month)}. Dữ liệu realtime từ chấm công + lịch đã phát hành.`}>
        <button type="button" className="fin-btn fin-btn-primary fin-btn-sm" onClick={loadFinSheet} disabled={finSheetLoading}>{finSheetLoading ? <Loader2 size={13} className="fin-spin" /> : <RefreshCw size={13} />} Tải lại bảng công</button>
        {!confirmed && (
          <button type="button" className="fin-btn fin-btn-primary fin-btn-sm" onClick={doConfirm} disabled={!dataReady || confirming} title={!dataReady ? 'Chưa có ca đã phát hành — chờ Store/HR xếp ca' : 'Kế toán kiểm tra rồi xác nhận hoàn tất bước Đối soát công'}>
            {confirming ? 'Đang xác nhận…' : '✓ Xác nhận hoàn tất Đối soát công'}
          </button>
        )}
      </TabHead>
      {!dataReady && <div style={{ fontSize: 11, color: 'var(--fin-muted)' }}>Chưa có ca chấm công đã phát hành trong kỳ — chờ Store/HR xếp ca & xác nhận công. Bước vẫn mở, không tự động đóng.</div>}
      <div className="fin-card">
        <CardHead title={`Kỳ ${periodLabel(month)} — ${fs?.fromDate || ''} → ${fs?.toDate || ''}`} icon={<FileSpreadsheet size={14} color="#E85D92" />} sub={fs ? `${fs?.totals?.employees ?? 0} NV • ${fs?.totals?.totalShifts ?? 0} ca • ${Number(fs?.totals?.hours ?? 0).toFixed(1)} giờ` : 'Chưa có dữ liệu'}>
          <SearchBox value={q} onChange={setQ} />
          {q && <span className="fin-chip-stat">{filteredCount} kết quả</span>}
          <FinFullscreenButton />
          <ColumnSettings tabKey="fin-timesheet" defs={colDefs} value={colVis} onToggle={onToggleCol} onShowAll={() => onShowAllCols('fin-timesheet')} saving={colVisSaving} />
        </CardHead>
        {finSheetLoading ? (
          <div className="fin-empty">Đang tải bảng chấm công {periodLabel(month)}…</div>
        ) : (
          <div className="fin-table-wrap">
            <table className="fin-table">
              <thead>
                <tr>{show('stt') && <th className="ctr">STT</th>}{show('fullName') && <th>Họ tên</th>}{show('code') && <th>Mã NV</th>}{show('branch') && <th>Chi nhánh</th>}{show('full') && <th className="num">Ca đủ</th>}{show('partial') && <th className="num">Thiếu</th>}{show('absent') && <th className="num">Vắng</th>}{show('hours') && <th className="num">Giờ công</th>}{show('standardPay') && <th className="num">Lương ca</th>}{show('deduction') && <th className="num">Trừ</th>}{show('netPay') && <th className="num">THỰC NHẬN</th>}</tr>
              </thead>
              <tbody>
                {groups.map(g => {
                  const gh = r1(sumBy(g.rows, 'hours'));
                  const gNet = sumBy(g.rows, 'netPay');
                  return (
                    <React.Fragment key={g.id}>
                      <BranchBandRow label={branchLabelOf(g.id)} count={g.rows.length} cols={colCount} totalText={`${gh.toFixed(1)} giờ • ${formatVND(gNet)}`} />
                      {g.rows.map((r: any, idx: number) => (
                        <tr key={r.employeeId}>
                          {show('stt') && <td className="ctr">{idx + 1}</td>}
                          {show('fullName') && <td style={{ fontWeight: 700 }}>{r.fullName}</td>}
                          {show('code') && <td className="ctr fin-mono">{r.employeeCode}</td>}
                          {show('branch') && <td>{branchLabelOf(r.branchId)}</td>}
                          {show('full') && <td className="num">{r.full ?? 0}</td>}
                          {show('partial') && <td className="num" style={{ color: '#92400e' }}>{r.partial ?? 0}</td>}
                          {show('absent') && <td className="num" style={{ color: 'var(--fin-red)', fontWeight: 800 }}>{r.absent ?? 0}</td>}
                          {show('hours') && <td className="num">{Number(r.hours ?? 0).toFixed(1)}</td>}
                          {show('standardPay') && <td className="num fin-money">{formatVND(r.standardPay)}</td>}
                          {show('deduction') && <td className="num fin-money" style={{ color: 'var(--fin-red)' }}>{formatVND(r.deduction)}</td>}
                          {show('netPay') && <td className="num fin-money" style={{ fontWeight: 800, color: 'var(--fin-green)' }}>{formatVND(r.netPay)}</td>}
                        </tr>
                      ))}
                      <tr className="fin-subtotal">
                        <td colSpan={colCount - 7}>CỘNG {branchLabelOf(g.id).toUpperCase()}</td>
                        {show('full') && <td className="num">{sumBy(g.rows, 'full')}</td>}
                        {show('partial') && <td className="num">{sumBy(g.rows, 'partial')}</td>}
                        {show('absent') && <td className="num">{sumBy(g.rows, 'absent')}</td>}
                        {show('hours') && <td className="num">{gh.toFixed(1)}</td>}
                        {show('standardPay') && <td className="num fin-money">{formatVND(sumBy(g.rows, 'standardPay'))}</td>}
                        {show('deduction') && <td className="num fin-money">{formatVND(sumBy(g.rows, 'deduction'))}</td>}
                        {show('netPay') && <td className="num fin-money">{formatVND(gNet)}</td>}
                      </tr>
                    </React.Fragment>
                  );
                })}
                {groups.length === 0 && <tr><td colSpan={colCount} className="fin-empty">{q ? 'Không tìm thấy nhân viên phù hợp.' : 'Chưa có dữ liệu chấm công tháng này.'}</td></tr>}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

/* ============================================================================
   3 · BCC — BẢNG CÔNG TỪNG NGÀY (nhóm chi nhánh, accordion từng NV)
   ============================================================================ */
const STATUS_META: Record<string, { l: string; cls: string }> = {
  DU: { l: 'Đủ', cls: 'fin-status-DU' },
  VANG: { l: 'Vắng', cls: 'fin-status-VANG' },
  THIEU: { l: 'Thiếu chấm', cls: 'fin-status-THIEU' },
};

function BccTab({ month, finSheet, finSheetLoading, formatVND, cols, onToggleCol, onShowAllCols, colVis, colVisSaving, colDefs, workflowStep, onConfirmStep, showToast }: any) {
  const fs = finSheet;
  const [q, setQ] = useState('');
  const show = cols?.show || (() => true);
  const dataReady = !!(fs?.totals?.totalShifts > 0);
  const confirmed = !!workflowStep?.done;
  const [confirming, setConfirming] = useState(false);
  const doConfirm = async () => {
    if (!window.confirm(`Xác nhận đã kiểm tra BCC kỳ ${periodLabel(month)}? Sau khi xác nhận, bước Tính lương sẽ mở.`)) return;
    setConfirming(true);
    try { await onConfirmStep('fin-bcc'); showToast?.('Đã xác nhận BCC — bước Tính lương đã mở'); }
    catch (e: any) { showToast?.(e?.message || 'Xác nhận thất bại'); }
    finally { setConfirming(false); }
  };
  const groups = useMemo(() => {
    const all: any[] = fs?.rows || [];
    return branchGroups(all.filter(matchesFilter(q.trim())), (r: any) => r.branchId);
  }, [fs, q]);
  const fmtTime = (v: any) => {
    if (!v) return '—';
    const t = String(v);
    const d = new Date(t.length > 12 && /^\d+$/.test(t) ? Number(t) : t);
    return Number.isFinite(d.getTime()) ? d.toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit' }) : '—';
  };
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <TabHead step={3} title="BCC — Bảng công từng ngày" desc={`Chi tiết check-in/out, giờ, lương ca, trễ/vắng từng ngày — kỳ ${periodLabel(month)}. Mở từng nhân viên để xem chi tiết.`}>
        <SearchBox value={q} onChange={setQ} />
        <ColumnSettings tabKey="fin-bcc" defs={colDefs} value={colVis} onToggle={onToggleCol} onShowAll={() => onShowAllCols('fin-bcc')} saving={colVisSaving} />
        {!confirmed && (
          <button type="button" className="fin-btn fin-btn-primary fin-btn-sm" onClick={doConfirm} disabled={!dataReady || confirming} title={!dataReady ? 'Chưa có dữ liệu chấm công' : 'Kế toán đã kiểm tra BCC — xác nhận để mở bước Tính lương'}>
            {confirming ? 'Đang xác nhận…' : '✓ Xác nhận hoàn tất BCC'}
          </button>
        )}
      </TabHead>
      {finSheetLoading ? (
        <div className="fin-empty">Đang tải bảng công {periodLabel(month)}…</div>
      ) : !fs ? (
        <div className="fin-empty">Chưa có dữ liệu công tháng này.</div>
      ) : (
        groups.map(g => (
          <div key={g.id} className="fin-card fin-bcc-branch">
            <div className="fin-bcc-branch-head">
              <span><Building2 size={13} style={{ verticalAlign: -2, marginRight: 6 }} />{branchLabelOf(g.id)}</span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 10, fontWeight: 700, textTransform: 'none', letterSpacing: 0 }}>
                  {g.rows.length} NV • {r1(sumBy(g.rows, 'hours')).toFixed(1)} giờ • {formatVND(sumBy(g.rows, 'netPay'))}
                </span>
                <FinFullscreenButton label="Toàn màn hình" />
              </span>
            </div>
            <div className="fin-bcc-branch-body" style={{ padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 8 }}>
              {g.rows.map((r: any) => (
                <details key={r.employeeId} className="fin-details">
                  <summary>
                    <span style={{ fontWeight: 800 }}>{r.fullName} <span style={{ color: '#94a3b8', fontWeight: 600 }}>({r.employeeCode})</span></span>
                    {show('summary') && <>
                      <span className="fin-kv" style={{ color: '#2563eb' }}><b>{Number(r.hours ?? 0).toFixed(1)}</b> giờ</span>
                      <span className="fin-kv" style={{ color: '#166534' }}>Đủ {r.full || 0}</span>
                      <span className="fin-kv" style={{ color: '#92400e' }}>Thiếu {r.partial || 0}</span>
                      <span className="fin-kv" style={{ color: '#b91c1c' }}>Vắng {r.absent || 0}</span>
                      <span className="fin-kv" style={{ color: '#166534', marginLeft: 'auto' }}><b>{formatVND(r.netPay ?? r.standardPay ?? 0)}</b></span>
                    </>}
                  </summary>
                  <div className="fin-details-body">
                    <table className="fin-mini-table">
                      <thead>
                        <tr>{show('date') && <th>Ngày</th>}{show('shift') && <th>Ca</th>}{show('hours') && <th style={{ textAlign: 'center' }}>Giờ</th>}{show('status') && <th>Trạng thái</th>}{show('checkIn') && <th>Check-in</th>}{show('lateMin') && <th style={{ textAlign: 'right' }}>Trễ (phút)</th>}{show('shiftPay') && <th style={{ textAlign: 'right' }}>Lương ca</th>}{show('fineAmount') && <th style={{ textAlign: 'right' }}>Phạt/Trừ</th>}</tr>
                      </thead>
                      <tbody>
                        {(r.shifts || []).map((d: any, idx: number) => {
                          const meta = STATUS_META[String(d.status || '')] || { l: d.status || '—', cls: '' };
                          return (
                            <tr key={`${r.employeeId}-${idx}`}>
                              {show('date') && <td style={{ fontWeight: 700 }}>{String(d.date || '').slice(0, 10)}</td>}
                              {show('shift') && <td>{d.shiftCode || '—'}{d.branchId ? <span style={{ color: '#94a3b8' }}> ({branchLabelOf(d.branchId)})</span> : null}</td>}
                              {show('hours') && <td style={{ textAlign: 'center' }}>{Number(d.hours ?? 0).toFixed(1)}</td>}
                              {show('status') && <td className={meta.cls}>{meta.l}</td>}
                              {show('checkIn') && <td>{fmtTime(d.checkIn)}</td>}
                              {show('lateMin') && <td style={{ textAlign: 'right', color: (d.lateMin || 0) > 0 ? 'var(--fin-red)' : 'inherit' }}>{d.lateMin || 0}</td>}
                              {show('shiftPay') && <td style={{ textAlign: 'right' }} className="fin-money">{formatVND(d.shiftPay || 0)}</td>}
                              {show('fineAmount') && <td style={{ textAlign: 'right', color: (d.fineAmount || 0) > 0 ? 'var(--fin-red)' : 'inherit' }} className="fin-money">{formatVND(d.fineAmount || 0)}</td>}
                            </tr>
                          );
                        })}
                        {(r.shifts || []).length === 0 && <tr><td colSpan={FIN_COL_HEADER_COUNT('fin-bcc', colDefs, cols)} style={{ textAlign: 'center', color: 'var(--fin-muted)', padding: 10 }}>Không có ca trong kỳ.</td></tr>}
                      </tbody>
                    </table>
                  </div>
                </details>
              ))}
              {g.rows.length === 0 && <div className="fin-empty">Không có nhân viên phù hợp.</div>}
            </div>
          </div>
        ))
      )}
      {groups.length === 0 && !finSheetLoading && fs && <div className="fin-empty">Không tìm thấy nhân viên phù hợp.</div>}
    </div>
  );
}

/* ============================================================================
   4 · TÍNH LƯƠNG — CÔNG THỨC & NHẬP TAY (+ NÚT TÍNH LƯƠNG)
   ============================================================================ */
function CalculateTab({ month, formula, setFormula, inputs, inputsLoading, allEmployees, finSheet, finSheetLoading, salaryConfigs, saveFormula, upsertInput, saveAllInputs, loadFormula, loadInputs, runCalculate, runCalculateBoth, calcBusy, runs, workflow, inputsSaving, pendingCount, inputsSavedAt, cols, onToggleCol, onShowAllCols, colVis, colVisSaving, colDefs }: any) {
  const [q, setQ] = useState('');
  const [expandId, setExpandId] = useState<string | null>(null);
  // Bộ lọc ĐỢT cho 2 bảng (nhập tay + B4 xem trước). 'ALL' = cả công ty.
  const [batchFilter, setBatchFilter] = useState<string>('ALL');
  // Bảng nhập tay toàn màn hình: đủ chỗ cho 12 cột, chữ/ô nhập lớn, thao tác nhanh.
  const [manualFull, setManualFull] = useState(false);
  // Khóa cuộn nền + ẩn menu trái + Esc đóng + Ctrl/Cmd+Enter lưu tất cả khi đang mở toàn màn hình.
  useEffect(() => {
    if (!manualFull) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    // Menu trái nằm ngoài vùng nội dung (stacking context riêng) nên phải ẩn hẳn,
    // nếu không nó sẽ nổi lên trên bảng nhập tay. Thoát ra là hiện lại.
    document.body.classList.add('fin-manual-fullscreen');
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); setManualFull(false); }
      else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); saveAllInputs?.(); }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      document.body.classList.remove('fin-manual-fullscreen');
      window.removeEventListener('keydown', onKey);
    };
  }, [manualFull, saveAllInputs]);
  // Đổi kỳ thì đóng bảng toàn màn hình để tránh nhập nhầm tháng.
  useEffect(() => { setManualFull(false); }, [month]);
  const show = cols?.show || (() => true);
  // Số cột THẬT của bảng nhập tay (chỉ các cột bảng này render). Trước đây dùng
  // financeColHeaderCount của cả tab (gồm b1–b4 không render) nên dòng CỘNG/TỔNG
  // bị lệch cột và tràn sang phải. Tách riêng để colSpan luôn khớp.
  const MANUAL_LEAD_FIELDS = ['stt', 'code', 'name', 'branch'];
  const MANUAL_VALUE_FIELDS = ['luong_cb', 'phu_cap', 'ot_extra', 'bonus_extra', 'ung_luong', 'tru_kpi', 'dong_phuc'];
  const manualLeadCount = MANUAL_LEAD_FIELDS.filter(k => show(k)).length;
  const manualColCount = manualLeadCount + MANUAL_VALUE_FIELDS.filter(k => show(k)).length + (show('note') ? 1 : 0);
  const fmt = useCallback((n: any) => `${Math.round(Number(n) || 0).toLocaleString('vi-VN')}đ`, []);
  const allEmps = useMemo(() => (Array.isArray(allEmployees) ? allEmployees : []), [allEmployees]);
  const batchEmployees = useMemo(
    () => allEmps.filter((e: any) => employeeInBatch(e?.group, batchFilter === 'ALL' ? 'ALL' : batchFilter)),
    [allEmps, batchFilter],
  );
  const batchEmpIds = useMemo(() => new Set(batchEmployees.map((e: any) => String(e?.employee_id))), [batchEmployees]);
  const inputRows = useMemo(
    () => (batchFilter === 'ALL' ? (inputs || []) : (inputs || []).filter((i: any) => batchEmpIds.has(String(i?.employee_id)))),
    [inputs, batchFilter, batchEmpIds],
  );
  const runsOfMonth = useMemo(
    () => (Array.isArray(runs) ? runs : []).filter((r: any) => r.period === month),
    [runs, month],
  );
  /** Kỳ lương mới nhất của 1 đợt (run cũ tính gộp không có đợt -> dùng chung cho cả 2). */
  const runOfBatch = useCallback((bid: string) => {
    const list = runsOfMonth.filter((r: any) => {
      const b = batchOfRun(r);
      // Run cũ (không có batch_scope/không mã hóa đợt trong run_id) = tính gộp toàn công ty.
      return b === bid || b === 'ALL' || !b;
    });
    return list.sort((a: any, b: any) => payrollRunTimestamp(b) - payrollRunTimestamp(a))[0] || null;
  }, [runsOfMonth]);
  const empCountByBatch = useMemo(() => {
    const m: Record<string, number> = { STORE: 0, TONG_HOP: 0 };
    for (const e of allEmps) {
      for (const b of PAYROLL_BATCHES) if (employeeInBatch((e as any)?.group, b.id)) m[b.id] += 1;
    }
    return m;
  }, [allEmps]);
  const batchProgressOf = useCallback((bid: string) => {
    const arr = (workflow as any)?.batches;
    return Array.isArray(arr) ? arr.find((x: any) => String(x?.id) === bid) || null : null;
  }, [workflow]);
  const batchPills = (
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
      {[{ id: 'ALL', label: 'Tất cả', n: allEmps.length }, ...PAYROLL_BATCHES.map(b => ({ id: b.id, label: b.shortLabel, n: empCountByBatch[b.id] || 0 }))].map(opt => (
        <button key={opt.id} type="button" className={`fin-pill${batchFilter === opt.id ? ' is-active' : ''}`} onClick={() => setBatchFilter(opt.id)} title={`Lọc bảng theo ${opt.id === 'ALL' ? 'toàn bộ nhân viên' : payrollBatchLabel(opt.id)}`}>
          {opt.label} <span style={{ opacity: .7 }}>({opt.n})</span>
        </button>
      ))}
    </div>
  );
  const groups = useMemo(() => {
    const filtered = batchEmployees.filter(matchesFilter(q.trim()));
    return branchGroups(filtered, (e: any) => e.default_branch_id);
  }, [batchEmployees, q]);
  const inputTotals = useMemo(() => ({
    lcb: sumBy(inputRows, 'luong_cb'), pc: sumBy(inputRows, 'phu_cap'),
    ot: sumBy(inputRows, 'ot_extra'), bonus: sumBy(inputRows, 'bonus_extra'),
    ung: sumBy(inputRows, 'ung_luong'), kpi: sumBy(inputRows, 'tru_kpi'), dp: sumBy(inputRows, 'dong_phuc'),
  }), [inputRows]);
  // Đồng phục HR đã nhập cho đúng tháng đang chọn — hiển thị để Kế toán đối soát
  // với cột "Trừ ĐP" (tiền được backend tự ghi vào lương theo ngày nhận).
  const uniformRecords = useMemo(() => {
    return (batchEmployees || [])
      .map((e: any) => {
        const u = e?.uniform;
        if (!u) return null;
        const rd = String(u.received_date || '').slice(0, 10);
        if (!rd || rd.slice(0, 7) !== month) return null;
        const qty = Math.max(0, Math.floor(Number(u.quantity) || 0));
        if (!qty) return null;
        const unitPrice = Number(u.unit_price) || 150000;
        const sizes = u?.sizes
          ? [Number(u.sizes.L) > 0 ? `L: ${u.sizes.L}` : '', Number(u.sizes.XL) > 0 ? `XL: ${u.sizes.XL}` : ''].filter(Boolean).join(' · ')
          : '';
        return {
          employee_id: e.employee_id,
          name: e.full_name || e.employee_code || e.employee_id,
          code: e.employee_code || '',
          qty,
          sizes,
          unitPrice,
          amount: Number(u.amount) || qty * unitPrice,
          received_date: rd,
        };
      })
      .filter(Boolean) as any[];
  }, [batchEmployees, month]);
  // Bản đồ đồng phục theo NV để cột "Trừ ĐP" luôn hiện số tiền HR vừa nhập,
  // kể cả khi tab nhập tay chưa kịp nạp dòng của NV đó (realtime từ Hồ Sơ NV).
  const uniformByEmp = useMemo(() => {
    const m = new Map<string, any>();
    for (const r of uniformRecords) m.set(String(r.employee_id), r);
    return m;
  }, [uniformRecords]);
  /** Dòng nhập tay của NV; nếu chưa có thì trả bản "ảo" mang tiền đồng phục HR đã nhập. */
  const rowInput = useCallback((empId: string) => {
    const row = (inputs || []).find((i: any) => String(i.employee_id) === String(empId));
    if (row) return row;
    const u = uniformByEmp.get(String(empId));
    return u ? { employee_id: empId, dong_phuc: u.amount, note: '', __autoUniform: true } : {};
  }, [inputs, uniformByEmp]);
  // Tổng "Trừ ĐP" = tiền Kế toán nhập tay, cộng phần đồng phục HR đã nhập cho
  // NV chưa có dòng nhập tay trong tháng (không cộng trùng).
  const dpTotal = useMemo(() => {
    let total = 0;
    const seen = new Set<string>();
    for (const i of inputRows) {
      total += Number(i?.dong_phuc) || 0;
      seen.add(String(i?.employee_id));
    }
    for (const r of uniformRecords) {
      if (!seen.has(String(r.employee_id))) total += Number(r.amount) || 0;
    }
    return total;
  }, [inputRows, uniformRecords]);
  const totals = useMemo(() => ({ ...inputTotals, dp: dpTotal }), [inputTotals, dpTotal]);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <TabHead step={4} title="Tính lương — Công thức & Nhập tay" desc={`Lưu công thức kỳ, nhập liệu tay từng NV, rồi bấm TÍNH LƯƠNG để sinh kỳ + phiếu. Kỳ ${periodLabel(month)}.`}>
        <SearchBox value={q} onChange={setQ} />
        <button type="button" className="fin-btn fin-btn-dark fin-btn-sm" onClick={() => setManualFull(true)} title="Mở bảng nhập liệu tay toàn màn hình — nhiều chỗ, chữ lớn, dễ nhập">
          <Maximize2 size={13} /> Nhập tay toàn màn hình
        </button>
        <ColumnSettings tabKey="fin-calculate" defs={colDefs} value={colVis} onToggle={onToggleCol} onShowAll={() => onShowAllCols('fin-calculate')} saving={colVisSaving} />
      </TabHead>

      {/* Đồng phục HR đã nhập trong tháng — tiền tự trừ vào cột "Trừ ĐP" */}
      {uniformRecords.length > 0 && (
        <div className="fin-card" style={{ border: '1.5px solid #FDBA74', background: '#FFF7ED' }}>
          <CardHead
            title={`Đồng phục tháng ${periodLabel(month)}`}
            icon={<span style={{ fontSize: 14 }}>👕</span>}
            sub={`${uniformRecords.length} NV đã nhận đồng phục — tiền tự động trừ vào cột "Trừ ĐP" bên dưới (realtime từ Hồ Sơ Nhân Viên)`}
          />
          <div style={{ padding: '10px 14px', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {uniformRecords.map((r) => (
              <span key={r.employee_id} className="fin-chip-stat" style={{ borderColor: '#FED7AA', background: '#FFF', color: '#7C2D12' }}>
                <b>{r.name}</b>{r.code ? ` (${r.code})` : ''} • {r.qty} áo{r.sizes ? ` (${r.sizes})` : ''} × {fmt(r.unitPrice)} = <b style={{ color: '#B91C1C' }}>{fmt(r.amount)}</b> • {r.received_date.split('-').reverse().join('/')}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Tính lương theo 2 ĐỢT độc lập: Cửa hàng / Tổng hợp — chọn đợt nào trước cũng được */}
      <div className="fin-card" style={{ border: '1.5px solid var(--fin-brand-line)', background: 'linear-gradient(120deg, #fff 0%, #fdf2f7 100%)' }}>
        <CardHead
          title={`TÍNH LƯƠNG ${periodLabel(month).toUpperCase()} THEO 2 ĐỢT`}
          icon={<Calculator size={14} color="#E85D92" />}
          sub="Mỗi đợt chỉ tính nhân viên thuộc khối của đợt đó — đợt còn lại giữ nguyên số liệu. Chọn đợt nào tính trước cũng được."
        >
          <span className="fin-chip-stat">{allEmps.length} NV toàn công ty</span>
          {Array.isArray((workflow as any)?.missingBatches) && (workflow as any).missingBatches.length > 0 && (
            <span className="fin-chip-stat" style={{ borderColor: '#fcd34d', background: '#fffbeb', color: '#92400e' }}>
              ⚠ Còn {(workflow as any).missingBatches.length} đợt chưa tính
            </span>
          )}
          <button type="button" className="fin-btn fin-btn-dark fin-btn-sm" onClick={() => runCalculateBoth?.()} disabled={calcBusy} title="Tính lần lượt đợt Cửa hàng rồi đợt Tổng hợp">
            {calcBusy ? <Loader2 size={13} className="fin-spin" /> : <Calculator size={13} />} Tính cả 2 đợt
          </button>
        </CardHead>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 10, padding: '12px 16px' }}>
          {PAYROLL_BATCHES.map(b => {
            const run = runOfBatch(b.id);
            const prog = batchProgressOf(b.id);
            const st = run ? (RUN_STATUS_STYLE[String(run.status || 'DRAFT')] || RUN_STATUS_STYLE.DRAFT) : null;
            const empN = empCountByBatch[b.id] || 0;
            return (
              <div key={b.id} style={{ border: `1.5px solid ${b.color}40`, background: `linear-gradient(135deg, #fff 0%, ${b.bg} 100%)`, borderRadius: 12, padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 9 }}>
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 9 }}>
                  <span style={{ width: 30, height: 30, borderRadius: 9, background: b.color, color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 800, fontSize: 13, flex: '0 0 auto' }}>{b.order}</span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 800, fontSize: 13, color: 'var(--fin-ink)' }}>{b.label}</div>
                    <div style={{ fontSize: 10.5, color: 'var(--fin-muted)', lineHeight: 1.45 }}>{b.desc}</div>
                  </div>
                  {st ? (
                    <span className="fin-badge" style={{ color: st.fg, background: st.bg, borderColor: st.fg + '40' }}><span className="fin-badge-dot" />{st.label}</span>
                  ) : (
                    <span className="fin-badge" style={{ color: '#92400e', background: '#FEF3C7', borderColor: '#FCD34D66' }}><span className="fin-badge-dot" />Chưa tính</span>
                  )}
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <span className="fin-chip-stat">{empN} NV</span>
                  {run && <span className="fin-chip-stat">{prog?.slipCount ?? run.total_employees ?? 0} phiếu</span>}
                  {run && <span className="fin-chip-stat">Thực lãnh {formatVND(prog?.totalAmount ?? run.total_amount ?? 0)}</span>}
                  {run && <span className="fin-chip-stat">{fmtDateTime(run.created_at)}</span>}
                  {!run && prog?.required && <span className="fin-chip-stat" style={{ borderColor: '#fcd34d', background: '#fffbeb', color: '#92400e' }}>Cần tính đợt này</span>}
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  <button type="button" className="fin-btn fin-btn-primary fin-btn-sm" disabled={calcBusy || empN === 0} onClick={() => runCalculate(b.id)}
                    title={empN === 0 ? `Không có nhân viên thuộc ${b.label} — không cần tính đợt này` : `Mở hộp chọn: chỉ tính lại nhân viên được tick — NV không tick giữ nguyên phiếu + trạng thái`}>
                    {calcBusy ? <Loader2 size={13} className="fin-spin" /> : <Calculator size={13} />} {run ? 'Tính lại đợt này' : 'Tính đợt này'}
                  </button>
                  {run && <span className="fin-mono" style={{ fontSize: 10, color: 'var(--fin-muted)' }}>{run.run_id}</span>}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Công thức */}
      <div className="fin-card">
        <CardHead title={`Công thức kỳ ${periodLabel(month)}`} icon={<Settings2 size={14} color="#E85D92" />} sub="Dùng cho cả BẢNG TỔNG HỢP, TÍNH LƯƠNG và PHIẾU từng NV" />
        <div style={{ padding: '14px 16px', display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 210 }}>
            <span style={{ fontSize: 10, fontWeight: 800, color: 'var(--fin-muted)', letterSpacing: .6, textTransform: 'uppercase' }}>Đơn giá giờ THỬ VIỆC (đ)</span>
            <input type="number" className="fin-input" value={formula?.rateTV ?? ''} placeholder="VD: 21000" onChange={e => setFormula({ ...(formula || {}), rateTV: e.target.value })} />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 210 }}>
            <span style={{ fontSize: 10, fontWeight: 800, color: 'var(--fin-muted)', letterSpacing: .6, textTransform: 'uppercase' }}>Đơn giá giờ CHÍNH THỨC (đ)</span>
            <input type="number" className="fin-input" value={formula?.rateCT ?? ''} placeholder="VD: 25500" onChange={e => setFormula({ ...(formula || {}), rateCT: e.target.value })} />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 150 }}>
            <span style={{ fontSize: 10, fontWeight: 800, color: 'var(--fin-muted)', letterSpacing: .6, textTransform: 'uppercase' }}>Ngưỡng tăng ca 1 (giờ/ngày)</span>
            <input type="number" className="fin-input" value={formula?.otThreshold1 ?? 10} onChange={e => setFormula({ ...(formula || {}), otThreshold1: e.target.value })} />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 150 }}>
            <span style={{ fontSize: 10, fontWeight: 800, color: 'var(--fin-muted)', letterSpacing: .6, textTransform: 'uppercase' }}>Ngưỡng tăng ca 2 (giờ/ngày)</span>
            <input type="number" className="fin-input" value={formula?.otThreshold2 ?? 15} onChange={e => setFormula({ ...(formula || {}), otThreshold2: e.target.value })} />
          </label>
          <button type="button" className="fin-btn fin-btn-dark" onClick={saveFormula} disabled={inputsLoading}><Save size={14} /> Lưu công thức</button>
        </div>
      </div>

      {/* Nhập tay theo chi nhánh — bấm "Toàn màn hình" để nhập thoải mái hơn */}
      <div className={manualFull ? 'fin-card fin-manual-full' : 'fin-card'}
        {...(manualFull ? { role: 'dialog', 'aria-modal': true, 'aria-label': 'Nhập liệu tay theo kỳ — toàn màn hình' } : {})}>
        <CardHead title={manualFull ? `Nhập liệu tay — kỳ ${periodLabel(month)}` : 'Nhập liệu tay theo kỳ'} icon={<FileSpreadsheet size={14} color={manualFull ? '#fff' : '#E85D92'} />} sub={manualFull
          ? 'Toàn màn hình · Esc để thoát · Enter / ↑ ↓ chuyển dòng cùng cột · Ctrl+Enter lưu tất cả'
          : 'Nhóm theo chi nhánh — tự động lưu 0,8s sau khi ngừng gõ · Phụ cấp: nhập > 0 ghi đè cấu hình, trống/0 lấy cấu hình · Ghi chú chỉ lưu theo kỳ đang chọn'}
          >
          <button type="button" className={manualFull ? 'fin-btn fin-btn-ghost fin-btn-sm' : 'fin-btn fin-btn-primary fin-btn-sm'}
            onClick={() => setManualFull(v => !v)}
            title={manualFull ? 'Thoát toàn màn hình (Esc)' : 'Mở bảng nhập tay toàn màn hình — rộng hơn, chữ và ô nhập lớn hơn'}>
            {manualFull ? <Minimize2 size={13} /> : <Maximize2 size={13} />} {manualFull ? 'Thoát (Esc)' : 'Toàn màn hình'}
          </button>
          {inputsSaving
            ? <span className="fin-chip-stat" style={{ borderColor: '#fcd34d', background: '#fffbeb', color: '#92400e' }}><Loader2 size={11} className="fin-spin" style={{ verticalAlign: -1 }} /> Đang lưu {pendingCount} ô…</span>
            : inputsSavedAt
              ? <span className="fin-chip-stat" style={{ borderColor: '#86efac', background: '#f0fdf4', color: '#166534' }}>✓ Đã lưu lúc {inputsSavedAt.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span>
              : <span className="fin-chip-stat">Chưa có thay đổi</span>}
          <span className="fin-chip-stat">LCB {formatVND(inputTotals.lcb)}</span>
          <span className="fin-chip-stat" title="Tổng phụ cấp Kế toán nhập tay (> 0 ghi đè cấu hình)">Phụ cấp tay {formatVND(inputTotals.pc)}</span>
          <span className="fin-chip-stat">OT {formatVND(inputTotals.ot)}</span>
          <span className="fin-chip-stat">Bonus {formatVND(inputTotals.bonus)}</span>
          <span className="fin-chip-stat">Ứng {formatVND(inputTotals.ung)}</span>
        </CardHead>
        <div className="fin-manual-toolbar">
          <span style={{ fontSize: 10.5, fontWeight: 800, color: 'var(--fin-muted)', textTransform: 'uppercase', letterSpacing: .6 }}>Đợt:</span>
          {batchPills}
          {manualFull && <div style={{ marginLeft: 'auto', minWidth: 240, maxWidth: 320, flex: '1 1 240px' }}><SearchBox value={q} onChange={setQ} /></div>}
          {manualFull && (
            <span style={{ fontSize: 10.5, color: 'var(--fin-muted)' }}>
              {batchEmployees.length} NV · {groups.length} chi nhánh
            </span>
          )}
        </div>
        <div className="fin-table-wrap fin-manual-scroll" style={manualFull ? undefined : { maxHeight: '62vh' }}>
          <table className="fin-table fin-manual-table" style={{ minWidth: manualFull ? 1240 : 1180 }}>
            <thead>
              <tr>{show('stt') && <th className="ctr">STT</th>}{show('code') && <th>Mã NV</th>}{show('name') && <th>Họ tên</th>}{show('branch') && <th>Chi nhánh</th>}{show('luong_cb') && <th className="num">LCB</th>}{show('phu_cap') && <th className="num" title="Nhập tay > 0 sẽ ghi đè phụ cấp cấu hình; để trống/0 thì lấy cấu hình">Phụ cấp</th>}{show('ot_extra') && <th className="num">OT thêm</th>}{show('bonus_extra') && <th className="num">Bonus</th>}{show('ung_luong') && <th className="num">Ứng lương</th>}{show('tru_kpi') && <th className="num">Trừ KPI</th>}{show('dong_phuc') && <th className="num">Trừ ĐP</th>}{show('note') && <th className="fin-manual-notecol" style={{ minWidth: 300 }} title={`Ghi chú này chỉ thuộc kỳ ${periodLabel(month)} — sang tháng mới sẽ trống để nhập ghi chú mới`}>Ghi chú — chỉ lưu tháng này</th>}</tr>
            </thead>
            <tbody>
              {groups.map(g => {
                const gInps = g.rows.map((emp: any) => rowInput(emp.employee_id));
                const gSum = (k: string) => gInps.reduce((s: number, x: any) => s + (Number(x?.[k]) || 0), 0);
                return (
                <React.Fragment key={g.id}>
                  <BranchBandRow label={branchLabelOf(g.id)} count={g.rows.length} cols={manualColCount} totalText={`LCB ${formatVND(gSum('luong_cb'))} · PC tay ${formatVND(gSum('phu_cap'))} · OT ${formatVND(gSum('ot_extra'))} · Bonus ${formatVND(gSum('bonus_extra'))} · Ứng ${formatVND(gSum('ung_luong'))} · KPI ${formatVND(gSum('tru_kpi'))} · ĐP ${formatVND(gSum('dong_phuc'))}`} />
                  {g.rows.map((emp: any, idx: number) => {
                    const inp = rowInput(emp.employee_id);
                    const autoUniform = uniformByEmp.get(String(emp.employee_id));
                    // Gợi ý (placeholder) phụ cấp / LCB đang cấu hình — Kế toán nhập > 0 để ghi đè kỳ này.
                    const cfgAllowance = Math.max(0, Math.floor(Number(salaryConfigs?.[emp.employee_id]?.allowance) || 0));
                    const cfgBase = Math.max(0, Math.floor(Number(salaryConfigs?.[emp.employee_id]?.base_salary) || 0));
                    const cell = (field: string, width = '100%') => {
                      const manualOverride = field === 'phu_cap' && Number(inp.phu_cap) > 0;
                      // Dòng nhập tay cũ có thể lưu sẵn phu_cap = 0 (do auto-save một ô
                      // khác). 0 KHÔNG phải ghi đè — phải coi như trống để hiện gợi ý
                      // cấu hình, tránh việc ô hiện "0" khiến Kế toán tưởng phụ cấp
                      // bên tab Cấu hình lương không được áp dụng.
                      const zeroIsFallback = (field === 'phu_cap' || field === 'luong_cb') && !(Number(inp[field]) > 0);
                      // Ô trống hiển thị gợi ý mờ: LCB/phụ cấp lấy số cấu hình, còn lại "0".
                      const hint = field === 'phu_cap' && cfgAllowance > 0 ? cfgAllowance.toLocaleString('vi-VN')
                        : field === 'luong_cb' && cfgBase > 0 ? cfgBase.toLocaleString('vi-VN') : '0';
                      const tip = field === 'phu_cap' && cfgAllowance > 0 ? `Phụ cấp cấu hình: ${cfgAllowance.toLocaleString('vi-VN')}đ — nhập > 0 để ghi đè kỳ này, để trống dùng cấu hình`
                        : field === 'luong_cb' && cfgBase > 0 ? `LCB cấu hình: ${cfgBase.toLocaleString('vi-VN')}đ — nhập > 0 để ghi đè kỳ này, để trống dùng cấu hình`
                          : field === 'dong_phuc' && autoUniform && (inp as any).__autoUniform ? `Tự động từ Hồ Sơ NV: ${autoUniform.qty} áo${autoUniform.sizes ? ` (${autoUniform.sizes})` : ''} — gõ để sửa` : undefined;
                      return (
                        <input type="number" inputMode="numeric"
                          className={`fin-input fin-manual-cell${manualOverride ? ' is-manual' : ''}${zeroIsFallback && hint !== '0' ? ' is-config' : ''}`} style={{ width }}
                          data-mfield={field} data-memp={emp.employee_id}
                          value={zeroIsFallback ? '' : (inp[field] ?? '')}
                          placeholder={hint}
                          title={tip}
                          onKeyDown={(e) => {
                            if (e.key !== 'Enter' && e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
                            const root = (e.currentTarget as HTMLElement).closest('.fin-manual-scroll');
                            if (!root) return;
                            e.preventDefault();
                            const list = Array.from(root.querySelectorAll<HTMLInputElement>(`input[data-mfield="${field}"]`));
                            const i = list.indexOf(e.currentTarget as HTMLInputElement);
                            const next = list[i + (e.key === 'ArrowUp' ? -1 : 1)];
                            if (next) { next.focus(); next.select(); }
                          }}
                          onChange={v => upsertInput(emp.employee_id, field, v.target.value)} aria-label={field} />
                      );
                    };
                    const noteText = String(inp.note ?? '');
                    // Tự giãn chiều cao theo nội dung (~42 ký tự/dòng) để ghi chú dài
                    // không bị cắt giữa dòng và không sinh thanh cuộn nhỏ trong ô.
                    // Ô trống chỉ 1 dòng cho bảng gọn; có nội dung mới cao 2–6 dòng.
                    const noteRows = !noteText.trim() ? 1
                      : Math.min(6, Math.max(2, noteText.split('\n')
                        .reduce((n, line) => n + Math.max(1, Math.ceil(line.length / 42)), 0)));
                    return (
                      <tr key={emp.employee_id} className={idx % 2 ? 'fin-alt' : undefined}>
                        {show('stt') && <td className="ctr">{idx + 1}</td>}
                        {show('code') && <td className="ctr fin-mono">{emp.employee_code}</td>}
                        {show('name') && <td style={{ fontWeight: 700, whiteSpace: 'nowrap' }}>{emp.full_name}</td>}
                        {show('branch') && <td title={branchLabelOf(g.id)} style={{ fontSize: 10.5, color: 'var(--fin-muted)', whiteSpace: 'nowrap' }}>{g.id}</td>}
                        {show('luong_cb') && <td className="num">{cell('luong_cb')}</td>}
                        {show('phu_cap') && <td className="num">{cell('phu_cap')}</td>}
                        {show('ot_extra') && <td className="num">{cell('ot_extra')}</td>}
                        {show('bonus_extra') && <td className="num">{cell('bonus_extra')}</td>}
                        {show('ung_luong') && <td className="num">{cell('ung_luong')}</td>}
                        {show('tru_kpi') && <td className="num">{cell('tru_kpi')}</td>}
                        {show('dong_phuc') && <td className="num">{cell('dong_phuc')}</td>}
                        {show('note') && <td className="fin-manual-notecol">
                          <textarea className="fin-input fin-manual-note" rows={noteRows} value={inp.note ?? ''} onChange={v => upsertInput(emp.employee_id, 'note', v.target.value)} placeholder={`Ghi chú tháng ${periodLabel(month)}…`} title={noteText || undefined} aria-label="Ghi chú" />
                        </td>}
                      </tr>
                    );
                  })}
                  <tr className="fin-subtotal">
                    <td colSpan={manualLeadCount}>CỘNG {branchLabelOf(g.id).toUpperCase()} ({g.rows.length} NV)</td>
                    {show('luong_cb') && <td className="num fin-money">{formatVND(gSum('luong_cb'))}</td>}
                    {show('phu_cap') && <td className="num fin-money">{formatVND(gSum('phu_cap'))}</td>}
                    {show('ot_extra') && <td className="num fin-money">{formatVND(gSum('ot_extra'))}</td>}
                    {show('bonus_extra') && <td className="num fin-money">{formatVND(gSum('bonus_extra'))}</td>}
                    {show('ung_luong') && <td className="num fin-money">{formatVND(gSum('ung_luong'))}</td>}
                    {show('tru_kpi') && <td className="num fin-money">{formatVND(gSum('tru_kpi'))}</td>}
                    {show('dong_phuc') && <td className="num fin-money">{formatVND(gSum('dong_phuc'))}</td>}
                    {show('note') && <td />}
                  </tr>
                </React.Fragment>
                );
              })}
              {groups.length === 0 && <tr><td colSpan={manualColCount} className="fin-empty">{q ? 'Không tìm thấy nhân viên phù hợp.' : 'Chưa có nhân viên.'}</td></tr>}
              {batchEmployees.length > 0 && (
                <tr className="fin-grand">
                  <td colSpan={manualLeadCount}>
                    {batchFilter === 'ALL' ? 'TỔNG TOÀN CÔNG TY' : `TỔNG ĐỢT ${payrollBatchLabel(batchFilter).toUpperCase()}`} ({batchEmployees.length} NV)
                  </td>
                  {show('luong_cb') && <td className="num fin-money">{formatVND(inputTotals.lcb)}</td>}
                  {show('phu_cap') && <td className="num fin-money">{formatVND(inputTotals.pc)}</td>}
                  {show('ot_extra') && <td className="num fin-money">{formatVND(inputTotals.ot)}</td>}
                  {show('bonus_extra') && <td className="num fin-money">{formatVND(inputTotals.bonus)}</td>}
                  {show('ung_luong') && <td className="num fin-money">{formatVND(inputTotals.ung)}</td>}
                  {show('tru_kpi') && <td className="num fin-money">{formatVND(inputTotals.kpi)}</td>}
                  {show('dong_phuc') && <td className="num fin-money">{formatVND(totals.dp)}</td>}
                  {show('note') && <td />}
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <div className="fin-manual-foot" style={{ padding: '10px 16px', borderTop: '1px solid #f1f5f9', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 10.5, color: 'var(--fin-muted)' }}>
            Tự lưu 0,8s sau khi ngừng gõ · Sheets cập nhật gom 1 lượt sau 20s · Tổng trích: KPI <b className="fin-money">{formatVND(inputTotals.kpi)}</b> • Đồng phục <b className="fin-money">{formatVND(totals.dp)}</b>
            {manualFull && <span> · <b>Enter / ↑ ↓</b> chuyển dòng cùng cột · <b>Esc</b> thoát · <b>Ctrl+Enter</b> lưu tất cả</span>}
          </span>
          <button type="button" className="fin-btn fin-btn-dark fin-btn-sm" onClick={saveAllInputs} disabled={inputsLoading || pendingCount === 0 && !inputsSaving}><Save size={13} /> Lưu tất cả nhập tay{pendingCount > 0 ? ` (${pendingCount})` : ''}</button>
        </div>
      </div>

      {/* B4 xem trước realtime: công thức kỳ × chấm công thật × nhập tay — bấm dòng để xem từng bước */}
      <div className="fin-card" style={{ border: '1.5px solid #a7f3d0' }}>
        <CardHead title="B4 — Các bước tính lương xem trước (realtime)" icon={<Calculator size={14} color="#059669" />} sub={`Kỳ ${periodLabel(month)} • B1 giờ công/LCB • B2 Tổng cộng • B3 Tổng lương • B4 Thực lãnh. Bấm ▶ để xem từng bước.`}>
          <FinFullscreenButton />
          <ColumnSettings tabKey="fin-calculate" defs={colDefs} value={colVis} onToggle={onToggleCol} onShowAll={() => onShowAllCols('fin-calculate')} saving={colVisSaving} />
        </CardHead>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', padding: '10px 16px', borderBottom: '1px solid #f1f5f9', alignItems: 'center' }}>
          <span style={{ fontSize: 10.5, fontWeight: 800, color: 'var(--fin-muted)', textTransform: 'uppercase', letterSpacing: .6 }}>Đợt:</span>
          {batchPills}
          <span style={{ fontSize: 10.5, color: 'var(--fin-muted)' }}>Xem trước theo đúng đợt sẽ tính — số liệu thật từ chấm công + nhập tay.</span>
        </div>
        <div className="fin-table-wrap" style={{ maxHeight: '60vh' }}>
          <table className="fin-table" style={{ minWidth: 980 }}>
            <thead><tr>{show('name') && <th>Nhân viên</th>}{show('b1') && <th className="num">B1 Giờ/LCB</th>}{show('b2') && <th className="num">B2 Tổng cộng</th>}{show('b3') && <th className="num">B3 Tổng lương</th>}{show('b4') && <th className="num">B4 Thực lãnh</th>}</tr></thead>
            <tbody>
              {finSheetLoading ? (
                <tr><td colSpan={FIN_COL_HEADER_COUNT('fin-calculate', colDefs, cols)} className="fin-empty">Đang tải bảng chấm công…</td></tr>
              ) : (() => {
                const rows: any[] = (() => {
                  const list = ((finSheet?.rows || []) as any[]).filter((r: any) => employeeInBatch(r?.group, batchFilter === 'ALL' ? 'ALL' : batchFilter));
                  if (!list.length) return [];
                  const qv = q.trim().toLowerCase();
                  return qv ? list.filter((r: any) => String(r.fullName || '').toLowerCase().includes(qv) || String(r.employeeCode || '').toLowerCase().includes(qv)) : list;
                })();
                if (!rows.length) return <tr><td colSpan={FIN_COL_HEADER_COUNT('fin-calculate', colDefs, cols)} className="fin-empty">{finSheet ? 'Đợt này chưa có ca chấm công — xem trước hiện sau khi có chấm công. Vẫn bấm "Tính đợt này" được.' : 'Chưa tải được bảng công — bấm Tải lại ở tab Đối soát công, hoặc bấm "Tính đợt này" để tính trên server.'}</td></tr>;
                return rows.flatMap((r: any) => {
                  const inp = (inputs || []).find((i: any) => i.employee_id === r.employeeId) || {};
                  const num = (v: any) => Math.max(0, Math.floor(Number(v) || 0));
                  const isMonthly = r.payMode === 'MONTHLY';
                  const manualCb = inp.luong_cb !== undefined && inp.luong_cb !== null && String(inp.luong_cb).trim() !== '' && Number(inp.luong_cb) > 0;
                  const luongCB = isMonthly ? (manualCb ? num(inp.luong_cb) : num(r.monthlyBase ?? r.monthly_base)) : 0;
                  const manualAllowance = num(inp.phu_cap);
                  const allowance = manualAllowance > 0 ? manualAllowance : num(r.allowance);
                  const hourly = isMonthly ? 0 : num(r.standardPay);
                  const b1 = isMonthly ? luongCB + allowance : hourly + allowance;
                  const ot = num(inp.ot_extra), bonus = num(inp.bonus_extra) + num(r.bonus);
                  const b2 = b1 + ot + bonus;
                  const kpi = num(inp.tru_kpi), ded = num(r.deduction);
                  const b3 = b2 - kpi - ded;
                  const b4 = b3 - num(inp.ung_luong) - num(inp.dong_phuc);
                  const open = expandId === r.employeeId;
                  const main = (
                    <tr key={r.employeeId} style={{ cursor: 'pointer', backgroundColor: open ? '#f0fdf4' : undefined }} onClick={() => setExpandId(open ? null : r.employeeId)}>
                      {show('name') && <td style={{ fontWeight: 700 }}>{open ? '▼ ' : '▶ '}{r.fullName}<div style={{ fontSize: 10, color: 'var(--fin-muted)', fontWeight: 400 }}>{r.employeeCode} • {Number(r.hours || 0).toFixed(1)}h • TV {Number(r.tvHours || 0)}h / CT {Number(r.ctHours || 0)}h</div></td>}
                      {show('b1') && <td className="num">{fmt(b1)}</td>}{show('b2') && <td className="num" style={{ fontWeight: 700 }}>{fmt(b2)}</td>}{show('b3') && <td className="num" style={{ fontWeight: 700 }}>{fmt(b3)}</td>}{show('b4') && <td className="num fin-money" style={{ fontWeight: 800, color: 'var(--fin-green)' }}>{fmt(b4)}</td>}
                    </tr>
                  );
                  if (!open) return [main];
                  return [main, (
                    <tr key={`${r.employeeId}-x`} style={{ backgroundColor: '#f8fafc' }}>
                      <td colSpan={FIN_COL_HEADER_COUNT('fin-calculate', colDefs, cols)} style={{ padding: '8px 14px 14px 22px', fontSize: 12 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}><span><b style={{ color: '#059669' }}>B1.</b> {isMonthly ? `Lương tháng = LCB ${fmt(luongCB)} + phụ cấp ${fmt(allowance)}${manualAllowance > 0 ? ' (nhập tay)' : ' (cấu hình)'} (không tính ca/giờ)` : `Lương giờ = TV ${Number(r.tvHours || 0)}h × ${fmt(Number(r.tvHours || 0) > 0 && Number(r.tvPay || 0) > 0 ? Number(r.tvPay) / Number(r.tvHours) : (formula?.rateTV ?? 21000))} + CT ${Number(r.ctHours || 0)}h × ${fmt(Number(r.ctHours || 0) > 0 && Number(r.ctPay || 0) > 0 ? Number(r.ctPay) / Number(r.ctHours) : (Number(r.rate) || formula?.rateCT || 25500))}; + phụ cấp ${fmt(allowance)}${manualAllowance > 0 ? ' (nhập tay)' : ' (cấu hình)'}`}</span><strong>= {fmt(b1)}</strong></div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}><span><b style={{ color: '#059669' }}>B2.</b> TỔNG CỘNG = LCB/giờ {fmt(b1)} + OT thêm {fmt(ot)} + Bonus {fmt(bonus)}</span><strong>= {fmt(b2)}</strong></div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}><span><b style={{ color: '#059669' }}>B3.</b> TỔNG LƯƠNG = TỔNG CỘNG {fmt(b2)} − KPI {fmt(kpi)} − phạt trễ/vắng {fmt(ded)}</span><strong>= {fmt(b3)}</strong></div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}><span><b style={{ color: '#059669' }}>B4.</b> THỰC LÃNH = TỔNG LƯƠNG {fmt(b3)} − Ứng {fmt(num(inp.ung_luong))} − Đồng phục {fmt(num(inp.dong_phuc))}</span><strong style={{ color: '#059669' }}>= {fmt(b4)}</strong></div>
                        <div style={{ fontSize: 11, color: 'var(--fin-muted)', marginTop: 6 }}>Nhập tay lấy từ bảng Nhập liệu tay phía trên. LCB trống/0 với NV lương tháng tự lấy LCB cấu hình. Bấm TÍNH LƯƠNG NGAY để chốt kỳ + phiếu.</div>
                      </td>
                    </tr>
                  )];
                });
              })()}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

/* ============================================================================
   5 · PAYMENT — BẢNG LƯƠNG THÁNG (nhóm chi nhánh + subtotal)
   ============================================================================ */
function PayrollSheetTab({ month, slips, allEmployees, formatVND, stageBadge, cols, onToggleCol, onShowAllCols, colVis, colVisSaving, colDefs }: any) {
  const [q, setQ] = useState('');
  const show = cols?.show || (() => true);
  const groups = useMemo(() => {
    const filtered = (slips || []).filter(matchesFilter(q.trim()));
    return branchGroups(filtered, (s: any) => slipBranchId(s, allEmployees));
  }, [slips, allEmployees, q]);
  const grand = sumCalc(slips || []);
  const COLS = FIN_COL_HEADER_COUNT('fin-payroll-sheet', colDefs, cols);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <TabHead step={5} title="Payment — Bảng lương tháng" desc={`Bảng lương tổng hợp theo từng chi nhánh — kỳ ${periodLabel(month)}. Mỗi chi nhánh hiển thị TỪNG NHÂN VIÊN (STT, họ tên, mã, chi nhánh) với ĐỦ cột: Giờ công, Lương ca, Phụ cấp, LCB, OT, Bonus, TỔNG CỘNG, Trừ KPI/phạt, Ứng, Trừ ĐP, TỔNG LƯƠNG, THỰC LÃNH, Trạng thái. Mỗi chi nhánh có dòng CỘNG tổng tiền chi nhánh đó; cuối bảng là TỔNG TOÀN CÔNG TY.`}>
        <SearchBox value={q} onChange={setQ} />
        <ColumnSettings tabKey="fin-payroll-sheet" defs={colDefs} value={colVis} onToggle={onToggleCol} onShowAll={() => onShowAllCols('fin-payroll-sheet')} saving={colVisSaving} />
      </TabHead>
      <div className="fin-card">
        <CardHead title={`Kỳ ${periodLabel(month)} — Bảng lương theo chi nhánh (${slips.length} phiếu)`} icon={<FileText size={14} color="#E85D92" />} sub="Nhóm theo chi nhánh · mỗi chi nhánh 1 dòng CỘNG tổng tiền">
          <span className="fin-chip-stat">Tổng thực lãnh: {formatVND(grand.thuc)}</span>
          <FinFullscreenButton />
        </CardHead>
        <div className="fin-table-wrap">
          <table className="fin-table" style={{ minWidth: 1980 }}>
            <thead>
              <tr>{show('stt') && <th className="ctr">STT</th>}{show('full_name') && <th>Họ tên</th>}{show('employee_code') && <th>Mã NV</th>}{show('branch') && <th>Chi nhánh</th>}{show('gio') && <th className="num">Giờ công</th>}{show('banCa') && <th className="num">Lương ca</th>}{show('phuCap') && <th className="num">Phụ cấp</th>}{show('lcb') && <th className="num">LCB</th>}{show('ot') && <th className="num">OT thêm</th>}{show('bonus') && <th className="num">Bonus</th>}{show('tongCong') && <th className="num">TỔNG CỘNG</th>}{show('truKpiPhat') && <th className="num">Trừ KPI/phạt</th>}{show('ung') && <th className="num">Ứng lương</th>}{show('dongPhuc') && <th className="num">Trừ ĐP</th>}{show('tongLuong') && <th className="num">TỔNG LƯƠNG</th>}{show('thuc') && <th className="num">THỰC LÃNH</th>}{show('status') && <th>Trạng thái</th>}</tr>
            </thead>
            <tbody>
              {groups.map(g => {
                const gs = sumCalc(g.rows);
                return (
                  <React.Fragment key={g.id}>
                    <BranchBandRow label={branchLabelOf(g.id)} count={g.rows.length} cols={COLS} totalText={`THỰC LÃNH ${formatVND(gs.thuc)} · TỔNG CỘNG ${formatVND(gs.tongCong)} · ${r1(gs.gio).toFixed(1)} giờ`} />
                    {g.rows.map((s: any, idx: number) => {
                      const c = slipCalc(s);
                      const st = stageBadge(s.stage ?? s.status);
                      return (
                        <tr key={s.item_id}>
                          {show('stt') && <td className="ctr">{idx + 1}</td>}
                          {show('full_name') && <td style={{ fontWeight: 700 }}>{s.full_name}</td>}
                          {show('employee_code') && <td className="ctr fin-mono">{s.employee_code}</td>}
                          {show('branch') && <td>{branchLabelOf(slipBranchId(s, allEmployees))}</td>}
                          {show('gio') && <td className="num">{r1(c.gio).toFixed(1)}</td>}
                          {show('banCa') && <td className="num fin-money">{formatVND(c.banCa)}</td>}
                          {show('phuCap') && <td className="num fin-money">{formatVND(c.phuCap)}</td>}
                          {show('lcb') && <td className="num fin-money">{formatVND(c.lcb)}</td>}
                          {show('ot') && <td className="num fin-money">{formatVND(c.ot)}</td>}
                          {show('bonus') && <td className="num fin-money">{formatVND(c.bonus)}</td>}
                          {show('tongCong') && <td className="num fin-money" style={{ fontWeight: 700 }}>{formatVND(c.tongCong)}</td>}
                          {show('truKpiPhat') && <td className="num fin-money" style={{ color: 'var(--fin-red)' }}>{formatVND(c.truKpiPhat)}</td>}
                          {show('ung') && <td className="num fin-money" style={{ color: 'var(--fin-red)' }}>{formatVND(c.ung)}</td>}
                          {show('dongPhuc') && <td className="num fin-money" style={{ color: 'var(--fin-red)' }}>{formatVND(c.dongPhuc)}</td>}
                          {show('tongLuong') && <td className="num fin-money">{formatVND(c.tongLuong)}</td>}
                          {show('thuc') && <td className="num fin-money" style={{ fontWeight: 800, color: 'var(--fin-green)' }}>{formatVND(c.thuc)}</td>}
                          {show('status') && <td><span className="fin-badge" style={{ color: st.fg, background: st.bg, borderColor: st.border }}><span className="fin-badge-dot" />{st.label}</span></td>}
                        </tr>
                      );
                    })}
                    <tr className="fin-subtotal">
                      <td colSpan={Math.max(1, COLS - 14)}>CỘNG {branchLabelOf(g.id).toUpperCase()} ({g.rows.length} NV)</td>
                      {show('gio') && <td className="num">{r1(gs.gio).toFixed(1)}</td>}
                      {show('banCa') && <td className="num fin-money">{formatVND(gs.banCa)}</td>}
                      {show('phuCap') && <td className="num fin-money">{formatVND(gs.phuCap)}</td>}
                      {show('lcb') && <td className="num fin-money">{formatVND(gs.lcb)}</td>}
                      {show('ot') && <td className="num fin-money">{formatVND(gs.ot)}</td>}
                      {show('bonus') && <td className="num fin-money">{formatVND(gs.bonus)}</td>}
                      {show('tongCong') && <td className="num fin-money">{formatVND(gs.tongCong)}</td>}
                      {show('truKpiPhat') && <td className="num fin-money">{formatVND(gs.truKpiPhat)}</td>}
                      {show('ung') && <td className="num fin-money">{formatVND(gs.ung)}</td>}
                      {show('dongPhuc') && <td className="num fin-money">{formatVND(gs.dongPhuc)}</td>}
                      {show('tongLuong') && <td className="num fin-money">{formatVND(gs.tongLuong)}</td>}
                      {show('thuc') && <td className="num fin-money">{formatVND(gs.thuc)}</td>}
                      {show('status') && <td />}
                    </tr>
                  </React.Fragment>
                );
              })}
              {groups.length === 0 && <tr><td colSpan={COLS} className="fin-empty">{q ? 'Không tìm thấy phiếu phù hợp.' : 'Chưa có bảng lương tháng này — hãy TÍNH LƯƠNG ở tab 4.'}</td></tr>}
              {slips.length > 0 && (
                <tr className="fin-grand">
                  <td colSpan={Math.max(1, COLS - 14)}>TỔNG TOÀN CÔNG TY ({slips.length} phiếu)</td>
                  {show('gio') && <td className="num">{r1(grand.gio).toFixed(1)}</td>}
                  {show('banCa') && <td className="num fin-money">{formatVND(grand.banCa)}</td>}
                  {show('phuCap') && <td className="num fin-money">{formatVND(grand.phuCap)}</td>}
                  {show('lcb') && <td className="num fin-money">{formatVND(grand.lcb)}</td>}
                  {show('ot') && <td className="num fin-money">{formatVND(grand.ot)}</td>}
                  {show('bonus') && <td className="num fin-money">{formatVND(grand.bonus)}</td>}
                  {show('tongCong') && <td className="num fin-money">{formatVND(grand.tongCong)}</td>}
                  {show('truKpiPhat') && <td className="num fin-money">{formatVND(grand.truKpiPhat)}</td>}
                  {show('ung') && <td className="num fin-money">{formatVND(grand.ung)}</td>}
                  {show('dongPhuc') && <td className="num fin-money">{formatVND(grand.dongPhuc)}</td>}
                  {show('tongLuong') && <td className="num fin-money">{formatVND(grand.tongLuong)}</td>}
                  {show('thuc') && <td className="num fin-money">{formatVND(grand.thuc)}</td>}
                  {show('status') && <td />}
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {slips.length > 0 && (
          <div style={{ padding: '10px 16px', borderTop: '1px solid #f1f5f9', display: 'flex', justifyContent: 'flex-end' }}>
            <span className="fin-chip-stat" style={{ fontSize: 11 }}>TỔNG THỰC LÃNH TOÀN CÔNG TY: {formatVND(grand.thuc)}</span>
          </div>
        )}
      </div>
    </div>
  );
}

/* ============================================================================
   6 · KỲ LƯƠNG — PHÂN THEO CHI NHÁNH + VÒNG ĐỜI KỲ
   ============================================================================ */
const RUN_STATUS_STYLE: Record<string, { bg: string; fg: string; label: string }> = {
  DRAFT: { bg: '#F1F5F9', fg: '#475569', label: 'Nháp' },
  RECONCILED: { bg: '#EFF6FF', fg: '#1D4ED8', label: 'Đã đối soát' },
  APPROVED: { bg: '#F5F3FF', fg: '#7C3AED', label: 'Đã duyệt' },
  PUBLISHED: { bg: '#ECFDF5', fg: '#047857', label: 'Đã phát hành' },
  PAID: { bg: '#DCFCE7', fg: '#166534', label: 'ĐÃ THANH TOÁN' },
  CONFIRMED: { bg: '#FEF9C3', fg: '#854D0E', label: 'Đã xác nhận' },
};

const PERIOD_SLIP_FILTERS = [
  { key: 'ALL', label: 'Tất cả' },
  { key: 'DRAFT', label: 'Nháp' },
  { key: 'PUBLISHED', label: 'Đã gửi NV' },
  { key: 'CONFIRMED', label: 'NV đã ký' },
  { key: 'PAID', label: 'Đã chi trả' },
];

function PayrollPeriodsTab({ month, runs, runsLoading, loadRuns, slips, allEmployees, formatVND, runCalculate, runCalculateBoth, calcBusy, payRunAction, onNavigateTab, inputs = [], loadInputs, loadSlips, showToast, financeEditable = false, workflow, currentUser, cols, onToggleCol, onShowAllCols, colVis, colVisSaving, colDefs }: any) {
  const [q, setQ] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editVals, setEditVals] = useState<any>({});
  const [editSaving, setEditSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const show = cols?.show || (() => true);
  const monthRuns = useMemo(() => (Array.isArray(runs) ? runs : []).filter((r: any) => r.period === month).sort((a: any, b: any) => payrollRunTimestamp(b) - payrollRunTimestamp(a)), [runs, month]);
  const latest = monthRuns[0] || null;
  const allSlips = useMemo(() => Array.isArray(slips) ? slips : [], [slips]);
  const grand = sumCalc(allSlips);
  // Số học xuất phiếu: phiếu chỉ được xuất khi đủ KT lập + GĐ duyệt; NV ký xong mới CK được.
  const readiness = useMemo(() => ({
    needKtSign: allSlips.filter((s: any) => !s.sign_lap).length,
    needGdSign: allSlips.filter((s: any) => s.sign_lap && !s.sign_giamdoc).length,
    readyToSend: allSlips.filter((s: any) => s.sign_lap && s.sign_giamdoc && String(s.status || '') === 'DRAFT').length,
    waitingNvSign: allSlips.filter((s: any) => String(s.status || '') === 'PUBLISHED').length,
    waitingPayment: allSlips.filter((s: any) => String(s.status || '') === 'CONFIRMED').length,
    paid: allSlips.filter((s: any) => String(s.status || '') === 'PAID').length,
  }), [allSlips]);
  const filteredSlips = useMemo(() => {
    let rows = [...allSlips];
    if (statusFilter !== 'ALL') rows = rows.filter((s: any) => String(s?.status || '').toUpperCase() === statusFilter);
    const kw = q.trim().toLowerCase();
    if (kw) rows = rows.filter((s: any) => [s?.full_name, s?.fullName, s?.employee_code, s?.employeeCode, slipBranchId(s, allEmployees), branchLabelOf(slipBranchId(s, allEmployees))].some(v => String(v || '').toLowerCase().includes(kw)));
    rows.sort((a: any, b: any) => String(b?.updated_at || b?.created_at || '').localeCompare(String(a?.updated_at || a?.created_at || '')) || String(a?.full_name || '').localeCompare(String(b?.full_name || '')));
    return rows;
  }, [allSlips, statusFilter, q, allEmployees]);
  const branchGroupsFiltered = useMemo(() => branchGroups(filteredSlips, (s: any) => slipBranchId(s, allEmployees)), [filteredSlips, allEmployees]);
  // Tổng số cột đang hiển thị + số cột nhóm trái (STT/Họ tên/Mã/Chi nhánh) để
  // dòng CỘNG/TỔNG vẫn thẳng hàng khi Kế toán ẩn bớt cột.
  const periodColCount = FIN_COL_HEADER_COUNT('fin-payroll-periods', colDefs, cols);
  const leftColCount = ['stt', 'full_name', 'employee_code', 'branch'].filter(k => show(k)).length;
  const RUN_STAGES = ['DRAFT', 'RECONCILED', 'APPROVED', 'PUBLISHED', 'PAID'];
  const RUN_STAGE_LABEL: Record<string, string> = { DRAFT: 'Nháp', RECONCILED: 'Đối soát', APPROVED: 'Duyệt', PUBLISHED: 'Đã phát hành', PAID: 'Chi trả' };
  // --- Tiến độ 2 ĐỢT (Cửa hàng / Tổng hợp): mỗi đợt có kỳ lương + trạng thái duyệt riêng.
  const wfBatches = useMemo(() => (Array.isArray((workflow as any)?.batches) ? (workflow as any).batches : []), [workflow]);
  const latestRunOfBatch = (bid: string) => {
    const list = monthRuns.filter((r: any) => { const b = batchOfRun(r); return b === bid || b === 'ALL' || !b; });
    return list.sort((a: any, b: any) => payrollRunTimestamp(b) - payrollRunTimestamp(a))[0] || null;
  };
  const batchInfo = PAYROLL_BATCHES.map(b => {
    const info = wfBatches.find((x: any) => String(x?.id) === b.id) || null;
    // Ưu tiên run mà workflow báo cho đợt này; workflow nói CHƯA tính thì không
    // mượn kỳ của đợt khác (tránh 2 thẻ cùng hiện 1 kỳ gây nhầm khi đối soát).
    let run: any = info?.run_id ? monthRuns.find((r: any) => String(r.run_id) === String(info.run_id)) || null : null;
    if (!run && (!info || info.calculated)) run = latestRunOfBatch(b.id);
    const status = String(info?.status || run?.status || '').toUpperCase();
    // Kỳ cũ tính gộp toàn công ty (không gắn đợt) — dùng chung cho cả 2 đợt.
    const runBatch = run ? batchOfRun(run) : null;
    const shared = !!run && (!runBatch || runBatch === 'ALL');
    // Người TÍNH kỳ này (created_by) — không được tự duyệt (SoD, backend cũng chặn).
    const createdBy = String((info as any)?.createdBy || (run as any)?.created_by || '');
    const createdByName = String((info as any)?.createdByName || '');
    const isSelf = !!createdBy && createdBy === String(currentUser?.id || '');
    return { def: b, info, run, status, shared, createdBy, createdByName, isSelf };
  });
  // Kỳ gộp cũ có thể xuất hiện ở cả 2 đợt → chỉ thao tác 1 lần/kỳ.
  const pendingReconcile = batchInfo.filter((x, i, arr) => x.run && x.status === 'DRAFT' && arr.findIndex(y => y.run?.run_id === x.run.run_id) === i);
  const pendingApprove = batchInfo.filter((x, i, arr) => x.run && x.status === 'RECONCILED' && !x.isSelf && arr.findIndex(y => y.run?.run_id === x.run.run_id) === i);
  const allApproved = batchInfo.length > 0 && batchInfo.every(x => ['APPROVED', 'PUBLISHED', 'PAID'].includes(x.status));
  const empCountOfBatch = (bid: string) => (allEmployees || []).filter((e: any) => employeeInBatch(e?.group, bid)).length;

  /** Chỉnh sửa trực tiếp trên nhân viên (nhập tay: LCB/OT/Bonus/Ứng/KPI/ĐP). */
  const startEdit = (s: any) => {
    if (!financeEditable) {
      showToast?.('ADMIN chỉ duyệt phiếu lương kỳ — chỉ tài khoản Kế toán (FINANCE) được sửa số liệu.');
      return;
    }
    const st = String(s?.status || '').toUpperCase();
    if (['CONFIRMED', 'PAID'].includes(st)) {
      showToast?.('Phiếu đã khóa (NV đã ký/đã chuyển khoản) — hãy dùng nút "Quay về bước trước" ở màn hình khóa để hoàn về DRAFT trước khi sửa!');
      return;
    }
    const inp: any = (inputs || []).find((i: any) => String(i?.employee_id) === String(s?.employee_id)) || {};
    setEditingId(String(s?.item_id || s?.employee_id));
    setEditVals({
      luong_cb: s.luong_cb ?? inp.luong_cb ?? '',
      // Giữ phụ cấp nhập tay khi sửa trực tiếp (không gửi 0 làm mất số Kế toán đã nhập).
      phu_cap: inp.phu_cap ?? '',
      ot_extra: s.ot_extra ?? inp.ot_extra ?? '',
      bonus_extra: s.bonus ?? inp.bonus_extra ?? '',
      ung_luong: s.ung_luong ?? inp.ung_luong ?? '',
      tru_kpi: s.tru_kpi ?? inp.tru_kpi ?? '',
      dong_phuc: s.dong_phuc ?? inp.dong_phuc ?? '',
      note: inp.note ?? s.input_note ?? '',
    });
  };
  const saveEdit = async (s: any) => {
    if (!String(editVals.note || '').trim() && !Number(editVals.luong_cb) && !Number(editVals.phu_cap) && !Number(editVals.ot_extra) && !Number(editVals.bonus_extra) && !Number(editVals.ung_luong) && !Number(editVals.tru_kpi) && !Number(editVals.dong_phuc)) {
      if (!window.confirm('Bạn đang lưu toàn 0/trống cho NV này — hệ thống sẽ tính theo mặc định. Tiếp tục?')) return;
    }
    setEditSaving(true);
    try {
      await apiRequest(`/payroll/inputs/${encodeURIComponent(month)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          employeeId: s.employee_id, employee_id: s.employee_id, period: month,
          luong_cb: Math.max(0, Math.floor(Number(editVals.luong_cb) || 0)),
          phu_cap: Math.max(0, Math.floor(Number(editVals.phu_cap) || 0)),
          ot_extra: Math.max(0, Math.floor(Number(editVals.ot_extra) || 0)),
          bonus_extra: Math.max(0, Math.floor(Number(editVals.bonus_extra) || 0)),
          ung_luong: Math.max(0, Math.floor(Number(editVals.ung_luong) || 0)),
          tru_kpi: Math.max(0, Math.floor(Number(editVals.tru_kpi) || 0)),
          dong_phuc: Math.max(0, Math.floor(Number(editVals.dong_phuc) || 0)),
          note: String(editVals.note || '').slice(0, 1000),
        }),
      });
      setEditingId(null);
      try { loadInputs?.(); } catch { /* noop */ }
      showToast?.('Đã lưu chỉnh sửa trực tiếp — bấm "Cập nhật dữ liệu" để tính lại kỳ/phiếu theo số mới!');
    } catch (e: any) {
      showToast?.(e?.message || 'Lưu chỉnh sửa thất bại');
    } finally {
      setEditSaving(false);
    }
  };
  /** Cập nhật dữ liệu: tải lại inputs/phiếu/kỳ/workflow realtime (không tính lại). */
  const refreshData = async () => {
    setRefreshing(true);
    try {
      await loadInputs?.();
      await loadSlips?.();
      await loadRuns?.();
      showToast?.('Đã cập nhật dữ liệu mới nhất từ server (realtime)!');
    } catch (e: any) {
      showToast?.(e?.message || 'Cập nhật dữ liệu thất bại');
    } finally {
      setRefreshing(false);
    }
  };
  /** Đối soát / Phê duyệt TẤT CẢ đợt đang cần (mỗi đợt vẫn xác nhận riêng). */
  const runAllBatchAction = async (action: 'reconcile' | 'approve') => {
    const targets = action === 'reconcile' ? pendingReconcile : pendingApprove;
    if (!targets.length) {
      showToast?.(action === 'reconcile' ? 'Không có đợt nào đang ở trạng thái Nháp cần đối soát.' : 'Không có đợt nào đã đối soát cần phê duyệt.');
      return;
    }
    for (const t of targets) {
      try { await payRunAction(t.run.run_id, action); } catch { /* payRunAction đã báo lỗi */ }
    }
  };
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <TabHead step={6} title={financeEditable ? 'Kỳ lương — DRAFT → PAID' : 'Duyệt phiếu lương kỳ'} desc={financeEditable ? `Vòng đời kỳ lương ${periodLabel(month)}: Tính → Đối soát → Duyệt → từng phiếu gửi NV → NV ký → chi trả. Bảng dưới Nhóm theo CHI NHÁNH, mỗi NV 1 dòng với ĐỦ cột tiền + dòng CỘNG tổng tiền chi nhánh. Kế toán có thể SỬA TRỰC TIẾP từng NV (LCB/OT/Bonus/Ứng/KPI/ĐP) ngay trên bảng, rồi bấm CẬP NHẬT DỮ LIỆU để tải lại / TÍNH LẠI KỲ để áp số mới.` : `Kế toán xuất phiếu lương kỳ ${periodLabel(month)} → ADMIN rà soát số liệu và duyệt kỳ. Chỉ xem và duyệt, không sửa số liệu của Kế toán.`}>
        <button type="button" className="fin-btn fin-btn-ghost fin-btn-sm" onClick={loadRuns}><RefreshCw size={13} /> Tải lại</button>
        <ColumnSettings tabKey="fin-payroll-periods" defs={colDefs} value={colVis} onToggle={onToggleCol} onShowAll={() => onShowAllCols('fin-payroll-periods')} saving={colVisSaving} />
        <button type="button" className="fin-btn fin-btn-dark fin-btn-sm" onClick={refreshData} disabled={refreshing} title="Tải lại dữ liệu mới nhất từ server (inputs, phiếu, kỳ, workflow) — realtime">
          {refreshing ? <Loader2 size={13} className="fin-spin" /> : <RefreshCw size={13} />} Cập nhật dữ liệu
        </button>
        {financeEditable && (
          <button type="button" className="fin-btn fin-btn-primary fin-btn-sm" onClick={() => runCalculateBoth?.()} disabled={calcBusy} title="Tính lần lượt cả 2 đợt (Cửa hàng → Tổng hợp); mỗi đợt chỉ tính nhân viên thuộc khối đó">
            {calcBusy ? <Loader2 size={13} className="fin-spin" /> : <Calculator size={13} />} Tính cả 2 đợt
          </button>
        )}
      </TabHead>

      {/* Tiến độ 2 ĐỢT tính lương — mỗi đợt 1 kỳ riêng, chọn đợt nào trước cũng được */}
      <div className="fin-card">
        <CardHead
          title="Tiến độ 2 đợt tính lương"
          icon={<CalendarRange size={14} color="#E85D92" />}
          sub={`Kỳ ${periodLabel(month)} — Cửa hàng và Tổng hợp có kỳ lương + trạng thái duyệt riêng. Đợt nào tính/duyệt trước cũng được.`}
        >
          <span className="fin-chip-stat">{allSlips.length} phiếu tổng</span>
          <span className="fin-chip-stat">THỰC LÃNH {formatVND(grand.thuc)}</span>
          {allApproved && <span className="fin-chip-stat" style={{ borderColor: '#86efac', background: '#f0fdf4', color: '#166534' }}>✓ Cả 2 đợt đã duyệt</span>}
        </CardHead>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '12px 16px' }}>
          {batchInfo.map(({ def, info, run, status, shared, createdBy, createdByName, isSelf }) => {
            const st = RUN_STATUS_STYLE[status] || null;
            const stageIdx = RUN_STAGES.indexOf(status);
            const empN = info?.employeeCount || empCountOfBatch(def.id);
            const slipN = info?.slipCount || (run ? (run.total_employees ?? 0) : 0);
            const amount = info?.totalAmount || run?.total_amount || 0;
            const canRec = !!run && status === 'DRAFT';
            const canApp = !!run && status === 'RECONCILED' && !isSelf;
            const canSign = ['APPROVED', 'PUBLISHED', 'PAID'].includes(status);
            return (
              <div key={def.id} style={{ border: `1.5px solid ${def.color}40`, background: `linear-gradient(135deg, #fff 0%, ${def.bg} 100%)`, borderRadius: 12, padding: '11px 13px', display: 'flex', flexDirection: 'column', gap: 9 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                  <span style={{ width: 28, height: 28, borderRadius: 8, background: def.color, color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 800, fontSize: 12, flex: '0 0 auto' }}>{def.order}</span>
                  <div style={{ flex: 1, minWidth: 180 }}>
                    <div style={{ fontWeight: 800, fontSize: 12.5, color: 'var(--fin-ink)' }}>
                      {def.label}
                      <span className="fin-mono" style={{ marginLeft: 8, fontSize: 10, fontWeight: 500, color: 'var(--fin-muted)' }}>{run ? `${run.run_id}${shared ? ' · kỳ gộp cũ' : ''}` : '— chưa tính —'}</span>
                    </div>
                    <div style={{ fontSize: 10.5, color: 'var(--fin-muted)' }}>
                      {empN} NV • {slipN} phiếu • Thực lãnh {formatVND(amount)}
                      {run ? ` • tạo ${fmtDateTime(run.created_at)}` : ''}
                      {run ? ` • người tính: ${createdByName || createdBy || '—'}${isSelf ? ' (bạn)' : ''}` : ''}
                    </div>
                  </div>
                  {st
                    ? <span className="fin-badge" style={{ color: st.fg, background: st.bg, borderColor: st.fg + '40' }}><span className="fin-badge-dot" />{st.label}</span>
                    : <span className="fin-badge" style={{ color: '#92400e', background: '#FEF3C7', borderColor: '#FCD34D66' }}><span className="fin-badge-dot" />Chưa tính</span>}
                  {financeEditable && (
                    <button type="button" className="fin-btn fin-btn-primary fin-btn-sm" disabled={calcBusy || empN === 0}
                      onClick={() => runCalculate(def.id)} title={`Mở hộp chọn: chỉ tính lại NV được tick — NV không tick giữ nguyên phiếu + trạng thái`}>
                      {calcBusy ? <Loader2 size={12} className="fin-spin" /> : <Calculator size={12} />} {run ? 'Tính lại đợt này' : 'Tính đợt này'}
                    </button>
                  )}
                  <button type="button" className="fin-btn fin-btn-primary fin-btn-sm" disabled={!canRec}
                    title={canRec ? `${def.label}: DRAFT → RECONCILED` : (run ? `Đợt đang ở ${status}` : 'Đợt chưa tính lương')}
                    onClick={() => payRunAction(run.run_id, 'reconcile')}>Đối soát</button>
                  <button type="button" className="fin-btn fin-btn-primary fin-btn-sm" disabled={!canApp}
                    title={isSelf ? 'Bạn là người TÍNH kỳ này — không được tự duyệt (cần Giám đốc/người khác duyệt)' : (canApp ? `${def.label}: RECONCILED → APPROVED` : 'Chỉ duyệt được khi đợt đã Đối soát')}
                    onClick={() => payRunAction(run.run_id, 'approve')}>Phê duyệt</button>
                  {financeEditable && canSign && <button type="button" className="fin-btn fin-btn-ghost fin-btn-sm" onClick={() => onNavigateTab?.('fin-payslips')}><Send size={11} /> Ký & gửi NV</button>}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 0, flexWrap: 'wrap' }}>
                  {RUN_STAGES.map((s, i) => {
                    const done = stageIdx >= 0 && i <= stageIdx;
                    const cur = stageIdx === i;
                    const sst = RUN_STATUS_STYLE[s] || RUN_STATUS_STYLE.DRAFT;
                    return (
                      <span key={s} style={{ display: 'inline-flex', alignItems: 'center' }}>
                        <span style={{ padding: '3px 9px', borderRadius: 999, fontSize: 10, fontWeight: 800, background: done ? sst.bg : '#F8FAFC', color: done ? sst.fg : '#9CA3AF', border: `1px solid ${done ? sst.fg + '40' : '#E5E7EB'}`, boxShadow: cur ? '0 0 0 2px rgba(16,185,129,0.15)' : undefined }}>
                          {done ? '✓ ' : ''}{RUN_STAGE_LABEL[s]}
                        </span>
                        {i < RUN_STAGES.length - 1 && <span style={{ width: 14, height: 2, background: stageIdx > i ? '#10B981' : '#E5E7EB', display: 'inline-block' }} />}
                      </span>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', padding: '0 16px 14px', alignItems: 'center' }}>
          <button type="button" className="fin-btn fin-btn-dark fin-btn-sm" disabled={!pendingReconcile.length} onClick={() => runAllBatchAction('reconcile')} title="Đối soát mọi đợt đang ở trạng thái Nháp">
            Đối soát tất cả ({pendingReconcile.length})
          </button>
          <button type="button" className="fin-btn fin-btn-dark fin-btn-sm" disabled={!pendingApprove.length} onClick={() => runAllBatchAction('approve')} title="Phê duyệt mọi đợt đã đối soát">
            Phê duyệt tất cả ({pendingApprove.length})
          </button>
          {financeEditable && latest && <button type="button" className="fin-btn fin-btn-amber fin-btn-sm" onClick={() => window.dispatchEvent(new CustomEvent('ubm:rollback-kyluong', { detail: { period: month } }))}>↩ Quay về bước trước</button>}
          <span style={{ fontSize: 10.5, color: 'var(--fin-muted)' }}>Quy trình mỗi đợt: DRAFT → <b>Đối soát</b> → RECONCILED → <b>Phê duyệt</b> → APPROVED → tab Phiếu lương (KT ký → GĐ duyệt → NV ký → chuyển khoản).</span>
        </div>
      </div>

      {/* Rà soát chuẩn bị xuất phiếu */}
      <div className="fin-card">
        <CardHead title="Rà soát chuẩn bị xuất phiếu lương" icon={<ShieldCheck size={14} color="#047857" />} sub="Đếm realtime từ trạng thái từng phiếu — không ước lượng">
          <span className="fin-chip-stat">{allSlips.length} phiếu</span>
          <span className="fin-chip-stat">{readiness.paid} đã chi trả</span>
        </CardHead>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 8, padding: '12px 16px' }}>
          {[
            { label: 'Chờ KT ký lập', value: readiness.needKtSign, hint: 'Tab 7: “Kế toán ký lập”' },
            { label: 'Chờ GĐ duyệt', value: readiness.needGdSign, hint: 'Cổng Giám đốc duyệt' },
            { label: 'Sẵn sàng gửi NV', value: readiness.readyToSend, hint: 'Tab 7: “Gửi NV ký”' },
            { label: 'Chờ NV ký', value: readiness.waitingNvSign, hint: 'NV ký trong Cổng NV' },
            { label: 'Chờ chuyển khoản', value: readiness.waitingPayment, hint: 'Tab 8: quét QR & CK' },
            { label: 'Đã chi trả', value: readiness.paid, hint: 'Khóa + PDF lên Drive' },
          ].map((c: any) => (
            <div key={c.label} className="fin-kpi" style={{ padding: 10 }}>
              <div style={{ minWidth: 0 }}>
                <div className="fin-kpi-label">{c.label}</div>
                <div className="fin-kpi-value" style={{ fontSize: 20 }}>{c.value}</div>
                <div className="fin-kpi-sub">{c.hint}</div>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Danh sách PHIẾU LƯƠNG từng nhân viên — nhóm theo chi nhánh, đủ cột, sửa trực tiếp */}
      <div className="fin-card">
        <CardHead title={`Danh sách phiếu lương — ${periodLabel(month)} (${filteredSlips.length}/${allSlips.length} phiếu)`} icon={<Receipt size={14} color="#E85D92" />} sub="Nhóm theo chi nhánh · mỗi NV 1 dòng với ĐỦ cột · mỗi chi nhánh 1 dòng CỘNG tổng tiền · bấm ✏️ để sửa trực tiếp (LCB/OT/Bonus/Ứng/KPI/ĐP) · bấm “Cột hiển thị” để ẩn/hiện cột (lưu theo tài khoản, đồng bộ realtime)">
          <SearchBox value={q} onChange={setQ} />
          <FinFullscreenButton />
          <ColumnSettings tabKey="fin-payroll-periods" defs={colDefs} value={colVis} onToggle={onToggleCol} onShowAll={() => onShowAllCols('fin-payroll-periods')} saving={colVisSaving} />
          <span className="fin-chip-stat">{r1(grand.gio).toFixed(1)} giờ</span>
          <span className="fin-chip-stat">THỰC LÃNH {formatVND(grand.thuc)}</span>
        </CardHead>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', padding: '10px 16px', borderBottom: '1px solid #f1f5f9' }}>
          {PERIOD_SLIP_FILTERS.map(f => (
            <button key={f.key} type="button" className={`fin-pill${statusFilter === f.key ? ' is-active' : ''}`} onClick={() => setStatusFilter(f.key)}>
              {f.label} <span style={{ opacity: .7 }}>({f.key === 'ALL' ? allSlips.length : allSlips.filter((s: any) => String(s?.status || '').toUpperCase() === f.key).length})</span>
            </button>
          ))}
        </div>
        {runsLoading && allSlips.length === 0 ? (
          <div className="fin-empty">Đang tải kỳ lương…</div>
        ) : allSlips.length === 0 ? (
          <div className="fin-empty">
            <Inbox size={28} style={{ margin: '0 auto 8px', color: '#cbd5e1' }} />
            <div style={{ fontWeight: 800, color: 'var(--fin-ink)', marginBottom: 4 }}>Chưa có phiếu lương cho {periodLabel(month)}</div>
            {financeEditable ? (
              <>
                <div style={{ marginBottom: 12 }}>Bấm “Tính cả 2 đợt” ở góc phải trên — hệ thống tính lần lượt Cửa hàng và Tổng hợp. Có thể tính riêng từng đợt ở thẻ phía trên.</div>
                <button type="button" className="fin-btn fin-btn-primary" onClick={() => runCalculateBoth?.()} disabled={calcBusy}>{calcBusy ? <Loader2 size={15} className="fin-spin" /> : <Calculator size={15} />} TÍNH CẢ 2 ĐỢT</button>
              </>
            ) : (
              <div style={{ marginBottom: 12 }}>Kế toán chưa xuất phiếu lương cho kỳ này. Khi Kế toán xuất phiếu, danh sách sẽ tự hiện ra để ADMIN duyệt.</div>
            )}
          </div>
        ) : (
          <div className="fin-table-wrap">
            <table className="fin-table" style={{ minWidth: Math.max(760, periodColCount * 130) }}>
              <thead>
                <tr>{show('stt') && <th className="ctr">STT</th>}{show('full_name') && <th>Họ tên</th>}{show('employee_code') && <th>Mã NV</th>}{show('branch') && <th>Chi nhánh</th>}{show('gio') && <th className="num">Giờ công</th>}{show('banCa') && <th className="num">Lương ca</th>}{show('phuCap') && <th className="num">Phụ cấp</th>}{show('lcb') && <th className="num">LCB</th>}{show('ot') && <th className="num">OT thêm</th>}{show('bonus') && <th className="num">Bonus</th>}{show('tongCong') && <th className="num">TỔNG CỘNG</th>}{show('truKpiPhat') && <th className="num">Trừ KPI/phạt</th>}{show('ung') && <th className="num">Ứng lương</th>}{show('dongPhuc') && <th className="num">Trừ ĐP</th>}{show('tongLuong') && <th className="num">TỔNG LƯƠNG</th>}{show('thuc') && <th className="num">THỰC LÃNH</th>}{show('status') && <th>Trạng thái phiếu</th>}{show('edit') && <th className="ctr">Sửa trực tiếp</th>}</tr>
              </thead>
              <tbody>
                {branchGroupsFiltered.map(g => {
                  const gs = sumCalc(g.rows);
                  const colCount = periodColCount;
                  return (
                    <React.Fragment key={g.id}>
                      <BranchBandRow label={branchLabelOf(g.id)} count={g.rows.length} cols={colCount} totalText={`THỰC LÃNH ${formatVND(gs.thuc)} · TỔNG CỘNG ${formatVND(gs.tongCong)} · ${r1(gs.gio).toFixed(1)} giờ`} />
                      {g.rows.map((s: any, idx: number) => {
                        const st = String(s?.status || 'DRAFT').toUpperCase();
                        const colors: Record<string, { bg: string; fg: string }> = { DRAFT: { bg: '#F1F5F9', fg: '#475569' }, PUBLISHED: { bg: '#ECFDF5', fg: '#047857' }, CONFIRMED: { bg: '#FEF3C7', fg: '#92400E' }, PAID: { bg: '#DCFCE7', fg: '#166534' }, COMPLAINED: { bg: '#FEF2F2', fg: '#991B1B' } };
                        const c = colors[st] || colors.DRAFT;
                        const calc = slipCalc(s);
                        const rowKey = String(s?.item_id || s?.employee_id);
                        const isEditing = editingId === rowKey;
                        const lockedEdit = ['CONFIRMED', 'PAID'].includes(st);
                        const numCell = (field: string) => (
                          <input type="number" className="fin-input" style={{ width: '100%', minWidth: 74, padding: '4px 6px', fontSize: 11.5 }}
                            value={editVals[field] ?? ''} onChange={e => setEditVals((p: any) => ({ ...p, [field]: e.target.value }))} aria-label={field} />
                        );
                        return (
                          <tr key={s?.item_id || `${s?.employee_id}-${s?.period}`} style={isEditing ? { backgroundColor: '#FFFBEB' } : undefined}>
                            {show('stt') && <td className="ctr">{idx + 1}</td>}
                            {show('full_name') && <td style={{ fontWeight: 700 }}>{s?.full_name || s?.fullName || '—'}</td>}
                            {show('employee_code') && <td className="ctr fin-mono">{s?.employee_code || s?.employeeCode || '—'}</td>}
                            {show('branch') && <td>{branchLabelOf(slipBranchId(s, allEmployees))}</td>}
                            {show('gio') && <td className="num">{r1(calc.gio).toFixed(1)}</td>}
                            {show('banCa') && <td className="num fin-money">{formatVND(calc.banCa)}</td>}
                            {show('phuCap') && <td className="num fin-money">{formatVND(calc.phuCap)}</td>}
                            {show('lcb') && <td className="num">{isEditing ? numCell('luong_cb') : <span className="fin-money">{formatVND(calc.lcb)}</span>}</td>}
                            {show('ot') && <td className="num">{isEditing ? numCell('ot_extra') : <span className="fin-money">{formatVND(calc.ot)}</span>}</td>}
                            {show('bonus') && <td className="num">{isEditing ? numCell('bonus_extra') : <span className="fin-money">{formatVND(calc.bonus)}</span>}</td>}
                            {show('tongCong') && <td className="num fin-money" style={{ fontWeight: 700 }}>{formatVND(calc.tongCong)}</td>}
                            {show('truKpiPhat') && <td className="num">{isEditing ? numCell('tru_kpi') : <span className="fin-money" style={{ color: 'var(--fin-red)' }}>{formatVND(calc.truKpiPhat)}</span>}</td>}
                            {show('ung') && <td className="num">{isEditing ? numCell('ung_luong') : <span className="fin-money" style={{ color: 'var(--fin-red)' }}>{formatVND(calc.ung)}</span>}</td>}
                            {show('dongPhuc') && <td className="num">{isEditing ? numCell('dong_phuc') : <span className="fin-money" style={{ color: 'var(--fin-red)' }}>{formatVND(calc.dongPhuc)}</span>}</td>}
                            {show('tongLuong') && <td className="num fin-money">{formatVND(calc.tongLuong)}</td>}
                            {show('thuc') && <td className="num fin-money" style={{ fontWeight: 800, color: 'var(--fin-green)' }}>{formatVND(calc.thuc)}</td>}
                            {show('status') && <td>
                              <span className="fin-badge" style={{ color: c.fg, background: c.bg, borderColor: c.fg + '40' }}><span className="fin-badge-dot" />{st}</span>
                              <div style={{ display: 'flex', gap: 4, marginTop: 4, flexWrap: 'wrap' }}>
                                <span className={`fin-sign${s?.sign_lap ? ' ok' : ' pending'}`}>{s?.sign_lap ? '✓ KT' : 'KT?'}</span>
                                <span className={`fin-sign${s?.sign_giamdoc ? ' ok' : ' pending'}`}>{s?.sign_giamdoc ? '✓ GĐ' : 'GĐ?'}</span>
                                <span className={`fin-sign${s?.sign_nhanvien ? ' ok-green' : ' pending'}`}>{s?.sign_nhanvien ? '✓ NV' : 'NV?'}</span>
                              </div>
                            </td>}
                            {show('edit') && <td className="ctr">
                              {isEditing ? (
                                <div style={{ display: 'flex', gap: 4, justifyContent: 'center' }}>
                                  <button type="button" className="fin-btn fin-btn-primary fin-btn-sm" disabled={editSaving} onClick={() => saveEdit(s)}>{editSaving ? 'Đang lưu…' : <Save size={12} />}</button>
                                  <button type="button" className="fin-btn fin-btn-ghost fin-btn-sm" disabled={editSaving} onClick={() => setEditingId(null)}>Hủy</button>
                                </div>
                              ) : (
                                <button type="button" className="fin-btn fin-btn-ghost fin-btn-sm" disabled={lockedEdit}
                                  title={lockedEdit ? `Phiếu ${st} đã khóa — hãy quay về bước trước để hoàn DRAFT trước khi sửa` : 'Sửa trực tiếp: LCB, OT, Bonus, Trừ KPI, Ứng, Trừ ĐP'}
                                  onClick={() => startEdit(s)}>
                                  ✏️ Sửa
                                </button>
                              )}
                            </td>}
                          </tr>
                        );
                      })}
                      <tr className="fin-subtotal">
                        <td colSpan={Math.max(1, leftColCount)}>CỘNG {branchLabelOf(g.id).toUpperCase()} ({g.rows.length} NV)</td>
                        {show('gio') && <td className="num">{r1(gs.gio).toFixed(1)}</td>}
                        {show('banCa') && <td className="num fin-money">{formatVND(gs.banCa)}</td>}
                        {show('phuCap') && <td className="num fin-money">{formatVND(gs.phuCap)}</td>}
                        {show('lcb') && <td className="num fin-money">{formatVND(gs.lcb)}</td>}
                        {show('ot') && <td className="num fin-money">{formatVND(gs.ot)}</td>}
                        {show('bonus') && <td className="num fin-money">{formatVND(gs.bonus)}</td>}
                        {show('tongCong') && <td className="num fin-money">{formatVND(gs.tongCong)}</td>}
                        {show('truKpiPhat') && <td className="num fin-money">{formatVND(gs.truKpiPhat)}</td>}
                        {show('ung') && <td className="num fin-money">{formatVND(gs.ung)}</td>}
                        {show('dongPhuc') && <td className="num fin-money">{formatVND(gs.dongPhuc)}</td>}
                        {show('tongLuong') && <td className="num fin-money">{formatVND(gs.tongLuong)}</td>}
                        {show('thuc') && <td className="num fin-money">{formatVND(gs.thuc)}</td>}
                        {show('status') && <td />}
                        {show('edit') && <td />}
                      </tr>
                    </React.Fragment>
                  );
                })}
                {filteredSlips.length === 0 && <tr><td colSpan={FIN_COL_HEADER_COUNT('fin-payroll-periods', colDefs, cols)} className="fin-empty">{q || statusFilter !== 'ALL' ? 'Không có phiếu phù hợp bộ lọc.' : 'Chưa có phiếu lương kỳ này.'}</td></tr>}
                {allSlips.length > 0 && (
                  <tr className="fin-grand">
                    <td colSpan={Math.max(1, leftColCount)}>TỔNG TOÀN CÔNG TY ({allSlips.length} phiếu)</td>
                    {show('gio') && <td className="num">{r1(grand.gio).toFixed(1)}</td>}
                    {show('banCa') && <td className="num fin-money">{formatVND(grand.banCa)}</td>}
                    {show('phuCap') && <td className="num fin-money">{formatVND(grand.phuCap)}</td>}
                    {show('lcb') && <td className="num fin-money">{formatVND(grand.lcb)}</td>}
                    {show('ot') && <td className="num fin-money">{formatVND(grand.ot)}</td>}
                    {show('bonus') && <td className="num fin-money">{formatVND(grand.bonus)}</td>}
                    {show('tongCong') && <td className="num fin-money">{formatVND(grand.tongCong)}</td>}
                    {show('truKpiPhat') && <td className="num fin-money">{formatVND(grand.truKpiPhat)}</td>}
                    {show('ung') && <td className="num fin-money">{formatVND(grand.ung)}</td>}
                    {show('dongPhuc') && <td className="num fin-money">{formatVND(grand.dongPhuc)}</td>}
                    {show('tongLuong') && <td className="num fin-money">{formatVND(grand.tongLuong)}</td>}
                    {show('thuc') && <td className="num fin-money">{formatVND(grand.thuc)}</td>}
                    {show('status') && <td />}
                    {show('edit') && <td />}
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Các kỳ trong tháng (metadata) */}
      <div className="fin-card">
        <CardHead title="Các kỳ lương trong tháng" icon={<Building2 size={14} color="#E85D92" />} sub="Mỗi lần TÍNH LƯƠNG 1 ĐỢT tạo một kỳ mới cho đợt đó — kỳ cũ vẫn giữ nguyên để đối chiếu">
          <FinFullscreenButton />
        </CardHead>
        <div className="fin-table-wrap" style={{ maxHeight: 'none' }}>
          <table className="fin-table">
            <thead>
              <tr><th>Kỳ</th><th>Đợt</th><th>Phạm vi</th><th>Trạng thái</th><th className="num">NV</th><th className="num">Giờ</th><th className="num">Tổng tiền</th><th>Tạo lúc</th></tr>
            </thead>
            <tbody>
              {monthRuns.map((r: any) => {
                const st = RUN_STATUS_STYLE[String(r.status || 'DRAFT')] || RUN_STATUS_STYLE.DRAFT;
                const bid = batchOfRun(r);
                const bdef = PAYROLL_BATCHES.find(b => b.id === bid);
                return (
                  <tr key={r.run_id}>
                    <td className="fin-mono" style={{ fontWeight: 700 }}>{r.run_id}</td>
                    <td>
                      <span className="fin-badge" style={{ color: bdef?.color || '#475569', background: bdef?.bg || '#F1F5F9', borderColor: (bdef?.color || '#475569') + '40' }}>
                        <span className="fin-badge-dot" />{bid ? payrollBatchShortLabel(bid) : 'Gộp (cũ)'}
                      </span>
                    </td>
                    <td>{String(r.branch_scope || 'ALL') === 'ALL' ? 'Toàn hệ thống' : branchLabelOf(r.branch_scope)}</td>
                    <td><span className="fin-badge" style={{ color: st.fg, background: st.bg, borderColor: st.fg + '40' }}><span className="fin-badge-dot" />{st.label}</span></td>
                    <td className="num">{r.total_employees ?? 0}</td>
                    <td className="num">{Number(r.total_hours ?? 0).toFixed(1)}</td>
                    <td className="num fin-money" style={{ fontWeight: 800 }}>{formatVND(r.total_amount)}</td>
                    <td style={{ color: 'var(--fin-muted)', fontSize: 11 }}>{fmtDateTime(r.created_at)}</td>
                  </tr>
                );
              })}
              {monthRuns.length === 0 && <tr><td colSpan={8} className="fin-empty">Chưa có kỳ — danh sách phiếu từng nhân viên ở trên sẽ hiện sau khi tính lương.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

/* ============================================================================
   7 · PHIẾU LƯƠNG — KT ký → GĐ ký → KT gửi NV → NV ký → KT chuyển khoản
   ============================================================================ */
const STAGE_FILTERS = [
  { key: 'ALL', label: 'Tất cả' },
  { key: 'DRAFT', label: 'Chờ KT ký' },
  { key: 'CHO_GD_DUYET', label: 'Chờ GĐ duyệt' },
  { key: 'CHO_GUI_NV', label: 'Chờ KT gửi NV' },
  { key: 'CHO_NV_KY', label: 'Chờ NV ký' },
  { key: 'BI_KHIEU_NAI', label: '⚠️ Khiếu nại' },
  { key: 'CHO_CHUYEN_KHOAN', label: 'Chờ chuyển khoản' },
  { key: 'PAID', label: 'Đã chuyển khoản' },
];

function PayslipsTab({ month, slips, slipsLoading, allEmployees, formatVND, loadSlips, stageBadge, slipQrUrl, fastSignLap, fastSignLapAll, fastSignLapBranch, publishBranch, publishSlip, returnSlip, returnSlipAll, returnSlipBranch, markPaidSlip, syncSlipDrive, downloadSlipPdf, previewSlipPdf, exportAllSlipPdfs, exportingAllSlips, downloadSlipsExcel, exportSlipsExcelDrive, exportingSlipsExcel, exportingSlipsExcelDrive, driveConfigured, cols, onToggleCol, onShowAllCols, colVis, colVisSaving, colDefs }: any) {
  const [stageFilter, setStageFilter] = useState('ALL');
  const [q, setQ] = useState('');
  const show = cols?.show || (() => true);
  const stageOf = (s: any) => String(s?.stage || payslipStage(s) || 'DRAFT');
  const counts = useMemo(() => {
    const m: Record<string, number> = { ALL: slips.length };
    for (const s of slips) { const k = stageOf(s); m[k] = (m[k] || 0) + 1; }
    return m;
  }, [slips]);
  const groups = useMemo(() => {
    let filtered = (slips || []).filter(matchesFilter(q.trim()));
    if (stageFilter !== 'ALL') filtered = filtered.filter((s: any) => stageOf(s) === stageFilter);
    return branchGroups(filtered, (s: any) => slipBranchId(s, allEmployees));
  }, [slips, allEmployees, q, stageFilter]);
  const confirmedCount = slips.filter((s: any) => String(s?.status) === 'CONFIRMED' || s?.sign_nhanvien).length;
  const paidCount = slips.filter((s: any) => String(s?.status) === 'PAID').length;
  const returnableCount = slips.filter((s: any) => ['PUBLISHED', 'COMPLAINED'].includes(String(s?.status || '').toUpperCase())).length;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <TabHead step={7} title="Phiếu lương — KT ký → GĐ → NV ký / khiếu nại" desc="Luồng ký 3 bên theo đúng thứ tự: Kế toán lập & ký → Giám đốc ký duyệt → Kế toán gửi NV → Nhân viên ký (xác nhận đúng → phiếu trả về KT + PDF lên Drive 04) → Kế toán bấm ĐÃ CHUYỂN KHOẢN (phiếu khóa vĩnh viễn). NV khiếu nại → phiếu trả về KT kiểm tra lại (COMPLAINED).">
        <button
          type="button"
          className="fin-btn fin-btn-ghost fin-btn-sm"
          onClick={() => exportAllSlipPdfs?.()}
          disabled={exportingAllSlips || slips.length === 0}
          title={slips.length === 0
            ? 'Chưa có phiếu lương kỳ này để xuất.'
            : `Tải 1 file ZIP gồm ${slips.length} phiếu lương PDF của kỳ ${month} (mỗi nhân viên 1 phiếu, kèm chữ ký hiện có).`}
        >
          {exportingAllSlips ? <Loader2 size={13} className="fin-spin" /> : <FileDown size={13} />}
          {exportingAllSlips ? 'Đang xuất…' : `Xuất tất cả (${slips.length})`}
        </button>
        <button
          type="button"
          className="fin-btn fin-btn-ghost fin-btn-sm"
          onClick={() => downloadSlipsExcel?.()}
          disabled={exportingSlipsExcel || slips.length === 0}
          title={slips.length === 0
            ? 'Chưa có phiếu lương kỳ này để xuất.'
            : `Tải file Excel danh sách ${slips.length} phiếu lương của kỳ ${month} (nhóm theo chi nhánh, đủ cột tiền & chữ ký).`}
        >
          {exportingSlipsExcel ? <Loader2 size={13} className="fin-spin" /> : <FileSpreadsheet size={13} />}
          {exportingSlipsExcel ? 'Đang xuất…' : 'Xuất Excel'}
        </button>
        <button
          type="button"
          className="fin-btn fin-btn-primary fin-btn-sm"
          onClick={() => exportSlipsExcelDrive?.()}
          disabled={exportingSlipsExcelDrive || slips.length === 0 || !driveConfigured}
          title={!driveConfigured
            ? 'Google Drive chưa được cấu hình trên máy chủ.'
            : slips.length === 0
              ? 'Chưa có phiếu lương kỳ này để xuất.'
              : `Xuất Excel ${slips.length} phiếu lương và đồng bộ vào thư mục Google Drive đã cấu hình.`}
        >
          {exportingSlipsExcelDrive ? <Loader2 size={13} className="fin-spin" /> : <Upload size={13} />}
          {exportingSlipsExcelDrive ? 'Đang đồng bộ…' : 'Excel → Drive'}
        </button>
        <button type="button" className="fin-btn fin-btn-primary fin-btn-sm" onClick={() => fastSignLapAll?.()} title="Ký lập bằng chữ ký mẫu cho mọi phiếu DRAFT chưa có chữ ký Kế toán. Giám đốc sẽ thấy phiếu ngay sau khi Kế toán ký.">
          <PenTool size={13} /> Ký lập hàng loạt (KT)
        </button>
        <button
          type="button"
          className="fin-btn fin-btn-amber fin-btn-sm"
          onClick={() => returnSlipAll?.()}
          disabled={returnableCount === 0}
          title={returnableCount === 0
            ? 'Không có phiếu nào đã gửi NV / đang khiếu nại để thu hồi (phiếu đã ký hoặc đã chuyển khoản bị khóa).'
            : `Thu hồi ${returnableCount} phiếu đã gửi NV / đang khiếu nại về DRAFT để kiểm tra và gửi lại.`}
        >
          <RefreshCw size={13} /> Thu hồi hàng loạt ({returnableCount})
        </button>
      </TabHead>

      <div className="fin-kpi-grid">
        <Kpi icon={<Receipt size={18} />} label="Tổng phiếu" value={String(slips.length)} sub={`Kỳ ${periodLabel(month)}`} />
        <Kpi icon={<PenTool size={18} />} tone="amber" label="Chờ GĐ duyệt" value={String(counts['CHO_GD_DUYET'] || 0)} sub="KT đã ký lập" />
        <Kpi icon={<Send size={18} />} tone="violet" label="Chờ NV ký" value={String(counts['CHO_NV_KY'] || 0)} sub="Đã gửi nhân viên" />
        <Kpi icon={<AlertCircle size={18} />} tone="red" label="Khiếu nại" value={String(counts['BI_KHIEU_NAI'] || 0)} sub="Chờ KT kiểm tra lại" />
        <Kpi icon={<CreditCard size={18} />} tone="amber" label="Chờ chuyển khoản" value={String(confirmedCount)} sub="NV đã ký — hiện QR" />
        <Kpi icon={<CheckCircle size={18} />} tone="green" label="Đã chuyển khoản" value={String(paidCount)} sub="Phiếu khóa + PDF Drive 04" />
      </div>

      <div className="fin-card">
        <CardHead title={`Danh sách phiếu lương — ${periodLabel(month)} (${slips.length}/${slips.length} phiếu)`} icon={<Receipt size={14} color="#E85D92" />} sub="Nhóm theo chi nhánh · mỗi NV 1 dòng với ĐỦ cột tiền · mỗi chi nhánh 1 dòng CỘNG tổng tiền">
          <SearchBox value={q} onChange={setQ} />
          <ColumnSettings tabKey="fin-payslips" defs={colDefs} value={colVis} onToggle={onToggleCol} onShowAll={() => onShowAllCols('fin-payslips')} saving={colVisSaving} />
          <button type="button" className="fin-btn fin-btn-ghost fin-btn-sm" onClick={loadSlips} disabled={slipsLoading}>{slipsLoading ? <Loader2 size={13} className="fin-spin" /> : <RefreshCw size={13} />} Tải lại</button>
          <FinFullscreenButton />
        </CardHead>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', padding: '10px 16px', borderBottom: '1px solid #f1f5f9' }}>
          {STAGE_FILTERS.map(f => (
            <button key={f.key} type="button" className={`fin-pill${stageFilter === f.key ? ' is-active' : ''}`} onClick={() => setStageFilter(f.key)}>
              {f.label} <span style={{ opacity: .7 }}>({counts[f.key] || 0})</span>
            </button>
          ))}
        </div>
        {slipsLoading && <div className="fin-empty">Đang tải phiếu lương…</div>}
        {!slipsLoading && (
          <div className="fin-table-wrap">
            <table className="fin-table" style={{ minWidth: 2150 }}>
              <thead>
                <tr>{show('stt') && <th className="ctr">STT</th>}{show('full_name') && <th>Họ tên</th>}{show('employee_code') && <th>Mã NV</th>}{show('branch') && <th>Chi nhánh</th>}{show('gio') && <th className="num">Giờ công</th>}{show('banCa') && <th className="num">Lương ca</th>}{show('phuCap') && <th className="num">Phụ cấp</th>}{show('lcb') && <th className="num">LCB</th>}{show('ot') && <th className="num">OT thêm</th>}{show('bonus') && <th className="num">Bonus</th>}{show('tongCong') && <th className="num">TỔNG CỘNG</th>}{show('truKpiPhat') && <th className="num">Trừ KPI/phạt</th>}{show('ung') && <th className="num">Ứng lương</th>}{show('dongPhuc') && <th className="num">Trừ ĐP</th>}{show('tongLuong') && <th className="num">TỔNG LƯƠNG</th>}{show('thuc') && <th className="num">THỰC LÃNH</th>}{show('sign') && <th>Trạng thái / Chữ ký</th>}{show('action') && <th>Thao tác</th>}</tr>
              </thead>
              <tbody>
                {groups.map(g => {
                  const gs = sumCalc(g.rows);
                  const COLS = FIN_COL_HEADER_COUNT('fin-payslips', colDefs, cols);
                  const branchPendingSign = (g.rows || []).filter((r: any) => String(r.status || '').toUpperCase() === 'DRAFT' && !r.sign_lap).length;
                  const branchReadySend = (g.rows || []).filter((r: any) => r.sign_lap && r.sign_giamdoc && String(r.status || '') === 'DRAFT').length;
                  const branchReturnable = (g.rows || []).filter((r: any) => ['PUBLISHED', 'COMPLAINED'].includes(String(r.status || '').toUpperCase())).length;
                  return (
                    <React.Fragment key={g.id}>
                      <BranchBandRow label={branchLabelOf(g.id)} count={g.rows.length} cols={COLS} totalText={`THỰC LÃNH ${formatVND(gs.thuc)} · TỔNG CỘNG ${formatVND(gs.tongCong)} · ${r1(gs.gio).toFixed(1)} giờ`}>
                        {branchPendingSign > 0 && fastSignLapBranch && (
                          <button type="button" className="fin-btn fin-btn-primary fin-btn-sm" onClick={() => fastSignLapBranch(g.id, branchLabelOf(g.id), branchPendingSign)} title={`Ký lập bằng chữ ký mẫu cho ${branchPendingSign} phiếu chi nhánh này`}>
                            <PenTool size={12} /> Ký lập hàng loạt CN ({branchPendingSign})
                          </button>
                        )}
                        {branchReadySend > 0 && publishBranch && (
                          <>
                            <button type="button" className="fin-btn fin-btn-primary fin-btn-sm" onClick={() => publishBranch(g.id, branchLabelOf(g.id))} title={`Gửi hàng loạt ${branchReadySend} phiếu đủ 2 chữ ký của chi nhánh này đến nhân viên`}>
                              <Send size={12} /> Gửi NV hàng loạt CN ({branchReadySend})
                            </button>
                            <span style={{ fontSize: 9.5, color: '#047857', fontWeight: 700 }}>✓ {branchReadySend} phiếu đủ 2 ký</span>
                          </>
                        )}
                        {branchReturnable > 0 && returnSlipBranch && (
                          <button type="button" className="fin-btn fin-btn-amber fin-btn-sm" onClick={() => returnSlipBranch(g.id, branchLabelOf(g.id))} title={`Thu hồi ${branchReturnable} phiếu đã gửi NV / đang khiếu nại của chi nhánh này về DRAFT`}>
                            <RefreshCw size={12} /> Thu hồi hàng loạt CN ({branchReturnable})
                          </button>
                        )}
                      </BranchBandRow>
                      {g.rows.map((s: any, idx: number) => {
                        const st = stageBadge(s.stage ?? s.status);
                        const c = slipCalc(s);
                        const thuc = c.thuc;
                        const hasLap = !!s.sign_lap;
                        const hasGd = !!s.sign_giamdoc;
                        const hasNv = !!s.sign_nhanvien;
                        const isPaid = String(s.status) === 'PAID';
                        const isConfirmed = String(s.status) === 'CONFIRMED';
                        const isPublished = String(s.status) === 'PUBLISHED';
                        const bkQ = bankOfSlip(s, allEmployees);
                        const qrUrl = slipQrUrl({ ...s, thuc_lanh: thuc, bank_name: bkQ.bank_name || s.bank_name, bank_account: bkQ.bank_account || s.bank_account, bank_holder: bkQ.bank_holder || s.bank_holder });
                        return (
                          <tr key={s.item_id}>
                            {show('stt') && <td className="ctr">{idx + 1}</td>}
                            {show('full_name') && <td style={{ fontWeight: 700 }}>{s.full_name}</td>}
                            {show('employee_code') && <td className="ctr fin-mono">{s.employee_code}</td>}
                            {show('branch') && <td>{branchLabelOf(slipBranchId(s, allEmployees))}</td>}
                            {show('gio') && <td className="num">{r1(c.gio).toFixed(1)}</td>}
                            {show('banCa') && <td className="num fin-money">{formatVND(c.banCa)}</td>}
                            {show('phuCap') && <td className="num fin-money">{formatVND(c.phuCap)}</td>}
                            {show('lcb') && <td className="num fin-money">{formatVND(c.lcb)}</td>}
                            {show('ot') && <td className="num fin-money">{formatVND(c.ot)}</td>}
                            {show('bonus') && <td className="num fin-money">{formatVND(c.bonus)}</td>}
                            {show('tongCong') && <td className="num fin-money" style={{ fontWeight: 700 }}>{formatVND(c.tongCong)}</td>}
                            {show('truKpiPhat') && <td className="num fin-money" style={{ color: 'var(--fin-red)' }}>{formatVND(c.truKpiPhat)}</td>}
                            {show('ung') && <td className="num fin-money" style={{ color: 'var(--fin-red)' }}>{formatVND(c.ung)}</td>}
                            {show('dongPhuc') && <td className="num fin-money" style={{ color: 'var(--fin-red)' }}>{formatVND(c.dongPhuc)}</td>}
                            {show('tongLuong') && <td className="num fin-money">{formatVND(c.tongLuong)}</td>}
                            {show('thuc') && <td className="num fin-money" style={{ fontWeight: 800, color: 'var(--fin-green)' }}>{formatVND(thuc)}</td>}
                            {show('sign') && <td>
                              <span className="fin-badge" style={{ color: st.fg, background: st.bg, borderColor: st.border, marginBottom: 5 }}><span className="fin-badge-dot" />{st.label}</span>
                              <div style={{ display: 'flex', gap: 4, marginTop: 5, flexWrap: 'wrap' }}>
                                <span className={`fin-sign ${hasLap ? 'ok' : 'pending'}`}>{hasLap ? '✓ KT lập' : 'KT?'}</span>
                                <span className={`fin-sign ${hasGd ? 'ok' : 'pending'}`}>{hasGd ? '✓ GĐ duyệt' : 'GĐ?'}</span>
                                <span className={`fin-sign ${hasNv ? 'ok-green' : 'pending'}`}>{hasNv ? '✓ NV ký' : 'NV?'}</span>
                              </div>
                              {String(s.status) === 'COMPLAINED' && (s.complaint_reason || s.complaint_detail) && (
                                <div style={{ marginTop: 6, fontSize: 10, lineHeight: 1.45, background: '#FEF2F2', border: '1px solid #FCA5A5', borderRadius: 6, padding: '6px 8px', color: '#991B1B' }}>
                                  <b>⚠️ NV khiếu nại{s.complaint_at ? ` lúc ${fmtDateTime(s.complaint_at)}` : ''}:</b>
                                  <div><b>{s.complaint_reason || '—'}</b>{s.complaint_detail ? ` — ${s.complaint_detail}` : ''}</div>
                                </div>
                              )}
                              {s.drive_pdf_id && <div style={{ marginTop: 4, fontSize: 9.5, color: 'var(--fin-muted)' }}>✓ PDF Drive 04 ({s.drive_synced_at ? fmtDateTime(s.drive_synced_at) : ''})</div>}
                              {s.drive_sync_error && <div style={{ marginTop: 4, fontSize: 9.5, color: '#dc2626' }}>⚠ Drive: {s.drive_sync_error}</div>}
                            </td>}
                            {show('action') && (
                              <td>
                              {!isPaid && previewSlipPdf && (
                                <button type="button" className="fin-btn fin-btn-ghost fin-btn-sm" style={{ marginBottom: 6 }} onClick={() => previewSlipPdf(s.item_id, s.employee_code)} title="Xuất phiếu lương — mở PDF xem chi tiết lương của nhân viên này (dùng được cả khi phiếu còn Nháp/chờ ký)">
                                  <FileDown size={12} /> Xuất phiếu lương
                                </button>
                              )}
                              {isPaid ? (
                                <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                                  <button type="button" className="fin-btn fin-btn-ghost fin-btn-sm" onClick={() => downloadSlipPdf(s.item_id, s.employee_code)} title="Tải PDF phiếu (đủ 3 chữ ký)"><FileDown size={12} /> PDF</button>
                                  <button type="button" className="fin-btn fin-btn-ghost fin-btn-sm" onClick={() => syncSlipDrive(s.item_id)} title="Đồng bộ lại PDF lên Drive 04"><Upload size={12} /> Drive{s.drive_pdf_id ? ' ✓' : ''}</button>
                                  <span style={{ fontSize: 9, fontWeight: 800, color: 'var(--fin-green)', background: 'var(--fin-green-soft)', padding: '3px 8px', borderRadius: 6, border: '1px solid #86efac' }}>ĐÃ CHUYỂN KHOẢN — KHÓA</span>
                                </div>
                              ) : isConfirmed ? (
                                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                                  {qrUrl
                                    ? <QrZoom src={qrUrl} alt="VietQR chuyển khoản" amountLabel={formatVND(thuc)} subLabel={`${s.full_name} — ${bkQ.bank_name || ''} ${bkQ.bank_account || ''}`} />
                                    : <div className="fin-qr-missing">Chưa có STK</div>}
                                  <div style={{ fontSize: 10.5, lineHeight: 1.45 }}>
                                    <div className="fin-money" style={{ fontWeight: 800, fontSize: 13 }}>{formatVND(thuc)}</div>
                                    {(() => {
                                      const bk = bankOfSlip(s, allEmployees);
                                      return bk.bank_account ? (
                                        <>
                                          <div style={{ color: 'var(--fin-muted)' }}>{bk.bank_name || '—'} • STK <span className="fin-mono" style={{ color: 'var(--fin-ink)', fontWeight: 800 }}>{bk.bank_account}</span></div>
                                          <div style={{ color: 'var(--fin-muted)' }}>CTK: {bk.bank_holder || s.full_name || ''}</div>
                                          <div style={{ display: 'flex', gap: 4, marginTop: 4, flexWrap: 'wrap' }}>
                                            <button type="button" className="fin-btn fin-btn-ghost fin-btn-sm" onClick={() => copyText(bk.bank_account)}>📋 Copy STK</button>
                                            {bk.bank_holder && <button type="button" className="fin-btn fin-btn-ghost fin-btn-sm" onClick={() => copyText(bk.bank_holder)}>Copy tên</button>}
                                          </div>
                                        </>
                                      ) : (
                                        <div style={{ color: '#b45309', fontWeight: 700 }}>⚠ NV chưa có STK — vào hồ sơ NV để bổ sung</div>
                                      );
                                    })()}
                                    <div style={{ color: 'var(--fin-muted)', fontSize: 9.5 }}>✓ Đã trả về KT + PDF Drive 04 ({s.drive_pdf_id ? 'đã lên' : 'đang chờ'})</div>
                                    <button type="button" className="fin-btn fin-btn-primary fin-btn-sm" style={{ marginTop: 4 }} onClick={() => markPaidSlip(s.item_id)}><Check size={12} /> Đã Chuyển Khoản</button>
                                    <button type="button" className="fin-btn fin-btn-ghost fin-btn-sm" style={{ marginTop: 4, marginLeft: 4 }} onClick={() => syncSlipDrive(s.item_id)} title="Đồng bộ lại PDF lên Drive 04"><Upload size={12} /> Drive</button>
                                  </div>
                                </div>
                              ) : String(s.status) === 'COMPLAINED' ? (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                                  <span style={{ fontSize: 10.5, color: '#991B1B', fontWeight: 700 }}>Phiếu đã trả về Kế toán để kiểm tra lại…</span>
                                  <button type="button" className="fin-btn fin-btn-amber fin-btn-sm" onClick={() => returnSlip(s.item_id)} title="Hoàn phiếu về DRAFT để sửa số liệu khiếu nại, rồi ký/gửi lại NV"><RefreshCw size={12} /> Kiểm tra lại (về DRAFT)</button>
                                </div>
                              ) : isPublished ? (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                                  <span style={{ fontSize: 10.5, color: '#9a3412', fontWeight: 700 }}>Chờ nhân viên ký nhận…</span>
                                  <button type="button" className="fin-btn fin-btn-ghost fin-btn-sm" onClick={() => returnSlip(s.item_id)} title="Thu hồi phiếu đã gửi NV về DRAFT khi gửi nhầm"><RefreshCw size={12} /> Thu hồi</button>
                                </div>
                              ) : hasLap && !hasGd ? (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                                  <button type="button" className="fin-btn fin-btn-ghost fin-btn-sm" disabled title="Chưa đủ chữ ký bắt buộc: cần cả Kế toán (đã có) + Giám đốc (thiếu) mới gửi được cho NV">
                                    🔒 Chưa đủ 2 chữ ký — chưa gửi được
                                  </button>
                                  <span style={{ fontSize: 10, color: '#92400e', fontWeight: 700 }}>Chờ Giám đốc ký duyệt (KT đã ký)</span>
                                </div>
                              ) : hasGd && hasLap ? (
                                <button type="button" className="fin-btn fin-btn-primary fin-btn-sm" onClick={() => publishSlip(s.item_id)} title="Đủ 2 chữ ký bắt buộc: Kế toán + Giám đốc"><Send size={12} /> Gửi NV ký</button>
                              ) : (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                                  <button type="button" className="fin-btn fin-btn-primary fin-btn-sm" onClick={() => fastSignLap(s.item_id)} disabled={hasLap}><PenTool size={12} /> Kế toán ký lập</button>
                                  <button type="button" className="fin-btn fin-btn-ghost fin-btn-sm" disabled title="Chưa đủ chữ ký bắt buộc: cần cả Kế toán + Giám đốc mới gửi được cho NV">
                                    🔒 Chưa đủ 2 chữ ký — chưa gửi được
                                  </button>
                                </div>
                              )}
                              </td>
                            )}
                          </tr>
                        );
                      })}
                      <tr className="fin-subtotal">
                        <td colSpan={Math.max(1, FIN_COL_HEADER_COUNT('fin-payslips', colDefs, cols) - 14)}>CỘNG {branchLabelOf(g.id).toUpperCase()} ({g.rows.length} NV)</td>
                        {show('gio') && <td className="num">{r1(gs.gio).toFixed(1)}</td>}
                        {show('banCa') && <td className="num fin-money">{formatVND(gs.banCa)}</td>}
                        {show('phuCap') && <td className="num fin-money">{formatVND(gs.phuCap)}</td>}
                        {show('lcb') && <td className="num fin-money">{formatVND(gs.lcb)}</td>}
                        {show('ot') && <td className="num fin-money">{formatVND(gs.ot)}</td>}
                        {show('bonus') && <td className="num fin-money">{formatVND(gs.bonus)}</td>}
                        {show('tongCong') && <td className="num fin-money">{formatVND(gs.tongCong)}</td>}
                        {show('truKpiPhat') && <td className="num fin-money">{formatVND(gs.truKpiPhat)}</td>}
                        {show('ung') && <td className="num fin-money">{formatVND(gs.ung)}</td>}
                        {show('dongPhuc') && <td className="num fin-money">{formatVND(gs.dongPhuc)}</td>}
                        {show('tongLuong') && <td className="num fin-money">{formatVND(gs.tongLuong)}</td>}
                        {show('thuc') && <td className="num fin-money">{formatVND(gs.thuc)}</td>}
                        {show('sign') && <td />}
                        {show('action') && <td />}
                      </tr>
                    </React.Fragment>
                  );
                })}
                {groups.length === 0 && <tr><td colSpan={FIN_COL_HEADER_COUNT('fin-payslips', colDefs, cols)} className="fin-empty">{q || stageFilter !== 'ALL' ? 'Không có phiếu phù hợp bộ lọc.' : 'Chưa có phiếu lương kỳ này — hãy TÍNH LƯƠNG ở tab 4.'}</td></tr>}
                {slips.length > 0 && (
                  <tr className="fin-grand">
                    <td colSpan={Math.max(1, FIN_COL_HEADER_COUNT('fin-payslips', colDefs, cols) - 14)}>TỔNG TOÀN CÔNG TY ({slips.length} phiếu)</td>
                    {show('gio') && <td className="num">{r1(sumCalc(slips).gio).toFixed(1)}</td>}
                    {show('banCa') && <td className="num fin-money">{formatVND(sumCalc(slips).banCa)}</td>}
                    {show('phuCap') && <td className="num fin-money">{formatVND(sumCalc(slips).phuCap)}</td>}
                    {show('lcb') && <td className="num fin-money">{formatVND(sumCalc(slips).lcb)}</td>}
                    {show('ot') && <td className="num fin-money">{formatVND(sumCalc(slips).ot)}</td>}
                    {show('bonus') && <td className="num fin-money">{formatVND(sumCalc(slips).bonus)}</td>}
                    {show('tongCong') && <td className="num fin-money">{formatVND(sumCalc(slips).tongCong)}</td>}
                    {show('truKpiPhat') && <td className="num fin-money">{formatVND(sumCalc(slips).truKpiPhat)}</td>}
                    {show('ung') && <td className="num fin-money">{formatVND(sumCalc(slips).ung)}</td>}
                    {show('dongPhuc') && <td className="num fin-money">{formatVND(sumCalc(slips).dongPhuc)}</td>}
                    {show('tongLuong') && <td className="num fin-money">{formatVND(sumCalc(slips).tongLuong)}</td>}
                    {show('thuc') && <td className="num fin-money">{formatVND(sumCalc(slips).thuc)}</td>}
                    {show('sign') && <td />}
                    {show('action') && <td />}
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

/* ============================================================================
   8 · THANH TOÁN — CHỈ PHIẾU NV ĐÃ KÝ (CONFIRMED)
   ============================================================================ */
function PaymentTab({ month, slips, runs, allEmployees, formatVND, loadSlips, slipQrUrl, markPaidSlip, downloadSlipPdf, exportPaymentFile, readOnly = false, cols, onToggleCol, onShowAllCols, colVis, colVisSaving, colDefs }: any) {
  const [q, setQ] = useState('');
  const [exportBatch, setExportBatch] = useState<'ALL' | 'STORE' | 'TONG_HOP'>('ALL');
  const show = cols?.show || (() => true);
  const ready = useMemo(() => (slips || []).filter((s: any) => String(s?.status) === 'CONFIRMED').filter(matchesFilter(q.trim())), [slips, q]);
  /** Số phiếu xuất được (CONFIRMED + PAID) theo từng khối — hiện trên nút chọn khối. */
  const batchCounts = useMemo(() => {
    const count: Record<'ALL' | 'STORE' | 'TONG_HOP', number> = { ALL: 0, STORE: 0, TONG_HOP: 0 };
    const groupOf = new Map<string, any>();
    for (const e of allEmployees || []) groupOf.set(String(e?.employee_id), e?.group);
    for (const s of slips || []) {
      const st = String(s?.status || '').toUpperCase();
      if (st !== 'CONFIRMED' && st !== 'PAID') continue;
      count.ALL += 1;
      const g = s?.group ?? groupOf.get(String(s?.employee_id));
      for (const b of PAYROLL_BATCHES) if (employeeInBatch(g, b.id)) count[b.id] += 1;
    }
    return count;
  }, [slips, allEmployees]);
  const exportBatchLabel = exportBatch === 'STORE' ? 'Khối Cửa hàng' : exportBatch === 'TONG_HOP' ? 'Khối Tổng hợp' : 'Toàn công ty';
  /** Đợt đã ĐỐI SOÁT của kỳ — dùng để tự chọn sẵn khối kế toán đang chốt số. */
  const reconciledBatches = useMemo(() => reconciledBatchesOfRuns(runs || [], month), [runs, month]);
  // Chỉ có 1 khối đã đối soát -> tự chọn đúng khối đó (tránh xuất nhầm khối khác).
  useEffect(() => {
    if (reconciledBatches.size === 1) setExportBatch([...reconciledBatches][0]);
  }, [reconciledBatches, month]);
  /** Phiếu CHƯA GỬI NV (chưa xuất phiếu lương) của khối đang chọn — lấy cả kỳ
   *  còn Nháp/chưa Đối soát, để kế toán xuất/gửi phiếu lương TRƯỚC khi Payment. */
  const notIssued = useMemo(() => {
    const ISSUED = new Set(['PUBLISHED', 'CONFIRMED', 'PAID', 'COMPLAINED']);
    const groupOf = new Map<string, any>();
    for (const e of allEmployees || []) groupOf.set(String(e?.employee_id), e?.group);
    return (slips || []).filter((s: any) => {
      if (ISSUED.has(String(s?.status || '').toUpperCase())) return false;
      if (exportBatch === 'ALL') return true;
      return employeeInBatch(s?.group ?? groupOf.get(String(s?.employee_id)), exportBatch);
    });
  }, [slips, allEmployees, exportBatch]);
  const groups = useMemo(() => branchGroups(ready, (s: any) => slipBranchId(s, allEmployees)), [ready, allEmployees]);
  const grand = sumCalc(ready);
  const COLS = FIN_COL_HEADER_COUNT('fin-payment', colDefs, cols);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <TabHead step={8} title="Thanh toán — VietQR & Đã chuyển khoản" desc="Chỉ hiện phiếu NHÂN VIÊN ĐÃ KÝ. Nhóm theo chi nhánh, mỗi NV 1 dòng với ĐỦ cột tiền + dòng CỘNG tổng tiền chi nhánh. File CHƯA XUẤT PHIẾU LƯƠNG liệt kê MỌI phiếu chưa gửi NV (kể cả kỳ chưa Đối soát) để xuất/gửi phiếu lương TRƯỚC; sau đó Đối soát rồi mới chuyển khoản. Quét QR → chuyển khoản → bấm ĐÃ CHUYỂN KHOẢN: phiếu KHÓA vĩnh viễn và PDF (đủ 3 chữ ký) tự lên Drive theo 04.">
        <SearchBox value={q} onChange={setQ} />
        <ColumnSettings tabKey="fin-payment" defs={colDefs} value={colVis} onToggle={onToggleCol} onShowAll={() => onShowAllCols('fin-payment')} saving={colVisSaving} />
        <button type="button" className="fin-btn fin-btn-ghost fin-btn-sm" onClick={loadSlips}><RefreshCw size={13} /> Tải lại</button>
        <span className="fin-export-block-label">Khối xuất:</span>
        {([
          { id: 'ALL', label: 'Tất cả' },
          ...PAYROLL_BATCHES.map(b => ({ id: b.id, label: b.shortLabel })),
        ] as Array<{ id: 'ALL' | 'STORE' | 'TONG_HOP'; label: string }>).map(opt => {
          const isReconciled = opt.id === 'ALL' || reconciledBatches.has(opt.id as 'STORE' | 'TONG_HOP');
          return (
          <button
            key={opt.id}
            type="button"
            className={`fin-pill${exportBatch === opt.id ? ' is-active' : ''}`}
            onClick={() => setExportBatch(opt.id)}
            title={`Xuất 3 file PAYMENT cho ${opt.id === 'ALL' ? 'toàn công ty' : payrollBatchLabel(opt.id)}: CHƯA XUẤT PHIẾU LƯƠNG (mọi phiếu chưa gửi NV — để xuất/gửi phiếu lương trước) + CHƯA CHUYỂN KHOẢN (${batchCounts[opt.id]} phiếu NV đã ký) + ĐÃ THANH TOÁN${isReconciled ? '' : ' — khối này CHƯA ĐỐI SOÁT nên chỉ có danh sách chưa gửi phiếu lương, số tiền CK sẽ trống cho tới khi Đối soát'}`}
          >
            {opt.label} <span style={{ opacity: .7 }}>({batchCounts[opt.id]})</span>
          </button>
          );
        })}
        <button type="button" className="fin-btn fin-btn-primary fin-btn-sm" onClick={() => exportPaymentFile(exportBatch)} title={`Xuất 3 file PAYMENT Excel đủ cột cho ${exportBatchLabel} lên Drive: CHƯA XUẤT PHIẾU LƯƠNG (gồm cả kỳ chưa Đối soát — xuất/gửi phiếu lương trước) + CHƯA CHUYỂN KHOẢN + ĐÃ THANH TOÁN (tổng hợp + 1 sheet/CN)`}>
          <FileDown size={13} /> Xuất Payment {exportBatch === 'ALL' ? '' : `(${exportBatchLabel})`} → Drive
        </button>
      </TabHead>

      <div className="fin-kpi-grid">
        <Kpi icon={<CreditCard size={18} />} tone="amber" label="Phiếu chờ CK" value={String(ready.length)} sub="Đã đủ 3 chữ ký" />
        <Kpi icon={<Banknote size={18} />} label="Tổng cần chuyển" value={formatVND(grand.thuc)} sub="Theo thực lãnh" />
        <Kpi icon={<FileDown size={18} />} tone="violet" label="Chưa xuất phiếu lương" value={String(notIssued.length)} sub={notIssued.length ? `${formatVND(notIssued.reduce((a: number, s: any) => a + (Number(s?.thuc_lanh ?? s?.net_pay) || 0), 0))} — xuất/gửi phiếu lương trước khi CK` : 'Đã gửi đủ phiếu cho NV'} />
      </div>

      <div className="fin-card">
        <CardHead title={`Chờ chuyển khoản — ${periodLabel(month)} (${ready.length})`} icon={<CreditCard size={14} color="#E85D92" />} sub="Sau khi chuyển, bấm ĐÃ CHUYỂN KHOẢN để khóa phiếu + đẩy PDF lên Drive">
          <FinFullscreenButton />
        </CardHead>
        <div className="fin-table-wrap">
          <table className="fin-table" style={{ minWidth: 2250 }}>
            <thead>
              <tr>{show('stt') && <th className="ctr">STT</th>}{show('full_name') && <th>Họ tên</th>}{show('employee_code') && <th>Mã NV</th>}{show('branch') && <th>Chi nhánh</th>}{show('gio') && <th className="num">Giờ công</th>}{show('banCa') && <th className="num">Lương ca</th>}{show('phuCap') && <th className="num">Phụ cấp</th>}{show('lcb') && <th className="num">LCB</th>}{show('ot') && <th className="num">OT thêm</th>}{show('bonus') && <th className="num">Bonus</th>}{show('tongCong') && <th className="num">TỔNG CỘNG</th>}{show('truKpiPhat') && <th className="num">Trừ KPI/phạt</th>}{show('ung') && <th className="num">Ứng lương</th>}{show('dongPhuc') && <th className="num">Trừ ĐP</th>}{show('tongLuong') && <th className="num">TỔNG LƯƠNG</th>}{show('thuc') && <th className="num">THỰC LÃNH</th>}{show('bank') && <th>Ngân hàng / STK</th>}{show('qr') && <th className="ctr">VietQR</th>}{show('action') && <th>Thao tác</th>}</tr>
            </thead>
            <tbody>
              {groups.map(g => {
                const gs = sumCalc(g.rows);
                return (
                  <React.Fragment key={g.id}>
                    <BranchBandRow label={branchLabelOf(g.id)} count={g.rows.length} cols={COLS} totalText={`Cần chuyển ${formatVND(gs.thuc)} · TỔNG CỘNG ${formatVND(gs.tongCong)}`} />
                    {g.rows.map((s: any, idx: number) => {
                      const c = slipCalc(s);
                      const bkP = bankOfSlip(s, allEmployees);
                      const qrUrl = slipQrUrl({ ...s, thuc_lanh: c.thuc, bank_name: bkP.bank_name || s.bank_name, bank_account: bkP.bank_account || s.bank_account, bank_holder: bkP.bank_holder || s.bank_holder });
                      return (
                        <tr key={s.item_id}>
                          {show('stt') && <td className="ctr">{idx + 1}</td>}
                          {show('full_name') && <td style={{ fontWeight: 700 }}>{s.full_name}</td>}
                          {show('employee_code') && <td className="ctr fin-mono">{s.employee_code}</td>}
                          {show('branch') && <td>{branchLabelOf(slipBranchId(s, allEmployees))}</td>}
                          {show('gio') && <td className="num">{r1(c.gio).toFixed(1)}</td>}
                          {show('banCa') && <td className="num fin-money">{formatVND(c.banCa)}</td>}
                          {show('phuCap') && <td className="num fin-money">{formatVND(c.phuCap)}</td>}
                          {show('lcb') && <td className="num fin-money">{formatVND(c.lcb)}</td>}
                          {show('ot') && <td className="num fin-money">{formatVND(c.ot)}</td>}
                          {show('bonus') && <td className="num fin-money">{formatVND(c.bonus)}</td>}
                          {show('tongCong') && <td className="num fin-money" style={{ fontWeight: 700 }}>{formatVND(c.tongCong)}</td>}
                          {show('truKpiPhat') && <td className="num fin-money" style={{ color: 'var(--fin-red)' }}>{formatVND(c.truKpiPhat)}</td>}
                          {show('ung') && <td className="num fin-money" style={{ color: 'var(--fin-red)' }}>{formatVND(c.ung)}</td>}
                          {show('dongPhuc') && <td className="num fin-money" style={{ color: 'var(--fin-red)' }}>{formatVND(c.dongPhuc)}</td>}
                          {show('tongLuong') && <td className="num fin-money">{formatVND(c.tongLuong)}</td>}
                          {show('thuc') && <td className="num fin-money" style={{ fontWeight: 800, color: 'var(--fin-green)' }}>{formatVND(c.thuc)}</td>}
                          {show('bank') && <td style={{ fontSize: 11 }}>{(() => { const bk = bankOfSlip(s, allEmployees); return bk.bank_account ? (<><div>{bk.bank_name || '—'}</div><span className="fin-mono" style={{ fontWeight: 800, color: 'var(--fin-ink)' }}>{bk.bank_account}</span><br /><span style={{ color: 'var(--fin-muted)' }}>{bk.bank_holder || s.full_name || ''}</span><br /><button type="button" className="fin-btn fin-btn-ghost fin-btn-sm" style={{ marginTop: 3 }} onClick={() => copyText(bk.bank_account)}>📋 Copy STK</button></>) : (<span style={{ color: '#b45309', fontWeight: 700 }}>⚠ Chưa có STK — bổ sung ở hồ sơ NV</span>); })()}</td>}
                          {show('qr') && <td className="ctr">{qrUrl ? <QrZoom src={qrUrl} alt="VietQR" amountLabel={formatVND(c.thuc)} subLabel={`${s.full_name} — quét là tiền tự hiện`} size={72} /> : <div className="fin-qr-missing">Chưa có STK</div>}</td>}
                          {show('action') && (
                            <td>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-start' }}>
                              {readOnly
                                ? <span style={{ fontSize: 11, color: 'var(--fin-muted)', fontWeight: 700 }}>Chỉ xem — chưa mở bước Thanh toán</span>
                                : <button type="button" className="fin-btn fin-btn-primary fin-btn-sm" onClick={() => markPaidSlip(s.item_id)}><Check size={12} /> Đã Chuyển Khoản</button>}
                              <button type="button" className="fin-btn fin-btn-ghost fin-btn-sm" onClick={() => downloadSlipPdf(s.item_id, s.employee_code)}><FileDown size={12} /> PDF (3 chữ ký)</button>
                            </div>
                          </td>
                          )}
                        </tr>
                      );
                    })}
                    <tr className="fin-subtotal">
                      <td colSpan={Math.max(1, COLS - 14)}>CỘNG {branchLabelOf(g.id).toUpperCase()} ({g.rows.length} NV)</td>
                      {show('gio') && <td className="num">{r1(gs.gio).toFixed(1)}</td>}
                      {show('banCa') && <td className="num fin-money">{formatVND(gs.banCa)}</td>}
                      {show('phuCap') && <td className="num fin-money">{formatVND(gs.phuCap)}</td>}
                      {show('lcb') && <td className="num fin-money">{formatVND(gs.lcb)}</td>}
                      {show('ot') && <td className="num fin-money">{formatVND(gs.ot)}</td>}
                      {show('bonus') && <td className="num fin-money">{formatVND(gs.bonus)}</td>}
                      {show('tongCong') && <td className="num fin-money">{formatVND(gs.tongCong)}</td>}
                      {show('truKpiPhat') && <td className="num fin-money">{formatVND(gs.truKpiPhat)}</td>}
                      {show('ung') && <td className="num fin-money">{formatVND(gs.ung)}</td>}
                      {show('dongPhuc') && <td className="num fin-money">{formatVND(gs.dongPhuc)}</td>}
                      {show('tongLuong') && <td className="num fin-money">{formatVND(gs.tongLuong)}</td>}
                      {show('thuc') && <td className="num fin-money">{formatVND(gs.thuc)}</td>}
                      <td colSpan={[show('bank'), show('qr'), show('action')].filter(Boolean).length} />
                    </tr>
                  </React.Fragment>
                );
              })}
              {groups.length === 0 && <tr><td colSpan={COLS} className="fin-empty">Không có phiếu nào chờ chuyển khoản (chưa NV ký hoặc đã chuyển hết).</td></tr>}
              {ready.length > 0 && (
                <tr className="fin-grand">
                  <td colSpan={Math.max(1, COLS - 14)}>TỔNG TOÀN CÔNG TY ({ready.length} phiếu)</td>
                  {show('gio') && <td className="num">{r1(grand.gio).toFixed(1)}</td>}
                  {show('banCa') && <td className="num fin-money">{formatVND(grand.banCa)}</td>}
                  {show('phuCap') && <td className="num fin-money">{formatVND(grand.phuCap)}</td>}
                  {show('lcb') && <td className="num fin-money">{formatVND(grand.lcb)}</td>}
                  {show('ot') && <td className="num fin-money">{formatVND(grand.ot)}</td>}
                  {show('bonus') && <td className="num fin-money">{formatVND(grand.bonus)}</td>}
                  {show('tongCong') && <td className="num fin-money">{formatVND(grand.tongCong)}</td>}
                  {show('truKpiPhat') && <td className="num fin-money">{formatVND(grand.truKpiPhat)}</td>}
                  {show('ung') && <td className="num fin-money">{formatVND(grand.ung)}</td>}
                  {show('dongPhuc') && <td className="num fin-money">{formatVND(grand.dongPhuc)}</td>}
                  {show('tongLuong') && <td className="num fin-money">{formatVND(grand.tongLuong)}</td>}
                  {show('thuc') && <td className="num fin-money">{formatVND(grand.thuc)}</td>}
                  <td colSpan={[show('bank'), show('qr'), show('action')].filter(Boolean).length} />
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

/* ============================================================================
   9 · CHỮ KÝ MẪU (Kế toán) — lưu server, mọi máy dùng chung
   ============================================================================ */
function SignatureTemplatesTab({ currentUser, showToast }: any) {
  const [sigs, setSigs] = React.useState<any>(() => { try { const p = JSON.parse(localStorage.getItem('ubm_default_signatures') || '') || {}; const gd = p.giamdoc || p.quanly || { name: '', img: null }; return { lap: p.lap || { name: '', img: null }, giamdoc: gd }; } catch { return { lap: { name: '', img: null }, giamdoc: { name: '', img: null } }; } });
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => {
    apiRequest('/payroll/signature-templates').then((data: any) => {
      const gd = data?.giamdoc || data?.quanly || null;
      if (data && (data.lap?.img || gd?.img)) {
        setSigs({ lap: data.lap || { name: '', img: null }, giamdoc: gd || { name: '', img: null } });
        localStorage.setItem('ubm_default_signatures', JSON.stringify({ lap: data.lap || { name: '', img: null }, giamdoc: gd || { name: '', img: null } }));
      }
    }).catch(() => null);
  }, []);
  const onFile = (key: 'lap' | 'giamdoc', file: File | null) => {
    if (!file) return;
    if (!/^image\//.test(file.type)) { showToast('Chọn file ảnh (PNG/JPG) để làm chữ ký mẫu'); return; }
    const reader = new FileReader();
    reader.onload = () => setSigs((prev: any) => ({ ...prev, [key]: { ...prev[key], img: reader.result } }));
    reader.readAsDataURL(file);
  };
  const save = async () => {
    setBusy(true);
    try {
      localStorage.setItem('ubm_default_signatures', JSON.stringify(sigs));
      await apiRequest('/payroll/signature-templates', { method: 'PUT', body: JSON.stringify(sigs) });
      showToast('💾 Đã lưu chữ ký mẫu — nút "Kế toán ký lập" sẽ dùng mẫu này');
    } catch (e: any) { showToast('Lưu máy chủ lỗi: ' + (e?.message || '')); } finally { setBusy(false); }
  };
  const rows = [
    { key: 'lap' as const, title: 'Chữ ký Kế toán (người lập phiếu)', hint: 'Dùng cho nút "Kế toán ký lập" và tự bù khi gửi NV — hiển thị đúng tên + chữ ký lên phiếu lương.', required: true },
    { key: 'giamdoc' as const, title: 'Chữ ký Giám đốc (người duyệt phiếu)', hint: 'Khi Giám đốc duyệt phiếu lương, chữ ký này (ảnh + tên) tự gắn lên phiếu. Hiển thị đúng tên Giám đốc + chữ ký trên phiếu.', required: true },
  ];
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <TabHead step={9} title="Chữ ký mẫu — Kế toán & Giám đốc" desc="Lưu tại máy chủ: mọi máy của Kế toán dùng chung. Phiếu lương hiển thị đúng tên + chữ ký Kế toán và Giám đốc. Ảnh nên nền trong suốt (PNG), nén sẵn." />
      <div className="fin-card">
        {rows.map(r => (
          <div key={r.key} className="fin-sig-row" style={{ borderBottom: '1px solid #f1f5f9' }}>
            <div className="fin-sig-preview">
              {sigs[r.key]?.img
                ? <img src={sigs[r.key].img} alt={r.title} />
                : <span style={{ fontSize: 10, color: '#94a3b8' }}>Chưa có mẫu</span>}
            </div>
            <div style={{ flex: 1, minWidth: 260, display: 'flex', flexDirection: 'column', gap: 7 }}>
              <div style={{ fontSize: 12.5, fontWeight: 800, color: 'var(--fin-ink)' }}>
                {r.title}
                {r.required && <span className="fin-chip fin-chip-past" style={{ marginLeft: 8 }}>BẮT BUỘC</span>}
              </div>
              <div style={{ fontSize: 10.5, color: 'var(--fin-muted)' }}>{r.hint}</div>
              <input className="fin-input" style={{ maxWidth: 420 }} value={sigs[r.key]?.name || ''} onChange={(e: any) => setSigs((prev: any) => ({ ...prev, [r.key]: { ...prev[r.key], name: e.target.value } }))} placeholder="Tên hiển thị trên phiếu (VD: Nguyễn Thị A — Kế toán)" aria-label="Tên chữ ký" />
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <label className="fin-btn fin-btn-ghost fin-btn-sm" style={{ cursor: 'pointer' }}>
                  <Upload size={13} /> Tải ảnh ký lên<input type="file" accept="image/*" style={{ display: 'none' }} onChange={(e: any) => onFile(r.key, e.target.files?.[0] || null)} />
                </label>
                {sigs[r.key]?.img && <button type="button" className="fin-btn fin-btn-danger fin-btn-sm" onClick={() => setSigs((prev: any) => ({ ...prev, [r.key]: { ...prev[r.key], img: null } }))}><X size={13} /> Xóa ảnh</button>}
              </div>
            </div>
          </div>
        ))}
        <div style={{ padding: '12px 16px', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <button type="button" className="fin-btn fin-btn-primary" onClick={save} disabled={busy}>{busy ? <Loader2 size={14} className="fin-spin" /> : <Save size={14} />} Lưu chữ ký mẫu</button>
          <span style={{ fontSize: 10.5, color: 'var(--fin-muted)' }}>Bởi: {currentUser?.fullName || 'Kế toán'} — ảnh lưu chung mọi thiết bị.</span>
        </div>
      </div>
    </div>
  );
}

/* ============================================================================
   10 · QR NGÂN HÀNG TỪNG NV (chuyển lương tự do)
   ============================================================================ */
function BankQrTab({ allEmployees, month, cols, onToggleCol, onShowAllCols, colVis, colVisSaving, colDefs }: any) {
  const [q, setQ] = useState('');
  const show = cols?.show || (() => true);
  const groups = useMemo(() => {
    const filtered = (allEmployees || []).filter((e: any) => String(e?.employment_status || '').toUpperCase() !== 'TERMINATED').filter(matchesFilter(q.trim()));
    return branchGroups(filtered, (e: any) => e.default_branch_id);
  }, [allEmployees, q]);
  const withStk = (allEmployees || []).filter((e: any) => String(e?.bank_account || '').trim()).length;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <TabHead step={10} title="QR ngân hàng từng nhân viên" desc={`Quét QR để chuyển khoản lương tự do (không kèm số tiền). ${withStk}/${(allEmployees || []).length} NV đã có STK. Dữ liệu tháng đang chọn: ${periodLabel(month)}.`}>
        <SearchBox value={q} onChange={setQ} />
        <ColumnSettings tabKey="fin-bank-qr" defs={colDefs} value={colVis} onToggle={onToggleCol} onShowAll={() => onShowAllCols('fin-bank-qr')} saving={colVisSaving} />
      </TabHead>
      {groups.map(g => (
        <div key={g.id} className="fin-card">
          <div className="fin-bcc-branch-head">
            <span><Building2 size={13} style={{ verticalAlign: -2, marginRight: 6 }} />{branchLabelOf(g.id)}</span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 10 }}>{g.rows.length} NV</span>
              <FinFullscreenButton />
            </span>
          </div>
          <div className="fin-qr-grid">
            {g.rows.map((e: any) => {
              const acct = String(e.bank_account || '').trim();
              const qr = bankQrUrlOf(e.bank_name, acct, e.bank_holder || e.full_name);
              return (
                <div key={e.employee_id} className="fin-qr-card">
                  {show('qr') && (qr
                    ? <img src={qr} alt={`VietQR ${e.full_name}`} className="fin-qr" style={{ width: 76, height: 76 }} onError={(ev: any) => { (ev.target as any).style.display = 'none'; }} />
                    : <div className="fin-qr-missing" style={{ width: 76, height: 76 }}>Chưa có STK</div>)}
                  <div style={{ fontSize: 11, minWidth: 0 }}>
                    {show('name') && <div style={{ fontWeight: 800, color: 'var(--fin-ink)' }}>{e.full_name} <span style={{ color: '#94a3b8', fontWeight: 600 }}>{e.employee_code}</span></div>}
                    {show('bank') && <div style={{ color: 'var(--fin-muted)', marginTop: 1 }}>{e.bank_name || '—'}</div>}
                    {show('account') && <div className="fin-mono" style={{ fontWeight: 800, color: 'var(--fin-ink)', fontSize: 12 }}>{acct || '—'}</div>}
                    {show('holder') && <div style={{ color: 'var(--fin-muted)' }}>{e.bank_holder || e.full_name}</div>}
                  </div>
                </div>
              );
            })}
            {g.rows.length === 0 && <div className="fin-empty">Không có nhân viên phù hợp.</div>}
          </div>
        </div>
      ))}
    </div>
  );
}

/* ============================================================================
   11 · DUYỆT ĐỔI STK (Kế toán / Admin / HR)
   ============================================================================ */
function BankChangesTab({ currentUser, showToast }: any) {
  const [reqs, setReqs] = React.useState<any[]>([]);
  const [loading, setLoading] = React.useState(false);
  const [busy, setBusy] = React.useState<string | null>(null);
  const load = React.useCallback(async () => {
    setLoading(true);
    try { setReqs(await apiRequest('/admin/bank-change-requests')); } catch (e: any) { showToast('Lỗi tải yêu cầu đổi STK: ' + (e?.message || '')); } finally { setLoading(false); }
  }, [showToast]);
  React.useEffect(() => { load(); }, [load]);
  const review = async (employeeId: string, action: 'approve' | 'reject') => {
    const emp = reqs.find((r: any) => String(r.employee_id) === String(employeeId));
    const label = action === 'approve' ? 'PHÊ DUYỆT đổi STK' : 'TỪ CHỐI đổi STK';
    if (!window.confirm(`${label} cho ${emp?.full_name || employeeId}? Số TK mới: ${emp?.new_bank_account || emp?.bank_account || '—'}`)) return;
    setBusy(employeeId + action);
    try {
      await apiRequest(`/admin/bank-change-requests/${encodeURIComponent(employeeId)}/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ note: `${label} bởi ${currentUser?.fullName || 'Kế toán'}` }) });
      showToast(`Đã ${action === 'approve' ? 'phê duyệt' : 'từ chối'} đổi STK của ${emp?.full_name || employeeId}`);
      load();
    } catch (e: any) { showToast(e?.message || 'Thao tác thất bại'); } finally { setBusy(null); }
  };
  const pending = reqs.filter((r: any) => String(r.status || '').toUpperCase() === 'PENDING');
  const done = reqs.filter((r: any) => String(r.status || '').toUpperCase() !== 'PENDING');
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <TabHead step={11} title="Duyệt đổi tài khoản ngân hàng" desc="Yêu cầu đổi STK từ nhân viên — kiểm tra kỹ số tài khoản mới trước khi phê duyệt (ảnh hưởng chuyển lương).">
        <button type="button" className="fin-btn fin-btn-ghost fin-btn-sm" onClick={load} disabled={loading}>{loading ? <Loader2 size={13} className="fin-spin" /> : <RefreshCw size={13} />} Tải lại</button>
      </TabHead>
      <div className="fin-card">
        <CardHead title={`⏳ Chờ duyệt (${pending.length})`} icon={<AlertCircle size={14} color="#d97706" />}>
          <FinFullscreenButton />
        </CardHead>
        {pending.map((r: any) => (
          <div key={r.employee_id || r.id} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 16px', borderBottom: '1px solid #f1f5f9', flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: 240 }}>
              <div style={{ fontWeight: 800, fontSize: 13 }}>{r.full_name} <span style={{ color: '#94a3b8', fontWeight: 600 }}>{r.employee_code}</span></div>
              <div style={{ fontSize: 11.5, color: 'var(--fin-muted)', marginTop: 2 }}>STK mới: <span className="fin-mono" style={{ fontWeight: 800, color: 'var(--fin-ink)' }}>{r.new_bank_account || r.bank_account || '—'}</span> — {r.new_bank_name || r.bank_name || '—'}{r.new_bank_holder ? ` (CTK: ${r.new_bank_holder})` : ''}</div>
              {r.requested_at && <div style={{ fontSize: 9.5, color: '#94a3b8', marginTop: 2 }}>Yêu cầu lúc: {fmtDateTime(r.requested_at)}</div>}
            </div>
            <button type="button" className="fin-btn fin-btn-green fin-btn-sm" onClick={() => review(r.employee_id, 'approve')} disabled={!!busy}><Check size={12} /> Duyệt đổi STK</button>
            <button type="button" className="fin-btn fin-btn-danger fin-btn-sm" onClick={() => review(r.employee_id, 'reject')} disabled={!!busy}><X size={12} /> Từ chối</button>
          </div>
        ))}
        {pending.length === 0 && <div className="fin-empty">Không có yêu cầu đổi STK nào đang chờ.</div>}
      </div>
      {done.length > 0 && (
        <div className="fin-card">
          <CardHead title={`Đã xử lý gần đây (${done.length})`} icon={<ShieldCheck size={14} color="#059669" />} />
          {done.slice(0, 20).map((r: any) => (
            <div key={r.employee_id || r.id} style={{ display: 'flex', gap: 12, padding: '8px 16px', borderBottom: '1px solid #f1f5f9', fontSize: 11.5, color: 'var(--fin-muted)', alignItems: 'center' }}>
              <span style={{ fontWeight: 800, color: 'var(--fin-ink)' }}>{r.full_name}</span>
              <span className="fin-mono">{r.new_bank_account || r.bank_account}</span>
              <span style={{ marginLeft: 'auto', fontWeight: 800, color: String(r.status).toUpperCase() === 'APPROVED' ? 'var(--fin-green)' : 'var(--fin-red)' }}>{String(r.status).toUpperCase()}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
