'use strict';
/**
 * j2_loop_init.js — j2_agent_loop 拆分第 23 刀 (2026-12-18)
 *
 * 主循环文件顶部的**模块级单例装配** (~240 行): 所有 require / 共享单例
 * (_sessionContainer / _compactor / _smartRouter / _planMode) / 工厂 init 调用 /
 * 自动压缩 timer / 各拆分模块按名 require 回来。这些是**加载期**一次性装配,
 * 不是循环逻辑 —— 抽出来让 j2_agent_loop.js 只留真·循环体。
 *
 * 装配顺序逐字保留 (有依赖: _j2Compact.init 要在 _compactor/_smartRouter 就绪后,
 * _autoCompactTimer 要在 _j2Compact 注入后注册)。module.exports 把块内所有
 * 主循环仍按名引用的符号 re-export, 对外 API 不变。
 */
let _deps = null;
function init(deps) {
  _deps = deps;
  // 拆分第6刀接缝: j2_llm_guards._callLLMWithTimeout 原读本文件模块级 _deps._callLLMForAgent,
  // 搬走后注入同一个函数真身 (init 由路由层调用, 行为零变化)。
  _llmGuards.init({ _callLLMForAgent: deps && deps._callLLMForAgent, _resolveRoundTimeoutMs });
}
const j2TransportAdapter = require('./j2_transport_adapter');
// 2026-08-24 修 (重构事故): _j2BatchCounter 模块级声明被 N5/R16 重构弄丢,
// 762 行 ++_j2BatchCounter → ReferenceError, native 路径每轮必炸 (老版 j2_agent_loop.js:218 有声明)
let _j2BatchCounter = 0;  // Bug A 修: batch_id 跨 round 全局递增, 不每次重置
// 2026-10-15 (本地 27B 现场): 提到模块级 — 原 _PROMISE_RE 声明在 indent 12 的嵌套块里,
// 而"强逼工具"分支在 indent 10, 引用不到 (ReferenceError)。这里给强逼判定用同一套信号。
const _J2_PROMISE_TEXT_RE = /让我|我来|我先|我会|接下来|继续深入|继续读|继续看|继续调|系统性|全部读|读完|全读|搜一下|先调(?:工具|子)?|立即补上|这就去|马上调|下面调|现在调|动手调|先查|先并发|先拉|摸清|探针|再补/;
// §0.31: 跨 session 上下文缓存 (每个 sessionId 只查一次 checkpoint dir)
let _priorCtxCache = null;

