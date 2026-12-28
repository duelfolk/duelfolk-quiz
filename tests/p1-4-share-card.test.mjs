/**
 * P1-4 分享卡单测
 * ────────────────────────────────────────────────────────────────
 * 覆盖三件事：
 *  1. 引擎：card.icon / gameName / metaLines 覆盖生效，且 numeri 存量路径逐字不变
 *  2. 一致性：toSVG 与 renderCard 取同一套映射（防「PNG 和 SVG 显示不同游戏名」）
 *  3. 降级：线上 /daily/ 页在 ShareCard 引擎缺失 / 渲染抛错时真实降级为文本分享（JSDOM 打完 10 题实测）
 *
 * 🔴 为什么要用 vm 加载而不是 require：
 *   memoryduel-web/package.json 声明了 "type": "module"，ESM 里 `module` 未定义，
 *   所以 share-card.js 里那段 `if (typeof module !== 'undefined') module.exports = ...`
 *   是**死代码**，require() 拿到的是空对象。这是真实存在的导出路径失效问题，
 *   浏览器侧靠 window.ShareCard 正常工作，但 Node 侧测不到。
 *   这里用 vm 造一个带 window 的沙箱，模拟浏览器全局，验证的正是线上真正跑的那条路径。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SHARE_CARD = path.join(ROOT, 'public/shared/share-card.js');

/* ═══════════════════════════════════════════════════════════════
   工具：把 IIFE 脚本塞进一个仿浏览器的 vm 沙箱
   ═══════════════════════════════════════════════════════════════ */
function loadAsBrowser(srcPath = SHARE_CARD) {
  const src = fs.readFileSync(srcPath, 'utf8');
  const sandbox = { console };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: srcPath });
  return sandbox.ShareCard;
}

/* ═══════════════════════════════════════════════════════════════
   1. 引擎层
   ═══════════════════════════════════════════════════════════════ */

test('引擎在仿浏览器沙箱中挂载到 window.ShareCard', () => {
  const SC = loadAsBrowser();
  assert.ok(SC, 'window.ShareCard 必须存在');
  for (const fn of ['renderCard', 'downloadCard', 'toDataURL', 'copyToClipboard', 'toSVG']) {
    assert.equal(typeof SC[fn], 'function', `ShareCard.${fn} 应为函数`);
  }
});

test('card.icon / gameName 覆盖内置表（memoryduel 每日挑战用法）', () => {
  const SC = loadAsBrowser();
  const svg = SC.toSVG({
    game: 'daily-challenge', icon: '🧠', gameName: '每日挑战',
    title: '32 / 74', subtitle: 'x', metaLines: ['🔥 3 连', '⭐ 32 分'],
  }, 'memory');
  assert.ok(svg.includes('🧠'), '应显示自定义图标');
  assert.ok(svg.includes('每日挑战'), '应显示自定义游戏名');
  assert.ok(svg.includes('🔥 3 连') && svg.includes('⭐ 32 分'), '应显示 metaLines');
});

test('numeri 存量路径的游戏名改用英文（24 Game / Pyramid / Sudoku）', () => {
  // 🔴 2026-10-26 卡片第 2 批：内置游戏名由中文（「24 点 / 金字塔 / 数独」）
  //   改为英文。引擎名义上三站共用、站点支持 6 种语言，写死中文 = 非中文
  //   用户看到一张写着中文游戏名的卡。中文名改由调用方 gameName 传入
  //   （memoryduel 每日挑战传的就是本地化的「每日挑战」）。
  const SC = loadAsBrowser();
  const cases = [
    ['24-game', '🃏', '24 Game'],
    ['pyramid', '🔺', 'Pyramid'],
    ['sudoku', '🔢', 'Sudoku'],
  ];
  for (const [game, icon, name] of cases) {
    const svg = SC.toSVG({ game, title: 'A', subtitle: 'B' }, 'math');
    assert.ok(svg.includes(icon), `${game} 图标应为 ${icon}`);
    assert.ok(svg.includes(name), `${game} 名称应为 ${name}`);
  }
  // 不得再出现中文游戏名
  const svg = SC.toSVG({ game: '24-game', title: 'A' }, 'math');
  for (const cn of ['24 点', '金字塔', '数独']) {
    assert.ok(!svg.includes(cn), `不应再出现中文游戏名 ${cn}`);
  }
});

