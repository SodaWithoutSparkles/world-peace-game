import { applyPlayerAction } from '../game/actions.ts';
import {
  MAX_OBJECTS_PER_PLAYER,
  type BattleObject,
  type GameState,
  type ObjectType,
  type PlayerAction,
  type PlayerId,
  type PlayerState,
  type RpsMove,
} from '../game/types.ts';

export type BotDifficulty = 'easy' | 'medium' | 'hard';

export const BOT_DIFFICULTIES: readonly BotDifficulty[] = ['easy', 'medium', 'hard'];

const RPS_MOVES: readonly RpsMove[] = ['rock', 'paper', 'scissors'];
const OBJECT_TYPES: readonly ObjectType[] = ['gun', 'shield', 'wall', 'bomb'];
const WIN_SCORE = 1_000_000;

function otherPlayer(playerId: PlayerId): PlayerId {
  return playerId === 'P1' ? 'P2' : 'P1';
}

function clamp01(rng: () => number): number {
  const r = rng();
  if (!Number.isFinite(r)) return 0;
  return Math.min(1, Math.max(0, r));
}

function uniformIndex(rng: () => number, n: number): number {
  if (n <= 1) return 0;
  const r = rng();
  const v = Number.isFinite(r) ? Math.min(0.999999999, Math.max(0, r)) : 0;
  return Math.min(n - 1, Math.floor(v * n));
}

function canonicalSeed(state: GameState, slot: number): number {
  return ((state.round * 977 + state.actionCount * 131 + slot * 43 + 73 * 17) % 89999) + 10000;
}

function isActiveDefense(obj: BattleObject): boolean {
  return (obj.type === 'wall' || obj.type === 'shield') && obj.hp !== null && obj.hp > 0;
}

/** All legal PlayerActions for `playerId` when state.phase === 'action' && state.pendingActionPlayer === playerId. */
export function enumerateLegalActions(state: GameState, playerId: PlayerId): PlayerAction[] {
  if (state.phase !== 'action' || state.status !== 'playing' || state.pendingActionPlayer !== playerId) {
    return [];
  }
  const player = state.players[playerId];
  const opponent = state.players[otherPlayer(playerId)];
  if (player.castle.charsBuilt < 4) {
    return [{ type: 'build_castle' }];
  }

  const actions: PlayerAction[] = [];

  if (player.objects.length < MAX_OBJECTS_PER_PLAYER) {
    const usedSlots = new Set(player.objects.map((obj) => obj.slot));
    for (let slot = 0; slot < MAX_OBJECTS_PER_PLAYER; slot += 1) {
      if (usedSlots.has(slot)) continue;
      const seed = canonicalSeed(state, slot);
      for (const objectType of OBJECT_TYPES) {
        actions.push({ type: 'place_object', objectType, slot, seed });
      }
    }
  }

  for (const obj of player.objects) {
    if (obj.level < 3) {
      actions.push({ type: 'upgrade_object', objectId: obj.id });
    }
  }

  const activeDefenses = opponent.objects.filter(isActiveDefense);
  for (const obj of player.objects) {
    if (obj.type !== 'gun' && obj.type !== 'bomb') continue;
    if (activeDefenses.length > 0) {
      for (const def of activeDefenses) {
        actions.push({ type: 'attack', attackerObjectId: obj.id, targetObjectId: def.id });
      }
    } else {
      actions.push({ type: 'attack', attackerObjectId: obj.id });
    }
  }

  return actions;
}

function hasOffense(player: PlayerState): boolean {
  return player.objects.some((obj) => obj.type === 'gun' || obj.type === 'bomb');
}

/** A full board of only defenses has no legal action left (all at max level). */
function isDeadEndBoard(state: GameState, playerId: PlayerId): boolean {
  const player = state.players[playerId];
  return player.objects.length >= MAX_OBJECTS_PER_PLAYER && !hasOffense(player);
}

/**
 * Drops actions that would leave `playerId` on a dead-end board (6 objects, no gun/bomb).
 * Winning/finishing actions are never filtered. If every candidate would be filtered
 * (only possible from an already doomed, unreachable state) the unfiltered list is returned.
 */
function filterSafeActions(
  state: GameState,
  playerId: PlayerId,
  actions: PlayerAction[],
): PlayerAction[] {
  if (actions.length === 0) return actions;
  const safe = actions.filter((action) => {
    const after = applyPlayerAction(state, playerId, action);
    if (after.status === 'finished') return true;
    return !isDeadEndBoard(after, playerId);
  });
  return safe.length > 0 ? safe : actions;
}

