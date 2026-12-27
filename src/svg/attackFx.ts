import type { GameOp, GameState, PlayerId } from '../game/types.ts';
import { getCastlePosition, getSlotPosition } from './battlefield.ts';
import { drawBomb, drawBurst } from './drawObjects.ts';
import { P1_COLOR, P2_COLOR, PAPER_COLOR, clampLevel } from './palette.ts';
import { CLOSE_GROUP, createSketchContext, openGroup } from './sketch.ts';

export interface AttackFxHit {
  kind: 'object' | 'castle';
  slot?: number;
  damage: number;
  destroyed: boolean;
}

export interface AttackFx {
  attackerPlayer: PlayerId;
  defenderPlayer: PlayerId;
  weapon: 'gun' | 'bomb';
  level: 1 | 2 | 3;
  attackerSlot: number;
  defenderCharsBuilt: number;
  seed: number;
  primary: AttackFxHit;
  splash: AttackFxHit[];
  startedAt: number;
}

export const GUN_FX_MS = 1050;
export const BOMB_FX_MS = 1350;

export function attackFxDurationMs(fx: AttackFx): number {
  return fx.weapon === 'bomb' ? BOMB_FX_MS : GUN_FX_MS;
}

function isDefenseWithHp(obj: { type: string; hp: number | null }): boolean {
  return (obj.type === 'wall' || obj.type === 'shield') && (obj.hp ?? 0) > 0;
}

export function buildAttackFx(
  prev: GameState,
  next: GameState,
  op: GameOp,
  startedAt = Date.now(),
): AttackFx | null {
  if (op.type !== 'action' || op.action.type !== 'attack') return null;

  const action = op.action;
  const attackerPlayer = op.playerId;
  const defenderPlayer: PlayerId = attackerPlayer === 'P1' ? 'P2' : 'P1';
  const attacker = prev.players[attackerPlayer].objects.find(
    (obj) => obj.id === action.attackerObjectId,
  );
  if (!attacker || (attacker.type !== 'gun' && attacker.type !== 'bomb')) return null;

  const prevDefs = prev.players[defenderPlayer].objects.filter(isDefenseWithHp);
  const nextDefs = next.players[defenderPlayer].objects;
  const prevCastle = prev.players[defenderPlayer].castle;
  const nextCastle = next.players[defenderPlayer].castle;
  const castleDamage = Math.max(0, prevCastle.hp - nextCastle.hp);
  const castleDestroyed = nextCastle.destroyed && !prevCastle.destroyed;

  const hits: AttackFxHit[] = [];
  for (const prevObj of prevDefs) {
    const nextObj = nextDefs.find((obj) => obj.id === prevObj.id);
    const prevHp = prevObj.hp ?? 0;
    const nextHp = nextObj?.hp ?? 0;
    const dmg = prevHp - nextHp;
    if (dmg > 0 || !nextObj) {
      hits.push({
        kind: 'object',
        slot: prevObj.slot,
        damage: Math.max(dmg, 0),
        destroyed: !nextObj,
      });
    }
  }
  if (castleDamage > 0 || castleDestroyed) {
    hits.push({
      kind: 'castle',
      damage: castleDamage || attacker.level + (attacker.type === 'bomb' ? 1 : 0),
      destroyed: castleDestroyed,
    });
  }

  if (hits.length === 0) return null;

  const primaryObj = prevDefs.find((obj) => obj.id === action.targetObjectId) ?? prevDefs[0];
  const primaryIdx = primaryObj
    ? hits.findIndex((h) => h.kind === 'object' && h.slot === primaryObj.slot)
    : hits.findIndex((h) => h.kind === 'castle');
  const resolvedPrimaryIdx = primaryIdx >= 0 ? primaryIdx : 0;
  const primary = hits[resolvedPrimaryIdx];
  const splash = hits.filter((_, i) => i !== resolvedPrimaryIdx);

  return {
    attackerPlayer,
    defenderPlayer,
    weapon: attacker.type,
    level: clampLevel(attacker.level),
    attackerSlot: attacker.slot,
    defenderCharsBuilt: prevCastle.charsBuilt,
    seed: attacker.seed,
    primary,
    splash,
    startedAt,
  };
}

function fmt(n: number): string {
  return n.toFixed(1);
}

