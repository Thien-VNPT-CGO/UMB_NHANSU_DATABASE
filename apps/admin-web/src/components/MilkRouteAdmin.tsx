/**
 * MilkRouteAdminView — Cổng quản trị MilkRoute EV (nhãn BETA).
 *
 * 5 màn hình theo spec Markdown/VAN_CHUYEN_SUA_UMBOMILK.md:
 *   1. Live Map    — Leaflet + GPS realtime (poll /ev/admin/live/* 10s).
 *   2. Xe & Lộ trình — CRUD xe điện, xem lộ trình + điểm dừng/geofence/SLA.
 *   3. Ca vận chuyển — tạo/sắp xếp ca tài xế, xem tiến độ check-in, hủy ca.
 *   4. Phiếu sạc   — duyệt 1 cấp: Giám đốc hoặc Kế toán (bỏ bước HR).
 *   5. Lương tài xế — sinh bảng lương theo kỳ (28 ngày chuẩn + 2 ngày cuối).
 *
 * Mọi call đi qua apiRequest (tự refresh token, tự đánh thức backend).
 * Phân quyền bám đúng backend: EV_ADMIN_ROLES = ADMIN/HR/DIRECTOR/FLEET_MANAGER/FINANCE.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as LeafletModule from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { apiRequest, getApiBase, getAuthToken } from '../services/api';
import {
  Truck,
  MapPin,
  Route as RouteIcon,
  BatteryCharging,
  CalendarClock,
  Wallet,
  RefreshCw,
  Plus,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Gauge,
  Navigation,
  FlaskConical,
  ClipboardList,
  Image as ImageIcon,
} from 'lucide-react';
import { FinFullscreenButton } from './FinFullscreen';
import './finance.css';

/** Leaflet là UMD/CJS: namespace import có thể là default hoặc named tùy bundler. */
const L = ((LeafletModule as any).default ?? LeafletModule) as typeof LeafletModule;

/**
 * Icon xe trên Live Map.
 *  - Xanh ngọc: xe đang chạy ca.
 *  - Xanh dương: tài xế mở app, đã chia sẻ vị trí nhưng chưa bắt đầu ca.
 */
const vehicleDivIcon = (active: boolean) => L.divIcon({
  className: '',
  html: `<div style="width:24px;height:24px;border-radius:50% 50% 50% 4px;transform:rotate(-45deg);background:${active ? '#0F766E' : '#2563EB'};border:2.5px solid #fff;box-shadow:0 2px 8px rgba(15,23,42,.45)"></div>`,
  iconSize: [24, 24],
  iconAnchor: [12, 12],
  popupAnchor: [0, -12],
});

/**
 * Vệt đường đi realtime trên Live Map.
 * - Màu cố định theo xe để nhìn nhiều xe không bị lẫn.
 * - Bỏ đoạn nhiễu < 8m (xe đứng yên mà GPS nhảy) khi tính quãng đường.
 */
interface TrailPoint {
  lat: number;
  lng: number;
  at: number;
}

const TRAIL_COLORS = ['#0EA5E9', '#8B5CF6', '#F59E0B', '#EC4899', '#10B981', '#EF4444', '#14B8A6', '#6366F1'];

const trailColorOf = (vehicleId: string) => {
  let h = 0;
  for (let i = 0; i < vehicleId.length; i++) h = (h * 31 + vehicleId.charCodeAt(i)) >>> 0;
  return TRAIL_COLORS[h % TRAIL_COLORS.length];
};

const haversineMeters = (a: TrailPoint, b: TrailPoint) => {
  const R = 6_371_000;
  const toRad = (v: number) => (v * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
};

const trailDistanceMeters = (points: TrailPoint[]) => {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const d = haversineMeters(points[i - 1], points[i]);
    // Bỏ nhiễu GPS khi đứng yên, bỏ điểm nhảy vô lý (> 5km/15s).
    if (d >= 8 && d < 5000) total += d;
  }
  return total;
};

const fmtDistance = (meters: number) => (
  meters >= 1000 ? `${(meters / 1000).toFixed(2)} km` : `${Math.round(meters)} m`
);

const trailKeyOf = (lat: number, lng: number, at: number) => `${at}|${lat.toFixed(5)}|${lng.toFixed(5)}`;

/** Gộp điểm GPS mới vào vệt cũ: khử trùng theo thời gian + toạ độ, sắp tăng dần. */
const mergeTrail = (oldPoints: TrailPoint[] | undefined, rows: any[]): TrailPoint[] => {
  const map = new Map<string, TrailPoint>();
  for (const p of oldPoints || []) map.set(trailKeyOf(p.lat, p.lng, p.at), p);
  for (const r of rows) {
    const lat = Number(r?.latitude);
    const lng = Number(r?.longitude);
    let at = Date.parse(String(r?.recorded_at || r?.recordedAt || ''));
    if (!Number.isFinite(at)) at = Date.now();
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    if (lat === 0 && lng === 0) continue;
    const acc = Number(r?.accuracy_m ?? r?.accuracy);
    if (Number.isFinite(acc) && acc > 300) continue;
    map.set(trailKeyOf(lat, lng, at), { lat, lng, at });
  }
  const arr = Array.from(map.values()).sort((a, b) => a.at - b.at);
  // Giữ vệt dài nhất ~5000 điểm (≈20 giờ GPS 15 giây) để không phình bộ nhớ.
  return arr.length > 5000 ? arr.slice(-5000) : arr;
};

export interface MilkRouteAdminProps {
  currentUser: any;
  allEmployees?: any[];
  showToast?: (msg: string) => void;
}

type SubTab = 'map' | 'fleet' | 'route-changes' | 'shifts' | 'charging' | 'explanation' | 'payroll';

const MUTED = '#64748B';
const BORDER = '#E2E8F0';
const BG = '#F8FAFC';
const BRAND = '#1D4ED8';

const SHIFT_STATUS: Record<string, { text: string; fg: string; bg: string }> = {
  SCHEDULED: { text: 'Chờ chạy', fg: '#1D4ED8', bg: '#EFF6FF' },
  IN_PROGRESS: { text: 'Đang chạy', fg: '#047857', bg: '#ECFDF5' },
  CHARGING: { text: 'Đang sạc', fg: '#6D28D9', bg: '#F5F3FF' },
  RETURNING: { text: 'Về xưởng', fg: '#0369A1', bg: '#F0F9FF' },
  PAUSED: { text: 'Tạm dừng', fg: '#B45309', bg: '#FEF3C7' },
  COMPLETED: { text: 'Hoàn thành', fg: '#475569', bg: '#F1F5F9' },
  CANCELLED: { text: 'Đã hủy', fg: '#B91C1C', bg: '#FEF2F2' },
};

const TICKET_STATUS: Record<string, { text: string; fg: string; bg: string }> = {
  DRAFT: { text: 'Nháp', fg: '#475569', bg: '#F1F5F9' },
  PENDING_HR: { text: 'Chờ duyệt (bước cũ)', fg: '#B45309', bg: '#FEF3C7' },
  PENDING_DIRECTOR: { text: 'Chờ GĐ/Kế toán duyệt', fg: '#1D4ED8', bg: '#EFF6FF' },
  APPROVED: { text: 'Đã duyệt', fg: '#047857', bg: '#ECFDF5' },
  REJECTED: { text: 'Từ chối', fg: '#B91C1C', bg: '#FEF2F2' },
  USED: { text: 'Đã dùng sạc', fg: '#6D28D9', bg: '#F5F3FF' },
  EXPIRED: { text: 'Hết hạn', fg: '#64748B', bg: '#F1F5F9' },
};

const ROUTE_CHANGE_STATUS: Record<string, { text: string; fg: string; bg: string }> = {
  PENDING: { text: 'Chờ duyệt (bước cũ)', fg: '#B45309', bg: '#FEF3C7' },
  APPROVED: { text: 'Đang hiệu lực', fg: '#047857', bg: '#ECFDF5' },
  REJECTED: { text: 'Từ chối', fg: '#B91C1C', bg: '#FEF2F2' },
  CANCELLED: { text: 'Đã hủy', fg: '#64748B', bg: '#F1F5F9' },
};

const VEHICLE_STATUS: Record<string, { text: string; fg: string; bg: string }> = {
  ACTIVE: { text: 'Hoạt động', fg: '#047857', bg: '#ECFDF5' },
  MAINTENANCE: { text: 'Bảo trì', fg: '#B45309', bg: '#FEF3C7' },
  RETIRED: { text: 'Ngừng hoạt động', fg: '#B91C1C', bg: '#FEF2F2' },
};

const PAY_STATUS: Record<string, { text: string; fg: string; bg: string }> = {
  DRAFT: { text: 'Nháp', fg: '#B45309', bg: '#FEF3C7' },
  APPROVED: { text: 'Đã duyệt', fg: '#047857', bg: '#ECFDF5' },
  PAID: { text: 'Đã trả', fg: '#1D4ED8', bg: '#EFF6FF' },
};

const fmtMoney = (n: number) => Math.round(Number(n) || 0).toLocaleString('vi-VN') + 'đ';
const fmtTime = (iso?: string) => {
  if (!iso) return '—';
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Date(t).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }) : '—';
};
const fmtDay = (iso?: string) => {
  if (!iso) return '—';
  const t = Date.parse(iso.length <= 10 ? `${iso}T00:00:00` : iso);
  return Number.isFinite(t) ? new Date(t).toLocaleDateString('vi-VN') : '—';
};

/** Hôm nay theo giờ Việt Nam (YYYY-MM-DD). */
const vnDay = () => new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
/** Thứ Hai của tuần chứa `day` (YYYY-MM-DD). */
const mondayOf = (day: string) => {
  const d = new Date(`${day}T00:00:00Z`);
  const dow = d.getUTCDay(); // 0 = CN
  return new Date(d.getTime() - ((dow + 6) % 7) * 86_400_000).toISOString().slice(0, 10);
};
/** ISO → 'YYYY-MM-DDTHH:mm' theo giờ máy (dùng cho input datetime-local). */
const toLocalInput = (iso?: string) => {
  if (!iso) return '';
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const d = new Date(t);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};
const agoLabel = (iso?: string, now = Date.now()) => {
  if (!iso) return '—';
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '—';
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return `${s} giây trước`;
  if (s < 3600) return `${Math.floor(s / 60)} phút trước`;
  return `${Math.floor(s / 3600)} giờ trước`;
};
const pad2 = (n: number) => String(Math.max(0, n)).padStart(2, '0');
const fmtCountdown = (sec: number) => {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  return h > 0 ? `${h}:${pad2(Math.floor((s % 3600) / 60))}:${pad2(s % 60)}` : `${pad2(Math.floor(s / 60))}:${pad2(s % 60)}`;
};

const pill = (fg: string, bg: string, text: string) => (
  <span style={{ fontSize: '10.5px', fontWeight: 800, padding: '3px 9px', borderRadius: '999px', color: fg, backgroundColor: bg, whiteSpace: 'nowrap' }}>
    {text}
  </span>
);

/** Thẻ bọc nội dung thống nhất với phong cách admin. */
const Card: React.FC<{ children: React.ReactNode; style?: React.CSSProperties; dataFs?: boolean }> = ({ children, style, dataFs }) => (
  <div {...(dataFs ? { 'data-fs-card': '1' } : {})} style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius-md)', padding: '16px', ...style }}>
    {children}
  </div>
);

