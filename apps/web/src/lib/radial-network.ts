import { drawParticles, type CopyBounds } from './cube-particles';

const { PI, cos, sin, min, max, floor, abs } = Math;
const deg = PI / 180;
const secondsPerTurn = 120;
// Radius, direction, initial angle in degrees, and highlight color.
const outerRings = [
  [530, -1, 25, 'ivory'],
  [573, 1, -17, 'ruby'],
  [612, -1, 4, 'ivory'],
  [652, 1, 34, 'ivory'],
  [694, -1, -10, 'ruby'],
] as const;

type Point = [number, number];
type Tone = 'open' | 'white' | 'ruby';
type Palette = { ruby: string; highlight: string; ivory: string; silver: string; black: string; font: string };
type Vertex = { point: Point; size: number; tone: Tone };
type Wire = { path: [Point, Point, Point, Point]; tone: Tone; width: number };
type Branch = { hub: Vertex; stem: Wire; root: Vertex; leaves: Vertex[]; links: Wire[]; angle: number; offset: number };

function random(i: number) {
  const f = sin(i * 145.12 + 1.725) * 43856.123;
  return f - floor(f);
}
function point(angle: number, r: number): Point {
  return [r * sin(deg * angle), -r * cos(deg * angle)];
}
function wire(a: number, b: number, r0: number, r1: number, tone: Tone, width: number): Wire {
  const dr = (r1 - r0) * 0.66;
  return { path: [point(a, r0), point(a, r0 + dr), point(b, r1 - dr), point(b, r1)], tone, width };
}
function pulse(u: number) {
  return abs(u) < 1 ? cos((u * PI) / 2) ** 2 : 0;
}

function along([a, b, c, d]: Wire['path'], t: number): Point {
  const v = 1 - t;
  return [
    v * v * v * a[0] + 3 * v * v * t * b[0] + 3 * v * t * t * c[0] + t * t * t * d[0],
    v * v * v * a[1] + 3 * v * v * t * b[1] + 3 * v * t * t * c[1] + t * t * t * d[1],
  ];
}

