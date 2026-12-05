import { ALL_SHIFT_TEMPLATES, ShiftCode, resolveShiftTemplate, shiftCodesForGroup } from '@ubm/shared';
import { ISheetsRepository } from '../repositories/sheets.interface.js';
import { singleWriterQueue } from '../repositories/single-writer-queue.js';
import { normSheetDate } from './employees.service.js';
import { weekRangeOf } from './weekly-off.service.js';
import { Server } from 'socket.io';

/**
 * BOT tự xếp lịch khi PUBLISH (sau khi hết hạn đăng ký OFF 2 ngày/tuần).
 *
 * Quy tắc:
 * 1. Cùng chi nhánh + cùng ca cố định: trừ 2 ngày OFF đã đăng ký của mỗi người,
 *    các ngày còn lại 2 người KHÔNG trực cùng ngày (mỗi ngày/ca chỉ 1 người).
 * 2. Cùng chi nhánh + khác ca: độc lập từng ca nên được trùng ngày.
 * 3. Khác chi nhánh: chạy độc lập từng chi nhánh nên được trùng ngày.
 * 4. Chỉ lấp chỗ trống: ngày/ca đã có ca xếp tay (DRAFT/PUBLISHED) thì giữ nguyên.
 * 5. Ưu tiên người ít ngày công tháng (tháng dương lịch chứa ngày xếp) để đảm bảo
 *    mỗi NV đủ 10–12 ngày làm việc/tháng (sàn tối thiểu 10, mục tiêu 12),
 *    rồi đến người ít ca trong tuần (chia 3/4).
 * 5b. SÀN TUẦN: mỗi NV chính thức ít nhất {@link MIN_WEEKLY_SHIFTS} ca/tuần.
 *    Nếu số chỗ ca (7 ngày) ít hơn số NV cùng ca, BOT xếp thêm người thứ 2 vào
 *    cùng ca/ngày (tối đa 2 người/ca/ngày) — không bao giờ đụng ngày OFF.
 * 6. NV THỬ VIỆC độc lập hoàn toàn: ca thử việc (tự đăng ký 5 OFF / tự thêm ca)
 *    KHÔNG chiếm slot của NV chính thức — BOT xếp lịch chính thức như thể các
 *    ca thử việc không tồn tại (không ảnh hưởng lẫn nhau).
 * 7. Chốt tháng: sau khi xếp, NV nào hụt sàn 10 ngày mà tháng sắp hết (hoặc về
 *    lý thuyết không bù kịp) thì BOT báo warning để HR xếp tay bù.
 */
export interface AutoPlanItem {
  employee_id: string;
  employee_name: string;
  branch_id: string;
  shift_code: ShiftCode;
  date: string;
}

export interface AutoPlanWarning {
  date?: string;
  shift_code?: string;
  employee_id?: string;
  message: string;
}

export interface AutoPlanEmpStat {
  employee_id: string;
  employee_name: string;
  shift_code: ShiftCode;
  weekly_days: number;
  monthly_days: number;
  monthly_key: string;
  monthly_days_2?: number;
  monthly_key_2?: string;
  /** Số ngày còn thiếu để chạm sàn 10 ngày/tháng (0 = đã đủ). */
  need_min?: number;
  need_min_2?: number;
}

export interface AutoPlanResult {
  weekMon: string;
  weekSun: string;
  branchId: string;
  items: AutoPlanItem[];
  warnings: AutoPlanWarning[];
  stats: AutoPlanEmpStat[];
}

const ACTIVE_SHIFTS: ShiftCode[] = ['CA_1', 'CA_2', 'CA_3', 'CA_4'];

/**
 * Sàn ngày công tháng: BOT đảm bảo mỗi NV chính thức đủ tối thiểu 10 ngày/tháng.
 * Dưới sàn được ưu tiên bù mạnh nhất khi xếp ca.
 */
export const MIN_MONTHLY_DAYS = 10;
/** Mục tiêu ngày công tháng (đủ 10–12 ngày): dưới 12 vẫn được ưu tiên bù sau khi mọi người qua sàn 10. */
export const TARGET_MONTHLY_DAYS = 12;
/**
 * Sàn ca/tuần: BOT đảm bảo mỗi NV chính thức có ÍT NHẤT 3 ca trong tuần.
 * Khi số chỗ ca ít hơn số NV cùng ca, cho phép xếp thêm người thứ 2 vào cùng
 * ca/ngày (tối đa {@link MAX_STAFF_PER_SHIFT_DAY}) để không ai dưới sàn.
 */
