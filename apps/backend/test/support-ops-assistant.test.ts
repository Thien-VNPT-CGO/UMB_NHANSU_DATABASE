import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildOpsSystemPrompt,
  candidateAiScore,
  createOpsExecutor,
  foldText,
  formatDateVn,
  looksLikeOpsRequest,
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
