import { randomUUID } from 'crypto';
import { Pool, QueryResult, QueryResultRow } from 'pg';
import { isPostgresConfigured, pgQuery } from '../../config/database.js';

/**
 * Kho lưu ticket do NHÂN VIÊN tạo từ cổng web
 * "Hỗ Trợ Nhân Viên – UmBoMilk_AI 24/7".
 *
 * Tách riêng bảng `employee_support_tickets` để không trộn với ticket bot
 * Telegram (`support_tickets`). Production dùng chung PostgreSQL của module hỗ
 * trợ; dev không cấu hình DB thì lưu RAM để vẫn chạy thử được.
 */

export type EmployeeTicketStatus = 'PENDING' | 'PROCESSING' | 'RESOLVED' | 'REJECTED';

export interface EmployeeTicketAttachment {
  file_name: string;
  original_name: string;
  mime_type: string;
  size: number;
}

export interface EmployeeTicketMessage {
  message_id: string;
  role: 'AI' | 'ADMIN' | 'SYSTEM';
  author?: string;
  text: string;
  at: string;
}

export interface EmployeeTicket {
  ticket_id: string;
  ticket_code: string;
  status: EmployeeTicketStatus;
  employee_id: string;
  employee_code: string;
  employee_name: string;
  branch_id: string;
  branch_name: string;
  ticket_type: string;
  ticket_type_label: string;
  description: string;
  requested_at: string;
  created_at: string;
  updated_at: string;
  resolved_at?: string;
  resolved_by?: string;
  resolved_role?: string;
  resolution?: string;
  ai_summary?: string;
  ai_area?: string;
  ai_severity?: string;
  ai_analysis_at?: string;
  attachments: EmployeeTicketAttachment[];
  inbox: EmployeeTicketMessage[];
  /** File PDF phiếu trên Drive ở thư mục "Ticker Chưa Xử Lý". */
  pdf_drive_file_id?: string;
  pdf_drive_url?: string;
  /** File PDF phiếu trên Drive ở thư mục "Ticker Đã Xử Lý" (sau khi xử lý). */
  resolved_pdf_drive_file_id?: string;
  resolved_pdf_drive_url?: string;
  /** Kết quả gửi Telegram để Admin đối chiếu. */
  telegram_pending_sent_at?: string;
  telegram_resolved_sent_at?: string;
  telegram_error?: string;
}

const memTickets = new Map<string, EmployeeTicket>();
const MAX_MEM_TICKETS = 500;
let initialized = false;
let ticketPool: Pool | null = null;

function ticketDbUrl(): string {
  return String(process.env.SUPPORT_DATABASE_URL || '').trim();
}

function isTicketDbConfigured(): boolean {
  return !!ticketDbUrl() || isPostgresConfigured();
}

function getTicketPool(): Pool {
  if (!ticketPool) {
    ticketPool = new Pool({
      connectionString: ticketDbUrl(),
      max: Math.max(1, Number(process.env.SUPPORT_DATABASE_POOL_MAX) || 4),
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      ...(/^(1|true|yes)$/i.test(String(process.env.SUPPORT_DATABASE_SSL || '').trim())
        ? { ssl: { rejectUnauthorized: false } }
        : {}),
    });
    ticketPool.on('error', (err) => {
      console.error('[employee-ticket-store] Lỗi pool rảnh:', err?.message || err);
    });
  }
  return ticketPool;
}

