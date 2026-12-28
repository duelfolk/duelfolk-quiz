import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  TOUCH_TARGET_MIN,
  INLINE_LINK_MIN_LH_RATIO,
  TOUCH_CANDIDATE_SELECTOR,
  EXEMPTION_RULES,
  EXEMPTION_REASONS,
  TOUCH_CORE_PAGES,
  DEFAULT_TOUCH_VIEWPORTS,
  classifyExemption,
  validateExemptionEntries,
  evaluateTouchScan,
  collectTouchPageInBrowser,
} from '../scripts/touch-targets-core.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const IS_BD = fs.existsSync(path.join(ROOT, 'games/chess/index.html'));
const IS_ND = fs.existsSync(path.join(ROOT, 'games/sudoku/index.html')) && !IS_BD;
const SITE = IS_BD ? 'bd' : (IS_ND ? 'nd' : 'md');

const itemBase = (over = {}) => ({
  idx: 0, sel: 'button.demo', tag: 'button', display: 'flex', inNav: false,
  fontSize: 14, lineHeightPx: 20, text: 'Demo',
  rect: { x: 10, y: 10, w: 48, h: 44 }, effRect: { left: 10, top: 10, right: 58, bottom: 54, width: 48, height: 44 },
  effDocRect: { x: 10, y: 10, w: 48, h: 44 }, isFixed: false,
  centerHit: true, innerEdgeHits: [true, true, true, true], outerEdgeHits: ['non-control', 'non-control', 'non-control', 'non-control'],
  ...over,
});

test('E2-14: 核心页面矩阵为 4 个槽位（home/lobby/match/daily），双移动视口与 44px 阈值契约稳定', () => {
  assert.equal(TOUCH_TARGET_MIN, 44);
  assert.ok(TOUCH_CANDIDATE_SELECTOR.includes('button') && TOUCH_CANDIDATE_SELECTOR.includes('[role="button"]'));
  assert.deepEqual(DEFAULT_TOUCH_VIEWPORTS.map((v) => [v.w, v.h]), [[390, 844], [360, 640]]);
  for (const s of ['bd', 'nd', 'md']) {
    assert.deepEqual(TOUCH_CORE_PAGES[s].map((p) => p.slot), ['home', 'lobby', 'match', 'daily']);
    assert.equal(new Set(TOUCH_CORE_PAGES[s].map((p) => p.path)).size, 4);
  }
  if (SITE === 'bd') {
    // BD 无 /daily/ 路由，显式映射到第二代表对局并记录原因
    const fourth = TOUCH_CORE_PAGES.bd[3];
    assert.equal(fourth.path, '/games/gomoku/?mode=ai');
    assert.ok(fourth.note && fourth.note.length > 0);
    assert.ok(!fs.existsSync(path.join(ROOT, 'daily/index.html')));
  } else {
    assert.equal(TOUCH_CORE_PAGES[SITE][3].path, '/daily/');
    assert.ok(fs.existsSync(path.join(ROOT, 'daily/index.html')));
  }
});

test('E2-14: 豁免规则显式列出且每条豁免都带豁免原因（inline-text-link 需 display:inline 且 line-height>=1.5）', () => {
  assert.ok(EXEMPTION_RULES.length >= 1);
  for (const r of EXEMPTION_RULES) assert.ok(typeof r.reason === 'string' && r.reason.length > 0 && r.description.length > 0);
  assert.deepEqual(EXEMPTION_REASONS, ['inline-text-link']);
  assert.equal(INLINE_LINK_MIN_LH_RATIO, 1.5);

  const okInline = classifyExemption(itemBase({ tag: 'a', display: 'inline', fontSize: 12, lineHeightPx: 19.2 }));
  assert.equal(okInline.exempt, true);
  assert.equal(okInline.reason, 'inline-text-link');

  // 行高比 <1.5、nav 内链接、flex 块级链接均不豁免
  assert.equal(classifyExemption(itemBase({ tag: 'a', display: 'inline', fontSize: 12, lineHeightPx: 14 })).exempt, false);
  assert.equal(classifyExemption(itemBase({ tag: 'a', display: 'inline', inNav: true, fontSize: 12, lineHeightPx: 19.2 })).exempt, false);
  assert.equal(classifyExemption(itemBase({ tag: 'a', display: 'block', fontSize: 12, lineHeightPx: 19.2 })).exempt, false);
  assert.equal(classifyExemption(itemBase({ tag: 'button' })).exempt, false);

  assert.deepEqual(validateExemptionEntries([{ reason: 'inline-text-link' }, { reason: '' }, {}]), [1, 2]);
});

