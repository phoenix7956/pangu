'use strict';
const test = require('node:test');
const assert = require('node:assert');
const enc = require('../gua_encoding');
const g = require('../../modules/gua_engine');

// 3 位串 → 八卦: 逐位对齐 (乾111 兑110 离101 震100 巽011 坎010 艮001 坤000)
test('3位串→八卦: 8 经卦逐位对齐', () => {
  const expect = { '111': '乾', '110': '兑', '101': '离', '100': '震', '011': '巽', '010': '坎', '001': '艮', '000': '坤' };
  for (const [bits, name] of Object.entries(expect)) {
    const r = enc.trigramFromBits(bits);
    assert.equal(r.ok, true, bits + ' 应有效');
    assert.equal(r.name, name, bits + ' 应转 ' + name);
  }
});

test('3位串→八卦: 无效位串拒收', () => {
  for (const bad of ['10', '1011', 'abc', '', '2', '0101', '101 ']) {
    assert.equal(enc.trigramFromBits(bad).ok, false, JSON.stringify(bad) + ' 应拒收');
  }
});

test('两个3位串→64卦: 8×8 覆盖 64 态 不重不漏', () => {
  const seen = new Set();
  let dup = 0;
  for (let u = 1; u <= 8; u++) for (let l = 1; l <= 8; l++) {
    const r = enc.fromTrigramBits(enc.BAGUA_CODE[u], enc.BAGUA_CODE[l]);
    assert.equal(r.ok, true, u + '/' + l + ' 组合应可转');
    if (seen.has(r.id)) dup++;
    seen.add(r.id);
  }
  assert.equal(seen.size, 64, '8×8 应覆盖 64 卦');
  assert.equal(dup, 0, '无重复卦');
});

test('castGua 位串路径: 模型给 3 位×2 → 64i 转 + 推理内核', () => {
  const c = g.castGua('测试', { trigrams: { upper: '111', lower: '000', moving: 3 }, now: new Date('2026-12-08T10:00:00+08:00') });
  assert.equal(c.gua_name, '否', '乾上坤下 = 否');
  assert.equal(c.method, '梅花易数·位串起卦 (模型 3 位 × 2)');
  assert.ok(c.infer && c.infer.ok, '推理内核应生效');
  assert.ok(c.transition && c.transition.ok, '384 转移应生效');
});

test('castGua 位串路径: 非法位串抛错', () => {
  assert.throws(() => g.castGua('测试', { trigrams: { upper: '12', lower: '00', moving: 1 }, now: new Date() }), /位串起卦失败/);
});
