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
  isAiConfigured,
  type SupportAiDiagnosis,
} from './ai.client.js';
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
  verifyEmployeeIdentity,
  verifyPrivilegedRole,
} from './identity.service.js';
import {
  answerCallbackQuery,
  deleteMessage,
  deleteWebhook,
  downloadTelegramFile,
  editMessageReplyMarkup,
  escapeHtml,
  getFile,
  getMe,
  isTelegramConfigured,
  sendChatAction,
  sendMessage,
  sendPhoto,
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
  listTickets as listStoredTickets,
  saveSession,
  updateTicket,
  type SupportAttachment,
  type SupportDiagnosisRecord,
  type SupportMessage,
  type SupportSession,
  type SupportTicket,
} from './support.store.js';
import { recordSupportError } from './error-buffer.js';

const MAX_PHOTOS_PER_TICKET = 6;
const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
const MAX_USER_TURNS = 8;

interface SupportBotDeps {
  adapter: any;
  employeesService: {
    listEmployees: () => Promise<any[]>;
    getEmployee: (id: string) => Promise<any>;
  };
  getIo?: () => any;
  attachmentDir?: string;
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
 */
function getInternalGroupIds(): string[] {
  return splitIds(process.env.SUPPORT_INTERNAL_GROUP_IDS);
}

function isInternalGroup(chatId: string): boolean {
  return getInternalGroupIds().includes(String(chatId || ''));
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

function isAllowedSupportGroup(chatId: string): boolean {
  return getSupportGroupIds().includes(chatId)
    || getInternalGroupIds().includes(chatId)
    || getAdminChatIds().includes(chatId);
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

const UI_DIVIDER = '━━━━━━━━━━━━━━━';
const UI_BRAND = '🤖 <b>UBM SUPPORT AI</b>';

/** Khung tiêu đề thống nhất cho mọi màn hình. */
function uiHeader(title: string, subtitle?: string): string {
  return [
    UI_BRAND,
    ...(subtitle ? [`<i>${subtitle}</i>`] : []),
    UI_DIVIDER,
    '',
    title,
  ].join('\n');
}

function uiButton(text: string, callback_data: string) {
  return { text, callback_data };
}

/** Thanh tiến trình dạng chấm cho các bước xác minh / báo lỗi. */
function uiSteps(current: number, total: number, label: string): string {
  const safeTotal = Math.max(1, total);
  const safeCurrent = Math.min(Math.max(0, current), safeTotal);
  const dots = '●'.repeat(safeCurrent) + '○'.repeat(safeTotal - safeCurrent);
  return `${dots} <b>Bước ${safeCurrent}/${safeTotal}</b> · ${label}`;
}

/** Dòng ghi chú nhỏ cuối thẻ. */
function uiTip(text: string): string {
  return `${UI_DIVIDER}\n<i>${text}</i>`;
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

/** Bàn phím chào theo loại nhóm: nội bộ / nhân viên cửa hàng / đầy đủ. */
export function buildWelcomeKeyboard(options: {
  internal?: boolean;
  employeeOnly?: boolean;
  branch?: string;
} = {}) {
  const { internal = false, employeeOnly = false, branch = '' } = options;
  if (internal) {
    return {
      inline_keyboard: [
        [uiButton('🛡 Bắt đầu xác minh nội bộ', 'id:privileged')],
        [uiButton('❓ Hướng dẫn', 'help:main'), uiButton('🆔 Chat ID', 'id:chat')],
      ],
    };
  }
  if (employeeOnly) {
    return {
      inline_keyboard: [
        [uiButton(branch ? `👤 Nhân viên - ${branch}` : '👤 Tôi là nhân viên', 'id:employee')],
        [uiButton('❓ Hướng dẫn', 'help:main'), uiButton('🆔 Chat ID', 'id:chat')],
      ],
    };
  }
  return {
    inline_keyboard: [
      [uiButton('👤 Tôi là nhân viên', 'id:employee')],
      [uiButton('🛡 Admin / HR / Kế toán / Giám đốc', 'id:privileged')],
      [uiButton('❓ Hướng dẫn', 'help:main'), uiButton('🆔 Chat ID', 'id:chat')],
    ],
  };
}

export class SupportBotService {
  private adapter: any;
  private employeesService: SupportBotDeps['employeesService'];
  private getIo?: () => any;
  private attachmentDir: string;
  private employeesCache: { at: number; rows: any[] } | null = null;
  private telegramMeCache: { at: number; result: { ok: boolean; result?: any; description?: string } } | null = null;
  private chatQueues = new Map<string, Promise<void>>();
  private initPromise: Promise<void> | null = null;

  constructor(deps: SupportBotDeps) {
    this.adapter = deps.adapter;
    this.employeesService = deps.employeesService;
    this.getIo = deps.getIo;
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
          { command: 'gui', description: 'Gửi Admin ngay' },
          { command: 'trangthai', description: 'Xem ticket gần nhất' },
          { command: 'help', description: 'Hướng dẫn sử dụng' },
          { command: 'huy', description: 'Hủy phiên hiện tại' },
          { command: 'id', description: 'Lấy Chat ID nhóm & User ID' },
        ]),
        setMyShortDescription('Trợ lý AI hỗ trợ sự cố UBM 24/7'),
        setMyDescription([
          '🤖 Trợ lý AI hỗ trợ sự cố hệ thống UBM.',
          '',
          'Gửi mô tả lỗi kèm ảnh chụp màn hình để được chẩn đoán và chuyển Admin xử lý.',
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
        groupMode: getSupportGroupIds().length > 0 || getInternalGroupIds().length > 0 || getAdminChatIds().some(id => id.startsWith('-')),
      },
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
      ? '\n\n🔒 <i>Bạn đang ở trong nhóm — thành viên khác có thể thấy nội dung và SĐT. Cần bảo mật, hãy nhắn riêng bot.</i>'
      : '';
  }

  private welcomeKeyboard(internal = false, employeeOnly = false, branch = '') {
    return buildWelcomeKeyboard({ internal, employeeOnly, branch });
  }

  private async sendWelcome(chatId: string, text?: string, isGroup = false, chatTitle = ''): Promise<void> {
    const internal = isInternalGroup(chatId);
    const employeeOnly = !internal && isEmployeeOnlyGroup(chatId);
    const branch = employeeOnly ? branchFromGroupTitle(chatTitle) : '';
    const base = text || (internal
      ? [
        uiHeader('🛡 <b>Nhóm Nội bộ</b>', 'Chỉ dành cho Admin · HR · Kế toán · Giám đốc'),
        '',
        '👋 Chào mừng bạn!',
        '',
        'Nhóm này chỉ hỗ trợ <b>nội bộ</b>. Để báo lỗi, bạn cần xác minh:',
        '1️⃣ Chọn chức vụ',
        '2️⃣ Nhập mã PIN nội bộ',
        '',
        '👇 <b>Bấm nút bên dưới để bắt đầu</b>',
        uiTip('Nhân viên thường vui lòng báo lỗi tại nhóm hỗ trợ chung.'),
      ].join('\n')
      : employeeOnly
        ? [
          uiHeader(
            '👋 <b>Xin chào!</b>',
            branch ? `Hỗ trợ nhân viên · Chi nhánh ${branch}` : 'Hỗ trợ nhân viên · Hoạt động 24/7',
          ),
          '',
          '<b>Mình có thể giúp bạn</b>',
          '📸 Đọc ảnh chụp màn hình lỗi',
          '🧠 Chẩn đoán nguyên nhân',
          '🛠 Đề xuất hướng sửa',
          '📨 Chuyển Admin duyệt &amp; tạo Pull Request',
          '',
          '👇 <b>Bấm nút bên dưới để bắt đầu báo lỗi</b>',
        ].join('\n')
        : [
          uiHeader('👋 <b>Xin chào!</b>', 'Trợ lý sự cố hệ thống · Hoạt động 24/7'),
          '',
          '<b>Mình có thể giúp bạn</b>',
          '📸 Đọc ảnh chụp màn hình lỗi',
          '🧠 Chẩn đoán nguyên nhân',
          '🛠 Đề xuất hướng sửa',
          '📨 Chuyển Admin duyệt &amp; tạo Pull Request',
          '',
          '👇 <b>Chọn vai trò để bắt đầu</b>',
        ].join('\n'));
    const body = isGroup && !internal
      ? `${base}\n\n${uiTip('Bạn đang ở trong nhóm — nội dung và SĐT có thể hiện trước thành viên khác. Cần bảo mật thì nhắn riêng bot.')}`
      : base;
    await sendMessage(chatId, body, { replyMarkup: this.welcomeKeyboard(internal, employeeOnly, branch) });
  }

  private async sendChatInfo(
    chatId: string,
    chatType: string,
    userId: string,
    username: string,
    isGroup: boolean,
  ): Promise<void> {
    await sendMessage(chatId, [
      uiHeader('🆔 <b>Thông tin chat</b>', 'Dùng để cấu hình bot'),
      '',
      `💬 <b>Chat ID</b>\n<code>${escapeHtml(chatId)}</code>`,
      `📦 <b>Loại chat</b> · ${escapeHtml(chatType)}`,
      `👤 <b>User ID</b>\n<code>${escapeHtml(userId || 'N/A')}</code>`,
      username ? `🔗 <b>Username</b> · @${escapeHtml(username)}` : '',
      isGroup
        ? uiTip('Thêm Chat ID nhóm vào <code>SUPPORT_SUPPORT_GROUP_IDS</code> (hoặc <code>SUPPORT_ADMIN_CHAT_IDS</code>) rồi khởi động lại backend.')
        : '',
    ].filter(Boolean).join('\n'));
  }

  private async sendHelp(chatId: string, isGroup = false, chatTitle = ''): Promise<void> {
    const internal = isInternalGroup(chatId);
    if (internal) {
      await sendMessage(chatId, [
        uiHeader('❓ <b>Hướng dẫn nhóm Nội bộ</b>', 'Chỉ Admin · HR · Kế toán · Giám đốc'),
        '',
        '<b>⚡ Quy trình</b>',
        '1. Bấm <b>Bắt đầu xác minh nội bộ</b>',
        '2. Chọn đúng chức vụ',
        '3. Nhập mã PIN nội bộ',
        '4. Mô tả sự cố, gửi ảnh nếu có',
        '5. Gõ /gui hoặc bấm <b>Gửi Admin</b>',
        '',
        '<b>Lệnh chính</b>',
        '/start — Bắt đầu lại',
        '/gui — Gửi Admin khi đã mô tả xong',
        '/trangthai — Xem ticket gần nhất',
        '/huy — Hủy phiên hiện tại',
        '/id — Lấy Chat ID nhóm &amp; User ID',
        '',
        uiTip('🔒 Không chia sẻ mã PIN cho người khác.'),
      ].join('\n'), {
        replyMarkup: {
          inline_keyboard: [
            [uiButton('🛡 Bắt đầu xác minh nội bộ', 'id:privileged')],
          ],
        },
      });
      return;
    }
    if (isEmployeeOnlyGroup(chatId)) {
      const branch = branchFromGroupTitle(chatTitle);
      await sendMessage(chatId, [
        uiHeader(
          '❓ <b>Hướng dẫn báo lỗi</b>',
          branch ? `Nhân viên · Chi nhánh ${branch}` : 'Dành cho nhân viên cửa hàng',
        ),
        '',
        '<b>⚡ Quy trình</b>',
        '1. Bấm <b>Tôi là nhân viên</b>',
        '2. Nhập <b>Mã NV</b>',
        '3. Nhập <b>SĐT</b> đã đăng ký',
        '4. Mô tả sự cố, gửi ảnh nếu có',
        '5. Gõ /gui hoặc bấm <b>Gửi Admin</b>',
        '',
        '<b>Lệnh chính</b>',
        '/start — Bắt đầu lại',
        '/gui — Gửi Admin khi đã mô tả xong',
        '/trangthai — Xem ticket gần nhất',
        '/huy — Hủy phiên hiện tại',
        '/id — Lấy Chat ID nhóm &amp; User ID',
        '',
        uiTip('🔒 Không gửi mật khẩu, PIN, CCCD hay số tài khoản ngân hàng.'),
        isGroup ? '⚠️ <i>Trong nhóm, nội dung và SĐT có thể bị thành viên khác nhìn thấy.</i>' : '',
      ].filter(Boolean).join('\n'), {
        replyMarkup: {
          inline_keyboard: [
            [uiButton(branch ? `👤 Nhân viên - ${branch}` : '🚀 Bắt đầu báo lỗi', 'id:employee')],
          ],
        },
      });
      return;
    }
    await sendMessage(chatId, [
      uiHeader('❓ <b>Hướng dẫn sử dụng</b>', 'Mọi thứ bạn cần trong 30 giây'),
      '',
      '<b>⚡ Lệnh chính</b>',
      '/start — Bắt đầu báo lỗi',
      '/gui — Gửi Admin khi đã mô tả xong',
      '/trangthai — Xem ticket gần nhất',
      '/huy — Hủy phiên hiện tại',
      '/id — Lấy Chat ID nhóm &amp; User ID',
      '',
      '<b>💡 Mẹo để AI chẩn đoán tốt hơn</b>',
      '• Gửi ảnh chụp màn hình lỗi',
      '• Nói rõ thao tác đang làm khi lỗi',
      '• Ghi thời điểm và tài khoản gặp lỗi',
      '',
      uiTip('🔒 Không gửi mật khẩu, PIN, CCCD hay số tài khoản ngân hàng.'),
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

  private async sendCancelled(chatId: string): Promise<void> {
    await sendMessage(chatId, [
      uiHeader('🛑 <b>Đã hủy phiên</b>'),
      '',
      'Không có thay đổi nào được gửi tới Admin.',
      'Bạn có thể bắt đầu lại bất cứ lúc nào.',
    ].join('\n'), {
      replyMarkup: { inline_keyboard: [[uiButton('🚀 Bắt đầu lại', 'flow:new')]] },
    });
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
      if (group && !isAllowedSupportGroup(chatId)) {
        // Nhóm chưa cấu hình: chỉ trả lời lệnh trợ giúp để Admin biết cách bật.
        if (command === '/start' || command === '/help' || command === '/trogiup') {
          await sendMessage(chatId, [
            uiHeader('⚠️ <b>Nhóm chưa được cấu hình</b>'),
            '',
            'Nhóm này chưa bật nhận yêu cầu hỗ trợ.',
            `💬 Chat ID: <code>${escapeHtml(chatId)}</code>`,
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
          await sendMessage(chatId, [
            uiHeader('📭 <b>Chưa có nội dung để gửi</b>'),
            '',
            'Hãy mô tả lỗi hoặc gửi ảnh chụp màn hình trước, rồi gõ /gui.',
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
            uiHeader('🎫 <b>Chưa có ticket</b>'),
            '',
            'Bạn chưa gửi yêu cầu nào.',
          ].join('\n'), {
            replyMarkup: { inline_keyboard: [[uiButton('🚀 Báo lỗi ngay', 'flow:new')]] },
          });
          return;
        }
        await this.sendStatusCard(chatId, ticketId);
        return;
      }
      await sendMessage(chatId, [
        uiHeader('❔ <b>Lệnh chưa hỗ trợ</b>'),
        '',
        'Gõ /help để xem hướng dẫn, hoặc /start để bắt đầu báo lỗi.',
      ].join('\n'), {
        replyMarkup: {
          inline_keyboard: [
            [uiButton('❓ Hướng dẫn', 'help:main')],
            [uiButton('🚀 Bắt đầu', 'flow:new')],
          ],
        },
      });
      return;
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
        uiHeader('👋 <b>Bạn cần hỗ trợ sự cố nào?</b>', 'Chọn vai trò để bắt đầu'),
        '',
        'Mình sẽ xác minh danh tính trước khi ghi nhận lỗi.',
      ].join('\n'), group);
      return;
    }

    if (session.state === 'AWAIT_EMPLOYEE_CODE') {
      const code = normalizeEmployeeCode(text);
      if (!code || code.length < 4) {
        await sendMessage(chatId, [
          uiHeader('⚠️ <b>Mã NV chưa đúng</b>', 'Bước 1/3 · Danh tính'),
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
        uiHeader('📞 <b>Xác minh số điện thoại</b>', 'Bước 2/3 · Danh tính'),
        '',
        `✅ Đã nhận mã <b>${escapeHtml(code)}</b>`,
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
      uiHeader('🛡 <b>Xác minh chức vụ</b>', 'Dành cho Admin · HR · Kế toán · Giám đốc'),
      '',
      ...(prefix ? [prefix, ''] : []),
      '👇 <b>Chọn đúng chức vụ của bạn</b>',
      uiTip('Sau khi chọn chức vụ, bạn sẽ nhập mã PIN tương ứng.'),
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

    if (data === 'id:employee') {
      if (isInternalGroup(chatId)) {
        await answerCallbackQuery(callbackId, 'Nhóm Nội bộ chỉ dành cho Admin/HR/Kế toán/Giám đốc');
        await sendMessage(chatId, [
          uiHeader('⛔ <b>Không đúng nhóm</b>', 'Nhóm Nội bộ'),
          '',
          'Nhóm này chỉ hỗ trợ <b>Admin · HR · Kế toán · Giám đốc</b>.',
          '',
          'Nhân viên vui lòng báo lỗi tại nhóm hỗ trợ chung.',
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
        uiHeader('👤 <b>Xác minh nhân viên</b>', 'Bảo mật thông tin trước khi ghi nhận lỗi'),
        '',
        ...(group ? [this.mentionOf(userId, fullName), ''] : []),
        uiSteps(1, 3, 'Danh tính'),
        '',
        'Vui lòng nhập <b>Mã nhân viên</b> của bạn.',
        'Ví dụ: <code>UBM_NV000001</code> hoặc <code>000001</code>',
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
          uiHeader('⛔ <b>Nhóm nhân viên</b>', 'Chỉ dành cho nhân viên cửa hàng'),
          '',
          'Nhóm này không dùng xác minh Admin/HR/Kế toán/Giám đốc.',
          'Vui lòng bấm <b>Tôi là nhân viên</b> để báo lỗi.',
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
          uiHeader('📭 <b>Chưa có nội dung</b>'),
          '',
          'Hãy mô tả lỗi hoặc gửi ảnh chụp màn hình trước, rồi gửi Admin.',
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
            uiHeader('✅ <b>Đã duyệt yêu cầu</b>'),
            '',
            `👤 ${this.mentionOf(userId, fullName, 'Admin')} đã phê duyệt`,
            `🎫 <code>${escapeHtml(ticketId)}</code>`,
            ticket?.github_pr_url
              ? `🔗 <b>Pull Request</b>\n${escapeHtml(ticket.github_pr_url)}`
              : '',
            ticket?.github_pr_url
              ? uiTip('Admin vào GitHub kiểm tra và merge vào nhánh <code>vps</code> để phát hành.')
              : uiTip('GitHub chưa cấu hình nên chưa tạo PR — xem tab Sự cố &amp; AI trên web quản trị.'),
          ].filter(Boolean).join('\n'));
          // Bỏ nút trên thẻ cũ để tránh bấm duyệt lặp.
          const messageId = Number(query?.message?.message_id || 0);
          if (messageId) {
            await editMessageReplyMarkup(chatId, messageId).catch(() => undefined);
          }
        } catch (err: any) {
          await sendMessage(chatId, [
            uiHeader('❌ <b>Không duyệt được</b>'),
            '',
            escapeHtml(err?.message || String(err)),
          ].join('\n'));
        }
        return;
      }
      if (action === 'reject') {
        await answerCallbackQuery(callbackId, 'Nhập lý do từ chối');
        const session = await this.loadSession(sessionKey);
        session.state = 'AWAIT_REJECT_REASON';
        session.data.reject_ticket_id = ticketId;
        await this.save(session);
        await sendMessage(chatId, [
          uiHeader('📝 <b>Lý do từ chối</b>'),
          '',
          `${this.mentionOf(userId, fullName, 'Admin')} nhập lý do cho yêu cầu`,
          `🎫 <code>${escapeHtml(ticketId)}</code>`,
          '',
          'Lý do sẽ được gửi lại cho người báo.',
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

  private async handleEmployeePhone(session: SupportSession, chatId: string, text: string): Promise<void> {
    const phone = normalizePhoneDigits(text);
    if (phone.length < 9) {
      await sendMessage(chatId, [
        uiHeader('📞 <b>Số điện thoại chưa hợp lệ</b>', 'Bước 2/3 · Xác minh'),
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
          uiHeader('🔒 <b>Tạm khóa xác minh</b>'),
          '',
          'Mình chưa xác minh được sau 3 lần thử.',
          '',
          'Vui lòng kiểm tra lại <b>Mã NV / SĐT</b> hoặc liên hệ Admin để được hỗ trợ.',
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
        uiHeader('⚠️ <b>Chưa xác minh được</b>', 'Bước 2/3 · Xác minh'),
        '',
        `❌ ${escapeHtml(reason)}`,
        '',
        `Bạn nhập lại <b>số điện thoại</b> giúp mình.`,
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
      uiHeader('✅ <b>Xác minh thành công</b>', 'Bước 3/3 · Mô tả sự cố'),
      '',
      `👤 <b>${escapeHtml(employee?.full_name || 'Nhân viên')}</b>`,
      `🆔 Mã NV · <code>${escapeHtml(employee?.employee_code || '')}</code>`,
      '',
      uiSteps(3, 3, 'Mô tả sự cố'),
      '',
      '📝 <b>Mô tả lỗi</b> bạn đang gặp.',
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
        uiHeader('🔑 <b>Nhập mã PIN nội bộ</b>', 'Bước 2/3 · Xác minh chức vụ'),
        '',
        `Chức vụ: <b>${escapeHtml(roleLabel(role))}</b>`,
        '',
        'Nhập <b>mã PIN</b> tương ứng với chức vụ của bạn.',
        uiTip('Mỗi chức vụ có mã PIN riêng. Không chia sẻ cho người khác.'),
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
          uiHeader('🔒 <b>Tạm khóa xác minh</b>'),
          '',
          'Sai mã PIN 3 lần.',
          '',
          'Vui lòng thử lại sau, hoặc liên hệ Admin để được cấp lại PIN.',
        ].join('\n'), {
          replyMarkup: { inline_keyboard: [[uiButton('🔄 Thử lại', 'flow:new')]] },
        });
        return;
      }
      const warning = await sendMessage(chatId, [
        uiHeader('⚠️ <b>Mã PIN chưa đúng</b>'),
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
    await sendMessage(chatId, [
      uiHeader('✅ <b>Xác minh thành công</b>', 'Bước 3/3 · Mô tả sự cố'),
      '',
      `🛡 Chức vụ: <b>${escapeHtml(roleLabel(role))}</b>`,
      '🔒 Mã PIN đã được xóa khỏi cuộc trò chuyện.',
      '',
      uiSteps(3, 3, 'Mô tả sự cố'),
      '',
      '📝 <b>Mô tả sự cố</b> bạn đang gặp.',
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
    if (!ticketId) {
      await sendMessage(chatId, [
        uiHeader('🔎 <b>Không tìm thấy yêu cầu</b>'),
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
        uiHeader('❌ <b>Đã từ chối yêu cầu</b>'),
        '',
        `🎫 <code>${escapeHtml(ticketId)}</code>`,
        `📝 Lý do: ${escapeHtml(text.trim())}`,
        '',
        'Người báo đã được thông báo.',
      ].join('\n'));
    } catch (err: any) {
      await sendMessage(chatId, [
        uiHeader('❌ <b>Không từ chối được</b>'),
        '',
        escapeHtml(err?.message || String(err)),
      ].join('\n'));
    }
    session.state = 'IDLE';
    delete session.data.reject_ticket_id;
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
        uiHeader('⌛ <b>Phiên đã hết</b>'),
        '',
        'Phiên xác minh không còn hiệu lực.',
        'Bạn bắt đầu lại để tiếp tục báo lỗi nhé.',
      ].join('\n'), {
        replyMarkup: { inline_keyboard: [[uiButton('🚀 Bắt đầu lại', 'flow:new')]] },
      });
      return;
    }
    if (isInternalGroup(chatId) && identity.kind !== 'PRIVILEGED') {
      await sendMessage(chatId, [
        uiHeader('⛔ <b>Nhóm Nội bộ</b>', 'Chỉ Admin · HR · Kế toán · Giám đốc'),
        '',
        'Bạn cần xác minh chức vụ và mã PIN trước khi báo lỗi tại nhóm này.',
      ].join('\n'), {
        replyMarkup: { inline_keyboard: [[uiButton('🛡 Bắt đầu xác minh nội bộ', 'id:privileged')]] },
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
        uiHeader('📎 <b>Chưa nhận được nội dung</b>'),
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
        diagnosis = fallbackDiagnosis(
          'Mình đã ghi nhận nội dung bạn gửi, nhưng trợ lý AI đang bận nên chưa phân tích được ngay. Bạn có thể gõ /gui để chuyển Admin xem trước, hoặc thử lại sau ít phút.',
        );
      }
    } else {
      diagnosis = fallbackDiagnosis(
        'Mình đã ghi nhận nội dung bạn gửi. Hiện trợ lý AI chưa được cấu hình, bạn gõ /gui để chuyển Admin xử lý nhé.',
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
      '🤖 UBM SUPPORT AI · CHẨN ĐOÁN',
      '━━━━━━━━━━━━━━━',
      '',
      String(diagnosis.reply || '').trim() || 'Mình đã ghi nhận nội dung bạn gửi.',
      '',
      '━━━━━━━━━━━━━━━',
      '💡 AI chẩn đoán sơ bộ — Admin sẽ kiểm tra trước khi sửa.',
    ].join('\n'), { parseMode: '' });

    const needMore = diagnosis.need_more_info || session.data.user_turns < 1;
    if (needMore && Number(session.data.user_turns) < MAX_USER_TURNS) {
      const questions = Array.isArray(diagnosis.requested_info) && diagnosis.requested_info.length
        ? `\n\n<b>Bạn bổ sung giúp mình</b>\n${diagnosis.requested_info.slice(0, 2).map(item => `• ${escapeHtml(item)}`).join('\n')}`
        : '';
      await sendMessage(chatId, [
        uiHeader('📎 <b>Cần thêm thông tin</b>', 'Bạn gửi thêm để AI chẩn đoán chính xác hơn'),
        '',
        '• Gửi thêm <b>ảnh chụp màn hình</b>',
        '• Mô tả thao tác đang làm khi lỗi',
        questions,
        uiTip('Khi đã đủ thông tin, gõ /gui hoặc bấm nút bên dưới để chuyển Admin.'),
      ].filter(Boolean).join('\n'), {
        replyMarkup: {
          inline_keyboard: [
            [uiButton('📨 Gửi Admin', 'flow:send')],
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
        uiHeader('⌛ <b>Phiên đã hết</b>'),
        '',
        'Phiên xác minh không còn hiệu lực. Bạn bắt đầu lại nhé.',
      ].join('\n'), {
        replyMarkup: { inline_keyboard: [[uiButton('🚀 Bắt đầu lại', 'flow:new')]] },
      });
      return;
    }
    const messages = Array.isArray(session.data.messages) ? session.data.messages as SupportMessage[] : [];
    const attachments = Array.isArray(session.data.attachments) ? session.data.attachments as SupportAttachment[] : [];
    const diagnosis = (session.data.last_diagnosis || {}) as SupportDiagnosisRecord;
    if (!messages.length) {
      await sendMessage(chatId, [
        uiHeader('📭 <b>Chưa có nội dung để gửi</b>'),
        '',
        'Bạn mô tả lỗi hoặc gửi ảnh chụp màn hình trước nhé.',
      ].join('\n'), {
        replyMarkup: { inline_keyboard: [[uiButton('✖️ Hủy', 'flow:cancel')]] },
      });
      return;
    }

    const ticketId = String(session.data.draft_id || ticketCode());
    const firstUserText = messages.find(item => item.role === 'user')?.text || '';
    const title = String(diagnosis.title || '').trim()
      || (firstUserText ? firstUserText.slice(0, 90) : 'Sự cố từ Telegram');
    const ticket: SupportTicket = {
      ticket_id: ticketId,
      status: 'AWAITING_ADMIN',
      requester_kind: identity.kind,
      requester_role: identity.kind === 'EMPLOYEE' ? 'EMPLOYEE' : identity.role,
      employee_id: identity.employee_id,
      employee_code: identity.employee_code,
      requester_name: identity.full_name,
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
      created_at: nowIso(),
      updated_at: nowIso(),
    };

    await createTicket(ticket);
    session.state = 'DONE';
    session.data.last_ticket_id = ticketId;
    session.data.draft_id = '';
    session.data.messages = [];
    session.data.attachments = [];
    session.data.user_turns = 0;
    session.data.last_diagnosis = {};
    await this.save(session);

    const groupTicket = isGroupChat(String(session.data.chat_type || 'private'));
    await sendMessage(chatId, [
      uiHeader('📨 <b>Đã gửi Admin xử lý</b>', groupTicket ? undefined : 'Yêu cầu của bạn đã được ghi nhận'),
      '',
      ...(groupTicket ? [this.mentionOf(String(session.data.telegram_user_id || ''), String(session.data.sender_name || '')), ''] : []),
      `🎫 <b>Mã yêu cầu</b>\n<code>${escapeHtml(ticketId)}</code>`,
      `🕒 ${escapeHtml(formatTime(ticket.created_at))}`,
      `🖼 Ảnh đính kèm · <b>${attachments.length}</b>`,
      `💬 Hội thoại · <b>${messages.length}</b> lượt`,
      forced ? '' : '✅ Mình đã tổng hợp nội dung và ảnh chụp.',
      '',
      uiSteps(3, 3, 'Đã chuyển Admin'),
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

  private async notifyAdmins(ticket: SupportTicket): Promise<void> {
    const adminIds = getAdminChatIds();
    if (!adminIds.length) {
      console.warn('[support-bot] Không có SUPPORT_ADMIN_CHAT_IDS — bỏ qua thông báo Telegram cho ticket', ticket.ticket_id);
      return;
    }
    const ai = ticket.ai || {};
    const header = [
      uiHeader('🚨 <b>Sự cố mới cần duyệt</b>', ticket.ticket_id),
      '',
      `👤 <b>${escapeHtml(ticket.requester_name || 'Người báo')}</b>`,
      requesterKindLabel(ticket),
      ticket.requester_phone ? `📞 ${escapeHtml(maskPhone(ticket.requester_phone))}` : '',
      `🏷 ${escapeHtml(ai.suspected_area || 'UNKNOWN')} · ${severityLabel(ai.severity)}`,
      `🕒 ${escapeHtml(formatTime(ticket.created_at))}`,
      `🖼 ${ticket.attachments.length} ảnh · 💬 ${ticket.messages.length} lượt`,
      '',
      `📝 <b>${escapeHtml(ai.title || ticket.title)}</b>`,
      escapeHtml(String(ai.summary || ticket.description || '').slice(0, 1200)),
      ai.root_cause_hypothesis ? `\n🔎 <b>Nguyên nhân khả nghi</b>\n${escapeHtml(String(ai.root_cause_hypothesis).slice(0, 900))}` : '',
      Array.isArray(ai.fix_plan) && ai.fix_plan.length
        ? `\n🛠 <b>Hướng sửa đề xuất</b>\n${ai.fix_plan.slice(0, 6).map((step, i) => `${i + 1}. ${escapeHtml(step)}`).join('\n')}`
        : '',
      uiTip('AI chỉ đề xuất. Admin duyệt mới tạo nhánh + PR, không tự sửa production.'),
    ].filter(Boolean).join('\n');

    for (const adminId of adminIds) {
      try {
        for (let i = 0; i < ticket.attachments.slice(0, 3).length; i++) {
          const file = ticket.attachments[i];
          await sendPhoto(adminId, file.file_id, `📸 Ảnh ${i + 1}/${ticket.attachments.length} · <code>${escapeHtml(ticket.ticket_id)}</code>`);
        }
        await sendMessage(adminId, header, {
          replyMarkup: {
            inline_keyboard: [
              [
                uiButton('✅ Duyệt & tạo PR', `dec:approve:${ticket.ticket_id}`),
                uiButton('❌ Từ chối', `dec:reject:${ticket.ticket_id}`),
              ],
              [uiButton('👁 Xem chi tiết', `dec:detail:${ticket.ticket_id}`)],
            ],
          },
        });
      } catch (err: any) {
        recordSupportError({ source: 'support.notify-admin', message: err?.message || err });
      }
    }
  }

  private async sendStatusCard(chatId: string, ticketId: string): Promise<void> {
    const ticket = await getTicket(ticketId);
    if (!ticket) {
      await sendMessage(chatId, [
        uiHeader('🔎 <b>Không tìm thấy ticket</b>'),
        '',
        `Mã: <code>${escapeHtml(ticketId)}</code>`,
      ].join('\n'), {
        replyMarkup: { inline_keyboard: [[uiButton('🆕 Báo lỗi mới', 'flow:new')]] },
      });
      return;
    }
    const ai = ticket.ai || {};
    const lines = [
      uiHeader('🎫 <b>Theo dõi ticket</b>', ticket.ticket_id),
      '',
      `📌 <b>Trạng thái</b> · ${escapeHtml(this.statusLabel(ticket.status))}`,
      `👤 ${requesterKindLabel(ticket)}`,
      `🏷 ${escapeHtml(ai.suspected_area || 'UNKNOWN')} · ${severityLabel(ai.severity)}`,
      `🕒 <b>Cập nhật</b> · ${escapeHtml(formatTime(ticket.updated_at))}`,
      '',
      `📝 ${escapeHtml(ai.title || ticket.title)}`,
      ticket.github_pr_url ? `\n🔗 <b>Pull Request</b>\n${escapeHtml(ticket.github_pr_url)}` : '',
      ticket.github_error ? `\n⚠️ <b>Lỗi GitHub</b> · ${escapeHtml(ticket.github_error)}` : '',
    ].filter(Boolean);
    const buttons: any[][] = [
      [uiButton('🔄 Cập nhật', `ticket:status:${ticket.ticket_id}`)],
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
        uiHeader('🔎 <b>Không tìm thấy ticket</b>'),
        '',
        `Mã: <code>${escapeHtml(ticketId)}</code>`,
      ].join('\n'));
      return;
    }
    const ai = ticket.ai || {};
    const lines = [
      uiHeader('📄 <b>Chi tiết sự cố</b>', ticket.ticket_id),
      '',
      `📌 <b>Trạng thái</b> · ${escapeHtml(this.statusLabel(ticket.status))}`,
      `👤 ${requesterKindLabel(ticket)}`,
      ticket.requester_name ? `🙍 Người báo · <b>${escapeHtml(ticket.requester_name)}</b>` : '',
      `🏷 ${escapeHtml(ai.suspected_area || 'UNKNOWN')} · ${severityLabel(ai.severity)}`,
      `🕒 ${escapeHtml(formatTime(ticket.created_at))}`,
      '',
      `📝 <b>${escapeHtml(ai.title || ticket.title)}</b>`,
      escapeHtml(String(ai.summary || ticket.description || '')),
      ai.root_cause_hypothesis ? `\n🔎 <b>Nguyên nhân khả nghi</b>\n${escapeHtml(String(ai.root_cause_hypothesis))}` : '',
      Array.isArray(ai.fix_plan) && ai.fix_plan.length
        ? `\n🛠 <b>Hướng sửa</b>\n${ai.fix_plan.map((step, i) => `${i + 1}. ${escapeHtml(step)}`).join('\n')}`
        : '',
      ticket.github_pr_url ? `\n🔗 <b>Pull Request</b>\n${escapeHtml(ticket.github_pr_url)}` : '',
      ticket.github_error ? `\n⚠️ <b>Lỗi GitHub</b> · ${escapeHtml(ticket.github_error)}` : '',
      uiTip(`🖼 ${ticket.attachments.length} ảnh · 💬 ${ticket.messages.length} lượt hội thoại`),
    ].filter(Boolean);
    await sendMessage(chatId, lines.join('\n'), {
      replyMarkup: {
        inline_keyboard: [
          [uiButton('✅ Duyệt & tạo PR', `dec:approve:${ticket.ticket_id}`), uiButton('❌ Từ chối', `dec:reject:${ticket.ticket_id}`)],
          [uiButton('🔄 Cập nhật', `ticket:status:${ticket.ticket_id}`)],
        ],
      },
    });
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
  ): Promise<SupportTicket> {
    await this.init();
    const ticket = await getTicket(ticketId);
    if (!ticket) throw new Error('Không tìm thấy yêu cầu');
    if (!['AWAITING_ADMIN', 'APPROVED'].includes(ticket.status)) {
      throw new Error(`Yêu cầu đang ở trạng thái ${this.statusLabel(ticket.status)}, không thể duyệt lại.`);
    }

    let updated = await updateTicket(ticketId, {
      status: 'APPROVED',
      admin_decision: 'APPROVED',
      admin_chat_id: adminChatId,
      admin_note: note,
      github_error: '',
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

    await this.notifyRequester(updated, [
      uiHeader('✅ <b>Yêu cầu đã được duyệt</b>', updated.ticket_id),
      '',
      'Admin đã phê duyệt báo lỗi của bạn.',
      updated.github_pr_url
        ? `🔗 <b>Pull Request</b>\n${escapeHtml(updated.github_pr_url)}`
        : '🛠 Admin sẽ xử lý và cập nhật tiếp.',
      '',
      'Cảm ơn bạn đã báo lỗi!',
    ].join('\n'), {
      replyMarkup: {
        inline_keyboard: [[uiButton('📌 Theo dõi ticket', `ticket:status:${updated.ticket_id}`)]],
      },
    });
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

    await this.notifyRequester(updated, [
      uiHeader('ℹ️ <b>Yêu cầu chưa được duyệt</b>', updated.ticket_id),
      '',
      'Admin chưa duyệt sửa/deploy cho yêu cầu này.',
      reason ? `📝 <b>Lý do</b> · ${escapeHtml(reason)}` : '',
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
      const result = await sendMessage(id, '✅ Bot hỗ trợ sự cố UBM đã kết nối. Bạn sẽ nhận thông báo khi có người báo lỗi.');
      if (result.ok) sent += 1; else failed += 1;
    }
    return { sent, failed };
  }
}

export function createSupportBotService(deps: SupportBotDeps): SupportBotService {
  return new SupportBotService(deps);
}
