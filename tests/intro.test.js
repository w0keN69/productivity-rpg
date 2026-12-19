// Start-up intro: pure timing rules in ui/introTimeline.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  INTRO_SECONDS, INTRO_MAP, showcaseTime, bezier, prog, shouldPlayIntro,
  launchMode, introStep, introQuality, framesTooSlow, HOLD_LIMIT_SECONDS
} from '../ui/introTimeline.js';

test('the in-app intro is short and its timeline only moves forward', () => {
  assert.ok(INTRO_SECONDS >= 2.5 && INTRO_SECONDS <= 3.5);
  for (let i = 1; i < INTRO_MAP.length; i++) {
    assert.ok(INTRO_MAP[i][0] > INTRO_MAP[i - 1][0], 'app times increase');
    assert.ok(INTRO_MAP[i][1] > INTRO_MAP[i - 1][1], 'showcase times increase');
  }
  assert.ok(INTRO_MAP[INTRO_MAP.length - 1][0] <= INTRO_SECONDS, 'animation ends before the fade');
});

test('showcaseTime maps app time onto the 8 second design', () => {
  assert.equal(showcaseTime(-1), 0.45);
  assert.equal(showcaseTime(0), 0.45);
  assert.equal(showcaseTime(1.0), 3.3);                         // logo locks at 1 s
  assert.ok(Math.abs(showcaseTime(0.5) - (0.45 + 3.3) / 2) < 1e-9); // linear in between
  assert.equal(showcaseTime(99), 7.6);                          // holds the final frame
  let last = -Infinity;
  for (let t = 0; t <= INTRO_SECONDS; t += 0.01) {
    const v = showcaseTime(t);
    assert.ok(v >= last); last = v;
  }
});

test('bezier easing starts at 0, ends at 1 and matches linear for a straight curve', () => {
  const ease = bezier(0.4, 0, 0.2, 1);
  assert.equal(ease(0), 0);
  assert.equal(ease(1), 1);
  assert.ok(ease(0.5) > 0.5);                                   // decelerating curve
  const linear = bezier(1 / 3, 1 / 3, 2 / 3, 2 / 3);
  for (const x of [0.1, 0.37, 0.8]) assert.ok(Math.abs(linear(x) - x) < 1e-4);
  assert.equal(prog(5, 4, 6), 0.5);
  assert.equal(prog(9, 4, 6), 1);
});

test('shouldPlayIntro respects reduce motion, once per session and the off switch', () => {
  assert.equal(shouldPlayIntro(), true);
  assert.equal(shouldPlayIntro({reducedMotion: true}), false);
  assert.equal(shouldPlayIntro({playedThisSession: true}), false);
  assert.equal(shouldPlayIntro({setting: 'off'}), false);
  assert.equal(shouldPlayIntro({setting: 'on'}), true);
});

test('launchMode: intro on a normal open, last frame only with reduce motion, plain screen when off or reloaded', () => {
  assert.equal(launchMode(), 'play');
  assert.equal(launchMode({reducedMotion: true}), 'still');
  assert.equal(launchMode({setting: 'off'}), 'none');
  assert.equal(launchMode({playedThisSession: true}), 'none');
  assert.equal(launchMode({setting: 'off', reducedMotion: true}), 'none');
});

test('introStep plays, then holds the last frame until the app is ready', () => {
  assert.equal(introStep({t: 1, ready: false}), 'play');
  assert.equal(introStep({t: 1, ready: true}), 'play');          // a ready app never cuts the intro short
  assert.equal(introStep({t: INTRO_SECONDS, ready: false}), 'hold');
  assert.equal(introStep({t: INTRO_SECONDS + 5, ready: false}), 'hold');
  assert.equal(introStep({t: INTRO_SECONDS, ready: true}), 'finish');
  // tap to skip: straight to the app when ready, otherwise the last frame
  assert.equal(introStep({t: 0.5, ready: true, skipped: true}), 'finish');
  assert.equal(introStep({t: 0.5, ready: false, skipped: true}), 'hold');
  assert.ok(HOLD_LIMIT_SECONDS >= 10, 'gives a slow phone plenty of time');
});

test('introQuality uses cheaper drawing on low-end phones', () => {
  const fast = introQuality({deviceMemory: 8, cores: 8, dpr: 3});
  assert.deepEqual(fast, {lite: false, dpr: 2, blur: true});
  const slow = introQuality({deviceMemory: 2, cores: 8, dpr: 2.75});
  assert.equal(slow.lite, true); assert.equal(slow.blur, false); assert.equal(slow.dpr, 1.25);
  assert.equal(introQuality({deviceMemory: 4, cores: 4, dpr: 2}).lite, true);
  assert.equal(introQuality({cores: 4, dpr: 2}).lite, false);   // Safari: few cores alone is not enough
  assert.equal(introQuality({cores: 2}).lite, true);
  assert.equal(introQuality({}).lite, false);                    // unknown (e.g. iPhone): full quality
  assert.equal(introQuality({dpr: 0.5}).dpr, 1);
});

test('framesTooSlow needs a few frames and an average over 28 ms', () => {
  assert.equal(framesTooSlow([50, 50]), false);
  assert.equal(framesTooSlow(Array(6).fill(16.7)), false);
  assert.equal(framesTooSlow(Array(10).fill(40)), true);
});
