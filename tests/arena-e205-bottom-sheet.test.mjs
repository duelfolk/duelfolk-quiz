import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { shouldStartSheetDrag, resolveSheetSwipe, SHEET_CLOSE_DISTANCE_PX } from '../src/train/ui/bottom-sheet.ts';

const read = (p) => fs.readFileSync(p, 'utf8');

test('E2-05 纯函数手势裁决：内容未滚动且下拉超 8px 启动拖拽，超 120px 关闭否则回弹', () => {
  assert.equal(SHEET_CLOSE_DISTANCE_PX, 120);
  assert.equal(shouldStartSheetDrag(20, 2, 0), true);
  assert.equal(shouldStartSheetDrag(5, 0, 0), false);
  assert.equal(shouldStartSheetDrag(-20, 0, 0), false, '向上滑不触发下拉关闭');
  assert.equal(shouldStartSheetDrag(40, 30, 0), false, '横向滑动不抢');
  assert.equal(shouldStartSheetDrag(40, 2, 30), false, '面板内容滚动中不响应下拉');
  assert.equal(resolveSheetSwipe(121, 0), 'close');
  assert.equal(resolveSheetSwipe(120, 0), 'snap');
  assert.equal(resolveSheetSwipe(80, 0), 'snap');
  assert.equal(resolveSheetSwipe(200, 10), 'snap', '内容已滚动不回退关闭');
});

test('E2-05 Bottom Sheet 结构契约：portal body、inert、焦点圈定、品牌紫开关、52px+ 行与无全屏 blur', () => {
  const menuTs = read('src/train/arena-more-menu.ts');
  const sheetTs = read('src/train/ui/bottom-sheet.ts');
  const css = read('public/css/arena-train.css');

  assert.ok(!menuTs.includes('data-i18n'), '手写 TS 文案不走静态 data-i18n 防覆盖');
  assert.ok(menuTs.includes('createBottomSheet') && sheetTs.includes('document.body.appendChild(panel)'), 'portal 到 body');
  assert.ok(sheetTs.includes("setAttribute('inert', '')") && sheetTs.includes("removeAttribute('inert')"), 'inert 设置与精确还原');
  assert.ok(sheetTs.includes('stopImmediatePropagation'), 'Esc 优先关闭并阻断退出守卫');
  assert.ok(menuTs.includes('requestArenaLeave'), '退出对局走既有守卫');
  assert.ok(menuTs.includes("role', 'switch'"), '开关 role=switch');

  assert.ok(css.includes('.arena-more-item.arena-sheet-row'), 'Sheet 行样式存在');
  assert.ok(css.includes('min-height: 56px !important;'), '行高 ≥52px（56px）');
  assert.ok(css.includes('background-color: var(--arena-interactive, #4F46E5) !important;'), '开关打开态交互家族色 var(--arena-interactive)');
  const bdIdx = css.indexOf('.md-sheet-backdrop {');
  const bdCss = css.slice(bdIdx, css.indexOf('}', bdIdx));
  assert.ok(bdCss.includes('position: fixed') && bdCss.includes('inset: 0') && bdCss.includes('rgba(5, 8, 22, 0.62)'), '全屏半透明遮罩');
  assert.ok(!bdCss.includes('backdrop-filter'), '遮罩不叠全屏 blur');
});

test('E2-05 arena.ts 导出 requestArenaLeave 且 package.json 挂载本测试', () => {
  assert.ok(read('src/train/arena.ts').includes('export function requestArenaLeave()'));
  const pkg = JSON.parse(read('package.json'));
  assert.ok(((pkg.scripts['test:static'] || '') + ' ' + (pkg.scripts['test:behavior'] || '')).includes('tests/arena-e205-bottom-sheet.test.mjs'));
  const pubTrain = read('public/train.html');
  assert.ok(pubTrain.includes('dictVersion:95,'), 'dictVersion 保持95');
});
