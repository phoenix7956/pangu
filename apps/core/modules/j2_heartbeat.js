'use strict';
/**
 * j2_heartbeat.js — j2_agent_loop 拆分第 11 刀 (2026-12-18)
 *
 * §0.58 状态灯心跳: 每 5s 推一条 SSE heartbeat, 让用户感知「还在活」不靠猜。
 * 主循环体里的 `let _heartbeat = setInterval(...)` + `const _clearHeartbeat`
 * 抽成工厂。工厂**返回句柄** (不是模块级单槽), 保证每请求一个 timer、
 * 并发隔离与原 `let _heartbeat` 逐字一致:
 *
 *   const _hb = _heartbeatFactory.start(res, _sessionId, rounds, toolsUsed);
 *   ... _hb.clear();  // 切模型前 / 正常路径收口
 *
 * 行为零变化: 5s 间隔 / 事件名 'heartbeat' / 负载 5 字段 / res 已关时静默,
 * 与原内联 setInterval 体逐字相同。
 */
function start(res, sessionId, rounds, toolsUsed) {
  // 第19刀修: 轮次/工具计数在工厂被调时可能还没声明 (原 L472 早于 L625/746 的 let) →
  // 直接传裸量会在 5s tick 时踩 TDZ。改成读 getter: rounds/toolsUsed 可以是**值**或**取数函数**,
  // tick 时解引用。原「5s 间隔 / 5 字段 / res 已关静默」逐字保留, 行为零变化。
  const _r = () => (typeof rounds === 'function' ? rounds() : rounds);
  const _t = () => (typeof toolsUsed === 'function' ? toolsUsed() : toolsUsed);
  let _timer = setInterval(() => {
    try {
      const _roundsNow = _r();
      const _toolsNow = _t();
      res.write('event: heartbeat\ndata: ' + JSON.stringify({
        sid: sessionId,
        round: typeof _roundsNow === 'number' ? _roundsNow : 0,
        tool_calls: Array.isArray(_toolsNow) ? _toolsNow.length : 0,
        phase: 'active',
        ts: Date.now(),
      }) + '\n\n');
    } catch (_) { /* res 已关 / 取数失败, 跳过 */ }
  }, 5000);
  return {
    clear() { if (_timer) { clearInterval(_timer); _timer = null; } },
    // 诊断用: 当前 timer 还在不在
    active() { return _timer != null; },
  };
}

module.exports = { start };
