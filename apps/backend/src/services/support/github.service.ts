import type { SupportTicket } from './support.store.js';
import { maskPhone } from './identity.service.js';

/**
 * Tạo nhánh + Pull Request trên GitHub sau khi Admin duyệt.
 *
 * An toàn: AI KHÔNG tự sửa code production. PR chỉ chứa báo cáo sự cố +
 * hướng sửa do AI đề xuất; Admin review, bổ sung code nếu cần rồi merge vào
 * nhánh `vps` — autodeploy trên VPS sẽ chạy sau khi merge.
 *
 * Cấu hình:
 *   GITHUB_TOKEN=ghp_...
 *   GITHUB_REPO=owner/repo
 *   GITHUB_BASE_BRANCH=vps
 *   SUPPORT_GITHUB_AUTO_PR=1   (đặt 0 để tắt)
 */

function readEnv(...names: string[]): string {
  for (const name of names) {
    const value = String(process.env[name] || '').trim();
    if (value) return value;
  }
  return '';
}

export function getGithubToken(): string {
  return readEnv('SUPPORT_GITHUB_TOKEN', 'GITHUB_TOKEN');
}

export function getGithubRepo(): string {
  return readEnv('SUPPORT_GITHUB_REPO', 'GITHUB_REPO');
}

export function getGithubBaseBranch(): string {
  return readEnv('SUPPORT_GITHUB_BASE_BRANCH', 'GITHUB_BASE_BRANCH') || 'vps';
}

export function isGithubAutoPrEnabled(): boolean {
  const flag = String(process.env.SUPPORT_GITHUB_AUTO_PR ?? '1').trim().toLowerCase();
  if (flag === '0' || flag === 'false' || flag === 'no') return false;
  return !!getGithubToken() && /^[^/]+\/[^/]+$/.test(getGithubRepo());
}

export function isGithubConfigured(): boolean {
  return !!getGithubToken() && /^[^/]+\/[^/]+$/.test(getGithubRepo());
}

function apiBase(): string {
  return (readEnv('GITHUB_API_URL') || 'https://api.github.com').replace(/\/+$/, '');
}

async function githubRequest(path: string, method = 'GET', body?: unknown): Promise<{ status: number; data: any }> {
  const token = getGithubToken();
  if (!token) throw new Error('GITHUB_TOKEN chưa cấu hình');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const response = await fetch(`${apiBase()}${path}`, {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'UBM-HR-Support-Bot',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: controller.signal,
    });
    const data: any = await response.json().catch(() => ({}));
    return { status: response.status, data };
  } finally {
    clearTimeout(timer);
  }
}

function branchRef(branch: string): string {
  return branch.split('/').map(encodeURIComponent).join('/');
}

function buildReportMarkdown(ticket: SupportTicket): string {
  const ai = ticket.ai || {};
  const fixPlan = Array.isArray(ai.fix_plan) && ai.fix_plan.length
    ? ai.fix_plan.map((step, index) => `${index + 1}. ${step}`).join('\n')
    : '_AI chưa đề xuất được bước sửa cụ thể._';
  const verifySteps = Array.isArray(ai.verification_steps) && ai.verification_steps.length
    ? ai.verification_steps.map((step, index) => `${index + 1}. ${step}`).join('\n')
    : '_Chưa có._';
  const messages = (ticket.messages || [])
    .slice(-20)
    .map(message => `- **${message.role}**: ${String(message.text || '').slice(0, 1200)}`)
    .join('\n');

  return [
    `# Sự cố ${ticket.ticket_id}`,
    '',
    `- **Trạng thái:** ${ticket.status}`,
    `- **Người báo:** ${ticket.requester_name} (${ticket.requester_kind === 'EMPLOYEE' ? 'Nhân viên' : 'Nội bộ'}: ${ticket.requester_role || 'N/A'})`,
    `- **Mã NV:** ${ticket.employee_code || 'N/A'}`,
    `- **SĐT:** ${ticket.requester_phone ? maskPhone(ticket.requester_phone) : 'N/A'}`,
    `- **Telegram chat:** ${ticket.telegram_chat_id}`,
    `- **Thời điểm:** ${ticket.created_at}`,
    '',
    '## Mô tả ban đầu',
    '',
    String(ticket.description || '_Không có mô tả_').slice(0, 4000),
    '',
    '## AI chẩn đoán',
    '',
    `- **Khu vực:** ${ai.suspected_area || 'UNKNOWN'}`,
    `- **Mức độ:** ${ai.severity || 'MEDIUM'}`,
    `- **Tóm tắt:** ${ai.summary || 'N/A'}`,
    `- **Nguyên nhân khả nghi:** ${ai.root_cause_hypothesis || 'N/A'}`,
    '',
    '### Hướng sửa đề xuất (cần Admin review)',
    '',
    fixPlan,
    '',
    '### Cách kiểm tra sau khi sửa',
    '',
    verifySteps,
    '',
    '## Hội thoại gần đây',
    '',
    messages || '_Không có._',
    '',
    '## Ảnh chụp',
    '',
    ticket.attachments.length
      ? ticket.attachments.map(file => `- ${file.file_name} (${file.mime_type}, ${file.size} bytes)`).join('\n')
      : '_Không có ảnh._',
    '',
    '---',
    '',
    '> PR này được tạo tự động sau khi Admin duyệt trên Telegram. AI chỉ đề xuất, không tự sửa code production.',
    '> Admin vui lòng bổ sung/chỉnh sửa code trong nhánh này, kiểm tra rồi merge vào nhánh `' + getGithubBaseBranch() + '` để autodeploy.',
    '',
  ].join('\n');
}

