"use strict";
/**
 * j2_auto_resume.js — j2_agent_loop 拆分第 22 刀 (2026-12-18)
 *
 * 主循环体里最大的自包含闭包 _tryAutoResume (~49 自由变量, 180 行): 模型 maxRounds
 * 耗尽 / task_done 收口后, 客观还有剩余工作时自动压缩 + 注账本 + 续跑, 带
 * 六格判局「停/换向」闸 + 无进展空转收口 + 预算 (auto_resumes / _autoResumeMax)。
 *
 * 抽成工厂, 依赖走 ctx:
 *   - 值快照 (读一次): sessionId / userInput / autoResumeMax / objectiveWorkRemaining
 *   - 句柄 (跨调用可变): refs = { messages, finalText, totalChars, state } —
 *     原体里 messages 被 compactedMessages 替换 / filter / push, finalText/totalChars
 *     在「六格判停」分支被追加, state 是 _state (可变对象)。这些**重赋值/写**必须
 *     落到外层循环真身, 所以收 refs 句柄而不是值。
 *   - 只读注入: compactor (模块级 _compactor) / res
 * 返回 async (reason) => boolean, 体逐字保留 (仅 messages→_msgs.v, finalText→_ft.v,
 * totalChars→_tc2.v 三处重赋值改读句柄), 零行为变化。
 */

