import {
  CLOSE_GROUP,
  createSketchContext,
  escapeXml,
  openGroup,
  type SketchContext,
} from './sketch.ts';

export type PlayerId = 'P1' | 'P2';
export type RpsMove = 'rock' | 'paper' | 'scissors';
export type ObjectType = 'gun' | 'shield' | 'wall' | 'bomb';
export type SpriteShape = ObjectType | 'castle' | 'burst';
export type GamePhase = 'rps_commit' | 'rps_reveal' | 'action' | 'finished';
export type GameStatus = 'playing' | 'finished';

export interface CastleState {
  charsBuilt: number;
  hp: number;
  destroyed: boolean;
}

export interface BattleObject {
  id: string;
  slot: number;
  seed: number;
  type: ObjectType;
  level: number;
  hp: number | null;
  maxHp: number | null;
}

export interface PlayerState {
  castle: CastleState;
  objects: readonly BattleObject[];
}

export type GameHistoryEventKind =
  | 'rps_tie'
  | 'rps_win'
  | 'build_castle'
  | 'place_object'
  | 'upgrade_object'
  | 'attack'
  | 'match_win';

export interface GameHistoryEvent {
  round: number;
  kind: GameHistoryEventKind;
  actor?: PlayerId;
  objectType?: ObjectType;
  target?: ObjectType | 'castle';
  damage?: number;
  moves?: Record<PlayerId, RpsMove>;
}

export interface GameState {
  roomId: string;
  round: number;
  actionCount: number;
  phase: GamePhase;
  status: GameStatus;
  winner: PlayerId | null;
  pendingActionPlayer: PlayerId | null;
  commits: Record<PlayerId, string | null>;
  reveals: Record<PlayerId, { move: RpsMove; nonce: string } | null>;
  players: Record<PlayerId, PlayerState>;
  history: readonly GameHistoryEvent[];
}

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

export interface RenderBattlefieldOptions {
  wobble?: number;
  selectedSlot?: number | null;
  selectedPlayer?: PlayerId | null;
  showSlotGuides?: boolean;
}

export const CASTLE_CHARS = ['天', '下', '太', '平'] as const;
export const PAPER_COLOR = '#fffef6';
export const GRID_COLOR = '#c5d9e6';
export const P1_COLOR = '#214ca1';
export const P2_COLOR = '#ba352d';
export const INK_COLOR = '#212531';
export const NEUTRAL_COLOR = '#33313b';
export const ACCENT_RED = '#ce4235';

const SLOT_POSITIONS: ReadonlyArray<{ x: number; y: number }> = [
  { x: 285, y: 122 },
  { x: 455, y: 132 },
  { x: 315, y: 300 },
  { x: 465, y: 304 },
  { x: 278, y: 482 },
  { x: 450, y: 486 },
];

function clampLevel(raw: number | undefined): 1 | 2 | 3 {
  if (raw === undefined || !Number.isFinite(raw)) return 1;
  const n = Math.round(raw);
  if (n <= 1) return 1;
  if (n === 2) return 2;
  return 3;
}

function clampCharsBuilt(raw: number | undefined): 0 | 1 | 2 | 3 | 4 {
  if (raw === undefined || !Number.isFinite(raw)) return 4;
  const n = Math.round(raw);
  if (n <= 0) return 0;
  if (n >= 4) return 4;
  return n as 1 | 2 | 3;
}

