'use strict';
/**
 * j2_context_inject.js — j2_agent_loop 拆分第 8 刀 (2026-12-18)
 *
 * 逐字搬出「上下文注入 + 工具→将灵反查 + 轮次活跃标记」这一族 (原主文件 L31-262):
 *   _toolAgentMapCache / _guaToolToAgent      工具名 → 将灵码 懒加载反查
 *   _markRoundActivity                         喂 watchdog 的 session 活跃时间戳
 *   _getL2Hint / _getGlobalRules               全局铁律 + L2 自适应提示 (各带 try/catch 兜底)
 *   _GAR_MARK                                  全局铁律幂等标记
 *   _identityLineFor / _hasGlobalRulesIn       worker/planner 身份行 + 整段幂等判定
 *   _injectGlobalRulesOnce                     4 个调用点共用的注入器 (幂等)
 *   _getSelfKnowledge / _readSelfKnowledge     盘古「家底」(64i/digest/痛觉日志) 只给主 agent
 *   _buildMemorySnapshot / _readMemorySnapshot 开局记忆快照 只给主 agent
 *
 * 依赖接缝 (init() 注入, 共享主文件同一份状态):
 *   _sessionLastRoundAt  = _sessionContainer._lastRoundAt (主文件 L61 那个引用, 同一个 Map)
 * 其余依赖 (_getGlobalRules/_getL2Hint/各 require) 都在本文件内逐字保留。
 * panguHelpers 主循环体仍要用, 主文件保留它的 require, 这里不重复。
 */

let _sessionLastRoundAt = null;

/** 主文件在 _sessionContainer 建好后调一次, 注入共享的 session 活跃时间 Map。 */
function init(deps) {
  if (deps && deps._sessionLastRoundAt) _sessionLastRoundAt = deps._sessionLastRoundAt;
}

// ============================================================
// 以下为原主文件 L31-262 逐字搬出
// ============================================================

// "谁的白名单里有这个工具"这个问题, 真源就是白名单本身, 所以这里懒加载 + 记忆化。
let _toolAgentMapCache = null;
function _guaToolToAgent(tool) {
  if (!_toolAgentMapCache) {
    const m = {};
    try {
      const _ROLES = require('../agents/sub-agent').ROLES || {};
      for (const [code, def] of Object.entries(_ROLES)) {
        for (const t of (def.tools || [])) {
          if (!m[t]) m[t] = code;   // 一个工具归一个将灵: 先到先得 (ROLES 声明序)
        }
      }
    } catch (_) { /* registry 没就绪: 反查为空, 指示条不亮, 不阻断主流程 */ }
    _toolAgentMapCache = m;
  }
  return _toolAgentMapCache[tool] || null;
}

// §0.33 逻辑已迁到 session_container (去重/限频/上限由 container.requestForceCompact 统一处理)
function _markRoundActivity(sessionId) { if (sessionId) _sessionLastRoundAt.set(sessionId, Date.now()); }

let _getL2Hint;
try { ({ getL2Hint: _getL2Hint } = require('../scripts/l2-miner.js')); }
catch (_) { _getL2Hint = () => ''; /* l2-miner 缺失时静默返空 */ }

// #5 全局 prompt 约束: 注入到 native + legacy 两路径 system 顶部
// 2026-09-03 修 #R80-sysinject: 同样 try/catch — getGlobalRules 内部 os.userInfo() sandbox 下抛 EACCES 会带挂整段
let _getGlobalRules;
try { ({ getGlobalRules: _getGlobalRules } = require('./global_agent_rules')); }
catch (_) { _getGlobalRules = () => '[你是 Pangu — 全局规则模块暂不可用, 以最小可用 system 继续]\n'; }

// 2026-10-15: 全局铁律注入必须**幂等**。
// 模型链 fallback (silent_failure → 换模型重试) 会带着已经注入过的 messages 递归调本函数
// (见下面 _runAgentLoopLegacyStream 里的 chain-switch), 而那次只剥空调 assistant 消息,
// 注入块留在数组里 → 再前置一份。实测一次请求叠到 3 份, 每份 5302 token,
// 占 28560 token 提示词的 56%, 而且逐份重复喂给本地模型 (每份 ≈ 18s prefill)。
const _GAR_MARK = '[运行环境 — 路径铁律]';

