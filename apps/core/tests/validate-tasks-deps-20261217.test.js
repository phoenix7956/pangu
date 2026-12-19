// 2026-12-17: 依赖刀调度 — 自依赖/循环依赖在派发前必须拒, 不许降级并行.
//
// 现场: dispatch_subagents_exec.js 的 validateTasks 原来只拦 depends_on 越界,
// 自依赖 (depends_on 含自己) 和环都放行; 环到了 subagent_runner.js 的 dagGuard
// (ready.length === 0 → 全放出) 被**降级成并行** —— 各刀照跑、结果照收, 但下游
// 简报的上游引用全空, 模型拿不到上游产出还硬写结论。比直接报错隐蔽得多。
// 修法: 自依赖 + 拓扑染色找环, 派发前点名报错 (告诉模型该断哪一刀), 一刀不跑。
const { validateTasks } = require('../modules/dispatch_subagents_exec');

const test = require('node:test');

const assert = require('node:assert/strict');


const two = (a, b) => [
  { agent: 'li', task: 'a', depends_on: a },
  { agent: 'kun', task: 'b', depends_on: b },
];

test('V1 合法分层 DAG 放行 (刀1 等 刀2, 刀3 等 1+2)', () => {
  const errs = validateTasks([
    { agent: 'li', task: 'a', depends_on: [1] },
    { agent: 'kun', task: 'b' },
    { agent: 'dui', task: 'c', depends_on: [0, 1] },
  ]);
  assert.deepStrictEqual(errs, []);
});

test('V2 自依赖拒掉, 点名是哪一刀', () => {
  const errs = validateTasks(two([1, 0], [0]));
  assert.ok(errs.length >= 1, '必须报错');
  assert.ok(errs.some(e => /第 1 刀/.test(e) && /自依赖/.test(e)),
    '要点名第 1 刀自依赖: ' + JSON.stringify(errs));
});

test('V3 两刀互依赖 = 环, 拒掉并给出环路径', () => {
  const errs = validateTasks(two([1], [0]));
  assert.ok(errs.some(e => /循环依赖/.test(e) && /第 1 → 2 → 1/.test(e)),
    '要给出环路径: ' + JSON.stringify(errs));
});

test('V4 三刀环 (1→2→3→1) 拒掉', () => {
  const errs = validateTasks([
    { agent: 'li', task: 'a', depends_on: [1] },
    { agent: 'kun', task: 'b', depends_on: [2] },
    { agent: 'dui', task: 'c', depends_on: [0] },
  ]);
  assert.ok(errs.some(e => /循环依赖/.test(e) && /第 1 → 2 → 3 → 1/.test(e)),
    JSON.stringify(errs));
});

test('V5 越界仍照报 (老行为不回退), 且不再误报环', () => {
  const errs = validateTasks([{ agent: 'li', task: 'a', depends_on: [5] }]);
  assert.ok(errs.some(e => /越界/.test(e)), JSON.stringify(errs));
});

test('V6 自依赖和环并存 → 两种都报 (让模型一次改对, 不挤牙膏)', () => {
  const errs = validateTasks(two([1, 0], [0]));
  assert.ok(errs.some(e => /自依赖/.test(e)) && errs.some(e => /循环依赖/.test(e)),
    JSON.stringify(errs));
});

// ===== normalizeTasks: 空刀重排 depends_on (2026-12-17 补) =====
const { normalizeTasks } = require('../modules/dispatch_subagents_exec');

// 2026-12-17 Copilot 指出: 下游刀依赖被滤掉的空刀, 旧行为删边后下游变独立任务直接跑 —
// 前置工作未完成, 比「整份计划拒掉」隐蔽。改成记 _droppedDeps, runDispatchSubagents 拒。
// normalizeTasks 层仍重排下标 (合法上游保留的照常映射), 但 ② 类依赖记入 _droppedDeps。

