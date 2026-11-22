// Live ASCII wallpapers. Everything snaps to a character grid: a sprite is a set of
// cells, and each cell is a tinted tile with a glyph on it. Positions are pure
// functions of time, so the same scene draws at any size (full screen or thumbnail).

const DENSE = 'StX%S$tS';   // Saturated sprites.
const AIRY = ';:t%;t:%';    // Pale sprites such as clouds and boats.
const ROW = 1.05;           // Cells are nearly square.
const REDUCED_MOTION = matchMedia('(prefers-reduced-motion: reduce)').matches;

const hash = (a, b = 0) => {
  const n = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return n - Math.floor(n);
};
const mix = (a, b, k) => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
const wrap = (v, size) => ((v % size) + size) % size;
const rgb = (c, a = 1) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;

// ---------------------------------------------------------------- drawing surface

function makeSurface(ctx, cell, cols, rows, t, width, height) {
  const showGlyphs = cell >= 7;
  const glyphStep = Math.floor(t * 3);
  const h = cell * ROW;
  const surface = {
    ctx, cell, cols, rows, t, width, height,
    S: Math.max(0.3, cols / 84), // 1 at a 1600px window.
    glyphs: DENSE,
    tile(c, r, color, alpha = 1, glyphs = surface.glyphs) {
      c = Math.floor(c); r = Math.floor(r);
      if (c < 0 || r < 0 || c >= cols || r >= rows || alpha <= 0.01) return;
      const x = c * cell, y = r * h;
      ctx.fillStyle = rgb(color, alpha);
      ctx.fillRect(x + 0.5, y + 0.5, cell - 1, h - 1);
      if (showGlyphs) {
        ctx.fillStyle = rgb(mix(color, [18, 14, 12], 0.74), alpha);
        const flicker = hash(c, r) > 0.7 ? glyphStep : 0;
        ctx.fillText(glyphs[Math.floor(hash(c + flicker * 0.37, r) * glyphs.length)], x + cell / 2, y + h / 2 + 0.5);
      }
    },
    glyph(c, r, color, alpha, char) {
      c = Math.floor(c); r = Math.floor(r);
      if (c < 0 || r < 0 || c >= cols || r >= rows) return;
      const x = c * cell, y = r * h;
      ctx.fillStyle = rgb(color, alpha);
      if (showGlyphs) ctx.fillText(char ?? surface.glyphs[Math.floor(hash(c, r) * surface.glyphs.length)], x + cell / 2, y + h / 2);
      else ctx.fillRect(x, y, Math.max(1, cell * 0.6), Math.max(1, cell * 0.6));
    },
    disc(cx, cy, rx, ry, colorAt) {
      const rowR = ry / ROW;
      for (let r = Math.floor(cy - rowR); r <= cy + rowR; r++) {
        for (let c = Math.floor(cx - rx); c <= cx + rx; c++) {
          const dx = (c + 0.5 - cx) / rx, dy = (r + 0.5 - cy) / rowR;
          const d = dx * dx + dy * dy;
          if (d <= 1) surface.tile(c, r, ...colorAt(dx, dy, d));
        }
      }
    },
  };
  return surface;
}

// ---------------------------------------------------------------- backdrops

// bands: [from, to, colour] in fractions of the width; each fades out towards "to".
function paintBackdrop(ctx, w, h, stops, { bands, line, dots }) {
  const base = ctx.createLinearGradient(0, 0, 0, h);
  stops.forEach((color, i) => base.addColorStop(i / (stops.length - 1), color));
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, w, h);

  for (const [from, to, color] of bands) {
    // A band that starts inside the window keeps its colour all the way back to the window's
    // edge, then fades as before. It used to begin at full strength with a hard edge, which in
    // the original design sat at the sidebar's edge. With the sidebar closed, everything left of
    // that edge showed as a dark panel.
    const inside = from > 0 && from < 1;
    const start = inside ? (to > from ? 0 : 1) : from;
    const glow = ctx.createLinearGradient(start * w, 0, to * w, 0);
    glow.addColorStop(0, color);
    if (inside) glow.addColorStop(Math.abs(from - start) / Math.abs(to - start), color);
    glow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(Math.min(start, to) * w, 0, Math.abs(to - start) * w, h);
  }

  if (w < 400) return;

  ctx.strokeStyle = line;
  ctx.lineWidth = 1;
  for (const [px, py, pw, ph] of [[0.72, 0.02, 0.28, 0.42], [0.17, 0.02, 0.16, 0.5], [0.8, 0.7, 0.2, 0.3]]) {
    ctx.beginPath();
    for (let x = px * w; x <= (px + pw) * w; x += 16) { ctx.moveTo(x + 0.5, py * h); ctx.lineTo(x + 0.5, (py + ph) * h); }
    for (let y = py * h; y <= (py + ph) * h; y += 16) { ctx.moveTo(px * w, y + 0.5); ctx.lineTo((px + pw) * w, y + 0.5); }
    ctx.stroke();
  }
  ctx.fillStyle = dots;
  for (const [px, py, nx, ny] of [[0.2, 0.74, 10, 7], [0.88, 0.52, 9, 8], [0.26, 0.2, 7, 6], [0.56, 0.62, 6, 4]]) {
    for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
      if (hash(i + px * 99, j) > 0.25) ctx.fillRect(px * w + i * 12, py * h + j * 12, 2, 2);
    }
  }
}

function drifters(s, color, count, speed = 0.4) {
  for (let i = 0; i < count; i++) {
    const c = wrap(hash(i, 1) * s.cols + Math.sin(s.t * 0.2 + i) * 2, s.cols);
    const r = wrap(hash(i, 2) * s.rows - s.t * speed * (0.3 + hash(i, 3)), s.rows);
    s.glyph(c, r, color, 0.28 + 0.3 * hash(i, 4), '.:;<>/()*+'[i % 10]);
  }
}

// A growing, fading ring of dots, like a ripple on water.
function ripple(s, cx, cy, seed, color, period = 5) {
  const k = wrap(s.t + seed * 1.7, period) / period;
  const radius = (1.5 + k * 7) * s.S;
  const steps = Math.max(8, Math.round(radius * 2.4));
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    s.glyph(cx + Math.cos(a) * radius, cy + (Math.sin(a) * radius) / ROW, color, 0.75 * (1 - k), i % 2 ? 'o' : '.');
  }
}

