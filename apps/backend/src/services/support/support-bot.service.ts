import fs from 'fs/promises';
import path from 'path';
import { randomUUID } from 'crypto';
import {
  collectSupportDiagnostics,
} from './diagnostics.service.js';
import {
  buildSupportSystemPrompt,
  chatWithSupportAi,
  fallbackDiagnosis,
  getAiModel,
  getOpsAiModel,
  isAiConfigured,
  type SupportAiDiagnosis,
} from './ai.client.js';
import {
  buildAiOutageAlert,
  classifyAiFailure,
  shouldSendAiAlert,
} from './ai-alert.js';
import {
  createIncidentPullRequest,
  getGithubBaseBranch,
  getGithubRepo,
  isGithubAutoPrEnabled,
  isGithubConfigured,
} from './github.service.js';
import {
  ROLE_OPTIONS,
  getPrivilegedAccessCode,
  isPrivilegedRole,
  maskPhone,
  normalizeEmployeeCode,
  normalizePhoneDigits,
  roleFromLabel,
  roleLabel,
  verifyAnyPrivilegedPin,
  verifyEmployeeIdentity,
  verifyPrivilegedRole,
} from './identity.service.js';
import {
  answerCallbackQuery,
  deleteMessage,
  deleteWebhook,
  downloadTelegramFile,
  editMessageReplyMarkup,
  editMessageText,
  escapeHtml,
  getFile,
  getMe,
  isTelegramConfigured,
  sendChatAction,
  sendMessage,
  sendPhoto,
  sendPhotoBuffer,
  setMyCommands,
  setMyDescription,
  setMyShortDescription,
  setWebhook,
} from './telegram.client.js';
import {
  createTicket,
  deleteSession,
  getSession,
  getTicket,
  initSupportStore,
  listSupportAudit,
  listTickets as listStoredTickets,
  recordSupportAudit,
  saveSession,
  updateTicket,
  type SupportAttachment,
  type SupportDiagnosisRecord,
  type SupportMessage,
  type SupportSession,
  type SupportTicket,
} from './support.store.js';
import { recordSupportError } from './error-buffer.js';
import {
  getHrFeedChatId,
  getHrFeedStats,
  isHrFeedEnabled,
  notifyHrFeed,
  sendHrFeedTest,
} from './hr-feed.service.js';
import {
  UI_DIVIDER,
  uiBullets,
  uiCard,
  uiChip,
  uiHeader,
  uiNumbered,
  uiSection,
  uiSteps,
  uiTip,
} from './support-ui.js';
import { readAdjustmentPhotoDisk } from '../photo-disk.store.js';
import {
  buildAdjustmentKeyboard,
  formatAdjustmentCard,
  formatAdjustmentPinPrompt,
  formatAdjustmentResultCard,
  formatPayrollAutoApproveCard,
  type AdjustmentLike,
  type EmployeeLike,
  type PayrollAutoApproveSummary,
} from './adjustment-notify.js';
import {
  buildOpsSystemPrompt,
  createOpsExecutor,
  formatDateVn,
  getOpsToolsForRole,
  isOpsAssistantRole,
  looksLikeBugReport,
  looksLikeOpsRequest,
  runOpsAgent,
  todayVnDate,
  tryOfflineOpsReply,
} from './ops-assistant.js';

const MAX_PHOTOS_PER_TICKET = 6;
const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
const MAX_USER_TURNS = 8;
/** Giới hạn tham chiếu thẻ Telegram giữ trong RAM để tránh phình bộ nhớ. */
const MAX_CARD_REFS_PER_ITEM = 60;
const MAX_TRACKED_CARDS = 500;

interface SupportBotDeps {
  adapter: any;
  employeesService: {
    listEmployees: () => Promise<any[]>;
    getEmployee: (id: string) => Promise<any>;
    /** Trợ lý vận hành: đọc danh sách ứng viên và đặt lịch phỏng vấn. */
    listCandidates?: () => Promise<any[]>;
    scheduleInterview?: (
      submissionId: string,
      interviewDate: string,
      timeSlot: string,
      interviewerId: string,
    ) => Promise<any>;
  };
  getIo?: () => any;
  attachmentDir?: string;
  /** Dịch vụ chấm công để duyệt phiếu điều chỉnh trực tiếp từ Telegram. */
  attendanceService?: {
    listAdjustments: (branchId?: string, employeeId?: string) => Promise<any[]>;
    reviewAdjustment: (
      adjId: string,
      status: 'APPROVED' | 'REJECTED',
      approverId: string,
      minutesApproved?: number,
      note?: string,
      approverRole?: string,
    ) => Promise<any>;
    enrichAdjustmentsWithShift?: (list: any[]) => Promise<any[]>;
    /** Trợ lý nghiệp vụ: bảng chấm công theo ngày + điểm danh 1 nhân viên. */
    listShiftCompletionBoard?: (
      date: string,
      opts?: { employeeId?: string; branchScope?: string },
    ) => Promise<{ date?: string; rows?: any[]; totals?: any }>;
    getEmployeeAttendance?: (employeeId: string, date: string) => Promise<any>;
  };
  /** Trợ lý nghiệp vụ: lịch làm việc + nghỉ phép (HR/Admin/Giám đốc). */
  schedulesService?: {
    getShiftsForWeek?: (branchId: string, weekStartDate: string) => Promise<any[]>;
    getEmployeeShifts?: (employeeId: string, fromDate: string, toDate: string) => Promise<any[]>;
    listLeaves?: (branchId?: string, employeeId?: string) => Promise<any[]>;
  };
  /** Trợ lý nghiệp vụ: lương/phiếu lương/bảng công (Kế toán/Admin/Giám đốc). */
  payrollService?: {
    listRuns?: () => Promise<any[]>;
    getWorkflowStatus?: (period: string) => Promise<any>;
    getPeriodSlips?: (period: string) => Promise<any>;
    getEmployeePayslips?: (employeeId: string) => Promise<any[]>;
    getEmployeeAccounting?: (period: string, employeeId: string) => Promise<any>;
    getFinanceTimesheet?: (period: string, branchScope?: string) => Promise<any>;
  };
  /** Trợ lý nghiệp vụ: cấu hình lương theo nhân viên. */
  salaryConfigService?: {
    getAll?: () => Promise<Record<string, any>>;
    getForEmployee?: (employeeId: string) => Promise<any>;
  };
  /** Trợ lý nghiệp vụ: vi phạm & quy chế (chỉ đọc). */
  violation?: {
    listTickets?: (filter: {
      status?: string;
      period?: string;
      branch_id?: string;
      employee_id?: string;
    }) => Promise<any[]>;
    listRegulations?: () => Promise<any[]>;
  };
  /** Trợ lý nghiệp vụ: quy định/nội quy công ty (chỉ đọc). */
  policy?: {
    list?: () => Promise<any[]>;
  };
}

interface IdentityInfo {
  kind: 'EMPLOYEE' | 'PRIVILEGED';
  role: string;
  employee_id?: string;
  employee_code?: string;
  full_name: string;
  phone?: string;
}

function nowIso(): string {
  return new Date().toISOString();
}

function ticketCode(): string {
  const date = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10).replace(/-/g, '');
  return `SUP-${date}-${randomUUID().slice(0, 6).toUpperCase()}`;
}

function freshSession(chatId: string): SupportSession {
  return { chat_id: chatId, state: 'IDLE', data: {}, updated_at: nowIso() };
}

function toDiagnosisRecord(value: SupportAiDiagnosis): SupportDiagnosisRecord {
  return {
    reply: value.reply,
    need_more_info: value.need_more_info,
    title: value.title,
    summary: value.summary,
    suspected_area: value.suspected_area,
    severity: value.severity,
    root_cause_hypothesis: value.root_cause_hypothesis,
    fix_plan: value.fix_plan,
    verification_steps: value.verification_steps,
    requested_info: value.requested_info,
  };
}

function severityIcon(value?: string): string {
  switch (String(value || '').toUpperCase()) {
    case 'CRITICAL': return '🚨';
    case 'HIGH': return '🔴';
    case 'LOW': return '🟢';
    default: return '🟡';
  }
}

function splitIds(raw: unknown): string[] {
  return [...new Set(String(raw || '').split(/[\s,;]+/).map(item => item.trim()).filter(Boolean))];
}

function splitAdminChatIds(): string[] {
  const raw = [
    process.env.SUPPORT_ADMIN_CHAT_IDS,
    process.env.ALERT_TELEGRAM_CHAT_ID,
    process.env.TELEGRAM_ADMIN_CHAT_ID,
  ]
    .filter(Boolean)
    .join(',');
  return splitIds(raw);
}

function getAdminChatIds(): string[] {
  return splitAdminChatIds();
}

/** User ID Telegram được phép bấm Duyệt/Từ chối trong nhóm. */
function getAdminUserIds(): string[] {
  return splitIds(process.env.SUPPORT_ADMIN_USER_IDS);
}

/** Nhóm/siêu nhóm được phép nhận yêu cầu hỗ trợ. */
function getSupportGroupIds(): string[] {
  return splitIds(process.env.SUPPORT_SUPPORT_GROUP_IDS);
}

/**
 * Nhóm Nội bộ: chỉ Admin/HR/Kế toán/Giám đốc, bắt buộc xác minh chức vụ + PIN.
 * Nhân viên thường không được phép báo lỗi trong các nhóm này.
 *
 * Mặc định dùng nhóm vận hành nội bộ của công ty để phiếu bù công / phiếu lương
 * vẫn được thông báo ngay cả khi quên cấu hình env trên VPS.
 */
const DEFAULT_INTERNAL_GROUP_ID = '-1005636670982';

export function getInternalGroupIds(): string[] {
  const configured = splitIds(process.env.SUPPORT_INTERNAL_GROUP_IDS);
  return configured.length ? configured : [DEFAULT_INTERNAL_GROUP_ID];
}

function isInternalGroup(chatId: string): boolean {
  return getInternalGroupIds().includes(String(chatId || ''));
}

/**
 * Nơi nhận cảnh báo khi AI hết hạn mức/quá tải.
 * Ưu tiên SUPPORT_AI_ALERT_CHAT_ID, sau đó nhóm Nội bộ, cuối cùng là Admin.
 */
export function getAiAlertChatIds(): string[] {
  const explicit = splitIds(process.env.SUPPORT_AI_ALERT_CHAT_ID);
  if (explicit.length) return explicit;
  const internal = getInternalGroupIds();
  if (internal.length) return internal;
  return getAdminChatIds();
}

/**
 * Báo vào nhóm để Admin cung cấp API key mới khi AI không dùng được.
 * Chống spam theo loại lỗi (mặc định 30 phút/lần) và không ném lỗi ra ngoài.
 */
async function notifyAiOutage(input: { source: 'OPS' | 'TICKET'; error: unknown }): Promise<void> {
  try {
    if (!isTelegramConfigured()) return;
    const kind = classifyAiFailure(input.error);
    if (!shouldSendAiAlert(kind)) return;
    const text = buildAiOutageAlert({
      kind,
      error: input.error,
      source: input.source,
      model: getAiModel(),
      opsModel: getOpsAiModel(),
    });
    await Promise.allSettled(getAiAlertChatIds().map(id => sendMessage(id, text)));
  } catch {
    /* cảnh báo là best-effort, không được làm hỏng luồng chính */
  }
}

/**
 * Nhóm Nội bộ xử lý yêu cầu ngay, không cần Admin bấm duyệt.
 * Mặc định BẬT để đúng vận hành nhóm; đặt SUPPORT_INTERNAL_AUTO_PROCESS=0 để tắt.
 */
export function isInternalAutoProcessEnabled(): boolean {
  const raw = String(process.env.SUPPORT_INTERNAL_AUTO_PROCESS || '').trim();
  if (!raw) return true;
  return /^(1|true|yes|on)$/i.test(raw);
}

/**
 * Nhóm dành cho nhân viên cửa hàng: chỉ hiển thị vai trò nhân viên.
 * Mặc định lấy theo SUPPORT_SUPPORT_GROUP_IDS để không phải cấu hình thêm.
 */
export function getEmployeeGroupIds(): string[] {
  const explicit = splitIds(process.env.SUPPORT_EMPLOYEE_GROUP_IDS);
  return explicit.length ? explicit : getSupportGroupIds();
}

function isEmployeeOnlyGroup(chatId: string): boolean {
  return getEmployeeGroupIds().includes(String(chatId || ''));
}

/** Lấy số chi nhánh từ tiêu đề nhóm, ví dụ "Ủm Bò Milk AI - 130" => "130". */
export function branchFromGroupTitle(title: string): string {
  const clean = String(title || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const match = clean.match(/(?:^|[-–—·:])\s*([0-9]{2,4})\s*$/);
  return match ? match[1] : '';
}

function isGroupChat(chatType: string): boolean {
  const type = String(chatType || '').toLowerCase();
  return type === 'group' || type === 'supergroup';
}

/**
 * Nhóm "Thông báo vận hành Nhân sự" — chỉ nhận tin hệ thống, nhưng vẫn phải
 * được bot nhận diện để /start, /help, /id và nút trạng thái hoạt động.
 */
export function isHrFeedGroup(chatId: string): boolean {
  const id = String(chatId || '').trim();
  if (!id) return false;
  return id === getHrFeedChatId();
}

function isAllowedSupportGroup(chatId: string): boolean {
  return getSupportGroupIds().includes(chatId)
    || getInternalGroupIds().includes(chatId)
    || getAdminChatIds().includes(chatId)
    || isHrFeedGroup(chatId);
}

function isBotAddressed(message: any): boolean {
  if (String(message?.text || '').startsWith('/')) return true;
  if (message?.reply_to_message?.from?.is_bot) return true;
  const entities = [
    ...(Array.isArray(message?.entities) ? message.entities : []),
    ...(Array.isArray(message?.caption_entities) ? message.caption_entities : []),
  ];
  return entities.some((entity: any) => entity?.type === 'mention' || entity?.type === 'text_mention');
}

function uiButton(text: string, callback_data: string) {
  return { text, callback_data };
}

/** Nhãn loại người báo gọn gàng. */
function requesterKindLabel(ticket: SupportTicket): string {
  if (ticket.requester_kind === 'EMPLOYEE') {
    return `👤 Nhân viên${ticket.employee_code ? ` · <code>${escapeHtml(ticket.employee_code)}</code>` : ''}`;
  }
  return `🛡 ${escapeHtml(roleLabel(ticket.requester_role))}`;
}

function roleButtonLabel(role: string): string {
  switch (String(role || '').toUpperCase()) {
    case 'ADMIN': return '👑 Admin';
    case 'HR': return '🧑‍💼 HR';
    case 'FINANCE': return '📊 Kế toán';
    case 'DIRECTOR': return '🏢 Giám đốc';
    default: return roleLabel(role);
  }
}

function severityLabel(value: unknown): string {
  const icon = severityIcon(String(value || ''));
  switch (String(value || '').toUpperCase()) {
    case 'CRITICAL': return `${icon} Nghiêm trọng`;
    case 'HIGH': return `${icon} Cao`;
    case 'LOW': return `${icon} Thấp`;
    default: return `${icon} Trung bình`;
  }
}

function formatTime(value?: string): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour12: false });
}

/**
 * Khóa phiên hội thoại:
 * - Chat riêng: dùng chat ID (mỗi người một chat).
 * - Nhóm: dùng chat ID + user ID để mỗi thành viên có phiên riêng,
 *   tránh 2 người trong cùng nhóm ghi đè hội thoại của nhau.
 */
export function supportSessionKey(chatId: string, chatType: string, userId: string): string {
  const id = String(chatId || '').trim();
  const uid = String(userId || '').trim();
  if (!isGroupChat(chatType) || !uid) return id;
  return `${id}:u${uid}`;
}

function getWebhookSecret(): string {
  return String(process.env.TELEGRAM_WEBHOOK_SECRET || process.env.SUPPORT_TELEGRAM_WEBHOOK_SECRET || '').trim();
}

