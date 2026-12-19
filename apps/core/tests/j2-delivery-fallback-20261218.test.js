'use strict';
// 拆分第12刀: j2_delivery_fallback.js 真行为单测。
const test = require('node:test');
const assert = require('node:assert/strict');
const df = require('../modules/j2_delivery_fallback');

test('userPaths: 提取 /Users/... 路径, 无则空', () => {
  // 用 /Users/you/ 占位符 (open-source-hygiene 放过的约定), 既测 /Users 前缀又不泄露本机真名。
  assert.deepEqual(df.userPaths('看 /Users/you/a.txt 和 /tmp/x'), ['/Users/you/a.txt']);
  assert.deepEqual(df.userPaths('没路径'), []);
});

test('userPathMissed: 点名路径全不在工具参数里 ⇒ true', () => {
  const up = ['/Users/you/a.txt'];
  const tcHit = df.toolCallText([{ args: { path: '/Users/you/a.txt' } }]);
  const tcMiss = df.toolCallText([{ args: { path: '/etc/passwd' } }]);
  assert.equal(df.userPathMissed(up, tcHit), false, '路径出现过不该 missed');
  assert.equal(df.userPathMissed(up, tcMiss), true, '路径没出现应 missed');
});

test('noSummaryFallback: 文案带 ⚠️ + 记账 + 两种 scope', () => {
  const log = [];
  const up = ['/Users/you/a.txt'];
  // missed=false → "已执行相关工具" 分支; 不传 reason ⇒ 记账走默认 'no_summary_fallback'
  const mkHit = df.noSummaryFallbackFactory((r) => log.push(r), up, false);
  const m1 = mkHit();
  assert.ok(m1.includes('⚠️') && m1.includes('已执行相关工具'), 'missed=false 走"已执行"文案');
  assert.deepEqual(log, ['no_summary_fallback']);
  // 显式传 reason ⇒ 记账用传入值
  log.length = 0;
  mkHit('custom_reason');
  assert.deepEqual(log, ['custom_reason']);
  // missed=true → "未确认工具是否访问了你指定的路径" 分支
  log.length = 0;
  const mkMiss = df.noSummaryFallbackFactory((r) => log.push(r), up, true);
  const m2 = mkMiss();
  assert.ok(m2.includes('未确认工具是否访问了你指定的路径') && m2.includes('/Users/you/a.txt'),
    'missed=true 应点名缺失路径');
});
