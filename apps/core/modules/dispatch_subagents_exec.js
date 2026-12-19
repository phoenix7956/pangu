// ============================================================================
// dispatch_subagents 执行器 — 主循环侧
// ============================================================================
//
// 放在这里而不是 tools/index.js 的原因 (已核实, 别重新推导):
// tools 的执行 ctx 只有 { user, sessionId } —— **没有** res / model / configPath,
// 而派发要的三样全都在这儿: res (SSE 建卡 + 活性) / model (子 agent 继承) /
// configPath (角色档位)。塞进 tools 就得把这一整套从闭包里掏出来传进去, 反而更乱。
//
// 递归派发为什么不做: 没有深度闸门时这是 token 黑洞 —— 一个 executor 可以自己再拆
// 三个 executor, 子会话的 abort 域和账本都会失控。这里硬锁: 只有 main 角色能派,
// 子 agent 的白名单里根本没有这个工具名 (见 tools_schema MAIN_GENERAL_TOOLS_FOR_LLM
// 只给 main 加, 而角色白名单由 sub-agent.js ROLES.tools 独立给)。

const { createSubagentRunner } = require('./subagent_runner');
const { renderDispatchResult } = require('./dispatch_subagents_schema');

/**
 * 这一刀是不是**主 agent 自己干不了**的活?
 *
 * 2026-10-24 (第 79 批实测): 原来的单刀硬拦 (那个错码) 是个**代理判据** ——
 * 它拿"刀数"去代理"该不该派", 而这两样只在一种情况下相等: 主 agent 手上工具齐全。
 * 主 agent 一旦自己缺工具, 这个代理就判错了:
 *
 *   ① MCP 工具: 第 79 批刚定下「MCP 只给 worker, 不给 main」(main 一次拿到 44 个
 *      MCP 工具会造成选择噪声, 实测 82 个工具那版模型**一个工具都没调**, success=false)。
 *      于是「派一刀去查 MCP」**天生就是单刀** —— 这道闸等于把 MCP 派活堵死了。
 *   ② 将灵专属工具: web_fetch / weather_check / stock_quote / github_api / http_check …
 *      都不在 main 的 38 个里 (真源: MAIN_GENERAL_TOOLS_FOR_LLM)。
 *      「派 li 去查这一个网页」也是单刀。
 *
 * 实测代价 (probe79-mcp): 主 agent 派了一个**合法**的一刀 (kun 用 MCP 的 filesystem
 * 工具读 IDENTITY.md), 撞上 DISPATCH_SINGLE ⇒ 白烧一轮本地推理 ⇒ 拿回一句
 * 「这不该派活」⇒ 主 agent 改用 exec_command 自己干了。
 * 闸门省下的往返并不存在 —— 它自己**多造了一轮**。
 *
 * 所以判据换成真的那件事: **主 agent 自己调得到这个工具吗?**
 *   · 任务里点名了主 agent 调不到的工具 (MCP 工具 / 别的将灵白名单里的工具)
 *     ⇒ 这一刀必须外包 ⇒ 放行 (1 刀也派)。
 *   · 点名的工具主 agent 也有, 或者根本没点名 ⇒ 原来的纪律照旧: 自己干, 别派。
 *
 * 判据落在**真源表**上 (MAIN_GENERAL_TOOLS_FOR_LLM / sub-agent.js 的 ROLES.tools),
 * 不是提示词里的一句承诺。
 */
function _mainCallableTools() {
  try {
    const { MAIN_GENERAL_TOOLS_FOR_LLM } = require('./tools_schema');
    return new Set(Array.isArray(MAIN_GENERAL_TOOLS_FOR_LLM) ? MAIN_GENERAL_TOOLS_FOR_LLM : []);
  } catch (_) { return new Set(); }
}

// 别的将灵能调、主 agent 调不到的那些工具 (MCP 工具不在白名单里, 单独处理)
function _toolsMainCannotCall() {
  const mainSet = _mainCallableTools();
  const out = new Set();
  try {
    const roles = require('../agents/sub-agent.js').ROLES || {};
    for (const k of Object.keys(roles)) {
      for (const t of (roles[k].tools || [])) {
        if (t && !mainSet.has(t)) out.add(t);
      }
    }
  } catch (_) {}
  return out;
}

