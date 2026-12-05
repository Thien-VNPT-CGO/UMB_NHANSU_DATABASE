import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildOpsSystemPrompt,
  candidateAiScore,
  canAccessOpsDomain,
  createOpsExecutor,
  foldText,
  formatDateVn,
  getOpsToolNamesForRole,
  getOpsToolsForRole,
  looksLikeOpsRequest,
  mondayOfDate,
  opsDomainsForRole,
  parsePayrollPeriod,
  parseTimeSlot,
  parseVnDate,
  runOpsAgent,
  todayVnDate,
  tryOfflineOpsReply,
} from '../src/services/support/ops-assistant.js';

const TODAY = '2026-12-04';

const CANDIDATES = [
  {
    submission_id: 'SUB_1',
    full_name: 'Nguyễn Văn A',
    phone_normalized: '0901234567',
    birth_year_raw: '2004',
    apply_position: 'Nhân viên bán hàng',
    preferred_branch_id: 'CN130',
    branch_name: 'Đầm Bá Milk - 130',
    status: 'NEW',
    ai_score: 10,
    created_at: '2026-12-04T02:00:00.000Z', // 09:00 giờ VN ngày 04/12
  },
  {
    submission_id: 'SUB_2',
    full_name: 'Trần Thị B',
    phone_normalized: '0907654321',
    birth_year_raw: '2002',
    apply_position: 'Nhân viên bán hàng',
    preferred_branch_id: 'CN130',
    status: 'NEW',
    ai_score: 10,
    created_at: '2026-12-04T10:00:00.000Z', // 17:00 giờ VN ngày 04/12
  },
  {
    submission_id: 'SUB_3',
    full_name: 'Lê Văn C',
    phone_normalized: '0911222333',
    birth_year_raw: '2000',
    apply_position: 'Kế toán',
    preferred_branch_id: 'CN200',
    status: 'INVITED_INTERVIEW',
    ai_score: 7,
    created_at: '2026-12-03T02:00:00.000Z',
    interview_date: '2026-12-10',
    interview_time_slot: '14:00',
  },
];

function fakeService(overrides: any = {}) {
  const calls: any[] = [];
  return {
    calls,
    listCandidates: async () => CANDIDATES,
    scheduleInterview: async (submissionId: string, date: string, time: string, interviewerId: string) => {
      calls.push({ submissionId, date, time, interviewerId });
      const found = CANDIDATES.find(c => c.submission_id === submissionId);
      return { ...found, status: 'INVITED_INTERVIEW', interview_date: date, interview_time_slot: time };
    },
    ...overrides,
  };
}

function executor(role = 'HR', service = fakeService(), todayVn = TODAY) {
  return createOpsExecutor({
    employeesService: service as any,
    context: {
      role,
      requesterName: 'Chị HR',
      telegramUserId: '123456',
      todayVn,
    },
  });
}

test('parseVnDate: hiểu ngày kiểu Việt Nam', () => {
  assert.equal(parseVnDate('4/12', TODAY), '2026-12-04');
  assert.equal(parseVnDate('04/12/2026', TODAY), '2026-12-04');
  assert.equal(parseVnDate('2026-12-04', TODAY), '2026-12-04');
  assert.equal(parseVnDate('31/02/2026', TODAY), null);
  assert.equal(parseVnDate('', TODAY), null);
});

test('parseTimeSlot: hiểu 14h00, 14:00, 8g30', () => {
  assert.equal(parseTimeSlot('14h00'), '14:00');
  assert.equal(parseTimeSlot('14:00'), '14:00');
  assert.equal(parseTimeSlot('8g30'), '08:30');
  assert.equal(parseTimeSlot('14'), '14:00');
  assert.equal(parseTimeSlot('25:00'), null);
});

test('foldText/formatDateVn: bỏ dấu và định dạng ngày', () => {
  assert.equal(foldText('Ứng Viên Đặng'), 'ung vien dang');
  assert.equal(formatDateVn('2026-12-04'), '04/12/2026');
});

test('looksLikeOpsRequest: nhận câu hỏi tuyển dụng, không nhận tin báo lỗi', () => {
  assert.equal(looksLikeOpsRequest('Bao nhiêu ứng viên mới đăng ký ngày 4/12 có điểm 10/14?'), true);
  assert.equal(looksLikeOpsRequest('Đặt lịch PV cho UV A ngày 10/12/2026 lúc 14h00'), true);
  assert.equal(looksLikeOpsRequest('Lịch phỏng vấn ngày 10/12'), true);
  assert.equal(looksLikeOpsRequest('Màn hình chấm công bị lỗi, không vào được'), false);
  assert.equal(looksLikeOpsRequest('Bot không trả lời tin nhắn'), false);
});

