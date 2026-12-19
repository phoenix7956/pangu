'use strict';
/**
 * j2_persist_final.js — j2_agent_loop 拆分第 17 刀 (2026-12-18)
 *
 * 主循环体「最终答案落盘」_persistFinalAnswer (44 行, 3 个调用点):
 *   ① 屏上原文 (emittedFinalText) 覆盖 messages 末条 assistant 轮 (带 tool_calls 的轮不覆盖, 追加);
 *   ② 落盘前若本轮 messages 偏少 (磁盘旧历史更长), 先把旧历史并回来再写 —— 宁可多存,
 *      不许整份覆盖把磁盘历史永久抹掉 (2026-10-14 现场 h6 实锤);
 *   ③ _persistSession 写盘 (round / state / task_input / plan_state / final=true)。
 *
 * 它读 9 个循环局部, 全部是「调用时刻」的活值 (finalText 在 3 个调用点取值不同),
 * 所以抽成工厂, 每次调用 build 时**传当前值**:
 *   const _persistFinalAnswer = _persistFinalFactory({ emittedFinalText, finalText, messages,
 *     _sessionId, userInput, rounds, userAborted, taskDoneAccepted, state });
 * 签名 () => Promise<void> 逐字不变; 3 个调用点各自 build (各取当时值), 行为零变化。
 */

async function persistFinalAnswer(ctx) {
  const {
    emittedFinalText, finalText, messages, _sessionId, userInput,
    rounds, userAborted, taskDoneAccepted, state, _persistSession,
  } = ctx;
  try {
    const _diskText = String((emittedFinalText() || finalText) || '').trim();
    if (_diskText && Array.isArray(messages)) {
      const _lm = messages[messages.length - 1];
      if (_lm && _lm.role === 'assistant' && !_lm.tool_calls && !_lm.function_call) {
        _lm.content = _diskText;
      } else {
        messages.push({ role: 'assistant', content: _diskText });
      }
    }
    // 2026-10-14 (现场铁证): _persistSession 是**整份覆盖**。一旦某轮的 messages
    // 因为恢复失败而缺了历史, 这一落盘就把磁盘上的旧历史**永久抹掉** ——
    // 实测 h6: 第一轮 (乌龙茶) 好好落着, 第二轮容器空 → 覆盖后文件里只剩第二轮,
    // 第一轮从此消失, 而且再也回不来。历史只有一份, 覆盖写没有兜底。
    // 兜法: 落盘前若本轮 messages 明显偏少 (没有任何 user/assistant 对话轮),
    // 先把磁盘上更长的历史并回来再写 —— 宁可多存, 不许静默丢历史。
    try {
      const _diskTurns = require('./j2_loop_shared')._extractPriorTurns(messages);
      if (_diskTurns.length <= 1) {
        const _sr2 = await require('./session_store').sessionLoad({ session_id: _sessionId }).catch(() => null);
        const _old = require('./j2_loop_shared')._extractPriorTurns(
          _sr2 && _sr2.ok && _sr2.result ? _sr2.result.messages : null);
        if (_old.length > _diskTurns.length) {
          const _curNorm = String(userInput || '').replace(/\s+/g, ' ').trim();
          const _oldKept = _old.filter(t => !(t.role === 'user' && String(t.content || '').replace(/\s+/g, ' ').trim() === _curNorm));
          // 旧历史在前, 本轮在最后 —— 保持时间顺序
          messages = [messages[0]].concat(_oldKept, messages.slice(1));
          console.warn('[j2-persist-guard] 本轮历史偏少, 并回磁盘旧历史 ' + _oldKept.length
            + ' 轮 (sid=' + _sessionId + ') —— 否则整份覆盖会永久抹掉它');
        }
      }
    } catch (_) {}
    await _persistSession(_sessionId, messages, {
      round: rounds,
      state: userAborted ? 'aborted' : (taskDoneAccepted ? 'completed' : 'active'),
      task_input: userInput,
      plan_state: state.planState || null,
      final: true,
    });
  } catch (e) {
    console.warn('[j2-persist] final persist failed:', e && e.message && e.message.slice(0, 200));
  }
}

module.exports = { persistFinalAnswer };