function _knifeNeedsToolMainLacks(taskText) {
  const text = String(taskText || '');
  if (!text.trim()) return false;
  // MCP: 主 agent 一个 MCP 工具都没有 (第 79 批的规矩), 任务里提到 MCP 就是"我调不到"
  if (/mcp/i.test(text)) return true;
  for (const t of _toolsMainCannotCall()) {
    if (text.indexOf(t) >= 0) return true;
  }
  return false;
}

// 2026-12-13: 模型的 JSON **后面常跟别的字** (本地 模型 尤其 爱 自言自语):
//   "Unexpected non-whitespace character after JSON at position 282" ⇒ 整轮 拆解 直接 废掉,
//   盘古 只好 走 确定性 兜底 拆分 (5 刀), 又多 几轮 又 多 几 分钟.
// 现在 改成 **取 第一个 配平 的 JSON 对象**, 尾巴 忽略 掉 —— 内容 一个字 不丢.
function _parseLooseJson(raw) {
  const t = String(raw == null ? '' : raw).trim();
  if (!t) return null;
  try { return JSON.parse(t); } catch (_) {}
  const start = t.indexOf('{');
  if (start < 0) return null;
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < t.length; i++) {
    const c = t[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
    } else {
      if (c === '"') inStr = true;
      else if (c === '{') depth++;
      else if (c === '}') {
        depth--;
        if (depth === 0) {
          try { return JSON.parse(t.slice(start, i + 1)); } catch (_) { return null; }
        }
      }
    }
  }
  return null;
}


function normalizeTasks(params) {
  // 模型的 JSON 常有三种歪法: 包在 raw 字符串里 / 直接给对象 / 给 {tasks:[...]} 外壳。
  // 这里全接住 —— 接不住的表现是"主 agent 调了工具但一把都没派出去", 而那正是
  // 这条链路最初要解决的问题, 不能自己再犯一次。
  let p = params;
  for (let i = 0; i < 2 && p && typeof p.raw === 'string'; i++) {
    try {
      const parsed = _parseLooseJson(p.raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) break;
      p = { ...parsed, ...Object.fromEntries(Object.entries(p).filter(([k]) => k !== 'raw')) };
    } catch (_) { break; }
  }
  if (!p || typeof p !== 'object') return [];
  let list = Array.isArray(p) ? p : (Array.isArray(p.tasks) ? p.tasks
    : (Array.isArray(p.subtasks) ? p.subtasks
      : (Array.isArray(p.sub_tasks) ? p.sub_tasks : null)));
  if (!list) return [];
    // 空 task 的刀派下去就是白烧一轮 —— 丢掉, 并在结果里告诉主 agent 少了哪几刀。
    //
    // 2026-12-17: 丢掉之前必须**按原下标重排 depends_on** —— 依赖是"第几刀"的语义,
    // 不是"原数组里的位置"。不重排的后果: 空刀被滤掉后, 下游刀的 depends_on 指向
    // 错位的刀 (空刀在首项时, 原 index 1 的依赖会落到新 index 0 上, 那可能是它自己,
    // 也可能是完全不相干的一刀), 调度在错的前置上硬跑, 比"没依赖"更隐蔽。
    // 指向被丢掉刀的下标直接删 —— 那个刀本来就不会跑, 等它等于白等。
    const keptIdx = [];
    const kept = [];
    list.forEach((t, origIdx) => {
      const norm = {
        agent: (() => {
          const rawName = String((t && (t.agent || t.role)) || 'kun').trim().toLowerCase();
          return require('../agents/gua-identity').resolveRole(rawName) || rawName;
        })(),
        task: String((t && (t.task || t.prompt || t.description)) || '').trim(),
        depends_on: Array.isArray(t && t.depends_on)
          ? t.depends_on
            .filter((n) => typeof n === 'number' || (typeof n === 'string' && /^\d+$/.test(n.trim())))
            .map((n) => Number(n))
            .filter((n) => Number.isInteger(n) && n >= 0)
          : [],
      };
      if (norm.task.length === 0) return; // 空刀丢掉, 下标不进 keptIdx
      keptIdx.push(origIdx);
      kept.push(norm);
    });
    const keptSet = new Set(keptIdx);
    // 原下标 → 新下标 映射 (keptIdx[k] = 原下标, 所以 orig → keptIdx.indexOf(orig))
    const origToNew = new Map();
    keptIdx.forEach((orig, newIdx) => origToNew.set(orig, newIdx));
    // 重排 depends_on, 三种情况分开:
    // ① keptSet.has(d): 上游保留 → 原下标映射到新下标
    // ② !keptSet.has(d) && d < list.length: 指向被滤掉的空刀 → 删掉, **但记下来**
    // ③ d >= list.length: 真越界 → 保留交给 validateTasks 报「越界」
    //
    // 2026-12-17 (Copilot 指出): ② 不再静默 —— 有效刀依赖被滤掉的空刀, 说明拆解本身有缺陷
    // (那把空刀本该有任务内容), 删掉依赖边 = 下游任务失去前置, 比「整份计划拒掉」隐蔽。
    // 改成: 把 ② 记进 _droppedDeps, 调用方据此拒整份计划。
    const listLen = list.length;
    const _droppedDeps = [];
    for (const t of kept) {
      for (const d of t.depends_on) {
        if (!keptSet.has(d) && d < listLen) {
          _droppedDeps.push({ task: t, origDep: d });
        }
      }
    }
    const out = kept.map((t) => ({
      ...t,
      depends_on: t.depends_on
        .filter((d) => keptSet.has(d) || d >= listLen)
        .map((d) => keptSet.has(d) ? origToNew.get(d) : d)
        .filter((d) => Number.isInteger(d)),
    }));
    if (_droppedDeps.length) out._droppedDeps = _droppedDeps;
    return out;
}