function collectRpsMoves(state: GameState, playerId: PlayerId): { own: RpsMove[]; opponent: RpsMove[] } {
  const own: RpsMove[] = [];
  const opponent: RpsMove[] = [];
  const enemy = otherPlayer(playerId);
  for (const ev of state.history) {
    if ((ev.kind === 'rps_tie' || ev.kind === 'rps_win') && ev.moves) {
      own.push(ev.moves[playerId]);
      opponent.push(ev.moves[enemy]);
    }
  }
  return { own, opponent };
}

function chooseUniformRps(rng: () => number): RpsMove {
  return RPS_MOVES[uniformIndex(rng, RPS_MOVES.length)];
}

const BEST_RESPONSE: Record<RpsMove, RpsMove> = {
  rock: 'paper',
  paper: 'scissors',
  scissors: 'rock',
};

/** Returns any RpsMove. `rng` defaults to Math.random. */
export function chooseBotRpsMove(
  state: GameState,
  playerId: PlayerId,
  difficulty: BotDifficulty,
  rng: () => number = Math.random,
): RpsMove {
  if (difficulty === 'easy') {
    if (clamp01(rng) < 0.55) {
      const { own } = collectRpsMoves(state, playerId);
      return own.length > 0 ? own[own.length - 1] : 'rock';
    }
    return chooseUniformRps(rng);
  }

  if (difficulty === 'medium') {
    return chooseUniformRps(rng);
  }

  // hard: best response to the opponent's smoothed move frequencies, mixed with uniform.
  const { opponent } = collectRpsMoves(state, playerId);
  const counts: Record<RpsMove, number> = { rock: 1, paper: 1, scissors: 1 };
  for (const move of opponent) counts[move] += 1;

  if (counts.rock === counts.paper && counts.paper === counts.scissors) {
    return chooseUniformRps(rng);
  }

  let mostLikely: RpsMove = 'rock';
  for (const move of RPS_MOVES) {
    if (counts[move] > counts[mostLikely]) mostLikely = move;
  }
  if (clamp01(rng) < 0.7) return BEST_RESPONSE[mostLikely];
  return chooseUniformRps(rng);
}

const DELAY_RANGES: Record<BotDifficulty, { rps: readonly [number, number]; action: readonly [number, number] }> = {
  easy: { rps: [700, 1400], action: [900, 1800] },
  medium: { rps: [450, 900], action: [600, 1100] },
  hard: { rps: [300, 650], action: [450, 900] },
};

/** Think delay in ms before the bot commits/acts. `rng` defaults to Math.random. */
export function botDelayMs(
  difficulty: BotDifficulty,
  kind: 'rps' | 'action',
  rng: () => number = Math.random,
): number {
  const [min, max] = DELAY_RANGES[difficulty][kind];
  const ms = Math.round(min + (max - min) * clamp01(rng));
  return Math.max(0, Math.min(59_999, ms));
}

// ---------------------------------------------------------------------------
// Evaluation
// ---------------------------------------------------------------------------

const OWN_DEFENSE_CAP = 3;
const ENEMY_DEFENSE_WEIGHT = 2.5;

function offenseScore(obj: BattleObject): number {
  if (obj.type === 'gun') return obj.level * 1.15 + 0.2;
  if (obj.type === 'bomb') return (obj.level + 1) * 0.9;
  return 0;
}

function defenseHp(player: PlayerState): number {
  let hp = 0;
  for (const obj of player.objects) {
    if (obj.type === 'wall' || obj.type === 'shield') hp += Math.max(0, obj.hp ?? 0);
  }
  return hp;
}

function sideScore(player: PlayerState): { castle: number; offense: number } {
  const castle = player.castle;
  let castleScore = castle.hp * 3.5 - (4 - castle.charsBuilt) * 0.5;
  if (castle.destroyed) castleScore -= 50;
  let offense = 0;
  for (const obj of player.objects) offense += offenseScore(obj);
  return { castle: castleScore, offense };
}

/** One-ply greedy utility (medium): enemy defense is valued linearly as a break target. */
function evaluateGreedy(state: GameState, playerId: PlayerId): number {
  if (state.status === 'finished' || state.phase === 'finished') {
    if (state.winner === playerId) return WIN_SCORE;
    if (state.winner !== null) return -WIN_SCORE;
  }
  const own = state.players[playerId];
  const opp = state.players[otherPlayer(playerId)];
  const ownScore = sideScore(own);
  const oppScore = sideScore(opp);
  const ownDef = defenseHp(own);
  const ownDefValue = OWN_DEFENSE_CAP * ownDef / (ownDef + 1);
  return (
    ownScore.castle - oppScore.castle +
    ownScore.offense - oppScore.offense +
    ownDefValue -
    ENEMY_DEFENSE_WEIGHT * defenseHp(opp)
  );
}

