import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Bot,
  CheckCircle,
  ExternalLink,
  Image as ImageIcon,
  RefreshCw,
  Send,
  Settings,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import { apiRequest, getApiBase, getAuthToken } from '../services/api';

/**
 * Tab "Sự cố & AI": Admin xem các lỗi người dùng gửi qua Telegram bot,
 * đọc chẩn đoán AI + ảnh chụp, rồi Duyệt (tạo nhánh/PR GitHub) hoặc Từ chối.
 *
 * AI KHÔNG tự sửa code production — chỉ đề xuất; Admin review PR rồi merge
 * vào nhánh `vps` để autodeploy.
 */

type Status = 'ALL' | 'AWAITING_ADMIN' | 'APPROVED' | 'PR_CREATED' | 'REJECTED' | 'CLOSED';

const STATUS_LABEL: Record<string, string> = {
  AWAITING_ADMIN: 'Chờ Admin duyệt',
  APPROVED: 'Đã duyệt',
  PR_CREATED: 'Đã tạo PR',
  REJECTED: 'Đã từ chối',
  CLOSED: 'Đã đóng',
  DRAFT: 'Nháp',
};

const STATUS_STYLE: Record<string, { bg: string; fg: string }> = {
  AWAITING_ADMIN: { bg: '#FEF3C7', fg: '#92400E' },
  APPROVED: { bg: '#DBEAFE', fg: '#1E40AF' },
  PR_CREATED: { bg: '#D1FAE5', fg: '#065F46' },
  REJECTED: { bg: '#FEE2E2', fg: '#991B1B' },
  CLOSED: { bg: '#E5E7EB', fg: '#374151' },
  DRAFT: { bg: '#E5E7EB', fg: '#374151' },
};

const SEVERITY_STYLE: Record<string, { bg: string; fg: string; label: string }> = {
  CRITICAL: { bg: '#FEE2E2', fg: '#991B1B', label: '🚨 Nghiêm trọng' },
  HIGH: { bg: '#FFEDD5', fg: '#9A3412', label: '🔴 Cao' },
  MEDIUM: { bg: '#FEF3C7', fg: '#92400E', label: '🟡 Trung bình' },
  LOW: { bg: '#D1FAE5', fg: '#065F46', label: '🟢 Thấp' },
};

function formatTime(value?: string): string {
  const t = Date.parse(String(value || ''));
  return Number.isFinite(t) ? new Date(t).toLocaleString('vi-VN') : '-';
}

function badge(style: { bg: string; fg: string }, text: string) {
  return (
    <span style={{
      display: 'inline-flex', alignItems: 'center', gap: 4,
      padding: '3px 9px', borderRadius: 999, fontSize: 11, fontWeight: 700,
      backgroundColor: style.bg, color: style.fg, whiteSpace: 'nowrap',
    }}>{text}</span>
  );
}

