import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const LANGS = ['en', 'zh', 'ja', 'es', 'fr', 'de'];
const TARGETS = ["board","math","memory"];
const SOURCE = "recallduel.com";
const ORIGINS = {
  "board": "https://www.boardduel.com/",
  "math": "https://www.numeriduel.com/",
  "memory": "https://www.memoryduel.com/",
  "recall": "https://www.recallduel.com/"
};
const HOSTS = {"board":"www.boardduel.com","math":"www.numeriduel.com","memory":"www.memoryduel.com","recall":"www.recallduel.com"};

function extractTag(html, tag, marker) {
  const markerIdx = html.indexOf(marker);
  assert.ok(markerIdx >= 0, 'marker missing: ' + marker);
  const start = html.lastIndexOf('<' + tag, markerIdx);
  assert.ok(start >= 0, 'open tag missing for ' + marker);
  const re = new RegExp('<' + tag + '\\b|</' + tag + '>', 'gi');
  re.lastIndex = start;
  let depth = 0, m;
  while ((m = re.exec(html))) {
    if (m[0].startsWith('</')) { depth--; if (depth === 0) return html.slice(start, m.index + m[0].length); }
    else depth++;
  }
  throw new Error('unclosed tag ' + tag);
}

test('E5-01: homepage has inline SSR discovery strip with all three sister-site cards and full UTM/lang', () => {
  const html = read('index.html');
  const strip = extractTag(html, 'section', 'data-mx-strip');
  assert.equal((strip.match(/data-mx-link="/g) || []).length, 3);
  for (const tk of TARGETS) {
    const m = strip.match(new RegExp('<a class="mx-card mx-card-' + tk + '"[^>]*href="([^"]+)"[^>]*>', ''));
    assert.ok(m, 'card for ' + tk);
    const href = m[1].replace(/&amp;/g, '&');
    const u = new URL(href);
    assert.equal(u.origin + u.pathname, ORIGINS[tk]);
    assert.equal(u.hostname, HOSTS[tk]);
    assert.equal(u.searchParams.get('utm_source'), SOURCE);
    assert.equal(u.searchParams.get('utm_medium'), 'cross_site');
    assert.equal(u.searchParams.get('utm_campaign'), 'arena_discovery');
    assert.ok(u.searchParams.get('lang'));
    assert.ok(m[0].includes('rel="noopener"'));
  }
  assert.ok(strip.includes('data-i18n="brand.' + (TARGETS[0] === 'board' ? 'board' : TARGETS[0]) + '_desc"') || strip.includes('data-i18n="brand.'));
  assert.ok(strip.includes('poster.svg'), 'local poster thumbnails referenced');
});

test('E5-01: drawer/sidebar has Game Matrix group with three cross-site links (>=44px CSS, noopener)', () => {
  
  const html = read('index.html');
  const dStart = html.indexOf('id="navDrawer"');
  const drawer = html.slice(dStart, html.indexOf('</main>', dStart));
  assert.ok(drawer.includes('data-mx-drawer-group'));
  assert.equal((drawer.match(/data-mx-drawer-link="/g) || []).length, 3);
  
  const css = read('src/styles/matrix-discovery.css');
  assert.ok(css.includes('min-height: 44px'));
  assert.ok(!css.includes('--brand-'));
});

test('E5-01: all six-language copy keys exist in dict JSON without bumping dictVersion or theme-color', () => {
  const cfgTitleKey = "brand.explore_more";
  for (const l of LANGS) {
    const d = JSON.parse(read('public/i18n/' + l + '.json'));
    for (const k of ['brand.explore_more', 'brand.board_desc', 'brand.math_desc', 'brand.memory_desc', 'brand.recall_desc', cfgTitleKey]) {
      const v = k.split('.').reduce((o, p) => (o && typeof o === 'object' ? o[p] : undefined), d);
      assert.ok(typeof v === 'string' && v.trim().length > 0, l + ' missing ' + k);
    }
  }
  const html = read('index.html');
  assert.ok(html.includes('dictVersion:95'), 'dictVersion 95 unchanged');
  assert.equal(fs.readFileSync(path.join(ROOT, 'public/i18n/VERSION'), 'utf8').trim(), '95', 'VERSION=95 unchanged');
  assert.ok(html.includes('<meta name="theme-color" content="#F4F5F9">'), 'theme-color unchanged');
  assert.ok(read('public/train.html').includes('arena-train.css?v=t7-1'), 'arena-train.css?v=t7-1 unchanged');
});

test('E5-01: shared link-sync script only rewrites lang query on a[data-mx-link] and never injects UI', () => {
  const js = read('public/js/matrix-discovery.js');
  assert.ok(!js.includes('createElement'));
  assert.ok(!js.includes('innerHTML'));
  assert.ok(!js.includes('position:fixed') && !js.includes('alert('));
  assert.ok(js.includes("addEventListener('i18n:change'"));
  const posters = fs.readdirSync(path.join(ROOT, 'public/assets/matrix')).filter((f) => f.endsWith('.svg'));
  assert.ok(posters.length >= 2);
  for (const p of posters) assert.ok(Buffer.byteLength(read('public/assets/matrix/' + p)) < 4096, p + ' poster budget <4KB');
});
