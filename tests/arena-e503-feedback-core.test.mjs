import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';

import {
  FEEDBACK_MASTER_GAIN,
  FEEDBACK_MAX_TONE_MS,
  FEEDBACK_WIN_TOTAL_LIMIT_MS,
  FEEDBACK_SPRING_DURATION_MS,
  FEEDBACK_SPRING_KEYFRAMES,
  FEEDBACK_SPRING_SCALE_STOPS,
  comboPitchHz,
  getToneNotes,
  getToneTotalMs,
  getVibrationPattern,
  computeFeedbackPlan,
  detectReducedMotionSignals,
  canVibrateNavigator,
  formatSystemAudioNote,
} from '../src/shared/arena-audio-core.ts';

const KINDS = ['place', 'success', 'combo', 'error', 'win', 'start'];

test('E5-03 主增益总线 ≤0.08，全部音色单音 ≤80ms 且包络峰值克制', () => {
  assert.ok(FEEDBACK_MASTER_GAIN <= 0.08 && FEEDBACK_MASTER_GAIN > 0);
  for (const k of KINDS) {
    const notes = getToneNotes(k, 3);
    assert.ok(notes.length >= 1, `${k} 至少一个声部`);
    for (const n of notes) {
      assert.ok(n.durSec * 1000 <= FEEDBACK_MAX_TONE_MS + 1e-9, `${k} 单音 ${n.durSec * 1000}ms 必须 ≤80ms`);
      assert.ok(n.attackSec > 0 && n.attackSec < n.durSec, `${k} 必须有柔和 attack 防爆音 click`);
      assert.ok(n.peak > 0.1 && n.peak <= 0.65, `${k} 单声部峰值 ${n.peak} 须 ≤0.65`);
      assert.ok(n.f0 >= 80 && n.f0 <= 2000 && n.f1 >= 80 && n.f1 <= 2000, `${k} 频率在安全可听区间`);
      assert.ok(['sine', 'triangle'].includes(n.type), `${k} 只用柔和 sine/triangle 波形，不用刺耳方波`);
    }
  }
});

test('E5-03 音色设计匹配卡片规格：木质 600→300Hz、大三度双音、五声连击、低频双脉冲、胜利和弦 <400ms', () => {
  const place = getToneNotes('place');
  assert.equal(place.length, 1);
  assert.equal(place[0].f0, 600);
  assert.equal(place[0].f1, 300);
  assert.ok(place[0].durSec * 1000 <= 30 + 1e-9, '落子木质音 30ms 内完成');

  const succ = getToneNotes('success');
  assert.equal(succ.length, 2, '上行大三度双音');
  assert.ok(succ[1].delaySec > 0, '第二音在后');
  assert.equal(Math.round(12 * Math.log2(succ[1].f0 / succ[0].f0)), 4, '两音相差 4 个半音 = 大三度');

  const c1 = comboPitchHz(1);
  const c2 = comboPitchHz(2);
  const c3 = comboPitchHz(3);
  assert.ok(c2 > c1 && c3 > c2, '连击音高随连击数递增');
  assert.ok(getToneNotes('combo', 2)[0].f0 < getToneNotes('combo', 5)[0].f0, '高连击更高音');
  assert.equal(comboPitchHz(0), comboPitchHz(1), 'combo 下限钳制');

  const err = getToneNotes('error');
  assert.equal(err.length, 2, '柔和双脉冲');
  assert.ok(err.every((n) => n.f0 < 250 && n.type === 'sine'), '低频非刺耳蜂鸣');

  const win = getToneNotes('win');
  assert.ok(win.length >= 3, '和弦琶音至少三音');
  assert.ok(getToneTotalMs('win') < FEEDBACK_WIN_TOTAL_LIMIT_MS, `胜利总长 ${getToneTotalMs('win')}ms 必须 <400ms`);
});

