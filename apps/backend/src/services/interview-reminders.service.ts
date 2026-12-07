import { ISheetsRepository } from '../repositories/sheets.interface.js';
import { NotificationsService } from './notifications.service.js';
import { candidateInterviewStartMs } from './interview-slots.service.js';

/**
 * Nhắc HR trước giờ phỏng vấn 15 phút (tick mỗi 60s từ server.ts):
 *  - Ứng viên INVITED_INTERVIEW có lịch sắp tới trong (0, 15 phút] -> báo HR/Admin
 *    qua inbox (bền vững) — server.ts bắn thêm socket system:notification để popup ngay.
 *  - Chống spam: 1 lần / 1 lịch (key ngày|submission), reset theo ngày VN.
 */

export const INTERVIEW_REMIND_MINUTES = 15;

export interface InterviewReminder {
  submissionId: string;
  candidateName: string;
  date: string;
  timeSlot: string;
  minutesLeft: number;
}

const reminded = new Set<string>();
let remindedDay = '';

function vnDay(nowMs: number): string {
  return new Date(nowMs + 7 * 3_600_000).toISOString().slice(0, 10);
}

async function hrAdminIds(repo: ISheetsRepository): Promise<string[]> {
  try {
    const admins = await repo.listAdminAccounts();
    return admins.filter(a => (a.role === 'ADMIN' || a.role === 'HR') && a.is_active !== false).map(a => a.admin_id);
  } catch {
    return [];
  }
}

