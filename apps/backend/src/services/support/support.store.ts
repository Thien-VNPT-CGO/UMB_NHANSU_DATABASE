import { Pool, QueryResult, QueryResultRow } from 'pg';
import { isPostgresConfigured, pgQuery } from '../../config/database.js';

/**
 * Kho lưu ticket hỗ trợ + phiên hội thoại Telegram.
 *
 * - Production (PostgreSQL): 2 bảng JSONB nhỏ, tự tạo khi khởi động.
 * - Dev không có PostgreSQL: lưu trong RAM (mất khi restart) để không chặn chạy thử.
 *
 * Không đụng tới PostgresStore nghiệp vụ hiện tại để tránh ảnh hưởng đồng bộ Sheet.
 */

export type SupportTicketStatus =
  | 'DRAFT'
  | 'AWAITING_ADMIN'
  | 'APPROVED'
  | 'PR_CREATED'
  | 'REJECTED'
  | 'CLOSED';

export type SupportState =
  | 'IDLE'
  | 'AWAIT_EMPLOYEE_CODE'
  | 'AWAIT_EMPLOYEE_PHONE'
  | 'AWAIT_PRIVILEGED_ROLE'
  | 'AWAIT_PRIVILEGED_CODE'
  | 'AWAIT_DESCRIPTION'
  | 'IN_CONVERSATION'
  | 'DONE'
  | 'AWAIT_REJECT_REASON'
  /** Duyệt phiếu điều chỉnh công từ Telegram: chờ nhập PIN. */
  | 'AWAIT_ADJUSTMENT_PIN'
  /** Từ chối phiếu điều chỉnh công: đã xác minh PIN, chờ nhập lý do. */
  | 'AWAIT_ADJUSTMENT_REJECT_REASON';

export interface SupportAttachment {
  file_id: string;
  file_name: string;
  mime_type: string;
  size: number;
  local_path?: string;
  uploaded_at: string;
}

export interface SupportMessage {
  role: 'user' | 'assistant' | 'system' | 'admin';
  text: string;
  at: string;
  attachments?: SupportAttachment[];
}

export interface SupportDiagnosisRecord {
  reply?: string;
  need_more_info?: boolean;
  title?: string;
  summary?: string;
  suspected_area?: string;
  severity?: string;
  root_cause_hypothesis?: string;
  fix_plan?: string[];
  verification_steps?: string[];
  requested_info?: string[];
}

export interface SupportTicket {
  ticket_id: string;
  status: SupportTicketStatus;
  requester_kind: 'EMPLOYEE' | 'PRIVILEGED';
  requester_role: string;
  employee_id?: string;
  employee_code?: string;
  requester_name: string;
  requester_phone?: string;
  telegram_chat_id: string;
  telegram_user_id?: string;
  telegram_username?: string;
  title: string;
  description: string;
  ai?: SupportDiagnosisRecord;
  diagnostics?: unknown;
  attachments: SupportAttachment[];
  messages: SupportMessage[];
  admin_decision?: 'APPROVED' | 'REJECTED' | '';
  admin_chat_id?: string;
  admin_note?: string;
  github_branch?: string;
  github_pr_url?: string;
  github_error?: string;
  created_at: string;
  updated_at: string;
}

export interface SupportSession {
  chat_id: string;
  state: SupportState;
  data: Record<string, any>;
  updated_at: string;
}

const memTickets = new Map<string, SupportTicket>();
const memSessions = new Map<string, SupportSession>();
const MAX_MEM_TICKETS = 300;
let initialized = false;
let supportPool: Pool | null = null;

/**
 * Kết nối PostgreSQL riêng cho module hỗ trợ.
 * Dùng SUPPORT_DATABASE_URL để KHÔNG kích hoạt PostgresStore cho toàn bộ hệ thống
 * (production đang chạy Google Sheets; thêm DATABASE_URL sẽ đổi nguồn dữ liệu).
 */
