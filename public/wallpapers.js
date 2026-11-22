// Live ASCII wallpapers: renderer, Pip mascot, and circular theme reveal transition.
// Drawing surface, sprites, and scenes live in ./wallpaper-scenes.js.

import { ROW, hash, mix, rgb, makeSurface, SCENES } from './wallpaper-scenes.js';

export { SCENES };

const REDUCED_MOTION = matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------------------------------------------------------------- renderer

const running = new Set();
const start = performance.now();
let motionEnabled = true;

// The "Wallpaper motion" setting. Frozen wallpapers still draw, just rarely.
export function setWallpaperMotion(enabled) {
  motionEnabled = enabled;
  for (const wall of running) wall.lastDraw = -1e9;
}

function loop(now) {
  requestAnimationFrame(loop);
  const frozen = REDUCED_MOTION || !motionEnabled;
  const time = frozen ? 40 : (now - start) / 1000 + 60;
  for (const wall of running) {
    if (!wall.canvas.isConnected) { running.delete(wall); continue; }
    if (wall.paused) continue;
    if (now - wall.lastDraw >= (frozen ? 2000 : wall.interval)) { wall.lastDraw = now; wall.draw(time); }
  }
}
requestAnimationFrame(loop);

export class Wallpaper {
  // Without "cell", the cell size follows the window, as it does in a full-screen wallpaper.
  constructor(canvas, { cell = null, fps = 30, sceneId = 'ember' } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.cellOption = cell;
    this.interval = REDUCED_MOTION ? 2000 : 1000 / fps;
    this.lastDraw = -1e9;
    this.paused = false;
    this.backdrop = document.createElement('canvas');
    this.setScene(sceneId);
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
    running.add(this);
  }

  setScene(id) {
    this.sceneId = SCENES[id] ? id : 'ember';
    this.scene = SCENES[this.sceneId];
    this.paintBackdrop();
    this.lastDraw = -1e9;
    // Draw now, so a transition captures the new scene from its first frame.
    // The first call comes from the constructor, before the size is known.
    if (this.cell) this.draw(REDUCED_MOTION ? 40 : (performance.now() - start) / 1000 + 60);
  }

  resize() {
    const dpr = Math.min(devicePixelRatio || 1, 1.5);
    const w = Math.max(1, Math.round(this.canvas.clientWidth * dpr));
    const h = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    if (w === this.canvas.width && h === this.canvas.height && this.backdropReady) return;
    this.canvas.width = this.backdrop.width = w;
    this.canvas.height = this.backdrop.height = h;
    const cssCell = this.cellOption ?? Math.min(22, Math.max(13, this.canvas.clientWidth * 0.0119));
    this.cell = Math.max(3, cssCell * dpr);
    this.cols = Math.ceil(w / this.cell);
    this.rows = Math.ceil(h / (this.cell * ROW));
    this.ctx.font = `600 ${this.cell * 0.72}px ui-monospace, Consolas, monospace`;
    this.ctx.textAlign = 'center';
    this.ctx.textBaseline = 'middle';
    this.paintBackdrop();
    this.lastDraw = -1e9;
  }

  paintBackdrop() {
    if (!this.backdrop.width) return;
    this.scene.backdrop(this.backdrop.getContext('2d'), this.backdrop.width, this.backdrop.height);
    this.backdropReady = true;
  }

  draw(time) {
    if (!this.backdropReady || !this.canvas.clientWidth) return;
    const box = this.canvas.getBoundingClientRect();
    if (box.bottom < 0 || box.top > innerHeight || box.width === 0) return;
    this.ctx.drawImage(this.backdrop, 0, 0);
    this.scene.draw(makeSurface(this.ctx, this.cell, this.cols, this.rows, time, this.canvas.width, this.canvas.height));
  }
}

// The harness's own mascot: a small pixel octopus called Pip, tinted by the theme accent.
const PIP = [
  '...#####...',
  '..#######..',
  '.#########.',
  '.#O##.##O#.',
  '.#########.',
  '.#########.',
  '..#######..',
];
const PIP_LEGS = ['.#.#.#.#.#.', '#.#.#.#.#.#'];

