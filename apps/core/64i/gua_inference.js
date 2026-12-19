/**
 * Pangu · 64i Layer
 * gua_inference.js - 位运算推理内核 (2026-11-24 老板拍: 64卦384爻推演万物)
 *
 * 职责: 把 64 态 (6-bit 卦码) + 384 爻 (状态转移) 做成**确定性位运算推理引擎**。
 * 不是查断语表, 是位运算直接驱动 → 输出「该做什么」的确定性结论。
 *
 * 核心理论 (全网共识, 落进盘古本体):
 *   ① 64 卦 = 2^6 完备状态枚举 (跟 6-bit 整数同构, 0-63 全空间)
 *   ② 384 爻 = 64×6 状态转移 (哪一爻动 → 怎么变, 跟有限状态机转移函数同构)
 *   ③ 体用 + 感通: 卦=体(静), 爻动=用(动), 体用交感=推演
 *   ④ 信息论: 64 态编码万物, 384 转移推演变化 → 位运算 = 推演
 *
 * 推理链 (全位运算, 零 LLM):
 *   本卦 → 之卦 (XOR 动爻) → 互卦 (位1-4‖2-5) → 综卦 (NOT) → 错卦 (XOR 111111)
 *   每步 6-bit 位运算, 5 个位串一次出齐, 模型认位串不认中文。
 *
 * 决策输出 (确定性, 不查表):
 *   - 吉凶位: 本卦 binary 的「阳爻数」(1 的个数) → 多阳=进/少阳=守
 *   - 动爻位: 动爻在第几爻 → 初爻=根/二爻=身/三爻=内/四爻=外/五爻=君/上爻=极
 *   - 体用关系: 上卦(体)五行 vs 下卦(用)五行 → 生/克/同 → 吉凶
 *   - 变卦方向: 之卦 binary 的阴阳翻转 → 往哪走
 */
'use strict';

const yt = require('./yao_transform');
const hexagrams = require('./hexagrams');
const wuxingMap = require('./bagua_annotations/wuxing_map');
const BAGUA_WUXING = {
  // 上卦口径 (跟 hexagrams.js elements 一致)
  1: '金', 2: '金', 3: '火', 4: '木', 5: '木', 6: '水', 7: '土', 8: '土',
};

/**
 * 位运算推理: 输入 6-bit 卦码 + 动爻位, 输出 5 卦位串 + 确定性决策
 * @param {string} binary - 6-bit 卦码 (下卦码‖上卦码)
 * @param {number} movingYao - 1-6 动爻位 (1-based, 初爻=1)
 * @returns {object} { 本卦/之卦/互卦/综卦/错卦 (各带 binary+name), 阳爻数, 动爻位, 体用关系, 决策 }
 */