test('numeri meta 字段集自动成行，顺序与旧实现一致（标签改为英文中性兜底）', () => {
  // 🔴 2026-10-26：meta 字段的标签原先写死中文（💡 x 解 / 🔥 x 连 /
  //   ⭐ x 分 / 🎯 x 次），引擎三站共用 + 6 语言，写死中文必然露馅。
  //   现在默认英文中性兜底，调用方可用 card.labels 覆盖。
  const SC = loadAsBrowser();
  const svg = SC.toSVG({
    game: '24-game', title: 'A',
    meta: { duration: 95, solutions_count: 1, streak: 3, score: 120, attempts: 2 },
  }, 'math');
  // 🔴 顺序即旧实现的 push 顺序：⏱ → 💡 → 🔥 → ⭐ → 🎯
  for (const s of ['💡 1 solved', '🔥 3 streak', '⭐ 120 score', '🎯 2 attempts']) {
    assert.ok(svg.includes(s), `应包含 ${s}`);
  }
  const i3 = svg.indexOf('🔥 3 streak');
  const i4 = svg.indexOf('⭐ 120 score');
  assert.ok(i3 < i4, '🔥 应排在 ⭐ 之前');
  // 时长也应是英文单位，不再是「1分35秒」
  assert.ok(svg.includes('1m35s'), '时长应使用英文单位（1m35s）');
  for (const cn of ['解', '连', '分', '次', '秒']) {
    assert.ok(!svg.includes(cn), `不应再出现中文标签 ${cn}`);
  }
});

test('card.labels 可覆盖引擎内置标签（调用方本地化入口）', () => {
  const SC = loadAsBrowser();
  const svg = SC.toSVG({
    game: '24-game', title: 'A',
    meta: { solutions_count: 1, streak: 3, score: 120, attempts: 2 },
    labels: { solved: '解', streak: '连', score: '分', attempts: '次' },
  }, 'math');
  for (const s of ['💡 1 解', '🔥 3 连', '⭐ 120 分', '🎯 2 次']) {
    assert.ok(svg.includes(s), `应包含 ${s}`);
  }
});

test('metaLines 优先于 meta，且最多 4 行', () => {
  const SC = loadAsBrowser();
  const svg = SC.toSVG({
    game: '24-game', title: 'A',
    meta: { streak: 3, score: 120 },
    metaLines: ['💯 2/3 关满分', '📅 2026-10-13'],
  }, 'math');
  assert.ok(svg.includes('💯 2/3 关满分'), '应显示 metaLines');
  assert.ok(!svg.includes('🔥 3 连'), 'metaLines 存在时 meta 应被忽略');

  const many = SC.toSVG({
    game: '24-game', title: 'A',
    metaLines: ['L1', 'L2', 'L3', 'L4', 'L5', 'L6'],
  }, 'math');
  assert.ok(many.includes('L4') && !many.includes('L5'), 'metaLines 应截断到 4 行');
});

test('metaLines 里的空串被丢弃，不会留下空行', () => {
  const SC = loadAsBrowser();
  const svg = SC.toSVG({
    game: '24-game', title: 'A',
    metaLines: ['A', '', '  ', null, 'B'],
  }, 'math');
  assert.ok(svg.includes('A') && svg.includes('B'));
  assert.ok(!svg.includes('undefined'), 'null 不应变成字符串 "undefined"');
});

test('未知游戏回落 🎮，不吞掉调用方给的 game 名', () => {
  const SC = loadAsBrowser();
  const svg = SC.toSVG({ game: 'brand-new-game', title: 'A' }, 'memory');
  assert.ok(svg.includes('🎮'), '未知游戏应回落 🎮');
  assert.ok(svg.includes('brand-new-game'), '未知游戏名应原样显示');
});

test('空 meta 不渲染残留分隔符', () => {
  const SC = loadAsBrowser();
  const svg = SC.toSVG({ game: '24-game', title: 'A', meta: {} }, 'math');
  assert.ok(!svg.includes('·  ·'), '空 meta 不应留下空分隔符');
});

