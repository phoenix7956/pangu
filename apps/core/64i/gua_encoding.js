/**
 * Pangu · 64i Layer
 * gua_encoding.js - 万物→64态 编码规则 (2026-11-24 老板拍: 64卦384爻推演万物)
 *
 * 职责: 把现实问题 (事件/人物/时间/方位/物品) 编码成 64 态 (6-bit 卦码)。
 * 这是「推演万物」的**入口** — 没有编码, 位运算内核就是空转。
 *
 * 编码规则 (全网共识 + 梅花易数 数字卦 法):
 *   ① 时间起卦: 年支+月+日 = 上卦, 加时辰 = 下卦, 总数%6 = 动爻
 *   ② 数字卦: 报 2~3 个数, 第1%8=上卦, 第2%8=下卦, 第3%6=动爻 (或 1+2+时支%6)
 *   ③ 物象卦: 取物之象 (天=乾 地=坤 雷=震 风=巽 水=坎 火=离 山=艮 泽=兑)
 *   ④ 方位卦: 先天 (乾南/坤北/震东北/巽西南/坎西/离东/艮西北/兑东南)
 *              后天 (乾西北/坤西南/震东/巽东南/坎北/离南/艮东北/兑西)
 *
 * 输出: { upper: 1-8, lower: 1-8, moving: 1-6, binary: 'xxx xxx', guaId, guaName }
 * 纯确定性, 零幻觉, 跟查表同构 (不 LLM 推演)。
 *
 * ⚠️ 八卦序 (1-8) 跟 hexagrams.js 的 binary 约定对齐:
 *   乾1 兑2 离3 震4 巽5 坎6 艮7 坤8 (先天序)
 *   binary 下卦码在左3位, 上卦码在右3位 (yao6ToIndex 约定)
 *   八卦码: 乾111 兑110 离101 震100 巽011 坎010 艮001 坤000
 */
'use strict';

// 八卦码 (1-8 → 3-bit, 初爻在右/最低位)
// 先天序: 乾1 兑2 离3 震4 巽5 坎6 艮7 坤8
const BAGUA_CODE = {
  1: '111', // 乾
  2: '110', // 兑
  3: '101', // 离
  4: '100', // 震
  5: '011', // 巽
  6: '010', // 坎
  7: '001', // 艮
  8: '000', // 坤
};

// 八卦码 → 卦 id (从 hexagrams.js 反查 binary)
const CODE_TO_ID = {};
for (const g of require('./hexagrams').HEXAGRAMS) {
  // binary = 下卦码‖上卦码, 但单卦码需要按 上=111 下=000 这种纯卦反查
  // 直接用 8 纯卦的 binary 反查
}

// 3 位二进制 → 八卦号 (1-8) 反查 (BAGUA_CODE 的逆)。
// 2026-12-08 (老板「模型每吐 3 个二进制, 能不能被 64i 转化且转对」):
//   模型出的是 3 个 0/1 位 (= 一个经卦 3 爻), 但 toHexagram 只收 1-8 卦号,
//   缺「3位 → 卦号」这层转化。这里补上 (确定性查表, 零幻觉):
//   bitsToNum('101')=3(离), '111'→1(乾) ... 位串非 3 位/非 0/1 → 0 (调用方拒收)。
const CODE_TO_NUM = {};
for (const n in BAGUA_CODE) CODE_TO_NUM[BAGUA_CODE[n]] = Number(n);
function bitsToNum(bits) {
  if (typeof bits !== 'string' || bits.length !== 3) return 0;
  if (!/^[01]{3}$/.test(bits)) return 0;
  return CODE_TO_NUM[bits] || 0;
}

/**
 * 一个经卦的 3 位二进制 → 八卦 (老板要的「3 个二进制能不能被 64i 转对」)。
 * @param {string} bits 3 位 0/1 (初爻在最低位/最右), 如 '101'=离
 * @returns 成功 {ok, num, name, symbol}; 失败 {ok:false, error}
 */
