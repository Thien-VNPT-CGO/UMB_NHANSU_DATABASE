import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Bot,
  CheckCircle2,
  ChevronLeft,
  Clock,
  FileImage,
  Inbox,
  Loader2,
  Lock,
  Paperclip,
  RefreshCw,
  Send,
  Sparkles,
  Ticket,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { apiRequest, getApiBase, getAuthToken } from '../services/api';

/**
 * Tab "Hỗ Trợ Nhân Viên – UmBoMilk_AI 24/7".
 *
 * Nhân viên chọn loại lỗi, mô tả và đính kèm tối đa 5 ảnh (không giới hạn dung
 * lượng) rồi gửi ticket. Hệ thống tự sinh mã ticket, đẩy PDF lên Drive, báo
 * Telegram realtime và AI trả kết quả vào Hộp thư ngay trong tab này.
 */

interface TicketType {
  code: string;
  label: string;
  hint: string;
  group: string;
}

interface TicketMessage {
  message_id: string;
  role: 'AI' | 'ADMIN' | 'SYSTEM';
  author?: string;
  text: string;
  at: string;
}

interface TicketAttachment {
  file_name: string;
  original_name: string;
  mime_type: string;
  size: number;
}

interface SupportTicket {
  ticket_id: string;
  ticket_code: string;
  status: 'PENDING' | 'PROCESSING' | 'RESOLVED' | 'REJECTED';
  ticket_type: string;
  ticket_type_label: string;
  description: string;
  requested_at: string;
  created_at: string;
  resolved_at?: string;
  resolved_by?: string;
  resolution?: string;
  attachments: TicketAttachment[];
  inbox: TicketMessage[];
  pdf_drive_url?: string;
  resolved_pdf_drive_url?: string;
}

interface CooldownInfo {
  blocked: boolean;
  remainingSeconds: number;
  nextAllowedAt: string | null;
  cooldownMinutes: number;
  lastTicketId?: string;
  lastTicketStatus?: string;
}

interface PickedImage {
  id: string;
  dataUrl: string;
  name: string;
  size: number;
}

interface Props {
  /** Hiển thị thông báo lên thanh toast của cổng nhân viên (tuỳ chọn). */
  onToast?: (type: 'ok' | 'err', message: string) => void;
}

const BRAND = '#E85D92';
const BRAND_SOFT = '#FDF2F7';
const TEXT = '#273142';
const MUTED = '#6B7280';
const BORDER = '#F0E2DE';
const OK = '#0F9D6B';
const WARN = '#B45309';
const DANGER = '#DC2626';

const STATUS_META: Record<string, { label: string; fg: string; bg: string }> = {
  PENDING: { label: 'Chờ xử lý', fg: WARN, bg: '#FFFBEB' },
  PROCESSING: { label: 'Đang xử lý', fg: '#1E40AF', bg: '#DBEAFE' },
  RESOLVED: { label: 'Đã xử lý', fg: OK, bg: '#ECFDF5' },
  REJECTED: { label: 'Từ chối', fg: DANGER, bg: '#FEE2E2' },
};

function formatDateTime(value?: string): string {
  const time = Date.parse(String(value || ''));
  if (!Number.isFinite(time)) return '—';
  return new Date(time).toLocaleString('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour12: false,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('READ_FAILED'));
    reader.readAsDataURL(file);
  });
}

/**
 * Ảnh chụp màn hình/điện thoại thường rất lớn (5–20MB). Nén về tối đa 1600px
 * để gửi nhanh, PDF nhẹ và AI đọc ảnh không bị quá tải — nhân viên vẫn chọn
 * được ảnh gốc với mọi dung lượng.
 */
const MAX_UPLOAD_DIMENSION = 1600;
const UPLOAD_JPEG_QUALITY = 0.85;

function loadImageElement(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('IMAGE_DECODE_FAILED'));
    image.src = dataUrl;
  });
}