// ---------------------------------------------------------------- sprites

// Flat-bottomed, lumpy cloud, built row by row.
function cloud(s, cx, cy, size, seed, lit, shade) {
  const height = Math.max(2, Math.round(7 * size));
  const halfWidth = 11 * size;
  for (let row = 0; row < height; row++) {
    const k = (row + 0.5) / height;
    const profile = Math.sqrt(Math.max(0, 1 - Math.pow(1.7 * k - 1.05, 2)));
    const left = halfWidth * profile * (0.74 + 0.26 * hash(seed, row));
    const right = halfWidth * profile * (0.74 + 0.26 * hash(seed + 9, row));
    for (let c = -left; c <= right; c++) s.tile(cx + c, cy + row, mix(lit, shade, k * 0.6), 0.97, AIRY);
  }
}

function turtle(s, x, y, size, t) {
  const flap = Math.sin(t * 2.2) * 0.8;
  const skin = [216, 214, 170];
  const flipper = (ox, oy, swing) => s.disc(x + ox * size, y + (oy + swing) * size, 2.7 * size, 1.5 * size, () => [skin, 0.92]);
  flipper(-5.2, -3.6, -flap); flipper(5.2, -3.6, -flap);
  flipper(-3.8, 3.6, flap * 0.6); flipper(3.8, 3.6, flap * 0.6);
  s.disc(x, y - 6.1 * size, 1.9 * size, 2.1 * size, () => [skin, 0.95]);
  s.disc(x, y, 5 * size, 6 * size, (dx, dy, d) => {
    const pattern = Math.sin(dx * 11) * Math.sin(dy * 11) > 0.1;
    return [mix(pattern ? [170, 140, 62] : [104, 116, 60], [62, 74, 42], d * 0.6), 0.97];
  });
}

function jelly(s, x, y, size, t, tint, seed) {
  const pulse = 1 + Math.sin(t * 1.5 + seed) * 0.09;
  const domeW = 5.6 * size * pulse, domeH = 5 * size / pulse;
  s.disc(x, y, domeW, domeH, (dx, dy, d) => (dy > 0.2 ? [tint, 0] : [mix(tint, [255, 248, 255], Math.max(0, 0.55 - d * 0.6 - Math.abs(dx) * 0.2)), 0.95]));
  const strands = Math.max(3, Math.round(6 * size));
  for (let i = 0; i < strands; i++) {
    if (hash(seed, i + 40) < 0.12) continue;
    const baseX = x + ((i + 0.5) / strands - 0.5) * 2 * domeW * 0.9;
    const length = (10 + hash(seed, i) * 7) * size;
    for (let r = 0; r < length; r++) {
      if (hash(seed + i, r) < 0.16 && r > 2) continue;
      const sway = Math.sin(t * 1.3 + r * 0.3 + i + seed) * (r / length) * 1.4 * size;
      s.tile(baseX + sway, y + 1 + r, tint, 0.95 * (1 - (r / length) * 0.5));
    }
  }
}

// A long koi following a smooth path: pale body with red and black patches.
function koi(s, t, seed, size) {
  const at = (u) => [
    s.cols * (0.5 + 0.46 * Math.sin(u * 0.17 + seed * 2.1)),
    s.rows * (0.5 + 0.44 * Math.sin(u * 0.23 + seed * 3.7)),
  ];
  const palette = [[244, 240, 226], [244, 240, 226], [224, 96, 64], [26, 34, 34], [244, 240, 226], [214, 74, 56]];
  const length = Math.round(17 * Math.max(0.5, size));
  const link = 1 / Math.max(1, s.cols * 0.07); // About one cell of path between segments.
  for (let i = length; i >= 0; i--) {
    const [x, y] = at(t - i * link);
    const k = i / length;
    const radius = Math.max(0.6, (i < 2 ? 1.5 + i * 0.6 : 2.7 * Math.sin(Math.PI * Math.pow(1 - k, 0.7)) + 0.4) * size);
    const shade = palette[Math.floor(hash(seed, Math.floor(i / 3)) * palette.length)];
    s.disc(x, y, radius, radius, () => [shade, 0.97]);
  }
}

// A paper boat seen from above: a tilted lozenge with a fold down its middle.
function paperBoat(s, x, y, size, angle, seed) {
  const length = 9.5 * size, width = 4.6 * size;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const reach = Math.ceil(length + 1);
  for (let r = -reach; r <= reach; r++) {
    for (let c = -reach; c <= reach; c++) {
      const dy = r * ROW;
      const u = c * cos + dy * sin, v = -c * sin + dy * cos;
      const shape = Math.abs(u) / length + Math.abs(v) / width;
      if (shape > 1) continue;
      const lit = v < 0 ? [250, 252, 252] : [214, 226, 230];
      const fold = Math.abs(v) < 0.7 ? 0.2 : 0;
      s.tile(x + c, y + r, mix(lit, [120, 140, 150], fold + (hash(seed + c, r) > 0.92 ? 0.15 : 0)), 0.97, AIRY);
    }
  }
}

// A coffee bean: a tilted oval with a dark, slightly curved crease.
function coffeeBean(s, x, y, size, angle) {
  const length = 4.3 * size, width = 2.7 * size;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const reach = Math.ceil(length + 1);
  for (let r = -reach; r <= reach; r++) {
    for (let c = -reach; c <= reach; c++) {
      const dy = r * ROW;
      const u = (c * cos + dy * sin) / length, v = (-c * sin + dy * cos) / width;
      if (u * u + v * v > 1) continue;
      const crease = Math.abs(v - 0.28 * Math.sin(u * 3)) < 0.17;
      s.tile(x + c, y + r, crease ? [58, 32, 18] : mix([142, 88, 48], [96, 56, 30], (v + 1) / 2), 0.98);
    }
  }
}

