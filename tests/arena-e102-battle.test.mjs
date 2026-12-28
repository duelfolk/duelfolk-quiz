import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveBattleEntry, isValidClassroomCode } from '../src/pages/battle-route.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('E1-02 battle-route：裸访问 / 仅语言参数 / 空 c 均判为缺房号空态', () => {
  assert.deepEqual(resolveBattleEntry(''), { mode: 'empty-missing' });
  assert.deepEqual(resolveBattleEntry('?lang=zh'), { mode: 'empty-missing' });
  assert.deepEqual(resolveBattleEntry('?c='), { mode: 'empty-missing' });
  assert.deepEqual(resolveBattleEntry('?room='), { mode: 'empty-missing' });
  assert.equal(resolveBattleEntry('?ref=challenge').mode, 'empty-missing');
});

test('E1-02 battle-route：?room= 旧参数或非法 c 给出错误空态，绝不进入加载死循环', () => {
  assert.deepEqual(resolveBattleEntry('?room=ZZZZZZ'), { mode: 'empty-room-param', roomParam: 'ZZZZZZ' });
  assert.deepEqual(resolveBattleEntry('?c=ab'), { mode: 'empty-room-param', roomParam: 'AB' });
  assert.deepEqual(resolveBattleEntry('?c=BAD!'), { mode: 'empty-room-param', roomParam: 'BAD!' });
});

test('E1-02 battle-route：有效 ?c= 课堂邀请（含大小写与 tid=1）保留课堂协议', () => {
  assert.deepEqual(resolveBattleEntry('?c=abc123&tid=1'), { mode: 'classroom', classroomCode: 'ABC123' });
  assert.deepEqual(resolveBattleEntry('?c=Xy9K2p'), { mode: 'classroom', classroomCode: 'XY9K2P' });
  assert.equal(isValidClassroomCode('a1b2c3d4'), true);
  assert.equal(isValidClassroomCode('a1b2c3d4e'), false);
  assert.equal(resolveBattleEntry('?room=ZZZZZZ&c=ABC123').mode, 'classroom');
});

test('E1-02 静态契约：battle.html 提供深色空态双 CTA、预置主题按钮且保留课堂脚本契约', () => {
  const html = read('battle.html');
  assert.ok(html.includes('id="bd-empty"'), '缺 #bd-empty 空态容器');
  assert.ok(html.includes('id="bd-empty-lobby"'), '缺主 CTA #bd-empty-lobby');
  assert.ok(html.includes('id="bd-empty-train"'), '缺次 CTA #bd-empty-train');
  assert.match(html, /id="bd-empty-lobby"[^>]*href="\/games\/knowledge-duel\/lobby\/"|href="\/games\/knowledge-duel\/lobby\/"[^>]*id="bd-empty-lobby"/);
  assert.match(html, /id="bd-empty-train"[^>]*href="\/train\?mode=ai"|href="\/train\?mode=ai"[^>]*id="bd-empty-train"/);
  const metaIdx = html.indexOf('<div class="bd-meta">');
  const themeIdx = html.indexOf('class="md-theme"');
  assert.ok(metaIdx > 0 && themeIdx > metaIdx && themeIdx < html.indexOf('</header>'), '主题按钮应预置在 .bd-meta 内，避免兜底插入 body 首节点');
  assert.ok(html.includes('dictVersion:95'), 'dictVersion 锁95');
  assert.ok(html.includes('/js/category-tiers.mjs'), '保留 category-tiers 引用');
});

test('E1-02 静态契约：链接收口、sitemap 去裸 battle、漏斗与段位锁不被破坏', () => {
  const chrome = read('public/js/chrome-mem.js');
  assert.ok(!chrome.includes('/battle.html'), 'chrome-mem.js 不得再链接 /battle.html');
  assert.ok(chrome.includes('href="/games/knowledge-duel/lobby/"'), 'mc-play 应指向知识对战大厅');

  const home = read('src/pages/home.ts');
  assert.ok(home.includes("location.replace('/battle' + location.search)"), 'home.ts 深链跳 /battle 保留 query');
  assert.ok(!home.includes("location.replace('/battle/' + location.search)"), '不再跳 /battle/ 带斜杠路径');

  const sm = read('public/sitemap.xml');
  for (const prefix of ['', '/de', '/es', '/fr', '/zh', '/ja']) {
    assert.ok(!sm.includes(`<loc>https://www.recallduel.com${prefix}/battle</loc>`), `sitemap 仍含裸 ${prefix}/battle`);
  }

  const ts = read('src/pages/battle.ts');
  assert.ok(ts.includes('resolveBattleEntry'), 'battle.ts 使用入口分流');
  assert.equal((ts.match(/flushTiers\(\)/g) || []).length, 2, 'flushTiers() 恰好 2 次');
  for (const k of ["'start_duel'", "'finish_duel'", "'share'"]) assert.ok(ts.includes(k), `battle.ts 缺漏斗事件 ${k}`);

  const css = read('public/css/arena-train.css');
  assert.ok(css.includes('E3-01：顶栏单行固定轨道'), 'arena-train.css 缺顶栏防回流规则');
});