async function prepareImageForUpload(file: File): Promise<{ dataUrl: string; name: string; size: number }> {
  const original = await readFileAsDataUrl(file);
  const fallback = { dataUrl: original, name: file.name || 'image', size: file.size };
  // Giữ nguyên GIF/HEIC và ảnh không phải JPEG/PNG/WEBP để tránh mất dữ liệu.
  if (!/^image\/(jpe?g|png|webp)$/i.test(String(file.type || ''))) return fallback;
  try {
    const image = await loadImageElement(original);
    const sourceWidth = image.naturalWidth || image.width;
    const sourceHeight = image.naturalHeight || image.height;
    if (!sourceWidth || !sourceHeight) return fallback;
    const scale = Math.min(1, MAX_UPLOAD_DIMENSION / Math.max(sourceWidth, sourceHeight));
    const width = Math.max(1, Math.round(sourceWidth * scale));
    const height = Math.max(1, Math.round(sourceHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) return fallback;
    // Nền trắng để ảnh PNG trong suốt không bị đen khi chuyển sang JPEG.
    context.fillStyle = '#FFFFFF';
    context.fillRect(0, 0, width, height);
    context.drawImage(image, 0, 0, width, height);
    const compressed = canvas.toDataURL('image/jpeg', UPLOAD_JPEG_QUALITY);
    // Ảnh nhỏ đã tối ưu sẵn: giữ bản gốc nếu nén không nhỏ hơn.
    if (!compressed || compressed.length >= original.length) return fallback;
    return {
      dataUrl: compressed,
      name: String(file.name || 'image').replace(/\.[^.]+$/, '') + '.jpg',
      size: Math.round(compressed.length * 0.75),
    };
  } catch {
    return fallback;
  }
}

async function fetchAttachmentObjectUrl(ticketId: string, fileName: string): Promise<string | null> {
  try {
    const base = getApiBase();
    const token = getAuthToken();
    const res = await fetch(
      `${base}/me/support-tickets/${encodeURIComponent(ticketId)}/attachments/${encodeURIComponent(fileName)}`,
      { headers: token ? { Authorization: `Bearer ${token}` } : {} },
    );
    if (!res.ok) return null;
    const blob = await res.blob();
    return URL.createObjectURL(blob);
  } catch {
    return null;
  }
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <div style={{ fontSize: '12px', fontWeight: 800, color: MUTED, letterSpacing: '0.4px', marginBottom: '8px' }}>
      {children}
    </div>
  );
}

function StatusChip({ status }: { status: string }) {
  const meta = STATUS_META[status] || STATUS_META.PENDING;
  return (
    <span style={{
      display: 'inline-flex', alignItems: 'center', gap: '4px',
      fontSize: '10px', fontWeight: 800, padding: '3px 8px', borderRadius: '9999px',
      color: meta.fg, backgroundColor: meta.bg,
    }}>
      {meta.label}
    </span>
  );
}

function TicketAttachments({ ticket }: { ticket: SupportTicket }) {
  const [urls, setUrls] = useState<Record<string, string>>({});
  useEffect(() => {
    let alive = true;
    const created: string[] = [];
    (async () => {
      const next: Record<string, string> = {};
      for (const file of ticket.attachments || []) {
        const url = await fetchAttachmentObjectUrl(ticket.ticket_id, file.file_name);
        if (url) {
          next[file.file_name] = url;
          created.push(url);
        }
      }
      if (alive) setUrls(next);
      else created.forEach((url) => { try { URL.revokeObjectURL(url); } catch { /* ignore */ } });
    })();
    return () => {
      alive = false;
      created.forEach((url) => { try { URL.revokeObjectURL(url); } catch { /* ignore */ } });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ticket.ticket_id, ticket.attachments.length]);

  if (!(ticket.attachments || []).length) return null;
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '6px', marginTop: '10px' }}>
      {ticket.attachments.map((file) => (
        <a
          key={file.file_name}
          href={urls[file.file_name] || undefined}
          target="_blank"
          rel="noreferrer"
          style={{
            display: 'block', aspectRatio: '1 / 1', borderRadius: '10px', overflow: 'hidden',
            backgroundColor: '#F8FAFC', border: `1px solid ${BORDER}`,
          }}
        >
          {urls[file.file_name] ? (
            <img src={urls[file.file_name]} alt={file.original_name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
          ) : (
            <div style={{ display: 'flex', width: '100%', height: '100%', alignItems: 'center', justifyContent: 'center', color: MUTED }}>
              <FileImage size={18} />
            </div>
          )}
        </a>
      ))}
    </div>
  );
}

