export type Rng = (max?: number) => number;

export interface WobblyLineOptions {
  strokeWidth?: number;
  fill?: string;
  stroke?: string;
  wobble?: number;
  closed?: boolean;
}

export interface SketchContext {
  readonly seed: number;
  readonly wobble: number;
  readonly r: Rng;
  readonly j: (amp: number) => number;
  wobblyLine: (points: readonly number[], opts?: WobblyLineOptions) => string;
  line: (...coords: number[]) => string;
  thin: (...coords: number[]) => string;
  oval: (
    x: number,
    y: number,
    rx: number,
    ry?: number,
    strokeWidth?: number,
    fill?: string,
  ) => string;
  star: (
    x: number,
    y: number,
    radius: number,
    points?: number,
    strokeWidth?: number,
    fill?: string,
  ) => string;
  shade: (x: number, y: number, count: number, height: number) => string;
  ground: (halfWidth: number, y: number, ticks?: number) => string;
}

const PARK_MILLER_MOD = 2147483647;
const PARK_MILLER_MUL = 16807;

export function normalizeSeed(seed: number): number {
  if (!Number.isFinite(seed)) return 73;
  const floored = Math.floor(Math.abs(seed)) % (PARK_MILLER_MOD - 1);
  return floored === 0 ? 1 : floored;
}

/**
 * Deterministic Park-Miller LCG matching the reference pen-paper sketch engine.
 */
export function createRng(seed: number): Rng {
  let n = normalizeSeed(seed);
  return (max = 1): number => {
    n = (n * PARK_MILLER_MUL) % PARK_MILLER_MOD;
    return (n / PARK_MILLER_MOD) * max;
  };
}

function fmt(n: number): string {
  return Number.isFinite(n) ? n.toFixed(2) : '0';
}

export function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

export function openGroup(
  x = 0,
  y = 0,
  angleDeg = 0,
  scale = 1,
  mirrorX = 1,
  stroke?: string,
): string {
  const strokeAttr = stroke ? ` stroke="${escapeXml(stroke)}"` : '';
  return `<g${strokeAttr} transform="translate(${fmt(x)} ${fmt(y)}) rotate(${fmt(angleDeg)}) scale(${fmt(scale * mirrorX)} ${fmt(scale)})">`;
}

export const CLOSE_GROUP = '</g>';

export function wobblyLineWithRng(
  r: Rng,
  points: readonly number[],
  opts: WobblyLineOptions = {},
): string {
  if (points.length < 4) return '';
  const k = opts.wobble ?? 1;
  const baseWidth = opts.strokeWidth ?? 2.25;
  const fill = opts.fill ?? 'none';
  const j = (amp: number): number => r(2 * amp) - amp;

  let x = points[0];
  let y = points[1];
  let d = `M${fmt(x + j(k))} ${fmt(y + j(k))}`;

  for (let i = 2; i + 1 < points.length; i += 2) {
    const nx = points[i];
    const ny = points[i + 1];
    const v = Math.hypot(nx - x, ny - y) / 24 + 0.4;
    const cx = (x + nx) / 2 + j(v) * k;
    const cy = (y + ny) / 2 + j(v) * k;
    d += ` Q${fmt(cx)} ${fmt(cy)} ${fmt(nx + j(k))} ${fmt(ny + j(k))}`;
    x = nx;
    y = ny;
  }

  if (opts.closed) {
    d += ' Z';
  }

  const strokeAttr = opts.stroke ? ` stroke="${escapeXml(opts.stroke)}"` : '';
  const width = Math.max(0.4, baseWidth + j(0.28 * Math.min(1.5, Math.max(0.4, k))));
  return `<path d="${d}" fill="${escapeXml(fill)}"${strokeAttr} stroke-width="${fmt(width)}"/>`;
}

export function createSketchContext(seed: number, wobble = 1): SketchContext {
  const normalizedSeed = normalizeSeed(seed);
  const safeWobble = Number.isFinite(wobble) ? Math.max(0, wobble) : 1;
  const r = createRng(normalizedSeed);
  const j = (amp: number): number => r(2 * amp) - amp;

  const wobblyLine = (points: readonly number[], opts: WobblyLineOptions = {}): string =>
    wobblyLineWithRng(r, points, {
      ...opts,
      wobble: opts.wobble ?? safeWobble,
    });

  const line = (...coords: number[]): string => wobblyLine(coords);
  const thin = (...coords: number[]): string => wobblyLine(coords, { strokeWidth: 1.2 });

  const oval = (
    x: number,
    y: number,
    rx: number,
    ry = rx,
    strokeWidth = 2,
    fill = 'none',
  ): string => {
    const p: number[] = [];
    for (let i = 0; i <= 24; i++) {
      p.push(x + rx * Math.cos(i * 0.27), y + ry * Math.sin(i * 0.27));
    }
    return wobblyLine(p, { strokeWidth, fill });
  };

  const star = (
    x: number,
    y: number,
    radius: number,
    points = 5,
    strokeWidth = 2,
    fill = 'none',
  ): string => {
    const p: number[] = [];
    for (let i = 0; i <= 2 * points; i++) {
      const h = (i * Math.PI) / points - 1.57;
      const len = i % 2 === 1 ? radius * 0.43 : radius;
      p.push(x + len * Math.cos(h), y + len * Math.sin(h));
    }
    return wobblyLine(p, { strokeWidth, fill });
  };

  const shade = (x: number, y: number, count: number, height: number): string => {
    let out = '';
    for (let i = 0; i < count; i++) {
      out += thin(x + i * 3, y, x + i * 3 - height * 0.5, y + height + j(1));
    }
    return out;
  };

  const ground = (halfWidth: number, y: number, ticks = 12): string => {
    let out = line(-halfWidth, y, halfWidth, y);
    for (let i = 0; i < ticks; i++) {
      const gx = j(halfWidth);
      const gy = y + r(7);
      out += thin(gx, gy, gx + r(18), gy + j(1));
    }
    return out;
  };

  return {
    seed: normalizedSeed,
    wobble: safeWobble,
    r,
    j,
    wobblyLine,
    line,
    thin,
    oval,
    star,
    shade,
    ground,
  };
}
