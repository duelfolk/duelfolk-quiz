# Contributing to MD（测试分层与 UI 行为断言规则 · E0-04）

## 1. 两层测试模型

本仓测试分为两层，避免「纯 `readFileSync` + `.includes()` 字符串断言」给过期 HTML 或死代码发合格证：

| 层级 | npm script | 定义与边界 |
| --- | --- | --- |
| **static（静态层）** | `pnpm test:static` | 只读取磁盘上的 HTML / CSS / TS / JSON / 词典文件做字符串、正则、token 或结构存在性断言，**不执行**业务运行时代码。适合守护文案锚点、CSS 变量/预算、构建契约等，但**不能替代用户行为验证**。 |
| **behavior（行为层）** | `pnpm test:behavior` | 真实 import 并调用 `src/` / `public/js/` 模块函数、状态机/reducer，或用 VM / DOM mock 触发事件（click/键盘/dispatchEvent）、发起本地 HTTP/fetch 验证响应与路由跳转。混有行为断言的测试文件归入本层。 |

- `pnpm test` 是**聚合入口**（CI 现有 `pnpm test` 调用方式保持不变），依次执行 static → behavior（以及本仓原有后置检查）。
- 直连线上生产的 live 运维探针统一放在 `scripts/live-probe-*.mjs` 并登记在 `scripts/lib/test-layers.mjs` 的 `LIVE_PROBE_EXCLUDE` 白名单，仅通过 `package.json` 的 `probe:live:*` 脚本手动执行，**严禁**加入 `test:static` / `test:behavior` 清单。
- `scripts/run-test-layer.mjs` 在 CI 日志末尾显式输出 `[test-layer] layer=static ... tests=N pass=P fail=F` 与 `layer=behavior ...` 用例统计，便于分层审查。
- 测试文件**不强制移动物理目录**（保留相对 import 路径）；分层由 `package.json` 中 `test:static` / `test:behavior` 显式文件列表决定（参考命令形态 `node --test tests/...`）。新增测试文件时必须把文件名加入对应层的 script 列表，不能只加进聚合 `test`。

## 2. 团队强制规则：UI 改动必须含 behavior 断言

> **任何修改 UI 状态 / 弹层 / 路由（含页面显隐、模式切换、对局阶段流转、底部抽屉/菜单开合、301/重定向跳转）的 PR，必须至少新增（或实质性扩展）1 条 behavior 断言，并登记在 `test:behavior` 中。**

- 允许同时补充 static 断言保护 CSS/token/锚点，但**不允许只用 `readFileSync` + `.includes()` 代替 behavior 断言**。
- 纯 CSS 视觉微调若伴随状态属性/class 变化，也必须验证状态切换后的 DOM 属性或 computed/行为结果，而非只检查 CSS 字符串。
- 清理死源码 / 301 下线旧页面（如 E4-05）时，测试应断言**构建产物中不存在**或 **301 行为真实生效**（或运行时逻辑正向契约），禁止锁死已删除或永不进生产包的旧 HTML 源码结构。
- 历史混层文件后续触及时建议逐步拆分为纯 static 文件 + 纯 behavior 文件；新测试直接按性质二选一归层。

## Arena 对局交互强调色「家族色」规范（E2-07）

- `--brand-600`（`#4F46E5`）为锁定品牌主色，不在 Arena 舞台层改写。
- 对局内交互反馈统一使用两个本地 token（只增在 `--arena-*` 命名空间，不改 fe-shared 锁文件）：
  - `--arena-interactive`（默认 `#4F46E5`）：专门驱动 Bottom Sheet **开关 on 态轨道**、选项选中态填充、tab 激活指示与原生控件 `accent-color`。与 `--arena-cta-bg` 同源，杜绝「紫主按钮 + 青/异色开关」同屏混色。
  - `--arena-interactive-hi`（默认 `#818CF8`）：深底上的**键盘焦点环**与**选中描边**，保证对深底（`#0B0D1A` / `#141A30`）非文本对比度 ≥3:1（实测约 5.7–6.5:1）。
- `--arena-accent` 若保留（如 BD 的青色），仅限状态灯、环境光晕或装饰性强调，**不得**再用于开关 on 态、选项选中描边或键盘焦点环。
- 旋钮统一白色系：白旋钮在 `#4F46E5` 上对比度约 6.3:1（`#E9ECFF` 为 5.36:1），满足 ≥3:1 非文本对比度。
- 变量级收敛，不改 DOM 类名与布局；回归验证除 `pnpm build && pnpm test` 外，用真实 Chromium 打开对局 Bottom Sheet 比对 `getComputedStyle`。

## Arena 组件「显式状态属性 + data-action 事件委托」规范（E4-07）

适用范围：**新写或重构的 Arena HUD / Sheet / 舞台组件强制遵守**；目录级 CI 门禁 `node scripts/check-arena-component-contract.mjs` 只对指定新目录 `src/arena/` 启用，存量老控制器（如 ND `24-game/index.ts` 的 `$("id").onclick`、`src/train/ai.ts` 历史显隐写法）**不强改、不一次性重写**，由 E4-03 / E4-04 按「存量随改随迁」渐进迁移。

1. **状态显式可推导**：组件状态放根节点 `data-*` 属性（如 `data-sheet="open|closed"`、`data-phase="loading|question|reveal"`）或原生语义属性 `aria-expanded` / `aria-pressed`；视觉显隐由 CSS 属性选择器（`[data-sheet="closed"] ...` 等）驱动。组件内部**禁止** `el.style.display` 赋值切状态。
2. **事件统一委托**：使用 `src/arena/component-core.ts` 的 `delegate(root, actionMap)` 在容器上挂唯一原生监听，子节点通过 `data-action="..."` 声明意图；**禁止** `onclick=` 模板字符串、`.onclick =` 属性赋值和 HTML 内联 `on*` 属性（三站 HTML 内联 `on*` 计数保持为 0），禁止每次 render 对子节点重复 `addEventListener`。
3. **幂等与可清理**：`setPhase(el, phase)` 与组件状态变更在值未变化时不重复写 DOM、不重复派发变更回调；`delegate` 对同一 `(root, eventType)` 重复初始化只更新 handlers 不叠加原生监听，返回的 `dispose()` 可安全重复调用。
4. **零 innerHTML 拼接优先**：新增组件优先用 `createElement` + `textContent` 构建 DOM，降低 XSS 与事件属性注入面。
5. **测试与门禁**：行为契约测试放 `test:behavior`（覆盖重复点击幂等、嵌套子元素 `closest('[data-action]')` 匹配、禁用态忽略与 dispose 清理），CSS 属性选择器与目录静态契约由 `check-arena-component-contract.mjs` 守护。参考实现：`src/arena/arena-sheet.ts` + `src/arena/arena-sheet.css`。