function supportDbUrl(): string {
  return String(process.env.SUPPORT_DATABASE_URL || '').trim();
}

function isSupportDbConfigured(): boolean {
  return !!supportDbUrl() || isPostgresConfigured();
}

function getSupportPool(): Pool {
  if (!supportPool) {
    supportPool = new Pool({
      connectionString: supportDbUrl(),
      max: Math.max(1, Number(process.env.SUPPORT_DATABASE_POOL_MAX) || 4),
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      ...(/^(1|true|yes)$/i.test(String(process.env.SUPPORT_DATABASE_SSL || '').trim())
        ? { ssl: { rejectUnauthorized: false } }
        : {}),
    });
    supportPool.on('error', err => {
      console.error('[support-store] Lỗi pool rảnh:', err?.message || err);
    });
  }
  return supportPool;
}

async function storeQuery<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: any[] = [],
): Promise<QueryResult<T>> {
  if (supportDbUrl()) return getSupportPool().query<T>(text, params);
  return pgQuery<T>(text, params);
}

function rememberTicket(ticket: SupportTicket): void {
  memTickets.set(ticket.ticket_id, clone(ticket));
  // Trong chế độ PostgreSQL, mem chỉ là cache dự phòng khi DB lỗi;
  // giới hạn để không phình RAM khi chạy lâu dài.
  while (memTickets.size > MAX_MEM_TICKETS) {
    const oldest = memTickets.keys().next().value;
    if (!oldest) break;
    memTickets.delete(oldest);
  }
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

function nowIso(): string {
  return new Date().toISOString();
}

export async function initSupportStore(): Promise<void> {
  if (initialized) return;
  initialized = true;
  if (!isSupportDbConfigured()) {
    console.warn('[support-store] PostgreSQL chưa cấu hình — ticket hỗ trợ lưu tạm trong RAM.');
    return;
  }
  try {
    await storeQuery(`
      CREATE TABLE IF NOT EXISTS support_tickets (
        ticket_id text PRIMARY KEY,
        status text NOT NULL,
        data jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await storeQuery(`CREATE INDEX IF NOT EXISTS support_tickets_status_idx ON support_tickets(status)`);
    await storeQuery(`CREATE INDEX IF NOT EXISTS support_tickets_created_idx ON support_tickets(created_at DESC)`);
    await storeQuery(`
      CREATE TABLE IF NOT EXISTS support_sessions (
        chat_id text PRIMARY KEY,
        data jsonb NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    console.log('[support-store] Đã sẵn sàng bảng support_tickets / support_sessions.');
  } catch (err: any) {
    console.error('[support-store] Không tạo được bảng, chuyển sang RAM:', err?.message || err);
  }
}

function usePostgres(): boolean {
  return isSupportDbConfigured();
}

export async function getSession(chatId: string): Promise<SupportSession | null> {
  const id = String(chatId || '').trim();
  if (!id) return null;
  if (!usePostgres()) {
    const found = memSessions.get(id);
    return found ? clone(found) : null;
  }
  try {
    const result = await storeQuery<{ data: SupportSession }>('SELECT data FROM support_sessions WHERE chat_id = $1', [id]);
    const row = result.rows[0]?.data;
    return row ? clone(row) : null;
  } catch (err: any) {
    console.warn('[support-store] getSession failed:', err?.message || err);
    const found = memSessions.get(id);
    return found ? clone(found) : null;
  }
}

export async function saveSession(session: SupportSession): Promise<void> {
  const id = String(session.chat_id || '').trim();
  if (!id) return;
  session.updated_at = nowIso();
  memSessions.set(id, clone(session));
  if (!usePostgres()) return;
  try {
    await storeQuery(
      `INSERT INTO support_sessions (chat_id, data, updated_at)
       VALUES ($1, $2::jsonb, now())
       ON CONFLICT (chat_id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
      [id, JSON.stringify(session)],
    );
  } catch (err: any) {
    console.warn('[support-store] saveSession failed:', err?.message || err);
  }
}

export async function deleteSession(chatId: string): Promise<void> {
  const id = String(chatId || '').trim();
  if (!id) return;
  memSessions.delete(id);
  if (!usePostgres()) return;
  try {
    await storeQuery('DELETE FROM support_sessions WHERE chat_id = $1', [id]);
  } catch (err: any) {
    console.warn('[support-store] deleteSession failed:', err?.message || err);
  }
}

export async function createTicket(ticket: SupportTicket): Promise<SupportTicket> {
  const record = clone(ticket);
  record.created_at = record.created_at || nowIso();
  record.updated_at = nowIso();
  rememberTicket(record);
  if (usePostgres()) {
    try {
      await storeQuery(
        `INSERT INTO support_tickets (ticket_id, status, data, created_at, updated_at)
         VALUES ($1, $2, $3::jsonb, $4::timestamptz, now())`,
        [record.ticket_id, record.status, JSON.stringify(record), record.created_at],
      );
    } catch (err: any) {
      console.error('[support-store] createTicket failed:', err?.message || err);
    }
  }
  return clone(record);
}

export async function updateTicket(
  ticketId: string,
  patch: Partial<SupportTicket>,
): Promise<SupportTicket | null> {
  const id = String(ticketId || '').trim();
  const current = await getTicket(id);
  if (!current) return null;
  const next: SupportTicket = {
    ...current,
    ...patch,
    ticket_id: current.ticket_id,
    created_at: current.created_at,
    updated_at: nowIso(),
  };
  rememberTicket(next);
  if (usePostgres()) {
    try {
      await storeQuery(
        `UPDATE support_tickets SET status = $2, data = $3::jsonb, updated_at = now() WHERE ticket_id = $1`,
        [id, next.status, JSON.stringify(next)],
      );
    } catch (err: any) {
      console.error('[support-store] updateTicket failed:', err?.message || err);
    }
  }
  return clone(next);
}

export async function getTicket(ticketId: string): Promise<SupportTicket | null> {
  const id = String(ticketId || '').trim();
  if (!id) return null;
  if (usePostgres()) {
    try {
      const result = await storeQuery<{ data: SupportTicket }>('SELECT data FROM support_tickets WHERE ticket_id = $1', [id]);
      const row = result.rows[0]?.data;
      if (row) return clone(row);
    } catch (err: any) {
      console.warn('[support-store] getTicket failed:', err?.message || err);
    }
  }
  const found = memTickets.get(id);
  return found ? clone(found) : null;
}

export async function listTickets(options: { status?: string; limit?: number } = {}): Promise<SupportTicket[]> {
  const limit = Math.max(1, Math.min(300, Number(options.limit) || 100));
  const status = String(options.status || '').trim().toUpperCase();
  if (usePostgres()) {
    try {
      const result = status && status !== 'ALL'
        ? await storeQuery<{ data: SupportTicket }>(
            'SELECT data FROM support_tickets WHERE status = $1 ORDER BY created_at DESC LIMIT $2',
            [status, limit],
          )
        : await storeQuery<{ data: SupportTicket }>(
            'SELECT data FROM support_tickets ORDER BY created_at DESC LIMIT $1',
            [limit],
          );
      return result.rows.map(row => clone(row.data));
    } catch (err: any) {
      console.warn('[support-store] listTickets failed:', err?.message || err);
    }
  }
  const all = [...memTickets.values()]
    .filter(item => !status || status === 'ALL' || item.status === status)
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
    .slice(0, limit);
  return all.map(clone);
}

export async function countTicketsByStatus(): Promise<Record<string, number>> {
  const all = await listTickets({ limit: 300 });
  const counts: Record<string, number> = {};
  for (const item of all) counts[item.status] = (counts[item.status] || 0) + 1;
  return counts;
}