test('candidateAiScore: ưu tiên điểm đã lưu', () => {
  assert.equal(candidateAiScore({ ai_score: 10 }), 10);
  assert.equal(candidateAiScore({ ai_score: '9' }), 9);
});

test('search_candidates: lọc đúng ngày đăng ký + điểm 10/14', async () => {
  const run = executor();
  const result: any = await run('search_candidates', {
    created_date: '2026-12-04',
    ai_score: 10,
  });
  assert.equal(result.count, 2);
  assert.deepEqual(result.candidates.map((c: any) => c.submission_id).sort(), ['SUB_1', 'SUB_2']);
  assert.equal(result.candidates[0].ai_max_score, 14);
});

test('search_candidates: lọc theo khoảng điểm và trạng thái', async () => {
  const run = executor();
  const result: any = await run('search_candidates', { max_score: 7, status: 'INVITED_INTERVIEW' });
  assert.equal(result.count, 1);
  assert.equal(result.candidates[0].full_name, 'Lê Văn C');
});

test('get_candidate_detail: tìm theo tên có tiền tố UV và báo trùng', async () => {
  const run = executor();
  const found: any = await run('get_candidate_detail', { candidate_name: 'UV Nguyễn Văn A' });
  assert.equal(found.found, true);
  assert.equal(found.candidate.submission_id, 'SUB_1');
  assert.equal(found.candidate.ai.score, 10);

  const ambiguous: any = await run('get_candidate_detail', { candidate_name: 'Văn' });
  assert.equal(ambiguous.found, false);
  assert.equal(ambiguous.ambiguous, true);
});

test('list_interviews: lọc theo ngày phỏng vấn', async () => {
  const run = executor();
  const result: any = await run('list_interviews', { date: '10/12' });
  assert.equal(result.count, 1);
  assert.equal(result.interviews[0].submission_id, 'SUB_3');
  assert.equal(result.interviews[0].interview_time, '14:00');
});

test('schedule_interview: HR đặt lịch đúng ứng viên/ngày/giờ', async () => {
  const service = fakeService();
  const run = executor('HR', service);
  const result: any = await run('schedule_interview', {
    candidate_name: 'UV Nguyễn Văn A',
    date: '10/12/2026',
    time: '14h00',
  });
  assert.equal(result.ok, true);
  assert.equal(result.date, '2026-12-10');
  assert.equal(result.time, '14:00');
  assert.deepEqual(service.calls[0], {
    submissionId: 'SUB_1',
    date: '2026-12-10',
    time: '14:00',
    interviewerId: 'TG_123456',
  });
});

test('schedule_interview: Kế toán/Giám đốc chỉ đọc, không được đặt lịch', async () => {
  const financeService = fakeService();
  const finance: any = await executor('FINANCE', financeService)('schedule_interview', {
    candidate_name: 'UV A', date: '10/12/2026', time: '14:00',
  });
  assert.equal(finance.ok, false);
  assert.match(finance.error, /HR hoặc Admin/);
  assert.equal(financeService.calls.length, 0);

  const director: any = await executor('DIRECTOR', fakeService())('schedule_interview', {
    candidate_name: 'UV A', date: '10/12/2026', time: '14:00',
  });
  assert.equal(director.ok, false);
});

test('executor: chức vụ không có quyền đọc bị chặn', async () => {
  const run = executor('FINANCE');
  await assert.rejects(() => run('search_candidates', {}), /không có quyền tra cứu/);
});

test('buildOpsSystemPrompt: HR được đặt lịch, Kế toán thì không', () => {
  const hr = buildOpsSystemPrompt({ role: 'HR', requesterName: 'Chị HR', telegramUserId: '1', todayVn: TODAY });
  assert.match(hr, /ĐƯỢC đặt lịch phỏng vấn/);
  assert.match(hr, /2026-12-04/);

  const finance = buildOpsSystemPrompt({ role: 'FINANCE', requesterName: 'Kế toán', telegramUserId: '2', todayVn: TODAY });
  assert.match(finance, /CHỈ được tra cứu/);
});

