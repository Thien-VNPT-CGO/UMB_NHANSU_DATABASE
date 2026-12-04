/**
 * Telegram Bot API client tối giản (không phụ thuộc SDK).
 *
 * Bot dùng chung token với cảnh báo vận hành nếu muốn:
 *   TELEGRAM_BOT_TOKEN=123456:ABC...
 * Có thể đặt SUPPORT_TELEGRAM_BOT_TOKEN để tách bot hỗ trợ khỏi bot cảnh báo.
 */

export interface TelegramSendResult {
  ok: boolean;
  result?: any;
  description?: string;
}

export interface InlineKeyboardButton {
  text: string;
  callback_data?: string;
  url?: string;
}

export interface InlineKeyboardMarkup {
  inline_keyboard: InlineKeyboardButton[][];
}

export function getTelegramBotToken(): string {
  return String(process.env.SUPPORT_TELEGRAM_BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN || '').trim();
}

export function isTelegramConfigured(): boolean {
  return !!getTelegramBotToken();
}

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Chia tin nhắn dài thành nhiều phần dưới giới hạn 4096 ký tự của Telegram. */
export function splitTelegramText(text: string, max = 3900): string[] {
  const raw = String(text ?? '');
  if (raw.length <= max) return [raw];
  const parts: string[] = [];
  let rest = raw;
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n', max);
    if (cut < Math.floor(max * 0.6)) cut = rest.lastIndexOf(' ', max);
    if (cut < Math.floor(max * 0.6)) cut = max;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

async function callTelegram(method: string, payload: Record<string, unknown> = {}): Promise<TelegramSendResult> {
  const token = getTelegramBotToken();
  if (!token) {
    return { ok: false, description: 'TELEGRAM_BOT_TOKEN chưa được cấu hình' };
  }
  const url = `https://api.telegram.org/bot${token}/${method}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25_000);
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const data: any = await response.json().catch(() => ({}));
    if (!response.ok || data?.ok === false) {
      return {
        ok: false,
        description: String(data?.description || `HTTP ${response.status}`),
      };
    }
    return { ok: true, result: data?.result };
  } catch (err: any) {
    return { ok: false, description: String(err?.message || err) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Gửi multipart/form-data (dùng cho sendPhoto với file nhị phân tải từ đĩa/Drive).
 * Không set Content-Type thủ công để fetch tự thêm boundary đúng chuẩn.
 */
async function callTelegramMultipart(method: string, form: FormData): Promise<TelegramSendResult> {
  const token = getTelegramBotToken();
  if (!token) {
    return { ok: false, description: 'TELEGRAM_BOT_TOKEN chưa được cấu hình' };
  }
  const url = `https://api.telegram.org/bot${token}/${method}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const response = await fetch(url, {
      method: 'POST',
      body: form,
      signal: controller.signal,
    });
    const data: any = await response.json().catch(() => ({}));
    if (!response.ok || data?.ok === false) {
      return {
        ok: false,
        description: String(data?.description || `HTTP ${response.status}`),
      };
    }
    return { ok: true, result: data?.result };
  } catch (err: any) {
    return { ok: false, description: String(err?.message || err) };
  } finally {
    clearTimeout(timer);
  }
}

export async function getMe(): Promise<TelegramSendResult> {
  return callTelegram('getMe', {});
}

export async function sendMessage(
  chatId: string | number,
  text: string,
  options: { replyMarkup?: InlineKeyboardMarkup; parseMode?: 'HTML' | 'Markdown' | ''; disablePreview?: boolean } = {},
): Promise<TelegramSendResult> {
  const chunks = splitTelegramText(text);
  let last: TelegramSendResult = { ok: true };
  for (const chunk of chunks) {
    last = await callTelegram('sendMessage', {
      chat_id: chatId,
      text: chunk,
      ...(options.parseMode === '' ? {} : { parse_mode: options.parseMode || 'HTML' }),
      ...(options.disablePreview === false ? {} : { disable_web_page_preview: true }),
      ...(options.replyMarkup ? { reply_markup: options.replyMarkup } : {}),
    });
    if (!last.ok) {
      console.warn('[support-telegram] sendMessage failed:', last.description);
    } else if (last.result?.message_id) {
      console.log(`[support-telegram] sent chat=${chatId} message_id=${last.result.message_id}`);
    }
  }
  return last;
}

export async function sendPhoto(
  chatId: string | number,
  fileId: string,
  caption = '',
): Promise<TelegramSendResult> {
  const result = await callTelegram('sendPhoto', {
    chat_id: chatId,
    photo: fileId,
    ...(caption ? { caption: splitTelegramText(caption, 1000)[0], parse_mode: 'HTML' } : {}),
  });
  if (!result.ok) console.warn('[support-telegram] sendPhoto failed:', result.description);
  return result;
}