// Start and end angles in degrees, distance from the center, hub size,
// length of the branches, hub color, and number of concentric leaf rows.
type Sector = [start: number, end: number, radius: number, size: number, length: number, tone: Tone, rows: number];
// One half of the wheel. Leave the same one-degree spacing at the join
// as between adjacent sectors, so the two copies meet without overlapping.
const sectors: Sector[] = [
  [-88, -73, 425, 21, 48, 'ruby', 3],
  [-72, -61, 410, 15, 58, 'open', 3],
  [-60, -53, 405, 7, 57, 'open', 2],
  [-52, -47, 455, 4, 35, 'ruby', 2],
  [-46, -34, 427, 21, 56, 'white', 3],
  [-33, -25, 435, 15, 52, 'open', 2],
  [-24, -18, 409, 6, 66, 'open', 2],
  [-17, -9, 421, 8, 60, 'white', 3],
  [-8, -5, 433, 11, 48, 'white', 3],
  [-4, 2, 433, 13, 48, 'open', 2],
  [3, 8, 436, 9, 48, 'ruby', 2],
  [9, 16, 545, 14, 43, 'open', 2],
  [17, 19, 528, 4, 61, 'ruby', 2],
  [20, 26, 487, 7, 57, 'ruby', 3],
  [27, 32, 421, 6, 58, 'open', 2],
  [33, 48, 441, 23, 51, 'ruby', 3],
  [49, 55, 424, 10, 55, 'ruby', 3],
  [56, 66, 416, 16, 46, 'open', 3],
  [67, 72, 407, 8, 60, 'open', 2],
  [73, 82, 423, 18, 41, 'white', 2],
  [83, 91, 413, 17, 52, 'white', 3],
];
const secondary: Sector[] = [
  [84, 89, 373, 4, 24, 'open', 1],
  [-85, -81, 375, 5, 16, 'white', 1],
  [-71, -67, 369, 4, 21, 'ruby', 1],
  [-55, -50, 376, 4, 24, 'open', 2],
  [-49, -46, 351, 3, 18, 'white', 1],
  [-37, -32, 354, 6, 21, 'white', 2],
  [-30, -24, 369, 7, 28, 'open', 2],
  [-19, -14, 358, 4, 25, 'open', 1],
  [-6, -2, 366, 3, 21, 'white', 1],
  [1, 3, 369, 5, 15, 'ruby', 1],
  [7, 13, 445, 5, 39, 'open', 2],
  [14, 19, 452, 6, 34, 'open', 3],
  [7, 17, 506, 4, 18, 'white', 1],
  [8, 17, 373, 5, 22, 'open', 1],
  [18, 23, 412, 6, 27, 'ruby', 2],
  [25, 31, 361, 5, 23, 'white', 2],
  [32, 37, 375, 6, 24, 'open', 1],
  [43, 46, 371, 4, 16, 'ruby', 1],
  [57, 60, 374, 4, 21, 'open', 1],
  [63, 68, 361, 4, 24, 'white', 1],
  [78, 82, 365, 5, 23, 'white', 1],
];
// Build the tree once. Only the camera and the pulses change over time.
const branches: Branch[] = [];
for (const [left, right, radius, weight, length, tone, rows] of [...sectors, ...secondary]) {
  const pieces = weight < 12 ? Math.round((right - left) / 1.8) : 1;
  for (let j = 0; j < pieces; j++) {
    const index = branches.length;
    const start = left + ((right - left) * j) / pieces;
    const end = left + ((right - left) * (j + 1)) / pieces;
    const a = (start + end) / 2;
    const hubRadius = radius + (pieces === 1 ? 0 : 9 * cos(j * 2.4));
    const size = pieces === 1 ? weight : weight * (0.37 + 0.65 * random(index));
    const rootRadius = radius < 390 ? radius - 10 : radius > 500 ? 459 : 363 + 4 * cos(a * 0.31);
    const rootTone = index % 7 === 0 ? 'ruby' : index % 4 === 1 ? 'white' : 'open';
    const hubTone = pieces > 1 && j % 2 === 1 ? 'open' : tone;
    const leaves: Vertex[] = [],
      links: Wire[] = [];
    for (let row = 0; row < rows; row++) {
      const r = radius + length + 10 * row;
      const n = max(1, Math.round(((end - start) * deg * r) / 9.25));
      for (let l = 0; l < n; l++) {
        const seed = index * 311 + row * 89 + l;
        const leafA = start + ((end - start) * (l + 0.5 + 0.24 * (row % 2))) / n;
        const q = random(seed);
        const leafTone = q > 0.94 ? 'ruby' : q < 0.062 ? 'white' : 'open';
        leaves.push({ point: point(leafA, r), tone: leafTone, size: 2.62 + random(seed + 41) * 0.7 });
        links.push(wire(a, leafA, hubRadius, r, leafTone, 0.74 + 0.81 * random(seed + 208)));
      }
    }
    const baseA = a + (pieces > 1 ? 1.04 : 4) * (random(index + 55) - 0.5);
    branches.push({
      root: { point: point(baseA, rootRadius), size: 2 + 1.35 * random(index), tone: rootTone },
      hub: { point: point(a, hubRadius), size, tone: hubTone },
      stem: wire(baseA, a, rootRadius, hubRadius, hubTone, 1.15),
      leaves,
      links,
      angle: a * deg,
      offset: (baseA + 90) / 180 + random(index + 506) * 0.042,
    });
  }
}