function infer(binary, movingYao) {
  if (!binary || binary.length !== 6) return { ok: false, error: 'binary 必须是 6-bit' };
  const gua = hexagrams.HEXAGRAMS.find(g => g.binary === binary);
  if (!gua) return { ok: false, error: '未找到卦: ' + binary };

  // 5 卦位串 (全位运算)
  const yy = require('./yin_yang');
  const yao6 = _binaryToYao6(binary, movingYao);
  // 翻转动爻位 (位序: 位0=初爻 ... 位5=上爻, 动爻 movingYao 是 1-based → 位 movingYao-1)
  const changedYao6 = yao6.map((v, i) => (i + 1 === movingYao) ? yy.transformYao(v) : v);
  const zhiBinary = yy.yao6ToBinaryString(changedYao6);
  const mutual = yt.mutualGua(gua);
  const converse = yt.converseGua(gua);
  const opposed = yt.opposedGua(gua);

  // 阳爻数 (1 的个数) → 多阳=进/少阳=守
  const yangCount = binary.split('').filter(c => c === '1').length;
  const yinCount = 6 - yangCount;

  // 体用关系: 上卦五行 vs 下卦五行
  const upperWx = BAGUA_WUXING[upperNumOf(binary)];
  const lowerWx = BAGUA_WUXING[lowerNumOf(binary)];
  const rel = _wuxingRelation(upperWx, lowerWx);

  // 动爻位 → 爻位性质
  const posNature = ['根元', '身本', '内明', '外察', '君位', '极位'][movingYao - 1] || '';

  // 决策 (确定性, 不查表) —— 2026-12-08 老板「6位内核怎么用」: 原来只有 进/争/守/避/固 五值,
  //   靠 yangCount≥4 + 体用生克, 384 爻的爻位性质 (根/身/内/外/君/极) 算了没用上。
  //   现在把「爻位性质」叠进决策, 同值五词不变 (下游 gua_block 只读 决策 字段),
  //   但**决策依据**里带上动爻落在哪一层, 给模型一个「动在哪 → 往哪使劲」的落点:
  //     根元=动在根基(起步/根基) / 身本=动在自身(内修) / 内明=动在内(谋划/内部)
  //     外察=动在外(人际/执行) / 君位=动在主导(决断/领导) / 极位=动在顶(收尾/防过)
  const _POS_HINT = {
    '根元': '动在根基, 先固本再起',
    '身本': '动在自身, 内修为主',
    '内明': '动在内, 宜谋划慎外发',
    '外察': '动在外, 宜执行落地',
    '君位': '动在主导, 可定方向担责',
    '极位': '动在顶点, 防过激宜收',
  };
  let verdict;
  if (upperWx === lowerWx) {
    verdict = '固';
  } else if (yangCount >= 4) {
    verdict = rel === '生' ? '进' : (rel === '克' ? '争' : '进');
  } else {
    verdict = rel === '生' ? '守' : (rel === '克' ? '避' : '守');
  }
  const _posHint = _POS_HINT[posNature] || '';

  return {
    ok: true,
    本卦: { binary, id: gua.id, name: gua.name, symbol: gua.symbol },
    之卦: { binary: zhiBinary, name: hexagrams.getHexagramByBinary ? undefined : _byBinary(zhiBinary) },
    互卦: { binary: mutual.binary, name: mutual.name },
    综卦: { binary: converse.binary, name: converse.name },
    错卦: { binary: opposed.binary, name: opposed.name },
    阳爻数: yangCount,
    阴爻数: yinCount,
    动爻位: movingYao,
    爻位性质: posNature,
    体用: { 体: upperWx, 用: lowerWx, 关系: rel },
    决策: verdict,
    决策依据: verdict === '固'
      ? '上下同五行(体同), 固守不迁'
      : (yangCount >= 4 ? '多阳(≥4), ' : '少阳(≤3), ') + '上' + upperWx + _relLabel(rel) + '下' + lowerWx
        + (_posHint ? '; ' + posNature + '(' + _posHint + ')' : ''),
    // 之卦方向: 变卦阴阳比本卦多阳=势往进, 少阳=势往收 (给模型「往哪走」的第二锚)
    变卦方向: (() => {
      const zhi = _byBinary(zhiBinary);
      const zhiYang = zhiBinary.split('').filter((c) => c === '1').length;
      if (zhiYang > yangCount) return '往进 (变卦更阳)';
      if (zhiYang < yangCount) return '往收 (变卦更阴)';
      return '持平 (变卦阴阳同本)';
    })(),
  };
}

function _byBinary(b) {
  const g = hexagrams.HEXAGRAMS.find(x => x.binary === b);
  return g ? g.name : '?';
}

function upperNumOf(binary) {
  // binary = 下卦码(左3)‖上卦码(右3), 初→上
  const up = binary.slice(3, 6);
  // 八卦码反查
  const MAP = { '111': 1, '110': 2, '101': 3, '100': 4, '011': 5, '010': 6, '001': 7, '000': 8 };
  return MAP[up] || 1;
}
function lowerNumOf(binary) {
  const lo = binary.slice(0, 3);
  const MAP = { '111': 1, '110': 2, '101': 3, '100': 4, '011': 5, '010': 6, '001': 7, '000': 8 };
  return MAP[lo] || 8;
}

