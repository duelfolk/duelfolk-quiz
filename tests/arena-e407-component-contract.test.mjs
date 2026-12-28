import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { delegate, setPhase } from '../src/arena/component-core.ts';
import { mountArenaSheet } from '../src/arena/arena-sheet.ts';
import { checkArenaComponentContract } from '../scripts/check-arena-component-contract.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

// Minimal DOM-shaped mock supporting createElement tree, bubbling click, closest([data-action]) and write counters.
class MockElement {
  constructor(tag, doc) {
    this.tagName = String(tag).toUpperCase();
    this.ownerDocument = doc;
    this.parentElement = null;
    this.children = [];
    this._attrs = new Map();
    this._text = '';
    this._listeners = new Map();
    this.attrWrites = 0;
    this.styleWrites = 0;
    this.style = new Proxy({}, {
      set: (t, k, v) => { this.styleWrites += 1; t[k] = v; return true; },
    });
  }
  setAttribute(k, v) { this.attrWrites += 1; this._attrs.set(String(k), String(v)); }
  getAttribute(k) { return this._attrs.has(k) ? this._attrs.get(k) : null; }
  hasAttribute(k) { return this._attrs.has(k); }
  removeAttribute(k) { this._attrs.delete(k); }
  appendChild(c) {
    if (c.parentElement) c.parentElement.children = c.parentElement.children.filter((x) => x !== c);
    c.parentElement = this;
    this.children.push(c);
    return c;
  }
  replaceChildren(...nodes) {
    for (const c of this.children) c.parentElement = null;
    this.children = [];
    for (const n of nodes) this.appendChild(n);
  }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  set textContent(v) { this._text = String(v); for (const c of this.children) c.parentElement = null; this.children = []; }
  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, new Set());
    this._listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) { this._listeners.get(type)?.delete(fn); }
  listenerCount(type) { return this._listeners.get(type)?.size || 0; }
  matches(sel) {
    if (sel === '[data-action]') return this.hasAttribute('data-action');
    const attrEq = sel.match(/^\[([a-z-]+)="([^"]+)"\]$/i);
    if (attrEq) return this.getAttribute(attrEq[1]) === attrEq[2];
    if (sel.startsWith('.')) return (this.getAttribute('class') || '').split(/\s+/).includes(sel.slice(1));
    const m = sel.match(/^([a-z]+)?(?:\.([a-zA-Z0-9_-]+))?$/i);
    if (m) return (!m[1] || this.tagName === m[1].toUpperCase()) && (!m[2] || (this.getAttribute('class') || '').split(/\s+/).includes(m[2]));
    return false;
  }
  closest(sel) {
    let n = this;
    while (n) { if (n.matches(sel)) return n; n = n.parentElement; }
    return null;
  }
  contains(node) {
    let n = node;
    while (n) { if (n === this) return true; n = n.parentElement; }
    return false;
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = (el) => { for (const c of el.children) { if (c.matches(sel)) out.push(c); walk(c); } };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}

class MockDocument {
  createElement(tag) { return new MockElement(tag, this); }
}

function fireClick(target, type = 'click') {
  const ev = { type, target };
  let node = target;
  while (node) {
    for (const fn of [...(node._listeners.get(type) || [])]) fn(ev);
    node = node.parentElement;
  }
}

function allDescendants(root) {
  const out = [];
  const walk = (el) => { for (const c of el.children) { out.push(c); walk(c); } };
  walk(root);
  return out;
}

