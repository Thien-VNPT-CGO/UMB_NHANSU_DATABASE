/**
 * HỆ THỐNG KIỂM SOÁT & XỬ LÝ VI PHẠM
 * ==================================
 * Web app riêng "Tòa Án Tối Cao Ụm Bò Milk".
 *
 * - Đăng nhập bằng PIN 8 số, mỗi PIN ứng với một tài khoản:
 *     + ADMIN   — toàn quyền (mặc định 12345678).
 *     + CREATOR — chỉ lập phiếu, không duyệt/không sửa tiền (mặc định 68686868).
 * - Quy chế + phiếu vi phạm lưu trong system settings (tab CAU_HINH_HE_THONG)
 *   để đi theo luồng đồng bộ Sheet sẵn có.
 * - Chỉ phiếu ĐÃ DUYỆT mới:
 *     1) sinh PDF và đẩy lên Drive theo cây THÁNG / CHI NHÁNH / NGÀY / NHÂN VIÊN;
 *     2) cộng tổng phạt vào TRỪ KPI của bảng DULIEU_LUONG_KY tháng tương ứng;
 *     3) nối tên quy chế + ngày vi phạm vào cột Ghi Chú.
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import PDFDocument from 'pdfkit';
import { ISheetsRepository } from '../repositories/sheets.interface.js';
import { AuthenticatedRequest } from '../middlewares/auth.middleware.js';
import { getJwtSecret } from './auth.service.js';
import { hashPassword, verifyPassword } from './password.service.js';
import { getDriveStorage } from './drive-storage.service.js';

// ---------------------------------------------------------------- constants
export const VIOLATION_REGULATIONS_KEY = 'violationRegulations';
export const VIOLATION_TICKETS_KEY = 'violationTickets';
export const VIOLATION_ACCOUNT_KEY = 'violationPortalAccount';
/** Danh sách tài khoản cổng vi phạm (ADMIN + CREATOR). */
export const VIOLATION_ACCOUNTS_KEY = 'violationPortalAccounts';
export const VIOLATION_ADMIN_ACCOUNT_ID = 'VIOLATION_PORTAL';
export const VIOLATION_STAFF_ACCOUNT_ID = 'VIOLATION_STAFF';
export const VIOLATION_STAFF_DISPLAY_NAME = 'Nhân viên lập phiếu';
export type ViolationRole = 'ADMIN' | 'CREATOR';
/** Mốc cập nhật dữ liệu cổng vi phạm — chống pull Sheets cũ ghi đè dữ liệu vừa lưu. */
export const VIOLATION_SETTINGS_STAMP_KEY = 'violationSettingsUpdatedAt';
/** Phiên bản bộ quy chế mặc định (đổi khi cập nhật bảng lỗi công ty). */
export const VIOLATION_CATALOG_KEY = 'violationCatalogVersion';
export const VIOLATION_CATALOG_VERSION = '2026-11-13';

export const VIOLATION_PORTAL_DISPLAY_NAME = 'Tòa Án Tối Cao Ụm Bò Milk';
export const VIOLATION_PORTAL_SYSTEM_NAME = 'HỆ THỐNG KIỂM SOÁT & XỬ LÝ VI PHẠM';
export const VIOLATION_DEFAULT_PIN = '12345678';
/** PIN mặc định của tài khoản nhân viên lập phiếu (CREATOR). */
export const VIOLATION_STAFF_PIN = '68686868';
/** Giữ tên cũ cho tương thích: PIN cấp lại của tài khoản nhân viên. */
export const VIOLATION_RESET_PIN = VIOLATION_STAFF_PIN;
export const VIOLATION_PIN_RE = /^\d{8}$/;

export const VIOLATION_DRIVE_ROOT_ID = '1ZX8PitPsemXHjZz7ftPJR-Y10PgWOb-h';
export const VIOLATION_DRIVE_ROOT_NAME = '05. LỖI VI PHẠM QUY CHẾ CÔNG TY';

export type ViolationTicketStatus = 'PENDING' | 'APPROVED';

export interface ViolationRegulation {
  regulation_id: string;
  code: string;
  name: string;
  description: string;
  category: string;
  fine_amount: number;
  /** Mức phạt không quy đổi được ra số tiền (VD: 10% lương, Công ty quyết định). */
  fine_note?: string;
  active: boolean;
  created_at: string;
  updated_at: string;
  created_by?: string;
}

export interface ViolationTicketItem {
  regulation_id: string;
  name: string;
  category: string;
  fine_amount: number;
  fine_note?: string;
}

export interface ViolationTicket {
  ticket_id: string;
  ticket_code: string;
  employee_id: string;
  employee_code?: string;
  employee_name: string;
  branch_id: string;
  branch_name: string;
  violation_date: string;      // YYYY-MM-DD
  period: string;              // YYYY-MM
  items: ViolationTicketItem[];
  total_amount: number;
  note?: string;
  status: ViolationTicketStatus;
  created_by: string;
  created_by_name?: string;
  created_at: string;
  updated_at: string;
  approved_by?: string;
  approved_by_name?: string;
  approved_at?: string;
  payroll_applied_amount?: number;
  payroll_applied_at?: string;
  payroll_period?: string;
  drive_file_id?: string;
  drive_view_url?: string;
  drive_synced_at?: string;
  drive_sync_status?: 'PENDING' | 'SYNCED' | 'ERROR' | 'NOT_CONFIGURED';
  drive_sync_error?: string;
  /** Tổng phạt gốc trước lần điều chỉnh đầu tiên (lưu vết). */
  original_total_amount?: number;
  adjusted_by?: string;
  adjusted_by_name?: string;
  adjusted_at?: string;
}

export interface ViolationPortalAccount {
  account_id: string;
  display_name: string;
  system_name: string;
  /** ADMIN = toàn quyền; CREATOR = chỉ lập phiếu, không duyệt/không sửa tiền. */
  role: ViolationRole;
  pin_hash: string;
  pin_version: number;
  must_change_pin: boolean;
  last_login_at?: string;
  reset_at?: string;
  created_at: string;
  updated_at: string;
}

export interface ViolationEmployeeRow {
  employee_id: string;
  employee_code: string;
  full_name: string;
  branch_id: string;
  branch_name: string;
  employment_status: string;
}

export interface ViolationActor {
  id: string;
  name?: string;
  role?: ViolationRole;
}

/** Toàn quyền cho ADMIN. */
const ADMIN_CAPABILITIES = [
  { code: 'REGULATIONS_VIEW', name: 'Tra cứu Quy chế Công ty', description: 'Xem toàn bộ lỗi vi phạm và mức phạt đang áp dụng.' },
  { code: 'VIOLATION_CREATE', name: 'Bắt lỗi vi phạm', description: 'Lập phiếu vi phạm cho bất kỳ nhân viên nào trong hệ thống.' },
  { code: 'VIOLATION_DRAFT', name: 'Lưu tạm phiếu', description: 'Lưu phiếu vào khu vực Chưa duyệt để kiểm tra lại.' },
  { code: 'VIOLATION_APPROVE', name: 'Duyệt phiếu vi phạm', description: 'Duyệt thẳng hoặc duyệt phiếu đang chờ — kích hoạt đồng bộ Drive và TRỪ KPI.' },
  { code: 'VIOLATION_ADJUST_FINE', name: 'Điều chỉnh mức phạt trên phiếu', description: 'Sửa mức phạt tùy ý cho từng lỗi trước khi lưu/duyệt.' },
  { code: 'REGULATIONS_MANAGE', name: 'Điều chỉnh Quy chế', description: 'Thêm – sửa – xóa quy chế và mức phạt, đồng bộ realtime.' },
  { code: 'PAYROLL_KPI_SYNC', name: 'Đồng bộ TRỪ KPI', description: 'Ghi tổng phạt vào TRỪ KPI và ghi chú của kỳ lương tháng vi phạm.' },
  { code: 'DRIVE_ARCHIVE', name: 'Lưu trữ Drive tối cao', description: 'Đẩy phiếu đã duyệt lên Drive theo cây THÁNG / CHI NHÁNH / NGÀY / NHÂN VIÊN.' },
  { code: 'ACCOUNT_SECURITY', name: 'Quản trị mã PIN tối cao', description: 'Đổi PIN 8 số và cấp lại PIN khẩn cấp theo quy trình bảo mật.' },
  { code: 'PERSONAL_SOVEREIGNTY', name: 'Thông tin cá nhân tối cao', description: 'Xem đầy đủ thẩm quyền, dấu ấn phiên và trạng thái bảo mật của tài khoản.' },
];

/** Tài khoản nhân viên: chỉ tra cứu quy chế để chọn lỗi và lập phiếu nháp. */
const CREATOR_CAPABILITIES = ADMIN_CAPABILITIES.filter(capability =>
  ['REGULATIONS_VIEW', 'VIOLATION_CREATE', 'VIOLATION_DRAFT', 'ACCOUNT_SECURITY', 'PERSONAL_SOVEREIGNTY'].includes(capability.code),
);

export function violationCapabilitiesFor(role: ViolationRole) {
  return role === 'ADMIN' ? ADMIN_CAPABILITIES : CREATOR_CAPABILITIES;
}