function _wuxingRelation(a, b) {
  const SHENG = { '木': '火', '火': '土', '土': '金', '金': '水', '水': '木' };
  const KE = { '木': '土', '土': '水', '水': '火', '火': '金', '金': '木' };
  if (a === b) return '同';
  if (SHENG[a] === b) return '生';
  if (KE[a] === b) return '克';
  if (SHENG[b] === a) return '被生';
  if (KE[b] === a) return '被克';
  return '同';
}
function _relLabel(r) {
  return { '生': '生', '克': '克', '同': '同', '被生': '泄', '被克': '耗' }[r] || r;
}

function _binaryToYao6(binary, movingYao) {
  // binary 6位 → 6爻值数组 (6/7/8/9), 动爻位 = 老阳/老阴 (动), 其余 = 少阳/少阴 (静)
  const yao6 = binary.split('').map(c => {
    const isYao = (movingYao && parseInt(c) === 1) ? 9 : (movingYao && parseInt(c) === 0) ? 6 : (parseInt(c) === 1 ? 7 : 8);
    // 动爻位: 阳=老阳(9) 阴=老阴(6); 静爻: 阳=少阳(7) 阴=少阴(8)
    return isYao;
  });
  return yao6;
}
function _yao6ToBinary(yao6) {
  return yao6.map(v => (v === 9 || v === 7) ? '1' : '0').join('');
}

// ============================================================
// 推演链 (2026-11-24): 让模型「自己推」— 不是给 进/守 标签, 是给 5 卦位串的
// 时序轨迹 + 每步的确定性关系 (生/克/同), 模型拿位串自己读出推演。
// 古人「脑内推」, 盘古「位串推」— 位串是确定性输入, 推理是模型的动作。
// ============================================================

/**
 * 推演链: 本卦 → 之卦 → 互卦 → 综卦 → 错卦, 每步带 5-bit 变化量 (XOR 量)
 * @param {string} binary 6-bit 本卦码
 * @param {number} movingYao 1-6 动爻位
 * @returns {object} { 链: [{卦名, binary, 位变, 关系}], 动爻轨迹, 体用轨迹 }
 */
function chainInfer(binary, movingYao) {
  const r = infer(binary, movingYao)
  if (!r.ok) return { ok: false, error: r.error }
  const yy = require('./yin_yang')
  const byBin = {}
  for (const g of require('./hexagrams').HEXAGRAMS) byBin[g.binary] = g
  // 5 卦位串
  const steps = [
    { name: r.本卦.name, binary: r.本卦.binary, 位变: '000000' },
    { name: r.之卦.name, binary: r.之卦.binary, 位变: _xor6(r.本卦.binary, r.之卦.binary) },
    { name: r.互卦.name, binary: r.互卦.binary, 位变: _xor6(r.之卦.binary, r.互卦.binary) },
    { name: r.综卦.name, binary: r.综卦.binary, 位变: _xor6(r.互卦.binary, r.综卦.binary) },
    { name: r.错卦.name, binary: r.错卦.binary, 位变: _xor6(r.综卦.binary, r.错卦.binary) },
  ]
  // 动爻轨迹 (本卦动爻 → 之卦的动爻位 = 翻转后的位)
  const yao6 = _binaryToYao6(binary, movingYao)
  const changed = yao6.map((v, i) => (i + 1 === movingYao) ? yy.transformYao(v) : v)
  const zhiYao6 = changed
  // 体用轨迹 (本卦体用 → 之卦体用)
  const upperWx = BAGUA_WUXING[upperNumOf(binary)]
  const lowerWx = BAGUA_WUXING[lowerNumOf(binary)]
  const zhiUpper = BAGUA_WUXING[upperNumOf(r.之卦.binary)]
  const zhiLower = BAGUA_WUXING[lowerNumOf(r.之卦.binary)]
  return {
    ok: true,
    链: steps,
    动爻轨迹: { 本卦动爻: movingYao, 本卦阳爻数: r.阳爻数, 之卦阳爻数: r.之卦 && _countYang(r.之卦.binary) },
    体用轨迹: {
      本卦: { 体: upperWx, 用: lowerWx, 关系: _wuxingRelation(upperWx, lowerWx) },
      之卦: { 体: zhiUpper, 用: zhiLower, 关系: _wuxingRelation(zhiUpper, zhiLower) },
    },
    // 模型「自己推」的确定性输入: 5 位串 + 每步 XOR 量 + 体用生克链
    // 模型读这些 → 推出「往哪走/吉凶/应期」, 不查断语表
    推演提示: '拿 5 卦位串 + 每步 XOR 量 + 体用生克链, 自己推出时序吉凶 (往哪走/何时变/终局)',
  }
}

