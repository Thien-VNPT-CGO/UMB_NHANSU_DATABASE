import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { EMPLOYEE_TICKET_TYPES, findEmployeeTicketType, type EmployeeTicketType } from '@ubm/shared';
import { getDriveStorage } from '../drive-storage.service.js';
import {
  chatWithSupportAi,
  isAiConfigured,
  isGeminiEndpoint,
  type SupportAiDiagnosis,
} from './ai.client.js';
import {
  createEmployeeTicket,
  getEmployeeTicket,
  getLatestEmployeeTicket,
  initEmployeeTicketStore,
  listEmployeeTickets,
  newEmployeeTicketMessage,
  updateEmployeeTicket,
  type EmployeeTicket,
  type EmployeeTicketAttachment,
  type EmployeeTicketMessage,
} from './employee-ticket.store.js';
import { buildEmployeeTicketPdf } from './employee-ticket-pdf.service.js';
import { escapeHtml, isTelegramConfigured, sendMessage } from './telegram.client.js';
import { uiCard, uiChip, uiHeader, uiTip } from './support-ui.js';

/**
 * Nghiệp vụ ticket "Hỗ Trợ Nhân Viên – UmBoMilk_AI 24/7".
 *
 * Luồng:
 *  1. Nhân viên tạo ticket từ cổng web (tối đa 5 ảnh, nội dung tự do).
 *  2. Hệ thống sinh mã ticket, lưu ảnh + PDF, đẩy PDF lên Drive
 *     "Ticker Chưa Xử Lý/<Chi nhánh>/<Ngày>/<Tên NV + Mã NV>/".
 *  3. Báo realtime vào nhóm Telegram ticket chưa xử lý.
 *  4. AI phân tích và trả chẩn đoán/hướng xử lý vào Hộp thư của nhân viên.
 *  5. Admin/BOT xử lý xong → PDF chuyển sang "Ticker Đã Xử Lý", báo nhóm
 *     Telegram đã xử lý và trả kết quả cuối cùng vào Hộp thư.
 */

// Lưu ý: ID Google Drive phân biệt chữ HOA/thường. Thư mục thật là
// "06. AI XỬ LÝ YÊU CẦU - TICKER" với đuôi ...WL4IMtQ (chữ M hoa).
const DEFAULT_DRIVE_ROOT = '1GSPFkD5LB0LxEb9leqRA1truiWL4IMtQ';
const DEFAULT_PENDING_GROUP = '-1005791154979';
const DEFAULT_RESOLVED_GROUP = '-1005776072232';
const MAX_IMAGES = 5;

export interface EmployeeTicketDeps {
  /** Lấy tên chi nhánh từ ID (adapter.getBranches). */
  getBranches?: () => Promise<any[]>;
  /** Socket.IO lazily (server.ts gắn app.set('io', io) sau createApp). */
  getIo?: () => any;
  /** Thư mục lưu ảnh/PDF local (mặc định data/employee-support-tickets). */
  attachmentDir?: string;
}

export interface CreateEmployeeTicketInput {
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  branchId?: string;
  ticketType: string;
  description: string;
  images?: Array<{ dataUrl: string; name?: string }>;
}

export interface EmployeeTicketCooldown {
  blocked: boolean;
  remainingSeconds: number;
  nextAllowedAt: string | null;
  cooldownMinutes: number;
  lastTicketId?: string;
  lastTicketStatus?: string;
}

function nowIso(): string {
  return new Date().toISOString();
}

function safeSegment(value: unknown, fallback = 'KHONG_XAC_DINH'): string {
  return String(value ?? '')
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 90) || fallback;
}

function vnDateOf(input?: string): string {
  const time = Date.parse(String(input || ''));
  if (!Number.isFinite(time)) return new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
  return new Date(time + 7 * 3_600_000).toISOString().slice(0, 10);
}

function formatTime(value?: string): string {
  const time = Date.parse(String(value || ''));
  if (!Number.isFinite(time)) return '—';
  return new Date(time).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour12: false });
}