/** Giữ xuất cũ (toàn bộ thẩm quyền) cho nơi khác nếu còn tham chiếu. */
export const VIOLATION_CAPABILITIES = ADMIN_CAPABILITIES;

// ---------------------------------------------------------------- defaults
/**
 * Bộ quy chế gốc theo bảng "QUY CHẾ LÀM VIỆC DÀNH CHO NHÂN VIÊN TẠI CỬA HÀNG".
 * `fine_note` dùng cho các mức phạt không quy ra số tiền cố định (% lương,
 * công ty quyết định, tự chịu trách nhiệm, buộc thôi việc...).
 */
type RegulationSeed = {
  code: string;
  name: string;
  category: string;
  fine_amount: number;
  fine_note?: string;
  description: string;
};

const DEFAULT_REGULATION_SEEDS: RegulationSeed[] = [
  // 1. Tác phong
  { code: 'VAO TRE 5P', name: 'Vào trễ 5 phút', category: 'TÁC PHONG', fine_amount: 30_000, description: 'Vào trễ ca làm việc: 30k (5 phút).' },
  { code: 'VAO TRE 30P', name: 'Vào trễ 30 phút', category: 'TÁC PHONG', fine_amount: 0, fine_note: '50% lương/ ca', description: 'Vào trễ ca làm việc: 50% ngày lương (30 phút).' },
  { code: 'VAO TRE >= 60P', name: 'Vào trễ từ 60 phút', category: 'TÁC PHONG', fine_amount: 0, fine_note: '100% lương/ ca', description: 'Vào trễ ca làm việc: 100% ngày lương (60 phút) nếu không có lý do chính.' },
  { code: 'RA SOM', name: 'Ra sớm', category: 'TÁC PHONG', fine_amount: 50_000, description: 'Ra ca sớm trước quy định: 50k/ lần.' },
  { code: 'SAI DP', name: 'Sai đồng phục', category: 'TÁC PHONG', fine_amount: 50_000, description: 'Đồng phục sai quy định: 50k/ lần.' },
  { code: 'KH COMPLAIN', name: 'Khách complain', category: 'TÁC PHONG', fine_amount: 100_000, description: 'Khách complain (sẽ check lại lý do): 100k/ lần.' },
  { code: 'SD DT', name: 'Sử dụng điện thoại làm việc riêng', category: 'TÁC PHONG', fine_amount: 50_000, description: 'Sử dụng điện thoại làm việc riêng: 50k/ lần.' },
  { code: 'KO DON DEP CH', name: 'Không dọn dẹp cửa hàng', category: 'TÁC PHONG', fine_amount: 50_000, description: 'Không dọn dẹp, sắp xếp gọn gàng, sạch sẽ khu vực làm việc: 50k/ lần.' },
  { code: 'KO TAT MO', name: 'Không mở/tắt thiết bị điện', category: 'TÁC PHONG', fine_amount: 30_000, description: 'Không mở/tắt các thiết bị điện theo đúng quy định: 30k/ lần.' },

  // 2. Vận hành
  { code: 'BO CA LAM 1', name: 'Bỏ ca làm lần 1', category: 'VẬN HÀNH', fine_amount: 0, fine_note: '10% lương/ tháng', description: 'Tự ý bỏ ca trực, báo sai giờ, không tìm được bạn thay thế: lần đầu tiên phạt 10% lương.' },
  { code: 'BO CA LAM 2', name: 'Bỏ ca làm lần 2', category: 'VẬN HÀNH', fine_amount: 0, fine_note: '20% lương/ tháng', description: 'Tự ý bỏ ca trực, báo sai giờ, không tìm được bạn thay thế: lần 2 phạt 20% lương.' },
  { code: 'BO CA LAM 3', name: 'Bỏ ca làm lần 3', category: 'VẬN HÀNH', fine_amount: 0, fine_note: 'Sa thải', description: 'Tự ý bỏ ca trực, báo sai giờ, không tìm được bạn thay thế: lần 3 sẽ chính thức sa thải.' },
  { code: 'TU Y GUI CAC VAT PHAM KHAC SANG CHI NHANH KHAC', name: 'Tự ý gửi vật phẩm sang chi nhánh khác', category: 'VẬN HÀNH', fine_amount: 100_000, description: 'Không gửi các vật phẩm khác ngoài phạm vi của doanh nghiệp từ xưởng đến cửa hàng, hoặc từ cửa hàng này sang cửa hàng khác: 100k/ lần.' },
  { code: 'KHONG XUAT BILL TU Y DUA/BAN', name: 'Không xuất bill, tự ý đưa/bán', category: 'VẬN HÀNH', fine_amount: 50_000, fine_note: '+ bồi hoàn full giá trị đơn hàng', description: 'Không xuất bill mà tự ý đưa sản phẩm cho khách hoặc nhân viên khác không có nhiệm vụ trong ca trực: phạt 50k/ lần + bồi hoàn full giá trị của đơn hàng.' },
  { code: 'BO TRONG / DIEN SAI KHONG KIEM DEN LAI / BBKK', name: 'Bỏ trống / điền sai không kiểm đến lại / BBKK', category: 'VẬN HÀNH', fine_amount: 20_000, description: 'Bỏ trống, điền sai bên kiểm bàn giao hóa, biên bản bàn giao công cụ dụng cụ, phiếu hủy hàng, biên bản bàn giao tiền mặt: phạt 20k/ lần cho 1 biên bản.' },
  { code: 'LON TIEN/CAI NHAU VOI KH', name: 'Lộn tiền / cãi nhau với khách', category: 'VẬN HÀNH', fine_amount: 0, fine_note: 'Công ty quyết định', description: 'Lộn tiền hoặc cãi nhau với khách trong cửa hàng: sa thải và đền bù theo quy chế của Công ty.' },
  { code: 'DUA GION CHUI THE', name: 'Đùa giỡn, chửi thề', category: 'VẬN HÀNH', fine_amount: 100_000, description: 'Đùa giỡn, chửi thề trong lúc làm việc: 100k/ lần.' },
  { code: 'GIU THEU/SAI SP', name: 'Giữ đơn sai sản phẩm', category: 'VẬN HÀNH', fine_amount: 0, fine_note: 'Tự chịu trách nhiệm', description: 'Giữ đơn sai (số lượng, loại sản phẩm): chịu phần tiền sản phẩm đúng mà khách đã order, chịu luôn phí ship gửi hàng lại cho khách.' },
  { code: 'QUEN GUI DON CHO KH', name: 'Quên gửi đơn cho khách', category: 'VẬN HÀNH', fine_amount: 20_000, description: 'Quên gửi đơn cho khách: liên hệ khách để ship lại, phạt 20k/ lần.' },
  { code: 'QUEN GUI DON CHO KH. KH HUY', name: 'Quên gửi đơn - khách hủy', category: 'VẬN HÀNH', fine_amount: 50_000, description: 'Khách hủy không nhận đơn nữa: phạt 50k/ lần.' },
  { code: 'KHONG CHUP DON APP/SALE + HOA DON', name: 'Không chụp đơn app/sale + hóa đơn', category: 'VẬN HÀNH', fine_amount: 30_000, description: 'Gửi đơn ship app, bill ngoài không chụp số lượng, hóa đơn đi kèm gửi group zalo nội bộ: 30k/ lần.' },
  { code: 'CAC LOI VI PHAM LIEN QUAN DEN DATE', name: 'Các lỗi vi phạm liên quan đến date', category: 'VẬN HÀNH', fine_amount: 30_000, description: 'Tất cả các lỗi vi phạm liên quan đến date (bán sản phẩm đã cận date, quá hạn sử dụng, không kiểm tra lỗi date khi nhập hàng, khi bán hàng,...): phạt 30k/ chai tùy theo số lượng.' },
  { code: 'SAP XEP SUA KHONG NGAN NGAN', name: 'Sắp xếp không ngăn nắp', category: 'VẬN HÀNH', fine_amount: 30_000, description: 'Sắp xếp không ngăn nắp, phân loại không đúng theo từng loại sản phẩm: phạt 30k/ lần.' },
  { code: 'KHONG KTR KHI SUA CO DUE HIEU KHAC THUONG', name: 'Không kiểm tra sản phẩm có dấu hiệu khác thường', category: 'VẬN HÀNH', fine_amount: 50_000, description: 'Không kiểm tra, quan sát bằng mắt sản phẩm có dấu hiệu khác thường mà giao cho khách; nếu khách complain phạt 50k/ lần.' },
  { code: 'LAM HU TS CONG TY', name: 'Làm hư tài sản công ty', category: 'VẬN HÀNH', fine_amount: 0, fine_note: 'Tự chịu trách nhiệm', description: 'Không bảo quản làm hư hao, mất tài sản của công ty: phải tự mua lại đền.' },
  { code: 'KO TAT/BAT MON', name: 'Không tắt/bật món', category: 'VẬN HÀNH', fine_amount: 30_000, fine_note: '30k/ loại sản phẩm', description: 'Không nhập hàng không báo tắt món (đối với cửa hàng không có App) hoặc không tự động bật/tắt món (đối với cửa hàng đã được cài đặt App) quá 15 phút: phạt 30k/ loại sản phẩm không bật/tắt.' },
  { code: 'TU Y BAM CHI', name: 'Tự ý bấm chiết khấu', category: 'VẬN HÀNH', fine_amount: 50_000, description: 'Tự bấm chiết khấu theo quản lý: tự bỏ tiền vào két cho đủ, phạt 50k/ lần vi phạm.' },
  { code: 'TU Y BO CAC HOA DON', name: 'Tự ý bỏ các hóa đơn', category: 'VẬN HÀNH', fine_amount: 100_000, description: 'Tự bỏ, không lưu trữ hóa đơn - chứng từ liên quan đến cửa hàng: 100k/ lần.' },
  { code: 'GIAN LAN, KHONG TRUNG THUC', name: 'Gian lận, không trung thực', category: 'VẬN HÀNH', fine_amount: 0, fine_note: 'Công ty quyết định', description: 'Phát hiện gian lận, không trung thực trong quá trình làm việc: lập biên bản cảnh cáo lần 1 + đền bù theo mức độ tổn thất của công ty; lần 2 sẽ bị sa thải + đền bù theo mức độ tổn thất của công ty.' },
  { code: 'KHONG KTR BAO TON DE HET', name: 'Không kiểm tra bảo tồn để hết', category: 'VẬN HÀNH', fine_amount: 50_000, description: 'Không kiểm tra bảo tồn nguyên vật liệu (bao nilon, tủ giữ nhiệt, ly, ống hút, giấy in bill,...) để hết hàng: phạt 50k/ lần vi phạm.' },
  { code: 'LAP 3 BIEN BAN', name: 'Lập 3 biên bản', category: 'VẬN HÀNH', fine_amount: 0, fine_note: 'Buộc thôi việc', description: 'Nhân viên bị lập từ 3 biên bản/ tháng bắt buộc bị thôi việc.' },
  { code: 'KHONG LUU THONG TIN KHACH', name: 'Không lưu thông tin khách', category: 'VẬN HÀNH', fine_amount: 10_000, description: 'Không lưu thông tin khách.' },
];