/**
 * Gửi ảnh từ buffer (ảnh bằng chứng đọc từ đĩa hoặc Drive).
 * Dùng multipart vì Telegram không nhận file nhị phân qua JSON.
 */
export async function sendPhotoBuffer(
  chatId: string | number,
  photo: Buffer,
  filename = 'photo.jpg',
  caption = '',
  mimeType = 'image/jpeg',
): Promise<TelegramSendResult> {
  if (!photo?.length) {
    return { ok: false, description: 'Ảnh rỗng' };
  }
  const form = new FormData();
  form.append('chat_id', String(chatId));
  form.append('photo', new Blob([new Uint8Array(photo)], { type: mimeType || 'image/jpeg' }), filename);
  if (caption) {
    form.append('caption', splitTelegramText(caption, 1000)[0]);
    form.append('parse_mode', 'HTML');
  }
  const result = await callTelegramMultipart('sendPhoto', form);
  if (!result.ok) console.warn('[support-telegram] sendPhotoBuffer failed:', result.description);
  return result;
}

export async function editMessageText(
  chatId: string | number,
  messageId: number,
  text: string,
  replyMarkup?: InlineKeyboardMarkup,
): Promise<TelegramSendResult> {
  return callTelegram('editMessageText', {
    chat_id: chatId,
    message_id: messageId,
    text: splitTelegramText(text)[0],
    parse_mode: 'HTML',
    disable_web_page_preview: true,
    ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
  });
}

export async function answerCallbackQuery(callbackQueryId: string, text = ''): Promise<TelegramSendResult> {
  return callTelegram('answerCallbackQuery', {
    callback_query_id: callbackQueryId,
    ...(text ? { text: text.slice(0, 180), show_alert: false } : {}),
  });
}

export async function sendChatAction(chatId: string | number, action = 'typing'): Promise<TelegramSendResult> {
  return callTelegram('sendChatAction', { chat_id: chatId, action });
}

export async function getFile(fileId: string): Promise<{ filePath: string; fileSize?: number } | null> {
  const result = await callTelegram('getFile', { file_id: fileId });
  if (!result.ok || !result.result?.file_path) return null;
  return { filePath: String(result.result.file_path), fileSize: Number(result.result.file_size) || undefined };
}

export async function downloadTelegramFile(filePath: string): Promise<Buffer | null> {
  const token = getTelegramBotToken();
  if (!token || !filePath) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const response = await fetch(`https://api.telegram.org/file/bot${token}/${filePath}`, { signal: controller.signal });
    if (!response.ok) return null;
    const arrayBuffer = await response.arrayBuffer();
    return Buffer.from(arrayBuffer);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function setWebhook(url: string, secretToken?: string): Promise<TelegramSendResult> {
  return callTelegram('setWebhook', {
    url,
    ...(secretToken ? { secret_token: secretToken } : {}),
    allowed_updates: ['message', 'callback_query'],
    drop_pending_updates: false,
  });
}

export async function deleteWebhook(): Promise<TelegramSendResult> {
  return callTelegram('deleteWebhook', { drop_pending_updates: false });
}

export interface BotCommand {
  command: string;
  description: string;
}

/** Đăng ký menu lệnh hiển thị trong Telegram. */
export async function setMyCommands(commands: BotCommand[]): Promise<TelegramSendResult> {
  return callTelegram('setMyCommands', { commands });
}

/** Mô tả đầy đủ khi mở profile bot. */
export async function setMyDescription(description: string): Promise<TelegramSendResult> {
  return callTelegram('setMyDescription', { description: String(description || '').slice(0, 512) });
}

/** Mô tả ngắn trong danh sách chat. */
export async function setMyShortDescription(description: string): Promise<TelegramSendResult> {
  return callTelegram('setMyShortDescription', { short_description: String(description || '').slice(0, 120) });
}

/**
 * Xóa tin nhắn khỏi khung chat (dùng để xóa mã PIN sau khi xác minh).
 * Bot xóa được tin nhắn của người dùng trong chat riêng; trong nhóm cần
 * quyền can_delete_messages. Lỗi được nuốt để không chặn luồng chính.
 */
export async function deleteMessage(
  chatId: string | number,
  messageId: number,
): Promise<TelegramSendResult> {
  return callTelegram('deleteMessage', {
    chat_id: chatId,
    message_id: messageId,
  });
}

/** Bỏ inline keyboard sau khi Admin đã bấm (tránh bấm lặp). */
export async function editMessageReplyMarkup(
  chatId: string | number,
  messageId: number,
  replyMarkup?: InlineKeyboardMarkup,
): Promise<TelegramSendResult> {
  return callTelegram('editMessageReplyMarkup', {
    chat_id: chatId,
    message_id: messageId,
    ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
  });
}
