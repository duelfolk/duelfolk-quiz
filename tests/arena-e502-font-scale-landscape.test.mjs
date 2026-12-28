/**
 * E5-02 200% 缩放与横屏压力门禁：静态契约与纯函数单测（不启动浏览器，归 test:static 层）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FONT_SCALE_ROOT_PX,
  PAGE_SCALE_FACTOR_200,
  LANDSCAPE_VIEWPORTS,
  LANDSCAPE_MIN_TARGET_H,
  LANDSCAPE_MIN_QUESTION_FONT,
  FONT_SCALE_MATCHES,
  LANDSCAPE_SCENARIOS,
  computeRectOverlap,
  findRectOverlaps,
  evaluateFontScaleScan,
  evaluateLandscapeScenario,
  collectFontScaleItemsInBrowser,
  measureFontScaleReachInBrowser,
} from '../scripts/font-scale-landscape-core.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = fs.existsSync(path.join(ROOT, 'public/i18n/VERSION'))
  ? 'md'
  : (fs.existsSync(path.join(ROOT, 'src/games/24-game/styles.css')) ? 'nd' : 'bd');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('E5-02 constants: 200% scale modes and 844x390 / 640x360 landscape viewports >=40px / >=14px', () => {
  assert.equal(FONT_SCALE_ROOT_PX, 32);
  assert.equal(PAGE_SCALE_FACTOR_200, 2);
  assert.equal(LANDSCAPE_MIN_TARGET_H, 40);
  assert.equal(LANDSCAPE_MIN_QUESTION_FONT, 14);
  assert.deepEqual(LANDSCAPE_VIEWPORTS.map((v) => [v.w, v.h]), [[844, 390], [640, 360]]);
});

test('E5-02 scenario matrix covers site homepage and required representative matches', () => {
  const scaleIds = FONT_SCALE_MATCHES[SITE].map((m) => m.id);
  const landIds = LANDSCAPE_SCENARIOS[SITE].map((s) => s.id);
  if (SITE === 'bd') {
    assert.ok(scaleIds.includes('bd-home'));
    assert.ok(scaleIds.includes('bd-chess'));
    assert.ok(scaleIds.includes('bd-ttt'));
    assert.deepEqual(landIds, ['bd-chess', 'bd-ttt']);
  } else if (SITE === 'nd') {
    assert.ok(scaleIds.includes('nd-home'));
    assert.ok(scaleIds.includes('nd-24'));
    assert.ok(scaleIds.includes('nd-sudoku'));
    assert.deepEqual(landIds, ['nd-24', 'nd-sudoku']);
  } else {
    assert.ok(scaleIds.includes('md-home'));
    assert.ok(scaleIds.includes('md-train'));
    assert.ok(FONT_SCALE_MATCHES.md.find((m) => m.id === 'md-train').route.startsWith('/train?mode=ai'));
    assert.deepEqual(landIds, ['md-train']);
  }
});

test('E5-02 computeRectOverlap & findRectOverlaps ignore touching edges and nested pairs, catch real overlaps', () => {
  const a = { x: 0, y: 0, w: 100, h: 40 };
  const touching = { x: 100, y: 0, w: 100, h: 40 };
  assert.ok(computeRectOverlap(a, touching).w <= 0);
  assert.equal(computeRectOverlap(a, touching).area, 0);
  const items = [
    { label: 'A', rect: a },
    { label: 'B', rect: { x: 10, y: 10, w: 80, h: 30 } },
    { label: 'C', rect: touching },
  ];
  const ov = findRectOverlaps(items, []);
  assert.equal(ov.length, 1);
  assert.equal(ov[0].a, 'A');
  assert.equal(ov[0].b, 'B');
  assert.equal(findRectOverlaps(items, [[0, 1]]).length, 0);
});

test('E5-02 evaluateFontScaleScan: green on clean sample, red on overlap / unreachable / blocked / unapplied scale', () => {
  const goodItems = [
    { label: 'b1', rect: { x: 0, y: 0, w: 100, h: 44 }, inViewport: true, inVisualViewport: true, centerHit: true },
    { label: 'b2', rect: { x: 120, y: 0, w: 100, h: 44 }, inViewport: true, inVisualViewport: true, centerHit: true },
  ];
  const base = { items: goodItems, nested: [], mode: 'page-200', vvScale: 2, rootFontPx: 16 };
  assert.equal(evaluateFontScaleScan(base).ok, true);
  assert.equal(evaluateFontScaleScan({ ...base, mode: 'text-200', vvScale: 1, rootFontPx: 32 }).ok, true);
  assert.equal(evaluateFontScaleScan({ ...base, vvScale: 1.2 }).ok, false);
  assert.equal(evaluateFontScaleScan({ ...base, mode: 'text-200', rootFontPx: 16 }).ok, false);
  assert.equal(evaluateFontScaleScan({ ...base, items: [] }).ok, false);
  const badOverlap = [goodItems[0], { ...goodItems[1], rect: { x: 50, y: 10, w: 100, h: 44 } }];
  assert.equal(evaluateFontScaleScan({ ...base, items: badOverlap }).ok, false);
  assert.equal(evaluateFontScaleScan({ ...base, items: [{ ...goodItems[0], inVisualViewport: false }] }).ok, false);
  assert.equal(evaluateFontScaleScan({ ...base, items: [{ ...goodItems[0], centerHit: false }] }).ok, false);
});

test('E5-02 evaluateLandscapeScenario: enforces >=40px height, viewport bounds, >=14px question font and real action', () => {
  const primary = [{ label: 'opt0', rect: { x: 20, y: 200, w: 200, h: 48 } }];
  const good = { viewport: { w: 640, h: 360 }, primary, questionFontPx: 15, actionOk: true };
  assert.equal(evaluateLandscapeScenario(good).ok, true);
  assert.equal(evaluateLandscapeScenario({ ...good, primary: [{ label: 'opt0', rect: { x: 20, y: 200, w: 200, h: 39 } }] }).ok, false);
  assert.equal(evaluateLandscapeScenario({ ...good, primary: [{ label: 'opt0', rect: { x: 20, y: 330, w: 200, h: 48 } }] }).ok, false);
  assert.equal(evaluateLandscapeScenario({ ...good, questionFontPx: 13 }).ok, false);
  assert.equal(evaluateLandscapeScenario({ ...good, actionOk: false }).ok, false);
  assert.equal(evaluateLandscapeScenario({ ...good, boardRect: { x: 0, y: 0, w: 300, h: 500 } }).ok, false);
});

test('E5-02 browser collectors are self-contained (serializable without closure) and exclude collapsed details', () => {
  const cSrc = collectFontScaleItemsInBrowser.toString();
  const rSrc = measureFontScaleReachInBrowser.toString();
  for (const src of [cSrc, rSrc]) {
    assert.ok(src.includes('checkVisibility'));
    assert.ok(src.includes('details:not([open])'));
    assert.ok(!src.includes('import('));
  }
  assert.ok(cSrc.includes('getBoundingClientRect'));
  assert.ok(rSrc.includes('elementFromPoint'));
  assert.ok(rSrc.includes('visualViewport'));
});

test('E5-02 wiring: check-arena-e2e branch, CI build gate after pnpm build, test:static layer only', () => {
  const entry = read('scripts/check-arena-e2e.mjs');
  assert.ok(entry.includes('font-scale-landscape'));
  assert.ok(entry.includes('check-touch-targets'));
  assert.ok(entry.includes('font-scale-landscape-core.mjs'));
  const core = read('scripts/touch-targets-core.mjs');
  for (const fn of ['startStaticServer', 'launchChrome', 'openTouchPage', 'waitForExpr', 'readinessExprFor']) {
    assert.match(core, new RegExp('export (?:async )?function ' + fn + '\\b'));
  }
  const wf = read('.github/workflows/build-gate.yml');
  const buildIdx = wf.indexOf('run: pnpm build');
  const fslIdx = wf.indexOf('node scripts/check-arena-e2e.mjs --suite=font-scale-landscape');
  const touchIdx = wf.indexOf('node scripts/check-arena-e2e.mjs --check-touch-targets');
  assert.ok(buildIdx >= 0 && touchIdx > buildIdx && fslIdx > touchIdx, 'font-scale-landscape gate must run in build job after pnpm build and touch gate');
  const pkg = JSON.parse(read('package.json'));
  assert.ok(pkg.scripts['test:static'].includes('tests/arena-e502-font-scale-landscape.test.mjs'));
  assert.ok(!pkg.scripts['test:behavior'].includes('tests/arena-e502-font-scale-landscape.test.mjs'));
});

test('E5-02 site red lines: ND zero relaxation of default CASES; MD train cache token & arena-train.css !important budget', () => {
  if (SITE === 'nd') {
    const g = read('scripts/check-inmatch-geometry.mjs');
    const m = g.match(/const CASES = \[([\s\S]*?)\n\];/);
    assert.ok(m, 'default CASES block must exist');
    const rows = m[1].split('\n').filter((l) => l.trim().startsWith('['));
    assert.equal(rows.length, 17, 'default CASES must keep original 17 entries');
    assert.ok(g.includes('const LANDSCAPE_CASES = ['));
    assert.ok(g.includes('GATE_CASE_SET'));
    assert.ok(g.includes('of ACTIVE_CASES'));
    const wf = read('.github/workflows/build-gate.yml');
    assert.ok(wf.includes('GATE_CASE_SET=landscape node scripts/check-inmatch-geometry.mjs'));
    assert.ok(read('src/games/24-game/styles.css').includes('@media (max-height: 520px) and (orientation: landscape)'));
    assert.ok(read('src/games/sudoku/sudoku.css').includes('@media (max-height: 520px) and (orientation: landscape)'));
  }
  if (SITE === 'md') {
    const html = read('public/train.html');
    assert.ok(html.includes('arena-train.css?v=t7-1'));
    assert.ok(html.includes('@media (max-height: 520px) and (orientation: landscape)'));
    assert.equal(read('public/i18n/VERSION').trim(), '95');
    const css = read('public/css/arena-train.css');
    const count = (css.match(/!important/g) || []).length;
    assert.ok(count <= 270, `arena-train.css !important count ${count} must be <=270`);
  }
});