const DEFAULT_REGULATIONS: ViolationRegulation[] = DEFAULT_REGULATION_SEEDS.map((seed, index) => ({
  regulation_id: `VIO_${String(index + 1).padStart(3, '0')}`,
  code: seed.code,
  name: seed.name,
  description: seed.description,
  category: seed.category,
  fine_amount: seed.fine_amount,
  fine_note: seed.fine_note,
  active: true,
  created_at: '2026-11-13T00:00:00.000Z',
  updated_at: '2026-11-13T00:00:00.000Z',
  created_by: 'SYSTEM',
}));

/** Mã bộ quy chế cũ (trước 2026-11-13) — thay thế khi nâng phiên bản bộ luật. */
const LEGACY_REGULATION_CODES = new Set(
  Array.from({ length: 14 }, (_, i) => `QC-${String(i + 1).padStart(3, '0')}`),
);

// ---------------------------------------------------------------- helpers
let settingsLock: Promise<unknown> = Promise.resolve();
function withViolationLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = settingsLock.then(fn, fn);
  settingsLock = run.then(() => undefined, () => undefined);
  return run;
}

export function vnd(value: unknown): string {
  return `${Math.round(Number(value) || 0).toLocaleString('vi-VN')}đ`;
}

function vnToday(): string {
  return new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
}

function normalizeDate(input: unknown): string {
  const raw = String(input || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(raw)) {
    const [d, m, y] = raw.split('/');
    return `${y}-${m}-${d}`;
  }
  const t = Date.parse(raw);
  if (Number.isFinite(t)) return new Date(t + 7 * 3_600_000).toISOString().slice(0, 10);
  return vnToday();
}

function shortDate(iso: string): string {
  const [y, m, d] = String(iso || '').slice(0, 10).split('-');
  return d && m && y ? `${d}/${m}/${y}` : String(iso || '');
}

function safeMoney(v: unknown): number {
  const n = Number(String(v ?? '').replace(/[^\d.-]/g, ''));
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(n);
}

function normalizeRegulation(raw: any): ViolationRegulation | null {
  if (!raw || typeof raw !== 'object' || !(raw.regulation_id || raw.name)) return null;
  const now = new Date().toISOString();
  const name = String(raw.name || '').trim().slice(0, 200);
  if (!name) return null;
  const fineNote = String(raw.fine_note || '').trim().slice(0, 120);
  return {
    regulation_id: String(raw.regulation_id || `REG_${randomUUID()}`),
    code: String(raw.code || '').trim().slice(0, 80) || `QC-${String(raw.regulation_id || '').replace(/\D/g, '').slice(-3).padStart(3, '0')}`,
    name,
    description: String(raw.description || '').slice(0, 2000),
    category: String(raw.category || 'CHUNG').trim().slice(0, 60) || 'CHUNG',
    fine_amount: safeMoney(raw.fine_amount),
    fine_note: fineNote || undefined,
    active: raw.active !== false,
    created_at: String(raw.created_at || now),
    updated_at: String(raw.updated_at || now),
    created_by: raw.created_by ? String(raw.created_by) : undefined,
  };
}

function normalizeTicket(raw: any): ViolationTicket | null {
  if (!raw || typeof raw !== 'object' || !raw.ticket_id) return null;
  const items = Array.isArray(raw.items) ? raw.items.map((it: any) => ({
    regulation_id: String(it?.regulation_id || ''),
    name: String(it?.name || 'Lỗi vi phạm').slice(0, 200),
    category: String(it?.category || 'CHUNG').slice(0, 60),
    fine_amount: safeMoney(it?.fine_amount),
    fine_note: it?.fine_note ? String(it.fine_note).slice(0, 120) : undefined,
  })) : [];
  const date = normalizeDate(raw.violation_date || raw.created_at);
  return {
    ticket_id: String(raw.ticket_id),
    ticket_code: String(raw.ticket_code || raw.ticket_id),
    employee_id: String(raw.employee_id || ''),
    employee_code: raw.employee_code ? String(raw.employee_code) : undefined,
    employee_name: String(raw.employee_name || ''),
    branch_id: String(raw.branch_id || ''),
    branch_name: String(raw.branch_name || raw.branch_id || ''),
    violation_date: date,
    period: String(raw.period || date.slice(0, 7)),
    items,
    total_amount: items.reduce((s: number, it: ViolationTicketItem) => s + it.fine_amount, 0),
    note: raw.note ? String(raw.note).slice(0, 4000) : undefined,
    status: raw.status === 'APPROVED' ? 'APPROVED' : 'PENDING',
    created_by: String(raw.created_by || 'VIOLATION_PORTAL'),
    created_by_name: raw.created_by_name ? String(raw.created_by_name) : undefined,
    created_at: String(raw.created_at || new Date().toISOString()),
    updated_at: String(raw.updated_at || new Date().toISOString()),
    approved_by: raw.approved_by ? String(raw.approved_by) : undefined,
    approved_by_name: raw.approved_by_name ? String(raw.approved_by_name) : undefined,
    approved_at: raw.approved_at ? String(raw.approved_at) : undefined,
    payroll_applied_amount: raw.payroll_applied_amount !== undefined ? safeMoney(raw.payroll_applied_amount) : undefined,
    payroll_applied_at: raw.payroll_applied_at ? String(raw.payroll_applied_at) : undefined,
    payroll_period: raw.payroll_period ? String(raw.payroll_period) : undefined,
    drive_file_id: raw.drive_file_id ? String(raw.drive_file_id) : undefined,
    drive_view_url: raw.drive_view_url ? String(raw.drive_view_url) : undefined,
    drive_synced_at: raw.drive_synced_at ? String(raw.drive_synced_at) : undefined,
    drive_sync_status: ['PENDING', 'SYNCED', 'ERROR', 'NOT_CONFIGURED'].includes(raw.drive_sync_status)
      ? raw.drive_sync_status
      : undefined,
    drive_sync_error: raw.drive_sync_error ? String(raw.drive_sync_error).slice(0, 500) : undefined,
    original_total_amount: raw.original_total_amount !== undefined ? safeMoney(raw.original_total_amount) : undefined,
    adjusted_by: raw.adjusted_by ? String(raw.adjusted_by) : undefined,
    adjusted_by_name: raw.adjusted_by_name ? String(raw.adjusted_by_name) : undefined,
    adjusted_at: raw.adjusted_at ? String(raw.adjusted_at) : undefined,
  };
}

function publicAccount(acc: ViolationPortalAccount) {
  return {
    account_id: acc.account_id,
    display_name: acc.display_name,
    system_name: acc.system_name,
    role: acc.role,
    must_change_pin: acc.must_change_pin === true,
    last_login_at: acc.last_login_at || null,
    reset_at: acc.reset_at || null,
    created_at: acc.created_at,
    updated_at: acc.updated_at,
    capabilities: violationCapabilitiesFor(acc.role),
  };
}

async function getSettings(repo: ISheetsRepository): Promise<any> {
  return (await repo.getSystemSettings().catch(() => ({}))) || {};
}