function searchObjectScore(obj: BattleObject): number {
  if (obj.type === 'gun') {
    if (obj.level === 1) return 2.2;
    if (obj.level === 2) return 6.5;
    return 13.0;
  }
  if (obj.type === 'bomb') {
    if (obj.level === 1) return 2.2;
    if (obj.level === 2) return 3.9;
    return 5.6;
  }
  return 0;
}

function searchSideScore(player: PlayerState): number {
  const castle = player.castle;
  let score = castle.hp * 3.5 - (4 - castle.charsBuilt) * 0.5;
  if (castle.destroyed) score -= 50;
  for (const obj of player.objects) score += searchObjectScore(obj);
  const def = defenseHp(player);
  score += 5 * def / (def + 2);
  return score;
}

/** Symmetric zero-sum utility used at the expectimax cutoff. */
function evaluate(state: GameState, playerId: PlayerId): number {
  if (state.status === 'finished' || state.phase === 'finished') {
    if (state.winner === playerId) return WIN_SCORE;
    if (state.winner !== null) return -WIN_SCORE;
  }
  return searchSideScore(state.players[playerId]) - searchSideScore(state.players[otherPlayer(playerId)]);
}

// ---------------------------------------------------------------------------
// Expectimax search for hard
// ---------------------------------------------------------------------------

const SEARCH_BUDGET = 3200;

interface SearchContext {
  botId: PlayerId;
  oppId: PlayerId;
  budget: number;
  used: number;
  memo: Map<string, number>;
}

/** Clone-light synthetic action-phase state; applyPlayerAction clones it anyway. */
function withActor(state: GameState, actor: PlayerId): GameState {
  return {
    ...state,
    phase: 'action',
    pendingActionPlayer: actor,
    status: 'playing',
    history: [],
  };
}

/** Mechanically-deduped legal actions for search (canonical placement slot, targets). */
function searchActions(state: GameState, actor: PlayerId): PlayerAction[] {
  const legal = enumerateLegalActions(state, actor);
  const player = state.players[actor];
  if (player.castle.charsBuilt < 4) return legal;

  let lowestEmptySlot = -1;
  if (player.objects.length < MAX_OBJECTS_PER_PLAYER) {
    const usedSlots = new Set(player.objects.map((obj) => obj.slot));
    for (let slot = 0; slot < MAX_OBJECTS_PER_PLAYER; slot += 1) {
      if (!usedSlots.has(slot)) {
        lowestEmptySlot = slot;
        break;
      }
    }
  }

  const out: PlayerAction[] = [];
  for (const action of legal) {
    if (action.type === 'place_object' && action.slot !== lowestEmptySlot) continue;
    out.push(action);
  }
  return out;
}

function stateKey(state: GameState, depth: number): string {
  let key = depth + '|';
  for (const id of ['P1', 'P2'] as const) {
    const p = state.players[id];
    key += p.castle.charsBuilt + ',' + p.castle.hp + '|';
    for (const obj of p.objects) {
      key += obj.type[0] + obj.level + ':' + (obj.hp ?? 'x') + ';';
    }
    key += '#';
  }
  return key;
}

function actionBranchValue(
  state: GameState,
  actor: PlayerId,
  depthAfter: number,
  ctx: SearchContext,
  isBot: boolean,
): number {
  const actorState = withActor(state, actor);
  const actions = searchActions(actorState, actor);

  if (!isBot) {
    // Model the opponent as a one-ply greedy player (like medium).
    let bestGreedy = -Infinity;
    let bestAfter: GameState | null = null;
    for (const action of actions) {
      if (ctx.used >= ctx.budget) break;
      ctx.used += 1;
      const after = applyPlayerAction(actorState, actor, action);
      const greedy =
        after.status === 'finished'
          ? after.winner === actor
            ? WIN_SCORE
            : -WIN_SCORE
          : evaluateGreedy(after, actor);
      if (greedy > bestGreedy) {
        bestGreedy = greedy;
        bestAfter = after;
      }
    }
    if (!bestAfter) return evaluate(state, ctx.botId);
    if (bestAfter.status === 'finished') {
      return bestAfter.winner === ctx.botId ? WIN_SCORE : -WIN_SCORE;
    }
    if (depthAfter <= 0) return evaluate(bestAfter, ctx.botId);
    return expecti(bestAfter, depthAfter, ctx);
  }

  let best = -Infinity;
  for (const action of actions) {
    if (ctx.used >= ctx.budget) break;
    ctx.used += 1;
    const after = applyPlayerAction(actorState, actor, action);
    let value: number;
    if (after.status === 'finished') {
      value = after.winner === ctx.botId ? WIN_SCORE : -WIN_SCORE;
    } else if (depthAfter <= 0) {
      value = evaluate(after, ctx.botId);
    } else {
      value = expecti(after, depthAfter, ctx);
    }
    if (value > best) best = value;
  }

  if (best === -Infinity) return evaluate(state, ctx.botId);
  return best;
}