/** Bỏ dấu tiếng Việt để so khớp tên điểm dừng với chi nhánh ổn định. */
const normText = (v: any) => String(v || '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/đ/gi, 'd')
  .toLowerCase()
  .replace(/\s+/g, ' ')
  .trim();

/** Từ khoá nhận diện điểm dừng của chi nhánh (dữ liệu seed cũ chưa có branch_id). */
const BRANCH_STOP_KEYWORDS: Record<string, string[]> = {
  CN130: ['ch130', '130 van kiep'],
  CN261: ['ch261', '261 to hien thanh'],
  CN120: ['ch120', '120 hoang dieu'],
  CN111: ['ch111', '111 ton dan'],
  XUONG_SX: ['xuong san xuat', 'bui cong trung'],
  VAN_PHONG: ['tru so', 'van phong', 'dang thai mai'],
};

/**
 * Tài xế MilkRoute chỉ lấy nhân sự khối Xưởng (group XUONG hoặc chi nhánh
 * XUONG_SX). Nhân sự đã nghỉ việc (TERMINATED) không hiện trong danh sách.
 */
const isWorkshopEmployee = (e: any): boolean => {
  if (!e || e.employment_status === 'TERMINATED') return false;
  const group = String(e.group || '').trim().toUpperCase();
  const branch = String(e.default_branch_id || e.branch_id || '').trim().toUpperCase();
  return group === 'XUONG' || branch === 'XUONG_SX';
};

/** Tìm chi nhánh tương ứng với một điểm dừng lộ trình (null nếu không có). */
const findBranchForStop = (stop: any, branches: any[]): any | null => {
  if (!stop || stop.stop_type === 'CHARGING') return null;
  const bid = String(stop.branch_id || '').trim();
  if (bid) return branches.find((b: any) => String(b.id) === bid) || null;
  const hay = `${normText(stop.name)} | ${normText(stop.address)}`;
  return branches.find((b: any) => {
    const id = normText(b.id);
    if (id && hay.includes(id)) return true;
    const kws = BRANCH_STOP_KEYWORDS[String(b.id)] || [];
    return kws.some((k) => hay.includes(normText(k)));
  }) || null;
};

// ============================================================
// 1. LIVE MAP
// ============================================================
const LiveMapView: React.FC<{ showToast: (m: string) => void }> = ({ showToast }) => {
  const [vehicles, setVehicles] = useState<any[]>([]);
  const [liveShifts, setLiveShifts] = useState<any[]>([]);
  const [stops, setStops] = useState<any[]>([]);
  const [routes, setRoutes] = useState<any[]>([]);
  const [branches, setBranches] = useState<any[]>([]);
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState('');
  const [tick, setTick] = useState(0);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<any>(null);
  const markersRef = useRef<Record<string, any>>({});
  const routeLayerRef = useRef<any>(null);
  const branchLayerRef = useRef<any>(null);
  const trailLayerRef = useRef<any>(null);
  const branchesSigRef = useRef('');
  const fittedRef = useRef(false);
  /** Ca đã nạp đủ lịch sử GPS (các vòng sau chỉ nạp 300 điểm mới nhất). */
  const trailLoadedRef = useRef<Set<string>>(new Set());
  /** Vệt đường đi theo CA: shiftId -> danh sách điểm GPS đã đi qua. */
  const [trails, setTrails] = useState<Record<string, TrailPoint[]>>({});
  const [showTrail, setShowTrail] = useState(true);

  const loadLive = useCallback(async () => {
    try {
      const [vRes, sRes, bRes] = await Promise.allSettled([
        apiRequest('/ev/admin/live/vehicles'),
        apiRequest('/ev/admin/live/shifts'),
        // Toạ độ chi nhánh lấy trực tiếp từ tab Quản Lý Chi Nhánh.
        apiRequest('/admin/branches'),
      ]);
      if (vRes.status === 'fulfilled') setVehicles(Array.isArray(vRes.value) ? vRes.value : []);
      if (sRes.status === 'fulfilled') setLiveShifts(Array.isArray(sRes.value) ? sRes.value : []);
      if (bRes.status === 'fulfilled') {
        const list = Array.isArray(bRes.value) ? bRes.value : [];
        // Chỉ vẽ lại lớp chi nhánh khi cấu hình thật sự đổi (tránh nhấp nháy 10s/lần).
        const sig = JSON.stringify(list.map((b: any) => [
          b.id, b.name, b.address, b.latitude, b.longitude,
          b.radius_meters, b.map_visible, b.gps_enabled,
        ]));
        if (sig !== branchesSigRef.current) {
          branchesSigRef.current = sig;
          setBranches(list);
        }
      }
      setErr('');
    } catch (e: any) {
      setErr(e?.message || 'Không tải được dữ liệu realtime.');
    } finally {
      setLoading(false);
    }
  }, []);

  // Lộ trình + điểm dừng. Tải lại khi có realtime báo toạ độ trạm sạc/chi nhánh
  // thay đổi (trạm sạc không cố định — GPS tài xế gửi lúc bắt đầu sạc).
  const loadRouteData = useCallback(async () => {
    try {
      const rs: any = await apiRequest('/ev/admin/routes');
      const routeList = Array.isArray(rs) ? rs : [];
      setRoutes(routeList);
      const lists = await Promise.all(
        routeList.map((r: any) =>
          apiRequest(`/ev/admin/stops?routeId=${encodeURIComponent(r.route_id)}`).catch(() => []),
        ),
      );
      setStops(lists.flat().filter(Boolean));
    } catch {
      /* thiếu lộ trình vẫn chạy được map (chỉ không vẽ tuyến) */
    }
  }, []);

  useEffect(() => {
    void loadRouteData();
  }, [loadRouteData]);

  // Realtime: App.tsx phát 2 event khi backend báo chi nhánh/trạm sạc đổi toạ độ.
  useEffect(() => {
    const onStationOrBranchChanged = () => {
      void loadRouteData();
      void loadLive();
    };
    window.addEventListener('ubm:ev-station-reload', onStationOrBranchChanged);
    window.addEventListener('ubm:branches-reload', onStationOrBranchChanged);
    // Phiếu đổi lộ trình vừa được duyệt/hủy → vẽ lại tuyến theo điểm dừng mới.
    window.addEventListener('ubm:route-change-reload', onStationOrBranchChanged);
    return () => {
      window.removeEventListener('ubm:ev-station-reload', onStationOrBranchChanged);
      window.removeEventListener('ubm:branches-reload', onStationOrBranchChanged);
      window.removeEventListener('ubm:route-change-reload', onStationOrBranchChanged);
    };
  }, [loadRouteData, loadLive]);

  // Khởi tạo map 1 lần.
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const map = L.map(containerRef.current, { zoomControl: true, attributionControl: true })
      .setView([10.83, 106.75], 12);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap',
    }).addTo(map);
    mapRef.current = map;
    branchLayerRef.current = L.layerGroup().addTo(map);
    routeLayerRef.current = L.layerGroup().addTo(map);
    // Vệt đường đi nằm trên tuyến kế hoạch, dưới marker xe.
    trailLayerRef.current = L.layerGroup().addTo(map);
    // Chống "map co0" khi vừa mount (layout chưa chốt).
    const t = setTimeout(() => map.invalidateSize(), 250);
    return () => {
      clearTimeout(t);
      map.remove();
      mapRef.current = null;
      markersRef.current = {};
      routeLayerRef.current = null;
      branchLayerRef.current = null;
      trailLayerRef.current = null;
      fittedRef.current = false;
    };
  }, []);

  // Điểm dừng lộ trình LUÔN lấy toạ độ hiện tại của chi nhánh tương ứng
  // (tab Quản Lý Chi Nhánh) — kể cả dữ liệu seed cũ chưa được đồng bộ.
  const resolvedStops = useMemo(() => stops.map((s: any) => {
    const branch = findBranchForStop(s, branches);
    if (!branch) return s;
    const lat = Number(branch.latitude);
    const lng = Number(branch.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) return s;
    return { ...s, latitude: lat, longitude: lng };
  }), [stops, branches]);

  // Vẽ chi nhánh (ghim + vòng bán kính) theo cấu hình Quản Lý Chi Nhánh.
  useEffect(() => {
    const map = mapRef.current;
    const layer = branchLayerRef.current;
    if (!map || !layer) return;
    layer.clearLayers();
    branches.forEach((b: any) => {
      if (b.map_visible === false) return;
      const lat = Number(b.latitude);
      const lng = Number(b.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) return;
      const pos: [number, number] = [lat, lng];
      L.circle(pos, {
        radius: Number(b.radius_meters) || 300,
        color: '#1D4ED8',
        weight: 1.5,
        opacity: 0.55,
        fillColor: '#1D4ED8',
        fillOpacity: 0.05,
        dashArray: b.gps_enabled === false ? '2 6' : undefined,
      }).addTo(layer);
      L.marker(pos, {
        icon: L.divIcon({
          className: '',
          html: `<div style="width:18px;height:18px;border-radius:5px;background:#1D4ED8;border:2px solid #fff;box-shadow:0 2px 6px rgba(15,23,42,.45);display:flex;align-items:center;justify-content:center;color:#fff;font:900 10px/1 system-ui,sans-serif">B</div>`,
          iconSize: [18, 18],
          iconAnchor: [9, 9],
          popupAnchor: [0, -9],
        }),
      })
        .bindTooltip(
          `${b.name || b.id}${b.gps_enabled === false ? ' • GPS tắt' : ''}<br/><span style="font-weight:600">${b.address || ''}</span><br/>Bán kính ${Number(b.radius_meters) || 300}m`,
          { direction: 'top', offset: [0, -10] },
        )
        .addTo(layer);
    });
  }, [branches]);

  // Vẽ tuyến + điểm dừng (geofence).
  useEffect(() => {
    const map = mapRef.current;
    const layer = routeLayerRef.current;
    if (!map || !layer) return;
    layer.clearLayers();
    if (!resolvedStops.length) return;
    const latlngs: any[] = [];
    resolvedStops
      .slice()
      .sort((a, b) => Number(a.stop_order) - Number(b.stop_order))
      .forEach((s: any) => {
        const pos: [number, number] = [Number(s.latitude), Number(s.longitude)];
        // (0,0) = điểm sạc chưa ghim toạ độ → không vẽ để khỏi kéo bản đồ về
        // giữa đại dương (làm hỏng fitBounds của cả lộ trình).
        if (!Number.isFinite(pos[0]) || !Number.isFinite(pos[1])) return;
        if (pos[0] === 0 && pos[1] === 0) return;
        latlngs.push(pos);
        L.circle(pos, {
          radius: Number(s.geofence_radius_m) || 100,
          color: '#0F766E',
          weight: 1,
          opacity: 0.45,
          fillColor: '#0F766E',
          fillOpacity: 0.06,
          dashArray: '4 4',
        }).addTo(layer);
        L.circleMarker(pos, {
          radius: 7,
          color: '#0F766E',
          weight: 2,
          fillColor: '#FFFFFF',
          fillOpacity: 1,
        })
          .bindTooltip(`${s.stop_order}. ${s.name}`, { direction: 'top', offset: [0, -8] })
          .addTo(layer);
      });
    if (latlngs.length >= 2) {
      L.polyline(latlngs, { color: '#0F766E', weight: 3, opacity: 0.55, dashArray: '8 6' }).addTo(layer);
    }
    if (latlngs.length && !fittedRef.current) {
      fittedRef.current = true;
      map.fitBounds(L.latLngBounds(latlngs), { padding: [40, 40] });
    }
  }, [resolvedStops]);

  // -------------------- Vệt đường đi realtime --------------------
  // Ca đang chạy (kể cả đang sạc / về xưởng / tạm dừng) — mỗi ca có lịch sử GPS
  // riêng để vẽ lại đúng quãng đường xe đã đi.
  const activeShiftPairs = useMemo(() => {
    const ACTIVE = ['IN_PROGRESS', 'CHARGING', 'RETURNING', 'PAUSED'];
    const map = new Map<string, string>();
    liveShifts.forEach((s: any) => {
      if (s?.shiftId && ACTIVE.includes(String(s.status || ''))) {
        map.set(String(s.shiftId), String(s.vehicleId || ''));
      }
    });
    vehicles.forEach((v: any) => {
      if (v?.shiftId && ACTIVE.includes(String(v.shiftStatus || ''))) {
        map.set(String(v.shiftId), String(v.vehicleId || ''));
      }
    });
    return Array.from(map.entries())
      .filter(([shiftId, vehicleId]) => shiftId && vehicleId) as Array<[string, string]>;
  }, [liveShifts, vehicles]);

  /** shiftId -> vehicleId để tô màu vệt đường đúng xe. */
  const vehicleOfShift = useMemo(() => {
    const m: Record<string, string> = {};
    activeShiftPairs.forEach(([shiftId, vehicleId]) => { m[shiftId] = vehicleId; });
    return m;
  }, [activeShiftPairs]);

  /** Nạp lịch sử GPS của ca đang chạy; lần đầu 2000 điểm, sau đó 300 điểm mới. */
  const syncTrails = useCallback(async (pairs: Array<[string, string]>) => {
    for (const [shiftId] of pairs) {
      const first = !trailLoadedRef.current.has(shiftId);
      try {
        const rows: any = await apiRequest(
          `/ev/admin/live/shifts/${encodeURIComponent(shiftId)}/gps?limit=${first ? 2000 : 300}`,
        );
        if (!Array.isArray(rows)) continue;
        trailLoadedRef.current.add(shiftId);
        setTrails(prev => ({ ...prev, [shiftId]: mergeTrail(prev[shiftId], rows) }));
      } catch { /* vòng sau thử lại */ }
    }
  }, []);

  const activeShiftKey = activeShiftPairs.map(([s, v]) => `${s}:${v}`).join('|');
  useEffect(() => {
    if (!activeShiftPairs.length) return;
    void syncTrails(activeShiftPairs);
    const t = setInterval(() => void syncTrails(activeShiftPairs), 30000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeShiftKey, syncTrails]);

  // Điểm GPS realtime do App.tsx chuyển tiếp từ socket (phòng admin:live).
  useEffect(() => {
    const onGpsUpdate = (event: Event) => {
      const detail: any = (event as CustomEvent).detail;
      const d = detail?.data || detail || {};
      const shiftId = String(detail?.shiftId || '');
      const lat = Number(d.latitude);
      const lng = Number(d.longitude);
      // Chỉ vẽ điểm thuộc ca (GPS chia sẻ trước khi vào ca không có lịch sử).
      if (!shiftId || !Number.isFinite(lat) || !Number.isFinite(lng)) return;
      setTrails(prev => ({
        ...prev,
        [shiftId]: mergeTrail(prev[shiftId], [{
          latitude: lat,
          longitude: lng,
          recorded_at: d.recordedAt || new Date().toISOString(),
          accuracy_m: d.accuracy,
        }]),
      }));
    };
    window.addEventListener('ubm:ev-gps-update', onGpsUpdate as any);
    return () => window.removeEventListener('ubm:ev-gps-update', onGpsUpdate as any);
  }, []);

  // Vẽ vệt đường đi (màu theo xe, xe đang chọn đậm hơn).
  useEffect(() => {
    const layer = trailLayerRef.current;
    if (!layer) return;
    layer.clearLayers();
    if (!showTrail) return;
    Object.entries(trails).forEach(([shiftId, pts]) => {
      if (!pts || pts.length < 2) return;
      const vehicleId = vehicleOfShift[shiftId] || shiftId;
      const color = trailColorOf(vehicleId);
      const latlngs = pts.map(p => [p.lat, p.lng] as [number, number]);
      const selected = String(vehicleId) === String(selectedId);
      L.polyline(latlngs, { color, weight: selected ? 9 : 7, opacity: 0.15, lineJoin: 'round' }).addTo(layer);
      L.polyline(latlngs, { color, weight: selected ? 5 : 3.5, opacity: selected ? 0.95 : 0.7, lineJoin: 'round' }).addTo(layer);
      L.circleMarker(latlngs[0], { radius: 5, color: '#fff', weight: 2, fillColor: color, fillOpacity: 1 })
        .bindTooltip('Điểm bắt đầu ghi GPS', { direction: 'top', offset: [0, -6] })
        .addTo(layer);
    });
  }, [trails, showTrail, selectedId, vehicleOfShift]);

  /** Tổng quãng đường đã đi theo từng ca (tính từ vệt GPS). */
  const trailStats = useMemo(() => {
    const out: Record<string, { meters: number; points: number }> = {};
    Object.entries(trails).forEach(([shiftId, pts]) => {
      out[shiftId] = { meters: trailDistanceMeters(pts), points: pts.length };
    });
    return out;
  }, [trails]);

  // Đánh dấu xe realtime.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const seen = new Set<string>();
    vehicles.forEach((v: any) => {
      const id = String(v.vehicleId || '');
      const lat = Number(v.latitude);
      const lng = Number(v.longitude);
      if (!id || !Number.isFinite(lat) || !Number.isFinite(lng)) return;
      seen.add(id);
      const pos: [number, number] = [lat, lng];
      const live = liveShifts.find((s: any) => String(s.shiftId) === String(v.shiftId));
      const active = !!live || ['IN_PROGRESS', 'CHARGING', 'RETURNING'].includes(String(v.shiftStatus || ''));
      let marker = markersRef.current[id];
      if (!marker) {
        marker = L.marker(pos, { icon: vehicleDivIcon(active) }).addTo(map);
        marker.bindTooltip(String(v.licensePlate || 'Xe'), { direction: 'top', offset: [0, -14], permanent: false });
        marker.on('click', () => setSelectedId(id));
        (marker as any).__active = active;
        markersRef.current[id] = marker;
      } else {
        marker.setLatLng(pos);
        if ((marker as any).__active !== active) {
          (marker as any).__active = active;
          marker.setIcon(vehicleDivIcon(active));
        }
      }
      marker.setPopupContent(`
        <div style="font:600 12px/1.55 system-ui,sans-serif;min-width:190px">
          <strong style="font-size:13px">${v.licensePlate || 'Xe'} — ${v.driverName || '—'}</strong><br/>
          ${active ? '🟢 Đang chạy ca' : '🔵 Online • chưa vào ca'}<br/>
          🚀 Tốc độ: ${Math.round(Number(v.speed) || 0)} km/h<br/>
          🔋 Pin: ${Math.round(Number(v.battery) || 0)}%<br/>
          🛣️ Đã đi: ${fmtDistance(Number(trailStats[String(v.shiftId)]?.meters) || 0)}<br/>
          📍 GPS: ${agoLabel(v.lastUpdate)}<br/>
          ${live ? `➡️ Điểm tiếp: ${live.nextStopName || '—'} (SLA còn ${fmtCountdown(Number(live.slaRemainingSeconds) || 0)})` : ''}
        </div>`);
    });
    Object.keys(markersRef.current).forEach((id) => {
      if (!seen.has(id)) {
        map.removeLayer(markersRef.current[id]);
        delete markersRef.current[id];
      }
    });
    if (seen.size && !fittedRef.current) {
      const pts = vehicles
        .map((v: any) => [Number(v.latitude), Number(v.longitude)])
        .filter((p: any) => Number.isFinite(p[0]) && Number.isFinite(p[1]));
      if (pts.length) {
        fittedRef.current = true;
        map.fitBounds(L.latLngBounds(pts as any), { padding: [50, 50] });
      }
    }
  }, [vehicles, liveShifts, trailStats]);

  // Poll 10s + giây chạy cho nhãn "x giây trước".
  useEffect(() => {
    void loadLive();
    const a = setInterval(() => void loadLive(), 10000);
    const b = setInterval(() => setTick((n) => n + 1), 5000);
    return () => {
      clearInterval(a);
      clearInterval(b);
    };
  }, [loadLive]);
  void tick;

  const flyTo = (v: any) => {
    const map = mapRef.current;
    if (!map) return;
    setSelectedId(String(v.vehicleId));
    map.flyTo([Number(v.latitude), Number(v.longitude)], Math.max(map.getZoom(), 15), { duration: 0.6 });
    const m = markersRef.current[String(v.vehicleId)];
    if (m) m.openPopup();
  };

  const liveById = useMemo(() => {
    const m: Record<string, any> = {};
    liveShifts.forEach((s: any) => { m[String(s.shiftId)] = s; });
    return m;
  }, [liveShifts]);

  return (
    <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap', alignItems: 'stretch' }}>
      <Card style={{ flex: '1 1 520px', minWidth: '0', padding: '10px' }}>
        <div
          ref={containerRef}
          style={{ width: '100%', height: '480px', borderRadius: '8px', overflow: 'hidden', background: '#E2E8F0' }}
        />
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '8px 4px 2px', fontSize: '11.5px', color: MUTED, fontWeight: 600, flexWrap: 'wrap' }}>
          <span>🟢 xe đang chạy ca • 🔵 xe online (chưa vào ca) • 🛣️ đường xe đã đi • 🏢 chi nhánh • ⭕ geofence điểm giao</span>
          <button
            className="btn-secondary"
            style={{ marginLeft: 'auto', padding: '5px 11px', fontSize: '11.5px', fontWeight: 700 }}
            onClick={() => setShowTrail(v => !v)}
            title="Bật/tắt vệt đường đi realtime trên bản đồ"
          >
            <RouteIcon size={13} /> {showTrail ? 'Ẩn đường đi' : 'Hiện đường đi'}
          </button>
          <button className="btn-secondary" style={{ padding: '5px 11px', fontSize: '11.5px', fontWeight: 700 }} onClick={() => void loadLive()}>
            <RefreshCw size={13} /> Làm mới
          </button>
        </div>
        <div style={{ padding: '0 4px 4px', fontSize: '11px', color: MUTED, fontWeight: 600 }}>
          Toạ độ chi nhánh & điểm giao đồng bộ với tab <b>Quản Lý Chi Nhánh</b> — tự cập nhật sau mỗi 10 giây.
        </div>
      </Card>

      <Card style={{ flex: '0 1 360px', minWidth: '300px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <Gauge size={17} color={BRAND} />
          <span style={{ fontSize: '14px', fontWeight: 900, color: 'var(--text)' }}>Xe đang hoạt động</span>
          <span style={{ marginLeft: 'auto', fontSize: '11px', color: MUTED, fontWeight: 700 }}>
            {err ? '⚠️ lỗi kết nối' : loading ? 'đang tải…' : `cập nhật ${new Date().toLocaleTimeString('vi-VN')}`}
          </span>
        </div>

        {err && (
          <div style={{ fontSize: '12px', fontWeight: 700, color: '#B91C1C', backgroundColor: '#FEF2F2', border: '1px solid #FECACA', borderRadius: '8px', padding: '9px 11px' }}>
            {err}
          </div>
        )}

        {!err && vehicles.length === 0 && !loading && (
          <div style={{ fontSize: '12.5px', color: MUTED, fontWeight: 600, lineHeight: 1.7, padding: '10px 2px' }}>
            Chưa có xe nào gửi vị trí.<br />
            Xe xuất hiện ngay khi tài xế mở app (GPS gửi mỗi 15 giây) — <b>không cần bắt đầu ca</b>.
          </div>
        )}

        {vehicles.map((v: any) => {
          const live = liveById[String(v.shiftId)];
          const onShift = !!live || ['IN_PROGRESS', 'CHARGING', 'RETURNING'].includes(String(v.shiftStatus || ''));
          const isSel = selectedId === String(v.vehicleId);
          const stale = Date.now() - Date.parse(v.lastUpdate || '') > 90000;
          return (
            <button
              key={String(v.vehicleId) + String(v.shiftId)}
              onClick={() => flyTo(v)}
              style={{
                textAlign: 'left', cursor: 'pointer', padding: '10px 12px', borderRadius: '10px',
                border: `1.5px solid ${isSel ? '#0F766E' : BORDER}`,
                backgroundColor: isSel ? '#F0FDFA' : 'var(--bg)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Truck size={15} color={onShift ? '#0F766E' : '#2563EB'} />
                <span style={{ fontSize: '13px', fontWeight: 900, color: 'var(--text)' }}>{v.licensePlate || 'Xe'}</span>
                <span style={{ fontSize: '12px', color: MUTED, fontWeight: 700 }}>• {v.driverName || '—'}</span>
                <span style={{ marginLeft: 'auto' }}>
                  {stale
                    ? pill('#B45309', '#FEF3C7', 'GPS cũ')
                    : onShift
                      ? pill('#047857', '#ECFDF5', 'Đang chạy ca')
                      : pill('#1D4ED8', '#EFF6FF', 'Online')}
                </span>
              </div>
              <div style={{ display: 'flex', gap: '12px', marginTop: '6px', fontSize: '11.5px', color: MUTED, fontWeight: 700, flexWrap: 'wrap' }}>
                <span>🚀 {Math.round(Number(v.speed) || 0)} km/h</span>
                <span>🔋 {Math.round(Number(v.battery) || 0)}%</span>
                <span>🛣️ {fmtDistance(Number(trailStats[String(v.shiftId)]?.meters) || 0)}</span>
                <span>📍 {agoLabel(v.lastUpdate)}</span>
              </div>
              {live && (
                <div style={{ marginTop: '6px', fontSize: '11.5px', fontWeight: 700, color: BRAND }}>
                  ➡️ Điểm tiếp: {live.nextStopName || '—'}
                  {' • '}SLA còn <span style={{ fontVariantNumeric: 'tabular-nums' }}>{fmtCountdown(Number(live.slaRemainingSeconds) || 0)}</span>
                  {Number(live.penaltyPoints) > 0 && (
                    <span style={{ color: '#B91C1C' }}> • phạt {fmtMoney(live.penaltyAmount)}</span>
                  )}
                </div>
              )}
            </button>
          );
        })}
      </Card>
    </div>
  );
};

// ============================================================
// 2. XE & LỘ TRÌNH
// ============================================================
const FleetView: React.FC<{
  allEmployees: any[];
  showToast: (m: string) => void;
  canManage: boolean;
  /** Kế toán / Giám đốc / Admin được chỉnh thời gian di chuyển giữa các điểm. */
  canEditTiming: boolean;
}> = ({ allEmployees, showToast, canManage, canEditTiming }) => {
  const [vehicles, setVehicles] = useState<any[]>([]);
  const [routes, setRoutes] = useState<any[]>([]);
  const [stops, setStops] = useState<any[]>([]);
  const [routeId, setRouteId] = useState('');
  const [busy, setBusy] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({ license_plate: '', current_battery_pct: '100', status: 'ACTIVE', assigned_driver_id: '', notes: '' });
  // Chỉnh nhanh thời gian lộ trình giữa các điểm (SLA chặng).
  const [timingEdit, setTimingEdit] = useState(false);
  const [timingDraft, setTimingDraft] = useState<Record<string, string>>({});
  // Điểm cuối có 2 mốc riêng: có phiếu sạc / không có phiếu sạc.
  const [timingDraftWithCharging, setTimingDraftWithCharging] = useState<Record<string, string>>({});
  const [timingDraftWithoutCharging, setTimingDraftWithoutCharging] = useState<Record<string, string>>({});
  const [timingBusy, setTimingBusy] = useState(false);

  // Chỉ nhân sự khối Xưởng được chọn làm tài xế phụ trách xe.
  const workshopDrivers = useMemo(() => {
    const list = allEmployees.filter(isWorkshopEmployee);
    // Giữ tài xế đang gán (dữ liệu cũ ngoài Xưởng) để ô chọn không bị trống.
    const currentId = String(form.assigned_driver_id || '');
    if (currentId && !list.some((e: any) => String(e.employee_id) === currentId)) {
      const current = allEmployees.find((e: any) => String(e.employee_id) === currentId);
      if (current) return [...list, current];
    }
    return list;
  }, [allEmployees, form.assigned_driver_id]);

  const load = useCallback(async () => {
    try {
      const [vRes, rRes] = await Promise.allSettled([
        apiRequest('/ev/admin/vehicles'),
        apiRequest('/ev/admin/routes'),
      ]);
      const vList = vRes.status === 'fulfilled' && Array.isArray(vRes.value) ? vRes.value : [];
      const rList = rRes.status === 'fulfilled' && Array.isArray(rRes.value) ? rRes.value : [];
      setVehicles(vList);
      setRoutes(rList);
      setRouteId((cur) => cur || (rList[0]?.route_id ?? ''));
    } catch (e: any) {
      showToast(`⚠️ ${e?.message || 'Không tải được danh sách xe.'}`);
    }
  }, [showToast]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    // Đổi lộ trình → thoát chế độ chỉnh thời gian để tránh lưu nhầm sang lộ trình khác.
    setTimingEdit(false);
    setTimingDraft({});
    setTimingDraftWithCharging({});
    setTimingDraftWithoutCharging({});
    if (!routeId) { setStops([]); return; }
    // Màn cấu hình lộ trình: luôn xem điểm dừng GỐC (phiếu đổi lộ trình
    // chỉ áp dụng theo ngày/sản phẩm ở Live Map + app tài xế).
    apiRequest(`/ev/admin/stops?routeId=${encodeURIComponent(routeId)}&base=true`)
      .then((d: any) => setStops(Array.isArray(d) ? d : []))
      .catch(() => setStops([]));
  }, [routeId]);

  /** Điểm cuối có 2 mốc tùy chỉnh; các điểm khác chỉ có 1 mốc. */
  const isEndStop = (stop: any): boolean => stop?.stop_type === 'END';

  /** Số phút của chặng: lấy bản nháp khi đang chỉnh, ngược lại lấy dữ liệu đã lưu. */
  const minutesOf = (stop: any): number => {
    const raw = timingEdit ? (timingDraft[stop.stop_id] ?? stop.sla_minutes) : stop.sla_minutes;
    const v = Number(raw);
    return Number.isFinite(v) && v >= 0 ? Math.round(v) : 0;
  };

  /** Mốc điểm cuối đã lưu (chưa có 2 trường mới → lấy sla_minutes để tương thích). */
  const savedEndMinutes = (stop: any, withCharging: boolean): number => {
    const raw = withCharging ? stop.sla_minutes_with_charging : stop.sla_minutes_without_charging;
    const v = Number(raw ?? stop.sla_minutes);
    return Number.isFinite(v) && v >= 0 ? Math.round(v) : 0;
  };

  /** Số phút điểm cuối khi có phiếu sạc (đang chỉnh → lấy bản nháp). */
  const minutesWithChargingOf = (stop: any): number => {
    if (!timingEdit) return savedEndMinutes(stop, true);
    const raw = timingDraftWithCharging[stop.stop_id] ?? savedEndMinutes(stop, true);
    const v = Number(raw);
    return Number.isFinite(v) && v >= 0 ? Math.round(v) : 0;
  };

  /** Số phút điểm cuối khi không có phiếu sạc (đang chỉnh → lấy bản nháp). */
  const minutesWithoutChargingOf = (stop: any): number => {
    if (!timingEdit) return savedEndMinutes(stop, false);
    const raw = timingDraftWithoutCharging[stop.stop_id] ?? savedEndMinutes(stop, false);
    const v = Number(raw);
    return Number.isFinite(v) && v >= 0 ? Math.round(v) : 0;
  };

  /** Tổng thời gian lộ trình theo 2 trường hợp của điểm cuối. */
  const totalTimingWithoutCharging = stops.reduce(
    (sum, stop) => sum + (isEndStop(stop) ? minutesWithoutChargingOf(stop) : minutesOf(stop)), 0,
  );
  const totalTimingWithCharging = stops.reduce(
    (sum, stop) => sum + (isEndStop(stop) ? minutesWithChargingOf(stop) : minutesOf(stop)), 0,
  );
  const hasEndStop = stops.some(isEndStop);

  const beginTimingEdit = () => {
    const draft: Record<string, string> = {};
    const withCharging: Record<string, string> = {};
    const withoutCharging: Record<string, string> = {};
    stops.forEach((stop) => {
      draft[stop.stop_id] = String(minutesOf(stop));
      if (isEndStop(stop)) {
        withCharging[stop.stop_id] = String(savedEndMinutes(stop, true));
        withoutCharging[stop.stop_id] = String(savedEndMinutes(stop, false));
      }
    });
    setTimingDraft(draft);
    setTimingDraftWithCharging(withCharging);
    setTimingDraftWithoutCharging(withoutCharging);
    setTimingEdit(true);
  };

  const cancelTimingEdit = () => {
    setTimingEdit(false);
    setTimingDraft({});
    setTimingDraftWithCharging({});
    setTimingDraftWithoutCharging({});
  };

  /**
   * Lưu thời gian di chuyển giữa các điểm dừng (sla_minutes của từng chặng).
   * Mỗi chặng = thời gian tối đa tính từ lúc check-in điểm trước; điểm đầu
   * tính từ giờ xuất phát của ca. Riêng điểm cuối có 2 mốc: từ trạm sạc (ca có
   * phiếu sạc) và từ chi nhánh cuối (ca không có phiếu sạc). Kế toán / Giám đốc
   * cấu hình linh hoạt theo thực tế giao thông mà không cần tạo phiếu đổi lộ trình.
   */
  const saveTiming = async () => {
    const invalid = stops.some((stop) => {
      const raws = isEndStop(stop)
        ? [timingDraftWithCharging[stop.stop_id], timingDraftWithoutCharging[stop.stop_id]]
        : [timingDraft[stop.stop_id]];
      return raws.some((raw) => {
        const text = String(raw ?? '').trim();
        const v = Number(text);
        return text === '' || !Number.isFinite(v) || v < 0;
      });
    });
    if (invalid) return showToast('⚠️ Thời gian mỗi chặng phải là số phút ≥ 0!');

    const changes: Array<{ stop: any; body: Record<string, number>; patch: Record<string, any> }> = [];
    for (const stop of stops) {
      if (isEndStop(stop)) {
        const withCharging = minutesWithChargingOf(stop);
        const withoutCharging = minutesWithoutChargingOf(stop);
        if (withCharging !== savedEndMinutes(stop, true) || withoutCharging !== savedEndMinutes(stop, false)) {
          changes.push({
            stop,
            // sla_minutes giữ bằng mốc "không sạc" để dữ liệu cũ/consumer cũ vẫn đúng.
            body: {
              sla_minutes: withoutCharging,
              sla_minutes_with_charging: withCharging,
              sla_minutes_without_charging: withoutCharging,
            },
            patch: {
              sla_minutes: withoutCharging,
              sla_minutes_with_charging: withCharging,
              sla_minutes_without_charging: withoutCharging,
            },
          });
        }
        continue;
      }
      const minutes = minutesOf(stop);
      if (minutes !== Math.max(0, Math.round(Number(stop.sla_minutes) || 0))) {
        changes.push({ stop, body: { sla_minutes: minutes }, patch: { sla_minutes: minutes } });
      }
    }

    if (!changes.length) {
      cancelTimingEdit();
      return showToast('ℹ️ Không có thay đổi thời gian.');
    }

    setTimingBusy(true);
    try {
      for (const { stop, body, patch } of changes) {
        await apiRequest(`/ev/admin/stops/${encodeURIComponent(stop.stop_id)}`, {
          method: 'PUT',
          body: JSON.stringify(body),
        });
        setStops((list) => list.map((s) => (s.stop_id === stop.stop_id ? { ...s, ...patch } : s)));
      }
      showToast(`✅ Đã cập nhật thời gian ${changes.length} chặng.`);
      cancelTimingEdit();
    } catch (e: any) {
      showToast(`⚠️ ${e?.message || 'Cập nhật thời gian thất bại.'}`);
    } finally { setTimingBusy(false); }
  };

  const createVehicle = async () => {
    if (!form.license_plate.trim()) return showToast('⚠️ Nhập biển số xe!');
    setBusy('create');
    try {
      await apiRequest('/ev/admin/vehicles', {
        method: 'POST',
        body: JSON.stringify({
          license_plate: form.license_plate.trim(),
          current_battery_pct: Number(form.current_battery_pct) || 0,
          status: form.status,
          assigned_driver_id: form.assigned_driver_id || undefined,
          notes: form.notes || undefined,
        }),
      });
      showToast('✅ Đã thêm xe điện.');
      setForm({ license_plate: '', current_battery_pct: '100', status: 'ACTIVE', assigned_driver_id: '', notes: '' });
      setShowForm(false);
      await load();
    } catch (e: any) {
      showToast(`⚠️ ${e?.message || 'Thêm xe thất bại.'}`);
    } finally { setBusy(''); }
  };

  const setVehicleStatus = async (v: any, status: string) => {
    setBusy(v.vehicle_id);
    try {
      await apiRequest(`/ev/admin/vehicles/${encodeURIComponent(v.vehicle_id)}`, {
        method: 'PUT',
        body: JSON.stringify({ status }),
      });
      showToast(`✅ ${v.license_plate} → ${VEHICLE_STATUS[status]?.text || status}`);
      await load();
    } catch (e: any) {
      showToast(`⚠️ ${e?.message || 'Cập nhật thất bại.'}`);
    } finally { setBusy(''); }
  };

  const removeVehicle = async (v: any) => {
    if (!window.confirm(`Xóa xe ${v.license_plate}? Hành động này không hoàn tác.`)) return;
    setBusy(v.vehicle_id);
    try {
      await apiRequest(`/ev/admin/vehicles/${encodeURIComponent(v.vehicle_id)}`, { method: 'DELETE' });
      showToast('🗑️ Đã xóa xe.');
      await load();
    } catch (e: any) {
      showToast(`⚠️ ${e?.message || 'Xóa xe thất bại.'}`);
    } finally { setBusy(''); }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      {/* DANH SÁCH XE */}
      <Card dataFs>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '12px', flexWrap: 'wrap' }}>
          <Truck size={17} color={BRAND} />
          <span style={{ fontSize: '14px', fontWeight: 900, color: 'var(--text)' }}>Xe điện ({vehicles.length})</span>
          <FinFullscreenButton />
          {canManage && (
            <button className="btn-secondary" style={{ marginLeft: 'auto', padding: '6px 12px', fontSize: '12px', fontWeight: 700 }} onClick={() => setShowForm((s) => !s)}>
              {showForm ? <><ChevronUp size={14} /> Đóng</> : <><Plus size={14} /> Thêm xe</>}
            </button>
          )}
        </div>

        {showForm && canManage && (
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', padding: '11px', backgroundColor: BG, border: `1px solid ${BORDER}`, borderRadius: '10px', marginBottom: '12px', alignItems: 'flex-end' }}>
            <label style={{ fontSize: '11.5px', fontWeight: 700, color: 'var(--text)' }}>
              Biển số *
              <input value={form.license_plate} onChange={(e) => setForm((f) => ({ ...f, license_plate: e.target.value }))}
                placeholder="29H-123.45"
                style={{ display: 'block', marginTop: '3px', padding: '7px 9px', fontSize: '13px', borderRadius: '8px', border: `1px solid ${BORDER}`, width: '130px' }} />
            </label>
            <label style={{ fontSize: '11.5px', fontWeight: 700, color: 'var(--text)' }}>
              Pin (%)
              <input type="number" min={0} max={100} value={form.current_battery_pct}
                onChange={(e) => setForm((f) => ({ ...f, current_battery_pct: e.target.value }))}
                style={{ display: 'block', marginTop: '3px', padding: '7px 9px', fontSize: '13px', borderRadius: '8px', border: `1px solid ${BORDER}`, width: '90px' }} />
            </label>
            <label style={{ fontSize: '11.5px', fontWeight: 700, color: 'var(--text)' }}>
              Trạng thái
              <select value={form.status} onChange={(e) => setForm((f) => ({ ...f, status: e.target.value }))}
                style={{ display: 'block', marginTop: '3px', padding: '7px 9px', fontSize: '13px', borderRadius: '8px', border: `1px solid ${BORDER}` }}>
                <option value="ACTIVE">Hoạt động</option>
                <option value="MAINTENANCE">Bảo trì</option>
                <option value="RETIRED">Ngừng hoạt động</option>
              </select>
            </label>
            <label style={{ fontSize: '11.5px', fontWeight: 700, color: 'var(--text)' }}>
              Tài xế phụ trách (khối Xưởng)
              <select value={form.assigned_driver_id} onChange={(e) => setForm((f) => ({ ...f, assigned_driver_id: e.target.value }))}
                style={{ display: 'block', marginTop: '3px', padding: '7px 9px', fontSize: '13px', borderRadius: '8px', border: `1px solid ${BORDER}`, maxWidth: '210px' }}>
                <option value="">— Chưa gán —</option>
                {workshopDrivers.map((e: any) => (
                  <option key={e.employee_id} value={e.employee_id}>{e.full_name} ({e.employee_code || e.employee_id})</option>
                ))}
              </select>
              {workshopDrivers.length === 0 && (
                <div style={{ fontSize: '11px', fontWeight: 700, color: '#B45309', marginTop: '4px', maxWidth: '210px' }}>
                  Chưa có nhân sự khối Xưởng. Thêm nhân sự với Khối = Xưởng ở tab Nhân sự trước.
                </div>
              )}
            </label>
            <button className="btn-primary" disabled={busy === 'create'} onClick={createVehicle}
              style={{ padding: '8px 16px', fontSize: '13px', fontWeight: 800 }}>
              {busy === 'create' ? 'Đang lưu…' : 'Lưu xe'}
            </button>
          </div>
        )}

        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12.5px' }}>
            <thead>
              <tr style={{ textAlign: 'left', color: MUTED, fontSize: '11px', textTransform: 'uppercase', letterSpacing: '0.4px' }}>
                <th style={{ padding: '8px 10px' }}>Biển số</th>
                <th style={{ padding: '8px 10px' }}>Tài xế</th>
                <th style={{ padding: '8px 10px' }}>Pin</th>
                <th style={{ padding: '8px 10px' }}>Trạng thái</th>
                <th style={{ padding: '8px 10px', textAlign: 'right' }}>Thao tác</th>
              </tr>
            </thead>
            <tbody>
              {vehicles.map((v: any) => {
                const st = VEHICLE_STATUS[v.status] || VEHICLE_STATUS.ACTIVE;
                const driver = allEmployees.find((e: any) => e.employee_id === v.assigned_driver_id);
                const pct = Number(v.current_battery_pct) || 0;
                return (
                  <tr key={v.vehicle_id} style={{ borderTop: `1px solid ${BORDER}` }}>
                    <td style={{ padding: '10px', fontWeight: 800, color: 'var(--text)' }}>{v.license_plate}</td>
                    <td style={{ padding: '10px', color: driver ? 'var(--text)' : MUTED, fontWeight: 600 }}>
                      {driver ? driver.full_name : (v.assigned_driver_id || '— chưa gán')}
                    </td>
                    <td style={{ padding: '10px', minWidth: '130px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '7px' }}>
                        <div style={{ flex: 1, height: '7px', backgroundColor: '#E2E8F0', borderRadius: '999px', overflow: 'hidden' }}>
                          <div style={{ width: `${Math.min(100, pct)}%`, height: '100%', background: pct > 40 ? '#0F766E' : pct > 15 ? '#D97706' : '#DC2626' }} />
                        </div>
                        <span style={{ fontSize: '11.5px', fontWeight: 800, color: 'var(--text)', fontVariantNumeric: 'tabular-nums' }}>{pct}%</span>
                      </div>
                    </td>
                    <td style={{ padding: '10px' }}>{pill(st.fg, st.bg, st.text)}</td>
                    <td style={{ padding: '10px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                      {canManage && (
                        <>
                          <select
                            value={v.status}
                            disabled={busy === v.vehicle_id}
                            onChange={(e) => setVehicleStatus(v, e.target.value)}
                            style={{ padding: '5px 7px', fontSize: '11.5px', borderRadius: '7px', border: `1px solid ${BORDER}`, marginRight: '7px', fontWeight: 700 }}
                          >
                            <option value="ACTIVE">Hoạt động</option>
                            <option value="MAINTENANCE">Bảo trì</option>
                            <option value="RETIRED">Ngừng</option>
                          </select>
                          <button className="btn-secondary" disabled={busy === v.vehicle_id}
                            onClick={() => removeVehicle(v)}
                            style={{ padding: '5px 10px', fontSize: '11.5px', fontWeight: 700, color: '#B91C1C' }}>
                            <XCircle size={13} /> Xóa
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
              {!vehicles.length && (
                <tr><td colSpan={5} style={{ padding: '22px', textAlign: 'center', color: MUTED, fontWeight: 600 }}>
                  Chưa có xe điện nào. Bấm “Thêm xe” để đăng ký xe đầu tiên.
                </td></tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {/* LỘ TRÌNH & ĐIỂM DỪNG */}
      <Card>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '12px', flexWrap: 'wrap' }}>
          <RouteIcon size={17} color="#0F766E" />
          <span style={{ fontSize: '14px', fontWeight: 900, color: 'var(--text)' }}>Lộ trình & điểm giao</span>
          <select value={routeId} onChange={(e) => setRouteId(e.target.value)}
            style={{ marginLeft: 'auto', padding: '6px 9px', fontSize: '12.5px', fontWeight: 700, borderRadius: '8px', border: `1px solid ${BORDER}` }}>
            {routes.map((r: any) => <option key={r.route_id} value={r.route_id}>{r.name}</option>)}
            {!routes.length && <option value="">— Chưa có lộ trình —</option>}
          </select>
          {canEditTiming && stops.length > 0 && (
            <button
              className={timingEdit ? 'btn-secondary' : 'btn-primary'}
              disabled={timingBusy}
              onClick={() => (timingEdit ? cancelTimingEdit() : beginTimingEdit())}
              style={{ padding: '6px 12px', fontSize: '12px', fontWeight: 800, whiteSpace: 'nowrap' }}
            >
              {timingEdit ? <><XCircle size={13} /> Hủy chỉnh</> : <><CalendarClock size={13} /> Sửa thời gian</>}
            </button>
          )}
        </div>
        {routes.find((r: any) => r.route_id === routeId)?.description && (
          <div style={{ fontSize: '12px', color: MUTED, fontWeight: 600, marginBottom: '10px', lineHeight: 1.6 }}>
            {routes.find((r: any) => r.route_id === routeId)?.description}
          </div>
        )}
        {stops.length > 0 && (
          <div style={{ marginBottom: '10px', padding: '8px 11px', backgroundColor: '#F0FDFA', border: '1px solid #99F6E4', borderRadius: '9px', fontSize: '11.5px', fontWeight: 700, color: '#0F766E', lineHeight: 1.7 }}>
            ⏱️ <b>Thời gian lộ trình:</b> mỗi điểm là thời gian di chuyển tối đa tính từ lúc check-in điểm trước
            (điểm đầu tính từ giờ xuất phát). Riêng <b>điểm cuối</b> có 2 mốc: <b>từ trạm sạc về</b> khi ca có phiếu sạc
            và <b>từ chi nhánh cuối về</b> khi ca không có phiếu sạc. {canEditTiming
              ? 'Kế toán / Giám đốc bấm “Sửa thời gian” để điều chỉnh linh hoạt theo thực tế.'
              : 'Liên hệ Kế toán / Giám đốc để điều chỉnh thời gian.'}
            {' '}Nếu đang có phiếu đổi lộ trình hiệu lực, thời gian trên phiếu được ưu tiên.
          </div>
        )}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {stops.map((s: any, idx: number) => (
            <div key={s.stop_id} style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '9px 11px', border: `1px solid ${BORDER}`, borderRadius: '10px', backgroundColor: 'var(--bg)' }}>
              <span style={{ width: '24px', height: '24px', flexShrink: 0, borderRadius: '999px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: '11px', fontWeight: 900, backgroundColor: '#0F766E', color: '#fff' }}>
                {s.stop_order}
              </span>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontSize: '13px', fontWeight: 800, color: 'var(--text)' }}>
                  {s.name}
                  {!s.is_mandatory && <span style={{ fontSize: '9.5px', fontWeight: 800, padding: '1px 6px', borderRadius: '999px', backgroundColor: '#F1F5F9', color: MUTED, marginLeft: '6px' }}>TÙY CHỌN</span>}
                  {s.stop_type === 'CHARGING' && <span style={{ fontSize: '9.5px', fontWeight: 800, padding: '1px 6px', borderRadius: '999px', backgroundColor: '#F5F3FF', color: '#6D28D9', marginLeft: '6px' }}>TRẠM SẠC</span>}
                </div>
                <div style={{ fontSize: '11px', color: MUTED, fontWeight: 600, marginTop: '2px' }}>
                  {s.address ? `${s.address} • ` : ''}
                  geofence {s.geofence_radius_m}m • {Number(s.latitude).toFixed(5)}, {Number(s.longitude).toFixed(5)}
                </div>
              </div>
              {timingEdit ? (
                isEndStop(s) ? (
                  <div style={{ display: 'inline-flex', alignItems: 'flex-end', gap: '8px', flexWrap: 'wrap', flexShrink: 0 }}>
                    <label style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'center', gap: '3px', fontSize: '10.5px', fontWeight: 700, color: MUTED }}
                      title="Thời gian tối đa từ trạm sạc về điểm cuối khi ca có phiếu sạc">
                      <span>🔌 Từ trạm sạc (phút)</span>
                      <input
                        type="number" min={0} step={1}
                        value={timingDraftWithCharging[s.stop_id] ?? String(minutesWithChargingOf(s))}
                        onChange={(e) => setTimingDraftWithCharging((d) => ({ ...d, [s.stop_id]: e.target.value }))}
                        style={{ width: '76px', padding: '4px 6px', fontSize: '12px', fontWeight: 800, textAlign: 'center', borderRadius: '7px', border: `1px solid #5EEAD4` }}
                      />
                    </label>
                    <label style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'center', gap: '3px', fontSize: '10.5px', fontWeight: 700, color: MUTED }}
                      title="Thời gian tối đa từ chi nhánh cuối về điểm cuối khi ca không có phiếu sạc">
                      <span>🏬 Từ chi nhánh (phút)</span>
                      <input
                        type="number" min={0} step={1}
                        value={timingDraftWithoutCharging[s.stop_id] ?? String(minutesWithoutChargingOf(s))}
                        onChange={(e) => setTimingDraftWithoutCharging((d) => ({ ...d, [s.stop_id]: e.target.value }))}
                        style={{ width: '76px', padding: '4px 6px', fontSize: '12px', fontWeight: 800, textAlign: 'center', borderRadius: '7px', border: `1px solid #5EEAD4` }}
                      />
                    </label>
                  </div>
                ) : (
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '10.5px', fontWeight: 700, color: MUTED, flexShrink: 0 }}
                    title={idx === 0 ? 'Thời gian từ lúc xuất phát đến điểm này' : 'Thời gian di chuyển từ điểm trước đến điểm này'}>
                    <span>{idx === 0 ? 'Từ xuất phát' : 'Từ điểm trước'}</span>
                    <input
                      type="number" min={0} step={1}
                      value={timingDraft[s.stop_id] ?? String(minutesOf(s))}
                      onChange={(e) => setTimingDraft((d) => ({ ...d, [s.stop_id]: e.target.value }))}
                      style={{ width: '68px', padding: '4px 6px', fontSize: '12px', fontWeight: 800, textAlign: 'center', borderRadius: '7px', border: `1px solid #5EEAD4` }}
                    />
                    <span>phút</span>
                  </label>
                )
              ) : (
                isEndStop(s) ? (
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', justifyContent: 'flex-end', flexShrink: 0 }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '3px 9px', borderRadius: '999px', backgroundColor: '#F5F3FF', color: '#6D28D9', fontSize: '11px', fontWeight: 800, whiteSpace: 'nowrap' }}
                      title="Thời gian tối đa từ trạm sạc về điểm cuối khi ca có phiếu sạc">
                      🔌 Trạm sạc: {minutesWithChargingOf(s)} phút
                    </span>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '3px 9px', borderRadius: '999px', backgroundColor: '#F0FDFA', color: '#0F766E', fontSize: '11px', fontWeight: 800, whiteSpace: 'nowrap' }}
                      title="Thời gian tối đa từ chi nhánh cuối về điểm cuối khi ca không có phiếu sạc">
                      <Gauge size={12} /> Từ chi nhánh: {minutesWithoutChargingOf(s)} phút
                    </span>
                  </div>
                ) : (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '3px 9px', borderRadius: '999px', backgroundColor: '#F0FDFA', color: '#0F766E', fontSize: '11px', fontWeight: 800, whiteSpace: 'nowrap', flexShrink: 0 }}
                    title={idx === 0 ? 'Thời gian từ lúc xuất phát đến điểm này' : 'Thời gian di chuyển từ điểm trước đến điểm này'}>
                    <Gauge size={12} /> {minutesOf(s)} phút
                  </span>
                )
              )}
              {s.stop_type === 'START' || s.stop_type === 'END'
                ? pill('#0369A1', '#F0F9FF', s.stop_type === 'START' ? 'XUẤT PHÁT' : 'KẾT THÚC')
                : pill('#475569', '#F1F5F9', 'GIAO HÀNG')}
            </div>
          ))}
          {!stops.length && (
            <div style={{ fontSize: '12.5px', color: MUTED, fontWeight: 600, padding: '12px 2px' }}>
              Chưa có điểm dừng cho lộ trình này (dữ liệu seed sẽ tự tạo khi backend khởi động).
            </div>
          )}
        </div>
        {stops.length > 0 && (
          <div style={{ marginTop: '12px', display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', padding: '10px 12px', backgroundColor: timingEdit ? '#F0FDFA' : BG, border: `1px solid ${timingEdit ? '#5EEAD4' : BORDER}`, borderRadius: '10px' }}>
            <span style={{ fontSize: '12.5px', fontWeight: 800, color: 'var(--text)' }}>
              ⏱️ Tổng thời gian dự kiến cả lộ trình:{' '}
              {hasEndStop ? (
                <>
                  <span style={{ color: '#0F766E' }}>không sạc {totalTimingWithoutCharging} phút</span>
                  {' • '}
                  <span style={{ color: '#6D28D9' }}>có sạc {totalTimingWithCharging} phút</span>
                </>
              ) : (
                <span style={{ color: '#0F766E' }}>{totalTimingWithoutCharging} phút</span>
              )}
            </span>
            <span style={{ fontSize: '11px', color: MUTED, fontWeight: 600 }}>
              {timingEdit
                ? 'Thời gian mỗi chặng tính từ lúc check-in điểm trước; điểm cuối tính từ trạm sạc hoặc chi nhánh cuối.'
                : 'Thời gian được áp dụng cho SLA và cảnh báo trễ trên Live Map + app tài xế.'}
            </span>
            {timingEdit && (
              <div style={{ marginLeft: 'auto', display: 'flex', gap: '7px', flexWrap: 'wrap' }}>
                <button className="btn-primary" disabled={timingBusy} onClick={saveTiming}
                  style={{ padding: '6px 14px', fontSize: '12px', fontWeight: 800 }}>
                  {timingBusy ? 'Đang lưu…' : 'Lưu thời gian'}
                </button>
                <button className="btn-secondary" disabled={timingBusy} onClick={cancelTimingEdit}
                  style={{ padding: '6px 12px', fontSize: '12px', fontWeight: 800 }}>
                  Hủy
                </button>
              </div>
            )}
          </div>
        )}
      </Card>
    </div>
  );
};

