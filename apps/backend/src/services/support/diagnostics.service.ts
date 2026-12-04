import { BACKEND_COMMIT } from '../../app-version.js';
import { collectSystemAlerts } from '../system-alert.service.js';
import { getRecentSupportErrors, redactSecrets } from './error-buffer.js';

/**
 * Thu thập ảnh chụp nhanh tình trạng hệ thống để đưa vào ngữ cảnh AI.
 * CHỈ lấy thông tin vận hành, không lấy dữ liệu nhân viên/lương/CCCD.
 */
export function collectSupportDiagnostics(adapter: any): Record<string, unknown> {
  let status: any = {};
  let readiness: any = {};
  let alerts: any[] = [];
  try {
    status = adapter?.getStatus?.() || {};
  } catch { /* ignore */ }
  try {
    readiness = adapter?.getReadiness?.() || {};
  } catch { /* ignore */ }
  try {
    alerts = collectSystemAlerts(adapter).map(alert => ({
      code: alert.code,
      severity: alert.severity,
      title: redactSecrets(alert.title),
      message: redactSecrets(alert.message).slice(0, 500),
    }));
  } catch { /* ignore */ }

  const syncStatus = (() => {
    try {
      return status?.syncService || adapter?.syncService?.getStatus?.() || {};
    } catch {
      return {};
    }
  })();

  const mem = process.memoryUsage();

  return {
    generated_at: new Date().toISOString(),
    app: {
      name: 'UBM HR',
      commit: BACKEND_COMMIT,
      env: String(process.env.NODE_ENV || 'development'),
      node: process.version,
      uptime_seconds: Math.round(process.uptime()),
      host: String(process.env.HOSTNAME || process.env.COMPUTERNAME || 'ubm-server'),
    },
    data_source: {
      mode: String(status?.mode || 'UNKNOWN'),
      ready: readiness?.ready !== false,
      reason: readiness?.reason ? redactSecrets(readiness.reason) : null,
      last_pulled_at: syncStatus?.lastPulledAt || null,
    },
    runtime: {
      rss_mb: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
      heap_used_mb: Math.round((mem.heapUsed / 1024 / 1024) * 10) / 10,
      pending_writes: (() => {
        try {
          const queue = status?.pendingWrites;
          return Number.isFinite(Number(queue)) ? Number(queue) : undefined;
        } catch {
          return undefined;
        }
      })(),
    },
    alerts,
    recent_errors: getRecentSupportErrors(15),
  };
}