test('runOpsAgent: gọi tool rồi trả lời, lưu đúng kết quả', async () => {
  const service = fakeService();
  const runTool = executor('HR', service);
  const seen: any[] = [];
  let call = 0;
  const fakeChat = async (body: any) => {
    seen.push(body);
    call += 1;
    if (call === 1) {
      return {
        choices: [{
          message: {
            role: 'assistant',
            content: '',
            tool_calls: [{
              id: 'call_1',
              type: 'function',
              function: {
                name: 'search_candidates',
                arguments: JSON.stringify({ created_date: '2026-12-04', ai_score: 10 }),
              },
            }],
          },
        }],
      };
    }
    return {
      choices: [{ message: { role: 'assistant', content: 'Có 2 ứng viên đạt 10/14 điểm.' } }],
    };
  };

  const result = await runOpsAgent({
    systemPrompt: 'test',
    history: [],
    userText: 'Bao nhiêu ứng viên đăng ký ngày 4/12 có điểm 10/14?',
    runTool,
    chat: fakeChat,
  });

  assert.equal(result.reply, 'Có 2 ứng viên đạt 10/14 điểm.');
  assert.deepEqual(result.toolsUsed, ['search_candidates']);
  assert.ok(seen[0].tools);
  // Lượt 2 phải có message tool chứa kết quả thật.
  const toolMessage = seen[1].messages.find((m: any) => m.role === 'tool');
  assert.ok(toolMessage);
  assert.match(toolMessage.content, /SUB_1/);
});

test('runOpsAgent: proxy không hỗ trợ tools vẫn trả lời được', async () => {
  let call = 0;
  const fakeChat = async () => {
    call += 1;
    if (call === 1) throw new Error('tools not supported');
    return { choices: [{ message: { role: 'assistant', content: 'Mình cần bạn nói rõ hơn.' } }] };
  };
  const result = await runOpsAgent({
    systemPrompt: 'test',
    history: [],
    userText: 'hỏi gì đó',
    runTool: async () => ({}),
    chat: fakeChat,
  });
  assert.equal(result.reply, 'Mình cần bạn nói rõ hơn.');
});

test('todayVnDate: trả đúng định dạng YYYY-MM-DD', () => {
  assert.match(todayVnDate(), /^\d{4}-\d{2}-\d{2}$/);
});

test('tryOfflineOpsReply: đếm ứng viên hôm nay khi AI không khả dụng', async () => {
  const calls: any[] = [];
  const runTool = async (name: string, args: any) => {
    calls.push({ name, args });
    return {
      count: 2,
      candidates: [
        { full_name: 'Nguyễn Văn A', ai_score: 10, status: 'NEW', branch: 'CN130' },
        { full_name: 'Trần Thị B', ai_score: 10, status: 'NEW', branch: 'CN130' },
      ],
    };
  };
  const reply = await tryOfflineOpsReply({
    text: 'Có bao nhiêu ứng viên đăng ký ứng tuyển hôm nay?',
    todayVn: TODAY,
    runTool,
  });
  assert.ok(reply);
  assert.deepEqual(reply.toolsUsed, ['search_candidates']);
  assert.deepEqual(calls[0].args, { limit: 30, created_date: TODAY });
  assert.match(reply.reply, /Có 2 ứng viên/);
  assert.match(reply.reply, /Nguyễn Văn A/);
});

test('tryOfflineOpsReply: lịch phỏng vấn theo ngày', async () => {
  const calls: any[] = [];
  const runTool = async (name: string, args: any) => {
    calls.push({ name, args });
    return {
      count: 1,
      interviews: [{
        full_name: 'Lê Văn C',
        interview_time: '14:00',
        apply_position: 'Kế toán',
        branch: 'CN200',
      }],
    };
  };
  const reply = await tryOfflineOpsReply({
    text: 'Lịch phỏng vấn ngày 10/12',
    todayVn: TODAY,
    runTool,
  });
  assert.ok(reply);
  assert.deepEqual(calls[0], { name: 'list_interviews', args: { date: '2026-12-10' } });
  assert.match(reply.reply, /10\/12\/2026/);
  assert.match(reply.reply, /14:00 · Lê Văn C/);
});