// ============================================================
// 3. CA VẬN CHUYỂN
// ============================================================
const ShiftsView: React.FC<{ allEmployees: any[]; showToast: (m: string) => void; canManage: boolean }> = ({
  allEmployees, showToast, canManage,
}) => {
  const [items, setItems] = useState<any[]>([]);
  const [vehicles, setVehicles] = useState<any[]>([]);
  const [routes, setRoutes] = useState<any[]>([]);
  const [statusF, setStatusF] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [busy, setBusy] = useState('');
  const [openId, setOpenId] = useState('');
  const [detail, setDetail] = useState<any>(null);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({
    route_id: '', driver_id: '', vehicle_id: '', shift_date: '',
    planned_start_at: '', planned_end_at: '', product_name: '', notes: '',
  });
  /** Đang sửa ca nào (rỗng = đang tạo ca mới). */
  const [editId, setEditId] = useState('');
  const [showWeek, setShowWeek] = useState(false);
  const [weekForm, setWeekForm] = useState({
    week_start: mondayOf(vnDay()), driver_id: '', route_id: '',
    start_time: '08:00', end_time: '14:00',
  });
  // Chặn gọi chồng khi filter đổi nhanh / realtime dội nhiều sự kiện.
  const inflightRef = useRef(false);

  // Ca vận chuyển chỉ chọn tài xế thuộc khối Xưởng.
  const workshopDrivers = useMemo(() => allEmployees.filter(isWorkshopEmployee), [allEmployees]);

  const load = useCallback(async () => {
    if (inflightRef.current) return;
    inflightRef.current = true;
    setBusy('load');
    try {
      const qs = new URLSearchParams({ limit: '100' });
      if (statusF) qs.set('status', statusF);
      if (dateFrom) qs.set('date_from', dateFrom);
      if (dateTo) qs.set('date_to', dateTo);
      const [sRes, vRes, rRes] = await Promise.allSettled([
        apiRequest(`/ev/admin/shifts?${qs.toString()}`),
        apiRequest('/ev/admin/vehicles'),
        apiRequest('/ev/admin/routes'),
      ]);
      if (sRes.status === 'fulfilled') setItems((sRes.value as any)?.items || []);
      if (vRes.status === 'fulfilled' && Array.isArray(vRes.value)) setVehicles(vRes.value);
      if (rRes.status === 'fulfilled' && Array.isArray(rRes.value)) {
        setRoutes(rRes.value);
        const firstRouteId = rRes.value[0]?.route_id || '';
        // Không tạo object form mới nếu route_id không đổi (tránh re-render thừa).
        setForm((f) => (f.route_id || !firstRouteId ? f : { ...f, route_id: firstRouteId }));
        setWeekForm((f) => (f.route_id || !firstRouteId ? f : { ...f, route_id: firstRouteId }));
      }
    } catch (e: any) {
      showToast(`⚠️ ${e?.message || 'Không tải được danh sách ca.'}`);
    } finally { inflightRef.current = false; setBusy(''); }
  }, [statusF, dateFrom, dateTo, showToast]);

  useEffect(() => { void load(); }, [load]);

  const openDetail = async (s: any) => {
    const id = String(s.shift_id);
    if (openId === id) { setOpenId(''); setDetail(null); return; }
    setOpenId(id); setDetail(null);
    try {
      const d: any = await apiRequest(`/ev/admin/shifts/${encodeURIComponent(id)}`);
      setDetail(d);
    } catch (e: any) {
      showToast(`⚠️ ${e?.message || 'Không tải được chi tiết ca.'}`);
      setOpenId('');
    }
  };

  const resetForm = () => {
    setEditId('');
    setForm((f) => ({
      ...f, driver_id: '', vehicle_id: '', shift_date: '', planned_start_at: '', planned_end_at: '', product_name: '', notes: '',
    }));
  };

  const openEdit = (s: any) => {
    setEditId(String(s.shift_id));
    setForm({
      route_id: String(s.route_id || ''),
      driver_id: String(s.driver_id || ''),
      vehicle_id: String(s.vehicle_id || ''),
      shift_date: String(s.shift_date || '').slice(0, 10),
      planned_start_at: toLocalInput(s.planned_start_at),
      planned_end_at: toLocalInput(s.planned_end_at),
      product_name: String(s.product_name || ''),
      notes: String(s.notes || ''),
    });
    setShowWeek(false);
    setShowForm(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const saveShift = async () => {
    if (!form.route_id || !form.driver_id || !form.vehicle_id || !form.shift_date || !form.planned_start_at) {
      return showToast('⚠️ Điền đủ: lộ trình, tài xế, xe, ngày ca và giờ bắt đầu!');
    }
    setBusy(editId ? 'edit' : 'create');
    try {
      const body: any = {
        route_id: form.route_id,
        driver_id: form.driver_id,
        vehicle_id: form.vehicle_id,
        shift_date: form.shift_date,
        planned_start_at: new Date(form.planned_start_at).toISOString(),
        product_name: form.product_name.trim() || undefined,
        notes: form.notes || undefined,
      };
      if (form.planned_end_at) body.planned_end_at = new Date(form.planned_end_at).toISOString();
      if (editId) {
        await apiRequest(`/ev/admin/shifts/${encodeURIComponent(editId)}`, {
          method: 'PUT',
          body: JSON.stringify(body),
        });
        showToast('✅ Đã cập nhật ca — tài xế thấy giờ mới ngay.');
      } else {
        await apiRequest('/ev/admin/shifts', { method: 'POST', body: JSON.stringify(body) });
        showToast('✅ Đã tạo ca vận chuyển — tài xế thấy ca trong app ngay.');
      }
      setShowForm(false);
      resetForm();
      await load();
    } catch (e: any) {
      showToast(`⚠️ ${e?.message || (editId ? 'Cập nhật ca thất bại.' : 'Tạo ca thất bại.')}`);
    } finally { setBusy(''); }
  };

  /** Tạo ca cho cả tuần: 08:00–14:00, T2→CN, bỏ qua ngày đã có ca. */
  const generateWeek = async () => {
    if (!weekForm.route_id) return showToast('⚠️ Chọn lộ trình trước khi tạo ca tuần!');
    setBusy('week');
    try {
      const r: any = await apiRequest('/ev/admin/shifts/generate-week', {
        method: 'POST',
        body: JSON.stringify({
          week_start: weekForm.week_start || undefined,
          driver_ids: weekForm.driver_id ? [weekForm.driver_id] : undefined,
          route_id: weekForm.route_id,
          start_time: weekForm.start_time || '08:00',
          end_time: weekForm.end_time || '14:00',
        }),
      });
      const created = Number(r?.created?.length || 0);
      const skipped = Number(r?.skipped?.length || 0);
      const reasons = Array.isArray(r?.skipped)
        ? Array.from(new Set(r.skipped.map((x: any) => String(x.reason || '').split(':')[0]))).slice(0, 3)
        : [];
      showToast(
        created > 0
          ? `✅ Đã tạo ${created} ca cho tuần ${fmtDay(r.week_start)} → ${fmtDay(r.week_end)}${skipped ? ` • bỏ qua ${skipped} (${reasons.join(', ')})` : ''}`
          : `ℹ️ Không có ca mới — ${skipped} mục bị bỏ qua${reasons.length ? ` (${reasons.join(', ')})` : ''}.`,
      );
      setShowWeek(false);
      await load();
    } catch (e: any) {
      showToast(`⚠️ ${e?.message || 'Tạo ca tuần thất bại.'}`);
    } finally { setBusy(''); }
  };

  const setStatus = async (s: any, status: string) => {
    setBusy(s.shift_id);
    try {
      await apiRequest(`/ev/admin/shifts/${encodeURIComponent(s.shift_id)}`, {
        method: 'PUT', body: JSON.stringify({ status }),
      });
      showToast(`✅ Ca ${fmtDay(s.shift_date)} → ${SHIFT_STATUS[status]?.text || status}`);
      await load();
    } catch (e: any) {
      showToast(`⚠️ ${e?.message || 'Cập nhật ca thất bại.'}`);
    } finally { setBusy(''); }
  };

  const removeShift = async (s: any) => {
    if (!window.confirm(`Xóa ca ${fmtDay(s.shift_date)} của tài xế?`)) return;
    setBusy(s.shift_id);
    try {
      await apiRequest(`/ev/admin/shifts/${encodeURIComponent(s.shift_id)}`, { method: 'DELETE' });
      showToast('🗑️ Đã xóa ca.');
      await load();
    } catch (e: any) {
      showToast(`⚠️ ${e?.message || 'Xóa ca thất bại.'}`);
    } finally { setBusy(''); }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <Card>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '12px' }}>
          <CalendarClock size={17} color={BRAND} />
          <span style={{ fontSize: '14px', fontWeight: 900, color: 'var(--text)' }}>Ca vận chuyển ({items.length})</span>
          <div style={{ marginLeft: 'auto', display: 'flex', gap: '7px', flexWrap: 'wrap', alignItems: 'center' }}>
            <select value={statusF} onChange={(e) => setStatusF(e.target.value)}
              style={{ padding: '6px 8px', fontSize: '12px', fontWeight: 700, borderRadius: '8px', border: `1px solid ${BORDER}` }}>
              <option value="">Mọi trạng thái</option>
              {Object.keys(SHIFT_STATUS).map((k) => <option key={k} value={k}>{SHIFT_STATUS[k].text}</option>)}
            </select>
            <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)}
              style={{ padding: '6px 8px', fontSize: '12px', fontWeight: 700, borderRadius: '8px', border: `1px solid ${BORDER}` }} />
            <input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)}
              style={{ padding: '6px 8px', fontSize: '12px', fontWeight: 700, borderRadius: '8px', border: `1px solid ${BORDER}` }} />
            <button className="btn-secondary" onClick={() => void load()} disabled={busy === 'load'}
              style={{ padding: '6px 11px', fontSize: '12px', fontWeight: 700 }}>
              <RefreshCw size={13} /> Tải lại
            </button>
            {canManage && (
              <button className="btn-secondary" onClick={() => { setShowWeek((s) => !s); setShowForm(false); }}
                style={{ padding: '6px 12px', fontSize: '12px', fontWeight: 800 }}>
                {showWeek ? <><ChevronUp size={14} /> Đóng</> : <><CalendarClock size={14} /> Tạo ca tuần</>}
              </button>
            )}
            {canManage && (
              <button className="btn-primary" onClick={() => { setShowForm((s) => !s); setShowWeek(false); if (showForm) resetForm(); else setEditId(''); }}
                style={{ padding: '6px 13px', fontSize: '12px', fontWeight: 800 }}>
                {showForm ? <><ChevronUp size={14} /> Đóng</> : <><Plus size={14} /> Tạo ca</>}
              </button>
            )}
          </div>
        </div>

        {showForm && canManage && (
          <div style={{ padding: '12px', backgroundColor: BG, border: `1px solid ${editId ? '#93C5FD' : BORDER}`, borderRadius: '10px', marginBottom: '12px' }}>
            <div style={{ fontSize: '12.5px', fontWeight: 900, color: 'var(--text)', marginBottom: '9px' }}>
              {editId ? `Sửa ca ${fmtDay(form.shift_date)} — cập nhật lại đúng ngày này` : 'Tạo ca vận chuyển mới'}
            </div>
            <div style={{ display: 'flex', gap: '9px', flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <label style={{ fontSize: '11.5px', fontWeight: 700, color: 'var(--text)' }}>
              Ngày ca *
              <input type="date" value={form.shift_date} onChange={(e) => setForm((f) => ({ ...f, shift_date: e.target.value }))}
                style={{ display: 'block', marginTop: '3px', padding: '7px 9px', fontSize: '13px', borderRadius: '8px', border: `1px solid ${BORDER}` }} />
            </label>
            <label style={{ fontSize: '11.5px', fontWeight: 700, color: 'var(--text)' }}>
              Giờ bắt đầu *
              <input type="datetime-local" value={form.planned_start_at} onChange={(e) => setForm((f) => ({ ...f, planned_start_at: e.target.value }))}
                style={{ display: 'block', marginTop: '3px', padding: '7px 9px', fontSize: '13px', borderRadius: '8px', border: `1px solid ${BORDER}` }} />
            </label>
            <label style={{ fontSize: '11.5px', fontWeight: 700, color: 'var(--text)' }}>
              Giờ dự kiến kết thúc
              <input type="datetime-local" value={form.planned_end_at} onChange={(e) => setForm((f) => ({ ...f, planned_end_at: e.target.value }))}
                style={{ display: 'block', marginTop: '3px', padding: '7px 9px', fontSize: '13px', borderRadius: '8px', border: `1px solid ${BORDER}` }} />
            </label>
            <label style={{ fontSize: '11.5px', fontWeight: 700, color: 'var(--text)' }}>
              Lộ trình *
              <select value={form.route_id} onChange={(e) => setForm((f) => ({ ...f, route_id: e.target.value }))}
                style={{ display: 'block', marginTop: '3px', padding: '7px 9px', fontSize: '13px', borderRadius: '8px', border: `1px solid ${BORDER}` }}>
                {routes.map((r: any) => <option key={r.route_id} value={r.route_id}>{r.name}</option>)}
              </select>
            </label>
            <label style={{ fontSize: '11.5px', fontWeight: 700, color: 'var(--text)' }}>
              Sản phẩm
              <input value={form.product_name} onChange={(e) => setForm((f) => ({ ...f, product_name: e.target.value }))}
                placeholder="VD: Sữa tươi 100%"
                style={{ display: 'block', marginTop: '3px', padding: '7px 9px', fontSize: '13px', borderRadius: '8px', border: `1px solid ${BORDER}`, width: '170px' }} />
            </label>
            <label style={{ fontSize: '11.5px', fontWeight: 700, color: 'var(--text)' }}>
              Tài xế (khối Xưởng) *
              <select value={form.driver_id} onChange={(e) => setForm((f) => ({ ...f, driver_id: e.target.value }))}
                style={{ display: 'block', marginTop: '3px', padding: '7px 9px', fontSize: '13px', borderRadius: '8px', border: `1px solid ${BORDER}`, maxWidth: '210px' }}>
                <option value="">— Chọn tài xế —</option>
                {workshopDrivers.map((e: any) => (
                  <option key={e.employee_id} value={e.employee_id}>{e.full_name} ({e.employee_code || e.employee_id})</option>
                ))}
              </select>
              {workshopDrivers.length === 0 && (
                <div style={{ fontSize: '11px', fontWeight: 700, color: '#B45309', marginTop: '4px', maxWidth: '210px' }}>
                  Chưa có nhân sự khối Xưởng. Thêm nhân sự với Khối = Xưởng ở tab Nhân sự trước.
                </div>
              )}
            </label>
            <label style={{ fontSize: '11.5px', fontWeight: 700, color: 'var(--text)' }}>
              Xe *
              <select value={form.vehicle_id} onChange={(e) => setForm((f) => ({ ...f, vehicle_id: e.target.value }))}
                style={{ display: 'block', marginTop: '3px', padding: '7px 9px', fontSize: '13px', borderRadius: '8px', border: `1px solid ${BORDER}` }}>
                <option value="">— Chọn xe —</option>
                {vehicles.map((v: any) => <option key={v.vehicle_id} value={v.vehicle_id}>{v.license_plate}</option>)}
              </select>
            </label>
            <button className="btn-primary" disabled={busy === 'create' || busy === 'edit'} onClick={() => void saveShift()}
              style={{ padding: '8px 16px', fontSize: '13px', fontWeight: 800 }}>
              {busy === 'edit' ? 'Đang lưu…' : busy === 'create' ? 'Đang tạo…' : editId ? 'Lưu thay đổi' : 'Tạo ca'}
            </button>
            <button className="btn-secondary" onClick={() => { setShowForm(false); resetForm(); }}
              style={{ padding: '8px 14px', fontSize: '13px', fontWeight: 800 }}>
              Hủy
            </button>
            </div>
          </div>
        )}

        {showWeek && canManage && (
          <div style={{ padding: '12px', backgroundColor: BG, border: `1px solid ${BORDER}`, borderRadius: '10px', marginBottom: '12px' }}>
            <div style={{ fontSize: '12.5px', fontWeight: 900, color: 'var(--text)', marginBottom: '8px' }}>
              Tạo ca tự động cả tuần — mặc định 08:00 → 14:00, Thứ 2 → Chủ nhật
            </div>
            <div style={{ fontSize: '11.5px', color: MUTED, fontWeight: 600, marginBottom: '10px', lineHeight: 1.6 }}>
              Ngày đã có ca sẽ được giữ nguyên (kể cả ca đã sửa tay), hệ thống chỉ bổ sung ngày còn thiếu.
              Tài xế chưa gán xe sẽ bị bỏ qua.
            </div>
            <div style={{ display: 'flex', gap: '9px', flexWrap: 'wrap', alignItems: 'flex-end' }}>
              <label style={{ fontSize: '11.5px', fontWeight: 700, color: 'var(--text)' }}>
                Tuần chứa ngày
                <input type="date" value={weekForm.week_start} onChange={(e) => setWeekForm((f) => ({ ...f, week_start: e.target.value }))}
                  style={{ display: 'block', marginTop: '3px', padding: '7px 9px', fontSize: '13px', borderRadius: '8px', border: `1px solid ${BORDER}` }} />
              </label>
              <label style={{ fontSize: '11.5px', fontWeight: 700, color: 'var(--text)' }}>
                Tài xế
                <select value={weekForm.driver_id} onChange={(e) => setWeekForm((f) => ({ ...f, driver_id: e.target.value }))}
                  style={{ display: 'block', marginTop: '3px', padding: '7px 9px', fontSize: '13px', borderRadius: '8px', border: `1px solid ${BORDER}`, maxWidth: '230px' }}>
                  <option value="">Tất cả tài xế khối Xưởng</option>
                  {workshopDrivers.map((e: any) => (
                    <option key={e.employee_id} value={e.employee_id}>{e.full_name} ({e.employee_code || e.employee_id})</option>
                  ))}
                </select>
              </label>
              <label style={{ fontSize: '11.5px', fontWeight: 700, color: 'var(--text)' }}>
                Lộ trình *
                <select value={weekForm.route_id} onChange={(e) => setWeekForm((f) => ({ ...f, route_id: e.target.value }))}
                  style={{ display: 'block', marginTop: '3px', padding: '7px 9px', fontSize: '13px', borderRadius: '8px', border: `1px solid ${BORDER}` }}>
                  {routes.map((r: any) => <option key={r.route_id} value={r.route_id}>{r.name}</option>)}
                </select>
              </label>
              <label style={{ fontSize: '11.5px', fontWeight: 700, color: 'var(--text)' }}>
                Giờ bắt đầu
                <input type="time" value={weekForm.start_time} onChange={(e) => setWeekForm((f) => ({ ...f, start_time: e.target.value }))}
                  style={{ display: 'block', marginTop: '3px', padding: '7px 9px', fontSize: '13px', borderRadius: '8px', border: `1px solid ${BORDER}` }} />
              </label>
              <label style={{ fontSize: '11.5px', fontWeight: 700, color: 'var(--text)' }}>
                Giờ kết thúc
                <input type="time" value={weekForm.end_time} onChange={(e) => setWeekForm((f) => ({ ...f, end_time: e.target.value }))}
                  style={{ display: 'block', marginTop: '3px', padding: '7px 9px', fontSize: '13px', borderRadius: '8px', border: `1px solid ${BORDER}` }} />
              </label>
              <button className="btn-primary" disabled={busy === 'week'} onClick={() => void generateWeek()}
                style={{ padding: '8px 16px', fontSize: '13px', fontWeight: 800 }}>
                {busy === 'week' ? 'Đang tạo…' : 'Tạo ca cho tuần'}
              </button>
            </div>
          </div>
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: '9px' }}>
          {items.map((s: any) => {
            const st = SHIFT_STATUS[s.status] || SHIFT_STATUS.SCHEDULED;
            const isOpen = openId === String(s.shift_id);
            const drv = allEmployees.find((e: any) => e.employee_id === s.driver_id);
            const veh = vehicles.find((v: any) => v.vehicle_id === s.vehicle_id);
            return (
              <div key={s.shift_id} style={{ border: `1.5px solid ${isOpen ? '#93C5FD' : BORDER}`, borderRadius: '10px', overflow: 'hidden', backgroundColor: isOpen ? '#EFF6FF' : 'var(--bg)' }}>
                <button onClick={() => void openDetail(s)}
                  style={{ width: '100%', display: 'flex', alignItems: 'center', gap: '10px', padding: '11px 13px', background: 'transparent', border: 'none', cursor: 'pointer', textAlign: 'left', flexWrap: 'wrap' }}>
                  <span style={{ fontSize: '13px', fontWeight: 900, color: 'var(--text)' }}>
                    {fmtDay(s.shift_date)} • {fmtTime(s.planned_start_at)}
                  </span>
                  {pill(st.fg, st.bg, st.text)}
                  {s.product_name && pill('#7C2D12', '#FFF7ED', `🧃 ${s.product_name}`)}
                  <span style={{ fontSize: '12px', color: MUTED, fontWeight: 700 }}>
                    Tài xế {drv?.full_name || s.driver_id} • Xe {veh?.license_plate || s.vehicle_id}
                  </span>
                  {Number(s.penalty_points) > 0 && (
                    <span style={{ fontSize: '11.5px', fontWeight: 800, color: '#B91C1C' }}>
                      ⚠️ {s.penalty_points} điểm phạt ({fmtMoney(s.penalty_amount)})
                    </span>
                  )}
                  <span style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12px', fontWeight: 800, color: BRAND }}>
                    {isOpen ? 'Ẩn chi tiết' : 'Xem tiến độ'} {isOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                  </span>
                </button>

                {isOpen && (
                  <div style={{ padding: '4px 13px 13px', borderTop: `1px solid ${BORDER}` }}>
                    {!detail && <div style={{ fontSize: '12px', color: MUTED, fontWeight: 600, padding: '10px 0' }}>⏳ Đang tải chi tiết…</div>}
                    {detail && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                        <div style={{ fontSize: '12.5px', fontWeight: 800, color: 'var(--text)' }}>
                          🧑 {detail.driverName} ({detail.driverCode}) • 🚐 {detail.vehiclePlate} • 🛣️ {detail.routeName}
                          {detail.shift.total_distance_km != null && <> • 📏 {Number(detail.shift.total_distance_km).toFixed(1)} km</>}
                          {detail.shift.net_pay != null && <> • 💰 thực nhận {fmtMoney(detail.shift.net_pay)}</>}
                        </div>
                        {(detail.stops || []).map((st2: any) => (
                          <div key={st2.stop_id} style={{ display: 'flex', alignItems: 'center', gap: '9px', fontSize: '12.5px', padding: '7px 10px', borderRadius: '8px', backgroundColor: st2.isCompleted ? '#ECFDF5' : '#fff', border: `1px solid ${st2.isCompleted ? '#A7F3D0' : BORDER}` }}>
                            <span style={{ fontWeight: 900, color: st2.isCompleted ? '#047857' : MUTED, width: '20px' }}>{st2.stop_order}</span>
                            <span style={{ fontWeight: 800, color: 'var(--text)', flex: 1 }}>{st2.name}</span>
                            {st2.isCompleted ? (
                              <span style={{ color: '#047857', fontWeight: 700, fontSize: '11.5px' }}>
                                ✅ {fmtTime(st2.checkedInAt)}{st2.isLate ? ` • trễ ${st2.lateMinutes}p` : ''}
                                {Number(st2.penaltyAmount) > 0 ? ` • ${fmtMoney(st2.penaltyAmount)}` : ''}
                              </span>
                            ) : (
                              <span style={{ color: MUTED, fontWeight: 700, fontSize: '11.5px' }}>chưa bấm</span>
                            )}
                          </div>
                        ))}
                        {canManage && (
                          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', paddingTop: '4px' }}>
                            {['SCHEDULED', 'PAUSED'].includes(s.status) && (
                              <button className="btn-secondary" disabled={busy === s.shift_id} onClick={() => openEdit(s)}
                                style={{ padding: '7px 13px', fontSize: '12px', fontWeight: 800 }}>
                                ✏️ Sửa ngày/giờ ca
                              </button>
                            )}
                            {['SCHEDULED', 'PAUSED', 'CANCELLED'].includes(s.status) && (
                              <button className="btn-primary" disabled={busy === s.shift_id} onClick={() => setStatus(s, 'CANCELLED')}
                                style={{ padding: '7px 13px', fontSize: '12px', fontWeight: 800, backgroundColor: '#B91C1C' }}>
                                Hủy ca
                              </button>
                            )}
                            {s.status !== 'CANCELLED' && s.status !== 'COMPLETED' && (
                              <button className="btn-secondary" disabled={busy === s.shift_id} onClick={() => setStatus(s, 'CANCELLED')}
                                style={{ padding: '7px 13px', fontSize: '12px', fontWeight: 800 }}>
                                Đánh dấu hủy
                              </button>
                            )}
                            <button className="btn-secondary" disabled={busy === s.shift_id} onClick={() => removeShift(s)}
                              style={{ padding: '7px 13px', fontSize: '12px', fontWeight: 800, color: '#B91C1C' }}>
                              <XCircle size={13} /> Xóa ca
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
          {!items.length && !busy && (
            <div style={{ fontSize: '12.5px', color: MUTED, fontWeight: 600, padding: '14px 4px', lineHeight: 1.7 }}>
              Không có ca nào khớp bộ lọc. Backend seed 7 ca thử nghiệm theo đúng tọa độ GPS trong spec — bấm “Tạo ca” để thêm ca mới.
            </div>
          )}
        </div>
      </Card>
    </div>
  );
};

// ============================================================
// 4. PHIẾU SẠC (DUYỆT 1 CẤP: GIÁM ĐỐC HOẶC KẾ TOÁN)
// ============================================================
const ChargingView: React.FC<{ showToast: (m: string) => void; canApprove: boolean; allEmployees: any[] }> = ({
  showToast, canApprove, allEmployees,
}) => {
  // Phiếu sạc mặc định được bot tự động duyệt khi tài xế tạo; tab "Chờ duyệt"
  // chỉ còn dùng khi tắt EV_CHARGING_AUTO_APPROVE.
  const [filter, setFilter] = useState<string>('ALL');
  const [items, setItems] = useState<any[]>([]);
  const [busy, setBusy] = useState('');

  // Đổi vai trò/khả năng duyệt → đưa bộ lọc về hàng đợi còn được phép xem.
  useEffect(() => {
    const allowed = ['PENDING_DIRECTOR', 'APPROVED', 'REJECTED', 'ALL'];
    if (!allowed.includes(filter)) setFilter(canApprove ? 'PENDING_DIRECTOR' : 'ALL');
  }, [canApprove, filter]);

  const load = useCallback(async () => {
    try {
      const q = filter === 'ALL' ? '' : `?status=${encodeURIComponent(filter)}`;
      const d: any = await apiRequest(`/ev/admin/charging-tickets${q}`);
      // Backend trả mảng trần cho hàng đợi pending, trả {total, items} cho phần còn lại.
      setItems(Array.isArray(d) ? d : (Array.isArray(d?.items) ? d.items : []));
    } catch (e: any) {
      showToast(`⚠️ ${e?.message || 'Không tải được phiếu sạc.'}`);
    }
  }, [filter, showToast]);

  useEffect(() => { void load(); }, [load]);

  const act = async (t: any, action: 'approve-director' | 'reject-director') => {
    let notes: string | undefined;
    if (action === 'reject-director') {
      const reason = window.prompt('Lý do từ chối phiếu sạc?');
      if (!reason || !reason.trim()) return;
      notes = reason.trim();
    }
    setBusy(`${t.ticket_id}:${action}`);
    try {
      await apiRequest(`/ev/admin/charging-tickets/${encodeURIComponent(t.ticket_id)}/${action}`, {
        method: 'POST',
        body: JSON.stringify({ notes }),
      });
      showToast(
        action === 'approve-director'
          ? '✅ Đã duyệt phiếu sạc — tài xế sạc được trong ngày đăng ký.'
          : '❌ Đã từ chối phiếu sạc.',
      );
      await load();
    } catch (e: any) {
      showToast(`⚠️ ${e?.message || 'Xử lý phiếu thất bại.'}`);
    } finally { setBusy(''); }
  };

  const TABS: Array<{ id: string; label: string; need: boolean }> = [
    { id: 'PENDING_DIRECTOR', label: 'Chờ duyệt', need: true },
    { id: 'APPROVED', label: 'Đã duyệt', need: true },
    { id: 'REJECTED', label: 'Từ chối', need: true },
    { id: 'ALL', label: 'Tất cả', need: true },
  ];
  const visibleTabs = TABS.filter((t) => t.need);

  /** Mã tài xế (EMP_...) → "Họ tên (mã)" để HR/GĐ đọc được ngay. */
  const driverLabel = (driverId: string) => {
    const emp = allEmployees.find((e: any) => e.employee_id === driverId);
    return emp ? `${emp.full_name} (${emp.employee_code || driverId})` : driverId;
  };

  return (
    <Card>
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '12px' }}>
        <BatteryCharging size={17} color="#6D28D9" />
        <span style={{ fontSize: '14px', fontWeight: 900, color: 'var(--text)' }}>Phiếu sạc xe điện — Giám đốc/Kế toán duyệt</span>
        <button className="btn-secondary" style={{ marginLeft: 'auto', padding: '6px 11px', fontSize: '12px', fontWeight: 700 }} onClick={() => void load()}>
          <RefreshCw size={13} /> Làm mới
        </button>
      </div>

      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '14px' }}>
        {visibleTabs.map((t) => (
          <button key={t.id} onClick={() => setFilter(t.id)}
            style={{
              padding: '7px 13px', borderRadius: '999px', fontSize: '12px', fontWeight: 800, cursor: 'pointer',
              border: filter === t.id ? '1.5px solid #6D28D9' : `1px solid ${BORDER}`,
              backgroundColor: filter === t.id ? '#F5F3FF' : 'var(--surface)',
              color: filter === t.id ? '#6D28D9' : 'var(--text-muted)',
            }}>
            {t.label}
          </button>
        ))}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
        {items.map((t: any) => {
          const st = TICKET_STATUS[t.status] || TICKET_STATUS.DRAFT;
          // Phiếu mới đi thẳng PENDING_DIRECTOR; phiếu cũ còn kẹt PENDING_HR
          // vẫn duyệt được tại đây (duyệt thay bước HR đã bỏ).
          const canAct = (t.status === 'PENDING_DIRECTOR' || t.status === 'PENDING_HR') && canApprove;
          return (
            <div key={t.ticket_id} style={{ border: `1.5px solid ${canAct ? '#FDE68A' : BORDER}`, borderRadius: '10px', padding: '12px 13px', backgroundColor: canAct ? '#FFFBEB' : 'var(--bg)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '9px', flexWrap: 'wrap' }}>
                <span style={{ fontSize: '13px', fontWeight: 900, color: 'var(--text)' }}>
                  🎫 Ngày sạc {fmtDay(t.requested_date)} • tài xế {driverLabel(t.driver_id)}
                </span>
                {t.battery_level_pct != null && (
                  <span style={{ fontSize: '12px', fontWeight: 700, color: MUTED }}>pin {t.battery_level_pct}%</span>
                )}
                <span style={{ marginLeft: 'auto' }}>{pill(st.fg, st.bg, st.text)}</span>
              </div>

              <div style={{ fontSize: '11.5px', color: MUTED, fontWeight: 600, marginTop: '6px', lineHeight: 1.7 }}>
                {t.hr_approved_at && <div>✅ HR duyệt (bước cũ) {fmtTime(t.hr_approved_at)}{t.hr_notes ? ` — ${t.hr_notes}` : ''}</div>}
                {t.director_approved_at && (
                  <div>
                    {t.director_approved_by === 'AUTO_BOT' ? '🤖 Bot tự động duyệt' : '✅ Giám đốc/Kế toán duyệt'} {fmtTime(t.director_approved_at)}
                    {t.director_notes ? ` — ${t.director_notes}` : ''}
                  </div>
                )}
                {t.status === 'REJECTED' && (t.hr_notes || t.director_notes) && (
                  <div style={{ color: '#B91C1C', fontWeight: 700 }}>❌ Lý do: {t.hr_notes || t.director_notes}</div>
                )}
                {t.charging_start_at && (
                  <div style={{ color: '#6D28D9', fontWeight: 700 }}>
                    🔌 Sạc {fmtTime(t.charging_start_at)}{t.charging_end_at ? `–${fmtTime(t.charging_end_at)}` : '…'}
                    {t.charging_duration_min != null ? ` (${t.charging_duration_min} phút)` : ''}
                    {t.charging_station_name ? ` • ${t.charging_station_name}` : ''}
                    {t.energy_charged_kwh != null ? ` • ${Number(t.energy_charged_kwh).toFixed(1)} kWh` : ''}
                  </div>
                )}
                {t.notes && <div>📝 {t.notes}</div>}
              </div>

              {canAct && (
                <div style={{ display: 'flex', gap: '8px', marginTop: '10px', flexWrap: 'wrap' }}>
                  <button className="btn-primary" disabled={!!busy}
                    onClick={() => act(t, 'approve-director')}
                    style={{ padding: '7px 15px', fontSize: '12.5px', fontWeight: 800, backgroundColor: '#047857' }}>
                    <CheckCircle2 size={14} /> Duyệt phiếu
                  </button>
                  <button className="btn-secondary" disabled={!!busy}
                    onClick={() => act(t, 'reject-director')}
                    style={{ padding: '7px 15px', fontSize: '12.5px', fontWeight: 800, color: '#B91C1C' }}>
                    <XCircle size={14} /> Từ chối
                  </button>
                </div>
              )}
            </div>
          );
        })}
        {!items.length && (
          <div style={{ fontSize: '12.5px', color: MUTED, fontWeight: 600, padding: '14px 4px', lineHeight: 1.7 }}>
            Không có phiếu sạc nào ở trạng thái này.
          </div>
        )}
      </div>

      <div style={{ marginTop: '14px', padding: '10px 12px', backgroundColor: '#EFF6FF', border: '1px solid #BFDBFE', borderRadius: '9px', fontSize: '11.5px', fontWeight: 600, color: '#1E40AF', lineHeight: 1.7 }}>
        <b>Quy trình:</b> tài xế tạo phiếu sạc → <b>bot tự động duyệt ngay</b> và báo nhóm Telegram vận hành →
        tài xế bắt đầu sạc đúng ngày đăng ký (ghim GPS tại trạm) → kết thúc sạc tự ghi kWh.
        <br />Khi cần duyệt tay, đặt <code>EV_CHARGING_AUTO_APPROVE=0</code> — phiếu sẽ quay lại tab <b>Chờ duyệt</b>.
      </div>
    </Card>
  );
};

// ============================================================
// 4b. PHIẾU GIẢI TRÌNH ĐIỂM QUÊN CHẤM
// ============================================================

const EXPLANATION_STATUS: Record<string, { text: string; fg: string; bg: string }> = {
  PENDING: { text: 'Chờ Kế toán/GĐ duyệt', fg: '#1D4ED8', bg: '#EFF6FF' },
  APPROVED: { text: 'Đã duyệt', fg: '#047857', bg: '#ECFDF5' },
  REJECTED: { text: 'Từ chối', fg: '#B91C1C', bg: '#FEF2F2' },
};

/**
 * Ảnh bằng chứng của phiếu giải trình: thẻ <img> không gửi được Authorization
 * nên phải tải blob kèm token rồi tạo object URL.
 */
const ExplanationPhoto: React.FC<{
  ticketId: string;
  photoId: string;
  mimeType?: string;
  alt?: string;
  size?: number;
  onOpen?: (url: string, alt: string) => void;
}> = ({ ticketId, photoId, mimeType, alt, size = 78, onOpen }) => {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    let objUrl: string | null = null;
    setUrl(null);
    setFailed(false);
    (async () => {
      try {
        const token = getAuthToken();
        const res = await fetch(
          `${getApiBase()}/ev/explanation-photos/${encodeURIComponent(ticketId)}/${encodeURIComponent(photoId)}`,
          { headers: token ? { Authorization: `Bearer ${token}` } : {} },
        );
        if (!res.ok) throw new Error('fetch failed');
        const blob = await res.blob();
        if (!alive) return;
        objUrl = URL.createObjectURL(blob.type ? blob : new Blob([blob], { type: mimeType || 'image/jpeg' }));
        setUrl(objUrl);
      } catch {
        if (alive) setFailed(true);
      }
    })();
    return () => {
      alive = false;
      if (objUrl) URL.revokeObjectURL(objUrl);
    };
  }, [ticketId, photoId, mimeType]);

  if (failed) {
    return (
      <div style={{
        width: size, height: size, borderRadius: '9px', border: `1px solid ${BORDER}`,
        backgroundColor: '#F8FAFC', display: 'flex', flexDirection: 'column',
        alignItems: 'center', justifyContent: 'center', gap: '3px',
        fontSize: '9px', fontWeight: 700, color: MUTED,
      }}>
        <ImageIcon size={15} /> Lỗi ảnh
      </div>
    );
  }
  if (!url) {
    return (
      <div style={{
        width: size, height: size, borderRadius: '9px', border: `1px solid ${BORDER}`,
        backgroundColor: '#F1F5F9', display: 'flex', alignItems: 'center', justifyContent: 'center',
        fontSize: '10px', fontWeight: 700, color: MUTED,
      }}>…</div>
    );
  }
  return (
    <img
      src={url}
      alt={alt || 'Ảnh bằng chứng'}
      onClick={() => onOpen?.(url, alt || 'Ảnh bằng chứng')}
      style={{
        width: size, height: size, objectFit: 'cover', borderRadius: '9px',
        border: `1px solid ${BORDER}`, cursor: onOpen ? 'zoom-in' : 'default',
      }}
    />
  );
};

const ExplanationView: React.FC<{
  showToast: (m: string) => void;
  canApprove: boolean;
  allEmployees: any[];
}> = ({ showToast, canApprove, allEmployees }) => {
  const [filter, setFilter] = useState<string>(canApprove ? 'PENDING' : 'ALL');
  const [items, setItems] = useState<any[]>([]);
  const [busy, setBusy] = useState('');
  const [preview, setPreview] = useState<{ url: string; alt: string } | null>(null);

  useEffect(() => {
    const allowed = ['PENDING', 'APPROVED', 'REJECTED', 'ALL'];
    if (!allowed.includes(filter)) setFilter(canApprove ? 'PENDING' : 'ALL');
  }, [canApprove, filter]);

  const load = useCallback(async () => {
    try {
      const q = filter === 'ALL' ? '' : `?status=${encodeURIComponent(filter)}`;
      const d: any = await apiRequest(`/ev/admin/explanation-tickets${q}`);
      setItems(Array.isArray(d) ? d : (Array.isArray(d?.items) ? d.items : []));
    } catch (e: any) {
      showToast(`⚠️ ${e?.message || 'Không tải được phiếu giải trình.'}`);
    }
  }, [filter, showToast]);

  useEffect(() => { void load(); }, [load]);

  // Realtime: backend bắn data:updated entity=evExplanationTicket → App phát
  // sự kiện DOM để hàng đợi duyệt tự tải lại, không cần F5.
  useEffect(() => {
    const onReload = () => { void load(); };
    window.addEventListener('ubm:ev-explanation-reload', onReload);
    return () => window.removeEventListener('ubm:ev-explanation-reload', onReload);
  }, [load]);

  const act = async (t: any, action: 'approve' | 'reject') => {
    let payload: any = {};
    if (action === 'approve') {
      const notes = window.prompt('Ghi chú duyệt (không bắt buộc):', '') ?? '';
      if (notes === null) return;
      payload = { notes: notes.trim() || undefined };
    } else {
      const reason = window.prompt('Lý do từ chối phiếu giải trình?');
      if (!reason || !reason.trim()) return;
      payload = { reason: reason.trim() };
    }
    setBusy(`${t.ticket_id}:${action}`);
    try {
      await apiRequest(`/ev/admin/explanation-tickets/${encodeURIComponent(t.ticket_id)}/${action}`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      showToast(
        action === 'approve'
          ? '✅ Đã duyệt — lỗi được đền bù phạt, ca làm hoàn thành.'
          : '❌ Đã từ chối phiếu giải trình.',
      );
      await load();
    } catch (e: any) {
      showToast(`⚠️ ${e?.message || 'Xử lý phiếu thất bại.'}`);
    } finally { setBusy(''); }
  };

  const driverLabel = (driverId: string) => {
    const emp = allEmployees.find((e: any) => e.employee_id === driverId);
    return emp ? `${emp.full_name} (${emp.employee_code || driverId})` : driverId;
  };

  const TABS: Array<{ id: string; label: string }> = [
    { id: 'PENDING', label: 'Chờ duyệt' },
    { id: 'APPROVED', label: 'Đã duyệt' },
    { id: 'REJECTED', label: 'Từ chối' },
    { id: 'ALL', label: 'Tất cả' },
  ];

  return (
    <Card>
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '12px' }}>
        <ClipboardList size={17} color="#B45309" />
        <span style={{ fontSize: '14px', fontWeight: 900, color: 'var(--text)' }}>
          Phiếu giải trình lỗi tài xế (quên chấm / trễ giờ) — Kế toán/Giám đốc duyệt
        </span>
        <button className="btn-secondary" style={{ marginLeft: 'auto', padding: '6px 11px', fontSize: '12px', fontWeight: 700 }} onClick={() => void load()}>
          <RefreshCw size={13} /> Làm mới
        </button>
      </div>

      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '14px' }}>
        {TABS.map((t) => (
          <button key={t.id} onClick={() => setFilter(t.id)}
            style={{
              padding: '7px 13px', borderRadius: '999px', fontSize: '12px', fontWeight: 800, cursor: 'pointer',
              border: filter === t.id ? '1.5px solid #B45309' : `1px solid ${BORDER}`,
              backgroundColor: filter === t.id ? '#FFFBEB' : 'var(--surface)',
              color: filter === t.id ? '#B45309' : 'var(--text-muted)',
            }}>
            {t.label}
          </button>
        ))}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
        {items.map((t: any) => {
          const st = EXPLANATION_STATUS[t.status] || EXPLANATION_STATUS.PENDING;
          const canAct = t.status === 'PENDING' && canApprove;
          return (
            <div key={t.ticket_id} style={{
              border: `1.5px solid ${canAct ? '#FDE68A' : BORDER}`, borderRadius: '10px',
              padding: '12px 13px', backgroundColor: canAct ? '#FFFBEB' : 'var(--bg)',
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '9px', flexWrap: 'wrap' }}>
                <span style={{ fontSize: '13px', fontWeight: 900, color: 'var(--text)' }}>
                  📝 {t.ticket_code || String(t.ticket_id).slice(0, 8)} • {driverLabel(t.driver_id)}
                </span>
                <span style={{ fontSize: '11.5px', fontWeight: 700, color: MUTED }}>
                  gửi {fmtTime(t.created_at)} {fmtDay(String(t.created_at).slice(0, 10))}
                </span>
                <span style={{ marginLeft: 'auto' }}>{pill(st.fg, st.bg, st.text)}</span>
              </div>

              <div style={{ marginTop: '8px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                {(t.items || []).map((it: any, idx: number) => {
                  const isLate = it.issue_type === 'LATE_SLA';
                  return (
                    <div key={`${it.shift_id}_${it.stop_id}_${idx}`} style={{ fontSize: '12px', fontWeight: 700, color: 'var(--text)' }}>
                      • {fmtDay(it.shift_date)}{it.route_name ? ` • ${it.route_name}` : ''} — điểm {it.stop_order}: {it.stop_name}
                      {it.address ? <span style={{ fontWeight: 600, color: MUTED }}> ({it.address})</span> : ''}
                      <span style={{
                        marginLeft: '6px', padding: '1px 7px', borderRadius: '999px', fontSize: '10.5px', fontWeight: 800,
                        color: isLate ? '#B45309' : '#B91C1C',
                        backgroundColor: isLate ? '#FEF3C7' : '#FEE2E2',
                      }}>
                        {isLate ? `Trễ ${Number(it.late_minutes) || 0} phút SLA` : 'Quên chấm điểm'}
                      </span>
                      {Number(it.penalty_amount) > 0 && (
                        <span style={{ marginLeft: '6px', fontSize: '11px', fontWeight: 800, color: '#047857' }}>
                          đền bù {fmtMoney(it.penalty_amount)}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>

              <div style={{
                marginTop: '8px', padding: '8px 10px', borderRadius: '8px',
                backgroundColor: '#F8FAFC', border: `1px solid ${BORDER}`,
                fontSize: '12px', fontWeight: 600, color: 'var(--text)', lineHeight: 1.7, whiteSpace: 'pre-wrap',
              }}>
                📝 {t.reason}
              </div>

              {Number(t.total_penalty_amount) > 0 && (
                <div style={{
                  marginTop: '8px', display: 'inline-flex', alignItems: 'center', gap: '6px',
                  padding: '5px 10px', borderRadius: '8px', fontSize: '12px', fontWeight: 800,
                  color: t.status === 'APPROVED' ? '#047857' : '#92400E',
                  backgroundColor: t.status === 'APPROVED' ? '#ECFDF5' : '#FFFBEB',
                  border: `1px solid ${t.status === 'APPROVED' ? '#A7F3D0' : '#FDE68A'}`,
                }}>
                  💰 {t.status === 'APPROVED' ? 'Đã đền bù phạt' : 'Đền bù dự kiến'}: {fmtMoney(t.total_penalty_amount)}
                </div>
              )}

              {Array.isArray(t.photos) && t.photos.length > 0 && (
                <div style={{ display: 'flex', gap: '7px', flexWrap: 'wrap', marginTop: '9px' }}>
                  {t.photos.map((p: any) => (
                    <ExplanationPhoto
                      key={p.photo_id}
                      ticketId={t.ticket_id}
                      photoId={p.photo_id}
                      mimeType={p.mime_type}
                      alt={p.original_name || 'Ảnh bằng chứng'}
                      onOpen={(url, alt) => setPreview({ url, alt })}
                    />
                  ))}
                </div>
              )}

              <div style={{ fontSize: '11.5px', color: MUTED, fontWeight: 600, marginTop: '7px', lineHeight: 1.7 }}>
                {t.approved_at && (
                  <div style={{ color: '#047857', fontWeight: 700 }}>
                    ✅ Duyệt {fmtTime(t.approved_at)}{t.approved_by_name ? ` bởi ${t.approved_by_name}` : ''}
                    {t.approval_notes ? ` — ${t.approval_notes}` : ''}
                  </div>
                )}
                {t.rejected_at && (
                  <div style={{ color: '#B91C1C', fontWeight: 700 }}>
                    ❌ Từ chối {fmtTime(t.rejected_at)}{t.rejected_by_name ? ` bởi ${t.rejected_by_name}` : ''}
                    {t.rejected_reason ? ` — ${t.rejected_reason}` : ''}
                  </div>
                )}
                {t.status === 'PENDING' && (
                  <div>{Array.isArray(t.photos) ? t.photos.length : 0} ảnh bằng chứng • {Array.isArray(t.items) ? t.items.length : 0} điểm</div>
                )}
              </div>

              {canAct && (
                <div style={{ display: 'flex', gap: '8px', marginTop: '10px', flexWrap: 'wrap' }}>
                  <button className="btn-primary" disabled={!!busy}
                    onClick={() => void act(t, 'approve')}
                    style={{ padding: '7px 15px', fontSize: '12.5px', fontWeight: 800, backgroundColor: '#047857' }}>
                    <CheckCircle2 size={14} /> Duyệt — đền bù phạt
                  </button>
                  <button className="btn-secondary" disabled={!!busy}
                    onClick={() => void act(t, 'reject')}
                    style={{ padding: '7px 15px', fontSize: '12.5px', fontWeight: 800, color: '#B91C1C' }}>
                    <XCircle size={14} /> Từ chối
                  </button>
                </div>
              )}
            </div>
          );
        })}
        {!items.length && (
          <div style={{ fontSize: '12.5px', color: MUTED, fontWeight: 600, padding: '14px 4px', lineHeight: 1.7 }}>
            Không có phiếu giải trình nào ở trạng thái này.
          </div>
        )}
      </div>

      <div style={{ marginTop: '14px', padding: '10px 12px', backgroundColor: '#EFF6FF', border: '1px solid #BFDBFE', borderRadius: '9px', fontSize: '11.5px', fontWeight: 600, color: '#1E40AF', lineHeight: 1.7 }}>
        <b>Quy trình:</b> tài xế mắc lỗi (quên chấm điểm / trễ giờ SLA…) → gửi phiếu giải trình (nhiều lỗi + nhiều ảnh)
        → <b>Kế toán hoặc Giám đốc duyệt</b> → lỗi được <b>đền bù phạt</b>, ca làm được tính <b>hoàn thành</b>,
        bảng lương không còn trừ tiền và hồ sơ tài xế không còn vi phạm.
      </div>

      {preview && (
        <div
          onClick={() => setPreview(null)}
          style={{
            position: 'fixed', inset: 0, zIndex: 9999, backgroundColor: 'rgba(15,23,42,0.86)',
            display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px', cursor: 'zoom-out',
          }}
        >
          <img
            src={preview.url}
            alt={preview.alt}
            style={{ maxWidth: '94vw', maxHeight: '90vh', borderRadius: '10px', objectFit: 'contain' }}
          />
        </div>
      )}
    </Card>
  );
};

// ============================================================
// 5. LƯƠNG TÀI XẾ
// ============================================================
const PayrollView: React.FC<{ allEmployees: any[]; showToast: (m: string) => void; canManage: boolean }> = ({
  allEmployees, showToast, canManage,
}) => {
  const [period, setPeriod] = useState(() => new Date().toISOString().slice(0, 7));
  const [items, setItems] = useState<any[]>([]);
  const [busy, setBusy] = useState('');
  /** Lần cuối nhận số mới từ App Tài Xế (để Kế toán biết dữ liệu đang sống). */
  const [syncedAt, setSyncedAt] = useState('');
  const [liveOk, setLiveOk] = useState(true);
  const inflightRef = useRef(false);
  const debounceRef = useRef<any>(null);

  const load = useCallback(async (silent = false) => {
    // Chặn gọi chồng khi tài xế check-in liên tiếp / realtime dội nhiều sự kiện.
    if (inflightRef.current) return;
    inflightRef.current = true;
    if (!silent) setBusy('load');
    try {
      const d: any = await apiRequest(`/ev/admin/payroll?period=${encodeURIComponent(period)}`);
      setItems(Array.isArray(d) ? d : (d?.items || []));
      setSyncedAt(new Date().toISOString());
      setLiveOk(true);
    } catch (e: any) {
      setLiveOk(false);
      if (!silent) showToast(`⚠️ ${e?.message || 'Không tải được bảng lương.'}`);
    } finally {
      inflightRef.current = false;
      if (!silent) setBusy('');
    }
  }, [period, showToast]);

  useEffect(() => { void load(); }, [load]);

  // ------------------------------------------------------------------
  // REALTIME 100%: backend bắn `evPayroll` sau mỗi thao tác của tài xế
  // (bắt đầu ca / bấm điểm / kết thúc ca) và sau khi duyệt phiếu giải trình.
  // Tab Kế toán đang mở tự cập nhật số, không cần bấm "Tải lại".
  // ------------------------------------------------------------------
  useEffect(() => {
    const schedule = (detail: any) => {
      if (detail?.period && String(detail.period) !== period) return;
      if (debounceRef.current) clearTimeout(debounceRef.current);
      debounceRef.current = setTimeout(() => {
        debounceRef.current = null;
        void load(true);
      }, 350);
    };
    const onPayroll = (e: Event) => schedule((e as CustomEvent)?.detail);
    const onLive = (e: Event) => schedule((e as CustomEvent)?.detail);
    window.addEventListener('ubm:ev-payroll-reload', onPayroll);
    window.addEventListener('ubm:ev-live-reload', onLive);
    // Lưới an toàn khi mất sóng/socket chết: vẫn tự đồng bộ lại mỗi 60 giây.
    const tick = setInterval(() => { void load(true); }, 60_000);
    return () => {
      window.removeEventListener('ubm:ev-payroll-reload', onPayroll);
      window.removeEventListener('ubm:ev-live-reload', onLive);
      clearInterval(tick);
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [load, period]);

  const generate = async () => {
    if (!window.confirm(`Đồng bộ lại toàn bộ bảng lương tài xế kỳ ${period}? Hệ thống tính lại từ ca + điểm phạt.`)) return;
    setBusy('gen');
    try {
      const r: any = await apiRequest('/ev/admin/payroll/generate', {
        method: 'POST', body: JSON.stringify({ period }),
      });
      showToast(`✅ Đã đồng bộ lương ${r?.count ?? 0} tài xế kỳ ${period}.`);
      await load();
    } catch (e: any) {
      showToast(`⚠️ ${e?.message || 'Đồng bộ bảng lương thất bại.'}`);
    } finally { setBusy(''); }
  };

  const approve = async (p: any) => {
    setBusy(p.payroll_id);
    try {
      await apiRequest('/ev/admin/payroll/approve', {
        method: 'POST', body: JSON.stringify({ payroll_id: p.payroll_id }),
      });
      showToast(`✅ Đã duyệt lương tài xế ${p.driver_id}.`);
      await load();
    } catch (e: any) {
      showToast(`⚠️ ${e?.message || 'Duyệt lương thất bại.'}`);
    } finally { setBusy(''); }
  };

  const nameOf = (id: string) => allEmployees.find((e: any) => e.employee_id === id)?.full_name || id;

  const totals = useMemo(() => items.reduce((acc: any, p: any) => {
    acc.net += Number(p.net_pay || 0);
    acc.gross += Number(p.gross_pay || 0);
    acc.penalty += Number(p.total_penalty_amount || 0);
    acc.days += Number(p.total_work_days || 0);
    if (p.status === 'DRAFT') acc.draft += 1;
    return acc;
  }, { net: 0, gross: 0, penalty: 0, days: 0, draft: 0 }), [items]);

  return (
    <Card dataFs>
      <div style={{ display: 'flex', alignItems: 'center', gap: '9px', flexWrap: 'wrap', marginBottom: '12px' }}>
        <Wallet size={17} color={BRAND} />
        <span style={{ fontSize: '14px', fontWeight: 900, color: 'var(--text)' }}>Bảng lương tài xế</span>
        <span
          title="Số liệu tự đồng bộ từ App Tài Xế ngay khi tài xế bắt đầu ca, bấm điểm hoặc kết thúc ca."
          style={{
            display: 'inline-flex', alignItems: 'center', gap: 5, padding: '3px 9px',
            borderRadius: 999, fontSize: 10.5, fontWeight: 900,
            color: liveOk ? '#047857' : '#B91C1C',
            backgroundColor: liveOk ? '#ECFDF5' : '#FEF2F2',
            border: `1px solid ${liveOk ? '#A7F3D0' : '#FECACA'}`,
          }}
        >
          <span style={{ width: 7, height: 7, borderRadius: 999, backgroundColor: liveOk ? '#10B981' : '#EF4444', boxShadow: liveOk ? '0 0 0 3px #10B98122' : 'none' }} />
          {liveOk ? 'REALTIME' : 'MẤT KẾT NỐI'}
        </span>
        <FinFullscreenButton />
        <input type="month" value={period} onChange={(e) => setPeriod(e.target.value)}
          style={{ padding: '6px 9px', fontSize: '12.5px', fontWeight: 700, borderRadius: '8px', border: `1px solid ${BORDER}` }} />
        <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: '7px' }}>
          <span style={{ fontSize: '10.5px', color: MUTED, fontWeight: 700, whiteSpace: 'nowrap' }}>
            Đồng bộ {syncedAt ? fmtTime(syncedAt) : '—'}
          </span>
          <button className="btn-secondary" disabled={busy === 'load'} onClick={() => void load()}
            style={{ padding: '7px 12px', fontSize: '12px', fontWeight: 700 }}>
            <RefreshCw size={13} /> Tải lại
          </button>
          {canManage && (
            <button className="btn-primary" disabled={busy === 'gen'} onClick={generate}
              style={{ padding: '7px 14px', fontSize: '12px', fontWeight: 800 }}>
              <Navigation size={14} /> Đồng bộ lại kỳ {period}
            </button>
          )}
        </div>
      </div>

      {/* Tóm tắt nhanh cho Kế toán */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', gap: 8, marginBottom: 12 }}>
        <div style={{ padding: '9px 11px', borderRadius: 10, backgroundColor: '#F0FDFA', border: '1px solid #99F6E4' }}>
          <div style={{ fontSize: 10, fontWeight: 800, color: '#0F766E', letterSpacing: 0.3 }}>TỔNG THỰC NHẬN</div>
          <div style={{ fontSize: 16, fontWeight: 900, color: '#115E59', fontVariantNumeric: 'tabular-nums' }}>{fmtMoney(totals.net)}</div>
        </div>
        <div style={{ padding: '9px 11px', borderRadius: 10, backgroundColor: '#F8FAFC', border: `1px solid ${BORDER}` }}>
          <div style={{ fontSize: 10, fontWeight: 800, color: MUTED, letterSpacing: 0.3 }}>NGÀY CÔNG</div>
          <div style={{ fontSize: 16, fontWeight: 900, color: 'var(--text)' }}>{totals.days} ngày • {items.length} tài xế</div>
        </div>
        <div style={{ padding: '9px 11px', borderRadius: 10, backgroundColor: totals.penalty > 0 ? '#FEF2F2' : '#F8FAFC', border: `1px solid ${totals.penalty > 0 ? '#FECACA' : BORDER}` }}>
          <div style={{ fontSize: 10, fontWeight: 800, color: totals.penalty > 0 ? '#B91C1C' : MUTED, letterSpacing: 0.3 }}>TỔNG PHẠT</div>
          <div style={{ fontSize: 16, fontWeight: 900, color: totals.penalty > 0 ? '#B91C1C' : 'var(--text)', fontVariantNumeric: 'tabular-nums' }}>{fmtMoney(totals.penalty)}</div>
        </div>
        <div style={{ padding: '9px 11px', borderRadius: 10, backgroundColor: '#FFFBEB', border: '1px solid #FDE68A' }}>
          <div style={{ fontSize: 10, fontWeight: 800, color: '#92400E', letterSpacing: 0.3 }}>CHỜ DUYỆT</div>
          <div style={{ fontSize: 16, fontWeight: 900, color: '#92400E' }}>{totals.draft} tài xế</div>
        </div>
      </div>

      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12.5px' }}>
          <thead>
            <tr style={{ textAlign: 'left', color: MUTED, fontSize: '11px', textTransform: 'uppercase', letterSpacing: '0.4px' }}>
              <th style={{ padding: '8px 10px' }}>Tài xế</th>
              <th style={{ padding: '8px 10px' }}>Ca / ngày công</th>
              <th style={{ padding: '8px 10px' }}>Phạt</th>
              <th style={{ padding: '8px 10px' }}>Thực nhận</th>
              <th style={{ padding: '8px 10px' }}>Trạng thái</th>
              <th style={{ padding: '8px 10px', textAlign: 'right' }}>Thao tác</th>
            </tr>
          </thead>
          <tbody>
            {items.map((p: any) => {
              const st = PAY_STATUS[p.status] || PAY_STATUS.DRAFT;
              return (
                <tr key={p.payroll_id} style={{ borderTop: `1px solid ${BORDER}` }}>
                  <td style={{ padding: '10px', fontWeight: 800, color: 'var(--text)' }}>
                    {nameOf(p.driver_id)}
                    <div style={{ fontSize: '10.5px', color: MUTED, fontWeight: 600 }}>{p.driver_id}</div>
                  </td>
                  <td style={{ padding: '10px', color: 'var(--text)', fontWeight: 600 }}>
                    {p.total_shifts} ca • {p.total_work_days} ngày ({p.standard_days}× chuẩn + {p.extra_days}× cuối)
                    {Number(p.absent_days || 0) > 0 && (
                      <div style={{ fontSize: '10.5px', color: '#B45309', fontWeight: 700, marginTop: 2 }}>
                        {p.absent_days} ngày không hoạt động — không tính lương
                        {Array.isArray(p.absent_dates) && p.absent_dates.length > 0
                          ? ` (${p.absent_dates.map((d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`).join(', ')})`
                          : ''}
                      </div>
                    )}
                  </td>
                  <td style={{ padding: '10px' }}>
                    {Number(p.total_penalty_points) > 0 ? (
                      <span style={{ color: '#B91C1C', fontWeight: 800 }}>
                        {p.total_penalty_points} điểm • {fmtMoney(p.total_penalty_amount)}
                      </span>
                    ) : (
                      <span style={{ color: '#047857', fontWeight: 700 }}>không phạt</span>
                    )}
                  </td>
                  <td style={{ padding: '10px', fontWeight: 900, color: 'var(--text)', fontVariantNumeric: 'tabular-nums' }}>
                    {fmtMoney(p.net_pay)}
                    <div style={{ fontSize: '10.5px', color: MUTED, fontWeight: 600 }}>gross {fmtMoney(p.gross_pay)}</div>
                  </td>
                  <td style={{ padding: '10px' }}>
                    {pill(st.fg, st.bg, st.text)}
                    <div style={{ fontSize: '10px', color: MUTED, fontWeight: 700, marginTop: 3 }}>
                      cập nhật {fmtTime(p.updated_at)}
                    </div>
                  </td>
                  <td style={{ padding: '10px', textAlign: 'right' }}>
                    {canManage && p.status === 'DRAFT' && (
                      <button className="btn-primary" disabled={busy === p.payroll_id} onClick={() => approve(p)}
                        style={{ padding: '6px 13px', fontSize: '11.5px', fontWeight: 800, backgroundColor: '#047857' }}>
                        <CheckCircle2 size={13} /> Duyệt
                      </button>
                    )}
                    {p.status !== 'DRAFT' && (
                      <span style={{ fontSize: '11px', color: MUTED, fontWeight: 700 }}>
                        {p.approved_at ? `duyệt ${fmtDay(p.approved_at)}` : '—'}
                        <div style={{ fontSize: '10px', color: '#047857', marginTop: 2 }}>đã chốt — không tự sửa</div>
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
            {!items.length && !busy && (
              <tr><td colSpan={6} style={{ padding: '24px', textAlign: 'center', color: MUTED, fontWeight: 600, lineHeight: 1.7 }}>
                Chưa có ngày công trong kỳ {period}. Bảng lương <b>tự xuất hiện ngay khi tài xế bắt đầu ca</b> —
                dữ liệu từ App Tài Xế được đồng bộ realtime sang Kế toán, không cần thao tác tay.
              </td></tr>
            )}
          </tbody>
        </table>
      </div>

      <div style={{ marginTop: '14px', padding: '10px 12px', backgroundColor: '#F0FDFA', border: '1px solid #99F6E4', borderRadius: '9px', fontSize: '11.5px', fontWeight: 600, color: '#115E59', lineHeight: 1.7 }}>
        <b>Đồng bộ realtime 100%:</b> mỗi lần tài xế bắt đầu ca, bấm xác nhận điểm hoặc kết thúc ca,
        hệ thống tính lại ngày công + phạt và đẩy ngay sang Kế toán (và tab Thu nhập của tài xế).
        <br />
        <b>Công thức:</b> lương = lương ngày chuẩn × ngày công 1–28 + lương ngày cuối × ngày 29–30 − phạt
        (25% ngày công/điểm bỏ lọt + phạt trễ SLA). Kỳ lương VPS chạy ngày 25–26 hàng tháng.
      </div>
    </Card>
  );
};

// ============================================================
// 6. PHIẾU ĐỔI LỘ TRÌNH (tạo là áp dụng ngay — không cần duyệt)
// ============================================================
const RouteChangesView: React.FC<{
  showToast: (m: string) => void;
  canCreate: boolean;
  currentUser: any;
}> = ({ showToast, canCreate, currentUser }) => {
  const [routes, setRoutes] = useState<any[]>([]);
  const [branches, setBranches] = useState<any[]>([]);
  const [items, setItems] = useState<any[]>([]);
  const [statusF, setStatusF] = useState('');
  const [busy, setBusy] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState('');
  const [openId, setOpenId] = useState('');
  const [baseLoading, setBaseLoading] = useState(false);
  const [form, setForm] = useState({
    route_id: '', product_name: '', effective_from: '', effective_to: '', reason: '',
  });
  const [stops, setStops] = useState<any[]>([]);

  const today = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);

  // Chặn gọi chồng khi filter đổi nhanh / realtime dội nhiều sự kiện.
  const inflightRef = useRef(false);

  const load = useCallback(async () => {
    if (inflightRef.current) return;
    inflightRef.current = true;
    setBusy('load');
    try {
      const qs = new URLSearchParams({ limit: '100' });
      if (statusF) qs.set('status', statusF);
      const [rRes, bRes, qRes] = await Promise.allSettled([
        apiRequest('/ev/admin/routes'),
        apiRequest('/admin/branches'),
        apiRequest(`/ev/admin/route-changes?${qs.toString()}`),
      ]);
      if (rRes.status === 'fulfilled' && Array.isArray(rRes.value)) {
        setRoutes(rRes.value);
        const firstRouteId = rRes.value[0]?.route_id || '';
        // Không tạo object form mới nếu route_id không đổi (tránh re-render thừa).
        setForm((f) => (f.route_id || !firstRouteId ? f : { ...f, route_id: firstRouteId }));
      }
      if (bRes.status === 'fulfilled' && Array.isArray(bRes.value)) setBranches(bRes.value);
      if (qRes.status === 'fulfilled') {
        const d: any = qRes.value;
        setItems(Array.isArray(d) ? d : (Array.isArray(d?.items) ? d.items : []));
      }
    } catch (e: any) {
      showToast(`⚠️ ${e?.message || 'Không tải được phiếu đổi lộ trình.'}`);
    } finally { inflightRef.current = false; setBusy(''); }
  }, [statusF, showToast]);

  useEffect(() => { void load(); }, [load]);

  // Realtime: phiếu được duyệt/hủy ở máy khác → tải lại ngay.
  useEffect(() => {
    const onReload = () => { void load(); };
    window.addEventListener('ubm:route-change-reload', onReload);
    return () => window.removeEventListener('ubm:route-change-reload', onReload);
  }, [load]);

  const toEditorStop = (s: any, index: number) => ({
    stop_id: s.stop_id || '',
    stop_order: Number(s.stop_order) || index + 1,
    name: String(s.name || ''),
    branch_id: String(s.branch_id || ''),
    address: String(s.address || ''),
    latitude: Number(s.latitude) || 0,
    longitude: Number(s.longitude) || 0,
    geofence_radius_m: Number(s.geofence_radius_m) || 100,
    sla_minutes: Number(s.sla_minutes) || 0,
    sla_minutes_with_charging: s.sla_minutes_with_charging === undefined || s.sla_minutes_with_charging === null
      ? undefined
      : Number(s.sla_minutes_with_charging),
    sla_minutes_without_charging: s.sla_minutes_without_charging === undefined || s.sla_minutes_without_charging === null
      ? undefined
      : Number(s.sla_minutes_without_charging),
    stop_type: s.stop_type || 'DELIVERY',
    is_mandatory: s.is_mandatory !== false,
    notes: String(s.notes || ''),
  });

  /** Nạp danh sách điểm dừng gốc của lộ trình vào trình soạn phiếu. */
  const loadBaseStops = async (routeId: string) => {
    if (!routeId) { setStops([]); return; }
    setBaseLoading(true);
    try {
      const d: any = await apiRequest(`/ev/admin/stops?routeId=${encodeURIComponent(routeId)}&base=true`);
      const list = Array.isArray(d) ? d : [];
      setStops(list.map(toEditorStop));
    } catch (e: any) {
      showToast(`⚠️ ${e?.message || 'Không tải được điểm dừng gốc.'}`);
      setStops([]);
    } finally { setBaseLoading(false); }
  };

  const openCreate = () => {
    setEditingId('');
    setShowForm(true);
    const routeId = form.route_id || routes[0]?.route_id || '';
    setForm({ route_id: routeId, product_name: '', effective_from: today, effective_to: today, reason: '' });
    void loadBaseStops(routeId);
  };

  const openEdit = (r: any) => {
    setEditingId(r.request_id);
    setShowForm(true);
    setForm({
      route_id: r.route_id,
      product_name: r.product_name || '',
      effective_from: String(r.effective_from).slice(0, 10),
      effective_to: String(r.effective_to).slice(0, 10),
      reason: r.reason || '',
    });
    setStops((r.stops || []).map(toEditorStop));
  };

  const closeForm = () => {
    setShowForm(false);
    setEditingId('');
    setStops([]);
  };

  const patchStop = (idx: number, patch: Record<string, any>) => {
    setStops((list) => list.map((s, i) => (i === idx ? { ...s, ...patch } : s)));
  };

  const addStop = () => {
    setStops((list) => [
      ...list,
      {
        stop_id: '', stop_order: list.length + 1, name: '', branch_id: '', address: '',
        latitude: 0, longitude: 0, geofence_radius_m: 100, sla_minutes: 15,
        sla_minutes_with_charging: undefined, sla_minutes_without_charging: undefined,
        stop_type: 'DELIVERY', is_mandatory: true, notes: '',
      },
    ]);
  };

  const removeStop = (idx: number) => {
    setStops((list) => list.filter((_, i) => i !== idx).map((s, i) => ({ ...s, stop_order: i + 1 })));
  };

  const save = async () => {
    if (!form.route_id) return showToast('⚠️ Chọn lộ trình cần đổi!');
    if (!form.effective_from || !form.effective_to) return showToast('⚠️ Chọn khoảng ngày hiệu lực!');
    if (stops.length < 2) return showToast('⚠️ Lộ trình phải có ít nhất 2 điểm dừng!');
    const payloadStops = stops.map((s, i) => ({
      ...(s.stop_id ? { stop_id: s.stop_id } : {}),
      stop_order: i + 1,
      name: String(s.name || '').trim(),
      branch_id: s.branch_id ? String(s.branch_id) : undefined,
      address: String(s.address || '').trim() || undefined,
      latitude: Number(s.latitude) || 0,
      longitude: Number(s.longitude) || 0,
      geofence_radius_m: Number(s.geofence_radius_m) || 100,
      sla_minutes: Number(s.sla_minutes) || 0,
      // Điểm cuối: gửi kèm 2 mốc (bỏ trống → backend dùng sla_minutes).
      ...(s.stop_type === 'END' ? {
        sla_minutes_with_charging: Number(s.sla_minutes_with_charging ?? s.sla_minutes) || 0,
        sla_minutes_without_charging: Number(s.sla_minutes_without_charging ?? s.sla_minutes) || 0,
      } : {}),
      stop_type: s.stop_type,
      is_mandatory: s.is_mandatory !== false,
      notes: String(s.notes || '').trim() || undefined,
    }));
    setBusy('save');
    try {
      if (editingId) {
        await apiRequest(`/ev/admin/route-changes/${encodeURIComponent(editingId)}`, {
          method: 'PUT',
          body: JSON.stringify({
            product_name: form.product_name.trim(),
            effective_from: form.effective_from,
            effective_to: form.effective_to,
            reason: form.reason.trim(),
            stops: payloadStops,
          }),
        });
        showToast('✅ Đã cập nhật phiếu đổi lộ trình.');
      } else {
        await apiRequest('/ev/admin/route-changes', {
          method: 'POST',
          body: JSON.stringify({
            route_id: form.route_id,
            product_name: form.product_name.trim(),
            effective_from: form.effective_from,
            effective_to: form.effective_to,
            reason: form.reason.trim(),
            stops: payloadStops,
          }),
        });
        showToast('✅ Đã tạo phiếu — lộ trình mới có hiệu lực ngay theo khoảng ngày.');
      }
      closeForm();
      await load();
    } catch (e: any) {
      showToast(`⚠️ ${e?.message || 'Lưu phiếu thất bại.'}`);
    } finally { setBusy(''); }
  };

  const cancel = async (r: any) => {
    if (!window.confirm(`Hủy phiếu ${r.request_code || r.request_id}?`)) return;
    setBusy(`${r.request_id}:cancel`);
    try {
      await apiRequest(`/ev/admin/route-changes/${encodeURIComponent(r.request_id)}/cancel`, {
        method: 'POST', body: JSON.stringify({}),
      });
      showToast('🗑️ Đã hủy phiếu đổi lộ trình.');
      await load();
    } catch (e: any) {
      showToast(`⚠️ ${e?.message || 'Hủy phiếu thất bại.'}`);
    } finally { setBusy(''); }
  };

  const routeName = (id: string) => routes.find((r) => r.route_id === id)?.name || id;
  const personName = (id?: string, name?: string) => name || id || '—';

  return (
    <Card>
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '12px' }}>
        <RouteIcon size={17} color="#7C3AED" />
        <span style={{ fontSize: '14px', fontWeight: 900, color: 'var(--text)' }}>Phiếu đổi lộ trình theo sản phẩm</span>
        <span style={{ fontSize: '11px', fontWeight: 700, color: MUTED }}>Admin / Kế toán / Giám đốc / Nhân sự tạo → có hiệu lực ngay (không cần duyệt)</span>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: '7px', flexWrap: 'wrap', alignItems: 'center' }}>
          <select value={statusF} onChange={(e) => setStatusF(e.target.value)}
            style={{ padding: '6px 8px', fontSize: '12px', fontWeight: 700, borderRadius: '8px', border: `1px solid ${BORDER}` }}>
            <option value="">Mọi trạng thái</option>
            {Object.keys(ROUTE_CHANGE_STATUS).map((k) => <option key={k} value={k}>{ROUTE_CHANGE_STATUS[k].text}</option>)}
          </select>
          <button className="btn-secondary" onClick={() => void load()} disabled={busy === 'load'}
            style={{ padding: '6px 11px', fontSize: '12px', fontWeight: 700 }}>
            <RefreshCw size={13} /> Tải lại
          </button>
          {canCreate && (
            <button className="btn-primary" onClick={() => (showForm ? closeForm() : openCreate())}
              style={{ padding: '6px 13px', fontSize: '12px', fontWeight: 800 }}>
              {showForm ? <><ChevronUp size={14} /> Đóng</> : <><Plus size={14} /> Tạo phiếu</>}
            </button>
          )}
        </div>
      </div>

      {String(currentUser?.role || '').toUpperCase() === 'FINANCE' && (
        <div style={{ marginBottom: '10px', padding: '8px 11px', backgroundColor: '#EFF6FF', border: '1px solid #BFDBFE', borderRadius: '9px', fontSize: '11.5px', fontWeight: 700, color: '#1D4ED8', lineHeight: 1.7 }}>
          Tài khoản Kế toán: được tạo / sửa / hủy phiếu đổi lộ trình. Phiếu <b>có hiệu lực ngay</b> khi tạo — áp dụng trực tiếp cho ca &amp; app tài xế.
        </div>
      )}

      {showForm && canCreate && (
        <div style={{ padding: '12px', backgroundColor: BG, border: `1px solid ${BORDER}`, borderRadius: '10px', marginBottom: '14px' }}>
          <div style={{ display: 'flex', gap: '9px', flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: '12px' }}>
            <label style={{ fontSize: '11.5px', fontWeight: 700, color: 'var(--text)' }}>
              Lộ trình *
              <select value={form.route_id} disabled={!!editingId}
                onChange={(e) => { setForm((f) => ({ ...f, route_id: e.target.value })); void loadBaseStops(e.target.value); }}
                style={{ display: 'block', marginTop: '3px', padding: '7px 9px', fontSize: '13px', borderRadius: '8px', border: `1px solid ${BORDER}` }}>
                {routes.map((r: any) => <option key={r.route_id} value={r.route_id}>{r.name}</option>)}
              </select>
            </label>
            <label style={{ fontSize: '11.5px', fontWeight: 700, color: 'var(--text)' }}>
              Sản phẩm áp dụng
              <input value={form.product_name} onChange={(e) => setForm((f) => ({ ...f, product_name: e.target.value }))}
                placeholder="Để trống = áp dụng chung"
                style={{ display: 'block', marginTop: '3px', padding: '7px 9px', fontSize: '13px', borderRadius: '8px', border: `1px solid ${BORDER}`, width: '190px' }} />
            </label>
            <label style={{ fontSize: '11.5px', fontWeight: 700, color: 'var(--text)' }}>
              Hiệu lực từ *
              <input type="date" value={form.effective_from} onChange={(e) => setForm((f) => ({ ...f, effective_from: e.target.value }))}
                style={{ display: 'block', marginTop: '3px', padding: '7px 9px', fontSize: '13px', borderRadius: '8px', border: `1px solid ${BORDER}` }} />
            </label>
            <label style={{ fontSize: '11.5px', fontWeight: 700, color: 'var(--text)' }}>
              Đến ngày *
              <input type="date" value={form.effective_to} onChange={(e) => setForm((f) => ({ ...f, effective_to: e.target.value }))}
                style={{ display: 'block', marginTop: '3px', padding: '7px 9px', fontSize: '13px', borderRadius: '8px', border: `1px solid ${BORDER}` }} />
            </label>
            <label style={{ fontSize: '11.5px', fontWeight: 700, color: 'var(--text)', flex: 1, minWidth: '200px' }}>
              Lý do / ghi chú
              <input value={form.reason} onChange={(e) => setForm((f) => ({ ...f, reason: e.target.value }))}
                placeholder="VD: giao thêm 2 điểm tuyến mới"
                style={{ display: 'block', marginTop: '3px', padding: '7px 9px', fontSize: '13px', borderRadius: '8px', border: `1px solid ${BORDER}`, width: '100%' }} />
            </label>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px', flexWrap: 'wrap' }}>
            <span style={{ fontSize: '12px', fontWeight: 900, color: 'var(--text)' }}>Điểm dừng ({stops.length})</span>
            {baseLoading && <span style={{ fontSize: '11px', color: MUTED, fontWeight: 700 }}>⏳ Đang nạp điểm dừng gốc…</span>}
            <button className="btn-secondary" onClick={addStop} disabled={baseLoading}
              style={{ marginLeft: 'auto', padding: '5px 11px', fontSize: '11.5px', fontWeight: 800 }}>
              <Plus size={13} /> Thêm điểm
            </button>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {stops.map((s, idx) => (
              <div key={idx} style={{ border: `1px solid ${BORDER}`, borderRadius: '9px', padding: '9px', backgroundColor: 'var(--surface)' }}>
                <div style={{ display: 'flex', gap: '7px', flexWrap: 'wrap', alignItems: 'flex-end' }}>
                  <span style={{ width: '22px', height: '22px', borderRadius: '999px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: '11px', fontWeight: 900, backgroundColor: '#7C3AED', color: '#fff', marginBottom: '6px' }}>{idx + 1}</span>
                  <label style={{ fontSize: '10.5px', fontWeight: 700, color: MUTED, flex: 1, minWidth: '150px' }}>
                    Tên điểm
                    <input value={s.name} onChange={(e) => patchStop(idx, { name: e.target.value })}
                      style={{ display: 'block', marginTop: '2px', padding: '6px 8px', fontSize: '12.5px', borderRadius: '7px', border: `1px solid ${BORDER}`, width: '100%' }} />
                  </label>
                  <label style={{ fontSize: '10.5px', fontWeight: 700, color: MUTED, minWidth: '110px' }}>
                    Loại
                    <select value={s.stop_type} onChange={(e) => patchStop(idx, { stop_type: e.target.value })}
                      style={{ display: 'block', marginTop: '2px', padding: '6px 8px', fontSize: '12px', borderRadius: '7px', border: `1px solid ${BORDER}` }}>
                      <option value="START">Xuất phát</option>
                      <option value="DELIVERY">Giao hàng</option>
                      <option value="OFFICE">Văn phòng</option>
                      <option value="CHARGING">Trạm sạc</option>
                      <option value="END">Kết thúc</option>
                    </select>
                  </label>
                  <label style={{ fontSize: '10.5px', fontWeight: 700, color: MUTED, minWidth: '150px' }}>
                    Chi nhánh (tự lấy tên, địa chỉ & toạ độ)
                    <select value={s.branch_id} onChange={(e) => {
                      const bid = e.target.value;
                      const b = branches.find((x: any) => String(x.id) === bid);
                      patchStop(idx, {
                        branch_id: bid,
                        // Chọn chi nhánh → tự điền Tên điểm + cập nhật Địa chỉ & toạ độ
                        // theo đúng dữ liệu cấu hình ở tab Quản Lý Chi Nhánh.
                        ...(b ? {
                          name: String(b.name || '').trim() || s.name,
                          latitude: Number(b.latitude) || 0,
                          longitude: Number(b.longitude) || 0,
                          address: String(b.address || '').trim() || s.address,
                        } : {}),
                      });
                    }}
                      style={{ display: 'block', marginTop: '2px', padding: '6px 8px', fontSize: '12px', borderRadius: '7px', border: `1px solid ${BORDER}` }}>
                      <option value="">— Không gắn —</option>
                      {branches.map((b: any) => <option key={b.id} value={b.id}>{b.name || b.id}</option>)}
                    </select>
                  </label>
                  <label style={{ fontSize: '10.5px', fontWeight: 700, color: MUTED, width: '96px' }}>
                    Vĩ độ
                    <input type="number" step="0.000001" value={s.latitude} onChange={(e) => patchStop(idx, { latitude: Number(e.target.value) })}
                      style={{ display: 'block', marginTop: '2px', padding: '6px 8px', fontSize: '12px', borderRadius: '7px', border: `1px solid ${BORDER}`, width: '100%' }} />
                  </label>
                  <label style={{ fontSize: '10.5px', fontWeight: 700, color: MUTED, width: '96px' }}>
                    Kinh độ
                    <input type="number" step="0.000001" value={s.longitude} onChange={(e) => patchStop(idx, { longitude: Number(e.target.value) })}
                      style={{ display: 'block', marginTop: '2px', padding: '6px 8px', fontSize: '12px', borderRadius: '7px', border: `1px solid ${BORDER}`, width: '100%' }} />
                  </label>
                  {s.stop_type === 'END' ? (
                    <>
                      <label style={{ fontSize: '10.5px', fontWeight: 700, color: MUTED, width: '112px' }} title="Thời gian tối đa từ trạm sạc về điểm cuối khi ca có phiếu sạc">
                        Từ trạm sạc (phút)
                        <input type="number" min={0} value={s.sla_minutes_with_charging ?? s.sla_minutes}
                          onChange={(e) => patchStop(idx, { sla_minutes_with_charging: Number(e.target.value) })}
                          style={{ display: 'block', marginTop: '2px', padding: '6px 8px', fontSize: '12px', borderRadius: '7px', border: `1px solid ${BORDER}`, width: '100%' }} />
                      </label>
                      <label style={{ fontSize: '10.5px', fontWeight: 700, color: MUTED, width: '112px' }} title="Thời gian tối đa từ chi nhánh cuối về điểm cuối khi ca không có phiếu sạc">
                        Từ chi nhánh (phút)
                        <input type="number" min={0} value={s.sla_minutes_without_charging ?? s.sla_minutes}
                          onChange={(e) => patchStop(idx, { sla_minutes_without_charging: Number(e.target.value) })}
                          style={{ display: 'block', marginTop: '2px', padding: '6px 8px', fontSize: '12px', borderRadius: '7px', border: `1px solid ${BORDER}`, width: '100%' }} />
                      </label>
                    </>
                  ) : (
                    <label style={{ fontSize: '10.5px', fontWeight: 700, color: MUTED, width: '86px' }} title="Thời gian di chuyển tối đa từ điểm trước đến điểm này">
                      Từ điểm trước (phút)
                      <input type="number" min={0} value={s.sla_minutes} onChange={(e) => patchStop(idx, { sla_minutes: Number(e.target.value) })}
                        style={{ display: 'block', marginTop: '2px', padding: '6px 8px', fontSize: '12px', borderRadius: '7px', border: `1px solid ${BORDER}`, width: '100%' }} />
                    </label>
                  )}
                  <label style={{ fontSize: '10.5px', fontWeight: 700, color: MUTED, width: '86px' }}>
                    Geofence (m)
                    <input type="number" min={1} value={s.geofence_radius_m} onChange={(e) => patchStop(idx, { geofence_radius_m: Number(e.target.value) })}
                      style={{ display: 'block', marginTop: '2px', padding: '6px 8px', fontSize: '12px', borderRadius: '7px', border: `1px solid ${BORDER}`, width: '100%' }} />
                  </label>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '11px', fontWeight: 700, color: MUTED, marginBottom: '6px' }}>
                    <input type="checkbox" checked={s.is_mandatory !== false} onChange={(e) => patchStop(idx, { is_mandatory: e.target.checked })} />
                    Bắt buộc
                  </label>
                  <button className="btn-secondary" onClick={() => removeStop(idx)}
                    style={{ padding: '5px 9px', fontSize: '11px', fontWeight: 700, color: '#B91C1C', marginBottom: '4px' }}>
                    <XCircle size={12} />
                  </button>
                </div>
                <label style={{ fontSize: '10.5px', fontWeight: 700, color: MUTED, display: 'block', marginTop: '4px' }}>
                  Địa chỉ
                  <input value={s.address} onChange={(e) => patchStop(idx, { address: e.target.value })}
                    style={{ display: 'block', marginTop: '2px', padding: '6px 8px', fontSize: '12px', borderRadius: '7px', border: `1px solid ${BORDER}`, width: '100%' }} />
                </label>
              </div>
            ))}
            {!stops.length && !baseLoading && (
              <div style={{ fontSize: '12px', color: MUTED, fontWeight: 600, padding: '8px 2px' }}>
                Chọn lộ trình để nạp điểm dừng gốc, hoặc bấm “Thêm điểm”.
              </div>
            )}
          </div>

          <div style={{ display: 'flex', gap: '8px', marginTop: '12px', flexWrap: 'wrap' }}>
            <button className="btn-primary" disabled={busy === 'save'} onClick={save}
              style={{ padding: '8px 16px', fontSize: '13px', fontWeight: 800 }}>
              {busy === 'save' ? 'Đang lưu…' : editingId ? 'Lưu thay đổi' : 'Tạo phiếu & áp dụng ngay'}
            </button>
            <button className="btn-secondary" onClick={closeForm} disabled={busy === 'save'}
              style={{ padding: '8px 14px', fontSize: '12.5px', fontWeight: 700 }}>
              Hủy bỏ
            </button>
          </div>
        </div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
        {items.map((r: any) => {
          const st = ROUTE_CHANGE_STATUS[r.status] || ROUTE_CHANGE_STATUS.PENDING;
          const isOpen = openId === r.request_id;
          const isPending = r.status === 'PENDING';
          return (
            <div key={r.request_id} style={{ border: `1.5px solid ${isPending ? '#FDE68A' : BORDER}`, borderRadius: '10px', backgroundColor: isPending ? '#FFFBEB' : 'var(--bg)', overflow: 'hidden' }}>
              <button onClick={() => setOpenId(isOpen ? '' : r.request_id)}
                style={{ width: '100%', display: 'flex', alignItems: 'center', gap: '9px', padding: '11px 13px', background: 'transparent', border: 'none', cursor: 'pointer', textAlign: 'left', flexWrap: 'wrap' }}>
                <span style={{ fontSize: '13px', fontWeight: 900, color: 'var(--text)' }}>
                  {r.request_code || r.request_id.slice(0, 8)}
                </span>
                {pill(st.fg, st.bg, st.text)}
                <span style={{ fontSize: '12px', color: MUTED, fontWeight: 700 }}>
                  🛣️ {r.route_name || routeName(r.route_id)}
                  {r.product_name ? ` • 🧃 ${r.product_name}` : ' • áp dụng chung'}
                </span>
                <span style={{ fontSize: '12px', fontWeight: 800, color: '#7C3AED' }}>
                  {fmtDay(r.effective_from)} → {fmtDay(r.effective_to)}
                </span>
                <span style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '11.5px', fontWeight: 800, color: BRAND }}>
                  {r.stops?.length || 0} điểm {isOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                </span>
              </button>

              {isOpen && (
                <div style={{ padding: '4px 13px 12px', borderTop: `1px solid ${BORDER}` }}>
                  <div style={{ fontSize: '11.5px', color: MUTED, fontWeight: 600, lineHeight: 1.8, marginBottom: '8px' }}>
                    <div>👤 Tạo bởi {personName(r.created_by_name, r.created_by)} • {fmtTime(r.submitted_at)}</div>
                    {r.reason && <div>📝 {r.reason}</div>}
                    {r.approved_at && <div style={{ color: '#047857', fontWeight: 700 }}>✅ Áp dụng bởi {personName(r.approved_by_name, r.approved_by)} • {fmtTime(r.approved_at)}{r.approval_notes ? ` — ${r.approval_notes}` : ''}</div>}
                    {r.rejected_at && <div style={{ color: '#B91C1C', fontWeight: 700 }}>❌ Từ chối bởi {personName(r.rejected_by_name, r.rejected_by)}: {r.rejected_reason || '—'}</div>}
                    {r.cancelled_at && <div>🗑️ Hủy {fmtTime(r.cancelled_at)}{r.cancel_reason ? ` — ${r.cancel_reason}` : ''}</div>}
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    {(r.stops || []).map((s: any) => (
                      <div key={`${r.request_id}-${s.stop_order}`} style={{ display: 'flex', alignItems: 'center', gap: '9px', fontSize: '12px', padding: '6px 9px', borderRadius: '8px', backgroundColor: 'var(--surface)', border: `1px solid ${BORDER}` }}>
                        <span style={{ fontWeight: 900, color: '#7C3AED', width: '18px' }}>{s.stop_order}</span>
                        <span style={{ fontWeight: 800, color: 'var(--text)', flex: 1 }}>{s.name}</span>
                        <span style={{ fontSize: '10.5px', color: MUTED, fontWeight: 700 }}>
                          {s.stop_type}{s.is_mandatory === false ? ' • tùy chọn' : ''}
                          {s.stop_type === 'END'
                            ? ` • 🔌 ${s.sla_minutes_with_charging ?? s.sla_minutes} phút từ trạm sạc • 🏬 ${s.sla_minutes_without_charging ?? s.sla_minutes} phút từ chi nhánh`
                            : ` • ⏱ ${s.sla_minutes} phút từ điểm trước`}
                        </span>
                      </div>
                    ))}
                  </div>

                  <div style={{ display: 'flex', gap: '8px', marginTop: '10px', flexWrap: 'wrap' }}>
                    {canCreate && (isPending || r.status === 'APPROVED') && (
                      <button className="btn-secondary" onClick={() => openEdit(r)}
                        style={{ padding: '7px 14px', fontSize: '12px', fontWeight: 800 }}>
                        Sửa phiếu
                      </button>
                    )}
                    {canCreate && (isPending || r.status === 'APPROVED') && (
                      <button className="btn-secondary" disabled={busy === `${r.request_id}:cancel`} onClick={() => cancel(r)}
                        style={{ padding: '7px 14px', fontSize: '12px', fontWeight: 800, color: '#B91C1C' }}>
                        Hủy phiếu
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          );
        })}
        {!items.length && busy !== 'load' && (
          <div style={{ fontSize: '12.5px', color: MUTED, fontWeight: 600, padding: '14px 4px', lineHeight: 1.7 }}>
            Chưa có phiếu đổi lộ trình nào. Bấm <b>“Tạo phiếu”</b> để đổi lộ trình theo sản phẩm —
            phiếu có hiệu lực ngay, bản đồ và app tài xế tự cập nhật trong khoảng ngày hiệu lực.
          </div>
        )}
      </div>

      <div style={{ marginTop: '14px', padding: '10px 12px', backgroundColor: '#F5F3FF', border: '1px solid #DDD6FE', borderRadius: '9px', fontSize: '11.5px', fontWeight: 600, color: '#5B21B6', lineHeight: 1.7 }}>
        <b>Quy trình:</b> Admin / Kế toán / Giám đốc / Nhân sự tạo phiếu (chọn lộ trình + sản phẩm + khoảng ngày + điểm dừng) →
        <b> có hiệu lực ngay, không cần duyệt</b> → mọi ca có ngày nằm trong khoảng hiệu lực và đúng sản phẩm sẽ dùng lộ trình mới;
        ca ngoài khoảng ngày hoặc khác sản phẩm vẫn chạy lộ trình gốc.
      </div>
    </Card>
  );
};

// ============================================================
// SHELL
// ============================================================
const MilkRouteAdminViewBase: React.FC<MilkRouteAdminProps> = ({ currentUser, allEmployees = [], showToast = () => {} }) => {
  const role = String(currentUser?.role || '').toUpperCase();
  const isEvAdmin = ['ADMIN', 'HR', 'DIRECTOR', 'FLEET_MANAGER', 'FINANCE'].includes(role);
  // Phiếu sạc: bỏ bước HR — Giám đốc hoặc Kế toán duyệt trực tiếp.
  const canApproveCharging = ['ADMIN', 'DIRECTOR', 'FINANCE'].includes(role);
  // Phiếu giải trình điểm quên chấm: duyệt 1 cấp bởi Kế toán / Giám đốc (Admin
  // toàn quyền). HR & Quản lý đội xe chỉ xem.
  const canApproveExplanation = ['ADMIN', 'DIRECTOR', 'FINANCE'].includes(role);
  const canManage = ['ADMIN', 'FLEET_MANAGER'].includes(role);
  // Thời gian lộ trình (SLA từng chặng): Admin / Quản lý đội xe / Kế toán / Giám đốc.
  const canEditTiming = ['ADMIN', 'FLEET_MANAGER', 'FINANCE', 'DIRECTOR'].includes(role);
  // Phiếu đổi lộ trình: Admin / Nhân sự / Kế toán / Giám đốc tạo là có hiệu lực
  // ngay, không cần bước ký duyệt.
  const canCreateRouteChange = ['ADMIN', 'HR', 'FINANCE', 'DIRECTOR'].includes(role);
  // Bảng lương tài xế: CHỈ tài khoản Kế toán (FINANCE) thấy tab con này.
  const canPayroll = role === 'FINANCE';

  const [tab, setTab] = useState<SubTab>('map');

  // Chế độ TEST phân hệ vận chuyển: Admin bật → tài xế điểm danh tự do
  // (không cần đúng quy trình); tắt → quy trình bình thường trở lại.
  const canToggleTest = role === 'ADMIN';
  const [testMode, setTestMode] = useState(false);
  const [testModeBusy, setTestModeBusy] = useState(false);

  // App.tsx tick 1 giây (đồng hồ lịch giao diện sự kiện) làm prop showToast đổi
  // identity. Nếu đưa thẳng xuống view con, `load` (useCallback phụ thuộc
  // showToast) bị tạo lại mỗi giây → `useEffect` gọi lại 3 API/giây khiến tab
  // "Ca vận chuyển"/"Phiếu đổi lộ trình" giật, lag. Giữ identity ổn định.
  const toastRef = useRef(showToast);
  toastRef.current = showToast;
  const toast = useCallback((m: string) => toastRef.current(m), []);

  // Đọc trạng thái Test hiện tại khi mở phân hệ (mọi vai trò EV_ADMIN đều thấy
  // cảnh báo; chỉ ADMIN có nút bật/tắt).
  useEffect(() => {
    let alive = true;
    apiRequest('/ev/admin/test-mode')
      .then((r: any) => { if (alive) setTestMode(!!r?.enabled); })
      .catch(() => null);
    return () => { alive = false; };
  }, []);

  const toggleTestMode = useCallback(async () => {
    const next = !testMode;
    const ok = window.confirm(next
      ? 'BẬT chế độ TEST?\n\nTài xế sẽ điểm danh được ở bất kỳ chi nhánh/điểm dừng nào, không cần đúng thứ tự hay khoảng cách; ca chạy trong lúc test KHÔNG tính công và KHÔNG bị phạt.\n\nChỉ dùng để chạy thử — nhớ TẮT sau khi xong.'
      : 'TẮT chế độ TEST và trở lại quy trình điểm danh bình thường?');
    if (!ok) return;
    setTestModeBusy(true);
    try {
      const r: any = await apiRequest('/ev/admin/test-mode', {
        method: 'PUT',
        body: JSON.stringify({ enabled: next }),
      });
      setTestMode(!!r?.enabled);
      toast(next
        ? 'Đã BẬT chế độ Test — tài xế điểm danh tự do tại mọi chi nhánh.'
        : 'Đã TẮT chế độ Test — quy trình điểm danh hoạt động bình thường.');
    } catch (e: any) {
      toast(e?.message || 'Không đổi được chế độ Test');
    } finally {
      setTestModeBusy(false);
    }
  }, [testMode, toast]);

  // Đổi vai trò giữa chừng đang ở màn Lương -> đá về Live Map (tránh render màn bị ẩn).
  useEffect(() => {
    if (tab === 'payroll' && !canPayroll) setTab('map');
  }, [tab, canPayroll]);

  if (!isEvAdmin) {
    return (
      <Card>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', fontSize: '13px', fontWeight: 700, color: '#B91C1C' }}>
          <AlertTriangle size={17} /> Tài khoản của bạn không có quyền quản lý vận chuyển (EV_ADMIN_ROLES).
        </div>
      </Card>
    );
  }

  const TABS: Array<{ id: SubTab; label: string; icon: any }> = [
    { id: 'map', label: 'Live Map', icon: MapPin },
    { id: 'fleet', label: 'Xe & Lộ trình', icon: Truck },
    { id: 'route-changes', label: 'Phiếu đổi lộ trình', icon: RouteIcon },
    { id: 'shifts', label: 'Ca vận chuyển', icon: CalendarClock },
    { id: 'charging', label: 'Phiếu sạc', icon: BatteryCharging },
    { id: 'explanation', label: 'Giải trình', icon: ClipboardList },
    // Lương tài xế: chỉ FINANCE (Kế toán) — các vai trò khác không thấy tab này.
    ...(canPayroll ? [{ id: 'payroll' as SubTab, label: 'Lương tài xế', icon: Wallet }] : []),
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', flexWrap: 'wrap' }}>
        <div style={{ minWidth: 0 }}>
          <h1 style={{ fontSize: '19px', fontWeight: 900, margin: 0, color: 'var(--text)', display: 'flex', alignItems: 'center', gap: '9px' }}>
            <Truck size={21} color="#0F766E" /> Vận chuyển sữa — Quản lý tài xế & định vị GPS
          </h1>
          <p style={{ fontSize: '12.5px', color: 'var(--text-muted)', margin: '4px 0 0', fontWeight: 600 }}>
            Live Map realtime • SLA + phạt tự động • phiếu sạc duyệt 1 cấp • giải trình điểm quên chấm • phân ca tài xế • bảng lương theo kỳ
          </p>
        </div>
        {/* Nút Test: chỉ ADMIN đổi được; vai trò khác chỉ thấy cảnh báo bên dưới. */}
        {canToggleTest && (
          <button
            onClick={() => void toggleTestMode()}
            disabled={testModeBusy}
            title={testMode
              ? 'Đang BẬT: tài xế điểm danh tự do (không tính lương/phạt). Bấm để tắt.'
              : 'Bật chế độ chạy thử: tài xế điểm danh được ở mọi chi nhánh.'}
            style={{
              marginLeft: 'auto',
              display: 'inline-flex', alignItems: 'center', gap: '7px',
              padding: '8px 15px', borderRadius: '10px', fontSize: '12.5px', fontWeight: 800,
              cursor: testModeBusy ? 'wait' : 'pointer',
              border: testMode ? '1.5px solid #B91C1C' : `1px solid ${BORDER}`,
              backgroundColor: testMode ? '#FEF2F2' : 'var(--surface)',
              color: testMode ? '#B91C1C' : '#475569',
              opacity: testModeBusy ? 0.6 : 1,
            }}
          >
            <FlaskConical size={15} /> {testModeBusy ? 'Đang lưu…' : testMode ? 'Tắt Test' : 'Test'}
          </button>
        )}
      </div>

      {testMode && (
        <div style={{
          display: 'flex', alignItems: 'flex-start', gap: '9px',
          padding: '11px 14px', borderRadius: '10px',
          border: '1.5px dashed #F59E0B', backgroundColor: '#FFFBEB',
          fontSize: '12.5px', fontWeight: 700, color: '#92400E', lineHeight: 1.5,
        }}>
          <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: '1px' }} />
          <div>
            <div>ĐANG BẬT CHẾ ĐỘ TEST — tài xế điểm danh được ở mọi chi nhánh, không cần đúng thứ tự/khoảng cách.</div>
            <div style={{ fontWeight: 600, marginTop: '2px' }}>
              Các ca chạy trong thời gian này được đánh dấu “TEST_MODE” và <b>không tính công, không tính phạt</b>. Nhớ tắt sau khi chạy thử.
            </div>
          </div>
        </div>
      )}

      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', borderBottom: `1px solid ${BORDER}`, paddingBottom: '10px' }}>
        {TABS.map((t) => {
          const Icon = t.icon;
          const active = tab === t.id;
          return (
            <button key={t.id} onClick={() => setTab(t.id)}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: '7px',
                padding: '8px 15px', borderRadius: '999px', fontSize: '12.5px', fontWeight: 800, cursor: 'pointer',
                border: active ? '1.5px solid #0F766E' : `1px solid ${BORDER}`,
                backgroundColor: active ? '#F0FDFA' : 'var(--surface)',
                color: active ? '#0F766E' : 'var(--text-muted)',
              }}>
              <Icon size={15} /> {t.label}
            </button>
          );
        })}
      </div>

      {tab === 'map' && <LiveMapView showToast={toast} />}
      {tab === 'fleet' && <FleetView allEmployees={allEmployees} showToast={toast} canManage={canManage} canEditTiming={canEditTiming} />}
      {tab === 'route-changes' && (
        <RouteChangesView showToast={toast} canCreate={canCreateRouteChange} currentUser={currentUser} />
      )}
      {tab === 'shifts' && <ShiftsView allEmployees={allEmployees} showToast={toast} canManage={canManage} />}
      {tab === 'charging' && <ChargingView showToast={toast} canApprove={canApproveCharging} allEmployees={allEmployees} />}
      {tab === 'explanation' && <ExplanationView showToast={toast} canApprove={canApproveExplanation} allEmployees={allEmployees} />}
      {tab === 'payroll' && canPayroll && <PayrollView allEmployees={allEmployees} showToast={toast} canManage={canPayroll} />}
    </div>
  );
};

/**
 * memo: App tick 1 giây (đồng hồ sự kiện giao diện) không làm cả phân hệ vận
 * chuyển re-render. Chỉ render lại khi currentUser / danh sách nhân sự / toast
 * thực sự đổi.
 */
export const MilkRouteAdminView = React.memo(MilkRouteAdminViewBase);
