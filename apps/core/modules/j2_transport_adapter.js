'use strict';
/**
 * j2_transport_adapter.js — 合并 native/legacy 双主循环的第 1 步 (2026-12-17)
 *
 * 把「协议差异」收进一层纯函数适配器, 业务循环只留一份。
 * 现在先**不改循环**, 只在需要协议转换的调用处引入本模块, 验证逐字等价。
 *
 * 目标结构 (第 1~3 步完成后):
 *   runJ2Loop
 *     ├── 选 transport: nativeTransport / textTransport (PANGU_J2_TRANSPORT 或探测)
 *     ├── for round in 0..maxRounds:
 *     │     turn = transport.call(messages, tools)          → 统一 ModelTurn
 *     │     共用守卫 / 去重 / 权限 / 预算
 *     │     transport.appendTurn(messages, turn)             → 只有这里分 native / text
 *     │     共用 executeToolCalls(turn.toolCalls)
 *     └── 收口: 共用
 *
 * ModelTurn 形状 (统一, 两种 transport 都产出这个):
 *   {
 *     text: string,          // 模型回的正文 (native: message.content / reasoning; text: 整段文本)
 *     reasoning: string,     // reasoning 通道 (native 有, text 空)
 *     toolCalls: [{ id, name, params }],  // 统一形状, id 由 transport 分配
 *   }
 *
 * 本模块只导出 6 个纯函数, 不碰 res / 任何 I/O:
 *   resolveUseNative(detected, envValue)      → boolean (PANGU_J2_TRANSPORT 三态)
 *   parseNativeTurn(rawResult, isAnthropic)  → ModelTurn
 *   parseTextTurn(text)                     → ModelTurn (用 j2_helpers._extractToolCallsFromText)
 *   encodeAssistantTurn(messages, turn, mode)  → void (mode: 'native' | 'anthropic' | 'text')
 *   encodeToolResults(messages, toolCalls, resultsById, mode, serialize) → void
 *
 * 第 1 步只加本文件 + 守卫测试, 不改循环。第 2 步抽工具执行层, 第 3 步才合 for。
 */

const j2Helpers = require('./j2_helpers');

/**
 * PANGU_J2_TRANSPORT 的纯解析 (和第 0 步 j2_agent_loop 里的三态逻辑同一份):
 *   native ⇒ true / text ⇒ false / 其他(含未设) ⇒ 按探测结果。
 */
function resolveUseNative(detected, envValue) {
  const v = String(envValue || 'auto').toLowerCase();
  if (v === 'native') return true;
  if (v === 'text') return false;
  return detected === true;
}

/**
 * 把 native 的 LLM 响应 (OpenAI choices / Anthropic content blocks) 解析成统一 ModelTurn。
 * @param {object} rawResult - _callLLMForAgent / _callLLMForAgentStream 的返回值
 * @param {boolean} isAnthropic
 * @returns {{ text: string, reasoning: string, toolCalls: {id,name,params}[] }}
 */
function parseNativeTurn(rawResult, isAnthropic) {
  if (!rawResult) return { text: '', reasoning: '', toolCalls: [] };
  let text = '';
  let reasoning = '';
  const toolCalls = [];
  let salvaged = false;
  if (isAnthropic) {
    const blocks = Array.isArray(rawResult.content) ? rawResult.content : [];
    for (const b of blocks) {
      if (b.type === 'text') text += b.text || '';
      else if (b.type === 'tool_use') {
        toolCalls.push({
          id: b.id || ('tc_native_' + Date.now() + '_' + b.name),
          name: b.name,
          params: b.input || {},
        });
      } else if (b.type === 'thinking' || b.type === 'reasoning') {
        reasoning += (b.thinking || b.reasoning || b.text) || '';
      }
    }
  } else {
    const msg = rawResult.choices && rawResult.choices[0] && rawResult.choices[0].message;
    if (msg) {
      text = msg.content || msg.reasoning_content || '';
      reasoning = msg.reasoning_content || '';
      const tcs = msg.tool_calls || [];
      for (const tc of tcs) {
        let params = {};
        try {
          const fn = tc.function || tc;
          const rawArgs = fn.arguments;
          if (typeof rawArgs === 'string') params = rawArgs ? JSON.parse(rawArgs) : {};
          else if (rawArgs && typeof rawArgs === 'object') params = rawArgs;
        } catch (_) { params = {}; }
        toolCalls.push({
          id: tc.id || ('tc_native_' + Date.now() + '_' + ((fn && fn.name) || 'unknown')),
          name: (tc.function && tc.function.name) || tc.name,
          params,
        });
      }
    }
    // 2026-09-14 的真实事故: 模型把工具调用写成正文伪标记, tool_calls 为空。
    // 原 native 路径的补救 (j2_agent_loop.js, PSEUDO_TOOLCALL_SALVAGE):
    //   正文含 调用工具:/<invoke>/<tool_call> 时, 用 _extractToolCallsFromText 打捞 → 当真调用;
    //   再 _stripPseudoToolMarkup 剥正文, 防标记漏上屏。
    // 这一步必须收进 parseNativeTurn (不是另起一份), 否则第 3 步换 adapter 时会丢。
    if (toolCalls.length === 0 && text && /调用工具\s*[:：]|<\/?(invoke|tool_call|command)>/.test(text)) {
      const _salv = j2Helpers._extractToolCallsFromText(text);
      text = j2Helpers._stripPseudoToolMarkup(text);
      if (_salv.length > 0) {
        for (const c of _salv) toolCalls.push({ id: c.id, name: c.name, params: c.params });
        salvaged = true;
      }
    }
  }
  return { text, reasoning, toolCalls, salvaged: !!salvaged };
}