export const MIN_WEEKLY_SHIFTS = 3;
/** Trần số người BOT được xếp vào CÙNG 1 ca trong ngày khi bù sàn tuần. */
export const MAX_STAFF_PER_SHIFT_DAY = 2;

/**
 * Chuẩn hóa mã chi nhánh (Sheets có thể ghi CN1/CN2/CN3/CN4 trong khi
 * hệ thống dùng CN130/CN261/CN120/CN111) để BOT không bỏ sót nhân viên.
 */
export function canonicalBranch(branchId?: string): string {
  const b = String(branchId || '').trim().toUpperCase();
  if (b === 'CN1' || b === 'CN130') return 'CN130';
  if (b === 'CN2' || b === 'CN261') return 'CN261';
  if (b === 'CN3' || b === 'CN120') return 'CN120';
  if (b === 'CN4' || b === 'CN111') return 'CN111';
  return b;
}

const sameBranch = (a?: string, b?: string): boolean => {
  if (!a || !b) return false;
  if (a === '*' || b === '*') return true;
  return canonicalBranch(a) === canonicalBranch(b);
};

function addDays(dateStr: string, n: number): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function monthRangeOf(dateStr: string): { first: string; last: string; key: string } {
  const y = Number(dateStr.slice(0, 4));
  const m = Number(dateStr.slice(5, 7));
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const mm = String(m).padStart(2, '0');
  return { first: `${y}-${mm}-01`, last: `${y}-${mm}-${lastDay}`, key: `${y}-${mm}` };
}

function isValidOff(status: string): boolean {
  return status === 'PENDING' || status === 'APPROVED';
}

