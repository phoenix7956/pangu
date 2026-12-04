'use strict';

// 2026-12-04 (第 194 批): 五行可读性守卫 —— 「五行必须看清楚」
//
// 老板 2026-12-04 原话: 「五行必须看清楚」 + 「http://127.0.0.1:18901/hexagrams
// 就用这个五行的颜色」。
//
// 这两句话合起来是**两件事**, 缺一不可:
//
//   ① 色板 = 六十四卦页那一套 (实测确认: 那页渲染出来的五行色跟 themes.css 的
//      令牌**一模一样**: 木 #0B7A3B / 火 #C22A1E / 土 #6E5A4A / 金 #C99700 /
//      水 #0E5FD8) —— **一个字都不许改**。
//
//   ② 但**承载方式**必须改: 五行色当**字色**时, 同一套色板在四套主题下
//      只有一半场景合格:
//        浅色卡底 #FBFCFB: 木 5.29 / 火 5.60 / 土 6.33 / 水 5.60 / **金 2.58**
//        深色卡底 #192421: **木 2.93 / 火 2.77 / 土 2.45 / 水 2.77** / 金 6.01
//      盘古默认主题是深色 (墨枢) ⇒ 排盘表里「戊」「己土」「路旁土」全是 2.45:1
//      的暗棕压在黑底上, 真的看不清。而**没有任何一个色值改法能同时救四套主题**
//      (浅底要压金, 深底要提木火土水, 正好相反) ⇒ 只能改承载方式:
//      标记位 (五行签 / 筛选按钮 / 藏干 / 纳音 / 喜忌 chip / 五行条) 走
//      **色块签** (块底五行色 + 反色字), 块内对比度四主题恒定:
//        木 5.44 / 火 5.76 / 土 6.51 / 金 7.46 / 水 5.76。
//
// 这条守卫盯四件事 (都是**公开轨**能验的):
//   ① 色板仍是那五个值, 四套主题同值 (单一真源, 谁都不许另调一版);
//   ② 色块签的**块内**对比度 ≥ 4.5 (WCAG 正文线);
//   ③ 全站**没有第二套五行色** —— 五行 hex 只许出现在 themes.css;
//   ④ 共享零件 .pg-wx-chip 真的存在, 且五个五行都有色块档。
//
// ⚠ 排盘表/合婚页那几页是**私有轨**(易学推演), 开源仓里剥掉了 ——
//   那边的断言在 tests/bazi-wuxing-legibility-20261204.test.js (跟着那两页同进退)。

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const H = require('./helpers/wuxing_color.js');

const APP = path.join(H.WEB);

function readCss(rel) {
  return fs.readFileSync(path.join(APP, rel), 'utf8');
}

/** 去掉 CSS 注释 —— 守卫盯的是**声明**, 注释里写「以前是 #xxxxxx」不算违规。 */
function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

/** 递归列出 web/app 下所有 .css 文件。 */
function listCss(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) listCss(p, out);
    else if (e.name.endsWith('.css')) out.push(p);
  }
  return out;
}

test('194w-1: 色板 = 六十四卦页那一套, 四套主题同值 (一个字都不许改)', () => {
  const themes = readCss('themes.css');
  const sets = H.themeWxVars(themes);
  assert.ok(sets.length >= 3, '至少要认出三套主题, 实际 ' + sets.length);
  for (const set of sets) {
    for (const w of H.NAMES) {
      assert.strictEqual(set[w].toUpperCase(), H.BOSS[w].toUpperCase(),
        '主题 ' + set.__theme + ' 的 ' + w + ' 是 ' + set[w] + ', 老板那一套是 ' + H.BOSS[w]);
      // 反色字档 (块上字色) 也要在, 且每个五行都得有。
      assert.ok(set.__on[w], '主题 ' + set.__theme + ' 缺 --on-' + H.WX_VAR[w]);
    }
  }
});

test('194w-2: 色块签的块内对比度 ≥ 4.5 (四主题恒定)', () => {
  // 块底 = 五行色, 块内字 = --on-* (白字; 金是唯一高亮, 配深墨 #0A0A0A)。
  // 块自带底色 ⇒ 不吃主题底 ⇒ 四套主题一个数。
  for (const w of H.NAMES) {
    const c = H.contrastRatio(H.BOSS[w], H.ON[w]);
    assert.ok(c >= H.MIN_CONTRAST,
      w + ' 色块 (#' + H.BOSS[w] + ') 上的字 (#' + H.ON[w] + ') 只有 ' + c.toFixed(2)
      + ':1 (要 ≥ ' + H.MIN_CONTRAST + ')');
  }
});

test('194w-3: 全站没有第二套五行色 —— 五行 hex 只许出现在 themes.css', () => {
  const hexes = H.NAMES.map((w) => H.BOSS[w].toUpperCase());
  for (const file of listCss(APP)) {
    if (path.basename(file) === 'themes.css') continue;
    const css = stripComments(fs.readFileSync(file, 'utf8'));
    for (const hex of hexes) {
      const re = new RegExp(hex, 'i');
      assert.ok(!re.test(css),
        path.relative(APP, file) + ' 里硬编码了五行色 ' + hex
        + ' —— 五行色只能来自 themes.css 的令牌 (单一真源)');
    }
  }
});

test('194w-5: 共享零件 .pg-wx-chip 存在, 且五个五行都有色块档', () => {
  const ds = readCss('design-system.css');
  const chip = H.ruleBody(ds, '.pg-wx-chip');
  assert.ok(chip, 'design-system.css 里缺 .pg-wx-chip');
  assert.ok(/background:\s*var\(--pg-wx\)/.test(chip),
    '.pg-wx-chip 的块底必须走 --pg-wx: ' + chip);
  assert.ok(/color:\s*var\(--pg-wx-on\)/.test(chip),
    '.pg-wx-chip 的字色必须走 --pg-wx-on (反色字): ' + chip);
  for (const w of H.NAMES) {
    const body = H.ruleBody(ds, '.pg-wx-chip-' + w);
    assert.ok(body, '缺 .pg-wx-chip-' + w);
    assert.ok(new RegExp('--pg-wx:\\s*var\\(--' + H.WX_VAR[w] + '\\)').test(body),
      '.pg-wx-chip-' + w + ' 的块底必须走 --' + H.WX_VAR[w] + ': ' + body);
    assert.ok(new RegExp('--pg-wx-on:\\s*var\\(--on-' + H.WX_VAR[w] + '\\)').test(body),
      '.pg-wx-chip-' + w + ' 的字色必须走 --on-' + H.WX_VAR[w] + ': ' + body);
  }
});