// 2026-10-16: 原来不管什么角色, 开头一律写死 "你是 Pangu" —— 于是子 agent 读到的是
// "你是 Pangu, 内部 127 个工具, 有 64 卦内核, 能改自己的代码", 而它实际是 executor,
// 手上只有 17 个工具、只该干被派的那一件事。这和"提示词说有 127 个工具而 schema 只给
// 17 个"是同一类错: 提示词在描述一个**它不是**的身份。worker 直接点名角色。
function _identityLineFor(scope, role, modeSuffix) {
  if (scope === 'worker' && role && role !== 'main') {
    return `你是 Pangu 的子 agent · ${role}。你只负责被派给你的这一件事, `
      + `完成或失败都要如实上报, 不代表主人, 不做你没被派的活。\n`;
  }
  // 2026-10-25 (第 82 批): **planner 不注入身份行**。
  //   拆解轮的身份是 dispatcher **自己那条** system 消息给的:
  //     「你是 Pangu 的主 agent (乾), 这一轮**只**负责一件事: 把主人的任务拆成 2~6 个…」
  //   再补一句「你是 Pangu」是**冲突**而不是补充 —— 那条 dispatcher 消息还带着
  //   ①-⑦ 七条铁律 (只能调 dispatch_subagents / 每刀自足 / 路径逐字照抄 /
  //   拆不动就别调工具…)。身份补一句不改行为, 只是多一层噪音。
  if (scope === 'planner') return '';
  return modeSuffix ? '你是 Pangu (' + modeSuffix + ')' : '你是 Pangu';
}

function _hasGlobalRulesIn(messages) {
  for (const m of messages || []) {
    if (m && typeof m.content === 'string' && m.content.indexOf(_GAR_MARK) === 0) return true;
  }
  return false;
}

function _injectGlobalRulesOnce(messages, idx, priorCtx, buildTail, scope, role) {
  // 判定粒度是**整个数组**, 不是目标那一条: 模型链 fallback / auto-resume 之后,
  // "最后一条 system" 可能已经变成新 push 进来的 WARNING, 逐条判定就会把同一段
  // 全局铁律塞进另一条消息, 变成第 2 份、第 3 份 (实测 at[7,8,11], 每份 6544 token)。
  if (_hasGlobalRulesIn(messages)) return false;
  const cur = String((messages[idx] && messages[idx].content) || '');
  // 2026-10-16: scope 决定下发哪一档。子 agent 拿 worker 档(铁律 3680→1577 tk,
  // 且不再注入 64i/digest/痛觉日志), 主 agent 一个字都不少。
  // 2026-10-25 (第 82 批): 三档。planner 用 **worker 档铁律**。
  //   理由: 全局铁律那 27 条分档的依据是"这条约束的是谁" ——
  //     worker 留的是诚实与工具纪律 (失败要明说 / 不能嘴上说 / 未完成禁止说完成),
  //     主 agent 独占的是"盘古怎么面对主人"+"盘古怎么管自己"
  //     (自我修改授权 / 卦先于推理 / 对话风格 / 按顺序一个来 / 大体量任务自拆)。
  //   拆解轮**既不面对主人也不管自己** —— 它只判"拆不拆、拆几刀、每刀干什么"。
  //   「大体量任务必须自拆」那条尤其不能给它: 拆解轮**就是**拆解器,
  //   再让它去自拆 = 让它自己当 dispatcher 派活, 双层调度。
  const _scope = (scope === 'worker' || scope === 'planner') ? scope : 'main';
  // 2026-10-16 实机取证 (executor 画像 msgs=7): worker 身份行原来只接在下面两个
  // unshift 兜底分支上, 而实机走的是**本函数**这条 (messages 里已经有 system 消息),
  // 于是 worker 全程只看到「你是盘古 (Pangu)」+「你是 Pangu 的 Executor」——
  // 从没被告知"你是子 agent, 只做被派的那一件事, 做完如实上报"。
  // 只给 worker 补: main 的身份本来就由 soul 块首行声明, 给 main 也补一遍会改动
  // 主 agent 的提示词 (回归风险, 没有对应收益)。
  const _idLine = (_scope === 'worker' || _scope === 'planner') ? _identityLineFor(_scope, role, '') : '';
  // 拆分第8刀: 自我认知 + 记忆快照 统一在这里拼 (unshift 兜底分支不再各拼一份, 防漂移)
  // 2026-10-25 (第 82 批): **planner 档不注入 priorCtx**。
  //   priorCtx 是**跨会话**的上下文 (最近 3 个会话的 checkpoint) ——
  //   里面装的是别的主人对别的活说的话, 甚至包含**上一轮的拆解轮 prompt**。
  //   拆解轮的活恰恰是**把任务切小**: 喂它上一轮的切法原文, 它只会照抄。
  //   主人这一轮的话 dispatcher 已经原样送进来了 (_planTask = _historyBlock + userInput),
  //   当前会话的历史在 _historyBlock 里 —— 那些才是它该看的。
  //
  //   ⚠ 判据必须落在**这里** (注入机制), 不能只靠取值处短路 ——
  //     _injectGlobalRulesOnce 有 4 个调用点 (legacy/native × 注入/兜底 unshift),
  //     少改一个就漏。作用域判断放在注入函数里, 一处管全部。
  //
  //   main 档照旧拿 —— 跨会话连续性是**主对话**的价值 (老板 2026-09-03 报的
  //   "没办法引用上一条 Session"), 一段都不能少。
  const _prior = (_scope === 'planner') ? '' : (priorCtx || '');
  messages[idx] = { ...messages[idx], content: _getGlobalRules(_scope) + _readSelfKnowledge(_scope) + _readMemorySnapshot(_scope) + _idLine + cur + _prior + buildTail };
  return true;
}
// 2026-09-17 全修: 自我认知注入 — 盘古必须知道自己有什么 (64i 真源 + digest 已有账本), 不许从零推算