// 角色名校验。**拼音和英文都认** (2026-10-18 迁移)。
//
// 为什么必须两种都认: 规范名已经改成拼音, 但模型的先验里全是 analyzer/executor 这类
// 英文名 (提示词历史、checkpoint、别的项目经验)。这里只放行拼音的话, 模型吐一个
// `{"agent":"analyzer"}` 就被判"未知角色" —— **一刀都没跑, 整轮直接废掉**。
// 那不是容错, 那是自己给自己造一个新的线上故障。归一在 resolveRole 里做。
//
// 认不出来的角色按通用 loop 跑 (无白名单 = 全量工具) —— 派发器里已有这条降级路径,
// 不在这里硬拦, 否则一个错字就整轮废掉。
function validateTasks(tasks) {
  const errors = [];
  // 可派角色 = 8 将灵里真正有工具、能独立干活的 6 个 (qian/kan 无工具, 由主循环直接做)
  const _g = require('../agents/gua-identity');
  const DISPATCHABLE = new Set(['li', 'kun', 'dui', 'xun', 'zhen', 'gen']);
  // 报错文案里只列拼音 —— 列两套名字只会让模型更乱, 而它写英文本来就会被接受。
  const KNOWN = _g.GUA_ROLES.filter(r => DISPATCHABLE.has(r.code)).map(r => r.code);
  const list = Array.isArray(tasks) ? tasks : [];
  for (const t of list) {
    // resolveRole (不是 resolveRole): 必须和上面 normalizeTasks 用**同一个**解析器。
    // 两处不一致 = 校验放行、归一落空, 模型写的名字会一路带着英文往下走。
    const canonical = _g.resolveRole(t.agent);
    if (!canonical || !DISPATCHABLE.has(canonical)) {
      errors.push('未知角色 "' + t.agent + '" (可用: ' + KNOWN.join('/') + ')');
    }
  }
  // depends_on 越界/自依赖/环 = DAG 永远等不到上游, 会在 dagGuard 里被降级全放出, 白等一圈。
  // 三样必须都在**派发前**拒掉: 降级并行的表现是「任务照跑、结果照收」, 但下游
  // 简报里的上游引用全空 —— 模型拿不到上游产出还硬写结论, 比直接报错隐蔽得多。
  // (depends_on 可能压根不是数组 —— 模型给成字符串/数字是常事, 所以这里不假设形状)
  for (const t of list) {
    for (const d of (Array.isArray(t.depends_on) ? t.depends_on : [])) {
      if (d >= list.length) {
        errors.push('depends_on 下标 ' + d + ' 越界 (只有 ' + list.length + ' 刀)');
      }
    }
  }
  // 自依赖: d === i, 自己永远等不到自己。normalizeTasks 只滤数值形状, 不滤语义。
  for (let i = 0; i < list.length; i++) {
    const deps = Array.isArray(list[i].depends_on) ? list[i].depends_on : [];
    if (deps.includes(i)) {
      errors.push('第 ' + (i + 1) + ' 刀 depends_on 指向自己 (下标 ' + i + '), 自依赖不合法, 请去掉');
    }
  }
  // 环: 拓扑染色 (白=未访问 灰=在栈 黑=已完)。有环就点名整条环上的刀,
  // 让模型知道该断哪一刀, 而不是一句「有环请修改」。
  // 依赖只指向前面的合法下标且无自依赖时本检查也天然通过, 开销 O(n^2) 级、n 很小。
  const color = new Array(list.length).fill(0);
  const depOf = list.map((t) => (Array.isArray(t.depends_on) ? t.depends_on : []));
  for (let i = 0; i < list.length; i++) {
    if (color[i] !== 0) continue;
    const stack = [];
    const walk = (v) => {
      if (color[v] === 1) {
        const cycle = stack.slice(stack.indexOf(v)).concat(v);
        errors.push('depends_on 存在循环依赖 (第 '
          + cycle.map((x) => x + 1).join(' → ')
          + ' 刀互为上下游), 请断掉其中任意一刀的依赖');
        return;
      }
      if (color[v] === 2) return;
      color[v] = 1;
      stack.push(v);
      for (const d of depOf[v]) {
        if (d < list.length && d !== v) walk(d);
      }
      stack.pop();
      color[v] = 2;
    };
    walk(i);
  }
  return errors;
}

