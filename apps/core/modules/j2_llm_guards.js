'use strict';
/**
 * j2_llm_guards.js — j2_agent_loop 拆分第 6 刀 (2026-12-18)
 *
 * 逐字搬出 5 个顶层函数 + 1 个常量 (原 j2_agent_loop.js 主循环函数体**之外**):
 *   _recordLLMPhaseTiming   LLM 阶段计时, 追加进 run_trace 的本次 trace
 *   _callLLMWithTimeout     按模型解析单轮超时, Promise.race 熔断 + 超时记账
 *   _forceToolSummaryReport 「调了工具但只嘴说」的强制总结收口
 *   _makeRoleDenyGuard      角色拦截计数与换路文案 (纯工厂, 可单测)
 *   _fitToolResult          工具结果按额度裁剪, 保持 JSON 合法 + 留截断标记
 *   TOOL_RESULT_MAX_CHARS   额度真源在 run_trace, 这里再导出
 *
 * 依赖接缝 (函数体逐字摘自原文件, 只有 2 处接缝):
 *   1. _callLLMWithTimeout 原用主文件模块级 _deps._callLLMForAgent ——
 *      改成 init({ _callLLMForAgent }) 注入, 主文件 init 之后调一次。
 *   2. 原调用点传的 `_resolveRoundTimeoutMs` 本来就来自 j2_loop_shared
 *      (主文件 L483 的解构), 行为不变。
 * 零行为变化: 主循环按原名 require 回来用。
 */

let _callLLMForAgent = null;
let _resolveRoundTimeoutMs = null;

/**
 * 主文件 init(deps) 之后调一次, 注入两个原本靠主文件模块级作用域的名字:
 *   _callLLMForAgent        原 _deps._callLLMForAgent 的真身
 *   _resolveRoundTimeoutMs  原 j2_loop_shared 解构进主文件的同名函数
 */
function init(deps) {
  if (!deps) return;
  if (deps._callLLMForAgent) _callLLMForAgent = deps._callLLMForAgent;
  if (deps._resolveRoundTimeoutMs) _resolveRoundTimeoutMs = deps._resolveRoundTimeoutMs;
}


function _recordLLMPhaseTiming(opts, tStart, ttft) {
  try {
    const sid = opts && opts.sessionId;
    if (!sid) return;
    // 2026-10-14: 不再每次调用开一个 llm_phase 文件 (现场散成 43 个碎片),
    // 改成往"本次请求"那条 trace 里追加 —— 一次对话一条, 事后能按 root 汇总。
    const rt = require('./run_trace');
    const tr = rt.getSessionTrace(sid);
    if (!tr) return;
    tr.event('llm_timing', {
      total_ms: Date.now() - tStart,
      ttft_ms: ttft == null ? null : ttft,
      round: opts && opts.round != null ? opts.round : null,
      role: (opts && opts.role) || 'main',
    });
  } catch (_) {}
}

async function _callLLMWithTimeout(messages, model, toolsSchema, opts) {
  const _llm = _callLLMForAgent;  // 拆分第6刀接缝: 原 _deps._callLLMForAgent, 改由 init() 注入
  const _roundTimeoutMs = _resolveRoundTimeoutMs(model);
  // 2026-10-14 分段计时: 截图里"agent 自报 11.9s 但 UI 显示 42s, 响应栏空白"这个现象
  // 一直没法归因, 因为**全仓 14 处计时字段全是 durationMs, ttft / firstTokenMs /
  // responseMs 这三个指标根本不存在** —— 不是没记上, 是这个度量从来没被采集过。
  // 在 LLM 调用这一层埋点: 首 token 时间 (onText 第一次触发) + 本次调用总耗时,
  // 以后 UI 那个 42s 就能拆成"真耗时"还是"中间空转"。
  const _tStart = Date.now();
  let _ttft = null;
  const _probe = (opts && typeof opts.onText === 'function')
    ? function () {
        if (_ttft === null) _ttft = Date.now() - _tStart;
        return opts.onText.apply(this, arguments);
      }
    : null;
  const _optsProbed = _probe ? Object.assign({}, opts, { onText: _probe }) : opts;
  const _callPromise = _llm(messages, model, toolsSchema, _optsProbed);  // 2026-08-02: opts 透传 (onText 流式)
  let _timer;
  const _timeoutPromise = new Promise((_, reject) => {
    _timer = setTimeout(() => reject(new Error('LLM_ROUND_TIMEOUT')), _roundTimeoutMs);
  });
  try {
    const _result = await Promise.race([_callPromise, _timeoutPromise]);
    clearTimeout(_timer);
    _recordLLMPhaseTiming(opts, _tStart, _ttft);
    return _result;
  } catch (e) {
    clearTimeout(_timer);
    _recordLLMPhaseTiming(opts, _tStart, _ttft);
    if (e.message === 'LLM_ROUND_TIMEOUT') {
      console.warn(`[j2] §0.31 LLM round 超时 (${_roundTimeoutMs}ms), 可能模型 tool calling 慢或决策卡住`);
      try {
        const _res = opts && opts.res;
        if (_res) _res.write('event: warning\ndata: ' + JSON.stringify({ warning: `LLM round 超时 (${_roundTimeoutMs}ms), 可能模型 tool calling 慢或决策卡住`, session_id: opts && opts.sessionId, ts: Date.now() }) + '\n\n');
      } catch (_) {}
      throw e;
    }
    throw e;
  }
}

