import * as assert from 'node:assert/strict';

import {
  BOT_DIFFICULTIES,
  botDelayMs,
  chooseBotAction,
  chooseBotRpsMove,
  enumerateLegalActions,
  type BotDifficulty,
} from '../src/bot/bot.ts';
import { applyPlayerAction } from '../src/game/actions.ts';
import { createInitialGameState, resolveRpsWinner } from '../src/game/engine.ts';
import type {
  BattleObject,
  GameState,
  ObjectType,
  PlayerAction,
  PlayerId,
  RpsMove,
} from '../src/game/types.ts';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function asActionPhase(state: GameState, playerId: PlayerId): GameState {
  return { ...state, status: 'playing', phase: 'action', pendingActionPlayer: playerId };
}

function perform(state: GameState, playerId: PlayerId, action: PlayerAction): GameState {
  return applyPlayerAction(asActionPhase(state, playerId), playerId, action);
}

function completeCastles(roomId: string): GameState {
  let state = createInitialGameState(roomId);
  for (let i = 0; i < 4; i += 1) state = perform(state, 'P1', { type: 'build_castle' });
  for (let i = 0; i < 4; i += 1) state = perform(state, 'P2', { type: 'build_castle' });
  return state;
}

function obj(
  id: string,
  slot: number,
  type: ObjectType,
  level: 1 | 2 | 3,
  hp?: number,
): BattleObject {
  if (type === 'wall' || type === 'shield') {
    const maxHp = type === 'wall' ? level + 1 : level * 2;
    return { id, slot, seed: 1234 + slot, type, level, hp: hp ?? maxHp, maxHp };
  }
  return { id, slot, seed: 1234 + slot, type, level, hp: null, maxHp: null };
}

// ---------------------------------------------------------------------------
// 1. enumerateLegalActions
// ---------------------------------------------------------------------------
{
  const initial = createInitialGameState('enum-initial');
  assert.deepEqual(enumerateLegalActions(asActionPhase(initial, 'P1'), 'P1'), [{ type: 'build_castle' }]);
  assert.deepEqual(enumerateLegalActions(initial, 'P1'), [], 'non-action phase => no legal actions');

  let building = createInitialGameState('enum-build');
  building = perform(building, 'P1', { type: 'build_castle' });
  assert.equal(building.players.P1.castle.charsBuilt, 1);
  assert.deepEqual(enumerateLegalActions(asActionPhase(building, 'P1'), 'P1'), [{ type: 'build_castle' }]);
  assert.deepEqual(enumerateLegalActions(asActionPhase(building, 'P2'), 'P2'), [{ type: 'build_castle' }]);
  assert.deepEqual(enumerateLegalActions(asActionPhase(building, 'P1'), 'P2'), [], 'not pending player');
}

{
  const state = completeCastles('enum-complete');
  const actions = enumerateLegalActions(asActionPhase(state, 'P1'), 'P1');
  assert.equal(actions.length, 24, '6 empty slots * 4 object types');
  const places = actions.filter((a) => a.type === 'place_object');
  assert.equal(places.length, 24);
  for (const action of places) {
    assert.ok(action.type === 'place_object');
    assert.ok(Number.isInteger(action.slot) && action.slot >= 0 && action.slot < 6);
    assert.ok(Number.isFinite(action.seed));
  }
  const slots = new Set(places.map((a) => (a.type === 'place_object' ? a.slot : -1)));
  assert.deepEqual([...slots].sort(), [0, 1, 2, 3, 4, 5]);
  const types = new Set(places.map((a) => (a.type === 'place_object' ? a.objectType : 'x')));
  assert.deepEqual([...types].sort(), ['bomb', 'gun', 'shield', 'wall']);
  for (const action of actions) {
    assert.doesNotThrow(() => perform(state, 'P1', action));
  }
  assert.equal(actions.filter((a) => a.type === 'upgrade_object').length, 0);
  assert.equal(actions.filter((a) => a.type === 'attack').length, 0);
}