let _getSelfKnowledge;
try {
  _getSelfKnowledge = () => {
    const fs = require('fs');
    const path = require('path');
    let parts = [];
    // 1. 64i 真源 (仓库内, 每次启动读目录树 + 关键数据摘要)
    try {
      const hex = require('../64i/hexagrams');
      const list = hex.HEXAGRAMS || hex;
      const sample = list.slice(0, 3).map(h => h.name + '(' + h.nature + ')').join('/');
      parts.push('[本体 64i 真源 — 你有这些数据, 消化/整理/对比 64 卦任务先查这里, 不许从 extracted/ 或记忆推算]\n' +
        '  apps/core/64i/hexagrams.js: ' + list.length + ' 卦完整定义 (卦辞/爻辞/八宫/纳甲/五行/nature) — 例: ' + sample + '\n' +
        '  前端 #/hexagrams 页面直接渲染此数据 — 改 64i = 改前端, 不是两份独立数据\n' +
        '  其他: hexagram_vector.js (二进制映射) / symbol_table.js (卦象符号) / yao_models.js (爻模型) / bagua_annotations.js (八卦万物类象)\n');
    } catch (_) {}
    // 1b. 位运算推理内核 (64卦二进制 → 确定性决策, 2026-11-24 老板拍)
    try {
      const inf = require('../64i/gua_inference');
      const enc = require('../64i/gua_encoding');
      parts.push('[本体 64i 推理内核 — 64卦=2^6完备态, 384爻=状态转移, 位运算驱动决策]\n' +
        '  64i/gua_inference.js: infer(binary, 动爻位) → 5卦位串(本/之/互/综/错) + 确定性决策(进/守/固/争/避)\n' +
        '  64i/gua_encoding.js: 万物→64态 编码 (时间/数字/物象/方位 四法)\n' +
        '  64i/yao_transform.js: 互/综/错 纯位运算 (互=位1-4‖2-5, 综=NOT, 错=XOR 111111)\n' +
        '  64i/yao_transitions.js: 384 爻状态转移矩阵 (哪爻动→下一态, 64×6=384行 + 64静态自持)\n' +
        '  用法: 起卦得 binary → infer → 拿 5 位串 + 决策做推理, 不查断语表 (零幻觉)\n');
    } catch (_) {}
    // 2. digest 已有账本 (易经仓库, 读 _STATUS 文件如果存在)
    try {
      // 语料库不在仓里 ⇒ 路径由 PANGU_CORPUS_ROOT 指向, 没配就不读 (不猜路径)。
      const _corpusRoot = (process.env.PANGU_CORPUS_ROOT || '').trim();
      const statusFile = _corpusRoot
        ? path.join(_corpusRoot, '易经', 'digest', '_STATUS_消化现状_20260917.md')
        : '';
      if (statusFile && fs.existsSync(statusFile)) {
        const head = fs.readFileSync(statusFile, 'utf8').split('\n').slice(0, 12).join('\n');
        parts.push('[digest 已有账本 — 动手前先看, 已有的不重写]\n' + head + '\n');
      }
    } catch (_) {}
    // 3. 痛觉日志 (最近 3 条)
    try {
      const painFile = path.join(require('os').homedir(), '.pangu/pain_log.md');
      if (fs.existsSync(painFile)) {
        const lines = fs.readFileSync(painFile, 'utf8').trim().split('\n');
        const recent = lines.slice(-6).join('\n');
        parts.push('[痛觉日志 — 最近的教训]\n' + recent + '\n');
      }
    } catch (_) {}
    return parts.length ? '\n' + parts.join('\n') : '';
  };
} catch (_) { _getSelfKnowledge = () => ''; }
// Defensive compatibility for sessions/processes that loaded the pre-2026-09
// variant where this value was accidentally initialized to a string.
const _readSelfKnowledge = (scope) => {
  // 2026-10-16 (老板: "子 agent 只做自己相关的"): **只给主 agent**。
  // 这三样是盘古的"家底", 不是 worker 的:
  //   [本体 64i 真源]     64 卦数据 —— worker 不做 64 卦任务, 也不该知道盘古有这些文件
  //   [digest 已有账本]   某次消化任务的现状 —— 与 worker 手上的活无关, 而且是**别人那次的快照**
  //   [痛觉日志]          主 agent 被老板骂后的教训
  // 实测这一块 ~800 token, 每个子 agent 每轮白背。worker 的纪律由 GLOBAL_AGENT_RULES
  // 的 worker 档负责(见 global_agent_rules.js 顶部的分档说明)。
  // 2026-10-25 (第 82 批): planner 同样返回空。
  //   自我认知那三样是盘古的"家底": 64i 卦表 / digest 已有账本 / 痛觉日志。
  //   拆解轮不查 64i (那是主对话和术数支线的事), 也不读 digest ——
  //   它这一轮唯一要判断的是"这活能不能切成 2~6 刀"。
  //   实测现场 39268686: 拆解轮那一轮自我认知占 6964 字 (占 in=15366 的 15%)。
  if (scope === 'worker' || scope === 'planner') return '';
  try {
    return typeof _getSelfKnowledge === 'function'
      ? _getSelfKnowledge()
      : (typeof _getSelfKnowledge === 'string' ? _getSelfKnowledge : '');
  } catch (_) {
    return '';
  }
};

