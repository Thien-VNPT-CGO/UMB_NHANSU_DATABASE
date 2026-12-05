import fs from 'fs';
import path from 'path';
import PDFDocument from 'pdfkit';
import type { EmployeeTicket } from './employee-ticket.store.js';

/**
 * Tạo PDF "PHIẾU HỖ TRỢ NHÂN VIÊN" cho ticket gửi từ cổng nhân viên.
 *
 * - Thiết kế A4 theo nhận diện Ụm Bò Milk (logo + tên công ty + dải màu).
 * - Có đầy đủ mã ticket, người tạo, chi nhánh, loại lỗi, nội dung, ảnh đính kèm
 *   (tối đa 5 ảnh) và kết quả xử lý nếu ticket đã xong.
 * - Font Be Vietnam Pro nhúng trực tiếp để hiển thị đúng tiếng Việt.
 */

const BRAND = '#E85D92';
const BRAND_DARK = '#B4457C';
const TEXT = '#273142';
const MUTED = '#7C6F6A';
const LINE = '#EBE0DC';
const SOFT = '#FFF8F4';
const SOFT_BRAND = '#FDF2F7';
const OK = '#0F9D6B';
const OK_SOFT = '#ECFDF5';
const WARN = '#B45309';
const WARN_SOFT = '#FFFBEB';
/** Ảnh lớn hơn ngưỡng này không nhúng vào PDF để tránh file quá nặng/Drive timeout. */
const MAX_EMBED_IMAGE_BYTES = 8 * 1024 * 1024;

function findFontDir(): string {
  const candidates = [
    path.resolve(__dirname, '..', '..', 'assets', 'fonts'),
    path.resolve(__dirname, '..', '..', '..', 'assets', 'fonts'),
    path.join(process.cwd(), 'apps', 'backend', 'assets', 'fonts'),
    path.join(process.cwd(), 'assets', 'fonts'),
    '/app/apps/backend/assets/fonts',
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'BeVietnamPro-Regular.ttf'))) return candidate;
  }
  return candidates[0];
}

const FONT_DIR = findFontDir();
const ASSETS_DIR = path.resolve(__dirname, '..', '..', 'assets');

/** Logo có thể nằm cạnh thư mục fonts hoặc trong assets/ của repo/Docker. */
function findLogoPath(): string {
  const candidates = [
    path.resolve(FONT_DIR, '..', 'logo.jpg'),
    path.join(ASSETS_DIR, 'logo.jpg'),
    path.join(process.cwd(), 'apps', 'backend', 'assets', 'logo.jpg'),
    path.join(process.cwd(), 'assets', 'logo.jpg'),
    '/app/apps/backend/assets/logo.jpg',
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return candidates[0];
}

const LOGO_PATH = findLogoPath();

function formatDateTime(value?: string): string {
  const time = Date.parse(String(value || ''));
  if (!Number.isFinite(time)) return '—';
  return new Date(time).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour12: false });
}

function formatDate(value?: string): string {
  const time = Date.parse(String(value || ''));
  if (!Number.isFinite(time)) return '—';
  return new Date(time).toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });
}

function statusMeta(ticket: EmployeeTicket): { label: string; bg: string; fg: string } {
  switch (ticket.status) {
    case 'RESOLVED': return { label: 'ĐÃ XỬ LÝ', bg: OK_SOFT, fg: OK };
    case 'REJECTED': return { label: 'TỪ CHỐI', bg: '#FEE2E2', fg: '#991B1B' };
    case 'PROCESSING': return { label: 'ĐANG XỬ LÝ', bg: '#DBEAFE', fg: '#1E40AF' };
    default: return { label: 'CHỜ XỬ LÝ', bg: WARN_SOFT, fg: WARN };
  }
}

