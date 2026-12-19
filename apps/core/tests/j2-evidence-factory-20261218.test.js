'use strict';
// 拆分第9刀: j2_evidence.js 工厂的真行为单测 (不只是读源码)。
// 原 3 个嵌套 const 搬成工厂后, 行为必须逐字等价:
//   _evidenceText()    = 把 messages 全文 join('\n') (tool 结果也进证据面)
//   _hasWriteProof()   = toolsUsed 里出现过 write_file/file_edit/apply_patch 任一
//   _artifactAligned(t)= _hasWriteProof() && hasArtifactEvidence(t, _evidenceText())
const test = require('node:test');
const assert = require('node:assert/strict');
const { create } = require('../modules/j2_evidence');

test('证据面 = 全部消息全文 join, 含 tool 结果', () => {
  const msgs = [
    { role: 'user', content: '查 X' },
    { role: 'tool', content: '结果: 123 行' },
    { role: 'assistant', content: [{ type: 'text', text: '非字符串块' }] },
  ];
  const h = create(msgs, [], () => false);
  const ev = h._evidenceText();
  assert.ok(ev.includes('查 X') && ev.includes('结果: 123 行'), '字符串消息要进证据面');
  assert.ok(ev.includes('非字符串块'), '非字符串块要 JSON 化后进证据面');
});

test('写文件判据: 三个写工具任一即有写证据', () => {
  for (const t of ['write_file', 'file_edit', 'apply_patch']) {
    assert.equal(create([], [t], () => false)._hasWriteProof(), true, t + ' 应有写证据');
  }
  assert.equal(create([], ['read_file', 'search_files'], () => false)._hasWriteProof(), false,
    '只读工具不算写证据');
});

test('artifactAligned = 写证据 且 锚定 (两段都真才真)', () => {
  // 有写证据 + 锚定器返回 true → 对齐
  let ok = create([], ['write_file'], () => true)._artifactAligned('x');
  assert.equal(ok, true);
  // 有写证据但锚定器 false → 不对齐
  ok = create([], ['write_file'], () => false)._artifactAligned('x');
  assert.equal(ok, false);
  // 没写证据, 锚定器 true 也短成 false
  ok = create([], ['read_file'], () => true)._artifactAligned('x');
  assert.equal(ok, false);
});

test('锚定器拿到的是 _evidenceText() 全文 (不是被截断的)', () => {
  const msgs = [{ role: 'tool', content: '唯一锚点 ZZZ' }];
  let seenEv = null;
  const h = create(msgs, ['write_file'], (text, ev) => { seenEv = ev; return ev.includes('ZZZ'); });
  assert.equal(h._artifactAligned('x'), true);
  assert.ok(seenEv && seenEv.includes('ZZZ'), '锚定器必须拿到完整证据面');
});