// A cappuccino seen from above: saucer, cup rim, coffee, and a slowly turning leaf of milk.
function cappuccinoCup(s, cx, cy, size, t) {
  const saucer = 11.5 * size, rim = 8.6 * size, coffee = 7.3 * size;
  const turn = t * 0.04, cos = Math.cos(turn), sin = Math.sin(turn);
  s.disc(cx + 0.9 * size, cy + 1.1 * size, saucer, saucer, () => [[176, 134, 92], 0.34]); // Shadow.
  s.disc(cx, cy, saucer, saucer, (dx, dy, d) => {
    const r = Math.sqrt(d) * saucer;
    if (r > rim + 0.9 * size) return [mix([236, 214, 182], [204, 174, 138], Math.max(0, (dx + dy) * 0.4 + 0.2)), 0.98];
    if (r > rim) return [[150, 112, 78], 0.98]; // Shadow where the cup meets the saucer.
    if (r > coffee) return [[255, 253, 248], 0.99];
    const a = (dx * saucer) / coffee, b = (dy * saucer) / coffee;
    const u = a * cos + b * sin, v = -a * sin + b * cos;
    // A single milk heart: two lobes above a point. Big, clean shapes survive the coarse grid.
    const au = Math.abs(u);
    const lobes = Math.pow(au - 0.3, 2) + Math.pow(v + 0.2, 2) < 0.14;
    const point = v >= -0.2 && au < 0.56 * (1 - (v + 0.2) / 0.82);
    if (lobes || point) return [[250, 236, 214], 0.99];
    return [mix([146, 90, 48], [84, 46, 24], Math.min(1, r / coffee)), 0.99];
  });
  // Handle, on the lower right.
  for (let i = 0; i < 4 * size + 1; i++) {
    const k = i / Math.max(1, 4 * size);
    s.tile(cx + (rim + i * 0.8) * 0.72, cy + ((rim + i * 0.8) * 0.72) / ROW, [255, 252, 246], 0.99);
    if (k < 1) s.tile(cx + (rim + i * 0.8) * 0.72 + 1, cy + ((rim + i * 0.8) * 0.72) / ROW, [226, 204, 174], 0.99);
  }
}

// ---------------------------------------------------------------- scenes

