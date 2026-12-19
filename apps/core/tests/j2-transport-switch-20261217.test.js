'use strict';
// 2026-12-17: PANGU_J2_TRANSPORT 强制开关守卫
//
// 合并 native/legacy 双循环的第 0 步。旧行为: 路径完全由 _detectToolCallSupport
// 的进程级缓存决定, legacy 平时根本测不到 (源码注释: 「legacy 这条路至今没被实跑走到过」)。
// 现在: PANGU_J2_TRANSPORT=native|text|auto 可强制, auto=旧行为。
// 守卫锁三件事: ① 开关存在且能被读; ② auto 下探测结果生效; ③ 强制下探测结果被覆盖。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { resolveUseNative } = require('../modules/j2_transport_adapter');

const LOOP = path.join(__dirname, '..', 'modules', 'j2_agent_loop.js');
const src = () => fs.readFileSync(LOOP, 'utf8');

test('T1 j2_agent_loop 里必须读 PANGU_J2_TRANSPORT (开关存在)', () => {
  assert.ok(src().includes('PANGU_J2_TRANSPORT'), '强制开关 PANGU_J2_TRANSPORT 不在源码里 — 开关被删了');
  assert.ok(src().includes('resolveUseNative'), 'j2_agent_loop 必须走 resolveUseNative 纯函数 (别再内联三态)');
});

test('T2 auto (默认) 下探测结果决定 useNative (旧行为不回退)', () => {
  assert.strictEqual(resolveUseNative(true, 'auto'), true);
  assert.strictEqual(resolveUseNative(false, 'auto'), false);
  assert.strictEqual(resolveUseNative(true, undefined), true);
  assert.strictEqual(resolveUseNative(false, 'AUTO'), false);
});

test('T3 强制 text 时 useNative 必须 false (legacy 可测)', () => {
  assert.strictEqual(resolveUseNative(true, 'text'), false);
  assert.strictEqual(resolveUseNative(false, 'text'), false);
});

test('T4 强制 native 时 useNative 必须 true', () => {
  assert.strictEqual(resolveUseNative(false, 'native'), true);
  assert.strictEqual(resolveUseNative(true, 'native'), true);
});

test('T5 executionPath 仍按 useNative 派生 (前端事件不回退)', () => {
  assert.ok(src().includes("executionPath = useNative ? 'j2-native' : 'j2-legacy'"),
    'executionPath 派生逻辑被改了 — execution_path SSE 事件会挂');
});