function _xor6(a, b) {
  return a.split('').map((c, i) => (c === b[i] ? '0' : '1')).join('')
}
function _countYang(b) {
  return b.split('').filter(c => c === '1').length
}

// ============================================================
// 推演校验 (2026-11-24): 模型「自己推」完, 拿它给的 5 位串 / 决策 / 链回传,
// 跟确定性内核对拍 —— 偏了一位 / 读串读错, 当场炸, 不静默放过。
// 这是「盘古拿位串自己推 → 推完我验」的闭环: 位串是确定性输入, 推理是模型的动作,
// 验证是回写对账, 三件事各归各位, 不让模型自证清白。
// ============================================================

/**
 * 校验模型自推结果: 给 6-bit 本卦 + 动爻位 + 模型报的 5 位串/决策, 跟 infer 对拍。
 * @param {string} binary 本卦 6-bit
 * @param {number} movingYao 1-6
 * @param {object} claimed 模型自推结果 {本卦,之卦,互卦,综卦,错卦 (各 binary 或 name), 决策, 阳爻数}
 * @returns {object} { ok, 对上了[], 偏了[], 结论 }
 */
function verifyInference(binary, movingYao, claimed) {
  const r = infer(binary, movingYao);
  if (!r.ok) return { ok: false, error: r.error };
  const c = claimed || {};
  const mismatches = [];
  const matches = [];
  const pairs = [
    ['本卦', r.本卦.binary, c.本卦 && (c.本卦.binary || c.本卦)],
    ['之卦', r.之卦.binary, c.之卦 && (c.之卦.binary || c.之卦)],
    ['互卦', r.互卦.binary, c.互卦 && (c.互卦.binary || c.互卦)],
    ['综卦', r.综卦.binary, c.综卦 && (c.综卦.binary || c.综卦)],
    ['错卦', r.错卦.binary, c.错卦 && (c.错卦.binary || c.错卦)],
  ];
  for (const [label, truth, got] of pairs) {
    if (got == null) continue; // 模型没报这个, 不判错
    const truthName = (label === '本卦' ? r.本卦 : (label === '之卦' ? r.之卦 : (label === '互卦' ? r.互卦 : (label === '综卦' ? r.综卦 : r.错卦)))).name;
    const norm = String(got);
    const hit = norm === truth || norm === truthName;
    if (hit) matches.push(label);
    else mismatches.push({ 位串: label, 内核: truth, 内核名: truthName, 模型报: norm });
  }
  if (c.阳爻数 != null) {
    if (String(c.阳爻数) === String(r.阳爻数)) matches.push('阳爻数');
    else mismatches.push({ 位串: '阳爻数', 内核: r.阳爻数, 模型报: c.阳爻数 });
  }
  if (c.决策 != null) {
    if (String(c.决策).replace(/["「」"]/g, '') === r.决策) matches.push('决策');
    else mismatches.push({ 位串: '决策', 内核: r.决策, 依据: r.决策依据, 模型报: c.决策 });
  }
  return {
    ok: true,
    本卦: r.本卦, 动爻位: movingYao,
    对上了: matches,
    偏了: mismatches,
    结论: mismatches.length === 0
      ? '模型自推与位串内核完全一致 (' + matches.length + ' 项全对)'
      : '模型自推偏 ' + mismatches.length + ' 项: ' + mismatches.map(m => m.位串 + '(' + m.内核 + '→报' + (m.模型报 || '?') + ')').join(' / '),
  };
}

module.exports = { infer, chainInfer, verifyInference, BAGUA_WUXING };