function safeFileName(value: unknown): string {
  return String(value ?? '').replace(/[\\/:*?"<>|]/g, '-').trim();
}

export interface EmployeeTicketPdfOptions {
  /** Thư mục lưu ảnh đính kèm của ticket. */
  attachmentDir: string;
  /** true khi xuất bản PDF cho thư mục "Ticker Đã Xử Lý". */
  resolvedCopy?: boolean;
}

export async function buildEmployeeTicketPdf(
  ticket: EmployeeTicket,
  options: EmployeeTicketPdfOptions,
): Promise<Buffer> {
  const fontMissing = !fs.existsSync(path.join(FONT_DIR, 'BeVietnamPro-Regular.ttf'));
  if (fontMissing) throw new Error(`PDF_FONT_MISSING: không tìm thấy font tại ${FONT_DIR}`);

  const doc = new PDFDocument({
    size: 'A4',
    bufferPages: true,
    margins: { top: 34, bottom: 46, left: 36, right: 36 },
    info: {
      Title: `Phiếu hỗ trợ ${ticket.ticket_code} - ${ticket.employee_name}`,
      Author: 'UmBoMilk_AI 24/7 - Ụm Bò Milk',
      Subject: `Ticket ${ticket.ticket_code}`,
      Creator: 'UBM HR System',
    },
  });

  doc.registerFont('Regular', path.join(FONT_DIR, 'BeVietnamPro-Regular.ttf'));
  doc.registerFont('Medium', path.join(FONT_DIR, 'BeVietnamPro-Medium.ttf'));
  doc.registerFont('SemiBold', path.join(FONT_DIR, 'BeVietnamPro-SemiBold.ttf'));
  doc.registerFont('Bold', path.join(FONT_DIR, 'BeVietnamPro-Bold.ttf'));

  const chunks: Buffer[] = [];
  doc.on('data', (chunk) => chunks.push(chunk as Buffer));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const PW = doc.page.width;
  const PH = doc.page.height;
  const ML = 36;
  const MR = 36;
  const CW = PW - ML - MR;
  const BOTTOM = PH - 58;
  const status = statusMeta(ticket);

  const ensureSpace = (needed: number) => {
    if (doc.y + needed > BOTTOM) doc.addPage();
  };

  // ------------------------------------------------------------ HEADER
  const headerY = 34;
  const headerH = 96;
  doc.save();
  doc.roundedRect(ML, headerY, CW, headerH, 12).fillAndStroke(SOFT_BRAND, '#F6D5E0');
  doc.roundedRect(ML, headerY, 6, headerH, 3).fill(BRAND);
  if (fs.existsSync(LOGO_PATH)) {
    try { doc.image(LOGO_PATH, ML + 16, headerY + 16, { fit: [64, 64] }); } catch { /* logo lỗi */ }
  }
  const brandX = ML + 92;
  doc.fillColor(BRAND).font('Bold').fontSize(18).text('ỤM BÒ MILK', brandX, headerY + 16, { characterSpacing: 2.2 });
  doc.fillColor(MUTED).font('Medium').fontSize(6.6)
    .text('CÔNG TY TNHH UNIQUE&NICHE GROUP', brandX, headerY + 38, { characterSpacing: 1 });
  doc.fillColor('#A08790').font('Regular').fontSize(6.6)
    .text('HỆ THỐNG QUẢN LÝ NHÂN SỰ • HỖ TRỢ NHÂN VIÊN 24/7', brandX, headerY + 50, { width: 260 });
  doc.fillColor('#A08790').font('Regular').fontSize(6.2)
    .text('Trụ sở: Số 10 Đường Thai Mai, P. Phú Nhuận, TP. Hồ Chí Minh', brandX, headerY + 62, { width: 280 });

  doc.fillColor(TEXT).font('Bold').fontSize(18)
    .text('PHIẾU HỖ TRỢ', PW - MR - 190, headerY + 14, { width: 180, align: 'right', characterSpacing: 0.8 });
  doc.fillColor(BRAND).font('SemiBold').fontSize(7.2)
    .text('NHÂN VIÊN • UmBoMilk_AI 24/7', PW - MR - 220, headerY + 38, { width: 210, align: 'right' });
  doc.font('SemiBold').fontSize(6.2);
  const pillW = Math.min(126, doc.widthOfString(status.label) + 18);
  const pillH = 16;
  doc.roundedRect(PW - MR - 12 - pillW, headerY + 55, pillW, pillH, pillH / 2).fill(status.bg);
  doc.fillColor(status.fg).text(status.label, PW - MR - 12 - pillW, headerY + 59.5, { width: pillW, align: 'center' });
  doc.restore();

  // ------------------------------------------------------------ MÃ TICKET + NGÀY
  let y = headerY + headerH + 10;
  doc.fillColor(TEXT).font('SemiBold').fontSize(9.5).text(`Mã ticket: ${ticket.ticket_code}`, ML, y);
  doc.fillColor(MUTED).font('Regular').fontSize(7.5)
    .text(`Ngày yêu cầu: ${formatDateTime(ticket.requested_at || ticket.created_at)}`, PW - MR - 220, y, { width: 220, align: 'right' });
  y += 16;
  doc.fillColor(MUTED).font('Regular').fontSize(7)
    .text(`Chi nhánh: ${ticket.branch_name || ticket.branch_id || '—'}`, ML, y);
  doc.fillColor(MUTED).font('Regular').fontSize(7)
    .text(`Xuất lúc: ${formatDateTime(new Date().toISOString())}`, PW - MR - 220, y, { width: 220, align: 'right' });
  y += 16;

  // ------------------------------------------------------------ THÔNG TIN NGƯỜI TẠO
  const drawSectionTitle = (title: string) => {
    ensureSpace(28);
    y = doc.y;
    doc.roundedRect(ML, y, CW, 22, 6).fill(SOFT);
    doc.fillColor(BRAND_DARK).font('Bold').fontSize(8.4).text(title, ML + 10, y + 6, { characterSpacing: 0.4 });
    y += 28;
    doc.y = y;
  };

  const drawFieldGrid = (fields: Array<{ label: string; value: string }>) => {
    const colW = (CW - 12) / 2;
    let rowY = doc.y;
    for (let i = 0; i < fields.length; i += 2) {
      ensureSpace(40);
      rowY = doc.y;
      const row = fields.slice(i, i + 2);
      row.forEach((field, index) => {
        const x = ML + index * (colW + 12);
        doc.fillColor(MUTED).font('Regular').fontSize(6.6).text(field.label.toUpperCase(), x, rowY, { width: colW });
        doc.fillColor(TEXT).font('SemiBold').fontSize(9).text(field.value || '—', x, rowY + 10, { width: colW });
      });
      doc.font('SemiBold').fontSize(9);
      const rowHeight = Math.max(
        ...row.map((field) => doc.heightOfString(field.value || '—', { width: colW })),
        12,
      );
      doc.y = rowY + 14 + rowHeight + 6;
    }
  };

  drawSectionTitle('THÔNG TIN NGƯỜI TẠO TICKET');
  drawFieldGrid([
    { label: 'Họ tên người tạo', value: ticket.employee_name },
    { label: 'Mã nhân viên', value: ticket.employee_code },
    { label: 'Chi nhánh', value: ticket.branch_name || ticket.branch_id },
    { label: 'Loại ticket', value: ticket.ticket_type_label || ticket.ticket_type },
  ]);

  // ------------------------------------------------------------ NỘI DUNG
  drawSectionTitle('NỘI DUNG YÊU CẦU XỬ LÝ');
  const description = String(ticket.description || '—');
  doc.font('Regular').fontSize(10);
  const descHeight = doc.heightOfString(description, { width: CW - 24, lineGap: 2 });
  ensureSpace(descHeight + 28);
  let descY = doc.y;
  doc.roundedRect(ML, descY, CW, descHeight + 20, 8).fillAndStroke('#FFFFFF', LINE);
  doc.fillColor(TEXT).font('Regular').fontSize(10).text(description, ML + 12, descY + 10, { width: CW - 24, lineGap: 2 });
  doc.y = descY + descHeight + 30;

  // ------------------------------------------------------------ ẢNH ĐÍNH KÈM
  const attachments = Array.isArray(ticket.attachments) ? ticket.attachments.slice(0, 5) : [];
  if (attachments.length) {
    drawSectionTitle(`HÌNH ẢNH ĐÍNH KÈM (${attachments.length}/5)`);
    for (let i = 0; i < attachments.length; i++) {
      const file = attachments[i];
      const fullPath = path.join(options.attachmentDir, file.file_name);
      let image: any = null;
      try {
        if (fs.existsSync(fullPath)) {
          // Ảnh quá lớn làm PDF/Drive webhook quá tải; bỏ nhúng nhưng vẫn ghi chú.
          const stat = fs.statSync(fullPath);
          if (stat.size <= MAX_EMBED_IMAGE_BYTES) {
            image = (doc as any).openImage(fs.readFileSync(fullPath));
          }
        }
      } catch { image = null; }
      if (!image) {
        ensureSpace(24);
        const tooLarge = (() => {
          try { return fs.existsSync(fullPath) && fs.statSync(fullPath).size > MAX_EMBED_IMAGE_BYTES; } catch { return false; }
        })();
        doc.fillColor(MUTED).font('Regular').fontSize(8)
          .text(
            `Ảnh ${i + 1}: ${file.original_name || file.file_name} (${tooLarge ? 'ảnh quá lớn, xem trong Hộp thư' : 'không đọc được định dạng'})`,
            ML + 4,
            doc.y,
          );
        doc.moveDown(0.6);
        continue;
      }
      const ratio = Number(image.width) > 0 && Number(image.height) > 0
        ? Number(image.width) / Number(image.height)
        : 1.6;
      const maxW = CW - 8;
      const maxH = 300;
      let drawW = maxW;
      let drawH = drawW / ratio;
      if (drawH > maxH) {
        drawH = maxH;
        drawW = drawH * ratio;
      }
      ensureSpace(drawH + 28);
      const imgY = doc.y;
      doc.roundedRect(ML, imgY - 4, CW, drawH + 22, 8).fillAndStroke('#FFFFFF', LINE);
      doc.fillColor(MUTED).font('Medium').fontSize(6.8)
        .text(`Ảnh ${i + 1} • ${safeFileName(file.original_name || file.file_name)}`, ML + 8, imgY + 2, { width: CW - 16 });
      const imgX = ML + (CW - drawW) / 2;
      try {
        doc.image(image, imgX, imgY + 14, { width: drawW, height: drawH });
      } catch {
        doc.fillColor(MUTED).font('Regular').fontSize(8).text('(Không chèn được ảnh)', ML + 8, imgY + 16);
      }
      doc.y = imgY + drawH + 26;
    }
  }

  // ------------------------------------------------------------ KẾT QUẢ XỬ LÝ
  if (options.resolvedCopy || ticket.status === 'RESOLVED' || ticket.resolution) {
    drawSectionTitle('KẾT QUẢ XỬ LÝ');
    const resultText = String(ticket.resolution || 'Ticket đã được chuyển sang trạng thái đã xử lý.').trim();
    doc.font('Regular').fontSize(10);
    const resultHeight = doc.heightOfString(resultText, { width: CW - 24, lineGap: 2 });
    ensureSpace(resultHeight + 54);
    const resultY = doc.y;
    doc.roundedRect(ML, resultY, CW, resultHeight + 22, 8).fillAndStroke(OK_SOFT, '#A7F3D0');
    doc.fillColor(TEXT).font('Regular').fontSize(10).text(resultText, ML + 12, resultY + 11, { width: CW - 24, lineGap: 2 });
    doc.y = resultY + resultHeight + 34;
    doc.fillColor(MUTED).font('Regular').fontSize(7.5)
      .text(`Người xử lý: ${ticket.resolved_by || 'UmBoMilk_AI 24/7'} • ${formatDateTime(ticket.resolved_at)}`, ML, doc.y);
    doc.moveDown(0.8);
  }

  // ------------------------------------------------------------ FOOTER mọi trang
  const range = doc.bufferedPageRange();
  for (let pageIndex = 0; pageIndex < range.count; pageIndex++) {
    doc.switchToPage(range.start + pageIndex);
    const footerY = PH - 40;
    doc.save();
    doc.moveTo(ML, footerY - 8).lineTo(PW - MR, footerY - 8).strokeColor(LINE).lineWidth(0.7).stroke();
    doc.fillColor(MUTED).font('Regular').fontSize(6.4)
      .text('ỤM BÒ MILK • Hệ thống quản lý nhân sự • Hỗ trợ nhân viên UmBoMilk_AI 24/7', ML, footerY, { width: CW - 70 });
    doc.fillColor(MUTED).font('Regular').fontSize(6.4)
      .text(`Trang ${pageIndex + 1}/${range.count} • ${ticket.ticket_code}`, PW - MR - 110, footerY, { width: 110, align: 'right' });
    doc.restore();
  }

  doc.end();
  return done;
}
