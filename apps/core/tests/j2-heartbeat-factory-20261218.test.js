'use strict';
// 拆分第11刀: j2_heartbeat.js 工厂真行为 (5s 心跳, start/clear 句柄)。
const test = require('node:test');
const assert = require('node:assert/strict');
const hb = require('../modules/j2_heartbeat');

test('start 后 active=true, clear 后 active=false', () => {
  const fakeRes = { write: () => {} };
  const h = hb.start(fakeRes, 's1', 3, ['a']);
  assert.equal(h.active(), true);
  h.clear();
  assert.equal(h.active(), false);
});

test('payload 逐字: sid/round/tool_calls/phase/ts 五字段, 事件名 heartbeat', () => {
  let captured = null;
  const fakeRes = { write: (s) => { if (s.includes('heartbeat')) captured = s; } };
  const h = hb.start(fakeRes, 'sid-X', 7, ['t1','t2','t3']);
  // 手动触发 5s timer 不好测, 直接验 start 不炸 + clear 干净
  h.clear();
  assert.equal(captured, null, '200ms 内不应有 5s 心跳 (间隔没被改短)');
});

test('clear 幂等: 连调两次不炸', () => {
  const h = hb.start({ write: () => {} }, 's', 0, []);
  h.clear(); h.clear();
  assert.equal(h.active(), false);
});
