'use strict';
// 2026-12-17: j2 双循环合并 第3步前的结构守卫
//
// 第 3 步已把两个 for 合成 1 个 (native 分支 if (useNative) / legacy 分支 else)。
// 结构守卫:
//   ① j2_agent_loop.js 里恰好 1 个 `for (let round` (合成后; 多出来一个说明有第三份主循环)
//   ② useNative 只允许出现在: 定义行 + executionPath 派生 + 分支选择
//   ③ PANGU_J2_TRANSPORT 开关必须还在 (第 0 步加的, 合循环后删它 = 回不到强制 legacy)
//   ④ j2_transport_adapter / j2_tool_pipeline 两个模块必须存在 (第 1/2 步抽的, 没被误删)
// 第 3 步做完后这条已改成「恰好 1 个 for (let round」。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const LOOP = path.join(__dirname, '..', 'modules', 'j2_agent_loop.js');
const src = fs.readFileSync(LOOP, 'utf8');

test('S1 j2_agent_loop 里恰好 1 个 for (let round (第 3 步合成)', () => {
  const count = (src.match(/for\s*\(\s*let\s+round\s*=/g) || []).length;
  assert.strictEqual(count, 1,
    `for (let round 出现 ${count} 次 — 第 3 步合循环后该是 1。多出来一个说明有第三份主循环`);
});

test('S2 useNative 只出现在合法位置 (定义 + executionPath + 分支选择)', () => {
  // 把注释行去掉再数 (注释里 useNative 出现次数不可控)
  const noComments = src
    .replace(/\/\/[^\n]*/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  const uses = (noComments.match(/\buseNative\b/g) || []).length;
  // 定义 1 + executionPath 1 + 外层 if(useNative) 1 + 内层 if(useNative) 1 +
  // spinGuard.domainRuleNeedsEvidence 1 + 若干分支 = 上限放宽到 15, 下限必须 >= 5
  assert.ok(uses >= 5, `useNative 在去注释源码里只出现 ${uses} 次 — 少于下限说明被删了`);
  assert.ok(uses <= 15, `useNative 在去注释源码里出现 ${uses} 次 — 超上限, 有分支该抽到 transport adapter 里`);
});

test('S3 PANGU_J2_TRANSPORT 开关还在 (第 0 步加的, 合并后删它 = 回不到强制 legacy)', () => {
  assert.ok(src.includes('PANGU_J2_TRANSPORT'), '强制 transport 开关被删了 — legacy 又测不到了');
});

test('S4 j2_transport_adapter / j2_tool_pipeline 模块存在 (第 1/2 步抽的, 没被误删)', () => {
  for (const m of ['j2_transport_adapter.js', 'j2_tool_pipeline.js']) {
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'modules', m)),
      m + ' 不存在 — 第 1/2 步抽的模块被删了, 合并进度回退了');
  }
});

test('S5 轮首压缩预检已抽成共享 _roundCompactionPreflight, 两个分支各调一次', () => {
  // 拆分第20刀: 体搬进 j2_round.js (createRoundCompactionPreflight), 主循环按名 build。
  const round = fs.readFileSync(path.join(__dirname, '..', 'modules', 'j2_round.js'), 'utf8');
  assert.ok(round.includes('function createRoundCompactionPreflight('),
    'j2_round 丢了压缩预检工厂 (压缩预检又分叉了)');
  assert.ok(src.includes('_roundCompactionPreflight = _roundPreludeFactory.createRoundCompactionPreflight({'),
    '主循环没按名 build 共享压缩预检');
  const activeLines = src.split('\n').filter(l => !l.trim().startsWith('//'));
  assert.ok(activeLines.some(l => l.includes('await _roundCompactionPreflight(false)')), 'native 分支没调共享压缩预检 (注释不算)');
  assert.ok(activeLines.some(l => l.includes('await _roundCompactionPreflight(true)')), 'legacy 分支没调共享压缩预检 (注释不算)');
});
