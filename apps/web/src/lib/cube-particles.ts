const { abs, cos, exp, max, min, PI, sin, tan } = Math;
const glyphs = ['0', '1', '+', '0', '1', '/', '01', '>', '0', '1', '{}', '10', '+', '0', '1', '<', '1', '0', '01', '=', '+', '::'];
const intensity = .7;

function noise(i: number) {
  const n = sin(i * 127.1 + 183.25) * 43758.5453;
  return n - Math.floor(n);
}

function fade(value: number) {
  const t = min(1, max(0, value));
  return t * t * (3 - 2 * t);
}

export type CopyBounds = Pick<DOMRectReadOnly, 'left' | 'top' | 'right' | 'bottom'>;

export function drawParticles(
  ctx: CanvasRenderingContext2D, time: number, width: number, height: number,
  { ruby, highlight, font }: { ruby: string; highlight: string; font: string },
  { cx, cy, scale, yaw, copy }: { cx: number; cy: number; scale: number; yaw: number; copy: CopyBounds[] },
) {
  const mobile = width <= 860;
  const pitch = mobile ? 15 : 19;

  // Fade near each line of copy and the silhouettes of the cube and floor.
  function visibility(x: number, y: number) {
    const gx = (x - cx) / scale, gy = (y - cy) / scale;
    const cube = fade((max(abs(gx) - 120, abs(gy + 144) - 104) + 15) / 95);
    const floor = fade((abs(gx) * .48 + abs(gy - 112) - 108) / 76);
    let alpha = fade(min(y, height - y) / 42) * (.13 + .87 * cube * floor);
    const margin = mobile ? 34 : 63;
    for (const box of copy) {
      const dx = max(box.left - x, x - box.right, 0);
      const dy = max(box.top - y, y - box.bottom, 0);
      if (dx < margin + 5 && dy < margin + 5) {
        alpha *= fade((Math.sqrt(dx * dx + dy * dy) - 5) / margin);
      }
    }
    return alpha * intensity;
  }

  function light(x: number, y: number, radius: number, alpha: number) {
    const halo = ctx.createRadialGradient(x, y, 0, x, y, radius);
    halo.addColorStop(0, ruby);
    halo.addColorStop(.17, ruby);
    halo.addColorStop(1, 'transparent');
    ctx.fillStyle = halo;
    ctx.globalAlpha = alpha;
    ctx.fillRect(x - radius, y - radius, 2 * radius, 2 * radius);
  }
  function line(x: number, y: number, dx: number, dy: number, alpha: number) {
    ctx.globalAlpha = alpha;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + dx, y + dy);
    ctx.stroke();
  }
  function spark(x: number, y: number, r: number, alpha: number) {
    if (alpha < .015) return;
    light(x, y, r * 14, .18 * alpha);
    light(x, y, r * 4, .37 * alpha);
    line(x - 7 * r, y, 14 * r, 0, .8 * alpha);
    line(x, y - 5 * r, 0, 10 * r, .6 * alpha);
    ctx.globalAlpha = alpha;
    ctx.fillStyle = highlight;
    ctx.beginPath();
    ctx.arc(x, y, r * 1.08, 0, 2 * PI);
    ctx.fill();
  }

  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.lineWidth = .67;
  ctx.strokeStyle = ruby;
  ctx.font = (mobile ? '9px ' : '10px ') + font;
  light(cx - 136 * scale, cy + 20 * scale, 286 * scale, .042);
  light(cx + 192 * scale, cy - 90 * scale, 287 * scale, .038);
  light(width * .26, height * .99, width * .25, .021);

  for (let i = 0; i < width * height / 580; i++) {
    const phase = i * 3.724;
    const x = width * noise(i + 2400) + 4 * cos(time * .22 + phase);
    const y = height * noise(i + 6600) + 5 * sin(time * .26 + phase);
    const k = noise(i + 2113);
    const pulse = (.5 + .5 * sin(phase + time * (.36 + .87 * k))) ** 4;
    const alpha = visibility(x, y) * (.23 + .57 * pulse) * (.38 + .62 * k);
    if (k > .978) spark(x, y, .7 + k * .46, alpha);
    else {
      ctx.fillStyle = k > .81 ? highlight : ruby;
      ctx.globalAlpha = alpha;
      const size = .68 + 1.14 * k ** 3;
      ctx.fillRect(x, y, size, size);
    }
  }

  ctx.fillStyle = ruby;
  for (let i = 0; i < width / pitch; i++) {
    for (let j = 0; j < height / pitch; j++) {
      const id = i * 167 + j + 9456;
      const x = 10 + pitch * i, y = 11 + pitch * j;
      const surface = .5 + .25 * sin(.023 * x + .019 * y + .11 * time) + .25 * cos(.008 * x - .034 * y - .15 * time);
      const alpha = visibility(x, y) * (.22 + .78 * surface);
      if (alpha < .02) continue;
      const k = noise(id);
      const flash = (.5 + .5 * sin(id + time * .69)) ** 3;
      if (k > .938) {
        ctx.globalAlpha = alpha * (.39 + .43 * flash);
        ctx.fillText(glyphs[id % glyphs.length], x, y);
      } else {
        const r = k > .81 ? .9 : .6;
        ctx.globalAlpha = alpha * (k > .81 ? .25 + .36 * flash : .16);
        ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
      }
    }
  }

  // Slopes follow the two axes of the rotating floor.
  for (let k = 0; k < (mobile ? 19 : 37); k++) {
    const x0 = noise(k + 652) * width, y0 = noise(k + 6350) * height;
    const slope = k % 3 === 0 ? -.45 * tan(yaw) : .45 / tan(yaw);
    const length = (mobile ? 70 : 135) * (.65 + 1.8 * noise(k + 334));
    const drift = (noise(k + 571) + time * (.036 + .023 * noise(k + 670))) % 1;
    const brightness = .35 + .65 * noise(k + 817);
    for (let i = 0; i < 32; i++) {
      const u = (i + .5) / 32;
      const x = x0 + length * (u - .5), y = y0 + length * (u - .5) * slope;
      const alpha = visibility(x, y) * brightness * sin(PI * u);
      if (alpha < .01) continue;
      const hit = exp(-((u - drift) ** 2) / .004);
      line(x, y, length / 32, slope * length / 32, alpha * (.28 + .64 * hit));
      if (i % 3 === 0) {
        ctx.globalAlpha = alpha * .64;
        ctx.fillStyle = ruby;
        ctx.fillRect(x, y, 1.3, 1.3);
      }
    }
    const x = x0 + length * (drift - .5), y = y0 + length * (drift - .5) * slope;
    spark(x, y, .9 + .33 * brightness, visibility(x, y) * sin(PI * drift) * brightness);
  }
  ctx.restore();
}
