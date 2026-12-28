/**
 * E1-01 / E3-01 单元与静态契约：
 * 1) awaitI18nLang：URL 显式 lang 立即返回；等待 i18n:ready 返回字典语言；超时按 navigator.language 映射兜底而非写死 en。
 * 2) src/train/ai.ts 不得再出现 qn[lang] || qn.en 非 en 静默回落；含 generation token 与后台补拉入口。
 * 3) train.html 初始骨架为同高占位且无英文 Loading… 文案；arena-train.css 预留 3 行题干轨道与固定提示槽高度。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

function mockDom({ search = '', pathname = '/train', navLang = 'en-US', ready = null, i18nLang = null }) {
  const listeners = {};
  const attrs = {};
  if (ready) attrs['data-i18n-ready'] = ready;
  const docEl = {
    lang: 'en',
    getAttribute: (k) => (k in attrs ? attrs[k] : null),
    setAttribute: (k, v) => { attrs[k] = String(v); },
  };
  globalThis.location = { search, pathname, href: 'https://www.recallduel.com' + pathname + search };
  globalThis.document = { documentElement: docEl, getElementById: () => null };
  globalThis.window = {
    location: globalThis.location,
    addEventListener: (t, fn) => { (listeners[t] = listeners[t] || []).push(fn); },
    removeEventListener: (t, fn) => { listeners[t] = (listeners[t] || []).filter((f) => f !== fn); },
    dispatchEvent: (e) => { (listeners[e.type] || []).slice().forEach((fn) => fn(e)); return true; },
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init && init.detail; } },
  };
  Object.defineProperty(globalThis, 'navigator', { value: { language: navLang }, configurable: true });
  if (i18nLang) globalThis.window.i18n = { getLang: () => i18nLang };
  return {
    win: globalThis.window, docEl, attrs,
    fireReady(l) {
      this.win.i18n = { getLang: () => l };
      attrs['data-i18n-ready'] = 'true';
      globalThis.window.dispatchEvent(new globalThis.window.CustomEvent('i18n:ready', { detail: { lang: l } }));
    },
  };
}

const modUrl = pathToFileURL(path.join(ROOT, 'src/train/i18n.ts')).href + '?v=e101';

test('E1-01 awaitI18nLang：显式 ?lang= 立即返回，不等待字典', async () => {
  mockDom({ search: '?lang=zh', navLang: 'en-US' });
  const m = await import(modUrl);
  const t0 = Date.now();
  const l = await m.awaitI18nLang(1500);
  assert.equal(l, 'zh');
  assert.ok(Date.now() - t0 < 50, '显式 lang 必须同步级返回');
});

test('E1-01 awaitI18nLang：i18n 未就绪时等待 i18n:ready 并返回字典语言（不抢跑 en）', async () => {
  const env = mockDom({ search: '', pathname: '/train', navLang: 'en-US' });
  const m = await import(modUrl + '&b');
  let settled = false;
  const p = m.awaitI18nLang(1000).then((l) => { settled = true; return l; });
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(settled, false, '字典未就绪前不得提前 resolve en');
  env.fireReady('zh');
  assert.equal(await p, 'zh');
});

test('E1-01 awaitI18nLang：超时兜底读 navigator.language 映射（zh-CN→zh、ja→ja）', async () => {
  mockDom({ search: '', pathname: '/train', navLang: 'zh-CN' });
  const m = await import(modUrl + '&c');
  assert.equal(await m.awaitI18nLang(60), 'zh');
  mockDom({ search: '', pathname: '/train', navLang: 'ja' });
  assert.equal(await m.awaitI18nLang(60), 'ja');
});

test('E1-01 / E3-01 源码静态契约：禁 qn.en 静默回落、骨架与轨道同构', () => {
  const ai = read('src/train/ai.ts');
  assert.ok(!ai.includes('q.qn[lang] || q.qn.en'), 'ai.ts 不得残留 qn[lang] || qn.en 静默英文回落');
  assert.ok(ai.includes('battleGen') && ai.includes('refillLangQueue'), '含代际令牌与补拉逻辑');
  const th = read('public/train.html');
  assert.ok(th.includes('class="sk-qline"') && !th.includes('>Loading…</span></div>'), '题干初始骨架为非英文占位条');
  assert.ok((th.match(/class="battle-opt sk-opt"/g) || []).length === 4, '选项区初始恰好 4 个同高骨架按钮');
  const css = read('public/css/arena-train.css');
  assert.ok(css.includes('calc(3 * 1.32em)') && css.includes('height: 48px !important'), '题干 3 行轨道与固定提示槽高度');
});