export const SCENES = {
  ember: {
    backdrop: (ctx, w, h) => paintBackdrop(ctx, w, h, ['#0e0a09', '#100b09', '#1e100d'], { bands: [[1, 0.8, 'rgba(176,84,56,0.34)'], [0, 0.2, 'rgba(120,60,40,0.16)']], line: 'rgba(255,190,160,0.05)', dots: 'rgba(255,190,160,0.2)' }),
    draw(s) {
      drifters(s, [240, 170, 140], 30, 0.25);
      const cx = s.cols * 0.86, cy = s.rows * 0.27, core = 3.2 * s.S;
      const rays = 14, reach = core * 4.6;
      for (let r = Math.floor(cy - reach / ROW); r <= cy + reach / ROW; r++) {
        for (let c = Math.floor(cx - reach); c <= cx + reach; c++) {
          const dx = c + 0.5 - cx, dy = (r + 0.5 - cy) * ROW;
          const d = Math.hypot(dx, dy);
          const a = Math.atan2(dy, dx) + s.t * 0.06;
          const sector = Math.round((a / (Math.PI * 2)) * rays);
          const offset = Math.abs(a - (sector / rays) * Math.PI * 2) * d;
          const length = core * (2.6 + 1.5 * hash(wrap(sector, rays), 5) + 0.35 * Math.sin(s.t * 0.9 + sector * 2));
          const inRay = offset < Math.max(0.7, 1.15 * s.S * (1.1 - d / (length * 1.4))) && d < length;
          if (d < core * 1.25 || inRay) {
            const heat = Math.max(0, 1 - d / (core * 2.5));
            s.tile(c, r, mix([214, 96, 72], [255, 232, 216], heat), 0.76 + 0.24 * heat - (hash(c, r) > 0.9 ? 0.25 : 0));
          }
        }
      }
    },
  },

  'cloud-drift': {
    backdrop: (ctx, w, h) => paintBackdrop(ctx, w, h, ['#b8ecff', '#a6e2fb', '#c0ecfc'], { bands: [[0.17, 0.36, 'rgba(36,150,240,0.62)'], [0, 0.17, 'rgba(255,255,255,0.3)'], [1, 0.84, 'rgba(80,190,250,0.4)']], line: 'rgba(255,255,255,0.14)', dots: 'rgba(255,255,255,0.7)' }),
    draw(s) {
      s.glyphs = AIRY;
      for (let i = 0; i < 7; i++) {
        const size = s.S * (0.3 + hash(i, 7) * 0.72);
        const span = s.cols + 44 * s.S;
        const x = wrap(hash(i, 8) * span + s.t * (0.4 + size * 0.7), span) - 22 * s.S;
        const y = s.rows * (0.03 + 0.85 * hash(i, 9)) + Math.sin(s.t * 0.15 + i) * 0.6;
        cloud(s, x, y, size, i, [255, 255, 255], [214, 234, 246]);
      }
      const flockX = wrap(s.t * 0.9 + s.cols * 0.4, s.cols), flockY = s.rows * 0.42 + Math.sin(s.t * 0.3) * 3;
      for (let i = 0; i < 5; i++) {
        const x = flockX + (hash(i, 12) - 0.5) * 9 * s.S, y = flockY + (hash(i, 13) - 0.5) * 7 * s.S;
        s.glyph(x, y, [60, 90, 130], 0.8, Math.sin(s.t * 6 + i * 2) > 0 ? 'v' : '^');
      }
    },
  },

  'honu-lagoon': {
    backdrop: (ctx, w, h) => paintBackdrop(ctx, w, h, ['#0c8aa6', '#0e8ea6', '#0b7f9c'], { bands: [[0.17, 0.37, 'rgba(70,240,250,0.92)'], [0, 0.17, 'rgba(90,240,250,0.3)'], [1, 0.85, 'rgba(30,190,235,0.75)']], line: 'rgba(255,255,255,0.07)', dots: 'rgba(255,255,255,0.5)' }),
    draw(s) {
      // Gold fish swimming in long diagonal strings.
      for (let school = 0; school < 3; school++) {
        const span = s.cols + 50 * s.S;
        const ox = wrap(s.t * 1.1 + school * span * 0.37, span) - 25 * s.S;
        const oy = s.rows * (0.75 - school * 0.25) + Math.sin(s.t * 0.3 + school) * 2;
        for (let string = 0; string < 3; string++) {
          const shift = hash(school, string) * 16 * s.S;
          for (let i = 0; i < 16 * s.S + 3; i += hash(i, string + school) > 0.84 ? 2 : 1) {
            const x = ox + shift + i * 1.1, y = oy + string * 3.2 * s.S - i * 1.0 + Math.sin(s.t * 2 + i * 0.5) * 0.4;
            s.tile(x, y, [214, 182, 58], 0.95);
            s.tile(x + 1, y, [214, 182, 58], 0.95);
          }
        }
      }
      // Pink reef fish.
      for (let i = 0; i < 2; i++) {
        const span = s.cols + 20 * s.S;
        const x = wrap(hash(i, 21) * span - s.t * 0.8, span) - 10 * s.S, y = s.rows * (0.38 + i * 0.3) + Math.sin(s.t * 0.6 + i) * 3;
        s.disc(x, y, 4.2 * s.S, 4.2 * s.S, (dx, dy, d) => [mix([206, 34, 88], [246, 120, 130], d * 0.8), 0.97]);
      }
      const span = s.cols + 36 * s.S;
      turtle(s, wrap(s.t * 0.7, span) - 18 * s.S, s.rows * 0.74 + Math.sin(s.t * 0.3) * 3, 1.15 * s.S, s.t);
      turtle(s, wrap(s.t * 0.45 + s.cols * 0.6, span) - 18 * s.S, s.rows * 0.2 + Math.sin(s.t * 0.25 + 2) * 2, 0.8 * s.S, s.t + 2);
    },
  },

  'koi-pond': {
    backdrop: (ctx, w, h) => paintBackdrop(ctx, w, h, ['#1a7f6e', '#1c8370', '#18796a'], { bands: [[0.17, 0.37, 'rgba(120,240,205,0.9)'], [0, 0.17, 'rgba(110,230,190,0.28)'], [1, 0.85, 'rgba(70,205,170,0.7)']], line: 'rgba(255,255,255,0.06)', dots: 'rgba(255,255,255,0.4)' }),
    draw(s) {
      for (let i = 0; i < 4; i++) ripple(s, hash(i, 35) * s.cols, hash(i, 36) * s.rows, i, [220, 255, 240]);
      for (let i = 0; i < 7; i++) { // Lily pads.
        const x = hash(i, 31) * s.cols + Math.sin(s.t * 0.08 + i) * 1.5, y = hash(i, 32) * s.rows;
        const radius = (2.6 + hash(i, 33) * 2.6) * s.S;
        s.disc(x, y, radius, radius, (dx, dy) => [mix([62, 150, 66], [116, 196, 88], Math.abs(dx)), dx > 0.1 && Math.abs(dy) < 0.2 ? 0 : 0.96]);
      }
      for (let i = 0; i < 12; i++) { // Drifting petals.
        const x = wrap(hash(i, 37) * s.cols + s.t * 0.35 * (0.5 + hash(i, 38)), s.cols);
        const y = wrap(hash(i, 39) * s.rows + s.t * 0.25 * hash(i, 40), s.rows);
        s.tile(x, y, i % 3 ? [250, 196, 206] : [250, 246, 240], 0.95);
      }
      for (let i = 0; i < 4; i++) koi(s, s.t * (0.3 + i * 0.05), i + 1, s.S * (0.8 + hash(i, 34) * 0.35));
    },
  },

  jellyfish: {
    backdrop: (ctx, w, h) => paintBackdrop(ctx, w, h, ['#061a52', '#082a78', '#051c5a'], { bands: [[0.17, 0.36, 'rgba(36,110,220,0.44)'], [1, 0.84, 'rgba(36,110,230,0.5)']], line: 'rgba(160,200,255,0.05)', dots: 'rgba(160,200,255,0.3)' }),
    draw(s) {
      drifters(s, [150, 200, 255], 24, 0.5);
      const tints = [[150, 124, 214], [240, 190, 170], [236, 176, 216], [120, 180, 236]];
      const places = [[0.42, 0.38, 0.9], [0.9, 0.66, 0.95], [0.21, 0.95, 0.9], [0.66, 0.02, 0.7]];
      for (let i = 0; i < 4; i++) {
        const span = s.rows + 34 * s.S;
        const [px, py, scale] = places[i];
        const y = wrap(py * span - s.t * (0.5 + i * 0.09), span) - 10 * s.S;
        jelly(s, s.cols * px + Math.sin(s.t * 0.25 + i) * 1.5, y, s.S * scale, s.t, tints[i], i * 3);
      }
    },
  },

  'paper-boats': {
    backdrop: (ctx, w, h) => paintBackdrop(ctx, w, h, ['#136f85', '#12708a', '#0f6a80'], { bands: [[0.17, 0.37, 'rgba(120,235,245,0.95)'], [0, 0.17, 'rgba(120,235,245,0.26)'], [1, 0.85, 'rgba(60,190,215,0.72)']], line: 'rgba(255,255,255,0.08)', dots: 'rgba(255,255,255,0.55)' }),
    draw(s) {
      s.glyphs = AIRY;
      const boats = [[0.2, 0.26, 0.5, 1], [0.79, 0.28, 1.25, 1.1], [0.55, 0.56, 0.95, 0.95], [0.29, 0.66, 0.85, 0.9], [0.97, 0.7, 0.3, 0.9]];
      boats.forEach(([px, py, angle, scale], i) => {
        const span = s.cols + 30 * s.S;
        const x = wrap(px * s.cols + s.t * (0.3 + i * 0.05), span) - 8 * s.S;
        const y = s.rows * py + Math.sin(s.t * 0.4 + i) * 1.2;
        paperBoat(s, x, y, s.S * scale, angle + Math.sin(s.t * 0.35 + i * 2) * 0.1, i);
      });
      s.glyphs = DENSE;
      for (let i = 0; i < 4; i++) { // Small orange lanterns.
        const x = wrap(hash(i, 52) * s.cols + s.t * 0.5, s.cols), y = wrap(hash(i, 53) * s.rows - s.t * 0.3, s.rows);
        const count = 2 + (i % 2);
        for (let k = 0; k < count; k++) s.tile(x + (i % 2 ? 0 : k), y + (i % 2 ? k : 0), [226, 142, 44], 0.95);
      }
    },
  },

  fireflies: {
    backdrop: (ctx, w, h) => paintBackdrop(ctx, w, h, ['#071a18', '#0a241c', '#0d331e'], { bands: [[0.17, 0.36, 'rgba(40,120,80,0.34)'], [1, 0.84, 'rgba(60,150,90,0.4)']], line: 'rgba(170,255,190,0.045)', dots: 'rgba(170,255,190,0.2)' }),
    draw(s) {
      const { ctx, cell } = s;
      for (let i = 0; i < 12; i++) {
        const x = hash(i, 61) * s.cols + Math.sin(s.t * 0.33 + i * 2) * 5 * s.S;
        const y = hash(i, 62) * s.rows * 0.8 + Math.cos(s.t * 0.27 + i) * 3 * s.S;
        const blink = Math.pow(Math.max(0, Math.sin(s.t * 0.8 + i * 1.7)), 2);
        if (blink < 0.05) continue;
        const px = (x + 1) * cell, py = (y + 0.5) * cell * ROW, radius = cell * 4.5 * (0.7 + blink * 0.5);
        const halo = ctx.createRadialGradient(px, py, 0, px, py, radius);
        halo.addColorStop(0, `rgba(200,240,90,${0.34 * blink})`);
        halo.addColorStop(1, 'rgba(200,240,90,0)');
        ctx.fillStyle = halo;
        ctx.fillRect(px - radius, py - radius, radius * 2, radius * 2);
        s.tile(x, y, [228, 240, 140], blink);
        s.tile(x + 1, y, [228, 240, 140], blink * 0.9);
      }
      for (let c = 0; c < s.cols; c++) { // Clumps of green characters along the bottom.
        const clump = Math.sin(c * 0.33) * 0.5 + hash(Math.floor(c / 4), 63);
        const height = Math.floor(Math.max(0, clump) * 5 * (s.S + 0.3));
        if (hash(c, 64) < 0.35) continue;
        for (let h = 0; h < height; h++) {
          s.glyph(c + (Math.sin(s.t * 0.8 + c) > 0.7 && h > 1 ? 1 : 0), s.rows - 1 - h, [110, 226, 130], 0.9 - h * 0.1);
        }
      }
    },
  },

  moonlit: {
    backdrop: (ctx, w, h) => paintBackdrop(ctx, w, h, ['#050a2e', '#081458', '#1132a6'], { bands: [[0.17, 0.36, 'rgba(30,70,200,0.3)'], [1, 0.84, 'rgba(30,70,210,0.32)']], line: 'rgba(170,190,255,0.05)', dots: 'rgba(170,190,255,0.25)' }),
    draw(s) {
      for (let i = 0; i < 80; i++) {
        const twinkle = 0.25 + 0.65 * Math.abs(Math.sin(s.t * 0.7 + i));
        s.glyph(hash(i, 71) * s.cols, hash(i, 72) * s.rows, [230, 235, 255], twinkle, i % 6 ? '.' : '+');
      }
      // A thin crescent, open to the upper right.
      const mx = s.cols * 0.8, my = s.rows * 0.24, R = 7.4 * s.S;
      s.disc(mx, my, R, R, (dx, dy) => {
        const cx = dx - 0.42, cy = dy + 0.34;
        const inside = cx * cx + cy * cy < 0.74;
        return [mix([222, 216, 188], [176, 170, 150], hash(Math.round(dx * 19), Math.round(dy * 19)) * 0.7), inside ? 0 : 0.97];
      });
      for (let i = 0; i < 4; i++) { // Long flat bands of cloud.
        const width = (20 + hash(i, 73) * 13) * s.S;
        const x = wrap(hash(i, 74) * s.cols + s.t * (0.3 + i * 0.08), s.cols + width * 2) - width;
        const y = s.rows * (0.14 + i * 0.22);
        const lines = 3 + (i % 2);
        for (let line = 0; line < lines; line++) {
          const inset = (line === 0 ? 5 : line === lines - 1 ? 2.5 : hash(i, line) * 1.5) * s.S;
          for (let c = inset; c < width - inset * 0.7; c++) {
            s.tile(x + c, y + line, mix([38, 62, 170], [72, 104, 222], hash(i + Math.floor(c), line)), 0.92);
          }
        }
      }
    },
  },
};