async function persistSettings(repo: ISheetsRepository, patch: Record<string, any>): Promise<void> {
  await withViolationLock(async () => {
    const settings = await getSettings(repo);
    await repo.updateSystemSettings({
      ...(settings as any),
      ...patch,
      // Mốc này giúp pull Sheets không ghi đè dữ liệu vừa lưu khi lượt ghi Sheet
      // chưa kịp hoàn tất (xem mergeSystemSettingsFromSheet).
      [VIOLATION_SETTINGS_STAMP_KEY]: new Date().toISOString(),
    });
  });
}

// ---------------------------------------------------------------- account
function normalizeAccount(raw: any): ViolationPortalAccount | null {
  if (!raw || typeof raw !== 'object' || !raw.pin_hash) return null;
  const role: ViolationRole = raw.role === 'CREATOR' ? 'CREATOR' : 'ADMIN';
  return {
    account_id: String(raw.account_id || (role === 'ADMIN' ? VIOLATION_ADMIN_ACCOUNT_ID : VIOLATION_STAFF_ACCOUNT_ID)),
    display_name: String(raw.display_name || (role === 'ADMIN' ? VIOLATION_PORTAL_DISPLAY_NAME : VIOLATION_STAFF_DISPLAY_NAME)),
    system_name: String(raw.system_name || VIOLATION_PORTAL_SYSTEM_NAME),
    role,
    pin_hash: String(raw.pin_hash),
    pin_version: Number(raw.pin_version || 1),
    must_change_pin: raw.must_change_pin === true,
    last_login_at: raw.last_login_at ? String(raw.last_login_at) : undefined,
    reset_at: raw.reset_at ? String(raw.reset_at) : undefined,
    created_at: String(raw.created_at || new Date().toISOString()),
    updated_at: String(raw.updated_at || new Date().toISOString()),
  };
}

function defaultStaffAccount(now: string): Omit<ViolationPortalAccount, 'pin_hash'> & { pin_hash?: string } {
  return {
    account_id: VIOLATION_STAFF_ACCOUNT_ID,
    display_name: VIOLATION_STAFF_DISPLAY_NAME,
    system_name: VIOLATION_PORTAL_SYSTEM_NAME,
    role: 'CREATOR',
    pin_version: 1,
    must_change_pin: false,
    created_at: now,
    updated_at: now,
  };
}

async function persistAccounts(repo: ISheetsRepository, accounts: ViolationPortalAccount[]): Promise<void> {
  const admin = accounts.find(a => a.role === 'ADMIN') || accounts[0];
  await persistSettings(repo, {
    [VIOLATION_ACCOUNTS_KEY]: accounts,
    // Giữ khoá đơn cũ = tài khoản ADMIN để dữ liệu/bản cũ vẫn đọc được.
    [VIOLATION_ACCOUNT_KEY]: admin,
  });
}

/**
 * PIN nhân viên mặc định là 68686868. Nếu tài khoản ADMIN đang dùng đúng mã này
 * (thường do lần cấp lại PIN cũ), đưa ADMIN về PIN mặc định 12345678 và thu hồi
 * phiên cũ để 68686868 luôn đăng nhập đúng tài khoản nhân viên.
 */
async function resolveStaffPinConflict(accounts: ViolationPortalAccount[]): Promise<boolean> {
  const staff = accounts.find(acc => acc.role === 'CREATOR');
  const admin = accounts.find(acc => acc.role === 'ADMIN');
  if (!staff || !admin || staff.account_id === admin.account_id) return false;
  if (!(await verifyPassword(VIOLATION_STAFF_PIN, admin.pin_hash))) return false;

  admin.pin_hash = await hashPassword(VIOLATION_DEFAULT_PIN);
  admin.pin_version = Number(admin.pin_version || 1) + 1;
  admin.must_change_pin = true;
  admin.updated_at = new Date().toISOString();
  return true;
}

/**
 * Bảo đảm luôn đủ 2 tài khoản:
 *  - ADMIN   : toàn quyền, giữ nguyên PIN hiện có khi nâng cấp.
 *  - CREATOR : chỉ lập phiếu, PIN mặc định 68686868.
 */
export async function ensureViolationAccounts(repo: ISheetsRepository): Promise<ViolationPortalAccount[]> {
  const settings = await getSettings(repo);
  const now = new Date().toISOString();
  const stored = Array.isArray(settings?.[VIOLATION_ACCOUNTS_KEY]) ? settings[VIOLATION_ACCOUNTS_KEY] : null;

  if (stored) {
    const accounts = stored
      .map(normalizeAccount)
      .filter((acc): acc is ViolationPortalAccount => !!acc);
    if (accounts.length > 0) {
      let changed = accounts.length !== stored.length;
      if (!accounts.some(acc => acc.role === 'ADMIN')) {
        accounts[0] = { ...accounts[0], role: 'ADMIN' };
        changed = true;
      }
      if (!accounts.some(acc => acc.role === 'CREATOR')) {
        accounts.push({
          ...defaultStaffAccount(now),
          pin_hash: await hashPassword(VIOLATION_STAFF_PIN),
        });
        changed = true;
      }
      if (await resolveStaffPinConflict(accounts)) changed = true;
      if (changed) await persistAccounts(repo, accounts);
      return accounts;
    }
  }

  // Nâng cấp lần đầu: tài khoản đơn cũ trở thành ADMIN, giữ nguyên PIN.
  const legacy = normalizeAccount(settings?.[VIOLATION_ACCOUNT_KEY]);
  const admin: ViolationPortalAccount = legacy
    ? { ...legacy, account_id: VIOLATION_ADMIN_ACCOUNT_ID, role: 'ADMIN' }
    : {
        account_id: VIOLATION_ADMIN_ACCOUNT_ID,
        display_name: VIOLATION_PORTAL_DISPLAY_NAME,
        system_name: VIOLATION_PORTAL_SYSTEM_NAME,
        role: 'ADMIN',
        pin_hash: await hashPassword(VIOLATION_DEFAULT_PIN),
        pin_version: 1,
        must_change_pin: true,
        created_at: now,
        updated_at: now,
      };
  const staff: ViolationPortalAccount = {
    ...defaultStaffAccount(now),
    pin_hash: await hashPassword(VIOLATION_STAFF_PIN),
  };
  const accounts = [admin, staff];
  await resolveStaffPinConflict(accounts);
  await persistAccounts(repo, accounts);
  return accounts;
}

/** Tương thích cũ: trả về tài khoản ADMIN. */
export async function ensureViolationAccount(repo: ISheetsRepository): Promise<ViolationPortalAccount> {
  const accounts = await ensureViolationAccounts(repo);
  return accounts.find(acc => acc.role === 'ADMIN') || accounts[0];
}

async function findAccountByPin(
  accounts: ViolationPortalAccount[],
  pin: string,
): Promise<ViolationPortalAccount | null> {
  for (const account of accounts) {
    if (await verifyPassword(pin, account.pin_hash)) return account;
  }
  return null;
}

function signViolationToken(account: ViolationPortalAccount): string {
  return jwt.sign(
    { sub: account.account_id, typ: 'violation-access', pv: account.pin_version, role: account.role },
    getJwtSecret(),
    { expiresIn: '12h' },
  );
}

export async function loginViolationPortal(repo: ISheetsRepository, pinInput: string) {
  const pin = String(pinInput || '').trim();
  if (!VIOLATION_PIN_RE.test(pin)) throw new Error('INVALID_PIN');
  const accounts = await ensureViolationAccounts(repo);

  // PIN quyết định tài khoản: 12345678 -> ADMIN, 68686868 -> CREATOR.
  const matched = await findAccountByPin(accounts, pin);
  if (!matched) throw new Error('INVALID_PIN');

  const now = new Date().toISOString();
  const next: ViolationPortalAccount = { ...matched, last_login_at: now, updated_at: now };
  await persistAccounts(repo, accounts.map(acc => (acc.account_id === next.account_id ? next : acc)));

  return { token: signViolationToken(next), account: publicAccount(next), mustChangePin: next.must_change_pin === true };
}

export async function changeViolationPin(
  repo: ISheetsRepository,
  accountId: string,
  oldPinInput: string,
  newPinInput: string,
) {
  const oldPin = String(oldPinInput || '').trim();
  const newPin = String(newPinInput || '').trim();
  if (!VIOLATION_PIN_RE.test(newPin)) throw new Error('WEAK_PIN');
  if (oldPin === newPin) throw new Error('SAME_PIN');

  const accounts = await ensureViolationAccounts(repo);
  const account = accounts.find(acc => acc.account_id === accountId);
  if (!account) throw new Error('INVALID_TOKEN');
  if (!(await verifyPassword(oldPin, account.pin_hash))) throw new Error('INVALID_PIN');
  if (await findAccountByPin(accounts.filter(acc => acc.account_id !== account.account_id), newPin)) {
    throw new Error('PIN_IN_USE');
  }

  const now = new Date().toISOString();
  const next: ViolationPortalAccount = {
    ...account,
    pin_hash: await hashPassword(newPin),
    pin_version: Number(account.pin_version || 1) + 1,
    must_change_pin: false,
    updated_at: now,
  };
  await persistAccounts(repo, accounts.map(acc => (acc.account_id === next.account_id ? next : acc)));

  return { token: signViolationToken(next), account: publicAccount(next), mustChangePin: false };
}