export function EmployeeSupportHub({ onToast }: Props) {
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [ticketTypes, setTicketTypes] = useState<TicketType[]>([]);
  const [config, setConfig] = useState<{ cooldownMinutes?: number; maxImages?: number }>({});
  const [cooldown, setCooldown] = useState<CooldownInfo | null>(null);
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [selected, setSelected] = useState<SupportTicket | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const [ticketType, setTicketType] = useState('');
  const [description, setDescription] = useState('');
  const [images, setImages] = useState<PickedImage[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');
  const [banner, setBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [now, setNow] = useState(Date.now());
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const maxImages = Math.max(1, Number(config.maxImages) || 5);
  const selectedType = useMemo(
    () => ticketTypes.find((item) => item.code === ticketType) || null,
    [ticketTypes, ticketType],
  );

  const notify = useCallback((type: 'ok' | 'err', text: string) => {
    if (onToast) onToast(type, text);
    else setBanner({ type, text });
  }, [onToast]);

  const loadList = useCallback(async (silent = false) => {
    if (!silent) setRefreshing(true);
    try {
      const [cfg, cd, list] = await Promise.all([
        apiRequest<any>('/me/support-tickets/config', { _noCache: true } as any).catch(() => null),
        apiRequest<any>('/me/support-tickets/cooldown', { _noCache: true } as any).catch(() => null),
        apiRequest<any[]>('/me/support-tickets?limit=50', { _noCache: true } as any).catch(() => []),
      ]);
      if (cfg) {
        setTicketTypes(Array.isArray(cfg.ticketTypes) ? cfg.ticketTypes : []);
        setConfig(cfg.config || {});
      }
      if (cd) setCooldown(cd);
      setTickets(Array.isArray(list) ? list : []);
      setTicketType((prev) => {
        if (prev) return prev;
        const first = Array.isArray(cfg?.ticketTypes) ? cfg.ticketTypes[0]?.code : '';
        return String(first || '');
      });
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadList().catch(() => null);
  }, [loadList]);

  // Realtime: khi Admin/AI cập nhật ticket của chính mình thì làm mới Hộp thư.
  useEffect(() => {
    const handler = () => {
      loadList(true).catch(() => null);
      setSelected((prev) => {
        if (!prev) return prev;
        apiRequest<any>(`/me/support-tickets/${encodeURIComponent(prev.ticket_id)}`, { _noCache: true } as any)
          .then((fresh) => { if (fresh) setSelected(fresh); })
          .catch(() => null);
        return prev;
      });
    };
    window.addEventListener('ubm-support-ticket-updated', handler as any);
    return () => window.removeEventListener('ubm-support-ticket-updated', handler as any);
  }, [loadList]);

  // Dự phòng: tự làm mới Hộp thư mỗi 25 giây khi tab đang mở.
  useEffect(() => {
    const timer = setInterval(() => { loadList(true).catch(() => null); }, 25_000);
    return () => clearInterval(timer);
  }, [loadList]);

  // Đếm ngược cooldown trên giao diện.
  useEffect(() => {
    if (!cooldown?.blocked) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [cooldown?.blocked]);

  const remainingSeconds = (() => {
    if (!cooldown?.blocked || !cooldown.nextAllowedAt) return 0;
    const left = Date.parse(cooldown.nextAllowedAt) - now;
    return Number.isFinite(left) ? Math.max(0, Math.ceil(left / 1000)) : cooldown.remainingSeconds || 0;
  })();

  const openTicket = async (ticket: SupportTicket) => {
    setSelected(ticket);
    setDetailLoading(true);
    try {
      const fresh = await apiRequest<any>(`/me/support-tickets/${encodeURIComponent(ticket.ticket_id)}`, { _noCache: true } as any);
      if (fresh) setSelected(fresh);
    } catch {
      /* giữ dữ liệu danh sách */
    } finally {
      setDetailLoading(false);
    }
  };

  const handlePickImages = async (files: FileList | null) => {
    if (!files || !files.length) return;
    setFormError('');
    const room = maxImages - images.length;
    if (room <= 0) {
      notify('err', `Chỉ được đính kèm tối đa ${maxImages} ảnh.`);
      return;
    }
    const picked: PickedImage[] = [];
    for (const file of Array.from(files).slice(0, room)) {
      if (!String(file.type || '').startsWith('image/')) {
        setFormError('Chỉ nhận file ảnh (JPG, PNG, WEBP…).');
        continue;
      }
      try {
        const prepared = await prepareImageForUpload(file);
        picked.push({
          id: `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
          dataUrl: prepared.dataUrl,
          name: prepared.name,
          size: prepared.size,
        });
      } catch {
        setFormError('Không đọc được ảnh, vui lòng chọn ảnh khác.');
      }
    }
    if (picked.length) setImages((prev) => [...prev, ...picked].slice(0, maxImages));
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const removeImage = (id: string) => {
    setImages((prev) => prev.filter((item) => item.id !== id));
  };

  const submit = async () => {
    setFormError('');
    if (!ticketType) {
      setFormError('Vui lòng chọn loại lỗi cần hỗ trợ.');
      return;
    }
    if (description.trim().length < 5) {
      setFormError('Vui lòng mô tả lỗi ít nhất 5 ký tự.');
      return;
    }
    setSubmitting(true);
    try {
      const result = await apiRequest<any>('/me/support-tickets', {
        method: 'POST',
        body: JSON.stringify({
          ticketType,
          description: description.trim(),
          images: images.map((item) => ({ dataUrl: item.dataUrl, name: item.name })),
        }),
        _timeoutMs: 120000,
      } as any);
      const ticket: SupportTicket | undefined = result?.ticket;
      setDescription('');
      setImages([]);
      if (result?.cooldown) setCooldown(result.cooldown);
      notify('ok', `Đã gửi ticket ${ticket?.ticket_code || ''}. UmBoMilk_AI đang phân tích và sẽ trả kết quả vào Hộp thư.`);
      await loadList(true);
      if (ticket) openTicket(ticket).catch(() => null);
    } catch (err: any) {
      const msg = String(err?.message || err);
      if (/COOLDOWN/i.test(msg)) {
        setFormError(msg);
        await loadList(true).catch(() => null);
      } else {
        setFormError(msg || 'Không gửi được ticket. Vui lòng thử lại.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const blocked = !!cooldown?.blocked && remainingSeconds > 0;
  const cooldownText = remainingSeconds > 0
    ? `${Math.floor(remainingSeconds / 60)}:${String(remainingSeconds % 60).padStart(2, '0')}`
    : '';

  // ------------------------------------------------------------ DETAIL VIEW
  if (selected) {
    return (
      <div style={{ padding: '12px 14px 24px' }}>
        <button
          onClick={() => { setSelected(null); loadList(true).catch(() => null); }}
          style={{
            display: 'inline-flex', alignItems: 'center', gap: '6px', background: 'none',
            color: MUTED, fontSize: '12px', fontWeight: 700, padding: '6px 0', cursor: 'pointer',
          }}
        >
          <ChevronLeft size={16} /> Danh sách ticket
        </button>

        <div className="card" style={{ marginTop: '6px', padding: '14px' }}>
          <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '8px' }}>
            <div>
              <div style={{ fontSize: '11px', fontWeight: 800, color: MUTED }}>MÃ TICKET</div>
              <div style={{ fontSize: '16px', fontWeight: 900, color: BRAND, letterSpacing: '0.5px' }}>{selected.ticket_code}</div>
            </div>
            <StatusChip status={selected.status} />
          </div>
          <div style={{ marginTop: '10px', fontSize: '12px', color: TEXT }}>
            <div style={{ fontWeight: 800 }}>{selected.ticket_type_label}</div>
            <div style={{ color: MUTED, marginTop: '2px' }}>Gửi lúc {formatDateTime(selected.requested_at || selected.created_at)}</div>
          </div>
          <div style={{
            marginTop: '10px', padding: '10px', borderRadius: '10px', backgroundColor: '#FFF8F4',
            fontSize: '12px', color: TEXT, whiteSpace: 'pre-wrap', lineHeight: 1.55,
          }}>
            {selected.description}
          </div>
          <TicketAttachments ticket={selected} />
          {(selected.pdf_drive_url || selected.resolved_pdf_drive_url) && (
            <div style={{ marginTop: '10px', display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              {selected.pdf_drive_url && (
                <a href={selected.pdf_drive_url} target="_blank" rel="noreferrer" style={{ fontSize: '11px', fontWeight: 700, color: BRAND }}>
                  ☁️ PDF trên Drive
                </a>
              )}
              {selected.resolved_pdf_drive_url && (
                <a href={selected.resolved_pdf_drive_url} target="_blank" rel="noreferrer" style={{ fontSize: '11px', fontWeight: 700, color: OK }}>
                  ✅ PDF đã xử lý
                </a>
              )}
            </div>
          )}
        </div>

        <div style={{ marginTop: '14px' }}>
          <SectionTitle>HỘP THƯ · {selected.inbox?.length || 0} TIN NHẮN</SectionTitle>
          {detailLoading && (
            <div style={{ fontSize: '11px', color: MUTED, marginBottom: '8px' }}>Đang tải Hộp thư…</div>
          )}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {(selected.inbox || []).map((message) => {
              const isAi = message.role === 'AI';
              const isAdmin = message.role === 'ADMIN';
              return (
                <div key={message.message_id} style={{
                  padding: '10px 12px', borderRadius: '12px',
                  backgroundColor: isAi ? BRAND_SOFT : isAdmin ? '#EFF6FF' : '#F8FAFC',
                  border: `1px solid ${isAi ? '#F8C7DA' : isAdmin ? '#BFDBFE' : BORDER}`,
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '4px' }}>
                    {isAi ? <Bot size={13} color={BRAND} /> : isAdmin ? <Inbox size={13} color="#1E40AF" /> : <Sparkles size={13} color={MUTED} />}
                    <span style={{ fontSize: '10px', fontWeight: 800, color: isAi ? BRAND : isAdmin ? '#1E40AF' : MUTED }}>
                      {message.author || (isAi ? 'UmBoMilk_AI 24/7' : isAdmin ? 'Bộ phận kỹ thuật' : 'Hệ thống')}
                    </span>
                    <span style={{ fontSize: '9px', color: MUTED, marginLeft: 'auto' }}>{formatDateTime(message.at)}</span>
                  </div>
                  <div style={{ fontSize: '12px', color: TEXT, whiteSpace: 'pre-wrap', lineHeight: 1.55 }}>{message.text}</div>
                </div>
              );
            })}
          </div>
        </div>

        {selected.status === 'RESOLVED' && (
          <div style={{
            marginTop: '14px', padding: '12px', borderRadius: '12px',
            backgroundColor: '#ECFDF5', border: '1px solid #A7F3D0', fontSize: '12px', color: '#065F46',
          }}>
            <div style={{ fontWeight: 800, display: 'flex', alignItems: 'center', gap: '6px' }}>
              <CheckCircle2 size={15} /> Ticket đã được xử lý
            </div>
            {selected.resolution && <div style={{ marginTop: '4px', whiteSpace: 'pre-wrap' }}>{selected.resolution}</div>}
            <div style={{ marginTop: '4px', fontSize: '11px', color: '#047857' }}>
              Bạn có thể tạo ticket mới ngay bây giờ.
            </div>
          </div>
        )}
      </div>
    );
  }

  // ------------------------------------------------------------ MAIN VIEW
  return (
    <div style={{ padding: '12px 14px 24px' }}>
      <div style={{
        borderRadius: '16px', padding: '16px', color: '#FFF',
        background: `linear-gradient(135deg, ${BRAND} 0%, #B4457C 100%)`,
        boxShadow: '0 10px 24px rgba(232,93,146,0.25)',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '15px', fontWeight: 900 }}>
          <Sparkles size={18} /> Hỗ Trợ Nhân Viên
        </div>
        <div style={{ fontSize: '11px', fontWeight: 700, opacity: 0.92, marginTop: '2px' }}>UmBoMilk_AI 24/7</div>
        <div style={{ fontSize: '11px', opacity: 0.9, marginTop: '8px', lineHeight: 1.5 }}>
          Báo lỗi hệ thống để AI phân tích và bộ phận kỹ thuật xử lý. Kết quả trả về Hộp thư ngay bên dưới.
        </div>
      </div>

      {banner && (
        <div style={{
          marginTop: '10px', padding: '10px 12px', borderRadius: '10px', fontSize: '12px',
          backgroundColor: banner.type === 'ok' ? '#ECFDF5' : '#FEE2E2',
          color: banner.type === 'ok' ? '#065F46' : '#991B1B',
          border: `1px solid ${banner.type === 'ok' ? '#A7F3D0' : '#FECACA'}`,
          display: 'flex', alignItems: 'flex-start', gap: '6px',
        }}>
          <AlertCircle size={14} style={{ flexShrink: 0, marginTop: '1px' }} />
          <span style={{ flex: 1 }}>{banner.text}</span>
          <button onClick={() => setBanner(null)} style={{ color: 'inherit', cursor: 'pointer' }}><X size={13} /></button>
        </div>
      )}

      {blocked ? (
        <div style={{
          marginTop: '12px', padding: '14px', borderRadius: '14px',
          backgroundColor: '#FFFBEB', border: '1px solid #FDE68A',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontWeight: 800, color: WARN, fontSize: '13px' }}>
            <Lock size={15} /> Đang tạm khóa gửi ticket mới
          </div>
          <div style={{ fontSize: '12px', color: '#92400E', marginTop: '5px', lineHeight: 1.55 }}>
            Bạn vừa gửi ticket {cooldown?.lastTicketId ? <b>{cooldown.lastTicketId}</b> : ''} và ticket chưa xử lý xong.
            Vui lòng chờ thêm <b>{cooldownText}</b> hoặc chờ kết quả xử lý để gửi ticket mới ngay.
          </div>
        </div>
      ) : (
        <div className="card" style={{ marginTop: '12px', padding: '14px' }}>
          <SectionTitle>1. CHỌN LOẠI LỖI *</SectionTitle>
          <select
            value={ticketType}
            onChange={(e) => setTicketType(e.target.value)}
            style={{ width: '100%', fontSize: '13px', padding: '10px', borderRadius: '10px' }}
          >
            {ticketTypes.map((type) => (
              <option key={type.code} value={type.code}>{type.group} · {type.label}</option>
            ))}
          </select>
          {selectedType && (
            <div style={{ fontSize: '11px', color: MUTED, marginTop: '6px', lineHeight: 1.5 }}>💡 {selectedType.hint}</div>
          )}

          <div style={{ marginTop: '14px' }}>
            <SectionTitle>2. MÔ TẢ LỖI *</SectionTitle>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={5}
              maxLength={8000}
              placeholder="Ví dụ: Em bấm điểm danh lúc 8h nhưng hệ thống báo ngoài phạm vi, trong khi em đang đứng tại cửa hàng. Nhờ anh/chị kiểm tra giúp em."
              style={{ width: '100%', fontSize: '13px', padding: '10px', borderRadius: '10px', resize: 'vertical', lineHeight: 1.55 }}
            />
            <div style={{ fontSize: '10px', color: MUTED, textAlign: 'right', marginTop: '3px' }}>{description.length}/8000</div>
          </div>

          <div style={{ marginTop: '12px' }}>
            <SectionTitle>3. ẢNH ĐÍNH KÈM (TỐI ĐA {maxImages})</SectionTitle>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple
              onChange={(e) => handlePickImages(e.target.files).catch(() => null)}
              style={{ display: 'none' }}
            />
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px' }}>
              {images.map((image) => (
                <div key={image.id} style={{ position: 'relative', aspectRatio: '1 / 1', borderRadius: '10px', overflow: 'hidden', border: `1px solid ${BORDER}` }}>
                  <img src={image.dataUrl} alt={image.name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                  <button
                    onClick={() => removeImage(image.id)}
                    style={{
                      position: 'absolute', top: '4px', right: '4px', width: '22px', height: '22px',
                      borderRadius: '50%', backgroundColor: 'rgba(0,0,0,0.6)', color: '#FFF',
                      display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer',
                    }}
                    title="Xóa ảnh"
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              ))}
              {images.length < maxImages && (
                <button
                  onClick={() => fileInputRef.current?.click()}
                  style={{
                    aspectRatio: '1 / 1', borderRadius: '10px', border: `1.5px dashed ${BRAND}`,
                    backgroundColor: BRAND_SOFT, color: BRAND, cursor: 'pointer',
                    display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '4px',
                    fontSize: '10px', fontWeight: 800,
                  }}
                >
                  <Upload size={18} />
                  Thêm ảnh
                </button>
              )}
            </div>
            <div style={{ fontSize: '10px', color: MUTED, marginTop: '6px', display: 'flex', alignItems: 'center', gap: '4px' }}>
              <Paperclip size={11} /> Ảnh không giới hạn dung lượng, hệ thống tự nén khi xử lý. Nên chụp rõ màn hình lỗi.
            </div>
          </div>

          {formError && (
            <div style={{
              marginTop: '10px', padding: '9px 10px', borderRadius: '9px', fontSize: '11.5px',
              backgroundColor: '#FEF2F2', color: '#991B1B', border: '1px solid #FECACA',
              display: 'flex', alignItems: 'flex-start', gap: '6px',
            }}>
              <AlertCircle size={13} style={{ flexShrink: 0, marginTop: '1px' }} />
              <span>{formError}</span>
            </div>
          )}

          <button
            onClick={() => submit().catch(() => null)}
            disabled={submitting}
            className="btn-primary"
            style={{
              width: '100%', marginTop: '14px', padding: '12px', fontSize: '13px', fontWeight: 800,
              display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '7px',
              opacity: submitting ? 0.7 : 1,
            }}
          >
            {submitting ? <Loader2 size={16} className="spin" /> : <Send size={16} />}
            {submitting ? 'Đang gửi ticket…' : 'Gửi yêu cầu hỗ trợ'}
          </button>
          <div style={{ fontSize: '10px', color: MUTED, textAlign: 'center', marginTop: '7px', lineHeight: 1.5 }}>
            Mỗi ticket có mã riêng, PDF được đồng bộ Google Drive và thông báo realtime cho bộ phận kỹ thuật.
          </div>
        </div>
      )}

      <div style={{ marginTop: '18px', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px', fontWeight: 900, color: TEXT }}>
          <Ticket size={16} color={BRAND} /> Hộp thư hỗ trợ
        </div>
        <button
          onClick={() => loadList().catch(() => null)}
          disabled={refreshing}
          style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '11px', fontWeight: 700, color: MUTED, cursor: 'pointer' }}
        >
          <RefreshCw size={13} className={refreshing ? 'spin' : ''} /> Làm mới
        </button>
      </div>

      {loading ? (
        <div style={{ padding: '20px 0', textAlign: 'center', fontSize: '12px', color: MUTED }}>
          <Loader2 size={18} className="spin" style={{ marginBottom: '6px' }} />
          <div>Đang tải Hộp thư…</div>
        </div>
      ) : tickets.length === 0 ? (
        <div style={{
          marginTop: '10px', padding: '22px 16px', textAlign: 'center',
          borderRadius: '14px', border: `1.5px dashed ${BORDER}`, backgroundColor: '#FFF',
        }}>
          <Inbox size={26} color={BRAND} style={{ marginBottom: '6px' }} />
          <div style={{ fontSize: '12.5px', fontWeight: 800, color: TEXT }}>Chưa có ticket nào</div>
          <div style={{ fontSize: '11px', color: MUTED, marginTop: '3px' }}>Khi bạn gửi yêu cầu hỗ trợ, kết quả AI sẽ xuất hiện tại đây.</div>
        </div>
      ) : (
        <div style={{ marginTop: '10px', display: 'flex', flexDirection: 'column', gap: '9px' }}>
          {tickets.map((ticket) => (
            <button
              key={ticket.ticket_id}
              onClick={() => openTicket(ticket).catch(() => null)}
              style={{
                textAlign: 'left', padding: '12px', borderRadius: '13px', backgroundColor: '#FFF',
                border: `1px solid ${BORDER}`, boxShadow: '0 2px 8px rgba(39,49,66,0.04)', cursor: 'pointer',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                <span style={{ fontSize: '12px', fontWeight: 900, color: BRAND }}>{ticket.ticket_code}</span>
                <StatusChip status={ticket.status} />
              </div>
              <div style={{ fontSize: '12px', fontWeight: 700, color: TEXT, marginTop: '5px' }}>{ticket.ticket_type_label}</div>
              <div style={{ fontSize: '11px', color: MUTED, marginTop: '3px', display: 'flex', alignItems: 'center', gap: '4px' }}>
                <Clock size={11} /> {formatDateTime(ticket.requested_at || ticket.created_at)}
                <span style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                  <Inbox size={11} /> {ticket.inbox?.length || 0}
                </span>
              </div>
              <div style={{
                fontSize: '11px', color: MUTED, marginTop: '6px', overflow: 'hidden',
                display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical',
              }}>
                {ticket.description}
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export default EmployeeSupportHub;