function trigramFromBits(bits) {
  const num = bitsToNum(bits);
  if (!num) return { ok: false, error: '位串无效 (需 3 位 0/1): ' + String(bits) };
  const TRIGRAM_NAMES = { 1: '乾', 2: '兑', 3: '离', 4: '震', 5: '巽', 6: '坎', 7: '艮', 8: '坤' };
  const TRIGRAM_SYMBOL = { 1: '☰', 2: '☱', 3: '☲', 4: '☳', 5: '☴', 6: '☵', 7: '☶', 8: '☷' };
  return { ok: true, num, name: TRIGRAM_NAMES[num], symbol: TRIGRAM_SYMBOL[num], code: bits };
}

/**
 * 两个 3 位串 (上卦 3 位 + 下卦 3 位) → 64 卦。
 * @param {string} upperBits 上卦 3 位
 * @param {string} lowerBits 下卦 3 位
 */
function fromTrigramBits(upperBits, lowerBits) {
  const u = trigramFromBits(upperBits);
  const l = trigramFromBits(lowerBits);
  if (!u.ok || !l.ok) return { ok: false, error: '经卦位串无效: 上=' + upperBits + ' 下=' + lowerBits };
  const r = toHexagram(u.num, l.num);
  if (!r) return { ok: false, error: '未映射到 64 卦' };
  return { ok: true, ...r, upper_bits: upperBits, lower_bits: lowerBits, upper_name: u.name, lower_name: l.name };
}

/**
 * 一段 0/1 位串 (长度 1-6, 可带前导 0 缺省) → 64 卦。
 * 2026-12-08 老板: 模型吐的位串不一定满 6 位 —— 剩 1 位补 00000, 剩 2 位补 0000,
 *   … 前补 0 到 6 位再查卦。比 fromTrigramBits(两组各3位) 更宽松: 直接吃一条位串。
 * @param {string} bits 0/1 串, 1-6 位 (超过 6 位取后 6 位, 不足前补 0)
 * @returns 成功 {ok, binary, id, name, raw, padded}; 失败 {ok:false, error}
 */
function hexagramFromBits(bits) {
  const raw = String(bits || '').replace(/[^01]/g, '');
  if (raw.length < 1) return { ok: false, error: '无有效 0/1 位: ' + String(bits) };
  // 取后 6 位 (超 6 截尾), 前补 0 到 6
  const tail = raw.length > 6 ? raw.slice(-6) : raw;
  const padded = tail.padStart(6, '0');
  const gua = BY_BINARY[padded];
  if (!gua) return { ok: false, error: '位串 ' + padded + ' 未映射到 64 卦' };
  return { ok: true, binary: padded, raw, padded, id: gua.id, name: gua.name, symbol: gua.symbol, gua_ci: gua.gua_ci || '' };
}
// 8 纯卦 binary (下卦码‖上卦码, 纯卦上下相同)
const PURE_GUA_BINARY = {
  1: '111' + '111', // 乾
  2: '110' + '110', // 兑
  3: '101' + '101', // 离
  4: '100' + '100', // 震
  5: '011' + '011', // 巽
  6: '010' + '010', // 坎
  7: '001' + '001', // 艮
  8: '000' + '000', // 坤
};
// 反查 binary → id
const hexagrams = require('./hexagrams');
const BY_BINARY = {};
for (const g of hexagrams.HEXAGRAMS) BY_BINARY[g.binary] = g;

/**
 * 上下卦码 → 64卦 binary + id + 名
 * @param {number} upper 1-8 (上卦先天序)
 * @param {number} lower 1-8 (下卦先天序)
 * @returns {binary: string, id: number, name: string, full: string}
 */
function toHexagram(upper, lower) {
  const uCode = BAGUA_CODE[upper];
  const lCode = BAGUA_CODE[lower];
  if (!uCode || !lCode) return null;
  // binary = 下卦码(左3)‖上卦码(右3)
  const binary = lCode + uCode;
  const gua = BY_BINARY[binary];
  if (!gua) return null;
  return {
    binary: binary,
    id: gua.id,
    name: gua.name,
    symbol: gua.symbol,
    gua_ci: gua.gua_ci || '',
    upper: upper,
    lower: lower,
    upper_name: hexagrams.xiangNameOf ? undefined : undefined,
  };
}

