const { sin, cos, PI } = Math;
const segments = 128;
const rows = 72;
const halfSpan = 336;
const glyphs = ':+*01x/#=+{}<>.';
const random = Float32Array.from({ length: 4096 }, (_, seed) => {
  const n = sin(seed * 127.1) * 43758.5453;
  return n - Math.floor(n);
});
const noise = (seed: number) => random[seed % random.length];
const falloff = (x: number) => Math.exp(-x * x);

// Cross sections of the dorsal surface from the spine out to a wing tip.
const sections = Array.from({ length: segments + 1 }, (_, i) => {
  const span = i / segments;
  const x = span * halfSpan;
  const wing = Math.max(0, (x - 60) / (halfSpan - 60));
  const front = x < 60 ? -128 + 36 * (x / 60) ** 2.4 : -92 + 44 * wing ** .64 + 91 * wing ** 2.8;
  const back = 30 + 93 * falloff(x / 97) + 14 * falloff((x - 26) / 11) + 13 * span ** 4;
  const chord = Math.max(0, back - front);
  const arch = 38 * falloff(x / 54) + 13 * (1 - span);
  // Keep the pattern attached to the skin as the wings move.
  const markings = Float32Array.from({ length: rows + 1 }, (_, row) => {
    const v = row / rows;
    const y = front + chord * v;
    const rim = 1.35 * falloff(v / .1) + .8 * falloff((1 - v) / .06);
    const shoulder = falloff((y + 100 - x * .52 + 6 * sin(x * .08)) / 11) * falloff((x - 71) / 38);
    const spine = .4 * falloff(x / 6) + .9 * falloff((x - 31 + y * .18) / 7) * falloff(y / 79);
    return rim + 2 * shoulder + spine;
  });
  return { wing, span, chord, front, arch, markings };
});

