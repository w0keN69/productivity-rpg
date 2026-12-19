// Sunset stadium scene drawn on a <canvas>, pixel-art style.
//
// The scene is drawn at a small fixed size (SCENE_W x SCENE_H) and the canvas
// is stretched with CSS `image-rendering: pixelated`, so pixels stay sharp.
//
// How it plugs into the app: screens render
//   <canvas data-runner-scene="today" data-look="club" data-stage="2" width="256" height="144">
// and app.js calls mountScenes() after every render. One requestAnimationFrame
// loop then draws every scene canvas on the page. Re-renders replace the canvas
// element, but each scene keeps its scroll position (kept by its name), so the
// runner never jumps. The loop stops by itself when no scene is on screen.
// Scenes scrolled out of view are not redrawn (IntersectionObserver), which
// saves battery and keeps scrolling smooth on slower phones.
//
// The race sheet's scene ("race") takes speed from ui/runner/race.js; other
// scenes show the runner jogging.

import {SPRITE, runnerSource} from './sprites.js';
import {currentRaceSample, raceTick} from './race.js';

export const SCENE_W = 256;
export const SCENE_H = 144;
const HORIZON = 70;
const TRACK_TOP = HORIZON + 14;
const RUNNER_X = 30;                                   // left edge of the sprite cell
const RUNNER_Y = TRACK_TOP + 36 - SPRITE.GROUND_Y;     // so the feet land in the lane
const PX_PER_METRE = 14;                               // scroll speed of the track
const IDLE_SPEED = 4.5;                                // m/s for the jogging preview

const scenes = new Map();   // scene name -> {scroll, frameClock, frame}
let layers = null;          // pre-drawn static pieces (built once)
let running = false;
let lastTime = 0;

const reduceMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** Call after every render: draws still scenes now and starts the loop if needed. */
export function mountScenes() {
  watchVisibility();
  // Draw every scene once, also those behind an open sheet, so none shows up empty.
  for (const canvas of document.querySelectorAll('canvas[data-runner-scene]')) {
    // Redraw once the sprite sheet arrives (matters for still / reduced-motion scenes).
    const stage = Number(canvas.dataset.stage) || 0;
    runnerSource(canvas.dataset.look, stage, {usePreview: canvas.dataset.preview === '1', onReady: () => drawCanvas(canvas, performance.now(), 0)});
    drawCanvas(canvas, performance.now(), 0);
  }
  // Only scenes that can be seen keep moving.
  startLoop();
}

function startLoop() {
  if (!running && sceneCanvases().length) {
    running = true;
    lastTime = performance.now();
    requestAnimationFrame(loop);
  }
}

// Which scene canvases are inside the screen. A canvas not reported yet counts as visible.
const onScreen = new WeakMap();
let observer = null;
function watchVisibility() {
  if (!('IntersectionObserver' in window)) return;   // older browsers: every scene animates
  if (!observer) {
    observer = new IntersectionObserver(entries => {
      for (const e of entries) onScreen.set(e.target, e.isIntersecting);
      startLoop();   // a scene scrolled back into view
    });
  }
  observer.disconnect();   // re-renders replace the canvases: watch the new ones only
  for (const c of document.querySelectorAll('canvas[data-runner-scene]')) observer.observe(c);
}

function sceneCanvases() {
  // Skip scenes hidden behind an open sheet (their part of the page is inert)
  // and scenes scrolled out of view. The race always runs: its clock lives in this loop.
  return Array.from(document.querySelectorAll('canvas[data-runner-scene]'))
    .filter(c => !c.closest('[inert]') && (c.dataset.runnerScene === 'race' || onScreen.get(c) !== false));
}

function loop(now) {
  const dt = Math.min(0.1, (now - lastTime) / 1000);   // cap so a background tab does not jump
  lastTime = now;
  raceTick(now);
  const canvases = sceneCanvases();
  if (!canvases.length) {
    running = false;
    return;
  }
  const still = reduceMotion();
  for (const canvas of canvases) drawCanvas(canvas, now, still ? 0 : dt);
  requestAnimationFrame(loop);
}

/** Advance one scene by dt seconds and draw it. */
function drawCanvas(canvas, now, dt) {
  const name = canvas.dataset.runnerScene;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  let st = scenes.get(name);
  if (!st) {
    st = {scroll: 0, frameClock: 0, frame: 1, tick: 0};
    scenes.set(name, st);
  }

  const race = name === 'race' ? currentRaceSample(now) : null;
  const speed = race ? race.v : IDLE_SPEED;
  st.scroll += speed * PX_PER_METRE * dt;
  st.tick += dt;
  // Run cycle: faster legs at higher speed; standing still shows one pose.
  if (speed > 0.2) {
    st.frameClock += dt * (4 + speed * 1.3);
    st.frame = Math.floor(st.frameClock) % SPRITE.FRAMES;
  } else {
    st.frame = 2;
  }

  drawScene(ctx, {
    scroll: st.scroll,
    tick: st.tick,
    frame: st.frame,
    look: canvas.dataset.look || 'rookie',
    usePreview: canvas.dataset.preview === '1',
    stage: Math.max(0, Math.min(SPRITE.STAGES - 1, Number(canvas.dataset.stage) || 0)),
    moving: speed > 0.2
  });
}

