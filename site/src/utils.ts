export function seeded(seed: number) {
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

export const clamp = (value: number, min = 0, max = 1) => Math.min(max, Math.max(min, value));

export const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export const asset = (path: string) => import.meta.env.BASE_URL + path.replace(/^\/+/, '');

export function smoothstep(value: number) {
  const x = clamp(value);
  return x * x * (3 - 2 * x);
}

export function rangeProgress(value: number, from: number, to: number) {
  return clamp((value - from) / (to - from));
}

export function onResize(callback: () => void) {
  let frame = 0;
  const run = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(callback);
  };
  window.addEventListener('resize', run, { passive: true });
  return () => window.removeEventListener('resize', run);
}

/** Set sources when a media section enters view or its dialog is opened. */
export function hydrateMedia(root: ParentNode) {
  for (const name of ['srcset', 'poster', 'src']) {
    const placeholder = 'data-' + name;
    for (const element of root.querySelectorAll('[data-' + name + ']')) {
      element.setAttribute(name, element.getAttribute(placeholder)!);
      element.removeAttribute(placeholder);
    }
  }
}
