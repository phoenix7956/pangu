# AGENTS.md — Pangu · 盘古

> 通用 AI agent 内核: 64 卦 / 384 爻 / 阴阳五行 / 八将灵调度 / 自进化闭环。
> **内核 + HTTP API + 一套自带的零构建浏览器工作台** (`/app`)。
> 本仓不含桌面客户端 (没有 Electron / Vite / Tauri)。

## 仓库结构

```
apps/core/
  64i/            谋断内核 (确定性计算, 不调 LLM)
  agents/         八将灵 (gua-identity.js 是身份唯一真源)
  modules/        工具 / 路由 / 记忆 / 调度 / HTTP 运行时
  pangu-single/   HTTP 路由
  web/app/        浏览器工作台 (手写 HTML/CSS/ESM, 零构建, 零外部资源, /app 访问)
  config/         节点配置 (node_config.js 是解析唯一真源) / MCP 配置
  tests/          守卫全集
  meta/           运行时人格模板
scripts/          运维脚本
```

## 怎么跑

```bash
pnpm install --frozen-lockfile   # 仓库是 pnpm workspace, 锁文件在根
cp apps/core/config/nodes/example-node.json apps/core/config/nodes/node.json   # 填你的 endpoint / api_key
pnpm start                       # 127.0.0.1:18901
cd apps/core && npm run test:chain   # 守卫全集, 必须 0 个 not ok
```

浏览器打开 `http://127.0.0.1:18901/app` 就是工作台
(对话 / 六十四卦 / 历史 / 工具 / 状态 / 设置)。

## 铁律 (改坏了 CI 会红)

1. 卦理推演不调 LLM —— 64i 是确定性计算。
2. LLM 解读必看 64i 真源 —— 不许凭模型记忆编卦辞。
3. MCP 只执行, 不推理。
4. 不许留「空气泡」—— 降级路径不许把错误变成空结果/假成功, 宁可大声报错。
5. 路径里不许写死机器名/人名 —— 一律走 `config/node_config.js` 解析器或环境变量。
6. 真实 API key / 本机绝对路径 / 私人记忆 / 崩溃报告 / 过程文档 一律不入库。
7. `web/app` 是零构建的手写静态页 —— 不引 npm 包、不引 webfont、不加外链、不做打包。

## 改动的规矩

- 改了 64i ⇒ 在 `apps/core/64i/provenance.js` 登记来源 (`tests/provenance-*.test.js` 会抓漏)。
- 加了工具 ⇒ 名字要进对应角色的白名单 (真源: `apps/core/agents/gua-identity.js`)。
- 改了判定 ⇒ **同一概念的所有用法都得跟着走** (判据只有一个)。
- 守卫写完要**逐条变异验证** (改回旧行为, 看它是否真报红)。
- 第三方素材 (图标路径 / 字体 / 片段) ⇒ 归属写进仓库根 `NOTICE`, 别只写在代码注释里。