{
  // Full object list: no placements, max-level upgrade blocked, attacks only by gun/bomb.
  let state = completeCastles('enum-full');
  state.players.P1.objects = [
    obj('g1', 0, 'gun', 1),
    obj('g2', 1, 'gun', 2),
    obj('w1', 2, 'wall', 1),
    obj('w2', 3, 'wall', 3),
    obj('s1', 4, 'shield', 1),
    obj('b1', 5, 'bomb', 1),
  ];
  state.players.P2.objects = [obj('ew', 0, 'wall', 1)];
  const actions = enumerateLegalActions(asActionPhase(state, 'P1'), 'P1');
  assert.equal(actions.filter((a) => a.type === 'place_object').length, 0, '6 objects max');
  const upgrades = actions.filter((a) => a.type === 'upgrade_object');
  assert.deepEqual(
    upgrades.map((a) => (a.type === 'upgrade_object' ? a.objectId : '')).sort(),
    ['b1', 'g1', 'g2', 's1', 'w1'],
    'level 3 wall cannot upgrade',
  );
  const attacks = actions.filter((a) => a.type === 'attack');
  assert.equal(attacks.length, 3, 'gun, gun, bomb each have one defense target');
  for (const action of attacks) {
    assert.ok(action.type === 'attack');
    assert.equal(action.targetObjectId, 'ew');
    assert.ok(['g1', 'g2', 'b1'].includes(action.attackerObjectId));
  }
  for (const action of actions) {
    assert.doesNotThrow(() => perform(state, 'P1', action));
  }
}

{
  // 5 objects still allows placing into the single empty slot.
  let state = completeCastles('enum-five');
  state.players.P1.objects = [
    obj('g1', 0, 'gun', 3),
    obj('g2', 1, 'gun', 3),
    obj('g3', 2, 'gun', 3),
    obj('w1', 3, 'wall', 3),
    obj('s1', 5, 'shield', 3),
  ];
  const actions = enumerateLegalActions(asActionPhase(state, 'P1'), 'P1');
  const places = actions.filter((a) => a.type === 'place_object');
  assert.equal(places.length, 4);
  for (const action of places) {
    assert.ok(action.type === 'place_object' && action.slot === 4);
  }
  assert.equal(actions.filter((a) => a.type === 'upgrade_object').length, 0, 'all max level');
}

{
  // Attack targeting: with active defenses only defense ids; without, default/castle target.
  let withDef = completeCastles('enum-def');
  withDef.players.P1.objects = [obj('g1', 0, 'gun', 1)];
  withDef.players.P2.objects = [
    obj('pw', 0, 'wall', 1),
    obj('ps', 1, 'shield', 2),
    obj('pg', 2, 'gun', 1),
  ];
  const attacks = enumerateLegalActions(asActionPhase(withDef, 'P1'), 'P1').filter(
    (a) => a.type === 'attack',
  );
  assert.equal(attacks.length, 2);
  assert.deepEqual(
    attacks.map((a) => (a.type === 'attack' ? a.targetObjectId : '')).sort(),
    ['ps', 'pw'],
  );

  let noDef = completeCastles('enum-nodef');
  noDef.players.P1.objects = [obj('g1', 0, 'gun', 1), obj('b1', 1, 'bomb', 2)];
  noDef.players.P2.objects = [obj('deadw', 0, 'wall', 1, 0), obj('pg', 1, 'gun', 1)];
  const noDefAttacks = enumerateLegalActions(asActionPhase(noDef, 'P1'), 'P1').filter(
    (a) => a.type === 'attack',
  );
  assert.equal(noDefAttacks.length, 2);
  for (const action of noDefAttacks) {
    assert.ok(action.type === 'attack');
    assert.ok(action.targetObjectId === undefined || action.targetObjectId === 'castle');
  }
  for (const action of attacks) {
    assert.doesNotThrow(() => perform(withDef, 'P1', action));
  }
  for (const action of noDefAttacks) {
    assert.doesNotThrow(() => perform(noDef, 'P1', action));
  }
}