SCENES.cappuccino = {
  backdrop: (ctx, w, h) => paintBackdrop(ctx, w, h, ['#f4e4cc', '#efdabc', '#e6cca8'], { bands: [[0.17, 0.37, 'rgba(176,112,62,0.5)'], [0, 0.17, 'rgba(255,246,230,0.55)'], [1, 0.84, 'rgba(170,108,60,0.42)']], line: 'rgba(120,76,44,0.075)', dots: 'rgba(120,76,44,0.32)' }),
  draw(s) {
    for (let i = 0; i < 46; i++) { // A dusting of cocoa.
      const x = wrap(hash(i, 91) * s.cols + s.t * 0.12 * hash(i, 92), s.cols);
      const y = wrap(hash(i, 93) * s.rows + s.t * 0.2 * hash(i, 94), s.rows);
      s.glyph(x, y, [112, 70, 40], 0.3 + 0.4 * hash(i, 95), i % 4 ? '.' : ':');
    }
    for (let i = 0; i < 3; i++) ripple(s, s.cols * (0.28 + i * 0.22), s.rows * (0.8 - i * 0.26), i * 2, [136, 90, 54], 7);

    const cx = s.cols * 0.84, cy = s.rows * 0.32, size = s.S * 0.95;

    // Beans falling slowly past the cup.
    const span = s.rows + 16 * s.S;
    for (let i = 0; i < 8; i++) {
      const x = s.cols * (0.04 + 0.96 * hash(i, 96)) + Math.sin(s.t * 0.2 + i) * 1.5;
      const y = wrap(hash(i, 97) * span + s.t * (0.32 + hash(i, 98) * 0.3), span) - 8 * s.S;
      coffeeBean(s, x, y, s.S * (0.62 + hash(i, 99) * 0.5), hash(i, 100) * 6.28 + s.t * 0.14 * (i % 2 ? 1 : -1));
    }
    // Sugar cubes.
    s.glyphs = AIRY;
    for (let i = 0; i < 4; i++) {
      const edge = Math.max(1, Math.round(2.2 * s.S));
      const x = wrap(hash(i, 101) * s.cols - s.t * 0.22, s.cols), y = wrap(hash(i, 102) * s.rows + s.t * 0.26, s.rows);
      for (let r = 0; r < edge; r++) for (let c = 0; c < edge; c++) {
        s.tile(x + c, y + r, r === edge - 1 || c === edge - 1 ? [230, 216, 196] : [255, 254, 250], 0.98);
      }
    }

    cappuccinoCup(s, cx, cy, size, s.t);

    // Steam curling up from the cup, drawn last so it floats over everything.
    for (let wisp = 0; wisp < 3; wisp++) {
      const base = cx + (wisp - 1) * 3.6 * size;
      const height = 13 * size;
      for (let i = 0; i < height; i++) {
        const k = i / height;
        const x = base + Math.sin(i * 0.42 - s.t * 1.25 + wisp * 2.1) * (0.8 + k * 2.6) * s.S;
        const y = cy - 1 * size - i;
        s.tile(x, y, [255, 254, 251], 0.92 * Math.pow(1 - k, 1.1));
      }
    }
    s.glyphs = DENSE;
  },
};