test('E5-03 触感节奏与视觉弹簧参数精确', () => {
  assert.equal(getVibrationPattern('place'), 8);
  assert.deepEqual(getVibrationPattern('success'), [10, 30, 10]);
  assert.deepEqual(getVibrationPattern('error'), [20, 40, 20]);
  assert.deepEqual(getVibrationPattern('combo'), [10, 30, 10]);

  assert.equal(FEEDBACK_SPRING_DURATION_MS, 120);
  assert.deepEqual(FEEDBACK_SPRING_SCALE_STOPS, [1, 0.97, 1.02, 1]);
  assert.ok(FEEDBACK_SPRING_KEYFRAMES.some((k) => k.transform.includes('0.97')));
  assert.ok(FEEDBACK_SPRING_KEYFRAMES.some((k) => k.transform.includes('1.02')));
});

test('E5-03 决策矩阵：静音/手势/后台控制声音，无 vibrate 走弹簧，reduced-motion 禁弹簧', () => {
  const baseEnv = {
    canVibrate: false, hapticsEnabled: true, soundEnabled: true,
    reducedMotion: false, hasUserGesture: true, pageHidden: false,
  };
  const ios = computeFeedbackPlan('place', baseEnv);
  assert.equal(ios.playSound, true);
  assert.equal(ios.vibrate, null, 'iOS 无 vibrate 不调用假震动');
  assert.equal(ios.spring, true, '无 vibrate 自动走视觉弹簧');

  const android = computeFeedbackPlan('error', { ...baseEnv, canVibrate: true });
  assert.deepEqual(android.vibrate, [20, 40, 20]);
  assert.equal(android.spring, false, '支持 vibrate 平台优先震动');

  const muted = computeFeedbackPlan('place', { ...baseEnv, soundEnabled: false });
  assert.equal(muted.playSound, false);
  assert.equal(muted.spring, true, '音效关闭不影响触感视觉补偿');

  const noGesture = computeFeedbackPlan('place', { ...baseEnv, hasUserGesture: false });
  assert.equal(noGesture.playSound, false, '首次手势前不发声');

  const hidden = computeFeedbackPlan('place', { ...baseEnv, pageHidden: true });
  assert.equal(hidden.playSound, false, '后台页面不发声');

  const reduced = computeFeedbackPlan('place', { ...baseEnv, reducedMotion: true });
  assert.equal(reduced.spring, false, 'reduced-motion 下无弹性缩放');
  assert.equal(reduced.vibrate, null, 'reduced-motion 下克制震动');

  assert.equal(detectReducedMotionSignals({ attrMotion: 'reduced' }), true);
  assert.equal(detectReducedMotionSignals({ lsMotion: 'reduced' }), true);
  assert.equal(detectReducedMotionSignals({ mediaReduce: true }), true);
  assert.equal(detectReducedMotionSignals({ attrMotion: 'full', lsMotion: 'full', mediaReduce: false }), false);

  assert.equal(canVibrateNavigator({ vibrate: () => true }), true);
  assert.equal(canVibrateNavigator({}), false);
  assert.equal(canVibrateNavigator(null), false);
});

test('E5-03 系统声音说明本地化且 sfx.ts 不再自建 AudioContext 或 wav 播放', () => {
  assert.equal(formatSystemAudioNote('zh-CN'), '声音跟随系统设置');
  assert.ok(formatSystemAudioNote('en').includes('system settings'));

  const sfxSrc = fs.readFileSync(new URL('../src/shared/sfx.ts', import.meta.url), 'utf8');
  assert.ok(!sfxSrc.includes('new AudioContext') && !sfxSrc.includes('new Audio('), 'sfx.ts 必须统一走共享反馈引擎');
  assert.ok(sfxSrc.includes('setFeedbackSoundEnabled'), 'sfx 开关同步到共享引擎');

  const coreSrc = fs.readFileSync(new URL('../src/shared/arena-audio-core.ts', import.meta.url), 'utf8');
  assert.ok(coreSrc.length > 1000 && crypto.createHash('sha256').update(coreSrc).digest('hex').length === 64);
});
