'use strict';
/**
 * j2_round.js — j2_agent_loop 拆分第 10 刀 (2026-12-18)
 *
 * 主循环体里最干净的一个「轮首公共动作」: native/legacy 两个分支轮首都跑,
 * 以前各写一遍。抽成工厂, 依赖 3 个纯数据 (sessionId 字符串 / messages 数组 /
 * _GAR_MARK 常量), 零副作用 (clearStopPoint + 重复注入报警, 都包在 try/catch 里)。
 */

/**
 * 主循环 build 一次:
 *   const _roundPrelude = createRoundPrelude(_sessionId, messages, _GAR_MARK);
 * 签名与原嵌套 const 逐字一致 (无参, 返回 undefined)。
 */
function createRoundPrelude(sessionId, messages, GAR_MARK) {
  // native/legacy 两个分支轮首都跑这段, 以前各写一遍 (native 2199 / legacy 4533)。
  return () => {
    try { require('./stop_point').clearStopPoint(sessionId); } catch (_) {}
    try {
      let _n = 0;
      for (const _m of messages) if (_m && typeof _m.content === 'string' && _m.content.indexOf(GAR_MARK) === 0) _n++;
      if (_n > 1) console.warn('[j2] GAR_DUP_WARNING: 全局铁律在 messages 里重复 ' + _n + ' 份, 提示词白白变大');
    } catch (_) {}
  };
}

module.exports = { createRoundPrelude };

/**
 * 拆分第20刀: 轮首压缩预检 _roundCompactionPreflight (原生/legacy 两分支轮循环前各跑一次)。
 *
 * 它读 9 个循环局部, 全部走「工厂 ctx」收:
 *   - sessionId  (原 _sessionId)
 *   - messagesRef({v}) — 原 `messages = result.compactedMessages` 是给循环局部重赋值,
 *     抽到本文件后改不动外层 let, 用可变引用 {v} 回写, 语义逐字等价。
 *   - compactor  (原 _compactor, 模块级)
 *   - forceCompactQueue (原 _forceCompactQueue, 模块级)
 *   - roundsGetter() — 原 `rounds` (循环内 ++)
 *   - deps / opts / res
 * 两个分支的口径差 (legacy: rounds>1 / ctx 兜底 128000 / shouldCompact 不传 options;
 * native: (rounds>1||队列空) / ctx 无默认 / 传 tokenRatio) 由调用点的 legacy 参数决定,
 * 体逐字保留, 零行为变化。
 */
function createRoundCompactionPreflight(ctx) {
  const { sessionId: _scSessionId, messagesRef, compactor: _compactor,
    forceCompactQueue: _forceCompactQueue, roundsGetter, deps: _deps, opts, res } = ctx;
  return async (legacy) => {
    try { _compactor.register(_scSessionId, messagesRef.v); } catch (_) {}
    const _compactTokenRatio = parseFloat(process.env.PANGU_COMPACT_TOKEN_RATIO || '0.8');
    let _modelCtxLength = null;
    try {
      const _m = (opts && opts.model) || (_deps && typeof _deps.getCurrentModel === 'function' ? _deps.getCurrentModel() : null);
      if (_m && Number.isFinite(_m.context_length)) _modelCtxLength = _m.context_length;
      else if (_deps && typeof _deps.getModelContextLength === 'function') {
        const _mid = _m && _m.id;
        if (_mid) _modelCtxLength = _deps.getModelContextLength(_m || { id: _mid });
        else if (legacy && _m) _modelCtxLength = _deps.getModelContextLength(_m);
      }
    } catch (_) {}
    const _ctxForHit = legacy ? (_modelCtxLength || 128000) : _modelCtxLength;
    const _hardCompactHit = _ctxForHit && _compactor.sessions.get(_scSessionId)
      && ((_compactor.sessions.get(_scSessionId).tokenCount || 0) >= Math.floor(_ctxForHit * 0.8));
    const _should = legacy
      ? (roundsGetter() > 1 && (_compactor.shouldCompact(_scSessionId) || _hardCompactHit))
      : ((roundsGetter() > 1 || _forceCompactQueue.size === 0) && (_compactor.shouldCompact(_scSessionId, { modelContextLength: _modelCtxLength, tokenRatio: _compactTokenRatio }) || _hardCompactHit));
    if (_should && messagesRef.v.length > 10) {
      try {
        const before = messagesRef.v.length;
        const result = await _compactor.compact(_scSessionId);
        if (result && result.compactedMessages) {
          messagesRef.v = result.compactedMessages;
          console.log(`[session-compaction] ${_scSessionId}: ${before} -> ${messagesRef.v.length} msgs, ratio ${result.compactRatio}`);
          try { res.write('event: compaction\ndata: ' + JSON.stringify({
            from: before,
            to: messagesRef.v.length,
            summary_chars: (result.summary && typeof result.summary === 'string') ? result.summary.length : (result.summary ? JSON.stringify(result.summary).length : 0),
          }) + '\n\n'); } catch (_) {}
        }
      } catch (e) { console.warn('[session-compaction] compact failed:', e.message); }
    }
  };
}

module.exports = { createRoundPrelude, createRoundCompactionPreflight };