export const SupportIncidentsView: React.FC<{ currentUser: any }> = ({ currentUser }) => {
  const [tickets, setTickets] = useState<any[]>([]);
  const [audit, setAudit] = useState<any[]>([]);
  const [status, setStatus] = useState<Status>('ALL');
  const [config, setConfig] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [detail, setDetail] = useState<any>(null);
  const [rejecting, setRejecting] = useState('');
  const [rejectReason, setRejectReason] = useState('');
  const [approveNote, setApproveNote] = useState('');
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const thumbUrls = useRef<string[]>([]);

  const canApprove = currentUser?.role === 'ADMIN' || currentUser?.role === 'DIRECTOR';

  const notify = (kind: 'ok' | 'err', text: string) => {
    setNotice({ kind, text });
    window.setTimeout(() => setNotice(null), 5000);
  };

  const load = async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [statusRes, listRes, auditRes] = await Promise.all([
        apiRequest<any>('/support/status').catch(() => null),
        apiRequest<any[]>(`/support/tickets?limit=150${status !== 'ALL' ? `&status=${encodeURIComponent(status)}` : ''}`),
        apiRequest<any[]>('/support/audit?limit=50').catch(() => []),
      ]);
      setConfig(statusRes);
      setTickets(Array.isArray(listRes) ? listRes : []);
      setAudit(Array.isArray(auditRes) ? auditRes : []);
    } catch (err: any) {
      if (!silent) notify('err', `Không tải được danh sách sự cố: ${err?.message || err}`);
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => { void load(true); }, 15_000);
    return () => {
      window.clearInterval(timer);
      thumbUrls.current.forEach(url => URL.revokeObjectURL(url));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  useEffect(() => {
    if (!detail) return;
    let cancelled = false;
    const loadThumbs = async () => {
      const next: Record<string, string> = {};
      for (const file of (detail.attachments || []).slice(0, 6)) {
        const key = `${detail.ticket_id}/${file.file_name}`;
        if (thumbs[key]) { next[key] = thumbs[key]; continue; }
        try {
          const response = await fetch(
            `${getApiBase()}/support/attachments/${encodeURIComponent(detail.ticket_id)}/${encodeURIComponent(file.file_name)}`,
            { headers: { Authorization: `Bearer ${getAuthToken()}` } },
          );
          if (!response.ok) continue;
          const blob = await response.blob();
          const url = URL.createObjectURL(blob);
          thumbUrls.current.push(url);
          next[key] = url;
        } catch { /* ảnh lỗi thì bỏ qua */ }
      }
      if (!cancelled) setThumbs(prev => ({ ...prev, ...next }));
    };
    void loadThumbs();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail?.ticket_id]);

  const counts = config?.counts || {};
  const pending = useMemo(
    () => tickets.filter(item => item.status === 'AWAITING_ADMIN').length,
    [tickets],
  );

  const openDetail = async (ticketId: string) => {
    setBusy(`detail:${ticketId}`);
    try {
      const data = await apiRequest<any>(`/support/tickets/${encodeURIComponent(ticketId)}`);
      setDetail(data);
      setApproveNote('');
      setRejecting('');
      setRejectReason('');
    } catch (err: any) {
      notify('err', `Không tải được chi tiết: ${err?.message || err}`);
    } finally {
      setBusy('');
    }
  };

  const approve = async (ticketId: string) => {
    if (!window.confirm(`Duyệt sự cố ${ticketId} và tạo Pull Request trên GitHub?`)) return;
    setBusy(`approve:${ticketId}`);
    try {
      const updated = await apiRequest<any>(`/support/tickets/${encodeURIComponent(ticketId)}/approve`, {
        method: 'POST',
        body: JSON.stringify({ note: approveNote }),
      });
      notify('ok', updated?.github_pr_url
        ? `Đã duyệt và tạo PR: ${updated.github_pr_url}`
        : 'Đã duyệt. GitHub chưa cấu hình nên chưa tạo PR.');
      setDetail(updated);
      await load(true);
    } catch (err: any) {
      notify('err', `Không duyệt được: ${err?.message || err}`);
    } finally {
      setBusy('');
    }
  };

  const reject = async (ticketId: string) => {
    if (rejectReason.trim().length < 3) {
      notify('err', 'Vui lòng nhập lý do từ chối (ít nhất 3 ký tự).');
      return;
    }
    setBusy(`reject:${ticketId}`);
    try {
      const updated = await apiRequest<any>(`/support/tickets/${encodeURIComponent(ticketId)}/reject`, {
        method: 'POST',
        body: JSON.stringify({ reason: rejectReason.trim() }),
      });
      notify('ok', 'Đã từ chối và thông báo cho người báo.');
      setDetail(updated);
      setRejecting('');
      setRejectReason('');
      await load(true);
    } catch (err: any) {
      notify('err', `Không từ chối được: ${err?.message || err}`);
    } finally {
      setBusy('');
    }
  };

  const callAction = async (path: string, label: string) => {
    setBusy(path);
    try {
      const result = await apiRequest<any>(path, { method: 'POST', body: JSON.stringify({}) });
      notify(result?.ok === false ? 'err' : 'ok', `${label}: ${result?.url || result?.description || 'OK'}`);
    } catch (err: any) {
      notify('err', `${label} thất bại: ${err?.message || err}`);
    } finally {
      setBusy('');
    }
  };

  return (
    <div id="sec-support-incidents" style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, flexWrap: 'wrap' }}>
        <div>
          <h1 style={{ fontSize: 20, fontWeight: 800, color: 'var(--text)', display: 'flex', alignItems: 'center', gap: 8 }}>
            <Bot size={22} /> Sự cố & AI giám sát
          </h1>
          <p style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: 4 }}>
            Lỗi người dùng gửi qua Telegram → AI đọc ảnh, chẩn đoán → Admin duyệt tạo nhánh/PR GitHub.
            AI không tự sửa code production.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            onClick={() => { void load(); }}
            disabled={loading}
            style={btnStyle('ghost')}
          >
            <RefreshCw size={15} /> {loading ? 'Đang tải...' : 'Tải lại'}
          </button>
          {canApprove && (
            <>
              <button onClick={() => { void callAction('/support/telegram/set-webhook', 'Đặt webhook'); }} disabled={!!busy} style={btnStyle('ghost')}>
                <Settings size={15} /> Set webhook
              </button>
              <button onClick={() => { void callAction('/support/telegram/test', 'Gửi test'); }} disabled={!!busy} style={btnStyle('ghost')}>
                <Send size={15} /> Gửi test Admin
              </button>
              <button onClick={() => { void callAction('/support/hr-feed/test', 'Gửi test kênh HR'); }} disabled={!!busy} style={btnStyle('ghost')}>
                <Send size={15} /> Test kênh HR
              </button>
            </>
          )}
        </div>
      </div>

      {notice && (
        <div style={{
          padding: '10px 14px', borderRadius: 8, fontSize: 13, fontWeight: 600,
          backgroundColor: notice.kind === 'ok' ? '#D1FAE5' : '#FEE2E2',
          color: notice.kind === 'ok' ? '#065F46' : '#991B1B',
          border: `1px solid ${notice.kind === 'ok' ? '#6EE7B7' : '#FCA5A5'}`,
        }}>{notice.text}</div>
      )}

      {config && (
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <ConfigPill ok={config.telegram?.configured} label={`Telegram ${config.telegram?.configured ? 'đã nối' : 'chưa cấu hình'}`} />
          <ConfigPill ok={config.ai?.configured} label={`AI ${config.ai?.configured ? config.ai?.model : 'chưa có OPENAI_API_KEY'}`} />
          <ConfigPill ok={config.github?.configured && config.github?.autoPrEnabled} label={`GitHub PR ${config.github?.autoPrEnabled ? 'bật' : 'tắt'}`} />
          <ConfigPill ok={(config.telegram?.adminChatIds || []).length > 0} label={`${(config.telegram?.adminChatIds || []).length} chat Admin`} />
          {(config.telegram?.supportGroupIds || []).length > 0 && (
            <ConfigPill ok label={`${config.telegram.supportGroupIds.length} nhóm hỗ trợ`} />
          )}
          {(config.telegram?.employeeGroupIds || []).length > 0 && (
            <ConfigPill ok label={`${config.telegram.employeeGroupIds.length} nhóm nhân viên`} />
          )}
          {(config.telegram?.internalGroupIds || []).length > 0 && (
            <ConfigPill ok label={`${config.telegram.internalGroupIds.length} nhóm nội bộ`} />
          )}
          {(config.telegram?.internalGroupIds || []).length > 0 && (
            <ConfigPill ok={!!config.telegram?.internalAutoProcess} label={`Xử lý tự động ${config.telegram?.internalAutoProcess ? 'bật' : 'tắt'}`} />
          )}
          {config.hrFeed?.chatId && (
            <ConfigPill ok={config.hrFeed.enabled} label={`Kênh HR ${config.hrFeed.enabled ? 'realtime' : 'đang tắt'}`} />
          )}
        </div>
      )}

      {config?.hrFeed?.chatId && (
        <div style={{
          display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'center',
          padding: '10px 14px', borderRadius: 10, fontSize: 12,
          border: '1px solid var(--border)', backgroundColor: 'var(--surface, #F8FAFC)',
        }}>
          <span>📢 <b>Kênh thông báo HR</b> · <code>{config.hrFeed.chatId}</code></span>
          <span>Đã gửi <b>{config.hrFeed.sent ?? 0}</b></span>
          <span>Lỗi <b style={{ color: (config.hrFeed.failed ?? 0) > 0 ? '#DC2626' : undefined }}>{config.hrFeed.failed ?? 0}</b></span>
          <span>Hàng đợi <b>{config.hrFeed.queued ?? 0}</b></span>
          {config.hrFeed.lastTitle && <span>Gần nhất · {config.hrFeed.lastTitle}</span>}
        </div>
      )}

      {(!config?.telegram?.configured || !config?.ai?.configured) && (
        <div style={{ display: 'flex', gap: 10, padding: '12px 14px', borderRadius: 8, backgroundColor: '#FFFBEB', border: '1px solid #FDE68A', color: '#92400E', fontSize: 13 }}>
          <ShieldAlert size={18} />
          <div>
            {!config?.telegram?.configured && <div>• Chưa cấu hình <b>SUPPORT_TELEGRAM_BOT_TOKEN</b> — bot Telegram chưa hoạt động.</div>}
            {!config?.ai?.configured && <div>• Chưa cấu hình <b>OPENAI_API_KEY</b> — bot chỉ ghi nhận, chưa chẩn đoán bằng AI.</div>}
            <div>• Xem hướng dẫn chi tiết trong <code>docs/AI_SUPPORT_BOT.md</code>.</div>
          </div>
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12 }}>
        <StatCard label="Chờ duyệt" value={counts.AWAITING_ADMIN || pending} tone="#F59E0B" />
        <StatCard label="Đã tạo PR" value={counts.PR_CREATED || 0} tone="#10B981" />
        <StatCard label="Đã từ chối" value={counts.REJECTED || 0} tone="#EF4444" />
        <StatCard label="Tổng yêu cầu" value={config?.total ?? tickets.length} tone="#3B82F6" />
      </div>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {(['ALL', 'AWAITING_ADMIN', 'PR_CREATED', 'APPROVED', 'REJECTED', 'CLOSED'] as Status[]).map(item => (
          <button
            key={item}
            onClick={() => setStatus(item)}
            style={{
              padding: '6px 12px', borderRadius: 999, fontSize: 12, fontWeight: 700, cursor: 'pointer',
              border: `1px solid ${status === item ? 'var(--brand)' : 'var(--border)'}`,
              backgroundColor: status === item ? 'var(--brand)' : 'transparent',
              color: status === item ? '#FFF' : 'var(--text)',
            }}
          >{item === 'ALL' ? 'Tất cả' : (STATUS_LABEL[item] || item)}</button>
        ))}
      </div>

      <div style={{ backgroundColor: 'var(--surface)', borderRadius: 10, border: '1px solid var(--border)', overflow: 'hidden' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
          <thead>
            <tr style={{ backgroundColor: 'var(--bg)', textAlign: 'left', color: 'var(--text-muted)', fontSize: 11, textTransform: 'uppercase' }}>
              <th style={{ padding: '11px 14px' }}>Thời gian</th>
              <th style={{ padding: '11px 14px' }}>Mã / Tiêu đề</th>
              <th style={{ padding: '11px 14px' }}>Người báo</th>
              <th style={{ padding: '11px 14px' }}>Khu vực</th>
              <th style={{ padding: '11px 14px' }}>Mức độ</th>
              <th style={{ padding: '11px 14px' }}>Trạng thái</th>
              <th style={{ padding: '11px 14px' }}>Thao tác</th>
            </tr>
          </thead>
          <tbody>
            {tickets.map(ticket => (
              <tr key={ticket.ticket_id} style={{ borderBottom: '1px solid var(--border)' }}>
                <td style={{ padding: '12px 14px', fontSize: 11, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{formatTime(ticket.created_at)}</td>
                <td style={{ padding: '12px 14px', maxWidth: 340 }}>
                  <div style={{ fontWeight: 800, color: 'var(--brand)', fontSize: 12 }}>{ticket.ticket_id}</div>
                  <div style={{ fontWeight: 600, marginTop: 2 }}>{ticket.ai?.title || ticket.title}</div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 3 }}>
                    {ticket.attachments?.length || 0} ảnh • {ticket.messages?.length || 0} lượt chat
                  </div>
                </td>
                <td style={{ padding: '12px 14px' }}>
                  <div style={{ fontWeight: 700 }}>{ticket.requester_name}</div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    {ticket.requester_kind === 'EMPLOYEE' ? `NV ${ticket.employee_code || ''}` : (ticket.requester_role || '')}
                  </div>
                </td>
                <td style={{ padding: '12px 14px', fontSize: 12 }}>{ticket.ai?.suspected_area || 'UNKNOWN'}</td>
                <td style={{ padding: '12px 14px' }}>
                  {badge(SEVERITY_STYLE[ticket.ai?.severity || 'MEDIUM'] || SEVERITY_STYLE.MEDIUM, (SEVERITY_STYLE[ticket.ai?.severity || 'MEDIUM'] || SEVERITY_STYLE.MEDIUM).label)}
                </td>
                <td style={{ padding: '12px 14px' }}>
                  {badge(STATUS_STYLE[ticket.status] || STATUS_STYLE.DRAFT, STATUS_LABEL[ticket.status] || ticket.status)}
                </td>
                <td style={{ padding: '12px 14px' }}>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <button onClick={() => { void openDetail(ticket.ticket_id); }} disabled={busy === `detail:${ticket.ticket_id}`} style={btnStyle('ghost')}>
                      Xem
                    </button>
                    {canApprove && ticket.status === 'AWAITING_ADMIN' && (
                      <button onClick={() => { void openDetail(ticket.ticket_id); }} style={btnStyle('primary')}>
                        <CheckCircle size={14} /> Duyệt
                      </button>
                    )}
                    {ticket.github_pr_url && (
                      <a href={ticket.github_pr_url} target="_blank" rel="noreferrer" style={{ ...btnStyle('ghost'), textDecoration: 'none' }}>
                        <ExternalLink size={14} /> PR
                      </a>
                    )}
                  </div>
                </td>
              </tr>
            ))}
            {tickets.length === 0 && (
              <tr>
                <td colSpan={7} style={{ padding: 28, textAlign: 'center', color: 'var(--text-muted)' }}>
                  {loading ? 'Đang tải...' : 'Chưa có sự cố nào. Khi người dùng nhắn bot Telegram, yêu cầu sẽ xuất hiện tại đây.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Nhật ký xử lý tự động của nhóm Nội bộ: ai yêu cầu gì, lúc nào, kết quả. */}
      <div style={{ backgroundColor: 'var(--surface)', borderRadius: 10, border: '1px solid var(--border)', overflow: 'hidden' }}>
        <div style={{ padding: '13px 16px', borderBottom: '1px solid var(--border)', backgroundColor: 'var(--bg)' }}>
          <div style={{ fontSize: 14, fontWeight: 800, display: 'flex', alignItems: 'center', gap: 7 }}>
            📌 Lịch sử yêu cầu xử lý tự động
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 3 }}>
            Nhóm Nội bộ xử lý không cần Admin duyệt — lưu lại người yêu cầu để đối chiếu.
          </div>
        </div>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
          <thead>
            <tr style={{ backgroundColor: 'var(--bg)', textAlign: 'left', color: 'var(--text-muted)', fontSize: 11, textTransform: 'uppercase' }}>
              <th style={{ padding: '10px 14px' }}>Thời gian</th>
              <th style={{ padding: '10px 14px' }}>Người yêu cầu</th>
              <th style={{ padding: '10px 14px' }}>Loại</th>
              <th style={{ padding: '10px 14px' }}>Nội dung</th>
              <th style={{ padding: '10px 14px' }}>Kết quả</th>
              <th style={{ padding: '10px 14px' }}>Ticket</th>
            </tr>
          </thead>
          <tbody>
            {audit.map((entry: any) => (
              <tr key={entry.audit_id} style={{ borderBottom: '1px solid var(--border)', verticalAlign: 'top' }}>
                <td style={{ padding: '10px 14px', fontSize: 11, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{formatTime(entry.created_at)}</td>
                <td style={{ padding: '10px 14px' }}>
                  <div style={{ fontWeight: 700 }}>{entry.sender_name || 'Nội bộ'}</div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{entry.role || ''}{entry.telegram_user_id ? ` • TG ${entry.telegram_user_id}` : ''}</div>
                </td>
                <td style={{ padding: '10px 14px' }}>{entry.action === 'TICKET_AUTO_PROCESS' ? '⚡ Sự cố' : '🤖 Vận hành'}</td>
                <td style={{ padding: '10px 14px', maxWidth: 340 }}>{String(entry.request || '').slice(0, 240)}</td>
                <td style={{ padding: '10px 14px', maxWidth: 300, color: 'var(--text-muted)' }}>{String(entry.result || '').slice(0, 200)}</td>
                <td style={{ padding: '10px 14px', fontSize: 11 }}>{entry.ticket_id || '-'}</td>
              </tr>
            ))}
            {audit.length === 0 && (
              <tr>
                <td colSpan={6} style={{ padding: 24, textAlign: 'center', color: 'var(--text-muted)' }}>
                  Chưa có yêu cầu tự động nào được ghi nhận.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {detail && (
        <div style={modalOverlay} onClick={() => setDetail(null)}>
          <div style={modalCard} onClick={event => event.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
              <div>
                <div style={{ fontSize: 12, color: 'var(--text-muted)', fontWeight: 700 }}>{detail.ticket_id}</div>
                <h2 style={{ fontSize: 17, fontWeight: 800, marginTop: 2 }}>{detail.ai?.title || detail.title}</h2>
                <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
                  {badge(STATUS_STYLE[detail.status] || STATUS_STYLE.DRAFT, STATUS_LABEL[detail.status] || detail.status)}
                  {badge(SEVERITY_STYLE[detail.ai?.severity || 'MEDIUM'] || SEVERITY_STYLE.MEDIUM, (SEVERITY_STYLE[detail.ai?.severity || 'MEDIUM'] || SEVERITY_STYLE.MEDIUM).label)}
                  <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{formatTime(detail.created_at)}</span>
                </div>
              </div>
              <button onClick={() => setDetail(null)} style={btnStyle('ghost')}><XCircle size={15} /> Đóng</button>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14, marginTop: 14 }}>
              <InfoBlock title="Người báo">
                <div style={{ fontWeight: 700 }}>{detail.requester_name}</div>
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  {detail.requester_kind === 'EMPLOYEE' ? `Nhân viên • ${detail.employee_code || ''}` : `Nội bộ • ${detail.requester_role || ''}`}
                </div>
                {detail.requester_phone && <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>SĐT đã xác minh</div>}
                {detail.auto_processed && (
                  <div style={{ marginTop: 6 }}>{badge({ bg: '#D1FAE5', fg: '#065F46' }, '⚡ Xử lý tự động')}</div>
                )}
              </InfoBlock>
              <InfoBlock title="AI chẩn đoán">
                <div style={{ fontSize: 12 }}><b>Khu vực:</b> {detail.ai?.suspected_area || 'UNKNOWN'}</div>
                <div style={{ fontSize: 12, marginTop: 4 }}><b>Tóm tắt:</b> {detail.ai?.summary || detail.description}</div>
              </InfoBlock>
            </div>

            {detail.ai?.root_cause_hypothesis && (
              <InfoBlock title="Nguyên nhân khả nghi" style={{ marginTop: 12 }}>
                <div style={{ fontSize: 13, whiteSpace: 'pre-wrap' }}>{detail.ai.root_cause_hypothesis}</div>
              </InfoBlock>
            )}

            {Array.isArray(detail.ai?.fix_plan) && detail.ai.fix_plan.length > 0 && (
              <InfoBlock title="Hướng sửa đề xuất (Admin review)" style={{ marginTop: 12 }}>
                <ol style={{ margin: 0, paddingLeft: 20, fontSize: 13 }}>
                  {detail.ai.fix_plan.map((step: string, index: number) => <li key={index} style={{ marginBottom: 4 }}>{step}</li>)}
                </ol>
              </InfoBlock>
            )}

            {(detail.attachments || []).length > 0 && (
              <InfoBlock title="Ảnh chụp" style={{ marginTop: 12 }}>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {(detail.attachments || []).slice(0, 6).map((file: any, index: number) => {
                    const key = `${detail.ticket_id}/${file.file_name}`;
                    const url = thumbs[key];
                    return (
                      <a key={key} href={url || '#'} target="_blank" rel="noreferrer" onClick={event => { if (!url) event.preventDefault(); }}
                        style={{ width: 116, height: 86, borderRadius: 8, border: '1px solid var(--border)', overflow: 'hidden', backgroundColor: 'var(--bg)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>
                        {url ? <img src={url} alt={`Ảnh ${index + 1}`} style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : <ImageIcon size={20} />}
                      </a>
                    );
                  })}
                </div>
              </InfoBlock>
            )}

            <InfoBlock title={`Hội thoại (${(detail.messages || []).length} lượt)`} style={{ marginTop: 12 }}>
              <div style={{ maxHeight: 220, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
                {(detail.messages || []).map((message: any, index: number) => (
                  <div key={index} style={{
                    padding: '7px 10px', borderRadius: 8, fontSize: 12,
                    backgroundColor: message.role === 'user' ? 'var(--bg)' : '#EFF6FF',
                    alignSelf: message.role === 'user' ? 'flex-start' : 'flex-end',
                    maxWidth: '88%', whiteSpace: 'pre-wrap',
                  }}>
                    <b style={{ fontSize: 10, textTransform: 'uppercase', color: 'var(--text-muted)' }}>{message.role}</b>
                    <div>{message.text}</div>
                  </div>
                ))}
              </div>
            </InfoBlock>

            {detail.github_pr_url && (
              <div style={{ marginTop: 12, padding: '10px 12px', borderRadius: 8, backgroundColor: '#D1FAE5', color: '#065F46', fontSize: 13, fontWeight: 600 }}>
                Pull Request: <a href={detail.github_pr_url} target="_blank" rel="noreferrer" style={{ color: '#065F46' }}>{detail.github_pr_url}</a>
              </div>
            )}
            {detail.github_error && (
              <div style={{ marginTop: 10, padding: '10px 12px', borderRadius: 8, backgroundColor: '#FFFBEB', color: '#92400E', fontSize: 12 }}>
                GitHub: {detail.github_error}
              </div>
            )}

            {canApprove && (detail.status === 'AWAITING_ADMIN' || detail.status === 'APPROVED') && (
              <div style={{ marginTop: 16, paddingTop: 14, borderTop: '1px solid var(--border)' }}>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 700, marginBottom: 6 }}>Ghi chú duyệt (không bắt buộc)</label>
                <input
                  value={approveNote}
                  onChange={event => setApproveNote(event.target.value)}
                  placeholder="Ví dụ: ưu tiên sửa lỗi chấm công ca 2"
                  style={inputStyle}
                />
                <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
                  <button onClick={() => { void approve(detail.ticket_id); }} disabled={!!busy} style={btnStyle('success')}>
                    <CheckCircle size={15} /> {busy === `approve:${detail.ticket_id}` ? 'Đang tạo PR...' : 'Duyệt & tạo PR'}
                  </button>
                  <button onClick={() => setRejecting(detail.ticket_id)} disabled={!!busy} style={btnStyle('danger')}>
                    <XCircle size={15} /> Từ chối
                  </button>
                </div>

                {rejecting === detail.ticket_id && (
                  <div style={{ marginTop: 10 }}>
                    <textarea
                      value={rejectReason}
                      onChange={event => setRejectReason(event.target.value)}
                      placeholder="Lý do từ chối (bắt buộc)..."
                      rows={2}
                      style={{ ...inputStyle, resize: 'vertical' }}
                    />
                    <button onClick={() => { void reject(detail.ticket_id); }} disabled={!!busy} style={{ ...btnStyle('danger'), marginTop: 8 }}>
                      {busy === `reject:${detail.ticket_id}` ? 'Đang gửi...' : 'Xác nhận từ chối'}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

const btnStyle = (kind: 'primary' | 'ghost' | 'success' | 'danger'): React.CSSProperties => {
  const base: React.CSSProperties = {
    display: 'inline-flex', alignItems: 'center', gap: 6,
    padding: '7px 12px', borderRadius: 7, fontSize: 12, fontWeight: 700,
    cursor: 'pointer', border: '1px solid var(--border)', backgroundColor: 'transparent', color: 'var(--text)',
  };
  if (kind === 'primary') return { ...base, backgroundColor: 'var(--brand)', color: '#FFF', borderColor: 'var(--brand)' };
  if (kind === 'success') return { ...base, backgroundColor: '#059669', color: '#FFF', borderColor: '#059669' };
  if (kind === 'danger') return { ...base, backgroundColor: '#DC2626', color: '#FFF', borderColor: '#DC2626' };
  return base;
};

const inputStyle: React.CSSProperties = {
  width: '100%', padding: '8px 10px', borderRadius: 7, border: '1px solid var(--border)',
  fontSize: 13, backgroundColor: 'var(--surface)', color: 'var(--text)',
};

const modalOverlay: React.CSSProperties = {
  position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.5)',
  display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 120, padding: 20,
};

const modalCard: React.CSSProperties = {
  backgroundColor: 'var(--surface)', borderRadius: 12, padding: 20,
  width: 'min(760px, 96vw)', maxHeight: '90vh', overflow: 'auto',
  boxShadow: 'var(--shadow-modal)', border: '1px solid var(--border)',
};

const InfoBlock: React.FC<{ title: string; children: React.ReactNode; style?: React.CSSProperties }> = ({ title, children, style }) => (
  <div style={{ padding: 12, borderRadius: 8, backgroundColor: 'var(--bg)', border: '1px solid var(--border)', ...style }}>
    <div style={{ fontSize: 11, fontWeight: 800, textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: 6 }}>{title}</div>
    {children}
  </div>
);

const StatCard: React.FC<{ label: string; value: number; tone: string }> = ({ label, value, tone }) => (
  <div style={{ padding: '12px 14px', borderRadius: 10, backgroundColor: 'var(--surface)', border: '1px solid var(--border)', borderLeft: `4px solid ${tone}` }}>
    <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>{label}</div>
    <div style={{ fontSize: 24, fontWeight: 800, color: 'var(--text)', marginTop: 2 }}>{value}</div>
  </div>
);

const ConfigPill: React.FC<{ ok?: boolean; label: string }> = ({ ok, label }) => (
  <span style={{
    display: 'inline-flex', alignItems: 'center', gap: 6,
    padding: '5px 10px', borderRadius: 999, fontSize: 11, fontWeight: 700,
    backgroundColor: ok ? '#D1FAE5' : '#FEE2E2', color: ok ? '#065F46' : '#991B1B',
  }}>
    <Activity size={12} /> {label}
  </span>
);
