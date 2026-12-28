/**
 * E3-02：MD /train backdrop-filter 面积预算与 #battleCard 材质契约测试。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  computeUnionAreaRatio, parseCssColor, compositeOver, relativeLuminance, contrastRatio,
} from '../scripts/lib/arena-visual-budget.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('E3-02 纯函数：矩形并集面积重叠不重复计数且按视口裁剪', () => {
  // 两个 100x100 重叠 50x100 -> 并集 15000 / (500*400) = 0.075
  const ratio = computeUnionAreaRatio([
    { x: 0, y: 0, width: 100, height: 100 },
    { x: 50, y: 0, width: 100, height: 100 },
  ], 500, 400);
  assert.ok(Math.abs(ratio - 0.075) < 1e-9, `期望 0.075 实际 ${ratio}`);

  // 完全相同的两个矩形并集等于单个，不翻倍
  const dup = computeUnionAreaRatio([
    { x: 10, y: 10, width: 200, height: 200 },
    { x: 10, y: 10, width: 200, height: 200 },
  ], 400, 400);
  assert.ok(Math.abs(dup - 0.25) < 1e-9);

  // 超出视口的部分裁剪掉；视口外负坐标矩形不计面积
  const off = computeUnionAreaRatio([
    { x: -100, y: -100, width: 200, height: 200 },
    { x: 900, y: 900, width: 50, height: 50 },
  ], 500, 400);
  assert.ok(Math.abs(off - (100 * 100) / 200000) < 1e-9, `裁剪面积异常 ${off}`);

  // 非连续 x 分片（棋盘格交错）也精确
  const complex = computeUnionAreaRatio([
    { x: 0, y: 0, width: 10, height: 100 },
    { x: 20, y: 0, width: 10, height: 100 },
    { x: 0, y: 50, width: 30, height: 50 },
  ], 100, 100);
  assert.ok(Math.abs(complex - 0.25) < 1e-9, `复杂并集异常 ${complex}`);
});

test('E3-02 纯函数：颜色解析、alpha 合成与 WCAG 对比度', () => {
  assert.deepEqual(parseCssColor('rgba(20, 25, 49, 0.95)'), [20, 25, 49, 0.95]);
  assert.deepEqual(parseCssColor('#FCD34D'), [252, 211, 77, 1]);
  assert.equal(parseCssColor('transparent')[3], 0);
  const white = [255, 255, 255, 1];
  const black = [0, 0, 0, 1];
  assert.ok(Math.abs(contrastRatio(white.slice(0, 3), black.slice(0, 3)) - 21) < 1e-6);
  assert.equal(relativeLuminance([255, 255, 255]), 1);
  const mixed = compositeOver([255, 255, 255, 0.5], black);
  assert.ok(Math.abs(mixed[0] - 127.5) < 1e-6 && Math.abs(mixed[3] - 1) < 1e-6);
});

test('E3-02 静态契约：#battleCard 移除 backdrop blur 并提升底色到 0.95 + 径向高光，顶栏 blur 降为 12px', () => {
  const css = read('public/css/arena-train.css');
  const cardStart = css.indexOf('body.md-arena-on #battleCard.battle-card {');
  assert.ok(cardStart > 0, '缺少 #battleCard 规则');
  const cardBlock = css.slice(cardStart, css.indexOf('}', cardStart) + 1);
  assert.ok(cardBlock.includes('backdrop-filter: none !important;'), '#battleCard backdrop-filter 必须为 none !important');
  assert.ok(cardBlock.includes('-webkit-backdrop-filter: none !important;'), '#battleCard -webkit-backdrop-filter 必须为 none');
  assert.ok(!cardBlock.includes('blur('), '#battleCard 块内不得残留 blur()');
  assert.ok(cardBlock.includes('background-color: rgba(20, 25, 49, .95) !important;'), '卡片底色不透明度需为 0.95');
  assert.ok(cardBlock.includes('radial-gradient('), '卡片需带顶部径向渐变光晕');

  const topStart = css.indexOf('body.md-arena-on .battle-top {');
  const topBlock = css.slice(topStart, css.indexOf('}', topStart) + 1);
  assert.ok(topBlock.includes('backdrop-filter: blur(12px) !important;'), '顶栏毛玻璃降为 blur(12px)');

  // E2-06 / 红线参数不动
  assert.ok(css.includes('/* E2-06：/train 视觉净化'), 'E2-06 规则块保留');
  assert.ok(css.includes('calc(3 * 1.32em)'), 'E1-01 题干轨道保留');
  assert.ok(css.includes('height: 48px !important'), '提示槽 48px 保留');
  const th = read('public/train.html');
  assert.ok(th.includes('dictVersion:95,'), 'dictVersion:95 不动');
  assert.ok(th.includes('href="/css/arena-train.css?v=t7-1"'), 'CSS 链接参数 ?v=t7-1 不动');
});

test('E3-02 门禁脚本与 CI 接入契约', () => {
  const gate = read('scripts/check-blur-budget.mjs');
  assert.ok(gate.includes('computeUnionAreaRatio'), '门禁脚本使用并集面积算法');
  assert.ok(gate.includes("backdropFilter"), '门禁脚本检查 computed backdropFilter');
  assert.ok(gate.includes('contrastRatio'), '门禁脚本检查文字对比度');
  assert.ok(gate.includes('longtask'), '门禁脚本监控 longtask');
  assert.ok(gate.includes('arenaMoreBtn') && gate.includes('battleNext'), '门禁脚本真实操作 Sheet 与切题');

  const yml = read('.github/workflows/build-gate.yml');
  assert.ok(yml.includes('node scripts/check-blur-budget.mjs --out=blur-budget-report.json'), 'CI 执行 E3-02 模糊预算门禁');
  assert.ok(yml.includes('name: blur-budget-report'), 'CI 上传 blur-budget-report artifact');
});
