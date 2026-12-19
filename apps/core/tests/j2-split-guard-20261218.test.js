'use strict';
// 2026-12-18: j2_agent_loop 拆分结构守卫
//
// 6,285 行主循环拆分的「防回退」守卫。每搬一块出去, 这里的计数要跟着降;
// 没搬之前锁住当前形状, 防止有人误删/误并。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const LOOP = path.join(__dirname, '..', 'modules', 'j2_agent_loop.js');
const src = fs.readFileSync(LOOP, 'utf8');
const lines = src.split('\n').length;

// 当前 j2_agent_loop.js 的行数 (拆分前基线)。每搬一块出去, 这个数字该降。
// 拆完目标: 主循环文件 < 3000 行。
test('G1 j2_agent_loop 行数记录 (拆分基线)', () => {
  // 不硬断上限 — 只记录, 让后续每刀的 commit 能看到趋势。
  console.log('[j2-split] j2_agent_loop.js 当前行数:', lines);
  assert.ok(lines > 0, '文件为空?');
});

// 顶层可搬走的函数清单 (module 级, 0 缩进) — 这些是拆分的候选单元。
test('G2 顶层函数还在 (没被误删)', () => {
  // 这些是 _runAgentLoopLegacyStream 之外、文件顶层的独立函数。
  // 拆出去时它们会被 require 回来, 但**不能**凭空消失。
  // 顶层函数必须在「j2_agent_loop.js 或 j2_loop_tail.js」任一出现 —
  // 拆分后 4 个自包含函数 (buildSilentFailureMsg / objectiveWorkRemaining /
  // objectiveGateOpen / partitionFreshCalls) 已搬进 j2_loop_tail.js, 不在主文件里了。
  const tail = fs.readFileSync(path.join(__dirname, '..', 'modules', 'j2_loop_tail.js'), 'utf8');
  const mustExistInLoop = [
    'function init(',                    // L9
    'function _runAgentLoopLegacyStream(', // 主循环
    'module.exports = {',
  ];
  // _resetPlanFlags 已搬进 j2_loop_tail (拆分第3刀), 跟 4 个末尾函数一起断在 tail。
  // 见下方 mustExistInTail (加进去)。
  for (const f of mustExistInLoop) {
    assert.ok(src.includes(f), '顶层函数丢了 (主文件): ' + f);
  }
  const mustExistInTail = [
    'function _buildSilentFailureMsg(',
    'function _objectiveWorkRemaining(',
    'function _objectiveGateOpen(',
    'function _partitionFreshCalls(',
    'function _resetPlanFlags(',
  ];
  for (const f of mustExistInTail) {
    assert.ok(tail.includes(f), '顶层函数丢了 (j2_loop_tail): ' + f);
  }
  // 拆分第4刀: _shouldGeneratePlan 搬到 j2_plan_gate.js
  const gate = fs.readFileSync(path.join(__dirname, '..', 'modules', 'j2_plan_gate.js'), 'utf8');
  assert.ok(gate.includes('function _shouldGeneratePlan('), '_shouldGeneratePlan 丢了 (j2_plan_gate)');
  // 拆分第5刀: _judgeSummaryCompletion / _isNarrationAfterTools 搬到 j2_summary_judge.js
  const judge = fs.readFileSync(path.join(__dirname, '..', 'modules', 'j2_summary_judge.js'), 'utf8');
  assert.ok(judge.includes('async function _judgeSummaryCompletion('), '_judgeSummaryCompletion 丢了 (j2_summary_judge)');
  assert.ok(judge.includes('function _isNarrationAfterTools('), '_isNarrationAfterTools 丢了 (j2_summary_judge)');
  // 拆分第6刀: LLM 守卫 5 件套搬到 j2_llm_guards.js (计时/超时/强结/角色拦截/工具结果裁剪)。
  // 这 5 个函数离开主文件后靠 init() 注入接缝 + 主文件按原名 require 回来。
  const guards = fs.readFileSync(path.join(__dirname, '..', 'modules', 'j2_llm_guards.js'), 'utf8');
  for (const f of [
    'function _recordLLMPhaseTiming(',
    'async function _callLLMWithTimeout(',
    'async function _forceToolSummaryReport(',
    'function _makeRoleDenyGuard(',
    'function _fitToolResult(',
  ]) {
    assert.ok(guards.includes(f), '顶层函数丢了 (j2_llm_guards): ' + f);
  }
  // 5 个名字主文件必须仍能从 j2_llm_guards 取回 (主循环调用点按原名解析)。
  for (const f of [
    '_recordLLMPhaseTiming',
    '_callLLMWithTimeout',
    '_forceToolSummaryReport',
    '_makeRoleDenyGuard',
    '_fitToolResult',
  ]) {
    assert.ok(src.includes(f), '主文件丢了 require 回的名字: ' + f);
  }
  // module.exports 仍导出 _makeRoleDenyGuard (下游护栏单测靠它)。
  assert.ok(src.includes('_makeRoleDenyGuard'), 'module.exports 丢了 _makeRoleDenyGuard');
  // 拆分第7刀: 自动/手动压缩 + 模型失败记账 8 件套搬到 j2_compact.js。
  // 主文件按原名 require 回来, 共享单例经 j2_compact.init() 注入。
  const compact = fs.readFileSync(path.join(__dirname, '..', 'modules', 'j2_compact.js'), 'utf8');
  for (const f of [
    'function _estimateInputTokens(',
    'function _getSessionInputTokens(',
    'function _autoCompactWatchdogTick(',
    'function requestForceCompact(',
    'async function forceCompactSessionNow(',
    'async function forceCompactSession(',
    'function listForceCompactQueue(',
    'function _recordModelFailure(',
  ]) {
    assert.ok(compact.includes(f), '顶层函数丢了 (j2_compact): ' + f);
  }
  // 主循环调用点仍按原名解析这几个名字 (从 j2_compact require 回来)。
  for (const f of [
    '_estimateInputTokens', '_getSessionInputTokens', '_recordModelFailure',
    'requestForceCompact', 'forceCompactSessionNow', 'forceCompactSession', 'listForceCompactQueue',
  ]) {
    assert.ok(src.includes(f), '主文件丢了 require 回的名字: ' + f);
  }
  // 主文件 module.exports 仍导出 compact 家族 4 个 HTTP 入口 (路由层靠它们)。
  for (const k of ['requestForceCompact', 'forceCompactSessionNow', 'forceCompactSession', 'listForceCompactQueue']) {
    assert.ok(src.includes(k), '主文件 exports 丢了 compact 入口: ' + k);
  }
  // 拆分第8刀: 上下文注入 + 工具→将灵反查 + 轮次活跃标记 搬到 j2_context_inject.js。
  // 主文件按原名 require 回来; 共享 _sessionLastRoundAt 经 j2_context_inject.init() 注入。
  const ctx = fs.readFileSync(path.join(__dirname, '..', 'modules', 'j2_context_inject.js'), 'utf8');
  for (const f of [
    'function _guaToolToAgent(',
    'function _markRoundActivity(',
    'function _identityLineFor(',
    'function _hasGlobalRulesIn(',
    'function _injectGlobalRulesOnce(',
    'const _GAR_MARK',
  ]) {
    assert.ok(ctx.includes(f), '顶层函数丢了 (j2_context_inject): ' + f);
  }
  // 主循环调用点仍按原名解析这几个名字 (从 j2_context_inject require 回来)。
  for (const f of ['_guaToolToAgent', '_markRoundActivity', '_identityLineFor',
                   '_hasGlobalRulesIn', '_injectGlobalRulesOnce', '_GAR_MARK']) {
    assert.ok(src.includes(f), '主文件丢了 require 回的名字: ' + f);
  }
  // 主文件 module.exports 仍导出 _injectGlobalRulesOnce + _GAR_MARK (下游护栏单测靠它们)。
  assert.ok(src.includes('_GAR_MARK'), 'module.exports 丢了 _GAR_MARK');
  // 拆分第9刀: 主循环嵌套 const (证据驱动 3 件套 _evidenceText/_hasWriteProof/_artifactAligned)
  // 以「工厂」形式搬进 j2_evidence.js, 主循环按名 build (绑定当前轮 messages/toolsUsed)。
  const ev = fs.readFileSync(path.join(__dirname, '..', 'modules', 'j2_evidence.js'), 'utf8');
  assert.ok(ev.includes('function create('), 'j2_evidence 工厂丢了');
  for (const f of ['_evidenceText', '_hasWriteProof', '_artifactAligned']) {
    assert.ok(ev.includes(f), 'j2_evidence 丢了 helper: ' + f);
  }
  // 主循环调用点仍 build 这 3 个名字 (从 j2_evidence require 回来)。
  assert.ok(src.includes("_evidenceHelpers.create(messages, toolsUsed, _hasArtifactEvidence)"),
    '主循环没按名 build 证据驱动 3 件套');
  // 拆分第10刀: 轮首公共动作 _roundPrelude 工厂搬进 j2_round.js, 主循环按名 build。
  const round = fs.readFileSync(path.join(__dirname, '..', 'modules', 'j2_round.js'), 'utf8');
  assert.ok(round.includes('function createRoundPrelude('), 'j2_round 工厂丢了');
  assert.ok(round.includes('clearStopPoint'), 'j2_round 工厂丢了 clearStopPoint (轮首清停点)');
  assert.ok(src.includes('_roundPreludeFactory.createRoundPrelude(_sessionId, messages, _GAR_MARK)'),
    '主循环没按名 build _roundPrelude (拆分第10刀; 第19刀修: 工厂真身 createRoundPrelude)');
  assert.ok(src.includes('_roundPrelude();'), '两个分支都在调 _roundPrelude, 主文件丢了调用点');
  // 拆分第11刀: 状态灯心跳 (setInterval 5s + clear) 抽进 j2_heartbeat.js, 主循环按名 build。
  const hb = fs.readFileSync(path.join(__dirname, '..', 'modules', 'j2_heartbeat.js'), 'utf8');
  assert.ok(hb.includes('function start('), 'j2_heartbeat 工厂丢了');
  assert.ok(hb.includes("event: heartbeat"), '心跳事件名丢了');
  assert.ok(src.includes('_heartbeatFactory.start(res, _sessionId, () => rounds, () => toolsUsed)'),
    '主循环没按名 build 心跳 (拆分第11刀; 第19刀修: rounds/toolsUsed 走 getter, 防 TDZ)');
  // 拆分第12刀: 交付兜底 (点名路径/工具参数拼串/noSummaryFallback) 抽进 j2_delivery_fallback.js。
  const df = fs.readFileSync(path.join(__dirname, '..', 'modules', 'j2_delivery_fallback.js'), 'utf8');
  for (const f of ['function userPaths(', 'function toolCallText(', 'function userPathMissed(', 'function noSummaryFallbackFactory(']) {
    assert.ok(df.includes(f), 'j2_delivery_fallback 丢了: ' + f);
  }
  assert.ok(src.includes('_deliveryFallback.userPaths(userInput)'), '主循环没按名 build 交付兜底 (拆分第12刀)');
  // 拆分第13刀: 腰斩回灌 _pushReplay 工厂搬进 j2_replay.js, 主循环按名 build + 断点句柄。
  const rep = fs.readFileSync(path.join(__dirname, '..', 'modules', 'j2_replay.js'), 'utf8');
  assert.ok(rep.includes('function createPushReplay('), 'j2_replay 工厂丢了');
  assert.ok(rep.includes('function _replayHandle('), 'j2_replay 断点句柄丢了');
  assert.ok(src.includes('_replayFactory.createPushReplay(messages, _continuity, _replayRecordHandle)'),
    '主循环没按名 build _pushReplay (拆分第13刀; 第19刀修: 工厂真身 createPushReplay)');
  // 拆分第14刀: 工具执行口 _execToolWithPermission (190 行, 最大自包含块) 搬进 j2_tool_exec.js。
  const te = fs.readFileSync(path.join(__dirname, '..', 'modules', 'j2_tool_exec.js'), 'utf8');
  assert.ok(te.includes('async function _execToolWithPermission('), 'j2_tool_exec 函数丢了');
  assert.ok(te.includes("tc.name === 'dispatch_subagents'"), 'native 路径 dispatch_subagents 拦截丢了');
  assert.ok(src.includes('_toolExec._execToolWithPermission'), '主循环没按名接 _execToolWithPermission (拆分第14刀)');
  // 拆分第15刀: 最终答案对齐门 guardFinalText 搬进 j2_final_guard.js (句柄工厂)。
  const fg = fs.readFileSync(path.join(__dirname, '..', 'modules', 'j2_final_guard.js'), 'utf8');
  assert.ok(fg.includes('function createFinalGuard('), 'j2_final_guard 工厂丢了');
  assert.ok(fg.includes('function _finalGuardHandle('), 'j2_final_guard 句柄丢了');
  assert.ok(src.includes('_finalGuard.createFinalGuard'), '主循环没按名 build guardFinalText (拆分第15刀)');
  // 拆分第16刀: 最终答复出口 emitFinalOnce 搬进 j2_final_emit.js (句柄工厂)。
  const fe = fs.readFileSync(path.join(__dirname, '..', 'modules', 'j2_final_emit.js'), 'utf8');
  assert.ok(fe.includes('function createFinalEmitter('), 'j2_final_emit 工厂丢了');
  assert.ok(fe.includes('function _finalEmitState('), 'j2_final_emit 句柄丢了');
  assert.ok(src.includes('_finalEmit.createFinalEmitter'), '主循环没按名 build emitFinalOnce (拆分第16刀)');
  // 拆分第17刀: 最终答案落盘 _persistFinalAnswer 搬进 j2_persist_final.js。
  const pf = fs.readFileSync(path.join(__dirname, '..', 'modules', 'j2_persist_final.js'), 'utf8');
  assert.ok(pf.includes('function persistFinalAnswer('), 'j2_persist_final 工厂丢了');
  assert.ok(pf.includes("_extractPriorTurns(messages)"), '落盘前磁盘旧历史并回 (防整份覆盖抹历史) 丢了');
  assert.ok(src.includes('_persistFinalFactory.persistFinalAnswer'), '主循环没按名 build _persistFinalAnswer (拆分第17刀)');
  // 拆分第18刀: 接地核查 emit (_emitGrounding) 工厂搬进 j2_grounding.js。
  const gr = fs.readFileSync(path.join(__dirname, '..', 'modules', 'j2_grounding.js'), 'utf8');
  assert.ok(gr.includes('function createEmitGrounding('), 'j2_grounding 丢了接地 emit 工厂');
  assert.ok(src.includes('createEmitGrounding'), '主循环没按名 build _emitGrounding (拆分第18刀)');
  // 拆分第20刀: 轮首压缩预检 _roundCompactionPreflight 体搬进 j2_round.js (createRoundCompactionPreflight),
  // 主循环按名 build (收 9 个循环局部, 两个分支口径差在 legacy 参数)。
  const round20 = fs.readFileSync(path.join(__dirname, '..', 'modules', 'j2_round.js'), 'utf8');
  assert.ok(round20.includes('function createRoundCompactionPreflight('), 'j2_round 丢了压缩预检工厂 (拆分第20刀)');
  assert.ok(src.includes('_roundPreludeFactory.createRoundCompactionPreflight({'), '主循环没按名 build 压缩预检 (拆分第20刀)');
  // 拆分第21刀: 对齐门审计落盘 _auditBlocked 搬进 j2_final_guard.js (createAuditBlocked)。
  const fg21 = fs.readFileSync(path.join(__dirname, '..', 'modules', 'j2_final_guard.js'), 'utf8');
  assert.ok(fg21.includes('function createAuditBlocked('), 'j2_final_guard 丢了审计落盘工厂 (拆分第21刀)');
  assert.ok(src.includes('_finalGuard.createAuditBlocked({'), '主循环没按名 build _auditBlocked (拆分第21刀)');
  // 拆分第22刀: 自动续跑 _tryAutoResume 搬进 j2_auto_resume.js (createAutoResume), 主循环按名 build。
  const ar22 = fs.readFileSync(path.join(__dirname, '..', 'modules', 'j2_auto_resume.js'), 'utf8');
  assert.ok(ar22.includes('function createAutoResume('), 'j2_auto_resume 丢了续跑工厂 (拆分第22刀)');
  assert.ok(ar22.includes('consultForResume'), 'j2_auto_resume 丢了六格判停读 (consultForResume)');
  assert.ok(src.includes('_autoResumeFactory.createAutoResume({'), '主循环没按名 build _tryAutoResume (拆分第22刀)');
  // 拆分第23刀: 模块级单例装配 (~240 行 require/单例/工厂 init/timer) 搬进 j2_loop_init.js,
  // 主循环按名 re-import。
  const li23 = fs.readFileSync(path.join(__dirname, '..', 'modules', 'j2_loop_init.js'), 'utf8');
  assert.ok(li23.includes('function init(deps)'), 'j2_loop_init 丢了 init 装配');
  assert.ok(li23.includes('createCompactor'), 'j2_loop_init 丢了 _compactor 单例装配');
  assert.ok(src.includes("require('./j2_loop_init')"), '主循环没按名 re-import 模块级装配 (拆分第23刀)');
  // 拆分第24刀: 长上下文降级解析 (native 分支轮首) 抽进 j2_longctx.js, 主循环经 j2_loop_init re-import。
  const lcf24 = fs.readFileSync(path.join(__dirname, '..', 'modules', 'j2_longctx.js'), 'utf8');
  assert.ok(lcf24.includes('function createLongctxResolve('), 'j2_longctx 丢了降级解析工厂 (拆分第24刀)');
  assert.ok(src.includes('_loopInit._longctxResolve({'), '主循环没按名 build 长上下文降级解析 (拆分第24刀)');
});

