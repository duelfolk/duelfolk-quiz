/**
 * E2-02：训练舞台相位同步到根容器 data-phase（body 与 #battleStage），由 CSS 选择器驱动显隐。
 * 仅做 DOM 属性写入，纯状态机仍由 state.ts 的 battleReducer 维护。
 */
export type TrainPhase = 'idle' | 'loading' | 'question' | 'reveal' | 'result' | 'waiting';

export function setTrainPhase(phase: TrainPhase): void {
  const body = document.body;
  if (body && body.getAttribute('data-phase') !== phase) body.setAttribute('data-phase', phase);
  const stage = document.getElementById('battleStage');
  if (stage && stage.getAttribute('data-phase') !== phase) stage.setAttribute('data-phase', phase);
}