export function drawPip(canvas, accent, frame) {
  const ctx = canvas.getContext('2d');
  const cell = canvas.width / 11;
  const hex = accent.replace('#', '');
  const base = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const rows = [...PIP, PIP_LEGS[frame % 2]];
  rows.forEach((row, r) => [...row].forEach((ch, c) => {
    if (ch === '.') return;
    ctx.fillStyle = ch === 'O' ? '#1a1412' : rgb(mix(base, [255, 255, 255], 0.14 + hash(c, r) * 0.2));
    ctx.fillRect(c * cell + 0.5, r * cell + 0.5, cell - 1, cell - 1);
  }));
}

// ---------------------------------------------------------------- theme reveal

const REVEAL_MS = 420;
const easeReveal = (k) => Math.pow(k, 2.1); // Starts slowly, then sweeps the window.

function drawRevealRing(canvas, x, y, radius) {
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.font = '600 13px ui-monospace, Consolas, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  // Rows of characters scattered around the edge of the circle.
  for (let row = 0; row < 4; row++) {
    const ringRadius = radius + 12 - row * 13;
    if (ringRadius <= 2) continue;
    const steps = Math.max(10, Math.floor((ringRadius * Math.PI * 2) / 15));
    for (let i = 0; i < steps; i++) {
      if (hash(i, row + 80) < 0.3) continue;
      const angle = (i / steps) * Math.PI * 2 + row * 0.4;
      const jitter = (hash(i, row) - 0.5) * 5;
      ctx.fillStyle = `rgba(255,255,255,${0.95 - row * 0.2})`;
      ctx.fillText('o.:,°'[Math.floor(hash(i, row + 5) * 5)], x + Math.cos(angle) * (ringRadius + jitter), y + Math.sin(angle) * (ringRadius + jitter));
    }
  }
}

// During a view transition the browser sends every click to the page root, whatever
// is on screen. So a click during a reveal ends the reveal and is passed on to whatever
// is under the cursor. Without this, clicks in those moments are simply lost.
let activeReveal = null;
document.addEventListener('click', async (event) => {
  if (!activeReveal || event.target !== document.documentElement) return;
  const reveal = activeReveal;
  reveal.skipTransition();
  await reveal.finished.catch((err) => { if (err?.name !== 'AbortError') console.warn('Reveal transition interrupted:', err?.message ?? err); });
  const target = document.elementFromPoint(event.clientX, event.clientY);
  if (!target || target === document.documentElement) return;
  target.focus?.();
  target.click();
}, true);

// Switches the whole window to a new theme, spreading out in a circle from a point.
// change() applies the theme; it runs either way, even if no animation is possible.
export function revealFrom(point, ring, change) {
  if (!document.startViewTransition || REDUCED_MOTION || document.hidden) {
    change();
    return;
  }
  const { x, y } = point;
  const full = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y)) + 30;
  ring.width = innerWidth;
  ring.height = innerHeight;

  const transition = document.startViewTransition(change);
  activeReveal = transition;
  transition.finished.catch((err) => { if (err?.name !== 'AbortError') console.warn('Theme transition interrupted:', err?.message ?? err); }).finally(() => {
    if (activeReveal === transition) activeReveal = null;
  });
  transition.ready.then(() => {
    const frames = [];
    for (let i = 0; i <= 24; i++) frames.push({ clipPath: `circle(${easeReveal(i / 24) * full}px at ${x}px ${y}px)` });
    const sweep = document.documentElement.animate(frames, { duration: REVEAL_MS, easing: 'linear', pseudoElement: '::view-transition-new(root)' });
    sweep.onfinish = sweep.oncancel = () => ring.getContext('2d').clearRect(0, 0, ring.width, ring.height);
    const started = performance.now();
    const step = (now) => {
      const k = Math.min(1, (now - started) / REVEAL_MS);
      if (k < 1) {
        drawRevealRing(ring, x, y, easeReveal(k) * full);
        requestAnimationFrame(step);
      } else {
        ring.getContext('2d').clearRect(0, 0, ring.width, ring.height);
      }
    };
    requestAnimationFrame(step);
  }).catch((err) => { if (err?.name !== 'AbortError') console.warn('Theme transition skipped:', err?.message ?? err); }); // A skipped transition has still applied the theme.
}