/**
 * Cấp lại PIN khẩn cấp cho chính tài khoản đang đăng nhập:
 *  - ADMIN   -> 12345678
 *  - CREATOR -> 68686868
 * Tăng version để văng mọi phiên cũ và buộc đổi PIN ở lần đăng nhập kế tiếp.
 */
export async function resetViolationPin(repo: ISheetsRepository, accountId: string): Promise<{ message: string }> {
  const accounts = await ensureViolationAccounts(repo);
  const account = accounts.find(acc => acc.account_id === accountId);
  if (!account) throw new Error('INVALID_TOKEN');

  const targetPin = account.role === 'ADMIN' ? VIOLATION_DEFAULT_PIN : VIOLATION_STAFF_PIN;
  if (await findAccountByPin(accounts.filter(acc => acc.account_id !== account.account_id), targetPin)) {
    throw new Error('PIN_IN_USE');
  }

  const now = new Date().toISOString();
  const next: ViolationPortalAccount = {
    ...account,
    pin_hash: await hashPassword(targetPin),
    pin_version: Number(account.pin_version || 1) + 1,
    must_change_pin: true,
    reset_at: now,
    updated_at: now,
  };
  await persistAccounts(repo, accounts.map(acc => (acc.account_id === next.account_id ? next : acc)));
  return {
    message:
      account.role === 'ADMIN'
        ? 'Mã PIN đã được cấp lại về mã mặc định của Admin. Hãy đăng nhập lại và đổi PIN ngay.'
        : 'Mã PIN đã được cấp lại về mã mặc định của nhân viên. Hãy đăng nhập lại và đổi PIN ngay.',
  };
}

export interface ViolationTokenPayload {
  sub: string;
  typ: 'violation-access';
  pv: number;
  role: ViolationRole;
  account: ViolationPortalAccount;
}

export async function verifyViolationToken(
  repo: ISheetsRepository,
  token: string,
): Promise<ViolationTokenPayload> {
  let decoded: any;
  try {
    decoded = jwt.verify(token, getJwtSecret()) as any;
  } catch (e: any) {
    if (e?.name === 'TokenExpiredError') throw new Error('TOKEN_EXPIRED');
    throw new Error('INVALID_TOKEN');
  }
  if (decoded?.typ !== 'violation-access') throw new Error('INVALID_TOKEN');
  const accounts = await ensureViolationAccounts(repo);
  const account = accounts.find(acc => acc.account_id === String(decoded?.sub || ''));
  if (!account) throw new Error('INVALID_TOKEN');
  if (Number(decoded.pv) !== Number(account.pin_version)) throw new Error('TOKEN_REVOKED');
  return { ...decoded, role: account.role, account };
}

/** Middleware xác thực riêng cho cổng vi phạm (không dùng token nhân viên/admin). */
export function createViolationAuthMiddleware(repo: ISheetsRepository) {
  return async function violationAuth(req: AuthenticatedRequest & { violation?: ViolationTokenPayload }, res: Response, next: NextFunction) {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'UNAUTHORIZED', message: 'Thiếu mã xác thực.' });
    }
    try {
      const payload = await verifyViolationToken(repo, header.slice(7));
      const acc = payload.account;
      (req as any).violation = payload;
      // PIN mặc định / vừa reset: chỉ cho đổi PIN + xem hồ sơ.
      if (acc.must_change_pin === true && !(req.path.includes('/auth/') || req.path.endsWith('/me'))) {
        return res.status(403).json({
          error: 'PIN_CHANGE_REQUIRED',
          message: 'Bạn bắt buộc đổi mã PIN 8 số trước khi sử dụng hệ thống.',
          code: 'PIN_CHANGE_REQUIRED',
        });
      }
      return next();
    } catch (e: any) {
      const msg = String(e?.message || 'UNAUTHORIZED');
      return res.status(401).json({
        error: 'UNAUTHORIZED',
        message: msg === 'TOKEN_EXPIRED' ? 'Phiên đăng nhập đã hết hạn.' : 'Phiên đăng nhập không hợp lệ hoặc đã bị thu hồi.',
        code: msg,
      });
    }
  };
}

// ---------------------------------------------------------------- regulations
export async function listViolationRegulations(repo: ISheetsRepository): Promise<ViolationRegulation[]> {
  const settings = await getSettings(repo);
  const raw = settings?.[VIOLATION_REGULATIONS_KEY];
  const catalogVersion = String(settings?.[VIOLATION_CATALOG_KEY] || '');

  if (!Array.isArray(raw)) {
    // Seed lần đầu, giữ nguyên nếu người dùng đã xóa hết (mảng rỗng hợp lệ).
    await persistSettings(repo, {
      [VIOLATION_REGULATIONS_KEY]: DEFAULT_REGULATIONS,
      [VIOLATION_CATALOG_KEY]: VIOLATION_CATALOG_VERSION,
    });
    return DEFAULT_REGULATIONS.map(r => ({ ...r }));
  }

  const stored = raw
    .map(normalizeRegulation)
    .filter((r): r is ViolationRegulation => !!r);

  // Nâng phiên bản bộ luật: thay các dòng mặc định cũ bằng bảng quy chế mới
  // (giữ nguyên các quy chế do người dùng tự thêm).
  if (catalogVersion !== VIOLATION_CATALOG_VERSION) {
    const custom = stored.filter(r => r.created_by !== 'SYSTEM' && !LEGACY_REGULATION_CODES.has(r.code));
    const next = [...DEFAULT_REGULATIONS.map(r => ({ ...r })), ...custom];
    await persistSettings(repo, {
      [VIOLATION_REGULATIONS_KEY]: next,
      [VIOLATION_CATALOG_KEY]: VIOLATION_CATALOG_VERSION,
    });
    return sortRegulations(next);
  }

  return sortRegulations(stored);
}

/** Giữ thứ tự bảng quy chế: Tác phong trước, Vận hành sau, nhóm khác cuối. */
function sortRegulations(list: ViolationRegulation[]): ViolationRegulation[] {
  const rank = (category: string) => {
    const c = String(category || '').toUpperCase();
    if (c === 'TÁC PHONG') return 0;
    if (c === 'VẬN HÀNH') return 1;
    return 2;
  };
  return [...list].sort((a, b) => rank(a.category) - rank(b.category));
}

export async function upsertViolationRegulation(
  repo: ISheetsRepository,
  input: any,
  actor: ViolationActor,
): Promise<ViolationRegulation> {
  const list = await listViolationRegulations(repo);
  const now = new Date().toISOString();
  const id = String(input?.regulation_id || '').trim() || `REG_${randomUUID()}`;
  const existing = list.find(r => r.regulation_id === id);
  const name = String(input?.name ?? existing?.name ?? '').trim();
  if (!name) throw new Error('MISSING_NAME');

  const regulation: ViolationRegulation = {
    regulation_id: id,
    code: String(input?.code ?? existing?.code ?? `QC-${String(list.length + 1).padStart(3, '0')}`).trim().slice(0, 80),
    name: name.slice(0, 200),
    description: String(input?.description ?? existing?.description ?? '').slice(0, 2000),
    category: String(input?.category ?? existing?.category ?? 'CHUNG').trim().slice(0, 60) || 'CHUNG',
    fine_amount: input?.fine_amount !== undefined ? safeMoney(input.fine_amount) : (existing?.fine_amount ?? 0),
    fine_note: String(input?.fine_note ?? existing?.fine_note ?? '').trim().slice(0, 120) || undefined,
    active: input?.active !== undefined ? input.active !== false : (existing?.active !== false),
    created_at: existing?.created_at || now,
    updated_at: now,
    created_by: existing?.created_by || actor.id,
  };

  const next = existing ? list.map(r => (r.regulation_id === id ? regulation : r)) : [regulation, ...list];
  await persistSettings(repo, { [VIOLATION_REGULATIONS_KEY]: next });
  return regulation;
}

export async function deleteViolationRegulation(repo: ISheetsRepository, id: string): Promise<boolean> {
  const list = await listViolationRegulations(repo);
  const next = list.filter(r => r.regulation_id !== id);
  if (next.length === list.length) return false;
  await persistSettings(repo, { [VIOLATION_REGULATIONS_KEY]: next });
  return true;
}

// ---------------------------------------------------------------- tickets
export async function listViolationTickets(
  repo: ISheetsRepository,
  filter: { status?: ViolationTicketStatus; period?: string; branch_id?: string; employee_id?: string } = {},
): Promise<ViolationTicket[]> {
  const settings = await getSettings(repo);
  const raw = Array.isArray(settings?.[VIOLATION_TICKETS_KEY]) ? settings[VIOLATION_TICKETS_KEY] : [];
  return raw
    .map(normalizeTicket)
    .filter((t): t is ViolationTicket => !!t)
    .filter(t => !filter.status || t.status === filter.status)
    .filter(t => !filter.period || t.period === filter.period)
    .filter(t => !filter.branch_id || t.branch_id === filter.branch_id)
    .filter(t => !filter.employee_id || t.employee_id === filter.employee_id)
    .sort((a, b) => {
      const at = Date.parse(a.created_at) || 0;
      const bt = Date.parse(b.created_at) || 0;
      return bt - at;
    });
}

