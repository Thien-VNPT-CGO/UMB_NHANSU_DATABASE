import { isBranchScheduleHidden } from '@ubm/shared';
import { ISheetsRepository } from '../repositories/sheets.interface.js';
import { AutoScheduleService, canonicalBranch } from './auto-schedule.service.js';
import { normSheetDate } from './employees.service.js';
import { NotificationsService } from './notifications.service.js';
import { SchedulesService } from './schedules.service.js';
import { lastCycleTargetRange, weeklyOffClock } from './weekly-off.service.js';

/**
 * AUTO-PUBLISH LỊCH TUẦN SAU KHI ĐÓNG CỔNG ĐĂNG KÝ OFF.
 *
 * Cổng OFF mở T6 09:00 và đóng T7 09:00 (giờ VN). Trước đây sau khi đóng cổng
 * HR phải bấm tay "Phát Hành Lịch". Job này tự chạy sau mốc đóng để:
 *   1. BOT xếp ca còn trống cho tuần kế tiếp (trừ 2 ngày OFF đã đăng ký).
 *   2. Publish toàn bộ ca của chi nhánh.
 *   3. Gửi thông báo `schedule.published` cho nhân viên có ca.
 *
 * An toàn:
 * - Chỉ chạy trong khung T7 09:00 (+ độ trễ cấu hình) → hết Chủ nhật.
 * - Idempotent theo tuần: đã publish (thủ công hoặc tự động) thì bỏ qua.
 * - Lưu mốc từng chi nhánh vào system settings → restart giữa chừng không
 *   publish/gửi thông báo lặp.
 * - Chỉ áp dụng 4 chi nhánh cửa hàng giống nút "Phát Hành Lịch" trên admin-web.
 */

const SETTINGS_KEY = 'autoPublishSchedule';
const DEFAULT_DELAY_MINUTES = 10;

/** Cùng danh sách với PUBLISH_BRANCH_OPTIONS bên admin-web. */
const STORE_BRANCH_IDS = ['CN130', 'CN261', 'CN120', 'CN111'];

const SATURDAY_CLOSE_MINUTES = 5 * 1440 + 9 * 60; // T7 09:00 (0 = Thứ 2)
const SUNDAY_END_MINUTES = 6 * 1440 + 23 * 60 + 59; // CN 23:59

type BranchPublishStatus = 'PUBLISHED' | 'ALREADY_PUBLISHED' | 'EMPTY';

interface AutoPublishState {
  weekMon: string;
  branches: Record<string, {
    at: string;
    count: number;
    status: BranchPublishStatus;
  }>;
}

export interface AutoPublishBranchResult {
  branchId: string;
  status: BranchPublishStatus;
  /** Số ca vừa chuyển DRAFT → PUBLISHED (0 nếu đã publish trước đó/không có ca). */
  count: number;
  /** Số ca BOT tự xếp thêm trong lượt này. */
  created: number;
}

export interface AutoPublishTickResult {
  ran: boolean;
  reason?: string;
  weekMon?: string;
  weekSun?: string;
  branches?: AutoPublishBranchResult[];
  errors?: Array<{ branchId: string; message: string }>;
}

export interface AutoPublishPublishedInfo {
  branchId: string;
  weekMon: string;
  weekSun: string;
  count: number;
  employeeCount: number;
  at: string;
}

export interface AutoPublishDeps {
  schedulesService: Pick<SchedulesService, 'publishWeekSchedule'>;
  autoScheduleService: Pick<AutoScheduleService, 'execute'>;
  notificationsService: Pick<NotificationsService, 'sendNotification'>;
  /** Callback để server bắn realtime + HR feed (không bắt buộc khi test). */
  onPublished?: (info: AutoPublishPublishedInfo) => void;
}

function readConfig(): { enabled: boolean; delayMinutes: number } {
  const enabledRaw = String(process.env.AUTO_PUBLISH_SCHEDULE_ENABLED ?? 'true').trim().toLowerCase();
  const enabled = !['0', 'false', 'off', 'no'].includes(enabledRaw);
  const delayRaw = Number(process.env.AUTO_PUBLISH_SCHEDULE_DELAY_MINUTES);
  const delayMinutes = Number.isFinite(delayRaw)
    ? Math.min(Math.max(Math.floor(delayRaw), 0), 24 * 60)
    : DEFAULT_DELAY_MINUTES;
  return { enabled, delayMinutes };
}