// ---------------------------------------------------------------------------
// 2. chooseBotAction legality across random reachable games
// ---------------------------------------------------------------------------
{
  let checked = 0;
  for (let game = 0; game < 4; game += 1) {
    let state = createInitialGameState(`random-${game}`);
    const gameRng = mulberry32(100 + game);
    while (state.status === 'playing' && state.actionCount < 26) {
      const m1 = (['rock', 'paper', 'scissors'] as RpsMove[])[Math.floor(gameRng() * 3)];
      const m2 = (['rock', 'paper', 'scissors'] as RpsMove[])[Math.floor(gameRng() * 3)];
      const winner = resolveRpsWinner(m1, m2);
      if (winner === null) {
        state = { ...state, round: state.round + 1 };
        continue;
      }
      const turn = asActionPhase(state, winner);
      for (const difficulty of BOT_DIFFICULTIES) {
        const action = chooseBotAction(turn, winner, difficulty, mulberry32(game * 1000 + checked + 1));
        assert.doesNotThrow(
          () => applyPlayerAction(turn, winner, action),
          `illegal ${difficulty} action ${JSON.stringify(action)}`,
        );
        checked += 1;
      }
      const legal = enumerateLegalActions(turn, winner);
      // Bias strongly toward placing objects so defenses and bombs appear.
      const places = legal.filter((a) => a.type === 'place_object');
      const pool = places.length > 0 && gameRng() < 0.65 ? places : legal;
      const seedAction = pool[Math.floor(gameRng() * pool.length)];
      state = applyPlayerAction(turn, winner, seedAction);
    }
  }
  assert.ok(checked > 50, 'exercised many bot action calls');
}

// ---------------------------------------------------------------------------
// 3. RPS policies
// ---------------------------------------------------------------------------
{
  const valid = new Set<RpsMove>(['rock', 'paper', 'scissors']);
  const noHistory = createInitialGameState('rps');
  for (const difficulty of BOT_DIFFICULTIES) {
    for (let i = 0; i < 300; i += 1) {
      const move = chooseBotRpsMove(noHistory, 'P1', difficulty, mulberry32(7000 + i * 13 + difficulty.length));
      assert.ok(valid.has(move));
    }
  }

  // Hard best response: human always played rock => paper.
  const rockHistory = createInitialGameState('rps-rock');
  rockHistory.history = [
    { round: 1, kind: 'rps_win', actor: 'P2', moves: { P1: 'scissors', P2: 'rock' } },
    { round: 2, kind: 'rps_tie', moves: { P1: 'scissors', P2: 'rock' } },
    { round: 3, kind: 'rps_win', actor: 'P2', moves: { P1: 'paper', P2: 'rock' } },
  ];
  assert.equal(chooseBotRpsMove(rockHistory, 'P1', 'hard', () => 0), 'paper');
  // Same from the other seat (P2's opponent is P1, who always plays scissors).
  const scissorsHistory = createInitialGameState('rps-scissors');
  scissorsHistory.history = [
    { round: 1, kind: 'rps_win', actor: 'P1', moves: { P1: 'scissors', P2: 'paper' } },
    { round: 2, kind: 'rps_tie', moves: { P1: 'scissors', P2: 'scissors' } },
  ];
  assert.equal(chooseBotRpsMove(scissorsHistory, 'P2', 'hard', () => 0), 'rock');

  // Hard no history: all three moves appear with seeded rng.
  const hardCounts: Record<RpsMove, number> = { rock: 0, paper: 0, scissors: 0 };
  const noHistRng = mulberry32(4242);
  for (let i = 0; i < 300; i += 1) {
    hardCounts[chooseBotRpsMove(noHistory, 'P1', 'hard', noHistRng)] += 1;
  }
  for (const move of ['rock', 'paper', 'scissors'] as RpsMove[]) {
    assert.ok(hardCounts[move] > 40, `hard no-history uniform-ish: ${JSON.stringify(hardCounts)}`);
  }

  // Easy repeats own last move when rng() < 0.55.
  const ownHistory = createInitialGameState('rps-easy');
  ownHistory.history = [
    { round: 1, kind: 'rps_tie', moves: { P1: 'paper', P2: 'rock' } },
    { round: 2, kind: 'rps_win', actor: 'P1', moves: { P1: 'scissors', P2: 'rock' } },
  ];
  assert.equal(chooseBotRpsMove(ownHistory, 'P1', 'easy', () => 0.1), 'scissors');
  assert.equal(chooseBotRpsMove(noHistory, 'P1', 'easy', () => 0.1), 'rock', 'no own history => rock');
  // Otherwise uniform via rng.
  assert.equal(chooseBotRpsMove(ownHistory, 'P1', 'easy', () => 0.9), 'scissors');
  const easyCounts: Record<RpsMove, number> = { rock: 0, paper: 0, scissors: 0 };
  const easyRng = mulberry32(99);
  for (let i = 0; i < 300; i += 1) {
    easyCounts[chooseBotRpsMove(noHistory, 'P1', 'easy', easyRng)] += 1;
  }
  for (const move of ['rock', 'paper', 'scissors'] as RpsMove[]) {
    assert.ok(easyCounts[move] > 40, `easy uniform-ish: ${JSON.stringify(easyCounts)}`);
  }

  // Medium uniform-ish.
  const mediumCounts: Record<RpsMove, number> = { rock: 0, paper: 0, scissors: 0 };
  const mediumRng = mulberry32(555);
  for (let i = 0; i < 300; i += 1) {
    mediumCounts[chooseBotRpsMove(ownHistory, 'P1', 'medium', mediumRng)] += 1;
  }
  for (const move of ['rock', 'paper', 'scissors'] as RpsMove[]) {
    assert.ok(mediumCounts[move] > 60 && mediumCounts[move] < 140, `medium balanced: ${JSON.stringify(mediumCounts)}`);
  }
}