// 工具 → 将灵 code。**从 ROLES[].tools 反查, 全文件共用一份** (2026-10-18 身份统一)。
//
// 这张表在这个文件里被手抄过两遍, 值都是英文, 而两个下游都只认拼音:
//   ① 进度条 current_gua: `_CODE_TO_GUA['dispatcher']` → undefined → "哪一卦在推"全灭
//   ② active_agent 事件: 前端 findGua(agent) 匹配不上 → "哪个将灵在干活"从来不亮
// 手抄的表必然漂移 —— 角色改名它就死, 改白名单它就过期, 两边都不报错。
// §0.32: 手动压缩队列 (HTTP /api/pangu/admin/compact 触发, 下轮 round 优先执行)
// §0.63 (爹接棒 W3): SessionContainer 接管所有 session-scoped 状态 (替代裸 Map)
const { getContainer: _getSC } = require('./session_container');
const _sessionContainer = _getSC();
const { guardAnswer: _guardAnswerAlignment, isOrchestrationLeak: _isOrchestrationLeak, alignmentQuestion: _alignmentQuestion } = require('./answer_alignment');
const { isHeavyDigestTask: _isHeavyDigestTask } = require('./answer_alignment'); // 2026-09-12 铁律23 三次: 大体量任务共享谓词
const { hasArtifactEvidence: _hasArtifactEvidence } = require('./answer_alignment'); // 2026-09-12 七次: 证据锚点主判
// 2026-10-28: 连续性容器记主人原话, 不记注入块拼过的版本。
// 否则容器跟请求永远对不上, 每一轮都把上一轮再塞一遍进 messages。
// 口径真源在 j2_loop_shared (turnText / lastUserRaw), 别在这儿再抄一份。
const { turnText: _turnText, lastUserRaw: _lastUserRaw } = require('./j2_loop_shared');
const { isAnthropic: _isAnthropicModel } = require('./model_transport');
const _forceCompactQueue = _sessionContainer._compactQueue;
const _sessionLastRoundAt = _sessionContainer._lastRoundAt;
const _sessionCompactTickAt = _sessionContainer._compactTickAt;
const _sessionCompactMaxAttempts = _sessionContainer._opts.maxAttempts;
// 2026-09-16 一期②: 本 session 累计输入 token (交接触发用), 从共享 session state 读
// 2026-09-16: 估算消息数组的 input token (中文字≈2/char, 英文≈4/char 混合取 3), 供 metrics 无 usage 时回填
// watchdog 默认 60s 扫一次 (env PANGU_AUTO_COMPACT_INTERVAL_MS 可调)
// 2026-08-23 R16 修: STATUS_FOUNTAIN_GUARD 触发 → 实时把哑火 model push 进 _recordRecentFail
// 进程内 LRU 黑名单, 下次 route() 自动降权, 跨请求立即生效
let _smartRouter = null;
try { _smartRouter = require('./router/smart_router'); } catch (_) {}
// 2026-09-07 主人拍: "关了自动选择, 现在还不成熟, 等以后再说"
// 默认关闭；模型池成熟后通过环境变量显式开启。
const { isSilentFailFallbackEnabled, isRouterDemoteEnabled } = require('./j2_model_policy');
const j2Helpers = require('./j2_helpers');
// 2026-08-12 §R131-Phase3: L3 自适应 prompt 注入 (读 L2 当日聚合, 按天缓存于 l2-miner)
// 2026-09-03 修 #R80-sysinject (老板报"盘古突然换问题转不过来"): require 包 try/catch —
// 任一 require 失败 / getGlobalRules 内部 os.userInfo() 在某些 sandbox 抛 EACCES →
// 整段 system 注入抛错 → SSE 流挂掉, 客户端收到空回复/换问题。
const panguHelpers = require('./pangu_helpers');
// 2026-09-17 全修: 自我认知注入 — 盘古必须知道自己有什么 (64i 真源 + digest 已有账本), 不许从零推算
// 2026-08-02 路标 (盘古自排查盲点): 64 卦注入不在本文件装配 —
// 在 HTTP 入口 pangu_agent_stream.js: 非闲聊输入先经 gua_engine.castGua 起卦,
// _formatGuaFirstBlock 把卦象/真爻辞前缀进用户消息开头, 再流进本 loop。
// 另: dispatcher 子任务卦行在 j2_dispatcher.js _guaLine。grep "卦/gua" 请到那两处。
// TL-2 §3: 8 个 ErrorCode enum + Fallback hint registry (TL-2 必修 — 接进生产路径)
const { ErrorCode, wrapToolResult, wrapToolResultWithHooks, isRetryable, getFallbackHint } = require('./error_codes');
// 2026-08-16 P0-1: 断点续跑 — 每 round 落 checkpoint, 30min 内同 sessionId 自动恢复
const { saveCheckpoint, loadLatestCheckpoint } = require('./checkpoint');
// §0.61 (爹接棒 W2.1-2): 中间件框架 — silent-fail + think-strip (checkpoint/evo 框架就绪, 待 W2.5 接入避免双写)
const { MiddlewareChain, createSilentFailMiddleware, createThinkStripMiddleware } = require('./j2_middleware');
// 2026-08-30 §0.31: 跨 session 上下文注入 (新 session 自动读最近 1-3 个其他 session 的摘要)
const { loadRecentSessionContext, buildPriorContextPrompt } = (() => {
  try { return require('./prior_session'); } catch (_) { return { loadRecentSessionContext: () => [], buildPriorContextPrompt: () => '' }; }
})();
// 2026-08-16 P1-2: 危险操作人工审批 (新政 #7 安全治理)
const { requirePermission } = (() => { try { return require('./permission'); } catch (_) { return { requirePermission: null }; } })();
// 2026-08-16 P3: 算力 budget (新政 #8 全要素兜底: 银河算郎对位)
const budget = (() => { try { return require('./budget'); } catch (_) { return { recordRound: () => ({ok:true}), recordToolCall: () => ({ok:true}), snapshot: () => ({}), getBudget: () => null }; } })();
// TL-5 子项 A: Plan Mode (生成 plan, emit SSE event: plan)
const { PlanMode } = require('./plan_mode');
const _planMode = new PlanMode({ plansDir: '.plans/' });
// TL-6: Session Compaction (第 3 个 dead module 接入)
const { SessionCompaction, createCompactor, summarizeMessages } = require('./session_compaction');
// 用 factory 拿默认 config (messageThreshold=50, timeThreshold=0 — v1 改 20 + 30min)
// callLLM 必须 lazy 求值 (init() 之后 _deps 才存在, 用 thunk 函数延迟)
// §0.33 (2026-08-30): 自动压缩阈值全部 env 可调, 默认激进
//   PANGU_COMPACT_MSG_THRESHOLD  默认 50  (message count)
//   PANGU_COMPACT_TOK_THRESHOLD  默认 50000 (chars/4)
//   PANGU_COMPACT_TIME_THRESHOLD 默认 600000 (10min)
//   PANGU_COMPACT_IDLE_MS        默认 900000 (15min idle → 后台 watchdog 自动压)
const _compactor = createCompactor({
  messageThreshold: parseInt(process.env.PANGU_COMPACT_MSG_THRESHOLD || '50', 10),
  tokenThreshold: parseInt(process.env.PANGU_COMPACT_TOK_THRESHOLD || '50000', 10),
  timeThreshold: parseInt(process.env.PANGU_COMPACT_TIME_THRESHOLD || String(10 * 60 * 1000), 10),
  summarizeMessages: (msgs) => {
    const llm = _deps && _deps._callLLMForAgent;  // lazy 求值, 调时 _deps 已就绪
    return summarizeMessages(msgs, { callLLM: llm ? (m, opts) => llm(m, opts && opts.model, []) : null });
  },
});
// ============================================================
// L2 拆分 (2026-08-23): loop 公共件抽到 ./j2_loop_shared
// 主循环函数体保持原样, 只换 import 来源 — 行为零变化
// (公开导出 _looksLikeEmptyPlan / _resolveRoundTimeoutMs 等经由此处 re-export, 对外 API 不变)
// ============================================================
// W1.1 (爹接棒): 抽 inline guard 到 SM
const { createPlanGate } = require('./j2_plan_gate');
// 2026-12-18 拆分第6刀: LLM 守卫 5 件套 (计时/超时/强结/角色拦截/工具结果裁剪) 搬到 j2_llm_guards.js,
// 主循环按原名取回; 额度常量 TOOL_RESULT_MAX_CHARS 随函数一起搬 (run_trace 唯一真源)。
const _llmGuards = require('./j2_llm_guards');
const {
  _recordLLMPhaseTiming,
  _callLLMWithTimeout,
  _forceToolSummaryReport,
  _makeRoleDenyGuard,
  _fitToolResult,
  TOOL_RESULT_MAX_CHARS,
} = _llmGuards;
const _lcfModule = require('./longctx_fallback');
const _summaryCompletion = require('./summary_completion');
// 2026-10-23 (第 64 批): 超时这一族错误的分类 + 抢救 + 措辞, 唯一真源。
//   详见 modules/timeout_policy.js 的立库注释 (现场: b63-guagate3 撞 STREAM_TOTAL_TIMEOUT_390s,
//   而这一族错误原先**一种都不算基础设施错误**, 于是掉进一句根本不存在的「legacy 降级」)。
const _timeoutPolicy = require('./timeout_policy');

