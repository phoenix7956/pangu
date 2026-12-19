'use strict';
/**
 * j2_replay.js — j2_agent_loop 拆分第 13 刀 (2026-12-18)
 *
 * 主循环体里「被腰斩的回复回灌」动作 _pushReplay: 把一段被截断的模型输出
 * (think-only / 嘴炮 / 伪工具调用 等 14 个调用点) 还原接缝后压回 messages,
 * 让模型从断点续写而不是从头重说。
 *
 * 它读一个**可变状态** _replayRecord (断点链), 所以抽成「持有句柄」的工厂:
 *   const rec = _replayHandle();            // { state: {full,cut}|null }
 *   const _pushReplay = createPushReplay(messages, continuity, rec);
 * 14 个调用点签名 (kind, text, limit, prefix) 逐字不变; rec.state 跨调用累积
 * (等价原 let _replayRecord 的可变闭包), 行为零变化。
 */
function createPushReplay(messages, continuity, rec) {
  // 2026-12-18 拆分第13刀: 原嵌套 const _pushReplay (主循环 L297), 体逐字保留。
  return (kind, text, limit, prefix) => {
    const raw = String(text == null ? '' : text);
    const lim = Math.max(0, Number(limit) || 0);
    // 腰斩位置要记在**think 剥掉后**的坐标上, 否则还原时接缝会错位
    const clean = continuity._stripThink(raw);
    // 链式还原: 本轮原文自己可能已经是上一段被腰斩后的续写, 先把更早断点接回去
    const restored = continuity.reconstruct(raw, rec.state);
    rec.state = { full: restored.text, cut: Math.min(lim, restored.text.length) };
    messages.push({ role: 'assistant', content: (prefix ? prefix : '') + raw.slice(0, lim) });
    return { cut: rec.state.cut, clean: clean };
  };
}

function _replayHandle() { return { state: null }; }

module.exports = { createPushReplay, _replayHandle };
