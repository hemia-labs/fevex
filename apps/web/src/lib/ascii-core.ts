const { sin, cos, PI } = Math;
const turn = 2 * PI;
const glyphs = '01+:/#x<>{}*01=.-';
// Seeded grain keeps the same markings on each moving strand and on the still frame.
const grain = Float32Array.from({ length: 4096 }, (_, i) => {
  const n = sin(i * 127.1) * 43758.5453;
  return n - Math.floor(n);
});
const noise = (i: number) => grain[i % grain.length];

// Use fewer characters toward each pole to keep their spacing consistent.
const rings = Array.from({ length: 84 }, (_, i) => {
  const latitude = ((i + .5) / 84 - .5) * PI;
  const span = cos(latitude);
  const count = Math.ceil(250 * span);
  return { latitude, span, count, step: turn / count, offset: noise(i) };
});

export function drawCore(
  ctx: CanvasRenderingContext2D, seconds: number, width: number, height: number,
  { ruby, highlight, ivory, font }: { ruby: string; highlight: string; ivory: string; font: string },
) {
  const compact = width <= 860;
  const scale = Math.min(height / (compact ? 570 : 600), width / (compact ? 610 : 1270));
  const pulse = sin(seconds * 1.13);
  const time = seconds * .7;
  const radius = 209 + 10 * pulse;
  ctx.save();
  ctx.translate(width * (compact ? .5 : .748), height * (compact ? .48 : .49));
  ctx.scale(scale, scale);
  ctx.globalCompositeOperation = 'lighter';
  ctx.font = `10px ${font}`;

  // A sparse halo of symbols drifts in toward the surface.
  for (let i = 1; i < 845; i++) {
    const angle = noise(i) * turn + time * .04;
    const age = (noise(i + 1300) + time * (.04 + .05 * noise(i + 2400))) % 1;
    const distance = radius + (1 - age) * 210;
    const x = cos(angle) * distance;
    const y = sin(angle) * distance;
    ctx.fillStyle = i % 4 ? ruby : highlight;
    ctx.globalAlpha = sin(age * PI) * (.12 + .55 * noise(i + 700));
    if (i % 5) ctx.fillRect(x, y, 1.3, 1.3);
    else ctx.fillText(glyphs[i % glyphs.length], x, y);
  }

  const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, radius * .6);
  glow.addColorStop(0, ivory);
  glow.addColorStop(.08, highlight);
  glow.addColorStop(.26, ruby);
  glow.addColorStop(1, 'transparent');
  ctx.fillStyle = glow;
  ctx.globalAlpha = .37 + .06 * pulse;
  ctx.fillRect(-140, -140, 280, 280);

  const spark = ctx.createRadialGradient(0, 0, 0, 0, 0, 52 + 7 * pulse);
  spark.addColorStop(0, ivory);
  spark.addColorStop(.08, highlight);
  spark.addColorStop(.3, ruby);
  spark.addColorStop(1, 'transparent');
  ctx.fillStyle = spark;
  ctx.globalAlpha = .86;
  ctx.fillRect(-60, -60, 120, 120);
  ctx.rotate(-.55 + .13 * sin(time * .3));

  // The inner filaments carry pulses out from a small, rotating knot.
  for (let strand = 0; strand < 27; strand++) {
    const offset = noise(strand + 82);
    const azimuth = strand * 2.4 + time * .25;
    const flow = time * .19 + offset;
    ctx.beginPath();
    for (let i = 0; i <= 72; i++) {
      const t = i / 72;
      const a = t * turn * .44 + azimuth + .38 * sin(t * 5 - time * .64 + strand);
      const r = (3 + 158 * t ** 1.4) * (1 + pulse * .04);
      const x = r * cos(a);
      const y = r * sin(a) * (.42 + .58 * offset);
      const signal = (.5 + .5 * cos(turn * (t - flow))) ** 22;
      const strength = (1 - t) ** 1.4;
      ctx.lineTo(x, y);
      ctx.globalAlpha = (.23 + signal * .77) * strength;
      ctx.fillStyle = signal > .8 ? ivory : highlight;
      ctx.fillRect(x, y, 1.4, 1.4);
    }
    ctx.globalAlpha = .27;
    ctx.lineWidth = .6;
    ctx.strokeStyle = ruby;
    ctx.stroke();
  }

  // Tilt and project the shell so near-side glyphs have more separation.
  const tilt = .3 + .23 * cos(time * .25);
  const sinTilt = sin(tilt);
  const cosTilt = cos(tilt);
  for (let ring = 0; ring < rings.length; ring++) {
    const { latitude, span, count, step, offset } = rings[ring];
    const drift = time * .17 + .54 * sin(3.5 * latitude + time * .43);
    ctx.beginPath();
    for (let j = 0; j < count; j++) {
      const id = ring * 277 + j;
      const a = step * (j + offset) + drift;
      const wave = sin(2 * a + 2.8 * latitude - .65 * time);
      const ripple = sin(3 * a - 3.6 * latitude + .47 * time);
      const b = latitude + span * (.37 * wave + .22 * ripple);
      const belt = cos(b);
      const elevation = sin(b);
      const x = belt * cos(a);
      const across = belt * sin(a);
      const y = elevation * cosTilt - across * sinTilt;
      const z = elevation * sinTilt + across * cosTilt;
      const swell = sin(x * 4 + y * 2 + time * .76) * cos(y * 5 - z * 3 - time * .39);
      const r = radius * (1 + .046 * swell + .019 * cos(8 * z + y * 4 + time));
      const distance = r / (1 - .13 * z);
      const px = distance * x;
      const py = distance * y;
      ctx.lineTo(px, py);

      const n = noise(id);
      const depth = .19 + .81 * Math.max(0, z) + .22 / (1 + 15 * z * z);
      const light = .77 + .37 * cos(latitude * 12 + time * .62 + a * 2);
      ctx.globalAlpha = Math.min(1, depth * light * (.6 + n));
      ctx.fillStyle = n > .985 ? ivory : n > .775 ? highlight : ruby;
      if (n < .69) ctx.fillRect(px, py, 1.8, 1.8);
      else ctx.fillText(glyphs[id % glyphs.length], px, py);
    }
    ctx.closePath();
    ctx.lineWidth = .7;
    ctx.strokeStyle = ring % 7 === 0 ? highlight : ruby;
    ctx.globalAlpha = ring % 7 === 0 ? .36 : .14;
    ctx.stroke();
  }
  ctx.restore();
}
