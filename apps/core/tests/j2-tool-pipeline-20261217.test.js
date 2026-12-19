'use strict';
// 2026-12-17: j2_tool_pipeline.classify 行为快照
// 锁住「特例工具 (dispatch_subagents / task_done) 不并进普通管道」这个不变量。
const test = require('node:test');
const assert = require('node:assert/strict');
const { classify, buildPipeline } = require('../modules/j2_tool_pipeline');

const TOOLS = { read_file: {}, exec_command: {}, write_file: {} };
const isSafe = (t, name) => name === 'read_file' || name === 'exec_command';

test('P1 特例工具不进 safe/unsafe (dispatch_subagents + task_done 必须单独走)', () => {
  const r = classify([
    { id: '1', name: 'read_file', params: {} },
    { id: '2', name: 'dispatch_subagents', params: {} },
    { id: '3', name: 'task_done', params: {} },
    { id: '4', name: 'write_file', params: {} },
  ], TOOLS, isSafe);
  assert.deepStrictEqual(r.special.map(s => s.kind).sort(), ['dispatch_subagents', 'task_done']);
  assert.strictEqual(r.safe.length, 1, 'read_file 进 safe');
  assert.strictEqual(r.unsafe.length, 1, 'write_file 进 unsafe');
  assert.strictEqual(r.safe[0].name, 'read_file');
  assert.strictEqual(r.unsafe[0].name, 'write_file');
});

test('P2 纯普通调用 → special 空', () => {
  const r = classify([{ id: '1', name: 'read_file', params: {} }], TOOLS, isSafe);
  assert.deepStrictEqual(r.special, []);
  assert.strictEqual(r.safe.length, 1);
});

test('P3 空输入 / 非数组不炸', () => {
  assert.deepStrictEqual(classify([], TOOLS, isSafe), { safe: [], unsafe: [], special: [] });
  assert.deepStrictEqual(classify(null, TOOLS, isSafe), { safe: [], unsafe: [], special: [] });
});

test('P4 缺 id 的调用也能分 (按 name)', () => {
  const r = classify([{ name: 'task_done', params: {} }], TOOLS, isSafe);
  assert.strictEqual(r.special[0].kind, 'task_done');
});

test('P5 未知工具 (不在 TOOLS 也不在 safe 表) 进 unsafe', () => {
  const r = classify([{ id: '1', name: 'nope', params: {} }], TOOLS, isSafe);
  assert.strictEqual(r.unsafe.length, 1, '未知工具必须进 unsafe (执行时报 tool not found, 不能静默丢)');
});

test('P6 buildPipeline 只是 classify 的薄包装 (不含 I/O, dispatchResults 预留空)', () => {
  const r = buildPipeline({ toolCalls: [{ id: '1', name: 'read_file', params: {} }], TOOLS, isConcurrencySafe: isSafe });
  assert.strictEqual(r.safe.length, 1);
  assert.deepStrictEqual(r.dispatchResults, []);
});
