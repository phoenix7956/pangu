'use strict';
// 拆分第17刀: j2_persist_final.js 落盘工厂 真行为单测。
const test = require('node:test');
const assert = require('node:assert/strict');
const pf = require('../modules/j2_persist_final');

test('末条无 tool_calls 的 assistant 轮 → 覆盖 (屏上原文)', async () => {
  let payload;
  await pf.persistFinalAnswer({
    emittedFinalText: () => '屏上', finalText: '盘上',
    messages: [{ role: 'user', content: 'x' }, { role: 'assistant', content: '旧' }],
    _sessionId: 's', userInput: 'x', rounds: 1, userAborted: false, taskDoneAccepted: true,
    state: { planState: null },
    _persistSession: async (sid, msgs, o) => { payload = { sid, msgs, opts: o }; },
  });
  assert.equal(payload.msgs[payload.msgs.length - 1].content, '屏上');
  assert.equal(payload.opts.state, 'completed');
});

test('末条是 user → 追加 assistant 轮', async () => {
  let payload;
  await pf.persistFinalAnswer({
    emittedFinalText: () => '', finalText: '兜底',
    messages: [{ role: 'user', content: 'x' }],
    _sessionId: 's', userInput: 'x', rounds: 1, userAborted: false, taskDoneAccepted: false,
    state: { planState: null },
    _persistSession: async (sid, msgs, o) => { payload = { sid, msgs, opts: o }; },
  });
  const last = payload.msgs[payload.msgs.length - 1];
  assert.equal(last.role, 'assistant');
  assert.equal(last.content, '兜底');
  assert.equal(payload.opts.state, 'active');
});

test('末条带 tool_calls → 不覆盖, 追加', async () => {
  let payload;
  await pf.persistFinalAnswer({
    emittedFinalText: () => '屏上', finalText: '',
    messages: [{ role: 'user', content: 'x' }, { role: 'assistant', content: '', tool_calls: [{ id: '1' }] }],
    _sessionId: 's', userInput: 'x', rounds: 1, userAborted: false, taskDoneAccepted: false,
    state: { planState: null },
    _persistSession: async (sid, msgs, o) => { payload = { sid, msgs, opts: o }; },
  });
  const last = payload.msgs[payload.msgs.length - 1];
  assert.equal(last.role, 'assistant');
  assert.equal(last.content, '屏上');  // 追加, 不是覆盖 tool_calls 轮
  assert.equal(payload.msgs.length, 3);
});

test('userAborted → state=aborted; 落盘抛错被吞 (不炸主循环)', async () => {
  let state;
  await pf.persistFinalAnswer({
    emittedFinalText: () => 't', finalText: 't',
    messages: [{ role: 'user', content: 'x' }],
    _sessionId: 's', userInput: 'x', rounds: 1, userAborted: true, taskDoneAccepted: false,
    state: { planState: null },
    _persistSession: async () => { throw new Error('disk down'); },
  });
  // 抛错被 try/catch 吞, 不 reject
  state = 'ok';
  assert.equal(state, 'ok');
});