export async function interviewReminderTick(
  repo: ISheetsRepository,
  notifications: NotificationsService,
  nowMs: number = Date.now()
): Promise<{ reminded: InterviewReminder[] }> {
  const today = vnDay(nowMs);
  if (remindedDay !== today) {
    remindedDay = today;
    reminded.clear();
  }
  const candidates = await repo.listCandidates().catch(() => []);
  const due: InterviewReminder[] = [];
  for (const c of candidates as any[]) {
    if (!c || c.status !== 'INVITED_INTERVIEW') continue;
    const d = String(c.interview_date || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
    const st = candidateInterviewStartMs(c);
    if (st === null) continue;
    const diff = st - nowMs;
    if (diff <= 0 || diff > INTERVIEW_REMIND_MINUTES * 60_000) continue;
    const key = `${d}|${c.submission_id}`;
    if (reminded.has(key)) continue;
    reminded.add(key);
    due.push({
      submissionId: String(c.submission_id || ''),
      candidateName: String(c.full_name || 'ứng viên'),
      date: d,
      timeSlot: String(c.interview_time_slot || '').slice(0, 5),
      minutesLeft: Math.max(1, Math.ceil(diff / 60_000)),
    });
  }
  if (due.length > 0) {
    try {
      const ids = await hrAdminIds(repo);
      if (ids.length > 0) {
        for (const r of due) {
          await notifications.sendNotification({
            recipientIds: ids,
            type: 'INTERVIEW_UPCOMING',
            severity: 'ACTION_REQUIRED',
            title: `⏰ Sắp tới giờ PV: ${r.candidateName} (${r.timeSlot} — còn ${r.minutesLeft} phút)`,
            summary: `${r.candidateName} phỏng vấn lúc ${r.timeSlot} ngày ${r.date}. HR chuẩn bị vào Meet trước 5 phút!`,
            targetPath: '/hr-interviews',
            actorId: 'SYSTEM',
          }).catch(() => null);
        }
      }
    } catch { /* best-effort */ }
  }
  return { reminded: due };
}

/**
 * TỰ BỎ LỊCH PV CHƯA XÁC NHẬN TRƯỚC GIỜ HẸN 30 PHÚT.
 *
 * Yêu cầu nghiệp vụ: sau khi HR gửi thư mời kèm link xác nhận, nếu ứng viên
 * KHÔNG bấm xác nhận trong suốt khoảng thời gian từ lúc gửi đến trước giờ vào
 * PV khoảng 30 phút thì hệ thống tự bỏ lịch đó và đưa hồ sơ về tab "Chờ xếp
 * lịch" (status NEW) để HR xếp lịch mới, thay vì giữ slot chết.
 *
 * Chỉ xử lý khi:
 *  - Hồ sơ còn INVITED_INTERVIEW (CONFIRMED thì tuyệt đối không đụng tới).
 *  - Đã qua mốc T-30 phút của lịch hiện tại.
 *  - ĐÃ CÓ lần gửi thư mời/link xác nhận TRƯỚC mốc T-30 (zalo_invite_at). Không
 *    bắt buộc lần gửi đó thành công: gửi lỗi (FAILED/NO_ZALO/NOT_FRIEND) vẫn
 *    tính là "đã mời" — tới T-30 mà ứng viên chưa xác nhận thì phải giải phóng
 *    slot và đưa hồ sơ về "Chờ xếp lịch" để HR liên hệ/xếp lại, thay vì giữ
 *    slot chết tới lúc tick no-show đánh Vắng PV.
 *  - Chỉ bỏ qua khi lịch được tạo/gửi QUÁ SÁT GIỜ (sau mốc T-30) hoặc chưa hề
 *    gửi thư mời (HR chưa dùng luồng link xác nhận) — tránh hủy oan lịch vừa
 *    đặt hoặc lịch HR đã chốt miệng với ứng viên.
 */
export const INTERVIEW_CONFIRM_CUTOFF_MINUTES = 30;

export interface InterviewConfirmExpired {
  submissionId: string;
  candidateName: string;
  date: string;
  timeSlot: string;
}

export async function interviewConfirmTimeoutTick(
  repo: ISheetsRepository,
  notifications: NotificationsService,
  cancelUnconfirmed: (
    submissionId: string,
    expected: { date: string; timeSlot: string }
  ) => Promise<any>,
  nowMs: number = Date.now()
): Promise<{ expired: InterviewConfirmExpired[] }> {
  const expired: InterviewConfirmExpired[] = [];
  const candidates = await repo.listCandidates().catch(() => []);
  for (const c of candidates as any[]) {
    if (!c || c.status !== 'INVITED_INTERVIEW') continue;
    const date = String(c.interview_date || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const startMs = candidateInterviewStartMs(c);
    if (startMs === null) continue;
    const cutoffMs = startMs - INTERVIEW_CONFIRM_CUTOFF_MINUTES * 60_000;
    if (nowMs < cutoffMs) continue;
    // Đã có lần gửi thư mời/link xác nhận TRƯỚC mốc hủy. Không bắt buộc trạng
    // thái SENT: gửi lỗi (NO_ZALO/NOT_FRIEND/FAILED) vẫn phải hủy đúng T-30 để
    // giải phóng slot và đưa hồ sơ về "Chờ xếp lịch". Lịch chưa hề gửi thư mời
    // (HR chốt miệng) hoặc gửi sau T-30 thì bỏ qua, tránh hủy oan.
    const inviteAtMs = Date.parse(String(c.zalo_invite_at || ''));
    if (!Number.isFinite(inviteAtMs) || inviteAtMs > cutoffMs) continue;
    const timeSlot = String(c.interview_time_slot || '').slice(0, 5);
    try {
      const updated = await cancelUnconfirmed(String(c.submission_id), { date, timeSlot });
      if (!updated) continue; // Vừa được xác nhận/đổi lịch trong lúc quét -> bỏ qua.
      expired.push({
        submissionId: String(c.submission_id || ''),
        candidateName: String(c.full_name || 'ứng viên'),
        date,
        timeSlot,
      });
    } catch { /* lỗi tạm thời: giữ lịch, tick sau thử lại */ }
  }
  if (expired.length > 0) {
    try {
      const ids = await hrAdminIds(repo);
      if (ids.length > 0) {
        for (const r of expired) {
          await notifications.sendNotification({
            recipientIds: ids,
            type: 'INTERVIEW_CONFIRM_TIMEOUT',
            severity: 'ACTION_REQUIRED',
            title: `⏰ ${r.candidateName} chưa xác nhận PV — đã tự bỏ lịch ${r.timeSlot}`,
            summary: `Lịch ${r.timeSlot} ngày ${r.date} đã tự hủy trước giờ hẹn 30 phút vì ứng viên không bấm xác nhận. Hồ sơ về tab "Chờ xếp lịch" — liên hệ xếp lịch mới.`,
            targetPath: '/hr-interviews',
            actorId: 'SYSTEM',
          }).catch(() => null);
        }
      }
    } catch { /* best-effort */ }
  }
  return { expired };
}

/**
 * Tự đánh VẮNG không phép (phương án A): ứng viên INVITED_INTERVIEW quá giờ hẹn
 * 30 phút vẫn im lặng (không xác nhận, không đến) -> NO_SHOW + xóa lịch giải
 * phóng slot + báo HR. Muốn PV lại thì HR đặt lịch mới (lịch mới về INVITED).
 * Lịch đã CONFIRMED thì không tự đánh (HR xử tay nếu UV đã xác nhận mà không đến).
 * Chống lặp: mỗi submission chỉ xử lý 1 lần/ngày (key ngày|submission).
 */
export const INTERVIEW_NOSHOW_GRACE_MINUTES = 30;

const noshowDone = new Set<string>();
let noshowDay = '';

export async function interviewNoShowTick(
  repo: ISheetsRepository,
  notifications: NotificationsService,
  markNoShow: (submissionId: string) => Promise<any>,
  nowMs: number = Date.now()
): Promise<{ marked: { submissionId: string; candidateName: string }[] }> {
  const today = vnDay(nowMs);
  if (noshowDay !== today) {
    noshowDay = today;
    noshowDone.clear();
  }
  const marked: { submissionId: string; candidateName: string }[] = [];
  const candidates = await repo.listCandidates().catch(() => []);
  for (const c of candidates as any[]) {
    if (!c || c.status !== 'INVITED_INTERVIEW') continue;
    const st = candidateInterviewStartMs(c);
    if (st === null) continue;
    if (nowMs - st < INTERVIEW_NOSHOW_GRACE_MINUTES * 60_000) continue;
    const key = `${today}|${c.submission_id}`;
    if (noshowDone.has(key)) continue;
    noshowDone.add(key);
    try {
      await markNoShow(String(c.submission_id));
      marked.push({ submissionId: String(c.submission_id), candidateName: String(c.full_name || 'ứng viên') });
    } catch { /* lần sau (giữ key để khỏi spam? không — xóa key để thử lại) */ noshowDone.delete(key); }
  }
  if (marked.length > 0) {
    try {
      const ids = await hrAdminIds(repo);
      if (ids.length > 0) {
        for (const m of marked) {
          await notifications.sendNotification({
            recipientIds: ids,
            type: 'INTERVIEW_NO_SHOW',
            severity: 'ACTION_REQUIRED',
            title: `🚫 ${m.candidateName} vắng PV không phép (quá giờ 30 phút)`,
            summary: 'Lịch đã tự hủy để giải phóng slot. Muốn PV lại thì đặt lịch mới cho bạn.',
            targetPath: '/hr-interviews',
            actorId: 'SYSTEM',
          }).catch(() => null);
        }
      }
    } catch { /* best-effort */ }
  }
  return { marked };
}