function createAutoResume(ctx) {
  const {
    sessionId: _sessionId,
    userInput,
    autoResumeMax: _autoResumeMax,
    objectiveWorkRemaining: _objectiveWorkRemaining,
    compactor: _compactor,
    res,
    refs,
  } = ctx;
  const _msgs = refs.messages;
  const _ft = refs.finalText;
  const _tc2 = refs.totalChars;
  const _state = refs.state;
  return async (reason) => {
    if (_autoResumeMax <= 0) { console.warn('[j2-auto-resume] skip: AUTO_RESUME_MAX<=0 reason=' + reason); return false; }
    try {
      // 2026-10-22 (老板「加强停顿, 走一步判断一步」· 过程侧那一半):
      //   六格判局判出「停」时, 这里**不续跑**。
      //
      //   为什么这道闸要开在续跑的最前面, 而不是判据里:
      //   判据 (六格) 在模型的轮次里跑, 续跑在**模型不接话**的时刻跑。
      //   两者不在同一个时间点上, 所以「判过了」这件事必须落到模型之外 ——
      //   那正是 `stop_point.js` 干的事 (判完写进 task checkpoint)。
      //
      //   ⚠️ 顺序敏感: 这道闸在 `_autoResumeMax<=0` 之后、`_objectiveWorkRemaining`
      //   之前。早了会让「自动续跑整个没开」的任务也去读盘 (白开销 + 误导日志);
      //   晚了会让已经判定「客观无剩余工作」的任务被停点拦一次 (结论一样, 但日志
      //   会把「停点拦的」误报成「无剩余工作」—— 而这两个是完全不同的收口原因)。
      const _sp = (() => {
        try {
          const _consult = require('./stop_point').consultForResume(
            _sessionId, String(userInput || '').slice(0, 500));
          return _consult.stop ? _consult : null;
        } catch (_) { return null; }
      })();
      if (_sp) {
        console.warn('[j2-auto-resume] 六格判局判「停」, 不自动续跑 reason=' + reason
          + ' | ' + String(_sp.stop_reason || '').slice(0, 120));
        // 停点要**给用户看见**, 不只是进日志: 盘古不说为什么停, 用户只看到
        // 它忽然不干了 —— 那是静默失败的老毛病, 换个马甲。
        // 所以把停点原文追加进给用户的收口消息 (走 _ft.v → emitFinalOnce)。
        const _spNote = '\n\n【六格判局 · 停】' + (String(_sp.verdict_label || '停'))
          + '\n' + String(_sp.stop_reason || '')
          + '\n下一步: ' + String(_sp.next_step || '')
          + '\n(想继续就说「继续」—— 停的是我自动往下冲, 不是不许你推我。'
          + '判据来自 ' + String(_sp.source || '六格判局') + ', '
          + String(_sp.disclaimer || '') + ')';
        if (!_state._stopPointNoted) {
          _state._stopPointNoted = true;
          try { res.write('event: warning\ndata: ' + JSON.stringify({ warning: '六格判局判「停」: ' + String(_sp.stop_reason || '').slice(0, 200) + ' (自动续跑已停, 说「继续」可恢复)' }) + '\n\n'); } catch (_) {}
        }
        // 追加而不是覆盖: 保留模型自己这一轮的收口内容。
        _ft.v = (_ft.v && String(_ft.v).trim())
          ? (String(_ft.v).replace(/\s+$/, '') + _spNote)
          : ('【六格判局 · 停】' + String(_sp.stop_reason || '') + '\n下一步: '
            + String(_sp.next_step || '') + '\n(想继续就说「继续」。'
            + String(_sp.disclaimer || '') + ')');
        _tc2.v = String(_ft.v).length;
        return false;
      }
      const plan = require('./plan_state');
      const _plan = plan.loadPlan(_sessionId);
      const _tc = require('./task_checkpoint');
      const _prev = _tc.loadTaskCheckpoint(_sessionId) || {};
      // 不传 opts: 这里要的是**原语义** (心跳 active 就是"上次没干完") ——
      // partial_task_done / task_done_rejected / 崩溃恢复三条路径都靠它, 一个字不改。
      // 2026-10-17 曾在这里传 invocationStartedAt, 结果砍掉了长任务的续跑 (S2/S4 红了), 已撤回。
      const _obj = _objectiveWorkRemaining(_sessionId);
      const _pendingCount = _obj.pending;
      const _hasActiveTask = _obj.hasActiveTask;
      if (!_obj.remaining) {
        console.warn('[j2-auto-resume] skip: 客观已无未完成工作 (pending=' + _pendingCount + ', checkpoint status=' + (_prev.status || 'null') + ') reason=' + reason);
        return false;
      }
      let _resumes = (_prev.auto_resumes || 0) + 1;
      // 2026-10-16 (现场取证 session request-1792124456972-8cekw6#sub-0-analyzer):
      // 无进展检查原来只在 `_resumes > _autoResumeMax` **之后**才跑, 于是前 3 次续跑
      // 无论有没有进展一律照烧。那轮现场账单: pending=0、plan 一个 pending 步骤都没有,
      // 子 agent 已经 task_done 交卷, 但 checkpoint 还挂着 status=active + goal,
      // `hasActiveTask` 就一直为真 → 续跑 3 次, 每次重读**同一个**内容不变的文件,
      // 每次一轮 LLM 约 214s, 白烧 10 分钟以上, 交回的还是同一份答案。
      //
      // 下面这段把同一个双信号 (plan done 步数 / 不同文件数) 提前到**每次**续跑前判。
      // 它读写的基线字段 (done_at_last_resume / files_at_last_resume) 与 1281 行那段
      // 完全是同一对 —— 不新增状态, 只把判定时机提前, 避免"同一判据抄两遍迟早只改一处"。
      // 第 1 次续跑 (_resumes === 1) 没有上一次基线可比, 照旧放行。
      if (_resumes > 1) {
        const _donePre = _plan ? (_plan.steps || []).filter(s => s.status === 'done').length : 0;
        const _doneAtPre = (typeof _prev.done_at_last_resume === 'number') ? _prev.done_at_last_resume : -1;
        const _filesPre = (typeof _prev.files_touched_count === 'number') ? _prev.files_touched_count : 0;
        const _filesAtPre = (typeof _prev.files_at_last_resume === 'number') ? _prev.files_at_last_resume : -1;
        // 基线缺失 (-1) 说明上一次续跑没存下可比数字 —— 不猜, 照旧放行这一轮。
        if (_doneAtPre >= 0 || _filesAtPre >= 0) {
          const _planProgressPre = _donePre > _doneAtPre && _donePre > 0;
          const _fileProgressPre = _filesPre > _filesAtPre && _filesPre > 0;
          if (!_planProgressPre && !_fileProgressPre) {
            console.warn('[j2-auto-resume] 上一轮续跑无实质进展 (done ' + _doneAtPre + '→' + _donePre
              + ', files ' + _filesAtPre + '→' + _filesPre + '), 不再空转, 直接收口 reason=' + reason);
            _tc.saveTaskCheckpoint(_sessionId, Object.assign({}, _prev, { auto_resumes: _resumes - 1 }));
            return false;
          }
        }
      }
      if (_resumes > _autoResumeMax) {
        // 2026-09-14 (老板拍 #1 长任务等指示): 预算防的是原地打转, 不是惩罚有进展的长任务 —
        // 上限到达先看进展。进展 = 双信号 (10:46 三命通会实战: 模型写 3 份 digest 但不调 plan_step_done,
        // 单看 plan 误判无进展收口):
        //   ① plan done 步数比上次续跑时多
        //   ② 真写盘文件数 (checkpoint files_touched_count) 比上次续跑时多 — 有产出就是有进展
        const _doneNow = _plan ? (_plan.steps || []).filter(s => s.status === 'done').length : 0;
        const _doneAtLast = (typeof _prev.done_at_last_resume === 'number') ? _prev.done_at_last_resume : -1;
        // 2026-10-13: 原来这里数的是写盘**事件数**, 反复重写同一批文件就能灌水 ——
        // 现场 done 0→0 而 files 12→130, 每轮都判成有进展, 预算反复重置,
        // 子 agent 锁死在重复循环里收不了尾。
        // 灌水的**源头在写入端**: 那个字段现在由 countDistinctFilesTouched 赋值 (不同文件数),
        // 所以这里照旧读同一个字段、照旧把基线存回同一个字段 —— 接线形态一个字没动,
        // 变的只是这个字段装的数不再是「动作次数」。接线一致性由 budget-compact-progress 钉住。
        const _filesNow = (typeof _prev.files_touched_count === 'number') ? _prev.files_touched_count : 0;
        const _filesAtLast = (typeof _prev.files_at_last_resume === 'number') ? _prev.files_at_last_resume : -1;
        const _planProgress = _doneNow > _doneAtLast && _doneNow > 0;
        const _fileProgress = _filesNow > _filesAtLast && _filesNow > 0;
        if (_planProgress || _fileProgress) {
          console.warn('[j2-auto-resume] 上限到达但有实质进展 (done ' + _doneAtLast + '→' + _doneNow + ', files ' + _filesAtLast + '→' + _filesNow + '), 预算重置续跑 reason=' + reason);
          _resumes = 1;
        } else {
          console.warn('[j2-auto-resume] 上限到达且无实质进展 (' + _resumes + '/' + _autoResumeMax + ', done=' + _doneNow + ', files=' + _filesNow + '), 收口 reason=' + reason);
          _tc.saveTaskCheckpoint(_sessionId, Object.assign({}, _prev, { auto_resumes: _resumes }));
          return false;
        }
      }
      try { _compactor.register(_sessionId, _msgs.v); } catch (_) {}
      // 2026-09-12 e2e 实战修: 压缩不是续跑的前置条件 — 旧逻辑 if(!compactedMessages) return false,
      // 小会话 (消息少, shouldCompact=false) 不产出 compactedMessages → 续跑永远不放行 (e2e 实案:
      // 10 条消息的会话 maxRounds 耗尽, 无需压缩也就不续跑)。能压则压, 压不了直接续。
      const _cRes = await _compactor.compact(_sessionId);
      let _before = _msgs.v.length;
      if (_cRes && _cRes.compactedMessages) {
        _msgs.v = _cRes.compactedMessages;
      }
      console.log('[j2-auto-resume] compact ' + _sessionId + ': ' + _before + ' -> ' + _msgs.v.length + ' msgs (reason=' + reason + ', pending=' + _pendingCount + ', checkpoint_task=' + !!_hasActiveTask + ', resume #' + _resumes + '/' + _autoResumeMax + ')');
      try { res.write('event: auto_resume\ndata: ' + JSON.stringify({ reason, pending_steps: _pendingCount, resume: _resumes, max_resumes: _autoResumeMax, from: _before, to: _msgs.v.length }) + '\n\n'); } catch (_) {}
      // 2026-09-13 P2b (老板: 模型失忆, 盘古要起作用): 续跑 = 压缩后的新起点,
      // 压缩可能切掉开工时注入的账本快照 — 这里剥旧账注重注最新账 (已读/已写/假路径/教训),
      // 模型续跑后第一眼就是真账, 不靠印象接着干。
      try {
        _msgs.v = _msgs.v.filter(m => !(m && m.role === 'system' && typeof m.content === 'string' && m.content.startsWith('# 任务账本')));
        const _resumeLedgerText = require('./task_ledger').renderLedgerForSession(_sessionId);
        if (_resumeLedgerText) _msgs.v.push({ role: 'system', content: _resumeLedgerText });
      } catch (_) {}
      if (_pendingCount > 0) {
        _msgs.v.push({ role: 'system', content: '[自动续跑] ' + reason + ', plan 还有 ' + _pendingCount + ' 个 pending 步骤 — 已自动压缩 + 续跑 (第 ' + _resumes + '/' + _autoResumeMax + ' 次). 当前步骤: ' + (_plan.current_step || '?') + '. 不要重复已完成的步骤。' });
      } else {
        _msgs.v.push({ role: 'system', content: '[自动续跑] ' + reason + ', 任务「' + String(_prev.goal || '').slice(0, 100) + '」尚未全部完成 — 已自动压缩 + 续跑 (第 ' + _resumes + '/' + _autoResumeMax + ' 次). 继续推进剩余工作, 不要重复已完成部分, 全部完成时调 task_done。' });
      }
      // 2026-10-22 (老板「走一步判断一步」· 换向那一档):
      //   判「停」在上面拦住了; 判「换向」**不能拦** —— 阻力压顶不等于活干完了,
      //   恰恰是「该接着干、但别再堆料」。所以放行, 但要把换向内容带进来,
      //   否则这一档就白判了: 续跑指令还在说「继续推进剩余工作」,
      //   模型只会**继续堆料** —— 而它上一轮刚判出「阻力压着、还没产出」。
      //
      //   这里刻意只**追加一条**, 不替换原指令: 换向是给原指令加的方向修正,
      //   不是另起一套任务。判「续」与没判过 → 一条都不加 (零影响)。
      try {
        const _spNow = require('./stop_point').readStopPoint(
          _sessionId, String(userInput || '').slice(0, 500));
        if (_spNow.hit && _spNow.verdict === 'redirect') {
          console.log('[j2-auto-resume] 六格判局判「换向」, 续跑但带换向指令 (reason=' + reason + ')');
          _msgs.v.push({ role: 'system', content: '[六格判局 · 换向] ' + String(_spNow.stop_reason || '')
            + '\n下一步: ' + String(_spNow.next_step || '')
            + '\n这一轮别再往我生者(产出)上堆料 —— 先解克我者(阻力), 解开一个再回头推产出。'
            + '解完阻力重新调 wuxing_judge 判一次六格, 别沿用这一档的结论。' });
        }
      } catch (_) {}
      const _doneNow2 = _plan ? (_plan.steps || []).filter(s => s.status === 'done').length : 0;
      _tc.saveTaskCheckpoint(_sessionId, Object.assign({}, _prev, {
        auto_resumes: _resumes,
        done_at_last_resume: _doneNow2,
        // 2026-09-14 (#1b): 文件产出基线 — 下次续跑拿 _prev.files_touched_count 跟它比
        files_at_last_resume: (typeof _prev.files_touched_count === 'number') ? _prev.files_touched_count : 0,
      }));
      return true;
    } catch (e) { console.warn('[j2-auto-resume] failed:', e.message); return false; }
  };
}

module.exports = { createAutoResume };