/**
 * 跑一次主 agent 自派。返回 tool result 形状 { name, ok, content }。
 *
 * 不传配额快速失败钩子 —— 那是 dispatcher 的**收口政策**, 主循环这边不同:
 * 一刀全挂了就如实告诉主 agent (工具结果里写明白), 由主 agent 自己决定怎么跟主人说。
 * 这也是 createSubagentRunner 里钩子可选的意义。
 */
async function runDispatchSubagents({
  params, model, req, res, sessionId, opts, userInput, configPath,
  // planOnly: 只收方案, 一刀都不跑 —— dispatcher 用它把"拆解决定权"交给主 agent,
  // 而派发和收口仍留在 dispatcher 那条成熟路径上 (合成/对账/验收全不动)。
  // 不这么做就得连 synthesis + 验收闭环一起重写, 那是拿高风险换一个抽象上的整齐。
  planOnly, onPlanned,
}) {
  const name = 'dispatch_subagents';
  const tasks = normalizeTasks(params);
  // 2026-12-17: 空刀被滤掉但下游刀依赖它 — 拆解本身有缺陷, 拒整份计划, 不让下游失去前置。
  if (Array.isArray(tasks._droppedDeps) && tasks._droppedDeps.length) {
    const lines = tasks._droppedDeps.map((dd) =>
      '刀「' + String(dd.task.task).slice(0, 60) + '」依赖第 ' + (dd.origDep + 1) + ' 刀, 但那把刀是空 task 被滤掉了');
    return {
      name, ok: false,
      content: 'DISPATCH_EMPTY_DEP: 有刀依赖了空任务 (被滤掉的刀), 前置工作未完成, 整份计划被拒:\n- '
        + lines.join('\n- ')
        + '\n该怎么办: 把那把空 task 的刀补上内容再派; 或者删掉对它的 depends_on 让下游独立。',
    };
  }
  if (!tasks.length) {
    return {
      name, ok: false,
      content: 'DISPATCH_NO_TASKS: 没解析出任何可派的刀。参数形状应该是 '
        + '{"tasks":[{"agent":"li","task":"...","depends_on":[]}]}。'
        // 示例必须是拼音 —— 这条文本会原样回给模型当它自己写的形状的样板。
        // 之前这里示范 "analyzer", 而 schema 的 enum 是拼音: 两份样板摆在一起,
        // 模型照着哪个写都不算错, 但只有一边接得住。
        + '(角色只能用拼音: ' + require('../agents/gua-identity').GUA_CODES.join('/') + ')。'
        // 这条必须自带"怎么办", 不能靠下一条错误码的字顺带被扫到:
        // 以前它只说了形状对不对, 主 agent 收到"没解析出刀"却不知道该改什么,
        // 于是原样重发一遍或者干脆自己编个结论。测试 T6 之前是**蒙对**的 ——
        // 它在 500 字窗口里扫到了紧挨着的 DISPATCH_SINGLE 的"或者别派"。
        + '该怎么办: 每个刀对象必须有非空 task; 确认 JSON 键名是 tasks/task/agent/depends_on;'
        + '若这活本来就该自己动手做, 就别派活。',
    };
  }
  if (tasks.length === 1) {
    // 一件事该不该派活, 取决于**主 agent 自己能不能干** (见 _knifeNeedsToolMainLacks 的注释)。
    // 能干 ⇒ 拿并行机制干一件自己能干的活 = 多一轮往返, 拦下;
    // 不能干 (MCP 工具 / 将灵专属工具) ⇒ 这一刀天生就是外包, 放行。
    if (!_knifeNeedsToolMainLacks(tasks[0].task)) {
      return {
        name, ok: false,
        content: 'DISPATCH_SINGLE: 只解析出 1 刀, 而这一刀做的事**你也能做** —— '
          + '别拿并行机制干一件自己能干的活 (白多一轮往返)。'
          + '该怎么办: 自己直接做; 要真派就把 ≥2 刀一次给全; '
          + '只有将灵才有工具的活 (MCP 工具 / web_fetch / weather_check 这类), '
          + '在任务里点名那个工具, 这次就放行。',
      };
    }
    console.log('[dispatch] 单刀放行: 这一刀点名的工具主 agent 自己调不到 '
      + '(MCP / 将灵专属) ⇒ 这一刀值得外包');
  }
  const errs = validateTasks(tasks);
  if (errs.length) {
    return {
      name, ok: false,
      content: 'DISPATCH_INVALID: 派活参数有问题, 这次一刀都没跑 (别重发同样的参数):\n- '
        + errs.join('\n- '),
    };
  }

  if (planOnly) {
    try { if (typeof onPlanned === 'function') onPlanned(tasks); } catch (_) {}
    return {
      name, ok: true,
      content: 'PLAN_ONLY: 已记录 ' + tasks.length + ' 刀 ('
        + tasks.map((t) => t.agent).join('/')
        + ')。本轮**不执行** —— 执行方接手。这一轮到此结束, 不要输出文字分析, 不要自己动手做。',
    };
  }

  const results = [];
  let runner;
  try {
    runner = createSubagentRunner({
      // req 必须往下传: 子 loop 靠它接"主人关掉页面", 不传就是关页面后
      // 子 agent 继续烧 token 烧到跑完 (从 dispatcher 闭包搬到共享模块时最容易丢的一根线)。
      req: req || null,
      res,
      sessionId,
      userInput: userInput || '',
      model,
      configPath,
      opts: opts || {},
      subTasks: tasks,
      results,
      guaLine: '',
      dialogImages: (opts && opts.dialogImages) || [],
      // 子 agent 跑的就是**这个** loop —— 同一个实现, 不另起一条路径。
      // 递归锁: runner 里传 role = 子 agent 名, 而 dispatch_subagents 只在 main 集里,
      // 所以孙子那一层根本看不到这个工具名。
      runSubAgentLoop: (msgs, mdl, rq, rs, op) => _runSubAgentLoop(msgs, mdl, rq, rs, op),
      // 2026-10-28 (现场 /api/pangu/agent/stream 实跑抓原始 SSE 抓到):
      //   这里原来传的是 `_safeResWrite(res)` —— 一个 **2 参** 闭包 `(ev, data)`;
      //   而 subagent_runner.js 里是按 **3 参** 约定 `safeResWrite(res, event, data)` 调的。
      //   两边对不上 ⇒ 第一个实参 res 被当成事件名, 第二个实参 'status'/'sub_agent_start'
      //   被当成载荷, 于是线上真实收到的是:
      //       event: [object Object]
      //       data: "sub_agent_start"
      //   前端 switch(eventName) 认不出 ⇒ **一张子 agent 卡都建不起来** (老板现场:
      //   "第一次以后调用子agent和工具都不显示")。
      //   修法: 签名跟 pangu_helpers.safeResWrite / j2_dispatcher 注入的那份**同构**,
      //   3 参 (res, event, data), 调用方直接传函数本身, 不再闭包 res。
      safeResWrite: _safeResWrite,
      ctxForSubagent: (mode, taskText, excludePaths) =>
        _ctxForSubagentForTask(sessionId, taskText, excludePaths),
    });
    await runner.runAll();
  } catch (e) {
    try {
      res.write('event: error\ndata: ' + JSON.stringify(
        { error: 'dispatch_subagents failed: ' + e.message, ts: Date.now() }) + '\n\n');
    } catch (_) {}
    return {
      name, ok: false,
      content: 'DISPATCH_ERROR: 派发机制抛错, 一刀都没跑成: ' + String(e.message).slice(0, 300)
        + '\n【怎么办】别把这当成"子 agent 没产出", 如实告诉主人派发本身失败了。',
    };
  }

  const rendered = renderDispatchResult(results, { perAgentChars: 1200 });
  try {
    res.write('event: sub_agent_dispatch_done\ndata: ' + JSON.stringify({
      count: results.length,
      agents: results.map((r) => r.agent),
      failed: results.filter((r) => r.error).length,
      ts: Date.now(),
    }) + '\n\n');
  } catch (_) {}
  return { name, ok: rendered.ok, content: rendered.content };
}