// ---------------------------------------------------------------- Catppuccin Mocha

// Catppuccin Mocha palette (github.com/catppuccin/palette, MIT licence).
// The scene and sprites are Canto's own; only the colours are Catppuccin's.
const hex = (value) => [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16));
const CATPPUCCIN = {
  mocha: { rosewater: '#f5e0dc', flamingo: '#f2cdcd', pink: '#f5c2e7', mauve: '#cba6f7', red: '#f38ba8', maroon: '#eba0ac', peach: '#fab387', yellow: '#f9e2af', green: '#a6e3a1', teal: '#94e2d5', sky: '#89dceb', sapphire: '#74c7ec', blue: '#89b4fa', lavender: '#b4befe', text: '#cdd6f4', overlay1: '#7f849c', overlay0: '#6c7086', surface2: '#585b70', surface1: '#45475a', surface0: '#313244', base: '#1e1e2e', mantle: '#181825', crust: '#11111b' },
};
const ACCENTS = ['rosewater', 'flamingo', 'pink', 'mauve', 'red', 'maroon', 'peach', 'yellow', 'green', 'teal', 'sky', 'sapphire', 'blue', 'lavender'];

const CAT = [
  '...#.........#......',
  '..###.......###.....',
  '..#############.....',
  '.###############....',
  '.##O#########O##....',
  '.###############....',
  '.######pwp######....',
  '..#############.....',
  '...####ccccc##...T..',
  '..####ccccccc##.TT..',
  '.####ccccccccc##TT..',
  '.#####ccccccc###T...',
  '.###############T...',
  '..##############....',
  '...##..#####..##....',
];
const SHAPES = {
  heart: ['.#.#.', '#####', '#####', '.###.', '..#..'],
  star: ['..#..', '.###.', '#####', '.###.', '..#..'],
  paw: ['#.#.#', '.....', '.###.', '#####', '.###.'],
};
const DRINKS = {
  mocha: { fill: { w: 'text', W: 'rosewater', M: 'mauve' }, mask: ['..w.w.w.....', '.WWWWWWWW...', '.MMMMMMMMMM.', '.MMMMMMMM.M.', '.MMMMMMMM.M.', '.MMMMMMMMMM.', '.MMMMMMMM...', '..MMMMMM....'] },
};

// Draws a character map at any scale, so sprites survive in the thumbnails.
function stamp(s, mask, colorOf, x, y, scale) {
  const width = mask[0].length, height = mask.length;
  for (let r = 0; r < Math.ceil(height * scale); r++) {
    for (let c = 0; c < Math.ceil(width * scale); c++) {
      const ch = mask[Math.min(height - 1, Math.floor(r / scale))][Math.min(width - 1, Math.floor(c / scale))];
      if (ch === '.') continue;
      const hit = colorOf(ch, c, r);
      if (hit) s.tile(x + c + (hit.dx ?? 0), y + r, hit.color, hit.alpha ?? 0.98);
    }
  }
}