async function _forceToolSummaryReport(ctx) {
  const { messages, model, res, opts, roleScope, isAnthropic } = ctx;
  try {
    const _s = await _callLLMWithTimeout(messages, model, [], {
      res, sessionId: opts.sessionId,
      soulScope: roleScope,
      callableTools: [],   // 第 80 批: tools=[] ⇒ 这一轮调不到任何工具 ⇒ 清单整块不出
    });
    const raw = isAnthropic
      ? ((_s.content || []).filter(b => b.type === 'text').map(b => b.text).join(''))
      : (_s.choices?.[0]?.message?.content || '');
    const clean = require('./j2_helpers')._stripSpecialTokens(
      String(raw || '').replace(/<think>[\s\S]*?<\/think>\s*/g, '').replace(/<think>[\s\S]*$/g, ''),
    ).trim();
    if (clean && clean.length >= 10) return clean;
  } catch (_) {}
  return null;
}

function _makeRoleDenyGuard(opts) {
  const o = opts || {};
  const stopAt = o.stopAt || 2;
  const alternatives = o.alternatives || ['read_file', 'file_grep', 'search_files', 'list_directory'];
  const altText = alternatives.join(' / ');
  const counts = new Map();
  return {
    // 返回 { count, message, exhausted } —— message 就是要回灌给模型的那段话
    note(role, toolName) {
      const count = (counts.get(toolName) || 0) + 1;
      counts.set(toolName, count);
      const message = count < stopAt
        ? (role + ' 是只读角色, 不能用 ' + toolName + '。'
          + '**不要再换命令重试这个工具** —— 查代码/看配置请改用: ' + altText + '。')
        : (toolName + ' 已经被角色策略连续拒绝 ' + count + ' 次, 不要再调它, 换参数重试也一样被拒。'
          + '立刻改用 ' + altText + ' 取同样的证据; 如果只读工具也拿不到, '
          + '就用 task_done 说明卡在哪个证据上, 别在这里空转。');
      return { count, message, exhausted: count >= stopAt, alternatives };
    },
    // 单测/诊断用: 某工具被拒了几次
    countOf: (toolName) => (counts.get(toolName) || 0),
    total: () => Array.from(counts.values()).reduce((a, b) => a + b, 0),
  };
}

function _fitToolResult(execResult, maxChars) {
  if (typeof execResult === 'string') {
    const cap = maxChars || TOOL_RESULT_MAX_CHARS;
    if (execResult.length <= cap) return execResult;
    return execResult.slice(0, cap)
      + '\n\n...[已截断] 原始长度 ' + execResult.length + ' 字符, 这里只给了前 ' + cap
      + ' 字符 —— 后面还有内容你没看到, 别把没看到的部分当成不存在。';
  }
  const cap = maxChars || TOOL_RESULT_MAX_CHARS;
  let text;
  try { text = JSON.stringify(execResult); }
  catch (_) { return String(execResult); }
  if (text.length <= cap) return text;

  // 结构化裁剪: 按字段体积从大到小砍数组, 砍到能装下为止, 保持 JSON 合法
  try {
    let clone = JSON.parse(text);
    const dropped = [];
    const sizeOf = (v) => { try { return JSON.stringify(v).length; } catch (_) { return 0; } };
    for (let guard = 0; guard < 40; guard++) {
      let s = JSON.stringify(clone);
      if (s.length <= cap) break;
      // 找 data 下最大的数组字段 (排盘类结果都挂在 data.pillars 下)
      const bags = [clone, clone.data, clone.data && clone.data.pillars].filter(Boolean);
      let best = null;
      for (const bag of bags) {
        for (const k of Object.keys(bag)) {
          const v = bag[k];
          if (!Array.isArray(v) || v.length < 2) continue;
          const sz = sizeOf(v);
          if (!best || sz > best.sz) best = { bag, k, v, sz };
        }
      }
      if (!best) break;
      const half = Math.max(1, Math.floor(best.v.length / 2));
      const kept = best.v.slice(0, half);
      dropped.push(best.k + ' (' + best.v.length + ' → ' + half + ' 条, 已丢 ' + (best.v.length - half) + ' 条)');
      best.bag[best.k] = kept;
    }
    let finalText = JSON.stringify(clone);
    if (finalText.length <= cap) {
      clone._truncated = '为塞进 ' + cap + " 字符预算, 以下字段已砍半甚至丢弃: " + dropped.join('; ')
        + ' —— 这些数据你没看到, 回答涉及它们时必须说"未获取", 禁止凭印象补。';
      finalText = JSON.stringify(clone);
      if (finalText.length > cap) { // 标记本身超预算就退回硬截, 但仍留标记
        finalText = finalText.slice(0, cap) + '\n...[已截断]';
      }
      return finalText;
    }
  } catch (_) { /* 落到硬截 */ }
  return text.slice(0, cap)
    + '\n\n...[已截断] 原始长度 ' + text.length + ' 字符, 这里只给了前 ' + cap
    + ' 字符 —— 后面还有内容你没看到, 别把没看到的部分当成不存在。';
}
// 2026-10-21: 额度真源收到 run_trace (原 L613 逐字搬, 原注释见下)。
// 原文件 L596-612 那段 78325678 会话事故复盘注释留在主文件里 (讲背景), 这里只留常量。
const TOOL_RESULT_MAX_CHARS = require('./run_trace').TOOL_RESULT_MAX_CHARS;

module.exports = {
  init,
  _recordLLMPhaseTiming,
  _callLLMWithTimeout,
  _forceToolSummaryReport,
  _makeRoleDenyGuard,
  _fitToolResult,
  TOOL_RESULT_MAX_CHARS,
};
