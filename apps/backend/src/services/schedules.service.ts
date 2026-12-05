import { v4 as uuidv4 } from 'uuid';
import {
  LeaveRequest,
  LeaveType,
  ShiftAssignment,
  ShiftCode,
  shiftCodesForGroup,
  resolveShiftTemplate,
  shiftLabel,
  isSaleGroup,
  SwapRequest,
  OFFICE_WEEK_RULES,
  officeDayRuleOfIso,
} from '@ubm/shared';
import { ISheetsRepository } from '../repositories/sheets.interface.js';
import { singleWriterQueue } from '../repositories/single-writer-queue.js';
import { weekRangeOf, currentVnWeekRange } from './weekly-off.service.js';

export interface OutOfWeekViolation {
  swap_id: string;
  swap_kind: string;
  status: string;
  created_at: string;
  createdWeek: { mon: string; sun: string };
  shiftDates: string[];
  reason: string;
  reverted: string[];
  skipped: string[];
}

/** Ngày VN (YYYY-MM-DD) của một ISO instant. */
function vnDateOf(iso: string): string {
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return '';
  return new Date(t + 7 * 3_600_000).toISOString().slice(0, 10);
}

/** Hôm nay theo giờ VN (YYYY-MM-DD) — không phụ thuộc múi giờ máy chủ. */
function vnTodayIso(): string {
  return new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
}