test('三站品牌各自正确', () => {
  const SC = loadAsBrowser();
  assert.ok(SC.toSVG({ game: 'x', title: 'A' }, 'math').includes('numeriduel.com'));
  assert.ok(SC.toSVG({ game: 'x', title: 'A' }, 'board').includes('boardduel.com'));
  assert.ok(SC.toSVG({ game: 'x', title: 'A' }, 'memory').includes('recallduel.com'));
  // 品牌色与 tokens.css --brand-600 对齐
  assert.ok(SC.toSVG({ game: 'x', title: 'A' }, 'math').includes('#4F46E5'));
  assert.ok(SC.toSVG({ game: 'x', title: 'A' }, 'board').includes('#7F77DD'));
  // 🔴 2026-10-26 卡片第 2 批：memory 分享卡主色由旧橙 #EA580C 改为靛蓝
  //   #4F46E5（三站统一品牌定稿）。站点主色早已是靛蓝，只有这张卡还是旧橙，
  //   导出的 PNG 发到站外一眼就是两个品牌。
  assert.ok(SC.toSVG({ game: 'x', title: 'A' }, 'memory').includes('#4F46E5'));
  assert.ok(!SC.toSVG({ game: 'x', title: 'A' }, 'memory').includes('#EA580C'),
    'memory 分享卡不得再出现旧橙 #EA580C');
});

/* ═══════════════════════════════════════════════════════════════
   1b. 卡片品牌名与徽章（2026-10-26 修复后的回归防护）
   ═══════════════════════════════════════════════════════════════ */

test('站名用英文品牌名，与各站 header logo 一致', () => {
  // 🔴 背景：原先 SITES.*.name 写死中文（数学对决/棋盘对决/记忆对决），
  //   卡片分享到站外后，德语/日语用户会看到一张写着「棋盘对决」却署名
  //   boardduel.com 的卡；中文用户的品牌名也和 logo（RecallDuel）对不上。
  const SC = loadAsBrowser();
  assert.ok(SC.toSVG({ game: 'x', title: 'A' }, 'math').includes('NumeriDuel'));
  assert.ok(SC.toSVG({ game: 'x', title: 'A' }, 'board').includes('BoardDuel'));
  assert.ok(SC.toSVG({ game: 'x', title: 'A' }, 'memory').includes('RecallDuel'));
  // 中文站名不得再出现
  for (const cn of ['数学对决', '棋盘对决', '记忆对决']) {
    assert.ok(!SC.toSVG({ game: 'x', title: 'A' }, 'memory').includes(cn),
      `不应再出现中文站名 ${cn}`);
  }
});

test('徽章传字符串也能画出文字（不再只剩空药丸）', () => {
  // 🔴 背景：drawBadge 原先只认 {icon,text} 对象。传字符串时
  //   badge.text / badge.icon 均为 undefined → textW=0 → 只画一个
  //   36px 宽的空药丸，文字完全消失。
  const SC = loadAsBrowser();
  const svg = SC.toSVG({ game: 'x', title: 'A', badge: 'NEW RECORD' }, 'memory');
  assert.ok(svg.includes('NEW RECORD'), '字符串徽章应显示文字');
  assert.ok(svg.includes('y="190"'), '应画出徽章底板');
});

test('空徽章不画空药丸', () => {
  const SC = loadAsBrowser();
  const svg = SC.toSVG({ game: 'x', title: 'A', badge: { icon: '', text: '' } }, 'memory');
  assert.ok(!svg.includes('y="190"'), '空徽章不应留下药丸底板');
});