// ---------------------------------------------------------------------------
// 4. Hard tactical checks
// ---------------------------------------------------------------------------
{
  // Lethal: gun lvl2 vs opponent castle hp2 with no defenses.
  let state = completeCastles('tac-lethal');
  state.phase = 'action';
  state.pendingActionPlayer = 'P1';
  state.players.P1.objects = [obj('g1', 0, 'gun', 2)];
  state.players.P2.castle.hp = 2;
  const action = chooseBotAction(state, 'P1', 'hard', mulberry32(1));
  assert.equal(action.type, 'attack');
  assert.ok(action.type === 'attack' && action.attackerObjectId === 'g1');
  const resolved = applyPlayerAction(state, 'P1', action);
  assert.equal(resolved.status, 'finished');
  assert.equal(resolved.winner, 'P1');

  // Unbuilt opponent castle (charsBuilt 0, hp 0) can be destroyed by any hit.
  let unbuilt = completeCastles('tac-unbuilt');
  unbuilt.phase = 'action';
  unbuilt.pendingActionPlayer = 'P1';
  unbuilt.players.P1.objects = [obj('g1', 0, 'gun', 1)];
  unbuilt.players.P2.castle = { charsBuilt: 0, hp: 0, destroyed: false };
  const unbuiltAction = chooseBotAction(unbuilt, 'P1', 'hard', mulberry32(2));
  assert.equal(unbuiltAction.type, 'attack');
  const unbuiltResolved = applyPlayerAction(unbuilt, 'P1', unbuiltAction);
  assert.equal(unbuiltResolved.status, 'finished');
  assert.equal(unbuiltResolved.winner, 'P1');

  // Half-built opponent castle: gun lvl2 (2 dmg) vs hp2.
  let halfBuilt = completeCastles('tac-half');
  halfBuilt.phase = 'action';
  halfBuilt.pendingActionPlayer = 'P1';
  halfBuilt.players.P1.objects = [obj('g1', 0, 'gun', 2)];
  halfBuilt.players.P2.castle = { charsBuilt: 2, hp: 2, destroyed: false };
  const halfAction = chooseBotAction(halfBuilt, 'P1', 'hard', mulberry32(3));
  assert.equal(halfAction.type, 'attack');
  const halfResolved = applyPlayerAction(halfBuilt, 'P1', halfAction);
  assert.equal(halfResolved.status, 'finished');
  assert.equal(halfResolved.winner, 'P1');

  // Bomb lethal: bomb lvl2 = 3 damage vs hp3 and no defenses.
  let bombLethal = completeCastles('tac-bomb');
  bombLethal.phase = 'action';
  bombLethal.pendingActionPlayer = 'P1';
  bombLethal.players.P1.objects = [obj('b1', 0, 'bomb', 2)];
  bombLethal.players.P2.castle.hp = 3;
  const bombAction = chooseBotAction(bombLethal, 'P1', 'hard', mulberry32(4));
  assert.equal(bombAction.type, 'attack');
  const bombResolved = applyPlayerAction(bombLethal, 'P1', bombAction);
  assert.equal(bombResolved.status, 'finished');
  assert.equal(bombResolved.winner, 'P1');

  // Defense + bomb: hard's chosen action is legal and sensible (attacks/upgrades, not nonsense).
  let defended = completeCastles('tac-defended');
  defended.phase = 'action';
  defended.pendingActionPlayer = 'P1';
  defended.round = 12;
  defended.players.P1.objects = [obj('g1', 0, 'gun', 1), obj('s1', 1, 'shield', 1)];
  defended.players.P2.objects = [obj('pw', 0, 'wall', 2), obj('ps', 1, 'shield', 2), obj('pb', 2, 'bomb', 2)];
  defended.players.P2.castle.hp = 4;
  for (const difficulty of BOT_DIFFICULTIES) {
    const chosen = chooseBotAction(defended, 'P1', difficulty, mulberry32(17));
    assert.doesNotThrow(() => applyPlayerAction(defended, 'P1', chosen));
  }
  const hardDefended = chooseBotAction(defended, 'P1', 'hard', mulberry32(5));
  assert.ok(
    enumerateLegalActions(defended, 'P1').some((a) => JSON.stringify(a) === JSON.stringify(hardDefended)),
    'hard action is one of the legal actions',
  );

  // Open board sanity: hard opens with an offensive placement (not a pointless defense).
  let openBoard = completeCastles('tac-open');
  openBoard.phase = 'action';
  openBoard.pendingActionPlayer = 'P1';
  openBoard.round = 8;
  const openAction = chooseBotAction(openBoard, 'P1', 'hard', mulberry32(6));
  assert.ok(
    openAction.type === 'place_object' && (openAction.objectType === 'gun' || openAction.objectType === 'bomb'),
    `expected offensive placement, got ${JSON.stringify(openAction)}`,
  );
}