function addDaysIso(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * Mốc cuối của lịch cố định: 31/12 NĂM SAU. Nhờ vậy lịch luôn phủ hết năm
 * hiện tại + trọn năm kế tiếp, sang năm mới chỉ cần nối thêm phần còn thiếu.
 */
function fixedShiftHorizon(todayIso: string): string {
  return `${Number(todayIso.slice(0, 4)) + 1}-12-31`;
}

/** Ca do máy tạo từ "ca cố định" — nhận diện để thay/hủy khi đổi ca/nghỉ việc. */
const FIXED_SHIFT_ID_PREFIX = 'SHIFT_FIXED_';
const isFixedShiftId = (id: unknown): boolean => String(id || '').startsWith(FIXED_SHIFT_ID_PREFIX);
function fixedShiftIdOf(employeeId: string, date: string, code: string, seq: number): string {
  const emp = String(employeeId || '').replace(/[^A-Za-z0-9_-]/g, '');
  return `${FIXED_SHIFT_ID_PREFIX}${emp}_${date}_${String(code).toUpperCase()}_${Date.now()}_${seq}`;
}

export interface SaleFixedShiftResult {
  employeeId: string;
  shiftCode: string;
  fromDate: string;
  toDate: string;
  created: number;
  kept: number;
  skippedLeave: number;
  cancelled: number;
  warnings: string[];
}


/**
 * Ràng buộc tuần đổi/tráo ca: ca phải từ TUẦN HIỆN TẠI trở đi (Mon-Sun chứa
 * hôm nay, giờ VN) — ca của tuần đã qua thì chặn. Tuần tương lai (kể cả tuần
 * sau) được đổi khi HR đã publish lịch tuần đó (kiểm tra PUBLISHED riêng):
 * publish rồi thì áp dụng, chưa publish thì chặn.
 */
function assertSwapDatesAllowed(dates: string[], now: Date = new Date()): { mon: string; sun: string } {
  const wk = currentVnWeekRange(now);
  for (const d of dates) {
    const day = String(d || '').slice(0, 10);
    if (!day || day < wk.mon) {
      throw new Error(
        `SWAP_DATE_IN_PAST: Ca ngày ${day || '?'} đã qua (tuần hiện tại ${wk.mon} → ${wk.sun}) — chỉ đổi/tráo ca từ tuần hiện tại trở đi và tuần đó phải được HR publish.`
      );
    }
  }
  return wk;
}

/**
 * Ràng buộc đổi/tráo ca: chỉ chặn các ca đã bị hủy (CANCELLED).
 * Mọi ca làm việc đang hoạt động được phân công cho nhân viên (kể cả vừa xếp)
 * đều hợp lệ để đổi ca, đảm bảo đồng bộ 100% với lịch tuần nhân viên thấy trên cổng.
 */
function assertShiftsPublished(shifts: (any | null | undefined)[]): void {
  for (const s of shifts) {
    if (!s) continue;
    const st = String((s as any).status || '').trim().toUpperCase();
    if (st === 'CANCELLED') {
      const day = String((s as any).date || '').slice(0, 10) || '?';
      throw new Error(
        `SWAP_SHIFT_CANCELLED: Ca ngày ${day} đã bị hủy trên hệ thống, không thể đổi/tráo ca.`
      );
    }
  }
}
import { canonicalBranch } from './auto-schedule.service.js';
import { normSheetDate } from './employees.service.js';
import { Server } from 'socket.io';

export class SchedulesService {
  constructor(
    private repo: ISheetsRepository,
    private io?: Server
  ) {}

  public setSocketServer(io: Server) {
    this.io = io;
  }

  async getShiftsForWeek(branchId: string, weekStartDate: string) {
    return this.repo.getShiftsForWeek(branchId, weekStartDate);
  }

  async getEmployeeShifts(employeeId: string, fromDate: string, toDate: string) {
    return this.repo.getShiftsForEmployee(employeeId, fromDate, toDate);
  }

  /**
   * HR xóa 1 ca làm việc trên lưới tuần (tab Lịch tuần): ca chuyển CANCELLED nên
   * biến mất khỏi lưới + Bảng Chấm Công + Cổng NV ngay (mọi nơi đều lọc CANCELLED).
   *  - Ca đã có điểm danh THẬT (CHECK_IN/CHECK_OUT gắn assignment) thì CHẶN —
   *    giữ làm bằng chứng công/lương, không được xóa.
   *  - force=true (chỉ ADMIN/HR, nút "Xóa ca hoàn thành"): gỡ KÈM các bản ghi
   *    điểm danh gắn ca (kẻo engine orphan gộp nhầm sang ca khác) + audit đầy đủ.
   *    Chặn khi kỳ lương tháng đó đã PUBLISHED/PAID (phiếu lương đã phát hành).
   *  - Ca chỉ có bản ghi VẮNG tự động (hệ thống tự ghi, NV chưa từng điểm danh)
   *    thì CHO XÓA + dọn luôn bản ghi vắng mồ côi để lưới/Sheets không còn dòng vắng ma.
   *  - STORE chỉ xóa ca đúng chi nhánh mình (chuẩn hóa CN1..CN4), không được force.
   */
  async deleteShift(assignmentId: string, actorId: string, branchScope?: string, force = false) {
    return singleWriterQueue.enqueue({
      entityType: 'PHAN_CONG_CA',
      entityId: assignmentId,
      actorId,
      execute: async () => {
        const sh = await this.repo.getShiftById(assignmentId).catch(() => null);
        if (!sh) {
          throw new Error('SHIFT_NOT_FOUND: Ca làm việc không tồn tại (có thể đã bị xóa). Tải lại danh sách!');
        }
        if ((sh as any).status === 'CANCELLED') {
          throw new Error('SHIFT_ALREADY_CANCELLED: Ca này đã được xóa trước đó! Tải lại danh sách.');
        }
        if (branchScope && branchScope !== '*' && canonicalBranch((sh as any).branch_id) !== canonicalBranch(branchScope)) {
          throw new Error('BRANCH_SCOPE_FORBIDDEN: Bạn chỉ được xóa ca thuộc chi nhánh của mình!');
        }
        const day = String((sh as any).date || '').slice(0, 10);
        const empId = String((sh as any).employee_id || '');
        const evts = await this.repo.getAttendanceEvents(empId || undefined, day || undefined).catch(() => []);
        const linked = (evts || []).filter(
          (e: any) =>
            String((e as any)?.assignment_id || '') === String(assignmentId) &&
            ['CHECK_IN', 'CHECK_OUT', 'ABSENT'].includes(String((e as any)?.type || ''))
        );
        const realAtt = linked.filter((e: any) => ['CHECK_IN', 'CHECK_OUT'].includes(String((e as any)?.type || '')));
        if (realAtt.length > 0 && !force) {
          throw new Error(
            `SHIFT_HAS_ATTENDANCE: Ca ${String((sh as any).shift_code || '')} ngày ${day} đã có ${realAtt.length} bản ghi điểm danh — KHÔNG được xóa (giữ làm bằng chứng công/lương)!`
          );
        }
        if (realAtt.length > 0 && force) {
          // Kỳ lương tháng của ca đã phát hành (PUBLISHED/PAID) thì khóa cứng.
          try {
            const runs = await (this.repo as any).listPayrollRuns?.().catch(() => []);
            const locked = (runs || []).find((r: any) =>
              String((r as any)?.period || '').slice(0, 7) === day.slice(0, 7) &&
              ['PUBLISHED', 'PAID'].includes(String((r as any)?.status || '').toUpperCase())
            );
            if (locked) {
              throw new Error(
                `PAYROLL_LOCKED: Kỳ lương ${day.slice(0, 7)} đã ${String((locked as any)?.status || '')} (phiếu lương đã phát hành) — không được xóa ca hoàn thành trong kỳ này!`
              );
            }
          } catch (e: any) {
            if (String(e?.message || '').startsWith('PAYROLL_LOCKED')) throw e;
            /* đọc kỳ lương lỗi thì bỏ qua guard, vẫn cho xóa */
          }
        }
        // Chỉ còn vắng tự động: dọn kèm để không còn dòng vắng mồ côi.
        // force: dọn KÈM cả điểm danh thật (kẻo engine orphan gộp nhầm sang ca khác).
        const autoAbsent = linked.filter((e: any) => String((e as any)?.type || '') === 'ABSENT');
        const toDelete = force ? linked : autoAbsent;
        const deletedEventIds: string[] = [];
        for (const a of toDelete) {
          await this.repo.deleteAttendanceEvent((a as any).event_id).catch(() => null);
          deletedEventIds.push(String((a as any).event_id));
        }
        const updated = await this.repo.updateShiftAssignment(assignmentId, { status: 'CANCELLED' });
        await this.repo.recordAuditLog({
          log_id: `LOG_${Date.now()}`,
          actor_id: actorId,
          actor_role: 'HR',
          action: force ? 'SHIFT_FORCE_DELETED' : 'SHIFT_DELETED',
          target_entity: 'PHAN_CONG_CA',
          target_id: assignmentId,
          details: `${force ? '[XÓA CƯỠNG BỨC CA HOÀN THÀNH] ' : ''}Xóa ca ${String((sh as any).shift_code || '')} ngày ${day} của ${empId} (chi nhánh ${String((sh as any).branch_id || '')}) khỏi lịch tuần${toDelete.length > 0 ? ` + dọn ${toDelete.length} bản ghi điểm danh (${deletedEventIds.join(', ')})` : ''}`,
        } as any).catch(() => null);
        if (this.io) {
          this.io.emit('data:updated', {
            entity: 'schedules',
            data: { action: 'delete-shift', assignmentId },
            timestamp: new Date().toISOString(),
          });
        }
        return updated;
      },
    });
  }

  /**
   * HR cập nhật ca làm việc (kể cả ca ĐÃ ĐIỂM DANH — khác nút xóa vốn chặn cứng):
   *  - Đổi ca (CA_1/2/3): giờ vào/tan tính lại theo mẫu, lượt điểm danh giữ nguyên
   *    theo assignment (lương tính lại realtime, Finance chốt ở kỳ lương).
   *  - Đổi nhân viên: dời luôn lượt check-in/out gắn ca sang NV mới.
   *  - Đổi chi nhánh: theo scope (STORE chỉ trong CN mình).
   *  - Đổi NGÀY khi đã có điểm danh thì CHẶN (giờ check-in/out gắn ngày cũ,
   *    dời ngày sẽ rớt khỏi lưới công); chưa điểm danh thì đổi ngày thoải mái.
   */
  async updateShift(
    assignmentId: string,
    data: { shiftCode?: string; date?: string; employeeId?: string; branchId?: string },
    actorId: string,
    branchScope?: string
  ) {
    return singleWriterQueue.enqueue({
      entityType: 'PHAN_CONG_CA',
      entityId: assignmentId,
      actorId,
      execute: async () => {
        const sh: any = await this.repo.getShiftById(assignmentId).catch(() => null);
        if (!sh) {
          throw new Error('SHIFT_NOT_FOUND: Ca làm việc không tồn tại (có thể đã bị xóa). Tải lại danh sách!');
        }
        if (String(sh.status || '') === 'CANCELLED') {
          throw new Error('SHIFT_CANCELLED: Ca này đã bị hủy, không cập nhật được!');
        }
        const need = (v?: string) => v !== undefined && String(v || '').trim() !== '';
        const scopeOf = (b?: string) => {
          if (branchScope && branchScope !== '*' && canonicalBranch(b || '') !== canonicalBranch(branchScope)) {
            throw new Error('BRANCH_SCOPE_FORBIDDEN: Bạn chỉ được sửa ca thuộc chi nhánh của mình!');
          }
        };
        scopeOf(sh.branch_id);
        if (need(data.branchId)) scopeOf(data.branchId);

        const newCode = need(data.shiftCode) ? String(data.shiftCode).trim().toUpperCase() : String(sh.shift_code || '');
        let newEmp = String(sh.employee_id || '');
        if (need(data.employeeId)) {
          newEmp = String(data.employeeId).trim();
        }
        const targetEmp: any = await this.repo.getEmployeeById(newEmp).catch(() => null);
        if (need(data.employeeId)) {
          if (!targetEmp) throw new Error(`EMPLOYEE_NOT_FOUND: Không tìm thấy nhân viên ${newEmp}.`);
          if (String((targetEmp as any).employment_status || '') === 'TERMINATED') {
            throw new Error(`EMPLOYMENT_NOT_ELIGIBLE: ${newEmp} đã nghỉ việc, không thể gán ca!`);
          }
        }
        if (!resolveShiftTemplate(newCode, targetEmp?.group)) {
          throw new Error(`Mã ca ${data.shiftCode || '?'} không hợp lệ với khối ${targetEmp?.group || 'nhân viên'} (${shiftCodesForGroup(targetEmp?.group).join('/')})!`);
        }
        const oldDay = String(sh.date || '').slice(0, 10);
        const newDate = need(data.date) ? String(data.date).slice(0, 10) : oldDay;
        if (need(data.date) && !/^\d{4}-\d{2}-\d{2}$/.test(newDate)) {
          throw new Error(`Ngày ${data.date || '?'} phải dạng YYYY-MM-DD!`);
        }
        const newBranch = need(data.branchId) ? canonicalBranch(String(data.branchId)) : String(sh.branch_id || '');

        // Lượt điểm danh thật gắn cứng ca này (kể cả bản archive tuần cũ).
        const evts = await this.repo.getAttendanceEvents(String(sh.employee_id || '') || undefined, oldDay || undefined).catch(() => []);
        let linked = (evts || []).filter(
          (e: any) =>
            String((e as any)?.assignment_id || '') === String(assignmentId) &&
            ['CHECK_IN', 'CHECK_OUT'].includes(String((e as any)?.type || ''))
        );
        let linkedFromArchive = false;
        if (linked.length === 0) {
          try {
            const sync = (this.repo as any)?.syncService;
            const archived = (sync?.getArchivedAttendanceEvents ? await sync.getArchivedAttendanceEvents(oldDay, oldDay).catch(() => []) : []) || [];
            const found = archived.filter(
              (e: any) =>
                String((e as any)?.employee_id || '') === String(sh.employee_id || '') &&
                String((e as any)?.assignment_id || '') === String(assignmentId) &&
                ['CHECK_IN', 'CHECK_OUT'].includes(String((e as any)?.type || ''))
            );
            if (found.length > 0) {
              linked = found;
              linkedFromArchive = true;
            }
          } catch { /* giữ linked rỗng */ }
        }
        const hasAtt = linked.length > 0;
        if (hasAtt && newDate !== oldDay) {
          throw new Error(
            'SHIFT_DATE_LOCKED_WITH_ATTENDANCE: Ca đã có điểm danh không đổi được ngày (giờ check-in/out gắn ngày cũ)! Chỉ đổi được ca/nhân viên/chi nhánh.'
          );
        }

        const tpl = resolveShiftTemplate(newCode, targetEmp?.group)!;
        const pad = (n: number) => String(n).padStart(2, '0');
        const patch: any = {
          shift_code: newCode,
          date: newDate,
          start_at: `${newDate}T${pad(tpl.start_hour)}:00:00+07:00`,
          end_at: `${newDate}T${pad(tpl.end_hour)}:00:00+07:00`,
          employee_id: newEmp,
          branch_id: newBranch,
        };
        // Lượt điểm danh nằm ở kho lưu trữ tuần cũ (chỉ đọc) thì KHÔNG dời NV được
        // (kho không cho ghi, dời im lặng sẽ làm ca mất điểm danh) — báo rõ để HR
        // xử lý bằng phiếu bù công thay vì sửa ca.
        if (hasAtt && linkedFromArchive && newEmp !== String(sh.employee_id || '')) {
          throw new Error(
            'SHIFT_ARCHIVED_ATTENDANCE_LOCKED: Ca tuần cũ đã lưu trữ — lượt điểm danh nằm ở kho chỉ đọc nên không chuyển sang NV khác được! Chỉ đổi được ca/chi nhánh (giữ nguyên NV), hoặc dùng phiếu bù công.'
          );
        }
        // HR đổi NV/ngày: HR được quyền xếp ca thứ 3/ngày (quy định tối đa
        // 2 ca/ngày chỉ áp cho NV TỰ đổi ca với nhau), nên chỉ chặn gán TRÙNG
        // ĐÚNG MÃ CA của chính NV trong cùng ngày.
        if (newEmp !== String(sh.employee_id || '') || newDate !== oldDay) {
          const sameDay = await this.repo.getShiftsForEmployee(newEmp, newDate, newDate).catch(() => []);
          const dupCode = (sameDay || []).find((s: any) =>
            String((s as any)?.assignment_id || '') !== String(assignmentId) &&
            String((s as any)?.status || '').toUpperCase() !== 'CANCELLED' &&
            (normSheetDate((s as any)?.date) || String((s as any)?.date || '').slice(0, 10)) === String(newDate).slice(0, 10) &&
            String((s as any)?.shift_code || '').toUpperCase() === String(newCode || '').toUpperCase()
          );
          if (dupCode) {
            throw new Error(
              `SHIFT_DUPLICATE: ${newEmp} ngày ${newDate} đã có ${newCode}, không thể gán trùng ca!`
            );
          }
        }
        // Dời lượt điểm danh theo ca sang NV mới (giữ nguyên giờ giấc bằng chứng).
        let movedEvents = 0;
        if (hasAtt && newEmp !== String(sh.employee_id || '')) {
          // Gộp 1 lượt đẩy tab SU_KIEN_DIEM_DANH cho cả cụm in/out (adapter
          // Google Sheets: mỗi lượt update sẽ rewrite nguyên tab).
          try { (this.repo as any)?.beginBulkAttendanceEvents?.(); } catch { /* adapter không hỗ trợ */ }
          try {
            for (const ev of linked) {
              try {
                await this.repo.updateAttendanceEvent((ev as any).event_id, { employee_id: newEmp } as any);
                movedEvents++;
              } catch { /* giữ bản gốc khi rớt */ }
            }
          } finally {
            try { await (this.repo as any)?.endBulkAttendanceEvents?.(); } catch { /* best-effort */ }
          }
        }
        const updated = await this.repo.updateShiftAssignment(assignmentId, patch);
        // Đổi NV/ngày: ngày OFF của người nhận convert thành ca làm (như lúc xếp ca).
        let offNotes: string[] = [];
        if (newEmp !== String(sh.employee_id || '') || newDate !== oldDay) {
          try {
            offNotes = await this.cancelReceiverLeavesOnWorkDay(newEmp, newDate);
          } catch { /* non-fatal */ }
        }
        await this.repo.recordAuditLog({
          log_id: `LOG_${Date.now()}`,
          actor_id: actorId,
          actor_role: 'HR',
          action: 'SHIFT_UPDATED',
          target_entity: 'PHAN_CONG_CA',
          target_id: assignmentId,
          details: `Sửa ca ${String(sh.shift_code || '')} ngày ${oldDay} của ${String(sh.employee_id || '')} -> ${newCode} ngày ${newDate} của ${newEmp} (CN ${newBranch})${hasAtt ? ` — giữ ${linked.length} lượt điểm danh${movedEvents > 0 ? `, dời ${movedEvents} lượt sang NV mới` : ''}` : ''}`,
        } as any).catch(() => null);
        if (this.io) {
          this.io.emit('data:updated', {
            entity: 'schedules',
            data: { action: 'update-shift', assignmentId, shift: updated },
            timestamp: new Date().toISOString(),
          });
          if (newEmp !== String(sh.employee_id || '')) {
            this.io.to(`user:${newEmp}`).emit('system:notification', {
              type: 'SYSTEM',
              origin: 'ADMIN',
              title: '📅 Bạn được gán ca làm việc (HR cập nhật)',
              message: `HR vừa chuyển ca ${newCode} ngày ${newDate} sang cho bạn. Mở lịch kiểm tra!`,
              timestamp: new Date().toISOString(),
            });
          }
        }
        return { shift: updated, hasAttendance: hasAtt, movedEvents, offNotes };
      },
    });
  }

  /**
   * Rà soát ca KHÔNG live (DRAFT/CANCELLED) từ trước đến giờ để dọn hệ thống:
   *  - XÓA ĐƯỢC: CANCELLED mọi ngày + DRAFT quá khứ (< hôm nay) mà KHÔNG có bất
   *    kỳ lượt điểm danh nào (live + kho archive). Xóa các này không ảnh hưởng
   *    công/lương/hiển thị (CANCELLED vốn đã ẩn, DRAFT quá khứ không còn publish được).
   *  - GIỮ LẠI: ca PUBLISHED, DRAFT hôm nay/tương lai (HR đang làm dở), và mọi ca
   *    còn lượt điểm danh (bằng chứng công/lương, kể cả bản archive).
   */
  private async findNonLiveShifts(): Promise<{
    today: string;
    deletable: any[];
    kept: { withEvents: number; draftFuture: number };
    dateMin: string | null;
    dateMax: string | null;
  }> {
    const today = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
    const all = await this.repo.getShiftsForWeek('*', '2000-01-01').catch(() => []);
    const nonLive = (all || []).filter((s: any) => String((s as any)?.status || '') !== 'PUBLISHED');
    const liveEvts = await this.repo.getAttendanceEvents().catch(() => []);
    const withLive = new Set(
      (liveEvts || []).map((e: any) => String((e as any)?.assignment_id || '')).filter(Boolean)
    );
    let withArch = new Set<string>();
    try {
      const days = nonLive.map((s: any) => String((s as any)?.date || '').slice(0, 10)).filter(Boolean).sort();
      const sync = (this.repo as any)?.syncService;
      if (days.length > 0 && sync?.getArchivedAttendanceEvents) {
        const archived = await sync.getArchivedAttendanceEvents(days[0], days[days.length - 1]).catch(() => []);
        withArch = new Set(
          (archived || []).map((e: any) => String((e as any)?.assignment_id || '')).filter(Boolean)
        );
      }
    } catch { /* chỉ xét live */ }
    const hasEvents = (id: string) => withLive.has(id) || withArch.has(id);
    const deletable: any[] = [];
    let withEvents = 0;
    let draftFuture = 0;
    for (const s of nonLive) {
      const id = String((s as any)?.assignment_id || '');
      const st = String((s as any)?.status || '');
      const day = String((s as any)?.date || '').slice(0, 10);
      if (!id) continue;
      if (hasEvents(id)) {
        withEvents++;
        continue;
      }
      if (st === 'CANCELLED') {
        deletable.push(s);
        continue;
      }
      if (st === 'DRAFT' && day && day < today) {
        deletable.push(s);
        continue;
      }
      draftFuture++;
    }
    const allDays = (all || []).map((s: any) => String((s as any)?.date || '').slice(0, 10)).filter(Boolean).sort();
    return {
      today,
      deletable,
      kept: { withEvents, draftFuture },
      dateMin: allDays[0] || null,
      dateMax: allDays[allDays.length - 1] || null,
    };
  }

  /** Xem trước ca không live (không xóa gì) — HR kiểm tra lịch từ trước đến giờ. */
  async auditNonLiveShifts() {
    const r = await this.findNonLiveShifts();
    const byStatus: Record<string, number> = {};
    for (const s of r.deletable) {
      const st = String((s as any)?.status || 'UNKNOWN');
      byStatus[st] = (byStatus[st] || 0) + 1;
    }
    return {
      today: r.today,
      dateMin: r.dateMin,
      dateMax: r.dateMax,
      total: r.deletable.length,
      byStatus,
      kept: r.kept,
      items: r.deletable.slice(0, 200).map((s: any) => ({
        assignment_id: (s as any).assignment_id,
        employee_id: (s as any).employee_id,
        date: String((s as any)?.date || '').slice(0, 10),
        shift_code: (s as any).shift_code,
        status: (s as any).status,
      })),
    };
  }

  /** Xóa cứng ca không live KHÔNG điểm danh (an toàn công/lương). Bền vững Sheets. */  async purgeNonLiveShifts(actorId: string) {
    return singleWriterQueue.enqueue({
      entityType: 'PHAN_CONG_CA',
      entityId: 'PURGE_NON_LIVE',
      actorId,
      execute: async () => {
        const r = await this.findNonLiveShifts();
        const ids = r.deletable.map((s: any) => String((s as any).assignment_id));
        let removed = 0;
        if (ids.length > 0) {
          removed = await (this.repo as any).purgeShiftAssignments
            ? await (this.repo as any).purgeShiftAssignments(ids)
            : 0;
        }
        await this.repo.recordAuditLog({
          log_id: `LOG_${Date.now()}`,
          actor_id: actorId,
          actor_role: 'HR',
          action: 'SHIFTS_PURGED_NON_LIVE',
          target_entity: 'PHAN_CONG_CA',
          target_id: `PURGE_${Date.now()}`,
          details: `Dọn ${removed} ca không live (CANCELLED + DRAFT quá khứ, 0 lượt điểm danh) từ ${r.dateMin || '?'} đến ${r.dateMax || '?'}. Giữ ${r.kept.withEvents} ca còn điểm danh + ${r.kept.draftFuture} ca nháp hiện tại/tương lai.`,
        } as any).catch(() => null);
        if (this.io && removed > 0) {
          this.io.emit('data:updated', {
            entity: 'schedules',
            data: { action: 'purge-non-live', removed },
            timestamp: new Date().toISOString(),
          });
        }
        return { removed, kept: r.kept, dateMin: r.dateMin, dateMax: r.dateMax };
      },
    });
  }

  /** Nhóm ca trùng còn live (cùng NV + ngày + mã ca + chi nhánh chuẩn hóa). */
  private async findDuplicateShiftGroups(): Promise<Array<{ key: string; employee_id: string; date: string; shift_code: string; branch: string; shifts: any[] }>> {
    const all = await this.repo.getShiftsForWeek('*', '2000-01-01').catch(() => []);
    const groups = new Map<string, any[]>();
    for (const s of all || []) {
      if (String((s as any)?.status || '') === 'CANCELLED') continue;
      const aid = String((s as any)?.assignment_id || '');
      if (!aid) continue;
      const emp = String((s as any)?.employee_id || '');
      const day = String((s as any)?.date || '').slice(0, 10);
      if (!emp || !/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
      const k = `${emp}|${day}|${String((s as any)?.shift_code || '')}|${canonicalBranch((s as any)?.branch_id)}`;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k)!.push(s);
    }
    const out: Array<{ key: string; employee_id: string; date: string; shift_code: string; branch: string; shifts: any[] }> = [];
    for (const [k, g] of groups) {
      if (g.length < 2) continue;
      const [employee_id, date, shift_code, branch] = k.split('|');
      out.push({ key: k, employee_id, date, shift_code, branch, shifts: g });
    }
    return out;
  }

  /** Xem trước ca trùng (chỉ đọc): mỗi nhóm giữ 1, còn lại là thừa. */
  async auditDuplicateShifts() {
    const groups = await this.findDuplicateShiftGroups();
    return {
      total: groups.reduce((n, g) => n + g.shifts.length - 1, 0),
      groups: groups.slice(0, 200).map(g => ({
        employee_id: g.employee_id,
        date: g.date,
        shift_code: g.shift_code,
        branch: g.branch,
        count: g.shifts.length,
        assignments: g.shifts.map((s: any) => ({
          assignment_id: (s as any).assignment_id,
          status: (s as any).status,
        })),
      })),
    };
  }

  /**
   * Nhóm ca MÁY TẠO (SHIFT_AUTO_) bị xếp dư cùng ngày với ca khác — lỗi cũ do
   * nhiều lượt BOT/plan chạy chồng lấn. Chỉ xét từ tuần hiện tại trở đi để không
   * đụng lịch sử/lương đã chốt; nhóm thuần ca tay (HR cố ý xếp nhiều ca/ngày)
   * không bị coi là trùng.
   */
  private async findAutoDuplicateDayGroups(): Promise<Array<{ employee_id: string; date: string; shifts: any[] }>> {
    const all = await this.repo.getShiftsForWeek('*', '2000-01-01').catch(() => []);
    const floor = currentVnWeekRange().mon;
    const groups = new Map<string, any[]>();
    for (const s of all || []) {
      if (String((s as any)?.status || '').trim().toUpperCase() === 'CANCELLED') continue;
      const emp = String((s as any)?.employee_id ?? '').trim();
      const day = normSheetDate((s as any)?.date) || String((s as any)?.date || '').slice(0, 10);
      if (!emp || !/^\d{4}-\d{2}-\d{2}$/.test(day) || day < floor) continue;
      const k = `${emp}|${day}`;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k)!.push(s);
    }
    const out: Array<{ employee_id: string; date: string; shifts: any[] }> = [];
    for (const [k, list] of groups) {
      if (list.length < 2) continue;
      if (!list.some((s: any) => String((s as any)?.assignment_id || '').startsWith('SHIFT_AUTO_'))) continue;
      const [employee_id, date] = k.split('|');
      out.push({ employee_id, date, shifts: list });
    }
    return out;
  }

  /** Dọn ca trùng: giữ 1 ca/nhóm (ưu tiên ca có điểm danh thật), CANCELLED phần
   *  thừa không điểm danh + dọn vắng oan của chúng. Nhóm có ≥2 ca cùng điểm danh
   *  thật thì BỎ QUA + báo để xử lý tay (không dám tự gộp công). Bền vững Sheets. */
  async dedupeDuplicateShifts(actorId: string) {
    return singleWriterQueue.enqueue({
      entityType: 'PHAN_CONG_CA',
      entityId: `DEDUPE_${Date.now()}`,
      actorId,
      execute: async () => {
        const groups = await this.findDuplicateShiftGroups();
        let cancelled = 0;
        let cleanedAbsents = 0;
        const skipped: string[] = [];
        for (const g of groups) {
          const evts = await this.repo.getAttendanceEvents(g.employee_id, g.date).catch(() => []);
          const legsOf = (aid: string) =>
            (evts || []).filter(
              (e: any) =>
                String((e as any)?.assignment_id || '') === String(aid) &&
                ['CHECK_IN', 'CHECK_OUT'].includes(String((e as any)?.type || ''))
            );
          const ranked = [...g.shifts].sort((a: any, b: any) => legsOf(String((b as any)?.assignment_id || '')).length - legsOf(String((a as any)?.assignment_id || '')).length);
          const keepLegs = legsOf(String((ranked[0] as any)?.assignment_id || '')).length;
          const othersAttended = ranked.slice(1).filter((s: any) => legsOf(String((s as any)?.assignment_id || '')).length > 0);
          if (othersAttended.length > 0) {
            skipped.push(`${g.employee_id} ${g.date} ${g.shift_code} (${(keepLegs > 0 ? 1 : 0) + othersAttended.length} ca cùng có điểm danh)`);
            continue;
          }
          for (const s of ranked.slice(1)) {
            const aid = String((s as any)?.assignment_id || '');
            await this.repo.updateShiftAssignment(aid, { status: 'CANCELLED' });
            const abs = (evts || []).filter(
              (e: any) => String((e as any)?.assignment_id || '') === aid && String((e as any)?.type || '') === 'ABSENT');
            for (const a of abs) {
              await this.repo.deleteAttendanceEvent((a as any).event_id).catch(() => null);
              cleanedAbsents++;
            }
            cancelled++;
          }
        }

        // --- Phase 2: ca MÁY TẠO dư CÙNG NGÀY (khác mã ca) ---
        // Lỗi cũ: nhiều lượt BOT chồng lấn tạo 1 NV 2–3 ca/ngày (CA_1 + CA_2…).
        // Chỉ hủy ca SHIFT_AUTO_ thừa KHÔNG có điểm danh; ưu tiên giữ ca HR xếp
        // tay rồi ca đúng mã ca cố định của NV. Ca tay không bao giờ bị hủy và
        // nhóm có ≥2 ca cùng điểm danh thật được bỏ qua để xử lý tay.
        const autoGroups = await this.findAutoDuplicateDayGroups();
        let autoDayCancelled = 0;
        const defaultShiftById = new Map<string, string>();
        try {
          const emps = (await this.repo.listEmployees().catch(() => [])) as any[];
          for (const e of emps || []) {
            const id = String((e as any)?.employee_id ?? '').trim();
            if (id) defaultShiftById.set(id, String((e as any)?.default_shift_code || '').trim().toUpperCase());
          }
        } catch { /* không đọc được NV: vẫn dọn theo thứ tự ưu tiên còn lại */ }
        for (const g of autoGroups) {
          const evts = await this.repo.getAttendanceEvents(g.employee_id, g.date).catch(() => []);
          const legsOf = (aid: string) =>
            (evts || []).filter(
              (e: any) =>
                String((e as any)?.assignment_id || '') === String(aid) &&
                ['CHECK_IN', 'CHECK_OUT'].includes(String((e as any)?.type || ''))
            );
          const rank = (s: any) => {
            const aid = String((s as any)?.assignment_id || '');
            return {
              attended: legsOf(aid).length,
              manual: aid.startsWith('SHIFT_AUTO_') ? 0 : 1,
              defaultShift:
                String((s as any)?.shift_code || '').trim().toUpperCase() ===
                (defaultShiftById.get(String((s as any)?.employee_id ?? '').trim()) || '')
                  ? 1
                  : 0,
              published: String((s as any)?.status || '').trim().toUpperCase() === 'PUBLISHED' ? 1 : 0,
            };
          };
          const ranked = [...g.shifts].sort((a: any, b: any) => {
            const ra = rank(a), rb = rank(b);
            if (ra.attended !== rb.attended) return rb.attended - ra.attended;
            if (ra.manual !== rb.manual) return rb.manual - ra.manual;
            if (ra.defaultShift !== rb.defaultShift) return rb.defaultShift - ra.defaultShift;
            if (ra.published !== rb.published) return rb.published - ra.published;
            return String(a?.assignment_id || '').localeCompare(String(b?.assignment_id || ''));
          });
          const keepId = String((ranked[0] as any)?.assignment_id || '');
          for (const s of ranked.slice(1)) {
            const aid = String((s as any)?.assignment_id || '');
            if (!aid || aid === keepId) continue;
            if (!aid.startsWith('SHIFT_AUTO_')) continue; // không đụng ca HR xếp tay
            if (legsOf(aid).length > 0) {
              skipped.push(`${g.employee_id} ${g.date} (ca máy ${aid} có điểm danh thật)`);
              continue;
            }
            await this.repo.updateShiftAssignment(aid, { status: 'CANCELLED' });
            const abs = (evts || []).filter(
              (e: any) => String((e as any)?.assignment_id || '') === aid && String((e as any)?.type || '') === 'ABSENT');
            for (const a of abs) {
              await this.repo.deleteAttendanceEvent((a as any).event_id).catch(() => null);
              cleanedAbsents++;
            }
            cancelled++;
            autoDayCancelled++;
          }
        }

        await this.repo.recordAuditLog({
          log_id: `LOG_${Date.now()}`,
          actor_id: actorId,
          actor_role: 'HR',
          action: 'SHIFTS_DEDUPED',
          target_entity: 'PHAN_CONG_CA',
          target_id: `DEDUPE_${Date.now()}`,
          details: `Dọn ${cancelled} ca trùng (giữ 1/nhóm, trong đó ${autoDayCancelled} ca máy tạo dư cùng ngày) + ${cleanedAbsents} vắng oan. Bỏ qua ${skipped.length} nhóm/ca cùng có điểm danh: ${skipped.slice(0, 5).join(' | ')}`,
        } as any).catch(() => null);
        if (this.io && cancelled > 0) {
          this.io.emit('data:updated', {
            entity: 'schedules',
            data: { action: 'dedupe-duplicates', cancelled },
            timestamp: new Date().toISOString(),
          });
        }
        return { cancelled, autoDayCancelled, cleanedAbsents, skipped, groups: groups.length, autoDayGroups: autoGroups.length };
      },
    });
  }

  async createShift(data: {
    employeeId: string;
    branchId: string;
    shiftCode: ShiftCode;
    date: string;
    actorId: string;
    /** Ca quá khứ (bù tuần trước) chốt PUBLISHED luôn — tuần đã qua không còn nháp. */
    publish?: boolean;
  }) {
    const shiftEmp: any = await this.repo.getEmployeeById(data.employeeId).catch(() => null);
    const empGroup = shiftEmp?.group;
    // Validate cứng ngay từ đầu: mã ca phải thuộc khối của NV, ngày YYYY-MM-DD.
    if (!resolveShiftTemplate(data.shiftCode, empGroup)) {
      throw new Error(`Mã ca ${data.shiftCode || '?'} không hợp lệ với khối ${empGroup || 'nhân viên'} (${shiftCodesForGroup(empGroup).join('/')})!`);
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(data.date || '').slice(0, 10))) {
      throw new Error(`Ngày ${data.date || '?'} phải dạng YYYY-MM-DD!`);
    }
    const template = resolveShiftTemplate(data.shiftCode, empGroup)!;
    const startHourStr = template.start_hour.toString().padStart(2, '0');
    const endHourStr = template.end_hour.toString().padStart(2, '0');
    const startAt = `${data.date}T${startHourStr}:00:00+07:00`;
    const endAt = `${data.date}T${endHourStr}:00:00+07:00`;

    const assignmentId = `SHIFT_${Date.now()}_${Math.floor(Math.random() * 1000)}`;

    return singleWriterQueue.enqueue({
      entityType: 'PHAN_CONG_CA',
      entityId: assignmentId,
      actorId: data.actorId,
      execute: async () => {
        // Chặn ca trùng: cùng NV + ngày + mã ca + chi nhánh (chuẩn hóa) còn live
        // (bấm đúp/retry/BOT chạy lại trước đây đẻ "ca ma" rồi tick vắng ghi 4-5
        // thẻ Vắng giống hệt nhau).
        const sameDay = await this.repo.getShiftsForEmployee(data.employeeId, data.date, data.date).catch(() => []);
        const dup = (sameDay || []).find(
          (s: any) =>
            String((s as any)?.status || '') !== 'CANCELLED' &&
            String((s as any)?.date || '').slice(0, 10) === String(data.date).slice(0, 10) &&
            String((s as any)?.shift_code || '') === String(data.shiftCode) &&
            canonicalBranch((s as any)?.branch_id) === canonicalBranch(data.branchId)
        );
        if (dup) {
          throw new Error(
            `SHIFT_DUPLICATE: ${String(data.employeeId)} ngày ${String(data.date).slice(0, 10)} đã có ${String(data.shiftCode)} (${String((dup as any)?.assignment_id || '')})! Không tạo trùng.`
          );
        }
        // HR xếp tay được phép tạo ca thứ 3/ngày (quy định tối đa 2 ca/ngày
        // chỉ áp cho NV TỰ đổi ca với nhau). Vẫn chặn trùng mã ca ở trên.
        // Tuần đã phát hành (có ca PUBLISHED) hoặc HR bù ca tuần trước → PUBLISHED.
        const publishNow = data.publish === true
          || (await this.isWeekPublished(data.branchId, data.date).catch(() => false));
        const shift = await this.repo.createShiftAssignment({
          assignment_id: assignmentId,
          employee_id: data.employeeId,
          branch_id: data.branchId,
          shift_code: data.shiftCode,
          date: data.date,
          start_at: startAt,
          end_at: endAt,
          // Tuần đã publish (hoặc bù tuần trước) → vào thẳng PUBLISHED. Ca DRAFT
          // tạo sau khi publish sẽ khiến NV thấy ca trên lịch nhưng Điểm danh báo
          // "chưa phát hành" và "Chờ duyệt (chưa tính công)".
          status: publishNow ? 'PUBLISHED' : 'DRAFT',
          schedule_version: 1,
        });
        const finalShift = shift;
        // Dọn luôn các ca nháp cũ cùng tuần (nếu tuần đã publish) để cả tuần
        // đồng nhất PUBLISHED — NV thấy gì thì Điểm danh/công/đổi ca hiểu đúng đó.
        try {
          await this.healDraftsInPublishedWeeksNow({ branchId: data.branchId, weekStart: data.date });
        } catch { /* best-effort: ca mới vẫn đã đúng trạng thái */ }
        // HR/Store xếp ca vào đúng ngày NV đã đăng ký OFF → ngày OFF đó lập tức
        // chuyển thành ca làm việc (tự hủy OFF, tránh cảnh báo ca trùng ngày OFF).
        const offNotes = await this.cancelReceiverLeavesOnWorkDay(data.employeeId, data.date);
        if (this.io) {
          this.io.emit('data:updated', {
            entity: 'schedules',
            data: { action: 'create-shift', assignmentId, shift: finalShift },
            timestamp: new Date().toISOString(),
          });
          if (offNotes.length > 0) {
            this.io.to(`user:${data.employeeId}`).emit('system:notification', {
              type: 'SYSTEM',
              origin: 'ADMIN',
              title: '📅 Ngày OFF đã chuyển thành ca làm việc',
              message: `${offNotes.join(' ')} (HR đã xếp ${data.shiftCode} ngày ${String(data.date).slice(0, 10)} cho bạn).`,
              timestamp: new Date().toISOString(),
            });
          }
        }
        return finalShift;
      },
    });
  }

  /**
   * Sắp lịch CẢ TUẦN cho 1 nhân viên (công cụ "Sắp lịch Sale/Xưởng" của HR):
   * - Tạo các ca còn thiếu đúng khối của NV (Sale có CA_1..CA_4, khối khác CA_1..CA_3).
   * - Giữ nguyên ca đã có trùng ngày + mã ca (không tạo trùng).
   * - Ca cũ trong tuần không còn được chọn → hủy (nếu chưa có điểm danh);
   *   ca đã điểm danh/khóa lương được giữ lại và trả về cảnh báo để HR xử lý tay.
   * Mọi thay đổi đi qua createShift/deleteShift nên tự đồng bộ realtime sang
   * Bảng chấm công + cổng nhân viên và tự hủy ngày OFF khi xếp ca.
   */
  async assignWeek(data: {
    employeeId: string;
    week: string;
    days: Array<{ date: string; shiftCodes: string[] }>;
    actorId: string;
    /** HR chọn "phát hành ngay" → ca vào thẳng PUBLISHED (NV thấy lịch chính thức). */
    publish?: boolean;
  }) {
    const emp: any = await this.repo.getEmployeeById(data.employeeId).catch(() => null);
    if (!emp) throw new Error('EMPLOYEE_NOT_FOUND: Không tìm thấy nhân viên cần sắp lịch!');
    if (String(emp.employment_status || '').toUpperCase() === 'TERMINATED') {
      throw new Error('EMPLOYEE_TERMINATED: Nhân viên đã nghỉ việc — không thể sắp lịch!');
    }
    const group = emp.group;
    const branchId = String(emp.default_branch_id || emp.branch_id || '').trim();
    if (!branchId) throw new Error('EMPLOYEE_NO_BRANCH: Nhân viên chưa có chi nhánh — cập nhật hồ sơ trước khi sắp lịch!');
    const allowedCodes = new Set(shiftCodesForGroup(group).map((c) => String(c).toUpperCase()));

    const wk = weekRangeOf(data.week);
    const mon = wk.mon;
    const sun = wk.sun;
    const cleanDays = (data.days || [])
      .map((d) => ({
        date: String(d.date || '').slice(0, 10),
        shiftCodes: Array.from(new Set((d.shiftCodes || []).map((c) => String(c || '').trim().toUpperCase()).filter(Boolean))),
      }))
      .filter((d) => d.date)
      .sort((a, b) => a.date.localeCompare(b.date));
    if (cleanDays.length === 0) throw new Error('ASSIGN_WEEK_EMPTY: Chưa có ngày nào cần sắp lịch!');
    for (const d of cleanDays) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date) || d.date < mon || d.date > sun) {
        throw new Error(`ASSIGN_WEEK_DATE_INVALID: Ngày ${d.date || '?'} không thuộc tuần ${mon} → ${sun}!`);
      }
      for (const code of d.shiftCodes) {
        if (!allowedCodes.has(code)) {
          throw new Error(
            `ASSIGN_WEEK_SHIFT_INVALID: Mã ca ${code} không hợp lệ với khối ${group || 'nhân viên'} (${Array.from(allowedCodes).join('/')})!`
          );
        }
      }
    }

    const created: any[] = [];
    const removed: any[] = [];
    const kept: any[] = [];
    const warnings: string[] = [];

    const existing = (await this.repo.getShiftsForEmployee(data.employeeId, mon, sun).catch(() => [])) as any[];
    const live = (existing || []).filter(
      (s: any) =>
        String(s?.status || '') !== 'CANCELLED' &&
        String(s?.date || '').slice(0, 10) >= mon &&
        String(s?.date || '').slice(0, 10) <= sun &&
        canonicalBranch(s?.branch_id) === canonicalBranch(branchId)
    );

    // 1) Tạo các ca còn thiếu.
    for (const day of cleanDays) {
      for (const code of day.shiftCodes) {
        const hit = live.find(
          (s: any) =>
            String(s?.date || '').slice(0, 10) === day.date &&
            String(s?.shift_code || '').toUpperCase() === code
        );
        if (hit) {
          kept.push({ assignment_id: (hit as any)?.assignment_id, date: day.date, shift_code: code });
          continue;
        }
        try {
          const sh: any = await this.createShift({
            employeeId: data.employeeId,
            branchId,
            shiftCode: code as ShiftCode,
            date: day.date,
            actorId: data.actorId,
            publish: data.publish === true,
          });
          created.push({ assignment_id: sh?.assignment_id, date: day.date, shift_code: code });
          live.push(sh);
        } catch (e: any) {
          warnings.push(`${day.date} ${code}: ${String(e?.message || e)}`);
        }
      }
    }

    // 2) Hủy ca cũ không còn nằm trong kế hoạch của tuần.
    const wanted = new Set<string>();
    for (const day of cleanDays) for (const code of day.shiftCodes) wanted.add(`${day.date}|${code}`);
    const plannedDates = new Set(cleanDays.map((d) => d.date));
    for (const s of live) {
      const date = String(s?.date || '').slice(0, 10);
      if (!plannedDates.has(date)) continue;
      const code = String(s?.shift_code || '').toUpperCase();
      if (wanted.has(`${date}|${code}`)) continue;
      const assignmentId = String(s?.assignment_id || '');
      if (!assignmentId) continue;
      try {
        await this.deleteShift(assignmentId, data.actorId);
        removed.push({ assignment_id: assignmentId, date, shift_code: code });
      } catch (e: any) {
        warnings.push(`${date} ${code}: ${String(e?.message || e)}`);
      }
    }

    return {
      employeeId: data.employeeId,
      branchId,
      group,
      week: { mon, sun },
      created,
      removed,
      kept,
      warnings,
      updatedAt: new Date().toISOString(),
    };
  }

  /**
   * CA CỐ ĐỊNH CẢ NĂM cho nhân viên Sale (yêu cầu HR):
   * HR chọn 1 trong 4 ca Sale → hệ thống tạo ca cho MỌI NGÀY từ hôm nay đến
   * 31/12 năm sau, trừ ngày nghỉ phép đã duyệt. Rule được lưu lại để tick nền
   * tự nối dài sang năm kế tiếp cho tới khi nhân viên nghỉ việc (TERMINATED).
   */
  async applySaleFixedShift(data: {
    employeeId: string;
    shiftCode: string;
    actorId: string;
  }): Promise<SaleFixedShiftResult> {
    const emp: any = await this.repo.getEmployeeById(data.employeeId).catch(() => null);
    if (!emp) throw new Error('EMPLOYEE_NOT_FOUND: Không tìm thấy nhân viên cần áp dụng ca cố định!');
    if (String(emp.employment_status || '').toUpperCase() === 'TERMINATED') {
      throw new Error('EMPLOYEE_TERMINATED: Nhân viên đã nghỉ việc — không thể áp dụng ca cố định!');
    }
    if (!isSaleGroup(emp.group)) {
      throw new Error(`SALE_FIXED_SHIFT_ONLY: Ca cố định cả năm chỉ áp dụng cho khối Sale (nhân viên này thuộc khối ${emp.group || 'khác'})!`);
    }
    const code = String(data.shiftCode || '').trim().toUpperCase();
    const saleCodes = (shiftCodesForGroup('SALE') as string[]).map(c => String(c).toUpperCase());
    if (!saleCodes.includes(code)) {
      throw new Error(`SALE_FIXED_SHIFT_INVALID: Ca cố định của Sale phải là ${saleCodes.join(', ')} (nhận được ${code || '?'})!`);
    }
    const branchId = String(emp.default_branch_id || emp.branch_id || '').trim();
    if (!branchId) {
      throw new Error('EMPLOYEE_NO_BRANCH: Nhân viên chưa có chi nhánh — cập nhật hồ sơ trước khi áp dụng ca cố định!');
    }
    if (!resolveShiftTemplate(code as ShiftCode, 'SALE')) {
      throw new Error(`SALE_FIXED_SHIFT_INVALID: Không tìm thấy khung giờ cho ca ${code}!`);
    }

    const queued = await singleWriterQueue.enqueue<SaleFixedShiftResult>({
      entityType: 'PHAN_CONG_CA',
      entityId: `SALE_FIXED_${data.employeeId}`,
      actorId: data.actorId,
      execute: async () => {
        const today = vnTodayIso();
        const to = fixedShiftHorizon(today);
        // Lưu rule để tick nền biết cần duy trì lịch cho NV này sang năm sau.
        const rules = await this.readSaleFixedShiftRules();
        rules[data.employeeId] = {
          employee_id: data.employeeId,
          shift_code: code,
          branch_id: branchId,
          applied_at: new Date().toISOString(),
          applied_by: data.actorId,
          through: to,
        };
        await this.writeSaleFixedShiftRules(rules);

        // Đồng bộ "Ca cố định" trên hồ sơ để BOT/hồ sơ hiển thị đúng ca đã chọn.
        if (String(emp.default_shift_code || '').toUpperCase() !== code) {
          try {
            await this.repo.updateEmployee(
              data.employeeId,
              { default_shift_code: code as any },
              emp.version
            );
          } catch {
            // Version lệch do có người sửa hồ sơ cùng lúc: đọc lại rồi thử 1 lần.
            const fresh: any = await this.repo.getEmployeeById(data.employeeId).catch(() => null);
            if (fresh) {
              await this.repo
                .updateEmployee(data.employeeId, { default_shift_code: code as any }, fresh.version)
                .catch(() => null);
            }
          }
        }

        const res = await this.materializeSaleFixedShiftWindow({
          employeeId: data.employeeId,
          branchId,
          code,
          from: today,
          to,
          cancelWrongAuto: true,
        });

        await this.repo.recordAuditLog({
          log_id: `LOG_${Date.now()}_${Math.floor(Math.random() * 10000)}`,
          actor_id: data.actorId,
          actor_role: 'HR',
          action: 'SALE_FIXED_SHIFT_APPLIED',
          target_entity: 'PHAN_CONG_CA',
          target_id: data.employeeId,
          details: `Ca cố định ${code} cho ${emp.full_name || data.employeeId}: tạo ${res.created}, giữ ${res.kept}, bỏ qua ${res.skippedLeave} ngày nghỉ phép, hủy ${res.cancelled} ca (${today} → ${to}).`,
        } as any).catch(() => null);

        return {
          employeeId: data.employeeId,
          shiftCode: code,
          fromDate: today,
          toDate: to,
          created: res.created,
          kept: res.kept,
          skippedLeave: res.skippedLeave,
          cancelled: res.cancelled,
          warnings: res.warnings,
        };
      },
    });
    return (queued as any)?.result ?? (queued as any);
  }

  /**
   * Ngừng ca cố định cả năm của 1 NV: xóa rule + hủy các ca máy tạo từ hôm nay
   * (giữ ca HR xếp tay và ca đã điểm danh). Dùng khi HR muốn dừng giữa chừng.
   */
  async stopSaleFixedShift(employeeId: string, actorId: string): Promise<{ employeeId: string; cancelled: number; hadRule: boolean }> {
    const emp: any = await this.repo.getEmployeeById(employeeId).catch(() => null);
    if (!emp) throw new Error('EMPLOYEE_NOT_FOUND: Không tìm thấy nhân viên!');
    const rules = await this.readSaleFixedShiftRules();
    const hadRule = !!rules[employeeId];
    delete rules[employeeId];
    await this.writeSaleFixedShiftRules(rules);
    const today = vnTodayIso();
    const cancelled = await this.cancelSaleFixedShiftFuture(employeeId, today, fixedShiftHorizon(today));
    await this.repo.recordAuditLog({
      log_id: `LOG_${Date.now()}_${Math.floor(Math.random() * 10000)}`,
      actor_id: actorId,
      actor_role: 'HR',
      action: 'SALE_FIXED_SHIFT_STOPPED',
      target_entity: 'PHAN_CONG_CA',
      target_id: employeeId,
      details: `Ngừng ca cố định của ${emp.full_name || employeeId}: hủy ${cancelled} ca máy tạo từ ${today}.`,
    } as any).catch(() => null);
    return { employeeId, cancelled, hadRule };
  }

  /**
   * Tick nền: duy trì lịch ca cố định của Sale.
   * - Nối thêm các ngày còn thiếu từ mốc đã tạo tới 31/12 năm sau.
   * - NV chuyển khối / nghỉ việc: dừng rule + hủy các ca máy tạo từ hôm nay.
   * Chạy 1 lần/ngày; idempotent nên chạy lại không sinh ca trùng.
   */
  async ensureSaleFixedShifts(actorId = 'SYSTEM'): Promise<{
    employees: number;
    created: number;
    cancelled: number;
    errors: string[];
  }> {
    const out = { employees: 0, created: 0, cancelled: 0, errors: [] as string[] };
    const rules = await this.readSaleFixedShiftRules();
    const ids = Object.keys(rules);
    if (ids.length === 0) return out;
    let rulesChanged = false;
    for (const empId of ids) {
      try {
        const emp: any = await this.repo.getEmployeeById(empId).catch(() => null);
        const terminated = !emp || String(emp?.employment_status || '').toUpperCase() === 'TERMINATED';
        const movedGroup = !!emp && !isSaleGroup(emp.group);
        if (terminated || movedGroup) {
          if (emp) {
            const today = vnTodayIso();
            out.cancelled += await this.cancelSaleFixedShiftFuture(empId, today, fixedShiftHorizon(today));
          }
          delete rules[empId];
          rulesChanged = true;
          continue;
        }
        const code = String(rules[empId]?.shift_code || '').trim().toUpperCase();
        const saleCodes = (shiftCodesForGroup('SALE') as string[]).map(c => String(c).toUpperCase());
        if (!saleCodes.includes(code)) {
          delete rules[empId];
          rulesChanged = true;
          continue;
        }
        const branchId = String(emp.default_branch_id || emp.branch_id || '').trim();
        if (!branchId) {
          out.errors.push(`${emp.full_name || empId}: thiếu chi nhánh`);
          continue;
        }
        const today = vnTodayIso();
        const horizon = fixedShiftHorizon(today);
        const through = String(rules[empId]?.through || '').slice(0, 10);
        const from = through && through >= today ? addDaysIso(through, 1) : today;
        if (from > horizon) continue;
        const res = await this.materializeSaleFixedShiftWindow({
          employeeId: empId,
          branchId,
          code,
          from,
          to: horizon,
          cancelWrongAuto: false,
        });
        out.employees += 1;
        out.created += res.created;
        out.cancelled += res.cancelled;
        if (res.warnings.length) out.errors.push(...res.warnings.slice(0, 3));
        if (String(rules[empId]?.through || '') !== horizon) {
          rules[empId].through = horizon;
          rulesChanged = true;
        }
      } catch (e: any) {
        out.errors.push(`${empId}: ${String(e?.message || e)}`);
      }
    }
    if (rulesChanged) await this.writeSaleFixedShiftRules(rules).catch(() => null);
    if ((out.created > 0 || out.cancelled > 0) && this.io) {
      try {
        this.io.emit('data:updated', {
          entity: 'schedules',
          data: { action: 'sale-fixed-shift-ensure', created: out.created, cancelled: out.cancelled },
          timestamp: new Date().toISOString(),
        });
      } catch { /* non-fatal */ }
    }
    return out;
  }

  private async readSaleFixedShiftRules(): Promise<Record<string, any>> {
    const settings: any = await this.repo.getSystemSettings().catch(() => ({}));
    const raw = settings?.sale_fixed_shift_rules;
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : {};
  }

  private async writeSaleFixedShiftRules(rules: Record<string, any>): Promise<void> {
    await this.repo.updateSystemSettings({ sale_fixed_shift_rules: rules } as any);
  }

  /** Hủy ca máy tạo (SHIFT_FIXED_*) từ hôm nay — dùng khi NV nghỉ việc/đổi khối. */
  private async cancelSaleFixedShiftFuture(employeeId: string, from: string, to: string): Promise<number> {
    const today = vnTodayIso();
    const start = from >= today ? from : today;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || start > to) return 0;
    const rows = (await this.repo.getShiftsForEmployee(employeeId, start, to).catch(() => [])) as any[];
    const targets = (rows || []).filter(
      (s: any) =>
        isFixedShiftId(s?.assignment_id) &&
        String(s?.status || '').toUpperCase() !== 'CANCELLED' &&
        String(s?.date || '').slice(0, 10) >= today
    );
    if (targets.length === 0) return 0;
    // Một lượt đọc điểm danh của NV (tránh O(N) theo từng ca).
    const events = (await this.repo.getAttendanceEvents(employeeId, '*').catch(() => [])) as any[];
    const locked = new Set<string>((events || []).map(e => String(e?.assignment_id || '')));
    const ids = targets
      .map((s: any) => String(s?.assignment_id || ''))
      .filter((id: string) => id && !locked.has(id));
    if (ids.length === 0) return 0;
    // Hủy 1 lượt (1 lần đẩy Sheet) thay vì 300–700 lượt ghi từng ca.
    const bulk = (this.repo as any).cancelShiftAssignmentsBulk;
    if (typeof bulk === 'function') {
      try {
        return Number(await bulk.call(this.repo, ids)) || 0;
      } catch { /* rơi xuống vòng lặp từng ca */ }
    }
    let n = 0;
    for (const id of ids) {
      try {
        await this.repo.updateShiftAssignment(id, { status: 'CANCELLED' });
        n += 1;
      } catch { /* best-effort */ }
    }
    return n;
  }

  /**
   * Tạo ca còn thiếu trong khoảng [from, to]:
   * - Giữ nguyên ca đã có (kể cả ca HR xếp tay) — không tạo 2 ca/ngày.
   * - Bỏ qua ngày nghỉ phép đã duyệt (và OFF tuần đã ghi nhận).
   * - cancelWrongAuto=true: hủy ca máy tạo sai mã / rơi vào ngày nghỉ (chưa điểm danh).
   */
  private async materializeSaleFixedShiftWindow(args: {
    employeeId: string;
    branchId: string;
    code: string;
    from: string;
    to: string;
    cancelWrongAuto: boolean;
  }): Promise<{ created: number; kept: number; skippedLeave: number; cancelled: number; warnings: string[] }> {
    const { employeeId, branchId, code, from, to } = args;
    const today = vnTodayIso();
    const warnings: string[] = [];
    const template = resolveShiftTemplate(code as ShiftCode, 'SALE');
    if (!template) throw new Error(`SALE_FIXED_SHIFT_INVALID: Không tìm thấy khung giờ cho ca ${code}!`);

    const existing = (await this.repo.getShiftsForEmployee(employeeId, from, to).catch(() => [])) as any[];
    const liveByDate = new Map<string, any[]>();
    for (const s of existing || []) {
      if (String(s?.status || '').toUpperCase() === 'CANCELLED') continue;
      const d = String(s?.date || '').slice(0, 10);
      if (!d || d < from || d > to) continue;
      if (!liveByDate.has(d)) liveByDate.set(d, []);
      liveByDate.get(d)!.push(s);
    }

    // Ngày nghỉ phép đã duyệt → không xếp ca. Đơn ĐỘT XUẤT còn PENDING vẫn
    // giữ ca (khi duyệt, luồng duyệt tự hủy ca ngày đó).
    const leaveDates = new Set<string>();
    const leaves = (await this.repo.listLeaveRequests(undefined, employeeId).catch(() => [])) as any[];
    for (const l of leaves || []) {
      const d = String(l?.requested_date || '').slice(0, 10);
      if (!d || d < from || d > to) continue;
      const st = String(l?.status || '').toUpperCase();
      if (st === 'REJECTED' || st === 'CANCELLED') continue;
      const type = String(l?.leave_type || '').toUpperCase();
      if (type === 'DOT_XUAT' && st !== 'APPROVED') continue;
      leaveDates.add(d);
    }

    let cancelled = 0;
    if (args.cancelWrongAuto) {
      const targets: any[] = [];
      for (const [date, list] of liveByDate.entries()) {
        for (const s of list) {
          const id = String(s?.assignment_id || '');
          if (!isFixedShiftId(id)) continue;
          const wrongCode = String(s?.shift_code || '').toUpperCase() !== code;
          const onLeave = leaveDates.has(date);
          if (!wrongCode && !onLeave) continue;
          if (date < today) continue; // không sửa quá khứ
          targets.push(s);
        }
      }
      if (targets.length > 0) {
        const events = (await this.repo.getAttendanceEvents(employeeId, '*').catch(() => [])) as any[];
        const locked = new Set<string>((events || []).map(e => String(e?.assignment_id || '')));
        const removable: any[] = [];
        for (const s of targets) {
          const id = String(s?.assignment_id || '');
          const date = String(s?.date || '').slice(0, 10);
          if (!id) continue;
          if (locked.has(id)) {
            warnings.push(`${date} ${String(s?.shift_code || '')}: ca đã có điểm danh — giữ nguyên để bảo toàn công/lương.`);
            continue;
          }
          removable.push(s);
        }
        if (removable.length > 0) {
          const ids = removable.map((s: any) => String(s?.assignment_id || ''));
          let cancelledNow = 0;
          let bulkOk = false;
          // Hủy 1 lượt (1 lần đẩy Sheet) — đổi ca cả năm không được gọi 300–700 lượt.
          const bulk = (this.repo as any).cancelShiftAssignmentsBulk;
          if (typeof bulk === 'function') {
            try {
              cancelledNow = Number(await bulk.call(this.repo, ids)) || 0;
              bulkOk = true;
            } catch (e: any) {
              warnings.push(`Hủy ca cũ hàng loạt: ${String(e?.message || e)}`);
            }
          }
          if (!bulkOk) {
            for (const s of removable) {
              try {
                await this.repo.updateShiftAssignment(String(s?.assignment_id), { status: 'CANCELLED' });
                cancelledNow += 1;
              } catch (e: any) {
                warnings.push(`${String(s?.date || '').slice(0, 10)}: không hủy được ca ${String(s?.assignment_id || '')} (${String(e?.message || e)})`);
              }
            }
          }
          cancelled += cancelledNow;
          for (const s of removable) {
            const id = String(s?.assignment_id || '');
            const date = String(s?.date || '').slice(0, 10);
            const rest = (liveByDate.get(date) || []).filter(x => String(x?.assignment_id || '') !== id);
            if (rest.length) liveByDate.set(date, rest);
            else liveByDate.delete(date);
          }
        }
      }
    }

    const sh = String(template.start_hour).padStart(2, '0');
    const mm = String(template.start_minute || 0).padStart(2, '0');
    const eh = String(template.end_hour).padStart(2, '0');
    const em = String(template.end_minute || 0).padStart(2, '0');
    const toCreate: any[] = [];
    let kept = 0;
    let skippedLeave = 0;
    let seq = 0;
    for (let d = from; d <= to; d = addDaysIso(d, 1)) {
      if (leaveDates.has(d)) {
        skippedLeave += 1;
        continue;
      }
      if (liveByDate.has(d)) {
        kept += 1;
        continue;
      }
      toCreate.push({
        assignment_id: fixedShiftIdOf(employeeId, d, code, seq++),
        employee_id: employeeId,
        branch_id: branchId,
        shift_code: code,
        date: d,
        start_at: `${d}T${sh}:${mm}:00+07:00`,
        end_at: `${d}T${eh}:${em}:00+07:00`,
        status: 'PUBLISHED',
        schedule_version: 1,
      });
      liveByDate.set(d, [toCreate[toCreate.length - 1]]);
    }

    let created = 0;
    if (toCreate.length > 0) {
      try {
        const bulk = (this.repo as any).createShiftAssignmentsBulk;
        if (typeof bulk === 'function') {
          const rows = await bulk.call(this.repo, toCreate);
          created = Array.isArray(rows) ? rows.length : toCreate.length;
        } else {
          for (const row of toCreate) {
            await this.repo.createShiftAssignment(row);
            created += 1;
          }
        }
      } catch (e: any) {
        warnings.push(`Tạo ca cố định: ${String(e?.message || e)}`);
      }
    }

    return { created, kept, skippedLeave, cancelled, warnings };
  }

  /**
   * Tự động tạo lịch làm việc cho nhân viên Văn Phòng khi HR tạo tài khoản.
   * Lịch cố định theo giờ hành chính: T2–T6 08:00–17:00, T7 08:00–12:00, CN nghỉ.
   * Tất cả ca đánh PUBLISHED (không cần HR publish như khối cửa hàng).
   */
  async createOfficeShiftsForEmployee(data: {
    employeeId: string;
    branchId: string;
    actorId: string;
    fromDate: string;
    toDate: string;
  }) {
    return singleWriterQueue.enqueue({
      entityType: 'OFFICE_SCHEDULE',
      entityId: data.employeeId,
      actorId: data.actorId,
      execute: async () => {
        const from = String(data.fromDate || '').slice(0, 10);
        const to = String(data.toDate || '').slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) {
          throw new Error('Ngày fromDate/toDate phải dạng YYYY-MM-DD!');
        }
        const startD = new Date(`${from}T00:00:00Z`);
        const endD = new Date(`${to}T00:00:00Z`);
        const created: string[] = [];
        for (let t = startD.getTime(), guard = 0; t <= endD.getTime() && guard < 400; t += 86_400_000, guard++) {
          const date = new Date(t).toISOString().slice(0, 10);
          const rule = officeDayRuleOfIso(date);
          if (!rule?.work) continue; // Chủ nhật nghỉ
          const shiftCode = 'CA_1' as ShiftCode; // mã đại diện cho ca văn phòng (không dùng tính lương ca)
          const startAt = `${date}T${String(rule.startHour).padStart(2, '0')}:${String(rule.startMinute).padStart(2, '0')}:00+07:00`;
          const endAt = `${date}T${String(rule.endHour).padStart(2, '0')}:${String(rule.endMinute).padStart(2, '0')}:00+07:00`;
          const assignmentId = `SHIFT_OFFICE_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
          // Kiểm tra trùng ca cùng ngày + chi nhánh
          const sameDay = await this.repo.getShiftsForEmployee(data.employeeId, date, date).catch(() => []);
          const dup = (sameDay || []).find(
            (s: any) =>
              String((s as any)?.status || '') !== 'CANCELLED' &&
              String((s as any)?.date || '').slice(0, 10) === date &&
              canonicalBranch((s as any)?.branch_id) === canonicalBranch(data.branchId)
          );
          if (dup) continue;
          await this.repo.createShiftAssignment({
            assignment_id: assignmentId,
            employee_id: data.employeeId,
            branch_id: data.branchId,
            shift_code: shiftCode,
            date,
            start_at: startAt,
            end_at: endAt,
            status: 'PUBLISHED',
            schedule_version: 1,
          });
          created.push(date);
        }
        // Broadcast sang cổng NV Văn Phòng để tải lại lịch làm việc ngay.
        if (this.io && created.length > 0) {
          this.io.to(`user:${data.employeeId}`).emit('data:updated', {
            entity: 'schedules',
            data: { action: 'create-office-shifts', employeeId: data.employeeId, branchId: data.branchId, count: created.length },
            timestamp: new Date().toISOString(),
          });
          this.io.to(`user:${data.employeeId}`).emit('system:notification', {
            type: 'SYSTEM',
            origin: 'ADMIN',
            title: '📅 Lịch làm việc văn phòng đã sẵn sàng',
            message: `Hệ thống đã tự động xếp lịch ${created.length} ngày cho bạn (T2–T6 08:00–17:00, T7 08:00–12:00, CN nghỉ).`,
            timestamp: new Date().toISOString(),
          });
        }
        return { created, count: created.length };
      },
    });
  }

  async publishWeekSchedule(branchId: string, weekStartDate: string, actorId: string) {
    return singleWriterQueue.enqueue({
      entityType: 'LICH_LAM_VIEC',
      entityId: `${branchId}_${weekStartDate}`,
      actorId,
      execute: async () => {
        // Lấy '*' rồi lọc canonical (CN1..CN4 ↔ CN130/261/120/111): adapter lọc
        // strict (===) nên truyền branchId trực tiếp sẽ sót ca lưu mã CN cũ
        // (ca đó mãi DRAFT, NV không thấy lịch publish + không đổi ca được).
        const shiftsRaw = await this.repo.getShiftsForWeek('*', weekStartDate);
        const inBranch = (b?: string) =>
          !branchId || branchId === '*' || canonicalBranch(b) === canonicalBranch(branchId);
        const shifts = (shiftsRaw || []).filter((s: any) => inBranch((s as any).branch_id));
        // Phạm vi tuần được publish (Mon + 6): getShiftsForWeek trả từ weekStart
        // trở đi (không chặn trên) nên phải kẹp lại khi tính NV liên quan.
        const weekStart = String(weekStartDate || '').slice(0, 10);
        const weekEndD = new Date(`${weekStart}T00:00:00Z`);
        weekEndD.setUTCDate(weekEndD.getUTCDate() + 6);
        const weekEnd = weekEndD.toISOString().slice(0, 10);
        // NV có ca trong tuần này (chưa hủy): để route gửi thông báo inbox
        // "lịch tuần sau đã phát hành" tới đúng người (cổng NV tự mở lịch tuần đó).
        const inWeekEmpIds = new Set<string>();
        for (const s of shifts || []) {
          const d = String((s as any).date || '').slice(0, 10);
          if (String((s as any).status || '').trim().toUpperCase() === 'CANCELLED') continue;
          if (!d || d < weekStart || d > weekEnd) continue;
          if ((s as any).employee_id) inWeekEmpIds.add(String((s as any).employee_id));
        }
        // Ca DRAFT của NV bị khóa: giữ nguyên (không publish) — Lịch ẩn NV này.
        const lockedIds = new Set<string>();
        try {
          const accs = await this.repo.listAccounts().catch(() => []);
          for (const a of accs || []) {
            if ((a as any)?.account_status === 'LOCKED' && (a as any)?.employee_id) {
              lockedIds.add(String((a as any).employee_id));
            }
          }
        } catch { /* bỏ qua */ }
        // Ưu tiên OFF: ngày NV đã đăng ký OFF (đã duyệt, hoặc HANG_TUAN đang chờ)
        // thì ca nháp trùng ngày đó KHÔNG được publish — giữ nguyên OFF của NV.
        // Trước đây publish còn tự HỦY OFF để biến thành ca làm việc, vừa sai
        // nghiệp vụ vừa tốn 1 lượt đọc + ghi đơn nghỉ cho MỖI ca (rất chậm).
        const offKeys = new Set<string>();
        try {
          const leaves = await this.repo.listLeaveRequests().catch(() => []);
          for (const l of leaves || []) {
            const st = String((l as any)?.status || '').trim().toUpperCase();
            const isWeekly = String((l as any)?.leave_type || '').trim().toUpperCase() === 'HANG_TUAN';
            if (st !== 'APPROVED' && !(st === 'PENDING' && isWeekly)) continue;
            const d = normSheetDate((l as any)?.requested_date) || String((l as any)?.requested_date || '').slice(0, 10);
            if (!d) continue;
            offKeys.add(`${String((l as any)?.employee_id || '').trim()}|${d}`);
          }
        } catch { /* không đọc được OFF: vẫn publish bình thường */ }

        const toPublish: ShiftAssignment[] = [];
        const skippedOff: Array<{ assignment_id: string; employee_id: string; date: string; shift_code: string }> = [];
        const skippedDuplicates: Array<{ assignment_id: string; employee_id: string; date: string; shift_code: string; kept_assignment_id: string }> = [];

        // Chống "trùng ngày" do BOT: ca nháp MÁY TẠO (SHIFT_AUTO_) mà NV đã có
        // ca live khác cùng ngày (HR xếp tay / ca đã publish / lượt BOT chạy
        // song song) thì KHÔNG publish — hủy ca máy tạo dư, giữ ca còn lại.
        // Ca HR xếp tay (không phải SHIFT_AUTO_) không bị đụng vào.
        const autoDupIds = new Set<string>();
        const autoDupKept = new Map<string, string>();
        {
          const liveByEmpDay = new Map<string, any[]>();
          for (const s of shiftsRaw || []) {
            const st = String((s as any)?.status || '').trim().toUpperCase();
            if (st === 'CANCELLED') continue;
            const emp = String((s as any)?.employee_id || '').trim();
            const d = normSheetDate((s as any)?.date) || String((s as any)?.date || '').slice(0, 10);
            if (!emp || !d || d < weekStart || d > weekEnd) continue;
            const k = `${emp}|${d}`;
            if (!liveByEmpDay.has(k)) liveByEmpDay.set(k, []);
            liveByEmpDay.get(k)!.push(s);
          }
          for (const [, list] of liveByEmpDay) {
            if (list.length < 2) continue;
            const rank = (s: any) => ({
              auto: String((s as any)?.assignment_id || '').startsWith('SHIFT_AUTO_') ? 1 : 0,
              draft: String((s as any)?.status || '').trim().toUpperCase() === 'DRAFT' ? 1 : 0,
            });
            const ranked = [...list].sort((a: any, b: any) => {
              const ra = rank(a), rb = rank(b);
              if (ra.auto !== rb.auto) return ra.auto - rb.auto; // ưu tiên ca HR xếp tay
              if (ra.draft !== rb.draft) return ra.draft - rb.draft; // rồi ca đã publish
              return String(a?.assignment_id || '').localeCompare(String(b?.assignment_id || ''));
            });
            const keepId = String((ranked[0] as any)?.assignment_id || '');
            for (const s of ranked.slice(1)) {
              const id = String((s as any)?.assignment_id || '');
              if (!id || !id.startsWith('SHIFT_AUTO_')) continue;
              if (String((s as any)?.status || '').trim().toUpperCase() !== 'DRAFT') continue;
              if (!inBranch((s as any)?.branch_id)) continue;
              autoDupIds.add(id);
              autoDupKept.set(id, keepId);
            }
          }
        }

        for (const shift of shifts) {
          const shiftStatus = String((shift as any).status || '').trim().toUpperCase();
          if (shiftStatus !== 'DRAFT') continue;
          const empId = String((shift as any).employee_id || '');
          if (lockedIds.has(empId)) continue;
          const day = normSheetDate((shift as any).date) || String((shift as any).date || '').slice(0, 10);
          if (day && offKeys.has(`${empId.trim()}|${day}`)) {
            skippedOff.push({
              assignment_id: String((shift as any).assignment_id || ''),
              employee_id: empId,
              date: day,
              shift_code: String((shift as any).shift_code || ''),
            });
            continue;
          }
          const aid = String((shift as any).assignment_id || '');
          if (autoDupIds.has(aid)) {
            skippedDuplicates.push({
              assignment_id: aid,
              employee_id: empId,
              date: day,
              shift_code: String((shift as any).shift_code || ''),
              kept_assignment_id: autoDupKept.get(aid) || '',
            });
            continue;
          }
          toPublish.push(shift);
        }

        // Duyệt hàng loạt trong MỘT lượt ghi. Trước đây mỗi ca gọi
        // updateShiftAssignment (adapter đẩy nguyên tab PHAN_CONG_CA lên Sheets,
        // chờ tới 15s/lần) + hủy OFF riêng từng ca → publish hàng chục ca mất
        // vài phút. Bulk: 1 lượt bộ nhớ + 1 lượt push Sheet.
        let count = 0;
        // Adapter có bulk tự đẩy Sheet ĐỒNG BỘ trong lượt bulk (google-sheets)
        // và tự snapshot (postgres) — route không cần push lần 2 (mỗi lần là
        // 1 write cả tab, lấp quota + chậm).
        const bulkPublish = (this.repo as any).publishShiftAssignments;
        const bulkSheetPush = typeof bulkPublish === 'function';
        const ids = toPublish.map((s) => String((s as any).assignment_id || '')).filter(Boolean);
        if (ids.length > 0) {
          if (bulkSheetPush) {
            count = Number(await bulkPublish.call(this.repo, ids)) || 0;
          } else {
            for (const shift of toPublish) {
              try {
                await this.repo.updateShiftAssignment(shift.assignment_id, {
                  status: 'PUBLISHED',
                  schedule_version: Number((shift as any).schedule_version || 1) + 1,
                });
                count += 1;
              } catch { /* ca lỗi: các ca khác vẫn publish */ }
            }
          }
        }

        // Ca nháp trùng ngày OFF đã đăng ký là dữ liệu cũ (OFF được ưu tiên),
        // hoặc ca BOT dư cùng ngày với ca khác → hủy luôn để cổng NV không hiện
        // ca nháp/rác chen vào lịch.
        const cancelledOffIds = [
          ...skippedOff.map((x) => x.assignment_id),
          ...skippedDuplicates.map((x) => x.assignment_id),
        ].filter(Boolean);
        if (cancelledOffIds.length > 0) {
          const cancelBulk = (this.repo as any).cancelShiftAssignmentsBulk;
          if (typeof cancelBulk === 'function') {
            await cancelBulk.call(this.repo, cancelledOffIds).catch(() => 0);
          } else {
            for (const id of cancelledOffIds) {
              await this.repo.updateShiftAssignment(id, { status: 'CANCELLED' }).catch(() => null);
            }
          }
        }

        // Notify branch room
        if (this.io) {
          this.io.to(`branch:${branchId}`).emit('schedule.published', {
            branchId,
            weekStartDate,
            publishedAt: new Date().toISOString(),
          });
        }

        return {
          branchId,
          weekStartDate,
          count,
          status: 'PUBLISHED',
          employeeIds: [...inWeekEmpIds].sort(),
          /** Ca nháp bị hủy vì trùng ngày OFF đã đăng ký (OFF được ưu tiên). */
          skippedOff,
          /** Ca BOT tạo dư cùng ngày với ca khác (đã hủy, không publish). */
          skippedDuplicates,
          bulkSheetPush,
        };
      },
    });
  }

  // --- Leaves ---
  /** Ngày của ca đã chuẩn hóa (Sheet có thể lưu ISO datetime/serial/D-M-Y). */
  private shiftDayOf(s: any): string {
    return normSheetDate(String((s as any)?.date ?? '')) || String((s as any)?.date || '').slice(0, 10);
  }

  /**
   * Tuần (Mon–Sun, chuẩn hóa chi nhánh) đã được HR phát hành chưa?
   * Đã phát hành = có ít nhất 1 ca PUBLISHED chưa hủy trong tuần đó.
   * Dùng để quyết định ca tạo mới phải vào thẳng PUBLISHED (không để DRAFT
   * lọt vào tuần NV đã thấy lịch — sẽ bị Điểm danh báo "chưa phát hành").
   */
  async isWeekPublished(branchId: string, date: string): Promise<boolean> {
    const day = normSheetDate(String(date || '')) || String(date || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
    const wk = weekRangeOf(day);
    const rows = await this.repo.getShiftsForWeek('*', wk.mon).catch(() => []);
    const wantBranch = String(branchId || '').trim();
    return (rows || []).some((s: any) => {
      const d = this.shiftDayOf(s);
      if (!d || d < wk.mon || d > wk.sun) return false;
      if (String((s as any)?.status || '').trim().toUpperCase() !== 'PUBLISHED') return false;
      if (wantBranch && wantBranch !== '*' && canonicalBranch((s as any)?.branch_id) !== canonicalBranch(wantBranch)) return false;
      return true;
    });
  }

  /**
   * Tự chữa ca DRAFT lọt vào tuần ĐÃ phát hành.
   *
   * Quy ước nghiệp vụ: HR publish là publish CẢ TUẦN của chi nhánh. Vì vậy nếu
   * trong tuần đó đã có ≥1 ca PUBLISHED thì mọi ca DRAFT còn lại (tạo tay sau
   * publish, nhập Excel muộn, BOT chạy lại, dữ liệu cũ lưu mã CN khác...) đều
   * phải là PUBLISHED. Nếu không, nhân viên rơi vào trạng thái vô lý:
   *   - Lịch tuần hiện ca làm việc;
   *   - Điểm danh báo "CA CHƯA PHÁT HÀNH / không có ca";
   *   - Dữ liệu công gắn "⏳ Chờ duyệt (chưa tính công)";
   *   - (Đổi ca vẫn được vì cổng NV hiển thị và cho đổi mọi ca chưa hủy.)
   *
   * Bỏ qua tài khoản LOCKED (HR khóa NV thì ca vẫn nháp) và ca CANCELLED.
   * Chạy trong 1 lần push Sheet duy nhất (publishShiftAssignments) khi có thay đổi.
   */
  async healDraftsInPublishedWeeks(opts: {
    branchId?: string;
    weekStart?: string;
    actorId?: string;
  } = {}): Promise<{ operationId: string; result: { healed: number; weeks: string[] } }> {
    return singleWriterQueue.enqueue({
      entityType: 'PHAN_CONG_CA',
      entityId: `HEAL_DRAFT_${String(opts.weekStart || 'ALL').slice(0, 10)}_${Date.now()}`,
      actorId: opts.actorId || 'SYSTEM',
      execute: () => this.healDraftsInPublishedWeeksNow(opts),
    });
  }

  /**
   * Phần thực thi của {@link healDraftsInPublishedWeeks}, KHÔNG enqueue.
   * Chỉ gọi trực tiếp khi đang ở TRONG một task single-writer khác (publish,
   * tạo ca, nhập Excel) để tránh tự khóa hàng đợi (nested enqueue = deadlock).
   */
  async healDraftsInPublishedWeeksNow(opts: {
    branchId?: string;
    weekStart?: string;
    actorId?: string;
  } = {}): Promise<{ healed: number; weeks: string[] }> {
    const weekStart = normSheetDate(String(opts.weekStart || '')) || String(opts.weekStart || '').slice(0, 10);
    const weekLimit = weekStart ? weekRangeOf(weekStart) : null;
    const rows = await this.repo
      .getShiftsForWeek('*', weekLimit ? weekLimit.mon : '2000-01-01')
      .catch(() => []);
    const wantBranch = String(opts.branchId || '').trim();
    const branchOk = (b: any) =>
      !wantBranch || wantBranch === '*' || canonicalBranch(b) === canonicalBranch(wantBranch);

    type Group = { published: boolean; drafts: Array<{ id: string; employeeId: string; date: string }>; week: string };
    const groups = new Map<string, Group>();
    for (const s of rows || []) {
      const st = String((s as any)?.status || '').trim().toUpperCase();
      if (st === 'CANCELLED') continue;
      if (!branchOk((s as any)?.branch_id)) continue;
      const day = this.shiftDayOf(s);
      if (!day) continue;
      if (weekLimit && (day < weekLimit.mon || day > weekLimit.sun)) continue;
      const wk = weekRangeOf(day);
      const key = `${canonicalBranch((s as any)?.branch_id)}|${wk.mon}`;
      let g = groups.get(key);
      if (!g) {
        g = { published: false, drafts: [], week: wk.mon };
        groups.set(key, g);
      }
      if (st === 'PUBLISHED') {
        g.published = true;
      } else if (st === 'DRAFT' && (s as any)?.assignment_id) {
        g.drafts.push({
          id: String((s as any).assignment_id),
          employeeId: String((s as any)?.employee_id || '').trim(),
          date: day,
        });
      }
    }

    const locked = new Set<string>();
    try {
      const accs = await this.repo.listAccounts().catch(() => []);
      for (const a of accs || []) {
        if ((a as any)?.account_status === 'LOCKED' && (a as any)?.employee_id) {
          locked.add(String((a as any).employee_id).trim());
        }
      }
    } catch { /* không đọc được tài khoản: vẫn heal, chỉ bỏ qua bước khóa */ }

    // Ưu tiên OFF: ca nháp trùng ngày NV đã đăng ký OFF (đã duyệt hoặc
    // HANG_TUAN đang chờ) thì GIỮ NGUYÊN DRAFT — không tự chốt PUBLISHED
    // (nếu không, lượt self-heal sẽ biến ngày OFF thành ca làm việc).
    const offKeys = new Set<string>();
    try {
      const leaves = await this.repo.listLeaveRequests().catch(() => []);
      for (const l of leaves || []) {
        const st = String((l as any)?.status || '').trim().toUpperCase();
        const isWeekly = String((l as any)?.leave_type || '').trim().toUpperCase() === 'HANG_TUAN';
        if (st !== 'APPROVED' && !(st === 'PENDING' && isWeekly)) continue;
        const d = normSheetDate((l as any)?.requested_date) || String((l as any)?.requested_date || '').slice(0, 10);
        if (!d) continue;
        offKeys.add(`${String((l as any)?.employee_id || '').trim()}|${d}`);
      }
    } catch { /* không đọc được OFF: vẫn heal như cũ */ }

    const toPublish: Array<{ id: string; employeeId: string; date: string }> = [];
    const weeks = new Set<string>();
    for (const g of groups.values()) {
      if (!g.published || g.drafts.length === 0) continue;
      for (const d of g.drafts) {
        if (d.employeeId && locked.has(d.employeeId)) continue;
        if (d.employeeId && d.date && offKeys.has(`${d.employeeId}|${d.date}`)) continue;
        toPublish.push(d);
        weeks.add(g.week);
      }
    }
    if (toPublish.length === 0) return { healed: 0, weeks: [] };

    const ids = toPublish.map(d => d.id);
    let healed = 0;
    const bulk = (this.repo as any).publishShiftAssignments;
    if (typeof bulk === 'function') {
      healed = Number(await bulk.call(this.repo, ids)) || 0;
    } else {
      for (const id of ids) {
        const cur: any = await this.repo.getShiftById(id).catch(() => null);
        if (!cur) continue;
        if (String(cur?.status || '').trim().toUpperCase() === 'PUBLISHED') continue;
        await this.repo.updateShiftAssignment(id, {
          status: 'PUBLISHED',
          schedule_version: Number(cur?.schedule_version || 1) + 1,
        });
        healed++;
      }
    }

    if (healed > 0) {
      if (this.io) {
        this.io.emit('data:updated', {
          entity: 'schedules',
          data: { action: 'heal-draft-in-published-week', healed, weeks: [...weeks].sort() },
          timestamp: new Date().toISOString(),
        });
        this.io.emit('data:updated', {
          entity: 'attendance',
          data: { action: 'heal-draft-in-published-week', healed },
          timestamp: new Date().toISOString(),
        });
      }
      console.log(`[schedule-heal] Đã chốt PUBLISHED ${healed} ca nháp lọt vào tuần đã phát hành (${[...weeks].sort().join(', ')}).`);
    }
    return { healed, weeks: [...weeks].sort() };
  }

  /** Ca làm của NV vào 1 ngày: ca đã xếp lịch (ưu tiên) rớt về ca cố định. */
  private async shiftsOfDay(employeeId: string, date: string, fallbackShift?: string): Promise<string[]> {
    try {
      const ss = await this.repo.getShiftsForEmployee(employeeId, date, date).catch(() => []);
      const codes = [...new Set((ss || [])
        .map((s: any) => String(s?.shift_code || '').toUpperCase())
        .filter((c: string) => /^CA_[123]$/.test(c)))];
      if (codes.length > 0) return codes;
    } catch { /* rớt về ca cố định */ }
    const fb = String(fallbackShift || '').toUpperCase();
    return /^CA_[123]$/.test(fb) ? [fb] : [];
  }

  /** Ràng buộc chống trùng OFF cùng ca cùng chi nhánh: 2 NV cùng ca không được OFF
   *  chung 1 ngày (ai đăng ký trước giữ ngày). Trả về người đã giữ ngày để BOT báo
   *  + chặn đăng ký; null khi được phép (kể cả khi không xác định được ca). */
  async findSameShiftOffClash(
    employeeId: string,
    branchId: string,
    date: string
  ): Promise<{ name: string; slot: string; group?: string } | null> {
    const d = normSheetDate(date);
    if (!d) return null;
    const [emps, leaves] = await Promise.all([
      this.repo.listEmployees().catch(() => []),
      this.repo.listLeaveRequests().catch(() => []),
    ]);
    const me = (emps || []).find((e: any) => e.employee_id === employeeId) as any;
    if (!me || (me as any).employment_status === 'TERMINATED') return null;
    // Chuẩn hóa mã CN (Sheets tay có thể ghi CN4 trong khi hồ sơ ghi CN111 —
    // cùng 1 chi nhánh 111 Tôn Dán; so strict sẽ lọt trùng OFF chung ngày).
    const myBranch = canonicalBranch((me as any).default_branch_id || (me as any).branch_id || branchId);
    const myShifts = await this.shiftsOfDay(employeeId, d, (me as any).default_shift_code);
    if (myShifts.length === 0) return null;
    const offEmpIds = new Set<string>();
    for (const l of leaves || []) {
      if ((l as any).leave_type !== 'HANG_TUAN') continue;
      if (!['APPROVED', 'PENDING'].includes((l as any).status)) continue;
      if (normSheetDate((l as any).requested_date) !== d) continue;
      if ((l as any).employee_id === employeeId) continue;
      offEmpIds.add((l as any).employee_id);
    }
    if (offEmpIds.size === 0) return null;
    for (const o of (emps || []) as any[]) {
      if (!offEmpIds.has(o.employee_id)) continue;
      if (o.employment_status === 'TERMINATED') continue;
      if (canonicalBranch(o.default_branch_id || o.branch_id) !== myBranch) continue;
      const oShifts = await this.shiftsOfDay(o.employee_id, d, o.default_shift_code);
      const common = myShifts.find(s => oShifts.includes(s));
      if (common) return { name: String(o.full_name || o.employee_id), slot: common, group: (me as any).group };
    }
    return null;
  }

  /** Câu lỗi chuẩn khi trùng OFF cùng ca (chứa 'đăng ký lại' để UI toast + bắt chọn ngày khác). */
  private sameShiftOffError(date: string, clash: { name: string; slot: string; group?: string }): Error {
    const dd = `${date.slice(8, 10)}/${date.slice(5, 7)}/${date.slice(0, 4)}`;
    const label = shiftLabel(clash.slot, clash.group) || clash.slot;
    return new Error(`⛔ Ngày ${dd} đã có ${clash.name} cùng ${label} đăng ký OFF trước! Vui lòng đăng ký lại ngày khác để không trống ca.`);
  }

  /** Pass mặc định của nút Reset ALL lịch OFF (đổi bằng env WEEKLY_OFF_RESET_PASS). */
  static readonly WEEKLY_OFF_RESET_ALL_DEFAULT_PASS = 'Umbomilk@999';

  /** Reset ALL lịch OFF tuần (HANG_TUAN còn hiệu lực từ hôm nay): hủy toàn bộ để NV
   *  đăng ký lại từ đầu. Xem trước (dryRun) không cần pass; THỰC THI bắt buộc đúng
   *  pass (so ở server, không log pass). Pass mặc định Umbomilk@999. */
  async resetAllWeeklyOff(actorId: string, pass: string, dryRun = true): Promise<{
    dryRun: boolean;
    today: string;
    leaveCount: number;
    employeeCount: number;
    employees: string[];
    cancelledCount: number;
  }> {
    const expected = process.env.WEEKLY_OFF_RESET_PASS || SchedulesService.WEEKLY_OFF_RESET_ALL_DEFAULT_PASS;
    if (!dryRun && String(pass || '') !== String(expected)) {
      throw new Error('RESET_PASS_INVALID: Sai mật khẩu Reset ALL! Liên hệ quản trị để lấy pass.');
    }
    const today = new Date(Date.now() + 7 * 3_600_000).toISOString().split('T')[0];
    const [emps, leaves] = await Promise.all([
      this.repo.listEmployees().catch(() => []),
      this.repo.listLeaveRequests().catch(() => []),
    ]);
    const empById = new Map<string, any>((emps || []).map((e: any) => [e.employee_id, e]));
    const targets = (leaves || []).filter((l: any) => {
      if ((l as any).leave_type !== 'HANG_TUAN') return false;
      if (!['APPROVED', 'PENDING'].includes((l as any).status)) return false;
      return normSheetDate((l as any).requested_date) >= today;
    });
    const empIds = [...new Set(targets.map((l: any) => String((l as any).employee_id)))];
    const employees = empIds.map(id => String(empById.get(id)?.full_name || id)).sort((a, b) => a.localeCompare(b, 'vi'));
    if (dryRun) {
      return { dryRun: true, today, leaveCount: targets.length, employeeCount: empIds.length, employees, cancelledCount: 0 };
    }
    let cancelledCount = 0;
    for (const l of targets) {
      await this.repo.updateLeaveRequest((l as any).request_id, 'CANCELLED', actorId, 'Reset ALL lịch OFF tuần — NV đăng ký lại từ đầu').catch(() => null);
      cancelledCount++;
    }
    await this.repo.recordAuditLog({
      log_id: `LOG_${Date.now()}`,
      actor_id: actorId,
      actor_role: 'HR',
      action: 'WEEKLY_OFF_RESET_ALL',
      target_entity: 'PHIEU_OFF',
      target_id: 'ALL',
      details: `Reset ALL ${cancelledCount} phiếu OFF tuần của ${empIds.length} NV (${employees.slice(0, 20).join(', ')}) — NV đăng ký lại`,
    } as any).catch(() => null);
    return { dryRun: false, today, leaveCount: targets.length, employeeCount: empIds.length, employees, cancelledCount };
  }

  /** Rà soát lịch OFF tuần TRÙNG ca đã đăng ký từ trước (cùng chi nhánh + cùng ca +
   *  cùng ngày, từ hôm nay trở đi). dryRun=true chỉ xem trước; dryRun=false hủy
   *  toàn bộ phiếu trùng (CANCELLED) để NV về trạng thái chưa đăng ký và đăng ký lại.
   *  Trả về chi tiết từng nhóm để HR xác nhận. */
  async resetOverlappingWeeklyOff(actorId: string, dryRun = true): Promise<{
    dryRun: boolean;
    today: string;
    groups: { branch: string; date: string; slot: string; employees: string[]; leaveIds: string[] }[];
    cancelledCount: number;
    overLimit: { employee_id: string; employee: string; week: string; kept: string[]; cancelled: string[]; leaveIds: string[] }[];
    cancelledOverLimitCount: number;
  }> {
    const today = new Date(Date.now() + 7 * 3_600_000).toISOString().split('T')[0];
    const [emps, leaves] = await Promise.all([
      this.repo.listEmployees().catch(() => []),
      this.repo.listLeaveRequests().catch(() => []),
    ]);
    const empById = new Map<string, any>((emps || []).map((e: any) => [e.employee_id, e]));
    // Gom phiếu OFF còn hiệu lực từ hôm nay theo (chi nhánh | ngày | ca).
    const buckets = new Map<string, { branch: string; date: string; slot: string; empIds: string[]; leaveIds: string[] }>();
    for (const l of leaves || []) {
      if ((l as any).leave_type !== 'HANG_TUAN') continue;
      if (!['APPROVED', 'PENDING'].includes((l as any).status)) continue;
      const d = normSheetDate((l as any).requested_date);
      if (!d || d < today) continue;
      const emp = empById.get((l as any).employee_id) as any;
      if (!emp || emp.employment_status === 'TERMINATED') continue;
      const branch = emp.default_branch_id || emp.branch_id || 'CN130';
      const shifts = await this.shiftsOfDay(emp.employee_id, d, emp.default_shift_code);
      for (const slot of shifts) {
        const key = `${branch}|${d}|${slot}`;
        let b = buckets.get(key);
        if (!b) { b = { branch, date: d, slot, empIds: [], leaveIds: [] }; buckets.set(key, b); }
        if (!b.empIds.includes(emp.employee_id)) b.empIds.push(emp.employee_id);
        b.leaveIds.push((l as any).request_id);
      }
    }
    const groups = [...buckets.values()]
      .filter(b => b.empIds.length >= 2)
      .map(b => ({
        ...b,
        employees: b.empIds.map(id => String(empById.get(id)?.full_name || id)),
      }))
      .sort((a, b) => a.date.localeCompare(b.date) || a.branch.localeCompare(b.branch));
    // Kẹp quá giới hạn: mỗi NV mỗi tuần tối đa 2 ngày OFF (trường hợp lọt 3 ngày do
    // phiếu cũ khác CN / bấm gửi 2 lần / dữ liệu cũ). Giữ 2 phiếu MỚI NHẤT (đúng lần
    // đăng ký cuối trên cổng NV), hủy phần thừa.
    const clamp = await this.clampWeeklyOffOverLimit(actorId, dryRun, leaves, empById, today);
    if (dryRun || (groups.length === 0 && clamp.overLimit.length === 0)) {
      return { dryRun: true, today, groups, cancelledCount: 0, overLimit: clamp.overLimit, cancelledOverLimitCount: 0 };
    }
    let cancelledCount = 0;
    const doneIds = new Set<string>(clamp.doneIds);
    for (const g of groups) {
      for (const lid of g.leaveIds) {
        if (doneIds.has(lid)) continue;
        doneIds.add(lid);
        await this.repo.updateLeaveRequest(lid, 'CANCELLED', actorId, 'Reset lịch OFF trùng ca cùng chi nhánh — NV đăng ký lại theo luật chống trống ca').catch(() => null);
        cancelledCount++;
      }
    }
    await this.repo.recordAuditLog({
      log_id: `LOG_${Date.now()}`,
      actor_id: actorId,
      actor_role: 'HR',
      action: 'WEEKLY_OFF_OVERLAP_RESET',
      target_entity: 'PHIEU_OFF',
      target_id: `${groups.length}_groups`,
      details: `Reset ${cancelledCount} phiếu OFF trùng ca (${groups.map(g => `${g.branch} ${g.date} ${g.slot}: ${g.employees.join(', ')}`).join(' | ')}) + kẹp ${clamp.cancelledCount} phiếu quá 2 ngày/tuần (${clamp.overLimit.map(o => `${o.employee} tuần ${o.week}: giữ ${o.kept.join(', ')}, hủy ${o.cancelled.join(', ')}`).join(' | ')})`,
    } as any).catch(() => null);
    return { dryRun: false, today, groups, cancelledCount, overLimit: clamp.overLimit, cancelledOverLimitCount: clamp.cancelledCount };
  }

  /** Đồng bộ phiếu cũ: rà soát ca làm việc (chưa hủy, từ hôm nay) TRÙNG ngày OFF
   *  đã duyệt/chờ duyệt của CÙNG nhân viên. dryRun=true chỉ xem trước;
   *  dryRun=false hủy OFF trùng (ngày OFF thành ca làm, đúng luật mới) + audit.
   *  Trả về chi tiết từng cặp để HR xác nhận trước khi chạy thật. */
  async syncShiftOffOverlaps(actorId: string, dryRun = true): Promise<{
    dryRun: boolean;
    today: string;
    items: { employee_id: string; employee: string; branch: string; date: string; shift_code: string; leave_type: string; leave_id: string }[];
    cancelledCount: number;
  }> {
    const today = new Date(Date.now() + 7 * 3_600_000).toISOString().split('T')[0];
    const [emps, leaves, shifts] = await Promise.all([
      this.repo.listEmployees().catch(() => []),
      this.repo.listLeaveRequests().catch(() => []),
      this.repo.getShiftsForWeek('*', today).catch(() => []),
    ]);
    const empById = new Map<string, any>((emps || []).map((e: any) => [e.employee_id, e]));
    const items: { employee_id: string; employee: string; branch: string; date: string; shift_code: string; leave_type: string; leave_id: string }[] = [];
    for (const l of leaves || []) {
      if (!['APPROVED', 'PENDING'].includes(String((l as any).status || ''))) continue;
      const d = normSheetDate((l as any).requested_date);
      if (!d || d < today) continue;
      const empId = String((l as any).employee_id || '');
      const emp = empById.get(empId) as any;
      if (!emp || emp.employment_status === 'TERMINATED') continue;
      const sh = (shifts || []).find((s: any) =>
        String((s as any).employee_id || '') === empId &&
        normSheetDate((s as any).date) === d &&
        (s as any).status !== 'CANCELLED');
      if (!sh) continue;
      items.push({
        employee_id: empId,
        employee: String(emp.full_name || empId),
        branch: emp.default_branch_id || emp.branch_id || 'CN130',
        date: d,
        shift_code: String((sh as any).shift_code || ''),
        leave_type: String((l as any).leave_type || ''),
        leave_id: String((l as any).request_id || ''),
      });
    }
    items.sort((a, b) => a.date.localeCompare(b.date) || a.branch.localeCompare(b.branch));
    if (dryRun || items.length === 0) {
      return { dryRun: true, today, items, cancelledCount: 0 };
    }
    let cancelledCount = 0;
    const notified = new Set<string>();
    for (const it of items) {
      await this.repo.updateLeaveRequest(it.leave_id, 'CANCELLED', actorId, 'Đồng bộ phiếu cũ: ca làm đã xếp trùng ngày OFF — ngày OFF chuyển thành ca làm việc').catch(() => null);
      cancelledCount++;
      if (this.io && !notified.has(it.employee_id)) {
        notified.add(it.employee_id);
        this.io.to(`user:${it.employee_id}`).emit('system:notification', {
          type: 'SYSTEM',
          origin: 'ADMIN',
          title: '📅 Ngày OFF đã chuyển thành ca làm việc',
          message: 'HR vừa đồng bộ các phiếu cũ: ngày OFF trùng ca làm của bạn đã được chuyển thành ca làm việc.',
          timestamp: new Date().toISOString(),
        });
      }
    }
    await this.repo.recordAuditLog({
      log_id: `LOG_${Date.now()}`,
      actor_id: actorId,
      actor_role: 'HR',
      action: 'SHIFT_OFF_OVERLAP_SYNC',
      target_entity: 'PHIEU_OFF',
      target_id: `${items.length}_pairs`,
      details: `Đồng bộ ${cancelledCount} ngày OFF trùng ca cũ (${items.map(i => `${i.employee} ${i.date} ${i.shift_code}`).join(' | ')})`,
    } as any).catch(() => null);
    return { dryRun: false, today, items, cancelledCount };
  }

  /** Kẹp mỗi NV mỗi tuần tối đa 2 ngày OFF HANG_TUAN (từ hôm nay trở đi). Giữ 2 phiếu
   *  MỚI NHẤT, hủy phần thừa. Dùng cho nút HR + tick tự chữa định kỳ (không cần HR bấm).
   *  Trả về doneIds để caller gộp (tránh hủy trùng với nhóm trùng ca). */
  async clampWeeklyOffOverLimit(
    actorId: string,
    dryRun = true,
    preloadedLeaves?: any[],
    preloadedEmpById?: Map<string, any>,
    preloadedToday?: string
  ): Promise<{
    overLimit: { employee_id: string; employee: string; week: string; kept: string[]; cancelled: string[]; leaveIds: string[] }[];
    cancelledCount: number;
    doneIds: string[];
  }> {
    const today = preloadedToday || new Date(Date.now() + 7 * 3_600_000).toISOString().split('T')[0];
    const leaves = preloadedLeaves || await this.repo.listLeaveRequests().catch(() => []);
    let empById = preloadedEmpById;
    if (!empById) {
      const emps = await this.repo.listEmployees().catch(() => []);
      empById = new Map<string, any>((emps || []).map((e: any) => [e.employee_id, e]));
    }
    const byEmpWeek = new Map<string, any[]>();
    for (const l of leaves || []) {
      if ((l as any).leave_type !== 'HANG_TUAN') continue;
      if (!['APPROVED', 'PENDING'].includes((l as any).status)) continue;
      const d = normSheetDate((l as any).requested_date);
      if (!d || d < today) continue;
      const wk = weekRangeOf(d);
      const k = `${(l as any).employee_id}|${wk.mon}`;
      const arr = byEmpWeek.get(k) || [];
      arr.push(l);
      byEmpWeek.set(k, arr);
    }
    const overLimit: { employee_id: string; employee: string; week: string; kept: string[]; cancelled: string[]; leaveIds: string[] }[] = [];
    for (const [k, arr] of byEmpWeek) {
      if (arr.length <= 2) continue;
      const sorted = [...arr].sort((a, b) =>
        String(b.created_at || '').localeCompare(String(a.created_at || '')) ||
        String(b.request_id || '').localeCompare(String(a.request_id || ''))
      );
      const kept = sorted.slice(0, 2);
      const dropped = sorted.slice(2);
      const [empId, mon] = k.split('|');
      overLimit.push({
        employee_id: empId,
        employee: String(empById.get(empId)?.full_name || empId),
        week: mon,
        kept: kept.map((l: any) => normSheetDate(l.requested_date)),
        cancelled: dropped.map((l: any) => normSheetDate(l.requested_date)),
        leaveIds: dropped.map((l: any) => l.request_id),
      });
    }
    overLimit.sort((a, b) => a.week.localeCompare(b.week) || a.employee.localeCompare(b.employee));
    const doneIds: string[] = [];
    if (dryRun) return { overLimit, cancelledCount: 0, doneIds };
    let cancelledCount = 0;
    for (const o of overLimit) {
      for (const lid of o.leaveIds) {
        await this.repo.updateLeaveRequest(lid, 'CANCELLED', actorId, 'Kẹp về tối đa 2 ngày OFF/tuần — giữ 2 ngày đăng ký mới nhất').catch(() => null);
        doneIds.push(lid);
        cancelledCount++;
      }
    }
    if (cancelledCount > 0) {
      await this.repo.recordAuditLog({
        log_id: `LOG_${Date.now()}`,
        actor_id: actorId,
        actor_role: actorId === 'SYSTEM' ? 'SYSTEM' : 'HR',
        action: 'WEEKLY_OFF_OVERLIMIT_CLAMP',
        target_entity: 'PHIEU_OFF',
        target_id: `${overLimit.length}_employees`,
        details: `Kẹp ${cancelledCount} phiếu quá 2 ngày/tuần (${overLimit.map(o => `${o.employee} tuần ${o.week}: giữ ${o.kept.join(', ')}, hủy ${o.cancelled.join(', ')}`).join(' | ')})`,
      } as any).catch(() => null);
    }
    return { overLimit, cancelledCount, doneIds };
  }

  /**
   * Tự động gỡ OFF trùng cùng ca cùng chi nhánh về chưa đăng ký: 2+ NV cùng ca
   * OFF chung 1 ngày (ai đăng ký trước giữ ngày) — giữ phiếu tạo trước nhất,
   * hủy các phiếu sau để 2 bạn đăng ký lại ngày khác, không trống ca chi nhánh.
   * Chạy định kỳ cùng tick kẹp OFF (gồm cả dọn cặp trùng đã lọt trước đây).
   */
  async resolveSameShiftOffOverlaps(
    actorId: string,
    dryRun = true
  ): Promise<{
    clashes: { date: string; branch: string; shift: string; kept: { employee_id: string; employee: string }; cancelled: { employee_id: string; employee: string; leave_id: string }[] }[];
    cancelledCount: number;
  }> {
    const today = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
    const [emps, leaves] = await Promise.all([
      this.repo.listEmployees().catch(() => []),
      this.repo.listLeaveRequests().catch(() => []),
    ]);
    const empById = new Map<string, any>((emps || []).map((e: any) => [e.employee_id, e]));
    // Gom phiếu OFF tuần còn hiệu lực theo (chi nhánh, ngày).
    const byBranchDay = new Map<string, any[]>();
    for (const l of leaves || []) {
      if ((l as any).leave_type !== 'HANG_TUAN') continue;
      if (!['APPROVED', 'PENDING'].includes((l as any).status)) continue;
      const d = normSheetDate((l as any).requested_date);
      if (!d || d < today) continue;
      const emp = empById.get((l as any).employee_id);
      if (!emp || (emp as any).employment_status === 'TERMINATED') continue;
      const b = canonicalBranch((emp as any).default_branch_id || (emp as any).branch_id || (l as any).branch_id);
      const k = `${b}|${d}`;
      const arr = byBranchDay.get(k) || [];
      arr.push(l);
      byBranchDay.set(k, arr);
    }
    const clashes: { date: string; branch: string; shift: string; kept: { employee_id: string; employee: string }; cancelled: { employee_id: string; employee: string; leave_id: string }[] }[] = [];
    for (const [k, arr] of byBranchDay) {
      if (arr.length < 2) continue;
      const [b, d] = k.split('|');
      // Xác định ca từng người ngày đó (ca đã xếp, rớt về ca cố định).
      const withShift: { leave: any; shift: string }[] = [];
      for (const l of arr) {
        const emp = empById.get((l as any).employee_id);
        const codes = await this.shiftsOfDay((l as any).employee_id, d, (emp as any)?.default_shift_code);
        if (codes.length === 0) continue; // không xác định được ca thì không đụng
        withShift.push({ leave: l, shift: codes[0] });
      }
      // Nhóm theo ca: cùng ca mới tính trùng.
      const byShift = new Map<string, { leave: any; shift: string }[]>();
      for (const w of withShift) {
        const list = byShift.get(w.shift) || [];
        list.push(w);
        byShift.set(w.shift, list);
      }
      for (const [shift, list] of byShift) {
        // Trừ phiếu của chính mình trùng nhau: giữ 1, còn lại cũng gỡ.
        const seenEmp = new Set<string>();
        const dupes: { leave: any; shift: string }[] = [];
        const uniq: { leave: any; shift: string }[] = [];
        for (const w of list) {
          const id = String((w.leave as any).employee_id || '');
          if (seenEmp.has(id)) { dupes.push(w); continue; }
          seenEmp.add(id);
          uniq.push(w);
        }
        if (uniq.length < 2 && dupes.length === 0) continue;
        // Ai đăng ký trước (created_at/request_id nhỏ nhất) giữ ngày.
        const sorted = [...uniq].sort((a, b) =>
          String((a.leave as any).created_at || '').localeCompare(String((b.leave as any).created_at || '')) ||
          String((a.leave as any).request_id || '').localeCompare(String((b.leave as any).request_id || '')));
        const keep = sorted[0];
        const drop = [...sorted.slice(1), ...dupes];
        clashes.push({
          date: d,
          branch: b,
          shift,
          kept: { employee_id: String((keep.leave as any).employee_id || ''), employee: String(empById.get((keep.leave as any).employee_id)?.full_name || (keep.leave as any).employee_id) },
          cancelled: drop.map(w => ({
            employee_id: String((w.leave as any).employee_id || ''),
            employee: String(empById.get((w.leave as any).employee_id)?.full_name || (w.leave as any).employee_id),
            leave_id: String((w.leave as any).request_id || ''),
          })),
        });
      }
    }
    clashes.sort((a, b) => a.date.localeCompare(b.date) || a.branch.localeCompare(b.branch));
    if (dryRun) return { clashes, cancelledCount: 0 };
    let cancelledCount = 0;
    for (const c of clashes) {
      for (const x of c.cancelled) {
        await this.repo.updateLeaveRequest(x.leave_id, 'CANCELLED', actorId, `Trùng OFF ${c.shift} ngày ${c.date} với ${c.kept.employee} (đăng ký trước giữ ngày) — đăng ký lại ngày khác`).catch(() => null);
        cancelledCount++;
      }
    }
    if (cancelledCount > 0) {
      await this.repo.recordAuditLog({
        log_id: `LOG_${Date.now()}`,
        actor_id: actorId,
        actor_role: actorId === 'SYSTEM' ? 'SYSTEM' : 'HR',
        action: 'WEEKLY_OFF_OVERLAP_RESET',
        target_entity: 'PHIEU_OFF',
        target_id: `${clashes.length}_clashes`,
        details: `Gỡ ${cancelledCount} OFF trùng về chưa đăng ký (${clashes.map(c => `${c.branch} ${c.date} ${c.shift}: giữ ${c.kept.employee}, gỡ ${c.cancelled.map(x => x.employee).join(', ')}`).join(' | ')})`,
      } as any).catch(() => null);
    }
    return { clashes, cancelledCount };
  }

  async requestLeave(data: {
    employeeId: string;
    branchId: string;
    leaveType: LeaveType;
    requestedDate: string;
    shiftCode?: ShiftCode;
    reason: string;
  }) {
    const requestId = `LEAVE_${Date.now()}_${Math.floor(Math.random() * 10000)}`;

    // Ràng buộc đăng ký OFF 2 ngày/tuần: mỗi NV mặc định phải đăng ký đủ 2 ngày
    // khác nhau trong cùng tuần Mon-Sun qua cổng nguyên tử PUT /leaves/weekly-off.
    // Đăng ký lẻ 1 ngày qua cổng đơn (POST /leaves, POST /leave-requests) bị chặn
    // cứng tại đây kèm báo lỗi, không ghi phiếu.
    if (data.leaveType === 'HANG_TUAN') {
      throw new Error('WEEKLY_OFF_MUST_REGISTER_2_DAYS: Bắt buộc đăng ký đủ 2 ngày OFF khác nhau trong cùng tuần (Mon-Sun). Vui lòng chọn đủ cả 2 ngày rồi gửi lại — hệ thống không cho đăng ký 1 ngày lẻ.');
    }

    // Lịch OFF 2 ngày/tuần (HANG_TUAN): tự động ghi nhận, không cần phiếu duyệt.
    // Chỉ nghỉ đột xuất (DOT_XUAT) mới tạo phiếu PENDING chờ Store/HR duyệt.
    // (HANG_TUAN lẻ đã bị chặn cứng ở trên nên nhánh này chỉ còn DOT_XUAT/THU_VIEC.)
    const isWeeklyOff = (data.leaveType as string) === 'HANG_TUAN';
    const nowIso = new Date().toISOString();
    return singleWriterQueue.enqueue({
      entityType: 'PHIEU_OFF',
      entityId: requestId,
      actorId: data.employeeId,
      execute: async () => {
        const created = await this.repo.createLeaveRequest({
          request_id: requestId,
          employee_id: data.employeeId,
          branch_id: data.branchId,
          leave_type: data.leaveType,
          requested_date: data.requestedDate,
          shift_code: data.shiftCode,
          reason: data.reason,
          status: isWeeklyOff ? 'APPROVED' : 'PENDING',
          ...(isWeeklyOff
            ? {
                reviewed_by: 'SYSTEM',
                reviewed_at: nowIso,
                review_note: 'Tự động ghi nhận lịch OFF 2 ngày/tuần',
              }
            : {}),
        });
        // OFF tuần tự duyệt ngay → ca trùng ngày đó (nếu có) tự hủy để lịch gọn.
        if (created.status === 'APPROVED') {
          const notes = await this.cancelShiftsOnLeaveDay(data.employeeId, data.requestedDate);
          if (this.io && notes.length > 0) {
            this.io.to(`user:${data.employeeId}`).emit('data:updated', {
              entity: 'schedules',
              data: { action: 'auto-cancel-shift-on-leave', notes },
              timestamp: new Date().toISOString(),
            });
          }
        }
        return created;
      },
    });
  }

  /**
   * Đăng ký / cập nhật lại 2 ngày OFF tuần trong MỘT operation nguyên tử.
   * Fix lỗi mở bù VIP: gửi 2 POST rời rạc trước đây bị lỗi nửa chừng
   * (ngày 1 ghi nhận, ngày 2 báo WEEKLY_OFF_LIMIT_REACHED) và không thể
   * "cập nhật lại" khi đã đủ 2 ngày. Nay hủy các đăng ký cũ cùng tuần
   * rồi ghi 2 ngày mới — luôn kết thúc với đúng 2 ngày.
   */
  async replaceWeeklyOff(data: {
    employeeId: string;
    branchId: string;
    day1: string;
    day2: string;
    reason: string;
  }) {
    if (!data.day1 || !data.day2) {
      throw new Error('WEEKLY_OFF_MISSING_DATES: Vui lòng chọn đầy đủ cả 2 ngày nghỉ OFF.');
    }
    if (data.day1 === data.day2) {
      throw new Error('WEEKLY_OFF_DUPLICATE_DATES: Hai ngày nghỉ OFF phải khác nhau.');
    }
    const wk1 = weekRangeOf(data.day1);
    const wk2 = weekRangeOf(data.day2);
    if (wk1.mon !== wk2.mon || wk1.sun !== wk2.sun) {
      throw new Error(
        `WEEKLY_OFF_DIFFERENT_WEEKS: 2 ngày phải nằm trong cùng một tuần Mon-Sun (${wk1.mon} → ${wk1.sun}).`
      );
    }
    // Cùng ca cùng chi nhánh không OFF chung ngày (ai đăng ký trước giữ ngày) —
    // kiểm tra TRƯỚC khi hủy đăng ký cũ để đăng ký lại cùng ngày cũ luôn được phép
    // (phiếu cũ của chính mình không tính là trùng).
    for (const date of [normSheetDate(data.day1), normSheetDate(data.day2)]) {
      const clash = await this.findSameShiftOffClash(data.employeeId, data.branchId, date);
      if (clash) throw this.sameShiftOffError(date, clash);
    }
    return singleWriterQueue.enqueue({
      entityType: 'PHIEU_OFF',
      entityId: `${data.employeeId}_${wk1.mon}`,
      actorId: data.employeeId,
      execute: async () => {
        const nowIso = new Date().toISOString();
        const existing = await this.repo.listLeaveRequests(undefined, data.employeeId);
        const oldOnes = existing.filter(l => {
          if (l.leave_type !== 'HANG_TUAN') return false;
          if (l.status === 'REJECTED' || l.status === 'CANCELLED') return false;
          const d = normSheetDate(l.requested_date);
          return d >= wk1.mon && d <= wk1.sun;
        });
        // Hủy đăng ký cũ cùng tuần (kể cả trùng ngày mới — sẽ ghi lại bên dưới).
        for (const old of oldOnes) {
          await this.repo.updateLeaveRequest(old.request_id, 'CANCELLED', data.employeeId, 'Thay thế bằng đăng ký OFF tuần mới');
        }
        // Chốt trùng TRONG hàng đợi (2 NV bấm cùng lúc sẽ xếp hàng tuần tự —
        // kiểm tra ngoài trước đó không chặn được race, bản ghi sau phải thua).
        for (const date of [normSheetDate(data.day1), normSheetDate(data.day2)]) {
          const clashIn = await this.findSameShiftOffClash(data.employeeId, data.branchId, date);
          if (clashIn) throw this.sameShiftOffError(date, clashIn);
        }
        const mkId = () =>
          `LEAVE_${Date.now()}_${Math.floor(Math.random() * 100000)}`;
        const created = [];
        for (const [idx, date] of [data.day1, data.day2].entries()) {
          const requestId = mkId();
          created.push(
            await this.repo.createLeaveRequest({
              request_id: requestId,
              employee_id: data.employeeId,
              branch_id: data.branchId,
              leave_type: 'HANG_TUAN',
              requested_date: date,
              reason: `${data.reason} (Ngày ${idx + 1}: ${date})`,
              status: 'APPROVED',
              reviewed_by: 'SYSTEM',
              reviewed_at: nowIso,
              review_note: 'Tự động ghi nhận lịch OFF 2 ngày/tuần',
            })
          );
        }
        // Tự động hủy ca làm việc trùng ngày OFF: NV đăng ký OFF thì không được
        // xếp ca trùng ngày đó (tránh cảnh báo "đã xếp ca trùng ngày OFF" trên
        // lịch). Hủy MỀM (CANCELLED) để NV/HR có thể khôi phục lại nếu cần.
        let cancelledShifts = 0;
        try {
          const empShifts = await this.repo.getShiftsForEmployee(data.employeeId, wk1.mon, wk1.sun);
          for (const sh of empShifts) {
            if (sh.status === 'CANCELLED') continue;
            const sd = normSheetDate(sh.date);
            if (sd !== normSheetDate(data.day1) && sd !== normSheetDate(data.day2)) continue;
            await this.repo.updateShiftAssignment(sh.assignment_id, { status: 'CANCELLED' });
            cancelledShifts++;
          }
        } catch { /* best-effort: lỗi hủy ca không chặn đăng ký OFF */ }
        if (this.io) {
          for (const c of created) {
            this.io.to(`user:${c.employee_id}`).emit('leave.updated', {
              requestId: c.request_id,
              status: c.status,
            });
          }
          if (cancelledShifts > 0) {
            this.io.to(`user:${data.employeeId}`).emit('data:updated', {
              entity: 'schedules',
              data: { action: 'auto-cancel-shift-on-off', count: cancelledShifts },
              timestamp: new Date().toISOString(),
            });
          }
        }
        return { week: wk1, leaves: created, cancelledShifts };
      },
    });
  }

  /** HR/Admin xóa lịch đăng ký OFF của 1 nhân viên trong 1 tuần (cả 2 ngày hoặc các ngày chỉ định).
   *  Cập nhật leave requests thành CANCELLED, broadcast realtime để cổng nhân viên biết
   *  và có thể đăng ký lại ngày OFF. */
  async cancelWeeklyOff(data: {
    employeeId: string;
    branchId: string;
    weekMon: string;
    weekSun: string;
    dates?: string[];
    actorId: string;
  }) {
    const wk1 = weekRangeOf(data.weekMon);
    const targetDates = data.dates ? data.dates.map(d => normSheetDate(d)) : null;
    return singleWriterQueue.enqueue({
      entityType: 'PHIEU_OFF',
      entityId: `${data.employeeId}_${wk1.mon}_cancel`,
      actorId: data.actorId,
      execute: async () => {
        const existing = await this.repo.listLeaveRequests(undefined, data.employeeId);
        const toCancel = existing.filter(l => {
          if (l.leave_type !== 'HANG_TUAN') return false;
          if (l.status === 'REJECTED' || l.status === 'CANCELLED') return false;
          const d = normSheetDate(l.requested_date);
          if (d < wk1.mon || d > wk1.sun) return false;
          if (targetDates && !targetDates.includes(d)) return false;
          return true;
        });
        if (toCancel.length === 0) {
          return { cancelled: 0, message: 'Không tìm thấy đăng ký OFF HANG_TUAN hiệu lực của nhân viên này trong tuần đã chọn.' };
        }
        for (const l of toCancel) {
          await this.repo.updateLeaveRequest(l.request_id, 'CANCELLED', data.actorId, 'HR/Admin xóa đăng ký OFF — cho phép đăng ký lại');
        }
        if (this.io) {
          this.io.to(`user:${data.employeeId}`).emit('leave.updated', {
            requestId: 'cancel-weekly-off',
            status: 'CANCELLED',
            cancelledDates: toCancel.map(l => l.requested_date),
          });
          this.io.emit('data:updated', {
            entity: 'leaves',
            data: {
              action: 'weekly-off-cancel',
              employeeId: data.employeeId,
              branchId: data.branchId,
              week: `${wk1.mon} → ${wk1.sun}`,
              cancelled: toCancel.length,
              cancelledDates: toCancel.map(l => l.requested_date),
            },
            timestamp: new Date().toISOString(),
          });
        }
        return { cancelled: toCancel.length, cancelledDates: toCancel.map(l => l.requested_date), week: `${wk1.mon} → ${wk1.sun}` };
      },
    });
  }

  async listLeaves(branchId?: string, employeeId?: string) {
    return this.repo.listLeaveRequests(branchId, employeeId);
  }

  /**
   * NV THỬ VIỆC đăng ký 5 ngày OFF trong 12 ngày thử việc (7 làm / 5 OFF):
   *  - Đúng 5 ngày phân biệt, nằm trong [start_date, start_date+11], và đều là
   *    NGÀY TƯƠNG LAI (hôm nay/quá khứ đang trong ca thử việc -> từ chối).
   *  - Một lần duy nhất cho cả kỳ thử việc (đăng ký lại liên hệ Store/HR).
   *  - Xác nhận xong: 5 phiếu THU_VIEC tự duyệt + TỰ XẾP 7 ca làm PUBLISHED
   *    vào các ngày còn lại (ca cố định của NV, rớt về CA_1).
   */
  async registerProbationOff(data: {
    employeeId: string;
    branchId: string;
    dates: string[];
    actorId: string;
  }) {
    const emp = await this.repo.getEmployeeById(data.employeeId);
    if (!emp || (emp as any).employment_status !== 'PROBATION') {
      throw new Error('Chỉ nhân viên đang thử việc mới đăng ký OFF thử việc!');
    }
    const start = normSheetDate((emp as any).start_date);
    if (!start) {
      throw new Error('Hồ sơ chưa có ngày bắt đầu thử việc! Liên hệ HR bổ sung.');
    }
    const windowDays: string[] = [];
    for (let i = 0; i < 12; i++) {
      const d = new Date(`${start}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + i);
      windowDays.push(d.toISOString().slice(0, 10));
    }
    const today = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
    const dates = [...new Set((data.dates || []).map(d => normSheetDate(d)).filter(Boolean))];
    if (dates.length !== 5) {
      throw new Error(`Phải chọn đúng 5 ngày OFF thử việc (đang chọn ${dates.length} ngày)!`);
    }
    for (const d of dates) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !windowDays.includes(d)) {
        throw new Error(`Ngày ${d} nằm ngoài 12 ngày thử việc (${windowDays[0]} → ${windowDays[11]})!`);
      }
      if (d <= today) {
        throw new Error(`Ngày ${d === today ? 'hôm nay' : d} đang trong ca thử việc — không được đăng ký OFF! Chỉ được chọn ngày tương lai.`);
      }
    }
    const existing = await this.repo.listLeaveRequests(undefined, data.employeeId);
    const already = existing.filter(
      l =>
        (l as any).leave_type === 'THU_VIEC' &&
        l.status !== 'REJECTED' &&
        l.status !== 'CANCELLED' &&
        normSheetDate(l.requested_date) >= windowDays[0] &&
        normSheetDate(l.requested_date) <= windowDays[11]
    );
    if (already.length > 0) {
      throw new Error('Bạn đã đăng ký 5 ngày OFF thử việc rồi! Muốn đổi ngày liên hệ Store/HR.');
    }
    const shiftCode = (shiftCodesForGroup((emp as any).group) as string[]).includes((emp as any).default_shift_code)
      ? ((emp as any).default_shift_code as ShiftCode)
      : (shiftCodesForGroup((emp as any).group)[0] as ShiftCode);
    const shiftFallback = !(emp as any).default_shift_code;
    const template = resolveShiftTemplate(shiftCode, (emp as any).group)!;
    const branchId = data.branchId || (emp as any).default_branch_id || 'CN130';
    const offSet = new Set(dates);
    const workDays = windowDays.filter(d => !offSet.has(d));
    const nowIso = new Date().toISOString();
    return singleWriterQueue.enqueue({
      entityType: 'PHIEU_OFF',
      entityId: `${data.employeeId}_PROBATION`,
      actorId: data.actorId,
      execute: async () => {
        const leaves = [];
        for (const [idx, date] of dates.entries()) {
          leaves.push(
            await this.repo.createLeaveRequest({
              request_id: `LEAVE_${Date.now()}_${idx}_${Math.floor(Math.random() * 100000)}`,
              employee_id: data.employeeId,
              branch_id: branchId,
              leave_type: 'THU_VIEC',
              requested_date: date,
              reason: `Đăng ký OFF thử việc (ngày ${idx + 1}/5 trong 12 ngày thử việc)`,
              status: 'APPROVED',
              reviewed_by: 'SYSTEM',
              reviewed_at: nowIso,
              review_note: 'Tự động ghi nhận 5 ngày OFF thử việc',
            })
          );
        }
        const shifts = [];
        for (const date of workDays) {
          const dup = await this.repo.getShiftsForEmployee(data.employeeId, date, date);
          if (dup.some(s => normSheetDate(s.date) === date)) continue;
          shifts.push(
            await this.repo.createShiftAssignment({
              assignment_id: `SHIFT_${Date.now()}_${Math.floor(Math.random() * 1000000)}`,
              employee_id: data.employeeId,
              branch_id: branchId,
              shift_code: shiftCode,
              date,
              start_at: `${date}T${String(template.start_hour).padStart(2, '0')}:00:00+07:00`,
              end_at: `${date}T${String(template.end_hour).padStart(2, '0')}:00:00+07:00`,
              status: 'PUBLISHED',
              schedule_version: 1,
            })
          );
        }
        // Tự động hủy ca trùng ngày OFF thử việc: NV chọn OFF ngày X mà ngày X đã
        // có ca xếp sẵn (VD ca thử việc cũ) → hủy ca đó (CANCELLED) để không bị
        // cảnh báo "đã xếp ca trùng ngày OFF" trên lịch.
        let cancelledShifts = 0;
        try {
          const existingShifts = await this.repo.getShiftsForEmployee(data.employeeId, windowDays[0], windowDays[11]);
          for (const s of existingShifts) {
            if (s.status === 'CANCELLED') continue;
            const sd = normSheetDate(s.date);
            if (!offSet.has(sd)) continue;
            await this.repo.updateShiftAssignment(s.assignment_id, { status: 'CANCELLED' });
            cancelledShifts++;
          }
        } catch { /* best-effort: OFF vẫn đăng ký, ca xử lý sau */ }
        if (this.io && cancelledShifts > 0) {
          this.io.to(`user:${data.employeeId}`).emit('data:updated', {
            entity: 'schedules',
            data: { action: 'auto-cancel-shift-on-probation-off', count: cancelledShifts },
            timestamp: new Date().toISOString(),
          });
        }
        if (this.io) {
          for (const c of leaves) {
            this.io.to(`user:${c.employee_id}`).emit('leave.updated', {
              requestId: c.request_id,
              status: c.status,
            });
          }
        }
        return {
          window: { mon: windowDays[0], sun: windowDays[11] },
          offDates: dates.sort(),
          workDates: workDays,
          shiftCode,
          shiftFallback,
          leaves,
          shifts: shifts.map(s => ({ date: s.date, shift_code: s.shift_code })),
        };
      },
    });
  }

  /**
   * NV thử việc TỰ thêm ca đẩy nhanh tiến độ — KHÔNG cần HR duyệt.
   *  - Chỉ NV đang PROBATION, ngày trong 12 ngày thử việc, không chọn ngày quá khứ.
   *  - Ràng buộc cứng: tối đa 2 ca/ngày (kiểm tra TRONG queue để chống bấm đúp/
   *    gọi song song mà lọt 3 ca). Vượt -> ném MAX_2_SHIFTS_PER_DAY (route sẽ
   *    báo HR), trùng ca -> SHIFT_ALREADY_EXISTS.
   *  - Ca tạo thẳng PUBLISHED để NV điểm danh được ngay.
   */
  async addProbationExtraShift(data: {
    employeeId: string;
    date: string;
    shiftCode: ShiftCode;
    actorId: string;
  }) {
    const emp = await this.repo.getEmployeeById(data.employeeId);
    if (!emp || (emp as any).employment_status !== 'PROBATION') {
      throw new Error('Chỉ nhân viên đang thử việc mới được tự thêm ca đẩy nhanh!');
    }
    const start = normSheetDate((emp as any).start_date);
    if (!start) {
      throw new Error('Hồ sơ chưa có ngày bắt đầu thử việc! Liên hệ HR bổ sung.');
    }
    const windowDays: string[] = [];
    for (let i = 0; i < 12; i++) {
      const d = new Date(`${start}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + i);
      windowDays.push(d.toISOString().slice(0, 10));
    }
    const date = String(data.date || '').slice(0, 10);
    const today = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !windowDays.includes(date)) {
      throw new Error(`Ngày ${date || '?'} nằm ngoài 12 ngày thử việc (${windowDays[0]} → ${windowDays[11]})!`);
    }
    if (date < today) {
      throw new Error(`Ngày ${date} đã qua — chỉ được thêm ca từ hôm nay trở đi!`);
    }
    const template = resolveShiftTemplate(data.shiftCode, (emp as any).group);
    if (!template) {
      throw new Error(`Mã ca ${data.shiftCode} không hợp lệ với khối ${(emp as any).group || 'nhân viên'}!`);
    }
    const branchId = (emp as any).default_branch_id || 'CN130';
    return singleWriterQueue.enqueue({
      entityType: 'PHAN_CONG_CA',
      entityId: `${data.employeeId}_${date}`,
      actorId: data.actorId,
      execute: async () => {
        const existing = (await this.repo.getShiftsForEmployee(data.employeeId, date, date))
          .filter(s => String(s.date || '').slice(0, 10) === date && s.status !== 'CANCELLED');
        if (existing.length >= 2) {
          throw new Error(`MAX_2_SHIFTS_PER_DAY: Ngày ${date} của bạn đã đủ 2 ca (${existing.map(s => s.shift_code).join(' + ')}) — hệ thống KHÔNG cho xếp thêm, đã báo Nhân sự theo dõi!`);
        }
        if (existing.some(s => s.shift_code === data.shiftCode)) {
          throw new Error(`Ca ${data.shiftCode} ngày ${date} đã có rồi — hãy chọn ca khác!`);
        }
        const created = await this.repo.createShiftAssignment({
          assignment_id: `SHIFT_${Date.now()}_${Math.floor(Math.random() * 1000000)}`,
          employee_id: data.employeeId,
          branch_id: branchId,
          shift_code: data.shiftCode,
          date,
          start_at: `${date}T${String(template.start_hour).padStart(2, '0')}:00:00+07:00`,
          end_at: `${date}T${String(template.end_hour).padStart(2, '0')}:00:00+07:00`,
          status: 'PUBLISHED',
          schedule_version: 1,
        });
        // NV tự nguyện thêm ca vào đúng ngày OFF của mình → ngày OFF đó tự hủy
        // (đi làm thì không còn OFF), lịch gọn ngay.
        const offNotes = await this.cancelReceiverLeavesOnWorkDay(data.employeeId, date);
        if (this.io && offNotes.length > 0) {
          this.io.to(`user:${data.employeeId}`).emit('system:notification', {
            type: 'SYSTEM',
            origin: 'ADMIN',
            title: '📅 Ngày OFF đã chuyển thành ca làm việc',
            message: `${offNotes.join(' ')} (Bạn đã tự thêm ca ${data.shiftCode} ngày ${date}).`,
            timestamp: new Date().toISOString(),
          });
        }
        return created;
      },
    });
  }

  /**
   * NV THỬ VIỆC tự đổi ca (Ca làm ⇄ Nghỉ OFF): HỆ THỐNG TỰ DUYỆT NGAY,
   * không cần HR/Store — cùng quy chế với tự thêm ca đẩy nhanh.
   * - WORK_TO_OFF: hủy ca live ngày đó (chưa điểm danh) + ghi nghỉ OFF duyệt sẵn.
   * - OFF_TO_WORK: hủy ngày OFF + xếp ca PUBLISHED (ca cố định, rớt CA_1).
   * Chỉ trong 12 ngày thử việc, từ hôm nay trở đi.
   */
  async selfSwapProbationShift(data: {
    employeeId: string;
    direction: 'WORK_TO_OFF' | 'OFF_TO_WORK';
    date: string;
    reason?: string;
    shiftCode?: ShiftCode;
    actorId: string;
  }) {
    const emp = await this.repo.getEmployeeById(data.employeeId);
    if (!emp || (emp as any).employment_status !== 'PROBATION') {
      throw new Error('Chỉ nhân viên đang thử việc mới được tự đổi ca!');
    }
    const start = normSheetDate((emp as any).start_date);
    if (!start) {
      throw new Error('Hồ sơ chưa có ngày bắt đầu thử việc! Liên hệ HR bổ sung.');
    }
    const windowDays: string[] = [];
    for (let i = 0; i < 12; i++) {
      const d = new Date(`${start}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + i);
      windowDays.push(d.toISOString().slice(0, 10));
    }
    const date = String(data.date || '').slice(0, 10);
    const today = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !windowDays.includes(date)) {
      throw new Error(`Ngày ${date || '?'} nằm ngoài 12 ngày thử việc (${windowDays[0]} → ${windowDays[11]})!`);
    }
    if (date < today) {
      throw new Error(`Ngày ${date} đã qua — chỉ được tự đổi ca từ hôm nay trở đi!`);
    }
    const reason = `[TỰ ĐỔI CA THỬ VIỆC] ${String(data.reason || '').trim()}`.slice(0, 500);
    const branchId = (emp as any).default_branch_id || 'CN130';
    return singleWriterQueue.enqueue({
      entityType: 'PHAN_CONG_CA',
      entityId: `${data.employeeId}_${date}_SELFSWAP`,
      actorId: data.actorId,
      execute: async () => {
        const dayShifts = ((await this.repo.getShiftsForEmployee(data.employeeId, date, date)) || [])
          .filter(s => String((s as any)?.date || '').slice(0, 10) === date && (s as any)?.status !== 'CANCELLED');
        if (data.direction === 'WORK_TO_OFF') {
          if (dayShifts.length === 0) {
            throw new Error(`Ngày ${date} bạn không có ca làm nào — không có gì để chuyển nghỉ!`);
          }
          // Ca đã điểm danh thì khóa (giữ bằng chứng công) — liên hệ Store/HR.
          const evts = await this.repo.getAttendanceEvents(data.employeeId, date).catch(() => []);
          const liveIds = new Set(dayShifts.map((s: any) => String((s as any)?.assignment_id || '')));
          const attended = (evts || []).some((e: any) =>
            liveIds.has(String((e as any)?.assignment_id || '')) &&
            ['CHECK_IN', 'CHECK_OUT'].includes(String((e as any)?.type || '')));
          if (attended) {
            throw new Error(`Ca ngày ${date} đã có điểm danh — không tự chuyển nghỉ được, liên hệ Store/HR!`);
          }
          for (const s of dayShifts) {
            await this.repo.updateShiftAssignment((s as any).assignment_id, { status: 'CANCELLED' });
          }
          const leave = await this.repo.createLeaveRequest({
            request_id: `LEAVE_${Date.now()}_${Math.floor(Math.random() * 100000)}`,
            employee_id: data.employeeId,
            branch_id: branchId,
            leave_type: 'DOT_XUAT',
            requested_date: date,
            reason,
            status: 'APPROVED',
            reviewed_by: 'SYSTEM',
            reviewed_at: new Date().toISOString(),
            review_note: 'Tự đổi ca thử việc — hệ thống tự duyệt',
          });
          await this.repo.recordAuditLog({
            log_id: `LOG_${Date.now()}_selfswap`,
            actor_id: data.actorId,
            actor_role: 'EMPLOYEE',
            action: 'PROBATION_SELF_SWAP_TO_OFF',
            target_entity: 'PHAN_CONG_CA',
            target_id: data.employeeId,
            details: `Tự đổi ca thử việc ${date}: nghỉ OFF (hủy ${dayShifts.length} ca) — tự duyệt`,
          } as any).catch(() => null);
          return { direction: data.direction, date, cancelledShifts: dayShifts.length, leave };
        }
        // OFF_TO_WORK: ngày đang OFF (không ca live) → đi làm.
        if (dayShifts.length > 0) {
          throw new Error(`Ngày ${date} bạn đang có ca ${dayShifts.map((s: any) => (s as any)?.shift_code).join(' + ')} — muốn nghỉ thì chọn chiều Ca làm → Nghỉ OFF!`);
        }
        const validCodes = shiftCodesForGroup((emp as any)?.group) as string[];
        const code: ShiftCode = validCodes.includes(String(data.shiftCode || ''))
          ? (data.shiftCode as ShiftCode)
          : validCodes.includes(String((emp as any)?.default_shift_code || ''))
            ? ((emp as any).default_shift_code as ShiftCode)
            : (validCodes[0] as ShiftCode);
        const template = resolveShiftTemplate(code, (emp as any)?.group)!;
        const created = await this.repo.createShiftAssignment({
          assignment_id: `SHIFT_${Date.now()}_${Math.floor(Math.random() * 1000000)}`,
          employee_id: data.employeeId,
          branch_id: branchId,
          shift_code: code,
          date,
          start_at: `${date}T${String(template.start_hour).padStart(2, '0')}:00:00+07:00`,
          end_at: `${date}T${String(template.end_hour).padStart(2, '0')}:00:00+07:00`,
          status: 'PUBLISHED',
          schedule_version: 1,
        });
        // Đi làm thì không còn OFF: hủy ngày OFF trùng (tự duyệt chiều này).
        const offNotes = await this.cancelReceiverLeavesOnWorkDay(data.employeeId, date);
        await this.repo.recordAuditLog({
          log_id: `LOG_${Date.now()}_selfswap`,
          actor_id: data.actorId,
          actor_role: 'EMPLOYEE',
          action: 'PROBATION_SELF_SWAP_TO_WORK',
          target_entity: 'PHAN_CONG_CA',
          target_id: (created as any)?.assignment_id || data.employeeId,
          details: `Tự đổi ca thử việc ${date}: đi làm ${code} — tự duyệt`,
        } as any).catch(() => null);
        return { direction: data.direction, date, shift: created, offNotes };
      },
    });
  }

  async reviewLeave(requestId: string, status: 'APPROVED' | 'REJECTED', reviewerId: string, note?: string) {
    return singleWriterQueue.enqueue({
      entityType: 'PHIEU_OFF',
      entityId: requestId,
      actorId: reviewerId,
      execute: async () => {
        // Chống bấm trùng (danh sách cũ, 2 người cùng duyệt, retry mạng): chỉ phiếu
        // đang PENDING mới được xử lý — đã duyệt/từ chối/xóa thì báo rõ để tải lại.
        const preCheck = await this.repo.listLeaveRequests().catch(() => []);
        const current = (preCheck || []).find(l => l.request_id === requestId);
        if (!current) {
          throw new Error('LEAVE_NOT_FOUND: Đơn nghỉ không tồn tại (có thể đã bị xóa). Tải lại danh sách!');
        }
        if ((current as any).status !== 'PENDING') {
          const label = (current as any).status === 'APPROVED' ? 'đã duyệt'
            : (current as any).status === 'REJECTED' ? 'đã từ chối'
            : String((current as any).status);
          throw new Error(`LEAVE_NOT_PENDING: Đơn này ${label} rồi, không xử lý lại! Tải lại danh sách.`);
        }
        // Lịch OFF tuần (HANG_TUAN) tự động ghi nhận — bản ghi PENDING cũ (trước thời
        // điểm auto-approve) được tự chữa thành APPROVED thay vì báo lỗi kẹt mãi.
        const all = await this.repo.listLeaveRequests();
        const existing = all.find(l => l.request_id === requestId);
        if (existing && existing.leave_type === 'HANG_TUAN') {
          if (existing.status === 'APPROVED') return existing;
          const healed = await this.repo.updateLeaveRequest(
            requestId,
            'APPROVED',
            'SYSTEM',
            'Tự động ghi nhận lịch OFF 2 ngày/tuần'
          );
          if (this.io) {
            this.io.to(`user:${healed.employee_id}`).emit('leave.updated', {
              requestId: healed.request_id,
              status: healed.status,
            });
          }
          // Heal xong vẫn phải tự hủy ca trùng ngày OFF (trước đây return sớm
          // nên lịch cứ báo "đã xếp ca trùng ngày OFF" oan).
          const healNotes = await this.cancelShiftsOnLeaveDay(
            String((healed as any).employee_id || ''),
            String((healed as any).requested_date || '')
          );
          if (this.io && healNotes.length > 0) {
            this.io.to(`user:${healed.employee_id}`).emit('data:updated', {
              entity: 'schedules',
              data: { action: 'auto-cancel-shift-on-leave', notes: healNotes },
              timestamp: new Date().toISOString(),
            });
          }
          return healed;
        }
        const updated = await this.repo.updateLeaveRequest(requestId, status, reviewerId, note);
        // Duyệt NGHỈ → ca trùng ngày đó (nếu có) tự hủy để lịch gọn, realtime ngay.
        if (status === 'APPROVED') {
          const notes = await this.cancelShiftsOnLeaveDay(
            String((updated as any).employee_id || ''),
            String((updated as any).requested_date || ''));
          if (this.io) {
            if (notes.length > 0) {
              this.io.emit('data:updated', {
                entity: 'schedules',
                data: { action: 'auto-cancel-shift-on-approve', requestId, notes },
                timestamp: new Date().toISOString(),
              });
            }
          }
        }

        if (this.io) {
          this.io.to(`user:${updated.employee_id}`).emit('leave.updated', {
            requestId: updated.request_id,
            status: updated.status,
            note: updated.review_note,
          });
        }

        return updated;
      },
    });
  }

  // --- Shift Swap ---
  // NV tự tráo đổi với nhau: KHÔNG có phụ cấp (HR điều phối cũng không còn phụ cấp).
  async requestSwap(data: {
    requesterId: string;
    requesterAssignmentId: string;
    targetEmployeeId: string;
    targetAssignmentId: string;
    reason: string;
  }) {
    const swapId = `SWAP_${Date.now()}_${Math.floor(Math.random() * 1000000)}`;
    // Chặn ngay từ lúc gửi: ca phải tồn tại + nằm trong tuần hiện tại.
    const reqSh = data.requesterAssignmentId
      ? await this.repo.getShiftById(data.requesterAssignmentId).catch(() => null)
      : null;
    const tgtSh = data.targetAssignmentId
      ? await this.repo.getShiftById(data.targetAssignmentId).catch(() => null)
      : null;
    if (data.requesterAssignmentId && !reqSh) throw new Error('SWAP_SHIFT_NOT_FOUND: Ca của bạn không còn tồn tại.');
    if (data.targetAssignmentId && !tgtSh) throw new Error('SWAP_SHIFT_NOT_FOUND: Ca của đồng nghiệp không còn tồn tại.');
    if (reqSh && (reqSh as any).status === 'CANCELLED') throw new Error('SWAP_SHIFT_CANCELLED: Ca của bạn đã bị hủy, không thể đổi.');
    if (tgtSh && (tgtSh as any).status === 'CANCELLED') throw new Error('SWAP_SHIFT_CANCELLED: Ca của đồng nghiệp đã bị hủy, không thể đổi.');
    // Chỉ chặn ca đã HỦY — ca HR vừa xếp còn nháp vẫn đổi được vì NV đã thấy
    // trên Lịch tuần (đồng bộ 100% với lịch hiển thị ở cổng NV).
    assertShiftsPublished([reqSh, tgtSh]);
    assertSwapDatesAllowed(
      [reqSh ? (reqSh as any).date : '', tgtSh ? (tgtSh as any).date : ''].filter(Boolean)
    );
    return singleWriterQueue.enqueue({
      entityType: 'PHIEU_DOI_CA',
      entityId: swapId,
      actorId: data.requesterId,
      execute: async () => {
        // Chống trùng phiếu: bấm đúp / retry mạng gửi 2 POST cùng nội dung thì
        // chỉ giữ 1 phiếu PENDING — phiếu sau bị từ chối rõ ràng, không tạo đôi.
        const existing = await this.repo.listSwapRequests().catch(() => []);
        const dup = (existing || []).find((s: any) =>
          (s as any).status === 'PENDING_PARTNER' &&
          (s as any).requester_id === data.requesterId &&
          (s as any).requester_assignment_id === data.requesterAssignmentId &&
          (s as any).target_employee_id === data.targetEmployeeId &&
          (s as any).target_assignment_id === data.targetAssignmentId
        );
        if (dup) {
          throw new Error('SWAP_DUPLICATE: Bạn đã có phiếu đổi ca cùng nội dung đang chờ duyệt, không cần gửi lại!');
        }
        const swap = await this.repo.createSwapRequest({
          swap_id: swapId,
          swap_kind: 'EMPLOYEE_SWAP',
          requester_id: data.requesterId,
          requester_assignment_id: data.requesterAssignmentId,
          target_employee_id: data.targetEmployeeId,
          target_assignment_id: data.targetAssignmentId,
          reason: data.reason,
          status: 'PENDING_PARTNER',
          bonus_amount: 0,
        });

        // Notify partner
        if (this.io) {
          this.io.to(`user:${data.targetEmployeeId}`).emit('swap.updated', {
            swapId,
            status: 'PENDING_PARTNER',
            from: data.requesterId,
          });
        }

        return swap;
      },
    });
  }

  /**
   * HR tạo phiếu điều phối nhường ca (mở cho cả chi nhánh nhận, không phụ cấp
   * người nhận làm thay khi duyệt). requester = chủ ca cần người làm thay.
   */
  async createDispatch(data: {
    requesterId: string;
    requesterAssignmentId: string;
    branchId: string;
    reason: string;
    actorId: string;
  }) {
    const shift = await this.repo.getShiftById(data.requesterAssignmentId);
    if (!shift) throw new Error('SHIFT_NOT_FOUND_FOR_DISPATCH');
    if ((shift as any).status === 'CANCELLED') throw new Error('SWAP_SHIFT_CANCELLED: Ca cần người làm thay đã bị hủy.');
    assertShiftsPublished([shift]);
    assertSwapDatesAllowed([(shift as any).date]);
    const swapId = `DISP_${Date.now()}`;
    return singleWriterQueue.enqueue({
      entityType: 'PHIEU_DOI_CA',
      entityId: swapId,
      actorId: data.actorId,
      execute: async () => {
        // HR_DISPATCH mở (chưa biết ai nhận) nên KHÔNG hủy OFF lúc tạo — người
        // nhận ca khi xác nhận sẽ tự mất OFF trùng ngày (xem nhánh accept).
        const swap = await this.repo.createSwapRequest({
          swap_id: swapId,
          swap_kind: 'HR_DISPATCH',
          requester_id: data.requesterId,
          requester_assignment_id: data.requesterAssignmentId,
          target_employee_id: '',
          target_assignment_id: '',
          reason: data.reason,
          status: 'PENDING_PARTNER',
          bonus_amount: 0,
        });

        if (this.io) {
          this.io.to(`branch:${data.branchId}`).emit('swap.updated', {
            swapId,
            status: 'PENDING_PARTNER',
            kind: 'HR_DISPATCH',
          });
        }

        return swap;
      },
    });
  }

  /**
   * HR chuyển ca hỗ trợ chi nhánh: A (có ca) nhường ca cho B (NV chính thức,
   * thường khác chi nhánh) làm thay. B xác nhận trên cổng NV là ca chuyển sang
   * B ngay (HR đã duyệt từ lúc gửi, không cần duyệt thêm). Từ chối thì ca ở
   * nguyên với A.
   */
  async createSupportRequest(data: {
    requesterAssignmentId: string;
    targetEmployeeId: string;
    reason: string;
    actorId: string;
  }) {
    const shift = await this.repo.getShiftById(data.requesterAssignmentId).catch(() => null);
    if (!shift) throw new Error('SWAP_SHIFT_NOT_FOUND: Ca nhường không còn tồn tại.');
    if ((shift as any).status === 'CANCELLED') throw new Error('SWAP_SHIFT_CANCELLED: Ca nhường đã bị hủy.');
    // Chỉ chặn ca đã HỦY — ca nháp HR vừa xếp vẫn nhường được (NV đã thấy trên
    // Lịch tuần), từ tuần hiện tại trở đi.
    assertShiftsPublished([shift]);
    const day = String((shift as any).date || '').slice(0, 10);
    const branchId = String((shift as any).branch_id || '');
    const shiftCode = (shift as any).shift_code as ShiftCode;
    assertSwapDatesAllowed([day]);
    const ownerId = String((shift as any).employee_id || '');
    if (!ownerId) throw new Error('SWAP_SHIFT_NOT_FOUND: Ca nhường chưa gán nhân viên.');
    const owner = await this.repo.getEmployeeById(ownerId).catch(() => null);
    if (!owner || (owner as any).employment_status === 'TERMINATED') {
      throw new Error('SUPPORT_OWNER_INVALID: Chủ ca đã nghỉ việc, không thể nhường ca này!');
    }
    const target = await this.repo.getEmployeeById(data.targetEmployeeId).catch(() => null);
    if (!target || (target as any).employment_status !== 'OFFICIAL') {
      throw new Error('SUPPORT_NOT_OFFICIAL: Chỉ điều nhân viên CHÍNH THỨC đi hỗ trợ chi nhánh!');
    }
    if (data.targetEmployeeId === ownerId) {
      throw new Error('SUPPORT_SAME_EMPLOYEE: Nhân viên nhận hỗ trợ phải khác chủ ca!');
    }
    // HR được quyền xếp ca thứ 3/ngày cho NV (quy định tối đa 2 ca/ngày chỉ
    // áp cho NV TỰ đổi ca với nhau) — chỉ chặn nhận TRÙNG ĐÚNG MÃ CA.
    const dayShifts = await this.repo.getShiftsForEmployee(data.targetEmployeeId, day, day).catch(() => []);
    const clash = (dayShifts || []).find((s: any) =>
      String((s as any)?.status || '').toUpperCase() !== 'CANCELLED' &&
      (normSheetDate((s as any)?.date) || String((s as any)?.date || '').slice(0, 10)) === day &&
      String((s as any)?.shift_code || '').toUpperCase() === String(shiftCode || '').toUpperCase()
    );
    if (clash) {
      throw new Error(`SUPPORT_SHIFT_CONFLICT: Nhân viên đã có ${shiftCode} ngày ${day}, không thể nhận trùng ca!`);
    }
    const swapId = `SUP_${Date.now()}_${Math.floor(Math.random() * 1000000)}`;
    return singleWriterQueue.enqueue({
      entityType: 'PHIEU_DOI_CA',
      entityId: swapId,
      actorId: data.actorId,
      execute: async () => {
        // Chống gửi đôi cùng nội dung đang chờ.
        const existing = await this.repo.listSwapRequests().catch(() => []);
        const dup = (existing || []).find((s: any) =>
          (s as any).status === 'PENDING_PARTNER' &&
          (s as any).swap_kind === 'HR_SUPPORT' &&
          (s as any).requester_assignment_id === data.requesterAssignmentId &&
          (s as any).target_employee_id === data.targetEmployeeId
        );
        if (dup) {
          throw new Error('SWAP_DUPLICATE: Đã có phiếu hỗ trợ y hệt đang chờ nhân viên xác nhận!');
        }
        const swap = await this.repo.createSwapRequest({
          swap_id: swapId,
          swap_kind: 'HR_SUPPORT',
          requester_id: ownerId,
          requester_assignment_id: data.requesterAssignmentId,
          target_employee_id: data.targetEmployeeId,
          target_assignment_id: '',
          reason: data.reason,
          status: 'PENDING_PARTNER',
          bonus_amount: 0,
          // Snapshot ca nhường để hiển thị + rà soát (ca gốc vẫn tra được qua assignment).
          support_branch_id: branchId,
          support_date: day,
          support_shift_code: shiftCode,
        } as any);

        // HR đã chỉ định B đi làm ngày này → ngày OFF của B (nếu có) mất NGAY
        // LẬP TỨC, không chờ B xác nhận (B từ chối thì hệ thống khôi phục OFF).
        const supportOffNotes = await this.cancelReceiverLeavesOnWorkDay(data.targetEmployeeId, day);

        if (this.io) {
          this.io.to(`user:${data.targetEmployeeId}`).emit('swap.updated', {
            swapId,
            status: 'PENDING_PARTNER',
            kind: 'HR_SUPPORT',
            from: data.actorId,
          });
          if (supportOffNotes.length > 0) {
            this.io.to(`user:${data.targetEmployeeId}`).emit('system:notification', {
              type: 'SYSTEM',
              origin: 'ADMIN',
              title: '📅 Ngày OFF đã chuyển thành ca làm việc',
              message: `${supportOffNotes.join(' ')} (HR đã điều bạn hỗ trợ ${shiftCode} ngày ${day} — vào Cổng NV xác nhận ca).`,
              timestamp: new Date().toISOString(),
            });
          }
        }

        return swap;
      },
    });
  }

  /**
   * Ngược với cancelReceiverLeavesOnWorkDay: ngày được duyệt NGHỈ mà đang có ca
   * làm trùng ngày đó thì TỰ ĐỘNG HỦY ca (CANCELLED) — nghỉ thì không còn ca.
   * So ngày sau chuẩn hóa để không lọt định dạng locale/serial Sheets.
   */
  private async cancelShiftsOnLeaveDay(employeeId: string, date: string): Promise<string[]> {
    const notes: string[] = [];
    try {
      const day = normSheetDate(date);
      if (!employeeId || !day) return notes;
      const shifts = await this.repo.getShiftsForEmployee(employeeId, day, day).catch(() => []);
      for (const s of shifts || []) {
        if (normSheetDate((s as any).date) !== day) continue;
        if ((s as any).status === 'CANCELLED') continue;
        await this.repo.updateShiftAssignment((s as any).assignment_id, { status: 'CANCELLED' }).catch(() => null);
        notes.push(`Ca ${(s as any).shift_code} ngày ${day} đã tự động hủy vì bạn nghỉ.`);
      }
    } catch { /* best-effort: đơn nghỉ vẫn ghi nhận, ca xử lý sau */ }
    return [...new Set(notes)];
  }

  /**
   * Nhận ca làm thay thì không thể đồng thời OFF: người nhận ca (đi làm) mà
   * đang có đơn OFF/nghỉ (đã duyệt hoặc chờ duyệt) đúng ngày ca đó thì hệ
   * thống TỰ ĐỘNG HỦY ngày OFF đó (ghi chú rõ, realtime + Sheets như mọi đổi
   * trạng thái). VD: A OFF ngày X, B nhường ca ngày X cho A — A đồng ý thì ngày
   * OFF của A mất, ca sang A, B nghỉ.
   * (public cho ScheduleExcelService import lịch Excel tái dùng hành vi này.)
   */
  public notifyEmployeesRealtime(items: { employeeId: string; title: string; message: string }[]): number {
    // Phát realtime thông báo cá nhân cho TỪNG nhân viên (dùng bởi nhập lịch
    // Excel): lịch tuần mới/sửa ca — đúng pattern `system:notification` như khi
    // xếp tay, nhân viên online thấy NGAY không cần tải lại trang.
    if (!this.io || !Array.isArray(items)) return 0;
    let sent = 0;
    for (const it of items) {
      if (!it?.employeeId) continue;
      try {
        this.io.to(`user:${it.employeeId}`).emit('system:notification', {
          type: 'SYSTEM',
          origin: 'ADMIN',
          title: it.title,
          message: it.message,
          timestamp: new Date().toISOString(),
        });
        sent += 1;
      } catch { /* non-fatal: thông báo cá nhân không chặn import */ }
    }
    return sent;
  }

  async cancelReceiverLeavesOnWorkDay(employeeId: string, date: string): Promise<string[]> {
    const notes: string[] = [];
    try {
      const day = normSheetDate(date);
      if (!employeeId || !day) return notes;
      const leaves = await this.repo.listLeaveRequests(undefined, employeeId).catch(() => []);
      for (const l of leaves || []) {
        const ld = normSheetDate((l as any).requested_date);
        const st = String((l as any).status || '');
        if (ld !== day) continue;
        if (st !== 'APPROVED' && st !== 'PENDING') continue;
        await this.repo.updateLeaveRequest(
          (l as any).request_id,
          'CANCELLED',
          'SYSTEM',
          `Tự động hủy: nhận làm thay ca ngày ${day} — đi làm thì không còn OFF.`
        ).catch(() => null);
        const kind = (l as any).leave_type === 'HANG_TUAN' ? 'ngày OFF' : 'đơn nghỉ';
        notes.push(`Ngày ${kind} ${day} của bạn đã tự động hủy vì bạn nhận làm ca này.`);
      }
    } catch { /* best-effort: ca vẫn chuyển, OFF xử lý sau */ }
    return [...new Set(notes)];
  }

  /**
   * RÀNG BUỘC: nhân viên TỰ đổi ca với nhau thì TỐI ĐA 2 ca LIVE/ngày.
   * Chỉ dùng cho các luồng NV tự bấm đổi/nhận ca (đổi 1 chiều, tráo tay đôi,
   * thêm ca thử việc). HR xếp tay / điều phối / hỗ trợ chi nhánh thì ĐƯỢC phép
   * xếp ca thứ 3 trong ngày (chỉ chặn trùng đúng mã ca).
   * - `excludeAssignmentId`: ca đang được chuyển ĐI của chính NV đó (tráo tay
   *   đôi cùng ngày) — sau giao dịch không còn thuộc NV nên không tính.
   */
  private async assertCanReceiveShift(data: {
    employeeId: string;
    date: string;
    shiftCode?: string;
    excludeAssignmentId?: string;
  }): Promise<void> {
    const emp = String(data.employeeId || '').trim();
    const day = normSheetDate(data.date) || String(data.date || '').slice(0, 10);
    if (!emp || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return;
    const exclude = String(data.excludeAssignmentId || '');
    const shifts = await this.repo.getShiftsForEmployee(emp, day, day).catch(() => []);
    const live = (shifts || []).filter((s: any) =>
      String((s as any)?.status || '').toUpperCase() !== 'CANCELLED' &&
      (normSheetDate((s as any)?.date) || String((s as any)?.date || '').slice(0, 10)) === day &&
      (!exclude || String((s as any)?.assignment_id || '') !== exclude)
    );
    const code = String(data.shiftCode || '');
    if (code && live.some((s: any) => String((s as any)?.shift_code || '') === code)) {
      throw new Error(`SUPPORT_SHIFT_CONFLICT: Nhân viên đã có ${code} ngày ${day}, không thể nhận trùng ca!`);
    }
    if (live.length >= 2) {
      const label = live.map((s: any) => s.shift_code).filter(Boolean).join(' + ');
      throw new Error(
        `MAX_2_SHIFTS_PER_DAY: Nhân viên ${emp} ngày ${day} đã có ${live.length} ca (${label}) — quy định tối đa 2 ca/ngày, không thể nhận thêm ca thứ 3!`
      );
    }
  }

  /**
   * Dọn phiếu trùng y hệt còn chờ sau khi 1 phiếu đã chốt (APPROVED/REJECTED):
   * dữ liệu cũ gửi đôi để lại 2 phiếu PENDING cùng nội dung — duyệt phiếu này
   * mà để phiếu kia lại thì B bấm tiếp sẽ hoán đổi NGƯỢC lịch về chủ cũ.
   */
  private async cancelSiblingPendingSwaps(keepSwapId: string, ref: any): Promise<number> {
    try {
      const all = await this.repo.listSwapRequests().catch(() => []);
      let n = 0;
      for (const s of all || []) {
        if ((s as any).swap_id === keepSwapId) continue;
        if ((s as any).status !== 'PENDING_PARTNER') continue;
        if ((s as any).swap_kind !== (ref as any).swap_kind) continue;
        if ((s as any).requester_assignment_id !== (ref as any).requester_assignment_id) continue;
        if ((s as any).target_employee_id !== (ref as any).target_employee_id) continue;
        if ((s as any).target_assignment_id !== (ref as any).target_assignment_id) continue;
        await this.repo.updateSwapRequest((s as any).swap_id, {
          status: 'CANCELLED',
          rejection_reason: 'Tự động hủy: trùng phiếu đã xử lý',
        } as any).catch(() => null);
        n++;
      }
      return n;
    } catch {
      return 0;
    }
  }

  async respondSwapPartner(swapId: string, partnerId: string, accept: boolean) {
    return singleWriterQueue.enqueue({
      entityType: 'PHIEU_DOI_CA',
      entityId: swapId,
      actorId: partnerId,
      execute: async () => {
        let swap = await this.repo.getSwapById(swapId);
        if (!swap) throw new Error('SWAP_REQUEST_NOT_FOUND');
        // Tự chữa dữ liệu cũ gửi đôi cùng mili-giây (2 dòng trùng swap_id, 1 đã
        // xử lý + 1 PENDING ma): đồng bộ tất cả về trạng thái cao nhất để banner
        // B hết kẹt — click tiếp theo nhận đúng trạng thái thật từ server.
        try {
          const allSwaps = await this.repo.listSwapRequests().catch(() => []);
          const sameId = (allSwaps || []).filter((s: any) => (s as any).swap_id === swapId);
          if (sameId.length > 1) {
            const rank = (st: string) =>
              st === 'APPROVED' ? 3 : st === 'PARTNER_ACCEPTED' ? 2
                : (st === 'REJECTED' || st === 'CANCELLED') ? 1 : 0;
            const best = sameId.reduce((a: any, b: any) =>
              rank(String((b as any).status)) >= rank(String((a as any).status)) ? b : a);
            if (String((best as any).status) !== 'PENDING_PARTNER') {
              await this.repo.updateSwapRequest(swapId, { status: (best as any).status } as any);
              swap = (await this.repo.getSwapById(swapId)) || swap;
            }
          }
        } catch { /* best-effort: guard bên dưới vẫn quyết định đúng */ }
        // Phiếu chỉ được xử lý 1 lần khi đang chờ B xác nhận — bấm đúp Đồng ý /
        // danh sách cũ retry mà duyệt lại sẽ hoán đổi NGƯỢC lịch về chủ cũ nhưng
        // vẫn báo thành công (reload thấy phiếu/lịch như chưa đổi).
        if ((swap as any).status !== 'PENDING_PARTNER') {
          const label = (swap as any).status === 'APPROVED' ? 'đã duyệt xong'
            : (swap as any).status === 'REJECTED' ? 'đã bị từ chối'
            : (swap as any).status === 'CANCELLED' ? 'đã bị hủy'
            : `đang ở trạng thái ${(swap as any).status}`;
          throw new Error(`SWAP_ALREADY_HANDLED: Phiếu này ${label} rồi, không xử lý lại! Tải lại danh sách.`);
        }
        const isOpenDispatch =
          (swap as any).swap_kind === 'HR_DISPATCH' && !swap.target_employee_id;
        if (!isOpenDispatch && swap.target_employee_id !== partnerId) {
          throw new Error('SWAP_FORBIDDEN');
        }
        if (swap.requester_id === partnerId) {
          throw new Error('CANNOT_ACCEPT_OWN_DISPATCH: Không thể tự nhận ca mình nhờ.');
        }
        // Đồng ý phiếu ngoài tuần hiện tại -> chặn (kể cả tráo tay đôi tự hoàn tất).
        // Từ chối thì luôn cho qua để dọn phiếu.
        if (accept) {
          const dates: string[] = [];
          const rSh = swap.requester_assignment_id
            ? await this.repo.getShiftById(swap.requester_assignment_id).catch(() => null)
            : null;
          const tSh = swap.target_assignment_id
            ? await this.repo.getShiftById(swap.target_assignment_id).catch(() => null)
            : null;
          if (rSh) dates.push((rSh as any).date);
          if (tSh) dates.push((tSh as any).date);
          if (dates.length > 0) assertSwapDatesAllowed(dates);
          // Ca phải còn ở trạng thái đã publish lúc B nhận (chặn ca bị gỡ/hủy sau khi gửi).
          assertShiftsPublished([rSh, tSh]);
        }

        // NV tự thỏa thuận với nhau: B bấm Đồng ý là chuyển ca ngay,
        // KHÔNG cần HR duyệt nữa (không phụ cấp).
        // - Tráo tay đôi (A ⇄ B, đủ 2 ca): hoán đổi người trực.
        // - Nhờ làm thay 1 chiều (không có ca đối ứng): chuyển ca A sang B.
        // HR chuyển ca hỗ trợ chi nhánh (A nhường ca cho B): B đồng ý là ca
        // chuyển sang B ngay (HR đã duyệt từ lúc gửi, không phụ cấp).
        if ((swap as any).swap_kind === 'HR_SUPPORT') {
          if (!accept) {
            const supportRejected = await this.repo.updateSwapRequest(swapId, {
              status: 'REJECTED',
              rejection_reason: 'Nhân viên từ chối hỗ trợ chi nhánh',
              partner_responded_at: new Date().toISOString(),
            } as any);
            // B từ chối → khôi phục ngày OFF đã tự hủy lúc HR tạo phiếu (nếu ngày
            // đó hiện không còn OFF hiệu lực và B cũng không có ca nào).
            try {
              const rejDay = String((swap as any).support_date || '').slice(0, 10) ||
                await this.repo.getShiftById(swap.requester_assignment_id)
                  .then((s: any) => String(s?.date || '').slice(0, 10)).catch(() => '');
              const rejTarget = String((swap as any).target_employee_id || '');
              if (rejDay && rejTarget) {
                const [rejLeaves, rejShifts] = await Promise.all([
                  this.repo.listLeaveRequests(undefined, rejTarget).catch(() => []),
                  this.repo.getShiftsForEmployee(rejTarget, rejDay, rejDay).catch(() => []),
                ]);
                const stillOff = (rejLeaves || []).some((l: any) =>
                  normSheetDate((l as any).requested_date) === normSheetDate(rejDay) &&
                  ((l as any).status === 'APPROVED' || (l as any).status === 'PENDING'));
                const hasShift = (rejShifts || []).some((s: any) => (s as any).status !== 'CANCELLED');
                // Không khôi phục quá quota 2 OFF/tuần và không khôi phục đè ngày
                // đã có ca (tránh tạo lại cảnh báo trùng).
                let quotaOk = true;
                try {
                  const wk = weekRangeOf(rejDay);
                  const weekOffs = (rejLeaves || []).filter((l: any) =>
                    (l as any).leave_type === 'HANG_TUAN' &&
                    ((l as any).status === 'APPROVED' || (l as any).status === 'PENDING') &&
                    normSheetDate((l as any).requested_date) >= wk.mon &&
                    normSheetDate((l as any).requested_date) <= wk.sun);
                  quotaOk = weekOffs.length < 2;
                } catch { quotaOk = true; }
                if (!stillOff && !hasShift && quotaOk) {
                  const tgt = await this.repo.getEmployeeById(rejTarget).catch(() => null);
                  const nowIso = new Date().toISOString();
                  await this.repo.createLeaveRequest({
                    request_id: `LEAVE_${Date.now()}_${Math.floor(Math.random() * 100000)}`,
                    employee_id: rejTarget,
                    branch_id: (tgt as any)?.default_branch_id || (tgt as any)?.branch_id || '',
                    leave_type: 'HANG_TUAN',
                    requested_date: rejDay,
                    reason: 'Khôi phục ngày OFF do từ chối ca hỗ trợ',
                    status: 'APPROVED',
                    reviewed_by: 'SYSTEM',
                    reviewed_at: nowIso,
                    review_note: 'Tự động khôi phục OFF đã hủy khi tạo phiếu hỗ trợ',
                  });
                  if (this.io) {
                    this.io.to(`user:${rejTarget}`).emit('system:notification', {
                      type: 'SYSTEM',
                      origin: 'ADMIN',
                      title: '📅 Đã khôi phục ngày OFF',
                      message: `Bạn đã từ chối ca hỗ trợ ngày ${rejDay} nên ngày OFF được khôi phục.`,
                      timestamp: new Date().toISOString(),
                    });
                  }
                }
              }
            } catch { /* best-effort: phiếu đã từ chối, OFF khôi phục sau */ }
            await this.cancelSiblingPendingSwaps(swapId, swap);
            if (this.io) {
              this.io.to(`user:${swap.requester_id}`).emit('swap.updated', { swapId, status: 'REJECTED' });
            }
            return supportRejected;
          }
          // Ca nhường phải còn nguyên (đã publish, vẫn thuộc A) lúc B nhận.
          const coverShift = await this.repo.getShiftById(swap.requester_assignment_id).catch(() => null);
          if (!coverShift) {
            throw new Error('SHIFTS_NOT_FOUND_FOR_SWAP: Ca nhường không còn tồn tại!');
          }
          if ((coverShift as any).status === 'CANCELLED') {
            throw new Error('SWAP_SHIFT_CANCELLED: Ca nhường đã bị hủy!');
          }
          assertShiftsPublished([coverShift]);
          assertSwapDatesAllowed([String((coverShift as any).date || '').slice(0, 10)]);
          if (String((coverShift as any).employee_id || '') !== String(swap.requester_id || '')) {
            throw new Error('SWAP_SHIFT_CHANGED: Ca nhường đã đổi chủ trước khi bạn xác nhận, phiếu này không còn hiệu lực!');
          }
          const supDate = String((coverShift as any).date || '').slice(0, 10);
          const supCode = (coverShift as any).shift_code as ShiftCode;
          // Người nhận lúc xác nhận vẫn phải là NV chính thức (lúc tạo đã check,
          // nhưng hồ sơ có thể đổi sang thử việc/nghỉ trong lúc chờ).
          const partnerEmp = await this.repo.getEmployeeById(partnerId).catch(() => null);
          if (!partnerEmp || (partnerEmp as any).employment_status !== 'OFFICIAL') {
            throw new Error('SUPPORT_NOT_OFFICIAL: Chỉ nhân viên CHÍNH THỨC mới được nhận ca hỗ trợ!');
          }
          const empDayShifts = await this.repo.getShiftsForEmployee(partnerId, supDate, supDate).catch(() => []);
          const empClash = (empDayShifts || []).find((s: any) =>
            (s as any).shift_code === supCode && (s as any).status !== 'CANCELLED');
          if (empClash) {
            throw new Error(`SUPPORT_SHIFT_CONFLICT: Bạn đã có ${supCode} ngày ${supDate}, không thể nhận thêm ca hỗ trợ trùng ca!`);
          }
          // HR được quyền điều ca thứ 3/ngày — không chặn MAX_2 ở luồng hỗ trợ
          // chi nhánh (quy định 2 ca/ngày chỉ áp cho NV tự đổi ca với nhau).
          await this.repo.updateShiftAssignment(coverShift.assignment_id, {
            employee_id: partnerId,
            // Ca đã publish rồi chuyển chủ: phải giữ PUBLISHED, nếu rơi về
            // DRAFT thì NV nhận ca thấy "chờ duyệt (chưa tính công)" oan.
            status: 'PUBLISHED',
            schedule_version: (coverShift.schedule_version || 0) + 1,
          });
          // B đi làm ca này thì ngày OFF (nếu có) của B ngày đó tự hủy.
          const supportOffNotes = await this.cancelReceiverLeavesOnWorkDay(partnerId, supDate);
          const supportApproved = await this.repo.updateSwapRequest(swapId, {
            status: 'APPROVED',
            partner_responded_at: new Date().toISOString(),
            approved_by: partnerId,
            approved_at: new Date().toISOString(),
            bonus_amount: 0,
          } as any);
          await this.cancelSiblingPendingSwaps(swapId, swap);
          if (this.io) {
            this.io.to(`user:${swap.requester_id}`).emit('swap.updated', { swapId, status: 'APPROVED' });
            this.io.to(`user:${partnerId}`).emit('swap.updated', { swapId, status: 'APPROVED' });
          }
          return { ...supportApproved, _warnings: supportOffNotes } as any;
        }
        if (!isOpenDispatch && accept && (swap as any).swap_kind !== 'HR_DISPATCH') {
          if (!swap.target_assignment_id) {
            const coverShift = await this.repo.getShiftById(swap.requester_assignment_id);
            if (!coverShift) {
              throw new Error('SHIFTS_NOT_FOUND_FOR_SWAP');
            }
            // Chặn nhận ca thứ 3 trong ngày (B đã đủ 2 ca live).
            await this.assertCanReceiveShift({
              employeeId: swap.target_employee_id,
              date: String((coverShift as any).date || '').slice(0, 10),
              shiftCode: String((coverShift as any).shift_code || ''),
            });
            await this.repo.updateShiftAssignment(coverShift.assignment_id, {
              employee_id: swap.target_employee_id,
              status: 'PUBLISHED',
              schedule_version: coverShift.schedule_version + 1,
            });
            // Người nhận đi làm ca này thì ngày OFF (nếu có) của họ ngày đó tự hủy.
            const coverOffNotes = await this.cancelReceiverLeavesOnWorkDay(
              swap.target_employee_id, String((coverShift as any).date || '').slice(0, 10));
            const autoCover = await this.repo.updateSwapRequest(swapId, {
              status: 'APPROVED',
              partner_responded_at: new Date().toISOString(),
              approved_by: partnerId,
              approved_at: new Date().toISOString(),
              bonus_amount: 0,
            });
            // Phiếu chốt thì dọn phiếu trùng y hệt còn chờ (kẻo duyệt tiếp hoán ngược).
            await this.cancelSiblingPendingSwaps(swapId, swap);

            const coverWarnings: string[] = [...coverOffNotes];
            try {
              const day = (coverShift.date || '').slice(0, 10);
              const empShifts = await this.repo.getShiftsForEmployee(swap.target_employee_id, day, day).catch(() => []);
              const dayCount = (empShifts || []).filter(
                (s: any) => (s.date || '').slice(0, 10) === day && s.status !== 'CANCELLED'
              ).length;
              if (dayCount > 1) {
                coverWarnings.push(`${swap.target_employee_id} làm ${dayCount} ca ngày ${day} (mỗi ca điểm danh độc lập).`);
              }
            } catch { /* best-effort */ }

            if (this.io) {
              this.io.to(`user:${swap.requester_id}`).emit('swap.updated', { swapId, status: 'APPROVED' });
              this.io.to(`user:${swap.target_employee_id}`).emit('swap.updated', { swapId, status: 'APPROVED' });
            }

            return { ...autoCover, _warnings: coverWarnings };
          }
          const reqShift = await this.repo.getShiftById(swap.requester_assignment_id);
          const tgtShift = await this.repo.getShiftById(swap.target_assignment_id);
          if (!reqShift || !tgtShift) {
            throw new Error('SHIFTS_NOT_FOUND_FOR_SWAP');
          }
          // Re-check lúc chốt tráo tay đôi: 2 bên còn đi làm, không trùng ca và
          // KHÔNG vượt 2 ca/ngày ở ngày nhận (trừ ca chính mình chuyển đi cùng ngày).
          for (const [empId, sh, giveAway] of [
            [swap.target_employee_id, reqShift, tgtShift],
            [swap.requester_id, tgtShift, reqShift],
          ] as any[]) {
            const e = await this.repo.getEmployeeById(empId).catch(() => null);
            if (!e || (e as any).employment_status === 'TERMINATED') {
              throw new Error('SWAP_EMPLOYEE_INVALID: Một bên đã nghỉ việc, phiếu tráo không còn hiệu lực!');
            }
            await this.assertCanReceiveShift({
              employeeId: empId,
              date: String((sh as any)?.date || '').slice(0, 10),
              shiftCode: String((sh as any)?.shift_code || ''),
              excludeAssignmentId: String((giveAway as any)?.assignment_id || ''),
            });
          }
          await this.repo.updateShiftAssignment(reqShift.assignment_id, {
            employee_id: swap.target_employee_id,
            status: 'PUBLISHED',
            schedule_version: reqShift.schedule_version + 1,
          });
          await this.repo.updateShiftAssignment(tgtShift.assignment_id, {
            employee_id: swap.requester_id,
            status: 'PUBLISHED',
            schedule_version: tgtShift.schedule_version + 1,
          });
          // Mỗi bên nhận ca mới thì ngày OFF (nếu có) của họ ngày ca đó tự hủy.
          const twoWayOffNotes = [
            ...(await this.cancelReceiverLeavesOnWorkDay(
              swap.target_employee_id, String((reqShift as any).date || '').slice(0, 10))),
            ...(await this.cancelReceiverLeavesOnWorkDay(
              swap.requester_id, String((tgtShift as any).date || '').slice(0, 10))),
          ];
          const autoApproved = await this.repo.updateSwapRequest(swapId, {
            status: 'APPROVED',
            partner_responded_at: new Date().toISOString(),
            approved_by: partnerId,
            approved_at: new Date().toISOString(),
            bonus_amount: 0,
          });
          // Phiếu chốt thì dọn phiếu trùng y hệt còn chờ (kẻo duyệt tiếp hoán ngược).
          await this.cancelSiblingPendingSwaps(swapId, swap);

          const warnings: string[] = [...twoWayOffNotes];
          try {
            // Mỗi bên tính đúng ngày ca mình nhận (requester nhận ca tgtShift,
            // target nhận ca reqShift).
            for (const [empId, sh] of [[swap.requester_id, tgtShift], [swap.target_employee_id, reqShift]] as any[]) {
              const day = String((sh as any)?.date || '').slice(0, 10);
              const empShifts = await this.repo.getShiftsForEmployee(empId, day, day).catch(() => []);
              const dayCount = (empShifts || []).filter(
                (s: any) => (s.date || '').slice(0, 10) === day && s.status !== 'CANCELLED'
              ).length;
              if (dayCount > 1) {
                warnings.push(`${empId} làm ${dayCount} ca ngày ${day} (mỗi ca điểm danh độc lập).`);
              }
            }
          } catch { /* best-effort */ }

          if (this.io) {
            this.io.to(`user:${swap.requester_id}`).emit('swap.updated', { swapId, status: 'APPROVED' });
            this.io.to(`user:${swap.target_employee_id}`).emit('swap.updated', { swapId, status: 'APPROVED' });
          }

          return { ...autoApproved, _warnings: warnings };
        }

        const newStatus = accept ? 'PARTNER_ACCEPTED' : 'REJECTED';
        const updated = await this.repo.updateSwapRequest(swapId, {
          ...(isOpenDispatch && accept ? { target_employee_id: partnerId } : {}),
          status: newStatus,
          partner_responded_at: new Date().toISOString(),
        });
        // Từ chối thì dọn luôn phiếu trùng y hệt còn chờ để banner B hết kẹt.
        // Đồng ý dispatch mở cũng dọn các phiếu mở trùng ca để không còn 2 phiếu cùng mở.
        if (!accept) {
          await this.cancelSiblingPendingSwaps(swapId, swap);
        } else if (isOpenDispatch) {
          await this.cancelSiblingPendingSwaps(swapId, { ...swap, target_employee_id: partnerId } as any);
        }

        if (this.io) {
          this.io.to(`user:${swap.requester_id}`).emit('swap.updated', {
            swapId,
            status: newStatus,
          });
          if (isOpenDispatch && accept) {
            this.io.to(`user:${partnerId}`).emit('swap.updated', {
              swapId,
              status: newStatus,
            });
          }
        }

        return updated;
      },
    });
  }

  /**
   * Rà soát toàn bộ phiếu đổi/tráo ca sai quy định (ca nằm NGOÀI tuần Mon-Sun
   * chứa ngày gửi phiếu): hủy phiếu + trả lịch từng NV về chủ ban đầu.
   * - Phiếu đúng tuần (kể cả tuần cũ đã qua) -> giữ nguyên.
   * - APPROVED rồi -> đảo ngược người trực về chủ gốc (bỏ qua ca đã đổi chủ sau đó).
   * - PENDING/PARTNER_ACCEPTED -> chỉ hủy phiếu (ca chưa hề bị đụng).
   * Idempotent: phiếu REJECTED/CANCELLED bỏ qua.
   */
  async auditOutOfWeekSwaps(actorId: string): Promise<{ checked: number; violations: any[] }> {
    const all = await this.repo.listSwapRequests().catch(() => []);
    const violations: any[] = [];
    for (const sw of all || []) {
      const status = (sw as any).status;
      if (status === 'REJECTED' || status === 'CANCELLED') continue;
      const createdVn = vnDateOf((sw as any).created_at);
      if (!createdVn) continue;
      const createdWk = weekRangeOf(createdVn);
      const ids = [(sw as any).requester_assignment_id, (sw as any).target_assignment_id].filter(Boolean);
      const dates: string[] = [];
      const missing: string[] = [];
      for (const id of ids) {
        const sh: any = await this.repo.getShiftById(id).catch(() => null);
        if (!sh) missing.push(id);
        else dates.push(String(sh.date || '').slice(0, 10));
      }
      // Phiếu hỗ trợ chi nhánh không có ca gốc — kiểm tra theo ngày hỗ trợ.
      const supportDate = String((sw as any).support_date || '').slice(0, 10);
      if (supportDate) dates.push(supportDate);
      const bad = dates.filter(d => !d || d < createdWk.mon || d > createdWk.sun);
      if (bad.length === 0 && missing.length === 0) continue;
      // Phiếu hỗ trợ đã chốt là lịch sử công đã làm — giữ nguyên, không hoàn lịch.
      if ((sw as any).swap_kind === 'HR_SUPPORT' && status === 'APPROVED') continue;

      // --- Hoàn trả lịch về chủ ban đầu (chỉ khi phiếu đã APPROVED) ---
      const reverted: string[] = [];
      const skipped: string[] = [];
      if (status === 'APPROVED') {
        const reqId = (sw as any).requester_id;
        const tgtId = (sw as any).target_employee_id;
        const reqAid = (sw as any).requester_assignment_id;
        const tgtAid = (sw as any).target_assignment_id;
        const restore = async (aid: string, originalHolder: string, counterparty: string) => {
          if (!aid || !originalHolder) return;
          const sh: any = await this.repo.getShiftById(aid).catch(() => null);
          if (!sh) { skipped.push(`${aid}: ca không còn — bỏ qua`); return; }
          if (sh.employee_id === originalHolder) { reverted.push(`${aid}: đã đúng chủ ${originalHolder}`); return; }
          if (counterparty && sh.employee_id !== counterparty) {
            skipped.push(`${aid}: đang thuộc ${sh.employee_id} (đã đổi chủ sau đó) — giữ nguyên`);
            return;
          }
          await this.repo.updateShiftAssignment(aid, {
            employee_id: originalHolder,
            status: 'PUBLISHED',
            schedule_version: (sh.schedule_version || 0) + 1,
          });
          reverted.push(`${aid}: trả về ${originalHolder}`);
        };
        if (tgtAid) {
          await restore(reqAid, reqId, tgtId); // tráo 2 chiều
          await restore(tgtAid, tgtId, reqId);
        } else {
          await restore(reqAid, reqId, tgtId); // nhờ làm thay 1 chiều / điều phối
        }
      }

      const reason = missing.length > 0 && bad.length === 0
        ? `Ca gốc không còn tồn tại (${missing.join(', ')})`
        : `Ca ngày ${[...new Set(dates)].join(', ') || '?'} ngoài tuần gửi phiếu (${createdWk.mon} → ${createdWk.sun})`;
      await singleWriterQueue.enqueue({
        entityType: 'PHIEU_DOI_CA',
        entityId: (sw as any).swap_id,
        actorId,
        execute: async () => {
          const fresh: any = await this.repo.getSwapById((sw as any).swap_id).catch(() => null);
          if (!fresh || fresh.status === 'REJECTED' || fresh.status === 'CANCELLED') return fresh;
          return this.repo.updateSwapRequest((sw as any).swap_id, {
            status: 'CANCELLED',
            rejection_reason: 'Hủy do đổi/tráo ca ngoài tuần hiện tại (sai quy định) — đã trả lịch về ban đầu.',
            approved_by: actorId,
            approved_at: new Date().toISOString(),
          } as any);
        },
      });
      if (this.io) {
        try {
          this.io.emit('data:updated', { entity: 'swaps', data: { action: 'audit-cancel-out-of-week', swapId: (sw as any).swap_id }, timestamp: new Date().toISOString() });
        } catch { /* non-fatal */ }
      }
      violations.push({
        swap_id: (sw as any).swap_id,
        swap_kind: (sw as any).swap_kind || 'EMPLOYEE_SWAP',
        status,
        created_at: (sw as any).created_at,
        createdWeek: createdWk,
        shiftDates: [...new Set(dates)],
        reason,
        reverted,
        skipped,
      });
    }
    return { checked: (all || []).length, violations };
  }

  /** Phiếu điều phối mở (HR_DISPATCH + PENDING_PARTNER) của 1 chi nhánh cho NV nhận ca. */
  async listOpenDispatches(branchId: string) {
    const all = await this.repo.listSwapRequests();
    const out: any[] = [];
    for (const s of all) {
      if ((s as any).swap_kind !== 'HR_DISPATCH' || s.status !== 'PENDING_PARTNER') continue;
      const shift = await this.repo.getShiftById(s.requester_assignment_id).catch(() => null);
      if (!shift) continue;
      if (branchId !== '*' && canonicalBranch((shift as any).branch_id) !== canonicalBranch(branchId)) continue;
      out.push({ ...s, shift });
    }
    return out.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  }

  async approveSwapManager(swapId: string, managerId: string, accept: boolean, reason?: string) {
    return singleWriterQueue.enqueue({
      entityType: 'PHIEU_DOI_CA',
      entityId: swapId,
      actorId: managerId,
      execute: async () => {
        const swap = await this.repo.getSwapById(swapId);
        if (!swap || swap.status !== 'PARTNER_ACCEPTED') {
          throw new Error('SWAP_NOT_READY_FOR_APPROVAL');
        }
        // Duyệt phiếu ngoài tuần hiện tại -> chặn. Từ chối thì luôn cho qua.
        if (accept) {
          const dates: string[] = [];
          const rSh = swap.requester_assignment_id
            ? await this.repo.getShiftById(swap.requester_assignment_id).catch(() => null)
            : null;
          const tSh = swap.target_assignment_id
            ? await this.repo.getShiftById(swap.target_assignment_id).catch(() => null)
            : null;
          if (rSh) dates.push((rSh as any).date);
          if (tSh) dates.push((tSh as any).date);
          if (dates.length > 0) assertSwapDatesAllowed(dates);
          // HR duyệt cũng yêu cầu ca còn published (không duyệt ca nháp/hủy).
          assertShiftsPublished([rSh, tSh]);
        }

        if (!accept) {
          const rejectedSwap = await this.repo.updateSwapRequest(swapId, {
            status: 'REJECTED',
            rejection_reason: reason || 'Từ chối bởi quản lý',
            approved_by: managerId,
            approved_at: new Date().toISOString(),
          });
          await this.cancelSiblingPendingSwaps(swapId, swap);
          // Báo realtime cả 2 phía để cổng NV/Banner cập nhật ngay, không chờ poll.
          if (this.io) {
            this.io.to(`user:${swap.requester_id}`).emit('swap.updated', { swapId, status: 'REJECTED' });
            if (swap.target_employee_id) {
              this.io.to(`user:${swap.target_employee_id}`).emit('swap.updated', { swapId, status: 'REJECTED' });
            }
          }
          return rejectedSwap;
        }

        // HR điều phối nhường ca: chuyển 1 chiều ca cho người nhận (không phụ cấp).
        // NV tự tráo (EMPLOYEE_SWAP): hoán đổi 2 ca, KHÔNG phụ cấp.
        if ((swap as any).swap_kind === 'HR_DISPATCH') {
          const coverShift = await this.repo.getShiftById(swap.requester_assignment_id);
          if (!coverShift) {
            throw new Error('SHIFTS_NOT_FOUND_FOR_SWAP');
          }
          // HR điều phối được quyền giao ca thứ 3/ngày — chỉ chặn nếu người
          // nhận đã có ĐÚNG MÃ CA đó trong ngày (quy định 2 ca/ngày chỉ áp
          // cho NV tự đổi ca với nhau).
          const dispDay = String((coverShift as any).date || '').slice(0, 10);
          const dispShifts = await this.repo.getShiftsForEmployee(swap.target_employee_id, dispDay, dispDay).catch(() => []);
          if ((dispShifts || []).some((s: any) =>
            String((s as any)?.status || '').toUpperCase() !== 'CANCELLED' &&
            String((s as any)?.shift_code || '') === String((coverShift as any).shift_code || '')
          )) {
            throw new Error(`SUPPORT_SHIFT_CONFLICT: Nhân viên đã có ${(coverShift as any).shift_code} ngày ${dispDay}, không thể nhận trùng ca!`);
          }
          await this.repo.updateShiftAssignment(coverShift.assignment_id, {
            employee_id: swap.target_employee_id,
            status: 'PUBLISHED',
            schedule_version: coverShift.schedule_version + 1,
          });
          // Người nhận đi làm ca này thì ngày OFF (nếu có) của họ ngày đó tự hủy.
          const dispatchOffNotes = await this.cancelReceiverLeavesOnWorkDay(
            swap.target_employee_id, String((coverShift as any).date || '').slice(0, 10));

          const updatedDispatch = await this.repo.updateSwapRequest(swapId, {
            status: 'APPROVED',
            approved_by: managerId,
            approved_at: new Date().toISOString(),
            bonus_amount: 0,
          });
          await this.cancelSiblingPendingSwaps(swapId, swap);

          const dispatchWarnings: string[] = [...dispatchOffNotes];
          try {
            const day = (coverShift.date || '').slice(0, 10);
            const empShifts = await this.repo.getShiftsForEmployee(swap.target_employee_id, day, day).catch(() => []);
            const dayCount = (empShifts || []).filter(
              (s: any) => (s.date || '').slice(0, 10) === day && s.status !== 'CANCELLED'
            ).length;
            if (dayCount > 1) {
              dispatchWarnings.push(`${swap.target_employee_id} làm ${dayCount} ca ngày ${day} (mỗi ca điểm danh độc lập).`);
            }
          } catch { /* best-effort */ }

          if (this.io) {
            this.io.to(`user:${swap.requester_id}`).emit('swap.updated', { swapId, status: 'APPROVED' });
            this.io.to(`user:${swap.target_employee_id}`).emit('swap.updated', { swapId, status: 'APPROVED' });
          }

          return { ...updatedDispatch, _warnings: dispatchWarnings };
        }

        // Swap the assignments
        const reqShift = await this.repo.getShiftById(swap.requester_assignment_id);
        const tgtShift = await this.repo.getShiftById(swap.target_assignment_id);

        if (!reqShift || !tgtShift) {
          throw new Error('SHIFTS_NOT_FOUND_FOR_SWAP');
        }

        // Chặn tráo vượt 2 ca/ngày ở ngày nhận (trừ ca chính mình chuyển đi cùng ngày).
        await this.assertCanReceiveShift({
          employeeId: swap.target_employee_id,
          date: String((reqShift as any).date || '').slice(0, 10),
          shiftCode: String((reqShift as any).shift_code || ''),
          excludeAssignmentId: String((tgtShift as any).assignment_id || ''),
        });
        await this.assertCanReceiveShift({
          employeeId: swap.requester_id,
          date: String((tgtShift as any).date || '').slice(0, 10),
          shiftCode: String((tgtShift as any).shift_code || ''),
          excludeAssignmentId: String((reqShift as any).assignment_id || ''),
        });

        // Multi-tab atomic update check: if partial fails, singleWriterQueue handles reconciliation
        await this.repo.updateShiftAssignment(reqShift.assignment_id, {
          employee_id: swap.target_employee_id,
          status: 'PUBLISHED',
          schedule_version: reqShift.schedule_version + 1,
        });

        await this.repo.updateShiftAssignment(tgtShift.assignment_id, {
          employee_id: swap.requester_id,
          status: 'PUBLISHED',
          schedule_version: tgtShift.schedule_version + 1,
        });
        // Mỗi bên nhận ca mới thì ngày OFF (nếu có) của họ ngày ca đó tự hủy.
        const mgrOffNotes = [
          ...(await this.cancelReceiverLeavesOnWorkDay(
            swap.target_employee_id, String((reqShift as any).date || '').slice(0, 10))),
          ...(await this.cancelReceiverLeavesOnWorkDay(
            swap.requester_id, String((tgtShift as any).date || '').slice(0, 10))),
        ];

        const updatedSwap = await this.repo.updateSwapRequest(swapId, {
          status: 'APPROVED',
          approved_by: managerId,
          approved_at: new Date().toISOString(),
          bonus_amount: 0,
        });
        await this.cancelSiblingPendingSwaps(swapId, swap);

        // Ghi nhận ngày 2 ca: sau hoán đổi, ai có >1 ca/ngày thì cảnh báo để
        // theo dõi điểm danh từng ca (mỗi ca check-in/out độc lập).
        // Mỗi bên tính đúng ngày ca mình nhận (requester nhận ca tgtShift,
        // target nhận ca reqShift) — trước đây dùng chung 1 ngày nên sai.
        const warnings: string[] = [...mgrOffNotes];
        try {
          for (const [empId, sh] of [[swap.requester_id, tgtShift], [swap.target_employee_id, reqShift]] as any[]) {
            const day = String((sh as any)?.date || '').slice(0, 10);
            const empShifts = await this.repo.getShiftsForEmployee(empId, day, day).catch(() => []);
            const dayCount = (empShifts || []).filter(
              (s: any) => (s.date || '').slice(0, 10) === day && s.status !== 'CANCELLED'
            ).length;
            if (dayCount > 1) {
              warnings.push(`${empId} làm ${dayCount} ca ngày ${day} (mỗi ca điểm danh độc lập).`);
            }
          }
        } catch { /* best-effort */ }

        if (this.io) {
          this.io.to(`user:${swap.requester_id}`).emit('swap.updated', { swapId, status: 'APPROVED' });
          this.io.to(`user:${swap.target_employee_id}`).emit('swap.updated', { swapId, status: 'APPROVED' });
        }

        return { ...updatedSwap, _warnings: warnings };
      },
    });
  }

  /**
   * NV vừa lên chính thức bị THIẾU CA THỬ VIỆC các tuần trước: rà các ngày
   * TRƯỚC official_date (từ ngày vào làm, tối đa 4 tuần trước) đến hết hôm qua,
   * ngày nào chưa có ca live và không vướng đơn nghỉ/OFF thì đưa vào diện bù.
   * Ca bù tạo PUBLISHED luôn để Admin hoàn thành ca (tab Bổ sung công) cho NV
   * hưởng lương thử việc — ngày trước official_date tự tính giá TV. Chỉ xét NV
   * official_date trong 30 ngày gần nhất — đã ổn định lịch thì không đụng.
   */
  async previewBackfillNewOfficial(branchScope?: string) {
    const today = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
    const yest = new Date(`${today}T00:00:00Z`);
    yest.setUTCDate(yest.getUTCDate() - 1);
    const yesterday = yest.toISOString().slice(0, 10);
    const floor = new Date(`${today}T00:00:00Z`);
    floor.setUTCDate(floor.getUTCDate() - 28);
    const floorStr = floor.toISOString().slice(0, 10);
    const since = new Date(`${today}T00:00:00Z`);
    since.setUTCDate(since.getUTCDate() - 30);
    const sinceStr = since.toISOString().slice(0, 10);
    const [employees, leaves, accounts] = await Promise.all([
      this.repo.listEmployees().catch(() => []),
      this.repo.listLeaveRequests().catch(() => []),
      this.repo.listAccounts().catch(() => []),
    ]);
    const lockedIds = new Set<string>();
    for (const a of accounts || []) {
      if ((a as any)?.account_status === 'LOCKED' && (a as any)?.employee_id) {
        lockedIds.add(String((a as any).employee_id));
      }
    }
    const out: any[] = [];
    for (const e of employees || []) {
      if (String((e as any)?.employment_status || '') !== 'OFFICIAL') continue;
      const empId = String((e as any)?.employee_id || '');
      if (!empId || lockedIds.has(empId)) continue;
      const off = String((e as any)?.official_date || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(off) || off < sinceStr || off > today) continue;
      const branchId = String((e as any)?.default_branch_id || 'CN130');
      if (branchScope && branchScope !== '*' && canonicalBranch(branchId) !== canonicalBranch(branchScope)) continue;
      // Chỉ bù ngày thử việc: trước official_date. Ngày từ official_date trở đi
      // là ca chính thức — dùng nút Bổ Sung Lịch NV thường, không bù ở đây.
      const offD = new Date(`${off}T00:00:00Z`);
      offD.setUTCDate(offD.getUTCDate() - 1);
      const probEnd = offD.toISOString().slice(0, 10);
      const to = probEnd < yesterday ? probEnd : yesterday;
      // Chỉ bù quá khứ: từ ngày vào làm (tối đa 4 tuần trước) đến hết ngày thử việc.
      const startDate = String((e as any)?.start_date || '').slice(0, 10);
      let from = /^\d{4}-\d{2}-\d{2}$/.test(startDate) && startDate > floorStr ? startDate : floorStr;
      if (from > to) continue;
      const empShifts = await this.repo.getShiftsForEmployee(empId, from, to).catch(() => []);
      const liveDays = new Set<string>();
      for (const s of empShifts || []) {
        if ((s as any)?.status === 'CANCELLED') continue;
        const d = String((s as any)?.date || '').slice(0, 10);
        if (d >= from && d <= to) liveDays.add(d);
      }
      const offDays = new Set<string>();
      for (const l of leaves || []) {
        if (String((l as any)?.employee_id || '') !== empId) continue;
        if (!['APPROVED', 'PENDING'].includes(String((l as any)?.status || ''))) continue;
        const d = normSheetDate((l as any)?.requested_date) || String((l as any)?.requested_date || '').slice(0, 10);
        if (/^\d{4}-\d{2}-\d{2}$/.test(d) && d >= from && d <= to) offDays.add(d);
      }
      const missing: string[] = [];
      for (let d = new Date(`${from}T00:00:00Z`); d <= new Date(`${to}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) {
        const iso = d.toISOString().slice(0, 10);
        if (!liveDays.has(iso) && !offDays.has(iso)) missing.push(iso);
      }
      if (missing.length === 0) continue;
      const defShift = String((e as any)?.default_shift_code || '').toUpperCase();
      const empCodes = shiftCodesForGroup((e as any).group) as string[];
      out.push({
        employee_id: empId,
        full_name: (e as any)?.full_name || empId,
        employee_code: (e as any)?.employee_code || '',
        branch_id: branchId,
        official_date: off,
        shift_code: empCodes.includes(defShift) ? defShift : (empCodes[0] || 'CA_1'),
        missingDates: missing,
      });
    }
    out.sort((a, b) => String(a.full_name || '').localeCompare(String(b.full_name || ''), 'vi'));
    return { today, fromDate: floorStr, toDate: yesterday, employees: out };
  }

  /** Chốt bù ca các tuần trước cho NV mới chính thức thiếu ca (tạo PUBLISHED luôn). */
  async backfillNewOfficialShifts(actorId: string, employeeIds?: string[], branchScope?: string) {
    const preview = await this.previewBackfillNewOfficial(branchScope);
    const wanted = Array.isArray(employeeIds) && employeeIds.length > 0 ? new Set(employeeIds.map(String)) : null;
    let created = 0;
    const skipped: string[] = [];
    const details: any[] = [];
    for (const item of preview.employees) {
      if (wanted && !wanted.has(String(item.employee_id))) continue;
      const done: string[] = [];
      for (const date of item.missingDates) {
        try {
          await this.createShift({
            employeeId: item.employee_id,
            branchId: item.branch_id,
            shiftCode: item.shift_code,
            date,
            actorId,
            publish: true,
          });
          created++;
          done.push(date);
        } catch (e: any) {
          if (!String(e?.message || '').includes('SHIFT_DUPLICATE')) skipped.push(`${item.full_name} ${date}`);
        }
      }
      if (done.length > 0) details.push({ ...item, createdDates: done });
    }
    await this.repo.recordAuditLog({
      log_id: `LOG_${Date.now()}_backfill_official`,
      actor_id: actorId,
      actor_role: 'HR',
      action: 'BACKFILL_NEW_OFFICIAL_SHIFTS',
      target_entity: 'PHAN_CONG_CA',
      target_id: preview.fromDate,
      details: `Bù ${created} ca thử việc các tuần trước (${preview.fromDate}→${preview.toDate}) cho ${details.length} NV mới chính thức thiếu ca`,
    } as any).catch(() => null);
    return { ...preview, created, skipped, filled: details };
  }
}
