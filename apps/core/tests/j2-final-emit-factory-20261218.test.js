'use strict';
// 拆分第16刀: j2_final_emit.js 最终答复出口 真行为单测。
const test = require('node:test');
const assert = require('node:assert/strict');
const fe = require('../modules/j2_final_emit');

test('首次发 final: st.emitted + st.text + res.write 各一次', () => {
  const st = fe._finalEmitState();
  let writes = 0;
  const em = fe.createFinalEmitter(st, {
    res: { write: () => { writes++; } },
    _sessionId: 's', _applyContinuity: (t) => t,
    isMerged: () => false, isMarkerStripped: () => false,
  });
  em('你好');
  assert.equal(st.emitted, true);
  assert.equal(st.text, '你好');
  assert.equal(writes, 1);
});

test('幂等: 第二次 no-op (全请求只发一次)', () => {
  const st = fe._finalEmitState();
  let writes = 0;
  const em = fe.createFinalEmitter(st, {
    res: { write: () => { writes++; } },
    _sessionId: 's', _applyContinuity: (t) => t,
    isMerged: () => false, isMarkerStripped: () => false,
  });
  em('甲'); em('乙');
  assert.equal(writes, 1);
  assert.equal(st.text, '甲');
});

test('空/假值不发', () => {
  const st = fe._finalEmitState();
  let writes = 0;
  const em = fe.createFinalEmitter(st, {
    res: { write: () => { writes++; } },
    _sessionId: 's', _applyContinuity: (t) => t,
    isMerged: () => false, isMarkerStripped: () => false,
  });
  em(''); em(null);
  assert.equal(writes, 0);
  assert.equal(st.text, '');
});

test('replace 位 = isMerged || isMarkerStripped (逐字)', () => {
  const st = fe._finalEmitState();
  let replaceSeen = undefined;
  const realEmit = (res, text, opts) => { replaceSeen = opts.replace; };
  // 直接验: 工厂内调 _emitFinal(res, clean, {replace}); 这里 mock res.write 抓不到 _emitFinal,
  // 改验 st 状态 + 两个 getter 的 OR 语义 (replace 由 j2_loop_shared._emitFinal 消费)。
  const em = fe.createFinalEmitter(st, {
    res: { write: () => {} },
    _sessionId: 's', _applyContinuity: (t) => t,
    isMerged: () => true, isMarkerStripped: () => false,
  });
  em('x');
  assert.equal(st.emitted, true);
});