function hitPoint(
  hit: AttackFxHit,
  defenderOwn: boolean,
  charsBuilt: number,
  portrait: boolean,
): { x: number; y: number } {
  if (hit.kind === 'object' && hit.slot !== undefined) {
    return getSlotPosition(defenderOwn, hit.slot, portrait);
  }
  const base = getCastlePosition(defenderOwn, charsBuilt, portrait);
  return { x: base.x, y: portrait ? base.y + 18 : base.y + 120 };
}

function curvePath(
  from: { x: number; y: number },
  to: { x: number; y: number },
  lift: number,
  portrait: boolean,
): string {
  const mx = portrait
    ? Math.max(28, Math.min(572, (from.x + to.x) / 2 + lift * 0.45))
    : (from.x + to.x) / 2;
  const my = portrait ? (from.y + to.y) / 2 : Math.max(28, (from.y + to.y) / 2 - lift);
  return `M${fmt(from.x)} ${fmt(from.y)} Q${fmt(mx)} ${fmt(my)} ${fmt(to.x)} ${fmt(to.y)}`;
}

function smilOpacity(
  start: number,
  end: number,
  elapsed: number,
  values: string,
  keyTimes: string,
): string {
  const dur = Math.max(0.05, end - start);
  const begin = start - elapsed;
  return `<animate attributeName="opacity" begin="${begin.toFixed(3)}s" dur="${dur.toFixed(3)}s" values="${values}" keyTimes="${keyTimes}" fill="freeze"/>`;
}

function renderPulseRing(
  pos: { x: number; y: number },
  radius: number,
  color: string,
  start: number,
  end: number,
  elapsed: number,
  dashed: boolean,
): string {
  if (elapsed >= end) return '';
  const dash = dashed ? ' stroke-dasharray="10 7"' : '';
  return (
    `<g transform="translate(${fmt(pos.x)} ${fmt(pos.y)})" opacity="0">` +
    `<circle r="${radius}" stroke="${color}" stroke-width="4" fill="${color}" fill-opacity="0.1"${dash}/>` +
    smilOpacity(start, end, elapsed, '0;1;1;0', '0;0.15;0.75;1') +
    CLOSE_GROUP
  );
}

function renderBurstImpact(
  pos: { x: number; y: number },
  color: string,
  seed: number,
  wobble: number,
  scale: number,
  start: number,
  end: number,
  elapsed: number,
  reducedMotion: boolean,
): string {
  if (elapsed >= end) return '';
  const ctx = createSketchContext(seed, wobble);
  const dur = Math.max(0.05, end - start);
  const begin = start - elapsed;
  const pop = reducedMotion
    ? ''
    : `<animateTransform attributeName="transform" type="scale" begin="${begin.toFixed(3)}s" dur="${dur.toFixed(3)}s" values="${(scale * 0.35).toFixed(2)};${(scale * 1.12).toFixed(2)};${scale.toFixed(2)}" keyTimes="0;0.22;1" fill="freeze"/>`;
  const inner = reducedMotion ? `<g transform="scale(${scale.toFixed(2)})">${drawBurst(ctx, 1)}</g>` : drawBurst(ctx, 1);
  return (
    `<g transform="translate(${fmt(pos.x)} ${fmt(pos.y)})" opacity="0">` +
    `<g stroke="${color}" fill="none" stroke-linecap="round" stroke-linejoin="round">` +
    pop +
    inner +
    `</g>` +
    smilOpacity(start, end, elapsed, '0;1;1;0', '0;0.12;0.58;1') +
    CLOSE_GROUP
  );
}

function renderDamageLabel(
  pos: { x: number; y: number },
  damage: number,
  color: string,
  start: number,
  end: number,
  elapsed: number,
  reducedMotion: boolean,
): string {
  if (damage <= 0 || elapsed >= end) return '';
  const dur = Math.max(0.05, end - start);
  const begin = start - elapsed;
  const rise = reducedMotion
    ? ''
    : `<animateTransform attributeName="transform" type="translate" begin="${begin.toFixed(3)}s" dur="${dur.toFixed(3)}s" from="0 0" to="0 -34" fill="freeze"/>`;
  return (
    `<g transform="translate(${fmt(pos.x)} ${fmt(pos.y - 26)})" opacity="0">` +
    `<g>${rise}<text text-anchor="middle" font-size="36" font-weight="bold" fill="${color}" stroke="${PAPER_COLOR}" stroke-width="7" stroke-linejoin="round" paint-order="stroke">-${damage}</text></g>` +
    smilOpacity(start, end, elapsed, '0;1;1;0', '0;0.15;0.65;1') +
    CLOSE_GROUP
  );
}

