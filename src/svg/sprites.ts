import type { ObjectType } from '../game/types.ts';
import { drawCastle } from './drawCastle.ts';
import { drawBomb, drawBurst, drawGun, drawShield, drawWall } from './drawObjects.ts';
import {
  ACCENT_RED,
  INK_COLOR,
  P1_COLOR,
  PAPER_COLOR,
  clampCharsBuilt,
  clampLevel,
} from './palette.ts';
import { CLOSE_GROUP, createSketchContext, escapeXml } from './sketch.ts';

export {
  CASTLE_CHARS,
  type BattleObject,
  type CastleState,
  type GameHistoryEvent,
  type GameHistoryEventKind,
  type GamePhase,
  type GameState,
  type GameStatus,
  type ObjectType,
  type PlayerId,
  type PlayerState,
  type RpsMove,
} from '../game/types.ts';
export {
  ACCENT_RED,
  GRID_COLOR,
  INK_COLOR,
  NEUTRAL_COLOR,
  P1_COLOR,
  P2_COLOR,
  PAPER_COLOR,
} from './palette.ts';
export { renderBattlefieldSvg, type RenderBattlefieldOptions } from './battlefield.ts';

export type SpriteShape = ObjectType | 'castle' | 'burst';

export interface RenderObjectOptions {
  variantOrLevel?: number;
  seed?: number;
  color?: string;
  wobble?: number;
  destroyed?: boolean;
  charsBuilt?: number;
  hp?: number | null;
  maxHp?: number | null;
  includePaperBg?: boolean;
  width?: number;
  height?: number;
}

/**
 * Hand-drawn 天下太平 ballpoint ink logo matching references/gpt-sprites/index.html.
 */
export function renderLogoSvg(): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="176" height="52" viewBox="0 0 176 52" ` +
    `stroke="${INK_COLOR}" stroke-width="3.6" fill="none" stroke-linecap="round" stroke-linejoin="round" ` +
    `role="img" aria-label="天下太平">` +
    `<path d="M9 10L34 8M4 23L38 20M22 10Q23 35 4 43M22 23L38 41` +
    `M48 11L82 8M63 11L62 43M67 20L79 29` +
    `M92 19L125 15M110 6Q109 34 90 43M109 18L126 41M105 34L110 40` +
    `M137 10L170 7M154 10L153 43M139 16L144 23M168 14L162 22M134 30L173 27"/>` +
    `<path stroke="${ACCENT_RED}" stroke-width="2" d="M7 50Q90 44 169 48"/>` +
    `</svg>`
  );
}

/**
 * Render any predefined game sprite (`castle`, `gun`, `shield`, `wall`, `bomb`, `burst`)
 * as a deterministic standalone SVG string with seeded ballpoint pen wobble.
 */
export function renderObjectSvg(
  shape: SpriteShape,
  opts: RenderObjectOptions = {},
): string {
  const seed = opts.seed ?? 73;
  const wobble = opts.wobble ?? 1;
  const color = opts.color ?? P1_COLOR;
  const level = clampLevel(opts.variantOrLevel);
  const destroyed = Boolean(opts.destroyed);
  const ctx = createSketchContext(seed, wobble);

  const viewBox = shape === 'castle' ? '-90 -110 180 180' : shape === 'burst' ? '-95 -95 190 190' : '-70 -65 140 120';
  const width = opts.width ?? (shape === 'castle' ? 160 : 120);
  const height = opts.height ?? (shape === 'castle' ? 160 : 104);

  let body = '';
  if (opts.includePaperBg) {
    const [vx, vy, vw, vh] = viewBox.split(' ').map(Number);
    body += `<rect x="${vx}" y="${vy}" width="${vw}" height="${vh}" fill="${PAPER_COLOR}"/>`;
  }

  body += `<g color="${escapeXml(color)}" stroke="${escapeXml(color)}" fill="none" stroke-linecap="round" stroke-linejoin="round">`;
  switch (shape) {
    case 'castle': {
      const charsBuilt = clampCharsBuilt(opts.charsBuilt ?? 4);
      body += drawCastle(ctx, charsBuilt, destroyed, level);
      break;
    }
    case 'gun':
      body += drawGun(ctx, level);
      break;
    case 'shield':
      body += drawShield(ctx, level);
      break;
    case 'wall':
      body += drawWall(ctx, level);
      break;
    case 'bomb':
      body += drawBomb(ctx, level);
      break;
    case 'burst':
      body += drawBurst(ctx, 1);
      break;
  }

  if (destroyed && shape !== 'castle') {
    body += ctx.wobblyLine([-42, -32, 42, 32], { strokeWidth: 2.8, stroke: ACCENT_RED });
    body += ctx.wobblyLine([-42, 32, 42, -32], { strokeWidth: 2.8, stroke: ACCENT_RED });
  }
  body += CLOSE_GROUP;

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${viewBox}" ` +
    `data-shape="${escapeXml(shape)}" data-seed="${ctx.seed}">${body}</svg>`
  );
}