async function saveTicket(repo: ISheetsRepository, ticket: ViolationTicket): Promise<void> {
  await withViolationLock(async () => {
    const settings = await getSettings(repo);
    const raw = Array.isArray(settings?.[VIOLATION_TICKETS_KEY]) ? settings[VIOLATION_TICKETS_KEY] : [];
    const list = raw.map(normalizeTicket).filter((t: ViolationTicket | null): t is ViolationTicket => !!t);
    const idx = list.findIndex((t: ViolationTicket) => t.ticket_id === ticket.ticket_id);
    if (idx >= 0) list[idx] = ticket;
    else list.unshift(ticket);
    await repo.updateSystemSettings({ ...(settings as any), [VIOLATION_TICKETS_KEY]: list });
  });
}

export async function listViolationEmployees(repo: ISheetsRepository): Promise<ViolationEmployeeRow[]> {
  const [employees, branches] = await Promise.all([
    repo.listEmployees().catch(() => []),
    repo.getBranches().catch(() => []),
  ]);
  const branchMap = new Map<string, string>((branches as any[]).map(b => [String(b.id), String(b.name)]));
  return (employees as any[])
    .filter(e => e.employment_status !== 'TERMINATED' && e.blacklisted !== true)
    .map(e => ({
      employee_id: String(e.employee_id),
      employee_code: String(e.employee_code || ''),
      full_name: String(e.full_name || ''),
      branch_id: String(e.default_branch_id || ''),
      branch_name: branchMap.get(String(e.default_branch_id || '')) || String(e.default_branch_id || 'Chưa xác định'),
      employment_status: String(e.employment_status || ''),
    }))
    .sort((a, b) => {
      const byBranch = a.branch_name.localeCompare(b.branch_name, 'vi');
      return byBranch !== 0 ? byBranch : a.full_name.localeCompare(b.full_name, 'vi');
    });
}

function makeTicketCode(date: string): string {
  const compact = date.replace(/-/g, '');
  const suffix = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `VP-${compact}-${suffix}`;
}

export async function createViolationTicket(
  repo: ISheetsRepository,
  input: any,
  actor: ViolationActor,
): Promise<ViolationTicket> {
  const employeeId = String(input?.employee_id || '').trim();
  if (!employeeId) throw new Error('MISSING_EMPLOYEE');
  const employee = await repo.getEmployeeById(employeeId);
  if (!employee) throw new Error('EMPLOYEE_NOT_FOUND');

  const [branches, regulations] = await Promise.all([
    repo.getBranches().catch(() => []),
    listViolationRegulations(repo),
  ]);
  const branchName = (branches as any[]).find(b => String(b.id) === String((employee as any).default_branch_id))?.name
    || String((employee as any).default_branch_id || 'Chưa xác định');

  const rawItems = Array.isArray(input?.items) ? input.items : [];
  const isAdmin = actor.role === 'ADMIN';
  const items: ViolationTicketItem[] = rawItems
    .map((it: any) => {
      const reg = regulations.find(r => r.regulation_id === String(it?.regulation_id || ''));
      // Tài khoản nhân viên chỉ được chọn lỗi có trong quy chế, mức phạt lấy
      // đúng theo quy chế (không cho gửi số tiền tùy ý qua API).
      if (!isAdmin && !reg) return null;
      const name = String(reg?.name || it?.name || '').trim();
      if (!name) return null;
      return {
        regulation_id: String(reg?.regulation_id || it?.regulation_id || ''),
        name: name.slice(0, 200),
        category: String(reg?.category || it?.category || 'CHUNG').slice(0, 60),
        fine_amount: isAdmin
          ? safeMoney(it?.fine_amount !== undefined ? it.fine_amount : reg?.fine_amount)
          : safeMoney(reg?.fine_amount ?? 0),
        fine_note: isAdmin
          ? (it?.fine_note ? String(it.fine_note).slice(0, 120) : reg?.fine_note)
          : reg?.fine_note,
      } as ViolationTicketItem;
    })
    .filter((it: ViolationTicketItem | null): it is ViolationTicketItem => !!it);

  if (items.length === 0) throw new Error('MISSING_ITEMS');

  const date = normalizeDate(input?.violation_date);
  const now = new Date().toISOString();
  const desiredApproved = isAdmin && input?.status === 'APPROVED';
  const ticket: ViolationTicket = {
    ticket_id: `VT_${Date.now()}_${randomUUID().slice(0, 8)}`,
    ticket_code: makeTicketCode(date),
    employee_id: String(employee.employee_id),
    employee_code: String((employee as any).employee_code || ''),
    employee_name: String(employee.full_name || ''),
    branch_id: String((employee as any).default_branch_id || ''),
    branch_name: String(branchName),
    violation_date: date,
    period: date.slice(0, 7),
    items,
    total_amount: items.reduce((s: number, it: ViolationTicketItem) => s + it.fine_amount, 0),
    note: input?.note ? String(input.note).slice(0, 4000) : undefined,
    // Luôn lưu PENDING trước; nếu người dùng chọn duyệt ngay thì gọi
    // approveViolationTicket bên dưới để kích hoạt TRỪ KPI + Drive đúng một lần.
    status: 'PENDING',
    created_by: actor.id,
    created_by_name: actor.name,
    created_at: now,
    updated_at: now,
    drive_sync_status: 'PENDING',
  };

  await saveTicket(repo, ticket);

  if (desiredApproved) {
    const approved = await approveViolationTicket(repo, ticket.ticket_id, actor);
    return approved || ticket;
  }
  return ticket;
}

export async function approveViolationTicket(
  repo: ISheetsRepository,
  ticketId: string,
  actor: ViolationActor,
): Promise<ViolationTicket | null> {
  if (actor.role !== 'ADMIN') throw new Error('FORBIDDEN');
  const tickets = await listViolationTickets(repo);
  const ticket = tickets.find(t => t.ticket_id === ticketId);
  if (!ticket) return null;
  if (ticket.status === 'APPROVED') return ticket;

  const now = new Date().toISOString();
  const next: ViolationTicket = {
    ...ticket,
    status: 'APPROVED',
    approved_by: actor.id,
    approved_by_name: actor.name,
    approved_at: now,
    updated_at: now,
  };

  // 1) TRỪ KPI + ghi chú (chỉ một lần cho mỗi phiếu).
  if (!next.payroll_applied_at) {
    try {
      await applyPayrollDeduction(repo, next);
      next.payroll_applied_amount = next.total_amount;
      next.payroll_applied_at = new Date().toISOString();
      next.payroll_period = next.period;
    } catch (e: any) {
      console.warn('[violation] Không cập nhật được TRỪ KPI:', e?.message || e);
    }
  }

  // 2) Drive PDF.
  if (next.drive_sync_status !== 'SYNCED' || !next.drive_file_id) {
    try {
      const drive = await syncTicketToDrive(repo, next);
      next.drive_file_id = drive.fileId;
      next.drive_view_url = drive.viewUrl;
      next.drive_synced_at = new Date().toISOString();
      next.drive_sync_status = 'SYNCED';
      next.drive_sync_error = undefined;
    } catch (e: any) {
      const code = String(e?.message || e);
      next.drive_sync_status = code === 'DRIVE_NOT_CONFIGURED' ? 'NOT_CONFIGURED' : 'ERROR';
      next.drive_sync_error = code.slice(0, 500);
      console.warn('[violation] Không đồng bộ Drive:', code);
    }
  }

  await saveTicket(repo, next);
  return next;
}

export interface DeleteViolationTicketResult {
  deleted: boolean;
  /** Phiếu đã duyệt và đã hoàn lại khoản TRỪ KPI + dòng ghi chú trong kỳ lương. */
  payroll_reverted: boolean;
  payroll_period?: string;
  payroll_amount?: number;
}

export async function deleteViolationTicket(
  repo: ISheetsRepository,
  ticketId: string,
  actor?: ViolationActor,
): Promise<DeleteViolationTicketResult> {
  if (actor && actor.role !== 'ADMIN') throw new Error('FORBIDDEN');
  const tickets = await listViolationTickets(repo);
  const ticket = tickets.find(t => t.ticket_id === ticketId);
  if (!ticket) return { deleted: false, payroll_reverted: false };

  // Phiếu đã duyệt đã cộng vào TRỪ KPI + ghi chú của kỳ lương. Khi Admin xóa
  // phiếu, hoàn lại đúng số tiền và xóa các dòng lỗi vi phạm của phiếu đó để
  // bảng lương/kế toán không còn ghi nhận khoản phạt này nữa.
  let reverted: { reverted: boolean; period?: string; amount: number } = {
    reverted: false,
    period: ticket.payroll_period || ticket.period,
    amount: 0,
  };
  if (ticket.status === 'APPROVED' && ticket.payroll_applied_at) {
    reverted = await revertPayrollDeduction(repo, ticket);
  }

  const next = tickets.filter(t => t.ticket_id !== ticketId);
  await persistSettings(repo, { [VIOLATION_TICKETS_KEY]: next });
  return {
    deleted: true,
    payroll_reverted: reverted.reverted,
    payroll_period: reverted.period,
    payroll_amount: reverted.amount || undefined,
  };
}

