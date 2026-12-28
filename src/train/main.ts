/**
 * P1-1：train 引擎薄入口（组合根 composition root）。
 * 负责运行时参数规范化、段位上下文注入、全局事件委托与启动分发。
 */
import { mode, room, cat } from './config.ts';
import { tierRuntime } from './state.ts';
import { homeUrl } from './i18n.ts';
import { startAiBattle, flushPendingNextButton } from './ai.ts';
import { startOnlineRoom, getOnlineState, initOnlineResync } from './online.ts';
import { initTrainKeyboard, registerAdvanceFlusher } from './keyboard.ts';

registerAdvanceFlusher(flushPendingNextButton);
import { initArenaTrain } from './arena.ts';
import { initArenaMoreMenu } from './arena-more-menu.ts';
import { initPwaInstallNudge } from '../shared/pwa-install-nudge.ts';
import { initTrainStageChrome } from './stage-chrome.ts';

// 注入运行时上下文，避免 state.ts 反向依赖 config.ts / online.ts（纯状态机保持无 DOM 依赖）
tierRuntime.getMode = () => mode;
tierRuntime.getCat = () => cat;
tierRuntime.getOnlineCategory = () => getOnlineState().category || 'general';

// 教师端进房提示（classroom pill）
if (room) {
  const pill = document.getElementById('classroomPill');
  if (pill) {
    pill.hidden = false;
    pill.classList.add('is-room-pill');
    pill.textContent = '🏫 ' + ((window as any).t ? (window as any).t('md_teacher.classroom_pill', 'Classroom') : 'Classroom') + ' · ' + room;
  }
}

/* P0-4：CSP script-src-attr 'none' 禁内联事件属性。所有「回大厅」按钮统一走 #battleCard 事件委托
   （#battleCard 元素本身不销毁，仅 innerHTML 替换），不再输出内联 onclick。 */
(function bindBattleCardLobbyDelegate(): void {
  const bc = document.getElementById('battleCard');
  if (!bc) return;
  bc.addEventListener('click', (e: MouseEvent) => {
    const target = e.target as HTMLElement | null;
    const btn = target && target.closest ? target.closest('[data-go-lobby]') : null;
    if (btn && bc.contains(btn)) window.location.href = homeUrl();
  });
})();

initOnlineResync();
initTrainKeyboard();

/* T7 Arena 舞台与返回守卫增强：try/catch 隔离，异常绝不阻断 AI / ?room= 对局启动 */
try { initArenaTrain(); } catch (e) { console.warn('[arena] init skipped', e); }
try { initTrainStageChrome(); } catch (e) { console.warn('[arena] stage chrome skipped', e); }
try { initArenaMoreMenu(); } catch (e) { console.warn('[arena] more menu skipped', e); }
try { initPwaInstallNudge({ win: window, doc: document, variant: 'dark' }); } catch (e) { console.warn('[arena] install nudge skipped', e); }

function bootBattle(): void {
  if (mode === 'ai') startAiBattle(cat);
  else if (room) startOnlineRoom(room);
}

/* module script 默认 defer：DOMContentLoaded 时 defer i18n/quiz-data 已执行，getLang 可读到 ?lang */
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootBattle);
} else {
  bootBattle();
}
