import { createHash } from 'crypto';
import { v4 as uuidv4 } from 'uuid';
import {
  AttendanceAdjustment,
  AttendanceEvent,
  AttendanceEventType,
  BRANCHES,
  ERROR_CODES,
  GPSStatus,
  shiftHoursOf,
  isBranchGpsEnabled,
  isSaleGroup,
} from '@ubm/shared';
import { ISheetsRepository } from '../repositories/sheets.interface.js';
import { singleWriterQueue } from '../repositories/single-writer-queue.js';
import { deleteAttendancePhotoDisk, readAdjustmentPhotoDisk, readAttendancePhotoDiskAsDataUrl } from './photo-disk.store.js';
import { lateFineFor, lateMinutesOfEvent, linkDayEvents, LATE_FINE_GRACE_MINUTES } from './payroll.service.js';
import { getAttendanceFolderForBranch } from '../config/drive-folders.js';

import { Server } from 'socket.io';

// Haversine formula for calculating distance in meters between two lat/lon points
// Haversine formula for calculating distance in meters between two lat/lon points
export function calculateDistanceMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const R = 6371e3; // Earth radius in meters
  const phi1 = (lat1 * Math.PI) / 180;
  const phi2 = (lat2 * Math.PI) / 180;
  const deltaPhi = ((lat2 - lat1) * Math.PI) / 180;
  const deltaLambda = ((lon2 - lon1) * Math.PI) / 180;

  const a =
    Math.sin(deltaPhi / 2) * Math.sin(deltaPhi / 2) +
    Math.cos(phi1) * Math.cos(phi2) * Math.sin(deltaLambda / 2) * Math.sin(deltaLambda / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return Math.round(R * c);
}

export class AttendanceService {
  constructor(
    private repo: ISheetsRepository,
    private io?: Server
  ) {}

  public setSocketServer(io: Server) {
    this.io = io;
  }

  async recordAttendance(data: {
    requestId: string;
    assignmentId: string;
    employeeId: string;
    type: AttendanceEventType;
    clientTime: string; // ISO 8601
    gps?: {
      latitude: number;
      longitude: number;
      accuracy: number;
    };
    hasCameraImage?: boolean;
    imageMeta?: string;
    /** Ảnh base64 chấm công — adapter upload lên Drive, không lưu vào bộ nhớ/Sheets. */
    photoBase64?: string;
    /** % hồng đồng phục app NV đo được (lưu vết để HR đối soát). */
    uniformPinkRatio?: number;
  }): Promise<{ operationId: string; result: AttendanceEvent }> {
    return singleWriterQueue.enqueue({
      idempotencyKey: data.requestId,
      entityType: 'SU_KIEN_DIEM_DANH',
      entityId: `${data.assignmentId}_${data.type}`,
      actorId: data.employeeId,
      execute: async () => {
        // 1. Check if already recorded with same request_id
        const existingEvent = await this.repo.findAttendanceEventByRequestId(data.requestId);
        if (existingEvent) {
          return existingEvent;
        }
        // 1b. Chống gửi đúp cùng ca (bấm đúp / retry mạng lọt qua rào ngoài
        // queue): ca đã có CHECK_IN/CHECK_OUT thì trả bản có sẵn, không tạo đôi.
        try {
          const mine = await this.repo.getAttendanceEvents(data.employeeId).catch(() => []);
          const same = (mine || []).find((e: any) =>
            (e as any).assignment_id === data.assignmentId && (e as any).type === data.type);
          if (same) return same as any;
        } catch { /* tiếp tục ghi mới khi đọc lỗi */ }

        // 2. Validate Assignment
        const shift = await this.repo.getShiftById(data.assignmentId);
        if (!shift) {
          throw new Error(ERROR_CODES.SHIFT_NOT_FOUND);
        }
        if (shift.employee_id !== data.employeeId) {
          throw new Error('ASSIGNMENT_NOT_OWNED');
        }
        // Ca đã hủy/khóa thì không điểm danh vào đó (phiếu sẽ mồ côi, lưới hiện
        // "chưa điểm danh" dù NV đã bấm — báo HR xếp ca mới).
        if ((shift as any).status === 'CANCELLED') {
          throw new Error('SHIFT_CANCELLED: Ca này đã bị hủy! Báo HR xếp ca mới rồi điểm danh lại.');
        }

        // 2b. Ràng buộc cặp check-in/out theo từng ca + cấm check-out sớm.
        // Ngày 2 ca: mỗi ca check-in/out độc lập — không check-in ca sau trước
        // rồi check-out ca trước, không check-out trước giờ tan ca.
        const evtMs = new Date(data.clientTime).getTime();
        const evtNow = Number.isFinite(evtMs) ? evtMs : Date.now();
        if (data.type === 'CHECK_OUT') {
          const shiftEndMs = new Date((shift as any).end_at).getTime();
          if (Number.isFinite(shiftEndMs) && evtNow < shiftEndMs) {
            const endStr = new Date(shiftEndMs).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
            const minsLeft = Math.max(1, Math.ceil((shiftEndMs - evtNow) / 60000));
            throw new Error(`CHECKOUT_TOO_EARLY: Chưa đến giờ tan ca (ca kết thúc lúc ${endStr})! Còn ${minsLeft} phút nữa mới được check-out — đúng giờ mới cho check-out.`);
          }
          const pairEvents = await this.repo.getAttendanceEvents(data.employeeId).catch(() => []);
          const hasPairIn = (pairEvents || []).some((e: any) =>
            String((e as any).assignment_id) === String(data.assignmentId) && (e as any).type === 'CHECK_IN');
          if (!hasPairIn) {
            throw new Error('CHECKOUT_WITHOUT_CHECKIN: Ca này chưa có check-in nên không thể check-out! Ngày 2 ca thì mỗi ca check-in/out độc lập — vui lòng check-in đúng ca này trước.');
          }
        }
        if (data.type === 'CHECK_IN') {
          const shiftDay = String((shift as any).date || '').slice(0, 10);
          const myStartMs = new Date((shift as any).start_at).getTime();
          if (shiftDay && Number.isFinite(myStartMs)) {
            const nowMs = Date.now();
            const dayShifts = await this.repo.getShiftsForEmployee(data.employeeId, shiftDay, shiftDay).catch(() => []);
            const myEvents = await this.repo.getAttendanceEvents(data.employeeId).catch(() => []);
            for (const s of (dayShifts || [])) {
              if ((s as any).status === 'CANCELLED') continue;
              if (String((s as any).assignment_id) === String(data.assignmentId)) continue;
              const sStartMs = new Date((s as any).start_at).getTime();
              if (!Number.isFinite(sStartMs) || sStartMs >= myStartMs) continue;
              const sId = String((s as any).assignment_id);
              const sDone = (myEvents || []).some((e: any) =>
                String((e as any).assignment_id) === sId && ((e as any).type === 'CHECK_IN' || (e as any).type === 'ABSENT'));
              if (sDone) continue;
              if (nowMs - sStartMs > 3 * 60 * 60 * 1000) continue;
              if (nowMs < sStartMs - 30 * 60 * 1000) continue;
              const code = String((s as any).shift_code || '').replace('CA_1', 'Ca 1').replace('CA_2', 'Ca 2').replace('CA_3', 'Ca 3').replace('CA_4', 'Ca 4');
              throw new Error(`CHECKIN_WRONG_SHIFT_ORDER: Hôm nay bạn có 2 ca — ${code} ngày ${shiftDay} còn chờ check-in, vui lòng check-in ca trước rồi mới check-in ca này (không check-in ca sau trước)!`);
            }
          }
        }

        // 3. Validate GPS
        // Ràng buộc: phải có GPS thật và ở trong phạm vi chi nhánh. Sai số GPS
        // trong nhà thường 100–300m nên KHÔNG chặn tuyệt đối theo sai số (trước
        // đây >150m là từ chối, khiến NV trong cửa hàng/xưởng không điểm danh
        // được). Thay vào đó: cho phép dung sai tối đa 150m khi toạ độ báo ra
        // vẫn nằm trong bán kính; ngoài bán kính nhưng trừ dung sai vẫn còn khả
        // năng trong vùng thì ghi nhận kèm cờ LOW_ACCURACY để HR đối soát.
        // Đọc từ cấu hình chi nhánh hiện tại (Admin có thể sửa toạ độ / tắt GPS);
        // fallback về hằng số seed khi Sheet chưa kịp tải.
        const branchRows = await this.repo.getBranches().catch(() => [] as any[]);
        const branch: any = (branchRows || []).find(
          (b: any) => String(b?.id || b?.branch_id) === String(shift.branch_id)
        ) || BRANCHES.find(b => b.id === shift.branch_id);
        // Khối SALE: điểm danh không yêu cầu định vị GPS — không chặn theo bán
        // kính chi nhánh (vẫn lưu toạ độ thô nếu thiết bị gửi kèm).
        const attendanceEmp: any = await this.repo.getEmployeeById(data.employeeId).catch(() => null);
        const gpsEnabled = !isSaleGroup(attendanceEmp?.group) && isBranchGpsEnabled(branch);
        let distanceMeters = 0;
        let gpsStatus: GPSStatus = gpsEnabled ? 'UNAVAILABLE' : 'VALID';

        if (data.gps && branch) {
          const accuracy = Number(data.gps.accuracy);
          distanceMeters = calculateDistanceMeters(
            data.gps.latitude,
            data.gps.longitude,
            branch.latitude,
            branch.longitude
          );
          if (!gpsEnabled) {
            // Chi nhánh đã TẮT định vị: vẫn lưu toạ độ thô nếu thiết bị gửi kèm
            // nhưng KHÔNG chặn theo bán kính và không đánh dấu vượt phạm vi.
            gpsStatus = 'VALID';
          } else {
            if (Number.isFinite(accuracy) && accuracy > 1000) {
              throw new Error(`GPS_LOW_ACCURACY:${Math.round(accuracy)}`);
            }
            // Dung sai theo sai số thiết bị, tối đa 150m (không nới quá xa).
            const tolerance = Number.isFinite(accuracy) ? Math.min(Math.max(accuracy, 0), 150) : 0;
            if (distanceMeters <= branch.radius_meters) {
              gpsStatus = 'VALID';
            } else if (distanceMeters <= branch.radius_meters + tolerance) {
              gpsStatus = 'LOW_ACCURACY';
            } else {
              throw new Error(`GPS_OUT_OF_BOUNDS:${distanceMeters}:${branch.radius_meters}`);
            }
          }
        }

        // 4. Generate Immutable Drive Path
        const eventId = `EVT_${Date.now()}`;
        const dateObj = new Date(data.clientTime);
        const yyyy = dateObj.getFullYear();
        const mm = String(dateObj.getMonth() + 1).padStart(2, '0');
        const dd = String(dateObj.getDate()).padStart(2, '0');
        const suffix = data.type === 'CHECK_IN' ? '_IN.jpg' : '_OUT.jpg';
        const drivePath = `attendance/${yyyy}/${mm}/${dd}/${shift.branch_id}/${data.employeeId}/${shift.assignment_id}/${eventId}${suffix}`;
        const driveObjectId = `DRV_${uuidv4().slice(0, 8)}`;

        // 5. Check early/late deviation
        let isEarly = false;
        let isLate = false;
        let minutesDeviation = 0;

        const shiftStart = new Date(shift.start_at).getTime();
        const shiftEnd = new Date(shift.end_at).getTime();
        const eventTime = dateObj.getTime();

        if (data.type === 'CHECK_IN') {
          if (eventTime > shiftStart) {
            isLate = true;
            minutesDeviation = Math.round((eventTime - shiftStart) / 60000);
          }
        } else {
          if (eventTime < shiftEnd) {
            isEarly = true;
            minutesDeviation = Math.round((shiftEnd - eventTime) / 60000);
          }
        }

        // 5b. Ghi nhận phạt trễ NGAY lúc check-in (ràng buộc chặt):
        // trễ <10p: không phạt; 10-29p: 30k; 30-59p: 50% lương ca; ≥60p: 100% lương ca.
        let fineTier = 'NONE';
        let fineAmount = 0;
        if (data.type === 'CHECK_IN' && isLate && minutesDeviation >= LATE_FINE_GRACE_MINUTES) {
          try {
            const emp = attendanceEmp;
            const rate = Number((emp as any)?.current_rate_per_hour) || 0;
            const hours = shiftHoursOf(String(shift.shift_code || ''), (emp as any)?.group);
            const fine = lateFineFor(minutesDeviation, hours * rate);
            fineTier = fine.tier;
            fineAmount = fine.unpaid ? hours * rate : fine.deduction;
          } catch { /* giữ NONE khi không tính được */ }
        }

        // 6. Record to Master Ledger (photo_base64 chỉ để adapter upload Drive rồi bỏ)
        const event = await this.repo.recordAttendanceEvent({
          fine_tier: fineTier,
          fine_amount: fineAmount,
          ...(data.photoBase64 ? { photo_base64: data.photoBase64 } : {}),
          ...(Number.isFinite(Number(data.uniformPinkRatio)) ? { uniform_pink_ratio: Math.max(0, Math.min(100, Math.round(Number(data.uniformPinkRatio)))) } : {}),
          event_id: eventId,
          request_id: data.requestId,
          assignment_id: data.assignmentId,
          employee_id: data.employeeId,
          branch_id: shift.branch_id,
          type: data.type,
          client_time: data.clientTime,
          server_received_at: new Date().toISOString(),
          gps_latitude: data.gps?.latitude,
          gps_longitude: data.gps?.longitude,
          gps_accuracy: data.gps?.accuracy,
          distance_meters: distanceMeters,
          gps_status: gpsStatus,
          drive_object_id: driveObjectId,
          drive_path: drivePath,
          is_early: isEarly,
          is_late: isLate,
          minutes_deviation: minutesDeviation,
        });

        // 6b. Check-out thành công (đã validated có check-in cùng ca) = ca đủ cặp
        // -> tích điểm hoàn thành ca cho NV (chỉ ca PUBLISHED, ngoài lịch không tính).
        if (data.type === 'CHECK_OUT') {
          await this.creditCompletionPoints(data.employeeId, data.assignmentId);
        }

        // 7. Emit socket event
        if (this.io) {
          this.io.to(`branch:${shift.branch_id}`).emit('attendance.recorded', {
            eventId: event.event_id,
            employeeId: event.employee_id,
            branchId: event.branch_id,
            type: event.type,
            gpsStatus: event.gps_status,
          });
        }

        return event;
      },
    });
  }

  async getEmployeeAttendance(employeeId: string, date: string) {
    return this.repo.getAttendanceEvents(employeeId, date);
  }

