import type { CopyBounds } from '../lib/cube-particles';

document.querySelectorAll<HTMLElement>('[data-hero-motion]').forEach(async (host) => {
  const canvas = host.querySelector<HTMLCanvasElement>('canvas[data-visual]');
  const context = canvas?.getContext('2d', { alpha: true });
  if (!canvas || !context) return;

  const draw = await loadVisual(canvas.dataset.visual);
  const slot = canvas.parentElement!;
  const stage = slot.hasAttribute('data-full-hero') ? host : slot;
  const styles = getComputedStyle(host);
  const token = (name: string) => styles.getPropertyValue('--brand-' + name).trim();
  const palette = {
    ruby: token('ruby-red'), highlight: token('ruby-text'), ivory: token('warm-ivory'),
    silver: token('silver-mist'), black: token('obsidian'), font: token('font-mono'),
  };
  let layout = { artHeight: 0, copy: [] as CopyBounds[] };
  let width = 0;
  let height = 0;
  let elapsed = 0;
  let frame = 0;
  let previousFrame: number | null = null;

  function render(seconds: number) {
    if (!width || !height) return;
    context!.clearRect(0, 0, width, height);
    context!.textAlign = 'center';
    context!.textBaseline = 'middle';
    draw(context!, seconds, width, height, palette, layout);
  }

  function tick(timestamp: number) {
    if (previousFrame === null || timestamp - previousFrame >= 1000 / 30 - 1) {
      // Keep the simulation clock frozen while paused, hidden or outside the viewport.
      elapsed += previousFrame === null ? 0 : Math.min(timestamp - previousFrame, 100) / 1000;
      previousFrame = timestamp;
      render(elapsed);
    }
    frame = requestAnimationFrame(tick);
  }

  function syncMotion() {
    cancelAnimationFrame(frame);
    previousFrame = null;
    const isStatic = host.dataset.motion !== 'running';
    render(isStatic ? 0 : elapsed);
    if (!isStatic && host.dataset.paused === 'false') frame = requestAnimationFrame(tick);
  }

  function resize() {
    width = stage.clientWidth;
    height = stage.clientHeight;
    layout = { artHeight: slot.clientHeight, copy: stage === host ? measureCopy(host) : [] };
    const resolution = Math.min(window.devicePixelRatio || 1, 2);
    canvas!.width = Math.round(width * resolution);
    canvas!.height = Math.round(height * resolution);
    context!.setTransform(resolution, 0, 0, resolution, 0, 0);
    render(host.dataset.motion === 'running' ? elapsed : 0);
    canvas!.hidden = false;
  }

  const motionObserver = new MutationObserver(syncMotion);
  motionObserver.observe(host, { attributes: true, attributeFilter: ['data-motion', 'data-paused'] });
  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(slot);
  if (stage !== slot) resizeObserver.observe(stage);
  resize();
  void document.fonts.ready.then(resize);
  syncMotion();
});

// Measure individual lines when layout changes so the animation never needs
// to read the DOM while drawing, even when the headline wraps on mobile.
function measureCopy(host: HTMLElement): CopyBounds[] {
  const origin = host.getBoundingClientRect();
  const areas = host.querySelectorAll('h1, .hero-description, .hero-actions a, .install-command');
  return Array.from(areas).flatMap((area) => {
    const range = document.createRange();
    range.selectNodeContents(area);
    const rects = area.matches('h1, p') ? range.getClientRects() : area.getClientRects();
    // Particle visibility reads these bounds thousands of times per frame.
    // Snapshot the coordinates once instead of calling DOMRect getters in that loop.
    return Array.from(rects, r => {
      const left = r.left - origin.left;
      const top = r.top - origin.top;
      return { left, top, right: left + r.width, bottom: top + r.height };
    });
  });
}

async function loadVisual(variant?: string) {
  switch (variant) {
    case 'arc': return (await import('../lib/radial-network')).drawArc;
    case 'cube': return (await import('../lib/ascii-cube')).drawCube;
    case 'flow': return (await import('../lib/ascii-flow')).drawFlow;
    case 'manta': return (await import('../lib/ascii-manta')).drawManta;
    case 'jellyfish': return (await import('../lib/jellyfish-illustration')).drawJellyfish;
    default: return (await import('../lib/ascii-core')).drawCore;
  }
}