test('E4-07 delegate matches nested child spans to innermost data-action and ignores outside/disabled targets', () => {
  const doc = new MockDocument();
  const root = doc.createElement('div');
  const outerBtn = doc.createElement('button');
  outerBtn.setAttribute('data-action', 'outer');
  const innerBtn = doc.createElement('button');
  innerBtn.setAttribute('data-action', 'inner');
  const span = doc.createElement('span');
  innerBtn.appendChild(span);
  outerBtn.appendChild(innerBtn);
  root.appendChild(outerBtn);
  const disabledBtn = doc.createElement('button');
  disabledBtn.setAttribute('data-action', 'blocked');
  disabledBtn.setAttribute('disabled', '');
  const ariaDisabledBtn = doc.createElement('button');
  ariaDisabledBtn.setAttribute('data-action', 'blocked');
  ariaDisabledBtn.setAttribute('aria-disabled', 'true');
  root.appendChild(disabledBtn);
  root.appendChild(ariaDisabledBtn);
  const plainSpan = doc.createElement('span');
  root.appendChild(plainSpan);
  const outside = doc.createElement('button');
  outside.setAttribute('data-action', 'inner');

  const calls = [];
  const binding = delegate(root, {
    inner: (el, ev, action) => calls.push({ tag: el.tagName, action, targetIsSpan: ev.target === span }),
    outer: () => calls.push({ tag: 'OUTER' }),
    blocked: () => calls.push({ tag: 'BLOCKED' }),
  });

  fireClick(span);
  assert.deepEqual(calls, [{ tag: 'BUTTON', action: 'inner', targetIsSpan: true }], 'deepest span resolves to inner button data-action');
  fireClick(disabledBtn);
  fireClick(ariaDisabledBtn);
  fireClick(plainSpan);
  fireClick(outside);
  assert.equal(calls.length, 1, 'disabled, aria-disabled, non-action and outside clicks are ignored');
  binding.dispose();
});

test('E4-07 repeated delegate init is idempotent (one native listener) and dispose is idempotent', () => {
  const doc = new MockDocument();
  const root = doc.createElement('div');
  const btn = doc.createElement('button');
  btn.setAttribute('data-action', 'ping');
  root.appendChild(btn);
  let count = 0;
  const map = { ping: () => { count += 1; } };
  const a = delegate(root, map);
  const b = delegate(root, map);
  assert.equal(root.listenerCount('click'), 1, 'repeated delegate calls never stack native listeners');
  fireClick(btn);
  assert.equal(count, 1, 'one physical click invokes action once');
  a.dispose();
  a.dispose();
  fireClick(btn);
  assert.equal(count, 2, 'remaining subscriber still active after double-dispose of sibling handle');
  b.dispose();
  b.dispose();
  assert.equal(root.listenerCount('click'), 0, 'last dispose removes native listener');
  fireClick(btn);
  assert.equal(count, 2);
  const c = delegate(root, map);
  fireClick(btn);
  assert.equal(count, 3, 're-subscribe after full cleanup works');
  c.dispose();
});

test('E4-07 setPhase writes data-phase only on change (idempotent, no redundant DOM writes)', () => {
  const doc = new MockDocument();
  const el = doc.createElement('div');
  assert.equal(setPhase(el, 'loading'), true);
  assert.equal(el.getAttribute('data-phase'), 'loading');
  const writesAfterFirst = el.attrWrites;
  assert.equal(setPhase(el, 'loading'), false, 'same phase is a no-op');
  assert.equal(el.attrWrites, writesAfterFirst, 'no redundant attribute write');
  assert.equal(setPhase(el, 'reveal'), true);
  assert.equal(el.getAttribute('data-phase'), 'reveal');
  assert.equal(el.attrWrites, writesAfterFirst + 1);
});