// 这个 loop 自己不能 require 自己 (循环依赖), 由 j2_agent_loop 注入。
let _loopRef = null;
function registerLoop(loopRef) { _loopRef = loopRef; }
function _runSubAgentLoop(messages, model, req, res, opts) {
  if (!_loopRef || typeof _loopRef._runAgentLoopLegacyStream !== 'function') {
    throw new Error('dispatch_subagents_exec 还没注册主循环 (registerLoop 未调用)');
  }
  return _loopRef._runAgentLoopLegacyStream(messages, model, req, res, opts);
}

// 2026-10-28: 签名改成 3 参 (res, event, data) —— 跟 modules/pangu_helpers.js 的
// safeResWrite、以及 j2_dispatcher 注入给 subagent_runner 的那一份**逐字同构**。
// 原来这里是 2 参闭包, 而调用方 (subagent_runner.js) 传的是 (res, event, data),
// 于是 res 变成事件名 → "event: [object Object]" → 前端认不出 → 子 agent 卡建不起来。
// 详见上面 createSubagentRunner 里 safeResWrite 那一处的现场取证注释。
function _safeResWrite(res, ev, data) {
  try { res.write('event: ' + ev + '\ndata: ' + JSON.stringify(data || {}) + '\n\n'); }
  catch (_) {}
}

// 按本次作业文本挑相关上下文 (与 dispatcher 同一个 buildScopedContext, 同一套判据)
function _ctxForSubagentForTask(sessionId, taskText, excludeScopePaths) {
  try {
    const sc = require('./session_container').getContainer();
    const live = sc.buildScopedContext(sessionId, {
      taskText: String(taskText || ''),
      includeFindings: true,
      upToTurns: 12,
      excludeScopePaths: excludeScopePaths || [],
    });
    if (!live) return undefined;
    return { turns: live.turns || [], findingsBlock: live.findingsBlock || '', rootId: live.rootId };
  } catch (_) { return undefined; }
}

module.exports = {
  runDispatchSubagents,
  registerLoop,
  normalizeTasks,
  validateTasks,
  // 2026-10-24 (第 79 批): 单刀放行的判据, 导出给测试直接打 (别让测试去数源码字符)。
  _knifeNeedsToolMainLacks,
  DISPATCH_TOOL_NAME: 'dispatch_subagents',
};
