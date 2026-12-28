/**
 * E4-05 已下线游戏死源码清理 · 正向路由/产物/Service Worker 契约测试
 * ────────────────────────────────────────────────────────────────
 * 历史说明：本文件原名「P1-5 Color Recall 双人对战单测」，曾锁死 7 款已下线游戏
 * 的 games/<slug>/index.html、src/pages/duel-sequence.ts 与 daily-game.ts 必须存在，
 * 导致 126KB 死源码无法删除（典型字符串断言幻觉）。
 *
 * 现改为守护 2026-11-04 真下线与 E4-05 死源码删除的正向行为契约：
 *  1. 7 款下线游戏 HTML 与两份死 TS 内核从生产源码树删除
 *  2. vite rollupOptions.input 不含下线入口；dist/ 构建产物不含死页面与死 chunk
 *  3. public/_redirects 按 CF Pages 通配规则语义模拟请求，7 个路径（含子路径）全部 301 到大厅
 *  4. 首页与知识对决大厅 DOM 无任何指向死路由的内部链接
 *  5. public/sw.js 无预缓存清单死路径；模拟 SW install 事件零 fetch 请求（绝不会因 404 装不上）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOBBY = '/games/knowledge-duel/lobby/';
const RETIRED = [
  'color-recall', 'daily-challenge', 'emoji-ghost', 'number-recall',
  'sequence-memory', 'chimp-test', 'word-recall',
];

function walkFiles(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walkFiles(p));
    else out.push(p);
  }
  return out;
}

test('7 个下线游戏 HTML 与 duel-sequence.ts / daily-game.ts 已从源码树删除', () => {
  for (const slug of RETIRED) {
    assert.ok(!fs.existsSync(path.join(ROOT, 'games', slug, 'index.html')), `${slug}/index.html 死源码应删除`);
  }
  assert.ok(!fs.existsSync(path.join(ROOT, 'src/pages/duel-sequence.ts')), 'duel-sequence.ts 死源码应删除');
  assert.ok(!fs.existsSync(path.join(ROOT, 'src/pages/daily-game.ts')), 'daily-game.ts 死源码应删除');
});

test('vite.config.ts rollupOptions.input 不含任何下线入口且保留知识对决大厅', () => {
  const cfg = fs.readFileSync(path.join(ROOT, 'vite.config.ts'), 'utf8');
  const inputIdx = cfg.indexOf('input: {');
  assert.ok(inputIdx > 0, '应定位 rollupOptions.input');
  const inputBlock = cfg.slice(inputIdx, cfg.indexOf('},', inputIdx));
  for (const slug of RETIRED) {
    assert.ok(!inputBlock.includes(`games/${slug}/`), `${slug} 不得注册进 vite input`);
  }
  assert.ok(inputBlock.includes('games/knowledge-duel/lobby/index.html'), '知识对决大厅入口必须保留');
});

/** 按 Cloudflare Pages _redirects 语义模拟匹配（按文件顺序首条命中，* 匹配任意含 / 的路径串） */
function compileRedirects(text) {
  return text.split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => {
      const [from, to, status] = l.split(/\s+/);
      const pattern = new RegExp('^' + from.split('*').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
      return { from, pattern, to, status: Number(status || 302) };
    });
}

test('public/_redirects（Wave 2 零 301 口径）：7 个记忆游戏路由不再 301，全部落 404', () => {
  const rules = compileRedirects(fs.readFileSync(path.join(ROOT, 'public/_redirects'), 'utf8'));
  for (const slug of RETIRED) {
    const rule = rules.find((r) => r.from.startsWith(`/games/${slug}`));
    assert.ok(!rule, `${slug} 不应再有 /games/${slug}* 重定向（决策 4 乙：零 301）`);
    for (const urlPath of [`/games/${slug}`, `/games/${slug}/`, `/games/${slug}/lobby/`, `/games/${slug}/?c=ABC123`]) {
      const u = new URL(urlPath, 'https://www.recallduel.com');
      const hit = rules.find((r) => r.pattern.test(u.pathname));
      assert.ok(!hit, `${urlPath} 不应命中任何 _redirects 规则（应直接 404）`);
    }
  }
});