const {
  FOUNTAIN_REPEAT_THRESHOLD,
  WITHIN_TURN_DELTA_REPEAT,
  WITHIN_TURN_DELTA_MIN_LEN,
  WITHIN_TURN_TAIL_LOOP_LEN,
  WITHIN_TURN_TAIL_LOOP_HITS,
  WITHIN_TURN_TAIL_MIN_TOTAL,
  EMPTY_PLAN_MAX_NUDGES,
  _looksLikeEmptyPlan,
  _DANGEROUS_TOOL_NAMES,
  _isDangerousTool,
  TOOL_SELECTION_GUIDE,
  _DEFAULT_ROUND_TIMEOUT_MS,
  _LOCAL_ROUND_TIMEOUT_MS,
  _LOCAL_PROVIDERS,
  _isLocalModel,
  _resolveRoundTimeoutMs,
  _isQuotaError,
  _isInfraError,
  // 2026-10-23 (第 64 批): 超时与瞬断必须分开判 (见 modules/timeout_policy.js)。
  isTimeoutError: _isTimeoutError,
  _preferSameLocalRetry,
  _infraFailText,
  _quotaFailText,
  _j2SessionStates,
  _getOrCreateSessionState,
  PLAN_STATE_TTL_MS,
  _planStateIsStale,
  sanitizeRecalledContent,
  _formatRelevantMemories,
  _logSonaTrajectory,
  _persistSession,
  _injectSonaPatterns,
  _injectGoapPlan,
  _injectRelevantMemories,
  _emitStreamDelta,
  _startPrefillProgress,
  _emitThinkingEnd,
  _emitFinal,
  _j2DetectFountain,
  _stableStringify,
  wantsDirectAnswer,
  buildRoleToolFilter: _buildRoleToolFilter,
} = require('./j2_loop_shared');
// 2026-12-18 拆分第7刀: 自动/手动压缩 + 模型失败记账 8 件套 搬到 j2_compact.js,
// 主文件按原名 require 回来; 共享单例 (_sessionContainer/_compactor/_smartRouter/_j2SessionStates) 经 init() 注入。
const _j2Compact = require('./j2_compact');
const {
  _estimateInputTokens,
  _getSessionInputTokens,
  _autoCompactWatchdogTick,
  requestForceCompact,
  forceCompactSessionNow,
  forceCompactSession,
  listForceCompactQueue,
  _recordModelFailure,
} = _j2Compact;
// 注入共享单例 (此时 _sessionContainer/_compactor/_smartRouter/_j2SessionStates 均已就绪)
_j2Compact.init({ _sessionContainer, _forceCompactQueue, _compactor, _smartRouter, _j2SessionStates });
// 2026-12-18 拆分第8刀: 上下文注入 + 工具→将灵反查 + 轮次活跃标记 搬到 j2_context_inject.js,
// 主文件按原名 require 回来; 共享 _sessionLastRoundAt (= _sessionContainer._lastRoundAt) 经 init() 注入。
const _ctxInject = require('./j2_context_inject');
// 2026-12-18 拆分第9刀: 证据驱动 3 件套工厂 (主循环嵌套 const) 搬到 j2_evidence.js
const _evidenceHelpers = require('./j2_evidence');
// 2026-12-18 拆分第10刀: 轮首公共动作 (_roundPrelude) 工厂搬进 j2_round.js
const _roundPreludeFactory = require('./j2_round');
// 2026-12-18 拆分第11刀: 状态灯心跳 (setInterval 5s + clear) 抽进 j2_heartbeat.js
const _heartbeatFactory = require('./j2_heartbeat');
// 2026-12-18 拆分第12刀: 交付兜底 (点名路径 + 工具参数拼串 + noSummaryFallback) 抽进 j2_delivery_fallback.js
const _deliveryFallback = require('./j2_delivery_fallback');
// 2026-12-18 拆分第13刀: _pushReplay 腰斩回灌工厂搬进 j2_replay.js
const _replayFactory = require('./j2_replay');
// 2026-12-18 拆分第15刀: 最终答案对齐门 guardFinalText 搬进 j2_final_guard.js
const _finalGuard = require('./j2_final_guard');
// 2026-12-18 拆分第16刀: 最终答复出口 emitFinalOnce 搬进 j2_final_emit.js
const _finalEmit = require('./j2_final_emit');
// 2026-12-18 拆分第17刀: 最终答案落盘 _persistFinalAnswer 搬进 j2_persist_final.js
const _persistFinalFactory = require('./j2_persist_final');
// 2026-12-18 拆分第22刀: 自动续跑 _tryAutoResume 搬进 j2_auto_resume.js
const _autoResumeFactory = require('./j2_auto_resume');

