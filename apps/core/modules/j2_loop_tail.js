'use strict';
/**
 * j2_loop_tail.js — j2_agent_loop 拆分第 1 刀 (2026-12-18)
 *
 * 把主循环末尾 4 个自包含顶层函数搬出来:
 *   _buildSilentFailureMsg   (rounds/tools/plan → 静默失败文案)
 *   _objectiveWorkRemaining  (读 plan_state + task_checkpoint → 客观剩余判定)
 *   _objectiveGateOpen       (上面结果的闸门)
 *   _partitionFreshCalls     (fresh/duplicate 工具调用切分, 跨轮去重闸)
 * 全是纯判定 + 只读 plan_state/task_checkpoint/task_ledger, 不碰 res/messages/循环局部
 * 变量 —— 逐字从 j2_agent_loop.js 搬来, 零行为变化, 主循环按名字 require 回来。
 *
 * j2_agent_loop.js 的 module.exports 保留这 4 个键 (下游 j2_dispatcher 等在读),
 * 只是实现挪到这里。_stableStringify / _READONLY_REPEAT_OK 跟函数绑定, 一起搬。
 */

// 只读工具白名单 —— _partitionFreshCalls 的豁免集 (跨轮重复只读调用不算空转)。
const _READONLY_REPEAT_OK = new Set([
  'read_file', 'list_directory', 'file_find', 'file_grep',
  'memory_search', 'session_recall', 'search_files',
]);

// 稳定序列化 —— 跟 _stableStringify 的调用点 (tc.name + '|' + key) 配套。
// 逐字搬自 j2_agent_loop.js:6232 原实现 (排序键, 不依赖对象插入序)。
function _stableStringify(obj) {
  if (obj === undefined || obj === null) return 'null';
  if (typeof obj !== 'object') return JSON.stringify(obj);
  if (Array.isArray(obj)) return '[' + obj.map(_stableStringify).join(',') + ']';
  const _keys = Object.keys(obj).sort();
  return '{' + _keys.map(k => JSON.stringify(k) + ':' + _stableStringify(obj[k])).join(',') + '}';
}

function _buildSilentFailureMsg(rounds, toolsUsed, planSnapshot) {
  const pSteps = (planSnapshot && planSnapshot.steps) || [];
  const pDone = pSteps.filter(x => x.status === 'done').length;
  const pTotal = pSteps.length;
  const stuckStep = pSteps.find(x => x.status === 'doing' || x.status === 'pending') || null;
  const tools = toolsUsed;  // 调用点始终传数组 (effectiveRealToolsCalled), 不要多一道承不到的兜底
  const hasProgress = tools.length > 0 || (pTotal > 0 && pDone > 0);

  const msg = '⚠️ [Silent Failure / 本轮未收口] 我跑了 ' + rounds + ' 轮没调 task_done'
    + (hasProgress
      ? ', 但进度已落盘 — 不是任务死了, 是这一轮到顶了。\n'
      : ' —— 这一轮**什么都没产出**(没调任何工具, 也没有 plan 进度), 不是任务做不完。\n')
    + (pTotal ? '进度: ' + pDone + '/' + pTotal + ' 步完成' + (stuckStep ? ', 卡在「' + stuckStep.title + '」' : '') + '\n' : '')
    + '已做工具: ' + tools.length + ' (' + (tools.slice(0, 6).join(', ') || '无') + ')\n\n'
    + (hasProgress
      ? '怎么继续 (别重发整个任务, 会从头烧):\n' +
        '  · 直接说「继续」/「继续消化」— 自动断点续跑, 接在卡住那步上\n' +
        '  · 或开新对话 — 本轮断点已写进会话 checkpoint(返回后紧跟着保存), 不用重发旧历史'
      : '怎么继续 (这一轮没产出, 重发不会丢任何进度):\n' +
        '  · 把任务原话重发一遍即可 — 没有产出待保留\n' +
        '  · 若反复如此 — 多半是模型这轮没给出任何动作, 可在「设置」换个模型再试');
  return { msg, hasProgress };
}

function _objectiveWorkRemaining(sid, opts) {
  const invocationStartedAt = Number((opts && opts.invocationStartedAt) || 0);
  let pending = [];
  let hasPlan = false;
  try {
    const pl = require('./plan_state').loadPlan(sid);
    const steps = pl ? (pl.steps || []) : [];
    hasPlan = steps.length > 0;
    pending = steps.filter(s => s.status === 'pending' || s.status === 'doing');
  } catch (_) {}
  let cp = {};
  try { cp = require('./task_checkpoint').loadTaskCheckpoint(sid) || {}; } catch (_) {}
  let selfAuthored = false;
  try {
    const cpAt = cp && cp.updated_at ? Date.parse(cp.updated_at) : 0;
    selfAuthored = !!(invocationStartedAt && cpAt && cpAt >= invocationStartedAt);
  } catch (_) { selfAuthored = false; }
  // 用 !! 收口: cp.goal 是字符串, && 链会把它原样透传出去, 于是 hasActiveTask
  // 有时是 '' 有时是 true —— 字段说是布尔就必须是布尔, 调用方不该替它做类型判断。
  const hasActiveTask = !!(pending.length === 0 && cp.status === 'active' && cp.goal);
  return {
    pending: pending.length, hasActiveTask,
    remaining: pending.length > 0 || hasActiveTask,
    selfAuthored, hasPlan,
  };
}

function _objectiveGateOpen(obj) {
  if (!obj || !obj.remaining) return false;
  return !!(obj.pending > 0 || obj.hasPlan || !obj.selfAuthored);
}

function _partitionFreshCalls(toolCalls, counters, limit) {
  const fresh = [];
  const duplicates = [];
  for (const tc of (Array.isArray(toolCalls) ? toolCalls : [])) {
    const key = tc.name + '|' + _stableStringify(tc.params || {});
    const seen = (counters && typeof counters.get === 'function' ? counters.get(key) : 0) || 0;
    if (seen >= limit && !_READONLY_REPEAT_OK.has(tc.name)) {
      duplicates.push({ tc, key, seen });
    } else {
      fresh.push(tc);
    }
  }
  return { fresh, duplicates };
}


// 2026-12-18 拆分第3刀: plan 标志复位 — task_done/abort/fountain/maxRounds 4 处都调,
// 自包含 (只读 state.planState), 逐字搬出。
function _resetPlanFlags(state) {
  if (!state || !state.planState) return;
  state.planState.pendingPlan = null;
  state.planState.approved = false;
  state.planState.rejected = false;
  state.planState.plan_failed = false;
  state.planState.startedAt = Date.now();
}

module.exports = {
  _buildSilentFailureMsg,
  _objectiveWorkRemaining,
  _objectiveGateOpen,
  _partitionFreshCalls,
  _stableStringify,
  _READONLY_REPEAT_OK,
  _resetPlanFlags,
};