function drawGraphDefs(id = 'graph'): string {
  return (
    `<defs><pattern id="${id}" width="24" height="24" patternUnits="userSpaceOnUse">` +
    `<rect width="24" height="24" fill="${PAPER_COLOR}"/>` +
    `<path d="M0 24V0H24" stroke="${GRID_COLOR}" fill="none"/>` +
    `</pattern></defs>`
  );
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

function drawGun(ctx: SketchContext, level: 1 | 2 | 3): string {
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

function drawShield(ctx: SketchContext, level: 1 | 2 | 3): string {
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

function drawWall(ctx: SketchContext, level: 1 | 2 | 3): string {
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

function drawBomb(ctx: SketchContext, level: 1 | 2 | 3): string {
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

function drawBurst(ctx: SketchContext, scale = 1): string {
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

function drawCastle(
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

function drawHandChar(ctx: SketchContext, ch: (typeof CASTLE_CHARS)[number], strokeWidth = 2.6): string {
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

function drawCastleProgressBanner(
  ctx: SketchContext,
  castle: CastleState,
  color: string,
): string {
  const charsBuilt = clampCharsBuilt(castle.charsBuilt);
  const hp = Math.max(0, Math.min(charsBuilt, Math.round(castle.hp)));
  let out = `<g stroke="${escapeXml(color)}" fill="none" stroke-linecap="round" stroke-linejoin="round">`;

  for (let i = 0; i < 4; i++) {
    const cx = -57 + i * 38;
    const cy = 0;
    const ch = CASTLE_CHARS[i];
    const isBuilt = i < charsBuilt;
    const isDamaged = isBuilt && i >= hp;
    const isRuin = castle.destroyed;

    out += openGroup(cx, cy);
    // Notebook square frame
    out += `<rect x="-16" y="-16" width="32" height="32" rx="3" fill="${PAPER_COLOR}" fill-opacity="${isBuilt ? '0.95' : '0.55'}" stroke="${escapeXml(color)}" stroke-width="${isBuilt ? '1.8' : '1.1'}" ${isBuilt ? '' : 'stroke-dasharray="4 3" opacity="0.42"'}/>`;

    if (isBuilt) {
      out += drawHandChar(ctx, ch, 2.5);
    } else {
      out += `<g opacity="0.22">${drawHandChar(ctx, ch, 1.5)}</g>`;
    }

    if (isDamaged || (isRuin && i === 0 && charsBuilt === 0)) {
      out += ctx.wobblyLine([-14, -14, 14, 14], { strokeWidth: 2.8, stroke: ACCENT_RED });
      out += ctx.wobblyLine([-14, 14, 14, -14], { strokeWidth: 2.8, stroke: ACCENT_RED });
    }
    out += CLOSE_GROUP;
  }

  out += CLOSE_GROUP;
  return out;
}

function drawObjectBadge(
  ctx: SketchContext,
  obj: BattleObject,
  color: string,
): string {
  const level = clampLevel(obj.level);
  let out = `<g stroke="${escapeXml(color)}" fill="none" stroke-linecap="round" stroke-linejoin="round">`;
  // Level pips on the left
  for (let i = 0; i < level; i++) {
    const px = -24 + i * 9;
    out += `<circle cx="${px}" cy="0" r="3" fill="${escapeXml(color)}" stroke="${escapeXml(color)}" stroke-width="1"/>`;
  }
  // Defense HP pips on the right when applicable
  if (obj.maxHp !== null && obj.hp !== null && obj.maxHp > 0) {
    const maxHp = Math.max(1, Math.min(8, Math.round(obj.maxHp)));
    const hp = Math.max(0, Math.min(maxHp, Math.round(obj.hp)));
    for (let i = 0; i < maxHp; i++) {
      const hx = 4 + i * 8;
      const alive = i < hp;
      out += ctx.wobblyLine([hx, -3, hx + 5, -3, hx + 5, 3, hx, 3, hx, -3], {
        strokeWidth: 1.3,
        fill: alive ? color : PAPER_COLOR,
      });
    }
  }
  out += CLOSE_GROUP;
  return out;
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

function renderPlayerSide(
  state: GameState,
  playerId: PlayerId,
  options: RenderBattlefieldOptions,
): string {
  const isP2 = playerId === 'P2';
  const color = isP2 ? P2_COLOR : P1_COLOR;
  const player = state.players[playerId];
  const wobble = options.wobble ?? 1;
  const baseSeed = (isP2 ? 2000 : 1000) + state.round * 31 + state.actionCount * 7;

  let out = `<g color="${color}" data-player="${playerId}">`;
  // Mirrored geometry group for castle & battlefield objects
  out += openGroup(isP2 ? 1200 : 0, 0, 0, 1, isP2 ? -1 : 1, color);

  // Castle on flank
  const castleCtx = createSketchContext(baseSeed + 17, wobble);
  const charsBuilt = clampCharsBuilt(player.castle.charsBuilt);
  out += openGroup(134 + castleCtx.j(3), 336 + castleCtx.j(4), castleCtx.j(3), 1.38);
  out += drawCastle(castleCtx, charsBuilt, player.castle.destroyed, charsBuilt >= 3 ? 2 : 1);
  out += CLOSE_GROUP;

  // Slot guides & objects
  const usedSlots = new Set<number>();
  for (const obj of player.objects) {
    if (obj.slot < 0 || obj.slot >= SLOT_POSITIONS.length) continue;
    usedSlots.add(obj.slot);
    const pos = SLOT_POSITIONS[obj.slot];
    const objCtx = createSketchContext(obj.seed, wobble);
    const level = clampLevel(obj.level);
    const scale = 0.85 + level * 0.1;

    out += openGroup(pos.x + objCtx.j(3), pos.y + objCtx.j(4), objCtx.j(5), scale);
    switch (obj.type) {
      case 'gun':
        out += drawGun(objCtx, level);
        break;
      case 'shield':
        out += drawShield(objCtx, level);
        break;
      case 'wall':
        out += drawWall(objCtx, level);
        break;
      case 'bomb':
        out += drawBomb(objCtx, level);
        break;
    }
    out += CLOSE_GROUP;

    // Attack trajectory ink arcs for guns
    if (obj.type === 'gun') {
      const arcSeed = objCtx.seed + 5;
      const arcCtx = createSketchContext(arcSeed, wobble);
      const startX = pos.x + 48;
      const startY = pos.y - 26;
      const endX = Math.min(585, startX + 120);
      out += `<g opacity="0.45">`;
      for (let i = 0; i < 4; i++) {
        const t = i / 4;
        const ax = startX + t * (endX - startX);
        const ay = startY - 36 * Math.sin(t * Math.PI);
        out += arcCtx.thin(ax, ay, ax + 10, ay + (t - 0.35) * 9);
      }
      out += CLOSE_GROUP;
    }
  }

  if (options.showSlotGuides) {
    const guideCtx = createSketchContext(baseSeed + 51, wobble * 0.6);
    for (let slot = 0; slot < SLOT_POSITIONS.length; slot++) {
      const pos = SLOT_POSITIONS[slot];
      const isSelected = options.selectedPlayer === playerId && options.selectedSlot === slot;
      if (!usedSlots.has(slot) || isSelected) {
        out += `<circle cx="${pos.x}" cy="${pos.y}" r="${isSelected ? 42 : 26}" ` +
          `fill="none" stroke="${color}" stroke-width="${isSelected ? 2.4 : 1.2}" ` +
          `stroke-dasharray="${isSelected ? '7 4' : '4 5'}" opacity="${isSelected ? 0.9 : 0.32}"/>`;
      } else {
        void guideCtx;
      }
    }
  }

  out += CLOSE_GROUP; // end mirrored group

  // Upright (non-mirrored) labels: 天下太平 banner & object level/HP badges
  const bannerCtx = createSketchContext(baseSeed + 99, wobble * 0.7);
  const bannerX = isP2 ? 1200 - 134 : 134;
  out += openGroup(bannerX, 154);
  out += drawCastleProgressBanner(bannerCtx, player.castle, color);
  out += CLOSE_GROUP;

  // Player badge stamp above castle
  const labelX = isP2 ? 1200 - 134 : 134;
  out += `<text x="${labelX}" y="112" text-anchor="middle" fill="${color}" font-family="ui-monospace, Consolas, monospace" font-size="16" font-weight="bold">${playerId}</text>`;

  for (const obj of player.objects) {
    if (obj.slot < 0 || obj.slot >= SLOT_POSITIONS.length) continue;
    const pos = SLOT_POSITIONS[obj.slot];
    const ux = isP2 ? 1200 - pos.x : pos.x;
    const uy = pos.y + 49;
    const badgeCtx = createSketchContext(obj.seed + 13, wobble * 0.5);
    out += openGroup(ux, uy);
    out += drawObjectBadge(badgeCtx, obj, color);
    out += CLOSE_GROUP;
  }

  out += CLOSE_GROUP;
  return out;
}

/**
 * Renders the full 1200x600 graph-paper battlefield SVG.
 */
export function renderBattlefieldSvg(
  state: GameState,
  options: RenderBattlefieldOptions = {},
): string {
  const wobble = options.wobble ?? 1;
  const centerSeed = 500 + state.round * 19 + state.actionCount * 11;
  const centerCtx = createSketchContext(centerSeed, wobble);

  let out =
    `<svg id="board" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 600" ` +
    `role="img" aria-label="天下太平 Battlefield">`;
  out += drawGraphDefs('graph');
  out += `<rect width="1200" height="600" fill="url(#graph)"/>`;
  out += `<g fill="none" stroke-linejoin="round" stroke-linecap="round">`;

  // Center ink divider line
  out += `<g stroke="${GRID_COLOR}" opacity="0.85">`;
  out += centerCtx.thin(600, 24, 600, 576);
  out += CLOSE_GROUP;

  // Render P1 (left) and P2 (right)
  out += renderPlayerSide(state, 'P1', options);
  out += renderPlayerSide(state, 'P2', options);

  // Center clash burst + impact markers on recent attacks or match finish
  const recentAttack = [...state.history].reverse().find((ev) => ev.kind === 'attack' || ev.kind === 'match_win');
  if (recentAttack || state.status === 'finished') {
    const impactX = recentAttack?.actor === 'P1' ? 685 : recentAttack?.actor === 'P2' ? 515 : 600;
    const impactY = 298 + centerCtx.j(14);
    out += openGroup(impactX, impactY, 6 + centerCtx.j(8), 0.92, 1, NEUTRAL_COLOR);
    out += drawBurst(centerCtx, 0.9);
    for (const sign of [1, -1]) {
      for (let i = 0; i < 9; i++) {
        out += centerCtx.thin(centerCtx.j(2), sign * (90 + i * 10), centerCtx.j(2), sign * (95 + i * 10));
      }
    }
    out += CLOSE_GROUP;
  } else {
    // Subtle center ink spark at round start
    out += openGroup(600, 300, 0, 0.36, 1, NEUTRAL_COLOR);
    out += `<g opacity="0.38">${drawBurst(centerCtx, 0.85)}</g>`;
    out += CLOSE_GROUP;
  }

  // Decorative background ink stars
  const starPositions: ReadonlyArray<[number, number]> = [
    [64, 62],
    [548, 72],
    [652, 526],
    [1136, 62],
  ];
  for (const [sx, sy] of starPositions) {
    out += `<g stroke="${NEUTRAL_COLOR}" opacity="0.28">${centerCtx.star(sx, sy, 9, 5, 1.5)}</g>`;
  }

  out += CLOSE_GROUP;
  out += `</svg>`;
  return out;
}
