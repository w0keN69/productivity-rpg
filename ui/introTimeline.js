// Pure timing helpers for the start-up intro (ui/intro.js). No DOM here, so
// these are unit-tested in tests/intro.test.js.
//
// The intro was designed as an 8 second showcase (Tiaan's brief). The app plays
// a 3.2 second cut of the same choreography: INTRO_MAP squeezes the full
// timeline into app time, skipping the empty opening.

/** Length of the in-app intro in seconds (the overlay then fades out). */
export const INTRO_SECONDS = 3.2;

/** [appTime, showcaseTime] pairs. Between pairs, time is mapped linearly. */
export const INTRO_MAP = [
  [0, 0.45],    // logo pieces already flying in
  [1.0, 3.3],   // logo locks with a click
  [1.2, 3.8],   // track line ignites
  [2.05, 5.45], // Blaze has sprinted across, IN TRACK has streamed out of the trail
  [2.35, 6.0],  // light pulse starts round the ring
  [2.7, 7.2],   // pulse done
  [2.95, 7.6]   // everything still
];

export const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
export const lerp = (a, b, k) => a + (b - a) * k;

/** 0..1 progress of time t between times a and b. */
export const prog = (t, a, b) => clamp((t - a) / (b - a));

/** Map app time (seconds since the intro started) to showcase time. */
export function showcaseTime(t, map = INTRO_MAP) {
  if (t <= map[0][0]) return map[0][1];
  for (let i = 1; i < map.length; i++) {
    const [s0, f0] = map[i - 1];
    const [s1, f1] = map[i];
    if (t <= s1) return lerp(f0, f1, (t - s0) / (s1 - s0));
  }
  return map[map.length - 1][1];
}

/** CSS-style cubic-bezier easing: returns a function of x in 0..1. */
export function bezier(p1x, p1y, p2x, p2y) {
  return (x) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    // find the curve parameter s whose x matches, by bisection
    let lo = 0, hi = 1, s = x;
    for (let i = 0; i < 24; i++) {
      s = (lo + hi) / 2;
      const bx = 3 * (1 - s) ** 2 * s * p1x + 3 * (1 - s) * s * s * p2x + s ** 3;
      if (bx < x) lo = s; else hi = s;
    }
    return 3 * (1 - s) ** 2 * s * p1y + 3 * (1 - s) * s * s * p2y + s ** 3;
  };
}

/**
 * Whether to play the intro on this app open.
 * Skipped when the phone asks for reduced motion, when it already played in
 * this browser session (so reloads don't replay it), or when turned off with
 * localStorage 'inTrack.intro' = 'off'.
 */
export function shouldPlayIntro({reducedMotion = false, playedThisSession = false, setting = null} = {}) {
  return launchMode({reducedMotion, playedThisSession, setting}) === 'play';
}

/**
 * What the start-up screen shows on this app open:
 *   'play'  the animated intro, then it holds its last frame until the app is ready
 *   'still' only the intro's last frame (reduced motion), held until the app is ready
 *   'none'  the plain dark launch screen until the app is ready (intro turned
 *           off, or a reload in the same session)
 */
export function launchMode({reducedMotion = false, playedThisSession = false, setting = null} = {}) {
  if (setting === 'off' || playedThisSession) return 'none';
  if (reducedMotion) return 'still';
  return 'play';
}

/** Longest the intro waits on its last frame for the app before it gives up and shows what is underneath. */
export const HOLD_LIMIT_SECONDS = 20;

/**
 * Next step for the intro at app time t (seconds since it started).
 *   'play'   keep animating
 *   'hold'   animation is over (or skipped) but the app is not ready: stay on the last frame
 *   'finish' fade out and show the app
 */
export function introStep({t = 0, ready = false, skipped = false} = {}) {
  if (!skipped && t < INTRO_SECONDS) return 'play';
  return ready ? 'finish' : 'hold';
}

/**
 * Drawing quality for this device. Cheaper settings keep the intro smooth on
 * low-end and older phones: fewer canvas pixels and no blur filters.
 * deviceMemory (GB) and cores come from navigator; either can be unknown.
 */
export function introQuality({deviceMemory, cores, dpr = 1} = {}) {
  // deviceMemory is only reported by Chrome-based browsers. Where it is missing
  // (Safari, Firefox) only a 1-2 core device counts as low-end, since iPhones can
  // report few cores while being fast. Same rule as the script in index.html.
  const lowEnd = deviceMemory
    ? deviceMemory <= 3 || (cores != null && cores <= 4)
    : cores != null && cores <= 2;
  return {
    lite: lowEnd,
    dpr: Math.max(1, Math.min(dpr || 1, lowEnd ? 1.25 : 2)),
    blur: !lowEnd
  };
}

/** True when the frames measured so far are too slow (average over 28 ms, i.e. well under 40 fps). */
export function framesTooSlow(frameMs = []) {
  if (frameMs.length < 6) return false;
  const avg = frameMs.reduce((a, b) => a + b, 0) / frameMs.length;
  return avg > 28;
}
