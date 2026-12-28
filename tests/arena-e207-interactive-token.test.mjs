import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

function parseHex(hex) {
  const h = hex.replace('#', '').trim();
  const n = parseInt(h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function relLum(rgb) {
  const f = (v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
  return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);
}
function contrast(hexA, hexB) {
  const l1 = relLum(parseHex(hexA)), l2 = relLum(parseHex(hexB));
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}
function parseRootTokens(css) {
  const out = {};
  const rootMatch = css.match(/:root\s*\{([\s\S]*?)\}/);
  if (!rootMatch) return out;
  for (const m of rootMatch[1].matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) out[m[1]] = m[2].trim();
  return out;
}
function assertInBehavior(pkgText) {
  const pkg = JSON.parse(pkgText);
  assert.ok((pkg.scripts['test:behavior'] || '').includes('tests/arena-e207-interactive-token.test.mjs'), 'registered in behavior');
  assert.ok(!(pkg.scripts['test:static'] || '').includes('tests/arena-e207-interactive-token.test.mjs'), 'not duplicated in static');
}

const read = (p) => fs.readFileSync(p, 'utf8');

test('E2-07 MD --arena-interactive 与 --arena-interactive-hi 声明且不触碰 --brand 令牌', () => {
  const css = read('public/css/arena-train.css');
  const root = parseRootTokens(css);
  assert.equal(root['--arena-interactive'].toUpperCase(), '#4F46E5');
  assert.equal(root['--arena-interactive-hi'].toUpperCase(), '#818CF8');
  assert.ok(!/--brand-(?:50|100|200|400|500|600|700|800|900)\s*:/.test(css));
  assert.ok(read('public/train.html').includes('arena-train.css?v=t7-1'), 'CSS 缓存串保持 t7-1');
  assert.equal(read('public/i18n/VERSION').trim(), '95');
});

test('E2-07 MD E2-05 Sheet 开关 on、焦点环与 accent-color 使用 var(--arena-interactive 家族 token', () => {
  const css = read('public/css/arena-train.css');
  const onRule = css.match(/\.arena-sheet-row\[aria-checked="true"\] \.arena-sheet-switch\s*\{[^}]*\}/)[0];
  assert.ok(onRule.includes('background-color: var(--arena-interactive, #4F46E5) !important;'), '开关 on 直接消费 --arena-interactive');
  assert.ok(!onRule.includes('var(--brand'), '开关 on 不再直接绑 --brand');
  const focusRule = css.match(/\.arena-sheet-row:focus-visible\s*\{[^}]*\}/)[0];
  assert.ok(focusRule.includes('outline: 2px solid var(--arena-interactive-hi, #818CF8) !important;'));
  assert.ok(css.includes('accent-color: var(--arena-interactive, #4F46E5);'));
});

test('E2-07 MD 非文本对比度：白旋钮对交互底色 ≥3:1，hi 焦点环对 Sheet 深底 ≥3:1', () => {
  const root = parseRootTokens(read('public/css/arena-train.css'));
  assert.ok(contrast('#FFFFFF', root['--arena-interactive']) >= 3, 'knob vs switch on bg');
  assert.ok(contrast('#FFFFFF', root['--arena-interactive']) >= 4.5, 'white on interactive');
  assert.ok(contrast(root['--arena-interactive-hi'], '#141A30') >= 3, 'focus ring hi vs sheet bg #141A30');
  assertInBehavior(read('package.json'));
});