export async function buildAutoPlan(
  repo: ISheetsRepository,
  branchId: string,
  weekMonInput: string
): Promise<AutoPlanResult> {
  const wk = weekRangeOf(weekMonInput);
  const weekMon = wk.mon;
  const weekSun = wk.sun;
  const dates: string[] = [];
  for (let i = 0; i < 7; i++) dates.push(addDays(weekMon, i));

  // Lấy toàn bộ rồi lọc bằng sameBranch (chuẩn hóa CN1..CN4 ↔ CN130/261/120/111):
  // adapter lọc strict (===) nên truyền branchId trực tiếp sẽ MẤT nhân viên
  // khi Sheets lưu mã cũ (VD lưu CN4, publish dùng CN111) — BOT im lặng tạo 0 ca.
  const employees = (await repo.listEmployees().catch(() => [])) as any[];
  // NV bị HR khóa tài khoản: BOT không xếp ca mới (Lịch ẩn NV này).
  const lockedIds = new Set<string>();
  try {
    const accs = await repo.listAccounts().catch(() => []);
    for (const a of accs || []) {
      if ((a as any)?.account_status === 'LOCKED' && (a as any)?.employee_id) {
        lockedIds.add(String((a as any).employee_id));
      }
    }
  } catch { /* bỏ qua: mặc định không khóa */ }
  const officials = (Array.isArray(employees) ? employees : []).filter(
    (e: any) =>
      e.employment_status === 'OFFICIAL' &&
      !lockedIds.has(String(e.employee_id)) &&
      (branchId === '*' || sameBranch(e.default_branch_id, branchId))
  );

  const codesOf = (e: any): string[] => shiftCodesForGroup(e?.group) as string[];
  const noShift = officials.filter((e: any) => !e.default_shift_code || !codesOf(e).includes(e.default_shift_code));
  const schedulable = officials.filter((e: any) => e.default_shift_code && codesOf(e).includes(e.default_shift_code));

  // Lấy toàn bộ rồi lọc bằng sameBranch ở dưới (lý do như listEmployees:
  // adapter so sánh strict nên lọc trước sẽ mất phiếu OFF lưu mã CN cũ).
  const leaves = (await repo.listLeaveRequests().catch(() => [])) as any[];
  const offByEmp = new Map<string, Set<string>>();
  const addOff = (empId: string, date: string) => {
    if (!offByEmp.has(empId)) offByEmp.set(empId, new Set());
    offByEmp.get(empId)!.add(date);
  };
  for (const l of leaves || []) {
    if (branchId !== '*' && !sameBranch((l as any).branch_id, branchId)) continue;
    const reqDate = (l as any).requested_date;
    if (!reqDate || reqDate < weekMon || reqDate > weekSun) continue;
    if ((l as any).leave_type === 'HANG_TUAN' && isValidOff((l as any).status)) {
      addOff(String((l as any).employee_id ?? '').trim(), reqDate);
    } else if ((l as any).leave_type === 'DOT_XUAT' && (l as any).status === 'APPROVED') {
      addOff(String((l as any).employee_id ?? '').trim(), reqDate);
    }
  }

  // Ca đã có (tay hoặc BOT lần trước): BOT không đụng vào.
  // NGOẠI LỆ: ca của NV THỬ VIỆC không chiếm slot chính thức (quy tắc 6) —
  // lịch thử việc (7 ngày làm tự xếp) và lịch chính thức độc lập nhau.
  const probationIds = new Set<string>(
    (Array.isArray(employees) ? employees : [])
      .filter((e: any) => e.employment_status === 'PROBATION')
      .map((e: any) => String((e as any).employee_id ?? '').trim())
  );
  // Lấy '*' rồi lọc canonical ở dưới (adapter lọc strict === nên truyền
  // branchId trực tiếp sẽ sót ca lưu mã CN cũ, BOT tưởng trống và xếp đè).
  const existingRaw = (await repo.getShiftsForWeek('*', weekMon).catch(() => [])) as any[];
  const existing = (existingRaw || []).filter((s: any) => branchId === '*' || sameBranch((s as any).branch_id, branchId));
  const occupiedShiftDay = new Set<string>(); // `${canonicalBranch}|${shift}|${date}`
  // `empDay` lấy TẤT CẢ chi nhánh: một NV không được xếp 2 ca cùng ngày dù ca
  // kia thuộc chi nhánh khác (VD NV Sale vừa có ca Văn Phòng vừa được BOT xếp).
  const empDay = new Set<string>(); // `${emp}|${date}`
  const weeklyCount = new Map<string, number>();
  // Khoá theo ID đã trim: hồ sơ/Sheet đôi khi dính khoảng trắng, nếu không chuẩn
  // hoá thì 1 NV có thể lọt thành 2 khoá → BOT xếp 2 ca/ngày.
  const empIdOf = (e: any) => String((e as any)?.employee_id ?? '').trim();
  for (const s of existingRaw || []) {
    if ((s as any).status === 'CANCELLED') continue;
    if (probationIds.has(empIdOf(s))) continue;
    const day = normSheetDate((s as any).date) || String((s as any).date || '').slice(0, 10);
    if (!day || day < weekMon || day > weekSun) continue;
    const k = `${empIdOf(s)}|${day}`;
    if (!empDay.has(k)) {
      empDay.add(k);
      weeklyCount.set(empIdOf(s), (weeklyCount.get(empIdOf(s)) || 0) + 1);
    }
  }
  for (const s of existing || []) {
    if ((s as any).status === 'CANCELLED') continue;
    if (probationIds.has(empIdOf(s))) continue;
    const day = normSheetDate((s as any).date) || String((s as any).date || '').slice(0, 10);
    if (!day || day < weekMon || day > weekSun) continue;
    // Slot chiếm chỗ ĐÁNH THEO NHÁNH (chuẩn hóa mã CN cũ): publish '*' cho toàn
    // công ty không được để ca chi nhánh khác chắn slot ca của chi nhánh này
    // (trước đây key `${shift}|${date}` chéo nhánh → BOT bỏ trống ca oan).
    occupiedShiftDay.add(`${canonicalBranch((s as any).branch_id)}|${(s as any).shift_code}|${day}`);
  }

  // Ngày công tháng (theo tháng dương lịch chứa TỪNG ngày xếp) — BOT ưu tiên bù cho người thiếu.
  // Đếm theo ngày duy nhất (2 ca/ngày chỉ tính 1 ngày công).
  const monthDays = new Map<string, Map<string, Set<string>>>(); // emp -> (yyyy-MM -> dates)
  const bumpMonth = (empId: string, date: string) => {
    const key = date.slice(0, 7);
    if (!monthDays.has(empId)) monthDays.set(empId, new Map());
    const m = monthDays.get(empId)!;
    if (!m.has(key)) m.set(key, new Set());
    m.get(key)!.add(date);
  };
  const monthFirstByKey = new Map<string, string>();
  for (const d of dates) {
    const mr = monthRangeOf(d);
    if (!monthFirstByKey.has(mr.key)) monthFirstByKey.set(mr.key, mr.first);
  }
  for (const mrKey of monthFirstByKey.keys()) {
    const mr = monthRangeOf(`${mrKey}-15`);
    const monthShiftsRaw = (await repo.getShiftsForWeek('*', mr.first).catch(() => [])) as any[];
    for (const s of monthShiftsRaw || []) {
      if ((s as any).status === 'CANCELLED') continue;
      if (branchId !== '*' && !sameBranch((s as any).branch_id, branchId)) continue;
      if ((s as any).date < mr.first || (s as any).date > mr.last) continue;
      bumpMonth(empIdOf(s), (s as any).date);
    }
  }

  const items: AutoPlanItem[] = [];
  const warnings: AutoPlanWarning[] = [];
  // Chống im lặng tạo 0 ca: chi nhánh không có NV chính thức xếp được thì báo rõ.
  if (branchId !== '*' && officials.length === 0) {
    warnings.push({
      message: `Chi nhánh ${branchId} không có nhân viên CHÍNH THỨC nào (kể cả mã CN cũ) — BOT không xếp được ca nào, kiểm tra hồ sơ nhân viên.`,
    });
  } else if (branchId !== '*' && schedulable.length === 0) {
    warnings.push({
      message: `Chi nhánh ${branchId} không có nhân viên nào gán ca cố định (CA_1/CA_2/CA_3, riêng khối Sale có CA_4) — BOT không xếp được ca nào, HR/Store gán ca rồi PUBLISH lại.`,
    });
  }
  for (const e of noShift) {
    warnings.push({
      employee_id: (e as any).employee_id,
      message: `${(e as any).full_name || (e as any).employee_id} chưa gán ca cố định — BOT bỏ qua, HR/Store gán ca rồi PUBLISH lại.`,
    });
  }

  const monthCountOf = (empId: string, date: string): number =>
    monthDays.get(empId)?.get(date.slice(0, 7))?.size || 0;

  // Số ngày còn khả dụng (từ `fromDate` tới cuối tuần, trừ ngày OFF và ngày đã
  // có ca) của 1 NV — dùng để ưu tiên người dễ "kẹt" không kịp đủ sàn tuần.
  const remainingAvail = (empId: string, fromDate: string): number => {
    const off = offByEmp.get(empId);
    let n = 0;
    for (const d of dates) {
      if (d < fromDate) continue;
      if (off?.has(d)) continue;
      if (empDay.has(`${empId}|${d}`)) continue;
      n++;
    }
    return n;
  };

  const planBranches: string[] = branchId === '*'
    ? [...new Set(schedulable.map((e: any) => canonicalBranch((e as any).default_branch_id)))].filter(Boolean)
    : [canonicalBranch(branchId)];
  // NV gán ca cố định nhưng thiếu/không rõ nhánh: BOT không xếp được — báo rõ
  // thay vì im lặng để HR gán nhánh rồi PUBLISH lại.
  const noBranchEmps = schedulable.filter((e: any) => !canonicalBranch((e as any).default_branch_id));
  if (branchId === '*' && noBranchEmps.length > 0) {
    for (const e of noBranchEmps) {
      warnings.push({
        employee_id: (e as any).employee_id,
        message: `${(e as any).full_name || (e as any).employee_id} có ca cố định ${(e as any).default_shift_code} nhưng hồ sơ thiếu/gõ sai mã chi nhánh — BOT bỏ qua, HR gán chi nhánh rồi PUBLISH lại.`,
      });
    }
  }
  for (const planBranch of planBranches) {
  for (const date of dates) {
    for (const shift of ACTIVE_SHIFTS) {
      if (occupiedShiftDay.has(`${planBranch}|${shift}|${date}`)) continue; // đã có ca tay — giữ nguyên
      const pool = schedulable.filter(
        (e: any) =>
          canonicalBranch((e as any).default_branch_id) === planBranch &&
          (branchId === '*' || sameBranch(e.default_branch_id, branchId))
      );
      const candidates = pool.filter(
        (e: any) =>
          e.default_shift_code === shift &&
          !offByEmp.get(empIdOf(e))?.has(date) &&
          !empDay.has(`${empIdOf(e)}|${date}`)
      );
      if (candidates.length === 0) {
        // Chỉ cảnh báo khi ca này có người phụ trách mà hôm đó không ai trực được.
        const hasOwner = pool.some((e: any) => e.default_shift_code === shift);
        if (hasOwner) {
          warnings.push({ date, shift_code: shift, message: `${date} ca ${shift}: không có người trực được (OFF hết hoặc đã có ca khác) — cần HR xếp tay.` });
        }
        continue;
      }
      candidates.sort((a: any, b: any) => {
        const ea = empIdOf(a);
        const eb = empIdOf(b);
        const wa = weeklyCount.get(ea) || 0;
        const wb = weeklyCount.get(eb) || 0;
        const underA = wa < MIN_WEEKLY_SHIFTS;
        const underB = wb < MIN_WEEKLY_SHIFTS;
        // 1) Ưu tiên người CHƯA đủ sàn ca/tuần: chia đều ngày trước. Nếu để
        //    ngày công tháng "kéo" quá mạnh, 1 người nhận gần hết ngày rồi
        //    người kia phải xếp chung ca/ngày (trùng ca không cần thiết).
        if (underA !== underB) return underA ? -1 : 1;
        if (underA && underB) {
          // 2) Người càng "kẹt" (ít ngày còn khả dụng so với số ca còn thiếu)
          //    càng phải xếp trước, kẻo hết ngày mà chưa đủ 3 ca.
          const slackA = remainingAvail(ea, date) - (MIN_WEEKLY_SHIFTS - wa);
          const slackB = remainingAvail(eb, date) - (MIN_WEEKLY_SHIFTS - wb);
          if (slackA !== slackB) return slackA - slackB;
          if (wa !== wb) return wa - wb;
        } else {
          // 3) Cả hai đã đủ sàn tuần → ưu tiên bù ngày công tháng (sàn 10, mục
          //    tiêu 12 ngày/tháng), rồi chia đều trong tuần (3/4).
          const dm = monthCountOf(ea, date) - monthCountOf(eb, date);
          if (dm !== 0) return dm;
          if (wa !== wb) return wa - wb;
        }
        return ea.localeCompare(eb);
      });
      const pick = candidates[0];
      items.push({
        employee_id: pick.employee_id,
        employee_name: pick.full_name || pick.employee_id,
        branch_id: canonicalBranch(pick.default_branch_id) || branchId,
        shift_code: shift,
        date,
      });
      empDay.add(`${empIdOf(pick)}|${date}`);
      weeklyCount.set(empIdOf(pick), (weeklyCount.get(empIdOf(pick)) || 0) + 1);
      bumpMonth(empIdOf(pick), date);
      occupiedShiftDay.add(`${planBranch}|${shift}|${date}`);
    }
  }
  }

  // --- SÀN TUẦN (quy tắc 5b): mỗi NV chính thức ÍT NHẤT MIN_WEEKLY_SHIFTS ca ---
  // BOT lấp 1 người/ca/ngày nên khi cùng ca đông người, có NV chỉ được 1–2 ca.
  // Bù bằng cách xếp thêm người thứ 2 vào ca/ngày còn trống (tối đa
  // MAX_STAFF_PER_SHIFT_DAY người/ca/ngày), tuyệt đối không đụng ngày OFF.
  const staffPerShiftDay = new Map<string, number>();
  const bumpStaff = (branch: string, shift: string, date: string) => {
    const k = `${branch}|${shift}|${date}`;
    staffPerShiftDay.set(k, (staffPerShiftDay.get(k) || 0) + 1);
  };
  for (const s of existing || []) {
    if (String((s as any).status || '').toUpperCase() === 'CANCELLED') continue;
    if (probationIds.has(String((s as any).employee_id))) continue;
    const d = String((s as any).date || '').slice(0, 10);
    if (!d || d < weekMon || d > weekSun) continue;
    bumpStaff(canonicalBranch((s as any).branch_id), String((s as any).shift_code || '').toUpperCase(), d);
  }
  for (const it of items) {
    bumpStaff(canonicalBranch(it.branch_id), it.shift_code, it.date);
  }

  const inScope = (e: any) => branchId === '*' || sameBranch(e.default_branch_id, branchId);
  const shortList = schedulable
    .filter(inScope)
    .filter((e: any) => (weeklyCount.get(empIdOf(e)) || 0) < MIN_WEEKLY_SHIFTS)
    .sort(
      (a: any, b: any) =>
        (weeklyCount.get(empIdOf(a)) || 0) - (weeklyCount.get(empIdOf(b)) || 0) ||
        empIdOf(a).localeCompare(empIdOf(b))
    );

  for (const e of shortList) {
    const empId = empIdOf(e);
    const empBranch = canonicalBranch((e as any).default_branch_id);
    const shift = String((e as any).default_shift_code || '').toUpperCase() as ShiftCode;
    if (!empBranch || !shift) continue;
    let need = MIN_WEEKLY_SHIFTS - (weeklyCount.get(empId) || 0);
    if (need <= 0) continue;
    const workedDates = dates.filter((d) => empDay.has(`${empId}|${d}`));
    const gapOf = (d: string) =>
      workedDates.length === 0
        ? 99
        : Math.min(
            ...workedDates.map(
              (w) => Math.abs(Date.parse(`${w}T00:00:00Z`) - Date.parse(`${d}T00:00:00Z`)) / 86_400_000
            )
          );
    const candidates = dates
      .filter((d) => !offByEmp.get(empId)?.has(d))
      .filter((d) => !empDay.has(`${empId}|${d}`))
      .filter(
        (d) => (staffPerShiftDay.get(`${empBranch}|${shift}|${d}`) || 0) < MAX_STAFF_PER_SHIFT_DAY
      )
      .sort((a, b) => {
        const ca = staffPerShiftDay.get(`${empBranch}|${shift}|${a}`) || 0;
        const cb = staffPerShiftDay.get(`${empBranch}|${shift}|${b}`) || 0;
        if (ca !== cb) return ca - cb; // ưu tiên ngày ca còn ít người
        const ga = gapOf(a);
        const gb = gapOf(b);
        if (ga !== gb) return gb - ga; // rải đều, tránh dồn sát ngày đã làm
        return a.localeCompare(b);
      });
    for (const date of candidates) {
      if (need <= 0) break;
      items.push({
        employee_id: empId,
        employee_name: (e as any).full_name || empId,
        branch_id: empBranch,
        shift_code: shift,
        date,
      });
      empDay.add(`${empId}|${date}`);
      weeklyCount.set(empId, (weeklyCount.get(empId) || 0) + 1);
      bumpMonth(empId, date);
      bumpStaff(empBranch, shift, date);
      need -= 1;
    }
    const have = weeklyCount.get(empId) || 0;
    if (have < MIN_WEEKLY_SHIFTS) {
      warnings.push({
        employee_id: empId,
        message: `${(e as any).full_name || empId} tuần này chỉ xếp được ${have} ca (< ${MIN_WEEKLY_SHIFTS} tối thiểu) vì trùng ngày OFF/đã có ca — HR xếp bù thêm.`,
      });
    }
  }

  const statMonthKey = weekMon.slice(0, 7);
  const statMonthKey2 = weekSun.slice(0, 7) !== statMonthKey ? weekSun.slice(0, 7) : undefined;

  // Chốt sàn tháng (quy tắc 7): monthDays đã gồm cả ca vừa xếp trong tuần này
  // (= dự kiến chốt tháng tính đến hết tuần). NV hụt sàn 10 ngày thì báo để HR bù:
  // - tháng kết thúc trong tuần này mà vẫn thiếu → chốt thiếu;
  // - số ngày còn lại của tháng không đủ bù → về lý thuyết không thể đạt sàn;
  // - tháng còn ≤ 7 ngày → tuần cuối cần ưu tiên bù.
  // Đầu/giữa tháng còn nhiều tuần: im lặng, BOT các tuần sau tự ưu tiên bù dần.
  {
    const touchedKeys = [...new Set(dates.map((d) => d.slice(0, 7)))];
    const branchEmps = schedulable.filter((e: any) => branchId === '*' || sameBranch(e.default_branch_id, branchId));
    for (const key of touchedKeys) {
      const mr = monthRangeOf(`${key}-15`);
      const daysLeftAfterWeek =
        mr.last > weekSun
          ? Math.max(0, Math.round((Date.parse(`${mr.last}T00:00:00Z`) - Date.parse(`${weekSun}T00:00:00Z`)) / 86_400_000))
          : 0;
      const monthEndsThisWeek = mr.last <= weekSun;
      const lastStretch = !monthEndsThisWeek && daysLeftAfterWeek <= 7;
      for (const e of branchEmps) {
        const have = monthDays.get((e as any).employee_id)?.get(key)?.size || 0;
        const need = MIN_MONTHLY_DAYS - have;
        if (need <= 0) continue;
        const name = (e as any).full_name || (e as any).employee_id;
        if (monthEndsThisWeek) {
          warnings.push({
            employee_id: (e as any).employee_id,
            message: `Tháng ${key} chốt thiếu sàn: ${name} mới ${have} ngày công (< ${MIN_MONTHLY_DAYS} tối thiểu, thiếu ${need}) — cần HR xếp tay bù/ghi nhận.`,
          });
        } else if (need > daysLeftAfterWeek) {
          warnings.push({
            employee_id: (e as any).employee_id,
            message: `Tháng ${key} khó đủ sàn: ${name} mới ${have} ngày công, chỉ còn ${daysLeftAfterWeek} ngày trong tháng — dù làm hết cũng hụt ít nhất ${need - daysLeftAfterWeek} ngày so với sàn ${MIN_MONTHLY_DAYS}. Cần HR điều chuyển ca/người hoặc giảm OFF.`,
          });
        } else if (lastStretch) {
          warnings.push({
            employee_id: (e as any).employee_id,
            message: `Tháng ${key} cần bù sàn: ${name} mới ${have} ngày công, thiếu ${need} ngày trong ${daysLeftAfterWeek} ngày còn lại — BOT tuần sau sẽ ưu tiên, HR theo dõi.`,
          });
        }
      }
    }
  }

  const stats: AutoPlanEmpStat[] = schedulable
    .filter((e: any) => branchId === '*' || sameBranch(e.default_branch_id, branchId))
    .map((e: any) => ({
      employee_id: e.employee_id,
      employee_name: e.full_name || e.employee_id,
      shift_code: e.default_shift_code,
      weekly_days: weeklyCount.get(empIdOf(e)) || 0,
      monthly_days: monthDays.get(empIdOf(e))?.get(statMonthKey)?.size || 0,
      monthly_key: statMonthKey,
      need_min: Math.max(0, MIN_MONTHLY_DAYS - (monthDays.get(empIdOf(e))?.get(statMonthKey)?.size || 0)),
      ...(statMonthKey2
        ? {
            monthly_days_2: monthDays.get(empIdOf(e))?.get(statMonthKey2)?.size || 0,
            monthly_key_2: statMonthKey2,
            need_min_2: Math.max(0, MIN_MONTHLY_DAYS - (monthDays.get(empIdOf(e))?.get(statMonthKey2)?.size || 0)),
          }
        : {}),
    }))
    .sort((a, b) => a.employee_name.localeCompare(b.employee_name, 'vi'));

  return { weekMon, weekSun, branchId, items, warnings, stats };
}