function catppuccinScene(flavour) {
  const p = Object.fromEntries(Object.entries(CATPPUCCIN[flavour]).map(([name, value]) => [name, hex(value)]));
  const rgbaOf = (name, alpha) => rgb(p[name], alpha);
  const drink = DRINKS[flavour];
  return {
    backdrop: (ctx, w, h) => paintBackdrop(ctx, w, h, [CATPPUCCIN[flavour].base, CATPPUCCIN[flavour].base, CATPPUCCIN[flavour].mantle], {
      bands: [[0.17, 0.36, rgbaOf('surface1', 0.72)], [1, 0.84, rgbaOf('surface2', 0.62)], [0, 0.17, rgbaOf('crust', 0.5)]],
      line: rgbaOf('overlay0', 0.11),
      dots: rgbaOf('overlay1', 0.42),
    }),
    draw(s) {
      for (let i = 0; i < 40; i++) { // Quiet twinkling characters.
        const twinkle = 0.2 + 0.5 * Math.abs(Math.sin(s.t * 0.6 + i));
        s.glyph(hash(i, 111) * s.cols, wrap(hash(i, 112) * s.rows - s.t * 0.1, s.rows), p.overlay1, twinkle, i % 5 ? '.' : '+');
      }

      // Every accent in the palette, drifting up as a heart, a star or a paw.
      const names = Object.keys(SHAPES);
      const span = s.rows + 12 * s.S;
      ACCENTS.forEach((accent, i) => {
        const scale = Math.max(0.42, s.S * (0.62 + hash(i, 113) * 0.5));
        const x = wrap(hash(i, 114) * s.cols + Math.sin(s.t * 0.25 + i) * 2, s.cols);
        const y = wrap(hash(i, 115) * span - s.t * (0.3 + hash(i, 116) * 0.3), span) - 6 * s.S;
        stamp(s, SHAPES[names[i % names.length]], () => ({ color: p[accent] }), x, y, scale);
      });

      // A cat and this flavour's drink, on a shelf at the upper right.
      const scale = Math.max(0.3, s.S * 0.95);
      const shelfY = Math.round(s.rows * 0.42);
      const shelfX = s.cols - 38 * s.S;
      const breathe = Math.sin(s.t * 1.2) > 0 ? 1 : 0;
      const blinking = wrap(s.t, 5) < 0.18;
      const catX = shelfX + 15 * s.S;
      const catColor = (ch, c, r) => {
        if (ch === 'O') return { color: blinking ? p.peach : p.crust };
        if (ch === 'p') return { color: p.pink };
        if (ch === 'w') return { color: p.crust };
        if (ch === 'c') return { color: p.rosewater };
        if (ch === 'T') return { color: p.peach, dx: Math.round(Math.sin(s.t * 1.6 + r * 0.4)) };
        // Tabby stripes across the head.
        return { color: r / scale < 4 && Math.floor(c / scale) % 4 === 2 ? mix(p.peach, p.crust, 0.32) : p.peach };
      };
      stamp(s, CAT, catColor, catX, shelfY - Math.ceil(CAT.length * scale) + breathe, scale);

      const drinkHeight = Math.ceil(drink.mask.length * scale);
      const drinkX = shelfX + 1 * s.S;
      stamp(s, drink.mask, (ch) => ({ color: p[drink.fill[ch]] }), drinkX, shelfY - drinkHeight, scale);

      for (let wisp = 0; wisp < 2; wisp++) { // Steam from the drink.
        const height = 8 * scale;
        for (let i = 0; i < height; i++) {
          const k = i / height;
          const x = drinkX + (3.5 + wisp * 3.5) * scale + Math.sin(i * 0.55 - s.t * 1.3 + wisp * 2) * (0.5 + k * 1.5);
          s.tile(x, shelfY - drinkHeight - 1 - i, p.overlay1, 0.7 * (1 - k));
        }
      }
      const shelfWidth = 37 * s.S;
      for (let c = 0; c < shelfWidth; c++) {
        s.tile(shelfX + c, shelfY, mix(p.surface2, p.overlay0, hash(c, 117) * 0.5), 0.98);
        if (s.S > 0.6) s.tile(shelfX + c, shelfY + 1, p.surface0, 0.98);
      }
    },
  };
}
for (const flavour of Object.keys(CATPPUCCIN)) SCENES[`catppuccin-${flavour}`] = catppuccinScene(flavour);

// ---------------------------------------------------------------- Tokyo Rain, Rosé Pine Sakura, Nordic Aurora, Amber CRT, E-Ink Study

SCENES['tokyo-rain'] = {
  backdrop: (ctx, w, h) => paintBackdrop(ctx, w, h, ['#13141f', '#1a1b26', '#222436'], {
    bands: [[0.14, 0.38, 'rgba(122,162,247,0.18)'], [1, 0.78, 'rgba(187,154,247,0.16)'], [0, 0.2, 'rgba(15,16,24,0.6)']],
    line: 'rgba(122,162,247,0.09)',
    dots: 'rgba(169,177,214,0.22)',
  }),
  draw(s) {
    const cyan = [125, 207, 255];
    const blue = [122, 162, 247];
    const magenta = [187, 154, 247];
    const warm = [255, 158, 100];
    // Diagonal window rain streaks.
    for (let i = 0; i < 65; i++) {
      const speed = 1.4 + hash(i, 201) * 1.6;
      const y = wrap(hash(i, 202) * s.rows + s.t * speed, s.rows);
      const x = wrap(hash(i, 203) * s.cols - y * 0.25, s.cols);
      const alpha = 0.22 + hash(i, 204) * 0.45;
      s.glyph(x, y, i % 3 ? blue : cyan, alpha, i % 4 === 0 ? '·' : '/');
      if (i % 5 === 0) s.glyph(x + 0.25, y - 1, blue, alpha * 0.55, '·');
    }
    // Soft out-of-focus neon streetlamps along the bottom quarter.
    const lamps = [
      [0.18, 0.84, 5.5, warm],
      [0.74, 0.82, 6.5, magenta],
      [0.88, 0.86, 5.0, cyan],
    ];
    for (const [fx, fy, rad, col] of lamps) {
      const r = Math.max(2, rad * s.S);
      const pulse = 0.85 + 0.15 * Math.sin(s.t * 0.9 + fx * 10);
      s.disc(s.cols * fx, s.rows * fy, r, r * 0.75, (_dx, _dy, d) => [col, (1 - d) * 0.42 * pulse, AIRY]);
    }
  },
};

SCENES['rose-sakura'] = {
  backdrop: (ctx, w, h) => paintBackdrop(ctx, w, h, ['#191724', '#232136', '#2a273f'], {
    bands: [[0.18, 0.42, 'rgba(234,154,151,0.16)'], [1, 0.8, 'rgba(196,167,231,0.16)'], [0, 0.18, 'rgba(18,16,28,0.55)']],
    line: 'rgba(144,140,170,0.08)',
    dots: 'rgba(224,222,244,0.2)',
  }),
  draw(s) {
    const rose = [234, 154, 151];
    const love = [235, 111, 146];
    const iris = [196, 167, 231];
    const gold = [246, 193, 119];
    // Quiet stars.
    for (let i = 0; i < 28; i++) {
      const tw = 0.2 + 0.45 * Math.abs(Math.sin(s.t * 0.5 + i));
      s.glyph(hash(i, 301) * s.cols, hash(i, 302) * s.rows * 0.65, iris, tw, '.');
    }
    // Crescent moon in the upper right.
    const mx = s.cols * 0.84, my = s.rows * 0.2, mr = Math.max(3, 5.5 * s.S);
    s.disc(mx, my, mr, mr, (dx, dy, d) => {
      const inner = (dx + 0.38) * (dx + 0.38) + (dy - 0.18) * (dy - 0.18);
      if (inner < 0.72) return [gold, 0];
      return [gold, (1 - d * 0.45) * 0.78, AIRY];
    });
    // Slow-drifting sakura petals.
    const chars = ['*', '·', ',', '.'];
    for (let i = 0; i < 36; i++) {
      const fall = 0.28 + hash(i, 303) * 0.32;
      const y = wrap(hash(i, 304) * s.rows + s.t * fall, s.rows);
      const sway = Math.sin(s.t * 0.7 + i * 1.3) * 2.4;
      const x = wrap(hash(i, 305) * s.cols - s.t * 0.22 + sway, s.cols);
      const col = i % 3 === 0 ? love : i % 2 === 0 ? rose : iris;
      s.glyph(x, y, col, 0.45 + hash(i, 306) * 0.45, chars[i % chars.length]);
    }
  },
};