test('tryOfflineOpsReply: xem chi tiết ứng viên', async () => {
  const calls: any[] = [];
  const runTool = async (name: string, args: any) => {
    calls.push({ name, args });
    return {
      found: true,
      candidate: {
        submission_id: 'SUB_1',
        full_name: 'Nguyễn Văn A',
        phone: '0901234567',
        apply_position: 'Nhân viên bán hàng',
        branch: 'CN130',
        ai_score: 10,
        status: 'NEW',
        created_date_vn: TODAY,
      },
    };
  };
  const reply = await tryOfflineOpsReply({
    text: 'Xem chi tiết UV Nguyễn Văn A',
    todayVn: TODAY,
    runTool,
  });
  assert.ok(reply);
  assert.deepEqual(calls[0], { name: 'get_candidate_detail', args: { candidate_name: 'UV Nguyễn Văn A' } });
  assert.match(reply.reply, /0901234567/);
  assert.match(reply.reply, /10\/14/);
});

test('tryOfflineOpsReply: không đoán bừa câu phức tạp hoặc đặt lịch', async () => {
  const runTool = async () => ({});
  assert.equal(await tryOfflineOpsReply({
    text: 'Hệ thống chấm công đang bị lỗi',
    todayVn: TODAY,
    runTool,
  }), null);
  assert.equal(await tryOfflineOpsReply({
    text: 'Đặt lịch PV cho UV A ngày 10/12 lúc 14h00',
    todayVn: TODAY,
    runTool,
  }), null);
});

// ---------------------------------------------------------------------------
// Phân quyền theo chức vụ + công cụ nghiệp vụ mới
// ---------------------------------------------------------------------------

function fakePayroll(overrides: any = {}) {
  return {
    listRuns: async () => ([
      {
        run_id: 'RUN1',
        period: '2026-11',
        status: 'DRAFT',
        total_employees: 2,
        total_hours: 100,
        total_amount: 1_000_000,
        created_at: '2026-12-01T02:00:00.000Z',
      },
    ]),
    getWorkflowStatus: async (period: string) => ({
      runId: 'RUN1',
      period,
      steps: [
        { id: 'calc', title: 'Tính lương', done: true, open: false, locked: false },
        { id: 'sign', title: 'Ký duyệt', done: false, open: true, locked: false },
      ],
      batches: [],
      requiredBatches: [],
      missingBatches: [],
      periodMeta: { monthLocked: false, complainedCount: 0 },
    }),
    getPeriodSlips: async () => ({
      run: { status: 'DRAFT' },
      slips: [
        {
          item_id: 'S1',
          employee_id: 'E1',
          employee_code: 'UBM_NV1',
          full_name: 'Nguyễn Văn A',
          period: '2026-11',
          total_shifts: 10,
          standard_hours: 80,
          standard_pay: 800_000,
          net_pay: 900_000,
          status: 'DRAFT',
        },
      ],
    }),
    getEmployeePayslips: async () => ([]),
    getEmployeeAccounting: async () => (null),
    getFinanceTimesheet: async (period: string) => ({
      period,
      fromDate: `${period}-01`,
      toDate: `${period}-31`,
      daysInMonth: 31,
      branchScope: '*',
      formula: { rateTV: 20_000, rateCT: 25_000 },
      totals: {
        employees: 2,
        totalShifts: 10,
        full: 8,
        partial: 1,
        absent: 1,
        hours: 80,
        standardPay: 2_000_000,
        deduction: 50_000,
        bonus: 0,
        netPay: 1_950_000,
      },
      rows: [{
        employeeId: 'E1',
        employeeCode: 'UBM_NV1',
        fullName: 'Nguyễn Văn A',
        branchId: 'CN130',
        stage: 'OFFICIAL',
        group: 'STORE',
        payMode: 'SHIFT',
        rate: 25_000,
        totalShifts: 10,
        full: 8,
        partial: 1,
        absent: 1,
        hours: 80,
        tvHours: 0,
        tvPay: 0,
        ctHours: 80,
        ctPay: 2_000_000,
        standardPay: 2_000_000,
        monthlyBase: 0,
        allowance: 0,
        deduction: 50_000,
        bonus: 0,
        netPay: 1_950_000,
        shifts: [],
      }],
    }),
    ...overrides,
  };
}

function opsExecutor(role: string) {
  return createOpsExecutor({
    employeesService: fakeService() as any,
    payrollService: fakePayroll() as any,
    context: {
      role,
      requesterName: 'Người dùng',
      telegramUserId: '123456',
      todayVn: TODAY,
    },
  });
}