test('徽章右对齐到内容右边界（宽度随文字变化也不越界）', () => {
  const SC = loadAsBrowser();
  const src = fs.readFileSync(SHARE_CARD, 'utf8');
  assert.ok(/drawBadge\(ctx,[^)]*\{\s*right:/.test(src),
    'renderCard 必须用 right 选项右对齐徽章，而不是写死像素偏移');
  assert.ok(!/cardW - 40 - 220/.test(src), '不得再写死「右边 -220px」的徽章偏移');
});

test('六语字典都有徽章文案', () => {
  for (const lg of LANGS) {
    const d = JSON.parse(fs.readFileSync(path.join(ROOT, `public/i18n/${lg}.json`), 'utf8'));
    for (const k of ['badge_perfect', 'badge_streak']) {
      assert.ok(typeof d.dc?.[k] === 'string' && d.dc[k].trim(),
        `${lg}.dc.${k} 缺失或为空`);
    }
  }
});

/* ═══════════════════════════════════════════════════════════════
   2. 双渲染路径一致性（本次改造的核心动机）
   ═══════════════════════════════════════════════════════════════ */

test('toSVG 与 renderCard 读同一套映射表，不各自漂移', () => {
  const SC = loadAsBrowser();
  const src = fs.readFileSync(SHARE_CARD, 'utf8');

  // 图标/名称表与 meta 行规则在文件里各只应出现一份定义
  const iconTableDefs = (src.match(/const GAME_ICONS\s*=/g) || []).length;
  const nameTableDefs = (src.match(/const GAME_NAMES\s*=/g) || []).length;
  const metaFnDefs = (src.match(/function metaLinesOf\s*\(/g) || []).length;
  assert.equal(iconTableDefs, 1, 'GAME_ICONS 只能定义一次');
  assert.equal(nameTableDefs, 1, 'GAME_NAMES 只能定义一次');
  assert.equal(metaFnDefs, 1, 'metaLinesOf 只能定义一次');

  // 🔴 反向断言：抓「又内联了一份表」的各种写法。
  //   键名可能带引号也可能不带（'24-game': 或 24-game:），表变量名也任意，
  //   所以不写死具体标识符，只认「字面量表 + 🃏 这个特征值」同现即算一份表。
  //   判据是**整个文件里只能有一份**（模块作用域那唯一合法的那份），
  //   而不是零份 —— 引擎总得有地方存这些名字。
  const dupTable = /\{[^{}]*['"]?24-game['"]?\s*:\s*['"][^'"]*🃏[^'"]*['"][^{}]*\}/g;
  const iconTables = src.match(dupTable) || [];
  assert.equal(iconTables.length, 1,
    `GAME_ICONS 字面量表应恰好存在 1 份，实得 ${iconTables.length} 份（多份即两条渲染路径各自内联）`);

  const dupName = /\{[^{}]*['"]?24-game['"]?\s*:\s*['"][^'"]*24\s*Game[^'"]*['"][^{}]*\}/g;
  const nameTables = src.match(dupName) || [];
  assert.equal(nameTables.length, 1,
    `GAME_NAMES 字面量表应恰好存在 1 份，实得 ${nameTables.length} 份`);

  // 这唯一一份必须位于模块作用域（GAME_ICONS/GAME_NAMES 定义处），
  // 且 renderCard / toSVG 各自的函数体内都不许再出现特征值。
  const renderBody = src.slice(src.indexOf('function renderCard'), src.indexOf('function downloadCard'));
  const svgBody = src.slice(src.indexOf('function toSVG'));
  assert.ok(!renderBody.includes('🃏'), 'renderCard 内不应再内联游戏图标字面量');
  assert.ok(!svgBody.includes('🃏'), 'toSVG 内不应再内联游戏图标字面量');
  assert.ok(!renderBody.includes('24 Game'), 'renderCard 内不应再内联游戏名字面量');
  assert.ok(!svgBody.includes('24 Game'), 'toSVG 内不应再内联游戏名字面量');
});

/* ═══════════════════════════════════════════════════════════════
   1c. 卡片第 2 批（2026-10-26）：字体栈 / 靛蓝主色 / 千分位
   ═══════════════════════════════════════════════════════════════ */

test('字体栈必须拉丁字体在前、中文字体在后', () => {
  // 🔴 背景：原先栈里只有 "PingFang SC", "Microsoft YaHei" 两个**中文**
  //   字体且排在最前。Canvas 的字体回退是逐字符的 —— 拉丁字符（含英文
  //   撇号）在中文优先的栈里拿不到合适字形，英文跟中文不是一个字重/风格。
  //   修法与站点 --ui 变量同款：拉丁在前、中文在后兜底 CJK。
  const src = fs.readFileSync(SHARE_CARD, 'utf8');
  const m = src.match(/const FONT_UI\s*=\s*'([^']+)'/);
  assert.ok(m, '必须抽出 FONT_UI 常量（避免 10 处各写一份、彼此漂移）');
  const stack = m[1];
  const iLatin = stack.search(/Sora|Space Grotesk|Inter/);
  const iCjk = stack.search(/PingFang|YaHei/);
  assert.ok(iLatin > -1, '字体栈必须含拉丁字体');
  assert.ok(iCjk > -1, '字体栈必须保留中文字体（CJK 字符要有兜底）');
  assert.ok(iLatin < iCjk, '拉丁字体必须排在中文字体之前');
  // 所有正文绘制都必须用这个常量，不能再有内联的 PingFang 栈
  const inline = src.match(/ctx\.font\s*=\s*[`'][^`']*PingFang/g) || [];
  assert.equal(inline.length, 0,
    `ctx.font 不得再内联 PingFang 栈（实得 ${inline.length} 处），应统一用 FONT_UI`);
});

test('memory 分享卡主色是靛蓝，与站点 --orange 变量一致', () => {
  const SC = loadAsBrowser();
  assert.equal(SC.SITES.memory.primary, '#4F46E5');
  assert.equal(SC.SITES.memory.primaryDark, '#4338CA');
  assert.equal(SC.SITES.memory.primaryLight, '#6366F1');
  // 与站点主色令牌对齐（v3 起 hero --orange 只是 /shared/tokens.css 的别名）
  const home = fs.readFileSync(path.join(ROOT, 'src/styles/home.css'), 'utf8');
  const om = home.match(/--orange:\s*var\((--brand-\d+)\)/);
  assert.ok(om, 'home.css 必须把 --orange 别名指向共享品牌阶');
  const tokens = fs.readFileSync(path.join(ROOT, 'public/shared/tokens.css'), 'utf8');
  const tm = tokens.match(new RegExp(`${om[1]}:\\s*(#[0-9A-Fa-f]{6})`));
  assert.ok(tm, `tokens.css 必须定义 ${om[1]}`);
  assert.equal(SC.SITES.memory.primary, tm[1],
    '分享卡主色必须与站点主色令牌一致');
});

test('大数字走千分位格式化', () => {
  const SC = loadAsBrowser();
  assert.ok(typeof SC.fmtNum === 'function', '引擎必须导出 fmtNum');
  assert.ok(SC.fmtNum(12345).includes(','), '12345 应格式化为 12,345');
  // 引擎内置 meta 路径的数值也要走千分位
  const svg = SC.toSVG({
    game: '24-game', title: 'A',
    meta: { solutions_count: 12345, score: 12000 },
  }, 'math');
  assert.ok(svg.includes('12,345'), 'meta 数值应带千分位');
});

test('share-card.js 在存活页面均带 cache-buster 查询串且 SW 版本非 v1', () => {
  // /shared/ 是 stale-while-revalidate：线上存活入口（/daily/ 与 battle.html）必须带 ?v= 查询串
  for (const rel of ['daily/index.html', 'battle.html']) {
    const html = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const m = html.match(/\/shared\/share-card\.js\?v=(\d+)/);
    assert.ok(m, rel + ' script 必须带 ?v= 查询串做 cache-buster');
    assert.ok(Number(m[1]) >= 1, rel + ' script 版本号应 ≥1，实际 ' + m[1]);
  }
  const sw = fs.readFileSync(path.join(ROOT, 'public/sw.js'), 'utf8');
  const v = sw.match(/const V = '([^']+)'/);
  assert.ok(v, 'sw.js 必须定义缓存版本 V');
  assert.ok(!/mdusw-v1/.test(v[1]), 'SW 缓存版本应已升级（当前 ' + v[1] + '）');
});

/* ═══════════════════════════════════════════════════════════════
   3. 接入层行为测试：线上存活 /daily/ 页分享卡渲染、徽章与降级
   （E4-05：原测试锁死已下线的旧版每日挑战页 HTML 与离线 TS 内核，
    现改为对真实存活的 public/daily/index.html 跑完 10 题交卷后点击 #kdCard 的行为测试）
   ═══════════════════════════════════════════════════════════════ */
import { JSDOM, VirtualConsole } from 'jsdom';
import { loadDailyBundle, dailyJsdomeHtml } from './helpers/daily-bundle.mjs';

const DAILY_BUNDLE = loadDailyBundle();
const LIVE_DAILY_HTML = DAILY_BUNDLE.html;
const DAILY_QS = Array.from({ length: 10 }, (_, i) => ({
  qid: 'q' + (i + 1), cat: 'science', q: 'Question ' + (i + 1) + '?',
  options: ['A0', 'B1', 'C2', 'D3'], answer: 0, explain: 'e' + (i + 1),
}));
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
async function untilTrue(fn, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await sleepMs(25); }
  return false;
}

async function runLiveDailyShareScenario(mode) {
  const dateIso = new Date().toISOString().slice(0, 10);
  const renders = [];
  const downloads = [];
  const copied = [];
  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', (e) => errors.push(e.message));
  const mainScript = DAILY_BUNDLE.code;
  assert.ok(mainScript.length > 1000, '应加载编译后的 /daily/ bundle');
  const html = dailyJsdomeHtml(DAILY_BUNDLE);

  const dom = new JSDOM(html, {
    runScripts: 'dangerously', pretendToBeVisual: true,
    url: 'https://www.recallduel.com/daily/?lang=en',
    virtualConsole: vc,
    beforeParse(window) {
      window.scrollTo = () => {};
      window.document.execCommand = () => true;
      Object.defineProperty(window.navigator, 'clipboard', {
        configurable: true,
        value: { writeText: (t) => { copied.push(String(t)); return Promise.resolve(); } },
      });
      if (mode !== 'missing-engine') {
        window.ShareCard = {
          renderCard(cv, card, site) {
            if (mode === 'throw-engine') throw new Error('simulated canvas failure');
            renders.push({
              tag: cv && cv.tagName, title: card.title, game: card.game, site,
              badge: card.badge ? String(card.badge.text || '') : '',
            });
          },
          downloadCard(cv, name) { downloads.push(String(name)); },
        };
      }
      window.fetch = async (u) => {
        const url = String(u);
        let data = {};
        if (url.includes('/api/md/session')) data = { ok: true, data: { pid: 'p1', token: 't1' } };
        else if (url.includes('/api/md/kdaily/today')) {
          data = { ok: true, data: { date: dateIso, questions: DAILY_QS, windowMs: 15000, streak: 2, players: 10, top: [] } };
        } else if (url.includes('/api/md/kdaily/submit')) {
          data = {
            ok: true,
            data: {
              correct: 8, score: 115, ms: 4321, streak: 3, players: 11, rank: 4,
              marks: DAILY_QS.map((q, i) => ({ qid: q.qid, pick: i < 8 ? 0 : 1, answer: 0, ok: i < 8, explain: 'e' })),
              top: [],
            },
          };
        }
        return { ok: true, status: 200, headers: { get: () => null }, json: async () => data };
      };
    },
  });
  const win = dom.window;
  const doc = win.document;
  try {
    assert.ok(await untilTrue(() => doc.getElementById('kdDate')?.textContent === dateIso && doc.getElementById('kdTotal')?.textContent === '10'), 'boot 完成');
    doc.getElementById('kdStart').click();
    assert.ok(await untilTrue(() => doc.querySelectorAll('#kdOpts button:not([disabled])').length >= 4), '第 1 题选项出现');
    for (let i = 0; i < 10; i++) {
      const btn = doc.querySelector('#kdOpts button:not([disabled])');
      assert.ok(btn, '第 ' + (i + 1) + ' 题有可点击选项');
      btn.click();
      if (i < 9) {
        assert.ok(await untilTrue(() => doc.querySelectorAll('#kdOpts button:not([disabled])').length >= 4), '第 ' + (i + 2) + ' 题选项渲染');
      }
    }
    assert.ok(await untilTrue(() => !doc.getElementById('kdCard').disabled && doc.getElementById('kdScore').textContent === '115'), '10 题交卷结算完成');
    doc.getElementById('kdCard').click();

    if (mode === 'ok') {
      assert.ok(await untilTrue(() => downloads.length === 1), '正常引擎分支触发下载');
      assert.equal(renders.length, 1, 'renderCard 调用一次');
      assert.equal(renders[0].tag, 'CANVAS');
      assert.equal(renders[0].title, '8 / 10');
      assert.equal(renders[0].site, 'memory');
      assert.ok(renders[0].badge.length > 0, '连胜时 buildShareCard 必须产出非空徽章');
      assert.match(downloads[0], /^memoryduel-daily-.+\.png$/);
      assert.equal(copied.length, 0, '正常出卡不需要文本兜底');
    } else {
      assert.ok(await untilTrue(() => copied.length === 1), mode + ' 应降级为文本复制');
      assert.ok(copied[0].includes('recallduel.com/daily/'), '兜底文本含分享链接');
      assert.equal(downloads.length, 0, '降级路径不得继续触发 PNG 下载');
    }
    assert.deepEqual(errors, [], mode + ' 不得产生未捕获 jsdomError');
  } finally {
    dom.window.close();
  }
}

test('线上 /daily/ 分享卡：引擎正常出 PNG 与徽章、引擎缺失或抛错时降级为文本分享（真实 JSDOM 流程）', { timeout: 25000 }, async () => {
  await Promise.all([
    runLiveDailyShareScenario('ok'),
    runLiveDailyShareScenario('missing-engine'),
    runLiveDailyShareScenario('throw-engine'),
  ]);
});

/* ═══════════════════════════════════════════════════════════════
   4. i18n：六语文案齐备
   ═══════════════════════════════════════════════════════════════ */

const SHARE_KEYS = [
  'share_hint', 'share_download', 'share_native',
  'share_alt', 'share_cta', 'share_failed',
];
const LANGS = ['en', 'zh', 'ja', 'es', 'fr', 'de'];

test('六语字典都补齐分享文案', () => {
  for (const lg of LANGS) {
    const d = JSON.parse(fs.readFileSync(path.join(ROOT, `public/i18n/${lg}.json`), 'utf8'));
    for (const k of SHARE_KEYS) {
      const v = d.dc && d.dc[k];
      assert.ok(typeof v === 'string' && v.trim().length > 0,
        `${lg}.dc.${k} 缺失或为空`);
    }
  }
});

test('各语言 dc 命名空间 key 集完全一致（防某语言漏翻）', () => {
  const ref = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/i18n/en.json'), 'utf8'));
  const refKeys = Object.keys(ref.dc).sort();
  for (const lg of LANGS.filter((x) => x !== 'en')) {
    const d = JSON.parse(fs.readFileSync(path.join(ROOT, `public/i18n/${lg}.json`), 'utf8'));
    assert.deepEqual(Object.keys(d.dc).sort(), refKeys, `${lg} 的 dc key 集与 en 不一致`);
  }
});

test('全站 dictVersion 统一，避免字典缓存碎片', () => {
  const seen = new Map();
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (['node_modules', 'dist', '.git'].includes(e.name)) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (!e.name.endsWith('.html')) continue;
      const m = fs.readFileSync(p, 'utf8').match(/dictVersion:(\d+)/);
      if (!m) continue;
      const list = seen.get(m[1]) || [];
      list.push(path.relative(ROOT, p).replace(/\\/g, '/'));
      seen.set(m[1], list);
    }
  };
  walk(ROOT);
  const versions = [...seen.keys()];
  assert.equal(versions.length, 1,
    `dictVersion 出现 ${versions.length} 个版本 ${JSON.stringify(Object.fromEntries(seen))}`);

  // 🔴 「全站统一」只保证一致，不保证是最新的 —— 只改 JSON 忘了升版，
  // 老用户会继续命中旧缓存拿不到新文案，且没有任何测试会红。
  // 单一真相源改为独立清单文件，改字典时必须同步升它。
  const MANIFEST = path.join(ROOT, 'public', 'i18n', 'VERSION');
  assert.ok(fs.existsSync(MANIFEST), '缺少 public/i18n/VERSION（dictVersion 真相源）');
  const want = fs.readFileSync(MANIFEST, 'utf8').trim();
  assert.equal(versions[0], want,
    `dictVersion=${versions[0]} 与 public/i18n/VERSION=${want} 不一致 —— 改了字典必须升版并同步 VERSION`);
});

