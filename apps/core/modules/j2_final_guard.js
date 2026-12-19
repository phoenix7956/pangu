'use strict';
/**
 * j2_final_guard.js — j2_agent_loop 拆分第 15 刀 (2026-12-18)
 *
 * 主循环体里「最终答案对齐门」guardFinalText (24 行, 9 个调用点): 模型给出的
 * 最终文本要先过 ① 证据主判 (_artifactAligned) ② 词法对齐 (_guardAnswerAlignment),
 * 被词法拦下时按 isFinal 记账 (_lastBlockedFinal / finalAlignmentBlocked)。
 *
 * 它读两个**可变**循环局部 (finalAlignmentBlocked / _lastBlockedFinal), 所以像
 * 第 13 刀的断点句柄那样抽成「持有句柄」工厂:
 *   const _flag = _finalGuardHandle();   // { blocked: false, last: '' }
 *   const guardFinalText = createFinalGuard(_flag, userInput, {
 *     _artifactAligned, _evidenceText, _guardAnswerAlignment, _alignmentQuestion,
 *   });
 * 签名 (text, isFinal) 逐字不变; _flag.blocked/_flag.last 等价原两个 let。
 */
function _finalGuardHandle() { return { blocked: false, last: '' }; }

function createFinalGuard(flag, userInput, deps) {
  const { _artifactAligned, _evidenceText, _guardAnswerAlignment, _alignmentQuestion } = deps;
  return (text, isFinal = true) => {
    const _clean = String(text || '').trim();
    // 证据主判: 答案锚定真实产出证据 → 直接对齐, 跳过词法 (防把真报告判跑题)
    if (_clean && _artifactAligned(_clean)) {
      flag.blocked = false;
      return _clean;
    }
    // 2026-10-01 修 (实锤): guardAnswer(question, answer, fallback, evidenceText) 第 3 参是 fallback。
    // 旧调用只传 3 个 → _evidenceText() 落进 fallback 槽, evidenceText 恒为 ''。两个后果:
    // (1) hasArtifactEvidence(answer, '') 开头就 return false → "有真证据就放行"的通道在本主路径全死;
    // (2) 整份 transcript (含 raw tool_result/OCR 原文) 变成 fallback 候选 → 答非所问时会把原始
    //     工具输出当答案返回, 正是本函数下方注释写的 "must never become the chat answer"。
    // j2_dispatcher.js:37 的 4 参调用一直是对的, 只有 agent loop 这条主路径错位。
    // 修法: fallback 传空 (拦下交给 ALIGNMENT_RETRY / _noSummaryFallback), 证据串走第 4 参。
    const guarded = _guardAnswerAlignment(_alignmentQuestion(userInput), _clean, '', _evidenceText());
    if (guarded.blocked) {
      if (isFinal) { flag.blocked = true; flag.last = _clean; }
      return '';
    }
    return guarded.text;
  };
}

/**
 * 拆分第21刀: 对齐门拦下的审计落盘 _auditBlocked (原主循环 22 行)。
 * 主循环按调用时刻 build: createAuditBlocked(ctx) → (reason) => void。
 * ctx 收 8 个循环局部 (值快照, 逐字等价原嵌套闭包读外层 let):
 *   sessionId / rounds / realToolsUsed / model / userInput / alignmentQuestion /
 *   finalFlag({last}) / alignNudges / taskDoneAccepted
 * 路径仍走唯一真源 state_paths (沙箱导出 PANGU_ALIGNMENT_AUDIT_FILE), 写盘体逐字保留。
 */
function createAuditBlocked(ctx) {
  const { sessionId, rounds, realToolsUsed, model, userInput,
    alignmentQuestion, finalFlag, alignNudges, taskDoneAccepted } = ctx;
  return (reason) => {
    try {
      const _fs = require('fs');
      // 2026-10-26 第 100 批: 路径走唯一真源 (modules/state_paths.js)
      //   沙箱导出 PANGU_ALIGNMENT_AUDIT_FILE ⇒ 测试链不再往生产 ~/.pangu 根目录写审计文件。
      const _auditFile = require('./state_paths').alignmentAuditFile();
      const _dir = require('path').dirname(_auditFile);
      if (!_fs.existsSync(_dir)) _fs.mkdirSync(_dir, { recursive: true });
      _fs.appendFileSync(_auditFile, JSON.stringify({
        ts: new Date().toISOString(), session_id: sessionId, reason: String(reason || ''),
        rounds, tools_used: realToolsUsed, model: (model && model.id) || 'unknown',
        user_input: String(userInput || '').slice(0, 1000),
        alignment_question: alignmentQuestion(userInput),
        blocked_final: String((finalFlag.last) || '').slice(0, 4000),
        align_nudges: alignNudges, task_done_accepted: !!taskDoneAccepted,
      }) + String.fromCharCode(10));
      console.warn('[j2] ALIGNMENT_BLOCKED_AUDIT: blocked final -> ' + _auditFile + ' (len='
        + String((finalFlag.last) || '').length + ')');
    } catch (_) {}
  };
}

module.exports = { _finalGuardHandle, createFinalGuard, createAuditBlocked };
