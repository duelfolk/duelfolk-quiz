import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runChromeCheck, REMOVED_KEYS, CELEBRATION_KEY, CHROME_KEYS } from '../scripts/check-i18n-chrome.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LANGS = ['zh', 'en', 'ja', 'es', 'fr', 'de'];

function getPath(obj, dotted) {
  let cur = obj;
  for (const part of dotted.split('.')) {
    if (!cur || typeof cur !== 'object' || !(part in cur)) return undefined;
    cur = cur[part];
  }
  return cur;
}

test('E1-04 check-i18n-chrome：chrome 键六语 0 emoji/异体图形/<span，庆祝词条保留', () => {
  const r = runChromeCheck(ROOT);
  assert.deepEqual(r.errors, []);
  assert.equal(r.ok, true);
  assert.ok(CHROME_KEYS.length >= 50);
});

test('E1-04 删除的他站/污染导航键六语不存在且业务代码 0 引用', () => {
  for (const l of LANGS) {
    const d = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/i18n', l + '.json'), 'utf8'));
    for (const k of REMOVED_KEYS) assert.equal(getPath(d, k), undefined, k + ' should be deleted in ' + l);
    assert.ok(typeof getPath(d, CELEBRATION_KEY) === 'string');
  }
});

test('E1-04 全站 active HTML 无 data-i18n 元素直接包裹 <svg>', () => {
  const bad = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir)) {
      if (['node_modules', 'dist', '.git', 'legacy', 'vendor', 'i18n'].includes(name)) continue;
      const p = path.join(dir, name);
      if (fs.statSync(p).isDirectory()) walk(p);
      else if (name.endsWith('.html')) {
        const s = fs.readFileSync(p, 'utf8');
        const re = /<(button|span|a|div|p|h[1-6]|label)\b([^>]*\bdata-i18n\s*=\s*"[^"]+"[^>]*)>([\s\S]*?)<\/\1>/g;
        let m;
        while ((m = re.exec(s))) {
          if (m[3].includes('<svg')) bad.push(path.relative(ROOT, p) + ' -> ' + m[0].slice(0, 120));
        }
      }
    }
  };
  walk(ROOT);
  assert.deepEqual(bad, []);
});