/**
 * 纯位运算直做 (2026-12-08 老板「既然卦是二进制, 就二进制直接做, 不去对应」):
 *   输入一条 6 位串 + 动爻, 全程位运算 (XOR/取反/反转/阳爻计数) 推 5 卦 + 决策 + 编译动作,
 *   **不查卦名对应表、不靠模型吐** —— 位串本身就是 64 态的整数 (0-63), 直接驱动。
 * 跟 infer() 的区别: infer 查 hexagrams 表出卦名; directBits 把位串当纯整数算, 出「动作」,
 *   卦名只是附带反查 (查不到不影响位运算)。这就是「6 位二进制编译做事」的那条路。
 *
 * @param {string} bits  6 位 0/1 串 (不足前补 0, 超 6 取后 6, 跟 hexagramFromBits 同口径)
 * @param {number} movingYao 1-6 动爻位
 * @returns {object} 位串/整数态/阳爻数/5卦位串/决策/动在哪/方向/编译动作
 */
function directBits(bits, movingYao, opts) {
  const raw = String(bits || '').replace(/[^01]/g, '');
  if (raw.length < 1) return { ok: false, error: '无有效 0/1 位: ' + String(bits) };
  const tail = raw.length > 6 ? raw.slice(-6) : raw;
  const b = tail.padStart(6, '0');           // 前补 0 到 6 位 (老板: 剩 1 位补 00000 / 剩 2 位补 0000)
  const my = Number.isFinite(movingYao) && movingYao >= 1 && movingYao <= 6 ? Number(movingYao) : 6;
  const n = parseInt(b, 2);                  // 6 位串 = 64 态里的整数 (0-63)
  const yang = b.split('').filter((c) => c === '1').length;
  // 纯位运算 5 卦
  const zhi = (n ^ (1 << (my - 1))).toString(2).padStart(6, '0');    // 之卦 = XOR 动爻
  const cuo = (~n & 0b111111).toString(2).padStart(6, '0');         // 错卦 = 取反
  const zong = [...b].reverse().join('');                          // 综卦 = 反转
  // 互卦: 下互=本卦 1-3 爻 (b[0..2]), 上互=本卦 2-4 爻 (b[1..3]); binary[0]=初爻
  const hu = b.slice(0, 3) + b.slice(1, 4);
  const zhiYang = zhi.split('').filter((c) => c === '1').length;
  const POS = ['根基·固本', '自身·内修', '内部·谋划', '外部·执行', '主导·定方向', '顶点·防过'];
  // 决策 (纯位规则, 不查表): 阳爻数定进退 + 变卦阴阳定方向 + 动爻位定在哪使劲
  let verdict;
  if (yang === 0) verdict = '守';                                   // 零阳 (全阴) 一律守
  else if (yang >= 4) verdict = zhiYang >= yang ? '进' : '争';
  else verdict = zhiYang > yang ? '缓进' : '守';
  const ACTION = {
    '进': { do: '派坤(执行): 落地/推进/扩张', tone: '主动' },
    '争': { do: '派坤(执行): 破局/抢单/定规则', tone: '主动' },
    '缓进': { do: '派规划(坎): 先小步验证再扩', tone: '半主动' },
    '守': { do: '不派动作: 只汇报 + 守现金流', tone: '守' },
  };
  // 2026-12-08 老板「鹈鹕骑车出 SVG」: 主人明确要 出图/写文件/SVG/做项目 (建造意图) 时,
  //   卦判「守」不该拦动手 — 建造意图 > 卦象的守。守 升 进 (该派坤去干, 不是汇报)。
  let verdictOverride = null;
  if (opts && opts.buildIntent && (verdict === '守' || verdict === '缓进')) {
    // 建造意图下: 守/缓进 都升 进 — 主人明确要出图/写文件/SVG, 该派坤动手,
    //   不停在坎规划也不停在汇报。
    verdict = '进';
    verdictOverride = '建造意图优先: 主人明确要出图/写文件, 卦' + (verdict === '进' ? '进' : '守/缓进') + '→进 (位串 ' + b + ')';
  }
  const act = ACTION[verdict];
  // 卦名只附带反查 (查不到不影响位运算结果)
  let guaName = null;
  try {
    const g = hexagrams.HEXAGRAMS.find((x) => x.binary === b);
    guaName = g ? g.name : null;
  } catch (_) { guaName = null; }
  return {
    ok: true,
    位串: b, 整数态: n, 阳爻数: yang,
    之卦: zhi, 错卦: cuo, 综卦: zong, 互卦: hu,
    决策: verdict, 动在哪: POS[my - 1], 方向: zhiYang > yang ? '往进' : (zhiYang < yang ? '往收' : '持平'),
    动作: act,
    卦名: guaName,   // 附带, 位运算本体不依赖它
    verdictOverride,   // 非空 = 这条决策被建造意图改过 (守→进)
  };
}
module.exports.directBits = directBits;