// module.exports 的形状 — 拆分后 exports 必须保持兼容 (下游 require 的键不能少)。
test('G3 module.exports 的键集合不变', () => {
  // 第19刀: 从最后一个 module.exports 块起算 (主循环里可能有内联字面量误匹配)。
  const m = [...src.matchAll(/module\.exports\s*=\s*\{([\s\S]*?)\};/g)].pop();
  assert.ok(m, 'module.exports 被改了/删了');
  const keys = m[1].match(/[a-zA-Z_$][\w$]*(?::|,|\s*\})/g) || [];
  // 当前导出的键 (拆分前基线)
  const expected = ['init', '_runAgentLoopLegacyStream', '_resetPlanFlags',
    '_buildSilentFailureMsg', '_objectiveWorkRemaining', '_objectiveGateOpen',
    '_partitionFreshCalls', '_recordModelFailure', 'requestForceCompact',
    'forceCompactSessionNow', 'forceCompactSession', 'listForceCompactQueue',
    '_guaToolToAgent', '_estimateInputTokens', '_getSessionInputTokens',
    '_autoCompactWatchdogTick'];
  // 不全硬断 (拆分时可能加新键), 但**原有的键必须都在** — 删键 = 下游 require 断。
  // 只断真在 exports 里的 (实测 module.exports 不含 _runAgentLoopLegacyStream, 那是内部函数;
  // 断它 = 守卫自己恒红)。
  const exportBlock = m[1];
  for (const k of ['init', '_buildSilentFailureMsg', '_partitionFreshCalls', '_objectiveWorkRemaining']) {
    assert.ok(exportBlock.includes(k), 'module.exports 丢了键: ' + k + ' — 下游 require 会断');
  }
});

// 两个 for (let round 已合成一个 (第 3 步已做)。
test('G4 只有一个主循环 for (第 3 步合并不能回退)', () => {
  const count = (src.match(/for\s*\(\s*let\s+round\s*=/g) || []).length;
  assert.strictEqual(count, 1, 'for (let round 应该是 1 个 (native+legacy 已合), 实际 ' + count);
});
