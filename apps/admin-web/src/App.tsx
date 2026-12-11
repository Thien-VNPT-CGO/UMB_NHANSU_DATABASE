import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { Socket } from 'socket.io-client';
import { apiRequest, setAuthToken, getAuthToken, getApiBase, setCustomApiUrl, tryRefreshSession } from './services/api';
import { connectRealtime } from './services/realtime';
import { effectivePayMode, getErrorCode, isBranchScheduleHidden, payModeLabel, toVietnameseErrorMessage } from '@ubm/shared';
import { APP_COMMIT } from './app-version';
import {
  Users,
  Calendar,
  Clock,
  DollarSign,
  Megaphone,
  Shield,
  Bell,
  CheckCircle,
  AlertTriangle,
  RotateCcw,
  Check,
  X,
  Plus,
  Send,
  Building2,
  ChevronRight,
  Database,
  Lock,
  ExternalLink,
  Settings,
  HardDrive,
  Activity,
  Sliders,
  FileCheck,
  Search,
  Filter,
  RefreshCw,
  DownloadCloud,
  LogOut,
  Eye,
  EyeOff,
  UserCheck,
  IdCard,
  Store,
  FileText,
  CreditCard,
  Radio,
  FileSpreadsheet,
  Volume2,
  VolumeX,
  PenTool,
  QrCode,
  KeyRound,
  Banknote,
  Ban,
  Truck,
} from 'lucide-react';
import { RoleViews } from './components/RoleViews';
import { ChangePasswordView } from './components/ChangePasswordView';
import { VpsPasswordCard } from './components/VpsPasswordCard';
import { DirectorPayrollView } from './components/DirectorPayrollView';
import { InternalWorkflowView } from './components/InternalWorkflowView';
import { OfficeApprovalsView } from './components/OfficeApprovalsView';
import { SalaryConfigView } from './components/SalaryConfigView';
import { FINANCE_BLOCK_OPTIONS, FINANCE_BLOCK_SHORT, FINANCE_BLOCK_STYLE, financeBlockOf } from './utils/financeBlocks';
import { CompanyPolicyView } from './components/CompanyPolicyView';
import { MilkRouteAdminView } from './components/MilkRouteAdmin';
import { SupportIncidentsView } from './components/SupportIncidentsView';
import { BetaChip, BetaBanner, isBetaFeature } from './betaFeatures';
import {
  ADMIN_EVENT_THEMES,
  AdminEventLogoAccessory,
  AdminHeaderDivider,
  AdminThemeToggle,
  AdminTitleOrnament,
  WitchHatBadge,
  MiniPumpkinBadge,
  HangingSpiderDangler,
  CuteGhostAccent,
  HalloweenThemeToggle,
} from './components/AdminEventThemes';
import { ThemeAmbientEffects } from './components/ThemeAmbientEffects';
import { getThemeConfig } from './components/loginThemeData';
import type { LoginThemeId } from './components/loginThemeData';
import {
  playNotificationDing,
  playRingtoneFile,
  playWarningTone,
  playButtonPop,
  isSoundEnabled,
  setSoundEnabled,
} from './utils/sound-effects';

/** ISO (server) -> chuỗi cho <input type="datetime-local"> theo giờ máy admin. */
function toLocalDatetimeInput(iso?: string | null): string {
  if (!iso) return '';
  const t = Date.parse(String(iso));
  if (!Number.isFinite(t)) return '';
  const d = new Date(t);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Đếm ngược dạng "2 ngày 03:12:45" / "03:12:45" (hết hạn -> "00:00:00"). */
function formatCountdownVi(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const days = Math.floor(total / 86400);
  const h = Math.floor((total % 86400) / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  const hms = `${pad(h)}:${pad(m)}:${pad(s)}`;
  return days > 0 ? `${days} ngày ${hms}` : hms;
}

export interface LiveToastItem {
  id: string;
  type?: 'CHECKIN' | 'CHECKOUT' | 'LEAVE' | 'SWAP' | 'PIN_CHANGED' | 'PIN_SENT' | 'BANK_CHANGE' | 'INFO' | 'WARNING';
  title: string;
  message: string;
  linkTab?: string;
  timestamp: string;
  duration?: number;
}

interface UserProfile {
  id: string;
  fullName: string;
  role: 'DIRECTOR' | 'ADMIN' | 'HR' | 'STORE' | 'FINANCE' | 'MARKETING' | 'IT';
  branchScope: string;
  permissions: string[];
}

export const ROLE_TABS: Record<string, Array<{ id: string; label: string; icon: any }>> = {
  DIRECTOR: [
    { id: 'director-payroll', label: '1. Duyệt phiếu lương', icon: FileSpreadsheet },
    { id: 'staff', label: '2. Nhân sự toàn hệ thống', icon: Users },
    { id: 'notify', label: '3. Thông báo', icon: Bell },
    { id: 'hr-adjustments', label: '4. Duyệt bổ sung công', icon: FileText },
    { id: 'company-policies', label: '5. Quy chế công ty', icon: Sliders },
    { id: 'hr-profile', label: '6. Hồ sơ nhân viên', icon: IdCard },
    { id: 'hr-schedule', label: '7. Lịch làm việc', icon: Calendar },
    { id: 'internal-workflow', label: '8. Yêu cầu công việc nội bộ', icon: Send },
    { id: 'office-approvals', label: '9. Duyệt Văn Phòng', icon: FileText },
    { id: 'ev-transport', label: '10. Vận chuyển sữa (EV)', icon: Truck },
    { id: 'support-incidents', label: '11. Sự cố & AI', icon: Activity },
    { id: 'change-password', label: '12. Đổi mật khẩu', icon: KeyRound },
  ],
  IT: [
    { id: 'internal-workflow', label: '1. Yêu cầu công việc nội bộ', icon: Send },
    { id: 'support-incidents', label: '2. Sự cố & AI', icon: Activity },
    { id: 'change-password', label: '3. Đổi mật khẩu', icon: KeyRound },
  ],
  ADMIN: [
    { id: 'dashboard', label: '1. Dashboard', icon: Building2 },
    { id: 'staff', label: '2. Nhân sự', icon: Users },
    { id: 'accounts', label: '3. Tài khoản & PIN', icon: Shield },
    { id: 'branches', label: '4. Chi nhánh & Ca', icon: Store },
    { id: 'hr-schedule', label: '5. Lịch làm việc', icon: Calendar },
    { id: 'hr-leave', label: '6. Nghỉ OFF', icon: Clock },
    { id: 'hr-swap', label: '7. Đổi ca', icon: RefreshCw },
    { id: 'hr-adjustments', label: '8. Bổ sung công', icon: FileText },
    { id: 'notify', label: '9. Thông báo', icon: Bell },
    { id: 'policies', label: '10. Chính sách', icon: Sliders },
    { id: 'integrations', label: '11. Tích hợp & Đồng bộ', icon: Database },
    { id: 'maintenance', label: '12. Bảo trì', icon: Activity },
    { id: 'audit', label: '13. Nhật ký Audit', icon: FileCheck },
    { id: 'backup', label: '14. Sao lưu & Phục hồi', icon: HardDrive },
    { id: 'office-approvals', label: '15. Duyệt Văn Phòng', icon: FileText },
    { id: 'ev-transport', label: '16. Vận chuyển sữa (EV)', icon: Truck },
    { id: 'support-incidents', label: '17. Sự cố & AI', icon: Activity },
    { id: 'change-password', label: '18. Đổi mật khẩu', icon: KeyRound },
    // GỠ khỏi cổng ADMIN (chỉ HR/Kế toán nghiệp vụ): "Chuyển ca hỗ trợ" (hr-support)
    // và "Duyệt đổi STK" (bank-changes). Toàn bộ chức năng KẾ TOÁN (kể cả
    // "Cấu hình Lương CB & Phụ cấp — theo Khối") chỉ hiển thị trên tài khoản FINANCE.
  ],
  /** HR giữ đúng THỨ TỰ QUY TRÌNH TUYỂN DỤNG: Ứng viên → Phỏng vấn →
   *  Thử việc → Chính thức → Hồ sơ. Tab `staff` là bản sao hoàn toàn của
   *  `hr-official` nên đã được gỡ khỏi menu HR (vẫn giữ alias để deep-link cũ
   *  không gãy). Nav thực tế của HR render theo HR_TAB_GROUPS bên dưới. */
  HR: [
    { id: 'hr-dashboard', label: '1. Dashboard HR', icon: Building2 },
    { id: 'hr-candidates', label: '2. Ứng viên mới', icon: UserCheck },
    { id: 'hr-interviews', label: '3. Phỏng vấn & BOT Zalo', icon: Calendar },
    { id: 'hr-probation', label: '4. Nhân viên Thử việc', icon: Users },
    { id: 'hr-blacklist', label: 'Danh sách đen', icon: Ban },
    { id: 'hr-official', label: '5. Nhân viên Chính thức', icon: Users },
    { id: 'hr-profile', label: '6. Hồ Sơ Nhân Viên', icon: IdCard },
    { id: 'hr-schedule', label: '7. Lịch làm việc', icon: Calendar },
    { id: 'hr-leave', label: '8. Nghỉ OFF', icon: Clock },
    { id: 'hr-swap', label: '9. Đổi ca', icon: RefreshCw },
    { id: 'hr-support', label: '10. Chuyển ca hỗ trợ CN', icon: Send },
    { id: 'hr-attendance', label: '11. Chấm công', icon: CheckCircle },
    { id: 'hr-adjustments', label: '12. Bổ sung/Điều chỉnh công', icon: FileText },
    { id: 'hr-tests', label: '13. TEST nhân viên', icon: FileCheck },
    { id: 'hr-reports', label: '14. Báo cáo HR', icon: FileSpreadsheet },
    { id: 'hr-notifications', label: '15. Thông báo HR', icon: Bell },
    { id: 'activation', label: '16. PIN & TK Nhân viên', icon: FileCheck },
    { id: 'bank-changes', label: '17. Duyệt đổi STK', icon: CreditCard },
    { id: 'office-approvals', label: '18. Duyệt Văn Phòng', icon: FileText },
    { id: 'ev-transport', label: '19. Vận chuyển sữa (EV)', icon: Truck },
  ],
  STORE: [
    { id: 'store-dashboard', label: '1. Dashboard Store', icon: Store },
    { id: 'store-employees', label: '2. Nhân viên chi nhánh', icon: Users },
    { id: 'store-schedule', label: '3. Lịch làm việc', icon: Calendar },
    { id: 'store-off', label: '4. OFF hàng tuần', icon: Clock },
    { id: 'store-swap', label: '5. Đổi ca', icon: RefreshCw },
    { id: 'store-emergency', label: '6. Nghỉ đột xuất', icon: AlertTriangle },
    { id: 'store-realtime-att', label: '7. Chấm công realtime', icon: CheckCircle },
    { id: 'store-confirm-att', label: '8. Xác nhận công', icon: FileCheck },
    { id: 'store-reports', label: '9. Báo cáo chi nhánh', icon: FileSpreadsheet },
    { id: 'store-notifications', label: '10. Thông báo', icon: Bell },
  ],
  /** Kế toán (Finance) — xếp theo ĐÚNG QUY TRÌNH tính lương → in phiếu lương:
   *  Đối soát công (2 tab) → Tính lương & bảng tháng (2 tab) → Kỳ lương →
   *  Phiếu lương (ký • gửi • IN) → Thanh toán; cuối là cài đặt (chữ ký / QR ngân hàng / duyệt STK / duyệt Văn Phòng).
   *  Đã gỡ tab trùng lắp: fin-details (gộp vào Phiếu lương), fin-deductions
   *  (gộp vào Tính lương B3), live-map (đã gỡ khỏi hệ thống). */
  FINANCE: [
    { id: 'fin-dashboard', label: '1. Dashboard Tài Chính', icon: DollarSign },
    { id: 'fin-timesheet', label: '2. Đối Soát Công & Bảng Chấm Công', icon: FileSpreadsheet },
    { id: 'fin-bcc', label: '3. Bảng Công Từng Ngày (BCC)', icon: Calendar },
    { id: 'fin-calculate', label: '4. Tính Lương (Công Thức & Nhập Tay)', icon: DollarSign },
    { id: 'fin-payroll-sheet', label: '5. Payment — Bảng Lương Tháng', icon: FileSpreadsheet },
    { id: 'fin-payroll-periods', label: '6. Kỳ Lương (DRAFT → PAID)', icon: Calendar },
    { id: 'fin-payslips', label: '7. Phiếu Lương (Ký • Gửi • In)', icon: CreditCard },
    { id: 'fin-payment', label: '8. Thanh Toán (VietQR)', icon: CheckCircle },
    { id: 'fin-signatures', label: '9. Chữ Ký Mẫu', icon: PenTool },
    { id: 'fin-bank-qr', label: '10. QR Ngân Hàng NV', icon: QrCode },
    { id: 'fin-rate-adjust', label: '11. Điều chỉnh lương ca (từng NV)', icon: Banknote },
    { id: 'bank-changes', label: '12. Duyệt Đổi STK', icon: CreditCard },
    { id: 'office-approvals', label: '13. Duyệt Văn Phòng', icon: FileText },
    { id: 'fin-salary-config', label: '14. Cấu hình Lương CB & Phụ cấp (Theo Khối)', icon: DollarSign },
    { id: 'ev-transport', label: '15. Vận chuyển sữa (EV)', icon: Truck },
  ],
  MARKETING: [
    { id: 'mkt-dashboard', label: '1. Dashboard MKT', icon: Megaphone },
    { id: 'mkt-create-broadcast', label: '2. Tạo thông báo', icon: Plus },
    { id: 'mkt-audiences', label: '3. Nhóm người nhận', icon: Users },
    { id: 'mkt-schedule', label: '4. Lịch phát thông báo', icon: Calendar },
    { id: 'mkt-sent-list', label: '5. Nội dung đã phát', icon: Radio },
    { id: 'mkt-campaigns', label: '6. Notification Campaign', icon: Megaphone },
    { id: 'mkt-media', label: '7. Media', icon: HardDrive },
    { id: 'mkt-tracking', label: '8. Theo dõi gửi', icon: Activity },
    { id: 'mkt-notifications', label: '9. Thông báo hệ thống', icon: Bell },
  ],
};

export interface RoleSubTab { id: string; label: string; icon: any }
export interface RoleTabGroup { id: string; label: string; icon: any; tabs: RoleSubTab[] }

/** CỔNG HR — gom 19 màn hình rời thành 8 NHÓM LỚN theo đúng quy trình nhân sự.
 *  Mỗi nhóm là 1 tab trên sidebar; bên trong chia tab con, mỗi chức năng chỉ
 *  còn đúng 1 tab con (không lặp màn hình). Dữ liệu/realtime giữ nguyên vì các
 *  tab con vẫn dùng chính id màn hình cũ. */
export const HR_TAB_GROUPS: RoleTabGroup[] = [
  {
    id: 'hr-group-dashboard',
    label: '1. Dashboard HR',
    icon: Building2,
    tabs: [{ id: 'hr-dashboard', label: 'Tổng quan nhân sự', icon: Building2 }],
  },
  {
    id: 'hr-group-recruitment',
    label: '2. Tuyển dụng',
    icon: UserCheck,
    tabs: [
      { id: 'hr-candidates', label: 'Ứng viên mới', icon: UserCheck },
      { id: 'hr-interviews', label: 'Phỏng vấn & BOT Zalo', icon: Calendar },
    ],
  },
  {
    id: 'hr-group-staff',
    label: '3. Nhân sự',
    icon: Users,
    tabs: [
      { id: 'hr-probation', label: 'Thử việc', icon: Users },
      { id: 'hr-official', label: 'Chính thức', icon: Users },
      { id: 'hr-blacklist', label: 'Danh sách đen', icon: Ban },
      { id: 'hr-profile', label: 'Hồ sơ nhân viên', icon: IdCard },
    ],
  },
  {
    id: 'hr-group-schedule',
    label: '4. Lịch & Ca',
    icon: Calendar,
    tabs: [
      { id: 'hr-schedule', label: 'Lịch làm việc', icon: Calendar },
      { id: 'hr-leave', label: 'Nghỉ OFF', icon: Clock },
      { id: 'hr-swap', label: 'Đổi ca', icon: RefreshCw },
      { id: 'hr-support', label: 'Chuyển ca hỗ trợ CN', icon: Send },
    ],
  },
  {
    id: 'hr-group-attendance',
    label: '5. Chấm công',
    icon: CheckCircle,
    tabs: [
      { id: 'hr-attendance', label: 'Chấm công', icon: CheckCircle },
      { id: 'hr-adjustments', label: 'Bổ sung / Điều chỉnh công', icon: FileText },
    ],
  },
  {
    id: 'hr-group-evaluation',
    label: '6. TEST & Báo cáo',
    icon: FileCheck,
    tabs: [
      { id: 'hr-tests', label: 'TEST nhân viên', icon: FileCheck },
      { id: 'hr-reports', label: 'Báo cáo HR', icon: FileSpreadsheet },
    ],
  },
  {
    id: 'hr-group-notifications',
    label: '7. Thông báo',
    icon: Bell,
    tabs: [{ id: 'hr-notifications', label: 'Thông báo HR', icon: Bell }],
  },
  {
    id: 'hr-group-admin',
    label: '8. TK & Phê duyệt',
    icon: Shield,
    tabs: [
      { id: 'activation', label: 'PIN & TK Nhân viên', icon: FileCheck },
      { id: 'bank-changes', label: 'Duyệt đổi STK', icon: CreditCard },
      { id: 'office-approvals', label: 'Duyệt Văn Phòng', icon: FileText },
    ],
  },
  {
    id: 'hr-group-transport',
    label: '9. Vận chuyển sữa',
    icon: Truck,
    tabs: [{ id: 'ev-transport', label: 'Quản lý tài xế & GPS', icon: Truck }],
  },
];

/** CỔNG ADMIN — gom 17 màn hình thành 7 NHÓM theo mục đích sử dụng, thay cho
 *  danh sách phẳng 18 tab trước đây: sidebar chỉ còn 7 mục lớn dễ quét mắt,
 *  chức năng chi tiết nằm trong thanh tab con của từng nhóm.
 *
 *  Đã GỠ khỏi ADMIN (giữ nguyên cho HR/Kế toán):
 *   • hr-support     — "Chuyển ca hỗ trợ" (nghiệp vụ HR tại chi nhánh)
 *   • bank-changes   — "Duyệt đổi STK" (nghiệp vụ Kế toán)
 *  Mọi deep-link/tab đã lưu của 2 màn này tự chuyển hướng (xem ADMIN_TAB_ALIASES). */
export const ADMIN_TAB_GROUPS: RoleTabGroup[] = [
  {
    id: 'admin-group-overview',
    label: '1. Tổng quan',
    icon: Building2,
    tabs: [{ id: 'dashboard', label: 'Dashboard hệ thống', icon: Building2 }],
  },
  {
    id: 'admin-group-people',
    label: '2. Nhân sự & Tài khoản',
    icon: Users,
    tabs: [
      { id: 'staff', label: 'Nhân sự', icon: Users },
      { id: 'hr-blacklist', label: 'Danh sách đen', icon: Ban },
      { id: 'accounts', label: 'Tài khoản & PIN', icon: Shield },
      { id: 'branches', label: 'Chi nhánh & Ca', icon: Store },
    ],
  },
  {
    id: 'admin-group-schedule',
    label: '3. Lịch & Ca làm',
    icon: Calendar,
    tabs: [
      { id: 'hr-schedule', label: 'Lịch làm việc', icon: Calendar },
      { id: 'hr-leave', label: 'Nghỉ OFF', icon: Clock },
      { id: 'hr-swap', label: 'Đổi ca', icon: RefreshCw },
    ],
  },
  {
    id: 'admin-group-work',
    label: '4. Công',
    icon: CheckCircle,
    tabs: [
      { id: 'hr-adjustments', label: 'Bổ sung công', icon: FileText },
    ],
  },
  {
    id: 'admin-group-approvals',
    label: '5. Duyệt & Thông báo',
    icon: Bell,
    tabs: [
      { id: 'notify', label: 'Thông báo', icon: Bell },
      { id: 'office-approvals', label: 'Duyệt Văn Phòng', icon: FileText },
      { id: 'policies', label: 'Chính sách', icon: Sliders },
    ],
  },
  {
    id: 'admin-group-system',
    label: '6. Hệ thống & Dữ liệu',
    icon: Database,
    tabs: [
      { id: 'integrations', label: 'Tích hợp & Đồng bộ', icon: Database },
      { id: 'maintenance', label: 'Bảo trì', icon: Activity },
      { id: 'audit', label: 'Nhật ký Audit', icon: FileCheck },
      { id: 'backup', label: 'Sao lưu & Phục hồi', icon: HardDrive },
    ],
  },
  {
    id: 'admin-group-transport',
    label: '7. Vận chuyển sữa',
    icon: Truck,
    tabs: [{ id: 'ev-transport', label: 'Tài xế & Định vị GPS', icon: Truck }],
  },
];

/** Nhóm tab lớn cho từng vai trò (hiện áp dụng cho HR và ADMIN). Vai trò không
 *  có nhóm sẽ render danh sách phẳng ROLE_TABS như cũ. */
export const ROLE_TAB_GROUPS: Record<string, RoleTabGroup[]> = {
  HR: HR_TAB_GROUPS,
  ADMIN: ADMIN_TAB_GROUPS,
};

/** Tìm nhóm lớn đang chứa tab con (dùng cho nav + thanh tab con). */
export function findTabGroup(role: string | undefined, tabId: string): RoleTabGroup | null {
  const groups = role ? ROLE_TAB_GROUPS[role] : undefined;
  if (!groups) return null;
  return groups.find((g) => g.tabs.some((t) => t.id === tabId)) || null;
}

/** Tab con HR -> loại dữ liệu cần tải lại khi mở tab hoặc khi Socket.IO gián đoạn. */
export const HR_ENTITY_BY_TAB: Record<string, string> = {
  'hr-candidates': 'candidates',
  'hr-interviews': 'candidates',
  'hr-schedule': 'schedules',
  'hr-leave': 'leaves',
  'hr-swap': 'schedules',
  'hr-support': 'schedules',
  activation: 'accounts',
  'hr-notifications': 'notifications',
  'hr-tests': 'tests',
  'hr-adjustments': 'adjustments',
  'hr-attendance': 'attendance',
};

/** Báo các tab con tự tải dữ liệu riêng (CustomEvent) khi mở tab / mất socket. */
export function dispatchHrTabReload(tabId: string) {
  try {
    if (tabId === 'hr-leave') window.dispatchEvent(new CustomEvent('ubm:leaves-reload'));
    if (tabId === 'hr-schedule') window.dispatchEvent(new CustomEvent('ubm:schedule-reload'));
    if (tabId === 'hr-adjustments') window.dispatchEvent(new CustomEvent('ubm:adjustments-reload'));
    if (tabId === 'hr-tests') window.dispatchEvent(new CustomEvent('ubm:tests-reload'));
    if (tabId === 'hr-swap' || tabId === 'hr-support') window.dispatchEvent(new CustomEvent('ubm:swaps-reload'));
    if (tabId === 'hr-attendance') window.dispatchEvent(new CustomEvent('ubm:attendance-reload'));
  } catch { /* non-fatal */ }
}


/** Tab FINANCE (Kế toán) tách/đổi tên theo quy trình lương:
 *  ánh xạ id cũ → tab mới để tab đã lưu trong trình duyệt / deep-link không gãy. */
export const FINANCE_TAB_ALIASES: Record<string, string> = {
  'fin-details': 'fin-payslips',       // Chi tiết lương NV đã gộp vào Phiếu lương
  'fin-deductions': 'fin-calculate',   // KPI/Ứng/ĐP nhập tay đã gộp vào Tính lương (B3)
  'live-map': 'fin-dashboard',         // Tab cũ đã gỡ — chuyển về Dashboard
};

/** Tab ADMIN tách đầy đủ (mỗi tab 1 chức năng, nội dung giữ nguyên từng khối):
 *  ánh xạ id tab cũ đã lưu (tab gộp trước đây / toast từ server) về tab mới.
 *  Vai trò khác giữ id cũ nên không ảnh hưởng. */
export const ADMIN_TAB_ALIASES: Record<string, string> = {
  employees: 'staff',
  'hr-official': 'staff',
  'hr-probation': 'staff',
  'internal-accounts': 'accounts',
  activation: 'accounts',
  operations: 'branches',
  system: 'policies',
  safety: 'audit',
  notifications: 'notify',
  // Tab Chấm công đã khóa với Admin — tab cũ đã lưu chuyển về Bổ sung công.
  'hr-attendance': 'hr-adjustments',
  // Các tab Kế toán KHÔNG hiển thị trên ADMIN (chỉ tài khoản FINANCE dùng).
  // Deep-link/tab đã lưu cũ tự chuyển về Dashboard thay vì trắng trang.
  'fin-dashboard': 'dashboard',
  'fin-timesheet': 'dashboard',
  'fin-bcc': 'dashboard',
  'fin-calculate': 'dashboard',
  'fin-payroll-sheet': 'dashboard',
  'fin-payroll-periods': 'dashboard',
  'fin-payslips': 'dashboard',
  'fin-payment': 'dashboard',
  'fin-signatures': 'dashboard',
  'fin-bank-qr': 'dashboard',
  'fin-rate-adjust': 'dashboard',
  // "Cấu hình Lương cơ bản & Phụ cấp — theo Khối" cũng là chức năng Kế toán.
  'fin-salary-config': 'dashboard',
  // Hai màn đã GỠ khỏi cổng ADMIN (chỉ HR/Kế toán dùng): deep-link cũ tự chuyển
  // về màn gần nhất còn tồn tại, không để trắng trang.
  'hr-support': 'hr-schedule',
  'bank-changes': 'dashboard',
  // Tool "Giám sát nhân viên Sale" đã gỡ hoàn toàn — tab đã lưu chuyển về Dashboard.
  'sale-monitor': 'dashboard',
};

/** Tab HR đã gộp/nhóm: `staff` trùng hoàn toàn với `hr-official` nên gỡ khỏi
 *  menu HR, deep-link cũ tự chuyển về đúng màn hình. */
export const HR_TAB_ALIASES: Record<string, string> = {
  staff: 'hr-official',
};

export function resolveAdminTab(role: string | undefined, tabId: string): string {
  if (role === 'ADMIN' && ADMIN_TAB_ALIASES[tabId]) return ADMIN_TAB_ALIASES[tabId];
  if (role === 'FINANCE' && FINANCE_TAB_ALIASES[tabId]) return FINANCE_TAB_ALIASES[tabId];
  if (role === 'HR' && HR_TAB_ALIASES[tabId]) return HR_TAB_ALIASES[tabId];
  return tabId;
}

/** Nav neo trong tab (ADMIN tách tab): cuộn tới từng mục, không cần state dùng chung. */
export function SecNav({ items }: { items: Array<[string, string]> }) {
  return (
    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
      {items.map(([id, label]) => (
        <button
          key={id}
          className="btn-secondary"
          style={{ fontSize: '12px', padding: '6px 12px' }}
          onClick={() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

// Quy chuẩn hiển thị chi nhánh: Khối văn phòng & sales => Trụ sở chính, Xưởng => Củ Chi, Store => theo chi nhánh cụ thể
export function getDisplayBranch(branchId?: string, group?: string): string {
  if (group === 'VAN_PHONG' || group === 'SALE' || branchId === 'VAN_PHONG') {
    return 'Văn Phòng: 10 Đặng Thai Mai (Phú Nhuận)';
  }
  if (group === 'XUONG' || branchId === 'XUONG_SX') {
    return 'Xưởng Sản Xuất (Củ Chi)';
  }
  if (branchId === 'CN130' || branchId === 'CN1') return 'CN1: 130 Vạn Kiếp (Bình Thạnh)';
  if (branchId === 'CN261' || branchId === 'CN2') return 'CN2: 261 Tô Hiến Thành (Q.10)';
  if (branchId === 'CN120' || branchId === 'CN3') return 'CN3: 120 Hoàng Diệu 2 (Thủ Đức)';
  if (branchId === 'CN111' || branchId === 'CN4') return 'CN4: 111 Tôn Đản (Q.4)';
  return branchId || 'Trụ sở chính (10 Đặng Thai Mai)';
}

// Trang xác thực Zalo mobile CŨ (luồng giả đã bỏ): giữ route để mã QR cũ quét vào
// vẫn thấy thông báo hướng dẫn thay vì treo. Luồng thật: quét QR Zalo trực tiếp
// bằng app Zalo trên điện thoại tại tab "Lịch Phỏng Vấn & BOT Zalo".
function ZaloMobileAuthView({ hrName, sessionToken }: { hrName: string; sessionToken: string }) {
  return (
    <div style={{
      minHeight: '100vh',
      backgroundColor: '#F0F9FF',
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      padding: '24px',
      fontFamily: 'Inter, system-ui, -apple-system, sans-serif',
      boxSizing: 'border-box',
    }}>
      <div style={{
        backgroundColor: '#FFFFFF',
        borderRadius: '16px',
        boxShadow: '0 10px 25px rgba(0, 104, 255, 0.12)',
        border: '1.5px solid #F59E0B',
        padding: '28px 20px',
        maxWidth: '420px',
        width: '100%',
        textAlign: 'center',
      }}>
        <div style={{
          width: '64px',
          height: '64px',
          borderRadius: '50%',
          backgroundColor: '#F59E0B',
          color: '#FFF',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          margin: '0 auto 16px',
          fontSize: '20px',
          fontWeight: 900,
        }}>
          Zalo
        </div>

        <h2 style={{ fontSize: '18px', fontWeight: 800, color: '#0F172A', margin: '0 0 6px' }}>
          ỤM BÒ MILK - HR SYSTEM
        </h2>
        <div style={{ fontSize: '13px', color: '#92400E', fontWeight: 700, marginBottom: '18px' }}>
          Luồng xác thực cũ đã ngừng hoạt động
        </div>

        <div style={{
          backgroundColor: '#FFFBEB',
          border: '1px solid #FDE68A',
          borderRadius: '10px',
          padding: '14px',
          textAlign: 'left',
          fontSize: '13px',
          color: '#334155',
          lineHeight: '1.6',
          marginBottom: '20px',
        }}>
          <div>👤 <strong>Tài khoản HR:</strong> {hrName}</div>
          <div>🔑 <strong>Mã phiên cũ:</strong> <code style={{ color: '#92400E', fontWeight: 700 }}>{sessionToken}</code></div>
          <div style={{ marginTop: '8px', fontSize: '12px', color: '#64748B', borderTop: '1px solid #FDE68A', paddingTop: '8px' }}>
            Từ nay kết nối Zalo cá nhân bằng cách <strong>quét mã QR thật bằng app Zalo</strong> ngay tại tab "Lịch Phỏng Vấn & BOT Zalo" trên máy tính. Không cần xác nhận tại trang này nữa — <strong>mời bạn quay lại màn hình máy tính làm việc.</strong>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Lưới chống trắng trang: lỗi render tab nào thì hiện lỗi rõ + nút tải lại, thay vì trắng cả app. */
class RoleViewsErrorBoundary extends React.Component<{ tab: string; children: React.ReactNode }, { error: string | null }> {
  state = { error: null as string | null };
  static getDerivedStateFromError(err: any) {
    return { error: toVietnameseErrorMessage(String(err?.message || err || ''), 'Tab gặp lỗi hiển thị. Vui lòng bấm Thử lại hoặc tải lại trang.') };
  }
  componentDidCatch() { /* đã hiện UI bên dưới */ }
  render() {
    if (this.state.error) {
      return (
        <div style={{ backgroundColor: '#FEF2F2', border: '1.5px solid #FCA5A5', borderRadius: '12px', padding: '24px', textAlign: 'center' }}>
          <div style={{ fontSize: '15px', fontWeight: 800, color: '#991B1B' }}>⚠️ Tab {this.props.tab} gặp lỗi hiển thị</div>
          <div style={{ fontSize: '12px', color: '#991B1B', marginTop: '6px', wordBreak: 'break-word' }}>{this.state.error}</div>
          <div style={{ display: 'flex', gap: '8px', justifyContent: 'center', marginTop: '14px' }}>
            <button className="btn-primary" style={{ fontSize: '12px', padding: '8px 16px' }} onClick={() => this.setState({ error: null })}>Thử lại</button>
            <button className="btn-secondary" style={{ fontSize: '12px', padding: '8px 16px' }} onClick={() => window.location.reload()}>Tải lại trang</button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export function App() {
  // Giao diện sự kiện Cổng Quản Trị Hệ Thống (hỗ trợ đầy đủ 10 chủ đề sự kiện)
  const [adminThemeEvent, setAdminThemeEvent] = useState<string>(() => {
    try {
      const saved = localStorage.getItem('ubm_admin_theme_event');
      return saved && saved !== 'halloween' ? saved : 'standard';
    } catch {
      return 'standard';
    }
  });

  const [adminThemeEnabled, setAdminThemeEnabled] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('ubm_admin_theme_enabled');
      // Mặc định tắt hiệu ứng chuyển động lơ lửng để hệ thống mượt mà, chuyên nghiệp, không giật lag
      return saved === 'true';
    } catch {
      return false;
    }
  });

  // Tự động dọn dẹp cấu hình Halloween cũ lưu trong trình duyệt tránh bóng ma bay lơ lửng gây giật lag
  useEffect(() => {
    try {
      localStorage.removeItem('ubm_halloween_theme');
      const savedEvent = localStorage.getItem('ubm_admin_theme_event');
      if (savedEvent === 'halloween') {
        localStorage.setItem('ubm_admin_theme_event', 'standard');
        setAdminThemeEvent('standard');
        setAdminThemeEnabled(false);
        localStorage.setItem('ubm_admin_theme_enabled', 'false');
      }
    } catch {}
  }, []);

  const applyThemeToDOM = (themeId: string, enabled: boolean) => {
    if (typeof document === 'undefined') return;
    ADMIN_EVENT_THEMES.forEach((t) => {
      document.body.classList.remove(`theme-${t.id}`);
    });
    if (enabled && themeId) {
      document.documentElement.setAttribute('data-theme', themeId);
      document.body.classList.add(`theme-${themeId}`);
    } else {
      document.documentElement.removeAttribute('data-theme');
    }
  };

  const setHalloweenTheme = (val: boolean) => {
    setAdminThemeEnabled(val);
    applyThemeToDOM(adminThemeEvent, val);
  };

  const halloweenTheme = adminThemeEnabled && adminThemeEvent === 'halloween';
  const currentAdminThemeMeta = ADMIN_EVENT_THEMES.find((t) => t.id === adminThemeEvent) || ADMIN_EVENT_THEMES[9];

  useEffect(() => {
    applyThemeToDOM(adminThemeEvent, adminThemeEnabled);
  }, [adminThemeEvent, adminThemeEnabled]);

  const [currentUser, setCurrentUser] = useState<UserProfile | null>(() => {
    try {
      if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('demo') === '1') {
        return {
          id: 'demo-admin',
          fullName: 'Quản Trị Viên (Demo)',
          role: 'ADMIN',
          branchScope: 'ALL',
          permissions: ['ALL'],
        };
      }
      const savedUser = localStorage.getItem('ubm_admin_user');
      const savedToken = localStorage.getItem('ubm_admin_token');
      if (savedUser && savedToken) {
        setAuthToken(savedToken);
        return JSON.parse(savedUser);
      }
    } catch (e) {
      console.error('Failed to parse saved user', e);
    }
    return null;
  });
  const [activeTab, setActiveTab] = useState<string>(() => {
    const savedTab = localStorage.getItem('ubm_active_tab');
    try {
      const savedUser = localStorage.getItem('ubm_admin_user');
      const savedRole: string | undefined = savedUser ? JSON.parse(savedUser)?.role : undefined;
      if (savedTab) {
        const legacy: Record<string, string> = {
          operations: 'branches',
          system: 'policies',
          safety: 'audit',
          // Riêng ADMIN đã khóa tab Chấm công -> chuyển về Bổ sung công.
          // HR vẫn dùng hr-attendance bình thường (tab con nhóm Chấm công).
          ...(savedRole === 'ADMIN' ? { 'hr-attendance': 'hr-adjustments' } : {}),
        };
        return legacy[savedTab]
          || (savedRole === 'ADMIN' ? ADMIN_TAB_ALIASES[savedTab] : undefined)
          || FINANCE_TAB_ALIASES[savedTab]
          || HR_TAB_ALIASES[savedTab]
          || savedTab;
      }
      if (savedRole === 'DIRECTOR') return 'director-payroll';
      if (savedRole === 'IT') return 'internal-workflow';
      if (savedRole === 'ADMIN') return 'dashboard';
      if (savedRole === 'HR') return 'hr-dashboard';
      if (savedRole === 'STORE') return 'store-dashboard';
      if (savedRole === 'FINANCE') return 'fin-dashboard';
      if (savedRole === 'MARKETING') return 'mkt-dashboard';
    } catch {}
    return 'dashboard';
  });
  const [loading, setLoading] = useState(false);
  // Busy từng nút thao tác quản trị (khóa/mở TK, xóa, mở/đóng cổng, bảo trì,
  // snapshot...): bấm là nút đó hiện ⏳ + khóa bấm đúp, các nút khác vẫn dùng được.
  const [adminActionBusy, setAdminActionBusy] = useState<string | null>(null);
  const [errorMsg, setErrorMsgState] = useState<string | null>(null);
  const [successMsg, setSuccessMsgState] = useState<string | null>(null);
  // Bản API đang chạy (so với bản app để biết đã cập nhật chưa)
  const [apiCommit, setApiCommit] = useState<string | null>(null);
  useEffect(() => {
    apiRequest('/version', { _timeoutMs: 4000 } as any).then((v: any) => {
      if (v?.commit) setApiCommit(String(v.commit).slice(0, 7));
    }).catch(() => null);
  }, []);

  // Login Form State
  const [loginUsername, setLoginUsername] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [showServerConfig, setShowServerConfig] = useState(false);
  const [customApiUrl, setCustomApiUrlState] = useState(() => {
    const saved = (localStorage.getItem('ubm_custom_api_url') || '').trim().replace(/\/+$/, '');
    // URL backend Render cũ (đã ngừng sử dụng) thì bỏ, hiển thị mặc định mới (VPS).
    if (saved.includes('.onrender.com')) {
      try { localStorage.removeItem('ubm_custom_api_url'); } catch { /* bỏ qua */ }
      return '';
    }
    return localStorage.getItem('ubm_custom_api_url') || '';
  });

  // 12 Modules States
  const [dashboardStats, setDashboardStats] = useState<any>(null);
  const [internalAccounts, setInternalAccounts] = useState<any[]>([]);
  const [employeeAccounts, setEmployeeAccounts] = useState<any[]>([]);
  const [allEmployees, setAllEmployees] = useState<any[]>([]);
  // Cấu hình LƯƠNG CƠ BẢN + PHỤ CẤP do Kế toán đặt cho từng NV (theo khối) — HR chỉ xem.
  const [salaryConfigs, setSalaryConfigs] = useState<Record<string, { pay_mode?: 'MONTHLY' | 'HOURLY'; base_salary?: number; allowance?: number; updatedAt?: string; updatedByName?: string }>>({});
  const [branches, setBranches] = useState<any[]>([]);
  // Sửa toạ độ GPS cửa hàng ngay trên tab Chi nhánh (ADMIN) — bản đồ GPS dùng trực tiếp.
  const [branchEditId, setBranchEditId] = useState<string | null>(null);
  const [branchEditForm, setBranchEditForm] = useState<{ latitude: string; longitude: string; radius_meters: string; gps_enabled: boolean }>({ latitude: '', longitude: '', radius_meters: '300', gps_enabled: true });
  const [branchEditBusy, setBranchEditBusy] = useState(false);
  // Ẩn/hiện lịch chi nhánh (ngừng hoạt động) — áp dụng realtime toàn hệ thống.
  const [branchVisibilityBusy, setBranchVisibilityBusy] = useState('');
  const [shiftTemplates, setShiftTemplates] = useState<any>({});
  const [policies, setPolicies] = useState<any>({});
  const [systemNotifications, setSystemNotifications] = useState<any[]>([]);
  const [integrationsStatus, setIntegrationsStatus] = useState<any>(null);
  const [maintenance, setMaintenance] = useState<any>({});
  // Giao diện sự kiện cho cổng NV: chọn chủ đề + hẹn giờ bắt đầu/kết thúc.
  const [themeEvent, setThemeEvent] = useState('noel');
  const [themeScheduleEnabled, setThemeScheduleEnabled] = useState(false);
  const [themeStartInput, setThemeStartInput] = useState('');
  const [themeEndInput, setThemeEndInput] = useState('');
  const [maintNow, setMaintNow] = useState(Date.now());
  const [auditLogs, setAuditLogs] = useState<any[]>([]);
  const [backupSnapshots, setBackupSnapshots] = useState<any[]>([]);
  const [systemSettings, setSystemSettings] = useState<any>({});

  // Additional HR/Store/Finance/MKT states
  const [shifts, setShifts] = useState<any[]>([]);
  const [leaves, setLeaves] = useState<any[]>([]);
  const [swaps, setSwaps] = useState<any[]>([]);
  const [candidates, setCandidates] = useState<any[]>([]);
  const [payrollRuns, setPayrollRuns] = useState<any[]>([]);
  // Lượt kích hoạt Báo nghỉ khẩn 1 lần cho NV thử việc: { [employeeId]: { grantedAt, grantedBy, usedAt? } }
  const [emergencyGrants, setEmergencyGrants] = useState<Record<string, any>>({});

  // Live Notifications, Rich Toasts & Audio States (Admin & HR)
  const [liveToasts, setLiveToasts] = useState<LiveToastItem[]>([]);
  const [bellRinging, setBellRinging] = useState(false);
  const [unreadNotifCount, setUnreadNotifCount] = useState(0);
  const [showNotifPopover, setShowNotifPopover] = useState(false);
  const [soundActive, setSoundActive] = useState(isSoundEnabled());

  const addRichToast = (toast: Omit<LiveToastItem, 'id' | 'timestamp'>) => {
    const id = `toast_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`;
    const newToast: LiveToastItem = {
      ...toast,
      // Thông báo realtime có thể chứa mã lỗi/câu tiếng Anh từ backend cũ — luôn
      // hiển thị tiếng Việt cho người dùng.
      message: toast.message ? toVietnameseErrorMessage(toast.message) : toast.message,
      id,
      timestamp: new Date().toISOString(),
      duration: toast.duration || 6000,
    };

    // Phát âm thanh phù hợp (chuông chung: nhạc chuông hệ thống ringtune.mp4)
    if (toast.type === 'CHECKIN' || toast.type === 'CHECKOUT' || toast.type === 'LEAVE' || toast.type === 'SWAP' || toast.type === 'PIN_CHANGED') {
      playNotificationDing();
    } else if (toast.type === 'WARNING') {
      playWarningTone();
    } else {
      playRingtoneFile();
    }

    setLiveToasts((prev) => [newToast, ...prev].slice(0, 5));
    setSystemNotifications((prev) => [
      {
        id,
        title: toast.title,
        message: newToast.message,
        created_at: new Date().toISOString(),
        type: toast.type || 'INFO',
        linkTab: toast.linkTab,
        unread: true,
      },
      ...prev,
    ]);
    setUnreadNotifCount((prev) => prev + 1);
    setBellRinging(true);
    setTimeout(() => setBellRinging(false), 1200);

    setTimeout(() => {
      setLiveToasts((prev) => prev.filter((t) => t.id !== id));
    }, toast.duration || 6000);
  };

  const showToast = (rawMsg: string, type: 'INFO' | 'WARNING' = 'INFO', customTitle?: string) => {
    // Mọi thông báo hiển thị cho Admin/HR đều phải là tiếng Việt — chuẩn hóa cả
    // mã lỗi tiếng Anh lẫn câu lỗi tiếng Anh trước khi phân loại thành công/cảnh báo.
    const msg = toVietnameseErrorMessage(rawMsg);
    // Lỗi backend trả về mã tiếng Anh (ADJUSTMENT_DUPLICATE, GPS_OUT_OF_BOUNDS,
    // SHIFT_NOT_FOUND...) — không chứa chữ "lỗi" nên trước đây render nhầm thành
    // "Thao Tác Thành Công". Nhận diện cả mã lỗi + từ khóa tiếng Anh/tiếng Việt.
    const lower = msg.toLowerCase();
    // Mã lỗi backend toàn chữ hoa (ADJUSTMENT_DUPLICATE, SESSION_EXPIRED...).
    // Loại token chứa số trước (UBM_NV0001, EMP_..., SWP_... là mã đơn/hồ sơ, không phải lỗi).
    const noIds = msg.replace(/\b[A-Z]{2,}_[A-Z0-9_]*(?:\d[A-Z0-9_]*)+\b/g, '');
    const isBackendCode = /[A-Z]{2,}_[A-Z0-9_]{2,}/.test(noIds);
    const enErr = ['fail', 'error', 'forbidden', 'unauthorized', 'denied', 'invalid', 'required', 'timeout', 'exception', 'exceed', 'unavailable', 'missing', 'mismatch', 'conflict', 'duplicat', 'expired', 'not found', 'not_found', 'cannot', "can't", 'could not', 'unable', 'bad request', 'too many', 'out of'];
    // Câu lỗi đã dịch sang tiếng Việt không còn chứa chữ "error" — nhận diện theo
    // từ khóa tiếng Việt để không báo "Thành Công" giả.
    const viErr = ['lỗi', 'thất bại', 'không thể', 'không hợp lệ', 'không đúng', 'không tìm thấy', 'không tồn tại', 'không được', 'không có quyền', 'không còn', 'chưa ', 'sai ', 'hết hạn', 'bị khóa', 'bị trùng', 'bị từ chối', 'từ chối', 'thiếu ', 'vui lòng thử lại', 'vui lòng kiểm tra', 'quá lớn', 'quá nhiều', 'đã tồn tại'];
    const isWarn = msg.includes('⚠️') || lower.includes('lỗi') || type === 'WARNING' || isBackendCode
      || enErr.some(k => lower.includes(k)) || viErr.some(k => lower.includes(k));
    let title = customTitle || (isWarn ? '⚠️ Cảnh Báo Hệ Thống' : '✨ Thao Tác Thành Công');
    if (!customTitle && !isWarn) {
      const lower = msg.toLowerCase();
      if (lower.includes('đồng bộ') || lower.includes('tải và cập nhật')) title = '⚡ Đồng Bộ Google Sheets Thành Công';
      else if (lower.includes('pin')) title = '🔑 Cấp & Gửi PIN Zalo';
      else if (lower.includes('sao lưu') || lower.includes('snapshot')) title = '💾 Bản Sao Lưu Snapshot';
      else if (lower.includes('khôi phục') || lower.includes('phục hồi')) title = '🔄 Phục Hồi Dữ Liệu';
      else if (lower.includes('xóa')) title = '🗑️ Đã Xóa Dữ Liệu';
      else if (lower.includes('bảo trì')) title = '🛠️ Chế Độ Bảo Trì';
      else if (lower.includes('chính sách')) title = '📜 Cập Nhật Chính Sách';
      else if (lower.includes('cấu hình') || lower.includes('cài đặt')) title = '⚙️ Đã Lưu Cấu Hình';
      else if (lower.includes('thông báo') || lower.includes('phát thanh')) title = '📢 Phát Thanh Thông Báo';
    }

    addRichToast({
      title,
      message: msg,
      type: isWarn ? 'WARNING' : type,
      duration: 5000,
    });
  };

  // showToast ở trên được tạo mới mỗi lần App render (App tick 1 giây khi bật
  // lịch giao diện sự kiện). Truyền thẳng xuống view con sẽ làm các `useCallback`
  // phụ thuộc showToast bị tạo lại mỗi giây → `useEffect` refetch liên tục
  // (đã thấy ~3 request/giây cho tab Vận chuyển). Dùng 1 identity ổn định,
  // luôn trỏ tới phiên bản mới nhất qua ref.
  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;
  const stableShowToast = useCallback((m: string) => showToastRef.current(m), []);

  const setErrorMsg = (msg: string | null) => {
    setErrorMsgState(msg);
    if (msg) {
      showToast(msg, 'WARNING');
    }
  };

  const setSuccessMsg = (msg: string | null) => {
    setSuccessMsgState(msg);
    if (msg) {
      showToast(msg, 'INFO');
    }
  };

  // Filters & Search
  const [empSearch, setEmpSearch] = useState('');
  const [empGroupFilter, setEmpGroupFilter] = useState('ALL');
  const [empBranchFilter, setEmpBranchFilter] = useState('ALL');
  const [accountSearch, setAccountSearch] = useState('');

  // Gửi PIN khởi tạo qua Zalo (hàng loạt + từng dòng) + modal tiến trình
  const [showPinModal, setShowPinModal] = useState(false);
  const [pinSending, setPinSending] = useState(false);
  const [pinResults, setPinResults] = useState<any[]>([]);
  const [pinSummary, setPinSummary] = useState<{ sent: number; failed: number; total: number } | null>(null);
  const [sendingSingleId, setSendingSingleId] = useState<string | null>(null);

  // VIP: Admin mở bù cổng đăng ký OFF 2 ngày/tuần (mặc định 30 phút, tự đóng).
  const [manualOff, setManualOff] = useState<any>(null);
  const [manualMinutes, setManualMinutes] = useState(30);
  const [manualTick, setManualTick] = useState(0);
  const fetchManualOff = async () => {
    try {
      const st = await apiRequest('/admin/weekly-off/manual-status');
      setManualOff(st);
    } catch { /* không phải ADMIN hoặc offline */ }
  };

  // PIN được che mặc định ở danh sách; HR bấm "Hiện" mới gọi endpoint reveal
  // (backend ghi audit PIN_VIEWED). Chỉ lưu PIN đã xem trong state phiên này.
  const [revealedPins, setRevealedPins] = useState<Record<string, string>>({});
  const [pinRevealBusy, setPinRevealBusy] = useState<string | null>(null);
  const handleRevealPin = async (item: any) => {
    if (item?.pinCode) {
      setSuccessMsg(`PIN hiện tại của ${item.fullName} (${item.phone}): ${item.pinCode} — đọc cho NV để NV đăng nhập bằng PIN này rồi tự đổi PIN mới (không reset).`);
      return;
    }
    const accountId = String(item?.accountId || '');
    if (!accountId || !item?.hasRealAccount) {
      setErrorMsg('Tài khoản này chưa có mã PIN để xem.');
      return;
    }
    if (revealedPins[accountId]) {
      setSuccessMsg(`PIN hiện tại của ${item.fullName} (${item.phone}): ${revealedPins[accountId]} — đọc cho NV để NV tự đổi PIN mới (không reset).`);
      return;
    }
    setPinRevealBusy(accountId);
    try {
      const res: any = await apiRequest(`/admin/employee-accounts/${encodeURIComponent(accountId)}/pin`);
      const pin = String(res?.pin_code || '');
      if (!pin) throw new Error('Tài khoản chưa có PIN để xem.');
      setRevealedPins(prev => ({ ...prev, [accountId]: pin }));
      setSuccessMsg(`PIN hiện tại của ${item.fullName} (${item.phone}): ${pin} — đọc cho NV để NV đăng nhập bằng PIN này rồi tự đổi PIN mới (không reset).`);
    } catch (err: any) {
      setErrorMsg(getErrorCode(err) === 'PIN_NOT_AVAILABLE'
        ? 'Tài khoản đang bị khóa hoặc chưa có PIN. Mở khóa tài khoản để cấp PIN khởi tạo mới.'
        : (err?.message || 'Không xem được PIN. Vui lòng thử lại.'));
    } finally {
      setPinRevealBusy(null);
    }
  };
  const handleHidePin = (accountId: string) => {
    setRevealedPins(prev => {
      const next = { ...prev };
      delete next[accountId];
      return next;
    });
  };
  // ĐÃ BỎ reset PIN (vận hành 2026-10): NV tự đổi từ PIN cũ trong kỳ 1-5.
  // HR quên PIN -> bấm "Hiện" để xem PIN hiện tại (ghi audit), không cấp mới.
  const handleResetPin = async (item: any) => {
    await handleRevealPin(item);
  };

  // Modals
  const [showNewAdminModal, setShowNewAdminModal] = useState(false);
  const [newAdminForm, setNewAdminForm] = useState({
    username: '',
    full_name: '',
    role: 'STORE',
    branch_scope: 'CN130',
    password: 'password123',
  });

  const [showBroadcastModal, setShowBroadcastModal] = useState(false);
  const [broadcastForm, setBroadcastForm] = useState({
    title: '',
    summary: '',
    severity: 'SYSTEM',
    recipientIds: 'ALL',
  });
  // SaydiVoice: chọn giọng + nghe thử + tự tạo MP3 khi gửi thông báo phát thanh.
  const [saydiVoiceConfig, setSaydiVoiceConfig] = useState<{
    enabled: boolean;
    defaultVoiceId: string;
    voices: any[];
    message?: string;
  }>({ enabled: false, defaultVoiceId: 'vi-adam', voices: [] });
  const [broadcastVoiceEnabled, setBroadcastVoiceEnabled] = useState(true);
  const [broadcastVoiceId, setBroadcastVoiceId] = useState('vi-adam');
  const [broadcastVoiceText, setBroadcastVoiceText] = useState('');
  const [saydiVoiceLoading, setSaydiVoiceLoading] = useState(false);
  const [voicePreviewBusy, setVoicePreviewBusy] = useState(false);
  const voicePreviewAudioRef = useRef<HTMLAudioElement | null>(null);

  // Sub-tabs for Module 3: PIN & Tài Khoản Nhân Viên (Mặc định 'ALL' để luôn hiển thị đầy đủ nhân sự hệ thống)
  const [activationSubTab, setActivationSubTab] = useState<'ALL' | 'PROBATION' | 'OFFICIAL' | 'VAN_PHONG' | 'XUONG' | 'SALE'>('ALL');
  // Lọc nhanh chỉ hiện các hồ sơ đang dùng chung SĐT (nút "Quét SĐT trùng").
  const [onlyDuplicatePhones, setOnlyDuplicatePhones] = useState(false);

  // Modal & Form for Module 4: Thêm Hồ Sơ Nhân Viên Mới (Ràng buộc: UBM_NV0000 random từ 0000 đến 9999)
  // Đầy đủ thông tin 1 NV mới: Cá nhân — Công việc (khối/chi nhánh) — Ngân hàng — Lương (LCB + phụ cấp).
  // Lương CHỈ Admin được nhập lúc tạo; HR thấy read-only — Kế toán cấu hình sau ở tab "Cấu hình Lương CB & Phụ cấp".
  const [showNewEmpModal, setShowNewEmpModal] = useState(false);
  const generateRandomEmployeeCode = () => {
    const digits = Math.floor(Math.random() * 10000).toString().padStart(4, '0');
    return `UBM_NV${digits}`;
  };
  const emptyNewEmpForm = () => ({
    employeeCode: generateRandomEmployeeCode(),
    fullName: '',
    phone: '',
    gender: 'NAM',
    birthDate: '',
    idCardNumber: '',
    email: '',
    group: 'STORE',
    branchId: 'CN130',
    employmentStatus: 'PRE_ONBOARDING',
    startDate: new Date().toISOString().split('T')[0],
    bankName: '',
    bankAccount: '',
    bankHolder: '',
    baseSalary: '',
    allowance: '',
  });
  const [newEmpForm, setNewEmpForm] = useState(emptyNewEmpForm());

  const handleCreateEmployee = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^UBM_NV\d{4}$/.test(newEmpForm.employeeCode)) {
      setErrorMsg('Mã nhân viên bắt buộc phải đúng định dạng UBM_NV0000 (random 0000 đến 9999)');
      return;
    }
    if (!newEmpForm.fullName.trim()) {
      setErrorMsg('Vui lòng nhập họ và tên nhân viên');
      return;
    }
    if (!newEmpForm.phone.trim()) {
      setErrorMsg('Vui lòng nhập số điện thoại');
      return;
    }
    const phoneDigits = newEmpForm.phone.replace(/\D/g, '');
    if (phoneDigits.length < 9 || phoneDigits.length > 11) {
      setErrorMsg(`Số điện thoại '${newEmpForm.phone.trim()}' không hợp lệ (cần 9-11 chữ số)!`);
      return;
    }
    try {
      const finalBranch = (newEmpForm.group === 'VAN_PHONG' || newEmpForm.group === 'SALE')
        ? 'VAN_PHONG'
        : (newEmpForm.group === 'XUONG' ? 'XUONG_SX' : newEmpForm.branchId);

      // "Chính thức (Lương cơ bản)" chỉ là lựa chọn của form — trạng thái lưu
      // xuống hệ thống vẫn là OFFICIAL, kèm hình thức lương MONTHLY để Kế toán
      // cấu hình LCB + phụ cấp. Với Sale/Xưởng chọn "Lương 25.500 đ/h" thì lưu
      // HOURLY để không bị mặc định của khối ghi đè.
      const isMonthlyOfficial = newEmpForm.employmentStatus === 'OFFICIAL_MONTHLY';
      const explicitPayMode = isMonthlyOfficial
        ? 'MONTHLY'
        : (newEmpForm.employmentStatus === 'OFFICIAL' && (newEmpForm.group === 'SALE' || newEmpForm.group === 'XUONG'))
          ? 'HOURLY'
          : undefined;

      const createdCode = newEmpForm.employeeCode;
      const created = await apiRequest('/employees', {
        method: 'POST',
        body: JSON.stringify({
          fullName: newEmpForm.fullName.trim(),
          phone: newEmpForm.phone.trim(),
          branchId: finalBranch,
          employmentStatus: isMonthlyOfficial ? 'OFFICIAL' : newEmpForm.employmentStatus,
          group: newEmpForm.group,
          employeeCode: newEmpForm.employeeCode,
          gender: newEmpForm.gender,
          birthDate: newEmpForm.birthDate || undefined,
          idCardNumber: newEmpForm.idCardNumber.trim() || undefined,
          email: newEmpForm.email.trim() || undefined,
          startDate: newEmpForm.startDate || undefined,
          bankName: newEmpForm.bankName.trim() || undefined,
          bankAccount: newEmpForm.bankAccount.trim() || undefined,
          bankHolder: newEmpForm.bankHolder.trim() || undefined,
          ...(explicitPayMode ? { payMode: explicitPayMode } : {}),
          // Lương: chỉ Admin được đặt khi tạo — HR gửi lên server cũng bỏ qua.
          ...(currentUser?.role === 'ADMIN' ? {
            baseSalary: newEmpForm.baseSalary === '' ? undefined : Math.max(0, Math.floor(Number(newEmpForm.baseSalary) || 0)),
            allowance: newEmpForm.allowance === '' ? undefined : Math.max(0, Math.floor(Number(newEmpForm.allowance) || 0)),
          } : {}),
        }),
      });
      // Chèn tức thì vào danh sách (khỏi chờ tải lại) — server đã trả kèm account + PIN.
      const newEmp = (created as any)?.result?.employee_id ? (created as any).result : (created as any)?.employee;
      const newAcc = (created as any)?.account;
      if (newEmp?.employee_id) {
        setAllEmployees((prev: any[]) => [newEmp, ...prev.filter(e => e.employee_id !== newEmp.employee_id)]);
      }
      if (newAcc?.account_id) {
        setEmployeeAccounts((prev: any[]) => [newAcc, ...prev.filter(a => a.account_id !== newAcc.account_id)]);
      }
      setShowNewEmpModal(false);
      setNewEmpForm(emptyNewEmpForm());
      setSuccessMsg(`Đã tạo ${createdCode}! Đang đồng bộ Google Sheets...`);
      // Poll xác nhận đã ghi Sheets (không chặn UI) — xong báo khớp 100%.
      (async () => {
        for (let i = 0; i < 8; i++) {
          await new Promise(r => setTimeout(r, 1500));
          try {
            const st = await apiRequest('/admin/sync-status');
            if (st && st.pendingWrites === 0) {
              setSuccessMsg(`✅ ${createdCode} đã ghi Google Sheets! Web và Sheet khớp 100%.`);
              setTimeout(() => setSuccessMsg(null), 4000);
              return;
            }
          } catch { /* thử lại vòng sau */ }
        }
      })();
      await loadAllData();
    } catch (err: any) {
      setErrorMsg(err.message);
    }
  };

  // Gửi PIN khởi tạo qua Zalo cá nhân HR (bulk cho NV chưa đổi PIN hoặc 1 tài khoản).
  // Lưu ý: activationDataList khai báo phía dưới nên chỉ truy cập trong handler (runtime), không tính ở đây.
  const handleBulkSendPin = async (accountIds?: string[]) => {
    const targets = accountIds && accountIds.length > 0
      ? accountIds
      : activationDataList.filter(i => i.pinMustChange && i.hasPin && i.hasRealAccount).map(i => i.accountId);
    if (targets.length === 0) {
      setErrorMsg('Không có nhân viên nào còn PIN khởi tạo chưa gửi!');
      return;
    }
    if (targets.length === 1) setSendingSingleId(targets[0]);
    setPinSending(true);
    setShowPinModal(true);
    setPinResults([]);
    setPinSummary(null);
    try {
      const res = await apiRequest('/admin/employee-accounts/send-pin-zalo', {
        method: 'POST',
        body: JSON.stringify(accountIds && accountIds.length > 0 ? { accountIds: targets } : { allPending: true }),
      });
      setPinResults(res.results || []);
      setPinSummary({ sent: res.sent || 0, failed: res.failed || 0, total: res.total || 0 });
      if ((res.sent || 0) > 0) {
        setSuccessMsg(`Đã gửi ${res.sent}/${res.total} mã PIN qua Zalo!${(res.failed || 0) > 0 ? ` ${res.failed} ca lỗi (xem chi tiết).` : ''}`);
      } else {
        setErrorMsg(res.message || 'Không gửi được ca nào — kiểm tra Zalo đã kết nối và kết bạn.');
      }
      await loadAllData();
    } catch (err: any) {
      setErrorMsg(getErrorCode(err) === 'ZALO_NOT_CONNECTED'
        ? 'Zalo cá nhân HR chưa kết nối! Vào tab Zalo quét QR đăng nhập trước khi gửi PIN.'
        : (err.message || 'Gửi mã PIN thất bại. Vui lòng thử lại.'));
      setShowPinModal(true);
    } finally {
      setPinSending(false);
      setSendingSingleId(null);
    }
  };

  // Handle Login
  const handleLogin = async (e?: React.FormEvent, customUser?: string, customPass?: string) => {
    if (e) e.preventDefault();
    setLoading(true);
    setLoginError(null);
    const u = customUser || loginUsername;
    const p = customPass || loginPassword;

    try {
      const res = await apiRequest('/auth/admin/login', {
        method: 'POST',
        body: JSON.stringify({ username: u, password: p }),
      });

      setAuthToken(res.token);
      setCurrentUser(res.user);
      setRevealedPins({});
      localStorage.setItem('ubm_admin_token', res.token);
      localStorage.setItem('ubm_admin_user', JSON.stringify(res.user));
      if (res.refreshToken) {
        try { localStorage.setItem('ubm_admin_refresh', res.refreshToken); } catch {}
      }

      // Reset active tab to default for role
      let initialTab = 'dashboard';
      if (res.user.role === 'DIRECTOR') initialTab = 'director-payroll';
      else if (res.user.role === 'IT') initialTab = 'internal-workflow';
      else if (res.user.role === 'ADMIN') initialTab = 'dashboard';
      else if (res.user.role === 'HR') initialTab = 'hr-dashboard';
      else if (res.user.role === 'STORE') initialTab = 'store-dashboard';
      else if (res.user.role === 'FINANCE') initialTab = 'fin-dashboard';
      else if (res.user.role === 'MARKETING') initialTab = 'mkt-dashboard';
      setActiveTab(initialTab);
      localStorage.setItem('ubm_active_tab', initialTab);

      await loadAllData(res.user);
      setSuccessMsg(`Đăng nhập thành công với vai trò: ${res.user.role}`);
      setTimeout(() => setSuccessMsg(null), 3000);
    } catch (err: any) {
      const code = getErrorCode(err);
      setLoginError(code === 'INVALID_CREDENTIALS'
        ? 'Tên đăng nhập hoặc mật khẩu không chính xác. Vui lòng kiểm tra lại!'
        : code === 'ACCOUNT_LOCKED'
          ? 'Tài khoản này đã bị khóa. Vui lòng liên hệ quản trị viên hệ thống để mở khóa!'
          : toVietnameseErrorMessage(err?.message, 'Đăng nhập thất bại. Vui lòng thử lại!'));
    } finally {
      setLoading(false);
    }
  };

  // Handle Logout
  const handleLogout = () => {
    staticDataLoadedRef.current = false;
    setAuthToken('');
    setCurrentUser(null);
    setRevealedPins({});
    localStorage.removeItem('ubm_admin_token');
    localStorage.removeItem('ubm_admin_refresh');
    localStorage.removeItem('ubm_admin_user');
    localStorage.removeItem('ubm_active_tab');
    setSuccessMsg('Đã đăng xuất khỏi hệ thống.');
    setTimeout(() => setSuccessMsg(null), 3000);
  };

  // Switch Role Helper (For Quick Testing & Role Preview)
  const switchRole = async (roleName: string) => {
    staticDataLoadedRef.current = false;
    let username = 'admin';
    let password = 'Nguyenthanhthien@9999';
    if (roleName === 'HR') { username = 'hr_lead'; password = 'hr123'; }
    else if (roleName === 'STORE') { username = 'store_130'; password = 'store123'; }
    else if (roleName === 'FINANCE') { username = 'finance_lead'; password = 'fin123'; }
    else if (roleName === 'MARKETING') { username = 'mkt_lead'; password = 'mkt123'; }

    setLoginUsername(username);
    setLoginPassword(password);
    await handleLogin(undefined, username, password);
  };

  // Gộp bão realtime từ Google Sheets (mỗi check-in 15s/lần đổi hash):
  // map tab Sheets vừa đổi → đúng nhóm entity cần tải lại, tránh loadAllData 12+ API
  // gây re-render toàn app + mất focus ô kế toán đang gõ.
  const entitiesForSheetTabs = (tabs?: string[]): string[] => {
    const t = (tabs || []).map(x => String(x).toUpperCase());
    const out = new Set<string>();
    const has = (re: RegExp) => t.some(x => re.test(x));
    if (has(/CAU_HINH|MAINTENANCE|THEME|BAO_TRI/)) out.add('config');
    if (has(/NHAN_VIEN|HO_SO|EMPLOYEE|STAFF|PROBATION|OFFICIAL/)) out.add('employees');
    if (has(/PHAN_CONG_CA|SHIFT|SCHEDULE|LICH_LAM|XEP_CA/)) out.add('schedules');
    if (has(/DIEM_DANH|CHAM_CONG|ATTENDANCE|CHECK/)) out.add('attendance');
    if (has(/NGHI_PHEP|LEAVE|OFF/)) out.add('leaves');
    if (has(/DOI_CA|SWAP/)) out.add('swaps');
    if (has(/PAYROLL|LUONG|KY_LUONG|PHIEU_LUONG|DULIEU_LUONG|BCC|PAYMENT/)) out.add('payroll');
    if (has(/TAI_KHOAN|ACCOUNT|INTERNAL/)) out.add('accounts');
    if (has(/THONG_BAO|NOTIF/)) out.add('notifications');
    if (has(/UNG_VIEN|CANDIDATE|TUYEN|PHONG_VAN/)) out.add('candidates');
    if (has(/TEST/)) out.add('tests');
    // Tab lạ → chỉ đồng bộ nhân sự + thống kê (nhẹ) thay vì toàn bộ app
    if (out.size === 0) { out.add('employees'); }
    return [...out];
  };

  // Cờ đánh dấu đã tải các dữ liệu cấu hình ít thay đổi (tránh bắn lại 17 API mỗi khi có realtime event)
  const staticDataLoadedRef = useRef(false);

  // Tải cấu hình lương (LCB + phụ cấp) — vai trò không có quyền xem sẽ bị 403 và giữ nguyên map rỗng.
  const refreshSalaryConfigs = async () => {
    try {
      const res: any = await apiRequest('/salary-config');
      setSalaryConfigs(res?.configs && typeof res.configs === 'object' ? res.configs : {});
    } catch { /* không có quyền / lỗi mạng — bỏ qua */ }
  };

  const loadAllData = async (user = currentUser, forceAll = false) => {
    if (!user) return;
    try {
      // 1. Nhóm dữ liệu động vận hành (luôn đồng bộ khi có event nghiệp vụ)
      const tasks: Promise<any>[] = [
        apiRequest('/admin/dashboard/stats').then(stats => { if (stats) setDashboardStats(stats); }).catch(() => null),
        apiRequest('/schedules').then(sList => { if (Array.isArray(sList)) setShifts(sList); }).catch(() => null),
        apiRequest('/leave-requests').then(lList => { if (Array.isArray(lList)) setLeaves(lList); }).catch(() => null),
      ];

      // Thông báo hệ thống: backend chỉ cho ADMIN/HR/MARKETING -> không gọi cho STORE/FINANCE (tránh 403).
      if (['DIRECTOR', 'ADMIN', 'HR', 'MARKETING'].includes(user.role)) {
        tasks.push(
          apiRequest('/admin/notifications').then(notifs => setSystemNotifications(notifs || [])).catch(() => null),
        );
      }

      // 2. Dữ liệu động theo vai trò người dùng
      if (['ADMIN', 'HR'].includes(user.role)) {
        tasks.push(
          apiRequest('/admin/employee-accounts').then(eAccs => setEmployeeAccounts(eAccs || [])).catch(() => null),
          apiRequest('/applications').then(cList => setCandidates(cList || [])).catch(() => null),
          apiRequest('/admin/emergency-leave/grants').then((g: any) => setEmergencyGrants(g?.grants || {})).catch(() => null),
        );
      }

      if (['DIRECTOR', 'ADMIN', 'HR', 'STORE', 'FINANCE'].includes(user.role)) {
        tasks.push(
          apiRequest('/employees').then(emps => setAllEmployees(emps || [])).catch(() => null),
        );
        if (['DIRECTOR', 'ADMIN', 'HR', 'FINANCE'].includes(user.role)) {
          tasks.push(refreshSalaryConfigs());
        }
      }
      if (['ADMIN', 'HR', 'STORE'].includes(user.role)) {
        tasks.push(
          apiRequest('/swap-requests').then(sList => setSwaps(sList || [])).catch(() => null),
        );
      }

      if (user.role === 'ADMIN') {
        tasks.push(
          apiRequest('/admin/internal-accounts').then(iAccs => setInternalAccounts(iAccs || [])).catch(() => null),
        );
      }

      if (['ADMIN', 'FINANCE'].includes(user.role)) {
        tasks.push(
          apiRequest('/payroll/runs').then(pList => setPayrollRuns(pList || [])).catch(() => null),
        );
      }

      // 3. Dữ liệu cấu hình hệ thống tĩnh (chỉ tải lần đầu khi đăng nhập hoặc khi forceAll = true)
      // NGOẠI LỆ: trạng thái bảo trì luôn tải mới mỗi lần (rẻ, 1 request) để công
      // tắc BẬT/TẮT không bao giờ hiển thị sai vì cache tĩnh sau reload.
      tasks.push(
        apiRequest('/admin/maintenance').then(mData => setMaintenance(mData || {})).catch(() => null),
      );
      if (!staticDataLoadedRef.current || forceAll) {
        tasks.push(
          apiRequest('/admin/branches').then(bList => setBranches(bList || [])).catch(() => null),
          apiRequest('/admin/shift-templates').then(sTemplates => setShiftTemplates(sTemplates || {})).catch(() => null),
          apiRequest('/admin/policies').then(pData => setPolicies(pData || {})).catch(() => null),
          apiRequest('/admin/system-settings').then(sSettings => setSystemSettings(sSettings || {})).catch(() => null),
        );
        if (user.role === 'ADMIN') {
          tasks.push(
            apiRequest('/admin/integrations/status').then(integ => setIntegrationsStatus(integ)).catch(() => null),
            apiRequest('/admin/backup/snapshots').then(snaps => setBackupSnapshots(snaps || [])).catch(() => null),
          );
        }
        if (['ADMIN', 'HR'].includes(user.role)) {
          tasks.push(
            apiRequest('/admin/audit').then(logs => setAuditLogs(logs || [])).catch(() => null),
          );
        }
        staticDataLoadedRef.current = true;
      }

      // Tải song song toàn bộ dữ liệu, hoàn tất nhanh gấp 5-10 lần tải tuần tự
      await Promise.allSettled(tasks);
    } catch (err: any) {
      console.error('Error loading data:', err);
    }
  };

  // Tải lại ĐÚNG nhóm dữ liệu vừa đổi (thay vì gọi cả loadAllData 10 API):
  // giữ realtime nhanh như socket, không giật toàn bộ dashboard mỗi sự kiện.
  // entity='all' → map tab Sheets vừa đổi sang ĐÚNG nhóm entity, KHÔNG full-reload.
  const reloadEntity = async (entity?: string, user = currentUser, changedTabs?: string[]) => {
    if (!user) return;
    if (entity === 'all') {
      const ents = entitiesForSheetTabs(changedTabs);
      for (const e of ents) {
        // 'config' cần cấu hình tĩnh → reload đầy đủ (hiếm khi đổi)
        if (e === 'config') { await loadAllData(user, true); return; }
        await reloadEntity(e, user);
      }
      return;
    }
    const tasks: Promise<any>[] = [];
    const add = (p: Promise<any>) => { tasks.push(p.catch(() => null)); };
    const wantEmployees = ['DIRECTOR', 'ADMIN', 'HR', 'STORE', 'FINANCE'].includes(user.role);
    const wantAccounts = ['ADMIN', 'HR'].includes(user.role);
    switch (entity) {
      case 'employees':
        if (wantEmployees) add(apiRequest('/employees').then(emps => setAllEmployees(Array.isArray(emps) ? emps : [])).catch(() => null));
        if (['DIRECTOR', 'ADMIN', 'HR', 'FINANCE'].includes(user.role)) add(refreshSalaryConfigs());
        if (wantAccounts) add(apiRequest('/admin/employee-accounts').then(eAccs => setEmployeeAccounts(eAccs || [])).catch(() => null));
        add(apiRequest('/admin/dashboard/stats').then(stats => { if (stats) setDashboardStats(stats); }).catch(() => null));
        break;
      case 'accounts':
        if (wantAccounts) add(apiRequest('/admin/employee-accounts').then(eAccs => setEmployeeAccounts(eAccs || [])).catch(() => null));
        if (user.role === 'ADMIN') add(apiRequest('/admin/internal-accounts').then(iAccs => setInternalAccounts(iAccs || [])).catch(() => null));
        break;
      case 'schedules':
        add(apiRequest('/schedules').then(sList => { if (Array.isArray(sList)) setShifts(sList); }).catch(() => null));
        if (['ADMIN', 'HR', 'STORE'].includes(user.role)) add(apiRequest('/swap-requests').then(sList => setSwaps(sList || [])).catch(() => null));
        break;
      case 'leaves':
        add(apiRequest('/leave-requests').then(lList => { if (Array.isArray(lList)) setLeaves(lList); }).catch(() => null));
        break;
      case 'swaps':
        if (['ADMIN', 'HR', 'STORE'].includes(user.role)) add(apiRequest('/swap-requests').then(sList => setSwaps(sList || [])).catch(() => null));
        break;
      case 'candidates':
        if (wantAccounts) add(apiRequest('/applications').then(cList => setCandidates(cList || [])).catch(() => null));
        break;
      case 'payroll':
      case 'payslips':
        if (['ADMIN', 'FINANCE'].includes(user.role)) add(apiRequest('/payroll/runs').then(pList => setPayrollRuns(pList || [])).catch(() => null));
        break;
      case 'notifications':
        if (['DIRECTOR', 'ADMIN', 'HR', 'MARKETING'].includes(user.role)) add(apiRequest('/admin/notifications').then(notifs => setSystemNotifications(notifs || [])).catch(() => null));
        break;
      case 'attendance':
      case 'adjustments':
      case 'tests':
      case 'me':
      case 'emergency_leave':
      case 'shift-rereg':
      case 'bank_change':
      case 'theme_schedule':
      case 'interview-draft':
      case 'config-static':
        // Các tab tự tải qua CustomEvent tương ứng (ubm:*-reload) — không cần
        // gọi lại toàn bộ dashboard.
        break;
      case 'config':
        await loadAllData(user, true);
        return;
      default:
        // Entity không rõ: chỉ đồng bộ nhẹ (dashboard + nhân sự) — KHÔNG full-reload app.
        if (['DIRECTOR', 'ADMIN', 'HR', 'STORE', 'FINANCE'].includes(user.role)) {
          add(apiRequest('/employees').then(emps => setAllEmployees(Array.isArray(emps) ? emps : [])).catch(() => null));
        }
        add(apiRequest('/admin/dashboard/stats').then(stats => { if (stats) setDashboardStats(stats); }).catch(() => null));
        break;
    }
    await Promise.allSettled(tasks);
  };

  // Realtime chi nhánh: mọi thay đổi (ẩn/hiện trên bản đồ, toạ độ, thêm mới) đều
  // phát 'ubm:branches-reload' → tải lại danh sách chi nhánh dùng chung cho MỌI
  // tab (Chi nhánh & Ca, dropdown chi nhánh ở Nhân sự/Lịch, bản đồ GPS...).
  useEffect(() => {
    let timer: any = null;
    const onBranchesReload = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        apiRequest('/admin/branches')
          .then(bList => { if (Array.isArray(bList)) setBranches(bList); })
          .catch(() => null);
      }, 120);
    };
    window.addEventListener('ubm:branches-reload', onBranchesReload);
    return () => {
      window.removeEventListener('ubm:branches-reload', onBranchesReload);
      if (timer) clearTimeout(timer);
    };
  }, []);

  // Synchronize active tab to localStorage whenever it changes
  useEffect(() => {
    if (activeTab) {
      localStorage.setItem('ubm_active_tab', activeTab);
    }
  }, [activeTab]);

  // Vào tab PV/ứng viên: lấy lại các lịch đã đăng ký để hiển thị ngay
  // (bù khi socket ngủ — danh sách ứng viên chỉ tải ở login + realtime).
  useEffect(() => {
    if (!currentUser) return;
    if (!['ADMIN', 'HR'].includes(currentUser?.role || '')) return;
    if (activeTab !== 'hr-interviews' && activeTab !== 'hr-candidates') return;
    apiRequest('/applications').then(cList => setCandidates(Array.isArray(cList) ? cList : [])).catch(() => null);
  }, [activeTab]);

  // Kế toán lưu cấu hình lương (LCB + phụ cấp) → tải lại để cột lương trong tab Nhân sự cập nhật ngay.
  useEffect(() => {
    const handler = () => { refreshSalaryConfigs(); };
    window.addEventListener('ubm:salary-config-saved', handler);
    return () => window.removeEventListener('ubm:salary-config-saved', handler);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Tab đã lưu có thể không còn tồn tại (VD tab bị gỡ bỏ/gộp) -> về tab đầu của vai trò.
  useEffect(() => {
    const tabs = ROLE_TABS[currentUser?.role || 'ADMIN'] || [];
    if (activeTab && tabs.length > 0 && !tabs.some(t => t.id === activeTab)) {
      setActiveTab(tabs[0].id);
    }
  }, [activeTab, currentUser?.role]);

  // Chuyển tab có phân giải id cũ (thông báo/toast từ server còn trỏ tab trước khi gộp).
  const goTab = (tabId: string) => {
    setActiveTab(resolveAdminTab(currentUser?.role, tabId));
  };

  // Đồng bộ lựa chọn/lịch giao diện sự kiện từ server (không ghi đè khi đang gõ
  // vì effect chỉ phụ thuộc đúng các trường lịch đã lưu).
  useEffect(() => {
    const savedEvent = String(maintenance?.theme_event || '');
    setThemeEvent(ADMIN_EVENT_THEMES.some((t) => t.id === savedEvent) ? savedEvent : 'noel');
    setThemeScheduleEnabled(!!maintenance?.theme_schedule_enabled);
    setThemeStartInput(toLocalDatetimeInput(maintenance?.theme_start_at));
    setThemeEndInput(toLocalDatetimeInput(maintenance?.theme_end_at));
  }, [
    maintenance?.theme_event,
    maintenance?.theme_schedule_enabled,
    maintenance?.theme_start_at,
    maintenance?.theme_end_at,
  ]);

  // Đồng bộ trạng thái giao diện sự kiện Admin từ cấu hình server nếu có lưu
  useEffect(() => {
    if (maintenance?.admin_theme_enabled !== undefined) {
      const sEnabled = !!maintenance.admin_theme_enabled;
      const sEvent = maintenance.admin_theme_event || adminThemeEvent;
      setAdminThemeEnabled(sEnabled);
      if (maintenance.admin_theme_event) {
        setAdminThemeEvent(maintenance.admin_theme_event);
      }
      applyThemeToDOM(sEvent, sEnabled);
      try {
        localStorage.setItem('ubm_admin_theme_enabled', String(sEnabled));
        if (maintenance.admin_theme_event) {
          localStorage.setItem('ubm_admin_theme_event', maintenance.admin_theme_event);
        }
      } catch {}
    } else if (maintenance?.admin_halloween_theme !== undefined) {
      const sHalloween = !!maintenance.admin_halloween_theme;
      setAdminThemeEnabled(sHalloween);
      if (sHalloween) {
        setAdminThemeEvent('halloween');
      }
      applyThemeToDOM('halloween', sHalloween);
      try {
        localStorage.setItem('ubm_admin_theme_enabled', String(sHalloween));
        localStorage.setItem('ubm_admin_theme_event', 'halloween');
      } catch {}
    }
  }, [maintenance?.admin_theme_enabled, maintenance?.admin_theme_event, maintenance?.admin_halloween_theme]);

  // Đồng hồ đếm ngược chỉ chạy khi có lịch sự kiện đang bật.
  useEffect(() => {
    if (!maintenance?.theme_schedule_enabled) return;
    setMaintNow(Date.now());
    const t = setInterval(() => setMaintNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [maintenance?.theme_schedule_enabled]);

  // Trạng thái lịch giao diện sự kiện đã lưu (dùng chung cho badge + đếm ngược).
  const themeScheduleStartMs = maintenance?.theme_start_at ? Date.parse(maintenance.theme_start_at) : NaN;
  const themeScheduleEndMs = maintenance?.theme_end_at ? Date.parse(maintenance.theme_end_at) : NaN;
  const themeSchedulePhase: 'off' | 'upcoming' | 'active' | 'expired' =
    !maintenance?.theme_schedule_enabled ||
    !Number.isFinite(themeScheduleStartMs) ||
    !Number.isFinite(themeScheduleEndMs) ||
    themeScheduleEndMs <= themeScheduleStartMs
      ? 'off'
      : maintNow < themeScheduleStartMs
        ? 'upcoming'
        : maintNow >= themeScheduleEndMs
          ? 'expired'
          : 'active';
  const selectedAdminTheme = ADMIN_EVENT_THEMES.find((t) => t.id === themeEvent) || ADMIN_EVENT_THEMES[0];

  // Hiệu ứng âm thanh micro-click cho mọi nút bấm chức năng của Admin & HR
  useEffect(() => {
    const handleGlobalButtonClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      const btn = target.closest('button, .btn-primary, .btn-secondary, [role="button"]');
      if (btn && !(btn as HTMLButtonElement).disabled) {
        playButtonPop();
      }
    };
    document.addEventListener('click', handleGlobalButtonClick, true);
    return () => document.removeEventListener('click', handleGlobalButtonClick, true);
  }, []);

  // Initial state: Auto restore session and load live data if previously logged in
  useEffect(() => {
    const savedUser = localStorage.getItem('ubm_admin_user');
    const savedToken = localStorage.getItem('ubm_admin_token');
    if (savedUser && savedToken) {
      try {
        const user = JSON.parse(savedUser);
        setAuthToken(savedToken);
        setCurrentUser(user);
        loadAllData(user);

        // Ping /me silently in background to keep session fresh
        apiRequest('/me')
          .then((res) => {
            if (res.user) {
              const updated: UserProfile = {
                id: res.user.id || res.user.sub || user.id,
                fullName: res.user.fullName || user.fullName,
                role: res.user.role || user.role,
                branchScope: res.user.branchScope || user.branchScope,
                permissions: res.user.permissions || user.permissions || [],
              };
              setCurrentUser(updated);
              localStorage.setItem('ubm_admin_user', JSON.stringify(updated));
            }
          })
          .catch((err) => {
            // ONLY log out if backend explicitly rejected with 401 Unauthorized / Token expired
            // DO NOT log out on network disconnect or server cold boot
            const code = getErrorCode(err);
            const msg = (err?.message || '').toLowerCase();
            // Chỉ đăng xuất khi backend từ chối rõ ràng (401/hết hạn/thu hồi token),
            // không đăng xuất khi mất mạng hoặc server đang khởi động lại.
            if (code === 'SESSION_EXPIRED' || code === 'UNAUTHORIZED' || code === 'TOKEN_EXPIRED'
              || msg.includes('401') || msg.includes('unauthorized') || msg.includes('hết hạn') || msg.includes('không hợp lệ')) {
              handleLogout();
            }
          });
      } catch (err) {
        console.error('Lỗi khôi phục phiên đăng nhập:', err);
      }
    }
  }, []);

  // 1. Socket.IO Realtime Connection Listener (Tự động cập nhật tức thời khi có thay đổi)
  // Gộp nhiều event dồn dập thành 1 lần tải (debounce 600ms) + chống tải chồng chéo + không loop vô hạn.
  const socketConnectedRef = useRef(false);
  const reloadTimerRef = useRef<any>(null);
  const reloadingRef = useRef(false);
  const needReloadAgainRef = useRef(false);
  const lastReloadRef = useRef<{ entity?: string; changedTabs?: string[] }>({ entity: 'all' });

  const scheduleReload = (user = currentUser, entity?: string, changedTabs?: string[]) => {
    lastReloadRef.current = { entity: entity || 'all', changedTabs };
    if (reloadingRef.current) {
      needReloadAgainRef.current = true;
      return;
    }
    if (reloadTimerRef.current) {
      clearTimeout(reloadTimerRef.current);
    }
    // 'all' (Sheets đổi/webhook): gom dồn 1.2s cho ổn định rồi mới tải nhóm entity,
    // tránh giật lag khi nhiều tab Sheets đổi liên tiếp. Entity đơn: 150ms.
    const delay = entity === 'all' ? 1200 : 150;
    reloadTimerRef.current = setTimeout(async () => {
      reloadTimerRef.current = null;
      reloadingRef.current = true;
      const pending = lastReloadRef.current;
      try {
        await reloadEntity(pending.entity, user, pending.changedTabs);
      } finally {
        reloadingRef.current = false;
        if (needReloadAgainRef.current) {
          needReloadAgainRef.current = false;
          const p = lastReloadRef.current;
          scheduleReload(user, p.entity, p.changedTabs);
        }
      }
    }, delay);
  };

  // MỞ TAB CON HR: tải ngay dữ liệu mới nhất của đúng nghiệp vụ đó (không chờ
  // socket/vòng poll) — dữ liệu luôn tươi ngay khi HR chuyển tab.
  useEffect(() => {
    if (!currentUser || currentUser.role !== 'HR') return;
    const entity = HR_ENTITY_BY_TAB[activeTab];
    if (!entity) return;
    scheduleReload(currentUser, entity);
    dispatchHrTabReload(activeTab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, currentUser?.role]);

  // LƯỚI AN TOÀN REALTIME: khi Socket.IO mất kết nối (mạng chập chờn, server
  // ngủ, proxy chặn websocket...), tự đồng bộ lại dữ liệu của tab HR đang mở
  // mỗi 45 giây. Khi socket đã nối thì bỏ qua hoàn toàn (không tải trùng).
  useEffect(() => {
    if (!currentUser) return;
    const timer = setInterval(() => {
      if (socketConnectedRef.current) return;
      if (document.visibilityState !== 'visible') return;
      scheduleReload(currentUser, HR_ENTITY_BY_TAB[activeTab] || 'employees');
      dispatchHrTabReload(activeTab);
    }, 45000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUser, activeTab]);

  useEffect(() => {
    if (!currentUser) return;
    const token = getAuthToken();
    if (!token) return;

    let socket: Socket | null = null;

    // Chống vòng lặp refresh-reconnect: tối đa 3 lần gia hạn token cho socket,
    // quá 3 lần là token thật sự bị thu hồi (khóa/đổi PIN) -> để logout xử lý.
    let socketAuthRetries = 0;
    let socketAuthRetrying = false;
    try {
      const base = getApiBase();
      // Realtime có bảo vệ: backoff reconnect + tự ngắt sau nhiều lỗi liên tiếp
      // (sai địa chỉ máy chủ / server ngủ) để khỏi spam lỗi WebSocket vô hạn.
      socket = connectRealtime(base, token, {
        onConnect: () => {
          console.log('🟢 [Socket.IO] Realtime kết nối thành công tới:', base);
          socketConnectedRef.current = true;
          // Chỉ đồng bộ nhẹ khi kết nối lại (KHÔNG full-reload app);
          // mọi thay đổi phát sinh lúc mất kết nối sẽ tự đẩy qua data:updated.
          scheduleReload(currentUser, 'employees');
        },
        onDisconnect: () => {
          socketConnectedRef.current = false;
        },
        onGiveUp: () => {
          console.warn(
            `[Socket.IO] Không nối được realtime tới ${base} sau nhiều lần thử (địa chỉ máy chủ sai / server đang ngủ / mạng chặn websocket). Đã tạm dừng thử lại — kiểm tra địa chỉ máy chủ rồi đăng nhập lại. Dữ liệu vẫn tải được bằng nút Tải lại.`
          );
          socketConnectedRef.current = false;
        },
      });

      socket.on('connect_error', (err: any) => {
        // Token hết hiệu lực (ví dụ vừa bị khóa tài khoản) -> văng về đăng nhập.
        const msg = String(err?.message || '');
        if (msg.includes('AUTHENTICATION_ERROR')) {
          // Phân biệt 2 trường hợp:
          // 1. Access token chỉ HẾT HẠN giữa phiên (TTL 2h) — socket tự nối lại
          //    sau mất sóng là dính lỗi này dù phiên refresh còn tốt. Gia hạn im
          //    lặng rồi nối lại với token mới, KHÔNG văng người dùng (trước đây
          //    bị văng giữa phiên dù phiên đăng nhập còn hạn 7 ngày).
          // 2. Token bị thu hồi thật (khóa/đổi mật khẩu/đổi PIN) — refresh thất
          //    bại -> mới đăng xuất.
          if (!socketAuthRetrying && socketAuthRetries < 3) {
            socketAuthRetries += 1;
            socketAuthRetrying = true;
            tryRefreshSession()
              .then(r => {
                socketAuthRetrying = false;
                if (r === 'ok' && socket) {
                  socket.auth = { token: getAuthToken() };
                  try { socket.connect(); } catch { /* lần sau */ }
                } else {
                  handleLogout();
                }
              })
              .catch(() => {
                socketAuthRetrying = false;
                handleLogout();
              });
          }
        }
      });

      // Vị trí GPS realtime của xe (server gửi cho phòng admin:live) -> chuyển
      // thành CustomEvent để Live Map vẽ vệt đường đi ngay, không cần socket riêng.
      socket.on('ev:live:gps:update', (payload: any) => {
        try {
          window.dispatchEvent(new CustomEvent('ubm:ev-gps-update', { detail: payload }));
        } catch { /* non-fatal */ }
      });

      // Bị khóa tài khoản -> văng ra màn đăng nhập ngay lập tức.
      socket.on('admin:forceLogout', (payload: any) => {
        if (!payload?.adminId || payload.adminId === currentUser.id) {
          addRichToast({
            type: 'WARNING',
            title: '🔒 Tài Khoản Đã Bị Khóa',
            message: payload?.reason || 'Tài khoản của bạn đã bị khóa. Bạn đã bị đăng xuất.',
          });
          handleLogout();
        }
      });

      // Lắng nghe thông báo nghiệp vụ trực tiếp (Check-in, đơn nghỉ, đổi ca, đổi PIN...)
      // Ràng buộc 2 chiều: cổng quản trị chỉ popup/chuông tin TỪ cổng nhân viên.
      // Realtime điểm danh: báo cho lưới lịch (RoleViews.liveAttendanceEvents) tải lại
      // /attendance/events ngay — loadAllData không chứa attendance nên chỉ
      // scheduleReload thì lịch vẫn đứng yên cho tới khi đổi tab/F5.
      // Realtime báo cáo HR: mọi biến động nghiệp vụ đều đổi số liệu tổng hợp
      // tháng (công/giờ/lương) nên báo cho tab hr-reports tải lại ngay.
      const notifyAttendanceRealtime = (incomingEvent?: any, action?: string) => {
        try {
          window.dispatchEvent(new CustomEvent('ubm:attendance-reload', {
            detail: { event: incomingEvent, action }
          }));
        } catch { /* non-fatal */ }
      };
      const notifyReportsRealtime = () => {
        try {
          window.dispatchEvent(new CustomEvent('ubm:reports-reload'));
        } catch { /* non-fatal */ }
      };
      const notifyFinTimesheetRealtime = () => {
        try {
          window.dispatchEvent(new CustomEvent('ubm:fin-timesheet-reload'));
        } catch { /* non-fatal */ }
      };
      socket.on('system:notification', (notif: any) => {
        console.log('🔔 [Socket.IO] Nhận thông báo nghiệp vụ realtime:', notif);
        const fromEmployee = !notif.origin || notif.origin === 'EMPLOYEE';
        // Kiểm tra vai trò phù hợp
        if (fromEmployee && (!notif.targetRoles || notif.targetRoles.includes(currentUser.role))) {
          addRichToast({
            type: notif.type,
            title: notif.title || 'Thông Báo Hệ Thống',
            message: notif.message,
            linkTab: notif.linkTab,
          });
        }
        if (notif?.type === 'CHECKIN' || notif?.type === 'CHECKOUT') {
          notifyAttendanceRealtime(notif?.metadata?.event, notif?.type?.toLowerCase());
        }
        if (notif?.type === 'SWAP') {
          try {
            window.dispatchEvent(new CustomEvent('ubm:swaps-reload'));
          } catch { /* non-fatal */ }
        }
        notifyReportsRealtime();
        notifyFinTimesheetRealtime();
        if (notif?.type !== 'CHECKIN' && notif?.type !== 'CHECKOUT') {
          scheduleReload(currentUser, notif?.type === 'SWAP' ? 'swaps' : 'notifications');
        }
      });

      // Lắng nghe sự kiện dữ liệu thay đổi trên toàn hệ thống.
      // Cấu hình (chi nhánh/ca mẫu/chính sách/bảo trì/cài đặt) chỉ tải 1 lần lúc đăng
      // nhập — có sự kiện config thì tải lại cả static để các máy đồng bộ 100%.
      socket.on('data:updated', (payload: any) => {
        console.log('⚡ [Socket.IO] Nhận tín hiệu cập nhật realtime:', payload);
        // Sửa tab CAU_HINH_HE_THONG trực tiếp trên Sheet (cấu hình/bảo trì) phải
        // tải lại cả dữ liệu tĩnh, không chỉ dữ liệu động như entity 'all' thường.
        const configChangedOnSheet =
          payload?.entity === 'all' &&
          Array.isArray(payload?.data?.changedTabs) &&
          payload.data.changedTabs.includes('CAU_HINH_HE_THONG');
        // ADMIN vừa đổi chi nhánh trên bản đồ / tab Chi nhánh (ẩn-hiện, toạ độ,
        // thêm mới): backend bắn cả `config{area:branches}` (route riêng) và
        // `branches` (middleware ghi chung). Chỉ tải lại danh sách chi nhánh
        // (1 request) + báo mọi tab vẽ lại, KHÔNG full-reload 10 API.
        const branchConfigChanged =
          (payload?.entity === 'config' && payload?.data?.area === 'branches') ||
          payload?.entity === 'branches';
        // EV: toạ độ chi nhánh/trạm sạc hoặc lộ trình (phiếu đổi lộ trình được
        // duyệt) vừa đổi → Live Map + phiếu đổi lộ trình tải lại ngay.
        const evConfigChanged = payload?.entity === 'ev'
          || payload?.entity === 'evRouteChange'
          || payload?.entity === 'evRoute'
          || payload?.entity === 'evRouteStop';
        if (branchConfigChanged || evConfigChanged) {
          // 1 event dùng chung: tab Chi nhánh tự tải lại — không full-reload.
          try {
            window.dispatchEvent(new CustomEvent('ubm:branches-reload', { detail: payload?.data }));
            window.dispatchEvent(new CustomEvent('ubm:ev-station-reload', { detail: payload?.data }));
            window.dispatchEvent(new CustomEvent('ubm:route-change-reload', { detail: payload?.data }));
          } catch { /* non-fatal */ }
        } else if (
          payload?.entity === 'evExplanationTicket' ||
          payload?.entity === 'evChargingTicket' ||
          payload?.entity === 'evShift' ||
          payload?.entity === 'evShiftCheckin' ||
          payload?.entity === 'evPayroll'
        ) {
          // Phiếu giải trình / phiếu sạc / ca / lương tài xế đổi → chỉ tab vận
          // chuyển liên quan tải lại (không full-reload 10 API của cả cổng admin).
          try {
            if (payload?.entity === 'evExplanationTicket') {
              window.dispatchEvent(new CustomEvent('ubm:ev-explanation-reload', { detail: payload?.data }));
            }
            if (payload?.entity === 'evPayroll') {
              // Tab "Lương tài xế" của Kế toán nghe sự kiện này để cập nhật số
              // ngay khi tài xế bắt đầu ca / bấm điểm / kết thúc ca.
              window.dispatchEvent(new CustomEvent('ubm:ev-payroll-reload', { detail: payload?.data }));
            }
            window.dispatchEvent(new CustomEvent('ubm:ev-live-reload', { detail: payload?.data }));
          } catch { /* non-fatal */ }
        } else if (payload?.entity === 'config' || configChangedOnSheet) {
          // Đổi mật khẩu / ghi nhận mốc đổi mật khẩu VPS ở thiết bị khác -> thẻ
          // đếm ngược tự tải lại, không cần F5.
          if (payload?.data?.area === 'system-settings' || configChangedOnSheet) {
            try {
              window.dispatchEvent(new CustomEvent('ubm:password-rotation-reload'));
            } catch { /* non-fatal */ }
          }
          loadAllData(currentUser, true);
        } else {
          if (payload?.entity === 'shift-rereg' || payload?.entity === 'all') {
            fetchShiftReRegConfig();
            try {
              window.dispatchEvent(new CustomEvent('ubm:shift-rereg-reload', { detail: payload?.data }));
            } catch { /* non-fatal */ }
          }
          if (payload?.entity === 'attendance' || payload?.entity === 'all') {
            notifyAttendanceRealtime(payload?.data?.event, payload?.data?.action);
          }
          if (payload?.entity === 'schedules') {
            const d = payload?.data;
            if (d?.action === 'create-shift' && d?.shift) {
              setShifts(prev => {
                const arr = Array.isArray(prev) ? prev : [];
                if (arr.some((s: any) => s.assignment_id === d.shift.assignment_id)) return arr;
                return [...arr, d.shift];
              });
            } else if (d?.action === 'update-shift' && d?.shift) {
              setShifts(prev => {
                const arr = Array.isArray(prev) ? prev : [];
                return arr.map((s: any) => s.assignment_id === d.shift.assignment_id ? { ...s, ...d.shift } : s);
              });
            } else if (d?.action === 'delete-shift' && (d?.assignmentId || d?.id)) {
              const delId = d.assignmentId || d.id;
              setShifts(prev => {
                const arr = Array.isArray(prev) ? prev : [];
                return arr.filter((s: any) => s.assignment_id !== delId);
              });
            }
            // Tải lại /schedules riêng (1 API nhẹ < 100ms) tức thì thay vì gọi full loadAllData 10 API
            apiRequest('/schedules').then(sList => { if (Array.isArray(sList)) setShifts(sList); }).catch(() => null);
          }
          if (payload?.entity === 'swaps' || payload?.entity === 'schedules' || payload?.entity === 'all') {
            try {
              window.dispatchEvent(new CustomEvent('ubm:swaps-reload'));
            } catch { /* non-fatal */ }
          }
          // Realtime lịch tuần: backend bắn data:updated(schedules/swaps/leaves)
          // sau mọi nút xếp/publish/đổi ca/duyệt OFF — báo cho tab Lịch tải lại
          // ca + điểm danh ngay, không chờ vòng tải chung.
          if (payload?.entity === 'schedules' || payload?.entity === 'swaps' || payload?.entity === 'leaves' || payload?.entity === 'office-leaves' || payload?.entity === 'attendance' || payload?.entity === 'office-attendance' || payload?.entity === 'employees' || payload?.entity === 'all') {
            if (payload?.entity === 'all' && Array.isArray(payload?.data?.changedTabs) && payload.data.changedTabs.some((t: string) => /^PHAN_CONG_CA(_P\d+)?$/i.test(t))) {
              apiRequest('/schedules').then(sList => { if (Array.isArray(sList)) setShifts(sList); }).catch(() => null);
            }
            try {
              window.dispatchEvent(new CustomEvent('ubm:schedule-reload', { detail: payload?.data }));
            } catch { /* non-fatal */ }
          }
          if (payload?.entity === 'adjustments' || payload?.entity === 'office-adjustments' || payload?.entity === 'office-leaves' || payload?.entity === 'all') {
            try {
              window.dispatchEvent(new CustomEvent('ubm:adjustments-reload'));
            } catch { /* non-fatal */ }
          }
          // Duyệt phiếu bù công Văn Phòng = công + vi phạm vừa đổi thật:
          // - HR: lưới Chấm công + Báo cáo HR tháng phải nạp lại ngay.
          // - Kế toán: bảng công/đối soát nguồn lương phải nạp lại ngay.
          const officeAttAction = String(payload?.data?.action || '');
          if (
            (payload?.entity === 'office-attendance' || payload?.entity === 'office-adjustments') &&
            (officeAttAction === 'adjustment-approved' || officeAttAction === 'adjustment-repair' || officeAttAction === 'repair')
          ) {
            try { window.dispatchEvent(new CustomEvent('ubm:attendance-reload')); } catch { /* non-fatal */ }
            notifyFinTimesheetRealtime();
            notifyReportsRealtime();
          }
          // Realtime điểm TEST: NV nộp bài ở cổng nhân viên là bảng điểm HR tải lại ngay.
          if (payload?.entity === 'tests' || payload?.entity === 'all') {
            try {
              window.dispatchEvent(new CustomEvent('ubm:tests-reload'));
            } catch { /* non-fatal */ }
          }
          // Realtime lịch PV đã đăng ký: backend bắn data:updated(candidates)
          // sau mọi nút lập lịch/xác nhận/vắng/hủy/chấm — tải lại danh sách
          // để bảng "Lịch Phỏng Vấn Đã Lên Lịch" hiện ngay, không đợi tải tay.
          if (payload?.entity === 'candidates' || payload?.entity === 'all') {
            apiRequest('/applications').then(cList => setCandidates(Array.isArray(cList) ? cList : [])).catch(() => null);
            try {
              window.dispatchEvent(new CustomEvent('ubm:candidates-reload'));
            } catch { /* non-fatal */ }
          }
          // Realtime hồ sơ NV: NV tự cập nhật / HR sửa là tab Hồ Sơ NV hiện ngay.
          if (payload?.entity === 'employees' || payload?.entity === 'all') {
            if (['ADMIN', 'HR', 'STORE', 'FINANCE'].includes(currentUser?.role || '')) {
              apiRequest('/employees').then(emps => setAllEmployees(Array.isArray(emps) ? emps : [])).catch(() => null);
            }
            try {
              window.dispatchEvent(new CustomEvent('ubm:employees-reload'));
            } catch { /* non-fatal */ }
          }
          // Realtime chi nhánh: trạng thái ẩn/hiện lịch (CLOSED/ACTIVE) đổi ở máy
          // nào là mọi máy + tab Lịch cập nhật ngay.
          if (payload?.entity === 'branches' || payload?.entity === 'all') {
            apiRequest('/admin/branches')
              .then(bList => { if (Array.isArray(bList)) setBranches(bList); })
              .catch(() => null);
            try {
              window.dispatchEvent(new CustomEvent('ubm:branches-reload', { detail: payload?.data }));
            } catch { /* non-fatal */ }
          }
          // Realtime nháp lịch mời PV: HR set giờ ở tab/máy nào thì các tab/máy
          // của cùng HR đó cập nhật form ngay (reload không mất giờ đã setup).
          if (payload?.entity === 'interview-draft') {
            try {
              window.dispatchEvent(new CustomEvent('ubm:interview-draft-reload', { detail: payload?.data }));
            } catch { /* non-fatal */ }
          }
          // Realtime ẩn/hiện cột bảng Kế toán: máy khác cùng tài khoản vừa lưu
          // cấu hình cột -> FinanceModule tải lại ngay, không cần F5.
          if (String(payload?.data?.action || '') === 'finance-table-columns') {
            try {
              window.dispatchEvent(new CustomEvent('ubm:finance-columns-reload'));
            } catch { /* non-fatal */ }
          }
          // Realtime phiếu lương: backend bắn data:updated(payroll/payslips)
          // sau mọi nút Ký/Gửi/Hoàn/Duyệt/Chi trả — báo cho RoleViews tải lại
          // bảng phiếu chi tiết (loadAllData không chứa periodSlips).
          if (payload?.entity === 'payroll' || payload?.entity === 'payslips' || payload?.entity === 'all') {
            try {
              window.dispatchEvent(new CustomEvent('ubm:payslips-reload'));
            } catch { /* non-fatal */ }
          }
          // Đổi lương 1 NV (cấu hình LCB/phụ cấp/hình thức hoặc điều chỉnh đơn giá ca):
          // Bảng chấm công Finance câu số từ cấu hình + lịch sử đơn giá mới — phải
          // tải lại ngay trên mọi máy, nếu không cả cổng admin hiển thị lương cũ.
          const salarySyncAction = String(payload?.data?.action || '');
          if ((payload?.entity === 'payroll' || payload?.entity === 'employees' || payload?.entity === 'payslips') &&
              (salarySyncAction === 'salary-config' || salarySyncAction === 'rate-adjust' || salarySyncAction === 'rate-adjust-recalc-done' || salarySyncAction.startsWith('calculate'))) {
            try {
              window.dispatchEvent(new CustomEvent('ubm:fin-timesheet-reload'));
            } catch { /* non-fatal */ }
            notifyReportsRealtime();
          }
          // Realtime yêu cầu công việc nội bộ (GĐ - KT - HR - IT): mọi máy thấy
          // công việc đang tới bộ phận nào xử lý ngay lập tức.
          if (payload?.entity === 'internal-requests' || payload?.entity === 'all') {
            try {
              window.dispatchEvent(new CustomEvent('ubm:internal-workflow-reload'));
            } catch { /* non-fatal */ }
          }
          // Realtime quy chế công ty (áp dụng theo đối tượng).
          if (payload?.entity === 'company-policies' || payload?.entity === 'all') {
            try {
              window.dispatchEvent(new CustomEvent('ubm:company-policies-reload'));
            } catch { /* non-fatal */ }
          }
          notifyReportsRealtime();
          // Realtime Bảng Chấm Công Tổng Hợp: mọi biến động điểm danh/lịch/đơn từ
          // đều đổi số liệu công/giờ/lương tháng nên báo tab fin-timesheet tải lại ngay.
          if (['attendance', 'schedules', 'swaps', 'leaves', 'adjustments', 'payroll', 'payslips', 'employees', 'me', 'notifications', 'all'].includes(payload?.entity)) {
            notifyFinTimesheetRealtime();
          }
          // Bỏ qua loadAllData (10 API) khi sự kiện chỉ là điểm danh hoặc xếp ca
          // vì cả 2 đã được cập nhật trực tiếp tức thì phía trên
          if (!['attendance', 'schedules', 'branches'].includes(payload?.entity)) {
            scheduleReload(currentUser, payload?.entity, Array.isArray(payload?.data?.changedTabs) ? payload.data.changedTabs : undefined);
          }
        }
      });

      socket.on('employees', () => {
        console.log('⚡ [Socket.IO] Nhận tín hiệu cập nhật danh sách nhân viên');
        scheduleReload(currentUser, 'employees');
      });
      socket.on('accounts', () => {
        console.log('⚡ [Socket.IO] Nhận tín hiệu cập nhật tài khoản nhân viên');
        scheduleReload(currentUser, 'accounts');
      });
      socket.on('candidates', () => {
        console.log('⚡ [Socket.IO] Nhận tín hiệu ứng viên Google Forms mới');
        scheduleReload(currentUser, 'candidates');
      });

      socket.on('schedule.published', () => scheduleReload(currentUser, 'schedules'));
      socket.on('employees:locked', (payload: any) => {
        const id = String(payload?.employeeId || '');
        if (id) {
          setAllEmployees(prev => (prev || []).map((e: any) =>
            e?.employee_id === id ? { ...e, account_locked: true, account_status: 'LOCKED' } : e
          ));
          const today = new Date().toISOString().slice(0, 10);
          setShifts(prev => (prev || []).filter((s: any) => !(String(s?.employee_id) === id && String(s?.date || '').slice(0, 10) >= today)));
        }
        scheduleReload(currentUser, 'employees');
      });
      socket.on('employees:unlocked', (payload: any) => {
        const id = String(payload?.employeeId || '');
        if (id) {
          setAllEmployees(prev => (prev || []).map((e: any) =>
            e?.employee_id === id ? { ...e, account_locked: false, account_status: 'ACTIVE' } : e
          ));
        }
        scheduleReload(currentUser, 'employees');
      });
      socket.on('attendance.recorded', () => {
        try {
          window.dispatchEvent(new CustomEvent('ubm:attendance-reload'));
        } catch { /* non-fatal */ }
        scheduleReload(currentUser, 'attendance');
      });
      socket.on('payroll.published', () => scheduleReload(currentUser, 'payslips'));
    } catch (err) {
      console.warn('[Socket.IO] Không thể khởi tạo kết nối realtime:', err);
    }

    // Khóa/mở TK tức thì trên máy HR vừa bấm (không đợi vòng tải lại API):
    // đánh dấu cờ khóa trong danh sách NV -> lưới Lịch ẩn/hiện ngay lập tức.
    // Đồng thời xóa ca làm việc của NV bị khóa ra khỏi state shifts lập tức.
    const onEmpLocked = (ev: any) => {
      const id = String(ev?.detail?.employeeId || '');
      if (!id) return;
      setAllEmployees(prev => (prev || []).map((e: any) =>
        e?.employee_id === id ? { ...e, account_locked: true, account_status: 'LOCKED' } : e
      ));
      const today = new Date().toISOString().slice(0, 10);
      setShifts(prev => (prev || []).filter((s: any) => !(String(s?.employee_id) === id && String(s?.date || '').slice(0, 10) >= today)));
    };
    const onEmpUnlocked = (ev: any) => {
      const id = String(ev?.detail?.employeeId || '');
      if (!id) return;
      setAllEmployees(prev => (prev || []).map((e: any) =>
        e?.employee_id === id ? { ...e, account_locked: false, account_status: 'ACTIVE' } : e
      ));
    };
    try {
      window.addEventListener('ubm:employee-locked', onEmpLocked as any);
      window.addEventListener('ubm:employee-unlocked', onEmpUnlocked as any);
    } catch { /* non-fatal */ }

    return () => {
      if (reloadTimerRef.current) {
        clearTimeout(reloadTimerRef.current);
        reloadTimerRef.current = null;
      }
      try {
        window.removeEventListener('ubm:employee-locked', onEmpLocked as any);
        window.removeEventListener('ubm:employee-unlocked', onEmpUnlocked as any);
      } catch { /* non-fatal */ }
      if (socket) {
        socket.disconnect();
      }
      socketConnectedRef.current = false;
    };
  }, [currentUser?.id, currentUser?.role]);

  // 2. Thuần socket realtime 100% (ràng buộc hệ thống): socket.io tự reconnect,
  // event 'connect' bắn lại là tải mới — không poll định kỳ để giảm tải server.
  // Mất mạng lâu: người dùng bấm nút Tải lại trên từng tab (loadAllData qua scheduleReload).

  // VIP manual OFF: tải trạng thái khi vào dashboard + đếm ngược mỗi giây khi đang mở.
  useEffect(() => {
    if (activeTab !== 'dashboard' || currentUser?.role !== 'ADMIN') return;
    fetchManualOff();
    const refetch = setInterval(fetchManualOff, 15000);
    return () => clearInterval(refetch);
  }, [activeTab, currentUser?.role]);
  useEffect(() => {
    if (!manualOff?.active) return;
    const t = setInterval(() => setManualTick(x => x + 1), 1000);
    return () => clearInterval(t);
  }, [manualOff?.active]);
  const manualRemaining = (() => {
    void manualTick;
    if (!manualOff?.active || !manualOff?.manual?.activeUntil) return null;
    const ms = new Date(manualOff.manual.activeUntil).getTime() - Date.now();
    if (ms <= 0) return '00:00';
    const m = Math.floor(ms / 60000);
    const s = Math.floor((ms % 60000) / 1000);
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  })();
  const handleManualOpen = async () => {
    const mins = Math.min(Math.max(manualMinutes || 30, 1), 120);
    const st = manualOff?.stats;
    const confirmMsg = st
      ? `Mở bù cổng đăng ký 2 ngày OFF ${mins} phút cho tuần ${st.targetWeekMon} → ${st.targetWeekSun}?\n${st.registeredCount}/${st.totalOfficial} bạn ĐÃ đăng ký (được miễn, không cần đăng ký lại).\nChỉ ${st.unregisteredCount} bạn CHƯA đăng ký phải đăng ký bù. Hết giờ tự đóng.`
      : `Mở bù cổng đăng ký 2 ngày OFF ${mins} phút cho tuần ${manualOff?.manual?.targetWeekMon || 'sau'}?\nBạn nào đã đăng ký rồi được miễn — chỉ NV chưa đăng ký mới phải đăng ký. Hết giờ tự đóng.`;
    if (!window.confirm(confirmMsg)) return;
    setAdminActionBusy('manual-open');
    try {
      const res = await apiRequest('/admin/weekly-off/open', { method: 'POST', body: JSON.stringify({ minutes: mins }) });
      const rst = res?.stats;
      setSuccessMsg(rst
        ? `Đã mở bù ${mins} phút cho tuần ${rst.targetWeekMon} → ${rst.targetWeekSun}: ${rst.registeredCount}/${rst.totalOfficial} đã đăng ký (miễn), ${rst.unregisteredCount} chưa đăng ký cần bù!`
        : `Đã mở bù cổng đăng ký ${mins} phút!`);
      await fetchManualOff();
      await loadAllData();
    } catch (err: any) {
      setErrorMsg(err.message);
    } finally {
      setAdminActionBusy(null);
    }
  };
  const handleManualClose = async () => {
    setAdminActionBusy('manual-close');
    try {
      await apiRequest('/admin/weekly-off/close', { method: 'POST' });
      setSuccessMsg('Đã đóng cổng đăng ký mở bù.');
      await fetchManualOff();
    } catch (err: any) {
      setErrorMsg(err.message);
    } finally {
      setAdminActionBusy(null);
    }
  };

  // Action handlers
  const handleToggleInternalAccount = async (account: any) => {
    if (account.admin_id === 'ADM_001' || account.username === 'admin') {
      setErrorMsg('Không thể khóa tài khoản Quản trị viên gốc (admin)!');
      return;
    }
    const locking = account.is_active !== false;
    if (!window.confirm(locking
      ? `Khóa tài khoản ${account.username} (${account.full_name})?\nTài khoản sẽ bị văng ra màn đăng nhập ngay lập tức và không đăng nhập lại được cho đến khi mở khóa.`
      : `Mở khóa tài khoản ${account.username} (${account.full_name})?`)) {
      return;
    }
    setAdminActionBusy(`toggle-${account.admin_id}`);
    try {
      await apiRequest(`/admin/internal-accounts/${account.admin_id}`, {
        method: 'PUT',
        body: JSON.stringify({ is_active: !locking }),
      });
      setSuccessMsg(`Đã ${locking ? 'khóa' : 'mở khóa'} tài khoản ${account.username}!`);
      setTimeout(() => setSuccessMsg(null), 3000);
      await loadAllData();
    } catch (err: any) {
      setErrorMsg(err.message);
    } finally {
      setAdminActionBusy(null);
    }
  };

  const handleDeleteInternalAccount = async (adminId: string, username: string) => {
    if (adminId === 'ADM_001' || username === 'admin') {
      setErrorMsg('Không thể xóa tài khoản Quản trị viên gốc (admin)!');
      return;
    }
    if (!window.confirm(`Bạn có chắc chắn muốn xóa tài khoản ${username}? Dữ liệu trên Google Sheet ADMIN_ACCOUNTS cũng sẽ được xóa đồng bộ.`)) {
      return;
    }
    setAdminActionBusy(`del-${adminId}`);
    try {
      await apiRequest(`/admin/internal-accounts/${adminId}`, { method: 'DELETE' });
      setSuccessMsg(`Đã xóa tài khoản ${username} thành công trên cả hệ thống và Google Sheets!`);
      setTimeout(() => setSuccessMsg(null), 3000);
      await loadAllData();
    } catch (err: any) {
      setErrorMsg(err.message);
    } finally {
      setAdminActionBusy(null);
    }
  };

  const handleDeleteEmployee = async (employeeId: string, fullName: string) => {
    if (!window.confirm(`Bạn có chắc chắn muốn xóa nhân viên ${fullName} (${employeeId})? Dữ liệu trên Google Sheet NHAN_VIEN_MASTER và TAI_KHOAN_NHAN_VIEN sẽ được xóa đồng bộ.`)) {
      return;
    }
    setAdminActionBusy(`delemp-${employeeId}`);
    try {
      await apiRequest(`/employees/${employeeId}`, { method: 'DELETE' });
      setSuccessMsg(`Đã xóa hồ sơ nhân viên ${fullName} thành công!`);
      setTimeout(() => setSuccessMsg(null), 3000);
      await loadAllData();
    } catch (err: any) {
      setErrorMsg(err.message);
    } finally {
      setAdminActionBusy(null);
    }
  };

  // Kích hoạt Báo nghỉ khẩn 1 lần cho NV (chủ yếu NV thử việc — mặc định bị ẩn).
  // NV chỉ dùng được đúng 1 lần: gửi xong phiếu là lượt bị tiêu thụ, chức năng tự ẩn.
  const handleGrantEmergency = async (employeeId: string, fullName: string) => {
    if (!window.confirm(`Kích hoạt chức năng Báo nghỉ khẩn cho ${fullName} (${employeeId})?\n\nNhân viên chỉ dùng được ĐÚNG 1 LẦN — gửi xong phiếu là hệ thống tự ẩn chức năng này đi.`)) {
      return;
    }
    setAdminActionBusy(`grant-${employeeId}`);
    try {
      const res: any = await apiRequest('/admin/emergency-leave/grant', {
        method: 'POST',
        body: JSON.stringify({ employeeId }),
      });
      setEmergencyGrants(prev => ({
        ...prev,
        [employeeId]: { grantedAt: new Date().toISOString(), grantedBy: 'me', usedAt: null },
      }));
      setSuccessMsg(res?.message || `Đã kích hoạt báo nghỉ khẩn 1 lần cho ${fullName}!`);
      setTimeout(() => setSuccessMsg(null), 3000);
      await loadAllData();
    } catch (err: any) {
      setErrorMsg(err.message);
    } finally {
      setAdminActionBusy(null);
    }
  };

  // Xóa dòng mồ côi ở tab PIN: còn tài khoản nhưng đã mất hồ sơ nhân viên.
  const handleDeleteOrphanAccount = async (accountId: string, phone: string) => {
    if (!window.confirm(`Dòng này KHÔNG còn hồ sơ nhân viên (tài khoản mồ côi ${accountId} — SĐT ${phone}). Bạn có chắc muốn xóa vĩnh viễn tài khoản này khỏi hệ thống và Google Sheet TAI_KHOAN_NHAN_VIEN?`)) {
      return;
    }
    setAdminActionBusy(`orphan-${accountId}`);
    try {
      await apiRequest(`/employee-accounts/${accountId}`, { method: 'DELETE' });
      setSuccessMsg(`Đã xóa tài khoản mồ côi ${accountId} thành công!`);
      setTimeout(() => setSuccessMsg(null), 3000);
      await loadAllData();
    } catch (err: any) {
      setErrorMsg(err.message);
    } finally {
      setAdminActionBusy(null);
    }
  };

  const handleCreateInternalAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/admin/internal-accounts', {
        method: 'POST',
        body: JSON.stringify({
          username: newAdminForm.username,
          full_name: newAdminForm.full_name,
          role: newAdminForm.role,
          branch_scope: newAdminForm.branch_scope,
          password_hash: newAdminForm.password,
        }),
      });
      setShowNewAdminModal(false);
      setSuccessMsg('Tạo tài khoản nội bộ mới thành công!');
      setTimeout(() => setSuccessMsg(null), 3000);
      await loadAllData();
    } catch (err: any) {
      setErrorMsg(err.message);
    }
  };

  const handleForceSync = async () => {
    setLoading(true);
    try {
      const res = await apiRequest('/admin/integrations/sync-now', { method: 'POST' });
      setSuccessMsg(res.message || 'Đã đồng bộ toàn bộ 13 tabs dữ liệu lên Google Sheets!');
      setTimeout(() => setSuccessMsg(null), 3000);
      await loadAllData(currentUser, true);
    } catch (err: any) {
      setErrorMsg(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleForcePull = async () => {
    setLoading(true);
    try {
      const res = await apiRequest('/admin/integrations/pull-now', { method: 'POST' });
      setSuccessMsg(res.message || 'Đã tải và cập nhật thành công dữ liệu mới nhất từ Google Sheets!');
      setTimeout(() => setSuccessMsg(null), 3000);
      await loadAllData(currentUser, true);
    } catch (err: any) {
      setErrorMsg(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleFormatSheets = async () => {
    if (loading) return;
    if (!window.confirm('Hệ thống sẽ tự động thiết kế lại giao diện toàn bộ các Sheet tabs: phân nhóm màu sắc tab thương hiệu Ụm Bò Milk, hàng tiêu đề đậm thoáng, căn lề và định dạng tiền tệ/ngày tháng/trạng thái chuẩn đẹp. Bạn có muốn tiếp tục?')) {
      return;
    }
    setLoading(true);
    try {
      const res = await apiRequest('/admin/integrations/format-sheets', { method: 'POST' });
      playNotificationDing();
      addRichToast({
        title: 'Làm Đẹp Sheets Thành Công',
        message: res.message || 'Đã định dạng toàn bộ các tab Google Sheets theo phong cách chuyên nghiệp!',
        type: 'INFO',
      });
      setSuccessMsg(res.message || 'Đã định dạng toàn bộ các tab Google Sheets!');
      setTimeout(() => setSuccessMsg(null), 4000);
    } catch (err: any) {
      playWarningTone();
      setErrorMsg(err.message || 'Không thể định dạng Google Sheets');
    } finally {
      setLoading(false);
    }
  };

  const handleCreateSnapshot = async () => {
    setAdminActionBusy('snapshot');
    try {
      await apiRequest('/admin/backup/snapshots', {
        method: 'POST',
        body: JSON.stringify({ name: `Manual Snapshot ${new Date().toLocaleString('vi-VN')}` }),
      });
      setSuccessMsg('Tạo bản sao lưu Snapshot mới thành công!');
      setTimeout(() => setSuccessMsg(null), 3000);
      await loadAllData();
    } catch (err: any) {
      setErrorMsg(err.message);
    } finally {
      setAdminActionBusy(null);
    }
  };

  const handleTestRecovery = async (snapshotId: string) => {
    setAdminActionBusy(`recovery-${snapshotId}`);
    try {
      const res = await apiRequest('/admin/backup/test-recovery', {
        method: 'POST',
        body: JSON.stringify({ snapshot_id: snapshotId }),
      });
      setSuccessMsg(res.message);
      setTimeout(() => setSuccessMsg(null), 4000);
    } catch (err: any) {
      setErrorMsg(err.message);
    } finally {
      setAdminActionBusy(null);
    }
  };

  const handleSavePolicies = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/admin/policies', {
        method: 'PUT',
        body: JSON.stringify(policies),
      });
      setSuccessMsg('Đã cập nhật chính sách hệ thống thành công!');
      setTimeout(() => setSuccessMsg(null), 3000);
    } catch (err: any) {
      setErrorMsg(err.message);
    }
  };

  const handleSaveBranchCoords = async (branchId: string) => {
    const latRaw = branchEditForm.latitude.trim();
    const lngRaw = branchEditForm.longitude.trim();
    const lat = Number(latRaw.replace(',', '.'));
    const lng = Number(lngRaw.replace(',', '.'));
    const hasLat = latRaw !== '' && Number.isFinite(lat);
    const hasLng = lngRaw !== '' && Number.isFinite(lng);
    const radius = Number(branchEditForm.radius_meters) || 300;
    // Khi tắt định vị, toạ độ không còn dùng để chặn điểm danh — vẫn cho lưu
    // nếu Admin đã nhập, nhưng không bắt buộc phải hợp lệ.
    if (branchEditForm.gps_enabled) {
      if (!hasLat || lat < -90 || lat > 90) {
        setErrorMsg('Vĩ độ (latitude) phải là số trong khoảng -90 → 90.');
        return;
      }
      if (!hasLng || lng < -180 || lng > 180) {
        setErrorMsg('Kinh độ (longitude) phải là số trong khoảng -180 → 180.');
        return;
      }
      if (!Number.isFinite(radius) || radius < 10 || radius > 5000) {
        setErrorMsg('Bán kính hợp lệ phải từ 10 → 5000 mét.');
        return;
      }
    }
    setBranchEditBusy(true);
    try {
      const payload: any = { radius_meters: radius, gps_enabled: branchEditForm.gps_enabled };
      if (hasLat && lat >= -90 && lat <= 90) payload.latitude = lat;
      if (hasLng && lng >= -180 && lng <= 180) payload.longitude = lng;
      const updated: any = await apiRequest(`/admin/branches/${encodeURIComponent(branchId)}`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      setBranches(prev => prev.map((b: any) => ((b.id || b.branch_id) === branchId
        ? { ...b, ...(updated || {}), radius_meters: radius, gps_enabled: branchEditForm.gps_enabled }
        : b)));
      setBranchEditId(null);
      setSuccessMsg(branchEditForm.gps_enabled
        ? 'Đã lưu toạ độ GPS cửa hàng — dùng để kiểm tra điểm danh trong bán kính.'
        : 'Đã TẮT định vị GPS — nhân viên chi nhánh này điểm danh không cần GPS.');
      setTimeout(() => setSuccessMsg(null), 3000);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Không lưu được toạ độ cửa hàng.');
    } finally {
      setBranchEditBusy(false);
    }
  };

  /** Ẩn/hiện lịch làm việc của 1 chi nhánh (Admin). Backend lưu status CLOSED/
   *  ACTIVE + schedule_visible vào DANH_SACH_CHI_NHANH và broadcast realtime. */
  const handleToggleBranchSchedule = async (b: any, hide: boolean) => {
    const branchId = b?.id || b?.branch_id;
    if (!branchId || branchVisibilityBusy) return;
    const label = b?.name || getDisplayBranch(branchId);
    if (hide && !window.confirm(
      `ẨN LỊCH CHI NHÁNH ${label}?\n\n• Chi nhánh chuyển trạng thái NGỪNG HOẠT ĐỘNG (CLOSED).\n• Toàn bộ lịch làm việc của chi nhánh bị ẩn trên MỌI tài khoản.\n• Nhân viên thuộc chi nhánh KHÔNG xem được lịch.\n• Dữ liệu công/lương cũ vẫn giữ nguyên.\n\nBạn có chắc chắn?`
    )) return;
    setBranchVisibilityBusy(branchId);
    try {
      const payload = hide
        ? { status: 'CLOSED', schedule_visible: false }
        : { status: 'ACTIVE', schedule_visible: true };
      const updated: any = await apiRequest(`/admin/branches/${encodeURIComponent(branchId)}`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      setBranches(prev => prev.map((x: any) => {
        const xid = x.id || x.branch_id;
        return xid === branchId ? { ...x, ...(updated || {}), ...payload } : x;
      }));
      try { window.dispatchEvent(new CustomEvent('ubm:branches-reload', { detail: { id: branchId, hidden: hide } })); } catch {}
      try { window.dispatchEvent(new CustomEvent('ubm:schedule-reload', { detail: { action: 'branch-visibility', branchId, hidden: hide } })); } catch {}
      setSuccessMsg(hide
        ? `🙈 Đã ẩn lịch chi nhánh ${label} — mọi tài khoản đã cập nhật realtime!`
        : `👁 Đã hiện lại lịch chi nhánh ${label} — mọi tài khoản đã cập nhật realtime!`);
      setTimeout(() => setSuccessMsg(null), 4000);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Không lưu được trạng thái ẩn/hiện lịch chi nhánh.');
    } finally {
      setBranchVisibilityBusy('');
    }
  };

  const handleSaveMaintenance = async (updatedMaintenance: any, successText = 'Đã cập nhật trạng thái bảo trì hệ thống!') => {
    setAdminActionBusy('maint');
    try {
      const saved: any = await apiRequest('/admin/maintenance', {
        method: 'POST',
        body: JSON.stringify(updatedMaintenance),
      });
      // Lấy đúng bản server đã merge (không dùng echo request) + đọc lại xác minh
      // để không bao giờ báo thành công giả khi server chưa nhận.
      setMaintenance(saved || {});
      const verify: any = await apiRequest('/admin/maintenance').catch(() => null);
      if (verify) setMaintenance(verify);
      const wantEmp = !!updatedMaintenance.employee_web_maintenance;
      const wantSys = !!updatedMaintenance.system_maintenance;
      const got = verify || saved || {};
      if (!!got.employee_web_maintenance !== wantEmp || !!got.system_maintenance !== wantSys) {
        setErrorMsg('Máy chủ chưa nhận trạng thái bảo trì! Kiểm tra mạng rồi bấm lại.');
        return;
      }
      if ((saved as any)?._sheetPersisted === false) {
        setSuccessMsg('Đã bật bảo trì, nhưng chưa ghi được lên Google Sheets — restart server có thể mất cờ, bấm lưu lại!');
      } else {
        setSuccessMsg(successText);
      }
      setTimeout(() => setSuccessMsg(null), 3000);
    } catch (err: any) {
      setErrorMsg(err.message);
    } finally {
      setAdminActionBusy(null);
    }
  };

  // Lưu lịch giao diện sự kiện. Bật lịch: bắt buộc chọn sự kiện + thời điểm
  // bắt đầu/kết thúc (giờ máy Admin -> ISO UTC). Tắt lịch: cổng NV trở về
  // giao diện người dùng đã chọn (mặc định).
  // ===== Quản Lý Phiếu "Cập Nhật Ca" (Admin Web) =====
  const [shiftReRegCfg, setShiftReRegCfg] = useState<any>(() => {
    try {
      const saved = localStorage.getItem('ubm_shift_rereg_config');
      if (saved) return JSON.parse(saved);
    } catch {}
    return null;
  });
  const [shiftReRegBusy, setShiftReRegBusy] = useState(false);
  const [shiftReRegFrom, setShiftReRegFrom] = useState('');
  const [shiftReRegTo, setShiftReRegTo] = useState('');
  const [shiftReRegClose, setShiftReRegClose] = useState('23:59');

  const fetchShiftReRegConfig = async () => {
    try {
      const c: any = await apiRequest('/admin/shift-re-registration/config');
      setShiftReRegCfg(c);
      setShiftReRegFrom(String(c?.from || ''));
      setShiftReRegTo(String(c?.to || ''));
      setShiftReRegClose(String(c?.closeTime || '23:59'));
      try { localStorage.setItem('ubm_shift_rereg_config', JSON.stringify(c)); } catch {}
    } catch {}
  };

  useEffect(() => {
    if (currentUser?.role !== 'ADMIN') return;
    fetchShiftReRegConfig();
  }, [currentUser?.role, activeTab]);

  const handleToggleShiftReReg = async () => {
    if (shiftReRegBusy) return;
    setShiftReRegBusy(true);
    const isDemo = typeof window !== 'undefined' && (new URLSearchParams(window.location.search).get('demo') === '1' || currentUser?.id === 'demo-admin');
    try {
      const next = !shiftReRegCfg?.enabled;
      const fromVal = shiftReRegFrom || '2026-10-01';
      const toVal = shiftReRegTo || '2026-10-31';
      const closeVal = shiftReRegClose || '23:59';
      let c: any = null;
      try {
        c = await apiRequest('/admin/shift-re-registration/config', {
          method: 'PUT',
          body: JSON.stringify({
            enabled: next,
            from: fromVal,
            to: toVal,
            closeTime: closeVal,
          }),
        });
      } catch (apiErr: any) {
        if (isDemo || !c) {
          c = {
            enabled: next,
            from: fromVal,
            to: toVal,
            closeTime: closeVal,
            endsAt: `${toVal}T${closeVal}:00+07:00`,
            updatedAt: new Date().toISOString(),
            updatedBy: currentUser?.fullName || 'ADMIN',
          };
        } else {
          throw apiErr;
        }
      }
      setShiftReRegCfg(c);
      setShiftReRegFrom(String(c?.from || ''));
      setShiftReRegTo(String(c?.to || ''));
      setShiftReRegClose(String(c?.closeTime || '23:59'));
      try {
        localStorage.setItem('ubm_shift_rereg_config', JSON.stringify(c));
        window.dispatchEvent(new Event('storage'));
        window.dispatchEvent(new CustomEvent('ubm:shift-rereg-reload', { detail: c }));
      } catch {}
      showToast(next
        ? `🟢 Đã MỞ phiếu (${c.from} → ${c.to} đóng ${c.closeTime}) — Cổng NV hiển thị tab "7. Cập Nhật Ca Làm" ngay!`
        : '⚫ Đã ĐÓNG phiếu — Tab "7. Cập Nhật Ca Làm" ẩn khỏi cổng nhân viên.');
    } catch (e: any) {
      showToast(e?.message || 'Lỗi lưu cấu hình phiếu!', 'WARNING');
    } finally {
      setShiftReRegBusy(false);
    }
  };

  const handleSaveThemeSchedule = async (enabled: boolean) => {
    const payload: any = {
      ...maintenance,
      theme_event: themeEvent,
      theme_schedule_enabled: enabled,
    };

    if (enabled) {
      if (!ADMIN_EVENT_THEMES.some((t) => t.id === themeEvent)) {
        setErrorMsg('Vui lòng chọn sự kiện cho giao diện cổng nhân viên!');
        setTimeout(() => setErrorMsg(null), 3000);
        return;
      }
      const start = themeStartInput ? Date.parse(themeStartInput) : NaN;
      const end = themeEndInput ? Date.parse(themeEndInput) : NaN;
      if (!Number.isFinite(start) || !Number.isFinite(end)) {
        setErrorMsg('Vui lòng chọn đầy đủ ngày giờ bắt đầu và kết thúc sự kiện!');
        setTimeout(() => setErrorMsg(null), 3000);
        return;
      }
      if (end <= start) {
        setErrorMsg('Ngày giờ kết thúc phải sau ngày giờ bắt đầu sự kiện!');
        setTimeout(() => setErrorMsg(null), 3000);
        return;
      }
      if (end <= Date.now()) {
        setErrorMsg('Ngày giờ kết thúc sự kiện phải ở tương lai!');
        setTimeout(() => setErrorMsg(null), 3000);
        return;
      }
      payload.theme_start_at = new Date(start).toISOString();
      payload.theme_end_at = new Date(end).toISOString();
    } else {
      payload.theme_start_at = null;
      payload.theme_end_at = null;
    }

    await handleSaveMaintenance(
      payload,
      enabled
        ? 'Đã lưu lịch giao diện sự kiện cho cổng nhân viên!'
        : 'Đã tắt lịch giao diện sự kiện — cổng nhân viên dùng giao diện mặc định!',
    );
  };

  // Chọn sự kiện và áp dụng trực tiếp cho Cổng Quản Trị
  const handleSelectAdminThemeEvent = async (themeId: string) => {
    setAdminThemeEvent(themeId);
    try {
      localStorage.setItem('ubm_admin_theme_event', themeId);
    } catch {}
    if (adminThemeEnabled) {
      applyThemeToDOM(themeId, true);
      if (currentUser?.role === 'ADMIN') {
        const themeName = ADMIN_EVENT_THEMES.find((t) => t.id === themeId)?.name || themeId;
        await handleSaveMaintenance(
          {
            ...maintenance,
            admin_theme_event: themeId,
            admin_theme_enabled: true,
            admin_halloween_theme: themeId === 'halloween',
          },
          `Đã chuyển sang giao diện ${themeName} cho Cổng Admin!`,
        ).catch(() => null);
      }
    }
  };

  // Bật/tắt và đồng bộ giao diện sự kiện cho Cổng Admin
  const handleToggleAdminTheme = async (nextVal: boolean) => {
    setAdminThemeEnabled(nextVal);
    try {
      localStorage.setItem('ubm_admin_theme_enabled', String(nextVal));
    } catch {}
    applyThemeToDOM(adminThemeEvent, nextVal);
    if (currentUser?.role === 'ADMIN') {
      const themeName = ADMIN_EVENT_THEMES.find((t) => t.id === adminThemeEvent)?.name || 'sự kiện';
      await handleSaveMaintenance(
        {
          ...maintenance,
          admin_theme_event: adminThemeEvent,
          admin_theme_enabled: nextVal,
          admin_halloween_theme: nextVal && adminThemeEvent === 'halloween',
        },
        nextVal
          ? `Đã BẬT giao diện ${themeName} cho Cổng Admin!`
          : 'Đã TẮT giao diện sự kiện, trở về giao diện Chuẩn!',
      ).catch(() => null);
    }
  };

  // Backward-compatible alias
  const handleToggleAdminEventTheme = handleToggleAdminTheme;

  const handleSaveSystemSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/admin/system-settings', {
        method: 'PUT',
        body: JSON.stringify(systemSettings),
      });
      setSuccessMsg('Đã lưu cấu hình kỹ thuật hệ thống!');
      setTimeout(() => setSuccessMsg(null), 3000);
    } catch (err: any) {
      setErrorMsg(err.message);
    }
  };

  const loadSaydiVoices = async () => {
    setSaydiVoiceLoading(true);
    try {
      const cfg: any = await apiRequest('/announcements/voices');
      const enabled = !!cfg?.enabled;
      const defaultVoiceId = String(cfg?.defaultVoiceId || 'vi-adam');
      setSaydiVoiceConfig({
        enabled,
        defaultVoiceId,
        voices: Array.isArray(cfg?.voices) ? cfg.voices : [],
        message: cfg?.message,
      });
      setBroadcastVoiceEnabled(enabled);
      setBroadcastVoiceId((prev) => prev || defaultVoiceId);
    } catch (err: any) {
      setSaydiVoiceConfig({
        enabled: false,
        defaultVoiceId: 'vi-adam',
        voices: [],
        message: err?.message || 'Không tải được danh sách giọng đọc SaydiVoice.',
      });
      setBroadcastVoiceEnabled(false);
    } finally {
      setSaydiVoiceLoading(false);
    }
  };

  const openBroadcastModal = () => {
    setShowBroadcastModal(true);
    void loadSaydiVoices();
  };

  const handlePreviewAnnouncementVoice = async () => {
    const text = String(
      broadcastVoiceText
      || [broadcastForm.title, broadcastForm.summary].filter((s) => String(s || '').trim()).join('. '),
    ).trim();
    if (!text) {
      setErrorMsg('Vui lòng nhập tiêu đề hoặc nội dung thông báo trước khi nghe thử.');
      setTimeout(() => setErrorMsg(null), 4000);
      return;
    }
    setVoicePreviewBusy(true);
    try {
      const res = await fetch(`${getApiBase()}/announcements/preview`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${getAuthToken()}`,
        },
        body: JSON.stringify({ text, voiceId: broadcastVoiceId || saydiVoiceConfig.defaultVoiceId }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error((data as any)?.message || `SaydiVoice trả lỗi HTTP ${res.status}`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      try { voicePreviewAudioRef.current?.pause(); } catch { /* bỏ qua */ }
      const audio = new Audio(url);
      voicePreviewAudioRef.current = audio;
      audio.onended = () => URL.revokeObjectURL(url);
      await audio.play();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Không nghe thử được giọng đọc SaydiVoice.');
      setTimeout(() => setErrorMsg(null), 6000);
    } finally {
      setVoicePreviewBusy(false);
    }
  };

  // Nghe lại giọng đọc của thông báo đã phát thanh (trong Trung tâm thông báo).
  const [notifAudioBusy, setNotifAudioBusy] = useState<string | null>(null);
  const [notifAudioPlaying, setNotifAudioPlaying] = useState<string | null>(null);
  const notifAudioRef = useRef<HTMLAudioElement | null>(null);
  const notifAudioUrlRef = useRef<string | null>(null);

  const toggleAnnouncementAudio = async (notif: any) => {
    const id = String(notif?.notification_id || notif?.id || '');
    if (!id) return;
    const player = notifAudioRef.current;
    if (player && notifAudioPlaying === id) {
      try { player.pause(); } catch { /* bỏ qua */ }
      if (notifAudioUrlRef.current) URL.revokeObjectURL(notifAudioUrlRef.current);
      notifAudioRef.current = null;
      notifAudioUrlRef.current = null;
      setNotifAudioPlaying(null);
      return;
    }
    try { player?.pause(); } catch { /* bỏ qua */ }
    if (notifAudioUrlRef.current) URL.revokeObjectURL(notifAudioUrlRef.current);
    notifAudioRef.current = null;
    notifAudioUrlRef.current = null;
    setNotifAudioPlaying(null);
    setNotifAudioBusy(id);
    try {
      const res = await fetch(`${getApiBase()}${notif?.audio_url || `/announcements/${encodeURIComponent(id)}/audio`}`, {
        headers: { Authorization: `Bearer ${getAuthToken()}` },
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error((data as any)?.message || `Không tải được giọng đọc (HTTP ${res.status})`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      notifAudioRef.current = audio;
      notifAudioUrlRef.current = url;
      setNotifAudioPlaying(id);
      audio.onended = () => {
        URL.revokeObjectURL(url);
        if (notifAudioRef.current === audio) {
          notifAudioRef.current = null;
          notifAudioUrlRef.current = null;
          setNotifAudioPlaying(null);
        }
      };
      await audio.play();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Không phát được giọng đọc thông báo.');
      setTimeout(() => setErrorMsg(null), 5000);
    } finally {
      setNotifAudioBusy(null);
    }
  };

  const handleSendBroadcast = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const body: any = {
        title: broadcastForm.title,
        summary: broadcastForm.summary,
        severity: broadcastForm.severity,
        recipientIds: broadcastForm.recipientIds === 'ALL' ? ['ALL'] : [broadcastForm.recipientIds],
      };
      if (saydiVoiceConfig.enabled) {
        body.generateVoice = broadcastVoiceEnabled;
        body.voiceId = broadcastVoiceId || saydiVoiceConfig.defaultVoiceId;
        if (broadcastVoiceText.trim()) body.voiceText = broadcastVoiceText.trim();
      }

      const result: any = await apiRequest('/announcements', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      setShowBroadcastModal(false);
      setBroadcastVoiceText('');
      const voice = result?.voice;
      if (voice?.generated) {
        setSuccessMsg('Đã gửi thông báo phát thanh kèm giọng đọc SaydiVoice thành công!');
      } else if (voice?.error) {
        setSuccessMsg(`Đã gửi thông báo, nhưng chưa tạo được giọng đọc: ${voice.error}`);
      } else {
        setSuccessMsg('Đã gửi thông báo phát thanh thành công!');
      }
      setTimeout(() => setSuccessMsg(null), 5000);
      await loadAllData();
    } catch (err: any) {
      setErrorMsg(err.message);
    }
  };

  // Filtered employees
  const filteredEmployees = allEmployees.filter(emp => {
    const matchSearch = empSearch === '' ||
      emp.full_name?.toLowerCase().includes(empSearch.toLowerCase()) ||
      emp.employee_code?.toLowerCase().includes(empSearch.toLowerCase()) ||
      emp.phone_normalized?.includes(empSearch);
    const matchGroup = empGroupFilter === 'ALL'
      || (empGroupFilter === 'CUA_HANG' ? financeBlockOf(emp) === 'CUA_HANG' : emp.group === empGroupFilter);
    const matchBranch = empBranchFilter === 'ALL' ||
      (empBranchFilter === 'VAN_PHONG' && (emp.group === 'VAN_PHONG' || emp.group === 'SALE' || emp.default_branch_id === 'VAN_PHONG')) ||
      (empBranchFilter === 'XUONG_SX' && (emp.group === 'XUONG' || emp.default_branch_id === 'XUONG_SX')) ||
      emp.default_branch_id === empBranchFilter;
    return matchSearch && matchGroup && matchBranch;
  });

  // Filtered employee accounts & activation unified list
  const activationDataList = useMemo(() => {
    const items = allEmployees.map(emp => {
      const cleanPhone = (emp.phone_normalized || emp.phone || '').replace(/\D/g, '');
      const acc = employeeAccounts.find(a => 
        a.employee_id === emp.employee_id || 
        a.account_id === emp.employee_id || 
        (cleanPhone && a.phone_normalized?.replace(/\D/g, '') === cleanPhone)
      );
      const isLocked = !!(emp.account_locked || (emp as any).account_status === 'LOCKED' || acc?.account_status === 'LOCKED');
      return {
        id: emp.employee_id,
        accountId: acc?.account_id || `ACC_${emp.employee_id}`,
        employeeCode: emp.employee_code || '—',
        fullName: emp.full_name,
        phone: emp.phone_normalized || emp.phone,
        group: emp.group || 'STORE',
        employmentStatus: emp.employment_status,
        displayBranch: getDisplayBranch(emp.default_branch_id, emp.group),
        // Khóa màu theo nhóm thật (không so chuỗi hiển thị vì không bao giờ khớp).
        branchKind: emp.group === 'VAN_PHONG' || emp.group === 'SALE' ? 'HQ' : emp.group === 'XUONG' ? 'FACTORY' : 'STORE',
        accountStatus: isLocked ? 'LOCKED' : (acc ? 'ACTIVE' : 'NO_ACCOUNT'),
        // Mã PIN: danh sách chỉ trả has_pin; pin_code chỉ còn ở response tạo tài khoản
        // (hiển thị một lần). Khi bị khóa thì PIN bị xóa hoàn toàn.
        pinCode: isLocked ? '' : ((acc as any)?.pin_code || ''),
        hasPin: isLocked ? false : (!!((acc as any)?.pin_code) || !!(acc as any)?.has_pin),
        version: acc?.version || emp.version || 1,
        hasRealAccount: !!acc,
        // Mã khởi tạo, NV chưa đổi -> hiển thị trạng thái chờ đổi PIN
        pinMustChange: acc?.pin_must_change === true,
        // Lần đổi/cấp PIN gần nhất (đổi PIN riêng, reset, xoay kỳ) để theo dõi tháng.
        pinUpdatedAt: (acc as any)?.pin_changed_at || (acc as any)?.updated_at || '',
        isOrphan: false,
      };
    });

    // Dòng mồ côi: còn tài khoản nhưng đã mất hồ sơ NHAN_VIEN_MASTER —
    // gắn cờ để nút Xóa gọi API xóa tài khoản trực tiếp (không báo 404 oan).
    employeeAccounts.forEach(acc => {
      const cleanPhone = (acc.phone_normalized || '').replace(/\D/g, '');
      if (!items.some(i => i.id === acc.employee_id || i.accountId === acc.account_id || (cleanPhone && i.phone?.replace(/\D/g, '') === cleanPhone))) {
        items.push({
          id: acc.employee_id,
          accountId: acc.account_id,
          employeeCode: acc.employee_id,
          fullName: 'Nhân viên ' + acc.phone_normalized,
          phone: acc.phone_normalized,
          group: 'STORE',
          employmentStatus: 'PRE_ONBOARDING',
          displayBranch: getDisplayBranch(acc.branch_scope),
          branchKind: 'STORE',
          accountStatus: acc.account_status === 'LOCKED' ? 'LOCKED' : 'ACTIVE',
          pinCode: acc.account_status === 'LOCKED' ? '' : ((acc as any)?.pin_code || ''),
          hasPin: acc.account_status === 'LOCKED' ? false : (!!((acc as any)?.pin_code) || !!(acc as any)?.has_pin),
          version: acc.version || 1,
          hasRealAccount: true,
          pinMustChange: acc.pin_must_change === true,
          pinUpdatedAt: (acc as any)?.pin_changed_at || (acc as any)?.updated_at || '',
          isOrphan: true,
        });
      }
    });

    // Đánh dấu SĐT trùng realtime từ dữ liệu đã tải (đồng bộ với socket loadAllData).
    const phoneCount = new Map<string, number>();
    for (const it of items) {
      const k = (it.phone || '').replace(/\D/g, '');
      if (k) phoneCount.set(k, (phoneCount.get(k) || 0) + 1);
    }
    for (const it of items) {
      const k = (it.phone || '').replace(/\D/g, '');
      (it as any).isDuplicatePhone = !!k && (phoneCount.get(k) || 0) > 1;
    }

    return items;
  }, [allEmployees, employeeAccounts]);

  const filteredActivationItems = useMemo(() => {
    return activationDataList.filter(item => {
      // Sub-tab filter (không còn tab Chờ kích hoạt / Tạm khóa — PIN là cửa duy nhất)
      let matchSubTab = true;
      if (activationSubTab === 'ALL') {
        matchSubTab = true;
      } else if (activationSubTab === 'PROBATION') {
        matchSubTab = item.employmentStatus === 'PROBATION';
      } else if (activationSubTab === 'OFFICIAL') {
        matchSubTab = item.employmentStatus === 'OFFICIAL';
      } else if (activationSubTab === 'VAN_PHONG') {
        matchSubTab = item.group === 'VAN_PHONG';
      } else if (activationSubTab === 'XUONG') {
        matchSubTab = item.group === 'XUONG';
      } else if (activationSubTab === 'SALE') {
        matchSubTab = item.group === 'SALE';
      }

      // Search filter
      const query = accountSearch.trim().toLowerCase();
      const matchSearch = !query ||
        item.phone?.includes(query) ||
        item.employeeCode?.toLowerCase().includes(query) ||
        item.fullName?.toLowerCase().includes(query) ||
        item.displayBranch?.toLowerCase().includes(query);

      const matchDuplicate = !onlyDuplicatePhones || !!(item as any).isDuplicatePhone;
      return matchSubTab && matchSearch && matchDuplicate;
    });
  }, [activationDataList, activationSubTab, accountSearch, onlyDuplicatePhones]);

  const countAll = activationDataList.length;
  const countProbation = activationDataList.filter(i => i.employmentStatus === 'PROBATION').length;
  const countOfficial = activationDataList.filter(i => i.employmentStatus === 'OFFICIAL').length;
  const countOffice = activationDataList.filter(i => i.group === 'VAN_PHONG').length;
  const countFactory = activationDataList.filter(i => i.group === 'XUONG').length;
  const countSales = activationDataList.filter(i => i.group === 'SALE').length;
  const pendingPinCount = activationDataList.filter(i => i.pinMustChange && i.hasPin && i.hasRealAccount).length;
  // SĐT trùng: đếm cả số hồ sơ và số nhóm SĐT để HR biết quy mô cần đối soát.
  const duplicateProfileCount = activationDataList.filter(i => !!(i as any).isDuplicatePhone).length;
  const duplicatePhoneGroupCount = new Set(
    activationDataList
      .filter(i => !!(i as any).isDuplicatePhone)
      .map(i => (i.phone || '').replace(/\D/g, ''))
      .filter(Boolean),
  ).size;

  // Tổng quan PIN tháng hiện tại cho Admin/HR quan sát (kỳ xoay 1-5 hàng tháng).
  const pinMonthStats = (() => {
    const d = new Date();
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const real = activationDataList.filter(i => i.hasRealAccount);
    const changed = real.filter(i => !i.pinMustChange && (i.pinUpdatedAt || '').slice(0, 7) >= key);
    const pending = real.filter(i => i.pinMustChange);
    return { key, total: real.length, changed: changed.length, pending: pending.length };
  })();
  const fmtPinTime = (s: string) => {
    if (!s) return '—';
    try {
      return new Date(s).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    } catch { return '—'; }
  };

  // Check if opened via QR scan from mobile phone for Zalo Auth Confirmation
  if (typeof window !== 'undefined') {
    const urlParams = new URLSearchParams(window.location.search);
    const isZaloAuth = urlParams.get('zalo_auth') === '1' || urlParams.get('zalo_connect') === '1';
    if (isZaloAuth) {
      const hrName = urlParams.get('hr') || 'Quản Trị Nhân Sự HR';
      const sessionToken = urlParams.get('session') || 'UBM_ZALO';
      return <ZaloMobileAuthView hrName={hrName} sessionToken={sessionToken} />;
    }
  }

  // =========================================================================
  // RENDER 1: GIAO DIỆN ĐĂNG NHẬP CỔNG QUẢN TRỊ HỆ THỐNG (KHI CHƯA ĐĂNG NHẬP)
  // =========================================================================
  if (!currentUser) {
    return (
      <div style={{
        minHeight: '100vh',
        width: '100vw',
        background: 'radial-gradient(circle at 15% 15%, #FFF0F5 0%, #FFF8F4 55%, #FDE8EF 100%)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '24px',
        boxSizing: 'border-box',
        fontFamily: 'Inter, system-ui, -apple-system, sans-serif',
      }}>
        <div style={{
          width: '100%',
          maxWidth: '460px',
          backgroundColor: '#FFFFFF',
          borderRadius: '16px',
          boxShadow: '0 12px 40px rgba(232, 93, 146, 0.12), 0 4px 12px rgba(39, 49, 66, 0.04)',
          border: '1px solid #F0E2DE',
          overflow: 'hidden',
        }}>
          {/* Header Brand */}
          <div style={{
            padding: '32px 32px 24px',
            textAlign: 'center',
            borderBottom: '1px solid #F8ECE8',
            backgroundColor: '#FFFBF9',
          }}>
            <div style={{
              position: 'relative',
              width: '76px',
              height: '76px',
              borderRadius: '16px',
              backgroundColor: '#FFFFFF',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              margin: '0 auto 14px',
              boxShadow: '0 4px 14px rgba(232, 93, 146, 0.16)',
              overflow: 'visible',
              border: '2px solid #F8DDE7',
            }}>
              <div style={{ width: '100%', height: '100%', borderRadius: '14px', overflow: 'hidden' }}>
                <img src="/logo.jpg" alt="Ụm Bò Milk" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
              </div>
              {adminThemeEnabled && <AdminEventLogoAccessory themeId={adminThemeEvent} />}
            </div>
            <h1 style={{
              fontSize: '22px',
              fontWeight: 800,
              color: '#273142',
              letterSpacing: '-0.4px',
              margin: '0 0 6px',
            }}>
              ỤM BÒ MILK HR SYSTEM
            </h1>
            <div style={{
              fontSize: '13px',
              fontWeight: 600,
              color: '#E85D92',
              letterSpacing: '0.2px',
            }}>
              CỔNG QUẢN TRỊ HỆ THỐNG V5.1
            </div>
            <p style={{
              fontSize: '12px',
              color: '#6B7280',
              marginTop: '6px',
              marginBottom: 0,
            }}>
              Dành cho Quản trị viên, Nhân sự, Quản lý cửa hàng, Tài chính & Marketing
            </p>
          </div>

          {/* Form Content */}
          <div style={{ padding: '32px' }}>
            {loginError && (
              <div style={{
                padding: '12px 16px',
                borderRadius: '8px',
                backgroundColor: '#FEE2E2',
                color: '#EF4444',
                fontSize: '13px',
                fontWeight: 600,
                marginBottom: '20px',
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
              }}>
                <AlertTriangle size={18} />
                <span>{loginError}</span>
              </div>
            )}

            <form onSubmit={handleLogin} style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
              <div>
                <label style={{
                  display: 'block',
                  fontSize: '13px',
                  fontWeight: 700,
                  color: '#273142',
                  marginBottom: '6px',
                }}>
                  Tên Đăng Nhập
                </label>
                <div style={{ position: 'relative' }}>
                  <input
                    required
                    type="text"
                    value={loginUsername}
                    onChange={(e) => setLoginUsername(e.target.value)}
                    placeholder="Nhập username (ví dụ: admin)"
                    style={{
                      width: '100%',
                      padding: '12px 14px',
                      borderRadius: '8px',
                      border: '1.5px solid #F0E2DE',
                      fontSize: '14px',
                      fontWeight: 500,
                      outline: 'none',
                      backgroundColor: '#FAFAFA',
                      boxSizing: 'border-box',
                      color: '#273142',
                      transition: 'border-color 0.2s',
                    }}
                    onFocus={(e) => e.target.style.borderColor = '#E85D92'}
                    onBlur={(e) => e.target.style.borderColor = '#F0E2DE'}
                  />
                </div>
              </div>

              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                  <label style={{
                    fontSize: '13px',
                    fontWeight: 700,
                    color: '#273142',
                  }}>
                    Mật Khẩu
                  </label>
                </div>
                <div style={{ position: 'relative' }}>
                  <input
                    required
                    type={showPassword ? 'text' : 'password'}
                    value={loginPassword}
                    onChange={(e) => setLoginPassword(e.target.value)}
                    placeholder="Nhập mật khẩu quản trị..."
                    style={{
                      width: '100%',
                      padding: '12px 42px 12px 14px',
                      borderRadius: '8px',
                      border: '1.5px solid #F0E2DE',
                      fontSize: '14px',
                      fontWeight: 500,
                      outline: 'none',
                      backgroundColor: '#FAFAFA',
                      boxSizing: 'border-box',
                      color: '#273142',
                      transition: 'border-color 0.2s',
                    }}
                    onFocus={(e) => e.target.style.borderColor = '#E85D92'}
                    onBlur={(e) => e.target.style.borderColor = '#F0E2DE'}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    style={{
                      position: 'absolute',
                      right: '12px',
                      top: '50%',
                      transform: 'translateY(-50%)',
                      border: 'none',
                      background: 'transparent',
                      cursor: 'pointer',
                      color: '#6B7280',
                      display: 'flex',
                      alignItems: 'center',
                    }}
                  >
                    {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={loading}
                style={{
                  width: '100%',
                  padding: '13px',
                  borderRadius: '8px',
                  backgroundColor: '#E85D92',
                  color: '#FFFFFF',
                  fontWeight: 700,
                  fontSize: '15px',
                  border: 'none',
                  cursor: loading ? 'not-allowed' : 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                  boxShadow: '0 4px 14px rgba(232, 93, 146, 0.3)',
                  transition: 'background-color 0.2s, transform 0.1s',
                  marginTop: '6px',
                }}
                onMouseOver={(e) => { if (!loading) (e.target as any).style.backgroundColor = '#D6457E'; }}
                onMouseOut={(e) => { if (!loading) (e.target as any).style.backgroundColor = '#E85D92'; }}
              >
                {loading ? (
                  <>
                    <RefreshCw size={18} style={{ animation: 'spin 1s linear infinite' }} />
                    <span>Đang Xác Thực...</span>
                  </>
                ) : (
                  <>
                    <Lock size={18} />
                    <span>Đăng Nhập Quản Trị</span>
                  </>
                )}
              </button>
            </form>
            {/* Discreet Server Connection Setting */}
            <div style={{ marginTop: '22px', textAlign: 'center' }}>
              <button
                type="button"
                onClick={() => setShowServerConfig(!showServerConfig)}
                style={{
                  background: 'none',
                  border: 'none',
                  color: '#9CA3AF',
                  fontSize: '11px',
                  cursor: 'pointer',
                  textDecoration: 'underline',
                  padding: '4px 8px',
                }}
              >
                ⚙️ {showServerConfig ? 'Đóng cấu hình máy chủ' : 'Cấu hình địa chỉ máy chủ API (Nếu deploy riêng lẻ)'}
              </button>

              {showServerConfig && (
                <div style={{
                  marginTop: '10px',
                  padding: '12px',
                  backgroundColor: '#F9FAFB',
                  borderRadius: '8px',
                  border: '1px solid #E5E7EB',
                  textAlign: 'left',
                }}>
                  <label style={{ fontSize: '11px', fontWeight: 600, color: '#4B5563', display: 'block', marginBottom: '4px' }}>
                    Địa chỉ Backend API (Mặc định: <code style={{ color: '#E85D92' }}>{customApiUrl || getApiBase()}</code>)
                  </label>
                  <div style={{ display: 'flex', gap: '6px' }}>
                    <input
                      type="url"
                      placeholder="https://umbomilk-nhansu-diemdanh.duckdns.org/api"
                      value={customApiUrl}
                      onChange={(e) => setCustomApiUrlState(e.target.value)}
                      style={{
                        flex: 1,
                        padding: '6px 10px',
                        fontSize: '12px',
                        border: '1px solid #D1D5DB',
                        borderRadius: '6px',
                        outline: 'none',
                        backgroundColor: '#FFFFFF',
                      }}
                    />
                    <button
                      type="button"
                      onClick={async () => {
                        const raw = (customApiUrl || '').trim().replace(/\/+$/, '');
                        if (raw && !/^https?:\/\/.+\..+/.test(raw)) {
                          setErrorMsg('Địa chỉ Backend phải dạng https://... (VD https://umbomilk-nhansu-diemdanh.duckdns.org)!');
                          return;
                        }
                        setCustomApiUrl(raw);
                        setSuccessMsg('⏳ Đang kiểm tra kết nối máy chủ...');
                        try {
                          const base = raw || getApiBase();
                          const ctrl = new AbortController();
                          const t = setTimeout(() => ctrl.abort(), 25000);
                          const res = await fetch(`${base}/ping`, { signal: ctrl.signal }).finally(() => clearTimeout(t));
                          if (!res.ok) throw new Error(`HTTP ${res.status}`);
                          setSuccessMsg(`Đã lưu + kết nối OK (${base})!`);
                        } catch {
                          setErrorMsg(`Đã lưu nhưng ${raw || getApiBase()} không phản hồi! Kiểm tra lại địa chỉ hoặc mạng — mọi chức năng sẽ lỗi cho tới khi đúng.`);
                        }
                        setTimeout(() => { setSuccessMsg(null); setErrorMsg(null); }, 5000);
                      }}
                      style={{
                        padding: '6px 12px',
                        backgroundColor: '#E85D92',
                        color: '#FFF',
                        fontSize: '12px',
                        fontWeight: 600,
                        border: 'none',
                        borderRadius: '6px',
                        cursor: 'pointer',
                      }}
                    >
                      Lưu
                    </button>
                  </div>
                  <div style={{ fontSize: '10px', color: '#9CA3AF', marginTop: '4px' }}>
                    💡 Để trống để tự động nhận diện theo tên miền hiện tại (All-in-One).
                  </div>
                </div>
              )}
            </div>
            <div style={{ marginTop: '14px', textAlign: 'center', fontSize: '10px', color: '#9CA3AF' }}>
              Bản app: <code>{APP_COMMIT}</code> • Bản API: <code>{apiCommit || 'đang kiểm tra...'}</code>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // =========================================================================
  // RENDER 2: GIAO DIỆN CHÍNH SAU KHI ĐĂNG NHẬP (ADMIN / HR / STORE / FIN / MKT)
  // =========================================================================
  return (
    <div style={{ display: 'flex', height: '100vh', width: '100vw', backgroundColor: 'var(--bg)', overflow: 'hidden', position: 'relative' }}>
      {adminThemeEnabled && <ThemeAmbientEffects themeId={adminThemeEvent as any} />}
      {/* SIDEBAR NAVIGATION */}
      <aside style={{
        width: '260px',
        backgroundColor: 'var(--surface)',
        borderRight: '1px solid var(--border)',
        display: 'flex',
        flexDirection: 'column',
        zIndex: 10,
      }}>
        {/* Brand Header */}
        <div style={{ padding: '20px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: '12px' }}>
          <div style={{
            position: 'relative',
            width: '42px',
            height: '42px',
            borderRadius: '10px',
            backgroundColor: '#FFFFFF',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            overflow: 'visible',
            border: '1.5px solid var(--border)',
            boxShadow: '0 2px 6px rgba(0,0,0,0.06)',
            flexShrink: 0,
          }}>
            <div style={{ width: '100%', height: '100%', borderRadius: '8px', overflow: 'hidden' }}>
              <img src="/logo.jpg" alt="Ụm Bò Milk" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
            </div>
            {adminThemeEnabled && <AdminEventLogoAccessory themeId={adminThemeEvent} />}
          </div>
          <div>
            <div style={{ fontWeight: 800, fontSize: '15px', color: 'var(--brand)', letterSpacing: '-0.3px', display: 'flex', alignItems: 'center' }}>
              ỤM BÒ MILK
              {adminThemeEnabled && <AdminTitleOrnament themeId={adminThemeEvent} />}
            </div>
            <div style={{ fontSize: '11px', color: 'var(--text-muted)', fontWeight: 600 }}>
              HR ADMIN PORTAL V5.1
            </div>
          </div>
        </div>

        {/* Dynamic Role Navigation Items */}
        <nav style={{ padding: '12px 8px', flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '3px' }}>
          {(() => {
            const role = currentUser?.role || 'ADMIN';
            const groups = ROLE_TAB_GROUPS[role];
            // Vai trò có nhóm (HR): sidebar chỉ hiện tab lớn, tab con nằm trong nội dung.
            if (groups) {
              return groups.map((group) => {
                const Icon = group.icon;
                const isActive = group.tabs.some((t) => t.id === activeTab);
                return (
                  <button
                    key={group.id}
                    onClick={() => { if (!isActive) setActiveTab(group.tabs[0].id); }}
                    title={group.tabs.map((t) => t.label).join(' • ')}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '10px',
                      padding: '9px 12px',
                      borderRadius: 'var(--radius-sm)',
                      fontSize: '12.5px',
                      fontWeight: 600,
                      color: isActive ? 'var(--brand)' : 'var(--text)',
                      backgroundColor: isActive ? 'var(--brand-soft)' : 'transparent',
                      border: 'none',
                      cursor: 'pointer',
                      textAlign: 'left',
                      width: '100%',
                      boxSizing: 'border-box',
                    }}
                  >
                    <Icon size={16} style={{ flexShrink: 0 }} />
                    <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{group.label}</span>
                    {group.tabs.length > 1 && (
                      <span style={{
                        fontSize: '10px',
                        fontWeight: 800,
                        minWidth: '18px',
                        height: '18px',
                        padding: '0 5px',
                        borderRadius: '999px',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        backgroundColor: isActive ? 'var(--brand)' : 'var(--border)',
                        color: isActive ? '#FFF' : 'var(--text-muted)',
                      }}>{group.tabs.length}</span>
                    )}
                  </button>
                );
              });
            }
            return (ROLE_TABS[role] || ROLE_TABS.ADMIN).map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '10px',
                    padding: '9px 12px',
                    borderRadius: 'var(--radius-sm)',
                    fontSize: '12.5px',
                    fontWeight: 600,
                    color: isActive ? 'var(--brand)' : 'var(--text)',
                    backgroundColor: isActive ? 'var(--brand-soft)' : 'transparent',
                    border: 'none',
                    cursor: 'pointer',
                    textAlign: 'left',
                    width: '100%',
                    boxSizing: 'border-box',
                  }}
                >
                  <Icon size={16} style={{ flexShrink: 0 }} />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{tab.label}</span>
                  {isBetaFeature(tab.id) && <BetaChip />}
                </button>
              );
            });
          })()}
        </nav>

        {/* Current User & Logout Button */}
        <div style={{ padding: '16px', borderTop: '1px solid var(--border)', backgroundColor: 'var(--bg)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '12px' }}>
            <div style={{
              width: '36px',
              height: '36px',
              borderRadius: '50%',
              backgroundColor: 'var(--brand)',
              color: '#FFF',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontWeight: 700,
              fontSize: '14px',
            }}>
              {currentUser?.fullName?.charAt(0) || 'U'}
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: '13px', fontWeight: 700, color: 'var(--text)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {currentUser?.fullName}
              </div>
              <div style={{ fontSize: '11px', color: 'var(--brand)', fontWeight: 700 }}>
                {currentUser?.role} • {currentUser?.branchScope === '*' ? 'Toàn Hệ Thống' : currentUser?.branchScope}
              </div>
            </div>
          </div>

          <button
            onClick={handleLogout}
            style={{
              width: '100%',
              padding: '7px 12px',
              borderRadius: 'var(--radius-sm)',
              backgroundColor: '#FFFFFF',
              border: '1px solid #F0E2DE',
              color: '#EF4444',
              fontSize: '12px',
              fontWeight: 600,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '6px',
            }}
          >
            <LogOut size={14} />
            Đăng Xuất
          </button>
        </div>
      </aside>

      {/* MAIN CONTENT AREA */}
      <main style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', position: 'relative', zIndex: 2 }}>
        {/* Banner BETA: hiện khi chức năng đang mở nằm trong danh sách BetaFeatures */}
        <BetaBanner tabId={activeTab} />
        {/* TOP BAR */}
        <header style={{
          height: '60px',
          backgroundColor: 'var(--surface)',
          borderBottom: adminThemeEnabled ? 'none' : '1px solid var(--border)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '0 24px',
          position: 'relative',
        }}>
          {/* Header Title & Breadcrumb */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <span style={{ fontSize: '14px', fontWeight: 800, color: 'var(--text)', letterSpacing: '-0.2px', display: 'flex', alignItems: 'center' }}>
              ỤM BÒ MILK • CỔNG QUẢN TRỊ HỆ THỐNG
              {adminThemeEnabled && <AdminTitleOrnament themeId={adminThemeEvent} />}
            </span>
            <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>|</span>
            <span style={{
              fontSize: '12px',
              fontWeight: 700,
              color: 'var(--brand)',
              backgroundColor: 'var(--brand-soft)',
              padding: '3px 10px',
              borderRadius: 'var(--radius-full)',
            }}>
              {currentUser?.fullName} ({currentUser?.role})
            </span>
          </div>

          {/* Quick status & action buttons */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            {currentUser?.role === 'ADMIN' && (
              <button
                onClick={handleForceSync}
                disabled={loading}
                className="btn-interactive"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '6px 12px',
                  borderRadius: 'var(--radius-sm)',
                  backgroundColor: loading ? '#F3F4F6' : 'var(--surface)',
                  border: '1px solid var(--border)',
                  fontSize: '12px',
                  fontWeight: 600,
                  cursor: loading ? 'not-allowed' : 'pointer',
                  color: 'var(--text)',
                }}
              >
                <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
                {loading ? 'Đang Đồng Bộ Sheets...' : 'Đồng Bộ Sheets 23 Tabs'}
              </button>
            )}

            {/* Nút Bật/Tắt Âm Thanh Thông Báo */}
            <button
              onClick={() => {
                const nextState = !soundActive;
                setSoundActive(nextState);
                setSoundEnabled(nextState);
                if (nextState) {
                  addRichToast({ title: '🔊 Âm Thanh Bật', message: 'Đã kích hoạt chuông và âm thanh thông báo realtime!', type: 'INFO' });
                }
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: '34px',
                height: '34px',
                borderRadius: 'var(--radius-sm)',
                backgroundColor: soundActive ? 'var(--surface)' : 'var(--danger-soft)',
                border: `1px solid ${soundActive ? 'var(--border)' : 'var(--danger)'}`,
                color: soundActive ? 'var(--text)' : 'var(--danger)',
                cursor: 'pointer',
              }}
              title={soundActive ? 'Đang bật âm thanh thông báo (Click để tắt)' : 'Đang tắt âm thanh (Click để bật)'}
            >
              {soundActive ? <Volume2 size={16} color="var(--brand)" /> : <VolumeX size={16} />}
            </button>

            {/* Nút Chuông Thông Báo Realtime & Notification Popover */}
            <div style={{ position: 'relative' }}>
              <button
                onClick={() => {
                  setShowNotifPopover(!showNotifPopover);
                  if (!showNotifPopover) {
                    setUnreadNotifCount(0);
                  }
                }}
                className={bellRinging ? 'bell-ring-active' : ''}
                style={{
                  position: 'relative',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  width: '36px',
                  height: '36px',
                  borderRadius: 'var(--radius-sm)',
                  backgroundColor: showNotifPopover ? 'var(--brand-soft)' : 'var(--surface)',
                  border: `1px solid ${showNotifPopover ? 'var(--brand)' : 'var(--border)'}`,
                  color: showNotifPopover ? 'var(--brand)' : 'var(--text)',
                  cursor: 'pointer',
                }}
                title="Trung tâm thông báo realtime từ công nhân viên & hệ thống"
              >
                <Bell size={18} />
                {unreadNotifCount > 0 && (
                  <span style={{
                    position: 'absolute',
                    top: '-5px',
                    right: '-5px',
                    backgroundColor: '#EF4444',
                    color: '#FFF',
                    fontSize: '10px',
                    fontWeight: 800,
                    minWidth: '18px',
                    height: '18px',
                    borderRadius: '999px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    padding: '0 4px',
                    border: '2px solid #FFF',
                    boxShadow: '0 2px 6px rgba(239, 68, 68, 0.4)',
                  }}>
                    {unreadNotifCount > 9 ? '9+' : unreadNotifCount}
                  </span>
                )}
              </button>

              {/* Dropdown Popover Danh Sách Thông Báo */}
              {showNotifPopover && (
                <div style={{
                  position: 'absolute',
                  top: '46px',
                  right: 0,
                  width: '360px',
                  maxWidth: '90vw',
                  backgroundColor: 'var(--surface)',
                  borderRadius: '12px',
                  boxShadow: '0 12px 32px rgba(0, 0, 0, 0.16)',
                  border: '1px solid var(--border)',
                  zIndex: 9999,
                  overflow: 'hidden',
                  animation: 'toastSlideIn 0.25s ease forwards',
                }}>
                  <div style={{
                    padding: '12px 16px',
                    borderBottom: '1px solid var(--border)',
                    backgroundColor: '#FCFBF9',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <Bell size={15} color="var(--brand)" />
                      <strong style={{ fontSize: '13px', color: 'var(--text)' }}>Thông Báo Realtime</strong>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <button
                        onClick={() => {
                          setSystemNotifications((prev) => prev.map((n) => ({ ...n, unread: false })));
                          setUnreadNotifCount(0);
                        }}
                        style={{ fontSize: '11px', color: 'var(--brand)', fontWeight: 600, background: 'none', border: 'none', cursor: 'pointer' }}
                      >
                        Đã đọc tất cả
                      </button>
                      <button
                        onClick={() => setShowNotifPopover(false)}
                        style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)' }}
                      >
                        <X size={15} />
                      </button>
                    </div>
                  </div>

                  <div style={{ maxHeight: '360px', overflowY: 'auto', display: 'flex', flexDirection: 'column' }}>
                    {systemNotifications.length === 0 ? (
                      <div style={{ padding: '32px 16px', textAlign: 'center', color: 'var(--text-muted)', fontSize: '12px' }}>
                        Chưa có thông báo mới nào hôm nay.
                      </div>
                    ) : (
                      systemNotifications.slice(0, 15).map((notif: any, idx: number) => {
                        return (
                          <div
                            key={notif.id || idx}
                            onClick={() => {
                              if (notif.linkTab) {
                                goTab(notif.linkTab);
                                setShowNotifPopover(false);
                              }
                            }}
                            style={{
                              padding: '12px 16px',
                              borderBottom: '1px solid var(--border-light)',
                              cursor: notif.linkTab ? 'pointer' : 'default',
                              backgroundColor: notif.unread ? '#FEF2F2' : 'transparent',
                              transition: 'background-color 0.15s ease',
                              display: 'flex',
                              gap: '10px',
                            }}
                          >
                            <div style={{ fontSize: '18px', lineHeight: 1 }}>
                              {notif.type === 'CHECKIN' ? '🟢' :
                               notif.type === 'CHECKOUT' ? '🏁' :
                               notif.type === 'LEAVE' ? '📝' :
                               notif.type === 'SWAP' ? '🤝' :
                               notif.type === 'PIN_CHANGED' ? '🔑' :
                               notif.type === 'PIN_SENT' ? '📩' : '📢'}
                            </div>
                            <div style={{ flex: 1 }}>
                              <div style={{ fontSize: '12.5px', fontWeight: 700, color: 'var(--text)', marginBottom: '2px' }}>
                                {notif.title || notif.subject || 'Thông Báo Hệ Thống'}
                              </div>
                              <div style={{ fontSize: '11.5px', color: 'var(--text-muted)', lineHeight: 1.4 }}>
                                {notif.message || notif.content}
                              </div>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '6px', fontSize: '10px', color: '#9CA3AF' }}>
                                <span>{notif.created_at ? new Date(notif.created_at).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }) : 'Vừa xong'}</span>
                                {notif.linkTab && (
                                  <span style={{ color: 'var(--brand)', fontWeight: 700 }}>Xem chi tiết &rarr;</span>
                                )}
                              </div>
                                {notif.has_audio && (
                                  <button
                                    type="button"
                                    onClick={(e) => { e.stopPropagation(); void toggleAnnouncementAudio(notif); }}
                                    disabled={notifAudioBusy === String(notif.notification_id || notif.id)}
                                    style={{ marginTop: '6px', padding: '3px 10px', borderRadius: '999px', border: '1px solid var(--brand)', backgroundColor: notifAudioPlaying === String(notif.notification_id || notif.id) ? 'var(--brand)' : 'transparent', color: notifAudioPlaying === String(notif.notification_id || notif.id) ? '#FFF' : 'var(--brand)', fontSize: '10px', fontWeight: 700, cursor: 'pointer' }}
                                  >
                                    {notifAudioBusy === String(notif.notification_id || notif.id) ? 'Đang tải...' : notifAudioPlaying === String(notif.notification_id || notif.id) ? '■ Dừng' : '▶ Nghe giọng đọc'}
                                  </button>
                                )}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              )}
            </div>

            <div style={{
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              padding: '6px 12px',
              borderRadius: 'var(--radius-full)',
              backgroundColor: 'var(--success-soft)',
              color: 'var(--success)',
              fontSize: '12px',
              fontWeight: 700,
            }} className="pulse-badge">
              <CheckCircle size={14} />
              Realtime Master Online
            </div>

            <button
              onClick={handleLogout}
              title="Đăng xuất"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '4px',
                padding: '6px 10px',
                borderRadius: 'var(--radius-sm)',
                backgroundColor: 'transparent',
                border: '1px solid var(--border)',
                color: 'var(--text-muted)',
                fontSize: '12px',
                cursor: 'pointer',
              }}
            >
              <LogOut size={14} />
              Thoát
            </button>
          </div>
        </header>
        {adminThemeEnabled && <AdminHeaderDivider themeId={adminThemeEvent} />}

        {/* FLOATING RICH TOAST STACK (HIỂN THỊ THÔNG BÁO SỐNG ĐỘNG GÓC PHẢI MÀN HÌNH) */}
        <div style={{
          position: 'fixed',
          top: '20px',
          right: '24px',
          zIndex: 99999,
          display: 'flex',
          flexDirection: 'column',
          gap: '10px',
          pointerEvents: 'none',
          maxWidth: '380px',
          width: '100%',
        }}>
          {liveToasts.map((toast) => {
            const isSuccess = toast.type === 'PIN_SENT';
            const isCheckIn = toast.type === 'CHECKIN';
            const isLeave = toast.type === 'LEAVE';
            const isSwap = toast.type === 'SWAP';
            const isPin = toast.type === 'PIN_CHANGED';
            const isWarn = toast.type === 'WARNING';

            const borderColor = isCheckIn ? '#10B981' :
                                isLeave ? '#F59E0B' :
                                isSwap ? '#3B82F6' :
                                isPin ? '#8B5CF6' :
                                isWarn ? '#EF4444' :
                                isSuccess ? '#10B981' : 'var(--brand)';

            const bgGlow = isCheckIn ? 'rgba(16, 185, 129, 0.08)' :
                           isLeave ? 'rgba(245, 158, 11, 0.08)' :
                           isSwap ? 'rgba(59, 130, 246, 0.08)' :
                           isPin ? 'rgba(139, 92, 246, 0.08)' :
                           isWarn ? 'rgba(239, 68, 68, 0.08)' : 'rgba(232, 93, 146, 0.08)';

            return (
              <div
                key={toast.id}
                className="toast-slide-in"
                style={{
                  pointerEvents: 'auto',
                  backgroundColor: '#FFFFFF',
                  borderRadius: '12px',
                  boxShadow: '0 10px 28px rgba(0, 0, 0, 0.14)',
                  border: `1.5px solid ${borderColor}`,
                  overflow: 'hidden',
                  position: 'relative',
                  backdropFilter: 'blur(8px)',
                }}
              >
                <div style={{
                  padding: '12px 14px',
                  backgroundColor: bgGlow,
                  display: 'flex',
                  gap: '10px',
                  alignItems: 'flex-start',
                }}>
                  <div style={{ fontSize: '20px', lineHeight: 1, marginTop: '2px' }}>
                    {isCheckIn ? '🟢' :
                     toast.type === 'CHECKOUT' ? '🏁' :
                     isLeave ? '📝' :
                     isSwap ? '🤝' :
                     isPin ? '🔑' :
                     isWarn ? '⚠️' : '✨'}
                  </div>
                  <div style={{ flex: 1 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '3px' }}>
                      <strong style={{ fontSize: '13px', color: 'var(--text)' }}>
                        {toast.title}
                      </strong>
                      <button
                        onClick={() => setLiveToasts((prev) => prev.filter((t) => t.id !== toast.id))}
                        style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: 'var(--text-muted)', padding: '2px' }}
                      >
                        <X size={14} />
                      </button>
                    </div>
                    <div style={{ fontSize: '12px', color: 'var(--text)', lineHeight: 1.45 }}>
                      {toast.message}
                    </div>
                    {toast.linkTab && (
                      <button
                        onClick={() => {
                          goTab(toast.linkTab!);
                          setLiveToasts((prev) => prev.filter((t) => t.id !== toast.id));
                        }}
                        style={{
                          marginTop: '8px',
                          padding: '4px 10px',
                          borderRadius: '6px',
                          backgroundColor: borderColor,
                          color: '#FFFFFF',
                          fontSize: '11px',
                          fontWeight: 700,
                          border: 'none',
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '4px',
                        }}
                      >
                        <Eye size={12} /> Xem Chi Tiết Ngay &rarr;
                      </button>
                    )}
                  </div>
                </div>

                {/* Progress bar đếm ngược */}
                <div style={{
                  height: '3px',
                  backgroundColor: 'rgba(0, 0, 0, 0.05)',
                  width: '100%',
                }}>
                  <div
                    className="toast-progress-bar"
                    style={{
                      height: '100%',
                      backgroundColor: borderColor,
                      animationDuration: `${(toast.duration || 6000) / 1000}s`,
                    }}
                  />
                </div>
              </div>
            );
          })}
        </div>

        {/* NOTIFICATION MESSAGES (BANNER CŨ) */}
        {errorMsg && (
          <div key={errorMsg} className="fx-shake" style={{ padding: '12px 24px', backgroundColor: 'var(--danger-soft)', color: 'var(--danger)', fontSize: '13px', fontWeight: 600, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span>Lỗi: {errorMsg}</span>
            <button onClick={() => setErrorMsg(null)} style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: 'var(--danger)' }}><X size={16} /></button>
          </div>
        )}
        {successMsg && (
          <div key={successMsg} className="fx-fade-up" style={{ padding: '12px 24px', backgroundColor: 'var(--success-soft)', color: 'var(--success)', fontSize: '13px', fontWeight: 600, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span>{successMsg}</span>
            <button onClick={() => setSuccessMsg(null)} style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: 'var(--success)' }}><X size={16} /></button>
          </div>
        )}

        {/* THANH TAB CON — chỉ hiện với vai trò có nhóm tab lớn (HR).
            Mỗi nhóm lớn chia nhỏ chức năng, mỗi chức năng đúng 1 tab con. */}
        {(() => {
          const group = findTabGroup(currentUser?.role, activeTab);
          if (!group || group.tabs.length < 2) return null;
          return (
            <div className="subtabs-wrap">
              <div className="subtabs-inner">
                <div className="subtabs-heading">
                  <group.icon size={15} />
                  <span>{group.label}</span>
                  <span className="subtabs-live" title="Dữ liệu tự cập nhật realtime qua Socket.IO">
                    <span className="subtabs-live-dot" /> Realtime
                  </span>
                </div>
                <div className="subtabs-list" role="tablist" aria-label={`Chức năng trong nhóm ${group.label}`}>
                  {group.tabs.map((t) => {
                    const Icon = t.icon;
                    const isActive = t.id === activeTab;
                    return (
                      <button
                        key={t.id}
                        role="tab"
                        aria-selected={isActive}
                        className={`subtab-btn${isActive ? ' is-active' : ''}`}
                        onClick={() => setActiveTab(t.id)}
                      >
                        <Icon size={14} />
                        <span>{t.label}</span>
                        {isBetaFeature(t.id) && <BetaChip />}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          );
        })()}

        {/* TAB CONTENTS */}
        <div style={{ flex: 1, padding: '24px', overflowY: 'auto' }}>

          {/* ========================================================= */}
          {/* MODULE 1: DASHBOARD TỔNG THỂ */}
          {/* ========================================================= */}
          {activeTab === 'dashboard' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
                <div>
                  <h1 style={{ fontSize: '18px', fontWeight: 800, margin: 0, color: 'var(--text)' }}>
                    Dashboard Tổng Thể Hệ Thống Ụm Bò Milk
                  </h1>
                  <p style={{ fontSize: '12px', color: 'var(--text-muted)', margin: '2px 0 0' }}>
                    Cập nhật theo thời gian thực từ Google Sheets Master và Socket.IO
                  </p>
                </div>
                <button
                  onClick={async () => {
                    await loadAllData();
                    showToast('Đã tải lại toàn bộ số liệu thống kê Dashboard mới nhất!');
                  }}
                  disabled={loading}
                  className="btn-interactive"
                  style={{
                    padding: '6px 14px',
                    minHeight: '32px',
                    borderRadius: '6px',
                    backgroundColor: 'var(--brand)',
                    color: '#FFF',
                    fontWeight: 700,
                    fontSize: '12.5px',
                    border: 'none',
                    cursor: loading ? 'not-allowed' : 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                    boxShadow: '0 2px 6px rgba(232, 93, 146, 0.2)',
                  }}
                >
                  <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
                  {loading ? 'Đang Tải...' : 'Tải Lại Số Liệu'}
                </button>
              </div>

              {/* VIP: Admin mở bù cổng đăng ký OFF 2 ngày/tuần (30 phút, tự đóng) */}
              <div style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '12px',
                flexWrap: 'wrap',
                backgroundColor: manualOff?.active ? '#ECFDF5' : 'var(--surface, #FFFFFF)',
                border: manualOff?.active ? '1px solid #10B981' : '1px solid rgba(245, 158, 11, 0.35)',
                borderRadius: '10px',
                padding: '10px 14px',
                boxShadow: '0 1px 3px rgba(0,0,0,0.03)',
              }}>
                {/* Left: Title + Badges + Stats + Tooltip */}
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <span style={{ fontSize: '14px' }}>{manualOff?.active ? '🟢' : '⭐'}</span>
                    <span style={{ fontWeight: 800, fontSize: '13px', color: 'var(--text)' }}>
                      Mở Bù Đăng Ký OFF Tuần
                    </span>
                    <span style={{ fontSize: '10px', fontWeight: 800, padding: '1px 6px', borderRadius: '4px', backgroundColor: '#FEF3C7', color: '#92400E' }}>
                      VIP
                    </span>
                  </div>

                  <span style={{
                    fontSize: '11px',
                    fontWeight: 700,
                    padding: '2px 8px',
                    borderRadius: '12px',
                    backgroundColor: manualOff?.active ? '#DCFCE7' : '#F1F5F9',
                    color: manualOff?.active ? '#166534' : 'var(--text-muted)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                  }}>
                    <span style={{ width: 6, height: 6, borderRadius: '50%', backgroundColor: manualOff?.active ? '#16A34A' : '#94A3B8' }} />
                    {manualOff?.active ? `ĐANG MỞ (${manualRemaining})` : 'ĐANG ĐÓNG'}
                  </span>

                  {manualOff?.stats && (
                    <span style={{ fontSize: '12px', color: 'var(--text)' }}>
                      • <strong>{manualOff.stats.registeredCount}/{manualOff.stats.totalOfficial}</strong> đã đăng ký • <strong style={{ color: '#DC2626' }}>{manualOff.stats.unregisteredCount} chưa ĐK</strong>
                    </span>
                  )}

                  <span
                    title={
                      manualOff?.active && manualOff?.manual
                        ? `Đang mở cho tuần ${manualOff.manual.targetWeekMon} → ${manualOff.manual.targetWeekSun} (tự đóng sau ${manualRemaining})`
                        : ((manualOff?.stats?.unregistered || []).length > 0
                            ? `Cần đăng ký bù: ${(manualOff?.stats?.unregistered || []).map((u: any) => u.full_name).join(', ')}`
                            : 'Khi hết khung T6–T7, Admin mở bù để NV đăng ký (mặc định 30 phút, tự đóng).')
                    }
                    style={{
                      cursor: 'help',
                      fontSize: '11px',
                      color: 'var(--text-muted)',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '2px',
                      padding: '2px 6px',
                      borderRadius: '4px',
                      backgroundColor: 'var(--bg, #F8FAFC)',
                      border: '1px solid var(--border)',
                    }}
                  >
                    ℹ️ Chi tiết
                  </span>
                </div>

                {/* Right: Controls */}
                {manualOff?.active ? (
                  <button
                    onClick={handleManualClose}
                    disabled={adminActionBusy === 'manual-close'}
                    style={{
                      padding: '5px 12px',
                      borderRadius: '6px',
                      backgroundColor: '#DC2626',
                      color: '#FFF',
                      fontSize: '12px',
                      fontWeight: 700,
                      minHeight: '30px',
                      border: 'none',
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '4px',
                    }}
                  >
                    {adminActionBusy === 'manual-close' ? '⏳ Đang đóng...' : '⛔ Đóng ngay'}
                  </button>
                ) : (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <span style={{ fontSize: '12px', color: 'var(--text-muted)', fontWeight: 600 }}>Thời gian:</span>
                    <input
                      type="number"
                      min={1}
                      max={120}
                      value={manualMinutes}
                      onChange={e => setManualMinutes(Number(e.target.value))}
                      style={{ width: '50px', padding: '4px 6px', borderRadius: '6px', border: '1px solid var(--border)', fontSize: '12px', fontWeight: 700, minHeight: '30px', textAlign: 'center', backgroundColor: 'var(--surface)' }}
                    />
                    <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>phút</span>
                    <button
                      onClick={handleManualOpen}
                      disabled={adminActionBusy === 'manual-open'}
                      style={{
                        padding: '5px 12px',
                        borderRadius: '6px',
                        backgroundColor: '#7C3AED',
                        color: '#FFF',
                        fontSize: '12px',
                        fontWeight: 700,
                        minHeight: '30px',
                        border: 'none',
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '4px',
                        boxShadow: '0 2px 6px rgba(124,58,237,0.2)',
                      }}
                    >
                      {adminActionBusy === 'manual-open' ? '⏳ Đang mở...' : '⚡ Mở cổng ngay'}
                    </button>
                  </div>
                )}
              </div>

              {/* Row 1: Primary 4 KPI Cards */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '12px' }}>
                <div style={{ backgroundColor: 'var(--surface)', padding: '12px 16px', borderRadius: '10px', border: '1px solid var(--border)', boxShadow: '0 1px 2px rgba(0,0,0,0.03)' }}>
                  <div style={{ fontSize: '11px', fontWeight: 700, color: 'var(--text-muted)', letterSpacing: '0.3px' }}>TỔNG NHÂN SỰ</div>
                  <div style={{ fontSize: '24px', fontWeight: 800, color: 'var(--brand)', marginTop: '4px', lineHeight: 1.2 }}>{dashboardStats?.kpis?.totalEmployees ?? 0}</div>
                  <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '3px' }}>Toàn bộ 6 chi nhánh & trụ sở</div>
                </div>

                <div style={{ backgroundColor: 'var(--surface)', padding: '12px 16px', borderRadius: '10px', border: '1px solid var(--border)', boxShadow: '0 1px 2px rgba(0,0,0,0.03)' }}>
                  <div style={{ fontSize: '11px', fontWeight: 700, color: 'var(--text-muted)', letterSpacing: '0.3px' }}>NV MỚI / THỬ VIỆC</div>
                  <div style={{ fontSize: '24px', fontWeight: 800, color: '#2563EB', marginTop: '4px', lineHeight: 1.2 }}>
                    {dashboardStats?.kpis?.newEmployees ?? 0} / {dashboardStats?.kpis?.probationEmployees ?? 0}
                  </div>
                  <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '3px' }}>Tiếp nhận & đang thử việc</div>
                </div>

                <div style={{ backgroundColor: 'var(--surface)', padding: '12px 16px', borderRadius: '10px', border: '1px solid var(--border)', boxShadow: '0 1px 2px rgba(0,0,0,0.03)' }}>
                  <div style={{ fontSize: '11px', fontWeight: 700, color: 'var(--text-muted)', letterSpacing: '0.3px' }}>NV CHÍNH THỨC</div>
                  <div style={{ fontSize: '24px', fontWeight: 800, color: 'var(--success)', marginTop: '4px', lineHeight: 1.2 }}>{dashboardStats?.kpis?.officialEmployees ?? 0}</div>
                  <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '3px' }}>Đã hoàn tất đánh giá thử việc</div>
                </div>

                <div style={{ backgroundColor: 'var(--surface)', padding: '12px 16px', borderRadius: '10px', border: '1px solid var(--border)', boxShadow: '0 1px 2px rgba(0,0,0,0.03)' }}>
                  <div style={{ fontSize: '11px', fontWeight: 700, color: 'var(--text-muted)', letterSpacing: '0.3px' }}>ĐANG LÀM / VẮNG HÔM NAY</div>
                  <div style={{ fontSize: '24px', fontWeight: 800, color: '#D97706', marginTop: '4px', lineHeight: 1.2 }}>
                    {dashboardStats?.kpis?.activeWorkingNow ?? 0} / {dashboardStats?.kpis?.absentToday ?? 0}
                  </div>
                  <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '3px' }}>Theo ca làm việc được duyệt</div>
                </div>
              </div>

              {/* Row 2: Secondary KPIs & System Health */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '12px' }}>
                <div style={{ backgroundColor: 'var(--surface)', padding: '12px 16px', borderRadius: '10px', border: '1px solid var(--border)', boxShadow: '0 1px 2px rgba(0,0,0,0.03)' }}>
                  <div style={{ fontSize: '11px', fontWeight: 700, color: 'var(--text-muted)', letterSpacing: '0.3px' }}>CHỜ NV ĐỔI PIN</div>
                  <div style={{ fontSize: '24px', fontWeight: 800, color: 'var(--success)', marginTop: '4px', lineHeight: 1.2 }}>
                    {employeeAccounts.filter((a: any) => a.pin_must_change).length}
                  </div>
                  <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '3px' }}>PIN khởi tạo, NV chưa đổi</div>
                </div>

                <div style={{ backgroundColor: 'var(--surface)', padding: '12px 16px', borderRadius: '10px', border: '1px solid var(--border)', boxShadow: '0 1px 2px rgba(0,0,0,0.03)' }}>
                  <div style={{ fontSize: '11px', fontWeight: 700, color: 'var(--text-muted)', letterSpacing: '0.3px' }}>YÊU CẦU ĐANG CHỜ DUYỆT</div>
                  <div style={{ fontSize: '24px', fontWeight: 800, color: '#7C3AED', marginTop: '4px', lineHeight: 1.2 }}>
                    {dashboardStats?.kpis?.pendingRequestsCount ?? 0}
                  </div>
                  <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '3px' }}>Đơn nghỉ / đổi ca / công</div>
                </div>

                <div style={{ backgroundColor: 'var(--surface)', padding: '12px 16px', borderRadius: '10px', border: '1px solid var(--border)', boxShadow: '0 1px 2px rgba(0,0,0,0.03)', gridColumn: 'span 2', display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
                  <div style={{ fontSize: '11px', fontWeight: 700, color: 'var(--text-muted)', letterSpacing: '0.3px' }}>TRẠNG THÁI HẠ TẦNG KỸ THUẬT (HEALTH CHECK)</div>
                  <div style={{ display: 'flex', gap: '8px', marginTop: '8px', flexWrap: 'wrap' }}>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', padding: '3px 8px', borderRadius: '6px', backgroundColor: 'rgba(16, 185, 129, 0.08)', border: '1px solid rgba(16, 185, 129, 0.25)', fontSize: '11.5px', fontWeight: 700, color: '#065F46' }}>
                      <span style={{ width: 6, height: 6, borderRadius: '50%', backgroundColor: '#10B981' }} />
                      Sheets (23 Tabs OK)
                    </div>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', padding: '3px 8px', borderRadius: '6px', backgroundColor: 'rgba(16, 185, 129, 0.08)', border: '1px solid rgba(16, 185, 129, 0.25)', fontSize: '11.5px', fontWeight: 700, color: '#065F46' }}>
                      <span style={{ width: 6, height: 6, borderRadius: '50%', backgroundColor: '#10B981' }} />
                      Drive (Receipts OK)
                    </div>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', padding: '3px 8px', borderRadius: '6px', backgroundColor: 'rgba(16, 185, 129, 0.08)', border: '1px solid rgba(16, 185, 129, 0.25)', fontSize: '11.5px', fontWeight: 700, color: '#065F46' }}>
                      <span style={{ width: 6, height: 6, borderRadius: '50%', backgroundColor: '#10B981' }} />
                      Socket.IO (Live)
                    </div>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', padding: '3px 8px', borderRadius: '6px', backgroundColor: 'rgba(16, 185, 129, 0.08)', border: '1px solid rgba(16, 185, 129, 0.25)', fontSize: '11.5px', fontWeight: 700, color: '#065F46' }}>
                      <span style={{ width: 6, height: 6, borderRadius: '50%', backgroundColor: '#10B981' }} />
                      Queue (Idle 0 Pending)
                    </div>
                  </div>
                </div>
              </div>

              {/* Tình Trạng Từng Chi Nhánh */}
              <div style={{ backgroundColor: 'var(--surface)', borderRadius: 'var(--radius-md)', border: '1px solid var(--border)', overflow: 'hidden' }}>
                <div style={{ padding: '16px 20px', borderBottom: '1px solid var(--border)', fontWeight: 700, fontSize: '14px', color: 'var(--text)' }}>
                  Tình Trạng Định Biên & Nhân Sự 6 Chi Nhánh
                </div>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
                  <thead>
                    <tr style={{ backgroundColor: 'var(--bg)', textAlign: 'left', color: 'var(--text-muted)', fontSize: '11px', textTransform: 'uppercase' }}>
                      <th style={{ padding: '12px 20px' }}>Mã & Tên Chi Nhánh</th>
                      <th style={{ padding: '12px 20px' }}>Địa Chỉ</th>
                      <th style={{ padding: '12px 20px' }}>Tổng Nhân Sự</th>
                      <th style={{ padding: '12px 20px' }}>Ca Làm Hôm Nay</th>
                      <th style={{ padding: '12px 20px' }}>Định Biên (Min/Max)</th>
                      <th style={{ padding: '12px 20px' }}>Tình Trạng</th>
                    </tr>
                  </thead>
                  <tbody>
                    {dashboardStats?.branchStatus?.map((b: any) => (
                      <tr key={b.branch_id} style={{ borderBottom: '1px solid var(--border)' }}>
                        <td style={{ padding: '14px 20px', fontWeight: 700, color: 'var(--text)' }}>
                          {b.branch_name}
                          <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>Mã: {b.branch_id}</div>
                        </td>
                        <td style={{ padding: '14px 20px', color: 'var(--text-muted)', fontSize: '12px' }}>{b.address}</td>
                        <td style={{ padding: '14px 20px', fontWeight: 600 }}>{b.total_staff} NV</td>
                        <td style={{ padding: '14px 20px', fontWeight: 600 }}>{b.shifts_today} Ca</td>
                        <td style={{ padding: '14px 20px' }}>{b.min_staff} - {b.max_staff} NV/ca</td>
                        <td style={{ padding: '14px 20px' }}>
                          <span style={{
                            padding: '4px 8px',
                            borderRadius: 'var(--radius-full)',
                            fontSize: '11px',
                            fontWeight: 700,
                            backgroundColor: b.staffing_status === 'ADEQUATE' ? 'var(--success-soft)' : 'var(--warning-soft)',
                            color: b.staffing_status === 'ADEQUATE' ? 'var(--success)' : 'var(--warning)',
                          }}>
                            {b.staffing_status === 'ADEQUATE' ? 'Đủ Định Biên' : 'Thiếu Định Biên'}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Cảnh Báo Hệ Thống & Hoạt Động Gần Nhất */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '20px' }}>
                <div style={{ backgroundColor: 'var(--surface)', padding: '20px', borderRadius: 'var(--radius-md)', border: '1px solid var(--border)' }}>
                  <div style={{ fontSize: '14px', fontWeight: 700, color: 'var(--text)', marginBottom: '14px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <AlertTriangle size={18} color="var(--warning)" /> Cảnh Báo Hệ Thống Cần Lưu Ý
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                    {dashboardStats?.systemAlerts?.map((alert: any, idx: number) => (
                      <div key={idx} style={{
                        padding: '12px 14px',
                        borderRadius: 'var(--radius-sm)',
                        backgroundColor: alert.level === 'URGENT' ? 'var(--danger-soft)' : alert.level === 'WARNING' ? 'var(--warning-soft)' : 'var(--brand-soft)',
                        color: alert.level === 'URGENT' ? 'var(--danger)' : alert.level === 'WARNING' ? '#92400E' : 'var(--brand)',
                        fontSize: '12px',
                        fontWeight: 600,
                      }}>
                        {alert.message}
                      </div>
                    ))}
                  </div>
                </div>

                <div style={{ backgroundColor: 'var(--surface)', padding: '20px', borderRadius: 'var(--radius-md)', border: '1px solid var(--border)' }}>
                  <div style={{ fontSize: '14px', fontWeight: 700, color: 'var(--text)', marginBottom: '14px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <Activity size={18} color="var(--brand)" /> Hoạt Động Gần Nhất (Audit Trail)
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                    {dashboardStats?.recentActivities?.slice(0, 5).map((act: any, idx: number) => (
                      <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', padding: '10px 0', borderBottom: '1px solid var(--border)', fontSize: '12px' }}>
                        <div>
                          <span style={{ fontWeight: 700, color: 'var(--text)' }}>{act.actor_id}</span>
                          <span style={{ color: 'var(--text-muted)' }}> thực hiện </span>
                          <span style={{ fontWeight: 600, color: 'var(--brand)' }}>{act.action}</span>
                        </div>
                        <span style={{ color: 'var(--text-muted)', fontSize: '11px' }}>{new Date(act.timestamp).toLocaleTimeString('vi-VN')}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ========================================================= */}
          {/* MODULE 2: TÀI KHOẢN & PHÂN QUYỀN NỘI BỘ */}
          {/* ========================================================= */}
          {activeTab === 'accounts' && (
            <div id="sec-accounts-internal" style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
              <SecNav items={[['sec-accounts-internal', 'Tài khoản nội bộ'], ['sec-accounts-pin', 'PIN & TK nhân viên']]} />
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <h1 style={{ fontSize: '20px', fontWeight: 800, color: 'var(--text)' }}>Quản Lý Tài Khoản Nội Bộ & Phân Quyền</h1>
                  <p style={{ fontSize: '13px', color: 'var(--text-muted)' }}>Phân quyền 5 vai trò (Admin, HR, Store, Finance, Marketing) và phạm vi chi nhánh (branchScope)</p>
                </div>
                <button
                  onClick={() => setShowNewAdminModal(true)}
                  style={{
                    padding: '8px 16px',
                    borderRadius: 'var(--radius-sm)',
                    backgroundColor: 'var(--brand)',
                    color: '#FFF',
                    fontWeight: 600,
                    fontSize: '13px',
                    border: 'none',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                  }}
                >
                  <Plus size={16} /> Thêm Tài Khoản Nội Bộ
                </button>
              </div>

              <div style={{ backgroundColor: 'var(--surface)', borderRadius: 'var(--radius-md)', border: '1px solid var(--border)', overflow: 'hidden' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
                  <thead>
                    <tr style={{ backgroundColor: 'var(--bg)', textAlign: 'left', color: 'var(--text-muted)', fontSize: '11px', textTransform: 'uppercase' }}>
                      <th style={{ padding: '12px 20px' }}>Admin ID</th>
                      <th style={{ padding: '12px 20px' }}>Tên Đăng Nhập</th>
                      <th style={{ padding: '12px 20px' }}>Họ Và Tên</th>
                      <th style={{ padding: '12px 20px' }}>Vai Trò (Role)</th>
                      <th style={{ padding: '12px 20px' }}>Phạm Vi Chi Nhánh</th>
                      <th style={{ padding: '12px 20px' }}>Trạng Thái</th>
                      <th style={{ padding: '12px 20px' }}>Thao Tác</th>
                    </tr>
                  </thead>
                  <tbody>
                    {internalAccounts.map((acc: any) => (
                      <tr key={acc.admin_id} style={{ borderBottom: '1px solid var(--border)' }}>
                        <td style={{ padding: '14px 20px', fontWeight: 600 }}>{acc.admin_id}</td>
                        <td style={{ padding: '14px 20px', fontWeight: 700, color: 'var(--brand)' }}>{acc.username}</td>
                        <td style={{ padding: '14px 20px' }}>{acc.full_name}</td>
                        <td style={{ padding: '14px 20px' }}>
                          <span style={{
                            padding: '4px 8px',
                            borderRadius: 'var(--radius-full)',
                            fontSize: '11px',
                            fontWeight: 700,
                            backgroundColor: 'var(--brand-soft)',
                            color: 'var(--brand)',
                          }}>
                            {acc.role}
                          </span>
                        </td>
                        <td style={{ padding: '14px 20px', fontWeight: 600 }}>{acc.branch_scope === '*' ? 'Toàn Hệ Thống (*)' : acc.branch_scope}</td>
                        <td style={{ padding: '14px 20px' }}>
                          <span style={{
                            padding: '4px 8px',
                            borderRadius: 'var(--radius-full)',
                            fontSize: '11px',
                            fontWeight: 700,
                            backgroundColor: acc.is_active === false ? 'var(--danger-soft)' : 'var(--success-soft)',
                            color: acc.is_active === false ? 'var(--danger)' : 'var(--success)',
                          }}>
                            {acc.is_active === false ? 'Đã Khóa' : 'Đang Hoạt Động'}
                          </span>
                        </td>
                        <td style={{ padding: '14px 20px', display: 'flex', gap: '8px', alignItems: 'center' }}>
                          <button
                            onClick={() => handleToggleInternalAccount(acc)}
                            disabled={adminActionBusy === `toggle-${acc.admin_id}`}
                            style={{
                              padding: '6px 12px',
                              borderRadius: 'var(--radius-sm)',
                              border: acc.is_active === false ? '1px solid var(--success)' : '1px solid var(--danger)',
                              backgroundColor: 'transparent',
                              color: acc.is_active === false ? 'var(--success)' : 'var(--danger)',
                              fontWeight: 600,
                              fontSize: '12px',
                              cursor: 'pointer',
                            }}
                          >
                            {adminActionBusy === `toggle-${acc.admin_id}` ? '⏳...' : (acc.is_active === false ? 'Mở Khóa' : 'Khóa')}
                          </button>
                          {acc.admin_id !== 'ADM_001' && acc.username !== 'admin' && (
                            <button
                              onClick={() => handleDeleteInternalAccount(acc.admin_id, acc.username)}
                              disabled={adminActionBusy === `del-${acc.admin_id}`}
                              style={{
                                padding: '6px 12px',
                                borderRadius: 'var(--radius-sm)',
                                border: '1px solid var(--danger)',
                                backgroundColor: 'var(--danger-soft)',
                                color: 'var(--danger)',
                                fontWeight: 600,
                                fontSize: '12px',
                                cursor: 'pointer',
                              }}
                            >
                              {adminActionBusy === `del-${acc.admin_id}` ? '⏳...' : 'Xóa'}
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ========================================================= */}
          {/* MODULE 3: PIN & TÀI KHOẢN NHÂN VIÊN (6 SUB-TABS) */}
          {/* ========================================================= */}
          {(activeTab === 'activation' || activeTab === 'accounts') && (
            <div id="sec-accounts-pin" style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
              <div>
                <h1 style={{ fontSize: '20px', fontWeight: 800, color: 'var(--text)' }}>PIN & Quản Lý Tài Khoản Nhân Viên</h1>
                  <p style={{ fontSize: '13px', color: 'var(--text-muted)' }}>Phân nhóm theo 6 tab nghiệp vụ: Tất cả, Thử việc, Chính thức, Văn Phòng, Xưởng, Sales. Nhân viên đăng nhập trên Cổng Employee Web bằng SĐT + mã PIN 6 số, rồi đặt PIN riêng ngay lần đầu. Hệ thống KHÔNG tự reset PIN: quên PIN thì HR xem lại mã hiện tại; tới hạn đổi PIN, NV nhập PIN cũ rồi đặt PIN mới.</p>
              </div>

              {/* 6 Sub-Tabs for PIN & Account Management */}
              <div style={{
                display: 'flex',
                gap: '8px',
                borderBottom: '2px solid var(--border)',
                paddingBottom: '8px',
                overflowX: 'auto',
              }}>
                {[
                  { key: 'ALL', label: 'Tất cả nhân sự', count: countAll, icon: '🌟' },
                  { key: 'PROBATION', label: 'Thử việc', count: countProbation, icon: '📝' },
                  { key: 'OFFICIAL', label: 'Chính thức', count: countOfficial, icon: '💼' },
                  { key: 'VAN_PHONG', label: 'Văn Phòng', count: countOffice, icon: '🏢' },
                  { key: 'XUONG', label: 'Xưởng', count: countFactory, icon: '🏭' },
                  { key: 'SALE', label: 'Sales', count: countSales, icon: '📈' },
                ].map(t => {
                  const isActive = activationSubTab === t.key;
                  return (
                    <button
                      key={t.key}
                      onClick={() => setActivationSubTab(t.key as any)}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px',
                        padding: '9px 15px',
                        borderRadius: 'var(--radius-sm)',
                        border: 'none',
                        backgroundColor: isActive ? 'var(--brand)' : 'var(--surface)',
                        color: isActive ? '#FFFFFF' : 'var(--text)',
                        fontWeight: 700,
                        fontSize: '13px',
                        cursor: 'pointer',
                        transition: 'all 0.15s ease',
                        boxShadow: isActive ? '0 2px 8px rgba(232, 93, 146, 0.25)' : 'none',
                      }}
                    >
                      <span>{t.icon}</span>
                      <span>{t.label}</span>
                      <span style={{
                        padding: '2px 7px',
                        borderRadius: 'var(--radius-full)',
                        fontSize: '11px',
                        backgroundColor: isActive ? 'rgba(255,255,255,0.3)' : 'var(--brand-soft)',
                        color: isActive ? '#FFFFFF' : 'var(--brand)',
                        fontWeight: 800,
                      }}>
                        {t.count}
                      </span>
                      {isBetaFeature((t as any).key || (t as any).id) && <BetaChip />}
                    </button>
                  );
                })}
              </div>

              {/* Search Bar & Branch Rule Reminder */}
              <div style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '16px',
                backgroundColor: 'var(--surface)',
                padding: '14px 16px',
                borderRadius: 'var(--radius-md)',
                border: '1px solid var(--border)',
                flexWrap: 'wrap',
              }}>
                <div style={{ flex: 1, position: 'relative', minWidth: '220px' }}>
                  <input
                    type="text"
                    placeholder="Tìm nhanh theo SĐT (090...), Mã NV (UBM_NV...), Họ tên, Chi nhánh..."
                    value={accountSearch}
                    onChange={(e) => setAccountSearch(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '8px 12px 8px 36px',
                      borderRadius: 'var(--radius-sm)',
                      border: '1px solid var(--border)',
                      fontSize: '13px',
                    }}
                  />
                  <Search size={16} style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
                </div>
                <div style={{ fontSize: '12px', color: 'var(--text-muted)', fontWeight: 600 }}>
                  Mã PIN được che mặc định ở cột Mã PIN — bấm <strong>👁 Hiện</strong> để xem (hệ thống ghi audit). NV dùng PIN để đăng nhập rồi tự đặt PIN riêng.
                </div>
                <button
                  type="button"
                  onClick={() => setOnlyDuplicatePhones(v => !v)}
                  disabled={duplicateProfileCount === 0}
                  title={
                    duplicateProfileCount === 0
                      ? 'Hệ thống tự quét realtime — hiện không có hồ sơ nào trùng SĐT.'
                      : `${duplicatePhoneGroupCount} số điện thoại đang dùng chung cho ${duplicateProfileCount} hồ sơ. Bấm để xem nhanh.`
                  }
                  style={{
                    display: 'flex', alignItems: 'center', gap: '8px',
                    padding: '10px 16px', borderRadius: 'var(--radius-sm)',
                    backgroundColor: duplicateProfileCount === 0 ? '#F1F5F9' : (onlyDuplicatePhones ? '#DC2626' : '#FEF2F2'),
                    color: duplicateProfileCount === 0 ? '#94A3B8' : (onlyDuplicatePhones ? '#FFFFFF' : '#B91C1C'),
                    fontSize: '13px', fontWeight: 800,
                    border: duplicateProfileCount === 0 ? '1px solid #E2E8F0' : '1px solid #FCA5A5',
                    cursor: duplicateProfileCount === 0 ? 'not-allowed' : 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {onlyDuplicatePhones ? '✖ Bỏ lọc trùng SĐT' : `⚠️ Quét SĐT trùng (${duplicateProfileCount})`}
                </button>
                <button
                  onClick={() => handleBulkSendPin()}
                  disabled={pinSending || pendingPinCount === 0}
                  title={pendingPinCount === 0 ? 'Không còn PIN khởi tạo nào để gửi' : `Gửi PIN khởi tạo qua Zalo cho ${pendingPinCount} nhân viên chưa đổi PIN`}
                  style={{
                    display: 'flex', alignItems: 'center', gap: '8px',
                    padding: '10px 16px', borderRadius: 'var(--radius-sm)',
                    backgroundColor: pinSending || pendingPinCount === 0 ? '#CBD5E1' : '#16A34A',
                    color: '#FFF', fontSize: '13px', fontWeight: 800, border: 'none',
                    cursor: pinSending || pendingPinCount === 0 ? 'not-allowed' : 'pointer',
                    boxShadow: '0 4px 12px rgba(22,163,74,0.25)', whiteSpace: 'nowrap',
                  }}
                >
                  📩 {pinSending ? 'Đang gửi...' : `Gửi PIN Zalo hàng loạt (${pendingPinCount})`}
                </button>
                <div style={{ fontSize: '12px', color: 'var(--text-muted)', fontWeight: 600 }}>
                  Quy tắc chi nhánh: Văn phòng & Sales: <strong style={{ color: 'var(--brand)' }}>Trụ sở chính</strong> | Xưởng: <strong style={{ color: 'var(--brand)' }}>Củ Chi</strong>
                </div>
              </div>

              {/* Banner theo dõi PIN tháng (kỳ xoay 1-5): ai đổi rồi / ai còn chờ */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap', backgroundColor: '#FFFBEB', border: '1.5px solid #F59E0B', borderRadius: 'var(--radius-md)', padding: '12px 16px', fontSize: '13px' }}>
                <span style={{ fontWeight: 800, color: '#92400E' }}>🔑 PIN tháng {pinMonthStats.key} (hạn 1-5):</span>
                <span style={{ padding: '4px 12px', borderRadius: '999px', backgroundColor: '#DCFCE7', color: '#166534', fontWeight: 800, fontSize: '12px' }}>✅ Đã đổi riêng: {pinMonthStats.changed}/{pinMonthStats.total}</span>
                <span style={{ padding: '4px 12px', borderRadius: '999px', backgroundColor: '#FEE2E2', color: '#991B1B', fontWeight: 800, fontSize: '12px' }}>🔒 Chờ đổi: {pinMonthStats.pending}</span>
                <span style={{ color: '#92400E', fontSize: '12px' }}>NV tự đổi PIN mới từ PIN cũ (hạn 1-5) — không reset. NV quên PIN cũ → bấm "👁 Hiện" ở cột Mã PIN để xem mã hiện tại (có ghi audit).</span>
              </div>

              {/* Unified PIN & Account Table */}
              <div className="ubm-sticky-tbl" style={{ backgroundColor: 'var(--surface)', borderRadius: 'var(--radius-md)', border: '1px solid var(--border)', overflow: 'hidden' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
                  <thead>
                    <tr style={{ backgroundColor: 'var(--bg)', textAlign: 'left', color: 'var(--text-muted)', fontSize: '11px', textTransform: 'uppercase' }}>
                      <th style={{ padding: '12px 20px' }}>Mã NV</th>
                      <th style={{ padding: '12px 20px' }}>Họ Và Tên</th>
                      <th style={{ padding: '12px 20px' }}>Số Điện Thoại</th>
                      <th style={{ padding: '12px 20px' }}>Khối / Bộ Phận</th>
                      <th style={{ padding: '12px 20px' }}>Chi Nhánh</th>
                      <th style={{ padding: '12px 20px' }}>Giai Đoạn</th>
                      <th style={{ padding: '12px 20px' }}>Mã PIN</th>
                      <th style={{ padding: '12px 20px' }}>Trạng Thái PIN</th>
                      <th style={{ padding: '12px 20px' }}>Đổi PIN Cuối</th>
                      <th style={{ padding: '12px 20px' }}>Thao Tác</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredActivationItems.length === 0 ? (
                      <tr>
                        <td colSpan={10} style={{ padding: '32px 20px', textAlign: 'center', color: 'var(--text-muted)' }}>
                          Không có nhân sự nào trong tab này hoặc không khớp với tìm kiếm.
                        </td>
                      </tr>
                    ) : (
                      filteredActivationItems.map((item: any) => (
                        <tr key={item.accountId || item.id} style={{ borderBottom: '1px solid var(--border)' }}>
                          <td style={{ padding: '14px 20px' }}>
                            <span style={{
                              fontFamily: 'monospace',
                              fontWeight: 700,
                              color: 'var(--brand)',
                              backgroundColor: 'var(--brand-soft)',
                              padding: '3px 8px',
                              borderRadius: '4px',
                            }}>
                              {item.employeeCode}
                            </span>
                            {item.isOrphan && (
                              <div title="Tài khoản này không còn hồ sơ trong NHAN_VIEN_MASTER (dữ liệu mồ côi). Bấm Xóa ở cột Thao tác để dọn khỏi hệ thống." style={{
                                marginTop: '4px',
                                display: 'inline-block',
                                padding: '2px 7px',
                                borderRadius: '999px',
                                fontSize: '10px',
                                fontWeight: 800,
                                backgroundColor: '#FEF2F2',
                                color: '#DC2626',
                                border: '1px solid #FCA5A5',
                                whiteSpace: 'nowrap',
                              }}>
                                ⚠️ Không có hồ sơ
                              </div>
                            )}
                          </td>
                          <td style={{ padding: '14px 20px', fontWeight: 700, color: 'var(--text)' }}>
                            {item.fullName}
                          </td>
                          <td style={{ padding: '14px 20px', fontWeight: 600 }}>
                            {item.phone}
                            {item.isDuplicatePhone && (
                              <span title="SĐT này đang dùng chung cho nhiều hồ sơ! Cần đối soát/gộp hồ sơ để tránh nhầm dữ liệu khi đăng nhập." style={{
                                marginLeft: '6px',
                                padding: '2px 7px',
                                borderRadius: '999px',
                                fontSize: '10px',
                                fontWeight: 800,
                                backgroundColor: '#FEF2F2',
                                color: '#DC2626',
                                border: '1px solid #FCA5A5',
                                whiteSpace: 'nowrap',
                              }}>
                                ⚠️ Trùng SĐT
                              </span>
                            )}
                          </td>
                          <td style={{ padding: '14px 20px' }}>
                            <span style={{
                              padding: '3px 8px',
                              borderRadius: 'var(--radius-full)',
                              fontSize: '11px',
                              fontWeight: 700,
                              backgroundColor: 'var(--brand-soft)',
                              color: 'var(--brand)',
                            }}>
                              {item.group === 'STORE' ? 'Cửa Hàng' :
                               item.group === 'XUONG' ? 'Xưởng SX' :
                               item.group === 'VAN_PHONG' ? 'Văn Phòng' :
                               item.group === 'SALE' ? 'Sales / MKT' : item.group}
                            </span>
                          </td>
                          <td style={{ padding: '14px 20px', fontWeight: 600, color: 'var(--text)' }}>
                            <span style={{
                              padding: '3px 8px',
                              borderRadius: '4px',
                              backgroundColor:
                                item.branchKind === 'HQ' ? '#EDE9FE' :
                                item.branchKind === 'FACTORY' ? '#FEF3C7' : '#E0E7FF',
                              color:
                                item.branchKind === 'HQ' ? '#6D28D9' :
                                item.branchKind === 'FACTORY' ? '#B45309' : '#3730A3',
                              fontSize: '12px',
                              fontWeight: 700,
                            }}>
                              {item.displayBranch}
                            </span>
                          </td>
                          <td style={{ padding: '14px 20px' }}>
                            <span style={{
                              padding: '3px 8px',
                              borderRadius: 'var(--radius-full)',
                              fontSize: '11px',
                              fontWeight: 700,
                              backgroundColor:
                                item.employmentStatus === 'OFFICIAL' ? 'var(--success-soft)' :
                                item.employmentStatus === 'PROBATION' ? '#DBEAFE' : 'var(--warning-soft)',
                              color:
                                item.employmentStatus === 'OFFICIAL' ? 'var(--success)' :
                                item.employmentStatus === 'PROBATION' ? '#1D4ED8' : '#92400E',
                            }}>
                              {item.employmentStatus === 'OFFICIAL' ? 'Chính Thức' :
                               item.employmentStatus === 'PROBATION' ? 'Thử Việc' : 'Nhân Viên Mới'}
                            </span>
                          </td>
                          {/* Cột Mã PIN — che mặc định, bấm Hiện để xem (backend ghi audit) */}
                          <td style={{ padding: '14px 20px' }}>
                            {(item.pinCode || revealedPins[item.accountId]) ? (
                              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                                <span style={{
                                  fontFamily: 'monospace',
                                  fontWeight: 800,
                                  fontSize: '14px',
                                  letterSpacing: '2px',
                                  color: 'var(--brand)',
                                  backgroundColor: 'var(--brand-soft)',
                                  padding: '4px 10px',
                                  borderRadius: '4px',
                                  whiteSpace: 'nowrap',
                                }}>
                                  {item.pinCode || revealedPins[item.accountId]}
                                </span>
                                {!item.pinCode && (
                                  <button
                                    onClick={() => handleHidePin(item.accountId)}
                                    title="Ẩn PIN"
                                    style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', border: '1px solid var(--border)', background: '#FFF', borderRadius: '6px', padding: '3px 7px', fontSize: '10px', fontWeight: 700, cursor: 'pointer', color: 'var(--text-muted)' }}
                                  >
                                    <EyeOff size={11} /> Ẩn
                                  </button>
                                )}
                              </div>
                            ) : item.accountStatus === 'LOCKED' ? (
                              <span style={{ fontSize: '11px', color: '#DC2626', fontWeight: 700, backgroundColor: '#FEE2E2', padding: '3px 8px', borderRadius: '4px', whiteSpace: 'nowrap' }}>
                                Đã xóa (Bị khóa)
                              </span>
                            ) : item.hasPin ? (
                              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                                <span style={{ fontFamily: 'monospace', fontWeight: 800, fontSize: '13px', letterSpacing: '2px', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                                  ••••••
                                </span>
                                <button
                                  onClick={() => handleRevealPin(item)}
                                  disabled={pinRevealBusy === item.accountId}
                                  title="Xem PIN hiện tại (hệ thống ghi audit)"
                                  style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', border: '1px solid #BFDBFE', background: '#EFF6FF', borderRadius: '6px', padding: '3px 8px', fontSize: '10px', fontWeight: 800, cursor: pinRevealBusy === item.accountId ? 'wait' : 'pointer', color: '#1D4ED8' }}
                                >
                                  <Eye size={11} /> {pinRevealBusy === item.accountId ? '...' : 'Hiện'}
                                </button>
                              </div>
                            ) : (
                              <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                                Chưa có
                              </span>
                            )}
                          </td>
                          <td style={{ padding: '14px 20px' }}>
                            <span style={{
                              padding: '4px 8px',
                              borderRadius: 'var(--radius-full)',
                              fontSize: '11px',
                              fontWeight: 700,
                              backgroundColor:
                                item.accountStatus === 'LOCKED' ? '#FEE2E2' :
                                item.accountStatus === 'ACTIVE' ? 'var(--success-soft)' : '#F1F5F9',
                              color:
                                item.accountStatus === 'LOCKED' ? '#DC2626' :
                                item.accountStatus === 'ACTIVE' ? 'var(--success)' : '#64748B',
                            }}>
                              {item.accountStatus === 'LOCKED' ? '🔒 Đã Khóa' : item.accountStatus === 'ACTIVE' ? 'Có Tài Khoản' : 'Chưa Có TK'}
                              {item.pinMustChange && item.accountStatus !== 'LOCKED' ? ' 🔒' : ''}
                            </span>
                            {item.pinMustChange && item.accountStatus !== 'LOCKED' && (
                              <div title="NV dùng mã khởi tạo, chưa đặt PIN riêng — mọi phiên cũ đã vô hiệu" style={{ fontSize: '10px', color: '#D97706', fontWeight: 700, marginTop: '3px' }}>
                                🔒 Chờ NV đổi PIN
                              </div>
                            )}
                          </td>
                          <td style={{ padding: '14px 20px', fontSize: '12px', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                            {fmtPinTime(item.pinUpdatedAt)}
                          </td>
                          <td style={{ padding: '14px 20px' }}>
                            {item.isOrphan ? (
                              <button
                                onClick={() => handleDeleteOrphanAccount(item.accountId, item.phone)}
                                disabled={adminActionBusy === `orphan-${item.accountId}`}
                                title="Dòng mồ côi (không còn hồ sơ): xóa vĩnh viễn tài khoản khỏi hệ thống và Google Sheet TAI_KHOAN_NHAN_VIEN"
                                style={{
                                  padding: '6px 12px',
                                  borderRadius: 'var(--radius-sm)',
                                  border: '1px solid var(--danger)',
                                  backgroundColor: 'var(--danger-soft)',
                                  color: 'var(--danger)',
                                  fontWeight: 600,
                                  fontSize: '12px',
                                  cursor: 'pointer',
                                }}
                              >
                                {adminActionBusy === `orphan-${item.accountId}` ? '⏳...' : '🗑️ Xóa rác'}
                              </button>
                            ) : (
                              <button
                                onClick={() => handleDeleteEmployee(item.id, item.fullName)}
                                disabled={adminActionBusy === `delemp-${item.id}`}
                                title="Xóa nhân viên khỏi hệ thống (cả Google Sheets NHAN_VIEN_MASTER và TAI_KHOAN_NHAN_VIEN)"
                                style={{
                                  padding: '6px 12px',
                                  borderRadius: 'var(--radius-sm)',
                                  border: '1px solid var(--danger)',
                                  backgroundColor: 'var(--danger-soft)',
                                  color: 'var(--danger)',
                                  fontWeight: 600,
                                  fontSize: '12px',
                                  cursor: 'pointer',
                                }}
                              >
                                {adminActionBusy === `delemp-${item.id}` ? '⏳...' : '🗑️ Xóa'}
                              </button>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              {/* Modal tiến trình gửi PIN Zalo */}
              {showPinModal && (
                <div style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.45)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px' }}>
                  <div style={{ backgroundColor: '#FFF', borderRadius: '12px', maxWidth: '640px', width: '100%', maxHeight: '80vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                    <div style={{ padding: '16px 20px', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <div style={{ fontWeight: 800, fontSize: '15px' }}>📩 Gửi mã PIN qua Zalo cá nhân HR</div>
                      <button onClick={() => !pinSending && setShowPinModal(false)} disabled={pinSending} style={{ border: 'none', background: 'none', fontSize: '18px', cursor: pinSending ? 'not-allowed' : 'pointer' }}>✕</button>
                    </div>
                    <div style={{ padding: '16px 20px', overflowY: 'auto' }}>
                      {pinSending && pinResults.length === 0 && (
                        <div style={{ textAlign: 'center', padding: '24px 0', color: 'var(--text-muted)', fontSize: '13px' }}>
                          <div style={{ fontSize: '28px', marginBottom: '8px' }}>⏳</div>
                          Đang gửi tuần tự từng tin (nghỉ 0.8s/tin chống spam)... Vui lòng không đóng cửa sổ.
                        </div>
                      )}
                      {pinSummary && (
                        <div style={{ display: 'flex', gap: '10px', marginBottom: '12px', flexWrap: 'wrap' }}>
                          <span style={{ padding: '6px 12px', borderRadius: '999px', backgroundColor: '#DCFCE7', color: '#166534', fontWeight: 800, fontSize: '12px' }}>✅ Thành công: {pinSummary.sent}</span>
                          <span style={{ padding: '6px 12px', borderRadius: '999px', backgroundColor: '#FEE2E2', color: '#991B1B', fontWeight: 800, fontSize: '12px' }}>❌ Lỗi: {pinSummary.failed}</span>
                          <span style={{ padding: '6px 12px', borderRadius: '999px', backgroundColor: '#F1F5F9', color: '#334155', fontWeight: 800, fontSize: '12px' }}>Tổng: {pinSummary.total}</span>
                        </div>
                      )}
                      {pinResults.length > 0 && (
                        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
                          <thead>
                            <tr style={{ textAlign: 'left', color: 'var(--text-muted)' }}>
                              <th style={{ padding: '6px' }}>Nhân viên</th>
                              <th style={{ padding: '6px' }}>SĐT</th>
                              <th style={{ padding: '6px' }}>Kết quả</th>
                            </tr>
                          </thead>
                          <tbody>
                            {pinResults.map((r: any) => (
                              <tr key={r.accountId} style={{ borderTop: '1px solid var(--border)' }}>
                                <td style={{ padding: '6px', fontWeight: 700 }}>{r.name}</td>
                                <td style={{ padding: '6px', fontFamily: 'monospace' }}>{r.phone}</td>
                                <td style={{ padding: '6px' }}>
                                  {r.status === 'SENT' ? <span style={{ color: '#16A34A', fontWeight: 700 }}>✅ Đã gửi</span>
                                    : r.status === 'NOT_FRIEND' ? <span style={{ color: '#D97706', fontWeight: 700 }}>⚠️ Chưa kết bạn — {r.detail}</span>
                                    : r.status === 'NOT_FOUND' ? <span style={{ color: '#DC2626', fontWeight: 700 }}>❌ {r.detail}</span>
                                    : <span style={{ color: '#DC2626', fontWeight: 700 }}>❌ {r.detail || r.status}</span>}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                      {pinSummary && pinSummary.failed > 0 && (
                        <div style={{ marginTop: '12px', fontSize: '12px', color: 'var(--text-muted)', lineHeight: 1.6 }}>
                          💡 Ca lỗi thường do chưa kết bạn Zalo: vào tab Zalo → tìm SĐT → Kết bạn → bấm Gửi lại từng dòng.
                        </div>
                      )}
                    </div>
                    <div style={{ padding: '12px 20px', borderTop: '1px solid var(--border)', display: 'flex', justifyContent: 'flex-end' }}>
                      <button onClick={() => setShowPinModal(false)} disabled={pinSending} style={{ padding: '8px 18px', borderRadius: 'var(--radius-sm)', backgroundColor: 'var(--brand)', color: '#FFF', fontWeight: 700, border: 'none', cursor: pinSending ? 'not-allowed' : 'pointer' }}>
                        {pinSending ? 'Đang gửi...' : 'Đóng'}
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ========================================================= */}
          {/* MODULE 4: QUẢN LÝ NHÂN VIÊN */}
          {/* ========================================================= */}
          {activeTab === 'staff' && (
            <div id="sec-staff-list" style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
              <SecNav items={[['sec-staff-list', 'Danh sách nhân viên'], ['sec-official', 'NV chính thức']]} />
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                <div>
                  <h1 style={{ fontSize: '20px', fontWeight: 800, color: 'var(--text)' }}>Nhân Viên — Theo Khối (HR & Admin)</h1>
                  <p style={{ fontSize: '13px', color: 'var(--text-muted)' }}>Danh sách nhân sự theo đúng 4 khối: Cửa hàng (Store) · Xưởng sản xuất · Văn phòng · Sale/MKT. Lương = Lương cơ bản + Phụ cấp — do Kế toán cấu hình theo khối (HR chỉ xem). Ràng buộc Mã NV: UBM_NV0000 (random từ 0000 đến 9999).</p>
                </div>
                {['ADMIN', 'HR'].includes(currentUser?.role || '') && (
                  <button
                    onClick={() => {
                      setNewEmpForm(emptyNewEmpForm());
                      setShowNewEmpModal(true);
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '8px',
                      padding: '10px 16px',
                      borderRadius: 'var(--radius-sm)',
                      backgroundColor: 'var(--brand)',
                      color: '#FFF',
                      fontSize: '13px',
                      fontWeight: 700,
                      border: 'none',
                      cursor: 'pointer',
                      boxShadow: '0 4px 12px rgba(232, 93, 146, 0.25)',
                    }}
                  >
                    <Plus size={16} />
                    Thêm Hồ Sơ Nhân Viên Mới
                  </button>
                )}
              </div>

              {/* Bộ lọc Khối — đúng theo từng khối nhân viên trong hệ thống */}
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                <span style={{ fontSize: '11px', fontWeight: 800, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.4px' }}>Khối nhân viên:</span>
                {FINANCE_BLOCK_OPTIONS.map(o => {
                  const active = empGroupFilter === o.id;
                  const count = allEmployees.filter(e => o.id === 'ALL'
                    ? true
                    : (o.id === 'CUA_HANG' ? financeBlockOf(e) === 'CUA_HANG' : String(e.group || '').toUpperCase() === o.id)).length;
                  return (
                    <button
                      key={o.id}
                      onClick={() => setEmpGroupFilter(o.id)}
                      title={`Lọc nhân viên ${o.label}`}
                      style={{
                        display: 'flex', alignItems: 'center', gap: '6px',
                        padding: '7px 14px', borderRadius: 'var(--radius-full)',
                        border: `1px solid ${active ? 'var(--brand)' : 'var(--border)'}`,
                        backgroundColor: active ? 'var(--brand-soft)' : 'var(--surface)',
                        color: active ? 'var(--brand)' : 'var(--text)',
                        fontSize: '12px', fontWeight: 700, cursor: 'pointer',
                        boxShadow: active ? '0 2px 8px rgba(232,93,146,0.2)' : 'none',
                      }}
                    >
                      <span style={{ fontSize: '14px' }}>{o.icon}</span>
                      {o.label}
                      <span style={{
                        minWidth: '22px', textAlign: 'center', padding: '1px 7px',
                        borderRadius: 'var(--radius-full)', fontSize: '11px', fontWeight: 800,
                        backgroundColor: active ? 'var(--brand)' : 'var(--bg)',
                        color: active ? '#FFF' : 'var(--text-muted)',
                      }}>{count}</span>
                    </button>
                  );
                })}
              </div>

              {/* Filters */}
              <div style={{ display: 'flex', gap: '16px', backgroundColor: 'var(--surface)', padding: '16px', borderRadius: 'var(--radius-md)', border: '1px solid var(--border)' }}>
                <div style={{ flex: 1, position: 'relative' }}>
                  <input
                    type="text"
                    placeholder="Tìm theo họ tên, mã NV (UBM_NV...), SĐT..."
                    value={empSearch}
                    onChange={(e) => setEmpSearch(e.target.value)}
                    style={{ width: '100%', padding: '8px 12px 8px 36px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)', fontSize: '13px' }}
                  />
                  <Search size={16} style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
                </div>
                <select
                  value={empBranchFilter}
                  onChange={(e) => setEmpBranchFilter(e.target.value)}
                  style={{ padding: '8px 12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)', fontSize: '13px' }}
                >
                  <option value="ALL">Mọi Chi Nhánh</option>
                  <option value="CN130">CN1: 130 Vạn Kiếp (Bình Thạnh)</option>
                  <option value="CN261">CN2: 261 Tô Hiến Thành (Q.10)</option>
                  <option value="CN120">CN3: 120 Hoàng Diệu 2 (Thủ Đức)</option>
                  <option value="CN111">CN4: 111 Tôn Đản (Q.4)</option>
                  <option value="XUONG_SX">Xưởng Sản Xuất (Củ Chi)</option>
                  <option value="VAN_PHONG">Văn Phòng: 10 Đặng Thai Mai (Phú Nhuận)</option>
                </select>
              </div>

              {/* Employee Cards / Table */}
              <div style={{ backgroundColor: 'var(--surface)', borderRadius: 'var(--radius-md)', border: '1px solid var(--border)', overflowX: 'auto' }}>
                <table style={{ width: '100%', minWidth: '1320px', borderCollapse: 'collapse', fontSize: '13px' }}>
                  <thead>
                    <tr style={{ backgroundColor: 'var(--bg)', textAlign: 'left', color: 'var(--text-muted)', fontSize: '11px', textTransform: 'uppercase' }}>
                      <th style={{ padding: '12px 20px' }}>Mã NV</th>
                      <th style={{ padding: '12px 20px' }}>Họ Và Tên</th>
                      <th style={{ padding: '12px 20px' }}>SĐT Chuẩn Hóa</th>
                      <th style={{ padding: '12px 20px' }}>Khối / Nhóm</th>
                      <th style={{ padding: '12px 20px' }}>Chi Nhánh</th>
                      <th style={{ padding: '12px 20px' }}>Đơn Giá Lương</th>
                      <th style={{ padding: '12px 20px' }}>Lương CB <span style={{ textTransform: 'none' }}>(Kế toán)</span></th>
                      <th style={{ padding: '12px 20px' }}>Phụ cấp <span style={{ textTransform: 'none' }}>(Kế toán)</span></th>
                      <th style={{ padding: '12px 20px' }}>Hình Thức Lương</th>
                      <th style={{ padding: '12px 20px' }}>Giai Đoạn</th>
                      <th style={{ padding: '12px 20px' }}>Thao Tác</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredEmployees.map((emp: any) => (
                      <tr key={emp.employee_id} style={{ borderBottom: '1px solid var(--border)' }}>
                        <td style={{ padding: '14px 20px' }}>
                          <span style={{
                            fontFamily: 'monospace',
                            fontWeight: 700,
                            color: 'var(--brand)',
                            backgroundColor: 'var(--brand-soft)',
                            padding: '3px 8px',
                            borderRadius: '4px',
                          }}>
                            {emp.employee_code}
                          </span>
                        </td>
                        <td style={{ padding: '14px 20px', fontWeight: 700 }}>{emp.full_name}</td>
                        <td style={{ padding: '14px 20px', fontWeight: 600 }}>{emp.phone_normalized}</td>
                        <td style={{ padding: '14px 20px' }}>
                          <span style={{
                            padding: '4px 8px',
                            borderRadius: 'var(--radius-full)',
                            fontSize: '11px',
                            fontWeight: 700,
                            backgroundColor: FINANCE_BLOCK_STYLE[financeBlockOf(emp)].bg,
                            color: FINANCE_BLOCK_STYLE[financeBlockOf(emp)].c,
                            whiteSpace: 'nowrap',
                          }}>
                            {FINANCE_BLOCK_SHORT[financeBlockOf(emp)]}
                          </span>
                        </td>
                        <td style={{ padding: '14px 20px' }}>
                          <span style={{
                            padding: '3px 8px',
                            borderRadius: '4px',
                            backgroundColor:
                              getDisplayBranch(emp.default_branch_id, emp.group) === 'Trụ sở chính' ? '#EDE9FE' :
                              getDisplayBranch(emp.default_branch_id, emp.group) === 'Củ Chi' ? '#FEF3C7' : '#E0E7FF',
                            color:
                              getDisplayBranch(emp.default_branch_id, emp.group) === 'Trụ sở chính' ? '#6D28D9' :
                              getDisplayBranch(emp.default_branch_id, emp.group) === 'Củ Chi' ? '#B45309' : '#3730A3',
                            fontSize: '12px',
                            fontWeight: 700,
                          }}>
                            {getDisplayBranch(emp.default_branch_id, emp.group)}
                          </span>
                        </td>
                        <td style={{ padding: '14px 20px', fontWeight: 700, color: 'var(--success)' }}>
                          {(() => {
                            const mode = effectivePayMode(emp.group, salaryConfigs[emp.employee_id]?.pay_mode);
                            return mode === 'MONTHLY'
                              ? <span style={{ color: '#1D4ED8' }} title="NV lương tháng — không có lương theo ca/giờ">Theo tháng</span>
                              : `${(emp.current_rate_per_hour || 0).toLocaleString('vi-VN')} đ/h`;
                          })()}
                        </td>
                        <td style={{ padding: '14px 20px', fontWeight: 700, color: '#065F46', whiteSpace: 'nowrap' }} title={(() => { const c = salaryConfigs[emp.employee_id]; return c ? "Kế toán đã cấu hình (cập nhật " + (c.updatedAt ? new Date(c.updatedAt).toLocaleString('vi-VN') : '—') + ")" : "Kế toán chưa cấu hình lương cơ bản cho NV này"; })()}>
                          {(() => { const v = Number(salaryConfigs[emp.employee_id]?.base_salary ?? 0); return v > 0 ? v.toLocaleString('vi-VN') + ' đ' : <span style={{ color: 'var(--text-muted)', fontWeight: 600 }}>—</span>; })()}
                        </td>
                        <td style={{ padding: '14px 20px', fontWeight: 700, color: '#9D174D', whiteSpace: 'nowrap' }} title={salaryConfigs[emp.employee_id] ? 'Phụ cấp theo cấu hình của Kế toán' : 'Kế toán chưa cấu hình phụ cấp'}>
                          {(() => { const v = Number(salaryConfigs[emp.employee_id]?.allowance ?? 0); return v > 0 ? v.toLocaleString('vi-VN') + ' đ' : <span style={{ color: 'var(--text-muted)', fontWeight: 600 }}>—</span>; })()}
                        </td>
                        <td style={{ padding: '14px 20px', whiteSpace: 'nowrap' }}>
                          {(() => {
                            const mode = effectivePayMode(emp.group, salaryConfigs[emp.employee_id]?.pay_mode);
                            const monthly = mode === 'MONTHLY';
                            return (
                              <span title={monthly ? 'Lương cơ bản theo tháng (Kế toán cấu hình)' : 'Lương theo ca: giờ công × đơn giá + phụ cấp'} style={{
                                padding: '4px 9px', borderRadius: 'var(--radius-full)', fontSize: '11px', fontWeight: 800,
                                backgroundColor: monthly ? '#DBEAFE' : '#FEF3C7',
                                color: monthly ? '#1D4ED8' : '#92400E',
                              }}>
                                {payModeLabel(mode)}
                              </span>
                            );
                          })()}
                        </td>
                        <td style={{ padding: '14px 20px' }}>
                          <span style={{
                            padding: '4px 8px',
                            borderRadius: 'var(--radius-full)',
                            fontSize: '11px',
                            fontWeight: 700,
                            backgroundColor:
                              emp.employment_status === 'OFFICIAL' ? 'var(--success-soft)' :
                              emp.employment_status === 'PROBATION' ? '#DBEAFE' : 'var(--warning-soft)',
                            color:
                              emp.employment_status === 'OFFICIAL' ? 'var(--success)' :
                              emp.employment_status === 'PROBATION' ? '#1D4ED8' : '#92400E',
                          }}>
                            {emp.employment_status === 'OFFICIAL' ? 'Chính Thức' :
                             emp.employment_status === 'PROBATION' ? 'Thử Việc' :
                             emp.employment_status === 'PRE_ONBOARDING' ? 'Mới Tiếp Nhận' : emp.employment_status}
                          </span>
                        </td>
                        <td style={{ padding: '14px 20px' }}>
                          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
                            {emp.employment_status === 'PROBATION' && (() => {
                              const g = emergencyGrants[emp.employee_id];
                              if (g && !g.usedAt) {
                                return (
                                  <span title={`Đã kích hoạt lúc ${new Date(g.grantedAt).toLocaleString('vi-VN')} — NV dùng 1 lần rồi tự ẩn`} style={{
                                    padding: '6px 12px',
                                    borderRadius: 'var(--radius-sm)',
                                    backgroundColor: '#FEF3C7',
                                    color: '#92400E',
                                    border: '1px solid #FDE68A',
                                    fontWeight: 700,
                                    fontSize: '11px',
                                    whiteSpace: 'nowrap',
                                  }}>
                                    🚨 Đã kích hoạt (chờ dùng)
                                  </span>
                                );
                              }
                              return (
                                <button
                                  onClick={() => handleGrantEmergency(emp.employee_id, emp.full_name)}
                                  disabled={adminActionBusy === `grant-${emp.employee_id}`}
                                  title="Mở chức năng Báo nghỉ khẩn cho NV này — chỉ dùng ĐÚNG 1 LẦN, gửi xong phiếu hệ thống tự ẩn"
                                  style={{
                                    padding: '6px 12px',
                                    borderRadius: 'var(--radius-sm)',
                                    border: '1px solid #F59E0B',
                                    backgroundColor: '#FFFBEB',
                                    color: '#92400E',
                                    fontWeight: 700,
                                    fontSize: '12px',
                                    cursor: 'pointer',
                                    whiteSpace: 'nowrap',
                                  }}
                                >
                                  {adminActionBusy === `grant-${emp.employee_id}` ? '⏳ Đang mở...' : `🚨 Kích hoạt nghỉ khẩn 1 lần${g?.usedAt ? ' (cấp lại)' : ''}`}
                                </button>
                              );
                            })()}
                            <button
                              onClick={() => handleDeleteEmployee(emp.employee_id, emp.full_name)}
                              disabled={adminActionBusy === `delemp-${emp.employee_id}`}
                              style={{
                                padding: '6px 12px',
                                borderRadius: 'var(--radius-sm)',
                                border: '1px solid var(--danger)',
                                backgroundColor: 'var(--danger-soft)',
                                color: 'var(--danger)',
                                fontWeight: 600,
                                fontSize: '12px',
                                cursor: 'pointer',
                              }}
                            >
                              {adminActionBusy === `delemp-${emp.employee_id}` ? '⏳...' : 'Xóa'}
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ========================================================= */}
          {/* MODULE 5: CHI NHÁNH & CA LÀM */}
          {/* ========================================================= */}
          {activeTab === 'branches' && (
            <div id="sec-branches" style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
              <SecNav items={[['sec-branches', 'Chi nhánh & ca']]} />
              <div>
                <h1 style={{ fontSize: '20px', fontWeight: 800, color: 'var(--text)' }}>Quản Lý Chi Nhánh & Cấu Hình Ca Làm</h1>
                <p style={{ fontSize: '13px', color: 'var(--text-muted)' }}>Tọa độ GPS, bán kính quét hợp lệ (300m), định biên nhân sự và khung giờ ca 1/2/3</p>
              </div>

              {/* 6 Branches Grid */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '16px' }}>
                {branches.map((b: any) => {
                  const branchHidden = isBranchScheduleHidden(b);
                  const branchKey = b.id || b.branch_id;
                  return (
                  <div key={branchKey} style={{ backgroundColor: 'var(--surface)', padding: '20px', borderRadius: 'var(--radius-md)', border: branchHidden ? '1.5px solid #FCA5A5' : '1px solid var(--border)', boxShadow: 'var(--shadow-soft)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' }}>
                      <div>
                        <div style={{ fontSize: '15px', fontWeight: 800, color: 'var(--text)' }}>{b.name}</div>
                        <div style={{ fontSize: '12px', color: 'var(--brand)', fontWeight: 700 }}>Mã: {b.id || b.branch_id}</div>
                      </div>
                      <span style={{
                        padding: '4px 8px',
                        borderRadius: 'var(--radius-full)',
                        fontSize: '11px',
                        fontWeight: 700,
                        backgroundColor: branchHidden ? '#FEF2F2' : 'var(--success-soft)',
                        color: branchHidden ? '#B91C1C' : 'var(--success)',
                        whiteSpace: 'nowrap',
                      }}>
                        {branchHidden ? '🚫 NGỪNG HĐ' : (b.status || 'ACTIVE')}
                      </span>
                    </div>

                    <div style={{ marginTop: '12px', fontSize: '12px', color: 'var(--text-muted)' }}>
                      <div>📍 {b.address}</div>
                      {branchEditId === branchKey ? (
                        <div style={{ marginTop: '8px', padding: '10px', borderRadius: '8px', border: '1px dashed var(--brand)', backgroundColor: 'var(--brand-soft)' }}>
                          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                            <label style={{ fontSize: '11px', fontWeight: 700 }}>Vĩ độ (lat)
                              <input type="text" value={branchEditForm.latitude}
                                onChange={e => setBranchEditForm({ ...branchEditForm, latitude: e.target.value })}
                                style={{ width: '100%', marginTop: '3px', padding: '6px 8px', borderRadius: '6px', border: '1px solid var(--border)' }} />
                            </label>
                            <label style={{ fontSize: '11px', fontWeight: 700 }}>Kinh độ (lng)
                              <input type="text" value={branchEditForm.longitude}
                                onChange={e => setBranchEditForm({ ...branchEditForm, longitude: e.target.value })}
                                style={{ width: '100%', marginTop: '3px', padding: '6px 8px', borderRadius: '6px', border: '1px solid var(--border)' }} />
                            </label>
                          </div>
                          <label style={{ display: 'block', fontSize: '11px', fontWeight: 700, marginTop: '8px' }}>Bán kính GPS (m)
                            <input type="number" min={10} max={5000} value={branchEditForm.radius_meters}
                              onChange={e => setBranchEditForm({ ...branchEditForm, radius_meters: e.target.value })}
                              style={{ width: '100%', marginTop: '3px', padding: '6px 8px', borderRadius: '6px', border: '1px solid var(--border)' }} />
                          </label>
                          <label style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '10px', fontSize: '11.5px', fontWeight: 700, cursor: 'pointer' }}>
                            <input type="checkbox" checked={branchEditForm.gps_enabled}
                              onChange={e => setBranchEditForm({ ...branchEditForm, gps_enabled: e.target.checked })}
                              style={{ width: 16, height: 16 }} />
                            Bật định vị GPS (bắt buộc GPS khi điểm danh)
                          </label>
                          {!branchEditForm.gps_enabled && (
                            <div style={{ marginTop: '6px', fontSize: '10.5px', color: 'var(--warning, #B45309)', fontWeight: 600 }}>
                              Khi tắt: nhân viên chi nhánh này điểm danh không cần GPS và không bị chặn bán kính.
                            </div>
                          )}
                          <div style={{ display: 'flex', gap: '8px', marginTop: '10px' }}>
                            <button type="button" className="btn-primary" disabled={branchEditBusy}
                              onClick={() => handleSaveBranchCoords(branchKey)}
                              style={{ fontSize: '11.5px', padding: '6px 12px', fontWeight: 800 }}>
                              {branchEditBusy ? '⏳ Đang lưu...' : '💾 Lưu toạ độ'}
                            </button>
                            <button type="button" className="btn-secondary" disabled={branchEditBusy}
                              onClick={() => setBranchEditId(null)}
                              style={{ fontSize: '11.5px', padding: '6px 12px', fontWeight: 700 }}>
                              Hủy
                            </button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <div style={{ marginTop: '6px' }}>🌐 GPS: {Number(b.latitude).toFixed(6)}, {Number(b.longitude).toFixed(6)}</div>
                          <div style={{ marginTop: '4px' }}>🎯 Bán kính cho phép: <strong>{b.radius_meters}m</strong></div>
                          <div style={{ marginTop: '4px' }}>
                            {b.gps_enabled === false
                              ? <span style={{ color: 'var(--warning, #B45309)', fontWeight: 700 }}>📵 Định vị GPS: ĐÃ TẮT (không bắt buộc)</span>
                              : <span style={{ color: 'var(--success)', fontWeight: 700 }}>📡 Định vị GPS: ĐANG BẬT</span>}
                          </div>
                          <div style={{ marginTop: '4px' }}>👥 Định biên ca: <strong>{b.min_staff} - {b.max_staff} NV</strong></div>
                          <div style={{ marginTop: '4px' }}>
                            {branchHidden
                              ? <span style={{ color: '#B91C1C', fontWeight: 700 }}>🙈 Lịch làm việc: ĐÃ ẨN (chi nhánh ngừng hoạt động)</span>
                              : <span style={{ color: 'var(--success)', fontWeight: 700 }}>📅 Lịch làm việc: ĐANG HIỂN THỊ</span>}
                          </div>
                          {currentUser?.role === 'ADMIN' && (
                            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '10px' }}>
                              <button type="button" className="btn-secondary"
                                onClick={() => {
                                  setBranchEditId(b.id || b.branch_id);
                                  setBranchEditForm({
                                    latitude: String(b.latitude ?? ''),
                                    longitude: String(b.longitude ?? ''),
                                    radius_meters: String(b.radius_meters ?? 300),
                                    gps_enabled: b.gps_enabled !== false,
                                  });
                                }}
                                style={{ fontSize: '11.5px', padding: '5px 10px', fontWeight: 700 }}>
                                ⚙️ Sửa toạ độ GPS
                              </button>
                              <button
                                type="button"
                                className={branchHidden ? 'btn-primary' : 'btn-secondary'}
                                disabled={branchVisibilityBusy === branchKey}
                                title={branchHidden ? 'Mở lại chi nhánh — lịch hiển thị trở lại trên mọi tài khoản' : 'Ẩn lịch — chi nhánh ngừng hoạt động, lịch ẩn trên mọi tài khoản'}
                                onClick={() => handleToggleBranchSchedule(b, !branchHidden)}
                                style={{ fontSize: '11.5px', padding: '5px 10px', fontWeight: 800 }}
                              >
                                {branchVisibilityBusy === branchKey ? '⏳ Đang lưu...' : branchHidden ? '👁 Hiện lại lịch' : '🙈 Ẩn lịch'}
                              </button>
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                  );
                })}
              </div>

              {/* Shift Templates */}
              <div style={{ backgroundColor: 'var(--surface)', padding: '20px', borderRadius: 'var(--radius-md)', border: '1px solid var(--border)' }}>
                <h2 style={{ fontSize: '15px', fontWeight: 700, color: 'var(--text)', marginBottom: '14px' }}>Khung Giờ Ca Làm Việc Chuẩn</h2>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '16px' }}>
                  <div style={{ padding: '14px', borderRadius: 'var(--radius-sm)', backgroundColor: 'var(--bg)', border: '1px solid var(--border)' }}>
                    <div style={{ fontWeight: 800, color: 'var(--brand)' }}>Ca 1 (Ca Sáng)</div>
                    <div style={{ fontSize: '18px', fontWeight: 800, marginTop: '6px' }}>07:00 - 12:00</div>
                    <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginTop: '4px' }}>Thời lượng: 5.0 giờ công</div>
                  </div>
                  <div style={{ padding: '14px', borderRadius: 'var(--radius-sm)', backgroundColor: 'var(--bg)', border: '1px solid var(--border)' }}>
                    <div style={{ fontWeight: 800, color: 'var(--brand)' }}>Ca 2 (Ca Chiều)</div>
                    <div style={{ fontSize: '18px', fontWeight: 800, marginTop: '6px' }}>12:00 - 18:00</div>
                    <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginTop: '4px' }}>Thời lượng: 6.0 giờ công</div>
                  </div>
                  <div style={{ padding: '14px', borderRadius: 'var(--radius-sm)', backgroundColor: 'var(--bg)', border: '1px solid var(--border)' }}>
                    <div style={{ fontWeight: 800, color: 'var(--brand)' }}>Ca 3 (Ca Tối)</div>
                    <div style={{ fontSize: '18px', fontWeight: 800, marginTop: '6px' }}>18:00 - 23:00</div>
                    <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginTop: '4px' }}>Thời lượng: 5.0 giờ công</div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ========================================================= */}
          {/* MODULE 6: CHÍNH SÁCH HỆ THỐNG */}
          {/* ========================================================= */}
          {activeTab === 'policies' && (
            <div id="sec-policies" style={{ display: 'flex', flexDirection: 'column', gap: '20px', maxWidth: '800px' }}>
              <SecNav items={[['sec-policies', 'Chính sách']]} />
              <div>
                <h1 style={{ fontSize: '20px', fontWeight: 800, color: 'var(--text)' }}>Cấu Hình Chính Sách Hệ Thống</h1>
                <p style={{ fontSize: '13px', color: 'var(--text-muted)' }}>Cửa sổ điểm danh, bán kính GPS, đăng ký OFF tuần và tiêu chuẩn bài kiểm tra TEST</p>
              </div>

              <form onSubmit={handleSavePolicies} style={{ backgroundColor: 'var(--surface)', padding: '24px', borderRadius: 'var(--radius-md)', border: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: '16px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, marginBottom: '6px' }}>Cửa sổ điểm danh cho phép (Phút):</label>
                  <input
                    type="number"
                    value={policies.check_in_window_minutes || 30}
                    onChange={(e) => setPolicies({ ...policies, check_in_window_minutes: parseInt(e.target.value) })}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)' }}
                  />
                  <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>Cho phép check-in trước giờ ca tối đa 30 phút.</span>
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, marginBottom: '6px' }}>Bán kính GPS hợp lệ tối đa (Mét):</label>
                  <input
                    type="number"
                    value={policies.gps_radius_meters || 300}
                    onChange={(e) => setPolicies({ ...policies, gps_radius_meters: parseInt(e.target.value) })}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)' }}
                  />
                  <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>Khoảng cách GPS từ vị trí nhân viên tới tâm chi nhánh.</span>
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, marginBottom: '6px' }}>Khung giờ đăng ký lịch OFF tuần:</label>
                  <input
                    type="text"
                    value={policies.weekly_off_window || 'T6 09:00 -> T7 09:00'}
                    onChange={(e) => setPolicies({ ...policies, weekly_off_window: e.target.value })}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)' }}
                  />
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '12px' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, marginBottom: '6px' }}>Số câu TEST:</label>
                    <input
                      type="number"
                      value={policies.test_question_count || 25}
                      onChange={(e) => setPolicies({ ...policies, test_question_count: parseInt(e.target.value) })}
                      style={{ width: '100%', padding: '8px 12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)' }}
                    />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, marginBottom: '6px' }}>Điểm đạt TEST (/10):</label>
                    <input
                      type="number"
                      step="0.1"
                      value={policies.test_passing_score || 8.0}
                      onChange={(e) => setPolicies({ ...policies, test_passing_score: parseFloat(e.target.value) })}
                      style={{ width: '100%', padding: '8px 12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)' }}
                    />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, marginBottom: '6px' }}>Thời gian TEST (Giây):</label>
                    <input
                      type="number"
                      value={policies.test_duration_seconds || 480}
                      onChange={(e) => setPolicies({ ...policies, test_duration_seconds: parseInt(e.target.value) })}
                      style={{ width: '100%', padding: '8px 12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)' }}
                    />
                  </div>
                </div>

                <div style={{ display: 'flex', gap: '16px', alignItems: 'center', marginTop: '10px' }}>
                  <button
                    type="submit"
                    style={{
                      padding: '10px 20px',
                      borderRadius: 'var(--radius-sm)',
                      backgroundColor: 'var(--brand)',
                      color: '#FFF',
                      fontWeight: 700,
                      border: 'none',
                      cursor: 'pointer',
                    }}
                  >
                    Lưu Thay Đổi Chính Sách
                  </button>
                  <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>Phiên bản hiện tại: V{policies.policy_version || '5.1'}</span>
                </div>
              </form>
            </div>
          )}

          {/* ========================================================= */}
          {/* MODULE 7: THÔNG BÁO HỆ THỐNG */}
          {/* ========================================================= */}
          {activeTab === 'notify' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <h1 style={{ fontSize: '20px', fontWeight: 800, color: 'var(--text)' }}>Trung Tâm Thông Báo (Notification Center)</h1>
                  <p style={{ fontSize: '13px', color: 'var(--text-muted)' }}>Phân loại thông báo hệ thống, cảnh báo định biên, thông điệp bảo trì và phát thanh</p>
                </div>
                <button
                  onClick={openBroadcastModal}
                  style={{
                    padding: '8px 16px',
                    borderRadius: 'var(--radius-sm)',
                    backgroundColor: 'var(--brand)',
                    color: '#FFF',
                    fontWeight: 600,
                    fontSize: '13px',
                    border: 'none',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                  }}
                >
                  <Send size={16} /> Gửi Phát Thanh Toàn Hệ Thống
                </button>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                {systemNotifications.map((notif: any) => (
                  <div key={notif.inbox_id} style={{
                    backgroundColor: 'var(--surface)',
                    padding: '16px 20px',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--border)',
                    boxShadow: 'var(--shadow-soft)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'flex-start',
                  }}>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <span style={{
                          padding: '3px 8px',
                          borderRadius: 'var(--radius-full)',
                          fontSize: '10px',
                          fontWeight: 800,
                          backgroundColor:
                            notif.severity === 'URGENT' ? 'var(--danger-soft)' :
                            notif.severity === 'SUCCESS' ? 'var(--success-soft)' : 'var(--brand-soft)',
                          color:
                            notif.severity === 'URGENT' ? 'var(--danger)' :
                            notif.severity === 'SUCCESS' ? 'var(--success)' : 'var(--brand)',
                        }}>
                          {notif.severity}
                        </span>
                        <div style={{ fontWeight: 800, fontSize: '14px', color: 'var(--text)' }}>{notif.title}</div>
                      </div>
                      <div style={{ fontSize: '13px', color: 'var(--text)', marginTop: '6px' }}>{notif.summary}</div>
                      <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '4px' }}>
                        Gửi tới: {notif.recipient_id} • Thời gian: {new Date(notif.created_at).toLocaleString('vi-VN')}
                      </div>
                      {notif.has_audio && (
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); void toggleAnnouncementAudio(notif); }}
                          disabled={notifAudioBusy === String(notif.notification_id || notif.id)}
                          style={{ marginTop: '8px', padding: '5px 12px', borderRadius: '999px', border: '1px solid var(--brand)', backgroundColor: notifAudioPlaying === String(notif.notification_id || notif.id) ? 'var(--brand)' : 'transparent', color: notifAudioPlaying === String(notif.notification_id || notif.id) ? '#FFF' : 'var(--brand)', fontSize: '11px', fontWeight: 700, cursor: 'pointer' }}
                        >
                          {notifAudioBusy === String(notif.notification_id || notif.id)
                            ? 'Đang tải...'
                            : notifAudioPlaying === String(notif.notification_id || notif.id) ? '■ Dừng phát' : '▶ Nghe giọng đọc'}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* ========================================================= */}
          {/* MODULE 8: TÍCH HỢP & ĐỒNG BỘ */}
          {/* ========================================================= */}
          {activeTab === 'integrations' && (
            <div id="sec-integrations" style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
              <div>
                <h1 style={{ fontSize: '20px', fontWeight: 800, color: 'var(--text)' }}>Tích Hợp & Đồng Bộ Google Sheets Master</h1>
                <p style={{ fontSize: '13px', color: 'var(--text-muted)' }}>Cấu trúc 23 Tabs Google Sheets Master, Google Drive Receipts, Realtime Socket.IO & Sequential Queue</p>
              </div>

              {/* Live Connection Banner */}
              <div style={{ backgroundColor: 'var(--surface)', padding: '16px 20px', borderRadius: 'var(--radius-md)', border: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                  <div style={{ width: '12px', height: '12px', borderRadius: '50%', backgroundColor: integrationsStatus?.mode === 'GOOGLE_SHEETS_LIVE' ? 'var(--success)' : '#F59E0B' }} />
                  <div>
                    <div style={{ fontSize: '14px', fontWeight: 700, color: 'var(--text)' }}>
                      {integrationsStatus?.mode === 'GOOGLE_SHEETS_LIVE' ? 'Đã Kết Nối Google Sheets Master Trực Tiếp (Live Mode)' : 'Chế Độ Giả Lập Cục Bộ (Cần Thêm GOOGLE_SERVICE_ACCOUNT_JSON trên VPS)'}
                    </div>
                    <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginTop: '2px', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                      <span>Mã Bảng Tính: <code style={{ backgroundColor: 'var(--bg)', padding: '2px 6px', borderRadius: '4px' }}>{integrationsStatus?.spreadsheetId || '1UO1UF1d7_YzaCltYt2m9pRnUauGWw873ERqAMxwL-6k'}</code></span>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', backgroundColor: '#ECFDF5', color: '#047857', border: '1px solid #A7F3D0', padding: '1px 8px', borderRadius: '12px', fontSize: '11px', fontWeight: 700 }}>
                        <span style={{ width: '6px', height: '6px', borderRadius: '50%', backgroundColor: '#10B981' }} />
                        Auto-Update: ĐANG BẬT (Kéo 10s • Đẩy 5p • Tự căn chỉnh đẹp)
                      </span>
                    </div>
                  </div>
                </div>

                <div style={{ display: 'flex', gap: '10px' }}>
                  <a
                    href={`https://docs.google.com/spreadsheets/d/${integrationsStatus?.spreadsheetId || '1UO1UF1d7_YzaCltYt2m9pRnUauGWw873ERqAMxwL-6k'}/edit`}
                    target="_blank"
                    rel="noreferrer"
                    style={{
                      padding: '8px 16px',
                      borderRadius: 'var(--radius-sm)',
                      backgroundColor: 'var(--bg)',
                      color: 'var(--brand)',
                      border: '1px solid var(--border)',
                      fontWeight: 600,
                      fontSize: '13px',
                      textDecoration: 'none',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                    }}
                  >
                    ↗ Mở Google Sheets Master
                  </a>
                  <button
                    onClick={handleForcePull}
                    disabled={loading}
                    className="btn-interactive"
                    style={{
                      padding: '8px 16px',
                      borderRadius: 'var(--radius-sm)',
                      backgroundColor: 'var(--surface)',
                      color: 'var(--text)',
                      fontWeight: 700,
                      fontSize: '13px',
                      border: '1px solid var(--border)',
                      cursor: loading ? 'not-allowed' : 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                      boxShadow: '0 1px 3px rgba(0,0,0,0.06)',
                    }}
                  >
                    <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
                    {loading ? 'Đang Tải Dữ Liệu...' : '📥 Tải Dữ Liệu Thực Tế Từ Sheets'}
                  </button>
                  <button
                    onClick={handleForceSync}
                    disabled={loading}
                    className="btn-interactive"
                    style={{
                      padding: '8px 18px',
                      borderRadius: 'var(--radius-sm)',
                      backgroundColor: 'var(--brand)',
                      color: '#FFF',
                      fontWeight: 700,
                      fontSize: '13px',
                      border: 'none',
                      cursor: loading ? 'not-allowed' : 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                      boxShadow: '0 2px 6px rgba(232, 93, 146, 0.3)',
                    }}
                  >
                    <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
                    {loading ? 'Đang Khởi Tạo & Đồng Bộ...' : '🚀 Khởi Tạo Cấu Trúc & Đồng Bộ Lên Sheets'}
                  </button>
                  <button
                    onClick={handleFormatSheets}
                    disabled={loading}
                    className="btn-interactive"
                    style={{
                      padding: '8px 18px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'linear-gradient(135deg, #059669 0%, #10B981 100%)',
                      color: '#FFF',
                      fontWeight: 700,
                      fontSize: '13px',
                      border: 'none',
                      cursor: loading ? 'not-allowed' : 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                      boxShadow: '0 2px 6px rgba(16, 185, 129, 0.35)',
                    }}
                  >
                    <Sliders size={14} className={loading ? 'animate-spin' : ''} />
                    {loading ? 'Đang Thiết Kế...' : '✨ Làm Đẹp & Định Dạng Giao Diện Sheets'}
                  </button>
                </div>
              </div>

              {/* Status summary */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '16px' }}>
                <div style={{ backgroundColor: 'var(--surface)', padding: '18px', borderRadius: 'var(--radius-md)', border: '1px solid var(--border)' }}>
                  <div style={{ fontSize: '12px', fontWeight: 600, color: 'var(--text-muted)' }}>GOOGLE SHEETS MASTER</div>
                  <div style={{ fontSize: '20px', fontWeight: 800, color: integrationsStatus?.mode === 'GOOGLE_SHEETS_LIVE' ? 'var(--success)' : '#F59E0B', marginTop: '4px' }}>
                    {integrationsStatus?.mode === 'GOOGLE_SHEETS_LIVE' ? 'LIVE SYNC' : 'MOCK ENGINE'}
                  </div>
                  <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '4px' }}>13 Tab Dữ Liệu Chuẩn</div>
                </div>

                <div style={{ backgroundColor: 'var(--surface)', padding: '18px', borderRadius: 'var(--radius-md)', border: '1px solid var(--border)' }}>
                  <div style={{ fontSize: '12px', fontWeight: 600, color: 'var(--text-muted)' }}>GOOGLE DRIVE STORAGE</div>
                  <div style={{ fontSize: '20px', fontWeight: 800, color: '#2563EB', marginTop: '4px' }}>Folder Sẵn Sàng</div>
                  <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '4px' }}>Lưu ảnh Check-in/out GPS</div>
                </div>

                <div style={{ backgroundColor: 'var(--surface)', padding: '18px', borderRadius: 'var(--radius-md)', border: '1px solid var(--border)' }}>
                  <div style={{ fontSize: '12px', fontWeight: 600, color: 'var(--text-muted)' }}>SOCKET.IO REALTIME</div>
                  <div style={{ fontSize: '20px', fontWeight: 800, color: 'var(--brand)', marginTop: '4px' }}>5 Rooms Online</div>
                  <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '4px' }}>Live Push Events</div>
                </div>

                <div style={{ backgroundColor: 'var(--surface)', padding: '18px', borderRadius: 'var(--radius-md)', border: '1px solid var(--border)' }}>
                  <div style={{ fontSize: '12px', fontWeight: 600, color: 'var(--text-muted)' }}>KIỂM SOÁT GHI ĐỒNG THỜI</div>
                  <div style={{ fontSize: '20px', fontWeight: 800, color: 'var(--success)', marginTop: '4px' }}>Sequential Writer</div>
                  <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '4px' }}>Bảo vệ tính toàn vẹn Sheet</div>
                </div>
              </div>

              {/* Tabs Grid */}
              <div style={{ backgroundColor: 'var(--surface)', padding: '20px', borderRadius: 'var(--radius-md)', border: '1px solid var(--border)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
                  <div>
                    <h2 style={{ fontSize: '15px', fontWeight: 700, color: 'var(--text)' }}>Danh Sách Các Tab Master Trên Google Sheets</h2>
                    <p style={{ fontSize: '12px', color: 'var(--text-muted)', marginTop: '2px' }}>Khi bấm Đồng bộ, hệ thống sẽ tự động tạo các sheet tab này nếu chưa có và ghi dữ liệu đầy đủ.</p>
                  </div>
                  <button
                    onClick={handleForceSync}
                    disabled={loading}
                    style={{
                      padding: '8px 16px',
                      borderRadius: 'var(--radius-sm)',
                      backgroundColor: 'var(--brand)',
                      color: '#FFF',
                      fontWeight: 600,
                      fontSize: '12px',
                      border: 'none',
                      cursor: loading ? 'not-allowed' : 'pointer',
                    }}
                  >
                    {loading ? 'Đang xử lý...' : 'Đồng Bộ Tất Cả Tab'}
                  </button>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '10px' }}>
                  {[
                    'NHAN_VIEN_MASTER',
                    'TAI_KHOAN_NHAN_VIEN',
                    'ADMIN_ACCOUNTS',
                    'PHAN_CONG_CA',
                    'SU_KIEN_DIEM_DANH',
                    'DON_NGHI_PHEP',
                    'DON_DOI_CA',
                    'DIEU_CHINH_CONG',
                    'KY_LUONG',
                    'AUDIT_LOG',
                    'DANH_SACH_CHI_NHANH',
                    'FROM_NHAN_VIEN',
                  ].map((tabName: string, idx: number) => (
                    <div key={idx} style={{ padding: '12px 14px', borderRadius: 'var(--radius-sm)', backgroundColor: 'var(--bg)', border: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', fontWeight: 600 }}>
                      <CheckCircle size={16} color="var(--success)" />
                      <div>
                        <div>{tabName}</div>
                        <div style={{ fontSize: '11px', color: 'var(--text-muted)', fontWeight: 400 }}>Tự động ánh xạ & đồng bộ</div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* ========================================================= */}
          {/* MODULE 9: BẢO TRÌ HỆ THỐNG */}
          {/* ========================================================= */}
          {activeTab === 'maintenance' && (
            <div id="sec-maintenance" style={{ display: 'flex', flexDirection: 'column', gap: '20px', maxWidth: '800px' }}>
              <div>
                <h1 style={{ fontSize: '20px', fontWeight: 800, color: 'var(--text)' }}>Quản Lý Chế Độ Bảo Trì Kỹ Thuật</h1>
                <p style={{ fontSize: '13px', color: 'var(--text-muted)' }}>Bật/tắt bảo trì toàn hệ thống, Web nhân viên, từng phân hệ — và hẹn giờ giao diện sự kiện cho cổng nhân viên</p>
              </div>

              <VpsPasswordCard />

              <div style={{ backgroundColor: 'var(--surface)', padding: '24px', borderRadius: 'var(--radius-md)', border: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: '20px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingBottom: '16px', borderBottom: '1px solid var(--border)' }}>
                  <div>
                    <div style={{ fontWeight: 800, fontSize: '14px', color: 'var(--text)' }}>Bảo trì toàn bộ hệ thống</div>
                    <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>Khóa toàn bộ truy cập API, chỉ tài khoản Admin được phép thao tác.</div>
                  </div>
                  <button
                    onClick={() => handleSaveMaintenance({ ...maintenance, system_maintenance: !maintenance.system_maintenance })}
                    disabled={adminActionBusy === 'maint'}
                    style={{
                      padding: '8px 16px',
                      borderRadius: 'var(--radius-full)',
                      fontWeight: 700,
                      fontSize: '12px',
                      border: 'none',
                      cursor: 'pointer',
                      backgroundColor: maintenance.system_maintenance ? 'var(--danger)' : 'var(--border)',
                      color: maintenance.system_maintenance ? '#FFF' : 'var(--text)',
                    }}
                  >
                    {adminActionBusy === 'maint' ? '⏳...' : (maintenance.system_maintenance ? 'ĐANG BẬT BẢO TRÌ' : 'TẮT (Bình Thường)')}
                  </button>
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingBottom: '16px', borderBottom: '1px solid var(--border)' }}>
                  <div>
                    <div style={{ fontWeight: 800, fontSize: '14px', color: 'var(--text)' }}>Bảo trì Cổng Web Nhân Viên (Employee Portal)</div>
                    <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>Tạm khóa cổng nhân viên để kiểm kê hoặc cập nhật ca làm.</div>
                  </div>
                  <button
                    onClick={() => handleSaveMaintenance({ ...maintenance, employee_web_maintenance: !maintenance.employee_web_maintenance })}
                    disabled={adminActionBusy === 'maint'}
                    style={{
                      padding: '8px 16px',
                      borderRadius: 'var(--radius-full)',
                      fontWeight: 700,
                      fontSize: '12px',
                      border: 'none',
                      cursor: 'pointer',
                      backgroundColor: maintenance.employee_web_maintenance ? 'var(--danger)' : 'var(--border)',
                      color: maintenance.employee_web_maintenance ? '#FFF' : 'var(--text)',
                    }}
                  >
                    {adminActionBusy === 'maint' ? '⏳...' : (maintenance.employee_web_maintenance ? 'ĐANG BẬT' : 'TẮT')}
                  </button>
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, marginBottom: '6px' }}>Thông điệp bảo trì hiển thị:</label>
                  <textarea
                    rows={3}
                    value={maintenance.maintenance_message || ''}
                    onChange={(e) => setMaintenance({ ...maintenance, maintenance_message: e.target.value })}
                    style={{ width: '100%', padding: '10px 12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)', fontSize: '13px' }}
                  />
                  <button
                    onClick={() => handleSaveMaintenance(maintenance)}
                    disabled={adminActionBusy === 'maint'}
                    style={{
                      marginTop: '10px',
                      padding: '8px 16px',
                      borderRadius: 'var(--radius-sm)',
                      backgroundColor: 'var(--brand)',
                      color: '#FFF',
                      fontWeight: 600,
                      fontSize: '12px',
                      border: 'none',
                      cursor: 'pointer',
                    }}
                  >
                    {adminActionBusy === 'maint' ? '⏳ Đang lưu...' : 'Cập Nhật Thông Điệp'}
                  </button>
                </div>

                {/* ======================================================= */}
                {/* BETA — QUẢN LÝ PHIẾU CẬP NHẬT CA LÀM CHO NHÂN VIÊN */}
                {/* ======================================================= */}
                <div style={{
                  borderTop: '1px solid var(--border)',
                  paddingTop: '20px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '12px',
                }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <div style={{ fontWeight: 800, fontSize: '15px', color: 'var(--text)' }}>🛠 Quản Lý Phiếu "Cập Nhật Ca"</div>
                      <span style={{ fontSize: '10px', fontWeight: 800, padding: '2px 8px', borderRadius: 'var(--radius-full)', backgroundColor: '#FDE68A', color: '#92400E', letterSpacing: '0.5px' }}>BETA</span>
                      {shiftReRegCfg && (
                        <span style={{
                          fontSize: '11px', fontWeight: 800, padding: '3px 10px', borderRadius: 'var(--radius-full)',
                          backgroundColor: shiftReRegCfg.enabled ? '#DCFCE7' : '#F1F5F9',
                          color: shiftReRegCfg.enabled ? '#166534' : 'var(--text-muted)',
                        }}>
                          {shiftReRegCfg.enabled ? '🟢 ĐANG MỞ' : '⚫ ĐANG ĐÓNG'}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={handleToggleShiftReReg}
                      disabled={shiftReRegBusy}
                      style={{
                        padding: '8px 16px',
                        borderRadius: 'var(--radius-full)',
                        fontWeight: 700,
                        fontSize: '12px',
                        border: 'none',
                        cursor: 'pointer',
                        backgroundColor: shiftReRegCfg?.enabled ? '#DC2626' : '#16A34A',
                        color: '#FFF',
                      }}
                    >
                      {shiftReRegBusy ? '⏳ Đang lưu...' : (shiftReRegCfg?.enabled ? '⚫ ĐÓNG PHIẾU' : '🟢 MỞ PHIẾU')}
                    </button>
                  </div>

                  <p style={{ fontSize: '12px', color: 'var(--text-2)', margin: 0, lineHeight: 1.55 }}>
                    Bật → Cổng nhân viên hiển thị chức năng <b>7. Cập Nhật Ca Làm</b> kèm đồng hồ đếm ngược.
                    Tắt → Chức năng <b>7. Cập Nhật Ca Làm</b> sẽ hoàn toàn ẩn khỏi cổng nhân viên (realtime).
                  </p>

                  <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center', marginTop: '4px' }}>
                    <div>
                      <label style={{ fontSize: '11px', fontWeight: 700, color: 'var(--text-2)', display: 'block', marginBottom: '4px' }}>TỪ NGÀY</label>
                      <input
                        type="date"
                        value={shiftReRegFrom}
                        onChange={(e) => setShiftReRegFrom(e.target.value)}
                        style={{ fontSize: '13px', padding: '6px 10px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)' }}
                      />
                    </div>
                    <div>
                      <label style={{ fontSize: '11px', fontWeight: 700, color: 'var(--text-2)', display: 'block', marginBottom: '4px' }}>ĐẾN NGÀY</label>
                      <input
                        type="date"
                        value={shiftReRegTo}
                        onChange={(e) => setShiftReRegTo(e.target.value)}
                        style={{ fontSize: '13px', padding: '6px 10px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)' }}
                      />
                    </div>
                    <div>
                      <label style={{ fontSize: '11px', fontWeight: 700, color: 'var(--text-2)', display: 'block', marginBottom: '4px' }}>GIỜ ĐÓNG</label>
                      <input
                        type="time"
                        value={shiftReRegClose}
                        onChange={(e) => setShiftReRegClose(e.target.value)}
                        style={{ fontSize: '13px', padding: '6px 10px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)' }}
                      />
                    </div>
                  </div>
                  {shiftReRegCfg?.updatedAt && (
                    <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                      Cập nhật lần cuối: {new Date(shiftReRegCfg.updatedAt).toLocaleString('vi-VN')}
                      {shiftReRegCfg.updatedBy ? ` • bởi ${String(shiftReRegCfg.updatedBy).slice(0, 18)}` : ''}
                    </div>
                  )}
                </div>

                {/* ======================================================= */}
                {/* GIAO DIỆN SỰ KIỆN CỔNG QUẢN TRỊ ADMIN */}
                {/* ======================================================= */}
                <div style={{
                  borderTop: '1px solid var(--border)',
                  paddingTop: '20px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '14px',
                }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px' }}>
                    <div>
                      <div style={{ fontWeight: 800, fontSize: '15px', color: 'var(--text)', display: 'flex', alignItems: 'center', gap: '8px' }}>
                        🎨 Giao diện sự kiện Cổng Quản Trị (Admin Portal Theme)
                        {adminThemeEnabled && <span style={{ fontSize: '15px' }}>{currentAdminThemeMeta.icon}</span>}
                      </div>
                      <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginTop: '3px', lineHeight: 1.5 }}>
                        Chọn chủ đề và Bật / Tắt chế độ giao diện sự kiện trên tài khoản Admin. Khi Admin bật lên, toàn bộ giao diện Cổng Quản Trị Hệ Thống (Dashboard, Nhân sự, Chi nhánh, Ca làm, Lịch làm việc...) sẽ lập tức được cập nhật trực tiếp theo chủ đề đã chọn mà không làm cản trở thao tác quản trị.
                      </div>
                    </div>
                    <span style={{
                      flexShrink: 0,
                      padding: '4px 12px',
                      borderRadius: 'var(--radius-full)',
                      fontSize: '11px',
                      fontWeight: 800,
                      backgroundColor: adminThemeEnabled ? 'var(--brand-soft, #FFF8F3)' : 'var(--border)',
                      color: adminThemeEnabled ? 'var(--brand)' : 'var(--text-muted)',
                      border: adminThemeEnabled ? '1px solid var(--brand)' : '1px solid transparent',
                    }}>
                      {adminThemeEnabled ? `${currentAdminThemeMeta.icon} ĐANG BẬT: ${currentAdminThemeMeta.name.toUpperCase()}` : '⚪ ĐANG TẮT (CHUẨN)'}
                    </span>
                  </div>

                  {/* Chọn sự kiện cho Cổng Admin */}
                  <div>
                    <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, marginBottom: '6px', color: 'var(--text)' }}>
                      Chọn sự kiện:
                    </label>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(155px, 1fr))', gap: '8px' }}>
                      {ADMIN_EVENT_THEMES.map((t) => {
                        const isSelected = adminThemeEvent === t.id;
                        return (
                          <button
                            key={t.id}
                            type="button"
                            onClick={() => void handleSelectAdminThemeEvent(t.id)}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: '7px',
                              padding: '9px 10px',
                              borderRadius: 'var(--radius-sm)',
                              border: isSelected ? '2px solid var(--brand)' : '1px solid var(--border)',
                              backgroundColor: isSelected ? 'var(--brand-soft, #FFF8F3)' : 'var(--surface)',
                              color: 'var(--text)',
                              fontSize: '12px',
                              fontWeight: isSelected ? 800 : 600,
                              cursor: 'pointer',
                              textAlign: 'left',
                              transition: 'all 0.15s ease',
                              boxShadow: isSelected ? '0 2px 8px rgba(0,0,0,0.06)' : 'none',
                            }}
                          >
                            <span style={{ fontSize: '18px', lineHeight: 1 }}>{t.icon}</span>
                            <span>{t.name}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Card chi tiết chủ đề đang chọn & Nút Bật/Tắt */}
                  <div style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: '12px',
                    padding: '14px 16px',
                    borderRadius: 'var(--radius-sm)',
                    backgroundColor: adminThemeEnabled ? 'var(--brand-soft, #FFF8F3)' : 'var(--bg)',
                    border: adminThemeEnabled ? '1.5px solid var(--border)' : '1px solid var(--border)',
                    boxShadow: adminThemeEnabled ? '0 3px 12px rgba(0,0,0,0.08)' : 'none',
                    transition: 'all 0.25s ease',
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                      <div style={{
                        width: '42px',
                        height: '42px',
                        borderRadius: '12px',
                        backgroundColor: adminThemeEnabled ? 'var(--brand)' : 'var(--border)',
                        color: '#FFF',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: '22px',
                        boxShadow: adminThemeEnabled ? '0 4px 10px rgba(0,0,0,0.18)' : 'none',
                      }}>
                        {adminThemeEnabled ? currentAdminThemeMeta.icon : '🎨'}
                      </div>
                      <div>
                        <div style={{ fontWeight: 800, fontSize: '13px', color: 'var(--text)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                          Chủ đề {currentAdminThemeMeta.name}
                          {adminThemeEnabled && <span style={{ fontSize: '11px', color: 'var(--brand)', fontWeight: 700 }}>• Đang hiển thị trực tiếp</span>}
                        </div>
                        <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '2px' }}>
                          {adminThemeEnabled
                            ? (currentAdminThemeMeta.desc || 'Đang áp dụng giao diện sự kiện sống động cho toàn bộ hệ thống quản trị.')
                            : 'Giao diện gốc: Nền hồng phấn tiêu chuẩn, bảng biểu sạch sẽ tối giản. Bấm nút bên phải để bật.'}
                        </div>
                      </div>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                      <button
                        type="button"
                        onClick={() => void handleToggleAdminTheme(!adminThemeEnabled)}
                        disabled={adminActionBusy === 'maint'}
                        style={{
                          padding: '10px 20px',
                          borderRadius: 'var(--radius-full)',
                          fontWeight: 800,
                          fontSize: '13px',
                          border: 'none',
                          cursor: adminActionBusy === 'maint' ? 'not-allowed' : 'pointer',
                          backgroundColor: 'var(--brand)',
                          color: '#FFFFFF',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '7px',
                          boxShadow: adminThemeEnabled ? '0 4px 12px rgba(0,0,0,0.25)' : '0 2px 8px rgba(0,0,0,0.12)',
                          transition: 'all 0.2s cubic-bezier(0.4, 0, 0.2, 1)',
                        }}
                      >
                        {adminActionBusy === 'maint' ? (
                          '⏳ Đang cập nhật...'
                        ) : adminThemeEnabled ? (
                          <>
                            <span>{currentAdminThemeMeta.icon} ĐANG BẬT</span>
                            <span style={{ fontSize: '11px', opacity: 0.85, fontWeight: 600 }}>(Nhấp để Tắt)</span>
                          </>
                        ) : (
                          <>
                            <span>✨ BẬT GIAO DIỆN {currentAdminThemeMeta.name.toUpperCase()}</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                </div>

                {/* Giao diện sự kiện theo lịch cho cổng nhân viên */}
                <div style={{ borderTop: '1px solid var(--border)', paddingTop: '18px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px' }}>
                    <div>
                      <div style={{ fontWeight: 800, fontSize: '14px', color: 'var(--text)' }}>🎨 Giao diện sự kiện cổng nhân viên</div>
                      <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginTop: '2px' }}>
                        Chọn chủ đề + hẹn giờ bắt đầu/kết thúc. Trong thời gian diễn ra, cổng NV luôn hiển thị đúng chủ đề Admin chọn — ưu tiên hơn lựa chọn lưu trên máy nhân viên.
                      </div>
                    </div>
                    <span style={{
                      flexShrink: 0,
                      padding: '4px 10px',
                      borderRadius: 'var(--radius-full)',
                      fontSize: '11px',
                      fontWeight: 800,
                      backgroundColor:
                        themeSchedulePhase === 'active' ? 'var(--success-soft)'
                          : themeSchedulePhase === 'expired' ? '#FEF3C7'
                            : 'var(--border)',
                      color:
                        themeSchedulePhase === 'active' ? 'var(--success)'
                          : themeSchedulePhase === 'expired' ? '#B45309'
                            : 'var(--text-muted)',
                    }}>
                      {themeSchedulePhase === 'active' ? 'ĐANG ÁP DỤNG'
                        : themeSchedulePhase === 'upcoming' ? 'SẮP DIỄN RA'
                          : themeSchedulePhase === 'expired' ? 'ĐÃ HẾT'
                            : 'ĐANG TẮT'}
                    </span>
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, marginBottom: '6px' }}>Chọn sự kiện:</label>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(155px, 1fr))', gap: '8px' }}>
                      {ADMIN_EVENT_THEMES.map((t) => {
                        const isSelected = themeEvent === t.id;
                        return (
                          <button
                            key={t.id}
                            type="button"
                            onClick={() => setThemeEvent(t.id)}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: '7px',
                              padding: '9px 10px',
                              borderRadius: 'var(--radius-sm)',
                              border: isSelected ? '2px solid var(--brand)' : '1px solid var(--border)',
                              backgroundColor: isSelected ? 'var(--brand-soft, #FDF2F8)' : 'var(--surface)',
                              color: 'var(--text)',
                              fontSize: '12px',
                              fontWeight: isSelected ? 800 : 600,
                              cursor: 'pointer',
                              textAlign: 'left',
                            }}
                          >
                            <span style={{ fontSize: '18px', lineHeight: 1 }}>{t.icon}</span>
                            <span>{t.name}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: 700, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={themeScheduleEnabled}
                      onChange={(e) => {
                        const on = e.target.checked;
                        setThemeScheduleEnabled(on);
                        if (on && !themeStartInput) {
                          setThemeStartInput(toLocalDatetimeInput(new Date(Date.now() + 5 * 60_000).toISOString()));
                        }
                        if (on && !themeEndInput) {
                          setThemeEndInput(toLocalDatetimeInput(new Date(Date.now() + 7 * 86400_000).toISOString()));
                        }
                      }}
                      style={{ width: '16px', height: '16px', accentColor: 'var(--brand)' }}
                    />
                    Bật hẹn giờ cập nhật giao diện theo sự kiện
                  </label>

                  <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: '12px' }}>
                    <div>
                      <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, marginBottom: '4px' }}>Ngày &amp; giờ bắt đầu sự kiện:</label>
                      <input
                        type="datetime-local"
                        value={themeStartInput}
                        min={toLocalDatetimeInput(new Date().toISOString())}
                        onChange={(e) => setThemeStartInput(e.target.value)}
                        disabled={!themeScheduleEnabled}
                        style={{ width: '100%', padding: '9px 10px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)', fontSize: '13px', opacity: themeScheduleEnabled ? 1 : 0.6 }}
                      />
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, marginBottom: '4px' }}>Ngày &amp; giờ kết thúc sự kiện:</label>
                      <input
                        type="datetime-local"
                        value={themeEndInput}
                        min={themeStartInput || toLocalDatetimeInput(new Date().toISOString())}
                        onChange={(e) => setThemeEndInput(e.target.value)}
                        disabled={!themeScheduleEnabled}
                        style={{ width: '100%', padding: '9px 10px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)', fontSize: '13px', opacity: themeScheduleEnabled ? 1 : 0.6 }}
                      />
                    </div>
                  </div>

                  <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
                    {themeSchedulePhase === 'active' && Number.isFinite(themeScheduleEndMs)
                      ? <>✅ Đang áp dụng <b style={{ color: 'var(--brand)' }}>{ADMIN_EVENT_THEMES.find((t) => t.id === maintenance?.theme_event)?.name || selectedAdminTheme.name}</b> — tự trả giao diện mặc định sau <b style={{ color: 'var(--brand)' }}>{formatCountdownVi(themeScheduleEndMs - maintNow)}</b></>
                      : themeSchedulePhase === 'upcoming' && Number.isFinite(themeScheduleStartMs)
                        ? <>⏳ Giao diện sự kiện sẽ tự bật sau <b style={{ color: 'var(--brand)' }}>{formatCountdownVi(themeScheduleStartMs - maintNow)}</b> — trước đó cổng NV dùng giao diện mặc định.</>
                        : themeSchedulePhase === 'expired'
                          ? <>⚠️ Sự kiện đã kết thúc — cổng NV đã tự trả về giao diện mặc định.</>
                          : <>Lịch sự kiện đang tắt — cổng NV dùng giao diện mặc định hoặc lựa chọn của nhân viên.</>}
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                    <button
                      onClick={() => { void handleSaveThemeSchedule(themeScheduleEnabled); }}
                      disabled={adminActionBusy === 'maint'}
                      style={{
                        padding: '8px 16px',
                        borderRadius: 'var(--radius-sm)',
                        backgroundColor: 'var(--brand)',
                        color: '#FFF',
                        fontWeight: 700,
                        fontSize: '12px',
                        border: 'none',
                        cursor: adminActionBusy === 'maint' ? 'not-allowed' : 'pointer',
                        opacity: adminActionBusy === 'maint' ? 0.6 : 1,
                      }}
                    >
                      {adminActionBusy === 'maint' ? '⏳ Đang lưu...' : 'Lưu Lịch Sự Kiện'}
                    </button>
                    <button
                      onClick={() => { setThemeScheduleEnabled(false); void handleSaveThemeSchedule(false); }}
                      disabled={adminActionBusy === 'maint' || !maintenance?.theme_schedule_enabled}
                      style={{
                        padding: '8px 16px',
                        borderRadius: 'var(--radius-sm)',
                        backgroundColor: 'transparent',
                        color: 'var(--danger)',
                        fontWeight: 700,
                        fontSize: '12px',
                        border: '1px solid var(--danger)',
                        cursor: adminActionBusy === 'maint' || !maintenance?.theme_schedule_enabled ? 'not-allowed' : 'pointer',
                        opacity: adminActionBusy === 'maint' || !maintenance?.theme_schedule_enabled ? 0.5 : 1,
                      }}
                    >
                      Tắt Lịch Sự Kiện
                    </button>
                    <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
                      Đang chọn: <b style={{ color: 'var(--text)' }}>{selectedAdminTheme.icon} {selectedAdminTheme.name}</b>
                    </span>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ========================================================= */}
          {/* MODULE 10: AUDIT LOG */}
          {/* ========================================================= */}
          {activeTab === 'audit' && (
            <div id="sec-audit" style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
              <SecNav items={[['sec-audit', 'Audit log']]} />
              <div>
                <h1 style={{ fontSize: '20px', fontWeight: 800, color: 'var(--text)' }}>Nhật Ký Hệ Thống Bất Biến (Audit Trail)</h1>
                <p style={{ fontSize: '13px', color: 'var(--text-muted)' }}>Ghi lại toàn bộ hành động: Actor ID, Hành động, Đối tượng, Thời gian và JSON Before/After</p>
              </div>

              <div style={{ backgroundColor: 'var(--surface)', borderRadius: 'var(--radius-md)', border: '1px solid var(--border)', overflow: 'hidden' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
                  <thead>
                    <tr style={{ backgroundColor: 'var(--bg)', textAlign: 'left', color: 'var(--text-muted)', fontSize: '11px', textTransform: 'uppercase' }}>
                      <th style={{ padding: '12px 20px' }}>Thời Gian</th>
                      <th style={{ padding: '12px 20px' }}>Người Thực Hiện</th>
                      <th style={{ padding: '12px 20px' }}>Hành Động (Action)</th>
                      <th style={{ padding: '12px 20px' }}>Loại & ID Đối Tượng</th>
                      <th style={{ padding: '12px 20px' }}>Chi Tiết Payload</th>
                    </tr>
                  </thead>
                  <tbody>
                    {auditLogs.map((log: any, idx: number) => (
                      <tr key={idx} style={{ borderBottom: '1px solid var(--border)' }}>
                        <td style={{ padding: '14px 20px', fontSize: '11px', color: 'var(--text-muted)' }}>
                          {new Date(log.timestamp).toLocaleString('vi-VN')}
                        </td>
                        <td style={{ padding: '14px 20px', fontWeight: 700 }}>{log.actor_id}</td>
                        <td style={{ padding: '14px 20px', fontWeight: 700, color: 'var(--brand)' }}>{log.action}</td>
                        <td style={{ padding: '14px 20px', fontSize: '12px' }}>
                          {log.target_type}: {log.target_id}
                        </td>
                        <td style={{ padding: '14px 20px', fontSize: '11px', fontFamily: 'monospace', maxWidth: '300px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {log.payload_after ? JSON.stringify(log.payload_after) : '-'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ========================================================= */}
          {/* MODULE 11: BACKUP & RECOVERY */}
          {/* ========================================================= */}
          {activeTab === 'backup' && (
            <div id="sec-backup" style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <h1 style={{ fontSize: '20px', fontWeight: 800, color: 'var(--text)' }}>Sao Lưu & Phục Hồi Dữ Liệu (Backup & Recovery)</h1>
                  <p style={{ fontSize: '13px', color: 'var(--text-muted)' }}>Snapshot toàn bộ 23 tabs Google Sheets + receipts Google Drive, kiểm tra tính toàn vẹn</p>
                </div>
                <button
                  onClick={handleCreateSnapshot}
                  disabled={adminActionBusy === 'snapshot'}
                  style={{
                    padding: '8px 16px',
                    borderRadius: 'var(--radius-sm)',
                    backgroundColor: 'var(--brand)',
                    color: '#FFF',
                    fontWeight: 600,
                    fontSize: '13px',
                    border: 'none',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                  }}
                >
                  <DownloadCloud size={16} /> {adminActionBusy === 'snapshot' ? '⏳ Đang tạo...' : 'Tạo Bản Sao Lưu Mới Ngay'}
                </button>
              </div>

              <div style={{ backgroundColor: 'var(--surface)', borderRadius: 'var(--radius-md)', border: '1px solid var(--border)', overflow: 'hidden' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
                  <thead>
                    <tr style={{ backgroundColor: 'var(--bg)', textAlign: 'left', color: 'var(--text-muted)', fontSize: '11px', textTransform: 'uppercase' }}>
                      <th style={{ padding: '12px 20px' }}>Snapshot ID</th>
                      <th style={{ padding: '12px 20px' }}>Tên Bản Sao Lưu</th>
                      <th style={{ padding: '12px 20px' }}>Số Tabs</th>
                      <th style={{ padding: '12px 20px' }}>Dung Lượng</th>
                      <th style={{ padding: '12px 20px' }}>Thời Gian Tạo</th>
                      <th style={{ padding: '12px 20px' }}>Trạng Thái</th>
                      <th style={{ padding: '12px 20px' }}>Thao Tác</th>
                    </tr>
                  </thead>
                  <tbody>
                    {backupSnapshots.map((snap: any) => (
                      <tr key={snap.snapshot_id} style={{ borderBottom: '1px solid var(--border)' }}>
                        <td style={{ padding: '14px 20px', fontWeight: 700, color: 'var(--brand)' }}>{snap.snapshot_id}</td>
                        <td style={{ padding: '14px 20px', fontWeight: 600 }}>{snap.name}</td>
                        <td style={{ padding: '14px 20px' }}>{snap.file_count} Tabs</td>
                        <td style={{ padding: '14px 20px' }}>{snap.size_mb} MB</td>
                        <td style={{ padding: '14px 20px', fontSize: '11px', color: 'var(--text-muted)' }}>
                          {new Date(snap.created_at).toLocaleString('vi-VN')}
                        </td>
                        <td style={{ padding: '14px 20px' }}>
                          <span style={{
                            padding: '4px 8px',
                            borderRadius: 'var(--radius-full)',
                            fontSize: '11px',
                            fontWeight: 700,
                            backgroundColor: 'var(--success-soft)',
                            color: 'var(--success)',
                          }}>
                            {snap.status} (Verified)
                          </span>
                        </td>
                        <td style={{ padding: '14px 20px' }}>
                          <button
                            onClick={() => handleTestRecovery(snap.snapshot_id)}
                            disabled={adminActionBusy === `recovery-${snap.snapshot_id}`}
                            style={{
                              padding: '6px 12px',
                              borderRadius: 'var(--radius-sm)',
                              backgroundColor: 'transparent',
                              border: '1px solid var(--brand)',
                              color: 'var(--brand)',
                              fontWeight: 600,
                              fontSize: '12px',
                              cursor: 'pointer',
                            }}
                          >
                            {adminActionBusy === `recovery-${snap.snapshot_id}` ? '⏳...' : 'Test Recovery'}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}



          {/* ĐỔI MẬT KHẨU TÀI KHOẢN NỘI BỘ (GIÁM ĐỐC / IT) */}
          {activeTab === 'change-password' && <ChangePasswordView />}

          {/* GIÁM ĐỐC KÝ PHIẾU LƯƠNG (trước Quản lý chi nhánh) */}
          {activeTab === 'director-payroll' && <DirectorPayrollView currentUser={currentUser} />}

          {/* QUY TRÌNH YÊU CẦU CÔNG VIỆC NỘI BỘ (GĐ - KT - HR - IT) */}
          {activeTab === 'internal-workflow' && <InternalWorkflowView currentUser={currentUser} />}
          {/* bank-changes & office-approvals render qua FinanceModule nhưng KHÔNG kèm
              khung Cổng Kế toán khi tài khoản không phải FINANCE. */}

          {/* QUY CHẾ CÔNG TY THEO ĐỐI TƯỢNG (từng NV / từng chi nhánh / tất cả) */}
          {activeTab === 'company-policies' && <CompanyPolicyView currentUser={currentUser} />}

          {/* VẬN CHUYỂN SỮA — LIVE MAP GPS + PHIẾU SẠC DUYỆT 2 CẤP + LƯƠNG TÀI XẾ (BETA) */}
          {activeTab === 'ev-transport' && (
            <MilkRouteAdminView
              currentUser={currentUser}
              allEmployees={allEmployees}
              showToast={stableShowToast}
            />
          )}

          {/* AI GIÁM SÁT SỰ CỐ QUA TELEGRAM + DUYỆT TẠO PR (ADMIN/DIRECTOR/IT) */}
          {activeTab === 'support-incidents' && <SupportIncidentsView currentUser={currentUser} />}

          {/* DEDICATED VIEWS FOR HR (15 TABS), STORE (10 TABS), FINANCE (12 TABS), MARKETING (9 TABS) */}
          <RoleViewsErrorBoundary tab={activeTab} key={activeTab}>
          <RoleViews
            activeTab={activeTab}
            currentUser={currentUser}
            allEmployees={allEmployees}
            candidates={candidates}
            shifts={shifts}
            leaves={leaves}
            swaps={swaps}
            payrollRuns={payrollRuns}
            branches={branches}
            salaryConfigs={salaryConfigs}
            systemNotifications={systemNotifications}
            showToast={(msg) => {
              setSuccessMsg(msg);
              setTimeout(() => setSuccessMsg(null), 3000);
            }}
            openNewEmpModal={() => setShowNewEmpModal(true)}
            openBroadcastModal={openBroadcastModal}
            onSyncSheets={handleForcePull}
            onPushSheets={handleForceSync}
            onRefreshData={() => loadAllData(currentUser)}
            onNavigateTab={(id: string) => setActiveTab(id)}
          />
          </RoleViewsErrorBoundary>

        </div>
      </main>

      {/* MODAL: TẠO TÀI KHOẢN NỘI BỘ MỚI */}
      {showNewAdminModal && (
        <div style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 100 }}>
          <div style={{ backgroundColor: 'var(--surface)', padding: '24px', borderRadius: 'var(--radius-md)', width: '420px', boxShadow: 'var(--shadow-modal)' }}>
            <h2 style={{ fontSize: '16px', fontWeight: 800, marginBottom: '16px' }}>Tạo Tài Khoản Nội Bộ Mới</h2>
            <form onSubmit={handleCreateInternalAccount} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px' }}>Tên đăng nhập:</label>
                <input
                  required
                  type="text"
                  value={newAdminForm.username}
                  onChange={(e) => setNewAdminForm({ ...newAdminForm, username: e.target.value })}
                  style={{ width: '100%', padding: '8px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)' }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px' }}>Họ và tên:</label>
                <input
                  required
                  type="text"
                  value={newAdminForm.full_name}
                  onChange={(e) => setNewAdminForm({ ...newAdminForm, full_name: e.target.value })}
                  style={{ width: '100%', padding: '8px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)' }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px' }}>Vai trò (Role):</label>
                <select
                  value={newAdminForm.role}
                  onChange={(e) => setNewAdminForm({ ...newAdminForm, role: e.target.value })}
                  style={{ width: '100%', padding: '8px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)' }}
                >
                  <option value="HR">HR (Nhân Sự)</option>
                  <option value="STORE">STORE (Cửa Hàng Trưởng)</option>
                  <option value="FINANCE">FINANCE (Kế Toán Lương)</option>
                  <option value="MARKETING">MARKETING (Truyền Thông)</option>
                  <option value="ADMIN">ADMIN (Quản Trị Viên)</option>
                </select>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px' }}>Phạm vi chi nhánh:</label>
                <select
                  value={newAdminForm.branch_scope}
                  onChange={(e) => setNewAdminForm({ ...newAdminForm, branch_scope: e.target.value })}
                  style={{ width: '100%', padding: '8px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)' }}
                >
                  <option value="*">Toàn Hệ Thống (*)</option>
                  <option value="CN130">CN1: 130 Vạn Kiếp (Bình Thạnh)</option>
                  <option value="CN261">CN2: 261 Tô Hiến Thành (Q.10)</option>
                  <option value="CN120">CN3: 120 Hoàng Diệu 2 (Thủ Đức)</option>
                  <option value="CN111">CN4: 111 Tôn Đản (Q.4)</option>
                  <option value="XUONG_SX">Xưởng Sản Xuất (Củ Chi)</option>
                  <option value="VAN_PHONG">Văn Phòng: 10 Đặng Thai Mai (Phú Nhuận)</option>
                </select>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px' }}>Mật khẩu khởi tạo:</label>
                <input
                  required
                  type="password"
                  value={newAdminForm.password}
                  onChange={(e) => setNewAdminForm({ ...newAdminForm, password: e.target.value })}
                  style={{ width: '100%', padding: '8px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)' }}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '12px' }}>
                <button
                  type="button"
                  onClick={() => setShowNewAdminModal(false)}
                  style={{ padding: '8px 14px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)', background: 'transparent', cursor: 'pointer' }}
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  style={{ padding: '8px 14px', borderRadius: 'var(--radius-sm)', backgroundColor: 'var(--brand)', color: '#FFF', border: 'none', cursor: 'pointer', fontWeight: 600 }}
                >
                  Tạo Tài Khoản
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: PHÁT THANH THÔNG BÁO */}
      {showBroadcastModal && (
        <div style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 100 }}>
          <div style={{ backgroundColor: 'var(--surface)', padding: '24px', borderRadius: 'var(--radius-md)', width: '460px', boxShadow: 'var(--shadow-modal)' }}>
            <h2 style={{ fontSize: '16px', fontWeight: 800, marginBottom: '16px' }}>Phát Thanh Thông Báo Toàn Hệ Thống</h2>
            <form onSubmit={handleSendBroadcast} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px' }}>Tiêu đề thông báo:</label>
                <input
                  required
                  type="text"
                  placeholder="Ví dụ: Cập nhật lịch làm việc dịp lễ..."
                  value={broadcastForm.title}
                  onChange={(e) => setBroadcastForm({ ...broadcastForm, title: e.target.value })}
                  style={{ width: '100%', padding: '8px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)' }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px' }}>Mức độ khẩn cấp (Severity):</label>
                <select
                  value={broadcastForm.severity}
                  onChange={(e) => setBroadcastForm({ ...broadcastForm, severity: e.target.value })}
                  style={{ width: '100%', padding: '8px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)' }}
                >
                  <option value="SYSTEM">Thông Báo Hệ Thống (System)</option>
                  <option value="URGENT">Khẩn Cấp (Urgent)</option>
                  <option value="SUCCESS">Tin Vui (Success)</option>
                </select>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px' }}>Đối tượng nhận:</label>
                <select
                  value={broadcastForm.recipientIds}
                  onChange={(e) => setBroadcastForm({ ...broadcastForm, recipientIds: e.target.value })}
                  style={{ width: '100%', padding: '8px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)' }}
                >
                  <option value="ALL">Tất cả nhân sự (Toàn hệ thống)</option>
                  <option value="CN130">Nhân sự CN1: 130 Vạn Kiếp (Bình Thạnh)</option>
                  <option value="CN261">Nhân sự CN2: 261 Tô Hiến Thành (Q.10)</option>
                  <option value="CN120">Nhân sự CN3: 120 Hoàng Diệu 2 (Thủ Đức)</option>
                  <option value="CN111">Nhân sự CN4: 111 Tôn Đản (Q.4)</option>
                  <option value="XUONG_SX">Nhân sự Xưởng Sản Xuất (Củ Chi)</option>
                  <option value="VAN_PHONG">Nhân sự Văn Phòng: 10 Đặng Thai Mai (Phú Nhuận)</option>
                </select>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px' }}>Nội dung tóm tắt:</label>
                <textarea
                  required
                  rows={3}
                  value={broadcastForm.summary}
                  onChange={(e) => setBroadcastForm({ ...broadcastForm, summary: e.target.value })}
                  style={{ width: '100%', padding: '8px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)' }}
                />
              </div>

              {/* SaydiVoice: tự tạo giọng đọc MP3 kèm thông báo để nhân viên nghe lại trong Hộp thư. */}
              <div style={{ border: '1px dashed var(--border)', borderRadius: 'var(--radius-sm)', padding: '10px 12px', backgroundColor: '#FCFBF9' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', fontWeight: 700, cursor: saydiVoiceConfig.enabled ? 'pointer' : 'not-allowed' }}>
                    <input
                      type="checkbox"
                      checked={saydiVoiceConfig.enabled && broadcastVoiceEnabled}
                      disabled={!saydiVoiceConfig.enabled || saydiVoiceLoading}
                      onChange={(e) => setBroadcastVoiceEnabled(e.target.checked)}
                    />
                    Kèm giọng đọc SaydiVoice (MP3)
                  </label>
                  {!saydiVoiceConfig.enabled && (
                    <span style={{ fontSize: '11px', color: '#B45309', fontWeight: 700 }}>
                      {saydiVoiceLoading ? 'Đang kiểm tra cấu hình...' : 'Chưa cấu hình SAYDI_API_KEY'}
                    </span>
                  )}
                </div>

                {saydiVoiceConfig.enabled && (
                  <>
                    {saydiVoiceConfig.message && (
                      <div style={{ fontSize: '11px', color: '#B45309', marginTop: '6px' }}>{saydiVoiceConfig.message}</div>
                    )}
                    <div style={{ display: 'flex', gap: '8px', marginTop: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                      <select
                        value={broadcastVoiceId}
                        onChange={(e) => setBroadcastVoiceId(e.target.value)}
                        disabled={!broadcastVoiceEnabled || saydiVoiceLoading}
                        style={{ flex: '1 1 160px', padding: '7px 8px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)', fontSize: '12px' }}
                      >
                        {saydiVoiceConfig.voices.length === 0 && (
                          <option value={saydiVoiceConfig.defaultVoiceId}>{saydiVoiceConfig.defaultVoiceId}</option>
                        )}
                        {saydiVoiceConfig.voices.map((v: any) => (
                          <option key={v.voice_id} value={v.voice_id}>
                            {v.display_name || v.voice_id}{v.gender ? ` · ${v.gender}` : ''}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={handlePreviewAnnouncementVoice}
                        disabled={!broadcastVoiceEnabled || voicePreviewBusy}
                        style={{ padding: '7px 12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--brand)', background: 'transparent', color: 'var(--brand)', cursor: voicePreviewBusy ? 'wait' : 'pointer', fontWeight: 700, fontSize: '12px', opacity: voicePreviewBusy ? 0.6 : 1 }}
                      >
                        {voicePreviewBusy ? 'Đang tạo...' : '▶ Nghe thử'}
                      </button>
                    </div>
                    <label style={{ display: 'block', fontSize: '11px', fontWeight: 600, margin: '8px 0 4px' }}>
                      Nội dung đọc (bỏ trống = đọc Tiêu đề + Tóm tắt):
                    </label>
                    <textarea
                      rows={2}
                      maxLength={4096}
                      placeholder="Ví dụ: Kính mời toàn thể nhân sự tham dự họp lúc 9 giờ sáng ngày mai..."
                      value={broadcastVoiceText}
                      onChange={(e) => setBroadcastVoiceText(e.target.value)}
                      disabled={!broadcastVoiceEnabled}
                      style={{ width: '100%', padding: '8px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)', fontSize: '12px' }}
                    />
                    <div style={{ fontSize: '10px', color: 'var(--text-muted)', marginTop: '2px' }}>{broadcastVoiceText.length}/4096 ký tự</div>
                  </>
                )}
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '12px' }}>
                <button
                  type="button"
                  onClick={() => setShowBroadcastModal(false)}
                  style={{ padding: '8px 14px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)', background: 'transparent', cursor: 'pointer' }}
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  style={{ padding: '8px 14px', borderRadius: 'var(--radius-sm)', backgroundColor: 'var(--brand)', color: '#FFF', border: 'none', cursor: 'pointer', fontWeight: 600 }}
                >
                  Gửi Thông Báo
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: THÊM HỒ SƠ NHÂN VIÊN MỚI (RÀNG BUỘC UBM_NV0000 RANDOM 0000-9999) */}
      {/* MODAL: THÊM HỒ SƠ NHÂN VIÊN MỚI — đầy đủ thông tin: Cá nhân · Công việc · Ngân hàng · Lương */}
      {showNewEmpModal && (
        <div style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 100 }}>
          <div style={{ backgroundColor: 'var(--surface)', padding: '20px 24px', borderRadius: 'var(--radius-md)', width: '780px', maxWidth: '96vw', maxHeight: '92vh', overflowY: 'auto', boxShadow: 'var(--shadow-modal)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
              <div>
                <h2 style={{ fontSize: '17px', fontWeight: 800, color: 'var(--text)', margin: 0 }}>Thêm Hồ Sơ Nhân Viên Mới</h2>
                <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginTop: '2px' }}>Đủ thông tin 1 nhân viên mới — hệ thống quản lý nhân sự Ụm Bò Milk HR V5.1</div>
              </div>
              <button
                onClick={() => setShowNewEmpModal(false)}
                style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: 'var(--text-muted)', display: 'flex', alignItems: 'center' }}
              >
                <X size={20} />
              </button>
            </div>

            <form onSubmit={handleCreateEmployee} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              {/* ===== NHÓM 1: THÔNG TIN CÁ NHÂN ===== */}
              <div style={{ fontSize: '11px', fontWeight: 800, color: 'var(--brand)', textTransform: 'uppercase', letterSpacing: '0.5px', borderBottom: '2px solid var(--brand-soft)', paddingBottom: '6px' }}>👤 Thông tin cá nhân</div>

              {/* MÃ NV */}
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                  <label style={{ fontSize: '12px', fontWeight: 700, color: 'var(--text)' }}>
                    Mã Nhân Viên (Bắt buộc format UBM_NV0000):
                  </label>
                  <button
                    type="button"
                    onClick={() => setNewEmpForm({ ...newEmpForm, employeeCode: generateRandomEmployeeCode() })}
                    style={{
                      fontSize: '11px',
                      fontWeight: 700,
                      color: 'var(--brand)',
                      background: 'var(--brand-soft)',
                      border: 'none',
                      padding: '3px 8px',
                      borderRadius: '4px',
                      cursor: 'pointer',
                    }}
                  >
                    🎲 Tạo MÃ Random
                  </button>
                </div>
                <input
                  required
                  type="text"
                  pattern="^UBM_NV\d{4}$"
                  title="Mã nhân viên phải có định dạng UBM_NV0000 (random từ 0000 đến 9999)"
                  value={newEmpForm.employeeCode}
                  onChange={(e) => setNewEmpForm({ ...newEmpForm, employeeCode: e.target.value.trim().toUpperCase() })}
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    borderRadius: 'var(--radius-sm)',
                    border: '1.5px solid var(--brand)',
                    fontFamily: 'monospace',
                    fontWeight: 700,
                    fontSize: '14px',
                    color: 'var(--brand)',
                    backgroundColor: 'var(--brand-soft)',
                  }}
                />
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                {/* HỌ VÀ TÊN */}
                <div style={{ gridColumn: '1 / -1' }}>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, marginBottom: '4px' }}>Họ Và Tên *:</label>
                  <input
                    required
                    type="text"
                    placeholder="Ví dụ: Nguyễn Văn Hoàng"
                    value={newEmpForm.fullName}
                    onChange={(e) => setNewEmpForm({ ...newEmpForm, fullName: e.target.value })}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)', fontSize: '13px' }}
                  />
                </div>

                {/* SĐT */}
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, marginBottom: '4px' }}>Số Điện Thoại *:</label>
                  <input
                    required
                    type="text"
                    placeholder="Ví dụ: 0901234567"
                    value={newEmpForm.phone}
                    onChange={(e) => setNewEmpForm({ ...newEmpForm, phone: e.target.value })}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)', fontSize: '13px' }}
                  />
                </div>

                {/* GIỚI TÍNH */}
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, marginBottom: '4px' }}>Giới Tính:</label>
                  <select
                    value={newEmpForm.gender}
                    onChange={(e) => setNewEmpForm({ ...newEmpForm, gender: e.target.value })}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)', fontSize: '13px' }}
                  >
                    <option value="NAM">Nam</option>
                    <option value="NU">Nữ</option>
                    <option value="KHAC">Khác</option>
                  </select>
                </div>

                {/* NGÀY SINH */}
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, marginBottom: '4px' }}>Ngày Sinh:</label>
                  <input
                    type="date"
                    value={newEmpForm.birthDate}
                    onChange={(e) => setNewEmpForm({ ...newEmpForm, birthDate: e.target.value })}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)', fontSize: '13px' }}
                  />
                </div>

                {/* CCCD */}
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, marginBottom: '4px' }}>CCCD / CMND:</label>
                  <input
                    type="text"
                    placeholder="Ví dụ: 079123456789"
                    value={newEmpForm.idCardNumber}
                    onChange={(e) => setNewEmpForm({ ...newEmpForm, idCardNumber: e.target.value })}
                    maxLength={20}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)', fontSize: '13px' }}
                  />
                </div>

                {/* EMAIL */}
                <div style={{ gridColumn: '1 / -1' }}>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, marginBottom: '4px' }}>Email:</label>
                  <input
                    type="email"
                    placeholder="Ví dụ: hoang.nguyen@umbomilk.vn"
                    value={newEmpForm.email}
                    onChange={(e) => setNewEmpForm({ ...newEmpForm, email: e.target.value })}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)', fontSize: '13px' }}
                  />
                </div>
              </div>

              {/* ===== NHÓM 2: CÔNG VIỆC — KHỐI / CHI NHÁNH / GIAI ĐOẠN ===== */}
              <div style={{ fontSize: '11px', fontWeight: 800, color: 'var(--brand)', textTransform: 'uppercase', letterSpacing: '0.5px', borderBottom: '2px solid var(--brand-soft)', paddingBottom: '6px', marginTop: '4px' }}>🏢 Công việc — Khối · Chi nhánh · Giai đoạn</div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                {/* KHỐI / NHÓM */}
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, marginBottom: '4px' }}>Khối / Nhóm Nhân Sự *:</label>
                  <select
                    value={newEmpForm.group}
                    onChange={(e) => {
                      const g = e.target.value as any;
                      let b = newEmpForm.branchId;
                      if (g === 'VAN_PHONG' || g === 'SALE') b = 'VAN_PHONG';
                      else if (g === 'XUONG') b = 'XUONG_SX';
                      else if (b === 'VAN_PHONG' || b === 'XUONG_SX') b = 'CN130';
                      // Đồng bộ giai đoạn với hình thức lương của khối:
                      //  - Văn phòng: chính thức luôn hưởng lương cơ bản theo tháng.
                      //  - Cửa hàng: chính thức luôn hưởng lương ca (25.500 đ/h).
                      let st = newEmpForm.employmentStatus;
                      if (g === 'VAN_PHONG' && st === 'OFFICIAL') st = 'OFFICIAL_MONTHLY';
                      if (g === 'STORE' && st === 'OFFICIAL_MONTHLY') st = 'OFFICIAL';
                      setNewEmpForm({ ...newEmpForm, group: g, branchId: b, employmentStatus: st });
                    }}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)', fontSize: '13px' }}
                  >
                    <option value="STORE">Khối Cửa Hàng (Store)</option>
                    <option value="XUONG">Khối Xưởng Sản Xuất</option>
                    <option value="VAN_PHONG">Khối Văn Phòng</option>
                    <option value="SALE">Khối Sales / Marketing</option>
                  </select>
                </div>

                {/* CHI NHÁNH */}
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, marginBottom: '4px' }}>Chi Nhánh Làm Việc:</label>
                  {newEmpForm.group === 'VAN_PHONG' || newEmpForm.group === 'SALE' ? (
                    <input
                      readOnly
                      value="Trụ sở chính (Văn Phòng & Sales)"
                      style={{ width: '100%', padding: '8px 12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)', backgroundColor: '#EDE9FE', color: '#6D28D9', fontWeight: 700, fontSize: '13px' }}
                    />
                  ) : newEmpForm.group === 'XUONG' ? (
                    <input
                      readOnly
                      value="Củ Chi (Xưởng Sản Xuất)"
                      style={{ width: '100%', padding: '8px 12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)', backgroundColor: '#FEF3C7', color: '#B45309', fontWeight: 700, fontSize: '13px' }}
                    />
                  ) : (
                    <select
                      value={newEmpForm.branchId}
                      onChange={(e) => setNewEmpForm({ ...newEmpForm, branchId: e.target.value })}
                      style={{ width: '100%', padding: '8px 12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)', fontSize: '13px' }}
                    >
                      <option value="CN130">CN1: 130 Vạn Kiếp (Bình Thạnh)</option>
                      <option value="CN261">CN2: 261 Tô Hiến Thành (Q.10)</option>
                      <option value="CN120">CN3: 120 Hoàng Diệu 2 (Thủ Đức)</option>
                      <option value="CN111">CN4: 111 Tôn Đản (Q.4)</option>
                    </select>
                  )}
                </div>

                {/* GIAI ĐOẠN */}
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, marginBottom: '4px' }}>Giai Đoạn Nhân Sự:</label>
                  <select
                    value={newEmpForm.employmentStatus}
                    onChange={(e) => setNewEmpForm({ ...newEmpForm, employmentStatus: e.target.value as any })}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)', fontSize: '13px' }}
                  >
                    <option value="PRE_ONBOARDING">Nhân viên mới (PIN khởi tạo tự động)</option>
                    <option value="PROBATION">Thử việc (Lương 21.000 đ/h)</option>
                    {/* Văn phòng hưởng lương tháng nên chỉ có lựa chọn "Lương cơ bản". */}
                    {newEmpForm.group !== 'VAN_PHONG' && (
                      <option value="OFFICIAL">Chính thức (Lương 25.500 đ/h)</option>
                    )}
                    {/* Cửa hàng bắt buộc lương ca; Văn phòng/Sale/Xưởng chọn được lương tháng. */}
                    {newEmpForm.group !== 'STORE' && (
                      <option value="OFFICIAL_MONTHLY">Chính thức (Lương cơ bản)</option>
                    )}
                  </select>
                  {newEmpForm.employmentStatus === 'OFFICIAL_MONTHLY' && (
                    <div style={{ fontSize: '11px', color: '#1D4ED8', marginTop: '3px', fontWeight: 600 }}>
                      Lương theo tháng = Lương cơ bản + Phụ cấp (Kế toán cấu hình tại tab “Cấu hình Lương CB &amp; Phụ cấp”).
                    </div>
                  )}
                </div>

                {/* NGÀY VÀO LÀM */}
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, marginBottom: '4px' }}>Ngày Vào Làm:</label>
                  <input
                    type="date"
                    value={newEmpForm.startDate}
                    onChange={(e) => setNewEmpForm({ ...newEmpForm, startDate: e.target.value })}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)', fontSize: '13px' }}
                  />
                </div>
              </div>

              {/* ===== NHÓM 3: NGÂN HÀNG ===== */}
              <div style={{ fontSize: '11px', fontWeight: 800, color: 'var(--brand)', textTransform: 'uppercase', letterSpacing: '0.5px', borderBottom: '2px solid var(--brand-soft)', paddingBottom: '6px', marginTop: '4px' }}>🏦 Ngân hàng — tài khoản nhận lương</div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, marginBottom: '4px' }}>Ngân Hàng:</label>
                  <input
                    type="text"
                    placeholder="Ví dụ: Vietcombank"
                    value={newEmpForm.bankName}
                    onChange={(e) => setNewEmpForm({ ...newEmpForm, bankName: e.target.value })}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)', fontSize: '13px' }}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, marginBottom: '4px' }}>Số Tài Khoản:</label>
                  <input
                    type="text"
                    placeholder="Ví dụ: 0123456789"
                    value={newEmpForm.bankAccount}
                    onChange={(e) => setNewEmpForm({ ...newEmpForm, bankAccount: e.target.value })}
                    maxLength={30}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)', fontSize: '13px' }}
                  />
                </div>
                <div style={{ gridColumn: '1 / -1' }}>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, marginBottom: '4px' }}>Chủ Tài Khoản (đúng tên trên thẻ):</label>
                  <input
                    type="text"
                    placeholder="Ví dụ: NGUYEN VAN HOANG"
                    value={newEmpForm.bankHolder}
                    onChange={(e) => setNewEmpForm({ ...newEmpForm, bankHolder: e.target.value.toUpperCase() })}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)', fontSize: '13px', textTransform: 'uppercase' }}
                  />
                  <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '3px' }}>
                    STK không được trùng với nhân viên khác trong hệ thống (server kiểm tra tự động).
                  </div>
                </div>
              </div>

              {/* ===== NHÓM 4: LƯƠNG — LƯƠNG CƠ BẢN + PHỤ CẤP (KẾ TOÁN CẤU HÌNH) ===== */}
              <div style={{ fontSize: '11px', fontWeight: 800, color: 'var(--brand)', textTransform: 'uppercase', letterSpacing: '0.5px', borderBottom: '2px solid var(--brand-soft)', paddingBottom: '6px', marginTop: '4px', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span>💵 Lương — cơ bản + phụ cấp</span>
                {currentUser?.role !== 'ADMIN' && (
                  <span style={{ fontSize: '10px', fontWeight: 800, color: '#92400E', backgroundColor: '#FEF3C7', border: '1px solid #FCD34D', borderRadius: '4px', padding: '2px 8px', display: 'flex', alignItems: 'center', gap: '4px' }}>
                    🔒 CHỈ XEM — KẾ TOÁN CẤU HÌNH
                  </span>
                )}
              </div>

              {currentUser?.role !== 'ADMIN' && (
                <div style={{ fontSize: '11px', color: '#92400E', backgroundColor: '#FFFBEB', border: '1px solid #FDE68A', borderRadius: 'var(--radius-sm)', padding: '8px 12px' }}>
                  HR <strong>không đặt lương</strong> khi tạo hồ sơ — sau khi tạo xong, <strong>Kế toán (FINANCE)</strong> sẽ cấu hình
                  mức lương cơ bản + phụ cấp cho nhân viên này, phụ thuộc khối làm việc, tại tab <strong>“Cấu hình Lương CB & Phụ cấp”</strong>.
                  Lương 1 NV = Lương cơ bản + Phụ cấp.
                </div>
              )}

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, marginBottom: '4px', color: currentUser?.role === 'ADMIN' ? 'var(--text)' : 'var(--text-muted)' }}>Lương cơ bản (đ/tháng):</label>
                  <input
                    type="number"
                    min={0}
                    step={100000}
                    disabled={currentUser?.role !== 'ADMIN'}
                    placeholder="Ví dụ: 6000000"
                    value={newEmpForm.baseSalary}
                    onChange={(e) => setNewEmpForm({ ...newEmpForm, baseSalary: e.target.value })}
                    title={currentUser?.role === 'ADMIN' ? 'Admin đặt khi tạo (tuỳ chọn)' : 'Chỉ Kế toán / Admin cấu hình — HR không đặt lương'}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)', fontSize: '13px', fontWeight: 700, textAlign: 'right', backgroundColor: currentUser?.role === 'ADMIN' ? '#FFF' : 'var(--bg)', cursor: currentUser?.role === 'ADMIN' ? 'text' : 'not-allowed' }}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, marginBottom: '4px', color: currentUser?.role === 'ADMIN' ? 'var(--text)' : 'var(--text-muted)' }}>Phụ cấp (đ/tháng):</label>
                  <input
                    type="number"
                    min={0}
                    step={50000}
                    disabled={currentUser?.role !== 'ADMIN'}
                    placeholder="Ví dụ: 500000"
                    value={newEmpForm.allowance}
                    onChange={(e) => setNewEmpForm({ ...newEmpForm, allowance: e.target.value })}
                    title={currentUser?.role === 'ADMIN' ? 'Admin đặt khi tạo (tuỳ chọn)' : 'Chỉ Kế toán / Admin cấu hình — HR không đặt lương'}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)', fontSize: '13px', fontWeight: 700, textAlign: 'right', backgroundColor: currentUser?.role === 'ADMIN' ? '#FFF' : 'var(--bg)', cursor: currentUser?.role === 'ADMIN' ? 'text' : 'not-allowed' }}
                  />
                </div>
                {currentUser?.role === 'ADMIN' && (
                  <div style={{ gridColumn: '1 / -1', fontSize: '12px', fontWeight: 700, color: 'var(--success)' }}>
                    Tổng lương = Lương cơ bản + Phụ cấp = {(Math.max(0, Number(newEmpForm.baseSalary) || 0) + Math.max(0, Number(newEmpForm.allowance) || 0)).toLocaleString('vi-VN')} đ/tháng
                  </div>
                )}
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '4px' }}>
                <button
                  type="button"
                  onClick={() => setShowNewEmpModal(false)}
                  style={{ padding: '9px 16px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)', background: 'transparent', cursor: 'pointer', fontSize: '13px' }}
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  style={{ padding: '9px 18px', borderRadius: 'var(--radius-sm)', backgroundColor: 'var(--brand)', color: '#FFF', border: 'none', cursor: 'pointer', fontWeight: 700, fontSize: '13px' }}
                >
                  Lưu Hồ Sơ Nhân Viên
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* SPOOKY-CUTE HALLOWEEN ACCENTS (POINTER-EVENTS: NONE) */}
      {halloweenTheme && <HangingSpiderDangler />}
      {halloweenTheme && <CuteGhostAccent />}
    </div>
  );
}