// ---------------------------------------------------------------------------
// 4b. Dead-end avoidance (6 objects, no gun/bomb)
// ---------------------------------------------------------------------------
function isDeadEndBoard(state: GameState, playerId: PlayerId): boolean {
  const player = state.players[playerId];
  return (
    player.objects.length >= 6 &&
    !player.objects.some((o) => o.type === 'gun' || o.type === 'bomb')
  );
}

{
  // 5 max-level defenses + 1 free slot: placing a wall/shield would leave a dead-end board.
  const state = completeCastles('deadlock-pre');
  state.players.P1.objects = [
    obj('w1', 0, 'wall', 3),
    obj('w2', 1, 'wall', 3),
    obj('w3', 2, 'wall', 3),
    obj('s1', 3, 'shield', 3),
    obj('s2', 4, 'shield', 3),
  ];
  const turn = asActionPhase(state, 'P1');
  for (const difficulty of BOT_DIFFICULTIES) {
    const rounds = difficulty === 'hard' ? 4 : 20;
    for (let i = 0; i < rounds; i += 1) {
      const action = chooseBotAction(
        turn,
        'P1',
        difficulty,
        mulberry32(9000 + difficulty.length * 100 + i),
      );
      assert.ok(
        action.type === 'place_object' &&
          (action.objectType === 'gun' || action.objectType === 'bomb'),
        `${difficulty}: must place a weapon into the last slot, got ${JSON.stringify(action)}`,
      );
      const after = applyPlayerAction(turn, 'P1', action);
      assert.ok(!isDeadEndBoard(after, 'P1'), `${difficulty}: chose a dead-end action`);
    }
  }

  // Pre-deadlock board (6 defenses, one still upgradable) is unreachable under the filter,
  // but if it occurs chooseBotAction still returns a legal action instead of throwing.
  const doomed = completeCastles('deadlock-doomed');
  doomed.players.P1.objects = [
    obj('w1', 0, 'wall', 3),
    obj('w2', 1, 'wall', 3),
    obj('w3', 2, 'wall', 3),
    obj('s1', 3, 'shield', 3),
    obj('s2', 4, 'shield', 3),
    obj('s3', 5, 'shield', 2),
  ];
  const doomTurn = asActionPhase(doomed, 'P1');
  assert.equal(enumerateLegalActions(doomTurn, 'P1').length, 1);
  for (const difficulty of BOT_DIFFICULTIES) {
    const action = chooseBotAction(doomTurn, 'P1', difficulty, mulberry32(77));
    assert.doesNotThrow(() => applyPlayerAction(doomTurn, 'P1', action));
  }
}