export interface GithubPrResult {
  branch: string;
  prUrl: string;
  prNumber: number;
}

export async function createIncidentPullRequest(ticket: SupportTicket): Promise<GithubPrResult> {
  const repo = getGithubRepo();
  const base = getGithubBaseBranch();
  if (!isGithubConfigured()) {
    throw new Error('GitHub chưa cấu hình GITHUB_TOKEN/GITHUB_REPO');
  }

  const baseRef = await githubRequest(`/repos/${repo}/git/ref/heads/${branchRef(base)}`);
  if (baseRef.status !== 200 || !baseRef.data?.object?.sha) {
    throw new Error(`Không đọc được nhánh gốc ${base} (HTTP ${baseRef.status})`);
  }
  const baseSha = String(baseRef.data.object.sha);
  const branch = `incident/${ticket.ticket_id.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 60)}`;

  const createRef = await githubRequest(`/repos/${repo}/git/refs`, 'POST', {
    ref: `refs/heads/${branch}`,
    sha: baseSha,
  });
  if (createRef.status !== 201 && createRef.status !== 422) {
    throw new Error(`Không tạo được nhánh ${branch} (HTTP ${createRef.status})`);
  }

  const path = `docs/incidents/${ticket.ticket_id}.md`;
  const content = Buffer.from(buildReportMarkdown(ticket), 'utf8').toString('base64');
  // Nếu Admin bấm duyệt lại sau khi PR lỗi, file có thể đã tồn tại trên nhánh:
  // GitHub bắt buộc gửi kèm `sha` để cập nhật thay vì tạo mới (nếu không sẽ 422).
  const existing = await githubRequest(`/repos/${repo}/contents/${path}?ref=${encodeURIComponent(branch)}`);
  const existingSha = existing.status === 200 ? String(existing.data?.sha || '') : '';
  const putFile = await githubRequest(`/repos/${repo}/contents/${path}`, 'PUT', {
    message: `docs(incident): ${ticket.ticket_id} - ${String(ticket.ai?.title || ticket.title || 'su co').slice(0, 120)}`,
    content,
    branch,
    ...(existingSha ? { sha: existingSha } : {}),
  });
  if (putFile.status !== 201 && putFile.status !== 200) {
    throw new Error(`Không ghi được báo cáo sự cố lên nhánh ${branch} (HTTP ${putFile.status})`);
  }

  const owner = repo.split('/')[0];
  const prBody = [
    `Báo cáo sự cố do bot Telegram tạo sau khi Admin duyệt.`,
    '',
    `- Ticket: \`${ticket.ticket_id}\``,
    `- Người báo: ${ticket.requester_name} (${ticket.requester_role || 'Nhân viên'})`,
    `- Khu vực: ${ticket.ai?.suspected_area || 'UNKNOWN'}`,
    `- Mức độ: ${ticket.ai?.severity || 'MEDIUM'}`,
    '',
    `Chi tiết: \`${path}\``,
    '',
    `> AI chỉ đề xuất hướng sửa. Vui lòng review/bổ sung code trước khi merge vào \`${base}\`.`,
  ].join('\n');

  const pr = await githubRequest(`/repos/${repo}/pulls`, 'POST', {
    title: `[Sự cố] ${String(ticket.ai?.title || ticket.title || 'Hỗ trợ người dùng').slice(0, 140)}`,
    head: `${owner}:${branch}`,
    base,
    body: prBody,
    draft: true,
  });

  if (pr.status === 201 && pr.data?.html_url) {
    return { branch, prUrl: String(pr.data.html_url), prNumber: Number(pr.data.number) || 0 };
  }

  // PR đã tồn tại (ví dụ Admin bấm duyệt 2 lần) -> trả về PR hiện có.
  if (pr.status === 422) {
    const existing = await githubRequest(`/repos/${repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}`);
    const found = Array.isArray(existing.data) ? existing.data[0] : null;
    if (found?.html_url) {
      return { branch, prUrl: String(found.html_url), prNumber: Number(found.number) || 0 };
    }
  }

  throw new Error(`Không tạo được Pull Request (HTTP ${pr.status})`);
}
