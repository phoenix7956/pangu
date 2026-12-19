'use strict';
/**
 * j2_compact.js — j2_agent_loop 拆分第 7 刀 (2026-12-18)
 *
 * 逐字搬出「自动/手动压缩 + 模型失败记账」这一族 (原主文件 L68-228):
 *   _estimateInputTokens     消息数组 → 估算 token (3 char/token, 纯函数)
 *   _getSessionInputTokens   从共享 _j2SessionStates 读累计输入 token
 *   _autoCompactWatchdogTick 空闲会话扫描 → 入队强压 + gc (由主文件 timer 调)
 *   requestForceCompact      HTTP /api/pangu/admin/compact-queue 手动入队
 *   forceCompactSessionNow   当场压 + 落盘 (session_store + _compactor)
 *   forceCompactSession      对外入口: 先当场压, 压不了才入队
 *   listForceCompactQueue    查队
 *   _recordModelFailure      模型失败 push 进 smart_router 黑名单
 *
 * 依赖接缝 (init() 注入, 全部是主文件里已存在的模块级单例, 共享同一份状态):
 *   _sessionContainer  会话容器 (watchdogTick / requestForceCompact / gc / getLastRoundAt / listCompactQueue)
 *   _compactor         createCompactor 实例 (forceCompactSessionNow 用它当场压)
 *   _smartRouter       smart_router (模型失败记账; 可为 null)
 *   _j2SessionStates   主循环的 session 状态 Map (_getSessionInputTokens 读它)
 * 函数体逐字摘自原文件 (机器抽取), 零行为变化。
 */

let _sessionContainer = null;
let _forceCompactQueue = null;   // 原主文件 L60: _sessionContainer._compactQueue 的引用, 供 listForceCompactQueue
let _compactor = null;
let _smartRouter = null;
let _j2SessionStates = null;

/**
 * 主文件加载时调一次 (在 _sessionContainer / _compactor / _smartRouter 都建好之后):
 * 把这 4 个模块级单例注入进来。_j2SessionStates 必须传主文件那个 Map 本体,
 * 因为 _getSessionInputTokens 要读主循环写进去的 inputTokensAccum。
 */
function init(deps) {
  const o = deps || {};
  if (o._sessionContainer) _sessionContainer = o._sessionContainer;
  if (o._forceCompactQueue) _forceCompactQueue = o._forceCompactQueue;
  if (o._compactor) _compactor = o._compactor;
  if (o._smartRouter !== undefined) _smartRouter = o._smartRouter;
  if (o._j2SessionStates) _j2SessionStates = o._j2SessionStates;
}

// ============================================================
// 以下为原主文件 L68-228 逐字搬出 (接缝仅替换为上面注入的名字)
// ============================================================

function _estimateInputTokens(msgs) {
  if (!Array.isArray(msgs)) return 0;
  let chars = 0;
  for (const m of msgs) {
    if (typeof m.content === 'string') chars += m.content.length;
    else if (Array.isArray(m.content)) for (const b of m.content) if (typeof b.text === 'string') chars += b.text.length;
    if (m.tool_calls) chars += JSON.stringify(m.tool_calls).length;
  }
  return Math.ceil(chars / 3);
}


function _getSessionInputTokens(sessionId) {
  try {
    const _ss = _j2SessionStates.get(sessionId);
    return (_ss && _ss.inputTokensAccum) || 0;
  } catch (_) { return 0; }
}

function _autoCompactWatchdogTick() {
  // §0.63: container 接管去重/限频/上限, watchdog 只负责调度
  const idleMs = parseInt(process.env.PANGU_COMPACT_IDLE_MS || String(15 * 60 * 1000), 10);
  const idleSids = _sessionContainer.watchdogTick(idleMs);
  for (const sid of idleSids) {
    const r = _sessionContainer.requestForceCompact(sid);
    if (r.queued) {
      try { require('./budget').resetRoundsAfterCompaction(sid); } catch (_) {}
      console.warn('[j2-auto-compact] §0.33 idle, queued force-compact for', sid, '(attempts=' + r.attempts + '/3)');
    }
  }
  const cleaned = _sessionContainer.gc();
  if (cleaned > 0) console.log('[j2-gc] §0.63 cleaned', cleaned, 'idle sessions');
}

function requestForceCompact(sessionId) {
  if (!sessionId) return { ok: false, error: 'NO_SESSION_ID' };
  // §0.63: container 处理去重/限频/上限, 主循环只 wrap 一下 + reset budget
  const r = _sessionContainer.requestForceCompact(sessionId);
  let bReset = null;
  if (r.queued) {
    try {
      const budget = require('./budget');
      if (budget && typeof budget.resetRoundsAfterCompaction === 'function') {
        bReset = budget.resetRoundsAfterCompaction(sessionId);
      }
    } catch (_) { /* budget 模块缺时忽略 */ }
  }
  return { ok: true, queued: r.queued, reason: r.reason || null, session_id: sessionId, budget_reset: bReset };
}