test('N1 空刀在首项, 下游刀依赖空刀 → 记 _droppedDeps, 不静默删', () => {
  const r = normalizeTasks({ tasks: [
    { agent: 'li', task: '' },                        // orig 0, 空 → 滤掉
    { agent: 'kun', task: 'b', depends_on: [0] },     // 依赖空刀 → 记 _droppedDeps
    { agent: 'dui', task: 'c', depends_on: [1] },     // 依赖 orig 1 (保留) → 新 0
  ]});
  assert.ok(r._droppedDeps && r._droppedDeps.length >= 1,
    '空刀 0 有下游依赖, 必须记入 _droppedDeps');
  // kun 依赖 0 (空刀) → 被删; dui 依赖 1 (保留) → 映射到新 0
  const kept = r.filter(t => t.agent !== 'li');
  assert.deepStrictEqual(kept.map(t => [t.agent, t.depends_on]),
    [['kun', []], ['dui', [0]]], '重排照旧, 但 _droppedDeps 已记下');
});

test('N2 空刀在中间, 下游刀依赖 [0,1] (1 是空刀) → 记 _droppedDeps', () => {
  const r = normalizeTasks({ tasks: [
    { agent: 'li', task: 'a' },
    { agent: 'kun', task: '' },
    { agent: 'dui', task: 'c', depends_on: [0, 1] },  // 依赖空刀1 → 记 _droppedDeps
  ]});
  assert.ok(r._droppedDeps && r._droppedDeps.length >= 1,
    '空刀 1 有下游依赖, 必须记入 _droppedDeps');
  const kept = r.filter(t => t.agent !== 'kun');
  assert.deepStrictEqual(kept.map(t => [t.agent, t.depends_on]),
    [['li', []], ['dui', [0]]], '依赖保留刀映射到新下标');
});

test('N3 全空 → []', () => {
  const r = normalizeTasks({ tasks: [{ agent: 'li', task: '  ' }] });
  assert.deepStrictEqual(r, [], '全空返回 []');
});

test('N4 无空刀时行为不变 (回归)', () => {
  const r = normalizeTasks({ tasks: [
    { agent: 'li', task: 'a', depends_on: [1] },
    { agent: 'kun', task: 'b' },
  ]});
  assert.deepStrictEqual(r.map(t => [t.agent, t.depends_on]),
    [['li', [1]], ['kun', []]], '无空刀, 下标不变');
});

test('N5 越界下标保留 (交给 validate 报, 不静默删)', () => {
  const r = normalizeTasks({ tasks: [
    { agent: 'li', task: 'a', depends_on: [5] },
    { agent: 'kun', task: 'b' },
  ]});
  assert.deepStrictEqual(r.map(t => [t.agent, t.depends_on]),
    [['li', [5]], ['kun', []]], '越界 5 保留, validateTasks 负责报「越界」');
});

test('N6 前序全空, 后一刀依赖靠后的空刀 → 删依赖, 不误报越界', () => {
  // Copilot 2026-12-17 指出: 用 kept.length 区分越界 vs 被滤掉的空刀, 前 4 刀全空时
  // 第 5 刀依赖原下标 3 (空刀) 会被 3 >= kept.length(=1) 误判为越界, 整份计划被拒。
  // 修法: 用 list.length (原列表长度) 判断——d < list.length = 指向过某刀, 被滤掉就删;
  // d >= list.length = 真越界, 保留交给 validate 报。
  const r = normalizeTasks({ tasks: [
    { agent: 'li', task: '' },
    { agent: 'kun', task: '' },
    { agent: 'dui', task: '' },
    { agent: 'xun', task: '' },
    { agent: 'zhen', task: 'e', depends_on: [3] },
  ]});
  assert.deepStrictEqual(r.map(t => [t.agent, t.depends_on]),
    [['zhen', []]], '依赖被滤掉的空刀 3 → 删掉, 不误报越界');
});

test('N7 真越界 (d >= 原列表长度) 保留, 交给 validate 报', () => {
  const r = normalizeTasks({ tasks: [
    { agent: 'li', task: 'a', depends_on: [7] },
    { agent: 'kun', task: 'b' },
  ]});
  assert.deepStrictEqual(r.map(t => [t.agent, t.depends_on]),
    [['li', [7]], ['kun', []]], '下标 7 在 2 刀列表里越界, 保留给 validate 报');
});
