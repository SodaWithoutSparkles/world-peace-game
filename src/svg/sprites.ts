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
  | 'rps_forfeit'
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
  localRole?: PlayerId;
  portrait?: boolean;
  paper?: boolean;
  mode?: 'idle' | 'build' | 'place' | 'upgrade' | 'attack' | 'target';
  selectedAttackerId?: string;
  labels?: {
    you: string;
    opponent: string;
    castle: string;
    slot: string;
    objects: Record<ObjectType, string | { name: string }>;
  };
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

function drawObjectBadge(obj: BattleObject, color: string): string {
  // Center the level dots and remaining durability together under each sprite.
  const level = clampLevel(obj.level);
  const maxHp = Math.min(6, obj.maxHp ?? 0);
  const width = level * 9 + (maxHp ? maxHp * 8 + 6 : 0);
  let out = `<g fill="${color}" transform="translate(${-width / 2} 0)">`;
  for (let i = 0; i < level; i++) {
    out += `<circle cx="${i * 9 + 4.5}" r="3.1"/>`;
  }
  for (let i = 0; i < maxHp; i++) {
    const x = level * 9 + 7 + i * 8;
    const fill = i < (obj.hp ?? 0) ? color : PAPER_COLOR;
    out += `<rect x="${x}" y="-3" width="5" height="6" rx="0.5" fill="${fill}" stroke="${color}" stroke-width="1.2"/>`;
  }
  return out + CLOSE_GROUP;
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

function isDefense(obj: BattleObject): boolean {
  return (obj.type === 'wall' || obj.type === 'shield') && (obj.hp ?? 0) > 0;
}

// Each unit is one large tap target, including the gaps between its pen strokes.
// Only legal moves enter the tab order or carry an action for the app to handle.
function boardItem(
  kind: 'castle' | 'object' | 'slot',
  playerId: PlayerId,
  label: string,
  active: boolean,
  attributes = '',
): string {
  const action = active
    ? `role="button" tabindex="0" data-action="board-${kind}" style="cursor:pointer;touch-action:manipulation"`
    : 'role="img"';
  return `<g ${action} data-player="${playerId}" aria-label="${escapeXml(label)}" ${attributes}>`;
}

function drawHighlight(width: number, height: number, selected = false): string {
  return (
    `<rect x="${-width / 2}" y="${-height / 2}" width="${width}" height="${height}" rx="22" ` +
    `stroke="currentColor" stroke-width="3" ${selected ? '' : 'stroke-dasharray="10 8"'} ` +
    `fill="currentColor" fill-opacity="${selected ? 0.14 : 0.055}"/>`
  );
}

function drawBase(
  player: PlayerState,
  playerId: PlayerId,
  name: string,
  color: string,
  options: RenderBattlefieldOptions,
): string {
  const { castle } = player;
  const { portrait, wobble, mode } = options;
  const own = playerId === (options.localRole ?? 'P1');
  const built = clampCharsBuilt(castle.charsBuilt);
  const building = own && mode === 'build' && built < 4;
  const targeting = !own && mode === 'target' && !player.objects.some(isDefense);
  const active = building || targeting;
  const label = options.labels?.castle ?? 'Castle';
  const seed = playerId === 'P1' ? 1000 : 2000;

  // Keep the base centered until the player unlocks space for weapons.
  const compact = built === 4 || options.showSlotGuides;
  const inset = compact ? 124 : 300;
  const x = portrait ? 300 : own ? inset : 1200 - inset;
  const backRow = compact ? 96 : 215;
  const y = portrait ? (own ? 860 - backRow : backRow) : 300;
  const next = building && built !== 4 ? ` · ${CASTLE_CHARS[built]}` : '';
  let out = openGroup(x, y);
  out += boardItem('castle', playerId, `${name} · ${label} · ${castle.hp}/4${next}`, active);
  if (active) {
    out += portrait
      ? drawHighlight(570, compact ? 168 : 240)
      : drawHighlight(compact ? 222 : 330, 548);
  }

  // Keep the hand lettering upright for both players, including when P2 is local.
  out += openGroup(portrait ? 190 : 0, portrait ? 0 : -76, 0, portrait ? 1.95 : 2.48);
  out += drawCastleProgressBanner(createSketchContext(seed + 99, wobble), castle, color, building);
  out += CLOSE_GROUP;

  out += openGroup(portrait ? -190 : 0, portrait ? 0 : -222);
  out += `<g fill="${color}" text-anchor="middle" font-size="32" font-weight="bold">`;
  out += `<text y="-5">${escapeXml(name)}</text>`;
  out += `<path d="M-34 38 C-60 20 -44 8 -34 19 C-24 8 -8 20 -34 38Z"/>`;
  out += `<text x="16" y="38">${castle.hp}/4</text></g>`;
  out += CLOSE_GROUP;

  const scale = portrait ? (compact ? 1 : 1.34) : compact ? 1.28 : 1.42;
  out += openGroup(0, portrait ? 18 : 164, 0, scale, own ? 1 : -1, color);
  // A faint outline gives the first turn a recognizable place to write.
  if (built === 0 && !castle.destroyed) {
    out += `<g opacity=".18">${drawCastle(createSketchContext(seed, wobble), 4, false, 2)}</g>`;
  }
  out += drawCastle(createSketchContext(seed + 17, wobble), built, castle.destroyed, built >= 3 ? 2 : 1);
  return out + CLOSE_GROUP + CLOSE_GROUP + CLOSE_GROUP;
}

function drawUnit(obj: BattleObject, own: boolean, portrait: boolean, color: string, wobble: number): string {
  const level = clampLevel(obj.level);
  const ctx = createSketchContext(obj.seed, wobble);
  const scale = (portrait ? 0.86 : 1.22) + (level - 1) * 0.04;
  const mirror = own ? 1 : -1;
  const offset = obj.type === 'gun' ? -10 * mirror : 0;
  const draw = { gun: drawGun, wall: drawWall, shield: drawShield, bomb: drawBomb }[obj.type];
  let out = openGroup(offset, 0, ctx.j(3), scale, mirror, color);
  out += draw(ctx, level);
  out += CLOSE_GROUP;
  out += openGroup(0, portrait ? 45 : 69, 0, portrait ? 1.5 : 1.9);
  out += drawObjectBadge(obj, color);
  return out + CLOSE_GROUP;
}

function renderPlayerSide(
  state: GameState,
  playerId: PlayerId,
  options: RenderBattlefieldOptions,
): string {
  const { mode, labels, portrait = false, wobble = 1 } = options;
  const own = playerId === (options.localRole ?? 'P1');
  const name = (own ? labels?.you : labels?.opponent) ?? playerId;
  const color = playerId === 'P1' ? P1_COLOR : P2_COLOR;
  const player = state.players[playerId];
  let out = `<g color="${color}" data-player="${playerId}">`;
  out += drawBase(player, playerId, name, color, options);

  // Slot pairs run from the castle toward the center in either orientation.
  const placing = own && (mode === 'place' || options.showSlotGuides);
  for (let slot = 0; slot < 6; slot++) {
    const obj = player.objects.find(o => o.slot === slot);
    if (!obj && !placing) continue;
    const lane = Math.floor(slot / 2);
    const depth = slot % 2;
    const x = portrait ? 100 + lane * 200 : own ? 322 + depth * 180 : 878 - depth * 180;
    const y = portrait ? (own ? 614 - depth * 122 : 246 + depth * 122) : 102 + lane * 198;
    out += openGroup(x, y);
    if (obj) {
      const active = own
        ? (mode === 'upgrade' && obj.level < 3) || (mode === 'attack' && (obj.type === 'bomb' || obj.type === 'gun'))
        : mode === 'target' && isDefense(obj);
      const selected = own && mode === 'target' && obj.id === options.selectedAttackerId;
      const copy = labels?.objects[obj.type] ?? obj.type;
      const title = typeof copy === 'string' ? copy : copy.name;
      const hp = obj.hp === null ? '' : ` · HP ${obj.hp}/${obj.maxHp}`;
      const label = `${name} · ${title} #${slot + 1} · Lv.${obj.level}${hp}`;
      out += boardItem('object', playerId, label, active, `data-object-id="${escapeXml(obj.id)}" data-slot="${slot}"`);
      if (active || selected) out += drawHighlight(166, portrait ? 114 : 176, selected);
      out += drawUnit(obj, own, portrait, color, wobble);
    } else {
      const selected = options.selectedPlayer === playerId && options.selectedSlot === slot;
      const label = (labels?.slot ?? 'Slot #{slot}').replace('{slot}', String(slot + 1));
      out += boardItem('slot', playerId, label, true, `data-slot="${slot}"`);
      out += `<rect x="-82" y="-57" width="164" height="114" fill="transparent"/>`;
      out += `<circle r="48" stroke="${color}" stroke-width="3" stroke-dasharray="9 7" fill="${color}" fill-opacity="${selected ? 0.16 : 0.06}"/>`;
      out += `<path d="M-15 0H15M0 -15V15" stroke="${color}" stroke-width="4"/>`;
    }
    out += CLOSE_GROUP + CLOSE_GROUP;
  }
  return out + CLOSE_GROUP;
}

/** The two layouts keep the text upright and put the local player on the left or bottom. */
export function renderBattlefieldSvg(
  state: GameState,
  options: RenderBattlefieldOptions = {},
): string {
  const { portrait, paper = true } = options;
  const [width, height] = portrait ? [600, 860] : [1200, 600];
  let out =
    `<svg id="board" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" ` +
    `width="100%" height="100%" role="group" aria-label="天下太平">`;
  if (paper) {
    out += drawGraphDefs('graph');
    out += `<rect width="${width}" height="${height}" fill="url(#graph)"/>`;
  }
  out += `<g fill="none" stroke-linejoin="round" stroke-linecap="round">`;
  const line = portrait ? 'M20 430H580' : 'M600 20V580';
  out += `<path d="${line}" stroke="#9e9387" stroke-width="2" stroke-dasharray="10 10" opacity=".7"/>`;
  out += renderPlayerSide(state, 'P1', options);
  out += renderPlayerSide(state, 'P2', options);
  return out + CLOSE_GROUP + '</svg>';
}
