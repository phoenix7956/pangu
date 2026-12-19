'use strict';
/**
 * j2_grounding.js — j2_agent_loop 拆分第 2 刀 (2026-12-18)
 *
 * 接地证据收集器 + 排盘证据收集器。搬出前逐字核过原实现:
 *   - _collectEvidence: native 塞 {tc,execResult} / legacy 塞 {ok,result} 两种形状
 *   - _GROUNDING_MAX_RESULTS / _GROUNDING_MAX_CHARS: 上限 24 条 / 60000 字
 *   - _recordChartEvidence: 只收 bazi_calc
 * 三者都是**收集器** (收数据), 不做判定 — 判定在 grounding_check.check (只读, 不搬)。
 * 搬出来零行为变化: 原实现里的数组/常量/函数逐字保留, 只是挪个文件。
 *
 * 用法 (j2_agent_loop 顶部):
 *   const { createGroundingCollector, createChartCollector } = require('./j2_grounding');
 *   const _grounding = createGroundingCollector();   // 替代原 _groundingEvidence + _collectEvidence
 *   const _chart = createChartCollector();            // 替代原 _chartEvidence + _recordChartEvidence
 */

const _GROUNDING_MAX_RESULTS = 24;
const _GROUNDING_MAX_CHARS = 60000;

function createGroundingCollector() {
  const evidence = [];
  const collect = (results) => {
    for (const tr of (results || [])) {
      if (!tr) continue;
      // native 路径塞的是 {tc, execResult}, legacy 路径塞的是 {ok, result} —— 两种形状都要收。
      const src = tr.tc ? (tr.execResult || {}) : tr;
      if (!src || src.ok === false) continue;      // 失败结果不算证据
      let body = '';
      // 盘古工具的成功载荷字段是 **data** (不是 result):
      //   return { ok: true, data: { task_id, status, ... } }
      // 只认 result 的话, 证据永远是空的 —— 接上了、事件也发了, 但
      // evidence_chars 恒为 0, 等于整套校验在空转 (现场 gc-verify-2 踩过)。
      if (typeof src.data === 'string') body = src.data;
      else if (src.data !== undefined) { try { body = JSON.stringify(src.data); } catch (_) { body = String(src.data); } }
      if (!body && typeof src.result === 'string') body = src.result;
      else if (!body && src.result !== undefined) { try { body = JSON.stringify(src.result); } catch (_) { body = String(src.result); } }
      if (!body) body = String(src.text || src.content || '');
      if (!body) continue;
      evidence.push({ ok: true, result: body });
    }
    while (evidence.length > _GROUNDING_MAX_RESULTS) evidence.shift();
    let total = 0;
    for (const e of evidence) total += String(e.result || '').length;
    while (total > _GROUNDING_MAX_CHARS && evidence.length > 1) {
      total -= String(evidence.shift().result || '').length;
    }
  };
  const checkGrounding = (text) => {
    try {
      const _g = require('./grounding_check').check(String(text || ''), evidence);
      return _g;
    } catch (_) { return null; } // 接地核查异常不阻断结算
  };
  return { evidence, collect, checkGrounding, maxResults: _GROUNDING_MAX_RESULTS, maxChars: _GROUNDING_MAX_CHARS };
}

function createChartCollector() {
  const chartEvidence = [];
  const record = (name, result) => {
    if (name !== 'bazi_calc' || !result || typeof result !== 'object') return;
    chartEvidence.push({ name, ok: result.ok === true, result });
  };
  return { evidence: chartEvidence, record };
}


// 拆分第18刀: 接地核查 emit 工厂。原主循环 _emitGrounding (trace, text) => { ... },
// 唯一真自由变量是 _grounding (collector, 由 createGroundingCollector 造)。
// 抽成工厂: createEmitGrounding(grounding) → (trace, text), 体逐字保留。
function createEmitGrounding(grounding) {
  return (trace, text) => {
    if (!trace || typeof trace.event !== 'function') return;
    try {
      const _g = grounding.checkGrounding(text);
      if (!_g) return;   // 接地核查异常不阻断结算 (与原 catch (_) 行为一致)
      if (_g.total > 0) {
        for (const _c of _g.ungrounded.slice(0, 30)) {
          trace.claim({ text: '未接地断言: ' + _c.raw, kind: _c.kind, grounded: false });
        }
        trace.event('grounding', {
          total_claims: _g.total,
          grounded: _g.grounded,
          ungrounded: _g.ungrounded_count,
          grounded_ratio: Number(_g.grounded_ratio.toFixed(3)),
          evidence_chars: _g.evidence_chars,
          has_evidence: _g.evidence_chars > 0,
          fabricated_signal: _g.evidence_chars === 0 && _g.total > 0,
        });
      }
    } catch (_) { /* 接地核查异常不阻断结算 */ }
  };
}

module.exports = { createGroundingCollector, createChartCollector, createEmitGrounding, _GROUNDING_MAX_RESULTS, _GROUNDING_MAX_CHARS };