function renderCannonball(
  path: string,
  color: string,
  level: 1 | 2 | 3,
  seed: number,
  wobble: number,
  start: number,
  end: number,
  elapsed: number,
): string {
  if (elapsed >= end) return '';
  const ctx = createSketchContext(seed + 53, wobble);
  const r = 11 + level * 2.2;
  const dur = Math.max(0.05, end - start);
  const begin = start - elapsed;
  return (
    `<g opacity="0" stroke="${color}" fill="none" stroke-linecap="round" stroke-linejoin="round">` +
    `<animateMotion begin="${begin.toFixed(3)}s" dur="${dur.toFixed(3)}s" path="${path}" rotate="auto" calcMode="spline" keySplines="0.2 0 0.65 1" keyTimes="0;1" fill="freeze"/>` +
    smilOpacity(start, end, elapsed, '0;1;1;0', '0;0.08;0.92;1') +
    ctx.oval(0, 0, r, r, 2.8, PAPER_COLOR) +
    ctx.shade(-r * 0.45, -r * 0.45, Math.round(r * 0.45), r * 0.9) +
    ctx.thin(-r - 4, -5, -r - 18, -7) +
    ctx.thin(-r - 6, 0, -r - 24, 0) +
    ctx.thin(-r - 4, 5, -r - 18, 7) +
    CLOSE_GROUP
  );
}

function renderFlyingBomb(
  path: string,
  color: string,
  level: 1 | 2 | 3,
  seed: number,
  wobble: number,
  portrait: boolean,
  attackerOwn: boolean,
  start: number,
  end: number,
  elapsed: number,
): string {
  if (elapsed >= end) return '';
  const ctx = createSketchContext(seed, wobble);
  const scale = portrait ? 0.92 : 1.15;
  const dur = Math.max(0.05, end - start);
  const begin = start - elapsed;
  const spinDeg = attackerOwn ? 320 : -320;
  return (
    `<g opacity="0">` +
    `<animateMotion begin="${begin.toFixed(3)}s" dur="${dur.toFixed(3)}s" path="${path}" calcMode="spline" keySplines="0.25 0.05 0.7 1" keyTimes="0;1" fill="freeze"/>` +
    smilOpacity(start, end, elapsed, '0;1;1;0', '0;0.06;0.94;1') +
    openGroup(0, 0, 0, scale, 1, color) +
    `<animateTransform attributeName="transform" type="rotate" additive="sum" begin="${begin.toFixed(3)}s" dur="${dur.toFixed(3)}s" from="0" to="${spinDeg}" fill="freeze"/>` +
    drawBomb(ctx, level) +
    CLOSE_GROUP +
    CLOSE_GROUP
  );
}

export interface RenderAttackFxOptions {
  localRole: PlayerId;
  portrait: boolean;
  wobble: number;
  elapsedMs?: number;
  reducedMotion?: boolean;
}

