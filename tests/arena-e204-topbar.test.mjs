import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const LANGS = ['zh', 'en', 'ja', 'es', 'fr', 'de'];

test('E2-04 静态契约：kbdHelpBtn 默认隐藏、桌面精确指针 ≥1024 显示、44px 热区不重叠', () => {
  const css = read('public/css/arena-train.css');
  assert.ok(css.includes('E2-04：顶栏减法与 44px 热区'), '缺 E2-04 CSS 段');
  assert.ok(css.includes('(min-width: 1024px) and (hover: hover) and (pointer: fine)'), '桌面精确指针 media query 缺失');
  assert.ok(css.includes('body.md-arena-on .battle-top #kbdHelpBtn.kbd-help-btn'), 'kbdHelpBtn 显式选择器缺失');
  assert.ok(css.includes('body.md-arena-on .arena-more-btn::after { inset: 0 !important; }'), 'more 伪元素热区外扩未收口');
  assert.ok(css.includes('E3-01：顶栏单行固定轨道'), '保留 E3-01 注释契约');

  const th = read('public/train.html');
  const m = th.match(/<button[^>]*id="kbdHelpBtn"[^>]*>([\s\S]*?)<\/button>/);
  assert.ok(m, 'kbdHelpBtn 存在');
  assert.ok(!m[1].includes('⌨') && m[1].includes('<svg'), 'kbdHelpBtn 已改内联 SVG，无异体字');
  assert.ok(th.includes('dictVersion:95,'), 'dictVersion 保持95');
});

test('E2-04 短标题词条：ai.ts 走短 i18n 键、去多段点串联与 emoji，六语词条齐全非英文照抄', () => {
  const ai = read('src/train/ai.ts');
  assert.ok(ai.includes("T('train.pill_practice'") && ai.includes("T('home.value_ai', pillShortFallback('ai'))"), 'ai.ts 使用短标题键');
  assert.ok(!ai.includes("T('duel.ranked_title', 'AI Duel · Practice') + ' · '"), '不再拼接多段点与难度串');
  const texts = {};
  for (const l of LANGS) {
    const d = JSON.parse(read('public/i18n/' + l + '.json'));
    texts[l] = d.train.pill_practice;
    assert.equal(typeof d.train.pill_practice, 'string', l + ' pill_practice 为字符串');
    assert.ok(d.train.pill_practice.length <= 8, l + ' pill_practice 短于 8 字符');
    assert.ok(typeof d.home.value_ai === 'string' && Array.from(d.home.value_ai).length <= 9, l + ' value_ai 短词条');
  }
  assert.equal(texts.zh, '练习局');
  for (const l of ['zh', 'ja', 'es', 'fr', 'de']) assert.notEqual(texts[l], texts.en, l + ' 非英文照抄');
});

test('E2-04 package.json test 链已包含本测试', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.ok(((pkg.scripts['test:static'] || '') + ' ' + (pkg.scripts['test:behavior'] || '')).includes('tests/arena-e204-topbar.test.mjs'));
});