SCENES['nordic-aurora'] = {
  backdrop: (ctx, w, h) => paintBackdrop(ctx, w, h, ['#1b1f27', '#242933', '#2e3440'], {
    bands: [[0.15, 0.45, 'rgba(136,192,208,0.18)'], [1, 0.76, 'rgba(163,190,140,0.14)'], [0, 0.18, 'rgba(20,24,32,0.55)']],
    line: 'rgba(136,192,208,0.08)',
    dots: 'rgba(216,222,233,0.22)',
  }),
  draw(s) {
    const frost = [136, 192, 208];
    const green = [163, 190, 140];
    const purple = [180, 142, 173];
    const pine = [46, 52, 64];
    // Slow sine-wave aurora curtains across the upper third.
    for (let c = 0; c < s.cols; c++) {
      const wave1 = Math.sin(c * 0.09 + s.t * 0.35) * 3.2 + Math.cos(c * 0.04 - s.t * 0.2) * 2.0;
      const baseR = Math.round(s.rows * 0.24 + wave1);
      const col = mix(frost, c % 2 ? green : purple, 0.5 + 0.5 * Math.sin(c * 0.06 + s.t * 0.25));
      for (let h = 0; h < 6; h++) {
        const alpha = (1 - h / 6) * 0.46;
        s.tile(c, baseR - h, col, alpha, AIRY);
      }
    }
    // Minimal dark pine silhouettes along the bottom edge.
    for (let i = 0; i < 14; i++) {
      const tx = Math.round((0.06 + i * 0.068) * s.cols);
      const th = Math.max(3, Math.round((4 + (i % 3) * 2) * s.S));
      for (let r = 0; r < th; r++) {
        const half = Math.floor((r / th) * 2.5 * s.S);
        for (let dx = -half; dx <= half; dx++) s.tile(tx + dx, s.rows - th + r, pine, 0.82);
      }
    }
  },
};

SCENES['amber-crt'] = {
  backdrop: (ctx, w, h) => paintBackdrop(ctx, w, h, ['#0d0b08', '#14110c', '#1c160e'], {
    bands: [[0.14, 0.36, 'rgba(255,176,0,0.14)'], [1, 0.82, 'rgba(255,140,0,0.12)'], [0, 0.18, 'rgba(8,6,4,0.65)']],
    line: 'rgba(255,176,0,0.09)',
    dots: 'rgba(255,196,77,0.22)',
  }),
  draw(s) {
    const amber = [255, 176, 0];
    const dimAmber = [180, 118, 20];
    const hexChars = '0123456789ABCDEF';
    // Slow-scrolling phosphor hex telemetry columns on the far left and right margins.
    const cols = [2, 5, Math.max(8, s.cols - 6), Math.max(10, s.cols - 3)];
    const tick = Math.floor(s.t * 2);
    cols.forEach((c, ci) => {
      for (let r = 2; r < s.rows - 2; r += 2) {
        const idx = Math.floor(hash(c + ci, r + tick * 0.25) * 16);
        const pulse = 0.22 + 0.38 * Math.abs(Math.sin(s.t * 0.4 + r * 0.2 + ci));
        s.glyph(c, r, r % 6 === 0 ? amber : dimAmber, pulse, hexChars[idx]);
      }
    });
    // Subtle corner CRT crosshairs.
    for (const [cx, cy] of [[4, 3], [s.cols - 5, 3], [4, s.rows - 4], [s.cols - 5, s.rows - 4]]) {
      s.glyph(cx, cy, amber, 0.55, '+');
    }
  },
};

SCENES['e-ink-study'] = {
  backdrop: (ctx, w, h) => paintBackdrop(ctx, w, h, ['#f5f0e6', '#EFE9DC', '#e6decb'], {
    bands: [[0.16, 0.4, 'rgba(140,74,50,0.08)'], [1, 0.8, 'rgba(92,110,88,0.08)'], [0, 0.16, 'rgba(180,165,145,0.18)']],
    line: 'rgba(44,34,30,0.06)',
    dots: 'rgba(44,34,30,0.14)',
  }),
  draw(s) {
    const ink = [62, 48, 42];
    const sage = [96, 118, 92];
    const terra = [140, 74, 50];
    // Quiet floating dust motes over warm paper.
    for (let i = 0; i < 22; i++) {
      const x = wrap(hash(i, 401) * s.cols + Math.sin(s.t * 0.2 + i) * 1.5, s.cols);
      const y = wrap(hash(i, 402) * s.rows - s.t * 0.08, s.rows);
      s.glyph(x, y, ink, 0.25, '·');
    }
    // Minimal stationary ink-wash bonsai silhouette in the lower-right corner.
    const bx = Math.round(s.cols * 0.84), by = Math.round(s.rows * 0.78);
    s.disc(bx, by - 4 * s.S, Math.max(2, 4.5 * s.S), Math.max(1.5, 2.6 * s.S), (_dx, _dy, d) => [sage, (1 - d * 0.4) * 0.52, AIRY]);
    s.disc(bx + 3 * s.S, by - 2.5 * s.S, Math.max(1.5, 3.2 * s.S), Math.max(1.2, 2.0 * s.S), (_dx, _dy, d) => [sage, (1 - d * 0.4) * 0.46, AIRY]);
    for (let r = 0; r < Math.max(2, Math.round(4 * s.S)); r++) s.tile(bx, by - r, ink, 0.55);
    for (let c = -3; c <= 3; c++) s.tile(bx + c, by + 1, terra, 0.62);
  },
};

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