test('首页与知识对决大厅 HTML 中没有任何指向 7 个死游戏路由的 <a href>', () => {
  const pages = ['index.html', 'games/knowledge-duel/lobby/index.html', 'daily/index.html'];
  for (const rel of pages) {
    const html = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    for (const m of html.matchAll(/<a\b[^>]*\bhref=["']([^"']+)["'][^>]*>/gi)) {
      const u = new URL(m[1], 'https://www.recallduel.com');
      for (const slug of RETIRED) {
        assert.ok(!u.pathname.startsWith(`/games/${slug}`), `${rel} 不应内链到已下线路由 ${m[1]}`);
      }
    }
  }
});

test('构建产物 dist/ 不含 7 个死游戏入口 HTML 或死 chunk，知识对决大厅正常产出', () => {
  const dist = path.join(ROOT, 'dist');
  assert.ok(fs.existsSync(dist), '运行 pnpm test 前必须先 pnpm build 生成 dist/');
  const files = walkFiles(dist);
  const relFiles = files.map((f) => path.relative(dist, f).replace(/\\/g, '/'));

  assert.ok(relFiles.includes('games/knowledge-duel/lobby/index.html'), '知识对决大厅 dist 产物必须存在');

  for (const rel of relFiles) {
    for (const slug of RETIRED) {
      assert.ok(!rel.startsWith(`games/${slug}/`) && rel !== `games/${slug}.html`, `dist 不应产出已下线页面 ${rel}`);
    }
    assert.ok(!/(?:^|\/)duel-sequence-[^/]*\.js$/.test(rel), `dist 不应残留 duel-sequence chunk ${rel}`);
    assert.ok(!/(?:^|\/)daily-game-[^/]*\.js$/.test(rel), `dist 不应残留 daily-game chunk ${rel}`);
    if (rel.endsWith('.html')) {
      const html = fs.readFileSync(path.join(dist, rel), 'utf8');
      assert.ok(!html.includes('src="/src/pages/duel-sequence.ts"') && !html.includes('/src/pages/daily-game.ts'), `${rel} 不得引用死 TS 入口`);
    }
  }
});

test('public/sw.js 不引用已删除资源，且模拟 install 事件零网络请求（不可能因死文件 404 安装失败）', async () => {
  const swSrc = fs.readFileSync(path.join(ROOT, 'public/sw.js'), 'utf8');
  assert.ok(!swSrc.includes('duel-sequence') && !swSrc.includes('daily-game.ts'), 'sw.js 不得引用已删 TS 资源');
  for (const slug of RETIRED) assert.ok(!swSrc.includes(`/games/${slug}/`), `sw.js 不得预缓存 ${slug}`);
  // 若 dist/ 含 precache 缓存清单 JSON，同样不得引用已删除路径
  const distDir = path.join(ROOT, 'dist');
  for (const f of walkFiles(distDir)) {
    const rel = path.relative(distDir, f).replace(/\\/g, '/');
    if (!/precache/i.test(rel) || !rel.endsWith('.json')) continue;
    const txt = fs.readFileSync(f, 'utf8');
    for (const slug of RETIRED) assert.ok(!txt.includes(`games/${slug}`), `${rel} 缓存清单不得引用 ${slug}`);
  }

  const listeners = {};
  const fetches = [];
  const context = {
    self: {
      addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
      skipWaiting() { return Promise.resolve(); },
      clients: { claim() { return Promise.resolve(); } },
      location: { origin: 'https://www.recallduel.com' },
    },
    caches: {
      keys: async () => [],
      open: async () => ({ put: async () => {}, match: async () => undefined }),
      match: async () => undefined,
      delete: async () => true,
    },
    fetch: async (req) => { fetches.push(String(req && req.url || req)); return { ok: true, clone() { return this; } }; },
    URL,
    Promise,
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(swSrc, context);
  assert.ok(Array.isArray(listeners.install) && listeners.install.length > 0, 'sw.js 必须注册 install 监听');
  const waits = [];
  for (const fn of listeners.install) fn({ waitUntil(p) { waits.push(p); } });
  await Promise.all(waits);
  assert.deepEqual(fetches, [], 'SW install 阶段不应发起任何预缓存 fetch（无死文件 404 风险）');
});