async function storeQuery<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: any[] = [],
): Promise<QueryResult<T>> {
  if (ticketDbUrl()) return getTicketPool().query<T>(text, params);
  return pgQuery<T>(text, params);
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

function nowIso(): string {
  return new Date().toISOString();
}

function remember(ticket: EmployeeTicket): void {
  memTickets.set(ticket.ticket_id, clone(ticket));
  while (memTickets.size > MAX_MEM_TICKETS) {
    const oldest = memTickets.keys().next().value;
    if (!oldest) break;
    memTickets.delete(oldest);
  }
}

function usePostgres(): boolean {
  return isTicketDbConfigured();
}

export async function initEmployeeTicketStore(): Promise<void> {
  if (initialized) return;
  initialized = true;
  if (!usePostgres()) {
    console.warn('[employee-ticket-store] PostgreSQL chưa cấu hình — ticket nhân viên lưu tạm trong RAM.');
    return;
  }
  try {
    await storeQuery(`
      CREATE TABLE IF NOT EXISTS employee_support_tickets (
        ticket_id text PRIMARY KEY,
        status text NOT NULL,
        employee_id text NOT NULL,
        data jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await storeQuery(`CREATE INDEX IF NOT EXISTS employee_support_tickets_status_idx ON employee_support_tickets(status)`);
    await storeQuery(`CREATE INDEX IF NOT EXISTS employee_support_tickets_employee_idx ON employee_support_tickets(employee_id)`);
    await storeQuery(`CREATE INDEX IF NOT EXISTS employee_support_tickets_created_idx ON employee_support_tickets(created_at DESC)`);
    console.log('[employee-ticket-store] Đã sẵn sàng bảng employee_support_tickets.');
  } catch (err: any) {
    console.error('[employee-ticket-store] Không tạo được bảng, chuyển sang RAM:', err?.message || err);
  }
}

export async function createEmployeeTicket(ticket: EmployeeTicket): Promise<EmployeeTicket> {
  const record = clone(ticket);
  record.created_at = record.created_at || nowIso();
  record.updated_at = nowIso();
  remember(record);
  if (usePostgres()) {
    try {
      await storeQuery(
        `INSERT INTO employee_support_tickets (ticket_id, status, employee_id, data, created_at, updated_at)
         VALUES ($1, $2, $3, $4::jsonb, $5::timestamptz, now())`,
        [record.ticket_id, record.status, record.employee_id, JSON.stringify(record), record.created_at],
      );
    } catch (err: any) {
      console.error('[employee-ticket-store] create failed:', err?.message || err);
    }
  }
  return clone(record);
}

export async function updateEmployeeTicket(
  ticketId: string,
  patch: Partial<EmployeeTicket>,
): Promise<EmployeeTicket | null> {
  const id = String(ticketId || '').trim();
  const current = await getEmployeeTicket(id);
  if (!current) return null;
  const next: EmployeeTicket = {
    ...current,
    ...patch,
    ticket_id: current.ticket_id,
    created_at: current.created_at,
    updated_at: nowIso(),
  };
  remember(next);
  if (usePostgres()) {
    try {
      await storeQuery(
        `UPDATE employee_support_tickets SET status = $2, data = $3::jsonb, updated_at = now() WHERE ticket_id = $1`,
        [id, next.status, JSON.stringify(next)],
      );
    } catch (err: any) {
      console.error('[employee-ticket-store] update failed:', err?.message || err);
    }
  }
  return clone(next);
}

export async function getEmployeeTicket(ticketId: string): Promise<EmployeeTicket | null> {
  const id = String(ticketId || '').trim();
  if (!id) return null;
  if (usePostgres()) {
    try {
      const result = await storeQuery<{ data: EmployeeTicket }>(
        'SELECT data FROM employee_support_tickets WHERE ticket_id = $1',
        [id],
      );
      const row = result.rows[0]?.data;
      if (row) return clone(row);
    } catch (err: any) {
      console.warn('[employee-ticket-store] get failed:', err?.message || err);
    }
  }
  const found = memTickets.get(id);
  return found ? clone(found) : null;
}

export async function listEmployeeTickets(options: {
  employeeId?: string;
  status?: string;
  limit?: number;
} = {}): Promise<EmployeeTicket[]> {
  const limit = Math.max(1, Math.min(500, Number(options.limit) || 100));
  const employeeId = String(options.employeeId || '').trim();
  const status = String(options.status || '').trim().toUpperCase();
  if (usePostgres()) {
    try {
      const where: string[] = [];
      const params: any[] = [];
      if (employeeId) {
        params.push(employeeId);
        where.push(`employee_id = $${params.length}`);
      }
      if (status && status !== 'ALL') {
        params.push(status);
        where.push(`status = $${params.length}`);
      }
      params.push(limit);
      const result = await storeQuery<{ data: EmployeeTicket }>(
        `SELECT data FROM employee_support_tickets
         ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
         ORDER BY created_at DESC LIMIT $${params.length}`,
        params,
      );
      if (result.rows.length) return result.rows.map((row) => clone(row.data));
    } catch (err: any) {
      console.warn('[employee-ticket-store] list failed:', err?.message || err);
    }
  }
  return [...memTickets.values()]
    .filter((item) => (!employeeId || item.employee_id === employeeId)
      && (!status || status === 'ALL' || item.status === status))
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
    .slice(0, limit)
    .map(clone);
}

/** Ticket mới nhất của một nhân viên (dùng cho ràng buộc chống spam 30 phút). */
export async function getLatestEmployeeTicket(employeeId: string): Promise<EmployeeTicket | null> {
  const list = await listEmployeeTickets({ employeeId, limit: 1 });
  return list[0] || null;
}

export function newEmployeeTicketMessage(
  role: EmployeeTicketMessage['role'],
  text: string,
  author?: string,
): EmployeeTicketMessage {
  return {
    message_id: `MSG-${Date.now()}-${randomUUID().slice(0, 6)}`,
    role,
    author,
    text: String(text || ''),
    at: nowIso(),
  };
}
