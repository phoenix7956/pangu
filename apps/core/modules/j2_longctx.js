'use strict';
/**
 * j2_longctx.js — j2_agent_loop 拆分第 24 刀 (2026-12-18)
 *
 * native 分支轮首的「长上下文自动降级」解析: 长历史 (msgs>=80) 本轮自动切池里
 * 最省模型扛最贵场景; 已降级过的模型记进 session 防横跳; 历史压回阈值下自动切回主模型。
 * 原 native 分支内联 ~15 行, 读 5 个循环局部 (deps/manualModelSelection/model/
 * messages.length/state + res/estimateInputTokens), 抽成工厂, 体逐字保留。
 *
 * 返回 _activeModel (本轮真用的模型), 调用点后续不变。
 */
function createLongctxResolve(ctx) {
  const { deps: _deps, manualModelSelection: _manualModelSelection, model,
    messages, state, res, estimateInputTokens } = ctx;
  return () => {
    let _activeModel = model;
    try {
      const _lcf = require('./longctx_fallback');
      const _cfg = (_deps && _deps._config) || {};
      const _resolved = _manualModelSelection
        ? { model, downgraded: false, reason: 'manual-model-selection' }
        : _lcf.resolveModel(_cfg, model, messages.length, state.longctxDowngraded || [], estimateInputTokens(messages));
      if (_resolved.downgraded) {
        state.longctxDowngraded = state.longctxDowngraded || [];
        if (!state.longctxDowngraded.includes(_resolved.model.id)) state.longctxDowngraded.push(_resolved.model.id);
        _activeModel = _resolved.model;
        console.log('[j2-longctx] 本轮 ' + model.id + ' → ' + _activeModel.id + ' (msgs=' + messages.length + ')');
        try { res.write('event: model_switch\ndata: ' + JSON.stringify({ from: model.id, to: _activeModel.id, reason: _resolved.reason }) + '\n\n'); } catch (_) {}
      } else {
        // 没降级 (msgs<80 或全都试过了) → 清掉降级记忆, 切回主模型
        if (state.longctxDowngraded && state.longctxDowngraded.length) state.longctxDowngraded = [];
      }
    } catch (_) { /* 降级逻辑挂了不影响主流程 */ }
    return _activeModel;
  };
}

module.exports = { createLongctxResolve };