function shiftDate(date: unknown): string {
  return normSheetDate(date) || String(date || '').slice(0, 10);
}

function fmtVnDate(date: string): string {
  return String(date || '').slice(0, 10).split('-').reverse().join('/');
}

async function loadState(repo: ISheetsRepository, weekMon: string): Promise<AutoPublishState> {
  const settings = (await repo.getSystemSettings().catch(() => ({}))) || {};
  const saved = (settings as any)?.[SETTINGS_KEY];
  if (saved && typeof saved === 'object' && saved.weekMon === weekMon) {
    return {
      weekMon,
      branches: { ...(saved.branches || {}) },
    };
  }
  return { weekMon, branches: {} };
}

async function saveState(repo: ISheetsRepository, state: AutoPublishState): Promise<void> {
  const settings = (await repo.getSystemSettings().catch(() => ({}))) || {};
  await repo.updateSystemSettings({ ...(settings || {}), [SETTINGS_KEY]: state }).catch(() => null);
}

function visibleStoreBranches(rows: any[]): string[] {
  // KHÔNG fallback về hằng số khi adapter trả rỗng: lúc mới khởi động chưa pull
  // xong, fallback sẽ bỏ qua cờ CLOSED/schedule_visible=false và có thể publish
  // nhầm chi nhánh đã khóa. Rỗng → tick sau thử lại.
  const list = Array.isArray(rows) ? rows : [];
  if (list.length === 0) return [];
  const byId = new Map<string, any>();
  for (const row of list) {
    const id = canonicalBranch(row?.id || row?.branch_id);
    if (id) byId.set(id, row);
  }
  return STORE_BRANCH_IDS.filter((id) => {
    const row = byId.get(canonicalBranch(id));
    // Không có trong DANH_SACH_CHI_NHANH hoặc đã CLOSED/ẩn lịch → bỏ qua.
    return !!row && !isBranchScheduleHidden(row);
  });
}

function countPublishedForBranch(
  shifts: any[],
  branchId: string,
  weekMon: string,
  weekSun: string
): number {
  const want = canonicalBranch(branchId);
  let count = 0;
  for (const s of shifts || []) {
    if (canonicalBranch((s as any)?.branch_id) !== want) continue;
    if (String((s as any)?.status || '').trim().toUpperCase() !== 'PUBLISHED') continue;
    const day = shiftDate((s as any)?.date);
    if (!day || day < weekMon || day > weekSun) continue;
    count += 1;
  }
  return count;
}

let running = false;

/**
 * Tick mỗi phút từ server. Trả về `ran=false` khi ngoài khung/đang bận/tắt.
 * Không ném lỗi toàn cục: từng chi nhánh lỗi được gom vào `errors` để tick sau
 * thử lại (chưa đánh dấu hoàn tất).
 */