// 2026-10-30 (第 173 批): 记忆快照注入 —— 盘古版的「开局自动 recall」。
//
// 老 openclaw 靠 `local.mo-memory-auto-recall` (每 30min) + `hooks.internal.bootstrap-extra-files`
// 把记忆当常驻文件注入每次会话。那条链退役了 (每 30min 拉起 597MB 运行时, 而唯一
// 消费者是已死的 gateway), 但**能力本身不能丢** —— 盘古这边 grep 不到任何等价的注入点。
//
// 口径跟 _readSelfKnowledge 一致: **只给主 agent** (worker/planner 档不注入)。
//   理由跟自我认知一样 —— 子 agent 每轮白背一段没有上下文的记忆是纯浪费
//   (实测: 自我认知那块 ~800 token, 每个子 agent 每轮都在付这个钱)。
// 全程 try/catch: 记忆不可用不许影响主流程 (注入抛错 ⇒ SSE 挂 ⇒ 客户端空回复)。
const _buildMemorySnapshot = (() => {
  try {
    const { buildMemorySnapshot } = require('./memory_snapshot');
    return () => buildMemorySnapshot();
  } catch (_) { return () => ''; }
})();
const _readMemorySnapshot = (scope) => {
  if (scope === 'worker' || scope === 'planner') return '';
  try {
    const s = _buildMemorySnapshot();
    return s ? '\n' + s + '\n' : '';
  } catch (_) {
    return '';
  }
};

module.exports = {
  init,
  _guaToolToAgent,
  _markRoundActivity,
  _identityLineFor,
  _hasGlobalRulesIn,
  _injectGlobalRulesOnce,
  _GAR_MARK,
  // 第19刀: 主循环 L1118/1147/1163/1192 还在调 _getL2Hint / _getGlobalRules,
  // 但这两个的**定义**在第8刀搬进了本文件 (模块级 let + require l2-miner 兜底), 没导出 →
  // 主循环里是 undefined → 一进 native/legacy 注入块就 ReferenceError (G12/G13 探针现场)。
  _getL2Hint,
  _getGlobalRules,
};