{
  // True dead-end board: enumerateLegalActions is empty and chooseBotAction throws.
  const deadEnd = completeCastles('deadlock-end');
  deadEnd.players.P1.objects = [
    obj('w1', 0, 'wall', 3),
    obj('w2', 1, 'wall', 3),
    obj('w3', 2, 'wall', 3),
    obj('s1', 3, 'shield', 3),
    obj('s2', 4, 'shield', 3),
    obj('s3', 5, 'shield', 3),
  ];
  const turn = asActionPhase(deadEnd, 'P1');
  assert.deepEqual(enumerateLegalActions(turn, 'P1'), []);
  for (const difficulty of BOT_DIFFICULTIES) {
    assert.throws(
      () => chooseBotAction(turn, 'P1', difficulty, mulberry32(11)),
      /No legal actions/,
    );
  }
}

{
  // Many seeded easy-only games (engine only, no net): the bot never walks into a dead-end
  // board while it has a legal choice.
  let totalActions = 0;
  let sixObjectBoards = 0;
  for (let game = 0; game < 40; game += 1) {
    const rng1 = mulberry32(200_000 + game * 17);
    const rng2 = mulberry32(300_000 + game * 31);
    let state = createInitialGameState(`easy-seq-${game}`);
    let plies = 0;
    let guard = 0;
    while (state.status === 'playing' && plies < 120 && guard < 4000) {
      guard += 1;
      const m1 = (['rock', 'paper', 'scissors'] as RpsMove[])[Math.floor(rng1() * 3)];
      const m2 = (['rock', 'paper', 'scissors'] as RpsMove[])[Math.floor(rng2() * 3)];
      const winner = resolveRpsWinner(m1, m2);
      if (winner === null) {
        state = { ...state, round: state.round + 1 };
        continue;
      }
      const turnState = asActionPhase(state, winner);
      assert.ok(
        enumerateLegalActions(turnState, winner).length > 0,
        `easy game ${game} plies ${plies}: reached a dead-end board`,
      );
      const action = chooseBotAction(turnState, winner, 'easy', winner === 'P1' ? rng1 : rng2);
      state = applyPlayerAction(turnState, winner, action);
      plies += 1;
      totalActions += 1;
      if (state.players[winner].objects.length >= 6) sixObjectBoards += 1;
      if (state.status !== 'finished') {
        assert.ok(
          !isDeadEndBoard(state, winner),
          `easy game ${game}: chose an action leading to a dead-end board (${JSON.stringify(action)})`,
        );
      }
    }
  }
  assert.ok(totalActions > 200, `expected many easy actions, got ${totalActions}`);
  assert.ok(sixObjectBoards > 0, 'expected some full 6-object boards to be exercised');
}