/**
 * 把 legacy 文本里的 <tool> 块解析成统一 ModelTurn。
 * 复用 j2_helpers._extractToolCallsFromText (已有, 认 <tool> + Anthropic 风 <tool_call>)。
 * @param {string} text - 模型回的整段文本
 * @returns {{ text: string, reasoning: string, toolCalls: {id,name,params}[] }}
 */
function parseTextTurn(text) {
  if (!text || typeof text !== 'string') return { text: '', reasoning: '', toolCalls: [] };
  const calls = j2Helpers._extractToolCallsFromText(text);
  // 正文必须跟旧 legacy 路径一样走 _stripPseudoToolMarkup (六种形态 + 裸 name({...}) +
  // 未闭合尾巴 + fake tool JSON 标签)。只剥 <tool>/<tool_call> 两种会让
  // 「[调用工具: x]...」这类残留进 finalText — 所以复用同一个真源, 不自己抄正则。
  const plain = j2Helpers._stripPseudoToolMarkup(String(text)).trim();
  return { text: plain, reasoning: '', toolCalls: calls };
}

/**
 * native/文本 的 assistant 回灌格式 (第 3 步合循环时用):
 *   mode='text':    普通 assistant 文本 (legacy 读不懂 tool_calls 字段)
 *   mode='native':  OpenAI tool_calls (从 ModelTurn 的 {id,name,params} 还原)
 *   mode='anthropic': 只写文本 (Anthropic content blocks 由调用方另行组织)
 */
function encodeAssistantTurn(messages, turn, mode) {
  if (!turn || !Array.isArray(messages)) return;
  if (mode === 'text' || mode === 'anthropic') {
    messages.push({ role: 'assistant', content: turn.text || '' });
    return;
  }
  const tcs = (turn.toolCalls || []).map(tc => ({
    id: tc.id,
    type: 'function',
    function: { name: tc.name, arguments: JSON.stringify(tc.params || {}) },
  }));
  const m = { role: 'assistant', content: turn.text || '' };
  if (tcs.length) m.tool_calls = tcs;
  messages.push(m);
}

/**
 * tool 结果回灌 (第 3 步合循环时用)。resultsById 可以是 Map 也可以是对象。
 *   mode='native' (OpenAI): 每个 tool_call_id 一条 role:'tool'
 *   mode='anthropic':     一条 user 消息里的 tool_result blocks
 *   mode='text':          一条 user 消息里的 <tool_result name="..."> 块
 */
function encodeToolResults(messages, toolCalls, resultsById, mode, serialize) {
  if (!Array.isArray(messages) || !Array.isArray(toolCalls)) return;
  const get = (id) => (resultsById instanceof Map ? resultsById.get(id) : resultsById[id]);
  const ser = typeof serialize === 'function'
    ? serialize
    : (r) => (typeof r === 'string' ? r : JSON.stringify(r));
  if (mode === 'native') {
    for (const tc of toolCalls) {
      if (!tc || tc.id == null) continue;
      const r = get(tc.id);
      if (r === undefined) continue;
      messages.push({ role: 'tool', tool_call_id: tc.id, content: ser(r) });
    }
  } else if (mode === 'anthropic') {
    const blocks = toolCalls.filter(tc => tc && tc.id != null && get(tc.id) !== undefined)
      .map(tc => ({ type: 'tool_result', tool_use_id: tc.id, content: ser(get(tc.id)) }));
    if (blocks.length) messages.push({ role: 'user', content: blocks });
  } else if (mode === 'text') {
    const blocks = toolCalls.filter(tc => tc && get(tc.id) !== undefined)
      .map(tc => `<tool_result name="${tc.name}">\n${ser(get(tc.id))}\n</tool_result>`);
    if (blocks.length) messages.push({ role: 'user', content: '[系统: 以下是工具执行结果, 请基于结果继续组织答案]\n\n' + blocks.join('\n\n') });
  }
}

module.exports = {
  resolveUseNative,
  parseNativeTurn,
  parseTextTurn,
  encodeAssistantTurn,
  encodeToolResults,
};
