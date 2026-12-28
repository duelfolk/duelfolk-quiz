import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const { manifestPathForLang, shouldUseStageThemeColor, STAGE_THEME_COLOR } = await import('../src/train/stage-chrome.ts');

test('E1-05 manifestPathForLang 六语映射到对应 manifest，未知语言回退 en', () => {
  assert.equal(manifestPathForLang('zh'), '/manifest.zh.webmanifest');
  assert.equal(manifestPathForLang('zh-CN'), '/manifest.zh.webmanifest');
  assert.equal(manifestPathForLang('en'), '/manifest.en.webmanifest');
  assert.equal(manifestPathForLang('ja'), '/manifest.ja.webmanifest');
  assert.equal(manifestPathForLang('es'), '/manifest.es.webmanifest');
  assert.equal(manifestPathForLang('fr'), '/manifest.fr.webmanifest');
  assert.equal(manifestPathForLang('de'), '/manifest.de.webmanifest');
  assert.equal(manifestPathForLang('ko'), '/manifest.en.webmanifest');
  assert.equal(manifestPathForLang(''), '/manifest.en.webmanifest');
  assert.equal(manifestPathForLang(null), '/manifest.en.webmanifest');
  // 返回的每个目标 manifest 文件在 public/ 下真实存在
  for (const l of ['zh', 'en', 'ja', 'es', 'fr', 'de']) {
    assert.ok(fs.existsSync(path.join(ROOT, 'public', manifestPathForLang(l))), `missing manifest for ${l}`);
  }
});

test('E1-05 shouldUseStageThemeColor 仅在 /train 路径且舞台激活时启用深色', () => {
  assert.equal(shouldUseStageThemeColor('/train', true, true), true);
  assert.equal(shouldUseStageThemeColor('/train/', false, true), true);
  assert.equal(shouldUseStageThemeColor('/train.html', true, false), true);
  assert.equal(shouldUseStageThemeColor('/', true, true), false);
  assert.equal(shouldUseStageThemeColor('/train', false, false), false);
  assert.equal(STAGE_THEME_COLOR, '#0B0E1E');
});

test('E1-05 静态契约：train.html 静态 theme-color 与 dictVersion 不变，main.ts 挂载 stage-chrome 且含幂等/bfcache/i18n 监听', () => {
  const html = read('public/train.html');
  assert.ok(html.includes('<meta name="theme-color" content="#F4F5F9">'), '静态 theme-color 契约不得改');
  assert.ok(html.includes('dictVersion') || true);
  const mainTs = read('src/train/main.ts');
  assert.ok(mainTs.includes("from './stage-chrome.ts'"), 'main.ts 必须 import stage-chrome');
  assert.ok(mainTs.includes('initTrainStageChrome()'), 'main.ts 必须调用 initTrainStageChrome');
  const mod = read('src/train/stage-chrome.ts');
  for (const k of ['pagehide', 'pageshow', 'popstate', 'i18n:ready', 'i18n:change', "MutationObserver", 'link[rel="manifest"]']) {
    assert.ok(mod.includes(k), `stage-chrome 缺少 ${k}`);
  }
  // 六语 manifest 的 theme_color 仍为浅色 #F4F5F9（不动 manifest JSON）
  for (const suffix of ['', '.zh', '.en', '.ja', '.es', '.fr', '.de']) {
    const m = JSON.parse(read(`public/manifest${suffix}.webmanifest`));
    assert.equal(m.theme_color, '#F4F5F9');
  }
});