function ticketCode(): string {
  const now = new Date(Date.now() + 7 * 3_600_000);
  const y = String(now.getUTCFullYear()).slice(-2);
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  const tail = randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase();
  return `UBM-TKT-${y}${m}${d}-${tail}`;
}

function parseDataUrl(input: string): { mime: string; buffer: Buffer } | null {
  const raw = String(input || '');
  if (!raw) return null;
  const match = raw.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,([\s\S]+)$/);
  try {
    if (match) {
      const buffer = Buffer.from(match[2], 'base64');
      return buffer.length ? { mime: match[1], buffer } : null;
    }
    const buffer = Buffer.from(raw.replace(/^data:image\/\w+;base64,/, ''), 'base64');
    return buffer.length ? { mime: 'image/jpeg', buffer } : null;
  } catch {
    return null;
  }
}

function safeFileName(value: unknown, fallback = 'image.jpg'): string {
  const raw = String(value ?? '').replace(/[\\/:*?"<>|]/g, '-').trim();
  return raw.slice(0, 120) || fallback;
}

function mimeToExt(mime: string): string {
  const normalized = String(mime || '').toLowerCase();
  if (normalized.includes('png')) return '.png';
  if (normalized.includes('webp')) return '.webp';
  if (normalized.includes('gif')) return '.gif';
  if (normalized.includes('heic')) return '.heic';
  return '.jpg';
}

function normalizeMessageList(list: EmployeeTicketMessage[] | undefined): EmployeeTicketMessage[] {
  return Array.isArray(list) ? list.filter((item) => item && item.text) : [];
}

export class EmployeeTicketService {
  private readonly getBranches?: () => Promise<any[]>;
  private readonly getIo?: () => any;
  private readonly attachmentDir: string;
  private branchCache: { at: number; rows: any[] } | null = null;
  private initPromise: Promise<void> | null = null;

  constructor(deps: EmployeeTicketDeps = {}) {
    this.getBranches = deps.getBranches;
    this.getIo = deps.getIo;
    this.attachmentDir = deps.attachmentDir
      || String(process.env.EMPLOYEE_TICKET_ATTACHMENT_DIR || '').trim()
      || path.resolve(process.cwd(), 'data', 'employee-support-tickets');
    try { fs.mkdirSync(this.attachmentDir, { recursive: true }); } catch { /* best effort */ }
  }

  async init(): Promise<void> {
    if (!this.initPromise) {
      this.initPromise = initEmployeeTicketStore().catch((err) => {
        this.initPromise = null;
        throw err;
      });
    }
    return this.initPromise;
  }

  getConfig() {
    return {
      cooldownMinutes: this.cooldownMinutes(),
      maxImages: MAX_IMAGES,
      driveRootId: this.driveRootId(),
      pendingTelegramGroupId: this.pendingGroupId(),
      resolvedTelegramGroupId: this.resolvedGroupId(),
      telegramConfigured: isTelegramConfigured(),
      aiConfigured: isAiConfigured(),
      attachmentDir: this.attachmentDir,
    };
  }

  getTicketTypes(): EmployeeTicketType[] {
    // Dùng chung danh mục với frontend qua @ubm/shared để không bị lệch.
    return EMPLOYEE_TICKET_TYPES;
  }

  ticketDir(ticketId: string): string {
    return path.join(this.attachmentDir, safeSegment(ticketId, 'ticket'));
  }

  attachmentPath(ticketId: string, fileName: string): string | null {
    const base = this.ticketDir(ticketId);
    const full = path.resolve(base, path.basename(String(fileName || '')));
    if (!full.startsWith(path.resolve(base) + path.sep)) return null;
    return full;
  }

  pdfPath(ticketId: string): string {
    return path.join(this.ticketDir(ticketId), 'ticket.pdf');
  }

  resolvedPdfPath(ticketId: string): string {
    return path.join(this.ticketDir(ticketId), 'ticket-resolved.pdf');
  }

  async getCooldown(employeeId: string): Promise<EmployeeTicketCooldown> {
    await this.init();
    const cooldownMinutes = this.cooldownMinutes();
    const latest = await getLatestEmployeeTicket(employeeId).catch(() => null);
    if (!latest) {
      return { blocked: false, remainingSeconds: 0, nextAllowedAt: null, cooldownMinutes };
    }
    // Ticket đã xử lý/từ chối thì được tạo ticket mới ngay.
    if (latest.status === 'RESOLVED' || latest.status === 'REJECTED') {
      return {
        blocked: false,
        remainingSeconds: 0,
        nextAllowedAt: null,
        cooldownMinutes,
        lastTicketId: latest.ticket_code,
        lastTicketStatus: latest.status,
      };
    }
    const created = Date.parse(latest.created_at);
    const elapsedMs = Number.isFinite(created) ? Date.now() - created : 0;
    const remainingMs = cooldownMinutes * 60_000 - elapsedMs;
    if (remainingMs <= 0) {
      return {
        blocked: false,
        remainingSeconds: 0,
        nextAllowedAt: null,
        cooldownMinutes,
        lastTicketId: latest.ticket_code,
        lastTicketStatus: latest.status,
      };
    }
    return {
      blocked: true,
      remainingSeconds: Math.ceil(remainingMs / 1000),
      nextAllowedAt: new Date(Date.now() + remainingMs).toISOString(),
      cooldownMinutes,
      lastTicketId: latest.ticket_code,
      lastTicketStatus: latest.status,
    };
  }

  async listForEmployee(employeeId: string, limit = 100): Promise<EmployeeTicket[]> {
    await this.init();
    return listEmployeeTickets({ employeeId, limit });
  }

  async listAll(options: { status?: string; limit?: number } = {}): Promise<EmployeeTicket[]> {
    await this.init();
    return listEmployeeTickets(options);
  }

  async get(ticketId: string): Promise<EmployeeTicket | null> {
    await this.init();
    return getEmployeeTicket(ticketId);
  }

  /** Chỉ trả ticket nếu thuộc đúng nhân viên đang đăng nhập. */
  async getForEmployee(ticketId: string, employeeId: string): Promise<EmployeeTicket | null> {
    const ticket = await this.get(ticketId);
    if (!ticket) return null;
    return String(ticket.employee_id) === String(employeeId) ? ticket : null;
  }

  /** Dựng lại PDF của ticket (dùng cho nút tải/xem PDF trên web). */
  async renderPdf(ticket: EmployeeTicket, resolved = false): Promise<Buffer> {
    return buildEmployeeTicketPdf(ticket, {
      attachmentDir: this.ticketDir(ticket.ticket_id),
      resolvedCopy: resolved,
    });
  }

  /** Admin gửi thêm phản hồi vào Hộp thư mà không đóng ticket. */
  async addInboxMessage(input: {
    ticketId: string;
    text: string;
    author?: string;
    role?: EmployeeTicketMessage['role'];
  }): Promise<EmployeeTicket> {
    const ticket = await getEmployeeTicket(input.ticketId);
    if (!ticket) throw new Error('TICKET_NOT_FOUND');
    const text = String(input.text || '').trim();
    if (!text) throw new Error('TICKET_MESSAGE_REQUIRED');
    const message = newEmployeeTicketMessage(
      input.role || 'ADMIN',
      text,
      input.author || 'Bộ phận kỹ thuật',
    );
    const updated = await updateEmployeeTicket(ticket.ticket_id, {
      status: ticket.status === 'PENDING' ? 'PROCESSING' : ticket.status,
      inbox: [...normalizeMessageList(ticket.inbox), message],
    });
    if (!updated) throw new Error('TICKET_UPDATE_FAILED');
    this.emitUpdate(updated, 'message');
    return updated;
  }

  async create(input: CreateEmployeeTicketInput): Promise<{ ticket: EmployeeTicket; cooldown: EmployeeTicketCooldown }> {
    await this.init();
    const type = findEmployeeTicketType(input.ticketType);
    if (!type) throw new Error('TICKET_TYPE_INVALID');
    const description = String(input.description || '').trim();
    if (description.length < 5) throw new Error('TICKET_DESCRIPTION_REQUIRED');
    if (description.length > 8000) throw new Error('TICKET_DESCRIPTION_TOO_LONG');

    const cooldown = await this.getCooldown(input.employeeId);
    if (cooldown.blocked) {
      const error: any = new Error('TICKET_COOLDOWN_ACTIVE');
      error.cooldown = cooldown;
      throw error;
    }

    const images = (Array.isArray(input.images) ? input.images : []).slice(0, MAX_IMAGES);
    const ticketId = ticketCode();
    const dir = this.ticketDir(ticketId);
    fs.mkdirSync(dir, { recursive: true });

    const attachments: EmployeeTicketAttachment[] = [];
    for (let index = 0; index < images.length; index++) {
      const parsed = parseDataUrl(images[index]?.dataUrl || '');
      if (!parsed) continue;
      const originalName = String(images[index]?.name || `image-${index + 1}${mimeToExt(parsed.mime)}`);
      const fileName = `image-${index + 1}${mimeToExt(parsed.mime)}`;
      try {
        fs.writeFileSync(path.join(dir, fileName), parsed.buffer);
        attachments.push({
          file_name: fileName,
          original_name: safeFileName(originalName, fileName),
          mime_type: parsed.mime,
          size: parsed.buffer.length,
        });
      } catch {
        /* ảnh lỗi: bỏ qua, không chặn ticket */
      }
    }

    const branchName = await this.resolveBranchName(input.branchId || '');
    const requestedAt = nowIso();
    const ticket: EmployeeTicket = {
      ticket_id: ticketId,
      ticket_code: ticketId,
      status: 'PENDING',
      employee_id: String(input.employeeId || ''),
      employee_code: String(input.employeeCode || ''),
      employee_name: String(input.employeeName || ''),
      branch_id: String(input.branchId || ''),
      branch_name: branchName,
      ticket_type: type.code,
      ticket_type_label: type.label,
      description,
      requested_at: requestedAt,
      created_at: requestedAt,
      updated_at: requestedAt,
      attachments,
      inbox: [
        newEmployeeTicketMessage(
          'SYSTEM',
          `Đã tiếp nhận ticket ${ticketId}. UmBoMilk_AI 24/7 đang phân tích và sẽ trả kết quả trong Hộp thư này.`,
        ),
      ],
    };

    const created = await createEmployeeTicket(ticket);
    this.emitUpdate(created, 'create');
    // Xử lý nền: PDF + Drive + Telegram + AI — không chặn phản hồi tạo ticket.
    void this.processCreated(created).catch((err) => {
      console.warn('[employee-ticket] processCreated failed:', err?.message || err);
    });

    const nextCooldown = await this.getCooldown(input.employeeId);
    return { ticket: created, cooldown: nextCooldown };
  }

  async resolve(input: {
    ticketId: string;
    resolution: string;
    resolvedBy?: string;
    resolvedRole?: string;
    source?: 'ADMIN' | 'AI' | 'BOT';
  }): Promise<EmployeeTicket> {
    await this.init();
    const ticket = await getEmployeeTicket(input.ticketId);
    if (!ticket) throw new Error('TICKET_NOT_FOUND');
    if (ticket.status === 'RESOLVED') return ticket;
    const resolution = String(input.resolution || '').trim();
    if (resolution.length < 3) throw new Error('TICKET_RESOLUTION_REQUIRED');

    const resolvedBy = String(input.resolvedBy || 'UmBoMilk_AI 24/7').trim();
    const resolvedAt = nowIso();
    const message = newEmployeeTicketMessage(
      input.source === 'AI' || input.source === 'BOT' ? 'AI' : 'ADMIN',
      resolution,
      resolvedBy,
    );
    let updated = await updateEmployeeTicket(ticket.ticket_id, {
      status: 'RESOLVED',
      resolution,
      resolved_at: resolvedAt,
      resolved_by: resolvedBy,
      resolved_role: String(input.resolvedRole || (input.source === 'AI' ? 'AI' : 'ADMIN')),
      inbox: [...normalizeMessageList(ticket.inbox), message],
    });
    if (!updated) throw new Error('TICKET_UPDATE_FAILED');

    // Xuất bản PDF đã xử lý + đẩy sang thư mục "Ticker Đã Xử Lý".
    try {
      const pdf = await buildEmployeeTicketPdf(updated, {
        attachmentDir: this.ticketDir(updated.ticket_id),
        resolvedCopy: true,
      });
      fs.writeFileSync(this.resolvedPdfPath(updated.ticket_id), pdf);
      const drive = await this.uploadPdf(updated, pdf, true);
      updated = await updateEmployeeTicket(updated.ticket_id, {
        resolved_pdf_drive_file_id: drive.fileId,
        resolved_pdf_drive_url: drive.viewUrl,
      }) || updated;
    } catch (err: any) {
      updated = await updateEmployeeTicket(updated.ticket_id, {
        telegram_error: `PDF đã xử lý lỗi: ${String(err?.message || err).slice(0, 300)}`,
      }) || updated;
    }

    const notify = await this.notifyResolved(updated);
    {
      const patch: Partial<EmployeeTicket> = {};
      if (notify.sentAt) patch.telegram_resolved_sent_at = notify.sentAt;
      if (notify.error) patch.telegram_error = notify.error;
      if (Object.keys(patch).length) {
        updated = await updateEmployeeTicket(updated.ticket_id, patch) || updated;
      }
    }
    this.emitUpdate(updated, 'resolve');
    return updated;
  }

  private async processCreated(ticket: EmployeeTicket): Promise<void> {
    let current = ticket;

    // 1) PDF gốc + Drive "Ticker Chưa Xử Lý".
    try {
      const pdf = await buildEmployeeTicketPdf(current, { attachmentDir: this.ticketDir(current.ticket_id) });
      fs.writeFileSync(this.pdfPath(current.ticket_id), pdf);
      const drive = await this.uploadPdf(current, pdf, false);
      current = await updateEmployeeTicket(current.ticket_id, {
        pdf_drive_file_id: drive.fileId,
        pdf_drive_url: drive.viewUrl,
      }) || current;
    } catch (err: any) {
      console.warn('[employee-ticket] PDF/Drive pending failed:', err?.message || err);
    }

    // 2) Telegram nhóm ticket chưa xử lý.
    const notify = await this.notifyPending(current);
    {
      const patch: Partial<EmployeeTicket> = {};
      if (notify.sentAt) patch.telegram_pending_sent_at = notify.sentAt;
      if (notify.error) patch.telegram_error = notify.error;
      if (Object.keys(patch).length) {
        current = await updateEmployeeTicket(current.ticket_id, patch) || current;
      }
    }

    // 3) AI phân tích, trả vào Hộp thư. Nếu AI chưa cấu hình/lỗi vẫn phải
    //    ghi một tin để nhân viên biết ticket đã được tiếp nhận.
    let ai: SupportAiDiagnosis | null = null;
    try {
      ai = await this.analyze(current);
    } catch (err: any) {
      console.warn('[employee-ticket] AI analyze failed:', err?.message || err);
    }
    const fresh = await getEmployeeTicket(current.ticket_id);
    if (fresh) {
      const patch: Partial<EmployeeTicket> = ai
        ? {
          ai_summary: ai.summary || ai.title || '',
          ai_area: ai.suspected_area || 'OTHER',
          ai_severity: ai.severity || 'MEDIUM',
          ai_analysis_at: nowIso(),
          inbox: [...normalizeMessageList(fresh.inbox), newEmployeeTicketMessage('AI', this.formatAiReply(ai), 'UmBoMilk_AI 24/7')],
        }
        : {
          inbox: [
            ...normalizeMessageList(fresh.inbox),
            newEmployeeMessageFallback('UmBoMilk_AI 24/7 đã ghi nhận ticket. Bộ phận kỹ thuật sẽ kiểm tra và cập nhật kết quả trong Hộp thư này.'),
          ],
        };
      const updated = await updateEmployeeTicket(fresh.ticket_id, patch);
      if (updated) {
        current = updated;
        this.emitUpdate(updated, ai ? 'ai-analyzed' : 'ai-fallback');
      }
    }
  }

  private async analyze(ticket: EmployeeTicket): Promise<SupportAiDiagnosis | null> {
    if (!isAiConfigured()) return null;
    const images: Array<{ mimeType: string; base64: string }> = [];
    for (const file of (ticket.attachments || []).slice(0, 3)) {
      try {
        const full = path.join(this.ticketDir(ticket.ticket_id), file.file_name);
        if (!fs.existsSync(full)) continue;
        const buffer = fs.readFileSync(full);
        images.push({ mimeType: file.mime_type || 'image/jpeg', base64: buffer.toString('base64') });
      } catch { /* bỏ qua ảnh lỗi */ }
    }

    const systemPrompt = [
      'Bạn là UmBoMilk_AI 24/7 — trợ lý hỗ trợ kỹ thuật của hệ thống quản lý nhân sự Ụm Bò Milk.',
      'Nhân viên vừa gửi ticket lỗi từ cổng nhân viên. Hãy đọc mô tả + ảnh đính kèm (nếu có), xác định lỗi và đưa hướng xử lý NGẮN GỌN, AN TOÀN, thực tế bằng tiếng Việt.',
      'Không bịa lỗi hoặc số liệu. Không yêu cầu mật khẩu/PIN/token/CCCD. Không hứa đã sửa xong hệ thống.',
      'Vì nhân viên không thể trả lời lại trong ticket này, KHÔNG hỏi lại; hãy đưa chẩn đoán và các bước tự kiểm tra tốt nhất, kèm ghi chú bộ phận kỹ thuật sẽ xử lý nếu lỗi phía hệ thống.',
      'LUÔN trả về DUY NHẤT một JSON hợp lệ theo schema:',
      '{',
      '  "reply": "câu trả lời tiếng Việt gửi ngay cho nhân viên",',
      '  "need_more_info": false,',
      '  "title": "tiêu đề ngắn của lỗi",',
      '  "summary": "tóm tắt vấn đề",',
      '  "suspected_area": "AUTH|ATTENDANCE|SCHEDULE|PAYROLL|EMPLOYEE|VIOLATION|MILKROUTE|UI|DATABASE|OTHER",',
      '  "severity": "LOW|MEDIUM|HIGH|CRITICAL",',
      '  "root_cause_hypothesis": "nguyên nhân khả nghi",',
      '  "fix_plan": ["bước 1", "bước 2"],',
      '  "verification_steps": ["cách kiểm tra"],',
      '  "requested_info": []',
      '}',
      `Ngày hiện tại: ${new Date().toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}.`,
    ].join('\n');

    const userText = [
      `Mã ticket: ${ticket.ticket_code}`,
      `Nhân viên: ${ticket.employee_name} (${ticket.employee_code})`,
      `Chi nhánh: ${ticket.branch_name || ticket.branch_id}`,
      `Loại lỗi: ${ticket.ticket_type_label}`,
      `Nội dung nhân viên mô tả: ${ticket.description}`,
      `Số ảnh đính kèm: ${ticket.attachments.length}`,
    ].join('\n');

    const configuredModel = String(process.env.EMPLOYEE_TICKET_AI_MODEL || '').trim();
    return chatWithSupportAi({
      systemPrompt,
      history: [],
      userText,
      images,
      // Ticket nhân viên ưu tiên model nhanh (vision) để trả Hộp thư trong vài giây.
      model: configuredModel || (isGeminiEndpoint() ? 'gemini-3.5-flash-lite' : undefined),
    });
  }

  private formatAiReply(ai: SupportAiDiagnosis): string {
    const lines: string[] = [];
    lines.push(`🤖 UmBoMilk_AI đã phân tích ticket của bạn.`);
    if (ai.title) lines.push(`🔎 Lỗi ghi nhận: ${ai.title}`);
    if (ai.summary) lines.push(`📝 Tóm tắt: ${ai.summary}`);
    const plan = Array.isArray(ai.fix_plan) ? ai.fix_plan.filter(Boolean).slice(0, 4) : [];
    if (plan.length) {
      lines.push('🛠 Hướng xử lý nhanh:');
      plan.forEach((step, index) => lines.push(`${index + 1}. ${step}`));
    }
    if (ai.reply && !plan.length) lines.push(ai.reply);
    lines.push('📬 Kết quả xử lý cuối cùng sẽ được cập nhật trong Hộp thư này.');
    return lines.join('\n').slice(0, 3500);
  }

  private async notifyPending(ticket: EmployeeTicket): Promise<{ sentAt?: string; error?: string }> {
    if (!isTelegramConfigured()) return { error: 'TELEGRAM_NOT_CONFIGURED' };
    const chatId = this.pendingGroupId();
    if (!chatId) return { error: 'PENDING_GROUP_NOT_CONFIGURED' };
    const text = [
      uiHeader('🚨 <b>TICKET MỚI · CHỜ XỬ LÝ</b>', 'Nhân viên vừa tạo ticket từ cổng web'),
      '',
      uiCard([
        uiChip('warn', 'Chờ xử lý'),
        `🎫 <b>Mã ticket</b>\n<code>${escapeHtml(ticket.ticket_code)}</code>`,
        `👤 <b>Người tạo</b> · ${escapeHtml(ticket.employee_name)} · <code>${escapeHtml(ticket.employee_code)}</code>`,
        `🏢 <b>Chi nhánh</b> · ${escapeHtml(ticket.branch_name || ticket.branch_id || '—')}`,
        `🧩 <b>Loại lỗi</b> · ${escapeHtml(ticket.ticket_type_label)}`,
        `📝 <b>Nội dung</b> · ${escapeHtml(ticket.description.slice(0, 700))}`,
        `🖼 <b>Ảnh</b> · ${ticket.attachments.length}/5`,
        `🕒 <b>Ngày yêu cầu</b> · ${escapeHtml(formatTime(ticket.requested_at))}`,
        ticket.pdf_drive_url ? `☁️ <a href="${escapeHtml(ticket.pdf_drive_url)}">PDF trên Drive</a>` : '',
      ].filter(Boolean)),
      '',
      uiTip('Xử lý xong bằng API/Admin, hệ thống sẽ tự chuyển PDF sang thư mục Đã Xử Lý và trả kết quả vào Hộp thư nhân viên.'),
    ].filter(Boolean).join('\n');
    const result = await sendMessage(chatId, text);
    return result.ok ? { sentAt: nowIso() } : { error: result.description || 'TELEGRAM_SEND_FAILED' };
  }

  private async notifyResolved(ticket: EmployeeTicket): Promise<{ sentAt?: string; error?: string }> {
    if (!isTelegramConfigured()) return { error: 'TELEGRAM_NOT_CONFIGURED' };
    const chatId = this.resolvedGroupId();
    if (!chatId) return { error: 'RESOLVED_GROUP_NOT_CONFIGURED' };
    const text = [
      uiHeader('✅ <b>TICKET ĐÃ XỬ LÝ</b>', 'Kết quả đã được gửi vào Hộp thư nhân viên'),
      '',
      uiCard([
        uiChip('ok', 'Đã xử lý'),
        `🎫 <b>Mã ticket</b>\n<code>${escapeHtml(ticket.ticket_code)}</code>`,
        `👤 <b>Nhân viên</b> · ${escapeHtml(ticket.employee_name)} · <code>${escapeHtml(ticket.employee_code)}</code>`,
        `🏢 <b>Chi nhánh</b> · ${escapeHtml(ticket.branch_name || ticket.branch_id || '—')}`,
        `🧩 <b>Loại lỗi</b> · ${escapeHtml(ticket.ticket_type_label)}`,
        `🛠 <b>Kết quả</b> · ${escapeHtml(String(ticket.resolution || '').slice(0, 900))}`,
        `👨‍💻 <b>Người xử lý</b> · ${escapeHtml(ticket.resolved_by || 'UmBoMilk_AI 24/7')}`,
        `🕒 <b>Hoàn tất</b> · ${escapeHtml(formatTime(ticket.resolved_at))}`,
        ticket.resolved_pdf_drive_url ? `☁️ <a href="${escapeHtml(ticket.resolved_pdf_drive_url)}">PDF đã xử lý trên Drive</a>` : '',
      ].filter(Boolean)),
      '',
      uiTip('Nhân viên đã có thể tạo ticket mới ngay sau khi ticket này được giải quyết.'),
    ].filter(Boolean).join('\n');
    const result = await sendMessage(chatId, text);
    return result.ok ? { sentAt: nowIso() } : { error: result.description || 'TELEGRAM_SEND_FAILED' };
  }

  private async uploadPdf(
    ticket: EmployeeTicket,
    pdf: Buffer,
    resolved: boolean,
  ): Promise<{ fileId: string; viewUrl: string }> {
    const drive = getDriveStorage();
    if (!drive.isConfigured()) throw new Error('DRIVE_NOT_CONFIGURED');
    const folderName = resolved ? 'Ticker Đã Xử Lý' : 'Ticker Chưa Xử Lý';
    const day = vnDateOf(ticket.requested_at || ticket.created_at);
    const employeeFolder = `${safeSegment(ticket.employee_name, 'NHAN_VIEN')} + ${safeSegment(ticket.employee_code, 'KHONG_MA')}`;
    const fileName = `${safeSegment(ticket.ticket_code, 'TICKET')}${resolved ? '_DA_XU_LY' : ''}.pdf`;
    const ref = await drive.uploadBuffer(
      fileName,
      'application/pdf',
      pdf,
      [
        folderName,
        safeSegment(ticket.branch_name || ticket.branch_id, 'CHI_NHANH'),
        day,
        employeeFolder,
      ],
      this.driveRootId(),
      { upsert: true, appProperties: { ticket_id: ticket.ticket_id, kind: resolved ? 'RESOLVED' : 'PENDING' } },
    );
    return { fileId: ref.fileId, viewUrl: ref.viewUrl };
  }

  private async resolveBranchName(branchId: string): Promise<string> {
    const id = String(branchId || '').trim();
    if (!id) return '';
    try {
      if (!this.branchCache || Date.now() - this.branchCache.at > 5 * 60_000) {
        const rows = await this.getBranches?.() || [];
        this.branchCache = { at: Date.now(), rows: Array.isArray(rows) ? rows : [] };
      }
      const found = (this.branchCache.rows || []).find((row: any) => {
        const rowId = String(row?.id || row?.branch_id || '').trim();
        return rowId && (rowId === id || rowId.toUpperCase() === id.toUpperCase());
      });
      return String(found?.name || found?.branch_name || '').trim() || id;
    } catch {
      return id;
    }
  }

  private emitUpdate(ticket: EmployeeTicket, action: string): void {
    try {
      const io = this.getIo?.();
      io?.emit?.('data:updated', {
        entity: 'employee-support-tickets',
        data: {
          action,
          ticket_id: ticket.ticket_id,
          employee_id: ticket.employee_id,
          status: ticket.status,
        },
        timestamp: nowIso(),
      });
    } catch { /* realtime best-effort */ }
  }

  private cooldownMinutes(): number {
    const value = Number(process.env.EMPLOYEE_TICKET_COOLDOWN_MINUTES);
    return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 30;
  }

  private driveRootId(): string {
    return String(process.env.SUPPORT_TICKET_DRIVE_ROOT_ID || '').trim() || DEFAULT_DRIVE_ROOT;
  }

  private pendingGroupId(): string {
    return String(process.env.SUPPORT_TICKET_PENDING_GROUP_ID || '').trim() || DEFAULT_PENDING_GROUP;
  }

  private resolvedGroupId(): string {
    return String(process.env.SUPPORT_TICKET_RESOLVED_GROUP_ID || '').trim() || DEFAULT_RESOLVED_GROUP;
  }
}

function newEmployeeMessageFallback(text: string): EmployeeTicketMessage {
  return newEmployeeTicketMessage('AI', text, 'UmBoMilk_AI 24/7');
}

let singleton: EmployeeTicketService | null = null;

export function createEmployeeTicketService(deps: EmployeeTicketDeps = {}): EmployeeTicketService {
  singleton = new EmployeeTicketService(deps);
  return singleton;
}

export function getEmployeeTicketService(): EmployeeTicketService {
  if (!singleton) singleton = new EmployeeTicketService();
  return singleton;
}