/** Expected value for the bot of a post-action state with random next actor (50/50). */
function expecti(state: GameState, depth: number, ctx: SearchContext): number {
  if (state.status === 'finished') {
    return state.winner === ctx.botId ? WIN_SCORE : -WIN_SCORE;
  }
  if (depth <= 0 || ctx.used >= ctx.budget) return evaluate(state, ctx.botId);

  const key = stateKey(state, depth);
  const cached = ctx.memo.get(key);
  if (cached !== undefined) return cached;

  const botBranch = actionBranchValue(state, ctx.botId, depth - 1, ctx, true);
  const oppBranch = actionBranchValue(state, ctx.oppId, depth - 1, ctx, false);
  const value = 0.5 * botBranch + 0.5 * oppBranch;
  if (ctx.used < ctx.budget) ctx.memo.set(key, value);
  return value;
}

interface RootCandidate {
  action: PlayerAction;
  state: GameState;
  score: number;
  tie: number;
}

function chooseHardAction(state: GameState, playerId: PlayerId, rng: () => number): PlayerAction {
  const rootActions = filterSafeActions(state, playerId, searchActions(state, playerId));
  if (rootActions.length <= 1) return rootActions[0] ?? { type: 'build_castle' };

  const ctx: SearchContext = {
    botId: playerId,
    oppId: otherPlayer(playerId),
    budget: SEARCH_BUDGET,
    used: 0,
    memo: new Map(),
  };

  const candidates: RootCandidate[] = [];
  for (const action of rootActions) {
    ctx.used += 1;
    const after = applyPlayerAction(state, playerId, action);
    if (after.status === 'finished' && after.winner === playerId) return action;
    const tie = rng();
    if (after.status === 'finished') {
      candidates.push({ action, state: after, score: -WIN_SCORE, tie });
      continue;
    }
    const score = expecti(after, 1, ctx);
    candidates.push({ action, state: after, score, tie });
  }

  candidates.sort((a, b) => (b.score - a.score) || (a.tie - b.tie));

  // Iterative deepening on the most promising root candidates.
  let pool = candidates;
  const broaden: Array<[number, number]> = [
    [2, 4],
    [3, 2],
    [4, 1],
  ];
  for (const [extraDepth, maxTake] of broaden) {
    if (ctx.used >= ctx.budget) break;
    const take = Math.min(maxTake, pool.length);
    const nextPool: RootCandidate[] = [];
    for (let i = 0; i < take; i += 1) {
      if (ctx.used >= ctx.budget) break;
      const candidate = pool[i];
      const deeper = expecti(candidate.state, extraDepth, ctx);
      if (ctx.used >= ctx.budget) break;
      nextPool.push({ ...candidate, score: deeper });
    }
    if (nextPool.length === 0) break;
    nextPool.sort((a, b) => (b.score - a.score) || (a.tie - b.tie));
    pool = nextPool;
    if (pool.length === 1) break;
  }

  pool.sort((a, b) => (b.score - a.score) || (a.tie - b.tie));
  return pool[0].action;
}

// ---------------------------------------------------------------------------
// Public action chooser
// ---------------------------------------------------------------------------

function chooseMediumAction(state: GameState, playerId: PlayerId, rng: () => number): PlayerAction {
  const actions = filterSafeActions(state, playerId, enumerateLegalActions(state, playerId));
  if (actions.length <= 1) return actions[0] ?? { type: 'build_castle' };

  let bestScore = -Infinity;
  let best: PlayerAction[] = [];
  for (const action of actions) {
    const next = applyPlayerAction(state, playerId, action);
    const score = evaluateGreedy(next, playerId);
    if (score > bestScore) {
      bestScore = score;
      best = [action];
    } else if (score === bestScore) {
      best.push(action);
    }
  }
  return best[uniformIndex(rng, best.length)];
}

/** Returns a legal PlayerAction for `playerId`. Requires phase === 'action' && pendingActionPlayer === playerId. */
export function chooseBotAction(
  state: GameState,
  playerId: PlayerId,
  difficulty: BotDifficulty,
  rng: () => number = Math.random,
): PlayerAction {
  const legal = enumerateLegalActions(state, playerId);
  if (legal.length === 0) {
    throw new Error(`No legal actions for ${playerId} in phase ${state.phase}`);
  }

  if (difficulty === 'easy') {
    const safe = filterSafeActions(state, playerId, legal);
    return safe[uniformIndex(rng, safe.length)];
  }
  if (difficulty === 'medium') {
    return chooseMediumAction(state, playerId, rng);
  }
  return chooseHardAction(state, playerId, rng);
}
