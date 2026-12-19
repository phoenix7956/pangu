'use strict';
// j2 拆分 (2026-12-18 第 1~24 刀) 后, 原来都在 j2_agent_loop.js 的代码被拆进 modules/j2_*.js。
// 那些 "按源码文本查" 的守卫不能只读 j2_agent_loop.js (否则会误报"功能没了")。
// 读整组 j2 模块的源码 —— 跟"全都在一个文件里"时等价。
const fs = require('fs');
const path = require('path');
const DIR = path.join(__dirname, '..', '..', 'modules');
function j2AllSrc() {
  return fs.readdirSync(DIR)
    .filter((f) => /^j2_.*\.js$/.test(f))
    .sort()
    .map((f) => fs.readFileSync(path.join(DIR, f), 'utf8'))
    .join('\n');
}
module.exports = { j2AllSrc };