/**
 * Điều chỉnh mức phạt của phiếu đang chờ duyệt (VD: giảm cho nhân viên vi phạm
 * lần đầu). Chỉ cho phép sửa số tiền từng lỗi, giữ nguyên thông tin lỗi gốc và
 * khóa phiếu đã duyệt vì Drive + TRỪ KPI đã đồng bộ.
 */
export async function updateViolationTicket(
  repo: ISheetsRepository,
  ticketId: string,
  input: any,
  actor: ViolationActor,
): Promise<ViolationTicket | null> {
  if (actor.role !== 'ADMIN') throw new Error('FORBIDDEN');
  const tickets = await listViolationTickets(repo);
  const ticket = tickets.find(t => t.ticket_id === ticketId);
  if (!ticket) return null;
  if (ticket.status !== 'PENDING') throw new Error('TICKET_APPROVED_LOCKED');

  const rawItems = Array.isArray(input?.items) ? input.items : null;
  if (!rawItems || rawItems.length === 0) throw new Error('MISSING_ITEMS');
  if (rawItems.length !== ticket.items.length) throw new Error('INVALID_ITEMS');

  const items: ViolationTicketItem[] = ticket.items.map((item, index) => ({
    ...item,
    fine_amount: rawItems[index]?.fine_amount !== undefined
      ? safeMoney(rawItems[index].fine_amount)
      : item.fine_amount,
  }));

  const total = items.reduce((sum, item) => sum + item.fine_amount, 0);
  const changed = items.some((item, index) => item.fine_amount !== ticket.items[index].fine_amount);
  if (!changed) return ticket;

  const now = new Date().toISOString();
  const next: ViolationTicket = {
    ...ticket,
    items,
    total_amount: total,
    updated_at: now,
    original_total_amount: ticket.original_total_amount ?? ticket.total_amount,
    adjusted_by: actor.id,
    adjusted_by_name: actor.name || actor.id,
    adjusted_at: now,
  };
  await saveTicket(repo, next);
  return next;
}

// ---------------------------------------------------------------- payroll KPI
function violationNoteHeader(ticket: ViolationTicket): string {
  return `[VI PHẠM ${shortDate(ticket.violation_date)}] Phiếu ${ticket.ticket_code}`;
}

/**
 * Bỏ đúng khối ghi chú do applyPayrollDeduction sinh ra cho phiếu này. Mỗi phiếu
 * được ghi thành 1 dòng tiêu đề `[VI PHẠM dd/mm/yyyy] Phiếu <MÃ> — Tổng phạt ...`
 * kèm các dòng lỗi ngay bên dưới, nên chỉ cần bỏ tiêu đề + các dòng lỗi liền kề
 * (không đụng tới phiếu khác cùng ngày).
 */
function stripViolationTicketNote(note: string, ticket: ViolationTicket): string {
  const headerPrefix = violationNoteHeader(ticket);
  const datePrefix = `[VI PHẠM ${shortDate(ticket.violation_date)}]`;
  const lines = String(note || '').split('\n');
  const kept: string[] = [];
  let skipping = false;
  for (const line of lines) {
    if (line.startsWith(headerPrefix)) {
      skipping = true;
      continue;
    }
    if (skipping) {
      const isHeaderLine = line.startsWith(`${datePrefix} Phiếu `);
      const isItemLine = line.startsWith(datePrefix) && !isHeaderLine;
      if (isItemLine) continue;
      skipping = false;
    }
    kept.push(line);
  }
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Hoàn tác khoản TRỪ KPI + ghi chú của một phiếu đã duyệt (dùng khi Admin xóa
 * phiếu vi phạm). Idempotent theo ghi chú: nếu dòng tiêu đề của phiếu không còn
 * trong kỳ lương (đã hoàn tác trước đó) thì không trừ lần hai.
 */
export async function revertPayrollDeduction(
  repo: ISheetsRepository,
  ticket: ViolationTicket,
): Promise<{ reverted: boolean; period?: string; amount: number }> {
  if (!ticket.employee_id) return { reverted: false, amount: 0 };
  const amount = Math.round(Number(ticket.payroll_applied_amount ?? ticket.total_amount) || 0);
  const period = ticket.payroll_period || ticket.period || ticket.violation_date.slice(0, 7);
  if (amount <= 0) return { reverted: false, period, amount: 0 };

  const inputs = await repo.getPayrollInputs(period).catch(() => []);
  const existing = (inputs as any[]).find(i => String(i.employee_id) === String(ticket.employee_id));
  if (!existing) return { reverted: false, period, amount: 0 };

  const prevNote = String(existing.note || '');
  if (!prevNote.includes(violationNoteHeader(ticket))) {
    // Ghi chú của phiếu đã được gỡ trước đó — tránh trừ TRỪ KPI hai lần.
    return { reverted: false, period, amount: 0 };
  }

  const note = stripViolationTicketNote(prevNote, ticket);
  await repo.upsertPayrollInput({
    ...existing,
    period,
    employee_id: ticket.employee_id,
    tru_kpi: Math.max(0, Math.round(Number(existing.tru_kpi || 0) - amount)),
    note: note || undefined,
    updatedBy: 'VIOLATION_PORTAL',
    updatedAt: new Date().toISOString(),
  } as any);
  return { reverted: true, period, amount };
}

export async function applyPayrollDeduction(repo: ISheetsRepository, ticket: ViolationTicket): Promise<void> {
  if (!ticket.employee_id) throw new Error('MISSING_EMPLOYEE');
  const amount = Math.round(Number(ticket.total_amount) || 0);
  if (amount <= 0) return;
  const period = ticket.period || ticket.violation_date.slice(0, 7);
  const inputs = await repo.getPayrollInputs(period).catch(() => []);
  const existing = (inputs as any[]).find(i => String(i.employee_id) === String(ticket.employee_id));

  const base = existing || {
    period,
    employee_id: ticket.employee_id,
    luong_cb: 0,
    phu_cap: 0,
    ot_extra: 0,
    bonus_extra: 0,
    ung_luong: 0,
    tru_kpi: 0,
    dong_phuc: 0,
    note: '',
  };

  const dateLabel = shortDate(ticket.violation_date);
  const notePrefix = `[VI PHẠM ${dateLabel}]`;
  const header = `${notePrefix} Phiếu ${ticket.ticket_code} — Tổng phạt ${vnd(amount)}`;
  // Ghi chú tự do của phiếu vi phạm (mô tả tình huống, người chứng kiến, biên bản…)
  // phải đi kèm số tiền phạt vào đúng dòng nhập tay của NV/đúng tháng. Mỗi dòng
  // đều mở đầu bằng tiền tố [VI PHẠM dd/mm/yyyy] để khi xóa phiếu có thể gỡ đúng
  // khối ghi chú mà không đụng ghi chú khác.
  const ticketNoteLines = String(ticket.note || '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .map((line, index) => `${notePrefix} ${index === 0 ? 'Ghi chú:' : '         '} ${line}`);
  const itemLines = ticket.items.map(it => {
    const fineLabel = Number(it.fine_amount) > 0
      ? vnd(it.fine_amount)
      : (it.fine_note || 'Theo quy chế');
    const extraNote = Number(it.fine_amount) > 0 && it.fine_note ? ` (${it.fine_note})` : '';
    return `${notePrefix} ${it.name}: ${fineLabel}${extraNote}`;
  });
  const prevNote = String(base.note || '').trim();
  const note = [prevNote, header, ...ticketNoteLines, ...itemLines].filter(Boolean).join('\n');

  await repo.upsertPayrollInput({
    ...base,
    period,
    employee_id: ticket.employee_id,
    tru_kpi: Math.round(Number(base.tru_kpi || 0) + amount),
    note,
    updatedBy: 'VIOLATION_PORTAL',
    updatedAt: new Date().toISOString(),
  } as any);
}

// ---------------------------------------------------------------- Drive PDF
function findFontDir(): string {
  const candidates = [
    path.resolve(__dirname, '..', '..', 'assets', 'fonts'),
    path.resolve(__dirname, '..', '..', '..', 'assets', 'fonts'),
    path.join(process.cwd(), 'apps', 'backend', 'assets', 'fonts'),
    path.join(process.cwd(), 'assets', 'fonts'),
    '/app/apps/backend/assets/fonts',
  ];
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, 'BeVietnamPro-Regular.ttf'))) return c;
  }
  return candidates[0];
}

