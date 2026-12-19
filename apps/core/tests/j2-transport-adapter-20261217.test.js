'use strict';
// 2026-12-17: j2_transport_adapter 行为快照测试 (characterization)
// 锁住「两种 transport 产出同形状的 ModelTurn」, 是后面合并循环的依据。
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseNativeTurn, parseTextTurn } = require('../modules/j2_transport_adapter');

// ── native: OpenAI 形状 ──
test('A1 OpenAI message.tool_calls 解析成统一 toolCalls', () => {
  const raw = { choices: [{ message: {
    content: '先查天气',
    tool_calls: [{ id: 'call_1', function: { name: 'weather_check', arguments: '{"city":"beijing"}' } }],
  }}]};
  const t = parseNativeTurn(raw, false);
  assert.strictEqual(t.text, '先查天气');
  assert.strictEqual(t.toolCalls.length, 1);
  assert.deepStrictEqual(t.toolCalls[0], { id: 'call_1', name: 'weather_check', params: { city: 'beijing' } });
});

test('A2 OpenAI 无工具 (纯文本) → toolCalls 空', () => {
  const t = parseNativeTurn({ choices: [{ message: { content: '你好' } }] }, false);
  assert.strictEqual(t.text, '你好');
  assert.deepStrictEqual(t.toolCalls, []);
});

test('A3 OpenAI reasoning_content 兜底进 text', () => {
  const t = parseNativeTurn({ choices: [{ message: { reasoning_content: '想了想' } }] }, false);
  assert.strictEqual(t.text, '想了想');
  assert.strictEqual(t.reasoning, '想了想');
});

test('A4 arguments 不是合法 JSON → params {} (不炸)', () => {
  const t = parseNativeTurn({ choices: [{ message: { tool_calls: [
    { id: 'x', function: { name: 'f', arguments: '{broken' } },
  ] } }] }, false);
  assert.deepStrictEqual(t.toolCalls[0].params, {});
  assert.strictEqual(t.toolCalls[0].name, 'f');
});

// ── native: Anthropic 形状 ──
test('A5 Anthropic content blocks (text + tool_use + thinking)', () => {
  const raw = { content: [
    { type: 'thinking', thinking: '先想想' },
    { type: 'text', text: '要查盘' },
    { type: 'tool_use', id: 'tu_1', name: 'bazi_calc', input: { date: '1990-03-15' } },
  ]};
  const t = parseNativeTurn(raw, true);
  assert.strictEqual(t.text, '要查盘');
  assert.strictEqual(t.reasoning, '先想想');
  assert.deepStrictEqual(t.toolCalls[0], { id: 'tu_1', name: 'bazi_calc', params: { date: '1990-03-15' } });
});

// ── legacy: 文本形状 ──
test('B1 <tool> 块解析成统一 toolCalls', () => {
  const t = parseTextTurn('查盘<tool name="bazi_calc">{"date":"1990-03-15"}</tool>完了');
  assert.strictEqual(t.toolCalls.length, 1);
  assert.strictEqual(t.toolCalls[0].name, 'bazi_calc');
  assert.deepStrictEqual(t.toolCalls[0].params, { date: '1990-03-15' });
  assert.ok(t.toolCalls[0].id.startsWith('tc_'), 'legacy 调用要有 id (前端按 id 匹配)');
});

test('B2 无工具纯文本 → toolCalls 空, text 是剥掉块后的正文', () => {
  const t = parseTextTurn('就三句话, 没有工具');
  assert.deepStrictEqual(t.toolCalls, []);
  assert.strictEqual(t.text, '就三句话, 没有工具');
});

test('B3 Anthropic 风 <tool_call> 块也认', () => {
  const t = parseTextTurn('<tool_call><invoke name="exec_command"><param>cmd</param>ls</param></invoke></tool_call>');
  assert.strictEqual(t.toolCalls.length, 1);
  assert.strictEqual(t.toolCalls[0].name, 'exec_command');
});

test('B4 空输入不炸', () => {
  assert.deepStrictEqual(parseTextTurn(''), { text: '', reasoning: '', toolCalls: [] });
  assert.deepStrictEqual(parseTextTurn(null), { text: '', reasoning: '', toolCalls: [] });
});

// ── 两种 transport 产出同形状 ──
test('C1 native 和 legacy 的 ModelTurn 形状一致 (都有 text/reasoning/toolCalls)', () => {
  const a = parseNativeTurn({ choices: [{ message: { content: 'x', tool_calls: [] } }] }, false);
  const b = parseTextTurn('x');
  for (const key of ['text', 'reasoning', 'toolCalls']) {
    assert.ok(key in a && key in b, `ModelTurn 缺 ${key}`);
  }
  assert.strictEqual(a.text, b.text);
  assert.deepStrictEqual(a.toolCalls, b.toolCalls);
});

// ── 2026-12-17 补洞: native 的伪工具调用打捞不能丢 ──
test('D1 native 正文伪工具调用 → 打捞成 toolCalls + 剥掉原文标记', () => {
  const raw = { choices: [{ message: {
    content: '[调用工具: exec_command]<command>ls</command>',
    tool_calls: [],
  } }] };
  const t = parseNativeTurn(raw, false);
  assert.strictEqual(t.toolCalls.length, 1);
  assert.strictEqual(t.toolCalls[0].name, 'exec_command');
  assert.ok(!t.text.includes('调用工具'), '伪工具标记必须被剥掉, 不能留在正文');
});

// ── legacy 的正文剥法必须和旧路径同一个真源 (_stripPseudoToolMarkup) ──
test('D2 legacy 的中文伪调用/未闭合标记也要从 text 剥掉 (不只是 <tool>)', () => {
  const t = parseTextTurn('先查一下 [调用工具: exec_command]<command>ls -la</command>');
  assert.strictEqual(t.toolCalls.length, 1);
  assert.ok(!t.text.includes('调用工具'), '中文伪调用标记不许留在 text');
});

// ── encode 两半 (第 3 步合循环时可用) ──
test('E1 encodeAssistantTurn: native 写 tool_calls, text 不写 tool_calls', () => {
  const { encodeAssistantTurn } = require('../modules/j2_transport_adapter');
  const turn = { text: 'x', reasoning: '', toolCalls: [{ id: 'c1', name: 'read_file', params: { path: 'a' } }] };
  const mn = []; encodeAssistantTurn(mn, turn, 'native');
  assert.ok(Array.isArray(mn[0].tool_calls) && mn[0].tool_calls[0].function.name === 'read_file');
  const mt = []; encodeAssistantTurn(mt, turn, 'text');
  assert.strictEqual(mt[0].tool_calls, undefined);
});

test('E2 encodeToolResults: native 每个 id 一条; text 一个 user 块', () => {
  const { encodeToolResults } = require('../modules/j2_transport_adapter');
  const tcs = [{ id: 'c1', name: 'read_file', params: {} }];
  const res = new Map([['c1', { ok: true }]]);
  const mn = []; encodeToolResults(mn, tcs, res, 'native');
  assert.strictEqual(mn.length, 1);
  assert.strictEqual(mn[0].role, 'tool');
  assert.strictEqual(mn[0].tool_call_id, 'c1');
  const mt = []; encodeToolResults(mt, tcs, res, 'text');
  assert.strictEqual(mt.length, 1);
  assert.ok(mt[0].content.includes('<tool_result name="read_file">'));
});
