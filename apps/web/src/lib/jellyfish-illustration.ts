import { createJellyfishFrame } from './ascii-jellyfish';

const { sin, cos, PI } = Math;
const turn = 2 * PI;
const symbols = '.:+*=x#.01+/{}';
// Fixed seeds keep the same points lit while the surface moves underneath them.
const values = Float32Array.from({ length: 2048 }, (_, seed) => {
  const n = sin(seed * 127.1) * 43758.5453;
  return n - Math.floor(n);
});
const noise = (seed: number) => values[seed % values.length];

export function drawJellyfish(
  ctx: CanvasRenderingContext2D, time: number, width: number, height: number,
  { ruby, highlight, ivory, font }: { ruby: string; highlight: string; ivory: string; font: string },
) {
  const cells = createJellyfishFrame(time, width, height);
  ctx.font = `${width < 600 ? 7 : 9}px ${font}`;

  for (const cell of cells) {
    ctx.fillStyle = cell.light > .72 ? ivory : cell.light > .38 ? highlight : ruby;
    ctx.globalAlpha = .04 + cell.light * .08;
    ctx.fillText(cell.glyph, cell.x, cell.y);
  }

  ctx.globalAlpha = 1;

  const compact = width <= 860;
  const scale = Math.min(height / 600, width / (compact ? 620 : 1240));
  const pulse = sin(time * 1.25);
  ctx.save();
  ctx.translate(width * (compact ? .56 : .765), height * .405);
  ctx.scale(scale, scale);
  ctx.globalCompositeOperation = 'lighter';
  ctx.font = `9px ${font}`;

  // Specks drift independently of the bell.
  for (let i = 1; i < 580; i++) {
    const x = noise(i) * 840 - 460;
    const y = ((noise(i + 620) * 640 - time * (2 + i % 5)) % 640 + 640) % 640 - 260;
    ctx.fillStyle = i % 5 ? ruby : highlight;
    ctx.globalAlpha = .18 + noise(i + 1400) * .65;
    if (i % 6) ctx.fillRect(x, y, 1.25, 1.25);
    else ctx.fillText(i % 4 ? '+' : 'x', x, y);
  }

  ctx.translate(7 * sin(time * .4), 8 * sin(time * .58) - pulse * 3);
  ctx.rotate(.44 + .035 * sin(time * .5));
  const radius = 182 + pulse * 7;

  function point(x: number, y: number, light: number, seed: number) {
    const value = noise(seed);
    ctx.globalAlpha = Math.min(1, light * (.42 + value * .8));
    ctx.fillStyle = value > .97 ? ivory : value > .7 ? highlight : ruby;
    if (value < .69) ctx.fillRect(x, y, 1.5, 1.5);
    else ctx.fillText(symbols[seed % symbols.length], x, y);
  }

  // Outer threads trail the rim. The inner arms use a wider, pleated ribbon.
  for (let i = 0; i < 44; i++) {
    const arm = i < 5;
    const phase = i * 2.4;
    const origin = (arm ? 70 : radius - 10) * cos(phase);
    const length = (arm ? 185 : 246) + noise(71 + i) * 156;
    const curl = time * .82 + phase;
    const brightness = .4 + .6 * noise(i + 51);
    ctx.beginPath();
    for (let j = 0; j <= 135; j++) {
      const t = j / 135;
      const wave = sin(t * 9 - curl) * (16 + i % 18) + 9 * cos(t * 18 - curl);
      const x = origin * (1 - t * .27) + wave * sin(t * 2) - 112 * t * t + 16 * sin(10 * t - time * .6) * t;
      const y = 31 * sin(phase) + length * t + 10 * t * sin(curl + t * 15);
      ctx.lineTo(x, y);
      const fade = (1 - t * t) * brightness;
      if (arm) {
        const fold = 16 * sin(32 * t - time + phase) + 7 * sin(71 * t + phase);
        for (let k = -3; k <= 3; k++) {
          point(x + (fold + k * 3) * (1 - t), y + k * sin(24 * t) * 3, fade, 7 * j + k + i * 1000 + 4);
        }
      } else {
        point(x, y, fade, i * 136 + j);
      }
    }
    const thread = ctx.createLinearGradient(0, 0, 0, length);
    thread.addColorStop(0, i % 5 ? ruby : highlight);
    thread.addColorStop(1, 'transparent');
    ctx.strokeStyle = thread;
    ctx.lineWidth = .85;
    ctx.globalAlpha = .35 + noise(i) * .6;
    ctx.stroke();
  }

  // Project rings of the translucent dome, tightening them into a scalloped lip.
  const depth = 157 - pulse * 5;
  const glow = ctx.createRadialGradient(15, -96, 0, 15, -96, 142);
  glow.addColorStop(0, ruby);
  glow.addColorStop(1, 'transparent');
  ctx.fillStyle = glow;
  ctx.globalAlpha = .14;
  ctx.fillRect(-127, -238, 284, 284);
  for (let ring = 1; ring <= 58; ring++) {
    const t = ring / 58;
    const latitude = t * PI / 2;
    const r = sin(latitude);
    const rim = t ** 8;
    const count = Math.ceil(218 * r);
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      const a = (i + .5 * (ring % 2)) / count * turn;
      const rib = cos(a * 16 + r * 2);
      const x = (radius + rib * 4 * r) * r * cos(a);
      const y = -depth * cos(latitude) + 37 * r * sin(a) + rim * (rib * 8 + 4 * sin(a * 32 + time));
      const light = .38 + .45 * sin(a + .4) + .25 * rib + .5 * (1 - t) + rim;
      if (ring >= 54) ctx.lineTo(x, y);
      point(x, y, Math.max(.12, light), ring * 256 + i);
    }
    if (ring >= 54) {
      ctx.closePath();
      ctx.globalAlpha = ring === 58 ? .92 : .32;
      ctx.strokeStyle = ring === 58 ? highlight : ruby;
      ctx.stroke();
    }
  }
  ctx.restore();
}