function buildViolationPdf(ticket: ViolationTicket): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: 'A4', margin: 42, info: { Title: `Phiếu vi phạm ${ticket.ticket_code}` } });
      const chunks: Buffer[] = [];
      doc.on('data', (c: Buffer) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const fontDir = findFontDir();
      const regular = path.join(fontDir, 'BeVietnamPro-Regular.ttf');
      const bold = path.join(fontDir, 'BeVietnamPro-Bold.ttf');
      const hasFont = fs.existsSync(regular) && fs.existsSync(bold);
      if (hasFont) {
        doc.registerFont('body', regular);
        doc.registerFont('bold', bold);
        doc.font('body');
      }

      const gold = '#B8892F';
      const ink = '#1F2937';
      const muted = '#6B7280';

      // Header
      doc.rect(0, 0, doc.page.width, 112).fill('#0B1220');
      doc.fillColor('#E8C87A').fontSize(10).text('TÒA ÁN TỐI CAO ỤM BÒ MILK', 42, 30, { characterSpacing: 2 });
      doc.fillColor('#FFFFFF').fontSize(19).text('PHIẾU LỖI VI PHẠM ĐÃ DUYỆT', 42, 48);
      doc.fillColor('#C9B27A').fontSize(9).text(VIOLATION_PORTAL_SYSTEM_NAME, 42, 78, { characterSpacing: 1.2 });
      doc.fillColor('#FFFFFF').fontSize(9).text(ticket.ticket_code, 400, 48, { width: 150, align: 'right' });

      doc.fillColor(ink).font('bold').fontSize(12).text('THÔNG TIN NHÂN VIÊN', 42, 136);
      doc.moveTo(42, 154).lineTo(553, 154).strokeColor(gold).lineWidth(1).stroke();

      const info: Array<[string, string]> = [
        ['Họ và tên', ticket.employee_name],
        ['Mã nhân viên', ticket.employee_code || ticket.employee_id],
        ['Chi nhánh', ticket.branch_name],
        ['Ngày vi phạm', shortDate(ticket.violation_date)],
        ['Kỳ ghi nhận', ticket.period],
        ['Trạng thái', 'ĐÃ DUYỆT'],
      ];
      let y = 168;
      info.forEach(([label, value], i) => {
        const x = i % 2 === 0 ? 42 : 306;
        if (i > 0 && i % 2 === 0) y += 24;
        doc.fillColor(muted).font('body').fontSize(8.5).text(label.toUpperCase(), x, y);
        doc.fillColor(ink).font('bold').fontSize(10.5).text(value || '—', x, y + 11, { width: 220 });
      });

      y += 52;
      doc.fillColor(ink).font('bold').fontSize(12).text('DANH SÁCH LỖI VI PHẠM', 42, y);
      y += 20;
      doc.rect(42, y, 511, 24).fill('#F4EBDD');
      doc.fillColor('#6B4C16').font('bold').fontSize(8.5);
      doc.text('STT', 50, y + 8);
      doc.text('TÊN QUY CHẾ / LỖI VI PHẠM', 82, y + 8);
      doc.text('NHÓM', 360, y + 8);
      doc.text('MỨC PHẠT', 470, y + 8, { width: 76, align: 'right' });
      y += 24;

      ticket.items.forEach((it, idx) => {
        const rowH = 26;
        if (y + rowH > 690) { doc.addPage(); y = 48; }
        if (idx % 2 === 0) doc.rect(42, y, 511, rowH).fill('#FCFAF6');
        doc.fillColor(ink).font('body').fontSize(9.5);
        doc.text(String(idx + 1), 50, y + 8);
        doc.text(it.name, 82, y + 8, { width: 265 });
        doc.text(it.category || 'CHUNG', 360, y + 8, { width: 100 });
        doc.font('bold').text(
          it.fine_amount > 0 ? vnd(it.fine_amount) : (it.fine_note || '0đ'),
          470, y + 8, { width: 76, align: 'right' },
        );
        y += rowH;
      });

      y += 8;
      doc.moveTo(330, y).lineTo(553, y).strokeColor(gold).lineWidth(1).stroke();
      y += 10;
      doc.fillColor(muted).font('body').fontSize(9).text('TỔNG MỨC PHẠT', 330, y + 4);
      doc.fillColor('#B42318').font('bold').fontSize(18).text(vnd(ticket.total_amount), 400, y, { width: 153, align: 'right' });
      y += 40;

      if (ticket.note) {
        doc.fillColor(ink).font('bold').fontSize(9).text('GHI CHÚ:', 42, y);
        doc.fillColor(muted).font('body').fontSize(9).text(ticket.note, 42, y + 13, { width: 511 });
        y += 52;
      }

      y = Math.max(y + 30, 640);
      doc.fillColor(muted).font('body').fontSize(8.5);
      doc.text(`Người lập: ${ticket.created_by_name || ticket.created_by}`, 42, y);
      doc.text(`Người duyệt: ${ticket.approved_by_name || ticket.approved_by || '—'}`, 306, y);
      doc.text(`Thời điểm duyệt: ${ticket.approved_at ? new Date(ticket.approved_at).toLocaleString('vi-VN') : '—'}`, 42, y + 18);
      doc.text('Hệ thống kiểm soát & xử lý vi phạm — Ụm Bò Milk', 306, y + 18);

      doc.end();
    } catch (e) {
      reject(e);
    }
  });
}

async function syncTicketToDrive(repo: ISheetsRepository, ticket: ViolationTicket) {
  const drive = getDriveStorage();
  if (!drive.isConfigured()) throw new Error('DRIVE_NOT_CONFIGURED');
  const rootId = String(process.env.GOOGLE_DRIVE_VIOLATION_ROOT_ID || '').trim() || VIOLATION_DRIVE_ROOT_ID;

  // Root có thể là thư mục cha hoặc chính thư mục "05. LỖI VI PHẠM...".
  let rootName = '';
  try {
    const meta = await drive.getFileMetadata(rootId);
    rootName = String(meta?.name || '');
  } catch { /* vẫn thử upload */ }

  const rootIsSection = /^\s*0?5\s*[\.\-]/.test(rootName) || /LỖI\s*VI\s*PHẠM/i.test(rootName);
  const [y, m, d] = ticket.violation_date.split('-');
  const monthLabel = `THÁNG ${m}.${y}`;
  const dateLabel = `NGÀY ${d}-${m}-${y}`;
  const branchLabel = ticket.branch_name || ticket.branch_id || 'CHI NHÁNH KHÁC';
  const employeeLabel = ticket.employee_name || ticket.employee_id;

  const segments = [
    ...(rootIsSection ? [] : [VIOLATION_DRIVE_ROOT_NAME]),
    monthLabel,
    branchLabel,
    dateLabel,
    employeeLabel,
  ];

  const pdf = await buildViolationPdf(ticket);
  const fileName = `PHIẾU LỖI VI PHẠM ĐÃ DUYỆT - ${ticket.ticket_code}.pdf`;
  const uploaded = await drive.uploadBuffer(fileName, 'application/pdf', pdf, segments, rootId, {
    upsert: true,
    appProperties: {
      violation_ticket_id: ticket.ticket_id,
      employee_id: ticket.employee_id,
      period: ticket.period,
    },
  });
  return uploaded;
}

export async function retryViolationDriveSync(repo: ISheetsRepository, ticketId: string): Promise<ViolationTicket | null> {
  const tickets = await listViolationTickets(repo);
  const ticket = tickets.find(t => t.ticket_id === ticketId);
  if (!ticket) return null;
  if (ticket.status !== 'APPROVED') throw new Error('TICKET_NOT_APPROVED');

  try {
    const uploaded = await syncTicketToDrive(repo, ticket);
    ticket.drive_file_id = uploaded.fileId;
    ticket.drive_view_url = uploaded.viewUrl;
    ticket.drive_synced_at = new Date().toISOString();
    ticket.drive_sync_status = 'SYNCED';
    ticket.drive_sync_error = undefined;
  } catch (e: any) {
    const code = String(e?.message || e);
    ticket.drive_sync_status = code === 'DRIVE_NOT_CONFIGURED' ? 'NOT_CONFIGURED' : 'ERROR';
    ticket.drive_sync_error = code.slice(0, 500);
  }
  ticket.updated_at = new Date().toISOString();
  await saveTicket(repo, ticket);
  return ticket;
}

// ---------------------------------------------------------------- overview
export async function getViolationOverview(repo: ISheetsRepository) {
  const [regulations, tickets, employees] = await Promise.all([
    listViolationRegulations(repo),
    listViolationTickets(repo),
    repo.listEmployees().catch(() => []),
  ]);
  const pending = tickets.filter(t => t.status === 'PENDING');
  const approved = tickets.filter(t => t.status === 'APPROVED');
  const now = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 7);
  const thisMonth = approved.filter(t => t.period === now);
  return {
    regulations_active: regulations.filter(r => r.active !== false).length,
    regulations_total: regulations.length,
    employees_total: (employees as any[]).filter(e => e.employment_status !== 'TERMINATED').length,
    pending_count: pending.length,
    pending_amount: pending.reduce((s, t) => s + t.total_amount, 0),
    approved_count: approved.length,
    approved_amount: approved.reduce((s, t) => s + t.total_amount, 0),
    month: now,
    month_count: thisMonth.length,
    month_amount: thisMonth.reduce((s, t) => s + t.total_amount, 0),
    drive_error_count: approved.filter(t => t.drive_sync_status === 'ERROR' || t.drive_sync_status === 'NOT_CONFIGURED').length,
  };
}