/**
 * ① 时间起卦: 年支+月+日 = 上卦, 加时辰 = 下卦, 总数%6 = 动爻
 * @param {{yearZhi: number, month: number, day: number, hourZhi: number}} t
 *   yearZhi 1-12 (子=1丑=2寅=3...亥=12), month 1-12 (农历月), day 1-30, hourZhi 1-12
 */
function castByTime(t) {
  const { yearZhi, month, day, hourZhi } = t;
  if (!yearZhi || !month || !day || !hourZhi) return null;
  const upper = ((yearZhi + month + day) % 8) || 8;
  const lower = ((yearZhi + month + day + hourZhi) % 8) || 8;
  const total = yearZhi + month + day + hourZhi;
  const moving = (total % 6) || 6;
  const hexa = toHexagram(upper, lower);
  return hexa ? { ...hexa, method: '时间起卦', moving, moving_name: _movingName(moving) } : null;
}

/**
 * ② 数字卦: 报 2~3 个数, 第1%8=上卦, 第2%8=下卦, 第3%6=动爻 (或 1+2+时支%6)
 * @param {number[]} nums - [a, b, c?]
 * @param {number} [hourZhi] - 无第三数时用时支兜底
 */
function castByNumbers(nums, hourZhi) {
  if (!Array.isArray(nums) || nums.length < 2) return null;
  const a = Number(nums[0]);
  const b = Number(nums[1]);
  const c = nums.length >= 3 ? Number(nums[2]) : null;
  if (!Number.isFinite(a) || !Number.isFinite(b) || a <= 0 || b <= 0) return null;
  const upper = ((a % 8) || 8);
  const lower = ((b % 8) || 8);
  const moving = c != null && Number.isFinite(c) && c > 0
    ? ((c % 6) || 6)
    : (((a + b + (hourZhi || 0)) % 6) || 6);
  const hexa = toHexagram(upper, lower);
  return hexa ? { ...hexa, method: '数字卦', moving, moving_name: _movingName(moving) } : null;
}

/**
 * ③ 物象卦: 取物之象 (天=1 地=8 雷=4 风=5 水=6 火=3 山=7 泽=2)
 * @param {string} obj - 物象名 (天/地/雷/风/水/火/山/泽) 或 八卦名
 */
function castByObject(obj) {
  const OBJ_MAP = {
    '天': 1, '乾': 1, '地': 8, '坤': 8, '雷': 4, '震': 4,
    '风': 5, '巽': 5, '水': 6, '坎': 6, '火': 3, '离': 3,
    '山': 7, '艮': 7, '泽': 2, '兑': 2,
  };
  const upper = OBJ_MAP[obj];
  if (!upper) return null;
  // 物象单取 = 纯卦 (上下同)
  return toHexagram(upper, upper);
}

/**
 * ④ 方位卦: 先天 (乾南/坤北/震东北/巽西南/坎西/离东/艮西北/兑东南)
 * @param {string} dir - 方位名 (南/北/东/西/东南/东北/西南/西北)
 * @param {'先天'|'后天'} [system='先天']
 */
function castByDirection(dir, system = '先天') {
  const PRE_MAP = { '南': 1, '北': 8, '东北': 4, '西南': 5, '西': 6, '东': 3, '西北': 7, '东南': 2 };
  const POST_MAP = { '西北': 1, '西南': 8, '东': 4, '东南': 5, '北': 6, '南': 3, '东北': 7, '西': 2 };
  const m = system === '后天' ? POST_MAP : PRE_MAP;
  const upper = m[dir];
  if (!upper) return null;
  return toHexagram(upper, upper);
}

function _movingName(n) {
  return ['初爻', '二爻', '三爻', '四爻', '五爻', '上爻'][n - 1] || '';
}

module.exports = {
  BAGUA_CODE,
  bitsToNum,
  trigramFromBits,
  fromTrigramBits,
  hexagramFromBits,
  toHexagram,
  castByTime,
  castByNumbers,
  castByObject,
  castByDirection,
};
