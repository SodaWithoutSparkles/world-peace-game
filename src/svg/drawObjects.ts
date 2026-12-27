import { PAPER_COLOR } from './palette.ts';
import { CLOSE_GROUP, openGroup, type SketchContext } from './sketch.ts';

export function drawGun(ctx: SketchContext, level: 1 | 2 | 3): string {
  const variant = level - 1;
  let out = ctx.ground(49, 31);
  let a = 42 + ctx.r(12);
  let b = 11 + ctx.r(3);
  out += ctx.line(-44, 25, -20, 1, 17, 4, 33, 24, -44, 26);
  out += ctx.shade(-30, 18, 20, 6);

  out += openGroup(-6, -6, -12 - ctx.r(21));
  if (variant === 1) {
    a = 34;
    b = 17;
  }
  if (variant === 2) {
    out += ctx.line(-10, -10, 2, -24, a - 8, -23, a - 8, -14);
    out += ctx.shade(7, -20, 11, 6);
  }
  out += ctx.wobblyLine(
    [-26, 0, -23, -b, -13, -b - 3, a, -b + 3, a, b - 4, -15, b + 3, -24, b, -26, 0],
    { strokeWidth: 2.6, fill: PAPER_COLOR },
  );
  out += ctx.shade(-15, b - 4, 14, 5);
  out += ctx.line(a - 6, -b, a + 4, -b, a + 4, b, a - 6, b, a - 6, -b);
  out += ctx.thin(-16, -b, -16, b);
  out += ctx.thin(-9, -b + 3, 24, -b + 5);
  out += CLOSE_GROUP;

  const wheels = variant === 1 ? [-19, 15] : [-5];
  for (const x of wheels) {
    const h = variant === 1 ? 12 : 17;
    out += ctx.oval(x, 30 - h, h, h, 2.6, PAPER_COLOR);
    out += ctx.oval(x, 30 - h, h - 4, h - 4, 1.4);
    for (let i = 0; i < 8; i++) {
      out += ctx.thin(
        x,
        30 - h,
        x + Math.cos(i * 0.785) * (h - 4),
        30 - h + Math.sin(i * 0.785) * (h - 4),
      );
    }
    out += ctx.oval(x, 30 - h, 3);
  }
  if (variant === 0 || variant === 2) {
    const rays = variant === 2 ? 4 : 3;
    for (let i = 0; i < rays; i++) {
      out += ctx.line(58 + i * 2, -28 - i * 8, 68 + i * 3, -27 - i * 11);
    }
  }
  return out;
}

export function drawShield(ctx: SketchContext, level: 1 | 2 | 3): string {
  const variant = level - 1;
  let out = '';
  for (const scale of [1, 0.8]) {
    out += openGroup(0, 0, 0, scale);
    out += ctx.wobblyLine(
      [0, -40, 16, -32, 34, -30, 31, 1, 22, 20, 0, 40, -22, 21, -32, 2, -34, -29, -14, -33, 0, -40],
      { strokeWidth: 2.3, fill: scale === 1 ? PAPER_COLOR : 'none' },
    );
    out += CLOSE_GROUP;
  }
  out += ctx.shade(-25, -21, 4, 19);
  if (variant === 0) {
    out += ctx.line(-16, -4, 16, -4);
    out += ctx.line(0, -20, 0, 16);
  } else if (variant === 1) {
    out += ctx.line(3, -21, -12, 2, 0, 0, -4, 18, 13, -6, 3, -5, 3, -21);
  } else {
    out += ctx.star(0, -3, 17);
  }
  return out;
}

export function drawWall(ctx: SketchContext, level: 1 | 2 | 3): string {
  let out = '';
  const rows = level >= 3 ? 4 : level === 2 ? 3 : 2;
  const startY = rows === 4 ? -36 : rows === 3 ? -22 : -6;
  for (let i = 0; i < rows; i++) {
    for (let x = -40; x < 38; x += 28) {
      const a = x + (i % 2) * 9;
      const b = i * 16 + startY;
      out += ctx.wobblyLine([a, b, a + 27, b, a + 27, b + 16, a, b + 16, a, b], {
        strokeWidth: 2.2,
        fill: PAPER_COLOR,
      });
      out += ctx.shade(a + 4, b + 11, 7, 4);
    }
  }
  if (level >= 2) {
    out += ctx.line(-42, startY, -42, startY - 10, -26, startY - 10, -26, startY);
    out += ctx.line(22, startY, 22, startY - 10, 38, startY - 10, 38, startY);
  }
  out += ctx.ground(49, 27);
  return out;
}

export function drawBomb(ctx: SketchContext, level: 1 | 2 | 3): string {
  const radius = level === 1 ? 21 : level === 2 ? 23 : 25;
  let out = '';
  out += ctx.line(-6, -radius + 2, -6, -radius - 7, 7, -radius - 7, 7, -radius + 1);
  out += ctx.line(0, -radius - 8, 6, -radius - 20, 17, -radius - 17, 24, -radius - 25);
  out += ctx.star(24, -radius - 25, level === 3 ? 11 : 9);
  out += ctx.oval(0, 0, radius, radius, 2.3, PAPER_COLOR);
  out += ctx.shade(-11, -12, 10, 22);
  out += ctx.shade(4, -16, 6, 26);
  if (level >= 2) {
    out += ctx.line(-radius + 4, 0, radius - 4, 0);
  }
  if (level >= 3) {
    out += ctx.star(0, 0, 8, 4);
  }
  out += ctx.ground(29, radius + 2);
  return out;
}

export function drawBurst(ctx: SketchContext, scale = 1): string {
  let out = openGroup(0, 0, 0, scale);
  out += ctx.star(0, 0, 59, 11, 2.1, PAPER_COLOR);
  out += ctx.star(0, 0, 30, 8, 1.9);
  for (let i = 0; i < 17; i++) {
    out += openGroup(0, 0, i * 21);
    out += ctx.thin(60, 0, 70 + ctx.r(18), 0);
    out += CLOSE_GROUP;
  }
  out += CLOSE_GROUP;
  return out;
}