test('parsePayrollPeriod: hiểu kỳ lương kiểu Việt Nam', () => {
  assert.equal(parsePayrollPeriod('2026-11', TODAY), '2026-11');
  assert.equal(parsePayrollPeriod('11/2026', TODAY), '2026-11');
  assert.equal(parsePayrollPeriod('tháng 11', TODAY), '2026-11');
  assert.equal(parsePayrollPeriod('tháng 11/2025', TODAY), '2025-11');
  assert.equal(parsePayrollPeriod('11', TODAY), '2026-11');
  assert.equal(parsePayrollPeriod('13', TODAY), null);
  assert.equal(parsePayrollPeriod('', TODAY), null);
});

test('mondayOfDate: tuần bắt đầu Thứ Hai', () => {
  assert.equal(mondayOfDate('2026-12-04'), '2026-11-30');
  assert.equal(mondayOfDate('2026-11-30'), '2026-11-30');
  assert.equal(mondayOfDate('2026-12-06'), '2026-11-30');
});

test('phân quyền: ADMIN toàn quyền, HR thiếu kế toán, Kế toán thiếu nhân sự', () => {
  const admin = getOpsToolNamesForRole('ADMIN');
  assert.ok(admin.includes('search_candidates'));
  assert.ok(admin.includes('search_employees'));
  assert.ok(admin.includes('list_payroll_runs'));
  assert.ok(admin.includes('list_violations'));
  assert.ok(admin.includes('get_business_overview'));
  assert.ok(admin.includes('get_system_status'));

  const hr = getOpsToolNamesForRole('HR');
  assert.ok(hr.includes('search_candidates'));
  assert.ok(hr.includes('search_employees'));
  assert.ok(hr.includes('get_attendance_board'));
  assert.ok(hr.includes('list_schedules'));
  assert.ok(hr.includes('list_violations'));
  assert.ok(hr.includes('list_company_policies'));
  assert.equal(hr.includes('list_payroll_runs'), false);
  assert.equal(hr.includes('get_system_status'), false);

  const finance = getOpsToolNamesForRole('FINANCE');
  assert.ok(finance.includes('list_payroll_runs'));
  assert.ok(finance.includes('get_employee_payroll'));
  assert.ok(finance.includes('get_salary_config'));
  assert.ok(finance.includes('list_company_policies'));
  assert.equal(finance.includes('search_candidates'), false);
  assert.equal(finance.includes('search_employees'), false);
  assert.equal(finance.includes('list_violations'), false);
  assert.equal(finance.includes('get_business_overview'), false);

  const director = getOpsToolNamesForRole('DIRECTOR');
  assert.ok(director.includes('search_employees'));
  assert.ok(director.includes('list_payroll_runs'));
  assert.ok(director.includes('get_business_overview'));
  assert.equal(director.includes('get_system_status'), false);
});

test('phân quyền: công cụ trả về đúng định nghĩa function', () => {
  const tools = getOpsToolsForRole('FINANCE');
  assert.ok(tools.length > 0);
  for (const tool of tools) {
    assert.equal(tool.type, 'function');
    assert.ok(tool.function.name);
    assert.ok(tool.function.description);
  }
});

test('canAccessOpsDomain/opsDomainsForRole: đúng ma trận', () => {
  assert.equal(canAccessOpsDomain('HR', 'PAYROLL'), false);
  assert.equal(canAccessOpsDomain('FINANCE', 'PAYROLL'), true);
  assert.equal(canAccessOpsDomain('FINANCE', 'EMPLOYEE'), false);
  assert.equal(canAccessOpsDomain('DIRECTOR', 'PAYROLL'), true);
  assert.equal(canAccessOpsDomain('DIRECTOR', 'EMPLOYEE'), true);
  assert.equal(canAccessOpsDomain('ADMIN', 'SYSTEM'), true);

  assert.deepEqual(opsDomainsForRole('FINANCE').sort(), ['PAYROLL', 'POLICY'].sort());
  assert.equal(opsDomainsForRole('UNKNOWN').length, 0);
});