export class AutoScheduleService {
  constructor(
    private repo: ISheetsRepository,
    private io?: Server
  ) {}

  public setSocketServer(io: Server) {
    this.io = io;
  }

  async plan(branchId: string, weekMon: string): Promise<AutoPlanResult> {
    return buildAutoPlan(this.repo, branchId, weekMon);
  }

  /**
   * Ghi các ca BOT xếp ở trạng thái DRAFT (PUBLISH riêng sẽ duyệt toàn bộ).
   *
   * QUAN TRỌNG: plan được tính BÊN TRONG hàng đợi single-writer. Trước đây plan
   * tính trước khi enqueue nên 2 lượt chạy gần nhau (HR bấm BOT + job tự publish,
   * hoặc bấm đúp) cùng đọc một trạng thái cũ → mỗi lượt chọn ca khác cho CÙNG
   * một NV/ngày rồi cùng ghi → lịch bị trùng (1 NV 2–3 ca/ngày). Tính trong
   * queue + lọc lại theo dữ liệu tươi bảo đảm BOT chỉ xếp tối đa 1 ca/NV/ngày.
   */
  async execute(branchId: string, weekMon: string, actorId: string): Promise<AutoPlanResult & { created: number }> {
    const week = weekRangeOf(weekMon).mon;
    const queued = await singleWriterQueue.enqueue<{ plan: AutoPlanResult; created: number }>({
      entityType: 'PHAN_CONG_CA',
      entityId: `AUTO_${branchId}_${week}`,
      actorId,
      execute: async () => {
        const plan = await buildAutoPlan(this.repo, branchId, week);
        if (plan.items.length === 0) return { plan, created: 0 };

        // Chốt chặn cuối: đọc lại ca hiện có (TẤT CẢ chi nhánh) ngay trước khi
        // ghi. Bỏ mọi item mà NV đã có ca live cùng ngày (kể cả ca vừa được lượt
        // chạy song song/HR ghi trước đó) và bỏ trùng emp+ngày trong chính plan.
        const fresh = (await this.repo.getShiftsForWeek('*', plan.weekMon).catch(() => [])) as any[];
        const liveEmpDay = new Set<string>();
        for (const s of fresh || []) {
          if (!s) continue;
          if (String((s as any).status || '').trim().toUpperCase() === 'CANCELLED') continue;
          const emp = String((s as any).employee_id ?? '').trim();
          const day = normSheetDate((s as any).date) || String((s as any).date || '').slice(0, 10);
          if (emp && day) liveEmpDay.add(`${emp}|${day}`);
        }
        const seen = new Set<string>();
        const items = plan.items.filter((it) => {
          const emp = String(it.employee_id ?? '').trim();
          const day = normSheetDate(it.date) || String(it.date || '').slice(0, 10);
          if (!emp || !day) return false;
          const key = `${emp}|${day}`;
          if (liveEmpDay.has(key) || seen.has(key)) return false;
          seen.add(key);
          return true;
        });
        const finalPlan: AutoPlanResult = items.length === plan.items.length
          ? plan
          : { ...plan, items };
        if (items.length === 0) return { plan: finalPlan, created: 0 };

        const emps = (await this.repo.listEmployees().catch(() => [])) as any[];
        const groupById = new Map<string, string>();
        for (const e of emps || []) groupById.set(String((e as any)?.employee_id || ''), String((e as any)?.group || ''));
        const payloads = items.map((it) => {
          const template = resolveShiftTemplate(it.shift_code, groupById.get(String(it.employee_id))) || ALL_SHIFT_TEMPLATES[it.shift_code];
          const sh = String(template.start_hour).padStart(2, '0');
          const eh = String(template.end_hour).padStart(2, '0');
          return {
            assignment_id: `SHIFT_AUTO_${Date.now()}_${Math.floor(Math.random() * 100000)}`,
            employee_id: it.employee_id,
            branch_id: it.branch_id,
            shift_code: it.shift_code,
            date: it.date,
            start_at: `${it.date}T${sh}:00:00+07:00`,
            end_at: `${it.date}T${eh}:00:00+07:00`,
            status: 'DRAFT' as const,
            schedule_version: 1,
          };
        });
        // Tạo 1 LƯỢT (bulk): trước đây mỗi ca gọi createShiftAssignment → mỗi ca
        // đẩy cả tab PHAN_CONG_CA lên Google Sheets (N lần × ~1s), publish rất chậm.
        const bulk = (this.repo as any).createShiftAssignmentsBulk;
        let list: any[] = [];
        if (typeof bulk === 'function') {
          list = ((await bulk.call(this.repo, payloads)) || []) as any[];
        } else {
          for (const row of payloads) {
            list.push(await this.repo.createShiftAssignment(row));
          }
        }
        return { plan: finalPlan, created: list.length };
      },
    });
    const out: any = (queued as any)?.result ?? queued;
    return { ...(out?.plan || ({} as AutoPlanResult)), created: Number(out?.created) || 0 };
  }
}
