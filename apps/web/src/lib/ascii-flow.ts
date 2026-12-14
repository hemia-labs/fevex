const { sin, cos, PI } = Math;
const glyphs = '.:=+<>/01{}*+';
const samples = 142;
const strands = 100;

function noise(i: number) {
  const n = sin(i * 127.1) * 43758.5453;
  return n - Math.floor(n);
}

// Each symbol keeps its weight and position in the stream as the folds move.
const threads = Array.from({ length: strands }, (_, j) => {
  const v = j / (strands - 1);
  const loose = j % 6 === 2;
  return {
    v,
    spread: loose ? .9 * sin(j * 3.6) : 0,
    weight: (loose ? .41 : .7) * (.62 + .53 * noise(j)),
    speed: (.027 + .009 * cos(4 * v)) * samples,
    offset: noise(j + 2),
    grain: Float32Array.from({ length: samples }, (_, i) => noise(100 + j * samples + i)),
  };
});

export function drawFlow(
  ctx: CanvasRenderingContext2D, seconds: number, width: number, height: number,
  { ruby, highlight, ivory, font }: { ruby: string; highlight: string; ivory: string; font: string },
) {
  const compact = width <= 860;
  const scale = Math.min(height / (compact ? 555 : 598), width / (compact ? 730 : 1390));
  ctx.save();
  ctx.translate(width * (compact ? .5 : .75), height * (compact ? .48 : .49));
  ctx.scale(scale, scale);
  ctx.font = `10px ${font}`;
  ctx.globalCompositeOperation = 'lighter';
  const fade = ctx.createLinearGradient(-280, 0, 280, 0);
  fade.addColorStop(0, 'transparent');
  fade.addColorStop(.27, ruby);
  fade.addColorStop(.68, ruby);
  fade.addColorStop(1, 'transparent');
  ctx.strokeStyle = fade;

  const time = seconds * .34;
  for (const [j, thread] of threads.entries()) {
    const { v, weight, spread, speed, offset, grain } = thread;
    const phase = 1.6 + .6 * sin(time) - 3.65 * v + spread;
    const bend = 50 * sin(v * PI);
    const accent = j % 9 === 0;
    const travel = (offset + seconds * speed) % samples;
    const first = Math.floor(travel);
    const shift = travel - first;

    // Walk in screen order so the connecting line never wraps across the canvas.
    ctx.beginPath();
    for (let i = 0; i < samples; i++) {
      const id = (i - first + samples) % samples;
      const u = 2 * (i + shift) / samples - 1;
      const angle = 3.75 * u - .6 + time + 2.55 * v;
      const x = 331 * u + bend * sin(angle + .45 * v);
      const y = -115 * u - 85 * sin(4 * u + phase) + 57 * sin(3.7 * u + 3.8 * v + time)
        + 137 * (v - .5) + spread * 43 + 15 * sin(5 * v + 6 * u - time);
      ctx.lineTo(x, y);

      const edge = (1 - u ** 4) ** 2;
      const shade = .5 + .5 * cos(angle - .5);
      const pulse = (.5 + .5 * cos(angle + 4 * v - seconds * .8)) ** 6;
      const ink = grain[id];
      const alpha = edge * weight * (.53 + pulse * .64 + shade * .54) * (.38 + .87 * ink);
      if (alpha < .015) continue;

      // A few characters carry a soft light along their own paths.
      if (accent && id === (j * 17) % samples) {
        const glow = ctx.createRadialGradient(x, y, 0, x, y, 21);
        glow.addColorStop(0, ivory);
        glow.addColorStop(.09, highlight);
        glow.addColorStop(.23, ruby);
        glow.addColorStop(1, 'transparent');
        ctx.globalAlpha = edge * .39;
        ctx.fillStyle = glow;
        ctx.fillRect(x - 21, y - 21, 42, 42);
      }
      ctx.globalAlpha = Math.min(1, alpha);
      ctx.fillStyle = ink > .992 ? ivory : ink > .83 ? highlight : ruby;
      if (ink < .82) ctx.fillRect(x, y, 1.3, 1.3);
      else ctx.fillText(glyphs[(id + j * 23) % glyphs.length], x, y);
    }
    ctx.lineWidth = accent ? .9 : .58;
    ctx.globalAlpha = weight * (accent ? .61 : .32);
    ctx.stroke();
  }
  ctx.restore();
}