// ---------------------------------------------------------------------------
// 5. Strength ladder (bot vs bot through pure engine)
// ---------------------------------------------------------------------------
function playBotGame(p1Diff: BotDifficulty, p2Diff: BotDifficulty, seed: number): PlayerId | null {
  const diffs: Record<PlayerId, BotDifficulty> = { P1: p1Diff, P2: p2Diff };
  const rngs: Record<PlayerId, () => number> = {
    P1: mulberry32(seed * 2 + 1),
    P2: mulberry32(seed * 2 + 2),
  };
  let state = createInitialGameState(`ladder-${seed}`);
  let actionPlies = 0;
  let roundsGuard = 0;
  let stuck = false;
  while (state.status === 'playing' && actionPlies < 60 && roundsGuard < 500 && !stuck) {
    roundsGuard += 1;
    const m1 = chooseBotRpsMove(state, 'P1', p1Diff, rngs.P1);
    const m2 = chooseBotRpsMove(state, 'P2', p2Diff, rngs.P2);
    const moves = { P1: m1, P2: m2 };
    const winner = resolveRpsWinner(m1, m2);
    if (winner === null) {
      state = {
        ...state,
        round: state.round + 1,
        history: [...state.history, { round: state.round, kind: 'rps_tie', moves }],
      };
      continue;
    }
    state = {
      ...state,
      history: [...state.history, { round: state.round, kind: 'rps_win', actor: winner, moves }],
    };
    const turnState: GameState = { ...state, phase: 'action', pendingActionPlayer: winner };
    if (enumerateLegalActions(turnState, winner).length === 0) {
      // A board of 6 max-level defenses with no attacker has no legal move (random easy can reach it).
      stuck = true;
      break;
    }
    const action = chooseBotAction(turnState, winner, diffs[winner], rngs[winner]);
    state = applyPlayerAction(turnState, winner, action);
    actionPlies += 1;
  }
  return state.status === 'finished' ? state.winner : null;
}

function ladder(bot: BotDifficulty, opponent: BotDifficulty, games: number): { wins: number; decisive: number } {
  let wins = 0;
  let decisive = 0;
  for (let i = 0; i < games; i += 1) {
    const seed = 1000 + i * 37;
    const botIsP1 = i % 2 === 0;
    const winner = botIsP1 ? playBotGame(bot, opponent, seed) : playBotGame(opponent, bot, seed);
    if (winner === null) continue;
    decisive += 1;
    const botId: PlayerId = botIsP1 ? 'P1' : 'P2';
    if (winner === botId) wins += 1;
  }
  return { wins, decisive };
}

for (const [bot, opponent, minRate] of [
  ['hard', 'medium', 0.6],
  ['medium', 'easy', 0.65],
  ['hard', 'easy', 0.75],
] as Array<[BotDifficulty, BotDifficulty, number]>) {
  const { wins, decisive } = ladder(bot, opponent, 30);
  assert.ok(decisive >= 12, `${bot} vs ${opponent}: too few decisive games (${decisive})`);
  const rate = wins / decisive;
  assert.ok(
    rate >= minRate,
    `${bot} vs ${opponent}: ${wins}/${decisive} = ${rate.toFixed(2)} < ${minRate}`,
  );
}

// ---------------------------------------------------------------------------
// 6. botDelayMs
// ---------------------------------------------------------------------------
{
  const ranges: Record<BotDifficulty, { rps: [number, number]; action: [number, number] }> = {
    easy: { rps: [700, 1400], action: [900, 1800] },
    medium: { rps: [450, 900], action: [600, 1100] },
    hard: { rps: [300, 650], action: [450, 900] },
  };
  for (const difficulty of BOT_DIFFICULTIES) {
    for (const kind of ['rps', 'action'] as const) {
      const [min, max] = ranges[difficulty][kind];
      assert.equal(botDelayMs(difficulty, kind, () => 0), min);
      assert.equal(botDelayMs(difficulty, kind, () => 1), max);
      const rng = mulberry32(31337 + min + max);
      for (let i = 0; i < 100; i += 1) {
        const ms = botDelayMs(difficulty, kind, rng);
        assert.ok(Number.isInteger(ms), 'integer delay');
        assert.ok(ms >= min && ms <= max, `${difficulty}/${kind} delay ${ms} in [${min},${max}]`);
        assert.ok(ms < 60000);
      }
    }
  }
}

console.log('bot.check.ts: all checks passed');
