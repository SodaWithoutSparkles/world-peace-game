import { CASTLE_CHARS, type CastleState } from '../game/types.ts';
import { drawBurst } from './drawObjects.ts';
import { INK_COLOR, PAPER_COLOR, clampCharsBuilt } from './palette.ts';
import { CLOSE_GROUP, escapeXml, openGroup, type SketchContext } from './sketch.ts';

export function drawCastle(
  ctx: SketchContext,
  charsBuilt: 0 | 1 | 2 | 3 | 4,
  destroyed: boolean,
  variant: 1 | 2 | 3,
): string {
  let out = ctx.ground(73, 55);

  if (charsBuilt === 0 && !destroyed) {
    // Blueprint foundation marks for an unbuilt castle
    out += `<g opacity="0.45">`;
    out += ctx.thin(-54, 46, -54, 30, -34, 30, -34, 46);
    out += ctx.thin(-20, 46, -20, 20, 20, 20, 20, 46);
    out += ctx.thin(34, 46, 34, 30, 54, 30, 54, 46);
    out += CLOSE_GROUP;
    return out;
  }

  if (destroyed) {
    // Crossed-out ruin outline + burst even when charsBuilt === 0
    out += ctx.line(-58, 55, -52, 22, -32, 34, -22, 8, -4, 24, 14, 4, 26, 29, 48, 18, 58, 55);
    out += ctx.shade(-42, 38, 11, 14);
    out += ctx.shade(10, 35, 11, 16);
    out += ctx.wobblyLine([-56, -18, 56, 52], { strokeWidth: 3.1 });
    out += ctx.wobblyLine([-56, 52, 56, -18], { strokeWidth: 3.1 });
    out += openGroup(6, 12, 8, 0.72);
    out += drawBurst(ctx, 0.75);
    out += CLOSE_GROUP;
    return out;
  }

  // Stage 1+: central keep body
  out += ctx.wobblyLine([-28, 32, -28, -44, -18, -44, -18, -34, -7, -34, -7, -46, 6, -46, 6, -34, 18, -34, 18, -44, 28, -44, 28, 32], {
    strokeWidth: 2.3,
    fill: PAPER_COLOR,
  });

  // Stage 2+: arched gate & windows
  if (charsBuilt >= 2) {
    for (const x of [-14, 10]) {
      out += ctx.line(x, -9, x, -22, x + 6, -22, x + 6, -9, x, -9);
      out += ctx.shade(x + 3, -21, 2, 12);
    }
    out += ctx.line(-31, 6, 32, 6);
    out += ctx.shade(-26, 7, 19, 6);
    out += ctx.line(-16, 54, -16, 32, -11, 24, 0, 21, 11, 24, 16, 33, 16, 55);
    for (let i = -11; i <= 12; i += 5) {
      out += ctx.thin(i, 28, i, 54);
    }
  }

  // Stage 3+: flanking towers
  if (charsBuilt >= 3) {
    for (const x of [-63, 32]) {
      out += openGroup(x, 0);
      out += ctx.wobblyLine([0, 55, 0, -8, 32, -8, 32, 55], {
        strokeWidth: 2.2,
        fill: PAPER_COLOR,
      });
      if (variant >= 2) {
        out += ctx.line(-5, -9, 16, -44, 37, -9, -5, -9);
      } else {
        out += ctx.line(
          0, -8, -2, -22, 6, -22, 6, -15, 12, -15, 12, -22,
          21, -22, 21, -15, 26, -15, 26, -22, 34, -22, 33, -8,
        );
      }
      out += ctx.shade(6, -5, 9, 9);
      out += ctx.line(13, 28, 13, 13, 19, 13, 19, 28, 13, 28);
      out += ctx.thin(4, 40, 15, 40, 15, 46, 26, 46);
      out += CLOSE_GROUP;
    }
  }

  // Stage 4: banner spire
  if (charsBuilt >= 4) {
    out += ctx.line(0, -44, 0, -94, -38, -85, 0, -75);
    out += ctx.shade(-20, -86, 7, 6);
  }

  return out;
}

export function drawHandChar(ctx: SketchContext, ch: (typeof CASTLE_CHARS)[number], strokeWidth = 2.6): string {
  // Coordinates inside a [-13..13] x [-13..13] cell
  switch (ch) {
    case '天':
      return (
        ctx.wobblyLine([-9, -9, 9, -10], { strokeWidth }) +
        ctx.wobblyLine([-12, 0, 12, -1], { strokeWidth }) +
        ctx.wobblyLine([0, -9, -1, 4, -12, 12], { strokeWidth }) +
        ctx.wobblyLine([0, 1, 12, 12], { strokeWidth })
      );
    case '下':
      return (
        ctx.wobblyLine([-12, -9, 12, -10], { strokeWidth }) +
        ctx.wobblyLine([0, -9, -1, 13], { strokeWidth }) +
        ctx.wobblyLine([1, -1, 10, 5], { strokeWidth })
      );
    case '太':
      return (
        ctx.wobblyLine([-12, -2, 12, -4], { strokeWidth }) +
        ctx.wobblyLine([0, -12, -1, 4, -12, 12], { strokeWidth }) +
        ctx.wobblyLine([0, 0, 12, 12], { strokeWidth }) +
        ctx.wobblyLine([-2, 7, 3, 12], { strokeWidth })
      );
    case '平':
      return (
        ctx.wobblyLine([-10, -10, 10, -11], { strokeWidth }) +
        ctx.wobblyLine([0, -10, -1, 13], { strokeWidth }) +
        ctx.wobblyLine([-9, -5, -5, 0], { strokeWidth }) +
        ctx.wobblyLine([10, -6, 6, 0], { strokeWidth }) +
        ctx.wobblyLine([-12, 4, 12, 2], { strokeWidth })
      );
  }
}

export function drawCastleProgressBanner(
  ctx: SketchContext,
  castle: CastleState,
  color: string,
  building: boolean,
): string {
  const charsBuilt = clampCharsBuilt(castle.charsBuilt);
  const hp = Math.max(0, Math.min(charsBuilt, Math.round(castle.hp)));
  let out = `<g stroke="${escapeXml(color)}" fill="none" stroke-linecap="round" stroke-linejoin="round">`;

  for (let i = 0; i < 4; i++) {
    const cx = (i % 2) * 38 - 19;
    const cy = Math.floor(i / 2) * 38 - 19;
    const ch = CASTLE_CHARS[i];
    const isBuilt = i < charsBuilt;
    const isDamaged = isBuilt && i >= hp;
    const next = building && i === charsBuilt;

    out += `<g transform="translate(${cx} ${cy})" data-char="${ch}">`;
    out += `<rect x="-16" y="-16" width="32" height="32" rx="2" fill="${next ? '#fff2bf' : PAPER_COLOR}" stroke-width="${next ? 2 : 1.3}" ${isBuilt || next ? '' : 'stroke-dasharray="4 3" opacity=".55"'}/>`;

    if (isBuilt) {
      out += drawHandChar(ctx, ch, 2.5);
    } else {
      out += `<g opacity="${next ? 0.68 : 0.32}">${drawHandChar(ctx, ch, 1.8)}</g>`;
    }

    if (isDamaged || (castle.destroyed && i === 0 && charsBuilt === 0)) {
      out += ctx.wobblyLine([-14, -14, 14, 14], { strokeWidth: 2.8, stroke: INK_COLOR });
      out += ctx.wobblyLine([-14, 14, 14, -14], { strokeWidth: 2.8, stroke: INK_COLOR });
    }
    out += CLOSE_GROUP;
  }

  out += CLOSE_GROUP;
  return out;
}