const {
  _guaToolToAgent,
  _markRoundActivity,
  _identityLineFor,
  _hasGlobalRulesIn,
  _injectGlobalRulesOnce,
  _GAR_MARK,
  // 第19刀: _getL2Hint / _getGlobalRules 定义在 j2_context_inject, 主循环 L1118/1147/1163/1192 在用,
  // 之前没 re-export → undefined。
  _getL2Hint,
  _getGlobalRules,
} = _ctxInject;
_ctxInject.init({ _sessionLastRoundAt });
// 拆分第7刀: 空闲自动压缩 timer 挪到 j2_compact 注入之后 —— _autoCompactWatchdogTick 现由 j2_compact 提供,
// 必须等它 require + init 完再注册 (原来在 L69, 那时该名字还是本地定义)。
const _autoCompactTimer = setInterval(_autoCompactWatchdogTick, parseInt(process.env.PANGU_AUTO_COMPACT_INTERVAL_MS || '60000', 10));
if (typeof _autoCompactTimer.unref === 'function') _autoCompactTimer.unref();

// 2026-12-18 拆分第1刀: 主循环末尾 4 个自包含函数搬到 j2_loop_tail.js, 按名字 require 回来。
const {
  _buildSilentFailureMsg,
  _objectiveWorkRemaining,
  _objectiveGateOpen,
  _partitionFreshCalls,
  _resetPlanFlags,
  // 第19刀修: _READONLY_REPEAT_OK 跟 4 件套一起搬进了 j2_loop_tail (L14 注释),
  // 主循环 L2838/L3077 还在用 —— 之前没 re-export → 第一轮工具执行就 ReferenceError
  // (现场: execution_path=j2-native 后 22ms 就 failed, reason=_READONLY_REPEAT_OK is not defined)。
  // _stableStringify 已在 L168 从 j2_loop_shared 取过, 不重复声明。
  _READONLY_REPEAT_OK,
} = require('./j2_loop_tail');
// 2026-12-18 拆分第4刀: _shouldGeneratePlan (要不要先出 plan) 搬到 j2_plan_gate.js
const { _shouldGeneratePlan } = require('./j2_plan_gate');
// 2026-12-18 拆分第5刀: summary 判官 + 旁白判定搬到 j2_summary_judge.js (逐字同行为)
const { _judgeSummaryCompletion, _isNarrationAfterTools } = require('./j2_summary_judge');