/**
 * 先验-后验校准 (2026-12-08 老板「盘古内核怎么跟内部概率学配合, 怎么做最合适」):
 *   梅花体用档位 (先验, 课件量化) 跟 实际执行结果 (后验, done/total) 做**对照**,
 *   不合成伪精度分 (守 task_judge「三态不给连续分」铁律), 只判:
 *     命中 (先验档位 跟 实际成/不成 对得上)
 *     先验偏松 (先验说易成, 实际没成)
 *     先验偏紧 (先验说不易成, 实际成了)
 *   爻做触发器: 只在收口段 (上爻) 做校准, 不在每步做。
 *   校准账累积进 L3, 慢慢把「哪类梅花档位实测准」攒出来 (后验校准先验)。
 *
 * @param {object} o
 *   o.level      梅花档位 (大吉/次吉/中吉/小凶/大凶)
 *   o.pct        档位标注的百分比 (字符串, 如 '70%') —— 只记录, 不当概率用
 *   o.done       实际完成的子任务数
 *   o.total      子任务总数
 *   o.stage      当前爻段 ('收口' 才校准, 其他段返回 null = 不触发)
 * @returns {object} 校准账一条 (含 先验/后验/对照结论); 非收口段返回 null
 */
function calibrateYongshou(o) {
  if (!o || o.stage !== '收口') return null;   // 爻触发器: 只有收口段才校准
  const total = Number(o.total) || 0;
  const done = Number(o.done) || 0;
  const achieved = total > 0 ? done / total : 0;   // 后验: 实际完成比例
  // 先验档位 → 期望完成度区间 (档位语义, 不是概率): 大吉/次吉 期望高, 大凶 期望低
  const PRIOR = {
    '大吉': { expMin: 0.8, label: '事必成(期望高)' },
    '次吉': { expMin: 0.6, label: '事易成(期望中上)' },
    '中吉': { expMin: 0.4, label: '事可成(期望中)' },
    '小凶': { expMin: 0.2, label: '事难成(期望中下)' },
    '大凶': { expMin: 0.0, label: '事不成(期望低)' },
  };
  const prior = PRIOR[o.level] || PRIOR['中吉'];
  // 对照: 后验 (实际完成比例) 跟 先验档位期望 比 —— 三态, 不给连续分。
  //   高档位 (大吉/次吉) 期望完成比例高: 实际没到 = 先验偏松 (高估成事率)
  //   低档位 (小凶/大凶) 期望完成比例低: 实际做到了 = 先验偏紧 (低估成事率)
  //   实际落在期望区间内 = 命中
  const HIGH = (o.level === '大吉' || o.level === '次吉');
  const LOW  = (o.level === '小凶' || o.level === '大凶');
  let verdict;
  if (HIGH && achieved < prior.expMin) verdict = '先验偏松';     // 说易成, 实际没成
  else if (LOW && achieved >= 0.6)      verdict = '先验偏紧';     // 说不易成, 实际成了
  else verdict = '命中';                                           // 实际跟档位对得上
  return {
    ok: true,
    先验: { 档位: o.level, 标注: prior.label, 课件百分比: o.pct || null },
    后验: { 实际完成: done + '/' + total, 完成比例: achieved.toFixed(2) },
    对照: verdict,
    说明: verdict === '命中'
      ? ('梅花' + o.level + '跟实际执行对得上, 先验准')
      : (verdict === '先验偏松' ? ('梅花说' + o.level + '(易成)但实际没到, 先验高估, 该往紧里修')
                                 : ('梅花说' + o.level + '(不易成)但实际成了, 先验低估, 该往松里修')),
  };
}
module.exports.calibrateYongshou = calibrateYongshou;