export function drawManta(
  ctx: CanvasRenderingContext2D, time: number, width: number, height: number,
  { ruby, highlight, ivory, font }: { ruby: string; highlight: string; ivory: string; font: string },
) {
  const compact = width <= 860;
  const scale = Math.min(height / 624, width / (compact ? 704 : 1360));
  const phase = time * 1.26;
  ctx.save();
  ctx.translate(width * (compact ? .528 : .758), height * .448);
  ctx.scale(scale, scale);
  ctx.globalCompositeOperation = 'lighter';
  ctx.font = `9px ${font}`;

  function point(x: number, y: number, light: number, seed: number) {
    const n = noise(seed);
    ctx.globalAlpha = Math.min(1, light * (.35 + n * .85));
    ctx.fillStyle = n > .985 ? ivory : n > .825 ? highlight : ruby;
    if (n < .735) ctx.fillRect(x, y, 1.6, 1.6);
    else ctx.fillText(glyphs[seed % glyphs.length], x, y);
  }

  // Particles drift past the ray in the opposite direction of travel.
  for (let i = 1; i < 740; i++) {
    const distance = time * (5 + i % 11);
    const x = ((noise(i) * 880 - distance) % 880 + 880) % 880 - 470;
    const y = (noise(i + 740) * 700 + distance) % 700 - 340;
    ctx.fillStyle = i % 5 ? ruby : highlight;
    ctx.globalAlpha = .12 + noise(i + 1500) * .65;
    if (i % 7) ctx.fillRect(x, y, 1.3, 1.3);
    else ctx.fillText(i % 2 ? '+' : 'x', x, y);
  }

  ctx.translate(7 * sin(phase * .3), 8 * sin(phase * .6));
  ctx.rotate(.69 + .05 * sin(phase * .45));

  const glow = ctx.createRadialGradient(0, -25, 0, 0, -25, 165);
  glow.addColorStop(0, ruby);
  glow.addColorStop(1, 'transparent');
  ctx.fillStyle = glow;
  ctx.globalAlpha = .12;
  ctx.fillRect(-165, -190, 330, 330);

  // A narrow, flexible tail. The wave takes longer to reach the end.
  ctx.beginPath();
  for (let i = 0; i <= 200; i++) {
    const t = i / 200;
    const x = t * (39 * sin(t * 7 - phase * .65) - 104 * t);
    const y = 104 + t * 244;
    ctx.lineTo(x, y);
    const radius = 5 * (1 - t) ** 3 + 1;
    for (let j = -2; j <= 2; j++) {
      point(x + radius * j / 2, y, .8 - .69 * t, 5 * i + j + 2);
    }
  }

  ctx.strokeStyle = highlight;
  ctx.globalAlpha = .7;
  ctx.lineWidth = .9;
  ctx.stroke();

  // Integrate the angle of the fin out from the body to keep its span
  // constant. Twist acts on the chord, so both edges meet at the same tip.
  let reach = 0;
  let lift = 0;
  const roll = .095 * sin(phase * .47 + .6);
  const pose = sections.map(({ wing }, i) => {
    const wave = phase + 1.15 - 2.65 * wing;
    const angle = wing * (.1 + 1.62 * sin(wave));
    if (i) {
      reach += halfSpan / segments * cos(angle);
      lift += halfSpan / segments * sin(angle);
    }
    const twist = .5 * sin(wing * PI) * cos(wave);
    return { reach, lift, twist, angle };
  });

  function projectY(i: number, v: number, side: number) {
    const { front, chord, arch } = sections[i];
    const { reach, lift, twist } = pose[i];
    const y = front + chord * v;
    const z = lift + arch * sin(PI * v) + chord * (v - .5) * twist + side * reach * roll;
    return y * .89 - z * .48;
  }

  for (const side of [-1, 1]) {
    for (let row = 0; row <= rows; row++) {
      const v = row / rows;
      const edge = row === 0 || row === rows;
      ctx.beginPath();
      for (let i = 0; i < pose.length; i++) {
        const { reach, angle } = pose[i];
        const { span, chord, markings } = sections[i];
        const px = side * reach;
        const py = projectY(i, v, side);
        const seed = row * 257 + i + (side + 1) * 33;
        const shade = .26 + .13 * cos(13 * v + 2 * span) + .2 * sin(angle + v * 3);
        const light = Math.max(.1, shade) + markings[row];
        if (edge || noise(seed + 32) < chord / 216) point(px, py, light, seed);
        ctx.lineTo(px, py);
        if (edge || row === 1) {
          point(px, py + 1, .8, seed + 501);
        }

        if (row === rows) {
          // A loose wake of characters dissolves behind both fins.
          for (let j = 0; j < 9; j++) {
            const id = i * 9 + j + (side + 1) * 620;
            const age = (noise(id + 196) + time * .24) % 1;
            const drift = (noise(id + 700) - .5) * 74;
            const opacity = Math.min(1, age * 22) * (1 - age) ** 2;
            point(px + age * drift, py + age * (90 + 150 * noise(id + 1530)), opacity * .75, id);
          }
        }
      }
      ctx.strokeStyle = edge ? highlight : ruby;
      ctx.lineWidth = row === 0 ? 1.45 : .78;
      ctx.globalAlpha = edge ? .95 : row % 5 === 0 ? .52 : .05;
      ctx.stroke();
    }

    // Pectoral fin rays follow the curved surface toward the trailing edge.
    for (let k = 24; k < segments; k += 4) {
      ctx.beginPath();
      for (let j = 0; j <= 30; j++) {
        const v = j / 30;
        const f = k - 16 * (1 - v) ** 2;
        const i = Math.floor(f);
        const mix = f - i;
        const x = pose[i].reach * (1 - mix) + pose[i + 1].reach * mix;
        const y = projectY(i, v, side) * (1 - mix) + projectY(i + 1, v, side) * mix;
        ctx.lineTo(side * x, y);
      }
      ctx.strokeStyle = highlight;
      ctx.lineWidth = .65;
      ctx.globalAlpha = .21;
      ctx.stroke();
    }

    // Keep the eyes just inside the rounded leading edge as the ray banks.
    const eye = 21;
    ctx.save();
    ctx.translate(side * pose[eye].reach, projectY(eye, .045, side));
    ctx.rotate(side * .7);
    ctx.beginPath();
    ctx.ellipse(0, 0, 3.5, 6, 0, 0, 2 * PI);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fill();
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineWidth = 1;
    ctx.strokeStyle = highlight;
    ctx.stroke();
    ctx.fillStyle = ivory;
    ctx.fillText('+', 0, -1);
    ctx.restore();
  }
  ctx.restore();
}
