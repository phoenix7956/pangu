'use strict';
// 拆分第13刀: j2_replay.js 腰斩回灌工厂 真行为单测。
const test = require('node:test');
const assert = require('node:assert/strict');
const rf = require('../modules/j2_replay');

// 假 continuity: _stripThink 原样, reconstruct 把上一断点接回
const cont = {
  _stripThink: (s) => s,
  reconstruct: (raw, prev) => ({ text: prev ? prev.full.slice(0, prev.cut) + raw : raw }),
};

test('单次: full=原文, cut=min(lim,len), 推 assistant 消息', () => {
  const msgs = [];
  const h = rf._replayHandle();
  const push = rf.createPushReplay(msgs, cont, h);
  const r = push('THINK_ONLY', 'abcdefg', 3, '');
  assert.equal(h.state.full, 'abcdefg');
  assert.equal(h.state.cut, 3);
  assert.equal(r.clean, 'abcdefg');
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].content, 'abc');  // raw.slice(0, 3)
  assert.equal(msgs[0].role, 'assistant');
});

test('链式: 第二次还原接回第一次断点 (full 累积)', () => {
  const h = rf._replayHandle();
  const push = rf.createPushReplay([], cont, h);
  push('THINK_ONLY', 'abcdefg', 3, '');      // full='abcdefg' cut=3
  push('PROMISE', 'xyz', 2, '');            // 还原 = 'abc'+'xyz'='abcxyz'
  assert.equal(h.state.full, 'abcxyz');
  assert.equal(h.state.cut, 2);
});

test('prefix 拼进 content', () => {
  const h = rf._replayHandle();
  const push = rf.createPushReplay([], cont, h);
  const msgs = [];
  const p2 = rf.createPushReplay(msgs, cont, h);
  p2('REASONING_ONLY', 'abc', 1, '[r] ');
  assert.equal(msgs[0].content, '[r] a');
});

test('空文本不炸', () => {
  const h = rf._replayHandle();
  const push = rf.createPushReplay([], cont, h);
  const r = push('X', null, 10, '');
  assert.equal(r.clean, '');
  assert.equal(h.state.full, '');
});