export async function autoPublishWeeklySchedulesTick(
  repo: ISheetsRepository,
  deps: AutoPublishDeps,
  now: Date = new Date()
): Promise<AutoPublishTickResult> {
  if (running) return { ran: false, reason: 'busy' };
  const cfg = readConfig();
  if (!cfg.enabled) return { ran: false, reason: 'disabled' };

  const clock = weeklyOffClock(now);
  const windowStart = SATURDAY_CLOSE_MINUTES + cfg.delayMinutes;
  if (clock.minutes < windowStart || clock.minutes > SUNDAY_END_MINUTES) {
    return { ran: false, reason: 'outside-window' };
  }

  const target = lastCycleTargetRange(now);
  const weekMon = target.mon;
  const weekSun = target.sun;
  running = true;

  const results: AutoPublishBranchResult[] = [];
  const errors: Array<{ branchId: string; message: string }> = [];

  try {
    const [state, branchRows, allShifts, employees] = await Promise.all([
      loadState(repo, weekMon),
      repo.getBranches().catch(() => [] as any[]),
      repo.getShiftsForWeek('*', weekMon).catch(() => [] as any[]),
      repo.listEmployees().catch(() => [] as any[]),
    ]);

    // Sheets chưa pull xong (hoặc DB rỗng) → chưa publish để tránh đánh dấu
    // "EMPTY" oan; tick sau sẽ thử lại.
    if (!Array.isArray(employees) || employees.length === 0) {
      return { ran: false, reason: 'no-employee-data' };
    }

    const branches = visibleStoreBranches(branchRows || []);
    // Chưa có dữ liệu chi nhánh (hoặc tất cả đang khóa) → không publish gì,
    // tick sau thử lại khi DANH_SACH_CHI_NHANH đã nạp.
    if (branches.length === 0) {
      return { ran: false, reason: 'no-active-branch' };
    }

    for (const branchId of branches) {
      if (state.branches[branchId]) {
        results.push({
          branchId,
          status: state.branches[branchId].status,
          count: state.branches[branchId].count,
          created: 0,
        });
        continue;
      }

      try {
        // HR đã publish tay trước đó → không đụng vào, chỉ ghi mốc để không lặp.
        // Đọc lại NGAY trước khi xử lý (không dùng allShifts đã đọc đầu tick):
        // HR có thể vừa bấm Phát Hành trong lúc job đang chờ → tránh publish lặp.
        const freshShifts = await repo.getShiftsForWeek('*', weekMon).catch(() => allShifts);
        const alreadyPublished = countPublishedForBranch(freshShifts, branchId, weekMon, weekSun);
        if (alreadyPublished > 0) {
          state.branches[branchId] = {
            at: now.toISOString(),
            count: alreadyPublished,
            status: 'ALREADY_PUBLISHED',
          };
          await saveState(repo, state);
          results.push({
            branchId,
            status: 'ALREADY_PUBLISHED',
            count: alreadyPublished,
            created: 0,
          });
          continue;
        }

        // BOT lấp ca còn trống (trừ ngày OFF đã đăng ký) rồi publish.
        const auto = await deps.autoScheduleService.execute(branchId, weekMon, 'SYSTEM_AUTO');
        const raw = await deps.schedulesService.publishWeekSchedule(branchId, weekMon, 'SYSTEM_AUTO');
        const published: any = (raw as any)?.result ?? raw;
        const count = Number(published?.count) || 0;
        const employeeIds = Array.isArray(published?.employeeIds)
          ? published.employeeIds.filter((id: any) => id && id !== 'ALL')
          : [];

        if (count > 0 && employeeIds.length > 0) {
          await deps.notificationsService.sendNotification({
            recipientIds: employeeIds,
            type: 'schedule.published',
            severity: 'SYSTEM',
            title: `📅 Lịch tuần ${fmtVnDate(weekMon)} – ${fmtVnDate(weekSun)} đã được phát hành tự động`,
            summary: `Lịch làm việc tuần ${fmtVnDate(weekMon)} – ${fmtVnDate(weekSun)} của bạn đã được hệ thống phát hành tự động sau khi đóng cổng đăng ký OFF (gồm cả ngày OFF đã đăng ký). Bấm để mở lịch tuần này!`,
            targetPath: '/schedule',
            actorId: 'SYSTEM_AUTO',
          }).catch(() => null);
        }

        const status: BranchPublishStatus = count > 0 ? 'PUBLISHED' : 'EMPTY';
        state.branches[branchId] = { at: now.toISOString(), count, status };
        await saveState(repo, state);
        results.push({
          branchId,
          status,
          count,
          created: Number((auto as any)?.created) || 0,
        });

        if (count > 0) {
          deps.onPublished?.({
            branchId,
            weekMon,
            weekSun,
            count,
            employeeCount: employeeIds.length,
            at: now.toISOString(),
          });
        }
      } catch (e: any) {
        errors.push({ branchId, message: String(e?.message || e || 'UNKNOWN_ERROR') });
      }
    }

    return {
      ran: true,
      weekMon,
      weekSun,
      branches: results,
      ...(errors.length > 0 ? { errors } : {}),
    };
  } finally {
    running = false;
  }
}
