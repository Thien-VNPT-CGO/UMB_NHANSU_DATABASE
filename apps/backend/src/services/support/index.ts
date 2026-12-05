export { createSupportBotService, SupportBotService } from './support-bot.service.js';
export { recordSupportError, getRecentSupportErrors, redactSecrets } from './error-buffer.js';
export { collectSupportDiagnostics } from './diagnostics.service.js';
export { listSupportAudit, recordSupportAudit } from './support.store.js';
export type { SupportAuditEntry, SupportTicket, SupportTicketStatus } from './support.store.js';
