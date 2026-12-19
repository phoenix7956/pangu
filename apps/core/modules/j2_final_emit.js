'use strict';
/**
 * j2_final_emit.js — j2_agent_loop 拆分第 16 刀 (2026-12-18)
 *
 * 主循环体「最终答复出口」emitFinalOnce (39 行, 4 个调用点): 把模型最终文本
 * 做**确定性**连续性还原 (接回被腰斩的开头) + 剥 think/特殊 token + 屏上发
 * final 事件 (带 replace 位) + 记进 session 容器。全请求只发一次。
 *
 * 它读写 2 个可变局部 (finalEmitted / emittedFinalText) + 读 2 个只读标志
 * (_continuityMerged / _internalMarkerStripped, 由 _applyContinuity 维护)。
 * 抽成句柄工厂, 可变状态收进 state 句柄, 只读标志经 getter 传入:
 *   const st = _finalEmitState();                 // { emitted, text }
 *   const emitFinalOnce = createFinalEmitter(st, { res, _sessionId, _applyContinuity,
 *                                                  isMerged, isMarkerStripped, j2Helpers });
 *   落盘调用点读 st.text (等价原 emittedFinalText)。
 * 体逐字摘自原函数 (L611-649), 仅把 2 个可变局部换成 st / 2 个只读标志换 getter。
 */

// j2Helpers 在模块级 require (与主文件同一份), 工厂体内用 _stripSpecialTokens。
const j2Helpers = require('./j2_helpers');

function _finalEmitState() { return { emitted: false, text: '' }; }

function createFinalEmitter(st, ctx) {
  const { res, _sessionId, _applyContinuity, isMerged, isMarkerStripped } = ctx;
  return (t) => {
    if (st.emitted || !t) return;
    st.emitted = true;
    // 2026-10-24 (第 75 批): 答复连续性还原 —— 把被砍掉的开头接回去 (确定性保证)。
    const clean = j2Helpers._stripSpecialTokens(String(_applyContinuity(t)).replace(/think[\s\S]*?<\/think>\s*/g, '').replace(/think[\s\S]*$/g, '')).trim();
    if (clean) {
      st.text = clean;   // ← 屏上发什么, 盘上就存什么
      _emitFinal(res, clean, { replace: isMerged() || isMarkerStripped() });
      try {
        const _sc = require('./session_container').getContainer();
        _sc.appendTurn(_sessionId, 'assistant', clean);
      } catch (_) {}
    }
  };
}

// _emitFinal 由主循环注入? 不 —— 它是 j2_loop_shared 导出, 主文件 L166 解构。
// 这里直接 require 同一份 (共享单例, 行为零变化)。
const { _emitFinal } = (() => {
  try { return require('./j2_loop_shared'); } catch (_) { return { _emitFinal: () => {} }; }
})();

module.exports = { _finalEmitState, createFinalEmitter };
