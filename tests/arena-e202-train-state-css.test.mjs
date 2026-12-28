/**
 * E2-02：MD /train 内联 display/width 治理、data-phase + --progress 驱动与 arena-train.css !important 预算门禁。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

function walkTs(dir) {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkTs(p));
    else if (ent.name.endsWith('.ts')) out.push(p);
  }
  return out;
}

test('E2-02 src/train 零 .style.display 读写赋值、零 .style.width 内联宽度赋值', () => {
  for (const f of walkTs(path.join(ROOT, 'src/train'))) {
    const s = fs.readFileSync(f, 'utf8');
    assert.ok(!/\.style\.display\s*=/.test(s), f + ' 不得出现 .style.display = 赋值');
    assert.ok(!/\.style\.width\s*=/.test(s), f + ' 不得出现 .style.width = 赋值');
    assert.ok(!s.includes('style.display'), f + ' 不得残留 style.display 依赖（统一用 hidden / getComputedStyle）');
  }
});

test('E2-02 data-phase 与 --progress 机制接线完整且 state.ts 保持纯 reducer 无 DOM', () => {
  const ai = read('src/train/ai.ts');
  const online = read('src/train/online.ts');
  const phase = read('src/train/phase.ts');
  const css = read('public/css/arena-train.css');
  assert.ok(phase.includes("setAttribute('data-phase', phase)"), 'phase.ts 写入 data-phase');
  for (const ph of ['loading', 'question', 'reveal', 'result', 'waiting']) {
    assert.ok(ai.includes("setTrainPhase('" + ph + "')") || online.includes("setTrainPhase('" + ph + "')"), '相位 ' + ph + ' 被调度');
  }
  assert.ok(ai.includes("setProperty('--progress'") && online.includes("setProperty('--progress'"), '计时进度走 --progress 自定义属性');
  assert.ok(css.includes('body[data-phase="waiting"] #battleCard'), 'CSS 按 data-phase 驱动答题卡显隐');
  assert.ok(css.includes('width: var(--progress, 100%);'), 'CSS 消费 --progress 宽度');
  const st = read('src/train/state.ts');
  assert.ok(!st.includes('document.') && !st.includes('setTrainPhase'), 'state.ts 保持纯函数无 DOM');
});

test('E2-02 arena-train.css !important 预算 <=270 且全部红线/静态锚点保留', () => {
  const css = read('public/css/arena-train.css');
  const impCount = (css.match(/!important/g) || []).length;
  assert.ok(impCount <= 270, 'arena-train.css !important 数量 ' + impCount + ' 应 <= 270');
  const th = read('public/train.html');
  assert.ok(th.includes('dictVersion:95,'), 'dictVersion=95 不动');
  assert.ok(th.includes('href="/css/arena-train.css?v=t7-1"'), 'arena-train.css?v=t7-1 不动');
  assert.equal(read('public/i18n/VERSION').trim(), '95', 'public/i18n/VERSION=95 不动');

  const cardStart = css.indexOf('body.md-arena-on #battleCard.battle-card {');
  const cardBlock = css.slice(cardStart, css.indexOf('}', cardStart) + 1);
  for (const s of ['backdrop-filter: none !important;', '-webkit-backdrop-filter: none !important;', 'background-color: rgba(20, 25, 49, .95) !important;', 'radial-gradient(']) {
    assert.ok(cardBlock.includes(s), 'cardBlock 缺锚点 ' + s);
  }
  assert.ok(!cardBlock.includes('blur('), 'cardBlock 不含 blur(');
  const topStart = css.indexOf('body.md-arena-on .battle-top {');
  const topBlock = css.slice(topStart, css.indexOf('}', topStart) + 1);
  assert.ok(topBlock.includes('backdrop-filter: blur(12px) !important;'), 'topBlock 保留 blur(12px) !important');

  assert.ok(css.includes('/* E2-06：/train 视觉净化'), 'E2-06 注释块保留');
  assert.ok(css.includes('calc(3 * 1.32em)'), 'calc(3 * 1.32em) 保留');
  assert.ok(css.includes('height: 48px !important'), 'height: 48px !important 保留');
  assert.ok(css.includes('min-height: 44px !important'), 'min-height: 44px !important 保留');
  assert.ok(css.includes('body.md-arena-on .arena-more-btn::after { inset: 0 !important; }'), 'more 伪元素 inset 锚点保留');
  assert.ok(css.includes('grid-template-columns: repeat(2, minmax(0, 1fr)) !important'), '2x2 网格 !important 保留');
  assert.ok(css.includes('user-select: text !important'), 'user-select text !important 保留');
  assert.ok(css.includes('min-height: 56px !important;'), 'sheet 56px !important 保留');
  assert.ok(css.includes('background-color: var(--arena-interactive, #4F46E5) !important;'), 'switch interactive token !important 保留');
  const slotRules = css.match(/[^{}]*#arenaHintSlot[^{}]*\{[^}]*\}/g) || [];
  assert.ok(slotRules.length > 0 && slotRules.every((r) => !/(?<![-\w])bottom\s*:/.test(r)), '提示槽无 bottom 规则');
});

test('E2-02 package.json test 挂载本测试', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.ok(((pkg.scripts['test:static'] || '') + ' ' + (pkg.scripts['test:behavior'] || '')).includes('tests/arena-e202-train-state-css.test.mjs'));
});
