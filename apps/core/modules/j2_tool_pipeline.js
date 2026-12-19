'use strict';
/**
 * j2_tool_pipeline.js — 合并 native/legacy 双主循环的第 2 步 (2026-12-17)
 *
 * 统一工具执行层: 把两套 400+ 行的执行逻辑合成一份。
 *
 * 现有两套:
 *   native:  j2_agent_loop.js:3660 _execToolWithPermission (单调用, 逐个 await)
 *   legacy:  pangu-single.js:953   _j2ExecuteToolCalls   (批量, safe/unsafe 并行 + 重试)
 *
 * 统一输入:  { id, name, params }[]   (两种 transport 的 ModelTurn.toolCalls 形状一致)
 * 统一输出:  { tc, result }[]          (每个调用配对)
 *
 * 本模块只导出 2 个函数, 不碰 messages / res / 任何 I/O (I/O 由调用方注入):
 *   classify(toolCalls, TOOLS, isConcurrencySafe)
 *     → { safe: [], unsafe: [], special: [{ tc, kind }] }
 *     kind: 'dispatch_subagents' | 'task_done'
 *   buildPipeline({ toolCalls, TOOLS, isConcurrencySafe, onSpecial, ... })
 *     → { safe, unsafe, special, dispatchResults: [] }
 *
 * 第 2 步只加模块 + 测试, 不改现有循环。第 3 步合 for 循环时, 把两边调用处换成 buildPipeline。
 */

/**
 * 把 toolCalls 分成三类: 普通 safe / 普通 unsafe / 特例 (dispatch_subagents, task_done)
 * @param {{id, name, params}[]} toolCalls - 统一形状
 * @param {object} TOOLS - tools/index.js 的 TOOLS 表 (特例工具不在里面)
 * @param {function} isConcurrencySafe - (TOOLS, tc) => boolean, 从 streaming_tool_executor 导入
 * @returns {{ safe: object[], unsafe: object[], special: {tc, kind}[] }}
 */
function classify(toolCalls, TOOLS, isConcurrencySafe) {
  const safe = [];
  const unsafe = [];
  const special = [];
  for (const tc of (Array.isArray(toolCalls) ? toolCalls : [])) {
    if (!tc || !tc.name) continue;
    if (tc.name === 'dispatch_subagents') {
      special.push({ tc, kind: 'dispatch_subagents' });
    } else if (tc.name === 'task_done') {
      special.push({ tc, kind: 'task_done' });
    } else if (isConcurrencySafe && isConcurrencySafe(TOOLS, tc.name)) {
      safe.push(tc);
    } else {
      unsafe.push(tc);
    }
  }
  return { safe, unsafe, special };
}

/**
 * buildPipeline — 第 3 步合循环时, 两边调用处换成这一份 (纯分类, 不做 I/O)。
 * 返回分类本身 + 预留的 dispatchResults (调用方填) — 不在这里执行工具。
 */
function buildPipeline(opts = {}) {
  const c = classify(opts.toolCalls, opts.TOOLS, opts.isConcurrencySafe);
  return { ...c, dispatchResults: [] };
}

module.exports = { classify, buildPipeline };