function getPublicWebhookUrl(): string {
  const explicit = String(process.env.SUPPORT_PUBLIC_WEBHOOK_URL || '').trim();
  if (explicit) return explicit;
  const base = String(process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
  if (!base) return '';
  return base.endsWith('/api') ? `${base}/telegram/webhook` : `${base}/api/telegram/webhook`;
}

/** Bàn phím chào theo loại nhóm: nội bộ / nhân viên / kênh thông báo / đầy đủ. */
export function buildWelcomeKeyboard(options: {
  internal?: boolean;
  employeeOnly?: boolean;
  feed?: boolean;
  branch?: string;
} = {}) {
  const { internal = false, employeeOnly = false, feed = false, branch = '' } = options;
  if (feed) {
    return {
      inline_keyboard: [
        [uiButton('📊 Trạng thái kênh', 'feed:status')],
        [uiButton('❓ Trợ giúp', 'help:main'), uiButton('🆔 Chat ID', 'id:chat')],
      ],
    };
  }
  if (internal) {
    return {
      inline_keyboard: [
        [uiButton('🛡 Xác minh nội bộ', 'id:privileged')],
        [uiButton('❓ Trợ giúp', 'help:main'), uiButton('🆔 Chat ID', 'id:chat')],
      ],
    };
  }
  if (employeeOnly) {
    return {
      inline_keyboard: [
        [uiButton(branch ? `👤 Nhân viên · CN ${branch}` : '👤 Tôi là nhân viên', 'id:employee')],
        [uiButton('❓ Trợ giúp', 'help:main'), uiButton('🆔 Chat ID', 'id:chat')],
      ],
    };
  }
  return {
    inline_keyboard: [
      [uiButton('👤 Tôi là nhân viên', 'id:employee')],
      [uiButton('🛡 Admin · HR · Kế toán · Giám đốc', 'id:privileged')],
      [uiButton('❓ Trợ giúp', 'help:main'), uiButton('🆔 Chat ID', 'id:chat')],
    ],
  };
}

export class SupportBotService {
  private adapter: any;
  private employeesService: SupportBotDeps['employeesService'];
  private getIo?: () => any;
  private attachmentDir: string;
  private attendanceService?: SupportBotDeps['attendanceService'];
  private schedulesService?: SupportBotDeps['schedulesService'];
  private payrollService?: SupportBotDeps['payrollService'];
  private salaryConfigService?: SupportBotDeps['salaryConfigService'];
  private violation?: SupportBotDeps['violation'];
  private policy?: SupportBotDeps['policy'];
  private employeesCache: { at: number; rows: any[] } | null = null;
  private telegramMeCache: { at: number; result: { ok: boolean; result?: any; description?: string } } | null = null;
  private chatQueues = new Map<string, Promise<void>>();
  private initPromise: Promise<void> | null = null;
  /** Gộp các lần ký/phát hành liên tiếp thành 1 thẻ lương duy nhất. */
  private payrollNotifyPending = new Map<string, { summary: PayrollAutoApproveSummary; timer: NodeJS.Timeout }>();
  /** Thẻ phiếu điều chỉnh công đã gửi: gỡ nút Duyệt/Từ chối trên MỌI nhóm khi phiếu xử lý xong. */
  private adjustmentCards = new Map<string, Array<{ chatId: string; messageId: number }>>();
  /** Thẻ sự cố đã gửi Admin: gỡ nút Duyệt/Từ chối sau khi xử lý (Telegram hoặc web). */
  private ticketCards = new Map<string, Array<{ chatId: string; messageId: number; text: string }>>();

  constructor(deps: SupportBotDeps) {
    this.adapter = deps.adapter;
    this.employeesService = deps.employeesService;
    this.getIo = deps.getIo;
    this.attendanceService = deps.attendanceService;
    this.schedulesService = deps.schedulesService;
    this.payrollService = deps.payrollService;
    this.salaryConfigService = deps.salaryConfigService;
    this.violation = deps.violation;
    this.policy = deps.policy;
    this.attachmentDir = deps.attachmentDir
      || String(process.env.SUPPORT_ATTACHMENT_DIR || '').trim()
      || path.resolve(process.cwd(), 'data', 'support-attachments');
  }

  async init(): Promise<void> {
    // Dùng promise chung để nhiều webhook đến cùng lúc không chạy init lặp lại.
    if (!this.initPromise) {
      this.initPromise = this.doInit().catch(err => {
        this.initPromise = null;
        throw err;
      });
    }
    return this.initPromise;
  }

  private async doInit(): Promise<void> {
    await initSupportStore();
    if (!isTelegramConfigured()) {
      console.log('[support-bot] Chưa cấu hình TELEGRAM_BOT_TOKEN — bot hỗ trợ tạm tắt.');
    } else {
      console.log(`[support-bot] Đã bật. AI=${isAiConfigured() ? getAiModel() : 'rule-based (chưa có OPENAI_API_KEY)'}; GitHub PR=${isGithubAutoPrEnabled() ? getGithubRepo() : 'tắt'}.`);
    }
    if (isTelegramConfigured() && getAdminChatIds().length === 0) {
      console.warn('[support-bot] Chưa đặt SUPPORT_ADMIN_CHAT_IDS — chỉ tài khoản Admin/Director đã xác minh trong bot mới duyệt được.');
    }
    if (isTelegramConfigured() && getSupportGroupIds().length === 0) {
      console.log('[support-bot] Chưa đặt SUPPORT_SUPPORT_GROUP_IDS — bot chỉ nhận nhóm nằm trong SUPPORT_ADMIN_CHAT_IDS (nếu có).');
    }
    if (isTelegramConfigured() && getInternalGroupIds().length > 0) {
      console.log(`[support-bot] Nhóm Nội bộ (chỉ Admin/HR/Kế toán/Giám đốc): ${getInternalGroupIds().join(', ')}`);
    }
    if (isTelegramConfigured() && getEmployeeGroupIds().length > 0) {
      console.log(`[support-bot] Nhóm nhân viên (chỉ vai trò nhân viên): ${getEmployeeGroupIds().join(', ')}`);
    }
    if (isTelegramConfigured() && isHrFeedEnabled()) {
      console.log(`[support-bot] Kênh thông báo vận hành HR: ${getHrFeedChatId()}`);
    }
    if (isTelegramConfigured() && getAdminChatIds().some(id => id.startsWith('-')) && getAdminUserIds().length === 0) {
      console.warn('[support-bot] SUPPORT_ADMIN_CHAT_IDS có nhóm nhưng chưa đặt SUPPORT_ADMIN_USER_IDS — chưa ai bấm Duyệt được trong nhóm.');
    }
    if (isTelegramConfigured()) {
      void this.setupBotProfile();
    }
  }

  /** Menu lệnh + mô tả profile cho giao diện Telegram gọn gàng. */
  private async setupBotProfile(): Promise<void> {
    try {
      const results = await Promise.all([
        setMyCommands([
          { command: 'start', description: 'Bắt đầu báo lỗi' },
          { command: 'hoi', description: 'Hỏi trợ lý vận hành (ứng viên, lịch PV)' },
          { command: 'yeucau', description: 'Gửi yêu cầu xử lý tự động (nhóm Nội bộ)' },
          { command: 'baoloi', description: 'Báo lỗi phần mềm' },
          { command: 'gui', description: 'Gửi Admin ngay' },
          { command: 'trangthai', description: 'Xem ticket gần nhất' },
          { command: 'lichsu', description: 'Lịch sử yêu cầu đã xử lý (nhóm Nội bộ)' },
          { command: 'kenh', description: 'Trạng thái kênh thông báo HR' },
          { command: 'help', description: 'Hướng dẫn sử dụng' },
          { command: 'huy', description: 'Hủy phiên hiện tại' },
          { command: 'id', description: 'Lấy Chat ID nhóm & User ID' },
        ]),
        setMyShortDescription('Trợ lý AI hỗ trợ sự cố UBM 24/7'),
        setMyDescription([
          '🤖 Trợ lý AI hỗ trợ sự cố hệ thống UBM.',
          '',
          'Gửi mô tả lỗi kèm ảnh chụp màn hình để được chẩn đoán và chuyển Admin xử lý.',
          'Kênh thông báo vận hành HR nhận tin realtime về ca, điểm danh, ứng viên và thử việc.',
          'Gõ /start để bắt đầu.',
        ].join('\n')),
      ]);
      const failed = results.filter(result => !result.ok);
      if (failed.length) {
        console.warn('[support-bot] Không cập nhật được profile/menu:', failed.map(item => item.description).join('; '));
      }
    } catch (err: any) {
      console.warn('[support-bot] setupBotProfile lỗi:', err?.message || err);
    }
  }

  isEnabled(): boolean {
    return isTelegramConfigured();
  }

  getConfigStatus() {
    return {
      telegram: {
        configured: isTelegramConfigured(),
        webhookUrl: getPublicWebhookUrl(),
        secretConfigured: !!getWebhookSecret(),
        adminChatIds: getAdminChatIds(),
        adminUserIds: getAdminUserIds(),
        supportGroupIds: getSupportGroupIds(),
        employeeGroupIds: getEmployeeGroupIds(),
        internalGroupIds: getInternalGroupIds(),
        internalAutoProcess: isInternalAutoProcessEnabled(),
        hrFeedGroupId: getHrFeedChatId(),
        groupMode: getSupportGroupIds().length > 0 || getInternalGroupIds().length > 0 || getAdminChatIds().some(id => id.startsWith('-')),
      },
      hrFeed: getHrFeedStats(),
      ai: {
        configured: isAiConfigured(),
        model: getAiModel(),
      },
      github: {
        configured: isGithubConfigured(),
        autoPrEnabled: isGithubAutoPrEnabled(),
        repo: getGithubRepo(),
        baseBranch: getGithubBaseBranch(),
      },
      attachmentsDir: this.attachmentDir,
    };
  }

  /** Xử lý update từ Telegram (webhook gọi vào). */
  async handleUpdate(update: any): Promise<void> {
    await this.init();
    if (!update || typeof update !== 'object') return;
    const chatId = String(
      update?.message?.chat?.id
      || update?.callback_query?.message?.chat?.id
      || update?.callback_query?.from?.id
      || '',
    );
    try {
      if (chatId) {
        // Telegram có thể gửi 2 update liền nhau; xếp hàng theo chat để tránh
        // 2 request cùng đọc/ghi session và làm mất tin nhắn.
        await this.enqueueChat(chatId, async () => {
          if (update.callback_query) {
            await this.handleCallback(update.callback_query);
          } else if (update.message) {
            await this.handleMessage(update.message);
          }
        });
        return;
      }
      if (update.callback_query) {
        await this.handleCallback(update.callback_query);
        return;
      }
      if (update.message) {
        await this.handleMessage(update.message);
      }
    } catch (err: any) {
      recordSupportError({ source: 'telegram-update', message: err?.message || err });
      console.error('[support-bot] handleUpdate error:', err?.message || err);
    }
  }

  private enqueueChat(chatId: string, task: () => Promise<void>): Promise<void> {
    const previous = this.chatQueues.get(chatId) || Promise.resolve();
    const next = previous.then(task, task);
    this.chatQueues.set(chatId, next);
    const cleanup = () => {
      if (this.chatQueues.get(chatId) === next) this.chatQueues.delete(chatId);
    };
    void next.then(cleanup, cleanup);
    return next;
  }

  private async loadSession(chatId: string): Promise<SupportSession> {
    return (await getSession(chatId)) || freshSession(chatId);
  }

  private async save(session: SupportSession): Promise<void> {
    await saveSession(session);
  }

  private async getEmployees(): Promise<any[]> {
    if (this.employeesCache && Date.now() - this.employeesCache.at < 60_000) {
      return this.employeesCache.rows;
    }
    try {
      const rows = await this.employeesService.listEmployees();
      const list = Array.isArray(rows) ? rows : [];
      this.employeesCache = { at: Date.now(), rows: list };
      return list;
    } catch (err: any) {
      recordSupportError({ source: 'employees.list', message: err?.message || err });
      return this.employeesCache?.rows || [];
    }
  }

  private identityOf(session: SupportSession): IdentityInfo | null {
    const identity = session.data?.identity;
    return identity && identity.kind ? identity as IdentityInfo : null;
  }

  private privacyNote(session: SupportSession): string {
    return isGroupChat(String(session.data?.chat_type || 'private'))
      ? `\n\n${uiTip('Bạn đang ở trong nhóm — thành viên khác có thể thấy nội dung và SĐT. Cần bảo mật, hãy nhắn riêng bot.')}`
      : '';
  }

  private welcomeKeyboard(internal = false, employeeOnly = false, branch = '', feed = false) {
    return buildWelcomeKeyboard({ internal, employeeOnly, branch, feed });
  }

  private async sendWelcome(chatId: string, text?: string, isGroup = false, chatTitle = ''): Promise<void> {
    const feed = isHrFeedGroup(chatId);
    const internal = !feed && isInternalGroup(chatId);
    const employeeOnly = !feed && !internal && isEmployeeOnlyGroup(chatId);
    const branch = employeeOnly ? branchFromGroupTitle(chatTitle) : '';
    const base = text || (feed
      ? [
        uiHeader('📢 <b>KÊNH THÔNG BÁO VẬN HÀNH</b>', 'Nhận tin tự động từ hệ thống UBM HR'),
        '',
        uiChip(isHrFeedEnabled() ? 'ok' : 'bad', isHrFeedEnabled() ? 'Đang hoạt động' : 'Đang tạm tắt'),
        '',
        uiSection('Nhóm này gửi những gì?'),
        uiBullets([
          '🔁 Đổi ca / nhường ca',
          '🗓️ Đăng ký lịch OFF',
          '🕘 Điểm danh vào / ra ca',
          '⚠️ Quên check-in / check-out',
          '🧑‍💼 Ứng viên mới &amp; lịch phỏng vấn',
          '🧪 Bắt đầu / kết thúc thử việc',
          '📢 Phát hành lịch làm việc',
        ]),
        '',
        uiTip('Bot chỉ gửi thông báo. Cần báo lỗi, bạn dùng nhóm hỗ trợ hoặc nhắn riêng bot.'),
      ].join('\n')
      : internal
        ? [
          uiHeader('🛡 <b>NHÓM NỘI BỘ</b>', 'Admin · HR · Kế toán · Giám đốc'),
          '',
          '👋 Chào mừng bạn đến với trợ lý vận hành nội bộ.',
          '',
          uiSection('Xác minh 2 bước'),
          uiNumbered(['Chọn đúng chức vụ', 'Nhập mã PIN riêng của chức vụ']),
          '',
          '👇 <b>Bấm nút bên dưới để bắt đầu</b>',
          uiTip('Sau khi xác minh, bạn gõ yêu cầu bằng tiếng Việt — bot tự xử lý ngay, không cần chờ Admin duyệt.'),
        ].join('\n')
        : employeeOnly
          ? [
            uiHeader(
              '👋 <b>XIN CHÀO!</b>',
              branch ? `Hỗ trợ nhân viên · Chi nhánh ${branch}` : 'Hỗ trợ nhân viên · Hoạt động 24/7',
            ),
            '',
            uiSection('Mình có thể giúp bạn'),
            uiBullets([
              '📸 Đọc ảnh chụp màn hình lỗi',
              '🧠 Chẩn đoán nguyên nhân',
              '🛠 Đề xuất hướng xử lý',
              '📨 Chuyển Admin duyệt &amp; tạo Pull Request',
            ]),
            '',
            '👇 <b>Bấm nút bên dưới để bắt đầu báo lỗi</b>',
          ].join('\n')
          : [
            uiHeader('👋 <b>XIN CHÀO!</b>', 'Trợ lý sự cố hệ thống · Hoạt động 24/7'),
            '',
            uiSection('Mình có thể giúp bạn'),
            uiBullets([
              '📸 Đọc ảnh chụp màn hình lỗi',
              '🧠 Chẩn đoán nguyên nhân',
              '🛠 Đề xuất hướng xử lý',
              '📨 Chuyển Admin duyệt &amp; tạo Pull Request',
            ]),
            '',
            '👇 <b>Chọn vai trò để bắt đầu</b>',
          ].join('\n'));
    const body = isGroup && !internal && !feed
      ? `${base}\n\n${uiTip('Bạn đang ở trong nhóm — nội dung và SĐT có thể hiện trước thành viên khác. Cần bảo mật thì nhắn riêng bot.')}`
      : base;
    await sendMessage(chatId, body, { replyMarkup: this.welcomeKeyboard(internal, employeeOnly, branch, feed) });
  }

  private async sendChatInfo(
    chatId: string,
    chatType: string,
    userId: string,
    username: string,
    isGroup: boolean,
  ): Promise<void> {
    await sendMessage(chatId, [
      uiHeader('🆔 <b>THÔNG TIN CHAT</b>', 'Dùng để cấu hình bot'),
      '',
      uiCard([
        `💬 <b>Chat ID</b>\n<code>${escapeHtml(chatId)}</code>`,
        `📦 <b>Loại chat</b> · ${escapeHtml(chatType)}`,
        `👤 <b>User ID</b> · <code>${escapeHtml(userId || 'N/A')}</code>`,
        username ? `🔗 <b>Username</b> · @${escapeHtml(username)}` : '',
      ]),
      isGroup
        ? `\n${uiTip('Thêm Chat ID nhóm vào <code>SUPPORT_SUPPORT_GROUP_IDS</code> (hoặc <code>SUPPORT_ADMIN_CHAT_IDS</code>) rồi khởi động lại backend.')}`
        : '',
    ].filter(Boolean).join('\n'));
  }

  private async sendHelp(chatId: string, isGroup = false, chatTitle = ''): Promise<void> {
    const feed = isHrFeedGroup(chatId);
    if (feed) {
      await sendMessage(chatId, [
        uiHeader('❓ <b>HƯỚNG DẪN KÊNH THÔNG BÁO</b>', 'Nhóm nhận tin tự động từ hệ thống'),
        '',
        uiSection('Cách hoạt động'),
        uiBullets([
          'Hệ thống tự gửi thông báo khi có nghiệp vụ mới.',
          'Tin được giãn cách ~3 giây để tránh giới hạn Telegram.',
          'Bot không trả lời tin nhắn thường trong nhóm này.',
        ]),
        '',
        uiSection('Lệnh chính'),
        '/start — Mở lại thẻ kênh',
        '/trangthai — Trạng thái kênh',
        '/id — Chat ID &amp; User ID',
        '',
        uiTip('Cần báo lỗi, bạn dùng nhóm hỗ trợ hoặc nhắn riêng bot.'),
      ].join('\n'), {
        replyMarkup: { inline_keyboard: [[uiButton('📊 Trạng thái kênh', 'feed:status')]] },
      });
      return;
    }
    const internal = isInternalGroup(chatId);
    if (internal) {
      await sendMessage(chatId, [
        uiHeader('❓ <b>HƯỚNG DẪN NỘI BỘ</b>', 'Admin · HR · Kế toán · Giám đốc'),
        '',
        uiSection('Quy trình 3 bước'),
        uiNumbered([
          'Bấm <b>Xác minh nội bộ</b>',
          'Chọn đúng chức vụ',
          'Nhập mã PIN riêng',
        ]),
        '',
        uiSection('💬 Bạn có yêu cầu gì?'),
        'Sau khi xác minh, bạn gõ yêu cầu bằng tiếng Việt — bot <b>tự xử lý ngay</b>.',
        uiBullets([
          'Bao nhiêu ứng viên đăng ký hôm nay có điểm 10/14?',
          'Xem chi tiết UV Nguyễn Văn A',
          'Lịch phỏng vấn ngày 10/12',
          'Đặt lịch PV cho UV A ngày 10/12/2026 lúc 14h00',
        ]),
        '',
        uiSection('Cú pháp lệnh'),
        '/hoi &lt;yêu cầu&gt; — Gửi yêu cầu xử lý (dùng khi bot chưa nhận ra)',
        '/yeucau &lt;yêu cầu&gt; — Cách gọi khác của /hoi',
        '/baoloi — Báo lỗi phần mềm',
        '/lichsu — Xem lịch sử yêu cầu đã xử lý',
        '/trangthai — Xem ticket gần nhất',
        '/huy — Hủy phiên hiện tại',
        '/id — Chat ID &amp; User ID',
        '',
        uiTip('Nhóm này xử lý tự động, không cần Admin duyệt. Mọi yêu cầu đều được ghi lịch sử để đối chiếu.'),
        uiTip('Không chia sẻ mã PIN cho bất kỳ ai.'),
      ].join('\n'), {
        replyMarkup: { inline_keyboard: [[uiButton('🛡 Xác minh nội bộ', 'id:privileged')]] },
      });
      return;
    }
    if (isEmployeeOnlyGroup(chatId)) {
      const branch = branchFromGroupTitle(chatTitle);
      await sendMessage(chatId, [
        uiHeader(
          '❓ <b>HƯỚNG DẪN BÁO LỖI</b>',
          branch ? `Nhân viên · Chi nhánh ${branch}` : 'Dành cho nhân viên cửa hàng',
        ),
        '',
        uiSection('Quy trình 5 bước'),
        uiNumbered([
          'Bấm <b>Tôi là nhân viên</b>',
          'Nhập <b>Mã NV</b>',
          'Nhập <b>SĐT</b> đã đăng ký',
          'Mô tả sự cố, gửi ảnh nếu có',
          'Bấm <b>Gửi Admin</b> hoặc gõ /gui',
        ]),
        '',
        uiSection('Lệnh chính'),
        '/start — Bắt đầu lại',
        '/gui — Gửi Admin khi đã mô tả xong',
        '/trangthai — Xem ticket gần nhất',
        '/huy — Hủy phiên hiện tại',
        '/id — Chat ID &amp; User ID',
        '',
        uiTip('Không gửi mật khẩu, PIN, CCCD hay số tài khoản ngân hàng.'),
        isGroup ? '⚠️ <i>Trong nhóm, nội dung và SĐT có thể bị thành viên khác nhìn thấy.</i>' : '',
      ].filter(Boolean).join('\n'), {
        replyMarkup: {
          inline_keyboard: [
            [uiButton(branch ? `👤 Nhân viên · CN ${branch}` : '🚀 Bắt đầu báo lỗi', 'id:employee')],
          ],
        },
      });
      return;
    }
    await sendMessage(chatId, [
      uiHeader('❓ <b>HƯỚNG DẪN SỬ DỤNG</b>', 'Mọi thứ bạn cần trong 30 giây'),
      '',
      uiSection('Lệnh chính'),
      '/start — Bắt đầu báo lỗi',
      '/gui — Gửi Admin khi đã mô tả xong',
      '/trangthai — Xem ticket gần nhất',
      '/huy — Hủy phiên hiện tại',
      '/id — Chat ID &amp; User ID',
      '',
      uiSection('💡 Mẹo để AI chẩn đoán tốt hơn'),
      uiBullets([
        'Gửi ảnh chụp màn hình lỗi',
        'Nói rõ thao tác đang làm khi lỗi',
        'Ghi thời điểm và tài khoản gặp lỗi',
      ]),
      '',
      uiTip('Không gửi mật khẩu, PIN, CCCD hay số tài khoản ngân hàng.'),
      isGroup ? '⚠️ <i>Trong nhóm, nội dung và SĐT có thể bị thành viên khác nhìn thấy.</i>' : '',
    ].filter(Boolean).join('\n'), {
      replyMarkup: {
        inline_keyboard: [
          [uiButton('🚀 Bắt đầu báo lỗi', 'flow:new')],
          [uiButton('👤 Nhân viên', 'id:employee'), uiButton('🛡 Nội bộ', 'id:privileged')],
        ],
      },
    });
  }

  /** Thẻ trạng thái kênh thông báo vận hành (nhóm -1005948491887). */
  private async sendFeedStatusCard(chatId: string): Promise<void> {
    const stats = getHrFeedStats();
    const enabled = isHrFeedEnabled();
    const last = stats.lastSentAt
      ? formatTime(new Date(stats.lastSentAt).toISOString())
      : 'Chưa có';
    await sendMessage(chatId, [
      uiHeader('📊 <b>KÊNH THÔNG BÁO HR</b>', 'Trạng thái realtime'),
      '',
      uiCard([
        uiChip(enabled ? 'ok' : 'bad', enabled ? 'Đang hoạt động' : 'Đang tạm tắt'),
        `🏠 <b>Chat ID</b> · <code>${escapeHtml(getHrFeedChatId())}</code>`,
        `📨 <b>Đã gửi</b> · ${stats.sent}`,
        `❌ <b>Lỗi</b> · ${stats.failed}`,
        `⏳ <b>Hàng đợi</b> · ${stats.queued}`,
        `🕒 <b>Tin gần nhất</b> · ${escapeHtml(last)}`,
        stats.lastTitle ? `📝 ${escapeHtml(stats.lastTitle)}` : '',
        stats.lastError ? `⚠️ ${escapeHtml(stats.lastError)}` : '',
      ]),
      '',
      uiTip('Tin được giãn cách ~3 giây để tránh giới hạn Telegram.'),
    ].filter(Boolean).join('\n'), {
      replyMarkup: {
        inline_keyboard: [
          [uiButton('🔄 Làm mới', 'feed:status')],
          [uiButton('🧪 Gửi tin thử', 'feed:test'), uiButton('🆔 Chat ID', 'id:chat')],
        ],
      },
    });
  }

  private async sendCancelled(chatId: string): Promise<void> {
    const internal = isInternalGroup(chatId);
    await sendMessage(chatId, [
      uiHeader('🛑 <b>ĐÃ HỦY PHIÊN</b>', internal ? 'Không có yêu cầu nào được ghi nhận' : 'Không có thay đổi nào được gửi tới Admin'),
      '',
      internal ? 'Bạn có thể gõ yêu cầu mới để bot xử lý ngay.' : 'Bạn có thể bắt đầu lại bất cứ lúc nào.',
    ].join('\n'), {
      replyMarkup: { inline_keyboard: [[uiButton('🚀 Bắt đầu lại', 'flow:new')]] },
    });
  }

  /**
   * Trợ lý vận hành trong nhóm Nội bộ: HR/Admin/Giám đốc hỏi dữ liệu tuyển dụng
   * hoặc yêu cầu đặt lịch phỏng vấn bằng ngôn ngữ tự nhiên.
   *
   * Trả `true` khi đã xử lý (không chạy tiếp luồng báo lỗi).
   * Mặc định chỉ nhận tin được gọi tên/reply bot hoặc có từ khóa tuyển dụng,
   * để không chen ngang các tin báo lỗi phần mềm thông thường.
   */
  private async handleOpsAssistant(
    session: SupportSession,
    chatId: string,
    text: string,
    message: any,
    force = false,
  ): Promise<boolean> {
    const userText = String(text || '').trim();
    if (!userText) return false;

    const identity = this.identityOf(session);
    if (!identity || identity.kind !== 'PRIVILEGED') return false;
    if (!isOpsAssistantRole(identity.role)) return false;

    // Đang mô tả một ticket thật -> không chen ngang.
    const messages = Array.isArray(session.data.messages) ? session.data.messages as SupportMessage[] : [];
    const inTicket = session.state === 'IN_CONVERSATION'
      || (session.state === 'AWAIT_DESCRIPTION' && messages.length > 0);
    if (inTicket && !force) return false;

    // Câu hỏi nối tiếp ngay sau một lượt trợ lý vận hành (VD "còn ngày 5/12?")
    // vẫn được xử lý tiếp, trừ khi người dùng chuyển sang báo lỗi phần mềm.
    const opsLastAt = Number(session.data.ops_last_at || 0);
    const hasOpsContext = Array.isArray(session.data.ops_history)
      && session.data.ops_history.length > 0
      && opsLastAt > 0
      && Date.now() - opsLastAt < 2 * 3_600_000;
    const continueOps = hasOpsContext && !looksLikeBugReport(userText);
    if (!force && !isBotAddressed(message) && !looksLikeOpsRequest(userText) && !continueOps) return false;

    const listCandidates = this.employeesService.listCandidates;
    const scheduleInterview = this.employeesService.scheduleInterview;

    if (!isAiConfigured()) {
      await sendMessage(chatId, [
        uiHeader('🤖 <b>TRỢ LÝ VẬN HÀNH</b>', 'Chưa cấu hình AI'),
        '',
        uiCard(['Trợ lý AI chưa được cấu hình trên hệ thống. Vui lòng báo Admin bổ sung OPENAI_API_KEY.']),
      ].join('\n'));
      return true;
    }

    const todayVn = todayVnDate();
    const requesterName = String(session.data.sender_name || identity.full_name || roleLabel(identity.role));
    const empSvc: any = this.employeesService;
    const attendanceSvc: any = this.attendanceService;
    const schedulesSvc: any = this.schedulesService;
    const payrollSvc: any = this.payrollService;
    const salaryConfigSvc: any = this.salaryConfigService;
    const violationSvc: any = this.violation;
    const policySvc: any = this.policy;
    const executor = createOpsExecutor({
      employeesService: {
        listCandidates: () => (listCandidates
          ? listCandidates.call(this.employeesService)
          : Promise.reject(new Error('Tra cứu ứng viên chưa được cấu hình.'))),
        scheduleInterview: (submissionId, interviewDate, timeSlot, interviewerId) =>
          (scheduleInterview
            ? scheduleInterview.call(this.employeesService, submissionId, interviewDate, timeSlot, interviewerId)
            : Promise.reject(new Error('Đặt lịch phỏng vấn chưa được cấu hình.'))),
        listEmployees: () => empSvc.listEmployees('*'),
        getEmployee: (id: string) => empSvc.getEmployee(id),
      },
      attendanceService: attendanceSvc
        ? {
          listShiftCompletionBoard: (date: string, opts?: any) =>
            attendanceSvc.listShiftCompletionBoard(date, opts),
          listAdjustments: (branchId?: string, employeeId?: string) =>
            attendanceSvc.listAdjustments(branchId, employeeId),
          enrichAdjustmentsWithShift: (list: any[]) => attendanceSvc.enrichAdjustmentsWithShift(list),
          getEmployeeAttendance: (employeeId: string, date: string) =>
            attendanceSvc.getEmployeeAttendance(employeeId, date),
        }
        : undefined,
      schedulesService: schedulesSvc
        ? {
          getShiftsForWeek: (branchId: string, weekStartDate: string) =>
            schedulesSvc.getShiftsForWeek(branchId, weekStartDate),
          getEmployeeShifts: (employeeId: string, fromDate: string, toDate: string) =>
            schedulesSvc.getEmployeeShifts(employeeId, fromDate, toDate),
          listLeaves: (branchId?: string, employeeId?: string) =>
            schedulesSvc.listLeaves(branchId, employeeId),
        }
        : undefined,
      payrollService: payrollSvc
        ? {
          listRuns: () => payrollSvc.listRuns(),
          getWorkflowStatus: (period: string) => payrollSvc.getWorkflowStatus(period),
          getPeriodSlips: (period: string) => payrollSvc.getPeriodSlips(period),
          getEmployeePayslips: (employeeId: string) => payrollSvc.getEmployeePayslips(employeeId),
          getEmployeeAccounting: (period: string, employeeId: string) =>
            payrollSvc.getEmployeeAccounting(period, employeeId),
          getFinanceTimesheet: (period: string, branchScope?: string) =>
            payrollSvc.getFinanceTimesheet(period, branchScope || '*'),
        }
        : undefined,
      salaryConfigService: salaryConfigSvc
        ? {
          getAll: () => salaryConfigSvc.getAll(),
          getForEmployee: (employeeId: string) => salaryConfigSvc.getForEmployee(employeeId),
        }
        : undefined,
      violation: violationSvc
        ? {
          listTickets: (filter: any) => violationSvc.listTickets(filter),
          listRegulations: () => violationSvc.listRegulations(),
        }
        : undefined,
      policy: policySvc
        ? {
          list: () => policySvc.list(),
        }
        : undefined,
      context: {
        role: identity.role,
        requesterName,
        telegramUserId: String(session.data.telegram_user_id || ''),
        todayVn,
      },
      onScheduled: ({ candidate, date, time }) => {
        try {
          this.emitUpdate('candidates', {
            action: 'schedule-interview',
            id: candidate?.submission_id,
            source: 'telegram-ops',
          });
          notifyHrFeed({
            category: 'INTERVIEW',
            title: 'Lịch phỏng vấn mới (HR đặt qua Telegram)',
            person: {
              name: candidate?.full_name,
              code: candidate?.phone_normalized || candidate?.phone,
              branch: candidate?.branch_name || candidate?.preferred_branch_id,
            },
            lines: [
              `📅 Ngày: ${formatDateVn(date)}`,
              `🕘 Giờ: ${time}`,
              candidate?.apply_position ? `💼 Vị trí: ${candidate.apply_position}` : '',
            ],
            dedupeKey: `interview:${candidate?.submission_id || ''}:${date}:${time}`,
          });
        } catch { /* realtime/kênh thông báo là best-effort */ }
      },
    });

    const history = Array.isArray(session.data.ops_history)
      ? (session.data.ops_history as Array<{ role: 'user' | 'assistant'; content: string }>)
      : [];
    const systemPrompt = buildOpsSystemPrompt({
      role: identity.role,
      requesterName,
      telegramUserId: String(session.data.telegram_user_id || ''),
      todayVn,
    });

    await sendChatAction(chatId, 'typing').catch(() => undefined);
    let result: Awaited<ReturnType<typeof runOpsAgent>>;
    let offlineReply = false;
    try {
      result = await runOpsAgent({
        systemPrompt,
        history,
        userText,
        runTool: executor,
        tools: getOpsToolsForRole(identity.role),
      });
    } catch (err: any) {
      recordSupportError({ source: 'support.ops-assistant', message: err?.message || err });
      console.error('[support-bot] Ops AI error:', err?.message || err);
      const errorText = String(err?.message || err).slice(0, 500);
      // Báo vào nhóm Nội bộ để Admin cung cấp API key mới (chống spam 30 phút/lần).
      void notifyAiOutage({ source: 'OPS', error: errorText });
      // AI lỗi (hết hạn mức, quá tải, mất mạng, proxy...) -> vẫn trả lời câu hỏi
      // đơn giản bằng dữ liệu thật qua tool, không để người dùng bị chặn hoàn toàn.
      const offline = await tryOfflineOpsReply({ text: userText, todayVn, runTool: executor })
        .catch(() => null);
      if (!offline) {
        await recordSupportAudit({
          chat_id: chatId,
          chat_title: String(session.data.chat_title || ''),
          telegram_user_id: String(session.data.telegram_user_id || ''),
          telegram_username: String(session.data.telegram_username || ''),
          sender_name: requesterName,
          role: identity.role,
          action: 'OPS_REQUEST',
          request: userText.slice(0, 2000),
          result: `Lỗi xử lý: ${errorText}`,
        }).catch(() => undefined);
        const failureKind = classifyAiFailure(errorText);
        const aiHint = failureKind === 'quota'
          ? 'Trợ lý AI đã hết hạn mức hoặc bị giới hạn tần suất. Admin đã được thông báo để cập nhật API key/hạn mức.'
          : failureKind === 'config'
            ? 'Trợ lý AI chưa được cấu hình đúng. Admin đã được thông báo để kiểm tra API key.'
            : 'Trợ lý AI đang quá tải hoặc tạm gián đoạn. Admin đã được thông báo để kiểm tra.';
        await sendMessage(chatId, [
          uiHeader('🤖 <b>TRỢ LÝ VẬN HÀNH</b>', 'Tạm thời chưa xử lý được'),
          '',
          uiCard([aiHint, 'Bạn thử lại sau ít phút.']),
        ].join('\n'));
        return true;
      }
      result = offline;
      offlineReply = true;
    }

    session.data.ops_history = [
      ...history,
      { role: 'user', content: userText.slice(0, 2000) },
      { role: 'assistant', content: String(result.reply || '').slice(0, 4000) },
    ].slice(-12);
    session.data.ops_last_at = Date.now();
    await this.save(session);

    // Nhóm Nội bộ xử lý tự động: ghi lại ai yêu cầu gì + kết quả để đối chiếu.
    await recordSupportAudit({
      chat_id: chatId,
      chat_title: String(session.data.chat_title || ''),
      telegram_user_id: String(session.data.telegram_user_id || ''),
      telegram_username: String(session.data.telegram_username || ''),
      sender_name: requesterName,
      role: identity.role,
      action: 'OPS_REQUEST',
      request: userText.slice(0, 2000),
      result: String(result.reply || '').slice(0, 4000),
      tools_used: result.toolsUsed,
    }).catch(() => undefined);

    await sendMessage(chatId, [
      uiHeader('🤖 <b>TRỢ LÝ NGHIỆP VỤ</b>', 'Tra cứu theo đúng quyền chức vụ'),
      '',
      escapeHtml(result.reply),
      result.actions.length ? '' : null,
      result.actions.length
        ? uiTip('Lịch phỏng vấn vừa được cập nhật vào hệ thống.')
        : null,
      offlineReply
        ? uiTip('Trả lời nhanh từ dữ liệu hệ thống (AI đang tạm gián đoạn).')
        : null,
      uiTip(`Đã ghi lịch sử yêu cầu của ${escapeHtml(requesterName)} · ${escapeHtml(roleLabel(identity.role))}.`),
    ].filter(Boolean).join('\n'));
    return true;
  }

  private async handleMessage(message: any): Promise<void> {
    const chatId = String(message?.chat?.id || '');
    const chatType = String(message?.chat?.type || 'private');
    const userId = String(message?.from?.id || '');
    const username = String(message?.from?.username || '');
    const senderName = String(message?.from?.first_name || message?.from?.last_name || '').trim();
    const messageId = Number(message?.message_id || 0);
    const chatTitle = String(message?.chat?.title || '');
    if (!chatId) return;
    if (message?.from?.is_bot) return;

    const text = String(message?.text || message?.caption || '').trim();
    const photos: any[] = Array.isArray(message?.photo) ? message.photo : [];
    const group = isGroupChat(chatType);

    if (text.startsWith('/')) {
      const command = text.split(/\s+/)[0].toLowerCase().split('@')[0];
      // /id dùng để lấy Chat ID nhóm + User ID Admin khi cấu hình bot.
      if (command === '/id' || command === '/chatid' || command === '/whoami') {
        await this.sendChatInfo(chatId, chatType, userId, username, group);
        return;
      }
      // Kênh thông báo vận hành: chỉ có vài lệnh điều hướng, không mở phiên báo lỗi.
      if (isHrFeedGroup(chatId)) {
        if (command === '/start') {
          await this.sendWelcome(chatId, undefined, group, chatTitle);
          return;
        }
        if (command === '/help' || command === '/trogiup') {
          await this.sendHelp(chatId, group, chatTitle);
          return;
        }
        if (command === '/trangthai' || command === '/status' || command === '/kenh' || command === '/feed') {
          await this.sendFeedStatusCard(chatId);
          return;
        }
        await this.sendHelp(chatId, group, chatTitle);
        return;
      }
      if (command === '/kenh' || command === '/feed') {
        await this.sendFeedStatusCard(chatId);
        return;
      }
      if (group && !isAllowedSupportGroup(chatId)) {
        // Nhóm chưa cấu hình: chỉ trả lời lệnh trợ giúp để Admin biết cách bật.
        if (command === '/start' || command === '/help' || command === '/trogiup') {
          await sendMessage(chatId, [
            uiHeader('⚠️ <b>NHÓM CHƯA ĐƯỢC CẤU HÌNH</b>', 'Bot chưa nhận yêu cầu hỗ trợ tại đây'),
            '',
            uiCard([`💬 Chat ID · <code>${escapeHtml(chatId)}</code>`]),
            '',
            'Admin thêm Chat ID này vào <code>SUPPORT_SUPPORT_GROUP_IDS</code> (hoặc <code>SUPPORT_ADMIN_CHAT_IDS</code>) rồi khởi động lại backend.',
          ].join('\n'));
        }
        return;
      }
    } else if (group && !isAllowedSupportGroup(chatId)) {
      // Nhóm lạ: im lặng để bot không trả lời mọi nhóm mà nó được thêm vào.
      return;
    }

    // Kênh thông báo: im lặng với tin nhắn thường để không nhiễu kênh.
    if (group && isHrFeedGroup(chatId) && !isBotAddressed(message)) return;

    const sessionKey = supportSessionKey(chatId, chatType, userId);
    const session = await this.loadSession(sessionKey);
    // Nhóm nhân viên: chặn phiên xác minh chức vụ cũ (nếu có) tiếp tục chạy.
    if (group && isEmployeeOnlyGroup(chatId)
      && (session.state === 'AWAIT_PRIVILEGED_ROLE' || session.state === 'AWAIT_PRIVILEGED_CODE')) {
      await deleteSession(sessionKey);
      await this.sendWelcome(chatId, undefined, group, chatTitle);
      return;
    }
    // Nhóm chỉ nằm trong SUPPORT_ADMIN_CHAT_IDS (nhóm điều hành): chỉ trả lời
    // khi được gọi tên, reply bot hoặc đang có phiên dở dang — tránh bot
    // chen ngang mọi tin nhắn trao đổi của Admin.
    if (group && !getSupportGroupIds().includes(chatId) && !isInternalGroup(chatId)) {
      const active = session.state !== 'IDLE' && session.state !== 'DONE';
      if (!active && !isBotAddressed(message)) return;
    }
    session.data.target_chat_id = chatId;
    session.data.chat_type = chatType;
    session.data.chat_title = chatTitle || session.data.chat_title || '';
    session.data.telegram_user_id = userId || session.data.telegram_user_id || '';
    session.data.telegram_username = username || session.data.telegram_username || '';
    session.data.sender_name = senderName || session.data.sender_name || '';

    if (text.startsWith('/')) {
      const command = text.split(/\s+/)[0].toLowerCase().split('@')[0];
      if (command === '/start') {
        const fresh = freshSession(sessionKey);
        fresh.data.target_chat_id = chatId;
        fresh.data.chat_type = chatType;
        fresh.data.chat_title = chatTitle;
        fresh.data.telegram_user_id = userId;
        fresh.data.telegram_username = username;
        fresh.data.sender_name = senderName;
        await this.save(fresh);
        await this.sendWelcome(chatId, undefined, group, chatTitle);
        return;
      }
      if (command === '/huy' || command === '/cancel') {
        await deleteSession(sessionKey);
        await this.sendCancelled(chatId);
        return;
      }
      if (command === '/help' || command === '/trogiup') {
        await this.sendHelp(chatId, group, chatTitle);
        return;
      }
      if (command === '/gui' || command === '/send') {
        if (session.state === 'IN_CONVERSATION' || session.state === 'AWAIT_DESCRIPTION') {
          await this.finalizeTicket(session, chatId, true);
        } else {
          const internalGroup = isInternalGroup(chatId);
          await sendMessage(chatId, [
            uiHeader('📭 <b>CHƯA CÓ NỘI DUNG ĐỂ GỬI</b>', internalGroup ? 'Hãy mô tả yêu cầu trước' : 'Hãy mô tả lỗi trước khi gửi Admin'),
            '',
            internalGroup
              ? 'Bạn mô tả yêu cầu hoặc gửi ảnh, rồi gõ /gui để hệ thống xử lý.'
              : 'Bạn mô tả lỗi hoặc gửi ảnh chụp màn hình, rồi gõ /gui.',
          ].join('\n'), {
            replyMarkup: { inline_keyboard: [[uiButton('🚀 Bắt đầu báo lỗi', 'flow:new')]] },
          });
        }
        return;
      }
      if (command === '/trangthai' || command === '/status') {
        const ticketId = String(session.data?.last_ticket_id || '');
        if (!ticketId) {
          await sendMessage(chatId, [
            uiHeader('🎫 <b>CHƯA CÓ TICKET</b>', 'Bạn chưa gửi yêu cầu nào'),
            '',
            'Bấm nút bên dưới để bắt đầu báo lỗi.',
          ].join('\n'), {
            replyMarkup: { inline_keyboard: [[uiButton('🚀 Báo lỗi ngay', 'flow:new')]] },
          });
          return;
        }
        await this.sendStatusCard(chatId, ticketId);
        return;
      }
      if (command === '/lichsu' || command === '/audit' || command === '/history') {
        // Chỉ nhóm Nội bộ mới có nhật ký xử lý tự động; nhóm khác xem ticket gần nhất.
        if (isInternalGroup(chatId)) {
          await this.sendAuditHistory(chatId, 10);
        } else {
          await this.sendHelp(chatId, group, chatTitle);
        }
        return;
      }
      // Hỏi trợ lý vận hành (ứng viên, lịch PV...) — buộc chạy kể cả khi
      // câu hỏi không chứa từ khóa nhận diện.
      if (command === '/hoi' || command === '/ask' || command === '/hoiuv'
        || command === '/yeucau' || command === '/xuly') {
        const question = text.replace(/^\/\S+\s*/, '').trim();
        if (!question) {
          await sendMessage(chatId, [
            uiHeader('🤖 <b>HỎI TRỢ LÝ NGHIỆP VỤ</b>', 'Ví dụ cách dùng'),
            '',
            uiBullets([
              'Tuyển dụng: /hoi bao nhiêu ứng viên đăng ký hôm nay?',
              'Tuyển dụng: /hoi đặt lịch PV cho UV A ngày 10/12/2026 lúc 14h00',
              'Nhân sự: /hoi danh sách nhân viên thử việc chi nhánh CN130',
              'Chấm công: /hoi hôm nay ai đi trễ?',
              'Lịch: /hoi lịch làm việc tuần này chi nhánh CN130',
              'Lương: /hoi tổng lương tháng 11 đã tính chưa?',
              'Vi phạm: /hoi phiếu vi phạm tháng 11',
            ]),
            '',
            uiTip('Có thể dùng /yeucau hoặc /xuly thay cho /hoi.'),
            '',
            uiTip('Chỉ Admin · HR · Kế toán · Giám đốc đã xác minh PIN mới dùng được; mỗi chức vụ chỉ xem đúng phân hệ của mình.'),
          ].join('\n'));
          return;
        }
        const handled = await this.handleOpsAssistant(session, chatId, question, message, true);
        if (!handled) {
          await sendMessage(chatId, [
            uiHeader('🔒 <b>CẦN XÁC MINH NỘI BỘ</b>', 'Trợ lý nghiệp vụ dành cho Admin · HR · Kế toán · Giám đốc'),
            '',
            'Bấm nút bên dưới để xác minh chức vụ và mã PIN trước khi hỏi dữ liệu nghiệp vụ.',
          ].join('\n'), {
            replyMarkup: { inline_keyboard: [[uiButton('🛡 Xác minh nội bộ', 'id:privileged')]] },
          });
        }
        return;
      }
      // Chuyển sang luồng báo lỗi phần mềm (kể cả khi câu vừa gửi trông giống
      // câu hỏi tuyển dụng).
      if (command === '/baoloi' || command === '/su co' || command === '/suco') {
        const identity = this.identityOf(session);
        if (!identity) {
          await sendMessage(chatId, [
            uiHeader('🔒 <b>CẦN XÁC MINH DANH TÍNH</b>', 'Trước khi báo lỗi'),
            '',
            'Bấm nút bên dưới để xác minh, sau đó mô tả sự cố.',
          ].join('\n'), {
            replyMarkup: { inline_keyboard: [[uiButton('🛡 Xác minh nội bộ', 'id:privileged')]] },
          });
          return;
        }
        session.state = 'AWAIT_DESCRIPTION';
        session.data.messages = [];
        session.data.attachments = [];
        session.data.user_turns = 0;
        session.data.draft_id = ticketCode();
        session.data.ops_history = [];
        session.data.ops_last_at = 0;
        await this.save(session);
        await sendMessage(chatId, [
          uiHeader('🛠 <b>BÁO LỖI PHẦN MỀM</b>', 'Mô tả sự cố bạn đang gặp'),
          '',
          'Bạn gửi mô tả lỗi, kèm <b>ảnh chụp màn hình</b> nếu có.',
          isInternalGroup(chatId)
            ? 'Khi đã đủ thông tin, gõ /gui — hệ thống xử lý tự động, không cần Admin duyệt.'
            : 'Khi đã đủ thông tin, gõ /gui để chuyển Admin duyệt.',
        ].join('\n'), {
          replyMarkup: { inline_keyboard: [[uiButton('✖️ Hủy', 'flow:cancel')]] },
        });
        return;
      }
      await sendMessage(chatId, [
        uiHeader('❔ <b>LỆNH CHƯA HỖ TRỢ</b>'),
        '',
        'Gõ /help để xem hướng dẫn, hoặc /start để bắt đầu báo lỗi.',
      ].join('\n'), {
        replyMarkup: {
          inline_keyboard: [
            [uiButton('❓ Trợ giúp', 'help:main')],
            [uiButton('🚀 Bắt đầu', 'flow:new')],
          ],
        },
      });
      return;
    }

    if (session.state === 'AWAIT_ADJUSTMENT_PIN') {
      await this.handleAdjustmentPin(session, chatId, text, messageId);
      return;
    }

    if (session.state === 'AWAIT_ADJUSTMENT_REJECT_REASON') {
      await this.handleAdjustmentRejectReason(session, chatId, text);
      return;
    }

    // Nhóm Nội bộ: HR/Admin/Giám đốc hỏi dữ liệu tuyển dụng hoặc đặt lịch PV
    // bằng ngôn ngữ tự nhiên. Ảnh được nhường cho luồng báo lỗi (bằng chứng).
    // Chỉ chạy ở trạng thái hội thoại thường, không chen vào lúc chờ PIN/lý do.
    const opsEligibleState = session.state === 'IDLE'
      || session.state === 'DONE'
      || session.state === 'AWAIT_DESCRIPTION'
      || session.state === 'IN_CONVERSATION';
    if (group && isInternalGroup(chatId) && !photos.length && opsEligibleState) {
      const handled = await this.handleOpsAssistant(session, chatId, text, message);
      if (handled) return;
    }

    if (session.state === 'IDLE' || session.state === 'DONE') {
      const identity = this.identityOf(session);
      const internalGroup = isInternalGroup(chatId);
      const canReport = identity && (internalGroup ? identity.kind === 'PRIVILEGED' : true);
      if (canReport && (text || photos.length)) {
        session.state = 'IN_CONVERSATION';
        session.data.messages = [];
        session.data.attachments = [];
        session.data.draft_id = ticketCode();
        session.data.user_turns = 0;
        await this.save(session);
        await this.handleIssueInput(session, chatId, text, photos);
        return;
      }
      if (internalGroup || isEmployeeOnlyGroup(chatId)) {
        await this.sendWelcome(chatId, undefined, group, chatTitle);
        return;
      }
      await this.sendWelcome(chatId, [
        uiHeader('👋 <b>BẠN CẦN HỖ TRỢ SỰ CỐ NÀO?</b>', 'Chọn vai trò để bắt đầu'),
        '',
        uiCard(['Mình sẽ xác minh danh tính trước khi ghi nhận lỗi.']),
      ].join('\n'), group);
      return;
    }

    if (session.state === 'AWAIT_EMPLOYEE_CODE') {
      const code = normalizeEmployeeCode(text);
      if (!code || code.length < 4) {
        await sendMessage(chatId, [
          uiHeader('⚠️ <b>MÃ NV CHƯA ĐÚNG</b>', 'Bước 1/3 · Danh tính'),
          '',
          uiSteps(1, 3, 'Danh tính'),
          '',
          'Bạn nhập lại giúp mình.',
          'Ví dụ: <code>UBM_NV000001</code> hoặc <code>000001</code>',
        ].join('\n'));
        return;
      }
      session.data.employee_code_input = code;
      session.state = 'AWAIT_EMPLOYEE_PHONE';
      await this.save(session);
      await sendMessage(chatId, [
        uiHeader('📞 <b>XÁC MINH SỐ ĐIỆN THOẠI</b>', 'Bước 2/3 · Danh tính'),
        '',
        uiSteps(2, 3, 'Danh tính'),
        '',
        uiCard([`✅ Đã nhận mã <b>${escapeHtml(code)}</b>`]),
        '',
        'Nhập <b>số điện thoại</b> đã đăng ký với công ty.',
        'Ví dụ: <code>0901234567</code>',
        this.privacyNote(session),
      ].filter(Boolean).join('\n'));
      return;
    }

    if (session.state === 'AWAIT_EMPLOYEE_PHONE') {
      await this.handleEmployeePhone(session, chatId, text);
      return;
    }

    if (session.state === 'AWAIT_PRIVILEGED_ROLE') {
      const role = roleFromLabel(text);
      if (!role) {
        await this.askPrivilegedRole(chatId, 'Mình chưa nhận ra chức vụ. Bạn chọn lại giúp mình.');
        return;
      }
      await this.handlePrivilegedRole(session, chatId, role);
      return;
    }

    if (session.state === 'AWAIT_PRIVILEGED_CODE') {
      await this.handlePrivilegedCode(session, chatId, text, messageId);
      return;
    }

    if (session.state === 'AWAIT_DESCRIPTION' || session.state === 'IN_CONVERSATION') {
      await this.handleIssueInput(session, chatId, text, photos);
      return;
    }

    if (session.state === 'AWAIT_REJECT_REASON') {
      await this.handleRejectReason(session, chatId, text);
      return;
    }

    await this.sendWelcome(chatId, undefined, group, chatTitle);
  }

  private async askPrivilegedRole(chatId: string, prefix: string): Promise<void> {
    const rows = [];
    for (let i = 0; i < ROLE_OPTIONS.length; i += 2) {
      rows.push(ROLE_OPTIONS.slice(i, i + 2).map(option => ({
        text: roleButtonLabel(option.role),
        callback_data: `role:${option.role}`,
      })));
    }
    rows.push([uiButton('✖️ Hủy', 'flow:cancel')]);
    await sendMessage(chatId, [
      uiHeader('🛡 <b>XÁC MINH CHỨC VỤ</b>', 'Admin · HR · Kế toán · Giám đốc'),
      '',
      ...(prefix ? [prefix, ''] : []),
      uiSteps(1, 3, 'Chọn chức vụ'),
      '',
      '👇 <b>Chọn đúng chức vụ của bạn</b>',
      uiTip('Sau khi chọn, bạn nhập mã PIN tương ứng.'),
    ].join('\n'), { replyMarkup: { inline_keyboard: rows } });
  }

  private mentionOf(userId: string, name?: string, fallback = 'bạn'): string {
    const label = escapeHtml(String(name || fallback).slice(0, 40));
    return userId ? `<a href="tg://user?id=${escapeHtml(userId)}">${label}</a>` : label;
  }

  private callbackSessionKey(query: any): string {
    const chatId = String(query?.message?.chat?.id || '');
    const chatType = String(query?.message?.chat?.type || 'private');
    const userId = String(query?.from?.id || '');
    return supportSessionKey(chatId, chatType, userId);
  }

  private async handleCallback(query: any): Promise<void> {
    const data = String(query?.data || '');
    const chatId = String(query?.message?.chat?.id || '');
    const chatType = String(query?.message?.chat?.type || 'private');
    const callbackId = String(query?.id || '');
    const from = query?.from || {};
    const userId = String(from.id || '');
    const username = String(from.username || '');
    const fullName = String(from.first_name || from.last_name || '').trim();
    const group = isGroupChat(chatType);
    const chatTitle = String(query?.message?.chat?.title || '');
    const sessionKey = this.callbackSessionKey(query);

    if (!chatId) return;

    if (group && !isAllowedSupportGroup(chatId)) {
      await answerCallbackQuery(callbackId, 'Nhóm này chưa được cấu hình nhận hỗ trợ');
      return;
    }

    if (data === 'feed:status') {
      await answerCallbackQuery(callbackId, 'Đang tải trạng thái kênh');
      await this.sendFeedStatusCard(chatId);
      return;
    }

    if (data === 'feed:test') {
      const allowed = await this.isAdminActor(chatId, chatType, userId);
      if (!allowed) {
        await answerCallbackQuery(callbackId, 'Chỉ Admin/Giám đốc được gửi tin thử');
        return;
      }
      await answerCallbackQuery(callbackId, 'Đang gửi tin thử...');
      const result = await sendHrFeedTest();
      await sendMessage(chatId, [
        uiHeader(
          result.ok ? '🧪 <b>ĐÃ GỬI TIN THỬ</b>' : '❌ <b>GỬI TIN THỬ THẤT BẠI</b>',
          result.ok ? 'Kênh thông báo hoạt động bình thường' : 'Kiểm tra lại cấu hình bot',
        ),
        '',
        uiCard([
          uiChip(result.ok ? 'ok' : 'bad', result.ok ? 'Thành công' : 'Thất bại'),
          result.ok ? '' : escapeHtml(result.description || 'Không rõ nguyên nhân'),
          result.ok ? `🏠 <code>${escapeHtml(getHrFeedChatId())}</code>` : '',
        ]),
      ].filter(Boolean).join('\n'));
      return;
    }

    if (data === 'id:employee') {
      if (isInternalGroup(chatId)) {
        await answerCallbackQuery(callbackId, 'Nhóm Nội bộ chỉ dành cho Admin/HR/Kế toán/Giám đốc');
        await sendMessage(chatId, [
          uiHeader('⛔ <b>KHÔNG ĐÚNG NHÓM</b>', 'Nhóm Nội bộ'),
          '',
          uiCard([
            'Nhóm này chỉ hỗ trợ <b>Admin · HR · Kế toán · Giám đốc</b>.',
            'Nhân viên vui lòng báo lỗi tại nhóm hỗ trợ chung.',
          ]),
        ].join('\n'));
        return;
      }
      await answerCallbackQuery(callbackId, 'Nhập Mã NV và SĐT để xác minh');
      const session = freshSession(sessionKey);
      session.state = 'AWAIT_EMPLOYEE_CODE';
      session.data.target_chat_id = chatId;
      session.data.chat_type = chatType;
      session.data.chat_title = chatTitle;
      session.data.telegram_user_id = userId;
      session.data.telegram_username = username;
      session.data.sender_name = fullName;
      await this.save(session);
      await sendMessage(chatId, [
        uiHeader('👤 <b>XÁC MINH NHÂN VIÊN</b>', 'Bảo mật thông tin trước khi ghi nhận lỗi'),
        '',
        ...(group ? [this.mentionOf(userId, fullName), ''] : []),
        uiSteps(1, 3, 'Danh tính'),
        '',
        uiSection('Nhập Mã nhân viên'),
        'Ví dụ: <code>UBM_NV000001</code> hoặc <code>000001</code>',
        '',
        uiTip('Mã NV và SĐT phải khớp với hồ sơ nhân sự của công ty.'),
      ].join('\n'), {
        replyMarkup: { inline_keyboard: [[uiButton('✖️ Hủy', 'flow:cancel')]] },
      });
      return;
    }

    if (data === 'id:privileged') {
      if (isEmployeeOnlyGroup(chatId)) {
        await answerCallbackQuery(callbackId, 'Nhóm này chỉ dành cho nhân viên');
        await sendMessage(chatId, [
          uiHeader('⛔ <b>NHÓM NHÂN VIÊN</b>', 'Chỉ dành cho nhân viên cửa hàng'),
          '',
          uiCard([
            'Nhóm này không dùng xác minh Admin/HR/Kế toán/Giám đốc.',
            'Vui lòng bấm <b>Tôi là nhân viên</b> để báo lỗi.',
          ]),
        ].join('\n'), {
          replyMarkup: { inline_keyboard: [[uiButton('👤 Tôi là nhân viên', 'id:employee')]] },
        });
        return;
      }
      await answerCallbackQuery(callbackId, 'Chọn chức vụ');
      const session = freshSession(sessionKey);
      session.state = 'AWAIT_PRIVILEGED_ROLE';
      session.data.target_chat_id = chatId;
      session.data.chat_type = chatType;
      session.data.chat_title = chatTitle;
      session.data.telegram_user_id = userId;
      session.data.telegram_username = username;
      session.data.sender_name = fullName;
      await this.save(session);
      await this.askPrivilegedRole(chatId, group ? this.mentionOf(userId, fullName) : '');
      return;
    }

    if (data === 'id:chat') {
      await answerCallbackQuery(callbackId, '');
      await this.sendChatInfo(chatId, chatType, userId, username, group);
      return;
    }

    if (data === 'help:main') {
      await answerCallbackQuery(callbackId, '');
      await this.sendHelp(chatId, group, chatTitle);
      return;
    }

    if (data === 'audit:list') {
      await answerCallbackQuery(callbackId, 'Đang tải lịch sử');
      await this.sendAuditHistory(chatId, 10);
      return;
    }

    if (data === 'flow:new') {
      await answerCallbackQuery(callbackId, 'Bắt đầu phiên mới');
      const session = freshSession(sessionKey);
      session.data.target_chat_id = chatId;
      session.data.chat_type = chatType;
      session.data.chat_title = chatTitle;
      session.data.telegram_user_id = userId;
      session.data.telegram_username = username;
      session.data.sender_name = fullName;
      await this.save(session);
      await this.sendWelcome(chatId, undefined, group, chatTitle);
      return;
    }

    if (data === 'flow:cancel') {
      await answerCallbackQuery(callbackId, 'Đã hủy');
      await deleteSession(sessionKey);
      await this.sendCancelled(chatId);
      return;
    }

    if (data === 'flow:send') {
      const session = await this.loadSession(sessionKey);
      if (session.state === 'AWAIT_DESCRIPTION' || session.state === 'IN_CONVERSATION') {
        await answerCallbackQuery(callbackId, 'Đang gửi Admin...');
        await this.finalizeTicket(session, chatId, true);
      } else {
        await answerCallbackQuery(callbackId, 'Chưa có nội dung để gửi');
        await sendMessage(chatId, [
          uiHeader('📭 <b>CHƯA CÓ NỘI DUNG</b>', 'Chưa thể gửi Admin'),
          '',
          'Hãy mô tả lỗi hoặc gửi ảnh chụp màn hình trước.',
        ].join('\n'), {
          replyMarkup: { inline_keyboard: [[uiButton('🚀 Bắt đầu báo lỗi', 'flow:new')]] },
        });
      }
      return;
    }

    if (data === 'flow:more') {
      await answerCallbackQuery(callbackId, 'Gửi ảnh hoặc mô tả thêm vào chat');
      return;
    }

    if (data.startsWith('ticket:status:')) {
      await answerCallbackQuery(callbackId, 'Đang cập nhật');
      await this.sendStatusCard(chatId, data.slice('ticket:status:'.length));
      return;
    }

    if (data.startsWith('role:')) {
      if (isEmployeeOnlyGroup(chatId)) {
        await answerCallbackQuery(callbackId, 'Nhóm này chỉ dành cho nhân viên');
        return;
      }
      const session = await this.loadSession(sessionKey);
      if (session.state !== 'AWAIT_PRIVILEGED_ROLE' && session.state !== 'AWAIT_PRIVILEGED_CODE') {
        await answerCallbackQuery(callbackId, 'Phiên đã hết, gõ /start để bắt đầu lại');
        return;
      }
      const role = data.slice('role:'.length);
      if (!isPrivilegedRole(role)) {
        await answerCallbackQuery(callbackId, 'Chức vụ không hợp lệ');
        return;
      }
      await answerCallbackQuery(callbackId, `Đã chọn ${roleLabel(role)}`);
      await this.handlePrivilegedRole(session, chatId, role);
      return;
    }

    if (data.startsWith('adj:')) {
      await this.handleAdjustmentCallback(query, data);
      return;
    }

    if (data.startsWith('dec:')) {
      const [, action, ticketId] = data.split(':');
      if (!ticketId) {
        await answerCallbackQuery(callbackId, 'Thiếu mã yêu cầu');
        return;
      }
      if (action === 'detail') {
        await answerCallbackQuery(callbackId, 'Đang tải chi tiết');
        await this.sendTicketDetail(chatId, ticketId);
        return;
      }
      const allowed = await this.isAdminActor(chatId, chatType, userId);
      if (!allowed) {
        await answerCallbackQuery(callbackId, 'Chỉ Admin/Giám đốc đã xác minh mới được duyệt.');
        return;
      }
      if (action === 'approve') {
        await answerCallbackQuery(callbackId, 'Đang duyệt và tạo PR...');
        try {
          const ticket = await this.approveTicket(ticketId, chatId, '', 'telegram');
          await sendMessage(chatId, [
            uiHeader('✅ <b>ĐÃ DUYỆT YÊU CẦU</b>', `Mã · <code>${escapeHtml(ticketId)}</code>`),
            '',
            uiCard([
              uiChip('ok', 'Admin đã phê duyệt'),
              `👤 ${this.mentionOf(userId, fullName, 'Admin')}`,
              ticket?.github_pr_url ? `🔗 ${escapeHtml(ticket.github_pr_url)}` : '',
            ]),
            ticket?.github_pr_url
              ? `\n${uiTip('Admin vào GitHub kiểm tra và merge vào nhánh <code>vps</code> để phát hành.')}`
              : `\n${uiTip('GitHub chưa cấu hình nên chưa tạo PR — xem tab Sự cố &amp; AI trên web quản trị.')}`,
          ].filter(Boolean).join('\n'));
          // Bỏ nút trên thẻ cũ để tránh bấm duyệt lặp.
          const messageId = Number(query?.message?.message_id || 0);
          if (messageId) {
            await this.clearTelegramCardKeyboard(chatId, messageId);
          }
        } catch (err: any) {
          await sendMessage(chatId, [
            uiHeader('❌ <b>KHÔNG DUYỆT ĐƯỢC</b>'),
            '',
            uiCard([escapeHtml(err?.message || String(err))]),
          ].join('\n'));
        }
        return;
      }
      if (action === 'reject') {
        await answerCallbackQuery(callbackId, 'Nhập lý do từ chối');
        const session = await this.loadSession(sessionKey);
        session.state = 'AWAIT_REJECT_REASON';
        session.data.reject_ticket_id = ticketId;
        // Nhớ đúng thẻ vừa bấm để gỡ nút sau khi nhập xong lý do (kể cả khi bot restart).
        session.data.reject_card_chat_id = chatId;
        session.data.reject_card_message_id = Number(query?.message?.message_id || 0);
        await this.save(session);
        await sendMessage(chatId, [
          uiHeader('📝 <b>LÝ DO TỪ CHỐI</b>', `Mã · <code>${escapeHtml(ticketId)}</code>`),
          '',
          uiCard([
            `👤 ${this.mentionOf(userId, fullName, 'Admin')}`,
            'Lý do sẽ được gửi lại cho người báo.',
          ]),
          '',
          'Nhập <b>lý do từ chối</b> vào chat.',
        ].join('\n'), {
          replyMarkup: { inline_keyboard: [[uiButton('✖️ Bỏ qua', 'flow:cancel')]] },
        });
        return;
      }
      await answerCallbackQuery(callbackId, 'Thao tác không hợp lệ');
      return;
    }

    await answerCallbackQuery(callbackId, '');
  }

  // ---------------------------------------------------------------------------
  // Phiếu điều chỉnh công: thông báo nhóm Nội bộ + duyệt bằng PIN trên Telegram
  // ---------------------------------------------------------------------------

  /** Tra phiếu mới nhất theo ID + gắn thông tin ca để thẻ hiển thị đủ ngày/ca. */
  private async getAdjustmentById(adjId: string): Promise<any | null> {
    const id = String(adjId || '').trim();
    const svc = this.attendanceService;
    if (!id || !svc) return null;
    const all = await svc.listAdjustments().catch(() => [] as any[]);
    const found = (all || []).find((a: any) => String(a?.adjustment_id || '') === id) || null;
    if (!found) return null;
    return this.enrichAdjustment(found);
  }

  private async enrichAdjustment(adj: any): Promise<any> {
    const svc = this.attendanceService;
    if (!adj || !svc?.enrichAdjustmentsWithShift) return adj;
    try {
      const [enriched] = await svc.enrichAdjustmentsWithShift([adj]);
      return enriched || adj;
    } catch {
      return adj;
    }
  }

  /** Lấy hồ sơ nhân viên + tên chi nhánh để thẻ phiếu hiển thị đủ, dễ đọc. */
  private async resolveAdjustmentEmployee(adj: any): Promise<any | null> {
    const employeeId = String(adj?.employee_id || '');
    if (!employeeId) return null;
    const emp: any = await this.employeesService.getEmployee(employeeId).catch(() => null);
    if (!emp) return null;
    if (emp.branch_name) return emp;
    const branchId = String(adj?.branch_id || emp.default_branch_id || emp.branch_id || '');
    if (!branchId) return emp;
    try {
      const branchRows = await Promise.resolve(this.adapter?.getBranches?.()).catch(() => []);
      const branches: any[] = Array.isArray(branchRows) ? branchRows : [];
      const found = (branches || []).find((b: any) =>
        String(b?.id || b?.branch_id || '') === branchId
      );
      if (found) {
        return {
          ...emp,
          branch_name: String(found.name || found.branch_name || found.title || branchId),
        };
      }
    } catch { /* danh mục chi nhánh lỗi: vẫn hiện mã */ }
    return emp;
  }

  /** Đọc ảnh bằng chứng: inline -> đĩa -> Drive (cùng thứ tự với route web). */
  private async readAdjustmentPhoto(adj: AdjustmentLike | null): Promise<{ buffer: Buffer; mimeType: string } | null> {
    if (!adj) return null;
    const inline = String((adj as any)?.evidence_photo || '');
    if (inline.startsWith('data:image/')) {
      const match = inline.match(/^data:(image\/[\w+.-]+);base64,(.*)$/s);
      if (match) {
        const buffer = Buffer.from(match[2], 'base64');
        if (buffer.length) return { buffer, mimeType: match[1] };
      }
    }
    const disk = readAdjustmentPhotoDisk(String(adj?.adjustment_id || ''));
    if (disk) return disk;
    const driveId = String(adj?.evidence_drive_id || '');
    if (driveId && !driveId.startsWith('DRV_') && !driveId.startsWith('INLINE_')) {
      const syncService = (this.adapter as any)?.syncService;
      const driveService = (this.adapter as any)?.drive;
      try {
        if (syncService?.downloadDriveFile) return await syncService.downloadDriveFile(driveId);
        if (driveService?.downloadFile) return await driveService.downloadFile(driveId);
      } catch { /* không có ảnh cũng không chặn thẻ phiếu */ }
    }
    return null;
  }

  private async sendAdjustmentPhotoBuffer(
    chatId: string,
    adj: AdjustmentLike,
    photo: { buffer: Buffer; mimeType: string },
  ): Promise<void> {
    try {
      if (!photo?.buffer?.length) return;
      await sendPhotoBuffer(
        chatId,
        photo.buffer,
        `adjustment_${String(adj?.adjustment_id || 'photo')}.jpg`,
        `📸 <b>Ảnh bằng chứng</b> · <code>${escapeHtml(adj?.adjustment_id || '')}</code>`,
        photo.mimeType,
      );
    } catch { /* ảnh lỗi không chặn thẻ chính */ }
  }

  /** Gửi thẻ phiếu đầy đủ trường + nút duyệt/từ chối (+ ảnh nếu có). */
  private async sendAdjustmentCard(
    chatId: string,
    adj: AdjustmentLike,
    employee?: EmployeeLike | null,
    options: { withButtons?: boolean; withPhoto?: boolean } = {},
  ) {
    // Đọc ảnh trước khi dựng thẻ để trường "Bằng chứng" phản ánh đúng thực tế
    // (ảnh có thể chỉ còn trên đĩa/Drive với mã DRV_LOCAL_*).
    const photo = options.withPhoto === false ? null : await this.readAdjustmentPhoto(adj);
    const cardAdj: AdjustmentLike = { ...adj, has_photo: Boolean(photo?.buffer?.length) };
    // Phiếu đã duyệt/từ chối thì KHÔNG bao giờ hiện lại nút thao tác.
    const pending = String(adj?.status || 'PENDING').toUpperCase() === 'PENDING';
    const withButtons = options.withButtons !== false && pending;
    const text = formatAdjustmentCard(cardAdj, employee);
    const sent = await sendMessage(chatId, text, {
      ...(withButtons ? { replyMarkup: buildAdjustmentKeyboard(String(adj?.adjustment_id || '')) } : {}),
    });
    if (withButtons) {
      this.rememberAdjustmentCard(
        String(adj?.adjustment_id || ''),
        chatId,
        Number(sent?.result?.message_id || 0),
      );
    }
    if (photo) await this.sendAdjustmentPhotoBuffer(chatId, adj, photo);
    return sent;
  }

  /** Ghi nhớ thẻ phiếu vừa gửi để sau này gỡ nút ở đúng chat + message. */
  private rememberAdjustmentCard(adjId: string, chatId: string, messageId: number): void {
    const id = String(adjId || '').trim();
    const mid = Number(messageId) || 0;
    if (!id || !mid) return;
    const refs = this.adjustmentCards.get(id) || [];
    if (!refs.some(ref => ref.chatId === String(chatId) && ref.messageId === mid)) {
      refs.push({ chatId: String(chatId), messageId: mid });
    }
    if (refs.length > MAX_CARD_REFS_PER_ITEM) refs.splice(0, refs.length - MAX_CARD_REFS_PER_ITEM);
    this.adjustmentCards.set(id, refs);
    while (this.adjustmentCards.size > MAX_TRACKED_CARDS) {
      const oldest = this.adjustmentCards.keys().next().value;
      if (!oldest) break;
      this.adjustmentCards.delete(oldest);
    }
  }

  /** Gỡ bàn phím khỏi thẻ; nếu Telegram không cho sửa thì xóa thẻ cũ để nút không còn bấm được. */
  private async clearTelegramCardKeyboard(
    chatId: string,
    messageId: number,
  ): Promise<'edited' | 'deleted' | false> {
    const mid = Number(messageId) || 0;
    if (!chatId || !mid) return false;
    const cleared = await editMessageReplyMarkup(chatId, mid).catch(() => ({ ok: false } as any));
    if (cleared.ok) return 'edited';
    // Bàn phím đã được gỡ trước đó (Telegram báo "message is not modified").
    if (/not modified/i.test(String((cleared as any)?.description || ''))) return 'edited';
    const deleted = await deleteMessage(chatId, mid).catch(() => ({ ok: false } as any));
    return deleted.ok ? 'deleted' : false;
  }

  /**
   * Phiếu đã xử lý: gỡ nút Duyệt/Từ chối trên TẤT CẢ thẻ đã gửi (mọi nhóm Nội bộ)
   * và đổi nội dung thẻ sang trạng thái mới để HR nhìn là biết phiếu đã duyệt/chưa.
   * Dùng chung cho cả duyệt qua Telegram lẫn duyệt trên web.
   */
  async retireAdjustmentCards(
    adjustmentId: string,
    options: { skipChatId?: string; skipMessageId?: number } = {},
  ): Promise<void> {
    if (!isTelegramConfigured()) return;
    const adjId = String(adjustmentId || '').trim();
    if (!adjId) return;
    const refs = this.adjustmentCards.get(adjId) || [];
    if (!refs.length) return;
    const adj = await this.getAdjustmentById(adjId).catch(() => null);
    const status = String(adj?.status || '').toUpperCase();
    // Chỉ gỡ nút khi phiếu đã có kết quả cuối; phiếu còn chờ thì giữ nguyên.
    if (status !== 'APPROVED' && status !== 'REJECTED') return;
    const employee = await this.resolveAdjustmentEmployee(adj).catch(() => null);
    const text = formatAdjustmentCard(adj, employee);
    const skipChatId = String(options.skipChatId || '');
    const skipMessageId = Number(options.skipMessageId || 0);
    await Promise.allSettled(refs.map(async ref => {
      if (skipChatId && ref.chatId === skipChatId && skipMessageId && ref.messageId === skipMessageId) return;
      // reply_markup rỗng: Telegram gỡ hẳn bàn phím Duyệt/Từ chối khỏi thẻ.
      const edited = await editMessageText(
        ref.chatId,
        ref.messageId,
        text,
        { inline_keyboard: [] },
      ).catch(() => ({ ok: false } as any));
      if (edited.ok) return;
      const cleared = await this.clearTelegramCardKeyboard(ref.chatId, ref.messageId);
      // Không sửa được thẻ (thẻ quá cũ/đã xóa): ít nhất gửi trạng thái mới để
      // nhóm biết phiếu đã xử lý, không còn nút nào bấm được.
      if (cleared) await sendMessage(ref.chatId, text).catch(() => undefined);
    }));
    this.adjustmentCards.delete(adjId);
  }

  /**
   * Hook sau khi tạo phiếu: đẩy thẻ đầy đủ lên mọi nhóm Nội bộ để Admin/HR/
   * Kế toán/Giám đốc duyệt ngay bằng PIN.
   */
  async notifyAdjustmentCreated(adjustment: any, employee?: any): Promise<void> {
    if (!isTelegramConfigured()) return;
    if (String(adjustment?.status || 'PENDING').toUpperCase() !== 'PENDING') return;
    const groups = getInternalGroupIds();
    if (!groups.length) return;
    const adj = await this.enrichAdjustment(adjustment);
    const emp = employee || await this.resolveAdjustmentEmployee(adj);
    await Promise.allSettled(
      groups.map(chatId => this.sendAdjustmentCard(chatId, adj, emp, { withButtons: true, withPhoto: true })),
    );
  }

  /**
   * Hook sau khi Kế toán gửi/phát hành phiếu lương: báo nhóm Nội bộ 1 thẻ
   * tóm tắt theo kỳ (gộp các lần ký liên tiếp trong 4 giây, không spam).
   */
  async notifyPayrollAutoApproved(summary: PayrollAutoApproveSummary): Promise<void> {
    if (!isTelegramConfigured()) return;
    const period = String(summary?.period || '').slice(0, 7);
    if (!period) return;
    const groups = getInternalGroupIds();
    if (!groups.length) return;
    // Kế toán "ký lập hàng loạt" gọi từng phiếu một → gộp các lần liên tiếp
    // trong 4 giây thành 1 thẻ duy nhất (số phiếu/tổng tiền chính xác, không spam).
    const existing = this.payrollNotifyPending.get(period);
    const merged: PayrollAutoApproveSummary = existing
      ? {
        ...existing.summary,
        slipCount: (Number(existing.summary.slipCount) || 0) + (Number(summary.slipCount) || 0),
        autoApproved: (Number(existing.summary.autoApproved) || 0) + (Number(summary.autoApproved) || 0),
        totalNet: (Number(existing.summary.totalNet) || 0) + (Number(summary.totalNet) || 0),
        actorName: summary.actorName || existing.summary.actorName,
        branchScope: existing.summary.branchScope || summary.branchScope,
      }
      : { ...summary, period };
    if (existing) clearTimeout(existing.timer);
    const timer = setTimeout(() => {
      this.payrollNotifyPending.delete(period);
      const text = formatPayrollAutoApproveCard(merged);
      void Promise.allSettled(groups.map(chatId => sendMessage(chatId, text)));
    }, 4_000);
    // Không giữ tiến trình sống chỉ vì chờ gửi thông báo.
    (timer as any).unref?.();
    this.payrollNotifyPending.set(period, { summary: merged, timer });
  }

  private async handleAdjustmentCallback(query: any, data: string): Promise<void> {
    const callbackId = String(query?.id || '');
    const chatId = String(query?.message?.chat?.id || '');
    const userId = String(query?.from?.id || '');
    const fullName = String(query?.from?.first_name || query?.from?.last_name || '').trim();
    const [, action, adjId] = data.split(':');
    if (!chatId) return;
    if (!isInternalGroup(chatId)) {
      await answerCallbackQuery(callbackId, 'Chỉ nhóm Nội bộ mới duyệt được phiếu');
      return;
    }
    if (!adjId) {
      await answerCallbackQuery(callbackId, 'Thiếu mã phiếu');
      return;
    }

    if (action === 'detail') {
      await answerCallbackQuery(callbackId, 'Đang tải chi tiết');
      const adj = await this.getAdjustmentById(adjId);
      if (!adj) {
        await sendMessage(chatId, [
          uiHeader('🔎 <b>KHÔNG TÌM THẤY PHIẾU</b>', `<code>${escapeHtml(adjId)}</code>`),
          '',
          'Phiếu có thể đã bị xóa hoặc hết hiệu lực.',
        ].join('\n'));
        return;
      }
      const emp = await this.resolveAdjustmentEmployee(adj);
      await this.sendAdjustmentCard(chatId, adj, emp, { withButtons: true, withPhoto: true });
      return;
    }

    if (action !== 'approve' && action !== 'reject') {
      await answerCallbackQuery(callbackId, 'Thao tác không hợp lệ');
      return;
    }

    const adj = await this.getAdjustmentById(adjId);
    if (!adj) {
      await answerCallbackQuery(callbackId, 'Không tìm thấy phiếu');
      await sendMessage(chatId, [
        uiHeader('🔎 <b>KHÔNG TÌM THẤY PHIẾU</b>', `<code>${escapeHtml(adjId)}</code>`),
        '',
        'Phiếu có thể đã bị xóa hoặc hết hiệu lực.',
      ].join('\n'));
      return;
    }
    if (String(adj?.status || '').toUpperCase() !== 'PENDING') {
      await answerCallbackQuery(callbackId, 'Phiếu này đã được xử lý');
      // Thẻ cũ có thể còn nút nếu phiếu đã được duyệt ở nhóm khác / trên web:
      // gỡ nút ngay trên thẻ vừa bấm và trên mọi thẻ đã gửi.
      const staleMessageId = Number(query?.message?.message_id || 0);
      if (staleMessageId) {
        await this.clearTelegramCardKeyboard(chatId, staleMessageId);
      }
      await this.retireAdjustmentCards(adjId).catch(() => undefined);
      await sendMessage(chatId, [
        uiHeader('ℹ️ <b>PHIẾU ĐÃ XỬ LÝ</b>', `<code>${escapeHtml(adjId)}</code>`),
        '',
        uiCard([`Trạng thái hiện tại · <b>${escapeHtml(String(adj?.status || ''))}</b>`]),
      ].join('\n'));
      return;
    }

    await answerCallbackQuery(callbackId, 'Nhập PIN để xác nhận');
    const sessionKey = this.callbackSessionKey(query);
    const session = await this.loadSession(sessionKey);
    session.data.target_chat_id = chatId;
    session.data.chat_type = String(query?.message?.chat?.type || 'supergroup');
    session.data.telegram_user_id = userId || session.data.telegram_user_id || '';
    session.data.sender_name = fullName || session.data.sender_name || '';
    session.data.adjustment_action = action === 'approve' ? 'APPROVED' : 'REJECTED';
    session.data.adjustment_id = adjId;
    session.data.adjustment_card_chat_id = chatId;
    session.data.adjustment_card_message_id = Number(query?.message?.message_id || 0);
    session.data.adjustment_requester = fullName || 'Nội bộ';
    session.data.adjustment_pin_attempts = 0;
    session.data.adjustment_pin_attempt_message_ids = [];
    session.state = 'AWAIT_ADJUSTMENT_PIN';
    await this.save(session);
    await this.askAdjustmentPin(
      session,
      chatId,
      adj,
      action === 'approve' ? 'APPROVED' : 'REJECTED',
      fullName || 'Nội bộ',
    );
  }

  private async askAdjustmentPin(
    session: SupportSession,
    chatId: string,
    adj: AdjustmentLike,
    action: 'APPROVED' | 'REJECTED',
    requestedBy: string,
  ): Promise<void> {
    const prompt = await sendMessage(chatId, formatAdjustmentPinPrompt(adj, action, requestedBy), {
      replyMarkup: { inline_keyboard: [[uiButton('✖️ Hủy', 'flow:cancel')]] },
    });
    const promptId = Number(prompt?.result?.message_id || 0);
    if (promptId) session.data.adjustment_pin_prompt_message_id = promptId;
    await this.save(session);
  }

  private collectAdjustmentPinMessageIds(session: SupportSession): number[] {
    const ids: number[] = [];
    const promptId = Number(session.data.adjustment_pin_prompt_message_id || 0);
    if (promptId > 0) ids.push(promptId);
    const attempts = Array.isArray(session.data.adjustment_pin_attempt_message_ids)
      ? session.data.adjustment_pin_attempt_message_ids
      : [];
    for (const id of attempts) {
      const numeric = Number(id);
      if (numeric > 0) ids.push(numeric);
    }
    return ids;
  }

  private async handleAdjustmentPin(
    session: SupportSession,
    chatId: string,
    text: string,
    messageId = 0,
  ): Promise<void> {
    const result = verifyAnyPrivilegedPin(text);
    if (!result.ok || !result.role) {
      if (messageId) await this.deleteMessages(chatId, [messageId]);
      const attempts = Number(session.data.adjustment_pin_attempts || 0) + 1;
      session.data.adjustment_pin_attempts = attempts;
      if (attempts >= 3) {
        await this.deleteMessages(chatId, this.collectAdjustmentPinMessageIds(session));
        const lockedAdjId = String(session.data.adjustment_id || '');
        await deleteSession(session.chat_id);
        await sendMessage(chatId, [
          uiHeader('🔒 <b>TẠM KHÓA DUYỆT PHIẾU</b>', 'Sai PIN 3 lần'),
          '',
          uiCard([
            'Phiếu vẫn ở trạng thái <b>chờ duyệt</b>.',
            'Bấm 🔎 Xem chi tiết trên thẻ phiếu để mở lại nút duyệt.',
          ]),
        ].join('\n'), {
          ...(lockedAdjId
            ? { replyMarkup: { inline_keyboard: [[uiButton('🔎 Xem chi tiết', `adj:detail:${lockedAdjId}`)]] } }
            : {}),
        });
        return;
      }
      const warning = await sendMessage(chatId, [
        uiHeader('⚠️ <b>PIN CHƯA ĐÚNG</b>', 'Xác nhận duyệt phiếu'),
        '',
        uiTip(`Còn ${3 - attempts} lần thử.`),
      ].join('\n'));
      const warningId = Number(warning?.result?.message_id || 0);
      const ids = Array.isArray(session.data.adjustment_pin_attempt_message_ids)
        ? session.data.adjustment_pin_attempt_message_ids
        : [];
      if (warningId) ids.push(warningId);
      session.data.adjustment_pin_attempt_message_ids = ids;
      await this.save(session);
      return;
    }

    // Đúng PIN: xóa PIN vừa nhập + tin hướng dẫn + cảnh báo sai ngay lập tức.
    const pinIds = this.collectAdjustmentPinMessageIds(session);
    if (messageId) pinIds.push(messageId);
    await this.deleteMessages(chatId, pinIds);
    session.data.adjustment_pin_prompt_message_id = 0;
    session.data.adjustment_pin_attempt_message_ids = [];
    session.data.adjustment_role = result.role;

    if (String(session.data.adjustment_action || '') === 'REJECTED') {
      session.state = 'AWAIT_ADJUSTMENT_REJECT_REASON';
      await this.save(session);
      await sendMessage(chatId, [
        uiHeader('📝 <b>LÝ DO TỪ CHỐI</b>', `Phiếu · <code>${escapeHtml(String(session.data.adjustment_id || ''))}</code>`),
        '',
        uiCard([
          uiChip('ok', `PIN hợp lệ · ${roleLabel(result.role)}`),
          'Lý do sẽ được gửi tới nhân viên.',
        ]),
        '',
        'Nhập <b>lý do từ chối</b> vào chat.',
      ].join('\n'));
      return;
    }

    await this.completeAdjustmentReview(session, chatId, 'APPROVED', '');
  }

  private async handleAdjustmentRejectReason(
    session: SupportSession,
    chatId: string,
    text: string,
  ): Promise<void> {
    const note = String(text || '').trim();
    if (!note) {
      await sendMessage(chatId, 'Bạn nhập <b>lý do từ chối</b> giúp mình.');
      return;
    }
    await this.completeAdjustmentReview(session, chatId, 'REJECTED', note.slice(0, 500));
  }

  /** Gọi nghiệp vụ duyệt thật + cập nhật lại thẻ phiếu (bỏ nút) + realtime. */
  private async completeAdjustmentReview(
    session: SupportSession,
    chatId: string,
    status: 'APPROVED' | 'REJECTED',
    note: string,
  ): Promise<void> {
    const adjId = String(session.data.adjustment_id || '');
    const role = String(session.data.adjustment_role || '');
    const userId = String(session.data.telegram_user_id || '');
    const name = String(session.data.sender_name || roleLabel(role) || 'Người duyệt');
    const svc = this.attendanceService;
    if (!svc || !adjId) {
      await sendMessage(chatId, [
        uiHeader('❌ <b>KHÔNG XỬ LÝ ĐƯỢC PHIẾU</b>'),
        '',
        uiCard(['Máy chủ chưa sẵn sàng duyệt phiếu. Thử lại sau hoặc duyệt trên web.']),
      ].join('\n'));
      session.state = 'IDLE';
      await this.save(session);
      return;
    }
    try {
      const out: any = await svc.reviewAdjustment(
        adjId,
        status,
        `TG_${userId || 'UNKNOWN'}`,
        undefined,
        note
          ? `${note} · Duyệt qua Telegram bởi ${name}`
          : `Duyệt qua Telegram bởi ${name}`,
        role,
      );
      const updated: any = out?.result ?? out;
      this.emitUpdate('adjustments', { action: 'review', id: adjId, status });
      const adj: any = updated?.adjustment_id
        ? updated
        : ((await this.getAdjustmentById(adjId)) || {});
      const text = formatAdjustmentResultCard(adj, status, roleLabel(role), name, note);
      const cardChatId = String(session.data.adjustment_card_chat_id || chatId);
      const cardMessageId = Number(session.data.adjustment_card_message_id || 0);
      if (cardMessageId) {
        const edited = await editMessageText(
          cardChatId,
          cardMessageId,
          text,
          { inline_keyboard: [] },
        );
        if (!edited.ok) {
          // Không sửa được thẻ cũ: gỡ nút (hoặc xóa thẻ) rồi gửi thẻ kết quả mới.
          await this.clearTelegramCardKeyboard(cardChatId, cardMessageId);
          await sendMessage(cardChatId, text);
        }
      } else {
        await sendMessage(chatId, text);
      }
      // Gỡ nút trên các thẻ phiếu còn lại ở nhóm Nội bộ khác (nếu có).
      await this.retireAdjustmentCards(adjId, {
        skipChatId: cardChatId,
        skipMessageId: cardMessageId,
      }).catch(() => undefined);
    } catch (err: any) {
      // Có thể phiếu vừa được người khác duyệt/từ chối: dọn nút trên mọi thẻ.
      await this.retireAdjustmentCards(adjId).catch(() => undefined);
      await sendMessage(chatId, [
        uiHeader('❌ <b>KHÔNG XỬ LÝ ĐƯỢC PHIẾU</b>', `<code>${escapeHtml(adjId)}</code>`),
        '',
        uiCard([escapeHtml(err?.message || String(err))]),
      ].join('\n'));
    } finally {
      session.state = 'IDLE';
      for (const key of [
        'adjustment_action',
        'adjustment_id',
        'adjustment_card_chat_id',
        'adjustment_card_message_id',
        'adjustment_role',
        'adjustment_requester',
        'adjustment_pin_attempts',
        'adjustment_pin_prompt_message_id',
        'adjustment_pin_attempt_message_ids',
      ]) {
        delete session.data[key];
      }
      await this.save(session);
    }
  }

  private async handleEmployeePhone(session: SupportSession, chatId: string, text: string): Promise<void> {
    const phone = normalizePhoneDigits(text);
    if (phone.length < 9) {
      await sendMessage(chatId, [
        uiHeader('📞 <b>SỐ ĐIỆN THOẠI CHƯA HỢP LỆ</b>', 'Bước 2/3 · Xác minh'),
        '',
        uiSteps(2, 3, 'Danh tính'),
        '',
        'Số điện thoại cần có ít nhất 9 chữ số.',
        'Ví dụ: <code>0901234567</code>',
        uiTip('Bạn nhập lại giúp mình nhé.'),
      ].join('\n'));
      return;
    }
    const employees = await this.getEmployees();
    const result = verifyEmployeeIdentity(employees, session.data.employee_code_input || '', phone);
    if (!result.ok) {
      const attempts = Number(session.data.identity_attempts || 0) + 1;
      session.data.identity_attempts = attempts;
      if (attempts >= 3) {
        await deleteSession(session.chat_id);
        await sendMessage(chatId, [
          uiHeader('🔒 <b>TẠM KHÓA XÁC MINH</b>', 'Đã thử 3 lần chưa thành công'),
          '',
          uiCard([
            'Vui lòng kiểm tra lại <b>Mã NV / SĐT</b>.',
            'Hoặc liên hệ Admin để được hỗ trợ.',
          ]),
        ].join('\n'), {
          replyMarkup: { inline_keyboard: [[uiButton('🔄 Thử lại', 'flow:new')]] },
        });
        return;
      }
      const reason = result.reason === 'EMPLOYEE_NOT_FOUND'
        ? 'Không tìm thấy Mã NV này trong hệ thống.'
        : result.reason === 'PHONE_MISMATCH'
          ? 'Số điện thoại không khớp với Mã NV đã cung cấp.'
          : result.reason === 'EMPLOYEE_TERMINATED'
            ? 'Tài khoản nhân viên này đã ngừng làm việc.'
            : 'Thông tin chưa đúng.';
      await this.save(session);
      await sendMessage(chatId, [
        uiHeader('⚠️ <b>CHƯA XÁC MINH ĐƯỢC</b>', 'Bước 2/3 · Xác minh'),
        '',
        uiSteps(2, 3, 'Danh tính'),
        '',
        uiCard([`❌ ${escapeHtml(reason)}`]),
        '',
        'Bạn nhập lại <b>số điện thoại</b> giúp mình.',
        uiTip(`Còn ${3 - attempts} lần thử.`),
      ].join('\n'));
      return;
    }

    const employee = result.employee;
    session.data.identity = {
      kind: 'EMPLOYEE',
      role: 'EMPLOYEE',
      employee_id: String(employee?.employee_id || ''),
      employee_code: String(employee?.employee_code || session.data.employee_code_input || ''),
      full_name: String(employee?.full_name || 'Nhân viên'),
      phone,
    } satisfies IdentityInfo;
    session.data.identity_attempts = 0;
    session.data.draft_id = ticketCode();
    session.data.messages = [];
    session.data.attachments = [];
    session.data.user_turns = 0;
    session.state = 'AWAIT_DESCRIPTION';
    await this.save(session);

    await sendMessage(chatId, [
      uiHeader('✅ <b>XÁC MINH THÀNH CÔNG</b>', 'Bước 3/3 · Mô tả sự cố'),
      '',
      uiCard([
        uiChip('ok', 'Danh tính đã xác minh'),
        `👤 <b>${escapeHtml(employee?.full_name || 'Nhân viên')}</b>`,
        `🆔 Mã NV · <code>${escapeHtml(employee?.employee_code || '')}</code>`,
      ]),
      '',
      uiSteps(3, 3, 'Mô tả sự cố'),
      '',
      uiSection('📝 Mô tả lỗi bạn đang gặp'),
      '📸 Gửi kèm <b>ảnh chụp màn hình</b> để AI đọc chính xác hơn.',
      '',
      'Khi đã đủ thông tin, gõ /gui để chuyển Admin.',
      this.privacyNote(session),
    ].filter(Boolean).join('\n'), {
      replyMarkup: {
        inline_keyboard: [
          [uiButton('📨 Gửi Admin ngay', 'flow:send')],
          [uiButton('✖️ Hủy', 'flow:cancel')],
        ],
      },
    });
  }

  private async handlePrivilegedRole(session: SupportSession, chatId: string, role: string): Promise<void> {
    if (!isPrivilegedRole(role)) {
      await this.askPrivilegedRole(chatId, 'Chức vụ chưa hợp lệ — bạn chọn lại giúp mình.');
      return;
    }
    const accessCode = getPrivilegedAccessCode(role);
    if (accessCode) {
      session.data.pending_role = role;
      session.data.pin_prompt_message_id = 0;
      session.data.pin_attempt_message_ids = [];
      session.state = 'AWAIT_PRIVILEGED_CODE';
      const prompt = await sendMessage(chatId, [
        uiHeader('🔑 <b>NHẬP MÃ PIN</b>', 'Bước 2/3 · Xác minh chức vụ'),
        '',
        uiSteps(2, 3, 'Xác minh chức vụ'),
        '',
        uiCard([`Chức vụ · <b>${escapeHtml(roleLabel(role))}</b>`]),
        '',
        'Nhập <b>mã PIN</b> tương ứng với chức vụ của bạn.',
        uiTip('Mỗi chức vụ có PIN riêng. Tin nhắn PIN sẽ được xóa ngay sau khi xác minh.'),
      ].join('\n'), {
        replyMarkup: { inline_keyboard: [[uiButton('✖️ Hủy', 'flow:cancel')]] },
      });
      const promptId = Number(prompt?.result?.message_id || 0);
      if (promptId) session.data.pin_prompt_message_id = promptId;
      await this.save(session);
      return;
    }
    await this.completePrivilegedIdentity(session, chatId, role);
  }

  private async handlePrivilegedCode(session: SupportSession, chatId: string, text: string, messageId = 0): Promise<void> {
    const role = String(session.data.pending_role || '');
    const result = verifyPrivilegedRole(role, text);
    if (!result.ok || !result.role) {
      // Xóa ngay tin nhắn chứa PIN sai để không lưu lại trong khung chat.
      if (messageId) await this.deleteMessages(chatId, [messageId]);
      const attempts = Number(session.data.identity_attempts || 0) + 1;
      session.data.identity_attempts = attempts;
      if (attempts >= 3) {
        const pinIds = this.collectPinMessageIds(session);
        await this.deleteMessages(chatId, pinIds);
        await deleteSession(session.chat_id);
        await sendMessage(chatId, [
          uiHeader('🔒 <b>TẠM KHÓA XÁC MINH</b>', 'Sai mã PIN 3 lần'),
          '',
          uiCard([
            'Vui lòng thử lại sau.',
            'Hoặc liên hệ Admin để được cấp lại PIN.',
          ]),
        ].join('\n'), {
          replyMarkup: { inline_keyboard: [[uiButton('🔄 Thử lại', 'flow:new')]] },
        });
        return;
      }
      const warning = await sendMessage(chatId, [
        uiHeader('⚠️ <b>MÃ PIN CHƯA ĐÚNG</b>', 'Bước 2/3 · Xác minh chức vụ'),
        '',
        'Bạn nhập lại giúp mình.',
        uiTip(`Còn ${3 - attempts} lần thử.`),
      ].join('\n'));
      const warningId = Number(warning?.result?.message_id || 0);
      const warningIds = Array.isArray(session.data.pin_attempt_message_ids)
        ? session.data.pin_attempt_message_ids
        : [];
      if (warningId) warningIds.push(warningId);
      session.data.pin_attempt_message_ids = warningIds;
      await this.save(session);
      return;
    }
    // Xác minh đúng: xóa PIN vừa nhập, tin nhắn hướng dẫn và các cảnh báo sai
    // ngay lập tức trước khi gửi xác nhận thành công.
    const pinIds = this.collectPinMessageIds(session);
    if (messageId) pinIds.push(messageId);
    await this.deleteMessages(chatId, pinIds);
    session.data.pin_prompt_message_id = 0;
    session.data.pin_attempt_message_ids = [];
    await this.completePrivilegedIdentity(session, chatId, result.role);
  }

  /** Gom các message ID liên quan đến PIN để xóa khỏi khung chat. */
  private collectPinMessageIds(session: SupportSession): number[] {
    const ids: number[] = [];
    const promptId = Number(session.data.pin_prompt_message_id || 0);
    if (promptId > 0) ids.push(promptId);
    const attempts = Array.isArray(session.data.pin_attempt_message_ids)
      ? session.data.pin_attempt_message_ids
      : [];
    for (const id of attempts) {
      const numeric = Number(id);
      if (numeric > 0) ids.push(numeric);
    }
    return ids;
  }

  /** Xóa tin nhắn theo lô, bỏ qua lỗi (tin đã xóa, thiếu quyền...). */
  private async deleteMessages(chatId: string, messageIds: Array<number | string>): Promise<void> {
    const unique = Array.from(new Set(
      messageIds
        .map(id => Number(id))
        .filter(id => Number.isFinite(id) && id > 0),
    ));
    if (!unique.length) return;
    await Promise.allSettled(unique.map(id => deleteMessage(chatId, id)));
  }

  private async completePrivilegedIdentity(session: SupportSession, chatId: string, role: string): Promise<void> {
    session.data.identity = {
      kind: 'PRIVILEGED',
      role,
      full_name: roleLabel(role),
    } satisfies IdentityInfo;
    session.data.identity_attempts = 0;
    session.data.draft_id = ticketCode();
    session.data.messages = [];
    session.data.attachments = [];
    session.data.user_turns = 0;
    session.state = 'AWAIT_DESCRIPTION';
    await this.save(session);

    if (isInternalGroup(chatId)) {
      await sendMessage(chatId, [
        uiHeader('✅ <b>XÁC MINH THÀNH CÔNG</b>', 'Bạn đã sẵn sàng gửi yêu cầu xử lý'),
        '',
        uiCard([
          uiChip('ok', 'Chức vụ đã xác minh'),
          `🛡 <b>${escapeHtml(roleLabel(role))}</b>`,
          '🔒 Mã PIN đã được xóa khỏi cuộc trò chuyện.',
        ]),
        '',
        uiSection('💬 Bạn có yêu cầu gì?'),
        'Gõ yêu cầu bằng tiếng Việt, bot sẽ <b>tự xử lý ngay</b> — không cần chờ Admin duyệt.',
        '',
        uiBullets([
          'Bao nhiêu ứng viên đăng ký hôm nay có điểm 10/14?',
          'Xem chi tiết UV Nguyễn Văn A',
          'Lịch phỏng vấn ngày 10/12',
          'Đặt lịch PV cho UV A ngày 10/12/2026 lúc 14h00',
        ]),
        '',
        uiTip('Mọi yêu cầu đều được ghi lịch sử (ai hỏi, hỏi gì, kết quả) để đối chiếu sau này.'),
        uiTip('Cần báo lỗi phần mềm, gõ /baoloi. Xem lịch sử bằng /lichsu.'),
        this.privacyNote(session),
      ].filter(Boolean).join('\n'), {
        replyMarkup: {
          inline_keyboard: [
            [uiButton('📌 Lịch sử yêu cầu', 'audit:list')],
            [uiButton('✖️ Hủy', 'flow:cancel')],
          ],
        },
      });
      return;
    }

    await sendMessage(chatId, [
      uiHeader('✅ <b>XÁC MINH THÀNH CÔNG</b>', 'Bước 3/3 · Mô tả sự cố'),
      '',
      uiCard([
        uiChip('ok', 'Chức vụ đã xác minh'),
        `🛡 <b>${escapeHtml(roleLabel(role))}</b>`,
        '🔒 Mã PIN đã được xóa khỏi cuộc trò chuyện.',
      ]),
      '',
      uiSteps(3, 3, 'Mô tả sự cố'),
      '',
      uiSection('📝 Mô tả sự cố bạn đang gặp'),
      '📸 Gửi kèm <b>ảnh chụp màn hình</b> nếu có.',
      '',
      'Khi đã đủ thông tin, gõ /gui để chuyển Admin duyệt.',
      this.privacyNote(session),
    ].filter(Boolean).join('\n'), {
      replyMarkup: {
        inline_keyboard: [
          [uiButton('📨 Gửi Admin ngay', 'flow:send')],
          [uiButton('✖️ Hủy', 'flow:cancel')],
        ],
      },
    });
  }

  private async handleRejectReason(session: SupportSession, chatId: string, text: string): Promise<void> {
    const ticketId = String(session.data.reject_ticket_id || '');
    const cardChatId = String(session.data.reject_card_chat_id || chatId);
    const cardMessageId = Number(session.data.reject_card_message_id || 0);
    if (!ticketId) {
      await sendMessage(chatId, [
        uiHeader('🔎 <b>KHÔNG TÌM THẤY YÊU CẦU</b>'),
        '',
        'Gõ /start để bắt đầu lại.',
      ].join('\n'));
      return;
    }
    if (!text.trim()) {
      await sendMessage(chatId, 'Bạn nhập <b>lý do từ chối</b> giúp mình.');
      return;
    }
    try {
      await this.rejectTicket(ticketId, chatId, text.trim(), 'telegram');
      await sendMessage(chatId, [
        uiHeader('❌ <b>ĐÃ TỪ CHỐI YÊU CẦU</b>', `Mã · <code>${escapeHtml(ticketId)}</code>`),
        '',
        uiCard([`📝 Lý do · ${escapeHtml(text.trim())}`]),
        '',
        'Người báo đã được thông báo.',
      ].join('\n'));
    } catch (err: any) {
      await sendMessage(chatId, [
        uiHeader('❌ <b>KHÔNG TỪ CHỐI ĐƯỢC</b>'),
        '',
        uiCard([escapeHtml(err?.message || String(err))]),
      ].join('\n'));
    }
    // Dù thành công hay phiếu đã được xử lý ở nơi khác, thẻ vừa bấm không được
    // giữ lại nút Duyệt/Từ chối nữa.
    if (cardMessageId) {
      await this.clearTelegramCardKeyboard(cardChatId, cardMessageId).catch(() => undefined);
    }
    await this.retireTicketCards(ticketId).catch(() => undefined);
    session.state = 'IDLE';
    delete session.data.reject_ticket_id;
    delete session.data.reject_card_chat_id;
    delete session.data.reject_card_message_id;
    await this.save(session);
  }

  private async savePhotos(session: SupportSession, photos: any[]): Promise<SupportAttachment[]> {
    const results: SupportAttachment[] = [];
    if (!photos.length) return results;
    const existing = Array.isArray(session.data.attachments) ? session.data.attachments as SupportAttachment[] : [];
    const room = Math.max(0, MAX_PHOTOS_PER_TICKET - existing.length);
    const selected = photos.slice(0, Math.min(3, room)).map(photo => photo?.[photo.length - 1] || photo).filter(Boolean);
    if (!selected.length) return results;

    const draftId = String(session.data.draft_id || ticketCode());
    session.data.draft_id = draftId;
    const dir = path.join(this.attachmentDir, draftId);
    try {
      await fs.mkdir(dir, { recursive: true });
    } catch (err: any) {
      recordSupportError({ source: 'support.attachment.mkdir', message: err?.message || err });
      return results;
    }

    for (const photo of selected) {
      try {
        const fileId = String(photo?.file_id || '');
        if (!fileId) continue;
        const file = await getFile(fileId);
        if (!file) continue;
        if (file.fileSize && file.fileSize > MAX_PHOTO_BYTES) {
          console.warn('[support-bot] ảnh quá lớn, bỏ qua:', file.fileSize);
          continue;
        }
        const buffer = await downloadTelegramFile(file.filePath);
        if (!buffer || buffer.length === 0 || buffer.length > MAX_PHOTO_BYTES) continue;
        const fileName = `${Date.now()}-${String(photo?.file_unique_id || randomUUID()).slice(0, 24)}.jpg`;
        const localPath = path.join(dir, fileName);
        await fs.writeFile(localPath, buffer);
        results.push({
          file_id: fileId,
          file_name: fileName,
          mime_type: 'image/jpeg',
          size: buffer.length,
          local_path: localPath,
          uploaded_at: nowIso(),
        });
      } catch (err: any) {
        recordSupportError({ source: 'support.attachment.save', message: err?.message || err });
      }
    }
    return results;
  }

  private async buildAiImages(attachments: SupportAttachment[]): Promise<Array<{ mimeType: string; base64: string }>> {
    const images: Array<{ mimeType: string; base64: string }> = [];
    for (const attachment of attachments.slice(-2)) {
      if (!attachment.local_path) continue;
      try {
        const buffer = await fs.readFile(attachment.local_path);
        if (buffer.length > 0 && buffer.length <= MAX_PHOTO_BYTES) {
          images.push({ mimeType: attachment.mime_type || 'image/jpeg', base64: buffer.toString('base64') });
        }
      } catch { /* ảnh có thể đã bị xoá */ }
    }
    return images;
  }

  private async handleIssueInput(session: SupportSession, chatId: string, text: string, photos: any[]): Promise<void> {
    const identity = this.identityOf(session);
    if (!identity) {
      await sendMessage(chatId, [
        uiHeader('⌛ <b>PHIÊN ĐÃ HẾT</b>', 'Phiên xác minh không còn hiệu lực'),
        '',
        'Bạn bắt đầu lại để tiếp tục báo lỗi nhé.',
      ].join('\n'), {
        replyMarkup: { inline_keyboard: [[uiButton('🚀 Bắt đầu lại', 'flow:new')]] },
      });
      return;
    }
    const internalGroup = isInternalGroup(chatId);
    if (internalGroup && identity.kind !== 'PRIVILEGED') {
      await sendMessage(chatId, [
        uiHeader('⛔ <b>NHÓM NỘI BỘ</b>', 'Chỉ Admin · HR · Kế toán · Giám đốc'),
        '',
        uiCard(['Bạn cần xác minh chức vụ và mã PIN trước khi gửi yêu cầu tại nhóm này.']),
      ].join('\n'), {
        replyMarkup: { inline_keyboard: [[uiButton('🛡 Xác minh nội bộ', 'id:privileged')]] },
      });
      return;
    }
    if (!session.data.draft_id) session.data.draft_id = ticketCode();
    if (!Array.isArray(session.data.messages)) session.data.messages = [];
    if (!Array.isArray(session.data.attachments)) session.data.attachments = [];

    const savedPhotos = await this.savePhotos(session, photos);
    if (savedPhotos.length) {
      session.data.attachments = [...(session.data.attachments as SupportAttachment[]), ...savedPhotos];
    }

    const userText = text || (savedPhotos.length ? '[Người dùng gửi ảnh chụp màn hình]' : '');
    if (!userText && !savedPhotos.length) {
      await sendMessage(chatId, [
        uiHeader('📎 <b>CHƯA NHẬN ĐƯỢC NỘI DUNG</b>', 'Mình đang chờ mô tả hoặc ảnh lỗi'),
        '',
        'Bạn gửi mô tả lỗi hoặc ảnh chụp màn hình giúp mình nhé.',
      ].join('\n'));
      return;
    }

    const message: SupportMessage = {
      role: 'user',
      text: userText || '[Ảnh chụp màn hình]',
      at: nowIso(),
      ...(savedPhotos.length ? { attachments: savedPhotos } : {}),
    };
    (session.data.messages as SupportMessage[]).push(message);
    session.data.user_turns = Number(session.data.user_turns || 0) + 1;
    session.state = 'IN_CONVERSATION';
    await this.save(session);

    await sendChatAction(chatId, 'typing').catch(() => undefined);

    const allMessages = session.data.messages as SupportMessage[];
    const history = allMessages
      .slice(0, -1)
      .slice(-16)
      .map(item => ({ role: item.role === 'assistant' ? 'assistant' as const : 'user' as const, content: item.text }));

    const diagnostics = collectSupportDiagnostics(this.adapter);
    const systemPrompt = buildSupportSystemPrompt({
      requesterLabel: identity.full_name,
      roleLabel: identity.kind === 'EMPLOYEE' ? 'Nhân viên' : roleLabel(identity.role),
      diagnostics,
      currentDate: new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10),
    });

    let diagnosis: SupportAiDiagnosis;
    if (isAiConfigured()) {
      try {
        const images = await this.buildAiImages(session.data.attachments as SupportAttachment[]);
        diagnosis = await chatWithSupportAi({
          systemPrompt,
          history,
          userText: userText || '[Ảnh chụp màn hình]',
          images,
        });
      } catch (err: any) {
        recordSupportError({ source: 'support.ai', message: err?.message || err });
        console.error('[support-bot] AI error:', err?.message || err);
        void notifyAiOutage({ source: 'TICKET', error: err?.message || err });
        diagnosis = fallbackDiagnosis(
          internalGroup
            ? 'Mình đã ghi nhận nội dung bạn gửi, nhưng trợ lý AI đang bận nên chưa phân tích được ngay. Bạn gõ /gui để hệ thống xử lý ngay, hoặc thử lại sau ít phút.'
            : 'Mình đã ghi nhận nội dung bạn gửi, nhưng trợ lý AI đang bận nên chưa phân tích được ngay. Bạn có thể gõ /gui để chuyển Admin xem trước, hoặc thử lại sau ít phút.',
        );
      }
    } else {
      void notifyAiOutage({ source: 'TICKET', error: 'AI_NOT_CONFIGURED' });
      diagnosis = fallbackDiagnosis(
        internalGroup
          ? 'Mình đã ghi nhận nội dung bạn gửi. Hiện trợ lý AI chưa được cấu hình; bạn gõ /gui để hệ thống ghi nhận và xử lý tự động.'
          : 'Mình đã ghi nhận nội dung bạn gửi. Hiện trợ lý AI chưa được cấu hình, bạn gõ /gui để chuyển Admin xử lý nhé.',
      );
    }

    (session.data.messages as SupportMessage[]).push({
      role: 'assistant',
      text: diagnosis.reply,
      at: nowIso(),
    });
    session.data.last_diagnosis = toDiagnosisRecord(diagnosis);
    await this.save(session);

    await sendMessage(chatId, [
      '🤖 UBM SUPPORT · CHẨN ĐOÁN AI',
      UI_DIVIDER,
      '',
      String(diagnosis.reply || '').trim() || 'Mình đã ghi nhận nội dung bạn gửi.',
      '',
      UI_DIVIDER,
      internalGroup
        ? '💡 AI chẩn đoán sơ bộ — nhóm Nội bộ xử lý tự động và ghi lịch sử để đối chiếu.'
        : '💡 AI chẩn đoán sơ bộ — Admin sẽ kiểm tra trước khi sửa.',
    ].join('\n'), { parseMode: '' });

    const needMore = diagnosis.need_more_info || session.data.user_turns < 1;
    if (needMore && Number(session.data.user_turns) < MAX_USER_TURNS) {
      const questions = Array.isArray(diagnosis.requested_info) && diagnosis.requested_info.length
        ? `\n\n<b>Bạn bổ sung giúp mình</b>\n${diagnosis.requested_info.slice(0, 2).map(item => `• ${escapeHtml(item)}`).join('\n')}`
        : '';
      await sendMessage(chatId, [
        uiHeader('📎 <b>CẦN THÊM THÔNG TIN</b>', 'Bạn gửi thêm để AI chẩn đoán chính xác hơn'),
        '',
        uiBullets([
          'Gửi thêm <b>ảnh chụp màn hình</b>',
          'Mô tả thao tác đang làm khi lỗi',
        ]),
        questions,
        '',
        uiTip(internalGroup
          ? 'Khi đã đủ thông tin, gõ /gui hoặc bấm nút bên dưới — hệ thống xử lý tự động.'
          : 'Khi đã đủ thông tin, gõ /gui hoặc bấm nút bên dưới để chuyển Admin.'),
      ].filter(Boolean).join('\n'), {
        replyMarkup: {
          inline_keyboard: [
            [uiButton(internalGroup ? '⚡ Xử lý ngay' : '📨 Gửi Admin', 'flow:send')],
            [uiButton('🖼 Gửi thêm ảnh', 'flow:more'), uiButton('✖️ Hủy', 'flow:cancel')],
          ],
        },
      });
      return;
    }

    await this.finalizeTicket(session, chatId, false);
  }

  private async finalizeTicket(session: SupportSession, chatId: string, forced: boolean): Promise<void> {
    const identity = this.identityOf(session);
    if (!identity) {
      await sendMessage(chatId, [
        uiHeader('⌛ <b>PHIÊN ĐÃ HẾT</b>', 'Phiên xác minh không còn hiệu lực'),
        '',
        'Bạn bắt đầu lại nhé.',
      ].join('\n'), {
        replyMarkup: { inline_keyboard: [[uiButton('🚀 Bắt đầu lại', 'flow:new')]] },
      });
      return;
    }
    const messages = Array.isArray(session.data.messages) ? session.data.messages as SupportMessage[] : [];
    const attachments = Array.isArray(session.data.attachments) ? session.data.attachments as SupportAttachment[] : [];
    const diagnosis = (session.data.last_diagnosis || {}) as SupportDiagnosisRecord;
    if (!messages.length) {
      const internal = isInternalGroup(chatId);
      await sendMessage(chatId, [
        uiHeader('📭 <b>CHƯA CÓ NỘI DUNG</b>', internal ? 'Chưa thể xử lý yêu cầu' : 'Chưa thể chuyển Admin'),
        '',
        internal
          ? 'Bạn mô tả yêu cầu hoặc gửi ảnh chụp màn hình trước nhé.'
          : 'Bạn mô tả lỗi hoặc gửi ảnh chụp màn hình trước nhé.',
      ].join('\n'), {
        replyMarkup: { inline_keyboard: [[uiButton('✖️ Hủy', 'flow:cancel')]] },
      });
      return;
    }

    const ticketId = String(session.data.draft_id || ticketCode());
    const firstUserText = messages.find(item => item.role === 'user')?.text || '';
    const title = String(diagnosis.title || '').trim()
      || (firstUserText ? firstUserText.slice(0, 90) : 'Sự cố từ Telegram');
    // Nhóm Nội bộ: xử lý tự động ngay, không chờ Admin duyệt (mặc định bật).
    const internalAuto = isInternalGroup(chatId) && isInternalAutoProcessEnabled();
    const requesterRole = identity.kind === 'EMPLOYEE' ? 'EMPLOYEE' : identity.role;
    const requesterDisplay = String(session.data.sender_name || identity.full_name || roleLabel(requesterRole)).trim();
    const ticket: SupportTicket = {
      ticket_id: ticketId,
      status: 'AWAITING_ADMIN',
      requester_kind: identity.kind,
      requester_role: requesterRole,
      employee_id: identity.employee_id,
      employee_code: identity.employee_code,
      requester_name: internalAuto ? requesterDisplay : identity.full_name,
      requester_phone: identity.phone,
      telegram_chat_id: chatId,
      telegram_user_id: String(session.data.telegram_user_id || ''),
      telegram_username: String(session.data.telegram_username || ''),
      title,
      description: String(diagnosis.summary || firstUserText).slice(0, 8000),
      ai: diagnosis,
      diagnostics: collectSupportDiagnostics(this.adapter),
      attachments,
      messages,
      auto_processed: internalAuto,
      auto_processed_by: internalAuto ? requesterDisplay : undefined,
      auto_processed_role: internalAuto ? requesterRole : undefined,
      created_at: nowIso(),
      updated_at: nowIso(),
    };

    const created = await createTicket(ticket);
    session.state = 'DONE';
    session.data.last_ticket_id = ticketId;
    session.data.draft_id = '';
    session.data.messages = [];
    session.data.attachments = [];
    session.data.user_turns = 0;
    session.data.last_diagnosis = {};
    await this.save(session);

    const groupTicket = isGroupChat(String(session.data.chat_type || 'private'));

    if (internalAuto) {
      let processed = created;
      let processError = '';
      try {
        processed = await this.approveTicket(
          ticketId,
          `auto:${chatId}`,
          'Tự động xử lý tại nhóm Nội bộ — không cần Admin duyệt',
          'telegram',
          { notifyRequester: false, auto: true },
        );
      } catch (err: any) {
        processError = String(err?.message || err);
        recordSupportError({ source: 'support.internal-auto', message: processError });
      }

      await recordSupportAudit({
        chat_id: chatId,
        chat_title: String(session.data.chat_title || ''),
        telegram_user_id: String(session.data.telegram_user_id || ''),
        telegram_username: String(session.data.telegram_username || ''),
        sender_name: requesterDisplay,
        role: requesterRole,
        action: 'TICKET_AUTO_PROCESS',
        request: String(title || firstUserText || '').slice(0, 2000),
        result: processError
          ? `Lỗi tự xử lý: ${processError}`
          : `Đã xử lý tự động (${processed.status})${processed.github_pr_url ? ` · PR: ${processed.github_pr_url}` : ''}`,
        ticket_id: ticketId,
      }).catch(() => undefined);

      await sendMessage(chatId, [
        uiHeader('⚡ <b>ĐÃ XỬ LÝ TỰ ĐỘNG</b>', 'Nhóm Nội bộ không cần Admin duyệt'),
        '',
        ...(groupTicket ? [this.mentionOf(String(session.data.telegram_user_id || ''), String(session.data.sender_name || '')), ''] : []),
        uiCard([
          uiChip(processError ? 'warn' : 'ok', processError ? 'Đã ghi nhận, chờ xử lý lại' : 'Xử lý tự động thành công'),
          `🎫 <b>Mã yêu cầu</b>\n<code>${escapeHtml(ticketId)}</code>`,
          `👤 <b>Người yêu cầu</b> · ${escapeHtml(requesterDisplay)} · ${escapeHtml(roleLabel(requesterRole))}`,
          processed.github_pr_url ? `🔗 ${escapeHtml(processed.github_pr_url)}` : '',
          !processError && !processed.github_pr_url
            ? '🛠 Đã duyệt tự động; GitHub chưa cấu hình nên chưa tạo PR.'
            : '',
          processError ? `⚠️ ${escapeHtml(processError.slice(0, 300))}` : '',
          `🕒 ${escapeHtml(formatTime(created.created_at))}`,
          `🖼 Ảnh đính kèm · <b>${attachments.length}</b> · 💬 <b>${messages.length}</b> lượt`,
        ].filter(Boolean)),
        '',
        uiTip('Đã ghi lịch sử người yêu cầu để đối chiếu. Xem lại bằng /lichsu.'),
      ].filter(Boolean).join('\n'), {
        replyMarkup: {
          inline_keyboard: [
            [uiButton('📌 Theo dõi ticket', `ticket:status:${ticketId}`)],
            [uiButton('🆕 Yêu cầu mới', 'flow:new')],
          ],
        },
      });

      await this.notifyAdmins(processed, { auto: true }).catch(err => {
        recordSupportError({ source: 'support.notify-admins', message: err?.message || err });
        console.error('[support-bot] notifyAdmins error:', err?.message || err);
      });
      this.emitUpdate('support-tickets', { ticket_id: ticketId, status: processed.status, auto: true });
      return;
    }

    await sendMessage(chatId, [
      uiHeader('📨 <b>ĐÃ GỬI ADMIN</b>', groupTicket ? 'Yêu cầu đang chờ Admin duyệt' : 'Yêu cầu của bạn đã được ghi nhận'),
      '',
      ...(groupTicket ? [this.mentionOf(String(session.data.telegram_user_id || ''), String(session.data.sender_name || '')), ''] : []),
      uiCard([
        uiChip('info', 'Đang chờ Admin duyệt'),
        `🎫 <b>Mã yêu cầu</b>\n<code>${escapeHtml(ticketId)}</code>`,
        `🕒 ${escapeHtml(formatTime(ticket.created_at))}`,
        `🖼 Ảnh đính kèm · <b>${attachments.length}</b>`,
        `💬 Hội thoại · <b>${messages.length}</b> lượt`,
      ]),
      '',
      uiSteps(3, 3, 'Đã chuyển Admin'),
      forced ? '' : '✅ Mình đã tổng hợp nội dung và ảnh chụp.',
      uiTip('Admin sẽ xem và quyết định sửa/deploy. Theo dõi bằng /trangthai.'),
    ].filter(Boolean).join('\n'), {
      replyMarkup: {
        inline_keyboard: [
          [uiButton('📌 Theo dõi ticket', `ticket:status:${ticketId}`)],
          [uiButton('🆕 Báo lỗi mới', 'flow:new')],
        ],
      },
    });

    await this.notifyAdmins(ticket).catch(err => {
      recordSupportError({ source: 'support.notify-admins', message: err?.message || err });
      console.error('[support-bot] notifyAdmins error:', err?.message || err);
    });
    this.emitUpdate('support-tickets', { ticket_id: ticketId, status: ticket.status });
  }

  /** Ghi nhớ thẻ sự cố đã gửi Admin để gỡ nút Duyệt/Từ chối khi xử lý xong. */
  private rememberTicketCard(ticketId: string, chatId: string, messageId: number, text: string): void {
    const id = String(ticketId || '').trim();
    const mid = Number(messageId) || 0;
    if (!id || !mid) return;
    const refs = this.ticketCards.get(id) || [];
    if (!refs.some(ref => ref.chatId === String(chatId) && ref.messageId === mid)) {
      refs.push({ chatId: String(chatId), messageId: mid, text: String(text || '') });
    }
    if (refs.length > MAX_CARD_REFS_PER_ITEM) refs.splice(0, refs.length - MAX_CARD_REFS_PER_ITEM);
    this.ticketCards.set(id, refs);
    while (this.ticketCards.size > MAX_TRACKED_CARDS) {
      const oldest = this.ticketCards.keys().next().value;
      if (!oldest) break;
      this.ticketCards.delete(oldest);
    }
  }

  /** Gỡ nút quyết định trên mọi thẻ sự cố đã gửi Admin (mọi chat). */
  private async retireTicketCards(
    ticketId: string,
    status?: 'APPROVED' | 'REJECTED',
  ): Promise<void> {
    if (!isTelegramConfigured()) return;
    const id = String(ticketId || '').trim();
    if (!id) return;
    const refs = this.ticketCards.get(id) || [];
    if (!refs.length) return;
    const ticket = await getTicket(id).catch(() => null);
    const finalStatus = status
      || (String(ticket?.status || '').toUpperCase() === 'REJECTED' ? 'REJECTED' : 'APPROVED');
    const label = finalStatus === 'REJECTED'
      ? '❌ <b>ĐÃ TỪ CHỐI</b> · Không sửa/deploy yêu cầu này.'
      : '✅ <b>ĐÃ DUYỆT</b> · Admin đã xử lý yêu cầu này.';
    await Promise.allSettled(refs.map(async ref => {
      const text = ref.text ? `${ref.text}\n\n${label}` : label;
      const edited = await editMessageText(
        ref.chatId,
        ref.messageId,
        text,
        { inline_keyboard: [] },
      ).catch(() => ({ ok: false } as any));
      if (edited.ok) return;
      const cleared = await this.clearTelegramCardKeyboard(ref.chatId, ref.messageId);
      if (cleared) await sendMessage(ref.chatId, text).catch(() => undefined);
    }));
    this.ticketCards.delete(id);
  }

  private async notifyAdmins(ticket: SupportTicket, options: { auto?: boolean } = {}): Promise<void> {
    const adminIds = getAdminChatIds();
    if (!adminIds.length) {
      console.warn('[support-bot] Không có SUPPORT_ADMIN_CHAT_IDS — bỏ qua thông báo Telegram cho ticket', ticket.ticket_id);
      return;
    }
    const auto = options.auto === true;
    const ai = ticket.ai || {};
    const header = [
      auto
        ? uiHeader('⚡ <b>YÊU CẦU ĐÃ TỰ XỬ LÝ</b>', `Mã · <code>${escapeHtml(ticket.ticket_id)}</code>`)
        : uiHeader('🚨 <b>SỰ CỐ MỚI CẦN DUYỆT</b>', `Mã · <code>${escapeHtml(ticket.ticket_id)}</code>`),
      '',
      uiCard([
        severityLabel(ai.severity),
        `👤 <b>${escapeHtml(ticket.requester_name || 'Người báo')}</b>`,
        requesterKindLabel(ticket),
        ticket.requester_phone ? `📞 ${escapeHtml(maskPhone(ticket.requester_phone))}` : '',
        `🏷 ${escapeHtml(ai.suspected_area || 'UNKNOWN')}`,
        `🕒 ${escapeHtml(formatTime(ticket.created_at))}`,
        `🖼 ${ticket.attachments.length} ảnh · 💬 ${ticket.messages.length} lượt`,
        ticket.github_pr_url ? `🔗 ${escapeHtml(ticket.github_pr_url)}` : '',
      ]),
      '',
      uiSection(`📝 ${escapeHtml(ai.title || ticket.title)}`),
      escapeHtml(String(ai.summary || ticket.description || '').slice(0, 1200)),
      ai.root_cause_hypothesis ? `\n🔎 <b>Nguyên nhân khả nghi</b>\n${escapeHtml(String(ai.root_cause_hypothesis).slice(0, 900))}` : '',
      Array.isArray(ai.fix_plan) && ai.fix_plan.length
        ? `\n🛠 <b>Hướng sửa đề xuất</b>\n${uiNumbered(ai.fix_plan.slice(0, 6).map((step: string) => escapeHtml(step)))}`
        : '',
      '',
      auto
        ? uiTip('Nhóm Nội bộ đã tự xử lý — không cần Admin duyệt. Lịch sử người yêu cầu đã được ghi lại.')
        : uiTip('AI chỉ đề xuất. Admin duyệt mới tạo nhánh + PR, không tự sửa production.'),
    ].filter(Boolean).join('\n');

    for (const adminId of adminIds) {
      // Không gửi lặp vào đúng nhóm vừa xử lý (thẻ kết quả đã hiển thị ở đó).
      if (String(adminId) === String(ticket.telegram_chat_id || '')) continue;
      try {
        for (let i = 0; i < ticket.attachments.slice(0, 3).length; i++) {
          const file = ticket.attachments[i];
          await sendPhoto(adminId, file.file_id, `📸 Ảnh ${i + 1}/${ticket.attachments.length} · <code>${escapeHtml(ticket.ticket_id)}</code>`);
        }
        const sent = await sendMessage(adminId, header, {
          replyMarkup: {
            inline_keyboard: auto
              ? [[uiButton('👁 Xem chi tiết', `dec:detail:${ticket.ticket_id}`)]]
              : [
                [
                  uiButton('✅ Duyệt & tạo PR', `dec:approve:${ticket.ticket_id}`),
                  uiButton('❌ Từ chối', `dec:reject:${ticket.ticket_id}`),
                ],
                [uiButton('👁 Xem chi tiết', `dec:detail:${ticket.ticket_id}`)],
              ],
          },
        });
        this.rememberTicketCard(
          String(ticket.ticket_id || ''),
          String(adminId),
          Number(sent?.result?.message_id || 0),
          header,
        );
      } catch (err: any) {
        recordSupportError({ source: 'support.notify-admin', message: err?.message || err });
      }
    }
  }

  /** Lịch sử yêu cầu xử lý tự động trong nhóm Nội bộ (ai hỏi, hỏi gì, kết quả). */
  private async sendAuditHistory(chatId: string, limit = 10): Promise<void> {
    const entries = await listSupportAudit({ chatId, limit });
    if (!entries.length) {
      await sendMessage(chatId, [
        uiHeader('📌 <b>LỊCH SỬ YÊU CẦU</b>', 'Chưa có yêu cầu nào được ghi nhận'),
        '',
        uiCard(['Sau khi bạn xác minh PIN và gửi yêu cầu, lịch sử sẽ hiển thị tại đây.']),
      ].join('\n'), {
        replyMarkup: { inline_keyboard: [[uiButton('🛡 Xác minh nội bộ', 'id:privileged')]] },
      });
      return;
    }
    const blocks = entries.map(entry => {
      const actionLabel = entry.action === 'TICKET_AUTO_PROCESS' ? '⚡ Xử lý sự cố' : '🤖 Yêu cầu vận hành';
      return uiCard([
        `${actionLabel} · <b>${escapeHtml(entry.sender_name || 'Nội bộ')}</b> · ${escapeHtml(roleLabel(entry.role))}`,
        `🕒 ${escapeHtml(formatTime(entry.created_at))}`,
        `📝 ${escapeHtml(String(entry.request || '').slice(0, 220))}`,
        entry.result ? `✅ ${escapeHtml(String(entry.result || '').slice(0, 220))}` : '',
        entry.ticket_id ? `🎫 <code>${escapeHtml(entry.ticket_id)}</code>` : '',
      ].filter(Boolean));
    });
    await sendMessage(chatId, [
      uiHeader('📌 <b>LỊCH SỬ YÊU CẦU</b>', `Nhóm Nội bộ · ${entries.length} yêu cầu gần nhất`),
      '',
      blocks.join('\n\n'),
      '',
      uiTip('Lịch sử dùng để đối chiếu: ai yêu cầu, nội dung gì, lúc nào và kết quả ra sao.'),
    ].join('\n'));
  }

  private async sendStatusCard(chatId: string, ticketId: string): Promise<void> {
    const ticket = await getTicket(ticketId);
    if (!ticket) {
      await sendMessage(chatId, [
        uiHeader('🔎 <b>KHÔNG TÌM THẤY TICKET</b>'),
        '',
        `Mã: <code>${escapeHtml(ticketId)}</code>`,
      ].join('\n'), {
        replyMarkup: { inline_keyboard: [[uiButton('🆕 Báo lỗi mới', 'flow:new')]] },
      });
      return;
    }
    const ai = ticket.ai || {};
    const lines = [
      uiHeader('🎫 <b>THEO DÕI TICKET</b>', `Mã · <code>${escapeHtml(ticket.ticket_id)}</code>`),
      '',
      uiCard([
        `📌 ${this.statusChip(ticket.status)}`,
        `👤 ${requesterKindLabel(ticket)}`,
        `🏷 ${escapeHtml(ai.suspected_area || 'UNKNOWN')} · ${severityLabel(ai.severity)}`,
        `🕒 <b>Cập nhật</b> · ${escapeHtml(formatTime(ticket.updated_at))}`,
      ]),
      '',
      `📝 <b>${escapeHtml(ai.title || ticket.title)}</b>`,
      ticket.github_pr_url ? `\n🔗 <b>Pull Request</b>\n${escapeHtml(ticket.github_pr_url)}` : '',
      ticket.github_error ? `\n⚠️ <b>Lỗi GitHub</b> · ${escapeHtml(ticket.github_error)}` : '',
    ].filter(Boolean);
    const buttons: any[][] = [
      [uiButton('🔄 Làm mới', `ticket:status:${ticket.ticket_id}`)],
    ];
    if (ticket.github_pr_url) {
      buttons.push([{ text: '🔗 Mở Pull Request', url: ticket.github_pr_url }]);
    }
    buttons.push([uiButton('🆕 Báo lỗi mới', 'flow:new')]);
    await sendMessage(chatId, lines.join('\n'), {
      replyMarkup: { inline_keyboard: buttons },
    });
  }

  private async sendTicketDetail(chatId: string, ticketId: string): Promise<void> {
    const ticket = await getTicket(ticketId);
    if (!ticket) {
      await sendMessage(chatId, [
        uiHeader('🔎 <b>KHÔNG TÌM THẤY TICKET</b>'),
        '',
        `Mã: <code>${escapeHtml(ticketId)}</code>`,
      ].join('\n'));
      return;
    }
    const ai = ticket.ai || {};
    const lines = [
      uiHeader('📄 <b>CHI TIẾT SỰ CỐ</b>', `Mã · <code>${escapeHtml(ticket.ticket_id)}</code>`),
      '',
      uiCard([
        `📌 ${this.statusChip(ticket.status)}`,
        `👤 ${requesterKindLabel(ticket)}`,
        ticket.requester_name ? `🙍 Người báo · <b>${escapeHtml(ticket.requester_name)}</b>` : '',
        `🏷 ${escapeHtml(ai.suspected_area || 'UNKNOWN')} · ${severityLabel(ai.severity)}`,
        `🕒 ${escapeHtml(formatTime(ticket.created_at))}`,
        `🖼 ${ticket.attachments.length} ảnh · 💬 ${ticket.messages.length} lượt`,
      ]),
      '',
      uiSection(`📝 ${escapeHtml(ai.title || ticket.title)}`),
      escapeHtml(String(ai.summary || ticket.description || '')),
      ai.root_cause_hypothesis ? `\n🔎 <b>Nguyên nhân khả nghi</b>\n${escapeHtml(String(ai.root_cause_hypothesis))}` : '',
      Array.isArray(ai.fix_plan) && ai.fix_plan.length
        ? `\n🛠 <b>Hướng sửa</b>\n${uiNumbered(ai.fix_plan.map((step: string) => escapeHtml(step)))}`
        : '',
      ticket.github_pr_url ? `\n🔗 <b>Pull Request</b>\n${escapeHtml(ticket.github_pr_url)}` : '',
      ticket.github_error ? `\n⚠️ <b>Lỗi GitHub</b> · ${escapeHtml(ticket.github_error)}` : '',
      '',
      String(ticket.status || '').toUpperCase() === 'AWAITING_ADMIN'
        ? uiTip('Admin duyệt mới tạo nhánh + PR. AI không tự sửa production.')
        : uiTip('Yêu cầu đã được xử lý — không còn nút duyệt/từ chối.'),
    ].filter(Boolean);
    const canDecide = String(ticket.status || '').toUpperCase() === 'AWAITING_ADMIN';
    const text = lines.join('\n');
    const keyboard: any[][] = canDecide
      ? [
        [uiButton('✅ Duyệt & tạo PR', `dec:approve:${ticket.ticket_id}`), uiButton('❌ Từ chối', `dec:reject:${ticket.ticket_id}`)],
        [uiButton('🔄 Cập nhật', `ticket:status:${ticket.ticket_id}`)],
      ]
      : [[uiButton('🔄 Cập nhật', `ticket:status:${ticket.ticket_id}`)]];
    const sent = await sendMessage(chatId, text, {
      replyMarkup: { inline_keyboard: keyboard },
    });
    if (canDecide) {
      this.rememberTicketCard(
        String(ticket.ticket_id || ''),
        chatId,
        Number(sent?.result?.message_id || 0),
        text,
      );
    }
  }

  private async isAdminActor(chatId: string, chatType: string, userId: string): Promise<boolean> {
    const adminUsers = getAdminUserIds();
    // 1) User ID Telegram nằm trong danh sách Admin được duyệt.
    if (userId && adminUsers.includes(userId)) return true;

    // 2) Người đã xác minh chức vụ Admin/Giám đốc trong đúng phiên chat này.
    const session = await getSession(supportSessionKey(chatId, chatType, userId));
    const role = String(session?.data?.identity?.role || '');
    if (role === 'ADMIN' || role === 'DIRECTOR') return true;

    // 3) Chat riêng nằm trong SUPPORT_ADMIN_CHAT_IDS.
    if (!isGroupChat(chatType) && getAdminChatIds().includes(chatId)) return true;

    // 4) Nhóm Admin riêng nhưng chưa cấu hình SUPPORT_ADMIN_USER_IDS:
    //    vẫn cho duyệt để tương thích cấu hình cũ (khuyến nghị đặt user IDs).
    if (isGroupChat(chatType) && !adminUsers.length && getAdminChatIds().includes(chatId)) return true;

    return false;
  }

  private statusLabel(status: string): string {
    switch (String(status || '').toUpperCase()) {
      case 'AWAITING_ADMIN': return '⏳ Chờ Admin duyệt';
      case 'APPROVED': return '✅ Admin đã duyệt';
      case 'PR_CREATED': return '🚀 Đã tạo Pull Request';
      case 'REJECTED': return '❌ Đã từ chối';
      case 'CLOSED': return '📁 Đã đóng';
      default: return '🆕 Mới';
    }
  }

  /** Nhãn trạng thái có màu, dùng trong các thẻ thông tin. */
  private statusChip(status: string): string {
    switch (String(status || '').toUpperCase()) {
      case 'AWAITING_ADMIN': return uiChip('warn', 'Chờ Admin duyệt');
      case 'APPROVED': return uiChip('ok', 'Admin đã duyệt');
      case 'PR_CREATED': return uiChip('ok', 'Đã tạo Pull Request');
      case 'REJECTED': return uiChip('bad', 'Đã từ chối');
      case 'CLOSED': return uiChip('info', 'Đã đóng');
      default: return uiChip('info', 'Mới');
    }
  }

  private emitUpdate(entity: string, data?: unknown): void {
    try {
      const io = this.getIo?.();
      io?.emit?.('data:updated', { entity, data, timestamp: new Date().toISOString() });
    } catch { /* realtime best-effort */ }
  }

  async resolveAttachmentPath(ticketId: string, fileName: string): Promise<string | null> {
    await this.init();
    const safeTicket = String(ticketId || '').replace(/[^A-Za-z0-9._-]/g, '');
    const safeFile = path.basename(String(fileName || ''));
    if (!safeTicket || !safeFile) return null;
    const base = path.resolve(this.attachmentDir, safeTicket);
    const target = path.resolve(base, safeFile);
    if (!target.startsWith(base + path.sep)) return null;
    try {
      const stat = await fs.stat(target);
      return stat.isFile() ? target : null;
    } catch {
      return null;
    }
  }

  async listTickets(options: { status?: string; limit?: number } = {}): Promise<SupportTicket[]> {
    await this.init();
    return listStoredTickets(options);
  }

  async getTicket(ticketId: string): Promise<SupportTicket | null> {
    await this.init();
    return getTicket(ticketId);
  }

  async approveTicket(
    ticketId: string,
    adminChatId: string,
    note = '',
    source: 'telegram' | 'web' = 'web',
    options: { notifyRequester?: boolean; auto?: boolean } = {},
  ): Promise<SupportTicket> {
    await this.init();
    const ticket = await getTicket(ticketId);
    if (!ticket) throw new Error('Không tìm thấy yêu cầu');
    if (!['AWAITING_ADMIN', 'APPROVED'].includes(ticket.status)) {
      throw new Error(`Yêu cầu đang ở trạng thái ${this.statusLabel(ticket.status)}, không thể duyệt lại.`);
    }
    const auto = options.auto === true;

    let updated = await updateTicket(ticketId, {
      status: 'APPROVED',
      admin_decision: 'APPROVED',
      admin_chat_id: adminChatId,
      admin_note: note,
      github_error: '',
      auto_processed: auto ? true : ticket.auto_processed,
    });
    if (!updated) throw new Error('Không cập nhật được yêu cầu');

    if (isGithubAutoPrEnabled()) {
      try {
        const pr = await createIncidentPullRequest(updated);
        updated = await updateTicket(ticketId, {
          status: 'PR_CREATED',
          github_branch: pr.branch,
          github_pr_url: pr.prUrl,
          github_error: '',
        }) || updated;
      } catch (err: any) {
        const message = String(err?.message || err).slice(0, 500);
        recordSupportError({ source: 'support.github', message });
        updated = await updateTicket(ticketId, { github_error: message }) || updated;
      }
    } else {
      updated = await updateTicket(ticketId, {
        github_error: 'Chưa cấu hình GITHUB_TOKEN/GITHUB_REPO hoặc SUPPORT_GITHUB_AUTO_PR=0',
      }) || updated;
    }

    // Gỡ nút Duyệt/Từ chối trên thẻ sự cố ở mọi nhóm/chat ngay khi duyệt xong
    // (kể cả duyệt từ web hay sau khi bot restart).
    await this.retireTicketCards(ticketId, 'APPROVED').catch(() => undefined);

    if (options.notifyRequester !== false) {
      await this.notifyRequester(updated, [
        uiHeader(
          auto ? '⚡ <b>YÊU CẦU ĐÃ TỰ XỬ LÝ</b>' : '✅ <b>YÊU CẦU ĐÃ ĐƯỢC DUYỆT</b>',
          `Mã · <code>${escapeHtml(updated.ticket_id)}</code>`,
        ),
        '',
        uiCard([
          uiChip('ok', auto ? 'Nhóm Nội bộ xử lý tự động' : 'Admin đã phê duyệt'),
          updated.github_pr_url
            ? `🔗 ${escapeHtml(updated.github_pr_url)}`
            : '🛠 Admin sẽ xử lý và cập nhật tiếp.',
        ]),
        '',
        auto ? 'Yêu cầu đã được hệ thống ghi nhận và xử lý.' : 'Cảm ơn bạn đã báo lỗi!',
      ].join('\n'), {
        replyMarkup: {
          inline_keyboard: [[uiButton('📌 Theo dõi ticket', `ticket:status:${updated.ticket_id}`)]],
        },
      });
    }
    this.emitUpdate('support-tickets', { ticket_id: ticketId, status: updated.status, source });
    return updated;
  }

  async rejectTicket(
    ticketId: string,
    adminChatId: string,
    reason: string,
    source: 'telegram' | 'web' = 'web',
  ): Promise<SupportTicket> {
    await this.init();
    const ticket = await getTicket(ticketId);
    if (!ticket) throw new Error('Không tìm thấy yêu cầu');
    if (!['AWAITING_ADMIN', 'APPROVED'].includes(ticket.status)) {
      throw new Error(`Yêu cầu đang ở trạng thái ${this.statusLabel(ticket.status)}, không thể từ chối.`);
    }
    const updated = await updateTicket(ticketId, {
      status: 'REJECTED',
      admin_decision: 'REJECTED',
      admin_chat_id: adminChatId,
      admin_note: String(reason || '').slice(0, 2000),
    });
    if (!updated) throw new Error('Không cập nhật được yêu cầu');

    await this.retireTicketCards(ticketId, 'REJECTED').catch(() => undefined);
    await this.notifyRequester(updated, [
      uiHeader('ℹ️ <b>YÊU CẦU CHƯA ĐƯỢC DUYỆT</b>', `Mã · <code>${escapeHtml(updated.ticket_id)}</code>`),
      '',
      uiCard([
        uiChip('bad', 'Chưa duyệt sửa/deploy'),
        reason ? `📝 Lý do · ${escapeHtml(reason)}` : '',
      ]),
      '',
      'Nếu cần hỗ trợ thêm, bạn gửi yêu cầu mới nhé.',
    ].filter(Boolean).join('\n'), {
      replyMarkup: {
        inline_keyboard: [[uiButton('🆕 Báo lỗi mới', 'flow:new')]],
      },
    });
    this.emitUpdate('support-tickets', { ticket_id: ticketId, status: updated.status, source });
    return updated;
  }

  private async notifyRequester(
    ticket: SupportTicket,
    text: string,
    options: { replyMarkup?: any } = {},
  ): Promise<void> {
    if (!ticket.telegram_chat_id) return;
    try {
      // Trong nhóm, tag đúng người báo để họ nhận được thông báo.
      const isGroup = String(ticket.telegram_chat_id).startsWith('-');
      const body = isGroup && ticket.telegram_user_id
        ? `${this.mentionOf(ticket.telegram_user_id, ticket.requester_name)}\n${text}`
        : text;
      await sendMessage(ticket.telegram_chat_id, body, { replyMarkup: options.replyMarkup });
    } catch (err: any) {
      recordSupportError({ source: 'support.notify-requester', message: err?.message || err });
    }
  }

  async setWebhook(): Promise<{ ok: boolean; url?: string; description?: string }> {
    const url = getPublicWebhookUrl();
    if (!url) {
      return { ok: false, description: 'Chưa cấu hình SUPPORT_PUBLIC_WEBHOOK_URL hoặc PUBLIC_BASE_URL' };
    }
    const result = await setWebhook(url, getWebhookSecret() || undefined);
    return { ok: result.ok, url, description: result.description };
  }

  async deleteWebhook(): Promise<{ ok: boolean; description?: string }> {
    const result = await deleteWebhook();
    return { ok: result.ok, description: result.description };
  }

  async getTelegramMe(): Promise<{ ok: boolean; result?: any; description?: string }> {
    // Trang quản trị poll /support/status mỗi 15s; cache 2 phút để không gọi
    // Telegram API liên tục (dễ bị rate-limit).
    if (this.telegramMeCache && Date.now() - this.telegramMeCache.at < 120_000) {
      return this.telegramMeCache.result;
    }
    const result = await getMe();
    const normalized = { ok: result.ok, result: result.result, description: result.description };
    if (result.ok) this.telegramMeCache = { at: Date.now(), result: normalized };
    return normalized;
  }

  getWebhookSecret(): string {
    return getWebhookSecret();
  }

  async sendTestToAdmins(): Promise<{ sent: number; failed: number }> {
    const ids = getAdminChatIds();
    let sent = 0;
    let failed = 0;
    for (const id of ids) {
      const result = await sendMessage(id, [
        uiHeader('✅ <b>KẾT NỐI THÀNH CÔNG</b>', 'Bot hỗ trợ sự cố UBM đã sẵn sàng'),
        '',
        uiCard([
          uiChip('ok', 'Đang hoạt động'),
          'Bạn sẽ nhận thông báo khi có người báo lỗi.',
        ]),
      ].join('\n'));
      if (result.ok) sent += 1; else failed += 1;
    }
    return { sent, failed };
  }
}

export function createSupportBotService(deps: SupportBotDeps): SupportBotService {
  return new SupportBotService(deps);
}
