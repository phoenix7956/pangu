'use strict';
/**
 * j2_delivery_fallback.js — j2_agent_loop 拆分第 12 刀 (2026-12-18)
 *
 * 主循环体里「交付兜底」一族: 当 task_done 通过但总结没通过核验时,
 * 给主人一句**诚实的**兜底话 (不装作完成, 指出哪类证据没拿到)。
 * 三个自包含计算 + 一个文案工厂, 只依赖 4 个纯数据
 * (userInput / toolHistory / auditFn / reason), 零副作用 (文案是纯字符串)。
 *
 *   userPaths(userInput)          主人这轮点名过的 /Users/... 路径 (正则提取)
 *   toolCallText(toolHistory)     工具调用参数的 JSON 拼串 (证据面)
 *   userPathMissed(...)          点名路径全都没出现在工具参数里 ⇒ true
 *   noSummaryFallbackFactory(auditFn) → (reason) => 兜底文案 (调 auditFn 记账)
 */

// 5128: 点名路径提取 (逐字)
function userPaths(userInput) {
  return (userInput.match(/\/Users\/[A-Za-z0-9_\-]+(?:\/[\w\u4e00-\u9fff.\-]+){1,4}/g) || []).map(p => p.trim());
}

// 5129: 工具参数拼串 (逐字, toolHistory 元素 {args:{...}})
function toolCallText(toolHistory) {
  return toolHistory.map(t => JSON.stringify(t.args || {})).join('\n');
}

// 5130: 点名路径是否全没出现在工具参数 (逐字, 含 split('/') 尾段匹配)
function userPathMissed(userPaths, toolCallTextStr) {
  return userPaths.length > 0 && userPaths.every(p => !(toolCallTextStr.includes(p) || toolCallTextStr.includes(p.split('/').pop())));
}

// 5168-5174: 兜底文案工厂 (auditFn/_userPaths/_userPathMissed 由主循环注入)
// 返回 (reason) => 文案, 签名与原嵌套 const _noSummaryFallback(reason) 逐字一致。
function noSummaryFallbackFactory(auditFn, userPaths, userPathMissedFlag) {
  return (reason) => {
    auditFn(reason || 'no_summary_fallback');
    const scope = userPathMissedFlag
      ? '未确认工具是否访问了你指定的路径：' + userPaths.join(', ') + '。'
      : '已执行相关工具，但最终总结没有通过核验。';
    return '⚠️ ' + scope + '\n原始命令和 OCR 结果已保留在工具记录中，不会当作聊天答复。请重新执行该任务以生成可核验的总结。';
  };
}

module.exports = { userPaths, toolCallText, userPathMissed, noSummaryFallbackFactory };
