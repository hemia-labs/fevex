import { drawParticles, type CopyBounds } from './cube-particles';

const { abs, cos, min, max, PI, sin } = Math;
type Point = [number, number];
type Vertex = [number, number, number];
type Palette = {
  ruby: string; highlight: string; ivory: string; silver: string; black: string; font: string;
};

// A transmission starts in a floor cell, enters the lowest vertex directly
// above it and follows six adjacent edges. Stagger the turns between layers.
const inputs: Point[] = [
  [-5, 8], [1, -7], [-6, -4], [-9, 2], [4, -2], [8, 2], [-1, -4], [7, -7], [1, -1],
];
const interval = 1.1;
const tailSeconds = .86;
const routes = inputs.map(([i, j], index) => {
  const x = Math.round(i / 4.5), z = Math.round(j / 4.5);
  const dx = x > 0 ? -1 : 1, dz = z < 0 ? 1 : -1;
  const path: Vertex[] = [[x, 2, z]];
  const turns = index % 2 ? [2, 4] : [1, 5];
  for (let step = 0; step < 6; step++) {
    const [a, b, c] = path[step];
    if (step === turns[0]) path.push([a + dx, b, c]);
    else if (step === turns[1]) path.push([a, b, c + dz]);
    else path.push([a, b - 1, c]);
  }
  return { i, j, path, offset: (index * 4 % inputs.length) * interval };
});

// Cache which input drives each digit. A wave of bits spreads across the
// floor as the associated input lights up, then settles back to its seed.
const markers: Point[] = [[5, 5], [8, -3], [0, 3], [6, 9], [-8, 6], [2, 7], [-4, 1], [-3, 5], [-3, -8]];
const cells = Array.from({ length: 25 * 25 }, (_, id) => {
  const i = id % 25 - 12, j = Math.floor(id / 25) - 12;
  const distances = inputs.map(([x, z]) => Math.hypot(i - x, j - z));
  const distance = min(...distances);
  const seed = ((i + 12) * 191 + (j + 12) * 733) % 97 / 97;
  const marker = !distance || markers.some(([x, z]) => i === x && j === z);
  return { i, j, seed, marker, distance, source: distances.indexOf(distance) };
});