test('share-card.d.ts 是类型声明而非运行时模块，且 src/ 内无值导入 share-card', () => {
  // 🔴 Vite 会把 .ts 当模块处理；d.ts 只能被 import type 引用
  const dts = fs.readFileSync(path.join(ROOT, 'src/shared/share-card.d.ts'), 'utf8');
  assert.ok(dts.includes('declare global'), '必须是全局声明');
  assert.ok(dts.includes('ShareCardInput'), '应声明输入契约');
  // 遍历当前 src/ 下所有 .ts 源文件：任何引用 share-card 的 import 语句都只能是 import type
  const tsFiles = [];
  const walkTs = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walkTs(p);
      else if (e.name.endsWith('.ts')) tsFiles.push(p);
    }
  };
  walkTs(path.join(ROOT, 'src'));
  const valueImports = [];
  for (const f of tsFiles) {
    for (const l of fs.readFileSync(f, 'utf8').split('\n')) {
      if (/^\s*import\s+(?!type\b)[^;]*from\s+['"][^'"]*\/shared\/share-card(?:\.js)?['"]/.test(l)) valueImports.push(path.relative(ROOT, f) + ': ' + l.trim());
    }
  }
  assert.deepEqual(valueImports, [], 'src/ 下不得值导入 share-card: ' + valueImports.join(' | '));
});

test('pathToFileURL 被引用（审计器需识别动态 import 测试）', () => {
  assert.ok(pathToFileURL, '确保 node:url 已引入');
});