async function forceCompactSessionNow(sessionId) {
  const store = require('./session_store');
  let sr = null;
  try { sr = await store.sessionLoad({ session_id: sessionId }); } catch (_) { sr = null; }
  if (!sr || !sr.ok || !sr.result) return { ok: false, reason: 'not_persisted' };
  const rec = sr.result;
  const msgs = Array.isArray(rec.messages) ? rec.messages : [];
  if (msgs.length < 2) return { ok: false, reason: 'too_short', from: msgs.length, to: msgs.length };
  let r = null;
  try {
    _compactor.register(sessionId, msgs);
    r = await _compactor.compact(sessionId);
  } catch (e) {
    return { ok: false, reason: 'compact_failed', error: e.message, from: msgs.length, to: msgs.length };
  }
  const out = r && r.compactedMessages;
  if (!Array.isArray(out) || out.length === 0) {
    return { ok: false, reason: 'compact_produced_nothing', from: msgs.length, to: msgs.length };
  }
  try {
    // spread 整个已落盘记录再只换 messages —— serializeSession 是从 args 逐字段取的,
    // 只传 {session_id, messages} 会把 plan_state / state / compaction_summary 全抹成默认值,
    // 断点续跑和 checkpoint 就跟着废了。
    await store.sessionSave(Object.assign({}, rec, {
      session_id: sessionId,
      messages: out,
      compaction_summary: (r.summary && typeof r.summary === 'string') ? r.summary : (rec.compaction_summary || ''),
    }));
  } catch (e) {
    return { ok: false, reason: 'persist_failed', error: e.message, from: msgs.length, to: msgs.length };
  }
  return { ok: true, mode: 'inline', from: msgs.length, to: out.length, ratio: r.compactRatio };
}

async function forceCompactSession(sessionId) {
  if (!sessionId) return { ok: false, error: 'NO_SESSION_ID' };
  let bReset = null;
  const _resetBudget = () => {
    try {
      const budget = require('./budget');
      if (budget && typeof budget.resetRoundsAfterCompaction === 'function') {
        bReset = budget.resetRoundsAfterCompaction(sessionId);
      }
    } catch (_) { /* budget 模块缺时忽略 */ }
  };
  const inline = await forceCompactSessionNow(sessionId);
  if (inline.ok) {
    _resetBudget();
    return Object.assign({ session_id: sessionId, budget_reset: bReset }, inline);
  }
  // 当场压不了, 只有**容器里确实认识这个 session** 时才值得排队 —— 排队是给
  // "它下一次进主循环时顺手压掉" 用的。一个压根不存在的 session id 排进队列,
  // 永远不会有人来消费, 白占一个 Set 条目, 还会白拿一份 round budget。
  // (实测踩过: POST 一个乱写的 session_id → {"ok":true,"queued":true} + budget_reset,
  //  之后它就永远躺在 /api/pangu/admin/compact-queue 里。)
  let _known = false;
  try {
    _known = !!(typeof _sessionContainer.getLastRoundAt === 'function' && _sessionContainer.getLastRoundAt(sessionId))
      || (Array.isArray(_sessionContainer.listCompactQueue()) && _sessionContainer.listCompactQueue().includes(sessionId));
  } catch (_) { _known = false; }
  if (!_known) {
    return {
      ok: false,
      session_id: sessionId,
      queued: false,
      mode: 'rejected',
      reason: inline.reason || 'unknown_session',
      note: '磁盘上没有这个 session, 容器也不认识它 —— 无从压缩, 不入队也不发预算。请确认 session_id 是否写错。',
      budget_reset: null,
    };
  }
  // 磁盘上没有 → 退回排队。必须说清楚这是「排队」, 不是「已压缩」。
  const r = _sessionContainer.requestForceCompact(sessionId);
  if (r.queued) _resetBudget();
  return {
    ok: false,
    session_id: sessionId,
    queued: r.queued,
    mode: 'queued',
    reason: r.reason || inline.reason || null,
    note: inline.reason === 'not_persisted'
      ? '该 session 不在磁盘上, 无法当场压缩; 已排队等它下一次进主循环 (主 session 走 dispatcher, 不会进那个循环)'
      : ('当场压缩未成功 (' + inline.reason + '), 已退回排队'),
    budget_reset: bReset,
  };
}

function listForceCompactQueue() { return Array.from(_forceCompactQueue); }

function _recordModelFailure(modelId) {
  try { if (_smartRouter && _smartRouter._recordRecentFail) _smartRouter._recordRecentFail(modelId); } catch (_) {}
}

module.exports = {
  init,
  _estimateInputTokens,
  _getSessionInputTokens,
  _autoCompactWatchdogTick,
  requestForceCompact,
  forceCompactSessionNow,
  forceCompactSession,
  listForceCompactQueue,
  _recordModelFailure,
};