function mix(a: Point, b: Point, t: number): Point {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

function envelope(t: number) {
  return abs(t) < 1 ? cos(t * PI / 2) ** 2 : 0;
}

export function drawCube(
  ctx: CanvasRenderingContext2D, time: number, width: number, height: number,
  palette: Palette, { artHeight, copy }: { artHeight: number; copy: CopyBounds[] },
) {
  const { ruby, highlight, ivory, silver, black, font } = palette;
  const mobile = width <= 860;
  const scale = min(artHeight / (mobile ? 606 : 622), width / (mobile ? 634 : 1400));
  if (!scale) return;
  const cx = width * (mobile ? .5 : .753);
  const cy = height - artHeight + artHeight * (mobile ? .485 : .497);
  const yaw = .922 + .035 * sin(time * .17);
  const lift = 4 * sin(time * .46);
  const c = cos(yaw), s = sin(yaw);

  drawParticles(ctx, time, width, height, palette, { cx, cy, scale, yaw, copy });
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(scale, scale);
  ctx.lineCap = 'round';
  ctx.globalCompositeOperation = 'lighter';

  function project(x: number, y: number, z: number): Point {
    const perspective = 1840 / (1840 - (z * c - x * s));
    return [(x * c + z * s) * perspective, (y + 724) * perspective - 724];
  }
  const floor = (i: number, j: number) => project(i * 16, 109, j * 16);
  const node = (x: number, y: number, z: number) => project(x * 40, -156 + lift + y * 40, z * 40);

  function line(a: Point, b: Point, color: string, alpha: number, weight = .6) {
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = color;
    ctx.lineWidth = weight;
    ctx.beginPath();
    ctx.moveTo(...a);
    ctx.lineTo(...b);
    ctx.stroke();
  }
  function dot([x, y]: Point, radius: number, color: string, alpha: number) {
    ctx.globalAlpha = alpha;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, 2 * PI);
    ctx.fill();
  }
  function glow([x, y]: Point, radius: number, color: string, alpha: number) {
    const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
    gradient.addColorStop(0, color);
    gradient.addColorStop(.13, color);
    gradient.addColorStop(1, 'transparent');
    ctx.globalAlpha = alpha;
    ctx.fillStyle = gradient;
    ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  }
  function glint(p: Point, r: number, alpha: number) {
    const [x, y] = p;
    glow(p, 12 * r, ivory, alpha * .26);
    glow(p, 4 * r, ivory, alpha * .65);
    line([x - 7 * r, y], [x + 7 * r, y], ivory, alpha * .6, .5);
    line([x, y - 9 * r], [x, y + 9 * r], ivory, alpha * .7, .55);
    dot(p, r * 1.6, ivory, alpha);
  }

  const ages = routes.map(({ offset }) => (time + offset + .95) % (routes.length * interval));
  ctx.save();
  ctx.translate(0, 103);
  ctx.scale(1, .43);
  glow([0, 0], 214, silver, .13);
  ctx.restore();
  const limit = 12.5;
  for (let j = -limit; j <= limit; j++) {
    const edge = abs(j) === limit;
    line(floor(-limit, j), floor(limit, j), silver, edge ? .8 : .49, edge ? .82 : .5);
    line(floor(j, -limit), floor(j, limit), silver, edge ? .8 : .49, edge ? .82 : .5);
  }

  ctx.font = `10px ${font}`;
  for (const { i, j, marker, seed, source, distance } of cells) {
    const [x, y] = floor(i, j);
    const strength = distance === 0 ? envelope((ages[source] - 1.2) / 1.2) : 0;
    if (marker) {
      ctx.beginPath();
      ctx.moveTo(...floor(i - .48, j - .48));
      ctx.lineTo(...floor(i + .48, j - .48));
      ctx.lineTo(...floor(i + .48, j + .48));
      ctx.lineTo(...floor(i - .48, j + .48));
      ctx.globalAlpha = .85 * (1 - strength);
      ctx.fillStyle = ivory;
      ctx.fill();
      if (strength) {
        ctx.globalAlpha = strength;
        ctx.fillStyle = ruby;
        ctx.fill();
        glow([x, y], 22, ruby, .35 * strength);
      }
    }
    const wave = !marker && seed > .62 ? envelope((ages[source] - .91 - distance * .19) / .73) : 0;
    const bit = seed > .92 ? '1' : '0';
    const q = (y + 724) / (109 + 724);
    ctx.save();
    ctx.translate(x, y);
    ctx.transform(.84 * q, -.31 * q, .24 * q, .79 * q, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = marker ? black : silver;
    ctx.globalAlpha = marker ? 1 : (.45 + .48 * seed) * (1 - wave);
    ctx.fillText(marker ? '1' : bit, 0, 0);
    if (wave || strength) {
      ctx.fillStyle = marker ? ivory : highlight;
      ctx.globalAlpha = strength || wave * .83;
      ctx.fillText(marker || bit === '0' ? '1' : '0', 0, 0);
    }
    ctx.restore();
  }

  // Fine silver strands between the floor and the bottom face.
  for (let i = 0; i < 125; i++) {
    const u = ((i * 73 % 127) / 126 - .5) * 4, v = ((i * 31 % 129) / 128 - .5) * 4;
    const from = floor(u * 5.1, v * 5.1), to = node(u, 2, v);
    const pulse = (.5 + .5 * cos(i * 3.92 - .7 * time)) ** 4;
    line(from, to, silver, .085 + .2 * pulse, .5);
    if (i % 5 === 1) {
      const f = (i * .37 + .16 * time) % 1;
      line(mix(from, to, f), mix(from, to, max(0, f - .18)), ivory, .26 * sin(PI * f), .74);
    }
  }

  // Draw each grid line once. The interior is dotted to preserve depth.
  for (let i = -2; i <= 2; i++) {
    for (let j = -2; j <= 2; j++) {
      const edge = abs(i) === 2 && abs(j) === 2;
      const face = abs(i) === 2 || abs(j) === 2;
      const alpha = edge ? .95 : face ? .52 : .23;
      const weight = edge ? .94 : face ? .62 : .53;
      if (!face) ctx.setLineDash([1, 2.7]);
      line(node(-2, i, j), node(2, i, j), silver, alpha * (j === -2 && i !== -2 ? .58 : 1), weight);
      line(node(i, -2, j), node(i, 2, j), silver, alpha * (i === 2 && j === -2 ? .53 : 1), weight);
      line(node(i, j, -2), node(i, j, 2), silver, alpha * (i === 2 && j !== -2 ? .58 : 1), weight);
      if (!face) ctx.setLineDash([]);
      for (let k = -2; k <= 2; k++) {
        const p = node(i, k, j);
        const front = i === -2 || j === 2;
        const shimmer = (.5 + .5 * sin(time * .85 + i * 2.278 + j * 3.92 + k * 2.24)) ** 4;
        if (front) glint(p, .68 * (1 + shimmer), .78 * shimmer);
        dot(p, front ? .98 + shimmer : .7, ivory, (front || k === -2 ? .78 : .31) + .2 * shimmer);
      }
    }
  }
  const corner = node(-2, 2, 2);
  glow(corner, 39, silver, .15);
  glint(corner, 1.45, .97);

  // The head and tail use the same clock as the floor. Keep the tail on
  // each edge it crosses, including through the right-angle turns.
  routes.forEach(({ i, j, path }, index) => {
    const age = ages[index];
    let from = floor(i, j);
    let departure = .42;
    for (const [step, vertex] of path.entries()) {
      if (age < departure) break;
      const to = node(...vertex);
      const duration = step === 0 ? 1.8 : .48;
      const arrival = departure + duration;
      const progress = (age - departure) / duration;
      const hit = envelope((age - arrival) / .46);
      if (hit) {
        glow(to, 21, ruby, .52 * hit);
        glow(to, 8, ruby, .91 * hit);
        dot(to, 2.5, highlight, hit);
      }
      if (age < arrival + tailSeconds) {
        const head = mix(from, to, min(1, progress));
        const tail = progress - tailSeconds / duration;
        // Clip the stroke to this edge, keeping the gradient continuous around corners.
        const gradient = ctx.createLinearGradient(...mix(from, to, tail), ...mix(from, to, progress));
        gradient.addColorStop(0, 'transparent');
        gradient.addColorStop(.55, ruby);
        gradient.addColorStop(1, highlight);
        ctx.strokeStyle = gradient;
        ctx.lineWidth = 1.24;
        ctx.globalAlpha = .92;
        ctx.beginPath();
        ctx.moveTo(...mix(from, to, max(0, tail)));
        ctx.lineTo(...head);
        ctx.stroke();
        if (progress < 1) {
          const power = min(1, (age - .42) / .27, step === path.length - 1 ? (arrival - age) / .2 : 1);
          glow(head, 16, ruby, .64 * power);
          dot(head, 2, highlight, power);
          dot(head, 1.1, ivory, power);
        }
      }
      from = to;
      departure = arrival;
    }
  });
  ctx.restore();
}