test('E2-14: evaluateTouchScan 对 <44x44、中心/边缘内 2px 未命中、热区重叠均判红，对合规与行内豁免判绿', () => {
  // 合规目标
  const ok = evaluateTouchScan({ items: [itemBase()] });
  assert.equal(ok.ok, true);
  assert.equal(ok.nonExemptBelow44Count, 0);
  assert.equal(ok.exemptionMissingReasonCount, 0);

  // <44x44（如 36px 高 chip 或 38px 高按钮）
  const small = evaluateTouchScan({ items: [itemBase({ rect: { x: 10, y: 10, w: 90, h: 36 }, effRect: { width: 90, height: 36 }, effDocRect: { x: 10, y: 10, w: 90, h: 36 } })] });
  assert.equal(small.ok, false);
  assert.equal(small.nonExemptBelow44Count, 1);

  // 中心点被遮挡
  const blocked = evaluateTouchScan({ items: [itemBase({ centerHit: false })] });
  assert.equal(blocked.ok, false);
  assert.ok(blocked.violations.some((v) => v.code === 'center-hit-miss'));

  // 边缘内 2px 未命中
  const edgeMiss = evaluateTouchScan({ items: [itemBase({ innerEdgeHits: [true, true, true, false] })] });
  assert.equal(edgeMiss.ok, false);
  assert.ok(edgeMiss.violations.some((v) => v.code === 'inner-edge-2px-miss'));

  // 相邻 ::after 扩区重叠（有效热区 box 相交）
  const overlap = evaluateTouchScan({ items: [
    itemBase({ idx: 0, effDocRect: { x: 10, y: 10, w: 60, h: 44 }, effRect: { width: 60, height: 44 } }),
    itemBase({ idx: 1, effDocRect: { x: 58, y: 10, w: 48, h: 44 }, rect: { x: 58, y: 10, w: 48, h: 44 } }),
  ] });
  assert.equal(overlap.ok, false);
  assert.equal(overlap.overlapCount, 1);

  // 合规行内链接豁免（26x14 不判红，且豁免原因非空）
  const exemptScan = evaluateTouchScan({ items: [itemBase({ tag: 'a', sel: 'a.inline', display: 'inline', rect: { x: 0, y: 0, w: 26, h: 14 }, effRect: { width: 26, height: 14 }, effDocRect: { x: 0, y: 0, w: 26, h: 14 }, fontSize: 12, lineHeightPx: 19.2 })] });
  assert.equal(exemptScan.ok, true);
  assert.equal(exemptScan.exemptCount, 1);
  assert.equal(exemptScan.exemptions[0].reason, 'inline-text-link');
});

test('E2-14: 浏览器采集器为纯函数可序列化源码（fn.toString 注入无外部闭包引用）', () => {
  const src = collectTouchPageInBrowser.toString();
  assert.ok(src.includes('elementFromPoint') && src.includes('scrollIntoView'));
  assert.ok(src.includes('getBoundingClientRect') && src.includes('lineHeight'));
});

test('E2-14: check-arena-e2e.mjs 支持 --check-touch-targets，且 build-gate.yml 在 pnpm build 后接入门禁', () => {
  const e2e = read('scripts/check-arena-e2e.mjs');
  assert.ok(e2e.includes('check-touch-targets'), '脚本需识别 --check-touch-targets');
  assert.ok(e2e.includes('./touch-targets-core.mjs'), '脚本需引用 touch-targets-core.mjs');
  const yml = read('.github/workflows/build-gate.yml');
  const iBuild = yml.indexOf('run: pnpm build');
  const iTt = yml.indexOf('node scripts/check-arena-e2e.mjs --check-touch-targets');
  assert.ok(iBuild > 0 && iTt > iBuild, 'touch-targets CI 步骤必须位于 pnpm build 之后');
  const pkg = JSON.parse(read('package.json'));
  assert.ok(pkg.scripts['test:static'].includes('tests/arena-e214-touch-targets.test.mjs'), 'test:static 需包含 E2-14 测试');
});

test('E2-14: 本站核心页 CSS/路由红线与版本常量保持不变', () => {
  if (SITE === 'bd') {
    assert.ok(read('games/chess/index.html').includes('dictVersion:91'));
    assert.ok(read('games/gomoku/index.html').includes('dictVersion:91'));
    assert.ok(read('index.html').includes('class="sf-cross"'));
    assert.ok(read('index.html').includes('utm_campaign=g2_cross_site'));
    assert.ok(read('src/styles/chrome.css').includes('E2-14'));
    assert.ok(read('src/styles/home-papergames.css').includes('min-height: 44px; min-width: 44px;'));
  } else if (SITE === 'nd') {
    assert.ok(read('index.html').includes('dictVersion:72') || read('index.html').includes('__I18N_CONFIG__'));
    assert.ok(read('index.html').includes('<meta name="theme-color" content="#F4F5F9"'));
  } else {
    assert.equal(read('public/i18n/VERSION').trim(), '95');
    assert.ok(read('public/train.html').includes('arena-train.css?v=t7-1'));
    const trainCss = read('public/css/arena-train.css');
    assert.ok((trainCss.match(/!important/g) || []).length <= 270, 'arena-train.css !important 不得超过 270');
    assert.ok(read('index.html').includes('E2-14: Apple HIG'));
    assert.ok(read('daily/index.html').includes('line-height:1.6'));
    assert.ok(read('src/styles/knowledge-lobby.css').includes('min-height: 44px'));
  }
});
