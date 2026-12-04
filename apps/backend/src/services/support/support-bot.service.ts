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
  deleteWebhook,
  downloadTelegramFile,
  escapeHtml,
  getFile,
  getMe,
  isTelegramConfigured,
  sendChatAction,
  sendMessage,
  sendPhoto,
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

function isGroupChat(chatType: string): boolean {
  const type = String(chatType || '').toLowerCase();
  return type === 'group' || type === 'supergroup';
}

function isAllowedSupportGroup(chatId: string): boolean {
  return getSupportGroupIds().includes(chatId) || getAdminChatIds().includes(chatId);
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
    if (isTelegramConfigured() && getAdminChatIds().some(id => id.startsWith('-')) && getAdminUserIds().length === 0) {
      console.warn('[support-bot] SUPPORT_ADMIN_CHAT_IDS có nhóm nhưng chưa đặt SUPPORT_ADMIN_USER_IDS — chưa ai bấm Duyệt được trong nhóm.');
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
        groupMode: getSupportGroupIds().length > 0 || getAdminChatIds().some(id => id.startsWith('-')),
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
      ? '\n\n⚠️ Tin nhắn trong nhóm có thể bị thành viên khác nhìn thấy. Không gửi mật khẩu/PIN; nếu không muốn lộ SĐT, hãy nhắn riêng bot.'
      : '';
  }

  private async sendWelcome(chatId: string, text?: string, isGroup = false): Promise<void> {
    const base = text || [
      '👋 <b>Xin chào! Mình là trợ lý AI hỗ trợ sự cố của UBM.</b>',
      '',
      'Bạn đang gặp lỗi trên hệ thống? Hãy <b>chụp ảnh màn hình</b> gửi kèm mô tả ngắn, mình sẽ kiểm tra và chuyển Admin xử lý.',
      '',
      'Trước tiên, bạn cho mình biết bạn là:',
    ].join('\n');
    const body = isGroup
      ? `${base}\n\n⚠️ Bạn đang chat trong nhóm: nội dung và SĐT có thể hiển thị cho thành viên khác. Nếu cần bảo mật, hãy nhắn riêng bot.`
      : base;
    await sendMessage(chatId, body, {
      replyMarkup: {
        inline_keyboard: [
          [{ text: '👤 Tôi là nhân viên', callback_data: 'id:employee' }],
          [{ text: '🛡 Admin / HR / Kế toán / Giám đốc', callback_data: 'id:privileged' }],
        ],
      },
    });
  }

  private async handleMessage(message: any): Promise<void> {
    const chatId = String(message?.chat?.id || '');
    const chatType = String(message?.chat?.type || 'private');
    const userId = String(message?.from?.id || '');
    const username = String(message?.from?.username || '');
    const senderName = String(message?.from?.first_name || message?.from?.last_name || '').trim();
    if (!chatId) return;
    if (message?.from?.is_bot) return;

    const text = String(message?.text || message?.caption || '').trim();
    const photos: any[] = Array.isArray(message?.photo) ? message.photo : [];
    const group = isGroupChat(chatType);

    if (text.startsWith('/')) {
      const command = text.split(/\s+/)[0].toLowerCase().split('@')[0];
      // /id dùng để lấy Chat ID nhóm + User ID Admin khi cấu hình bot.
      if (command === '/id' || command === '/chatid' || command === '/whoami') {
        await sendMessage(chatId, [
          `Chat ID: <code>${escapeHtml(chatId)}</code>`,
          `Loại chat: <b>${escapeHtml(chatType)}</b>`,
          `User ID: <code>${escapeHtml(userId || 'N/A')}</code>`,
          username ? `Username: @${escapeHtml(username)}` : '',
          group
            ? 'Để bot nhận yêu cầu trong nhóm này: thêm Chat ID vào <code>SUPPORT_SUPPORT_GROUP_IDS</code> (hoặc <code>SUPPORT_ADMIN_CHAT_IDS</code>).'
            : '',
        ].filter(Boolean).join('\n'));
        return;
      }
      if (group && !isAllowedSupportGroup(chatId)) {
        // Nhóm chưa cấu hình: chỉ trả lời lệnh trợ giúp để Admin biết cách bật.
        if (command === '/start' || command === '/help' || command === '/trogiup') {
          await sendMessage(chatId, [
            '⚠️ Nhóm này chưa được cấu hình nhận yêu cầu hỗ trợ.',
            `Chat ID: <code>${escapeHtml(chatId)}</code>`,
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
    // Nhóm chỉ nằm trong SUPPORT_ADMIN_CHAT_IDS (nhóm điều hành): chỉ trả lời
    // khi được gọi tên, reply bot hoặc đang có phiên dở dang — tránh bot
    // chen ngang mọi tin nhắn trao đổi của Admin.
    if (group && !getSupportGroupIds().includes(chatId)) {
      const active = session.state !== 'IDLE' && session.state !== 'DONE';
      if (!active && !isBotAddressed(message)) return;
    }
    session.data.target_chat_id = chatId;
    session.data.chat_type = chatType;
    session.data.telegram_user_id = userId || session.data.telegram_user_id || '';
    session.data.telegram_username = username || session.data.telegram_username || '';
    session.data.sender_name = senderName || session.data.sender_name || '';

    if (text.startsWith('/')) {
      const command = text.split(/\s+/)[0].toLowerCase().split('@')[0];
      if (command === '/start') {
        const fresh = freshSession(sessionKey);
        fresh.data.target_chat_id = chatId;
        fresh.data.chat_type = chatType;
        fresh.data.telegram_user_id = userId;
        fresh.data.telegram_username = username;
        fresh.data.sender_name = senderName;
        await this.save(fresh);
        await this.sendWelcome(chatId, undefined, group);
        return;
      }
      if (command === '/huy' || command === '/cancel') {
        await deleteSession(sessionKey);
        await sendMessage(chatId, 'Đã hủy phiên hiện tại. Gõ /start để bắt đầu lại.');
        return;
      }
      if (command === '/help' || command === '/trogiup') {
        await sendMessage(chatId, [
          '<b>Hướng dẫn nhanh</b>',
          '• /start — bắt đầu báo lỗi',
          '• /gui — gửi ngay cho Admin (khi đã mô tả đủ)',
          '• /trangthai — xem trạng thái yêu cầu gần nhất',
          '• /huy — hủy phiên hiện tại',
          '• /id — lấy Chat ID nhóm và User ID Telegram',
          '• Gửi ảnh chụp màn hình kèm mô tả để AI đọc lỗi.',
          '',
          'Lưu ý: không gửi mật khẩu, PIN, số CCCD hay số tài khoản ngân hàng qua chat.',
          group ? '⚠️ Trong nhóm, nội dung và SĐT có thể bị thành viên khác nhìn thấy.' : '',
        ].filter(Boolean).join('\n'));
        return;
      }
      if (command === '/gui' || command === '/send') {
        if (session.state === 'IN_CONVERSATION' || session.state === 'AWAIT_DESCRIPTION') {
          await this.finalizeTicket(session, chatId, true);
        } else {
          await sendMessage(chatId, 'Bạn chưa có nội dung nào để gửi. Hãy mô tả lỗi hoặc gửi ảnh trước, rồi gõ /gui.');
        }
        return;
      }
      if (command === '/trangthai' || command === '/status') {
        const ticketId = String(session.data?.last_ticket_id || '');
        if (!ticketId) {
          await sendMessage(chatId, 'Bạn chưa gửi yêu cầu nào. Gõ /start để bắt đầu.');
          return;
        }
        const ticket = await getTicket(ticketId);
        if (!ticket) {
          await sendMessage(chatId, 'Không tìm thấy yêu cầu gần nhất.');
          return;
        }
        await sendMessage(chatId, [
          `<b>Yêu cầu ${escapeHtml(ticket.ticket_id)}</b>`,
          `Trạng thái: <b>${escapeHtml(this.statusLabel(ticket.status))}</b>`,
          ticket.github_pr_url ? `Pull Request: ${escapeHtml(ticket.github_pr_url)}` : '',
        ].filter(Boolean).join('\n'));
        return;
      }
      await sendMessage(chatId, 'Mình chưa hiểu lệnh này. Gõ /help để xem hướng dẫn.');
      return;
    }

    if (session.state === 'IDLE' || session.state === 'DONE') {
      const identity = this.identityOf(session);
      if (identity && (text || photos.length)) {
        session.state = 'IN_CONVERSATION';
        session.data.messages = [];
        session.data.attachments = [];
        session.data.draft_id = ticketCode();
        session.data.user_turns = 0;
        await this.save(session);
        await this.handleIssueInput(session, chatId, text, photos);
        return;
      }
      await this.sendWelcome(chatId, [
        '👋 Bạn cần hỗ trợ sự cố nào?',
        '',
        'Hãy chọn vai trò để mình xác minh trước khi ghi nhận lỗi:',
      ].join('\n'), group);
      return;
    }

    if (session.state === 'AWAIT_EMPLOYEE_CODE') {
      const code = normalizeEmployeeCode(text);
      if (!code || code.length < 4) {
        await sendMessage(chatId, 'Mã NV chưa đúng. Bạn nhập lại giúp mình (ví dụ: UBM_NV000001 hoặc 000001).');
        return;
      }
      session.data.employee_code_input = code;
      session.state = 'AWAIT_EMPLOYEE_PHONE';
      await this.save(session);
      await sendMessage(chatId, `Đã nhận mã <b>${escapeHtml(code)}</b>. Bạn nhập <b>số điện thoại</b> đã đăng ký với công ty (ví dụ: 0901234567).${this.privacyNote(session)}`);
      return;
    }

    if (session.state === 'AWAIT_EMPLOYEE_PHONE') {
      await this.handleEmployeePhone(session, chatId, text);
      return;
    }

    if (session.state === 'AWAIT_PRIVILEGED_ROLE') {
      const role = roleFromLabel(text);
      if (!role) {
        await this.askPrivilegedRole(chatId, 'Mình chưa nhận ra chức vụ. Bạn chọn lại giúp mình:');
        return;
      }
      await this.handlePrivilegedRole(session, chatId, role);
      return;
    }

    if (session.state === 'AWAIT_PRIVILEGED_CODE') {
      await this.handlePrivilegedCode(session, chatId, text);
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

    await this.sendWelcome(chatId, undefined, group);
  }

  private async askPrivilegedRole(chatId: string, prefix: string): Promise<void> {
    const rows = [];
    for (let i = 0; i < ROLE_OPTIONS.length; i += 2) {
      rows.push(ROLE_OPTIONS.slice(i, i + 2).map(option => ({
        text: option.label,
        callback_data: `role:${option.role}`,
      })));
    }
    await sendMessage(chatId, [
      escapeHtml(prefix),
      '',
      'Bạn chọn đúng chức vụ để mình chuyển yêu cầu về đúng nhóm xử lý:',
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
    const sessionKey = this.callbackSessionKey(query);

    if (!chatId) return;

    if (group && !isAllowedSupportGroup(chatId)) {
      await answerCallbackQuery(callbackId, 'Nhóm này chưa được cấu hình nhận hỗ trợ');
      return;
    }

    if (data === 'id:employee') {
      await answerCallbackQuery(callbackId, 'Nhập Mã NV và SĐT để xác minh');
      const session = freshSession(sessionKey);
      session.state = 'AWAIT_EMPLOYEE_CODE';
      session.data.target_chat_id = chatId;
      session.data.chat_type = chatType;
      session.data.telegram_user_id = userId;
      session.data.telegram_username = username;
      session.data.sender_name = fullName;
      await this.save(session);
      await sendMessage(chatId, [
        `👤 <b>Xác minh nhân viên</b>${group ? ` — ${this.mentionOf(userId, fullName)}` : ''}`,
        '',
        'Bạn nhập <b>Mã nhân viên</b> giúp mình.',
        'Ví dụ: <code>UBM_NV000001</code> hoặc <code>000001</code>.',
      ].join('\n'));
      return;
    }

    if (data === 'id:privileged') {
      await answerCallbackQuery(callbackId, 'Chọn chức vụ');
      const session = freshSession(sessionKey);
      session.state = 'AWAIT_PRIVILEGED_ROLE';
      session.data.target_chat_id = chatId;
      session.data.chat_type = chatType;
      session.data.telegram_user_id = userId;
      session.data.telegram_username = username;
      session.data.sender_name = fullName;
      await this.save(session);
      await this.askPrivilegedRole(chatId, `🛡 Xác minh chức vụ nội bộ${group ? ` — ${this.mentionOf(userId, fullName)}` : ''}`);
      return;
    }

    if (data.startsWith('role:')) {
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
            ticket?.github_pr_url
              ? `✅ ${this.mentionOf(userId, fullName, 'Admin')} đã duyệt <b>${escapeHtml(ticketId)}</b>.`
              : `✅ ${this.mentionOf(userId, fullName, 'Admin')} đã duyệt <b>${escapeHtml(ticketId)}</b>.`,
            ticket?.github_pr_url
              ? `Pull Request: ${escapeHtml(ticket.github_pr_url)}`
              : 'GitHub chưa cấu hình nên chưa tạo PR — vui lòng xem tab Sự cố & AI.',
          ].join('\n'));
        } catch (err: any) {
          await sendMessage(chatId, `❌ Không duyệt được: ${escapeHtml(err?.message || err)}`);
        }
        return;
      }
      if (action === 'reject') {
        await answerCallbackQuery(callbackId, 'Nhập lý do từ chối');
        const session = await this.loadSession(sessionKey);
        session.state = 'AWAIT_REJECT_REASON';
        session.data.reject_ticket_id = ticketId;
        await this.save(session);
        await sendMessage(chatId, `${this.mentionOf(userId, fullName, 'Admin')} nhập <b>lý do từ chối</b> yêu cầu <code>${escapeHtml(ticketId)}</code> (hoặc gõ /huy để bỏ qua).`);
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
      await sendMessage(chatId, 'Số điện thoại chưa hợp lệ. Bạn nhập lại giúp mình (10 số, ví dụ 0901234567).');
      return;
    }
    const employees = await this.getEmployees();
    const result = verifyEmployeeIdentity(employees, session.data.employee_code_input || '', phone);
    if (!result.ok) {
      const attempts = Number(session.data.identity_attempts || 0) + 1;
      session.data.identity_attempts = attempts;
      if (attempts >= 3) {
        await deleteSession(session.chat_id);
        await sendMessage(chatId, 'Mình chưa xác minh được sau 3 lần. Vui lòng kiểm tra lại Mã NV/SĐT hoặc gõ /start để thử lại.');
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
      await sendMessage(chatId, `${reason}\nBạn nhập lại <b>số điện thoại</b> giúp mình (còn ${3 - attempts} lần thử).`);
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
      `✅ Đã xác minh: <b>${escapeHtml(employee?.full_name || 'Nhân viên')}</b>`,
      `Mã NV: <code>${escapeHtml(employee?.employee_code || '')}</code>`,
      '',
      'Bây giờ bạn mô tả lỗi giúp mình. Gửi kèm <b>ảnh chụp màn hình</b> càng tốt.',
      'Bạn có thể gõ /gui để chuyển ngay cho Admin khi đã mô tả xong.',
    ].join('\n'));
  }

  private async handlePrivilegedRole(session: SupportSession, chatId: string, role: string): Promise<void> {
    if (!isPrivilegedRole(role)) {
      await this.askPrivilegedRole(chatId, 'Chức vụ không hợp lệ, bạn chọn lại:');
      return;
    }
    const accessCode = getPrivilegedAccessCode(role);
    if (accessCode) {
      session.data.pending_role = role;
      session.state = 'AWAIT_PRIVILEGED_CODE';
      await this.save(session);
      await sendMessage(chatId, [
        `Bạn đã chọn <b>${escapeHtml(roleLabel(role))}</b>.`,
        'Nhập <b>mã truy cập nội bộ</b> để xác minh (do Admin cấp).',
      ].join('\n'));
      return;
    }
    await this.completePrivilegedIdentity(session, chatId, role);
  }

  private async handlePrivilegedCode(session: SupportSession, chatId: string, text: string): Promise<void> {
    const role = String(session.data.pending_role || '');
    const result = verifyPrivilegedRole(role, text);
    if (!result.ok || !result.role) {
      const attempts = Number(session.data.identity_attempts || 0) + 1;
      session.data.identity_attempts = attempts;
      if (attempts >= 3) {
        await deleteSession(session.chat_id);
        await sendMessage(chatId, 'Sai mã truy cập 3 lần. Vui lòng gõ /start để thử lại hoặc liên hệ Admin.');
        return;
      }
      await this.save(session);
      await sendMessage(chatId, `Mã truy cập chưa đúng. Bạn thử lại (còn ${3 - attempts} lần).`);
      return;
    }
    await this.completePrivilegedIdentity(session, chatId, result.role);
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
      `✅ Đã xác minh chức vụ: <b>${escapeHtml(roleLabel(role))}</b>.`,
      '',
      'Bạn mô tả sự cố giúp mình. Gửi kèm ảnh chụp màn hình nếu có.',
      'Khi đã đủ thông tin, gõ /gui để chuyển Admin duyệt.',
    ].join('\n'));
  }

  private async handleRejectReason(session: SupportSession, chatId: string, text: string): Promise<void> {
    const ticketId = String(session.data.reject_ticket_id || '');
    if (!ticketId) {
      await sendMessage(chatId, 'Không tìm thấy yêu cầu cần từ chối. Gõ /start để bắt đầu lại.');
      return;
    }
    if (!text.trim()) {
      await sendMessage(chatId, 'Bạn nhập lý do từ chối giúp mình.');
      return;
    }
    try {
      await this.rejectTicket(ticketId, chatId, text.trim(), 'telegram');
      await sendMessage(chatId, `Đã từ chối <b>${escapeHtml(ticketId)}</b> và thông báo cho người báo.`);
    } catch (err: any) {
      await sendMessage(chatId, `❌ Không từ chối được: ${escapeHtml(err?.message || err)}`);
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
      await sendMessage(chatId, 'Phiên xác minh đã hết. Gõ /start để bắt đầu lại.');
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
      await sendMessage(chatId, 'Bạn gửi mô tả hoặc ảnh chụp màn hình giúp mình nhé.');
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

    await sendMessage(chatId, diagnosis.reply, { parseMode: '' });

    const needMore = diagnosis.need_more_info || session.data.user_turns < 1;
    if (needMore && Number(session.data.user_turns) < MAX_USER_TURNS) {
      const questions = Array.isArray(diagnosis.requested_info) && diagnosis.requested_info.length
        ? `\n\nBạn bổ sung giúp mình:\n${diagnosis.requested_info.slice(0, 2).map(item => `• ${item}`).join('\n')}`
        : '';
      await sendMessage(chatId, `Gửi thêm ảnh hoặc thông tin nhé. Khi đã đủ, gõ /gui để chuyển Admin.${questions}`, { parseMode: '' });
      return;
    }

    await this.finalizeTicket(session, chatId, false);
  }

  private async finalizeTicket(session: SupportSession, chatId: string, forced: boolean): Promise<void> {
    const identity = this.identityOf(session);
    if (!identity) {
      await sendMessage(chatId, 'Phiên xác minh đã hết. Gõ /start để bắt đầu lại.');
      return;
    }
    const messages = Array.isArray(session.data.messages) ? session.data.messages as SupportMessage[] : [];
    const attachments = Array.isArray(session.data.attachments) ? session.data.attachments as SupportAttachment[] : [];
    const diagnosis = (session.data.last_diagnosis || {}) as SupportDiagnosisRecord;
    if (!messages.length) {
      await sendMessage(chatId, 'Mình chưa có nội dung nào để gửi. Bạn mô tả lỗi hoặc gửi ảnh trước nhé.');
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
      `📨 <b>Đã gửi Admin xử lý</b>${groupTicket ? ` — ${this.mentionOf(String(session.data.telegram_user_id || ''), String(session.data.sender_name || ''))}` : ''}`,
      `Mã yêu cầu: <code>${escapeHtml(ticketId)}</code>`,
      forced ? '' : 'Mình đã tổng hợp nội dung và ảnh chụp.',
      '',
      'Admin sẽ xem và quyết định sửa/deploy. Bạn có thể gõ /trangthai để kiểm tra trạng thái.',
    ].filter(Boolean).join('\n'));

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
    const requester = ticket.requester_kind === 'EMPLOYEE'
      ? `${ticket.requester_name} (NV ${ticket.employee_code || '?'})`
      : `${ticket.requester_name} — ${roleLabel(ticket.requester_role)}`;
    const header = [
      `🆘 <b>Sự cố mới cần duyệt</b>`,
      `Mã: <code>${escapeHtml(ticket.ticket_id)}</code>`,
      `Người báo: <b>${escapeHtml(requester)}</b>${ticket.requester_phone ? ` — SĐT ${escapeHtml(maskPhone(ticket.requester_phone))}` : ''}`,
      `Khu vực: <b>${escapeHtml(ai.suspected_area || 'UNKNOWN')}</b> — ${severityIcon(ai.severity)} <b>${escapeHtml(ai.severity || 'MEDIUM')}</b>`,
      '',
      `📝 <b>${escapeHtml(ai.title || ticket.title)}</b>`,
      escapeHtml(String(ai.summary || ticket.description || '').slice(0, 1200)),
      ai.root_cause_hypothesis ? `\n🔎 <b>Nguyên nhân khả nghi:</b>\n${escapeHtml(String(ai.root_cause_hypothesis).slice(0, 900))}` : '',
      Array.isArray(ai.fix_plan) && ai.fix_plan.length
        ? `\n🛠 <b>Hướng sửa đề xuất:</b>\n${ai.fix_plan.slice(0, 6).map((step, i) => `${i + 1}. ${escapeHtml(step)}`).join('\n')}`
        : '',
      '',
      'Admin duyệt để tạo nhánh + Pull Request trên GitHub (AI không tự sửa code production).',
    ].filter(Boolean).join('\n');

    for (const adminId of adminIds) {
      try {
        for (let i = 0; i < ticket.attachments.slice(0, 3).length; i++) {
          const file = ticket.attachments[i];
          await sendPhoto(adminId, file.file_id, `Ảnh ${i + 1}/${ticket.attachments.length} — ${escapeHtml(ticket.ticket_id)}`);
        }
        await sendMessage(adminId, header, {
          replyMarkup: {
            inline_keyboard: [
              [
                { text: '✅ Duyệt tạo PR', callback_data: `dec:approve:${ticket.ticket_id}` },
                { text: '❌ Từ chối', callback_data: `dec:reject:${ticket.ticket_id}` },
              ],
              [{ text: '👁 Xem chi tiết', callback_data: `dec:detail:${ticket.ticket_id}` }],
            ],
          },
        });
      } catch (err: any) {
        recordSupportError({ source: 'support.notify-admin', message: err?.message || err });
      }
    }
  }

  private async sendTicketDetail(chatId: string, ticketId: string): Promise<void> {
    const ticket = await getTicket(ticketId);
    if (!ticket) {
      await sendMessage(chatId, 'Không tìm thấy yêu cầu này.');
      return;
    }
    const ai = ticket.ai || {};
    const lines = [
      `📄 <b>${escapeHtml(ticket.ticket_id)}</b> — ${escapeHtml(this.statusLabel(ticket.status))}`,
      `Người báo: <b>${escapeHtml(ticket.requester_name)}</b> (${escapeHtml(ticket.requester_role || 'EMPLOYEE')})`,
      `Mã NV: <code>${escapeHtml(ticket.employee_code || 'N/A')}</code>`,
      `Khu vực: ${escapeHtml(ai.suspected_area || 'UNKNOWN')} — ${severityIcon(ai.severity)} ${escapeHtml(ai.severity || 'MEDIUM')}`,
      '',
      `<b>${escapeHtml(ai.title || ticket.title)}</b>`,
      escapeHtml(String(ai.summary || ticket.description || '')),
      '',
      ai.root_cause_hypothesis ? `<b>Nguyên nhân khả nghi:</b>\n${escapeHtml(String(ai.root_cause_hypothesis))}` : '',
      Array.isArray(ai.fix_plan) && ai.fix_plan.length
        ? `<b>Hướng sửa:</b>\n${ai.fix_plan.map((step, i) => `${i + 1}. ${escapeHtml(step)}`).join('\n')}`
        : '',
      ticket.github_pr_url ? `\nGitHub PR: ${escapeHtml(ticket.github_pr_url)}` : '',
      ticket.github_error ? `\nLỗi GitHub: ${escapeHtml(ticket.github_error)}` : '',
      '',
      `Ảnh: ${ticket.attachments.length} — Hội thoại: ${ticket.messages.length} lượt`,
    ].filter(Boolean);
    await sendMessage(chatId, lines.join('\n'));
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
      case 'AWAITING_ADMIN': return 'Chờ Admin duyệt';
      case 'APPROVED': return 'Admin đã duyệt';
      case 'PR_CREATED': return 'Đã tạo Pull Request';
      case 'REJECTED': return 'Đã từ chối';
      case 'CLOSED': return 'Đã đóng';
      default: return status || 'Mới';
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
      `✅ <b>Admin đã duyệt yêu cầu ${escapeHtml(updated.ticket_id)}.</b>`,
      updated.github_pr_url
        ? `Pull Request đã được tạo: ${escapeHtml(updated.github_pr_url)}`
        : 'Hệ thống đã ghi nhận. Admin sẽ xử lý và cập nhật tiếp.',
      '',
      'Cảm ơn bạn đã báo lỗi!',
    ].join('\n'));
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
      `ℹ️ <b>Yêu cầu ${escapeHtml(updated.ticket_id)} chưa được duyệt sửa/deploy.</b>`,
      reason ? `Lý do: ${escapeHtml(reason)}` : '',
      '',
      'Nếu cần hỗ trợ thêm, bạn gõ /start để gửi yêu cầu mới.',
    ].filter(Boolean).join('\n'));
    this.emitUpdate('support-tickets', { ticket_id: ticketId, status: updated.status, source });
    return updated;
  }

  private async notifyRequester(ticket: SupportTicket, text: string): Promise<void> {
    if (!ticket.telegram_chat_id) return;
    try {
      // Trong nhóm, tag đúng người báo để họ nhận được thông báo.
      const isGroup = String(ticket.telegram_chat_id).startsWith('-');
      const body = isGroup && ticket.telegram_user_id
        ? `${this.mentionOf(ticket.telegram_user_id, ticket.requester_name)}\n${text}`
        : text;
      await sendMessage(ticket.telegram_chat_id, body);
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
