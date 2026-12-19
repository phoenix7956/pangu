'use strict';
/**
 * j2_tool_exec.js — j2_agent_loop 拆分第 14 刀 (2026-12-18)
 *
 * 主循环体里最大的自包含块: _execToolWithPermission (190 行, 工具执行 + 权限门 +
 * MCP/普通工具分派 + 角色拦截 + budget 记账 + 结果回灌)。
 * 搬成模块级函数, 第 4 形参 ctx 收 17 个原循环局部 (模块级共享 + 每轮状态):
 *   模块级: TOOLS / _deps / _execMcpTool / _isMcpToolName / _j2ExecuteToolCalls /
 *           wrapToolResultWithHooks
 *   每轮态: _roleDeny / _roleForThisLoop / _permShouldAsk / _role_denied_count
 *           / model / opts / req / res / userInput
 * 体逐字摘自原文件 (只把 8 空格缩进减 4 + 加 ctx 解构), 零行为变化。
 * 主循环调用点 (原 L3082) 改成 _toolExec._execToolWithPermission(tc, _sessionId, res, ctx)。
 */
async function _execToolWithPermission(tc, sessionId, res, ctx) {
  const {
    TOOLS, _deps, _execMcpTool, _isMcpToolName, _roleDeny, _roleForThisLoop,
    _permShouldAsk, wrapToolResultWithHooks,
    model, opts, req, userInput,
  } = ctx || {};
  // 第19刀修: 审批闸门 requirePermission 原定义在主循环模块级 (j2_agent_loop L79),
  // 搬进本文件后没跟过来 → 这里 undefined, 审批分支 (L187/L192) 整个短路失效。
  // 按原主循环模块级同款 try/require 口径在本文件内定义 (行为零变化)。
  const { requirePermission } = (() => { try { return require('./permission'); } catch (_) { return { requirePermission: null }; } })();

      // P3 算力 budget (新政 #8 全要素兜底) — 每次 tool call 计数
      try {
        const _bCheck = budget.recordToolCall(sessionId);
        if (!_bCheck || !_bCheck.ok) {
          try { _res.write('event: budget_exceeded\ndata: ' + JSON.stringify({ session_id: sessionId, exceeded: _bCheck && _bCheck.exceeded, ts: Date.now() }) + '\n\n'); } catch (_) {}
          return { ok: false, _budget_denied: true, error: '[budget] 算力预算耗尽: ' + (_bCheck && _bCheck.exceeded || 'unknown') };
        }
      } catch (_) { /* budget 模块异常不阻断执行 */ }
      // 2026-10-17 (实跑 q-1792249178899 的教训): dispatch_subagents 必须在这里拦,
      // 拦在 legacy 那份 (:4150) **不够** —— native 路径根本不经过那儿。
      //
      // 实跑形状: 主 agent (role=main, 工具笼已关成 2 个) 老实调了
      // dispatch_subagents, 但调用是从 native 轮 (:3003 → 本函数) 下去的,
      // 撞上 `TOOLS[tc.name](...)` —— dispatch_subagents 按设计**不在 TOOLS 表里**
      // (那边 ctx 只有 {user, sessionId}, 拿不到 res/model/configPath),
      // 于是 "TOOLS[tc.name] is not a function", 主 agent 拿到的是工具崩溃而不是拆解结果。
      //
      // 为什么之前没发现: 假 loop 打的是 legacy 分支, native 分支根本没被覆盖到。
      // 所以这里放**两个**拦截点不是重复 —— native / legacy 是两条互不相交的路,
      // 少任何一个都会出现「配了但不生效」且**不报错**的静默失败。
      if (tc.name === 'dispatch_subagents') {
        try {
          // ⚠️ 本块**不许**写裸 path.join —— path 在本文件里是**块级**局部 require
          // (:260 自我认知注入块 / :3870 task_done 块), 不是模块级, 落到本块作用域外
          // 就是 ReferenceError ("path is not defined"), 派活链路当场断掉。
          // 实跑 q-1792249305xxx 就是这么炸的。
          // 节点配置路径现在走 config/node_config.js 解析 (第 109 批), 这里压根不用拼路径。
          try { _res.write('event: status\ndata: ' + JSON.stringify({
            stage: 'dispatching',
            message: '主 agent 拆成 ' + ((tc.params && tc.params.tasks && tc.params.tasks.length) || '?')
              + ' 刀, 派给将灵并行执行...',
            ts: Date.now(),
          }) + '\n\n'); } catch (_) {}
          return await require('./dispatch_subagents_exec').runDispatchSubagents({
            params: tc.params,
            model,
            req,
            res: _res,
            sessionId,
            opts: opts || {},
            userInput,
            planOnly: Boolean(opts && opts.planOnlyDispatch),
            onPlanned: opts && opts.onPlanned,
            configPath: (_deps && _deps.CONFIG_PATH)
              || require('../config/node_config').resolveNodeConfigPathOrEmpty(),
          });
        } catch (e) {
          return {
            ok: false,
            error: 'DISPATCH_EXCEPTION: ' + String((e && e.message) || e).slice(0, 300),
          };
        }
      }
      // 2026-10-16 (现场取证 session request-1792124456972-8cekw6#sub-0-analyzer):
      // analyzer 是只读角色, prompt 里写着「只读角色跑写命令会被直接拒 (ROLE_READ_ONLY),
      // 不弹审批也没有例外」—— 但**那句话当时是假的**。
      //   2026-10-14 那道闸门只加在 sub-agent.js 的执行器里, 而 planner 拆出来的子任务
      //   走的是本文件 (_roleForThisLoop = 'analyzer'/'checker'/...),
      //   j2_agent_loop.js:634 注释自己就写着「不经过 sub-agent.js」。
      //   现场后果: analyzer 用 `cat > /tmp/... <<EOF` 真的写出了文件, 一次没被拦。
      // 这是「注释 ≠ 隔离」那条铁律的原样复发 —— 规则写在 prompt 里, 执行层没接线。
      // 放在 budget 之后 / shouldAsk 之前: 只读边界**不受**沙箱开关和审批级别影响,
      // 跟 sub-agent.js:872 的纪律保持一致 (老板关掉 sandbox 是信任主循环, 不是授权删文件)。
      // 判定自身出错时按拒绝处理 (fail-closed) —— 与 action_policy.checkRoleAction 同源语义。
      // 判定和副作用**刻意分开**: try 只包住 checkRoleAction 这一次调用, 判定自身
      // 出错就立刻 fail-closed 返回; 记账/留痕/扣预算这些副作用放在守卫外面。
      // (早先把副作用也塞在 try 里, 一来 fail-closed 的语义被稀释 —— 万一副作用
      //  自己抛错, 错误信息会被记到"权限判定出错"名下; 二来守卫越堆越长,
      //  role-gate-wiring 的 W4 锚在"判定调用 + catch"这一段上, 加长了就得跟着放宽窗口。)
      let _roleAction = null;
      let _roleActionErr = null;
      try {
        _roleAction = require('./action_policy').checkRoleAction(_roleForThisLoop, tc.name, tc.params || {});
      } catch (_e) {
        _roleActionErr = _e;
      }
      if (_roleActionErr || (_roleAction && !_roleAction.ok)) {
        const _reason = _roleActionErr
          ? '权限判定自身出错, 按拒绝处理 (fail-closed): ' + String((_roleActionErr && _roleActionErr.message) || _roleActionErr)
          : _roleAction.reason;
        console.warn('[action_policy] BLOCK ' + _roleForThisLoop + ' → ' + tc.name + ': ' + _reason);
        // 按**工具名**记账 (不是 工具名|参数), 见 _makeRoleDenyGuard 上方那段。
        const _deny = _roleDeny.note(_roleForThisLoop, tc.name);
        // 预算照扣: 否则被拒的调用对 budget 完全隐身, 可以无限重试。
        try { require('./budget').recordToolCall(sessionId); } catch (_) {}
        try {
          require('./run_trace').appendGuard({
            guard: 'action_policy', action: 'block',
            reason: (_roleActionErr ? 'ROLE_READ_ONLY' : _roleAction.code) + ': ' + _reason
              + (_deny.exhausted ? ' [已连续拒绝 ' + _deny.count + ' 次, 换路提示已下达]' : ''),
            userInput: sessionId || _roleForThisLoop,
          });
        } catch (_) { /* 留痕失败不许影响拦截 */ }
        // blocked: true —— 让后面的 self-check / 空转检测知道这是"被策略拒了",
        // 而不是工具真失败 (不然会逼模型反复换姿势重试同一刀)。
        // 刻意**不**触发 self_correct: 那是盘古本地守门造成的"拒", 不是工具故障,
        // 罚模型两次是 2026-10-15 已经修过的错 (一句话的活跑 13 轮 / 168 秒)。
        // 这里改用更直接的两段式文案: 第一次点名替代方案, 第二次明确叫停。
        return {
          ok: false, blocked: true, _role_denied: true, data: {},
          error: 'ROLE_READ_ONLY: ' + _reason,
          message: _deny.message,
          _role_denied_count: _deny.count,
        };
      }
      // 2026-10-28 (第 136 批 P3): 权限**档位**的执行层闸门。
      //   「只读」档以前只是设置页的一句标签 —— permission.js 写着 allowWrite:false,
      //   但 PermissionEngine.can() 全仓没人调 ⇒ 切到只读照样写盘、照样联网。
      //   这里补上真正接线的那一刀: 只读档禁写禁网, 规划档只准写白名单路径。
      //
      //   位置: action_policy (角色边界) 之后 / shouldAsk (要不要问) 之前。
      //   · 角色边界管"这个将灵能不能干这事", 档位管"这个会话能不能干这事", 两件事不重叠。
      //   · 档位闸在审批闸之前: 只读档是**禁止**, 不是"问一下主人" —— 弹审批没意义,
      //     主人自己刚把档位调到只读。
      //   · 判定自身出错时按"拒绝写/网"处理 (fail-closed), 放行只读类调用 ——
      //     闸门坏了最多是"写不动", 不是"整个盘古瘫掉"。
      let _permGuardVerdict = null;
      let _permGuardErr = null;
      try {
        _permGuardVerdict = require('./permission_guard')
          .checkToolPermission(tc.name, tc.params || {}, { sessionId });
      } catch (_e) {
        _permGuardErr = _e;
      }
      if (_permGuardVerdict && _permGuardVerdict.allowed === false) {
        const _gReason = _permGuardVerdict.reason || ('权限档位 ' + (_permGuardVerdict.level || '?') + ' 不许这次调用');
        console.warn('[permission_guard] BLOCK ' + tc.name + ' (level=' + _permGuardVerdict.level + '): ' + _gReason);
        try {
          require('./run_trace').appendGuard({
            guard: 'permission_guard', action: 'block',
            reason: 'PERMISSION_LEVEL_BLOCKED: ' + _gReason,
            userInput: sessionId,
          });
        } catch (_) { /* 留痕失败不许影响拦截 */ }
        return {
          ok: false, blocked: true, _permission_denied: true, data: {},
          error: 'PERMISSION_LEVEL_BLOCKED: ' + _gReason,
          message: _gReason,
        };
      }
      if (_permGuardErr) {
        // 闸门自身出错 ⇒ 只把"会写/会联网"的调用按拒绝处理 (fail-closed),
        // 其余调用照常放行 —— 宁可写不动, 也不要整个盘古瘫掉。
        let _gAction = 'write';
        try { _gAction = require('./permission_guard').classifyAction(tc.name, tc.params || {}); }
        catch (_) { _gAction = 'write'; }
        if (_gAction === 'write' || _gAction === 'network') {
          const _gReason = '权限判定自身出错, 按拒绝处理 (fail-closed): '
            + String((_permGuardErr && _permGuardErr.message) || _permGuardErr);
          try {
            require('./run_trace').appendGuard({
              guard: 'permission_guard', action: 'block',
              reason: 'PERMISSION_LEVEL_BLOCKED: ' + _gReason,
              userInput: sessionId,
            });
          } catch (_) { /* 留痕失败不许影响拦截 */ }
          return {
            ok: false, blocked: true, _permission_denied: true, data: {},
            error: 'PERMISSION_LEVEL_BLOCKED: ' + _gReason,
            message: _gReason,
          };
        }
      }
      // P1-2 高危 op 人工审批 (新政 #7 安全治理) — 由 current permission level 决定
      // permission.shouldAsk 返回 { ask: bool, reason: string }
      if (requirePermission && _permShouldAsk) {
        try {
          // 2026-08-17: 传 sessionId 让 permission 用 session override (不传 = global)
          const _ask = _permShouldAsk(tc.name, tc.params || {}, { sessionId });
          if (_ask && _ask.ask) {
            const r = await requirePermission(tc.name, tc.params || {}, { sessionId, res: _res, timeoutMs: 60000 });
            if (!r || !r.approved) return { ok: false, blocked: true, _permission_denied: true, error: (r && r.reason) || '主人拒绝' };
          }
        } catch (_) { /* shouldAsk 异常放行, 不阻断 */ }
      }
      // 2026-10-24 (第 79 批): MCP 工具必须走 mcp_tool_exec.execMcpTool ——
      //   TOOLS 表里 `mcp__` 开头的工具是 0 个, 直接 `TOOLS[tc.name](...)` 一调就炸。
      //   legacy 那条 (_j2ExecuteToolCalls) 有 mcp__ 路由, native 这条以前没有,
      //   而本地模型走 native —— 只修签名不修这里 = 模型签得出来却调不动。
      //   放在**外面**分支 (不改内部工具那行的形状): 账本那条静态守卫
      //   (tests/task-ledger.test.js) 钉的就是"主执行路径把 sessionId 传进账本",
      //   顺手改形状会逼它改判据 —— 判据没错, 是我动了它盯着的那块代码。
      if (_isMcpToolName(tc.name)) {
        return await wrapToolResultWithHooks(tc.name, tc.params || {},
          async (params) => await _execMcpTool(tc.name, params), { sessionId });
      }
      // 走标准 tool 包装 (含 hooks + error_codes); 2026-09-13: 传 sessionId 给任务账本记账
      return await wrapToolResultWithHooks(tc.name, tc.params || {}, async (params) => TOOLS[tc.name]({ context: { user: 'feng', sessionId }, params }), { sessionId });
    }


module.exports = { _execToolWithPermission };