test('executor: Kế toán chạy được công cụ lương nhưng bị chặn phân hệ khác', async () => {
  const run = opsExecutor('FINANCE');
  const runs: any = await run('list_payroll_runs', { period: '2026-11' });
  assert.equal(runs.count, 1);
  assert.equal(runs.runs[0].run_id, 'RUN1');
  assert.equal(runs.runs[0].total_amount_text, '1.000.000 đ');

  const slips: any = await run('list_payslips', { period: '11/2026' });
  assert.equal(slips.slip_count, 1);
  assert.equal(slips.total_net_text, '900.000 đ');

  const status: any = await run('get_payroll_status', { period: 'tháng 11' });
  assert.equal(status.period, '2026-11');
  assert.equal(status.steps.length, 2);

  await assert.rejects(() => run('search_employees', {}), /không có quyền tra cứu/);
  await assert.rejects(() => run('list_violations', {}), /không có quyền tra cứu/);
  await assert.rejects(() => run('search_candidates', {}), /không có quyền tra cứu/);
});

test('get_finance_timesheet: map đúng cấu trúc totals/rows của PayrollService', async () => {
  const run = opsExecutor('FINANCE');
  const data: any = await run('get_finance_timesheet', { period: '2026-11' });
  assert.equal(data.period, '2026-11');
  assert.equal(data.totals.employees, 2);
  assert.equal(data.totals.total_shifts, 10);
  assert.equal(data.totals.absent_shifts, 1);
  assert.equal(data.totals.net_pay_text, '1.950.000 đ');
  assert.equal(data.rows.length, 1);
  assert.equal(data.rows[0].employee_code, 'UBM_NV1');
  assert.equal(data.rows[0].total_shifts, 10);
  assert.equal(data.rows[0].full, 8);
  assert.equal(data.rows[0].absent, 1);
  assert.equal(data.rows[0].net_pay_text, '1.950.000 đ');
});

test('executor: HR không xem được lương, Giám đốc xem được cả HR + kế toán', async () => {
  const hr = opsExecutor('HR');
  await assert.rejects(() => hr('list_payroll_runs', {}), /không có quyền tra cứu/);
  const hrTools: any = await hr('list_violation_regulations', {}).catch(() => null);
  // Thiếu deps vi phạm -> báo chưa cấu hình chứ không phải lỗi quyền.
  assert.equal(hrTools, null);

  const director = opsExecutor('DIRECTOR');
  const runs: any = await director('list_payroll_runs', {});
  assert.equal(runs.count, 1);
});

test('buildOpsSystemPrompt: phạm vi phân hệ theo chức vụ', () => {
  const finance = buildOpsSystemPrompt({ role: 'FINANCE', requesterName: 'KT', telegramUserId: '3', todayVn: TODAY });
  assert.match(finance, /Lương, phiếu lương/);
  assert.doesNotMatch(finance, /- Tuyển dụng \(ứng viên, phỏng vấn\)/);

  const hr = buildOpsSystemPrompt({ role: 'HR', requesterName: 'HR', telegramUserId: '4', todayVn: TODAY });
  assert.match(hr, /- Tuyển dụng \(ứng viên, phỏng vấn\)/);
  assert.doesNotMatch(hr, /- Lương, phiếu lương & bảng công kế toán/);

  const director = buildOpsSystemPrompt({ role: 'DIRECTOR', requesterName: 'GD', telegramUserId: '5', todayVn: TODAY });
  assert.match(director, /- Tuyển dụng \(ứng viên, phỏng vấn\)/);
  assert.match(director, /- Lương, phiếu lương & bảng công kế toán/);
  assert.match(director, /Tổng quan điều hành/);
});

test('runOpsAgent: chỉ gửi công cụ đúng quyền cho model', async () => {
  const seen: any[] = [];
  let call = 0;
  const fakeChat = async (body: any) => {
    seen.push(body);
    call += 1;
    if (call === 1) {
      return {
        choices: [{
          message: {
            role: 'assistant',
            content: '',
            tool_calls: [{
              id: 'call_1',
              type: 'function',
              function: { name: 'list_payroll_runs', arguments: '{}' },
            }],
          },
        }],
      };
    }
    return { choices: [{ message: { role: 'assistant', content: 'Có 1 đợt lương.' } }] };
  };

  const result = await runOpsAgent({
    systemPrompt: 'test',
    history: [],
    userText: 'Có mấy đợt lương?',
    runTool: opsExecutor('FINANCE'),
    tools: getOpsToolsForRole('FINANCE'),
    chat: fakeChat,
  });
  assert.deepEqual(result.toolsUsed, ['list_payroll_runs']);
  const sentNames = seen[0].tools.map((tool: any) => tool.function.name);
  assert.ok(sentNames.includes('list_payroll_runs'));
  assert.equal(sentNames.includes('search_candidates'), false);
  assert.equal(sentNames.includes('get_system_status'), false);
});
