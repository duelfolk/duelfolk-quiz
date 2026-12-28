/**
 * P2 记忆新游戏契约测试 · RecallDuel 墓碑版（Wave 2，2026-12-28）
 * ────────────────────────────────────────────────────────────────────────
 * 背景：本仓从 eyetoolkit/memoryduel-web 派生为独立的 RecallDuel 知识问答站
 *       （03-decisions-wave0.md 决策 1 甲 + 4 乙）。原 7 款记忆小游戏大厅
 *       （games/<slug>/lobby/index.html）、记忆日挑战大厅（/games/daily-challenge/）
 *       与它们的 _redirects 301 在 RecallDuel 一律撤除，并让其 404。
 *       记忆侧契约（public/shared/daily-client.js 的 6 关 LEVELS / 轮数 / 满分 /
 *       请求体）由 memoryduel-web 仓继续维护 —— 本仓不再持有这些页面与入口。
 *
 * 因此本文件从「契约数值对照」改写为「删除不留尾巴」的墓碑断言：
 *   1. 7 个 slug 的 lobby 目录不存在（源码树里没有死页面）
 *   2. public/_redirects 没有任何 /games/<slug> 规则（零 301，直接 404）
 *   3. 首页 / 知识对决大厅 / 日挑战页没有任何指向它们的 <a href>
 *   4. dist 产物里也没有它们的页面或 chunk
 *   5. 记忆日挑战的共享客户端仍在本仓（/daily/ 复用），只是不再有页面入口
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const RETIRED = [
  'number-recall', 'sequence-memory', 'color-recall',
  'emoji-ghost', 'chimp-test', 'word-recall', 'daily-challenge',
];
const PAGE_DIRS = ['index.html', 'games/knowledge-duel/lobby/index.html', 'daily/index.html'];

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

test('P2 墓碑：7 款记忆游戏 lobby 页面已从 RecallDuel 源码树删除', () => {
  for (const slug of RETIRED) {
    assert.ok(!fs.existsSync(path.join(ROOT, 'games', slug)), `games/${slug}/ 应已删除（含 lobby/index.html）`);
  }
  assert.ok(fs.existsSync(path.join(ROOT, 'games/knowledge-duel/lobby/index.html')), '知识对决大厅必须保留');
});

test('P2 墓碑：public/_redirects 不再有任何 /games/<slug> 规则（零 301 → 404）', () => {
  const rd = fs.readFileSync(path.join(ROOT, 'public/_redirects'), 'utf8');
  for (const slug of RETIRED) {
    assert.ok(!new RegExp('^\\s*/games/' + slug + '\\b', 'm').test(rd), `${slug} 不应再有 _redirects 规则`);
  }
  assert.ok(/^\s*\/games\/knowledge-duel\b/m.test(rd), '知识对决大厅入口规则仍在');
});

test('P2 墓碑：首页 / 大厅 / 日挑战没有任何内链指向已撤除路由', () => {
  for (const rel of PAGE_DIRS) {
    const html = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    for (const m of html.matchAll(/<a\b[^>]*\bhref=["']([^"']+)["'][^>]*>/gi)) {
      const u = new URL(m[1], 'https://www.recallduel.com');
      for (const slug of RETIRED) {
        assert.ok(!u.pathname.startsWith(`/games/${slug}`), `${rel} 不应内链到 ${m[1]}`);
      }
    }
  }
});

test('P2 墓碑：dist/ 不含已撤除页面或 chunk，知识对决大厅正常产出', () => {
  const dist = path.join(ROOT, 'dist');
  assert.ok(fs.existsSync(dist), '运行测试前需先构建 dist/');
  const rels = walk(dist).map((f) => path.relative(dist, f).replace(/\\/g, '/'));
  assert.ok(rels.includes('games/knowledge-duel/lobby/index.html'), '知识对决大厅 dist 产物必须存在');
  for (const rel of rels) {
    for (const slug of RETIRED) {
      assert.ok(!rel.startsWith(`games/${slug}/`) && rel !== `games/${slug}.html`, `dist 不应产出 ${rel}`);
    }
  }
  assert.ok(fs.existsSync(path.join(ROOT, 'public/shared/daily-client.js')), 'daily-client.js 仍供 /daily/ 复用');
});