test('E4-07 mountArenaSheet drives data-sheet/data-phase/aria-* via delegated clicks with zero style.display writes and idempotent repeats', () => {
  const doc = new MockDocument();
  const root = doc.createElement('div');
  const events = [];
  const sheet = mountArenaSheet(root, { doc, onChange: (s, action) => events.push({ s, action }) });

  assert.equal(root.getAttribute('data-sheet'), 'closed');
  assert.equal(root.getAttribute('data-phase'), 'loading');
  assert.equal(root.listenerCount('click'), 1, 'exactly one delegated click listener on root');
  const panel = root.querySelector('.arena-sheet-panel');
  const trigger = root.querySelector('.arena-sheet-trigger');
  assert.equal(panel.getAttribute('aria-hidden'), 'true');

  // Click nested span inside trigger (not button node itself)
  const triggerSpan = trigger.children[0];
  fireClick(triggerSpan);
  assert.equal(root.getAttribute('data-sheet'), 'open');
  assert.equal(trigger.getAttribute('aria-expanded'), 'true');
  assert.equal(panel.getAttribute('aria-hidden'), 'false');

  const revealBtn = root.querySelector('[data-action="phase-reveal"]');
  fireClick(revealBtn.children[0]);
  fireClick(revealBtn.children[0]);
  assert.equal(root.getAttribute('data-phase'), 'reveal');
  const revealEvents = events.filter((e) => e.action === 'phase-reveal').length;
  assert.equal(revealEvents, 1, 'repeated identical phase click emits only one change event');

  const closeBtn = root.querySelector('[data-action="close-sheet"]');
  fireClick(closeBtn.children[0]);
  fireClick(closeBtn.children[0]);
  assert.equal(root.getAttribute('data-sheet'), 'closed');
  assert.equal(events.filter((e) => e.action === 'close-sheet').length, 1, 'repeated close click is idempotent');

  const soundBtn = root.querySelector('[data-action="toggle-sound"]');
  fireClick(soundBtn.children[0]);
  assert.equal(soundBtn.getAttribute('aria-pressed'), 'false');
  sheet.setPhase('question');
  assert.equal(sheet.getState().soundOn, false, 'sound state survives phase re-render');

  for (const el of [root, ...allDescendants(root)]) assert.equal(el.styleWrites, 0, 'zero inline style writes for state');
  assert.equal(root.listenerCount('click'), 1, 'no per-render child listener accumulation');

  sheet.destroy();
  assert.equal(root.listenerCount('click'), 0, 'destroy removes delegated listener');
});

test('E4-07 src/arena directory passes scoped contract checker and CSS uses data-sheet / data-phase selectors', () => {
  const res = checkArenaComponentContract(ROOT);
  assert.deepEqual(res.violations, [], 'contract violations: ' + JSON.stringify(res.violations));
  assert.equal(res.ok, true);
  assert.ok(res.filesScanned >= 3);
  const css = fs.readFileSync(path.join(ROOT, 'src/arena/arena-sheet.css'), 'utf8');
  assert.ok(css.includes('[data-sheet="closed"]') && css.includes('[data-sheet="open"]') && css.includes('[data-phase='));
});

test('E4-07 contract checker rejects onclick= strings, .onclick= assignments and .style.display writes (non-vacuous)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'e407-contract-'));
  try {
    fs.mkdirSync(path.join(tmp, 'src', 'arena'), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'src/arena/component-core.ts'), path.join(tmp, 'src/arena/component-core.ts'));
    fs.copyFileSync(path.join(ROOT, 'src/arena/arena-sheet.css'), path.join(tmp, 'src/arena/arena-sheet.css'));
    const badCode = [
      'const a = "onclick=";',
      'const tpl = `<button ' + 'onclick' + '="x()">x</button>`;',
      'btn.on' + 'click = handler;',
      'node.style.display = "none";',
      'node.style.setProperty("display", "block");',
    ].join('\n');
    fs.writeFileSync(path.join(tmp, 'src/arena/bad-fixture.ts'), badCode);
    const res = checkArenaComponentContract(tmp);
    assert.equal(res.ok, false);
    const rules = new Set(res.violations.map((v) => v.rule));
    assert.ok(rules.has('no-onclick-assignment-or-string'));
    assert.ok(rules.has('no-style-display-state'));
    assert.ok(rules.has('no-style-display-bracket-or-setProperty'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('E4-07 test registered in behavior layer only and CI/package scripts expose contract gate', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.ok((pkg.scripts['test:behavior'] || '').includes('tests/arena-e407-component-contract.test.mjs'));
  assert.ok(!(pkg.scripts['test:static'] || '').includes('tests/arena-e407-component-contract.test.mjs'));
  assert.equal(pkg.scripts['check:arena-component-contract'], 'node scripts/check-arena-component-contract.mjs');
  const wf = fs.readFileSync(path.join(ROOT, '.github/workflows/build-gate.yml'), 'utf8');
  assert.ok(wf.includes('node scripts/check-arena-component-contract.mjs'));
  const doc = fs.readFileSync(path.join(ROOT, 'CONTRIBUTING.md'), 'utf8');
  assert.ok(doc.includes('E4-07') && doc.includes('data-action') && doc.includes('data-sheet'));
});