export function drawArc(
  ctx: CanvasRenderingContext2D,
  time: number,
  width: number,
  height: number,
  palette: Palette,
  { artHeight, copy }: { artHeight: number; copy: CopyBounds[] },
) {
  const { ruby, highlight, silver, ivory, black, font } = palette;
  // The canvas spans the whole hero. A shorter slot puts the wheel below the copy.
  const stacked = artHeight < height;
  const scale = min(artHeight / (stacked ? 606 : 622), width / (stacked ? 634 : 1400));
  if (!scale) return;
  const cx = width * (stacked ? 0.5 : 0.753),
    cy = height - artHeight + artHeight * (stacked ? 0.485 : 0.497);
  const yaw = 0.922 + 0.035 * sin(time * 0.17);
  drawParticles(ctx, time, width, height, palette, { cx, cy, scale, yaw, copy });

  // Anchor the diameter to the viewport edge. On small screens the network
  // sits below the install command, while the particles still span the hero.
  const zoom = stacked ? artHeight / 1110 : min(width / (width <= 860 ? 1660 : 1550), artHeight / 786);
  ctx.save();
  ctx.translate(width, height - artHeight * (stacked ? 0.44 : 0.5));
  ctx.scale(zoom, zoom);
  ctx.rotate(-PI / 2);
  ctx.lineCap = 'round';

  function arc(r: number, from: number, to: number, color: string | CanvasGradient, alpha: number, w: number) {
    ctx.strokeStyle = color;
    ctx.lineWidth = w;
    ctx.globalAlpha = alpha;
    ctx.beginPath();
    ctx.arc(0, 0, r, (from - 90) * deg, (to - 90) * deg);
    ctx.stroke();
  }
  function light([x, y]: Point, r: number, color: string, alpha: number) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, color);
    g.addColorStop(0.24, color);
    g.addColorStop(1, 'transparent');
    ctx.globalAlpha = alpha;
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
  }
  function dot([x, y]: Point, r: number, color: string, alpha = 1) {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, 2 * PI);
    ctx.globalAlpha = alpha;
    ctx.fillStyle = color;
    ctx.fill();
  }
  function vertex({ point: p, size, tone }: Vertex, energy = 0) {
    const [x, y] = p;
    const r = size * (1 + 0.056 * energy);
    const col = tone === 'ruby' ? ruby : ivory;
    if (r > 6) light(p, r * 2.52, col, tone === 'open' ? 0.24 : tone === 'ruby' ? 0.66 : 0.48);
    if (energy > 0.015) light(p, r + (size < 4 ? 9 : 16), ruby, energy * 0.58);
    ctx.globalAlpha = 1;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, 2 * PI);
    ctx.fillStyle = tone === 'open' ? black : col;
    ctx.fill();
    if (tone === 'open') {
      ctx.lineWidth = max(r > 4 ? 1.52 : 1.27, 0.45 / zoom);
      ctx.strokeStyle = ivory;
      ctx.stroke();
    }
    if (energy > 0) {
      if (r > 7) {
        ctx.strokeStyle = highlight;
        ctx.lineWidth = 1.5;
        ctx.globalAlpha = energy;
        ctx.beginPath();
        ctx.arc(x, y, r + 4 * (1 - energy), 0, 2 * PI);
        ctx.stroke();
      }
      if (tone !== 'white') dot(p, r > 7 ? r * 0.24 : r, ruby, energy * 0.95);
    }
    if (tone === 'ruby') light(p, r * 0.96, highlight, 0.37);
  }
  function trace({ path: [a, b, c, d], tone, width: w }: Wire) {
    ctx.beginPath();
    ctx.moveTo(...a);
    ctx.bezierCurveTo(...b, ...c, ...d);
    ctx.globalAlpha = tone === 'ruby' ? 0.85 : tone === 'white' ? 0.72 : 0.62;
    ctx.strokeStyle = tone === 'ruby' ? ruby : tone === 'white' ? ivory : silver;
    ctx.lineWidth = max(w, 0.38 / zoom);
    ctx.stroke();
  }
  function travel(wire: Wire, progress: number) {
    const head = along(wire.path, progress);
    const power = min(1, progress * 6, (1 - progress) * 6);
    ctx.beginPath();
    for (let i = 0; i <= 12; i++) ctx.lineTo(...along(wire.path, max(0, progress - 0.52 + (i * 0.52) / 12)));
    ctx.globalAlpha = power * 0.94;
    ctx.lineWidth = 2.3;
    ctx.strokeStyle = ruby;
    ctx.stroke();
    light(head, 15, ruby, 0.52 * power);
    dot(head, 2.45, highlight, power);
    dot(head, 1.25, ivory, power);
  }

  arc(365, -92, 92, silver, 0.55, 1.14);
  arc(489, -92, 92, silver, 0.42, 1.14);

  // Match the linear speed of the wheel at the hubs. Adjacent rings turn
  // in opposite directions and wider rings take longer to make a revolution.
  const rotation = (time / secondsPerTurn) * 2 * PI;
  const distance = rotation * 430;
  const edge = ctx.createLinearGradient(-506, 0, 506, 0);
  edge.addColorStop(0, 'transparent');
  edge.addColorStop(0.11, silver);
  edge.addColorStop(0.89, silver);
  edge.addColorStop(1, 'transparent');
  const pitch = 36;
  for (const [r, direction, phase, accent] of outerRings) {
    const limit = Math.asin(506 / r) / deg;
    const offset = phase + (direction * distance) / (r * deg);
    const first = Math.floor((-limit - offset) / pitch);
    const last = Math.floor((limit - offset) / pitch);
    for (let i = first; i <= last; i++) {
      const a = offset + i * pitch;
      const from = max(-limit, a + 0.85);
      const to = min(limit, a + pitch - 0.85);
      if (from < to) arc(r, from, to, edge, 0.48, max(1.22, 0.5 / zoom));
      const power = min(1, (limit - abs(a)) / 10);
      if (power <= 0) continue;

      // A short glint at each gap makes the direction visible on thin lines.
      const head = a - direction;
      const lit = i % 2 === 0;
      const color = lit ? palette[accent] : ivory;
      const step = direction * (lit ? 0.66 : 0.23);
      for (let j = 0; j < 12; j++) {
        const tail = head - step * j;
        const alpha = power * (lit ? 0.94 : 0.58) * (1 - j / 12);
        arc(r, min(tail, tail - step), max(tail, tail - step), color, alpha, lit ? 1.95 : 1.65);
      }
      // Fine graduations ride on every other ring.
      if (direction > 0) {
        ctx.beginPath();
        for (let k = 0; k < 8; k++) {
          const tick = a + 1.5 + k * 0.78;
          ctx.moveTo(...point(tick, r - 1));
          ctx.lineTo(...point(tick, r - (k % 4 === 0 ? 9 : 5)));
        }
        ctx.strokeStyle = silver;
        ctx.lineWidth = 1.35;
        ctx.globalAlpha = 0.66 * power;
        ctx.stroke();
      }
      const p = point(head, r);
      if (lit) {
        light(p, 15, color, 0.36 * power);
        dot(p, 3, color, power);
        dot(p, 1.35, ivory, power);
      } else {
        dot(p, 1.65, silver, power);
      }
    }
  }

  // The luminous inner rim runs counter to the network.
  ctx.save();
  ctx.rotate(-distance / 305);
  for (const start of [-136, 44]) {
    for (let n = 17; n > 0; n--) arc(305, start, start + 176, ivory, 0.182 * Math.exp(-n * 0.31), 3 + n * 2.6);
    arc(305, start, start + 176, ivory, 1, 3.8);
    arc(317, start, start + 10, ruby, 0.82, 2.3);
    arc(317, start + 11.2, start + 12.4, ruby, 0.82, 2.3);
  }
  ctx.restore();

  const cycle = (time + 4.34) / 11.8;
  const angle = (cycle % 1) * 180 - 90;
  for (const turn of [rotation, rotation + PI]) {
    ctx.save();
    ctx.rotate(turn);
    // Allow room for the widest branches and the glow as they enter the frame.
    const visible = branches.filter((branch) => cos(turn + branch.angle) > -0.25);

    for (const [symbol, a] of [
      ['01', -59],
      ['{ }', -21],
      ['</>', 19],
      ['10', 62],
    ] as const) {
      ctx.save();
      ctx.rotate(a * deg);
      ctx.font = '14px ' + font;
      ctx.fillStyle = ivory;
      ctx.globalAlpha = 0.85;
      ctx.translate(0, -282);
      if (a < 0) ctx.rotate(PI);
      ctx.fillText(symbol, 0, 0);
      ctx.restore();
    }
    for (const group of visible) {
      trace(group.stem);
      for (const link of group.links) trace(link);
    }

    // Each pulse passes seamlessly into the other half after 180 degrees.
    for (let i = 0; i < 15; i++) {
      const a = angle - i * 1.18;
      arc(365, a, a + 1.2, ruby, 1 - i / 15, 2.3);
    }
    const cursor = point(angle, 365);
    light(cursor, 21, ruby, 0.6);
    dot(cursor, 3.3, highlight, 1);
    dot(cursor, 1.8, ivory, 1);
    for (const { root, hub, stem, links, leaves, offset } of visible) {
      const period = cycle - offset + 1.045;
      const signal = ((period % 1) - 0.045) * 12.5;

      const phase = (time * 0.092 + offset * 2.3) % 1;
      const active = hub.size > 9;
      if (active && signal > 0 && signal < 1) travel(stem, signal);
      const destination = (floor(offset * 31) + floor(period)) % links.length;
      if (signal > 1 && signal < 2) travel(links[destination], signal - 1);
      const target = phase * links.length;
      for (let i = 0; i < leaves.length; i++) {
        const flash = active ? 0.63 * pulse(min(abs(i - target), links.length - abs(i - target)) / 2) : 0;
        const spread = abs(destination - i);
        const propagation = pulse((signal - 2 - spread * 0.086) * 2.5) * max(0, 1 - spread / 7);
        vertex(leaves[i], max(flash, propagation));
      }
      vertex(root, pulse(signal * 2));
      vertex(hub, pulse((signal - 1) * 1.7));
    }
    ctx.restore();
  }
  ctx.restore();
}
