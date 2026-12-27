export const PAPER_COLOR = '#fffef6';
export const GRID_COLOR = '#c5d9e6';
export const P1_COLOR = '#214ca1';
export const P2_COLOR = '#ba352d';
export const INK_COLOR = '#212531';
export const NEUTRAL_COLOR = '#33313b';
export const ACCENT_RED = '#ce4235';

export function clampLevel(raw: number | undefined): 1 | 2 | 3 {
  if (raw === undefined || !Number.isFinite(raw)) return 1;
  const n = Math.round(raw);
  if (n <= 1) return 1;
  if (n === 2) return 2;
  return 3;
}

export function clampCharsBuilt(raw: number | undefined): 0 | 1 | 2 | 3 | 4 {
  if (raw === undefined || !Number.isFinite(raw)) return 4;
  const n = Math.round(raw);
  if (n <= 0) return 0;
  if (n >= 4) return 4;
  return n as 1 | 2 | 3;
}
