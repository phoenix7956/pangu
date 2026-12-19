'use strict';
// 找一个装了 sxtwl 的 python 解释器 (bazi tests 直接用 execFileSync 调 bazi_calc.py)。
// 以前测试里写死 /usr/bin/python3 —— 本机 sxtwl 装在 Homebrew python 上时 8 段 bazi 全红。
// 顺序: PANGU_PYTHON > PATH 的 python3 > /opt/homebrew/bin/python3 > /usr/bin/python3。
const { spawnSync } = require('child_process');
function findPython() {
  if (process.env.PANGU_PYTHON) return process.env.PANGU_PYTHON;
  for (const c of ['python3', '/opt/homebrew/bin/python3', '/usr/bin/python3']) {
    try { if (spawnSync(c, ['-c', 'import sxtwl'], { timeout: 4000 }).status === 0) return c; } catch (_) {}
  }
  return '/usr/bin/python3';
}
module.exports = { PY: findPython() };
