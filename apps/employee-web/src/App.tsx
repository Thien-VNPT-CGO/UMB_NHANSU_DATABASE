import React, { useState, useEffect, useRef } from 'react';
import { attShiftStatus, getErrorCode, inferExtraShiftCode, mergeOrphanCheckins, shiftPayInfo, shiftCodesForGroup, shiftLabel, shiftTimeLabel, shiftTemplatesForGroup, isSaleGroup, shiftHoursOf, toVietnameseErrorMessage } from '@ubm/shared';
import { Socket } from 'socket.io-client';
import { apiRequest, setAuthToken, getAuthToken, getApiBase, setCustomApiUrl, onPinLockRequired, tryRefreshSession, clearApiCache } from './services/api';
import { connectRealtime, stopRealtimeRevive } from './services/realtime';
import { APP_COMMIT } from './app-version';
import { PremiumLogin } from './components/PremiumLogin';
import type { ScheduledLoginTheme } from './components/PremiumLogin';
import { getThemeConfig, detectCurrentHolidayTheme } from './components/loginThemeData';
import { EventAnnouncementCountdown } from './components/EventAnnouncementCountdown';
import type { LoginThemeId } from './components/loginThemeData';
import { ThemeAmbientEffects } from './components/ThemeAmbientEffects';
import { SignaturePad } from './components/SignaturePad';
import {
  OfficeHomeView,
  OfficeScheduleView,
  OfficeAttendanceView,
  OfficeTimesheetView,
  OfficeAdjustmentView,
} from './components/OfficePortal';
import { DriverPortal } from './components/driver/DriverPortal';
import { EmployeeSupportHub } from './components/EmployeeSupportHub';
import {
  Home,
  Calendar,
  Clock,
  Bell,
  MapPin,
  Camera,
  CheckCircle2,
  AlertCircle,
  Lock,
  LogOut,
  RefreshCw,
  FileText,
  Award,
  AlertTriangle,
  Sparkles,
  Wrench,
  Sun,
  Moon,
  Coffee,
  ChevronRight,
  CalendarDays,
  Check,
  User,
  Briefcase,
  Palmtree,
  Filter,
} from 'lucide-react';
import {
  EmployeeEventLogoAccessory,
  EmployeeHeaderDivider,
  EmployeeTitleOrnament,
  CuteGhostAccent,
  WitchHatBadge,
  MiniPumpkinBadge,
  CuteTitleBat,
  HangingSpiderDangler,
} from './components/EmployeeEventThemes';

interface EmployeeProfile {
  employee_id: string;
  employee_code: string;
  full_name: string;
  phone_normalized: string;
  employment_status: 'PRE_ONBOARDING' | 'PROBATION' | 'OFFICIAL' | 'TERMINATED';
  current_rate_per_hour: number;
  default_branch_id: string;
  email?: string;
  gender?: string;
  birth_date?: string;
  id_card_number?: string;
  bank_name?: string;
  bank_account?: string;
  bank_holder?: string;
  start_date?: string;
  official_date?: string;
  default_shift_code?: string;
  group?: string;
}

/** Ảnh bằng chứng phiếu bổ sung công của tôi: tải blob kèm token rồi hiện (thẻ <img> không gửi được Authorization). */
function MyAdjPhoto({ adjustmentId, style, evidenceDriveId, hasPhoto }: { adjustmentId: string; style?: React.CSSProperties; evidenceDriveId?: string; hasPhoto?: boolean }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (hasPhoto === false || (hasPhoto === undefined && evidenceDriveId && String(evidenceDriveId).startsWith('DRV_'))) {
      setFailed(true);
      return;
    }
    let alive = true;
    let objUrl: string | null = null;
    (async () => {
      try {
        const res = await fetch(`${getApiBase()}/me/attendance/adjustments/${adjustmentId}/photo`, {
          headers: { Authorization: `Bearer ${getAuthToken()}` },
        });
        if (!res.ok) throw new Error('no photo');
        const blob = await res.blob();
        objUrl = URL.createObjectURL(blob);
        if (alive) setUrl(objUrl);
      } catch {
        if (alive) setFailed(true);
      }
    })();
    return () => {
      alive = false;
      if (objUrl) URL.revokeObjectURL(objUrl);
    };
  }, [adjustmentId, hasPhoto, evidenceDriveId]);
  if (failed || hasPhoto === false || (hasPhoto === undefined && evidenceDriveId && String(evidenceDriveId).startsWith('DRV_'))) return null;
  if (!url) return <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>Đang tải ảnh...</span>;
  return <img src={url} alt="Ảnh bằng chứng" style={{ width: '72px', height: '72px', objectFit: 'cover', borderRadius: '8px', border: '1px solid var(--border)', ...(style || {}) }} />;
}

/** Ảnh điểm danh check-in/out của tôi (kèm token Authorization). */
function MyAttPhoto({ eventId, style, alt }: { eventId: string; style?: React.CSSProperties; alt?: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [zoom, setZoom] = useState(false);
  useEffect(() => {
    if (!eventId) {
      setFailed(true);
      return;
    }
    let alive = true;
    let objUrl: string | null = null;
    (async () => {
      try {
        const res = await fetch(`${getApiBase()}/me/attendance/photo/${eventId}`, {
          headers: { Authorization: `Bearer ${getAuthToken()}` },
        });
        if (!res.ok) throw new Error('no photo');
        const blob = await res.blob();
        objUrl = URL.createObjectURL(blob);
        if (alive) setUrl(objUrl);
      } catch {
        if (alive) setFailed(true);
      }
    })();
    return () => {
      alive = false;
      if (objUrl) URL.revokeObjectURL(objUrl);
    };
  }, [eventId]);
  if (failed || !eventId) return null;
  if (!url) return <span style={{ fontSize: '10px', color: 'var(--text-muted)' }}>...</span>;
  return (
    <>
      <img
        src={url}
        alt={alt || 'Ảnh điểm danh'}
        onClick={() => setZoom(true)}
        style={{
          width: '36px',
          height: '36px',
          objectFit: 'cover',
          borderRadius: '6px',
          border: '1px solid var(--border)',
          cursor: 'zoom-in',
          ...(style || {}),
        }}
      />
      {zoom && (
        <div onClick={() => setZoom(false)} style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.75)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px', cursor: 'zoom-out' }}>
          <div onClick={e => e.stopPropagation()} style={{ backgroundColor: '#fff', borderRadius: '12px', padding: '12px', maxWidth: '480px', width: '100%', textAlign: 'center' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
              <span style={{ fontSize: '13px', fontWeight: 800 }}>{alt || 'Ảnh điểm danh'}</span>
              <button className="btn-secondary" style={{ padding: '2px 10px', fontSize: '12px' }} onClick={() => setZoom(false)}>Đóng</button>
            </div>
            <img src={url} alt={alt || 'Ảnh điểm danh'} style={{ width: '100%', maxHeight: '70vh', objectFit: 'contain', borderRadius: '8px' }} />
          </div>
        </div>
      )}
    </>
  );
}

/** Màn hình khóa bắt buộc cập nhật cổng nhân viên: có bản mới là khóa toàn bộ
 *  chức năng cho tới khi NV bấm cập nhật (reload lấy bản mới). Không có nút bỏ qua. */
/**
 * BETA chống điểm danh hộ: UUID bền theo máy (localStorage) — mỗi NV dùng điện
 * thoại của riêng mình, backend so sánh "1 thiết bị 1 nhân viên" khi chấm công.
 */
function getOrCreateDeviceId(): string | undefined {
  try {
    let id = localStorage.getItem('ubm_device_id');
    if (!id) {
      id = (typeof crypto !== 'undefined' && crypto.randomUUID)
        ? crypto.randomUUID()
        : `DEV_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
      localStorage.setItem('ubm_device_id', id);
    }
    return id;
  } catch {
    return undefined; // trình duyệt chặn localStorage -> bỏ qua kiểm tra
  }
}

function UpdateBanner() {
  return (
    <div style={{
      position: 'fixed',
      inset: 0,
      zIndex: 9999,
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      padding: '20px',
      background: 'rgba(2, 6, 23, 0.85)',
    }}>
      <div style={{
        maxWidth: '420px',
        width: '100%',
        borderRadius: '18px',
        padding: '26px 22px',
        textAlign: 'center',
        background: 'linear-gradient(135deg, #0F172A 0%, #1E1B4B 60%, #831843 100%)',
        color: '#FFF',
        boxShadow: '0 12px 32px rgba(0,0,0,0.35)',
        border: '1px solid rgba(232, 93, 146, 0.5)',
      }}>
        <div style={{ fontSize: '40px' }}>🔄</div>
        <div style={{ fontWeight: 800, fontSize: '16px', marginTop: '8px' }}>CÓ BẢN CẬP NHẬT MỚI — BẮT BUỘC CẬP NHẬT</div>
        <div style={{ fontSize: '12px', color: 'rgba(255,255,255,0.8)', marginTop: '8px', lineHeight: 1.6 }}>
          IT vừa phát hành bản mới (sửa lỗi + tính năng mới). Các chức năng tạm thời bị KHÓA cho tới khi bạn cập nhật xong.
        </div>
        <button
          onClick={() => window.location.reload()}
          style={{ marginTop: '16px', width: '100%', padding: '12px', borderRadius: '999px', border: 'none', background: 'linear-gradient(135deg, #E85D92, #F59E0B)', color: '#FFF', fontSize: '14px', fontWeight: 800, cursor: 'pointer' }}
        >
          Cập nhật ngay
        </button>
      </div>
    </div>
  );
}

/** Màn hình bảo trì cổng nhân viên: hiện đại, tự hồi khi Admin tắt bảo trì. */
function MaintenanceScreen({ message, checking, onRetry }: { message: string; checking: boolean; onRetry: () => void }) {
  return (
    <div style={{
      minHeight: '100vh',
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      padding: '32px 20px',
      background: 'linear-gradient(160deg, #0F172A 0%, #1E1B4B 45%, #831843 100%)',
      color: '#FFF',
      textAlign: 'center',
    }}>
      <style>{`
        @keyframes ubm-maint-spin { to { transform: rotate(360deg); } }
        @keyframes ubm-maint-float { 0%,100% { transform: translateY(0); } 50% { transform: translateY(-10px); } }
        @keyframes ubm-maint-pulse { 0%,100% { opacity: 1; } 50% { opacity: 0.35; } }
      `}</style>
      <div style={{ animation: 'ubm-maint-float 3s ease-in-out infinite', marginBottom: '20px', position: 'relative' }}>
        <div style={{
          width: '112px',
          height: '112px',
          borderRadius: '32px',
          background: 'linear-gradient(135deg, #E85D92 0%, #F59E0B 100%)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          boxShadow: '0 20px 60px rgba(232, 93, 146, 0.45)',
        }}>
          <Wrench size={52} color="#FFF" />
        </div>
        <div style={{
          position: 'absolute',
          inset: '-10px',
          borderRadius: '40px',
          border: '2px dashed rgba(255,255,255,0.35)',
          animation: 'ubm-maint-spin 14s linear infinite',
        }} />
      </div>
      <div style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: '8px',
        fontSize: '11px',
        fontWeight: 800,
        letterSpacing: '2px',
        color: '#FDE68A',
        backgroundColor: 'rgba(245, 158, 11, 0.15)',
        border: '1px solid rgba(245, 158, 11, 0.4)',
        borderRadius: '999px',
        padding: '6px 14px',
        marginBottom: '14px',
      }}>
        <span style={{ width: '8px', height: '8px', borderRadius: '50%', backgroundColor: '#F59E0B', animation: 'ubm-maint-pulse 1.5s ease-in-out infinite' }} />
        BẢO TRÌ KỸ THUẬT
      </div>
      <h1 style={{ fontSize: '24px', fontWeight: 800, margin: '0 0 8px' }}>Cổng nhân viên tạm khóa</h1>
      <p style={{ fontSize: '14px', color: 'rgba(255,255,255,0.85)', maxWidth: '420px', lineHeight: 1.6, margin: '0 0 6px' }}>
        {message || 'Hệ thống đang bảo trì kỹ thuật định kỳ. Quý khách vui lòng thử lại sau ít phút.'}
      </p>
      <p style={{ fontSize: '12px', color: 'rgba(255,255,255,0.6)', maxWidth: '420px', lineHeight: 1.6, margin: '0 0 22px' }}>
        Nhân sự đang kiểm kê hoặc cập nhật ca làm — mọi dữ liệu chấm công của bạn được giữ nguyên.
      </p>
      <button
        onClick={onRetry}
        disabled={checking}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: '8px',
          padding: '12px 28px',
          borderRadius: '999px',
          border: 'none',
          background: 'linear-gradient(135deg, #E85D92, #F59E0B)',
          color: '#FFF',
          fontSize: '14px',
          fontWeight: 800,
          cursor: checking ? 'wait' : 'pointer',
          opacity: checking ? 0.7 : 1,
          boxShadow: '0 8px 24px rgba(232, 93, 146, 0.4)',
        }}
      >
        <RefreshCw size={16} style={checking ? { animation: 'ubm-maint-spin 1s linear infinite' } : undefined} />
        {checking ? 'Đang kiểm tra...' : 'Kiểm tra lại ngay'}
      </button>
      <div style={{ fontSize: '11px', color: 'rgba(255,255,255,0.5)', marginTop: '14px' }}>
        Hệ thống tự động kiểm tra lại mỗi 30 giây
      </div>
      <div style={{ fontSize: '12px', fontWeight: 800, color: 'rgba(255,255,255,0.7)', marginTop: '26px', letterSpacing: '1px' }}>
        ỤM BÒ MILK • CỔNG NHÂN VIÊN
      </div>
    </div>
  );
}

/**
 * Chuẩn hóa mọi biến thể ngày về YYYY-MM-DD (mirror backend normSheetDate):
 * ISO/ISO-datetime, serial Sheets, 'M/D/YYYY'/'D/M/YYYY'. Nhờ vậy mọi phép so
 * sánh ngày trong cổng NV không còn lệch kiểu "2026-10-26T00:00:00" !== "2026-10-26".
 */
function toISODate(input: unknown): string {
  const s = String(input ?? '').trim().replace(/^'/, '');
  if (!s) return '';
  if (/^\d{4,6}$/.test(s)) {
    const n = Number(s);
    if (n > 20000 && n < 80000) return new Date(Math.round((n - 25569) * 86_400_000)).toISOString().slice(0, 10);
    return '';
  }
  const iso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) {
    const m = Number(iso[2]); const d = Number(iso[3]);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) return `${iso[1]}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    return '';
  }
  const sl = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (sl) {
    let y = Number(sl[3]); if (y < 100) y += 2000;
    const a = Number(sl[1]); const b = Number(sl[2]);
    let m: number; let dd: number;
    if (a > 12 && b <= 12) { dd = a; m = b; }
    else if (b > 12 && a <= 12) { m = a; dd = b; }
    else { dd = a; m = b; }
    if (m >= 1 && m <= 12 && dd >= 1 && dd <= 31) return `${y}-${String(m).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
    return '';
  }
  const t = new Date(s).getTime();
  if (Number.isFinite(t)) return new Date(t).toISOString().slice(0, 10);
  return '';
}

/**
 * Chữ ký danh sách ca (assignment + ngày + mã + trạng thái + giờ) để chỉ cập
 * nhật state/tải lại các tab khi dữ liệu THẬT SỰ đổi — tránh re-render vô ích
 * mỗi 45 giây và tránh vòng tải lại không cần thiết.
 */
function shiftListSignature(list: any[]): string {
  if (!Array.isArray(list)) return '';
  return list
    .map((s: any) => [
      String(s?.assignment_id || ''),
      toISODate(s?.date),
      String(s?.shift_code || '').trim().toUpperCase(),
      String(s?.status || '').trim().toUpperCase(),
      String(s?.start_at || ''),
      String(s?.end_at || ''),
    ].join(':'))
    .sort()
    .join('|');
}

/**
 * Khử trùng ca theo khoá nghiệp vụ: employee_id + date + shift_code.
 * - Ưu tiên ca PUBLISHED hơn DRAFT.
 * - Ưu tiên schedule_version cao hơn.
 * - Bỏ qua ca CANCELLED.
 * - Chuẩn hóa `date` về YYYY-MM-DD để so sánh/khử trùng đúng.
 */
function dedupeShifts(list: any[]): any[] {
  if (!Array.isArray(list)) return [];
  const byKey = new Map<string, any>();
  for (const raw of list) {
    if (!raw) continue;
    const st = String(raw.status || '').trim().toUpperCase();
    if (st === 'CANCELLED') continue;
    const d = toISODate(raw.date);
    const code = String(raw.shift_code || '').trim().toUpperCase();
    if (!d || !code) continue;
    const s = { ...raw, date: d };
    // Danh sách luôn của MỘT nhân viên (mình hoặc đồng nghiệp đang chọn) nên
    // khóa ngày + mã ca là đủ; không phụ thuộc employee_id có/không từ 2 nguồn.
    const key = `${d}|${code}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, s);
    } else {
      const isPubExisting = String(existing?.status || '').trim().toUpperCase() === 'PUBLISHED';
      const isPubNew = st === 'PUBLISHED';
      if (!isPubExisting && isPubNew) {
        byKey.set(key, s);
      } else if (isPubExisting === isPubNew) {
        const vExist = Number(existing?.schedule_version) || 0;
        const vNew = Number(s?.schedule_version) || 0;
        if (vNew >= vExist) {
          byKey.set(key, s);
        }
      }
    }
  }
  return Array.from(byKey.values()).sort((a, b) => {
    const da = String(a.date || '');
    const db = String(b.date || '');
    if (da !== db) return da.localeCompare(db);
    return String(a.shift_code || '').localeCompare(String(b.shift_code || ''));
  });
}

/** "07:00" (giờ VN) của mốc ISO — dùng chung cho lịch/ca Sale 4 ca. */
function fmtVnClock(iso?: string | null): string {
  if (!iso) return '';
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return '';
  return new Date(t).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Ho_Chi_Minh' });
}

function formatShiftOption(s: any): string {
  if (!s) return '';
  const dStr = toISODate(s.date);
  const code = String(s.shift_code || '').trim().toUpperCase();
  // Ưu tiên giờ thật lưu trên ca (Sale 4 ca 07–11/11–15/15–19/19–23, cửa hàng 3 ca).
  const actualStart = fmtVnClock(s.start_at);
  const actualEnd = fmtVnClock(s.end_at);
  const shiftName = actualStart && actualEnd
    ? `Ca ${code.replace(/[^0-9]/g, '') || '?'} (${actualStart} - ${actualEnd})`
    : (shiftLabel(code) || code);
  if (!dStr) return shiftName;
  const parts = dStr.split('-');
  if (parts.length === 3) {
    const y = parseInt(parts[0], 10);
    const m = parseInt(parts[1], 10) - 1;
    const d = parseInt(parts[2], 10);
    const dt = new Date(y, m, d);
    const dayNames = ['Chủ Nhật', 'Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7'];
    const dayName = dayNames[dt.getDay()] || '';
    return `${dayName}, ${parts[2]}/${parts[1]}/${parts[0]} • ${shiftName}`;
  }
  return `${dStr} • ${shiftName}`;
}

function EmployeeCccdViewer({
  previewUrl,
  kind,
  hasServerDoc,
}: {
  previewUrl?: string;
  kind: 'id_card_front' | 'id_card_back';
  hasServerDoc?: boolean;
}) {
  const [blobUrl, setBlobUrl] = useState<string>('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (previewUrl) {
      setBlobUrl('');
      return;
    }
    if (!hasServerDoc) {
      setBlobUrl('');
      return;
    }
    let active = true;
    let createdUrl = '';
    const loadImg = async () => {
      try {
        setLoading(true);
        const token = getAuthToken();
        const res = await fetch(`${getApiBase()}/me/contract/${kind}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        if (!res.ok) throw new Error('NOT_FOUND');
        const blob = await res.blob();
        createdUrl = URL.createObjectURL(blob);
        if (active) setBlobUrl(createdUrl);
      } catch {
        // non-fatal
      } finally {
        if (active) setLoading(false);
      }
    };
    loadImg();
    return () => {
      active = false;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [previewUrl, kind, hasServerDoc]);

  const displayUrl = previewUrl || blobUrl;

  if (displayUrl) {
    return (
      <div style={{ position: 'relative', width: '100%', height: '120px', borderRadius: '8px', overflow: 'hidden', border: '1px solid #CBD5E1', backgroundColor: '#F8FAFC' }}>
        <img
          src={displayUrl}
          alt={kind}
          style={{ width: '100%', height: '100%', objectFit: 'contain', cursor: 'pointer' }}
          onClick={() => {
            const w = window.open(displayUrl, '_blank');
            if (!w) window.location.href = displayUrl;
          }}
          title="Bấm để xem ảnh phóng to"
        />
        {previewUrl ? (
          <span style={{ position: 'absolute', top: '4px', right: '4px', fontSize: '9px', fontWeight: 800, backgroundColor: '#FEF3C7', color: '#92400E', border: '1px solid #FCD34D', borderRadius: '4px', padding: '2px 6px' }}>
            Ảnh mới chọn
          </span>
        ) : (
          <span style={{ position: 'absolute', top: '4px', right: '4px', fontSize: '9px', fontWeight: 800, backgroundColor: '#ECFDF5', color: '#065F46', border: '1px solid #A7F3D0', borderRadius: '4px', padding: '2px 6px' }}>
            ☁️ Đã lưu Drive
          </span>
        )}
      </div>
    );
  }

  if (loading) {
    return (
      <div style={{ width: '100%', height: '120px', borderRadius: '8px', border: '1px dashed #CBD5E1', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '11px', color: '#64748B', backgroundColor: '#F8FAFC' }}>
        ⏳ Đang tải ảnh...
      </div>
    );
  }

  return (
    <div style={{ width: '100%', height: '120px', borderRadius: '8px', border: '1.5px dashed #CBD5E1', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', fontSize: '11px', color: '#94A3B8', backgroundColor: '#F8FAFC', gap: '4px' }}>
      <span style={{ fontSize: '26px' }}>📷</span>
      <span>Chưa có ảnh CCCD</span>
    </div>
  );
}

export function App() {
  // =========================================================================
  // ĐỒNG HỒ CHUẨN GIỜ VIỆT NAM
  // Lệch đồng hồ máy khách (nhanh/chậm vài giờ hoặc sai múi giờ) từng làm cổng
  // NV báo "hôm nay không có ca" dù lịch tuần có ca. Mọi mốc thời gian nghiệp vụ
  // (ngày VN, ca hiện tại, điểm danh, đổi ca, đếm ngược sự kiện) đều đi qua
  // serverClockOffsetMs được đo từ /public/portal-maintenance.
  // =========================================================================
  const [serverClockOffsetMs, setServerClockOffsetMs] = useState(0);
  const serverClockOffsetRef = useRef(0);
  const serverClockMeasuredRef = useRef(false);
  /** Mốc milliseconds hiện tại đã bù lệch đồng hồ server. */
  const vnNowMs = () => Date.now() + serverClockOffsetMs;
  /** Date mà các trường UTC chính là giờ Việt Nam (UTC+7). */
  const vnNow = () => new Date(vnNowMs() + 7 * 3_600_000);
  /** Ngày hôm nay theo giờ VN (YYYY-MM-DD). */
  const vnTodayStr = () => vnNow().toISOString().slice(0, 10);
  /** Giờ hiện tại (0-23) theo giờ VN. */
  const vnHourNow = () => vnNow().getUTCHours();
  /** Tháng hiện tại theo giờ VN (YYYY-MM). */
  const vnMonthStr = () => vnNow().toISOString().slice(0, 7);
  /** Cộng/trừ ngày trên lịch VN, trả YYYY-MM-DD. */
  const vnDateAdd = (days: number, base?: string) => {
    const start = base || vnTodayStr();
    const d = new Date(`${start}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  };

  const [isLoggedIn, setIsLoggedIn] = useState<boolean>(() => {
    if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('demo') === '1') return true;
    return !!(localStorage.getItem('ubm_emp_token') && localStorage.getItem('ubm_emp_data'));
  });
  const [employee, setEmployee] = useState<EmployeeProfile | null>(() => {
    try {
      if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('demo') === '1') {
        return {
          employee_id: 'DEMO01',
          employee_code: 'UBM-888',
          full_name: 'Nguyễn Thị Bò Sữa (Demo)',
          phone_normalized: '0901111222',
          employment_status: 'OFFICIAL',
          current_rate_per_hour: 25000,
          default_branch_id: 'UBM-01 (Đặng Thai Mai)',
        };
      }
      const saved = localStorage.getItem('ubm_emp_data');
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });
  const [activeTab, setActiveTab] = useState<string>(() => {
    return localStorage.getItem('ubm_emp_active_tab') || 'home';
  });
  const [loading, setLoading] = useState(false);
  const [loginPhone, setLoginPhone] = useState('');
  const [loginPin, setLoginPin] = useState('');
  const [loginError, setLoginError] = useState<string | null>(null);
  // Bắt buộc đổi PIN khởi tạo ở lần đăng nhập đầu
  const [mustChangePin, setMustChangePin] = useState(false);
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  // PIN cũ nhập tay khi khôi phục phiên sau reload (loginPin đã mất)
  const [oldPinInput, setOldPinInput] = useState('');
  // Cổng kiểm tra phiên đã lưu với server khi mở web (chống reload lách đổi PIN)
  const [sessionChecked, setSessionChecked] = useState<boolean>(() => {
    try {
      return !(localStorage.getItem('ubm_emp_token') && localStorage.getItem('ubm_emp_data'));
    } catch {
      return true;
    }
  });

  // Dọn dẹp cờ theme cũ trong localStorage để tuân thủ 100% theo lịch sự kiện tự động
  useEffect(() => {
    try {
      localStorage.removeItem('ubm_halloween_theme');
    } catch {}
  }, []);

  // Boot: phiên cũ còn token thì XÁC MINH lại với server — tài khoản chưa đổi
  // PIN thì bắt đổi ngay, không cho vào cổng (reload không lách được).
  useEffect(() => {
    if (sessionChecked) return;
    let alive = true;
    (async () => {
      try {
        const me: any = await apiRequest('/me');
        if (!alive) return;
        if (me?.user?.mustChangePin) {
          // Treo ở màn đổi PIN: giữ token để gọi đổi, buộc nhập lại PIN cũ + PIN mới.
          setEmployee(me.employee || null);
          try {
            const ph = (me.employee?.phone_normalized || me.employee?.phone || '').replace(/\D/g, '');
            if (ph) setLoginPhone(ph);
          } catch {}
          setLoginPin('');
          setOldPinInput('');
          setNewPin('');
          setConfirmPin('');
          setMustChangePin(true);
          setIsLoggedIn(false);
          setLoginError('🔑 Tài khoản của bạn chưa đổi mã PIN mới! Vui lòng đổi PIN để vào hệ thống — tải lại trang cũng không bỏ qua được.');
        } else {
          if (me?.employee) {
            setEmployee(me.employee);
            try { localStorage.setItem('ubm_emp_data', JSON.stringify(me.employee)); } catch {}
          }
          setMustChangePin(false);
          setIsLoggedIn(true);
        }
      } catch {
        if (!alive) return;
        // Token hết hạn/không hợp lệ -> xóa phiên cũ, về màn đăng nhập.
        try {
          localStorage.removeItem('ubm_emp_data');
          localStorage.removeItem('ubm_emp_token');
          localStorage.removeItem('ubm_emp_refresh');
          localStorage.removeItem('ubm_emp_active_tab');
        } catch {}
        setAuthToken('');
        setEmployee(null);
        setIsLoggedIn(false);
        setMustChangePin(false);
      } finally {
        if (alive) setSessionChecked(true);
      }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // ===== BETA — Phiếu "Cập Nhật Ca Làm" TỰ PHỤC VỤ (tab "Cập Nhật Ca") =====
  // NV chọn ngày + ca làm hiện tại, thêm tiếp liên tục, bấm Gửi Phiếu → bot
  // tự cập nhật ca: ca đã qua chấm HOÀN THÀNH + cộng tiền ca tự động, ca chưa
  // tới chờ điểm danh; phiếu đồng bộ Google Sheets PHIEU_NV_CAP_NHAT_CA.
  const [reRegStatus, setReRegStatus] = useState<any>(() => {
    try {
      const saved = localStorage.getItem('ubm_shift_rereg_config');
      if (saved) return JSON.parse(saved);
    } catch {}
    return null;
  });
  const [reRegExisting, setReRegExisting] = useState<Array<{ date: string; code: string }>>([]);
  const [reRegDate, setReRegDate] = useState('');
  const [reRegCodes, setReRegCodes] = useState<string[]>([]);
  const [reRegEntries, setReRegEntries] = useState<Array<{ date: string; code: string }>>([]);
  const [reRegReport, setReRegReport] = useState<any>(null);
  const [reRegBusy, setReRegBusy] = useState(false);
  const reRegTriedRef = useRef(false);

  // Lắng nghe thay đổi cấu hình từ các tab/cổng khác (đồng bộ realtime Admin <-> NV)
  useEffect(() => {
    const handleStorage = (e?: any) => {
      if (!e || e.key === 'ubm_shift_rereg_config' || e.type === 'storage' || e.type === 'ubm:shift-rereg-reload') {
        try {
          const raw = localStorage.getItem('ubm_shift_rereg_config');
          const parsed = raw ? JSON.parse(raw) : (e?.detail || null);
          setReRegStatus(parsed);
        } catch {}
      }
    };
    window.addEventListener('storage', handleStorage);
    window.addEventListener('ubm:shift-rereg-reload', handleStorage);
    return () => {
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener('ubm:shift-rereg-reload', handleStorage);
    };
  }, []);

  // Đồng hồ đếm ngược phiếu (tick 1 giây khi mở tab)
  const [reRegNow, setReRegNow] = useState(Date.now());
  useEffect(() => {
    if (activeTab !== 'rereg') return;
    const t = setInterval(() => setReRegNow(vnNowMs()), 1000);
    return () => clearInterval(t);
  }, [activeTab]);
  // Tải cấu hình ngay khi vào cổng (để ẩn/hiện tab + đếm ngược trước khi mở tab)
  useEffect(() => {
    if (!sessionChecked) return;
    apiRequest('/me/shift-re-registration').then((st: any) => {
      if (st) {
        setReRegStatus(st);
        try { localStorage.setItem('ubm_shift_rereg_config', JSON.stringify(st)); } catch {}
      }
    }).catch(() => null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionChecked]);

  const fetchReRegStatus = async () => {
    const st: any = await apiRequest('/me/shift-re-registration');
    setReRegStatus(st);
    if (st?.from) {
      const sh: any = await apiRequest(`/me/schedule?fromDate=${st.from}&toDate=${st.to}`).catch(() => []);
      setReRegExisting((sh || [])
        .filter((s: any) => String(s.status || '') !== 'CANCELLED')
        .map((s: any) => ({ date: toISODate(s.date), code: String(s.shift_code) })));
    }
  };
  const loadReReg = async () => {
    try {
      await fetchReRegStatus();
    } catch (e: any) {
      showToast(e?.message || 'Lỗi tải phiếu Cập Nhật Ca!');
    }
  };

  // Mở tab lần đầu → tải đợt + ca hiện có (đợt 01/10 → 24/10/2026, server định)
  useEffect(() => {
    if (activeTab !== 'rereg' || reRegTriedRef.current) return;
    reRegTriedRef.current = true;
    loadReReg();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);

  const reRegCodeLabel = (code: string) => codeLabel(code);
  const reRegDayName = (iso: string) => {
    const d = new Date(`${iso}T00:00:00Z`).getUTCDay();
    return d === 0 ? 'CN' : `T${d + 1}`;
  };

  const addReRegEntry = () => {
    if (!reRegDate || reRegCodes.length === 0) {
      showToast('Chọn ngày + ít nhất 1 ca đã!');
      return;
    }
    setReRegEntries((prev) => {
      const next = [...prev];
      for (const c of reRegCodes) {
        if (next.some((e) => e.date === reRegDate && e.code === c)) continue;
        next.push({ date: reRegDate, code: c });
      }
      return next;
    });
    showToast('✓ Đã thêm vào phiếu — chọn ngày khác thêm tiếp, xong bấm Gửi Phiếu');
  };

  const removeReRegEntry = (idx: number) => setReRegEntries((p) => p.filter((_, i) => i !== idx));

  const submitReReg = async () => {
    if (reRegEntries.length === 0) {
      showToast('Phiếu còn trống — thêm ca trước đã!');
      return;
    }
    setReRegBusy(true);
    try {
      // Gom theo ngày (tối đa 2 ca/ngày — user có thể thêm nhiều lần từng ca)
      const m = new Map<string, { date: string; codes: string[] }>();
      for (const e of reRegEntries) {
        if (!m.has(e.date)) m.set(e.date, { date: e.date, codes: [] });
        const g = m.get(e.date)!;
        if (g.codes.length < 2 && !g.codes.includes(e.code)) g.codes.push(e.code);
      }
      const report: any = await apiRequest('/me/shift-re-registration', {
        method: 'POST',
        body: JSON.stringify({ entries: Array.from(m.values()) }),
      });
      setReRegReport(report);
      setReRegEntries([]);
      showToast(
        `✅ Phiếu ${String(report.slipId || '').slice(0, 16)} đã xử lý: tạo ${report.created}, đổi ${report.updated}, giữ ${report.kept}` +
        `${report.completed ? `, bot chấm HOÀN THÀNH ${report.completed} ca đã qua (tiền ca cộng tự động trong kỳ lương)` : ''}!`
      );
      await loadReReg();
    } catch (e: any) {
      showToast(e?.message || 'Gửi phiếu thất bại!');
    } finally {
      setReRegBusy(false);
    }
  };
  // Địa chỉ backend đang gọi — hiển thị để chẩn đoán lỗi mạng, bấm để đổi.
  const [apiBaseShown, setApiBaseShown] = useState<string>(() => {
    try { return getApiBase(); } catch { return ''; }
  });
  // Bản API đang chạy (chỉ hiển thị để đối chiếu, KHÔNG dùng để quyết định banner).
  const [apiCommit, setApiCommit] = useState<string | null>(null);
  // Banner "Có bản cập nhật": so HASH index.html của chính frontend đang chạy
  // với bản mới nhất trên server (fetch no-store). Reload là hết banner — không
  // bao giờ kẹt như kiểu so commit frontend với commit backend (2 deploy khác nhịp).
  const [updateReady, setUpdateReady] = useState(false);
  const indexHashRef = useRef<string | null>(null);
  const latestHashRef = useRef<string | null>(null);
  const hashStr = (s: string): string => {
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return String(h);
  };
  const checkAppVersion = async (): Promise<'new' | 'same' | 'fail'> => {
    // Giữ hiển thị bản API (thông tin).
    try {
      const v: any = await apiRequest('/version', { _timeoutMs: 4000 } as any);
      if (v?.commit) setApiCommit(String(v.commit).slice(0, 7));
    } catch { /* offline: giữ cũ */ }
    // Tín hiệu chính: nội dung index.html đã đổi -> frontend có bản mới thật.
    try {
      const res = await fetch('index.html', { cache: 'no-store' });
      if (!res.ok) return 'fail';
      const text = await res.text();
      const h = hashStr(text);
      latestHashRef.current = h;
      if (!indexHashRef.current) {
        indexHashRef.current = h;
        return 'same';
      }
      if (h !== indexHashRef.current) {
        setUpdateReady(true);
        return 'new';
      }
      if (h === indexHashRef.current) setUpdateReady(false);
      return 'same';
    } catch { /* offline: giữ trạng thái cũ */ return 'fail'; }
  };
  const checkAppVersionRef = useRef(checkAppVersion);
  checkAppVersionRef.current = checkAppVersion;
  useEffect(() => {
    checkAppVersionRef.current().catch(() => null);
    // Poll mỗi 5 phút + mỗi lần mở lại tab (về từ nền là kiểm tra ngay).
    const t = setInterval(() => { checkAppVersionRef.current().catch(() => null); }, 5 * 60 * 1000);
    const onVis = () => {
      if (document.visibilityState === 'visible') checkAppVersionRef.current().catch(() => null);
    };
    document.addEventListener('visibilitychange', onVis);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', onVis); };
  }, []);
  const handleChangeApiBase = async () => {
    const input = window.prompt('Địa chỉ máy chủ Backend (để trống = tự động):', localStorage.getItem('ubm_custom_api_url') || '');
    if (input === null) return;
    setCustomApiUrl(input.trim());
    const base = getApiBase();
    setApiBaseShown(base);
    // Kiểm chứng thật bằng /health trước khi báo — tránh đổi sang địa chỉ chết
    // rồi mọi thao tác sau mới lòi lỗi.
    showToast('⏳ Đang kiểm tra kết nối máy chủ...');
    try {
      const res = await fetch(`${base}/health`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      showToast(input.trim() ? `Đã đổi máy chủ sang ${base} — kết nối OK!` : `Đã về chế độ tự động (${base}) — kết nối OK!`);
    } catch {
      showToast(`⚠️ Địa chỉ ${base} không phản hồi! Kiểm tra lại địa chỉ hoặc mạng — mọi chức năng sẽ lỗi cho tới khi đúng.`);
    }
  };

  // Attendance flow state
  const [attendanceStep, setAttendanceStep] = useState<'IDLE' | 'CHECKING_GPS' | 'READY_CAMERA' | 'SUBMITTING' | 'CONFIRMED'>('IDLE');
  const [lastReceipt, setLastReceipt] = useState<any>(null);
  const [uniformChecked, setUniformChecked] = useState(true);
  const [badgeChecked, setBadgeChecked] = useState(true);

  // Payslip privacy lock
  const [payslipUnlocked, setPayslipUnlocked] = useState(false);
  const [payslips, setPayslips] = useState<any[]>([]);
  const payslipUnlockedRef = useRef(payslipUnlocked);
  payslipUnlockedRef.current = payslipUnlocked;
  const payslipsRef = useRef<any[]>([]);
  payslipsRef.current = payslips;

  // Shift & Requests
  const [myShifts, setMyShifts] = useState<any[]>([]);
  const myShiftsSigRef = useRef('');
  const [schedRangeShifts, setSchedRangeShifts] = useState<any[]>([]);
  // Tab Đổi ca đang tải lịch tương lai (để không báo "không có lịch" trong lúc chờ).
  const [swapShiftsLoading, setSwapShiftsLoading] = useState(false);
  const [notifications, setNotifications] = useState<any[]>([]);
  // SaydiVoice: trình phát giọng đọc thông báo trong Hộp thư (mỗi lần chỉ phát 1 file).
  const announcementAudioRef = useRef<HTMLAudioElement | null>(null);
  const announcementAudioUrlRef = useRef<string | null>(null);
  const announcementAudioIdRef = useRef<string | null>(null);
  const [announcementAudioId, setAnnouncementAudioId] = useState<string | null>(null);
  const [announcementAudioBusy, setAnnouncementAudioBusy] = useState<string | null>(null);

  // Giữ bản ref song song để handler realtime (closure cũ) luôn đọc đúng trạng thái.
  useEffect(() => { announcementAudioIdRef.current = announcementAudioId; }, [announcementAudioId]);

  /** Phát / dừng giọng đọc SaydiVoice của một thông báo trong Hộp thư. */
  const toggleAnnouncementAudio = async (n: any) => {
    const id = String(n?.notification_id || n?.inbox_id || '');
    if (!id) return;
    const player = announcementAudioRef.current;
    // Bấm lại đúng thông báo đang phát -> dừng.
    if (player && announcementAudioId === id) {
      try { player.pause(); } catch { /* bỏ qua */ }
      if (announcementAudioUrlRef.current) URL.revokeObjectURL(announcementAudioUrlRef.current);
      announcementAudioRef.current = null;
      announcementAudioUrlRef.current = null;
      setAnnouncementAudioId(null);
      return;
    }
    try { player?.pause(); } catch { /* bỏ qua */ }
    if (announcementAudioUrlRef.current) URL.revokeObjectURL(announcementAudioUrlRef.current);
    announcementAudioRef.current = null;
    announcementAudioUrlRef.current = null;
    setAnnouncementAudioId(null);
    setAnnouncementAudioBusy(id);
    try {
      // POST: lần đầu server tự tạo giọng đọc từ chính nội dung thông báo,
      // các lần sau trả file đã lưu (không tốn thêm hạn mức SaydiVoice).
      const res = await fetch(`${getApiBase()}/me/notifications/${encodeURIComponent(id)}/audio`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${getAuthToken()}` },
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error((data as any)?.message || `Không tải được giọng đọc (HTTP ${res.status})`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      announcementAudioRef.current = audio;
      announcementAudioUrlRef.current = url;
      setAnnouncementAudioId(id);
      audio.onended = () => {
        URL.revokeObjectURL(url);
        if (announcementAudioRef.current === audio) {
          announcementAudioRef.current = null;
          announcementAudioUrlRef.current = null;
          setAnnouncementAudioId(null);
        }
      };
      await audio.play();
    } catch (err: any) {
      showToast(err?.message || 'Không phát được giọng đọc thông báo.');
    } finally {
      setAnnouncementAudioBusy(null);
    }
  };

  /**
   * Tự đọc khi có thông báo MỚI tới qua realtime. Chỉ dùng ref + setState nên
   * closure trong socket effect luôn chạy đúng dù effect chỉ đăng ký 1 lần.
   * Trình duyệt có thể chặn tự phát nếu người dùng chưa bấm gì -> im lặng bỏ qua,
   * nhân viên vẫn bấm "▶ Nghe thông báo" được.
   */
  const autoPlayAnnouncementAudio = async (inboxId: string) => {
    const id = String(inboxId || '');
    if (!id) return;
    if (announcementAudioIdRef.current === id && announcementAudioRef.current) return;
    try {
      announcementAudioRef.current?.pause();
      if (announcementAudioUrlRef.current) URL.revokeObjectURL(announcementAudioUrlRef.current);
      announcementAudioRef.current = null;
      announcementAudioUrlRef.current = null;
      setAnnouncementAudioId(null);
      setAnnouncementAudioBusy(id);
      // POST: server tự tạo giọng đọc từ chính nội dung thông báo rồi trả MP3.
      const res = await fetch(`${getApiBase()}/me/notifications/${encodeURIComponent(id)}/audio`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${getAuthToken()}` },
      });
      if (!res.ok) return;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      announcementAudioRef.current = audio;
      announcementAudioUrlRef.current = url;
      setAnnouncementAudioId(id);
      audio.onended = () => {
        URL.revokeObjectURL(url);
        if (announcementAudioRef.current === audio) {
          announcementAudioRef.current = null;
          announcementAudioUrlRef.current = null;
          setAnnouncementAudioId(null);
        }
      };
      await audio.play();
    } catch (err: any) {
      console.warn('[saydivoice] autoplay notice skipped:', err?.message || err);
    } finally {
      setAnnouncementAudioBusy(null);
    }
  };

  // Nguồn ca làm việc CHUẨN dùng chung cho Trang chủ, Điểm danh, Lịch tuần và
  // Đổi ca (Tab 6). dedupeShifts chuẩn hóa date về YYYY-MM-DD + khử trùng.
  const getAllEmployeeShifts = () => {
    return dedupeShifts([...(schedRangeShifts || []), ...(myShifts || [])]);
  };

  /**
   * Áp danh sách ca tươi từ server vào đúng MỘT nguồn chuẩn (myShifts) + đồng bộ
   * tab Lịch, chỉ khi nội dung thật sự đổi. Trả về true nếu có thay đổi.
   */
  const applyShiftsFromServer = (list: any[]): boolean => {
    if (!Array.isArray(list)) return false;
    const fresh = dedupeShifts(list);
    const sig = shiftListSignature(fresh);
    if (sig === myShiftsSigRef.current) return false;
    myShiftsSigRef.current = sig;
    setMyShifts(fresh);
    setSchedRangeShifts(fresh);
    // Báo các tab phụ (Dữ Liệu Công tháng, Lịch tuần) tải lại theo ca mới —
    // hữu ích cả khi socket bị lỡ sự kiện.
    setSchedRefresh(k => k + 1);
    return true;
  };

  // 2-Day Weekly OFF Registration State (Official Employees)
  // Lưu theo tuần (thứ 2 đầu tuần) để sang tuần mới offline cũng không mở khóa nhầm.
  const weeklyOffWeekKey = () => {
    const d = new Date();
    const day = (d.getDay() + 6) % 7; // Thứ 2 = 0
    d.setDate(d.getDate() - day);
    return d.toISOString().split('T')[0];
  };
  const readWeeklyOffSaved = (weekKey?: string) => {
    try {
      const raw = localStorage.getItem('ubm_weekly_off_registered');
      if (!raw) return false;
      try {
        const parsed = JSON.parse(raw);
        // Định dạng mới: map { [weekMon]: true } — hỗ trợ đợt mở bù VIP cho tuần sau.
        let map: Record<string, boolean> = {};
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.week === undefined) {
          map = parsed;
        } else if (parsed?.week && parsed?.value === true) {
          map[parsed.week] = true;
        }
        const wk = weekKey || weeklyOffWeekKey();
        if (map[wk] === true) return true;
        // Đăng ký cho tuần MỤC TIÊU (sau tuần hiện tại): reload cuối tuần vẫn khóa.
        // Key cũ hơn tuần hiện tại tự hết hiệu lực (không mở khóa nhầm tuần mới).
        return Object.keys(map).some(k => map[k] === true && /^\d{4}-\d{2}-\d{2}$/.test(k) && k >= wk);
      } catch {
        return false; // định dạng cũ 'true'/'false' -> coi như hết hạn, server sẽ đồng bộ lại khi online
      }
    } catch {
      return false;
    }
  };
  const persistWeeklyOff = (v: boolean, weekKey?: string) => {
    try {
      const wk = weekKey || weeklyOffWeekKey();
      let map: Record<string, boolean> = {};
      try {
        const raw = localStorage.getItem('ubm_weekly_off_registered');
        const parsed = raw ? JSON.parse(raw) : null;
        if (parsed && typeof parsed === 'object' && parsed.week === undefined) map = parsed;
        else if (parsed?.week && parsed?.value === true) map[parsed.week] = true;
      } catch {}
      if (v) map[wk] = true;
      else delete map[wk];
      localStorage.setItem('ubm_weekly_off_registered', JSON.stringify(map));
    } catch {}
  };
  const [hasRegisteredWeeklyOff, setHasRegisteredWeeklyOff] = useState<boolean>(() => readWeeklyOffSaved());

  const [weeklyOffData, setWeeklyOffData] = useState({
    day1: '',
    day2: '',
    reason: 'Đăng ký 2 ngày nghỉ OFF tuần theo định biên quy chế Ụm Bò Milk',
  });
  // Chống bấm gửi 2 lần (bấm đúp tạo phiếu trùng ngày thứ 3).
  const [weeklyOffBusy, setWeeklyOffBusy] = useState(false);

  // Trạng thái cổng đăng ký OFF/tuần từ server (khung giờ T6 09h -> T7 09h)
  const [weeklyOffWindow, setWeeklyOffWindow] = useState<any>(null);
  const [weeklyOffLocked, setWeeklyOffLocked] = useState(false);
  const [weeklyOffLockKnown, setWeeklyOffLockKnown] = useState(false);

  const [leaveData, setLeaveData] = useState({
    leaveType: 'HANG_TUAN',
    requestedDate: vnTodayStr(),
    reason: 'Đăng ký ngày nghỉ theo quy định',
  });

  // NV thử việc: chọn 5 ngày OFF trong 12 ngày thử việc (7 làm / 5 OFF)
  const [probOffSelected, setProbOffSelected] = useState<string[]>([]);
  const [probOffDone, setProbOffDone] = useState<{ offDates: string[]; workDates: string[] } | null>(null);
  const [probOffBusy, setProbOffBusy] = useState(false);

  // Attendance tracking state
  const [attendanceActionType, setAttendanceActionType] = useState<'CHECK_IN' | 'CHECK_OUT'>('CHECK_IN');
  // Đồng hồ nhẹ cho tab Điểm danh: nút RA CA tự mở đúng giờ tan ca mà không
  // cần F5 (chỉ tick khi đang mở tab, 5 giây/lần).
  const [attNow, setAttNow] = useState(() => Date.now());
  // GPS thật từ thiết bị (null = chưa đo được, KHÔNG dùng số giả lập)
  const [gpsCoords, setGpsCoords] = useState<{ lat: number; lng: number; accuracy: number } | null>(null);
  // Cấu hình chi nhánh của NV: Admin có thể TẮT định vị GPS cho chi nhánh.
  const [branchInfo, setBranchInfo] = useState<any>(null);
  const gpsEnabled = branchInfo ? branchInfo.gps_enabled !== false : true;
  // Ảnh chụp thật từ camera (dataURL), null = chưa chụp
  const [photoData, setPhotoData] = useState<string | null>(null);
  // % hồng đồng phục đo được lúc chụp (gửi kèm để HR đối soát)
  const [photoPinkRatio, setPhotoPinkRatio] = useState<number | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const [todayAttendance, setTodayAttendance] = useState<{
    checkedIn?: boolean;
    checkedOut?: boolean;
    inTime?: string;
    outTime?: string;
    checkInTime?: string;
    checkOutTime?: string;
    receipt?: any;
  } | null>(null);
  const [myAttendanceHistory, setMyAttendanceHistory] = useState<any[]>([]);
  const [branchColleagues, setBranchColleagues] = useState<any[]>([]);
  // Tab Lịch: chuyển Tuần này / Tuần sau + tín hiệu tải lại lịch (khai báo sớm
  // để socket realtime và effect ca đầu tuần bên dưới đều dùng được).
  type SchedWeek = 'THIS' | 'NEXT';
  const [schedWeekSel, setSchedWeekSel] = useState<SchedWeek>('THIS');
  const schedWeekTouched = useRef(false);
  const [schedRefresh, setSchedRefresh] = useState(0);
  // Lương cơ bản của chính NV (Kế toán nhập theo kỳ / cấu hình lương) — khối
  // Sale hiển thị ở Trang chủ & Hồ sơ thay cho "Đơn giá/giờ".
  const [mySalary, setMySalary] = useState<any>(null);
  // MilkRoute EV: tài khoản TÀI XẾ có APP RIÊNG (5 tab dưới đáy), khác hoàn toàn
  // cổng nhân viên văn phòng/cửa hàng. /ev/me/profile trả is_driver dựa trên xe
  // được gán / ca vận chuyển / bảng lương tài xế. Chạy lại khi dữ liệu realtime đổi.
  const [isEvDriver, setIsEvDriver] = useState(false);
  const [evProfile, setEvProfile] = useState<any>(null);
  const [evCheckedFor, setEvCheckedFor] = useState('');
  useEffect(() => {
    if (!isLoggedIn || !employee?.employee_id) {
      setIsEvDriver(false);
      setEvProfile(null);
      setEvCheckedFor('');
      return;
    }
    let alive = true;
    apiRequest('/ev/me/profile', { _noCache: true } as any)
      .then((d: any) => {
        if (!alive) return;
        setIsEvDriver(!!d?.is_driver);
        setEvProfile(d || null);
      })
      .catch(() => { if (alive) { setIsEvDriver(false); setEvProfile(null); } })
      .finally(() => { if (alive) setEvCheckedFor(String(employee.employee_id)); });
    return () => { alive = false; };
  }, [isLoggedIn, employee?.employee_id, schedRefresh]);
  // Tab Dữ Liệu Công theo THÁNG (chu kỳ lương): tải ca + sự kiện cả tháng đang xem.
  // Ca quá khứ HR vẫn có thể xóa/sửa (không bất biến) nên tải lại theo realtime
  // lịch (schedRefresh) chứ không chỉ khi mở tab — nếu không ca đã xóa vẫn hiện
  // trong khi 2 tab admin đã trống.
  const curVnMonth = () => vnMonthStr();
  const [tsMonth, setTsMonth] = useState<string>(curVnMonth());
  const [monthShifts, setMonthShifts] = useState<any[]>([]);
  const [monthEvents, setMonthEvents] = useState<any[]>([]);
  // Số liệu công tháng do server tính (cùng công thức kỳ + giai đoạn TV/CT với
  // Bảng Tổng Hợp của Finance) để lương tạm tính khớp 100% với Kế toán.
  const [monthServerPay, setMonthServerPay] = useState<any>(null);
  // Chu kỳ lương: các kỳ Kế toán đã thanh toán xong -> ẨN khỏi tab (dữ liệu
  // công đã "khoá" theo phiếu lương), nút ◀/▶ không nhảy vào, tự chạy kỳ mới.
  const [paidPeriods, setPaidPeriods] = useState<string[]>([]);
  const paidPeriodsRef = useRef<string[]>([]);
  const shiftTsMonth = (delta: number) => {
    const paidSet = new Set(paidPeriodsRef.current);
    const [y, m] = tsMonth.split('-').map(Number);
    let d = new Date(Date.UTC(y, m - 1 + delta, 1));
    // Bỏ qua các kỳ đã thanh toán (tối đa 48 tháng lùi/vô hạn chi phí thấp)
    for (let guard = 0; guard < 48 && paidSet.has(d.toISOString().slice(0, 7)); guard++) {
      d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + delta, 1));
    }
    setTsMonth(d.toISOString().slice(0, 7));
  };
  useEffect(() => {
    if (activeTab !== 'timesheet') return;
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(tsMonth)) return;
    (async () => {
      try {
        const [y, m] = tsMonth.split('-').map(Number);
        const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
        const fromD = `${tsMonth}-01`;
        const toD = `${tsMonth}-${String(lastDay).padStart(2, '0')}`;
        const [shifts, evts, serverPay] = await Promise.all([
          apiRequest(`/me/schedule?fromDate=${fromD}&toDate=${toD}`).catch(() => []),
          apiRequest(`/me/attendance?fromDate=${fromD}&toDate=${toD}`).catch(() => []),
          apiRequest(`/me/monthly-timesheet?period=${tsMonth}`).catch(() => null),
        ]);
        if (Array.isArray(shifts)) setMonthShifts(shifts);
        if (Array.isArray(evts)) setMonthEvents(evts);
        if (serverPay) {
          setMonthServerPay(serverPay);
          // Chu kỳ lương đã thanh toán -> cập nhật cảnh bỏ kỳ cũ + nhảy kỳ mới
          if (Array.isArray((serverPay as any)?.paidPeriods)) {
            setPaidPeriods((serverPay as any).paidPeriods);
            paidPeriodsRef.current = (serverPay as any).paidPeriods;
          }
          if ((serverPay as any)?.periodPaid) {
            const target = (serverPay as any)?.latestUnpaidPeriod || curVnMonth();
            if (target !== tsMonth) {
              showToast(`🔒 Kỳ ${tsMonth.slice(5, 7)}/${tsMonth.slice(0, 4)} đã thanh toán lương xong — dữ liệu công đã đóng, chuyển sang chu kỳ ${target}.`);
              setTsMonth(target);
            }
          }
        }
      } catch { /* offline: giữ danh sách cũ */ }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, tsMonth, schedRefresh]);

  // Official Swap Form Type: 1 = Trao doi A <-> B, 2 = Nho lam thay B lam thay A
  const [swapFormType, setSwapFormType] = useState<1 | 2>(1);
  const [swapData, setSwapData] = useState({
    myShift: '',
    targetEmployeeId: '',
    targetEmployeeName: '',
    targetShift: '',
    reason: '',
  });
  // Ca thật của NV B (tải khi chọn B) + trạng thái bận chung cho các nút gửi
  const [targetShifts, setTargetShifts] = useState<any[]>([]);
  const [targetShiftsLoading, setTargetShiftsLoading] = useState(false);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  // Ho So ca nhan: NV tu cap nhat (realtime ve tab Ho So NV cho HR).
  const [profForm, setProfForm] = useState({
    email: '',
    gender: '',
    birth_date: '',
    id_card_number: '',
    bank_name: '',
    bank_account: '',
    bank_holder: '',
    id_card_front_img: '',
    id_card_back_img: '',
  });
  const [profBusy, setProfBusy] = useState(false);
  const [idCardBusy, setIdCardBusy] = useState<'' | 'front' | 'back'>('');
  /** Đang tải file hợp đồng (thử việc / chính thức) lên Drive. */
  const [contractBusy, setContractBusy] = useState<'' | 'probation' | 'official'>('');

  const myContractDocs: any = (() => {
    const raw = (employee as any)?.contract_docs;
    if (!raw) return {};
    if (typeof raw === 'string') {
      try { return JSON.parse(raw); } catch { return {}; }
    }
    return raw;
  })();

  // Yêu cầu đổi STK đang chờ HR/Finance duyệt (STK cũ vẫn dùng để trả lương).
  const [bankChangeRequest, setBankChangeRequest] = useState<any | null>(null);
  const fetchBankChangeRequest = async () => {
    try {
      const res: any = await apiRequest('/me/bank-change');
      setBankChangeRequest(res?.request || null);
    } catch { /* offline: giữ banner cũ */ }
  };
  useEffect(() => {
    // Mở lại tab Hồ sơ -> kiểm tra yêu cầu vừa được duyệt/từ chối bên admin.
    if (activeTab === 'profile' && employee?.employee_id) fetchBankChangeRequest();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);
  // Mở tab Hồ sơ -> nạp lại hồ sơ mới nhất từ server để trạng thái hợp đồng
  // (HR vừa upload/gỡ bên Admin) hiện đúng, không phải F5.
  useEffect(() => {
    if (activeTab !== 'profile' || !employee?.employee_id) return;
    let alive = true;
    apiRequest('/me')
      .then((me: any) => {
        if (!alive || !me?.employee) return;
        setEmployee(me.employee);
        try { localStorage.setItem('ubm_emp_data', JSON.stringify(me.employee)); } catch {}
      })
      .catch(() => null);
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);
  useEffect(() => {
    if (!employee?.employee_id) return;
    setProfForm({
      email: (employee as any)?.email || '',
      gender: (employee as any)?.gender || '',
      birth_date: String((employee as any)?.birth_date || '').slice(0, 10),
      id_card_number: (employee as any)?.id_card_number || '',
      bank_name: (employee as any)?.bank_name || '',
      bank_account: (employee as any)?.bank_account || '',
      bank_holder: (employee as any)?.bank_holder || '',
      id_card_front_img: '',
      id_card_back_img: '',
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [employee?.employee_id]);
  // Khi HR/Finance duyệt đổi STK, hồ sơ NV được đẩy realtime -> đồng bộ riêng
  // phần ngân hàng để form không còn STK cũ và không vô tình gửi yêu cầu ngược.
  useEffect(() => {
    if (!employee?.employee_id) return;
    setProfForm(s => ({
      ...s,
      bank_name: (employee as any)?.bank_name || '',
      bank_account: (employee as any)?.bank_account || '',
      bank_holder: (employee as any)?.bank_holder || '',
    }));
    // Hồ sơ ngân hàng vừa đổi (HR duyệt) -> tải lại trạng thái chờ để ẩn banner.
    fetchBankChangeRequest();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [employee?.employee_id, (employee as any)?.bank_name, (employee as any)?.bank_account, (employee as any)?.bank_holder]);

  const uploadSingleCccd = async (side: 'front' | 'back') => {
    const dataUrl = side === 'front' ? profForm.id_card_front_img : profForm.id_card_back_img;
    if (!dataUrl) {
      showToast('⚠️ Bạn chưa chụp hoặc chọn ảnh mới.');
      return;
    }
    setIdCardBusy(side);
    try {
      showToast(`⏳ Đang tải ảnh ${side === 'front' ? 'mặt trước' : 'mặt sau'} CCCD lên Google Drive...`);
      const res: any = await apiRequest('/me/id-card-photo', {
        method: 'POST',
        body: JSON.stringify({
          kind: side === 'front' ? 'ID_CARD_FRONT' : 'ID_CARD_BACK',
          base64: dataUrl,
          fileName: side === 'front' ? 'cccd_mat_truoc.jpg' : 'cccd_mat_sau.jpg',
          mimeType: 'image/jpeg',
        }),
      });
      if (res?.employee) {
        const merged = { ...(employee || {}), ...(res.employee || {}) };
        setEmployee(merged as any);
        try { localStorage.setItem('ubm_emp_data', JSON.stringify(merged)); } catch {}
      }
      setProfForm(s => ({
        ...s,
        [side === 'front' ? 'id_card_front_img' : 'id_card_back_img']: '',
      }));
      showToast(`✓ Đã lưu và đồng bộ ${side === 'front' ? 'mặt trước' : 'mặt sau'} CCCD lên Google Drive!`);
    } catch (err: any) {
      showToast(err?.message || 'Upload ảnh CCCD thất bại!');
    } finally {
      setIdCardBusy('');
    }
  };

  /** Đọc file (PDF/Word/ảnh) thành base64 để gửi lên server. */
  const readFileAsBase64 = (file: File): Promise<string> => new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result || ''));
    r.onerror = () => reject(new Error('read'));
    r.readAsDataURL(file);
  });

  /** NV tự tải Hợp đồng Thử việc / Chính thức: lưu Drive + đồng bộ cổng Admin. */
  const uploadMyContract = async (kind: 'probation' | 'official', file: File | undefined) => {
    if (!file) return;
    const ext = String(file.name.split('.').pop() || '').toLowerCase();
    const okExt = ['pdf', 'doc', 'docx', 'jpg', 'jpeg', 'png', 'webp'].includes(ext);
    if (!okExt) {
      showToast('⚠️ Chỉ nhận file PDF, Word (DOC/DOCX) hoặc ảnh JPG/PNG/WEBP.');
      return;
    }
    if (file.size > 20 * 1024 * 1024) {
      showToast('⚠️ File tối đa 20MB. Vui lòng nén lại hoặc chụp ảnh rõ hơn.');
      return;
    }
    const label = kind === 'probation' ? 'hợp đồng thử việc' : 'hợp đồng chính thức';
    setContractBusy(kind);
    try {
      showToast(`⏳ Đang tải ${label} lên Google Drive...`);
      const base64 = await readFileAsBase64(file);
      const res: any = await apiRequest('/me/contract-file', {
        method: 'POST',
        body: JSON.stringify({
          kind: kind === 'probation' ? 'PROBATION' : 'OFFICIAL',
          fileName: file.name,
          mimeType: file.type || '',
          base64,
        }),
      });
      if (res?.employee) {
        const merged = { ...(employee || {}), ...(res.employee || {}) };
        setEmployee(merged as any);
        try { localStorage.setItem('ubm_emp_data', JSON.stringify(merged)); } catch {}
      }
      const storage = res?.contract?.storage === 'DRIVE' ? 'Google Drive' : 'máy chủ (sẽ tự đồng bộ Drive)';
      showToast(`✓ Đã lưu ${label} vào ${storage} và cập nhật cổng Admin!`);
    } catch (err: any) {
      showToast(err?.message || 'Tải file hợp đồng thất bại!');
    } finally {
      setContractBusy('');
    }
  };

  /** Mở file hợp đồng đã lưu (Drive/đĩa VPS) của chính mình. */
  const openMyContract = async (kind: 'probation' | 'official' | 'health_cert') => {
    try {
      showToast('⏳ Đang mở file hợp đồng...');
      const token = getAuthToken();
      const res = await fetch(`${getApiBase()}/me/contract/${kind}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error('Chưa có file hợp đồng để xem.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const w = window.open(url, '_blank');
      if (!w) window.location.href = url;
      setTimeout(() => { try { URL.revokeObjectURL(url); } catch {} }, 60_000);
    } catch (err: any) {
      showToast(err?.message || 'Không mở được file hợp đồng!');
    }
  };

  const handleSaveProfile = async () => {    if (profBusy) return;
    setProfBusy(true);
    try {
      const res: any = await apiRequest('/me/profile', {
        method: 'PUT',
        body: JSON.stringify({
          email: profForm.email.trim(),
          gender: profForm.gender,
          birth_date: profForm.birth_date,
          id_card_number: profForm.id_card_number.trim(),
          bank_name: profForm.bank_name.trim(),
          bank_account: profForm.bank_account.trim(),
          bank_holder: profForm.bank_holder.trim(),
          id_card_front_img: profForm.id_card_front_img || undefined,
          id_card_back_img: profForm.id_card_back_img || undefined,
        }),
      });
      const bankPending = res?.bank_change_pending === true;
      const bankReview = res?.bank_change_review;
      if (res?.employee) {
        const merged = { ...(employee || {}), ...(res.employee || {}) };
        setEmployee(merged as any);
        try { localStorage.setItem('ubm_emp_data', JSON.stringify(merged)); } catch {}
        // Tự từ chối (STK trùng) hoặc còn yêu cầu cũ đang chờ -> đưa form về STK
        // đang dùng để NV không tưởng nhầm STK mới đã được lưu.
        if (bankPending || bankReview?.action === 'rejected') {
          setProfForm(s => ({
            ...s,
            bank_name: (res.employee as any)?.bank_name || '',
            bank_account: (res.employee as any)?.bank_account || '',
            bank_holder: (res.employee as any)?.bank_holder || '',
          }));
        }
      }
      setProfForm(s => ({
        ...s,
        id_card_front_img: '',
        id_card_back_img: '',
      }));
      setBankChangeRequest(res?.bank_change_request || null);
      if (bankReview?.action === 'rejected') {
        showToast(`❌ ${bankReview.message || 'STK bị từ chối tự động do trùng với tài khoản khác.'}`);
      } else if (bankReview?.action === 'approved') {
        showToast(`✅ ${bankReview.message || 'Đã tự động duyệt STK mới!'}`);
      } else {
        showToast(bankPending
          ? '⏳ Đã gửi yêu cầu đổi STK. Hồ sơ & ảnh CCCD đã được lưu, đồng bộ lên Google Drive!'
          : '✓ Đã cập nhật hồ sơ & ảnh CCCD! Hệ thống đã đồng bộ lên Google Drive và hiển thị về cổng Admin.');
      }
    } catch (err: any) {
      showToast(err?.message || 'Lỗi khi cập nhật hồ sơ!');
    } finally {
      setProfBusy(false);
    }
  };
  // Guard đồng bộ chống bấm đúp gửi 2 phiếu đổi ca (setState async không kịp
  // disable nút khi 2 click cùng tick / double-tap mobile -> 2 POST trùng nội dung).
  const swapBusyRef = useRef(false);
  // Phiếu đổi ca liên quan đến tôi (gửi đi + chờ tôi xác nhận)
  const [mySwaps, setMySwaps] = useState<any[]>([]);
  // Phiếu dispatch mở đã ẩn trong phiên (không muốn nhận thì ẩn, không kẹt banner).
  const [hiddenDispatchIds, setHiddenDispatchIds] = useState<string[]>([]);
  const fetchMySwaps = async () => {
    try {
      const list = await apiRequest('/swap-requests');
      setMySwaps(Array.isArray(list) ? list : []);
    } catch { /* offline: giữ danh sách cũ */ }
  };
  // NV B xác nhận / từ chối phiếu tráo ca (B đồng ý là 2 ca hoán đổi ngay, không cần HR duyệt)
  // + xác nhận / từ chối phiếu HR hỗ trợ chi nhánh (đồng ý là ca hỗ trợ vào lịch ngay)
  const handleRespondSwap = async (swapId: string, accept: boolean) => {
    const swKind = (mySwaps || []).find((s: any) => s.swap_id === swapId)?.swap_kind;
    const isSupportKind = swKind === 'HR_SUPPORT';
    if (!window.confirm(accept
      ? (isSupportKind ? 'Đồng ý làm thay ca này? Ca sẽ chuyển sang bạn ngay!' : 'Đồng ý tráo đổi ca này? Hai ca sẽ hoán đổi người trực ngay!')
      : 'Từ chối phiếu này?')) return;
    // Chỉ chặn bấm đúp (guard đồng bộ) — trạng thái thật do SERVER quyết định
    // (state local có thể cũ: banner hiện PENDING nhưng phiếu đã chốt / có bản
    // ma trùng id; chặn ở local sẽ kẹt vĩnh viễn "đã xử lý" mà phiếu không mất).
    if (swapBusyRef.current || actionBusy) return;
    swapBusyRef.current = true;
    setActionBusy('respond');
    try {
      const res = await apiRequest(`/swap-requests/${swapId}/respond`, {
        method: 'POST',
        body: JSON.stringify({ accept }),
      });
      const warns: string[] = (res as any)?.result?._warnings || (res as any)?._warnings || [];
      showToast(accept ? `✓ Đã đồng ý! Hai ca hoán đổi ngay.${warns.length ? ` Lưu ý: ${warns.join(' ')}` : ''}` : 'Đã từ chối phiếu đổi ca.');
      // Trả kết quả ngay; lịch + phiếu tải nền (không chặn nút).
      void loadEmployeeData(employee?.employee_id, true);
      void fetchMySwaps().catch(() => null);
    } catch (e: any) {
      showToast(e?.message || 'Lỗi khi phản hồi!');
      await fetchMySwaps().catch(() => null);
    } finally {
      swapBusyRef.current = false;
      setActionBusy(null);
    }
  };
  // Mất mạng / server lỗi khi tải dữ liệu
  const [dataStale, setDataStale] = useState(false);

  // Probation Self-Swap State: Tu do doi Ca lam <-> Nghi
  const [probationSelfSwap, setProbationSelfSwap] = useState({
    date: vnTodayStr(),
    direction: 'WORK_TO_OFF',
    shiftName: 'Ca 1 (07:00 - 12:00)',
    reason: 'Đổi lịch cá nhân trong chu kỳ 12 ngày thử việc',
  });

  // NV thử việc TỰ thêm ca đẩy nhanh (không cần HR duyệt, tối đa 2 ca/ngày).
  const [extraShift, setExtraShift] = useState({
    date: '',
    shiftCode: 'CA_2',
  });
  const [extraShiftBusy, setExtraShiftBusy] = useState(false);
  const handleAddExtraShift = async () => {
    if (!extraShift.date) {
      showToast('⚠️ Vui lòng chọn ngày muốn thêm ca!');
      return;
    }
    setExtraShiftBusy(true);
    try {
      const res: any = await apiRequest('/me/probation-extra-shift', {
        method: 'POST',
        body: JSON.stringify({ date: extraShift.date, shiftCode: extraShift.shiftCode }),
      });
      const s = res?.result || res;
      showToast(`⚡ Đã tự thêm ${s.shift_code} ngày ${s.date} thành công! Không cần HR duyệt — HR đã nhận thông báo theo dõi.`);
      void loadEmployeeData(employee?.employee_id, true);
    } catch (err: any) {
      const msg = String(err?.message || '');
      if (getErrorCode(err) === 'MAX_2_SHIFTS_PER_DAY') {
        showToast(`🚨 Ngày này bạn đã đủ 2 ca — hệ thống KHÔNG cho xếp thêm và đã báo Nhân sự! ${msg}`);
      } else {
        showToast(msg || 'Lỗi khi tự thêm ca!');
      }
    } finally {
      setExtraShiftBusy(false);
    }
  };

  // Emergency Leave Form
  const [emergencyData, setEmergencyData] = useState({
    date: vnTodayStr(),
    reason: 'Sốt cao đột xuất / Việc gia đình khẩn cấp',
    shift: 'Ca Sáng (07:00 - 12:00)',
  });
  // Báo nghỉ khẩn với NV thử việc: mặc định ẨN, chỉ hiện khi Admin/HR kích hoạt
  // 1 lượt duy nhất. Gửi xong phiếu là lượt bị tiêu thụ -> tự ẩn lại ngay.
  const [emergencyEnabled, setEmergencyEnabled] = useState(false);
  const fetchEmergencyStatus = async () => {
    try {
      const st: any = await apiRequest('/me/emergency-leave-status');
      setEmergencyEnabled(!!st?.enabled);
    } catch { /* offline: giữ trạng thái cũ */ }
  };

  // Trạng thái bảo trì cổng NV do Admin bật (null = chưa tải xong -> fail-open, không khóa nhầm).
  const [portalMaint, setPortalMaint] = useState<{ active: boolean; message: string } | null>(null);
  // Lịch giao diện sự kiện do Admin cấu hình (null = không khóa giao diện).
  const [portalThemeSchedule, setPortalThemeSchedule] = useState<ScheduledLoginTheme | null>(() => {
    try {
      const localSched = localStorage.getItem('ubm_mock_admin_schedule');
      if (localSched) {
        const parsed = JSON.parse(localSched);
        if (parsed && typeof parsed.enabled === 'boolean') return parsed.enabled ? parsed : null;
      }
    } catch {}
    return {
      enabled: true,
      event: 'halloween',
      startAt: new Date('2026-10-26T01:00:00+07:00').getTime(),
      endAt: new Date('2026-10-31T23:59:00+07:00').getTime(),
      serverOffsetMs: 0,
    };
  });
  // Đồng hồ để cổng đã đăng nhập tự đổi theme đúng mốc bắt đầu/kết thúc.
  const [portalThemeNow, setPortalThemeNow] = useState(() => Date.now());

  // Theme sự kiện đang diễn ra áp dụng cho toàn bộ cổng nhân viên khi đến giờ sự kiện.
  // Nếu trước giờ bắt đầu (sắp diễn ra / đếm ngược) hoặc sau giờ kết thúc -> null (giao diện chuẩn).
  const activePortalThemeId: LoginThemeId | null = (() => {
    const s = portalThemeSchedule;
    if (!s?.enabled || s.endAt <= s.startAt) return null;
    const now = portalThemeNow + (s.serverOffsetMs || 0);
    return now >= s.startAt && now < s.endAt ? s.event : null;
  })();
  const halloweenTheme = activePortalThemeId === 'halloween';

  // Tự động cập nhật data-theme và class CSS khi sự kiện bắt đầu hoặc kết thúc
  useEffect(() => {
    const themeClasses = [
      'theme-halloween', 'theme-noel', 'theme-tet', 'theme-tet_2027',
      'theme-vietnam_culture', 'theme-unification_30_4', 'theme-children_day_1_6',
      'theme-women_day_8_3', 'theme-national_day_2_9', 'theme-vietnam_women_20_10',
    ];
    if (activePortalThemeId) {
      document.documentElement.setAttribute('data-theme', activePortalThemeId);
      themeClasses.forEach((cls) => document.body.classList.remove(cls));
      document.body.classList.add(`theme-${activePortalThemeId}`);
    } else {
      document.documentElement.removeAttribute('data-theme');
      themeClasses.forEach((cls) => document.body.classList.remove(cls));
    }
  }, [activePortalThemeId]);
  const [maintChecking, setMaintChecking] = useState(false);
  // Cửa sổ mở check-in lấy từ server (policies.check_in_window_minutes). Trước
  // đây hardcode 30 phút nên Admin đổi chính sách là cổng NV chặn lệch server.
  const [checkInWindowMinutes, setCheckInWindowMinutes] = useState(30);
  const fetchPortalMaintenance = async (): Promise<boolean | null> => {
    try {
      const m: any = await apiRequest('/public/portal-maintenance');
      const active = !!(m?.system_maintenance || m?.employee_web_maintenance);
      setPortalMaint({ active, message: String(m?.maintenance_message || '') });

      // Lịch sự kiện: bù lệch đồng hồ theo giờ server để đổi theme đúng mốc.
      const serverNow = Date.parse(String(m?.server_time || ''));
      const serverOffsetMs = Number.isFinite(serverNow) ? serverNow - Date.now() : 0;
      const gateW = Number(m?.check_in_window_minutes);
      if (Number.isFinite(gateW) && gateW > 0 && gateW <= 180) setCheckInWindowMinutes(Math.floor(gateW));
      // Áp cho TOÀN BỘ cổng NV, không chỉ riêng theme sự kiện.
      // Lần đo đầu luôn áp; các lần sau chỉ cập nhật khi lệch > 1 phút để tránh
      // reload dữ liệu liên tục vì jitter mạng vài trăm ms mỗi lần poll.
      if (Number.isFinite(serverNow)) {
        const firstMeasure = !serverClockMeasuredRef.current;
        const drift = Math.abs(serverOffsetMs - serverClockOffsetRef.current);
        serverClockOffsetRef.current = serverOffsetMs;
        serverClockMeasuredRef.current = true;
        if (firstMeasure || drift > 60_000) setServerClockOffsetMs(serverOffsetMs);
      }
      setPortalThemeNow(Date.now());
      const eventId = String(m?.event_theme || '');
      const validEventIds = new Set<string>([
        'noel', 'vietnam_culture', 'tet', 'tet_2027', 'unification_30_4',
        'children_day_1_6', 'women_day_8_3', 'national_day_2_9',
        'vietnam_women_20_10', 'halloween',
      ]);
      const startAt = m?.event_theme_start_at ? Date.parse(String(m.event_theme_start_at)) : NaN;
      const endAt = m?.event_theme_end_at ? Date.parse(String(m.event_theme_end_at)) : NaN;
      if (
        !!m?.event_theme_enabled
        && validEventIds.has(eventId)
        && Number.isFinite(startAt)
        && Number.isFinite(endAt)
        && endAt > startAt
        // Đã qua giờ kết thúc -> bỏ lịch để không tick/đếm ngược vô ích.
        && (!Number.isFinite(serverNow) || serverNow < endAt)
      ) {
        setPortalThemeSchedule({
          enabled: true,
          event: eventId as LoginThemeId,
          startAt,
          endAt,
          serverOffsetMs,
        });
      } else {
        setPortalThemeSchedule(null);
      }
      return active;
    } catch {
      // Khi offline / local dev: đồng bộ theo lịch Admin đã thiết lập (Halloween 26/10 -> 31/10)
      try {
        const localSched = localStorage.getItem('ubm_mock_admin_schedule');
        if (localSched) {
          const parsed = JSON.parse(localSched);
          if (parsed && typeof parsed.enabled === 'boolean') {
            setPortalThemeSchedule(parsed.enabled ? parsed : null);
            return null;
          }
        }
      } catch {}
      setPortalThemeSchedule({
        enabled: true,
        event: 'halloween',
        startAt: new Date('2026-10-26T01:00:00+07:00').getTime(),
        endAt: new Date('2026-10-31T23:59:00+07:00').getTime(),
        serverOffsetMs: 0,
      });
      return null;
    }
  };
  const fetchPortalMaintenanceRef = useRef(fetchPortalMaintenance);
  fetchPortalMaintenanceRef.current = fetchPortalMaintenance;
  const handleRetryMaintenance = async () => {
    setMaintChecking(true);
    try { await fetchPortalMaintenance(); } finally { setMaintChecking(false); }
  };

  // Trạng thái bảo trì: tải ngay khi mở cổng (kể cả chưa đăng nhập) để khóa kịp thời.
  useEffect(() => {
    fetchPortalMaintenanceRef.current().catch(() => null);
  }, []);
  // Đang bảo trì -> tự kiểm tra lại mỗi 30s để mở cổng ngay khi Admin tắt (khỏi cần F5).
  // Chưa đăng nhập hoặc đang có lịch sự kiện -> thăm dò mỗi 60s để nhận thay đổi mới.
  useEffect(() => {
    if (!portalMaint?.active && isLoggedIn && !portalThemeSchedule?.enabled) return;
    const delay = portalMaint?.active ? 30000 : 60000;
    const t = setInterval(() => { fetchPortalMaintenanceRef.current().catch(() => null); }, delay);
    return () => clearInterval(t);
  }, [portalMaint?.active, isLoggedIn, portalThemeSchedule?.enabled]);

  // Tick 30s để theme sự kiện trên cổng đã đăng nhập tự bật/tắt đúng giờ.
  useEffect(() => {
    if (!portalThemeSchedule?.enabled) return;
    setPortalThemeNow(Date.now());
    const t = setInterval(() => setPortalThemeNow(Date.now()), 1_000);
    return () => clearInterval(t);
  }, [
    portalThemeSchedule?.enabled,
    portalThemeSchedule?.event,
    portalThemeSchedule?.startAt,
    portalThemeSchedule?.endAt,
  ]);

  // Adjustment Request Form
  const [adjustmentData, setAdjustmentData] = useState({
    date: vnTodayStr(),
    shift: 'Ca Sáng (07:00 - 12:00)',
    type: 'QUEN_CHECKIN',
    reason: 'Quên bấm điểm danh khi vào ca do tiếp nhận hàng hóa gấp',
  });
  // Ca cần bổ sung (ngày 2 ca: phải chọn đúng ca thì HR duyệt mới cập nhật đúng)
  const [adjustShiftId, setAdjustShiftId] = useState('');
  // Ca ĐÚNG NGÀY sự cố (tải riêng theo ngày đã chọn — myShifts chỉ từ hôm nay trở
  // đi nên ngày cũ không có ca; dùng sai ca là duyệt nhầm sang ngày khác).
  const [adjDayShifts, setAdjDayShifts] = useState<any[]>([]);
  const [adjDayLoading, setAdjDayLoading] = useState(false);
  useEffect(() => {
    let alive = true;
    const d = adjustmentData.date;
    if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d)) { setAdjDayShifts([]); return; }
    setAdjDayLoading(true);
    apiRequest(`/me/schedule?fromDate=${d}&toDate=${d}`)
      .then((list: any) => {
        if (!alive) return;
        const arr = Array.isArray(list) ? list.filter((s: any) => toISODate(s.date) === d) : [];
        setAdjDayShifts(arr);
        if (adjustShiftId && !arr.some((s: any) => s.assignment_id === adjustShiftId)) setAdjustShiftId('');
      })
      .catch(() => { if (alive) setAdjDayShifts([]); })
      .finally(() => { if (alive) setAdjDayLoading(false); });
    return () => { alive = false; };
  }, [adjustmentData.date]);
  // Ảnh bằng chứng kèm phiếu bổ sung công (dataURL đã nén ≤800KB, null = chưa chọn)
  const [evidencePhoto, setEvidencePhoto] = useState<string | null>(null);
  const [evidenceBusy, setEvidenceBusy] = useState(false);
  const evidenceInputRef = useRef<HTMLInputElement | null>(null);
  // Phiếu bổ sung công của tôi (trạng thái realtime)
  const [myAdjustments, setMyAdjustments] = useState<any[]>([]);
  // Quota phiếu BÙ CÔNG NGÀY (1/tuần, tối đa 4/tháng, tuần trống cộng dồn).
  const [buCongQuota, setBuCongQuota] = useState<any | null>(null);
  // Nhịp realtime trang chủ: tự nhảy trạng thái ca (sắp tới -> đang diễn ra -> đã xong)
  const [homeNow, setHomeNow] = useState(() => Date.now());
  useEffect(() => {
    if (activeTab !== 'home') return;
    const t = setInterval(() => setHomeNow(Date.now()), 30000);
    return () => clearInterval(t);
  }, [activeTab]);
  const fetchMyAdjustments = async () => {
    try {
      const list = await apiRequest('/attendance/adjustments');
      setMyAdjustments(Array.isArray(list) ? list : []);
    } catch { /* offline */ }
    try {
      const q: any = await apiRequest('/me/bu-cong-quota');
      if (q && typeof q === 'object') setBuCongQuota(q);
    } catch { /* offline: giữ quota cũ */ }
  };
  // Khung giờ tạo phiếu 08:00–21:00 hằng ngày (giờ VN, đã bù lệch đồng hồ server).
  const ticketWindowOpen = vnHourNow() >= 8 && vnHourNow() < 21;
  const myPointsEarned = Math.max(0, Math.floor(Number((employee as any)?.adjust_points_earned) || 0));
  const myPointsSpent = Math.max(0, Math.floor(Number((employee as any)?.adjust_points_spent) || 0));
  const myPointsBalance = Math.max(0, myPointsEarned - myPointsSpent);
  // NV THỬ VIỆC không phải tích điểm để dùng bù công ngày (server cũng miễn trừ).
  const isProbationEmployee = String((employee as any)?.employment_status || '').trim().toUpperCase() === 'PROBATION';
  const buCongPointCost = isProbationEmployee ? 0 : 5;

  // Lịch kiểm tra đầu ra thử việc (Meet vấn đáp + trắc nghiệm) do HR lên lịch.
  const [probationAssessment, setProbationAssessment] = useState<any | null>(null);
  const fetchProbationAssessment = async () => {
    try {
      const d: any = await apiRequest('/me/probation-assessment');
      setProbationAssessment(d?.assessment || null);
    } catch { /* offline: giữ trạng thái cũ */ }
  };

  // Bài TEST do HR giao riêng cho mình (không được giao thì không thấy bài)
  const [myTests, setMyTests] = useState<any[]>([]);
  const [activeTestId, setActiveTestId] = useState<string | null>(null);
  const [testAnswers, setTestAnswers] = useState<number[]>([]);
  const [testLeft, setTestLeft] = useState(0);
  const [testSubmitBusy, setTestSubmitBusy] = useState(false);
  // Chặn nộp lặp: hết giờ effect bắn mỗi giây, fail mà không khóa sẽ spam POST vô hạn.
  const autoSubmitRef = useRef<string | null>(null);
  const fetchMyTests = async () => {
    try {
      const list = await apiRequest('/me/tests');
      setMyTests(Array.isArray(list) ? list : []);
    } catch { /* offline: giữ danh sách cũ */ }
  };
  const submitActiveTest = async (isAuto = false) => {
    if (!activeTestId) return;
    if (testSubmitBusy) return;
    setTestSubmitBusy(true);
    const filled = testAnswers.map(a => (a < 0 ? 0 : a));
    try {
      const res = await apiRequest(`/me/tests/${activeTestId}/submit`, {
        method: 'POST',
        body: JSON.stringify({ answers: filled }),
      });
      const r = (res as any)?.result || res;
      // Chỉ báo điểm khi server trả điểm số thật, không thì báo đã ghi nhận chung.
      if (r && Number.isFinite(Number(r.score))) {
        showToast(isAuto ? `Hết giờ — tự nộp bài! Điểm: ${r.score}/10.` : `Đã nộp bài! Điểm: ${r.score}/10 — ${r.passed ? 'Đạt' : 'Chưa đạt'}.`);
      } else {
        showToast(isAuto ? 'Hết giờ — đã tự nộp bài! Chờ HR chấm điểm.' : 'Đã nộp bài! Chờ HR chấm điểm.');
      }
      setActiveTestId(null);
      autoSubmitRef.current = null;
      await fetchMyTests();
    } catch (e: any) {
      showToast(e?.message || 'Lỗi khi nộp bài!');
    } finally {
      setTestSubmitBusy(false);
    }
  };

  // Synchronize active tab across reload (with forced registration guard for official staff)
  useEffect(() => {
    if (activeTab) {
      localStorage.setItem('ubm_emp_active_tab', activeTab);
    }
  }, [activeTab]);

  // Khóa cứng chu kỳ PIN: dính gate PIN_CHANGE_REQUIRED ở BẤT KỲ API nào (kể cả
  // giữa phiên, VD sang tháng mới) -> quăng toàn bộ cổng về màn đổi PIN, khóa
  // mọi chức năng cho tới khi NV đặt PIN mới xong. Backend đã chặn request.
  useEffect(() => {
    onPinLockRequired(() => {
      setMustChangePin(true);
      setIsLoggedIn(false);
      setNewPin('');
      setConfirmPin('');
      setOldPinInput('');
      setLoginError('🔒 Tài khoản của bạn chưa đổi mã PIN mới theo chu kỳ! Toàn bộ chức năng tạm thời bị KHÓA — vui lòng đặt mã PIN mới (đúng 6 số, khác PIN cũ) để mở khóa hệ thống.');
    });
    return () => onPinLockRequired(null);
  }, []);

  useEffect(() => {
    if (getAuthToken()) {
      if (employee?.employee_id) {
        loadEmployeeData(employee.employee_id);
      }
      fetchMyProfile();
    }
  }, []);

  // Tải TƯƠI lịch của chính mình cho tab Đổi ca: hôm nay → +60 ngày (không phụ
  // thuộc tab Lịch đã mở hay chưa). Tránh ô chọn ca trống oan khi vừa đăng nhập,
  // lần tải trước lỗi mạng, hoặc HR vừa xếp/phát hành lịch xong.
  const loadMySwapShifts = async () => {
    if (!employee?.employee_id) return;
    setSwapShiftsLoading(true);
    try {
      const today = vnTodayStr();
      const res = await apiRequest(`/me/schedule?fromDate=${today}&toDate=${vnDateAdd(60, today)}`);
      if (!Array.isArray(res)) return;
      const fresh = dedupeShifts(res);
      // Chỉ thay phần TƯƠNG LAI; giữ ca quá khứ đang có cho Dữ liệu công.
      setSchedRangeShifts((prev) => {
        const keepPast = (prev || []).filter((s: any) => {
          const d = toISODate(s?.date);
          return !!d && d < today;
        });
        return dedupeShifts([...keepPast, ...fresh]);
      });
    } catch { /* mất mạng: giữ danh sách đang có, nhịp 45s sẽ tự thử lại */ }
    finally { setSwapShiftsLoading(false); }
  };

  // Bài TEST: tải khi mở tab + đếm ngược tự nộp khi hết giờ
  useEffect(() => {
    if (activeTab === 'test_exam' || activeTab === 'test_training') fetchMyTests();
    if (activeTab === 'swap_shift') fetchMySwaps();
    // Mở tab đổi ca: tải mới lịch để luôn đầy đủ ca (kể cả ca HR vừa xếp còn
    // nháp) — trước đây chỉ tải dải tuần sau nên dễ thiếu ca tuần này/tuần xa.
    if ((activeTab === 'swap_shift' || activeTab === 'swap_emergency') && employee?.employee_id) {
      loadEmployeeData(employee.employee_id);
      void loadMySwapShifts();
    }
    // Lịch kiểm tra đầu ra: tải lại khi mở trang chủ / lịch / thi (luôn tươi).
    if (activeTab === 'home' || activeTab === 'schedule' || activeTab === 'test_exam' || activeTab === 'test_training') {
      fetchProbationAssessment();
    }
    // Trạng thái kích hoạt báo nghỉ khẩn (NV thử việc): mở tab là kiểm tra lại.
    if (activeTab === 'swap_emergency') fetchEmergencyStatus();
    if (activeTab === 'adjustment' || activeTab === 'emergency_adjust') {
      fetchMyAdjustments();
      const t = setInterval(fetchMyAdjustments, 15000);
      return () => clearInterval(t);
    }
    // Điểm danh/lịch: tải mới mỗi lần mở để trạng thái (vắng/khóa/bị thu hồi do GPS...)
    // luôn khớp server — không giữ trạng thái cũ (VD: vẫn hiện "đang làm" dù đã bị xóa).
    if ((activeTab === 'attendance' || activeTab === 'schedule') && employee?.employee_id) {
      loadEmployeeData(employee.employee_id);
    }
  }, [activeTab]);

  // Tab Điểm danh: tick 5 giây để nút VÀO CA mở đúng cổng (trước ca 30 phút) và
  // nút RA CA tự bấm được đúng giờ tan ca — không cần tải lại trang.
  useEffect(() => {
    if (activeTab !== 'attendance') return;
    setAttNow(Date.now());
    const t = setInterval(() => setAttNow(Date.now()), 5000);
    return () => clearInterval(t);
  }, [activeTab]);
  useEffect(() => {
    if (!activeTestId) {
      autoSubmitRef.current = null;
      return;
    }
    if (testLeft <= 0) {
      // Hết giờ chỉ tự nộp 1 lần/bài — fail thì chờ NV bấm nộp tay, không spam POST.
      if (autoSubmitRef.current !== activeTestId) {
        autoSubmitRef.current = activeTestId;
        submitActiveTest(true);
      }
      return;
    }
    const t = setTimeout(() => setTestLeft(s => s - 1), 1000);
    return () => clearTimeout(t);
  }, [activeTestId, testLeft]);

  const showToast = (msg: string) => {
    // Mọi thông báo hiển thị cho nhân viên đều phải là tiếng Việt, kể cả khi
    // server/API trả về mã lỗi hoặc câu tiếng Anh.
    setToastMsg(toVietnameseErrorMessage(msg));
    setTimeout(() => setToastMsg(null), 3500);
  };

  const fetchMyProfile = async () => {
    try {
      const data = await apiRequest('/me');
      if (data.employee) {
        setEmployee(data.employee);
        localStorage.setItem('ubm_emp_data', JSON.stringify(data.employee));
      }
      setIsLoggedIn(true);
      await loadEmployeeData(data.employee?.employee_id || employee?.employee_id);
    } catch (err: any) {
      const code = getErrorCode(err);
      const msg = (err?.message || '').toLowerCase();
      // Only force logout if token is explicitly rejected (401 / expired), not on network sleep
      if (code === 'SESSION_EXPIRED' || code === 'UNAUTHORIZED' || code === 'TOKEN_EXPIRED'
        || msg.includes('401') || msg.includes('unauthorized') || msg.includes('hết hạn') || msg.includes('không hợp lệ')) {
        handleLogout();
      }
    }
  };

  // Gộp các lần gọi loadEmployeeData trùng nhau (mount + fetchMyProfile + socket
  // onConnect + đổi tab). Trước đây mỗi lần gọi tạo thêm 4 request song song.
  const loadInFlightRef = useRef<Promise<void> | null>(null);
  const loadEmployeeData = async (empId?: string, force = false): Promise<void> => {
    if (loadInFlightRef.current) {
      if (!force) return loadInFlightRef.current;
      // Sau khi ghi (check-in/gửi phiếu) cần dữ liệu mới: đợi lần đang chạy xong
      // rồi tải lại, tránh trả về snapshot cũ.
      try { await loadInFlightRef.current; } catch { /* lần mới sẽ thử lại */ }
    }
    const run = (async () => {
    try {
      let fails = 0;
      // 4 nhóm độc lập bắn SONG SONG (trước await nối tiếp + 30 request attendance).
      // Dùng ngày VN (đã bù lệch đồng hồ server) để bao trọn ca hôm nay và 60 ngày tới.
      const toDate = vnTodayStr();
      const fromDate = vnDateAdd(-29, toDate);
      const toFuture = vnDateAdd(60, toDate);
      const [shifts, notifs, attRange, colleagues, , branchCfg] = await Promise.all([
        apiRequest(`/me/schedule?fromDate=${fromDate}&toDate=${toFuture}`).catch(() => { fails++; return null; }),
        apiRequest('/me/notifications').catch(() => { fails++; return []; }),
        apiRequest(`/me/attendance?fromDate=${fromDate}&toDate=${toDate}`).catch(() => { fails++; return null; }),
        apiRequest('/me/colleagues').catch(() => { fails++; return []; }),
        refreshWeeklyOffStatus(),
        apiRequest('/me/branch').catch(() => { fails++; return null; }),
      ]);
      if (branchCfg) setBranchInfo(branchCfg);
      // CHỈ thay danh sách ca khi server trả mảng hợp lệ. Trước đây lỗi mạng /
      // backend restart giữa phiên trả [] -> xóa sạch ca đang có -> trang chủ báo
      // "không có ca" oan cho tới lần tải sau. Giữ dữ liệu cũ khi lỗi.
      // applyShiftsFromServer đồng bộ cả tab Lịch (dải -29..+60 ngày bao trùm mọi
      // tuần đang xem) để ca vừa xóa/đổi từ Admin không còn "bóng ma" ở nơi khác,
      // kể cả khi NV đang đứng ở tab khác chứ không mở tab Lịch.
      if (Array.isArray(shifts)) applyShiftsFromServer(shifts);
      // Hộp thư chỉ hiện thông báo liên quan NV này: giữ tin đích danh mình +
      // tin chung (lịch, PIN, OFF, marketing); tin ALL dạng feed sự kiện của NV
      // khác (người khác check-in/test/...) thì ẩn. Backend vẫn lưu ALL để cổng
      // quản trị xem lịch sử; Sheets giữ nguyên.
      let meId = String(empId || '');
      let meCode = '';
      let meName = '';
      try {
        const raw = localStorage.getItem('ubm_emp_data');
        const me = raw ? JSON.parse(raw) : (employee || null);
        meId = String((me as any)?.employee_id || meId || '');
        meCode = String((me as any)?.employee_code || '');
        meName = String((me as any)?.full_name || '');
      } catch { /* giữ empId */ }
      const FEED_TYPES = new Set(['emp.checkin', 'emp.checkout', 'emp.leave', 'emp.swap', 'emp.pin', 'emp.test', 'emp.adjustment', 'emp.payslip']);
      const normTxt = (s: any) => String(s || '').toLowerCase();
      const mentionsMe = (n: any) => {
        const t = normTxt(`${n.title || ''} ${n.summary || ''}`);
        return (!!meId && t.includes(normTxt(meId))) ||
          (!!meCode && t.includes(normTxt(meCode))) ||
          (!!meName && meName.trim().length >= 2 && t.includes(normTxt(meName)));
      };
      const cleanNotifs = (Array.isArray(notifs) ? notifs : []).filter((n: any) => {
        if (!n) return false;
        // CHECKIN_REMINDER là thông báo nghiệp vụ chính thức (1 ca = 1 lần) -> giữ.
        // Chỉ dọn các thông báo "nhắc ..." cũ không có type chuẩn (rác từng gửi).
        if (n.type !== 'CHECKIN_REMINDER' &&
          /nhắc.*(?:check-?in|điểm danh)/i.test(`${n.title || ''} ${n.summary || ''}`)) return false;
        if (n.recipient_id && n.recipient_id !== 'ALL' && n.recipient_id !== meId) return false;
        if (String(n.recipient_id || '') !== 'ALL') return true;
        if (!FEED_TYPES.has(String(n.type || ''))) return true;
        return mentionsMe(n);
      });
      setNotifications(cleanNotifs);
      const attEvents: any[] = Array.isArray(attRange) ? attRange : [];

      // Ngày VN (UTC+7) + so ngày VN của sự kiện (server lưu client_time UTC ISO):
      // dùng ngày UTC sẽ lệch 00:00–07:00 VN, reload báo chưa check-in dù vừa điểm danh.
      const vnDayOf = (iso?: string) => {
        const t = new Date(iso || '').getTime();
        if (!Number.isFinite(t)) return '';
        return new Date(t + 7 * 3_600_000).toISOString().split('T')[0];
      };
      const today = vnTodayStr();
      const todayCheckIn = attEvents.find((e: any) => e.type === 'CHECK_IN' && vnDayOf(e.client_time) === today);
      const todayCheckOut = attEvents.find((e: any) => e.type === 'CHECK_OUT' && vnDayOf(e.client_time) === today);
      const inTimeStr = todayCheckIn?.client_time ? new Date(todayCheckIn.client_time).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', year: 'numeric' }) : undefined;
      const outTimeStr = todayCheckOut?.client_time ? new Date(todayCheckOut.client_time).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', year: 'numeric' }) : undefined;
      setMyAttendanceHistory(attEvents);
      setTodayAttendance({
        checkedIn: !!todayCheckIn,
        checkedOut: !!todayCheckOut,
        inTime: inTimeStr,
        outTime: outTimeStr,
        checkInTime: inTimeStr,
        checkOutTime: outTimeStr,
        receipt: todayCheckIn,
      });

      setBranchColleagues(colleagues);
      // Lịch kiểm tra đầu ra thử việc (banner Meet + Quiz luôn tươi theo realtime)
      fetchProbationAssessment().catch(() => null);
      // Phiếu đổi ca chờ xác nhận (banner realtime)
      fetchMySwaps().catch(() => null);
      // Mất mạng toàn bộ -> báo rõ đang xem dữ liệu cũ, không im lặng
      setDataStale(fails >= 4);
    } catch (err) {
      console.error(err);
    }
    })();
    let tracked: Promise<void>;
    tracked = run.finally(() => {
      if (loadInFlightRef.current === tracked) loadInFlightRef.current = null;
    });
    loadInFlightRef.current = tracked;
    return tracked;
  };

  const [checkingStatus, setCheckingStatus] = useState<'IDLE' | 'CHECKING' | 'ACTIVE' | 'ERROR'>('IDLE');

  const handlePhoneLogin = async (phoneToLogin = loginPhone, pinToLogin = loginPin) => {
    const cleaned = phoneToLogin.replace(/[\s\-\.\(\)]/g, '');
    // Chấp nhận 3 kiểu: 0946914474 (10 số) / 946914474 (9 số, thiếu 0) / 84946914474 (84...).
    // Server chuẩn hóa về 1 mối nên kiểu nào cũng hợp lệ.
    if (cleaned.length < 9 || cleaned.length > 12) {
      setCheckingStatus('ERROR');
      setLoginError('Vui lòng nhập số điện thoại (9-11 chữ số, ví dụ 0946914474)!');
      return;
    }
    const pin = (pinToLogin || '').trim();
    if (!/^\d{6}$/.test(pin)) {
      setCheckingStatus('ERROR');
      setLoginError('Vui lòng nhập mã PIN đúng 6 chữ số!');
      return;
    }

    setLoading(true);
    setCheckingStatus('CHECKING');
    setLoginError(null);
    try {
      const res = await apiRequest('/auth/employee/phone-login', {
        method: 'POST',
        body: JSON.stringify({ phone: cleaned, pin }),
      });

      setCheckingStatus('ACTIVE');
      setAuthToken(res.token);
      if (res.refreshToken) {
        try { localStorage.setItem('ubm_emp_refresh', res.refreshToken); } catch {}
      }
      if (res.mustChangePin) {
        // PIN khởi tạo — bắt đổi trước khi vào cổng
        setMustChangePin(true);
        setNewPin('');
        setConfirmPin('');
        setLoginError(null);
        return;
      }
      await finishLogin(res);
    } catch (err: any) {
      const code = getErrorCode(err);
      if (code === 'ACCOUNT_NOT_FOUND') {
        setCheckingStatus('ERROR');
        setLoginError(`Số điện thoại ${cleaned} chưa tồn tại trên Google Sheets Master. Vui lòng liên hệ HR để nộp hồ sơ.`);
      } else if (code === 'PIN_NOT_SET') {
        setCheckingStatus('ERROR');
        setLoginError(`Tài khoản ${cleaned} chưa được cấp mã PIN. Vui lòng liên hệ HR để nhận mã PIN đăng nhập!`);
      } else if (code === 'INVALID_PIN') {
        setCheckingStatus('ERROR');
        setLoginError('Mã PIN không đúng! Nhập lại mã PIN 6 số của bạn. Nếu quên, hỏi HR xem lại mã PIN hiện tại.');
      } else if (code === 'DUPLICATE_PHONE_NEEDS_HR') {
        setCheckingStatus('ERROR');
        setLoginError(`Số điện thoại ${cleaned} bị trùng lặp trên 2 hồ sơ khác nhau. Cần gặp HR để đối soát thông tin.`);
      } else if (code === 'SHEETS_LOADING') {
        setCheckingStatus('ERROR');
        setLoginError('⏳ Hệ thống vừa khởi động, đang tải dữ liệu (khoảng 30 giây). Vui lòng đợi rồi bấm ĐĂNG NHẬP lại — tài khoản của bạn vẫn còn, KHÔNG cần tạo lại!');
      } else if (code === 'SHEETS_UNAVAILABLE') {
        setCheckingStatus('ERROR');
        setLoginError('⚠️ Máy chủ tạm thời không đọc được dữ liệu. Vui lòng báo HR/Admin kiểm tra, không tạo lại tài khoản.');
      } else {
        setCheckingStatus('ERROR');
        setLoginError(toVietnameseErrorMessage(err?.message, 'Đăng nhập thất bại. Vui lòng thử lại!'));
      }
    } finally {
      setLoading(false);
    }
  };

  const finishLogin = async (res: any) => {
    setMustChangePin(false);
    setEmployee(res.employee);
    localStorage.setItem('ubm_emp_data', JSON.stringify(res.employee));
    setIsLoggedIn(true);
    showToast(`Đăng nhập thành công vào cổng ${res.stage === 'PROBATION' ? 'Thử việc' : 'Chính thức'}!`);
    await loadEmployeeData(res.employee.employee_id);
    // Đăng nhập xong kiểm tra bảo trì ngay để khóa kịp nếu Admin vừa bật.
    await fetchPortalMaintenance().catch(() => null);
  };

  // Bước 1 login mới (không nút Tiếp tục): SĐT có tồn tại trong CSDL không.
  const handleCheckPhone = async (phoneToCheck: string): Promise<boolean> => {
    const cleaned = phoneToCheck.replace(/[\s\-\.\(\)]/g, '');
    setLoginPhone(phoneToCheck);
    try {
      const res = await apiRequest('/auth/employee/check-phone', {
        method: 'POST',
        body: JSON.stringify({ phone: cleaned }),
      });
      return (res as any)?.exists === true;
    } catch (err: any) {
      throw new Error(premiumErrorText(err, cleaned));
    }
  };

  // Premium 3-step login: verify thật qua API, ném lỗi để UI rung + đỏ (không vào success).
  const premiumResRef = useRef<any>(null);
  const premiumErrorText = (err: any, cleaned: string): string => {
    const code = String(err?.code || err?.message || '');
    if (/ACCOUNT_LOCKED/.test(code)) return '🔒 Tài khoản này đã bị khóa! Mã PIN đã bị vô hiệu hóa trên hệ thống. Không thể đăng nhập lại.';
    if (/ACCOUNT_NOT_FOUND/.test(code)) return `Số ${cleaned} chưa tồn tại trên Master. Liên hệ HR để nộp hồ sơ.`;
    if (/PIN_NOT_SET/.test(code)) return `Tài khoản ${cleaned} chưa được cấp PIN. Liên hệ HR để nhận mã!`;
    if (/INVALID_PIN/.test(code)) return 'Mã PIN chưa đúng! Kiểm tra lại hoặc hỏi HR xem lại mã hiện tại.';
    if (/DUPLICATE_PHONE_NEEDS_HR/.test(code)) return `SĐT ${cleaned} bị trùng 2 hồ sơ. Gặp HR để đối soát.`;
    if (/SHEETS_LOADING/.test(code)) return '⏳ Hệ thống vừa khởi động, đang tải dữ liệu (~30s). Đợi rồi thử lại!';
    if (/SHEETS_UNAVAILABLE/.test(code)) return '⚠️ Máy chủ tạm không đọc được dữ liệu. Báo HR/Admin kiểm tra.';
    return err?.message || 'Đăng nhập thất bại. Thử lại!';
  };
  const handlePremiumLogin = async (phoneToLogin: string, pinToLogin: string) => {
    const cleaned = phoneToLogin.replace(/[\s\-\.\(\)]/g, '');
    setLoginPhone(phoneToLogin);
    setLoginPin(pinToLogin);
    setCheckingStatus('CHECKING');
    setLoginError(null);
    try {
      const res = await apiRequest('/auth/employee/phone-login', {
        method: 'POST',
        body: JSON.stringify({ phone: cleaned, pin: (pinToLogin || '').trim() }),
      });
      setAuthToken(res.token);
      if (res.refreshToken) {
        try { localStorage.setItem('ubm_emp_refresh', res.refreshToken); } catch {}
      }
      if (res.mustChangePin) {
        // Không vào success — chuyển sang màn đổi PIN bắt buộc.
        setEmployee(res.employee || null);
        setNewPin('');
        setConfirmPin('');
        setOldPinInput('');
        setMustChangePin(true);
        setIsLoggedIn(false);
        setLoginError('🔑 Tài khoản của bạn chưa đổi mã PIN mới! Vui lòng đổi PIN để vào hệ thống.');
        const e: any = new Error('MUST_CHANGE_PIN');
        e.code = 'MUST_CHANGE_PIN';
        throw e;
      }
      // Giữ kết quả, chờ success animation xong mới vào cổng.
      premiumResRef.current = res;
      setCheckingStatus('ACTIVE');
    } catch (err: any) {
      if (getErrorCode(err) === 'MUST_CHANGE_PIN') throw err;
      setCheckingStatus('ERROR');
      const msg = premiumErrorText(err, cleaned);
      setLoginError(msg);
      throw new Error(msg);
    }
  };
  const handlePremiumSuccess = async () => {
    const res = premiumResRef.current;
    premiumResRef.current = null;
    if (!res) return;
    await finishLogin(res);
  };

  const handleChangePin = async () => {
    // Sau reload loginPin đã mất -> lấy PIN cũ từ ô nhập tay (bắt buộc nhập lại).
    // PIN cũ chấp nhận 4-8 số (tài khoản legacy đổi lần cuối), PIN mới bắt buộc đúng 6 số.
    const effectiveOld = (loginPin.trim() || oldPinInput.trim());
    if (!/^\d{4,8}$/.test(effectiveOld)) {
      setLoginError('Vui lòng nhập mã PIN cũ hiện tại!');
      return;
    }
    if (!/^\d{6}$/.test(newPin)) {
      setLoginError('Mã PIN mới phải đúng 6 chữ số!');
      return;
    }
    if (newPin !== confirmPin) {
      setLoginError('Xác nhận mã PIN chưa khớp! Vui lòng nhập lại.');
      return;
    }
    if (newPin === effectiveOld) {
      setLoginError('Mã PIN mới phải khác mã PIN cũ hiện tại!');
      return;
    }
    setLoading(true);
    setLoginError(null);
    try {
      await apiRequest('/auth/employee/change-pin', {
        method: 'POST',
        body: JSON.stringify({ oldPin: effectiveOld, newPin }),
      });
      showToast('🎉 Đổi mã PIN thành công! Đây là mã PIN riêng của bạn, không chia sẻ cho người khác.');
      setLoginPin(newPin);
      // Xóa ô PIN mới/xác nhận để trình duyệt không giữ/gi autofill mã cũ.
      setNewPin('');
      setConfirmPin('');
      setOldPinInput('');
      // Token hiện tại đã bị thu hồi (version tăng) -> đăng nhập lại bằng PIN mới
      setAuthToken('');
      setMustChangePin(false);
      await handlePhoneLogin(loginPhone, newPin);
    } catch (err: any) {
      const code = getErrorCode(err);
      if (code === 'SAME_PIN') {
        setLoginError('Mã PIN mới phải khác mã PIN cũ hiện tại!');
      } else {
        setLoginError(code === 'INVALID_PIN'
          ? 'Mã PIN hiện tại không đúng!'
          : toVietnameseErrorMessage(err?.message, 'Đổi mã PIN thất bại. Vui lòng thử lại!'));
      }
    } finally {
      setLoading(false);
    }
  };

  // Không tự động đăng nhập (bảo mật PIN): người dùng bấm nút ĐĂNG NHẬP.
  useEffect(() => {
    const cleaned = loginPhone.replace(/[\s\-\.\(\)]/g, '');
    if (cleaned.length < 9) {
      setCheckingStatus('IDLE');
      setLoginError(null);
    }
  }, [loginPhone]);


  const handleLogout = () => {
    setAuthToken('');
    setIsLoggedIn(false);
    setEmployee(null);
    setPayslipUnlocked(false);
    setLoginPin('');
    setMustChangePin(false);
    setNewPin('');
    setConfirmPin('');
    setOldPinInput('');
    setActiveTab('home');
    localStorage.removeItem('ubm_emp_data');
    localStorage.removeItem('ubm_emp_token');
    localStorage.removeItem('ubm_emp_refresh');
    localStorage.removeItem('ubm_emp_active_tab');
  };

  // Refs chống stale-closure cho socket realtime (đặt sau loadEmployeeData).
  const loadEmployeeDataRef = useRef(loadEmployeeData);
  loadEmployeeDataRef.current = loadEmployeeData;

  // Khi vừa đo được lệch đồng hồ server (VD máy khách sai ngày), tải lại lịch
  // theo đúng ngày VN + làm mới tab Lịch tuần — tránh giữ dải ngày đã tải sai.
  const clockReloadedRef = useRef(false);
  useEffect(() => {
    if (!serverClockOffsetMs) return;
    if (clockReloadedRef.current) return;
    clockReloadedRef.current = true;
    if (isLoggedIn && employee?.employee_id) {
      loadEmployeeDataRef.current(employee.employee_id).catch(() => null);
      setSchedRefresh(k => k + 1);
    }
  }, [serverClockOffsetMs]);
  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;

  // =========================================================================
  // LƯỚI AN TOÀN CHO LỊCH: ngoài socket, tự đồng bộ ca định kỳ + khi điện thoại
  // mở lại màn hình / có mạng lại / chuyển tab. Socket có thể chết khi khóa máy,
  // mạng 4G chập chờn hoặc backend restart — không được để cổng NV hiển thị lịch
  // cũ (ca vừa xếp không thấy / ca đã xóa vẫn còn) tới khi người dùng F5.
  // Chỉ 1 request nhẹ /me/schedule, lỗi thì GIỮ dữ liệu cũ (không xóa ca).
  // =========================================================================
  useEffect(() => {
    if (!isLoggedIn) return;
    let stopped = false;
    let inFlight = false;
    const refreshShifts = async () => {
      if (stopped || inFlight || !getAuthToken()) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      inFlight = true;
      try {
        const res = await apiRequest(
          `/me/schedule?fromDate=${vnDateAdd(-29)}&toDate=${vnDateAdd(60)}`
        );
        if (stopped || !Array.isArray(res)) return;
        applyShiftsFromServer(res);
      } catch { /* mất mạng: giữ nguyên lịch đang hiển thị */ } finally {
        inFlight = false;
      }
    };
    const onWake = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      refreshShifts();
    };
    const timer = setInterval(refreshShifts, 45_000);
    document.addEventListener('visibilitychange', onWake);
    window.addEventListener('focus', onWake);
    window.addEventListener('online', onWake);
    refreshShifts();
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onWake);
      window.removeEventListener('focus', onWake);
      window.removeEventListener('online', onWake);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoggedIn, serverClockOffsetMs]);

  // KHỐI VĂN PHÒNG: lưới an toàn đồng bộ — ngoài Socket.IO, tự tải lại dữ liệu
  // (lịch, điểm danh, công, lương, phiếu) định kỳ 45s và khi mở lại app / có mạng.
  useEffect(() => {
    const isOfficeGroup = String((employee as any)?.group || '').toUpperCase() === 'VAN_PHONG';
    if (!isLoggedIn || !isOfficeGroup) return;
    let stopped = false;
    const bump = () => {
      if (stopped || (typeof document !== 'undefined' && document.visibilityState === 'hidden')) return;
      setSchedRefresh((k) => k + 1);
    };
    const timer = setInterval(bump, 45_000);
    document.addEventListener('visibilitychange', bump);
    window.addEventListener('focus', bump);
    window.addEventListener('online', bump);
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', bump);
      window.removeEventListener('focus', bump);
      window.removeEventListener('online', bump);
    };
  }, [isLoggedIn, employee?.group]);

  const fetchMySwapsRef = useRef(fetchMySwaps);
  fetchMySwapsRef.current = fetchMySwaps;
  const fetchMyAdjustmentsRef = useRef(fetchMyAdjustments);
  fetchMyAdjustmentsRef.current = fetchMyAdjustments;
  const fetchBankChangeRequestRef = useRef(fetchBankChangeRequest);
  fetchBankChangeRequestRef.current = fetchBankChangeRequest;
  const fetchMyTestsRef = useRef(fetchMyTests);
  fetchMyTestsRef.current = fetchMyTests;
  const fetchProbationAssessmentRef = useRef(fetchProbationAssessment);
  fetchProbationAssessmentRef.current = fetchProbationAssessment;
  const fetchEmergencyStatusRef = useRef(fetchEmergencyStatus);
  fetchEmergencyStatusRef.current = fetchEmergencyStatus;
  const fetchReRegStatusRef = useRef(fetchReRegStatus);
  fetchReRegStatusRef.current = fetchReRegStatus;
  const loadReRegRef = useRef(loadReReg);
  loadReRegRef.current = loadReReg;
  const refreshWeeklyOffStatusRef = useRef<(() => Promise<any>) | null>(null);
  const loadProbationOffRef = useRef<(() => Promise<any>) | null>(null);
  const handleLogoutRef = useRef(handleLogout);
  handleLogoutRef.current = handleLogout;
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const empIdRef = useRef<string | undefined>(undefined);
  empIdRef.current = employee?.employee_id;
  const employeeRef = useRef<any>(null);
  employeeRef.current = employee;

  // Realtime Socket.IO: lịch/HR đổi gì là app NV cập nhật tức thì (debounce 1s).
  useEffect(() => {
    if (!isLoggedIn) return;
    const token = getAuthToken();
    if (!token) return;
    let socket: Socket | null = null;
    // Chống vòng lặp refresh-reconnect socket khi token thật sự bị thu hồi.
    let socketAuthRetries = 0;
    let socketAuthRetrying = false;
    // Gom sự kiện realtime: tối đa 1 lần tải nặng mỗi 2.5s thay vì mỗi check-in
    // của mọi nhân viên / mỗi GPS ping / mỗi thông báo đều full reload.
    const FULL_RELOAD_MIN_GAP_MS = 2500;
    let timer: any = null;
    let running = false;
    let pending = false;
    let pendingEntity: string | undefined;
    let lastRunAt = 0;
    const runReload = async (entity?: string) => {
      await loadEmployeeDataRef.current(empIdRef.current, true);
      await fetchMySwapsRef.current().catch(() => null);
      // Kết quả duyệt phiếu công: tải lại ngay
      if (!entity || entity === 'adjustments' || entity === 'attendance' || entity === 'all' || activeTabRef.current === 'adjustment' || activeTabRef.current === 'emergency_adjust') {
        await fetchMyAdjustmentsRef.current().catch(() => null);
      }
      // Bài test / Đào tạo: tải lại ngay
      if (!entity || entity === 'tests' || entity === 'probationAssessment' || entity === 'all' || activeTabRef.current === 'test_exam' || activeTabRef.current === 'test_training') {
        await fetchMyTestsRef.current().catch(() => null);
        await fetchProbationAssessmentRef.current().catch(() => null);
      }
      // Lịch nghỉ / OFF tuần / OFF thử việc
      if (!entity || entity === 'leaves' || entity === 'all' || activeTabRef.current === 'leave') {
        await refreshWeeklyOffStatusRef.current?.().catch(() => null);
        await loadProbationOffRef.current?.().catch(() => null);
      }
      // Yêu cầu đổi STK ngân hàng
      if (!entity || entity === 'bank_change' || entity === 'employees' || entity === 'all' || activeTabRef.current === 'profile') {
        await fetchBankChangeRequestRef.current().catch(() => null);
      }
      // FIX publish mẫu không tới NV: phiếu lương chỉ load khi bấm "Xem",
      // realtime về chỉ reload lịch/thông báo nên NV đã mở khóa vẫn thấy trống.
      // Tự tải lại phiếu khi đã mở khóa để Realtime 100% với Kế toán.
      if (payslipUnlockedRef.current && (!entity || entity === 'payslips' || entity === 'payroll' || entity === 'notifications' || entity === 'all')) {
        try {
          const slips = await apiRequest('/me/payslips');
          const arr = Array.isArray(slips) ? slips : [];
          const prevIds = new Set((payslipsRef.current || []).map((s: any) => s.item_id));
          const hasNew = arr.some((s: any) => !prevIds.has(s.item_id) || s.status === 'PUBLISHED');
          setPayslips(arr);
          if (hasNew && arr.length > (payslipsRef.current || []).length) {
            showToastRef.current('💰 Kế toán vừa phát hành phiếu lương mới cho bạn! Mở mục Thông báo & Lương để kiểm tra.');
          }
        } catch { /* giữ phiếu cũ khi offline */ }
      }
    };
    const reload = (entity?: string, payload?: any, immediate = false) => {
      // Lọc sự kiện KHÔNG liên quan tới chính nhân viên này — trước đây mỗi lượt
      // check-in của đồng nghiệp / mỗi thông báo feed đều khiến toàn bộ NV tải lại.
      if (entity === 'me') return; // write cá nhân: luồng submit đã tự cập nhật
      if (entity === 'notifications') return; // notification.created xử lý riêng
      if (entity === 'attendance' || entity === 'office-attendance') {
        const actor = payload?.data?.employeeId || payload?.data?.employee_id;
        if (actor && empIdRef.current && String(actor) !== String(empIdRef.current)) return;
      }
      // Phiếu bù công / nghỉ Văn Phòng chỉ ảnh hưởng đúng nhân viên đó —
      // không bắt toàn bộ nhân viên tải lại khi HR duyệt phiếu của người khác.
      if (entity === 'office-adjustments' || entity === 'office-leaves') {
        const actor = payload?.data?.employeeId || payload?.data?.employee_id;
        if (actor && empIdRef.current && String(actor) !== String(empIdRef.current)) return;
      }
      // Lương tài xế đồng bộ realtime: chỉ máy của ĐÚNG tài xế vừa có thao tác
      // tải lại (tránh mọi nhân viên reload mỗi lần tài xế check-in).
      if (entity === 'evPayroll') {
        const target = payload?.data?.driverId || payload?.data?.employeeId || payload?.data?.driver_id;
        if (target && empIdRef.current && String(target) !== String(empIdRef.current)) return;
        // Tài xế đang mở app: nạp lại hồ sơ + tab Thu nhập ngay (DriverPortal
        // nhận refreshKey), không chờ vòng poll 30–90 giây.
        setSchedRefresh(k => k + 1);
      }
      // Dữ liệu vừa đổi: bỏ cache đọc ngắn hạn để chắc chắn thấy bản mới.
      clearApiCache();
      pending = true;
      pendingEntity = entity ?? pendingEntity;
      if (running || timer) return;
      const wait = immediate ? 0 : Math.max(120, FULL_RELOAD_MIN_GAP_MS - (Date.now() - lastRunAt));
      timer = setTimeout(async () => {
        timer = null;
        if (!pending) return;
        running = true;
        const ent = pendingEntity;
        pending = false;
        pendingEntity = undefined;
        try { await runReload(ent); } catch { /* lần sau */ } finally {
          running = false;
          lastRunAt = Date.now();
          if (pending) reload(pendingEntity);
        }
      }, wait);
    };
    try {
      const base = getApiBase();
      // Realtime có bảo vệ: backoff reconnect + tự ngắt sau nhiều lỗi liên tiếp
      // (sai địa chỉ máy chủ / server ngủ) để khỏi spam lỗi WebSocket vô hạn.
      socket = connectRealtime(base, token, {
        onConnect: () => {
          // Nối lại thành công (kể cả sau khi tự gia hạn token) — xả bộ đếm lỗi auth.
          socketAuthRetries = 0;
          reload(undefined, undefined, true);
        },
        onGiveUp: () => {
          console.warn(
            `[Socket.IO] Không nối được realtime tới ${base} sau nhiều lần thử (địa chỉ máy chủ sai / server đang ngủ / mạng chặn websocket). Đã tạm dừng thử lại — bấm "đổi máy chủ" dưới màn hình đăng nhập nếu cần. Dữ liệu vẫn tải được khi mở tab.`
          );
          showToastRef.current('📡 Không kết nối được realtime — app sẽ tự thử nối lại mỗi phút, dữ liệu vẫn tải khi bạn mở từng tab. Kiểm tra địa chỉ máy chủ nếu lỗi kéo dài!');
        },
        onAuthError: () => {
          // Access token hết hạn khi socket tự nối lại (TTL 2h, mất sóng về lại):
          // gia hạn im lặng rồi nối lại với token mới — giữ phiên, realtime không
          // lặng lẽ chết đến khi F5 (trước đây không xử lý, realtime tắt ngấm).
          if (!socketAuthRetrying && socketAuthRetries < 3) {
            socketAuthRetries += 1;
            socketAuthRetrying = true;
            tryRefreshSession()
              .then(r => {
                socketAuthRetrying = false;
                if (r === 'ok' && socket) {
                  socket.auth = { token: getAuthToken() };
                  try { socket.connect(); } catch { /* lần sau */ }
                }
              })
              .catch(() => {
                socketAuthRetrying = false;
              });
          }
        },
      });

      // 1. Phổ quát các thay đổi dữ liệu theo entity
      socket.on('data:updated', (p: any) => {
        const entity = p?.entity;
        // Giọng đọc SaydiVoice vừa tạo xong sau khi thông báo đã phát: tải lại
        // riêng danh sách hộp thư để hiện nút "Nghe thông báo" ngay.
        if (entity === 'notifications' && String(p?.data?.action || '') === 'audio-ready') {
          apiRequest('/me/notifications')
            .then(list => { if (Array.isArray(list)) setNotifications(list); })
            .catch(() => null);
          return;
        }
        // Sự kiện cá nhân / thông báo: luồng submit + notification.created lo;
        // tránh full reload toàn cổng cho mỗi lần đọc thông báo hay tự cập nhật hồ sơ.
        if (entity === 'me' || entity === 'notifications') return;
        // Check-in/out của đồng nghiệp khác: bản đồ đã nhận 'attendance.recorded'
        // theo chi nhánh, không cần mọi NV tải lại toàn bộ dữ liệu.
        if (entity === 'attendance' || entity === 'office-attendance') {
          const actor = p?.data?.employeeId || p?.data?.employee_id;
          if (actor && empIdRef.current && String(actor) !== String(empIdRef.current)) return;
        }
        // Phiếu bù công / nghỉ Văn Phòng: chỉ máy của đúng nhân viên liên quan tải lại.
        if (entity === 'office-adjustments' || entity === 'office-leaves') {
          const actor = p?.data?.employeeId || p?.data?.employee_id;
          if (actor && empIdRef.current && String(actor) !== String(empIdRef.current)) return;
        }
        // Kế toán sửa lương của ĐÚNG 1 nhân viên: chỉ máy của người đó tải lại
        // (vd: KT nhập thưởng/ứng lương cho 1 bạn Sale) — người khác không giật lag.
        if (entity === 'payroll' || entity === 'payslips') {
          const target = p?.data?.employeeId || p?.data?.employee_id;
          const mine = empIdRef.current;
          if (target && mine) {
            if (String(target) !== String(mine)) return;
            const action = String(p?.data?.action || '');
            if (action === 'inputs') {
              const per = String(p?.data?.period || '');
              // Đang mở tab Công/Lương: nạp lại ngay số Kế toán vừa lưu (effect
              // của tab phụ thuộc schedRefresh) — không phải chờ đổi tab / F5.
              setSchedRefresh((k) => k + 1);
              showToastRef.current(`💰 Kế toán vừa cập nhật lương của bạn${per ? ` (kỳ ${per})` : ''} — đã đồng bộ.`);
            }
          }
        }
        if (entity === 'employee-support-tickets') {
          try {
            window.dispatchEvent(new CustomEvent('ubm-support-ticket-updated', { detail: p?.data || {} }));
          } catch { /* non-fatal */ }
          return;
        }
        reload(entity, p);

        // CA CỐ ĐỊNH CẢ NĂM (Sale): HR vừa chọn/đổi/ngừng ca → cổng NV phải thấy
        // lịch mới NGAY (không chờ nhịp 45 giây, không cần F5). Tải lại tươi ngay
        // lập tức + nhảy về tuần hiện tại + báo toast cho nhân viên biết.
        if (entity === 'schedules') {
          const action = String(p?.data?.action || '');
          if (action === 'sale-fixed-shift' || action === 'sale-fixed-shift-stop' || action === 'sale-fixed-shift-ensure') {
            const target = String(p?.data?.employeeId || p?.data?.employee_id || '');
            const mine = String(empIdRef.current || '');
            const isMine = !target || (!!mine && target === mine);
            if (isMine && mine) {
              if (action === 'sale-fixed-shift' && String(activeTabRef.current || '') === 'schedule') {
                // Đang mở tab Lịch: đưa về tuần hiện tại để thấy ca vừa áp dụng.
                setSchedWeekSel('THIS');
              }
              // Bỏ cache đọc ngắn hạn rồi tải tươi ngay — không chờ throttle của reload.
              clearApiCache();
              loadEmployeeDataRef.current(mine, true).catch(() => null);
              if (action === 'sale-fixed-shift') {
                const code = String(p?.data?.shiftCode || '');
                showToastRef.current(`📅 HR vừa áp dụng lịch làm việc cố định${code ? ` (${code})` : ''} cho bạn — lịch đã cập nhật ngay.`);
              } else if (action === 'sale-fixed-shift-stop') {
                showToastRef.current('📅 HR vừa thay đổi lịch làm việc của bạn — lịch đã cập nhật ngay.');
              }
            }
          }
        }

        // Admin ẩn/hiện lịch chi nhánh → cập nhật cờ schedule_visible để cổng NV
        // hiện banner "lịch đã ẩn" và tải lại lịch ngay (không cần F5).
        if (!entity || entity === 'branches' || entity === 'config' || entity === 'schedules' || entity === 'all') {
          apiRequest('/me/branch')
            .then((b: any) => { if (b) setBranchInfo(b); })
            .catch(() => null);
        }

        // Hồ sơ thay đổi (tôi sửa ở máy khác / HR sửa) -> tải lại hồ sơ của tôi.
        if (!entity || entity === 'employees' || entity === 'accounts' || entity === 'all') {
          apiRequest('/me').then((me: any) => {
            if (me?.employee) {
              setEmployee(me.employee);
              try { localStorage.setItem('ubm_emp_data', JSON.stringify(me.employee)); } catch {}
            }
          }).catch(() => null);
        }

        // Lịch publish/thay đổi, điểm danh VP, phiếu bổ sung/nghỉ VP, bảng lương,
        // hồ sơ/lương cấu hình → tải lại toàn bộ view Văn Phòng (đồng bộ từ admin).
        if (
          !entity ||
          entity === 'schedules' ||
          entity === 'branches' ||
          entity === 'attendance' ||
          entity === 'office-attendance' ||
          entity === 'office-schedules' ||
          entity === 'office-adjustments' ||
          entity === 'office-leaves' ||
          entity === 'payroll' ||
          entity === 'payslips' ||
          entity === 'employees' ||
          // MilkRoute EV: ca/lộ trình đổi (phiếu đổi lộ trình được duyệt) →
          // app tài xế tải lại ca + điểm dừng ngay.
          entity === 'ev' ||
          entity === 'evShift' ||
          entity === 'evShiftCheckin' ||
          entity === 'evExplanationTicket' ||
          entity === 'evChargingTicket' ||
          entity === 'evDriverPayroll' ||
          entity === 'evRouteChange' ||
          entity === 'evRouteStop' ||
          entity === 'all'
        ) {
          setSchedRefresh((k) => k + 1);
        }

        // Đơn xin nghỉ / 2 ngày OFF tuần / 5 ngày OFF thử việc
        if (!entity || entity === 'leaves' || entity === 'all') {
          refreshWeeklyOffStatusRef.current?.().catch(() => null);
          loadProbationOffRef.current?.().catch(() => null);
          setSchedRefresh(k => k + 1);
        }

        // Đổi ca / tráo ca
        if (!entity || entity === 'swaps' || entity === 'all') {
          fetchMySwapsRef.current().catch(() => null);
          setSchedRefresh(k => k + 1);
        }

        // Khiếu nại công & Báo nghỉ khẩn
        if (!entity || entity === 'adjustments' || entity === 'emergency_leave' || entity === 'all') {
          fetchMyAdjustmentsRef.current().catch(() => null);
          fetchEmergencyStatusRef.current().catch(() => null);
          setSchedRefresh(k => k + 1);
        }

        // Bài kiểm tra / Đào tạo / Đánh giá thử việc
        if (!entity || entity === 'tests' || entity === 'probationAssessment' || entity === 'all') {
          fetchMyTestsRef.current().catch(() => null);
          fetchProbationAssessmentRef.current().catch(() => null);
        }

        // Lương/phiếu đổi → tải lại số liệu công tháng theo công thức kỳ mới.
        if (!entity || entity === 'payroll' || entity === 'payslips' || entity === 'all') {
          setSchedRefresh(k => k + 1);
        }

        // Ngân hàng / STK
        if (!entity || entity === 'bank_change' || entity === 'employees' || entity === 'all') {
          fetchBankChangeRequestRef.current().catch(() => null);
        }

        // Admin bật/tắt bảo trì hoặc lịch sự kiện theme -> cập nhật ngay (kể cả đang đăng nhập).
        if (!entity || entity === 'config' || entity === 'theme_schedule' || entity === 'all') {
          fetchPortalMaintenanceRef.current().catch(() => null);
        }

        // Admin mở/đóng phiếu Cập Nhật Ca -> tải lại trạng thái (ẩn/hiện tab + đếm ngược).
        if (!entity || entity === 'shift-rereg' || entity === 'all') {
          if (p?.enabled !== undefined) {
            setReRegStatus((prev: any) => {
              const updated = { ...(prev || {}), ...p };
              try { localStorage.setItem('ubm_shift_rereg_config', JSON.stringify(updated)); } catch {}
              return updated;
            });
          }
          apiRequest('/me/shift-re-registration').then((st: any) => {
            if (st) {
              setReRegStatus(st);
              try { localStorage.setItem('ubm_shift_rereg_config', JSON.stringify(st)); } catch {}
            }
          }).catch(() => null);
          fetchReRegStatusRef.current().catch(() => null);
          if (activeTabRef.current === 'rereg') {
            loadReRegRef.current().catch(() => null);
          }
        }
      });

      // 2. Thông báo mới trong hộp thư
      socket.on('notification.created', (p: any) => {
        // Feed sự kiện của TẤT CẢ nhân viên (emp.checkin/emp.checkout/emp.leave/
        // emp.swap/...) được phát cho mọi role. Cổng NV bỏ qua để không full
        // reload toàn bộ mỗi lượt đồng nghiệp chấm công; sự kiện của chính mình
        // đã có handler riêng (leave.updated, swap.updated, adjustment.updated...).
        if (String(p?.type || '').startsWith('emp.')) return;
        // Có thông báo mới tới -> tự tạo giọng đọc từ nội dung và phát lên.
        if (p?.inboxId) void autoPlayAnnouncementAudio(String(p.inboxId));
        reload(undefined, p);
        // Thông báo nhắc check-in đúng chi nhánh – ca làm: hiện toast ngay để NV
        // không bỏ lỡ giờ vào ca (đồng thời lưu trong Hộp thư thông báo).
        if (String(p?.type || '') === 'CHECKIN_REMINDER') {
          showToastRef.current(String(p?.title || '⏰ Nhắc check-in ca làm!'));
        }
        // Lịch kiểm tra đầu ra thử việc: tải ngay + báo rõ để NV không bỏ lỡ link Meet.
        if (String(p?.type || '') === 'PROBATION_ASSESSMENT') {
          fetchProbationAssessmentRef.current().catch(() => null);
          showToastRef.current('📅 HR vừa gửi lịch kiểm tra đầu ra — mở tab Lịch hoặc Thông báo để vào Google Meet!');
        }
        // Thông báo inbox mới (VD HR phát hành lịch tuần) → tab Lịch tải lại dải ngày.
        setSchedRefresh(k => k + 1);
        // HR duyệt/từ chối đổi STK -> cập nhật banner "đang chờ duyệt" ngay.
        fetchBankChangeRequestRef.current().catch(() => null);
      });

      // 3. HR phát hành lịch tuần (kể cả tuần sau): NV cùng chi nhánh tự mở lịch tuần
      // đó + báo rõ để thấy ngay lịch làm việc của mình.
      socket.on('schedule.published', (p: any) => {
        try {
          const canon = (b?: string) => {
            const x = String(b || '').trim().toUpperCase();
            if (x === 'CN1' || x === 'CN130') return 'CN130';
            if (x === 'CN2' || x === 'CN261') return 'CN261';
            if (x === 'CN3' || x === 'CN120') return 'CN120';
            if (x === 'CN4' || x === 'CN111') return 'CN111';
            return x;
          };
          const myB = canon((employeeRef.current as any)?.default_branch_id);
          if (p?.branchId && myB && canon(p.branchId) !== myB) return;
          const wk = String(p?.weekStartDate || (p as any)?.week || '').slice(0, 10);
          const thisDays = empWeekDaysOf(0);
          if (wk && wk > thisDays[6]) {
            schedWeekTouched.current = true;
            setSchedWeekSel('NEXT');
            const nd = empWeekDaysOf(1);
            const fmt = (s: string) => s.split('-').reverse().join('/');
            showToastRef.current(`📅 HR vừa phát hành lịch tuần ${fmt(nd[0])} – ${fmt(nd[6])}. Mở xem lịch làm việc của bạn!`);
          }
          setSchedRefresh(k => k + 1);
          reload('schedules');
        } catch { /* bỏ qua */ }
      });

      // 4. Phiếu đổi ca gửi tới tôi hoặc cập nhật trạng thái
      socket.on('swap.updated', async (p: any) => {
        try { await fetchMySwapsRef.current(); } catch { /* bỏ qua */ }
        setSchedRefresh(k => k + 1);
        if (p?.status === 'PENDING_PARTNER') {
          showToastRef.current('🔔 Có phiếu đổi ca mới chờ bạn xác nhận! Mở tab Đổi ca để Đồng ý / Từ chối.');
        } else if (p?.status === 'PARTNER_ACCEPTED') {
          showToastRef.current('✓ Đồng nghiệp đã xác nhận đổi ca! Chờ Store duyệt.');
        } else if (p?.status === 'APPROVED') {
          showToastRef.current('✓ Store đã duyệt tráo ca! Lịch làm việc đã cập nhật.');
        } else if (p?.status === 'REJECTED') {
          showToastRef.current('Phiếu đổi ca đã bị từ chối.');
        } else if (p?.status === 'CANCELLED') {
          showToastRef.current('Phiếu đổi ca đã bị thu hồi / hủy.');
        }
        reload('swaps');
      });

      // 5. Nghỉ phép / Ngày OFF tuần cập nhật (HR duyệt / từ chối / thu hồi)
      socket.on('leave.updated', (p: any) => {
        refreshWeeklyOffStatusRef.current?.().catch(() => null);
        loadProbationOffRef.current?.().catch(() => null);
        setSchedRefresh(k => k + 1);
        if (p?.status === 'APPROVED') {
          showToastRef.current('✓ Đơn xin nghỉ phép của bạn đã được duyệt!');
        } else if (p?.status === 'REJECTED') {
          showToastRef.current('Đơn xin nghỉ phép của bạn đã bị từ chối.');
        } else if (p?.status === 'CANCELLED') {
          showToastRef.current('Đơn nghỉ phép của bạn đã được hủy / thu hồi.');
        }
        reload('leaves');
      });

      // 6. Khiếu nại công cập nhật (HR duyệt / từ chối bù công / khiếu nại)
      socket.on('adjustment.updated', (p: any) => {
        fetchMyAdjustmentsRef.current().catch(() => null);
        setSchedRefresh(k => k + 1);
        if (p?.status === 'APPROVED') {
          showToastRef.current('✓ Đơn khiếu nại công của bạn đã được duyệt thành công!');
        } else if (p?.status === 'REJECTED') {
          showToastRef.current('Đơn khiếu nại công của bạn đã bị từ chối.');
        }
        reload('adjustments');
      });

      // 7. Giao bài kiểm tra mới (HR giao bài quiz / test đầu ra thử việc)
      socket.on('test.assigned', (p: any) => {
        fetchMyTestsRef.current().catch(() => null);
        fetchProbationAssessmentRef.current().catch(() => null);
        showToastRef.current(`📝 Bạn có bài kiểm tra mới: ${p?.title || 'Đào tạo & Kiểm tra'}! Mở tab Đào tạo & Kiểm tra để làm bài.`);
        reload('tests');
      });

      // 8. Chấm điểm bài kiểm tra
      socket.on('test.graded', (p: any) => {
        fetchMyTestsRef.current().catch(() => null);
        fetchProbationAssessmentRef.current().catch(() => null);
        const scoreStr = Number.isFinite(Number(p?.score)) ? `${p.score}/10` : '';
        const passStr = p?.passed ? 'ĐẠT' : 'CHƯA ĐẠT';
        showToastRef.current(`🎯 Bài kiểm tra đã được chấm: ${scoreStr ? `${scoreStr} (${passStr})` : passStr}!`);
        reload('tests');
      });

      // 9. Bảng lương phát hành / xác nhận hoàn tất
      socket.on('payroll.published', (p: any) => {
        setSchedRefresh(k => k + 1);
        showToastRef.current(`💰 Kế toán vừa phát hành bảng lương kỳ ${p?.period || ''}! Mở mục Thông báo & Lương để kiểm tra.`);
        reload('payslips');
      });
      socket.on('payroll.confirmed', (p: any) => {
        setSchedRefresh(k => k + 1);
        showToastRef.current(`🔒 Bảng lương kỳ ${p?.period || ''} đã được xác nhận hoàn tất.`);
        reload('payroll');
      });

      // 10. Khóa / Mở khóa tài khoản & buộc đăng xuất từ Admin
      socket.on('employees:locked', (p: any) => {
        if (p?.employeeId && p.employeeId === empIdRef.current) {
          alert('Tài khoản của bạn đã bị tạm khóa bởi Quản trị viên.');
          handleLogoutRef.current();
        }
      });
      socket.on('employees:unlocked', (p: any) => {
        if (p?.employeeId && p.employeeId === empIdRef.current) {
          reload('employees');
        }
      });
      socket.on('admin:forceLogout', (p: any) => {
        if (p?.adminId === empIdRef.current) {
          alert(p?.reason || 'Phiên làm việc của bạn đã kết thúc bởi Quản trị viên.');
          handleLogoutRef.current();
        }
      });

      // 11. Thông báo hệ thống có ràng buộc 2 chiều (chỉ nhận từ Admin/HR)
      socket.on('system:notification', (n: any) => {
        const fromAdmin = !n?.origin || n.origin === 'ADMIN';
        if (fromAdmin && (n?.message || n?.title)) showToastRef.current(`🔔 ${n.title || ''}${n.title && n.message ? ': ' : ''}${n.message || ''}`.trim());
        // Sự kiện do CHÍNH nhân viên phát sinh (origin EMPLOYEE) được phát toàn hệ
        // thống để cổng quản trị hiện popup — cổng NV KHÔNG cần tải lại dữ liệu.
        if (!fromAdmin) return;
        reload(undefined, n);
        // Thông báo từ Admin thường đi kèm thay đổi dữ liệu → đồng bộ lại cổng Văn Phòng.
        setSchedRefresh((k) => k + 1);
      });
    } catch { /* offline — lần mở sau thử lại */ }
    return () => {
      if (timer) clearTimeout(timer);
      if (socket) {
        stopRealtimeRevive(socket);
        socket.disconnect();
      }
    };
  }, [isLoggedIn]);

  // Guard: Mandatory 2-day OFF registration locks other tabs for official employees
  // Ưu tiên trạng thái khóa từ server; khi offline mới dùng cờ localStorage cũ.
  const isDemo = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('demo') === '1';
  // Khối SALE không có tab "Đăng ký OFF tuần" → không bao giờ bị khóa cổng OFF.
  const isSaleGate = isSaleGroup((employee as any)?.group);
  const weeklyOffGateLocked = (isDemo || isSaleGate) ? false : (weeklyOffLockKnown ? weeklyOffLocked : !hasRegisteredWeeklyOff);
  // Cổng đăng ký chỉ mở T6 09h00 -> T7 09h00. Chưa rõ trạng thái (offline) thì cho bấm, server sẽ quyết.
  const weeklyOffRegOpen = !weeklyOffWindow || weeklyOffWindow.phase === 'OPEN';
  const weeklyOffOpensAtStr = weeklyOffWindow?.windowOpensAt
    ? new Date(weeklyOffWindow.windowOpensAt).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', weekday: 'long', day: '2-digit', month: '2-digit' })
    : '09h00 Thứ 6';
  // Bấm nút đăng ký ngoài khung giờ -> báo giờ mở thay vì gọi API
  const notifyRegWindowClosed = () => {
      showToast(`⏰ CHƯA ĐẾN GIỜ MỞ ĐĂNG KÝ! Cổng đăng ký 2 ngày nghỉ OFF mở lúc ${weeklyOffOpensAtStr} đến 09h00 Thứ 7. Hệ thống sẽ tự gửi thông báo trước 5 phút!`);
  };
  // Các tab LUÔN vào được khi cổng đăng ký OFF/tuần đang mở:
  // - leave: nơi đăng ký (mục tiêu của cổng)
  // - attendance: ĐIỂM DANH là chứng từ công/lương, không được khóa (server
  //   cũng đã allowlist `/attendance`); trước đây khóa tab này khiến NV bấm
  //   Check-in bị 403 WEEKLY_OFF_REGISTRATION_REQUIRED ngay giờ vào ca.
  // - home: xem banner nhắc + lối tắt đăng ký.
  const GATE_OPEN_TABS = new Set(['home', 'leave', 'attendance']);
  const handleTabClick = (tabId: string) => {
    if (!isProbation && !isOffice && weeklyOffGateLocked && !GATE_OPEN_TABS.has(tabId)) {
      showToast('🔒 QUY CHẾ BẮT BUỘC: Đang trong chu kỳ mở đăng ký 2 ngày nghỉ/tuần! Hoàn tất đăng ký 2 ngày nghỉ để mở khóa các chức năng khác (Điểm danh vẫn dùng được bình thường).');
      setActiveTab('leave');
      return;
    }
    setActiveTab(tabId);
  };

  // Đồng bộ trạng thái cổng đăng ký OFF/tuần từ server (khung giờ + đã đủ 2 ngày chưa)
  const refreshWeeklyOffStatus = async () => {
    try {
      const w = await apiRequest('/api/weekly-off-window').catch(() => null);
      if (w) setWeeklyOffWindow(w);
    } catch {}
    if (!getAuthToken()) return;
    try {
      const st = await apiRequest('/me/weekly-off-status');
      setWeeklyOffLocked(!!st.locked);
      setWeeklyOffLockKnown(true);
      // Khóa local theo tuần MỤC TIÊU của cổng (kể cả đợt mở bù VIP cho tuần sau).
      const targetWk = st?.window?.targetWeekMon || undefined;
      if (st.completed) {
        setHasRegisteredWeeklyOff(true);
        persistWeeklyOff(true, targetWk);
        if (Array.isArray(st.registered) && st.registered.length >= 2) {
          setWeeklyOffData(d => ({
            ...d,
            day1: d.day1 || st.registered[0] || '',
            day2: d.day2 || st.registered[1] || '',
          }));
        }
      } else {
        // Chưa đủ 2 ngày (hoặc HR/Admin vừa xóa OFF) -> bỏ cờ "đã đăng ký"
        // để NV vào đăng ký lại khi cổng mở.
        setHasRegisteredWeeklyOff(false);
        persistWeeklyOff(false, targetWk);
        // QUAN TRỌNG: không được tự mở khóa khi cổng đang OPEN. Trước đây nhánh
        // này gán cứng weeklyOffLocked=false nên UI cho vào tab Điểm danh, bấm
        // Check-in mới bị server trả 403 WEEKLY_OFF_REGISTRATION_REQUIRED (toast
        // hiện nguyên mã lỗi). Giữ đúng trạng thái server: st.locked = OPEN && chưa đủ.
        setWeeklyOffLocked(typeof st?.locked === 'boolean' ? st.locked : st?.window?.phase === 'OPEN');
      }
    } catch {}
  };
  refreshWeeklyOffStatusRef.current = refreshWeeklyOffStatus;

  // Dịch mã lỗi cổng đăng ký thành thông báo thân thiện
  const weeklyOffErrMsg = (err: any, fallback: string) => {
    // Ghép code + message: api.ts nay ưu tiên message thân thiện của server nên
    // không thể chỉ dò chuỗi mã trong message.
    const m = `${err?.code || ''} ${err?.message || ''}`;
    if (m.includes('WEEKLY_OFF_REGISTRATION_REQUIRED')) {
      setActiveTab('leave');
      return '🔒 Cổng đăng ký 2 ngày nghỉ đang mở — vui lòng hoàn tất đăng ký 2 ngày nghỉ (Điểm danh vẫn dùng được bình thường)!';
    }
    if (m.includes('WEEKLY_OFF_WINDOW_CLOSED')) {
      return '⏰ Đăng ký 2 ngày nghỉ OFF chỉ mở từ 09h00 Thứ 6 đến 09h00 Thứ 7 hàng tuần!';
    }
    if (m.includes('WEEKLY_OFF_MUST_REGISTER_2_DAYS')) {
      return 'Bắt buộc đăng ký đủ 2 ngày OFF khác nhau trong cùng tuần (Mon-Sun) — hệ thống không cho đăng ký 1 ngày lẻ!';
    }
    if (err?.code === 'SESSION_EXPIRED' || /unauthorized|401|hết hạn|đăng nhập lại/i.test(m)) {
      return '🔒 Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại rồi đăng ký tiếp!';
    }
    if (m === 'UNAUTHORIZED') {
      return '🔒 Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại rồi đăng ký tiếp!';
    }
    return err?.message || fallback;
  };

  // Ca đang điểm danh (ngày 2 ca do tráo đổi: phải chọn đúng ca để check-in/out)
  const [attendShiftId, setAttendShiftId] = useState('');
  /** Mật độ ca của chính NV: gom ca theo ngày (loại CANCELLED, khử trùng) để
   *  biết mình có ngày nào làm 2 ca (đẩy nhanh thử việc) hay không. */
  const shiftDensityOf = (list: any[]) => {
    const seen = new Set<string>();
    const byDate = new Map<string, any[]>();
    for (const s of list || []) {
      if (!s || s.status === 'CANCELLED') continue;
      const key = s.assignment_id || `${s.date}|${s.shift_code}|${s.start_at}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const d = toISODate(s.date);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
      if (!byDate.has(d)) byDate.set(d, []);
      byDate.get(d)!.push(s);
    }
    const multiDays: { date: string; count: number; codes: string }[] = [];
    for (const [d, arr] of byDate) {
      if (arr.length >= 2) {
        multiDays.push({ date: d, count: arr.length, codes: arr.map((x: any) => String(x.shift_code || '')).join(' + ') });
      }
    }
    multiDays.sort((a, b) => a.date.localeCompare(b.date));
    return { total: seen.size, multiDays };
  };
  /** Dải T2–CN của tuần hiện tại (offset 0) hoặc tuần sau (offset 1), theo giờ VN
   *  đã bù lệch đồng hồ server. Khai báo function để effect phía trên dùng được. */
  function empWeekDaysOf(offsetWeeks: number): string[] {
    const nowVn = vnNow();
    const off = (nowVn.getUTCDay() + 6) % 7;
    const mon = new Date(nowVn);
    mon.setUTCDate(mon.getUTCDate() - off + offsetWeeks * 7);
    const days: string[] = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(mon);
      d.setUTCDate(mon.getUTCDate() + i);
      days.push(d.toISOString().slice(0, 10));
    }
    return days;
  }
  const SHIFT_HOURS_LABEL: Record<string, string> = Object.fromEntries(
    shiftCodesForGroup((employee as any)?.group).map((c) => [c, `Ca ${String(c).replace(/[^0-9]/g, '')}: ${shiftTimeLabel(c, (employee as any)?.group)}`])
  );
  const shiftLabelOf = (s: any) => SHIFT_HOURS_LABEL[s?.shift_code] || (s?.shift_code ? String(s.shift_code) : '');
  // Trạng thái ca: chỉ status đúng là DRAFT mới tính là nháp (dữ liệu Sheet
  // cũ có thể ghi hoa/thường lộn xộn hoặc trống — không gắn nháp oan ca đã làm).
  const shiftStatusOf = (s: any) => String((s as any)?.status || '').trim().toUpperCase();
  const isDraftShift = (s: any) => shiftStatusOf(s) === 'DRAFT';
  const isLiveShift = (s: any) => { const st = shiftStatusOf(s); return st !== 'DRAFT' && st !== 'CANCELLED'; };
  const getTodayShifts = () => {
    const today = vnTodayStr();
    // Dùng nguồn ca chuẩn (Lịch tuần + dữ liệu realtime) và chuẩn hóa ngày để
    // không báo "không có ca" khi Sheet trả ngày dạng datetime/serial.
    return getAllEmployeeShifts().filter((s: any) => toISODate(s.date) === today && isLiveShift(s));
  };
  /** Ca nháp hôm nay (HR chưa phát hành) — để báo đúng thay vì "không có lịch". */
  const getTodayDraftShifts = () => {
    const today = vnTodayStr();
    return getAllEmployeeShifts().filter((s: any) => toISODate(s.date) === today && isDraftShift(s));
  };
  /** Tuần hiện tại (Mon-Sun, giờ VN): tham khảo mốc ngày. */
  const swapWeekRange = () => {
    const vn = vnNow();
    const dowMon0 = (vn.getUTCDay() + 6) % 7;
    const monMs = Date.UTC(vn.getUTCFullYear(), vn.getUTCMonth(), vn.getUTCDate()) - dowMon0 * 86_400_000;
    const fmt = (ms: number) => new Date(ms).toISOString().slice(0, 10);
    return { mon: fmt(monMs), sun: fmt(monMs + 6 * 86_400_000) };
  };
  /** Ca từ hôm nay trở đi (giờ VN) mới được đổi/nhờ làm thay — ca trong quá khứ đã kết thúc. */
  const isUpcomingSwapDate = (dateStr?: string) => {
    const d = toISODate(dateStr);
    const today = vnTodayStr();
    return !!d && d >= today;
  };
  const inSwapWeek = (dateStr?: string) => isUpcomingSwapDate(dateStr);
  /** Ca hợp lệ để đổi/nhờ làm thay: MỌI ca còn hiệu lực — kể cả ca HR vừa xếp
   *  còn NHÁP (chưa phát hành). Đây đúng là tập ca đang hiển thị trên Lịch tuần
   *  và đúng rào chắn của server (chỉ chặn ca CANCELLED). Trước đây cổng NV lọc
   *  bỏ ca DRAFT nên NV "có lịch" mà ô chọn ca vẫn báo "không tìm thấy ca phù
   *  hợp" — lệch hẳn với lịch tuần họ đang thấy. */
  const isSwapReadyShift = (s: any) => {
    if (!s) return false;
    return shiftStatusOf(s) !== 'CANCELLED';
  };
  /** Ca còn hiệu lực để đổi: ngày từ hôm nay trở đi; ca hôm nay đã qua giờ
   *  kết thúc thì không còn "sắp tới" nên loại khỏi danh sách. */
  const isUpcomingSwapShift = (s: any) => {
    const d = toISODate(s?.date);
    if (!d || !isUpcomingSwapDate(d)) return false;
    if (d > vnTodayStr()) return true;
    const endMs = new Date(s?.end_at || `${d}T23:59:59+07:00`).getTime();
    return !Number.isFinite(endMs) || endMs >= vnNowMs();
  };
  const swapReadyShifts = (list?: any[]) => {
    // Chỉ fallback về lịch của CHÍNH MÌNH khi không truyền danh sách. Trước đây
    // truyền mảng rỗng (VD B chưa có ca) cũng fallback → ô chọn ca của B hiện
    // nhầm ca của A và báo sai "B chưa có ca".
    const src = Array.isArray(list) ? list : getAllEmployeeShifts();
    return dedupeShifts(src).filter((s: any) => isUpcomingSwapShift(s) && isSwapReadyShift(s));
  };
  const swapDraftCount = (_list?: any[]) => 0;
  const swapNotReadyMsg = (label: string) => `⛔ ${label} đã bị hủy trên hệ thống — vui lòng chọn ca làm việc khác.`;
  /** Nhãn option ca đổi: ghi rõ ca nào đang chờ HR phát hành để NV hiểu trạng
   *  thái, nhưng KHÔNG ẩn khỏi danh sách (vẫn đổi/nhờ làm thay được). */
  const swapShiftLabel = (s: any) => `${formatShiftOption(s)}${isDraftShift(s) ? ' • Chờ HR phát hành' : ''}`;
  /** Ô chọn ca trống: nói đúng lý do, tuyệt đối không báo oan "không có lịch"
   *  khi NV thực ra chỉ hết ca hôm nay. */
  const swapEmptyMsg = () => {
    const today = vnTodayStr();
    const all = dedupeShifts(getAllEmployeeShifts());
    const hasTodayShift = all.some((s: any) => toISODate(s.date) === today);
    return hasTodayShift
      ? 'Ca hôm nay đã kết thúc — chưa có ca nào từ ngày mai trở đi'
      : 'Chưa có lịch từ hôm nay trở đi — báo HR xếp lịch';
  };
  /**
   * Ca hiển thị realtime ở trang chủ: đang diễn ra > sắp tới hôm nay > ca cuối hôm nay.
   * Không có ca live nhưng có ca NHÁP (HR đã xếp, chưa phát hành) -> trả phase DRAFT
   * để cổng NV báo đúng "ca chờ phát hành" thay vì "hôm nay không có ca làm".
   */
  const getCurrentShift = (): { shift: any; all: any[]; phase: 'LIVE' | 'UPCOMING' | 'DONE' | 'DRAFT' | 'NONE' } => {
    const today = vnTodayStr();
    const byStart = (a: any, b: any) => String(a.start_at || '').localeCompare(String(b.start_at || ''));
    const list = getAllEmployeeShifts()
      .filter((s: any) => toISODate(s.date) === today && isLiveShift(s))
      .sort(byStart);
    if (list.length === 0) {
      const drafts = getAllEmployeeShifts()
        .filter((s: any) => toISODate(s.date) === today && isDraftShift(s))
        .sort(byStart);
      if (drafts.length > 0) return { shift: drafts[0], all: drafts, phase: 'DRAFT' };
      return { shift: null, all: [], phase: 'NONE' };
    }
    const now = vnNowMs();
    const startOf = (s: any) => new Date(s.start_at || `${toISODate(s.date)}T00:00:00+07:00`).getTime();
    const endOf = (s: any) => new Date(s.end_at || `${toISODate(s.date)}T23:59:59+07:00`).getTime();
    const live = list.find((s: any) => {
      const st = startOf(s);
      const en = endOf(s);
      return Number.isFinite(st) && Number.isFinite(en) && now >= st && now <= en;
    });
    if (live) return { shift: live, all: list, phase: 'LIVE' };
    const upcoming = list.find((s: any) => Number.isFinite(startOf(s)) && startOf(s) > now);
    if (upcoming) return { shift: upcoming, all: list, phase: 'UPCOMING' };
    return { shift: list[list.length - 1], all: list, phase: 'DONE' };
  };
  const getAttendShift = () => {
    const list = getTodayShifts();
    const picked = list.find((s: any) => s.assignment_id === attendShiftId);
    if (picked) return picked;
    // Ngày 2 ca: check-in ca sau trước, rồi mới checkout ca trước (check-in gắn
    // giờ vào ca, checkout gắn sau giờ ra ca). Mặc định ca ĐANG diễn ra; muốn
    // checkout ca trước thì chọn ca đó ở dropdown. Lựa chọn tay vẫn ưu tiên nhất.
    // Chưa chọn ca (ngày 2 ca): mặc định ca ĐANG diễn ra thay vì ca đầu danh
    // sách — tránh CONFIRMED nhầm ca rồi ca đúng vẫn "chưa check-in".
    const now = vnNowMs();
    const live = list.find((s: any) => {
      const st = new Date(s.start_at || `${toISODate(s.date)}T00:00:00+07:00`).getTime();
      const en = new Date(s.end_at || `${toISODate(s.date)}T23:59:59+07:00`).getTime();
      return Number.isFinite(st) && Number.isFinite(en) && now >= st && now <= en;
    });
    return live || list[0];
  };

  // Guard đồng bộ chống bấm đúp GHI NHẬN (setState async không kịp chặn 2 click
  // cùng tick -> 2 POST trùng ca; server cũng chặn trùng, đây là lớp báo sớm).
  const attendBusyRef = useRef(false);
  const shiftChecked = (assignmentId?: string) => {
    if (!assignmentId) return { in: false, out: false };
    const evts = (myAttendanceHistory || []).filter((e: any) => e.assignment_id === assignmentId);
    return {
      in: evts.some((e: any) => e.type === 'CHECK_IN'),
      out: evts.some((e: any) => e.type === 'CHECK_OUT'),
    };
  };

  // Start Attendance with strict rules: today shift exists, checkin before checkout, 30m window
  const handleStartAttendance = (action: 'CHECK_IN' | 'CHECK_OUT' = 'CHECK_IN') => {
    const todayShift = getAttendShift();

    // Ràng buộc 1: Nếu hôm nay không có ca làm thì khóa chức năng
    if (!todayShift) {
      if (getTodayDraftShifts().length > 0) {
        showToast('⛔ Ca hôm nay HR chưa phát hành (đang nháp)! Báo HR phát hành lịch rồi điểm danh.');
      } else {
        showToast('🔒 QUY CHẾ: Hôm nay bạn không có lịch ca làm việc được phân công! Chức năng điểm danh bị khóa.');
      }
      return;
    }
    const st = shiftChecked(todayShift.assignment_id);

    // Ràng buộc thời gian mở Check-in: mở trước giờ vào ca theo
    // policies.check_in_window_minutes do server trả về (mặc định 30 phút).
    if (action === 'CHECK_IN' && todayShift?.start_at) {
      try {
        const shiftStart = new Date(todayShift.start_at).getTime();
        const openTime = shiftStart - checkInWindowMinutes * 60 * 1000;
        if (vnNowMs() < openTime) {
          const openStr = new Date(openTime).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' });
          showToast(`⏰ CHƯA ĐẾN GIỜ CHECK-IN: Cổng điểm danh mở trước giờ ca ${checkInWindowMinutes} phút (Mở lúc ${openStr}). Vui lòng quay lại sau!`);
          return;
        }
      } catch {}
    }

    // Ràng buộc 2: Check-in xong mới được check-out (theo từng ca)
    if (action === 'CHECK_OUT' && !st.in) {
      showToast('🚫 QUY CHẾ ĐIỂM DANH: Bạn chưa Check-in ca này! Bắt buộc phải Check-in trước mới được Check-out.');
      return;
    }

    if (action === 'CHECK_OUT' && st.out) {
      showToast('✓ Bạn đã hoàn tất Check-out cho ca này rồi!');
      return;
    }


    // Ràng buộc: không cho check-out trước giờ tan ca — đúng giờ mới cho check-out (server chặn cứng).
    if (action === 'CHECK_OUT' && todayShift?.end_at) {
      try {
        const shiftEndMs = new Date(todayShift.end_at).getTime();
        if (Number.isFinite(shiftEndMs) && vnNowMs() < shiftEndMs) {
          const endStr = new Date(shiftEndMs).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' });
          const minsLeft = Math.max(1, Math.ceil((shiftEndMs - vnNowMs()) / 60000));
          showToast(`Chưa đến giờ tan ca (ca kết thúc lúc ${endStr})! Còn ${minsLeft} phút nữa mới được check-out — đúng giờ mới cho check-out.`);
          return;
        }
      } catch {}
    }
    setAttendanceActionType(action);
    setAttendanceStep('CHECKING_GPS');
    setGpsCoords(null);
    setPhotoData(null);
    setPhotoPinkRatio(null);

    // Khối SALE: chỉ bấm nút là điểm danh — KHÔNG yêu cầu định vị GPS và
    // cũng không qua bước chụp ảnh như khối cửa hàng.
    if (isSaleGate) {
      void handleSubmitAttendance({ action, gps: null });
      return;
    }
    // GPS THẬT 100%: đo từ vệ tinh thiết bị, không dùng tọa độ giả lập.
    // Từ chối định vị / ngoài vùng phủ sóng -> dừng, KHÔNG ghi nhận.
    // Ngoại lệ: chi nhánh đã TẮT định vị (Admin cấu hình) -> bỏ qua bước GPS.
    if (!gpsEnabled) {
      setAttendanceStep('READY_CAMERA');
      return;
    }
    if (!('geolocation' in navigator)) {
      showToast('🚫 Thiết bị của bạn không hỗ trợ định vị GPS! Không thể điểm danh.');
      setAttendanceStep('IDLE');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const coords = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: Math.round(pos.coords.accuracy),
        };
        setGpsCoords(coords);
        setAttendanceStep('READY_CAMERA');
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          showToast('🚫 Bạn đã TỪ CHỐI quyền định vị! Hãy bật GPS + cho phép trình duyệt truy cập vị trí rồi thử lại. Không có GPS thật thì không điểm danh được.');
        } else if (err.code === err.POSITION_UNAVAILABLE) {
          showToast('📡 Không bắt được tín hiệu GPS (trong nhà/tầng hầm?). Hãy ra chỗ thoáng và thử lại!');
        } else {
          showToast('⏰ Đo GPS quá thời gian! Vui lòng thử lại.');
        }
        setAttendanceStep('IDLE');
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 }
    );
  };

  // Kiểm tra màu hồng đồng phục ngay trên máy (Canvas, không tốn server):
  // áo mẫu hồng bụi (H ~300-360°, bão hòa vừa) phải chiếm tối thiểu khung hình,
  // nếu không thì từ chối để NV chụp lại đúng đồng phục.
  const checkPinkUniform = (dataUrl: string): Promise<{ ratio: number; pass: boolean }> => {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        try {
          const W = 96;
          const scale = W / img.width;
          const H = Math.max(1, Math.round(img.height * scale));
          const cv = document.createElement('canvas');
          cv.width = W;
          cv.height = H;
          const ctx = cv.getContext('2d', { willReadFrequently: true });
          if (!ctx) return resolve({ ratio: 0, pass: false });
          ctx.drawImage(img, 0, 0, W, H);
          const px = ctx.getImageData(0, 0, W, H).data;
          let pink = 0;
          const total = W * H;
          for (let i = 0; i < total; i++) {
            const r = px[i * 4] / 255;
            const g = px[i * 4 + 1] / 255;
            const b = px[i * 4 + 2] / 255;
            const mx = Math.max(r, g, b);
            const mn = Math.min(r, g, b);
            const d = mx - mn;
            const s = mx === 0 ? 0 : d / mx;
            let h = 0;
            if (d !== 0) {
              if (mx === r) h = ((g - b) / d) % 6;
              else if (mx === g) h = (b - r) / d + 2;
              else h = (r - g) / d + 4;
              h *= 60;
              if (h < 0) h += 360;
            }
            // Hồng bụi áo mẫu (pastel nên bão hòa vừa): tông hồng/đỏ hồng, không quá tối
            if (s > 0.18 && mx > 0.3 && (h >= 285 || h <= 12)) pink++;
          }
          const ratio = pink / total;
          resolve({ ratio, pass: ratio >= 0.1 });
        } catch {
          resolve({ ratio: 0, pass: false });
        }
      };
      img.onerror = () => resolve({ ratio: 0, pass: false });
      img.src = dataUrl;
    });
  };

  // Nén ảnh ngay trên máy: ảnh gốc điện thoại 3-8MB -> JPEG cạnh dài 1280px,
  // chất lượng giảm dần đến khi ≤800KB. Hết lỗi quá dung lượng, upload nhanh.
  const compressPhoto = (file: File): Promise<string> => {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        try {
          const MAX = 1280;
          const scale = Math.min(1, MAX / Math.max(img.width, img.height));
          const w = Math.max(1, Math.round(img.width * scale));
          const h = Math.max(1, Math.round(img.height * scale));
          const cv = document.createElement('canvas');
          cv.width = w;
          cv.height = h;
          cv.getContext('2d')!.drawImage(img, 0, 0, w, h);
          URL.revokeObjectURL(url);
          let q = 0.85;
          const attempt = (): void => {
            cv.toBlob((blob) => {
              if (!blob) {
                reject(new Error('compress'));
                return;
              }
              if (blob.size > 800 * 1024 && q > 0.4) {
                q = Math.round((q - 0.15) * 100) / 100;
                attempt();
                return;
              }
              const r = new FileReader();
              r.onload = () => resolve(String(r.result || ''));
              r.onerror = () => reject(new Error('read'));
              r.readAsDataURL(blob);
            }, 'image/jpeg', q);
          };
          attempt();
        } catch (e) {
          URL.revokeObjectURL(url);
          reject(e);
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('decode'));
      };
      img.src = url;
    });
  };

  // Nén ảnh CCCD rõ nét, tối ưu đọc số CCCD/họ tên (1600px, JPEG 0.85):
  const compressIdCardPhoto = (file: File): Promise<string> => {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        try {
          const maxPx = 1600;
          const scale = Math.min(1, maxPx / Math.max(img.width, img.height));
          const w = Math.max(1, Math.round(img.width * scale));
          const h = Math.max(1, Math.round(img.height * scale));
          const cv = document.createElement('canvas');
          cv.width = w;
          cv.height = h;
          const ctx = cv.getContext('2d');
          if (!ctx) {
            URL.revokeObjectURL(url);
            reject(new Error('canvas'));
            return;
          }
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          const out = cv.toDataURL('image/jpeg', 0.85);
          URL.revokeObjectURL(url);
          resolve(out);
        } catch (e) {
          URL.revokeObjectURL(url);
          reject(e);
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('decode'));
      };
      img.src = url;
    });
  };

  const handleIdCardPhotoSelected = async (side: 'front' | 'back', file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      showToast('⚠️ Vui lòng chọn file hình ảnh (JPG, PNG, WEBP).');
      return;
    }
    if (file.size > 20 * 1024 * 1024) {
      showToast('⚠️ File ảnh quá lớn (>20MB)! Vui lòng chụp lại.');
      return;
    }
    try {
      showToast(side === 'front' ? '⏳ Đang xử lý ảnh mặt trước CCCD...' : '⏳ Đang xử lý ảnh mặt sau CCCD...');
      const dataUrl = await compressIdCardPhoto(file);
      setProfForm(s => ({
        ...s,
        [side === 'front' ? 'id_card_front_img' : 'id_card_back_img']: dataUrl,
      }));
      showToast(side === 'front' ? '✓ Đã nạp ảnh mặt trước CCCD! Bấm "Lưu Hồ Sơ" để cập nhật.' : '✓ Đã nạp ảnh mặt sau CCCD! Bấm "Lưu Hồ Sơ" để cập nhật.');
    } catch {
      showToast('⚠️ Không thể đọc ảnh. Vui lòng thử lại!');
    }
  };

  const handlePhotoSelected = async (file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      showToast('⚠️ File không phải ảnh! Vui lòng chụp ảnh thật.');
      return;
    }
    // Chặn file dị thường >15MB để khỏi treo máy; còn lại tự nén xuống ≤800KB.
    if (file.size > 15 * 1024 * 1024) {
      showToast('⚠️ Ảnh quá lớn (>15MB)! Vui lòng chụp lại.');
      return;
    }
    try {
      showToast('⏳ Đang xử lý ảnh...');
      const dataUrl = await compressPhoto(file);
      if (!dataUrl) {
        showToast('⚠️ Không đọc được ảnh! Vui lòng chụp lại.');
        return;
      }
      // NV thử việc miễn kiểm tra áo hồng — nhận ảnh luôn.
      if (isProbation) {
        setPhotoData(dataUrl);
        setPhotoPinkRatio(null);
        showToast('✓ Đã nhận ảnh điểm danh!');
        return;
      }
      showToast('⏳ Đang kiểm tra đồng phục áo hồng...');
      const { ratio, pass } = await checkPinkUniform(dataUrl);
      if (!pass) {
        showToast(`🚫 Ảnh thiếu màu hồng đồng phục (chỉ ${Math.round(ratio * 100)}%, cần từ 10%)! Hãy mặc áo hồng Ụm Bò Milk, chụp rõ thân áo rồi thử lại.`);
        return;
      }
      setPhotoData(dataUrl);
      setPhotoPinkRatio(Math.round(ratio * 100));
      showToast(`✓ Ảnh đạt chuẩn đồng phục (hồng ${Math.round(ratio * 100)}%)!`);
    } catch {
      showToast('⚠️ Không xử lý được ảnh! Vui lòng chụp lại.');
    }
  };

  const handleSubmitAttendance = async (opts?: {
    action: 'CHECK_IN' | 'CHECK_OUT';
    gps: { lat: number; lng: number; accuracy: number } | null;
  }) => {
    // Khối SALE gọi trực tiếp với action + GPS vừa đo (không qua bước chụp ảnh).
    const actionType = opts?.action ?? attendanceActionType;
    const effectiveGps = opts ? opts.gps : gpsCoords;
    // NV thử việc + khối SALE được miễn xác nhận đồng phục.
    if (!isProbation && !isSaleGate && (!uniformChecked || !badgeChecked)) {
      showToast('⚠️ VI PHẠM ĐỒNG PHỤC QUY CHUẨN: Vui lòng xác nhận đang mặc Áo Hồng Ụm Bò Milk và Đeo Bảng Tên hợp lệ!');
      return;
    }
    // Bắt buộc: GPS thật + ảnh thật (check-in). Khối SALE miễn ảnh và miễn GPS.
    // Chi nhánh đã tắt định vị thì không bắt buộc GPS.
    if (gpsEnabled && !isSaleGate && !effectiveGps) {
      showToast('🚫 Chưa có tọa độ GPS thật! Vui lòng bấm Bắt đầu lại để đo GPS.');
      setAttendanceStep('IDLE');
      return;
    }
    if (actionType === 'CHECK_IN' && !isSaleGate && !photoData) {
      showToast('📸 Bắt buộc chụp ảnh xác nhận khi check-in! Vui lòng chụp ảnh thật.');
      return;
    }
    // Chặn bấm đúp + chặn gửi khi không có ca (tránh POST vô nghĩa).
    if (attendBusyRef.current) return;
    const todayShiftPre = getAttendShift();
    if (!todayShiftPre) {
      showToast('🔒 Hôm nay bạn không có lịch ca làm việc được phân công! Chức năng điểm danh bị khóa.');
      return;
    }
    attendBusyRef.current = true;
    setAttendanceStep('SUBMITTING');
    try {
      const todayShift = getAttendShift();
      if (!todayShift) throw new Error('Hôm nay bạn không có lịch ca làm việc được phân công!');
      const targetEndpoint = actionType === 'CHECK_IN' ? '/attendance/checkin' : '/attendance/checkout';

      const res = await apiRequest(targetEndpoint, {
        method: 'POST',
        body: JSON.stringify({
          assignment_id: todayShift?.assignment_id,
          ...(effectiveGps ? { lat: effectiveGps.lat, lng: effectiveGps.lng, accuracy: effectiveGps.accuracy } : {}),
          device_id: getOrCreateDeviceId(),
          ...(photoData ? { photo_base64: photoData } : {}),
          ...(photoPinkRatio !== null ? { uniform_pink_ratio: photoPinkRatio } : {}),
        }),
      });
      setPhotoPinkRatio(null);

      setLastReceipt(res.receipt);
      setAttendanceStep('CONFIRMED');
      // Điểm danh lại xong -> tự tắt banner bắt điểm danh lại (GPS vượt 300m)
      try {
        const redoIds = (Array.isArray(notifications) ? notifications : [])
          .filter((n: any) => !n.read_at && (n.target_path === '/attendance') && /GPS|300m|phạm vi|vượt/i.test(`${n.title || ''} ${n.summary || ''}`))
          .map((n: any) => n.inbox_id)
          .filter(Boolean);
        if (redoIds.length > 0) {
          await Promise.all(redoIds.map(id => apiRequest(`/me/notifications/${id}/read`, { method: 'POST' }).catch(() => null)));
          setNotifications((prev: any[]) => (Array.isArray(prev) ? prev.map(x => redoIds.includes(x.inbox_id) ? { ...x, read_at: new Date().toISOString() } : x) : prev));
        }
      } catch { /* không chặn luồng chính */ }
      // GPS yếu/vượt phạm vi bị server từ chối thẳng (không ghi nhận) nên không còn nhánh này.
      const gpsNote = (gpsEnabled || isSaleGate) ? '' : ' (chi nhánh đã tắt định vị GPS)';
      const receipt: any = res?.receipt || {};
      const lateMinutes = Math.max(0, Math.round(Number(receipt?.minutes_deviation) || 0));
      if (actionType === 'CHECK_IN' && (receipt?.is_late === true || lateMinutes > 0)) {
        // Vào ca trễ: cảnh báo rõ cho NV; server đã tự gửi thông báo cho HR/Store.
        showToast(`⚠️ BẠN ĐÃ VÀO CA TRỄ ${lateMinutes || 1} PHÚT — hệ thống đã gửi cảnh báo tới HR và ghi nhận mức phạt trễ theo quy chế!`);
      } else {
        showToast(actionType === 'CHECK_IN'
          ? (isSaleGate
            ? '✓ Điểm danh Check-in thành công! (khối Sale — không yêu cầu GPS)'
            : `✓ Điểm danh Check-in thành công!${gpsEnabled ? ' GPS thật + ảnh thật đã ghi nhận.' : ''}${gpsNote}`)
          : `✓ Điểm danh Check-out thành công! Ca làm việc đã ghi nhận vào Google Sheets.${gpsNote}`
        );
      }
      void loadEmployeeData(employee?.employee_id, true);
    } catch (err: any) {
      // Không hiện mã lỗi thô (VD WEEKLY_OFF_REGISTRATION_REQUIRED): dịch sang
      // thông báo tiếng Việt thân thiện trước khi hiện toast.
      showToast(weeklyOffErrMsg(err, err?.message || 'Lỗi khi điểm danh!'));
      // Khối SALE không có bước chụp ảnh -> quay về màn hình nút bấm.
      setAttendanceStep(isSaleGate ? 'IDLE' : 'READY_CAMERA');
    } finally {
      attendBusyRef.current = false;
    }
  };

  const handleCapturePhoto = async () => {
    // Mở camera thật của điện thoại (không tạo ảnh giả bằng canvas).
    photoInputRef.current?.click();
  };

  // Submit 2-day OFF for official employee
  const handleSubmitWeeklyOff2Days = async () => {
    if (weeklyOffBusy) return;
    // Đã đăng ký đủ 2 ngày -> khóa cứng, không cho gửi lại (kể cả gọi trực tiếp).
    if (hasRegisteredWeeklyOff) {
      showToast('🔒 Bạn đã đăng ký đủ 2 ngày OFF tuần này! Mỗi tuần chỉ được đăng ký 1 lần — cần đổi ngày vui lòng liên hệ HR/Store.');
      return;
    }    // Khóa ngoài khung giờ mở cổng (server cũng chặn, đây là lớp báo sớm)
    if (!isProbation && !hasRegisteredWeeklyOff && !weeklyOffRegOpen) {
      notifyRegWindowClosed();
      return;
    }
    if (!weeklyOffData.day1 || !weeklyOffData.day2) {
      showToast('⚠️ Vui lòng chọn đầy đủ cả 2 ngày nghỉ OFF trong tuần!');
      return;
    }
    if (weeklyOffData.day1 === weeklyOffData.day2) {
      showToast('⚠️ Hai ngày nghỉ OFF phải là 2 ngày khác nhau trong tuần!');
      return;
    }
    if (!weeklyOffData.reason.trim()) {
      showToast('⚠️ Vui lòng nhập lý do đăng ký nghỉ!');
      return;
    }
    // 2 ngày phải nằm trong tuần mục tiêu của cổng (server cũng chặn, đây là lớp báo sớm)
    const wk = (weeklyOffWindow as any)?.targetWeekMon && (weeklyOffWindow as any)?.targetWeekSun
      ? { mon: (weeklyOffWindow as any).targetWeekMon, sun: (weeklyOffWindow as any).targetWeekSun }
      : null;
    if (wk && (weeklyOffData.day1 < wk.mon || weeklyOffData.day1 > wk.sun || weeklyOffData.day2 < wk.mon || weeklyOffData.day2 > wk.sun)) {
      showToast(`⚠️ 2 ngày phải nằm trong tuần mục tiêu (${wk.mon} → ${wk.sun})!`);
      return;
    }

    try {
      setWeeklyOffBusy(true);
      // API nguyên tử: ghi 2 ngày trong 1 request (kể cả đợt mở bù VIP + cập nhật lại).
        await apiRequest('/leaves/weekly-off', {
          method: 'PUT',
          body: JSON.stringify({
            day1: weeklyOffData.day1,
            day2: weeklyOffData.day2,
            reason: weeklyOffData.reason,
          }),
        });

      setHasRegisteredWeeklyOff(true);
      persistWeeklyOff(true, (weeklyOffWindow as any)?.targetWeekMon || undefined);

      showToast('🎉 ĐÃ ĐĂNG KÝ 2 NGÀY NGHỈ OFF TUẦN THÀNH CÔNG! Toàn bộ chức năng hệ thống đã được mở khóa.');
      void refreshWeeklyOffStatus().catch(() => null);
      void loadEmployeeData(employee?.employee_id, true);
    } catch (err: any) {
      showToast(weeklyOffErrMsg(err, 'Lỗi khi gửi đăng ký 2 ngày nghỉ!'));
    } finally {
      setWeeklyOffBusy(false);
    }
  };

  const handleSubmitLeave = async () => {
    if (actionBusy) return;
    if ((leaveData as any)?.leaveType === 'HANG_TUAN') {
      showToast('Bắt buộc đăng ký đủ 2 ngày OFF khác nhau trong cùng tuần (Mon-Sun) — hệ thống không cho đăng ký 1 ngày lẻ! Vui lòng dùng cổng Đăng ký 2 ngày OFF.');
      return;
    }
    setActionBusy('leave-submit');
    try {
      await apiRequest('/leaves', {
        method: 'POST',
        body: JSON.stringify(leaveData),
      });
      showToast('Đã gửi yêu cầu nghỉ OFF thành công!');
      void refreshWeeklyOffStatus().catch(() => null);
      void loadEmployeeData(employee?.employee_id, true);
    } catch (err: any) {
      showToast(weeklyOffErrMsg(err, 'Lỗi khi gửi yêu cầu nghỉ!'));
    } finally {
      setActionBusy(null);
    }
  };

  // Ngày VN hiện tại (YYYY-MM-DD) cho lưới OFF thử việc
  const probVnToday = () => vnTodayStr();

  // 12 ngày thử việc tính từ ngày bắt đầu (start_date → +11)
  const probationWindowDays = (): string[] => {
    const s = toISODate((employee as any)?.start_date);
    if (!s) return [];
    const out: string[] = [];
    for (let i = 0; i < 12; i++) {
      const d = new Date(`${s}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + i);
      out.push(d.toISOString().slice(0, 10));
    }
    return out;
  };

  // Tải trạng thái đã đăng ký 5 ngày OFF thử việc (nếu có)
  const loadProbationOff = async () => {
    try {
      const myId = (employee as any)?.employee_id;
      const list: any = await apiRequest(`/leave-requests${myId ? `?employeeId=${encodeURIComponent(myId)}` : ''}`);
      const arr = Array.isArray(list) ? list : [];
      const win = probationWindowDays();
      const mine = [...new Set(
        arr
          .filter((l: any) => (!myId || !l?.employee_id || l.employee_id === myId) && l?.leave_type === 'THU_VIEC' && l?.status === 'APPROVED' && win.includes(toISODate(l.requested_date)))
          .map((l: any) => toISODate(l.requested_date))
          .filter(Boolean)
      )].sort();
      if (mine.length >= 5) {
        const off = new Set(mine.slice(0, 5));
        setProbOffDone({ offDates: [...off].sort(), workDates: win.filter(d => !off.has(d)) });
      } else {
        setProbOffDone(null);
        if (mine.length > 0) setProbOffSelected(mine);
      }
    } catch { /* offline — giữ trạng thái cũ */ }
  };
  loadProbationOffRef.current = loadProbationOff;

  useEffect(() => {
    if (activeTab === 'leave' && isLoggedIn && (employee as any)?.employment_status === 'PROBATION') {
      loadProbationOff();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, isLoggedIn, (employee as any)?.employee_id]);

  // Tab Lịch: dải ngày hiển thị đầy đủ (thử việc: 12 ngày từ start_date; chính
  // thức: T2-CN tuần này hoặc tuần sau theo nút chuyển) + ca + đơn OFF + sự
  // kiện điểm danh theo ngày.
  const [schedRange, setSchedRange] = useState<string[]>([]);
  const [schedRangeLeaves, setSchedRangeLeaves] = useState<any[]>([]);
  const [schedFilter, setSchedFilter] = useState<'ALL' | 'WORK' | 'OFF'>('ALL');
  const [selectedSchedDate, setSelectedSchedDate] = useState<string | null>(null);
  // HR đã phát hành lịch tuần sau (có ca PUBLISHED) mà NV chưa tự chuyển tuần
  // thì mặc định mở tuần sau — đúng yêu cầu "publish xong NV thấy lịch tuần sau".
  useEffect(() => {
    if (!isLoggedIn || isProbation || schedWeekTouched.current) return;
    let alive = true;
    (async () => {
      try {
        const days = empWeekDaysOf(1);
        const sh = await apiRequest(`/me/schedule?fromDate=${days[0]}&toDate=${days[6]}`).catch(() => []);
        if (!alive || schedWeekTouched.current) return;
        if (Array.isArray(sh) && sh.some((s: any) => s?.status === 'PUBLISHED')) setSchedWeekSel('NEXT');
      } catch { /* offline: giữ tuần này */ }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoggedIn, (employee as any)?.employee_id]);
  useEffect(() => {
    if (activeTab !== 'schedule' || !isLoggedIn) return;
    let alive = true;
    (async () => {
      try {
        let days: string[] = [];
        if (isProbation) {
          days = probationWindowDays();
        } else {
          days = empWeekDaysOf(schedWeekSel === 'NEXT' ? 1 : 0);
        }
        if (days.length === 0) { if (alive) { setSchedRange([]); setSchedRangeShifts([]); setSchedRangeLeaves([]); } return; }
        if (alive) setSchedRange(days);
        const myEmpId = (employee as any)?.employee_id;
        const [sh, lv] = await Promise.all([
          apiRequest(`/me/schedule?fromDate=${days[0]}&toDate=${days[days.length - 1]}`).catch(() => []),
          apiRequest(`/leave-requests${myEmpId ? `?employeeId=${encodeURIComponent(myEmpId)}` : ''}`).catch(() => []),
        ]);
        if (!alive) return;
        setSchedRangeShifts(dedupeShifts(Array.isArray(sh) ? sh : []));
        const leaves = Array.isArray(lv) ? lv : [];
        const seenLeaveDates = new Set<string>();
        const filteredLeaves = leaves.filter((l: any) => {
          if (myEmpId && l?.employee_id && l.employee_id !== myEmpId) return false;
          const t = (l as any)?.leave_type;
          if (t !== 'HANG_TUAN' && t !== 'THU_VIEC' && t !== 'DOT_XUAT') return false;
          if (['REJECTED', 'CANCELLED'].includes((l as any)?.status)) return false;
          const reqD = toISODate((l as any)?.requested_date);
          if (!days.includes(reqD)) return false;
          if (seenLeaveDates.has(reqD)) return false;
          seenLeaveDates.add(reqD);
          return true;
        });
        setSchedRangeLeaves(filteredLeaves);
      } catch { /* offline: giữ dữ liệu cũ */ }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    activeTab,
    isLoggedIn,
    (employee as any)?.employee_id,
    (employee as any)?.start_date,
    schedWeekSel,
    schedRefresh,
  ]);

  // Xác nhận đăng ký 5 ngày OFF thử việc -> hệ thống TỰ XẾP 7 ca làm
  const handleSubmitProbationOff = async () => {
    const dates = [...probOffSelected].sort();
    if (dates.length !== 5) {
      showToast('⚠️ Vui lòng chọn đúng 5 ngày OFF trong 12 ngày thử việc!');
      return;
    }
    if (!window.confirm(`Xác nhận đăng ký 5 ngày OFF thử việc (${dates.join(', ')})?\nHệ thống sẽ TỰ XẾP 7 ca làm vào các ngày còn lại. Đã xác nhận KHÔNG đổi lại được (liên hệ Store/HR)!`)) return;
    setProbOffBusy(true);
    try {
      const res: any = await apiRequest('/leaves/probation-off', {
        method: 'POST',
        body: JSON.stringify({ dates }),
      });
      const r = res?.result || res;
      setProbOffDone({ offDates: r.offDates || dates, workDates: r.workDates || [] });
      showToast(`🎉 ĐÃ ĐĂNG KÝ 5 NGÀY OFF THỬ VIỆC! Hệ thống đã tự xếp ${(r.workDates || []).length} ca làm cho bạn.`);
      void loadEmployeeData(employee?.employee_id, true);
    } catch (err: any) {
      showToast(err?.message || 'Lỗi khi đăng ký OFF thử việc!');
    } finally {
      setProbOffBusy(false);
    }
  };

  // Tải ca thật của NV B để chọn ca tráo/nhờ.
  // Dùng API /me/colleague-shifts (xác thực theo chi nhánh hồ sơ, không dính scope token cũ).
  const loadTargetShifts = async (targetEmployeeId: string) => {
    setTargetShifts([]);
    if (!targetEmployeeId) {
      setTargetShiftsLoading(false);
      return;
    }
    setTargetShiftsLoading(true);
    const pickPublished = (all: any) => {
      const deduped = dedupeShifts(Array.isArray(all) ? all : []);
      setTargetShifts(deduped.filter((s: any) => String(s.status || '').trim().toUpperCase() !== 'CANCELLED'));
    };
    try {
      const today = vnTodayStr();
      const all = await apiRequest(`/me/colleague-shifts?employeeId=${encodeURIComponent(targetEmployeeId)}&fromDate=${today}`);
      pickPublished(all);
      if ((all as any[]).length === 0) showToast('Đồng nghiệp chưa có ca nào để tráo/nhờ (hoặc chưa tải xong)! Vui lòng chọn lại.');
    } catch (err: any) {
      // Fallback server cũ chưa có API mới (404 không mã lỗi).
      if (!err?.code && /404/.test(String(err?.message || ''))) {
        try {
          const branchId = employee?.default_branch_id || 'CN130';
          const today = vnTodayStr();
          const all = await apiRequest(`/schedules?branchId=${encodeURIComponent(branchId)}&week=${today}`);
          pickPublished(Array.isArray(all) ? all.filter((s: any) => s.employee_id === targetEmployeeId) : []);
        } catch (e2: any) {
          showToast(e2.message || 'Không tải được lịch của đồng nghiệp!');
        }
        return;
      }
      if (err?.code === 'SESSION_EXPIRED' || /hết hạn|đăng nhập lại/i.test(String(err?.message || ''))) {
        showToast('🔒 Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại!');
        return;
      }
      // Chi nhánh đã ngừng hoạt động → Admin ẩn lịch, không cho đổi ca.
      if (err?.code === 'BRANCH_SCHEDULE_HIDDEN') {
        showToast('🚫 Chi nhánh đã ngừng hoạt động — lịch làm việc đã bị ẩn, không thể đổi ca.');
        return;
      }
      showToast(err.message || 'Không tải được lịch của đồng nghiệp!');
    } finally {
      setTargetShiftsLoading(false);
    }
  };

  const handleSelectSwapTarget = (targetEmployeeId: string) => {
    const col = branchColleagues.find((c: any) => c.employee_id === targetEmployeeId);
    setSwapData(s => ({ ...s, targetEmployeeId, targetEmployeeName: col?.full_name || '', targetShift: '' }));
    loadTargetShifts(targetEmployeeId);
  };

  // Gửi yêu cầu đổi ca THẬT lên server (cả 2 hình thức)
  const handleSubmitSwap = async () => {
    // Chặn bấm đúp / double-tap: 2 POST cùng tick sẽ tạo 2 phiếu trùng nội dung
    // (server cũng chặn SWAP_DUPLICATE, đây là lớp báo sớm).
    if (swapBusyRef.current || actionBusy === 'swap') return;
    if (!swapData.myShift) {
      showToast('⚠️ Vui lòng chọn ca làm của bạn!');
      return;
    }
    if (!swapData.targetEmployeeId) {
      showToast('⚠️ Vui lòng chọn đồng nghiệp!');
      return;
    }
    if (!swapData.targetShift) {
      showToast('⚠️ Đồng nghiệp chưa có ca nào để tráo/nhờ (hoặc chưa tải xong)! Vui lòng chọn lại.');
      return;
    }
    if (!swapData.reason.trim()) {
      showToast('⚠️ Vui lòng nhập lý do đổi ca!');
      return;
    }
    // Chặn sớm ca đã hủy
    const mySh = getAllEmployeeShifts().find((s: any) => s.assignment_id === swapData.myShift);
    if (mySh && !isSwapReadyShift(mySh)) {
      showToast(swapNotReadyMsg('Ca của bạn'));
      return;
    }
    const tgtSh = (targetShifts || []).find((s: any) => s.assignment_id === swapData.targetShift);
    if (tgtSh && !isSwapReadyShift(tgtSh)) {
      showToast(swapNotReadyMsg('Ca của đồng nghiệp'));
      return;
    }
    setActionBusy('swap');
    swapBusyRef.current = true;
    try {
      const res = await apiRequest('/swap-requests', {
        method: 'POST',
        body: JSON.stringify({
          requesterAssignmentId: swapData.myShift,
          targetEmployeeId: swapData.targetEmployeeId,
          targetAssignmentId: swapData.targetShift,
          reason: swapData.reason,
        }),
      });
      const sid = res?.result?.swap_id || res?.swap_id || '';
      showToast(sid ? `✓ Đã gửi yêu cầu đổi ca THẬT! Mã đơn: ${sid}. B đồng ý là 2 ca hoán đổi ngay.` : '✓ Đã gửi yêu cầu đổi ca! Mở danh sách phiếu để kiểm tra trạng thái.');
      setSwapData({ myShift: '', targetEmployeeId: '', targetEmployeeName: '', targetShift: '', reason: '' });
      setTargetShifts([]);
      // Trả kết quả ngay; lịch + phiếu tải nền.
      void loadEmployeeData(employee?.employee_id, true);
      void fetchMySwaps().catch(() => null);
    } catch (err: any) {
      showToast(err.message || 'Lỗi khi gửi yêu cầu đổi ca!');
    } finally {
      swapBusyRef.current = false;
      setActionBusy(null);
    }
  };

  // Thử việc tự đổi ca: WORK_TO_OFF -> đơn nghỉ thật; OFF_TO_WORK chưa có nghiệp vụ server -> hướng dẫn báo Store
  const handleProbationSelfSwap = async () => {
    // Tự đổi ca thử việc (Ca làm ⇄ Nghỉ OFF): hệ thống TỰ DUYỆT NGAY,
    // không cần HR/Store — 2 chiều đều xong trong 1 nút bấm.
    if (!probationSelfSwap.date) {
      showToast(probationSelfSwap.direction === 'WORK_TO_OFF' ? '⚠️ Vui lòng chọn ngày muốn nghỉ!' : '⚠️ Vui lòng chọn ngày muốn đi làm!');
      return;
    }
    setActionBusy('selfswap');
    try {
      const res: any = await apiRequest('/me/probation-self-swap', {
        method: 'POST',
        body: JSON.stringify({
          direction: probationSelfSwap.direction,
          date: probationSelfSwap.date,
          reason: probationSelfSwap.reason,
          ...(probationSelfSwap.direction === 'OFF_TO_WORK'
            ? { shiftCode: probationWorkCode }
            : {}),
        }),
      });
      const r = res?.result || res;
      const workCode = probationWorkCode;
      showToast(probationSelfSwap.direction === 'WORK_TO_OFF'
        ? `✓ Đã tự chuyển nghỉ OFF ngày ${r?.date || probationSelfSwap.date}! Hệ thống tự duyệt — lịch và công đã cập nhật ngay.`
        : `✓ Đã tự xếp đi làm ${codeLabel(workCode)} ngày ${r?.date || probationSelfSwap.date}! Hệ thống tự duyệt — lịch và công đã cập nhật ngay.`);
      void loadEmployeeData(employee?.employee_id, true);
    } catch (err: any) {
      showToast(err.message || 'Lỗi khi tự đổi ca!');
    } finally {
      setActionBusy(null);
    }
  };

  const handleEmergencyLeaveSubmit = async () => {
    if (!emergencyData.reason.trim()) {
      showToast('⚠️ Vui lòng nhập lý do nghỉ khẩn cấp!');
      return;
    }
    // Lượt 1 lần duy nhất: chặn bấm đúp race 2 POST (server cũng chặn, đây là lớp báo sớm).
    if (actionBusy) return;
    setActionBusy('emg-submit');
    try {
      await apiRequest('/leaves', {
        method: 'POST',
        body: JSON.stringify({
          leaveType: 'DOT_XUAT',
          requestedDate: emergencyData.date,
          reason: `[NGHỈ KHẨN CẤP] ${codeLabel((employee as any)?.default_shift_code) || emergencyData.shift} - ${emergencyData.reason}`,
        }),
      });
      // Lượt dùng 1 lần đã bị tiêu thụ ở server — ẩn chức năng ngay lập tức.
      setEmergencyEnabled(false);
      showToast('🚨 ĐÃ GỬI ĐƠN BÁO NGHỈ KHẨN CẤP! Lượt dùng 1 lần của bạn đã hết — chức năng tự ẩn. Dữ liệu đã đồng bộ realtime sang HR Tab 10 và Google Sheets.');
      void loadEmployeeData(employee?.employee_id, true);
    } catch (err: any) {
      if (getErrorCode(err) === 'EMERGENCY_LEAVE_NOT_GRANTED') {
        setEmergencyEnabled(false);
      }
      showToast(err.message || 'Lỗi khi gửi báo nghỉ khẩn cấp');
    } finally {
      setActionBusy(null);
    }
  };

  // Ảnh bằng chứng kèm phiếu bổ sung công: nén ngay trên máy (tái dùng compressPhoto
  // của điểm danh, KHÔNG kiểm tra áo hồng — bằng chứng có thể là ảnh chụp màn hình/giấy tờ).
  const handleEvidenceSelected = async (file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      showToast('⚠️ File không phải ảnh! Vui lòng chụp/chọn ảnh thật.');
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      showToast('⚠️ Ảnh quá lớn (>15MB)! Vui lòng chụp lại.');
      return;
    }
    setEvidenceBusy(true);
    try {
      const dataUrl = await compressPhoto(file);
      if (!dataUrl) {
        showToast('⚠️ Không đọc được ảnh! Vui lòng chụp lại.');
        return;
      }
      setEvidencePhoto(dataUrl);
      showToast('✓ Đã đính kèm ảnh bằng chứng! Ảnh sẽ gửi cùng phiếu cho HR duyệt.');
    } catch {
      showToast('⚠️ Không xử lý được ảnh! Vui lòng chụp lại.');
    } finally {
      setEvidenceBusy(false);
    }
  };

  const handleAdjustmentSubmit = async () => {
    // Chống bấm đúp gửi trùng phiếu (server cũng chặn trùng, đây là lớp báo sớm).
    if (actionBusy === 'adj-submit') return;
    try {
      // Khung giờ tạo phiếu 08:00–21:00 hằng ngày (server chặn cứng, đây là lớp báo sớm).
      if (!ticketWindowOpen) {
        showToast('⏰ Chỉ được tạo phiếu từ 08:00 đến 21:00 hằng ngày! Ngoài giờ hệ thống không nhận phiếu, quay lại trong khung giờ nhé.');
        return;
      }
      if (!adjustmentData.date) {
        showToast('⚠️ Vui lòng chọn ngày sự cố!');
        return;
      }
      if (!adjustmentData.reason.trim()) {
        showToast('⚠️ Vui lòng nhập chi tiết lý do & bằng chứng!');
        return;
      }
      // BẮT BUỘC ảnh bằng chứng: phiếu bổ sung công không có ảnh thì không gửi được.
      // (Server cũng chặn cứng — đây là lớp báo sớm cho NV.)
      if (adjustmentData.type !== 'NGHI_KHAN' && !evidencePhoto) {
        showToast('⚠️ Bắt buộc phải có ảnh bằng chứng mới gửi được phiếu! Chụp hoặc chọn ảnh rồi gửi lại.');
        return;
      }
      // Phiếu bù công ngày: ngày trong tháng hiện tại + điểm (NV thử việc miễn phí).
      if (adjustmentData.type === 'BU_CONG_NGAY') {
        const curYm = vnMonthStr();
        if (String(adjustmentData.date).slice(0, 7) !== curYm) {
          showToast('⚠️ Phiếu bù công ngày chỉ chọn ngày trong tháng hiện tại!');
          return;
        }
        // NV thử việc được miễn điểm hoàn toàn (buCongPointCost = 0).
        if (buCongPointCost > 0 && myPointsBalance < buCongPointCost) {
          showToast(`⚠️ Phiếu bù công ngày tốn ${buCongPointCost} điểm, bạn đang có ${myPointsBalance} điểm (đủ 1 ca check-in + check-out = +2 điểm). Tích thêm điểm rồi gửi lại!`);
          return;
        }
        // Quota realtime: 1 phiếu/tuần, tối đa 4 phiếu/tháng (server chốt cứng).
        if (buCongQuota) {
          const total = Number(buCongQuota.monthLimitTotal ?? 4);
          if (Number(buCongQuota.monthUsed) >= total) {
            showToast(`⚠️ Tháng này bạn đã dùng đủ ${total}/${total} phiếu bù công ngày. Qua tháng mới hệ thống mới mở lại (không cộng dồn phiếu tháng cũ).`);
            return;
          }
          if (Number(buCongQuota.availableNow) <= 0) {
            showToast(`⚠️ Tuần này bạn đã dùng phiếu bù công (${buCongQuota.weekStart} → ${buCongQuota.weekEnd}). Mỗi tuần được 1 phiếu, tuần chưa dùng cộng dồn trong tháng — vui lòng chờ tuần sau.`);
            return;
          }
        }
      }
      setActionBusy('adj-submit');
      if (adjustmentData.type === 'NGHI_KHAN') {
        await apiRequest('/leaves', {
          method: 'POST',
          body: JSON.stringify({
            leaveType: 'DOT_XUAT',
            requestedDate: adjustmentData.date,
            reason: `[NGHỈ KHẨN CẤP] ${adjustmentData.reason.trim()}`,
          }),
        });
        showToast('🚨 ĐÃ GỬI BÁO NGHỈ KHẨN CẤP ĐẾN HR! Dữ liệu đã đồng bộ sang HR Tab 10 và Google Sheets.');
      } else {
        // Bổ sung công/quên check-in-out -> đúng queue Điều Chỉnh Công để Store/HR duyệt
        // (trước đây gửi nhầm sang /leaves loại BO_SUNG_CONG, HR không thấy để duyệt).
        // Chốt đúng ca ĐÚNG NGÀY sự cố (tải riêng theo ngày): không bao giờ rớt về
        // ca ngày khác — gửi sai ngày là duyệt nhầm sang ngày khác.
        const dayShifts = (adjDayShifts || []).filter((s: any) => toISODate(s.date) === adjustmentData.date);
        if (dayShifts.length === 0) {
          showToast(`⚠️ Ngày ${adjustmentData.date} không có ca làm việc nào được xếp! Kiểm tra lại ngày hoặc liên hệ HR xếp ca trước — hệ thống chặn gửi để khỏi duyệt nhầm ngày.`);
          return;
        }
        const shift = dayShifts.find((s: any) => s.assignment_id === adjustShiftId) || dayShifts[0];
        await apiRequest('/attendance/adjustments', {
          method: 'POST',
          body: JSON.stringify({
            assignmentId: shift.assignment_id,
            incidentDate: adjustmentData.date,
            reason: `[${adjustmentData.type}] ${adjustmentData.date}: ${adjustmentData.reason.trim()}`,
            minutesRequested: 0,
            // Ảnh bằng chứng: server upload Drive rồi chỉ lưu Drive ID (không lưu base64).
            ...(evidencePhoto ? { photo_base64: evidencePhoto } : {}),
          }),
        });
        setEvidencePhoto(null);
        showToast('✓ Đã gửi phiếu giải trình bổ sung công đến Cửa Hàng Trưởng và HR!');
      }
      void fetchMyAdjustments().catch(() => null);
      void loadEmployeeData(employee?.employee_id, true);
    } catch (err: any) {
      showToast(err.message || 'Lỗi khi gửi phiếu giải trình!');
    } finally {
      setActionBusy(null);
    }
  };

  // Phiếu lương: 100% dữ liệu thật từ API /me/payslips (đã lọc đúng nhân viên ở server).
  // Không dùng PIN giả hay phiếu mẫu — không có dữ liệu thì báo trống.
  const handleUnlockPayslip = async () => {
    if (actionBusy) return;
    setActionBusy('payslip');
    try {
      const slips = await apiRequest('/me/payslips');
      setPayslips(Array.isArray(slips) ? slips : []);
      setPayslipUnlocked(true);
      if (!Array.isArray(slips) || slips.length === 0) {
        showToast('Chưa có phiếu lương nào được phát hành cho bạn trong kỳ này!');
      }
    } catch (err: any) {
      showToast(err.message || 'Không tải được phiếu lương! Vui lòng thử lại.');
    } finally {
      setActionBusy(null);
    }
  };

  const [confirmSlipBusy, setConfirmSlipBusy] = useState<string | null>(null);
  const handleConfirmPayslip = async (slipId: string, img: string, signerName: string) => {
    if (!img) {
      showToast('⚠️ Vui lòng vẽ chữ ký trước khi xác nhận!');
      return;
    }
    setConfirmSlipBusy(slipId);
    try {
      const confirmRaw: any = await apiRequest(`/me/payslips/${slipId}/confirm`, {
        method: 'POST',
        body: JSON.stringify({ name: signerName || employee?.full_name || '', img }),
      });
      // Backend trả { operationId, result } qua hàng đợi ghi — bóc result.
      const updated = confirmRaw?.result ?? confirmRaw;
      const driveOk = confirmRaw?.driveSync?.ok || updated?.driveSync?.ok || updated?.drive_pdf_id;
      showToast(`✅ Bạn đã ký xác nhận phiếu lương thành công! Phiếu đã trả về Kế toán${driveOk ? ' và PDF đã lên Drive 04' : ''} để chuyển khoản.`);
      setPayslips(prev => prev.map(s => s.item_id === slipId ? {
        ...s,
        ...(updated || {}),
        status: 'CONFIRMED',
        sign_nhanvien: { name: signerName || employee?.full_name || '', at: new Date().toISOString(), img },
      } : s));
    } catch (err: any) {
      showToast(err?.message || 'Lỗi khi ký xác nhận phiếu lương!');
    } finally {
      setConfirmSlipBusy(null);
    }
  };

  // Khiếu nại phiếu lương (PUBLISHED): phiếu trả về Kế toán để kiểm tra lại (COMPLAINED).
  const [complainSlipBusy, setComplainSlipBusy] = useState<string | null>(null);
  const handleComplainPayslip = async (slipId: string, reason: string, detail: string) => {
    if (!String(reason || '').trim()) { showToast('⚠️ Vui lòng chọn lý do khiếu nại!'); return; }
    if (!String(detail || '').trim()) { showToast('⚠️ Vui lòng ghi rõ nội dung khiếu nại!'); return; }
    if (!window.confirm(`Gửi khiếu nại này đến Kế toán? Phiếu sẽ trả về Kế toán để kiểm tra lại (không ký xác nhận phiếu này nữa).\nLý do: ${reason}\nChi tiết: ${String(detail).slice(0, 200)}`)) return;
    setComplainSlipBusy(slipId);
    try {
      const raw: any = await apiRequest(`/me/payslips/${slipId}/complain`, {
        method: 'POST',
        body: JSON.stringify({ reason: String(reason).trim(), detail: String(detail).trim() }),
      });
      const updated = raw?.result ?? raw;
      showToast('✅ Đã gửi khiếu nại đến Kế toán! Phiếu đã trả về Kế toán để kiểm tra lại — phiếu mới sẽ được gửi lại sau.');
      setPayslips(prev => prev.map(s => s.item_id === slipId ? { ...s, ...(updated || {}), status: 'COMPLAINED', complaint_reason: reason, complaint_detail: detail, complaint_at: new Date().toISOString(), complaint_status: 'PENDING' } : s));
    } catch (err: any) {
      showToast(err?.message || 'Lỗi khi gửi khiếu nại phiếu lương!');
    } finally {
      setComplainSlipBusy(null);
    }
  };

  // Determine tabs for role
  const isProbation = String(employee?.employment_status || '').trim().toUpperCase() === 'PROBATION';

  // NHÂN VIÊN KHỐI VĂN PHÒNG (group = VAN_PHONG): bộ 8 tab riêng — lịch hành chính,
  // nghỉ phép 1 ngày/tháng (duyệt Nhân sự → Kế toán → Giám đốc), điểm danh 08:00–08:30
  // + GPS 300m, bổ sung công 4 phiếu/tháng. Nhân viên cửa hàng/xưởng giữ nguyên bộ tab cũ.
  const isOffice = (() => {
    const g = String((employee as any)?.group ?? '').trim().toUpperCase();
    return g === 'VAN_PHONG' || g === 'VANPHONG' || g === 'OFFICE' || g.includes('VĂN PHÒNG') || g.includes('VAN PHONG');
  })();

  // KHỐI SALE: giữ nguyên cổng nhân viên như khối cửa hàng, chỉ đổi ca làm thành 4 ca:
  // Ca 1 07:00–11:00 · Ca 2 11:00–15:00 · Ca 3 15:00–19:00 · Ca 4 19:00–23:00.
  const isSale = isSaleGroup((employee as any)?.group);

  // Lương cơ bản (Kế toán nhập kỳ hiện tại / cấu hình lương) — tải cho khối Sale
  // và làm mới khi Kế toán cập nhật (schedRefresh tăng) hoặc đổi tài khoản.
  useEffect(() => {
    if (!isLoggedIn || !isSale) { setMySalary(null); return; }
    let alive = true;
    apiRequest('/me/salary', { _noCache: true } as any)
      .then((d: any) => { if (alive) setMySalary(d || null); })
      .catch(() => null);
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoggedIn, isSale, employee?.employee_id, schedRefresh]);
  const empShiftCodes = shiftCodesForGroup((employee as any)?.group);
  const codeLabel = (code?: string) => shiftLabel(code, (employee as any)?.group) || String(code || '');
  const codeTimeLabel = (code?: string) => shiftTimeLabel(code, (employee as any)?.group) || '';
  const codeNumLabel = (code?: string) => {
    const m = String(code || '').match(/CA[_\s]*(\d)/i);
    return m ? `Ca ${m[1]}` : (code || 'Ca');
  };
  const shiftBounds = (code?: string): [string, string] => {
    const norm = String(code || '').toUpperCase().replace(/^CA[\s_]*/, 'CA_').replace(/\s+/g, '_');
    const tpl = shiftTemplatesForGroup((employee as any)?.group)[norm];
    if (!tpl) return ['', ''];
    const p = (n: number) => String(n).padStart(2, '0');
    return [`${p(tpl.start_hour)}:${p(tpl.start_minute)}`, `${p(tpl.end_hour)}:${p(tpl.end_minute)}`];
  };
  // Ca đi làm mặc định khi NV thử việc tự chuyển OFF → ĐI LÀM (Sale dùng ca đầu của khối).
  const probationWorkCode = empShiftCodes.includes(String((employee as any)?.default_shift_code || '') as any)
    ? String((employee as any)?.default_shift_code)
    : (empShiftCodes[0] || 'CA_1');

  // Hộp thư tự reset 23h00 mỗi ngày (thông báo cũ bị dọn), còn lịch kiểm tra
  // đầu ra thì vẫn hiệu lực. Mỗi lần mở Trang chủ / Lịch / Thông báo phải tải
  // lại lịch để banner + nút "Vào Meet vấn đáp" không bị mất.
  useEffect(() => {
    if (!isLoggedIn || !isProbation) return;
    if (!['home', 'schedule', 'notifs_salary'].includes(activeTab)) return;
    fetchProbationAssessmentRef.current?.().catch(() => null);
  }, [activeTab, isLoggedIn, isProbation]);

  const officeTabs = [
    { id: 'home', label: '1. Trang chủ', icon: Home },
    { id: 'schedule', label: '2. Lịch làm việc', icon: Calendar },
    { id: 'attendance', label: '3. Điểm danh', icon: Camera, highlight: true },
    { id: 'timesheet', label: '4. Công của tôi', icon: CheckCircle2 },
    { id: 'adjustment', label: '5. Bổ sung công', icon: FileText },
    { id: 'notifs_salary', label: '6. Thông báo & Lương', icon: Bell },
    { id: 'profile', label: '7. Hồ Sơ', icon: User },
    { id: 'support_ai', label: '8. Hỗ trợ 24/7', icon: Sparkles },
  ];

  const probationTabs = [
    { id: 'home', label: '1. Trang chủ', icon: Home },
    { id: 'schedule', label: '2. Lịch thử việc', icon: Calendar },
    { id: 'leave', label: '3. Đăng ký OFF thử việc', icon: Clock },
    { id: 'attendance', label: '4. Điểm danh', icon: Camera, highlight: true },
    { id: 'timesheet', label: '5. Công của tôi', icon: CheckCircle2 },
    { id: 'swap_emergency', label: '6. Tự đổi ca / Nghỉ khẩn', icon: RefreshCw },
    { id: 'rereg', label: '7. Cập Nhật Ca Làm', icon: FileText, beta: true },
    { id: 'adjustment', label: '8. Bổ sung công', icon: FileText },
    { id: 'test_exam', label: '9. Thi TEST', icon: Award },
    { id: 'notifs_salary', label: '10. Thông báo & Lương', icon: Bell },
    { id: 'profile', label: '11. Hồ Sơ', icon: User },
    { id: 'support_ai', label: '12. Hỗ trợ 24/7', icon: Sparkles },
  ];

  // Nhân viên chính thức (Cửa hàng/Xưởng/Sale): tab "Đăng ký OFF tuần" chỉ dành
  // cho Cửa hàng/Xưởng — khối SALE không dùng nên bỏ hẳn, đánh số lại cho liền.
  const officialTabs = (() => {
    const raw: { id: string; label: string; icon: any; highlight?: boolean; beta?: boolean }[] = [
      { id: 'home', label: 'Trang chủ', icon: Home },
      { id: 'schedule', label: 'Lịch làm việc', icon: Calendar },
      ...(isSale ? [] : [{ id: 'leave', label: 'Đăng ký OFF tuần', icon: Clock }]),
      { id: 'attendance', label: 'Điểm danh', icon: Camera, highlight: true },
      { id: 'timesheet', label: 'Công của tôi', icon: CheckCircle2 },
      { id: 'swap_shift', label: 'Đổi ca làm', icon: RefreshCw },
      { id: 'rereg', label: 'Cập Nhật Ca Làm', icon: FileText, beta: true },
      { id: 'emergency_adjust', label: 'Bổ sung công', icon: AlertTriangle },
      { id: 'test_training', label: 'TEST / Đào tạo', icon: Award },
      { id: 'notifs_salary', label: 'Thông báo & Lương', icon: Bell },
      { id: 'profile', label: 'Hồ Sơ', icon: User },
      { id: 'support_ai', label: 'Hỗ trợ 24/7', icon: Sparkles },
    ];
    return raw.map((t, i) => ({ ...t, label: `${i + 1}. ${t.label}` }));
  })();

  // Tab "7. Cập Nhật Ca Làm" CHỈ hiển thị khi Admin BẬT phiếu "Cập Nhật Ca" (enabled === true).
  // Mặc định ẩn hoàn toàn nếu Admin chưa bật hoặc đã đóng.
  const reRegEnabled = !!reRegStatus?.enabled;
  const currentTabs = (isOffice ? officeTabs : isProbation ? probationTabs : officialTabs).filter(
    (t) => (t.id !== 'rereg' || reRegEnabled)
  );

  // Tự động về trang chủ nếu tab đang mở không còn tồn tại (VD: tab Cập Nhật Ca bị Admin đóng).
  const currentTabIds = currentTabs.map((t) => t.id).join(',');
  useEffect(() => {
    if (!isLoggedIn) return;
    if (!currentTabs.some((t) => t.id === activeTab)) {
      setActiveTab('home');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, currentTabIds, isLoggedIn]);

  // Cổng OFF/tuần vừa chuyển sang LOCKED (realtime/tải lại) khi đang đứng ở tab
  // bị khóa (VD mở từ deep-link thông báo) -> đưa về tab Đăng ký OFF, tránh để
  // người dùng thao tác rồi mới ăn 403. Riêng Trang chủ/Điểm danh/Đăng ký OFF
  // luôn được phép (điểm danh là chứng từ công, server không chặn).
  useEffect(() => {
    if (!isLoggedIn || isProbation || isOffice) return;
    if (!weeklyOffGateLocked) return;
    if (GATE_OPEN_TABS.has(activeTab)) return;
    setActiveTab('leave');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [weeklyOffGateLocked, activeTab, isLoggedIn, isProbation, isOffice]);

  // =========================================================================
  // VIEW: PHONE LOGIN
  // =========================================================================
  // Đang xác minh phiên đã lưu với server: đứng ở màn chờ, không cho vào cổng.
  if (!sessionChecked) {
    return (
      <div style={{
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        alignItems: 'center',
        minHeight: '100vh',
        padding: '24px 20px',
        backgroundColor: '#FFF8F4',
        gap: '12px',
      }}>
        <div style={{ fontSize: '40px' }}>🔐</div>
        <div style={{ fontSize: '14px', fontWeight: 800, color: 'var(--brand)' }}>
          Đang kiểm tra phiên đăng nhập...
        </div>
        <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
          Tài khoản chưa đổi PIN sẽ bị bắt đổi ngay, tải lại trang cũng không bỏ qua được.
        </div>
      </div>
    );
  }

  // Cổng bị Admin tạm khóa bảo trì -> chặn TOÀN BỘ (kể cả màn đăng nhập/đổi PIN),
  // hiện màn bảo trì hiện đại thay vì để NV thao tác trong lúc kiểm kê/cập nhật ca.
  if (portalMaint?.active) {
    return (
      <MaintenanceScreen message={portalMaint.message} checking={maintChecking} onRetry={handleRetryMaintenance} />
    );
  }

  // Màn đổi PIN bắt buộc giữ giao diện cũ (an toàn nghiệp vụ 1-5 hàng tháng).
  if (!isLoggedIn && mustChangePin) {
    return (
      <div style={{
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        minHeight: '100vh',
        padding: '24px 20px',
        backgroundColor: '#FFF8F4',
      }}>
        {/* Header Logo */}
        <div style={{ textAlign: 'center', marginBottom: '28px' }}>
          <div style={{
            position: 'relative',
            width: '84px',
            height: '84px',
            borderRadius: '20px',
            backgroundColor: '#FFFFFF',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            margin: '0 auto 12px',
            boxShadow: halloweenTheme ? '0 8px 24px rgba(255, 117, 24, 0.25)' : '0 8px 24px rgba(232, 93, 146, 0.18)',
            border: halloweenTheme ? '2px solid #FF7518' : '2px solid #F8DDE7',
          }}>
            <EmployeeEventLogoAccessory themeId={activePortalThemeId} />
            <div style={{ width: '100%', height: '100%', borderRadius: '18px', overflow: 'hidden' }}>
              <img src="/logo.jpg" alt="Ụm Bò Milk" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
            </div>
          </div>
          <h1 style={{ fontSize: '24px', fontWeight: 800, color: 'var(--brand)', marginBottom: '4px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
            ỤM BÒ MILK
            <EmployeeTitleOrnament themeId={activePortalThemeId} />
          </h1>
          <p style={{ fontSize: '13px', color: 'var(--text-muted)', fontWeight: 600 }}>
            CỔNG NHÂN VIÊN V5.1 (THỬ VIỆC & CHÍNH THỨC)
          </p>
        </div>

        {/* Input Card */}
        <div className="card" style={{ marginBottom: '20px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
            <label style={{ fontSize: '13px', fontWeight: 700, color: 'var(--text)' }}>
              Nhập Số Điện Thoại Nhân Viên
            </label>
            <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
              {loginPhone.replace(/[\s\-\.\(\)]/g, '').length}/10 số
            </span>
          </div>

          <div style={{ position: 'relative', marginBottom: '14px' }}>
            <input
              type="tel"
              maxLength={12}
              placeholder="Ví dụ: 0901111222"
              value={loginPhone}
              onChange={(e) => setLoginPhone(e.target.value)}
              style={{
                width: '100%',
                fontSize: '18px',
                fontWeight: 700,
                letterSpacing: '1px',
                paddingRight: '40px',
                borderColor: checkingStatus === 'ERROR' ? 'var(--danger)' : undefined,
              }}
            />
            {checkingStatus === 'CHECKING' && (
              <div style={{ position: 'absolute', right: '14px', top: '14px', fontSize: '16px' }}>
                ⏳
              </div>
            )}
          </div>

          {checkingStatus === 'CHECKING' && (
            <div style={{
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              color: 'var(--brand)',
              fontSize: '13px',
              fontWeight: 600,
              marginBottom: '16px',
            }}>
              <span>🔄 Đang xác thực SĐT + mã PIN trên Google Sheets Master...</span>
            </div>
          )}

          {!mustChangePin && (
            <>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                <label style={{ fontSize: '13px', fontWeight: 700, color: 'var(--text)' }}>
                  Mã PIN hiện tại (đúng 6 số)
                </label>
              </div>
              <div style={{ position: 'relative', marginBottom: '14px' }}>
                <input
                  type="password"
                  name="ubm-login-pin"
                  autoComplete="new-password"
                  data-lpignore="true"
                  data-1p-ignore="true"
                  inputMode="numeric"
                  maxLength={6}
                  placeholder="Ví dụ: 123456"
                  value={loginPin}
                  onChange={(e) => setLoginPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  onKeyDown={(e) => { if (e.key === 'Enter') handlePhoneLogin(); }}
                  style={{ width: '100%', fontSize: '18px', fontWeight: 700, letterSpacing: '4px' }}
                />
              </div>

              <button
                className={`btn-primary${loading ? ' fx-loading' : ''}`}
                onClick={() => handlePhoneLogin()}
                disabled={loading}
                style={{ width: '100%', padding: '13px', fontSize: '15px', fontWeight: 800, marginBottom: '14px', opacity: loading ? 0.6 : 1 }}
              >
                {loading ? 'ĐANG XÁC THỰC...' : '🔐 ĐĂNG NHẬP'}
              </button>
            </>
          )}

          {mustChangePin && (
            <div style={{ backgroundColor: '#FFFBEB', border: '1.5px solid #F59E0B', borderRadius: 'var(--radius-sm)', padding: '14px', marginBottom: '14px' }}>
              <div style={{ fontWeight: 800, fontSize: '14px', color: '#92400E', marginBottom: '6px' }}>
                🔑 TỚI KỲ ĐỔI PIN ĐỊNH KỲ (HẠN 1-5 HÀNG THÁNG)
              </div>
              <div style={{ fontSize: '12px', color: '#92400E', marginBottom: '12px', lineHeight: '1.5' }}>
                Bạn đang dùng PIN cũ. Hãy tự đặt mã PIN mới (đúng 6 chữ số, khác PIN cũ, không chia sẻ cho ai) để mở khóa hệ thống! Quên PIN cũ thì hỏi HR xem lại mã hiện tại (hệ thống không tự reset PIN).
              </div>
              {!loginPin && (
                <>
                  <label style={{ fontSize: '12px', fontWeight: 700, display: 'block', marginBottom: '4px' }}>Mã PIN cũ hiện tại (bắt buộc nhập lại sau khi tải lại trang):</label>
                  <input
                    type="password"
                    name="ubm-old-pin"
                    autoComplete="new-password"
                    data-lpignore="true"
                    data-1p-ignore="true"
                    inputMode="numeric"
                    maxLength={8}
                    placeholder="Nhập mã PIN cũ"
                    value={oldPinInput}
                    onChange={(e) => setOldPinInput(e.target.value.replace(/\D/g, ''))}
                    style={{ width: '100%', fontSize: '18px', fontWeight: 700, letterSpacing: '4px', marginBottom: '10px' }}
                  />
                </>
              )}
              <label style={{ fontSize: '12px', fontWeight: 700, display: 'block', marginBottom: '4px' }}>Mã PIN mới (đúng 6 số):</label>
              <input
                type="password"
                name="ubm-new-pin"
                autoComplete="new-password"
                data-lpignore="true"
                data-1p-ignore="true"
                inputMode="numeric"
                maxLength={6}
                placeholder="Nhập mã PIN mới 6 số"
                value={newPin}
                onChange={(e) => setNewPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                style={{ width: '100%', fontSize: '18px', fontWeight: 700, letterSpacing: '4px', marginBottom: '10px' }}
              />
              <label style={{ fontSize: '12px', fontWeight: 700, display: 'block', marginBottom: '4px' }}>Xác nhận mã PIN mới:</label>
              <input
                type="password"
                name="ubm-confirm-pin"
                autoComplete="new-password"
                data-lpignore="true"
                data-1p-ignore="true"
                inputMode="numeric"
                maxLength={6}
                placeholder="Nhập lại mã PIN mới 6 số"
                value={confirmPin}
                onChange={(e) => setConfirmPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                onKeyDown={(e) => { if (e.key === 'Enter') handleChangePin(); }}
                style={{ width: '100%', fontSize: '18px', fontWeight: 700, letterSpacing: '4px', marginBottom: '12px' }}
              />
              <button
                className={`btn-primary${loading ? ' fx-loading' : ''}`}
                onClick={handleChangePin}
                disabled={loading}
                style={{ width: '100%', padding: '13px', fontSize: '15px', fontWeight: 800, opacity: loading ? 0.6 : 1 }}
              >
                {loading ? 'ĐANG ĐỔI PIN...' : '✅ ĐỔI PIN & VÀO HỆ THỐNG'}
              </button>
              {!loginPin && (
                <button
                  onClick={() => {
                    setMustChangePin(false);
                    setOldPinInput('');
                    setNewPin('');
                    setConfirmPin('');
                    setLoginError(null);
                  }}
                  style={{ width: '100%', marginTop: '8px', border: 'none', background: 'none', fontSize: '12px', color: 'var(--text-muted)', textDecoration: 'underline', cursor: 'pointer' }}
                >
                  ← Nhập lại SĐT / mã PIN khác
                </button>
              )}
            </div>
          )}

          {loginError && (
            <div style={{
              backgroundColor: 'var(--danger-soft)',
              color: 'var(--danger)',
              padding: '14px',
              borderRadius: 'var(--radius-sm)',
              fontSize: '13px',
              fontWeight: 600,
              display: 'flex',
              alignItems: 'flex-start',
              gap: '10px',
              marginBottom: '16px',
              border: '1px solid #FCA5A5',
            }}>
              <AlertCircle size={20} style={{ flexShrink: 0, marginTop: '2px' }} />
              <div>
                <div style={{ fontWeight: 800, marginBottom: '2px' }}>
                  Từ Chối Đăng Nhập
                </div>
                <div>{loginError}</div>
              </div>
            </div>
          )}

          <p style={{ fontSize: '12px', color: 'var(--text-muted)', lineHeight: '1.4' }}>
            💡 <strong>Bảo mật đăng nhập:</strong> Nhập SĐT (0946914474, 946914474 hoặc 84946914474 đều được) + mã PIN đúng 6 số rồi bấm ĐĂNG NHẬP. Hệ thống KHÔNG tự reset PIN — quên PIN thì hỏi HR xem lại mã hiện tại rồi tự đổi PIN riêng! Tới kỳ 1-5 hàng tháng, hệ thống yêu cầu tự đổi PIN mới từ PIN cũ. Mỗi người giữ PIN riêng — không chia sẻ!
          </p>
          <button
            disabled={actionBusy === 'apibase'}
            onClick={() => { if (actionBusy) return; setActionBusy('apibase'); handleChangeApiBase().finally(() => setActionBusy(null)); }}
            title="Bấm để đổi địa chỉ máy chủ nếu báo lỗi kết nối"
            style={{ marginTop: '10px', border: 'none', background: 'none', fontSize: '11px', color: 'var(--text-muted)', textDecoration: 'underline', cursor: 'pointer', padding: 0 }}
          >
            {actionBusy === 'apibase' ? '⏳ Đang kiểm tra máy chủ...' : `🔌 Máy chủ: ${apiBaseShown || '(chưa xác định)'} — bấm để đổi`}
          </button>
          <div style={{ marginTop: '6px', fontSize: '10px', color: 'var(--text-muted)' }}>
            Bản app: <code>{APP_COMMIT}</code> • Bản API: <code>{apiCommit || 'đang kiểm tra...'}</code>
            {updateReady && (
              <span style={{ color: 'var(--danger)', fontWeight: 700 }}> • Có bản mới — tải lại trang để nhận!</span>
            )}
            {' • '}
            <button
              disabled={actionBusy === 'appver'}
              onClick={async () => {
                if (actionBusy) return;
                setActionBusy('appver');
                try {
                  const r = await checkAppVersionRef.current().catch(() => 'fail' as const);
                  if (r === 'same') showToast('✓ Đang dùng bản mới nhất.');
                  else if (r === 'fail') showToast('⚠️ Không kiểm tra được (mất mạng?)!');
                } finally {
                  setActionBusy(null);
                }
              }}
              style={{ border: 'none', background: 'none', fontSize: '10px', color: 'var(--brand)', textDecoration: 'underline', cursor: 'pointer', padding: 0, fontWeight: 700 }}
            >
              {actionBusy === 'appver' ? '⏳ Đang kiểm tra...' : 'Kiểm tra cập nhật'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Premium 3-step login (SĐT -> PIN 6 ô -> success + confetti). Nhánh đổi PIN ở trên.
  if (!isLoggedIn) {
    return (
      <>
        <PremiumLogin
          initialPhone={loginPhone}
          loading={loading}
          onLogin={handlePremiumLogin}
          onCheckPhone={handleCheckPhone}
          onSuccess={handlePremiumSuccess}
          onCheckUpdate={checkAppVersion}
          scheduledTheme={portalThemeSchedule}
        />
        {updateReady && <UpdateBanner />}
      </>
    );
  }

  // =========================================================================
  // VIEW: TÀI KHOẢN TÀI XẾ — APP RIÊNG (MilkRoute EV)
  // =========================================================================
  // Nhân sự Xưởng chờ xác nhận 1 nhịp để không nháy cổng HR trước khi biết
  // tài khoản có phải tài xế hay không.
  const couldBeEvDriver = (() => {
    const g = String((employee as any)?.group || '').toUpperCase();
    const b = String((employee as any)?.default_branch_id || '').toUpperCase();
    return g === 'XUONG' || b.startsWith('XUONG');
  })();
  if (couldBeEvDriver && evCheckedFor !== String(employee?.employee_id || '')) {
    return (
      <div style={{
        minHeight: '100vh', display: 'flex', flexDirection: 'column',
        alignItems: 'center', justifyContent: 'center', gap: 12,
        background: 'linear-gradient(160deg,#E85D92 0%,#D6457E 100%)', color: '#FFF', padding: 24,
      }}>
        <div style={{
          width: 56, height: 56, borderRadius: 18, backgroundColor: 'rgba(255,255,255,0.16)',
          display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 26,
        }}>🚐</div>
        <div style={{ fontSize: 15, fontWeight: 900 }}>Đang mở ứng dụng tài xế...</div>
        <div style={{ fontSize: 11.5, fontWeight: 600, opacity: 0.85, textAlign: 'center', lineHeight: 1.6 }}>
          Kiểm tra ca vận chuyển & xe được gán
        </div>
      </div>
    );
  }
  if (isEvDriver) {
    return (
      <DriverPortal
        employee={employee}
        showToast={showToast}
        onLogout={handleLogout}
        refreshKey={schedRefresh}
        initialProfile={evProfile}
      />
    );
  }

  // =========================================================================
  // VIEW: LOGGED IN PORTAL
  // =========================================================================
  const { shift: currentShift, all: todayShiftList, phase: currentShiftPhase } = getCurrentShift();

  // Theme sự kiện đang diễn ra áp dụng cho toàn bộ cổng đã đăng nhập (sử dụng activePortalThemeId tự động theo lịch).
  const portalEventTheme = activePortalThemeId ? getThemeConfig(activePortalThemeId) : null;
  const portalThemeVars = (portalEventTheme ? {
    background: portalEventTheme.bgGradient,
    '--brand': portalEventTheme.accentColor,
    '--brand-hover': portalEventTheme.accentColor,
    '--brand-soft': portalEventTheme.badgeBg,
    '--surface': portalEventTheme.cardBg,
    '--border': portalEventTheme.badgeBorder,
    '--border-light': portalEventTheme.badgeBorder,
    '--shadow-card': '0 6px 20px rgba(15, 23, 42, 0.10)',
  } : {}) as React.CSSProperties;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', minHeight: '100vh', backgroundColor: '#FFF8F4', ...portalThemeVars }}>
      {activePortalThemeId && <ThemeAmbientEffects themeId={activePortalThemeId} />}
      {/* HEADER */}
      <header style={{
        padding: '14px 16px',
        backgroundColor: portalEventTheme ? portalEventTheme.cardBg : '#FFFFFF',
        borderBottom: portalEventTheme ? `2px solid ${portalEventTheme.badgeBorder}` : '1px solid var(--border)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        position: 'sticky',
        top: 0,
        zIndex: 50,
        boxShadow: '0 2px 8px rgba(0,0,0,0.03)',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <div style={{
            position: 'relative',
            width: '38px',
            height: '38px',
            borderRadius: '10px',
            backgroundColor: '#FFFFFF',
            border: portalEventTheme ? `2px solid ${portalEventTheme.logoBorderColor}` : '1.5px solid var(--border)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            boxShadow: portalEventTheme ? `0 0 0 3px ${portalEventTheme.logoGlowColor}` : 'none',
          }}>
            <EmployeeEventLogoAccessory themeId={activePortalThemeId} />
            <div style={{ width: '100%', height: '100%', borderRadius: '8px', overflow: 'hidden' }}>
              <img src="/logo.jpg" alt="Ụm Bò Milk" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
            </div>
          </div>
          <div>
            <div style={{ fontWeight: 800, fontSize: '14px', color: 'var(--text)', display: 'flex', alignItems: 'center', gap: '6px' }}>
              {employee?.full_name}
              <EmployeeTitleOrnament themeId={activePortalThemeId} />
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <span className={`badge ${isProbation ? 'badge-brand' : 'badge-success'}`} style={{ fontSize: '10px', padding: '2px 6px' }}>
                {isProbation ? 'Thử việc (12 ngày)' : 'Chính thức'}
              </span>
              <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>{employee?.employee_code} • {employee?.default_branch_id}</span>
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <button onClick={handleLogout} style={{ color: 'var(--text-muted)', padding: '6px' }} title="Đăng xuất">
            <LogOut size={18} />
          </button>
        </div>
      </header>

      {/* DẢI HOA VĂN PHÂN CÁCH SỰ KIỆN TỰ ĐỘNG THEO LỊCH */}
      <EmployeeHeaderDivider themeId={activePortalThemeId} />

      {/* THÔNG BÁO SỰ KIỆN CÓ ĐẾM NGƯỢC CẬP NHẬT GIAO DIỆN */}
      <EventAnnouncementCountdown
        scheduledTheme={portalThemeSchedule}
        currentThemeId={activePortalThemeId || detectCurrentHolidayTheme()}
        onAutoUpdateTheme={() => {
          fetchPortalMaintenanceRef.current().catch(() => null);
        }}
        variant="bar"
      />

      {/* DYNAMIC TOP SUB-BAR: FULL 9 TABS FOR PROBATION / OFFICIAL */}
      <div style={{
        display: 'flex',
        overflowX: 'auto',
        whiteSpace: 'nowrap',
        backgroundColor: portalEventTheme ? portalEventTheme.cardBg : '#FFFFFF',
        borderBottom: portalEventTheme ? `2px solid ${portalEventTheme.badgeBorder}` : '1px solid var(--border)',
        padding: '6px 8px',
        gap: '6px',
        scrollbarWidth: 'none',
      }}>
        {currentTabs.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => handleTabClick(tab.id)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                padding: '6px 12px',
                borderRadius: 'var(--radius-full)',
                fontSize: '12px',
                fontWeight: 700,
                border: isActive ? '1.5px solid var(--brand)' : '1px solid var(--border)',
                backgroundColor: isActive ? 'var(--brand-soft)' : (portalEventTheme ? 'rgba(255,255,255,0.75)' : '#FAFAFA'),
                color: isActive ? 'var(--brand)' : 'var(--text)',
                cursor: 'pointer',
                flexShrink: 0,
              }}
            >
              <Icon size={14} />
              <span>{tab.label}</span>
              {(tab as any).beta && (
                <span style={{
                  fontSize: '9px', fontWeight: 800, padding: '1px 5px', borderRadius: 'var(--radius-full)',
                  backgroundColor: '#FDE68A', color: '#92400E', letterSpacing: '0.5px',
                }}>BETA</span>
              )}
            </button>
          );
        })}
      </div>

      {/* Banner sự kiện đang áp dụng */}
      {portalEventTheme && activePortalThemeId && (
        <div style={{
          margin: '12px 16px 0',
          padding: '10px 14px',
          borderRadius: 'var(--radius-md)',
          backgroundColor: 'rgba(255,255,255,0.94)',
          border: `1.5px solid ${portalEventTheme.badgeBorder}`,
          boxShadow: '0 4px 14px rgba(15, 23, 42, 0.12)',
          display: 'flex',
          alignItems: 'center',
          gap: '10px',
        }}>
          <span style={{ fontSize: '24px', lineHeight: 1 }}>{portalEventTheme.icon}</span>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: '13px', fontWeight: 900, color: portalEventTheme.accentColor }}>
              {portalEventTheme.name}
            </div>
            <div style={{ fontSize: '11px', color: '#64748B', fontWeight: 600 }}>
              {portalEventTheme.dateRangeDesc} • Giao diện sự kiện đang áp dụng
            </div>
          </div>
        </div>
      )}

      {/* Cờ mất mạng: đang xem dữ liệu cũ */}
      {dataStale && (
        <div style={{ margin: '12px 16px 0', padding: '10px 14px', backgroundColor: '#FEF2F2', border: '1px solid #FECACA', borderRadius: 'var(--radius-sm)', fontSize: '12px', fontWeight: 700, color: '#DC2626' }}>
          📡 Mất kết nối máy chủ — đang hiển thị dữ liệu cũ. Kiểm tra mạng rồi kéo xuống tải lại.
        </div>
      )}

      {/* TOAST MESSAGE (phân loại thành công/lỗi + animation + thanh đếm ngược) */}
      {toastMsg && (() => {
        const m = toastMsg;
        const isOk = /🎉|✓|✅|thành công/i.test(m);
        const isErr = !isOk && /⚠️|🚫|❌|⛔|lỗi|không|chưa|thất bại|từ chối|vi phạm|cấm|hết/i.test(m);
        const cls = isErr ? 'fx-toast-danger' : isOk ? 'fx-toast-success' : '';
        return (
          <div key={m} className={`fx-toast ${cls}`}>
            {isErr
              ? <AlertCircle size={16} color="#F87171" style={{ flexShrink: 0 }} />
              : isOk
                ? <span className="fx-pop"><CheckCircle2 size={16} color="#34D399" /></span>
                : <CheckCircle2 size={16} color="var(--brand)" style={{ flexShrink: 0 }} />}
            <span>{m}</span>
          </div>
        );
      })()}

      {/* 5-MINUTE PRE-NOTIFICATION & MANDATORY 2-DAY OFF REGISTRATION BANNER FOR OFFICIAL EMPLOYEES */}
      {!isProbation && !isSale && weeklyOffWindow?.phase === 'REMINDER' && (
        <div style={{
          margin: '12px 16px 0',
          padding: '12px 14px',
          backgroundColor: '#FFFBEB',
          border: '2px solid #F59E0B',
          borderRadius: 'var(--radius-sm)',
          boxShadow: '0 4px 12px rgba(245, 158, 11, 0.15)',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px' }}>
            <Bell size={18} color="#D97706" />
            <strong style={{ fontSize: '13px', color: '#92400E' }}>
              ⏰ SẮP MỞ CỔNG ĐĂNG KÝ 2 NGÀY NGHỈ OFF/TUẦN
            </strong>
          </div>
          <div style={{ fontSize: '12px', color: '#92400E', lineHeight: '1.4' }}>
            Hệ thống đã tự động gửi thông báo trước 5 phút giờ mở cửa đăng ký. Cổng mở lúc{' '}
                <strong>{weeklyOffWindow?.windowOpensAt ? new Date(weeklyOffWindow.windowOpensAt).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', weekday: 'long', day: '2-digit', month: '2-digit' }) : '09h00 Thứ 6'}</strong>{' '}
                đến <strong>09h00 Thứ 7</strong>. Hãy chuẩn bị chọn 2 ngày nghỉ!
          </div>
        </div>
      )}
      {!isProbation && weeklyOffGateLocked && (
        <div style={{
          margin: '12px 16px 0',
          padding: '12px 14px',
          backgroundColor: '#FFF1F2',
          border: '2px solid #F43F5E',
          borderRadius: 'var(--radius-sm)',
          boxShadow: '0 4px 12px rgba(244, 63, 94, 0.15)',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px' }}>
            <Bell size={18} color="#E11D48" />
            <strong style={{ fontSize: '13px', color: '#BE123C' }}>
              ⏰ THÔNG BÁO: ĐANG TRONG THỜI GIAN ĐĂNG KÝ 2 NGÀY NGHỈ OFF/TUẦN
              {(weeklyOffWindow as any)?.manual && (weeklyOffWindow as any)?.manualClosesAt
                ? ` (ADMIN MỞ BÙ — ĐÓNG LÚC ${new Date((weeklyOffWindow as any).manualClosesAt).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit' }).toUpperCase()})`
                : weeklyOffWindow?.windowClosesAt ? ` (ĐÓNG LÚC ${new Date(weeklyOffWindow.windowClosesAt).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', weekday: 'long' }).toUpperCase()})` : ''}
            </strong>
          </div>
          <div style={{ fontSize: '12px', color: '#9F1239', lineHeight: '1.4' }}>
            {(weeklyOffWindow as any)?.manual
              ? <>Admin vừa mở bổ sung cổng đăng ký cho tuần <strong>{(weeklyOffWindow as any)?.targetWeekMon} → {(weeklyOffWindow as any)?.targetWeekSun}</strong>. Tranh thủ đăng ký ngay trước giờ đóng! <strong>Các chức năng khác (Lịch, Đổi ca, Công/Lương...) tạm thời bị KHÓA</strong> cho đến khi bạn hoàn tất đăng ký 2 ngày nghỉ — riêng <strong>Điểm danh vẫn dùng được bình thường</strong>.</>
              : <>Hệ thống đã tự động gửi thông báo trước 5 phút giờ mở cửa đăng ký. Hiện tại đang mở cổng đăng ký 2 ngày nghỉ/tuần định kỳ. <strong>Các chức năng khác (Lịch, Đổi ca, Công/Lương...) tạm thời bị KHÓA</strong> cho đến khi bạn hoàn tất đăng ký 2 ngày nghỉ — riêng <strong>Điểm danh vẫn dùng được bình thường</strong>.</>}
          </div>
          {activeTab !== 'leave' && (
            <button
              onClick={() => setActiveTab('leave')}
              style={{
                marginTop: '10px',
                width: '100%',
                backgroundColor: '#E11D48',
                color: '#FFF',
                border: 'none',
                borderRadius: '6px',
                padding: '9px 12px',
                fontSize: '13px',
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              👉 ĐĂNG KÝ 2 NGÀY NGHỈ OFF NGAY ĐỂ MỞ KHÓA CÁC CHỨC NĂNG KHÁC
            </button>
          )}
        </div>
      )}

      {/* BANNER BẮT ĐIỂM DANH LẠI (GPS vượt 300m) — hiện mọi tab đến khi xử lý */}
      {(() => {
        const redo = (Array.isArray(notifications) ? notifications : []).filter((n: any) =>
          !n.read_at &&
          n.type !== 'CHECKIN_REMINDER' &&
          !/nhắc.*(?:check-?in|điểm danh)/i.test(`${n.title || ''} ${n.summary || ''}`) &&
          (n.target_path === '/attendance') &&
          /(?:vượt|ngoài phạm vi|sai vị trí|bắt buộc điểm danh lại|300m.*vượt)/i.test(`${n.title || ''} ${n.summary || ''}`)
        );
        if (redo.length === 0) return null;
        return (
          <div style={{
            margin: '12px 16px 0',
            padding: '12px 14px',
            backgroundColor: '#FEF2F2',
            border: '2px solid #DC2626',
            borderRadius: 'var(--radius-sm)',
            boxShadow: '0 4px 12px rgba(220, 38, 38, 0.2)',
          }}>
            <div style={{ fontSize: '13px', fontWeight: 800, color: '#991B1B' }}>
              🚨 {redo[0].title || 'GPS vượt phạm vi — bắt buộc điểm danh lại!'}
            </div>
            <div style={{ fontSize: '12px', color: '#7F1D1D', marginTop: '4px' }}>{redo[0].summary || ''}</div>
            <div style={{ display: 'flex', gap: '8px', marginTop: '10px' }}>
              <button
                onClick={() => handleTabClick('attendance')}
                style={{ flex: 1, backgroundColor: '#DC2626', color: '#FFF', border: 'none', borderRadius: '6px', padding: '9px 12px', fontSize: '13px', fontWeight: 700, cursor: 'pointer' }}
              >
                👉 Điểm danh lại ngay
              </button>
              <button
                disabled={actionBusy === 'notif-later'}
                onClick={async () => {
                  if (actionBusy) return;
                  setActionBusy('notif-later');
                  try {
                    await apiRequest(`/me/notifications/${redo[0].inbox_id}/read`, { method: 'POST' });
                    setNotifications((prev: any[]) => prev.map(x => x.inbox_id === redo[0].inbox_id ? { ...x, read_at: new Date().toISOString() } : x));
                  } catch {} finally {
                    setActionBusy(null);
                  }
                }}
                style={{ backgroundColor: '#FFF', color: '#991B1B', border: '1px solid #FCA5A5', borderRadius: '6px', padding: '9px 12px', fontSize: '12px', fontWeight: 700, cursor: 'pointer' }}
              >
                {actionBusy === 'notif-later' ? '⏳...' : 'Để sau'}
              </button>
            </div>
          </div>
        );
      })()}

      {/* BANNER PHIẾU ĐỔI CA CHỜ XÁC NHẬN — hiện mọi tab cho đến khi B bấm Đồng ý/Từ chối */}
      {!isProbation && (mySwaps.some((s: any) => s.target_employee_id === employee?.employee_id && s.status === 'PENDING_PARTNER') || mySwaps.some((s: any) => (s.swap_kind || '') === 'HR_DISPATCH' && s.status === 'PENDING_PARTNER' && !s.target_employee_id)) && (
        <div style={{
          margin: '12px 16px 0',
          padding: '12px 14px',
          backgroundColor: '#FFFBEB',
          border: '2px solid #F59E0B',
          borderRadius: 'var(--radius-sm)',
          boxShadow: '0 4px 12px rgba(245, 158, 11, 0.2)',
        }}>
          <div style={{ fontSize: '13px', fontWeight: 800, color: '#92400E' }}>
            🔔 Bạn có {mySwaps.filter((s: any) => s.target_employee_id === employee?.employee_id && s.status === 'PENDING_PARTNER').length} phiếu đổi ca chờ xác nhận{mySwaps.some((s: any) => (s.swap_kind || '') === 'HR_DISPATCH' && s.status === 'PENDING_PARTNER' && !s.target_employee_id) ? ' + ca HR điều phối đang mở' : ''}!
          </div>
          <div style={{ display: 'flex', gap: '8px', marginTop: '10px' }}>
            <button
              onClick={() => handleTabClick('swap_shift')}
              style={{ flex: 1, backgroundColor: '#D97706', color: '#FFF', border: 'none', borderRadius: '6px', padding: '9px 12px', fontSize: '13px', fontWeight: 700, cursor: 'pointer' }}
            >
              👉 Xem & xác nhận ngay
            </button>
          </div>
        </div>
      )}

      {/* NHẮC LỊCH KIỂM TRA ĐẦU RA Ở MỌI TAB: NV thường ở tab khác (Lịch/Thông báo/
          Chấm công) nên chỉ đặt banner ở Trang chủ là bỏ lỡ link Google Meet. */}
      {isProbation && probationAssessment && !probationAssessment?.meetDone && activeTab !== 'home' && activeTab !== 'schedule' && (() => {
        const a: any = probationAssessment;
        const meetUrl = String(a.meetUrl || '').trim();
        const q = a.quiz;
        const quizPending = !!a.quizTestId && (!q || q.status === 'ASSIGNED');
        return (
          <div style={{ margin: '0 16px', padding: '10px 12px', backgroundColor: '#EFF6FF', border: '2px solid #2563EB', borderRadius: 'var(--radius-sm)', display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: '180px', fontSize: '12px', fontWeight: 800, color: '#1E40AF' }}>
              🎓 Kiểm tra đầu ra thử việc: {a.meetTime} ngày {String(a.meetDate || '').split('-').reverse().join('/')}
            </div>
            {meetUrl ? (
              <a href={meetUrl} target="_blank" rel="noreferrer" style={{ backgroundColor: '#2563EB', color: '#FFF', borderRadius: '6px', padding: '8px 12px', fontSize: '12px', fontWeight: 800, textDecoration: 'none' }}>
                🎥 Vào Meet vấn đáp
              </a>
            ) : null}
            {quizPending ? (
              <button onClick={() => setActiveTab(isProbation ? 'test_exam' : 'test_training')} style={{ backgroundColor: '#FFF', color: '#1E40AF', border: '1.5px solid #2563EB', borderRadius: '6px', padding: '8px 12px', fontSize: '12px', fontWeight: 800, cursor: 'pointer' }}>
                📝 Làm bài trắc nghiệm
              </button>
            ) : null}
          </div>
        );
      })()}

      {/* MAIN CONTENT AREA */}
      <main style={{ padding: '16px', flex: 1, paddingBottom: '32px' }}>

        {/* ========================================================= */}
        {/* TAB 1: TRANG CHỦ */}
        {/* ========================================================= */}
        {activeTab === 'home' && !isOffice && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            {/* BANNER KIỂM TRA ĐẦU RA THỬ VIỆC (Meet vấn đáp + trắc nghiệm) */}
            {isProbation && probationAssessment && !probationAssessment?.meetDone && (() => {
              const a = probationAssessment;
              const meetMs = new Date(`${a.meetDate}T${String(a.meetTime || '09:00').slice(0, 5)}:00+07:00`).getTime();
              const diffMs = Number.isFinite(meetMs) ? meetMs - vnNowMs() : NaN;
              const diffTxt = !Number.isFinite(diffMs) ? '' : diffMs <= 0 ? 'ĐÃ ĐẾN GIỜ — vào ngay!' : (() => {
                const m = Math.floor(diffMs / 60000);
                const d = Math.floor(m / 1440);
                const h = Math.floor((m % 1440) / 60);
                const mm = m % 60;
                return d > 0 ? `Còn ${d} ngày ${h} giờ` : h > 0 ? `Còn ${h} giờ ${mm} phút` : `Còn ${mm} phút`;
              })();
              const q = a.quiz;
              const quizPending = !!a.quizTestId && (!q || q.status === 'ASSIGNED');
              return (
                <div style={{ padding: '12px 14px', backgroundColor: '#EFF6FF', border: '2px solid #2563EB', borderRadius: 'var(--radius-sm)', boxShadow: '0 4px 12px rgba(37, 99, 235, 0.2)' }}>
                  <div style={{ fontSize: '13px', fontWeight: 800, color: '#1E40AF' }}>
                    🎓 Kiểm tra đầu ra thử việc — {a.meetTime} ngày {String(a.meetDate || '').split('-').reverse().join('/')}
                  </div>
                  <div style={{ fontSize: '12px', color: '#1E40AF', marginTop: '4px' }}>
                    1️⃣ Vấn đáp Google Meet {diffTxt ? `(${diffTxt})` : ''} • 2️⃣ Bài trắc nghiệm{quizPending ? ' (đang chờ bạn làm)' : q ? ` (đã nộp: ${q.score ?? '—'}/10)` : ''}.
                    {a.endDate ? <> Ngày hoàn thành thử việc của bạn: <strong>{String(a.endDate).split('-').reverse().join('/')}</strong>.</> : null}
                  </div>
                  <div style={{ display: 'flex', gap: '8px', marginTop: '10px', flexWrap: 'wrap' }}>
                    {String(a.meetUrl || '').trim() ? (
                      <a href={a.meetUrl} target="_blank" rel="noreferrer" style={{ flex: 1, minWidth: '140px', backgroundColor: '#2563EB', color: '#FFF', borderRadius: '6px', padding: '9px 12px', fontSize: '13px', fontWeight: 700, cursor: 'pointer', textDecoration: 'none', textAlign: 'center' }}>
                        🎥 Vào Meet vấn đáp
                      </a>
                    ) : (
                      <span style={{ fontSize: '12px', color: '#B45309', fontWeight: 700 }}>⚠️ HR chưa gắn link Google Meet — vui lòng liên hệ HR.</span>
                    )}
                    {quizPending && (
                      <button
                        onClick={() => setActiveTab(isProbation ? 'test_exam' : 'test_training')}
                        style={{ flex: 1, minWidth: '140px', backgroundColor: '#FFF', color: '#1E40AF', border: '1.5px solid #2563EB', borderRadius: '6px', padding: '9px 12px', fontSize: '13px', fontWeight: 700, cursor: 'pointer' }}
                      >
                        📝 Làm bài trắc nghiệm
                      </button>
                    )}
                  </div>
                </div>
              );
            })()}
            {/* Shift Card */}
            <div className="card" style={{
              background: portalEventTheme
                ? `linear-gradient(135deg, ${portalEventTheme.cardBg} 0%, #FFFFFF 100%)`
                : 'linear-gradient(135deg, #FFFFFF 0%, #FFF8F4 100%)',
              border: portalEventTheme ? `1.5px solid ${portalEventTheme.badgeBorder}` : '1px solid #F0D5DF',
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                <span className="badge badge-brand">Ca làm việc hôm nay</span>
                <span style={{ fontSize: '12px', fontWeight: 600, color: 'var(--brand)' }}>{employee?.default_branch_id}</span>
              </div>
              <div style={{ fontSize: '18px', fontWeight: 800, margin: '6px 0', color: 'var(--text)' }}>
                {currentShift ? shiftLabelOf(currentShift) : '😴 Hôm nay không có ca làm'}
              </div>
              {currentShift && (
                <div style={{ marginBottom: '8px' }}>
                  <span className="badge" style={{
                    backgroundColor: currentShiftPhase === 'LIVE' ? '#DCFCE7' : currentShiftPhase === 'DRAFT' ? '#FEF3C7' : currentShiftPhase === 'UPCOMING' ? '#FEF3C7' : '#F3F4F6',
                    color: currentShiftPhase === 'LIVE' ? '#166534' : currentShiftPhase === 'DRAFT' ? '#92400E' : currentShiftPhase === 'UPCOMING' ? '#92400E' : '#6B7280',
                    fontWeight: 800,
                  }}>
                    {currentShiftPhase === 'LIVE' ? '● Đang trong ca' : currentShiftPhase === 'DRAFT' ? '⏳ Ca nháp — HR chưa phát hành' : currentShiftPhase === 'UPCOMING' ? '⏳ Ca sắp tới' : '✓ Ca đã xong'}
                  </span>
                  {todayShiftList.length > 1 && (
                    <span style={{ fontSize: '11px', color: 'var(--text-muted)', marginLeft: '8px' }}>
                      (hôm nay bạn có {todayShiftList.length} ca)
                    </span>
                  )}
                </div>
              )}
              <p style={{ fontSize: '12px', color: 'var(--text-muted)', marginBottom: '14px' }}>
                {currentShift
                  ? currentShiftPhase === 'DRAFT'
                    ? '⏳ Ca này đã được HR xếp nhưng CHƯA phát hành lịch — chưa tính công và chưa mở điểm danh. Nhờ HR bấm "Phát Hành Lịch" để chốt ca!'
                    : isSale
                      ? 'Ca làm khối Sale do Admin xếp cố định — bấm "ĐIỂM DANH NGAY" để VÀO CA đúng giờ.'
                      : '* Yêu cầu: Mặc áo màu hồng Ụm Bò Milk + đeo bảng tên, có mặt trước 15 phút.'
                  : 'Hôm nay bạn không có lịch làm — nghỉ ngơi nhé! Muốn nhận ca thay, qua tab Đổi ca.'}
              </p>

              {/* Action Buttons */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                <button
                  className="btn-primary"
                  onClick={() => handleTabClick('attendance')}
                  style={{
                    backgroundColor: 'var(--brand)',
                    fontSize: '14px',
                    fontWeight: 800,
                    boxShadow: '0 4px 14px rgba(232, 93, 146, 0.4)',
                  }}
                >
                  <Camera size={16} style={{ marginRight: '6px' }} />
                  ĐIỂM DANH NGAY
                </button>
                <button
                  className="btn-secondary"
                  onClick={() => handleTabClick('schedule')}
                  style={{ fontSize: '13px' }}
                >
                  <Calendar size={16} style={{ marginRight: '6px' }} />
                  Xem Lịch
                </button>
              </div>
            </div>

            {/* Quick Summary Cards */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
              <div className="card" style={{ padding: '12px', textAlign: 'center' }}>
                <div style={{ fontSize: '11px', color: 'var(--text-muted)', fontWeight: 600 }}>Giai đoạn</div>
                <div style={{ fontSize: '15px', fontWeight: 800, color: 'var(--brand)', marginTop: '4px' }}>
                  {isProbation ? 'Thử Việc (Ngày 5/12)' : 'Chính Thức'}
                </div>
              </div>
              <div className="card" style={{ padding: '12px', textAlign: 'center' }}>
                <div style={{ fontSize: '11px', color: 'var(--text-muted)', fontWeight: 600 }}>
                  {isSale ? 'Lương cơ bản' : employee?.group === 'VAN_PHONG' ? 'Hình thức lương' : 'Đơn giá lương'}
                </div>
                <div style={{ fontSize: '15px', fontWeight: 800, color: '#10B981', marginTop: '4px' }}>
                  {isSale
                    ? (Number(mySalary?.baseSalary) > 0
                        ? `${Number(mySalary?.baseSalary).toLocaleString('vi-VN')} đ`
                        : 'Chưa cập nhật')
                    : employee?.group === 'VAN_PHONG'
                      ? 'Theo tháng (LCB + PC)'
                      : `${(employee?.current_rate_per_hour || (isProbation ? 23000 : 25000)).toLocaleString('vi-VN')} đ/h`}
                </div>
              </div>
            </div>

            {/* Quick Actions Row */}
            <div style={{ display: 'grid', gridTemplateColumns: isSale ? 'repeat(2, 1fr)' : 'repeat(3, 1fr)', gap: '8px' }}>
              {!isSale && (
                <button
                  className="btn-secondary"
                  onClick={() => handleTabClick('leave')}
                  style={{ flexDirection: 'column', padding: '10px 4px', height: 'auto', gap: '4px' }}
                >
                  <Clock size={18} color="var(--brand)" />
                  <span style={{ fontSize: '11px', fontWeight: 700 }}>Đăng ký OFF</span>
                </button>
              )}

              <button
                className="btn-secondary"
                onClick={() => handleTabClick(isProbation ? 'swap_emergency' : 'swap_shift')}
                style={{ flexDirection: 'column', padding: '10px 4px', height: 'auto', gap: '4px' }}
              >
                <RefreshCw size={18} color="#2563EB" />
                <span style={{ fontSize: '11px', fontWeight: 700 }}>Đổi Ca Làm</span>
              </button>

              <button
                className="btn-secondary"
                onClick={() => handleTabClick(isProbation ? 'test_exam' : 'test_training')}
                style={{ flexDirection: 'column', padding: '10px 4px', height: 'auto', gap: '4px' }}
              >
                <Award size={18} color="#D97706" />
                <span style={{ fontSize: '11px', fontWeight: 700 }}>Thi TEST</span>
              </button>
            </div>
          </div>
        )}

        {activeTab === 'home' && isOffice && (
          <OfficeHomeView employee={employee} showToast={showToast} refreshKey={schedRefresh} />
        )}


        {/* ========================================================= */}
        {/* TAB 2: LỊCH THỬ VIỆC / LỊCH LÀM VIỆC */}
        {/* ========================================================= */}
        {/* ========================================================= */}
        {/* TAB 2: LỊCH THỬ VIỆC / LỊCH LÀM VIỆC TUẦN */}
        {/* ========================================================= */}
        {isOffice && activeTab === 'schedule' && (
          <OfficeScheduleView employee={employee} showToast={showToast} refreshKey={schedRefresh} />
        )}
        {!isOffice && activeTab === 'schedule' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            {/* Chi nhánh đã ngừng hoạt động (Admin ẩn lịch) → báo rõ thay vì lịch trống. */}
            {branchInfo && branchInfo.schedule_visible === false && (
              <div style={{ padding: '14px 16px', backgroundColor: '#FEF2F2', border: '2px solid #FCA5A5', borderRadius: 'var(--radius-sm)' }}>
                <div style={{ fontSize: '14px', fontWeight: 800, color: '#B91C1C' }}>
                  🚫 Lịch làm việc chi nhánh đã bị ẩn
                </div>
                <div style={{ fontSize: '12.5px', color: '#991B1B', marginTop: '5px', lineHeight: 1.65 }}>
                  Chi nhánh <strong>{branchInfo?.name || branchInfo?.id || (employee as any)?.default_branch_id || ''}</strong> đã ngừng hoạt động.
                  Admin đã ẩn lịch làm việc trên toàn hệ thống nên bạn không xem được lịch.
                  Vui lòng liên hệ Quản lý / Admin nếu cần hỗ trợ.
                </div>
              </div>
            )}
            {/* LỊCH KIỂM TRA ĐẦU RA: thông báo dẫn thẳng về tab Lịch nên phải có
                link Meet ngay tại đây (trước chỉ hiện ở Trang chủ). */}
            {isProbation && probationAssessment && !probationAssessment?.meetDone && (() => {
              const a: any = probationAssessment;
              const meetUrl = String(a.meetUrl || '').trim();
              const q = a.quiz;
              const quizPending = !!a.quizTestId && (!q || q.status === 'ASSIGNED');
              return (
                <div style={{ padding: '12px 14px', backgroundColor: '#EFF6FF', border: '2px solid #2563EB', borderRadius: 'var(--radius-sm)', boxShadow: '0 4px 12px rgba(37, 99, 235, 0.2)' }}>
                  <div style={{ fontSize: '13px', fontWeight: 800, color: '#1E40AF' }}>
                    🎓 Kiểm tra đầu ra thử việc — {a.meetTime} ngày {String(a.meetDate || '').split('-').reverse().join('/')}
                  </div>
                  <div style={{ fontSize: '12px', color: '#1E40AF', marginTop: '4px' }}>
                    1️⃣ Vấn đáp Google Meet • 2️⃣ Bài trắc nghiệm{quizPending ? ' (đang chờ bạn làm)' : q ? ` (đã nộp: ${q.score ?? '—'}/10)` : ''}.
                    {a.endDate ? <> Ngày hoàn thành thử việc: <strong>{String(a.endDate).split('-').reverse().join('/')}</strong>.</> : null}
                  </div>
                  <div style={{ display: 'flex', gap: '8px', marginTop: '10px', flexWrap: 'wrap' }}>
                    {meetUrl ? (
                      <a href={meetUrl} target="_blank" rel="noreferrer" style={{ flex: 1, minWidth: '140px', backgroundColor: '#2563EB', color: '#FFF', borderRadius: '6px', padding: '9px 12px', fontSize: '13px', fontWeight: 700, cursor: 'pointer', textDecoration: 'none', textAlign: 'center' }}>
                        🎥 Vào Meet vấn đáp
                      </a>
                    ) : (
                      <span style={{ fontSize: '12px', color: '#B45309', fontWeight: 700 }}>⚠️ HR chưa gắn link Google Meet — vui lòng liên hệ HR.</span>
                    )}
                    {quizPending && (
                      <button
                        onClick={() => setActiveTab(isProbation ? 'test_exam' : 'test_training')}
                        style={{ flex: 1, minWidth: '140px', backgroundColor: '#FFF', color: '#1E40AF', border: '1.5px solid #2563EB', borderRadius: '6px', padding: '9px 12px', fontSize: '13px', fontWeight: 700, cursor: 'pointer' }}
                      >
                        📝 Làm bài trắc nghiệm
                      </button>
                    )}
                  </div>
                </div>
              );
            })()}
            <div className="card" style={{ padding: '16px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
              {/* Header Card */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '8px' }}>
                <div>
                  <h3 style={{ fontSize: '16px', fontWeight: 800, color: 'var(--text)', margin: 0, display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <CalendarDays size={18} color="var(--brand)" />
                    {isProbation ? '2. Lịch Thử Việc Chu Kỳ 12 Ngày' : '2. Lịch Làm Việc Tuần'}
                  </h3>
                  <p style={{ fontSize: '12px', color: 'var(--text-muted)', marginTop: '4px', marginBottom: 0 }}>
                    {isProbation
                      ? 'Quy định thử việc: 12 ngày (7 ngày làm việc thực tế, 5 ngày nghỉ OFF chuẩn định biên).'
                      : (() => {
                        const d = empWeekDaysOf(schedWeekSel === 'NEXT' ? 1 : 0);
                        const fmt = (s: string) => `${s.slice(8, 10)}/${s.slice(5, 7)}`;
                        return `Lịch làm việc tuần ${fmt(d[0])} – ${fmt(d[6])} (Thứ Hai đến Chủ Nhật).`;
                      })()}
                  </p>
                </div>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', padding: '4px 10px', borderRadius: '999px', backgroundColor: '#ECFDF5', border: '1px solid #A7F3D0', color: '#065F46', fontSize: '11px', fontWeight: 800 }}>
                  <span style={{ width: '6px', height: '6px', borderRadius: '50%', backgroundColor: '#10B981', display: 'inline-block' }} />
                  Đã Phát (PUBLISHED)
                </div>
              </div>

              {/* Chuyển Tuần này / Tuần sau: HR publish lịch tuần sau xong NV mở xem ngay */}
              {!isProbation && (() => {
                const t = empWeekDaysOf(0);
                const n = empWeekDaysOf(1);
                const fmt = (s: string) => `${s.slice(8, 10)}/${s.slice(5, 7)}`;
                const btn = (sel: 'THIS' | 'NEXT', label: string) => (
                  <button
                    key={sel}
                    onClick={() => { schedWeekTouched.current = true; setSchedWeekSel(sel); }}
                    style={{
                      padding: '7px 12px', borderRadius: '999px', fontSize: '12px', fontWeight: 800, cursor: 'pointer',
                      border: schedWeekSel === sel ? '1.5px solid var(--brand)' : '1px solid var(--border)',
                      backgroundColor: schedWeekSel === sel ? '#FFF0F5' : '#FFFFFF',
                      color: schedWeekSel === sel ? 'var(--brand)' : 'var(--text-muted)',
                    }}
                  >
                    {label}
                  </button>
                );
                return (
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                    {btn('THIS', `Tuần này (${fmt(t[0])}–${fmt(t[6])})`)}
                    {btn('NEXT', `Tuần sau (${fmt(n[0])}–${fmt(n[6])})`)}
                  </div>
                );
              })()}

              {isProbation && probationAssessment?.endDate && (
                <div style={{ fontSize: '12px', fontWeight: 700, color: '#1E40AF', backgroundColor: '#EFF6FF', border: '1px solid #BFDBFE', borderRadius: 'var(--radius-sm)', padding: '10px 12px', lineHeight: 1.5 }}>
                  🎓 <strong>Ngày hoàn thành thử việc:</strong> {String(probationAssessment.endDate).split('-').reverse().join('/')} — HR sẽ gửi lịch kiểm tra đầu ra (Meet + trắc nghiệm) trước ngày này.
                </div>
              )}

              {/* NV thử việc: bạn có đang đẩy nhanh (2 ca/ngày) không */}
              {isProbation && myShifts.length > 0 && (() => {
                const density = shiftDensityOf(myShifts);
                if (density.multiDays.length === 0) {
                  return (
                    <div style={{ fontSize: '12px', color: 'var(--text-muted)', backgroundColor: '#F9FAFB', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: '10px 12px', fontWeight: 600 }}>
                      📅 Bạn đang làm chuẩn <strong>1 ca/ngày</strong> • Tổng <strong>{density.total} ca</strong> đã xếp. Muốn đẩy nhanh 2 ca/ngày thì báo Store xếp thêm ca.
                    </div>
                  );
                }
                return (
                  <div style={{ fontSize: '12px', color: '#92400E', backgroundColor: '#FFFBEB', border: '1.5px solid #F59E0B', borderRadius: 'var(--radius-sm)', padding: '10px 12px', lineHeight: 1.6 }}>
                    <div style={{ fontWeight: 800, fontSize: '13px' }}>⚡ Bạn đang đẩy nhanh: {density.multiDays.length} ngày làm 2 ca!</div>
                    {density.multiDays.map(m => (
                      <div key={m.date}>• <strong>{m.date.slice(8, 10)}/{m.date.slice(5, 7)}</strong>: {m.codes} ({m.count} ca)</div>
                    ))}
                    <div style={{ marginTop: '4px' }}>Tổng <strong>{density.total} ca</strong> đã xếp trong kỳ thử việc.</div>
                  </div>
                );
              })()}

              {/* Lịch theo NGÀY đầy đủ trạng thái */}
              {(() => {
                const todayStr = vnTodayStr();
                const dowName = (s: string) => ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'][new Date(`${s}T00:00:00Z`).getUTCDay()];
                const fullDowName = (s: string) => ['Chủ Nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'][new Date(`${s}T00:00:00Z`).getUTCDay()];
                const fmtD = (s: string) => `${s.slice(8, 10)}/${s.slice(5, 7)}`;
                const fmtHM = (iso?: string) => {
                  const t = new Date(iso || '').getTime();
                  if (!Number.isFinite(t)) return '';
                  const d = new Date(t);
                  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
                };

                const getBranchDisplayName = (bId?: string) => {
                  if (!bId) return 'Chi nhánh phụ trách';
                  const id = String(bId).toUpperCase();
                  if (id === 'CN130' || id === 'CN1') return 'CN1: 130 Vạn Kiếp (Bình Thạnh)';
                  if (id === 'CN261' || id === 'CN2') return 'CN2: 261 Tô Hiến Thành (Q.10)';
                  if (id === 'CN120' || id === 'CN3') return 'CN3: 120 Hoàng Diệu 2 (Thủ Đức)';
                  if (id === 'CN111' || id === 'CN4') return 'CN4: 111 Tôn Đản (Q.4)';
                  if (id === 'VAN_PHONG') return 'Văn Phòng Công Ty';
                  if (id === 'XUONG_SX' || id === 'XUONG') return 'Xưởng Sản Xuất';
                  return bId;
                };

                const getShiftMeta = (shiftCode?: string, startAt?: string, endAt?: string) => {
                  const code = String(shiftCode || '').toUpperCase();
                  const norm = code.replace(/^CA[\s_]*/, 'CA_').replace(/\s+/g, '_');
                  const num = String((norm.match(/CA_?(\d)/) || [])[1] || '');
                  const timeStr = (startAt && endAt) ? `${fmtHM(startAt)} – ${fmtHM(endAt)}` : '';
                  const tplTime = shiftTimeLabel(norm, (employee as any)?.group)?.replace('–', ' – ') || '';
                  const hours = shiftHoursOf(norm, (employee as any)?.group);
                  const palette: Record<string, any> = {
                    '1': { title: isSale ? 'Ca 1 (07:00–11:00)' : 'Ca 1 (Ca Sáng)', icon: '☀️', accent: '#D97706', bg: '#FFFDF5', border: '#FDE68A', badgeBg: '#FEF3C7', badgeFg: '#92400E' },
                    '2': { title: isSale ? 'Ca 2 (11:00–15:00)' : 'Ca 2 (Ca Chiều)', icon: '🌤️', accent: '#0284C7', bg: '#F8FCFF', border: '#BAE6FD', badgeBg: '#E0F2FE', badgeFg: '#075985' },
                    '3': { title: isSale ? 'Ca 3 (15:00–19:00)' : 'Ca 3 (Ca Tối)', icon: '🌙', accent: '#7C3AED', bg: '#FAF8FF', border: '#DDD6FE', badgeBg: '#F3E8FF', badgeFg: '#6B21A8' },
                    '4': { title: 'Ca 4 (19:00–23:00)', icon: '🌙', accent: '#BE185D', bg: '#FFF7FA', border: '#FBCFE8', badgeBg: '#FCE7F0', badgeFg: '#9D174D' },
                  };
                  const p = palette[num];
                  if (p) {
                    return { ...p, time: timeStr || tplTime || 'Theo phân công', duration: hours ? `${hours} giờ` : '' };
                  }
                  return {
                    title: shiftCode || 'Ca Làm Việc',
                    time: timeStr || tplTime || 'Theo phân công',
                    duration: hours ? `${hours} giờ` : '',
                    icon: '💼',
                    accent: '#E85D92',
                    bg: '#FFF8FA',
                    border: '#FBCFE8',
                    badgeBg: '#FCE7F0',
                    badgeFg: '#9D174D',
                  };
                };

                // Ca trong dải (gộp tải theo dải + realtime), khử trùng, bỏ ca đã hủy.
                // Hiện Y NHƯ quản trị (kể cả ca nháp) để 2 bên khớp ngày/ca —
                // 1. Thu thập ca, loại bỏ ca đã hủy (CANCELLED) và khử trùng theo assignment_id
                const draftDaySet = new Set<string>();
                for (const s of [...(schedRangeShifts || []), ...(myShifts || [])]) {
                  if (!isDraftShift(s)) continue;
                  const d = toISODate(s?.date);
                  if (d) draftDaySet.add(d);
                }
                // Dùng chung đúng bộ khử trùng/chuẩn hóa ngày với Trang chủ & Đổi ca
                // để cả 3 nơi luôn hiển thị cùng một tập ca (không lệch ngày/ca).
                const rangeShifts = dedupeShifts([...(schedRangeShifts || []), ...(myShifts || [])]);

                // Tập ca trong dải (gộp cả ca đã duyệt và ca được phân công để khớp Toàn Cảnh Tuần)
                const liveShifts = rangeShifts;
                const days = schedRange.length > 0 ? schedRange : [];
                if (days.length === 0) {
                  return (
                    <div style={{ padding: '28px 20px', textAlign: 'center', backgroundColor: '#F9FAFB', borderRadius: 'var(--radius-md)', border: '1px dashed var(--border)', color: 'var(--text-muted)', fontSize: '13px' }}>
                      {isProbation
                        ? 'Hồ sơ chưa có ngày bắt đầu thử việc! Liên hệ HR bổ sung để hiện dải 12 ngày.'
                        : 'Chưa tải được tuần hiện tại. Vui lòng kiểm tra kết nối mạng rồi tải lại trang.'}
                    </div>
                  );
                }

                // 1. Tập hợp ca làm việc và các ngày có ca trong dải `days`
                // Tính toàn bộ ca hiển thị trên lịch để nút "Có Ca" và Toàn Cảnh Tuần luôn khớp nhau 100%.
                const shiftsInDays = rangeShifts.filter((s: any) => days.includes(toISODate(s.date)));
                const workDaysSet = new Set(shiftsInDays.map((s: any) => toISODate(s.date)));
                const workDaysCount = workDaysSet.size;
                const workCount = shiftsInDays.length;

                // 2. Ngày có đơn nghỉ phép hợp lệ trong dải `days`
                const leaveDatesInDays = new Set(
                  (schedRangeLeaves || [])
                    .map((l: any) => toISODate(l.requested_date))
                    .filter((d: string) => days.includes(d))
                );

                // 3. Ngày Nghỉ OFF trong dải `days`: ngày KHÔNG có ca làm việc.
                // Đi làm thì không còn OFF — ngày có ca làm việc thì tính vào Có Ca.
                const offDays = days.filter(d => !workDaysSet.has(d));
                // Ngày CHỈ có ca nháp (không có ca đã phát hành nào) — cảnh báo rõ
                // để NV không tưởng đây là ca đã chốt/điểm danh được.
                const draftOnlyDays = days.filter(
                  d => draftDaySet.has(d)
                    && !rangeShifts.some((s: any) => toISODate(s.date) === d && !isDraftShift(s))
                );
                const offDaysSet = new Set(offDays);
                const offCount = offDays.length;

                // Tóm tắt trạng thái hôm nay
                const todayShifts = rangeShifts.filter((s: any) => toISODate(s.date) === todayStr);
                const todayOffs = (schedRangeLeaves || []).filter((l: any) => toISODate(l.requested_date) === todayStr);
                const isTodayOff = offDaysSet.has(todayStr);
                const todaySummary = todayShifts.length > 0
                  ? `${todayShifts.length} Ca làm việc`
                  : (todayOffs.length > 0 || isTodayOff)
                  ? (isProbation ? 'Nghỉ OFF thử việc' : 'Nghỉ OFF tuần')
                  : 'Không có ca';

                // Trạng thái 1 ca (điểm danh tính gộp cả ca trùng đã gộp _mergedAids)
                const shiftStatusOf = (sh: any) => {
                  const aids = [(sh as any).assignment_id, ...((sh as any)._mergedAids || [])].filter(Boolean);
                  const evts = (myAttendanceHistory || []).filter((e: any) => aids.length > 0 ? aids.includes((e as any).assignment_id) : (e as any).assignment_id === sh.assignment_id);
                  const hasIn = evts.some((e: any) => e.type === 'CHECK_IN');
                  const hasOut = evts.some((e: any) => e.type === 'CHECK_OUT');
                  const absent = evts.some((e: any) => e.type === 'ABSENT');
                  const inE = evts.find((e: any) => e.type === 'CHECK_IN');
                  const outE = evts.find((e: any) => e.type === 'CHECK_OUT');
                  const startMs = sh.start_at ? new Date(sh.start_at).getTime() : NaN;
                  const endMs = sh.end_at ? new Date(sh.end_at).getTime() : NaN;
                  const inMs = inE?.client_time ? new Date(inE.client_time).getTime() : NaN;
                  const pastDay = toISODate(sh.date) < todayStr;
                  const locked = !hasIn && Number.isFinite(startMs) && vnNowMs() - (startMs as number) > 3 * 60 * 60 * 1000;
                  const complete = hasIn && hasOut;
                  const isAbsent = !hasIn && absent;
                  const missingOut = hasIn && !hasOut && (Number.isFinite(endMs) && vnNowMs() - (endMs as number) > 30 * 60 * 1000 || pastDay || (Number.isFinite(inMs) && vnNowMs() - (inMs as number) > 12 * 60 * 60 * 1000));

                  if (complete) {
                    return {
                      label: '✓ Đã hoàn thành',
                      detail: `Vào ${fmtHM(inE?.client_time)} – Ra ${fmtHM(outE?.client_time)}`,
                      bg: '#ECFDF5',
                      fg: '#065F46',
                      bd: '1px solid #A7F3D0',
                      icon: '✓',
                    };
                  }
                  if (isAbsent) {
                    return {
                      label: '🔴 Vắng không phép',
                      detail: 'Hệ thống tự ghi vắng do không điểm danh',
                      bg: '#FEF2F2',
                      fg: '#991B1B',
                      bd: '1px solid #FECACA',
                      icon: '✕',
                    };
                  }
                  if (locked) {
                    return {
                      label: '🔒 Đã khóa ca',
                      detail: 'Quá 3h không điểm danh vào ca',
                      bg: '#F1F5F9',
                      fg: '#475569',
                      bd: '1px solid #CBD5E1',
                      icon: '🔒',
                    };
                  }
                  if (missingOut) {
                    return {
                      label: '⚠️ Thiếu check-out',
                      detail: `Vào lúc ${fmtHM(inE?.client_time)} nhưng chưa check-out`,
                      bg: '#FFF7ED',
                      fg: '#9A3412',
                      bd: '1px solid #FFEDD5',
                      icon: '◐',
                    };
                  }
                  if (hasIn) {
                    return {
                      label: '▶ Đang làm việc',
                      detail: `Đã check-in lúc ${fmtHM(inE?.client_time)}`,
                      bg: '#FFFBEB',
                      fg: '#92400E',
                      bd: '1px solid #FDE68A',
                      icon: '▶',
                    };
                  }
                  // Ca NHÁP: HR đã xếp nhưng CHƯA phát hành lịch → không được ghi
                  // "Lịch đã duyệt / sẵn sàng điểm danh" (trước đây gây hiểu nhầm
                  // là có ca nhưng Điểm danh lại báo "chưa phát hành").
                  if (isDraftShift(sh)) {
                    return {
                      label: '⏳ Ca nháp — chờ HR phát hành',
                      detail: 'Chưa tính công • Chưa mở điểm danh',
                      bg: '#FEF3C7',
                      fg: '#92400E',
                      bd: '1px solid #FDE68A',
                      icon: '⏳',
                    };
                  }
                  if (toISODate(sh.date) === todayStr) {
                    return {
                      label: '⏱️ Ca hôm nay',
                      detail: 'Sẵn sàng điểm danh khi có mặt tại chi nhánh',
                      bg: '#FFF0F5',
                      fg: '#BE185D',
                      bd: '1px solid #FBCFE8',
                      icon: '⏱️',
                    };
                  }
                  return {
                    label: 'Chưa điểm danh',
                    detail: 'Lịch đã duyệt • Chờ đến ngày làm việc',
                    bg: '#FFFFFF',
                    fg: '#64748B',
                    bd: '1px solid #E2E8F0',
                    icon: '📅',
                  };
                };

                // Lọc ngày theo bộ lọc (Tất cả / Có ca / Nghỉ OFF)
                const displayedDays = days.filter(d => {
                  if (schedFilter === 'WORK') {
                    return workDaysSet.has(d);
                  }
                  if (schedFilter === 'OFF') {
                    return offDaysSet.has(d);
                  }
                  return true;
                });

                return (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                    {/* KPI Summary Cards */}
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px' }}>
                      <div style={{ backgroundColor: '#EFF6FF', border: '1px solid #BFDBFE', borderRadius: '12px', padding: '10px', display: 'flex', flexDirection: 'column', gap: '3px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '5px', fontSize: '11px', fontWeight: 700, color: '#1D4ED8' }}>
                          <Briefcase size={13} />
                          <span>Ca Làm Việc</span>
                        </div>
                        <div style={{ fontSize: '18px', fontWeight: 800, color: '#1E40AF', marginTop: '2px' }}>
                          {workCount} <span style={{ fontSize: '12px', fontWeight: 600 }}>ca</span>
                        </div>
                        <div style={{ fontSize: '10px', color: '#3B82F6' }}>
                          ~{workCount * 5} giờ dự kiến
                        </div>
                      </div>

                      <div style={{ backgroundColor: '#ECFDF5', border: '1px solid #A7F3D0', borderRadius: '12px', padding: '10px', display: 'flex', flexDirection: 'column', gap: '3px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '5px', fontSize: '11px', fontWeight: 700, color: '#059669' }}>
                          <Palmtree size={13} />
                          <span>Nghỉ OFF</span>
                        </div>
                        <div style={{ fontSize: '18px', fontWeight: 800, color: '#065F46', marginTop: '2px' }}>
                          {offCount} <span style={{ fontSize: '12px', fontWeight: 600 }}>ngày</span>
                        </div>
                        <div style={{ fontSize: '10px', color: '#10B981' }}>
                          {isProbation ? '5 ngày OFF thử việc' : 'Theo lịch đã duyệt'}
                        </div>
                      </div>

                      <div style={{ backgroundColor: '#FDF2F8', border: '1px solid #FBCFE8', borderRadius: '12px', padding: '10px', display: 'flex', flexDirection: 'column', gap: '3px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '5px', fontSize: '11px', fontWeight: 700, color: '#DB2777' }}>
                          <Sparkles size={13} />
                          <span>Hôm Nay</span>
                        </div>
                        <div style={{ fontSize: '13px', fontWeight: 800, color: '#9D174D', marginTop: '3px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {todaySummary}
                        </div>
                        <div style={{ fontSize: '10px', color: '#E85D92' }}>
                          {fmtD(todayStr)} ({dowName(todayStr)})
                        </div>
                      </div>
                    </div>

                    {/* Interactive Week Calendar Strip */}
                    {draftOnlyDays.length > 0 && (
                      <div style={{ fontSize: '12px', color: '#92400E', backgroundColor: '#FFFBEB', border: '1px solid #FDE68A', borderRadius: '10px', padding: '8px 10px', lineHeight: 1.5 }}>
                        ⏳ {draftOnlyDays.length} ngày có ca nháp chờ HR phát hành ({draftOnlyDays.join(', ')}) — chưa tính công, báo HR phát hành lịch!
                      </div>
                    )}
                    <div style={{ backgroundColor: '#FAF8F6', border: '1px solid #EFE4DE', borderRadius: '14px', padding: '10px 8px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0 4px' }}>
                        <span style={{ fontSize: '11px', fontWeight: 800, color: 'var(--text)', textTransform: 'uppercase', letterSpacing: '0.4px' }}>
                          📅 Toàn Cảnh {isProbation ? 'Thử Việc' : 'Tuần'} ({days[0] && fmtD(days[0])} → {days[days.length - 1] && fmtD(days[days.length - 1])})
                        </span>
                        <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>Chạm để tới ngày</span>
                      </div>

                      <div style={{ display: 'flex', gap: '4px', overflowX: isProbation ? 'auto' : 'visible', paddingBottom: isProbation ? '4px' : '0' }}>
                        {days.map((d) => {
                          const isToday = d === todayStr;
                          const dayShifts = rangeShifts.filter((s: any) => toISODate(s.date) === d);
                          const isOffDay = offDaysSet.has(d);
                          const dayDraftOnly = dayShifts.length > 0 && dayShifts.every((s: any) => isDraftShift(s));
                          return (
                            <div
                              key={`strip-${d}`}
                              onClick={() => {
                                const el = document.getElementById(`sched-day-${d}`);
                                if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                              }}
                              style={{
                                flex: isProbation ? '0 0 52px' : 1,
                                display: 'flex',
                                flexDirection: 'column',
                                alignItems: 'center',
                                padding: '8px 2px',
                                borderRadius: '10px',
                                cursor: 'pointer',
                                backgroundColor: isToday ? 'var(--brand-soft)' : '#FFFFFF',
                                border: isToday ? '2px solid var(--brand)' : '1px solid var(--border)',
                                boxShadow: isToday ? '0 3px 10px rgba(232, 93, 146, 0.2)' : 'none',
                                transition: 'all 0.15s ease',
                              }}
                            >
                              <span style={{ fontSize: '11px', fontWeight: isToday ? 800 : 700, color: isToday ? 'var(--brand)' : 'var(--text-muted)' }}>
                                {dowName(d)}
                              </span>
                              <span style={{ fontSize: '14px', fontWeight: 800, color: isToday ? 'var(--brand)' : 'var(--text)', margin: '2px 0' }}>
                                {d.slice(8, 10)}
                              </span>
                              <div style={{ minHeight: '16px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                                {dayShifts.length > 0 ? (
                                  <span style={{ fontSize: '9px', fontWeight: 800, color: dayDraftOnly ? '#92400E' : '#7C3AED', backgroundColor: dayDraftOnly ? '#FEF3C7' : '#F3E8FF', borderRadius: '4px', padding: '1px 4px' }}>
                                    {empShiftCodes.includes(String(dayShifts[0].shift_code) as any) ? codeNumLabel(dayShifts[0].shift_code) : `${dayShifts.length} ca`}
                                    {dayDraftOnly ? ' • Nháp' : ''}
                                  </span>
                                ) : isOffDay ? (
                                  <span style={{ fontSize: '9px', fontWeight: 800, color: '#065F46', backgroundColor: '#D1FAE5', borderRadius: '4px', padding: '1px 4px' }}>
                                    OFF
                                  </span>
                                ) : (
                                  <span style={{ fontSize: '10px', color: '#CBD5E1', fontWeight: 700 }}>•</span>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    {/* Filter Pills */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <button
                        type="button"
                        onClick={() => setSchedFilter('ALL')}
                        style={{
                          flex: 1,
                          minHeight: '34px',
                          padding: '6px 10px',
                          borderRadius: '8px',
                          fontSize: '12px',
                          fontWeight: 700,
                          backgroundColor: schedFilter === 'ALL' ? 'var(--brand)' : '#FFFFFF',
                          color: schedFilter === 'ALL' ? '#FFFFFF' : 'var(--text-muted)',
                          border: schedFilter === 'ALL' ? 'none' : '1px solid var(--border)',
                          boxShadow: schedFilter === 'ALL' ? '0 2px 8px rgba(232, 93, 146, 0.25)' : 'none',
                        }}
                      >
                        Tất Cả ({days.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setSchedFilter('WORK')}
                        style={{
                          flex: 1,
                          minHeight: '34px',
                          padding: '6px 10px',
                          borderRadius: '8px',
                          fontSize: '12px',
                          fontWeight: 700,
                          backgroundColor: schedFilter === 'WORK' ? '#1D4ED8' : '#FFFFFF',
                          color: schedFilter === 'WORK' ? '#FFFFFF' : 'var(--text-muted)',
                          border: schedFilter === 'WORK' ? 'none' : '1px solid var(--border)',
                          boxShadow: schedFilter === 'WORK' ? '0 2px 8px rgba(29, 78, 216, 0.25)' : 'none',
                        }}
                      >
                        💼 Có Ca ({workDaysCount})
                      </button>
                      <button
                        type="button"
                        onClick={() => setSchedFilter('OFF')}
                        style={{
                          flex: 1,
                          minHeight: '34px',
                          padding: '6px 10px',
                          borderRadius: '8px',
                          fontSize: '12px',
                          fontWeight: 700,
                          backgroundColor: schedFilter === 'OFF' ? '#059669' : '#FFFFFF',
                          color: schedFilter === 'OFF' ? '#FFFFFF' : 'var(--text-muted)',
                          border: schedFilter === 'OFF' ? 'none' : '1px solid var(--border)',
                          boxShadow: schedFilter === 'OFF' ? '0 2px 8px rgba(5, 150, 105, 0.25)' : 'none',
                        }}
                      >
                        🌴 Nghỉ OFF ({offCount})
                      </button>
                    </div>

                    {/* Detailed Day Cards */}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                      {displayedDays.map((d) => {
                        const isToday = d === todayStr;
                        const isMilestone = isProbation && days[0] === d;
                        const offs = (schedRangeLeaves || []).filter((l: any) => toISODate(l.requested_date) === d);
                        const shsRaw = rangeShifts.filter((s: any) => toISODate(s.date) === d);
                        // Gộp ca trùng cùng shift_code trong ngày (ca DRAFT ma + ca thật):
                        // 1 thẻ duy nhất, điểm danh tính gộp — hết thẻ ma "Thiếu check-out".
                        const shs: any[] = [];
                        {
                          const byCode = new Map<string, any[]>();
                          for (const sh of shsRaw) {
                            const k = String((sh as any).shift_code || '');
                            if (!byCode.has(k)) byCode.set(k, []);
                            byCode.get(k)!.push(sh);
                          }
                          for (const [, group] of byCode) {
                            if (group.length === 1) { shs.push(group[0]); continue; }
                            const hasIn = (s: any) => (myAttendanceHistory || []).some((e: any) => (e as any).assignment_id === s.assignment_id && (e as any).type === 'CHECK_IN');
                            const ranked = [...group].sort((a: any, b: any) => {
                              const ai = hasIn(a) ? 0 : 1;
                              const bi = hasIn(b) ? 0 : 1;
                              if (ai !== bi) return ai - bi;
                              return ((a as any).status === 'PUBLISHED' ? 0 : 1) - ((b as any).status === 'PUBLISHED' ? 0 : 1);
                            });
                            const base = ranked[0];
                            (base as any)._mergedAids = group.map((g: any) => g.assignment_id).filter(Boolean);
                            shs.push(base);
                          }
                          // An the thua "Thieu check-out": the chi co check-in ma gio
                          // check-in trung (<30p) voi 1 the DA DU cap in+out khac cung
                          // ngay thi an (luot diem danh do da tinh o the kia).
                          const inOutOf = (sh: any) => {
                            const aids = [(sh as any).assignment_id, ...((sh as any)._mergedAids || [])].filter(Boolean);
                            const evts = (myAttendanceHistory || []).filter((e: any) => aids.length > 0 ? aids.includes((e as any).assignment_id) : (e as any).assignment_id === sh.assignment_id);
                            const ins = evts.filter((e: any) => (e as any).type === 'CHECK_IN').map((e: any) => new Date((e as any).client_time).getTime()).filter((t: number) => Number.isFinite(t));
                            const outs = evts.filter((e: any) => (e as any).type === 'CHECK_OUT').map((e: any) => new Date((e as any).client_time).getTime()).filter((t: number) => Number.isFinite(t));
                            return { ins, outs };
                          };
                          const doneIns: number[] = [];
                          const ioList = shs.map((sh: any) => ({ sh, ...inOutOf(sh) }));
                          for (const x of ioList) {
                            if (x.ins.length > 0 && x.outs.length > 0) doneIns.push(...x.ins);
                          }
                          const keptShs = ioList.filter((x) => {
                            if (x.ins.length === 0 || x.outs.length > 0) return true;
                            return !x.ins.some((t: number) => doneIns.some((dt: number) => Math.abs(t - dt) < 30 * 60 * 1000));
                          }).map((x: any) => x.sh);
                          shs.length = 0;
                          shs.push(...keptShs);
                        }
                        const isOffDay = offDaysSet.has(d);

                        return (
                          <div
                            key={d}
                            id={`sched-day-${d}`}
                            style={{
                              backgroundColor: '#FFFFFF',
                              borderRadius: '16px',
                              border: isToday ? '2px solid var(--brand)' : '1px solid #EFE4DE',
                              boxShadow: isToday ? '0 6px 20px -2px rgba(232, 93, 146, 0.16)' : '0 2px 8px rgba(39, 49, 66, 0.04)',
                              overflow: 'hidden',
                              transition: 'all 0.18s ease',
                            }}
                          >
                            {/* Day Header */}
                            <div
                              style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                padding: '10px 14px',
                                backgroundColor: isToday ? 'linear-gradient(90deg, #FDF2F8 0%, #FFFFFF 100%)' : '#FAF8F6',
                                borderBottom: isToday ? '1px solid #FBCFE8' : '1px solid #F0E8E3',
                              }}
                            >
                              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                <span style={{ fontSize: '13px', fontWeight: 800, color: isToday ? 'var(--brand)' : 'var(--text)' }}>
                                  {fullDowName(d)} • {fmtD(d)}
                                </span>
                                {isToday && (
                                  <span style={{ fontSize: '10px', fontWeight: 800, color: '#FFFFFF', backgroundColor: 'var(--brand)', padding: '2px 8px', borderRadius: '999px', letterSpacing: '0.4px', boxShadow: '0 2px 6px rgba(232, 93, 146, 0.3)' }}>
                                    HÔM NAY
                                  </span>
                                )}
                                {isMilestone && (
                                  <span style={{ fontSize: '10px', fontWeight: 800, color: '#1E40AF', backgroundColor: '#DBEAFE', padding: '2px 8px', borderRadius: '999px' }}>
                                    MỐC 1
                                  </span>
                                )}
                              </div>

                              <div style={{ fontSize: '11px', fontWeight: 700 }}>
                                {shs.length > 0 ? (
                                  <span style={{ color: '#7C3AED', backgroundColor: '#F3E8FF', padding: '3px 8px', borderRadius: '6px' }}>
                                    {shs.length} Ca làm việc
                                  </span>
                                ) : isOffDay ? (
                                  <span style={{ color: '#065F46', backgroundColor: '#D1FAE5', padding: '3px 8px', borderRadius: '6px' }}>
                                    Nghỉ OFF
                                  </span>
                                ) : (
                                  <span style={{ color: '#94A3B8' }}>Không có ca</span>
                                )}
                              </div>
                            </div>

                            {/* Day Body */}
                            <div style={{ padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                              {/* 1. OFF Leaves — chỉ hiện khi ngày không có ca làm (có ca thì chỉ hiện ca) */}
                              {shs.length === 0 && offs.map((l: any, i: number) => (
                                <div
                                  key={`off-${i}`}
                                  style={{
                                    backgroundColor: '#F0FDF4',
                                    border: '1px solid #BBF7D0',
                                    borderLeft: '5px solid #10B981',
                                    borderRadius: '12px',
                                    padding: '10px 12px',
                                    display: 'flex',
                                    flexDirection: 'column',
                                    gap: '4px',
                                  }}
                                >
                                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px', fontWeight: 800, color: '#065F46' }}>
                                      <span>🌴</span>
                                      <span>
                                        {l.status === 'APPROVED' || l.leave_type === 'HANG_TUAN' || l.leave_type === 'THU_VIEC'
                                          ? (isProbation ? 'Nghỉ Thử Việc (OFF)' : 'Nghỉ Định Kỳ Tuần (OFF)')
                                          : 'Đơn Nghỉ Phép Chờ Duyệt'}
                                      </span>
                                    </div>
                                    <span style={{ fontSize: '11px', fontWeight: 700, color: '#059669', backgroundColor: '#DCFCE7', padding: '2px 7px', borderRadius: '4px' }}>
                                      {l.leave_type === 'THU_VIEC' ? 'Thử việc' : l.leave_type === 'HANG_TUAN' ? 'Tuần' : 'Đột xuất'}
                                    </span>
                                  </div>
                                  <div style={{ fontSize: '11px', color: '#047857' }}>
                                    {isProbation
                                      ? 'Lịch 5 ngày OFF thử việc đã được ghi nhận • Bạn không cần có mặt tại cửa hàng'
                                      : 'Lịch nghỉ định kỳ đã được duyệt hợp lệ • Bạn không cần có mặt tại cửa hàng'}
                                  </div>
                                </div>
                              ))}

                              {/* 2. Shifts Ticket */}
                              {shs.map((sh: any, si: number) => {
                                const st = shiftStatusOf(sh);
                                const meta = getShiftMeta(sh.shift_code, sh.start_at, sh.end_at);

                                return (
                                  <div
                                    key={`${sh.assignment_id || 'noid'}-${si}`}
                                    style={{
                                      backgroundColor: meta.bg,
                                      border: `1px solid ${meta.border}`,
                                      borderLeft: `5px solid ${meta.accent}`,
                                      borderRadius: '12px',
                                      padding: '11px 12px',
                                      display: 'flex',
                                      flexDirection: 'column',
                                      gap: '8px',
                                      boxShadow: '0 2px 6px rgba(0,0,0,0.02)',
                                    }}
                                  >
                                    {/* Top row: Shift title and time */}
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '6px' }}>
                                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                        <span style={{ fontSize: '16px' }}>{meta.icon}</span>
                                        <div>
                                          <div style={{ fontSize: '13px', fontWeight: 800, color: 'var(--text)' }}>
                                            {meta.title}
                                          </div>
                                          <div style={{ fontSize: '11px', color: meta.accent, fontWeight: 700 }}>
                                            {meta.time} {meta.duration ? `(${meta.duration})` : ''}
                                          </div>
                                        </div>
                                      </div>

                                      <span style={{ fontSize: '11px', fontWeight: 800, color: meta.badgeFg, backgroundColor: meta.badgeBg, padding: '3px 8px', borderRadius: '6px' }}>
                                        {sh.shift_code}
                                      </span>
                                    </div>

                                    {/* Branch info */}
                                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: '#334155', backgroundColor: '#FFFFFF', padding: '5px 9px', borderRadius: '6px', border: '1px solid #E2E8F0', width: 'fit-content' }}>
                                      <MapPin size={13} color="var(--brand)" />
                                      <span style={{ fontWeight: 600 }}>{getBranchDisplayName(sh.branch_id)}</span>
                                    </div>

                                    {/* Attendance Status Bar */}
                                    <div
                                      style={{
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'space-between',
                                        padding: '7px 10px',
                                        borderRadius: '8px',
                                        backgroundColor: st.bg,
                                        color: st.fg,
                                        border: st.bd,
                                        fontSize: '11px',
                                        fontWeight: 700,
                                      }}
                                    >
                                      <span>{st.label}</span>
                                      <span style={{ fontWeight: 500, fontSize: '10.5px', opacity: 0.9 }}>{st.detail}</span>
                                    </div>
                                  </div>
                                );
                              })}

                              {/* 3. Empty Day but is OFF */}
                              {offs.length === 0 && shs.length === 0 && isOffDay && (
                                <div
                                  style={{
                                    backgroundColor: '#F0FDF4',
                                    border: '1px solid #BBF7D0',
                                    borderLeft: '5px solid #10B981',
                                    borderRadius: '12px',
                                    padding: '10px 12px',
                                    display: 'flex',
                                    flexDirection: 'column',
                                    gap: '4px',
                                  }}
                                >
                                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px', fontWeight: 800, color: '#065F46' }}>
                                      <span>🌴</span>
                                      <span>{isProbation ? 'Ngày Nghỉ Thử Việc (OFF)' : 'Nghỉ Định Kỳ (OFF)'}</span>
                                    </div>
                                    <span style={{ fontSize: '11px', fontWeight: 700, color: '#059669', backgroundColor: '#DCFCE7', padding: '2px 7px', borderRadius: '4px' }}>
                                      {isProbation ? '5 ngày OFF' : 'Nghỉ tuần'}
                                    </span>
                                  </div>
                                  <div style={{ fontSize: '11px', color: '#047857' }}>
                                    {isProbation
                                      ? 'Ngày nghỉ trong kế hoạch 5 ngày OFF thử việc • Bạn không cần có mặt tại cửa hàng'
                                      : 'Lịch nghỉ định kỳ hợp lệ • Bạn không cần có mặt tại cửa hàng'}
                                  </div>
                                </div>
                              )}

                              {/* 4. Empty Day not marked as OFF */}
                              {offs.length === 0 && shs.length === 0 && !isOffDay && (
                                <div
                                  style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: '8px',
                                    padding: '10px 12px',
                                    backgroundColor: '#FAF8F6',
                                    border: '1px dashed #E5DBD5',
                                    borderRadius: '10px',
                                    color: '#94A3B8',
                                    fontSize: '12px',
                                  }}
                                >
                                  <Coffee size={14} color="#A8A29E" />
                                  <span>{isToday ? 'Không có ca xếp hôm nay • Chúc bạn một ngày nghỉ ngơi vui vẻ!' : 'Không có ca làm việc xếp cho ngày này'}</span>
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {/* Quick navigation actions */}
                    <div style={{ display: 'flex', gap: '8px', marginTop: '6px' }}>
                      {!isSale && (
                        <button
                          type="button"
                          className="btn-secondary"
                          onClick={() => handleTabClick('leave')}
                          style={{ flex: 1, padding: '10px', fontSize: '12px', fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}
                        >
                          <Palmtree size={14} color="#059669" />
                          {isProbation ? 'Đăng Ký OFF Thử Việc' : 'Đăng Ký OFF Tuần'}
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => handleTabClick(isProbation ? 'swap_emergency' : 'swap_shift')}
                        style={{ flex: 1, padding: '10px', fontSize: '12px', fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}
                      >
                        <RefreshCw size={14} color="var(--brand)" />
                        Yêu Cầu Đổi Ca
                      </button>
                    </div>
                  </div>
                );
              })()}
            </div>
          </div>
        )}

        {/* ========================================================= */}
        {/* TAB 3: ĐĂNG KÝ OFF (THỬ VIỆC: 1 NGÀY / CHÍNH THỨC: 2 NGÀY/TUẦN) */}
        {/* ========================================================= */}
        {!isOffice && activeTab === 'leave' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <div className="card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                <h3 style={{ fontSize: '16px', fontWeight: 800 }}>
                  {isProbation ? '3. Đăng Ký Nghỉ OFF Thử Việc' : '3. Đăng Ký 2 Ngày Nghỉ OFF/Tuần (Chính Thức)'}
                </h3>
                <span className={`badge ${!isProbation && hasRegisteredWeeklyOff ? 'badge-success' : 'badge-brand'}`}>
                  {isProbation ? '5 Ngày/Kỳ Thử Việc' : hasRegisteredWeeklyOff ? 'Đã Chọn 2 Ngày' : 'Bắt Buộc 2 Ngày'}
                </span>
              </div>
              <p style={{ fontSize: '12px', color: 'var(--text-muted)', marginBottom: '14px' }}>
                {isProbation
                  ? 'Quy định thử việc 12 ngày (7 làm / 5 OFF): bạn chọn 5 ngày OFF, bấm xác nhận là hệ thống TỰ XẾP 7 ca làm vào các ngày còn lại. Chỉ được 1 lần duy nhất!'
                  : 'Quy định nhân viên chính thức: Bắt buộc chọn đúng 02 ngày nghỉ OFF/tuần định kỳ. Khi đăng ký xong, hệ thống sẽ tự động mở khóa toàn bộ các chức năng khác.'}
              </p>

              {isProbation ? (
                /* THỬ VIỆC: CHỌN 5 NGÀY OFF TRONG 12 NGÀY -> TỰ XẾP 7 CA LÀM */
                (() => {
                  const win = probationWindowDays();
                  const today = probVnToday();
                  const fmtD = (s: string) => `${s.slice(8, 10)}/${s.slice(5, 7)}`;
                  const dow = (s: string) => ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'][new Date(`${s}T00:00:00Z`).getUTCDay()];
                  if (win.length === 0) {
                    return (
                      <div style={{ backgroundColor: '#FFFBEB', border: '1px solid #FDE68A', borderRadius: 'var(--radius-sm)', padding: '14px', fontSize: '13px', color: '#92400E' }}>
                        ⚠️ Hồ sơ chưa có ngày bắt đầu thử việc! Liên hệ HR bổ sung rồi quay lại đăng ký.
                      </div>
                    );
                  }
                  if (probOffDone) {
                    return (
                      <div style={{ backgroundColor: '#ECFDF5', border: '1.5px solid #10B981', borderRadius: 'var(--radius-sm)', padding: '12px 14px', color: '#065F46' }}>
                        <div style={{ fontWeight: 800, fontSize: '13px' }}>🎉 BẠN ĐÃ ĐĂNG KÝ XONG 5 NGÀY OFF THỬ VIỆC!</div>
                        <div style={{ fontSize: '12px', marginTop: '6px', lineHeight: '1.6' }}>
                          • 5 ngày OFF: <strong>{probOffDone.offDates.join(', ')}</strong><br />
                          • 7 ngày làm (hệ thống tự xếp ca): <strong>{probOffDone.workDates.join(', ')}</strong><br />
                          <span style={{ fontWeight: 700 }}>✓ Muốn đổi ngày liên hệ Store/HR.</span>
                        </div>
                      </div>
                    );
                  }
                  return (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                      <div style={{ fontSize: '12px', fontWeight: 800 }}>
                        Kỳ thử việc: <strong>{win[0]} → {win[win.length - 1]}</strong> • Đã chọn <strong style={{ color: '#1D4ED8' }}>{probOffSelected.length}/5</strong> ngày OFF
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px' }}>
                        {win.map((d) => {
                          const past = d <= today;
                          const sel = probOffSelected.includes(d);
                          return (
                            <button
                              key={d}
                              disabled={past || probOffBusy}
                              onClick={() => {
                                if (sel) {
                                  setProbOffSelected(probOffSelected.filter(x => x !== d));
                                } else if (probOffSelected.length >= 5) {
                                  showToast('⚠️ Chỉ được chọn tối đa 5 ngày OFF!');
                                } else {
                                  setProbOffSelected([...probOffSelected, d]);
                                }
                              }}
                              title={past ? (d === today ? 'Hôm nay đang trong ca thử việc — không được đăng ký OFF!' : 'Ngày đã qua — không được đăng ký OFF!') : sel ? 'Bấm để bỏ chọn' : 'Bấm để chọn OFF'}
                              style={{
                                padding: '10px 4px',
                                borderRadius: '8px',
                                border: sel ? '2px solid #1D4ED8' : '1px solid var(--border)',
                                backgroundColor: sel ? '#DBEAFE' : past ? '#F1F5F9' : 'var(--surface)',
                                color: sel ? '#1D4ED8' : past ? '#94A3B8' : 'var(--text)',
                                fontWeight: 800,
                                fontSize: '12px',
                                cursor: past ? 'not-allowed' : 'pointer',
                                opacity: past ? 0.7 : 1,
                              }}
                            >
                              <div>{past ? '🔒' : sel ? '✅' : '⭕'} {dow(d)}</div>
                              <div>{fmtD(d)}</div>
                            </button>
                          );
                        })}
                      </div>
                      <div style={{ fontSize: '11px', color: 'var(--text-muted)', lineHeight: '1.5' }}>
                        🔒 Ngày hôm nay trở về trước đang trong kỳ thử việc — <strong>không được đăng ký OFF</strong>, chỉ chọn ngày tương lai.
                      </div>
                      <button
                        className="btn-primary"
                        disabled={probOffBusy || probOffSelected.length !== 5}
                        onClick={handleSubmitProbationOff}
                        style={{ opacity: probOffSelected.length !== 5 ? 0.6 : 1 }}
                      >
                        {probOffBusy ? 'ĐANG XẾP LỊCH...' : `XÁC NHẬN 5 NGÀY OFF & TỰ XẾP 7 CA LÀM (${probOffSelected.length}/5)`}
                      </button>
                    </div>
                  );
                })()
              ) : (
                /* CHÍNH THỨC: ĐĂNG KÝ 2 NGÀY NGHỈ OFF/TUẦN */
                <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                  {hasRegisteredWeeklyOff ? (
                    <div style={{
                      backgroundColor: '#ECFDF5',
                      border: '1.5px solid #10B981',
                      borderRadius: 'var(--radius-sm)',
                      padding: '12px 14px',
                      color: '#065F46',
                    }}>
                      <div style={{ fontWeight: 800, fontSize: '13px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <CheckCircle2 size={16} color="#10B981" />
                        BẠN ĐÃ HOÀN TẤT ĐĂNG KÝ 2 NGÀY NGHỈ TUẦN NÀY!
                      </div>
                      <div style={{ fontSize: '12px', marginTop: '6px', lineHeight: '1.5' }}>
                        • Ngày nghỉ 1: <strong>{weeklyOffData.day1 || 'Chưa rõ'}</strong><br />
                        • Ngày nghỉ 2: <strong>{weeklyOffData.day2 || 'Chưa rõ'}</strong><br />
                        • Ghi chú: {weeklyOffData.reason || 'Đăng ký theo định kỳ'}<br />
                        <span style={{ color: '#047857', fontWeight: 700 }}>✓ Toàn bộ các chức năng khác trên Cổng nhân viên đã được mở khóa.</span>
                      </div>
                    </div>
                  ) : (
                    <div style={{
                      backgroundColor: '#FFF1F2',
                      border: '1px solid #FECDD3',
                      borderRadius: 'var(--radius-sm)',
                      padding: '10px 12px',
                      fontSize: '12px',
                      color: '#BE123C',
                    }}>
                      ⚠️ <strong>Ràng buộc hệ thống:</strong> Bạn phải hoàn thành chọn đủ <strong>02 ngày nghỉ khác nhau</strong> trong tuần để hệ thống tự động mở khóa các tab chức năng khác.
                    </div>
                  )}

                  {hasRegisteredWeeklyOff ? (
                    /* ĐÃ ĐĂNG KÝ ĐỦ 2 NGÀY -> KHÓA CỨNG CHỨC NĂNG (kể cả reload lại web).
                       Muốn đổi ngày thì liên hệ HR. */
                    <div style={{
                      backgroundColor: '#F1F5F9',
                      border: '1.5px dashed #94A3B8',
                      borderRadius: 'var(--radius-sm)',
                      padding: '20px 14px',
                      textAlign: 'center',
                    }}>
                      <Lock size={28} color="#059669" />
                      <div style={{ fontWeight: 800, fontSize: '14px', color: '#065F46', margin: '8px 0 6px' }}>
                        🔒 ĐÃ KHÓA ĐĂNG KÝ (đủ 2 ngày OFF/tuần)
                      </div>
                      <div style={{ fontSize: '12px', color: '#475569', lineHeight: '1.6' }}>
                        Bạn đã đăng ký: <strong>{weeklyOffData.day1 || '—'}</strong> và <strong>{weeklyOffData.day2 || '—'}</strong>.<br />
                        Mỗi tuần chỉ được đăng ký 1 lần duy nhất — cần đổi ngày vui lòng liên hệ HR/Store.
                      </div>
                    </div>
                  ) : !weeklyOffRegOpen ? (
                    /* KHÓA NGOÀI KHUNG GIỜ MỞ CỔNG (T6 09h -> T7 09h) */
                    <div style={{
                      backgroundColor: '#F1F5F9',
                      border: '1.5px dashed #94A3B8',
                      borderRadius: 'var(--radius-sm)',
                      padding: '20px 14px',
                      textAlign: 'center',
                    }}>
                      <Lock size={28} color="#64748B" />
                      <div style={{ fontWeight: 800, fontSize: '14px', color: '#334155', margin: '8px 0 6px' }}>
                        🔒 CHƯA ĐẾN GIỜ MỞ ĐĂNG KÝ
                      </div>
                      <div style={{ fontSize: '12px', color: '#64748B', lineHeight: '1.5' }}>
                        Cổng đăng ký 2 ngày nghỉ OFF chỉ mở từ <strong>09h00 Thứ 6</strong> đến <strong>09h00 Thứ 7</strong> hàng tuần.<br />
                        Lần mở tới: <strong>{weeklyOffOpensAtStr}</strong><br />
                        Hệ thống sẽ tự động gửi thông báo trước 5 phút!
                      </div>
                      <button
                        className="btn-primary"
                        onClick={notifyRegWindowClosed}
                        style={{ width: '100%', padding: '12px', fontSize: '14px', fontWeight: 800, marginTop: '12px', backgroundColor: '#64748B', boxShadow: 'none' }}
                      >
                        ⏰ XEM GIỜ MỞ CỔNG ĐĂNG KÝ
                      </button>
                    </div>
                  ) : (
                  <>
                  <div style={{ fontSize: '11px', color: '#92400E', backgroundColor: '#FFFBEB', border: '1px solid #FDE68A', borderRadius: '6px', padding: '8px 10px', marginBottom: '4px', lineHeight: '1.5' }}>
                    ⚠️ <strong>Luật chống trống ca:</strong> 2 bạn cùng ca — cùng chi nhánh không được OFF chung 1 ngày. Ai đăng ký trước giữ ngày, người đăng ký trùng sẽ bị chặn và phải chọn ngày khác!
                  </div>
                  <div>
                    <label style={{ fontSize: '12px', fontWeight: 700, display: 'block', marginBottom: '4px' }}>
                      📅 Ngày nghỉ thứ 1 (Bắt buộc chọn 1/2):
                    </label>
                    <input
                      type="date"
                      value={weeklyOffData.day1}
                      onChange={(e) => setWeeklyOffData({ ...weeklyOffData, day1: e.target.value })}
                      style={{ width: '100%' }}
                    />
                  </div>

                  <div>
                    <label style={{ fontSize: '12px', fontWeight: 700, display: 'block', marginBottom: '4px' }}>
                      📅 Ngày nghỉ thứ 2 (Bắt buộc chọn 2/2, khác Ngày 1):
                    </label>
                    <input
                      type="date"
                      value={weeklyOffData.day2}
                      onChange={(e) => setWeeklyOffData({ ...weeklyOffData, day2: e.target.value })}
                      style={{ width: '100%' }}
                    />
                  </div>

                  <div>
                    <label style={{ fontSize: '12px', fontWeight: 700, display: 'block', marginBottom: '4px' }}>
                      Lý do / Ghi chú đăng ký:
                    </label>
                    <textarea
                      rows={2}
                      value={weeklyOffData.reason}
                      onChange={(e) => setWeeklyOffData({ ...weeklyOffData, reason: e.target.value })}
                      style={{ width: '100%' }}
                    />
                  </div>

                  <button
                    className="btn-primary"
                    onClick={handleSubmitWeeklyOff2Days}
                    disabled={weeklyOffBusy}
                    style={{
                      width: '100%',
                      padding: '12px',
                      fontSize: '14px',
                      fontWeight: 800,
                      backgroundColor: weeklyOffBusy ? '#9CA3AF' : hasRegisteredWeeklyOff ? '#10B981' : 'var(--brand)',
                      boxShadow: '0 4px 14px rgba(232, 93, 146, 0.35)',
                      opacity: weeklyOffBusy ? 0.7 : 1,
                    }}
                  >
                    {weeklyOffBusy ? '⏳ ĐANG GỬI...' : hasRegisteredWeeklyOff ? 'CẬP NHẬT LẠI 2 NGÀY NGHỈ OFF TUẦN' : 'GỬI ĐĂNG KÝ 2 NGÀY NGHỈ & MỞ KHÓA HỆ THỐNG'}
                  </button>
                  </>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ========================================================= */}
        {/* TAB 4: ĐIỂM DANH (GPS 300M + CAMERA ÁO HỒNG + BẢNG TÊN) */}
        {/* ========================================================= */}
        {isOffice && activeTab === 'attendance' && (
          <OfficeAttendanceView employee={employee} showToast={showToast} refreshKey={schedRefresh} />
        )}
        {!isOffice && activeTab === 'attendance' && (() => {
          // Ngày VN (UTC+7): cổng CA_1 mở 06:30 VN (= 23:30 UTC hôm trước) nên phải
          // dùng ngày VN — dùng ngày UTC sẽ lookup nhầm ca 00:00–07:00 VN.
          const today = vnTodayStr();
          const todayShifts = getAllEmployeeShifts().filter((s: any) => toISODate(s.date) === today && isLiveShift(s));
          // Ca nháp hôm nay (HR xếp nhưng chưa phát hành) — báo đúng lý do thay vì
          // "không có ca" để NV biết cần nhờ HR phát hành lịch.
          const todayDraftShifts = getAllEmployeeShifts().filter((s: any) => toISODate(s.date) === today && isDraftShift(s));
          // Hiển thị ĐÚNG ca sẽ thao tác (trước đây tab lấy ca đầu, nút lấy ca live -> lệch giờ tan ca).
          const todayShift = getAttendShift();
          // Trạng thái theo TỪNG ca (ngày 2 ca do tráo đổi: mỗi ca check-in/out độc lập)
          const shiftStartMs = todayShift?.start_at ? new Date(todayShift.start_at).getTime() : NaN;
          const shiftLocked = Number.isFinite(shiftStartMs) && vnNowMs() - shiftStartMs > 3 * 60 * 60 * 1000;
          const shiftEvts = (myAttendanceHistory || []).filter((e: any) => e.assignment_id === todayShift?.assignment_id);
          const shiftIn = shiftEvts.find((e: any) => e.type === 'CHECK_IN');
          const shiftOut = shiftEvts.find((e: any) => e.type === 'CHECK_OUT');
          const tabAtt = {
            checkedIn: !!shiftIn,
            checkedOut: !!shiftOut,
            checkInTime: shiftIn?.client_time ? new Date(shiftIn.client_time).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', year: 'numeric' }) : undefined,
            checkOutTime: shiftOut?.client_time ? new Date(shiftOut.client_time).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', year: 'numeric' }) : undefined,
          };
          const shiftStartHour = (() => {
            const b = shiftBounds(todayShift?.shift_code)[0];
            const h = b ? Number(b.slice(0, 2)) : NaN;
            return Number.isFinite(h) ? h : undefined;
          })();
          const shiftStart = todayShift?.start_at ? new Date(todayShift.start_at).getTime() : 0;
          const openTime = shiftStart ? shiftStart - checkInWindowMinutes * 60 * 1000 : 0;
          const isEarly = shiftStart > 0 && vnNowMs() < openTime;
          const openTimeStr = openTime > 0 ? new Date(openTime).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' }) : (shiftStartHour !== undefined ? `${String(shiftStartHour === 7 ? 6 : shiftStartHour - 1).padStart(2, '0')}:30` : '');
          const shiftStartStr = shiftStartHour !== undefined
            ? `${String(shiftStartHour).padStart(2, '0')}:00`
            : (shiftStart > 0 ? new Date(shiftStart).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' }) : '');
          // Giờ tan ca + trạng thái nút RA CA (Sale): chỉ mở khi đã hết ca.
          const shiftEndMs = todayShift?.end_at ? new Date(todayShift.end_at).getTime() : NaN;
          const endTimeStr = Number.isFinite(shiftEndMs)
            ? new Date(shiftEndMs).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' })
            : (shiftBounds(todayShift?.shift_code)[1] || '');
          const minsToEnd = Number.isFinite(shiftEndMs) ? Math.max(0, Math.ceil((shiftEndMs - Math.max(vnNowMs(), attNow)) / 60000)) : 0;
          const outOpen = !Number.isFinite(shiftEndMs) || Math.max(vnNowMs(), attNow) >= shiftEndMs;
          // Số phút vào ca trễ (dương) — dùng để cảnh báo NV; HR đã nhận thông báo tự động.
          const lateMin = shiftIn
            ? Math.max(
                0,
                Number(shiftIn?.minutes_deviation) > 0
                  ? Math.round(Number(shiftIn.minutes_deviation))
                  : (shiftIn?.client_time && Number.isFinite(shiftStartMs)
                      ? Math.round((new Date(shiftIn.client_time).getTime() - shiftStartMs) / 60000)
                      : 0)
              )
            : 0;

          return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              {!todayShift ? (
                /* RÀNG BUỘC: KHÔNG CÓ CA LÀM THÌ KHÓA CHỨC NĂNG ĐIỂM DANH */
                <div className="card" style={{ textAlign: 'center', padding: '32px 16px', border: '1.5px dashed #CBD5E1' }}>
                  <div style={{
                    width: '64px',
                    height: '64px',
                    borderRadius: '50%',
                    backgroundColor: '#F1F5F9',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    margin: '0 auto 16px',
                    border: '2px solid #E2E8F0',
                  }}>
                    <Lock size={32} color="#64748B" />
                  </div>
                  <span className="badge badge-secondary" style={{ marginBottom: '8px' }}>
                    {todayDraftShifts.length > 0 ? 'CA CHƯA PHÁT HÀNH' : 'HÔM NAY KHÔNG CÓ CA LÀM'}
                  </span>
                  <h3 style={{ fontSize: '17px', fontWeight: 800, color: '#1E293B', marginBottom: '8px' }}>
                    {todayDraftShifts.length > 0 ? 'CA ĐÃ XẾP — CHỜ HR PHÁT HÀNH' : 'CHỨC NĂNG ĐIỂM DANH HIỆN ĐANG KHÓA'}
                  </h3>
                  <p style={{ fontSize: '13px', color: '#64748B', lineHeight: '1.5', maxWidth: '340px', margin: '0 auto 20px' }}>
                    {todayDraftShifts.length > 0
                      ? `Hôm nay (${today.slice(8, 10)}/${today.slice(5, 7)}/${today.slice(0, 4)}) bạn có ca ${todayDraftShifts.map((s: any) => shiftLabelOf(s)).join(' + ')} nhưng HR CHƯA phát hành lịch. Ca nháp chưa tính công và chưa mở điểm danh — nhờ HR bấm "Phát Hành Lịch" rồi tải lại trang!`
                      : `Hôm nay (${today.slice(8, 10)}/${today.slice(5, 7)}/${today.slice(0, 4)}) bạn không có ca làm việc được phân công tại chi nhánh ${employee?.default_branch_id || 'hệ thống'}. Chức năng điểm danh chỉ tự động mở khi bạn có ca làm việc chính thức trong ngày.`}
                  </p>
                  <button
                    className="btn-secondary"
                    onClick={() => handleTabClick('schedule')}
                    style={{ margin: '0 auto', fontSize: '13px', fontWeight: 700 }}
                  >
                    <Calendar size={16} style={{ marginRight: '6px' }} />
                    Kiểm Tra Lại Lịch Làm Việc
                  </button>
                </div>
              ) : (
                /* CÓ CA LÀM HÔM NAY: MỞ QUY TRÌNH ĐIỂM DANH CHECK-IN / CHECK-OUT */
                <div className="card">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                    <div>
                      <h3 style={{ fontSize: '16px', fontWeight: 800, color: 'var(--text)' }}>
                        4. Điểm Danh Ca Làm Hôm Nay
                      </h3>
                      <div style={{ fontSize: '12px', color: 'var(--brand)', fontWeight: 700, marginTop: '2px' }}>
                        {todayShift.shift_code} • {todayShift.branch_id || employee?.default_branch_id} ({shiftStartStr} - {todayShift.end_at ? new Date(todayShift.end_at).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' }) : (shiftBounds(todayShift.shift_code)[1] || '')})
                      </div>
                    </div>
                    <span className="badge badge-brand">{isSale ? 'GPS' : 'GPS + Camera'}</span>
                  </div>

                  {/* NGÀY 2 CA (do tráo đổi/nhận thay): chọn đúng ca để điểm danh */}
                  {todayShifts.length > 1 && (
                    <div style={{ marginBottom: '12px' }}>
                      <label style={{ fontSize: '12px', fontWeight: 700, display: 'block', marginBottom: '4px' }}>
                        Hôm nay bạn có {todayShifts.length} ca — chọn ca để điểm danh:
                      </label>
                      <select
                        value={todayShift?.assignment_id || ''}
                        onChange={e => setAttendShiftId(e.target.value)}
                        style={{ width: '100%', padding: '9px', borderRadius: '6px', border: '1.5px solid var(--brand)', fontSize: '13px', fontWeight: 700 }}
                      >
                        {todayShifts.map((s: any) => (
                          <option key={s.assignment_id} value={s.assignment_id}>
                            {s.shift_code} • {s.date} ({s.start_at ? new Date(s.start_at).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' }) : (shiftBounds(s.shift_code)[0] || '')} - {s.end_at ? new Date(s.end_at).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' }) : (shiftBounds(s.shift_code)[1] || '')})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {/* KHÓA CA: quá 3h chưa check-in -> nghỉ không lương */}
                  {todayShift && shiftLocked && !tabAtt.checkedIn && (
                    <div style={{ backgroundColor: '#F1F5F9', border: '1.5px solid #64748B', borderRadius: 'var(--radius-sm)', padding: '10px 12px', marginBottom: '14px', fontSize: '12px', color: '#475569', fontWeight: 700 }}>
                      🔒 Ca này đã bị KHÓA (quá 3 tiếng chưa check-in) — tính nghỉ việc không lương, không thể điểm danh bù.
                    </div>
                  )}

                  {/* THÔNG BÁO THỜI GIAN MỞ CHECK-IN (TRƯỚC 30 PHÚT) */}
                  <div style={{
                    backgroundColor: isEarly ? '#FFFBEB' : '#F0FDF4',
                    border: isEarly ? '1.5px solid #FCD34D' : '1px solid #BBF7D0',
                    borderRadius: 'var(--radius-sm)',
                    padding: '10px 12px',
                    marginBottom: '14px',
                    fontSize: '12px',
                    lineHeight: '1.4',
                  }}>
                    {isEarly ? (
                      <div style={{ color: '#92400E' }}>
                        ⏰ <strong>CHƯA ĐẾN GIỜ CHECK-IN:</strong> Cổng điểm danh mở trước ca <strong>{checkInWindowMinutes} phút</strong>. Ca bắt đầu lúc <strong>{shiftStartStr}</strong>, cổng check-in sẽ mở lúc <strong>{openTimeStr}</strong>.
                      </div>
                    ) : (
                      <div style={{ color: '#166534' }}>
                        ✓ <strong>CỔNG ĐIỂM DANH ĐANG MỞ:</strong> Ca làm việc đã sẵn sàng tiếp nhận Check-in/Check-out.
                      </div>
                    )}
                  </div>

                  {/* CẢNH BÁO VÀO CA TRỄ: HR đã nhận thông báo tự động ngay lúc check-in */}
                  {tabAtt.checkedIn && lateMin > 0 && (
                    <div style={{
                      backgroundColor: '#FEF2F2',
                      border: '1.5px solid #FCA5A5',
                      borderRadius: 'var(--radius-sm)',
                      padding: '10px 12px',
                      marginBottom: '14px',
                      fontSize: '12px',
                      lineHeight: 1.5,
                      color: '#B91C1C',
                      fontWeight: 700,
                    }}>
                      ⚠️ BẠN ĐÃ VÀO CA TRỄ {lateMin} PHÚT so với giờ ca ({shiftStartStr}). Hệ thống đã tự động gửi cảnh báo tới HR và ghi nhận mức phạt trễ theo quy chế.
                    </div>
                  )}
                  {/* RÀNG BUỘC ĐẶC BIỆT: ÁO HỒNG + BẢNG TÊN (chỉ NV chính thức, khối Sale ẩn thông báo — thử việc được miễn) */}
                  {!isProbation && !isSale && (
                  <div style={{
                    backgroundColor: '#FDF2F8',
                    border: '1.5px solid #F472B6',
                    borderRadius: 'var(--radius-sm)',
                    padding: '12px 14px',
                    marginBottom: '14px',
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px' }}>
                      <Sparkles size={18} color="#DB2777" />
                      <strong style={{ fontSize: '13px', color: '#9D174D' }}>
                        YÊU CẦU ĐỒNG PHỤC QUY CHUẨN ỤM BÒ MILK
                      </strong>
                    </div>
                    <div style={{ fontSize: '12px', color: '#831843', lineHeight: '1.4' }}>
                      📸 Điểm danh bằng Camera trực tiếp yêu cầu:
                      <br />• <strong>Mặc áo đồng phục màu hồng</strong> thương hiệu Ụm Bò Milk.
                      <br />• <strong>Đeo bảng tên nhân viên</strong> rõ ràng, ngay ngắn trước ngực.
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '10px' }}>
                      <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', fontWeight: 700, color: '#831843', cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={uniformChecked}
                          onChange={(e) => setUniformChecked(e.target.checked)}
                        />
                        <span>Tôi xác nhận đang mặc Áo Đồng Phục Màu Hồng Ụm Bò Milk</span>
                      </label>

                      <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', fontWeight: 700, color: '#831843', cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={badgeChecked}
                          onChange={(e) => setBadgeChecked(e.target.checked)}
                        />
                        <span>Tôi xác nhận đang Đeo Bảng Tên Nhân Viên hợp lệ</span>
                      </label>
                    </div>
                  </div>
                  )}

                  {/* TIẾN TRÌNH 2 BƯỚC: CHECK-IN VÀ CHECK-OUT */}
                  <div style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr 1fr',
                    gap: '10px',
                    marginBottom: '14px',
                  }}>
                    <div style={{
                      padding: '10px',
                      borderRadius: 'var(--radius-sm)',
                      backgroundColor: tabAtt.checkedIn ? '#ECFDF5' : '#FFFBEB',
                      border: tabAtt.checkedIn ? '1.5px solid #10B981' : '1px solid #FCD34D',
                      textAlign: 'center',
                    }}>
                      <div style={{ fontSize: '11px', fontWeight: 700, color: tabAtt.checkedIn ? '#065F46' : '#92400E' }}>
                        BƯỚC 1: CHECK-IN
                      </div>
                      <div style={{ fontSize: '12px', fontWeight: 800, marginTop: '4px', color: tabAtt.checkedIn ? '#10B981' : '#D97706' }}>
                        {tabAtt.checkedIn ? `✓ ${tabAtt.checkInTime || 'Đã Check-in'}` : 'Chưa Check-in'}
                      </div>
                    </div>

                    <div style={{
                      padding: '10px',
                      borderRadius: 'var(--radius-sm)',
                      backgroundColor: tabAtt.checkedOut ? '#ECFDF5' : tabAtt.checkedIn ? '#EFF6FF' : '#F1F5F9',
                      border: tabAtt.checkedOut ? '1.5px solid #10B981' : tabAtt.checkedIn ? '1px solid #60A5FA' : '1px solid #CBD5E1',
                      textAlign: 'center',
                    }}>
                      <div style={{ fontSize: '11px', fontWeight: 700, color: tabAtt.checkedOut ? '#065F46' : tabAtt.checkedIn ? '#1E40AF' : '#64748B' }}>
                        BƯỚC 2: CHECK-OUT
                      </div>
                      <div style={{ fontSize: '12px', fontWeight: 800, marginTop: '4px', color: tabAtt.checkedOut ? '#10B981' : tabAtt.checkedIn ? '#2563EB' : '#94A3B8' }}>
                        {tabAtt.checkedOut ? `✓ ${tabAtt.checkOutTime || 'Đã Check-out'}` : tabAtt.checkedIn ? 'Sẵn sàng Check-out' : '🔒 Khóa (Cần Check-in)'}
                      </div>
                    </div>
                  </div>

                  {/* GPS Info */}
                  <div style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr 1fr',
                    gap: '8px',
                    marginBottom: '14px',
                    backgroundColor: '#FAFAFA',
                    padding: '10px',
                    borderRadius: 'var(--radius-sm)',
                    fontSize: '12px',
                  }}>
                    <div>
                      <div style={{ color: 'var(--text-muted)' }}>Vị trí Chi nhánh:</div>
                      <strong style={{ color: 'var(--brand)' }}>{todayShift.branch_id || employee?.default_branch_id || 'CN130'}</strong>
                    </div>
                    <div>
                      <div style={{ color: 'var(--text-muted)' }}>GPS thật của bạn:</div>
                      {isSaleGate ? (
                        <strong style={{ color: 'var(--brand)' }}>📍 Khối Sale — không bắt buộc định vị GPS</strong>
                      ) : !gpsEnabled ? (
                        <strong style={{ color: 'var(--brand)' }}>📵 Chi nhánh đã tắt định vị — không bắt buộc GPS</strong>
                      ) : gpsCoords ? (
                        <strong style={{ color: '#10B981' }}>
                          ±{gpsCoords.accuracy}m (Chuẩn &lt; 300m)
                        </strong>
                      ) : (
                        <strong style={{ color: '#94A3B8' }}>Chưa đo — bấm Bắt đầu để đo GPS</strong>
                      )}
                    </div>
                  </div>

                  {/* Attendance Action Controller */}
                  {attendanceStep === 'IDLE' && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                      {isSale ? (
                        /* ------------------------------------------------------------
                           SALE: CHỈ 1 NÚT DUY NHẤT (VÀO CA → RA CA).
                           - Chưa vào ca: nút VÀO CA, mở trước giờ ca 30 phút.
                           - Đã vào ca: nút chuyển thành RA CA nhưng KHÓA, chỉ bấm
                             được khi hết ca (end_at). Tự mở đúng giờ nhờ tick 5s.
                           ------------------------------------------------------------ */
                        tabAtt.checkedOut ? (
                          <div style={{
                            padding: '10px 12px',
                            backgroundColor: '#ECFDF5',
                            border: '1.5px solid #10B981',
                            borderRadius: 'var(--radius-sm)',
                            fontSize: '13px',
                            color: '#065F46',
                            fontWeight: 800,
                            textAlign: 'center',
                          }}>
                            🎉 BẠN ĐÃ HOÀN TẤT CA LÀM VIỆC HÔM NAY! (VÀO CA: {tabAtt.checkInTime} • RA CA: {tabAtt.checkOutTime})
                          </div>
                        ) : !tabAtt.checkedIn ? (
                          <>
                            <button
                              className="btn-primary"
                              disabled={isEarly || shiftLocked}
                              onClick={() => handleStartAttendance('CHECK_IN')}
                              style={{
                                width: '100%',
                                fontSize: '16px',
                                fontWeight: 900,
                                padding: '14px',
                                opacity: (isEarly || shiftLocked) ? 0.55 : 1,
                                cursor: (isEarly || shiftLocked) ? 'not-allowed' : 'pointer',
                              }}
                            >
                              <MapPin size={18} style={{ marginRight: '8px' }} />
                              {isEarly
                                ? `VÀO CA — MỞ LÚC ${openTimeStr}`
                                : shiftLocked
                                  ? 'VÀO CA — CA ĐÃ KHÓA (QUÁ 3 GIỜ)'
                                  : 'VÀO CA'}
                            </button>
                            <div style={{ fontSize: '11.5px', color: 'var(--text-muted)', textAlign: 'center' }}>
                              Cổng vào ca mở trước giờ ca <strong>{checkInWindowMinutes} phút</strong> • Ca bắt đầu <strong>{shiftStartStr}</strong>
                            </div>
                          </>
                        ) : (
                          <>
                            <button
                              className="btn-primary"
                              disabled={!outOpen}
                              onClick={() => handleStartAttendance('CHECK_OUT')}
                              style={{
                                width: '100%',
                                fontSize: '16px',
                                fontWeight: 900,
                                padding: '14px',
                                backgroundColor: outOpen ? '#2563EB' : '#94A3B8',
                                opacity: outOpen ? 1 : 0.65,
                                cursor: outOpen ? 'pointer' : 'not-allowed',
                              }}
                            >
                              {outOpen
                                ? 'RA CA'
                                : `RA CA — MỞ LÚC ${endTimeStr}${minsToEnd > 0 ? ` (còn ${minsToEnd} phút)` : ''}`}
                            </button>
                            <div style={{ fontSize: '11.5px', color: 'var(--text-muted)', textAlign: 'center' }}>
                              ✓ Đã vào ca lúc <strong>{tabAtt.checkInTime}</strong> • Nút <strong>RA CA</strong> chỉ bấm được khi hết ca (<strong>{endTimeStr}</strong>)
                            </div>
                          </>
                        )
                      ) : (
                        <>
                          {/* NÚT CHECK-IN ĐẦU CA */}
                          {!tabAtt.checkedIn ? (
                            <button
                              className="btn-primary"
                              disabled={isEarly}
                              onClick={() => handleStartAttendance('CHECK_IN')}
                              style={{
                                width: '100%',
                                fontSize: '15px',
                                fontWeight: 800,
                                opacity: isEarly ? 0.6 : 1,
                                cursor: isEarly ? 'not-allowed' : 'pointer',
                              }}
                            >
                              <MapPin size={18} style={{ marginRight: '8px' }} />
                              {isEarly ? `CHƯA ĐẾN GIỜ (MỞ LÚC ${openTimeStr})` : 'BẮT ĐẦU CHECK-IN ĐẦU CA (BƯỚC 1)'}
                            </button>
                          ) : (
                            <div style={{
                              padding: '10px 12px',
                              backgroundColor: '#F0FDF4',
                              border: '1px solid #86EFAC',
                              borderRadius: 'var(--radius-sm)',
                              fontSize: '12px',
                              color: '#15803D',
                              fontWeight: 700,
                              textAlign: 'center',
                            }}>
                              ✓ ĐÃ HOÀN TẤT CHECK-IN VÀO CA LÚC {tabAtt.checkInTime || '07:00'} (ÁO HỒNG + BẢNG TÊN ĐÃ XÁC THỰC)
                            </div>
                          )}

                          {/* NÚT CHECK-OUT TAN CA (RÀNG BUỘC: CHECK-IN XONG MỚI ĐƯỢC CHECK-OUT) */}
                          {!tabAtt.checkedOut ? (
                            <button
                              className="btn-secondary"
                              disabled={!tabAtt.checkedIn}
                              onClick={() => handleStartAttendance('CHECK_OUT')}
                              style={{
                                width: '100%',
                                fontSize: '14px',
                                fontWeight: 800,
                                color: tabAtt.checkedIn ? '#2563EB' : '#94A3B8',
                                borderColor: tabAtt.checkedIn ? '#2563EB' : '#CBD5E1',
                                backgroundColor: tabAtt.checkedIn ? '#EFF6FF' : '#F8FAFC',
                                cursor: tabAtt.checkedIn ? 'pointer' : 'not-allowed',
                                opacity: tabAtt.checkedIn ? 1 : 0.6,
                              }}
                            >
                              {tabAtt.checkedIn ? (
                                '🏁 CHECK-OUT KẾT THÚC CA LÀM (BƯỚC 2)'
                              ) : (
                                '🔒 CHECK-OUT (BẮT BUỘC CHECK-IN TRƯỚC)'
                              )}
                            </button>
                          ) : (
                            <div style={{
                              padding: '10px 12px',
                              backgroundColor: '#ECFDF5',
                              border: '1.5px solid #10B981',
                              borderRadius: 'var(--radius-sm)',
                              fontSize: '13px',
                              color: '#065F46',
                              fontWeight: 800,
                              textAlign: 'center',
                            }}>
                              🎉 BẠN ĐÃ HOÀN TẤT CA LÀM VIỆC HÔM NAY! (CHECK-IN: {tabAtt.checkInTime} • CHECK-OUT: {tabAtt.checkOutTime})
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  )}

                  {attendanceStep === 'CHECKING_GPS' && (
                    <div style={{ textAlign: 'center', padding: '20px' }}>
                      <RefreshCw size={24} style={{ animation: 'spin 1s linear infinite', color: 'var(--brand)', margin: '0 auto 8px' }} />
                      <div style={{ fontSize: '13px', fontWeight: 700 }}>Đang kiểm tra tọa độ GPS vệ tinh...</div>
                    </div>
                  )}

                  {attendanceStep === 'READY_CAMERA' && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                      <input
                        ref={photoInputRef}
                        type="file"
                        accept="image/*"
                        capture="environment"
                        style={{ display: 'none' }}
                        onChange={(e) => handlePhotoSelected(e.target.files?.[0])}
                      />
                      <div style={{
                        width: '100%',
                        minHeight: '200px',
                        backgroundColor: '#FDF2F8',
                        border: '2px dashed var(--brand)',
                        borderRadius: 'var(--radius-md)',
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '8px',
                        overflow: 'hidden',
                      }}>
                        {photoData ? (
                          <img src={photoData} alt="Ảnh điểm danh" style={{ width: '100%', maxHeight: '320px', objectFit: 'cover' }} />
                        ) : (
                          <>
                            <Camera size={40} color="var(--brand)" />
                            <span style={{ fontSize: '13px', fontWeight: 700, color: 'var(--brand)' }}>
                              Chụp ảnh thật: áo hồng + bảng tên
                            </span>
                            <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                              Giữ camera thẳng khuôn mặt và ngực áo
                            </span>
                          </>
                        )}
                      </div>
                      <div style={{ fontSize: '11px', color: 'var(--text-muted)', textAlign: 'center' }}>
                        GPS đã đo: {!gpsEnabled ? 'Không bắt buộc (chi nhánh tắt định vị)' : gpsCoords ? `${gpsCoords.lat.toFixed(6)}, ${gpsCoords.lng.toFixed(6)} (±${gpsCoords.accuracy}m)` : '—'}
                      </div>

                      {!photoData ? (
                        <button
                          className="btn-primary"
                          onClick={handleCapturePhoto}
                          style={{ width: '100%', fontSize: '15px', fontWeight: 800 }}
                        >
                          📸 CHỤP ẢNH THẬT BẰNG CAMERA
                        </button>
                      ) : (
                        <>
                          <button
                            className="btn-secondary"
                            onClick={handleCapturePhoto}
                            style={{ width: '100%', fontSize: '13px', fontWeight: 700 }}
                          >
                            🔄 CHỤP LẠI ẢNH KHÁC
                          </button>
                          <button
                            className="btn-primary"
                            onClick={() => void handleSubmitAttendance()}
                            style={{ width: '100%', fontSize: '15px', fontWeight: 800 }}
                          >
                            ✅ GHI NHẬN {attendanceActionType === 'CHECK_IN' ? 'CHECK-IN' : 'CHECK-OUT'} {gpsEnabled ? '(GPS + ẢNH THẬT)' : '(ẢNH THẬT)'}
                          </button>
                        </>
                      )}
                    </div>
                  )}

                  {attendanceStep === 'SUBMITTING' && (
                    <div style={{ textAlign: 'center', padding: '20px' }}>
                      <RefreshCw size={24} style={{ animation: 'spin 1s linear infinite', color: 'var(--brand)', margin: '0 auto 8px' }} />
                      <div style={{ fontSize: '13px', fontWeight: 700 }}>Đang ghi nhận vào Google Sheets & Lưu ảnh Drive...</div>
                    </div>
                  )}

                  {attendanceStep === 'CONFIRMED' && (
                    <div style={{
                      backgroundColor: '#DFF5E8',
                      padding: '16px',
                      borderRadius: 'var(--radius-md)',
                      border: '1px solid #A7F3D0',
                      textAlign: 'center',
                    }}>
                      <span className="fx-pop"><CheckCircle2 size={36} color="#10B981" style={{ margin: '0 auto 8px' }} /></span>
                      <h4 style={{ fontSize: '16px', fontWeight: 800, color: '#065F46' }}>
                        {attendanceActionType === 'CHECK_IN' ? 'CHECK-IN THÀNH CÔNG!' : 'CHECK-OUT THÀNH CÔNG!'}
                      </h4>
                      <div style={{ fontSize: '12px', color: '#047857', marginTop: '4px' }}>
                        Thời gian: {new Date().toLocaleTimeString('vi-VN')} • Khoảng cách:{' '}
                        {typeof lastReceipt?.distance_meters === 'number' && !isSaleGate ? `${Math.round(lastReceipt.distance_meters)}m` : (gpsEnabled && !isSaleGate ? 'đang đối soát' : 'không bắt buộc GPS')}
                        {gpsEnabled && !isSaleGate && lastReceipt?.gps_status === 'OUT_OF_BOUNDS' ? ' (⚠️ ngoài 300m — đã ghi nhận để đối soát)' : ''} • Đồng phục: Áo hồng + Bảng tên hợp lệ.
                      </div>
                      <button
                        className="btn-secondary"
                        onClick={() => setAttendanceStep('IDLE')}
                        style={{ marginTop: '12px', fontSize: '12px' }}
                      >
                        Đóng / Quay lại
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })()}

        {/* ========================================================= */}
        {/* TAB: CÔNG CỦA TÔI (DỮ LIỆU THẬT 100%, XÓA SẠCH DỮ LIỆU TEST) */}
        {/* ========================================================= */}
        {isOffice && activeTab === 'timesheet' && (
          <OfficeTimesheetView employee={employee} showToast={showToast} refreshKey={schedRefresh} />
        )}
        {!isOffice && activeTab === 'timesheet' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <div className="card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px', flexWrap: 'wrap', gap: '8px' }}>
                <h3 style={{ fontSize: '15px', fontWeight: 800 }}>6. Dữ Liệu Công Của Tôi</h3>
                <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                  <button className="btn-secondary" style={{ fontSize: '12px', padding: '5px 10px' }} onClick={() => shiftTsMonth(-1)}>◀</button>
                  <span className="badge badge-brand">Tháng {tsMonth.slice(5, 7)}/{tsMonth.slice(0, 4)}</span>
                  <button className="btn-secondary" style={{ fontSize: '12px', padding: '5px 10px' }} onClick={() => shiftTsMonth(1)}>▶</button>
                  {tsMonth !== curVnMonth() && (
                    <button className="btn-secondary" style={{ fontSize: '12px', padding: '5px 10px' }} onClick={() => setTsMonth(curVnMonth())}>Tháng này</button>
                  )}
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {(() => {
                  // Ngày Việt Nam (UTC+7) — slice UTC sẽ lệch ngày 00:00–07:00.
                  const vnDay = (iso?: string) => {
                    const t = new Date(iso || '').getTime();
                    if (!Number.isFinite(t)) return '';
                    return new Date(t + 7 * 3_600_000).toISOString().slice(0, 10);
                  };
                  const todayVN = vnTodayStr();
                  // Mọi ngày trong tháng đang xem (chu kỳ lương tháng)
                  const [tsY, tsM] = tsMonth.split('-').map(Number);
                  const tsLastDay = new Date(Date.UTC(tsY, tsM, 0)).getUTCDate();
                  const monthDays: string[] = [];
                  for (let i = 1; i <= tsLastDay; i++) {
                    monthDays.push(`${tsMonth}-${String(i).padStart(2, '0')}`);
                  }
                  const fmtT = (t?: string) => t ? new Date(t).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' }) : '--:--';
                  const fmtHM = (t?: string) => {
                    const ms = t ? new Date(t).getTime() : NaN;
                    if (!Number.isFinite(ms)) return '';
                    return new Date(ms).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' });
                  };
                  const shiftNameOf = (code?: string) => codeNumLabel(code) || 'Ca';
                  const money = (n: number) => Number(n || 0).toLocaleString('vi-VN');
                  const wdName = (iso: string) => {
                    const d = new Date(`${iso}T00:00:00Z`).getUTCDay();
                    return d === 0 ? 'CN' : `T${d + 1}`;
                  };
                  // Gộp ca cả tháng + ca realtime mới nhất. Khử trùng theo CẢ
                  // assignment_id lẫn khoá nghiệp vụ NV+ngày+mã ca: Sheet từng bị
                  // append + full-sync đua nhau tạo 2 ca giống nhau khác id.
                  const shiftHasEvidence = (s: any) => (myAttendanceHistory || []).some((e: any) =>
                    String((e as any)?.assignment_id || '') === String((s as any)?.assignment_id || '')
                    && ['CHECK_IN', 'CHECK_OUT'].includes(String((e as any)?.type || ''))
                  );
                  const shiftRank = (s: any): number[] => [
                    shiftHasEvidence(s) ? 1 : 0,
                    String((s as any)?.status || '').toUpperCase() === 'PUBLISHED' ? 1 : 0,
                    Number((s as any)?.schedule_version) || 0,
                    new Date(String((s as any)?.updated_at || '')).getTime() || 0,
                  ];
                  const shiftIsBetter = (a: any, b: any) => {
                    const ra = shiftRank(a), rb = shiftRank(b);
                    for (let i = 0; i < ra.length; i++) {
                      if (ra[i] !== rb[i]) return ra[i] > rb[i];
                    }
                    return false;
                  };
                  const shiftByLogical = new Map<string, any>();
                  for (const s of [...(monthShifts || []), ...(myShifts || [])]) {
                    if (!s || String((s as any)?.status || '') === 'CANCELLED') continue;
                    const logical = [
                      String((s as any)?.employee_id || (employee as any)?.employee_id || ''),
                      toISODate((s as any)?.date),
                      String((s as any)?.shift_code || ''),
                    ].join('|');
                    const cur = shiftByLogical.get(logical);
                    if (!cur || shiftIsBetter(s, cur)) shiftByLogical.set(logical, s);
                  }
                  const allShifts: any[] = [...shiftByLogical.values()];
                  const shiftDays = new Map<string, any[]>();
                  for (const s of allShifts) {
                    // Hiện Y NHƯ quản trị (kể cả ca nháp) để khớp ngày/ca —
                    // ca DRAFT báo "chờ duyệt", KHÔNG tính công/lương (xử lý ở rows).
                    if ((s as any)?.status === 'CANCELLED') continue;
                    const d = toISODate((s as any).date);
                    if (!d || !d.startsWith(tsMonth)) continue;
                    if (!shiftDays.has(d)) shiftDays.set(d, []);
                    shiftDays.get(d)!.push(s);
                  }
                  // Gộp sự kiện tháng đã tải + lịch sử realtime mới nhất (realtime khi
                  // vừa check-in/out: loadEmployeeData làm tươi myAttendanceHistory).
                  const seenEvt = new Set<string>();
                  const allEvts: any[] = [];
                  for (const e of [...(monthEvents || []), ...(myAttendanceHistory || [])]) {
                    const k = String((e as any)?.event_id || '');
                    if (k) {
                      if (seenEvt.has(k)) continue;
                      seenEvt.add(k);
                    }
                    allEvts.push(e);
                  }
                  const evtDays = new Map<string, any[]>();
                  for (const e of allEvts) {
                    const d = vnDay((e as any).client_time);
                    if (!d || !d.startsWith(tsMonth)) continue;
                    if (!evtDays.has(d)) evtDays.set(d, []);
                    evtDays.get(d)!.push(e);
                  }
                  // Số liệu server theo từng ca (cùng công thức kỳ với Finance):
                  // ưu tiên lương server, thiếu mới tạm tính ở máy theo đúng
                  // đơn giá kỳ + giai đoạn TV/CT (không dùng đơn giá cứng).
                  const srvByAssign = new Map<string, any>();
                  for (const s of (((monthServerPay as any)?.shifts) || [])) {
                    const aid = String((s as any)?.assignmentId || '');
                    if (aid && !srvByAssign.has(aid)) srvByAssign.set(aid, s);
                  }
                  const srvFormula = ((monthServerPay as any)?.formula) || null;
                  const srvRateOf = (isoDay: string) => {
                    const fTV = Number(srvFormula?.rateTV) || 21000;
                    // Đơn giá thực của NV (đã điều chỉnh) thắng đơn giá công thức kỳ.
                    const fCT = Number((monthServerPay as any)?.rate) || Number(srvFormula?.rateCT) || Number((employee as any)?.current_rate_per_hour) || 25500;
                    const off = String((employee as any)?.official_date || '').slice(0, 10);
                    if (off && isoDay < off) return fTV;
                    if (String((employee as any)?.employment_status || '') === 'PROBATION') return fTV;
                    return fCT;
                  };
                  const srvNetOf = (assignmentId?: string, isoDay = '', fallbackNet = 0) => {
                    const srv = assignmentId ? srvByAssign.get(String(assignmentId)) : null;
                    if (srv && (srv as any).status === 'DU') {
                      return Math.max(0, Number((srv as any).shiftPay || 0) - Number((srv as any).fineAmount || 0));
                    }
                    return fallbackNet;
                  };
                  let cDone = 0, cWorking = 0, cMissingOut = 0, cAbsent = 0, cNoCheck = 0, cUpcoming = 0, cDraft = 0;
                  let fineTotal = 0;
                  let payTotal = 0;
                  const fineTextOf = (ev: any) => {
                    const tier = String(ev?.fine_tier || 'NONE');
                    const amt = Number(ev?.fine_amount) || 0;
                    if (tier === 'NONE' && amt <= 0) return '';
                    if (tier === 'FULL_SHIFT') return `Phạt 100% lương ca${amt > 0 ? ` (${money(amt)}đ)` : ''}`;
                    if (tier === 'HALF_SHIFT') return `Phạt 50% lương ca${amt > 0 ? ` (${money(amt)}đ)` : ''}`;
                    if (tier === 'FLAT_30K' || amt === 30000) return `Phạt ${money(amt || 30000)}đ`;
                    if (amt > 0) return `Phạt ${money(amt)}đ`;
                    return tier !== 'NONE' ? `Phạt (${tier})` : '';
                  };
                  // Chỉ hiển thị những ngày CÓ ca làm việc trong tháng.
                  const dayBlocks = monthDays.map((date) => {
                    const [y, m, dd] = date.split('-');
                    const dShifts = (shiftDays.get(date) || []).filter((s: any) => (s as any).status !== 'CANCELLED');
                    // Ca đã hủy không hiển thị trên cổng nhân viên.
                    const evs = evtDays.get(date) || [];
                    // So khớp Y HỆT tab admin (Bảng Chấm Công Thời Gian Thực): cứng
                    // assignment trước, mồ côi gộp vào ca live đúng khung giờ —
                    // cùng 1 bộ code @ubm/shared nên trạng thái + lương khớp 100%.
                    const byAssign = new Map<string, any[]>();
                    for (const e of evs) {
                      const k = (e as any).assignment_id || `__${(e as any).type}`;
                      if (!byAssign.has(k)) byAssign.set(k, []);
                      byAssign.get(k)!.push(e);
                    }
                    const stByAssign = new Map<string, string>();
                    const shByAssign = new Map<string, any>();
                    for (const s of allShifts) {
                      const aid = String((s as any)?.assignment_id || '');
                      if (!aid || stByAssign.has(aid)) continue;
                      stByAssign.set(aid, String((s as any)?.status || ''));
                      shByAssign.set(aid, s);
                    }
                    const usedAssign = new Set<string>();
                    const merged = mergeOrphanCheckins(dShifts, byAssign, usedAssign, stByAssign, shByAssign);
                    const effectiveRadius = Number(branchInfo?.radius_meters) || 300;
                    const rows = dShifts.map((sh: any) => {
                      const list = [...(byAssign.get(String((sh as any)?.assignment_id)) || []), ...(merged.get(String((sh as any)?.assignment_id)) || [])];
                      const ci = list.find((e: any) => e.type === 'CHECK_IN');
                      const co = list.find((e: any) => e.type === 'CHECK_OUT');
                      const ab = list.find((e: any) => e.type === 'ABSENT');
                      byAssign.delete(String((sh as any)?.assignment_id));
                      // Trạng thái + lương đúng chuẩn admin (attShiftStatus/shiftPayInfo).
                      const st = attShiftStatus(sh, ci, co, ab);
                      const lateMin = ci?.is_late ? Number(ci.minutes_deviation) || 0 : 0;
                      const earlyMin = co?.is_early ? Number(co.minutes_deviation) || 0 : 0;
                      const fine = ci ? fineTextOf(ci) : '';
                      if (fine && isLiveShift(sh)) { fineTotal += Number(ci?.fine_amount) || 0; }
                      const ciDist = Number(ci?.distance_meters);
                      const gpsBad = gpsEnabled && !!ci && ((ci as any)?.gps_status === 'OUT_OF_BOUNDS' || (Number.isFinite(ciDist) && ciDist > effectiveRadius));
                      let badge: string, bg: string, fg: string, border: string;
                      // Ca nháp HR chưa duyệt: hiện Y NHƯ quản trị nhưng KHÔNG
                      // tính công/lương/phạt (server Finance cũng bỏ qua).
                      // Chỉ status đúng DRAFT mới gắn (tránh oan ca trạng thái lệch chữ).
                      const isDraftRow = isDraftShift(sh);
                      if (isDraftRow) {
                        cDraft++;
                        badge = '⏳ Chờ duyệt (chưa tính công)'; bg = '#F1F5F9'; fg = '#475569'; border = '1px solid #CBD5E1';
                      } else if (st.key === 'COMPLETED') {
                        cDone++;
                        payTotal += srvNetOf((sh as any)?.assignment_id, date, shiftPayInfo((sh as any)?.shift_code, srvRateOf(date), ci, co, (sh as any)?.start_at, (employee as any)?.group).net);
                        badge = '✓ Đủ công'; bg = '#ECFDF5'; fg = '#047857'; border = '1px solid #A7F3D0';
                      } else if (st.key === 'MISSING_OUT') {
                        cMissingOut++;
                        badge = 'Thiếu check-out — không lương'; bg = '#FFF7ED'; fg = '#9A3412'; border = '1px solid #FDBA74';
                      } else if (st.key === 'CHECKED_IN') {
                        cWorking++;
                        badge = 'Đang làm (chờ check-out)'; bg = '#FFFBEB'; fg = '#92400E'; border = '1px solid #FCD34D';
                      } else if (st.key === 'ABSENT') {
                        cAbsent++;
                        badge = '🔴 Vắng — không lương'; bg = '#FEE2E2'; fg = '#991B1B'; border = '1px solid #FCA5A5';
                      } else if (st.key === 'LOCKED') {
                        cNoCheck++;
                        badge = 'Không điểm danh — nghỉ không lương'; bg = '#FEE2E2'; fg = '#991B1B'; border = '1px solid #FCA5A5';
                      } else if (st.key === 'UPCOMING') {
                        cUpcoming++;
                        badge = 'Lịch đã duyệt'; bg = '#EEF2FF'; fg = '#3730A3'; border = '1px solid #C7D2FE';
                      } else if (st.key === 'PENDING') {
                        cUpcoming++;
                        badge = date <= todayVN ? 'Chưa check-in (Chờ ca)' : 'Lịch đã duyệt'; bg = date <= todayVN ? '#FFFBEB' : '#EEF2FF'; fg = date <= todayVN ? '#92400E' : '#3730A3'; border = date <= todayVN ? '1px solid #FCD34D' : '1px solid #C7D2FE';
                      } else {
                        cUpcoming++;
                        badge = 'Lịch đã duyệt'; bg = '#EEF2FF'; fg = '#3730A3'; border = '1px solid #C7D2FE';
                      }
                      const sched = `${fmtHM((sh as any).start_at)}${(sh as any).end_at ? `–${fmtHM((sh as any).end_at)}` : ''}`;
                      const notes: string[] = [];
                      if (!isDraftRow) {
                        if (lateMin > 0) notes.push(`Trễ ${lateMin}p`);
                        if (earlyMin > 0) notes.push(`Về sớm ${earlyMin}p`);
                        if (fine) notes.push(fine);
                        if (gpsBad) notes.push(`GPS vượt ${ciDist}m (quá ${effectiveRadius}m)`);
                        if (ab && !ci) notes.push('Hệ thống tự ghi vắng');
                      }
                      // Tiền ca theo số liệu server (khớp Bảng Tổng Hợp Finance).
                      const srvRow = srvByAssign.get(String((sh as any)?.assignment_id || ''));
                      if (srvRow && (srvRow as any).status === 'DU') {
                        notes.push(`💰 ${money(Math.max(0, Number((srvRow as any).shiftPay || 0) - Number((srvRow as any).fineAmount || 0)))}đ (${(srvRow as any).stage === 'TV' ? 'thử việc' : 'chính thức'})`);
                      }
                      return { sh, ci, co, badge, bg, fg, border, sched, notes };
                    });
                    // Thẻ ngoài lịch còn lại — đúng chuẩn tab admin: ẩn nhóm chỉ có VẮNG;
                    // ẩn thẻ thiếu chân khi đã có thẻ ngoài lịch hoàn thành cùng ngày.
                    const extras: any[] = [];
                    for (const [k, list] of byAssign) {
                      if (usedAssign.has(String(k))) continue;
                      if (!String(k).startsWith('__')) {
                        const kst = stByAssign.get(String(k));
                        if (kst && kst !== 'CANCELLED') continue;
                      }
                      if (!list.some((e: any) => e.type === 'CHECK_IN' || e.type === 'CHECK_OUT')) continue;
                      const f = list[0];
                      const pseudo = { assignment_id: '', date, shift_code: '?', employee_id: (employee as any)?.employee_id, branch_id: (f as any)?.branch_id };
                      const xst = attShiftStatus(
                        pseudo,
                        list.find((e: any) => e.type === 'CHECK_IN'),
                        list.find((e: any) => e.type === 'CHECK_OUT'),
                        list.find((e: any) => e.type === 'ABSENT')
                      );
                      extras.push({ pseudo, list, st: xst });
                    }
                    let finalExtras = extras;
                    if (dShifts.length === 0 && extras.some((x: any) => x.st?.key === 'COMPLETED')) {
                      finalExtras = extras.filter((x: any) => x.st?.key === 'COMPLETED');
                    }
                    for (const x of finalExtras) {
                      if (x.st?.key !== 'COMPLETED') continue;
                      const xci = x.list.find((e: any) => e.type === 'CHECK_IN');
                      const xco = x.list.find((e: any) => e.type === 'CHECK_OUT');
                      const xcode = inferExtraShiftCode(xci, (employee as any)?.default_shift_code, (employee as any)?.group);
                      payTotal += srvNetOf((xci as any)?.assignment_id, date, shiftPayInfo(xcode, srvRateOf(date), xci, xco, xci?.client_time, (employee as any)?.group).net);
                    }
                    return { date, y, m, dd, rows, orphans: finalExtras };
                  }).filter((blk: any) => (blk.rows || []).length > 0);
                  const sumBox = (label: string, val: string, color: string) => (
                    <div style={{ flex: 1, minWidth: '70px', backgroundColor: '#FAFAFA', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: '6px 4px', textAlign: 'center' }}>
                      <div style={{ fontSize: '15px', fontWeight: 800, color }}>{val}</div>
                      <div style={{ fontSize: '10px', color: 'var(--text-muted)' }}>{label}</div>
                    </div>
                  );
                  // Số Kế toán đã nhập tay cho ĐÚNG nhân viên này (đồng bộ realtime).
                  const acc: any = (monthServerPay as any)?.accounting;
                  const accMoney = (v: any) => `${money(Math.round(Number(v) || 0))}đ`;
                  const accRow = (label: string, v: any, opts?: { color?: string; minus?: boolean; strong?: boolean }) => {
                    const n = Math.round(Number(v) || 0);
                    if (!(n > 0) && !opts?.strong) return null;
                    return (
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: '10px', fontSize: '12px', padding: '1px 0' }}>
                        <span style={{ color: 'var(--text-2)' }}>{label}</span>
                        <span style={{ fontWeight: opts?.strong ? 800 : 700, color: opts?.color || 'var(--text)', whiteSpace: 'nowrap' }}>
                          {opts?.minus ? '−' : ''}{accMoney(n)}
                        </span>
                      </div>
                    );
                  };
                  return (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                        {sumBox('Đủ công', String(cDone), '#047857')}
                        {sumBox('Đang làm', String(cWorking), '#92400E')}
                        {sumBox('Thiếu check-out', String(cMissingOut), '#9A3412')}
                        {sumBox('Vắng / Không điểm danh', String(cAbsent + cNoCheck), '#991B1B')}
                        {sumBox('Tổng phạt tháng', `${money(Math.round(Number((monthServerPay as any)?.totals?.deduction ?? fineTotal)))}đ`, '#991B1B')}
                        {sumBox(acc?.entered ? 'Thực lãnh (Kế toán)' : 'Lương tháng', `${money(Math.round(Number(acc?.entered ? acc.thucLanh : ((monthServerPay as any)?.totals?.netPay ?? payTotal))))}đ`, '#065F46')}
                      </div>
                      {/* Số Kế toán nhập tay — đồng bộ realtime theo đúng nhân viên này */}
                      <div style={{ border: '1.5px solid #A7F3D0', backgroundColor: '#F0FDF4', borderRadius: 'var(--radius-sm)', padding: '10px 12px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                          <div style={{ fontSize: '12px', fontWeight: 800, color: '#065F46' }}>💼 Số liệu Kế toán của bạn</div>
                          <button className="btn-secondary" style={{ fontSize: '10px', padding: '2px 8px' }} onClick={() => setSchedRefresh((k) => k + 1)}>↻ Đồng bộ ngay</button>
                        </div>
                        <div style={{ fontSize: '10px', color: '#047857', marginTop: '2px' }}>
                          {acc?.entered
                            ? (() => {
                                const at = acc?.updatedAt ? new Date(acc.updatedAt) : null;
                                const atText = at && Number.isFinite(at.getTime())
                                  ? at.toLocaleString('vi-VN', { hour12: false, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
                                  : '';
                                return `Đồng bộ realtime từ Kế toán${atText ? ` • cập nhật ${atText}` : ''} — đúng số của riêng bạn.`;
                              })()
                            : `Kế toán chưa nhập số liệu kỳ ${tsMonth.slice(5, 7)}/${tsMonth.slice(0, 4)} — "Thực lãnh" ở trên là tạm tính từ ca đã chấm.`}
                        </div>
                        {acc?.entered && (
                          <div style={{ marginTop: '6px', display: 'flex', flexDirection: 'column' }}>
                            {accRow('Lương cơ bản (LCB)', acc.luongCb)}
                            {accRow('Phụ cấp', acc.allowance)}
                            {accRow('Lương theo ca đã chấm', acc.standardPay)}
                            {accRow('Thưởng thêm', acc.bonusExtra)}
                            {accRow('Phụ cấp OT (nhập tay)', acc.otExtra)}
                            <div style={{ height: 1, backgroundColor: '#BBF7D0', margin: '4px 0' }} />
                            {accRow('Tổng cộng', acc.tongCong, { strong: true })}
                            {accRow('Trừ KPI (Kế toán)', acc.truKpi, { color: '#B91C1C', minus: true })}
                            {accRow('Phạt trễ / vắng (chấm công)', acc.deduction, { color: '#B91C1C', minus: true })}
                            {accRow('Tổng lương', acc.tongLuong, { strong: true })}
                            {accRow('Ứng lương', acc.ungLuong, { color: '#C2410C', minus: true })}
                            {accRow('Đồng phục', acc.dongPhuc, { color: '#C2410C', minus: true })}
                            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '10px', marginTop: '4px', paddingTop: '6px', borderTop: '1px solid #BBF7D0' }}>
                              <span style={{ fontSize: '12px', fontWeight: 800, color: '#065F46' }}>Thực lãnh theo Kế toán</span>
                              <span style={{ fontSize: '15px', fontWeight: 900, color: '#047857' }}>{accMoney(Math.max(0, Number(acc.thucLanh) || 0))}</span>
                            </div>
                            {acc.note ? (
                              <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '6px' }}>📝 Ghi chú Kế toán: {acc.note}</div>
                            ) : null}
                            <div style={{ fontSize: '10px', color: 'var(--text-muted)', marginTop: '4px' }}>
                              Số Kế toán đã nhập cho kỳ {tsMonth.slice(5, 7)}/{tsMonth.slice(0, 4)}; phiếu lương chính thức sẽ có đủ chữ ký khi Kế toán phát hành.
                            </div>
                          </div>
                        )}
                      </div>
                      <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                        {dayBlocks.length} ngày có ca trong tháng {tsMonth.slice(5, 7)}/{tsMonth.slice(0, 4)}
                        {cDraft > 0 ? ` • ${cDraft} ca chờ duyệt (chưa tính công)` : ''}
                        {Number((monthServerPay as any)?.rate) > 0
                          ? ` • Đơn giá của bạn: ${money(Number((monthServerPay as any).rate))}đ/h — khớp 100% với Kế toán`
                          : (monthServerPay as any)?.formula
                            ? ` • Đơn giá kỳ: TV ${money(Number((monthServerPay as any).formula.rateTV))}đ/h, CT ${money(Number((monthServerPay as any).formula.rateCT))}đ/h — khớp 100% với Kế toán`
                            : ' • Lương theo đơn giá hiện tại, Finance chốt chính thức ở kỳ lương.'}
                      </div>
                      {dayBlocks.length === 0 && (
                        <div style={{ fontSize: '13px', color: 'var(--text-muted)', textAlign: 'center', padding: '20px' }}>
                          Tháng này chưa có ca làm việc nào.
                        </div>
                      )}
                      {dayBlocks.map((blk: any) => (
                        <div key={blk.date} style={{ padding: '10px 12px', backgroundColor: blk.date === todayVN ? '#FFFBEB' : '#FAFAFA', borderRadius: 'var(--radius-sm)', border: blk.date === todayVN ? '1.5px solid #F59E0B' : '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                          <div style={{ fontWeight: 800, fontSize: '13px' }}>{wdName(blk.date)} • {blk.dd}/{blk.m}/{blk.y}{blk.date === todayVN ? ' (hôm nay)' : ''}</div>
                          {blk.rows.map((r: any, i: number) => (
                            <div key={(r.sh as any)?.assignment_id || i} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', paddingTop: i > 0 ? '8px' : 0, borderTop: i > 0 ? '1px dashed var(--border)' : 'none' }}>
                              <div>
                                <div style={{ fontWeight: 700, fontSize: '12px' }}>{shiftNameOf((r.sh as any)?.shift_code)}{r.sched ? ` (${r.sched})` : ''}</div>
                                <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>Vào: {fmtT(r.ci?.client_time)} • Ra: {fmtT(r.co?.client_time)}</div>
                                {(r.ci?.event_id || r.co?.event_id) && (
                                  <div style={{ display: 'flex', gap: '6px', marginTop: '4px' }}>
                                    {r.ci?.event_id && <MyAttPhoto eventId={r.ci.event_id} alt="Ảnh vào ca (check-in)" />}
                                    {r.co?.event_id && <MyAttPhoto eventId={r.co.event_id} alt="Ảnh ra ca (check-out)" />}
                                  </div>
                                )}
                                {r.notes.length > 0 && (
                                  <div style={{ fontSize: '11px', marginTop: '2px', color: r.notes.some((n: string) => /Phạt|GPS vượt|không lương/i.test(n)) ? '#991B1B' : 'var(--text-muted)', fontWeight: 600 }}>
                                    {r.notes.join(' • ')}
                                  </div>
                                )}
                              </div>
                              <span style={{ fontSize: '11px', fontWeight: 700, padding: '4px 8px', borderRadius: '999px', backgroundColor: r.bg, color: r.fg, border: r.border, whiteSpace: 'nowrap' }}>
                                {r.badge}
                              </span>
                            </div>
                          ))}
                          {blk.orphans.map((x: any, xi: number) => {
                            const xci = x.list.find((e: any) => e.type === 'CHECK_IN');
                            const xco = x.list.find((e: any) => e.type === 'CHECK_OUT');
                            const xcode = inferExtraShiftCode(xci, (employee as any)?.default_shift_code, (employee as any)?.group);
                            const xpay = x.st?.key === 'COMPLETED'
                              ? shiftPayInfo(xcode, srvRateOf(blk.date), xci, xco, xci?.client_time, (employee as any)?.group)
                              : null;
                            return (
                              <div key={`x_${xi}`} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                                <div>
                                  <div style={{ fontWeight: 700, fontSize: '12px' }}>Ngoài lịch (tự điểm danh){xpay ? ` • 💰 ${money(Math.round(xpay.net))}đ (tạm tính)` : ''}</div>
                                  <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>Vào: {fmtT(xci?.client_time)} • Ra: {fmtT(xco?.client_time)}</div>
                                  {(xci?.event_id || xco?.event_id) && (
                                    <div style={{ display: 'flex', gap: '6px', marginTop: '4px' }}>
                                      {xci?.event_id && <MyAttPhoto eventId={xci.event_id} alt="Ảnh vào ca (check-in)" />}
                                      {xco?.event_id && <MyAttPhoto eventId={xco.event_id} alt="Ảnh ra ca (check-out)" />}
                                    </div>
                                  )}
                                </div>
                                <span style={{ fontSize: '11px', fontWeight: 700, padding: '4px 8px', borderRadius: '999px', backgroundColor: x.st?.bg || '#EEF2FF', color: x.st?.fg || '#3730A3', border: x.st?.border || '1px solid #C7D2FE', whiteSpace: 'nowrap' }}>
                                  {x.st?.label || 'Ngoài lịch'}
                                </span>
                              </div>
                            );
                          })}
                          {blk.rows.length === 0 && blk.orphans.length === 0 && (
                            <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>Chưa có ca — ngày nghỉ</div>
                          )}
                        </div>
                      ))}
                    </div>
                  );
                })()}
              </div>

              <button
                className="btn-secondary"
                onClick={() => handleTabClick(isProbation ? 'adjustment' : 'emergency_adjust')}
                style={{ marginTop: '12px', width: '100%', fontSize: '13px', fontWeight: 700 }}
              >
                [ YÊU CẦU BỔ SUNG CÔNG KHI SAI SÓT ]
              </button>
            </div>
          </div>
        )}

        {/* ========================================================= */}
        {/* TAB 6 FOR PROBATION: TỰ ĐỔI CA / NGHỈ KHẨN */}
        {/* ========================================================= */}
        {activeTab === 'swap_emergency' && isProbation && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <div className="card">
              <h3 style={{ fontSize: '15px', fontWeight: 800, marginBottom: '6px' }}>
                6. Tự Đổi Ca Làm (Thử Việc) & Báo Nghỉ Khẩn
              </h3>
              <div style={{
                backgroundColor: '#EFF6FF',
                border: '1px solid #BFDBFE',
                padding: '10px 12px',
                borderRadius: 'var(--radius-sm)',
                fontSize: '12px',
                color: '#1E40AF',
                marginBottom: '14px',
              }}>
                ✨ <strong>Quy tắc Thử việc:</strong> Nhân viên được <strong>tự đổi ca chính mình tự do</strong> (Ca làm ⇄ Nghỉ OFF) trong chu kỳ 12 ngày thử việc để chủ động sắp xếp thời gian làm quen công việc.
              </div>

              {/* Mật độ ca hiện tại của bạn (để biết mình có đang 2 ca/ngày không) */}
              {(() => {
                const density = shiftDensityOf(myShifts);
                if (myShifts.length === 0) return null;
                return (
                  <div style={{
                    backgroundColor: density.multiDays.length > 0 ? '#FFFBEB' : '#F9FAFB',
                    border: density.multiDays.length > 0 ? '1.5px solid #F59E0B' : '1px solid var(--border)',
                    padding: '10px 12px',
                    borderRadius: 'var(--radius-sm)',
                    fontSize: '12px',
                    color: density.multiDays.length > 0 ? '#92400E' : 'var(--text-muted)',
                    marginBottom: '14px',
                    lineHeight: 1.6,
                  }}>
                    {density.multiDays.length > 0 ? (
                      <>⚡ <strong>Bạn đang đẩy nhanh:</strong> {density.multiDays.map(m => `${m.date.slice(8, 10)}/${m.date.slice(5, 7)} (${m.codes})`).join(' • ')} — tổng {density.total} ca đã xếp.</>
                    ) : (
                      <>📅 Hiện tại bạn làm <strong>1 ca/ngày</strong> — tổng <strong>{density.total} ca</strong> đã xếp. Muốn đẩy nhanh 2 ca/ngày thì báo Store xếp thêm ca.</>
                    )}
                  </div>
                );
              })()}

              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <div>
                  <label style={{ fontSize: '12px', fontWeight: 700, display: 'block', marginBottom: '4px' }}>Ngày muốn thay đổi:</label>
                  <input
                    type="date"
                    value={probationSelfSwap.date}
                    onChange={(e) => setProbationSelfSwap({ ...probationSelfSwap, date: e.target.value })}
                    style={{ width: '100%' }}
                  />
                </div>

                <div>
                  <label style={{ fontSize: '12px', fontWeight: 700, display: 'block', marginBottom: '4px' }}>Hình thức chuyển đổi:</label>
                  <select
                    value={probationSelfSwap.direction}
                    onChange={(e) => setProbationSelfSwap({ ...probationSelfSwap, direction: e.target.value })}
                    style={{ width: '100%' }}
                  >
                    <option value="WORK_TO_OFF">Chuyển từ CA LÀM ➔ sang NGHỈ OFF</option>
                    <option value="OFF_TO_WORK">Chuyển từ NGHỈ OFF ➔ sang ĐI LÀM ({codeLabel(probationWorkCode)})</option>
                  </select>
                </div>

                <div>
                  <label style={{ fontSize: '12px', fontWeight: 700, display: 'block', marginBottom: '4px' }}>Lý do tự đổi ca:</label>
                  <input
                    type="text"
                    value={probationSelfSwap.reason}
                    onChange={(e) => setProbationSelfSwap({ ...probationSelfSwap, reason: e.target.value })}
                    style={{ width: '100%' }}
                  />
                </div>

                <button
                  className="btn-primary"
                  disabled={actionBusy === 'selfswap'}
                  onClick={handleProbationSelfSwap}
                  style={{ opacity: actionBusy === 'selfswap' ? 0.6 : 1 }}
                >
                  {actionBusy === 'selfswap' ? '⏳ ĐANG GỬI ĐƠN...' : 'Xác Nhận Tự Đổi Ca Cá Nhân'}
                </button>
              </div>
            </div>

            {/* TỰ THÊM CA ĐẨY NHANH: NV thử việc tự xếp thêm ca vào ngày muốn tăng
                tiến độ — không cần HR duyệt, tối đa 2 ca/ngày. Quá 2 ca là hệ
                thống chặn + báo HR ngay. */}
            <div className="card" style={{ border: '1.5px solid #F59E0B' }}>
              <h4 style={{ fontSize: '14px', fontWeight: 800, color: '#92400E', marginBottom: '8px' }}>
                ⚡ Tự Thêm Ca Đẩy Nhanh Tiến Độ
              </h4>
              <p style={{ fontSize: '12px', color: 'var(--text-muted)', marginBottom: '10px', lineHeight: 1.5 }}>
                Muốn đẩy nhanh thì tự chọn <strong>ngày + ca</strong> để thêm vào lịch của chính bạn — có hiệu lực ngay, <strong>không cần HR duyệt</strong>. Ràng buộc cứng: <strong>tối đa 2 ca/ngày</strong>, quá là hệ thống chặn và báo Nhân sự!
              </p>
              {(() => {
                const win = probationWindowDays();
                const today = probVnToday();
                const dayShifts = extraShift.date
                  ? myShifts.filter((s: any) => s?.status !== 'CANCELLED' && toISODate(s?.date) === extraShift.date)
                  : [];
                const full = dayShifts.length >= 2;
                return (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                      <div>
                        <label style={{ fontSize: '12px', fontWeight: 700, display: 'block', marginBottom: '4px' }}>Ngày thêm ca:</label>
                        <input
                          type="date"
                          value={extraShift.date}
                          min={today}
                          max={win.length > 0 ? win[win.length - 1] : undefined}
                          onChange={(e) => setExtraShift({ ...extraShift, date: e.target.value })}
                          style={{ width: '100%' }}
                        />
                      </div>
                      <div>
                        <label style={{ fontSize: '12px', fontWeight: 700, display: 'block', marginBottom: '4px' }}>Ca muốn thêm:</label>
                        <select
                          value={extraShift.shiftCode}
                          onChange={(e) => setExtraShift({ ...extraShift, shiftCode: e.target.value })}
                          style={{ width: '100%' }}
                        >
                          {empShiftCodes.map((c) => (
                            <option key={c} value={c}>{codeLabel(c)}</option>
                          ))}
                        </select>
                      </div>
                    </div>
                    {extraShift.date && (
                      <div style={{
                        fontSize: '12px', fontWeight: 700, padding: '8px 12px', borderRadius: '8px',
                        backgroundColor: full ? '#FEF2F2' : '#F0FDF4',
                        border: full ? '1.5px solid #EF4444' : '1px solid #86EFAC',
                        color: full ? '#991B1B' : '#166534',
                      }}>
                        {full
                          ? `🚨 Ngày ${extraShift.date} đã đủ 2 ca (${dayShifts.map((s: any) => s.shift_code).join(' + ')}) — hệ thống KHÔNG cho xếp thêm!`
                          : dayShifts.length === 0
                            ? `📅 Ngày ${extraShift.date} chưa có ca nào — thêm ca là bạn có 1 ca.`
                            : `📅 Ngày ${extraShift.date} đang có 1 ca (${dayShifts[0].shift_code}) — thêm nữa là đủ 2 ca.`}
                      </div>
                    )}
                    <button
                      className="btn-primary"
                      disabled={extraShiftBusy || !extraShift.date || full}
                      onClick={handleAddExtraShift}
                      title={full ? 'Ngày này đã đủ 2 ca — hệ thống chặn xếp thêm!' : 'Tự thêm ca vào lịch của bạn (có hiệu lực ngay)'}
                      style={{ opacity: extraShiftBusy || !extraShift.date || full ? 0.6 : 1 }}
                    >
                      {extraShiftBusy ? '⏳ ĐANG THÊM CA...' : '⚡ THÊM CA NÀY VÀO LỊCH CỦA TÔI'}
                    </button>
                  </div>
                );
              })()}
            </div>

            {/* Báo Nghỉ Khẩn: mặc định ẨN với NV thử việc — chỉ hiện khi Admin/HR
                kích hoạt 1 lượt duy nhất. Gửi xong phiếu là tự ẩn lại ngay. */}
            {emergencyEnabled && (
            <div className="card" style={{ border: '1.5px solid #F59E0B' }}>
              <h4 style={{ fontSize: '14px', fontWeight: 800, color: '#C2410C', marginBottom: '8px' }}>
                🚨 Báo Nghỉ Đột Xuất (Khẩn Cấp)
              </h4>
              <p style={{ fontSize: '12px', color: 'var(--text-muted)', marginBottom: '10px' }}>
                Dành cho các trường hợp ốm đau, tai nạn hoặc sự cố khẩn cấp. Dữ liệu sẽ chuyển thẳng đến HR Tab 10 và Google Sheets để phát lệnh bù ca.
              </p>
              <div style={{ fontSize: '12px', color: '#92400E', backgroundColor: '#FFFBEB', border: '1px solid #FDE68A', borderRadius: '8px', padding: '8px 12px', marginBottom: '10px', fontWeight: 700 }}>
                ✅ Admin đã kích hoạt cho bạn <strong>1 lần duy nhất</strong> — gửi xong phiếu này chức năng sẽ tự ẩn!
              </div>
              <textarea
                rows={2}
                placeholder="Nhập lý do nghỉ khẩn (sốt cao, tai nạn, việc gia đình gấp)..."
                value={emergencyData.reason}
                onChange={(e) => setEmergencyData({ ...emergencyData, reason: e.target.value })}
                style={{ width: '100%', marginBottom: '10px' }}
              />
              <button
                className="btn-secondary"
                style={{ color: '#C2410C', borderColor: '#FED7AA', width: '100%', fontWeight: 700, opacity: actionBusy ? 0.6 : 1 }}
                disabled={!!actionBusy}
                onClick={handleEmergencyLeaveSubmit}
              >
                {actionBusy ? '⏳ ĐANG GỬI...' : 'Gửi Báo Nghỉ Khẩn Cấp (Đồng Bộ Realtime HR)'}
              </button>
            </div>
            )}
          </div>
        )}

        {/* ========================================================= */}
        {/* TAB 6 FOR OFFICIAL: ĐỔI CA LÀM (2 HÌNH THỨC TRONG 1 TAB) */}
        {/* ========================================================= */}
        {activeTab === 'swap_shift' && !isProbation && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            {/* PHIẾU CHỜ TÔI (NV B) XÁC NHẬN — đồng nghiệp A gửi sang */}
            {mySwaps.some((s: any) => s.target_employee_id === employee?.employee_id && s.status === 'PENDING_PARTNER') && (
              <div className="card" style={{ border: '2px solid #F59E0B', backgroundColor: '#FFFBEB' }}>
                <h3 style={{ fontSize: '14px', fontWeight: 800, color: '#92400E' }}>🔔 Có {mySwaps.filter((s: any) => s.target_employee_id === employee?.employee_id && s.status === 'PENDING_PARTNER').length} phiếu chờ bạn xác nhận</h3>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '10px' }}>
                  {mySwaps.filter((s: any) => s.target_employee_id === employee?.employee_id && s.status === 'PENDING_PARTNER').map((s: any) => {
                    const reqName = s.requester_name || (branchColleagues || []).find((c: any) => c.employee_id === s.requester_id)?.full_name || s.requester_id;
                    const isSupport = (s as any).swap_kind === 'HR_SUPPORT';
                    const supShiftLabel = (c?: string) => shiftLabel(c, (employee as any)?.group) || (c || '');
                    return (
                    <div key={s.swap_id} style={{ backgroundColor: '#FFF', borderRadius: '8px', padding: '10px', fontSize: '12px', border: isSupport ? '1.5px solid #2563EB' : undefined }}>
                      {isSupport ? (
                        <div>🆘 <strong>HR điều bạn làm thay tại {s.support_branch_id || ''}</strong> — {supShiftLabel(s.support_shift_code)} ngày {String(s.support_date || '').slice(0, 10)}</div>
                      ) : (
                        <div><strong>{reqName}</strong> muốn tráo đổi ca với bạn</div>
                      )}
                      <div style={{ color: 'var(--text-muted)', marginTop: '2px' }}>Lý do: {s.reason || '—'}</div>
                      {isSupport && (
                        <div style={{ color: '#1D4ED8', fontWeight: 700, marginTop: '2px' }}>Đồng ý là ca chuyển sang bạn ngay — từ chối thì ca ở nguyên với chủ cũ.</div>
                      )}
                      <div style={{ display: 'flex', gap: '8px', marginTop: '8px' }}>
                        <button className="btn-primary" style={{ flex: 1, padding: '9px' }} disabled={actionBusy === 'respond'} onClick={() => handleRespondSwap(s.swap_id, true)}>✓ Đồng ý</button>
                        <button className="btn-secondary" style={{ flex: 1, padding: '9px', color: '#DC2626' }} disabled={actionBusy === 'respond'} onClick={() => handleRespondSwap(s.swap_id, false)}>✕ Từ chối</button>
                      </div>
                    </div>
                    );
                  })}
                </div>
              </div>
            )}
            {/* CA HR ĐIỀU PHỐI CẦN NGƯỜI LÀM THAY — mở cho cả chi nhánh */}
            {mySwaps.some((s: any) => (s.swap_kind || 'EMPLOYEE_SWAP') === 'HR_DISPATCH' && s.status === 'PENDING_PARTNER' && !s.target_employee_id && !hiddenDispatchIds.includes(s.swap_id)) && (
              <div className="card" style={{ border: '2px solid #2563EB', backgroundColor: '#EFF6FF' }}>
                <h3 style={{ fontSize: '14px', fontWeight: 800, color: '#1E40AF' }}>🚀 Ca cần người làm thay</h3>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '10px' }}>
                  {mySwaps.filter((s: any) => (s.swap_kind || 'EMPLOYEE_SWAP') === 'HR_DISPATCH' && s.status === 'PENDING_PARTNER' && !s.target_employee_id && !hiddenDispatchIds.includes(s.swap_id)).map((s: any) => (
                    <div key={s.swap_id} style={{ backgroundColor: '#FFF', borderRadius: '8px', padding: '10px', fontSize: '12px' }}>
                      <div><strong>{s.shift?.date || ''} • {s.shift?.shift_code || ''}</strong> — {s.reason || 'Cần người làm thay'}</div>
                      <div style={{ color: '#059669', fontWeight: 700, marginTop: '2px' }}>Nhận ca hưởng lương theo ca (HR điều phối)</div>
                      <button className="btn-primary" style={{ width: '100%', marginTop: '8px', padding: '9px', backgroundColor: '#2563EB' }} disabled={actionBusy === 'respond'} onClick={() => handleRespondSwap(s.swap_id, true)}>Nhận ca này</button>
                      <button className="btn-secondary" style={{ width: '100%', marginTop: '6px', padding: '7px', fontSize: '12px' }} onClick={() => setHiddenDispatchIds(prev => prev.includes(s.swap_id) ? prev : [...prev, s.swap_id])}>Ẩn (không nhận)</button>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {/* PHIẾU TÔI ĐÃ GỬI — theo dõi trạng thái */}
            {mySwaps.some((s: any) => s.requester_id === employee?.employee_id) && (
              <div className="card">
                <h3 style={{ fontSize: '13px', fontWeight: 800 }}>Phiếu tôi đã gửi ({mySwaps.filter((s: any) => s.requester_id === employee?.employee_id).length})</h3>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '8px', fontSize: '12px' }}>
                  {mySwaps.filter((s: any) => s.requester_id === employee?.employee_id).map((s: any) => {
                    const tgtName = s.target_name || (branchColleagues || []).find((c: any) => c.employee_id === s.target_employee_id)?.full_name || s.target_employee_id;
                    return (
                    <div key={s.swap_id} style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px solid var(--border)' }}>
                      <span>→ {tgtName}: {s.reason || ''}</span>
                      <strong style={{ color: s.status === 'APPROVED' ? '#059669' : s.status === 'REJECTED' ? '#DC2626' : '#B45309' }}>
                        {s.status === 'APPROVED' ? 'Đã duyệt' : s.status === 'REJECTED' ? 'Từ chối' : s.status === 'PARTNER_ACCEPTED' ? 'Chờ Store duyệt' : s.status === 'CANCELLED' ? 'Đã hủy' : 'Chờ NV B'}
                      </strong>
                    </div>
                    );
                  })}
                </div>
              </div>
            )}
            <div className="card">
              <h3 style={{ fontSize: '16px', fontWeight: 800, marginBottom: '6px' }}>
                6. Đổi Ca Làm Việc (Nhân Viên Chính Thức)
              </h3>
              <p style={{ fontSize: '12px', color: 'var(--text-muted)', marginBottom: '14px' }}>
                Hỗ trợ 02 hình thức đổi ca chuẩn quy định của Ụm Bò Milk:
              </p>

              {/* Ca HR đã xếp nhưng còn NHÁP vẫn đổi được — báo rõ để NV không
                  tưởng "mất lịch" như trước. Ca chuyển cho người nhận được
                  phát hành ngay khi đồng nghiệp xác nhận (server xử lý). */}
              {(() => {
                const drafts = swapReadyShifts(getAllEmployeeShifts()).filter((s: any) => isDraftShift(s)).length;
                if (drafts === 0) return null;
                return (
                  <div style={{ backgroundColor: '#FFFBEB', border: '1px solid #FDE68A', borderRadius: '8px', padding: '8px 12px', fontSize: '12px', color: '#92400E', fontWeight: 600, marginBottom: '12px', lineHeight: 1.5 }}>
                    ℹ️ {drafts} ca sắp tới đang <strong>chờ HR phát hành (nháp)</strong> — vẫn chọn đổi / nhờ làm thay được. Ca chuyển sang người nhận sẽ được phát hành ngay để tính công.
                  </div>
                );
              })()}

              {/* 2 FORMS SWITCHER BUTTONS */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', marginBottom: '16px' }}>
                <button
                  type="button"
                  onClick={() => setSwapFormType(1)}
                  style={{
                    padding: '10px 8px',
                    borderRadius: 'var(--radius-sm)',
                    fontSize: '12px',
                    fontWeight: 700,
                    textAlign: 'center',
                    border: swapFormType === 1 ? '2px solid var(--brand)' : '1px solid var(--border)',
                    backgroundColor: swapFormType === 1 ? 'var(--brand-soft)' : '#FAFAFA',
                    color: swapFormType === 1 ? 'var(--brand)' : 'var(--text)',
                  }}
                >
                  🔄 Hình thức 1:<br /><strong>Tráo đổi ca (A ⇄ B)</strong>
                </button>

                <button
                  type="button"
                  onClick={() => setSwapFormType(2)}
                  style={{
                    padding: '10px 8px',
                    borderRadius: 'var(--radius-sm)',
                    fontSize: '12px',
                    fontWeight: 700,
                    textAlign: 'center',
                    border: swapFormType === 2 ? '2px solid #2563EB' : '1px solid var(--border)',
                    backgroundColor: swapFormType === 2 ? '#EFF6FF' : '#FAFAFA',
                    color: swapFormType === 2 ? '#2563EB' : 'var(--text)',
                  }}
                >
                  🤝 Hình thức 2:<br /><strong>Nhờ làm thay / Nhường ca</strong>
                </button>
              </div>

              {/* HÌNH THỨC 1: TRÁO ĐỔI CA (A <-> B) */}
              {swapFormType === 1 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                  <div style={{ backgroundColor: '#FDF2F8', padding: '10px 12px', borderRadius: '8px', fontSize: '12px', color: '#9D174D', lineHeight: 1.5 }}>
                    📌 <strong>Đặc điểm:</strong> Tráo đổi 1 ca của bạn lấy 1 ca của đồng nghiệp cùng chi nhánh ({employee?.default_branch_id || 'CN130'}).
                    <br />• Áp dụng cho các ca làm việc <strong>từ hôm nay ({vnTodayStr()}) trở đi</strong> trên lịch làm việc của bạn (đồng bộ 100% với Lịch làm việc tuần).
                    <br />• Các ca trong quá khứ đã kết thúc không thể đem đổi.
                  </div>

                  <div>
                    <label style={{ fontSize: '12px', fontWeight: 700, display: 'block', marginBottom: '4px' }}>Ca làm của bạn (Nhân viên A):</label>
                    <select
                      value={swapData.myShift}
                      onChange={(e) => setSwapData({ ...swapData, myShift: e.target.value })}
                      style={{ width: '100%' }}
                    >
                      <option value="">-- Chọn ca làm của bạn (từ hôm nay trở đi) --</option>
                      {(() => {
                        const ready = swapReadyShifts(getAllEmployeeShifts());
                        if (ready.length === 0 && swapShiftsLoading) {
                          return <option value="">⏳ Đang tải lịch làm việc của bạn...</option>;
                        }
                        if (ready.length > 0) {
                          return ready.map((s: any, idx: number) => (
                            <option key={s.assignment_id || idx} value={s.assignment_id}>
                              {swapShiftLabel(s)}
                            </option>
                          ));
                        }
                        return <option value="">{swapEmptyMsg()}</option>;
                      })()}
                    </select>
                  </div>

                  <div>
                    <label style={{ fontSize: '12px', fontWeight: 700, display: 'block', marginBottom: '4px' }}>Đồng nghiệp cùng chi nhánh (Nhân viên B):</label>
                    <select
                      value={swapData.targetEmployeeId}
                      onChange={(e) => handleSelectSwapTarget(e.target.value)}
                      style={{ width: '100%' }}
                    >
                      <option value="">-- Chọn đồng nghiệp --</option>
                      {branchColleagues.length === 0 ? (
                        <option value="">Chưa tải được danh sách (kiểm tra mạng)</option>
                      ) : (
                        branchColleagues
                          .filter((col: any) => col.employee_id !== employee?.employee_id)
                          .map((col: any) => (
                          <option key={col.employee_id} value={col.employee_id}>
                            {col.full_name} ({col.employee_code || col.employee_id})
                          </option>
                        ))
                      )}
                    </select>
                  </div>

                  <div>
                    <label style={{ fontSize: '12px', fontWeight: 700, display: 'block', marginBottom: '4px' }}>Ca muốn tráo đổi từ đồng nghiệp B (ca thật):</label>
                    <select
                      value={swapData.targetShift}
                      onChange={(e) => setSwapData({ ...swapData, targetShift: e.target.value })}
                      style={{ width: '100%' }}
                    >
                      <option value="">-- Chọn ca thật của B (từ hôm nay trở đi) --</option>
                      {targetShiftsLoading && (
                        <option value="">⏳ Đang tải lịch của B...</option>
                      )}
                      {!targetShiftsLoading && swapData.targetEmployeeId && swapReadyShifts(targetShifts).length === 0 && (
                        <option value="">B chưa có ca nào từ hôm nay trở đi — báo HR xếp lịch cho B</option>
                      )}
                      {swapReadyShifts(targetShifts).map((s: any, idx: number) => (
                        <option key={s.assignment_id || idx} value={s.assignment_id}>
                          {swapShiftLabel(s)}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label style={{ fontSize: '12px', fontWeight: 700, display: 'block', marginBottom: '4px' }}>Lý do tráo đổi:</label>
                    <input
                      type="text"
                      placeholder="Lý do tráo đổi ca..."
                      value={swapData.reason}
                      onChange={(e) => setSwapData({ ...swapData, reason: e.target.value })}
                      style={{ width: '100%' }}
                    />
                  </div>

                  <button
                    className="btn-primary"
                    disabled={actionBusy === 'swap'}
                    onClick={handleSubmitSwap}
                    style={{ opacity: actionBusy === 'swap' ? 0.6 : 1 }}
                  >
                    {actionBusy === 'swap' ? '⏳ ĐANG GỬI ĐƠN THẬT...' : 'Gửi Yêu Cầu Tráo Đổi Ca (A ⇄ B)'}
                  </button>
                </div>
              )}

              {/* HÌNH THỨC 2: NHỜ LÀM THAY / NHƯỜNG CA */}
              {swapFormType === 2 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                  <div style={{ backgroundColor: '#EFF6FF', padding: '10px 12px', borderRadius: '8px', fontSize: '12px', color: '#1E40AF', lineHeight: 1.5 }}>
                    📌 <strong>Đặc điểm:</strong> Nhờ đồng nghiệp B nhận làm thay ca cho bạn (đồng nghiệp B sẽ làm 2 ca trong ngày đó).
                    <br />• Áp dụng cho các ca làm việc <strong>từ hôm nay ({vnTodayStr()}) trở đi</strong> trên lịch làm việc của bạn (đồng bộ 100% với Lịch làm việc tuần).
                    <br />• Các ca trong quá khứ đã kết thúc không thể nhờ làm thay.
                  </div>

                  <div>
                    <label style={{ fontSize: '12px', fontWeight: 700, display: 'block', marginBottom: '4px' }}>Ca của bạn cần nhờ người làm thay:</label>
                    <select
                      value={swapData.myShift}
                      onChange={(e) => setSwapData({ ...swapData, myShift: e.target.value })}
                      style={{ width: '100%' }}
                    >
                      <option value="">-- Chọn ca của bạn (từ hôm nay trở đi) --</option>
                      {(() => {
                        const ready = swapReadyShifts(getAllEmployeeShifts());
                        if (ready.length === 0 && swapShiftsLoading) {
                          return <option value="">⏳ Đang tải lịch làm việc của bạn...</option>;
                        }
                        if (ready.length > 0) {
                          return ready.map((s: any, idx: number) => (
                            <option key={s.assignment_id || idx} value={s.assignment_id}>
                              {swapShiftLabel(s)}
                            </option>
                          ));
                        }
                        return <option value="">{swapEmptyMsg()}</option>;
                      })()}
                    </select>
                  </div>

                  <div>
                    <label style={{ fontSize: '12px', fontWeight: 700, display: 'block', marginBottom: '4px' }}>Đồng nghiệp B đồng ý nhận làm thay (Sẽ làm 2 ca/ngày):</label>
                    <select
                      value={swapData.targetEmployeeId}
                      onChange={(e) => setSwapData({ ...swapData, targetEmployeeId: e.target.value })}
                      style={{ width: '100%' }}
                    >
                      <option value="">-- Chọn đồng nghiệp nhận làm thay --</option>
                      {branchColleagues.length === 0 ? (
                        <option value="">Chưa tải được danh sách đồng nghiệp</option>
                      ) : (
                        branchColleagues
                          .filter((col: any) => col.employee_id !== employee?.employee_id)
                          .map((col: any) => (
                          <option key={col.employee_id} value={col.employee_id}>
                            {col.full_name} ({col.employee_code || col.employee_id})
                          </option>
                        ))
                      )}
                    </select>
                  </div>

                  <div>
                    <label style={{ fontSize: '12px', fontWeight: 700, display: 'block', marginBottom: '4px' }}>Lý do nhờ làm thay:</label>
                    <input
                      type="text"
                      placeholder="Bận việc thi học kỳ / gia đình..."
                      value={swapData.reason}
                      onChange={(e) => setSwapData({ ...swapData, reason: e.target.value })}
                      style={{ width: '100%' }}
                    />
                  </div>

                  <button
                    className="btn-primary"
                    style={{ backgroundColor: '#2563EB' }}
                    disabled={actionBusy === 'swap'}
                    onClick={async () => {
                      // Chặn bấm đúp / double-tap (guard đồng bộ, disabled async không kịp).
                      if (swapBusyRef.current || actionBusy === 'swap') return;
                      if (!swapData.myShift) {
                        showToast('⚠️ Vui lòng chọn ca của bạn cần nhờ làm thay!');
                        return;
                      }
                      if (!swapData.targetEmployeeId) {
                        showToast('⚠️ Vui lòng chọn đồng nghiệp nhận làm thay!');
                        return;
                      }
                      if (!swapData.reason.trim()) {
                        showToast('⚠️ Vui lòng nhập lý do nhờ làm thay!');
                        return;
                      }
                      {
                        const mySh = getAllEmployeeShifts().find((s: any) => s.assignment_id === swapData.myShift);
                        if (mySh && !isSwapReadyShift(mySh)) {
                          showToast(swapNotReadyMsg('Ca của bạn'));
                          return;
                        }
                      }
                      setActionBusy('swap');
                      swapBusyRef.current = true;
                      try {
                        const res = await apiRequest('/swap-requests', {
                          method: 'POST',
                          body: JSON.stringify({
                            requesterAssignmentId: swapData.myShift,
                            targetEmployeeId: swapData.targetEmployeeId,
                            targetAssignmentId: '',
                            reason: swapData.reason,
                          }),
                        });
                        const sid = res?.result?.swap_id || res?.swap_id || '';
                        showToast(sid ? `✓ Đã gửi yêu cầu nhờ làm thay! Mã đơn: ${sid}. B đồng ý là ca chuyển ngay.` : '✓ Đã gửi yêu cầu nhờ làm thay! Mở danh sách phiếu để kiểm tra trạng thái.');
                        setSwapData({ myShift: '', targetEmployeeId: '', targetEmployeeName: '', targetShift: '', reason: '' });
                        setTargetShifts([]);
                        void loadEmployeeData(employee?.employee_id, true);
                        void fetchMySwaps().catch(() => null);
                      } catch (err: any) {
                        showToast(err.message || 'Lỗi khi gửi yêu cầu!');
                      } finally {
                        swapBusyRef.current = false;
                        setActionBusy(null);
                      }
                    }}
                  >
                    {actionBusy === 'swap' ? '⏳ ĐANG GỬI...' : 'Gửi Yêu Cầu Nhờ Làm Thay Ca'}
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {/* ========================================================= */}
        {/* TAB 7: BỔ SUNG CÔNG (THỬ VIỆC) / NGHỈ KHẨN & BỔ SUNG CÔNG (CHÍNH THỨC) */}
        {/* ========================================================= */}
        {activeTab === 'rereg' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            {/* Giới thiệu đợt + cửa sổ ngày (server định: mặc định 01/10 → 24/10) */}
            <div className="card">
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <h3 style={{ fontSize: '15px', fontWeight: 800, margin: 0 }}>8. Cập Nhật Ca Làm</h3>
                <span style={{
                  fontSize: '10px', fontWeight: 800, padding: '2px 8px', borderRadius: 'var(--radius-full)',
                  backgroundColor: '#FDE68A', color: '#92400E', letterSpacing: '0.5px',
                }}>BETA</span>
              </div>
              <p style={{ fontSize: '12px', color: 'var(--text-2)', margin: '10px 0 0', lineHeight: 1.55 }}>
                Tự khai lại ca làm của mình: chọn <b>ngày</b> → chọn <b>ca làm hiện tại</b> → bấm
                "Thêm Vào Phiếu", cứ tiếp tục cho đủ, rồi bấm <b>Gửi Phiếu</b>. Bot sẽ tự cập nhật
                lịch đúng như phiếu ngay: ca <b>đã qua</b> được chấm <b>HOÀN THÀNH</b> + tiền ca cộng
                tự động trong kỳ lương, ca <b>chưa tới</b> để chờ điểm danh như bình thường. Mỗi dòng
                phiếu ghi đồng bộ cả Google Sheets.
              </p>
              {reRegStatus && (() => {
                // ĐẾM NGƯỢC phiếu đến mốc đóng (23:59:59 +07:00 ngày kết thúc đợt)
                const endMs = new Date(String(reRegStatus.endsAt || '')).getTime();
                const remaining = Number.isFinite(endMs) ? endMs - reRegNow : NaN;
                const closed = Number.isFinite(remaining) && remaining <= 0;
                const pad = (n: number) => String(n).padStart(2, '0');
                const dLeft = Number.isFinite(remaining) ? Math.floor(remaining / 86_400_000) : 0;
                const hLeft = Number.isFinite(remaining) ? Math.floor((remaining % 86_400_000) / 3_600_000) : 0;
                const mLeft = Number.isFinite(remaining) ? Math.floor((remaining % 3_600_000) / 60_000) : 0;
                const sLeft = Number.isFinite(remaining) ? Math.floor((remaining % 60_000) / 1000) : 0;
                return (
                  <div style={{ marginTop: '10px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    <div style={{
                      padding: '10px 12px', borderRadius: 'var(--radius-sm)', fontSize: '13px', fontWeight: 800,
                      border: closed ? '1px solid #FECACA' : '1px solid #FDE68A',
                      backgroundColor: closed ? '#FEF2F2' : '#FFFBEB',
                      color: closed ? '#DC2626' : '#92400E',
                      display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap',
                    }}>
                      {closed ? '🔒 Phiếu đã ĐÓNG — hết thời gian khai' : (
                        <>
                          <span>⏳ Phiếu đóng sau:</span>
                          <span style={{ fontVariantNumeric: 'tabular-nums', fontSize: '15px' }}>
                            {dLeft > 0 ? `${dLeft} ngày ` : ''}{pad(hLeft)}:{pad(mLeft)}:{pad(sLeft)}
                          </span>
                        </>
                      )}
                    </div>
                    <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center', fontSize: '12px' }}>
                      <span className="badge badge-brand">Đợt từ {reRegStatus.from} đến {reRegStatus.to}</span>
                      <span style={{ color: 'var(--text-2)' }}>Ca của bạn trong đợt: {reRegExisting.length}</span>
                      <button className="btn-secondary" style={{ fontSize: '11px', padding: '3px 10px' }} onClick={() => loadReReg()}>↻ Tải lại</button>
                    </div>
                  </div>
                );
              })()}
            </div>

            {/* Admin ĐÓNG phiếu → khóa toàn bộ phần khai, chỉ hiện báo chờ mở */}
            {reRegStatus && !reRegStatus.enabled ? (
              <div className="card" style={{ textAlign: 'center', padding: '26px 16px' }}>
                <div style={{ fontSize: '34px', marginBottom: '8px' }}>🔒</div>
                <div style={{ fontSize: '14px', fontWeight: 800 }}>Phiếu Cập Nhật Ca đang ĐÓNG</div>
                <p style={{ fontSize: '12px', color: 'var(--text-2)', margin: '8px 0 0', lineHeight: 1.55 }}>
                  Quản trị viên chưa mở phiếu khai lại công (hoặc đợt trước đã kết thúc).
                  Khi được mở, tab này sẽ hiện ra kèm thời gian đếm ngược — bạn không cần làm gì cả.
                </p>
              </div>
            ) : (<>
            {/* Ca hiện có trong đợt (nền realtime từ /me/schedule) */}
            {reRegExisting.length > 0 && (
              <div className="card">
                <h3 style={{ fontSize: '13px', fontWeight: 800, margin: '0 0 8px' }}>📅 Lịch hiện có của bạn trong đợt</h3>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                  {(() => {
                    const grouped = new Map<string, string[]>();
                    for (const e of reRegExisting) {
                      if (!grouped.has(e.date)) grouped.set(e.date, []);
                      grouped.get(e.date)!.push(e.code);
                    }
                    return Array.from(grouped.entries())
                      .sort((a, b) => a[0].localeCompare(b[0]))
                      .map(([d, codes]) => (
                        <span key={d} style={{
                          fontSize: '11px', fontWeight: 700, padding: '4px 10px', borderRadius: 'var(--radius-full)',
                          backgroundColor: '#F5F5F4', border: '1px solid var(--border)',
                        }}>{reRegDayName(d)} {d.slice(8, 10)}/{d.slice(5, 7)}: {codes.sort().map(reRegCodeLabel).join(' + ')}</span>
                      ));
                  })()}
                </div>
              </div>
            )}

            {/* Ngày + ca → thêm vào phiếu */}
            <div className="card">
              <h3 style={{ fontSize: '13px', fontWeight: 800, margin: '0 0 10px' }}>1. Chọn ngày + ca</h3>
              <label style={{ fontSize: '11px', fontWeight: 700, color: 'var(--text-2)' }}>NGÀY LÀM</label>
              <input
                type="date"
                value={reRegDate}
                min={reRegStatus?.from || ''}
                max={reRegStatus?.to || ''}
                onChange={(e) => setReRegDate(e.target.value)}
                style={{ width: '100%', marginTop: '4px', padding: '10px 12px', fontSize: '14px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)', backgroundColor: '#fff' }}
              />
              <div style={{ display: 'flex', gap: '6px', marginTop: '10px', flexWrap: 'wrap' }}>
                {empShiftCodes.map((c) => {
                  const on = reRegCodes.includes(c);
                  return (
                    <button
                      key={c}
                      onClick={() => setReRegCodes((prev) => (prev.includes(c) ? prev.filter((x) => x !== c) : [...prev, c]))}
                      style={{
                        fontSize: '12px', fontWeight: 700, padding: '8px 12px', borderRadius: 'var(--radius-full)', cursor: 'pointer',
                        border: on ? '1.5px solid var(--brand)' : '1px solid var(--border)',
                        backgroundColor: on ? 'var(--brand-soft)' : '#FAFAFA', color: on ? 'var(--brand)' : 'var(--text)',
                      }}
                    >{on ? '✓ ' : ''}{reRegCodeLabel(c)}</button>
                  );
                })}
              </div>
              {reRegDate && reRegExisting.some((e) => e.date === reRegDate) && (
                <div style={{ marginTop: '8px', fontSize: '11px', fontWeight: 700, color: '#B45309', backgroundColor: '#FEF3C7', border: '1px solid #FDE68A', borderRadius: 'var(--radius-sm)', padding: '6px 10px' }}>
                  ⚠ Ngày này bạn đã có ca: {reRegExisting.filter((e) => e.date === reRegDate).map((e) => e.code).join(' + ')} — thêm ca khác được (tối đa 2 ca/ngày), khai đúng ca hiện tại thì hệ thống giữ nguyên.
                </div>
              )}
              <button className="btn-primary" style={{ width: '100%', marginTop: '12px', padding: '10px' }} onClick={addReRegEntry}>＋ Thêm Vào Phiếu</button>
            </div>

            {/* Phiếu đang soạn + nút gửi */}
            <div className="card">
              <h3 style={{ fontSize: '13px', fontWeight: 800, margin: '0 0 10px' }}>2. Phiếu của bạn ({reRegEntries.length} ca)</h3>
              {reRegEntries.length === 0 ? (
                <p style={{ fontSize: '12px', color: 'var(--text-2)', margin: 0 }}>Chưa có ca nào — chọn ngày + ca ở trên rồi bấm "Thêm Vào Phiếu".</p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  {[...reRegEntries]
                    .sort((a, b) => a.date.localeCompare(b.date))
                    .map((e) => {
                      // Mỗi cặp (ngày, ca) là duy nhất trong phiếu → tra chỉ số gốc
                      const idx = reRegEntries.findIndex((x) => x.date === e.date && x.code === e.code);
                      return (
                        <div key={`${e.date}_${e.code}`} style={{
                          display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px',
                          padding: '8px 12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)', backgroundColor: '#FAFAFA',
                        }}>
                          <span style={{ fontSize: '12px', fontWeight: 700 }}>
                            {reRegDayName(e.date)} {e.date.slice(8, 10)}/{e.date.slice(5, 7)} — {reRegCodeLabel(e.code)}
                          </span>
                          <button className="btn-secondary" style={{ fontSize: '11px', padding: '4px 10px', color: '#DC2626' }} onClick={() => removeReRegEntry(idx)}>✕ Bỏ</button>
                        </div>
                      );
                    })}
                </div>
              )}
              <button
                className={`btn-primary${reRegBusy ? ' fx-loading' : ''}`}
                disabled={reRegBusy || reRegEntries.length === 0}
                style={{ width: '100%', marginTop: '12px', padding: '12px', fontSize: '14px' }}
                onClick={submitReReg}
              >📨 Gửi Phiếu</button>
              {reRegEntries.length > 0 && (
                <p style={{ fontSize: '11px', color: 'var(--text-2)', margin: '8px 0 0' }}>
                  Gửi xong bot tự làm ngay — ca đã qua chấm hoàn thành + cộng tiền ca, ca chưa tới chờ điểm danh. Phiếu ghi cả Google Sheets.
                </p>
              )}
            </div>
            </>)}

            {/* Kết quả lần gửi gần nhất */}
            {reRegReport && (
              <div className="card">
                <h3 style={{ fontSize: '13px', fontWeight: 800, margin: '0 0 8px' }}>📋 Kết quả phiếu {String(reRegReport.slipId || '').slice(0, 20)}</h3>
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '10px' }}>
                  <span className="badge badge-brand">＋{reRegReport.created} ca mới</span>
                  <span className="badge badge-brand">↻{reRegReport.updated} ca đổi</span>
                  <span className="badge badge-brand">= {reRegReport.kept} ca giữ</span>
                  {Number(reRegReport.completed) > 0 && <span className="badge badge-brand">✅ bot chấm {reRegReport.completed} ca đã qua</span>}
                  {Number(reRegReport.pending) > 0 && <span style={{ fontSize: '11px', fontWeight: 700, color: 'var(--text-2)' }}>⏳ {reRegReport.pending} ca chờ điểm danh</span>}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  {(reRegReport.entries || []).map((en: any) =>
                    (en.lines || []).map((l: any, li: number) => (
                      <div key={`${en.date}_${li}`} style={{
                        fontSize: '11.5px', padding: '6px 10px', borderRadius: 'var(--radius-sm)',
                        backgroundColor: l.outcome === 'ERROR' ? '#FEF2F2' : '#F0FDF4',
                        border: `1px solid ${l.outcome === 'ERROR' ? '#FECACA' : '#BBF7D0'}`,
                      }}>
                        <b>{reRegDayName(en.date)} {en.date.slice(8, 10)}/{en.date.slice(5, 7)} {l.code}</b>
                        {' — '}{l.outcome === 'ERROR' ? '❌ ' : l.attendance === 'COMPLETED' ? '✅ ' : '⏳ '}
                        {l.outcome}{l.message ? `: ${l.message}` : ''}
                      </div>
                    ))
                  )}
                </div>
                {Number(reRegReport.notified) > 0 && (
                  <p style={{ fontSize: '11px', color: 'var(--text-2)', margin: '8px 0 0' }}>🔔 Lịch + thông báo realtime đã cập nhật cho bạn và quản lý.</p>
                )}
              </div>
            )}
          </div>
        )}

        {isOffice && activeTab === 'adjustment' && (
          <OfficeAdjustmentView employee={employee} showToast={showToast} refreshKey={schedRefresh} />
        )}
        {!isOffice && (activeTab === 'adjustment' || activeTab === 'emergency_adjust') && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <div className="card">
              <h3 style={{ fontSize: '15px', fontWeight: 800, marginBottom: '6px' }}>
                {isProbation ? '7. Giải Trình & Bổ Sung Công' : '7. Bổ Sung Công'}
              </h3>
              <p style={{ fontSize: '12px', color: 'var(--text-muted)', marginBottom: '14px' }}>
                Gửi giải trình khi quên check-in/out (đồng bộ trực tiếp sang HR Tab 10 và Google Sheets); phiếu quên check-in/out không giới hạn số lượt. <strong>Bắt buộc đính kèm ảnh bằng chứng</strong> — không có ảnh thì phiếu không gửi được. Hệ thống tự loại phiếu có <strong>nội dung tương tự</strong> hoặc <strong>hình ảnh giống</strong> phiếu đã gửi để tránh trùng phiếu. Riêng phiếu <strong>bù công cả ngày</strong> {isProbationEmployee ? 'miễn phí điểm cho nhân viên thử việc' : 'tốn 5 điểm'} và bị giới hạn <strong>1 phiếu/tuần, tối đa 4 phiếu/tháng</strong> (tuần không dùng cộng dồn trong tháng, qua tháng mới không cộng dồn). Phiếu gửi HR quá <strong>72 giờ</strong> kể từ lúc nhận phiếu chưa duyệt thì hệ thống <strong>tự động hủy</strong> (giữ phiếu để đối soát, tự xóa sau 7 ngày nữa).
              </p>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <div>
                  <label style={{ fontSize: '12px', fontWeight: 700, display: 'block', marginBottom: '4px' }}>Ngày sự cố:</label>
                  <input
                    type="date"
                    value={adjustmentData.date}
                    onChange={(e) => { setAdjustmentData({ ...adjustmentData, date: e.target.value }); setAdjustShiftId(''); }}
                    style={{ width: '100%' }}
                  />
                </div>

                {(() => {
                  const dayShifts = (adjDayShifts || []).filter((s: any) => toISODate(s.date) === adjustmentData.date);
                  if (adjDayLoading) {
                    return <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>⏳ Đang tải ca ngày {adjustmentData.date}...</div>;
                  }
                  if (dayShifts.length === 0) {
                    return (
                      <div style={{ fontSize: '12px', color: '#92400E', backgroundColor: '#FFFBEB', border: '1px solid #FDE68A', borderRadius: '8px', padding: '8px 12px' }}>
                        ⚠️ Ngày {adjustmentData.date} chưa có ca nào được xếp — kiểm tra lại ngày hoặc liên hệ HR. Hệ thống chặn gửi để khỏi duyệt nhầm ngày khác.
                      </div>
                    );
                  }
                  if (dayShifts.length <= 1) return null;
                  return (
                    <div>
                      <label style={{ fontSize: '12px', fontWeight: 700, display: 'block', marginBottom: '4px' }}>
                        Ca cần bổ sung (ngày này có {dayShifts.length} ca — chọn đúng ca thì duyệt mới cập nhật đúng):
                      </label>
                      <select
                        value={adjustShiftId || dayShifts[0]?.assignment_id || ''}
                        onChange={(e) => setAdjustShiftId(e.target.value)}
                        style={{ width: '100%', padding: '9px', borderRadius: '6px', border: '1.5px solid var(--brand)', fontSize: '13px', fontWeight: 700 }}
                      >
                        {dayShifts.map((s: any) => (
                          <option key={s.assignment_id} value={s.assignment_id}>
                            {s.shift_code} ({s.start_at ? new Date(s.start_at).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' }) : (shiftBounds(s.shift_code)[0] || '')} - {s.end_at ? new Date(s.end_at).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' }) : (shiftBounds(s.shift_code)[1] || '')})
                          </option>
                        ))}
                      </select>
                    </div>
                  );
                })()}

                <div style={{ fontSize: '12px', lineHeight: 1.6, backgroundColor: ticketWindowOpen ? '#F0FDF4' : '#FEF2F2', border: ticketWindowOpen ? '1px solid #86EFAC' : '1px solid #FECACA', borderRadius: '8px', padding: '8px 10px' }}>
                  <div>⭐ Điểm bù công của bạn: <strong>{myPointsBalance}</strong> <span style={{ color: 'var(--text-muted)' }}>(tích lũy {myPointsEarned} • đã dùng {myPointsSpent})</span></div>
                  <div style={{ color: 'var(--text-muted)' }}>
                    {isProbationEmployee
                      ? '🎓 Nhân viên thử việc: KHÔNG cần tích điểm — phiếu bù công ngày miễn phí điểm.'
                      : 'Đủ 1 ca (check-in + check-out) +2 điểm • 1 phiếu bù công ngày = 5 điểm.'}
                    {' '}Tạo phiếu 08:00–21:00 hằng ngày{ticketWindowOpen ? '' : ' — hiện ĐANG NGOÀI GIỜ, không gửi được phiếu'}.
                  </div>
                </div>

                {/* QUOTA BÙ CÔNG NGÀY: 1 phiếu/tuần, tối đa 4 phiếu/tháng.
                    Tuần không dùng cộng dồn trong tháng, qua tháng reset. */}
                <div style={{
                  fontSize: '12px', lineHeight: 1.6, borderRadius: '8px', padding: '8px 10px',
                  backgroundColor: ((!buCongQuota || Number(buCongQuota.availableNow) > 0) ? '#EFF6FF' : '#FEF2F2'),
                  border: ((!buCongQuota || Number(buCongQuota.availableNow) > 0) ? '1px solid #BFDBFE' : '1px solid #FECACA'),
                }}>
                  {(() => {
                    const total = Number(buCongQuota?.monthLimitTotal ?? 4);
                    const used = Number(buCongQuota?.monthUsed ?? 0);
                    // Chưa tải xong quota -> hiển thị tạm "còn 4" thay vì "còn 0" gây hiểu nhầm.
                    const avail = buCongQuota ? Number(buCongQuota.availableNow ?? 0) : total;
                    const weekUsed = Number(buCongQuota?.weekUsed ?? 0);
                    const monthRemaining = Number(buCongQuota?.monthRemaining ?? Math.max(0, total - used));
                    const fmt = (d?: string) => d ? `${d.slice(8, 10)}/${d.slice(5, 7)}` : '—';
                    return (
                      <>
                        <div style={{ fontWeight: 800 }}>
                          🎫 Phiếu bù công ngày tháng {String(buCongQuota?.month || vnMonthStr()).slice(5, 7)}/{String(buCongQuota?.month || vnMonthStr()).slice(0, 4)}:
                          {' '}gửi được ngay <span style={{ color: avail > 0 ? '#1D4ED8' : '#DC2626' }}>{avail}</span> phiếu
                        </div>
                        <div style={{ color: 'var(--text-muted)' }}>
                          Tháng: đã dùng <b>{used}/{total}</b> • còn <b>{monthRemaining}</b> phiếu.
                          {' '}Tuần {fmt(buCongQuota?.weekStart)}–{fmt(buCongQuota?.weekEnd)}: đã dùng <b>{weekUsed}/1</b>
                          {weekUsed >= 1 ? ' (hết lượt tuần này — chờ tuần sau)' : ' (còn 1 lượt tuần này)'}.
                        </div>
                        <div style={{ color: 'var(--text-muted)' }}>
                          Quy định: 1 phiếu/tuần, tối đa 4 phiếu/tháng. Tuần không dùng được cộng dồn trong tháng; qua tháng mới <b>không</b> cộng dồn.
                        </div>
                      </>
                    );
                  })()}
                </div>

                <div>
                  <label style={{ fontSize: '12px', fontWeight: 700, display: 'block', marginBottom: '4px' }}>Loại yêu cầu:</label>
                  <select
                    value={adjustmentData.type}
                    onChange={(e) => {
                      setAdjustmentData({ ...adjustmentData, type: e.target.value });
                      // Báo nghỉ khẩn đi luồng đơn nghỉ (không kèm ảnh) -> bỏ ảnh đã chọn nếu có.
                      if (e.target.value === 'NGHI_KHAN') setEvidencePhoto(null);
                    }}
                    style={{ width: '100%' }}
                  >
                    <option value="QUEN_CHECKIN">Quên Check-in khi vào ca → duyệt là ghi check-in ca đó</option>
                    <option value="QUEN_CHECKOUT">Quên Check-out khi hết ca → duyệt là ghi check-out ca đó</option>
                    <option value="BU_CONG_NGAY">Bù công cả ngày trong tháng ({isProbationEmployee ? 'miễn phí điểm' : 'tốn 5 điểm'}) → duyệt là ghi cả in + out</option>
                  </select>
                </div>

                <div>
                  <label style={{ fontSize: '12px', fontWeight: 700, display: 'block', marginBottom: '4px' }}>Chi tiết lý do & bằng chứng:</label>
                  <textarea
                    rows={2}
                    value={adjustmentData.reason}
                    onChange={(e) => setAdjustmentData({ ...adjustmentData, reason: e.target.value })}
                    style={{ width: '100%' }}
                  />
                </div>

                {adjustmentData.type !== 'NGHI_KHAN' && (
                  <div>
                    <label style={{ fontSize: '12px', fontWeight: 700, display: 'block', marginBottom: '4px' }}>
                      📷 Ảnh bằng chứng <span style={{ fontWeight: 800, color: '#DC2626' }}>(bắt buộc — không có ảnh không gửi được phiếu)</span>:
                    </label>
                    <input
                      ref={evidenceInputRef}
                      type="file"
                      accept="image/*"
                      style={{ display: 'none' }}
                      onChange={(e) => { handleEvidenceSelected(e.target.files?.[0]); e.target.value = ''; }}
                    />
                    {evidencePhoto ? (
                      <div style={{ display: 'flex', gap: '10px', alignItems: 'center', border: '1.5px solid #86EFAC', backgroundColor: '#F0FDF4', borderRadius: '8px', padding: '8px' }}>
                        <img src={evidencePhoto} alt="Ảnh bằng chứng" style={{ width: '72px', height: '72px', objectFit: 'cover', borderRadius: '8px', border: '1px solid var(--border)' }} />
                        <div style={{ flex: 1, fontSize: '12px', color: '#166534', fontWeight: 700 }}>✓ Đã đính kèm ảnh — sẽ gửi cùng phiếu.</div>
                        <button
                          className="btn-secondary"
                          style={{ fontSize: '11px', padding: '5px 10px', color: '#DC2626' }}
                          onClick={() => setEvidencePhoto(null)}
                        >
                          🗑 Xóa ảnh
                        </button>
                      </div>
                    ) : (
                      <button
                        className="btn-secondary"
                        style={{ width: '100%', padding: '12px', fontSize: '13px', fontWeight: 700, border: '2px dashed var(--brand)', backgroundColor: '#FDF2F8' }}
                        disabled={evidenceBusy}
                        onClick={() => evidenceInputRef.current?.click()}
                      >
                        {evidenceBusy ? '⏳ Đang xử lý ảnh...' : '🖼️ Chọn ảnh bằng chứng từ thư viện'}
                      </button>
                    )}
                  </div>
                )}

                <button
                  className="btn-primary"
                  disabled={actionBusy === 'adj-submit' || !ticketWindowOpen || (adjustmentData.type !== 'NGHI_KHAN' && !evidencePhoto)}
                  onClick={handleAdjustmentSubmit}
                  title={
                    !ticketWindowOpen
                      ? 'Ngoài khung giờ 08:00–21:00, không gửi được phiếu'
                      : (adjustmentData.type !== 'NGHI_KHAN' && !evidencePhoto ? 'Bắt buộc đính kèm ảnh bằng chứng mới gửi được phiếu' : undefined)
                  }
                  style={{ opacity: actionBusy === 'adj-submit' || !ticketWindowOpen || (adjustmentData.type !== 'NGHI_KHAN' && !evidencePhoto) ? 0.6 : 1 }}
                >
                  {actionBusy === 'adj-submit' ? '⏳ ĐANG GỬI...' : (adjustmentData.type === 'NGHI_KHAN' ? 'Gửi Báo Nghỉ Khẩn Cấp Đến HR' : 'Gửi Phiếu Bổ Sung Công')}
                </button>
              </div>
            </div>
                {/* PHIẾU CỦA TÔI — trạng thái realtime (quá 72 giờ chưa duyệt -> tự hủy) */}
            {myAdjustments.length > 0 && (
              <div className="card">
                <h3 style={{ fontSize: '14px', fontWeight: 800, marginBottom: '8px' }}>
                  Phiếu của tôi ({myAdjustments.length})
                </h3>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  {myAdjustments.map((a: any) => {
                    const auto = a.status === 'REJECTED' && /^Tự động (hủy|từ chối)/.test(String(a.review_note || ''));
                    return (
                      <div key={a.adjustment_id} style={{ border: '1px solid var(--border)', borderRadius: '8px', padding: '10px', fontSize: '12px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', alignItems: 'center' }}>
                          <strong style={{ flex: 1 }}>{a.reason || 'Bổ sung công'}</strong>
                          <span className="badge" style={{
                            backgroundColor: a.status === 'APPROVED' ? '#DCFCE7' : (auto ? '#F3F4F6' : '#FEE2E2'),
                            color: a.status === 'APPROVED' ? '#166534' : (auto ? '#6B7280' : '#991B1B'),
                            fontWeight: 800,
                          }}>
                            {a.status === 'APPROVED' ? 'Đã duyệt' : auto ? 'Tự động hủy (quá 72 giờ)' : a.status === 'REJECTED' ? 'Bị từ chối' : 'Chờ duyệt'}
                          </span>
                        </div>
                        {(a.has_photo ?? (a.evidence_drive_id && !String(a.evidence_drive_id).startsWith('DRV_'))) && (
                          <div style={{ marginTop: '6px' }}>
                            <MyAdjPhoto adjustmentId={a.adjustment_id} evidenceDriveId={a.evidence_drive_id} hasPhoto={a.has_photo} />
                          </div>
                        )}
                        {a.status === 'PENDING' && (
                          <button
                            className="btn-secondary"
                            style={{ marginTop: '6px', fontSize: '11px', padding: '5px 10px', color: '#DC2626' }}
                            disabled={actionBusy === `cancel-${a.adjustment_id}`}
                            onClick={async () => {
                              if (!window.confirm('Hủy phiếu này? Phiếu sẽ bị XÓA KHỎI hệ thống (không khôi phục).')) return;
                              if (actionBusy) return;
                              setActionBusy(`cancel-${a.adjustment_id}`);
                              try {
                                await apiRequest(`/attendance/adjustments/${a.adjustment_id}`, { method: 'DELETE' });
                                showToast('Đã hủy và xóa phiếu khỏi hệ thống!');
                                await fetchMyAdjustments();
                              } catch (e: any) {
                                showToast(e?.message || 'Lỗi khi hủy phiếu!');
                              } finally {
                                setActionBusy(null);
                              }
                            }}
                          >
                            {actionBusy === `cancel-${a.adjustment_id}` ? '⏳ Đang hủy...' : '🗑 Hủy phiếu (xóa khỏi hệ thống)'}
                          </button>
                        )}
                        {a.status === 'APPROVED' && (
                          <div style={{ marginTop: '4px', color: '#047857' }}>✓ Lịch, chấm công và lương đã cập nhật theo phiếu.</div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {/* ========================================================= */}
        {/* TAB 8: THI TEST / TEST ĐÀO TẠO */}
        {/* ========================================================= */}
        {(activeTab === 'test_exam' || activeTab === 'test_training') && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <div className="card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                <h3 style={{ fontSize: '15px', fontWeight: 800 }}>
                  {isProbation ? '8. Bài Thi TEST Đầu Ra Thử Việc' : '8. TEST Nâng Bậc & Đào Tạo Định Kỳ'}
                </h3>
                <button className="btn-secondary" style={{ fontSize: '11px', padding: '4px 10px' }} disabled={actionBusy === 'tests'} onClick={() => { if (actionBusy) return; setActionBusy('tests'); fetchMyTests().finally(() => setActionBusy(null)); }}>{actionBusy === 'tests' ? '⏳...' : 'Tải lại'}</button>
              </div>
              {myTests.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '24px 12px', color: 'var(--text-muted)' }}>
                  <Award size={32} style={{ margin: '0 auto 8px', opacity: 0.5 }} />
                  <div style={{ fontSize: '14px', fontWeight: 700, color: 'var(--text)' }}>Chưa có bài TEST nào được giao</div>
                  <div style={{ fontSize: '12px', marginTop: '4px' }}>Khi HR tạo bài và chọn đúng tên bạn, bài làm sẽ hiện ở đây.</div>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  {myTests.map((t: any) => {
                    const sub = t.submission;
                    const paper = t.paper;
                    const isActive = activeTestId === sub.submission_id;
                    const done = sub.status === 'SUBMITTED';
                    return (
                      <div key={sub.submission_id} style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: '12px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                          <strong style={{ fontSize: '14px' }}>{paper.title}</strong>
                          {done ? (
                            <span className="badge" style={{ backgroundColor: sub.passed ? '#DCFCE7' : '#FEE2E2', color: sub.passed ? '#166534' : '#991B1B', fontWeight: 800 }}>
                              {sub.score}/10 • {sub.passed ? 'Đạt' : 'Chưa đạt'}
                            </span>
                          ) : (
                            <span className="badge badge-brand">Chờ làm • {paper.questions?.length || 0} câu</span>
                          )}
                        </div>
                        {!!paper.description && <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginTop: '4px' }}>{paper.description}</div>}
                        {done ? (
                          <div style={{ fontSize: '12px', color: '#047857', marginTop: '6px' }}>
                            Đã nộp{sub.submitted_at ? ` lúc ${new Date(sub.submitted_at).toLocaleString('vi-VN')}` : ''}. HR đã nhận kết quả.
                          </div>
                        ) : !isActive ? (
                          <button
                            className="btn-primary"
                            style={{ width: '100%', marginTop: '10px' }}
                            onClick={() => {
                              setActiveTestId(sub.submission_id);
                              setTestAnswers(new Array(paper.questions?.length || 0).fill(-1));
                              setTestLeft(paper.time_limit_seconds || 480);
                            }}
                          >
                            Bắt đầu làm bài ({paper.time_limit_seconds || 480}s)
                          </button>
                        ) : (
                          <div style={{ marginTop: '10px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                            <div style={{ fontSize: '12px', fontWeight: 800, color: testLeft < 60 ? '#DC2626' : 'var(--text)' }}>
                              ⏱ Còn lại: {Math.floor(testLeft / 60)}:{String(testLeft % 60).padStart(2, '0')} (tự nộp khi hết giờ)
                            </div>
                            {(paper.questions || []).map((q: any, qi: number) => (
                              <div key={qi} style={{ backgroundColor: '#FAFAFA', padding: '10px', borderRadius: 'var(--radius-sm)', fontSize: '13px' }}>
                                <strong>Câu {qi + 1}:</strong> {q.content}
                                <div style={{ marginTop: '6px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                                  {(q.options || []).map((op: string, oi: number) => (
                                    <label key={oi}>
                                      <input
                                        type="radio"
                                        name={`t-${sub.submission_id}-${qi}`}
                                        checked={testAnswers[qi] === oi}
                                        onChange={() => { const a = [...testAnswers]; a[qi] = oi; setTestAnswers(a); }}
                                      /> {String.fromCharCode(65 + oi)}. {op}
                                    </label>
                                  ))}
                                </div>
                              </div>
                            ))}
                            <button
                              className="btn-primary"
                              disabled={testSubmitBusy}
                              onClick={async () => {
                                if (testAnswers.some(a => a < 0)) {
                                  if (!window.confirm('Còn câu chưa chọn đáp án. Vẫn nộp bài?')) return;
                                }
                                await submitActiveTest(false);
                              }}
                              style={{ opacity: testSubmitBusy ? 0.6 : 1 }}
                            >
                              {testSubmitBusy ? '⏳ ĐANG NỘP...' : 'Nộp bài'}
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ========================================================= */}
        {/* TAB 9: THÔNG BÁO & PHIẾU LƯƠNG */}
        {/* ========================================================= */}
        {activeTab === 'notifs_salary' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            {/* Notifications Section */}
            <div className="card">
              <h3 style={{ fontSize: '15px', fontWeight: 800, marginBottom: '10px' }}>
                9. Hộp Thư Thông Báo & Phiếu Lương Cá Nhân
              </h3>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {(Array.isArray(notifications) ? notifications : []).length === 0 ? (
                  <div style={{ padding: '16px', textAlign: 'center', backgroundColor: '#FAFAFA', borderRadius: 'var(--radius-sm)', border: '1px dashed var(--border)', color: 'var(--text-muted)', fontSize: '13px' }}>
                    Chưa có thông báo nào. Thông báo từ HR (lịch, lương, nhắc nhở) sẽ hiện ở đây theo thời gian thực.
                  </div>
                ) : (
                  (notifications as any[]).slice(0, 20).map((n: any, idx: number) => {
                    const goTab = String(n.target_path || '');
                    const canGo = ['/schedule', '/home', '/attendance', '/leave', '/test_exam', '/test_training', '/adjustment'].includes(goTab);
                    return (
                    <div
                      key={n.inbox_id || idx}
                      onClick={async () => {
                        if (n.inbox_id && !n.read_at) {
                          try {
                            await apiRequest(`/me/notifications/${n.inbox_id}/read`, { method: 'POST' });
                            setNotifications((prev: any[]) => (Array.isArray(prev) ? prev.map(x => x.inbox_id === n.inbox_id ? { ...x, read_at: new Date().toISOString() } : x) : prev));
                          } catch { /* offline: vẫn cho điều hướng */ }
                        }
                        if (goTab === '/test_exam' || goTab === '/test_training') handleTabClick(isProbation ? 'test_exam' : 'test_training');
                        else if (goTab === '/adjustment') handleTabClick(isOffice || isProbation ? 'adjustment' : 'emergency_adjust');
                        else if (canGo) {
                          // Thông báo phát hành lịch tuần → mở tab Lịch đúng tuần sau vừa publish.
                          if ((n as any)?.type === 'schedule.published') { schedWeekTouched.current = true; setSchedWeekSel('NEXT'); }
                          handleTabClick(goTab.slice(1));
                        }
                      }}
                      title={canGo ? 'Bấm để mở đúng mục liên quan' : undefined}
                      style={{ padding: '10px 12px', backgroundColor: n.read_at ? '#FAFAFA' : '#FFFBF9', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)', cursor: canGo ? 'pointer' : 'default' }}
                    >
                      <div style={{ fontWeight: 700, fontSize: '13px' }}>{n.title} {canGo && '→'}</div>
                      <div style={{ fontSize: '12px', color: 'var(--text)', marginTop: '2px' }}>{n.summary}</div>
                      <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '2px' }}>
                        {n.created_at ? new Date(n.created_at).toLocaleString('vi-VN') : ''}
                      </div>
                      {/* SaydiVoice: nghe BẤT KỲ thông báo nào — lần đầu server tự
                          tạo giọng đọc từ chính Tiêu đề + Nội dung của thông báo. */}
                      {(
                        <div style={{ marginTop: '8px' }}>
                          <button
                            type="button"
                            onClick={(e) => { e.stopPropagation(); void toggleAnnouncementAudio(n); }}
                            disabled={announcementAudioBusy === String(n.notification_id || n.inbox_id)}
                            style={{
                              display: 'inline-flex', alignItems: 'center', gap: '6px',
                              padding: '6px 12px', borderRadius: '999px',
                              border: '1px solid var(--brand)',
                              backgroundColor: announcementAudioId === String(n.notification_id || n.inbox_id) ? 'var(--brand)' : 'transparent',
                              color: announcementAudioId === String(n.notification_id || n.inbox_id) ? '#FFF' : 'var(--brand)',
                              fontSize: '12px', fontWeight: 700,
                              cursor: announcementAudioBusy === String(n.notification_id || n.inbox_id) ? 'wait' : 'pointer',
                              opacity: announcementAudioBusy === String(n.notification_id || n.inbox_id) ? 0.6 : 1,
                            }}
                          >
                            {announcementAudioBusy === String(n.notification_id || n.inbox_id)
                              ? 'Đang tải...'
                              : announcementAudioId === String(n.notification_id || n.inbox_id)
                                ? '■ Dừng phát'
                                : '▶ Nghe thông báo'}
                          </button>
                        </div>
                      )}
                      {/* Thông báo lịch kiểm tra đầu ra: cho bấm Meet NGAY trong thông báo
                          (trước đây chỉ có link ở Trang chủ nên NV không thấy).
                          Ưu tiên link gắn trong chính thông báo (server luôn dựng lại
                          thông báo từ lịch thật vì hộp thư reset 23h mỗi ngày). */}
                      {n.type === 'PROBATION_ASSESSMENT' && (probationAssessment?.meetUrl || probationAssessment?.meetDate || (n as any).meetUrl) && (() => {
                        const meetUrl = String((n as any).meetUrl || probationAssessment?.meetUrl || '').trim();
                        const meetDate = String((n as any).meetDate || probationAssessment?.meetDate || '');
                        const meetTime = String((n as any).meetTime || probationAssessment?.meetTime || '');
                        return (
                          <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', marginTop: '8px' }}>
                            {meetUrl ? (
                              <a
                                href={meetUrl}
                                target="_blank"
                                rel="noreferrer"
                                onClick={(e) => e.stopPropagation()}
                                style={{ backgroundColor: '#2563EB', color: '#FFF', borderRadius: '6px', padding: '7px 12px', fontSize: '12px', fontWeight: 800, textDecoration: 'none' }}
                              >
                                🎥 Vào Meet vấn đáp
                              </a>
                            ) : null}
                            {meetDate ? (
                              <span style={{ fontSize: '11px', fontWeight: 700, color: '#1E40AF' }}>
                                {meetTime} ngày {meetDate.split('-').reverse().join('/')}
                              </span>
                            ) : null}
                          </div>
                        );
                      })()}
                    </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* Payslip Section */}
            <div className="card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                <h4 style={{ fontSize: '14px', fontWeight: 800 }}>Phiếu Lương Bảo Mật</h4>
                <Lock size={16} color="var(--brand)" />
              </div>

              {!payslipUnlocked ? (
                <div style={{ textAlign: 'center', padding: '16px 0' }}>
                  <p style={{ fontSize: '12px', color: 'var(--text-muted)', marginBottom: '12px' }}>
                    Phiếu lương do Kế toán phát hành — chỉ hiển thị đúng phiếu của bạn, không có dữ liệu mẫu.
                  </p>
                  <button className="btn-primary" onClick={handleUnlockPayslip} disabled={actionBusy === 'payslip'}>
                    {actionBusy === 'payslip' ? '⏳ Đang tải...' : 'Xem Phiếu Lương Của Tôi'}
                  </button>
                </div>
              ) : payslips.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '16px 0', fontSize: '13px', color: 'var(--text-muted)' }}>
                  Chưa có phiếu lương nào được phát hành cho bạn trong kỳ này.
                  <div>
                    <button className="btn-secondary" onClick={() => handleUnlockPayslip()} disabled={actionBusy === 'payslip'} style={{ fontSize: '12px', marginTop: '10px' }}>
                      {actionBusy === 'payslip' ? '⏳ Đang tải...' : 'Tải Lại'}
                    </button>
                  </div>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  {payslips.map((slip: any, idx: number) => {
                    const vnd = (n: any) => `${Number(n || 0).toLocaleString('vi-VN')}đ`;
                    const row = (k: string, v: string, bold = false, color?: string) => (
                      <div key={k} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', margin: '4px 0', fontWeight: bold ? 800 : 400, color: color || 'var(--text)' }}>
                        <span>{k}</span>
                        <strong>{v}</strong>
                      </div>
                    );
                    const tongCong = slip.tong_cong ?? ((slip.luong_cb || 0) + (slip.allowance || 0) + (slip.standard_pay || 0) + (slip.ot_extra || 0) + (slip.bonus || 0));
                    const netPayVal = slip.thuc_lanh ?? slip.net_pay ?? 0;
                    const st = slip.status || 'DRAFT';
                    return (
                      <div key={slip.item_id || slip.run_id || idx} style={{ backgroundColor: '#FFFBF9', padding: '16px', borderRadius: '12px', border: '1.5px solid #F59E0B', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '6px' }}>
                          <div style={{ fontWeight: 800, fontSize: '15px', color: 'var(--brand)' }}>
                            💰 PHIẾU LƯƠNG {slip.period ? `KỲ ${String(slip.period).slice(5, 7)}/${String(slip.period).slice(0, 4)}` : (slip.title || '')}
                          </div>
                          <div>
                            {st === 'PUBLISHED' && (
                              <span style={{ fontSize: '11px', fontWeight: 800, padding: '3px 10px', borderRadius: '999px', backgroundColor: '#FEF3C7', color: '#B45309', border: '1px solid #FDE68A' }}>
                                🔔 Chờ bạn kiểm tra & ký nhận
                              </span>
                            )}
                            {st === 'COMPLAINED' && (
                              <span style={{ fontSize: '11px', fontWeight: 800, padding: '3px 10px', borderRadius: '999px', backgroundColor: '#FEF2F2', color: '#991B1B', border: '1px solid #FCA5A5' }}>
                                ⚠️ Đã khiếu nại — chờ Kế toán kiểm tra lại
                              </span>
                            )}
                            {st === 'CONFIRMED' && (
                              <span style={{ fontSize: '11px', fontWeight: 800, padding: '3px 10px', borderRadius: '999px', backgroundColor: '#EFF6FF', color: '#1D4ED8', border: '1px solid #BFDBFE' }}>
                                ✍️ Đã ký xác nhận (3/3 chữ ký) • Phiếu đã trả về Kế toán • Chờ chuyển khoản
                              </span>
                            )}
                            {st === 'PAID' && (
                              <span style={{ fontSize: '11px', fontWeight: 800, padding: '3px 10px', borderRadius: '999px', backgroundColor: '#ECFDF5', color: '#047857', border: '1px solid #A7F3D0' }}>
                                🎉 Đã thanh toán (Hoàn thành)
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Breakdown */}
                        <div style={{ backgroundColor: '#FFF', padding: '12px', borderRadius: '8px', border: '1px solid #FDE68A' }}>
                          {Number(slip.standard_pay) > 0 && row(`Công: ${slip.standard_hours || 0} giờ (${slip.total_shifts ?? 0} ca${Number(slip.absent_shifts) > 0 ? `, vắng ${slip.absent_shifts}` : ''}) × ${vnd(slip.rate_snapshot).replace('đ', '')}/h`, vnd(slip.standard_pay))}
                          {Number(slip.luong_cb) > 0 && row('Lương cơ bản (tháng)', vnd(slip.luong_cb))}
                          {Number(slip.allowance) > 0 && row('Phụ cấp', vnd(slip.allowance))}
                          {Number(slip.ot_extra) > 0 && row('OT thêm', vnd(slip.ot_extra))}
                          {Number(slip.bonus) > 0 && row('Thưởng/Bonus', `+${vnd(slip.bonus)}`)}
                          {row('TỔNG CỘNG THU NHẬP', vnd(tongCong), true)}
                          {Number(slip.tru_kpi) > 0 && row('− Trừ KPI', `−${vnd(slip.tru_kpi)}`)}
                          {Number(slip.deduction) > 0 && row('Phạt trễ/vắng' + (Number(slip.absent_shifts) > 0 ? ' (' + Number(slip.absent_shifts) + ' ca vắng)' : ''), '−' + vnd(slip.deduction))}
                          {Number(slip.ung_luong) > 0 && row('Ứng lương', `−${vnd(slip.ung_luong)}`)}
                          {Number(slip.dong_phuc) > 0 && row('Trừ đồng phục', `−${vnd(slip.dong_phuc)}`)}
                          <div style={{ borderTop: '2px solid #F59E0B', paddingTop: '8px', marginTop: '8px', display: 'flex', justifyContent: 'space-between', fontSize: '16px', fontWeight: 900, color: '#059669' }}>
                            <span>THỰC LÃNH:</span>
                            <span>{vnd(netPayVal)}</span>
                          </div>
                        </div>

                        {/* GHI CHÚ CỦA KẾ TOÁN — luôn hiển thị ngay trên phiếu để NV đọc trước khi ký */}
                        {(() => {
                          const noteKetoan = String(slip.input_note || slip.note || slip.note_text || '').trim();
                          return (
                            <div style={{ backgroundColor: noteKetoan ? '#FFFBEB' : '#F8FAFC', border: `1.5px solid ${noteKetoan ? '#FCD34D' : '#E2E8F0'}`, borderRadius: '10px', padding: '12px 14px' }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px' }}>
                                <span style={{ fontSize: '16px' }}>📝</span>
                                <strong style={{ fontSize: '13px', color: noteKetoan ? '#92400E' : '#64748B' }}>GHI CHÚ CỦA KẾ TOÁN (khi tính lương)</strong>
                              </div>
                              {noteKetoan ? (
                                <p style={{ fontSize: '13px', color: '#78350F', margin: 0, lineHeight: 1.6, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{noteKetoan}</p>
                              ) : (
                                <p style={{ fontSize: '12px', color: '#94A3B8', margin: 0 }}>Kỳ này Kế toán không ghi chú gì thêm.</p>
                              )}
                            </div>
                          );
                        })()}

                        {/* GHI CHÚ PHẠT / KHẤU TRỪ — hiển thị đầy đủ để nhân viên biết lý do bị trừ */}
                        {(() => {
                          const kpiVal = Number(slip.tru_kpi) || 0;
                          const phatVal = Number(slip.deduction) || 0;
                          const noteVal = String(slip.input_note || slip.note || '').trim();
                          const absentVal = Number(slip.absent_shifts) || 0;
                          const hasFine = kpiVal > 0 || phatVal > 0 || noteVal.length > 0 || absentVal > 0;
                          return (
                            <div style={{ backgroundColor: hasFine ? '#FEF2F2' : '#F0FDF4', border: `1.5px solid ${hasFine ? '#FCA5A5' : '#A7F3D0'}`, borderRadius: '10px', padding: '12px 14px' }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px' }}>
                                <span style={{ fontSize: '16px' }}>{hasFine ? '⚠️' : '✅'}</span>
                                <strong style={{ fontSize: '13px', color: hasFine ? '#991B1B' : '#065F46' }}>GHI CHÚ PHẠT / KHẤU TRỪ{hasFine ? ' (nếu có)' : ' — Không có'}</strong>
                              </div>
                              {hasFine ? (
                                <ul style={{ margin: 0, paddingLeft: '18px', fontSize: '12px', color: '#7F1D1D', lineHeight: 1.6 }}>
                                  {kpiVal > 0 && <li>Trừ KPI: <strong>−{vnd(kpiVal)}</strong></li>}
                                  {phatVal > 0 && <li>Phạt trễ/vắng: <strong>−{vnd(phatVal)}</strong>{absentVal > 0 ? ` (gồm ${absentVal} ca vắng không lương)` : ''}</li>}
                                  {kpiVal === 0 && phatVal === 0 && absentVal > 0 && <li>Số ca vắng không lương: <strong>{absentVal} ca</strong> (vắng không tính giờ công)</li>}
                                  {Number(slip.ung_luong) > 0 && <li>Ứng lương đã trừ: −{vnd(slip.ung_luong)}</li>}
                                  {Number(slip.dong_phuc) > 0 && <li>Trừ đồng phục: −{vnd(slip.dong_phuc)}</li>}
                                  {noteVal && <li>Ghi chú Kế toán: <strong>{noteVal}</strong></li>}
                                </ul>
                              ) : (
                                <p style={{ fontSize: '12px', color: '#065F46', margin: 0 }}>Kỳ này bạn không bị phạt/khấu trừ nào.</p>
                              )}
                            </div>
                          );
                        })()}

                        {/* Mục kiểm tra tiền thực lãnh & Ký tên */}
                        {st === 'PUBLISHED' && (
                          <div style={{ backgroundColor: '#FFFBEB', border: '1.5px solid #F59E0B', borderRadius: '10px', padding: '14px' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px' }}>
                              <span style={{ fontSize: '18px' }}>🔍</span>
                              <strong style={{ fontSize: '14px', color: '#92400E' }}>XÁC NHẬN SỐ TIỀN THỰC LÃNH: {vnd(netPayVal)}</strong>
                            </div>
                            <p style={{ fontSize: '12px', color: '#78350F', margin: '0 0 12px', lineHeight: 1.5 }}>
                              Bạn vui lòng kiểm tra lại thật kỹ số giờ công, thưởng và số tiền <strong>thực lãnh</strong> ở trên.
                              Nếu tất cả đều đúng, vui lòng vẽ chữ ký của bạn vào khung bên dưới và bấm nút <strong>Xác Nhận & Ký Tên</strong> để gửi về cho Kế toán chuẩn bị chuyển khoản.
                            </p>

                            <SignaturePad
                              label="✍️ Chữ ký Người nhận tiền (Nhân viên)"
                              value={null}
                              signerName={employee?.full_name || ''}
                              disabled={confirmSlipBusy === slip.item_id}
                              onSave={async (img, signerName) => {
                                await handleConfirmPayslip(slip.item_id, img, signerName);
                              }}
                              onClear={() => {}}
                            />
                            {confirmSlipBusy === slip.item_id && (
                              <div style={{ textAlign: 'center', fontSize: '12px', color: '#B45309', marginTop: '8px', fontWeight: 700 }}>
                                ⏳ Đang gửi xác nhận và thông báo đến Kế toán...
                              </div>
                            )}
                            {/* Khiếu nại phiếu lương — phiếu trả về Kế toán kiểm tra lại */}
                            <div style={{ marginTop: '12px', borderTop: '1px dashed #F59E0B', paddingTop: '12px' }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px' }}>
                                <span style={{ fontSize: '16px' }}>⚠️</span>
                                <strong style={{ fontSize: '13px', color: '#92400E' }}>PHÁT HIỆN SAI? HÃY KHIẾU NẠI</strong>
                              </div>
                              <p style={{ fontSize: '11.5px', color: '#78350F', margin: '0 0 8px', lineHeight: 1.5 }}>
                                Nếu số tiền/giờ công/khấu trừ chưa đúng, bạn bấm <strong>Khiếu nại</strong> bên dưới (chọn lý do + ghi chi tiết).
                                Phiếu sẽ <strong>trả về Kế toán để kiểm tra lại</strong> và phiếu mới sẽ được gửi lại sau — bạn <strong>không cần ký</strong> phiếu này.
                              </p>
                              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                <select
                                  id={`complain-reason-${slip.item_id}`}
                                  style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid #F59E0B', background: '#FFF', fontSize: '12px' }}
                                  defaultValue=""
                                >
                                  <option value="" disabled>— Chọn lý do khiếu nại —</option>
                                  <option value="THIẾU CÔNG">Thiếu công / thiếu ca</option>
                                  <option value="SAI ĐƠN GIÁ">Sai đơn giá giờ</option>
                                  <option value="SAI KHẤU TRỪ">Sai khấu trừ / phạt trễ</option>
                                  <option value="SAI TỔNG TIỀN">Sai tổng tiền thực lãnh</option>
                                  <option value="KHÁC">Lý do khác</option>
                                </select>
                                <textarea
                                  id={`complain-detail-${slip.item_id}`}
                                  placeholder="Ghi rõ nội dung khiếu nại (VD: thiếu 2 ca ngày 12/10, phạt trễ chưa đúng...)"
                                  rows={3}
                                  style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid #F59E0B', background: '#FFF', fontSize: '12px', resize: 'vertical' }}
                                />
                                <button
                                  className="btn-secondary"
                                  disabled={complainSlipBusy === slip.item_id}
                                  style={{ fontSize: '12px', fontWeight: 800, borderColor: '#DC2626', color: '#991B1B' }}
                                  onClick={() => {
                                    const r = (document.getElementById(`complain-reason-${slip.item_id}`) as HTMLSelectElement)?.value || '';
                                    const d = (document.getElementById(`complain-detail-${slip.item_id}`) as HTMLTextAreaElement)?.value || '';
                                    void handleComplainPayslip(slip.item_id, r, d);
                                  }}
                                >
                                  {complainSlipBusy === slip.item_id ? '⏳ Đang gửi khiếu nại...' : '⚠️ Khiếu nại — trả phiếu về Kế toán kiểm tra lại'}
                                </button>
                              </div>
                            </div>
                          </div>
                        )}

                        {st === 'COMPLAINED' && (
                          <div style={{ backgroundColor: '#FEF2F2', border: '1.5px solid #EF4444', borderRadius: '10px', padding: '14px' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px' }}>
                              <span style={{ fontSize: '18px' }}>⚠️</span>
                              <strong style={{ fontSize: '14px', color: '#991B1B' }}>ĐÃ KHIẾU NẠI — CHỜ KẾ TOÁN KIỂM TRA LẠI</strong>
                            </div>
                            <p style={{ fontSize: '12px', color: '#7F1D1D', margin: 0, lineHeight: 1.5 }}>
                              Bạn đã khiếu nại phiếu lương <strong>{vnd(netPayVal)}</strong>{slip.complaint_reason ? ` — <b>${slip.complaint_reason}</b>` : ''}{slip.complaint_detail ? `: ${slip.complaint_detail}` : ''}.
                              Phiếu đã trả về Kế toán để kiểm tra lại. Khi sửa xong, Kế toán sẽ gửi lại phiếu mới — bạn không cần làm gì thêm lúc này.
                              {slip.complaint_at ? ` (Gửi lúc ${new Date(slip.complaint_at).toLocaleString('vi-VN')})` : ''}
                            </p>
                          </div>
                        )}

                        {st === 'CONFIRMED' && (
                          <div style={{ backgroundColor: '#EFF6FF', border: '1.5px solid #3B82F6', borderRadius: '10px', padding: '14px' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px' }}>
                              <span style={{ fontSize: '18px' }}>✅</span>
                              <strong style={{ fontSize: '14px', color: '#1D4ED8' }}>ĐÃ XÁC NHẬN ĐỦ 3 CHỮ KÝ — CHỜ CHUYỂN KHOẢN</strong>
                            </div>
                            <p style={{ fontSize: '12px', color: '#1E40AF', margin: 0, lineHeight: 1.5 }}>
                              Bạn đã xác nhận đúng số tiền thực lãnh <strong>{vnd(netPayVal)}</strong>.
                              Phiếu đã trả về Kế toán để quét mã VietQR chuyển khoản. PDF phiếu đã được cập nhật lên Drive 04 (theo tháng/chi nhánh/tên bạn) để lưu trữ.
                              {slip.drive_pdf_id ? ' ✓ Đã lên Drive 04.' : ''}
                            </p>
                            {slip.sign_nhanvien?.img && (
                              <div style={{ marginTop: '10px', textAlign: 'center' }}>
                                <img src={slip.sign_nhanvien.img} alt="Chữ ký của bạn" style={{ maxHeight: '70px', maxWidth: '200px', backgroundColor: '#FFF', border: '1px dashed #93C5FD', borderRadius: '6px', padding: '4px' }} />
                                <div style={{ fontSize: '11px', color: '#64748B', marginTop: '4px' }}>{slip.sign_nhanvien.name || employee?.full_name} • Ký lúc {slip.sign_nhanvien.at ? new Date(slip.sign_nhanvien.at).toLocaleString('vi-VN') : 'Vừa xong'}</div>
                              </div>
                            )}
                          </div>
                        )}

                        {st === 'PAID' && (
                          <div style={{ backgroundColor: '#ECFDF5', border: '1.5px solid #10B981', borderRadius: '10px', padding: '14px' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px' }}>
                              <span style={{ fontSize: '18px' }}>🎉</span>
                              <strong style={{ fontSize: '14px', color: '#065F46' }}>ĐÃ HOÀN THÀNH — ĐÃ CHUYỂN KHOẢN LƯƠNG</strong>
                            </div>
                            <p style={{ fontSize: '12px', color: '#047857', margin: 0, lineHeight: 1.5 }}>
                              Kế toán đã hoàn tất chuyển khoản số tiền <strong>{vnd(netPayVal)}</strong> vào tài khoản ngân hàng của bạn.
                              {slip.slip_paid_at && ` (Thời gian xác nhận: ${new Date(slip.slip_paid_at).toLocaleString('vi-VN')})`}
                            </p>
                          </div>
                        )}

                        {/* 3 Chữ ký điện tử đối soát */}
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: '8px', borderTop: '1px dashed #CBD5E1', paddingTop: '10px', marginTop: '4px' }}>
                          <div style={{ textAlign: 'center', fontSize: '11px', padding: '8px', backgroundColor: '#F8FAFC', borderRadius: '8px' }}>
                            <div style={{ fontWeight: 700, color: '#475569', marginBottom: '4px' }}>1. Kế toán lập</div>
                            {slip.sign_lap ? (
                              <>
                                {slip.sign_lap.img && <img src={slip.sign_lap.img} alt="Kế toán" style={{ height: '40px', maxWidth: '100px', objectFit: 'contain', backgroundColor: '#FFF' }} />}
                                <div style={{ fontWeight: 700, color: '#047857', marginTop: '2px' }}>{slip.sign_lap.name || 'Kế toán viên'}</div>
                                <div style={{ fontSize: '9px', color: '#94A3B8' }}>{slip.sign_lap.at ? new Date(slip.sign_lap.at).toLocaleDateString('vi-VN') : ''}</div>
                              </>
                            ) : (
                              <span style={{ color: '#94A3B8', fontStyle: 'italic' }}>Chưa ký</span>
                            )}
                          </div>
                          <div style={{ textAlign: 'center', fontSize: '11px', padding: '8px', backgroundColor: '#F8FAFC', borderRadius: '8px' }}>
                            <div style={{ fontWeight: 700, color: '#475569', marginBottom: '4px' }}>2. Giám đốc duyệt</div>
                            {slip.sign_giamdoc ? (
                              <>
                                {slip.sign_giamdoc.img && <img src={slip.sign_giamdoc.img} alt="Giám đốc" style={{ height: '40px', maxWidth: '100px', objectFit: 'contain', backgroundColor: '#FFF' }} />}
                                <div style={{ fontWeight: 700, color: '#047857', marginTop: '2px' }}>{slip.sign_giamdoc.name || 'Giám đốc'}</div>
                                <div style={{ fontSize: '9px', color: '#94A3B8' }}>{slip.sign_giamdoc.at ? new Date(slip.sign_giamdoc.at).toLocaleDateString('vi-VN') : ''}</div>
                              </>
                            ) : (
                              <span style={{ color: '#94A3B8', fontStyle: 'italic' }}>Chưa ký</span>
                            )}
                          </div>
                          <div style={{ textAlign: 'center', fontSize: '11px', padding: '8px', backgroundColor: '#F8FAFC', borderRadius: '8px' }}>
                            <div style={{ fontWeight: 700, color: '#475569', marginBottom: '4px' }}>3. Nhân viên nhận</div>
                            {slip.sign_nhanvien?.img ? (
                              <>
                                <img src={slip.sign_nhanvien.img} alt="Nhân viên" style={{ height: '40px', maxWidth: '100px', objectFit: 'contain', backgroundColor: '#FFF' }} />
                                <div style={{ fontWeight: 700, color: '#047857', marginTop: '2px' }}>{slip.sign_nhanvien.name || employee?.full_name}</div>
                                <div style={{ fontSize: '9px', color: '#94A3B8' }}>{slip.sign_nhanvien.at ? new Date(slip.sign_nhanvien.at).toLocaleDateString('vi-VN') : ''}</div>
                              </>
                            ) : (
                              <span style={{ color: '#E11D48', fontStyle: 'italic' }}>Chờ ký</span>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                  <button className="btn-secondary" onClick={() => { setPayslipUnlocked(false); setPayslips([]); }} style={{ fontSize: '12px' }}>
                    Ẩn Phiếu Lương
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {activeTab === 'support_ai' && (
          <EmployeeSupportHub />
        )}

        {activeTab === 'profile' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <div className="card">
              <h3 style={{ fontSize: '16px', fontWeight: 800, marginBottom: '4px' }}>12. Hồ Sơ Nhân Viên Của Tôi</h3>
              <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginBottom: '12px' }}>Thông tin HR quản lý (chỉ xem) + thông tin bạn được tự cập nhật (lưu là HR thấy ngay ở tab Hồ Sơ Nhân Viên).</div>
              {bankChangeRequest && (
                <div style={{ backgroundColor: '#FFF7ED', border: '1.5px solid #FDBA74', borderRadius: '10px', padding: '11px 13px', marginBottom: '14px', fontSize: '12px', lineHeight: 1.55 }}>
                  <div style={{ fontWeight: 900, color: '#9A3412' }}>⏳ Yêu cầu đổi số tài khoản đang chờ HR/Finance duyệt</div>
                  <div style={{ color: '#7C2D12', marginTop: '3px' }}>
                    STK cũ vẫn được dùng để trả lương. Yêu cầu gửi lúc {new Date(bankChangeRequest.requested_at).toLocaleString('vi-VN')}; HR/Finance có thể duyệt ngay.
                  </div>
                  <div style={{ marginTop: '4px', fontWeight: 700 }}>
                    STK xin đổi: {bankChangeRequest.requested?.bank_name || '—'} • {(() => {
                      const acc = String(bankChangeRequest.requested?.bank_account || '').replace(/\s+/g, '');
                      return acc.length > 4 ? `••••${acc.slice(-4)}` : '••••';
                    })()} • {bankChangeRequest.requested?.bank_holder || ''}
                  </div>
                </div>
              )}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', marginBottom: '14px', fontSize: '12px' }}>
                <div style={{ backgroundColor: '#FAFAFA', borderRadius: '8px', padding: '8px 10px' }}><div style={{ color: 'var(--text-muted)' }}>Họ tên</div><strong>{employee?.full_name || '—'}</strong></div>
                <div style={{ backgroundColor: '#FAFAFA', borderRadius: '8px', padding: '8px 10px' }}><div style={{ color: 'var(--text-muted)' }}>Mã NV</div><strong>{(employee as any)?.employee_code || '—'}</strong></div>
                <div style={{ backgroundColor: '#FAFAFA', borderRadius: '8px', padding: '8px 10px' }}><div style={{ color: 'var(--text-muted)' }}>SĐT (tài khoản)</div><strong>{(employee as any)?.phone_normalized || '—'}</strong></div>
                <div style={{ backgroundColor: '#FAFAFA', borderRadius: '8px', padding: '8px 10px' }}><div style={{ color: 'var(--text-muted)' }}>Chi nhánh</div><strong>{employee?.default_branch_id || '—'}</strong></div>
                <div style={{ backgroundColor: '#FAFAFA', borderRadius: '8px', padding: '8px 10px' }}><div style={{ color: 'var(--text-muted)' }}>Trạng thái</div><strong>{isProbation ? 'Thử việc' : 'Chính thức'}</strong></div>
                <div style={{ backgroundColor: '#FAFAFA', borderRadius: '8px', padding: '8px 10px' }}><div style={{ color: 'var(--text-muted)' }}>{isSale ? 'Lương cơ bản' : employee?.group === 'VAN_PHONG' ? 'Hình thức lương' : 'Đơn giá'}</div><strong>{isSale ? (Number(mySalary?.baseSalary) > 0 ? `${Number(mySalary?.baseSalary).toLocaleString('vi-VN')} đ` : 'Chưa cập nhật') : employee?.group === 'VAN_PHONG' ? 'Theo tháng (LCB + phụ cấp)' : `${Number(employee?.current_rate_per_hour || 0).toLocaleString('vi-VN')} đ/h`}</strong></div>
                <div style={{ backgroundColor: '#FAFAFA', borderRadius: '8px', padding: '8px 10px' }}><div style={{ color: 'var(--text-muted)' }}>Ngày vào làm</div><strong>{String((employee as any)?.start_date || '').slice(0, 10) || '—'}</strong></div>
                <div style={{ backgroundColor: '#FAFAFA', borderRadius: '8px', padding: '8px 10px' }}><div style={{ color: 'var(--text-muted)' }}>Ngày chính thức</div><strong>{String((employee as any)?.official_date || '').slice(0, 10) || '—'}</strong></div>
              </div>
              <h4 style={{ fontSize: '14px', fontWeight: 800, marginBottom: '10px' }}>Tự cập nhật thông tin</h4>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                <div>
                  <label style={{ fontSize: '12px', fontWeight: 700, display: 'block', marginBottom: '4px' }}>Email</label>
                  <input type="email" value={profForm.email} onChange={(e) => setProfForm((s) => ({ ...s, email: e.target.value }))} placeholder="VD: ban@gmail.com" style={{ width: '100%', padding: '9px 10px', fontSize: '13px', borderRadius: '8px', border: '1px solid var(--border)' }} />
                </div>
                <div>
                  <label style={{ fontSize: '12px', fontWeight: 700, display: 'block', marginBottom: '4px' }}>Giới tính</label>
                  <select value={profForm.gender} onChange={(e) => setProfForm((s) => ({ ...s, gender: e.target.value }))} style={{ width: '100%', padding: '9px 10px', fontSize: '13px', borderRadius: '8px', border: '1px solid var(--border)' }}><option value="">— Chọn —</option><option value="NAM">Nam</option><option value="NU">Nữ</option><option value="KHAC">Khác</option></select>
                </div>
                <div>
                  <label style={{ fontSize: '12px', fontWeight: 700, display: 'block', marginBottom: '4px' }}>Ngày sinh</label>
                  <input type="date" value={profForm.birth_date} onChange={(e) => setProfForm((s) => ({ ...s, birth_date: e.target.value }))} placeholder="" style={{ width: '100%', padding: '9px 10px', fontSize: '13px', borderRadius: '8px', border: '1px solid var(--border)' }} />
                </div>
                <div>
                  <label style={{ fontSize: '12px', fontWeight: 700, display: 'block', marginBottom: '4px' }}>Số Căn cước công dân (CCCD)</label>
                  <input type="text" value={profForm.id_card_number} onChange={(e) => setProfForm((s) => ({ ...s, id_card_number: e.target.value }))} placeholder="VD: 079..." style={{ width: '100%', padding: '9px 10px', fontSize: '13px', borderRadius: '8px', border: '1px solid var(--border)' }} />
                </div>

                {/* Chụp hình & Tải ảnh CCCD Mặt trước & Mặt sau */}
                <div style={{ backgroundColor: '#F8FAFC', border: '1.5px solid #E2E8F0', borderRadius: '12px', padding: '14px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '4px', flexWrap: 'wrap', gap: '6px' }}>
                    <div style={{ fontWeight: 800, fontSize: '13.5px', display: 'flex', alignItems: 'center', gap: '6px', color: '#1E293B' }}>
                      <span>🪪</span> Ảnh Chụp Căn Cước Công Dân (2 Mặt)
                    </div>
                    <span style={{ fontSize: '10.5px', fontWeight: 700, color: '#047857', backgroundColor: '#ECFDF5', border: '1px solid #A7F3D0', borderRadius: '999px', padding: '2px 8px' }}>
                      ☁️ Tự động đồng bộ Google Drive
                    </span>
                  </div>
                  <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginBottom: '12px', lineHeight: 1.5 }}>
                    Chụp rõ nét mặt trước và mặt sau CCCD để HR làm hợp đồng lao động. Ảnh sẽ được lưu vào Google Drive theo cấu trúc <strong>05. HỒ SƠ NHÂN VIÊN / Chi nhánh / Tên bạn - Mã NV</strong> và hiển thị ngay trên cổng Admin.
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '12px' }}>
                    {/* Mặt trước CCCD */}
                    <div style={{ backgroundColor: '#FFF', borderRadius: '10px', border: '1px solid var(--border)', padding: '12px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '12px', fontWeight: 700 }}>
                        <span style={{ color: '#0F172A' }}>Mặt trước CCCD</span>
                        <span style={{ fontSize: '11px', fontWeight: 700, color: (profForm.id_card_front_img || myContractDocs?.id_card_front) ? '#059669' : '#D97706' }}>
                          {(profForm.id_card_front_img || myContractDocs?.id_card_front) ? '✅ Đã có ảnh' : '⚠️ Chưa có'}
                        </span>
                      </div>

                      <EmployeeCccdViewer
                        previewUrl={profForm.id_card_front_img}
                        kind="id_card_front"
                        hasServerDoc={!!myContractDocs?.id_card_front}
                      />

                      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: '2px' }}>
                        <label className="btn-secondary" style={{ flex: '1 1 100px', fontSize: '11.5px', padding: '7px 8px', fontWeight: 700, cursor: 'pointer', textAlign: 'center', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '4px' }}>
                          📷 Chụp ảnh
                          <input
                            type="file"
                            accept="image/*"
                            capture="environment"
                            style={{ display: 'none' }}
                            onChange={(e) => {
                              handleIdCardPhotoSelected('front', e.target.files?.[0]);
                              e.target.value = '';
                            }}
                          />
                        </label>
                        <label className="btn-secondary" style={{ flex: '1 1 100px', fontSize: '11.5px', padding: '7px 8px', fontWeight: 700, cursor: 'pointer', textAlign: 'center', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '4px' }}>
                          📁 Chọn file
                          <input
                            type="file"
                            accept="image/*"
                            style={{ display: 'none' }}
                            onChange={(e) => {
                              handleIdCardPhotoSelected('front', e.target.files?.[0]);
                              e.target.value = '';
                            }}
                          />
                        </label>
                      </div>

                      {profForm.id_card_front_img && (
                        <div style={{ display: 'flex', gap: '6px', marginTop: '2px' }}>
                          <button
                            className="btn-primary"
                            disabled={idCardBusy === 'front'}
                            onClick={() => uploadSingleCccd('front')}
                            style={{ flex: 1, fontSize: '11.5px', padding: '6px 8px', fontWeight: 800 }}
                          >
                            {idCardBusy === 'front' ? '⏳ Đang lưu...' : '⚡ Lưu ảnh này ngay'}
                          </button>
                          <button
                            className="btn-secondary"
                            onClick={() => setProfForm(s => ({ ...s, id_card_front_img: '' }))}
                            style={{ fontSize: '11.5px', padding: '6px 10px', color: '#B91C1C' }}
                            title="Hủy ảnh mới chọn"
                          >
                            ✖ Hủy
                          </button>
                        </div>
                      )}
                    </div>

                    {/* Mặt sau CCCD */}
                    <div style={{ backgroundColor: '#FFF', borderRadius: '10px', border: '1px solid var(--border)', padding: '12px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '12px', fontWeight: 700 }}>
                        <span style={{ color: '#0F172A' }}>Mặt sau CCCD</span>
                        <span style={{ fontSize: '11px', fontWeight: 700, color: (profForm.id_card_back_img || myContractDocs?.id_card_back) ? '#059669' : '#D97706' }}>
                          {(profForm.id_card_back_img || myContractDocs?.id_card_back) ? '✅ Đã có ảnh' : '⚠️ Chưa có'}
                        </span>
                      </div>

                      <EmployeeCccdViewer
                        previewUrl={profForm.id_card_back_img}
                        kind="id_card_back"
                        hasServerDoc={!!myContractDocs?.id_card_back}
                      />

                      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: '2px' }}>
                        <label className="btn-secondary" style={{ flex: '1 1 100px', fontSize: '11.5px', padding: '7px 8px', fontWeight: 700, cursor: 'pointer', textAlign: 'center', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '4px' }}>
                          📷 Chụp ảnh
                          <input
                            type="file"
                            accept="image/*"
                            capture="environment"
                            style={{ display: 'none' }}
                            onChange={(e) => {
                              handleIdCardPhotoSelected('back', e.target.files?.[0]);
                              e.target.value = '';
                            }}
                          />
                        </label>
                        <label className="btn-secondary" style={{ flex: '1 1 100px', fontSize: '11.5px', padding: '7px 8px', fontWeight: 700, cursor: 'pointer', textAlign: 'center', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '4px' }}>
                          📁 Chọn file
                          <input
                            type="file"
                            accept="image/*"
                            style={{ display: 'none' }}
                            onChange={(e) => {
                              handleIdCardPhotoSelected('back', e.target.files?.[0]);
                              e.target.value = '';
                            }}
                          />
                        </label>
                      </div>

                      {profForm.id_card_back_img && (
                        <div style={{ display: 'flex', gap: '6px', marginTop: '2px' }}>
                          <button
                            className="btn-primary"
                            disabled={idCardBusy === 'back'}
                            onClick={() => uploadSingleCccd('back')}
                            style={{ flex: 1, fontSize: '11.5px', padding: '6px 8px', fontWeight: 800 }}
                          >
                            {idCardBusy === 'back' ? '⏳ Đang lưu...' : '⚡ Lưu ảnh này ngay'}
                          </button>
                          <button
                            className="btn-secondary"
                            onClick={() => setProfForm(s => ({ ...s, id_card_back_img: '' }))}
                            style={{ fontSize: '11.5px', padding: '6px 10px', color: '#B91C1C' }}
                            title="Hủy ảnh mới chọn"
                          >
                            ✖ Hủy
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {/* Hợp đồng lao động: NV tự tải bản scan/PDF đã ký */}
                <div style={{ backgroundColor: '#F8FAFC', border: '1.5px solid #E2E8F0', borderRadius: '12px', padding: '14px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '4px', flexWrap: 'wrap', gap: '6px' }}>
                    <div style={{ fontWeight: 800, fontSize: '13.5px', display: 'flex', alignItems: 'center', gap: '6px', color: '#1E293B' }}>
                      <span>📄</span> Hợp Đồng Lao Động (tải file lên)
                    </div>
                    <span style={{ fontSize: '10.5px', fontWeight: 700, color: '#047857', backgroundColor: '#ECFDF5', border: '1px solid #A7F3D0', borderRadius: '999px', padding: '2px 8px' }}>
                      ☁️ Tự động đồng bộ Google Drive
                    </span>
                  </div>
                  <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginBottom: '12px', lineHeight: 1.5 }}>
                    Tải bản scan/PDF hợp đồng đã ký. File được lưu vào Google Drive theo cấu trúc <strong>05. HỒ SƠ NHÂN VIÊN / Chi nhánh / Tên bạn - Mã NV</strong> và hiện ngay trên cổng Admin cho HR. Tối đa 20MB (PDF, Word, JPG, PNG, WEBP).
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '12px' }}>
                    {([
                      {
                        kind: 'probation' as const,
                        title: 'Hợp đồng thử việc',
                        icon: '📝',
                        hint: (employee as any)?.start_date ? `Bắt đầu từ ${String((employee as any)?.start_date).slice(0, 10)}` : 'Bản hợp đồng thử việc đã ký',
                      },
                      {
                        kind: 'official' as const,
                        title: 'Hợp đồng chính thức',
                        icon: '📄',
                        hint: (employee as any)?.official_date ? `Hiệu lực từ ${String((employee as any)?.official_date).slice(0, 10)}` : 'Bản hợp đồng chính thức đã ký',
                      },
                    ]).map((b) => {
                      const doc = myContractDocs?.[b.kind];
                      const busy = contractBusy === b.kind;
                      return (
                        <div key={b.kind} style={{ backgroundColor: '#FFF', borderRadius: '10px', border: doc ? '1px solid #A7F3D0' : '1px solid var(--border)', padding: '12px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '12px', fontWeight: 700 }}>
                            <span style={{ color: '#0F172A' }}>{b.icon} {b.title}</span>
                            <span style={{ fontSize: '11px', fontWeight: 700, color: doc ? '#059669' : '#D97706' }}>
                              {doc ? '✅ Đã có file' : '⚠️ Chưa có'}
                            </span>
                          </div>
                          <div style={{ height: '86px', borderRadius: '8px', border: doc ? '1px solid #A7F3D0' : '1.5px dashed #CBD5E1', backgroundColor: '#F8FAFC', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '3px', padding: '6px', textAlign: 'center' }}>
                            {doc ? (
                              <>
                                <span style={{ fontSize: '24px' }}>
                                  {/\.pdf$/i.test(String(doc.file_name || ''))
                                    ? '📕'
                                    : /\.(jpe?g|png|webp)$/i.test(String(doc.file_name || ''))
                                      ? '🖼️'
                                      : '📄'}
                                </span>
                                <span style={{ fontSize: '10.5px', color: '#334155', fontWeight: 700, maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={doc.file_name}>
                                  {doc.file_name}
                                </span>
                                <span style={{ fontSize: '10px', color: '#64748B' }}>
                                  {doc.size ? `${Math.max(1, Math.round(Number(doc.size) / 1024))}KB • ` : ''}
                                  {doc.storage === 'DRIVE' ? '☁️ Google Drive' : 'Đĩa VPS'}
                                  {doc.uploaded_at ? ` • ${new Date(doc.uploaded_at).toLocaleDateString('vi-VN')}` : ''}
                                </span>
                              </>
                            ) : (
                              <>
                                <span style={{ fontSize: '24px', opacity: 0.6 }}>{b.icon}</span>
                                <span style={{ fontSize: '10.5px', color: '#94A3B8' }}>{b.hint}</span>
                              </>
                            )}
                          </div>
                          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: '2px' }}>
                            <label
                              className="btn-primary"
                              style={{ flex: '1 1 120px', fontSize: '11.5px', padding: '7px 8px', fontWeight: 800, cursor: busy ? 'not-allowed' : 'pointer', textAlign: 'center', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '4px', opacity: busy ? 0.7 : 1 }}
                            >
                              {busy ? '⏳ Đang tải...' : (doc ? '🔄 Thay file' : '📁 Tải file lên')}
                              <input
                                type="file"
                                accept=".pdf,.doc,.docx,.jpg,.jpeg,.png,.webp,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,image/jpeg,image/png,image/webp"
                                style={{ display: 'none' }}
                                disabled={busy}
                                onChange={(e) => {
                                  const f = e.target.files?.[0];
                                  e.target.value = '';
                                  if (f) void uploadMyContract(b.kind, f);
                                }}
                              />
                            </label>
                            {doc && (
                              <button
                                className="btn-secondary"
                                onClick={() => void openMyContract(b.kind)}
                                style={{ flex: '1 1 80px', fontSize: '11.5px', padding: '7px 8px', fontWeight: 700 }}
                              >
                                👁 Xem file
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Giấy khám sức khỏe (HR cập nhật) + Đồng phục (chỉ xem) — khối SALE ẩn */}
                {!isSale && (() => {
                  const healthDoc = myContractDocs?.health_cert;
                  const uniform: any = (employee as any)?.uniform;
                  const unitPrice = Number(uniform?.unit_price) || 150000;
                  const qty = Math.max(0, Math.floor(Number(uniform?.quantity) || 0));
                  const amount = Number(uniform?.amount) || qty * unitPrice;
                  const sizeText = uniform?.sizes
                    ? [Number(uniform.sizes.L) > 0 ? `L: ${uniform.sizes.L}` : '', Number(uniform.sizes.XL) > 0 ? `XL: ${uniform.sizes.XL}` : ''].filter(Boolean).join(' · ')
                    : '';
                  const fmtDate = (v: any) => {
                    const s = String(v || '').slice(0, 10);
                    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return '—';
                    return s.split('-').reverse().join('/');
                  };
                  return (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '12px' }}>
                      {/* Giấy khám sức khỏe: HR upload, NV xem trạng thái */}
                      <div style={{ backgroundColor: healthDoc ? '#F0FDF4' : '#F8FAFC', border: healthDoc ? '1.5px solid #A7F3D0' : '1.5px solid #E2E8F0', borderRadius: '12px', padding: '14px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                          <div style={{ fontWeight: 800, fontSize: '13px', color: '#1E293B' }}>🩺 Giấy khám sức khỏe</div>
                          <span style={{ fontSize: '10.5px', fontWeight: 700, color: healthDoc ? '#059669' : '#D97706' }}>
                            {healthDoc ? '✅ Đã có' : '⚠️ Chưa có'}
                          </span>
                        </div>
                        <div style={{ minHeight: '52px', borderRadius: '8px', border: healthDoc ? '1px solid #A7F3D0' : '1.5px dashed #CBD5E1', backgroundColor: '#FFF', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '2px', padding: '6px', textAlign: 'center' }}>
                          {healthDoc ? (
                            <>
                              <span style={{ fontSize: '20px' }}>📋</span>
                              <span style={{ fontSize: '10.5px', color: '#334155', fontWeight: 700, maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={healthDoc.file_name}>
                                {healthDoc.file_name || 'Giấy khám sức khỏe'}
                              </span>
                              <span style={{ fontSize: '10px', color: '#64748B' }}>
                                {healthDoc.uploaded_at ? fmtDate(healthDoc.uploaded_at) : ''}
                                {healthDoc.storage === 'DRIVE' ? ' • ☁️ Google Drive' : healthDoc.storage === 'DISK' ? ' • Đĩa VPS' : ''}
                              </span>
                            </>
                          ) : (
                            <span style={{ fontSize: '10.5px', color: '#94A3B8', lineHeight: 1.5 }}>
                              HR sẽ cập nhật giấy khám sức khỏe của bạn tại đây.
                            </span>
                          )}
                        </div>
                        {healthDoc && (
                          <button
                            className="btn-secondary"
                            onClick={() => void openMyContract('health_cert')}
                            style={{ fontSize: '11.5px', padding: '6px 10px', fontWeight: 700 }}
                          >
                            👁 Xem giấy khám
                          </button>
                        )}
                        <div style={{ fontSize: '10px', color: 'var(--text-muted)' }}>Chỉ HR được cập nhật • trạng thái tự đồng bộ realtime.</div>
                      </div>

                      {/* Đồng phục: CHỈ XEM, do HR nhập ngày nhận + số lượng */}
                      <div style={{ backgroundColor: '#FFF7ED', border: '1.5px solid #FED7AA', borderRadius: '12px', padding: '14px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                          <div style={{ fontWeight: 800, fontSize: '13px', color: '#1E293B' }}>👕 Đồng phục</div>
                          <span style={{ fontSize: '10.5px', fontWeight: 700, color: uniform ? '#C2410C' : '#D97706' }}>
                            {uniform ? `Đã nhận ${qty} áo${sizeText ? ` (${sizeText})` : ''}` : 'Chưa cập nhật'}
                          </span>
                        </div>
                        {uniform ? (
                          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', fontSize: '11.5px' }}>
                            <div style={{ backgroundColor: '#FFF', borderRadius: '8px', padding: '8px 10px', border: '1px solid #FED7AA' }}>
                              <div style={{ color: '#9A3412', fontSize: '10px', fontWeight: 700 }}>Ngày nhận</div>
                              <div style={{ fontWeight: 800, color: '#7C2D12' }}>{fmtDate(uniform.received_date)}</div>
                            </div>
                            <div style={{ backgroundColor: '#FFF', borderRadius: '8px', padding: '8px 10px', border: '1px solid #FED7AA' }}>
                              <div style={{ color: '#9A3412', fontSize: '10px', fontWeight: 700 }}>Số lượng</div>
                              <div style={{ fontWeight: 800, color: '#7C2D12' }}>{qty} áo</div>
                            </div>
                            <div style={{ backgroundColor: '#FFF', borderRadius: '8px', padding: '8px 10px', border: '1px solid #FED7AA' }}>
                              <div style={{ color: '#9A3412', fontSize: '10px', fontWeight: 700 }}>Size</div>
                              <div style={{ fontWeight: 800, color: '#7C2D12' }}>{sizeText || '—'}</div>
                            </div>
                            <div style={{ backgroundColor: '#FFF', borderRadius: '8px', padding: '8px 10px', border: '1px solid #FED7AA' }}>
                              <div style={{ color: '#9A3412', fontSize: '10px', fontWeight: 700 }}>Đơn giá</div>
                              <div style={{ fontWeight: 800, color: '#7C2D12' }}>{unitPrice.toLocaleString('vi-VN')}đ/áo</div>
                            </div>
                            <div style={{ backgroundColor: '#FFF', borderRadius: '8px', padding: '8px 10px', border: '1px solid #FED7AA', gridColumn: '1 / -1' }}>
                              <div style={{ color: '#9A3412', fontSize: '10px', fontWeight: 700 }}>Thành tiền</div>
                              <div style={{ fontWeight: 800, color: '#B91C1C' }}>{amount.toLocaleString('vi-VN')}đ</div>
                            </div>
                          </div>
                        ) : (
                          <div style={{ minHeight: '52px', borderRadius: '8px', border: '1.5px dashed #FDBA74', backgroundColor: '#FFF', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '6px', textAlign: 'center', fontSize: '10.5px', color: '#94A3B8' }}>
                            HR chưa cập nhật thông tin nhận đồng phục.
                          </div>
                        )}
                        <div style={{ fontSize: '10px', color: '#9A3412', lineHeight: 1.5 }}>
                          {uniform
                            ? `Số tiền được trừ vào lương tháng ${String(uniform.received_date || '').slice(0, 7)} (chỉ xem).`
                            : 'Thông tin do HR nhập và tự đồng bộ realtime (chỉ xem).'}
                        </div>
                      </div>
                    </div>
                  );
                })()}
                <div>
                  <label style={{ fontSize: '12px', fontWeight: 700, display: 'block', marginBottom: '4px' }}>Thông tin ngân hàng (Kế toán dùng để chuyển khoản lương)</label>
                  <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginBottom: '6px', lineHeight: 1.5 }}>
                    STK hợp lệ được hệ thống tự duyệt ngay khi lưu. Yêu cầu đổi sang STK đã thuộc về nhân viên khác (hoặc trùng STK hiện tại) sẽ bị từ chối tự động.
                  </div>
                  {/* Kế toán dùng VietQR sinh từ ngân hàng + STK + chủ TK (không cần ảnh QR). */}
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', marginTop: '10px' }}>
                    <div>
                      <label style={{ fontSize: '11px', fontWeight: 700, display: 'block', marginBottom: '3px' }}>Ngân hàng</label>
                      <input
                        type="text"
                        value={profForm.bank_name}
                        onChange={(e) => setProfForm((s) => ({ ...s, bank_name: e.target.value }))}
                        placeholder="VD: Vietcombank"
                        style={{ width: '100%', padding: '8px 10px', fontSize: '12.5px', borderRadius: '8px', border: '1px solid var(--border)' }}
                      />
                    </div>
                    <div>
                      <label style={{ fontSize: '11px', fontWeight: 700, display: 'block', marginBottom: '3px' }}>Số tài khoản</label>
                      <input
                        type="text"
                        inputMode="numeric"
                        value={profForm.bank_account}
                        onChange={(e) => setProfForm((s) => ({ ...s, bank_account: e.target.value }))}
                        placeholder="VD: 0123456789"
                        style={{ width: '100%', padding: '8px 10px', fontSize: '12.5px', borderRadius: '8px', border: '1px solid var(--border)' }}
                      />
                    </div>
                  </div>
                  <div style={{ marginTop: '8px' }}>
                    <label style={{ fontSize: '11px', fontWeight: 700, display: 'block', marginBottom: '3px' }}>Chủ tài khoản (viết không dấu)</label>
                    <input
                      type="text"
                      value={profForm.bank_holder}
                      onChange={(e) => setProfForm((s) => ({ ...s, bank_holder: e.target.value }))}
                      placeholder="VD: NGUYEN VAN A"
                      style={{ width: '100%', padding: '8px 10px', fontSize: '12.5px', borderRadius: '8px', border: '1px solid var(--border)' }}
                    />
                  </div>
                  <div style={{ fontSize: '10.5px', color: 'var(--text-muted)', marginTop: '6px', lineHeight: 1.5 }}>
                    Nhập đúng ngân hàng + số tài khoản + chủ tài khoản; Kế toán dùng thông tin này để sinh mã VietQR chuyển khoản lương. STK hợp lệ được tự duyệt ngay khi bấm <b>Lưu Hồ Sơ</b>.
                  </div>
                </div>
                <button className="btn-primary" disabled={profBusy} onClick={handleSaveProfile} style={{ width: '100%', padding: '11px', fontSize: '14px', fontWeight: 800 }}>
                  {profBusy ? 'Đang lưu...' : 'Lưu Hồ Sơ'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ========================================================= */}
        {/* TÀI XẾ: app riêng ở trên — không render tab HR tại đây.   */}
        {/* ========================================================= */}
      </main>
      {updateReady && <UpdateBanner />}

      {/* SPOOKY-CUTE HALLOWEEN ACCENTS (POINTER-EVENTS: NONE) */}
      {halloweenTheme && <HangingSpiderDangler />}
      {halloweenTheme && <CuteGhostAccent />}
    </div>
  );
}