  /**
   * Engine bù/hoàn thành ca làm.
   *
   * - Luồng thường (bot Cập Nhật Ca): ghi các chân còn thiếu, mặc định giờ ca,
   *   gắn check-in mồ côi, tôn trọng kho archive; ca đã đủ cặp thì báo
   *   `SHIFT_ALREADY_COMPLETE` như cũ.
   * - `adminOverride` (nút "Admin hoàn thành ca" — quyền tối thượng): ca đã đủ
   *   cặp VẪN được xử lý lại: quét toàn bộ chân live + kho archive, xóa sạch
   *   cờ trễ/sớm/phạt (kể cả dòng cũ thiếu cờ `is_late` khiến payroll tự suy
   *   lại từ giờ vào), dọn bản ghi VẮNG và tự phát hành ca DRAFT để kỳ lương
   *   tính đủ công ngay. Idempotent — bấm nhiều lần vẫn an toàn.
   */
  async compensateShift(data: {
    assignmentId: string;
    checkInTime?: string;
    checkOutTime?: string;
    reason?: string;
    actorId: string;
    /** Quyền tối thượng của Admin: cho phép áp lại ca đã đủ cặp + xóa mọi phạt. */
    adminOverride?: boolean;
    /** Tự đưa ca DRAFT sang PUBLISHED để công/lương được tính ngay (mặc định bật khi override). */
    autoPublish?: boolean;
  }): Promise<{
    operationId: string;
    result: {
      checkIn: any;
      checkOut: any;
      created: Array<'CHECK_IN' | 'CHECK_OUT'>;
      alreadyComplete: boolean;
      cleared: number;
      archivedCleared: number;
      absentCleared: number;
      published: boolean;
      employeeId: string;
      date: string;
      shiftCode: string;
      branchId: string;
      period: string;
    };
  }> {
    const override = !!data.adminOverride;
    return singleWriterQueue.enqueue({
      entityType: 'SU_KIEN_DIEM_DANH',
      entityId: `${data.assignmentId}_ADMIN_COMP`,
      actorId: data.actorId,
      execute: async () => {
        const shift: any = await this.repo.getShiftById(data.assignmentId);
        if (!shift) throw new Error('SHIFT_NOT_FOUND: ca làm không còn tồn tại!');
        if (String((shift as any).status || '') === 'CANCELLED') {
          throw new Error('SHIFT_CANCELLED: ca này đã bị hủy, không bù công được!');
        }
        const assignmentId = String(data.assignmentId);
        const employeeId = String((shift as any).employee_id || '');
        if (!employeeId) throw new Error('SHIFT_NO_OWNER: ca chưa gán nhân viên!');
        const day = String((shift as any).date || '').slice(0, 10);
        const shiftCode = String((shift as any).shift_code || '');
        const branchId = String((shift as any).branch_id || '');
        const reason = String(data.reason || '').trim().slice(0, 500) || 'Admin bù công do hệ thống lỗi';
        const nowIso = new Date().toISOString();
        const sync: any = (this.repo as any)?.syncService;

        const mine = await this.repo.getAttendanceEvents(employeeId).catch(() => [] as any[]);
        const liveMine = (mine || []).filter((e: any) =>
          String((e as any)?.assignment_id || '') === assignmentId);
        const liveIns = liveMine.filter((e: any) => (e as any)?.type === 'CHECK_IN');
        const liveOuts = liveMine.filter((e: any) => (e as any)?.type === 'CHECK_OUT');
        const liveAbsents = liveMine.filter((e: any) => (e as any)?.type === 'ABSENT');

        // Ngày cũ: điểm danh tuần qua đã archive sang kho LUUTRU (xóa khỏi bảng
        // realtime) — tra thêm kho để không đòi nhập lại giờ vào / bù trùng và
        // còn xóa được phạt đã nằm trong kho.
        let archMine: any[] = [];
        try {
          if (day && sync?.getArchivedAttendanceEvents) {
            const archived = await sync.getArchivedAttendanceEvents(day, day, employeeId).catch(() => []);
            archMine = (archived || []).filter((e: any) =>
              String((e as any)?.employee_id || '') === employeeId &&
              String((e as any)?.assignment_id || '') === assignmentId);
          }
        } catch { /* giữ kết quả bảng live */ }

        const hasIn = liveIns[0] || archMine.find((e: any) => (e as any)?.type === 'CHECK_IN');
        const hasOut = liveOuts[0] || archMine.find((e: any) => (e as any)?.type === 'CHECK_OUT');
        const alreadyComplete = !!(hasIn && hasOut);
        if (alreadyComplete && !override) {
          throw new Error('SHIFT_ALREADY_COMPLETE: ca này đã đủ check-in + check-out, không cần bù!');
        }

        const needIn = !hasIn;
        const needOut = !hasOut;
        let inIso = String(data.checkInTime || '').trim();
        let outIso = String(data.checkOutTime || '').trim();
        // Thẻ "Tự điểm danh" (check-in không gắn ca): Admin bù mà không nhập giờ
        // vào thì GẮN luôn bản ghi mồ côi cùng ngày vào ca thay vì ghi đôi.
        let attachedIn: any = null;
        if (needIn && !inIso) {
          try {
            const orphans = (mine || []).filter((e: any) => {
              if ((e as any)?.type !== 'CHECK_IN' || (e as any)?.assignment_id) return false;
              if (String((e as any)?.employee_id || '') !== employeeId) return false;
              const t = new Date((e as any)?.client_time || '').getTime();
              if (!Number.isFinite(t)) return false;
              return new Date(t + 7 * 3_600_000).toISOString().slice(0, 10) === day;
            });
            // Ưu tiên bản ghi gần giờ vào ca nhất (đúng ca cần bù).
            const startMs = (shift as any)?.start_at ? new Date((shift as any).start_at).getTime() : NaN;
            orphans.sort((a: any, b: any) => {
              const base = Number.isFinite(startMs) ? startMs : 0;
              return Math.abs(new Date((a as any).client_time).getTime() - base) - Math.abs(new Date((b as any).client_time).getTime() - base);
            });
            const pick = orphans[0];
            if (pick && this.repo.updateAttendanceEvent) {
              attachedIn = await this.repo.updateAttendanceEvent((pick as any).event_id, {
                assignment_id: assignmentId,
                compensated_by: data.actorId,
                compensated_at: nowIso,
                compensate_reason: reason,
              } as any);
            }
          } catch { /* không gắn được thì dùng giờ ca */ }
        }
        // Admin bấm là ca mặc định điểm danh đủ: thiếu giờ nào thì tự lấy giờ
        // vào/tan ca (không bắt nhập). Ca legacy thiếu giờ mẫu mới báo lỗi.
        if (needIn && !attachedIn && !inIso) {
          const dflt = String((shift as any).start_at || '');
          if (!dflt || !Number.isFinite(new Date(dflt).getTime())) {
            throw new Error('MISSING_CHECKIN_TIME: ca chưa có check-in và thiếu giờ vào mẫu, Admin phải nhập giờ vào!');
          }
          inIso = dflt;
        }
        if (needOut && !outIso) {
          const dflt = String((shift as any).end_at || '');
          if (!dflt || !Number.isFinite(new Date(dflt).getTime())) {
            throw new Error('MISSING_CHECKOUT_TIME: ca thiếu giờ tan mẫu, Admin phải nhập giờ ra!');
          }
          outIso = dflt;
        }
        // Giờ vào thực tế: chân vừa gắn (mồ côi) hoặc giờ Admin/bot nhập.
        const inMs = attachedIn
          ? new Date(String((attachedIn as any)?.client_time || '')).getTime()
          : (needIn ? new Date(inIso).getTime() : NaN);
        const outMs = needOut ? new Date(outIso).getTime() : NaN;
        if (needIn && !attachedIn && !Number.isFinite(inMs)) throw new Error('INVALID_CHECKIN_TIME: giờ vào không hợp lệ!');
        if (needOut && !Number.isFinite(outMs)) throw new Error('INVALID_CHECKOUT_TIME: giờ ra không hợp lệ!');
        if (needIn && needOut && Number.isFinite(inMs) && outMs <= inMs) {
          throw new Error('INVALID_RANGE: giờ ra phải sau giờ vào!');
        }

        const mkEvent = (type: 'CHECK_IN' | 'CHECK_OUT', clientTime: string) => {
          const eventId = `EVT_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
          const dateObj = new Date(clientTime);
          const yyyy = dateObj.getFullYear();
          const mm = String(dateObj.getMonth() + 1).padStart(2, '0');
          const dd = String(dateObj.getDate()).padStart(2, '0');
          return {
            event_id: eventId,
            request_id: `ADMIN_COMP_${assignmentId}_${type}`,
            assignment_id: assignmentId,
            employee_id: employeeId,
            branch_id: branchId,
            type,
            client_time: clientTime,
            server_received_at: nowIso,
            distance_meters: 0,
            gps_status: 'UNAVAILABLE' as GPSStatus,
            drive_object_id: `DRV_ADMIN_COMP_${Date.now()}`,
            drive_path: `admin-compensate/${yyyy}/${mm}/${dd}/${branchId}/${employeeId}/${assignmentId}/${eventId}${type === 'CHECK_IN' ? '_IN.jpg' : '_OUT.jpg'}`,
            is_early: false,
            is_late: false,
            minutes_deviation: 0,
            fine_tier: 'NONE',
            fine_amount: 0,
            compensated_by: data.actorId,
            compensated_at: nowIso,
            compensate_reason: reason,
          };
        };

        let checkIn: any = hasIn || attachedIn || null;
        let checkOut: any = hasOut || null;
        const created: Array<'CHECK_IN' | 'CHECK_OUT'> = [];
        if (attachedIn) created.push('CHECK_IN');
        // Idempotent: request_id ADMIN_COMP_* đã có thì dùng lại, không ghi đôi.
        if (needIn && !checkIn) {
          const dup = await this.repo.findAttendanceEventByRequestId(`ADMIN_COMP_${assignmentId}_CHECK_IN`).catch(() => null);
          checkIn = dup || await this.repo.recordAttendanceEvent(mkEvent('CHECK_IN', inIso) as any);
          if (!dup) created.push('CHECK_IN');
        }
        if (needOut) {
          const dup = await this.repo.findAttendanceEventByRequestId(`ADMIN_COMP_${assignmentId}_CHECK_OUT`).catch(() => null);
          checkOut = dup || await this.repo.recordAttendanceEvent(mkEvent('CHECK_OUT', outIso) as any);
          if (!dup) created.push('CHECK_OUT');
        }

        // QUYỀN TỐI THƯỢNG: xóa mọi dấu vết phạt của ca trên TOÀN BỘ chân live
        // (không chỉ chân đầu tiên) + kho archive. Đóng dấu `is_late=false`
        // tường minh kể cả khi cờ đang trống — payroll coi cờ trống là "dòng cũ"
        // và tự suy lại phút trễ từ giờ vào, nếu không stamp sẽ phạt lại 100%.
        let cleared = 0;
        const waive = new Map<string, any>();
        for (const ev of [...liveIns, ...liveOuts, attachedIn, checkIn, checkOut]) {
          if (!ev) continue;
          const id = String((ev as any)?.event_id || '');
          if (!id) continue;
          if (String((ev as any)?.assignment_id || '') !== assignmentId) continue;
          waive.set(id, ev);
        }
        for (const ev of waive.values()) {
          const dirty =
            (String((ev as any)?.fine_tier || 'NONE').toUpperCase() !== 'NONE') ||
            Number((ev as any)?.fine_amount || 0) > 0 ||
            !!(ev as any)?.is_late || !!(ev as any)?.is_early ||
            Number((ev as any)?.minutes_deviation || 0) !== 0;
          const needsStamp = dirty || (ev as any)?.is_late !== false || (ev as any)?.is_early !== false;
          if (!needsStamp) continue;
          try {
            if (this.repo.updateAttendanceEvent) {
              await this.repo.updateAttendanceEvent(String((ev as any).event_id), {
                is_late: false,
                is_early: false,
                minutes_deviation: 0,
                fine_tier: 'NONE',
                fine_amount: 0,
                compensated_by: data.actorId,
                compensated_at: nowIso,
                compensate_reason: `${reason} (hoàn thành ca — xóa phạt, full lương)`,
              } as any);
              (ev as any).is_late = false;
              (ev as any).is_early = false;
              (ev as any).minutes_deviation = 0;
              (ev as any).fine_tier = 'NONE';
              (ev as any).fine_amount = 0;
              cleared++;
            }
          } catch { /* chân tiếp theo */ }
        }
        // Kho archive: gỡ phạt của MỌI chân IN/OUT thuộc ca này (1 lượt ghi).
        let archivedCleared = 0;
        try {
          const archIds = archMine
            .filter((e: any) => ['CHECK_IN', 'CHECK_OUT'].includes(String((e as any)?.type || '')))
            .map((e: any) => String((e as any)?.event_id || ''))
            .filter(Boolean);
          if (archIds.length > 0 && sync?.clearArchivedEventFines) {
            archivedCleared = Number(await sync.clearArchivedEventFines(archIds).catch(() => 0)) || 0;
          }
        } catch { /* best-effort */ }
        // Bản ghi VẮNG tự động của ca (live + archive) là vi phạm giả sau khi
        // Admin xác nhận hoàn thành — xóa hẳn để lưới/lương không còn đỏ.
        let absentCleared = 0;
        for (const ev of liveAbsents) {
          const id = String((ev as any)?.event_id || '');
          if (!id) continue;
          const gone = await this.repo.deleteAttendanceEvent(id).catch(() => false);
          if (gone) absentCleared++;
        }
        try {
          const archAbsents = archMine.filter((e: any) => String((e as any)?.type || '') === 'ABSENT');
          for (const ev of archAbsents) {
            const id = String((ev as any)?.event_id || '');
            if (!id || !sync?.deleteArchivedAttendanceEvent) continue;
            const gone = await sync.deleteArchivedAttendanceEvent(id).catch(() => null);
            if (gone) absentCleared++;
          }
        } catch { /* best-effort */ }

        // Ca DRAFT: phát hành ngay để kỳ lương/lưới tính đủ công (Admin tối thượng).
        let published = false;
        if (override && data.autoPublish !== false && String((shift as any)?.status || '').toUpperCase() === 'DRAFT') {
          try {
            await (this.repo as any).updateShiftAssignment(assignmentId, { status: 'PUBLISHED' });
            (shift as any).status = 'PUBLISHED';
            published = true;
          } catch { /* không phát hành được thì vẫn giữ công live */ }
        }

        // Vừa bù đủ cặp cho ca từng thiếu -> tích điểm hoàn thành ca cho NV.
        if (!alreadyComplete && checkIn && checkOut && created.length > 0) {
          await this.creditCompletionPoints(employeeId, assignmentId);
        }

        // Realtime như điểm danh thường (đồng bộ, không await hàng đợi khác).
        if (this.io) {
          for (const ev of [checkIn, checkOut]) {
            if (!ev) continue;
            try {
              this.io.to(`branch:${branchId}`).emit('attendance.recorded', {
                eventId: (ev as any).event_id,
                employeeId: (ev as any).employee_id,
                branchId: (ev as any).branch_id,
                type: (ev as any).type,
                gpsStatus: (ev as any).gps_status,
              });
            } catch { /* non-fatal */ }
          }
        }
        return {
          checkIn,
          checkOut,
          created,
          alreadyComplete,
          cleared,
          archivedCleared,
          absentCleared,
          published,
          employeeId,
          date: day,
          shiftCode,
          branchId,
          period: /^\d{4}-\d{2}-\d{2}$/.test(day) ? day.slice(0, 7) : '',
        };
      },
    });
  }

  /**
   * Bảng "Ca cần hoàn thành" của 1 ngày (tab Bổ Sung & Điều Chỉnh Dữ Liệu Công):
   * mọi ca live (không CANCELLED) kèm trạng thái check-in/out và mức phạt để
   * Admin thấy ngay ai thiếu công / quên chấm / ca đang bị phạt rồi bấm hoàn
   * thành. Đọc cả kho archive để tuần cũ vẫn hiện đúng.
   */
  async listShiftCompletionBoard(date: string, opts?: { employeeId?: string; branchScope?: string }): Promise<{
    date: string;
    rows: any[];
    totals: { shifts: number; employees: number; incomplete: number; fined: number; drafts: number; complete: number };
  }> {
    const day = String(date || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
      throw new Error('BOARD_BAD_DATE: ngày phải dạng YYYY-MM-DD!');
    }
    const wantEmp = String(opts?.employeeId || '').trim();
    const canon = (b?: string): string => {
      const x = String(b || '').trim().toUpperCase();
      if (x === 'CN1' || x === 'CN130') return 'CN130';
      if (x === 'CN2' || x === 'CN261') return 'CN261';
      if (x === 'CN3' || x === 'CN120') return 'CN120';
      if (x === 'CN4' || x === 'CN111') return 'CN111';
      return x;
    };
    const branchScope = String(opts?.branchScope || '*');
    const [employees, weekShifts, liveEvents] = await Promise.all([
      this.repo.listEmployees().catch(() => [] as any[]),
      this.repo.getShiftsForWeek('*', day).catch(() => [] as any[]),
      this.repo.getAttendanceEvents(undefined, day).catch(() => [] as any[]),
    ]);
    let archived: any[] = [];
    try {
      archived = await (this.repo as any)?.syncService?.getArchivedAttendanceEvents?.(day, day) || [];
    } catch { archived = []; }
    const empById = new Map((employees || []).map((e: any) => [String((e as any)?.employee_id || ''), e]));
    const dayShifts = (weekShifts || []).filter((s: any) => {
      if (String((s as any)?.status || '').toUpperCase() === 'CANCELLED') return false;
      if (String((s as any)?.date || '').slice(0, 10) !== day) return false;
      const empId = String((s as any)?.employee_id || '');
      if (wantEmp && empId !== wantEmp) return false;
      const emp: any = empById.get(empId);
      const empBranch = (emp as any)?.default_branch_id || (emp as any)?.branch_id || (s as any)?.branch_id;
      if (branchScope && branchScope !== '*' && canon(empBranch) !== canon(branchScope)) return false;
      return true;
    });
    const rows: any[] = [];
    for (const s of dayShifts) {
      const empId = String((s as any)?.employee_id || '');
      const emp: any = empById.get(empId) || {};
      const dayEvents = [
        ...(liveEvents || []).filter((e: any) => String((e as any)?.employee_id || '') === empId),
        ...(archived || []).filter((e: any) => String((e as any)?.employee_id || '') === empId),
      ];
      // Dedupe live/archive theo event_id (kho archive có thể chứa bản cũ).
      const seen = new Set<string>();
      const uniq = dayEvents.filter((e: any) => {
        const id = String((e as any)?.event_id || '');
        if (id && seen.has(id)) return false;
        if (id) seen.add(id);
        return true;
      });
      // Ghép lượt điểm danh trên TOÀN BỘ ca của NV trong ngày (không ghép
      // riêng từng ca): nếu chỉ truyền 1 ca, lượt của ca khác bị coi là "ca
      // chết" và bù nhầm sang ca đang thiếu chân.
      const empShifts = dayShifts.filter((x: any) => String((x as any)?.employee_id || '') === empId);
      const linked = linkDayEvents(empShifts, uniq);
      const slot: any = linked.get(String((s as any)?.assignment_id || '')) || {};
      const inEvt = slot.CHECK_IN;
      const outEvt = slot.CHECK_OUT;
      const absentEvt = slot.ABSENT;
      const hours = shiftHoursOf(String((s as any)?.shift_code || ''), (emp as any)?.group);
      const rate = Number((emp as any)?.current_rate_per_hour) || 0;
      const lateMin = lateMinutesOfEvent(inEvt, String((s as any)?.start_at || ''));
      const storedTier = String((inEvt as any)?.fine_tier || '').toUpperCase();
      const storedAmt = Number((inEvt as any)?.fine_amount) || 0;
      const storedValid = !!storedTier && storedTier !== 'NONE' && !(storedTier === 'FLAT_30K' && lateMin < LATE_FINE_GRACE_MINUTES);
      const calcFine = lateFineFor(lateMin, hours * rate);
      const hasFine = storedValid || storedAmt > 0 || lateMin >= LATE_FINE_GRACE_MINUTES;
      const fineTier = hasFine ? (storedValid ? storedTier : calcFine.tier) : 'NONE';
      const fineAmount = hasFine
        ? (storedValid ? (storedTier === 'FULL_SHIFT' ? 0 : storedAmt) : calcFine.deduction)
        : 0;
      const status = String((s as any)?.status || '');
      const flags: string[] = [];
      if (!inEvt) flags.push('MISSING_IN');
      if (!outEvt) flags.push('MISSING_OUT');
      if (hasFine) flags.push('FINE');
      if (absentEvt) flags.push('ABSENT');
      if (status.toUpperCase() === 'DRAFT') flags.push('DRAFT');
      if (inEvt && outEvt) flags.push('COMPLETE');
      const needsAction = !inEvt || !outEvt || hasFine || !!absentEvt || status.toUpperCase() === 'DRAFT';
      rows.push({
        assignment_id: String((s as any)?.assignment_id || ''),
        employee_id: empId,
        employee_code: String((emp as any)?.employee_code || ''),
        employee_name: String((emp as any)?.full_name || empId),
        branch_id: String((emp as any)?.default_branch_id || (s as any)?.branch_id || ''),
        shift_code: String((s as any)?.shift_code || ''),
        start_at: String((s as any)?.start_at || ''),
        end_at: String((s as any)?.end_at || ''),
        status,
        in_time: inEvt ? String((inEvt as any)?.client_time || '') : null,
        out_time: outEvt ? String((outEvt as any)?.client_time || '') : null,
        is_late: !!inEvt && lateMin > 0,
        minutes_late: lateMin,
        fine_tier: fineTier,
        fine_amount: fineAmount,
        has_absent: !!absentEvt,
        is_complete: !!(inEvt && outEvt),
        has_fine: hasFine,
        needs_action: needsAction,
        flags,
      });
    }
    rows.sort((a: any, b: any) =>
      String(a.employee_name).localeCompare(String(b.employee_name), 'vi') ||
      String(a.start_at).localeCompare(String(b.start_at)));
    const uniqueEmp = new Set(rows.map((r: any) => r.employee_id));
    return {
      date: day,
      rows,
      totals: {
        shifts: rows.length,
        employees: uniqueEmp.size,
        incomplete: rows.filter((r: any) => !r.is_complete).length,
        fined: rows.filter((r: any) => r.has_fine).length,
        drafts: rows.filter((r: any) => String(r.status).toUpperCase() === 'DRAFT').length,
        complete: rows.filter((r: any) => r.is_complete).length,
      },
    };
  }

  /**
   * Thử lại upload ảnh chấm công lỗi (đang giữ inline `event_photo`): Drive hồi
   * là ảnh hiện lại trên modal/ZIP, base64 inline được dọn để nhẹ bộ nhớ + ID
   * thật được đẩy lên Sheet ngay. Chạy nền mỗi 5 phút (tối đa `limit` lượt cũ
   * nhất). Không cấu hình Drive thì bỏ qua.
   */
  async retryFailedPhotoUploads(limit = 20): Promise<{ checked: number; recovered: number }> {
    const sync = (this.repo as any)?.syncService;
    const fb = (this.repo as any)?.fallbackAdapter;
    if (!sync?.uploadImageToDrive || !Array.isArray(fb?.attendanceEvents)) return { checked: 0, recovered: 0 };
    try {
      const st = sync.getDriveUploadStatus ? sync.getDriveUploadStatus() : null;
      // Chỉ bỏ qua khi KHÔNG có cả Drive API lẫn webhook dự phòng.
      if (st && st.driveConfigured === false && !st.webhookConfigured) {
        return { checked: 0, recovered: 0 };
      }
    } catch { /* thử vẫn chạy */ }
    const cands = (fb.attendanceEvents as any[])
      .filter(
        (e: any) =>
          (!((e as any)?.drive_object_id) || String((e as any).drive_object_id).startsWith('DRV_')) &&
          ((e as any)?.event_photo || readAttendancePhotoDiskAsDataUrl((e as any)?.event_id))
      )
      .slice(0, Math.max(1, Math.min(50, limit)));
    let recovered = 0;
    for (const e of cands) {
      try {
        // Sau restart memory mất event_photo — hydrate từ đĩa để retry được.
        if (!(e as any)?.event_photo) {
          const fromDisk = readAttendancePhotoDiskAsDataUrl((e as any)?.event_id);
          if (fromDisk) (e as any).event_photo = fromDisk;
        }
        const evt: any = e as any;
        const day = AttendanceService.vnDateStr(new Date(evt.client_time || evt.server_received_at || Date.now()));
        const safe = (v: unknown) => String(v ?? '').replace(/[\\/:*?"<>|]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 80) || 'KHONG_XAC_DINH';
        const emp = await this.repo.getEmployeeById(evt.employee_id).catch(() => null);
        const branchId = evt.branch_id || (emp as any)?.default_branch_id || 'CN130';
        const branchFolderId = typeof (sync as any).resolveAttendanceFolderId === 'function'
          ? await (sync as any).resolveAttendanceFolderId(branchId)
          : getAttendanceFolderForBranch(branchId);
        const employeeName = safe(emp?.full_name || evt.employee_id || 'KHONG_NV');
        const fileName = evt.type === 'CHECK_IN' ? 'check in.jpg' : evt.type === 'CHECK_OUT' ? 'check out.jpg' : `${safe(evt.type || 'photo')}.jpg`;
        const segments = [day, employeeName];

        const r = typeof (sync as any).upsertBufferToDrivePath === 'function'
          ? await (sync as any).upsertBufferToDrivePath(
              fileName,
              'image/jpeg',
              Buffer.from(String(evt.event_photo).replace(/^data:image\/\w+;base64,/, ''), 'base64'),
              segments,
              branchFolderId,
            )
          : typeof (sync as any).uploadBufferToDrivePath === 'function'
            ? await sync.uploadBufferToDrivePath(
                fileName,
                'image/jpeg',
                Buffer.from(String(evt.event_photo).replace(/^data:image\/\w+;base64,/, ''), 'base64'),
                segments,
                branchFolderId,
              )
            : await sync.uploadImageToDrive(
                `${evt.employee_id || 'unknown'}_${evt.type || 'CHECK'}_${Date.now()}.jpg`,
                'image/jpeg',
                String(evt.event_photo),
              );
        if (r?.fileId && !String(r.fileId).startsWith('DRV_')) {
          (e as any).drive_object_id = r.fileId;
          delete (e as any).event_photo;
          // Đã chắc chắn có trên Drive -> dọn bản đệm VPS ngay.
          deleteAttendancePhotoDisk(String((e as any).event_id || ''));
          // PostgreSQL là nguồn sự thật: persist ngay drive id mới để restart
          // không quay lại trạng thái DRV_LOCAL.
          try {
            await this.repo.updateAttendanceEvent(String((e as any).event_id || ''), {
              drive_object_id: r.fileId,
              event_photo: undefined,
            } as any);
          } catch { /* ảnh vẫn hiển thị từ Drive; lần sau cập nhật lại */ }
          recovered++;
        }
      } catch { /* lần sau thử lại */ }
    }
    if (recovered > 0) {
      try {
        await sync.pushEventsTab(fb).catch(() => 0);
      } catch { /* best-effort */ }
      if (this.io) {
        try {
          this.io.emit('data:updated', {
            entity: 'attendance',
            data: { action: 'photo-recovered', recovered },
            timestamp: new Date().toISOString(),
          });
        } catch { /* non-fatal */ }
      }
    }
    return { checked: cands.length, recovered };
  }

  /**
   * Tự động ghi VẮNG: ca PUBLISHED đã kết thúc quá `graceMinutes` mà không có
   * CHECK_IN/ABSENT nào -> tạo bản ghi ABSENT làm chứng cứ (đồng bộ Sheets như
   * mọi sự kiện khác). Idempotent theo request_id nên tick chồng không dup.
   */
  async markAbsentees(now: Date = new Date(), graceMinutes = 30): Promise<{ checked: number; marked: number; cleaned: number }> {
    const todayStr = now.toISOString().split('T')[0];
    const branches = await this.repo.getBranches().catch(() => []);
    const branchIds = (branches || []).map((b: any) => b.id || b.branch_id).filter(Boolean);
    const scopes = branchIds.length > 0 ? branchIds : ['*'];
    let checked = 0;
    let marked = 0;
    let cleaned = 0;
    // Kho lưu trữ tuần cũ (sự kiện đã archive khỏi realtime): tra 1 lần để không
    // đánh vắng oan ca NV đã điểm danh + dọn bản vắng oan đã ghi nhầm trước đây.
    const archLegsByAssign = new Map<string, Set<string>>();
    const archEvtsByEmpDay = new Map<string, any[]>();
    try {
      const sync = (this.repo as any)?.syncService;
      if (sync?.getArchivedAttendanceEvents) {
        const archived = await sync.getArchivedAttendanceEvents('2000-01-01', todayStr).catch(() => []);
        for (const e of archived || []) {
          const aid = String((e as any)?.assignment_id || '');
          if (aid) {
            if (!archLegsByAssign.has(aid)) archLegsByAssign.set(aid, new Set());
            archLegsByAssign.get(aid)!.add(String((e as any)?.type || ''));
          }
          const t = new Date((e as any)?.client_time || '').getTime();
          if (Number.isFinite(t)) {
            const day = new Date(t + 7 * 3_600_000).toISOString().slice(0, 10);
            const k = `${String((e as any)?.employee_id || '')}|${day}`;
            if (!archEvtsByEmpDay.has(k)) archEvtsByEmpDay.set(k, []);
            archEvtsByEmpDay.get(k)!.push(e);
          }
        }
      }
    } catch { /* thiếu kho thì xét live như cũ */ }
    // Map ca live toàn hệ thống theo NV+ngày (1 lần): NV có ca 2 chi nhánh cùng
    // ngày thì check-in ca CN kia vẫn tính "đã gắn ca live".
    const crossBranchLive = new Map<string, Set<string>>();
    try {
      const cross = await this.repo.getShiftsForWeek('*', '2000-01-01').catch(() => []);
      for (const s of cross || []) {
        if ((s as any)?.status === 'CANCELLED') continue;
        const k = `${(s as any)?.employee_id}|${String((s as any)?.date || '').slice(0, 10)}`;
        const id = String((s as any)?.assignment_id || '');
        if (!id) continue;
        if (!crossBranchLive.has(k)) crossBranchLive.set(k, new Set());
        crossBranchLive.get(k)!.add(id);
      }
    } catch { /* thiếu thì map theo scope bên dưới vẫn đúng */ }
    for (const branchId of scopes) {
      const shifts = await this.repo.getShiftsForWeek(branchId, '2000-01-01').catch(() => []);
      // ID ca live theo NV+ngày (tra cứu 1 lần): phiếu check-in mồ côi (gắn ca đã
      // hủy/mất sau khi HR xếp lại) vẫn là bằng chứng có mặt — không đánh vắng
      // oan. Phiếu gắn ca live KHÁC cùng ngày (VD ngày 2 ca) thì ca này vẫn vắng.
      // (Map bù liên chi nhánh ngoài vòng lặp để NV 2 CN cùng ngày vẫn đúng.)
      const liveByEmpDay = new Map<string, Set<string>>(crossBranchLive);
      const cancelledByEmpDay = new Map<string, Set<string>>();
      for (const s of shifts || []) {
        const k = `${(s as any)?.employee_id}|${String((s as any)?.date || '').slice(0, 10)}`;
        const id = String((s as any)?.assignment_id || '');
        if (!id) continue;
        if ((s as any)?.status === 'CANCELLED') {
          if (!cancelledByEmpDay.has(k)) cancelledByEmpDay.set(k, new Set());
          cancelledByEmpDay.get(k)!.add(id);
        } else {
          if (!liveByEmpDay.has(k)) liveByEmpDay.set(k, new Set());
          else liveByEmpDay.set(k, new Set([...liveByEmpDay.get(k)!, id]));
        }
      }
      for (const s of shifts || []) {
        if ((s as any).status !== 'PUBLISHED') continue;
        if ((s as any).date >= todayStr) continue; // chỉ ngày đã qua
        const endMs = new Date((s as any).end_at).getTime();
        if (!Number.isFinite(endMs) || now.getTime() - endMs < graceMinutes * 60000) continue;
        checked++;
        const events = await this.repo.getAttendanceEvents((s as any).employee_id, (s as any).date).catch(() => []);
        const sid = String((s as any).assignment_id || '');
        const dayKey = `${(s as any)?.employee_id}|${String((s as any)?.date || '').slice(0, 10)}`;
        const archLegs = archLegsByAssign.get(sid) || new Set<string>();
        const liveIn = (events || []).some(
          (e: any) => String((e as any)?.assignment_id || '') === sid && String((e as any)?.type || '') === 'CHECK_IN'
        );
        const liveAbs = (events || []).filter(
          (e: any) => String((e as any)?.assignment_id || '') === sid && String((e as any)?.type || '') === 'ABSENT'
        );
        // Dọn vắng oan đã ghi nhầm trước đây: ca có check-in (live/kho) mà vẫn còn
        // bản VẮNG -> xóa để lưới + đối soát hết báo vắng oan.
        if (liveAbs.length > 0 && (liveIn || archLegs.has('CHECK_IN'))) {
          for (const w of liveAbs) {
            try {
              if (await this.repo.deleteAttendanceEvent((w as any).event_id)) {
                cleaned++;
                (w as any)._deleted = true;
              }
            } catch { /* phiếu khác xử tiếp */ }
          }
        }
        // Còn chân điểm danh/vắng (live/kho) -> không đánh vắng thêm.
        if (liveIn || archLegs.has('CHECK_IN')) continue;
        const absLeft = liveAbs.some((w: any) => !(w as any)._deleted) || archLegs.has('ABSENT');
        if (absLeft) continue;
        // NV đã check-in cùng ngày (dù phiếu gắn ca khác do HR xếp lại lịch sau
        // đó, kể cả bản đã archive) thì KHÔNG đánh vắng — giữ công, HR đối soát
        // lại liên kết sau.
        const k = dayKey;
        const liveIds = liveByEmpDay.get(k) || new Set<string>();
        const deadIds = cancelledByEmpDay.get(k) || new Set<string>();
        const dayEvts = [...(events || []), ...(archEvtsByEmpDay.get(k) || [])];
        const orphanCheckIn = dayEvts.some((e: any) => {
          if (String((e as any)?.type || '') !== 'CHECK_IN') return false;
          const aid = String((e as any)?.assignment_id || '');
          if (!aid) return true;
          if (aid === String((s as any)?.assignment_id || '')) return true;
          if (deadIds.has(aid)) return true;
          if (!liveIds.has(aid)) return true;
          return false;
        });
        if (orphanCheckIn) continue;
        const requestId = `ABSENT_${(s as any).assignment_id}`;
        const dup = await this.repo.findAttendanceEventByRequestId(requestId).catch(() => null);
        if (dup) continue;
        await singleWriterQueue
          .enqueue({
            entityType: 'SU_KIEN_DIEM_DANH',
            entityId: requestId,
            actorId: 'SYSTEM',
            execute: async () => {
              const exists = await this.repo.findAttendanceEventByRequestId(requestId).catch(() => null);
              if (exists) return exists;
              return this.repo.recordAttendanceEvent({
                event_id: `EVT_ABSENT_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
                request_id: requestId,
                assignment_id: (s as any).assignment_id,
                employee_id: (s as any).employee_id,
                branch_id: (s as any).branch_id,
                type: 'ABSENT' as any,
                client_time: (s as any).end_at,
                server_received_at: now.toISOString(),
                gps_latitude: 0,
                gps_longitude: 0,
                gps_accuracy: 0,
                distance_meters: 0,
                gps_status: 'UNAVAILABLE',
              } as any);
            },
          })
          .catch(() => null);
        marked++;
      }
    }
    return { checked, marked, cleaned };
  }

  // --- Adjustments ---
  /** Loại phiếu từ tiền tố [TYPE] trong lý do (để chống gửi trùng cùng ca). */
  static adjustmentKindOf(reason: string): string {
    return String(reason || '').match(/^\[([A-Z_]+)\]/)?.[1] || '';
  }

  /** Số ngày còn đối soát chống trùng nội dung ảnh/nội dung phiếu. */
  static readonly ADJUSTMENT_DUP_WINDOW_DAYS = 90;

  /**
   * Phần "nội dung" thật của lý do: bỏ tiền tố `[LOAI]` và ngày sự cố
   * (`YYYY-MM-DD:`) để 2 phiếu khác ngày nhưng cùng nội dung vẫn bị coi là trùng.
   */
  static adjustmentReasonBody(reason: string): string {
    return String(reason || '')
      .replace(/^\s*\[[A-Z_]+\]\s*/, '')
      .replace(/^\s*\d{4}-\d{2}-\d{2}\s*[:\-–]?\s*/, '')
      .trim();
  }

  /** Chuẩn hóa text để so trùng: bỏ dấu tiếng Việt, dấu câu, khoảng trắng thừa. */
  static normalizeAdjustmentText(input: string): string {
    return String(input || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/Đ/g, 'D')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /**
   * Nội dung 2 phiếu được coi là "tương tự" khi:
   * - trùng khớp sau chuẩn hóa, HOẶC
   * - một nội dung nằm trong nội dung còn lại (độ dài ≥ 12 ký tự), HOẶC
   * - độ tương đồng token (Jaccard) ≥ 0.8.
   */
  static adjustmentReasonSimilar(a: string, b: string): boolean {
    const na = AttendanceService.normalizeAdjustmentText(AttendanceService.adjustmentReasonBody(a));
    const nb = AttendanceService.normalizeAdjustmentText(AttendanceService.adjustmentReasonBody(b));
    if (!na || !nb) return false;
    if (na === nb) return true;
    const short = na.length <= nb.length ? na : nb;
    const long = na.length <= nb.length ? nb : na;
    if (short.length >= 12 && long.includes(short)) return true;
    const ta = new Set(na.split(' '));
    const tb = new Set(nb.split(' '));
    let inter = 0;
    for (const t of ta) if (tb.has(t)) inter++;
    const union = ta.size + tb.size - inter;
    return union > 0 && inter / union >= 0.8;
  }

  /** Mã băm SHA-256 của ảnh (bỏ tiền tố data URL) — chống dùng lại đúng 1 ảnh. */
  static adjustmentPhotoHash(photoBase64: string): string {
    const raw = String(photoBase64 || '').replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '').trim();
    if (!raw) return '';
    try {
      const buf = Buffer.from(raw, 'base64');
      if (!buf.length) return '';
      return createHash('sha256').update(buf).digest('hex');
    } catch {
      return '';
    }
  }

  /** Mốc tạo phiếu (epoch ms) — ưu tiên epoch nhúng trong mã `ADJ_<ms>_<rand>`. */
  static adjustmentCreatedMsOf(adj: any): number {
    const m = String(adj?.adjustment_id || '').match(/^ADJ_(\d{12,13})(?:_|$)/);
    if (m) {
      const t = Number(m[1]);
      if (Number.isFinite(t) && t > 0) return t;
    }
    const t = Date.parse(String(adj?.created_at || ''));
    return Number.isFinite(t) ? t : 0;
  }

  /** Hash ảnh của phiếu đã có: ưu tiên `photo_hash` đã lưu, rớt về đọc ảnh đệm trên đĩa. */
  static adjustmentExistingPhotoHash(adj: any): string {
    const saved = String(adj?.photo_hash || '').trim();
    if (saved) return saved;
    try {
      const disk = readAdjustmentPhotoDisk(String(adj?.adjustment_id || ''));
      if (disk?.buffer?.length) return createHash('sha256').update(disk.buffer).digest('hex');
    } catch { /* best-effort */ }
    return '';
  }

  async requestAdjustment(data: {
    assignmentId: string;
    employeeId: string;
    branchId: string;
    reason: string;
    minutesRequested: number;
    /** Ảnh bằng chứng base64 — adapter upload lên Drive thành evidence_drive_id rồi bỏ. */
    photoBase64?: string;
    /** Ngày sự cố NV chọn (YYYY-MM-DD) — dùng để chốt đúng ca, chống gắn nhầm ca ngày khác. */
    incidentDate?: string;
  }) {
    // ID duy nhất tuyệt đối (trước đây chỉ Date.now() -> 2 phiếu cùng mili giây
    // sẽ trùng ID, bản ghi đè nhau, xóa/sửa chỉ trúng 1 bản).
    const adjId = `ADJ_${Date.now()}_${Math.floor(Math.random() * 1000000)}`;
    return singleWriterQueue.enqueue({
      entityType: 'DIEU_CHINH_CONG',
      entityId: adjId,
      actorId: data.employeeId,
      execute: async () => {
        // Khung giờ tạo phiếu 08:00–21:00 hằng ngày (giờ VN) — ngoài giờ chặn ngay.
        const vnH = AttendanceService.vnHourNow();
        if (vnH < AttendanceService.ADJUSTMENT_CREATE_OPEN_HOUR || vnH >= AttendanceService.ADJUSTMENT_CREATE_CLOSE_HOUR) {
          throw new Error('ADJUSTMENT_WINDOW_CLOSED: Chỉ được tạo phiếu từ 08:00 đến 21:00 hằng ngày! Ngoài giờ hệ thống không nhận phiếu, quay lại trong khung giờ nhé.');
        }
        // BẮT BUỘC ảnh bằng chứng: không có ảnh thì phiếu KHÔNG được gửi.
        // Chặn ở server để app cũ / gọi API trực tiếp cũng không lách được.
        const photoBase64 = String(data.photoBase64 || '').trim();
        if (!photoBase64) {
          throw new Error('ADJUSTMENT_PHOTO_REQUIRED: Phiếu bổ sung công bắt buộc phải có ảnh bằng chứng! Chụp hoặc chọn ảnh rồi gửi lại.');
        }
        const photoHash = AttendanceService.adjustmentPhotoHash(photoBase64);
        if (!photoHash) {
          throw new Error('ADJUSTMENT_PHOTO_INVALID: Ảnh bằng chứng không hợp lệ hoặc bị lỗi! Vui lòng chọn ảnh khác.');
        }
        // Chốt đúng ca theo NGÀY sự cố (không tin mù assignment client gửi):
        // app NV cũ thiếu ca ngày đó sẽ rớt về ca đầu danh sách (sai ngày) khiến
        // duyệt xong dựng công nhầm sang ngày khác.
        const resolved = await this.resolveAdjustmentShift(data.employeeId, data.assignmentId, data.incidentDate || data.reason);
        if (!resolved) {
          const d = AttendanceService.incidentDateOf(data.incidentDate || data.reason);
          throw new Error(`ADJUSTMENT_NO_SHIFT: Ngày ${d || '(chưa rõ)'} không có ca làm việc nào được xếp! Kiểm tra lại ngày hoặc liên hệ HR xếp ca trước.`);
        }
        const assignmentId = (resolved as any).assignment_id;
        // Chống trùng phiếu: cùng NV + cùng ca + cùng loại mà đã có phiếu PENDING
        // (bấm đúp, mạng retry, gửi lại) thì từ chối tạo mới.
        const kind = AttendanceService.adjustmentKindOf(data.reason);
        const existing = await this.repo.listAttendanceAdjustments(undefined, data.employeeId).catch(() => []);
        const dup = (existing || []).find((x: any) =>
          (x as any).status === 'PENDING' &&
          (x as any).assignment_id === assignmentId &&
          (kind
            ? AttendanceService.adjustmentKindOf((x as any).reason) === kind
            : (x as any).reason === data.reason)
        );
        if (dup) {
          throw new Error('ADJUSTMENT_DUPLICATE: Bạn đã có phiếu cùng ca đang chờ duyệt, không cần gửi lại! Chờ HR xử lý phiếu hiện tại.');
        }
        // Chống trùng nội dung / trùng ảnh: quét phiếu của chính NV trong 90 ngày
        // gần nhất. Nội dung tương tự HOẶC ảnh giống nhau đều bị loại, không cho
        // gửi — tránh 1 sự việc gửi nhiều phiếu. Phiếu đã bị TỪ CHỐI không tính
        // (NV được sửa nội dung/ảnh và gửi lại).
        const dupWindowStart = Date.now() - AttendanceService.ADJUSTMENT_DUP_WINDOW_DAYS * 86_400_000;
        for (const x of existing || []) {
          if (String((x as any)?.status || '').toUpperCase() === 'REJECTED') continue;
          if (AttendanceService.adjustmentCreatedMsOf(x) < dupWindowStart) continue;
          const samePhoto = Boolean(photoHash) && AttendanceService.adjustmentExistingPhotoHash(x) === photoHash;
          if (samePhoto) {
            const day = AttendanceService.incidentDateOf((x as any)?.reason) || 'trước đó';
            throw new Error(`ADJUSTMENT_DUPLICATE_PHOTO: Hình ảnh bằng chứng này đã được dùng cho phiếu ${(x as any)?.adjustment_id} (${day}) — không thể gửi trùng! Vui lòng dùng ảnh khác.`);
          }
          if (AttendanceService.adjustmentReasonSimilar(data.reason, (x as any)?.reason)) {
            const day = AttendanceService.incidentDateOf((x as any)?.reason) || 'trước đó';
            throw new Error(`ADJUSTMENT_SIMILAR_CONTENT: Nội dung phiếu trùng/tương tự phiếu ${(x as any)?.adjustment_id} (${day}) đã gửi trước đó — vui lòng nhập nội dung khác hoặc chờ HR xử lý!`);
          }
        }
        // Phiếu quên check-in/out: KHÔNG giới hạn số phiếu/tuần (chống trùng PENDING
        // cùng ca ở trên đã đủ).
        // Phiếu BU_CONG_NGAY: ngày bù trong tháng hiện tại + tốn 5 điểm (trừ ngay,
        // từ chối/hết hạn thì hoàn lại) + QUOTA 1 phiếu/tuần, tối đa 4 phiếu/tháng.
        // Tuần không dùng được cộng dồn trong cùng tháng; qua tháng mới reset về
        // đúng số tuần đã bắt đầu của tháng đó (không mang phiếu tháng cũ sang).
        // Số điểm thực trừ cho phiếu này (0 = NV thử việc được miễn) — lưu kèm
        // phiếu để hoàn đúng số điểm khi bị từ chối/hết hạn.
        let pointsCharged = 0;
        if (kind === 'BU_CONG_NGAY') {
          const quota = AttendanceService.buCongNgayQuotaOf(existing, data.employeeId, new Date());
          // Kiểm tra TUẦN trước: tuần này đã dùng 1 phiếu thì chặn ngay (kể cả
          // tháng còn phiếu cộng dồn) — thông báo đúng lý do cho NV.
          if (quota.availableNow <= 0) {
            if (quota.weekUsed >= 1) {
              throw new Error(`BU_CONG_NGAY_WEEK_LIMIT: Tuần này (${quota.weekStart} → ${quota.weekEnd}) bạn đã dùng ${quota.weekUsed} phiếu. Mỗi tuần được 1 phiếu, tuần chưa dùng được cộng dồn trong tháng — hiện còn ${quota.monthRemaining}/${AttendanceService.BU_CONG_NGAY_MONTH_LIMIT} phiếu cả tháng, vui lòng chờ tuần sau.`);
            }
            throw new Error(`BU_CONG_NGAY_MONTH_LIMIT: Tháng ${quota.month} bạn đã dùng đủ ${quota.monthLimit}/${AttendanceService.BU_CONG_NGAY_MONTH_LIMIT} phiếu bù công ngày. Qua tháng mới hệ thống mới mở lại (không cộng dồn phiếu tháng cũ).`);
          }
          if (quota.monthUsed >= AttendanceService.BU_CONG_NGAY_MONTH_LIMIT) {
            throw new Error(`BU_CONG_NGAY_MONTH_LIMIT: Tháng ${quota.month} bạn đã dùng đủ ${AttendanceService.BU_CONG_NGAY_MONTH_LIMIT}/${AttendanceService.BU_CONG_NGAY_MONTH_LIMIT} phiếu bù công ngày. Qua tháng mới hệ thống mới mở lại (không cộng dồn phiếu tháng cũ).`);
          }
          const todayVn = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
          const incDay = AttendanceService.incidentDateOf(data.incidentDate || data.reason);
          if (!incDay || incDay.slice(0, 7) !== todayVn.slice(0, 7)) {
            throw new Error('BU_CONG_NGAY_MONTH: Phiếu bù công ngày chỉ chọn ngày trong tháng hiện tại!');
          }
          // NV THỬ VIỆC (PROBATION) được MIỄN ĐIỂM: chưa cần tích điểm để dùng
          // chức năng bù công ngày. Chỉ NV chính thức mới bị trừ điểm.
          const me: any = await this.repo.getEmployeeById(data.employeeId).catch(() => null);
          const pointCost = AttendanceService.buCongNgayPointCost(me);
          if (pointCost > 0) {
            const pts = AttendanceService.adjustPointsOf(me);
            if (pts.balance < pointCost) {
              throw new Error(`ADJUSTMENT_NO_POINTS: Phiếu bù công ngày tốn ${pointCost} điểm, bạn đang có ${pts.balance} điểm (đủ 1 ca check-in + check-out = +${AttendanceService.POINTS_PER_COMPLETE_SHIFT} điểm). Tích thêm điểm rồi gửi lại!`);
            }
            await this.addAdjustPoints(data.employeeId, 0, pointCost);
          }
          pointsCharged = pointCost;
        }
        return this.repo.createAttendanceAdjustment({
          adjustment_id: adjId,
          assignment_id: assignmentId,
          employee_id: data.employeeId,
          branch_id: data.branchId,
          reason: data.reason,
          minutes_requested: data.minutesRequested,
          status: 'PENDING',
          // Transient: adapter upload Drive -> evidence_drive_id rồi tự bỏ (không lưu base64).
          ...(photoBase64 ? { photo_base64: photoBase64 } : {}),
          // Mã băm ảnh: chống dùng lại đúng ảnh đó cho phiếu khác.
          photo_hash: photoHash,
          // 0 = miễn phí (NV thử việc) — không trừ điểm, không hoàn điểm khi hủy.
          points_charged: pointsCharged,
        });
      },
    });
  }

  /** Ngày sự cố của phiếu (từ incidentDate client gửi, rớt về ngày trong lý do). */
  static incidentDateOf(input: string): string {
    const m = String(input || '').match(/(\d{4}-\d{2}-\d{2})/);
    return m ? m[1] : '';
  }

  /**
   * Chốt ca đúng NGÀY sự cố của phiếu: ưu tiên assignment client gửi nếu cùng ngày,
   * ngược lại lấy ca đầu (không hủy) của NV đúng ngày đó. Không có ca -> null
   * (chặn tạo/duyệt sai ngày).
   *
   * QUAN TRỌNG: ca gắn trên phiếu có thể ĐÃ BỊ HỦY khi HR "Sửa ca"/xếp lại lịch;
   * khi đó phải bám sang ca THAY THẾ còn sống cùng ngày + cùng mã ca. Nếu vẫn trả
   * ca đã hủy thì dựng công/duyệt bù sẽ tạo chân trùng và KHÔNG gỡ được phạt trên
   * lượt chấm công thật (đang gắn ca thay thế).
   */
  private async resolveAdjustmentShift(employeeId: string, assignmentId?: string, dateInput?: string): Promise<any | null> {
    const day = AttendanceService.incidentDateOf(dateInput || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
    const list = await this.repo.getShiftsForEmployee(employeeId, day, day).catch(() => []);
    const same = (list || []).filter((s: any) => String((s as any).date || '').slice(0, 10) === day);
    const live = same.filter((s: any) => String((s as any)?.status || '').toUpperCase() !== 'CANCELLED');
    if (assignmentId && !String(assignmentId).startsWith('SHIFT_UNKNOWN_')) {
      const direct = await this.repo.getShiftById(assignmentId).catch(() => null);
      if (direct && String((direct as any).date || '').slice(0, 10) === day) {
        if (String((direct as any)?.status || '').toUpperCase() !== 'CANCELLED') return direct;
        // Ca trên phiếu đã bị hủy -> tìm ca thay thế cùng ngày + cùng mã ca.
        const code = String((direct as any)?.shift_code || '');
        const replacement = code
          ? live.find((s: any) => String((s as any)?.shift_code || '') === code)
          : null;
        return replacement || direct;
      }
    }
    if (same.length === 0) return null;
    return live[0] || same[0];
  }

  /**
   * Map assignment còn sống (không CANCELLED) của NV trong đúng NGÀY phiếu ->
   * mã ca. Dùng để nhận diện lượt điểm danh "mồ côi" (ca cũ đã bị hủy/đổi lịch)
   * và ca THAY THẾ cùng mã ca mà lưới + payroll vẫn gộp lượt vào.
   */
  private async adjustmentLiveAssignments(employeeId: string, day: string): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (!employeeId || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return out;
    const list = await this.repo.getShiftsForEmployee(employeeId, day, day).catch(() => [] as any[]);
    for (const s of list || []) {
      if (String((s as any)?.status || '').toUpperCase() === 'CANCELLED') continue;
      const id = String((s as any)?.assignment_id || '');
      if (id) out.set(id, String((s as any)?.shift_code || ''));
    }
    return out;
  }

  /**
   * Lượt điểm danh có thuộc ca/ngày của phiếu bù công không?
   *  - Đúng assignment của ca -> có.
   *  - Mồ côi (không gắn ca) -> có.
   *  - Gắn assignment KHÔNG còn sống trong ngày (ca cũ bị hủy/xếp lại, ca ngày
   *    khác) và rơi đúng NGÀY phiếu -> có (lưới/payroll đều gộp vào ca đúng ngày).
   *  - Ca trên phiếu ĐÃ HỦY, lượt nằm trên ca THAY THẾ cùng mã ca (VD HR "Sửa ca"
   *    tạo assignment mới cho đúng ca đó) -> có.
   *  - Gắn ca live KHÁC cùng ngày (phiếu vẫn còn ca live) -> KHÔNG (tránh xóa
   *    phạt oan ca khác).
   */
  private adjustmentEventRelevant(
    e: any,
    adjAssign: string,
    day: string,
    liveAssigns: Map<string, string>,
    adjShiftCode = '',
  ): boolean {
    const aid = String((e as any)?.assignment_id || '');
    if (adjAssign && aid === adjAssign) return true;
    if (!aid) return true;
    const liveCode = liveAssigns.get(aid);
    if (liveCode === undefined) {
      const t = new Date(String((e as any)?.client_time || '')).getTime();
      if (!Number.isFinite(t)) return true;
      return AttendanceService.vnDateStr(new Date(t)) === day;
    }
    // Lượt thuộc 1 ca live khác. Chỉ nhận khi ca trên phiếu KHÔNG còn live
    // (đã hủy/đổi lịch) và đây là ca thay thế cùng mã ca.
    if (liveAssigns.has(adjAssign)) return false;
    if (adjShiftCode) return String(liveCode) === String(adjShiftCode);
    return liveAssigns.size === 1;
  }

  /**
   * Duyệt (hoặc áp lại) phiếu bù công = XÓA VI PHẠM của ca đúng ngày:
   * gỡ cờ trễ/sớm/mức phạt trên mọi lượt IN/OUT + dọn bản ghi VẮNG — cả sổ live
   * lẫn kho lưu trữ tuần cũ. Idempotent; dùng chung cho lúc duyệt và nút "áp lại"
   * để 2 đường không bao giờ lệch nhau.
   */
  private async clearApprovedAdjustmentViolations(adj: any): Promise<{ cleared: number; archivedCleared: number }> {
    let cleared = 0;
    let archivedCleared = 0;
    const emp = String(adj?.employee_id || '');
    if (!emp) return { cleared, archivedCleared };
    const fixedShift = await this.resolveAdjustmentShift(adj?.employee_id, adj?.assignment_id, adj?.reason).catch(() => null);
    const day = String((fixedShift as any)?.date || '').slice(0, 10) || AttendanceService.incidentDateOf(adj?.reason);
    const assign = String((fixedShift as any)?.assignment_id || adj?.assignment_id || '');
    if (!assign) return { cleared, archivedCleared };
    const shiftCode = String((fixedShift as any)?.shift_code || '');
    const liveAssigns = await this.adjustmentLiveAssignments(emp, day);
    try {
      const evts = await this.repo.getAttendanceEvents(emp).catch(() => [] as any[]);
      for (const e of evts || []) {
        if (!this.adjustmentEventRelevant(e, assign, day, liveAssigns, shiftCode)) continue;
        const type = String((e as any)?.type || '').toUpperCase();
        // Duyệt bù công -> bản ghi VẮNG tự động của ca này là vi phạm giả: xóa
        // NGAY (không chờ tick dọn vắng 15 phút) để lưới hết đỏ tức thì.
        if (type === 'ABSENT') {
          const gone = await this.repo.deleteAttendanceEvent(String((e as any)?.event_id || '')).catch(() => false);
          if (gone) cleared++;
          continue;
        }
        if (type !== 'CHECK_IN' && type !== 'CHECK_OUT') continue;
        const dirty = (e as any)?.is_late === true
          || (e as any)?.is_early === true
          || Number((e as any)?.minutes_deviation) > 0
          || Number((e as any)?.fine_amount) > 0
          || (!!(e as any)?.fine_tier && String((e as any)?.fine_tier).toUpperCase() !== 'NONE');
        // is_late TRỐNG (dòng Sheet cũ/được ghi bởi luồng khác) khiến payroll +
        // lưới tự suy lại phút trễ từ giờ vào ca -> duyệt xong vẫn phạt. Phải
        // đóng dấu is_late=false tường minh, không chỉ khi đang có cờ phạt.
        const needsStamp = dirty || (e as any)?.is_late !== false;
        if (needsStamp) {
          const patch: any = { is_late: false, is_early: false, minutes_deviation: 0, fine_tier: 'NONE', fine_amount: 0 };
          const saved = await this.repo.updateAttendanceEvent(String((e as any)?.event_id || ''), patch).catch(() => null);
          if (!saved) continue;
          Object.assign(e as any, patch);
        }
        // Đếm cả chân vốn đã sạch: đây là số lượt của ca đã được xác nhận hợp lệ
        // (giữ nguyên ý nghĩa "_violationCleared" trước đây cho UI/thông báo).
        cleared++;
      }
    } catch { /* best-effort */ }
    // Tuần cũ đã archive: lượt điểm danh không còn ở bộ nhớ realtime. Duyệt bù
    // công sau mốc archive vẫn phải gỡ phạt trong kho, nếu không kỳ lương đọc kho
    // sẽ tự suy trễ từ giờ vào ca và phạt 100% lần nữa.
    try {
      const syncSvc: any = (this.repo as any)?.syncService;
      if (syncSvc?.getArchivedAttendanceEvents && syncSvc?.clearArchivedEventFines && day) {
        const archived: any[] = await syncSvc.getArchivedAttendanceEvents(day, day, emp) || [];
        const ids: string[] = [];
        for (const e of archived || []) {
          if (!this.adjustmentEventRelevant(e, assign, day, liveAssigns, shiftCode)) continue;
          const type = String((e as any)?.type || '').toUpperCase();
          // Vắng tự động đã lưu trữ: xóa hẳn để lưới tháng/lương không còn vi phạm.
          if (type === 'ABSENT') {
            if (syncSvc.deleteArchivedAttendanceEvent && (e as any)?.event_id) {
              const gone = await syncSvc.deleteArchivedAttendanceEvent(String((e as any).event_id)).catch(() => null);
              if (gone) archivedCleared++;
            }
            continue;
          }
          if (type === 'CHECK_IN' || type === 'CHECK_OUT') {
            const id = String((e as any)?.event_id || '');
            if (id) ids.push(id);
          }
        }
        if (ids.length > 0) archivedCleared += Number(await syncSvc.clearArchivedEventFines(ids).catch(() => 0)) || 0;
      }
    } catch { /* best-effort */ }
    return { cleared, archivedCleared };
  }

  async listAdjustments(branchId?: string, employeeId?: string) {
    return this.repo.listAttendanceAdjustments(branchId, employeeId);
  }

  /**
   * Gắn thông tin ca (mọi tuần, không chỉ tuần hiện tại) vào từng phiếu để UI
   * hiển thị "Ca cần bổ sung" đúng Ca 1/2/3 + ngày/giờ. Client chỉ tải ca tuần
   * hiện tại nên tra assignment_id phía client luôn rớt về "Ca tuần khác".
   * Tra: 1) theo assignment_id, 2) theo (nhân viên, ngày sự cố trong lý do).
   */
  async enrichAdjustmentsWithShift(list: any[]): Promise<any[]> {
    const out: any[] = [];
    const cache = new Map<string, any | null>();
    for (const a of list || []) {
      const aid = String((a as any)?.assignment_id || '');
      let shift: any = null;
      if (aid && !aid.startsWith('SHIFT_UNKNOWN_')) {
        if (cache.has(aid)) shift = cache.get(aid);
        else {
          shift = await this.repo.getShiftById(aid).catch(() => null);
          cache.set(aid, shift);
        }
      }
      if (!shift) {
        try { shift = await this.resolveAdjustmentShift((a as any)?.employee_id, aid || undefined, (a as any)?.reason).catch(() => null); }
        catch { shift = null; }
      }
      if (shift) {
        const rawDate = String((shift as any)?.date || '').slice(0, 10);
        out.push({
          ...a,
          shift_code: String((shift as any)?.shift_code || ''),
          shift_date: /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : '',
          shift_start_at: String((shift as any)?.start_at || ''),
          shift_end_at: String((shift as any)?.end_at || ''),
          shift_status: String((shift as any)?.status || ''),
        });
      } else {
        out.push(a);
      }
    }
    return out;
  }

  /**
   * Hiệu lực duyệt phiếu bổ sung công: **72 giờ** tính từ lúc nhận phiếu (tạo).
   * Quá 72h chưa duyệt, hệ thống tự động HỦY phiếu (giữ phiếu để đối soát,
   * hoàn 5 điểm nếu là phiếu Bù công cả ngày).
   */
  static readonly ADJUSTMENT_TTL_MINUTES = 72 * 60;
  /** Giữ alias cho tương thích — cùng mốc 72 giờ với mọi loại phiếu bù công. */
  static readonly BU_CONG_NGAY_TTL_MINUTES = 72 * 60;
  /** Khung giờ NV được TẠO phiếu (giờ VN): 08:00–21:00 hằng ngày, ngoài giờ báo lỗi. */
  static readonly ADJUSTMENT_CREATE_OPEN_HOUR = 8;
  static readonly ADJUSTMENT_CREATE_CLOSE_HOUR = 21;
  /** Phiếu BU_CONG_NGAY tốn 5 điểm/lượt; đủ 1 ca (check-in + check-out) +2 điểm. */
  static readonly BU_CONG_NGAY_COST = 5;
  static readonly POINTS_PER_COMPLETE_SHIFT = 2;

  /**
   * NV THỬ VIỆC (PROBATION) KHÔNG phải tích điểm để dùng chức năng bù công ngày.
   * Đây là quy định vận hành: thử việc chưa có đủ ca để tích điểm, nếu bắt tích
   * điểm thì không bao giờ gửi được phiếu.
   */
  static isProbationEmployee(emp: any): boolean {
    return String((emp as any)?.employment_status || '').trim().toUpperCase() === 'PROBATION';
  }

  /** Điểm phải trả cho 1 phiếu bù công ngày: NV thử việc = 0 (miễn phí). */
  static buCongNgayPointCost(emp: any): number {
    return AttendanceService.isProbationEmployee(emp) ? 0 : AttendanceService.BU_CONG_NGAY_COST;
  }

  /** Số điểm đã trừ lúc tạo phiếu. Phiếu cũ (chưa lưu trường này) coi như đã trừ đủ
   *  — trước đây mọi phiếu đều bị trừ 5 điểm. */
  static adjustmentPointsCharged(adj: any): number {
    const raw = (adj as any)?.points_charged;
    if (raw === undefined || raw === null || String(raw).trim() === '') {
      return AttendanceService.BU_CONG_NGAY_COST;
    }
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  }
  /** Quota phiếu bù công ngày: 1 phiếu/tuần, tối đa 4 phiếu/tháng. */
  static readonly BU_CONG_NGAY_MONTH_LIMIT = 4;

  /** Ngày VN (YYYY-MM-DD) của một mốc thời gian. */
  static vnDateStr(d: Date = new Date()): string {
    return new Date(d.getTime() + 7 * 3_600_000).toISOString().slice(0, 10);
  }

  /** Khóa tháng VN (YYYY-MM) của một mốc thời gian (ISO hoặc Date). */
  static vnMonthKeyOf(input: unknown): string {
    const t = Date.parse(String(input || ''));
    if (!Number.isFinite(t)) return '';
    return AttendanceService.vnDateStr(new Date(t)).slice(0, 7);
  }

  /**
   * Khóa tháng VN của 1 phiếu: ưu tiên epoch nhúng trong mã phiếu
   * (`ADJ_<epoch-ms>_<rand>`) vì `created_at` có thể bị gán lại sau restart/pull.
   */
  static adjustmentMonthKeyOf(adj: any): string {
    const id = String((adj as any)?.adjustment_id || '');
    const m = id.match(/^ADJ_(\d{12,13})(?:_|$)/);
    if (m) {
      const t = Number(m[1]);
      if (Number.isFinite(t) && t > 0) return AttendanceService.vnDateStr(new Date(t)).slice(0, 7);
    }
    return AttendanceService.vnMonthKeyOf((adj as any)?.created_at);
  }

  /**
   * Cổng admin chỉ hiển thị phiếu của THÁNG hiện tại (giờ VN): hết tháng thì
   * phiếu tháng cũ tự ẩn khỏi màn hình (dữ liệu vẫn còn trong Sheets/Drive để
   * đối soát — KHÔNG xóa). Sang tháng mới tự hiển thị phiếu tháng mới.
   */
  static filterAdjustmentsByVnMonth(list: any[], now: Date = new Date()): any[] {
    const month = AttendanceService.vnDateStr(now).slice(0, 7);
    return (list || []).filter((a: any) => AttendanceService.adjustmentMonthKeyOf(a) === month);
  }

  /** Thứ Hai đầu tuần (giờ VN) của ngày YYYY-MM-DD. */
  static mondayOf(dateStr: string): string {
    const t = Date.parse(`${String(dateStr || '').slice(0, 10)}T00:00:00Z`);
    if (!Number.isFinite(t)) return String(dateStr || '').slice(0, 10);
    const dow = new Date(t).getUTCDay(); // 0 = CN
    const delta = (dow + 6) % 7; // Thứ Hai = 0
    return new Date(t - delta * 86_400_000).toISOString().slice(0, 10);
  }

  /** Khoảng tuần Thứ Hai → Chủ Nhật của 1 ngày. */
  static weekBoundsOf(dateStr: string): { start: string; end: string } {
    const start = AttendanceService.mondayOf(dateStr);
    const endT = Date.parse(`${start}T00:00:00Z`) + 6 * 86_400_000;
    return { start, end: Number.isFinite(endT) ? new Date(endT).toISOString().slice(0, 10) : start };
  }

  /** Ngày dùng phiếu: ưu tiên created_at (lúc NV dùng quota), rớt về ngày sự cố. */
  static adjustmentUsedDate(adj: any): string {
    const created = String((adj as any)?.created_at || '');
    const t = Date.parse(created);
    if (Number.isFinite(t)) return AttendanceService.vnDateStr(new Date(t));
    return AttendanceService.incidentDateOf(String((adj as any)?.reason || '')) || created.slice(0, 10);
  }

  /**
   * Quota phiếu BU_CONG_NGAY tính đến hiện tại.
   *  - Mỗi tuần (Thứ Hai–CN) có 1 phiếu; tuần đã qua mà chưa dùng thì cộng dồn.
   *  - Tối đa 4 phiếu/tháng; sang tháng mới reset, không mang phiếu cũ theo.
   *  - Chỉ PENDING + APPROVED mới chiếm quota (REJECTED được hoàn điểm/hoàn phiếu).
   */
  static buCongNgayQuotaOf(list: any[], employeeId: string, now: Date = new Date()): {
    month: string;
    monthUsed: number;
    monthLimit: number;
    monthRemaining: number;
    weekStart: string;
    weekEnd: string;
    weekUsed: number;
    weekLimit: number;
    weekRemaining: number;
    weeksElapsed: number;
    availableNow: number;
  } {
    const today = AttendanceService.vnDateStr(now);
    const month = today.slice(0, 7);
    const week = AttendanceService.weekBoundsOf(today);
    // Số "tuần lịch (Thứ Hai–CN) đã bắt đầu" trong tháng. Tuần chứa ngày 1 là
    // tuần 1; mỗi lần sang một Thứ Hai mới trong tháng thì +1. Đếm theo tuần
    // lịch (không phải khối 7 ngày từ ngày 1) để đầu tháng rơi giữa tuần không
    // bị chặn oan và khớp với cách xác định "tuần này" khi chặn phiếu.
    const firstDay = `${month}-01`;
    const weeksElapsed = (() => {
      const curMonday = Date.parse(`${AttendanceService.mondayOf(today)}T00:00:00Z`);
      const firstMonday = Date.parse(`${AttendanceService.mondayOf(firstDay)}T00:00:00Z`);
      if (!Number.isFinite(curMonday) || !Number.isFinite(firstMonday)) return 1;
      return Math.max(1, Math.floor((curMonday - firstMonday) / (7 * 86_400_000)) + 1);
    })();
    let monthUsed = 0;
    let weekUsed = 0;
    for (const a of list || []) {
      if (String((a as any)?.employee_id || '') !== String(employeeId || '')) continue;
      if (AttendanceService.adjustmentKindOf((a as any)?.reason) !== 'BU_CONG_NGAY') continue;
      const st = String((a as any)?.status || '').toUpperCase();
      if (st !== 'PENDING' && st !== 'APPROVED') continue;
      const usedDay = AttendanceService.adjustmentUsedDate(a);
      if (usedDay.slice(0, 7) === month) monthUsed += 1;
      if (usedDay >= week.start && usedDay <= week.end) weekUsed += 1;
    }
    const monthLimit = Math.min(
      AttendanceService.BU_CONG_NGAY_MONTH_LIMIT,
      Math.max(1, weeksElapsed),
    );
    const monthRemaining = Math.max(0, AttendanceService.BU_CONG_NGAY_MONTH_LIMIT - monthUsed);
    // Ràng buộc REALTIME: tuần này đã dùng 1 phiếu thì KHÔNG được dùng tiếp, dù
    // tháng còn phiếu cộng dồn (tuần sau mới mở lại). Tuần chưa dùng thì số phiếu
    // dùng được = số phiếu còn lại của tháng (đã cộng dồn các tuần trước).
    const availableNow = weekUsed >= 1 ? 0 : Math.max(0, monthLimit - monthUsed);
    return {
      month,
      monthUsed,
      monthLimit,
      monthRemaining,
      weekStart: week.start,
      weekEnd: week.end,
      weekUsed,
      weekLimit: 1,
      weekRemaining: weekUsed >= 1 ? 0 : 1,
      weeksElapsed,
      availableNow,
    };
  }

  /** Giờ VN hiện tại (0–23) để chốt khung giờ tạo/duyệt phiếu. */
  static vnHourNow(d = new Date()): number {
    return new Date(d.getTime() + 7 * 3_600_000).getUTCHours();
  }

  /** Điểm bù công của NV: tích lũy - đã dùng = khả dụng (thiếu -> 0). */
  static adjustPointsOf(emp: any): { earned: number; spent: number; balance: number } {
    const earned = Math.max(0, Math.floor(Number((emp as any)?.adjust_points_earned) || 0));
    const spent = Math.max(0, Math.floor(Number((emp as any)?.adjust_points_spent) || 0));
    return { earned, spent, balance: Math.max(0, earned - spent) };
  }

  /** Cộng/trừ điểm (1 lần retry khi đụng version) — dùng cho tích, trừ, hoàn điểm. */
  private async addAdjustPoints(employeeId: string, dEarned: number, dSpent: number): Promise<void> {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const emp: any = await this.repo.getEmployeeById(employeeId).catch(() => null);
        if (!emp) return;
        const cur = AttendanceService.adjustPointsOf(emp);
        const patch: any = {};
        if (dEarned) patch.adjust_points_earned = Math.max(0, cur.earned + Math.floor(dEarned));
        if (dSpent) patch.adjust_points_spent = Math.max(0, cur.spent + Math.floor(dSpent));
        if (Object.keys(patch).length === 0) return;
        await this.repo.updateEmployee(employeeId, patch, (emp as any).version);
        return;
      } catch (e: any) {
        if (String((e as any)?.message || '').includes('VERSION_CONFLICT') && attempt === 0) continue;
        throw e;
      }
    }
  }

  /** +2 điểm khi 1 ca PUBLISHED vừa đủ cặp check-in + check-out (chỉ tính ca thật,
   *  tự điểm danh ngoài lịch không tích điểm để chống farm). Gọi đúng lúc ca
   *  chuyển từ thiếu sang đủ (mỗi ca 1 lần). */
  private async creditCompletionPoints(employeeId: string, assignmentId: string): Promise<void> {
    try {
      const sh: any = await this.repo.getShiftById(assignmentId).catch(() => null);
      if (!sh || String((sh as any).status || '') !== 'PUBLISHED') return;
      await this.addAdjustPoints(employeeId, AttendanceService.POINTS_PER_COMPLETE_SHIFT, 0);
    } catch { /* thiếu điểm lẻ tẻ thì vòng sau bù, không chặn luồng chính */ }
  }

  /** Hoàn ĐÚNG số điểm đã trừ khi phiếu BU_CONG_NGAY bị từ chối/hết hạn.
   *  Phiếu miễn phí (NV thử việc, points_charged = 0) -> không hoàn gì. */
  private async refundTicketPoints(adj: any): Promise<void> {
    try {
      if (AttendanceService.adjustmentKindOf((adj as any)?.reason) !== 'BU_CONG_NGAY') return;
      const empId = String((adj as any)?.employee_id || '');
      if (!empId) return;
      const charged = AttendanceService.adjustmentPointsCharged(adj);
      if (charged <= 0) return;
      await this.addAdjustPoints(empId, 0, -charged);
    } catch { /* best-effort */ }
  }

  /**
   * Ràng buộc hiệu lực phiếu bổ sung công (mọi loại):
   *  - PENDING quá `ttlMinutes` (mặc định 72 giờ = 4320 phút, tính từ lúc nhận
   *    phiếu) mà chưa duyệt -> hệ thống TỰ ĐỘNG HỦY (REJECTED + ghi chú, NV và
   *    HR/Giám đốc đều thấy), hoàn 5 điểm nếu là phiếu Bù công cả ngày.
   *  - Phiếu đã tự hủy quá 7 ngày nữa -> TỰ ĐỘNG XÓA KHỎI HỆ THỐNG
   *    (bộ nhớ + Sheet), không để lại xác.
   * Idempotent (kiểm tra lại trạng thái trong queue trước khi chạm).
   */
  static readonly AUTO_REJECT_NOTE = 'Tự động hủy (quá 72 giờ chưa duyệt)';
  async expireStaleAdjustments(now: Date = new Date(), ttlMinutes = AttendanceService.ADJUSTMENT_TTL_MINUTES): Promise<{
    checked: number;
    expired: string[];
    rejected: { adjustmentId: string; employeeId: string }[];
    deleted: string[];
  }> {
    const RETAIN_DAYS = 7;
    const all = await this.repo.listAttendanceAdjustments().catch(() => []);
    const rejected: { adjustmentId: string; employeeId: string }[] = [];
    const deleted: string[] = [];
    let checked = 0;
    for (const a of all || []) {
      const adjId = (a as any).adjustment_id;
      const status = (a as any).status;
      const created = new Date((a as any).created_at).getTime();
      if (!Number.isFinite(created)) continue;
      const ageMin = (now.getTime() - created) / 60000;
      // Pha 1: quá hạn 72 giờ chưa duyệt -> tự hủy (giữ phiếu để 2 bên đối soát).
      // Mọi loại phiếu bù công dùng CHUNG mốc 72 giờ kể từ lúc nhận phiếu; đã bỏ
      // chốt 21:00 (chỉ còn duy nhất hạn 72h).
      if (status === 'PENDING') {
        checked++;
        const isBuCongNgay = AttendanceService.adjustmentKindOf((a as any)?.reason) === 'BU_CONG_NGAY';
        if (ageMin <= ttlMinutes) continue;
        const charged = AttendanceService.adjustmentPointsCharged(a);
        const note = isBuCongNgay
          ? (charged > 0
            ? `Tự động hủy sau 72 giờ chưa được duyệt (đã hoàn ${charged} điểm)`
            : 'Tự động hủy sau 72 giờ chưa được duyệt (miễn phí điểm — NV thử việc)')
          : AttendanceService.AUTO_REJECT_NOTE;
        try {
          await singleWriterQueue.enqueue({
            entityType: 'DIEU_CHINH_CONG',
            entityId: adjId,
            actorId: 'SYSTEM',
            execute: async () => {
              const fresh = (await this.repo.listAttendanceAdjustments().catch(() => [])).find(
                (x: any) => x.adjustment_id === adjId
              );
              if (!fresh || (fresh as any).status !== 'PENDING') return fresh;
              await this.repo.updateAttendanceAdjustment(adjId, 'REJECTED', 'SYSTEM', undefined, note);
              await this.refundTicketPoints(fresh).catch(() => null);
              return { rejected: adjId } as any;
            },
          });
          rejected.push({ adjustmentId: adjId, employeeId: (a as any).employee_id });
          if (this.io) {
            this.io.to(`user:${(a as any).employee_id}`).emit('adjustment.updated', {
              adjustmentId: adjId,
              status: 'REJECTED',
            });
          }
        } catch { /* phiếu khác xử tiếp */ }
        continue;
      }
      // Pha 2: phiếu đã tự hủy/từ chối quá 7 ngày -> xóa cứng khỏi hệ thống.
      if (
        status === 'REJECTED' &&
        /^Tự động (hủy|từ chối)/.test(String((a as any).review_note || '')) &&
        ageMin > RETAIN_DAYS * 1440
      ) {
        checked++;
        try {
          await singleWriterQueue.enqueue({
            entityType: 'DIEU_CHINH_CONG',
            entityId: adjId,
            actorId: 'SYSTEM',
            execute: async () => {
              const fresh = (await this.repo.listAttendanceAdjustments().catch(() => [])).find(
                (x: any) => x.adjustment_id === adjId
              );
              if (!fresh || (fresh as any).status !== 'REJECTED') return fresh;
              await this.repo.deleteAttendanceAdjustment(adjId);
              return { deleted: adjId } as any;
            },
          });
          deleted.push(adjId);
        } catch { /* phiếu khác xử tiếp */ }
      }
    }
    if (this.io && (rejected.length > 0 || deleted.length > 0)) {
      try {
        this.io.emit('data:updated', {
          entity: 'adjustments',
          data: {
            action: 'auto-expired',
            rejected: rejected.map(r => r.adjustmentId),
            deleted,
          },
          timestamp: new Date().toISOString(),
        });
      } catch { /* non-fatal */ }
    }
    return { checked, expired: rejected.map(r => r.adjustmentId), rejected, deleted };
  }

  /**
   * Xóa cứng phiếu khỏi hệ thống (bộ nhớ + Sheet qua full-sync):
   * - NV chỉ được hủy phiếu PENDING của chính mình.
   * - HR/QL được xóa phiếu PENDING/REJECTED/CANCELLED.
   * - APPROVED khóa cứng (đã dựng công + lương, xóa sẽ mồ côi dữ liệu).
   */
  async deleteAdjustment(adjId: string, actorId: string, isManager: boolean): Promise<any> {
    return singleWriterQueue.enqueue({
      entityType: 'DIEU_CHINH_CONG',
      entityId: adjId,
      actorId,
      execute: async () => {
        const all = await this.repo.listAttendanceAdjustments().catch(() => []);
        const adj: any = (all || []).find((x: any) => x.adjustment_id === adjId);
        if (!adj) throw new Error('ADJUSTMENT_NOT_FOUND: Phiếu không tồn tại.');
        if (adj.status === 'APPROVED') {
          throw new Error('ADJUSTMENT_APPROVED_LOCKED: Phiếu đã duyệt và dựng công — không được xóa.');
        }
        if (!isManager && (adj.employee_id !== actorId || adj.status !== 'PENDING')) {
          throw new Error('ADJUSTMENT_NOT_OWNER: Chỉ được hủy phiếu đang chờ của chính mình.');
        }
        const ok = await this.repo.deleteAttendanceAdjustment(adjId);
        if (!ok) throw new Error('ADJUSTMENT_NOT_FOUND: Phiếu không tồn tại.');
        if (this.io) {
          try {
            this.io.emit('data:updated', { entity: 'adjustments', data: { action: 'deleted', adjId }, timestamp: new Date().toISOString() });
          } catch { /* non-fatal */ }
        }
        return { deleted: adjId };
      },
    });
  }

  /**
   * HR sửa phiếu APPROVED bị gắn nhầm ca/ngày (lỗi app NV cũ): gỡ lượt dựng nhầm
   * trên ca sai + dựng lại đúng ngày phiếu. Chỉ chạy cho phiếu đã duyệt.
   */
  async repairAdjustment(adjId: string, actorId: string) {
    return singleWriterQueue.enqueue({
      entityType: 'DIEU_CHINH_CONG',
      entityId: adjId,
      actorId,
      execute: async () => {
        const all = await this.repo.listAttendanceAdjustments().catch(() => []);
        const adj: any = (all || []).find((x: any) => x.adjustment_id === adjId);
        if (!adj) throw new Error('ADJUSTMENT_NOT_FOUND: Phiếu không tồn tại.');
        if (adj.status !== 'APPROVED') throw new Error('ADJUSTMENT_NOT_APPROVED: Chỉ sửa được phiếu đã duyệt!');
        const shift = await this.resolveAdjustmentShift(adj.employee_id, adj.assignment_id, adj.reason).catch(() => null);
        if (!shift) throw new Error('ADJUSTMENT_NO_SHIFT: Không tìm thấy ca đúng ngày phiếu!');
        const fixed: string[] = await this.backfillFromAdjustment(adj).catch(() => []);
        // Nút "áp lại" cũng phải gỡ vi phạm/phạt như lúc duyệt — trước đây chỉ
        // dựng chân thiếu nên HR bấm áp lại mà ca vẫn còn trễ/phạt.
        const viol = await this.clearApprovedAdjustmentViolations(adj)
          .catch(() => ({ cleared: 0, archivedCleared: 0 }));
        if (this.io && (fixed.length > 0 || viol.cleared + viol.archivedCleared > 0)) {
          this.io.emit('data:updated', { entity: 'attendance', data: { action: 'adjustment-repair', adjId }, timestamp: new Date().toISOString() });
        }
        return { adjustmentId: adjId, date: (shift as any).date, fixed, cleared: viol.cleared, archivedCleared: viol.archivedCleared };
      },
    });
  }

  async reviewAdjustment(
    adjId: string,
    status: 'APPROVED' | 'REJECTED',
    approverId: string,
    minutesApproved?: number,
    note?: string,
    approverRole?: string
  ) {
    return singleWriterQueue.enqueue({
      entityType: 'DIEU_CHINH_CONG',
      entityId: adjId,
      actorId: approverId,
      execute: async () => {
        // HR bấm trùng (danh sách cũ, 2 người cùng duyệt, retry mạng): chỉ phiếu
        // đang PENDING mới được xử lý — đã duyệt/từ chối/xóa thì báo rõ để tải lại.
        const all = await this.repo.listAttendanceAdjustments().catch(() => []);
        const fresh = (all || []).find((x: any) => x.adjustment_id === adjId);
        if (!fresh) {
          throw new Error('ADJUSTMENT_NOT_FOUND: Phiếu không tồn tại (có thể đã bị xóa). Tải lại danh sách!');
        }
        if ((fresh as any).status !== 'PENDING') {
          const label = (fresh as any).status === 'APPROVED' ? 'đã duyệt'
            : (fresh as any).status === 'REJECTED' ? 'đã từ chối' : (fresh as any).status;
          throw new Error(`ADJUSTMENT_NOT_PENDING: Phiếu này ${label} rồi, không xử lý lại! Tải lại danh sách.`);
        }
        // Hiệu lực 72 giờ: tick nền chạy mỗi phút nhưng vẫn có thể bấm duyệt đúng
        // lúc phiếu vừa hết hạn — chặn cứng tại đây: quá 72 giờ thì tự hủy phiếu
        // và báo hết hiệu lực (NV gửi lại phiếu mới trong quota tuần).
        const kind = AttendanceService.adjustmentKindOf((fresh as any)?.reason);
        const isBuCongNgay = kind === 'BU_CONG_NGAY';
        // Phiếu "Bù công cả ngày" do GIÁM ĐỐC/HR (hoặc ADMIN) duyệt — HR được
        // duyệt luôn khi Giám đốc bận, không phải chờ chuyển cấp. Kế toán (FINANCE)
        // cũng được duyệt khi xử lý qua nhóm Nội bộ/Telegram.
        if (isBuCongNgay && status === 'APPROVED'
          && !['DIRECTOR', 'ADMIN', 'HR', 'FINANCE'].includes(String(approverRole || '').toUpperCase())) {
          throw new Error('APPROVER_FORBIDDEN: Phiếu bù công cả ngày do Giám đốc/HR/Kế toán duyệt, không phải cấp này!');
        }
        const createdMs = new Date((fresh as any).created_at).getTime();
        if (Number.isFinite(createdMs)) {
          const ageMin = (Date.now() - createdMs) / 60000;
          if (ageMin > AttendanceService.ADJUSTMENT_TTL_MINUTES) {
            const charged = AttendanceService.adjustmentPointsCharged(fresh);
            const expireNote = isBuCongNgay
              ? (charged > 0
                ? `Tự động hủy sau 72 giờ chưa được duyệt (đã hoàn ${charged} điểm)`
                : 'Tự động hủy sau 72 giờ chưa được duyệt (miễn phí điểm — NV thử việc)')
              : AttendanceService.AUTO_REJECT_NOTE;
            const rejected = await this.repo.updateAttendanceAdjustment(adjId, 'REJECTED', 'SYSTEM', undefined, expireNote).catch(() => null);
            await this.refundTicketPoints(rejected || fresh).catch(() => null);
            if (this.io) {
              try {
                this.io.to(`user:${(fresh as any).employee_id}`).emit('adjustment.updated', { adjustmentId: adjId, status: 'REJECTED' });
              } catch { /* non-fatal */ }
            }
            throw new Error(isBuCongNgay
              ? `ADJUSTMENT_EXPIRED: Phiếu bù công cả ngày đã quá hạn 72 giờ và tự động hủy${charged > 0 ? ` (đã hoàn ${charged} điểm)` : ' (miễn phí điểm — NV thử việc)'}! NV gửi lại phiếu mới.`
              : 'ADJUSTMENT_EXPIRED: Phiếu đã quá hạn 72 giờ và tự động hủy! NV gửi lại phiếu mới.');
          }
        }
        const updated = await this.repo.updateAttendanceAdjustment(adjId, status, approverId, minutesApproved, note);
        // Từ chối phiếu BU_CONG_NGAY -> hoàn 5 điểm đã trừ lúc tạo (ca giữ nguyên
        // thiếu chân = không lương).
        if (status === 'REJECTED') {
          await this.refundTicketPoints(updated).catch(() => null);
        }
        // HR DUYỆT -> dựng lại bản ghi chấm công còn thiếu để lịch + realtime + lương
        // ghi nhận ca có đi làm (đồng bộ Sheets như mọi sự kiện). Từ chối -> giữ nguyên
        // vi phạm/phạt (ngược lại).
        let backfilled: string[] = [];
        let violationCleared = 0;
        if (status === 'APPROVED') {
          backfilled = await this.backfillFromAdjustment(updated).catch(() => []);
          // Duyệt = xóa vi phạm: gỡ cờ trễ + phạt trên mọi lượt IN/OUT của ca ĐÚNG
          // NGÀY phiếu (kể cả lượt còn gắn assignment cũ đã hủy/đổi lịch) để NV
          // không bị tính vi phạm (lưới realtime + kỳ lương đều đọc từ đây).
          const viol = await this.clearApprovedAdjustmentViolations(updated)
            .catch(() => ({ cleared: 0, archivedCleared: 0 }));
          violationCleared += viol.cleared + viol.archivedCleared;
        }
        if (this.io && (backfilled.length > 0 || violationCleared > 0)) {
          this.io.emit('data:updated', { entity: 'attendance', data: { action: 'adjustment-backfill', adjId }, timestamp: new Date().toISOString() });
        }
        // Báo realtime riêng cho NV để cổng NV cập nhật ngay, không chờ poll 15s.
        if (this.io) {
          try {
            this.io.to(`user:${(updated as any).employee_id}`).emit('adjustment.updated', { adjustmentId: adjId, status });
          } catch { /* non-fatal */ }
        }
        return { ...updated, _backfilled: backfilled, _violationCleared: violationCleared } as any;
      },
    });
  }

  /**
   * Tự chữa "phiếu bù công đã duyệt mà ca vẫn còn phạt".
   *
   * Trước bản fix này, sau khi HR duyệt, bản ghi Sheet cũ (Trễ=YES, Phạt=100%)
   * có thể được pull đè ngược lên bộ nhớ trước khi bản sửa kịp lên Sheet, khiến
   * cờ trễ/phạt "sống lại" vĩnh viễn. Hàm này quét các phiếu ĐÃ DUYỆT gần đây rồi
   * gỡ lại cờ trễ/phạt trên đúng ca (live + kho lưu trữ tuần cũ) và đẩy Sheet —
   * idempotent, chỉ chạy 1 lần sau khi server đã pull xong dữ liệu.
   */
  async repairApprovedAdjustmentFines(opts?: { days?: number }): Promise<{ checked: number; cleared: number; archivedCleared: number }> {
    const days = Math.max(1, Math.min(180, Number(opts?.days) || 45));
    const since = Date.now() - days * 86_400_000;
    const all = await this.repo.listAttendanceAdjustments().catch(() => [] as any[]);
    const approved = (all || []).filter((a: any) => {
      if (String(a?.status || '').toUpperCase() !== 'APPROVED') return false;
      if (!AttendanceService.adjustmentKindOf(a?.reason)) return false;
      const idMs = Number(String(a?.adjustment_id || '').match(/^ADJ_(\d{10,13})/)?.[1] || 0);
      const t = idMs || Date.parse(String(a?.created_at || '')) || Date.now();
      return t >= since;
    });
    if (approved.length === 0) return { checked: 0, cleared: 0, archivedCleared: 0 };

    // Gộp theo nhân viên: mỗi NV chỉ đọc danh sách sự kiện 1 lần.
    const byEmp = new Map<string, any[]>();
    for (const a of approved) {
      const emp = String(a?.employee_id || '');
      if (!emp) continue;
      if (!byEmp.has(emp)) byEmp.set(emp, []);
      byEmp.get(emp)!.push(a);
    }

    let cleared = 0;
    let archivedAbsentCleared = 0;
    const archivedIds = new Set<string>();
    try { (this.repo as any)?.beginBulkAttendanceEvents?.(); } catch { /* adapter không hỗ trợ */ }
    try {
      for (const [emp, adjs] of byEmp) {
        const evts = await this.repo.getAttendanceEvents(emp).catch(() => [] as any[]);
        for (const adj of adjs) {
          const fixedShift = await this.resolveAdjustmentShift(emp, adj.assignment_id, adj.reason).catch(() => null);
          const assign = String((fixedShift as any)?.assignment_id || adj.assignment_id || '');
          if (!assign) continue;
          const day = String((fixedShift as any)?.date || '').slice(0, 10) || AttendanceService.incidentDateOf(adj.reason);
          // Gồm cả lượt mồ côi gắn ca cũ đã hủy/đổi lịch trong cùng ngày.
          const shiftCode = String((fixedShift as any)?.shift_code || '');
          const liveAssigns = await this.adjustmentLiveAssignments(emp, day);
          for (const e of evts || []) {
            if (!this.adjustmentEventRelevant(e, assign, day, liveAssigns, shiftCode)) continue;
            const type = String((e as any)?.type || '').toUpperCase();
            // Vắng tự động của ca đã được duyệt bù công = vi phạm giả -> xóa.
            if (type === 'ABSENT') {
              const gone = await this.repo.deleteAttendanceEvent(String((e as any)?.event_id || '')).catch(() => false);
              if (gone) {
                (e as any)._deleted = true;
                cleared++;
              }
              continue;
            }
            if (type !== 'CHECK_IN' && type !== 'CHECK_OUT') continue;
            const stillFined = (e as any)?.is_late === true
              || (e as any)?.is_early === true
              || Number((e as any)?.minutes_deviation) > 0
              || Number((e as any)?.fine_amount) > 0
              || (!!(e as any)?.fine_tier && String((e as any)?.fine_tier).toUpperCase() !== 'NONE');
            // is_late trống -> payroll/lưới tự suy trễ từ giờ vào ca; đóng dấu
            // false tường minh ngay cả khi chưa có cờ phạt nào được ghi.
            if (!stillFined && (e as any)?.is_late === false) continue;
            const patch: any = { is_late: false, is_early: false, minutes_deviation: 0, fine_tier: 'NONE', fine_amount: 0 };
            const saved = await this.repo.updateAttendanceEvent(String((e as any)?.event_id || ''), patch).catch(() => null);
            if (!saved) continue;
            Object.assign(e as any, patch);
            cleared++;
          }
          // Tuần đã archive: nhặt event_id để gỡ phạt trong kho (ghi 1 lượt sau).
          const syncSvc: any = (this.repo as any)?.syncService;
          if (syncSvc?.getArchivedAttendanceEvents && day) {
            const archived: any[] = await syncSvc.getArchivedAttendanceEvents(day, day, emp).catch(() => []) || [];
            for (const e of archived || []) {
              if (!this.adjustmentEventRelevant(e, assign, day, liveAssigns, shiftCode)) continue;
              const type = String((e as any)?.type || '').toUpperCase();
              if (type === 'ABSENT') {
                if (syncSvc.deleteArchivedAttendanceEvent && (e as any)?.event_id) {
                  const gone = await syncSvc.deleteArchivedAttendanceEvent(String((e as any).event_id)).catch(() => null);
                  if (gone) archivedAbsentCleared++;
                }
                continue;
              }
              if (type !== 'CHECK_IN' && type !== 'CHECK_OUT') continue;
              const id = String((e as any)?.event_id || '');
              if (id) archivedIds.add(id);
            }
          }
        }
      }
    } finally {
      try { await (this.repo as any)?.endBulkAttendanceEvents?.(); } catch { /* best-effort */ }
    }

    let archivedCleared = 0;
    if (archivedIds.size > 0) {
      const syncSvc: any = (this.repo as any)?.syncService;
      archivedCleared = Number(await syncSvc?.clearArchivedEventFines?.([...archivedIds]).catch(() => 0)) || 0;
    }
    // Vắng tự động đã xóa khỏi kho lưu trữ cũng tính là vi phạm đã dọn.
    archivedCleared += archivedAbsentCleared;

    if (cleared > 0 || archivedCleared > 0) {
      console.log(`[attendance] Tự chữa phạt oan sau khi duyệt bù công: live=${cleared}, lưu trữ=${archivedCleared}.`);
      if (this.io) {
        try {
          this.io.emit('data:updated', {
            entity: 'attendance',
            data: { action: 'repair-approved-adjustments', cleared, archivedCleared },
            timestamp: new Date().toISOString(),
          });
        } catch { /* non-fatal */ }
      }
    }
    return { checked: approved.length, cleared, archivedCleared };
  }

  /**
   * Dựng sự kiện CHECK_IN/CHECK_OUT còn thiếu theo loại phiếu:
   * [QUEN_CHECKIN] thiếu IN, [QUEN_CHECKOUT] thiếu OUT, [LOI_GPS_CAMERA] thiếu cả hai.
   * Giờ lấy từ ca phân công ĐÚNG NGÀY phiếu (tự sửa phiếu cũ gắn nhầm ca ngày khác:
   * gỡ event dựng nhầm trước khi dựng lại). GPS đánh dấu bổ sung tay.
   * Idempotent theo request_id.
   */
  private async backfillFromAdjustment(adj: AttendanceAdjustment): Promise<string[]> {
    const done: string[] = [];
    // Chốt lại ca đúng ngày (phiếu cũ có thể gắn nhầm assignment ngày khác).
    const shift = await this.resolveAdjustmentShift(adj.employee_id, adj.assignment_id, (adj as any).reason).catch(() => null);
    if (!shift) return done;
    const correctAssign = (shift as any).assignment_id;
    // Gỡ các lượt dựng nhầm từ phiếu này trên ca SAI ngày (request_id ADJ_*_<adjId>).
    try {
      const allEvts = await this.repo.getAttendanceEvents(adj.employee_id).catch(() => []);
      for (const e of allEvts || []) {
        const rid = String((e as any).request_id || '');
        if (!rid.startsWith('ADJ_') || !rid.endsWith(`_${adj.adjustment_id}`)) continue;
        if (String((e as any).assignment_id || '') === String(correctAssign)) continue;
        try {
          if (await this.repo.deleteAttendanceEvent((e as any).event_id)) done.push(`removed:${(e as any).type}`);
        } catch { /* tiếp */ }
      }
    } catch { /* best-effort */ }
    const reason = String((adj as any).reason || '');
    const needIn = /QUEN_CHECKIN|LOI_GPS|BU_CONG_NGAY/i.test(reason);
    const needOut = /QUEN_CHECKOUT|LOI_GPS|BU_CONG_NGAY/i.test(reason);
    // Mặc định (không rõ loại): bù phía còn thiếu.
    const events = await this.repo.getAttendanceEvents(adj.employee_id, (shift as any).date).catch(() => []);
    const mine = (events || []).filter((e: any) => e.assignment_id === correctAssign);
    const hasIn = mine.some((e: any) => e.type === 'CHECK_IN');
    const hasOut = mine.some((e: any) => e.type === 'CHECK_OUT');
    const nowIso = new Date().toISOString();
    const mk = async (type: 'CHECK_IN' | 'CHECK_OUT', clientTime: string) => {
      const requestId = `ADJ_${type}_${adj.adjustment_id}`;
      const dup = await this.repo.findAttendanceEventByRequestId(requestId).catch(() => null);
      if (dup) return;
      await this.repo.recordAttendanceEvent({
        event_id: `EVT_ADJ_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
        request_id: requestId,
        assignment_id: correctAssign,
        employee_id: adj.employee_id,
        branch_id: (shift as any).branch_id,
        type,
        client_time: clientTime,
        server_received_at: nowIso,
        gps_latitude: 0,
        gps_longitude: 0,
        gps_accuracy: 0,
        distance_meters: 0,
        gps_status: 'UNAVAILABLE',
        drive_object_id: '',
        drive_path: '',
        is_early: false,
        is_late: false,
        minutes_deviation: 0,
      } as any);
      done.push(type);
    };
    if ((needIn || (!needIn && !needOut && !hasIn)) && !hasIn) {
      await mk('CHECK_IN', (shift as any).start_at);
    }
    if ((needOut || (!needIn && !needOut && !hasOut)) && !hasOut) {
      await mk('CHECK_OUT', (shift as any).end_at);
    }
    // Vừa dựng đủ cặp cho ca từng thiếu -> tích điểm hoàn thành ca cho NV.
    if (done.includes('CHECK_IN') || done.includes('CHECK_OUT')) {
      await this.creditCompletionPoints(adj.employee_id, correctAssign);
    }
    return done;
  }

  /**
   * Đối soát check-in/out theo NV+ngày (HR rà soát "đã bấm mà hiện chưa điểm
   * danh", đối chiếu trước khi chốt lương): với mỗi ca liệt kê phiếu đã gắn
   * cứng, phiếu mồ côi bù vào, phiếu mồ côi không dùng được, và cờ:
   *  - UNPUBLISHED_WITH_ATTENDANCE: ca DRAFT đã có điểm danh (lương = 0 cho đến
   *    khi HR publish — ca hiện đủ trên lưới nhưng không tính công).
   *  - LINKED_FALLBACK: phiếu mồ côi đã bù vào ca (công hồi phục sau fix).
   *  - ABSENT_WITH_CHECKIN: bản ghi vắng oan (cùng ngày đã có check-in).
   *  - MISSING_IN / MISSING_OUT: ca quá khứ còn thiếu chân (cần phiếu bổ sung).
   * Chỉ đọc, không ghi — công các báo cáo tính live nên tự đúng sau fix khớp.
   */
  async reconcilePeriod(fromDate: string, toDate: string, branchScope = '*'): Promise<{
    fromDate: string;
    toDate: string;
    employees: {
      employee_id: string;
      employee: string;
      branch: string;
      days: {
        date: string;
        shifts: { assignment_id: string; shift_code: string; status: string; inTime: string | null; outTime: string | null; flags: string[]; hours: number }[];
        orphans: { event_id: string; type: string; assignment_id: string; client_time: string; reason: string }[];
      }[];
      totals: { shifts: number; full: number; missing: number; unpublished: number; orphans: number; wrongfulAbsent: number; recoverableHours: number };
    }[];
    totals: { employees: number; shifts: number; full: number; missing: number; unpublished: number; orphans: number; wrongfulAbsent: number; recoverableHours: number };
  }> {
    const vnDay = (iso?: string): string => {
      const t = new Date(iso || '').getTime();
      if (!Number.isFinite(t)) return '';
      return new Date(t + 7 * 3_600_000).toISOString().slice(0, 10);
    };
    const f = String(fromDate || '').slice(0, 10);
    const t = String(toDate || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f) || !/^\d{4}-\d{2}-\d{2}$/.test(t) || f > t) {
      throw new Error('RECONCILE_BAD_RANGE: fromDate/toDate phải dạng YYYY-MM-DD và fromDate <= toDate!');
    }
    const days: string[] = [];
    for (let d = new Date(`${f}T00:00:00Z`); d.toISOString().slice(0, 10) <= t && days.length < 62; d.setUTCDate(d.getUTCDate() + 1)) {
      days.push(d.toISOString().slice(0, 10));
    }
    const todayVn = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
    const canon = (b?: string): string => {
      const x = String(b || '').trim().toUpperCase();
      if (x === 'CN1' || x === 'CN130') return 'CN130';
      if (x === 'CN2' || x === 'CN261') return 'CN261';
      if (x === 'CN3' || x === 'CN120') return 'CN120';
      if (x === 'CN4' || x === 'CN111') return 'CN111';
      return x;
    };
    const [employees, allShifts, allEvents] = await Promise.all([
      this.repo.listEmployees().catch(() => []),
      this.repo.getShiftsForWeek('*', f).catch(() => []),
      this.repo.getAttendanceEvents().catch(() => []),
    ]);
    let archived: any[] = [];
    try {
      archived = await (this.repo as any)?.syncService?.getArchivedAttendanceEvents?.(f, t) || [];
    } catch { archived = []; }
    const seenArch = new Set<string>();
    const archByEmpDay = new Map<string, any[]>();
    for (const e of archived || []) {
      const id = String((e as any)?.event_id || '');
      if (id) {
        if (seenArch.has(id)) continue;
        seenArch.add(id);
      }
      const day = vnDay((e as any)?.client_time);
      if (!day) continue;
      const k = `${String((e as any)?.employee_id || '')}|${day}`;
      if (!archByEmpDay.has(k)) archByEmpDay.set(k, []);
      (archByEmpDay.get(k) as any[]).push({ ...(e as any), _source: 'ARCHIVE' });
    }
    const emps = (employees || []).filter(
      (e: any) =>
        (e as any)?.employment_status !== 'TERMINATED' &&
        (!branchScope || branchScope === '*' || canon((e as any)?.default_branch_id || (e as any)?.branch_id) === canon(branchScope))
    );
    const out: any[] = [];
    for (const emp of emps as any[]) {
      const empId = String((emp as any)?.employee_id || '');
      const empDays: any[] = [];
      const totals = { shifts: 0, full: 0, missing: 0, unpublished: 0, orphans: 0, wrongfulAbsent: 0, recoverableHours: 0 };
      for (const date of days) {
        const dayShifts = (allShifts || []).filter(
          (s: any) => String((s as any)?.employee_id || '') === empId && String((s as any)?.date || '').slice(0, 10) === date
        );
        let dayEvents: any[] = (allEvents || [])
          .filter((e: any) => String((e as any)?.employee_id || '') === empId && vnDay((e as any)?.client_time) === date)
          .map((e: any) => ({ ...(e as any), _source: 'LIVE' }));
        for (const e of archByEmpDay.get(`${empId}|${date}`) || []) {
          if (!dayEvents.some((x: any) => String(x?.event_id || '') === String((e as any)?.event_id || ''))) dayEvents.push(e);
        }
        if (dayShifts.length === 0 && dayEvents.length === 0) continue;
        const linked = linkDayEvents(dayShifts, dayEvents);
        const usedIds = new Set<string>();
        for (const [, slot] of linked) {
          for (const leg of ['CHECK_IN', 'CHECK_OUT', 'ABSENT']) {
            const ev = (slot as any)?.[leg];
            if (ev?.event_id) usedIds.add(String(ev.event_id));
          }
        }
        const liveIds = new Set(
          dayShifts.filter((s: any) => (s as any)?.status !== 'CANCELLED').map((s: any) => String((s as any)?.assignment_id || ''))
        );
        const shiftRows: any[] = [];
        for (const s of dayShifts) {
          const st = String((s as any)?.status || '');
          if (st === 'CANCELLED') continue;
          const m = linked.get(String((s as any)?.assignment_id || '')) || ({} as any);
          const inEvt = (m as any).CHECK_IN;
          const outEvt = (m as any).CHECK_OUT;
          const h = shiftHoursOf(String((s as any)?.shift_code || ''), (emp as any)?.group);
          const flags: string[] = [];
          // Chân nào bù từ pool mồ côi (không gắn cứng assignment ca này)?
          const strictIn = dayEvents.find(
            (e: any) => String((e as any)?.type || '') === 'CHECK_IN' && String((e as any)?.assignment_id || '') === String((s as any)?.assignment_id || '')
          );
          const strictOut = dayEvents.find(
            (e: any) => String((e as any)?.type || '') === 'CHECK_OUT' && String((e as any)?.assignment_id || '') === String((s as any)?.assignment_id || '')
          );
          if ((inEvt || outEvt) && (!strictIn || !strictOut)) flags.push('LINKED_FALLBACK');
          if (st === 'DRAFT' && (inEvt || outEvt)) {
            flags.push('UNPUBLISHED_WITH_ATTENDANCE');
            totals.unpublished++;
            totals.recoverableHours = Math.round((totals.recoverableHours + (inEvt && outEvt ? h : 0)) * 10) / 10;
          } else if (st === 'PUBLISHED') {
            if (inEvt && outEvt) {
              totals.full++;
              if (flags.includes('LINKED_FALLBACK')) {
                totals.recoverableHours = Math.round((totals.recoverableHours + h) * 10) / 10;
              }
            } else if (date < todayVn) {
              if (!inEvt) flags.push('MISSING_IN');
              else flags.push('MISSING_OUT');
              totals.missing++;
            }
          }
          const absStrict = dayEvents.find(
            (e: any) => String((e as any)?.type || '') === 'ABSENT' && String((e as any)?.assignment_id || '') === String((s as any)?.assignment_id || '')
          );
          if (absStrict && dayEvents.some((e: any) => String((e as any)?.type || '') === 'CHECK_IN')) {
            flags.push('ABSENT_WITH_CHECKIN');
            totals.wrongfulAbsent++;
          }
          totals.shifts++;
          shiftRows.push({
            assignment_id: String((s as any)?.assignment_id || ''),
            shift_code: String((s as any)?.shift_code || ''),
            status: st,
            inTime: inEvt ? String((inEvt as any)?.client_time || '') : null,
            outTime: outEvt ? String((outEvt as any)?.client_time || '') : null,
            flags,
            hours: inEvt && outEvt ? h : 0,
          });
        }
        const orphans = (dayEvents || [])
          .filter((e: any) => {
            const tp = String((e as any)?.type || '');
            if (tp !== 'CHECK_IN' && tp !== 'CHECK_OUT') return false;
            if ((e as any)?.event_id && usedIds.has(String((e as any).event_id))) return false;
            return true;
          })
          .map((e: any) => {
            const aid = String((e as any)?.assignment_id || '');
            return {
              event_id: String((e as any)?.event_id || ''),
              type: String((e as any)?.type || ''),
              assignment_id: aid,
              client_time: String((e as any)?.client_time || ''),
              source: (e as any)?._source || 'LIVE',
              reason: !aid ? 'NO_LINK' : liveIds.has(aid) ? 'LINKED_ELSEWHERE' : 'DEAD_SHIFT',
            };
          });
        totals.orphans += orphans.length;
        if (shiftRows.length === 0 && orphans.length === 0) continue;
        empDays.push({ date, shifts: shiftRows, orphans });
      }
      if (empDays.length === 0) continue;
      out.push({
        employee_id: empId,
        employee: String((emp as any)?.full_name || empId),
        branch: String((emp as any)?.default_branch_id || (emp as any)?.branch_id || ''),
        days: empDays,
        totals,
      });
    }
    const sum = (k: string) => out.reduce((s: number, e: any) => s + Number(e?.totals?.[k] || 0), 0);
    return {
      fromDate: f,
      toDate: t,
      employees: out,
      totals: {
        employees: out.length,
        shifts: sum('shifts'),
        full: sum('full'),
        missing: sum('missing'),
        unpublished: sum('unpublished'),
        orphans: sum('orphans'),
        wrongfulAbsent: sum('wrongfulAbsent'),
        recoverableHours: Math.round(sum('recoverableHours') * 10) / 10,
      },
    };
  }
}