// ---------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------

const SKY = ['#3A0805', '#5A0C08', '#8B0F0A', '#B82410', '#E8380D', '#F26B1D', '#F58A1F', '#F5A623', '#FFC46B'];
const CROWD = ['#8B0F0A', '#F26B1D', '#2A0604', '#F5A623', '#B82410', '#3A0805', '#E6E0D6'];
const SUN = {x: 168, y: 58, r: 26};
const STAND_PERIOD = 280;   // crowd pattern repeats every 40 px, roof struts every 14: 280 fits both
const BOARD_PERIOD = 64;
const TEXTURE_W = 512;

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function px(g, x, y, col, w = 1, h = 1) {
  g.fillStyle = col;
  g.fillRect(x, y, w, h);
}

/** Small seeded random numbers, so the crowd and track grain look the same every time. */
function seeded(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

/** Build the parts that never change once: sky + sun, stands strip, ad boards strip, track grain. */
function buildLayers() {
  // Sky bands from deep red to gold with a dithered edge, then the striped sun.
  const sky = makeCanvas(SCENE_W, HORIZON);
  const g = sky.getContext('2d');
  const bh = HORIZON / SKY.length;
  SKY.forEach((col, i) => {
    const y0 = Math.floor(i * bh), y1 = Math.floor((i + 1) * bh);
    px(g, 0, y0, col, SCENE_W, y1 - y0 + 1);
    const next = SKY[i + 1];
    if (next) {
      for (let x = 0; x < SCENE_W; x += 2) px(g, x + (y1 % 2), y1 - 1, next);
      for (let x = 0; x < SCENE_W; x += 4) px(g, x + 1, y1 - 2, next);
    }
  });
  for (const [rr, col] of [[SUN.r + 10, '#F7B24A'], [SUN.r + 5, '#FFC46B']]) {
    for (let y = SUN.y - rr; y < SUN.y + rr; y++) {
      for (let x = SUN.x - rr; x < SUN.x + rr; x++) {
        if ((x - SUN.x) ** 2 + (y - SUN.y) ** 2 < rr * rr && (x + y) % 2 === 0) px(g, x, y, col);
      }
    }
  }
  disc(g, SUN.x, SUN.y, SUN.r, '#FFD98A');
  disc(g, SUN.x, SUN.y, SUN.r - 5, '#FFEDC2');
  for (let k = 0, y = SUN.y + 2; y < SUN.y + SUN.r; y += 5, k++) {
    // retro slats across the lower half of the sun
    for (let x = SUN.x - SUN.r; x <= SUN.x + SUN.r; x++) {
      for (let yy = y; yy <= y + 1 + Math.floor(k / 2); yy++) {
        if ((x - SUN.x) ** 2 + (yy - SUN.y) ** 2 <= SUN.r * SUN.r) px(g, x, yy, '#F58A1F');
      }
    }
  }

  // Stands: roof, struts and a speckled crowd, drawn wide enough to scroll.
  const standsW = SCENE_W + STAND_PERIOD;
  const stands = makeCanvas(standsW, HORIZON + 9);
  const s = stands.getContext('2d');
  s.fillStyle = '#2A0604';
  s.beginPath();
  s.moveTo(0, 50); s.lineTo(standsW, 44); s.lineTo(standsW, 52); s.lineTo(0, 54);
  s.fill();
  for (let x = 0; x < standsW; x += 14) px(s, x, 46, '#4A0A06', 2, 8);
  px(s, 0, 52, '#5A0C08', standsW, HORIZON + 9 - 52);
  for (let y = 55; y < HORIZON + 6; y += 3) {
    px(s, 0, y + 2, '#3A0805', standsW, 1);
    for (let x = 0; x < standsW; x += 2) {
      const xs = x % 40;
      const h = (xs * 131 + y * 17) % 97;
      if (h < 60) px(s, x, y, CROWD[(xs * 7 + y) % CROWD.length], 1, 2);
    }
  }

  // Advertising boards: our own app name only.
  const boardsW = SCENE_W + BOARD_PERIOD * 2;
  const boards = makeCanvas(boardsW, 8);
  const b = boards.getContext('2d');
  px(b, 0, 0, '#1A0806', boardsW, 8);
  b.font = 'bold 6px monospace';
  b.textBaseline = 'top';
  for (let i = 0; i * BOARD_PERIOD < boardsW; i++) {
    const bx = i * BOARD_PERIOD;
    px(b, bx + 2, 1, i % 2 ? '#E8380D' : '#8B0F0A', 58, 6);
    b.fillStyle = '#FFE9B0';
    b.fillText(i % 2 ? 'IN TRACK' : 'GO GO GO', bx + 8, 1);
  }

  // Rubber grain on the track.
  const grain = makeCanvas(TEXTURE_W, SCENE_H - TRACK_TOP);
  const t = grain.getContext('2d');
  const rnd = seeded(3);
  const tones = ['#9C2A0C', '#C43C14', '#A3300E'];
  for (let i = 0; i < 520; i++) {
    px(t, Math.floor(rnd() * TEXTURE_W), 1 + Math.floor(rnd() * (SCENE_H - TRACK_TOP - 1)), tones[i % 3]);
  }

  return {sky, stands, boards, grain};
}

function disc(g, cx, cy, r, col) {
  for (let y = -r; y <= r; y++) {
    const half = Math.floor(Math.sqrt(r * r - y * y));
    px(g, cx - half, cy + y, col, half * 2 + 1, 1);
  }
}

/** Draw one frame of the whole scene. */
function drawScene(g, {scroll, tick, frame, look, usePreview, stage, moving}) {
  if (!layers) layers = buildLayers();
  g.imageSmoothingEnabled = false;

  // Sky, sun and slow clouds.
  g.drawImage(layers.sky, 0, 0);
  [[18, 50], [24, 30], [34, 70], [41, 40]].forEach(([y, len], i) => {
    const x = ((i * 83 - scroll / 6) % (SCENE_W + 80) + (SCENE_W + 80)) % (SCENE_W + 80) - 60;
    px(g, Math.round(x), y, i % 2 ? '#FF9A4A' : '#C93A14', len, 1);
    px(g, Math.round(x) + 6, y + 1, '#E8380D', len - 14, 1);
  });

  // Stands and floodlights (parallax: they move at about a third of the track speed).
  const off = Math.floor(scroll * 0.35);
  g.drawImage(layers.stands, -(off % STAND_PERIOD), 0);
  for (const lx of [40, 214]) {
    let x = lx - (off % SCENE_W);
    if (x < -10) x += SCENE_W;
    px(g, x, 10, '#1E0503', 2, 44);
    px(g, x - 6, 6, '#1E0503', 14, 7);
    for (let gx = x - 5; gx < x + 7; gx += 2) { px(g, gx, 7, '#FFF2D0'); px(g, gx, 10, '#FFF2D0'); }
  }

  // Ad boards and the track, at full speed.
  const s = Math.floor(scroll);
  g.drawImage(layers.boards, -(s % BOARD_PERIOD) - BOARD_PERIOD, HORIZON + 6);
  px(g, 0, TRACK_TOP, '#B8320F', SCENE_W, SCENE_H - TRACK_TOP);
  const gx = -(s % TEXTURE_W);
  g.drawImage(layers.grain, gx, TRACK_TOP);
  g.drawImage(layers.grain, gx + TEXTURE_W, TRACK_TOP);
  for (const y of [TRACK_TOP, TRACK_TOP + 12, TRACK_TOP + 27, TRACK_TOP + 46]) px(g, 0, y, '#F5D7B8', SCENE_W, 1);
  g.font = 'bold 8px monospace';
  g.textBaseline = 'top';
  for (let i = -1; i < 5; i++) {
    const x = i * 80 - (s % 80);
    px(g, x, TRACK_TOP + 19, '#E0B090', 7, 1);
    g.fillStyle = '#F5D7B8';
    g.fillText('3', x + 30, TRACK_TOP + 29);
  }
  // Warm light on the track under the sun.
  for (let y = TRACK_TOP + 1; y < TRACK_TOP + 8; y++) {
    for (let x = SUN.x - 40 + (y % 2); x < SUN.x + 40; x += 2) px(g, x, y, '#D9501A');
  }

  // Drifting embers.
  for (let i = 0; i < 14; i++) {
    const ex = ((i * 41 - scroll / 2) % SCENE_W + SCENE_W) % SCENE_W;
    const ey = 8 + (i * 23 + Math.floor(tick * 10) * (1 + i % 3)) % 70;
    px(g, Math.floor(ex), ey, i % 3 ? '#FFE9B0' : '#FFC46B');
  }

  // The runner (shadow and trail are part of the sprite), then dust from the back foot.
  const src = runnerSource(look, stage, {usePreview});
  if (src.ready) {
    g.drawImage(src.img, src.sx + frame * SPRITE.FRAME_W, src.sy, SPRITE.FRAME_W, SPRITE.FRAME_H,
      RUNNER_X, RUNNER_Y, SPRITE.FRAME_W, SPRITE.FRAME_H);
  }
  if (moving) {
    const f = Math.floor(tick * 10);
    for (let j = 0; j < 4; j++) {
      px(g, RUNNER_X + SPRITE.PAD + 20 - ((f * 4 + j * 6) % 22), RUNNER_Y + SPRITE.GROUND_Y - (j % 3), '#F5D7B8');
    }
  }
}