// 2026-12-18 拆分第2刀: 接地证据 / 排盘证据收集器搬到 j2_grounding.js
const { createGroundingCollector, createEmitGrounding, createChartCollector } = require('./j2_grounding');
const { createLongctxResolve } = require('./j2_longctx');
// 主循环要用的块内符号, 全部 re-export (对外 API 不变, 内部按名 require 回来)。
module.exports = {
  _deps,
  init,
  j2TransportAdapter,
  _j2BatchCounter: () => _j2BatchCounter,
  setJ2BatchCounter: (n) => { _j2BatchCounter = n; },
  _J2_PROMISE_TEXT_RE,
  _priorCtxCache: () => _priorCtxCache,
  setPriorCtxCache: (v) => { _priorCtxCache = v; },
  _getSC, _sessionContainer, _guardAnswerAlignment, _isOrchestrationLeak, _alignmentQuestion,
  _isHeavyDigestTask, _hasArtifactEvidence, _turnText, _lastUserRaw, _isAnthropicModel,
  _forceCompactQueue, _sessionLastRoundAt, _sessionCompactTickAt, _sessionCompactMaxAttempts,
  _smartRouter: () => _smartRouter,
  isSilentFailFallbackEnabled, isRouterDemoteEnabled, j2Helpers, panguHelpers,
  ErrorCode, wrapToolResult, wrapToolResultWithHooks, isRetryable, getFallbackHint,
  saveCheckpoint, loadLatestCheckpoint, MiddlewareChain, createSilentFailMiddleware, createThinkStripMiddleware,
  loadRecentSessionContext, buildPriorContextPrompt, requirePermission, budget,
  PlanMode, _planMode, SessionCompaction, _compactor,
  createPlanGate, _llmGuards,
  _recordLLMPhaseTiming, _callLLMWithTimeout, _forceToolSummaryReport, _makeRoleDenyGuard, _fitToolResult, TOOL_RESULT_MAX_CHARS,
  _lcfModule, _summaryCompletion, _timeoutPolicy,
  FOUNTAIN_REPEAT_THRESHOLD, WITHIN_TURN_DELTA_REPEAT, WITHIN_TURN_DELTA_MIN_LEN,
  WITHIN_TURN_TAIL_LOOP_LEN, WITHIN_TURN_TAIL_LOOP_HITS, WITHIN_TURN_TAIL_MIN_TOTAL,
  EMPTY_PLAN_MAX_NUDGES, _looksLikeEmptyPlan, _DANGEROUS_TOOL_NAMES, _isDangerousTool,
  TOOL_SELECTION_GUIDE, _DEFAULT_ROUND_TIMEOUT_MS, _LOCAL_ROUND_TIMEOUT_MS, _LOCAL_PROVIDERS,
  _isLocalModel, _resolveRoundTimeoutMs, _isQuotaError, _isInfraError, _isTimeoutError,
  _preferSameLocalRetry, _infraFailText, _quotaFailText, _j2SessionStates, _getOrCreateSessionState,
  PLAN_STATE_TTL_MS, _planStateIsStale, sanitizeRecalledContent, _formatRelevantMemories,
  _logSonaTrajectory, _persistSession, _injectSonaPatterns, _injectGoapPlan,
  _injectRelevantMemories, _emitStreamDelta, _startPrefillProgress, _emitThinkingEnd,
  _emitFinal, _j2DetectFountain, _stableStringify, wantsDirectAnswer, _buildRoleToolFilter,
  _j2Compact, _estimateInputTokens, _getSessionInputTokens, _autoCompactWatchdogTick,
  requestForceCompact, forceCompactSessionNow, forceCompactSession, listForceCompactQueue,
  _recordModelFailure, _ctxInject, _evidenceHelpers, _roundPreludeFactory, _heartbeatFactory,
  _deliveryFallback, _replayFactory, _finalGuard, _finalEmit, _persistFinalFactory, _autoResumeFactory,
  _guaToolToAgent, _markRoundActivity, _identityLineFor, _hasGlobalRulesIn,
  _injectGlobalRulesOnce, _GAR_MARK, _getL2Hint, _getGlobalRules, _autoCompactTimer,
  _buildSilentFailureMsg, _objectiveWorkRemaining, _objectiveGateOpen, _partitionFreshCalls,
  _resetPlanFlags, _READONLY_REPEAT_OK, _shouldGeneratePlan, _judgeSummaryCompletion,
  _isNarrationAfterTools, createGroundingCollector, createEmitGrounding, createChartCollector,
  _longctxResolve: createLongctxResolve,
};
