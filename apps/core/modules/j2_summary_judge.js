'use strict';
/**
 * j2_summary_judge.js — j2_agent_loop 拆分第 5 刀 (2026-12-18)
 *
 * 逐字搬出 2 个自包含顶层函数:
 *   _judgeSummaryCompletion  (LLM 判官 + 词法 fallback, 走 summary_completion 真源)
 *   _isNarrationAfterTools   (旁白判定 repeat/promise, 纯函数)
 * 都靠参数/注入取数, 不碰循环局部 — 主循环按名字 require 回来, 零行为变化。
 */
async function _judgeSummaryCompletion({ summary, model, _deps, planSteps, _sessionId, soulScope }) {
  const _sc = require('./summary_completion');
  const _fallback = _sc.lexicalProgressShape(summary);
  const _steps = Array.isArray(planSteps) ? planSteps : [];
  // 2026-10-17: 去掉 `|| _steps.length === 0`。这一条让**分析类子 agent 的判官从未被调用过**
  // (它们没有 plan 步) —— 实际决定 partial 与否的一直是词法, 于是 10-16 那次
  // "「③ 未做」不当认罪书"的修复 (改的是下面那段判官提示词的划界规则) 修在了死路上,
  // 线上轮数纹丝不动。现场 ledger sub-0-analyzer lessons=[] steps=[] 即是铁证。
  // 判官不依赖 plan 步; 剩下的计划为空, 恰恰是最该问"这一刀该做的做完了没有"的场合。
  // 成本: 判官一次 2.6~5.5s, 换掉一个必然误判、每轮 10~25s 的白跑续跑轮。
  // (summary_completion.js 里那份拷贝同步改了 —— 两份不同步就等于只修了一半。)
  if (!_deps || !_deps._callLLMForAgent) return _fallback;
  // 2026-10-16 (现场 lt3: 5 步长任务 2190s, 这一处独自吃掉 300s = 全程 13.7%):
  //   PARTIAL_JUDGE_LLM_FAIL, fallback 词法: LLM_SOCKET_TIMEOUT_300s
  // 它做的事有多小? 把一段总结对着剩余计划判一下"全做完了没", 然后吐个 JSON。
  // 它却和真正干活的调用共用一条 300s 的墙 —— 本地 27B 思考一次就能把那 300s 吃干,
  // 然后回退词法, **净收益为零**: 300 秒换一个跟一开始直接用词法一样的结果。
  //
  // 关键在于它**已经有词法兜底** (_lex), 所以这里给个自己的小预算, 超时直接用兜底。
  // 不是砍掉模型判断 —— 正常情况下它几秒就回, 判得比词法准; 只是不再让它有能力
  // 把主人 5 分钟的等待花在一个"判一下完没完"的旁枝上。
  const _JUDGE_BUDGET_MS = 25 * 1000;
  try {
    // 2026-10-16 (现场 lt-after-222442 / 222442 一刀一文件改造的连带修正):
    //   判官原话只有「全部完成 vs 部分完成(还有剩余未做项)」, 而汇报契约
    //   (session_container.REPORT_CONTRACT) **强制**每个子 agent 写一栏「③ 未做」。
    //   于是每个划清了分工边界的离, 都在自己那份「未读兄弟的文件(按指令不扩展)」上
    //   被判成"还有剩余未做项" → completed:false → task_done 被判 partial →
    //   `_tryAutoResume('partial_task_done')` 接管 → 白烧 3~4 轮, 每轮一次 LLM 约 20s。
    //   现场 stderr 里 `[j2-auto-resume] … (done 0→0, files 0→0)` 连着出现 7 次,
    //   分析类任务一格盘都不写, 进展判据结构性地永远是 0。
    //
    // 病根跟收口那层一模一样, 只是更深一层: **契约强制写的那一栏, 被当成了认罪书**。
    // 修法不是放宽判官 (那会把真缺口也放过去), 是把"分工范围"这条判据交给判官:
    // 本刀该做而没做的 = 缺口; 兄弟刀的活 / 明说不扩展的那部分 = 正确划界, 不算。
    // 2026-10-23 (第 59 批): 判官**搬进 summary_completion.js**, 这里只留传输层。
    //   之前这里是一份**内联拷贝** —— 两份的划界规则词表已经漂了
    //   (一份有「本刀范围/已交/未修改」, 一份没有; 一份有「验收结论 PASS/FAIL」,
    //   一份没有)。「两份同义文本各改各的」= 盘古 2026-10-21 亲自踩过的坑。
    //   判官现在问的是**六格条目**而不是布尔: 让模型只列条目(取数),
    //   结论由 64i 的 task_judge.judgeProgress 内核算(判据) ——
    //   与盘古其它地方用六格的方式完全一致。
    const _prompt = _sc.buildProgressJudgePrompt(summary, _steps);
    // 2026-10-16: 这是一次纯 JSON 分类 (toolsSchema 为空, 提示词就三行指令),
    // 却要背 9918 的 soul —— 其中 4291 的工具清单对它更是纯噪音 (它压根不给工具)。
    // soulScope 由调用方按当前 loop 的角色带下来, 见 _runAgentLoopLegacyStream 的传参。
    // 直接判定, 不许 deliberation —— 本地模型的 thinking 在这种分类题上纯烧墙。
    const _prompt2 = _prompt + '\n(这是分类题, 直接给 JSON, 不要分析。)';
    const _call = _deps._callLLMForAgent([{ role: 'user', content: _prompt2 }], model, [], {
      soulScope,
      // 2026-10-24 (第 80 批): 判官压根不给工具 (toolsSchema=[]), 而工具清单原来
      // 还按角色档给它一份 (main 38 个 / 旧 worker 127 个) —— 纯噪音, 还教它去调墙。
      // 「传了但是空」= 这一轮调不到任何工具 ⇒ 清单整块不出。
      callableTools: [],
      // 2026-10-17 时间账: 这个标签让 [llm-cost] 能把"判官烧掉的秒数"从
      // "真正干活的秒数"里分出来。现场 (lt3 一刀一文件) 里判官 22 次全部撞 25s
      // 预算 = 550s 纯烧墙, 而它在时间账里此前完全不显形 —— 混在总时长里看不出来。
      perfTag: 'partial_judge',
    });
    let _timedOut = false;
    const _result = await Promise.race([
      _call,
      new Promise((_, rej) => setTimeout(() => { _timedOut = true; rej(new Error('PARTIAL_JUDGE_BUDGET_' + _JUDGE_BUDGET_MS + 'ms')); }, _JUDGE_BUDGET_MS)),
    ]).catch(e => {
      // 说清楚这一刀真做到了什么: 主循环**不再等**它 (省的是主人那 300 秒),
      // 但摘不掉那个已经在飞的 HTTP 请求 —— _callLLMForAgent 的 AbortController 是它
      // 内部自建的, 没有往外暴露 signal。所以那个请求自己会跑到死或者被端点掐掉,
      // 只是没人再看它的结果。别把这条读成"请求被取消了"。
      if (_timedOut) { try { _call.catch(() => {}); } catch (_) {} }
      throw e;
    });
    const _text = String((!_result) ? '' : (_result.choices ? _result.choices[0].message.content : _result.content) || '').trim();
    const _shape = _sc.parseProgressJudgeText(_text);
    const _judged = _sc.judgeProgressShape(_shape, '这一刀');
    if (!_judged.ok) {
      // 判官没给出可解析的形状, 或六格判局判不出来(条目全空) ⇒ 走词法兜底。
      // 这条纪律与六格内核同款: **宁可不给结论, 也不拿空数据当结论**。
      try {
        require('./task_ledger').recordLesson(_sessionId, 'PROGRESS_JUDGE',
          '判不出(' + ((_judged.error && _judged.error.code) || 'NO_SHAPE') + '), 走词法兜底');
      } catch (_) {}
      return _fallback;
    }
    try {
      require('./task_ledger').recordLesson(_sessionId, 'PROGRESS_JUDGE',
        _judged.verdict_label + ' (' + _judged.source + '/' + (_judged.rule_key || '-') + '): '
        + String(_judged.reason || '').slice(0, 200));
    } catch (_) {}
    return _judged;
  } catch (e) {
    console.warn('[j2-native] PARTIAL_JUDGE_LLM_FAIL, fallback 词法:', e.message);
    return _fallback;
  }
}

function _isNarrationAfterTools(text, messages) {
  const t = String(text || '');
  if (!t.trim()) return null;
  const norm = (s) => String(s || '').replace(/\s+/g, '').trim();
  const n = norm(t);
  if (n.length >= 12) {
    for (const m of (messages || [])) {
      if (!m || m.role !== 'assistant' || typeof m.content !== 'string') continue;
      if (norm(m.content) === n) return 'repeat';
    }
  }
  try {
    if (require('./guard_patterns').isNarrationText(t)) return 'promise';
  } catch (_) {}
  return null;
}

module.exports = { _judgeSummaryCompletion, _isNarrationAfterTools };