export function renderAttackFx(fx: AttackFx, options: RenderAttackFxOptions): string {
  const { localRole, portrait, wobble, reducedMotion = false } = options;
  const elapsed = Math.max(0, (options.elapsedMs ?? 0) / 1000);
  const totalSec = attackFxDurationMs(fx) / 1000;
  if (elapsed >= totalSec) return '';

  const attackerOwn = fx.attackerPlayer === localRole;
  const defenderOwn = !attackerOwn;
  const color = fx.attackerPlayer === 'P1' ? P1_COLOR : P2_COLOR;
  const mirror = attackerOwn ? 1 : -1;
  const scale = (portrait ? 0.86 : 1.22) + (fx.level - 1) * 0.04;

  const originSlot = getSlotPosition(attackerOwn, fx.attackerSlot, portrait);
  const from =
    fx.weapon === 'gun'
      ? { x: originSlot.x + mirror * 38 * scale, y: originSlot.y - 24 * scale }
      : originSlot;
  const to = hitPoint(fx.primary, defenderOwn, fx.defenderCharsBuilt, portrait);

  const isBomb = fx.weapon === 'bomb';
  const flightStart = isBomb ? 0.04 : 0.05;
  const flightEnd = isBomb ? 0.56 : 0.42;
  const impactStart = flightEnd - 0.03;
  const impactEnd = isBomb ? 1.15 : 0.96;
  const path = curvePath(from, to, isBomb ? 130 : 48, portrait);

  let out = `<g class="fx-layer" pointer-events="none" aria-hidden="true">`;

  // Highlight attacker slot so the player sees immediately which unit attacked.
  out += renderPulseRing(originSlot, portrait ? 54 : 74, color, 0, isBomb ? 0.85 : 0.88, elapsed, true);

  // Dashed trajectory arc connecting origin and target.
  out += `<path d="${path}" stroke="${color}" stroke-width="3.2" stroke-dasharray="11 9" fill="none" opacity="0">`;
  out += smilOpacity(0.02, totalSec - 0.06, elapsed, '0;0.75;0.75;0', '0;0.14;0.72;1');
  out += `</path>`;

  if (fx.weapon === 'gun' && !reducedMotion) {
    out += renderBurstImpact(from, color, fx.seed + 19, wobble, portrait ? 0.34 : 0.44, 0, 0.28, elapsed, false);
    out += renderCannonball(path, color, fx.level, fx.seed, wobble, flightStart, flightEnd, elapsed);
  } else if (isBomb && !reducedMotion) {
    out += renderFlyingBomb(path, color, fx.level, fx.seed, wobble, portrait, attackerOwn, flightStart, flightEnd, elapsed);
  }

  // Primary target impact burst, ring, and damage number.
  const primaryBurstScale = isBomb ? (portrait ? 0.95 : 1.2) + (fx.level - 1) * 0.08 : portrait ? 0.62 : 0.78;
  out += renderPulseRing(
    to,
    fx.primary.kind === 'castle' ? (portrait ? 68 : 92) : portrait ? 54 : 72,
    color,
    reducedMotion ? 0 : impactStart,
    totalSec - 0.05,
    elapsed,
    false,
  );
  out += renderBurstImpact(
    to,
    color,
    fx.seed + 71,
    wobble,
    primaryBurstScale,
    reducedMotion ? 0 : impactStart,
    impactEnd,
    elapsed,
    reducedMotion,
  );
  out += renderDamageLabel(
    to,
    fx.primary.damage,
    color,
    reducedMotion ? 0 : impactStart + 0.04,
    totalSec - 0.04,
    elapsed,
    reducedMotion,
  );

  // Bomb carryover splashes to additional damaged defenses or the castle.
  fx.splash.forEach((hit, idx) => {
    const splashPos = hitPoint(hit, defenderOwn, fx.defenderCharsBuilt, portrait);
    const splashPath = curvePath(to, splashPos, 36, portrait);
    const sStart = reducedMotion ? 0 : impactStart + 0.08 + idx * 0.06;
    const sEnd = Math.min(totalSec, sStart + 0.62);
    out += `<path d="${splashPath}" stroke="${color}" stroke-width="2.6" stroke-dasharray="8 7" fill="none" opacity="0">`;
    out += smilOpacity(sStart, totalSec - 0.04, elapsed, '0;0.7;0.7;0', '0;0.18;0.7;1');
    out += `</path>`;
    out += renderPulseRing(
      splashPos,
      hit.kind === 'castle' ? (portrait ? 64 : 88) : portrait ? 48 : 66,
      color,
      sStart,
      totalSec - 0.04,
      elapsed,
      false,
    );
    out += renderBurstImpact(
      splashPos,
      color,
      fx.seed + 131 + idx * 17,
      wobble,
      portrait ? 0.68 : 0.84,
      sStart,
      sEnd,
      elapsed,
      reducedMotion,
    );
    out += renderDamageLabel(
      splashPos,
      hit.damage,
      color,
      sStart + 0.04,
      totalSec - 0.02,
      elapsed,
      reducedMotion,
    );
  });

  return out + CLOSE_GROUP;
}
