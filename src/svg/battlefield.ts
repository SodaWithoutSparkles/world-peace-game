import {
  CASTLE_CHARS,
  type BattleObject,
  type GameState,
  type ObjectType,
  type PlayerId,
  type PlayerState,
} from '../game/types.ts';
import { drawCastle, drawCastleProgressBanner } from './drawCastle.ts';
import { drawBomb, drawGun, drawShield, drawWall } from './drawObjects.ts';
import {
  GRID_COLOR,
  P1_COLOR,
  P2_COLOR,
  PAPER_COLOR,
  clampCharsBuilt,
  clampLevel,
} from './palette.ts';
import { CLOSE_GROUP, createSketchContext, escapeXml, openGroup } from './sketch.ts';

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
  overlaySvg?: string;
}

export function getCastlePosition(
  own: boolean,
  charsBuilt: number,
  portrait: boolean,
  showSlotGuides = false,
): { x: number; y: number } {
  const compact = clampCharsBuilt(charsBuilt) === 4 || showSlotGuides;
  const inset = compact ? 124 : 300;
  const backRow = compact ? 96 : 215;
  return {
    x: portrait ? 300 : own ? inset : 1200 - inset,
    y: portrait ? (own ? 860 - backRow : backRow) : 300,
  };
}

export function getSlotPosition(
  own: boolean,
  slot: number,
  portrait: boolean,
): { x: number; y: number } {
  const lane = Math.floor(slot / 2);
  const depth = slot % 2;
  return {
    x: portrait ? 100 + lane * 200 : own ? 322 + depth * 180 : 878 - depth * 180,
    y: portrait ? (own ? 614 - depth * 122 : 246 + depth * 122) : 102 + lane * 198,
  };
}

function drawGraphDefs(id = 'graph'): string {
  return (
    `<defs><pattern id="${id}" width="24" height="24" patternUnits="userSpaceOnUse">` +
    `<rect width="24" height="24" fill="${PAPER_COLOR}"/>` +
    `<path d="M0 24V0H24" stroke="${GRID_COLOR}" fill="none"/>` +
    `</pattern></defs>`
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
  const { x, y } = getCastlePosition(own, built, Boolean(portrait), options.showSlotGuides);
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
    const { x, y } = getSlotPosition(own, slot, portrait);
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
  if (options.overlaySvg) out += options.overlaySvg;
  return out + CLOSE_GROUP + '</svg>';
}
