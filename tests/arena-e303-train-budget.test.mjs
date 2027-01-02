import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { JSDOM } from 'jsdom';

const ROOT = path.resolve(import.meta.dirname, '..');
const HTML = fs.readFileSync(path.join(ROOT, 'public/train.html'), 'utf8');

function extractInline(marker) {
  const re = /<script>([\s\S]*?)<\/script>/g;
  let m;
  while ((m = re.exec(HTML))) {
    if (m[1].includes(marker)) return m[1];
  }
  throw new Error('inline script not found: ' + marker);
}

function runFontScript({ url, navLang = 'en-US', storedLang = null, siteLang = null, theme = null }) {
  const dom = new JSDOM('<!doctype html><html><head><meta name="theme-color" content="#F4F5F9"></head><body></body></html>', {
    url,
    runScripts: 'outside-only',
    beforeParse(window) {
      Object.defineProperty(window.navigator, 'language', { value: navLang, configurable: true });
      if (storedLang) window.localStorage.setItem('lang', storedLang);
      if (siteLang) window.localStorage.setItem('memoryduel_lang', siteLang);
      if (theme) window.localStorage.setItem('md-theme2', theme);
    },
  });
  dom.window.eval(extractInline('md-theme2'));
  return dom.window;
}

test('E3-03 train.html 脚本预算：parser 外链 ≤11（原 15，减少 ≥4）且 100% defer/module，内联数不变', () => {
  const tags = HTML.match(/<script\b[^>]*>/g) || [];
  const external = tags.filter((t) => /\bsrc=/.test(t));
  const inline = tags.filter((t) => !/\bsrc=/.test(t));
  assert.ok(external.length <= 11, '外链 parser 脚本 ≤11，实测 ' + external.length);
  assert.ok(15 - external.length >= 4, '较基线 15 减少 ≥4，实测减少 ' + (15 - external.length));
  assert.equal(inline.length, 4, '内联 <script> 数量保持 4 个不变');
  for (const t of external) {
    assert.ok(/\bdefer\b/.test(t) || /type="module"/.test(t), '外链脚本必须 defer 或 module: ' + t);
  }
  // 不再 parser 加载非首屏脚本
  assert.ok(!external.some((t) => t.includes('/js/sidebar.js')), '不加载旧侧栏 sidebar.js');
  assert.ok(!external.some((t) => t.includes('analytics.js')), 'analytics 移至 load 后');
  assert.ok(!external.some((t) => t.includes('toast.js')), 'toast 移至 load 后');
  assert.ok(!external.some((t) => t.includes('sso-bridge.js')), 'sso-bridge 移至 load 后');
  // 首屏必需脚本保留
  for (const must of ['/js/sw-register.js', '/i18n/i18n.js?v=84', '/assets/quiz-data.v9.js', '/js/coins-bar.js?v=20260924', '/shared/site-header.js?v=ds2-14', '/i18n/lang-switcher.js?v=40', '/shared/theme.js?v=1']) {
    assert.ok(HTML.includes(must), '保留必需脚本 ' + must);
  }
  assert.ok(HTML.includes('window.MD_QUIZ_LAZY = true;'), '保留懒加载开关');
});

test('E3-03 train.html 不再含静态拉丁字体 preload，主题与版本红线不变', () => {
  assert.ok(!/<link\b[^>]*rel="preload"[^>]*as="font"/.test(HTML), '无静态字体 preload link');
  assert.ok(HTML.includes('dictVersion:95,'), 'dictVersion:95 保持');
  assert.ok(/<meta name="theme-color" content="#F4F5F9">/.test(HTML), '静态 theme-color #F4F5F9 保持');
});

test('E3-03 拉丁字体 preload 语言分支：zh/ja 不注入，en/de 注入，localStorage/浏览器语言与 i18n 优先级一致', () => {
  const cases = [
    { name: 'URL ?lang=zh', url: 'https://www.recallduel.com/train.html?lang=zh', expect: 0 },
    { name: '/zh/ 前缀', url: 'https://www.recallduel.com/zh/train.html', expect: 0 },
    { name: '/ja/ 前缀', url: 'https://www.recallduel.com/ja/train.html', expect: 0 },
    { name: '浏览器 zh-CN 无参数', url: 'https://www.recallduel.com/train.html', navLang: 'zh-CN', expect: 0 },
    { name: 'localStorage lang=zh 优先于浏览器 en', url: 'https://www.recallduel.com/train.html', navLang: 'en-US', storedLang: 'zh', expect: 0 },
    { name: 'URL ?lang=zh 优先于 localStorage en', url: 'https://www.recallduel.com/train.html?lang=zh', navLang: 'en-US', siteLang: 'en', expect: 0 },
    { name: '英文环境保留 preload', url: 'https://www.recallduel.com/train.html?lang=en', expect: 2 },
    { name: '拉丁语 de 保留 preload', url: 'https://www.recallduel.com/de/train.html', expect: 2 },
    { name: '默认英文浏览器保留 preload', url: 'https://www.recallduel.com/train.html', navLang: 'en-US', expect: 2 },
  ];
  for (const c of cases) {
    const w = runFontScript(c);
    const links = [...w.document.querySelectorAll('link[rel="preload"][as="font"]')];
    assert.equal(links.length, c.expect, c.name + ' 期望 ' + c.expect + ' 个字体 preload');
    if (c.expect === 2) {
      assert.deepEqual(links.map((l) => l.getAttribute('href')), ['/fonts/sora-latin.woff2', '/fonts/space-grotesk-latin-700.woff2']);
      for (const l of links) assert.equal(l.getAttribute('crossorigin'), '');
    }
  }
  // 主题防 FOUC 逻辑仍在同一脚本内正常工作
  const darkWin = runFontScript({ url: 'https://www.recallduel.com/train.html?lang=zh', theme: 'dark' });
  assert.equal(darkWin.document.documentElement.getAttribute('data-theme'), 'dark');
});

test('E3-03 post-load 脚本加载器在 load 前不注入，load 后注入 analytics/toast/sso-bridge 共 3 个脚本', async () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'https://www.recallduel.com/train.html',
    runScripts: 'outside-only',
  });
  const w = dom.window;
  w.eval(extractInline('MD_QUIZ_LAZY'));
  assert.equal(w.MD_QUIZ_LAZY, true);
  const findDyn = () => [...w.document.querySelectorAll('script[src]')].map((s) => s.getAttribute('src')).filter((s) => /analytics\.js|toast\.js|sso-bridge\.js/.test(s));
  assert.equal(findDyn().length, 0, 'load 事件前不注入这 3 个脚本');
  w.dispatchEvent(new w.Event('load'));
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(findDyn(), ['/shared/analytics.js?v=ph0-2', '/js/toast.js?v=p3', '/shared/sso-bridge.js?v=1']);
  w.close();
});

test('E3-03 金币栏与主题资源文件存在且引用未被破坏', () => {
  assert.ok(fs.statSync(path.join(ROOT, 'public/js/coins-bar.js')).size > 500, 'coins-bar.js 存在');
  assert.ok(fs.statSync(path.join(ROOT, 'public/shared/theme.js')).size > 100, 'theme.js 存在');
  assert.ok(HTML.includes('<script src="/js/coins-bar.js?v=20260924" defer></script>'), 'coins-bar defer 标签完整');
});
